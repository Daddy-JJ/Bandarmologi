import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  buildCalendarSeries,
  buildCandleChartModel,
  buildCompositeOverlay,
  buildDecisionConfluenceSummary,
  buildDominanceSpans,
  buildLadderPoints,
  buildUnifiedPriceMap,
  filterPnlRows,
  formatDeterministicMemo,
  groupRequiredConfirmations,
  groupTickersByRating,
  mergeFlowNodes,
} from '../assets/js/decision.js';

const snapshotPath = path.resolve('data/decisions.json');
const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));

test('groupTickersByRating partitions snapshot into A/B/C/D quadrants sorted by score descending', () => {
  const buckets = groupTickersByRating(snapshot.decisions);
  assert.deepEqual(buckets.map((b) => b.rating), ['A', 'B', 'C', 'D']);
  const totalCount = buckets.reduce((acc, b) => acc + b.items.length, 0);
  assert.equal(totalCount, snapshot.decisions.length);
  for (const b of buckets) {
    for (let i = 1; i < b.items.length; i += 1) {
      const prev = b.items[i - 1].score?.total ?? -1;
      const curr = b.items[i].score?.total ?? -1;
      assert.ok(prev >= curr, `Quadrant ${b.rating} must be sorted by score descending`);
    }
  }
});

test('mergeFlowNodes aligns pipeline status with tree questions and picks first blocker', () => {
  const samplePipeline = [
    { name: 'FLOW', status: 'FAIL', blockedReason: 'Belum ada akumulasi konsisten.' },
    { name: 'FASE', status: 'PASS', blockedReason: null },
    { name: 'TRIGGER', status: 'WARN', blockedReason: 'Menunggu breakout.' },
    { name: 'RISK', status: 'PASS', blockedReason: null },
  ];
  const sampleTree = [
    { nodeId: 'FLOW', question: 'Apakah beli berulang?', answer: 'noise', evidence: [], nextNode: 'FASE', blockedReason: 'Belum ada akumulasi konsisten.' },
    { nodeId: 'FASE', question: 'Apa fase Wyckoff?', answer: 'accumulation', evidence: [], nextNode: 'TRIGGER', blockedReason: null },
    { nodeId: 'TRIGGER', question: 'Apakah ada pemicu?', answer: 'belum', evidence: [], nextNode: 'RISK', blockedReason: 'Menunggu breakout.' },
    { nodeId: 'RISK', question: 'Apakah risiko lolos?', answer: 'lolos', evidence: [], nextNode: null, blockedReason: null },
  ];
  const merged = mergeFlowNodes(samplePipeline, sampleTree);
  assert.equal(merged.nodes.length, 4);
  assert.equal(merged.defaultIdx, 0);
  assert.equal(merged.nodes[0].nodeId, 'FLOW');
  assert.equal(merged.nodes[0].status, 'FAIL');
  assert.match(merged.nodes[0].question, /beli berulang/i);
  assert.ok(merged.nodes[0].blockedReason);

  const bumi = snapshot.decisions.find((d) => d.ticker === 'BUMI');
  assert.ok(bumi, 'BUMI exists in live decisions snapshot');
  const liveMerged = mergeFlowNodes(bumi.pipeline, bumi.tree);
  assert.equal(liveMerged.nodes.length, bumi.pipeline.length);
});

test('groupRequiredConfirmations preserves every confirmation item without dropping unknown lines', () => {
  const bumi = snapshot.decisions.find((d) => d.ticker === 'BUMI');
  const extras = [
    ...(bumi?.requiredConfirmation || []),
    'Syarat kustom backend',
    'Aliran beli minimal 5 sesi.',
    'Trigger breakout harga.',
    'R:R bersih minimal 1,5 R.',
  ];
  const groups = groupRequiredConfirmations(extras);
  const flatCount = groups.reduce((acc, g) => acc + g.items.length, 0);
  assert.equal(flatCount, extras.length);
  assert.ok(groups.some((g) => g.key === 'flow'));
  assert.ok(groups.some((g) => g.key === 'trigger'));
  assert.ok(groups.some((g) => g.key === 'risk'));
  assert.ok(groups.some((g) => g.key === 'other' && g.items.includes('Syarat kustom backend')));
});

test('buildLadderPoints orders SL < entryLow <= entryHigh < TP1 < TP2 safely within SVG viewport', () => {
  const pts = buildLadderPoints({
    entryZone: { low: 1000, high: 1015 },
    stopLoss: { price: 985 },
    tp1: { price: 1140 },
    tp2: { price: 1240 },
  });
  assert.ok(pts);
  assert.ok(pts.xSL >= 40 && pts.xSL < pts.xEL && pts.xEL <= pts.xEH && pts.xEH < pts.xTP1 && pts.xTP1 < pts.xTP2 && pts.xTP2 <= 680);
  assert.equal(buildLadderPoints(null), null);
});

test('buildCalendarSeries distinguishes missing sessions from flat zero and supports multi-broker aggregation', () => {
  const isat = snapshot.decisions.find((d) => d.ticker === 'ISAT');
  const isatKz = buildCalendarSeries(isat.calendar, 'KZ', 'rp');
  assert.equal(isatKz.points.length, 21);

  const bbca = snapshot.decisions.find((d) => d.ticker === 'BBCA');
  const bbcaAll = buildCalendarSeries(bbca.calendar, 'ALL', 'lot');
  assert.ok(bbcaAll.brokers.length >= 2);
  assert.equal(bbcaAll.points.length, 21);
  assert.ok(bbcaAll.points.every((p) => !p.missing && typeof p.value === 'number' && typeof p.cumulative === 'number'));

  const multiCal = {
    dates: ['2026-12-01', '2026-12-02', '2026-12-03'],
    brokers: ['AB', 'CD'],
    rows: [
      { date: '2026-12-01', brokerCode: 'AB', buyValue: 5000, sellValue: 5000, netValue: 0, netVolume: 0 },
      { date: '2026-12-03', brokerCode: 'AB', buyValue: 9000, sellValue: 1000, netValue: 8000, netVolume: 10 },
      { date: '2026-12-03', brokerCode: 'CD', buyValue: 3000, sellValue: 1000, netValue: 2000, netVolume: 5 },
    ],
  };
  const abSeries = buildCalendarSeries(multiCal, 'AB', 'rp');
  assert.equal(abSeries.points[0].missing, false);
  assert.equal(abSeries.points[0].value, 0);
  assert.equal(abSeries.points[1].missing, true);
  assert.equal(abSeries.points[1].value, null);
  assert.equal(abSeries.points[2].value, 8000);

  const allSeries = buildCalendarSeries(multiCal, 'ALL', 'lot');
  assert.equal(allSeries.points[1].missing, true);
  assert.equal(allSeries.points[2].value, 15);
  assert.equal(allSeries.points[2].cumulative, 15);
});

test('buildDecisionConfluenceSummary links Decision v1 with Intel Bandar 21D & Layer 2 cleanly', () => {
  const bumi = snapshot.decisions.find((d) => d.ticker === 'BUMI');
  const intelPath = path.resolve('data/bandar_intel.json');
  const intelSnap = JSON.parse(fs.readFileSync(intelPath, 'utf8'));
  const bumiIntel = intelSnap.items.find((x) => x.ticker === 'BUMI') || null;
  const summary = buildDecisionConfluenceSummary(
    bumi,
    bumiIntel,
    { orderBook: { trade_date: '2026-12-11', obi5: -0.1, spread_bps: 60 }, fundamentals: { altman_z: 2.1, altman_zona: 'abu-abu' } },
    { eodDate: '2026-12-11', tickDate: '2026-12-11' },
  );
  assert.ok(summary.postureBadge);
  assert.ok(summary.headline.includes('BUMI'));
  assert.ok(Array.isArray(summary.evidenceFor));
  assert.ok(Array.isArray(summary.blockersAndRisks) && summary.blockersAndRisks.length >= 1);
  assert.match(summary.intelHref, /^intel-bandar\.html\?ticker=BUMI/);
  assert.match(summary.provenance, /EOD/);

  const noIntel = buildDecisionConfluenceSummary(bumi, null, null, null);
  assert.ok(noIntel.blockersAndRisks.length >= 1);
  assert.equal(noIntel.intelHref, 'intel-bandar.html?ticker=BUMI');

  const bearOb = buildDecisionConfluenceSummary(
    bumi,
    null,
    { orderBook: { slot: 'EOD', trade_date: null, obi5: -0.35, spread_bps: 42 } },
    null,
  );
  assert.ok(!bearOb.evidenceFor.some((x) => /OBI5/i.test(x)), 'Negative OBI5 must not sit under supporting evidence');
  assert.ok(bearOb.blockersAndRisks.some((x) => /Order Book \(EOD\): OBI5/i.test(x)));

  const js = fs.readFileSync(path.resolve('assets/js/decision.js'), 'utf8');
  assert.match(js, /preset-chip-btn/);
  assert.match(js, /getBrokerMeta/);
  assert.match(js, /renderAiMarkdown/);
  assert.match(js, /brokerLegendNode|brokerLegendHtml/);
});

test('buildUnifiedPriceMap and formatDeterministicMemo render price track and copyable Python memo even without Rating A plan', () => {
  const asii = snapshot.decisions.find((d) => d.ticker === 'ASII');
  const intelSnap = JSON.parse(fs.readFileSync(path.resolve('data/bandar_intel.json'), 'utf8'));
  const asiiIntel = intelSnap.items.find((x) => x.ticker === 'ASII');

  const pmap = buildUnifiedPriceMap(asii, asiiIntel);
  assert.ok(pmap && Array.isArray(pmap.markers) && pmap.markers.length >= 2);
  assert.ok(pmap.markers.some((m) => m.key === 'close'));
  assert.ok(pmap.markers.some((m) => m.key === 'bandarCost'));
  for (const m of pmap.markers) {
    assert.ok(m.xPct >= 4 && m.xPct <= 96, `Marker ${m.key} xPct=${m.xPct} must be within track bounds`);
  }
  assert.equal(buildUnifiedPriceMap({ fact: {}, estimate: {} }, null), null);

  const memo = formatDeterministicMemo(asii, asiiIntel, null, { eodDate: '2026-12-11' });
  assert.match(memo.verdictOneLiner, /ASII/);
  assert.ok(memo.bullFacts.length >= 1);
  assert.ok(memo.bearRisks.length >= 1);
  assert.match(memo.markdownText, /## Memo Trading ASII/);
  assert.match(memo.markdownText, /Invalidasi/i);

  const src = fs.readFileSync(path.resolve('assets/js/decision.js'), 'utf8');
  assert.match(src, /btn\.setAttribute\('aria-label', bm\.tooltip\)/);
  assert.match(src, /trackWrap\.setAttribute\('aria-hidden', 'true'\)/);
});

test('buildDominanceSpans groups contiguous FOREIGN/DOMESTIC/NETRAL/UNAVAILABLE regimes cleanly', () => {
  const cal = {
    dates: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'],
    brokers: [],
    rows: [],
    dominance: [
      { r: 'NETRAL', f: 1e9, p: 1.5 },
      { r: 'FOREIGN', f: 20e9, p: 18.2 },
      { r: 'FOREIGN', f: 15e9, p: 14.0 },
      { r: 'DOMESTIC', f: -12e9, p: -11.4 },
      { r: 'DOMESTIC', f: -9e9, p: -8.1 },
      { r: null, f: null, p: null, why: 'no_foreign_flow' },
    ],
  };
  const { points, spans, summary } = buildDominanceSpans(cal);
  assert.equal(points.length, 6);
  assert.equal(spans.length, 4);
  assert.deepEqual(spans.map((s) => [s.regime, s.startIdx, s.endIdx, s.count]), [
    ['NETRAL', 0, 0, 1],
    ['FOREIGN', 1, 2, 2],
    ['DOMESTIC', 3, 4, 2],
    ['UNAVAILABLE', 5, 5, 1],
  ]);
  assert.deepEqual(summary, { FOREIGN: 2, DOMESTIC: 2, NETRAL: 1, UNAVAILABLE: 1 });
});

test('buildCandleChartModel, buildCompositeOverlay (+ Gabungkan), and filterPnlRows work on broker_pnl snapshot', () => {
  const pnlPath = path.resolve('data/broker_pnl.json');
  const pnlData = JSON.parse(fs.readFileSync(pnlPath, 'utf8'));
  const bbca = pnlData.tickers.BBCA;
  assert.ok(bbca && bbca.candles.length >= 60);

  const model1M = buildCandleChartModel(bbca.candles, 21);
  assert.equal(model1M.bars.length, 21);
  assert.ok(model1M.domSpans.length >= 1);

  const codes = bbca.brokerSeries.brokers.slice(0, 2).map((b) => b.code);
  const separate = buildCompositeOverlay(model1M.bars, bbca.candles.length, bbca.brokerSeries, codes, false);
  assert.equal(separate.length, codes.length);
  const combined = buildCompositeOverlay(model1M.bars, bbca.candles.length, bbca.brokerSeries, codes, true);
  assert.equal(combined.length, 1);
  assert.match(combined[0].code, /^GABUNGAN/);

  const w1 = bbca.pnl.windows['1D'];
  const allPnl = filterPnlRows(w1, 'ALL');
  assert.ok(allPnl.active.length >= 1);
  const fOnly = filterPnlRows(w1, 'FOREIGN');
  assert.ok(fOnly.active.every((r) => r.origin === 'foreign'));
});
