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
  assert.match(src, /getBrokerMeta/);
  assert.match(src, /daily-brief/);
});

test('getBrokerMeta categorizes Lokal (ungu), BUMN (hijau), and Asing (merah) with full IDX names for every broker in snapshot', () => {
  assert.equal(typeof lib.getBrokerMeta, 'function');
  assert.equal(typeof lib.brokerTagHtml, 'function');

  const cc = lib.getBrokerMeta('CC', 'Mandiri Sek.', 'unknown');
  assert.equal(cc.category, 'bumn');
  assert.equal(cc.categoryLabel, 'BUMN');
  assert.equal(cc.colorClass, 'is-bumn');
  assert.match(cc.name, /Mandiri Sekuritas/i);
  assert.match(cc.tooltip, /CC · PT Mandiri Sekuritas \(BUMN\)/);

  const pd = lib.getBrokerMeta('PD', null, 'domestic');
  assert.equal(pd.category, 'local');
  assert.equal(pd.colorClass, 'is-local');
  assert.match(pd.name, /Indo Premier/i);

  const bk = lib.getBrokerMeta('BK', null, 'foreign');
  assert.equal(bk.category, 'foreign');
  assert.equal(bk.colorClass, 'is-foreign');
  assert.match(bk.name, /J\.P\. Morgan/i);

  const akDom = lib.getBrokerMeta('AK', null, 'domestic');
  assert.equal(akDom.category, 'foreign');
  assert.equal(akDom.flowOrigin, 'domestic');
  assert.match(akDom.tooltip, /Asing · arus Domestik/);

  const dec = JSON.parse(fs.readFileSync(path.resolve('data/decisions.json'), 'utf8'));
  const codes = new Set();
  for (const d of dec.decisions) {
    for (const c of d.campaigns || []) codes.add(c.brokerCode);
  }
  assert.ok(codes.size > 20);
  for (const code of codes) {
    const meta = lib.getBrokerMeta(code);
    assert.ok(meta.name && meta.name !== code, `Expected full IDX name for broker ${code}, got ${meta.name}`);
    assert.ok(['local', 'bumn', 'foreign'].includes(meta.category));
  }
});

test('parseAiBlocks and parseInlineMarkdown convert raw ###, ***, **, *, and backticks into structured readable tokens safely', () => {
  assert.equal(typeof lib.parseAiBlocks, 'function');
  assert.equal(typeof lib.parseInlineMarkdown, 'function');
  assert.equal(typeof lib.renderAiMarkdown, 'function');

  const sample = [
    '[Model: gemini-3.5-flash-lite · Snapshot: 2026-12-11]',
    '',
    '*(Peringatan: jumlah sesi 97 mencukupi.)*',
    '',
    '### 1. Intisari Keputusan (Key Takeaway)',
    '* **Status & Arah:** Rating **B** (`WATCHLIST_ACTIVE`), kondisi *underwater* dan ***prioritas*** utama.',
    '- Poin kedua <script>alert(1)</script>',
  ].join('\n');

  const blocks = lib.parseAiBlocks(sample);
  assert.equal(blocks[0].type, 'meta');
  assert.match(blocks[0].text, /gemini-3\.5-flash-lite/);
  assert.ok(blocks.some((b) => b.type === 'heading' && /1\. Intisari Keputusan/.test(b.text)));
  const listBlock = blocks.find((b) => b.type === 'list');
  assert.ok(listBlock && listBlock.items.length === 2);

  const inline = lib.parseInlineMarkdown(listBlock.items[0]);
  assert.ok(inline.some((t) => t.kind === 'strong' && t.text === 'Status & Arah:'));
  assert.ok(inline.some((t) => t.kind === 'code' && t.text === 'WATCHLIST_ACTIVE'));
  assert.ok(inline.some((t) => t.kind === 'em' && t.text === 'underwater'));
  assert.ok(inline.some((t) => t.kind === 'strong_em' && t.text === 'prioritas'));
  assert.ok(!inline.map((t) => t.text).join('').includes('**'));

  const htmlTagText = lib.parseInlineMarkdown(listBlock.items[1]).map((t) => t.text).join('');
  assert.match(htmlTagText, /<script>alert\(1\)<\/script>/);

  const messy = 'Kondisi: berada **2.51% di bawah estimasi *net cost* akumulator** dan **harga *2090* belum** selesai**';
  const messyTokens = lib.parseInlineMarkdown(messy);
  const renderedText = messyTokens.map((t) => t.text).join('');
  assert.doesNotMatch(renderedText, /\*/);
  assert.ok(messyTokens.some((t) => t.kind === 'strong_em' && t.text === 'net cost'));
});

test('regression guards: removed divergeBars, flowBars CSS classes, decision.js live MCP & safe markdown', () => {
  assert.equal('divergeBars' in lib, false, 'unused divergeBars helper must be removed');
  const bars = lib.flowBars({ '2026-12-01': 1e9, '2026-12-02': -5e8 }, ['2026-12-01', '2026-12-02']);
  assert.match(bars, /class="bar buy"/);
  assert.match(bars, /class="bar bar-sell"/);

  const decSrc = fs.readFileSync(path.resolve('assets/js/decision.js'), 'utf8');
  assert.match(decSrc, /callMcpTool\('get_daily_prices'/);
  assert.doesNotMatch(decSrc, /'2026-12-04'/);
  assert.doesNotMatch(decSrc, /d\?\.flow === 'moderate'/);
  assert.match(decSrc, /d\?\.flow === 'strong' \|\| d\?\.flow === 'acc'/);

  const appSrc = fs.readFileSync(path.resolve('assets/js/app.js'), 'utf8');
  assert.doesNotMatch(appSrc, /Math\.min\(\.\.\.ihVals,\s*0\)/);
  assert.doesNotMatch(appSrc, /function restoreTheme\(/);
  const idxHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');
  assert.match(idxHtml, /desk-theme\.js/);
});

test('DESIGN.md guard: user-facing HTML/JS avoids developer jargon and UNLOCKED labels', () => {
  const forbidden = [
    /UNLOCKED/,
    /🔓/,
    /GEMINI_API_KEY/,
    /\.env\.local/,
    /Cache HIT/,
    /Sisa kuota/,
    /python scripts\//,
    /npm run build:data/,
  ];
  const targets = [
    'index.html',
    'decision.html',
    'intel-bandar.html',
    'radar.html',
    'assets/js/app.js',
    'assets/js/decision.js',
    'assets/js/intel-bandar.js',
    'assets/js/lib.js',
    'assets/js/desk-theme.js',
  ];
  for (const rel of targets) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    for (const pat of forbidden) {
      assert.doesNotMatch(src, pat, `${rel} must not expose developer string ${pat}`);
    }
  }
  const htmlOnly = ['index.html', 'decision.html', 'intel-bandar.html', 'radar.html'];
  for (const rel of htmlOnly) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    for (const pat of [/\/api\/mcp/, /\/api\/analyze/, /\/api\/eod\//]) {
      assert.doesNotMatch(src, pat, `${rel} must not expose internal endpoint ${pat}`);
    }
  }
});

test('computeScreenerDiff and termTipHtml handle snapshot diffs honestly without fake changes', async () => {
  const { computeScreenerDiff, saveScreenerSnapshot, termTipHtml } = await import('../assets/js/lib.js');
  const mem = new Map();
  const store = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };
  const day1 = [
    { ticker: 'BMRI', decisionRating: 'C', status: 'no_campaign', confluence2x: { valid: false }, positionContext: { underwater: false } },
    { ticker: 'ASII', decisionRating: 'C', status: 'ok', confluence2x: { valid: true }, positionContext: { underwater: false } },
  ];
  assert.equal(computeScreenerDiff(day1, '2026-12-17', store).hasBaseline, false);
  assert.equal(saveScreenerSnapshot(day1, '2026-12-17', store), true);
  // Same date must NEVER report fake changes
  assert.equal(saveScreenerSnapshot(day1, '2026-12-17', store), false);
  assert.equal(computeScreenerDiff(day1, '2026-12-17', store).changes.size, 0);
  // Next EOD date detects real status transitions
  const day2 = [
    { ticker: 'BMRI', decisionRating: 'B', status: 'ok', confluence2x: { valid: true }, positionContext: { underwater: true } },
    { ticker: 'ASII', decisionRating: 'C', status: 'ok', confluence2x: { valid: true }, positionContext: { underwater: false } },
  ];
  const diff = computeScreenerDiff(day2, '2026-12-18', store);
  assert.equal(diff.hasBaseline, true);
  assert.equal(diff.prevDate, '2026-12-17');
  assert.equal(diff.changes.has('ASII'), false);
  const bmriTags = diff.changes.get('BMRI').map((t) => t.label);
  assert.ok(bmriTags.includes('Naik C→B'));
  assert.ok(bmriTags.includes('2X Baru'));
  assert.ok(bmriTags.includes('Baru Underwater'));
  assert.ok(bmriTags.includes('Lolos 21D'));
  assert.match(termTipHtml('OBI5'), /Order Book Imbalance/);
});
