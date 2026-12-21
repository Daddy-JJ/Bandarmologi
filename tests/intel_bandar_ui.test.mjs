import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  buildTraderTakeaway,
  buildWhyWatchReason,
  filterIntelItems,
  formatProjectionSummary,
  getEffectiveStrength,
  getScreenerLensBuckets,
} from '../assets/js/intel-bandar.js';
import { resolveStaticPath } from '../scripts/dev_server.mjs';

const FIXTURES = [
  {
    ticker: 'BREN',
    inLq45: false,
    inCore15: true,
    sensingScore: 84,
    sensingTag: 'STRONG_EARLY_ACC',
    status: 'ok',
    campaign: { leader: { brokerCode: 'NI', brokerName: 'BNI Sek.', netCost: 2300, consistency: 1.0 }, leaderCandidate: { brokerCode: 'NI' } },
    flowPulse: { phase: 'ACCELERATING', phaseLabelId: 'Meningkat (Akselerasi)', windowsIdr: { '5': 50e9 } },
    brokerStrength: { tiltLabelId: 'BELUM TERUKUR', netTilt: null, note: 'Parsial' },
    recentStrength: { tiltLabelId: 'DOMINAN AKUMULASI', netTilt: 0.42 },
    positionContext: { underwater: false, extendedAboveCost: true, costGapPct: 14.05, leaderLotShare: 0.05 },
    projection: { valid: true, r1: 2890, max: 3100, upsideR1Pct: 8.5, upsideMaxPct: 16.4, flags: [] },
    confluence2x: { valid: true, tier: 'STRONG', label: 'Konfluensi Kuat (Radar + Intel 21D)' },
    flags: ['PRICE_ABOVE_BANDAR_COST'],
  },
  {
    ticker: 'TLKM',
    inLq45: true,
    inCore15: true,
    sensingScore: 62,
    sensingTag: 'WATCH_SMART_MONEY',
    status: 'ok',
    campaign: { leader: { brokerCode: 'YU', brokerName: 'CGS Intl', netCost: 2145, consistency: 0.85 }, leaderCandidate: { brokerCode: 'YU' } },
    flowPulse: { phase: 'REVERSING', phaseLabelId: 'Berbalik Arah' },
    brokerStrength: { tiltLabelId: 'DOMINAN DISTRIBUSI', netTilt: -0.25 },
    recentStrength: null,
    positionContext: { underwater: true, extendedAboveCost: false, costGapPct: -2.51, leaderLotShare: 0.03 },
    projection: { valid: false, r1: null, max: null, flags: ['R1_BELOW_MARKET'] },
    confluence2x: { valid: false, tier: 'NONE', label: null },
    flags: ['BANDAR_UNDERWATER', 'R1_BELOW_MARKET', 'TOP1_SELL_EXCEEDS_TOP1_BUY'],
  },
  {
    ticker: 'AADI',
    inLq45: true,
    inCore15: false,
    sensingScore: 91,
    sensingTag: 'STRONG_EARLY_ACC',
    status: 'bootstrap',
    observedFlowSessions: 3,
    campaign: { leader: null, leaderCandidate: null },
    flowPulse: { phase: 'UNAVAILABLE', phaseLabelId: 'Belum Terukur' },
    brokerStrength: null,
    recentStrength: null,
    dailyFallbackTilt: { tiltLabelId: 'BERIMBANG', netTilt: 0.05 },
    positionContext: { underwater: false, extendedAboveCost: false, costGapPct: null, leaderLotShare: null },
    projection: { valid: false, r1: null, max: null, flags: ['INSUFFICIENT_WINDOW'] },
    confluence2x: { valid: false, tier: 'NONE', label: null },
    flags: ['INSUFFICIENT_WINDOW'],
  },
];

test('filterIntelItems filters by status, flowPhase, position, universe, and query', () => {
  assert.deepEqual(filterIntelItems(FIXTURES, { status: 'ok', phase: 'all', position: 'all', universe: 'all', query: '' }).map((x) => x.ticker), ['BREN', 'TLKM']);
  assert.deepEqual(filterIntelItems(FIXTURES, { status: 'all', phase: 'ACCELERATING', position: 'all', universe: 'all', query: '' }).map((x) => x.ticker), ['BREN']);
  assert.deepEqual(filterIntelItems(FIXTURES, { status: 'all', phase: 'all', position: 'underwater', universe: 'all', query: '' }).map((x) => x.ticker), ['TLKM']);
  assert.deepEqual(filterIntelItems(FIXTURES, { status: 'all', phase: 'all', position: 'proj_valid', universe: 'all', query: '' }).map((x) => x.ticker), ['BREN']);
  assert.deepEqual(filterIntelItems(FIXTURES, { status: 'all', phase: 'all', position: 'all', universe: 'lq45', query: 'yu' }).map((x) => x.ticker), ['TLKM']);
});

test('filterIntelItems filters unified 3 screener lenses and healthy balance preset cleanly', () => {
  assert.deepEqual(filterIntelItems(FIXTURES, { lens: 'confluence' }).map((x) => x.ticker), ['BREN']);
  assert.deepEqual(filterIntelItems(FIXTURES, { lens: 'smart_money' }).map((x) => x.ticker), ['BREN', 'TLKM', 'AADI']);
  assert.deepEqual(filterIntelItems(FIXTURES, { lens: 'intel_bandar' }).map((x) => x.ticker), ['BREN', 'TLKM']);

  const radarMap = new Map([
    ['BREN', { fundamentals: { altmanZona: 'aman' }, bootstrapStatus: { isBootstrapping: false } }],
    ['AADI', { fundamentals: { altmanZona: 'abu-abu' }, bootstrapStatus: { isBootstrapping: true, observedFlowSessions: 0, requiredFlowSessions: 10 } }],
  ]);
  assert.deepEqual(
    filterIntelItems(FIXTURES, { intentPreset: 'healthy_balance', radarByTicker: radarMap }).map((x) => x.ticker),
    ['BREN'],
  );
  assert.deepEqual(
    filterIntelItems(FIXTURES, { sensing: 'bootstrap_radar', radarByTicker: radarMap }).map((x) => x.ticker),
    ['AADI'],
  );
});

test('buildWhyWatchReason and getScreenerLensBuckets surface definitions, top picks, and caveats honestly', () => {
  const radarMap = new Map([
    ['AADI', {
      sensingReasons: ['Tick asing net +25,2% (Rp +0,8 M).'],
      orderBook: { obi5: 0.14, spreadBps: 35 },
      bootstrapStatus: { isBootstrapping: true, observedFlowSessions: 2, requiredFlowSessions: 10 },
    }],
  ]);

  const smWhy = buildWhyWatchReason(FIXTURES[2], radarMap.get('AADI'), 'smart_money');
  assert.match(smWhy.summary, /Tick asing/i);
  assert.match(smWhy.caveat, /Histori singkat 2\/10 sesi/);

  const ibWhy = buildWhyWatchReason(FIXTURES[1], null, 'intel_bandar');
  assert.match(ibWhy.summary, /YU akumulasi 21D/);
  assert.match(ibWhy.caveat, /berbalik arah/i);

  const cfWhy = buildWhyWatchReason(FIXTURES[0], null, 'confluence');
  assert.match(cfWhy.summary, /Sensing 84.*NI.*100% beli 21D/i);

  const buckets = getScreenerLensBuckets(FIXTURES, [{ ticker: 'AADI', bootstrapStatus: { isBootstrapping: true } }]);
  assert.equal(buckets.smartMoney.total, 3);
  assert.equal(buckets.smartMoney.strongCount, 2);
  assert.equal(buckets.intelBandar.total, 2);
  assert.equal(buckets.confluence.total, 1);
  assert.equal(buckets.confluence.topPicks[0].ticker, 'BREN');
});

test('getEffectiveStrength prefers measured two-sided strength and formatProjectionSummary preserves rejected nulls', () => {
  const s1 = getEffectiveStrength(FIXTURES[0]);
  assert.equal(s1.sourceLabel, 'Multi-Broker Terkini');
  assert.equal(s1.tiltLabelId, 'DOMINAN AKUMULASI');

  const pValid = formatProjectionSummary(FIXTURES[0].projection);
  assert.match(pValid.headline, /2\.890/);
  assert.match(pValid.sub, /8,5%/);

  const pBlocked = formatProjectionSummary(FIXTURES[1].projection);
  assert.equal(pBlocked.headline, '—');
  assert.match(pBlocked.sub, /bawah pasar/i);
});

test('unified 1-page Screener Terpadu navigation across pages and /radar compatibility redirect', () => {
  for (const page of ['index.html', 'decision.html', 'intel-bandar.html']) {
    const html = fs.readFileSync(path.resolve(page), 'utf8');
    assert.match(html, /href="intel-bandar\.html"/, `${page} must include unified Screener Terpadu menu link`);
    assert.doesNotMatch(html, /href="radar\.html"/, `${page} sidebar should consolidate screening into 1 page`);
    assert.match(html, /Market Pulse/i);
    assert.match(html, /Screener Terpadu/i);
    assert.match(html, /Stock Cockpit/i);
  }
  const radarHtml = fs.readFileSync(path.resolve('radar.html'), 'utf8');
  assert.match(radarHtml, /intel-bandar\.html\?lensa=smart_money/);
  assert.match(resolveStaticPath('/intel-bandar') || '', /intel-bandar\.html$/);
  assert.match(resolveStaticPath('/radar') || '', /radar\.html$/);
});

test('buildTraderTakeaway synthesizes grounded cross-layer decision, risks, and provenance without fabricating signals', () => {
  const bren = FIXTURES[0];
  const brenDecision = {
    ticker: 'BREN',
    data_as_of: '2026-12-11',
    rating: 'D',
    decision: 'WAIT_AND_SEE',
    whyNotBuyNow: 'Harga +14% di atas net cost akumulasi bandar; risiko R:R belum memadai.',
    requiredConfirmation: ['Tunggu pullback mendekati area cost 2.300-2.450 atau konsolidasi volume tipis.'],
    invalidationConditions: ['Tutup harian di bawah 2.250 disertai distribusi.'],
    nextReviewTrigger: 'Evaluasi ulang saat harga pullback ke dekat VWAP 21D.',
  };
  const brenLayer2 = {
    orderBook: { trade_date: '2026-12-11', slot: 'EOD', obi5: 0.14, spread_bps: 38.4 },
    fundamentals: { fetched_at: '2026-12-11 18:00', altman_z: 3.12, altman_zona: 'aman', per_ttm: 44.5 },
  };
  const sources = { eodDate: '2026-12-11', orderbookDate: '2026-12-11', fundamentalsDate: '2026-12-11' };

  const takeaway = buildTraderTakeaway(bren, brenDecision, brenLayer2, sources);
  assert.equal(takeaway.postureTone, 'warn');
  assert.match(takeaway.postureLabel, /Konfluensi Parsial|Tahan|WAIT/i);
  assert.match(takeaway.headline, /BREN/);
  assert.ok(takeaway.evidenceFor.some((x) => /NI/.test(x)));
  assert.ok(takeaway.evidenceFor.some((x) => /OBI5/i.test(x)));
  assert.ok(takeaway.blockersAndRisks.some((x) => /net cost|\+14/i.test(x)));
  assert.match(takeaway.nextTrigger, /pullback|VWAP/i);
  assert.match(takeaway.provenance, /2026-12-11/);

  const aadiTakeaway = buildTraderTakeaway(FIXTURES[2], null, null, null);
  assert.equal(aadiTakeaway.postureTone, 'unavail');
  assert.ok(aadiTakeaway.blockersAndRisks.some((x) => /histori singkat|belum cukup|parsial/i.test(x)));

  const bearObTakeaway = buildTraderTakeaway(
    FIXTURES[0],
    brenDecision,
    { orderBook: { slot: 'EOD', trade_date: null, obi5: -0.48, spread_bps: 30 } },
    null,
  );
  assert.ok(!bearObTakeaway.evidenceFor.some((x) => /OBI5/i.test(x)), 'Negative OBI5 must not be listed as supporting evidence');
  assert.ok(bearObTakeaway.blockersAndRisks.some((x) => /Order Book \(EOD\): OBI5/i.test(x)), 'Negative OBI5 goes to blockers with clean spacing');
});

test('unified Screener Terpadu page provides 3 pillars, why-watch reasoning, watchlist dialog, live scan, glossary, and AI presets', () => {
  const html = fs.readFileSync(path.resolve('intel-bandar.html'), 'utf8');
  assert.match(html, /id="intel-screener-defs"/);
  assert.match(html, /id="intel-intent-presets"/);
  assert.match(html, /id="intel-view-mode"/);
  assert.match(html, /id="watchlist-dialog"/);
  assert.match(html, /id="btn-live-am-ob"/);
  assert.match(html, /id="broker-scan-form"/);
  assert.match(html, /class="glossary"/);
  assert.match(html, /id="intel-ai-presets"/);
  assert.match(html, /data-ai-question="/);

  const js = fs.readFileSync(path.resolve('assets/js/intel-bandar.js'), 'utf8');
  assert.match(js, /intel-reset-filters/);
  assert.match(js, /brokerTagHtml|getBrokerMeta/);
  assert.match(js, /renderAiMarkdown/);
  assert.match(js, /buildWhyWatchReason/);
  assert.match(js, /preset-groups-host/);
  assert.match(js, /watchlist-cards-grid/);
  assert.match(html, /id="preset-sidebar"/);
  assert.doesNotMatch(html, /class="screener-shell"/, 'preset sidebar must live inside main nav, not nested inside screener workspace');
  assert.ok(html.indexOf('id="preset-sidebar"') < html.indexOf('id="screener-workspace"'), 'preset sidebar must sit in main left nav before workspace');
  assert.match(html, /id="watchlist-cards-sec"/);

  const presetItems = [
    { ...FIXTURES[0], presets: ['confluence_2x', 'foreign_accumulation'] },
    { ...FIXTURES[1], presets: ['waspada'] },
  ];
  assert.deepEqual(
    filterIntelItems(presetItems, { lens: 'all', preset: 'foreign_accumulation' }).map((x) => x.ticker),
    ['BREN'],
  );
  assert.doesNotMatch(js, /function setMenu\(/, 'mobile menu wiring is owned exclusively by desk-theme.js');
});
