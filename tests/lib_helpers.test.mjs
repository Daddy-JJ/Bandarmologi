import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import * as lib from '../assets/js/lib.js';

test('lib.js exposes shared formatters & callMcpTool and omits dead sparkline export', () => {
  assert.equal('sparkline' in lib, false, 'unused sparkline helper must be removed');
  assert.equal(typeof lib.fmtIDR, 'function');
  assert.equal(typeof lib.fmtPrice, 'function');
  assert.equal(typeof lib.fmtPct, 'function');
  assert.equal(typeof lib.callMcpTool, 'function');

  assert.equal(lib.fmtIDR(null), '—');
  assert.equal(lib.fmtPrice(5650), 'Rp 5.650');
  assert.equal(lib.fmtPct(2.5), '+2,5%');
});

test('decision.js never fabricates today date with new Date() as dataAsOf fallback', () => {
  const src = fs.readFileSync(path.resolve('assets/js/decision.js'), 'utf8');
  assert.doesNotMatch(src, /new Date\(\)\.toISOString\(\)/);
  assert.match(src, /Boolean\(live\?\.fundamentals\)/);
});

test('app.js avoids hardcoded 24-session copy when rendering dynamic period length', () => {
  const src = fs.readFileSync(path.resolve('assets/js/app.js'), 'utf8');
  assert.doesNotMatch(src, /Net 24 sesi|Net asing 24 sesi|Net lokal 24 sesi|Net 24h|24\/24/);
});
