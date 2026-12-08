const DEFAULT_MCP_URL = 'https://api.mesinsaham.id/mcp';
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

export const ALLOWED_TOOLS = new Set([
  'get_benchmark',
  'get_data_coverage',
  'list_symbols',
  'get_daily_prices',
  'get_ihsg',
  'list_sectors',
  'get_sector_index',
  'get_sector_members',
  'scan_sector_trend',
  'get_fundamentals',
  'get_fundamental_history',
  'get_cash_flow',
  'rank_cash',
  'compare_cash_liabilities',
  'rank_altman_z',
  'rank_cashflow_growth',
  'get_cashflow_history',
  'get_dividend_history',
  'get_broker_daily',
  'get_broker_trades',
  'get_intraday_flow',
  'list_brokers',
  'get_orderbook',
  'scan_orderbook',
  'get_broker_flow_tick',
  'scan_broker_flow_tick',
  'get_order_flow_intraday',
  'get_large_trades',
  'get_tick_coverage',
]);

const MCP_CACHE = new Map();

export function resetMcpCache() {
  MCP_CACHE.clear();
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function normalizeToolArgs(tool, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? { ...rawArgs } : {};
  if (tool === 'scan_broker_flow_tick' && (args.group === 'all' || args.group === '' || args.group == null)) {
    delete args.group;
  }
  return args;
}

function getCachedValue(key, now = Date.now()) {
  const hit = MCP_CACHE.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= now) {
    MCP_CACHE.delete(key);
    return null;
  }
  return hit.value;
}

function setCachedValue(key, value, ttlMs = CACHE_TTL_MS, now = Date.now()) {
  if (MCP_CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = MCP_CACHE.keys().next().value;
    if (oldestKey !== undefined) MCP_CACHE.delete(oldestKey);
  }
  MCP_CACHE.set(key, { value, expiresAt: now + ttlMs });
}

export function parseMcpResponseBody(rawText, contentType = '') {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;
  if (contentType.includes('text/event-stream') || trimmed.startsWith('event:') || trimmed.startsWith('data:')) {
    const payloads = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const chunk = line.slice(5).trim();
      if (!chunk || chunk === '[DONE]') continue;
      try {
        payloads.push(JSON.parse(chunk));
      } catch {
        // ignore non-JSON keepalive comments
      }
    }
    return payloads.at(-1) ?? null;
  }
  return JSON.parse(trimmed);
}

export async function callMcpJsonRpc({
  url = DEFAULT_MCP_URL,
  apiKey,
  method,
  params = {},
  id = 1,
  sessionId = null,
  fetchImpl = fetch,
}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${apiKey}`,
  };
  if (sessionId) headers['mcp-session-id'] = sessionId;

  const requestInit = {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params,
    }),
  };

  let resp;
  try {
    resp = await fetchImpl(url, { ...requestInit, signal: AbortSignal.timeout(15000) });
  } catch (firstErr) {
    if (firstErr?.name === 'AbortError') throw firstErr;
    resp = await fetchImpl(url, { ...requestInit, signal: AbortSignal.timeout(15000) });
  }

  const text = await resp.text();
  const parsed = parseMcpResponseBody(text, resp.headers.get('content-type') || '');
  if (!resp.ok) {
    const msg = parsed?.error?.message || `MCP HTTP ${resp.status}`;
    const err = new Error(msg);
    err.status = resp.status;
    throw err;
  }
  if (parsed?.error) {
    const err = new Error(parsed.error.message || 'MCP RPC error');
    err.status = 502;
    throw err;
  }
  return {
    sessionId: resp.headers.get('mcp-session-id') || sessionId,
    result: parsed?.result ?? parsed,
  };
}

export async function invokeMcp({
  url = process.env.MCP_SERVER_URL || DEFAULT_MCP_URL,
  apiKey = process.env.MCP_API_KEY,
  method,
  params = {},
  fetchImpl = fetch,
}) {
  if (!apiKey) {
    const err = new Error('MCP_API_KEY belum dikonfigurasi di server.');
    err.status = 503;
    throw err;
  }

  const init = await callMcpJsonRpc({
    url,
    apiKey,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'bandarmology-dashboard', version: '1.1.0' },
    },
    id: 1,
    fetchImpl,
  });

  if (init.sessionId) {
    await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${apiKey}`,
        'mcp-session-id': init.sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    }).catch(() => {});
  }

  const res = await callMcpJsonRpc({
    url,
    apiKey,
    method,
    params,
    id: 2,
    sessionId: init.sessionId,
    fetchImpl,
  });
  return res.result;
}

function extractToolText(result) {
  const first = Array.isArray(result?.content) ? result.content.find((c) => c?.type === 'text') : null;
  if (result?.isError) {
    const err = new Error(first?.text || 'Tool MCP mengembalikan error.');
    err.status = 400;
    throw err;
  }
  if (!first?.text) return result;
  try {
    return JSON.parse(first.text);
  } catch {
    return { text: first.text };
  }
}

export async function handleMcpGet(request, { fetchImpl = fetch, ttlMs = CACHE_TTL_MS } = {}) {
  const url = new URL(request.url);
  const action = url.searchParams.get('action') || 'status';
  const refresh = url.searchParams.get('refresh') === '1';
  const mcpUrl = process.env.MCP_SERVER_URL || DEFAULT_MCP_URL;
  if (!process.env.MCP_API_KEY) {
    return Response.json(
      { ok: false, configured: false, mcpUrl, error: 'MCP_API_KEY belum dikonfigurasi di server.' },
      { status: 503 },
    );
  }

  const tool = action === 'tick_coverage' ? 'get_tick_coverage' : action === 'tools' ? 'tools/list' : 'get_data_coverage';
  const cacheKey = `GET:${mcpUrl}:${tool}`;
  if (!refresh) {
    const cached = getCachedValue(cacheKey);
    if (cached) {
      return Response.json({ ...cached, cached: true }, { headers: { 'X-Cache': 'HIT' } });
    }
  }

  try {
    let payload;
    if (action === 'tools') {
      const result = await invokeMcp({ url: mcpUrl, method: 'tools/list', params: {}, fetchImpl });
      payload = { ok: true, configured: true, mcpUrl, tools: result?.tools || [], cached: false };
    } else {
      const result = await invokeMcp({
        url: mcpUrl,
        method: 'tools/call',
        params: { name: tool, arguments: {} },
        fetchImpl,
      });
      payload = { ok: true, configured: true, mcpUrl, tool, data: extractToolText(result), cached: false };
    }
    setCachedValue(cacheKey, payload, ttlMs);
    return Response.json(payload, { headers: { 'X-Cache': 'MISS' } });
  } catch (err) {
    const status = Number(err?.status) || 502;
    console.error('MCP GET failed:', { action, status, message: err?.message });
    return Response.json({ ok: false, configured: true, error: err?.message || 'Gagal menghubungi MCP.' }, { status });
  }
}

export async function handleMcpPost(request, { fetchImpl = fetch, ttlMs = CACHE_TTL_MS } = {}) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Body JSON tidak valid.' }, { status: 400 });
  }

  const action = body?.action || 'call';
  const refresh = Boolean(body?.refresh);
  const mcpUrl = process.env.MCP_SERVER_URL || DEFAULT_MCP_URL;
  if (!process.env.MCP_API_KEY) {
    return Response.json(
      { ok: false, configured: false, mcpUrl, error: 'MCP_API_KEY belum dikonfigurasi di server.' },
      { status: 503 },
    );
  }

  try {
    if (action === 'tools') {
      const cacheKey = `POST:${mcpUrl}:tools/list`;
      if (!refresh) {
        const cached = getCachedValue(cacheKey);
        if (cached) return Response.json({ ...cached, cached: true }, { headers: { 'X-Cache': 'HIT' } });
      }
      const result = await invokeMcp({ url: mcpUrl, method: 'tools/list', params: {}, fetchImpl });
      const payload = { ok: true, mcpUrl, tools: result?.tools || [], cached: false };
      setCachedValue(cacheKey, payload, ttlMs);
      return Response.json(payload, { headers: { 'X-Cache': 'MISS' } });
    }

    const tool = body?.tool || 'get_data_coverage';
    if (typeof tool !== 'string' || !ALLOWED_TOOLS.has(tool)) {
      return Response.json({ error: `Tool MCP tidak diizinkan atau tidak valid: ${tool}` }, { status: 400 });
    }
    const args = normalizeToolArgs(tool, body?.arguments);
    const cacheKey = `POST:${mcpUrl}:${tool}:${stableStringify(args)}`;
    if (!refresh) {
      const cached = getCachedValue(cacheKey);
      if (cached) return Response.json({ ...cached, cached: true }, { headers: { 'X-Cache': 'HIT' } });
    }

    const result = await invokeMcp({
      url: mcpUrl,
      method: 'tools/call',
      params: { name: tool, arguments: args },
      fetchImpl,
    });
    const payload = { ok: true, mcpUrl, tool, data: extractToolText(result), cached: false };
    setCachedValue(cacheKey, payload, ttlMs);
    return Response.json(payload, { headers: { 'X-Cache': 'MISS' } });
  } catch (err) {
    const status = Number(err?.status) || 502;
    console.error('MCP POST failed:', { action, tool: body?.tool, status, message: err?.message });
    return Response.json({ ok: false, error: err?.message || 'Gagal memanggil tool MCP.' }, { status });
  }
}

export async function GET(request) {
  return handleMcpGet(request);
}

export async function POST(request) {
  return handleMcpPost(request);
}
