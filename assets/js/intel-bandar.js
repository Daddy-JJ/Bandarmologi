import { brokerLegendHtml, brokerTagHtml, esc, fmtIDR, fmtPct, fmtPrice, getBrokerMeta, num, renderAiMarkdown } from './lib.js';

const intelAiCache = new Map();

const STATUS_META = {
  ok: { label: 'Akumulator Valid', tone: 'good' },
  no_campaign: { label: 'Gagal Gate 21D', tone: 'wait' },
  insufficient_window: { label: 'Data Belum Cukup', tone: 'unavail' },
  bootstrap: { label: 'Bootstrap', tone: 'unavail' },
  insufficient: { label: 'Tidak Cukup', tone: 'unavail' },
};

const PHASE_META = {
  ACCELERATING: { label: 'Meningkat (Akselerasi)', tone: 'good' },
  FADING: { label: 'Melambat (Fading)', tone: 'wait' },
  REVERSING: { label: 'Berbalik Arah', tone: 'bad' },
  UNAVAILABLE: { label: 'Belum Terukur', tone: 'unavail' },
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

const DECISION_ACTION_LABEL = {
  BUY_SETUP: 'Layak Setup Beli',
  WATCHLIST_ACTIVE: 'Pantau Ketat',
  WATCHLIST_PASSIVE: 'Pantau Pasif',
  WAIT_AND_SEE: 'Tunggu & Pantau (WAIT)',
};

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
  const actionLabel = DECISION_ACTION_LABEL[action] || (rating ? `Rating ${rating}` : 'Bootstrap / Belum Terklasifikasi');
  const ob = layer2Row?.orderBook || null;
  const fund = layer2Row?.fundamentals || null;
  const tf = layer2Row?.tickFlow || null;
  const flags = new Set(item?.flags || []);
  const effStrength = getEffectiveStrength(item);

  const evidenceFor = [];
  const blockersAndRisks = [];
  if (isBootstrap) {
    blockersAndRisks.push(`Data masih bootstrap/parsial (${item?.observedFlowSessions ?? 0}/21 sesi broker flow) — belum layak dijadikan pijakan tren 21D.`);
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
    evidenceFor.push(`Denyut arus 3/5/21D masih positif tetapi kecepatannya melambat (Fading).`);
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
  let postureLabel = 'Bootstrap / Data Belum Cukup';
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
    evidenceFor: evidenceFor.slice(0, 4),
    blockersAndRisks: blockersAndRisks.slice(0, 4),
    nextTrigger,
    provenance: srcParts.length ? `Sumber: ${srcParts.join(' · ')}` : 'Sumber: Snapshot lokal',
    decisionHref: `decision.html?ticker=${encodeURIComponent(ticker)}`,
  };
}

/** Pure filter function for Intel Bandar screener table. */
export function filterIntelItems(items, filters = {}) {
  const q = String(filters.query || '').trim().toUpperCase();
  return (items || []).filter((item) => {
    if (filters.status && filters.status !== 'all') {
      if (filters.status === 'bootstrap') {
        if (item.status !== 'bootstrap' && item.status !== 'insufficient_window' && item.status !== 'insufficient') return false;
      } else if (item.status !== filters.status) {
        return false;
      }
    }

    if (filters.phase && filters.phase !== 'all') {
      if ((item.flowPulse?.phase || 'UNAVAILABLE') !== filters.phase) return false;
    }

    if (filters.position && filters.position !== 'all') {
      if (filters.position === 'proj_valid' && !item.projection?.valid) return false;
      if (filters.position === 'underwater' && !item.positionContext?.underwater) return false;
      if (filters.position === 'extended' && !item.positionContext?.extendedAboveCost) return false;
    }

    if (filters.universe && filters.universe !== 'all') {
      if (filters.universe === 'core15' && !item.inCore15) return false;
      if (filters.universe === 'lq45' && !item.inLq45) return false;
      if (filters.universe === 'dynamic' && !item.isRadarDynamic) return false;
    }

    if (filters.intentPreset && filters.intentPreset !== 'all') {
      if (filters.intentPreset === 'confluence2x' && !item.confluence2x?.valid) return false;
      if (filters.intentPreset === 'acc_accel' && !(item.status === 'ok' && item.flowPulse?.phase === 'ACCELERATING')) return false;
      if (filters.intentPreset === 'near_cost' && item.positionContext?.costZone !== 'IDEAL_NEAR_COST') return false;
      if (filters.intentPreset === 'divergence_warn') {
        const fl = new Set(item.flags || []);
        if (!fl.has('FLOW_TAPE_DIVERGENCE') && !fl.has('HIGH_CHURN_LOW_PURITY') && item.flowPulse?.phase !== 'REVERSING') return false;
      }
    }

    if (q) {
      const leader = item.campaign?.leader?.brokerCode || '';
      const cand = item.campaign?.leaderCandidate?.brokerCode || '';
      const topBuyers = (item.campaign?.topBuyers || []).map((b) => b.brokerCode || '').join(' ');
      const hay = `${item.ticker} ${leader} ${cand} ${topBuyers}`.toUpperCase();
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
  const kpisEl = document.getElementById('intel-kpis');
  const tbody = document.getElementById('intel-tbody');
  const matchCountEl = document.getElementById('intel-match-count');
  const stampDate = document.getElementById('stamp-date');
  const sideAsof = document.getElementById('side-asof');
  const countIntel = document.getElementById('count-intel');
  const countPlan = document.getElementById('count-plan');
  const guardrailEl = document.getElementById('intel-guardrail');

  const fStatus = document.getElementById('intel-filter-status');
  const fPhase = document.getElementById('intel-filter-phase');
  const fPos = document.getElementById('intel-filter-pos');
  const fUniverse = document.getElementById('intel-filter-universe');
  const fQuery = document.getElementById('intel-filter-query');

  const detailTitle = document.getElementById('intel-detail-title');
  const detailSub = document.getElementById('intel-detail-sub');
  const detailActions = document.getElementById('intel-detail-actions');
  const detailBody = document.getElementById('intel-detail-body');

  const aiForm = document.getElementById('intel-ai-form');
  const aiInput = document.getElementById('intel-ai-q');
  const aiBtn = document.getElementById('intel-ai-btn');
  const aiOut = document.getElementById('intel-ai-out');
  const aiPresets = document.getElementById('intel-ai-presets');

  const sidebar = document.getElementById('sidebar');
  const scrim = document.getElementById('scrim');
  const menuBtn = document.getElementById('menu-btn');

  let payload = null;
  let activeTicker = null;
  let activeIntent = 'all';
  let activeViewMode = 'summary';
  const decisionByTicker = new Map();
  const layer2ByTicker = new Map();
  let layer2Sources = null;
  const intentWrap = document.getElementById('intel-intent-presets');
  const viewModeWrap = document.getElementById('intel-view-mode');
  const defsWrap = document.getElementById('intel-screener-defs');
  const tableHeadRow = document.querySelector('#intel-table thead tr');

  function setMenu(open) {
    if (!sidebar || !scrim || !menuBtn) return;
    sidebar.dataset.open = open ? 'true' : 'false';
    scrim.dataset.open = open ? 'true' : 'false';
    menuBtn.setAttribute('aria-expanded', String(open));
  }
  menuBtn?.addEventListener('click', () => setMenu(sidebar.dataset.open !== 'true'));
  scrim?.addEventListener('click', () => setMenu(false));

  function getActiveItem() {
    if (!payload?.items?.length) return null;
    return payload.items.find((x) => x.ticker === activeTicker) || payload.items[0];
  }

  function renderKpis(data) {
    const s = data.summary || {};
    const cards = [
      { label: 'Universe Dianalisa', value: String(s.totalTracked ?? 0), sub: `${s.windowEvaluatedCount ?? 0} siap 21D · ${s.bootstrapCount ?? 0} bootstrap`, cls: 'plain' },
      { label: 'Akumulator Inti Valid', value: String(s.validLeaderCount ?? 0), sub: `${s.candidateOnlyCount ?? 0} kandidat gagal gate`, cls: (s.validLeaderCount ?? 0) > 0 ? 'up' : 'plain' },
      { label: 'Arus 3/5/21D Menguat', value: String(s.acceleratingCount ?? 0), sub: `${s.reversingCount ?? 0} berbalik arah (reversing)`, cls: (s.acceleratingCount ?? 0) > 0 ? 'up' : 'plain' },
      { label: 'Proyeksi R1 Valid', value: String(s.projectionValidCount ?? 0), sub: 'Terbatas ATR14 & fraksi BEI', cls: 'plain' },
      { label: 'Harga di Bawah Cost', value: String(s.underwaterCount ?? 0), sub: 'Konteks posisi, bukan sinyal beli', cls: (s.underwaterCount ?? 0) > 0 ? 'dn' : 'plain' },
    ];
    kpisEl.innerHTML = cards.map((k) => `<div class="kpi">
      <div class="kpi-label">${esc(k.label)}</div>
      <div class="kpi-value ${k.cls}">${esc(k.value)}</div>
      <div class="kpi-foot">${esc(k.sub)}</div>
    </div>`).join('');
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
    const leader = item.campaign?.leader;
    const cand = item.campaign?.leaderCandidate;
    const refBroker = leader || cand;
    const ctx = item.positionContext || {};
    const proj = item.projection || {};
    const comp = proj.components || {};
    const pulseWin = item.flowPulse?.windowsIdr || {};
    const lotSharePct = ctx.leaderLotShare != null ? `${num(ctx.leaderLotShare * 100, 2)}%` : ctx.candidateLotShare != null ? `${num(ctx.candidateLotShare * 100, 2)}%` : '—';
    const valSharePct = ctx.leaderValueShare != null ? `${num(ctx.leaderValueShare * 100, 2)}%` : '—';

    const confPill = item.confluence2x?.valid
      ? ` <span class="conf-2x-pill ${item.confluence2x.tier === 'WATCH' ? 'is-watch' : ''}" title="Lolos Radar Smart Money + Akumulator Valid 21D Intel Bandar">CONFLUENCE 2X</span>`
      : '';
    detailTitle.innerHTML = `${esc(item.ticker)} — Peta Posisi &amp; Proyeksi ${badge(stMeta.label, stMeta.tone)}${confPill}`;
    detailSub.textContent = `Close ${fmtPrice(item.lastClose)} · As Of ${item.dataAsOf || '—'} · Decision v1: Rating ${item.decisionRating || '—'} (${item.decisionAction || 'Bootstrap'})`;
    detailActions.innerHTML = `<a class="btn-ghost" href="decision.html?ticker=${encodeURIComponent(item.ticker)}">Buka Decision &amp; Rencana →</a>`;

    const insightList = (item.insights || []).map((line) => `<li>${esc(line)}</li>`).join('');
    const flagItems = (item.flagDescriptions || []).map((desc) => `<li>${esc(desc)}</li>`).join('');

    const brokerBlock = `<article class="l2-card">
      <div class="l2-card-head">
        <h3>${leader ? 'Akumulator Inti (Lolos Gate 21D)' : cand ? 'Kandidat Audit (Gagal Gate)' : 'Status Kampanye'}</h3>
        ${ctx.underwater ? badge('HARGA DI BAWAH COST', 'bad') : ctx.extendedAboveCost ? badge('HARGA >12% DI ATAS COST', 'wait') : ''}
      </div>
      ${refBroker ? `<dl class="intel-kv">
        <dt>Broker Referensi</dt><dd>${brokerTagHtml(refBroker.brokerCode, { name: refBroker.brokerName, origin: refBroker.brokerOrigin, showName: true })}</dd>
        <dt>Cakupan · Konsistensi</dt><dd>${refBroker.observedSessions ?? 0}/${refBroker.expectedSessions ?? 21} sesi · ${refBroker.consistency != null ? `${num(refBroker.consistency * 100, 0)}%` : '—'}</dd>
        <dt>Net Value · Net Lot</dt><dd class="${signCls(refBroker.netValue)}">${fmtIDR(refBroker.netValue)} · ${refBroker.netLot != null ? `${num(refBroker.netLot, 0)} lot` : '—'}</dd>
        <dt>Porsi Lot · Porsi Nilai</dt><dd>${esc(lotSharePct)} · ${esc(valSharePct)}</dd>
        <dt>Estimasi Net Cost</dt><dd>${fmtPrice(refBroker.netCost)} (${ctx.costGapPct != null ? fmtPct(ctx.costGapPct, 1) : '—'})</dd>
        <dt>VWAP Beli / Jual</dt><dd>${fmtPrice(refBroker.vwapBuy)} / ${fmtPrice(refBroker.vwapSell)}</dd>
      </dl>` : `<p class="desk-muted">${esc(item.campaign?.ineligibleReasons?.[0] || 'Belum ada broker pembeli dominan.')}</p>`}
      ${!leader && item.campaign?.ineligibleReasons?.length ? `<div class="intel-note-warn"><b>Alasan tidak dipromosikan:</b> ${esc(item.campaign.ineligibleReasons.join(' '))}</div>` : ''}
    </article>`;

    const pulseProjBlock = `<article class="l2-card">
      <div class="l2-card-head">
        <h3>Denyut Arus &amp; Skenario Proyeksi</h3>
        ${badge(phMeta.label, phMeta.tone)}
      </div>
      <div class="l2-stat-grid">
        <div class="l2-stat"><div class="l2-stat-lbl">Arus 3 Sesi</div><div class="l2-stat-val ${signCls(pulseWin['3'])}">${fmtIDR(pulseWin['3'])}</div></div>
        <div class="l2-stat"><div class="l2-stat-lbl">Arus 5 Sesi</div><div class="l2-stat-val ${signCls(pulseWin['5'])}">${fmtIDR(pulseWin['5'])}</div></div>
        <div class="l2-stat"><div class="l2-stat-lbl">Arus 21 Sesi</div><div class="l2-stat-val ${signCls(pulseWin['21'])}">${fmtIDR(pulseWin['21'])}</div></div>
        <div class="l2-stat"><div class="l2-stat-lbl">Vol Relatif 20D</div><div class="l2-stat-val">${ctx.relativeVolume20 != null ? `${num(ctx.relativeVolume20, 2)}×` : '—'}</div></div>
        <div class="l2-stat"><div class="l2-stat-lbl">Proyeksi R1 (Skenario)</div><div class="l2-stat-val">${proj.valid ? `${fmtPrice(proj.r1)} (${fmtPct(proj.upsideR1Pct, 1)})` : 'Tidak Tersedia'}</div></div>
        <div class="l2-stat"><div class="l2-stat-lbl">Proyeksi Maks (Skenario)</div><div class="l2-stat-val">${proj.valid ? `${fmtPrice(proj.max)} (${fmtPct(proj.upsideMaxPct, 1)})` : 'Tidak Tersedia'}</div></div>
      </div>
      <div class="intel-proj-foot">
        ${proj.valid
          ? `Komponen: Cost ${fmtPrice(comp.avgCost)} · Premium ${fmtPrice(comp.premium)} (${esc(comp.premiumSource)}) · Absorpsi ${num(comp.absorptionDays, 1)} hari · Tick Rp ${comp.tick ?? '—'}${ctx.nearestSupplyReference ? ` · Ref. Suplai ${fmtPrice(ctx.nearestSupplyReference)} (bukan TP)` : ''}`
          : `${ctx.nearestSupplyReference ? `Ref. Suplai terdekat: ${fmtPrice(ctx.nearestSupplyReference)} (konteks struktur, bukan TP). ` : ''}Target skenario dinonaktifkan (null) untuk menjaga validitas gerbang.`}
      </div>
    </article>`;

    const decRow = decisionByTicker.get(item.ticker) || null;
    const l2Row = layer2ByTicker.get(item.ticker) || null;
    const takeaway = buildTraderTakeaway(item, decRow, l2Row, layer2Sources);
    const takeawayCard = `<section class="trader-takeaway tone-${esc(takeaway.postureTone)}" aria-label="Intisari Keputusan dan Konfluensi 3 Lapis">
      <div class="takeaway-head">
        <div class="takeaway-head-left">
          <h3 class="takeaway-title">Intisari Trader &amp; Konfluensi 3 Lapis</h3>
          ${badge(takeaway.postureLabel, takeaway.postureTone)}
        </div>
        <a class="radar-audit-btn" href="${esc(takeaway.decisionHref)}">Audit Tree &amp; Plan v1 →</a>
      </div>
      <p class="takeaway-sub">${esc(takeaway.headline)}</p>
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

    detailBody.innerHTML = `
      ${takeawayCard}
      <div class="intel-insight-box">
        <h3>Ringkasan Insight Deterministik</h3>
        <ul>${insightList || '<li>Data belum cukup untuk membentuk ringkasan.</li>'}</ul>
      </div>
      <div class="intel-detail-grid">
        ${brokerBlock}
        ${pulseProjBlock}
        ${renderStrengthTable('Kekuatan Multi-Broker Terkini', item.recentStrength)}
        ${renderStrengthTable('Kekuatan Jendela 21 Sesi', item.brokerStrength)}
      </div>
      ${flagItems ? `<details class="evidence-details" style="margin-top:12px"><summary>Penjelasan Gate &amp; Peringatan Teknis (${item.flagDescriptions.length})</summary><ul class="content-list" style="margin-top:8px">${flagItems}</ul></details>` : ''}
    `;

    // Sync AI box cache state for newly selected ticker
    if (aiPresets) {
      for (const chipBtn of aiPresets.querySelectorAll('.preset-chip-btn')) {
        chipBtn.setAttribute('aria-pressed', 'false');
      }
    }
    const cacheKey = `${item.ticker}|${item.dataAsOf}|`;
    if (intelAiCache.has(cacheKey)) {
      renderAiMarkdown(aiOut, intelAiCache.get(cacheKey));
    } else {
      renderAiMarkdown(aiOut, `Klik "Analisa Intel Bandar (Gemini)" untuk menyusun bacaan desk ${item.ticker} berbasis data deterministik di atas.`, { muted: true });
    }

    // Highlight active table row
    for (const tr of tbody.querySelectorAll('tr[data-ticker]')) {
      tr.classList.toggle('is-selected', tr.dataset.ticker === item.ticker);
    }
  }

  function renderTable() {
    if (!payload) return;
    const filtered = filterIntelItems(payload.items || [], {
      status: fStatus?.value,
      phase: fPhase?.value,
      position: fPos?.value,
      universe: fUniverse?.value,
      intentPreset: activeIntent,
      query: fQuery?.value,
    });
    if (matchCountEl) matchCountEl.textContent = `${filtered.length} emiten`;

    if (tableHeadRow) {
      if (activeViewMode === 'radar') {
        tableHeadRow.innerHTML = '<th scope="col">Emiten</th><th scope="col" class="num">Harga</th><th scope="col">Sensing Radar</th><th scope="col">OBI5 · Spread</th><th scope="col">Tick Asing %</th><th scope="col">Altman Z · PER</th><th scope="col">Akumulator 21D</th><th scope="col">Aksi</th>';
      } else if (activeViewMode === 'bandar') {
        tableHeadRow.innerHTML = '<th scope="col">Emiten</th><th scope="col" class="num">Harga</th><th scope="col">Akumulator 21D</th><th scope="col" class="num">Net Cost &amp; Zona</th><th scope="col">Kemurnian · Tilt</th><th scope="col">Denyut 3/5/21D</th><th scope="col" class="num">Skenario R1 – Maks</th><th scope="col">Aksi</th>';
      } else {
        tableHeadRow.innerHTML = '<th scope="col">Emiten</th><th scope="col" class="num">Harga</th><th scope="col">Akumulator Inti / Kandidat</th><th scope="col" class="num">Net Cost &amp; Gap</th><th scope="col">Denyut 3/5/21D</th><th scope="col">Tilt Top 5</th><th scope="col" class="num">Skenario R1 – Maks</th><th scope="col">Aksi</th>';
      }
    }

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="8">
        <div class="empty-recovery">
          <div>Tidak ada emiten yang cocok dengan kombinasi filter Intel Bandar saat ini (mis. kata kunci atau gate posisi terlalu sempit).</div>
          <button type="button" class="btn-reset-filter" id="intel-reset-filters">Reset Semua Filter</button>
        </div>
      </td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map((item) => {
      const stMeta = STATUS_META[item.status] || STATUS_META.bootstrap;
      const phMeta = PHASE_META[item.flowPulse?.phase] || PHASE_META.UNAVAILABLE;
      const leader = item.campaign?.leader;
      const cand = item.campaign?.leaderCandidate;
      const refBroker = leader || cand;
      const ctx = item.positionContext || {};
      const effStrength = getEffectiveStrength(item);
      const projTxt = formatProjectionSummary(item.projection);
      const selected = item.ticker === activeTicker;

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

      const tiltCell = `<div>${tiltBadge(effStrength)}</div><div class="intel-cell-sub">${esc(effStrength.sourceLabel)}</div>`;
      const confBadge = item.confluence2x?.valid
        ? `<span class="conf-2x-pill ${item.confluence2x.tier === 'WATCH' ? 'is-watch' : ''}" title="Lolos Radar Smart Money & Intel Bandar 21D">2X</span>`
        : '';
      const l2 = layer2ByTicker.get(item.ticker);
      const ob = l2?.orderBook;
      const fn = l2?.fundamentals;
      const tf = l2?.tickFlow;
      const actionTd = `<td><div class="intel-row-actions"><button type="button" class="chip-btn" data-select="${esc(item.ticker)}">Analisa</button><a class="radar-audit-btn" href="decision.html?ticker=${encodeURIComponent(item.ticker)}">Cockpit →</a></div></td>`;
      const tickerTd = `<td>
          <div class="ticker-cell">
            <button type="button" class="intel-ticker-btn" data-select="${esc(item.ticker)}">${esc(item.ticker)}</button>
            <div class="mini-tags">
              ${confBadge}
              ${item.inCore15 ? '<span class="mini-pill core">Inti</span>' : ''}
              ${item.inLq45 ? '<span class="mini-pill lq45">LQ45</span>' : ''}
              ${item.decisionRating ? `<span class="mini-pill">v1:${esc(item.decisionRating)}</span>` : ''}
            </div>
          </div>
        </td>`;

      if (activeViewMode === 'radar') {
        const senseTxt = item.sensingScore != null ? `${item.sensingScore}/100 · ${esc(item.sensingTag || '')}` : '—';
        const obTxt = ob?.obi5 != null ? `${fmtPct(ob.obi5 * 100, 0)}${ob.spread_bps != null ? ` · ${num(ob.spread_bps, 0)} bps` : ''}` : '—';
        const tfTxt = tf?.foreignNetPct != null ? fmtPct(tf.foreignNetPct, 1) : '—';
        const fnTxt = fn?.altman_z != null ? `Z ${num(fn.altman_z, 2)} (${esc(fn.altman_zona || '—')})` : (fn?.per_ttm != null ? `PER ${num(fn.per_ttm, 1)}×` : '—');
        return `<tr class="intel-row${selected ? ' is-selected' : ''}" data-ticker="${esc(item.ticker)}">
          ${tickerTd}
          <td class="num">${fmtPrice(item.lastClose)}</td>
          <td>${senseTxt}</td>
          <td class="${signCls(ob?.obi5)}">${obTxt}</td>
          <td class="${signCls(tf?.foreignNetPct)}">${tfTxt}</td>
          <td>${fnTxt}</td>
          <td>${brokerCell}</td>
          ${actionTd}
        </tr>`;
      }

      if (activeViewMode === 'bandar') {
        const purityTxt = ctx.netToGrossPurity != null ? `${num(ctx.netToGrossPurity * 100, 0)}% murni` : '—';
        const zoneTxt = ctx.costZone ? esc(ctx.costZone.replace('_', ' ')) : '';
        return `<tr class="intel-row${selected ? ' is-selected' : ''}" data-ticker="${esc(item.ticker)}">
          ${tickerTd}
          <td class="num">${fmtPrice(item.lastClose)}</td>
          <td>${brokerCell}</td>
          <td class="num">${costCell}${zoneTxt ? `<div class="intel-cell-sub">${zoneTxt}</div>` : ''}</td>
          <td><div>${purityTxt}</div><div class="intel-cell-sub">${tiltBadge(effStrength)}</div></td>
          <td>${pulseCell}</td>
          <td class="num"><div>${esc(projTxt.headline)}</div><div class="intel-cell-sub">${esc(projTxt.sub)}</div></td>
          ${actionTd}
        </tr>`;
      }

      return `<tr class="intel-row${selected ? ' is-selected' : ''}" data-ticker="${esc(item.ticker)}">
        ${tickerTd}
        <td class="num">${fmtPrice(item.lastClose)}</td>
        <td>${brokerCell}</td>
        <td class="num">${costCell}</td>
        <td>${pulseCell}</td>
        <td>${tiltCell}</td>
        <td class="num"><div>${esc(projTxt.headline)}</div><div class="intel-cell-sub">${esc(projTxt.sub)}</div></td>
        ${actionTd}
      </tr>`;
    }).join('');
  }

  tbody?.addEventListener('click', (e) => {
    if (e.target.closest?.('#intel-reset-filters')) {
      if (fStatus) fStatus.value = 'all';
      if (fPhase) fPhase.value = 'all';
      if (fPos) fPos.value = 'all';
      if (fUniverse) fUniverse.value = 'all';
      if (fQuery) fQuery.value = '';
      activeIntent = 'all';
      if (intentWrap) {
        for (const b of intentWrap.querySelectorAll('.intent-btn')) {
          b.setAttribute('aria-pressed', String(b.dataset.intent === 'all'));
        }
      }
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

  for (const elFilter of [fStatus, fPhase, fPos, fUniverse]) {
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

  viewModeWrap?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('button[data-view]');
    if (!btn) return;
    activeViewMode = btn.dataset.view || 'summary';
    for (const b of viewModeWrap.querySelectorAll('button[data-view]')) {
      b.setAttribute('aria-pressed', String(b === btn));
    }
    renderTable();
  });

  aiPresets?.addEventListener('click', (e) => {
    const chip = e.target.closest?.('button[data-ai-question]');
    if (!chip || !aiInput || !aiForm) return;
    for (const btn of aiPresets.querySelectorAll('.preset-chip-btn')) {
      btn.setAttribute('aria-pressed', String(btn === chip));
    }
    aiInput.value = chip.dataset.aiQuestion || '';
    aiForm.requestSubmit();
  });

  aiForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const item = getActiveItem();
    if (!item) return;
    const question = (aiInput?.value || '').trim();
    const cacheKey = `${item.ticker}|${item.dataAsOf}|${question}`;
    if (intelAiCache.has(cacheKey)) {
      renderAiMarkdown(aiOut, intelAiCache.get(cacheKey));
      return;
    }
    aiBtn.disabled = true;
    aiBtn.textContent = 'Menyusun Analisa AI…';
    renderAiMarkdown(aiOut, `Menghubungi /api/analyze (mode intel-bandar) untuk ${item.ticker}…`);
    try {
      const resp = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'intel-bandar',
          intel: item,
          decision: decisionByTicker.get(item.ticker) || null,
          layer2: layer2ByTicker.get(item.ticker) || null,
          question,
        }),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      const text = `[Model: ${json.model}${json.fallbackUsed ? ' (fallback)' : ''} · ${item.ticker} · As Of ${item.dataAsOf}]\n\n${json.analysis}`;
      intelAiCache.set(cacheKey, text);
      renderAiMarkdown(aiOut, text);
    } catch (err) {
      renderAiMarkdown(aiOut, `Analisa AI Intel Bandar belum tersedia: ${err.message}`);
    } finally {
      aiBtn.disabled = false;
      aiBtn.textContent = 'Analisa Intel Bandar (Gemini)';
    }
  });

  async function boot() {
    try {
      const [intelResp, decResp, l2Resp] = await Promise.all([
        fetch('data/bandar_intel.json', { cache: 'no-cache' }),
        fetch('data/decisions.json', { cache: 'no-cache' }).catch(() => null),
        fetch('data/layer2.json', { cache: 'no-cache' }).catch(() => null),
      ]);
      if (!intelResp.ok) throw new Error(`HTTP ${intelResp.status}`);
      payload = await intelResp.json();
      if (stampDate) stampDate.textContent = payload.dataAsOf || '—';
      if (sideAsof) sideAsof.textContent = `EOD ${payload.dataAsOf || '—'} · Rules ${payload.rulesVersion || ''}`;
      if (countIntel) countIntel.textContent = String(payload.summary?.validLeaderCount ?? payload.items?.length ?? '—');
      if (guardrailEl && payload.guardrail) {
        guardrailEl.innerHTML = `<b>Guardrail Intel Bandar:</b> ${esc(payload.guardrail)} <span style="margin-left:8px">${brokerLegendHtml()}</span>`;
      } else if (guardrailEl) {
        guardrailEl.insertAdjacentHTML('beforeend', ` <span style="margin-left:8px">${brokerLegendHtml()}</span>`);
      }
      if (defsWrap && payload.screenerDefinitions) {
        const sd = payload.screenerDefinitions;
        defsWrap.innerHTML = `
          <div class="screener-def-card"><b>Radar Smart Money</b>${esc(sd.radarSmartMoney)}</div>
          <div class="screener-def-card"><b>Intel Bandar (21 Sesi)</b>${esc(sd.intelBandar)}</div>
          <div class="screener-def-card"><b>Notasi Konfluensi 2x</b>${esc(sd.confluence2x)}</div>
        `;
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

      renderKpis(payload);
      const qTicker = new URL(location.href).searchParams.get('ticker')?.toUpperCase();
      const initial = payload.items.find((x) => x.ticker === qTicker) || payload.items[0];
      activeTicker = initial?.ticker || null;
      renderTable();
      renderDetail(initial);
      statusEl.hidden = true;
    } catch (err) {
      statusEl.className = 'desk-state attention error';
      statusEl.textContent = `Gagal memuat Intel Bandar: ${err.message}`;
    }
  }

  boot();
}

if (typeof document !== 'undefined') {
  initIntelBandarPage();
}
