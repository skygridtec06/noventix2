import { buildTx, opClaim, opPay, decodeAddress, toStroops, stroopsToStr, unhex } from './keys.js';

export function predicateMet(p, t = Date.now() / 1000) {
  if (!p) return true;
  if (p.unconditional) return true;
  if (p.not) return !predicateMet(p.not, t);
  if (p.and) return p.and.every(x => predicateMet(x, t));
  if (p.or) return p.or.some(x => predicateMet(x, t));
  if (p.abs_before) return t < Date.parse(p.abs_before) / 1000;
  if (p.abs_before_epoch) return t < Number(p.abs_before_epoch);
  if (p.rel_before) return false;
  return true;
}

export function unlockAt(p, created) {
  if (!p) return 0;
  if (p.abs_before) return Date.parse(p.abs_before) / 1000;
  if (p.abs_before_epoch) return Number(p.abs_before_epoch);
  if (p.rel_before) return created ? Date.parse(created) / 1000 + Number(p.rel_before) : 0;
  if (p.not) {
    const q = p.not;
    if (q.abs_before) return Date.parse(q.abs_before) / 1000;
    if (q.abs_before_epoch) return Number(q.abs_before_epoch);
    if (q.rel_before) return Date.parse(created || 0) / 1000 + Number(q.rel_before);
  }
  if (p.and) { const a = p.and.map(x => unlockAt(x, created)).filter(Boolean); return a.length ? Math.max(...a) : 0; }
  if (p.or) { const a = p.or.map(x => unlockAt(x, created)).filter(Boolean); return a.length ? Math.min(...a) : 0; }
  return 0;
}

export function createEngine({ horizon, keys, dest, keep = 1, tickMs = 4, pollMs = 500, emit }) {
  const S = {
    armed: false, autoClaim: true, autoForward: true,
    cbs: [], claimed: new Set(), inflight: new Set(), tries: new Map(),
    available: 0, locked: 0, ready: 0, forwarded: 0,
    ledger: null, latency: null, netPass: 'Pi Network', running: false
  };
  let tickTimer = null, pollTimer = null, busy = false, errors = 0;
  let destination = dest;
  let keepAmount = keep;

  const snapshot = () => ({
    armed: S.armed, autoClaim: S.autoClaim, autoForward: S.autoForward,
    available: S.available, locked: S.locked, ready: S.ready, forwarded: S.forwarded,
    ledger: S.ledger, latency: S.latency, cbs: S.cbs
  });
  const push = () => emit({ type: 'state', state: snapshot() });

  async function refresh() {
    if (busy || !S.running) return;
    busy = true;
    const t0 = Date.now();
    try {
      const [acc, cbs, txs] = await Promise.all([
        horizon.json('/accounts/' + keys.address),
        horizon.json('/claimable_balances?claimant=' + keys.address + '&limit=50'),
        horizon.json('/accounts/' + keys.address + '/transactions?order=desc&limit=8')
      ]);
      S.latency = Date.now() - t0;
      errors = 0;

      if (acc) {
        const native = (acc.balances || []).find(b => b.asset_type === 'native');
        S.available = native ? parseFloat(native.balance) : 0;
      } else S.available = 0;

      const now = Date.now() / 1000;
      const previous = new Map(S.cbs.map(c => [c.id, c]));
      S.cbs = ((cbs?._embedded?.records) || [])
        .filter(r => r.asset === 'native')
        .map(r => {
          const mine = (r.claimants || []).find(c => c.destination === keys.address);
          if (!mine) return null;
          const old = previous.get(r.id);
          const predicateReady = predicateMet(mine.predicate, now);
          return {
            id: r.id,
            amount: parseFloat(r.amount).toFixed(7).replace(/0+$/, '').replace(/\.$/, ''),
            unlock: unlockAt(mine.predicate, r.created_at),
            nextTry: old?.nextTry,
            state: old?.state === 'claimed' || old?.state === 'claiming'
              ? old.state
              : predicateReady ? 'ready' : 'locked'
          };
        }).filter(Boolean);

      S.locked = S.cbs.filter(c => c.state === 'locked').reduce((s, c) => s + parseFloat(c.amount), 0);
      S.ready = S.cbs.filter(c => c.state === 'ready').reduce((s, c) => s + parseFloat(c.amount), 0);
      if (txs?._embedded?.records?.[0]) S.ledger = txs._embedded.records[0].ledger;
      push();
    } catch (e) {
      errors++;
      emit({ type: 'log', level: 'err', message: 'refresh · ' + e.message + (errors > 3 ? ' (x' + errors + ')' : '') });
    } finally { busy = false; }
  }

  function backoff(id) {
    const n = (S.tries.get(id) || 0) + 1;
    S.tries.set(id, n);
    return Math.min(8000, 500 * 2 ** (n - 1));
  }

  async function claim(cb, manual = false) {
    if (!cb || S.inflight.has(cb.id) || S.claimed.has(cb.id)) return;
    if (!manual && cb.nextTry && cb.nextTry > Date.now()) return;
    S.inflight.add(cb.id);
    cb.state = 'claiming';
    const t0 = Date.now();
    emit({ type: 'log', level: 'sys', message: (manual ? 'MANUAL CLAIM ' : 'CLAIM ') + cb.id.slice(0, 10) + '… ' + cb.amount + ' PI' });
    try {
      const acc = await horizon.json('/accounts/' + keys.address);
      if (!acc) throw new Error('account not found');
      const idHex = cb.id.replace(/^0x/i, '');
      if (!/^[0-9a-fA-F]{64}$/.test(idHex)) throw new Error('invalid claimable balance id');
      const id32 = unhex(idHex);
      const net = toStroops(cb.amount) - toStroops(String(keepAmount));
      const ops = [w => opClaim(w, id32)];
      if (S.autoForward && net > 0n) ops.push(w => opPay(w, decodeAddress(destination), net));
      const xdr = await buildTx({ kp: keys, seq: BigInt(acc.sequence) + 1n, ops, netPass: S.netPass });
      const res = await horizon.submit(xdr);
      const dt = Date.now() - t0;
      S.claimed.add(cb.id);
      cb.state = 'claimed';
      S.tries.delete(cb.id);
      emit({ type: 'log', level: 'ok', message: 'CLAIM OK ' + dt + ' ms · ' + res.hash.slice(0, 16) + '…' });
      if (S.autoForward && net > 0n) {
        S.forwarded += parseFloat(stroopsToStr(net));
        emit({ type: 'log', level: 'ok', message: 'FORWARD OK ' + stroopsToStr(net) + ' PI atomically · kept ' + keepAmount + ' PI' });
      } else if (S.autoForward) {
        emit({ type: 'log', level: 'warn', message: 'net ' + stroopsToStr(net) + ' PI · forward skipped' });
      } else {
        emit({ type: 'log', level: 'info', message: 'forward off · ' + cb.amount + ' PI held' });
      }
    } catch (e) {
      const wait = backoff(cb.id);
      cb.state = 'ready';
      cb.nextTry = Date.now() + wait;
      emit({ type: 'log', level: 'err', message: 'CLAIM FAIL ' + cb.id.slice(0, 10) + '… ' + e.message + ' · retry in ' + wait + ' ms' });
      if (/underfunded|low_reserve/.test(e.message)) {
        emit({ type: 'log', level: 'warn', message: 'wallet at or below base reserve · top it up' });
      }
    } finally {
      S.inflight.delete(cb.id);
      push();
    }
  }

  async function forward(amount, ref) {
    const net = toStroops(amount) - toStroops(String(keepAmount));
    if (net <= 0n) {
      emit({ type: 'log', level: 'warn', message: 'net ' + stroopsToStr(net) + ' PI · forward skipped' });
      return;
    }
    const amt = stroopsToStr(net);
    const dest32 = decodeAddress(destination);
    const t0 = Date.now();
    emit({ type: 'log', level: 'sys', message: 'FORWARD ' + amt + ' PI → ' + destination.slice(0, 8) + '…' + destination.slice(-4) });
    for (let a = 1; a <= 3; a++) {
      try {
        const acc = await horizon.json('/accounts/' + keys.address);
        const xdr = await buildTx({ kp: keys, seq: BigInt(acc.sequence) + 1n, ops: [w => opPay(w, dest32, net)], netPass: S.netPass });
        const res = await horizon.submit(xdr);
        S.forwarded += parseFloat(amt);
        emit({ type: 'log', level: 'ok', message: 'FORWARD OK ' + (Date.now() - t0) + ' ms · ' + res.hash.slice(0, 16) + '… · kept ' + keepAmount + ' PI' });
        push();
        return;
      } catch (e) {
        emit({ type: 'log', level: 'warn', message: 'forward attempt ' + a + ' rejected · ' + e.message });
        await new Promise(r => setTimeout(r, 500 * a));
      }
    }
    emit({ type: 'log', level: 'err', message: 'forward exhausted · ref ' + (ref || '').slice(0, 10) + ' needs manual send' });
  }

  function tick() {
    tickTimer = setTimeout(() => {
      if (S.running) {
        const now = Date.now() / 1000;
        for (const cb of S.cbs) {
          if (cb.state === 'locked' && cb.unlock && cb.unlock <= now) {
            cb.state = 'ready';
            emit({ type: 'log', level: 'ok', message: 'unlock crossed · ' + cb.amount + ' PI claimable · firing' });
            refresh();
          }
          if (cb.state === 'ready' && S.armed && S.autoClaim) claim(cb, false);
        }
      }
      tick();
    }, tickMs);
  }

  function poll() {
    pollTimer = setTimeout(async () => { await refresh(); poll(); }, pollMs);
  }

  return {
    async start() {
      S.running = true;
      try {
        const root = await horizon.root();
        if (root?.network_passphrase) S.netPass = root.network_passphrase;
      } catch (e) {
        emit({ type: 'log', level: 'warn', message: 'handshake failed · ' + e.message });
      }
      await refresh();
      tick();
      poll();
      push();
    },
    stop() { S.running = false; clearTimeout(tickTimer); clearTimeout(pollTimer); },
    arm() { S.armed = true; emit({ type: 'log', level: 'ok', message: 'AUTOPILOT ARMED · keep ' + keepAmount + ' PI' }); push(); },
    disarm() { S.armed = false; emit({ type: 'log', level: 'warn', message: 'autopilot disarmed · manual claim live' }); push(); },
    claimById(id, manual = true) { return claim(S.cbs.find(c => c.id === id), manual); },
    claimAll() { S.cbs.filter(c => c.state === 'ready').forEach((c, i) => setTimeout(() => claim(c, true), i * 400)); },
    setAutoClaim(v) { S.autoClaim = !!v; push(); },
    setAutoForward(v) { S.autoForward = !!v; push(); },
    setConfig({ dest: nextDest, keep: nextKeep } = {}) {
      if (nextDest) destination = nextDest;
      if (nextKeep != null) keepAmount = Number(nextKeep);
    },
    setPoll(ms) { pollMs = ms; },
    setTick(ms) { tickMs = ms; },
    refresh,
    snapshot
  };
}