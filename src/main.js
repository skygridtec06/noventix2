import { deriveKeypair, decodeAddress } from '../core/keys.js';
import { createBridge } from './bridge.js';

const $ = id => document.getElementById(id);
let serverMode = false;
let bridge = null, wallet = null, monitoring = false, state = { cbs: [] };
let ticks = 0, started = Date.now(), armed = false;

async function detectServerMode() {
  const apiBase = $('backendUrl').value.trim().replace(/\/+$/, '');
  if (!apiBase) {
    serverMode = false;
    return false;
  }
  try {
    const r = await fetch(apiBase + '/api/health', { cache: 'no-store' });
    const health = await r.json();
    serverMode = r.ok && health.ready === true;
    if (!serverMode) throw new Error(health.error || 'backend is not ready');
  } catch {
    serverMode = false;
    throw new Error('backend unavailable or not configured');
  }
  return serverMode;
}

const fmt = n => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: (n % 1) ? 2 : 0, maximumFractionDigits: 5 });
const clock = s => {
  if (s <= 0) return 'ready';
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = Math.floor(s % 60);
  if (h) return h + 'h ' + m + 'm';
  if (m) return m + 'm ' + String(x).padStart(2, '0') + 's';
  return x + 's';
};

const term = $('term');
function log(level, message) {
  const d = new Date();
  const ln = document.createElement('div');
  ln.className = 'ln ' + level;
  ln.innerHTML = '<span class="t"></span><span class="m"></span>';
  ln.querySelector('.t').textContent = d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
  ln.querySelector('.m').textContent = message;
  term.appendChild(ln);
  while (term.children.length > 400) term.removeChild(term.firstChild);
  term.scrollTop = term.scrollHeight;
}

function render() {
  $('stAvail').innerHTML = fmt(state.available) + '<small>PI</small>';
  $('stLocked').innerHTML = fmt(state.locked) + '<small>PI</small>';
  $('stNow').innerHTML = fmt(state.ready) + '<small>PI</small>';
  $('stFwd').innerHTML = fmt(state.forwarded) + '<small>PI</small>';
  $('tLedger').textContent = state.ledger || '—';
  $('tLat').textContent = state.latency != null ? state.latency + ' ms' : '—';
  $('armPill').className = 'pill' + (armed ? ' armed' : '');
  $('armPill').innerHTML = '<span class="dot"></span>' + (armed ? 'armed' : 'disarmed');
  $('netPill').className = 'pill' + (monitoring ? ' live' : '');
  $('netPill').innerHTML = '<span class="dot"></span>' +
    (monitoring ? (bridge?.mode === 'server' ? 'served' : 'local') : bridge ? 'ready' : 'offline');
  $('armBtn').textContent = !monitoring ? 'Start autopilot' : armed ? 'Disarm autopilot' : 'Arm autopilot';
  $('armBtn').className = 'btn wide ' + (monitoring && armed ? 'stop' : 'go');

  const now = Date.now() / 1000;
  const list = state.cbs || [];
  const next = list.filter(c => c.state === 'locked' && c.unlock).sort((a, b) => a.unlock - b.unlock)[0];
  $('tNext').textContent = next ? clock(next.unlock - now) : '—';

  $('cbBody').innerHTML = list.length ? list.map(c => {
    const left = c.unlock ? c.unlock - now : 0;
    const tag = c.state === 'claimed' ? '<span class="tag done">sent</span>'
      : c.state === 'claiming' ? '<span class="tag ready">claiming</span>'
      : left <= 0 ? '<span class="tag ready">ready</span>'
      : '<span class="tag lock">locked</span>';
    const act = (c.state === 'claimed' || c.state === 'claiming' || c.state === 'locked') ? '—'
      : '<button class="btn claim" data-id="' + c.id + '">Claim</button>';
    return '<tr><td>' + c.id.slice(0, 12) + '…</td><td class="amt">' + fmt(c.amount) + '</td><td>' +
      (c.state === 'claimed' ? 'cleared' : c.unlock ? clock(left) : 'now') + '</td><td>' + tag + '</td><td>' + act + '</td></tr>';
  }).join('') : '<tr><td colspan="5" class="empty">no claimable balances</td></tr>';

  $('claimAll').hidden = !list.some(c => c.state === 'ready');
}

function onEvent(ev) {
  if (ev.type === 'log') return log(ev.level, ev.message);
  if (ev.type === 'state') { state = ev.state; armed = ev.state.armed; render(); }
}

async function connect() {
  try { await detectServerMode(); } catch (e) { return log('err', e.message); }
  const phrase = $('phrase').value.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!phrase) return log('warn', 'passphrase required');
  if (phrase.split(' ').length !== 24) return log('warn', '24-word passphrase required');
  if (serverMode && !$('apiToken').value.trim()) return log('warn', 'backend access token required');
  const dest = $('dest').value.trim().toUpperCase();
  try { decodeAddress(dest); } catch (e) { return log('err', e.message); }

  log('sys', 'deriving keypair');
  const keys = await deriveKeypair(phrase);
  log('ok', 'address ' + keys.address);
  $('addrBox').hidden = false;
  $('addrBox').textContent = keys.address;
  wallet = { keys, phrase };

  bridge = createBridge({
    serverMode,
    apiBase: $('backendUrl').value.trim().replace(/\/+$/, ''),
    apiToken: $('apiToken').value.trim(),
    onEvent
  });
  $('armBtn').disabled = false;
  $('connectBtn').textContent = 'Disconnect';
  log('ok', 'wallet ready · monitoring paused until Start autopilot');
  render();
}

async function startMonitoring() {
  const dest = $('dest').value.trim().toUpperCase();
  try { decodeAddress(dest); } catch (e) { return log('err', e.message); }

  await bridge.start({
    ...wallet,
    endpoint: $('ep').value.trim(),
    proxy: $('tgProxy').classList.contains('on'),
    dest,
    keep: parseFloat($('keep').value) || 1,
    tickMs: Number($('tick').value),
    pollMs: Number($('poll').value)
  });
  bridge.setAutoClaim($('tgClaim').classList.contains('on'));
  bridge.setAutoForward($('tgFwd').classList.contains('on'));
  monitoring = true;
  bridge.arm();
  log('ok', 'monitoring started · watcher ' + $('tick').value + ' ms');
  render();
}

$('connectBtn').onclick = async () => {
  if (bridge) {
    bridge.stop(); bridge = null; wallet = null; monitoring = false; state = { cbs: [] }; armed = false;
    $('armBtn').disabled = true; $('connectBtn').textContent = 'Connect wallet'; render();
    return log('warn', 'unbound');
  }
  try { await connect(); } catch (e) { log('err', 'connect failed · ' + e.message); }
};
$('armBtn').onclick = async () => {
  if (!bridge) return;
  if (!monitoring) {
    try { await startMonitoring(); } catch (e) { log('err', 'start failed · ' + e.message); }
    return;
  }
  armed ? bridge.disarm() : bridge.arm();
};
$('cbBody').addEventListener('click', e => {
  const b = e.target.closest('button[data-id]');
  if (b && bridge) bridge.claim(b.dataset.id, true);
});
$('claimAll').onclick = () => bridge?.claimAll();
$('pasteBtn').onclick = async () => { try { $('phrase').value = (await navigator.clipboard.readText()).trim(); } catch { log('warn', 'clipboard blocked'); } };
$('clearBtn').onclick = () => { $('phrase').value = ''; };
$('demoBtn').onclick = () => {
  $('phrase').value = Array(23).fill('abandon').join(' ') + ' about';
  log('info', 'demo mnemonic loaded · use with a dedicated test wallet only');
};
$('copyLog').onclick = () => navigator.clipboard.writeText(term.innerText);
$('clearLog').onclick = () => { term.innerHTML = ''; };
$('diagBtn').onclick = () => monitoring ? bridge?.diagnose() : log('warn', 'start monitoring first');
$('tgProxy').onclick = e => e.target.classList.toggle('on');
$('tgStream').onclick = e => e.target.classList.toggle('on');
$('tgClaim').onclick = e => { e.target.classList.toggle('on'); if (monitoring) bridge?.setAutoClaim(e.target.classList.contains('on')); };
$('tgFwd').onclick = e => { e.target.classList.toggle('on'); if (monitoring) bridge?.setAutoForward(e.target.classList.contains('on')); };
$('poll').onchange = e => { if (monitoring) bridge?.setPoll(Number(e.target.value)); };
$('tick').onchange = e => { if (monitoring) bridge?.setTick(Number(e.target.value)); };

setInterval(() => {
  const d = Math.floor((Date.now() - started) / 1000);
  $('uptime').textContent = [d / 3600, (d % 3600) / 60, d % 60].map(x => String(Math.floor(x)).padStart(2, '0')).join(':');
}, 1000);
setInterval(() => { $('tTicks').textContent = monitoring && ticks ? ticks + '/s' : '—'; ticks = 0; }, 1000);
setInterval(() => { if (monitoring) { ticks++; render(); } }, 4);

detectServerMode().then(mode => {
  log('info', 'console online · ' + (mode ? 'served mode' : 'local mode'));
}).catch(e => log('warn', e.message));
render();