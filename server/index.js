import 'dotenv/config';
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { deriveKeypair } from '../core/keys.js';
import { createHorizon } from '../core/horizon.js';
import { createEngine } from '../core/engine.js';

const app = express();
const allowedOrigins = (process.env.FRONTEND_ORIGIN || '').split(',').map(x => x.trim()).filter(Boolean);

app.use('/api', (req, res, next) => {
  const origin = req.get('Origin');
  if (origin && allowedOrigins.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '16kb' }));

const apiToken = process.env.API_TOKEN || '';
app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next();
  if (!apiToken) return res.status(503).json({ error: 'backend access token is not configured' });
  const auth = req.get('Authorization') || '';
  const token = Buffer.from(auth.startsWith('Bearer ') ? auth.slice(7) : '');
  const expected = Buffer.from(apiToken);
  if (token.length !== expected.length || !timingSafeEqual(token, expected)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  next();
});

if (process.env.BACKEND_ONLY !== 'true') app.use(express.static('dist'));

const clients = new Set();
const emit = ev => { for (const c of clients) c.write('data: ' + JSON.stringify(ev) + '\n\n'); };

let engine = null, keys = null;
const horizon = createHorizon({
  endpoint: process.env.HORIZON || 'https://api.mainnet.minepi.com',
  proxy: process.env.PROXY === 'true',
  onProxyChange: on => emit({ type: 'log', level: 'warn', message: 'proxy relay ' + (on ? 'engaged' : 'off') })
});

const cfg = {
  dest: process.env.DEST,
  keep: Number(process.env.KEEP || 1),
  tickMs: Number(process.env.TICK_MS || 4),
  pollMs: Number(process.env.POLL_MS || 500)
};

app.post('/api/key', async (req, res) => {
  const phrase = (req.body.phrase || process.env.PI_PHRASE || '').trim();
  if (!phrase) return res.status(400).json({ error: 'no phrase' });
  keys = await deriveKeypair(phrase);
  engine?.stop();
  engine = createEngine({ horizon, keys, dest: cfg.dest, keep: cfg.keep, tickMs: cfg.tickMs, pollMs: cfg.pollMs, emit });
  await engine.start();
  emit({ type: 'log', level: 'ok', message: 'wallet bound · ' + keys.address });
  res.json({ address: keys.address });
});

app.post('/api/config', (req, res) => {
  const b = req.body || {};
  if (b.dest) cfg.dest = b.dest;
  if (b.keep != null) cfg.keep = Number(b.keep);
  if (b.pollMs) engine?.setPoll(Number(b.pollMs));
  if (b.tickMs) engine?.setTick(Number(b.tickMs));
  if (b.autoClaim != null) engine?.setAutoClaim(b.autoClaim);
  if (b.autoForward != null) engine?.setAutoForward(b.autoForward);
  engine?.setConfig({ dest: cfg.dest, keep: cfg.keep });
  res.json({ ok: true });
});

app.post('/api/arm', (req, res) => { engine?.arm(); res.json({ ok: true }); });
app.post('/api/disarm', (req, res) => { engine?.disarm(); res.json({ ok: true }); });
app.post('/api/stop', (req, res) => { engine?.stop(); res.json({ ok: true }); });
app.post('/api/claim', (req, res) => { engine?.claimById(req.body.id, req.body.manual); res.json({ ok: true }); });
app.post('/api/claim-all', (req, res) => { engine?.claimAll(); res.json({ ok: true }); });
app.post('/api/diagnose', async (req, res) => {
  const t0 = Date.now();
  try { await horizon.root(); emit({ type: 'log', level: 'ok', message: 'handshake OK ' + (Date.now() - t0) + ' ms' }); }
  catch (e) { emit({ type: 'log', level: 'err', message: 'handshake failed · ' + e.message }); }
  res.json({ ok: true });
});

app.get('/api/health', (req, res) => res.json({ ok: true, ready: Boolean(apiToken) }));
app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  clients.add(res);
  res.write('data: ' + JSON.stringify({ type: 'state', state: engine ? engine.snapshot() : { cbs: [] } }) + '\n\n');
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 20000);
  req.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
});
if (process.env.BACKEND_ONLY !== 'true') app.get('*', (req, res) => res.sendFile('dist/index.html', { root: '.' }));

const port = Number(process.env.PORT || 8080);
if (!process.env.VERCEL) {
  app.listen(port, async () => {
    console.log('Nel Noventix Systems on :' + port);
    if (process.env.PI_PHRASE) {
      keys = await deriveKeypair(process.env.PI_PHRASE.trim());
      engine = createEngine({ horizon, keys, dest: cfg.dest, keep: cfg.keep, tickMs: cfg.tickMs, pollMs: cfg.pollMs, emit });
      await engine.start();
      console.log('bound ' + keys.address);
      if (process.env.AUTO_CLAIM !== 'false') engine.arm();
    }
  });
}

export default app;