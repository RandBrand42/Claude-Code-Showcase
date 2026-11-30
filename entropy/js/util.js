/* ENTROPY - util.js : byte helpers, hex, a seeded RNG for mock data, and secure random (crypto.getRandomValues only). UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.En = root.En || {}; root.En.util = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const HEXC = '0123456789abcdef';
  function hex(u8) { let s = ''; for (let i = 0; i < u8.length; i++) s += HEXC[u8[i] >> 4] + HEXC[u8[i] & 15]; return s; }
  function fromHex(s) {
    s = String(s).replace(/[^0-9a-fA-F]/g, '');
    if (s.length & 1) s = '0' + s;
    const o = new Uint8Array(s.length >> 1);
    for (let i = 0; i < o.length; i++) o[i] = parseInt(s.substr(i * 2, 2), 16);
    return o;
  }
  const enc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const dec = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
  const utf8 = (s) => enc.encode(s);
  const fromUtf8 = (u8) => dec.decode(u8);
  function concat() {
    const parts = arguments.length === 1 && Array.isArray(arguments[0]) ? arguments[0] : Array.prototype.slice.call(arguments);
    let n = 0; for (const p of parts) n += p.length;
    const o = new Uint8Array(n); let k = 0;
    for (const p of parts) { o.set(p, k); k += p.length; }
    return o;
  }
  function eq(a, b) { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
  /** Equality that always inspects every byte (educational: JavaScript gives no real timing guarantee). */
  function ctEq(a, b) { let d = a.length ^ b.length; const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) d |= a[i] ^ b[i]; return d === 0; }
  /** Seeded generator for MOCK data only (never used for keys). */
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /** Secure random bytes, from crypto.getRandomValues. The only place randomness for keys and nonces comes from. */
  function randomBytes(n) {
    let c = typeof crypto !== 'undefined' && crypto.getRandomValues ? crypto : null;
    if (!c && typeof require === 'function') c = require('node:crypto').webcrypto;
    const o = new Uint8Array(n);
    for (let i = 0; i < n; i += 65536) c.getRandomValues(o.subarray(i, Math.min(n, i + 65536)));
    return o;
  }
  const rotl32 = (x, n) => (x << n) | (x >>> (32 - n));
  const rotr32 = (x, n) => (x >>> n) | (x << (32 - n));
  function bitlen(x) { return x === 0 ? 0 : 32 - Math.clz32(x); }
  function bytesToBig(u8) { let r = 0n; for (let i = 0; i < u8.length; i++) r = (r << 8n) | BigInt(u8[i]); return r; }       // big-endian
  function bytesToBigLE(u8) { let r = 0n; for (let i = u8.length - 1; i >= 0; i--) r = (r << 8n) | BigInt(u8[i]); return r; }
  function bigToBytesLE(x, n) { const o = new Uint8Array(n); for (let i = 0; i < n; i++) { o[i] = Number(x & 255n); x >>= 8n; } return o; }
  function bigToBytes(x, n) { const o = new Uint8Array(n); for (let i = n - 1; i >= 0; i--) { o[i] = Number(x & 255n); x >>= 8n; } return o; }
  return { hex, fromHex, utf8, fromUtf8, concat, eq, ctEq, mulberry32, randomBytes, rotl32, rotr32, bitlen, bytesToBig, bytesToBigLE, bigToBytes, bigToBytesLE };
});
