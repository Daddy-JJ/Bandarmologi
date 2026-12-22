import {
  brokerLegendHtml,
  brokerTagHtml,
  buildFreshnessStripHtml,
  callMcpTool,
  computeScreenerDiff,
  esc,
  fmtIDR,
  fmtPct,
  fmtPrice,
  getBrokerMeta,
  initQuickJump,
  loadCustomWatchlist,
  num,
  parseWatchlistTickers,
  renderAiMarkdown,
  renderWindowDivergingBars,
  requestAiAnalysis,
  saveCustomWatchlist,
  saveScreenerSnapshot,
  termTipHtml,
} from './lib.js';

const intelAiCache = new Map();

const STATUS_META = {
  ok: { label: 'Akumulator Valid', tone: 'good' },
  no_campaign: { label: 'Gagal Gate 21D', tone: 'wait' },
  insufficient_window: { label: 'Data Belum Cukup', tone: 'unavail' },
  bootstrap: { label: 'Histori Singkat', tone: 'unavail' },
  insufficient: { label: 'Tidak Cukup', tone: 'unavail' },
};

const PHASE_META = {
  ACCELERATING: { label: 'Meningkat (Akselerasi)', tone: 'good' },
  FADING: { label: 'Melambat (Fading)', tone: 'wait' },
  REVERSING: { label: 'Berbalik Arah', tone: 'bad' },
  UNAVAILABLE: { label: 'Belum Terukur', tone: 'unavail' },
};

const SENSING_META = {
  STRONG_EARLY_ACC: { label: 'Akumulasi Kuat', tone: 'good' },
  WATCH_SMART_MONEY: { label: 'Pantau Smart Money', tone: 'wait' },
  NEUTRAL: { label: 'Netral', tone: 'unavail' },
  DISTRIBUTION_ALERT: { label: 'Waspada Distribusi', tone: 'bad' },
};

const FLAG_SHORT_REASON = {
  LEADER_NOT_MATERIAL: 'Porsi net lot <1% volume',
  CANDIDATE_FAILED_CAMPAIGN_GATES: 'Kandidat gagal gate 21D',
  NO_CAMPAIGN: 'Belum ada kampanye beli',
  WINDOW_VOLUME_UNAVAILABLE: 'Volume EOD belum tersedia',
  R1_BELOW_MARKET: 'Proyeksi di bawah pasar',
  MAX_BELOW_MARKET: 'Proyeksi di bawah pasar',
  INSUFFICIENT_WINDOW: 'Histori <21 sesi',
  AVG_COST_UNAVAILABLE: 'Net cost belum stabil',
};

const LENS_META = {
  confluence: {
    badge: 'Konfluensi 2x',
    explain: 'Menampilkan emiten yang lolos <b>Smart Money + Intel Bandar 21D sekaligus</b>: minat jangka pendek (Sensing positif) bertemu Akumulator Inti Valid 21 sesi yang sedang menguat/bertahan.',
  },
  smart_money: {
    badge: 'Screening Smart Money',
    explain: 'Menampilkan kandidat dengan sinyal <b>Akumulasi Awal Kuat</b> atau <b>Pantau Smart Money</b> (skor Sensing 0–100 dari asing harian, Order Book OBI5, Tick OFI, &amp; Altman Z). Emiten <i>Histori Singkat (&lt;10 sesi)</i> tetap terlihat dengan catatan kehati-hatian.',
  },
  intel_bandar: {
    badge: 'Screening Intel Bandar 21D',
    explain: 'Menampilkan hasil validasi <b>Akumulator Inti 21 Sesi</b> (Top-3 net buyer ≥1% volume, cakupan ≥80%, konsistensi beli ≥55%). Gunakan dropdown Status untuk melihat kandidat gagal gate atau histori singkat 21D.',
  },
  all: {
    badge: 'Semua Terpantau',
    explain: 'Menampilkan seluruh universe terpantau (LQ45, Watchlist Inti, dan Radar Dinamis), diurutkan dengan prioritas Konfluensi 2x dan Akumulator Inti Valid di bagian atas.',
  },
};

const DECISION_ACTION_LABEL = {
  BUY_SETUP: 'Layak Setup Beli',
  WATCHLIST_ACTIVE: 'Pantau Ketat',
  WATCHLIST_PASSIVE: 'Pantau Pasif',
  WAIT_AND_SEE: 'Tunggu & Pantau (WAIT)',
};

/** Select highest-confidence two-sided Top-5 tilt view (recent MCP multi-broker -> 21D archive -> daily fallback). */
export function getEffectiveStrength(item) {
  const rs = item?.recentStrength;
  if (rs && rs.tiltLabelId && rs.tiltLabelId !== 'BELUM TERUKUR') {
    return { ...rs, sourceLabel: 'Multi-Broker Terkini' };
  }
  const bs = item?.brokerStrength;
  if (bs && bs.tiltLabelId && bs.tiltLabelId !== 'BELUM TERUKUR') {
    return { ...bs, sourceLabel: `Jendela ${bs.window || 21} Sesi` };
  }
  const fb = item?.dailyFallbackTilt;
  if (fb && fb.tiltLabelId && fb.tiltLabelId !== 'BELUM TERUKUR') {
    return { tiltLabelId: fb.tiltLabelId, netTilt: fb.netTilt, sourceLabel: 'Harian Terbaru' };
  }
  return {
    tiltLabelId: 'BELUM TERUKUR',
    netTilt: null,
    note: rs?.note || bs?.note || 'Arsip 1-sisi / belum cukup cakupan dua arah.',
    sourceLabel: rs ? 'Multi-Broker Parsial' : 'Jendela 21 Sesi',
  };
}

/** Format projection R1-Max or concise rejection reason cleanly without inventing numbers. */
export function formatProjectionSummary(proj) {
  if (!proj || !proj.valid || proj.r1 == null) {
    const flags = Array.isArray(proj?.flags) ? proj.flags : [];
    const reasonFlag = flags.find((f) => FLAG_SHORT_REASON[f]) || flags[0] || '';
    return {
      headline: '—',
      sub: FLAG_SHORT_REASON[reasonFlag] || 'Tidak lolos gate skenario',
    };
  }
  const r1Txt = fmtPrice(proj.r1);
  const mxTxt = proj.max && proj.max !== proj.r1 ? ` – ${num(proj.max, 0)}` : '';
  const upTxt = proj.upsideR1Pct != null ? `+${num(proj.upsideR1Pct, 1)}% ke R1` : 'Skenario R1';
  return {
    headline: `${r1Txt}${mxTxt}`,
    sub: upTxt,
  };
}

/** Build deterministic per-row explanation of why a screening result is worth monitoring (plus caveats). */
export function buildWhyWatchReason(item, radarRow = null, lens = 'all') {
  const leader = item?.campaign?.leader || null;
  const cand = item?.campaign?.leaderCandidate || null;
  const ctx = item?.positionContext || {};
  const pulse = item?.flowPulse || {};
  const phase = pulse.phase || 'UNAVAILABLE';
  const flags = new Set(item?.flags || []);
  const ob = radarRow?.orderBook || null;
  const tf = radarRow?.tickFlow || null;
  const fn = radarRow?.fundamentals || null;
  const reasons = Array.isArray(radarRow?.sensingReasons) ? radarRow.sensingReasons : [];
  const boot = radarRow?.bootstrapStatus || null;

  const smBits = [];
  if (reasons.length) {
    smBits.push(reasons.slice(0, 2).join(' '));
  } else if (item?.sensingScore != null) {
    const smLbl = SENSING_META[item.sensingTag]?.label || item.sensingTag || 'Sensing';
    smBits.push(`Skor Sensing ${item.sensingScore}/100 (${smLbl}).`);
  }
  if (!reasons.length && tf?.foreignNetPct != null && tf.foreignNetPct > 0) {
    smBits.push(`Tick asing ${fmtPct(tf.foreignNetPct, 1)}.`);
  }
  if (!reasons.some((r) => /OBI5/i.test(r)) && ob?.obi5 != null && ob.obi5 >= 0.08) {
    smBits.push(`Bid OBI5 ${fmtPct(ob.obi5 * 100, 0)}.`);
  }
  if (fn?.altmanZona === 'aman' && fn?.altmanZ != null) {
    smBits.push(`Neraca aman (Z ${num(fn.altmanZ, 2)}).`);
  }

  const ibBits = [];
  if (leader) {
    const shareTxt = ctx.leaderLotShare != null ? `${num(ctx.leaderLotShare * 100, 1)}% vol` : '';
    const consTxt = leader.consistency != null ? `${num(leader.consistency * 100, 0)}% beli` : '';
    const detail = [shareTxt, consTxt].filter(Boolean).join(', ');
    ibBits.push(`${leader.brokerCode} akumulasi 21D${detail ? ` (${detail})` : ''}.`);
  } else if (cand) {
    ibBits.push(`Kandidat ${cand.brokerCode} aktif tetapi belum lolos gate 21D.`);
  }
  if (phase === 'ACCELERATING') {
    ibBits.push(`Arus 3/5D menguat (${fmtIDR(pulse.windowsIdr?.['5'])}).`);
  } else if (phase === 'FADING') {
    ibBits.push('Arus 21D masih positif walau melambat.');
  }
  if (ctx.costZone === 'IDEAL_NEAR_COST' && ctx.costGapPct != null) {
    ibBits.push(`Harga dekat modal bandar (${fmtPct(ctx.costGapPct, 1)}).`);
  } else if (ctx.underwater && ctx.costGapPct != null) {
    ibBits.push(`Harga ${fmtPct(ctx.costGapPct, 1)} di bawah estimasi modal.`);
  }

  const caveats = [];
  if (boot?.isBootstrapping && (lens === 'smart_money' || item?.status === 'bootstrap')) {
    caveats.push(`Histori singkat ${boot.observedFlowSessions ?? 0}/${boot.requiredFlowSessions ?? 10} sesi`);
  } else if (item?.status === 'bootstrap' && lens !== 'smart_money') {
    caveats.push(`Histori 21D baru ${item.observedFlowSessions ?? 0}/21 sesi`);
  }
  if (flags.has('FLOW_TAPE_DIVERGENCE')) {
    caveats.push('Divergensi arus 21D vs jual di tick/OB');
  }
  if (phase === 'REVERSING') {
    caveats.push('Arus jangka pendek berbalik arah');
  }
  if (ctx.extendedAboveCost && ctx.costGapPct != null) {
    caveats.push(`Harga +${num(ctx.costGapPct, 1)}% di atas modal (rawan profit taking)`);
  }
  if (ob?.spreadBps != null && ob.spreadBps > 60) {
    caveats.push(`Spread lebar (${num(ob.spreadBps, 0)} bps)`);
  }

  let summary = '';
  if (lens === 'smart_money') {
    summary = smBits.join(' ') || 'Sinyal dini Smart Money terdeteksi; cek detail OB/Tick di bawah.';
  } else if (lens === 'intel_bandar') {
    summary = ibBits.join(' ') || item?.campaign?.ineligibleReasons?.[0] || 'Belum memenuhi gate akumulator 21 sesi.';
  } else if (item?.confluence2x?.valid) {
    const smShort = item.sensingScore != null
      ? `Sensing ${item.sensingScore} (${SENSING_META[item.sensingTag]?.label || 'Positif'})`
      : 'Radar Smart Money positif';
    const ibShort = leader
      ? `${leader.brokerCode} ${leader.consistency != null ? `${num(leader.consistency * 100, 0)}% beli ` : ''}21D (${PHASE_META[phase]?.label || phase})`
      : 'Akumulator 21D valid';
    summary = `${smShort} bertemu ${ibShort}.`;
  } else {
    summary = [...ibBits.slice(0, 2), ...smBits.slice(0, 1)].join(' ')
      || item?.campaign?.ineligibleReasons?.[0]
      || 'Pantau perkembangan histori sesi berikutnya.';
  }

  return {
    summary,
    caveat: caveats.slice(0, 2).join(' · '),
  };
}

/** Summarize counts & top tickers for the 3 screening pillars directly from loaded snapshots. */
export function getScreenerLensBuckets(items = [], radarCandidates = [], coreSet = null) {
  const byTickerRadar = new Map();
  for (const c of radarCandidates || []) {
    if (c?.ticker) byTickerRadar.set(c.ticker, c);
  }

  const smRows = (items || [])
    .filter((it) => it.sensingTag === 'STRONG_EARLY_ACC' || it.sensingTag === 'WATCH_SMART_MONEY')
    .sort((a, b) => (b.sensingScore ?? -1) - (a.sensingScore ?? -1));
  const smStrong = smRows.filter((it) => it.sensingTag === 'STRONG_EARLY_ACC');
  const smWatch = smRows.filter((it) => it.sensingTag === 'WATCH_SMART_MONEY');

  const ibRows = (items || [])
    .filter((it) => it.status === 'ok')
    .sort((a, b) => {
      const accA = a.flowPulse?.phase === 'ACCELERATING' ? 1 : 0;
      const accB = b.flowPulse?.phase === 'ACCELERATING' ? 1 : 0;
      if (accB !== accA) return accB - accA;
      return (b.confluence2x?.valid ? 1 : 0) - (a.confluence2x?.valid ? 1 : 0);
    });
  const ibAccel = ibRows.filter((it) => it.flowPulse?.phase === 'ACCELERATING');
  const ibUnderwater = (items || []).filter((it) => it.positionContext?.underwater);

  const cfRows = (items || [])
    .filter((it) => it.confluence2x?.valid)
    .sort((a, b) => {
      const sA = a.confluence2x?.tier === 'STRONG' ? 1 : 0;
      const sB = b.confluence2x?.tier === 'STRONG' ? 1 : 0;
      if (sB !== sA) return sB - sA;
      return (b.sensingScore ?? -1) - (a.sensingScore ?? -1);
    });
  const cfStrong = cfRows.filter((it) => it.confluence2x?.tier === 'STRONG');
  const cfWatch = cfRows.filter((it) => it.confluence2x?.tier !== 'STRONG');

  const inScopeCount = coreSet ? (items || []).filter((it) => coreSet.has(it.ticker)).length : (items || []).length;

  return {
    inScopeCount,
    smartMoney: {
      total: smRows.length,
      strongCount: smStrong.length,
      watchCount: smWatch.length,
      topPicks: smRows.slice(0, 4).map((x) => ({
        ticker: x.ticker,
        badge: x.sensingScore != null ? `${x.sensingScore}` : 'SM',
        boot: Boolean(byTickerRadar.get(x.ticker)?.bootstrapStatus?.isBootstrapping),
      })),
    },
    intelBandar: {
      total: ibRows.length,
      accelCount: ibAccel.length,
      underwaterCount: ibUnderwater.length,
      topPicks: ibRows.slice(0, 4).map((x) => ({
        ticker: x.ticker,
        badge: x.campaign?.leader?.brokerCode || '21D',
      })),
    },
    confluence: {
      total: cfRows.length,
      strongCount: cfStrong.length,
      watchCount: cfWatch.length,
      topPicks: cfRows.slice(0, 4).map((x) => ({
        ticker: x.ticker,
        badge: x.confluence2x?.tier === 'STRONG' ? '2X KUAT' : '2X',
      })),
    },
  };
}

/** Pure presentation formatter aligning Python Decision v1 + Intel Bandar 21D + Layer 2 facts without fabricating signals. */
export function buildTraderTakeaway(item, decisionRow = null, layer2Row = null, sources = null) {
  const ticker = item?.ticker || decisionRow?.ticker || '—';
  const status = item?.status || 'bootstrap';
  const isBootstrap = status === 'bootstrap' || status === 'insufficient_window' || status === 'insufficient';
  const leader = item?.campaign?.leader || null;
  const cand = item?.campaign?.leaderCandidate || null;
  const refBroker = leader || cand;
  const ctx = item?.positionContext || {};
  const pulse = item?.flowPulse || {};
  const phase = pulse.phase || 'UNAVAILABLE';
  const rating = decisionRow?.rating || item?.decisionRating || null;
  const action = decisionRow?.decision || item?.decisionAction || null;
  const actionLabel = DECISION_ACTION_LABEL[action] || (rating ? `Rating ${rating}` : 'Histori Singkat / Belum Terklasifikasi');
  const ob = layer2Row?.orderBook || null;
  const fund = layer2Row?.fundamentals || null;
  const tf = layer2Row?.tickFlow || null;
  const flags = new Set(item?.flags || []);
  const effStrength = getEffectiveStrength(item);

  const evidenceFor = [];
  const blockersAndRisks = [];
  if (isBootstrap) {
    blockersAndRisks.push(`Data masih histori singkat/parsial (${item?.observedFlowSessions ?? 0}/21 sesi broker flow) — belum layak dijadikan pijakan tren 21D.`);
  }
  if (item?.confluence2x?.valid) {
    evidenceFor.push(`${item.confluence2x.label || 'Konfluensi 2x'}: Radar Smart Money (${item.sensingScore ?? '—'}/100) sejalan dengan Akumulator Inti 21D.`);
  }
  if (leader) {
    const lotTxt = ctx.leaderLotShare != null ? ` (${num(ctx.leaderLotShare * 100, 1)}% vol 21S)` : '';
    const consTxt = leader.consistency != null ? `, konsistensi ${num(leader.consistency * 100, 0)}%` : '';
    const costTxt = leader.netCost != null ? `, modal est. ${fmtPrice(leader.netCost)}` : '';
    evidenceFor.push(`Akumulator inti ${leader.brokerCode}${lotTxt}: ${fmtIDR(leader.netValue)}${consTxt}${costTxt}.`);
  } else if (cand) {
    evidenceFor.push(`Kandidat utama ${cand.brokerCode} teramati (belum lolos semua gate 21S).`);
  }
  if (phase === 'ACCELERATING') {
    evidenceFor.push(`Denyut arus 3/5/21D meningkat (${fmtIDR(pulse.windowsIdr?.['5'])} dalam 5 sesi).`);
  } else if (phase === 'FADING') {
    evidenceFor.push('Denyut arus 3/5/21D masih positif tetapi kecepatannya melambat (Fading).');
  }
  if (effStrength.tiltLabelId === 'DOMINAN AKUMULASI') {
    evidenceFor.push(`Multi-broker (${effStrength.sourceLabel}) condong beli bersih.`);
  }
  if (ob?.obi5 != null) {
    const obStamp = [ob.slot || 'EOD', ob.trade_date || sources?.orderbookDate].filter(Boolean).join(' ');
    const sprTxt = ob.spread_bps != null ? `, spread ${num(ob.spread_bps, 0)} bps` : '';
    const obLine = `Order Book (${obStamp}): OBI5 ${fmtPct(ob.obi5 * 100, 0)}${sprTxt}.`;
    if (ob.obi5 >= 0.05) {
      evidenceFor.push(obLine);
    } else if (ob.obi5 <= -0.1) {
      blockersAndRisks.push(`Tekanan jual di ${obLine}`);
    } else {
      evidenceFor.push(`${obLine.slice(0, -1)} (netral).`);
    }
  }
  if (tf?.foreignNetPct != null) {
    if (tf.foreignNetPct > 0) {
      evidenceFor.push(`Tape Reading Tick Asing: ${fmtPct(tf.foreignNetPct, 1)}${tf.foreignNetRp != null ? ` (${fmtIDR(tf.foreignNetRp)})` : ''}.`);
    } else if (tf.foreignNetPct <= -5) {
      blockersAndRisks.push(`Tape Reading Tick Asing net jual ${fmtPct(tf.foreignNetPct, 1)}${tf.foreignNetRp != null ? ` (${fmtIDR(tf.foreignNetRp)})` : ''}.`);
    }
  }
  if (fund?.altman_z != null || fund?.per_ttm != null) {
    const zTxt = fund.altman_z != null ? `Altman Z ${num(fund.altman_z, 2)} (${fund.altman_zona || '—'})` : null;
    const pTxt = fund.per_ttm != null ? `PER ${num(fund.per_ttm, 1)}×` : null;
    const fLine = `Neraca & Valuasi: ${[zTxt, pTxt].filter(Boolean).join(' · ')}.`;
    if (fund.altman_z != null && fund.altman_z < 1.81) {
      blockersAndRisks.push(`Waspada ${fLine}`);
    } else {
      evidenceFor.push(fLine);
    }
  }
  if (!evidenceFor.length) {
    evidenceFor.push('Belum ada bukti akumulasi multi-sesi atau konfirmasi Order Book yang cukup kuat.');
  }

  if (decisionRow?.whyNotBuyNow) {
    blockersAndRisks.push(`Decision v1 (${actionLabel}): ${decisionRow.whyNotBuyNow}`);
  }
  if (ctx.extendedAboveCost && ctx.costGapPct != null) {
    blockersAndRisks.push(`Harga sudah ${fmtPct(ctx.costGapPct, 1)} di atas estimasi net cost bandar — rawan profit taking bila mengejar harga.`);
  }
  if (ctx.underwater && ctx.costGapPct != null) {
    blockersAndRisks.push(`Bandar posisi underwater (${fmtPct(ctx.costGapPct, 1)} vs net cost ${fmtPrice(refBroker?.netCost)}) — bukan jaminan pantulan tanpa reversal flow.`);
  }
  if (phase === 'REVERSING' || effStrength.tiltLabelId === 'DOMINAN DISTRIBUSI') {
    blockersAndRisks.push('Tekanan arus jangka pendek atau Top-5 sedang berbalik jual / dominan distribusi.');
  }
  if (effStrength.tiltLabelId === 'BELUM TERUKUR') {
    blockersAndRisks.push('Tilt Top 5 belum terukur (data arsip 1-sisi atau sampel dua arah kurang); tidak diasumsikan akumulasi.');
  }
  if (flags.has('FLOW_TAPE_DIVERGENCE')) {
    blockersAndRisks.push('Divergensi arus 21D vs tick/Order Book jangka pendek — cek konfirmasi bid sebelum entry.');
  }
  if (flags.has('R1_BELOW_MARKET') || flags.has('MAX_BELOW_MARKET')) {
    blockersAndRisks.push('Proyeksi skenario R1/Maks dinonaktifkan (null) karena target absorpsi berada di bawah harga pasar.');
  }
  if (Array.isArray(decisionRow?.invalidationConditions) && decisionRow.invalidationConditions.length) {
    blockersAndRisks.push(`Batal skenario jika: ${decisionRow.invalidationConditions[0]}`);
  }
  if (!blockersAndRisks.length) {
    blockersAndRisks.push('Tidak ada blocker keras pada data 21D, tetap wajib patuhi batas risiko & Stop Loss.');
  }

  let postureTone = 'unavail';
  let postureLabel = 'Histori Singkat / Data Belum Cukup';
  let headline = `${ticker}: Histori 21D masih parsial — gunakan hanya sebagai radar awal hingga sesi mencukupi.`;

  if (!isBootstrap) {
    if (action === 'BUY_SETUP' && rating === 'A' && status === 'ok' && phase !== 'REVERSING' && !ctx.extendedAboveCost) {
      postureTone = 'good';
      postureLabel = 'Konfluensi Kuat (Setup A)';
      headline = `${ticker}: Decision v1 ${actionLabel} sejalan dengan akumulator ${leader?.brokerCode || 'inti'} 21D.`;
    } else if (phase === 'REVERSING' || (effStrength.tiltLabelId === 'DOMINAN DISTRIBUSI' && !leader)) {
      postureTone = 'bad';
      postureLabel = `Waspada Reversing · ${actionLabel}`;
      headline = `${ticker}: Arus jangka pendek berbalik arah / dominan distribusi meski riwayat 21D tercatat.`;
    } else if (status === 'ok' || action === 'WATCHLIST_ACTIVE' || action === 'WATCHLIST_PASSIVE') {
      postureTone = 'warn';
      postureLabel = action === 'WAIT_AND_SEE' ? 'Konfluensi Parsial (WAIT / Tahan)' : `Konfluensi Parsial · ${actionLabel}`;
      headline = leader && action === 'WAIT_AND_SEE'
        ? `${ticker}: Akumulator ${leader.brokerCode} terdeteksi di 21D, tetapi Decision v1 masih menahan (${actionLabel}) karena harga/risiko/flow.`
        : `${ticker}: Status ${STATUS_META[status]?.label || status} berpadu dengan ${actionLabel} — tunggu konfirmasi sebelum eksekusi.`;
    } else {
      postureTone = 'warn';
      postureLabel = `Gagal Gate 21D · ${actionLabel}`;
      headline = `${ticker}: Belum ada akumulator 21D yang lolos gerbang materialitas; tahan agresivitas sampai akumulasi terkonfirmasi.`;
    }
  }

  const nextTrigger = decisionRow?.nextReviewTrigger
    || decisionRow?.requiredConfirmation?.[0]
    || (ctx.nearestSupplyReference ? `Pantau reaksi harga & volume di sekitar referensi suplai ${fmtPrice(ctx.nearestSupplyReference)}.` : '')
    || 'Tunggu pembaruan EOD & konfirmasi arus beli bersih berikutnya.';

  const srcParts = [];
  const eodStamp = item?.dataAsOf || decisionRow?.data_as_of || sources?.eodDate;
  if (eodStamp) srcParts.push(`EOD/Intel ${eodStamp}`);
  if (ob?.trade_date || sources?.orderbookDate) srcParts.push(`OB ${ob?.trade_date || sources?.orderbookDate}`);
  if (tf && sources?.tickDate) srcParts.push(`Tick ${sources.tickDate}`);
  if (fund?.fetched_at || sources?.fundamentalsDate) srcParts.push(`Fund ${String(fund?.fetched_at || sources?.fundamentalsDate).slice(0, 10)}`);

  return {
    postureTone,
    postureLabel,
    headline,
    evidenceFor: evidenceFor.slice(0, 5),
    blockersAndRisks: blockersAndRisks.slice(0, 4),
    nextTrigger,
    provenance: srcParts.length ? `Sumber: ${srcParts.join(' · ')}` : 'Sumber: Snapshot lokal',
    decisionHref: `decision.html?ticker=${encodeURIComponent(ticker)}`,
  };
}

/** Pure filter function supporting unified 3-lens screening + legacy filter args cleanly. */
export function filterIntelItems(items, filters = {}) {
  const q = String(filters.query || '').trim().toUpperCase();
  const radarByTicker = filters.radarByTicker instanceof Map ? filters.radarByTicker : null;
  const layer2ByTicker = filters.layer2ByTicker instanceof Map ? filters.layer2ByTicker : null;
  const coreSet = filters.coreSet instanceof Set ? filters.coreSet : null;

  return (items || []).filter((item) => {
    const rRow = radarByTicker?.get(item.ticker) || null;
    const l2Row = layer2ByTicker?.get(item.ticker) || null;

    if (filters.lens && filters.lens !== 'all') {
      if (filters.lens === 'confluence' && !item.confluence2x?.valid) return false;
      if (filters.lens === 'smart_money' && item.sensingTag !== 'STRONG_EARLY_ACC' && item.sensingTag !== 'WATCH_SMART_MONEY') {
        return false;
      }
      if (filters.lens === 'intel_bandar') {
        const hasExplicitStatus = filters.status && filters.status !== 'all';
        if (!hasExplicitStatus && item.status !== 'ok') return false;
      }
    }

    if (filters.status && filters.status !== 'all') {
      if (filters.status === 'bootstrap') {
        if (item.status !== 'bootstrap' && item.status !== 'insufficient_window' && item.status !== 'insufficient') return false;
      } else if (item.status !== filters.status) {
        return false;
      }
    }

    if (filters.sensing && filters.sensing !== 'all') {
      if (filters.sensing === 'bootstrap_radar') {
        if (!rRow?.bootstrapStatus?.isBootstrapping) return false;
      } else if (item.sensingTag !== filters.sensing) {
        return false;
      }
    }

    if (filters.phase && filters.phase !== 'all') {
      if ((item.flowPulse?.phase || 'UNAVAILABLE') !== filters.phase) return false;
    }

    if (filters.position && filters.position !== 'all') {
      if (filters.position === 'ACCELERATING' || filters.position === 'FADING' || filters.position === 'REVERSING') {
        if ((item.flowPulse?.phase || 'UNAVAILABLE') !== filters.position) return false;
      } else if (filters.position === 'proj_valid' && !item.projection?.valid) return false;
      else if (filters.position === 'underwater' && !item.positionContext?.underwater) return false;
      else if (filters.position === 'extended' && !item.positionContext?.extendedAboveCost) return false;
    }

    if (filters.universe && filters.universe !== 'all') {
      if (filters.universe === 'core15') {
        if (coreSet ? !coreSet.has(item.ticker) : !item.inCore15) return false;
      }
      if (filters.universe === 'lq45' && !item.inLq45) return false;
      if (filters.universe === 'dynamic' && !item.isRadarDynamic) return false;
    }

    if (filters.intentPreset && filters.intentPreset !== 'all') {
      if (filters.intentPreset === 'confluence2x' && !item.confluence2x?.valid) return false;
      if (filters.intentPreset === 'acc_accel' && !(item.status === 'ok' && item.flowPulse?.phase === 'ACCELERATING')) return false;
      if (filters.intentPreset === 'near_cost' && item.positionContext?.costZone !== 'IDEAL_NEAR_COST') return false;
      if (filters.intentPreset === 'healthy_balance') {
        const z = rRow?.fundamentals?.altmanZona ?? l2Row?.fundamentals?.altman_zona ?? null;
        if (z !== 'aman') return false;
      }
      if (filters.intentPreset === 'divergence_warn') {
        const fl = new Set(item.flags || []);
        if (!fl.has('FLOW_TAPE_DIVERGENCE') && !fl.has('HIGH_CHURN_LOW_PURITY') && item.flowPulse?.phase !== 'REVERSING') return false;
      }
    }

    if (filters.preset && filters.preset !== 'all') {
      if (!Array.isArray(item.presets) || !item.presets.includes(filters.preset)) return false;
    }

    if (q) {
      const leader = item.campaign?.leader?.brokerCode || '';
      const cand = item.campaign?.leaderCandidate?.brokerCode || '';
      const topBuyers = (item.campaign?.topBuyers || []).map((b) => b.brokerCode || '').join(' ');
      const radarBuyers = (rRow?.topBrokersToday?.topBuyers || []).map((b) => b.brokerCode || '').join(' ');
      const hay = `${item.ticker} ${leader} ${cand} ${topBuyers} ${radarBuyers}`.toUpperCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function badge(label, tone = 'unavail') {
  return `<span class="badge ${esc(tone)}">${esc(label)}</span>`;
}

function tiltBadge(strengthMeta) {
  const lbl = strengthMeta?.tiltLabelId || 'BELUM TERUKUR';
  const tone = lbl === 'DOMINAN AKUMULASI' ? 'good' : lbl === 'DOMINAN DISTRIBUSI' ? 'bad' : lbl === 'BERIMBANG' ? 'wait' : 'unavail';
  const pctTxt = strengthMeta?.netTilt != null ? ` ${fmtPct(strengthMeta.netTilt * 100, 0)}` : '';
  return `<span class="badge ${tone}">${esc(lbl)}${esc(pctTxt)}</span>`;
}

function signCls(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v === 0) return 'num-mut';
  return v > 0 ? 'num-up' : 'num-dn';
}

function renderStrengthTable(title, strength) {
  if (!strength) {
    return `<article class="l2-card"><div class="l2-card-head"><h3>${esc(title)}</h3>${badge('BELUM TERUKUR', 'unavail')}</div><p class="desk-muted">Belum ada agregasi multi-broker pada jendela ini.</p></article>`;
  }
  const rows = [1, 3, 5].map((n) => {
    const b = strength.buyers?.[`top${n}`] || {};
    const s = strength.sellers?.[`top${n}`] || {};
    const bPct = b.percentOfVolume != null ? `${num(b.percentOfVolume, 1)}% vol` : '—';
    const sPct = s.percentOfVolume != null ? `${num(s.percentOfVolume, 1)}% vol` : '—';
    return `<tr>
      <td><b>Top ${n}</b></td>
      <td class="num num-up">${fmtIDR(b.netValue)}<div class="intel-cell-sub">${esc(bPct)}</div></td>
      <td class="num num-dn">${fmtIDR(s.netValue)}<div class="intel-cell-sub">${esc(sPct)}</div></td>
    </tr>`;
  }).join('');
  return `<article class="l2-card">
    <div class="l2-card-head">
      <h3>${esc(title)}</h3>
      ${tiltBadge(strength)}
    </div>
    <div class="desk-muted">${esc(strength.window || 0)} sesi · ${esc(strength.buyerCount ?? 0)} pembeli / ${esc(strength.sellerCount ?? 0)} penjual memenuhi syarat</div>
    <table class="l2-table intel-mini-table">
      <thead><tr><th>Kelompok</th><th class="num">Net Beli</th><th class="num">Net Jual</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${strength.note ? `<p class="intel-note-warn">${esc(strength.note)}</p>` : ''}
  </article>`;
}

export function initIntelBandarPage() {
  const statusEl = document.getElementById('intel-status');
  const tbody = document.getElementById('intel-tbody');
  const matchCountEl = document.getElementById('intel-match-count');
  const stampDate = document.getElementById('stamp-date');
  const sideAsof = document.getElementById('side-asof');
  const countIntel = document.getElementById('count-intel');
  const countPlan = document.getElementById('count-plan');
  const universeLineEl = document.getElementById('screener-universe-line');
  const guardrailLegendEl = document.getElementById('guardrail-legend');
  const metaSubEl = document.getElementById('intel-meta-sub');

  const fStatus = document.getElementById('intel-filter-status');
  const fSensing = document.getElementById('intel-filter-sensing');
  const fPos = document.getElementById('intel-filter-pos');
  const fUniverse = document.getElementById('intel-filter-universe');
  const fQuery = document.getElementById('intel-filter-query');

  const lensBadgeEl = document.getElementById('workspace-lens-badge');
  const lensExplainEl = document.getElementById('active-lens-explain');
  const viewModeWrap = document.getElementById('intel-view-mode');
  const intentWrap = document.getElementById('intel-intent-presets');
  const defsWrap = document.getElementById('intel-screener-defs');
  const tableHeadRow = document.getElementById('intel-thead-row') || document.querySelector('#intel-table thead tr');

  const detailTitle = document.getElementById('intel-detail-title');
  const detailSub = document.getElementById('intel-detail-sub');
  const detailActions = document.getElementById('intel-detail-actions');
  const detailBody = document.getElementById('intel-detail-body');

  const aiForm = document.getElementById('intel-ai-form');
  const aiInput = document.getElementById('intel-ai-q');
  const aiBtn = document.getElementById('intel-ai-btn');
  const aiOut = document.getElementById('intel-ai-out');
  const aiPresets = document.getElementById('intel-ai-presets');

  const btnLiveAmOb = document.getElementById('btn-live-am-ob');
  const liveAmBox = document.getElementById('live-am-result');
  const brokerForm = document.getElementById('broker-scan-form');
  const brokerInput = document.getElementById('broker-code-input');
  const brokerBtn = document.getElementById('broker-scan-btn');
  const brokerOut = document.getElementById('broker-scan-out');
  const domBody = document.getElementById('dominant-brokers-body');
  const tickBody = document.getElementById('tick-pulse-body');
  const tickSub = document.getElementById('tick-pulse-sub');

  const btnEditWatchlist = document.getElementById('btn-edit-watchlist');
  const wlDialog = document.getElementById('watchlist-dialog');
  const wlCloseBtn = document.getElementById('wl-close-btn');
  const wlCancelBtn = document.getElementById('wl-cancel-btn');
  const wlAddForm = document.getElementById('wl-add-form');
  const wlAddInput = document.getElementById('wl-add-input');
  const wlSuggestions = document.getElementById('wl-ticker-suggestions');
  const wlQuickPicks = document.getElementById('wl-quick-picks');
  const wlChipList = document.getElementById('wl-chip-list');
  const wlCountLbl = document.getElementById('wl-count-lbl');
  const wlFeedback = document.getElementById('wl-feedback');
  const wlResetBtn = document.getElementById('wl-reset-btn');
  const wlCopyBtn = document.getElementById('wl-copy-btn');
  const wlSaveBtn = document.getElementById('wl-save-btn');

  const sidebar = document.getElementById('sidebar');

  const wlCardsSec = document.getElementById('watchlist-cards-sec');
  const wlCardsGrid = document.getElementById('watchlist-cards-grid');
  const wlCardsCount = document.getElementById('wl-cards-count');
  const tabCountWl = document.getElementById('tab-count-wl');
  const workspaceTabs = document.getElementById('intel-workspace-tabs');
  const glossaryEl = document.getElementById('intel-glossary');
  const glossaryLink = document.getElementById('toggle-glossary-link');
  const presetGroupsHost = document.getElementById('preset-groups-host');
  const presetClearBtn = document.getElementById('preset-clear-btn');

  let payload = null;
  let radarData = null;
  let activeTicker = null;
  let activeLens = 'confluence';
  let activeIntent = 'all';
  let activePreset = 'all';
  let activeAiMode = 'intel-bandar';
  let customWatchlist = loadCustomWatchlist();
  let defaultCoreTickers = [];
  let draftWatchlist = [];
  const decisionByTicker = new Map();
  const layer2ByTicker = new Map();
  const radarByTicker = new Map();
  let layer2Sources = null;
  void sidebar;

  function getActiveCoreSet() {
    if (Array.isArray(customWatchlist) && customWatchlist.length) return new Set(customWatchlist);
    return new Set(defaultCoreTickers);
  }

  function updateUniverseOptionLabel() {
    const coreOpt = fUniverse?.querySelector('option[value="core15"]');
    const coreSet = getActiveCoreSet();
    if (coreOpt) {
      const isCustom = Array.isArray(customWatchlist) && customWatchlist.length > 0;
      coreOpt.textContent = `Watchlist Inti (${coreSet.size}${isCustom ? ' Kustom' : ''})`;
    }
  }

  function getActiveItem() {
    if (!payload?.items?.length) return null;
    return payload.items.find((x) => x.ticker === activeTicker) || payload.items[0];
  }

  function setActiveLens(nextLens, { syncUrl = true } = {}) {
    activeLens = LENS_META[nextLens] ? nextLens : 'confluence';
    const meta = LENS_META[activeLens];
    if (lensBadgeEl) lensBadgeEl.textContent = meta.badge;
    if (lensExplainEl) lensExplainEl.innerHTML = meta.explain;

    if (viewModeWrap) {
      for (const b of viewModeWrap.querySelectorAll('button[data-view]')) {
        const on = b.dataset.view === activeLens;
        b.setAttribute('aria-selected', String(on));
        b.setAttribute('aria-pressed', String(on));
      }
    }
    if (defsWrap) {
      for (const card of defsWrap.querySelectorAll('.pillar-card[data-lens-card]')) {
        const on = card.dataset.lensCard === activeLens;
        card.dataset.active = String(on);
        const btn = card.querySelector('.pillar-switch-btn');
        if (btn) btn.setAttribute('aria-pressed', String(on));
      }
    }
    if (syncUrl) {
      const url = new URL(location.href);
      url.searchParams.set('lensa', activeLens);
      history.replaceState(null, '', url.toString());
    }
    renderTable();
  }

  function renderPillarHub() {
    if (!payload) return;
    const items = payload.items || [];
    const coreSet = getActiveCoreSet();
    const buckets = getScreenerLensBuckets(items, radarData?.candidates || [], coreSet);

    const setEl = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    setEl('pillar-badge-sm', `${buckets.smartMoney.strongCount} Kuat`);
    setEl('pillar-count-sm', `${buckets.smartMoney.total} Kandidat`);
    setEl('pillar-sub-sm', `${buckets.smartMoney.strongCount} akumulasi kuat · ${buckets.smartMoney.watchCount} pantau`);

    setEl('pillar-badge-ib', `${buckets.intelBandar.accelCount} Akselerasi`);
    setEl('pillar-count-ib', `${buckets.intelBandar.total} Valid 21D`);
    setEl('pillar-sub-ib', `${buckets.intelBandar.underwaterCount} di bawah cost · top-3 ≥1% vol`);

    setEl('pillar-badge-cf', `${buckets.confluence.strongCount} Kuat`);
    setEl('pillar-count-cf', `${buckets.confluence.total} Konfluensi`);
    setEl('pillar-sub-cf', `${buckets.confluence.strongCount} 2X kuat · ${buckets.confluence.watchCount} 2X pantau`);

    const renderPicks = (id, picks, lens) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (!picks.length) {
        el.innerHTML = '<span class="num-mut">Belum ada emiten lolos</span>';
        return;
      }
      el.innerHTML = picks.map((p) => `<button type="button" class="pillar-pick-btn" data-pick-ticker="${esc(p.ticker)}" data-pick-lens="${esc(lens)}" title="Klik untuk inspeksi ${esc(p.ticker)}">${esc(p.ticker)} · ${esc(p.badge)}</button>`).join('');
    };
    renderPicks('pillar-picks-sm', buckets.smartMoney.topPicks, 'smart_money');
    renderPicks('pillar-picks-ib', buckets.intelBandar.topPicks, 'intel_bandar');
    renderPicks('pillar-picks-cf', buckets.confluence.topPicks, 'confluence');

    const s = payload.summary || {};
    const radarBootCnt = (radarData?.candidates || []).filter((c) => c?.bootstrapStatus?.isBootstrapping).length;
    if (universeLineEl) {
      universeLineEl.innerHTML = `<span><b>${esc(s.totalTracked ?? items.length)} emiten</b> (${esc(s.windowEvaluatedCount ?? 0)} siap 21D · ${esc(s.bootstrapCount ?? 0)} histori singkat 21D${radarBootCnt ? ` · ${esc(radarBootCnt)} histori singkat &lt;10 sesi Radar` : ''}) · Broker summary ≠ pemilik akhir.</span>`;
    }
    if (guardrailLegendEl) {
      guardrailLegendEl.innerHTML = brokerLegendHtml();
    }
    const src = radarData?.sources || layer2Sources || payload.sources || {};
    if (metaSubEl) {
      metaSubEl.textContent = `EOD/Intel: ${payload.dataAsOf || '—'} · Tick: ${src.tickDate || '—'} · Order Book: ${src.orderbookDate || '—'} (${src.orderbookSlot || 'EOD'}) · Fundamental: ${src.fundamentalsDate || '—'}`;
    }
  }

  function renderLiveAndPulse(data) {
    if (!data) return;
    const src = data.sources || {};
    const dom = data.dominantBrokers || [];
    if (domBody) {
      domBody.innerHTML = dom.length
        ? `<div style="margin-bottom:8px">${brokerLegendHtml()}</div><div class="radar-list">${dom.slice(0, 7).map((b) => {
            const bm = getBrokerMeta(b.brokerCode, null, b.brokerType);
            const buys = (b.netBuyTickers || []).slice(0, 3).map((x) => `${x.ticker} (${fmtIDR(x.netValue)})`).join(', ');
            return `<div class="radar-list-item">
              <div>${brokerTagHtml(bm.code, { origin: b.brokerType })} <span class="num-mut">${esc(bm.name)} (${esc(bm.categoryLabel)})</span><div class="num-mut">${buys || 'Dominan sisi jual'}</div></div>
              <strong class="${signCls(b.netValueTotal)}">${fmtIDR(b.netValueTotal)}</strong>
            </div>`;
          }).join('')}</div>`
        : '<p class="num-mut">Belum ada ringkasan broker per-ticker untuk sesi terbaru.</p>';
    }

    const pulse = data.marketPulse || {};
    const buys = (pulse.topForeignTickBuy || []).slice(0, 4);
    const sells = (pulse.topForeignTickSell || []).slice(0, 3);
    if (tickSub) {
      tickSub.textContent = `Data tick: ${src.tickDate || '—'}${src.latestTickPartialDate ? ` (parsial ${src.latestTickPartialDate} dikecualikan)` : ''} · Order Book AM terbaru: ${src.orderbookLatestAmDate || '—'}`;
    }
    if (tickBody) {
      tickBody.innerHTML = `<div class="radar-list">
        ${buys.map((x) => `<div class="radar-list-item">
          <a class="ticker-link" href="decision.html?ticker=${encodeURIComponent(x.symbol)}">${esc(x.symbol)}</a>
          <span class="num-up">${fmtIDR(x.net_rp)} (${fmtPct(x.net_pct_nilai, 1)})</span>
        </div>`).join('')}
        ${sells.map((x) => `<div class="radar-list-item">
          <a class="ticker-link" href="decision.html?ticker=${encodeURIComponent(x.symbol)}">${esc(x.symbol)}</a>
          <span class="num-dn">${fmtIDR(x.net_rp)} (${fmtPct(x.net_pct_nilai, 1)})</span>
        </div>`).join('')}
      </div>`;
    }
    const preAk = data.brokerScans?.AK;
    if (Array.isArray(preAk) && preAk.length && brokerOut && !brokerOut.dataset.liveUsed) {
      brokerOut.innerHTML = `<strong>Arsip Scan Broker AK (${esc(src.tickDate)}):</strong> `
        + preAk.slice(0, 5).map((r) => `<a class="ticker-link" href="decision.html?ticker=${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a> (${fmtIDR(r.net_rp)})`).join(' · ');
    }
  }

  function renderDetail(item) {
    if (!item) {
      detailBody.innerHTML = '<p class="desk-muted">Tidak ada emiten yang dapat ditampilkan.</p>';
      return;
    }
    activeTicker = item.ticker;
    const url = new URL(location.href);
    url.searchParams.set('ticker', item.ticker);
    history.replaceState(null, '', url.toString());

    const stMeta = STATUS_META[item.status] || STATUS_META.bootstrap;
    const phMeta = PHASE_META[item.flowPulse?.phase] || PHASE_META.UNAVAILABLE;
    const smMeta = SENSING_META[item.sensingTag] || { label: item.sensingTag || 'Belum Dinilai', tone: 'unavail' };
    const leader = item.campaign?.leader;
    const cand = item.campaign?.leaderCandidate;
    const refBroker = leader || cand;
    const ctx = item.positionContext || {};
    const proj = item.projection || {};
    const comp = proj.components || {};
    const pulseWin = item.flowPulse?.windowsIdr || {};
    const rRow = radarByTicker.get(item.ticker) || null;
    const l2Row = layer2ByTicker.get(item.ticker) || null;
    const decRow = decisionByTicker.get(item.ticker) || null;
    const ob = rRow?.orderBook || l2Row?.orderBook || null;
    const tf = rRow?.tickFlow || l2Row?.tickFlow || null;
    const fn = rRow?.fundamentals || l2Row?.fundamentals || null;

    const lotSharePct = ctx.leaderLotShare != null ? `${num(ctx.leaderLotShare * 100, 2)}%` : ctx.candidateLotShare != null ? `${num(ctx.candidateLotShare * 100, 2)}%` : '—';
    const valSharePct = ctx.leaderValueShare != null ? `${num(ctx.leaderValueShare * 100, 2)}%` : '—';

    const confPill = item.confluence2x?.valid
      ? ` <span class="conf-2x-pill ${item.confluence2x.tier === 'WATCH' ? 'is-watch' : ''}" title="${esc(item.confluence2x.label || 'Konfluensi 2x')}">CONFLUENCE 2X</span>`
      : '';
    const ratingLbl = item.decisionRating ? `Rating ${item.decisionRating} · ${item.decisionAction || 'Pantau'}` : stMeta.label;
    detailTitle.innerHTML = `<span class="qa-ticker">${esc(item.ticker)}</span>${confPill}`;
    detailSub.textContent = `${fmtPrice(item.lastClose)} · ${item.dataAsOf || '—'} · Sensing ${item.sensingScore ?? '—'}/100`;
    detailActions.innerHTML = `<a class="btn-primary" href="decision.html?ticker=${encodeURIComponent(item.ticker)}">Buka Cockpit →</a>`;

    const winBarsHtml = renderWindowDivergingBars([
      { label: '5D', value: typeof pulseWin['5'] === 'number' ? pulseWin['5'] : null, unit: 'idr', note: '5 sesi' },
      { label: '10D', value: typeof pulseWin['10'] === 'number' ? pulseWin['10'] : null, unit: 'idr', note: '10 sesi' },
      { label: '21D', value: typeof pulseWin['21'] === 'number' ? pulseWin['21'] : null, unit: 'idr', note: '21 sesi' },
      { label: '63D', value: typeof pulseWin['63'] === 'number' ? pulseWin['63'] : null, unit: 'idr', note: '63 sesi' },
    ], { title: 'Arus Bersih Multi-Sesi (Rp)' });

    const qaHeroCard = `<div class="qa-hero">
      <div class="qa-badges">
        <span class="badge ${item.decisionRating === 'A' ? 'good' : item.decisionRating === 'B' ? 'wait' : 'neutral'}">${esc(ratingLbl)}</span>
        <span class="badge is-fakta">FAKTA</span>
        <span class="badge is-estimasi">ESTIMASI</span>
        <span class="badge is-opini">OPINI</span>
      </div>
      ${winBarsHtml}
    </div>`;

    const takeaway = buildTraderTakeaway(item, decRow, l2Row, layer2Sources || radarData?.sources);
    const whySummary = buildWhyWatchReason(item, rRow, activeLens);
    const takeawayCard = `<section class="trader-takeaway tone-${esc(takeaway.postureTone)}" aria-label="Intisari Keputusan dan Konfluensi 3 Lapis">
      <div class="takeaway-head">
        <div class="takeaway-head-left">
          <h3 class="takeaway-title">Kenapa ${esc(item.ticker)} Layak Dipantau &amp; Intisari 3 Lapis</h3>
          ${badge(takeaway.postureLabel, takeaway.postureTone)}
        </div>
        <a class="radar-audit-btn" href="${esc(takeaway.decisionHref)}">Audit Tree &amp; Plan v1 →</a>
      </div>
      <p class="takeaway-sub">${esc(takeaway.headline)} <b>Ringkas (${esc(LENS_META[activeLens]?.badge || 'Terpadu')}):</b> ${esc(whySummary.summary)}</p>
      <div class="takeaway-grid">
        <div class="takeaway-col">
          <h4>Bukti Pendukung (Data Terukur)</h4>
          <ul>${takeaway.evidenceFor.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
        </div>
        <div class="takeaway-col">
          <h4>Blocker, Risiko &amp; Celah Data</h4>
          <ul>${takeaway.blockersAndRisks.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
        </div>
      </div>
      <div class="takeaway-foot">
        <div class="takeaway-trigger"><b>Pantau Berikutnya:</b> ${esc(takeaway.nextTrigger)}</div>
        <div class="takeaway-provenance">${esc(takeaway.provenance)}</div>
      </div>
    </section>`;

    const obObiVal = ob?.obi5 != null ? `${ob.obi5 > 0 ? '+' : ''}${num(ob.obi5, 2)}` : '—';
    const obSpreadVal = ob?.spreadBps ?? ob?.spread_bps;
    const altmanZ = fn?.altmanZ ?? fn?.altman_z;
    const altmanZona = fn?.altmanZona ?? fn?.altman_zona;
    const perTtm = fn?.perTtm ?? fn?.per_ttm;
    const bootTxt = rRow?.bootstrapStatus?.isBootstrapping
      ? `Histori singkat ${rRow.bootstrapStatus.observedFlowSessions ?? 0}/${rRow.bootstrapStatus.requiredFlowSessions ?? 10} sesi`
      : 'Riwayat Radar Lengkap';
    const smReasons = (rRow?.sensingReasons || []).map((x) => `<li>${esc(x)}</li>`).join('');

    const smartMoneyCard = `<article class="l2-card">
      <div class="l2-card-head">
        <h3>1. Lensa Smart Money</h3>
        ${badge(item.sensingScore != null ? `${item.sensingScore} · ${smMeta.label}` : smMeta.label, smMeta.tone)}
      </div>
      <dl class="intel-kv">
        <dt>Order Book (OBI5 · Spread)</dt><dd class="${signCls(ob?.obi5)}">${esc(obObiVal)}${obSpreadVal != null ? ` · ${num(obSpreadVal, 0)} bps` : ''}</dd>
        <dt>Tick Asing % · Nilai</dt><dd class="${signCls(tf?.foreignNetPct)}">${tf?.foreignNetPct != null ? `${fmtPct(tf.foreignNetPct, 1)} (${fmtIDR(tf.foreignNetRp)})` : '—'}</dd>
        <dt>Asing 1D EOD</dt><dd class="${signCls(rRow?.foreignNet1d)}">${fmtIDR(rRow?.foreignNet1d)}</dd>
        <dt>Neraca · Valuasi</dt><dd>${altmanZona ? `${esc(altmanZona)} (Z ${num(altmanZ, 2)})` : (fn ? 'Bank / N/A' : 'Belum tarik')}${perTtm != null ? ` · PER ${num(perTtm, 1)}×` : ''}</dd>
        <dt>Status Histori Radar</dt><dd>${esc(bootTxt)}</dd>
      </dl>
      ${smReasons ? `<ul class="content-list" style="margin-top:8px">${smReasons}</ul>` : ''}
    </article>`;

    const brokerBlock = `<article class="l2-card">
      <div class="l2-card-head">
        <h3>2. Lensa Intel Bandar (21D)</h3>
        ${ctx.underwater ? badge('HARGA DI BAWAH COST', 'bad') : ctx.extendedAboveCost ? badge('HARGA >12% DI ATAS COST', 'wait') : badge(stMeta.label, stMeta.tone)}
      </div>
      ${refBroker ? `<dl class="intel-kv">
        <dt>Broker Referensi</dt><dd>${brokerTagHtml(refBroker.brokerCode, { name: refBroker.brokerName, origin: refBroker.brokerOrigin, showName: true })}</dd>
        <dt>Cakupan · Konsistensi</dt><dd>${refBroker.observedSessions ?? 0}/${refBroker.expectedSessions ?? 21} sesi · ${refBroker.consistency != null ? `${num(refBroker.consistency * 100, 0)}%` : '—'}</dd>
        <dt>Net Value · Net Lot</dt><dd class="${signCls(refBroker.netValue)}">${fmtIDR(refBroker.netValue)} · ${refBroker.netLot != null ? `${num(refBroker.netLot, 0)} lot` : '—'}</dd>
        <dt>Porsi Lot · Porsi Nilai</dt><dd>${esc(lotSharePct)} · ${esc(valSharePct)}</dd>
        <dt>Estimasi Net Cost</dt><dd>${fmtPrice(refBroker.netCost)} (${ctx.costGapPct != null ? fmtPct(ctx.costGapPct, 1) : '—'})</dd>
        <dt>VWAP Beli / Jual</dt><dd>${fmtPrice(refBroker.vwapBuy)} / ${fmtPrice(refBroker.vwapSell)}</dd>
      </dl>` : `<p class="desk-muted">${esc(item.campaign?.ineligibleReasons?.[0] || 'Belum ada broker pembeli dominan.')}</p>`}
      ${!leader && item.campaign?.ineligibleReasons?.length ? `<div class="intel-note-warn"><b>Alasan gagal gate:</b> ${esc(item.campaign.ineligibleReasons.join(' '))}</div>` : ''}
    </article>`;

    const pulseProjBlock = `<article class="l2-card">
      <div class="l2-card-head">
        <h3>3. Denyut &amp; Skenario R1/Maks</h3>
        ${badge(phMeta.label, phMeta.tone)}
      </div>
      <div class="l2-stat-grid">
        <div class="l2-stat"><div class="l2-stat-lbl">Arus 3 Sesi</div><div class="l2-stat-val ${signCls(pulseWin['3'])}">${fmtIDR(pulseWin['3'])}</div></div>
        <div class="l2-stat"><div class="l2-stat-lbl">Arus 5 Sesi</div><div class="l2-stat-val ${signCls(pulseWin['5'])}">${fmtIDR(pulseWin['5'])}</div></div>
        <div class="l2-stat"><div class="l2-stat-lbl">Arus 21 Sesi</div><div class="l2-stat-val ${signCls(pulseWin['21'])}">${fmtIDR(pulseWin['21'])}</div></div>
        <div class="l2-stat"><div class="l2-stat-lbl">Vol Relatif 20D</div><div class="l2-stat-val">${ctx.relativeVolume20 != null ? `${num(ctx.relativeVolume20, 2)}×` : '—'}</div></div>
        <div class="l2-stat"><div class="l2-stat-lbl">Proyeksi R1</div><div class="l2-stat-val">${proj.valid ? `${fmtPrice(proj.r1)} (${fmtPct(proj.upsideR1Pct, 1)})` : 'Tidak Tersedia'}</div></div>
        <div class="l2-stat"><div class="l2-stat-lbl">Proyeksi Maks</div><div class="l2-stat-val">${proj.valid ? `${fmtPrice(proj.max)} (${fmtPct(proj.upsideMaxPct, 1)})` : 'Tidak Tersedia'}</div></div>
      </div>
      <div class="intel-proj-foot">
        ${proj.valid
          ? `Cost ${fmtPrice(comp.avgCost)} · Premium ${fmtPrice(comp.premium)} (${esc(comp.premiumSource)}) · Absorpsi ${num(comp.absorptionDays, 1)} hari · Tick Rp ${comp.tick ?? '—'}${ctx.nearestSupplyReference ? ` · Ref. Suplai ${fmtPrice(ctx.nearestSupplyReference)}` : ''}`
          : `${ctx.nearestSupplyReference ? `Ref. Suplai terdekat: ${fmtPrice(ctx.nearestSupplyReference)} (bukan TP). ` : ''}Target skenario dinonaktifkan (null) untuk menjaga validitas gerbang.`}
      </div>
    </article>`;

    const insightList = (item.insights || []).map((line) => `<li>${esc(line)}</li>`).join('');
    const flagItems = (item.flagDescriptions || []).map((desc) => `<li>${esc(desc)}</li>`).join('');

    detailBody.innerHTML = `
      ${qaHeroCard}
      ${takeawayCard}
      <div class="screener-3layer-grid">
        ${smartMoneyCard}
        ${brokerBlock}
        ${pulseProjBlock}
      </div>
      <details class="evidence-details" style="margin-top:12px">
        <summary>Detail Kekuatan Multi-Broker Top 1/3/5, Insight 21D &amp; Gate Teknis</summary>
        <div style="margin-top:10px;display:grid;gap:12px">
          <div class="intel-insight-box" style="margin-bottom:0">
            <h3>Ringkasan Insight Deterministik</h3>
            <ul>${insightList || '<li>Data belum cukup untuk membentuk ringkasan.</li>'}</ul>
          </div>
          <div class="intel-detail-grid">
            ${renderStrengthTable('Kekuatan Multi-Broker Terkini', item.recentStrength)}
            ${renderStrengthTable('Kekuatan Jendela 21 Sesi', item.brokerStrength)}
          </div>
          ${flagItems ? `<ul class="content-list">${flagItems}</ul>` : ''}
        </div>
      </details>
    `;

    if (aiPresets) {
      for (const chipBtn of aiPresets.querySelectorAll('.preset-chip-btn')) {
        chipBtn.setAttribute('aria-pressed', 'false');
      }
    }
    const cacheKey = `intel-bandar|${item.ticker}|${item.dataAsOf}|`;
    if (intelAiCache.has(cacheKey)) {
      renderAiMarkdown(aiOut, intelAiCache.get(cacheKey));
    } else {
      renderAiMarkdown(aiOut, `Klik "Analisa Desk (Gemini)" untuk ${item.ticker}, atau klik "Resume 3 Screener Hari Ini" untuk ringkasan lintas market.`, { muted: true });
    }

    for (const tr of tbody.querySelectorAll('tr[data-ticker]')) {
      tr.classList.toggle('is-selected', tr.dataset.ticker === item.ticker);
    }
  }

  function setIntelTab(tabKey) {
    const valid = ['screening', 'watchlist', 'flow', 'ai'];
    const active = valid.includes(tabKey) ? tabKey : 'screening';
    if (workspaceTabs) {
      for (const btn of workspaceTabs.querySelectorAll('[data-intel-tab]')) {
        btn.setAttribute('aria-selected', String(btn.dataset.intelTab === active));
      }
    }
    for (const k of valid) {
      const panelEl = document.getElementById(`panel-intel-${k}`);
      if (panelEl) panelEl.hidden = k !== active;
    }
  }

  function renderWatchlistCards() {
    if (!wlCardsSec || !wlCardsGrid || !payload) return;
    const cards = (payload.items || [])
      .filter((it) => (it.watchlistCard?.passed ?? 0) >= 2)
      .sort((a, b) => (b.watchlistCard?.passed ?? 0) - (a.watchlistCard?.passed ?? 0) || (b.sensingScore ?? 0) - (a.sensingScore ?? 0))
      .slice(0, 5);
    const fullCnt = (payload.items || []).filter((it) => (it.watchlistCard?.passed ?? 0) === 3).length;
    if (tabCountWl) tabCountWl.textContent = String(cards.length);
    if (!cards.length) {
      wlCardsGrid.innerHTML = '<div class="desk-muted">Belum ada kandidat yang lolos minimal 2/3 aturan watchlist saat ini.</div>';
      if (wlCardsCount) wlCardsCount.textContent = '0 lolos 3/3';
      return;
    }
    wlCardsSec.hidden = false;
    if (wlCardsCount) wlCardsCount.textContent = `${fullCnt} lolos 3/3`;

    wlCardsGrid.innerHTML = cards.map((it) => {
      const wc = it.watchlistCard || {};
      const chips = (wc.checks || []).map((c) => `<span class="badge ${c.tone === 'warn' ? 'wait' : 'good'}">${esc(c.label)}</span>`).join('');
      return `<article class="wl-card">
        <div class="wl-card-head">
          <div>
            <strong>${esc(it.ticker)}</strong>
            <div class="wl-card-sub">${esc(it.grup || (it.inLq45 ? 'LQ45' : 'Dinamis'))}</div>
          </div>
          <span class="badge ${wc.passed === 3 ? 'good' : 'info'}">${esc(wc.score || '—')}</span>
        </div>
        <div class="wl-chips">${chips}</div>
        <dl class="wl-kv">
          <div class="wl-kv-row"><dt>Rel vs IHSG (20S)</dt><dd><b class="${signCls(wc.relVsIhsgPct)}">${wc.relVsIhsgPct != null ? fmtPct(wc.relVsIhsgPct, 1) : '—'}</b></dd></div>
          <div class="wl-kv-row"><dt>Asing 1D / 5D</dt><dd><b class="${signCls(wc.foreignNet1d)}">${fmtIDR(wc.foreignNet1d)}</b></dd></div>
          <div class="wl-kv-row"><dt>Nilai 1D</dt><dd><b>${fmtIDR(wc.tradeValue)}</b></dd></div>
        </dl>
        <a class="radar-audit-btn" href="decision.html?ticker=${encodeURIComponent(it.ticker)}" style="justify-self:start">Lihat analisa lengkap →</a>
      </article>`;
    }).join('');
  }

  function renderPresetSidebar() {
    if (!presetGroupsHost || !payload) return;
    const catalog = payload.presetCatalog || [];
    const items = payload.items || [];
    const catNames = [
      ['signature', 'Signature'],
      ['retail', 'Retail / Domestik Flow'],
      ['foreign', 'Foreign Flow'],
      ['bandarmology', 'Bandarmology'],
    ];
    presetGroupsHost.innerHTML = catNames.map(([catKey, catLabel]) => {
      const groupPresets = catalog.filter((p) => p.category === catKey);
      if (!groupPresets.length) return '';
      const btns = groupPresets.map((p) => {
        const cnt = items.filter((it) => Array.isArray(it.presets) && it.presets.includes(p.id)).length;
        return `<button type="button" class="preset-btn" data-preset-id="${esc(p.id)}" aria-pressed="${activePreset === p.id}" title="${esc(p.desc || p.label)}">
          <span>${esc(p.label)}</span>
          <span class="cnt">${cnt}</span>
        </button>`;
      }).join('');
      return `<div class="preset-group"><div class="preset-cat-title">${esc(catLabel)}</div><div class="preset-list">${btns}</div></div>`;
    }).join('');
  }

  let sortKey = 'default';
  let sortDir = 'desc';
  let diffState = { prevDate: null, hasBaseline: false, changes: new Map() };
  let compareTickers = [];
  const cmpBar = document.getElementById('cmp-bar');
  const cmpBarText = document.getElementById('cmp-bar-text');
  const cmpOpenBtn = document.getElementById('cmp-open-btn');
  const cmpClearBtn = document.getElementById('cmp-clear-btn');
  const cmpDialog = document.getElementById('cmp-dialog');
  const cmpGrid = document.getElementById('cmp-grid');
  const cmpCloseBtn = document.getElementById('cmp-close-btn');
  const changedCountPill = document.getElementById('changed-count-pill');

  function syncCompareBar() {
    if (!cmpBar) return;
    cmpBar.hidden = compareTickers.length === 0;
    if (cmpBarText) {
      cmpBarText.textContent = compareTickers.length === 1
        ? `Dipilih: ${compareTickers[0]} — pilih 1 emiten lagi untuk membandingkan.`
        : `Membandingkan: ${compareTickers.join(' vs ')}`;
    }
    if (cmpOpenBtn) cmpOpenBtn.disabled = compareTickers.length !== 2;
  }

  function openCompareDialog() {
    if (!cmpDialog || !cmpGrid || compareTickers.length !== 2 || !payload) return;
    const cols = compareTickers.map((tk) => {
      const it = (payload.items || []).find((x) => x.ticker === tk);
      if (!it) return '';
      const rRow = radarByTicker.get(tk) || null;
      const decRow = decisionByTicker.get(tk) || null;
      const ctx = it.positionContext || {};
      const pw = it.flowPulse?.windowsIdr || {};
      const leader = it.campaign?.leader || it.campaign?.leaderCandidate || null;
      const bars = renderWindowDivergingBars([
        { label: '5D', value: typeof pw['5'] === 'number' ? pw['5'] : null, unit: 'idr' },
        { label: '10D', value: typeof pw['10'] === 'number' ? pw['10'] : null, unit: 'idr' },
        { label: '21D', value: typeof pw['21'] === 'number' ? pw['21'] : null, unit: 'idr' },
        { label: '63D', value: typeof pw['63'] === 'number' ? pw['63'] : null, unit: 'idr' },
      ], { title: 'Arus Bersih Multi-Sesi' });
      const ratingTxt = decRow?.rating ? `Rating ${decRow.rating}` : (STATUS_META[it.status]?.label || '—');
      const blocker = decRow?.whyNotBuyNow || it.campaign?.ineligibleReasons?.[0] || 'Lihat Cockpit untuk detail gerbang.';
      return `<div class="cmp-col">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <div><strong class="qa-ticker">${esc(tk)}</strong><div class="desk-muted">${fmtPrice(it.lastClose ?? rRow?.close)}</div></div>
          <span class="badge ${decRow?.rating === 'A' ? 'good' : decRow?.rating === 'B' ? 'wait' : 'neutral'}">${esc(ratingTxt)}</span>
        </div>
        <dl class="intel-kv">
          <dt>Skor Smart Money</dt><dd>${it.sensingScore ?? '—'}/100</dd>
          <dt>Dominasi</dt><dd>${esc(it.dominance || '—')}</dd>
          <dt>Broker Utama</dt><dd>${leader ? esc(leader.brokerCode) : '—'}</dd>
          <dt>Estimasi Net Cost</dt><dd>${fmtPrice(leader?.netCost)}${ctx.costGapPct != null ? ` (${fmtPct(ctx.costGapPct, 1)})` : ''}</dd>
        </dl>
        ${bars}
        <div class="desk-muted" style="font-size:12px"><b>Catatan / Blocker:</b> ${esc(blocker)}</div>
        <a class="btn-primary" href="decision.html?ticker=${encodeURIComponent(tk)}">Buka Cockpit ${esc(tk)} →</a>
      </div>`;
    });
    cmpGrid.innerHTML = cols.join('');
    if (!cmpDialog.open) cmpDialog.showModal();
  }

  cmpClearBtn?.addEventListener('click', () => {
    compareTickers = [];
    syncCompareBar();
    renderTable();
  });
  cmpOpenBtn?.addEventListener('click', openCompareDialog);
  cmpCloseBtn?.addEventListener('click', () => cmpDialog?.close());
  cmpDialog?.addEventListener('click', (e) => { if (e.target === cmpDialog) cmpDialog.close(); });

  function sortHeaderBtn(key, labelHtml) {
    const active = sortKey === key;
    const arrow = active ? (sortDir === 'asc' ? ' ↑' : ' ↓') : '';
    return `<button type="button" class="th-sort-btn" data-sort-key="${esc(key)}" data-active="${active}">${labelHtml}${arrow}</button>`;
  }

  function renderTable() {
    if (!payload) return;
    const coreSet = getActiveCoreSet();
    const baseFiltered = filterIntelItems(payload.items || [], {
      lens: activeLens,
      status: fStatus?.value,
      sensing: fSensing?.value,
      position: fPos?.value,
      universe: fUniverse?.value,
      intentPreset: activeIntent === 'changed_today' ? 'all' : activeIntent,
      preset: activePreset,
      query: fQuery?.value,
      coreSet,
      radarByTicker,
      layer2ByTicker,
    });
    const filtered = activeIntent === 'changed_today'
      ? baseFiltered.filter((it) => diffState.changes.has(it.ticker))
      : baseFiltered;

    const getSortVal = (it, key) => {
      const rRow = radarByTicker.get(it.ticker);
      if (key === 'ticker') return it.ticker || '';
      if (key === 'price') return it.lastClose ?? rRow?.close ?? -Infinity;
      if (key === 'score') return it.sensingScore ?? -Infinity;
      if (key === 'gap') return it.positionContext?.costGapPct ?? -Infinity;
      if (key === 'flow21') return it.flowPulse?.windowsIdr?.['21'] ?? -Infinity;
      return 0;
    };

    const sorted = [...filtered].sort((a, b) => {
      if (sortKey !== 'default') {
        const va = getSortVal(a, sortKey);
        const vb = getSortVal(b, sortKey);
        const cmp = typeof va === 'string' ? va.localeCompare(vb) : (va - vb);
        if (cmp !== 0) return sortDir === 'asc' ? cmp : -cmp;
      }
      if (activeLens === 'smart_money') {
        const scDiff = (b.sensingScore ?? -1) - (a.sensingScore ?? -1);
        if (scDiff !== 0) return scDiff;
        return (b.confluence2x?.valid ? 1 : 0) - (a.confluence2x?.valid ? 1 : 0);
      }
      if (activeLens === 'intel_bandar') {
        const okDiff = (b.status === 'ok' ? 1 : 0) - (a.status === 'ok' ? 1 : 0);
        if (okDiff !== 0) return okDiff;
        const accDiff = (b.flowPulse?.phase === 'ACCELERATING' ? 1 : 0) - (a.flowPulse?.phase === 'ACCELERATING' ? 1 : 0);
        if (accDiff !== 0) return accDiff;
        return (b.confluence2x?.valid ? 1 : 0) - (a.confluence2x?.valid ? 1 : 0);
      }
      const stA = a.confluence2x?.tier === 'STRONG' ? 2 : a.confluence2x?.valid ? 1 : 0;
      const stB = b.confluence2x?.tier === 'STRONG' ? 2 : b.confluence2x?.valid ? 1 : 0;
      if (stB !== stA) return stB - stA;
      const okDiff = (b.status === 'ok' ? 1 : 0) - (a.status === 'ok' ? 1 : 0);
      if (okDiff !== 0) return okDiff;
      return (b.sensingScore ?? -1) - (a.sensingScore ?? -1);
    });

    if (matchCountEl) matchCountEl.textContent = `${sorted.length} emiten`;

    if (tableHeadRow) {
      if (activeLens === 'smart_money') {
        tableHeadRow.innerHTML = `<th scope="col">${sortHeaderBtn('ticker', 'Emiten')}</th><th scope="col" class="num">${sortHeaderBtn('price', 'Harga &amp; %')}</th><th scope="col">${sortHeaderBtn('score', 'Sinyal Smart Money')}</th><th scope="col">${termTipHtml('OBI5', 'OBI5')} · Spread</th><th scope="col">Tick Asing %</th><th scope="col">Neraca · ${termTipHtml('Altman Z', 'Altman Z')}</th><th scope="col">Kenapa Layak Dipantau</th><th scope="col">Aksi</th>`;
      } else if (activeLens === 'intel_bandar') {
        tableHeadRow.innerHTML = `<th scope="col">${sortHeaderBtn('ticker', 'Emiten')}</th><th scope="col" class="num">${sortHeaderBtn('price', 'Harga')}</th><th scope="col">Akumulator 21D</th><th scope="col" class="num">${sortHeaderBtn('gap', 'Net Cost &amp; Zona')}</th><th scope="col">${sortHeaderBtn('flow21', 'Denyut 21D')} &amp; ${termTipHtml('Tilt', 'Tilt')}</th><th scope="col" class="num">Skenario R1 – Maks</th><th scope="col">Kenapa Layak Dipantau</th><th scope="col">Aksi</th>`;
      } else {
        tableHeadRow.innerHTML = `<th scope="col">${sortHeaderBtn('ticker', 'Emiten')}</th><th scope="col" class="num">${sortHeaderBtn('price', 'Harga')}</th><th scope="col">${sortHeaderBtn('score', 'Smart Money (Sensing)')}</th><th scope="col">Intel Bandar (21D)</th><th scope="col">${sortHeaderBtn('gap', 'Modal &amp; Skenario')}</th><th scope="col">Kenapa Layak Dipantau</th><th scope="col">Aksi</th>`;
      }
      tableHeadRow.querySelectorAll('[data-sort-key]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const k = btn.dataset.sortKey;
          if (sortKey === k) sortDir = sortDir === 'desc' ? 'asc' : 'desc';
          else { sortKey = k; sortDir = k === 'ticker' ? 'asc' : 'desc'; }
          renderTable();
        });
      });
    }

    if (!sorted.length) {
      const colSpan = activeLens === 'smart_money' || activeLens === 'intel_bandar' ? 8 : 7;
      tbody.innerHTML = `<tr><td colspan="${colSpan}">
        <div class="empty-recovery">
          <div>Tidak ada emiten yang cocok dengan kombinasi filter pada lensa <b>${esc(LENS_META[activeLens]?.badge || '')}</b>.</div>
          <button type="button" class="btn-reset-filter" id="intel-reset-filters">Reset Semua Filter &amp; Tampilkan Semua</button>
        </div>
      </td></tr>`;
      return;
    }

    tbody.innerHTML = sorted.map((item) => {
      const stMeta = STATUS_META[item.status] || STATUS_META.bootstrap;
      const phMeta = PHASE_META[item.flowPulse?.phase] || PHASE_META.UNAVAILABLE;
      const smMeta = SENSING_META[item.sensingTag] || { label: item.sensingTag || 'Netral', tone: 'unavail' };
      const leader = item.campaign?.leader;
      const cand = item.campaign?.leaderCandidate;
      const refBroker = leader || cand;
      const ctx = item.positionContext || {};
      const effStrength = getEffectiveStrength(item);
      const projTxt = formatProjectionSummary(item.projection);
      const selected = item.ticker === activeTicker;
      const rRow = radarByTicker.get(item.ticker) || null;
      const l2 = layer2ByTicker.get(item.ticker) || null;
      const ob = rRow?.orderBook || l2?.orderBook || null;
      const fn = rRow?.fundamentals || l2?.fundamentals || null;
      const tf = rRow?.tickFlow || l2?.tickFlow || null;
      const boot = rRow?.bootstrapStatus || null;
      const why = buildWhyWatchReason(item, rRow, activeLens);

      const rowDiffs = diffState.changes.get(item.ticker) || [];
      const diffBadgesHtml = rowDiffs.map((t) => `<span class="diff-pill ${t.kind === 'up' ? 'is-up' : t.kind === 'dn' ? 'is-dn' : ''}">${esc(t.label)}</span>`).join('');
      const isCmp = compareTickers.includes(item.ticker);
      const confBadge = item.confluence2x?.valid
        ? `<span class="conf-2x-pill ${item.confluence2x.tier === 'WATCH' ? 'is-watch' : ''}" title="${esc(item.confluence2x.label || 'Konfluensi 2x')}">2X</span>`
        : '';
      const tickerTd = `<td>
        <div class="ticker-cell">
          <button type="button" class="intel-ticker-btn" data-select="${esc(item.ticker)}">${esc(item.ticker)}</button>
          <div class="mini-tags">
            ${confBadge}
            ${diffBadgesHtml}
            ${coreSet.has(item.ticker) ? '<span class="mini-pill core">Inti</span>' : ''}
            ${item.inLq45 ? '<span class="mini-pill lq45">LQ45</span>' : ''}
            ${boot?.isBootstrapping ? `<span class="mini-pill boot" title="Histori singkat Radar (<10 sesi flow); berbeda dari batas 21D Intel Bandar">Histori ${boot.observedFlowSessions ?? 0}/${boot.requiredFlowSessions ?? 10}</span>` : ''}
          </div>
        </div>
      </td>`;

      const priceClose = item.lastClose ?? rRow?.close;
      const chgPct = rRow?.changePct;
      const priceTd = `<td class="num"><div>${fmtPrice(priceClose)}</div>${chgPct != null ? `<div class="intel-cell-sub ${signCls(chgPct)}">${fmtPct(chgPct, 2)}</div>` : ''}</td>`;

      const lotPct = ctx.leaderLotShare != null
        ? `${num(ctx.leaderLotShare * 100, 1)}% vol`
        : ctx.candidateLotShare != null ? `${num(ctx.candidateLotShare * 100, 1)}% vol` : '';
      const brokerCell = refBroker
        ? `<div>${brokerTagHtml(refBroker.brokerCode, { name: refBroker.brokerName, origin: refBroker.brokerOrigin })} ${badge(leader ? 'Inti' : 'Kandidat', stMeta.tone)}</div><div class="intel-cell-sub">${esc(lotPct)}${refBroker.consistency != null ? ` · ${num(refBroker.consistency * 100, 0)}% beli` : ''}</div>`
        : `<div>${badge(stMeta.label, stMeta.tone)}</div><div class="intel-cell-sub">${item.observedFlowSessions ?? 0}/21 sesi</div>`;

      const gapStr = ctx.costGapPct != null ? fmtPct(ctx.costGapPct, 1) : '';
      const gapTone = ctx.underwater ? 'bad' : ctx.extendedAboveCost ? 'wait' : '';
      const costCell = refBroker?.netCost != null
        ? `<div>${fmtPrice(refBroker.netCost)}</div><div class="intel-cell-sub">${gapTone ? badge(ctx.underwater ? `Underwater ${gapStr}` : `Tinggi ${gapStr}`, gapTone) : esc(gapStr)}</div>`
        : '<span class="num-mut">—</span>';

      const flow21 = item.flowPulse?.windowsIdr?.['21'];
      const pulseCell = `<div>${badge(phMeta.label, phMeta.tone)}</div><div class="intel-cell-sub ${signCls(flow21)}">${flow21 != null ? `21S: ${fmtIDR(flow21)}` : '—'}</div>`;

      const whyTd = `<td class="why-watch-cell"><div>${esc(why.summary)}</div>${why.caveat ? `<span class="why-watch-caveat">${esc(why.caveat)}</span>` : ''}</td>`;
      const actionTd = `<td><div class="intel-row-actions"><button type="button" class="chip-btn" data-select="${esc(item.ticker)}">Detail</button><button type="button" class="chip-btn" data-compare="${esc(item.ticker)}" aria-pressed="${isCmp}" title="Bandingkan maksimal 2 emiten">${isCmp ? '✓' : '+'} Adu</button><a class="radar-audit-btn" href="decision.html?ticker=${encodeURIComponent(item.ticker)}">Cockpit →</a></div></td>`;

      if (activeLens === 'smart_money') {
        const obiVal = ob?.obi5;
        const spreadVal = ob?.spreadBps ?? ob?.spread_bps;
        const obTxt = obiVal != null ? `${obiVal > 0 ? '+' : ''}${num(obiVal, 2)}${spreadVal != null ? ` · ${num(spreadVal, 0)} bps` : ''}` : '—';
        const tfTxt = tf?.foreignNetPct != null ? `${fmtPct(tf.foreignNetPct, 1)}` : '—';
        const tfSub = tf?.foreignNetRp != null ? fmtIDR(tf.foreignNetRp) : '';
        const az = fn?.altmanZ ?? fn?.altman_z;
        const azZona = fn?.altmanZona ?? fn?.altman_zona;
        const per = fn?.perTtm ?? fn?.per_ttm;
        const fnTxt = azZona ? `${esc(azZona)} ${num(az, 2)}` : (fn ? 'Bank / N/A' : 'Belum tarik');
        return `<tr class="intel-row${selected ? ' is-selected' : ''}" data-ticker="${esc(item.ticker)}">
          ${tickerTd}
          ${priceTd}
          <td>${badge(`${item.sensingScore ?? '—'} · ${smMeta.label}`, smMeta.tone)}<div class="intel-cell-sub">${rRow?.foreignNet1d != null ? `Asing 1D: ${fmtIDR(rRow.foreignNet1d)}` : ''}</div></td>
          <td class="${signCls(obiVal)}">${obTxt}</td>
          <td class="${signCls(tf?.foreignNetPct)}"><div>${tfTxt}</div>${tfSub ? `<div class="intel-cell-sub">${esc(tfSub)}</div>` : ''}</td>
          <td><div>${fnTxt}</div>${per != null ? `<div class="intel-cell-sub">PER ${num(per, 1)}×</div>` : ''}</td>
          ${whyTd}
          ${actionTd}
        </tr>`;
      }

      if (activeLens === 'intel_bandar') {
        const purityTxt = ctx.netToGrossPurity != null ? `${num(ctx.netToGrossPurity * 100, 0)}% murni` : '—';
        const zoneTxt = ctx.costZone ? esc(ctx.costZone.replaceAll('_', ' ')) : '';
        return `<tr class="intel-row${selected ? ' is-selected' : ''}" data-ticker="${esc(item.ticker)}">
          ${tickerTd}
          ${priceTd}
          <td>${brokerCell}</td>
          <td class="num">${costCell}${zoneTxt ? `<div class="intel-cell-sub">${zoneTxt}</div>` : ''}</td>
          <td>${pulseCell}<div class="intel-cell-sub">${purityTxt} · ${tiltBadge(effStrength)}</div></td>
          <td class="num"><div>${esc(projTxt.headline)}</div><div class="intel-cell-sub">${esc(projTxt.sub)}</div></td>
          ${whyTd}
          ${actionTd}
        </tr>`;
      }

      const smCell = `<div>${badge(`${item.sensingScore ?? '—'} · ${smMeta.label}`, smMeta.tone)}</div><div class="intel-cell-sub">${ob?.obi5 != null ? `OBI5 ${ob.obi5 > 0 ? '+' : ''}${num(ob.obi5, 2)}` : ''}${tf?.foreignNetPct != null ? `${ob?.obi5 != null ? ' · ' : ''}Tick ${fmtPct(tf.foreignNetPct, 1)}` : ''}</div>`;
      const modalProjCell = `${costCell}<div class="intel-cell-sub">${badge(phMeta.label, phMeta.tone)} · R1: ${esc(projTxt.headline)}</div>`;
      return `<tr class="intel-row${selected ? ' is-selected' : ''}" data-ticker="${esc(item.ticker)}">
        ${tickerTd}
        ${priceTd}
        <td>${smCell}</td>
        <td>${brokerCell}</td>
        <td>${modalProjCell}</td>
        ${whyTd}
        ${actionTd}
      </tr>`;
    }).join('');

    if (sorted.length && !sorted.some((x) => x.ticker === activeTicker)) {
      renderDetail(sorted[0]);
    }
  }

  // --- Watchlist Inti modal (consolidated from Radar page) ---
  function renderWatchlistModal() {
    const activeSet = new Set(draftWatchlist);
    if (wlCountLbl) wlCountLbl.textContent = `Daftar aktif (${draftWatchlist.length} emiten)`;
    if (wlChipList) {
      wlChipList.innerHTML = draftWatchlist.length
        ? draftWatchlist.map((sym) => `<li class="wl-chip"><span>${esc(sym)}</span><button type="button" data-rm="${esc(sym)}" aria-label="Hapus ${esc(sym)} dari watchlist">×</button></li>`).join('')
        : '<li class="num-mut">Belum ada emiten dipilih.</li>';
    }
    const candidates = (radarData?.candidates || []).map((c) => c.ticker);
    if (wlSuggestions) {
      wlSuggestions.innerHTML = candidates.filter((t) => !activeSet.has(t)).map((t) => `<option value="${esc(t)}">`).join('');
    }
    if (wlQuickPicks) {
      const picks = (radarData?.candidates || [])
        .filter((c) => !activeSet.has(c.ticker))
        .slice(0, 12);
      wlQuickPicks.innerHTML = picks.length
        ? picks.map((c) => `<button type="button" class="chip-btn" data-add="${esc(c.ticker)}">+ ${esc(c.ticker)}</button>`).join('')
        : '<span class="num-mut">Semua kandidat teratas sudah ada di Watchlist Inti.</span>';
    }
  }

  function openWatchlistModal() {
    draftWatchlist = [...getActiveCoreSet()];
    if (wlFeedback) wlFeedback.textContent = '';
    renderWatchlistModal();
    if (wlDialog?.showModal) wlDialog.showModal();
    else wlDialog?.setAttribute('open', '');
    wlAddInput?.focus();
  }

  btnEditWatchlist?.addEventListener('click', openWatchlistModal);
  wlCloseBtn?.addEventListener('click', () => wlDialog?.close());
  wlCancelBtn?.addEventListener('click', () => wlDialog?.close());

  if (wlDialog && !('closedBy' in HTMLDialogElement.prototype)) {
    let pressedOutside = false;
    const isOutside = (e) => {
      const r = wlDialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    wlDialog.addEventListener('pointerdown', (e) => { pressedOutside = isOutside(e); });
    wlDialog.addEventListener('pointerup', (e) => { if (pressedOutside && isOutside(e)) wlDialog.close(); });
  }

  wlAddForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const parsed = parseWatchlistTickers(wlAddInput?.value || '');
    if (!parsed.length) {
      if (wlFeedback) wlFeedback.textContent = 'Masukkan kode saham 4 huruf yang valid (mis. ANTM atau ADRO).';
      return;
    }
    const existing = new Set(draftWatchlist);
    const added = [];
    for (const sym of parsed) {
      if (!existing.has(sym)) {
        existing.add(sym);
        draftWatchlist.push(sym);
        added.push(sym);
      }
    }
    if (wlAddInput) wlAddInput.value = '';
    if (wlFeedback) {
      wlFeedback.textContent = added.length ? `${added.join(', ')} ditambahkan ke draft.` : `${parsed.join(', ')} sudah ada di Watchlist Inti.`;
    }
    renderWatchlistModal();
  });

  wlChipList?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('button[data-rm]');
    if (!btn) return;
    const sym = btn.dataset.rm;
    draftWatchlist = draftWatchlist.filter((t) => t !== sym);
    if (wlFeedback) wlFeedback.textContent = `${sym} dihapus dari draft.`;
    renderWatchlistModal();
  });

  wlQuickPicks?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('button[data-add]');
    if (!btn) return;
    const sym = btn.dataset.add;
    if (!draftWatchlist.includes(sym)) {
      draftWatchlist.push(sym);
      if (wlFeedback) wlFeedback.textContent = `${sym} ditambahkan ke draft.`;
      renderWatchlistModal();
    }
  });

  wlResetBtn?.addEventListener('click', () => {
    draftWatchlist = [...defaultCoreTickers];
    if (wlFeedback) wlFeedback.textContent = `Dikembalikan ke default bawaan (${draftWatchlist.length} emiten). Klik Simpan & Terapkan.`;
    renderWatchlistModal();
  });

  wlCopyBtn?.addEventListener('click', async () => {
    const text = draftWatchlist.join(', ');
    try {
      await navigator.clipboard.writeText(text);
      if (wlFeedback) wlFeedback.textContent = `${draftWatchlist.length} kode emiten disalin ke clipboard.`;
    } catch {
      if (wlFeedback) wlFeedback.textContent = `Salin manual daftar ini: ${text}`;
    }
  });

  wlSaveBtn?.addEventListener('click', () => {
    if (!draftWatchlist.length) {
      if (wlFeedback) wlFeedback.textContent = 'Minimal 1 kode emiten harus dipilih.';
      return;
    }
    const sameAsDefault = draftWatchlist.length === defaultCoreTickers.length
      && draftWatchlist.every((t) => defaultCoreTickers.includes(t));
    customWatchlist = sameAsDefault ? saveCustomWatchlist(null) : saveCustomWatchlist(draftWatchlist);
    updateUniverseOptionLabel();
    if (fUniverse) fUniverse.value = 'core15';
    wlDialog?.close();
    renderPillarHub();
    renderTable();
  });

  // --- Live Order Book Slot AM & Broker Tick Scan ---
  async function scanSpecificBroker(code) {
    const broker = String(code || '').trim().toUpperCase();
    if (!broker || !brokerBtn || !brokerOut) return;
    const tickDate = radarData?.sources?.tickDate || payload?.sources?.tickDate;
    brokerBtn.disabled = true;
    brokerOut.dataset.liveUsed = '1';
    brokerOut.textContent = `Memindai net flow tick untuk broker ${broker} (${tickDate || 'terbaru'})…`;
    for (const ch of document.querySelectorAll('#broker-quick-chips .chip-btn')) {
      ch.setAttribute('aria-pressed', String(ch.dataset.broker === broker));
    }
    const preloaded = radarData?.brokerScans?.[broker];
    try {
      const json = await callMcpTool('scan_broker_flow_tick', {
        ...(tickDate ? { date: tickDate } : {}),
        broker,
        sort: 'net_buy',
        limit: 8,
      });
      const rows = json.data?.data || [];
      brokerOut.innerHTML = rows.length
        ? `<strong>Top Beli Broker ${esc(broker)} (${esc(json.data?.tanggal || tickDate || 'terbaru')}):</strong> `
          + rows.slice(0, 6).map((r) => `<a class="ticker-link" href="decision.html?ticker=${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a> <span class="${signCls(r.net_rp)}">${fmtIDR(r.net_rp)}</span>`).join(' · ')
        : `Tidak ada akumulasi menonjol untuk broker ${esc(broker)} pada ${esc(tickDate || 'tanggal tersebut')}.`;
    } catch (err) {
      if (Array.isArray(preloaded) && preloaded.length) {
        brokerOut.innerHTML = `<strong>Arsip Scan Broker ${esc(broker)} (${esc(tickDate)}):</strong> `
          + preloaded.slice(0, 6).map((r) => `<a class="ticker-link" href="decision.html?ticker=${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a> (${fmtIDR(r.net_rp)})`).join(' · ');
      } else {
        brokerOut.textContent = `Scan broker live belum tersedia: ${err.message}`;
      }
    } finally {
      brokerBtn.disabled = false;
    }
  }

  btnLiveAmOb?.addEventListener('click', async () => {
    const amDate = radarData?.sources?.orderbookLatestAmDate || layer2Sources?.orderbookLatestAmDate;
    btnLiveAmOb.disabled = true;
    if (liveAmBox) {
      liveAmBox.hidden = false;
      liveAmBox.textContent = `Mengambil data Order Book sesi pagi (${amDate || 'terbaru'})…`;
    }
    try {
      const json = await callMcpTool('scan_orderbook', {
        ...(amDate ? { date: amDate } : {}),
        slot: 'AM',
        sort: 'obi5',
        dir: 'desc',
        min_value: 2000000000,
        limit: 8,
      });
      const rows = json.data?.data || [];
      if (liveAmBox) {
        liveAmBox.innerHTML = `<strong>Potret Live Order Book Slot AM (${esc(json.data?.tanggal || amDate || 'terbaru')}):</strong> `
          + (rows.length
            ? rows.map((r) => `<a class="ticker-link" href="decision.html?ticker=${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a> OBI5 ${r.obi5 > 0 ? '+' : ''}${num(r.obi5, 2)} (${fmtPrice(r.last)})`).join(' · ')
            : 'Data slot AM belum tersedia.');
      }
    } catch (err) {
      if (liveAmBox) liveAmBox.textContent = `Gagal memuat slot AM live: ${err.message}`;
    } finally {
      btnLiveAmOb.disabled = false;
    }
  });

  brokerForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    scanSpecificBroker(brokerInput?.value);
  });
  for (const ch of document.querySelectorAll('#broker-quick-chips .chip-btn')) {
    const bm = getBrokerMeta(ch.dataset.broker);
    ch.classList.add(bm.colorClass);
    ch.title = bm.tooltip;
    ch.innerHTML = `<i class="brk-dot" aria-hidden="true"></i>${esc(bm.code)}`;
    ch.addEventListener('click', () => {
      if (brokerInput) brokerInput.value = ch.dataset.broker;
      scanSpecificBroker(ch.dataset.broker);
    });
  }

  // --- Event wiring for Pillars, Tabs, Lens Switcher, Filters, Table, and AI ---
  workspaceTabs?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('button[data-intel-tab]');
    if (!btn) return;
    setIntelTab(btn.dataset.intelTab);
  });
  workspaceTabs?.addEventListener('keydown', (e) => {
    const tabs = [...workspaceTabs.querySelectorAll('button[data-intel-tab]')];
    const idx = tabs.indexOf(document.activeElement);
    if (idx < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next >= 0) {
      e.preventDefault();
      tabs[next].focus();
      setIntelTab(tabs[next].dataset.intelTab);
    }
  });
  glossaryLink?.addEventListener('click', () => {
    if (glossaryEl) glossaryEl.open = true;
  });

  defsWrap?.addEventListener('click', (e) => {
    const pickBtn = e.target.closest?.('button[data-pick-ticker]');
    if (pickBtn && payload) {
      const sym = pickBtn.dataset.pickTicker;
      const lens = pickBtn.dataset.pickLens;
      setIntelTab('screening');
      if (lens) setActiveLens(lens);
      const hit = payload.items.find((x) => x.ticker === sym);
      if (hit) {
        renderDetail(hit);
        document.getElementById('intel-detail-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      return;
    }
    const lensBtn = e.target.closest?.('button[data-select-lens]');
    const card = e.target.closest?.('.pillar-card[data-lens-card]');
    const nextLens = lensBtn?.dataset?.selectLens || card?.dataset?.lensCard;
    if (nextLens) {
      setIntelTab('screening');
      setActiveLens(nextLens);
    }
  });

  viewModeWrap?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('button[data-view]');
    if (!btn) return;
    setActiveLens(btn.dataset.view || 'confluence');
  });

  tbody?.addEventListener('click', (e) => {
    if (e.target.closest?.('#intel-reset-filters')) {
      if (fStatus) fStatus.value = 'all';
      if (fSensing) fSensing.value = 'all';
      if (fPos) fPos.value = 'all';
      if (fUniverse) fUniverse.value = 'all';
      if (fQuery) fQuery.value = '';
      activeIntent = 'all';
      activePreset = 'all';
      if (intentWrap) {
        for (const b of intentWrap.querySelectorAll('.intent-btn')) {
          b.setAttribute('aria-pressed', String(b.dataset.intent === 'all'));
        }
      }
      renderPresetSidebar();
      setActiveLens('all');
      return;
    }
    const cmpBtn = e.target.closest?.('[data-compare]');
    if (cmpBtn) {
      const tk = cmpBtn.dataset.compare;
      if (compareTickers.includes(tk)) compareTickers = compareTickers.filter((x) => x !== tk);
      else if (compareTickers.length < 2) compareTickers.push(tk);
      else compareTickers = [compareTickers[1], tk];
      syncCompareBar();
      renderTable();
      return;
    }
    const btn = e.target.closest?.('[data-select]');
    const row = e.target.closest?.('tr[data-ticker]');
    const sym = btn?.dataset?.select || (e.target.closest?.('a') ? null : row?.dataset?.ticker);
    if (!sym || !payload) return;
    const hit = payload.items.find((x) => x.ticker === sym);
    if (hit) {
      renderDetail(hit);
      document.getElementById('intel-detail-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  });

  for (const elFilter of [fStatus, fSensing, fPos, fUniverse]) {
    elFilter?.addEventListener('change', renderTable);
  }
  fQuery?.addEventListener('input', renderTable);

  intentWrap?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('button[data-intent]');
    if (!btn) return;
    activeIntent = btn.dataset.intent || 'all';
    for (const b of intentWrap.querySelectorAll('.intent-btn')) {
      b.setAttribute('aria-pressed', String(b === btn));
    }
    renderTable();
  });

  presetGroupsHost?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('button[data-preset-id]');
    if (!btn) return;
    const pid = btn.dataset.presetId || 'all';
    activePreset = activePreset === pid ? 'all' : pid;
    if (activePreset !== 'all' && activePreset !== 'confluence_2x' && activeLens === 'confluence') {
      setActiveLens('all');
    }
    const meta = (payload?.presetCatalog || []).find((p) => p.id === activePreset);
    if (lensExplainEl && meta) {
      lensExplainEl.innerHTML = `Preset <b>${esc(meta.label)}</b>: ${esc(meta.desc)}`;
    }
    renderPresetSidebar();
    setIntelTab('screening');
    renderTable();
    document.getElementById('screener-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  presetClearBtn?.addEventListener('click', () => {
    activePreset = 'all';
    renderPresetSidebar();
    setActiveLens(activeLens);
  });

  aiPresets?.addEventListener('click', (e) => {
    const chip = e.target.closest?.('button[data-ai-question]');
    if (!chip || !aiInput || !aiForm) return;
    for (const btn of aiPresets.querySelectorAll('.preset-chip-btn')) {
      btn.setAttribute('aria-pressed', String(btn === chip));
    }
    activeAiMode = chip.dataset.aiMode || 'intel-bandar';
    aiInput.value = chip.dataset.aiQuestion || '';
    aiForm.requestSubmit();
  });

  async function runAiSubmit({ skipCache = false } = {}) {
    const item = getActiveItem();
    if (!item && activeAiMode === 'intel-bandar') return;
    const question = (aiInput?.value || '').trim();
    const useRadarMode = activeAiMode === 'radar' && (radarData || payload?.marketAiBrief);
    const cacheKey = useRadarMode
      ? `radar|${radarData?.dataAsOf || payload?.dataAsOf}|${question}`
      : `intel-bandar|${item?.ticker}|${item?.dataAsOf}|${question}`;
    if (!skipCache && intelAiCache.has(cacheKey)) {
      renderAiMarkdown(aiOut, intelAiCache.get(cacheKey));
      return;
    }
    aiBtn.disabled = true;
    aiBtn.textContent = 'Menyusun Analisa AI…';
    renderAiMarkdown(aiOut, useRadarMode
      ? 'Menyusun ringkasan 3 lensa screener hari ini…'
      : `Menyusun analisa ${item.ticker}…`);
    const submitMode = useRadarMode ? 'radar' : 'intel-bandar';
    try {
      const reqBody = useRadarMode
        ? {
            mode: 'radar',
            question,
            radar: {
              dataAsOf: radarData?.dataAsOf || payload?.dataAsOf,
              sources: radarData?.sources || payload?.sources,
              universeSummary: radarData?.universeSummary,
              aiBrief: radarData?.aiBrief || payload?.marketAiBrief || null,
              topCandidates: (radarData?.candidates || []).slice(0, 10).map((c) => ({
                ticker: c.ticker,
                inLq45: c.inLq45,
                rating: c.rating,
                sensingScore: c.sensingScore,
                sensingTag: c.sensingTag,
                bootstrap: c.bootstrapStatus,
                foreignNet1d: c.foreignNet1d,
                obi5: c.orderBook?.obi5 ?? null,
                tickForeignPct: c.tickFlow?.foreignNetPct ?? null,
                altmanZona: c.fundamentals?.altmanZona ?? null,
                reasons: c.sensingReasons,
              })),
              dominantBrokers: (radarData?.dominantBrokers || []).slice(0, 5),
            },
          }
        : {
            mode: 'intel-bandar',
            intel: item,
            decision: decisionByTicker.get(item.ticker) || null,
            layer2: layer2ByTicker.get(item.ticker) || null,
            question,
          };
      const hdr = useRadarMode
        ? `Screener Terpadu · As Of ${radarData?.dataAsOf || payload?.dataAsOf || '—'}`
        : `${item.ticker} · As Of ${item.dataAsOf || '—'}`;
      const res = await requestAiAnalysis({
        endpointPayload: reqBody,
        cacheKey,
        headerLabel: hdr,
        skipCache,
      });
      if (res.source !== 'deterministic-fallback') {
        intelAiCache.set(cacheKey, res.text);
      }
      renderAiMarkdown(aiOut, res.text);
      if (res.source === 'deterministic-fallback') {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'chip-btn';
        retryBtn.style.marginTop = '10px';
        retryBtn.textContent = 'Coba Ulang Gemini';
        retryBtn.addEventListener('click', () => {
          activeAiMode = submitMode;
          runAiSubmit({ skipCache: true });
        });
        aiOut.append(retryBtn);
      }
    } catch (err) {
      renderAiMarkdown(aiOut, `Analisa AI belum tersedia: ${err.message}`);
    } finally {
      aiBtn.disabled = false;
      aiBtn.textContent = 'Analisa Desk (Gemini)';
      activeAiMode = 'intel-bandar';
    }
  }

  aiForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    runAiSubmit();
  });

  async function boot() {
    try {
      const [intelResp, radarResp, decResp, l2Resp] = await Promise.all([
        fetch('data/bandar_intel.json', { cache: 'no-cache' }),
        fetch('data/radar.json', { cache: 'no-cache' }).catch(() => null),
        fetch('data/decisions.json', { cache: 'no-cache' }).catch(() => null),
        fetch('data/layer2.json', { cache: 'no-cache' }).catch(() => null),
      ]);
      if (!intelResp.ok) throw new Error(`HTTP ${intelResp.status}`);
      payload = await intelResp.json();
      if (radarResp && radarResp.ok) {
        radarData = await radarResp.json().catch(() => null);
        for (const c of radarData?.candidates || []) {
          if (c?.ticker) radarByTicker.set(c.ticker, c);
        }
      }
      if (decResp && decResp.ok) {
        const decData = await decResp.json().catch(() => null);
        const rows = decData?.decisions || [];
        for (const r of rows) {
          if (r?.ticker) decisionByTicker.set(r.ticker, r);
        }
        if (countPlan) {
          const aCnt = rows.filter((r) => r.rating === 'A').length;
          const bCnt = rows.filter((r) => r.rating === 'B').length;
          countPlan.textContent = aCnt > 0 ? `${aCnt} A` : `${bCnt} B`;
        }
      }
      if (l2Resp && l2Resp.ok) {
        const l2Data = await l2Resp.json().catch(() => null);
        layer2Sources = l2Data?.sources || null;
        if (l2Data?.byTicker && typeof l2Data.byTicker === 'object') {
          for (const [sym, entry] of Object.entries(l2Data.byTicker)) {
            layer2ByTicker.set(sym, entry);
          }
        }
      }

      defaultCoreTickers = (payload.items || []).filter((x) => x.inCore15).map((x) => x.ticker).sort();
      updateUniverseOptionLabel();

      if (stampDate) stampDate.textContent = payload.dataAsOf || '—';
      if (sideAsof) sideAsof.textContent = `Data per ${payload.dataAsOf || '—'}`;
      if (countIntel) {
        const cfCount = payload.summary?.confluence2xCount;
        countIntel.textContent = String(cfCount ?? payload.summary?.validLeaderCount ?? payload.items?.length ?? '—');
      }
      const freshHost = document.getElementById('fresh-strip-host');
      if (freshHost) {
        const src = layer2Sources || radarData?.sources || {};
        freshHost.innerHTML = buildFreshnessStripHtml([
          { label: 'EOD', date: src.eodDate || payload.dataAsOf },
          { label: 'Broker', date: src.brokerTradesDate || payload.dataAsOf },
          { label: 'Tick', date: src.tickDate || null },
          { label: 'OB', date: src.orderbookDate || null },
        ], src.eodDate || payload.dataAsOf);
      }
      initQuickJump({
        getItems: () => (payload.items || []).map((it) => ({
          ticker: it.ticker,
          rating: it.decisionRating || null,
          status: STATUS_META[it.status]?.label || it.status,
          close: it.lastClose ?? null,
          dominance: it.dominance || null,
        })),
        onSelect: (chosen) => {
          const hit = (payload.items || []).find((x) => x.ticker === chosen.ticker);
          if (hit) {
            setIntelTab('screening');
            renderDetail(hit);
          } else {
            location.href = `decision.html?ticker=${encodeURIComponent(chosen.ticker)}`;
          }
        },
      });

      renderPillarHub();
      diffState = computeScreenerDiff(payload.items || [], payload.dataAsOf || '');
      if (changedCountPill) {
        changedCountPill.textContent = diffState.changes.size > 0
          ? `(${diffState.changes.size})`
          : diffState.hasBaseline ? '(0)' : '(baru)';
        changedCountPill.title = diffState.prevDate
          ? `Dibandingkan snapshot ${diffState.prevDate}`
          : 'Menyimpan baseline snapshot hari ini untuk perbandingan sesi berikutnya';
      }
      saveScreenerSnapshot(payload.items || [], payload.dataAsOf || '');
      renderWatchlistCards();
      renderPresetSidebar();
      renderLiveAndPulse(radarData);

      const sp = new URL(location.href).searchParams;
      const qLens = sp.get('lensa');
      const qTicker = sp.get('ticker')?.toUpperCase();
      const hasConf = (payload.items || []).some((x) => x.confluence2x?.valid);
      const defaultLens = LENS_META[qLens] ? qLens : (hasConf ? 'confluence' : 'all');

      const initial = payload.items.find((x) => x.ticker === qTicker)
        || (defaultLens === 'confluence' ? payload.items.find((x) => x.confluence2x?.valid) : null)
        || payload.items[0];
      activeTicker = initial?.ticker || null;

      setActiveLens(defaultLens, { syncUrl: false });
      renderDetail(initial);
      statusEl.hidden = true;
    } catch (err) {
      statusEl.className = 'desk-state attention error';
      statusEl.textContent = 'Gagal memuat data Screener Terpadu. Coba muat ulang halaman.';
    }
  }

  boot();
}

if (typeof document !== 'undefined') {
  initIntelBandarPage();
}
