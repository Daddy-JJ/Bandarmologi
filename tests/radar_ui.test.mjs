import assert from 'node:assert/strict';
import test from 'node:test';

import { filterCandidates } from '../assets/js/radar.js';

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
});
