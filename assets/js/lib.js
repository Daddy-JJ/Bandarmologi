/* Format angka + chart SVG kecil. Tanpa dependency. */

const nf = (d = 0) => new Intl.NumberFormat("id-ID", { minimumFractionDigits: d, maximumFractionDigits: d });
const nfMax = (d = 2) => new Intl.NumberFormat("id-ID", { maximumFractionDigits: d });

export const num = (v, d = 0) => (v === null || v === undefined || Number.isNaN(v) ? "—" : nf(d).format(v));

export function fmtPrice(v) {
  return typeof v === "number" && Number.isFinite(v) ? `Rp ${nfMax(0).format(Math.round(v))}` : "—";
}

export function fmtPct(v, maxDigits = 2) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  const sgn = v > 0 ? "+" : v < 0 ? "−" : "";
  return `${sgn}${nfMax(maxDigits).format(Math.abs(v))}%`;
}

export function fmtIDR(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  const sgn = v < 0 ? "−" : v > 0 ? "+" : "";
  if (abs >= 1e12) return `${sgn}Rp ${nfMax(2).format(abs / 1e12)} T`;
  if (abs >= 1e9) return `${sgn}Rp ${nfMax(2).format(abs / 1e9)} M`;
  if (abs >= 1e6) return `${sgn}Rp ${nfMax(0).format(abs / 1e6)} jt`;
  return `${sgn}Rp ${nfMax(0).format(Math.round(abs))}`;
}

export async function callMcpTool(tool, args = {}) {
  const resp = await fetch("/api/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tool, arguments: args }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || !json.ok) throw new Error(json.error || `HTTP ${resp.status}`);
  return json;
}

/** Rp miliar -> "+1,64 T" / "−470 M" */
export function rp(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  const a = Math.abs(v);
  const s = v < 0 ? "−" : v > 0 ? "+" : "";
  if (a >= 1000) return `${s}${nf(2).format(a / 1000).replace(",00", "")} T`;
  return `${s}${nf(0).format(a)} M`;
}

export function pct(v, d = 1) {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  const abs = nf(d).format(Math.abs(v));
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${abs}%`;
}

/** sel kalender: ringkas & tetap terbaca */
export function cell(v) {
  if (v === null || v === undefined || Math.abs(v) < 0.05) return "·";
  const a = Math.abs(v);
  const s = v < 0 ? "−" : "";
  if (a >= 1000) return `${s}${nf(2).format(a / 1000)}T`;
  if (a >= 100) return `${s}${nf(0).format(a)}`;
  return `${s}${nf(1).format(a)}`;
}

const DOW = { Mon: "Sen", Tue: "Sel", Wed: "Rab", Thu: "Kam", Fri: "Jum", Sat: "Sab", Sun: "Min" };
export const dow = (iso) => DOW[new Date(`${iso}T00:00:00`).toLocaleDateString("en-US", { weekday: "short" })] || "";
export const dmy = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
export const dayOnly = (iso) => Number(iso.slice(8, 10));
export const monthShort = (iso) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("id-ID", { month: "short" });

/** Return a shallow copy sorted newest/highest key first without mutating chronological arrays. */
export function sortDesc(items, getKey = (x) => x) {
  if (!Array.isArray(items)) return [];
  return [...items].sort((a, b) => {
    const ka = getKey(a);
    const kb = getKey(b);
    const sa = ka == null ? "" : String(ka);
    const sb = kb == null ? "" : String(kb);
    if (sa === sb) return 0;
    if (!sa) return 1;
    if (!sb) return -1;
    return sb > sa ? 1 : -1;
  });
}

/** Order calendar week keys newest-to-oldest using each week's latest session date. */
export function sortWeeksDesc(weeks) {
  if (!weeks || typeof weeks !== "object") return [];
  return sortDesc(Object.keys(weeks), (w) => sortDesc(weeks[w])[0] || w);
}

export const sign = (v) => (v > 0 ? "up" : v < 0 ? "dn" : "mut");

export function tagClass(v = "") {
  if (v.includes("DISTRIBUSI")) return "tag-dist";
  if (v.includes("TURNOVER") || v.includes("TIDAK")) return "tag-neutral";
  if (v.includes("PENGGERAK") || v.includes("SPEKULATIF") || v.includes("WATCH")) return "tag-warn";
  if (v.includes("JANGAN") || v.includes("WAIT")) return "tag-dist";
  return "tag-acc";
}

export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------------- chart helpers ---------------- */

/** Bar chart horizontal divergen untuk net flow harian (hijau beli / merah jual). */
export function flowBars(flow, dates, { h = 56 } = {}) {
  const vals = dates.map((d) => flow[d] ?? 0);
  const max = Math.max(1, ...vals.map((v) => Math.abs(v)));
  const bars = dates
    .map((d, i) => {
      const v = vals[i];
      const pctH = Math.max(1.5, (Math.abs(v) / max) * 100);
      const cls = v >= 0 ? "buy" : "bar-sell";
      return `<div class="bar ${cls}" style="height:${pctH.toFixed(1)}%" title="${dmy(d)} · ${rp(v)}"></div>`;
    })
    .join("");
  return `<div class="bars" style="height:${h}px">${bars}</div>
    <div class="bars-x"><span>${dmy(dates[0])}</span><span>${dmy(dates[dates.length - 1])}</span></div>`;
}

/* ---------------- watchlist & candidate helpers ---------------- */

export const WATCHLIST_STORAGE_KEY = 'bd-radar-core-watchlist-v1';

/** Parse free-form ticker string or array into unique normalized 4-letter IDX codes. */
export function parseWatchlistTickers(input) {
  const tokens = Array.isArray(input)
    ? input
    : String(input || '').split(/[\s,;]+/);
  const out = [];
  const seen = new Set();
  for (const raw of tokens) {
    const clean = String(raw || '').trim().toUpperCase().replace(/\.JK$/i, '');
    if (!/^[A-Z]{4}$/.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function loadCustomWatchlist(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  try {
    const raw = storage.getItem(WATCHLIST_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const clean = parseWatchlistTickers(parsed);
    return clean.length ? clean : null;
  } catch {
    return null;
  }
}

export function saveCustomWatchlist(tickers, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return null;
  if (tickers == null) {
    if (typeof storage.removeItem === 'function') storage.removeItem(WATCHLIST_STORAGE_KEY);
    return null;
  }
  const clean = parseWatchlistTickers(tickers);
  if (!clean.length) {
    if (typeof storage.removeItem === 'function') storage.removeItem(WATCHLIST_STORAGE_KEY);
    return null;
  }
  if (typeof storage.setItem === 'function') {
    storage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(clean));
  }
  return clean;
}

export function filterCandidates(candidates, filters) {
  const q = String(filters.query || '').trim().toUpperCase();
  const hasCustomCore = filters.coreSet instanceof Set;
  return candidates.filter((c) => {
    if (filters.universe === 'lq45' && !c.inLq45) return false;
    if (filters.universe === 'core15') {
      if (hasCustomCore ? !filters.coreSet.has(c.ticker) : !c.inCore15) return false;
    }
    if (filters.universe === 'dynamic' && !c.isRadarDynamic) return false;

    if (filters.tag === 'bootstrap' && !c.bootstrapStatus?.isBootstrapping) return false;
    else if (filters.tag !== 'all' && filters.tag !== 'bootstrap' && c.sensingTag !== filters.tag) return false;

    const zona = c.fundamentals?.altmanZona;
    if (filters.health === 'aman' && zona !== 'aman') return false;
    if (filters.health === 'warn' && zona !== 'abu-abu' && zona !== 'rawan') return false;
    if (filters.health === 'bank' && zona != null) return false;

    if (q) {
      const buyerMatch = (c.topBrokersToday?.topBuyers || []).some((b) => b.brokerCode?.includes(q));
      const sellerMatch = (c.topBrokersToday?.topSellers || []).some((b) => b.brokerCode?.includes(q));
      if (!c.ticker.includes(q) && !buyerMatch && !sellerMatch) return false;
    }
    return true;
  });
}

/* ---------------- Ringkasan interactive market charts ---------------- */

const MKT_CHART = { w: 520, h: 200, ml: 46, mr: 12, mt: 16, xAxisY: 178, xLblY: 192 };
const MKT_PW = MKT_CHART.w - MKT_CHART.ml - MKT_CHART.mr;

function fmtUnsignedRp(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  const a = Math.abs(v);
  if (a >= 1000) return `Rp ${nf(2).format(a / 1000).replace(",00", "")} T`;
  return `Rp ${nf(0).format(a)} M`;
}

function niceYScale(minVal, maxVal, targetIntervals = 4) {
  const span = maxVal - minVal || Math.abs(minVal) * 0.05 || 10;
  const rawStep = span / Math.max(1, targetIntervals);
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const stepMult = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = stepMult * mag;
  const yMin = Math.floor(minVal / step) * step;
  const yMax = Math.ceil(maxVal / step) * step;
  const ticks = [];
  for (let v = yMin; v <= yMax + step * 0.001; v += step) {
    ticks.push(Math.round(v * 1e6) / 1e6);
  }
  return { yMin, yMax, ticks };
}

function mktSlotX(total, idx) {
  const n = Math.max(1, total);
  const slotW = MKT_PW / n;
  return { slotW, left: MKT_CHART.ml + idx * slotW, cx: MKT_CHART.ml + (idx + 0.5) * slotW };
}

function renderMktXAxis(dates) {
  const n = dates.length;
  if (!n) return "";
  const indices = [...new Set([0, Math.round((n - 1) * 0.25), Math.round((n - 1) * 0.5), Math.round((n - 1) * 0.75), n - 1])];
  return indices
    .map((idx) => {
      const { cx } = mktSlotX(n, idx);
      const anchor = idx === 0 && cx < MKT_CHART.ml + 14 ? "start" : idx === n - 1 && cx > MKT_CHART.w - MKT_CHART.mr - 14 ? "end" : "middle";
      const tx = anchor === "start" ? Math.max(MKT_CHART.ml, cx - 4) : anchor === "end" ? Math.min(MKT_CHART.w - MKT_CHART.mr, cx + 4) : cx;
      return `<line x1="${cx.toFixed(1)}" y1="${MKT_CHART.xAxisY}" x2="${cx.toFixed(1)}" y2="${MKT_CHART.xAxisY + 4}" class="mkt-tick"/>
        <text x="${tx.toFixed(1)}" y="${MKT_CHART.xLblY}" text-anchor="${anchor}" class="mkt-axis-txt">${dmy(dates[idx])}</text>`;
    })
    .join("");
}

function renderMktHits(chartId, n, readouts, yTop, yBot, activeIdx) {
  return readouts
    .map((label, i) => {
      const { slotW, left, cx } = mktSlotX(n, i);
      const isAct = i === activeIdx;
      return `<g class="mkt-hit" data-chart-group="ringkasan" data-chart="${chartId}" data-idx="${i}" data-active="${isAct}" data-readout-text="${esc(label)}" tabindex="${isAct ? 0 : -1}" role="button" aria-label="${esc(label)}">
        <line class="mkt-guide" x1="${cx.toFixed(1)}" y1="${yTop}" x2="${cx.toFixed(1)}" y2="${yBot}"/>
        <rect x="${left.toFixed(1)}" y="${yTop}" width="${slotW.toFixed(1)}" height="${(yBot - yTop).toFixed(1)}" fill="transparent"/>
      </g>`;
    })
    .join("");
}

function contiguousSegments(coords) {
  const paths = [];
  let cur = [];
  for (const pt of coords) {
    if (pt) cur.push(pt);
    else if (cur.length) { paths.push(cur); cur = []; }
  }
  if (cur.length) paths.push(cur);
  return paths;
}

/** Build structured IHSG price + aligned foreign net flow series without fake zeros. */
export function buildIhsgChartData(dates = [], ihsg = {}, breadth = []) {
  const bMap = new Map((Array.isArray(breadth) ? breadth : []).filter((b) => b?.date).map((b) => [b.date, b]));
  const points = dates.map((dt) => {
    const rec = ihsg?.[dt];
    const b = bMap.get(dt);
    return {
      date: dt,
      close: typeof rec?.close === "number" && Number.isFinite(rec.close) ? rec.close : null,
      chg: typeof rec?.chg === "number" && Number.isFinite(rec.chg) ? rec.chg : null,
      val: typeof rec?.val === "number" && Number.isFinite(rec.val) ? rec.val : null,
      foreignNet: typeof b?.foreignNet === "number" && Number.isFinite(b.foreignNet) ? b.foreignNet : null,
    };
  });

  let minVal = Infinity;
  let maxVal = -Infinity;
  let minIdx = -1;
  let maxIdx = -1;
  let firstVal = null;
  let lastVal = null;
  let firstIdx = -1;
  let lastIdx = -1;
  let maxAbsForeign = 1;

  points.forEach((p, i) => {
    if (p.close !== null) {
      if (firstVal === null) { firstVal = p.close; firstIdx = i; }
      lastVal = p.close;
      lastIdx = i;
      if (p.close < minVal) { minVal = p.close; minIdx = i; }
      if (p.close > maxVal) { maxVal = p.close; maxIdx = i; }
    }
    if (p.foreignNet !== null) {
      maxAbsForeign = Math.max(maxAbsForeign, Math.abs(p.foreignNet));
    }
  });

  if (minIdx === -1) return { points, minVal: null, maxVal: null, minIdx: -1, maxIdx: -1, firstVal: null, lastVal: null, firstIdx: -1, lastIdx: -1, maxAbsForeign: 1, ticks: [0, 50, 100], yMin: 0, yMax: 100, retPct: null };
  const { yMin, yMax, ticks } = niceYScale(minVal, maxVal, 4);
  const retPct = firstVal ? (lastVal / firstVal - 1) * 100 : null;
  return { points, minVal, maxVal, minIdx, maxIdx, firstVal, lastVal, firstIdx, lastIdx, maxAbsForeign, ticks, yMin, yMax, retPct };
}

/** Build structured market breadth series anchored strictly 0..100% with MA5 and >=50% regime flags. */
export function buildBreadthChartData(dates = [], breadth = []) {
  const bMap = new Map((Array.isArray(breadth) ? breadth : []).filter((b) => b?.date).map((b) => [b.date, b]));
  const points = dates.map((dt) => {
    const b = bMap.get(dt);
    const total = typeof b?.total === "number" && Number.isFinite(b.total) ? b.total : null;
    const ups = typeof b?.ups === "number" && Number.isFinite(b.ups) ? b.ups : null;
    const valid = total !== null && total > 0 && ups !== null;
    const pctVal = valid ? (ups / total) * 100 : null;
    return {
      date: dt,
      ups: valid ? ups : null,
      total: valid ? total : null,
      pct: pctVal,
      strong: pctVal === null ? null : pctVal >= 50,
      ma5: null,
      foreignNet: typeof b?.foreignNet === "number" && Number.isFinite(b.foreignNet) ? b.foreignNet : null,
      localNet: typeof b?.localNet === "number" && Number.isFinite(b.localNet) ? b.localNet : null,
    };
  });

  points.forEach((p, i) => {
    if (i < 4) return;
    const win = points.slice(i - 4, i + 1);
    if (win.every((x) => x.pct !== null)) {
      p.ma5 = win.reduce((s, x) => s + x.pct, 0) / 5;
    }
  });

  const validPts = points.filter((p) => p.pct !== null);
  const avgPct = validPts.length ? validPts.reduce((s, p) => s + p.pct, 0) / validPts.length : null;
  const strongDays = validPts.filter((p) => p.strong).length;
  return { points, yMin: 0, yMax: 100, ticks: [0, 25, 50, 75, 100], avgPct, strongDays, validDays: validPts.length };
}

/** Render interactive IHSG close + foreign net flow diverging histogram chart. */
export function renderIhsgChart(dates = [], ihsg = {}, breadth = []) {
  const model = buildIhsgChartData(dates, ihsg, breadth);
  const n = model.points.length;
  if (!n || model.lastIdx === -1) return '<div class="empty">Data IHSG belum tersedia.</div>';

  const yPTop = 18;
  const yPBot = 114;
  const ySpan = model.yMax - model.yMin || 1;
  const py = (v) => yPBot - ((v - model.yMin) / ySpan) * (yPBot - yPTop);
  const yDiv = 122;
  const yZero = 148;
  const flowHalf = 19;
  const lineColor = (model.retPct ?? 0) >= 0 ? "var(--flow-buy)" : "var(--flow-sell)";

  const grid = model.ticks
    .map((tk) => {
      const y = py(tk);
      return `<line x1="${MKT_CHART.ml}" y1="${y.toFixed(1)}" x2="${MKT_CHART.w - MKT_CHART.mr}" y2="${y.toFixed(1)}" class="mkt-grid"/>
        <text x="${MKT_CHART.ml - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="mkt-axis-txt">${num(tk, 0)}</text>`;
    })
    .join("");

  const baseY = py(model.firstVal);
  const baseLine = `<line x1="${MKT_CHART.ml}" y1="${baseY.toFixed(1)}" x2="${MKT_CHART.w - MKT_CHART.mr}" y2="${baseY.toFixed(1)}" class="mkt-ref-line"/>`;

  const lineCoords = model.points.map((p, i) => (p.close === null ? null : [mktSlotX(n, i).cx, py(p.close)]));
  const segments = contiguousSegments(lineCoords);
  const pathsSvg = segments
    .map((seg) => {
      const lineD = seg.map(([x, y], idx) => `${idx ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
      const areaD = `${lineD} L${seg[seg.length - 1][0].toFixed(1)} ${yPBot} L${seg[0][0].toFixed(1)} ${yPBot} Z`;
      return `<path d="${areaD}" fill="url(#ihsg-grad)"/><path d="${lineD}" fill="none" stroke="${lineColor}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    })
    .join("");

  const { cx: maxX } = mktSlotX(n, model.maxIdx);
  const maxY = py(model.maxVal);
  const peakAnchor = maxX > MKT_CHART.w - 95 ? "end" : maxX < MKT_CHART.ml + 75 ? "start" : "middle";
  const { cx: lastX } = mktSlotX(n, model.lastIdx);
  const lastY = py(model.lastVal);
  const showLastTag = model.maxIdx !== model.lastIdx && (Math.abs(lastX - maxX) > 48 || Math.abs(lastY - maxY) > 16);

  const markers = `
    <circle cx="${maxX.toFixed(1)}" cy="${maxY.toFixed(1)}" r="3.4" fill="var(--color-card)" stroke="${lineColor}" stroke-width="2"/>
    <text x="${maxX.toFixed(1)}" y="${Math.max(yPTop - 2, maxY - 8).toFixed(1)}" text-anchor="${peakAnchor}" class="mkt-callout">Maks ${num(model.maxVal, 0)} (${dmy(dates[model.maxIdx])})</text>
    <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="4" fill="${lineColor}" stroke="var(--color-background)" stroke-width="1.5"/>
    ${showLastTag ? `<text x="${(lastX - 6).toFixed(1)}" y="${Math.min(yPBot - 4, lastY + 13).toFixed(1)}" text-anchor="end" class="mkt-callout-strong">${num(model.lastVal, 0)}</text>` : ""}
  `;

  const barW = Math.max(4, Math.min(12, MKT_PW / n - 4));
  const foreignBars = model.points
    .map((p, i) => {
      const { cx } = mktSlotX(n, i);
      if (p.foreignNet === null) {
        return `<line x1="${(cx - barW / 2).toFixed(1)}" y1="${yZero}" x2="${(cx + barW / 2).toFixed(1)}" y2="${yZero}" class="mkt-miss-dash"/>`;
      }
      const h = Math.max(1.5, (Math.abs(p.foreignNet) / model.maxAbsForeign) * flowHalf);
      const y = p.foreignNet >= 0 ? yZero - h : yZero;
      const fill = p.foreignNet >= 0 ? "var(--flow-buy)" : "var(--flow-sell)";
      return `<rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1" fill="${fill}" opacity="0.82"/>`;
    })
    .join("");

  const readouts = model.points.map((p) =>
    `${dmy(p.date)} ${dow(p.date)} · Close ${p.close === null ? "UNAVAILABLE" : num(p.close, 1)} (${p.chg === null ? "—" : pct(p.chg, 2)}) · Nilai ${fmtUnsignedRp(p.val)} · Asing ${p.foreignNet === null ? "—" : rp(p.foreignNet)}`,
  );

  const legend = `<div class="mkt-chart-legend">
    <span><i style="background:${lineColor}"></i>Harga IHSG</span>
    <span><i class="dash"></i>Awal ${dmy(dates[model.firstIdx])} (${num(model.firstVal, 0)})</span>
    <span><i class="split"></i>Net Asing +/− Rp M</span>
  </div>`;

  return `<figure class="mkt-chart-fig">
    ${legend}
    <div class="mkt-chart-wrap">
      <svg class="mkt-chart-svg" viewBox="0 0 ${MKT_CHART.w} ${MKT_CHART.h}" role="img">
        <title>Grafik penutupan harian IHSG dan net flow asing dari ${dmy(dates[0])} hingga ${dmy(dates[n - 1])}</title>
        <defs><linearGradient id="ihsg-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${lineColor}" stop-opacity="0.24"/>
          <stop offset="100%" stop-color="${lineColor}" stop-opacity="0.01"/>
        </linearGradient></defs>
        ${grid}
        ${baseLine}
        ${pathsSvg}
        ${markers}
        <line x1="${MKT_CHART.ml}" y1="${yDiv}" x2="${MKT_CHART.w - MKT_CHART.mr}" y2="${yDiv}" class="mkt-sub-div"/>
        <text x="${MKT_CHART.ml - 6}" y="${yZero + 3}" text-anchor="end" class="mkt-axis-txt">Asing</text>
        <line x1="${MKT_CHART.ml}" y1="${yZero}" x2="${MKT_CHART.w - MKT_CHART.mr}" y2="${yZero}" class="mkt-grid"/>
        ${foreignBars}
        <line x1="${MKT_CHART.ml}" y1="${MKT_CHART.xAxisY}" x2="${MKT_CHART.w - MKT_CHART.mr}" y2="${MKT_CHART.xAxisY}" class="mkt-axis-base"/>
        ${renderMktXAxis(dates)}
        ${renderMktHits("ihsg", n, readouts, MKT_CHART.mt, MKT_CHART.xAxisY, model.lastIdx)}
      </svg>
    </div>
    <figcaption class="mkt-chart-readout" data-readout="ihsg">${esc(readouts[model.lastIdx])}</figcaption>
  </figure>`;
}

/** Render interactive market breadth % chart fixed 0..100% with 50% threshold and MA5 trend. */
export function renderBreadthChart(dates = [], breadth = []) {
  const model = buildBreadthChartData(dates, breadth);
  const n = model.points.length;
  if (!n || !model.validDays) return '<div class="empty">Data breadth belum tersedia.</div>';

  const yTop = 18;
  const yBot = 168;
  const py = (pctVal) => yBot - (pctVal / 100) * (yBot - yTop);
  const lastValidIdx = model.points.findLastIndex((p) => p.pct !== null);

  const grid = model.ticks
    .map((tk) => {
      const y = py(tk);
      const isMid = tk === 50;
      const cls = isMid ? "mkt-mid-line" : "mkt-grid";
      const lbl = tk === 0 || tk === 50 || tk === 100 ? `<text x="${MKT_CHART.ml - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="mkt-axis-txt${isMid ? " is-mid" : ""}">${tk}%</text>` : "";
      return `<line x1="${MKT_CHART.ml}" y1="${y.toFixed(1)}" x2="${MKT_CHART.w - MKT_CHART.mr}" y2="${y.toFixed(1)}" class="${cls}"/>${lbl}`;
    })
    .join("");

  const barW = Math.max(5, Math.min(13, MKT_PW / n - 3.5));
  const bars = model.points
    .map((p, i) => {
      const { cx } = mktSlotX(n, i);
      const x = cx - barW / 2;
      if (p.pct === null) {
        return `<rect x="${x.toFixed(1)}" y="${(yBot - 16).toFixed(1)}" width="${barW.toFixed(1)}" height="16" rx="1" class="mkt-miss-bar"/>`;
      }
      const h = Math.max(2, (p.pct / 100) * (yBot - yTop));
      const y = yBot - h;
      const fill = p.strong ? "var(--flow-buy)" : "var(--flow-sell)";
      const op = p.strong ? "0.82" : "0.66";
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${fill}" opacity="${op}"/>`;
    })
    .join("");

  const maCoords = model.points.map((p, i) => (p.ma5 === null ? null : [mktSlotX(n, i).cx, py(p.ma5)]));
  const maPaths = contiguousSegments(maCoords)
    .map((seg) => `<path d="${seg.map(([x, y], idx) => `${idx ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ")}" fill="none" stroke="var(--warn)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`)
    .join("");

  const readouts = model.points.map((p) => {
    const share = p.pct === null ? "UNAVAILABLE" : `${p.ups}/${p.total} (${num(p.pct, 0)}%)`;
    const maTxt = p.ma5 === null ? "—" : `${num(p.ma5, 0)}%`;
    return `${dmy(p.date)} ${dow(p.date)} · Naik ${share} · MA5 ${maTxt} · Asing ${p.foreignNet === null ? "—" : rp(p.foreignNet)} · Lokal ${p.localNet === null ? "—" : rp(p.localNet)}`;
  });

  const avgTxt = model.avgPct === null ? "—" : `${num(model.avgPct, 0)}%`;
  const legend = `<div class="mkt-chart-legend">
    <span><i style="background:var(--flow-buy)"></i>≥50% Naik</span>
    <span><i style="background:var(--flow-sell);opacity:.72"></i>&lt;50% Lemah</span>
    <span><i class="ma"></i>MA5</span>
    <span class="right-stat">Rerata ${avgTxt} (${model.strongDays}/${model.validDays} ≥50%)</span>
  </div>`;

  return `<figure class="mkt-chart-fig">
    ${legend}
    <div class="mkt-chart-wrap">
      <svg class="mkt-chart-svg" viewBox="0 0 ${MKT_CHART.w} ${MKT_CHART.h}" role="img">
        <title>Grafik persentase ticker naik per sesi skala 0 sampai 100 persen beserta rata-rata gerak 5 sesi</title>
        ${grid}
        ${bars}
        ${maPaths}
        <line x1="${MKT_CHART.ml}" y1="${MKT_CHART.xAxisY}" x2="${MKT_CHART.w - MKT_CHART.mr}" y2="${MKT_CHART.xAxisY}" class="mkt-axis-base"/>
        ${renderMktXAxis(dates)}
        ${renderMktHits("breadth", n, readouts, MKT_CHART.mt, MKT_CHART.xAxisY, lastValidIdx)}
      </svg>
    </div>
    <figcaption class="mkt-chart-readout" data-readout="breadth">${esc(readouts[lastValidIdx])}</figcaption>
  </figure>`;
}

/* ---------------- IDX Broker Registry (Lokal=Ungu, BUMN=Hijau, Asing=Merah) ---------------- */
export const IDX_BROKER_DIR = Object.freeze({
  AG: { name: "PT Kiwoom Sekuritas Indonesia", category: "foreign" },
  AH: { name: "PT Shinhan Sekuritas Indonesia", category: "foreign" },
  AI: { name: "PT UOB Kay Hian Sekuritas", category: "foreign" },
  AK: { name: "PT UBS Sekuritas Indonesia", category: "foreign" },
  AO: { name: "PT Erdikha Elit Sekuritas", category: "local" },
  AR: { name: "PT Binaartha Sekuritas", category: "local" },
  AT: { name: "PT Phintraco Sekuritas", category: "local" },
  AZ: { name: "PT Sucor Sekuritas", category: "local" },
  BB: { name: "PT Verdhana Sekuritas Indonesia", category: "local" },
  BK: { name: "PT J.P. Morgan Sekuritas Indonesia", category: "foreign" },
  BQ: { name: "PT Korea Investment and Sekuritas Indonesia", category: "foreign" },
  BR: { name: "PT Trust Sekuritas", category: "local" },
  CC: { name: "PT Mandiri Sekuritas", category: "bumn" },
  CD: { name: "PT Mega Capital Sekuritas", category: "local" },
  CP: { name: "PT KB Valbury Sekuritas", category: "foreign" },
  DH: { name: "PT Sinarmas Sekuritas", category: "local" },
  DP: { name: "PT DBS Vickers Sekuritas Indonesia", category: "foreign" },
  DR: { name: "PT RHB Sekuritas Indonesia", category: "foreign" },
  DX: { name: "PT Bahana Sekuritas", category: "bumn" },
  EP: { name: "PT MNC Sekuritas", category: "local" },
  FS: { name: "PT Yuanta Sekuritas Indonesia", category: "foreign" },
  FZ: { name: "PT Waterfront Sekuritas Indonesia", category: "local" },
  GI: { name: "PT Webull Sekuritas Indonesia", category: "foreign" },
  GR: { name: "PT Panin Sekuritas Tbk", category: "local" },
  GW: { name: "PT HSBC Sekuritas Indonesia", category: "foreign" },
  HD: { name: "PT KGI Sekuritas Indonesia", category: "foreign" },
  HP: { name: "PT Henan Putihrai Sekuritas", category: "local" },
  IC: { name: "PT Integrity Capital Sekuritas", category: "local" },
  IF: { name: "PT Samuel Sekuritas Indonesia", category: "local" },
  IN: { name: "PT Investindo Nusantara Sekuritas", category: "local" },
  IU: { name: "PT Indo Capital Sekuritas", category: "local" },
  KI: { name: "PT Ciptadana Sekuritas Asia", category: "local" },
  KK: { name: "PT Phillip Sekuritas Indonesia", category: "foreign" },
  KZ: { name: "PT CLSA Sekuritas Indonesia", category: "foreign" },
  LG: { name: "PT Trimegah Sekuritas Indonesia Tbk", category: "local" },
  LS: { name: "PT Reliance Sekuritas Indonesia Tbk", category: "local" },
  MG: { name: "PT Semesta Indovest Sekuritas", category: "local" },
  MI: { name: "PT Victoria Sekuritas Indonesia", category: "local" },
  NI: { name: "PT BNI Sekuritas", category: "bumn" },
  OD: { name: "PT BRI Danareksa Sekuritas", category: "bumn" },
  PD: { name: "PT Indo Premier Sekuritas", category: "local" },
  PI: { name: "PT Magenta Kapital Sekuritas Indonesia", category: "local" },
  PO: { name: "PT Pilarmas Investindo Sekuritas", category: "local" },
  QA: { name: "PT Pool Advista Sekuritas", category: "local" },
  RB: { name: "PT INA Sekuritas Indonesia", category: "foreign" },
  RF: { name: "PT Buana Capital Sekuritas", category: "local" },
  RO: { name: "PT Pluang Maju Sekuritas", category: "local" },
  RS: { name: "PT Yulie Sekuritas Indonesia Tbk", category: "local" },
  RX: { name: "PT Macquarie Sekuritas Indonesia", category: "foreign" },
  SH: { name: "PT Artha Sekuritas Indonesia", category: "local" },
  SQ: { name: "PT BCA Sekuritas", category: "local" },
  SS: { name: "PT Supra Sekuritas Indonesia", category: "local" },
  TP: { name: "PT OCBC Sekuritas Indonesia", category: "foreign" },
  XA: { name: "PT NH Korindo Sekuritas Indonesia", category: "foreign" },
  XC: { name: "PT Ajaib Sekuritas Asia", category: "local" },
  XL: { name: "PT Stockbit Sekuritas Digital", category: "local" },
  YB: { name: "PT Jasa Utama Capital Sekuritas", category: "local" },
  YJ: { name: "PT Lotus Andalan Sekuritas", category: "local" },
  YP: { name: "PT Mirae Asset Sekuritas Indonesia", category: "foreign" },
  YU: { name: "PT CGS International Sekuritas Indonesia", category: "foreign" },
  ZP: { name: "PT Maybank Sekuritas Indonesia", category: "foreign" },
});

const CATEGORY_META = {
  local: { label: "Lokal", colorClass: "is-local", chipClass: "chip-lokal" },
  bumn: { label: "BUMN", colorClass: "is-bumn", chipClass: "chip-bumn" },
  foreign: { label: "Asing", colorClass: "is-foreign", chipClass: "chip-asing" },
};

/** Resolve IDX broker full name, 3-way institutional category (local=Ungu, bumn=Hijau, foreign=Merah), transaction origin note, and hover tooltip. */
export function getBrokerMeta(code, fallbackName = null, fallbackOrigin = null) {
  const cleanCode = String(code || "").trim().toUpperCase();
  const reg = IDX_BROKER_DIR[cleanCode] || null;
  const origRaw = String(fallbackOrigin || "").trim().toLowerCase();
  let category = reg?.category || "local";
  if (origRaw === "bumn" || origRaw === "government" || origRaw === "broker_type_government") {
    category = "bumn";
  } else if (!reg && (origRaw === "foreign" || origRaw === "asing" || origRaw === "broker_type_foreign")) {
    category = "foreign";
  }
  const flowOrigin = (origRaw === "foreign" || origRaw === "asing" || origRaw === "broker_type_foreign")
    ? "foreign"
    : (origRaw === "domestic" || origRaw === "local" || origRaw === "lokal" || origRaw === "broker_type_local")
      ? "domestic"
      : null;
  const flowOriginLabel = flowOrigin === "foreign" ? "Asing" : flowOrigin === "domestic" ? "Domestik" : null;
  const meta = CATEGORY_META[category] || CATEGORY_META.local;
  const fullName = reg?.name || (fallbackName && String(fallbackName).trim()) || cleanCode || "—";
  const originDiffers = flowOrigin && (
    (flowOrigin === "foreign" && category !== "foreign")
    || (flowOrigin === "domestic" && category === "foreign")
  );
  const roleTag = originDiffers ? `${meta.label} · arus ${flowOriginLabel}` : meta.label;
  return {
    code: cleanCode,
    name: fullName,
    category,
    categoryLabel: meta.label,
    flowOrigin,
    flowOriginLabel,
    colorClass: meta.colorClass,
    chipClass: meta.chipClass,
    tooltip: cleanCode ? `${cleanCode} · ${fullName} (${roleTag})` : fullName,
  };
}

/** Render compact HTML pill for a broker code with 3-category color indicator and full-name hover tooltip. */
export function brokerTagHtml(code, { name = null, origin = null, showName = false, extraHtml = "" } = {}) {
  const m = getBrokerMeta(code, name, origin);
  const label = showName && m.name !== m.code ? `${esc(m.code)} · ${esc(m.name)}` : esc(m.code);
  return `<span class="brk-pill ${m.colorClass}" title="${esc(m.tooltip)}"><i class="brk-dot" aria-hidden="true"></i><span>${label}</span>${extraHtml}</span>`;
}

/** Compact legend explaining 3 IDX broker color categories. */
export function brokerLegendHtml() {
  return `<span class="brk-legend" aria-label="Legenda kategori broker">
    <span class="brk-legend-item is-local"><i class="brk-dot" aria-hidden="true"></i>Lokal (Ungu)</span>
    <span class="brk-legend-item is-bumn"><i class="brk-dot" aria-hidden="true"></i>BUMN (Hijau)</span>
    <span class="brk-legend-item is-foreign"><i class="brk-dot" aria-hidden="true"></i>Asing (Merah)</span>
  </span>`;
}

/* ---------------- Safe Markdown Parser & DOM Renderer for AI Output ---------------- */
function stripDanglingMdStars(str) {
  return String(str)
    .replace(/\*{2,}/g, "")
    .replace(/(^|[\s(])\*(?=\S)/g, "$1")
    .replace(/(?<=\S)\*(?=$|[\s.,;:!?)]|$)/g, "");
}

export function parseInlineMarkdown(text = "") {
  const src = String(text ?? "");
  const out = [];
  const tokenRe = /(`[^`]+`|\*\*\*((?:[^*]|\*(?!\*))+?)\*\*\*|\*\*((?:[^*]|\*(?!\*))+?)\*\*|\*([^\s*](?:[^*]*?[^\s*])?)\*)/g;
  let last = 0;
  let match;
  while ((match = tokenRe.exec(src)) !== null) {
    if (match.index > last) {
      const cleanPlain = stripDanglingMdStars(src.slice(last, match.index));
      if (cleanPlain) out.push({ kind: "text", text: cleanPlain });
    }
    if (match[1].startsWith("`")) {
      out.push({ kind: "code", text: match[1].slice(1, -1) });
    } else if (match[2] !== undefined) {
      out.push({ kind: "strong_em", text: stripDanglingMdStars(match[2]) });
    } else if (match[3] !== undefined) {
      for (const inner of parseInlineMarkdown(match[3])) {
        if (inner.kind === "em") out.push({ kind: "strong_em", text: inner.text });
        else if (inner.kind === "code") out.push(inner);
        else out.push({ kind: "strong", text: inner.text });
      }
    } else if (match[4] !== undefined) {
      out.push({ kind: "em", text: stripDanglingMdStars(match[4]) });
    }
    last = tokenRe.lastIndex;
  }
  if (last < src.length) {
    const cleanTail = stripDanglingMdStars(src.slice(last));
    if (cleanTail) out.push({ kind: "text", text: cleanTail });
  }
  return out;
}

export function parseAiBlocks(rawText = "") {
  const lines = String(rawText ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let i = 0;

  if (lines.length && /^\[Model:[^\]]+\]\s*$/.test(lines[0].trim())) {
    blocks.push({ type: "meta", text: lines[0].trim().slice(1, -1) });
    i = 1;
  }

  let listType = null;
  let listItems = [];
  const flushList = () => {
    if (listItems.length) {
      blocks.push({ type: listType === "ol" ? "olist" : "list", items: listItems });
      listType = null;
      listItems = [];
    }
  };

  for (; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      flushList();
      continue;
    }
    const hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      flushList();
      blocks.push({ type: "heading", level: hMatch[1].length, text: hMatch[2].trim() });
      continue;
    }
    const ulMatch = /^[*\-•]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      if (listType && listType !== "ul") flushList();
      listType = "ul";
      listItems.push(ulMatch[1]);
      continue;
    }
    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      if (listType && listType !== "ol") flushList();
      listType = "ol";
      listItems.push(olMatch[1]);
      continue;
    }
    flushList();
    blocks.push({ type: "paragraph", text: trimmed });
  }
  flushList();
  return blocks;
}

/** Safely render AI markdown output using DOM nodes (zero innerHTML / XSS). */
export function renderAiMarkdown(container, rawText, { muted = false } = {}) {
  if (!container) return;
  container.classList.toggle("desk-muted", Boolean(muted));
  const doc = container.ownerDocument;
  const appendInline = (parent, text) => {
    for (const tok of parseInlineMarkdown(text)) {
      if (tok.kind === "code") {
        const el = doc.createElement("code");
        el.className = "ai-code";
        el.textContent = tok.text;
        parent.append(el);
      } else if (tok.kind === "strong_em") {
        const st = doc.createElement("strong");
        const em = doc.createElement("em");
        em.textContent = tok.text;
        st.append(em);
        parent.append(st);
      } else if (tok.kind === "strong") {
        const st = doc.createElement("strong");
        st.textContent = tok.text;
        parent.append(st);
      } else if (tok.kind === "em") {
        const em = doc.createElement("em");
        em.textContent = tok.text;
        parent.append(em);
      } else {
        parent.append(doc.createTextNode(tok.text));
      }
    }
  };

  const blocks = parseAiBlocks(rawText);
  const nodes = blocks.map((b) => {
    if (b.type === "meta") {
      const div = doc.createElement("div");
      div.className = "ai-meta-bar";
      div.textContent = b.text;
      return div;
    }
    if (b.type === "heading") {
      const tag = doc.createElement(b.level <= 2 ? "h3" : "h4");
      tag.className = "ai-h";
      appendInline(tag, b.text);
      return tag;
    }
    if (b.type === "list" || b.type === "olist") {
      const list = doc.createElement(b.type === "olist" ? "ol" : "ul");
      list.className = "ai-list";
      for (const item of b.items) {
        const li = doc.createElement("li");
        appendInline(li, item);
        list.append(li);
      }
      return list;
    }
    const p = doc.createElement("p");
    p.className = "ai-p";
    appendInline(p, b.text);
    return p;
  });

  container.replaceChildren(...nodes);
}

const AI_SESSION_PREFIX = "bd-ai-v1:";

/** Request /api/analyze with fast-first model routing, sessionStorage caching (Gemini-only), and deterministic fallback. */
export async function requestAiAnalysis({
  endpointPayload,
  cacheKey,
  headerLabel = "",
  skipCache = false,
  timeoutMs = 45000,
  storage = typeof sessionStorage !== "undefined" ? sessionStorage : null,
} = {}) {
  const fullKey = `${AI_SESSION_PREFIX}${cacheKey || "default"}`;
  if (!skipCache && storage) {
    try {
      const hit = storage.getItem(fullKey);
      if (hit) return { text: hit, source: "gemini", cached: true, fallbackUsed: false, model: "session-cache" };
    } catch {
      // Ignore storage read errors in restricted contexts.
    }
  }

  const resp = await fetch("/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      tier: "fast",
      allowDeterministicFallback: true,
      ...endpointPayload,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(json?.error || `HTTP ${resp.status}`);

  const isDetFallback = json?.source === "deterministic-fallback";
  const metaTag = isDetFallback
    ? `[Ringkasan Otomatis · Data Snapshot${headerLabel ? ` · ${headerLabel}` : ""}]`
    : `[Ringkasan AI${headerLabel ? ` · ${headerLabel}` : ""}]`;
  const text = `${metaTag}\n\n${json?.analysis || "Tidak ada respons teks."}`;

  if (!isDetFallback && storage) {
    try {
      storage.setItem(fullKey, text);
    } catch {
      // Ignore storage quota errors.
    }
  }

  return {
    text,
    source: json?.source || "gemini",
    model: json?.model || null,
    fallbackUsed: Boolean(json?.fallbackUsed),
    cached: false,
  };
}

/* ---------------- Jalur Transit shared UI helpers ---------------- */

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

/** Format YYYY-MM-DD as concise Indonesian label, e.g. "18 Des". Never substitutes today. */
export function fmtShortDate(iso) {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return "—";
  const m = Number(iso.slice(5, 7)) - 1;
  const d = Number(iso.slice(8, 10));
  return SHORT_MONTHS[m] ? `${d} ${SHORT_MONTHS[m]}` : iso.slice(0, 10);
}

/** Days elapsed from sourceDate to refDate (both ISO YYYY-MM-DD). Returns null if invalid. */
export function daysBehind(sourceDate, refDate) {
  if (!sourceDate || !refDate) return null;
  const a = Date.parse(`${String(sourceDate).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(refDate).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

/**
 * Render per-source freshness pills (EOD, Broker, Tick, OB, Fund).
 * Flags any source lagging >1 day behind the newest reference date.
 */
export function buildFreshnessStripHtml(sources = [], refDate = null) {
  const valid = (Array.isArray(sources) ? sources : []).filter((s) => s && s.label);
  if (!valid.length) return "";
  const ref = refDate || valid.map((s) => s.date).filter(Boolean).sort().slice(-1)[0] || null;
  return `<div class="fresh-strip" role="group" aria-label="Tanggal pembaruan per sumber data">${valid
    .map((s) => {
      if (!s.date) {
        return `<span class="fp fp-miss" title="${esc(s.label)}: data belum tersedia"><i class="fp-dot" aria-hidden="true"></i>${esc(s.label)} <b>∅</b></span>`;
      }
      const lag = daysBehind(s.date, ref);
      const isLag = typeof lag === "number" && lag > 1;
      const cls = s.stale || isLag ? "fp-warn" : "fp-ok";
      const tip = isLag
        ? `${s.label} per ${s.date} (tertinggal ${lag} hari dari ${ref})`
        : `${s.label} per ${s.date} (EOD)`;
      const warnIcon = isLag || s.stale ? `<span class="fp-flag" aria-hidden="true">!</span>` : "";
      return `<span class="fp ${cls}" title="${esc(tip)}"><i class="fp-dot" aria-hidden="true"></i>${esc(s.label)} <b>${esc(fmtShortDate(s.date))}</b>${warnIcon}</span>`;
    })
    .join("")}</div>`;
}

/**
 * Zero-centered horizontal diverging bar chart comparing 5D/10D/21D/63D net flows
 * on one shared scale (user-selected Quick-Audit visualization).
 * Missing values render an explicit hatched empty bar ("∅ data"), never fake 0.
 * @param {Array<{label:string, value:number|null, unit?:'idr'|'billion', note?:string}>} windows
 */
export function renderWindowDivergingBars(windows = [], { title = "" } = {}) {
  const rows = Array.isArray(windows) ? windows : [];
  if (!rows.length) return "";
  const vals = rows.map((r) => (typeof r.value === "number" && Number.isFinite(r.value) ? Math.abs(r.value) : 0));
  const maxAbs = Math.max(1e-6, ...vals);
  const head = title ? `<div class="wdiv-title">${esc(title)}</div>` : "";
  const body = rows
    .map((r) => {
      const hasVal = typeof r.value === "number" && Number.isFinite(r.value);
      const lbl = esc(r.label || "—");
      if (!hasVal) {
        const note = r.note ? esc(r.note) : "data kurang";
        return `<div class="wdiv-row is-null" title="${lbl}: ${note}">
          <span class="wdiv-lbl">${lbl}</span>
          <div class="wdiv-track"><span class="wdiv-axis" aria-hidden="true"></span><span class="wdiv-null-band" aria-hidden="true"></span></div>
          <span class="wdiv-val mut">∅ data kurang</span>
        </div>`;
      }
      const magPct = Math.max(4, Math.min(100, (Math.abs(r.value) / maxAbs) * 100));
      const isPos = r.value >= 0;
      const fmtVal = r.unit === "billion" ? rp(r.value) : fmtIDR(r.value);
      const sideCls = isPos ? "is-pos" : "is-neg";
      const barStyle = isPos
        ? `left:50%;width:${(magPct / 2).toFixed(1)}%`
        : `right:50%;width:${(magPct / 2).toFixed(1)}%`;
      return `<div class="wdiv-row ${sideCls}" title="${lbl}: ${esc(fmtVal)}${r.note ? ` · ${esc(r.note)}` : ""}">
        <span class="wdiv-lbl">${lbl}</span>
        <div class="wdiv-track">
          <span class="wdiv-axis" aria-hidden="true"></span>
          <span class="wdiv-bar ${sideCls}" style="${barStyle}"></span>
        </div>
        <span class="wdiv-val ${isPos ? "up" : "dn"}">${esc(fmtVal)}</span>
      </div>`;
    })
    .join("");
  return `<div class="wdiv-chart" role="group" aria-label="${esc(title || "Perbandingan arus bersih antar jendela sesi")}">${head}${body}</div>`;
}

/**
 * Mount a pure-ESM Ctrl+K / "/" Quick-Jump command dialog across 67 IDX tickers.
 * Works identically on Pasar, Screener, and Cockpit without extra dependencies.
 */
export function initQuickJump({ getItems, onSelect, placeholder = "Cari kode emiten, rating (A/B/C/D), atau aliran..." } = {}) {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return null;
  let dlg = document.getElementById("quick-jump-dialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "quick-jump-dialog";
    dlg.className = "qj-dialog";
    dlg.setAttribute("aria-label", "Pencarian cepat emiten");
    dlg.innerHTML = `
      <div class="qj-shell">
        <div class="qj-input-row">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input id="qj-input" type="search" autocomplete="off" spellcheck="false" placeholder="${esc(placeholder)}" aria-label="Cari emiten">
          <button type="button" class="qj-esc" id="qj-close" aria-label="Tutup pencarian">Esc</button>
        </div>
        <div class="qj-meta" id="qj-meta">Ketik kode emiten (mis. BBCA, BMRI, TLKM)</div>
        <div class="qj-list" id="qj-list" role="listbox" aria-label="Hasil pencarian emiten"></div>
      </div>`;
    document.body.append(dlg);
  }
  const input = dlg.querySelector("#qj-input");
  const listEl = dlg.querySelector("#qj-list");
  const metaEl = dlg.querySelector("#qj-meta");
  const closeBtn = dlg.querySelector("#qj-close");
  let activeIdx = 0;
  let current = [];

  const selectItem = (item) => {
    if (!item) return;
    dlg.close();
    if (typeof onSelect === "function") {
      onSelect(item);
      return;
    }
    const target = item.href || `decision.html?ticker=${encodeURIComponent(item.ticker)}`;
    location.href = target;
  };

  const renderList = () => {
    const q = (input.value || "").trim().toUpperCase();
    const all = typeof getItems === "function" ? getItems() : [];
    const filtered = !q
      ? all.slice(0, 14)
      : all
          .filter((it) => {
            const hay = `${it.ticker || ""} ${it.name || ""} ${it.rating || ""} ${it.status || ""} ${it.dominance || ""}`.toUpperCase();
            return hay.includes(q);
          })
          .slice(0, 18);
    current = filtered;
    if (activeIdx >= filtered.length) activeIdx = 0;
    metaEl.textContent = q
      ? `${filtered.length} hasil untuk "${q}" (dari ${all.length} emiten)`
      : `Menampilkan ${filtered.length} dari ${all.length} emiten · ↑↓ pilih, Enter buka Cockpit`;
    if (!filtered.length) {
      listEl.innerHTML = `<div class="qj-empty">Tidak ada emiten cocok dengan "${esc(q)}".</div>`;
      return;
    }
    listEl.innerHTML = filtered
      .map((it, i) => {
        const rate = it.rating ? `<span class="qj-rate qj-rate-${esc(String(it.rating).toLowerCase())}">${esc(it.rating)}</span>` : `<span class="qj-rate qj-rate-dyn">R</span>`;
        const dom = it.dominance ? `<span class="qj-dom">${esc(it.dominance)}</span>` : "";
        const price = typeof it.close === "number" ? `<span class="qj-price">${esc(fmtPrice(it.close))}</span>` : "";
        return `<button type="button" class="qj-item${i === activeIdx ? " is-active" : ""}" role="option" aria-selected="${i === activeIdx}" data-qj-idx="${i}">
          ${rate}
          <span class="qj-tk">${esc(it.ticker)}</span>
          <span class="qj-sub">${esc(it.status || it.name || "Pantau")}</span>
          ${dom}
          ${price}
        </button>`;
      })
      .join("");
  };

  const open = () => {
    input.value = "";
    activeIdx = 0;
    renderList();
    if (!dlg.open) dlg.showModal();
    requestAnimationFrame(() => input.focus());
  };

  input.addEventListener("input", () => { activeIdx = 0; renderList(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      dlg.close();
    } else if (e.key === "ArrowDown" && current.length) {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % current.length;
      renderList();
    } else if (e.key === "ArrowUp" && current.length) {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + current.length) % current.length;
      renderList();
    } else if (e.key === "Enter" && current[activeIdx]) {
      e.preventDefault();
      selectItem(current[activeIdx]);
    }
  });
  listEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-qj-idx]");
    if (btn) selectItem(current[Number(btn.dataset.qjIdx)]);
  });
  closeBtn.addEventListener("click", () => dlg.close());
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });

  document.querySelectorAll("[data-open-quickjump]").forEach((btn) => {
    btn.addEventListener("click", open);
  });
  document.addEventListener("keydown", (e) => {
    const tag = (document.activeElement?.tagName || "").toUpperCase();
    const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (dlg.open) dlg.close();
      else open();
    } else if (!typing && e.key === "/" && !dlg.open) {
      e.preventDefault();
      open();
    }
  });
  return { open, close: () => dlg.close(), refresh: renderList };
}

/* ---------------- Inline Trader Term Help & Snapshot Diff ---------------- */

export const TERM_GLOSSARY = {
  OBI5: "Order Book Imbalance 5 level: perbandingan volume antrean beli (bid) vs jual (offer) di 5 fraksi teratas. Positif = bid lebih tebal.",
  OFI: "Order Flow Imbalance: tekanan bersih agresor beli vs jual pada data tick/order flow.",
  "Altman Z": "Skor kesehatan neraca keuangan. > 2,99 zona aman, 1,81–2,99 abu-abu, < 1,81 rawan. Tidak berlaku untuk bank/lembaga keuangan.",
  Tilt: "Arah dominasi kekuatan multi-broker (Top 1/3/5): positif = condong akumulasi bersih, negatif = condong distribusi bersih.",
  "Mark Up": "Fase harga didorong naik; waspadai Mark Up semu saat harga naik tinggi tetapi broker utama mulai net jual.",
  "Histori Singkat": "Emiten baru memiliki sesi flow di bawah batas evaluasi (<10 sesi di Smart Money atau <17/21 sesi di Intel Bandar 21D).",
};

/** Render a concise accessible inline help badge with hover/focus explanation. */
export function termTipHtml(term, displayLabel = term) {
  const desc = TERM_GLOSSARY[term] || "";
  if (!desc) return esc(displayLabel);
  return `<span class="term-tip" tabindex="0" role="note" aria-label="${esc(`${displayLabel}: ${desc}`)}" data-tip="${esc(desc)}" title="${esc(desc)}">${esc(displayLabel)}<i class="term-q" aria-hidden="true">?</i></span>`;
}

export const SCREENER_DIFF_STORAGE_KEY = "bd-screener-prev-snapshot-v1";

/**
 * Pure snapshot diff between a previously saved EOD snapshot and current items.
 * Never fabricates changes when prev.dataAsOf === currDate or on first run.
 */
export function computeScreenerDiff(currItems = [], currDate = "", storage = typeof localStorage !== "undefined" ? localStorage : null) {
  const changes = new Map();
  let prevDate = null;
  if (!currDate || !storage || typeof storage.getItem !== "function") {
    return { prevDate, hasBaseline: false, changes };
  }
  let prev = null;
  try {
    const raw = storage.getItem(SCREENER_DIFF_STORAGE_KEY);
    if (raw) prev = JSON.parse(raw);
  } catch {
    prev = null;
  }
  if (!prev || typeof prev !== "object" || !prev.dataAsOf || !prev.byTicker || prev.dataAsOf === currDate) {
    return { prevDate: prev?.prevDate || prev?.dataAsOf || null, hasBaseline: Boolean(prev?.dataAsOf && prev.dataAsOf !== currDate), changes };
  }
  prevDate = prev.dataAsOf;
  const ratingRank = { A: 4, B: 3, C: 2, D: 1 };
  for (const it of currItems) {
    const old = prev.byTicker[it?.ticker];
    if (!old) continue;
    const tags = [];
    const rNew = it.decisionRating || null;
    const rOld = old.rating || null;
    if (rNew && rOld && rNew !== rOld) {
      const up = (ratingRank[rNew] ?? 0) > (ratingRank[rOld] ?? 0);
      tags.push({ kind: up ? "up" : "dn", label: `${up ? "Naik" : "Turun"} ${rOld}→${rNew}` });
    }
    if (Boolean(it.confluence2x?.valid) && !old.conf2x) {
      tags.push({ kind: "up", label: "2X Baru" });
    }
    if (Boolean(it.positionContext?.underwater) && !old.underwater) {
      tags.push({ kind: "warn", label: "Baru Underwater" });
    }
    if (it.status === "ok" && old.status && old.status !== "ok") {
      tags.push({ kind: "up", label: "Lolos 21D" });
    }
    if (tags.length) changes.set(it.ticker, tags);
  }
  return { prevDate, hasBaseline: true, changes };
}

/** Persist compact snapshot keyed by actual payload dataAsOf (never overwrites a different date without archiving prev). */
export function saveScreenerSnapshot(currItems = [], currDate = "", storage = typeof localStorage !== "undefined" ? localStorage : null) {
  if (!currDate || !storage || typeof storage.setItem !== "function") return false;
  try {
    const raw = storage.getItem(SCREENER_DIFF_STORAGE_KEY);
    const prev = raw ? JSON.parse(raw) : null;
    if (prev?.dataAsOf === currDate) return false;
    const byTicker = {};
    for (const it of currItems) {
      if (!it?.ticker) continue;
      byTicker[it.ticker] = {
        rating: it.decisionRating || null,
        status: it.status || null,
        conf2x: Boolean(it.confluence2x?.valid),
        underwater: Boolean(it.positionContext?.underwater),
      };
    }
    const next = {
      dataAsOf: currDate,
      prevDate: prev?.dataAsOf || null,
      byTicker,
    };
    storage.setItem(SCREENER_DIFF_STORAGE_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}
