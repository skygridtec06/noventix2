const RELAY = {
  GET: [
    u => 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(u),
    u => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u)
  ],
  POST: [
    u => 'https://corsproxy.io/?url=' + encodeURIComponent(u),
    u => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u)
  ]
};

export class NetError extends Error {
  constructor(message, kind) { super(message); this.kind = kind; }
}

export function createHorizon({ endpoint, proxy = false, onProxyChange = () => {} }) {
  let useProxy = proxy;

  async function once(url, method, body, timeout) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      return await fetch(url, {
        method, body, signal: ctl.signal, cache: 'no-store',
        headers: body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : undefined
      });
    } catch (e) {
      if (e.name === 'AbortError') throw new NetError('timed out after ' + timeout + ' ms', 'timeout');
      throw new NetError('request blocked or unreachable', 'net');
    } finally { clearTimeout(timer); }
  }

  async function request(path, { method = 'GET', body = null, timeout = 8000 } = {}) {
    const direct = endpoint.replace(/\/$/, '') + path;
    let last = null;
    for (const build of (useProxy ? RELAY[method] : [u => u])) {
      try { return await once(build(direct), method, body, timeout); }
      catch (e) { last = e; }
    }
    if (!useProxy) {
      for (const build of RELAY[method]) {
        try {
          const r = await once(build(direct), method, body, timeout);
          useProxy = true; onProxyChange(true);
          return r;
        } catch (e) { last = e; }
      }
    }
    throw last;
  }

  return {
    get useProxy() { return useProxy; },
    setProxy(v) { useProxy = !!v; onProxyChange(useProxy); },

    async json(path, timeout) {
      const r = await request(path, { timeout });
      if (r.status === 404) return null;
      if (!r.ok) throw new NetError('HTTP ' + r.status, 'http');
      return r.json();
    },

    async root() {
      const r = await request('/root', { timeout: 8000 });
      if (!r.ok) throw new NetError('HTTP ' + r.status, 'http');
      return r.json();
    },

    async submit(xdr) {
      const r = await request('/transactions', { method: 'POST', body: 'tx=' + encodeURIComponent(xdr), timeout: 12000 });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        const codes = j?.extras?.result_codes;
        throw new Error(codes ? JSON.stringify(codes) : (j.title || 'rejected ' + r.status));
      }
      return j;
    },

    streamUrl(address) {
      return endpoint.replace(/\/$/, '') + '/accounts/' + address + '/transactions?cursor=now&stream=true';
    }
  };
}