import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { sortDesc, sortWeeksDesc } from '../assets/js/lib.js';

const dashPath = path.resolve('data/dashboard.json');
const dashData = JSON.parse(fs.readFileSync(dashPath, 'utf8'));
const decPath = path.resolve('data/decisions.json');
const decData = JSON.parse(fs.readFileSync(decPath, 'utf8'));

test('sortDesc orders ISO session dates newest-to-oldest without mutating ascending chart input', () => {
  const original = [...dashData.dates];
  const ordered = sortDesc(dashData.dates);

  assert.equal(ordered.length, original.length);
  assert.ok(ordered[0] > ordered[ordered.length - 1], 'first row date must be newer than last row date');
  for (let i = 1; i < ordered.length; i += 1) {
    assert.ok(ordered[i - 1] >= ordered[i], `date row ${i - 1} (${ordered[i - 1]}) must be >= row ${i} (${ordered[i]})`);
  }
  assert.deepEqual(dashData.dates, original, 'source dates array must remain ascending for charts');
});

test('sortDesc orders decision audit calendar dates newest-to-oldest while keeping series dates intact', () => {
  const asii = decData.decisions.find((d) => d.ticker === 'ASII');
  assert.ok(asii && asii.calendar?.dates?.length > 1, 'ASII decision fixture has multi-day calendar');
  const ascCopy = [...asii.calendar.dates].sort();
  const descDates = sortDesc(ascCopy);

  assert.equal(descDates[0], ascCopy[ascCopy.length - 1]);
  assert.equal(descDates[descDates.length - 1], ascCopy[0]);
  assert.ok(descDates[0] > descDates[1]);
});

test('sortDesc orders intraday OFI, large trades, and dividend rows descending with null-safe fallback', () => {
  const ofi = [
    { mulai: '09:00', ofi_rp: 10 },
    { mulai: '15:45', ofi_rp: 30 },
    { mulai: '11:30', ofi_rp: 20 },
    { mulai: null, ofi_rp: 0 },
  ];
  const ofiDesc = sortDesc(ofi, (r) => r?.mulai);
  assert.deepEqual(ofiDesc.map((r) => r.mulai), ['15:45', '11:30', '09:00', null]);
  assert.equal(ofi[0].mulai, '09:00', 'input rows must not be mutated');

  const divs = [
    { ex_date: '2025-04-22', dividend: 100 },
    { ex_date: '2026-10-15', dividend: 150 },
    { ex_date: '2026-04-20', dividend: 120 },
  ];
  assert.deepEqual(sortDesc(divs, (r) => r?.ex_date).map((r) => r.ex_date), ['2026-10-15', '2026-04-20', '2025-04-22']);
});

test('sortWeeksDesc orders calendar weeks from newest session week down to oldest', () => {
  const ascKeys = Object.keys(dashData.weeks);
  const descKeys = sortWeeksDesc(dashData.weeks);

  assert.equal(descKeys.length, ascKeys.length);
  const firstLatest = Math.max(...dashData.weeks[descKeys[0]].map((d) => Date.parse(d)));
  const lastLatest = Math.max(...dashData.weeks[descKeys[descKeys.length - 1]].map((d) => Date.parse(d)));
  assert.ok(firstLatest >= lastLatest);
  assert.deepEqual(Object.keys(dashData.weeks), ascKeys);

  // Handles year wrap-around by inspecting actual session dates instead of naive string sort
  const crossYear = {
    W52: ['2025-12-29', '2025-12-30'],
    W1: ['2026-01-02'],
  };
  assert.deepEqual(sortWeeksDesc(crossYear), ['W1', 'W52']);
});
