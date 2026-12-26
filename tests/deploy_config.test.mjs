import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const ignore = readFileSync('.vercelignore', 'utf8');

test('vercel.json pins sin1 region, function budgets, and SWR cache headers', () => {
  assert.deepEqual(vercel.regions, ['sin1']);
  assert.equal(vercel.functions['api/analyze.js'].maxDuration, 30);
  assert.match(vercel.functions['api/analyze.js'].excludeFiles, /data/);
  assert.equal(vercel.functions['api/mcp.js'].maxDuration, 20);

  const dataHeader = vercel.headers.find((h) => h.source.includes('decisions') && h.source.includes('radar'));
  assert.ok(dataHeader, 'data/*.json cache header rule must exist');
  assert.match(dataHeader.source, /market_pulse/);
  assert.match(dataHeader.source, /broker_pnl/);
  const dataCache = dataHeader.headers.find((h) => h.key === 'Cache-Control')?.value || '';
  assert.match(dataCache, /s-maxage=300/);
  assert.match(dataCache, /stale-while-revalidate=3600/);

  const assetHeader = vercel.headers.find((h) => h.source.includes('/assets/'));
  const assetCache = assetHeader?.headers.find((h) => h.key === 'Cache-Control')?.value || '';
  assert.match(assetCache, /stale-while-revalidate/);
});

test('package.json pins exact Node major version for Vercel and provides cross-platform verify script', () => {
  assert.equal(pkg.engines?.node, '26.x');
  assert.ok(pkg.scripts?.verify);
  assert.match(pkg.scripts.verify, /scripts\/py_run\.mjs/);
  assert.ok(pkg.dependencies?.['@vercel/functions']);
});

test('.vercelignore excludes dev/raw directories and CI config exists', () => {
  for (const pat of ['data/raw/', 'tests/', 'scripts/', 'docs/', '.env.*', '.github/', 'data/adimology*', 'adimology.html', 'cache/', 'export/']) {
    assert.ok(ignore.includes(pat), `.vercelignore missing ${pat}`);
  }
  assert.ok(existsSync('.github/workflows/ci-deploy.yml'), 'GitHub Actions workflow must exist');
  const wf = readFileSync('.github/workflows/ci-deploy.yml', 'utf8');
  assert.match(wf, /vercel deploy --prebuilt/);
  assert.match(wf, /vercel promote/);
});

test('daily-update workflow has automatic schedule disabled (project paused)', () => {
  assert.ok(existsSync('.github/workflows/daily-update.yml'), 'daily-update workflow must exist');
  const dailyWf = readFileSync('.github/workflows/daily-update.yml', 'utf8');
  assert.doesNotMatch(dailyWf, /^\s*schedule:/m);
  assert.doesNotMatch(dailyWf, /^\s*-\s*cron:/m);
  assert.match(dailyWf, /^\s*workflow_dispatch:/m);
  assert.match(dailyWf, /daily_update\.py/);
  assert.match(dailyWf, /git add[^\n]*data\/raw\/ihsg\.json/);
  // GitHub Actions rejects workflows that reference `secrets.*` inside `if:` expressions
  for (const line of dailyWf.split(/\r?\n/)) {
    if (/^\s*if:/.test(line)) {
      assert.doesNotMatch(line, /\bsecrets\./, `Workflow if: condition must not reference secrets: ${line}`);
    }
  }
});
