import { brokerLegendHtml, brokerTagHtml, callMcpTool, esc, fmtIDR, fmtPct, fmtPrice, getBrokerMeta, num, renderAiMarkdown } from './lib.js';

const SENSING_META = {
  STRONG_EARLY_ACC: { label: 'Akumulasi Kuat', tone: 'good' },
  WATCH_SMART_MONEY: { label: 'Pantau Smart Money', tone: 'wait' },
  NEUTRAL: { label: 'Netral', tone: 'unavail' },
  DISTRIBUTION_ALERT: { label: 'Waspada Distribusi', tone: 'bad' },
  INSUFFICIENT_DATA: { label: 'Data Belum Cukup', tone: 'unavail' },
};

const radarAiCache = new Map();
const collator = new Intl.Collator('id', { numeric: true, sensitivity: 'base' });
export const WATCHLIST_STORAGE_KEY = 'bd-radar-core-watchlist-v1';

/** Parse free-form ticker string or array into unique normalized 4-letter IDX codes. */
export function parseWatchlistTickers(input) {
  const tokens = Array.isArray(input)
    ? input
    : String(input || '').split(/[\s,;]+/);
  const out = [];
  const seen = new Set();
  for (const raw of tokens) {
    const clean = String(raw || '').trim().toUpperCase().replace(/\.JK$/i, '');
    if (!/^[A-Z]{4}$/.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function loadCustomWatchlist(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  try {
    const raw = storage.getItem(WATCHLIST_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const clean = parseWatchlistTickers(parsed);
    return clean.length ? clean : null;
  } catch {
    return null;
  }
}

export function saveCustomWatchlist(tickers, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return null;
  if (tickers == null) {
    if (typeof storage.removeItem === 'function') storage.removeItem(WATCHLIST_STORAGE_KEY);
    return null;
  }
  const clean = parseWatchlistTickers(tickers);
  if (!clean.length) {
    if (typeof storage.removeItem === 'function') storage.removeItem(WATCHLIST_STORAGE_KEY);
    return null;
  }
  if (typeof storage.setItem === 'function') {
    storage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(clean));
  }
  return clean;
}

function signCls(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v === 0) return 'num-mut';
  return v > 0 ? 'num-up' : 'num-dn';
}

export function filterCandidates(candidates, filters) {
  const q = String(filters.query || '').trim().toUpperCase();
  const hasCustomCore = filters.coreSet instanceof Set;
  return candidates.filter((c) => {
    if (filters.universe === 'lq45' && !c.inLq45) return false;
    if (filters.universe === 'core15') {
      if (hasCustomCore ? !filters.coreSet.has(c.ticker) : !c.inCore15) return false;
    }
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
  const btnEditWatchlist = $('btn-edit-watchlist');
  const wlExtraNote = $('watchlist-extra-note');
  const wlDialog = $('watchlist-dialog');
  const wlCloseBtn = $('wl-close-btn');
  const wlAddForm = $('wl-add-form');
  const wlAddInput = $('wl-add-input');
  const wlSuggestions = $('wl-ticker-suggestions');
  const wlFeedback = $('wl-feedback');
  const wlQuickPicks = $('wl-quick-picks');
  const wlCountLbl = $('wl-count-lbl');
  const wlChipList = $('wl-chip-list');
  const wlResetBtn = $('wl-reset-btn');
  const wlCopyBtn = $('wl-copy-btn');
  const wlCancelBtn = $('wl-cancel-btn');
  const wlSaveBtn = $('wl-save-btn');

  if (!table || !tbody || !statusEl) return;
  wireSortableTable(table, sortStatus);

  let radarData = null;
  let defaultCoreTickers = [];
  let customWatchlist = loadCustomWatchlist();
  let draftWatchlist = [];
  const intelByTicker = new Map();

  function getActiveCoreList() {
    return customWatchlist || defaultCoreTickers;
  }

  function updateUniverseOptionLabel() {
    const coreOpt = filterUniverse?.querySelector('option[value="core15"]');
    if (!coreOpt) return;
    const list = getActiveCoreList();
    coreOpt.textContent = customWatchlist
      ? `Watchlist Inti (${list.length} · Kustom)`
      : `Watchlist Inti (${list.length || 15})`;
  }

  function renderExtraWatchlistNote(activeCoreList) {
    if (!wlExtraNote || !radarData) return;
    if (filterUniverse?.value !== 'core15') {
      wlExtraNote.hidden = true;
      return;
    }
    const candidateSet = new Set((radarData.candidates || []).map((c) => c.ticker));
    const missing = activeCoreList.filter((t) => !candidateSet.has(t));
    if (!missing.length) {
      wlExtraNote.hidden = true;
      return;
    }
    wlExtraNote.hidden = false;
    wlExtraNote.innerHTML = `<strong>Catatan Watchlist Inti Kustom:</strong> ${missing.length} emiten (${missing.map((t) => `<span class="wl-code">${esc(t)}</span>`).join(', ')}) belum ada di snapshot Radar lokal (67 emiten). `
      + `<button type="button" class="chip-btn" id="wl-fetch-missing-btn">Cek Order Book &amp; Fundamental Live (/api/mcp)</button>`
      + `<div id="wl-missing-live-out" class="num-mut" style="margin-top:6px"></div>`;
    const fetchMissingBtn = $('wl-fetch-missing-btn');
    const missingOut = $('wl-missing-live-out');
    fetchMissingBtn?.addEventListener('click', async () => {
      fetchMissingBtn.disabled = true;
      missingOut.textContent = `Mengambil ringkasan live untuk ${missing.slice(0, 5).join(', ')}…`;
      try {
        const results = await Promise.all(
          missing.slice(0, 5).map(async (sym) => {
            const [obR, fnR] = await Promise.all([
              fetch('/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool: 'get_orderbook', arguments: { symbol: sym } }) }).then((r) => r.json()).catch(() => null),
              fetch('/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool: 'get_fundamentals', arguments: { symbol: sym } }) }).then((r) => r.json()).catch(() => null),
            ]);
            const ob = obR?.ok ? obR.data?.data : null;
            const fn = fnR?.ok ? fnR.data?.data : null;
            return `<strong>${esc(sym)}</strong>: ${ob?.ada ? `Last ${fmtPrice(ob.last)} (${fmtPct(ob.change_pct, 2)}) · OBI5 ${ob.obi5 != null ? num(ob.obi5, 2) : '—'}` : 'Orderbook belum tersedia'}${fn?.per_ttm != null ? ` · PER ${num(fn.per_ttm, 1)}x · ROE ${fn.roe != null ? `${num(fn.roe, 1)}%` : '—'}` : ''}`;
          }),
        );
        missingOut.innerHTML = results.join('<br>');
      } catch (err) {
        missingOut.textContent = `Gagal memuat data live: ${err.message}`;
      } finally {
        fetchMissingBtn.disabled = false;
      }
    });
  }

  function renderWatchlistModal() {
    if (!wlChipList || !wlCountLbl) return;
    const byTicker = new Map((radarData?.candidates || []).map((c) => [c.ticker, c]));
    wlCountLbl.textContent = `Daftar aktif (${draftWatchlist.length} emiten)`;
    wlChipList.innerHTML = draftWatchlist.length
      ? draftWatchlist.map((sym) => {
          const c = byTicker.get(sym);
          const tag = c ? (c.inLq45 ? 'LQ45' : c.isRadarDynamic ? 'Dinamis' : 'Non-LQ45') : 'Luar Snapshot';
          const cls = c ? 'is-tracked' : 'is-external';
          return `<li class="wl-chip ${cls}">
            <span class="wl-chip-code">${esc(sym)}</span>
            <span class="wl-chip-tag">${esc(tag)}</span>
            <button type="button" class="wl-chip-rm" data-rm="${esc(sym)}" aria-label="Hapus ${esc(sym)} dari Watchlist Inti">×</button>
          </li>`;
        }).join('')
      : '<li class="num-mut">Belum ada emiten dipilih. Tambah minimal 1 kode saham di atas.</li>';

    if (wlQuickPicks) {
      const draftSet = new Set(draftWatchlist);
      const picks = (radarData?.candidates || []).filter((c) => !draftSet.has(c.ticker)).slice(0, 8);
      wlQuickPicks.innerHTML = picks.length
        ? picks.map((c) => `<button type="button" class="chip-btn" data-add="${esc(c.ticker)}">+ ${esc(c.ticker)}</button>`).join('')
        : '<span class="num-mut">Semua kandidat teratas sudah masuk Watchlist Inti.</span>';
    }
  }

  function openWatchlistModal() {
    if (!wlDialog) return;
    draftWatchlist = [...getActiveCoreList()];
    if (wlFeedback) wlFeedback.textContent = '';
    if (wlAddInput) wlAddInput.value = '';
    if (wlSuggestions && radarData) {
      wlSuggestions.innerHTML = (radarData.candidates || [])
        .map((c) => `<option value="${esc(c.ticker)}">${esc(c.ticker)}${c.inLq45 ? ' · LQ45' : ' · Dinamis'}</option>`)
        .join('');
    }
    renderWatchlistModal();
    if (typeof wlDialog.showModal === 'function') wlDialog.showModal();
  }

  function renderRows() {
    if (!radarData) return;
    const activeCoreList = getActiveCoreList();
    const activeCoreSet = new Set(activeCoreList);
    updateUniverseOptionLabel();
    renderExtraWatchlistNote(activeCoreList);

    const filtered = filterCandidates(radarData.candidates || [], {
      universe: filterUniverse.value,
      coreSet: customWatchlist ? activeCoreSet : null,
      tag: filterTag.value,
      health: filterHealth.value,
      query: filterQuery.value,
    });

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="10">
        <div class="empty-recovery">
          <div>Tidak ada emiten Radar yang cocok dengan filter aktif saat ini.</div>
          <button type="button" class="btn-reset-filter" id="radar-reset-filters">Reset Semua Filter</button>
        </div>
      </td></tr>`;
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
      const conf = intelByTicker.get(c.ticker)?.confluence2x;
      const confPill = conf?.valid
        ? `<span class="conf-2x-pill ${conf.tier === 'WATCH' ? 'is-watch' : ''}" title="${esc(conf.label || 'Konfluensi 2x')}">2X</span>`
        : '';

      return `<tr>
        <td data-value="${esc(c.ticker)}">
          <div class="ticker-cell">
            <a class="ticker-link" href="decision.html?ticker=${encodeURIComponent(c.ticker)}">${esc(c.ticker)}</a>
            <div class="mini-tags">
              ${confPill}
              ${activeCoreSet.has(c.ticker) ? '<span class="mini-pill core">Inti</span>' : ''}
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
          ${topB ? `${brokerTagHtml(topB.brokerCode, { name: topB.brokerName, origin: topB.brokerOrigin })} <span class="num-up">${fmtIDR(topB.netValue)}</span>` : '<span class="num-mut">—</span>'}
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
      ? `<div style="margin-bottom:8px">${brokerLegendHtml()}</div><div class="radar-list">${dom.slice(0, 8).map((b) => {
          const bm = getBrokerMeta(b.brokerCode, null, b.brokerType);
          const buys = (b.netBuyTickers || []).slice(0, 3).map((x) => `${x.ticker} (${fmtIDR(x.netValue)})`).join(', ');
          return `<div class="radar-list-item">
            <div>${brokerTagHtml(bm.code, { origin: b.brokerType })} <span class="num-mut">${esc(bm.name)} (${esc(bm.categoryLabel)})</span><div class="num-mut">${buys || 'Dominan sisi jual'}</div></div>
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
      const json = await callMcpTool('scan_broker_flow_tick', {
        ...(tickDate ? { date: tickDate } : {}),
        broker,
        sort: 'net_buy',
        limit: 8,
      });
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
      const json = await callMcpTool('scan_orderbook', {
        ...(amDate ? { date: amDate } : {}),
        slot: 'AM',
        sort: 'obi5',
        dir: 'desc',
        min_value: 2000000000,
        limit: 8,
      });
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
    const bm = getBrokerMeta(ch.dataset.broker);
    ch.classList.add(bm.colorClass);
    ch.title = bm.tooltip;
    ch.innerHTML = `<i class="brk-dot" aria-hidden="true"></i>${esc(bm.code)}`;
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
      renderAiMarkdown(aiOut, radarAiCache.get(cacheKey));
      return;
    }
    aiBtn.disabled = true;
    aiBtn.textContent = 'Menyusun Key Takeaways…';
    renderAiMarkdown(aiOut, 'Memanggil Analisa AI Radar (dengan auto-fallback model Free Tier)…');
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
      renderAiMarkdown(aiOut, full);
    } catch (err) {
      renderAiMarkdown(aiOut, `Analisa AI Radar belum tersedia: ${err.message}`);
    } finally {
      aiBtn.disabled = false;
      aiBtn.textContent = 'Buat Resume & Key Takeaways AI';
    }
  });

  for (const elFilter of [filterUniverse, filterTag, filterHealth]) {
    elFilter?.addEventListener('change', renderRows);
  }
  filterQuery?.addEventListener('input', renderRows);

  tbody?.addEventListener('click', (e) => {
    if (!e.target.closest?.('#radar-reset-filters')) return;
    if (filterUniverse) filterUniverse.value = 'all';
    if (filterTag) filterTag.value = 'all';
    if (filterHealth) filterHealth.value = 'all';
    if (filterQuery) filterQuery.value = '';
    renderRows();
  });

  const aiPresets = document.getElementById('radar-ai-presets');
  aiPresets?.addEventListener('click', (e) => {
    const chip = e.target.closest?.('button[data-ai-question]');
    if (!chip || !aiQ || !aiForm) return;
    for (const btn of aiPresets.querySelectorAll('.preset-chip-btn')) {
      btn.setAttribute('aria-pressed', String(btn === chip));
    }
    aiQ.value = chip.dataset.aiQuestion || '';
    aiForm.requestSubmit();
  });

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
      wlFeedback.textContent = added.length
        ? `${added.join(', ')} ditambahkan ke draft.`
        : `${parsed.join(', ')} sudah ada di Watchlist Inti.`;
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
    if (wlFeedback) wlFeedback.textContent = `Dikembalikan ke default bawaan (${draftWatchlist.length} emiten). Klik Simpan & Terapkan untuk menyimpan.`;
    renderWatchlistModal();
  });

  wlCopyBtn?.addEventListener('click', async () => {
    const jsonText = JSON.stringify(draftWatchlist);
    try {
      await navigator.clipboard.writeText(jsonText);
      if (wlFeedback) wlFeedback.textContent = `JSON core15 (${draftWatchlist.length} emiten) disalin ke clipboard.`;
    } catch {
      if (wlFeedback) wlFeedback.textContent = `Salin manual JSON ini: ${jsonText}`;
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
    if (filterUniverse) filterUniverse.value = 'core15';
    wlDialog?.close();
    renderRows();
  });

  async function boot() {
    try {
      const [radarResp, intelResp] = await Promise.all([
        fetch('data/radar.json', { cache: 'no-cache' }),
        fetch('data/bandar_intel.json', { cache: 'no-cache' }).catch(() => null),
      ]);
      if (!radarResp.ok) throw new Error(`HTTP ${radarResp.status}`);
      radarData = await radarResp.json();
      if (intelResp && intelResp.ok) {
        const intelJson = await intelResp.json().catch(() => null);
        for (const it of intelJson?.items || []) {
          if (it?.ticker) intelByTicker.set(it.ticker, it);
        }
      }
      defaultCoreTickers = (radarData.candidates || []).filter((c) => c.inCore15).map((c) => c.ticker).sort();
      updateUniverseOptionLabel();
      if (countPlan) {
        const cands = radarData.candidates || [];
        const aCnt = cands.filter((c) => c.rating === 'A').length;
        const bCnt = cands.filter((c) => c.rating === 'B').length;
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
