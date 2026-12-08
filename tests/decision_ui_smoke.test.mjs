import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  buildCalendarSeries,
  buildLadderPoints,
  groupRequiredConfirmations,
  groupTickersByRating,
  mergeFlowNodes,
} from '../assets/js/decision.js';

const snapshotPath = path.resolve('data/decisions.json');
const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));

test('groupTickersByRating partitions snapshot into A/B/C/D quadrants sorted by score descending', () => {
  const buckets = groupTickersByRating(snapshot.decisions);
  assert.deepEqual(buckets.map((b) => b.rating), ['A', 'B', 'C', 'D']);
  const totalCount = buckets.reduce((acc, b) => acc + b.items.length, 0);
  assert.equal(totalCount, snapshot.decisions.length);
  for (const b of buckets) {
    for (let i = 1; i < b.items.length; i += 1) {
      const prev = b.items[i - 1].score?.total ?? -1;
      const curr = b.items[i].score?.total ?? -1;
      assert.ok(prev >= curr, `Quadrant ${b.rating} must be sorted by score descending`);
    }
  }
});

test('mergeFlowNodes aligns pipeline status with tree questions and picks first blocker', () => {
  const bumi = snapshot.decisions.find((d) => d.ticker === 'BUMI');
  assert.ok(bumi, 'BUMI fixture exists in snapshot');
  const merged = mergeFlowNodes(bumi.pipeline, bumi.tree);
  assert.equal(merged.nodes.length, 4);
  assert.equal(merged.defaultIdx, 0);
  assert.equal(merged.nodes[0].nodeId, 'FLOW');
  assert.equal(merged.nodes[0].status, 'FAIL');
  assert.match(merged.nodes[0].question, /beli berulang/i);
  assert.ok(merged.nodes[0].blockedReason);
});

test('groupRequiredConfirmations preserves every confirmation item without dropping unknown lines', () => {
  const bumi = snapshot.decisions.find((d) => d.ticker === 'BUMI');
  const extras = [...(bumi.requiredConfirmation || []), 'Syarat kustom backend'];
  const groups = groupRequiredConfirmations(extras);
  const flatCount = groups.reduce((acc, g) => acc + g.items.length, 0);
  assert.equal(flatCount, extras.length);
  assert.ok(groups.some((g) => g.key === 'flow'));
  assert.ok(groups.some((g) => g.key === 'trigger'));
  assert.ok(groups.some((g) => g.key === 'risk'));
  assert.ok(groups.some((g) => g.key === 'other' && g.items.includes('Syarat kustom backend')));
});

test('buildLadderPoints orders SL < entryLow <= entryHigh < TP1 < TP2 safely within SVG viewport', () => {
  const pts = buildLadderPoints({
    entryZone: { low: 1000, high: 1015 },
    stopLoss: { price: 985 },
    tp1: { price: 1140 },
    tp2: { price: 1240 },
  });
  assert.ok(pts);
  assert.ok(pts.xSL >= 40 && pts.xSL < pts.xEL && pts.xEL <= pts.xEH && pts.xEH < pts.xTP1 && pts.xTP1 < pts.xTP2 && pts.xTP2 <= 680);
  assert.equal(buildLadderPoints(null), null);
});

test('buildCalendarSeries distinguishes missing sessions from flat zero and supports multi-broker aggregation', () => {
  const isat = snapshot.decisions.find((d) => d.ticker === 'ISAT');
  const isatSeries = buildCalendarSeries(isat.calendar, isat.calendar.brokers[0], 'rp');
  assert.equal(isatSeries.points.length, 21);
  assert.equal(isatSeries.points.filter((p) => p.missing).length, 1, 'ISAT missing day must stay missing=true');

  const bbca = snapshot.decisions.find((d) => d.ticker === 'BBCA');
  const bbcaAll = buildCalendarSeries(bbca.calendar, 'ALL', 'lot');
  assert.equal(bbcaAll.brokers.length, 2);
  assert.equal(bbcaAll.points.length, 21);
  assert.ok(bbcaAll.points.every((p) => !p.missing && typeof p.value === 'number' && typeof p.cumulative === 'number'));

  const flatCal = {
    dates: ['2026-12-01', '2026-12-02'],
    brokers: ['AB'],
    rows: [{ date: '2026-12-01', brokerCode: 'AB', buyValue: 5000, sellValue: 5000, netValue: 0, netVolume: 0 }],
  };
  const flatSeries = buildCalendarSeries(flatCal, 'AB', 'rp');
  assert.equal(flatSeries.points[0].missing, false);
  assert.equal(flatSeries.points[0].value, 0);
  assert.equal(flatSeries.points[1].missing, true);
  assert.equal(flatSeries.points[1].value, null);
});
