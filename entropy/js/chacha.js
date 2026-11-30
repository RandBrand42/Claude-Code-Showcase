/* ENTROPY - chacha.js : ChaCha20, Poly1305 and the ChaCha20-Poly1305 AEAD (RFC 8439). Poly1305 uses ten 13-bit limbs in doubles
   (exact arithmetic below 2^53) and a BigInt for the final reduction. Educational, not constant-time. UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.En = root.En || {}; root.En.chacha = factory(root.En.util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';
  const rotl = (x, n) => (x << n) | (x >>> (32 - n));
  const le32 = (b, o) => b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24;

  /** One 64-byte keystream block into `out` (Uint8Array(64)). */
  function block(key, counter, nonce, out) {
    const s = new Int32Array(16), x = new Int32Array(16);
    s[0] = 0x61707865; s[1] = 0x3320646e; s[2] = 0x79622d32; s[3] = 0x6b206574;
    for (let i = 0; i < 8; i++) s[4 + i] = le32(key, 4 * i);
    s[12] = counter | 0; s[13] = le32(nonce, 0); s[14] = le32(nonce, 4); s[15] = le32(nonce, 8);
    x.set(s);
    const qr = (a, b, c, d) => {
      x[a] = (x[a] + x[b]) | 0; x[d] = rotl(x[d] ^ x[a], 16); x[c] = (x[c] + x[d]) | 0; x[b] = rotl(x[b] ^ x[c], 12);
      x[a] = (x[a] + x[b]) | 0; x[d] = rotl(x[d] ^ x[a], 8); x[c] = (x[c] + x[d]) | 0; x[b] = rotl(x[b] ^ x[c], 7);
    };
    for (let i = 0; i < 10; i++) { qr(0, 4, 8, 12); qr(1, 5, 9, 13); qr(2, 6, 10, 14); qr(3, 7, 11, 15); qr(0, 5, 10, 15); qr(1, 6, 11, 12); qr(2, 7, 8, 13); qr(3, 4, 9, 14); }
    for (let i = 0; i < 16; i++) { const v = (x[i] + s[i]) | 0; out[4 * i] = v; out[4 * i + 1] = v >>> 8; out[4 * i + 2] = v >>> 16; out[4 * i + 3] = v >>> 24; }
  }
  /** ChaCha20 stream cipher (IETF: 32-byte key, 12-byte nonce, 32-bit block counter). Encrypt = decrypt. */
  function chacha20(key, nonce, counter, data) {
    if (key.length !== 32 || nonce.length !== 12) throw new Error('ChaCha20 needs a 32-byte key and 12-byte nonce');
    const out = new Uint8Array(data.length), ks = new Uint8Array(64);
    for (let i = 0; i < data.length; i += 64, counter++) { block(key, counter, nonce, ks); const n = Math.min(64, data.length - i); for (let k = 0; k < n; k++) out[i + k] = data[i + k] ^ ks[k]; }
    return out;
  }

  class Poly1305 {
    constructor(key) {
      if (key.length !== 32) throw new Error('Poly1305 needs a 32-byte one-time key');
      const rb = Uint8Array.from(key.subarray(0, 16));
      rb[3] &= 15; rb[7] &= 15; rb[11] &= 15; rb[15] &= 15; rb[4] &= 252; rb[8] &= 252; rb[12] &= 252;
      const r = U.bytesToBigLE(rb); this.r = new Float64Array(10); for (let i = 0; i < 10; i++) this.r[i] = Number((r >> BigInt(13 * i)) & 0x1fffn);
      this.s = U.bytesToBigLE(key.subarray(16, 32)); this.h = new Float64Array(10); this.t = new Float64Array(10); this.d = new Float64Array(10);
      this.buf = new Uint8Array(16); this.bl = 0;
    }
    _block(m, o, hibit) {
      const w = new Int32Array(5); w[0] = le32(m, o); w[1] = le32(m, o + 4); w[2] = le32(m, o + 8); w[3] = le32(m, o + 12);
      const h = this.h, r = this.r, d = this.d;
      for (let i = 0; i < 10; i++) {
        const bit = 13 * i, wi = bit >> 5, sh = bit & 31; let v = w[wi] >>> sh; if (sh > 19 && wi < 3) v |= w[wi + 1] << (32 - sh);
        h[i] += (v & 0x1fff) + (i === 9 && hibit ? 2048 : 0);     // bit 128 sits at bit 11 of limb 9
      }
      for (let k = 0; k < 10; k++) {
        let s = 0;
        for (let i = 0; i <= k; i++) s += h[i] * r[k - i];
        for (let i = k + 1; i < 10; i++) s += 5 * h[i] * r[k + 10 - i];
        d[k] = s;
      }
      let c = 0;
      for (let i = 0; i < 10; i++) { const v = d[i] + c; c = Math.floor(v / 8192); h[i] = v - c * 8192; }
      h[0] += 5 * c; c = Math.floor(h[0] / 8192); h[0] -= c * 8192; h[1] += c;
    }
    update(m) {
      let i = 0; const n = m.length;
      if (this.bl) { const t = Math.min(16 - this.bl, n); this.buf.set(m.subarray(0, t), this.bl); this.bl += t; i = t; if (this.bl === 16) { this._block(this.buf, 0, true); this.bl = 0; } }
      for (; i + 16 <= n; i += 16) this._block(m, i, true);
      if (i < n) { this.buf.set(m.subarray(i), 0); this.bl = n - i; }
      return this;
    }
    finish() {
      if (this.bl) { const t = new Uint8Array(16); t.set(this.buf.subarray(0, this.bl)); t[this.bl] = 1; this._block(t, 0, false); }
      let acc = 0n; for (let i = 9; i >= 0; i--) acc = (acc << 13n) + BigInt(this.h[i]);
      const P = (1n << 130n) - 5n; acc = (acc % P + this.s) & ((1n << 128n) - 1n);
      return U.bigToBytesLE(acc, 16);
    }
  }
  const poly1305 = (key, msg) => new Poly1305(key).update(msg).finish();

  const pad16 = (n) => new Uint8Array((16 - (n & 15)) & 15);
  function le64(n) { const o = new Uint8Array(8); for (let i = 0; i < 8; i++) { o[i] = n % 256; n = Math.floor(n / 256); } return o; }
  function aeadTag(key, nonce, aad, ct) {
    const ks = new Uint8Array(64); block(key, 0, nonce, ks);
    return new Poly1305(ks.subarray(0, 32)).update(aad).update(pad16(aad.length)).update(ct).update(pad16(ct.length)).update(le64(aad.length)).update(le64(ct.length)).finish();
  }
  /** ChaCha20-Poly1305 seal: {ct, tag}. Never reuse a (key, nonce) pair. */
  function seal(key, nonce, pt, aad) { aad = aad || new Uint8Array(0); const ct = chacha20(key, nonce, 1, pt); return { ct, tag: aeadTag(key, nonce, aad, ct) }; }
  /** Open: plaintext or null if the tag fails (the ciphertext is not decrypted at all in that case). */
  function open(key, nonce, ct, tag, aad) { aad = aad || new Uint8Array(0); return U.ctEq(aeadTag(key, nonce, aad, ct), tag) ? chacha20(key, nonce, 1, ct) : null; }
  return { block, chacha20, Poly1305, poly1305, seal, open };
});
