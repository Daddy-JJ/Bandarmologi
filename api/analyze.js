import { GoogleGenAI } from '@google/genai';
import { checkSlidingRateLimit, readBoundedJson } from './_guard.js';

export const FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
const DEFAULT_MODEL = FALLBACK_MODELS[0];

const SYSTEM_INSTRUCTION = [
  'Anda adalah Analis Desk Saham BEI (Second Opinion & Key Takeaways) yang membaca snapshot deterministik Python + Layer 2 MCP Mesinsaham + Intel Bandar 21D.',
  'ATURAN ANTI-HALUSINASI & PRINSIP BANDARMOLOGY (WAJIB):',
  '1. DILARANG mengubah rating (A/B/C/D), verdict (BUY_SETUP/WATCHLIST_ACTIVE/WATCHLIST_PASSIVE/WAIT_AND_SEE), atau status gerbang Python.',
  '2. DILARANG mengarang angka harga, entry, SL, target, OBI, Altman Z, kepemilikan >=1%, atau metrik di luar JSON. Nilai null wajib disebut "tidak tersedia".',
  '3. Bedakan tegas FAKTA vs ESTIMASI vs OPINI/SKENARIO. Waspadai ILUSI KODE BROKER: kode broker adalah perantara (satu kode seperti AK bisa dipakai Foreign -F maupun Domestic -D), bukan identitas pemilik dana/beneficial owner.',
  '4. Baca arus Asing (Foreign Flow) bersama pergerakan harga & regime dominasi (FOREIGN/DOMESTIC/NETRAL): harga naik saat aliran dana turun di fase distribusi adalah ciri jebakan Mark Up (FOMO); harga ditekan tanpa distribusi besar di fase akumulasi adalah konteks Mark Down (tetap butuh trigger & SL, bukan sinyal beli otomatis).',
  '5. Jika status stale/insufficient/bootstrap (<10 sesi), awali dengan peringatan cakupan tersebut.',
  '6. Jika rating bukan A atau tradingPlan null, fokus pada blocker utama, konfirmasi antar layer, dan syarat validasi — jangan menyarankan beli langsung.',
  '7. Jawab ringkas dalam Bahasa Indonesia dengan 5 bagian berurutan: (1) Intisari Keputusan, (2) Konfluensi, Dominasi Asing/Domestik & Kontradiksi 3 Lapis, (3) Neraca & Risiko Utama, (4) Trigger, Harga Kunci & Batal, (5) Celah Data / Jawaban Spesifik. Pakai Markdown ### dan bullet - tanpa *** berlebih.',
].join('\n');

const RADAR_SYSTEM_INSTRUCTION = [
  'Anda adalah Analis Radar Smart Money & Konfluensi BEI yang merangkum hasil pemindaian 67 emiten Mesinsaham untuk trader individual.',
  'ATURAN ANTI-HALUSINASI & PRINSIP BANDARMOLOGY (WAJIB):',
  '1. DILARANG mengarang harga, ticker, kepemilikan >=1%, atau angka baru di luar JSON radar/aiBrief yang diberikan.',
  '2. Pisahkan emiten Konfluensi 2x & riwayat penuh vs emiten Bootstrap (<10 sesi) yang belum valid untuk konfirmasi tren 21D.',
  '3. Waspadai ILUSI KODE BROKER: broker code hanya metadata perantara (satu kode dapat dipakai pihak Foreign maupun Domestic), bukan beneficial owner; skor Sensing Awal bukan sinyal BUY otomatis.',
  '4. Pisahkan arus Asing vs Domestik terhadap aksi harga untuk mewaspadai jebakan Mark Up (harga naik saat flow keluar) maupun distribusi 1 hari yang berisik.',
  '5. Jawab padat dalam 4 bagian Bahasa Indonesia: (1) Ringkasan Pasar & Konfluensi 2x, (2) Top Screening Smart Money & Intel Bandar, (3) Jebakan Bootstrap, Mark Up & Likuiditas, (4) Prioritas Audit Berikutnya. Gunakan ### dan bullet -.',
].join('\n');

const BANDAR_INTEL_SYSTEM_INSTRUCTION = [
  'Anda adalah Analis Desk Intelijen Posisi Broker BEI yang membaca ringkasan deterministik Intel Bandar (21D, Top 1/3/5, denyut 3/5/21D, R1/Maks) + Decision v1 + Layer 2.',
  'ATURAN ANTI-HALUSINASI & PRINSIP BANDARMOLOGY (WAJIB):',
  '1. DILARANG mengubah rating Decision v1, verdict, atau proyeksi R1/MAX Python. Bila R1/MAX null, jelaskan blocker-nya.',
  '2. DILARANG mengarang angka baru atau data kepemilikan di luar JSON. Field null wajib disebut "tidak tersedia".',
  '3. Waspadai ILUSI KODE BROKER: kode broker adalah perantara (dapat dipakai pihak Foreign -F maupun Domestic -D), bukan beneficial owner.',
  '4. Pisahkan Akumulator Inti (>=1% vol, konsistensi >=55%) dari Kandidat Gagal Gate dan data Tilt "BELUM TERUKUR"; baca arus net terhadap harga agar tidak terjebak Mark Up (extended/distribusi) atau salah mengartikan posisi underwater sebagai sinyal beli otomatis.',
  '5. Jawab ringkas dalam Bahasa Indonesia dengan 5 bagian: (1) Intisari & Posisi Akumulator, (2) Konfluensi 3 Lapis, (3) Dominasi Asing/Domestik & Denyut 3/5/21D, (4) Skenario R1/Maks & Syarat Batal, (5) Celah Data / Jawaban Spesifik. Pakai ### dan bullet - tanpa *** berlebih.',
].join('\n');

const fmtIdr = (v) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 'tidak tersedia';
  const sign = v > 0 ? '+' : v < 0 ? '-' : '';
  const av = Math.abs(v);
  if (av >= 1e12) return `${sign}Rp ${(av / 1e12).toFixed(2)} T`;
  if (av >= 1e9) return `${sign}Rp ${(av / 1e9).toFixed(1)} M`;
  if (av >= 1e6) return `${sign}Rp ${Math.round(av / 1e6)} Jt`;
  return `${sign}Rp ${Math.round(av).toLocaleString('en-US')}`;
};

const fmtPrice = (v) => (typeof v === 'number' && Number.isFinite(v) ? `Rp ${Math.round(v).toLocaleString('en-US')}` : 'tidak tersedia');
const fmtPct = (v, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(d)}%` : 'tidak tersedia');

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
    sensingScore: item.sensingScore ?? null,
    sensingTag: item.sensingTag ?? null,
    confluence2x: item.confluence2x || null,
    aiBrief: item.aiBrief || null,
    leader,
    leaderCandidate: candidate,
    ineligibleReasons: (camp.ineligibleReasons || []).slice(0, 2),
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
    insights: (item.insights || []).slice(0, 4),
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
  const compact = compactBandarIntel(intel);
  const parts = [];
  if (compact.aiBrief) {
    parts.push(`RINGKASAN DETERMINISTIK (AI BRIEF ${compact.ticker}):`, JSON.stringify(compact.aiBrief).slice(0, 1200));
  }
  const intelSlim = { ...compact };
  delete intelSlim.aiBrief;
  parts.push(
    `SNAPSHOT INTEL BANDAR (${compact.ticker || 'unknown'}, dataAsOf=${compact.dataAsOf || 'unknown'}):`,
    JSON.stringify(intelSlim).slice(0, 2200),
  );
  const decSummary = summarizeDecisionForIntel(context?.decision);
  if (decSummary) {
    parts.push('[DECISION V1]:', JSON.stringify(decSummary).slice(0, 1000));
  }
  const l2Summary = compactLayer2(context?.layer2);
  if (l2Summary) {
    parts.push('[LAYER 2 (OB/TICK/NERACA)]:', JSON.stringify(l2Summary).slice(0, 1000));
  }
  parts.push(
    'PATUHI ATURAN ANTI-HALUSINASI: JANGAN mengarang angka/level di luar JSON; nyatakan null sebagai tidak tersedia.',
    q
      ? `PERTANYAAN PENGGUNA:\n${q}`
      : 'Berikan intisari keputusan, konfluensi 3 lapis, posisi akumulator 21D, denyut 3/5/21D, serta syarat & risikonya.',
  );
  return parts.join('\n').slice(0, 5600);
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

  const rawDom = Array.isArray(d?.calendar?.dominance) ? d.calendar.dominance : [];
  let dominanceSummary = null;
  if (rawDom.length) {
    const counts = { FOREIGN: 0, DOMESTIC: 0, NETRAL: 0 };
    let latestRegime = null;
    for (const row of rawDom) {
      const reg = row?.r;
      if (reg === 'FOREIGN' || reg === 'DOMESTIC' || reg === 'NETRAL') {
        counts[reg] += 1;
        latestRegime = reg;
      }
    }
    dominanceSummary = { ...counts, latest: latestRegime };
  }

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
    dominanceSummary,
    topCampaigns,
  };
}

function compactLayer2(layer2) {
  if (!layer2 || typeof layer2 !== 'object') return null;
  const rawOb = layer2.orderBook;
  const ob = rawOb && typeof rawOb === 'object'
    ? {
        trade_date: rawOb.tradeDate ?? rawOb.trade_date,
        slot: rawOb.slot,
        spread_ticks: rawOb.spreadTicks ?? rawOb.spread_ticks,
        spread_bps: rawOb.spreadBps ?? rawOb.spread_bps,
        micro_bps: rawOb.microBps ?? rawOb.micro_bps,
        obi1: rawOb.obi1,
        obi5: rawOb.obi5,
        obi10: rawOb.obi10,
        bid_wall_p: rawOb.bidWallPrice ?? rawOb.bid_wall_p,
        bid_wall_v: rawOb.bidWallVol ?? rawOb.bid_wall_v,
        off_wall_p: rawOb.offWallPrice ?? rawOb.off_wall_p,
        off_wall_v: rawOb.offWallVol ?? rawOb.off_wall_v,
        impact_buy_100m: rawOb.impactBuy100m ?? rawOb.impact_buy_100m,
        impact_buy_1b: rawOb.impactBuy1b ?? rawOb.impact_buy_1b,
      }
    : null;
  const rawF = layer2.fundamentals;
  const f = rawF && typeof rawF === 'object'
    ? {
        fetched_at: rawF.fetchedAt ?? rawF.fetched_at,
        per_ttm: rawF.perTtm ?? rawF.per_ttm,
        pbv: rawF.pbv,
        roe: rawF.roe,
        der: rawF.der,
        current_ratio: rawF.currentRatio ?? rawF.current_ratio,
        altman_z: rawF.altmanZ ?? rawF.altman_z,
        altman_zona: rawF.altmanZona ?? rawF.altman_zona,
        piotroski: rawF.piotroski,
        dividend_yield: rawF.dividendYield ?? rawF.dividend_yield,
        cash: rawF.cash,
        net_debt: rawF.netDebt ?? rawF.net_debt,
        fcf_ttm: rawF.fcfTtm ?? rawF.fcf_ttm,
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
  const parts = [];
  if (compactIntel?.aiBrief) {
    parts.push(`RINGKASAN CEPAT (${compact.ticker}):`, JSON.stringify(compactIntel.aiBrief).slice(0, 1000));
  }
  parts.push(
    `SNAPSHOT DETERMINISTIK EOD (${compact.ticker}, data_as_of=${compact.data_as_of}, status=${compact.data_quality_status}):`,
    JSON.stringify(compact).slice(0, 2600),
  );
  if (compactL2) {
    parts.push('DATA LAYER 2 (OB, TICK, NERACA & DIVIDEN):', JSON.stringify(compactL2).slice(0, 1100));
  }
  if (compactIntel && Object.keys(compactIntel).length) {
    const slim = { ...compactIntel };
    delete slim.aiBrief;
    parts.push('[INTEL BANDAR 21D & PROYEKSI SKENARIO]:', JSON.stringify(slim).slice(0, 1200));
  }
  parts.push(
    q ? `PERTANYAAN PENGGUNA:\n${q}` : 'Berikan Key Takeaways dan resume insight desk analyst atas seluruh data terkumpul ini.',
  );
  return parts.join('\n').slice(0, 5800);
}

export function compactRadar(radar) {
  if (!radar || typeof radar !== 'object') return {};
  const pickCandidate = (c) => {
    if (!c || typeof c !== 'object') return null;
    const out = {};
    for (const k of [
      'ticker', 'name', 'sector', 'inLq45', 'rating', 'sensingScore', 'sensingTag', 'tag', 'category', 'status',
      'bootstrap', 'bootstrapStatus', 'close', 'chg1d', 'changePct', 'flow5d', 'flow10d', 'foreign5d', 'foreignNet1d',
      'obi5', 'spreadBps', 'tickForeignPct', 'altmanZona', 'altmanZ', 'perTtm', 'topBroker',
      'reasons', 'sensingReasons', 'why', 'warning', 'confluence2x',
    ]) {
      if (c[k] !== undefined) out[k] = c[k];
    }
    if (!Object.keys(out).length && c.symbol) out.symbol = c.symbol;
    return out;
  };
  const out = {};
  for (const [k, v] of Object.entries(radar)) {
    if (k === 'aiBrief' && v && typeof v === 'object') {
      out.aiBrief = v;
    } else if (Array.isArray(v)) {
      out[k] = v.slice(0, 12).map((item) => (item && typeof item === 'object' ? pickCandidate(item) : item));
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
  const compacted = compactRadar(radar);
  const parts = [`SNAPSHOT RADAR SMART MONEY & KONFLUENSI (dataAsOf=${radar?.dataAsOf || 'unknown'}):`];
  if (compacted.aiBrief) {
    parts.push('RINGKASAN TERPADU (AI BRIEF):', JSON.stringify(compacted.aiBrief).slice(0, 2200));
    if (compacted.universeSummary) {
      parts.push('RINGKASAN UNIVERSE:', JSON.stringify(compacted.universeSummary).slice(0, 500));
    }
  } else {
    parts.push(JSON.stringify(compacted).slice(0, 3200));
  }
  parts.push(q ? `PERTANYAAN PENGGUNA:\n${q}` : 'Berikan Key Takeaways utama hasil scan Smart Money, Intel Bandar, dan Konfluensi 2x hari ini.');
  return parts.join('\n').slice(0, 3600);
}

const CONGLOMERATE_SYSTEM_INSTRUCTION = `Kamu adalah Analis Rotasi Konglomerasi & Aliran Dana BEI senior berbahasa Indonesia.
Jawab ringkas dan berbasis data JSON yang diberikan saja (anti-halusinasi).
Format jawaban menjadi 3 subjudul:
1) Rotasi Sektor & Grup Terkuat vs Terlemah
2) Konfluensi Aliran Asing & Anchor Broker 21D pada Anggota Grup
3) Catatan Risiko & Guardrail (broker summary != beneficial owner resmi)`;

const BROKER_PNL_SYSTEM_INSTRUCTION = `Anda adalah Analis Posisi Broker & Transaction P/L BEI berbahasa Indonesia.
ATURAN ANTI-HALUSINASI (WAJIB):
1. Hanya bahas angka dari JSON P/L broker (Realized P/L, Floating P/L, Net Lot, Avg Cost, Kemurnian/Purity, Jarak Harga vs Cost). Jangan mengarang rating A-D, Order Book, atau Altman Z yang tidak ada di payload.
2. Ingatkan bahwa broker summary mencerminkan aktivitas perantara (bisa multi-klien Foreign -F dan Domestic -D), bukan kepemilikan penuh satu akun.
3. Jawab padat dalam 3 bagian dengan ### dan bullet -: (1) Posisi Untung Teratas & Kemurnian, (2) Sisi Tekanan / Rugi Mengambang, (3) Risiko Churning & Guardrail.`;

export function buildConglomeratePrompt(conglomerates = {}, dataAsOf = null, question = '') {
  const q = typeof question === 'string' ? question.trim().slice(0, 400) : '';
  const groups = (conglomerates?.groups || []).slice(0, 12).map((g) => ({
    name: g.name,
    avgChangePct: g.avgChangePct,
    foreignNet1d: g.foreignNet1d,
    totalTurnover1d: g.totalTurnover1d,
    stance: g.stance,
    topMover: g.topMover,
    leaderCampaign21d: g.leaderCampaign21d,
  }));
  const payload = JSON.stringify({ dataAsOf, kpis: conglomerates?.kpis, groups }).slice(0, 3600);
  return `RINGKASAN KONGLOMERASI BEI:\n${payload}\n${q ? `PERTANYAAN:\n${q}` : 'Analisa rotasi konglomerasi dan arus asing grup hari ini.'}`;
}

export function buildBrokerPnlPrompt(ticker, pnl = {}, question = '') {
  const q = typeof question === 'string' ? question.trim().slice(0, 400) : '';
  const compacted = { ticker, lastClose: pnl?.lastClose, windows: pnl?.windows };
  return `DATA BROKER P/L (${ticker}):\n${JSON.stringify(compacted).slice(0, 3400)}\n${q ? `PERTANYAAN:\n${q}` : `Analisa posisi untung/rugi (Realized & Floating P/L) broker aktif di ${ticker}.`}`;
}

/** Deterministic non-LLM fallback report when Gemini is busy, timed out, or unconfigured. */
export function buildDeterministicFallbackAnalysis(mode, body = {}, aiErrorReason = '') {
  const note = aiErrorReason
    ? `> **Catatan Layanan AI:** ${aiErrorReason}. Menampilkan **Ringkasan Deterministik Engine Python** (bebas halusinasi).\n\n`
    : '';

  if (mode === 'radar') {
    const r = body?.radar || {};
    const b = r.aiBrief || {};
    const c = b.counts || {};
    const smList = (b.topSmartMoney || r.topCandidates || []).slice(0, 5).map((x) => {
      const t = x.t || x.ticker;
      const sc = x.sc ?? x.sensingScore ?? '—';
      const why = x.why || (Array.isArray(x.reasons) ? x.reasons.join('; ') : '') || x.sensingTag || x.tag || 'Sinyal awal';
      const boot = x.boot || (x.bootstrap?.isBootstrapping ? `${x.bootstrap.observedFlowSessions ?? 0}/${x.bootstrap.requiredFlowSessions ?? 10}` : '');
      return `- **${t}** (Sensing ${sc}${boot ? `, boot ${boot}` : ''}): ${why}`;
    }).join('\n') || '- Tidak ada kandidat aktif pada snapshot ini.';

    const cfList = (b.topConfluence || []).slice(0, 5).map((x) =>
      `- **${x.t}** (${x.tier || '2X'}): Smart Money ${x.sc ?? '—'} + Akumulator **${x.brk || '—'}** (${x.phase || '—'}, gap ${fmtPct(x.gapPct)})`,
    ).join('\n') || '- Belum ada emiten yang lolos Konfluensi 2x penuh.';

    const domList = (b.dominantBrokers || r.dominantBrokers || []).slice(0, 4).map((d) =>
      `- **${d.brk || d.brokerCode}** (${d.type || d.brokerType || '—'}): ${d.net || fmtIdr(d.netValueTotal)}`,
    ).join('\n') || '- Data agregasi broker dominan tidak tersedia.';

    return `${note}### 1. Ringkasan Pasar & Konfluensi 2x (${r.dataAsOf || b.asOf || 'terbaru'})
- Terpantau **${c.total ?? (r.topCandidates?.length || '—')} emiten** (${c.confluence2x ?? '—'} Konfluensi 2x, ${c.smStrong ?? '—'} Smart Money Kuat, ${c.intelValid ?? '—'} Akumulator Valid 21D, ${c.bootstrap ?? '—'} Bootstrap).
${cfList}

### 2. Sorotan Screening Smart Money
${smList}

### 3. Broker Dominan Lintas Universe (Metadata Perantara)
${domList}

### 4. Prioritas Audit Berikutnya
- Utamakan audit emiten berlabel **Konfluensi 2x** yang tidak sedang *extended* (>12% di atas cost) di halaman **Decision & Rencana** untuk cek Rating A/B, Entry, dan Stop Loss.
- Perlakukan emiten **Bootstrap** (<10 atau <21 sesi) hanya sebagai pantauan awal sampai cakupan riwayat terpenuhi.`;
  }

  if (mode === 'conglomerate') {
    const cg = body?.conglomerates || {};
    const k = cg.kpis || {};
    const lines = (cg.groups || []).slice(0, 5).map((g) =>
      `- **${g.name}**: avg ${fmtPct(g.avgChangePct)} · Asing ${fmtIdr(g.foreignNet1d)} · Turnover ${fmtIdr(g.totalTurnover1d)} · Stance **${g.stance}**${g.leaderCampaign21d ? ` (Leader 21D: ${g.leaderCampaign21d.ticker} ${g.leaderCampaign21d.brokerCode})` : ''}`,
    ).join('\n') || '- Data kelompok konglomerasi belum tersedia.';
    return `${note}### 1. Rotasi Konglomerasi Utama (${body?.dataAsOf || 'terbaru'})
- Grup Terkuat: **${k.topGainer?.name || '—'}** (${fmtPct(k.topGainer?.avgChangePct)}) · Terlemah: **${k.topLoser?.name || '—'}** (${fmtPct(k.topLoser?.avgChangePct)}).
- Arus Asing Terbesar: **${k.topForeignInflow?.name || '—'}** (${fmtIdr(k.topForeignInflow?.foreignNet1d)}) vs Outflow: **${k.topForeignOutflow?.name || '—'}** (${fmtIdr(k.topForeignOutflow?.foreignNet1d)}).

### 2. Peta Grup Likuid
${lines}

### 3. Guardrail Analisa Grup
- Afiliasi konglomerasi dipakai untuk melihat konfluensi tema/arus sektoral; keputusan entry tetap wajib lulus **Decision Engine & Stop Loss**.`;
  }

  if (mode === 'broker-pnl') {
    const t = body?.ticker || '—';
    const w = body?.pnl?.windows?.['5D'] || body?.pnl?.windows?.['1D'] || {};
    const rows = Array.isArray(w.rows) ? w.rows : [];
    const topProfit = Array.isArray(w.topProfit)
      ? w.topProfit
      : rows.filter((r) => (r.totalPnl ?? 0) > 0).sort((a, b) => (b.totalPnl ?? 0) - (a.totalPnl ?? 0));
    const topLoss = Array.isArray(w.topLoss)
      ? w.topLoss
      : rows.filter((r) => (r.totalPnl ?? 0) < 0).sort((a, b) => (a.totalPnl ?? 0) - (b.totalPnl ?? 0));
    const prof = topProfit.slice(0, 3).map((b) => `- **${b.code}** (${b.origin}): Total P/L ${fmtIdr(b.totalPnl)} (Realized ${fmtIdr(b.realizedPnl)}, Floating ${fmtIdr(b.floatingPnl)})`).join('\n') || '- Belum ada estimasi P/L profit.';
    const loss = topLoss.slice(0, 3).map((b) => `- **${b.code}** (${b.origin}): Total P/L ${fmtIdr(b.totalPnl)} (Realized ${fmtIdr(b.realizedPnl)}, Floating ${fmtIdr(b.floatingPnl)})`).join('\n') || '- Belum ada estimasi P/L rugi.';
    return `${note}### 1. Estimasi P/L Broker Aktif (${t} · ${w.sessions || 1}S)
${prof}

### 2. Sisi Tekanan / Rugi
${loss}

### 3. Catatan Kontrak
- Realized & Floating P/L dihitung dari riwayat broksum terpantau (perantara), bukan posisi penuh akun/portofolio tunggal.`;
  }

  const d = body?.decision || null;
  const intel = body?.intel || null;
  const l2 = body?.layer2 || null;
  const brief = intel?.aiBrief || null;
  const ticker = intel?.ticker || d?.ticker || '—';
  const rating = d?.rating || intel?.decisionRating || '—';
  const action = d?.decision || intel?.decisionAction || 'Bootstrap / Belum Terklasifikasi';
  const facts = brief?.facts?.length
    ? brief.facts.map((f) => `- ${f}`).join('\n')
    : [
        intel?.campaign?.leader
          ? `- Akumulator inti **${intel.campaign.leader.brokerCode}**: ${fmtIdr(intel.campaign.leader.netValue)} (cost ${fmtPrice(intel.campaign.leader.netCost)})`
          : null,
        d?.flow ? `- Flow Decision v1: **${d.flow}** · Fase: **${d.phase || '—'}**` : null,
        l2?.orderBook?.obi5 != null ? `- Order Book (${l2.orderBook.slot || 'EOD'}): OBI5 ${l2.orderBook.obi5.toFixed(2)}` : null,
      ].filter(Boolean).join('\n') || '- Bukti akumulasi material belum cukup.';

  const risks = brief?.risks?.length
    ? brief.risks.map((r) => `- ${r}`).join('\n')
    : [
        d?.whyNotBuyNow ? `- Blocker Decision v1: ${d.whyNotBuyNow}` : null,
        intel?.positionContext?.underwater ? `- Bandar posisi *underwater* (${fmtPct(intel.positionContext.costGapPct)}) — bukan jaminan pantulan otomatis.` : null,
        ...(Array.isArray(d?.invalidationConditions) ? d.invalidationConditions.slice(0, 2).map((c) => `- Batal jika: ${c}`) : []),
      ].filter(Boolean).join('\n') || '- Tetap patuhi batas Stop Loss Decision Engine.';

  const sc = brief?.scenarios || {};
  const r1 = sc.r1 ?? intel?.projection?.r1 ?? null;
  const mx = sc.max ?? intel?.projection?.max ?? null;
  const sup = sc.nearestSupply ?? intel?.positionContext?.nearestSupplyReference ?? null;
  const plan = d?.tradingPlan;
  const trigger = d?.nextReviewTrigger || d?.requiredConfirmation?.[0] || 'Tunggu pembaruan EOD dan konfirmasi arus beli bersih berikutnya.';

  return `${note}### 1. Intisari Keputusan (${ticker})
- ${brief?.headline || `**${ticker}**: Rating **${rating}** · Keputusan **${action}** · Harga terakhir ${fmtPrice(intel?.lastClose ?? d?.fact?.lastClose)}.`}
- Waspadai **ilusi kode broker**: kode broker hanya perantara transaksi (dapat dipakai pihak Foreign maupun Domestic), bukan identitas pemilik dana (*beneficial owner*). Baca arus net bersama harga dan regime dominasi (FOREIGN/DOMESTIC/NETRAL).

### 2. Bukti Terukur (3 Lapis)
${facts}

### 3. Risiko, Blocker & Celah Data
${risks}

### 4. Skenario, Harga Kunci & Pemicu Review
- **Rencana Eksekusi Decision v1:** ${plan ? `Entry ${fmtPrice(plan.entryZone?.low ?? plan.entryLow)}–${fmtPrice(plan.entryZone?.high ?? plan.entryHigh)} · SL ${fmtPrice(plan.stopLoss?.price ?? plan.stopLoss)} · TP1 ${fmtPrice(plan.tp1?.price ?? plan.tp1)}` : 'Belum ada setup beli aktif (null)'}.
- **Proyeksi Intel 21D:** R1 ${r1 != null ? `${fmtPrice(r1)} (${fmtPct(sc.upsideR1Pct ?? intel?.projection?.upsideR1Pct)})` : 'tidak tersedia (ditolak gate)'} · Maks ${mx != null ? fmtPrice(mx) : 'tidak tersedia'} · Ref. Suplai ${fmtPrice(sup)}.
- **Pantau Berikutnya:** ${trigger}`;
}

function resolveModelChain(preferred, tier = 'fast') {
  const seen = new Set();
  const base = tier === 'deep'
    ? ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']
    : FALLBACK_MODELS;
  const chain = [];
  for (const m of [preferred || base[0], ...base]) {
    const clean = typeof m === 'string' ? m.trim() : '';
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      chain.push(clean);
    }
  }
  return chain;
}

function isRetryableError(err) {
  const status = err?.status !== undefined ? Number(err.status) : null;
  const msg = String(err?.message || '');
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError' || /timeout|aborted|fetch failed|network|ECONNRESET|ETIMEDOUT/i.test(msg)) {
    return true;
  }
  if (status === null || Number.isNaN(status)) return true;
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export const TOTAL_BUDGET_MS = 25000;
export const PER_MODEL_TIMEOUT_MS = 9500;
const ANALYZE_RATE_BUCKETS = new Map();
const ANALYZE_RATE_WINDOW_MS = 60_000;
const DEFAULT_ANALYZE_RATE_LIMIT = 20;

function checkAnalyzeRateLimit(request, limit = DEFAULT_ANALYZE_RATE_LIMIT, now = Date.now()) {
  return checkSlidingRateLimit({
    buckets: ANALYZE_RATE_BUCKETS,
    request,
    limit,
    windowMs: ANALYZE_RATE_WINDOW_MS,
    errorMessage: 'Terlalu banyak permintaan analisa AI. Coba lagi dalam 1 menit.',
    now,
  });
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
  { createInteraction = null, timeoutMs = PER_MODEL_TIMEOUT_MS, totalBudgetMs = TOTAL_BUDGET_MS, rateLimitMax = DEFAULT_ANALYZE_RATE_LIMIT } = {},
) {
  const limited = checkAnalyzeRateLimit(request, rateLimitMax);
  if (limited) return limited;

  const parsed = await readBoundedJson(request);
  if (parsed.error) return parsed.error;
  const body = parsed.data;

  const mode = ['radar', 'intel-bandar', 'conglomerate', 'broker-pnl'].includes(body?.mode) ? body.mode : 'decision';
  if (mode === 'radar') {
    if (!body?.radar || typeof body.radar !== 'object') {
      return Response.json({ error: 'Payload radar harus berupa objek yang valid.' }, { status: 400 });
    }
  } else if (mode === 'intel-bandar') {
    if (!body?.intel || typeof body.intel !== 'object' || typeof body.intel.ticker !== 'string' || !body.intel.ticker.trim()) {
      return Response.json({ error: 'Payload intel harus menyertakan objek emiten yang valid.' }, { status: 400 });
    }
  } else if (mode === 'conglomerate') {
    if (!body?.conglomerates || typeof body.conglomerates !== 'object') {
      return Response.json({ error: 'Payload conglomerates harus berupa objek yang valid.' }, { status: 400 });
    }
  } else if (mode === 'broker-pnl') {
    if (typeof body?.ticker !== 'string' || !body.ticker.trim() || !body?.pnl || typeof body.pnl !== 'object') {
      return Response.json({ error: 'Payload broker-pnl harus menyertakan ticker dan pnl.' }, { status: 400 });
    }
  } else {
    const decision = body?.decision;
    if (!decision || typeof decision !== 'object' || typeof decision.ticker !== 'string' || !decision.ticker.trim() || typeof decision.data_as_of !== 'string') {
      return Response.json({ error: 'Payload decision harus menyertakan ticker dan data_as_of.' }, { status: 400 });
    }
  }

  const allowFallback = body?.allowDeterministicFallback === true;
  const tickerOut = mode === 'decision' ? body.decision.ticker : mode === 'intel-bandar' ? body.intel.ticker : mode === 'broker-pnl' ? body.ticker : null;
  const asOfOut = mode === 'decision' ? body.decision.data_as_of : mode === 'intel-bandar' ? (body.intel.dataAsOf || null) : mode === 'conglomerate' ? (body.dataAsOf || null) : mode === 'broker-pnl' ? (body.dataAsOf || null) : body.radar?.dataAsOf || null;
  const qualityOut = mode === 'decision' ? body.decision.data_quality_status : mode === 'intel-bandar' ? (body.intel.status || null) : null;

  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    if (allowFallback) {
      return Response.json({
        mode,
        ticker: tickerOut,
        data_as_of: asOfOut,
        data_quality_status: qualityOut,
        model: 'deterministic-engine',
        source: 'deterministic-fallback',
        fallbackUsed: true,
        aiErrorReason: 'GEMINI_API_KEY belum dikonfigurasi',
        attemptedModels: [],
        analysis: buildDeterministicFallbackAnalysis(mode, body, 'GEMINI_API_KEY belum dikonfigurasi di server'),
      });
    }
    return Response.json({ error: 'GEMINI_API_KEY belum dikonfigurasi di server.' }, { status: 503 });
  }

  const tier = body?.tier === 'deep' ? 'deep' : body?.tier === 'fast' ? 'fast' : 'env';
  const models = resolveModelChain(
    tier === 'env' ? (process.env.GEMINI_MODEL || DEFAULT_MODEL) : null,
    tier === 'deep' ? 'deep' : 'fast',
  );
  const input = mode === 'radar'
    ? buildRadarPrompt(body.radar, body?.question)
    : mode === 'intel-bandar'
      ? buildBandarIntelPrompt(body.intel, body?.question, { decision: body?.decision, layer2: body?.layer2 })
      : mode === 'conglomerate'
        ? buildConglomeratePrompt(body.conglomerates, body?.dataAsOf, body?.question)
        : mode === 'broker-pnl'
          ? buildBrokerPnlPrompt(body.ticker, body.pnl, body?.question)
          : buildAnalysisPrompt(body.decision, body?.question, body?.layer2, body?.intel);
  const systemInstruction = mode === 'radar'
    ? RADAR_SYSTEM_INSTRUCTION
    : mode === 'intel-bandar'
      ? BANDAR_INTEL_SYSTEM_INSTRUCTION
      : mode === 'conglomerate'
        ? CONGLOMERATE_SYSTEM_INSTRUCTION
        : mode === 'broker-pnl'
          ? BROKER_PNL_SYSTEM_INSTRUCTION
          : SYSTEM_INSTRUCTION;

  const invoke = createInteraction || (async ({ model, attemptTimeoutMs }) => {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: attemptTimeoutMs,
        retryOptions: { attempts: 1 },
      },
    });
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), attemptTimeoutMs);
    const useLowThinking = model.includes('gemini-4') || model.includes('3.8');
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
              ...(useLowThinking ? { thinking_level: 'low' } : {}),
            },
          },
          { timeout: attemptTimeoutMs, maxRetries: 0, signal: controller.signal },
        ),
        attemptTimeoutMs + 500,
        model,
      );
    } finally {
      clearTimeout(t);
    }
  });

  const startedAt = Date.now();
  const attemptedModels = [];
  let lastErr = null;
  for (let idx = 0; idx < models.length; idx += 1) {
    const elapsed = Date.now() - startedAt;
    const remaining = totalBudgetMs - elapsed;
    if (remaining < 2500) break;
    const attemptsLeft = models.length - idx;
    const attemptTimeoutMs = Math.max(3000, Math.min(timeoutMs, Math.floor(remaining / Math.max(1, attemptsLeft > 1 ? 1.5 : 1))));

    const model = models[idx];
    attemptedModels.push(model);
    try {
      const interaction = await invoke({ model, input, systemInstruction, attemptTimeoutMs });
      const text = interaction?.output_text?.trim()
        || interaction?.outputs?.map((o) => o?.text).filter(Boolean).join('\n').trim();
      if (!text) {
        lastErr = new Error('Model tidak mengembalikan teks analisa.');
        lastErr.status = 502;
        continue;
      }
      return Response.json({
        mode,
        ticker: tickerOut,
        data_as_of: asOfOut,
        data_quality_status: qualityOut,
        model,
        source: 'gemini',
        fallbackUsed: idx > 0,
        attemptedModels,
        analysis: text,
      });
    } catch (err) {
      lastErr = err;
      const status = Number(err?.status) || 500;
      console.error('Gemini analyze attempt failed:', {
        mode,
        ticker: tickerOut,
        model,
        status,
        message: err?.message,
      });
      if (!isRetryableError(err)) break;
    }
  }

  const finalStatus = Number(lastErr?.status) || 500;
  const reasonLabel = finalStatus === 429
    ? 'Kuota Gemini Free Tier sementara tercapai (429)'
    : finalStatus === 504
      ? 'Waktu respons Gemini melampaui batas (504)'
      : 'Model Gemini sementara padat atau jaringan gagal merespons';

  if (allowFallback) {
    return Response.json({
      mode,
      ticker: tickerOut,
      data_as_of: asOfOut,
      data_quality_status: qualityOut,
      model: 'deterministic-engine',
      source: 'deterministic-fallback',
      fallbackUsed: true,
      aiErrorReason: reasonLabel,
      attemptedModels,
      analysis: buildDeterministicFallbackAnalysis(mode, body, reasonLabel),
    });
  }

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
