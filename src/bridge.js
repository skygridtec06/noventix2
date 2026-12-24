export function createBridge({ serverMode = false, apiBase = '', apiToken = '', onEvent }) {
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

  const apiUrl = path => apiBase + path;
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiToken };
  const post = (path, body) => fetch(apiUrl(path), {
    method: 'POST',
    headers,
    body: JSON.stringify(body || {})
  }).then(async r => {
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'HTTP ' + r.status);
    return data;
  });
  const action = (path, body) => post(path, body).catch(e => {
    onEvent({ type: 'log', level: 'err', message: 'backend request · ' + e.message });
  });

  let eventAbort = null;
  async function listenEvents() {
    while (eventAbort && !eventAbort.signal.aborted) {
      try {
        const response = await fetch(apiUrl('/api/events'), {
          headers: { Authorization: 'Bearer ' + apiToken },
          signal: eventAbort.signal
        });
        if (!response.ok || !response.body) throw new Error('event stream HTTP ' + response.status);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop();
          for (const block of blocks) {
            const data = block.split(/\r?\n/).filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).trim()).join('\n');
            if (data) onEvent(JSON.parse(data));
          }
        }
      } catch (e) {
        if (e.name === 'AbortError') return;
        onEvent({ type: 'log', level: 'warn', message: 'event stream · ' + e.message + ' · reconnecting' });
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }

  return {
    mode: 'server',
    async start(opts) {
      await post('/api/key', { phrase: opts.phrase });
      await post('/api/config', { dest: opts.dest, keep: opts.keep, tickMs: opts.tickMs, pollMs: opts.pollMs });
      eventAbort = new AbortController();
      listenEvents();
    },
    stop() { eventAbort?.abort(); return action('/api/stop'); },
    arm: () => action('/api/arm'),
    disarm: () => action('/api/disarm'),
    claim: (id, m) => action('/api/claim', { id, manual: m }),
    claimAll: () => action('/api/claim-all'),
    setAutoClaim: v => action('/api/config', { autoClaim: v }),
    setAutoForward: v => action('/api/config', { autoForward: v }),
    setPoll: v => action('/api/config', { pollMs: v }),
    setTick: v => action('/api/config', { tickMs: v }),
    diagnose: () => action('/api/diagnose')
  };
}