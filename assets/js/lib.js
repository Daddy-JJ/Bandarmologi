/* Format angka + chart SVG kecil. Tanpa dependency. */

const nf = (d = 0) => new Intl.NumberFormat("id-ID", { minimumFractionDigits: d, maximumFractionDigits: d });

export const num = (v, d = 0) => (v === null || v === undefined || Number.isNaN(v) ? "—" : nf(d).format(v));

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

/** Sparkline garis untuk seri angka. */
export function sparkline(values, { w = 120, h = 28, color = "currentColor", fill = true } = {}) {
  const v = values.filter((x) => typeof x === "number");
  if (v.length < 2) return "";
  const min = Math.min(...v);
  const max = Math.max(...v);
  const span = max - min || 1;
  const step = w / (v.length - 1);
  const pts = v.map((x, i) => [i * step, h - ((x - min) / span) * (h - 3) - 1.5]);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const area = `${line} L${w} ${h} L0 ${h} Z`;
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    ${fill ? `<path d="${area}" fill="${color}" opacity=".12"/>` : ""}
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/>
  </svg>`;
}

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
