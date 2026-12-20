import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveStaticPath } from '../scripts/dev_server.mjs';

test('resolveStaticPath maps clean routes and blocks sensitive files, hidden paths, and traversal', () => {
  assert.match(resolveStaticPath('/') || '', /index\.html$/);
  assert.match(resolveStaticPath('/decision') || '', /decision\.html$/);
  assert.match(resolveStaticPath('/radar') || '', /radar\.html$/);
  assert.match(resolveStaticPath('/assets/js/lib.js') || '', /assets[\\/]js[\\/]lib\.js$/);

  assert.equal(resolveStaticPath('/.env.local'), null);
  assert.equal(resolveStaticPath('/.git/HEAD'), null);
  assert.equal(resolveStaticPath('/data/raw/mcp_store.json'), null);
  assert.equal(resolveStaticPath('/api/mcp.js'), null);
  assert.equal(resolveStaticPath('/package.json'), null);
  assert.equal(resolveStaticPath('/vercel.json'), null);
  assert.equal(resolveStaticPath('/../package.json'), null);
  assert.equal(resolveStaticPath('/%2e%2e/package.json'), null);
  assert.equal(resolveStaticPath('/adimology.html'), null);
  assert.equal(resolveStaticPath('/data/adimology.json'), null);
  assert.equal(resolveStaticPath('/cache/test.json'), null);
  assert.equal(resolveStaticPath('/export/out.csv'), null);
});
