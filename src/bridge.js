export function createBridge({ serverMode, onEvent }) {
  if (!serverMode) {
    let engine = null;
    return {
      mode: 'local',
      async start(opts) {
        const { createEngine } = await import('../core/engine.js');
        const { createHorizon } = await import('../core/horizon.js');
        const horizon = createHorizon({
          endpoint: opts.endpoint,
          proxy: opts.proxy,
          onProxyChange: on => onEvent({ type: 'log', level: 'warn', message: 'proxy relay ' + (on ? 'engaged' : 'off') })
        });
        engine = createEngine({ horizon, keys: opts.keys, dest: opts.dest, keep: opts.keep, tickMs: opts.tickMs, pollMs: opts.pollMs, emit: onEvent });
        this.horizon = horizon;
        await engine.start();
      },
      stop: () => engine?.stop(),
      arm: () => engine?.arm(),
      disarm: () => engine?.disarm(),
      claim: (id, m) => engine?.claimById(id, m),
      claimAll: () => engine?.claimAll(),
      setAutoClaim: v => engine?.setAutoClaim(v),
      setAutoForward: v => engine?.setAutoForward(v),
      setPoll: v => engine?.setPoll(v),
      setTick: v => engine?.setTick(v),
      async diagnose() {
        const t0 = Date.now();
        try {
          await this.horizon.root();
          onEvent({ type: 'log', level: 'ok', message: 'direct handshake OK in ' + (Date.now() - t0) + ' ms' });
        } catch (e) {
          onEvent({ type: 'log', level: 'err', message: 'handshake failed · ' + e.message });
        }
      }
    };
  }

  const post = (path, body) => fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  }).then(async r => {
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'HTTP ' + r.status);
    return data;
  });

  let es = null;
  return {
    mode: 'server',
    async start(opts) {
      await post('/api/key', { phrase: opts.phrase });
      await post('/api/config', { dest: opts.dest, keep: opts.keep, tickMs: opts.tickMs, pollMs: opts.pollMs });
      es = new EventSource('/api/events');
      es.onmessage = m => onEvent(JSON.parse(m.data));
    },
    stop() { es?.close(); post('/api/stop'); },
    arm: () => post('/api/arm'),
    disarm: () => post('/api/disarm'),
    claim: (id, m) => post('/api/claim', { id, manual: m }),
    claimAll: () => post('/api/claim-all'),
    setAutoClaim: v => post('/api/config', { autoClaim: v }),
    setAutoForward: v => post('/api/config', { autoForward: v }),
    setPoll: v => post('/api/config', { pollMs: v }),
    setTick: v => post('/api/config', { tickMs: v }),
    diagnose: () => post('/api/diagnose')
  };
}