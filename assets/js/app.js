/* ==========================================================================
   Bandarmology Dashboard — app
   Vanilla ESM, tanpa build step: bisa dibuka langsung atau di-host statis.
   ========================================================================== */

import { num, rp, pct, cell, dow, dmy, dayOnly, monthShort, sign, tagClass, esc, flowBars, divergeBars, sortDesc, sortWeeksDesc, renderIhsgChart, renderBreadthChart, getBrokerMeta, brokerLegendHtml } from "./lib.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const state = {
  data: null,
  decisions: new Map(),
  decisionMeta: null,
  intel: null,
  route: "ringkasan",
  pair: null,
  drawerTrigger: null,
  calFilter: "all",
  calQuery: "",
  sortKey: "net24",
  sortDir: "desc",
};

const ROUTES = {
  ringkasan: { title: "Ringkasan", sub: "Kondisi flow, breadth, dan rotasi sektor dalam satu layar" },
  kalender: { title: "Kalender flow", sub: "Matriks tanggal × broker·saham — baca kolom, bukan baris" },
  kampanye: { title: "Kampanye broker", sub: "Durasi, net cost, dan arah posisi tiap pasangan" },
  serok: { title: "Serok di bawah", sub: "Cost broker vs harga pasar — siapa masih menyerap" },
  asing: { title: "Asing vs lokal", sub: "Net mingguan per ticker, rupiah miliar" },
};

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
    const [dashRes, decRes, intelRes] = await Promise.allSettled([
      fetch("data/dashboard.json", { cache: "no-cache" }),
      fetch("data/decisions.json", { cache: "no-cache" }),
      fetch("data/bandar_intel.json", { cache: "no-cache" }),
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

  return `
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

  return `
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

  return `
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

  return `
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
      <dt>Decision Engine</dt><dd>Evaluasi deterministik FLOW (5 &amp; 10 sesi) → FASE → TRIGGER → RISK tersedia terpadu di halaman <a href="decision.html" style="text-decoration:underline">Decision &amp; Rencana</a>.</dd>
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
