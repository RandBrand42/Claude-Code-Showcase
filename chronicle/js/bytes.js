/* CHRONICLE - bytes.js : byte helpers, SHA-1 (from scratch, with a step-by-step trace for the inspector), CRC-32, Adler-32.
 * Every core module is UMD: window.Chron.<name> in the browser, require() in node, so the tests run the page's own code. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Chron = root.Chron || {}; root.Chron.bytes = factory(); }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const te = new TextEncoder(), td = new TextDecoder('utf-8');
  const utf8 = (s) => te.encode(s);
  const text = (u8) => td.decode(u8);
  const concat = (list) => { let n = 0; for (const a of list) n += a.length; const o = new Uint8Array(n); let p = 0; for (const a of list) { o.set(a, p); p += a.length; } return o; };
  const HEX = []; for (let i = 0; i < 256; i++) HEX.push((i < 16 ? '0' : '') + i.toString(16));
  const hex = (u8) => { let s = ''; for (let i = 0; i < u8.length; i++) s += HEX[u8[i]]; return s; };
  const fromHex = (h) => { const o = new Uint8Array(h.length >> 1); for (let i = 0; i < o.length; i++) o[i] = parseInt(h.substr(i * 2, 2), 16); return o; };
  const eq = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
  const cmp = (a, b) => { const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i]; return a.length - b.length; };
  /** "binary string": one char per byte (latin1). The diff layer works on these because they compare and hash fast. */
  const bin = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + 8192))); return s; };
  const unbin = (s) => { const o = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) o[i] = s.charCodeAt(i) & 255; return o; };
  const binToText = (s) => td.decode(unbin(s));
  const textToBin = (s) => bin(te.encode(s));
  /** compare two JS strings in the order of their UTF-8 bytes (= code point order), the order git sorts paths in */
  const cmpStr = (a, b) => {
    if (a === b) return 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const x = a.charCodeAt(i), y = b.charCodeAt(i);
      if (x !== y) {
        const sx = x >= 0xD800 && x < 0xE000, sy = y >= 0xD800 && y < 0xE000;
        if (sx && sy) return x - y;
        if (sx) return 1; // an astral code point sorts after any BMP one
        if (sy) return -1;
        return x - y;
      }
    }
    return a.length - b.length;
  };

  // ---- SHA-1 ----
  const rotl = (x, n) => (x << n) | (x >>> (32 - n));
  function sha1Block(h, w, view, off) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5A827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
      else { f = b ^ c ^ d; k = 0xCA62C1D6; }
      const t = (rotl(a, 5) + f + e + k + w[i]) | 0;
      e = d; d = c; c = rotl(b, 30); b = a; a = t;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0; h[4] = (h[4] + e) | 0;
  }
  /** SHA-1 padding: the message, 0x80, zeros, then the bit length as a 64-bit big-endian number */
  function pad(data) {
    const len = data.length, total = ((len + 8) >> 6 << 6) + 64;
    const p = new Uint8Array(total); p.set(data); p[len] = 0x80;
    const v = new DataView(p.buffer);
    v.setUint32(total - 8, Math.floor(len / 0x20000000)); v.setUint32(total - 4, (len * 8) >>> 0);
    return p;
  }
  const hexH = (h) => { let s = ''; for (let i = 0; i < 5; i++) s += (h[i] >>> 0).toString(16).padStart(8, '0'); return s; };
  const initH = () => new Int32Array([0x67452301, 0xEFCDAB89 | 0, 0x98BADCFE | 0, 0x10325476, 0xC3D2E1F0 | 0]);
  function sha1(data) {
    const p = pad(data), v = new DataView(p.buffer), h = initH(), w = new Int32Array(80);
    for (let o = 0; o < p.length; o += 64) sha1Block(h, w, v, o);
    return hexH(h);
  }
  /** Same computation, but keeps the state after every 64-byte block (for the object inspector). */
  function sha1Trace(data) {
    const p = pad(data), v = new DataView(p.buffer), h = initH(), w = new Int32Array(80);
    const blocks = [], init = hexH(h).match(/.{8}/g);
    for (let o = 0; o < p.length; o += 64) {
      sha1Block(h, w, v, o);
      blocks.push({ index: blocks.length, offset: o, bytes: p.subarray(o, o + 64), state: hexH(h).match(/.{8}/g) });
    }
    return { init, blocks, digest: hexH(h), paddedLength: p.length, dataLength: data.length, padBytes: p.length - data.length };
  }
  // ---- CRC-32 / Adler-32 ----
  const CRC = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c; }
  const crc32 = (u8, start, end) => { let c = -1; for (let i = start || 0, e = end === undefined ? u8.length : end; i < e; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const adler32 = (u8, start, end) => { let a = 1, b = 0; for (let i = start || 0, e = end === undefined ? u8.length : end; i < e;) { const n = Math.min(e, i + 5552); for (; i < n; i++) { a += u8[i]; b += a; } a %= 65521; b %= 65521; } return ((b << 16) | a) >>> 0; };
  const be32 = (n) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  const rd32 = (u8, o) => ((u8[o] << 24) | (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]) >>> 0;

  return { utf8, text, concat, hex, fromHex, eq, cmp, bin, unbin, binToText, textToBin, cmpStr, sha1, sha1Trace, crc32, adler32, be32, rd32 };
});
