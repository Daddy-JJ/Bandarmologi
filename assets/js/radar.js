import { esc, num } from './lib.js';

const SENSING_META = {
  STRONG_EARLY_ACC: { label: 'Akumulasi Kuat', tone: 'good' },
  WATCH_SMART_MONEY: { label: 'Pantau Smart Money', tone: 'wait' },
  NEUTRAL: { label: 'Netral', tone: 'unavail' },
  DISTRIBUTION_ALERT: { label: 'Waspada Distribusi', tone: 'bad' },
  INSUFFICIENT_DATA: { label: 'Data Belum Cukup', tone: 'unavail' },
};

const radarAiCache = new Map();
const collator = new Intl.Collator('id', { numeric: true, sensitivity: 'base' });

function fmtIDR(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  const sgn = v < 0 ? '−' : v > 0 ? '+' : '';
  if (abs >= 1e12) return `${sgn}Rp ${num(abs / 1e12, 2)} T`;
  if (abs >= 1e9) return `${sgn}Rp ${num(abs / 1e9, 1)} M`;
  if (abs >= 1e6) return `${sgn}Rp ${num(abs / 1e6, 0)} jt`;
  return `${sgn}Rp ${num(abs, 0)}`;
}

function fmtPrice(v) {
  return typeof v === 'number' && Number.isFinite(v) ? `Rp ${num(Math.round(v), 0)}` : '—';
}

function fmtPct(v, d = 1) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), d)}%`;
}

function signCls(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v === 0) return 'num-mut';
  return v > 0 ? 'num-up' : 'num-dn';
}

export function filterCandidates(candidates, filters) {
  const q = String(filters.query || '').trim().toUpperCase();
  return candidates.filter((c) => {
    if (filters.universe === 'lq45' && !c.inLq45) return false;
    if (filters.universe === 'core15' && !c.inCore15) return false;
    if (filters.universe === 'dynamic' && !c.isRadarDynamic) return false;

    if (filters.tag === 'bootstrap' && !c.bootstrapStatus?.isBootstrapping) return false;
    else if (filters.tag !== 'all' && filters.tag !== 'bootstrap' && c.sensingTag !== filters.tag) return false;

    const zona = c.fundamentals?.altmanZona;
    if (filters.health === 'aman' && zona !== 'aman') return false;
    if (filters.health === 'warn' && zona !== 'abu-abu' && zona !== 'rawan') return false;
    if (filters.health === 'bank' && zona != null) return false;

    if (q) {
      const buyerMatch = (c.topBrokersToday?.topBuyers || []).some((b) => b.brokerCode?.includes(q));
      const sellerMatch = (c.topBrokersToday?.topSellers || []).some((b) => b.brokerCode?.includes(q));
      if (!c.ticker.includes(q) && !buyerMatch && !sellerMatch) return false;
    }
    return true;
  });
}

function wireSortableTable(table, statusEl) {
  const thead = table.tHead;
  const tbody = table.tBodies[0];
  if (!thead || !tbody) return;

  function sortBy(button) {
    const th = button.closest('th');
    if (!th) return;
    const type = th.dataset.type || 'text';
    const nextDir = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
    for (const h of thead.rows[0].cells) h.removeAttribute('aria-sort');
    th.setAttribute('aria-sort', nextDir);

    const factor = nextDir === 'ascending' ? 1 : -1;
    const idx = th.cellIndex;
    const rows = [...tbody.rows];
    rows.sort((a, b) => {
      const va = a.cells[idx]?.dataset.value ?? a.cells[idx]?.textContent.trim() ?? '';
      const vb = b.cells[idx]?.dataset.value ?? b.cells[idx]?.textContent.trim() ?? '';
      if (type === 'number') {
        const na = va === '' ? Number.NEGATIVE_INFINITY : Number(va);
        const nb = vb === '' ? Number.NEGATIVE_INFINITY : Number(vb);
        return factor * (na - nb);
      }
      return factor * collator.compare(va, vb);
    });

    for (const row of rows) {
      if (typeof tbody.moveBefore === 'function') tbody.moveBefore(row, null);
      else tbody.appendChild(row);
    }
    if (statusEl) {
      statusEl.textContent = `Diurutkan berdasar ${button.textContent.trim()}, ${nextDir}, ${rows.length} baris.`;
    }
  }

  table.addEventListener('command', (event) => {
    if (event.command === '--sort' && event.source) sortBy(event.source);
  });

  if (!('commandForElement' in HTMLButtonElement.prototype)) {
    for (const btn of thead.querySelectorAll('button[command="--sort"]')) {
      btn.addEventListener('click', () => sortBy(btn));
    }
  }
}

function initRadarPage() {
  const $ = (id) => document.getElementById(id);
  const statusEl = $('radar-status');
  const kpisEl = $('radar-kpis');
  const tbody = $('radar-tbody');
  const table = $('radar-table');
  const sortStatus = $('radar-sort-status');
  const domBody = $('dominant-brokers-body');
  const tickBody = $('tick-pulse-body');
  const tickSub = $('tick-pulse-sub');
  const srcNote = $('radar-sources-note');
  const stampDate = $('stamp-date');
  const sideAsof = $('side-asof');
  const countRadar = $('count-radar');
  const countPlan = $('count-plan');
  const filterUniverse = $('filter-universe');
  const filterTag = $('filter-tag');
  const filterHealth = $('filter-health');
  const filterQuery = $('filter-query');
  const btnAmOb = $('btn-live-am-ob');
  const liveAmBox = $('live-am-result');
  const brokerForm = $('broker-scan-form');
  const brokerInput = $('broker-code-input');
  const brokerOut = $('broker-scan-out');
  const brokerBtn = $('broker-scan-btn');
  const aiForm = $('radar-ai-form');
  const aiQ = $('radar-ai-q');
  const aiOut = $('radar-ai-out');
  const aiBtn = $('radar-ai-btn');

  if (!table || !tbody || !statusEl) return;
  wireSortableTable(table, sortStatus);

  let radarData = null;

  function renderRows() {
    if (!radarData) return;
    const filtered = filterCandidates(radarData.candidates || [], {
      universe: filterUniverse.value,
      tag: filterTag.value,
      health: filterHealth.value,
      query: filterQuery.value,
    });

    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="10" class="num-mut">Tidak ada emiten yang cocok dengan filter aktif.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map((c) => {
      const meta = SENSING_META[c.sensingTag] || SENSING_META.NEUTRAL;
      const boot = c.bootstrapStatus || {};
      const ob = c.orderBook;
      const tf = c.tickFlow;
      const fn = c.fundamentals;
      const topB = c.topBrokersToday?.topBuyers?.[0];
      const zonaTxt = fn?.altmanZona
        ? `${fn.altmanZona} ${num(fn.altmanZ, 2)}`
        : c.fundamentals ? 'Bank / N/A' : 'Belum tarik';
      const perTxt = fn?.perTtm != null ? `PER ${num(fn.perTtm, 1)}x` : '';
      const obiStr = ob?.obi5 != null ? `${ob.obi5 > 0 ? '+' : ''}${num(ob.obi5, 2)}` : '—';
      const spreadStr = ob?.spreadBps != null ? `${num(ob.spreadBps, 0)} bps` : '';
      const scoreVal = c.sensingScore ?? -1;

      return `<tr>
        <td data-value="${esc(c.ticker)}">
          <div class="ticker-cell">
            <a class="ticker-link" href="decision.html?ticker=${encodeURIComponent(c.ticker)}">${esc(c.ticker)}</a>
            <div class="mini-tags">
              ${c.inLq45 ? '<span class="mini-pill lq45">LQ45</span>' : ''}
              ${c.isRadarDynamic ? '<span class="mini-pill">Dinamis</span>' : ''}
              ${boot.isBootstrapping ? `<span class="mini-pill boot">Bootstrap ${boot.observedFlowSessions}/${boot.requiredFlowSessions}</span>` : ''}
            </div>
          </div>
        </td>
        <td data-value="${c.close ?? ''}">
          <div>${fmtPrice(c.close)}</div>
          <div class="${signCls(c.changePct)}">${fmtPct(c.changePct, 2)}</div>
        </td>
        <td data-value="${scoreVal}">
          <span class="badge ${meta.tone}">${c.sensingScore ?? '—'} · ${esc(meta.label)}</span>
        </td>
        <td data-value="${esc(c.rating || 'Z')}">
          ${c.rating ? `<span class="badge ${c.rating === 'A' ? 'good' : c.rating === 'B' ? 'wait' : c.rating === 'C' ? 'unavail' : 'bad'}">Rating ${esc(c.rating)}</span>` : '<span class="num-mut">Dinamis</span>'}
        </td>
        <td data-value="${c.foreignNet1d ?? ''}" class="${signCls(c.foreignNet1d)}">${fmtIDR(c.foreignNet1d)}</td>
        <td data-value="${tf?.foreignNetPct ?? ''}" class="${signCls(tf?.foreignNetPct)}">
          <div>${tf?.foreignNetPct != null ? fmtPct(tf.foreignNetPct, 1) : '—'}</div>
          ${tf?.foreignNetRp != null ? `<div class="num-mut">${fmtIDR(tf.foreignNetRp)}</div>` : ''}
        </td>
        <td data-value="${ob?.obi5 ?? ''}" class="${signCls(ob?.obi5)}">
          <div>${obiStr}</div>
          <div class="num-mut">${spreadStr}</div>
        </td>
        <td data-value="${fn?.altmanZ ?? ''}">
          <div>${esc(zonaTxt)}</div>
          <div class="num-mut">${esc(perTxt)}</div>
        </td>
        <td>
          ${topB ? `<strong>${esc(topB.brokerCode)}</strong> <span class="num-up">${fmtIDR(topB.netValue)}</span>` : '<span class="num-mut">—</span>'}
        </td>
        <td>
          <a class="radar-audit-btn" href="decision.html?ticker=${encodeURIComponent(c.ticker)}">Audit →</a>
        </td>
      </tr>`;
    }).join('');
  }

  function renderStaticSections(data) {
    const sum = data.universeSummary || {};
    const src = data.sources || {};
    const quota = data.quota || {};

    if (stampDate) stampDate.textContent = src.eodDate || data.dataAsOf || '—';
    if (sideAsof) sideAsof.textContent = `EOD ${src.eodDate || '—'} · Tick ${src.tickDate || '—'}`;
    if (countRadar) countRadar.textContent = String(sum.strongEarlyAccCount || sum.lq45Count || '—');

    if (srcNote) {
      srcNote.textContent = `EOD Harga/Broker: ${src.eodDate || '—'} · Tick Scan (150 likuid): ${src.tickDate || '—'} · Order Book: ${src.orderbookDate || '—'} (${src.orderbookSlot || 'EOD'}) · Fundamental: ${src.fundamentalsDate || '—'}`;
    }

    const kpiData = [
      ['Universe Terpantau', `${sum.totalTracked ?? 0}`, `${sum.lq45Count ?? 0} LQ45 · ${sum.radarDynamicCount ?? 0} Dinamis`],
      ['Akumulasi Kuat', `${sum.strongEarlyAccCount ?? 0}`, `${sum.watchSmartMoneyCount ?? 0} Pantau Smart Money`],
      ['Status Bootstrap', `${sum.fullOrPartialCount ?? 0} Lengkap`, `${sum.bootstrappingCount ?? 0} LQ45 baru (<10 sesi)`],
      ['Waspada Distribusi', `${sum.distributionAlertCount ?? 0}`, 'Filter kombinasi flow & tick'],
      ['Kuota MCP Harian', quota.sisa_hari_ini != null ? `${quota.sisa_hari_ini}/100` : 'Cached', `Sync ${src.syncedAt ? src.syncedAt.slice(11, 16) + ' WIB' : 'snapshot'}`],
    ];
    kpisEl.innerHTML = kpiData.map(([lbl, val, foot]) => `
      <div class="kpi">
        <div class="kpi-label">${esc(lbl)}</div>
        <div class="kpi-value plain">${esc(val)}</div>
        <div class="kpi-foot">${esc(foot)}</div>
      </div>`).join('');

    const dom = data.dominantBrokers || [];
    domBody.innerHTML = dom.length
      ? `<div class="radar-list">${dom.slice(0, 8).map((b) => {
          const buys = (b.netBuyTickers || []).slice(0, 3).map((x) => `${x.ticker} (${fmtIDR(x.netValue)})`).join(', ');
          return `<div class="radar-list-item">
            <div><strong>${esc(b.brokerCode)}</strong> <span class="num-mut">(${b.brokerType === 'BROKER_TYPE_FOREIGN' ? 'Asing' : 'Lokal'})</span><div class="num-mut">${buys || 'Dominan sisi jual'}</div></div>
            <strong class="${signCls(b.netValueTotal)}">${fmtIDR(b.netValueTotal)}</strong>
          </div>`;
        }).join('')}</div>`
      : '<p class="num-mut">Belum ada ringkasan broker per-ticker untuk sesi terbaru.</p>';

    const pulse = data.marketPulse || {};
    const buys = (pulse.topForeignTickBuy || []).slice(0, 5);
    const sells = (pulse.topForeignTickSell || []).slice(0, 4);
    if (tickSub) tickSub.textContent = `Sumber tick lengkap: ${src.tickDate || '—'}${src.latestTickPartialDate ? ` (parsial ${src.latestTickPartialDate} tidak dipakai untuk ranking)` : ''}`;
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

  async function scanSpecificBroker(code) {
    const broker = String(code || '').trim().toUpperCase();
    if (!broker) return;
    const tickDate = radarData?.sources?.tickDate;
    brokerBtn.disabled = true;
    brokerOut.textContent = `Memindai net flow tick untuk broker ${broker} (${tickDate || 'terbaru'})…`;
    for (const ch of document.querySelectorAll('#broker-quick-chips .chip-btn')) {
      ch.setAttribute('aria-pressed', String(ch.dataset.broker === broker));
    }

    const preloaded = radarData?.brokerScans?.[broker];
    try {
      const resp = await fetch('/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool: 'scan_broker_flow_tick',
          arguments: { ...(tickDate ? { date: tickDate } : {}), broker, sort: 'net_buy', limit: 8 },
        }),
      });
      const json = await resp.json();
      if (!resp.ok || !json.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      const rows = json.data?.data || [];
      const cacheNote = json.cached ? ' · Cache HIT' : ` · Sisa kuota: ${json.data?.meta?.sisa_hari_ini ?? '?'}/100`;
      brokerOut.innerHTML = rows.length
        ? `<strong>Top Beli Broker ${esc(broker)} (${esc(json.data?.tanggal || tickDate || 'terbaru')}${esc(cacheNote)}):</strong> `
          + rows.slice(0, 6).map((r) => `<a class="ticker-link" href="decision.html?ticker=${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a> <span class="${signCls(r.net_rp)}">${fmtIDR(r.net_rp)}</span>`).join(' · ')
        : `Tidak ada akumulasi menonjol untuk broker ${esc(broker)} pada ${esc(tickDate || 'tanggal tersebut')}.`;
    } catch (err) {
      if (Array.isArray(preloaded) && preloaded.length) {
        brokerOut.innerHTML = `<strong>Arsip Scan Broker ${esc(broker)} (${esc(tickDate)}):</strong> `
          + preloaded.slice(0, 6).map((r) => `${esc(r.symbol)} (${fmtIDR(r.net_rp)})`).join(' · ');
      } else {
        brokerOut.textContent = `Scan broker live belum tersedia: ${err.message}`;
      }
    } finally {
      brokerBtn.disabled = false;
    }
  }

  btnAmOb?.addEventListener('click', async () => {
    const amDate = radarData?.sources?.orderbookLatestAmDate;
    btnAmOb.disabled = true;
    liveAmBox.hidden = false;
    liveAmBox.textContent = `Mengambil sapuan Order Book slot AM (${amDate || 'terbaru'}) via /api/mcp (cached 15m)…`;
    try {
      const resp = await fetch('/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool: 'scan_orderbook',
          arguments: { ...(amDate ? { date: amDate } : {}), slot: 'AM', sort: 'obi5', dir: 'desc', min_value: 2000000000, limit: 8 },
        }),
      });
      const json = await resp.json();
      if (!resp.ok || !json.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      const rows = json.data?.data || [];
      liveAmBox.innerHTML = `<strong>Potret Live Order Book Slot AM (${esc(json.data?.tanggal || amDate || 'terbaru')}${json.cached ? ' · Cache HIT' : ''}):</strong> `
        + (rows.length
          ? rows.map((r) => `<a class="ticker-link" href="decision.html?ticker=${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a> OBI5 ${r.obi5 > 0 ? '+' : ''}${num(r.obi5, 2)} (${fmtPrice(r.last)})`).join(' · ')
          : 'Data slot AM belum tersedia.');
    } catch (err) {
      liveAmBox.textContent = `Gagal memuat slot AM live: ${err.message}`;
    } finally {
      btnAmOb.disabled = false;
    }
  });

  brokerForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    scanSpecificBroker(brokerInput.value);
  });
  for (const ch of document.querySelectorAll('#broker-quick-chips .chip-btn')) {
    ch.addEventListener('click', () => {
      brokerInput.value = ch.dataset.broker;
      scanSpecificBroker(ch.dataset.broker);
    });
  }

  aiForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!radarData) return;
    const question = aiQ.value.trim();
    const cacheKey = `${radarData.dataAsOf}:${question}`;
    if (radarAiCache.has(cacheKey)) {
      aiOut.textContent = radarAiCache.get(cacheKey);
      return;
    }
    aiBtn.disabled = true;
    aiBtn.textContent = 'Menyusun Key Takeaways…';
    aiOut.textContent = 'Memanggil Analisa AI Radar (dengan auto-fallback model Free Tier)…';
    try {
      const compactRadar = {
        dataAsOf: radarData.dataAsOf,
        sources: radarData.sources,
        universeSummary: radarData.universeSummary,
        topCandidates: (radarData.candidates || []).slice(0, 12).map((c) => ({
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
        dominantBrokers: (radarData.dominantBrokers || []).slice(0, 6),
      };
      const resp = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'radar', radar: compactRadar, question }),
        signal: AbortSignal.timeout(45000),
      });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error || `HTTP ${resp.status}`);
      const full = `[Model: ${json.model}${json.fallbackUsed ? ' (fallback)' : ''} · EOD ${radarData.dataAsOf}]\n\n${json.analysis}`;
      radarAiCache.set(cacheKey, full);
      aiOut.textContent = full;
    } catch (err) {
      aiOut.textContent = `Analisa AI Radar belum tersedia: ${err.message}`;
    } finally {
      aiBtn.disabled = false;
      aiBtn.textContent = 'Buat Resume & Key Takeaways AI';
    }
  });

  for (const elFilter of [filterUniverse, filterTag, filterHealth]) {
    elFilter?.addEventListener('change', renderRows);
  }
  filterQuery?.addEventListener('input', renderRows);

  async function boot() {
    try {
      const [radarResp, decResp] = await Promise.all([
        fetch('data/radar.json', { cache: 'no-cache' }),
        fetch('data/decisions.json', { cache: 'no-cache' }).catch(() => null),
      ]);
      if (!radarResp.ok) throw new Error(`HTTP ${radarResp.status}`);
      radarData = await radarResp.json();
      if (decResp && decResp.ok && countPlan) {
        const decJson = await decResp.json();
        const aCnt = (decJson.decisions || []).filter((d) => d.rating === 'A').length;
        const bCnt = (decJson.decisions || []).filter((d) => d.rating === 'B').length;
        countPlan.textContent = aCnt > 0 ? `${aCnt} A` : `${bCnt} B`;
      }
      renderStaticSections(radarData);
      renderRows();
      statusEl.hidden = true;
      const preAk = radarData?.brokerScans?.AK;
      if (Array.isArray(preAk) && preAk.length && brokerOut) {
        brokerOut.innerHTML = `<strong>Arsip Scan Broker AK (${esc(radarData.sources?.tickDate)}):</strong> `
          + preAk.slice(0, 5).map((r) => `<a class="ticker-link" href="decision.html?ticker=${encodeURIComponent(r.symbol)}">${esc(r.symbol)}</a> (${fmtIDR(r.net_rp)})`).join(' · ');
      }
    } catch (err) {
      statusEl.className = 'desk-state attention error';
      statusEl.textContent = `Gagal memuat Radar Smart Money: ${err.message}`;
    }
  }

  boot();
}

if (typeof document !== 'undefined') {
  initRadarPage();
}
