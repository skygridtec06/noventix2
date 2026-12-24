const allowedOrigin = origin => {
  const allowed = (process.env.FRONTEND_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  if (allowed.includes(origin)) return true;
  try { return new URL(origin).protocol === 'https:' && new URL(origin).hostname.endsWith('.vercel.app'); }
  catch { return false; }
};

export default function handler(req, res) {
  const origin = req.headers.origin;
  if (origin && allowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'method not allowed' });
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ ok: true, ready: true, mode: 'stateless-horizon-relay' });
}
