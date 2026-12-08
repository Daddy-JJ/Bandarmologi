import assert from 'node:assert/strict';
import test from 'node:test';

import { GET, invokeMcp, parseMcpResponseBody, POST, resetMcpCache, handleMcpGet, handleMcpPost, ALLOWED_TOOLS } from '../api/mcp.js';

test('parseMcpResponseBody handles JSON and SSE Streamable HTTP payloads', () => {
  const json = parseMcpResponseBody('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}', 'application/json');
  assert.equal(json.result.ok, true);

  const sse = parseMcpResponseBody(
    'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"get_data_coverage"}]}}\n\n',
    'text/event-stream',
  );
  assert.equal(sse.result.tools[0].name, 'get_data_coverage');
});

test('invokeMcp sends Authorization Bearer header and handles stateless or session MCP', async () => {
  const seen = [];
  const fakeFetch = async (url, init) => {
    const reqBody = JSON.parse(init.body);
    seen.push({ url, headers: init.headers, body: reqBody });
    if (reqBody.method === 'initialize') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'mesinsaham-data' } } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-123' },
      });
    }
    if (reqBody.method === 'notifications/initialized') {
      return new Response('', { status: 202 });
    }
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: '{"data":{"ok":true}}' }] } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const out = await invokeMcp({
    url: 'https://api.mesinsaham.id/mcp',
    apiKey: 'secret-test-key',
    method: 'tools/call',
    params: { name: 'get_data_coverage', arguments: {} },
    fetchImpl: fakeFetch,
  });

  assert.equal(seen[0].headers.Authorization, 'Bearer secret-test-key');
  assert.equal(seen[2].headers['mcp-session-id'], 'sess-123');
  assert.equal(out.content[0].text, '{"data":{"ok":true}}');
});

test('GET and POST return 503 when MCP_API_KEY is not configured', async () => {
  const prev = process.env.MCP_API_KEY;
  delete process.env.MCP_API_KEY;
  try {
    const rGet = await GET(new Request('http://127.0.0.1:8181/api/mcp'));
    assert.equal(rGet.status, 503);
    const body = await rGet.json();
    assert.equal(body.mcpUrl, 'https://api.mesinsaham.id/mcp');

    const rPost = await POST(
      new Request('http://127.0.0.1:8181/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: 'get_data_coverage' }),
      }),
    );
    assert.equal(rPost.status, 503);
  } finally {
    if (prev !== undefined) process.env.MCP_API_KEY = prev;
  }
});

test('ALLOWED_TOOLS matches mesinsaham-data tools and blocks unknown tools like get_service_status', async () => {
  assert.ok(ALLOWED_TOOLS.has('get_data_coverage'));
  assert.ok(ALLOWED_TOOLS.has('scan_orderbook'));
  assert.ok(ALLOWED_TOOLS.has('scan_broker_flow_tick'));
  assert.ok(ALLOWED_TOOLS.has('get_order_flow_intraday'));
  assert.ok(ALLOWED_TOOLS.has('get_large_trades'));
  assert.ok(ALLOWED_TOOLS.has('rank_altman_z'));
  assert.equal(ALLOWED_TOOLS.has('get_service_status'), false);

  const prev = process.env.MCP_API_KEY;
  process.env.MCP_API_KEY = 'dummy-for-allowlist-check';
  try {
    const r1 = await POST(
      new Request('http://127.0.0.1:8181/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: 'get_service_status' }),
      }),
    );
    assert.equal(r1.status, 400);
  } finally {
    if (prev === undefined) delete process.env.MCP_API_KEY;
    else process.env.MCP_API_KEY = prev;
  }
});

test('handleMcpGet defaults to get_data_coverage and handleMcpPost caches identical requests', async () => {
  resetMcpCache();
  let callCount = 0;
  const fakeFetch = async (_url, init) => {
    const reqBody = JSON.parse(init.body);
    if (reqBody.method === 'initialize') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'mesinsaham-data' } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    callCount += 1;
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({
              data: { tool: reqBody.params.name, symbol: reqBody.params.arguments?.symbol || null },
              meta: { sisa_hari_ini: 95 },
            }),
          }],
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const prev = process.env.MCP_API_KEY;
  process.env.MCP_API_KEY = 'dummy-key';
  try {
    const statusRes = await handleMcpGet(new Request('http://127.0.0.1:8181/api/mcp'), { fetchImpl: fakeFetch });
    assert.equal(statusRes.status, 200);
    assert.match(statusRes.headers.get('Cache-Control') || '', /s-maxage=300/);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.data.data.tool, 'get_data_coverage');
    assert.equal(callCount, 1);

    const req1 = new Request('http://127.0.0.1:8181/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'get_orderbook', arguments: { symbol: 'ASII', slot: 'EOD' } }),
    });
    const res1 = await handleMcpPost(req1, { fetchImpl: fakeFetch });
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get('X-Cache'), 'MISS');
    assert.equal(callCount, 2);

    const req2 = new Request('http://127.0.0.1:8181/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'get_orderbook', arguments: { slot: 'EOD', symbol: 'ASII' } }),
    });
    const res2 = await handleMcpPost(req2, { fetchImpl: fakeFetch });
    assert.equal(res2.status, 200);
    assert.equal(res2.headers.get('X-Cache'), 'HIT');
    const json2 = await res2.json();
    assert.equal(json2.cached, true);
    assert.equal(callCount, 2);

    // Cross-instance Runtime Cache fallback hit when local Map is empty
    resetMcpCache();
    const sharedStore = new Map([
      [
        'POST:https://api.mesinsaham.id/mcp:get_fundamentals:{"symbol":"ASII"}',
        { ok: true, tool: 'get_fundamentals', data: { data: { altman_z: 3.41 } } },
      ],
    ]);
    const fakeRuntimeCache = {
      async get(k) { return sharedStore.get(k) ?? null; },
      async set(k, v) { sharedStore.set(k, v); },
    };
    const resRt = await handleMcpPost(
      new Request('http://127.0.0.1:8181/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: 'get_fundamentals', arguments: { symbol: 'ASII' } }),
      }),
      { fetchImpl: fakeFetch, runtimeCache: fakeRuntimeCache },
    );
    assert.equal(resRt.status, 200);
    assert.equal(resRt.headers.get('X-Cache'), 'HIT-RUNTIME');
    assert.equal(callCount, 2);
  } finally {
    if (prev === undefined) delete process.env.MCP_API_KEY;
    else process.env.MCP_API_KEY = prev;
  }
});
