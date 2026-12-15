import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  buildTraderTakeaway,
  filterIntelItems,
  formatProjectionSummary,
  getEffectiveStrength,
} from '../assets/js/intel-bandar.js';
import { resolveStaticPath } from '../scripts/dev_server.mjs';

const FIXTURES = [
  {
    ticker: 'BREN',
    inLq45: false,
    inCore15: true,
    status: 'ok',
    campaign: { leader: { brokerCode: 'NI', brokerName: 'BNI Sek.', netCost: 2300, consistency: 1.0 }, leaderCandidate: { brokerCode: 'NI' } },
    flowPulse: { phase: 'ACCELERATING', phaseLabelId: 'Meningkat (Akselerasi)' },
    brokerStrength: { tiltLabelId: 'BELUM TERUKUR', netTilt: null, note: 'Parsial' },
    recentStrength: { tiltLabelId: 'DOMINAN AKUMULASI', netTilt: 0.42 },
    positionContext: { underwater: false, extendedAboveCost: true, costGapPct: 14.05, leaderLotShare: 0.05 },
    projection: { valid: true, r1: 2890, max: 3100, upsideR1Pct: 8.5, upsideMaxPct: 16.4, flags: [] },
    flags: ['PRICE_ABOVE_BANDAR_COST'],
  },
  {
    ticker: 'TLKM',
    inLq45: true,
    inCore15: true,
    status: 'ok',
    campaign: { leader: { brokerCode: 'YU', brokerName: 'CGS Intl', netCost: 2145, consistency: 0.85 }, leaderCandidate: { brokerCode: 'YU' } },
    flowPulse: { phase: 'REVERSING', phaseLabelId: 'Berbalik Arah' },
    brokerStrength: { tiltLabelId: 'DOMINAN DISTRIBUSI', netTilt: -0.25 },
    recentStrength: null,
    positionContext: { underwater: true, extendedAboveCost: false, costGapPct: -2.51, leaderLotShare: 0.03 },
    projection: { valid: false, r1: null, max: null, flags: ['R1_BELOW_MARKET'] },
    flags: ['BANDAR_UNDERWATER', 'R1_BELOW_MARKET', 'TOP1_SELL_EXCEEDS_TOP1_BUY'],
  },
  {
    ticker: 'AADI',
    inLq45: true,
    inCore15: false,
    status: 'bootstrap',
    campaign: { leader: null, leaderCandidate: null },
    flowPulse: { phase: 'UNAVAILABLE', phaseLabelId: 'Belum Terukur' },
    brokerStrength: null,
    recentStrength: null,
    dailyFallbackTilt: { tiltLabelId: 'BERIMBANG', netTilt: 0.05 },
    positionContext: { underwater: false, extendedAboveCost: false, costGapPct: null, leaderLotShare: null },
    projection: { valid: false, r1: null, max: null, flags: ['INSUFFICIENT_WINDOW'] },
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

test('sidebar links to intel-bandar.html across all 4 pages and dev_server maps /intel-bandar', () => {
  for (const page of ['index.html', 'radar.html', 'decision.html', 'intel-bandar.html']) {
    const html = fs.readFileSync(path.resolve(page), 'utf8');
    assert.match(html, /href="intel-bandar\.html"/, `${page} must include Intel Bandar menu link`);
  }
  assert.match(resolveStaticPath('/intel-bandar') || '', /intel-bandar\.html$/);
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
  assert.ok(aadiTakeaway.blockersAndRisks.some((x) => /bootstrap|belum cukup|parsial/i.test(x)));

  const bearObTakeaway = buildTraderTakeaway(
    FIXTURES[0],
    brenDecision,
    { orderBook: { slot: 'EOD', trade_date: null, obi5: -0.48, spread_bps: 30 } },
    null,
  );
  assert.ok(!bearObTakeaway.evidenceFor.some((x) => /OBI5/i.test(x)), 'Negative OBI5 must not be listed as supporting evidence');
  assert.ok(bearObTakeaway.blockersAndRisks.some((x) => /Order Book \(EOD\): OBI5/i.test(x)), 'Negative OBI5 goes to blockers with clean spacing');
});

test('intel-bandar page provides empty-state recovery, plain-language glossary, and AI preset question chips', () => {
  const html = fs.readFileSync(path.resolve('intel-bandar.html'), 'utf8');
  assert.match(html, /class="glossary"/);
  assert.match(html, /id="intel-ai-presets"/);
  assert.match(html, /data-ai-question="/);

  const js = fs.readFileSync(path.resolve('assets/js/intel-bandar.js'), 'utf8');
  assert.match(js, /intel-reset-filters/);
  assert.match(js, /brokerTagHtml|getBrokerMeta/);
  assert.match(js, /renderAiMarkdown/);
});

test('Fase 3 Screener Terpadu supports intentPreset filtering, screener definitions, view mode switch, and 3-pillar nav', () => {
  const withConf = [
    { ...FIXTURES[0], confluence2x: { valid: true, tier: 'STRONG', label: 'Konfluensi Kuat (Radar + Intel 21D)' }, positionContext: { ...FIXTURES[0].positionContext, costZone: 'IDEAL_NEAR_COST' } },
    { ...FIXTURES[1], confluence2x: { valid: false, tier: 'NONE', label: null }, flags: ['FLOW_TAPE_DIVERGENCE'] },
  ];
  assert.deepEqual(filterIntelItems(withConf, { intentPreset: 'confluence2x' }).map((x) => x.ticker), ['BREN']);
  assert.deepEqual(filterIntelItems(withConf, { intentPreset: 'near_cost' }).map((x) => x.ticker), ['BREN']);
  assert.deepEqual(filterIntelItems(withConf, { intentPreset: 'divergence_warn' }).map((x) => x.ticker), ['TLKM']);

  const html = fs.readFileSync(path.resolve('intel-bandar.html'), 'utf8');
  assert.match(html, /id="intel-screener-defs"/);
  assert.match(html, /id="intel-intent-presets"/);
  assert.match(html, /id="intel-view-mode"/);

  for (const page of ['index.html', 'radar.html', 'intel-bandar.html', 'decision.html']) {
    const src = fs.readFileSync(path.resolve(page), 'utf8');
    assert.match(src, /Market Pulse/i);
    assert.match(src, /Screener Terpadu/i);
    assert.match(src, /Stock Cockpit/i);
  }
});
