const HORIZON = 'https://api.mainnet.minepi.com';
const MAX_BODY_BYTES = 16 * 1024;
const PATHS = [
  /^\/root$/,
  /^\/accounts\/G[A-Z2-7]{55}$/,
  /^\/claimable_balances$/,
  /^\/accounts\/G[A-Z2-7]{55}\/transactions$/,
  /^\/transactions$/
];

function setCors(req, res) {
  const origin = req.headers.origin;
  const allowedOrigins = (process.env.FRONTEND_ORIGINS || '').split(',').map(value => value.trim());
  let isVercelOrigin = false;
  try {
    const parsed = new URL(origin);
    isVercelOrigin = parsed.protocol === 'https:' && parsed.hostname.endsWith('.vercel.app');
  } catch {}
  if (origin && (allowedOrigins.includes(origin) || isVercelOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
}

async function requestBody(req) {
  if (req.body != null) {
    if (typeof req.body === 'string') return req.body;
    if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
    if (typeof req.body === 'object') return new URLSearchParams(req.body).toString();
    throw new Error('invalid request body');
  }

  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) throw new Error('request body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export default async function handler(req, res) {
  setCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'method not allowed' });
  }

  const url = new URL(req.url, 'https://vercel.invalid');
  const prefix = '/api/horizon';
  if (!url.pathname.startsWith(prefix)) return res.status(404).json({ error: 'not found' });
  const path = url.pathname.slice(prefix.length) || '/';
  if (!PATHS.some(pattern => pattern.test(path))) return res.status(404).json({ error: 'unsupported Horizon path' });
  if (req.method === 'POST' && path !== '/transactions') {
    return res.status(405).json({ error: 'method not allowed' });
  }
  if (req.method === 'GET' && path === '/transactions') {
    return res.status(405).json({ error: 'method not allowed' });
  }

  let body;
  if (req.method === 'POST') {
    const contentType = req.headers['content-type'] || '';
    if (!contentType.startsWith('application/x-www-form-urlencoded')) {
      return res.status(415).json({ error: 'expected form-encoded transaction' });
    }
    try {
      body = await requestBody(req);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    if (Buffer.byteLength(body) > MAX_BODY_BYTES || !new URLSearchParams(body).get('tx')) {
      return res.status(400).json({ error: 'invalid transaction payload' });
    }
  }

  const upstreamUrl = HORIZON + path + url.search;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const upstream = await fetch(upstreamUrl, {
      method: req.method,
      headers: body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : undefined,
      body,
      signal: controller.signal,
      cache: 'no-store'
    });
    const payload = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
    return res.status(upstream.status).send(payload);
  } catch (error) {
    const status = error.name === 'AbortError' ? 504 : 502;
    return res.status(status).json({ error: status === 504 ? 'Horizon request timed out' : 'Horizon is unavailable' });
  } finally {
    clearTimeout(timeout);
  }
}
