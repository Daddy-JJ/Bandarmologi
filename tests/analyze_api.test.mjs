import assert from 'node:assert/strict';
import test from 'node:test';

import { buildAnalysisPrompt, buildRadarPrompt, compactDecision, FALLBACK_MODELS, handleAnalyzePost, PER_MODEL_TIMEOUT_MS, POST } from '../api/analyze.js';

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
  const compact = compactDecision(SAMPLE_DECISION);
  assert.equal(compact.ticker, 'ASII');
  assert.equal(compact.topCampaigns.length, 6);
  assert.equal(compact.topCampaigns[0].brokerCode, 'B9');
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

test('handleAnalyzePost falls back from 503 primary model to Free Tier Flash model and supports radar mode', async () => {
  assert.deepEqual(FALLBACK_MODELS, ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']);
  const prevKey = process.env.GEMINI_API_KEY;
  const prevModel = process.env.GEMINI_MODEL;
  process.env.GEMINI_API_KEY = 'dummy-gemini-key';
  process.env.GEMINI_MODEL = 'gemini-4-hydrogen';

  const tried = [];
  const fakeCreate = async ({ model, input }) => {
    tried.push({ model, input });
    if (model === 'gemini-4-hydrogen') {
      const err = new Error('503 high demand');
      err.status = 503;
      throw err;
    }
    return { output_text: '### Key Takeaways\n- Akumulasi awal terpantau di BBRI & ASII.' };
  };

  try {
    const res1 = await handleAnalyzePost(
      new Request('http://127.0.0.1:8181/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: SAMPLE_DECISION, question: '' }),
      }),
      { createInteraction: fakeCreate },
    );
    assert.equal(res1.status, 200);
    const j1 = await res1.json();
    assert.equal(j1.model, 'gemini-3.8-flash');
    assert.equal(j1.fallbackUsed, true);
    assert.deepEqual(tried.map((x) => x.model), ['gemini-4-hydrogen', 'gemini-3.8-flash']);

    const resRadar = await handleAnalyzePost(
      new Request('http://127.0.0.1:8181/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'radar',
          radar: { dataAsOf: '2026-12-07', topCandidates: [{ ticker: 'ASII', sensingScore: 82 }] },
          question: 'Emiten LQ45 mana yang paling kuat akumulasinya?',
        }),
      }),
      { createInteraction: fakeCreate },
    );
    assert.equal(resRadar.status, 200);
    const jRadar = await resRadar.json();
    assert.equal(jRadar.mode, 'radar');
    assert.match(tried.at(-1).input, /RADAR SMART MONEY/);
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    if (prevModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = prevModel;
  }
});

test('PER_MODEL_TIMEOUT_MS stays within serverless budget and buildRadarPrompt bounds oversized payloads', () => {
  assert.ok(PER_MODEL_TIMEOUT_MS <= 7500, `Expected <= 7500ms, got ${PER_MODEL_TIMEOUT_MS}`);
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
