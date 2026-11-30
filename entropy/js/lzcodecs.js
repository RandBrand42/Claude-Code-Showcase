/* ENTROPY - lzcodecs.js : LZW (variable-width codes, 9 to 12 bits, clear code on a full table) and an LZ4-style byte coder
   (the real LZ4 block format plus a length prefix). UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./arith.js'));
  else { root.En = root.En || {}; root.En.lzcodecs = factory(root.En.arith); }
})(typeof self !== 'undefined' ? self : this, function (A) {
  'use strict';
  const CLEAR = 256, EOF = 257, FIRST = 258, MAXCODE = 4096;
  const bitsFor = (next) => Math.max(9, 32 - Math.clz32(next));      // width = bits needed to name any code the other side can already know

  function lzwCompress(data) {
    const w = new A.Bytes(64); A.putVarint(w, data.length);
    let acc = 0, nb = 0; const put = (code, width) => { acc |= code << nb; nb += width; while (nb >= 8) { w.put(acc & 255); acc >>>= 8; nb -= 8; } };
    const HS = 1 << 14, keys = new Int32Array(HS), vals = new Int32Array(HS); let next = FIRST;
    const reset = () => { keys.fill(-1); next = FIRST; }; reset();
    const find = (k) => { let h = Math.imul(k, 0x9E3779B1) >>> 18; while (keys[h] !== -1) { if (keys[h] === k) return vals[h]; h = (h + 1) & (HS - 1); } return -1; };
    const add = (k, v) => { let h = Math.imul(k, 0x9E3779B1) >>> 18; while (keys[h] !== -1) h = (h + 1) & (HS - 1); keys[h] = k; vals[h] = v; };
    if (data.length) {
      let cur = data[0];
      for (let i = 1; i < data.length; i++) {
        const c = data[i], k = (cur << 8) | c, f = find(k);
        if (f >= 0) { cur = f; continue; }
        put(cur, bitsFor(next - 1)); add(k, next++); cur = c;
        if (next === MAXCODE) { put(CLEAR, bitsFor(next - 1)); reset(); }
      }
      put(cur, bitsFor(next - 1));
      put(EOF, bitsFor(next));
    } else put(EOF, 9);
    if (nb) w.put(acc & 255);
    return w.out();
  }
  function lzwDecompress(src, maxOut) {
    const pos = { p: 0 }, n = A.getVarint(src, pos); if (n > (maxOut || 1 << 28)) throw new Error('declared size too large');
    const out = new Uint8Array(n); let o = 0, p = pos.p, acc = 0, nb = 0;
    const prefix = new Int32Array(MAXCODE), suffix = new Uint8Array(MAXCODE), length = new Int32Array(MAXCODE);
    for (let i = 0; i < 256; i++) { suffix[i] = i; length[i] = 1; }
    let next = FIRST, prev = -1;
    const expand = (code) => { const len = length[code]; if (o + len > n) throw new Error('output exceeds declared size'); let q = o + len - 1, c = code; for (let k = 0; k < len; k++) { out[q--] = suffix[c]; c = prefix[c]; } const first = out[o]; o += len; return first; };
    for (;;) {
      const width = prev < 0 ? 9 : bitsFor(next);
      while (nb < width) { if (p >= src.length) throw new Error('truncated LZW stream'); acc |= src[p++] << nb; nb += 8; }
      const code = acc & ((1 << width) - 1); acc >>>= width; nb -= width;
      if (code === EOF) break;
      if (code === CLEAR) { next = FIRST; prev = -1; continue; }
      if (prev < 0) { if (code >= 256) throw new Error('bad first code'); if (o >= n) throw new Error('output exceeds declared size'); out[o++] = code; prev = code; continue; }
      if (next >= MAXCODE) throw new Error('LZW dictionary overflow');
      let first;
      if (code < next) first = expand(code);
      else if (code === next) { let c = prev; while (c >= 256) c = prefix[c]; first = c; prefix[next] = prev; suffix[next] = first; length[next] = length[prev] + 1; expand(code); next++; prev = code; continue; }
      else throw new Error('bad LZW code');
      prefix[next] = prev; suffix[next] = first; length[next] = length[prev] + 1; next++; prev = code;
    }
    if (o !== n) throw new Error('LZW length mismatch');
    return out;
  }

  // ---------------- LZ4 block format
  function lz4Compress(src) {
    const w = new A.Bytes(src.length / 2 + 64); A.putVarint(w, src.length);
    const n = src.length, table = new Int32Array(1 << 16).fill(-1), rd = (i) => (src[i] | src[i + 1] << 8 | src[i + 2] << 16 | src[i + 3] << 24);
    const len = (x) => { while (x >= 255) { w.put(255); x -= 255; } w.put(x); };
    let anchor = 0, ip = 0, miss = 0;
    const mflimit = n - 12, mlimit = n - 5;
    while (ip < mflimit) {
      const seq = rd(ip), h = Math.imul(seq, 0x9E3779B1) >>> 16, ref = table[h]; table[h] = ip;
      if (ref >= 0 && ip - ref <= 65535 && rd(ref) === seq) {
        miss = 0; let ml = 4; while (ip + ml < mlimit && src[ref + ml] === src[ip + ml]) ml++;
        const ll = ip - anchor; w.put((Math.min(ll, 15) << 4) | Math.min(ml - 4, 15)); if (ll >= 15) len(ll - 15);
        for (let k = anchor; k < ip; k++) w.put(src[k]);
        w.put((ip - ref) & 255); w.put((ip - ref) >> 8); if (ml - 4 >= 15) len(ml - 4 - 15);
        ip += ml; anchor = ip; if (ip - 2 >= 0 && ip - 2 < mflimit) table[Math.imul(rd(ip - 2), 0x9E3779B1) >>> 16] = ip - 2;
      } else { ip += 1 + (miss++ >> 5); }
    }
    const ll = n - anchor; w.put(Math.min(ll, 15) << 4); if (ll >= 15) len(ll - 15); for (let k = anchor; k < n; k++) w.put(src[k]);
    return w.out();
  }
  function lz4Decompress(src, maxOut) {
    const pos = { p: 0 }, n = A.getVarint(src, pos); if (n > (maxOut || 1 << 28)) throw new Error('declared size too large');
    const out = new Uint8Array(n); let ip = pos.p, op = 0;
    const ext = () => { let x = 0, b; do { if (ip >= src.length) throw new Error('truncated LZ4 stream'); b = src[ip++]; x += b; if (x > n + 255) throw new Error('bad LZ4 length'); } while (b === 255); return x; };
    while (op < n || ip < src.length) {
      if (ip >= src.length) throw new Error('truncated LZ4 stream');
      const token = src[ip++]; let ll = token >> 4; if (ll === 15) ll += ext();
      if (ip + ll > src.length || op + ll > n) throw new Error('literal run out of bounds');
      out.set(src.subarray(ip, ip + ll), op); ip += ll; op += ll;
      if (ip >= src.length) break;
      if (ip + 2 > src.length) throw new Error('truncated LZ4 stream');
      const off = src[ip] | src[ip + 1] << 8; ip += 2;
      if (off === 0 || off > op) throw new Error('bad LZ4 offset');
      let ml = token & 15; if (ml === 15) ml += ext(); ml += 4;
      if (op + ml > n) throw new Error('match out of bounds');
      for (let k = 0; k < ml; k++, op++) out[op] = out[op - off];
    }
    if (op !== n) throw new Error('LZ4 length mismatch');
    return out;
  }
  return { lzwCompress, lzwDecompress, lz4Compress, lz4Decompress };
});
