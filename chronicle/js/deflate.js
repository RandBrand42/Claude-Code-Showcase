/* CHRONICLE - deflate.js : DEFLATE encoder written from scratch: hash-chain LZ77 with lazy matching, and for every block the
 * cheapest of stored / fixed-Huffman / dynamic-Huffman encodings (length-limited canonical codes, run-length coded code lengths).
 * zlibCompress adds the RFC 1950 wrapper that git uses for loose objects and pack entries. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'));
  else { root.Chron = root.Chron || {}; root.Chron.deflate = factory(root.Chron.bytes); }
})(typeof window !== 'undefined' ? window : globalThis, function (B) {
  'use strict';
  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const CLORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  // length (3..258) -> symbol index 0..28 ; distance (1..32768) -> symbol 0..29
  const LSYM = new Uint8Array(259); for (let s = 0, l = 3; s < 29; s++) { const n = s === 28 ? 1 : 1 << LEXT[s]; for (let k = 0; k < n && l <= 258; k++, l++) LSYM[l] = s; }
  LSYM[258] = 28;
  const dsym = (d) => { let s = 0; while (s < 29 && DBASE[s + 1] <= d) s++; return s; };
  const DSYM = new Uint8Array(512); for (let d = 1; d <= 256; d++) DSYM[d] = dsym(d);
  const distSym = (d) => (d <= 256 ? DSYM[d] : dsym(d));

  class BitWriter {
    constructor() { this.buf = new Uint8Array(4096); this.pos = 0; this.acc = 0; this.n = 0; }
    ensure(k) { if (this.pos + k > this.buf.length) { const o = new Uint8Array(Math.max(this.buf.length * 2, this.pos + k)); o.set(this.buf.subarray(0, this.pos)); this.buf = o; } }
    bits(v, n) { // LSB first
      this.acc |= v << this.n; this.n += n;
      while (this.n >= 8) { this.ensure(1); this.buf[this.pos++] = this.acc & 255; this.acc >>>= 8; this.n -= 8; }
    }
    code(code, len) { let r = 0; for (let i = 0; i < len; i++) { r = (r << 1) | (code & 1); code >>= 1; } this.bits(r, len); } // Huffman codes go MSB first
    align() { if (this.n > 0) { this.ensure(1); this.buf[this.pos++] = this.acc & 255; this.acc = 0; this.n = 0; } }
    bytes(u8) { this.ensure(u8.length); this.buf.set(u8, this.pos); this.pos += u8.length; }
    result() { this.align(); return this.buf.slice(0, this.pos); }
  }

  /** Length-limited Huffman code lengths for the given frequencies (halving the counts until the longest code fits). */
  function huffLengths(freq, maxBits) {
    const n = freq.length, len = new Uint8Array(n);
    let f = Array.from(freq);
    for (;;) {
      const syms = []; for (let i = 0; i < n; i++) if (f[i] > 0) syms.push(i);
      if (syms.length === 0) return len;
      if (syms.length === 1) { len.fill(0); len[syms[0]] = 1; return len; }
      // two-queue Huffman construction on sorted leaves
      syms.sort((a, b) => f[a] - f[b] || a - b);
      const nodes = syms.map((s) => ({ w: f[s], s, l: null, r: null }));
      let i = 0, q = [], j = 0;
      const take = () => (j >= q.length || (i < nodes.length && nodes[i].w <= q[j].w) ? nodes[i++] : q[j++]);
      for (let k = nodes.length - 1; k > 0; k--) { const a = take(), b = take(); q.push({ w: a.w + b.w, s: -1, l: a, r: b }); }
      let max = 0;
      const stack = [[q[q.length - 1], 0]];
      len.fill(0);
      while (stack.length) { const [nd, d] = stack.pop(); if (nd.s >= 0) { len[nd.s] = d; if (d > max) max = d; } else { stack.push([nd.l, d + 1], [nd.r, d + 1]); } }
      if (max <= maxBits) return len;
      f = f.map((x) => (x > 0 ? (x + 1) >> 1 : 0));
    }
  }
  /** Canonical code values from lengths. */
  function canon(len) {
    const n = len.length, blc = new Uint16Array(16), codes = new Uint16Array(n);
    for (let i = 0; i < n; i++) blc[len[i]]++;
    blc[0] = 0;
    const next = new Uint16Array(16); let c = 0;
    for (let b = 1; b < 16; b++) { c = (c + blc[b - 1]) << 1; next[b] = c; }
    for (let i = 0; i < n; i++) if (len[i]) codes[i] = next[len[i]]++;
    return codes;
  }
  function ensureTwo(freq) { let used = 0; for (let i = 0; i < freq.length; i++) if (freq[i]) used++; for (let i = 0; used < 2 && i < freq.length; i++) if (!freq[i]) { freq[i] = 1; used++; } }

  let FL = null, FD = null;
  function fixedCodes() {
    if (FL) return;
    const l = new Uint8Array(288); for (let i = 0; i < 144; i++) l[i] = 8; for (let i = 144; i < 256; i++) l[i] = 9; for (let i = 256; i < 280; i++) l[i] = 7; for (let i = 280; i < 288; i++) l[i] = 8;
    FL = { len: l, code: canon(l) }; const d = new Uint8Array(30).fill(5); FD = { len: d, code: canon(d) };
  }
  /** Run-length code a sequence of code lengths into {sym, extra, extraBits} items (symbols 0-15 literal, 16 repeat, 17/18 zero runs). */
  function rle(lens) {
    const out = []; let i = 0;
    while (i < lens.length) {
      const v = lens[i]; let run = 1; while (i + run < lens.length && lens[i + run] === v) run++;
      let left = run;
      if (v === 0) {
        while (left >= 11) { const t = Math.min(left, 138); out.push([18, t - 11, 7]); left -= t; }
        if (left >= 3) { out.push([17, left - 3, 3]); left = 0; }
        while (left-- > 0) out.push([0, 0, 0]);
      } else {
        out.push([v, 0, 0]); left--;
        while (left >= 3) { const t = Math.min(left, 6); out.push([16, t - 3, 2]); left -= t; }
        while (left-- > 0) out.push([v, 0, 0]);
      }
      i += run;
    }
    return out;
  }

  /** Plan a dynamic block: lengths, header and total bit cost. */
  function planDynamic(lf, df) {
    ensureTwo(lf); ensureTwo(df);
    const ll = huffLengths(lf, 15), dl = huffLengths(df, 15);
    let nlit = 286; while (nlit > 257 && ll[nlit - 1] === 0) nlit--;
    let ndist = 30; while (ndist > 1 && dl[ndist - 1] === 0) ndist--;
    const items = rle(ll.subarray(0, nlit)).concat(rle(dl.subarray(0, ndist)));
    const cf = new Array(19).fill(0); for (const it of items) cf[it[0]]++;
    ensureTwo(cf);
    const cl = huffLengths(cf, 7);
    let ncl = 19; while (ncl > 4 && cl[CLORDER[ncl - 1]] === 0) ncl--;
    let bits = 5 + 5 + 4 + ncl * 3;
    for (const it of items) bits += cl[it[0]] + it[2];
    for (let s = 0; s < 286; s++) if (lf[s]) bits += lf[s] * (ll[s] + (s >= 257 ? LEXT[s - 257] : 0));
    for (let s = 0; s < 30; s++) if (df[s]) bits += df[s] * (dl[s] + DEXT[s]);
    return { ll, dl, nlit, ndist, items, cl, ncl, bits };
  }

  function writeTokens(w, tl, td, count, lc, lcode, dc, dcode) {
    for (let i = 0; i < count; i++) {
      const v = tl[i], d = td[i];
      if (d === 0) w.code(lcode[v], lc[v]);
      else {
        const ls = LSYM[v]; w.code(lcode[257 + ls], lc[257 + ls]);
        if (LEXT[ls]) w.bits(v - LBASE[ls], LEXT[ls]);
        const ds = distSym(d); w.code(dcode[ds], dc[ds]);
        if (DEXT[ds]) w.bits(d - DBASE[ds], DEXT[ds]);
      }
    }
    w.code(lcode[256], lc[256]);
  }

  /** Emit one block covering data[start..end) described by tokens tl/td (td 0 = literal). */
  function emitBlock(w, data, start, end, tl, td, count, last, mode) {
    fixedCodes();
    const lf = new Array(286).fill(0), df = new Array(30).fill(0);
    for (let i = 0; i < count; i++) { if (td[i] === 0) lf[tl[i]]++; else { lf[257 + LSYM[tl[i]]]++; df[distSym(td[i])]++; } }
    lf[256] = 1;
    let fixedBits = 3 + FL.len[256];
    for (let s = 0; s < 286; s++) if (lf[s]) fixedBits += lf[s] * (FL.len[s] + (s >= 257 ? LEXT[s - 257] : 0));
    for (let s = 0; s < 30; s++) if (df[s]) fixedBits += df[s] * (5 + DEXT[s]);
    const dyn = planDynamic(lf.slice(), df.slice()), dynBits = 3 + dyn.bits + dyn.ll[256];
    const rawLen = end - start, storedBits = 3 + 7 + Math.ceil(rawLen / 65535) * 40 + rawLen * 8; // worst-case alignment padding included
    let pick = mode;
    if (pick === 'auto') pick = storedBits < fixedBits && storedBits < dynBits ? 'stored' : fixedBits <= dynBits ? 'fixed' : 'dynamic';
    if (pick === 'stored') {
      let p = start;
      do {
        const n = Math.min(65535, end - p), fin = last && p + n >= end;
        w.bits(fin ? 1 : 0, 1); w.bits(0, 2); w.align(); w.bits(n & 255, 8); w.bits(n >> 8, 8); w.bits(~n & 255, 8); w.bits((~n >> 8) & 255, 8);
        w.bytes(data.subarray(p, p + n)); p += n;
      } while (p < end);
    } else if (pick === 'fixed') {
      w.bits(last ? 1 : 0, 1); w.bits(1, 2); writeTokens(w, tl, td, count, FL.len, FL.code, FD.len, FD.code);
    } else {
      w.bits(last ? 1 : 0, 1); w.bits(2, 2);
      w.bits(dyn.nlit - 257, 5); w.bits(dyn.ndist - 1, 5); w.bits(dyn.ncl - 4, 4);
      for (let i = 0; i < dyn.ncl; i++) w.bits(dyn.cl[CLORDER[i]], 3);
      const cc = canon(dyn.cl);
      for (const it of dyn.items) { w.code(cc[it[0]], dyn.cl[it[0]]); if (it[2]) w.bits(it[1], it[2]); }
      writeTokens(w, tl, td, count, dyn.ll, canon(dyn.ll), dyn.dl, canon(dyn.dl));
    }
  }

  const LEVELS = { 1: [4, 4, 8, 4], 2: [4, 5, 16, 8], 3: [4, 6, 32, 32], 4: [4, 4, 16, 16], 5: [8, 16, 32, 32], 6: [8, 16, 128, 128], 7: [8, 32, 128, 256], 8: [32, 128, 258, 1024], 9: [32, 258, 258, 4096] }; // good, lazy, nice, chain (as zlib)

  /** Compress to a raw deflate stream. opts: {level 0-9 (default 6), mode: 'auto'|'stored'|'fixed'|'dynamic', blockTokens} */
  function deflateRaw(data, opts) {
    opts = opts || {};
    const level = opts.level === undefined ? 6 : opts.level;
    let mode = opts.mode || 'auto';
    if (level === 0) mode = 'stored';
    const w = new BitWriter(), n = data.length;
    if (n === 0) { fixedCodes(); w.bits(1, 1); w.bits(1, 2); w.code(FL.code[256], FL.len[256]); return w.result(); }
    if (mode === 'stored') { emitBlock(w, data, 0, n, new Uint16Array(0), new Uint16Array(0), 0, true, 'stored'); return w.result(); }
    const [good, lazy, nice, chain] = LEVELS[Math.min(9, Math.max(1, level))];
    const maxTokens = opts.blockTokens || 16384;
    const head = new Int32Array(1 << 15).fill(-1), prev = new Int32Array(32768);
    const tl = new Uint16Array(maxTokens), td = new Uint16Array(maxTokens);
    let tc = 0, blockStart = 0;
    const hash = (i) => ((data[i] << 10) ^ (data[i + 1] << 5) ^ data[i + 2]) & 32767;
    const insert = (i) => { if (i + 2 < n) { const h = hash(i); prev[i & 32767] = head[h]; head[h] = i; } };
    const longest = (i, prevLen) => {
      let bestLen = prevLen, bestDist = 0, cand = head[hash(i)], tries = prevLen >= good ? chain >> 2 : chain;
      const maxLen = Math.min(258, n - i);
      while (cand >= 0 && tries-- > 0) {
        const dist = i - cand; if (dist > 32768 || dist <= 0) break;
        if (data[cand + bestLen] === data[i + bestLen] || bestLen === 0) {
          let l = 0; while (l < maxLen && data[cand + l] === data[i + l]) l++;
          if (l > bestLen) { bestLen = l; bestDist = dist; if (l >= nice || l >= maxLen) break; }
        }
        const nx = prev[cand & 32767]; if (nx >= cand) break; cand = nx;
      }
      return bestDist ? [bestLen, bestDist] : null;
    };
    const flush = (end, last) => { emitBlock(w, data, blockStart, end, tl, td, tc, last, mode); tc = 0; blockStart = end; };
    let i = 0;
    while (i < n) {
      let m = i + 2 < n ? longest(i, 2) : null;
      if (m && m[0] >= 3) {
        // lazy evaluation: is the match starting one byte later better?
        if (m[0] < lazy && i + 1 < n && level >= 4) {
          insert(i);
          const m2 = i + 3 < n ? longest(i + 1, m[0]) : null;
          if (m2 && m2[0] > m[0]) { tl[tc] = data[i]; td[tc++] = 0; i++; if (tc >= maxTokens) flush(i, false); continue; }
          tl[tc] = m[0]; td[tc++] = m[1];
          for (let k = 1; k < m[0]; k++) insert(i + k);
          i += m[0];
        } else {
          tl[tc] = m[0]; td[tc++] = m[1];
          for (let k = 0; k < m[0]; k++) insert(i + k);
          i += m[0];
        }
      } else { tl[tc] = data[i]; td[tc++] = 0; insert(i); i++; }
      if (tc >= maxTokens && i < n) flush(i, false);
    }
    flush(n, true);
    return w.result();
  }

  function zlibCompress(data, opts) {
    opts = opts || {};
    const level = opts.level === undefined ? 6 : opts.level;
    const cmf = 0x78, fl = level < 2 ? 0 : level < 6 ? 1 : level === 6 ? 2 : 3;
    let flg = fl << 6; flg += 31 - (((cmf << 8) | flg) % 31);
    const body = deflateRaw(data, opts), out = new Uint8Array(body.length + 6);
    out[0] = cmf; out[1] = flg; out.set(body, 2); out.set(B.be32(B.adler32(data)), body.length + 2);
    return out;
  }
  return { deflateRaw, zlibCompress };
});
