import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  filterCandidates,
  loadCustomWatchlist,
  parseWatchlistTickers,
  saveCustomWatchlist,
} from '../assets/js/radar.js';

const FIXTURES = [
  {
    ticker: 'ASII',
    inLq45: true,
    inCore15: true,
    isRadarDynamic: false,
    sensingTag: 'STRONG_EARLY_ACC',
    bootstrapStatus: { isBootstrapping: false, observedFlowSessions: 21 },
    fundamentals: { altmanZona: 'aman' },
    topBrokersToday: { topBuyers: [{ brokerCode: 'AK' }], topSellers: [] },
  },
  {
    ticker: 'BBCA',
    inLq45: true,
    inCore15: true,
    isRadarDynamic: false,
    sensingTag: 'WATCH_SMART_MONEY',
    bootstrapStatus: { isBootstrapping: false, observedFlowSessions: 21 },
    fundamentals: { altmanZona: null },
    topBrokersToday: { topBuyers: [{ brokerCode: 'KZ' }], topSellers: [] },
  },
  {
    ticker: 'DKFT',
    inLq45: false,
    inCore15: false,
    isRadarDynamic: true,
    sensingTag: 'STRONG_EARLY_ACC',
    bootstrapStatus: { isBootstrapping: true, observedFlowSessions: 0 },
    fundamentals: { altmanZona: 'abu-abu' },
    topBrokersToday: { topBuyers: [], topSellers: [{ brokerCode: 'YP' }] },
  },
];

test('filterCandidates filters by universe, tag, bootstrap, health, and broker/ticker query', () => {
  assert.equal(filterCandidates(FIXTURES, { universe: 'lq45', tag: 'all', health: 'all', query: '' }).length, 2);
  assert.equal(filterCandidates(FIXTURES, { universe: 'dynamic', tag: 'all', health: 'all', query: '' })[0].ticker, 'DKFT');
  assert.equal(filterCandidates(FIXTURES, { universe: 'all', tag: 'bootstrap', health: 'all', query: '' })[0].ticker, 'DKFT');
  assert.equal(filterCandidates(FIXTURES, { universe: 'all', tag: 'all', health: 'bank', query: '' })[0].ticker, 'BBCA');
  assert.equal(filterCandidates(FIXTURES, { universe: 'all', tag: 'all', health: 'aman', query: '' })[0].ticker, 'ASII');
  assert.equal(filterCandidates(FIXTURES, { universe: 'all', tag: 'all', health: 'all', query: 'ak' })[0].ticker, 'ASII');
  assert.equal(filterCandidates(FIXTURES, { universe: 'core15', tag: 'all', health: 'all', query: '' }).length, 2);
  assert.deepEqual(
    filterCandidates(FIXTURES, {
      universe: 'core15',
      coreSet: new Set(['DKFT', 'ASII']),
      tag: 'all',
      health: 'all',
      query: '',
    }).map((c) => c.ticker),
    ['ASII', 'DKFT'],
  );
});

test('parseWatchlistTickers normalizes whitespace, commas, .JK suffix, deduplicates, and rejects invalid tokens', () => {
  assert.deepEqual(
    parseWatchlistTickers('adro, antm.jk; asii\nADRO  x 1234 too_long BRIS'),
    ['ADRO', 'ANTM', 'ASII', 'BRIS'],
  );
  assert.deepEqual(parseWatchlistTickers(''), []);
});

test('loadCustomWatchlist and saveCustomWatchlist handle persistence and corrupted storage safely', () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
    removeItem: (k) => mem.delete(k),
  };

  assert.equal(loadCustomWatchlist(storage), null);
  saveCustomWatchlist(['bbca', 'adro.jk', 'BBCA'], storage);
  assert.deepEqual(loadCustomWatchlist(storage), ['BBCA', 'ADRO']);

  mem.set('bd-radar-core-watchlist-v1', '{broken json');
  assert.equal(loadCustomWatchlist(storage), null);

  saveCustomWatchlist(null, storage);
  assert.equal(loadCustomWatchlist(storage), null);
});

test('unified screener page includes consolidated radar tools, empty-state recovery, glossary, and AI preset question chips', () => {
  const radarRedirectHtml = fs.readFileSync(path.resolve('radar.html'), 'utf8');
  assert.match(radarRedirectHtml, /intel-bandar\.html\?lensa=smart_money/);

  const html = fs.readFileSync(path.resolve('intel-bandar.html'), 'utf8');
  assert.match(html, /class="glossary"/);
  assert.match(html, /id="intel-ai-presets"/);
  assert.match(html, /data-ai-question="/);

  const js = fs.readFileSync(path.resolve('assets/js/intel-bandar.js'), 'utf8');
  assert.match(js, /intel-reset-filters/);
  assert.match(js, /brokerTagHtml|getBrokerMeta/);
  assert.match(js, /renderAiMarkdown/);
  assert.match(js, /confluence2x/);
});
