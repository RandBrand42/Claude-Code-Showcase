/* ENTROPY - arith.js : entropy coders written from scratch.
   - a carry-less binary arithmetic (range) coder with 12-bit probabilities
   - adaptive order-0 byte model, and an order-2 model that mixes order-0/1/2 predictions with a logistic mixer (lpaq-style, integer-only)
   - rANS (range asymmetric numeral systems): static order-0, byte-wise renormalisation, 14-bit probabilities
   UMD, integer arithmetic only so encoder and decoder agree bit for bit on every JavaScript engine. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.En = root.En || {}; root.En.arith = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  class Bytes { constructor(c) { this.b = new Uint8Array(c || 256); this.n = 0; } put(x) { if (this.n === this.b.length) { const t = new Uint8Array(this.b.length * 2); t.set(this.b); this.b = t; } this.b[this.n++] = x; } out() { return this.b.slice(0, this.n); } }
  function putVarint(w, v) { while (v >= 128) { w.put((v & 127) | 128); v = Math.floor(v / 128); } w.put(v); }
  function getVarint(b, pos) { let v = 0, m = 1, i = pos.p; for (;;) { if (i >= b.length) throw new Error('truncated header'); const x = b[i++]; v += (x & 127) * m; if (x < 128) break; m *= 128; if (m > 2 ** 49) throw new Error('bad varint'); } pos.p = i; return v; }

  // ---------------- binary range coder (lpaq style: x1..x2 interval, probability that the bit is 1)
  class Encoder {
    constructor() { this.x1 = 0; this.x2 = 0xffffffff; this.w = new Bytes(1024); }
    encode(bit, p) {
      const xmid = this.x1 + ((this.x2 - this.x1) >>> 12) * p;
      if (bit) this.x2 = xmid; else this.x1 = xmid + 1;
      while (((this.x1 ^ this.x2) & 0xff000000) === 0) { this.w.put(this.x2 >>> 24); this.x1 = (this.x1 << 8) >>> 0; this.x2 = ((this.x2 << 8) | 255) >>> 0; }
    }
    finish() { const x = this.x1; this.w.put(x >>> 24); this.w.put((x >>> 16) & 255); this.w.put((x >>> 8) & 255); this.w.put(x & 255); return this.w.out(); }
  }
  class Decoder {
    constructor(b, pos) { this.b = b; this.i = pos || 0; this.x1 = 0; this.x2 = 0xffffffff; this.x = 0; for (let k = 0; k < 4; k++) this.x = ((this.x << 8) | this.next()) >>> 0; }
    next() { return this.i < this.b.length ? this.b[this.i++] : 0; }
    decode(p) {
      const xmid = this.x1 + ((this.x2 - this.x1) >>> 12) * p; let bit;
      if (this.x <= xmid) { bit = 1; this.x2 = xmid; } else { bit = 0; this.x1 = xmid + 1; }
      while (((this.x1 ^ this.x2) & 0xff000000) === 0) { this.x1 = (this.x1 << 8) >>> 0; this.x2 = ((this.x2 << 8) | 255) >>> 0; this.x = ((this.x << 8) | this.next()) >>> 0; }
      return bit;
    }
  }

  // ---------------- probability counters: 16-bit probability + a hit count that sets the learning rate 1/(n+1.6)
  const RECIP = new Int32Array(256); for (let i = 0; i < 256; i++) RECIP[i] = Math.floor(65536 / (i + 1.6));
  function upd(P, N, i, bit, limit) { const n = N[i]; P[i] += (((bit << 16) - P[i]) * RECIP[n]) >> 16; if (n < limit) N[i] = n + 1; }
  const p12 = (p16) => { const p = p16 >>> 4; return p < 1 ? 1 : p > 4095 ? 4095 : p; };
  // logistic helpers (integer, as in lpaq)
  const SQ = [1, 2, 3, 6, 10, 16, 27, 45, 73, 120, 194, 310, 488, 747, 1101, 1546, 2047, 2549, 2994, 3348, 3607, 3785, 3901, 3975, 4022, 4050, 4068, 4079, 4085, 4089, 4092, 4093, 4094];
  function squash(d) { if (d > 2047) return 4095; if (d < -2047) return 1; const w = d & 127, i = (d >> 7) + 16; return (SQ[i] * (128 - w) + SQ[i + 1] * w + 64) >> 7; }
  const STRETCH = new Int16Array(4096); { let pi = 0; for (let x = -2047; x <= 2047; x++) { const v = squash(x); for (let i = pi; i <= v; i++) STRETCH[i] = x; pi = v + 1; } for (let i = pi; i < 4096; i++) STRETCH[i] = 2047; }

  /** Adaptive order-0 model over bits of a byte (binary tree, 255 contexts). */
  class Order0 {
    constructor() { this.p = new Uint16Array(256).fill(32768); this.n = new Uint8Array(256); this.node = 1; }
    predict() { return p12(this.p[this.node]); }
    update(bit) { upd(this.p, this.n, this.node, bit, 250); this.node = (this.node << 1) | bit; if (this.node >= 256) this.node = 1; }
  }
  /** Order-2 context mixing: order-0, order-1 and (hashed) order-2 predictions combined by a mixer chosen by the partial byte. */
  class Order2 {
    constructor(n) {
      let bits = 12; while (bits < 22 && (1 << bits) < n * 8) bits++;
      this.hb = bits; this.p0 = new Uint16Array(256).fill(32768); this.n0 = new Uint8Array(256);
      this.p1 = new Uint16Array(65536).fill(32768); this.n1 = new Uint8Array(65536);
      this.p2 = new Uint16Array(1 << bits).fill(32768); this.n2 = new Uint8Array(1 << bits);
      this.w = new Int32Array(256 * 4).fill(22000); this.st = new Int32Array(4); this.idx = new Int32Array(3);
      this.c1 = 0; this.c2 = 0; this.node = 1; this.pr = 2048;
    }
    predict() {
      const node = this.node, i0 = node, i1 = (this.c1 << 8) | node, i2 = (Math.imul(((this.c2 << 8) | this.c1) + 1, 0x9E3779B1) + Math.imul(node, 0x85EBCA6B)) >>> (32 - this.hb);
      this.idx[0] = i0; this.idx[1] = i1; this.idx[2] = i2;
      const st = this.st, w = this.w, o = node * 4;
      st[0] = STRETCH[p12(this.p0[i0])]; st[1] = STRETCH[p12(this.p1[i1])]; st[2] = STRETCH[p12(this.p2[i2])]; st[3] = 256;
      const dot = (st[0] * w[o] + st[1] * w[o + 1] + st[2] * w[o + 2] + st[3] * w[o + 3]) >> 16;
      this.pr = squash(dot); return this.pr;
    }
    update(bit) {
      const st = this.st, w = this.w, o = this.node * 4, err = ((bit << 12) - this.pr) * 6;
      for (let k = 0; k < 4; k++) w[o + k] += (st[k] * err + 0x8000) >> 16;
      upd(this.p0, this.n0, this.idx[0], bit, 250); upd(this.p1, this.n1, this.idx[1], bit, 60); upd(this.p2, this.n2, this.idx[2], bit, 30);
      this.node = (this.node << 1) | bit;
      if (this.node >= 256) { this.c2 = this.c1; this.c1 = this.node & 255; this.node = 1; }
    }
  }
  function codeBytes(data, mk) {
    const w = new Bytes(64), E = new Encoder(), m = mk(data.length);
    putVarint(w, data.length); if (!data.length) return w.out();
    for (let i = 0; i < data.length; i++) { const c = data[i]; for (let b = 7; b >= 0; b--) { const bit = (c >> b) & 1; E.encode(bit, m.predict()); m.update(bit); } }
    const body = E.finish(), h = w.out(), out = new Uint8Array(h.length + body.length); out.set(h); out.set(body, h.length); return out;
  }
  function decodeBytes(src, mk, maxOut) {
    const pos = { p: 0 }, n = getVarint(src, pos); if (n > (maxOut || 1 << 28)) throw new Error('declared size too large');
    const out = new Uint8Array(n); if (!n) return out; const m = mk(n), D = new Decoder(src, pos.p);
    for (let i = 0; i < n; i++) { let c = 0; for (let b = 0; b < 8; b++) { const bit = D.decode(m.predict()); m.update(bit); c = (c << 1) | bit; } out[i] = c; }
    return out;
  }
  const mkO0 = () => new Order0(), mkO2 = (n) => new Order2(n);
  const compressO0 = (d) => codeBytes(d, mkO0), decompressO0 = (s, m) => decodeBytes(s, mkO0, m);
  const compressO2 = (d) => codeBytes(d, mkO2), decompressO2 = (s, m) => decodeBytes(s, mkO2, m);

  /** Adaptive coder for a small alphabet (<= 512 symbols, 9-bit binary tree) with a caller-chosen context; used by the BWT pipeline. */
  class SymbolModel {
    constructor(nctx) { this.p = new Uint16Array(nctx * 512).fill(32768); this.n = new Uint8Array(nctx * 512); }
    encode(E, ctx, sym) { let node = 1; const base = ctx * 512; for (let b = 8; b >= 0; b--) { const bit = (sym >> b) & 1, i = base + node; E.encode(bit, p12(this.p[i])); upd(this.p, this.n, i, bit, 120); node = (node << 1) | bit; } }
    decode(D, ctx) { let node = 1; const base = ctx * 512; for (let b = 8; b >= 0; b--) { const i = base + node, bit = D.decode(p12(this.p[i])); upd(this.p, this.n, i, bit, 120); node = (node << 1) | bit; } return node & 511; }
  }

  // ---------------- rANS, static order-0
  const SCALE = 14, M = 1 << SCALE, RL = 1 << 23;
  function normalise(counts, total) {
    const f = new Int32Array(256); let sum = 0, big = 0;
    for (let i = 0; i < 256; i++) if (counts[i]) { f[i] = Math.max(1, Math.floor(counts[i] * M / total)); sum += f[i]; if (f[i] > f[big]) big = i; }
    // give the rounding error to the symbols where it costs least: walk by descending count
    let diff = M - sum; const order = []; for (let i = 0; i < 256; i++) if (counts[i]) order.push(i); order.sort((a, b) => counts[b] - counts[a]);
    for (let k = 0; diff !== 0 && k < 100000; k++) { const s = order[k % order.length]; if (diff > 0) { f[s]++; diff--; } else if (f[s] > 1) { f[s]--; diff++; } }
    return f;
  }
  function ransCompress(data) {
    const w = new Bytes(64); putVarint(w, data.length); if (!data.length) return w.out();
    const counts = new Int32Array(256); for (let i = 0; i < data.length; i++) counts[data[i]]++;
    const f = normalise(counts, data.length), cum = new Int32Array(257); for (let i = 0; i < 256; i++) cum[i + 1] = cum[i] + f[i];
    for (let i = 0; i < 32; i++) { let b = 0; for (let k = 0; k < 8; k++) if (f[i * 8 + k]) b |= 1 << k; w.put(b); }
    for (let i = 0; i < 256; i++) if (f[i]) putVarint(w, f[i] - 1);
    const rev = new Bytes(data.length / 2 + 16); let x = RL;
    for (let i = data.length - 1; i >= 0; i--) {
      const s = data[i], fs = f[s], xmax = ((RL >>> SCALE) << 8) * fs;
      while (x >= xmax) { rev.put(x & 255); x >>>= 8; }
      x = Math.floor(x / fs) * M + (x % fs) + cum[s];
    }
    const head = w.out(), body = rev.out(), out = new Uint8Array(head.length + 4 + body.length);
    out.set(head); out[head.length] = x & 255; out[head.length + 1] = (x >>> 8) & 255; out[head.length + 2] = (x >>> 16) & 255; out[head.length + 3] = (x >>> 24) & 255;
    for (let i = 0; i < body.length; i++) out[head.length + 4 + i] = body[body.length - 1 - i];
    return out;
  }
  function ransDecompress(src, maxOut) {
    const pos = { p: 0 }, n = getVarint(src, pos); if (n > (maxOut || 1 << 28)) throw new Error('declared size too large'); const out = new Uint8Array(n); if (!n) return out;
    if (src.length < pos.p + 32 + 4) throw new Error('truncated rANS stream');
    const f = new Int32Array(256); let p = pos.p;
    for (let i = 0; i < 256; i++) if (src[p + (i >> 3)] & (1 << (i & 7))) f[i] = 1; p += 32; pos.p = p;
    let tot = 0; for (let i = 0; i < 256; i++) if (f[i]) { f[i] = getVarint(src, pos) + 1; tot += f[i]; } if (tot !== M) throw new Error('bad rANS frequency table'); p = pos.p;
    const cum = new Int32Array(257), sym = new Uint8Array(M); for (let i = 0; i < 256; i++) { cum[i + 1] = cum[i] + f[i]; for (let k = cum[i]; k < cum[i + 1]; k++) sym[k] = i; }
    if (src.length < p + 4) throw new Error('truncated rANS stream');
    let x = (src[p] | src[p + 1] << 8 | src[p + 2] << 16 | src[p + 3] << 24) >>> 0; p += 4;
    for (let i = 0; i < n; i++) {
      const slot = x & (M - 1), s = sym[slot]; out[i] = s; x = f[s] * (x >>> SCALE) + slot - cum[s];
      while (x < RL) { x = ((x << 8) | (p < src.length ? src[p++] : 0)) >>> 0; }
    }
    return out;
  }
  return { Encoder, Decoder, Bytes, putVarint, getVarint, SymbolModel, Order0, Order2, squash, STRETCH, compressO0, decompressO0, compressO2, decompressO2, ransCompress, ransDecompress, normalise };
});
