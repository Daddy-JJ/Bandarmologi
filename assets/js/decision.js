'use strict';

import { buildFreshnessStripHtml, callMcpTool, esc, fmtIDR, fmtPct, fmtPrice, getBrokerMeta, initQuickJump, renderAiMarkdown, renderWindowDivergingBars, requestAiAnalysis, sortDesc } from './lib.js';

const numFmt = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const intFmt = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
const obj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const present = (v) => v != null && v !== '' && (typeof v !== 'object' || Object.keys(v).length > 0);

const aiCache = new Map();
const layer2LiveCache = new Map();
let lastStatusMsg = '';
let activeWindow = '10';

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) node.setAttribute(k, String(v));
  }
  for (const ch of children) node.append(ch);
  return node;
}

function svgIcon(kind) {
  const paths = {
    PASS: ['M20 6L9 17l-5-5'],
    WARN: ['M12 9v4', 'M12 17h.01', 'M10.3 3.6L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.6a2 2 0 0 0-3.4 0z'],
    FAIL: ['M18 6L6 18', 'M6 6l12 12'],
    UNAVAILABLE: ['M5 12h14'],
    INFO: ['M12 16v-4', 'M12 8h.01', 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z'],
    ACTION: ['M5 12h14', 'M12 5l7 7-7 7'],
    NOTE: ['M12 16v-4', 'M12 8h.01', 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z'],
    CHECK_PENDING: ['M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z'],
    MISSING: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M5.6 5.6l12.8 12.8'],
  }[kind] || ['M5 12h14'];
  return svgEl(
    'svg',
    { viewBox: '0 0 24 24', width: '14', height: '14', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'aria-hidden': 'true' },
    paths.map((d) => svgEl('path', { d })),
  );
}

function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

function scalar(v) {
  if (!present(v)) return '—';
  if (typeof v === 'number') return Number.isFinite(v) ? numFmt.format(v) : '—';
  if (typeof v === 'boolean') return v ? 'Ya' : 'Tidak';
  return String(v);
}

export { fmtIDR, fmtPct, fmtPrice };
export const fmtLot = (v) => (typeof v === 'number' && Number.isFinite(v) ? `${intFmt.format(Math.round(v))} lot` : '—');
export const fmtRR = (v) => (typeof v === 'number' && Number.isFinite(v) ? `${numFmt.format(v)} R` : '—');

const PHASE_LABELS = {
  unclassified: 'Belum terklasifikasi',
  accumulation: 'Akumulasi',
  distribution: 'Distribusi',
  markup: 'Markup',
  markdown: 'Markdown',
};

const FLOW_LABELS = {
  acc: 'Akumulasi',
  strong: 'Akumulasi kuat',
  mixed: 'Campuran',
  distribution: 'Distribusi',
  noise: 'Belum meyakinkan',
};

const DECISION_LABELS = {
  WAIT_AND_SEE: 'Wait & See',
  WATCHLIST_ACTIVE: 'Pantau Aktif',
  WATCHLIST_PASSIVE: 'Pantau Pasif',
  BUY_SETUP: 'Buy Setup',
};

const TRIGGER_LABELS = {
  support_rejection: 'Rejection support',
  breakout_retest: 'Breakout–retest',
  range_breakout: 'Breakout range',
  markup_pullback: 'Pullback markup',
};

// Pure UI helpers exported for unit/smoke verification
export function groupTickersByRating(decisions) {
  const defs = [
    { rating: 'A', title: 'Siap Setup', tone: 'good', icon: 'PASS', emptyText: 'Belum ada setup Rating A.' },
    { rating: 'B', title: 'Pantau Aktif', tone: 'wait', icon: 'WARN', emptyText: 'Belum ada kandidat Rating B.' },
    { rating: 'C', title: 'Pantau Pasif', tone: 'unavail', icon: 'INFO', emptyText: 'Tidak ada emiten Rating C.' },
    { rating: 'D', title: 'Hindari / Blokir', tone: 'bad', icon: 'FAIL', emptyText: 'Tidak ada emiten Rating D.' },
  ];
  const byRating = new Map(defs.map((def) => [def.rating, []]));
  const list = Array.isArray(decisions) ? decisions : [];
  for (const d of list) {
    if (typeof d?.ticker !== 'string' || !d.ticker.trim()) continue;
    const r = String(d.rating || 'D').trim().toUpperCase();
    const bucket = byRating.get(r) || byRating.get('D');
    bucket.push(d);
  }
  return defs.map((def) => {
    const items = byRating.get(def.rating).sort(
      (x, y) => ((y.score?.total ?? -1) - (x.score?.total ?? -1)) || x.ticker.localeCompare(y.ticker, 'id'),
    );
    return { ...def, items };
  });
}

export function mergeFlowNodes(pipeline, tree) {
  const pList = Array.isArray(pipeline) ? pipeline : [];
  const tList = Array.isArray(tree) ? tree : [];
  const defaults = ['FLOW', 'FASE', 'TRIGGER', 'RISK'];
  const count = Math.max(4, pList.length, tList.length);
  const nodes = [];
  for (let i = 0; i < count; i += 1) {
    const p = pList[i] || {};
    const nodeId = p.name || tList[i]?.nodeId || defaults[i] || `STEP ${i + 1}`;
    const t = tList.find((item) => item?.nodeId === nodeId) || tList[i] || {};
    const evidence = Array.isArray(t.evidence) && t.evidence.length
      ? t.evidence
      : (Array.isArray(p.evidence) ? p.evidence : []);
    nodes.push({
      nodeId,
      status: String(p.status || 'UNAVAILABLE').toUpperCase(),
      question: t.question || `Evaluasi ${nodeId}`,
      answer: t.answer ?? '—',
      evidence,
      blockedReason: t.blockedReason || p.blockedReason || null,
      nextNode: t.nextNode ?? (i + 1 < count ? defaults[i + 1] || null : null),
    });
  }
  const firstBlockedIdx = nodes.findIndex((n) => n.status === 'FAIL' || n.status === 'WARN' || present(n.blockedReason));
  return { nodes, defaultIdx: firstBlockedIdx >= 0 ? firstBlockedIdx : 0 };
}

export function groupRequiredConfirmations(items) {
  const list = Array.isArray(items) ? items.filter(present) : [];
  const groups = [
    { key: 'flow', title: 'Data & Flow', items: [] },
    { key: 'trigger', title: 'Trigger & Volume', items: [] },
    { key: 'risk', title: 'Risk & Likuiditas', items: [] },
    { key: 'other', title: 'Syarat Lainnya', items: [] },
  ];
  for (const item of list) {
    const txt = String(item);
    if (/eod|cakupan|beli berulang|jendela|struktur|akumulasi|markup/i.test(txt)) groups[0].items.push(txt);
    else if (/pola|pemicu|volume/i.test(txt)) groups[1].items.push(txt);
    else if (/biaya|jarak|likuiditas|stop|r:r|resistance|target|swing/i.test(txt)) groups[2].items.push(txt);
    else groups[3].items.push(txt);
  }
  return groups.filter((g) => g.items.length > 0);
}

export function buildLadderPoints(tp) {
  const sl = tp?.stopLoss?.price;
  const elow = tp?.entryZone?.low;
  const ehigh = tp?.entryZone?.high;
  const tp1 = tp?.tp1?.price;
  const tp2 = tp?.tp2?.price;
  const nums = [sl, elow, ehigh, tp1, tp2].filter((n) => typeof n === 'number' && Number.isFinite(n));
  if (nums.length < 4) return null;
  const rawMin = Math.min(...nums);
  const rawMax = Math.max(...nums);
  const span = Math.max(1, rawMax - rawMin);
  const pad = span * 0.08;
  const min = rawMin - pad;
  const totalSpan = span + pad * 2;
  const toX = (val) => Math.max(40, Math.min(680, 40 + ((val - min) / totalSpan) * 640));
  return {
    xSL: toX(sl),
    xEL: toX(elow),
    xEH: toX(ehigh),
    xTP1: toX(tp1),
    xTP2: toX(tp2),
  };
}

export function buildCalendarSeries(cal, selectedBroker = 'ALL', unit = 'rp') {
  const dates = Array.isArray(cal?.dates) ? [...cal.dates].sort() : [];
  const brokers = Array.isArray(cal?.brokers) ? [...cal.brokers].sort() : [];
  const rows = Array.isArray(cal?.rows) ? cal.rows : [];
  const matrix = new Map();
  for (const r of rows) {
    const d = r?.date;
    const b = r?.brokerCode;
    if (!d || !b) continue;
    if (!matrix.has(d)) matrix.set(d, new Map());
    matrix.get(d).set(b, r);
  }

  const chosenBrokers = selectedBroker === 'ALL' ? brokers : (brokers.includes(selectedBroker) ? [selectedBroker] : []);
  let runningCum = 0;
  let hasStartedCum = false;
  const points = dates.map((d) => {
    const parts = [];
    let total = 0;
    let anyMetric = false;
    let anyRow = false;
    for (const b of chosenBrokers) {
      const r = matrix.get(d)?.get(b);
      if (!r) {
        parts.push({ brokerCode: b, missing: true });
        continue;
      }
      anyRow = true;
      const nv = r.netValue ?? (r.buyValue - r.sellValue);
      const metric = unit === 'lot' ? r.netVolume : nv;
      if (typeof metric === 'number' && Number.isFinite(metric)) {
        total += metric;
        anyMetric = true;
      }
      parts.push({ brokerCode: b, missing: false, row: r, netValue: nv });
    }
    if (anyMetric) {
      runningCum += total;
      hasStartedCum = true;
    }
    return {
      date: d,
      missing: !anyRow || !anyMetric,
      value: anyMetric ? total : null,
      cumulative: anyMetric && hasStartedCum ? runningCum : null,
      parts,
    };
  });

  return { dates, brokers, matrix, points };
}

export function buildCandleChartModel(candles = [], daysLimit = 66) {
  const list = Array.isArray(candles) ? candles.slice(-Math.max(1, daysLimit)) : [];
  if (!list.length) return { bars: [], minPrice: 0, maxPrice: 1, maxVol: 1, domSpans: [] };
  let minPrice = Infinity;
  let maxPrice = -Infinity;
  let maxVol = 1;
  const bars = list.map((row, idx) => {
    const [date, open, high, low, close, volume, foreignNet, domCode] = row;
    if (low < minPrice) minPrice = low;
    if (high > maxPrice) maxPrice = high;
    if (volume > maxVol) maxVol = volume;
    const regime = domCode === 'F' ? 'FOREIGN' : domCode === 'D' ? 'DOMESTIC' : domCode === 'N' ? 'NETRAL' : 'UNAVAILABLE';
    return { idx, date, open, high, low, close, volume, foreignNet, regime };
  });
  const domSpans = [];
  for (let i = 0; i < bars.length; i += 1) {
    const last = domSpans[domSpans.length - 1];
    if (last && last.regime === bars[i].regime) {
      last.endIdx = i;
      last.count += 1;
    } else {
      domSpans.push({ regime: bars[i].regime, startIdx: i, endIdx: i, count: 1 });
    }
  }
  return { bars, minPrice, maxPrice, maxVol, domSpans };
}

export function buildCompositeOverlay(bars = [], allCandlesCount = 0, brokerSeries = null, activeCodes = [], combine = false) {
  if (!bars.length || !brokerSeries?.brokers?.length || !activeCodes.length) return [];
  const startGlobalIdx = Math.max(0, allCandlesCount - bars.length);
  const selected = brokerSeries.brokers.filter((b) => activeCodes.includes(b.code));
  if (!selected.length) return [];

  const toCumulativeLine = (netByLocalIdx) => {
    const pts = [];
    let cum = 0;
    for (let i = 0; i < bars.length; i += 1) {
      if (netByLocalIdx.has(i)) {
        cum += netByLocalIdx.get(i);
        pts.push({ idx: i, cum });
      }
    }
    return pts;
  };

  if (combine) {
    const sumMap = new Map();
    for (const b of selected) {
      for (const [gIdx, nv] of b.pts || []) {
        const lIdx = gIdx - startGlobalIdx;
        if (lIdx >= 0 && lIdx < bars.length) {
          sumMap.set(lIdx, (sumMap.get(lIdx) || 0) + nv);
        }
      }
    }
    const pts = toCumulativeLine(sumMap);
    return pts.length ? [{ code: `GABUNGAN (${selected.map((b) => b.code).join('+')})`, isCombined: true, pts }] : [];
  }

  return selected
    .map((b) => {
      const m = new Map();
      for (const [gIdx, nv] of b.pts || []) {
        const lIdx = gIdx - startGlobalIdx;
        if (lIdx >= 0 && lIdx < bars.length) m.set(lIdx, nv);
      }
      return { code: b.code, orig: b.orig, isCombined: false, pts: toCumulativeLine(m) };
    })
    .filter((line) => line.pts.length > 0);
}

export function filterPnlRows(windowObj, originFilter = 'ALL') {
  const rows = Array.isArray(windowObj?.rows) ? windowObj.rows : [];
  const filtered = rows.filter((r) => {
    if (originFilter === 'FOREIGN') return r.origin === 'foreign';
    if (originFilter === 'DOMESTIC') return r.origin === 'domestic' || r.origin === 'bumn';
    return true;
  });
  const profit = filtered.filter((r) => (r.totalPnl ?? 0) > 0).sort((a, b) => (b.totalPnl ?? 0) - (a.totalPnl ?? 0));
  const loss = filtered.filter((r) => (r.totalPnl ?? 0) < 0).sort((a, b) => (a.totalPnl ?? 0) - (b.totalPnl ?? 0));
  const active = [...filtered].sort((a, b) => (b.grossVal ?? 0) - (a.grossVal ?? 0));
  return { profit, loss, active };
}

export function buildDominanceSpans(cal) {
  const dates = Array.isArray(cal?.dates) ? [...cal.dates] : [];
  const rawDom = Array.isArray(cal?.dominance) ? cal.dominance : [];
  // Align dominance entries to chronological dates order (buildCalendarSeries sorts dates ascending)
  const datePairs = dates.map((d, idx) => ({ d, raw: rawDom[idx] ?? null })).sort((a, b) => a.d.localeCompare(b.d));
  const summary = { FOREIGN: 0, DOMESTIC: 0, NETRAL: 0, UNAVAILABLE: 0 };
  const points = datePairs.map(({ d, raw }) => {
    const reg = raw?.r;
    const validReg = reg === 'FOREIGN' || reg === 'DOMESTIC' || reg === 'NETRAL' ? reg : 'UNAVAILABLE';
    summary[validReg] += 1;
    const f = typeof raw?.f === 'number' && Number.isFinite(raw.f) ? raw.f : null;
    const p = typeof raw?.p === 'number' && Number.isFinite(raw.p) ? raw.p : null;
    return {
      date: d,
      regime: validReg,
      missing: validReg === 'UNAVAILABLE',
      foreignNet: f,
      domesticNet: f == null ? null : -f,
      netSharePct: p,
      reason: raw?.why ?? null,
    };
  });

  const spans = [];
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    const last = spans[spans.length - 1];
    if (last && last.regime === pt.regime) {
      last.endIdx = i;
      last.count += 1;
      last.endDate = pt.date;
    } else {
      spans.push({
        regime: pt.regime,
        startIdx: i,
        endIdx: i,
        count: 1,
        startDate: pt.date,
        endDate: pt.date,
      });
    }
  }
  const hasData = points.some((pt) => !pt.missing);
  return { points, spans, summary, hasData };
}

const COST_ZONE_LABEL = {
  DISKON_UNDERWATER: 'Diskon / Underwater (< −2%)',
  IDEAL_NEAR_COST: 'Ideal Dekat Modal (−2% s.d +5%)',
  LANJUT_TERUKUR: 'Lanjut Terukur (+5% s.d +12%)',
  EXTENDED_RAWAN_TP: 'Extended (> +12%, rawan TP)',
};

export function buildUnifiedPriceMap(d, intelItem = null) {
  const tp = d?.tradingPlan || null;
  const leader = intelItem?.campaign?.leader || intelItem?.campaign?.leaderCandidate || null;
  const ctx = intelItem?.positionContext || {};
  const proj = intelItem?.projection || {};

  const rawPoints = [
    { key: 'sl', label: 'Stop Loss', price: tp?.stopLoss?.price ?? null, pinCls: 'pin-sl' },
    { key: 'bandarCost', label: leader ? `Modal ${leader.brokerCode}` : 'Modal 21D', price: leader?.netCost ?? d?.estimate?.netCost21 ?? null, pinCls: 'pin-cost' },
    { key: 'entry', label: 'Entry Zone', price: tp?.entryZone?.low ?? null, pinCls: 'pin-entry' },
    { key: 'close', label: 'Close', price: d?.fact?.lastClose ?? intelItem?.lastClose ?? null, pinCls: 'pin-close' },
    { key: 'supply', label: 'Ref. Suplai', price: ctx.nearestSupplyReference ?? null, pinCls: 'pin-supply' },
    { key: 'r1', label: 'Skenario R1', price: proj.valid ? proj.r1 : null, pinCls: 'pin-r1' },
    { key: 'tp1', label: 'TP1', price: tp?.tp1?.price ?? null, pinCls: 'pin-tp' },
    { key: 'tp2', label: 'TP2', price: tp?.tp2?.price ?? null, pinCls: 'pin-tp' },
  ].filter((p) => typeof p.price === 'number' && Number.isFinite(p.price) && p.price > 0);

  if (rawPoints.length < 2) return null;
  const minPrice = Math.min(...rawPoints.map((p) => p.price));
  const maxPrice = Math.max(...rawPoints.map((p) => p.price));
  const span = Math.max(1, maxPrice - minPrice);

  const markers = rawPoints
    .map((p) => ({
      ...p,
      xPct: Number((4 + ((p.price - minPrice) / span) * 92).toFixed(2)),
    }))
    .sort((a, b) => a.price - b.price);

  return {
    minPrice,
    maxPrice,
    costZone: ctx.costZone || null,
    costZoneLabel: COST_ZONE_LABEL[ctx.costZone] || null,
    markers,
  };
}

export function formatDeterministicMemo(d, intelItem = null, layer2Entry = null, sources = null) {
  const ticker = d?.ticker || intelItem?.ticker || '—';
  const rep = intelItem?.reportSummary || null;
  const verdictOneLiner = rep?.verdictOneLiner
    || `${ticker}: Rating ${d?.rating || 'D'} (${DECISION_LABELS[d?.decision] ?? d?.decision ?? 'WAIT_AND_SEE'}) · Data per ${d?.data_as_of || '—'}.`;
  const bullFacts = Array.isArray(rep?.bullFacts) && rep.bullFacts.length
    ? rep.bullFacts
    : (d?.opinion?.phaseEvidence?.length ? d.opinion.phaseEvidence.slice(0, 3) : ['Belum ada bukti akumulasi multi-sesi yang terkonfirmasi.']);
  const bearRisks = Array.isArray(rep?.bearRisks) && rep.bearRisks.length
    ? rep.bearRisks
    : [d?.whyNotBuyNow || 'Patuhi batas risiko & konfirmasi sebelum bertindak.'];
  const executionChecklist = Array.isArray(rep?.executionChecklist) && rep.executionChecklist.length
    ? rep.executionChecklist
    : (Array.isArray(d?.requiredConfirmation) && d.requiredConfirmation.length ? d.requiredConfirmation.slice(0, 3) : ['Tunggu pembaruan EOD berikutnya.']);
  const invalidationRule = rep?.invalidationRule
    || d?.invalidationConditions?.[0]
    || 'Batal skenario bila close menembus support atau terjadi distribusi beruntun.';

  const prov = rep?.provenance || {};
  const eodDate = prov.eodDate || d?.data_as_of || sources?.eodDate || '—';
  const obDate = prov.orderbookDate || layer2Entry?.orderBook?.trade_date || sources?.orderbookDate || '—';
  const fundDate = prov.fundamentalsDate || String(layer2Entry?.fundamentals?.fetched_at || sources?.fundamentalsDate || '—').slice(0, 10);

  const mdLines = [
    `## Memo Trading ${ticker} (${eodDate})`,
    '',
    `**Ringkasan:** ${verdictOneLiner}`,
    '',
    '### Bukti Pendukung',
    ...bullFacts.map((x) => `- ${x}`),
    '',
    '### Risiko & Blocker',
    ...bearRisks.map((x) => `- ${x}`),
    '',
    '### Checklist Sebelum Eksekusi',
    ...executionChecklist.map((x) => `- [ ] ${x}`),
    '',
    `**Invalidasi:** ${invalidationRule}`,
    `_Sumber: EOD ${eodDate} · OrderBook ${obDate} · Fundamental ${fundDate}_`,
  ];

  return {
    ticker,
    verdictOneLiner,
    bullFacts,
    bearRisks,
    executionChecklist,
    invalidationRule,
    provenanceText: `EOD ${eodDate} · OB ${obDate} · Fund ${fundDate}`,
    markdownText: mdLines.join('\n'),
  };
}

function fmtNumId(v, digits = 1) {
  return typeof v === 'number' && Number.isFinite(v)
    ? v.toLocaleString('id-ID', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : '—';
}

export function buildDecisionConfluenceSummary(d, intelItem = null, layer2Entry = null, sources = null) {
  const ticker = d?.ticker || intelItem?.ticker || '—';
  const rating = d?.rating || 'D';
  const action = d?.decision || 'WAIT_AND_SEE';
  const actionLabel = DECISION_LABELS[action] ?? action;
  const phaseLabel = PHASE_LABELS[d?.phase] ?? (d?.phase || '—');
  const flowLabel = FLOW_LABELS[d?.flow] ?? (d?.flow || '—');
  const leader = intelItem?.campaign?.leader || null;
  const cand = intelItem?.campaign?.leaderCandidate || null;
  const ctx = intelItem?.positionContext || {};
  const intelPhase = intelItem?.flowPulse?.phase || null;
  const ob = layer2Entry?.orderBook || null;
  const fund = layer2Entry?.fundamentals || null;
  const tf = layer2Entry?.tickFlow || null;
  const isInsufficient = d?.data_quality_status === 'insufficient' || d?.data_quality_status === 'stale';

  const evidenceFor = [];
  if (d?.flow === 'strong' || d?.flow === 'acc') {
    evidenceFor.push(`Flow v1 berstatus ${flowLabel} pada fase ${phaseLabel} (skor audit ${d?.score?.total ?? '—'}/${d?.score?.max ?? 10}).`);
  }
  if (leader) {
    const shareTxt = ctx.leaderLotShare != null ? ` (${fmtNumId(ctx.leaderLotShare * 100, 1)}% vol 21S)` : '';
    const gapTxt = ctx.costGapPct != null ? `, gap harga ${fmtPct(ctx.costGapPct, 1)}` : '';
    evidenceFor.push(`Intel Bandar 21D: Akumulator inti ${leader.brokerCode}${shareTxt}, modal est. ${fmtPrice(leader.netCost)}${gapTxt}.`);
  } else if (cand) {
    evidenceFor.push(`Intel Bandar 21D mencatat kandidat ${cand.brokerCode}, belum lolos penuh gate materialitas/konsistensi.`);
  }
  const blockersAndRisks = [];
  if (ob?.obi5 != null) {
    const obStamp = [ob.slot || 'EOD', ob.trade_date || sources?.orderbookDate].filter(Boolean).join(' ');
    const spr = ob.spread_bps != null ? `, spread ${fmtNumId(ob.spread_bps, 0)} bps` : '';
    const obLine = `Order Book (${obStamp}): OBI5 ${fmtPct(ob.obi5 * 100, 0)}${spr}.`;
    if (ob.obi5 >= 0.05) {
      evidenceFor.push(obLine);
    } else if (ob.obi5 <= -0.1) {
      blockersAndRisks.push(`Tekanan jual di ${obLine}`);
    } else {
      evidenceFor.push(`${obLine.slice(0, -1)} (netral).`);
    }
  }
  if (fund?.altman_z != null || fund?.per_ttm != null) {
    const zPart = fund.altman_z != null ? `Altman Z ${fmtNumId(fund.altman_z, 2)} (${fund.altman_zona || '—'})` : null;
    const pPart = fund.per_ttm != null ? `PER ${fmtNumId(fund.per_ttm, 1)}×` : null;
    const fLine = `Neraca & Valuasi: ${[zPart, pPart].filter(Boolean).join(' · ')}.`;
    if (fund.altman_z != null && fund.altman_z < 1.81) {
      blockersAndRisks.push(`Waspada ${fLine}`);
    } else {
      evidenceFor.push(fLine);
    }
  }
  if (!evidenceFor.length) {
    evidenceFor.push(`Fase ${phaseLabel} · Flow ${flowLabel}; belum ada konfirmasi akumulasi atau microstructure yang menonjol.`);
  }

  if (d?.whyNotBuyNow) blockersAndRisks.push(d.whyNotBuyNow);
  if (d?.data_quality_status === 'stale') {
    blockersAndRisks.push(`Snapshot ${ticker} per ${d.data_as_of} berstatus kedaluwarsa — perlakukan hanya sebagai audit historis.`);
  } else if (d?.data_quality_status === 'insufficient') {
    blockersAndRisks.push(`Histori masih singkat/parsial (${d?.number_of_sessions ?? 0} sesi) — sinyal belum matang untuk posisi agresif.`);
  }
  if (intelPhase === 'REVERSING') {
    blockersAndRisks.push('Denyut 3/5/21D Intel Bandar sedang REVERSING (arus pendek berbalik keluar).');
  }
  if (ctx.extendedAboveCost && ctx.costGapPct != null) {
    blockersAndRisks.push(`Harga berjarak ${fmtPct(ctx.costGapPct, 1)} di atas estimasi net cost bandar — rawan pullback.`);
  }
  if (ctx.underwater && ctx.costGapPct != null) {
    blockersAndRisks.push(`Posisi bandar 21D underwater (${fmtPct(ctx.costGapPct, 1)} vs modal) — tunggu konfirmasi reversal beli.`);
  }
  if (tf?.foreignNetPct != null && tf.foreignNetPct < -5) {
    blockersAndRisks.push(`Tape tick asing sedang net jual (${fmtPct(tf.foreignNetPct, 1)}).`);
  }
  if (Array.isArray(d?.invalidationConditions) && d.invalidationConditions.length) {
    blockersAndRisks.push(`Batal skenario bila: ${d.invalidationConditions[0]}`);
  }
  if (!blockersAndRisks.length) {
    blockersAndRisks.push('Wajib patuhi area Stop Loss, ukuran posisi, dan risiko slippage sebelum eksekusi.');
  }

  let postureTone = 'wait';
  let postureBadge = `Rating ${rating} · ${actionLabel}`;
  let headline = `${ticker}: Status ${actionLabel} (${rating}) — cek konfirmasi sebelum eksekusi.`;

  if (isInsufficient) {
    postureTone = 'unavail';
    postureBadge = d?.data_quality_status === 'stale' ? `Data Kedaluwarsa · Rating ${rating}` : 'Histori Belum Cukup';
    headline = `${ticker}: Cakupan data belum memadai untuk setup aktif (${d?.data_quality_status?.toUpperCase() || 'INSUFFICIENT'}).`;
  } else if (action === 'BUY_SETUP' && rating === 'A' && intelPhase !== 'REVERSING' && !ctx.extendedAboveCost) {
    postureTone = 'good';
    postureBadge = `Setup Siap · Rating A (${actionLabel})`;
    headline = leader
      ? `${ticker}: Setup Rating A sejalan dengan akumulator inti ${leader.brokerCode} di 21D.`
      : `${ticker}: Semua syarat rencana terpenuhi (Rating A · ${actionLabel}).`;
  } else if (intelPhase === 'REVERSING' || action === 'WAIT_AND_SEE') {
    postureTone = rating === 'D' && !leader ? 'bad' : 'wait';
    postureBadge = leader && action === 'WAIT_AND_SEE'
      ? `Sinyal Campuran · ${actionLabel} vs ${leader.brokerCode}`
      : `Tahan (${rating} · ${actionLabel})`;
    headline = leader && action === 'WAIT_AND_SEE'
      ? `${ticker}: Intel Bandar 21D mencatat ${leader.brokerCode}, namun sistem tetap menahan (${actionLabel}) karena syarat trigger/risiko belum lolos.`
      : `${ticker}: Status ${actionLabel} (${rating}) — fokus penuhi hambatan utama sebelum mengambil posisi.`;
  } else if (rating === 'B' || action === 'WATCHLIST_ACTIVE') {
    postureTone = 'wait';
    postureBadge = `Pantau Aktif · Rating ${rating}`;
    headline = leader
      ? `${ticker}: Kandidat Pantau Aktif selaras dengan akumulator 21D ${leader.brokerCode}; tunggu pemicu akhir.`
      : `${ticker}: Berstatus ${actionLabel} — menunggu konfirmasi trigger atau validasi R:R.`;
  }

  const nextTrigger = d?.nextReviewTrigger
    || d?.requiredConfirmation?.[0]
    || 'Tinjau ulang setelah pembaruan EOD & broker flow berikutnya.';

  const srcList = [];
  if (d?.data_as_of || sources?.eodDate) srcList.push(`EOD ${d?.data_as_of || sources?.eodDate}`);
  if (ob?.trade_date || sources?.orderbookDate) srcList.push(`OB ${ob?.trade_date || sources?.orderbookDate}`);
  if (tf && sources?.tickDate) srcList.push(`Tick ${sources.tickDate}`);
  if (fund?.fetched_at || sources?.fundamentalsDate) srcList.push(`Fund ${String(fund?.fetched_at || sources?.fundamentalsDate).slice(0, 10)}`);
  if (intelItem?.dataAsOf) srcList.push(`Intel ${intelItem.dataAsOf}`);

  return {
    postureBadge,
    postureTone: postureTone === 'wait' ? 'warn' : postureTone,
    headline,
    evidenceFor: evidenceFor.slice(0, 4),
    blockersAndRisks: blockersAndRisks.slice(0, 4),
    nextTrigger,
    provenance: srcList.length ? `Sumber: ${srcList.join(' · ')}` : `Sumber: EOD ${d?.data_as_of || '—'}`,
    intelHref: `intel-bandar.html?ticker=${encodeURIComponent(ticker)}`,
  };
}

function epTag(kind) {
  const map = {
    FAKTA: ['FAKTA', 'ep-tag ep-fact'],
    ESTIMASI: ['ESTIMASI', 'ep-tag ep-est'],
    OPINI: ['OPINI / SKENARIO', 'ep-tag ep-op'],
  };
  const [label, cls] = map[kind] || [kind, 'ep-tag'];
  return el('span', label, cls);
}

function badge(status) {
  const norm = String(status || 'UNAVAILABLE').toUpperCase();
  const map = {
    PASS: ['PASS', 'good', 'PASS'],
    PASSED: ['PASS', 'good', 'PASS'],
    WARN: ['WARN', 'wait', 'WARN'],
    PARTIAL: ['WARN', 'wait', 'WARN'],
    FAIL: ['FAIL', 'bad', 'FAIL'],
    FAILED: ['FAIL', 'bad', 'FAIL'],
    STALE: ['FAIL', 'bad', 'FAIL'],
    UNAVAILABLE: ['UNAVAILABLE', 'unavail', 'UNAVAILABLE'],
    INSUFFICIENT: ['UNAVAILABLE', 'unavail', 'UNAVAILABLE'],
    OK: ['PASS', 'good', 'PASS'],
  };
  const [text, tone, iconKey] = map[norm] || [norm, 'unavail', 'UNAVAILABLE'];
  const span = el('span', null, `badge ${tone}`);
  span.append(svgIcon(iconKey), document.createTextNode(text));
  return span;
}

function panel(title, options, ...children) {
  const opts = obj(options) && !('nodeType' in options) ? options : {};
  const bodyNodes = opts === options ? children : [options, ...children];
  const s = el('section', null, 'panel');
  const head = el('div', null, 'panel-head');
  head.append(el('h2', title));
  if (opts.tag) head.append(epTag(opts.tag));
  if (opts.hint) head.append(el('span', opts.hint, 'right'));
  const body = el('div', null, opts.tight ? 'panel-body tight' : 'panel-body');
  body.append(...bodyNodes);
  s.append(head, body);
  return s;
}

function fold(section, hint, open = false) {
  const disclosure = el('details', null, 'panel decision-fold');
  disclosure.open = open;
  const title = section.querySelector('h2')?.textContent || 'Detail';
  const summary = el('summary', null, 'panel-head');
  summary.append(el('strong', title));
  const tag = section.querySelector('.ep-tag');
  if (tag) summary.append(tag.cloneNode(true));
  if (hint) summary.append(el('span', hint, 'hint'));
  disclosure.append(summary, section.querySelector('.panel-body'));
  return disclosure;
}

function fields(entries, cls = 'metrics') {
  const dl = el('dl', null, cls);
  for (const [name, value] of entries) {
    const group = el('div');
    const dt = el('dt', name);
    const dd = el('dd');
    if (value && typeof value === 'object' && 'nodeType' in value) dd.append(value);
    else if (Array.isArray(value)) {
      if (!value.length) dd.append(el('span', '—', 'desk-muted'));
      else {
        const ul = el('ul', null, 'content-list');
        value.forEach((item) => ul.append(el('li', scalar(item))));
        dd.append(ul);
      }
    } else {
      dd.textContent = scalar(value);
    }
    group.append(dt, dd);
    dl.append(group);
  }
  return dl;
}

function semanticCard(title, toneCls, iconKey, bodyNode) {
  const box = el('div', null, `plan-meta-card ${toneCls}`);
  const head = el('div', null, 'semantic-head');
  head.append(svgIcon(iconKey), document.createTextNode(title));
  box.append(head, bodyNode);
  return box;
}

function bulletOrText(items, fallback = '—') {
  if (Array.isArray(items) && items.length) {
    const ul = el('ul');
    for (const item of items) ul.append(el('li', scalar(item)));
    return ul;
  }
  return el('p', present(items) ? scalar(items) : fallback);
}

// ---------- Section 2: Unified Flow Graph (Gerbang + Pohon Keputusan) ----------
function flowDecisionSection(d) {
  const { nodes, defaultIdx } = mergeFlowNodes(d.pipeline, d.tree);
  let selectedIdx = defaultIdx;

  const graph = el('div', null, 'flow-graph transit-rail');
  graph.setAttribute('role', 'group');
  graph.setAttribute('aria-label', 'Simpul alur keputusan berurutan');
  const inspector = el('div', null, 'flow-inspector transit-spur');

  const renderInspector = () => {
    const n = nodes[selectedIdx] || nodes[0];
    const head = el('div', null, 'flow-inspector-head');
    const title = el('h3', `${n.nodeId} · ${n.question}`, 'flow-inspector-title');
    const meta = el('div', null, 'cal-filter-group');
    meta.append(badge(n.status), el('span', `Jawaban: ${scalar(n.answer)}`, 'desk-muted'));
    if (n.nextNode) meta.append(el('span', `→ ${n.nextNode}`, 'desk-muted'));
    head.append(title, meta);

    const grid = el('div', null, 'flow-inspector-grid');
    const left = el('div');
    left.append(el('div', 'Bukti evaluasi', 'flow-inspector-label'));
    if (n.evidence.length) {
      const ul = el('ul', null, 'content-list');
      for (const ev of n.evidence) ul.append(el('li', scalar(ev)));
      left.append(ul);
    } else {
      left.append(el('p', 'Belum ada bukti tercatat pada simpul ini.', 'desk-muted'));
    }

    const right = el('div');
    right.append(el('div', n.blockedReason ? 'Aksi pembuka blokir' : 'Status simpul', 'flow-inspector-label'));
    const call = el('div', null, `flow-call ${n.blockedReason ? 'tone-warn' : 'tone-action'}`);
    const ch = el('div', null, 'semantic-head');
    ch.append(svgIcon(n.blockedReason ? 'WARN' : 'PASS'), document.createTextNode(n.blockedReason ? 'Terhenti di simpul ini' : 'Lolos / tidak terblokir'));
    call.append(ch, el('p', n.blockedReason || 'Syarat simpul ini terpenuhi atau menunggu gerbang di hulunya.'));
    right.append(call);

    grid.append(left, right);
    inspector.replaceChildren(head, grid);
  };

  const nodeBtns = nodes.map((n, i) => {
    const btn = el('button', null, 'flow-node transit-station');
    btn.type = 'button';
    btn.dataset.status = n.status;
    btn.setAttribute('aria-pressed', String(i === selectedIdx));

    const dot = el('span', n.blockedReason ? '!' : n.status === 'PASS' ? '✓' : '—', 'transit-dot');
    dot.setAttribute('aria-hidden', 'true');

    const top = el('div', null, 'flow-node-top');
    top.append(el('span', n.nodeId, 'flow-node-id'), badge(n.status));

    const ans = el('div', null, 'flow-node-ans');
    ans.append(document.createTextNode('Jawab: '), el('strong', scalar(n.answer)));

    const sub = el('div', null, `flow-node-sub ${n.blockedReason ? 'is-blocked' : ''}`);
    sub.append(svgIcon(n.blockedReason ? 'WARN' : n.status === 'PASS' ? 'PASS' : 'UNAVAILABLE'));
    sub.append(document.createTextNode(n.blockedReason ? 'Terblokir' : n.status === 'PASS' ? 'Lanjut ke hilir' : 'Menunggu hulu'));

    btn.append(dot, top, ans, sub);
    btn.addEventListener('click', () => {
      selectedIdx = i;
      syncSelection(false);
    });
    btn.addEventListener('keydown', (e) => {
      let target = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') target = (i + 1) % nodes.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') target = (i - 1 + nodes.length) % nodes.length;
      else if (e.key === 'Home') target = 0;
      else if (e.key === 'End') target = nodes.length - 1;
      if (target != null) {
        e.preventDefault();
        selectedIdx = target;
        syncSelection(true);
      }
    });
    return btn;
  });

  function syncSelection(focusBtn) {
    nodeBtns.forEach((b, idx) => {
      b.setAttribute('aria-pressed', String(idx === selectedIdx));
      if (idx === selectedIdx && focusBtn) b.focus();
    });
    renderInspector();
  }

  const makeConnector = (pass) => {
    const wrap = el('div', null, `flow-connector ${pass ? 'is-pass' : ''}`);
    wrap.setAttribute('aria-hidden', 'true');
    const h = svgEl('svg', { viewBox: '0 0 20 14', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', class: 'conn-h' }, [
      svgEl('path', { d: 'M1 7h15', 'stroke-dasharray': pass ? null : '3 2' }),
      svgEl('path', { d: 'M12 3l4 4-4 4' }),
    ]);
    const v = svgEl('svg', { viewBox: '0 0 14 18', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', class: 'conn-v' }, [
      svgEl('path', { d: 'M7 1v13', 'stroke-dasharray': pass ? null : '3 2' }),
      svgEl('path', { d: 'M3 10l4 4 4-4' }),
    ]);
    wrap.append(h, v);
    return wrap;
  };

  nodes.forEach((n, i) => {
    graph.append(nodeBtns[i], makeConnector(n.status === 'PASS'));
  });

  const rating = String(d.rating || '—').trim().toUpperCase();
  const verdictTone = rating === 'A' ? 'tone-action' : rating === 'B' ? 'tone-warn' : 'tone-danger';
  const verdict = el('div', null, `flow-verdict ${verdictTone}`);
  verdict.append(
    el('span', `Rating ${rating}`, 'flow-verdict-rating'),
    el('span', DECISION_LABELS[d.decision] ?? scalar(d.decision), 'flow-verdict-sub'),
  );
  graph.append(verdict);

  renderInspector();
  return panel('Alur & pohon keputusan', { tag: 'OPINI', hint: 'FLOW → FASE → TRIGGER → RISK · klik simpul untuk audit' }, graph, inspector);
}

// ---------- Section 1: Rencana Transaksi ----------
function planSection(d, isStale) {
  const rating = String(d.rating || '').trim().toUpperCase();
  if (!isStale && rating === 'A' && present(d.tradingPlan)) {
    const tp = d.tradingPlan;
    const ladderWrap = el('div', null, 'plan-ladder-wrap');
    const lHead = el('div', null, 'plan-ladder-head');
    const lTitle = el('div', null, 'semantic-head');
    lTitle.style.color = 'var(--flow-buy-ink)';
    lTitle.append(svgIcon('PASS'), document.createTextNode(`BUY SETUP · ${TRIGGER_LABELS[tp.entryType] ?? scalar(tp.entryType)}`));

    const lStats = el('div', null, 'plan-ladder-stats');
    const rShare = el('span');
    rShare.append(document.createTextNode('Risiko bersih/lbr: '), el('strong', fmtPrice(tp.riskPerShareNet)));
    const sLot = el('span');
    sLot.append(document.createTextNode('Contoh 1 jt risk: '), el('strong', fmtLot(tp.sampleLotPer1JtRisk)));
    lStats.append(rShare, sLot);
    lHead.append(lTitle, lStats);
    ladderWrap.append(lHead);

    const pts = buildLadderPoints(tp);
    if (pts) {
      const svg = svgEl('svg', {
        viewBox: '0 0 720 88',
        class: 'plan-ladder-svg',
        role: 'img',
        'aria-label': `Tangga harga Stop Loss ${fmtPrice(tp.stopLoss?.price)}, Entry ${fmtPrice(tp.entryZone?.low)} sampai ${fmtPrice(tp.entryZone?.high)}, TP1 ${fmtPrice(tp.tp1?.price)}, TP2 ${fmtPrice(tp.tp2?.price)}`,
      });
      svg.append(
        svgEl('line', { x1: 32, y1: 44, x2: 688, y2: 44, stroke: 'var(--color-border)', 'stroke-width': 3, 'stroke-linecap': 'round' }),
        svgEl('rect', { x: pts.xSL, y: 39, width: Math.max(4, pts.xEL - pts.xSL), height: 10, rx: 2, fill: 'var(--flow-sell)', opacity: '0.32' }),
        svgEl('rect', { x: pts.xEL, y: 37, width: Math.max(8, pts.xEH - pts.xEL), height: 14, rx: 2, fill: 'var(--color-accent)' }),
        svgEl('rect', { x: pts.xEH, y: 39, width: Math.max(4, pts.xTP2 - pts.xEH), height: 10, rx: 2, fill: 'var(--flow-buy)', opacity: '0.26' }),
      );
      const markers = [
        { x: pts.xSL, y: 20, col: 'var(--flow-sell-ink)', dot: 'var(--flow-sell)', label: `SL ${fmtPrice(tp.stopLoss?.price)} (${fmtPct(tp.stopLoss?.percentage)})` },
        { x: (pts.xEL + pts.xEH) / 2, y: 74, col: 'var(--color-foreground)', dot: 'var(--color-accent)', label: `ENTRY ${fmtPrice(tp.entryZone?.low)}–${intFmt.format(Math.round(tp.entryZone?.high ?? 0))}` },
        { x: pts.xTP1, y: 20, col: 'var(--flow-buy-ink)', dot: 'var(--flow-buy)', label: `TP1 ${fmtPrice(tp.tp1?.price)} (${fmtRR(tp.riskRewardTP1)})` },
        { x: pts.xTP2, y: 74, col: 'var(--flow-buy-ink)', dot: 'var(--flow-buy)', label: `TP2 ${fmtPrice(tp.tp2?.price)} (${fmtRR(tp.riskRewardTP2)})` },
      ];
      for (const m of markers) {
        const anchor = m.x < 145 ? 'start' : m.x > 575 ? 'end' : 'middle';
        const txt = svgEl('text', { x: m.x, y: m.y, 'text-anchor': anchor, 'font-size': 12, fill: m.col, 'font-weight': 600 });
        txt.textContent = m.label;
        svg.append(svgEl('circle', { cx: m.x, cy: 44, r: 5, fill: m.dot }), txt);
      }
      ladderWrap.append(svg);
    }

    const grid = el('div', null, 'plan-grid');
    const addCell = (lbl, val, sub) => {
      const box = el('div', null, 'plan-cell');
      box.append(el('div', lbl, 'lbl'), el('div', val, 'val'), el('div', sub || '', 'sub'));
      grid.append(box);
    };
    addCell('Zona Entry', `${fmtPrice(tp.entryZone?.low)} – ${fmtPrice(tp.entryZone?.high)}`, TRIGGER_LABELS[tp.entryType] ?? tp.entryType);
    addCell('Stop Loss', fmtPrice(tp.stopLoss?.price), `${fmtPct(tp.stopLoss?.percentage)} · ${tp.stopLoss?.rationale || ''}`);
    addCell('Target 1 (TP1)', fmtPrice(tp.tp1?.price), `${fmtPct(tp.tp1?.percentage)} · R:R ${fmtRR(tp.riskRewardTP1)}`);
    addCell('Target 2 (TP2)', fmtPrice(tp.tp2?.price), `${fmtPct(tp.tp2?.percentage)} · R:R ${fmtRR(tp.riskRewardTP2)}`);
    addCell('Risiko bersih / lbr', fmtPrice(tp.riskPerShareNet), 'Dipotong fee 0,15% / 0,25%');
    addCell('Contoh sizing (Rp 1 jt)', fmtLot(tp.sampleLotPer1JtRisk), 'Bukan default personal; cek likuiditas');

    const notesGrid = el('div', null, 'plan-notes-grid is-3col');
    const actionBody = el('div');
    const p1 = el('p');
    p1.append(el('b', 'Periode tahan: '), document.createTextNode(scalar(tp.holdingPeriod)));
    const p2 = el('p');
    p2.style.marginTop = '4px';
    p2.append(el('b', 'Sizing: '), document.createTextNode(scalar(tp.positionSizingFormula)));
    const p3 = el('p');
    p3.style.marginTop = '4px';
    p3.append(el('b', 'Rasional: '), document.createTextNode(scalar(tp.entryZone?.rationale)));
    actionBody.append(p1, p2, p3);

    notesGrid.append(
      semanticCard('Aksi, Tahan & Sizing', 'tone-action', 'ACTION', actionBody),
      semanticCard('Kondisi Pembatalan', 'tone-danger', 'WARN', bulletOrText(tp.invalidationConditions)),
      semanticCard('Catatan & Peringatan', 'tone-note', 'NOTE', bulletOrText(tp.warnings)),
    );

    return panel('Rencana transaksi (Rating A)', { tag: 'OPINI', hint: 'R:R diuji pada batas atas entryZone' }, ladderWrap, grid, notesGrid);
  }

  // Non-A / Stale Action-First Verdict + Grouped Checklist
  const verdictRow = el('div', null, 'plan-verdict-row');
  const blockerTitle = isStale ? 'No trade yet — Snapshot kedaluwarsa' : `No trade yet (Rating ${rating || '—'})`;
  verdictRow.append(
    semanticCard(blockerTitle, 'tone-warn', 'WARN', el('p', d.whyNotBuyNow || 'Setup belum memenuhi seluruh gerbang keputusan.')),
    semanticCard('Pemicu Tinjauan Berikutnya', 'tone-action', 'ACTION', el('p', d.nextReviewTrigger || 'Tinjau setelah sesi EOD berikutnya.')),
  );

  const grouped = groupRequiredConfirmations(d.requiredConfirmation);
  const reqSection = el('div', null, 'req-section');
  const totalReq = grouped.reduce((acc, g) => acc + g.items.length, 0);
  const reqHead = el('div', null, 'req-section-head');
  reqHead.append(el('span', 'Checklist Syarat Konfirmasi'), el('span', `${totalReq} syarat menunggu`));
  reqSection.append(reqHead);

  if (grouped.length) {
    const reqGrid = el('div', null, 'req-grid');
    for (const g of grouped) {
      const col = el('div', null, 'req-group');
      col.append(el('h3', g.title, 'req-group-title'));
      const ul = el('ul', null, 'req-list');
      for (const item of g.items) {
        const li = el('li', null, 'req-item');
        li.append(svgIcon('CHECK_PENDING'), el('span', item));
        ul.append(li);
      }
      col.append(ul);
      reqGrid.append(col);
    }
    reqSection.append(reqGrid);
  } else {
    reqSection.append(el('p', 'Tidak ada syarat tambahan tercatat.', 'desk-muted'));
  }

  const notesGrid = el('div', null, 'plan-notes-grid');
  notesGrid.append(
    semanticCard('Kondisi Pembatalan', 'tone-danger', 'FAIL', bulletOrText(d.invalidationConditions)),
    semanticCard('Catatan & Peringatan', 'tone-note', 'NOTE', bulletOrText(d.warnings)),
  );

  return panel('Rencana transaksi', { tag: 'OPINI', hint: 'Non-A / Stale tidak membuka setup buy' }, verdictRow, reqSection, notesGrid);
}

// ---------- Section 3: Bukti, Penyangkal & Risiko (3-Column Summary + Expandable Detail) ----------
function evidenceRiskSection(d) {
  const phaseLabel = PHASE_LABELS[d.phase] ?? scalar(d.phase);
  const flowLabel = FLOW_LABELS[d.flow] ?? scalar(d.flow);
  const trigLabel = TRIGGER_LABELS[d.trigger?.type] ?? d.trigger?.type ?? 'Belum ada pemicu';
  const risk = d.risk || {};

  const grid = el('div', null, 'evidence-grid');

  // Card 1: Struktur & Penyangkal
  const c1 = el('article', null, 'evidence-card');
  const h1 = el('div', null, 'evidence-card-head');
  const phaseTone = d.phase === 'accumulation' || d.phase === 'markup' ? 'good' : d.phase === 'distribution' || d.phase === 'markdown' ? 'bad' : 'unavail';
  const phasePill = el('span', phaseLabel, `badge ${phaseTone}`);
  h1.append(el('h3', 'Struktur & Penyangkal'), phasePill);
  c1.append(h1);

  const st = d.opinion?.structure;
  if (st?.rangeLow != null && st?.rangeHigh != null && d.fact?.lastClose != null) {
    const span = Math.max(1, st.rangeHigh - st.rangeLow);
    const pct = Math.max(0, Math.min(100, ((d.fact.lastClose - st.rangeLow) / span) * 100));
    const meter = el('div', null, 'range-meter');
    const lbls = el('div', null, 'range-labels');
    lbls.append(
      el('span', `Low ${fmtPrice(st.rangeLow)}`),
      el('strong', `Close ${fmtPrice(d.fact.lastClose)}`),
      el('span', `High ${fmtPrice(st.rangeHigh)}`),
    );
    const track = el('div', null, 'range-track');
    const pin = el('div', null, 'range-pin');
    pin.style.left = `${pct.toFixed(1)}%`;
    track.append(pin);
    meter.append(lbls, track);
    c1.append(meter);
  } else {
    c1.append(el('p', 'Rentang struktur harga belum tersedia.', 'desk-muted'));
  }

  const proList = Array.isArray(d.opinion?.phaseEvidence) ? d.opinion.phaseEvidence : [];
  const conList = Array.isArray(d.opinion?.phaseCounterEvidence) ? d.opinion.phaseCounterEvidence : [];
  const proCon = el('div', null, 'pro-con-grid');
  const proCol = el('div', null, 'pro-con-col');
  const proHead = el('div', null, 'semantic-head');
  proHead.style.color = 'var(--flow-buy-ink)';
  proHead.append(svgIcon('PASS'), document.createTextNode(`Mendukung (${proList.length})`));
  proCol.append(proHead, el('p', proList[0] || 'Belum ada bukti mendukung.'));

  const conCol = el('div', null, 'pro-con-col');
  const conHead = el('div', null, 'semantic-head');
  conHead.style.color = 'var(--warn-ink)';
  conHead.append(svgIcon('WARN'), document.createTextNode(`Penyangkal (${conList.length})`));
  conCol.append(conHead, el('p', conList[0] || 'Tidak ada penyangkal tercatat.'));
  proCon.append(proCol, conCol);
  c1.append(proCon);

  const det1 = el('details', null, 'evidence-details');
  det1.append(el('summary', 'Audit lengkap bukti & struktur'));
  const det1Body = el('div', null, 'evidence-details-body');
  det1Body.append(fields([
    ['Bukti fase (OPINI)', proList],
    ['Bukti penyangkal (OPINI)', conList],
    ['Status rentang struktur', st?.rangeValid ? 'Valid' : 'Belum terkonfirmasi'],
  ], 'metrics'));
  det1.append(det1Body);
  c1.append(det1);

  // Card 2: Pemicu Harga & Volume
  const c2 = el('article', null, 'evidence-card');
  const h2 = el('div', null, 'evidence-card-head');
  const trigBadge = d.trigger
    ? badge(d.trigger.confirmed ? 'PASS' : d.trigger.volumeConfirmed === false ? 'FAIL' : 'WARN')
    : badge('UNAVAILABLE');
  h2.append(el('h3', 'Pemicu Harga & Volume'), trigBadge);
  c2.append(h2);

  const vr = d.trigger?.volumeRatio;
  const vt = d.trigger?.volumeThreshold;
  const volLine = el('div', null, 'range-meter');
  const volLbl = el('div', null, 'range-labels');
  volLbl.append(
    el('span', 'Rasio volume'),
    el('strong', vr != null ? `${numFmt.format(vr)}× (min ${numFmt.format(vt ?? 1)}×)` : 'Belum tersedia'),
  );
  const ratioTrack = el('div', null, 'ratio-track');
  const ratioFill = el('div', null, `ratio-fill ${vr == null ? 'is-empty' : vr >= (vt ?? 1) ? '' : 'is-fail'}`);
  const fillPct = vr != null && vt ? Math.max(6, Math.min(100, (vr / (vt * 1.5)) * 100)) : 0;
  ratioFill.style.width = `${fillPct.toFixed(1)}%`;
  ratioTrack.append(ratioFill);
  volLine.append(volLbl, ratioTrack);
  c2.append(volLine);

  const trigSummary = el('div', null, 'risk-kv');
  const tCell1 = el('div');
  tCell1.append(el('dt', 'Pola pemicu'), el('dd', trigLabel));
  const tCell2 = el('div');
  tCell2.append(el('dt', 'Flow ringkas'), el('dd', flowLabel));
  trigSummary.append(tCell1, tCell2);
  c2.append(trigSummary);

  const det2 = el('details', null, 'evidence-details');
  det2.append(el('summary', 'Detail level acuan & bukti pemicu'));
  const det2Body = el('div', null, 'evidence-details-body');
  det2Body.append(fields([
    ['Acuan / Support', d.trigger ? `${fmtPrice(d.trigger.reference)} / ${fmtPrice(d.trigger.support)}` : '—'],
    ['Bukti pemicu', d.trigger?.evidence || 'Belum ada candle/pola pemicu valid.'],
  ], 'metrics'));
  det2.append(det2Body);
  c2.append(det2);

  // Card 3: Risiko & Likuiditas
  const c3 = el('article', null, 'evidence-card');
  const h3 = el('div', null, 'evidence-card-head');
  const rrValid = Number.isFinite(risk.rrNet);
  const rrPill = el('span', rrValid ? `R:R ${fmtRR(risk.rrNet)}` : 'R:R —', `badge ${rrValid ? (risk.rrNet >= 1.5 ? 'good' : 'bad') : 'unavail'}`);
  h3.append(el('h3', 'Risiko & Likuiditas'), rrPill);
  c3.append(h3);

  const liqVal = risk.medianTradeValue20;
  const liqOk = typeof liqVal === 'number' && liqVal >= 5e9;
  const rkv = el('dl', null, 'risk-kv');
  const makeKv = (label, valueNode) => {
    const cell = el('div');
    const dd = el('dd');
    if (typeof valueNode === 'string') dd.textContent = valueNode;
    else dd.append(valueNode);
    cell.append(el('dt', label), dd);
    return cell;
  };
  const liqNode = el('span', null, liqVal == null ? 'desk-muted' : liqOk ? 'good' : 'bad');
  liqNode.style.display = 'inline-flex';
  liqNode.style.alignItems = 'center';
  liqNode.style.gap = '4px';
  liqNode.append(svgIcon(liqVal == null ? 'UNAVAILABLE' : liqOk ? 'PASS' : 'FAIL'), document.createTextNode(liqVal == null ? '—' : fmtIDR(liqVal).replace('+', '')));

  rkv.append(
    makeKv('Likuiditas 20s (≥5 M)', liqNode),
    makeKv('ATR 14 (Est.)', fmtPrice(risk.atr14)),
    makeKv('Stop struktural', fmtPrice(risk.stopLoss)),
    makeKv('Entry / Support', `${fmtPrice(risk.entry)} / ${fmtPrice(risk.support)}`),
  );
  c3.append(rkv);

  const det3 = el('details', null, 'evidence-details');
  det3.append(el('summary', 'Target teramati & asumsi biaya'));
  const det3Body = el('div', null, 'evidence-details-body');
  det3Body.append(fields([
    ['Target teramati', Array.isArray(risk.targets) && risk.targets.length ? risk.targets.map((t) => `${fmtPrice(t.price)} (${t.date}, R:R ${numFmt.format(t.rrNet)})`) : 'Belum tersedia'],
    ['Fee beli / jual', risk.buyFee != null ? `${numFmt.format(risk.buyFee * 100)}% / ${numFmt.format(risk.sellFee * 100)}%` : '—'],
  ], 'metrics'));
  det3.append(det3Body);
  c3.append(det3);

  grid.append(c1, c2, c3);
  return panel('Bukti, penyangkal & risiko', { tag: 'ESTIMASI', hint: 'Ringkasan 3 zona · buka detail untuk audit' }, grid);
}

// ---------- Section 4: Kalender Flow Broker (Visual Chart + Audit Table Toggle) ----------
function brokerLegendNode() {
  const wrap = el('span', null, 'brk-legend');
  wrap.setAttribute('aria-label', 'Legenda warna kategori broker BEI');
  for (const [cls, text] of [
    ['is-local', 'Lokal (Ungu)'],
    ['is-bumn', 'BUMN (Hijau)'],
    ['is-foreign', 'Asing (Merah)'],
  ]) {
    const item = el('span', null, `brk-legend-item ${cls}`);
    const dot = el('i', null, 'brk-dot');
    dot.setAttribute('aria-hidden', 'true');
    item.append(dot, document.createTextNode(text));
    wrap.append(item);
  }
  return wrap;
}

function brokerCalendarSection(cal) {
  const rawDates = Array.isArray(cal?.dates) ? [...cal.dates].sort() : [];
  const rawBrokers = Array.isArray(cal?.brokers) ? [...cal.brokers].sort() : [];
  const domInfo = buildDominanceSpans(cal);
  if (!rawDates.length || (!rawBrokers.length && !domInfo.hasData)) {
    const emptyBox = semanticCard(
      'Data flow broker harian belum tersedia',
      'tone-note',
      'NOTE',
      el('p', `Tidak ada record broker maupun dominasi arus harian pada ${rawDates.length} sesi kalender untuk emiten ini (UNAVAILABLE — bukan transaksi nol).`),
    );
    return panel('Kalender flow broker', { tag: 'FAKTA', hint: `${rawDates.length} sesi × ${rawBrokers.length} broker` }, emptyBox);
  }

  let selectedBroker = rawBrokers.length > 1 ? 'ALL' : (rawBrokers[0] || 'MARKET_FOREIGN');
  let unit = 'rp';
  let activeIdx = rawDates.length - 1;
  let auditOpen = false;

  const controls = el('div', null, 'cal-controls');
  const brokerGroup = el('div', null, 'cal-filter-group');
  brokerGroup.setAttribute('role', 'group');
  brokerGroup.setAttribute('aria-label', 'Filter broker pada grafik flow');

  const rightControls = el('div', null, 'cal-filter-group');
  const unitSeg = el('div', null, 'cal-seg');
  unitSeg.setAttribute('role', 'group');
  unitSeg.setAttribute('aria-label', 'Satuan nilai grafik');

  const auditBtn = el('button', 'Lihat Tabel Audit', 'btn-ghost');
  auditBtn.type = 'button';
  auditBtn.setAttribute('aria-expanded', 'false');
  rightControls.append(unitSeg, auditBtn);
  controls.append(brokerGroup, rightControls);

  const legend = el('div', null, 'cal-legend');
  const makeLegend = (swatchCls, label, iconKind) => {
    const item = el('span', null, 'cal-legend-item');
    if (iconKind) item.append(svgIcon(iconKind));
    else item.append(el('span', null, `cal-swatch ${swatchCls}`));
    item.append(document.createTextNode(label));
    return item;
  };
  legend.append(
    makeLegend('buy', 'Net Beli (BUY)'),
    makeLegend('sell', 'Net Jual (SELL)'),
    makeLegend('line', 'Kumulatif periode'),
    makeLegend('miss', 'Tidak ada record (UNAVAILABLE — bukan 0)', 'MISSING'),
    makeLegend('dom-f', 'Dominasi FOREIGN (Asing net ≥+5% turnover)'),
    makeLegend('dom-d', 'Dominasi DOMESTIC (Domestik net ≥+5% turnover)'),
    makeLegend('dom-n', 'Dominasi NETRAL (<5% turnover)'),
    brokerLegendNode(),
  );

  const domSummaryBar = el('div', null, 'dom-summary-bar');
  const domPills = el('div', null, 'dom-summary-pills');
  domPills.append(el('strong', `Dominasi ${rawDates.length}S:`));
  const addDomCount = (cls, label, n) => {
    const pill = el('span', `${label} ${n}s`, `dom-pill ${cls}`);
    domPills.append(pill);
  };
  addDomCount('foreign', 'FOREIGN', domInfo.summary.FOREIGN);
  addDomCount('domestic', 'DOMESTIC', domInfo.summary.DOMESTIC);
  addDomCount('netral', 'NETRAL', domInfo.summary.NETRAL);
  if (domInfo.summary.UNAVAILABLE > 0) {
    addDomCount('unavailable', 'UNAVAILABLE', domInfo.summary.UNAVAILABLE);
  }
  const domNote = el('span', rawBrokers.length ? 'Ambang dominasi ±5% nilai transaksi harian' : 'Mode arus pasar Asing vs Domestik (broker detail tidak tersedia)', 'desk-muted');
  domSummaryBar.append(domPills, domNote);

  const chartWrap = el('div', null, 'cal-chart-wrap');
  const inspector = el('div', null, 'cal-inspector');
  inspector.setAttribute('role', 'status');
  const auditWrap = el('div', null, 'cal-audit-wrap');
  auditWrap.hidden = true;

  const formatMetric = (val) => (selectedBroker !== 'MARKET_FOREIGN' && unit === 'lot' ? fmtLot(val) : fmtIDR(val));

  const buildMarketForeignSeries = () => {
    let running = 0;
    let started = false;
    const points = domInfo.points.map((dp) => {
      if (dp.missing || dp.foreignNet == null) {
        return { date: dp.date, missing: true, value: null, cumulative: null, parts: [] };
      }
      running += dp.foreignNet;
      started = true;
      return { date: dp.date, missing: false, value: dp.foreignNet, cumulative: started ? running : null, parts: [] };
    });
    return { points, matrix: new Map() };
  };

  const domBadgeClass = (regime) => (
    regime === 'FOREIGN' ? 'foreign' : regime === 'DOMESTIC' ? 'domestic' : regime === 'NETRAL' ? 'netral' : 'unavailable'
  );

  const updateInspector = (seriesPoints, idx) => {
    const p = seriesPoints[idx] || seriesPoints[seriesPoints.length - 1];
    const domPt = domInfo.points[idx] || domInfo.points[domInfo.points.length - 1];
    if (!p && !domPt) return;
    const left = el('div');
    const dateLbl = p?.date || domPt?.date || '—';
    left.append(el('strong', dateLbl));

    if (domPt) {
      left.append(document.createTextNode(' '));
      const dBadge = el('span', domPt.regime, `dom-pill ${domBadgeClass(domPt.regime)}`);
      left.append(dBadge);
      if (!domPt.missing && domPt.foreignNet != null) {
        const pctTxt = domPt.netSharePct == null ? '' : ` (${domPt.netSharePct > 0 ? '+' : ''}${domPt.netSharePct.toFixed(1)}% turnover)`;
        left.append(
          document.createTextNode(' · Asing: '),
          el('strong', fmtIDR(domPt.foreignNet), domPt.foreignNet >= 0 ? 'positive' : 'negative'),
          document.createTextNode(' · Domestik: '),
          el('strong', fmtIDR(domPt.domesticNet), domPt.domesticNet >= 0 ? 'positive' : 'negative'),
          el('span', pctTxt, 'desk-muted'),
        );
      } else if (domPt.missing) {
        left.append(el('span', ` · Dominasi UNAVAILABLE (${domPt.reason || 'data belum tersedia'})`, 'desk-muted'));
      }
    }

    if (p && !p.missing) {
      const netText = p.value === 0 ? 'FLAT (0)' : formatMetric(p.value);
      const valSpan = el('strong', netText, p.value > 0 ? 'positive' : p.value < 0 ? 'negative' : 'desk-muted');
      const flowLabel = selectedBroker === 'MARKET_FOREIGN' ? ' · Asing Hari Ini: ' : ' · Neto Broker: ';
      left.append(document.createTextNode(flowLabel), valSpan);
      if (p.cumulative != null) {
        left.append(document.createTextNode(' · Kumulatif: '), el('strong', formatMetric(p.cumulative)));
      }
    } else if (selectedBroker !== 'MARKET_FOREIGN') {
      left.append(el('span', ' · Broker: UNAVAILABLE', 'desk-muted'));
    }

    const detailWrap = el('div', null, 'cal-filter-group');
    if (p && Array.isArray(p.parts) && p.parts.length) {
      p.parts.forEach((pt, j) => {
        if (j > 0) detailWrap.append(el('span', '|', 'desk-muted'));
        const bm = getBrokerMeta(pt.brokerCode);
        const pill = el('span', null, `brk-pill ${bm.colorClass}`);
        pill.title = bm.tooltip;
        const dot = el('i', null, 'brk-dot');
        dot.setAttribute('aria-hidden', 'true');
        pill.append(dot, document.createTextNode(bm.code));
        const statTxt = pt.missing
          ? ': UNAVAILABLE'
          : `: Beli ${fmtIDR(pt.row.buyValue)} (${fmtLot(pt.row.buyVolume)}) · Jual ${fmtIDR(pt.row.sellValue)} (${fmtLot(pt.row.sellVolume)}) · Avg ${fmtPrice(pt.row.buyAvgPrice)} / ${fmtPrice(pt.row.sellAvgPrice)}`;
        detailWrap.append(pill, el('span', statTxt, 'desk-muted'));
      });
    }
    inspector.replaceChildren(left, ...(detailWrap.childNodes.length ? [detailWrap] : []));
  };

  const renderChart = () => {
    const { points, matrix } = selectedBroker === 'MARKET_FOREIGN'
      ? buildMarketForeignSeries()
      : buildCalendarSeries(cal, selectedBroker, unit);

    // Sync broker chips with 3-way color & hover tooltip + Asing Net market option
    const opts = [];
    if (rawBrokers.length > 1) opts.push('ALL');
    opts.push(...rawBrokers);
    if (domInfo.hasData) opts.push('MARKET_FOREIGN');

    brokerGroup.replaceChildren(...opts.map((b) => {
      if (b === 'ALL') {
        const btn = el('button', `Semua (${rawBrokers.join('+')})`, 'quick-chip');
        btn.type = 'button';
        btn.title = 'Gabungkan net flow semua broker terpantau';
        btn.setAttribute('aria-pressed', String(selectedBroker === 'ALL'));
        btn.addEventListener('click', () => {
          selectedBroker = 'ALL';
          renderChart();
        });
        return btn;
      }
      if (b === 'MARKET_FOREIGN') {
        const btn = el('button', 'Asing Net (Pasar)', 'quick-chip');
        btn.type = 'button';
        btn.title = 'Tampilkan net flow harian investor Asing (Rp) di atas pita dominasi';
        btn.setAttribute('aria-pressed', String(selectedBroker === 'MARKET_FOREIGN'));
        btn.addEventListener('click', () => {
          selectedBroker = 'MARKET_FOREIGN';
          renderChart();
        });
        return btn;
      }
      const bm = getBrokerMeta(b);
      const btn = el('button', null, `quick-chip ${bm.colorClass}`);
      btn.type = 'button';
      btn.title = bm.tooltip;
      btn.setAttribute('aria-label', bm.tooltip);
      btn.setAttribute('aria-pressed', String(selectedBroker === b));
      const dot = el('i', null, 'brk-dot');
      dot.setAttribute('aria-hidden', 'true');
      btn.append(dot, document.createTextNode(bm.code));
      btn.addEventListener('click', () => {
        selectedBroker = b;
        renderChart();
      });
      return btn;
    }));

    // Sync unit buttons (Rp only in MARKET_FOREIGN mode)
    const unitDisabled = selectedBroker === 'MARKET_FOREIGN';
    unitSeg.replaceChildren(...[['rp', 'Rp'], ['lot', 'Lot']].map(([k, lbl]) => {
      const btn = el('button', lbl);
      btn.type = 'button';
      btn.disabled = unitDisabled && k === 'lot';
      btn.title = unitDisabled && k === 'lot' ? 'Arus Asing vs Domestik tersedia dalam Rupiah' : '';
      btn.setAttribute('aria-pressed', String((unitDisabled ? 'rp' : unit) === k));
      btn.addEventListener('click', () => {
        if (unitDisabled && k === 'lot') return;
        unit = k;
        renderChart();
      });
      return btn;
    }));

    // Build SVG diverging bar + cumulative polyline + bottom Market Dominance Ribbon
    const W = 740;
    const hasDomTrack = domInfo.points.length === points.length;
    const H = hasDomTrack ? 256 : 224;
    const padL = 18;
    const padR = 18;
    const padT = 18;
    const domTrackH = hasDomTrack ? 22 : 0;
    const domGap = hasDomTrack ? 10 : 0;
    const padB = 34 + domTrackH + domGap;
    const plotH = H - padT - padB;
    const midY = padT + plotH / 2;
    const halfH = plotH / 2 - 6;
    const domY = padT + plotH + domGap;
    const slotW = (W - padL - padR) / points.length;
    const barW = Math.max(10, Math.min(24, slotW - 8));

    const barMax = Math.max(1, ...points.filter((p) => !p.missing).map((p) => Math.abs(p.value)));
    const cumMax = Math.max(1, ...points.filter((p) => p.cumulative != null).map((p) => Math.abs(p.cumulative)));
    const yBar = (v) => midY - (v / barMax) * halfH;
    const yCum = (v) => midY - (v / cumMax) * halfH;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'cal-chart-svg',
      role: 'img',
      'aria-label': `Grafik net flow ${selectedBroker === 'ALL' ? 'agregat' : selectedBroker === 'MARKET_FOREIGN' ? 'Asing pasar' : selectedBroker} beserta pita dominasi FOREIGN, DOMESTIC, NETRAL untuk ${points.length} sesi`,
    });

    svg.append(svgEl('line', { x1: padL, y1: midY, x2: W - padR, y2: midY, stroke: 'var(--color-border)', 'stroke-width': 1 }));

    const domPalette = {
      FOREIGN: { fill: 'var(--dom-foreign-bg)', stroke: 'var(--dom-foreign)', ink: 'var(--dom-foreign-ink)' },
      DOMESTIC: { fill: 'var(--dom-domestic-bg)', stroke: 'var(--dom-domestic)', ink: 'var(--dom-domestic-ink)' },
      NETRAL: { fill: 'var(--dom-netral-bg)', stroke: 'var(--dom-netral)', ink: 'var(--dom-netral-ink)' },
      UNAVAILABLE: { fill: 'transparent', stroke: 'var(--color-border)', ink: 'var(--color-muted-foreground)' },
    };

    if (hasDomTrack) {
      svg.append(svgEl('line', {
        x1: padL,
        y1: domY - Math.round(domGap / 2),
        x2: W - padR,
        y2: domY - Math.round(domGap / 2),
        stroke: 'var(--color-border)',
        'stroke-width': 1,
        opacity: '0.45',
      }));
      domInfo.spans.forEach((sp) => {
        const sx = padL + sp.startIdx * slotW + 1;
        const sw = Math.max(4, sp.count * slotW - 2);
        const pal = domPalette[sp.regime] || domPalette.UNAVAILABLE;
        const rect = svgEl('rect', {
          x: sx.toFixed(1),
          y: domY,
          width: sw.toFixed(1),
          height: domTrackH,
          rx: 4,
          fill: pal.fill,
          stroke: pal.stroke,
          'stroke-width': 1,
          'stroke-dasharray': sp.regime === 'UNAVAILABLE' ? '3 2' : null,
        });
        svg.append(rect);
        let txtLabel = '';
        if (sp.regime === 'UNAVAILABLE') {
          txtLabel = sw >= 20 ? '—' : '';
        } else if (sw >= 56) {
          txtLabel = sp.regime;
        } else if (sw >= 28) {
          txtLabel = sp.regime === 'FOREIGN' ? 'FOR' : sp.regime === 'DOMESTIC' ? 'DOM' : 'NET';
        } else if (sw >= 14) {
          txtLabel = sp.regime[0];
        }
        if (txtLabel) {
          const tEl = svgEl('text', {
            x: (sx + sw / 2).toFixed(1),
            y: domY + domTrackH / 2 + 3.5,
            'text-anchor': 'middle',
            'font-size': 10,
            fill: pal.ink,
            class: 'cal-dom-label',
          });
          tEl.textContent = txtLabel;
          svg.append(tEl);
        }
      });
    }

    const cumCoords = [];
    const hitGroups = [];

    points.forEach((p, idx) => {
      const cx = padL + idx * slotW + slotW / 2;
      const x = cx - barW / 2;
      const isSelected = idx === activeIdx;
      const domPt = domInfo.points[idx];
      const domSummaryTxt = domPt ? ` · Dominasi ${domPt.regime}${domPt.netSharePct != null ? ` (${domPt.netSharePct > 0 ? '+' : ''}${domPt.netSharePct.toFixed(1)}%)` : ''}` : '';

      const g = svgEl('g', {
        class: 'cal-bar-hit',
        tabindex: '0',
        role: 'button',
        'aria-label': (p.missing ? `${p.date} UNAVAILABLE` : `${p.date} Neto ${formatMetric(p.value)}`) + domSummaryTxt,
      });

      const hl = svgEl('rect', {
        x: Math.min(x - 2, padL + idx * slotW),
        y: padT,
        width: Math.max(barW + 4, slotW),
        height: plotH + domGap + domTrackH,
        rx: 3,
        fill: 'var(--color-foreground)',
        opacity: isSelected ? '0.09' : '0',
      });
      g.append(hl);

      if (p.missing) {
        g.append(
          svgEl('circle', { cx, cy: midY, r: 5, fill: 'none', stroke: 'var(--color-muted-foreground)', 'stroke-width': 1.4, 'stroke-dasharray': '2 2' }),
          svgEl('line', { x1: cx - 3.5, y1: midY - 3.5, x2: cx + 3.5, y2: midY + 3.5, stroke: 'var(--color-muted-foreground)', 'stroke-width': 1.4 }),
        );
      } else {
        const yv = yBar(p.value);
        const top = Math.min(midY, yv);
        const h = p.value === 0 ? 2 : Math.max(3, Math.abs(yv - midY));
        const fill = p.value > 0 ? 'var(--flow-buy)' : p.value < 0 ? 'var(--flow-sell)' : 'var(--flow-flat)';
        g.append(svgEl('rect', {
          x,
          y: p.value === 0 ? midY - 1 : top,
          width: barW,
          height: h,
          rx: 2,
          fill,
          opacity: isSelected ? '1' : '0.82',
        }));
      }

      if (idx === 0 || idx === Math.floor(points.length / 2) || idx === points.length - 1) {
        const txt = svgEl('text', {
          x: cx,
          y: H - 8,
          'text-anchor': idx === 0 ? 'start' : idx === points.length - 1 ? 'end' : 'middle',
          'font-size': 12,
          fill: 'var(--color-muted-foreground)',
        });
        txt.textContent = p.date.slice(5);
        g.append(txt);
      }

      if (p.cumulative != null) {
        cumCoords.push(`${cx.toFixed(1)},${yCum(p.cumulative).toFixed(1)}`);
      }

      const activate = () => {
        activeIdx = idx;
        hitGroups.forEach((entry, j) => entry.hl.setAttribute('opacity', j === activeIdx ? '0.09' : '0'));
        updateInspector(points, idx);
      };
      g.addEventListener('click', activate);
      g.addEventListener('focus', activate);
      g.addEventListener('pointerenter', activate);
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          const next = (idx + 1) % hitGroups.length;
          hitGroups[next].g.focus();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          const prev = (idx - 1 + hitGroups.length) % hitGroups.length;
          hitGroups[prev].g.focus();
        } else if (e.key === 'Escape') {
          updateInspector(points, points.length - 1);
        }
      });

      hitGroups.push({ g, hl });
      svg.append(g);
    });

    if (cumCoords.length >= 2) {
      svg.append(svgEl('polyline', {
        fill: 'none',
        stroke: 'var(--warn)',
        'stroke-width': 2,
        'stroke-dasharray': '4 3',
        points: cumCoords.join(' '),
      }));
    }

    chartWrap.replaceChildren(svg);
    updateInspector(points, activeIdx);

    if (auditOpen) renderAuditTable(matrix);
  };

  const renderAuditTable = (matrix) => {
    const scroll = el('div', null, 'calendar-scroll');
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', 'Tabel audit kalender flow broker harian');

    const table = el('table', null, 'calendar');
    table.append(el('caption', rawBrokers.length
      ? `Audit net ${unit === 'lot' ? 'lot' : 'value (Rp)'} harian per broker & dominasi pasar — BUY berarti net beli broker, bukan rekomendasi beli`
      : 'Audit harian dominasi arus Asing vs Domestik (Rp)'));
    const head = table.createTHead().insertRow();
    ['Tanggal', 'Dominasi', 'Asing Net', ...rawBrokers].forEach((name, idx) => {
      const th = el('th');
      th.scope = 'col';
      if (idx <= 2) {
        th.textContent = name;
      } else {
        const bm = getBrokerMeta(name);
        th.className = bm.colorClass;
        th.title = bm.tooltip;
        const dot = el('i', null, 'brk-dot');
        dot.setAttribute('aria-hidden', 'true');
        dot.style.marginRight = '4px';
        th.append(dot, document.createTextNode(bm.code));
      }
      head.append(th);
    });
    const domByDate = new Map(domInfo.points.map((x) => [x.date, x]));
    const body = table.createTBody();
    for (const d of sortDesc(rawDates)) {
      const tr = body.insertRow();
      const rh = el('th', d);
      rh.scope = 'row';
      tr.append(rh);

      const dpt = domByDate.get(d);
      const tdDom = tr.insertCell();
      if (!dpt || dpt.missing) {
        tdDom.textContent = 'UNAVAILABLE';
        tdDom.className = 'desk-muted';
      } else {
        tdDom.append(el('span', dpt.regime, `dom-pill ${domBadgeClass(dpt.regime)}`));
      }

      const tdFor = tr.insertCell();
      if (!dpt || dpt.foreignNet == null) {
        tdFor.textContent = '—';
        tdFor.className = 'desk-muted';
      } else {
        const pctTxt = dpt.netSharePct == null ? '' : ` (${dpt.netSharePct > 0 ? '+' : ''}${dpt.netSharePct.toFixed(1)}%)`;
        tdFor.textContent = `${fmtIDR(dpt.foreignNet)}${pctTxt}`;
        tdFor.className = dpt.foreignNet > 0 ? 'positive' : dpt.foreignNet < 0 ? 'negative' : 'desk-muted';
      }

      for (const b of rawBrokers) {
        const td = tr.insertCell();
        const r = matrix.get(d)?.get(b);
        if (!r) {
          td.textContent = '—';
          td.setAttribute('aria-label', `${d} ${b} UNAVAILABLE`);
          continue;
        }
        const nv = r.netValue ?? (r.buyValue - r.sellValue);
        const metric = unit === 'lot' ? r.netVolume : nv;
        const side = nv > 0 ? 'BUY' : nv < 0 ? 'SELL' : 'FLAT';
        const detailText = `${d} · ${b} [${side}] | Beli: ${fmtIDR(r.buyValue)} (${fmtLot(r.buyVolume)}) · Jual: ${fmtIDR(r.sellValue)} (${fmtLot(r.sellVolume)}) · Neto: ${fmtIDR(nv)} (${fmtLot(r.netVolume)}) · Avg Beli/Jual: ${fmtPrice(r.buyAvgPrice)} / ${fmtPrice(r.sellAvgPrice)}`;
        const label = metric == null ? '—' : metric === 0 ? 'FLAT' : (unit === 'lot' ? fmtLot(metric) : fmtIDR(metric).replace('Rp ', ''));
        const btn = el('button', label, (metric ?? 0) > 0 ? 'positive' : (metric ?? 0) < 0 ? 'negative' : 'desk-muted');
        btn.type = 'button';
        btn.setAttribute('aria-label', detailText);
        const showCell = () => {
          inspector.replaceChildren(el('span', detailText));
        };
        btn.addEventListener('focus', showCell);
        btn.addEventListener('click', showCell);
        td.append(btn);
      }
    }
    scroll.append(table);
    auditWrap.replaceChildren(scroll);
  };

  auditBtn.addEventListener('click', () => {
    auditOpen = !auditOpen;
    auditBtn.setAttribute('aria-expanded', String(auditOpen));
    auditBtn.textContent = auditOpen ? 'Tutup Tabel Audit' : 'Lihat Tabel Audit';
    auditWrap.hidden = !auditOpen;
    if (auditOpen) {
      const { matrix } = selectedBroker === 'MARKET_FOREIGN'
        ? buildMarketForeignSeries()
        : buildCalendarSeries(cal, selectedBroker, unit);
      renderAuditTable(matrix);
    }
  });

  renderChart();
  return panel(
    'Kalender flow broker & dominasi pasar',
    { tag: 'FAKTA', hint: rawBrokers.length ? `${rawDates.length} sesi × ${rawBrokers.length} broker` : `${rawDates.length} sesi · Asing vs Domestik` },
    controls,
    domSummaryBar,
    legend,
    chartWrap,
    inspector,
    auditWrap,
  );
}

// ---------- Campaigns & AI ----------
function campaignsSection(list) {
  const items = Array.isArray(list) ? list : [];
  if (!items.length) return panel('Statistik kampanye broker', { tag: 'ESTIMASI' }, el('p', 'Belum ada data kampanye broker.', 'desk-muted'));

  const windows = [
    ['5', '5 Sesi'],
    ['10', '10 Sesi'],
    ['21', '21 Sesi'],
    ['63', '63 Sesi'],
  ];
  const tablist = el('div', null, 'tablist');
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', 'Jendela pengamatan kampanye');

  const tableHost = el('div');
  const note = el('p', 'Klasifikasi memakai gerbang 5 sesi (≥3/5 + streak) DAN 10 sesi (≥60%); jendela 21 & 63 sebagai konteks. Asal broker bukan identitas pemilik.', 'desk-muted');

  const renderTable = (winKey) => {
    const scroll = el('div', null, 'calendar-scroll');
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', `Tabel metrik kampanye jendela ${winKey} sesi`);

    const tbl = el('table', null, 'calendar');
    tbl.append(el('caption', `Jendela ${winKey} sesi perdagangan — satuan Rp, lot (100 lembar), dan Rp/lembar (ESTIMASI)`));
    const head = tbl.createTHead().insertRow();
    ['Broker', 'Asal', 'Klasifikasi', 'Beli/Obs', 'Net Value', 'Net Lot', 'Net Cost Est.', 'VWAP Beli / Jual', 'Streak', 'Cakupan'].forEach((h) => {
      const th = el('th', h);
      th.scope = 'col';
      head.append(th);
    });
    const body = tbl.createTBody();
    const sorted = [...items].sort((a, b) => (b.windows?.[winKey]?.netValue ?? -1e18) - (a.windows?.[winKey]?.netValue ?? -1e18));
    for (const c of sorted) {
      const w = c.windows?.[winKey] || {};
      const bm = getBrokerMeta(c.brokerCode, c.brokerName, c.brokerOrigin);
      const tr = body.insertRow();
      const rh = el('th', null, bm.colorClass);
      rh.scope = 'row';
      rh.title = bm.tooltip;
      const dot = el('i', null, 'brk-dot');
      dot.setAttribute('aria-hidden', 'true');
      dot.style.marginRight = '6px';
      rh.append(dot, document.createTextNode(`${bm.code} · ${bm.name}`));
      tr.append(rh);
      const originTd = el('td');
      const originChip = el('span', bm.categoryLabel, `chip ${bm.chipClass}`);
      originChip.title = bm.tooltip;
      originTd.append(originChip);
      tr.append(originTd);
      const clsLabel = c.rotation ? `${c.classification} (rotasi)` : c.classification;
      tr.append(el('td', clsLabel));
      tr.append(el('td', w.observedSessions ? `${w.buyDays ?? 0}/${w.observedSessions} (${w.buyDayRatio != null ? `${Math.round(w.buyDayRatio * 100)}%` : '—'})` : '—'));
      const nvCell = el('td', fmtIDR(w.netValue), (w.netValue ?? 0) > 0 ? 'positive' : (w.netValue ?? 0) < 0 ? 'negative' : '');
      tr.append(nvCell);
      tr.append(el('td', fmtLot(w.netLots)));
      tr.append(el('td', fmtPrice(w.netCost)));
      tr.append(el('td', `${fmtPrice(w.vwapBuy)} / ${fmtPrice(w.vwapSell)}`));
      tr.append(el('td', w.streak != null ? `${w.streak > 0 ? '+' : ''}${w.streak}` : '—'));
      tr.append(el('td', w.coverage != null ? `${Math.round(w.coverage * 100)}%` : '—'));
    }
    scroll.append(tbl);
    tableHost.replaceChildren(scroll);
  };

  const tabBtns = windows.map(([key, label]) => {
    const btn = el('button', label);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.dataset.win = key;
    btn.setAttribute('aria-selected', String(key === activeWindow));
    btn.tabIndex = key === activeWindow ? 0 : -1;
    btn.addEventListener('click', () => selectTab(key, false));
    btn.addEventListener('keydown', (e) => {
      const idx = tabBtns.indexOf(btn);
      let next = null;
      if (e.key === 'ArrowRight') next = tabBtns[(idx + 1) % tabBtns.length];
      else if (e.key === 'ArrowLeft') next = tabBtns[(idx - 1 + tabBtns.length) % tabBtns.length];
      else if (e.key === 'Home') next = tabBtns[0];
      else if (e.key === 'End') next = tabBtns[tabBtns.length - 1];
      if (next) {
        e.preventDefault();
        selectTab(next.dataset.win, true);
      }
    });
    tablist.append(btn);
    return btn;
  });

  function selectTab(key, focusTab) {
    activeWindow = key;
    for (const b of tabBtns) {
      const active = b.dataset.win === key;
      b.setAttribute('aria-selected', String(active));
      b.tabIndex = active ? 0 : -1;
      if (active && focusTab) b.focus();
    }
    renderTable(key);
  }

  renderTable(activeWindow);
  return panel('Statistik kampanye broker', { tag: 'ESTIMASI', hint: `${items.length} broker tercatat` }, note, tablist, tableHost);
}

function renderLiveMcpPanels(ticker, liveState, liveBox) {
  liveBox.hidden = false;
  const blocks = [];
  if (liveState.amOrderbook) {
    const am = liveState.amOrderbook;
    blocks.push(
      `<strong>Order Book Slot AM Live (${esc(am.trade_date || '—')} · ${esc(am.slot || 'AM')}):</strong> `
      + `Last ${fmtPrice(am.last)} (${fmtPct(am.change_pct)}), OBI5 ${am.obi5 != null ? `${am.obi5 > 0 ? '+' : ''}${numFmt.format(am.obi5)}` : '—'}, `
      + `Spread ${am.spread_bps != null ? `${numFmt.format(am.spread_bps)} bps` : '—'}, Impact 100jt ${am.impact_buy_100m != null ? `${numFmt.format(am.impact_buy_100m)} bps` : '—'}`,
    );
  }
  if (liveState.tickBundle) {
    const { tickDateUsed, tickFlow, intradayOfi, largeTrades, cachedNote } = liveState.tickBundle;
    const tf = tickFlow || {};
    const topBuyers = Array.isArray(tf.net_beli)
      ? tf.net_beli.slice(0, 4).map((b) => `${b.broker || b.broker_code || b.kode || '—'} (${fmtIDR(b.net_rp)})`).join(', ')
      : '';
    const ofiRows = sortDesc(Array.isArray(intradayOfi?.data) ? intradayOfi.data : [], (r) => r?.mulai);
    const ofiTotal = intradayOfi?.ofi_total_rp;
    const largeRows = sortDesc(Array.isArray(largeTrades) ? largeTrades : [], (r) => r?.ts || r?.jam);

    let html = `<div style="margin-top:6px"><strong>Intraday Tick &amp; OFI Live (per ${esc(tickDateUsed)}${esc(cachedNote || '')}):</strong> `
      + `Transaksi ${intFmt.format(tf.transaksi || 0)} · Top-5 Beli ${tf.porsi_top5_beli_pct != null ? `${numFmt.format(tf.porsi_top5_beli_pct)}%` : '—'} · `
      + `OFI Total ${fmtIDR(ofiTotal)} · Net Asing Tick ${fmtIDR(tf.net_asing_rp)}</div>`;
    if (topBuyers) {
      html += `<div class="desk-muted" style="margin-top:3px">Top net buyer tick: ${esc(topBuyers)}</div>`;
    }
    if (ofiRows.length) {
      html += `<div class="l2-table-scroll"><table class="l2-table"><thead><tr><th>Interval</th><th>Close</th><th>Nilai</th><th>Agresif Beli</th><th>OFI Rp</th><th>OFI %</th></tr></thead><tbody>`
        + ofiRows.map((r) => `<tr><td>${esc(r.mulai)}</td><td>${fmtPrice(r.tutup)}</td><td>${fmtIDR(r.nilai_rp)}</td><td>${fmtIDR(r.beli_agresif_rp)}</td><td>${fmtIDR(r.ofi_rp)}</td><td>${r.ofi_pct != null ? fmtPct(r.ofi_pct) : '—'}</td></tr>`).join('')
        + '</tbody></table></div>';
    }
    if (largeRows.length) {
      html += `<div style="margin-top:8px"><strong>Large Trades / Transaksi Jumbo (${largeRows.length} baris):</strong></div>`
        + `<div class="l2-table-scroll"><table class="l2-table"><thead><tr><th>Jam</th><th>Aksi</th><th>Harga</th><th>Lot</th><th>Nilai</th><th>Pembeli → Penjual</th></tr></thead><tbody>`
        + largeRows.map((r) => `<tr><td>${esc(r.jam)}</td><td>${esc((r.aksi || '').toUpperCase())}</td><td>${fmtPrice(r.harga)}</td><td>${intFmt.format(r.lot || 0)}</td><td>${fmtIDR(r.nilai_rp)}</td><td>${esc(r.pembeli)} (${esc(r.jenis_pembeli)}) → ${esc(r.penjual)} (${esc(r.jenis_penjual)})</td></tr>`).join('')
        + '</tbody></table></div>';
    } else {
      html += '<div class="desk-muted" style="margin-top:4px">Tidak ada transaksi tunggal ≥ Rp 1 M pada tanggal tick ini.</div>';
    }
    blocks.push(html);
  }
  liveBox.innerHTML = blocks.join('<hr style="border:0;border-top:1px solid var(--color-border);margin:8px 0">');
}

function layer2ContextSection(ticker, l2, globalSources) {
  if (!l2) {
    return panel(
      'Order Book, Arus Intraday & Kesehatan Neraca',
      { tag: 'FAKTA', hint: 'Belum tersedia untuk emiten ini' },
      el('p', `Data Order Book & fundamental untuk ${ticker} belum tersedia saat ini. Gunakan tombol cek live bila tersedia.`, 'desk-muted'),
    );
  }

  const ob = l2.orderBook;
  const fn = l2.fundamentals;
  const sense = l2.sensing;
  const boot = l2.bootstrapStatus;
  const srcs = l2.sources || globalSources || {};
  const divs = sortDesc(Array.isArray(l2.dividends) ? l2.dividends : [], (d) => d?.ex_date);
  const topBrokers = l2.topBrokersToday || {};

  const grid = el('div', null, 'layer2-grid');

  // Card 1: Order Book & Execution Friction
  const cOb = el('article', null, 'l2-card');
  const hOb = el('div', null, 'l2-card-head');
  hOb.append(el('h3', 'Order Book & Dampak Likuiditas'), badge(ob ? (ob.obi5 > 0.15 ? 'PASS' : ob.obi5 < -0.25 ? 'FAIL' : 'WARN') : 'UNAVAILABLE'));
  cOb.append(hOb);
  if (ob) {
    cOb.append(el('div', `Snapshot ${ob.tradeDate || srcs.orderbookDate || '—'} · Slot ${ob.slot || 'EOD'}`, 'desk-muted'));
    const stats = el('div', null, 'l2-stat-grid');
    const items = [
      ['OBI 5 / OBI 10', `${ob.obi5 != null ? fmtPct(ob.obi5 * 100) : '—'} / ${ob.obi10 != null ? fmtPct(ob.obi10 * 100) : '—'}`],
      ['Spread (Ticks · bps)', `${ob.spreadTicks ?? '—'}t · ${ob.spreadBps != null ? `${numFmt.format(ob.spreadBps)} bps` : '—'}`],
      ['Microprice vs Mid', ob.microBps != null ? `${numFmt.format(ob.microBps)} bps` : '—'],
      ['Impact Beli 100jt / 1M', `${ob.impactBuy100m != null ? `${numFmt.format(ob.impactBuy100m)}` : '—'} / ${ob.impactBuy1b != null ? `${numFmt.format(ob.impactBuy1b)} bps` : 'Kedalaman <1M'}`],
      ['Bid Wall Terbesar', ob.bidWallPrice ? `${fmtPrice(ob.bidWallPrice)} (${intFmt.format(Math.round((ob.bidWallVol || 0) / 100))} lot)` : '—'],
      ['Offer Wall Terbesar', ob.offWallPrice ? `${fmtPrice(ob.offWallPrice)} (${intFmt.format(Math.round((ob.offWallVol || 0) / 100))} lot)` : '—'],
    ];
    for (const [k, v] of items) {
      const box = el('div', null, 'l2-stat');
      box.append(el('div', k, 'l2-stat-lbl'), el('div', v, 'l2-stat-val'));
      stats.append(box);
    }
    cOb.append(stats);
    if (Array.isArray(ob.bidLevels) && ob.bidLevels.length) {
      const det = el('details', null, 'evidence-details');
      det.append(el('summary', 'Lihat tangga 10-level Bid & Offer'));
      const tWrap = el('div', null, 'l2-table-scroll');
      const tbl = el('table', null, 'l2-table');
      tbl.innerHTML = '<thead><tr><th>Antri Bid</th><th>Bid Lot</th><th>Bid</th><th>Offer</th><th>Offer Lot</th><th>Antri Off</th></tr></thead><tbody>'
        + ob.bidLevels.slice(0, 10).map((b, i) => {
          const o = ob.offerLevels?.[i] || {};
          return `<tr><td>${b.antrean ?? '—'}</td><td>${b.lembar != null ? intFmt.format(Math.round(b.lembar / 100)) : '—'}</td><td><strong>${fmtPrice(b.harga)}</strong></td><td><strong>${fmtPrice(o.harga)}</strong></td><td>${o.lembar != null ? intFmt.format(Math.round(o.lembar / 100)) : '—'}</td><td>${o.antrean ?? '—'}</td></tr>`;
        }).join('')
        + '</tbody>';
      tWrap.append(tbl);
      det.append(tWrap);
      cOb.append(det);
    }
  } else {
    cOb.append(el('p', 'Order book EOD belum tersedia dalam cache lokal (klik Cek Slot AM Live atau ingest ulang).', 'desk-muted'));
  }

  // Card 2: Kesehatan Neraca, Altman Z & Dividen
  const cFn = el('article', null, 'l2-card');
  const hFn = el('div', null, 'l2-card-head');
  const zStatus = !fn ? 'UNAVAILABLE' : fn.altmanZona === 'aman' ? 'PASS' : fn.altmanZona === 'rawan' ? 'FAIL' : fn.altmanZona === 'abu-abu' ? 'WARN' : 'UNAVAILABLE';
  hFn.append(el('h3', 'Neraca, Altman Z & Dividen'), badge(zStatus));
  cFn.append(hFn);
  if (fn) {
    cFn.append(el('div', `Fundamental ${(fn.fetchedAt || srcs.fundamentalsDate || '—').slice(0, 10)} · Cashflow ${fn.cashFlowDate || '—'}`, 'desk-muted'));
    const stats = el('div', null, 'l2-stat-grid');
    const zTxt = fn.altmanZona ? `${fn.altmanZona.toUpperCase()} (${numFmt.format(fn.altmanZ)})` : 'Dikecualikan (Bank/Fin)';
    const items = [
      ['Altman Z-Score', zTxt],
      ['Piotroski · ROE', `${fn.piotroski ?? '—'}/9 · ${fn.roe != null ? `${numFmt.format(fn.roe)}%` : '—'}`],
      ['PER TTM · PBV', `${fn.perTtm != null ? `${numFmt.format(fn.perTtm)}x` : '—'} · ${fn.pbv != null ? `${numFmt.format(fn.pbv)}x` : '—'}`],
      ['DER · Current Ratio', `${fn.der != null ? numFmt.format(fn.der) : '—'} · ${fn.currentRatio != null ? `${numFmt.format(fn.currentRatio)}x` : '—'}`],
      ['Kas · Utang Bersih', `${fmtIDR(fn.cash)} / ${fmtIDR(fn.netDebt)}`],
      ['FCF TTM · Div Yield', `${fmtIDR(fn.fcfTtm)} · ${fn.dividendYield != null ? `${numFmt.format(fn.dividendYield)}%` : '—'}`],
    ];
    for (const [k, v] of items) {
      const box = el('div', null, 'l2-stat');
      box.append(el('div', k, 'l2-stat-lbl'), el('div', v, 'l2-stat-val'));
      stats.append(box);
    }
    cFn.append(stats);
    if (divs.length) {
      const dStr = divs.slice(0, 3).map((d) => `${d.ex_date} (${fmtPrice(d.dividend)})`).join(' · ');
      cFn.append(el('div', `Dividen terakhir: ${dStr}`, 'desk-muted'));
    }
  } else {
    cFn.append(el('p', 'Data fundamental & neraca belum ditarik untuk emiten ini (akan terhidrasi bertahap via ingest MCP).', 'desk-muted'));
    const btnFund = el('button', 'Muat Neraca & Dividen Live', 'l2-btn');
    btnFund.type = 'button';
    const liveFundBox = el('div', null, 'desk-muted');
    btnFund.addEventListener('click', async () => {
      btnFund.disabled = true;
      liveFundBox.textContent = `Memuat fundamental & cashflow ${ticker}…`;
      try {
        const [fRes, cfRes, dRes] = await Promise.all([
          callMcpTool('get_fundamentals', { symbol: ticker }),
          callMcpTool('get_cash_flow', { symbol: ticker, limit: 1 }),
          callMcpTool('get_dividend_history', { symbol: ticker, limit: 3 }),
        ]);
        const fd = fRes.data?.data || {};
        const cf = cfRes.data?.data?.[0] || {};
        const dv = sortDesc(dRes.data?.data || [], (d) => d?.ex_date);
        const zona = fd.altman_z == null ? 'N/A (Bank/Unknown)' : fd.altman_z > 2.99 ? `AMAN (${numFmt.format(fd.altman_z)})` : fd.altman_z >= 1.81 ? `ABU-ABU (${numFmt.format(fd.altman_z)})` : `RAWAN (${numFmt.format(fd.altman_z)})`;
        const cur = layer2LiveCache.get(ticker) || {};
        cur.fundamentals = { ...fd, cash: cf.cash, net_debt: cf.net_debt, fcf_ttm: cf.fcf_ttm, altman_zona: zona };
        cur.dividends = dv;
        layer2LiveCache.set(ticker, cur);
        liveFundBox.textContent = `Altman Z: ${zona} · PER ${fd.per_ttm != null ? `${numFmt.format(fd.per_ttm)}x` : '—'} · PBV ${fd.pbv != null ? `${numFmt.format(fd.pbv)}x` : '—'} · ROE ${fd.roe != null ? `${numFmt.format(fd.roe)}%` : '—'} · FCF ${fmtIDR(cf.fcf_ttm)}${dv[0] ? ` · Div ${dv[0].ex_date} (${fmtPrice(dv[0].dividend)})` : ''}`;
      } catch (err) {
        liveFundBox.textContent = `Gagal memuat neraca live: ${err.message}`;
      } finally {
        btnFund.disabled = false;
      }
    });
    cFn.append(btnFund, liveFundBox);
  }

  // Card 3: Radar Sensing & Top Brokers Hari Ini
  const cSn = el('article', null, 'l2-card');
  const hSn = el('div', null, 'l2-card-head');
  const sBadge = sense?.sensingTag === 'STRONG_EARLY_ACC' ? 'PASS' : sense?.sensingTag === 'WATCH_SMART_MONEY' ? 'WARN' : sense?.sensingTag === 'DISTRIBUTION_ALERT' ? 'FAIL' : 'UNAVAILABLE';
  hSn.append(el('h3', 'Sensing Awal & Broker Harian'), badge(sBadge));
  cSn.append(hSn);
  const bTxt = boot?.isBootstrapping ? `Histori singkat ${boot.observedFlowSessions}/${boot.requiredFlowSessions} sesi flow` : `Histori lengkap (${boot?.observedFlowSessions ?? '—'} sesi)`;
  cSn.append(el('div', `Skor Sensing: ${sense?.sensingScore ?? '—'}/100 (${sense?.sensingTag || '—'}) · ${bTxt}`, 'desk-muted'));
  if (Array.isArray(sense?.sensingReasons) && sense.sensingReasons.length) {
    const ul = el('ul', null, 'content-list');
    for (const r of sense.sensingReasons.slice(0, 4)) ul.append(el('li', r));
    cSn.append(ul);
  }
  const tBuyers = topBrokers.topBuyers || [];
  const tSellers = topBrokers.topSellers || [];
  if (tBuyers.length || tSellers.length) {
    const bStr = tBuyers.slice(0, 3).map((b) => `${b.brokerCode} (${fmtIDR(b.netValue)})`).join(', ');
    const sStr = tSellers.slice(0, 3).map((b) => `${b.brokerCode} (${fmtIDR(b.netValue)})`).join(', ');
    cSn.append(
      el('div', `Top Buyer EOD: ${bStr || '—'}`, 'desk-muted'),
      el('div', `Top Seller EOD: ${sStr || '—'}`, 'desk-muted'),
    );
  }

  grid.append(cOb, cFn, cSn);

  // Interactive Live Actions (hemat kuota: only fires when clicked)
  const actions = el('div', null, 'l2-live-actions');
  const btnTick = el('button', 'Muat Tick OFI & Large Trades Live', 'l2-btn accent');
  btnTick.type = 'button';
  const btnAm = el('button', `Cek Order Book Slot AM (${srcs.orderbookLatestAmDate || 'Live'})`, 'l2-btn');
  btnAm.type = 'button';
  actions.append(btnTick, btnAm);

  const liveBox = el('div', null, 'l2-live-box');
  liveBox.hidden = true;
  const cachedLive = layer2LiveCache.get(ticker);
  if (cachedLive) renderLiveMcpPanels(ticker, cachedLive, liveBox);

  btnAm.addEventListener('click', async () => {
    btnAm.disabled = true;
    liveBox.hidden = false;
    liveBox.textContent = `Mengambil Order Book slot AM ${ticker}…`;
    try {
      const amDate = srcs.orderbookLatestAmDate;
      const res = await callMcpTool('get_orderbook', { symbol: ticker, ...(amDate ? { date: amDate } : {}), slot: 'AM' });
      const cur = layer2LiveCache.get(ticker) || {};
      cur.amOrderbook = res.data?.data || null;
      layer2LiveCache.set(ticker, cur);
      if (cur.amOrderbook?.ada) renderLiveMcpPanels(ticker, cur, liveBox);
      else liveBox.textContent = `Order book slot AM untuk ${ticker} belum tersedia.`;
    } catch (err) {
      liveBox.textContent = `Gagal memuat slot AM: ${err.message}`;
    } finally {
      btnAm.disabled = false;
    }
  });

  btnTick.addEventListener('click', async () => {
    const tryDate = srcs.tickDate;
    if (!tryDate) {
      liveBox.hidden = false;
      liveBox.textContent = 'Tanggal tick selesai terbaru belum tersedia di snapshot.';
      return;
    }
    btnTick.disabled = true;
    liveBox.hidden = false;
    liveBox.textContent = `Mengambil Tick Broker Flow, Intraday OFI (30m), & Large Trades ${ticker} (${tryDate})…`;
    try {
      const tfRes = await callMcpTool('get_broker_flow_tick', { symbol: ticker, date: tryDate, limit: 15 });
      const tfData = tfRes.data?.data;
      const [ofiRes, ltRes] = await Promise.all([
        callMcpTool('get_order_flow_intraday', { symbol: ticker, date: tryDate, interval: 30 }),
        callMcpTool('get_large_trades', { symbol: ticker, date: tryDate, limit: 10 }),
      ]);
      const cur = layer2LiveCache.get(ticker) || {};
      cur.tickBundle = {
        tickDateUsed: tryDate,
        tickFlow: tfData,
        intradayOfi: ofiRes.data,
        largeTrades: ltRes.data?.data || [],
        cachedNote: '',
      };
      layer2LiveCache.set(ticker, cur);
      renderLiveMcpPanels(ticker, cur, liveBox);
    } catch (err) {
      liveBox.textContent = `Gagal memuat data tick live: ${err.message}`;
    } finally {
      btnTick.disabled = false;
    }
  });

  return panel(
    'Order Book, Kesehatan Neraca & Tape Reading',
    { tag: 'ESTIMASI', hint: `EOD ${srcs.eodDate || '—'} · Fund ${srcs.fundamentalsDate || '—'}` },
    grid,
    actions,
    liveBox,
  );
}

function confluenceSummarySection(d, intelItem, layer2Entry, sources) {
  const s = buildDecisionConfluenceSummary(d, intelItem, layer2Entry, sources);
  const box = el('section', null, `trader-takeaway tone-${s.postureTone}`);
  box.setAttribute('aria-label', 'Intisari Eksekusi dan Konfluensi 3 Lapis');

  const head = el('div', null, 'takeaway-head');
  const left = el('div', null, 'takeaway-head-left');
  left.append(el('h2', 'Intisari Eksekusi & Konfluensi 3 Lapis', 'takeaway-title'));
  const badgeToneMap = { good: 'PASS', warn: 'WARN', bad: 'FAIL', unavail: 'UNAVAILABLE' };
  const pill = badge(badgeToneMap[s.postureTone] || 'UNAVAILABLE');
  pill.lastChild.textContent = s.postureBadge;
  left.append(pill);

  if (intelItem?.confluence2x?.valid) {
    const c2 = el('span', intelItem.confluence2x.label || 'Konfluensi 2x', `conf-2x-pill ${intelItem.confluence2x.tier === 'WATCH' ? 'is-watch' : ''}`);
    c2.title = 'Emiten lolos Radar Smart Money sekaligus memiliki Akumulator Inti Valid 21D di Intel Bandar';
    left.append(c2);
  }

  const link = el('a', 'Analisa 21D di Intel Bandar →', 'takeaway-link-btn');
  link.href = s.intelHref;
  head.append(left, link);

  const sub = el('p', s.headline, 'takeaway-sub');

  const grid = el('div', null, 'takeaway-grid');
  const colFor = el('div', null, 'takeaway-col');
  colFor.append(el('h3', 'Bukti Pendukung (Terukur)'));
  const ulFor = el('ul');
  for (const item of s.evidenceFor) ulFor.append(el('li', item));
  colFor.append(ulFor);

  const colRisk = el('div', null, 'takeaway-col');
  colRisk.append(el('h3', 'Blocker, Risiko & Celah Data'));
  const ulRisk = el('ul');
  for (const item of s.blockersAndRisks) ulRisk.append(el('li', item));
  colRisk.append(ulRisk);
  grid.append(colFor, colRisk);

  const foot = el('div', null, 'takeaway-foot');
  const trig = el('div', null, 'takeaway-trigger');
  trig.append(el('b', 'Syarat Berikutnya: '), document.createTextNode(s.nextTrigger));
  const prov = el('div', s.provenance, 'takeaway-provenance');
  foot.append(trig, prov);

  box.append(head, sub, grid, foot);
  return box;
}

function unifiedPriceMapSection(d, intelItem) {
  const map = buildUnifiedPriceMap(d, intelItem);
  if (!map) return el('div');

  const card = el('section', null, 'price-map-card');
  card.setAttribute('aria-label', 'Peta Harga Bandar dan Level Eksekusi');

  const head = el('div', null, 'price-map-head');
  head.append(el('h2', 'Peta Harga Terpadu — Modal Bandar vs Pasar & Level Kunci'));
  if (map.costZoneLabel) {
    const tone = map.costZone === 'IDEAL_NEAR_COST' ? 'good' : map.costZone === 'DISKON_UNDERWATER' ? 'bad' : 'wait';
    const zBadge = el('span', map.costZoneLabel, `badge ${tone}`);
    head.append(zBadge);
  }

  const trackWrap = el('div', null, 'price-map-track-wrap');
  trackWrap.setAttribute('aria-hidden', 'true');
  const track = el('div', null, 'price-map-track');
  for (const m of map.markers) {
    const pin = el('span', null, `price-map-pin ${m.pinCls}`);
    pin.style.left = `${m.xPct}%`;
    pin.title = `${m.label}: ${fmtPrice(m.price)}`;
    track.append(pin);
  }
  trackWrap.append(track);

  const legend = el('div', null, 'price-map-legend');
  for (const m of map.markers) {
    const chip = el('span', null, 'price-map-chip');
    const dot = el('i', null, `price-map-dot ${m.pinCls}`);
    dot.setAttribute('aria-hidden', 'true');
    chip.append(dot, document.createTextNode(`${m.label}: `), el('strong', fmtPrice(m.price)));
    legend.append(chip);
  }

  card.append(head, trackWrap, legend);
  return card;
}

function deterministicMemoSection(d, intelItem, layer2Entry, sources) {
  const memo = formatDeterministicMemo(d, intelItem, layer2Entry, sources);
  const copyBtn = el('button', 'Salin Memo Trading', 'memo-copy-btn');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(memo.markdownText);
      copyBtn.textContent = 'Tersalin ✓';
      setTimeout(() => { copyBtn.textContent = 'Salin Memo Trading'; }, 1800);
    } catch {
      copyBtn.textContent = 'Gagal menyalin';
    }
  });

  const verdictP = el('p', memo.verdictOneLiner, 'takeaway-sub');
  const grid = el('div', null, 'memo-grid');

  const mkCol = (title, items) => {
    const c = el('div', null, 'memo-card');
    c.append(el('h3', title));
    const ul = el('ul');
    items.forEach((it) => ul.append(el('li', it)));
    c.append(ul);
    return c;
  };

  grid.append(
    mkCol('Fakta & Bukti Pendukung', memo.bullFacts),
    mkCol('Risiko & Blocker Utama', memo.bearRisks),
    mkCol('Checklist Sebelum Entry', memo.executionChecklist),
    mkCol('Aturan Batal & Sumber Data', [memo.invalidationRule, `Provenance: ${memo.provenanceText}`]),
  );

  const body = el('div');
  body.append(verdictP, grid);
  const sec = panel('Delivery Report — Memo Eksekusi Deterministik', { tag: 'FAKTA', hint: '100% Python · Tanpa AI' }, body);
  const head = sec.querySelector('.panel-head');
  if (head) head.append(copyBtn);
  return sec;
}

function aiAnalystSection(d, isStale, layer2Entry, intelItem = null) {
  const key = `${d.ticker}|${d.data_as_of}|${d.rulesVersion || '1.0.0'}`;
  const wrap = el('div');
  const noteText = isStale
    ? `Perhatian: Snapshot ${d.ticker} per ${d.data_as_of} berstatus kedaluwarsa. Analisa Gemini hanya membahas data historis dan TIDAK mengubah rating ${d.rating}.`
    : `Gemini merangkum Decision Engine v1 + Intel Bandar 21D + Order Book + Neraca/Altman Z + Tick OFI untuk menyusun Key Takeaways & sisi penyangkal — tidak mengubah rating Python.`;
  wrap.append(el('p', noteText, 'desk-muted'));

  const presets = el('div', null, 'preset-chips');
  presets.setAttribute('aria-label', 'Pertanyaan cepat analisa AI');
  const presetItems = [
    ['Blocker & Risiko Utama', 'Apa blocker terbesar saat ini, risiko pembatal skenario, dan apa sisi penyangkal utamanya?'],
    ['Konfluensi 3 Lapis', 'Apakah arus dana & rencana eksekusi sejalan dengan akumulator 21D Intel Bandar, OBI5 Order Book, dan kesehatan neraca?'],
    ['Syarat Entry & Batal', 'Kondisi harga, trigger, dan Stop Loss apa yang wajib terpenuhi sebelum saya mengambil keputusan?'],
  ];

  const form = el('form', null, 'ai-panel-actions');
  const input = el('input', null, 'ai-prompt-input');
  input.type = 'text';
  input.placeholder = 'Pertanyaan opsional (mis. Apa key takeaways dari flow, order book & neraca?)';
  input.setAttribute('aria-label', 'Pertanyaan opsional untuk analisa AI');

  for (const [label, q] of presetItems) {
    const chip = el('button', label, 'preset-chip-btn');
    chip.type = 'button';
    chip.setAttribute('aria-pressed', 'false');
    chip.addEventListener('click', () => {
      for (const sibling of presets.querySelectorAll('.preset-chip-btn')) {
        sibling.setAttribute('aria-pressed', String(sibling === chip));
      }
      input.value = q;
      form.requestSubmit();
    });
    presets.append(chip);
  }
  wrap.append(presets);

  const btn = el('button', 'Buat Resume & Key Takeaways (Gemini)', 'ai-btn primary');
  btn.type = 'submit';
  form.append(input, btn);

  const out = el('div', null, 'ai-output');
  out.setAttribute('role', 'status');
  const cached = aiCache.get(`${key}|`);
  if (cached) {
    renderAiMarkdown(out, cached, { muted: false });
  } else {
    renderAiMarkdown(out, 'Klik tombol di atas atau pilih pertanyaan cepat untuk menyusun Key Takeaways & Second Opinion berbasis seluruh layer data terkumpul.', { muted: true });
  }

  async function runAiDecision({ skipCache = false } = {}) {
    const question = input.value.trim();
    const live = layer2LiveCache.get(d.ticker);
    const cacheKey = `${key}|${Boolean(live?.tickBundle)}|${Boolean(live?.amOrderbook)}|${Boolean(live?.fundamentals)}|${question}`;
    if (!skipCache && aiCache.has(cacheKey)) {
      renderAiMarkdown(out, aiCache.get(cacheKey), { muted: false });
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Menyusun Resume AI…';
    renderAiMarkdown(out, 'Menghubungi Gemini Fast-First (dengan fallback deterministik bila padat)…', { muted: false });
    try {
      const mergedLayer2 = {
        ...(layer2Entry || {}),
        ...(live?.tickBundle ? { tickFlow: live.tickBundle.tickFlow, intradayOfi: live.tickBundle.intradayOfi, largeTrades: live.tickBundle.largeTrades } : {}),
        ...(live?.amOrderbook ? { amOrderbook: live.amOrderbook } : {}),
        ...(live?.fundamentals ? { fundamentals: live.fundamentals, dividends: live.dividends } : {}),
      };
      const res = await requestAiAnalysis({
        endpointPayload: {
          mode: 'decision',
          decision: d,
          layer2: Object.keys(mergedLayer2).length ? mergedLayer2 : null,
          intel: intelItem || null,
          question,
        },
        cacheKey: `decision|${cacheKey}`,
        headerLabel: `Snapshot: ${d.data_as_of}${isStale ? ' (HISTORI / STALE)' : ''}`,
        skipCache,
      });
      if (res.source !== 'deterministic-fallback') {
        aiCache.set(cacheKey, res.text);
      }
      renderAiMarkdown(out, res.text, { muted: false });
      if (res.source === 'deterministic-fallback') {
        const retryBtn = el('button', 'Coba Ulang Gemini', 'chip-btn');
        retryBtn.type = 'button';
        retryBtn.style.marginTop = '10px';
        retryBtn.addEventListener('click', () => runAiDecision({ skipCache: true }));
        out.append(retryBtn);
      }
    } catch (err) {
      const msg = String(err?.message || 'Terjadi kesalahan').replace(/\.+$/, '');
      renderAiMarkdown(out, `Analisa AI belum tersedia: ${msg}. Silakan coba beberapa saat lagi.`, { muted: false });
    } finally {
      btn.disabled = false;
      btn.textContent = 'Buat Resume & Key Takeaways (Gemini)';
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    runAiDecision();
  });

  wrap.append(form, out);
  return panel('Analisa AI — Resume & Second Opinion', { tag: 'OPINI', hint: 'On-demand · Harga, Broker & Fundamental' }, wrap);
}

// ---------- Page Controller ----------
function initDecisionPage() {
  const $ = (id) => document.getElementById(id);
  const activePill = $('ticker-active-pill');
  const countsSummary = $('ticker-counts-summary');
  const quadToggle = $('ticker-quad-toggle');
  const quadBody = $('ticker-quad-body');
  const quadGrid = $('ticker-quadrants');
  const statusEl = $('snapshot-status');
  const skeletonEl = $('decision-skeleton');
  const reportEl = $('decision-report');
  const retryBtn = $('snapshot-retry');
  if (!activePill || !countsSummary || !quadToggle || !quadBody || !quadGrid || !statusEl || !skeletonEl || !reportEl || !retryBtn) return;

  let activeTicker = null;
  let activeTab = 'ringkasan';
  let totalTickers = 0;
  let layer2Payload = null;
  let brokerPnlPayload = null;
  const bandarIntelByTicker = new Map();

  function buildDecisionTabs(panelsByKey) {
    const defs = [
      ['ringkasan', 'Ringkasan & Rencana'],
      ['grafik', 'Grafik & Broker'],
      ['orderbook', 'Order Book & Neraca'],
      ['audit', 'Audit & Panduan'],
    ].filter(([k]) => Array.isArray(panelsByKey[k]) && panelsByKey[k].length > 0);
    if (!defs.some(([k]) => k === activeTab)) activeTab = defs[0]?.[0] || 'ringkasan';

    const tablist = el('div', null, 'desk-tabs');
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', 'Bagian analisa saham');

    const tabPanels = {};
    const tabBtns = [];

    const selectTab = (key, { focus = false } = {}) => {
      activeTab = key;
      for (const b of tabBtns) {
        const on = b.dataset.dtab === key;
        b.setAttribute('aria-selected', String(on));
        if (on && focus) b.focus();
      }
      for (const [k, p] of Object.entries(tabPanels)) {
        p.hidden = k !== key;
      }
    };

    for (const [k, label] of defs) {
      const btn = el('button', label, 'desk-tab');
      btn.type = 'button';
      btn.id = `dtab-${k}`;
      btn.dataset.dtab = k;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-controls', `dpanel-${k}`);
      btn.setAttribute('aria-selected', String(k === activeTab));
      btn.addEventListener('click', () => selectTab(k));
      tabBtns.push(btn);
      tablist.append(btn);

      const pane = el('div', null, 'desk-tabpanel');
      pane.id = `dpanel-${k}`;
      pane.setAttribute('role', 'tabpanel');
      pane.setAttribute('aria-labelledby', btn.id);
      pane.hidden = k !== activeTab;
      pane.append(...panelsByKey[k]);
      tabPanels[k] = pane;
    }

    tablist.addEventListener('keydown', (e) => {
      const idx = tabBtns.indexOf(document.activeElement);
      if (idx < 0) return;
      let next = -1;
      if (e.key === 'ArrowRight') next = (idx + 1) % tabBtns.length;
      else if (e.key === 'ArrowLeft') next = (idx - 1 + tabBtns.length) % tabBtns.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = tabBtns.length - 1;
      if (next >= 0) {
        e.preventDefault();
        selectTab(tabBtns[next].dataset.dtab, { focus: true });
      }
    });

    return [tablist, ...defs.map(([k]) => tabPanels[k])];
  }

  const setQuadOpen = (open) => {
    quadBody.hidden = !open;
    quadToggle.setAttribute('aria-expanded', String(open));
    quadToggle.textContent = open ? 'Ringkas' : `Pilih Emiten (${totalTickers})`;
  };

  quadToggle.addEventListener('click', () => {
    setQuadOpen(quadBody.hidden);
  });

  function setStatus(message, mode = 'info') {
    if (!message) {
      statusEl.hidden = true;
      statusEl.replaceChildren();
      statusEl.className = 'desk-state';
      return;
    }
    statusEl.hidden = false;
    let finalMsg = message;
    if (finalMsg === lastStatusMsg) finalMsg += '\u00A0';
    lastStatusMsg = message;
    statusEl.className = mode === 'error' ? 'desk-state attention error' : mode === 'warn' ? 'desk-state attention' : 'desk-state';
    statusEl.replaceChildren();
    if (mode === 'warn' || mode === 'error') {
      statusEl.append(svgIcon(mode === 'error' ? 'FAIL' : 'WARN'));
    }
    statusEl.append(el('span', finalMsg));
  }

  function setLoading(busy) {
    skeletonEl.hidden = !busy;
    skeletonEl.setAttribute('aria-busy', String(busy));
    skeletonEl.inert = !busy;
    skeletonEl.setAttribute('aria-hidden', String(!busy));
    reportEl.setAttribute('aria-busy', String(busy));
    reportEl.hidden = busy;
  }

function candlestickBrokerChartSection(ticker, bundle, cal) {
  const candles = Array.isArray(bundle?.candles) ? bundle.candles : [];
  if (!candles.length) return null;

  const meta = bundle.meta || {};
  const bSeries = bundle.brokerSeries || { observedIndices: [], brokers: [] };
  const availBrokers = bSeries.brokers || [];
  const OVERLAY_COLORS = ['#38bdf8', '#a855f7', '#f59e0b', '#22c55e', '#fb7185', '#e879f9'];

  let timeframe = candles.length >= 30 ? '3M' : '1M';
  let activeBrokers = availBrokers.slice(0, 3).map((b) => b.code);
  let hiddenBrokers = new Set();
  let combineMode = false;
  let activeIdx = null;
  let liveExtendedCandles = null;
  let liveLoading = false;
  let liveError = '';

  const metaRow = el('div', null, 'cbf-meta-row');
  const pillsWrap = el('div', null, 'cbf-pills');
  if (meta.divYieldPct != null) {
    const p = el('span', null, 'cbf-meta-pill');
    p.append(el('span', 'DIV. YIELD', 'desk-muted'), el('strong', `${meta.divYieldPct.toFixed(2).replace('.', ',')}%`));
    pillsWrap.append(p);
  }
  if (meta.grup) {
    const p = el('span', null, 'cbf-meta-pill');
    const aliasCnt = Array.isArray(meta.grupAliases) && meta.grupAliases.length > 1 ? ` +${meta.grupAliases.length - 1}` : '';
    p.append(el('span', 'GRUP', 'desk-muted'), el('strong', `${meta.grup}${aliasCnt}`));
    if (aliasCnt) p.title = meta.grupAliases.join(' · ');
    pillsWrap.append(p);
  }

  const tfSeg = el('div', null, 'cal-seg');
  tfSeg.setAttribute('role', 'group');
  tfSeg.setAttribute('aria-label', 'Rentang waktu chart');

  const ctrlGroup = el('div', null, 'cbf-controls');
  metaRow.append(pillsWrap, tfSeg, ctrlGroup);

  const grid = el('div', null, 'cbf-grid');
  const mainCol = el('div');
  const chartWrap = el('div', null, 'cal-chart-wrap');
  const readoutBar = el('div', null, 'cbf-readout');
  readoutBar.setAttribute('role', 'status');
  mainCol.append(chartWrap, readoutBar);

  const sideCol = el('div', null, 'cbf-side');
  grid.append(mainCol, sideCol);

  const getCurrentCandles = () => {
    if ((timeframe === '6M' || timeframe === '1Y') && Array.isArray(liveExtendedCandles) && liveExtendedCandles.length) {
      return liveExtendedCandles;
    }
    return candles;
  };

  const renderAll = () => {
    const allCandles = getCurrentCandles();
    const limit = timeframe === '1M' ? 21 : timeframe === '3M' ? 66 : timeframe === '6M' ? 130 : 250;
    const model = buildCandleChartModel(allCandles, limit);
    const bars = model.bars;
    if (!bars.length) return;
    if (activeIdx == null || activeIdx >= bars.length) activeIdx = bars.length - 1;

    // Timeframe buttons (1M/3M offline instant; 6M/1Y via /api/mcp get_daily_prices)
    tfSeg.replaceChildren(...[
      ['1M', '1M'],
      ['3M', '3M'],
      ['6M', '6M Live'],
      ['1Y', '1Y Live'],
    ].map(([tf, lbl]) => {
      const btn = el('button', liveLoading && timeframe === tf ? `${lbl}…` : lbl);
      btn.type = 'button';
      btn.disabled = liveLoading && (tf === '6M' || tf === '1Y');
      btn.setAttribute('aria-pressed', String(timeframe === tf));
      btn.addEventListener('click', async () => {
        if (liveLoading) return;
        timeframe = tf;
        activeIdx = null;
        liveError = '';
        if ((tf === '6M' || tf === '1Y') && !liveExtendedCandles) {
          liveLoading = true;
          renderAll();
          try {
            const j = await callMcpTool('get_daily_prices', { symbol: ticker, limit: 250 });
            const rawList = Array.isArray(j?.data?.data) ? j.data.data : Array.isArray(j?.data) ? j.data : [];
            if (rawList.length) {
              const sorted = [...rawList].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
              liveExtendedCandles = sorted.filter((r) => r.date && r.open > 0 && r.high > 0 && r.low > 0 && r.close > 0).map((r) => {
                const tv = r.tradeValue ?? r.value ?? 0;
                const fn = typeof r.foreignbuy === 'number' && typeof r.foreignsell === 'number' ? r.foreignbuy - r.foreignsell : null;
                let dom = null;
                if (fn != null && tv > 0) dom = Math.abs(fn / tv) < 0.05 ? 'N' : fn > 0 ? 'F' : 'D';
                return [r.date, r.open, r.high, r.low, r.close, r.volume || 0, fn, dom];
              });
            }
          } catch (err) {
            liveError = `Chart ${tf} Live belum tersedia (${err.message}); menampilkan data 3M lokal.`;
          } finally {
            liveLoading = false;
          }
        }
        renderAll();
      });
      return btn;
    }));

    // Broker toolbar: Top 5, Unlocked Owner, Unlocked + Gabungkan, + Add Broker, Clear
    const top5Btn = el('button', 'Top 5', 'quick-chip');
    top5Btn.type = 'button';
    top5Btn.addEventListener('click', () => {
      activeBrokers = availBrokers.slice(0, 5).map((b) => b.code);
      hiddenBrokers.clear();
      renderAll();
    });

    const ownerBtn = el('button', `Owner${meta.ownerBrokers?.length ? ` (${meta.ownerBrokers[0]})` : ''}`, 'quick-chip');
    ownerBtn.type = 'button';
    ownerBtn.title = meta.ownerBrokers?.length ? `Anchor/Leader 21D: ${meta.ownerBrokers.join(', ')}` : 'Anchor broker belum teridentifikasi';
    ownerBtn.disabled = !(meta.ownerBrokers?.length);
    ownerBtn.addEventListener('click', () => {
      const valid = (meta.ownerBrokers || []).filter((c) => availBrokers.some((b) => b.code === c));
      if (valid.length) {
        activeBrokers = valid;
        hiddenBrokers.clear();
        renderAll();
      }
    });

    const combineBtn = el('button', '+ Gabungkan', 'quick-chip');
    combineBtn.type = 'button';
    combineBtn.setAttribute('aria-pressed', String(combineMode));
    combineBtn.title = 'Gabungkan seluruh broker aktif menjadi 1 garis komposit kumulatif';
    combineBtn.addEventListener('click', () => {
      combineMode = !combineMode;
      renderAll();
    });

    const addSel = el('select');
    addSel.setAttribute('aria-label', 'Tambah broker ke overlay chart');
    addSel.style.cssText = 'padding:4px 8px;border-radius:4px;border:1px solid var(--color-border);background:var(--color-card);color:var(--color-foreground);font-size:0.75rem';
    addSel.append(el('option', '+ Add Broker', null));
    for (const b of availBrokers) {
      if (!activeBrokers.includes(b.code)) {
        const bm = getBrokerMeta(b.code);
        addSel.append(new Option(`${b.code} (${bm.categoryLabel})`, b.code));
      }
    }
    addSel.addEventListener('change', () => {
      if (addSel.value && !activeBrokers.includes(addSel.value)) {
        activeBrokers.push(addSel.value);
        hiddenBrokers.delete(addSel.value);
        renderAll();
      }
    });

    const clearBtn = el('button', 'Clear', 'quick-chip');
    clearBtn.type = 'button';
    clearBtn.addEventListener('click', () => {
      activeBrokers = [];
      combineMode = false;
      renderAll();
    });
    ctrlGroup.replaceChildren(top5Btn, ownerBtn, combineBtn, addSel, clearBtn);

    // SVG Layout: OHLC Candles + Stepped Broker Overlay + Volume + Bottom Dominance Ribbon
    const W = 760;
    const H = 344;
    const padL = 14;
    const padR = 54;
    const priceTop = 16;
    const priceH = 196;
    const volTop = 224;
    const volH = 52;
    const domTop = 286;
    const domH = 22;
    const plotW = W - padL - padR;
    const slotW = plotW / bars.length;
    const candleW = Math.max(2, Math.min(11, slotW * 0.66));

    const pPad = Math.max(1, (model.maxPrice - model.minPrice) * 0.08);
    const pLo = Math.max(0, model.minPrice - pPad);
    const pHi = model.maxPrice + pPad;
    const yPrice = (v) => priceTop + (1 - (v - pLo) / Math.max(1, pHi - pLo)) * priceH;

    const visibleCodes = activeBrokers.filter((c) => !hiddenBrokers.has(c));
    const overlays = timeframe === '1M' || timeframe === '3M'
      ? buildCompositeOverlay(bars, candles.length, bSeries, visibleCodes, combineMode)
      : [];

    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'cal-chart-svg',
      role: 'img',
      'aria-label': `Candlestick ${ticker} ${timeframe} dengan volume dan pita dominasi FOREIGN, DOMESTIC, NETRAL`,
    });

    // Horizontal price grid + right Y-axis labels
    for (let t = 0; t <= 4; t += 1) {
      const pv = pLo + ((pHi - pLo) * t) / 4;
      const y = yPrice(pv);
      svg.append(svgEl('line', { x1: padL, y1: y.toFixed(1), x2: W - padR, y2: y.toFixed(1), stroke: 'var(--color-border)', 'stroke-width': 0.7, opacity: '0.45' }));
      const lbl = svgEl('text', { x: W - padR + 5, y: (y + 3).toFixed(1), 'font-size': 10, fill: 'var(--color-muted-foreground)' });
      lbl.textContent = Math.round(pv).toLocaleString('id-ID');
      svg.append(lbl);
    }

    // Bottom Dominance Ribbon (aligned slot-for-slot with bars!)
    const domPalette = {
      FOREIGN: { fill: 'var(--dom-foreign-bg)', stroke: 'var(--dom-foreign)', ink: 'var(--dom-foreign-ink)' },
      DOMESTIC: { fill: 'var(--dom-domestic-bg)', stroke: 'var(--dom-domestic)', ink: 'var(--dom-domestic-ink)' },
      NETRAL: { fill: 'var(--dom-netral-bg)', stroke: 'var(--dom-netral)', ink: 'var(--dom-netral-ink)' },
      UNAVAILABLE: { fill: 'transparent', stroke: 'var(--color-border)', ink: 'var(--color-muted-foreground)' },
    };
    model.domSpans.forEach((sp) => {
      const sx = padL + sp.startIdx * slotW + 0.5;
      const sw = Math.max(3, sp.count * slotW - 1);
      const pal = domPalette[sp.regime] || domPalette.UNAVAILABLE;
      svg.append(svgEl('rect', {
        x: sx.toFixed(1),
        y: domTop,
        width: sw.toFixed(1),
        height: domH,
        rx: 3,
        fill: pal.fill,
        stroke: pal.stroke,
        'stroke-width': 0.9,
        'stroke-dasharray': sp.regime === 'UNAVAILABLE' ? '3 2' : null,
      }));
      const txt = sp.regime === 'UNAVAILABLE' ? (sw >= 22 ? '—' : '') : sw >= 56 ? sp.regime : sw >= 28 ? (sp.regime === 'FOREIGN' ? 'FOR' : sp.regime === 'DOMESTIC' ? 'DOM' : 'NET') : sw >= 14 ? sp.regime[0] : '';
      if (txt) {
        const te = svgEl('text', { x: (sx + sw / 2).toFixed(1), y: domTop + 14.5, 'text-anchor': 'middle', 'font-size': 9.5, fill: pal.ink, class: 'cal-dom-label' });
        te.textContent = txt;
        svg.append(te);
      }
    });

    // Hit slots + Candles + Volume
    const hits = [];
    const updateReadout = (idx) => {
      const b = bars[idx] || bars[bars.length - 1];
      if (!b) return;
      const badgeCls = b.regime === 'FOREIGN' ? 'foreign' : b.regime === 'DOMESTIC' ? 'domestic' : b.regime === 'NETRAL' ? 'netral' : 'unavailable';
      const nodes = [
        el('strong', b.date),
        el('span', b.regime, `dom-pill ${badgeCls}`),
        document.createTextNode(`O ${fmtPrice(b.open)} · H ${fmtPrice(b.high)} · L ${fmtPrice(b.low)} · C `),
        el('strong', fmtPrice(b.close), b.close >= b.open ? 'positive' : 'negative'),
        el('span', `· Vol ${(b.volume / 1e6).toFixed(1)}jt`, 'desk-muted'),
      ];
      if (b.foreignNet != null) {
        nodes.push(document.createTextNode(' · Asing: '), el('strong', fmtIDR(b.foreignNet), b.foreignNet >= 0 ? 'positive' : 'negative'));
      }
      if (overlays.length) {
        for (const ov of overlays) {
          const match = [...ov.pts].reverse().find((p) => p.idx <= b.idx);
          if (match) nodes.push(el('span', `· ${ov.code}: ${fmtIDR(match.cum)}`, 'desk-muted'));
        }
      }
      readoutBar.replaceChildren(...nodes);
    };

    bars.forEach((b, idx) => {
      const cx = padL + idx * slotW + slotW / 2;
      const up = b.close >= b.open;
      const col = up ? 'var(--flow-buy)' : 'var(--flow-sell)';

      const g = svgEl('g', { class: 'cal-bar-hit', tabindex: '0', role: 'button', 'aria-label': `${b.date} Close ${b.close} Dominasi ${b.regime}` });
      const hl = svgEl('rect', {
        x: (padL + idx * slotW).toFixed(1),
        y: priceTop,
        width: slotW.toFixed(1),
        height: domTop + domH - priceTop,
        fill: 'var(--color-foreground)',
        opacity: idx === activeIdx ? '0.07' : '0',
      });
      g.append(hl);

      // Wick & Body
      const yh = yPrice(b.high);
      const yl = yPrice(b.low);
      const yo = yPrice(b.open);
      const yc = yPrice(b.close);
      g.append(svgEl('line', { x1: cx.toFixed(1), y1: yh.toFixed(1), x2: cx.toFixed(1), y2: yl.toFixed(1), stroke: col, 'stroke-width': 1.2 }));
      g.append(svgEl('rect', {
        x: (cx - candleW / 2).toFixed(1),
        y: Math.min(yo, yc).toFixed(1),
        width: candleW.toFixed(1),
        height: Math.max(1.8, Math.abs(yc - yo)).toFixed(1),
        fill: col,
        rx: 0.8,
      }));

      // Volume Bar
      const vh = Math.max(1.5, (b.volume / Math.max(1, model.maxVol)) * volH);
      g.append(svgEl('rect', {
        x: (cx - candleW / 2).toFixed(1),
        y: (volTop + volH - vh).toFixed(1),
        width: candleW.toFixed(1),
        height: vh.toFixed(1),
        fill: col,
        opacity: '0.45',
      }));

      if (idx === 0 || idx === Math.floor(bars.length / 2) || idx === bars.length - 1) {
        const dtTxt = svgEl('text', { x: cx.toFixed(1), y: H - 6, 'text-anchor': idx === 0 ? 'start' : idx === bars.length - 1 ? 'end' : 'middle', 'font-size': 10.5, fill: 'var(--color-muted-foreground)' });
        dtTxt.textContent = b.date.slice(5);
        g.append(dtTxt);
      }

      const activate = () => {
        activeIdx = idx;
        hits.forEach((h, j) => h.setAttribute('opacity', j === activeIdx ? '0.07' : '0'));
        updateReadout(idx);
      };
      g.addEventListener('pointerenter', activate);
      g.addEventListener('click', activate);
      g.addEventListener('focus', activate);
      hits.push(hl);
      svg.append(g);
    });

    // Stepped Broker Overlay Lines (scaled to min..max of overlays in priceTop..priceTop+priceH)
    if (overlays.length) {
      const allCums = overlays.flatMap((o) => o.pts.map((p) => p.cum));
      const cMin = Math.min(...allCums);
      const cMax = Math.max(...allCums);
      const yCum = (v) => (cMax === cMin ? priceTop + priceH / 2 : priceTop + 14 + (1 - (v - cMin) / (cMax - cMin)) * (priceH - 28));
      overlays.forEach((ov, oIdx) => {
        if (ov.pts.length < 2) return;
        const coords = ov.pts.map((pt) => `${(padL + pt.idx * slotW + slotW / 2).toFixed(1)},${yCum(pt.cum).toFixed(1)}`).join(' ');
        svg.append(svgEl('polyline', {
          fill: 'none',
          stroke: ov.isCombined ? '#06b6d4' : OVERLAY_COLORS[oIdx % OVERLAY_COLORS.length],
          'stroke-width': ov.isCombined ? 2.5 : 1.8,
          points: coords,
        }));
      });
    }

    chartWrap.replaceChildren(svg);
    if (liveError) {
      readoutBar.replaceChildren(el('span', liveError, 'desk-muted'));
    } else {
      updateReadout(activeIdx);
    }

    // Right Sidebar: NET AKUMULASI, NET DISTRIBUSI, RITEL 20D, FOREIGN 20D, OWNER
    sideCol.replaceChildren();
    const renderBrokerList = (title, list) => {
      const card = el('div', null, 'cbf-side-card');
      card.append(el('div', title, 'cbf-side-title'));
      if (!list.length) {
        card.append(el('span', 'Belum ada broker tercatat.', 'desk-muted'));
        return card;
      }
      for (const b of list) {
        const isSelected = activeBrokers.includes(b.code);
        const isHidden = hiddenBrokers.has(b.code);
        const bm = getBrokerMeta(b.code);
        const row = el('div', null, `cbf-broker-row${isSelected ? ' is-active' : ''}`);
        const badge = el('span', null, `brk-pill ${bm.colorClass}`);
        badge.title = bm.tooltip;
        const dot = el('i', null, 'brk-dot');
        dot.setAttribute('aria-hidden', 'true');
        const suf = b.orig === 'foreign' ? '-F' : b.orig === 'bumn' ? '-G' : '-D';
        badge.append(dot, document.createTextNode(`${b.code}${suf}`));

        const valEl = el('span', fmtIDR(b.netTotal).replace('Rp ', 'Rp'), b.netTotal >= 0 ? 'positive' : 'negative');
        valEl.style.marginLeft = 'auto';

        const eyeBtn = el('button', isHidden ? '◌' : '👁', 'cbf-brk-btn');
        eyeBtn.type = 'button';
        eyeBtn.title = isSelected ? (isHidden ? 'Tampilkan garis' : 'Sembunyikan garis') : 'Tampilkan di chart';
        eyeBtn.setAttribute('aria-pressed', String(isSelected && !isHidden));
        eyeBtn.addEventListener('click', () => {
          if (!activeBrokers.includes(b.code)) {
            activeBrokers.push(b.code);
            hiddenBrokers.delete(b.code);
          } else if (hiddenBrokers.has(b.code)) {
            hiddenBrokers.delete(b.code);
          } else {
            hiddenBrokers.add(b.code);
          }
          renderAll();
        });

        row.append(badge, valEl, eyeBtn);
        if (isSelected) {
          const rmBtn = el('button', '×', 'cbf-brk-btn');
          rmBtn.type = 'button';
          rmBtn.title = 'Hapus dari overlay';
          rmBtn.addEventListener('click', () => {
            activeBrokers = activeBrokers.filter((c) => c !== b.code);
            hiddenBrokers.delete(b.code);
            renderAll();
          });
          row.append(rmBtn);
        }
        card.append(row);
      }
      return card;
    };

    const accList = availBrokers.filter((b) => b.netTotal > 0).slice(0, 4);
    const distList = [...availBrokers].filter((b) => b.netTotal < 0).sort((a, b) => a.netTotal - b.netTotal).slice(0, 4);
    sideCol.append(renderBrokerList('NET AKUMULASI', accList), renderBrokerList('NET DISTRIBUSI', distList));

    // Mini 20D Flow Histograms: RITEL/DOMESTIK & FOREIGN
    const tail20 = candles.slice(-20);
    const fVals = tail20.map((c) => (typeof c[6] === 'number' ? c[6] : null));
    const dVals = fVals.map((v) => (v == null ? null : -v));
    const renderMiniCard = (lbl, vals, colorPos, colorNeg) => {
      const valid = vals.filter((v) => v != null);
      const tot = valid.reduce((a, b) => a + b, 0);
      const card = el('div', null, 'cbf-side-card');
      const hd = el('div', null, 'cbf-side-title');
      hd.append(el('span', `${lbl} (${valid.length}D)`), el('strong', valid.length ? fmtIDR(tot) : '—', tot >= 0 ? 'positive' : 'negative'));
      card.append(hd);
      if (valid.length) {
        const mw = 220;
        const mh = 42;
        const maxA = Math.max(1, ...valid.map((v) => Math.abs(v)));
        const sl = mw / vals.length;
        const mSvg = svgEl('svg', { viewBox: `0 0 ${mw} ${mh}`, class: 'cbf-mini-svg', role: 'img', 'aria-label': `Aliran harian ${lbl}` });
        mSvg.append(svgEl('line', { x1: 0, y1: mh / 2, x2: mw, y2: mh / 2, stroke: 'var(--color-border)', 'stroke-width': 0.8 }));
        vals.forEach((v, i) => {
          if (v == null) return;
          const bh = Math.max(2, (Math.abs(v) / maxA) * (mh / 2 - 2));
          mSvg.append(svgEl('rect', { x: (i * sl + 1).toFixed(1), y: (v >= 0 ? mh / 2 - bh : mh / 2).toFixed(1), width: Math.max(2, sl - 2).toFixed(1), height: bh.toFixed(1), rx: 1, fill: v >= 0 ? colorPos : colorNeg }));
        });
        card.append(mSvg);
      }
      return card;
    };
    sideCol.append(
      renderMiniCard('DOMESTIK / RITEL', dVals, 'var(--flow-buy)', 'var(--flow-sell)'),
      renderMiniCard('FOREIGN', fVals, 'var(--dom-foreign)', 'var(--brk-foreign)'),
    );

    const owCard = el('div', null, 'cbf-side-card');
    owCard.append(el('div', 'OWNER / ANCHOR 21D', 'cbf-side-title'));
    owCard.append(el('p', meta.ownerBrokers?.length ? `Anchor terpantau: ${meta.ownerBrokers.join(', ')} (klik Owner untuk plot di chart).` : 'Belum ada anchor terkonfirmasi 21D; data kepemilikan KSEI bersifat opsional.', 'desk-muted'));
    sideCol.append(owCard);
  };

  renderAll();
  return panel('Chart & Arus Broker', { tag: 'FAKTA', hint: `${candles.length} sesi OHLCV · Candlestick + Overlay Broker + Dominasi` }, metaRow, grid);
}

function brokerPnlSection(ticker, bundle) {
  const pnl = bundle?.pnl;
  const winKeys = Object.keys(pnl?.windows || {});
  if (!winKeys.length) return null;

  let activeWin = winKeys.includes('5D') ? '5D' : winKeys[0];
  let originFilter = 'ALL';
  let subTab = 'leaderboard'; // 'leaderboard' | 'active' | 'bubble'
  let aiText = '';

  const controls = el('div', null, 'cal-controls');
  const winSeg = el('div', null, 'cal-seg');
  const origSeg = el('div', null, 'cal-seg');
  const tabSeg = el('div', null, 'cal-seg');
  const aiBtn = el('button', 'Analisa AI Broker P/L', 'memo-copy-btn');
  aiBtn.type = 'button';
  controls.append(winSeg, origSeg, tabSeg, aiBtn);

  const bodyHost = el('div');
  const aiHost = el('div');

  const renderPnl = () => {
    winSeg.replaceChildren(...winKeys.map((wk) => {
      const btn = el('button', wk);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(activeWin === wk));
      btn.addEventListener('click', () => { activeWin = wk; renderPnl(); });
      return btn;
    }));
    origSeg.replaceChildren(...[['ALL', 'Semua'], ['FOREIGN', 'Asing'], ['DOMESTIC', 'Lokal/BUMN']].map(([k, lbl]) => {
      const btn = el('button', lbl);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(originFilter === k));
      btn.addEventListener('click', () => { originFilter = k; renderPnl(); });
      return btn;
    }));
    tabSeg.replaceChildren(...[['leaderboard', 'P/L Leaderboard'], ['active', 'Aktivitas Broker'], ['bubble', 'Bubble Chart']].map(([k, lbl]) => {
      const btn = el('button', lbl);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(subTab === k));
      btn.addEventListener('click', () => { subTab = k; renderPnl(); });
      return btn;
    }));

    const wObj = pnl.windows[activeWin];
    const { profit, loss, active } = filterPnlRows(wObj, originFilter);
    const metaNote = el('p', `Jendela ${wObj.sessions} sesi (${wObj.startDate || '—'} s.d ${wObj.endDate || '—'}) · Close ${fmtPrice(pnl.lastClose)} · ${wObj.brokerCount} broker tercatat.`, 'desk-muted');

    if (subTab === 'leaderboard') {
      const makeTable = (rows, title, emptyMsg) => {
        const box = el('div', null, 'cbf-side-card');
        box.append(el('h3', title, 'cbf-side-title'));
        if (!rows.length) {
          box.append(el('p', emptyMsg, 'desk-muted'));
          return box;
        }
        const wrap = el('div', null, 'calendar-scroll');
        const tbl = el('table', null, 'calendar');
        const hd = tbl.createTHead().insertRow();
        for (const h of ['Broker', 'Net Lot', 'Avg Beli/Jual', 'Realized P/L', 'Floating P/L', 'Total P/L']) {
          const th = el('th', h);
          th.scope = 'col';
          hd.append(th);
        }
        const tb = tbl.createTBody();
        for (const r of rows) {
          const tr = tb.insertRow();
          const bm = getBrokerMeta(r.code);
          const td0 = tr.insertCell();
          const pill = el('span', null, `brk-pill ${bm.colorClass}`);
          pill.title = bm.tooltip;
          const dot = el('i', null, 'brk-dot');
          dot.setAttribute('aria-hidden', 'true');
          pill.append(dot, document.createTextNode(r.code));
          td0.append(pill);
          tr.insertCell().textContent = fmtLot(r.netLot);
          tr.insertCell().textContent = `${fmtPrice(r.avgBuy)} / ${fmtPrice(r.avgSell)}`;
          const tdR = tr.insertCell();
          tdR.textContent = r.realizedPnl == null ? '—' : fmtIDR(r.realizedPnl);
          tdR.className = (r.realizedPnl ?? 0) > 0 ? 'positive' : (r.realizedPnl ?? 0) < 0 ? 'negative' : 'desk-muted';
          const tdF = tr.insertCell();
          tdF.textContent = r.floatingPnl == null ? '—' : fmtIDR(r.floatingPnl);
          tdF.className = (r.floatingPnl ?? 0) > 0 ? 'positive' : (r.floatingPnl ?? 0) < 0 ? 'negative' : 'desk-muted';
          const tdT = tr.insertCell();
          tdT.textContent = r.totalPnl == null ? '—' : fmtIDR(r.totalPnl);
          tdT.className = (r.totalPnl ?? 0) > 0 ? 'positive' : (r.totalPnl ?? 0) < 0 ? 'negative' : 'desk-muted';
        }
        wrap.append(tbl);
        box.append(wrap);
        return box;
      };
      const split = el('div', null, 'pnl-split');
      split.append(
        makeTable(profit, 'Top P/L Untung (Realized + Floating)', 'Tidak ada broker profit pada filter ini.'),
        makeTable(loss, 'Top P/L Rugi (Realized + Floating)', 'Tidak ada broker rugi pada filter ini.'),
      );
      bodyHost.replaceChildren(metaNote, split);
    } else if (subTab === 'active') {
      const wrap = el('div', null, 'calendar-scroll');
      const tbl = el('table', null, 'calendar');
      const hd = tbl.createTHead().insertRow();
      for (const h of ['Broker', 'Gross Turnover', 'Net Value', 'Kemurnian', 'Jarak Harga vs Cost', 'Total P/L']) {
        const th = el('th', h);
        th.scope = 'col';
        hd.append(th);
      }
      const tb = tbl.createTBody();
      for (const r of active) {
        const tr = tb.insertRow();
        const bm = getBrokerMeta(r.code);
        const td0 = tr.insertCell();
        const pill = el('span', null, `brk-pill ${bm.colorClass}`);
        pill.title = bm.tooltip;
        const dot = el('i', null, 'brk-dot');
        dot.setAttribute('aria-hidden', 'true');
        pill.append(dot, document.createTextNode(`${r.code} (${bm.categoryLabel})`));
        td0.append(pill);
        tr.insertCell().textContent = fmtIDR(r.grossVal);
        const tdN = tr.insertCell();
        tdN.textContent = fmtIDR(r.netVal);
        tdN.className = r.netVal >= 0 ? 'positive' : 'negative';
        tr.insertCell().textContent = r.purityPct != null ? `${r.purityPct}%` : '—';
        tr.insertCell().textContent = r.distFromCostPct != null ? `${r.distFromCostPct > 0 ? '+' : ''}${r.distFromCostPct}%` : '—';
        const tdP = tr.insertCell();
        tdP.textContent = r.totalPnl == null ? '—' : fmtIDR(r.totalPnl);
        tdP.className = (r.totalPnl ?? 0) > 0 ? 'positive' : (r.totalPnl ?? 0) < 0 ? 'negative' : 'desk-muted';
      }
      wrap.append(tbl);
      bodyHost.replaceChildren(metaNote, wrap);
    } else {
      // SVG Bubble Chart: X = distFromCostPct, Y = netVal, Size = grossVal
      const pts = active.filter((r) => typeof r.distFromCostPct === 'number' && typeof r.netVal === 'number');
      if (!pts.length) {
        bodyHost.replaceChildren(metaNote, el('p', 'Data posisi cost vs harga belum cukup untuk Bubble Chart.', 'desk-muted'));
        return;
      }
      const W = 720;
      const H = 280;
      const padL = 56;
      const padR = 32;
      const padT = 26;
      const padB = 38;
      const xVals = pts.map((p) => p.distFromCostPct);
      const rawMinX = Math.min(0, ...xVals);
      const rawMaxX = Math.max(0, ...xVals);
      const spanX = Math.max(1.5, rawMaxX - rawMinX);
      const padX = Math.max(0.6, spanX * 0.16);
      const minX = rawMinX - padX;
      const maxX = rawMaxX + padX;
      const maxAbsY = Math.max(1, ...pts.map((p) => Math.abs(p.netVal)));
      const maxG = Math.max(1, ...pts.map((p) => p.grossVal || 1));
      const xOf = (v) => padL + ((v - minX) / Math.max(0.1, maxX - minX)) * (W - padL - padR);
      const midY = padT + (H - padT - padB) / 2;
      const yOf = (v) => midY - (v / maxAbsY) * ((H - padT - padB) / 2 - 18);

      const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'pnl-bubble-svg', role: 'img', 'aria-label': `Bubble chart broker ${ticker}` });
      svg.append(
        svgEl('line', { x1: padL, y1: midY, x2: W - padR, y2: midY, stroke: 'var(--color-border)', 'stroke-dasharray': '4 3' }),
        svgEl('line', { x1: xOf(0).toFixed(1), y1: padT, x2: xOf(0).toFixed(1), y2: H - padB, stroke: 'var(--color-border)', 'stroke-dasharray': '4 3' }),
      );
      const xTitle = svgEl('text', { x: W / 2, y: H - 8, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--color-muted-foreground)' });
      xTitle.textContent = `Jarak Harga Close vs Avg Cost Broker (${minX.toFixed(1)}% s.d ${maxX.toFixed(1)}%) — Kiri = Underwater · Kanan = Profit`;
      svg.append(xTitle);

      // Render circles first, then crisp broker labels on top
      const circleLayer = svgEl('g');
      const labelLayer = svgEl('g');
      const placedLabels = [];
      for (const p of pts) {
        const cx = xOf(p.distFromCostPct);
        const cy = yOf(p.netVal);
        const r = 7 + Math.sqrt((p.grossVal || 1) / maxG) * 16;
        const fill = p.origin === 'foreign' ? 'var(--brk-foreign)' : p.origin === 'bumn' ? 'var(--brk-bumn)' : 'var(--brk-local)';
        const cEl = svgEl('circle', { cx: cx.toFixed(1), cy: cy.toFixed(1), r: r.toFixed(1), fill, 'fill-opacity': '0.30', stroke: fill, 'stroke-width': 1.5 });
        const title = svgEl('title');
        title.textContent = `${p.code}: Net ${fmtIDR(p.netVal)} · Turnover ${fmtIDR(p.grossVal)} · Jarak Cost ${p.distFromCostPct}%`;
        cEl.append(title);
        circleLayer.append(cEl);

        let lx = cx;
        let ly = cy + 3.5;
        const offsets = [[0, 3.5], [0, -r - 4], [0, r + 11], [r + 12, 3.5], [-r - 12, 3.5], [r + 10, -r], [-r - 10, r + 9]];
        for (const [dx, dy] of offsets) {
          const tx = Math.max(padL + 12, Math.min(W - padR - 12, cx + dx));
          const ty = Math.max(padT + 10, Math.min(H - padB - 4, cy + dy));
          const clash = placedLabels.some((o) => Math.abs(o.x - tx) < 24 && Math.abs(o.y - ty) < 12);
          if (!clash) {
            lx = tx;
            ly = ty;
            break;
          }
        }
        placedLabels.push({ x: lx, y: ly });
        const lbl = svgEl('text', { x: lx.toFixed(1), y: ly.toFixed(1), 'text-anchor': 'middle', 'font-size': 9.5, 'font-weight': 700, fill: 'var(--color-foreground)' });
        lbl.textContent = p.code;
        labelLayer.append(lbl);
      }
      svg.append(circleLayer, labelLayer);
      const wrap = el('div', null, 'cal-chart-wrap');
      wrap.append(svg);
      bodyHost.replaceChildren(metaNote, wrap);
    }

    if (aiText) {
      const box = el('div', null, 'cbf-side-card');
      box.style.marginTop = '10px';
      renderAiMarkdown(box, aiText);
      aiHost.replaceChildren(box);
    }
  };

  aiBtn.addEventListener('click', async () => {
    aiBtn.disabled = true;
    aiBtn.textContent = 'Menganalisa P/L…';
    try {
      const res = await requestAiAnalysis({
        endpointPayload: {
          mode: 'broker-pnl',
          ticker,
          dataAsOf: brokerPnlPayload?.dataAsOf || null,
          pnl,
        },
        cacheKey: `broker-pnl|${ticker}|${brokerPnlPayload?.dataAsOf || ''}|${activeWin}`,
        headerLabel: `${ticker} · Broker P/L (${brokerPnlPayload?.dataAsOf || '—'})`,
      });
      aiText = res.text;
      renderPnl();
    } catch (e) {
      aiText = `Gagal memuat analisa AI P/L: ${e.message}`;
      renderPnl();
    } finally {
      aiBtn.disabled = false;
      aiBtn.textContent = 'Analisa AI Broker P/L';
    }
  });

  renderPnl();
  return panel('Posisi & P/L Broker', { tag: 'ESTIMASI', hint: 'Realized P/L · Floating P/L · Aktivitas · Bubble' }, controls, bodyHost, aiHost);
}

function bandarmologyGlossarySection() {
  const det = el('details', null, 'glossary');
  det.append(el('summary', 'Panduan Bandarmology 101: Pita Dominasi, Ilusi Kode Broker & Anti-Jebakan'));
  const dl = el('dl');
  const entries = [
    ['Dominasi FOREIGN / DOMESTIC / NETRAL', 'Mengukur pihak yang arus bersihnya paling selaras dengan perputaran transaksi harian (ambang ±5% turnover). Dominasi bersifat historis per rentang waktu dan dapat bergeser antar periode.'],
    ['Foreign Flow Kumulatif × Harga', 'Aktivitas 1 hari terlalu berisik; mode Asing Net (Pasar) mengakumulasi net buy/sell dari waktu ke waktu untuk dibaca bersama grafik harga dan regime dominasi.'],
    ['Ilusi Kode Broker (-F vs -D)', 'Satu kode broker (mis. AK) hanyalah perantara yang bisa dipakai pihak Foreign dan Domestic sekaligus. Warna Lokal/BUMN/Asing menandai kategori institusi broker, bukan identitas pemilik dana akhir.'],
    ['Jebakan Mark Up & Mark Down', 'Mark Up = harga ditarik naik di tengah distribusi untuk memancing FOMO; Mark Down = harga ditekan di fase akumulasi untuk memancing cut loss. Semua tetap tunduk pada gerbang Trigger & Stop Loss.'],
    ['Batas Cakupan Data', 'Data saat ini belum memuat komposisi kepemilikan 9 tipe investor / keterbukaan ≥ 1% OJK maupun penyesuaian aksi korporasi penuh (selain riwayat dividen).'],
  ];
  for (const [term, desc] of entries) {
    dl.append(el('dt', term), el('dd', desc));
  }
  det.append(dl);
  return det;
}

function renderDecision(d) {
    activeTicker = d.ticker;
    const stampDate = $('stamp-date');
    const sideAsof = $('side-asof');
    const stampEl = $('stamp');
    const ageDays = Number.isFinite(Date.parse(d.data_as_of)) ? (Date.now() - Date.parse(d.data_as_of)) / 86400000 : 0;
    const isStale = d.data_quality_status === 'stale' || ageDays > 7;
    const isPartial = d.data_quality_status === 'partial';
    const isInsufficient = d.data_quality_status === 'insufficient';

    stampDate.textContent = isStale ? `${d.data_as_of} · Histori` : d.data_as_of;
    sideAsof.textContent = `Data ${d.data_as_of}${isStale ? ' (histori)' : ''}`;
    stampEl.classList.toggle('is-stale', isStale);

    const decisionLabel = DECISION_LABELS[d.decision] ?? d.decision;
    const phaseLabel = PHASE_LABELS[d.phase] ?? d.phase;
    const flowLabel = FLOW_LABELS[d.flow] ?? d.flow;

    activePill.textContent = `${d.ticker} · Rating ${d.rating} (${decisionLabel})`;
    for (const btn of quadGrid.querySelectorAll('.quad-ticker')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.ticker === d.ticker));
    }

    const stock = el('section', null, 'kpis k5');
    const kpiItems = [
      ['Emiten', d.ticker, `Close ${fmtPrice(d.fact?.lastClose)} · ${d.fact?.lastSession || d.data_as_of}`],
      ['Rating', d.rating, decisionLabel],
      ['Kualitas data', d.data_quality_status?.toUpperCase(), `${d.number_of_sessions} sesi · ${d.data_as_of}`],
      ['Fase & Flow', phaseLabel, `Flow: ${flowLabel}`],
      ['Skor audit', d.score?.total == null ? '—' : `${d.score.total}/${d.score.max}`, `Teruji ${d.score?.assessedMax ?? 0}/${d.score?.max ?? 10} · Bukan sinyal`],
    ];
    for (const [label, value, foot] of kpiItems) {
      const cell = el('div', null, 'kpi');
      cell.append(
        el('div', label, 'kpi-label'),
        el('div', scalar(value), label === 'Emiten' ? 'kpi-value' : 'kpi-value plain'),
        el('div', scalar(foot), 'kpi-foot'),
      );
      stock.append(cell);
    }

    const scoreRows = Object.entries(d.score?.components || {}).map(([name, comp]) => [
      name,
      `${comp.points == null ? '—' : comp.points}/${comp.max} (${comp.status})`,
    ]);

    const basisPanel = panel(
      'Dasar fakta, estimasi & audit skor',
      { tag: 'FAKTA' },
      fields([
        ['Sumber data', d.source],
        ['Rentang sesi', d.date_range?.start ? `${d.date_range.start} → ${d.date_range.end} (${d.number_of_sessions} sesi)` : '—'],
        ['Net asing klien 5 sesi (FAKTA)', fmtIDR(d.fact?.foreignClientNetValue5)],
        ['Return IHSG 5 sesi (FAKTA)', d.fact?.ihsgReturnAcross5Sessions != null ? fmtPct(d.fact.ihsgReturnAcross5Sessions * 100) : '—'],
        ['Broker inti & Net cost (ESTIMASI)', d.estimate?.coreBroker ? `${d.estimate.coreBroker} · ${fmtPrice(d.estimate.netCost21)} (jendela ${d.estimate.netCostWindow || '—'} sesi)` : '—'],
        ...scoreRows,
      ]),
    );

    const l2Entry = layer2Payload?.byTicker?.[d.ticker] || null;
    const intelItem = bandarIntelByTicker.get(d.ticker) || null;
    const brokerBundle = brokerPnlPayload?.tickers?.[d.ticker] || null;
    const sources = layer2Payload?.sources || {};
    const boot = l2Entry?.bootstrapStatus;

    const chartNode = candlestickBrokerChartSection(d.ticker, brokerBundle, d.calendar);
    const pnlNode = brokerPnlSection(d.ticker, brokerBundle);

    const pulseWin = intelItem?.flowPulse?.windowsIdr || {};
    const divWrap = el('section', null, 'panel sec cockpit-flow-card');
    const divHead = el('div', null, 'panel-head');
    divHead.append(el('h2', `Arus Bersih Multi-Sesi (${d.ticker})`), el('span', 'FAKTA', 'badge is-fakta'));
    const divBody = el('div', null, 'panel-body');
    const winChartHtml = renderWindowDivergingBars([
      { label: '5D', value: typeof pulseWin['5'] === 'number' ? pulseWin['5'] : null, unit: 'idr', note: '5 sesi' },
      { label: '10D', value: typeof pulseWin['10'] === 'number' ? pulseWin['10'] : null, unit: 'idr', note: '10 sesi' },
      { label: '21D', value: typeof pulseWin['21'] === 'number' ? pulseWin['21'] : null, unit: 'idr', note: '21 sesi' },
      { label: '63D', value: typeof pulseWin['63'] === 'number' ? pulseWin['63'] : null, unit: 'idr', note: '63 sesi' },
    ]);
    divBody.innerHTML = winChartHtml
      ? `${winChartHtml}<p class="desk-muted" style="margin:10px 0 0;font-size:12px">Skala sejajar dari sumbu nol. Hijau = net beli, merah = net jual, arsir = data belum cukup.</p>`
      : '<p class="desk-muted">Data jendela multi-sesi belum tersedia untuk emiten ini.</p>';
    divWrap.append(divHead, divBody);

    const topPair = el('div', null, 'cockpit-top-pair');
    topPair.append(unifiedPriceMapSection(d, intelItem), divWrap);

    const roadmapPanel = el('section', null, 'panel sec');
    const rmHead = el('div', null, 'panel-head');
    rmHead.append(el('h2', 'Cakupan Sumber Data & Batasan Saat Ini'), el('span', 'FAKTA', 'badge is-fakta'));
    const rmBody = el('div', null, 'panel-body');
    const rmList = el('ul', null, 'content-list');
    [
      `Rekonsiliasi "Histori Singkat": Smart Money (Radar) memakai batas <10 sesi flow, sedangkan Intel Bandar memakai batas <17/21 sesi. Perbedaan jumlah berasal dari dua jendela berbeda, bukan salah hitung.`,
      `Cutoff campuran jujur: harga & broker summary diperbarui lebih dulu dari data Tick/Order Book/Fundamental; perhatikan pil peringatan di header sebelum mengambil kesimpulan.`,
      `Celah data eksternal (belum tersedia di feed saat ini): pemisahan broker -F / -D per sesi, komposisi 9 tipe investor & keterbukaan kepemilikan ≥1% OJK/KSEI, serta validasi walk-forward out-of-sample jangka panjang.`,
    ].forEach((txt) => rmList.append(el('li', txt)));
    rmBody.append(rmList);
    roadmapPanel.append(rmHead, rmBody);

    reportEl.replaceChildren(
      stock,
      confluenceSummarySection(d, intelItem, l2Entry, sources),
      ...buildDecisionTabs({
        ringkasan: [
          flowDecisionSection(d),
          topPair,
          ...(chartNode ? [chartNode] : []),
          planSection(d, isStale),
          evidenceRiskSection(d),
          aiAnalystSection(d, isStale, l2Entry, intelItem),
          fold(deterministicMemoSection(d, intelItem, l2Entry, sources), 'Memo ringkas otomatis', false),
        ],
        grafik: [
          ...(pnlNode ? [pnlNode] : []),
          brokerCalendarSection(d.calendar),
          fold(campaignsSection(d.campaigns), 'Bandingkan jendela 5 / 10 / 21 / 63 sesi', true),
        ],
        orderbook: [
          layer2ContextSection(d.ticker, l2Entry, sources),
        ],
        audit: [
          basisPanel,
          roadmapPanel,
          bandarmologyGlossarySection(),
        ],
      }),
    );

    if (isStale) {
      setStatus(`Snapshot ${d.ticker} kedaluwarsa (data per ${d.data_as_of}). Hanya untuk audit histori — bukan sinyal atau setup aktif.`, 'warn');
    } else if (isInsufficient) {
      const bootNote = boot?.isBootstrapping ? ` (Histori singkat ${boot.observedFlowSessions}/${boot.requiredFlowSessions} sesi flow)` : '';
      setStatus(`Data ${d.ticker} belum mencukupi (${d.number_of_sessions} sesi harga teramati${bootNote}). Rating otomatis ditahan di D.`, 'warn');
    } else if (isPartial) {
      setStatus(`Cakupan ${d.ticker} bersifat parsial (<63 sesi atau ada gap). Periksa catatan peringatan sebelum evaluasi.`, 'info');
    } else {
      setStatus('');
    }
  }

  function renderDynamicTicker(ticker, l2Entry) {
    activeTicker = ticker;
    const sources = layer2Payload?.sources || {};
    const asOf = sources.eodDate || layer2Payload?.dataAsOf || null;
    const asOfLabel = asOf || '—';
    const stampDate = $('stamp-date');
    const sideAsof = $('side-asof');
    const stampEl = $('stamp');
    if (stampDate) stampDate.textContent = asOfLabel;
    if (sideAsof) sideAsof.textContent = asOf ? `EOD ${asOf} (Radar Dinamis)` : 'EOD — (Radar Dinamis)';
    stampEl?.classList.remove('is-stale');

    const sense = l2Entry?.sensing || {};
    const boot = l2Entry?.bootstrapStatus || {};
    activePill.textContent = `${ticker} · Radar Dinamis (Histori Singkat)`;
    for (const btn of quadGrid.querySelectorAll('.quad-ticker')) {
      btn.setAttribute('aria-pressed', 'false');
    }

    const stock = el('section', null, 'kpis k5');
    const kpis = [
      ['Emiten', ticker, 'Kandidat Radar · Histori Singkat'],
      ['Rating', '—', 'Belum cukup sesi evaluasi'],
      ['Histori Singkat', `${boot.observedFlowSessions ?? 0}/${boot.requiredFlowSessions ?? 10}`, 'Sesi broker flow'],
      ['Sensing Awal', sense.sensingScore != null ? `${sense.sensingScore}/100` : '—', sense.sensingTag || 'NEUTRAL'],
      ['Cut-off Data', asOfLabel, `Tick ${sources.tickDate || '—'}`],
    ];
    for (const [label, value, foot] of kpis) {
      const cell = el('div', null, 'kpi');
      cell.append(
        el('div', label, 'kpi-label'),
        el('div', scalar(value), label === 'Emiten' ? 'kpi-value' : 'kpi-value plain'),
        el('div', scalar(foot), 'kpi-foot'),
      );
      stock.append(cell);
    }

    const synthDecision = {
      ticker,
      rulesVersion: '1.0.0',
      data_as_of: asOf,
      data_quality_status: 'insufficient',
      number_of_sessions: boot.priceSessions || 0,
      rating: 'D',
      decision: 'WAIT_AND_SEE',
      flow: 'noise',
      phase: 'unclassified',
      score: { total: null, max: 10, assessedMax: 0, components: {} },
      fact: { ticker, lastClose: null, lastSession: asOf },
      estimate: {},
      opinion: { phaseEvidence: sense.sensingReasons || [], phaseCounterEvidence: [] },
      pipeline: [],
      risk: {},
      tradingPlan: null,
      whyNotBuyNow: `Emiten ${ticker} masih dalam tahap pengumpulan histori (${boot.observedFlowSessions ?? 0}/${boot.requiredFlowSessions ?? 10} sesi flow) sehingga belum memiliki evaluasi rencana penuh.`,
      requiredConfirmation: ['Lengkapi histori minimal 10 sesi transaksi broker.'],
      invalidationConditions: [],
      nextReviewTrigger: 'Setelah pembaruan data harian berikutnya.',
      warnings: l2Entry?.warnings || [],
      campaigns: [],
    };

    const intelItem = bandarIntelByTicker.get(ticker) || null;
    const brokerBundle = brokerPnlPayload?.tickers?.[ticker] || null;
    const chartNode = candlestickBrokerChartSection(ticker, brokerBundle, null);
    const pnlNode = brokerPnlSection(ticker, brokerBundle);
    reportEl.replaceChildren(
      stock,
      confluenceSummarySection(synthDecision, intelItem, l2Entry, sources),
      ...buildDecisionTabs({
        ringkasan: [
          unifiedPriceMapSection(synthDecision, intelItem),
          aiAnalystSection(synthDecision, false, l2Entry, intelItem),
          fold(deterministicMemoSection(synthDecision, intelItem, l2Entry, sources), 'Memo ringkas otomatis', false),
        ],
        grafik: [
          ...(chartNode ? [chartNode] : []),
          ...(pnlNode ? [pnlNode] : []),
        ],
        orderbook: [
          layer2ContextSection(ticker, l2Entry, sources),
        ],
        audit: [
          bandarmologyGlossarySection(),
        ],
      }),
    );
    setStatus(
      `${ticker} memiliki histori singkat (${boot.observedFlowSessions ?? 0}/${boot.requiredFlowSessions ?? 10} sesi flow). Cek tab Order Book & Neraca sambil menunggu data lengkap.`,
      'info',
    );
  }

  async function load() {
    retryBtn.hidden = true;
    quadToggle.disabled = true;
    quadBody.hidden = true;
    quadGrid.replaceChildren();
    activePill.textContent = 'Memuat…';
    countsSummary.textContent = '';
    reportEl.replaceChildren();
    setLoading(true);
    setStatus('Memuat rencana & data saham…');

    try {
      const [response, l2Resp, intelResp, pnlResp] = await Promise.all([
        fetch('data/decisions.json', { cache: 'no-cache' }),
        fetch('data/layer2.json', { cache: 'no-cache' }).catch(() => null),
        fetch('data/bandar_intel.json', { cache: 'no-cache' }).catch(() => null),
        fetch('data/broker_pnl.json', { cache: 'no-cache' }).catch(() => null),
      ]);
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!Array.isArray(data?.decisions)) throw Error('Format snapshot tidak valid');
      layer2Payload = l2Resp && l2Resp.ok ? await l2Resp.json().catch(() => null) : null;
      brokerPnlPayload = pnlResp && pnlResp.ok ? await pnlResp.json().catch(() => null) : null;
      const intelData = intelResp && intelResp.ok ? await intelResp.json().catch(() => null) : null;
      bandarIntelByTicker.clear();
      if (Array.isArray(intelData?.items)) {
        for (const it of intelData.items) {
          if (it?.ticker) bandarIntelByTicker.set(it.ticker, it);
        }
        const countIntel = $('count-intel');
        if (countIntel) countIntel.textContent = String(intelData.summary?.validLeaderCount ?? intelData.items.length);
      }

      const items = new Map(data.decisions.filter((d) => typeof d?.ticker === 'string' && d.ticker.trim()).map((d) => [d.ticker, d]));
      if (!items.size) {
        setLoading(false);
        activePill.textContent = 'Kosong';
        setStatus('Belum ada keputusan emiten dalam snapshot.', 'warn');
        return;
      }

      const buckets = groupTickersByRating([...items.values()]);
      totalTickers = items.size;
      const aCount = buckets[0].items.length;
      const bCount = buckets[1].items.length;
      const countPlan = $('count-plan');
      if (countPlan) {
        countPlan.textContent = aCount > 0 ? `${aCount} A` : bCount > 0 ? `${bCount} B` : '0 A';
      }
      countsSummary.textContent = buckets.map((b) => `${b.items.length} ${b.rating}`).join(' · ');

      const selectTicker = (ticker) => {
        const selected = items.get(ticker);
        if (!selected) return;
        renderDecision(selected);
        const url = new URL(location.href);
        url.searchParams.set('ticker', ticker);
        history.replaceState(null, '', url);
      };

      quadGrid.replaceChildren(...buckets.map((b) => {
        const cell = el('div', null, 'quad-cell');
        cell.setAttribute('role', 'group');
        const headingId = `quad-title-${b.rating}`;
        cell.setAttribute('aria-labelledby', headingId);

        const head = el('div', null, 'quad-head');
        const left = el('div', null, 'quad-head-left');
        const tag = el('span', null, `badge ${b.tone}`);
        tag.append(svgIcon(b.icon), document.createTextNode(`Rating ${b.rating}`));
        const title = el('h3', b.title, 'quad-title');
        title.id = headingId;
        left.append(tag, title);
        head.append(left, el('span', String(b.items.length), 'quad-count'));
        cell.append(head);

        if (b.items.length) {
          const chips = el('div', null, 'quad-chips');
          for (const item of b.items) {
            const btn = el('button', null, 'quad-ticker');
            btn.type = 'button';
            btn.dataset.ticker = item.ticker;
            btn.setAttribute('aria-pressed', 'false');
            const phaseTxt = PHASE_LABELS[item.phase] ?? item.phase;
            const scoreTxt = item.score?.total != null ? `${item.score.total}/${item.score.max ?? 10}` : '—';
            btn.setAttribute('aria-label', `${item.ticker} — Rating ${item.rating}, fase ${phaseTxt}, skor ${scoreTxt}`);
            btn.append(el('span', item.ticker));
            if (item.score?.total != null) {
              btn.append(el('span', `${item.score.total}`, 'quad-ticker-score'));
            }
            btn.addEventListener('click', () => selectTicker(item.ticker));
            chips.append(btn);
          }
          cell.append(chips);
        } else {
          cell.append(el('p', b.emptyText, 'quad-empty'));
        }
        return cell;
      }));

      const requestedRaw = new URLSearchParams(location.search).get('ticker');
      const requested = requestedRaw ? requestedRaw.trim().toUpperCase() : null;
      const fallback = buckets.find((b) => b.items.length)?.items[0]?.ticker || [...items.keys()][0];

      const freshHost = $('fresh-strip-host');
      if (freshHost) {
        const src = layer2Payload?.sources || {};
        freshHost.innerHTML = buildFreshnessStripHtml([
          { label: 'EOD', date: src.eodDate || data.data_as_of },
          { label: 'Broker', date: src.brokerTradesDate || data.data_as_of },
          { label: 'Tick', date: src.tickDate || null },
          { label: 'OB', date: src.orderbookDate || null },
        ], src.eodDate || data.data_as_of);
      }
      initQuickJump({
        getItems: () => {
          const out = [];
          const seen = new Set();
          for (const it of items.values()) {
            seen.add(it.ticker);
            out.push({
              ticker: it.ticker,
              rating: it.rating,
              status: PHASE_LABELS[it.phase] ?? it.phase,
              close: it.price?.close ?? it.close ?? null,
              dominance: it.dominance?.label || null,
            });
          }
          if (layer2Payload?.byTicker) {
            for (const [sym, entry] of Object.entries(layer2Payload.byTicker)) {
              if (seen.has(sym)) continue;
              out.push({ ticker: sym, rating: null, status: 'Radar dinamis', close: entry?.lastClose ?? null, dominance: null });
            }
          }
          const order = { A: 0, B: 1, C: 2, D: 3 };
          return out.sort((a, b) => (order[a.rating] ?? 9) - (order[b.rating] ?? 9) || a.ticker.localeCompare(b.ticker));
        },
        onSelect: (chosen) => {
          if (items.has(chosen.ticker)) {
            selectTicker(chosen.ticker);
          } else if (layer2Payload?.byTicker?.[chosen.ticker]) {
            renderDynamicTicker(chosen.ticker, layer2Payload.byTicker[chosen.ticker]);
            const url = new URL(location.href);
            url.searchParams.set('ticker', chosen.ticker);
            history.replaceState(null, '', url);
          }
        },
      });

      setLoading(false);
      // Collapse 47-chip quadrant picker by default so Verdict + Transit Diagram sit above the fold!
      setQuadOpen(false);
      quadToggle.disabled = false;
      if (requested && items.has(requested)) {
        renderDecision(items.get(requested));
      } else if (requested && layer2Payload?.byTicker?.[requested]) {
        renderDynamicTicker(requested, layer2Payload.byTicker[requested]);
      } else {
        renderDecision(items.get(fallback));
      }
    } catch (error) {
      setLoading(false);
      activePill.textContent = 'Gagal memuat';
      quadToggle.disabled = true;
      quadBody.hidden = true;
      reportEl.replaceChildren();
      setStatus('Data saham belum dapat dimuat. Silakan coba muat ulang halaman.', 'error');
      retryBtn.hidden = false;
      console.warn('Decision snapshot:', error);
    }
  }

  retryBtn.addEventListener('click', load);
  load();
}

if (typeof document !== 'undefined') {
  initDecisionPage();
}
