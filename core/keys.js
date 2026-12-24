const TE = new TextEncoder();
export const PKCS8_PREFIX = new Uint8Array([
  0x30,0x2e,0x02,0x01,0x00,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x04,0x22,0x04,0x20
]);

export const unhex = s => new Uint8Array(s.match(/.{2}/g).map(x => parseInt(x, 16)));
export const toHex = u8 => [...u8].map(b => b.toString(16).padStart(2, '0')).join('');

export function cat(...arrs) {
  const n = arrs.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(n);
  let p = 0;
  for (const a of arrs) { out.set(a, p); p += a.length; }
  return out;
}

export async function sha256(d) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', d));
}

export const toStroops = a => BigInt(Math.round(parseFloat(a) * 1e7));
export function stroopsToStr(s) {
  s = BigInt(s);
  const neg = s < 0n;
  if (neg) s = -s;
  const w = s / 10000000n;
  const f = (s % 10000000n).toString().padStart(7, '0').replace(/0+$/, '');
  return (neg ? '-' : '') + w + (f ? '.' + f : '');
}

/* base32 + crc16 (strkey) */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32enc(u8) {
  let bits = 0, val = 0, out = '';
  for (const b of u8) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function b32dec(str) {
  let bits = 0, val = 0;
  const out = [];
  for (const c of str.toUpperCase()) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error('invalid base32');
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}
function crc16(u8) {
  let c = 0;
  for (const b of u8) {
    c ^= b << 8;
    for (let i = 0; i < 8; i++) c = (c & 0x8000) ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

export function strkey(pub32) {
  const payload = cat(new Uint8Array([48]), pub32);
  const c = crc16(payload);
  return b32enc(cat(payload, new Uint8Array([c & 0xff, (c >> 8) & 0xff])));
}

export function decodeAddress(addr) {
  const a = String(addr || '').trim().toUpperCase();
  if (!/^G[A-Z2-7]{55}$/.test(a)) throw new Error('destination is not a valid Pi address');
  const raw = b32dec(a);
  const payload = raw.slice(0, 33), sum = raw.slice(33), c = crc16(payload);
  if (sum[0] !== (c & 0xff) || sum[1] !== ((c >> 8) & 0xff)) throw new Error('destination checksum mismatch');
  return payload.slice(1);
}

/* ed25519: webcrypto, node:crypto fallback */
async function signer(seed) {
  try {
    const priv = await crypto.subtle.importKey('pkcs8', cat(PKCS8_PREFIX, seed), { name: 'Ed25519' }, true, ['sign']);
    const jwk = await crypto.subtle.exportKey('jwk', priv);
    const pub = unhex(atob(jwk.x.replace(/-/g, '+').replace(/_/g, '/'))
      .split('').map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
    return { pub, sign: async m => new Uint8Array(await crypto.subtle.sign('Ed25519', priv, m)) };
  } catch {
    const { createPrivateKey, sign } = await import('node:crypto');
    const key = createPrivateKey({ key: Buffer.from(cat(PKCS8_PREFIX, seed)), format: 'der', type: 'pkcs8' });
    const pub = new Uint8Array(createPrivateKey({ key: Buffer.from(cat(PKCS8_PREFIX, seed)), format: 'der', type: 'pkcs8' })
      .export ? [] : []);
    const jwk = key.export({ format: 'jwk' });
    return {
      pub: unhex(Buffer.from(jwk.x, 'base64url').toString('hex')),
      sign: async m => new Uint8Array(sign(null, m, key))
    };
  }
}

export async function deriveKeypair(mnemonic) {
  const phrase = mnemonic.trim().replace(/\s+/g, ' ').toLowerCase();
  const base = await crypto.subtle.importKey('raw', TE.encode(phrase.normalize('NFKD')), 'PBKDF2', false, ['deriveBits']);
  const seed = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: TE.encode('mnemonic'), iterations: 2048, hash: 'SHA-512' }, base, 512));

  const hmac = async (k, d) => {
    const key = await crypto.subtle.importKey('raw', k, { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
    return new Uint8Array(await crypto.subtle.sign('HMAC', key, d));
  };
  let I = await hmac(TE.encode('ed25519 seed'), seed);
  let key = I.slice(0, 32), chain = I.slice(32);
  for (const i of [44 + 0x80000000, 314159 + 0x80000000, 0x80000000]) {
    const d = new Uint8Array(37);
    d[0] = 0; d.set(key, 1);
    new DataView(d.buffer).setUint32(33, i, false);
    I = await hmac(chain, d);
    key = I.slice(0, 32); chain = I.slice(32);
  }
  const s = await signer(key);
  return { address: strkey(s.pub), pub: s.pub, sign: s.sign };
}

/* minimal XDR writer */
class Writer {
  constructor() { this.p = []; this.len = 0; }
  raw(u8) { this.p.push(u8); this.len += u8.length; return this; }
  u32(n) { const a = new Uint8Array(4); new DataView(a.buffer).setUint32(0, n >>> 0, false); return this.raw(a); }
  i64(n) { const a = new Uint8Array(8); new DataView(a.buffer).setBigInt64(0, BigInt(n), false); return this.raw(a); }
  u64(n) { const a = new Uint8Array(8); new DataView(a.buffer).setBigUint64(0, BigInt(n), false); return this.raw(a); }
  opaque(u8) { this.u32(u8.length); this.raw(u8); return this.pad(); }
  pad() { const r = this.len % 4; return r ? this.raw(new Uint8Array(4 - r)) : this; }
  bytes() { return cat(...this.p); }
}

export const opClaim = (w, id36) => { w.u32(0).u32(15).u32(0).raw(id36); };
export const opPay = (w, dest32, amount) => { w.u32(0).u32(1).u32(0).raw(dest32).u32(0).i64(amount); };

export async function buildTx({ kp, seq, ops, netPass, fee = 100000, ttl = 90 }) {
  const t = new Writer();
  t.u32(0).raw(kp.pub).u32(fee).i64(seq);
  t.u32(1).u64(0).u64(Math.floor(Date.now() / 1000) + ttl);
  t.u32(0).u32(ops.length);
  for (const op of ops) op(t);
  t.u32(0);
  const tx = t.bytes();

  const netId = await sha256(TE.encode(netPass));
  const pre = new Uint8Array(4);
  new DataView(pre.buffer).setUint32(0, 2, false);
  const sig = await kp.sign(await sha256(cat(netId, pre, tx)));

  const e = new Writer();
  e.u32(2).raw(tx).u32(1).raw(kp.pub.slice(28)).opaque(sig);
  const bytes = e.bytes();
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  if (typeof btoa === 'function') return btoa(binary);
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  throw new Error('base64 encoding is unavailable');
}