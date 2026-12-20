const DEFAULT_MAX_BUCKETS = 500;
const DEFAULT_MAX_BYTES = 256 * 1024;

export function getClientIp(request) {
  const fwd = request.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim() || 'unknown';
  return request.headers.get('x-real-ip') || 'local';
}

export function checkSlidingRateLimit({
  buckets,
  request,
  limit,
  windowMs,
  errorMessage,
  now = Date.now(),
  maxBuckets = DEFAULT_MAX_BUCKETS,
}) {
  if (!limit || limit <= 0) return null;
  if (buckets.size > maxBuckets) {
    for (const [k, stamps] of buckets) {
      if (!stamps.some((ts) => now - ts < windowMs)) buckets.delete(k);
    }
    while (buckets.size >= maxBuckets) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }
  const ip = getClientIp(request);
  const recent = (buckets.get(ip) || []).filter((ts) => now - ts < windowMs);
  if (recent.length >= limit) {
    buckets.set(ip, recent);
    return Response.json(
      { ok: false, error: errorMessage },
      { status: 429, headers: { 'Retry-After': String(Math.ceil(windowMs / 1000)) } },
    );
  }
  recent.push(now);
  buckets.set(ip, recent);
  return null;
}

export async function readBoundedJson(request, { maxBytes = DEFAULT_MAX_BYTES } = {}) {
  const contentLen = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    return { error: Response.json({ error: 'Ukuran body JSON melebihi batas.' }, { status: 413 }) };
  }
  let raw;
  try {
    raw = await request.text();
  } catch {
    return { error: Response.json({ error: 'Body JSON tidak valid.' }, { status: 400 }) };
  }
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    return { error: Response.json({ error: 'Ukuran body JSON melebihi batas.' }, { status: 413 }) };
  }
  try {
    return { data: JSON.parse(raw) };
  } catch {
    return { error: Response.json({ error: 'Body JSON tidak valid.' }, { status: 400 }) };
  }
}
