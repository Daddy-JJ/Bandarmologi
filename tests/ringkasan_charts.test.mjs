import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  buildBreadthChartData,
  buildIhsgChartData,
  renderBreadthChart,
  renderIhsgChart,
} from '../assets/js/lib.js';

const dashPath = path.resolve('data/dashboard.json');
const dashData = JSON.parse(fs.readFileSync(dashPath, 'utf8'));

test('buildIhsgChartData extracts peak, min, baseline, ticks, and aligned foreign net flow without fake zeros', () => {
  const model = buildIhsgChartData(dashData.dates, dashData.ihsg, dashData.breadth);
  assert.equal(model.points.length, dashData.dates.length);
  assert.ok(model.ticks.length >= 3 && model.ticks.length <= 6);
  assert.ok(model.yMin <= model.minVal && model.yMax >= model.maxVal, 'Y bounds enclose actual min and max close');
  assert.equal(model.firstVal, dashData.ihsg[dashData.dates[0]].close);
  assert.equal(model.lastVal, dashData.ihsg[dashData.dates[dashData.dates.length - 1]].close);
  assert.equal(model.points[0].foreignNet, dashData.breadth[0].foreignNet);

  // Missing IHSG or missing flow row remains null rather than being zero-filled
  const gapped = buildIhsgChartData(
    ['2026-12-01', '2026-12-02', '2026-12-03'],
    { '2026-12-01': { close: 5000, chg: 0.5, val: 6000 }, '2026-12-03': { close: 5100, chg: 2.0, val: 7000 } },
    [{ date: '2026-12-01', ups: 5, total: 10, foreignNet: 120 }],
  );
  assert.equal(gapped.points[1].close, null);
  assert.equal(gapped.points[1].foreignNet, null);
  assert.equal(gapped.points[2].foreignNet, null);
});

test('buildBreadthChartData keeps fixed 0-100% scale, classifies >=50% regime, and computes MA5', () => {
  const model = buildBreadthChartData(dashData.dates, dashData.breadth);
  assert.equal(model.yMin, 0);
  assert.equal(model.yMax, 100, 'Breadth percentage scale must stay anchored 0..100%');
  assert.equal(model.points.length, dashData.dates.length);

  const maxPct = Math.max(...model.points.map((p) => p.pct));
  assert.ok(maxPct < 100, 'Sample data peak breadth (<100%) must not be stretched to 100%');

  const p0 = model.points[0];
  assert.equal(p0.pct, (dashData.breadth[0].ups / dashData.breadth[0].total) * 100);
  assert.equal(p0.strong, p0.pct >= 50);

  const p4 = model.points[4];
  const expectedMa5 = model.points.slice(0, 5).reduce((s, x) => s + x.pct, 0) / 5;
  assert.ok(Math.abs(p4.ma5 - expectedMa5) < 1e-6);

  // Zero/missing total stays null instead of fake 0%
  const missingBreadth = buildBreadthChartData(
    ['2026-12-01', '2026-12-02'],
    [{ date: '2026-12-01', ups: 3, total: 0, foreignNet: 0 }],
  );
  assert.equal(missingBreadth.points[0].pct, null);
  assert.equal(missingBreadth.points[1].pct, null);
});

test('renderIhsgChart and renderBreadthChart produce accessible non-stretched SVGs with interactive session columns and legends', () => {
  const ihHtml = renderIhsgChart(dashData.dates, dashData.ihsg, dashData.breadth);
  assert.match(ihHtml, /<svg[^>]+role="img"/);
  assert.doesNotMatch(ihHtml, /preserveAspectRatio="none"/, 'Charts must preserve aspect ratio instead of stretching text/strokes');
  assert.match(ihHtml, /<title>/);
  assert.match(ihHtml, /data-chart-group="ringkasan"/);
  assert.match(ihHtml, /data-idx="0"/);
  assert.match(ihHtml, /Asing \+\/.*?M|Net Asing/i);
  assert.match(ihHtml, /data-readout="ihsg"/);

  const brHtml = renderBreadthChart(dashData.dates, dashData.breadth);
  assert.match(brHtml, /<svg[^>]+role="img"/);
  assert.doesNotMatch(brHtml, /preserveAspectRatio="none"/);
  assert.match(brHtml, />50%</);
  assert.match(brHtml, />100%</);
  assert.match(brHtml, /MA5/i);
  assert.match(brHtml, /data-readout="breadth"/);
});
