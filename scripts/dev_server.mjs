import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, posix, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { POST as analyzePost } from '../api/analyze.js';
import { GET as mcpGet, POST as mcpPost } from '../api/mcp.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 8181);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const BLOCKED_PREFIXES = ['/data/raw', '/tests', '/scripts', '/docs', '/design-system', '/node_modules', '/api', '/cache', '/export'];
const BLOCKED_FILES = new Set(['/package.json', '/package-lock.json', '/vercel.json', '/AGENTS.md', '/README.md', '/adimology.html']);

function loadEnvFile(filename) {
  const path = resolve(ROOT, filename);
  if (!existsSync(path)) return;
  const lines = readFileSync(path, 'utf-8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadEnvFile('.env.local');
loadEnvFile('.env');

async function toWebRequest(req, url) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string') headers.set(k, v);
    else if (Array.isArray(v)) headers.set(k, v.join(', '));
  }
  return new Request(url.toString(), {
    method: req.method,
    headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
  });
}

async function sendWebResponse(res, webResp) {
  const outHeaders = {};
  webResp.headers.forEach((v, k) => {
    outHeaders[k] = v;
  });
  res.writeHead(webResp.status, outHeaders);
  const buf = Buffer.from(await webResp.arrayBuffer());
  res.end(buf);
}

export function resolveStaticPath(pathname) {
  if (typeof pathname !== 'string' || pathname.includes('\0')) return null;
  let clean;
  try {
    clean = decodeURIComponent(pathname.split('?')[0].split('#')[0]).replaceAll('\\', '/');
  } catch {
    return null;
  }
  if (clean === '/') clean = '/index.html';
  else if (clean === '/decision') clean = '/decision.html';
  else if (clean === '/radar') clean = '/radar.html';
  else if (clean === '/intel-bandar') clean = '/intel-bandar.html';

  const normalized = posix.normalize(clean.startsWith('/') ? clean : `/${clean}`);
  if (normalized === '/..' || normalized.startsWith('/../')) return null;
  if (normalized.split('/').some((seg) => seg.startsWith('.') && seg.length > 0)) return null;
  if (BLOCKED_FILES.has(normalized)) return null;
  if (normalized.startsWith('/data/adimology') || normalized.startsWith('/adimology')) return null;
  if (BLOCKED_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))) return null;

  const fullPath = resolve(ROOT, normalized.slice(1));
  if (!fullPath.startsWith(ROOT + sep)) return null;
  if (!existsSync(fullPath) || statSync(fullPath).isDirectory()) return null;
  return fullPath;
}

export function createDevServer() {
  return createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  if (url.pathname === '/api/analyze') {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }
    const webReq = await toWebRequest(req, url);
    const webResp = await analyzePost(webReq);
    await sendWebResponse(res, webResp);
    return;
  }

  if (url.pathname === '/api/mcp') {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }
    const webReq = await toWebRequest(req, url);
    const webResp = req.method === 'GET' ? await mcpGet(webReq) : await mcpPost(webReq);
    await sendWebResponse(res, webResp);
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const filePath = resolveStaticPath(url.pathname);
  if (!filePath) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = extname(filePath);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(readFileSync(filePath));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createDevServer();
  server.listen(PORT, HOST, () => {
    console.log(`Bandarmology local dev server listening on http://${HOST}:${PORT}`);
    console.log(`Gemini API key configured: ${Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY)}`);
  });
}
