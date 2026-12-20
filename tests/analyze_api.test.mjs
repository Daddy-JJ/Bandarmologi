import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildAnalysisPrompt,
  buildBandarIntelPrompt,
  buildDeterministicFallbackAnalysis,
  buildRadarPrompt,
  compactBandarIntel,
  compactDecision,
  compactRadar,
  FALLBACK_MODELS,
  handleAnalyzePost,
  PER_MODEL_TIMEOUT_MS,
  POST,
} from '../api/analyze.js';

const SAMPLE_DECISION = {
  ticker: 'ASII',
  rulesVersion: '1.0.0',
  data_as_of: '2026-12-04',
  data_quality_status: 'stale',
  number_of_sessions: 66,
  rating: 'D',
  decision: 'WAIT_AND_SEE',
  flow: 'strong',
  phase: 'markup',
  score: { total: 6, max: 10, assessedMax: 9, components: {} },
  fact: { lastClose: 5700, lastSession: '2026-12-04' },
  estimate: { coreBroker: 'AK', netCost21: 5379, atr14: 110 },
  opinion: { phaseEvidence: ['Higher high'], phaseCounterEvidence: ['Close < 5200'], structure: {} },
  pipeline: [{ name: 'FLOW', status: 'FAIL', evidence: [], blockedReason: 'Stale' }],
  risk: { rrNet: null },
  tradingPlan: null,
  whyNotBuyNow: 'Perbarui cakupan sesi EOD.',
  requiredConfirmation: ['Perbarui cakupan sesi EOD.'],
  invalidationConditions: ['Close di bawah 5200'],
  nextReviewTrigger: 'Tinjau EOD berikutnya',
  warnings: ['Snapshot kedaluwarsa'],
  campaigns: Array.from({ length: 10 }, (_, idx) => ({
    brokerCode: `B${idx}`,
    brokerName: `Broker ${idx}`,
    brokerOrigin: 'foreign',
    classification: 'acc',
    windows: {
      '5': { buyDays: 4, observedSessions: 5, netValue: 1e9 * (idx + 1), streak: 2 },
      '10': { buyDays: 8, observedSessions: 10, netValue: 2e9 * (idx + 1), netCost: 5400 },
      '21': { buyDays: 15, observedSessions: 21, netValue: 3e9 * (idx + 1), netCost: 5350 },
      '63': { buyDays: 45, observedSessions: 63, netValue: 5e9 * (idx + 1) },
    },
  })),
};

test('compactDecision caps campaigns at top 6 and preserves core evidence', () => {
  const compact = compactDecision({
    ...SAMPLE_DECISION,
    calendar: {
      dates: ['2026-12-03', '2026-12-04'],
      dominance: [
        { r: 'NETRAL', f: 1e9, p: 1.2 },
        { r: 'FOREIGN', f: 20e9, p: 12.5 },
      ],
    },
  });
  assert.equal(compact.ticker, 'ASII');
  assert.equal(compact.topCampaigns.length, 6);
  assert.equal(compact.topCampaigns[0].brokerCode, 'B9');
  assert.deepEqual(compact.dominanceSummary, { FOREIGN: 1, DOMESTIC: 0, NETRAL: 1, latest: 'FOREIGN' });
});

test('buildAnalysisPrompt includes data_as_of, status, layer2 context, and bounded question', () => {
  const prompt = buildAnalysisPrompt(SAMPLE_DECISION, 'Apakah aman entry sekarang?', {
    orderBook: { trade_date: '2026-12-07', slot: 'EOD', obi5: 0.166, spread_bps: 43.57 },
    fundamentals: { fetched_at: '2026-12-04 12:34:40', altman_z: 3.41, per_ttm: 7.72 },
  });
  assert.match(prompt, /ASII/);
  assert.match(prompt, /data_as_of=2026-12-04/);
  assert.match(prompt, /status=stale/);
  assert.match(prompt, /altman_z/);
  assert.match(prompt, /Apakah aman entry sekarang\?/);
});

test('POST returns 400 for malformed JSON or missing ticker', async () => {
  const badJson = new Request('http://127.0.0.1:8181/api/analyze', {
    method: 'POST',
    body: '{bad',
  });
  const resp1 = await POST(badJson);
  assert.equal(resp1.status, 400);

  const missingTicker = new Request('http://127.0.0.1:8181/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision: { data_as_of: '2026-12-04' } }),
  });
  const resp2 = await POST(missingTicker);
  assert.equal(resp2.status, 400);
});

test('POST returns 503 when GEMINI_API_KEY is not configured', async () => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevGoogle = process.env.GOOGLE_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  try {
    const req = new Request('http://127.0.0.1:8181/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: SAMPLE_DECISION, question: '' }),
    });
    const resp = await POST(req);
    assert.equal(resp.status, 503);
    const data = await resp.json();
    assert.match(data.error, /GEMINI_API_KEY/);
  } finally {
    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
    if (prevGoogle !== undefined) process.env.GOOGLE_API_KEY = prevGoogle;
  }
});

test('handleAnalyzePost uses fast-first fallback chain, supports tier=fast override, and falls back deterministically when allowed', async () => {
  assert.deepEqual(FALLBACK_MODELS, ['gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
  const prevKey = process.env.GEMINI_API_KEY;
  const prevModel = process.env.GEMINI_MODEL;
  process.env.GEMINI_API_KEY = 'dummy-gemini-key';
  process.env.GEMINI_MODEL = 'gemini-4-hydrogen';

  const tried = [];
  const fakeCreate = async ({ model, input }) => {
    tried.push({ model, input });
    if (model === 'gemini-3.5-flash-lite') {
      const err = new Error('503 high demand');
      err.status = 503;
      throw err;
    }
    return { output_text: '### Key Takeaways\n- Akumulasi awal terpantau di BBRI & ASII.' };
  };

  try {
    // When tier='fast' is passed, it prioritizes gemini-3.5-flash-lite ahead of GEMINI_MODEL env, then falls back cleanly
    const res1 = await handleAnalyzePost(
      new Request('http://127.0.0.1:8181/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: 'fast', decision: SAMPLE_DECISION, question: '' }),
      }),
      { createInteraction: fakeCreate },
    );
    assert.equal(res1.status, 200);
    const j1 = await res1.json();
    assert.equal(j1.model, 'gemini-4-hydrogen');
    assert.equal(j1.fallbackUsed, true);
    assert.deepEqual(tried.map((x) => x.model), ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']);

    // When all models fail and allowDeterministicFallback=true, return HTTP 200 deterministic engine analysis
    const alwaysFail = async () => {
      const err = new Error('fetch failed');
      throw err;
    };
    const resDet = await handleAnalyzePost(
      new Request('http://127.0.0.1:8181/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowDeterministicFallback: true, decision: SAMPLE_DECISION, question: '' }),
      }),
      { createInteraction: alwaysFail },
    );
    assert.equal(resDet.status, 200);
    const jDet = await resDet.json();
    assert.equal(jDet.source, 'deterministic-fallback');
    assert.match(jDet.analysis, /Ringkasan Deterministik Engine Python/);
    assert.match(jDet.analysis, /ASII/);

    // compactRadar preserves sensingTag, bootstrap, tickForeignPct, reasons, and aiBrief
    const compacted = compactRadar({
      dataAsOf: '2026-12-14',
      aiBrief: { counts: { confluence2x: 5 } },
      topCandidates: [{
        ticker: 'TLKM',
        sensingScore: 79,
        sensingTag: 'WATCH_SMART_MONEY',
        bootstrap: { isBootstrapping: false },
        tickForeignPct: 13.3,
        obi5: -0.05,
        altmanZona: 'aman',
        reasons: ['Tick asing +13.3%'],
      }],
    });
    assert.equal(compacted.aiBrief.counts.confluence2x, 5);
    assert.equal(compacted.topCandidates[0].sensingTag, 'WATCH_SMART_MONEY');
    assert.equal(compacted.topCandidates[0].tickForeignPct, 13.3);
    assert.deepEqual(compacted.topCandidates[0].reasons, ['Tick asing +13.3%']);

    const resRadar = await handleAnalyzePost(
      new Request('http://127.0.0.1:8181/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'radar',
          tier: 'fast',
          radar: { dataAsOf: '2026-12-07', topCandidates: [{ ticker: 'ASII', sensingScore: 82, sensingTag: 'STRONG_EARLY_ACC' }] },
          question: 'Emiten LQ45 mana yang paling kuat akumulasinya?',
        }),
      }),
      { createInteraction: async ({ input }) => ({ output_text: `OK: ${input.slice(0, 20)}` }) },
    );
    assert.equal(resRadar.status, 200);
    const jRadar = await resRadar.json();
    assert.equal(jRadar.mode, 'radar');
    assert.ok(buildDeterministicFallbackAnalysis('radar', { radar: { dataAsOf: '2026-12-14' } }, '504').includes('2026-12-14'));
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    if (prevModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = prevModel;
  }
});

test('PER_MODEL_TIMEOUT_MS stays within serverless budget and buildRadarPrompt bounds oversized payloads', () => {
  assert.ok(PER_MODEL_TIMEOUT_MS <= 10000, `Expected <= 10000ms, got ${PER_MODEL_TIMEOUT_MS}`);
  const hugeRadar = {
    dataAsOf: '2026-12-08',
    topCandidates: Array.from({ length: 120 }, (_, i) => ({
      ticker: `T${i}`,
      sensingScore: 80,
      extraBlob: 'X'.repeat(500),
    })),
  };
  const prompt = buildRadarPrompt(hugeRadar, 'Apa rekomendasi utama?');
  assert.ok(prompt.length < 6000, `Prompt should be bounded, got ${prompt.length}`);
  assert.match(prompt, /T0/);
  assert.doesNotMatch(prompt, /T99/);
});

test('compactBandarIntel and handleAnalyzePost support intel-bandar mode cleanly', async () => {
  const sampleIntel = {
    ticker: 'UNTR',
    dataAsOf: '2026-12-11',
    lastClose: 25625,
    decisionRating: 'C',
    decisionAction: 'WATCHLIST_PASSIVE',
    status: 'ok',
    campaign: {
      window: 21,
      leader: { brokerCode: 'RX', brokerName: 'Macquarie', netValue: 93095650000, netLot: 38274, netCost: 24323.47, consistency: 0.9048, coverage: 1.0 },
      leaderCandidate: { brokerCode: 'RX' },
    },
    flowPulse: { referenceBroker: 'RX', windowsIdr: { '3': 15387482500, '5': 22614177500, '21': 93095650000 }, phase: 'ACCELERATING', phaseLabelId: 'Meningkat (Akselerasi)' },
    positionContext: { underwater: false, extendedAboveCost: false, costGapPct: 5.35, leaderLotShare: 0.08, relativeVolume20: 1.12, nearestSupplyReference: 26200 },
    projection: { valid: false, r1: null, max: null, flags: ['R1_BELOW_MARKET'] },
    flags: ['R1_BELOW_MARKET', 'EXECUTION_EVIDENCE_UNAVAILABLE'],
    insights: ['Akumulator inti RX lolos gerbang 21 sesi.'],
  };
  const compact = compactBandarIntel(sampleIntel);
  assert.equal(compact.ticker, 'UNTR');
  assert.equal(compact.leader.brokerCode, 'RX');
  const prompt = buildBandarIntelPrompt(sampleIntel, 'Bagaimana kekuatan posisi RX?');
  assert.match(prompt, /INTEL BANDAR/i);
  assert.match(prompt, /Bagaimana kekuatan posisi RX\?/);

  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'dummy-key';
  try {
    const res = await handleAnalyzePost(
      new Request('http://127.0.0.1:8181/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'intel-bandar', intel: sampleIntel, question: 'Analisa ringkas.' }),
      }),
      { createInteraction: async () => ({ output_text: '### Posisi Akumulator\n- RX valid 21 sesi.' }) },
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.mode, 'intel-bandar');
    assert.equal(json.ticker, 'UNTR');
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

test('buildBandarIntelPrompt and buildAnalysisPrompt cross-link decision, intel, and layer2 within size budget', async () => {
  const sampleIntel = {
    ticker: 'UNTR',
    dataAsOf: '2026-12-11',
    lastClose: 25625,
    decisionRating: 'C',
    decisionAction: 'WATCHLIST_PASSIVE',
    status: 'ok',
    campaign: {
      window: 21,
      leader: { brokerCode: 'RX', brokerName: 'Macquarie', netValue: 93095650000, netLot: 38274, netCost: 24323.47, consistency: 0.9048, coverage: 1.0 },
    },
    flowPulse: { phase: 'ACCELERATING', windowsIdr: { '3': 15e9, '5': 22e9, '21': 93e9 } },
    positionContext: { underwater: false, extendedAboveCost: false, costGapPct: 5.35, leaderLotShare: 0.08 },
    projection: { valid: false, r1: null, max: null, flags: ['R1_BELOW_MARKET'] },
    flags: ['R1_BELOW_MARKET'],
  };
  const layer2Sample = {
    orderBook: { trade_date: '2026-12-11', slot: 'EOD', obi5: 0.28, spread_bps: 31.2 },
    fundamentals: { fetched_at: '2026-12-11 18:00:00', altman_z: 3.85, altman_zona: 'aman', per_ttm: 6.4 },
  };

  const intelPrompt = buildBandarIntelPrompt(sampleIntel, 'Cek konfluensi 3 lapis?', {
    decision: { ...SAMPLE_DECISION, ticker: 'UNTR', rating: 'C', decision: 'WATCHLIST_PASSIVE' },
    layer2: layer2Sample,
  });
  assert.ok(intelPrompt.length < 10000, `Expected bounded prompt < 10000 chars, got ${intelPrompt.length}`);
  assert.match(intelPrompt, /RX/);
  assert.match(intelPrompt, /WATCHLIST_PASSIVE/);
  assert.match(intelPrompt, /obi5/);
  assert.match(intelPrompt, /altman_z/);
  assert.match(intelPrompt, /anti-halusinasi|JANGAN mengarang/i);

  const decisionPrompt = buildAnalysisPrompt(SAMPLE_DECISION, 'Apakah Intel 21D mendukung?', layer2Sample, sampleIntel);
  assert.ok(decisionPrompt.length < 10000, `Expected bounded prompt < 10000 chars, got ${decisionPrompt.length}`);
  assert.match(decisionPrompt, /INTEL BANDAR/i);
  assert.match(decisionPrompt, /ACCELERATING/);
});

test('handleAnalyzePost supports conglomerate and broker-pnl unlocked modes cleanly', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const cgRes = await handleAnalyzePost(
      new Request('http://127.0.0.1:8181/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'conglomerate',
          dataAsOf: '2026-12-14',
          allowDeterministicFallback: true,
          conglomerates: {
            kpis: { topGainer: { name: 'Barito', avgChangePct: 2.1 }, topLoser: { name: 'Bakrie', avgChangePct: -1.4 } },
            groups: [{ name: 'Barito', avgChangePct: 2.1, foreignNet1d: 50e9, totalTurnover1d: 800e9, stance: 'ASING_AKUMULASI' }],
          },
        }),
      }),
    );
    assert.equal(cgRes.status, 200);
    const cgJson = await cgRes.json();
    assert.equal(cgJson.mode, 'conglomerate');
    assert.match(cgJson.analysis, /Barito/);

    const pnlRes = await handleAnalyzePost(
      new Request('http://127.0.0.1:8181/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'broker-pnl',
          ticker: 'BBCA',
          dataAsOf: '2026-12-14',
          allowDeterministicFallback: true,
          pnl: { lastClose: 5800, windows: { '5D': { sessions: 5, topProfit: [{ code: 'RX', origin: 'foreign', totalPnl: 1e9, realizedPnl: 4e8, floatingPnl: 6e8 }], topLoss: [] } } },
        }),
      }),
    );
    assert.equal(pnlRes.status, 200);
    const pnlJson = await pnlRes.json();
    assert.equal(pnlJson.mode, 'broker-pnl');
    assert.equal(pnlJson.ticker, 'BBCA');
    assert.match(pnlJson.analysis, /RX/);

    const hugeRes = await handleAnalyzePost(
      new Request('http://127.0.0.1:8181/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.77' },
        body: JSON.stringify({ mode: 'decision', pad: 'x'.repeat(270 * 1024) }),
      }),
    );
    assert.equal(hugeRes.status, 413);

    const promptL2 = buildAnalysisPrompt(SAMPLE_DECISION, '', {
      orderBook: { tradeDate: '2026-12-14', slot: 'EOD', spreadBps: 22, obi5: 0.31, bidWallPrice: 5600, impactBuy100m: 12 },
      fundamentals: { fetchedAt: '2026-12-14', perTtm: 8.4, altmanZ: 3.4, altmanZona: 'aman', fcfTtm: 9e12 },
    });
    assert.match(promptL2, /3\.4/);
    assert.match(promptL2, /5600/);
    assert.match(promptL2, /8\.4/);

    const fallbackPlanText = buildDeterministicFallbackAnalysis('decision', {
      decision: {
        ...SAMPLE_DECISION,
        rating: 'A',
        decision: 'BUY_SETUP',
        tradingPlan: {
          entryZone: { low: 5650, high: 5700 },
          stopLoss: { price: 5400 },
          tp1: { price: 6150 },
        },
      },
    });
    assert.match(fallbackPlanText, /Entry Rp 5,650–Rp 5,700/);
    assert.match(fallbackPlanText, /SL Rp 5,400/);
    assert.match(fallbackPlanText, /TP1 Rp 6,150/);
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});
