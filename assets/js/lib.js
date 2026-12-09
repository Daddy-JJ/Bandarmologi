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
      const cls = v >= 0 ? "b" : "s";
      return `<div class="bar ${cls}" style="height:${pctH.toFixed(1)}%" title="${dmy(d)} · ${rp(v)}"></div>`;
    })
    .join("");
  return `<div class="bars" style="height:${h}px">${bars}</div>
    <div class="bars-x"><span>${dmy(dates[0])}</span><span>${dmy(dates[dates.length - 1])}</span></div>`;
}

/** Bar chart divergen horizontal: satu baris per label, dipakai di view asing vs lokal. */
export function divergeBars(rows, { w = 300, rowH = 16 } = {}) {
  const max = Math.max(1, ...rows.flatMap((r) => [Math.abs(r.a), Math.abs(r.b)]));
  const mid = w / 2;
  const body = rows
    .map((r, i) => {
      const y = i * rowH;
      const aw = (Math.abs(r.a) / max) * (mid - 2);
      const bw = (Math.abs(r.b) / max) * (mid - 2);
      const aLeft = r.a >= 0 ? mid - aw : mid;
      const bLeft = r.b >= 0 ? mid - bw : mid;
      return `<g>
        <rect x="${aLeft.toFixed(1)}" y="${y + 2}" width="${Math.max(aw, 0.8).toFixed(1)}" height="${rowH / 2 - 2}"
          fill="var(--flow-buy)" opacity=".85" rx="1"/>
        <rect x="${bLeft.toFixed(1)}" y="${y + rowH / 2}" width="${Math.max(bw, 0.8).toFixed(1)}" height="${rowH / 2 - 2}"
          fill="var(--color-muted-foreground)" opacity=".55" rx="1"/>
      </g>`;
    })
    .join("");
  return `<svg class="spark" viewBox="0 0 ${w} ${rows.length * rowH}" style="height:${rows.length * rowH}px" aria-hidden="true">
    <line x1="${mid}" y1="0" x2="${mid}" y2="${rows.length * rowH}" stroke="var(--color-border)" stroke-width="1"/>
    ${body}
  </svg>`;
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
