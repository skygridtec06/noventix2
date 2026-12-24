import 'dotenv/config';
import { deriveKeypair } from '../core/keys.js';
import { createHorizon } from '../core/horizon.js';
import { createEngine } from '../core/engine.js';

const phrase = (process.env.PI_PHRASE || '').trim();
if (!phrase) { console.error('PI_PHRASE missing in .env'); process.exit(1); }
if (!process.env.DEST) { console.error('DEST missing in .env'); process.exit(1); }

const stamp = () => new Date().toISOString().slice(11, 23);
const emit = ev => {
  if (ev.type === 'log') console.log('[' + stamp() + '] ' + ev.level.toUpperCase().padEnd(4) + ' ' + ev.message);
};

const horizon = createHorizon({
  endpoint: process.env.HORIZON || 'https://api.mainnet.minepi.com',
  proxy: process.env.PROXY === 'true',
  onProxyChange: on => emit({ type: 'log', level: 'warn', message: 'proxy ' + (on ? 'on' : 'off') })
});

const keys = await deriveKeypair(phrase);
emit({ type: 'log', level: 'ok', message: 'wallet ' + keys.address });

const engine = createEngine({
  horizon, keys,
  dest: process.env.DEST,
  keep: Number(process.env.KEEP || 1),
  tickMs: Number(process.env.TICK_MS || 4),
  pollMs: Number(process.env.POLL_MS || 500),
  emit
});

await engine.start();
if (process.env.AUTO_CLAIM !== 'false') engine.arm();
emit({ type: 'log', level: 'sys', message: 'running · ctrl-c to stop' });

process.on('SIGINT', () => { engine.stop(); console.log('\nstopped'); process.exit(0); });