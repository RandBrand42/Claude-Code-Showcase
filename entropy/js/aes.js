/* ENTROPY - aes.js : the AES block cipher (128/192/256-bit keys) with ECB, CBC, CTR and GCM (GHASH with 8-bit tables).
   Two implementations of the same cipher live here on purpose: fast T-table code for the modes, and a byte-by-byte version that
   exposes SubBytes / ShiftRows / MixColumns / AddRoundKey for the visualiser. The tests prove they agree with each other and with node.
   EDUCATIONAL: table lookups are not constant-time (cache-timing leaks). Use WebCrypto for real data. UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.En = root.En || {}; root.En.aes = factory(root.En.util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';
  // ---- tables, computed (not typed in)
  const SBOX = new Uint8Array(256), INV = new Uint8Array(256);
  { let p = 1, q = 1;
    do {
      p = (p ^ (p << 1) ^ (p & 0x80 ? 0x11b : 0)) & 255;                       // p *= 3 in GF(2^8)
      q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 255; if (q & 0x80) q ^= 0x09;  // q /= 3
      const x = q ^ ((q << 1) | (q >> 7)) ^ ((q << 2) | (q >> 6)) ^ ((q << 3) | (q >> 5)) ^ ((q << 4) | (q >> 4));
      SBOX[p] = (x ^ 0x63) & 255;
    } while (p !== 1);
    SBOX[0] = 0x63; for (let i = 0; i < 256; i++) INV[SBOX[i]] = i; }
  const xt = (a) => ((a << 1) ^ (a & 0x80 ? 0x11b : 0)) & 255;
  function gmul(a, b) { let r = 0; while (b) { if (b & 1) r ^= a; a = xt(a); b >>= 1; } return r; }
  const Te = [new Int32Array(256), new Int32Array(256), new Int32Array(256), new Int32Array(256)], Td = [new Int32Array(256), new Int32Array(256), new Int32Array(256), new Int32Array(256)];
  for (let x = 0; x < 256; x++) {
    const s = SBOX[x], t = (xt(s) << 24) | (s << 16) | (s << 8) | (xt(s) ^ s), si = INV[x], u = (gmul(si, 14) << 24) | (gmul(si, 9) << 16) | (gmul(si, 13) << 8) | gmul(si, 11);
    for (let k = 0; k < 4; k++) { Te[k][x] = (t >>> (8 * k)) | (t << (32 - 8 * k)); Td[k][x] = (u >>> (8 * k)) | (u << (32 - 8 * k)); }
  }
  const RCON = [0, 1, 2, 4, 8, 16, 32, 64, 128, 27, 54];
  const sub = (w) => (SBOX[w >>> 24] << 24) | (SBOX[(w >>> 16) & 255] << 16) | (SBOX[(w >>> 8) & 255] << 8) | SBOX[w & 255];
  const ld = (b, o) => (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
  const st = (b, o, w) => { b[o] = w >>> 24; b[o + 1] = w >>> 16; b[o + 2] = w >>> 8; b[o + 3] = w; };

  class AES {
    constructor(key) {
      const nk = key.length >> 2; if (![4, 6, 8].includes(nk) || key.length & 3) throw new Error('AES key must be 16, 24 or 32 bytes');
      this.nr = nk + 6; const n = 4 * (this.nr + 1), w = new Int32Array(n);
      for (let i = 0; i < nk; i++) w[i] = ld(key, 4 * i);
      for (let i = nk; i < n; i++) { let t = w[i - 1]; if (i % nk === 0) t = sub((t << 8) | (t >>> 24)) ^ (RCON[i / nk] << 24); else if (nk > 6 && i % nk === 4) t = sub(t); w[i] = w[i - nk] ^ t; }
      this.rk = w; const d = new Int32Array(n);
      for (let r = 0; r <= this.nr; r++) for (let j = 0; j < 4; j++) {
        const x = w[4 * (this.nr - r) + j];
        d[4 * r + j] = r === 0 || r === this.nr ? x : Td[0][SBOX[x >>> 24]] ^ Td[1][SBOX[(x >>> 16) & 255]] ^ Td[2][SBOX[(x >>> 8) & 255]] ^ Td[3][SBOX[x & 255]];
      }
      this.dk = d; this.o = new Int32Array(4);
    }
    /** Encrypt four big-endian words; result in this.o. */
    encWords(a, b, c, d) {
      const rk = this.rk, nr = this.nr, T0 = Te[0], T1 = Te[1], T2 = Te[2], T3 = Te[3];
      let s0 = a ^ rk[0], s1 = b ^ rk[1], s2 = c ^ rk[2], s3 = d ^ rk[3], t0, t1, t2, t3, k = 4;
      for (let r = 1; r < nr; r++, k += 4) {
        t0 = T0[s0 >>> 24] ^ T1[(s1 >>> 16) & 255] ^ T2[(s2 >>> 8) & 255] ^ T3[s3 & 255] ^ rk[k];
        t1 = T0[s1 >>> 24] ^ T1[(s2 >>> 16) & 255] ^ T2[(s3 >>> 8) & 255] ^ T3[s0 & 255] ^ rk[k + 1];
        t2 = T0[s2 >>> 24] ^ T1[(s3 >>> 16) & 255] ^ T2[(s0 >>> 8) & 255] ^ T3[s1 & 255] ^ rk[k + 2];
        t3 = T0[s3 >>> 24] ^ T1[(s0 >>> 16) & 255] ^ T2[(s1 >>> 8) & 255] ^ T3[s2 & 255] ^ rk[k + 3];
        s0 = t0; s1 = t1; s2 = t2; s3 = t3;
      }
      const o = this.o;
      o[0] = ((SBOX[s0 >>> 24] << 24) | (SBOX[(s1 >>> 16) & 255] << 16) | (SBOX[(s2 >>> 8) & 255] << 8) | SBOX[s3 & 255]) ^ rk[k];
      o[1] = ((SBOX[s1 >>> 24] << 24) | (SBOX[(s2 >>> 16) & 255] << 16) | (SBOX[(s3 >>> 8) & 255] << 8) | SBOX[s0 & 255]) ^ rk[k + 1];
      o[2] = ((SBOX[s2 >>> 24] << 24) | (SBOX[(s3 >>> 16) & 255] << 16) | (SBOX[(s0 >>> 8) & 255] << 8) | SBOX[s1 & 255]) ^ rk[k + 2];
      o[3] = ((SBOX[s3 >>> 24] << 24) | (SBOX[(s0 >>> 16) & 255] << 16) | (SBOX[(s1 >>> 8) & 255] << 8) | SBOX[s2 & 255]) ^ rk[k + 3];
    }
    decWords(a, b, c, d) {
      const rk = this.dk, nr = this.nr, T0 = Td[0], T1 = Td[1], T2 = Td[2], T3 = Td[3];
      let s0 = a ^ rk[0], s1 = b ^ rk[1], s2 = c ^ rk[2], s3 = d ^ rk[3], t0, t1, t2, t3, k = 4;
      for (let r = 1; r < nr; r++, k += 4) {
        t0 = T0[s0 >>> 24] ^ T1[(s3 >>> 16) & 255] ^ T2[(s2 >>> 8) & 255] ^ T3[s1 & 255] ^ rk[k];
        t1 = T0[s1 >>> 24] ^ T1[(s0 >>> 16) & 255] ^ T2[(s3 >>> 8) & 255] ^ T3[s2 & 255] ^ rk[k + 1];
        t2 = T0[s2 >>> 24] ^ T1[(s1 >>> 16) & 255] ^ T2[(s0 >>> 8) & 255] ^ T3[s3 & 255] ^ rk[k + 2];
        t3 = T0[s3 >>> 24] ^ T1[(s2 >>> 16) & 255] ^ T2[(s1 >>> 8) & 255] ^ T3[s0 & 255] ^ rk[k + 3];
        s0 = t0; s1 = t1; s2 = t2; s3 = t3;
      }
      const o = this.o;
      o[0] = ((INV[s0 >>> 24] << 24) | (INV[(s3 >>> 16) & 255] << 16) | (INV[(s2 >>> 8) & 255] << 8) | INV[s1 & 255]) ^ rk[k];
      o[1] = ((INV[s1 >>> 24] << 24) | (INV[(s0 >>> 16) & 255] << 16) | (INV[(s3 >>> 8) & 255] << 8) | INV[s2 & 255]) ^ rk[k + 1];
      o[2] = ((INV[s2 >>> 24] << 24) | (INV[(s1 >>> 16) & 255] << 16) | (INV[(s0 >>> 8) & 255] << 8) | INV[s3 & 255]) ^ rk[k + 2];
      o[3] = ((INV[s3 >>> 24] << 24) | (INV[(s2 >>> 16) & 255] << 16) | (INV[(s1 >>> 8) & 255] << 8) | INV[s0 & 255]) ^ rk[k + 3];
    }
    encryptBlock(i, io, o, oo) { this.encWords(ld(i, io), ld(i, io + 4), ld(i, io + 8), ld(i, io + 12)); const x = this.o; st(o, oo, x[0]); st(o, oo + 4, x[1]); st(o, oo + 8, x[2]); st(o, oo + 12, x[3]); }
    decryptBlock(i, io, o, oo) { this.decWords(ld(i, io), ld(i, io + 4), ld(i, io + 8), ld(i, io + 12)); const x = this.o; st(o, oo, x[0]); st(o, oo + 4, x[1]); st(o, oo + 8, x[2]); st(o, oo + 12, x[3]); }
  }

  // ---- the visible, byte-level cipher (for the state-matrix stepper). State is column-major: s[r + 4c].
  const bytesOfWord = (w) => [w >>> 24, (w >>> 16) & 255, (w >>> 8) & 255, w & 255];
  function roundKeyBytes(aes, r) { const o = new Uint8Array(16); for (let c = 0; c < 4; c++) { const b = bytesOfWord(aes.rk[4 * r + c]); for (let k = 0; k < 4; k++) o[4 * c + k] = b[k]; } return o; }
  const subBytes = (s) => s.map((x) => SBOX[x]);
  function shiftRows(s) { const o = new Uint8Array(16); for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[r + 4 * c] = s[r + 4 * ((c + r) % 4)]; return o; }
  function mixColumns(s) {
    const o = new Uint8Array(16);
    for (let c = 0; c < 4; c++) { const a0 = s[4 * c], a1 = s[4 * c + 1], a2 = s[4 * c + 2], a3 = s[4 * c + 3];
      o[4 * c] = xt(a0) ^ (xt(a1) ^ a1) ^ a2 ^ a3; o[4 * c + 1] = a0 ^ xt(a1) ^ (xt(a2) ^ a2) ^ a3; o[4 * c + 2] = a0 ^ a1 ^ xt(a2) ^ (xt(a3) ^ a3); o[4 * c + 3] = (xt(a0) ^ a0) ^ a1 ^ a2 ^ xt(a3); }
    return o;
  }
  const addRoundKey = (s, k) => s.map((x, i) => x ^ k[i]);
  /** Every intermediate state of one block encryption: [{round, op, state, key?}], ending with the ciphertext. */
  function trace(key, block) {
    const a = new AES(key), steps = []; let s = Uint8Array.from(block);
    steps.push({ round: 0, op: 'input', state: s });
    let k = roundKeyBytes(a, 0); s = addRoundKey(s, k); steps.push({ round: 0, op: 'AddRoundKey', state: s, key: k });
    for (let r = 1; r <= a.nr; r++) {
      s = subBytes(s); steps.push({ round: r, op: 'SubBytes', state: s });
      s = shiftRows(s); steps.push({ round: r, op: 'ShiftRows', state: s });
      if (r < a.nr) { s = mixColumns(s); steps.push({ round: r, op: 'MixColumns', state: s }); }
      k = roundKeyBytes(a, r); s = addRoundKey(s, k); steps.push({ round: r, op: 'AddRoundKey', state: s, key: k });
    }
    return steps;
  }

  // ---- modes
  function pkcs7(data) { const n = 16 - (data.length & 15), o = new Uint8Array(data.length + n); o.set(data); o.fill(n, data.length); return o; }
  function unpkcs7(d) {
    if (!d.length || d.length & 15) throw new Error('bad padding'); const n = d[d.length - 1]; if (n < 1 || n > 16) throw new Error('bad padding');
    let bad = 0; for (let i = 0; i < n; i++) bad |= d[d.length - 1 - i] ^ n; if (bad) throw new Error('bad padding'); return d.subarray(0, d.length - n);
  }
  function ecb(key, data, decrypt, pad) {
    const a = new AES(key); let inp = data;
    if (!decrypt && pad !== false) inp = pkcs7(data);
    if (inp.length & 15) throw new Error('ECB needs whole blocks');
    const out = new Uint8Array(inp.length);
    for (let i = 0; i < inp.length; i += 16) decrypt ? a.decryptBlock(inp, i, out, i) : a.encryptBlock(inp, i, out, i);
    return decrypt && pad !== false ? unpkcs7(out) : out;
  }
  function cbcEncrypt(key, iv, data, pad) {
    const a = new AES(key), inp = pad === false ? data : pkcs7(data); if (inp.length & 15) throw new Error('CBC needs whole blocks');
    const out = new Uint8Array(inp.length); let p0 = ld(iv, 0), p1 = ld(iv, 4), p2 = ld(iv, 8), p3 = ld(iv, 12);
    for (let i = 0; i < inp.length; i += 16) {
      a.encWords(ld(inp, i) ^ p0, ld(inp, i + 4) ^ p1, ld(inp, i + 8) ^ p2, ld(inp, i + 12) ^ p3);
      p0 = a.o[0]; p1 = a.o[1]; p2 = a.o[2]; p3 = a.o[3]; st(out, i, p0); st(out, i + 4, p1); st(out, i + 8, p2); st(out, i + 12, p3);
    }
    return out;
  }
  function cbcDecrypt(key, iv, data, pad) {
    if (data.length & 15) throw new Error('CBC ciphertext must be whole blocks');
    const a = new AES(key), out = new Uint8Array(data.length); let p0 = ld(iv, 0), p1 = ld(iv, 4), p2 = ld(iv, 8), p3 = ld(iv, 12);
    for (let i = 0; i < data.length; i += 16) {
      const c0 = ld(data, i), c1 = ld(data, i + 4), c2 = ld(data, i + 8), c3 = ld(data, i + 12);
      a.decWords(c0, c1, c2, c3); st(out, i, a.o[0] ^ p0); st(out, i + 4, a.o[1] ^ p1); st(out, i + 8, a.o[2] ^ p2); st(out, i + 12, a.o[3] ^ p3); p0 = c0; p1 = c1; p2 = c2; p3 = c3;
    }
    return pad === false ? out : unpkcs7(out);
  }
  /** CTR with a 128-bit big-endian counter block (same convention as node's aes-*-ctr). Encrypt = decrypt. */
  function ctr(key, iv, data) {
    const a = new AES(key), out = new Uint8Array(data.length); let c0 = ld(iv, 0), c1 = ld(iv, 4), c2 = ld(iv, 8), c3 = ld(iv, 12);
    for (let i = 0; i < data.length; i += 16) {
      a.encWords(c0, c1, c2, c3); const o = a.o, n = Math.min(16, data.length - i);
      for (let k = 0; k < n; k++) out[i + k] = data[i + k] ^ (o[k >> 2] >>> (24 - 8 * (k & 3)));
      c3 = (c3 + 1) | 0; if (c3 === 0) { c2 = (c2 + 1) | 0; if (c2 === 0) { c1 = (c1 + 1) | 0; if (c1 === 0) c0 = (c0 + 1) | 0; } }
    }
    return out;
  }

  // ---- GCM
  class GHash {
    constructor(h) {
      let v0 = ld(h, 0), v1 = ld(h, 4), v2 = ld(h, 8), v3 = ld(h, 12); const V = new Int32Array(512);   // V_i = H * x^i for i = 0..127
      for (let i = 0; i < 128; i++) { V[4 * i] = v0; V[4 * i + 1] = v1; V[4 * i + 2] = v2; V[4 * i + 3] = v3; const lsb = v3 & 1; v3 = (v3 >>> 1) | (v2 << 31); v2 = (v2 >>> 1) | (v1 << 31); v1 = (v1 >>> 1) | (v0 << 31); v0 = v0 >>> 1; if (lsb) v0 ^= 0xe1000000; }
      const T = new Int32Array(16 * 256 * 4);
      for (let j = 0; j < 16; j++) for (let b = 1; b < 256; b++) {
        const low = b & -b, p = 31 - Math.clz32(low), i = 8 * j + (7 - p), prev = (j * 256 + (b ^ low)) * 4, cur = (j * 256 + b) * 4;
        for (let k = 0; k < 4; k++) T[cur + k] = T[prev + k] ^ V[4 * i + k];
      }
      this.T = T; this.y = new Int32Array(4);
    }
    mul() {
      const y = this.y, T = this.T; let z0 = 0, z1 = 0, z2 = 0, z3 = 0;
      for (let j = 0; j < 16; j++) { const b = (y[j >> 2] >>> (24 - 8 * (j & 3))) & 255, o = (j * 256 + b) * 4; z0 ^= T[o]; z1 ^= T[o + 1]; z2 ^= T[o + 2]; z3 ^= T[o + 3]; }
      y[0] = z0; y[1] = z1; y[2] = z2; y[3] = z3;
    }
    update(d) {
      const y = this.y;
      for (let i = 0; i < d.length; i += 16) {
        if (i + 16 <= d.length) { y[0] ^= ld(d, i); y[1] ^= ld(d, i + 4); y[2] ^= ld(d, i + 8); y[3] ^= ld(d, i + 12); }
        else { const t = new Uint8Array(16); t.set(d.subarray(i)); y[0] ^= ld(t, 0); y[1] ^= ld(t, 4); y[2] ^= ld(t, 8); y[3] ^= ld(t, 12); }
        this.mul();
      }
    }
    lengths(aadLen, ctLen) { const y = this.y, a = aadLen * 8, c = ctLen * 8; y[0] ^= Math.floor(a / 4294967296); y[1] ^= a | 0; y[2] ^= Math.floor(c / 4294967296); y[3] ^= c | 0; this.mul(); }
  }
  function gcmSetup(key, iv) {
    const a = new AES(key); a.encWords(0, 0, 0, 0); const h = new Uint8Array(16); for (let i = 0; i < 4; i++) st(h, 4 * i, a.o[i]);
    const g = new GHash(h); let j0;
    if (iv.length === 12) { j0 = new Int32Array([ld(iv, 0), ld(iv, 4), ld(iv, 8), 1]); }
    else { const gi = new GHash(h); gi.update(iv); gi.lengths(0, iv.length); j0 = Int32Array.from(gi.y); }
    return { a, g, j0 };
  }
  function gcmCrypt(a, j0, data) {
    const out = new Uint8Array(data.length); let c0 = j0[0], c1 = j0[1], c2 = j0[2], c3 = j0[3];
    for (let i = 0; i < data.length; i += 16) {
      c3 = (c3 + 1) | 0; a.encWords(c0, c1, c2, c3); const o = a.o, n = Math.min(16, data.length - i);
      for (let k = 0; k < n; k++) out[i + k] = data[i + k] ^ (o[k >> 2] >>> (24 - 8 * (k & 3)));
    }
    return out;
  }
  function gcmTag(s, aad, ct) {
    s.g.y.fill(0); s.g.update(aad); s.g.update(ct); s.g.lengths(aad.length, ct.length);
    s.a.encWords(s.j0[0], s.j0[1], s.j0[2], s.j0[3]); const tag = new Uint8Array(16); for (let i = 0; i < 4; i++) st(tag, 4 * i, s.g.y[i] ^ s.a.o[i]); return tag;
  }
  /** AES-GCM seal: returns {ct, tag}. Any IV length >= 1 (12 bytes is the normal choice; never reuse an IV with a key). */
  function gcmEncrypt(key, iv, pt, aad) { const s = gcmSetup(key, iv), ct = gcmCrypt(s.a, s.j0, pt); return { ct, tag: gcmTag(s, aad || new Uint8Array(0), ct) }; }
  /** AES-GCM open: returns the plaintext, or null if the tag does not verify (nothing is released then). */
  function gcmDecrypt(key, iv, ct, tag, aad) { const s = gcmSetup(key, iv), t = gcmTag(s, aad || new Uint8Array(0), ct); return U.ctEq(t, tag) ? gcmCrypt(s.a, s.j0, ct) : null; }

  return { AES, SBOX, INV, trace, subBytes, shiftRows, mixColumns, addRoundKey, roundKeyBytes, pkcs7, unpkcs7,
    ecbEncrypt: (k, d, pad) => ecb(k, d, false, pad), ecbDecrypt: (k, d, pad) => ecb(k, d, true, pad), cbcEncrypt, cbcDecrypt, ctr, gcmEncrypt, gcmDecrypt, GHash };
});
