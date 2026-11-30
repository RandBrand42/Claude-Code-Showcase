/* ENTROPY - hash.js : MD5 (broken), SHA-1 (broken), SHA-224/256/384/512, SHA-3 and Keccak, BLAKE2b, plus HMAC, HKDF and PBKDF2.
   Round constants are not typed in: SHA-2 constants are computed as fractional parts of square and cube roots of primes (BigInt),
   Keccak constants from its LFSR. All hashes are incremental (update / digest). Educational code, not constant-time. UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.En = root.En || {}; root.En.hash = factory(root.En.util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';

  // ---------- constants derived from first principles
  const PR = []; for (let n = 2; PR.length < 80; n++) { let ok = true; for (const p of PR) { if (p * p > n) break; if (n % p === 0) { ok = false; break; } } if (ok) PR.push(n); }
  function iroot(n, k) { // floor(n^(1/k)), Newton
    if (n < 2n) return n; let x = 1n << BigInt(Math.ceil(n.toString(2).length / k) + 1); const K = BigInt(k);
    for (;;) { const y = ((K - 1n) * x + n / (x ** (K - 1n))) / K; if (y >= x) return x; x = y; }
  }
  const frac64 = (p, k) => { const b = BigInt(p), v = iroot(b << BigInt(64 * k), k) - (iroot(b, k) << 64n); return [Number(v >> 32n), Number(v & 0xffffffffn)]; }; // [hi, lo]
  const SQ = PR.slice(0, 16).map((p) => frac64(p, 2));      // fractional sqrt of primes 1..16, 64 bits
  const CB = PR.map((p) => frac64(p, 3));                   // fractional cbrt of primes 1..80
  const K256 = new Int32Array(64), IV256 = new Int32Array(8), IV224 = new Int32Array(8), K512 = new Int32Array(160), IV512 = new Int32Array(16), IV384 = new Int32Array(16);
  for (let i = 0; i < 64; i++) K256[i] = CB[i][0] | 0;
  for (let i = 0; i < 8; i++) { IV256[i] = SQ[i][0] | 0; IV224[i] = SQ[8 + i][1] | 0; IV512[2 * i] = SQ[i][0] | 0; IV512[2 * i + 1] = SQ[i][1] | 0; IV384[2 * i] = SQ[8 + i][0] | 0; IV384[2 * i + 1] = SQ[8 + i][1] | 0; }
  for (let i = 0; i < 80; i++) { K512[2 * i] = CB[i][0] | 0; K512[2 * i + 1] = CB[i][1] | 0; }
  const MD5K = new Int32Array(64); for (let i = 0; i < 64; i++) MD5K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
  const MD5S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

  const rotl = (x, n) => (x << n) | (x >>> (32 - n)), rotr = (x, n) => (x >>> n) | (x << (32 - n));

  /** Merkle-Damgard base: buffering, padding and cloning shared by MD5, SHA-1 and the SHA-2 family. */
  class MD {
    constructor(bs, outLen, lenBytes, le) { this.blockSize = bs; this.outLen = outLen; this.lenBytes = lenBytes; this.le = le; this.buf = new Uint8Array(bs); this.bl = 0; this.total = 0; }
    update(d) {
      this.total += d.length; const bs = this.blockSize; let i = 0, n = d.length;
      if (this.bl) { const t = Math.min(bs - this.bl, n); this.buf.set(d.subarray(0, t), this.bl); this.bl += t; i = t; if (this.bl === bs) { this._block(this.buf, 0); this.bl = 0; } }
      for (; i + bs <= n; i += bs) this._block(d, i);
      if (i < n) { this.buf.set(d.subarray(i), 0); this.bl = n - i; }
      return this;
    }
    finish() { // destructive
      const bs = this.blockSize, pad = new Uint8Array(((this.bl + 1 + this.lenBytes + bs - 1) / bs | 0) * bs - this.bl), hi = Math.floor(this.total / 536870912), lo = (this.total % 536870912) * 8;
      pad[0] = 0x80; const L = pad.length;
      if (this.le) { for (let k = 0; k < 4; k++) { pad[L - 8 + k] = (lo >>> (8 * k)) & 255; pad[L - 4 + k] = (hi >>> (8 * k)) & 255; } }
      else { for (let k = 0; k < 4; k++) { pad[L - 1 - k] = (lo >>> (8 * k)) & 255; pad[L - 5 - k] = (hi >>> (8 * k)) & 255; } }
      const t = this.total; this.update(pad); this.total = t;
      return this._out();
    }
    digest() { return this.clone().finish(); }
    copyBase(o) { o.buf = this.buf.slice(); o.bl = this.bl; o.total = this.total; return o; }
  }

  class SHA256 extends MD {
    constructor(is224) { super(64, is224 ? 28 : 32, 8, false); this.h = (is224 ? IV224 : IV256).slice(); this.w = new Int32Array(64); this.is224 = !!is224; this.name = is224 ? 'SHA-224' : 'SHA-256'; }
    clone() { const c = new SHA256(this.is224); c.h = this.h.slice(); return this.copyBase(c); }
    _block(d, o) {
      const w = this.w, h = this.h;
      for (let t = 0; t < 16; t++, o += 4) w[t] = d[o] << 24 | d[o + 1] << 16 | d[o + 2] << 8 | d[o + 3];
      for (let t = 16; t < 64; t++) {
        const x = w[t - 15], y = w[t - 2];
        w[t] = (w[t - 16] + (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) + w[t - 7] + (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10))) | 0;
      }
      let a = h[0], b = h[1], c = h[2], d_ = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (let t = 0; t < 64; t++) {
        const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K256[t] + w[t]) | 0;
        const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        hh = g; g = f; f = e; e = (d_ + t1) | 0; d_ = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d_) | 0; h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    _out() { const o = new Uint8Array(this.outLen); for (let i = 0; i < this.outLen; i++) o[i] = this.h[i >> 2] >>> (24 - 8 * (i & 3)); return o; }
  }

  class SHA512 extends MD {
    constructor(is384) { super(128, is384 ? 48 : 64, 16, false); this.h = (is384 ? IV384 : IV512).slice(); this.w = new Int32Array(160); this.is384 = !!is384; this.name = is384 ? 'SHA-384' : 'SHA-512'; }
    clone() { const c = new SHA512(this.is384); c.h = this.h.slice(); return this.copyBase(c); }
    _block(d, o) {
      const W = this.w, H = this.h;
      for (let t = 0; t < 32; t++, o += 4) W[t] = d[o] << 24 | d[o + 1] << 16 | d[o + 2] << 8 | d[o + 3];
      for (let t = 16; t < 80; t++) {
        const xh = W[2 * t - 30], xl = W[2 * t - 29], yh = W[2 * t - 4], yl = W[2 * t - 3];
        const s0h = ((xh >>> 1) | (xl << 31)) ^ ((xh >>> 8) | (xl << 24)) ^ (xh >>> 7), s0l = ((xl >>> 1) | (xh << 31)) ^ ((xl >>> 8) | (xh << 24)) ^ ((xl >>> 7) | (xh << 25));
        const s1h = ((yh >>> 19) | (yl << 13)) ^ ((yl >>> 29) | (yh << 3)) ^ (yh >>> 6), s1l = ((yl >>> 19) | (yh << 13)) ^ ((yh >>> 29) | (yl << 3)) ^ ((yl >>> 6) | (yh << 26));
        const lo = (W[2 * t - 31] >>> 0) + (s0l >>> 0) + (W[2 * t - 13] >>> 0) + (s1l >>> 0);
        W[2 * t + 1] = lo | 0; W[2 * t] = (W[2 * t - 32] + s0h + W[2 * t - 14] + s1h + Math.floor(lo / 4294967296)) | 0;
      }
      let ah = H[0], al = H[1], bh = H[2], bl = H[3], ch = H[4], cl = H[5], dh = H[6], dl = H[7], eh = H[8], el = H[9], fh = H[10], fl = H[11], gh = H[12], gl = H[13], hh = H[14], hl = H[15];
      for (let t = 0; t < 80; t++) {
        const S1h = ((eh >>> 14) | (el << 18)) ^ ((eh >>> 18) | (el << 14)) ^ ((el >>> 9) | (eh << 23)), S1l = ((el >>> 14) | (eh << 18)) ^ ((el >>> 18) | (eh << 14)) ^ ((eh >>> 9) | (el << 23));
        const chh = (eh & fh) ^ (~eh & gh), chl = (el & fl) ^ (~el & gl);
        const l1 = (hl >>> 0) + (S1l >>> 0) + (chl >>> 0) + (K512[2 * t + 1] >>> 0) + (W[2 * t + 1] >>> 0);
        const t1l = l1 | 0, t1h = (hh + S1h + chh + K512[2 * t] + W[2 * t] + Math.floor(l1 / 4294967296)) | 0;
        const S0h = ((ah >>> 28) | (al << 4)) ^ ((al >>> 2) | (ah << 30)) ^ ((al >>> 7) | (ah << 25)), S0l = ((al >>> 28) | (ah << 4)) ^ ((ah >>> 2) | (al << 30)) ^ ((ah >>> 7) | (al << 25));
        const mh = (ah & bh) ^ (ah & ch) ^ (bh & ch), ml = (al & bl) ^ (al & cl) ^ (bl & cl);
        const l2 = (S0l >>> 0) + (ml >>> 0), t2l = l2 | 0, t2h = (S0h + mh + Math.floor(l2 / 4294967296)) | 0;
        hh = gh; hl = gl; gh = fh; gl = fl; fh = eh; fl = el;
        const l3 = (dl >>> 0) + (t1l >>> 0); el = l3 | 0; eh = (dh + t1h + Math.floor(l3 / 4294967296)) | 0;
        dh = ch; dl = cl; ch = bh; cl = bl; bh = ah; bl = al;
        const l4 = (t1l >>> 0) + (t2l >>> 0); al = l4 | 0; ah = (t1h + t2h + Math.floor(l4 / 4294967296)) | 0;
      }
      const add = (i, vh, vl) => { const l = (H[i + 1] >>> 0) + (vl >>> 0); H[i + 1] = l | 0; H[i] = (H[i] + vh + Math.floor(l / 4294967296)) | 0; };
      add(0, ah, al); add(2, bh, bl); add(4, ch, cl); add(6, dh, dl); add(8, eh, el); add(10, fh, fl); add(12, gh, gl); add(14, hh, hl);
    }
    _out() { const o = new Uint8Array(this.outLen); for (let i = 0; i < this.outLen; i++) o[i] = this.h[i >> 2] >>> (24 - 8 * (i & 3)); return o; }
  }

  class SHA1 extends MD {
    constructor() { super(64, 20, 8, false); this.h = new Int32Array([0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476, 0xc3d2e1f0 | 0]); this.w = new Int32Array(80); this.name = 'SHA-1'; }
    clone() { const c = new SHA1(); c.h = this.h.slice(); return this.copyBase(c); }
    _block(d, o) {
      const w = this.w, h = this.h;
      for (let t = 0; t < 16; t++, o += 4) w[t] = d[o] << 24 | d[o + 1] << 16 | d[o + 2] << 8 | d[o + 3];
      for (let t = 16; t < 80; t++) w[t] = rotl(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
      let a = h[0], b = h[1], c = h[2], d_ = h[3], e = h[4];
      for (let t = 0; t < 80; t++) {
        let f, k;
        if (t < 20) { f = (b & c) | (~b & d_); k = 0x5a827999; } else if (t < 40) { f = b ^ c ^ d_; k = 0x6ed9eba1; } else if (t < 60) { f = (b & c) | (b & d_) | (c & d_); k = 0x8f1bbcdc | 0; } else { f = b ^ c ^ d_; k = 0xca62c1d6 | 0; }
        const tmp = (rotl(a, 5) + f + e + k + w[t]) | 0; e = d_; d_ = c; c = rotl(b, 30); b = a; a = tmp;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d_) | 0; h[4] = (h[4] + e) | 0;
    }
    _out() { const o = new Uint8Array(20); for (let i = 0; i < 20; i++) o[i] = this.h[i >> 2] >>> (24 - 8 * (i & 3)); return o; }
  }

  class MD5 extends MD {
    constructor() { super(64, 16, 8, true); this.h = new Int32Array([0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476]); this.w = new Int32Array(16); this.name = 'MD5'; }
    clone() { const c = new MD5(); c.h = this.h.slice(); return this.copyBase(c); }
    _block(d, o) {
      const w = this.w, h = this.h;
      for (let t = 0; t < 16; t++, o += 4) w[t] = d[o] | d[o + 1] << 8 | d[o + 2] << 16 | d[o + 3] << 24;
      let a = h[0], b = h[1], c = h[2], d_ = h[3];
      for (let i = 0; i < 64; i++) {
        let f, g;
        if (i < 16) { f = (b & c) | (~b & d_); g = i; } else if (i < 32) { f = (d_ & b) | (~d_ & c); g = (5 * i + 1) & 15; } else if (i < 48) { f = b ^ c ^ d_; g = (3 * i + 5) & 15; } else { f = c ^ (b | ~d_); g = (7 * i) & 15; }
        const tmp = d_; d_ = c; c = b; b = (b + rotl((a + f + MD5K[i] + w[g]) | 0, MD5S[(i >> 4) * 4 + (i & 3)])) | 0; a = tmp;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d_) | 0;
    }
    _out() { const o = new Uint8Array(16); for (let i = 0; i < 16; i++) o[i] = this.h[i >> 2] >>> (8 * (i & 3)); return o; }
  }

  // ---------- Keccak / SHA-3
  const KR = new Uint8Array(25), KRC = new Int32Array(48);
  { let x = 1, y = 0; for (let t = 0; t < 24; t++) { KR[x + 5 * y] = (((t + 1) * (t + 2)) / 2) % 64; const nx = y, ny = (2 * x + 3 * y) % 5; x = nx; y = ny; }
    let R = 1; const lfsr = () => { const bit = R & 1; R <<= 1; if (R & 0x100) R ^= 0x171; return bit; };
    for (let r = 0; r < 24; r++) { let lo = 0, hi = 0; for (let j = 0; j < 7; j++) { const bit = lfsr(), pos = (1 << j) - 1; if (bit) { if (pos < 32) lo |= 1 << pos; else hi |= 1 << (pos - 32); } } KRC[2 * r] = lo; KRC[2 * r + 1] = hi; } }
  function keccakF(A) {
    const C = new Int32Array(10), B = new Int32Array(50);
    for (let r = 0; r < 24; r++) {
      for (let x = 0; x < 5; x++) { C[2 * x] = A[2 * x] ^ A[2 * x + 10] ^ A[2 * x + 20] ^ A[2 * x + 30] ^ A[2 * x + 40]; C[2 * x + 1] = A[2 * x + 1] ^ A[2 * x + 11] ^ A[2 * x + 21] ^ A[2 * x + 31] ^ A[2 * x + 41]; }
      for (let x = 0; x < 5; x++) {
        const p = ((x + 4) % 5) * 2, q = ((x + 1) % 5) * 2, ql = C[q], qh = C[q + 1];
        const dl = C[p] ^ ((ql << 1) | (qh >>> 31)), dh = C[p + 1] ^ ((qh << 1) | (ql >>> 31));
        for (let y = 0; y < 5; y++) { A[2 * (x + 5 * y)] ^= dl; A[2 * (x + 5 * y) + 1] ^= dh; }
      }
      for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) {
        let l = A[2 * (x + 5 * y)], h = A[2 * (x + 5 * y) + 1], n = KR[x + 5 * y];
        if (n >= 32) { const t = l; l = h; h = t; n -= 32; }
        const o = 2 * (y + 5 * ((2 * x + 3 * y) % 5));
        if (n === 0) { B[o] = l; B[o + 1] = h; } else { B[o] = (l << n) | (h >>> (32 - n)); B[o + 1] = (h << n) | (l >>> (32 - n)); }
      }
      for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
        const i = 2 * (x + 5 * y), j = 2 * ((x + 1) % 5 + 5 * y), k = 2 * ((x + 2) % 5 + 5 * y);
        A[i] = B[i] ^ (~B[j] & B[k]); A[i + 1] = B[i + 1] ^ (~B[j + 1] & B[k + 1]);
      }
      A[0] ^= KRC[2 * r]; A[1] ^= KRC[2 * r + 1];
    }
  }
  class Keccak {
    /** outLen bytes, domain padding byte (0x06 = SHA-3, 0x01 = original Keccak, 0x1f = SHAKE) */
    constructor(outLen, dom, name) { this.outLen = outLen; this.dom = dom; this.rate = 200 - 2 * outLen; this.blockSize = this.rate; this.s = new Int32Array(50); this.buf = new Uint8Array(this.rate); this.bl = 0; this.name = name; }
    _abs(d, o) { const s = this.s; for (let j = 0; j < this.rate; j++) s[(j >> 2)] ^= d[o + j] << (8 * (j & 3)); keccakF(s); }
    update(d) {
      const r = this.rate; let i = 0, n = d.length;
      if (this.bl) { const t = Math.min(r - this.bl, n); this.buf.set(d.subarray(0, t), this.bl); this.bl += t; i = t; if (this.bl === r) { this._abs(this.buf, 0); this.bl = 0; } }
      for (; i + r <= n; i += r) this._abs(d, i);
      if (i < n) { this.buf.set(d.subarray(i), 0); this.bl = n - i; }
      return this;
    }
    clone() { const c = new Keccak(this.outLen, this.dom, this.name); c.s = this.s.slice(); c.buf = this.buf.slice(); c.bl = this.bl; return c; }
    finish() {
      const r = this.rate, p = new Uint8Array(r); p.set(this.buf.subarray(0, this.bl)); p[this.bl] ^= this.dom; p[r - 1] ^= 0x80; this._abs(p, 0);
      const o = new Uint8Array(this.outLen); for (let i = 0; i < this.outLen; i++) o[i] = this.s[i >> 2] >>> (8 * (i & 3)); return o;
    }
    digest() { return this.clone().finish(); }
  }

  // ---------- BLAKE2b
  const SIGMA = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3], [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
    [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9], [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
    [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0]];
  class Blake2b {
    constructor(outLen, key) {
      this.outLen = outLen || 64; this.blockSize = 128; this.name = 'BLAKE2b-' + this.outLen * 8;
      this.h = IVLE.slice(); this.h[0] ^= 0x01010000 ^ ((key ? key.length : 0) << 8) ^ this.outLen;
      this.buf = new Uint8Array(128); this.bl = 0; this.t = 0; this.v = new Int32Array(32); this.m = new Int32Array(32);
      if (key && key.length) { this.update(U.concat(key, new Uint8Array(128 - key.length))); }
    }
    clone() { const c = new Blake2b(this.outLen); c.h = this.h.slice(); c.buf = this.buf.slice(); c.bl = this.bl; c.t = this.t; return c; }
    update(d) {
      let i = 0; const n = d.length;
      while (i < n) {
        if (this.bl === 128) { this.t += 128; this._c(this.buf, 0, false); this.bl = 0; }
        const t = Math.min(128 - this.bl, n - i); this.buf.set(d.subarray(i, i + t), this.bl); this.bl += t; i += t;
      }
      return this;
    }
    finish() { this.t += this.bl; this.buf.fill(0, this.bl); this._c(this.buf, 0, true); const o = new Uint8Array(this.outLen); for (let i = 0; i < this.outLen; i++) o[i] = this.h[i >> 2] >>> (8 * (i & 3)); return o; }
    digest() { return this.clone().finish(); }
    _c(d, o, last) {
      const v = this.v, m = this.m, h = this.h;
      for (let i = 0; i < 32; i++, o += 4) m[i] = d[o] | d[o + 1] << 8 | d[o + 2] << 16 | d[o + 3] << 24;   // m[2i] = low word, m[2i+1] = high word
      for (let i = 0; i < 16; i++) v[i] = h[i];
      for (let i = 0; i < 16; i++) v[16 + i] = IVLE[i];
      v[24] ^= this.t % 4294967296 | 0; v[25] ^= Math.floor(this.t / 4294967296) | 0;                      // v12 = IV4 ^ t (low 64 bits)
      if (last) { v[28] ^= -1; v[29] ^= -1; }
      const G = (a, b, c, d2, xi, yi) => {
        let al = v[2 * a], ah = v[2 * a + 1], bl = v[2 * b], bh = v[2 * b + 1], cl = v[2 * c], ch = v[2 * c + 1], dl = v[2 * d2], dh = v[2 * d2 + 1], l, t;
        l = (al >>> 0) + (bl >>> 0) + (m[2 * xi] >>> 0); ah = (ah + bh + m[2 * xi + 1] + Math.floor(l / 4294967296)) | 0; al = l | 0;
        t = dl ^ al; dl = dh ^ ah; dh = t;                                                                           // rotr 32
        l = (cl >>> 0) + (dl >>> 0); ch = (ch + dh + Math.floor(l / 4294967296)) | 0; cl = l | 0;
        t = bl ^ cl; const t2 = bh ^ ch; bl = (t >>> 24) | (t2 << 8); bh = (t2 >>> 24) | (t << 8);                  // rotr 24
        l = (al >>> 0) + (bl >>> 0) + (m[2 * yi] >>> 0); ah = (ah + bh + m[2 * yi + 1] + Math.floor(l / 4294967296)) | 0; al = l | 0;
        t = dl ^ al; const t3 = dh ^ ah; dl = (t >>> 16) | (t3 << 16); dh = (t3 >>> 16) | (t << 16);                  // rotr 16
        l = (cl >>> 0) + (dl >>> 0); ch = (ch + dh + Math.floor(l / 4294967296)) | 0; cl = l | 0;
        t = bl ^ cl; const t4 = bh ^ ch; bl = (t << 1) | (t4 >>> 31); bh = (t4 << 1) | (t >>> 31);                    // rotr 63 = rotl 1
        v[2 * a] = al; v[2 * a + 1] = ah; v[2 * b] = bl; v[2 * b + 1] = bh; v[2 * c] = cl; v[2 * c + 1] = ch; v[2 * d2] = dl; v[2 * d2 + 1] = dh;
      };
      for (let r = 0; r < 12; r++) {
        const s = SIGMA[r % 10];
        G(0, 4, 8, 12, s[0], s[1]); G(1, 5, 9, 13, s[2], s[3]); G(2, 6, 10, 14, s[4], s[5]); G(3, 7, 11, 15, s[6], s[7]);
        G(0, 5, 10, 15, s[8], s[9]); G(1, 6, 11, 12, s[10], s[11]); G(2, 7, 8, 13, s[12], s[13]); G(3, 4, 9, 14, s[14], s[15]);
      }
      for (let i = 0; i < 16; i++) h[i] ^= v[i] ^ v[i + 16];
    }
  }
  // Blake2b keeps its state as little-endian (lo, hi) lanes; the shared IV table is stored (hi, lo). Swap once.
  const IVLE = new Int32Array(16); for (let i = 0; i < 8; i++) { IVLE[2 * i] = IV512[2 * i + 1]; IVLE[2 * i + 1] = IV512[2 * i]; }

  const ALGS = {
    md5: () => new MD5(), sha1: () => new SHA1(), sha224: () => new SHA256(true), sha256: () => new SHA256(false), sha384: () => new SHA512(true), sha512: () => new SHA512(false),
    'sha3-224': () => new Keccak(28, 6, 'SHA3-224'), 'sha3-256': () => new Keccak(32, 6, 'SHA3-256'), 'sha3-384': () => new Keccak(48, 6, 'SHA3-384'), 'sha3-512': () => new Keccak(64, 6, 'SHA3-512'),
    keccak256: () => new Keccak(32, 1, 'Keccak-256'), blake2b512: () => new Blake2b(64), blake2b256: () => new Blake2b(32),
  };
  const BROKEN = { md5: 'collisions are cheap (2004); never use for integrity or signatures', sha1: 'practical collisions (SHAttered, 2017); legacy only' };
  const hash = (name, data) => ALGS[name]().update(data).finish();
  const create = (name) => ALGS[name]();

  // ---------- HMAC, HKDF, PBKDF2
  class HMAC {
    constructor(name, key) {
      const mk = typeof name === 'function' ? name : ALGS[name], a = mk(), bs = a.blockSize;
      if (key.length > bs) key = mk().update(key).finish();
      const ip = new Uint8Array(bs), op = new Uint8Array(bs); ip.fill(0x36); op.fill(0x5c);
      for (let i = 0; i < key.length; i++) { ip[i] ^= key[i]; op[i] ^= key[i]; }
      this.inner = mk().update(ip); this.outer = mk().update(op); this.outLen = a.outLen;
    }
    update(d) { this.inner.update(d); return this; }
    digest() { const i = this.inner.digest(); return this.outer.clone().update(i).finish(); }
    finish() { const i = this.inner.finish(); return this.outer.update(i).finish(); }
    clone() { const c = Object.create(HMAC.prototype); c.inner = this.inner.clone(); c.outer = this.outer.clone(); c.outLen = this.outLen; return c; }
  }
  const hmac = (name, key, data) => new HMAC(name, key).update(data).finish();
  function hkdfExtract(name, salt, ikm) { const L = ALGS[name]().outLen; return hmac(name, salt && salt.length ? salt : new Uint8Array(L), ikm); }
  function hkdfExpand(name, prk, info, len) {
    const L = ALGS[name]().outLen; if (len > 255 * L) throw new Error('HKDF: output too long');
    const out = new Uint8Array(len); let t = new Uint8Array(0), p = 0;
    for (let i = 1; p < len; i++) { t = hmac(name, prk, U.concat(t, info || new Uint8Array(0), new Uint8Array([i]))); out.set(t.subarray(0, Math.min(L, len - p)), p); p += L; }
    return out;
  }
  const hkdf = (name, ikm, salt, info, len) => hkdfExpand(name, hkdfExtract(name, salt, ikm), info, len);
  function pbkdf2(name, password, salt, iterations, keyLen) {
    const base = new HMAC(name, password), L = base.outLen, out = new Uint8Array(keyLen);
    for (let blk = 1, p = 0; p < keyLen; blk++, p += L) {
      let u = base.clone().update(U.concat(salt, new Uint8Array([blk >>> 24, (blk >>> 16) & 255, (blk >>> 8) & 255, blk & 255]))).finish(); const t = u.slice();
      for (let i = 1; i < iterations; i++) { u = base.clone().update(u).finish(); for (let k = 0; k < L; k++) t[k] ^= u[k]; }
      out.set(t.subarray(0, Math.min(L, keyLen - p)), p);
    }
    return out;
  }

  /** SHA-256 compression of one 64-byte block with every intermediate value kept, for the round visualiser. */
  function sha256Trace(block, hin) {
    const w = new Int32Array(64), H0 = hin ? Int32Array.from(hin) : IV256.slice();
    for (let t = 0; t < 16; t++) w[t] = block[4 * t] << 24 | block[4 * t + 1] << 16 | block[4 * t + 2] << 8 | block[4 * t + 3];
    for (let t = 16; t < 64; t++) { const x = w[t - 15], y = w[t - 2]; w[t] = (w[t - 16] + (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) + w[t - 7] + (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10))) | 0; }
    let [a, b, c, d, e, f, g, h] = H0; const rounds = [];
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25), ch = (e & f) ^ (~e & g), t1 = (h + S1 + ch + K256[t] + w[t]) | 0, S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22), maj = (a & b) ^ (a & c) ^ (b & c), t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      rounds.push({ t, a: a >>> 0, b: b >>> 0, c: c >>> 0, d: d >>> 0, e: e >>> 0, f: f >>> 0, g: g >>> 0, h: h >>> 0, t1: t1 >>> 0, t2: t2 >>> 0, S1: S1 >>> 0, S0: S0 >>> 0, ch: ch >>> 0, maj: maj >>> 0, k: K256[t] >>> 0, w: w[t] >>> 0 });
    }
    const fin = [a, b, c, d, e, f, g, h].map((x, i) => (x + H0[i]) | 0);
    return { w: Array.from(w, (x) => x >>> 0), rounds, h0: Array.from(H0, (x) => x >>> 0), out: fin.map((x) => x >>> 0) };
  }
  /** Pad a short message into 64-byte SHA-256 blocks, as the hash does. */
  function sha256Pad(msg) {
    const n = msg.length, tot = ((n + 9 + 63) >> 6) << 6, p = new Uint8Array(tot); p.set(msg); p[n] = 0x80;
    const bits = n * 8; for (let k = 0; k < 4; k++) p[tot - 1 - k] = (bits >>> (8 * k)) & 255; return p;
  }
  return { MD5, SHA1, SHA256, SHA512, Keccak, Blake2b, HMAC, ALGS, BROKEN, hash, create, hmac, hkdf, hkdfExtract, hkdfExpand, pbkdf2, sha256Trace, sha256Pad, K256, IV256, KRC };
});
