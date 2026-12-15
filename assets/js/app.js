/* ==========================================================================
   Bandarmology Dashboard — app
   Vanilla ESM, tanpa build step: bisa dibuka langsung atau di-host statis.
   ========================================================================== */

import { num, rp, pct, cell, dow, dmy, dayOnly, monthShort, sign, tagClass, esc, flowBars, divergeBars, sortDesc, sortWeeksDesc, renderIhsgChart, renderBreadthChart, getBrokerMeta, brokerLegendHtml } from "./lib.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const state = {
  data: null,
  marketPulse: null,
  decisions: new Map(),
  decisionMeta: null,
  intel: null,
  route: "ringkasan",
  pair: null,
  drawerTrigger: null,
  calFilter: "all",
  calQuery: "",
  accForeignSide: "buy",
  accDomesticSide: "buy",
  accQuery: "",
  expSide: "ALL",
  congAiText: "",
  congAiMeta: "",
  sortKey: "net24",
  sortDir: "desc",
};

const ROUTES = {
  ringkasan: { title: "Ringkasan & Sentimen", sub: "Sentimen 6-komponen, likuiditas, breadth, dan ringkasan brief" },
  kalender: { title: "Kalender flow", sub: "Matriks tanggal × broker·saham — baca kolom, bukan baris" },
  kampanye: { title: "Kampanye broker", sub: "Durasi, net cost, dan arah posisi tiap pasangan" },
  serok: { title: "Serok di bawah", sub: "Cost broker vs harga pasar — siapa masih menyerap" },
  asing: { title: "Asing vs Domestik", sub: "Arus mingguan, akumulasi kumulatif vs IHSG, & divergensi" },
  akumulasi: { title: "Akumulasi / Distribusi Pro", sub: "Split Asing vs Domestik (Top Buy/Sell) & Net Dominasi Explorer" },
  konglomerasi: { title: "Konglomerasi & Anchor Flow", sub: "Peta 12 grup konglomerasi BEI, Insight AI Grup, & Anchor Broker 21D" },
};

function idrCompact(val) {
  if (typeof val !== "number" || !Number.isFinite(val)) return "—";
  const s = val > 0 ? "+" : val < 0 ? "−" : "";
  const a = Math.abs(val);
  if (a >= 1e12) return `${s}Rp ${(a / 1e12).toFixed(2).replace(".", ",")} T`;
  if (a >= 1e9) return `${s}Rp ${(a / 1e9).toFixed(1).replace(".", ",")} M`;
  if (a >= 1e6) return `${s}Rp ${(a / 1e6).toFixed(0)} jt`;
  return `${s}Rp ${Math.round(a).toLocaleString("id-ID")}`;
}

function readingBoxHtml(lines) {
  const arr = Array.isArray(lines) ? lines.filter(Boolean) : [];
  if (!arr.length) return "";
  return `<div class="reading-box"><div class="reading-label">Pembacaan Data</div>${arr.map((t) => `<p>${esc(t)}</p>`).join("")}</div>`;
}

function redirectToDecision(ticker = "") {
  const url = new URL("decision.html", location.href);
  if (ticker) url.searchParams.set("ticker", ticker);
  location.replace(url.toString());
}

/* ---------------------------------------------------------------- boot */
async function boot() {
  if (location.hash === "#rencana") {
    const reqTicker = new URLSearchParams(location.search).get("ticker") || "";
    redirectToDecision(reqTicker);
    return;
  }

  try {
    const [dashRes, decRes, intelRes, pulseRes] = await Promise.allSettled([
      fetch("data/dashboard.json", { cache: "no-cache" }),
      fetch("data/decisions.json", { cache: "no-cache" }),
      fetch("data/bandar_intel.json", { cache: "no-cache" }),
      fetch("data/market_pulse.json", { cache: "no-cache" }),
    ]);
    if (dashRes.status !== "fulfilled" || !dashRes.value.ok) {
      const code = dashRes.status === "fulfilled" ? `HTTP ${dashRes.value.status}` : dashRes.reason?.message || "Gagal memuat";
      throw new Error(code);
    }
    state.data = await dashRes.value.json();
    if (decRes.status === "fulfilled" && decRes.value.ok) {
      const decPayload = await decRes.value.json();
      if (Array.isArray(decPayload?.decisions)) {
        state.decisionMeta = decPayload;
        state.decisions = new Map(decPayload.decisions.filter((d) => d?.ticker).map((d) => [d.ticker, d]));
      }
    }
    if (intelRes.status === "fulfilled" && intelRes.value.ok) {
      state.intel = await intelRes.value.json().catch(() => null);
    }
    if (pulseRes.status === "fulfilled" && pulseRes.value.ok) {
      state.marketPulse = await pulseRes.value.json().catch(() => null);
    }
  } catch (err) {
    $("#view").innerHTML = `<div class="panel"><div class="panel-body">
      <div class="empty">
        <b>Data belum bisa dibaca.</b><br>
        ${esc(err.message)}<br><br>
        Jalankan <code>python scripts/build_data.py</code> lalu buka lewat server lokal:<br>
        <code>python -m http.server 8181 --bind 127.0.0.1</code>
      </div></div></div>`;
    return;
  }

  const m = state.data.meta;
  const decItems = [...state.decisions.values()];
  const anyStale = decItems.some((d) => d.data_quality_status === "stale") ||
    (Number.isFinite(Date.parse(m.dataAsOf)) && Date.now() - Date.parse(m.dataAsOf) > 3 * 86400000);
  $("#side-asof").textContent = `Data per ${m.dataAsOf}${anyStale ? " (histori)" : ""}`;
  $("#stamp-date").textContent = anyStale ? `${m.dataAsOf} · Histori` : m.dataAsOf;
  $("#stamp").classList.toggle("is-stale", anyStale);
  if ($("#count-cal")) $("#count-cal").textContent = state.data.pairs.length;
  if ($("#count-camp")) $("#count-camp").textContent = state.data.pairs.length;
  if ($("#count-serok")) $("#count-serok").textContent = state.data.pairs.filter((p) => p.net24 > 0).length;
  const aCount = decItems.filter((d) => d.rating === "A").length;
  const bCount = decItems.filter((d) => d.rating === "B").length;
  const planBadge = $("#count-plan");
  if (decItems.length) {
    planBadge.textContent = aCount > 0 ? `${aCount} A` : bCount > 0 ? `${bCount} B` : "0 A";
    planBadge.title = `${aCount} Buy Setup (A) · ${bCount} Watchlist Aktif (B)`;
  } else {
    planBadge.textContent = "—";
  }

  restoreTheme();
  wireChrome();
  window.addEventListener("hashchange", () => {
    const r = location.hash.replace("#", "") || "ringkasan";
    if (r === "rencana") { redirectToDecision(); return; }
    if (ROUTES[r]) navigate(r, false);
  });
  const initial = location.hash.replace("#", "");
  navigate(ROUTES[initial] ? initial : "ringkasan", false);
}

/* ---------------------------------------------------------------- chrome */
function wireChrome() {
  $$("#nav button.nav-item[data-route]").forEach((btn) =>
    btn.addEventListener("click", () => navigate(btn.dataset.route)),
  );

  $("#theme-btn").addEventListener("click", () => {
    const cur = document.documentElement.dataset.theme;
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("bd-theme", next);
  });

  $("#drawer-close").addEventListener("click", closeDrawer);
  $("#scrim").addEventListener("click", () => {
    closeDrawer();
    $("#sidebar").dataset.open = "false";
  });

  $("#menu-btn").addEventListener("click", () => {
    const open = $("#sidebar").dataset.open === "true";
    $("#sidebar").dataset.open = String(!open);
    $("#scrim").dataset.open = String(!open);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDrawer();
  });

  const mq = window.matchMedia("(max-width: 1080px)");
  const applyMq = () => { $("#menu-btn").style.display = mq.matches ? "grid" : "none"; };
  mq.addEventListener("change", applyMq);
  applyMq();
}

function restoreTheme() {
  const saved = localStorage.getItem("bd-theme");
  if (saved) document.documentElement.dataset.theme = saved;
}

function navigate(route, push = true) {
  state.route = route;
  if (push) location.hash = route;
  $$("#nav .nav-item").forEach((b) => {
    if (b.dataset.route === route) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  const meta = ROUTES[route];
  $("#page-title").textContent = meta.title;
  $("#page-sub").textContent = meta.sub;
  $("#sidebar").dataset.open = "false";
  if (window.matchMedia("(max-width: 1080px)").matches) $("#scrim").dataset.open = "false";
  window.scrollTo({ top: 0 });
  render();
}

function render() {
  const view = $("#view");
  const fn = {
    ringkasan: viewRingkasan,
    kalender: viewKalender,
    kampanye: viewKampanye,
    serok: viewSerok,
    asing: viewAsing,
    akumulasi: viewAkumulasi,
    konglomerasi: viewKonglomerasi,
  }[state.route] || viewRingkasan;
  view.innerHTML = fn();
  wireView();
}

/* ---------------------------------------------------------------- shared bits */
function pairBadge(p) {
  const m = getBrokerMeta(p.broker, p.brokerName, p.origin);
  return `<span class="chip ${m.chipClass} ${m.colorClass}" title="${esc(m.tooltip)}"><i class="brk-dot" aria-hidden="true"></i>${esc(m.categoryLabel)}</span>`;
}

function kpi(label, value, foot, cls = "") {
  return `<div class="kpi">
    <div class="kpi-label">${esc(label)}</div>
    <div class="kpi-value ${cls === "plain" ? "plain" : cls}">${value}</div>
    <div class="kpi-foot">${foot}</div>
  </div>`;
}

function weekLabel(w) {
  const ds = state.data.weeks[w];
  const a = ds[0], b = ds[ds.length - 1];
  return `${dayOnly(a)}–${dayOnly(b)} ${monthShort(b)}`;
}

function ihsgWeek(w) {
  const { dates, ihsg } = state.data;
  const ds = state.data.weeks[w];
  const idx = dates.indexOf(ds[0]);
  const prev = idx > 0 ? ihsg[dates[idx - 1]].close : ihsg[ds[0]].close - ihsg[ds[0]].chg;
  const last = ihsg[ds[ds.length - 1]].close;
  return { chg: (last / prev - 1) * 100, level: last };
}

function openDrawer(code, trigger = null) {
  const p = state.data.pairs.find((x) => x.code === code);
  if (!p) return;
  state.pair = code;
  state.drawerTrigger = trigger || document.activeElement;
  const dates = state.data.dates;
  const dec = state.decisions.get(p.ticker);
  const t = state.data.tickers[p.ticker];

  const bmDrawer = getBrokerMeta(p.broker, p.brokerName, p.origin);
  $("#drawer-title").textContent = `${p.broker} · ${p.ticker}`;
  $("#drawer-title").title = bmDrawer.tooltip;
  $("#drawer-sub").innerHTML = `<span class="brk-pill ${bmDrawer.colorClass}" title="${esc(bmDrawer.tooltip)}"><i class="brk-dot" aria-hidden="true"></i>${esc(bmDrawer.name)} (${esc(bmDrawer.categoryLabel)})</span> · <span class="tag ${tagClass(p.verdict)}">${esc(p.verdict)}</span>`;

  const rows = [
    [`Net ${dates.length} sesi`, `<b class="${sign(p.net24)}">${rp(p.net24)}</b>`],
    ["Net 66 sesi (3 bln)", `<b class="${sign(p.net66)}">${rp(p.net66)}</b>`],
    ["Hari net beli", `${p.buyDays}/${p.buyDays + p.sellDays} (${p.buyRatio}%)`],
    ["Net cost (est.)", num(p.netCost)],
    ["VWAP beli / jual", `${num(p.vwapBuy)} / ${num(p.vwapSell)}`],
    ["Harga terakhir", num(p.close)],
    ["Cost vs harga", `<b class="${sign(p.unreal)}">${pct(p.unreal)}</b>`],
    ["Serapan vs turnover", p.absorp === null ? "—" : `${num(p.absorp, 2)}%`],
    ["Korelasi flow↔harga", num(p.corr, 2)],
    ["Posisi cost di range", p.costPos === null ? "—" : `${num(p.costPos)}%`],
  ];

  const weekly = sortWeeksDesc(state.data.weeks)
    .map((w) => `<div class="card-row"><span>${w} · ${weekLabel(w)}</span><b class="${sign(p.weekly[w])}">${rp(p.weekly[w])}</b></div>`)
    .join("");

  const decTone = dec?.rating === "A" ? "tag-acc" : dec?.rating === "B" ? "tag-warn" : dec?.rating === "D" ? "tag-dist" : "tag-neutral";
  const decisionBlock = `<div class="panel" style="margin-top:10px">
    <div class="panel-head"><h2>Vonis Decision Engine · ${esc(p.ticker)}</h2><span class="right">${dec ? `<span class="tag ${decTone}">Rating ${esc(dec.rating)}</span>` : '<span class="tag tag-neutral">—</span>'}</span></div>
    <div class="panel-body">
      ${dec ? `<dl class="kv">
        <dt>Keputusan</dt><dd>${esc(dec.decision)}</dd>
        <dt>Status data</dt><dd>${esc(dec.data_quality_status)} (${esc(dec.data_as_of)})</dd>
        <dt>Flow / Fase</dt><dd>${esc(dec.flow)} / ${esc(dec.phase)}</dd>
        <dt>Skor audit</dt><dd>${dec.score?.total == null ? "—" : `${dec.score.total}/${dec.score.max}`}</dd>
        <dt>Blocker utama</dt><dd style="text-align:right;max-width:210px;white-space:normal">${esc(dec.whyNotBuyNow || "Lolos seluruh gerbang")}</dd>
      </dl>` : `<p class="mut" style="margin:0 0 8px">Snapshot Decision Engine belum tersedia.</p>`}
      <div style="margin-top:10px">
        <a class="btn-decision" href="decision.html?ticker=${encodeURIComponent(p.ticker)}">Buka Decision &amp; Rencana ${esc(p.ticker)} →</a>
      </div>
    </div>
  </div>`;

  $("#drawer-body").innerHTML = `
    <div class="panel">
      <div class="panel-head"><h2>Aliran harian</h2><span class="right">${dmy(dates[0])} – ${dmy(dates[dates.length - 1])}</span></div>
      <div class="panel-body">${flowBars(p.flow, dates, { h: 58 })}</div>
    </div>
    <div class="panel" style="margin-top:10px">
      <div class="panel-head"><h2>Metrik kampanye</h2><span class="right">${p.origin}</span></div>
      <div class="panel-body"><dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl></div>
    </div>
    <div class="panel" style="margin-top:10px">
      <div class="panel-head"><h2>Net per minggu</h2></div>
      <div class="panel-body">${weekly}</div>
    </div>
    ${decisionBlock}
    <div class="note" style="margin-top:12px">
      Net cost = net value ÷ (net lot × 100), bukan rata-rata tanggal. Cost di bawah harga hanya
      berarti posisi mereka profit — bukan jaminan harga naik.
    </div>
    <div class="note">
      ${t ? `ATR14 ${num(t.tech.atr14)} (${num(t.tech.atr_pct, 1)}% harga) · MA20 ${num(t.tech.ma20)} · close ${num(t.close[dates[dates.length - 1]])}` : ""}
    </div>`;

  $("#drawer").dataset.open = "true";
  $("#drawer").setAttribute("aria-hidden", "false");
  $("#scrim").dataset.open = "true";
  $$(".card, table.tbl tbody tr").forEach((n) => n.classList.toggle("is-active", n.dataset.code === code));
  $("#drawer-close").focus();
}

function closeDrawer() {
  const trigger = state.drawerTrigger;
  state.pair = null;
  state.drawerTrigger = null;
  $("#drawer").dataset.open = "false";
  $("#drawer").setAttribute("aria-hidden", "true");
  $("#scrim").dataset.open = "false";
  $$(".is-active").forEach((n) => n.classList.remove("is-active"));
  if (trigger && typeof trigger.focus === "function" && document.contains(trigger)) trigger.focus();
}

/* ---------------------------------------------------------------- view: ringkasan */
function viewRingkasan() {
  const d = state.data;
  const dates = d.dates;
  const last = dates[dates.length - 1];

  const acc = d.pairs.filter((p) => p.net24 > 0);
  const dist = d.pairs.filter((p) => p.net24 < 0);

  const ih = d.ihsg[last];
  const first = dates[0];
  const ihRet = (ih.close / d.ihsg[first].close - 1) * 100;

  // Net asing/lokal TANPA filter tanda: ini flow agregat, bukan "jumlah yang beli".
  // Menjumlahkan hanya pasangan positif adalah artefak seleksi, bukan flow pasar.
  const fHas = d.breadth.some((b) => typeof b.foreignNet === "number");
  const lHas = d.breadth.some((b) => typeof b.localNet === "number");
  const gHas = d.breadth.some((b) => typeof b.govNet === "number");
  const fSum = fHas ? d.breadth.reduce((a, b) => a + (typeof b.foreignNet === "number" ? b.foreignNet : 0), 0) : null;
  const lSum = lHas ? d.breadth.reduce((a, b) => a + (typeof b.localNet === "number" ? b.localNet : 0), 0) : null;
  const gSum = gHas ? d.breadth.reduce((a, b) => a + (typeof b.govNet === "number" ? b.govNet : 0), 0) : null;
  const lastB = d.breadth[d.breadth.length - 1];

  const topAcc = [...d.pairs].sort((a, b) => b.score.score - a.score.score).slice(0, 6);
  const dis = [...d.pairs].filter((p) => p.net24 < 0).sort((a, b) => a.net24 - b.net24);

  const kpis = `<div class="kpis k5">
    ${kpi("IHSG", num(ih.close, 1), `${pct(ihRet)} sejak ${dmy(first)}`, sign(ihRet))}
    ${kpi(`Net asing ${dates.length} sesi`, rp(fSum), "agregat sampel, bertanda", sign(fSum))}
    ${kpi(`Net lokal ${dates.length} sesi`, rp(lSum), `pemerintah <b class="${sign(gSum)}">${rp(gSum)}</b>`, sign(lSum))}
    ${kpi("Breadth sesi terakhir", `${lastB.ups}/${lastB.total}`, `sampel ${lastB.total} ticker`, "plain")}
    ${kpi("Pasangan distribusi", `${dist.length}/${d.pairs.length}`, dist.map((p) => p.code).join(" · ") || "—", "plain")}
  </div>`;

  const weekly = sortWeeksDesc(d.weeks)
    .map((w) => {
      const iw = ihsgWeek(w);
      const accW = d.pairs
        .map((p) => ({ p, v: p.weekly[w] ?? 0 }))
        .filter((x) => x.v >= 150)
        .sort((a, b) => b.v - a.v)
        .slice(0, 3);
      const disW = d.pairs
        .map((p) => ({ p, v: p.weekly[w] ?? 0 }))
        .filter((x) => x.v <= -100)
        .sort((a, b) => a.v - b.v)
        .slice(0, 2);
      return `<div class="panel">
        <div class="panel-head">
          <h2>${w}</h2><span class="hint">${weekLabel(w)}</span>
          <span class="right ${sign(iw.chg)}">IHSG ${pct(iw.chg, 2)}</span>
        </div>
        <div class="panel-body">
          <div class="kpi-label">Akumulasi terbesar</div>
          <div style="font-size:12px;line-height:1.5;margin-bottom:5px">
            ${accW.map((x) => { const m = getBrokerMeta(x.p.broker, x.p.brokerName, x.p.origin); return `<span class="mono" title="${esc(m.tooltip)}"><i class="brk-dot ${m.colorClass}" aria-hidden="true" style="margin-right:3px"></i>${esc(x.p.code)}</span> <b class="up">${rp(x.v)}</b>`; }).join(" · ") || '<span class="mut">tidak ada yang dominan</span>'}
          </div>
          <div class="kpi-label">Distribusi terbesar</div>
          <div style="font-size:12px;line-height:1.5">
            ${disW.map((x) => { const m = getBrokerMeta(x.p.broker, x.p.brokerName, x.p.origin); return `<span class="mono" title="${esc(m.tooltip)}"><i class="brk-dot ${m.colorClass}" aria-hidden="true" style="margin-right:3px"></i>${esc(x.p.code)}</span> <b class="dn">${rp(x.v)}</b>`; }).join(" · ") || '<span class="mut">—</span>'}
          </div>
        </div>
      </div>`;
    })
    .join("");

  const flowRows = d.breadth
    .slice(-8)
    .reverse()
    .map(
      (b) => `<tr>
      <td class="l mono">${dmy(b.date)} <span class="em">${dow(b.date)}</span></td>
      <td>${b.ups}/${b.total}</td>
      <td class="${sign(b.foreignNet)}">${rp(b.foreignNet)}</td>
      <td class="${sign(b.localNet)}">${rp(b.localNet)}</td>
      <td class="${sign(b.govNet)}">${rp(b.govNet)}</td>
    </tr>`,
    )
    .join("");

  const v = d.validation;
  const valBlock = v
    ? `<div class="panel" style="margin-top:14px">
        <div class="panel-head"><h2>Uji daya prediksi sinyal</h2>
          <span class="hint">walk-forward ${v.horizon} sesi ke depan · jendela ${v.window} sesi · ambang ${(v.threshold * 100).toFixed(0)}% hari beli</span>
          <span class="right"><span class="tag ${v.verdict.startsWith("BISA") ? "tag-acc" : v.verdict.startsWith("FILTER") ? "tag-warn" : "tag-dist"}">${esc(v.verdict)}</span></span></div>
        <div class="panel-body">
          <div class="kpis k5" style="border:0">
            ${kpi("Baseline acak", pct(v.aggregate.baselineMean, 2), `win ${num(v.aggregate.baselineWin, 1)}% · n=${num(v.aggregate.baselineSamples)}`, sign(v.aggregate.baselineMean))}
            ${kpi("Setelah sinyal", pct(v.aggregate.signalMean, 2), `win ${num(v.aggregate.signalWin, 1)}% · n=${num(v.aggregate.signalSamples)}`, sign(v.aggregate.signalMean))}
            ${kpi("Excess return", pct(v.aggregate.excessMean, 2), `median ${pct(v.aggregate.excessMedian, 2)}`, sign(v.aggregate.excessMean))}
            ${kpi("Konsistensi", `${v.aggregate.excessPositive}/${v.pairsWithSignal}`, "pasangan dengan excess positif", "plain")}
            ${kpi("Lead-lag L1/L3/L5", `${num(v.aggregate.leadLagMean.L1, 2)} / ${num(v.aggregate.leadLagMean.L3, 2)} / ${num(v.aggregate.leadLagMean.L5, 2)}`, "mendekati 0 = tak ada sinyal besok", "plain")}
          </div>
          <div class="note" style="margin-top:9px">${esc(v.verdictNote)}</div>
          <div class="note">
            <b>Kenapa excess +2,41% berbeda dari selisih kedua kartu (+3,89 pp)?</b> Excess dihitung
            <b>berpasangan per pasangan broker–saham</b>: return setelah sinyal dikurangi baseline saham
            itu sendiri, lalu dirata-rata. Selisih dua rata-rata agregat mencampur saham berbeda karakter
            dan ukuran sampel berbeda (n=875 vs n=279), jadi bukan perbandingan yang setara.
          </div>
          ${v.marketContext ? `<div class="note">Konteks periode uji: median universe ${pct(v.marketContext.median)} · hanya ${v.marketContext.up}/${v.marketContext.universe} ticker yang naik. Angka absolut negatif karena periodenya turun, bukan karena sinyalnya salah arah.</div>` : ""}
        </div>
      </div>`
    : "";

  const scoreRows = topAcc
    .map(
      (p) => { const bm = getBrokerMeta(p.broker, p.brokerName, p.origin); return `<tr class="clickable" data-code="${p.code}">
        <td class="l"><span class="tick" title="${esc(bm.tooltip)}">${p.code}</span> ${pairBadge(p)}</td>
        <td class="l"><b class="${p.score.score >= 8 ? "up" : p.score.score >= 5 ? "warn" : "dn"}">${p.score.score}/10</b></td>
        <td class="up">${rp(p.net24)}</td>
        <td>${p.buyDays}/${p.buyDays + p.sellDays}</td>
        <td>${p.netCost === null ? "—" : num(p.netCost)}</td>
        <td class="${sign(p.unreal)}">${pct(p.unreal)}</td>
        <td class="l"><span class="tag ${tagClass(p.verdict)}">${esc(p.verdict)}</span></td>
      </tr>`; }
    )
    .join("");

  const intelItems = state.intel?.items || [];
  const confItems = intelItems.filter((x) => x.confluence2x?.valid || x.decisionRating === "A" || x.decisionRating === "B").slice(0, 4);
  const nearCostItems = intelItems.filter((x) => x.status === "ok" && x.positionContext?.costZone === "IDEAL_NEAR_COST").slice(0, 4);
  const warnItems = intelItems.filter((x) => (x.flags || []).includes("FLOW_TAPE_DIVERGENCE") || x.flowPulse?.phase === "REVERSING").slice(0, 4);

  const renderBriefRows = (rows, emptyTxt, metricFn) => rows.length
    ? `<div class="brief-list">${rows.map((r) => `<a class="brief-row" href="decision.html?ticker=${encodeURIComponent(r.ticker)}"><span class="brief-tick">${esc(r.ticker)}</span><span class="mut">${esc(metricFn(r))}</span></a>`).join("")}</div>`
    : `<div class="mut" style="font-size:12px">${esc(emptyTxt)}</div>`;

  const dailyBriefHtml = intelItems.length
    ? `<section class="daily-brief" id="daily-brief" aria-labelledby="daily-brief-heading">
        <div class="sec-head" style="margin-bottom:8px">
          <h2 id="daily-brief-heading">Daily Action Brief</h2>
          <span class="hint">fokus prioritas hari ini</span>
        </div>
        <div class="brief-grid">
          <div class="brief-card">
            <h3>Konfluensi 2x &amp; Pantau Ketat</h3>
            <div class="brief-sub">Lolos Radar + Intel Bandar 21D atau Rating A/B</div>
            ${renderBriefRows(confItems, "Belum ada konfluensi kuat hari ini.", (r) => `${r.confluence2x?.valid ? "2X" : `Rating ${r.decisionRating || "—"}`} · ${r.campaign?.leader?.brokerCode || "—"}`)}
          </div>
          <div class="brief-card is-warn">
            <h3>Dekat Modal Bandar</h3>
            <div class="brief-sub">Posisi harga −2% s.d +5% dari estimasi cost 21D</div>
            ${renderBriefRows(nearCostItems, "Tidak ada yang di zona ideal modal saat ini.", (r) => `${r.campaign?.leader?.brokerCode || "—"} · ${pct(r.positionContext?.costGapPct, 1)}`)}
          </div>
          <div class="brief-card is-bad">
            <h3>Waspada Divergensi / Reversing</h3>
            <div class="brief-sub">Arus broksum vs Tape/Order Book berlawanan</div>
            ${renderBriefRows(warnItems, "Tidak ada divergensi keras terdeteksi.", (r) => (r.flags || []).includes("FLOW_TAPE_DIVERGENCE") ? "Divergensi OB/Tick" : "Arus Reversing")}
          </div>
        </div>
      </section>`
    : "";

function renderSentimentAndLiquiditySvg(mp) {
  if (!mp?.sentiment?.score) return "";
  const s = mp.sentiment;
  const liq = mp.liquidity || {};
  const k = liq.kpis || {};
  const series = s.series || [];

  // 40D Sentiment Sparkline with Green (>60) / Yellow (40-60) / Red (<40) bands
  const W = 280;
  const H = 68;
  const xStep = series.length > 1 ? W / (series.length - 1) : W;
  const yOf = (val) => H - (Math.max(0, Math.min(100, val)) / 100) * H;
  const pts = series.map((pt, i) => `${(i * xStep).toFixed(1)},${yOf(pt.score).toFixed(1)}`).join(" ");
  const lastX = series.length > 1 ? ((series.length - 1) * xStep).toFixed(1) : "0";
  const lastY = series.length ? yOf(series[series.length - 1].score).toFixed(1) : "34";

  const sentCol = s.score < 40 ? "var(--flow-sell)" : s.score < 60 ? "var(--warn)" : "var(--flow-buy)";
  const compHtml = (s.components || []).map((c) => {
    const col = c.score < 40 ? "var(--flow-sell)" : c.score < 60 ? "var(--warn)" : "var(--flow-buy)";
    return `<div class="sent-comp-item">
      <span class="mut">${esc(c.label)}</span>
      <div class="sent-bar-track"><div class="sent-bar-fill" style="width:${Math.max(4, Math.min(100, c.score))}%;background:${col}"></div></div>
      <b class="num" style="text-align:right">${num(c.score, 0)}</b>
    </div>`;
  }).join("");

  // Liquidity Bar Chart (last 30 sessions vs median dashed line)
  const lSeries = (liq.dailySeries || []).slice(-30);
  const LW = 640;
  const LH = 128;
  const maxL = Math.max(1, ...lSeries.map((x) => x.value || 0), k.medianDailyValue || 0);
  const slot = lSeries.length ? LW / lSeries.length : 20;
  const medY = LH - 18 - ((k.medianDailyValue || 0) / maxL) * (LH - 28);
  const barsSvg = lSeries.map((pt, i) => {
    const bh = Math.max(2, ((pt.value || 0) / maxL) * (LH - 28));
    const x = (i * slot + 1).toFixed(1);
    const y = (LH - 18 - bh).toFixed(1);
    const isLast = i === lSeries.length - 1;
    return `<rect x="${x}" y="${y}" width="${Math.max(3, slot - 3).toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${isLast ? "var(--dom-foreign, #6366f1)" : "color-mix(in srgb, var(--dom-foreign, #6366f1) 42%, transparent)"}" ><title>${esc(pt.date)}: ${esc(idrCompact(pt.value))}</title></rect>`;
  }).join("");

  return `<section class="sec" style="margin-bottom:14px">
    <div class="panel">
      <div class="panel-head"><h2>Sentimen Pasar (6 Komponen)</h2><span class="hint">${series.length} sesi IHSG &amp; universe terpantau</span><span class="right">Data per ${esc(mp.dataAsOf || "—")}</span></div>
      <div class="panel-body">
        ${readingBoxHtml(s.reading)}
        <div class="sent-grid">
          <div>
            <div class="sent-score-row">
              <span class="sent-big" style="color:${sentCol}">${num(s.score, 1)}</span>
              <span class="sent-label">${esc(s.label)}</span>
            </div>
            <svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:300px;height:auto;border-radius:4px;display:block" role="img" aria-label="Grafik sentimen pasar ${series.length} sesi">
              <rect x="0" y="0" width="${W}" height="${(H * 0.4).toFixed(1)}" fill="var(--flow-buy)" opacity="0.14"/>
              <rect x="0" y="${(H * 0.4).toFixed(1)}" width="${W}" height="${(H * 0.2).toFixed(1)}" fill="var(--warn)" opacity="0.14"/>
              <rect x="0" y="${(H * 0.6).toFixed(1)}" width="${W}" height="${(H * 0.4).toFixed(1)}" fill="var(--flow-sell)" opacity="0.16"/>
              ${pts ? `<polyline fill="none" stroke="var(--color-foreground)" stroke-width="2" points="${pts}"/>` : ""}
              ${series.length ? `<circle cx="${lastX}" cy="${lastY}" r="3.5" fill="${sentCol}"/>` : ""}
            </svg>
            <div class="mut" style="font-size:11.5px;margin-top:6px">
              ${s.stats?.fearDays20 ?? 0} dari ${s.stats?.windowSessions ?? 0} sesi terakhir di zona Fear · Sesi terakhir: <b>${s.stats?.ups ?? 0}</b> naik / <b>${s.stats?.downs ?? 0}</b> turun
            </div>
          </div>
          <div class="sent-comp-list">${compHtml}</div>
        </div>
      </div>
    </div>

    <div class="panel" style="margin-top:12px">
      <div class="panel-head"><h2>Likuiditas Pasar Harian</h2><span class="hint">median nilai transaksi 20S vs ${lSeries.length} sesi terakhir</span>
        <span class="right">Median 20S: <b class="num">${esc(idrCompact(k.medianDailyValue).replace("+", ""))}</b></span></div>
      <div class="panel-body">
        ${readingBoxHtml(liq.reading)}
        <div class="kpis k5" style="margin-bottom:10px">
          ${kpi("Median 20S / Hari", idrCompact(k.medianDailyValue).replace("+", ""), `60S: ${idrCompact(k.medianLongValue).replace("+", "")}`, "plain")}
          ${kpi("vs Median 60S", k.vsLongMedianPct == null ? "—" : `${k.vsLongMedianPct > 0 ? "+" : ""}${num(k.vsLongMedianPct, 1)}%`, "pergeseran likuiditas", k.vsLongMedianPct >= 0 ? "up" : "dn")}
          ${kpi("vs 20S Sebelumnya", k.vsPriorPeriodPct == null ? "—" : `${k.vsPriorPeriodPct > 0 ? "+" : ""}${num(k.vsPriorPeriodPct, 1)}%`, "tren aktivitas", k.vsPriorPeriodPct >= 0 ? "up" : "dn")}
          ${kpi("Saham Likuid EOD", k.liquidStockCount != null ? `${k.liquidStockCount} saham` : "—", "turnover ≥ Rp 10 M/hari", "plain")}
          ${kpi("Konsentrasi Top-10", k.top10SharePct != null ? `${num(k.top10SharePct, 1)}%` : "—", (k.topLiquidityLeaders || []).slice(0, 2).map((x) => x.ticker).join(", ") || "—", "plain")}
        </div>
        ${lSeries.length ? `<svg viewBox="0 0 ${LW} ${LH}" style="width:100%;height:auto;display:block" role="img" aria-label="Grafik likuiditas transaksi harian vs median">
          ${barsSvg}
          <line x1="0" y1="${medY.toFixed(1)}" x2="${LW}" y2="${medY.toFixed(1)}" stroke="var(--dom-foreign, #6366f1)" stroke-width="1.5" stroke-dasharray="5 4"/>
          <text x="6" y="${Math.max(11, medY - 4).toFixed(1)}" font-size="10.5" fill="var(--color-foreground)" font-weight="600">median 20S: ${esc(idrCompact(k.medianDailyValue).replace("+", ""))}</text>
          <text x="2" y="${LH - 4}" font-size="10.5" fill="var(--color-muted-foreground)">${esc(lSeries[0].date)}</text>
          <text x="${LW - 2}" y="${LH - 4}" font-size="10.5" text-anchor="end" fill="var(--color-muted-foreground)">${esc(lSeries[lSeries.length - 1].date)}</text>
        </svg>` : ""}
      </div>
    </div>
  </section>`;
}

  return `
  ${renderSentimentAndLiquiditySvg(state.marketPulse)}
  ${dailyBriefHtml}
  ${kpis}

  <div class="grid-2" style="margin-top:14px">
    <div class="panel">
      <div class="panel-head"><h2>IHSG &amp; Net Asing</h2><span class="hint">${dmy(dates[0])} – ${dmy(last)} · ${dates.length} sesi</span>
        <span class="right"><b class="mono">${num(ih.close, 1)}</b> <b class="${sign(ihRet)}">${pct(ihRet)}</b> <span class="mut">· hari ini</span> <span class="${sign(ih.chg)}">${pct(ih.chg, 2)}</span></span></div>
      <div class="panel-body">${renderIhsgChart(dates, d.ihsg, d.breadth)}</div>
    </div>
    <div class="panel">
      <div class="panel-head"><h2>Breadth sampel</h2><span class="hint">% ticker naik (skala 0–100%)</span>
        <span class="right">terakhir <b class="${lastB.ups * 2 >= lastB.total ? "up" : "dn"}">${lastB.ups}/${lastB.total}</b> (${d.meta.sampleSize} ticker)</span></div>
      <div class="panel-body">${renderBreadthChart(dates, d.breadth)}</div>
    </div>
  </div>

  ${valBlock}

  <div class="sec" style="margin-top:16px">
    <div class="sec-head"><h2>Skor setup tertinggi</h2>
      <span class="hint">0–10 sesuai skill bandarmologi: konsistensi, VWAP, struktur, serapan, aktor, likuiditas</span></div>
    <div class="panel"><div class="panel-body tight"><div class="tbl-wrap"><table class="tbl">
      <thead><tr><th class="l">Pasangan</th><th class="l">Skor</th><th>Net ${dates.length}h</th><th>Hari beli</th><th>Net cost</th><th>vs harga</th><th class="l">Vonis</th></tr></thead>
      <tbody>${scoreRows}</tbody>
    </table></div></div></div>
  </div>

  <div class="sec" style="margin-top:16px">
    <div class="sec-head"><h2>Rotasi mingguan</h2><span class="hint">ambang: akumulasi ≥ Rp 150 M · distribusi ≤ −Rp 100 M per minggu</span></div>
    <div class="grid-3">${weekly}</div>
  </div>

  <div class="sec" style="margin-top:16px">
    <div class="panel">
      <div class="panel-head"><h2>Net asing / lokal / pemerintah harian</h2>
        <span class="hint">sampel ${d.meta.sampleSize} ticker likuid, Rp miliar</span>
        <span class="right">8 sesi terakhir</span></div>
      <div class="panel-body tight"><div class="tbl-wrap"><table class="tbl">
        <thead><tr><th class="l">Tanggal</th><th>Naik</th><th>Net asing</th><th>Net lokal</th><th>Pemerintah</th></tr></thead>
        <tbody>${flowRows}</tbody>
      </table></div></div>
    </div>
    <div class="note" style="margin-top:8px">${esc(d.meta.sampleNote)} Ketiga kolom harus saling menutup mendekati nol — itu bukti hitungannya utuh. Kalau tidak, ada kelompok investor yang belum terklasifikasi.</div>
  </div>

  ${footerNote()}`;
}

/* ---------------------------------------------------------------- view: kalender */
function viewKalender() {
  const d = state.data;
  const dates = sortDesc(d.dates);
  let pairs = d.pairs;

  if (state.calFilter === "acc") pairs = pairs.filter((p) => p.net24 > 0);
  if (state.calFilter === "dist") pairs = pairs.filter((p) => p.net24 < 0);
  if (state.calQuery) {
    const q = state.calQuery.toLowerCase();
    pairs = pairs.filter(
      (p) => p.code.toLowerCase().includes(q) || p.ticker.toLowerCase().includes(q) || p.brokerName.toLowerCase().includes(q),
    );
  }

  if (!pairs.length) {
    return `<div class="panel"><div class="empty">Tidak ada pasangan yang cocok dengan filter.</div></div>`;
  }

  const tickers = [];
  pairs.forEach((p) => { if (!tickers.includes(p.ticker)) tickers.push(p.ticker); });

  const head1 = [`<th class="c-dh" rowspan="2">Tanggal</th>`];
  tickers.forEach((t) => {
    const ps = pairs.filter((p) => p.ticker === t);
    const chg = d.tickers[t]?.chgPeriod ?? 0;
    const close = d.tickers[t]?.tech?.close ?? null;
    head1.push(`<th class="c-grp" colspan="${ps.length + 1}">
      <b>${t}</b><span>${num(close)} <i class="${sign(chg)}">${pct(chg)}</i></span></th>`);
  });
  head1.push("</tr><tr>");
  tickers.forEach((t) => {
    pairs.filter((p) => p.ticker === t).forEach((p) => {
      const bm = getBrokerMeta(p.broker, p.brokerName, p.origin);
      head1.push(`<th class="c-brk ${bm.colorClass}" title="${esc(bm.tooltip)} · ${esc(p.verdict)} · ${rp(p.net24)}"><i class="brk-dot" aria-hidden="true" style="margin-right:3px"></i>${p.broker}</th>`);
    });
    head1.push(`<th class="c-pct">%</th>`);
  });

  const body = [];
  let cur = null;
  dates.forEach((dt) => {
    const w = Object.keys(d.weeks).find((k) => d.weeks[k].includes(dt));
    if (w !== cur) {
      cur = w;
      const iw = ihsgWeek(w);
      const accN = d.pairs.filter((p) => (p.weekly[w] ?? 0) >= 150).length;
      const disN = d.pairs.filter((p) => (p.weekly[w] ?? 0) <= -100).length;
      body.push(`<tr class="c-band"><td class="c-date">${w}</td>
        <td class="c-note" colspan="${pairs.length + tickers.length}">
          IHSG <b class="${sign(iw.chg)}">${pct(iw.chg, 2)}</b> → ${num(iw.level, 1)}
          <span class="mut"> · ${accN} pasangan net beli ≥ Rp 150 M · ${disN} net jual ≤ −Rp 100 M</span>
        </td></tr>`);
    }
    body.push(`<tr><td class="c-date">${dmy(dt)}<i>${dow(dt)}</i></td>`);
    tickers.forEach((t) => {
      pairs.filter((p) => p.ticker === t).forEach((p) => {
        const v = p.flow[dt];
        if (v === undefined) {
          body.push(`<td class="c-cell flat">·</td>`);
        } else {
          const mag = Math.min(Math.abs(v) / 250, 1);
          const cls = v > 0 ? "buy" : v < 0 ? "sell" : "flat";
          body.push(`<td class="c-cell ${cls}" style="--a:${mag.toFixed(2)}" data-code="${p.code}" title="${p.code} · ${dmy(dt)} · ${rp(v)}">${cell(v)}</td>`);
        }
      });
      const g = d.tickers[t]?.chg?.[dt];
      body.push(`<td class="c-pct ${sign(g)}">${g === undefined ? "—" : num(g, 1)}</td>`);
    });
    body.push("</tr>");
  });

function renderForeignRetailCharts(mp) {
  const fvr = mp?.foreignVsRetail;
  const wSeries = fvr?.weeklySeries || [];
  if (!wSeries.length) return "";
  const maxBar = Math.max(1, ...wSeries.flatMap((w) => [Math.abs(w.foreignNet || 0), Math.abs(w.domesticNet || 0)]));
  const maxCum = Math.max(1, ...wSeries.flatMap((w) => [Math.abs(w.cumForeignNet || 0), Math.abs(w.cumDomesticNet || 0)]));
  const ihVals = wSeries.map((w) => w.ihsgClose).filter((v) => typeof v === "number" && Number.isFinite(v));
  const minIh = Math.min(...ihVals, 0);
  const maxIh = Math.max(...ihVals, 1);

  const W = 680;
  const H = 185;
  const padL = 12;
  const padR = 12;
  const padT = 18;
  const padB = 26;
  const midY = padT + (H - padT - padB) / 2;
  const halfH = (H - padT - padB) / 2 - 6;
  const slot = (W - padL - padR) / wSeries.length;
  const bw = Math.max(4, Math.min(16, slot * 0.34));

  const yIh = (v) => padT + (1 - (v - minIh) / Math.max(1, maxIh - minIh)) * (H - padT - padB);
  const ihPts = wSeries.map((w, i) => w.ihsgClose != null ? `${(padL + i * slot + slot / 2).toFixed(1)},${yIh(w.ihsgClose).toFixed(1)}` : null).filter(Boolean).join(" ");

  const weekBars = wSeries.map((w, i) => {
    const cx = padL + i * slot + slot / 2;
    const yf = midY - (w.foreignNet / maxBar) * halfH;
    const yd = midY - (w.domesticNet / maxBar) * halfH;
    const fb = `<rect x="${(cx - bw - 1).toFixed(1)}" y="${Math.min(midY, yf).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, Math.abs(yf - midY)).toFixed(1)}" rx="2" fill="var(--dom-foreign, #8b5cf6)"><title>${esc(w.week)}: Asing ${esc(idrCompact(w.foreignNet))}</title></rect>`;
    const db = `<rect x="${(cx + 1).toFixed(1)}" y="${Math.min(midY, yd).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, Math.abs(yd - midY)).toFixed(1)}" rx="2" fill="var(--flow-buy)"><title>${esc(w.week)}: Domestik ${esc(idrCompact(w.domesticNet))}</title></rect>`;
    const lbl = (i === 0 || i === wSeries.length - 1 || i % 3 === 0) ? `<text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--color-muted-foreground)">${esc(w.week.slice(2))}</text>` : "";
    return fb + db + lbl;
  }).join("");

  const cumF = wSeries.map((w, i) => `${(padL + i * slot + slot / 2).toFixed(1)},${(midY - (w.cumForeignNet / maxCum) * halfH).toFixed(1)}`).join(" ");
  const cumD = wSeries.map((w, i) => `${(padL + i * slot + slot / 2).toFixed(1)},${(midY - (w.cumDomesticNet / maxCum) * halfH).toFixed(1)}`).join(" ");
  const lastW = wSeries[wSeries.length - 1];

  return `<div class="sec" style="margin-bottom:14px">
    <div class="panel">
      <div class="panel-head"><h2>Pergerakan Asing vs Domestik &amp; Akumulasi Kumulatif</h2>
        <span class="hint">${wSeries.length} minggu perdagangan IHSG</span>
        <span class="right">Kumulatif Asing <b class="${sign(lastW.cumForeignNet)}">${esc(idrCompact(lastW.cumForeignNet))}</b> · Domestik <b class="${sign(lastW.cumDomesticNet)}">${esc(idrCompact(lastW.cumDomesticNet))}</b></span></div>
      <div class="panel-body">
        ${readingBoxHtml(fvr.reading)}
        <div class="grid-2">
          <div>
            <div class="kpi-label" style="margin-bottom:6px">Aliran Net Mingguan (Ungu = Asing · Hijau = Domestik · Biru = IHSG)</div>
            <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block" role="img" aria-label="Grafik aliran mingguan Asing vs Domestik">
              <line x1="${padL}" y1="${midY}" x2="${W - padR}" y2="${midY}" stroke="var(--color-border)"/>
              ${weekBars}
              ${ihPts ? `<polyline fill="none" stroke="#3b82f6" stroke-width="2" points="${ihPts}"/>` : ""}
            </svg>
          </div>
          <div>
            <div class="kpi-label" style="margin-bottom:6px">Akumulasi Kumulatif vs IHSG (Putus-putus = IHSG)</div>
            <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block" role="img" aria-label="Grafik akumulasi kumulatif Asing vs Domestik">
              <line x1="${padL}" y1="${midY}" x2="${W - padR}" y2="${midY}" stroke="var(--color-border)"/>
              <polyline fill="none" stroke="var(--dom-foreign, #8b5cf6)" stroke-width="2.4" points="${cumF}"/>
              <polyline fill="none" stroke="var(--flow-buy)" stroke-width="2.4" points="${cumD}"/>
              ${ihPts ? `<polyline fill="none" stroke="#3b82f6" stroke-width="1.8" stroke-dasharray="4 3" points="${ihPts}"/>` : ""}
              <text x="${W - padR}" y="${padT + 10}" text-anchor="end" font-size="11" fill="var(--flow-buy)" font-weight="600">Domestik ${esc(idrCompact(lastW.cumDomesticNet))}</text>
              <text x="${W - padR}" y="${H - padB - 6}" text-anchor="end" font-size="11" fill="var(--dom-foreign, #8b5cf6)" font-weight="600">Asing ${esc(idrCompact(lastW.cumForeignNet))}</text>
            </svg>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

  return `
  ${renderForeignRetailCharts(state.marketPulse)}
  <div class="panel">
    <div class="toolbar">
      <div class="seg" role="group" aria-label="Filter arah flow">
        <button data-filter="all" aria-pressed="${state.calFilter === "all"}">Semua</button>
        <button data-filter="acc" aria-pressed="${state.calFilter === "acc"}">Akumulasi</button>
        <button data-filter="dist" aria-pressed="${state.calFilter === "dist"}">Distribusi</button>
      </div>
      <label class="search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
        <input type="search" id="cal-q" placeholder="broker / ticker" value="${esc(state.calQuery)}" aria-label="Cari broker atau ticker">
      </label>
      <div class="legend" style="margin-left:auto">
        <span><i style="background:var(--flow-buy)"></i>net beli</span>
        <span><i style="background:var(--flow-sell)"></i>net jual</span>
        <span><i style="background:var(--color-muted)"></i>tipis</span>
        ${brokerLegendHtml()}
      </div>
    </div>
    <div class="cal-scroll">
      <table class="cal" id="cal">
        <thead><tr>${head1.join("")}</tr></thead>
        <tbody>${body.join("")}</tbody>
      </table>
    </div>
  </div>
  <div class="note" style="margin-top:9px">
    Angka sel = net value broker pada pasangan <b>broker·saham</b> hari itu, Rp miliar (otomatis jadi T bila ≥ Rp 1 T).
    Kolom yang hijau penuh dari atas ke bawah = akumulasi bertahap; kolom yang berganti hijau–merah = rotasi atau ambil untung.
    Klik sel untuk membuka detail kampanye.
  </div>
  ${footerNote()}`;
}

/* ---------------------------------------------------------------- view: kampanye */
function viewKampanye() {
  const d = state.data;
  const rows = [...d.pairs].sort((a, b) => (b[state.sortKey] ?? -1e9) - (a[state.sortKey] ?? -1e9));
  if (state.sortDir === "asc") rows.reverse();

  const th = (key, label) =>
    `<th class="sortable" data-sort="${key}" data-dir="${state.sortKey === key ? state.sortDir : ""}">${label}</th>`;

  const body = rows
    .map(
      (p) => { const bm = getBrokerMeta(p.broker, p.brokerName, p.origin); return `<tr class="clickable" data-code="${p.code}">
      <td class="l"><span class="tick" title="${esc(bm.tooltip)}">${p.code}</span><div class="em" title="${esc(bm.tooltip)}">${esc(bm.name)}</div></td>
      <td>${pairBadge(p)}</td>
      <td class="l"><span class="tag ${tagClass(p.verdict)}">${esc(p.verdict)}</span></td>
      <td class="${sign(p.net24)}">${rp(p.net24)}</td>
      <td class="${sign(p.net66)}">${rp(p.net66)}</td>
      <td>${p.buyDays}/${p.buyDays + p.sellDays}</td>
      <td>${p.netCost === null ? "—" : num(p.netCost)}</td>
      <td class="${sign(p.unreal)}">${pct(p.unreal)}</td>
      <td>${p.absorp === null ? "—" : num(p.absorp, 2) + "%"}</td>
      <td>${num(p.corr, 2)}</td>
      <td>${p.costPos === null ? "—" : num(p.costPos) + "%"}</td>
    </tr>`; }
    )
    .join("");

  const nSess = d.meta?.period?.sessions ?? d.dates.length;
  const netColLabel = `Net ${nSess}h`;
  const cards = rows
    .map((p) => {
      const pos = p.costPos;
      const bar = pos === null
        ? ""
        : `<div class="posbar"><i style="left:${Math.max(0, Math.min(pos, 100))}%"></i></div>
           <div class="poslabel"><span>range rendah</span><span>cost di ${num(pos)}%</span><span>range tinggi</span></div>`;
      return `<article class="card" data-code="${p.code}" tabindex="0" role="button" aria-label="Detail ${p.code}">
        <div class="card-top"><span class="card-pair">${p.code}</span>${pairBadge(p)}</div>
        <div class="card-name">${esc(p.brokerName)}</div>
        <span class="tag ${tagClass(p.verdict)}">${esc(p.verdict)}</span>
        <div class="card-rows" style="margin-top:7px">
          <div class="card-row"><span>${netColLabel}</span><b class="${sign(p.net24)}">${rp(p.net24)}</b></div>
          <div class="card-row"><span>Net 66h</span><b class="${sign(p.net66)}">${rp(p.net66)}</b></div>
          <div class="card-row"><span>Hari beli</span><b>${p.buyDays}/${p.buyDays + p.sellDays}</b></div>
          <div class="card-row"><span>Net cost</span><b>${num(p.netCost)}</b></div>
          <div class="card-row"><span>Close</span><b>${num(p.close)}</b></div>
          <div class="card-row"><span>vs cost</span><b class="${sign(p.unreal)}">${pct(p.unreal)}</b></div>
          <div class="card-row"><span>Serapan</span><b>${p.absorp === null ? "—" : num(p.absorp, 2) + "%"}</b></div>
          <div class="card-row"><span>Korelasi</span><b>${num(p.corr, 2)}</b></div>
        </div>
        ${bar}
      </article>`;
    })
    .join("");

function renderForeignRetailCharts(mp) {
  const fvr = mp?.foreignVsRetail;
  const wSeries = fvr?.weeklySeries || [];
  if (!wSeries.length) return "";
  const maxBar = Math.max(1, ...wSeries.flatMap((w) => [Math.abs(w.foreignNet || 0), Math.abs(w.domesticNet || 0)]));
  const maxCum = Math.max(1, ...wSeries.flatMap((w) => [Math.abs(w.cumForeignNet || 0), Math.abs(w.cumDomesticNet || 0)]));
  const ihVals = wSeries.map((w) => w.ihsgClose).filter((v) => typeof v === "number" && Number.isFinite(v));
  const minIh = Math.min(...ihVals, 0);
  const maxIh = Math.max(...ihVals, 1);

  const W = 680;
  const H = 185;
  const padL = 12;
  const padR = 12;
  const padT = 18;
  const padB = 26;
  const midY = padT + (H - padT - padB) / 2;
  const halfH = (H - padT - padB) / 2 - 6;
  const slot = (W - padL - padR) / wSeries.length;
  const bw = Math.max(4, Math.min(16, slot * 0.34));

  const yIh = (v) => padT + (1 - (v - minIh) / Math.max(1, maxIh - minIh)) * (H - padT - padB);
  const ihPts = wSeries.map((w, i) => w.ihsgClose != null ? `${(padL + i * slot + slot / 2).toFixed(1)},${yIh(w.ihsgClose).toFixed(1)}` : null).filter(Boolean).join(" ");

  const weekBars = wSeries.map((w, i) => {
    const cx = padL + i * slot + slot / 2;
    const yf = midY - (w.foreignNet / maxBar) * halfH;
    const yd = midY - (w.domesticNet / maxBar) * halfH;
    const fb = `<rect x="${(cx - bw - 1).toFixed(1)}" y="${Math.min(midY, yf).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, Math.abs(yf - midY)).toFixed(1)}" rx="2" fill="var(--dom-foreign, #8b5cf6)"><title>${esc(w.week)}: Asing ${esc(idrCompact(w.foreignNet))}</title></rect>`;
    const db = `<rect x="${(cx + 1).toFixed(1)}" y="${Math.min(midY, yd).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, Math.abs(yd - midY)).toFixed(1)}" rx="2" fill="var(--flow-buy)"><title>${esc(w.week)}: Domestik ${esc(idrCompact(w.domesticNet))}</title></rect>`;
    const lbl = (i === 0 || i === wSeries.length - 1 || i % 3 === 0) ? `<text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--color-muted-foreground)">${esc(w.week.slice(2))}</text>` : "";
    return fb + db + lbl;
  }).join("");

  const cumF = wSeries.map((w, i) => `${(padL + i * slot + slot / 2).toFixed(1)},${(midY - (w.cumForeignNet / maxCum) * halfH).toFixed(1)}`).join(" ");
  const cumD = wSeries.map((w, i) => `${(padL + i * slot + slot / 2).toFixed(1)},${(midY - (w.cumDomesticNet / maxCum) * halfH).toFixed(1)}`).join(" ");
  const lastW = wSeries[wSeries.length - 1];

  return `<div class="sec" style="margin-bottom:14px">
    <div class="panel">
      <div class="panel-head"><h2>Pergerakan Asing vs Domestik &amp; Akumulasi Kumulatif</h2>
        <span class="hint">${wSeries.length} minggu perdagangan IHSG</span>
        <span class="right">Kumulatif Asing <b class="${sign(lastW.cumForeignNet)}">${esc(idrCompact(lastW.cumForeignNet))}</b> · Domestik <b class="${sign(lastW.cumDomesticNet)}">${esc(idrCompact(lastW.cumDomesticNet))}</b></span></div>
      <div class="panel-body">
        ${readingBoxHtml(fvr.reading)}
        <div class="grid-2">
          <div>
            <div class="kpi-label" style="margin-bottom:6px">Aliran Net Mingguan (Ungu = Asing · Hijau = Domestik · Biru = IHSG)</div>
            <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block" role="img" aria-label="Grafik aliran mingguan Asing vs Domestik">
              <line x1="${padL}" y1="${midY}" x2="${W - padR}" y2="${midY}" stroke="var(--color-border)"/>
              ${weekBars}
              ${ihPts ? `<polyline fill="none" stroke="#3b82f6" stroke-width="2" points="${ihPts}"/>` : ""}
            </svg>
          </div>
          <div>
            <div class="kpi-label" style="margin-bottom:6px">Akumulasi Kumulatif vs IHSG (Putus-putus = IHSG)</div>
            <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block" role="img" aria-label="Grafik akumulasi kumulatif Asing vs Domestik">
              <line x1="${padL}" y1="${midY}" x2="${W - padR}" y2="${midY}" stroke="var(--color-border)"/>
              <polyline fill="none" stroke="var(--dom-foreign, #8b5cf6)" stroke-width="2.4" points="${cumF}"/>
              <polyline fill="none" stroke="var(--flow-buy)" stroke-width="2.4" points="${cumD}"/>
              ${ihPts ? `<polyline fill="none" stroke="#3b82f6" stroke-width="1.8" stroke-dasharray="4 3" points="${ihPts}"/>` : ""}
              <text x="${W - padR}" y="${padT + 10}" text-anchor="end" font-size="11" fill="var(--flow-buy)" font-weight="600">Domestik ${esc(idrCompact(lastW.cumDomesticNet))}</text>
              <text x="${W - padR}" y="${H - padB - 6}" text-anchor="end" font-size="11" fill="var(--dom-foreign, #8b5cf6)" font-weight="600">Asing ${esc(idrCompact(lastW.cumForeignNet))}</text>
            </svg>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

  return `
  ${renderForeignRetailCharts(state.marketPulse)}
  <div class="panel">
    <div class="panel-head"><h2>Tabel kampanye</h2>
      <span class="hint">klik header untuk urut · klik baris untuk detail</span>
      <span class="right">${d.pairs.length} pasangan · ${d.meta.longPeriod.sessions} sesi konteks</span></div>
    <div class="panel-body tight"><div class="tbl-wrap"><table class="tbl">
      <thead><tr>
        <th class="l">Pasangan</th><th>Origin</th><th class="l">Vonis</th>
        ${th("net24", netColLabel)}${th("net66", "Net 66h")}${th("buyDays", "Hari beli")}
        ${th("netCost", "Net cost")}${th("unreal", "vs cost")}${th("absorp", "Serapan")}
        ${th("corr", "Korelasi")}${th("costPos", "Posisi cost")}
      </tr></thead>
      <tbody>${body}</tbody>
    </table></div></div>
  </div>

  <div class="sec" style="margin-top:14px">
    <div class="sec-head"><h2>Kartu kampanye</h2><span class="hint">posisi net cost di rentang 5 minggu</span></div>
    <div class="cards">${cards}</div>
  </div>

  <div class="note" style="margin-top:10px">
    <b>Net 66h</b> memberi konteks durasi: posisi yang sudah dibangun sejak lama bisa tampak "baru masuk" di jendela ${nSess} sesi.
    <b>Serapan</b> = net mereka ÷ total turnover saham; di bawah 1% artinya broker ini bukan penentu harga.
  </div>
  ${footerNote()}`;
}

/* ---------------------------------------------------------------- view: serok */
function viewSerok() {
  const d = state.data;
  const rows = d.pairs.filter((p) => p.net24 > 0 && p.netCost !== null).sort((a, b) => (b.unreal ?? -99) - (a.unreal ?? -99));

  const body = rows
    .map((p) => {
      const below = (p.unreal ?? 0) > 0;
      const bm = getBrokerMeta(p.broker, p.brokerName, p.origin);
      return `<tr class="clickable" data-code="${p.code}">
      <td class="l"><span class="tick" title="${esc(bm.tooltip)}">${p.code}</span><div class="em" title="${esc(bm.tooltip)}">${esc(bm.name)}</div></td>
      <td>${pairBadge(p)}</td>
      <td class="${sign(p.net24)}">${rp(p.net24)}</td>
      <td>${p.buyDays}/${p.buyDays + p.sellDays}</td>
      <td>${num(p.netCost)}</td>
      <td>${num(p.close)}</td>
      <td class="${sign(p.unreal)}"><b>${pct(p.unreal)}</b></td>
      <td>${p.absorp === null ? "—" : num(p.absorp, 2) + "%"}</td>
      <td class="l"><span class="tag ${below ? "tag-acc" : "tag-warn"}">${below ? "di bawah pasar" : "di atas pasar"}</span></td>
    </tr>`;
    })
    .join("");

  const belowCount = rows.filter((p) => (p.unreal ?? 0) > 0).length;
  const thin = rows.filter((p) => (p.absorp ?? 0) < 1);

  return `
  <div class="kpis">
    ${kpi("Net beli terpantau", String(rows.length), "pasangan dengan net cost terukur", "up")}
    ${kpi("Cost di bawah pasar", String(belowCount), "posisi sedang profit", "up")}
    ${kpi("Cost di atas pasar", String(rows.length - belowCount), "nyangkut tipis, belum untung", "dn")}
    ${kpi("Serapan < 1%", String(thin.length), "bukan penentu harga", "")}
  </div>

  <div class="panel" style="margin-top:14px">
    <div class="panel-head"><h2>Cost broker vs harga terakhir</h2>
      <span class="hint">urut dari yang paling di bawah pasar</span></div>
    <div class="panel-body tight"><div class="tbl-wrap"><table class="tbl">
      <thead><tr><th class="l">Pasangan</th><th>Origin</th><th>Net ${d.dates.length}h</th><th>Hari beli</th>
        <th>Net cost</th><th>Close</th><th>Cost vs harga</th><th>Serapan</th><th class="l">Status</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div></div>
  </div>

  <div class="note" style="margin-top:9px">
    <b>Bukan berarti aman.</b> Cost di bawah harga hanya membuktikan posisi mereka profit, bukan bahwa harga akan naik.
    Yang membuatnya layak diikuti: hari beli masih konsisten di sesi terakhir, harga belum menjauh dari net cost, dan
    struktur tidak lower-low.
  </div>
  ${thin.length ? `<div class="note">Serapan di bawah 1%: ${thin.map((p) => `<b>${p.code}</b> (${num(p.absorp, 2)}%)`).join(", ")} — mereka penumpang sabar, bukan penggerak.</div>` : ""}
  ${footerNote()}`;
}

/* ---------------------------------------------------------------- view: asing vs lokal */
function viewAsing() {
  const d = state.data;
  const tickers = Object.keys(d.foreign).sort((a, b) => d.foreign[b].fnet - d.foreign[a].fnet);
  const weeks = Object.keys(d.weeks);

  const rows = tickers
    .map((t) => {
      const v = d.foreign[t];
      const cells = weeks
        .map((w) => `<td class="${sign(v.weekly[w])}">${v.weekly[w] === undefined ? "—" : num(v.weekly[w])}</td>`)
        .join("");
      const dec = state.decisions.get(t);
      const decLabel = dec ? `<a class="tick" style="text-decoration:underline;text-underline-offset:3px" href="decision.html?ticker=${encodeURIComponent(t)}">${esc(dec.rating)} · ${esc(dec.phase)}</a>` : `<a class="mut" href="decision.html?ticker=${encodeURIComponent(t)}">Audit →</a>`;
      return `<tr>
        <td class="l"><a class="tick" href="decision.html?ticker=${encodeURIComponent(t)}">${t}</a></td>
        ${cells}
        <td class="${sign(v.fnet)}"><b>${rp(v.fnet)}</b></td>
        <td class="${sign(v.lnet)}">${rp(v.lnet)}</td>
        <td class="${sign(v.chg)}">${pct(v.chg)}</td>
        <td>${num(v.valPerDay)}</td>
        <td class="l">${decLabel}</td>
      </tr>`;
    })
    .join("");

  const divergence = tickers
    .map((t) => ({ t, ...d.foreign[t] }))
    .filter((x) => x.fnet * x.lnet < 0)
    .sort((a, b) => Math.abs(b.fnet) - Math.abs(a.fnet));

  const divCards = divergence
    .slice(0, 6)
    .map((x) => {
      const foreignBuy = x.fnet > 0;
      return `<div class="card" style="cursor:default">
        <div class="card-top"><span class="card-pair">${x.t}</span>
          <span class="chip ${foreignBuy ? "chip-asing" : "chip-lokal"}" style="margin-left:auto">${foreignBuy ? "asing beli" : "asing jual"}</span></div>
        <div class="card-name">harga 5 minggu <b class="${sign(x.chg)}">${pct(x.chg)}</b></div>
        <div class="card-rows">
          <div class="card-row"><span>Asing</span><b class="${sign(x.fnet)}">${rp(x.fnet)}</b></div>
          <div class="card-row"><span>Lokal</span><b class="${sign(x.lnet)}">${rp(x.lnet)}</b></div>
        </div>
        <div class="note" style="margin-top:7px">
          ${foreignBuy
            ? "Asing serok sementara lokal membuang — pola masuk awal, tapi butuh konfirmasi harga berhenti turun."
            : "Asing guyur sementara lokal menyerok — bisa serok barang murah, bisa jebakan turun. Yang membedakan: harga berhenti turun atau tidak."}
        </div>
      </div>`;
    })
    .join("");

  const wHead = weeks.map((w) => `<th>${w}</th>`).join("");

function renderForeignRetailCharts(mp) {
  const fvr = mp?.foreignVsRetail;
  const wSeries = fvr?.weeklySeries || [];
  if (!wSeries.length) return "";
  const maxBar = Math.max(1, ...wSeries.flatMap((w) => [Math.abs(w.foreignNet || 0), Math.abs(w.domesticNet || 0)]));
  const maxCum = Math.max(1, ...wSeries.flatMap((w) => [Math.abs(w.cumForeignNet || 0), Math.abs(w.cumDomesticNet || 0)]));
  const ihVals = wSeries.map((w) => w.ihsgClose).filter((v) => typeof v === "number" && Number.isFinite(v));
  const minIh = Math.min(...ihVals, 0);
  const maxIh = Math.max(...ihVals, 1);

  const W = 680;
  const H = 185;
  const padL = 12;
  const padR = 12;
  const padT = 18;
  const padB = 26;
  const midY = padT + (H - padT - padB) / 2;
  const halfH = (H - padT - padB) / 2 - 6;
  const slot = (W - padL - padR) / wSeries.length;
  const bw = Math.max(4, Math.min(16, slot * 0.34));

  const yIh = (v) => padT + (1 - (v - minIh) / Math.max(1, maxIh - minIh)) * (H - padT - padB);
  const ihPts = wSeries.map((w, i) => w.ihsgClose != null ? `${(padL + i * slot + slot / 2).toFixed(1)},${yIh(w.ihsgClose).toFixed(1)}` : null).filter(Boolean).join(" ");

  const weekBars = wSeries.map((w, i) => {
    const cx = padL + i * slot + slot / 2;
    const yf = midY - (w.foreignNet / maxBar) * halfH;
    const yd = midY - (w.domesticNet / maxBar) * halfH;
    const fb = `<rect x="${(cx - bw - 1).toFixed(1)}" y="${Math.min(midY, yf).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, Math.abs(yf - midY)).toFixed(1)}" rx="2" fill="var(--dom-foreign, #8b5cf6)"><title>${esc(w.week)}: Asing ${esc(idrCompact(w.foreignNet))}</title></rect>`;
    const db = `<rect x="${(cx + 1).toFixed(1)}" y="${Math.min(midY, yd).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, Math.abs(yd - midY)).toFixed(1)}" rx="2" fill="var(--flow-buy)"><title>${esc(w.week)}: Domestik ${esc(idrCompact(w.domesticNet))}</title></rect>`;
    const lbl = (i === 0 || i === wSeries.length - 1 || i % 3 === 0) ? `<text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--color-muted-foreground)">${esc(w.week.slice(2))}</text>` : "";
    return fb + db + lbl;
  }).join("");

  const cumF = wSeries.map((w, i) => `${(padL + i * slot + slot / 2).toFixed(1)},${(midY - (w.cumForeignNet / maxCum) * halfH).toFixed(1)}`).join(" ");
  const cumD = wSeries.map((w, i) => `${(padL + i * slot + slot / 2).toFixed(1)},${(midY - (w.cumDomesticNet / maxCum) * halfH).toFixed(1)}`).join(" ");
  const lastW = wSeries[wSeries.length - 1];

  return `<div class="sec" style="margin-bottom:14px">
    <div class="panel">
      <div class="panel-head"><h2>Pergerakan Asing vs Domestik &amp; Akumulasi Kumulatif</h2>
        <span class="hint">${wSeries.length} minggu perdagangan IHSG</span>
        <span class="right">Kumulatif Asing <b class="${sign(lastW.cumForeignNet)}">${esc(idrCompact(lastW.cumForeignNet))}</b> · Domestik <b class="${sign(lastW.cumDomesticNet)}">${esc(idrCompact(lastW.cumDomesticNet))}</b></span></div>
      <div class="panel-body">
        ${readingBoxHtml(fvr.reading)}
        <div class="grid-2">
          <div>
            <div class="kpi-label" style="margin-bottom:6px">Aliran Net Mingguan (Ungu = Asing · Hijau = Domestik · Biru = IHSG)</div>
            <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block" role="img" aria-label="Grafik aliran mingguan Asing vs Domestik">
              <line x1="${padL}" y1="${midY}" x2="${W - padR}" y2="${midY}" stroke="var(--color-border)"/>
              ${weekBars}
              ${ihPts ? `<polyline fill="none" stroke="#3b82f6" stroke-width="2" points="${ihPts}"/>` : ""}
            </svg>
          </div>
          <div>
            <div class="kpi-label" style="margin-bottom:6px">Akumulasi Kumulatif vs IHSG (Putus-putus = IHSG)</div>
            <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block" role="img" aria-label="Grafik akumulasi kumulatif Asing vs Domestik">
              <line x1="${padL}" y1="${midY}" x2="${W - padR}" y2="${midY}" stroke="var(--color-border)"/>
              <polyline fill="none" stroke="var(--dom-foreign, #8b5cf6)" stroke-width="2.4" points="${cumF}"/>
              <polyline fill="none" stroke="var(--flow-buy)" stroke-width="2.4" points="${cumD}"/>
              ${ihPts ? `<polyline fill="none" stroke="#3b82f6" stroke-width="1.8" stroke-dasharray="4 3" points="${ihPts}"/>` : ""}
              <text x="${W - padR}" y="${padT + 10}" text-anchor="end" font-size="11" fill="var(--flow-buy)" font-weight="600">Domestik ${esc(idrCompact(lastW.cumDomesticNet))}</text>
              <text x="${W - padR}" y="${H - padB - 6}" text-anchor="end" font-size="11" fill="var(--dom-foreign, #8b5cf6)" font-weight="600">Asing ${esc(idrCompact(lastW.cumForeignNet))}</text>
            </svg>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

  return `
  ${renderForeignRetailCharts(state.marketPulse)}
  <div class="panel">
    <div class="panel-head"><h2>Net asing vs lokal per ticker</h2>
      <span class="hint">rupiah miliar · ${weeks.length} minggu</span>
      <span class="right">${d.meta.period.start} → ${d.meta.period.end}</span></div>
    <div class="panel-body tight"><div class="tbl-wrap"><table class="tbl">
      <thead><tr><th class="l">Ticker</th>${wHead}<th>Net asing</th><th>Net lokal</th><th>Harga</th><th>Nilai/hari</th><th class="l">Decision</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div></div>
  </div>

  <div class="sec" style="margin-top:14px">
    <div class="sec-head"><h2>Divergensi asing vs lokal</h2>
      <span class="hint">arah berlawanan — di sinilah pertanyaan "siapa yang benar" muncul</span></div>
    <div class="cards">${divCards || '<div class="empty">Tidak ada divergensi pada periode ini.</div>'}</div>
  </div>

  <div class="note" style="margin-top:9px">
    Net asing/lokal berasal dari broksum agregat ticker, dihitung ulang dari data harian. Sampel ini
    ${Object.keys(d.foreign).length} ticker likuid yang dipantau — bukan seluruh pasar.
  </div>
  ${footerNote()}`;
}

/* ---------------------------------------------------------------- view: unlocked akumulasi/distribusi & explorer */
function viewAkumulasi() {
  const mp = state.marketPulse;
  const fvr = mp?.foreignVsRetail;
  if (!fvr?.accumDist) {
    return `<div class="panel"><div class="panel-body"><div class="empty">Snapshot <code>data/market_pulse.json</code> belum tersedia. Jalankan <code>python scripts/build_market_pulse.py</code>.</div></div></div>`;
  }
  const acc = fvr.accumDist;
  const exp = fvr.netExplorer || {};
  const q = state.accQuery.trim().toUpperCase();
  const fRows = (state.accForeignSide === "buy" ? acc.foreignTopBuy : acc.foreignTopSell) || [];
  const dRows = (state.accDomesticSide === "buy" ? acc.domesticTopBuy : acc.domesticTopSell) || [];

  const filterQ = (list) => (q ? list.filter((x) => x.ticker.includes(q)) : list);
  const renderTickTable = (list, sideLabel) => {
    const sub = filterQ(list).slice(0, 12);
    if (!sub.length) return `<div class="empty">Tidak ada saham cocok filter "${esc(q)}".</div>`;
    return `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th class="l">Saham</th><th>Harga</th><th>1D %</th><th>Net ${esc(sideLabel)}</th><th>Intensitas</th></tr></thead>
      <tbody>${sub.map((r) => `<tr>
        <td class="l"><a class="tick" href="decision.html?ticker=${encodeURIComponent(r.ticker)}">${esc(r.ticker)}</a></td>
        <td>${r.close != null ? num(r.close) : "—"}</td>
        <td class="${sign(r.changePct)}">${r.changePct != null ? pct(r.changePct) : "—"}</td>
        <td class="${sign(r.netValue)}"><b>${esc(idrCompact(r.netValue))}</b></td>
        <td class="${sign(r.intensityPct)}">${r.intensityPct != null ? `${r.intensityPct > 0 ? "+" : ""}${num(r.intensityPct, 1)}%` : "—"}</td>
      </tr>`).join("")}</tbody>
    </table></div>`;
  };

  const fs = exp.foreignSummary || {};
  const expRowsAll = exp.rows || [];
  const expFiltered = expRowsAll.filter((r) => state.expSide === "ALL" || r.dominantSide === state.expSide).filter((r) => !q || r.ticker.includes(q)).slice(0, 20);
  const buyW = Math.max(0, Math.min(100, (Math.abs(fs.netBuyTotal || 0) / Math.max(1, Math.abs(fs.netBuyTotal || 0) + Math.abs(fs.netSellTotal || 0))) * 100));

  return `
  <div class="pro-ctrl-bar">
    <div>
      <span class="tag tag-acc">UNLOCKED</span>
      <span class="mut" style="margin-left:8px">Scan penuh pasar · Tick Date: <b>${esc(mp.tickDate || mp.dataAsOf || "—")}</b></span>
    </div>
    <input id="acc-q" type="search" value="${esc(state.accQuery)}" placeholder="Filter kode saham (mis. BBCA, BBRI)…" aria-label="Filter saham pada Akumulasi/Distribusi" style="padding:6px 10px;border-radius:var(--radius-sm);border:1px solid var(--color-border);background:var(--color-card);color:var(--color-foreground);min-width:210px">
  </div>

  <div class="split-pro">
    <div class="panel">
      <div class="panel-head">
        <h2>Arus Asing (Foreign)</h2>
        <div class="pro-seg right" role="group" aria-label="Filter beli atau jual asing">
          <button type="button" data-acc-f="buy" aria-pressed="${state.accForeignSide === "buy"}">Top Buy</button>
          <button type="button" data-acc-f="sell" aria-pressed="${state.accForeignSide === "sell"}">Top Sell</button>
        </div>
      </div>
      <div class="panel-body tight">${renderTickTable(fRows, "Asing")}</div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <h2>Arus Domestik / Ritel</h2>
        <div class="pro-seg right" role="group" aria-label="Filter beli atau jual domestik">
          <button type="button" data-acc-d="buy" aria-pressed="${state.accDomesticSide === "buy"}">Top Buy</button>
          <button type="button" data-acc-d="sell" aria-pressed="${state.accDomesticSide === "sell"}">Top Sell</button>
        </div>
      </div>
      <div class="panel-body tight">${renderTickTable(dRows, "Domestik")}</div>
    </div>
  </div>
  ${acc.domesticSellSource && acc.domesticSellSource !== "tick_lokal_sell" ? `<div class="note" style="margin-top:8px">Sisi <b>Domestik Top Sell</b> diturunkan sebagai pihak lawan neto dari scan penuh <code>tickAsingBuy</code> (akan diperbarui otomatis oleh <code>tickLokalSell</code> pada sync EOD berikutnya).</div>` : ""}

  <div class="panel" style="margin-top:14px">
    <div class="panel-head">
      <h2>Net Foreign / Domestic Explorer</h2>
      <span class="hint">dominasi aliran bersih pasar per emiten</span>
      <div class="pro-seg right" role="group" aria-label="Filter dominasi investor">
        <button type="button" data-exp="ALL" aria-pressed="${state.expSide === "ALL"}">Semua</button>
        <button type="button" data-exp="FOREIGN" aria-pressed="${state.expSide === "FOREIGN"}">Foreign Dominan</button>
        <button type="button" data-exp="DOMESTIC" aria-pressed="${state.expSide === "DOMESTIC"}">Domestic Dominan</button>
      </div>
    </div>
    <div class="panel-body">
      <div class="kpis k5" style="margin-bottom:10px">
        ${kpi("Foreign Net Buy", idrCompact(fs.netBuyTotal), "agregat emiten net beli", "up")}
        ${kpi("Foreign Net Sell", idrCompact(fs.netSellTotal), "agregat emiten net jual", "dn")}
        ${kpi("Total Net Asing", idrCompact(fs.netTotal), `Dominan: ${fs.dominantSide || "—"}`, sign(fs.netTotal))}
        ${kpi("Skor Dominasi", `${num(fs.dominancePct || 0, 1)}%`, "|Net| vs total aliran", "plain")}
        ${kpi("Emiten Terfilter", `${expFiltered.length}`, "dari universe scan penuh", "plain")}
      </div>
      <div class="sent-bar-track" style="height:10px;margin-bottom:10px" title="Porsi Foreign Buy (${num(buyW, 0)}%) vs Foreign Sell (${num(100 - buyW, 0)}%)">
        <div class="sent-bar-fill" style="width:${buyW.toFixed(1)}%;background:linear-gradient(90deg,var(--flow-buy),var(--dom-foreign, #8b5cf6))"></div>
      </div>
      <div class="tbl-wrap"><table class="tbl">
        <thead><tr><th class="l">Saham</th><th>Harga</th><th>Net Asing</th><th>Net Domestik</th><th class="l">Dominasi Pasar</th><th>Intensitas</th></tr></thead>
        <tbody>${expFiltered.map((r) => {
          const domCls = r.dominantSide === "FOREIGN" ? "chip-asing" : "chip-lokal";
          const pctAbs = Math.min(100, Math.abs(r.intensityPct || 0) * 2);
          const col = r.dominantSide === "FOREIGN" ? "var(--dom-foreign, #8b5cf6)" : "var(--dom-domestic, #f97316)";
          return `<tr>
            <td class="l"><a class="tick" href="decision.html?ticker=${encodeURIComponent(r.ticker)}">${esc(r.ticker)}</a></td>
            <td>${r.close != null ? num(r.close) : "—"}</td>
            <td class="${sign(r.foreignNet)}"><b>${esc(idrCompact(r.foreignNet))}</b></td>
            <td class="${sign(r.domesticNet)}">${esc(idrCompact(r.domesticNet))}</td>
            <td class="l"><span class="chip ${domCls}">${esc(r.dominantSide)}</span></td>
            <td><div class="dom-meter"><div class="dom-meter-track"><div class="dom-meter-fill" style="width:${pctAbs.toFixed(0)}%;background:${col}"></div></div><span class="num">${r.intensityPct != null ? `${num(Math.abs(r.intensityPct), 1)}%` : "—"}</span></div></td>
          </tr>`;
        }).join("")}</tbody>
      </table></div>
    </div>
  </div>
  ${footerNote()}`;
}

/* ---------------------------------------------------------------- view: unlocked konglomerasi & anchor flow */
function viewKonglomerasi() {
  const mp = state.marketPulse;
  const cg = mp?.conglomerates;
  const ow = mp?.ownerProxy;
  if (!cg?.groups) {
    return `<div class="panel"><div class="panel-body"><div class="empty">Snapshot <code>data/market_pulse.json</code> belum tersedia.</div></div></div>`;
  }
  const k = cg.kpis || {};
  return `
  <div class="kpis k5" style="margin-bottom:14px">
    ${kpi("Top Gainer Grup", esc(k.topGainer?.name || "—"), k.topGainer ? `<b class="up">${pct(k.topGainer.avgChangePct)}</b> avg anggota` : "—", "plain")}
    ${kpi("Top Loser Grup", esc(k.topLoser?.name || "—"), k.topLoser ? `<b class="dn">${pct(k.topLoser.avgChangePct)}</b> avg anggota` : "—", "plain")}
    ${kpi("Foreign Inflow Terbesar", esc(k.topForeignInflow?.name || "—"), k.topForeignInflow ? `<b class="up">${esc(idrCompact(k.topForeignInflow.foreignNet1d))}</b>` : "—", "plain")}
    ${kpi("Foreign Outflow Terbesar", esc(k.topForeignOutflow?.name || "—"), k.topForeignOutflow ? `<b class="dn">${esc(idrCompact(k.topForeignOutflow.foreignNet1d))}</b>` : "—", "plain")}
    ${kpi("Jumlah Grup Dipetakan", `${cg.groups.length} grup`, `Data EOD ${esc(mp.dataAsOf || "—")}`, "plain")}
  </div>

  <div class="panel" style="margin-bottom:14px">
    <div class="panel-head">
      <h2>Daftar Konglomerasi BEI &amp; Insight AI Konglomerasi</h2>
      <span class="tag tag-acc" style="margin-left:8px">UNLOCKED</span>
      <button type="button" id="btn-ai-cong" class="btn-decision right" style="padding:5px 12px;font-size:12px">Buat Insight AI Konglomerasi</button>
    </div>
    <div class="panel-body">
      ${readingBoxHtml(cg.reading)}
      ${state.congAiText ? `<div class="ai-cong-out"><div class="mut" style="font-size:11px;margin-bottom:6px">${esc(state.congAiMeta)}</div>${state.congAiText}</div>` : `<div id="ai-cong-host"></div>`}
      <div class="tbl-wrap" style="margin-top:10px"><table class="tbl">
        <thead><tr><th class="l">Grup Konglomerasi</th><th class="l">Anggota Utama</th><th>Avg 1D %</th><th>Turnover 1D</th><th>Net Asing 1D</th><th class="l">Stance</th><th class="l">Anchor 21D</th></tr></thead>
        <tbody>${cg.groups.map((g) => `<tr>
          <td class="l"><b>${esc(g.name)}</b><div class="mut" style="font-size:11px">${esc(g.lead)}</div></td>
          <td class="l">${g.tickers.map((t) => `<a class="tick" style="margin-right:4px" href="decision.html?ticker=${encodeURIComponent(t)}">${esc(t)}</a>`).join("")}</td>
          <td class="${sign(g.avgChangePct)}"><b>${g.avgChangePct != null ? pct(g.avgChangePct) : "—"}</b></td>
          <td>${esc(idrCompact(g.totalTurnover1d).replace("+", ""))}</td>
          <td class="${sign(g.foreignNet1d)}"><b>${esc(idrCompact(g.foreignNet1d))}</b></td>
          <td class="l"><span class="tag ${g.stance === "ASING_AKUMULASI" ? "tag-acc" : g.stance === "ASING_DISTRIBUSI" ? "tag-dist" : "tag-neutral"}">${esc(g.stance)}</span></td>
          <td class="l">${g.leaderCampaign21d ? `<a class="tick" href="decision.html?ticker=${encodeURIComponent(g.leaderCampaign21d.ticker)}">${esc(g.leaderCampaign21d.ticker)} · ${esc(g.leaderCampaign21d.brokerCode)}</a> (${esc(idrCompact(g.leaderCampaign21d.netValue))})` : '<span class="mut">—</span>'}</td>
        </tr>`).join("")}</tbody>
      </table></div>
    </div>
  </div>

  ${ow ? `<div class="panel">
    <div class="panel-head"><h2>Anchor / Institutional Proxy Flow (21S)</h2><span class="hint">pengganti Owner Flow berbasis broker pemimpin terpantau</span></div>
    <div class="panel-body">
      <div class="note" style="margin-bottom:10px">${esc(ow.kseiReason)}</div>
      <div class="split-pro">
        <div>
          <h3 style="font-size:12.5px;margin-bottom:6px">Top Anchor Akumulasi 21S</h3>
          <div class="tbl-wrap"><table class="tbl">
            <thead><tr><th class="l">Saham</th><th class="l">Anchor 21S</th><th>Net 21S</th><th>Net Asing 1D</th></tr></thead>
            <tbody>${(ow.anchorBuyers || []).map((r) => `<tr>
              <td class="l"><a class="tick" href="decision.html?ticker=${encodeURIComponent(r.ticker)}">${esc(r.ticker)}</a></td>
              <td class="l">${(r.pills || []).slice(0, 4).map((p) => { const bm = getBrokerMeta(p.brokerCode, null, p.brokerOrigin); return `<span class="chip ${bm.colorClass}" title="${esc(bm.tooltip)}">${esc(bm.code)}</span>`; }).join(" ")}</td>
              <td class="up"><b>${esc(idrCompact(r.anchorNet21d))}</b></td>
              <td class="${sign(r.foreignNet1d)}">${esc(idrCompact(r.foreignNet1d))}</td>
            </tr>`).join("")}</tbody>
          </table></div>
        </div>
        <div>
          <h3 style="font-size:12.5px;margin-bottom:6px">Top Anchor Keluar / Reversing 21S</h3>
          <div class="tbl-wrap"><table class="tbl">
            <thead><tr><th class="l">Saham</th><th class="l">Anchor</th><th>Net 21S</th><th>Net Asing 1D</th></tr></thead>
            <tbody>${(ow.anchorSellers || []).map((r) => `<tr>
              <td class="l"><a class="tick" href="decision.html?ticker=${encodeURIComponent(r.ticker)}">${esc(r.ticker)}</a></td>
              <td class="l">${(r.pills || []).slice(0, 4).map((p) => { const bm = getBrokerMeta(p.brokerCode, null, p.brokerOrigin); return `<span class="chip ${bm.colorClass}" title="${esc(bm.tooltip)}">${esc(bm.code)}</span>`; }).join(" ")}</td>
              <td class="dn"><b>${esc(idrCompact(r.anchorNet21d))}</b></td>
              <td class="${sign(r.foreignNet1d)}">${esc(idrCompact(r.foreignNet1d))}</td>
            </tr>`).join("")}</tbody>
          </table></div>
        </div>
      </div>
    </div>
  </div>` : ""}
  ${footerNote()}`;
}

/* ---------------------------------------------------------------- footer */
function footerNote() {
  const m = state.data.meta;
  return `<details class="glossary">
    <summary>Istilah &amp; cara baca</summary>
    <dl>
      <dt>Net cost</dt><dd>net value ÷ (net lot × 100). Perkiraan harga rata-rata posisi broker, bukan harga entry pertama. Semakin sering broker transaksi dua arah, semakin kasar angkanya.</dd>
      <dt>VWAP beli / jual</dt><dd>harga rata-rata sisi beli dan sisi jual. VWAP beli ≥ VWAP jual berarti broker menambah posisi; sebaliknya berarti churning.</dd>
      <dt>Serapan</dt><dd>net value broker ÷ total turnover saham pada periode. Di bawah 1% berarti broker ini bukan penentu harga — penumpang, bukan penggerak.</dd>
      <dt>Hari beli</dt><dd>jumlah sesi dengan net beli dari total sesi aktif. ${m.period.sessions}/${m.period.sessions} berarti tidak pernah net jual sekali pun.</dd>
      <dt>Vonis</dt><dd><b>Akumulator sejati</b> = ≥70% hari beli, net material, VWAP beli ≥ jual, cost di bawah harga. <b>Serok saat lemah</b> = korelasi negatif dengan harga tapi konsisten beli. <b>Dua arah / turnover</b> = hari beli dan jual berimbang, bukan sinyal. <b>Distribusi</b> = net jual sepanjang periode. <b>Rotasi / keluar</b> = net 66 sesi masih beli besar tapi ${m.period.sessions} sesi terakhir sudah jual.</dd>
      <dt>Lead-lag</dt><dd>korelasi net flow hari ini dengan return beberapa hari ke depan. Mendekati nol berarti flow hari ini tidak bisa dipakai menebak harga besok.</dd>
      <dt>Excess return</dt><dd>return setelah sinyal dikurangi return rata-rata saham yang sama. Ini memisahkan "sinyalnya berguna" dari "sahamnya kebetulan naik".</dd>
      <dt>Breadth</dt><dd>jumlah ticker sampel yang naik dibagi total sampel pada satu sesi. Bukan breadth seluruh pasar.</dd>
      <dt>SL/ATR</dt><dd>jarak stop dalam satuan ATR14. Di bawah 1,4× stop rawan kena noise acak; di atas 2,5× posisi jadi terlalu kecil untuk layak.</dd>
      <dt>Asal broker (Ilusi kode)</dt><dd>tag <i>Asing/Lokal</i> di ringkasan ini mengikuti kategori institusi kode broker. Dalam transaksi riil, satu kode broker (mis. AK) dapat dipakai pihak Foreign (-F) dan Domestic (-D) bersamaan — perantara bukan pemilik dana akhir.</dd>
      <dt>Mark Up / Mark Down</dt><dd><b>Jebakan Mark Up</b> = harga ditarik naik untuk memancing FOMO saat aliran dana/asing distribusi. <b>Jebakan Mark Down</b> = harga ditekan untuk memicu cut loss saat akumulasi bertahan diam-diam.</dd>
      <dt>Decision Engine</dt><dd>Evaluasi deterministik FLOW (5 &amp; 10 sesi) → FASE → TRIGGER → RISK, lengkap dengan grafik kumulatif dan pita dominasi <code>FOREIGN / DOMESTIC / NETRAL</code> di <a href="decision.html" style="text-decoration:underline">Decision &amp; Rencana</a>.</dd>
    </dl>
  </details>
  <div class="footer-note">
    <b>FAKTA</b> — harga OHLCV, net value/lot broker, net asing/lokal, turnover, IHSG: arsip broker summary &amp; EOD
    ${m.period.start} → ${m.period.end} (${m.period.sessions} sesi; konteks ${m.longPeriod.sessions} sesi sejak ${m.longPeriod.start}).<br>
    <b>ESTIMASI</b> — net cost, VWAP beli/jual, serapan, posisi cost di range, ATR14, MA20, level SL/TP, R:R.<br>
    <b>OPINI/SKENARIO</b> — vonis kampanye, narasi rotasi, dan audit gerbang keputusan di Decision Engine.<br><br>
    ${esc(m.disclaimer)}<br>
    Dibangun ${esc(m.generatedAt)} · sumber: ${m.sources.map(esc).join(" · ")}
  </div>`;
}

/* ---------------------------------------------------------------- wiring per view */
function wireView() {
  $$("#view [data-code]").forEach((n) => {
    if (n.tagName === "TR" || n.classList.contains("card") || n.classList.contains("c-cell")) {
      n.addEventListener("click", () => openDrawer(n.dataset.code, n));
      if (n.classList.contains("card")) {
        n.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDrawer(n.dataset.code, n); }
        });
      }
    }
  });

  $$("#view [data-ticker]").forEach((n) => {
    n.addEventListener("click", () => {
      const p = state.data.pairs.find((x) => x.ticker === n.dataset.ticker && x.net24 > 0);
      if (p) openDrawer(p.code, n);
      else redirectToDecision(n.dataset.ticker);
    });
  });

  $$("#view [data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      if (state.sortKey === key) state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
      else { state.sortKey = key; state.sortDir = "desc"; }
      render();
    });
  });

  $$("#view [data-filter]").forEach((b) => {
    b.addEventListener("click", () => { state.calFilter = b.dataset.filter; render(); });
  });

  const q = $("#cal-q");
  if (q) {
    let timer;
    q.addEventListener("input", (e) => {
      clearTimeout(timer);
      const val = e.target.value;
      timer = setTimeout(() => {
        state.calQuery = val;
        render();
        const again = $("#cal-q");
        if (again) { again.focus(); again.setSelectionRange(val.length, val.length); }
      }, 220);
    });
  }

  wireRingkasanCharts();

  $$("#view [data-acc-f]").forEach((b) => {
    b.addEventListener("click", () => { state.accForeignSide = b.dataset.accF; render(); });
  });
  $$("#view [data-acc-d]").forEach((b) => {
    b.addEventListener("click", () => { state.accDomesticSide = b.dataset.accD; render(); });
  });
  $$("#view [data-exp]").forEach((b) => {
    b.addEventListener("click", () => { state.expSide = b.dataset.exp; render(); });
  });
  const accQ = $("#acc-q");
  if (accQ) {
    let tm;
    accQ.addEventListener("input", (e) => {
      clearTimeout(tm);
      const val = e.target.value;
      tm = setTimeout(() => {
        state.accQuery = val;
        render();
        const again = $("#acc-q");
        if (again) { again.focus(); again.setSelectionRange(val.length, val.length); }
      }, 200);
    });
  }
  const btnCongAi = $("#btn-ai-cong");
  if (btnCongAi) {
    btnCongAi.addEventListener("click", async () => {
      btnCongAi.disabled = true;
      btnCongAi.textContent = "Menganalisa Konglomerasi…";
      try {
        const res = await fetch("api/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "conglomerate",
            dataAsOf: state.marketPulse?.dataAsOf || null,
            conglomerates: state.marketPulse?.conglomerates || {},
            allowDeterministicFallback: true,
          }),
        });
        const data = await res.json();
        const raw = String(data?.analysis || "Analisa belum tersedia.");
        const fmtInline = (s) => esc(s)
          .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
          .replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s).,;:]|$)/g, "$1<em>$2</em>");
        const html = raw
          .split(/\r?\n/)
          .map((line) => {
            const tr = line.trim();
            if (!tr) return "";
            if (tr.startsWith("### ") || tr.startsWith("## ")) return `<h4>${fmtInline(tr.replace(/^#+\s*/, ""))}</h4>`;
            if (tr.startsWith("- ") || tr.startsWith("* ")) return `<li>${fmtInline(tr.slice(2))}</li>`;
            return `<p style="margin:4px 0">${fmtInline(tr)}</p>`;
          })
          .join("");
        state.congAiText = html;
        state.congAiMeta = `Sumber: ${data?.model || "AI"} · Data per ${data?.data_as_of || state.marketPulse?.dataAsOf || "—"}`;
        render();
      } catch (err) {
        state.congAiText = `<p class="dn">Gagal memuat Insight AI: ${esc(err.message)}</p>`;
        state.congAiMeta = "";
        render();
      }
    });
  }
}

function wireRingkasanCharts() {
  const hits = $$('.mkt-hit[data-chart-group="ringkasan"]');
  if (!hits.length) return;
  const maxIdx = Math.max(...hits.map((h) => Number(h.dataset.idx) || 0));
  let pinnedIdx = maxIdx;

  const syncIdx = (idx, focusChart = null) => {
    const safeIdx = Math.max(0, Math.min(maxIdx, idx));
    hits.forEach((h) => {
      const hIdx = Number(h.dataset.idx);
      const active = hIdx === safeIdx;
      h.dataset.active = String(active);
      h.tabIndex = active ? 0 : -1;
      if (active) {
        const readout = $(`[data-readout="${h.dataset.chart}"]`);
        if (readout && h.dataset.readoutText) readout.textContent = h.dataset.readoutText;
      }
    });
    if (focusChart) {
      const target = $(`.mkt-hit[data-chart="${focusChart}"][data-idx="${safeIdx}"]`);
      if (target) target.focus();
    }
  };

  $$(".mkt-chart-svg").forEach((svg) => {
    svg.addEventListener("pointerover", (e) => {
      const hit = e.target.closest?.(".mkt-hit");
      if (hit) syncIdx(Number(hit.dataset.idx));
    });
    svg.addEventListener("click", (e) => {
      const hit = e.target.closest?.(".mkt-hit");
      if (!hit) return;
      pinnedIdx = Number(hit.dataset.idx);
      syncIdx(pinnedIdx);
    });
    svg.addEventListener("focusin", (e) => {
      const hit = e.target.closest?.(".mkt-hit");
      if (hit) syncIdx(Number(hit.dataset.idx));
    });
    svg.addEventListener("mouseleave", () => syncIdx(pinnedIdx));
    svg.addEventListener("keydown", (e) => {
      const hit = e.target.closest?.(".mkt-hit");
      if (!hit) return;
      const idx = Number(hit.dataset.idx);
      const chart = hit.dataset.chart;
      let next = null;
      if (e.key === "ArrowRight") next = Math.min(maxIdx, idx + 1);
      else if (e.key === "ArrowLeft") next = Math.max(0, idx - 1);
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = maxIdx;
      else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        pinnedIdx = idx;
        syncIdx(pinnedIdx);
        return;
      }
      if (next !== null) {
        e.preventDefault();
        pinnedIdx = next;
        syncIdx(next, chart);
      }
    });
  });
}

boot();
