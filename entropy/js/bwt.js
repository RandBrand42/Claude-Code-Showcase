/* ENTROPY - bwt.js : a bzip-style pipeline from scratch. Burrows-Wheeler transform (rotations sorted by prefix doubling with counting
   sorts, O(n log n)), move-to-front, zero-run coding with RUNA/RUNB, and an adaptive arithmetic coder over the result. UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./arith.js'));
  else { root.En = root.En || {}; root.En.bwt = factory(root.En.arith); }
})(typeof self !== 'undefined' ? self : this, function (A) {
  'use strict';
  /** Sorted order of all cyclic rotations of data (Int32Array of start offsets) by prefix doubling. */
  function sortRotations(data) {
    const n = data.length; let p = new Int32Array(n), c = new Int32Array(n), pn = new Int32Array(n), cn = new Int32Array(n);
    if (n <= 1) return p;
    const cnt = new Int32Array(Math.max(256, n) + 1);
    for (let i = 0; i < n; i++) cnt[data[i]]++;
    for (let i = 1; i < 256; i++) cnt[i] += cnt[i - 1];
    for (let i = n - 1; i >= 0; i--) p[--cnt[data[i]]] = i;
    let classes = 1; c[p[0]] = 0;
    for (let i = 1; i < n; i++) { if (data[p[i]] !== data[p[i - 1]]) classes++; c[p[i]] = classes - 1; }
    for (let h = 1; h < n && classes < n; h <<= 1) {
      for (let i = 0; i < n; i++) { let v = p[i] - h; if (v < 0) v += n; pn[i] = v; }
      cnt.fill(0, 0, classes);
      for (let i = 0; i < n; i++) cnt[c[pn[i]]]++;
      for (let i = 1; i < classes; i++) cnt[i] += cnt[i - 1];
      for (let i = n - 1; i >= 0; i--) p[--cnt[c[pn[i]]]] = pn[i];
      cn[p[0]] = 0; classes = 1;
      for (let i = 1; i < n; i++) {
        const a = p[i], b = p[i - 1], a2 = a + h >= n ? a + h - n : a + h, b2 = b + h >= n ? b + h - n : b + h;
        if (c[a] !== c[b] || c[a2] !== c[b2]) classes++;
        cn[a] = classes - 1;
      }
      const t = c; c = cn; cn = t;
    }
    return p;
  }
  /** BWT of data: {last, primary} where last[i] is the byte before rotation i and primary the row holding the original string. */
  function bwtEncode(data) {
    const n = data.length, p = sortRotations(data), last = new Uint8Array(n); let primary = 0;
    for (let i = 0; i < n; i++) { last[i] = data[p[i] === 0 ? n - 1 : p[i] - 1]; if (p[i] === 0) primary = i; }
    return { last, primary };
  }
  function bwtDecode(last, primary) {
    const n = last.length, out = new Uint8Array(n); if (!n) return out;
    if (primary < 0 || primary >= n) throw new Error('bad BWT index');
    const C = new Int32Array(257), occ = new Int32Array(n), seen = new Int32Array(256);
    for (let i = 0; i < n; i++) C[last[i] + 1]++;
    for (let i = 0; i < 256; i++) C[i + 1] += C[i];
    for (let i = 0; i < n; i++) occ[i] = seen[last[i]]++;
    let r = primary;
    for (let k = n - 1; k >= 0; k--) { out[k] = last[r]; r = C[last[r]] + occ[r]; }
    return out;
  }
  function mtfEncode(data) { const t = new Uint8Array(256), o = new Uint8Array(data.length); for (let i = 0; i < 256; i++) t[i] = i; for (let i = 0; i < data.length; i++) { const c = data[i]; let j = 0; while (t[j] !== c) j++; o[i] = j; for (; j > 0; j--) t[j] = t[j - 1]; t[0] = c; } return o; }
  function mtfDecode(idx) { const t = new Uint8Array(256), o = new Uint8Array(idx.length); for (let i = 0; i < 256; i++) t[i] = i; for (let i = 0; i < idx.length; i++) { let j = idx[i]; const c = t[j]; o[i] = c; for (; j > 0; j--) t[j] = t[j - 1]; t[0] = c; } return o; }
  const EOB = 257;
  /** MTF output -> symbols 0 (RUNA), 1 (RUNB), 2..256 (MTF value + 1), 257 (end of block). Zero runs use bijective base 2. */
  function rleEncode(mtf) {
    const out = []; for (let i = 0; i < mtf.length;) {
      if (mtf[i] === 0) { let r = 0; while (i < mtf.length && mtf[i] === 0) { r++; i++; } while (r > 0) { if (r & 1) { out.push(0); r = (r - 1) >> 1; } else { out.push(1); r = (r - 2) >> 1; } } }
      else out.push(mtf[i++] + 1);
    }
    out.push(EOB); return out;
  }
  function rleDecode(syms, limit) {
    const out = []; let run = 0, w = 1;
    for (const s of syms) {
      if (s <= 1) { run += (s + 1) * w; w *= 2; if (run > limit) throw new Error('run too long'); continue; }
      if (run) { for (let k = 0; k < run; k++) out.push(0); run = 0; w = 1; }
      if (s === EOB) break; out.push(s - 1);
      if (out.length > limit) throw new Error('block too long');
    }
    return Uint8Array.from(out);
  }
  const ctxOf = (prev) => (prev <= 1 ? 0 : prev === 2 ? 1 : prev <= 5 ? 2 : 3);
  const BLOCK = 1 << 18;
  /** bzip-style compressor: independent blocks of up to 256 KiB. */
  function compress(data) {
    const w = new A.Bytes(64); A.putVarint(w, data.length);
    for (let s = 0; s < data.length; s += BLOCK) {
      const blk = data.subarray(s, Math.min(data.length, s + BLOCK)), { last, primary } = bwtEncode(blk), syms = rleEncode(mtfEncode(last));
      const E = new A.Encoder(), M = new A.SymbolModel(4); let prev = 0;
      for (const sym of syms) { M.encode(E, ctxOf(prev), sym); prev = sym; }
      const body = E.finish(); A.putVarint(w, blk.length); A.putVarint(w, primary); A.putVarint(w, body.length); for (const b of body) w.put(b);
    }
    return w.out();
  }
  function decompress(src, maxOut) {
    const pos = { p: 0 }, total = A.getVarint(src, pos); if (total > (maxOut || 1 << 28)) throw new Error('declared size too large');
    const out = new Uint8Array(total); let o = 0;
    while (o < total) {
      const len = A.getVarint(src, pos), primary = A.getVarint(src, pos), bl = A.getVarint(src, pos);
      if (len === 0 || len > BLOCK || o + len > total || pos.p + bl > src.length) throw new Error('corrupt block header');
      const D = new A.Decoder(src.subarray(pos.p, pos.p + bl)), M = new A.SymbolModel(4), syms = []; let prev = 0;
      for (let guard = 0; guard < len * 40 + 64; guard++) { const s = M.decode(D, ctxOf(prev)); syms.push(s); prev = s; if (s === EOB) break; }
      if (prev !== EOB) throw new Error('missing end-of-block symbol');
      const mtf = rleDecode(syms, len); if (mtf.length !== len) throw new Error('block length mismatch');
      out.set(bwtDecode(mtfDecode(mtf), primary), o); o += len; pos.p += bl;
    }
    return out;
  }
  return { sortRotations, bwtEncode, bwtDecode, mtfEncode, mtfDecode, rleEncode, rleDecode, compress, decompress };
});
