import { getCache } from '@vercel/functions';

const DEFAULT_MCP_URL = 'https://api.mesinsaham.id/mcp';
const CACHE_TTL_SECONDS = 900;
const CACHE_TTL_MS = CACHE_TTL_SECONDS * 1000;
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
const WARM_INIT_URLS = new Map();
const MCP_RATE_BUCKETS = new Map();
const RATE_WINDOW_MS = 60_000;
const DEFAULT_RATE_LIMIT = 30;

export function resetMcpCache() {
  MCP_CACHE.clear();
  WARM_INIT_URLS.clear();
  MCP_RATE_BUCKETS.clear();
}

function getClientIp(request) {
  const fwd = request.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim() || 'unknown';
  return request.headers.get('x-real-ip') || 'local';
}

function checkRateLimit(request, limit = DEFAULT_RATE_LIMIT, now = Date.now()) {
  if (!limit || limit <= 0) return null;
  const ip = getClientIp(request);
  const recent = (MCP_RATE_BUCKETS.get(ip) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (recent.length >= limit) {
    MCP_RATE_BUCKETS.set(ip, recent);
    return Response.json(
      { ok: false, error: 'Terlalu banyak permintaan ke proxy MCP. Coba lagi sebentar.' },
      { status: 429, headers: { 'Retry-After': '60' } },
    );
  }
  recent.push(now);
  MCP_RATE_BUCKETS.set(ip, recent);
  return null;
}

function isAuthorizedRefresh(request, wantRefresh) {
  if (!wantRefresh) return false;
  const token = process.env.MCP_REFRESH_TOKEN;
  if (!token) return false;
  return request.headers.get('x-mcp-refresh-token') === token;
}

function getPlatformRuntimeCache(runtimeCache) {
  if (runtimeCache !== undefined) return runtimeCache;
  if (!process.env.VERCEL) return null;
  try {
    return getCache({ namespace: 'mcp' });
  } catch {
    return null;
  }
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

async function readCachedPayload(key, runtimeCache) {
  const local = getCachedValue(key);
  if (local) return { payload: local, source: 'HIT' };
  const rt = getPlatformRuntimeCache(runtimeCache);
  if (rt) {
    try {
      const remote = await rt.get(key);
      if (remote && typeof remote === 'object') {
        setCachedValue(key, remote);
        return { payload: remote, source: 'HIT-RUNTIME' };
      }
    } catch {
      // ignore ephemeral cache failures
    }
  }
  return null;
}

async function writeCachedPayload(key, payload, ttlMs, toolTag, runtimeCache) {
  setCachedValue(key, payload, ttlMs);
  const rt = getPlatformRuntimeCache(runtimeCache);
  if (rt) {
    try {
      await rt.set(key, payload, {
        ttl: Math.max(60, Math.round(ttlMs / 1000)),
        tags: ['mcp', toolTag],
        name: `mcp-${toolTag}`,
      });
    } catch {
      // ignore runtime cache write errors
    }
  }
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
  warmInit = false,
}) {
  if (!apiKey) {
    const err = new Error('MCP_API_KEY belum dikonfigurasi di server.');
    err.status = 503;
    throw err;
  }

  if (warmInit && WARM_INIT_URLS.has(url)) {
    const warmSession = WARM_INIT_URLS.get(url);
    try {
      const fast = await callMcpJsonRpc({
        url,
        apiKey,
        method,
        params,
        id: 2,
        sessionId: warmSession,
        fetchImpl,
      });
      return fast.result;
    } catch (err) {
      const status = Number(err?.status) || 0;
      const isSessionExpired = status === 401 || status === 404 || /session/i.test(String(err?.message || ''));
      if (!isSessionExpired) throw err;
      WARM_INIT_URLS.delete(url);
    }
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

  if (warmInit) {
    WARM_INIT_URLS.set(url, init.sessionId || null);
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

export async function handleMcpGet(
  request,
  { fetchImpl = fetch, ttlMs = CACHE_TTL_MS, runtimeCache, rateLimitMax = DEFAULT_RATE_LIMIT } = {},
) {
  const blocked = checkRateLimit(request, rateLimitMax);
  if (blocked) return blocked;

  const url = new URL(request.url);
  const action = url.searchParams.get('action') || 'status';
  const refresh = isAuthorizedRefresh(request, url.searchParams.get('refresh') === '1');
  const mcpUrl = process.env.MCP_SERVER_URL || DEFAULT_MCP_URL;
  if (!process.env.MCP_API_KEY) {
    return Response.json(
      { ok: false, configured: false, mcpUrl, error: 'MCP_API_KEY belum dikonfigurasi di server.' },
      { status: 503 },
    );
  }

  const tool = action === 'tick_coverage' ? 'get_tick_coverage' : action === 'tools' ? 'tools/list' : 'get_data_coverage';
  const cacheKey = `GET:${mcpUrl}:${tool}`;
  const cdnHeader = refresh ? 'no-store' : 'public, s-maxage=300, stale-while-revalidate=600';

  if (!refresh) {
    const hit = await readCachedPayload(cacheKey, runtimeCache);
    if (hit) {
      return Response.json(
        { ...hit.payload, cached: true },
        { headers: { 'X-Cache': hit.source, 'Cache-Control': cdnHeader } },
      );
    }
  }

  try {
    let payload;
    if (action === 'tools') {
      const result = await invokeMcp({ url: mcpUrl, method: 'tools/list', params: {}, fetchImpl, warmInit: true });
      payload = { ok: true, configured: true, mcpUrl, tools: result?.tools || [], cached: false };
    } else {
      const result = await invokeMcp({
        url: mcpUrl,
        method: 'tools/call',
        params: { name: tool, arguments: {} },
        fetchImpl,
        warmInit: true,
      });
      payload = { ok: true, configured: true, mcpUrl, tool, data: extractToolText(result), cached: false };
    }
    await writeCachedPayload(cacheKey, payload, ttlMs, tool, runtimeCache);
    return Response.json(payload, { headers: { 'X-Cache': 'MISS', 'Cache-Control': cdnHeader } });
  } catch (err) {
    const status = Number(err?.status) || 502;
    console.error('MCP GET failed:', { action, status, message: err?.message });
    return Response.json({ ok: false, configured: true, error: err?.message || 'Gagal menghubungi MCP.' }, { status });
  }
}

export async function handleMcpPost(
  request,
  { fetchImpl = fetch, ttlMs = CACHE_TTL_MS, runtimeCache, rateLimitMax = DEFAULT_RATE_LIMIT } = {},
) {
  const blocked = checkRateLimit(request, rateLimitMax);
  if (blocked) return blocked;

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Body JSON tidak valid.' }, { status: 400 });
  }

  const action = body?.action || 'call';
  const refresh = isAuthorizedRefresh(request, Boolean(body?.refresh));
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
        const hit = await readCachedPayload(cacheKey, runtimeCache);
        if (hit) return Response.json({ ...hit.payload, cached: true }, { headers: { 'X-Cache': hit.source } });
      }
      const result = await invokeMcp({ url: mcpUrl, method: 'tools/list', params: {}, fetchImpl, warmInit: true });
      const payload = { ok: true, mcpUrl, tools: result?.tools || [], cached: false };
      await writeCachedPayload(cacheKey, payload, ttlMs, 'tools-list', runtimeCache);
      return Response.json(payload, { headers: { 'X-Cache': 'MISS' } });
    }

    const tool = body?.tool || 'get_data_coverage';
    if (typeof tool !== 'string' || !ALLOWED_TOOLS.has(tool)) {
      return Response.json({ error: `Tool MCP tidak diizinkan atau tidak valid: ${tool}` }, { status: 400 });
    }
    const args = normalizeToolArgs(tool, body?.arguments);
    const cacheKey = `POST:${mcpUrl}:${tool}:${stableStringify(args)}`;
    if (!refresh) {
      const hit = await readCachedPayload(cacheKey, runtimeCache);
      if (hit) return Response.json({ ...hit.payload, cached: true }, { headers: { 'X-Cache': hit.source } });
    }

    const result = await invokeMcp({
      url: mcpUrl,
      method: 'tools/call',
      params: { name: tool, arguments: args },
      fetchImpl,
      warmInit: true,
    });
    const payload = { ok: true, mcpUrl, tool, data: extractToolText(result), cached: false };
    await writeCachedPayload(cacheKey, payload, ttlMs, tool, runtimeCache);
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
