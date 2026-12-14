import { GoogleGenAI } from '@google/genai';

export const FALLBACK_MODELS = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
const DEFAULT_MODEL = FALLBACK_MODELS[0];

const SYSTEM_INSTRUCTION = [
  'Anda adalah Analis Desk Saham BEI (Second Opinion & Key Takeaways) yang membaca snapshot deterministik Python + data Layer 2 MCP Mesinsaham + Intel Bandar 21D (bila tersedia).',
  'ATURAN ANTI-HALUSINASI (WAJIB):',
  '1. DILARANG mengubah atau membantah rating (A/B/C/D), keputusan (BUY_SETUP/WATCHLIST_ACTIVE/WATCHLIST_PASSIVE/WAIT_AND_SEE), atau status gerbang Python.',
  '2. DILARANG mengarang angka harga, entry, stop loss, target, OBI, OFI, Altman Z, atau metrik baru di luar JSON yang diberikan. Jika suatu nilai null/tidak ada, katakan "tidak tersedia".',
  '3. Bedakan tegas antara FAKTA (OHLCV/broker flow/orderbook/tick/neraca), ESTIMASI (net cost/VWAP/ATR/market impact/R:R), dan OPINI/SKENARIO.',
  '4. Tegaskan bahwa kode broker adalah metadata perantara, bukan identitas pemilik dana/beneficial owner.',
  '5. Hormati tanggal sumber masing-masing layer (EOD, Tick, Order Book, Fundamentals, Intel 21D). Jika status stale/insufficient/bootstrap (<10 sesi), awali jawaban dengan peringatan cakupan tersebut.',
  '6. Jika rating bukan A atau tradingPlan null, jangan menyarankan beli langsung; fokus pada blocker utama, konfirmasi/konflik antar layer, risiko pembatal, dan syarat validasi.',
  '7. Jawab ringkas, tajam, siap-ambil-keputusan dalam Bahasa Indonesia dengan 5 bagian: (1) Intisari Keputusan (Key Takeaway 2-3 butir), (2) Konfluensi & Kontradiksi 3 Lapis (Flow v1 · Intel 21D · Order Book/Tick), (3) Validasi Neraca & Risiko Utama, (4) Syarat Trigger, Harga Kunci & Skenario Batal, (5) Celah Data / Jawaban Spesifik. Gunakan Markdown rapi (heading ###, bullet -, tebal **...** seperlunya, hindari kombinasi ***) agar mudah dibaca.',
].join('\n');

const RADAR_SYSTEM_INSTRUCTION = [
  'Anda adalah Analis Radar Smart Money BEI yang merangkum hasil pemindaian LQ45 & Radar Dinamis Mesinsaham untuk trader individual.',
  'ATURAN ANTI-HALUSINASI (WAJIB):',
  '1. DILARANG mengarang harga, ticker, atau angka baru di luar JSON radar yang diberikan.',
  '2. Bedakan emiten riwayat penuh vs emiten LQ45 bootstrap (<10 sesi) yang belum layak dijadikan konfirmasi tren.',
  '3. Broker code bukan beneficial owner, dan skor Sensing Awal bukan sinyal BUY otomatis.',
  '4. Jawab terstruktur dalam 4 bagian ringkas Bahasa Indonesia: (1) Key Takeaways Pasar & Rotasi Smart Money, (2) Sorotan Kandidat Paling Selaras (Flow + OBI5 + Neraca), (3) Jebakan/Peringatan Likuiditas & Bootstrap, (4) Langkah Audit Berikutnya & Jawaban. Gunakan Markdown rapi (### dan bullet -) dan hindari markup *** berlebih.',
].join('\n');

const BANDAR_INTEL_SYSTEM_INSTRUCTION = [
  'Anda adalah Analis Desk Intelijen Posisi Broker BEI yang membaca output deterministik Intel Bandar (21 sesi, Top 1/3/5, denyut 3/5/21D, R1/Maks) sekaligus menautkannya dengan Decision Engine v1 & Layer 2 bila dikirim.',
  'ATURAN ANTI-HALUSINASI (WAJIB):',
  '1. DILARANG mengubah rating Decision Engine v1 (A/B/C/D), verdict (BUY_SETUP/WATCHLIST_*/WAIT_AND_SEE), maupun nilai proyeksi R1/MAX dari Python. Jika R1/MAX null, jelaskan blocker/alasannya.',
  '2. DILARANG mengarang angka harga, lot, net cost, OBI, Altman Z, atau persentase baru di luar JSON yang diberikan. Jika field null, nyatakan "tidak tersedia".',
  '3. Tegaskan bahwa kode broker adalah metadata perantara, bukan identitas pemilik dana/beneficial owner.',
  '4. Pisahkan Akumulator Inti yang lolos gerbang materialitas >=1% & konsistensi >=55% dari Kandidat Gagal Gate — jangan promosikan broker kecil atau data arsip 1-sisi ("BELUM TERUKUR").',
  '5. Bedakan underwater (harga < net cost; bukan jaminan pantulan), extended (>12% di atas cost; rawan profit taking), Reversing (arus 3/5D berbalik keluar), dan referensi suplai terdekat (bukan Target Profit).',
  '6. Jawab terstruktur dalam 5 bagian padat Bahasa Indonesia: (1) Intisari Keputusan & Posisi Akumulator, (2) Konfluensi & Kontradiksi 3 Lapis (Intel 21D · Decision v1 · Order Book/Neraca), (3) Dominasi Top 1/3/5 & Denyut 3/5/21D, (4) Skenario R1/Maks, Risiko & Syarat Batal, (5) Celah Data / Jawaban Spesifik. Gunakan Markdown rapi (### dan bullet -) dan hindari markup *** berlebih.',
].join('\n');

export function compactBandarIntel(item) {
  if (!item || typeof item !== 'object') return {};
  const camp = item.campaign || {};
  const leader = camp.leader ? {
    brokerCode: camp.leader.brokerCode,
    brokerName: camp.leader.brokerName,
    netValue: camp.leader.netValue,
    netLot: camp.leader.netLot,
    netCost: camp.leader.netCost,
    consistency: camp.leader.consistency,
    coverage: camp.leader.coverage,
  } : null;
  const candidate = camp.leaderCandidate ? {
    brokerCode: camp.leaderCandidate.brokerCode,
    brokerName: camp.leaderCandidate.brokerName,
    netValue: camp.leaderCandidate.netValue,
    netCost: camp.leaderCandidate.netCost,
    consistency: camp.leaderCandidate.consistency,
    coverage: camp.leaderCandidate.coverage,
  } : null;
  const pickStrength = (s) => (s ? {
    window: s.window,
    netTilt: s.netTilt,
    tiltLabelId: s.tiltLabelId,
    note: s.note || null,
    buyTop1: s.buyers?.top1?.netValue ?? null,
    buyTop5: s.buyers?.top5?.netValue ?? null,
    sellTop1: s.sellers?.top1?.netValue ?? null,
    sellTop5: s.sellers?.top5?.netValue ?? null,
  } : null);
  return {
    ticker: item.ticker,
    dataAsOf: item.dataAsOf,
    lastClose: item.lastClose,
    status: item.status,
    decisionRating: item.decisionRating ?? null,
    decisionAction: item.decisionAction ?? null,
    sensingTag: item.sensingTag ?? null,
    leader,
    leaderCandidate: candidate,
    ineligibleReasons: (camp.ineligibleReasons || []).slice(0, 3),
    brokerStrength21D: pickStrength(item.brokerStrength),
    recentMultiBrokerStrength: pickStrength(item.recentStrength),
    flowPulse: item.flowPulse || null,
    positionContext: item.positionContext || null,
    projection: item.projection ? {
      valid: Boolean(item.projection.valid),
      r1: item.projection.r1 ?? null,
      max: item.projection.max ?? null,
      upsideR1Pct: item.projection.upsideR1Pct ?? null,
      upsideMaxPct: item.projection.upsideMaxPct ?? null,
      flags: item.projection.flags || [],
    } : null,
    flags: item.flags || [],
    insights: (item.insights || []).slice(0, 5),
  };
}

function summarizeDecisionForIntel(d) {
  if (!d || typeof d !== 'object') return null;
  return {
    ticker: d.ticker,
    data_as_of: d.data_as_of,
    data_quality_status: d.data_quality_status,
    rating: d.rating,
    decision: d.decision,
    flow: d.flow,
    phase: d.phase,
    whyNotBuyNow: d.whyNotBuyNow ?? null,
    requiredConfirmation: Array.isArray(d.requiredConfirmation) ? d.requiredConfirmation.slice(0, 3) : [],
    invalidationConditions: Array.isArray(d.invalidationConditions) ? d.invalidationConditions.slice(0, 3) : [],
    nextReviewTrigger: d.nextReviewTrigger ?? null,
    tradingPlan: d.tradingPlan || null,
  };
}

export function buildBandarIntelPrompt(intel, question = '', context = null) {
  const q = typeof question === 'string' ? question.trim().slice(0, 400) : '';
  const parts = [
    `SNAPSHOT INTEL BANDAR (${intel?.ticker || 'unknown'}, dataAsOf=${intel?.dataAsOf || 'unknown'}):`,
    JSON.stringify(compactBandarIntel(intel)).slice(0, 4800),
  ];
  const decSummary = summarizeDecisionForIntel(context?.decision);
  if (decSummary) {
    parts.push('\n[DECISION ENGINE V1 CONTEXT]:', JSON.stringify(decSummary).slice(0, 1800));
  }
  const l2Summary = compactLayer2(context?.layer2);
  if (l2Summary) {
    parts.push('\n[LAYER 2 CONTEXT (ORDER BOOK, TICK OFI & NERACA)]:', JSON.stringify(l2Summary).slice(0, 1800));
  }
  parts.push(
    '\nPATUHI ATURAN ANTI-HALUSINASI: JANGAN mengarang angka/level di luar JSON; nyatakan null sebagai tidak tersedia.',
    q
      ? `\nPERTANYAAN PENGGUNA:\n${q}`
      : '\nBerikan intisari keputusan trader, konfluensi 3 lapis, posisi akumulator 21D, dominasi Top 1/3/5, denyut 3/5/21D, serta syarat & risikonya.',
  );
  return parts.join('\n').slice(0, 9600);
}

export function compactDecision(d) {
  const topCampaigns = Array.isArray(d?.campaigns)
    ? [...d.campaigns]
        .sort((a, b) => Math.abs(b?.windows?.['10']?.netValue ?? 0) - Math.abs(a?.windows?.['10']?.netValue ?? 0))
        .slice(0, 6)
        .map((c) => ({
          brokerCode: c.brokerCode,
          brokerName: c.brokerName,
          brokerOrigin: c.brokerOrigin,
          classification: c.classification,
          rotation: Boolean(c.rotation),
          windows: {
            '5': c.windows?.['5']
              ? {
                  buyDays: c.windows['5'].buyDays,
                  observedSessions: c.windows['5'].observedSessions,
                  netValue: c.windows['5'].netValue,
                  streak: c.windows['5'].streak,
                }
              : null,
            '10': c.windows?.['10']
              ? {
                  buyDays: c.windows['10'].buyDays,
                  observedSessions: c.windows['10'].observedSessions,
                  netValue: c.windows['10'].netValue,
                  netCost: c.windows['10'].netCost,
                }
              : null,
            '21': c.windows?.['21']
              ? {
                  buyDays: c.windows['21'].buyDays,
                  observedSessions: c.windows['21'].observedSessions,
                  netValue: c.windows['21'].netValue,
                  netCost: c.windows['21'].netCost,
                }
              : null,
            '63': c.windows?.['63']
              ? {
                  buyDays: c.windows['63'].buyDays,
                  observedSessions: c.windows['63'].observedSessions,
                  netValue: c.windows['63'].netValue,
                }
              : null,
          },
        }))
    : [];

  return {
    ticker: d.ticker,
    rulesVersion: d.rulesVersion || '1.0.0',
    data_as_of: d.data_as_of,
    data_quality_status: d.data_quality_status,
    number_of_sessions: d.number_of_sessions,
    rating: d.rating,
    decision: d.decision,
    flow: d.flow,
    phase: d.phase,
    score: d.score,
    fact: d.fact,
    estimate: d.estimate,
    opinion: d.opinion,
    pipeline: d.pipeline,
    risk: d.risk,
    tradingPlan: d.tradingPlan,
    whyNotBuyNow: d.whyNotBuyNow,
    requiredConfirmation: d.requiredConfirmation,
    invalidationConditions: d.invalidationConditions,
    nextReviewTrigger: d.nextReviewTrigger,
    warnings: d.warnings,
    topCampaigns,
  };
}

function compactLayer2(layer2) {
  if (!layer2 || typeof layer2 !== 'object') return null;
  const ob = layer2.orderBook && typeof layer2.orderBook === 'object'
    ? {
        trade_date: layer2.orderBook.trade_date,
        slot: layer2.orderBook.slot,
        spread_ticks: layer2.orderBook.spread_ticks,
        spread_bps: layer2.orderBook.spread_bps,
        micro_bps: layer2.orderBook.micro_bps,
        obi1: layer2.orderBook.obi1,
        obi5: layer2.orderBook.obi5,
        obi10: layer2.orderBook.obi10,
        bid_wall_p: layer2.orderBook.bid_wall_p,
        bid_wall_v: layer2.orderBook.bid_wall_v,
        off_wall_p: layer2.orderBook.off_wall_p,
        off_wall_v: layer2.orderBook.off_wall_v,
        impact_buy_100m: layer2.orderBook.impact_buy_100m,
        impact_buy_1b: layer2.orderBook.impact_buy_1b,
      }
    : null;
  const f = layer2.fundamentals && typeof layer2.fundamentals === 'object'
    ? {
        fetched_at: layer2.fundamentals.fetched_at,
        per_ttm: layer2.fundamentals.per_ttm,
        pbv: layer2.fundamentals.pbv,
        roe: layer2.fundamentals.roe,
        der: layer2.fundamentals.der,
        current_ratio: layer2.fundamentals.current_ratio,
        altman_z: layer2.fundamentals.altman_z,
        altman_zona: layer2.fundamentals.altman_zona,
        piotroski: layer2.fundamentals.piotroski,
        dividend_yield: layer2.fundamentals.dividend_yield,
        cash: layer2.fundamentals.cash,
        net_debt: layer2.fundamentals.net_debt,
        fcf_ttm: layer2.fundamentals.fcf_ttm,
      }
    : null;
  return {
    orderBook: ob,
    fundamentals: f,
    tickFlow: layer2.tickFlow || null,
    intradayOfi: layer2.intradayOfi || null,
    largeTradesCount: Array.isArray(layer2.largeTrades) ? layer2.largeTrades.length : layer2.largeTradesCount ?? null,
    dividends: Array.isArray(layer2.dividends) ? layer2.dividends.slice(0, 3) : null,
    sensing: layer2.sensing || null,
  };
}

export function buildAnalysisPrompt(decision, question = '', layer2 = null, intel = null) {
  const compact = compactDecision(decision);
  const compactL2 = compactLayer2(layer2);
  const compactIntel = intel && typeof intel === 'object' ? compactBandarIntel(intel) : null;
  const q = typeof question === 'string' ? question.trim().slice(0, 400) : '';
  const parts = [
    `SNAPSHOT DETERMINISTIK EOD (${compact.ticker}, data_as_of=${compact.data_as_of}, status=${compact.data_quality_status}):`,
    JSON.stringify(compact).slice(0, 4800),
  ];
  if (compactL2) {
    parts.push('\nDATA LAYER 2 (ORDER BOOK, TICK OFI, NERACA & DIVIDEN MCP MESINSAHAM):', JSON.stringify(compactL2).slice(0, 2200));
  }
  if (compactIntel && Object.keys(compactIntel).length) {
    parts.push('\n[INTEL BANDAR 21D & PROYEKSI SKENARIO]:', JSON.stringify(compactIntel).slice(0, 2000));
  }
  parts.push(
    q ? `\nPERTANYAAN PENGGUNA:\n${q}` : '\nBerikan Key Takeaways dan resume insight desk analyst atas seluruh data terkumpul ini.',
  );
  return parts.join('\n').slice(0, 9600);
}

export function compactRadar(radar) {
  if (!radar || typeof radar !== 'object') return {};
  const pickCandidate = (c) => {
    if (!c || typeof c !== 'object') return null;
    const out = {};
    for (const k of [
      'ticker', 'name', 'sector', 'sensingScore', 'tag', 'category', 'status',
      'close', 'chg1d', 'flow5d', 'flow10d', 'foreign5d', 'obi5', 'spreadBps',
      'altmanZ', 'perTtm', 'topBroker', 'why', 'warning',
    ]) {
      if (c[k] !== undefined) out[k] = c[k];
    }
    if (!Object.keys(out).length && c.symbol) out.symbol = c.symbol;
    return out;
  };
  const out = {};
  for (const [k, v] of Object.entries(radar)) {
    if (Array.isArray(v)) {
      out[k] = v.slice(0, 15).map((item) => (item && typeof item === 'object' ? pickCandidate(item) : item));
    } else if (typeof v === 'string') {
      out[k] = v.slice(0, 300);
    } else if (v == null || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    } else if (typeof v === 'object') {
      out[k] = Object.fromEntries(Object.entries(v).slice(0, 20));
    }
  }
  return out;
}

export function buildRadarPrompt(radar, question = '') {
  const q = typeof question === 'string' ? question.trim().slice(0, 400) : '';
  const serialized = JSON.stringify(compactRadar(radar)).slice(0, 12000);
  return [
    `SNAPSHOT RADAR SMART MONEY & LQ45 (dataAsOf=${radar?.dataAsOf || 'unknown'}):`,
    serialized,
    q ? `\nPERTANYAAN PENGGUNA:\n${q}` : '\nBerikan Key Takeaways utama dari hasil scan Smart Money, LQ45, Order Book, dan aliran broker tick hari ini.',
  ].join('\n');
}

function resolveModelChain(preferred) {
  const seen = new Set();
  const chain = [];
  for (const m of [preferred || DEFAULT_MODEL, ...FALLBACK_MODELS]) {
    const clean = typeof m === 'string' ? m.trim() : '';
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      chain.push(clean);
    }
  }
  return chain;
}

function isRetryableError(err) {
  const status = Number(err?.status) || 500;
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError' || /timeout|aborted|fetch failed/i.test(String(err?.message || ''))) {
    return true;
  }
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export const PER_MODEL_TIMEOUT_MS = 7500;
const ANALYZE_RATE_BUCKETS = new Map();
const ANALYZE_RATE_WINDOW_MS = 60_000;
const DEFAULT_ANALYZE_RATE_LIMIT = 20;

function checkAnalyzeRateLimit(request, limit = DEFAULT_ANALYZE_RATE_LIMIT, now = Date.now()) {
  if (!limit || limit <= 0) return null;
  const fwd = request.headers.get('x-forwarded-for');
  const ip = (fwd ? fwd.split(',')[0].trim() : null) || request.headers.get('x-real-ip') || 'local';
  const recent = (ANALYZE_RATE_BUCKETS.get(ip) || []).filter((ts) => now - ts < ANALYZE_RATE_WINDOW_MS);
  if (recent.length >= limit) {
    ANALYZE_RATE_BUCKETS.set(ip, recent);
    return Response.json(
      { error: 'Terlalu banyak permintaan analisa AI. Coba lagi dalam 1 menit.' },
      { status: 429, headers: { 'Retry-After': '60' } },
    );
  }
  recent.push(now);
  ANALYZE_RATE_BUCKETS.set(ip, recent);
  return null;
}

async function withTimeout(promise, ms, label) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Model ${label} melebihi batas waktu ${ms}ms.`);
      err.name = 'TimeoutError';
      err.status = 504;
      reject(err);
    }, ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}

export async function handleAnalyzePost(
  request,
  { createInteraction = null, timeoutMs = PER_MODEL_TIMEOUT_MS, rateLimitMax = DEFAULT_ANALYZE_RATE_LIMIT } = {},
) {
  const limited = checkAnalyzeRateLimit(request, rateLimitMax);
  if (limited) return limited;

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Body JSON tidak valid.' }, { status: 400 });
  }

  const mode = body?.mode === 'radar' ? 'radar' : body?.mode === 'intel-bandar' ? 'intel-bandar' : 'decision';
  if (mode === 'radar') {
    if (!body?.radar || typeof body.radar !== 'object') {
      return Response.json({ error: 'Payload radar harus berupa objek yang valid.' }, { status: 400 });
    }
  } else if (mode === 'intel-bandar') {
    if (!body?.intel || typeof body.intel !== 'object' || typeof body.intel.ticker !== 'string' || !body.intel.ticker.trim()) {
      return Response.json({ error: 'Payload intel harus menyertakan objek emiten yang valid.' }, { status: 400 });
    }
  } else {
    const decision = body?.decision;
    if (!decision || typeof decision !== 'object' || typeof decision.ticker !== 'string' || !decision.ticker.trim() || typeof decision.data_as_of !== 'string') {
      return Response.json({ error: 'Payload decision harus menyertakan ticker dan data_as_of.' }, { status: 400 });
    }
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    return Response.json(
      { error: 'GEMINI_API_KEY belum dikonfigurasi di server.' },
      { status: 503 },
    );
  }

  const models = resolveModelChain(process.env.GEMINI_MODEL || DEFAULT_MODEL);
  const input = mode === 'radar'
    ? buildRadarPrompt(body.radar, body?.question)
    : mode === 'intel-bandar'
      ? buildBandarIntelPrompt(body.intel, body?.question, { decision: body?.decision, layer2: body?.layer2 })
      : buildAnalysisPrompt(body.decision, body?.question, body?.layer2, body?.intel);
  const systemInstruction = mode === 'radar'
    ? RADAR_SYSTEM_INSTRUCTION
    : mode === 'intel-bandar'
      ? BANDAR_INTEL_SYSTEM_INSTRUCTION
      : SYSTEM_INSTRUCTION;

  const invoke = createInteraction || (async ({ model }) => {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: timeoutMs,
        retryOptions: { attempts: 1 },
      },
    });
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await withTimeout(
        ai.interactions.create(
          {
            model,
            system_instruction: systemInstruction,
            input,
            store: false,
            generation_config: {
              max_output_tokens: 1100,
              ...(model.includes('3.8') ? { thinking_level: 'low' } : {}),
            },
          },
          { timeout: timeoutMs, maxRetries: 0, signal: controller.signal },
        ),
        timeoutMs + 500,
        model,
      );
    } finally {
      clearTimeout(t);
    }
  });

  const attemptedModels = [];
  let lastErr = null;
  for (let idx = 0; idx < models.length; idx += 1) {
    const model = models[idx];
    attemptedModels.push(model);
    try {
      const interaction = await invoke({ model, input, systemInstruction });
      const text = interaction?.output_text?.trim()
        || interaction?.outputs?.map((o) => o?.text).filter(Boolean).join('\n').trim();
      if (!text) {
        lastErr = new Error('Model tidak mengembalikan teks analisa.');
        lastErr.status = 502;
        continue;
      }
      return Response.json({
        mode,
        ticker: mode === 'decision' ? body.decision.ticker : mode === 'intel-bandar' ? body.intel.ticker : null,
        data_as_of: mode === 'decision' ? body.decision.data_as_of : mode === 'intel-bandar' ? (body.intel.dataAsOf || null) : body.radar?.dataAsOf || null,
        data_quality_status: mode === 'decision' ? body.decision.data_quality_status : mode === 'intel-bandar' ? (body.intel.status || null) : null,
        model,
        fallbackUsed: idx > 0,
        attemptedModels,
        analysis: text,
      });
    } catch (err) {
      lastErr = err;
      const status = Number(err?.status) || 500;
      console.error('Gemini analyze attempt failed:', {
        mode,
        ticker: body?.decision?.ticker || body?.intel?.ticker || null,
        model,
        status,
        message: err?.message,
      });
      if (!isRetryableError(err)) break;
    }
  }

  const finalStatus = Number(lastErr?.status) || 500;
  if (finalStatus === 429) {
    return Response.json(
      { error: 'Kuota Gemini Free Tier sementara tercapai (429). Coba lagi beberapa saat.', attemptedModels },
      { status: 429 },
    );
  }
  return Response.json(
    { error: 'Model Gemini sementara padat atau gagal merespons di semua fallback. Coba lagi beberapa saat.', attemptedModels },
    { status: finalStatus === 503 ? 503 : 502 },
  );
}

export async function POST(request) {
  return handleAnalyzePost(request);
}
