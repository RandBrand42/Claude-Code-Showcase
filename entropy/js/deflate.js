/* ENTROPY - deflate.js : a DEFLATE compressor written from scratch (RFC 1951) with zlib (RFC 1950) and gzip (RFC 1952) containers.
   LZ77 tokens -> cost-driven block splitting -> per block the cheapest of stored / fixed Huffman / dynamic Huffman.
   Dynamic codes are optimal under the 15-bit limit (package-merge) and the code-length alphabet under 7 bits. UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./huffman.js'), require('./lz77.js'), require('./checksum.js'));
  else { root.En = root.En || {}; root.En.deflate = factory(root.En.huffman, root.En.lz77, root.En.checksum); }
})(typeof self !== 'undefined' ? self : this, function (H, LZ, CK) {
  'use strict';
  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  const LCODE = new Uint8Array(259), DCODE = new Uint8Array(32769);
  for (let i = 0; i < 29; i++) for (let l = LBASE[i]; l < LBASE[i] + (1 << LEXT[i]) && l <= 258; l++) LCODE[l] = i;
  LCODE[258] = 28;
  for (let i = 0; i < 30; i++) for (let d = DBASE[i]; d < DBASE[i] + (1 << DEXT[i]) && d <= 32768; d++) DCODE[d] = i;
  const FIXED_LIT = new Uint8Array(288), FIXED_DIST = new Uint8Array(30).fill(5);
  for (let i = 0; i < 288; i++) FIXED_LIT[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
  let FIXED_LIT_CODES = null, FIXED_DIST_CODES = null;
  const MATCH = 0x80000000;

  class BitWriter {
    constructor(cap) { this.buf = new Uint8Array(cap || 1024); this.n = 0; this.bb = 0; this.bn = 0; }
    grow(need) { if (this.n + need > this.buf.length) { const b = new Uint8Array(Math.max(this.buf.length * 2, this.n + need + 64)); b.set(this.buf.subarray(0, this.n)); this.buf = b; } }
    write(v, nb) {
      this.bb |= v << this.bn; this.bn += nb;
      if (this.bn >= 8) { this.grow(4); do { this.buf[this.n++] = this.bb & 255; this.bb >>>= 8; this.bn -= 8; } while (this.bn >= 8); }
    }
    get bitPos() { return this.n * 8 + this.bn; }
    align() { if (this.bn > 0) { this.grow(1); this.buf[this.n++] = this.bb & 255; this.bb = 0; this.bn = 0; } }
    bytes(u8) { this.grow(u8.length); this.buf.set(u8, this.n); this.n += u8.length; }
    finish() { this.align(); return this.buf.slice(0, this.n); }
  }

  /** RLE-encode a code-length sequence with symbols 16/17/18. Returns {sym:[], ext:[]}. */
  function rleLengths(lens, total) {
    const sym = [], ext = [];
    for (let i = 0; i < total;) {
      const v = lens[i]; let r = 1; while (i + r < total && lens[i + r] === v) r++;
      i += r;
      if (v === 0) {
        while (r >= 11) { const t = Math.min(r, 138); sym.push(18); ext.push(t - 11); r -= t; }
        if (r >= 3) { sym.push(17); ext.push(r - 3); r = 0; }
        while (r-- > 0) { sym.push(0); ext.push(0); }
      } else {
        sym.push(v); ext.push(0); r--;
        while (r >= 3) { const t = Math.min(r, 6); sym.push(16); ext.push(t - 3); r -= t; }
        while (r-- > 0) { sym.push(v); ext.push(0); }
      }
    }
    return { sym, ext };
  }
  const CL_EXTRA_BITS = { 16: 2, 17: 3, 18: 7 };

  /** Build the dynamic-Huffman description for a histogram: lengths, header layout and exact bit costs. */
  function buildDynamic(lf, df) {
    const ll = H.deflateLengths(lf, 15), dl = H.deflateLengths(df, 15);
    let hlit = 286; while (hlit > 257 && ll[hlit - 1] === 0) hlit--;
    let hdist = 30; while (hdist > 1 && dl[hdist - 1] === 0) hdist--;
    const all = new Uint8Array(hlit + hdist); all.set(ll.subarray(0, hlit)); all.set(dl.subarray(0, hdist), hlit);
    const rle = rleLengths(all, all.length), cf = new Uint32Array(19);
    for (const s of rle.sym) cf[s]++;
    const cl = H.deflateLengths(cf, 7);
    let hclen = 19; while (hclen > 4 && cl[CL_ORDER[hclen - 1]] === 0) hclen--;
    let hb = 14 + 3 * hclen;
    for (let k = 0; k < rle.sym.length; k++) hb += cl[rle.sym[k]] + (CL_EXTRA_BITS[rle.sym[k]] || 0);
    let db = 0;
    for (let i = 0; i < 286; i++) db += lf[i] * ll[i];
    for (let i = 0; i < 30; i++) db += df[i] * dl[i];
    return { ll, dl, hlit, hdist, hclen, cl, rle, headerBits: hb, dataBits: db };
  }
  function fixedBits(lf, df) {
    let b = 0; for (let i = 0; i < 286; i++) b += lf[i] * FIXED_LIT[i]; for (let i = 0; i < 30; i++) b += df[i] * 5; return b;
  }

  function writeDynamicHeader(w, dyn, final) {
    w.write(final ? 1 : 0, 1); w.write(2, 2);
    w.write(dyn.hlit - 257, 5); w.write(dyn.hdist - 1, 5); w.write(dyn.hclen - 4, 4);
    for (let i = 0; i < dyn.hclen; i++) w.write(dyn.cl[CL_ORDER[i]], 3);
    const cc = H.canonicalLSB(dyn.cl);
    for (let k = 0; k < dyn.rle.sym.length; k++) {
      const s = dyn.rle.sym[k]; w.write(cc[s], dyn.cl[s]);
      if (s >= 16) w.write(dyn.rle.ext[k], CL_EXTRA_BITS[s]);
    }
  }
  function writeTokens(w, tok, a, b, lcodes, llens, dcodes, dlens) {
    for (let i = a; i < b; i++) {
      const t = tok[i];
      if ((t & MATCH) === 0) { w.write(lcodes[t], llens[t]); continue; }
      const len = ((t >>> 15) & 255) + 3, dist = (t & 32767) + 1, lc = LCODE[len], sym = 257 + lc;
      w.write(lcodes[sym], llens[sym]);
      if (LEXT[lc]) w.write(len - LBASE[lc], LEXT[lc]);
      const dc = DCODE[dist];
      w.write(dcodes[dc], dlens[dc]);
      if (DEXT[dc]) w.write(dist - DBASE[dc], DEXT[dc]);
    }
    w.write(lcodes[256], llens[256]);
  }

  /** Histogram a token range: literal/length freq (286), distance freq (30), extra-bit count and the raw byte span. */
  function histogram(tok, a, b) {
    const lf = new Uint32Array(286), df = new Uint32Array(30); let extra = 0, bytes = 0;
    for (let i = a; i < b; i++) {
      const t = tok[i];
      if ((t & MATCH) === 0) { lf[t]++; bytes++; continue; }
      const len = ((t >>> 15) & 255) + 3, dist = (t & 32767) + 1, lc = LCODE[len], dc = DCODE[dist];
      lf[257 + lc]++; df[dc]++; extra += LEXT[lc] + DEXT[dc]; bytes += len;
    }
    lf[256]++;
    return { lf, df, extra, bytes };
  }
  const addHist = (x, y) => { const lf = new Uint32Array(286), df = new Uint32Array(30); for (let i = 0; i < 286; i++) lf[i] = x.lf[i] + y.lf[i]; for (let i = 0; i < 30; i++) df[i] = x.df[i] + y.df[i]; lf[256] = 1; return { lf, df, extra: x.extra + y.extra, bytes: x.bytes + y.bytes }; };
  function bestCost(h) { const d = buildDynamic(h.lf, h.df); return 3 + Math.min(d.headerBits + d.dataBits + h.extra, fixedBits(h.lf, h.df) + h.extra); }

  /** Block splitting: start from fine segments and merge neighbours whenever one block is not more expensive than two. */
  function planBlocks(tok, nt, segSize, noMerge) {
    const segs = [];
    for (let a = 0; a < nt; a += segSize) { const b = Math.min(nt, a + segSize), h = histogram(tok, a, b); segs.push({ a, b, h, c: noMerge ? 0 : bestCost(h) }); }
    if (!segs.length) segs.push({ a: 0, b: 0, h: histogram(tok, 0, 0), c: 0 });
    if (noMerge) return segs;
    const out = []; let cur = segs[0];
    for (let i = 1; i < segs.length; i++) {
      const nx = segs[i], mh = addHist(cur.h, nx.h), mc = bestCost(mh);
      if (mc <= cur.c + nx.c) cur = { a: cur.a, b: nx.b, h: mh, c: mc }; else { out.push(cur); cur = nx; }
    }
    out.push(cur);
    return out;
  }

  function storedBits(bitPos, len) {
    const pieces = Math.max(1, Math.ceil(len / 65535)); const pad = (8 - ((bitPos + 3) & 7)) & 7;
    return pieces * 35 + 8 * len + pad + (pieces - 1) * 4;
  }
  function writeStored(w, data, p0, p1, final) {
    let p = p0;
    do {
      const l = Math.min(65535, p1 - p), last = p + l >= p1;
      w.write(final && last ? 1 : 0, 1); w.write(0, 2); w.align(); w.grow(l + 4);
      w.write(l & 255, 8); w.write(l >> 8, 8); w.write(~l & 255, 8); w.write((~l >> 8) & 255, 8);
      w.bytes(data.subarray(p, p + l)); p += l;
    } while (p < p1);
  }

  /**
   * deflateRaw(data, {level 0..9 = 6, strategy 'default'|'rle'|'huffman'|'fixed', segment, noMerge, force, stats})
   * `force` ('stored'|'fixed'|'dynamic', or an array cycled per block) pins the block type; `segment`+`noMerge` pin the block size (used for teaching samples).
   * `stats`, if an array, receives one record per block.
   */
  function deflateRaw(data, opts) {
    opts = opts || {};
    const level = opts.level === undefined ? 6 : opts.level, strategy = opts.strategy || 'default', stats = opts.stats;
    const w = new BitWriter(Math.max(64, (data.length >> 1) + 64));
    if (!FIXED_LIT_CODES) { FIXED_LIT_CODES = H.canonicalLSB(FIXED_LIT); FIXED_DIST_CODES = H.canonicalLSB(FIXED_DIST); }
    if (level === 0 && !opts.force) { const s = w.bitPos; writeStored(w, data, 0, data.length, true); if (stats) stats.push({ type: 'stored', bits: w.bitPos - s, tokens: 0, bytes: data.length }); return w.finish(); }
    const T = LZ.tokenize(data, level || 6, strategy === 'fixed' ? 'default' : strategy), tok = T.tok, nt = T.n;
    const blocks = planBlocks(tok, nt, opts.segment || 1024, !!opts.noMerge);
    let p = 0;
    for (let bi = 0; bi < blocks.length; bi++) {
      const blk = blocks[bi], final = bi === blocks.length - 1, h = blk.h, p0 = p, p1 = p + h.bytes; p = p1;
      const dyn = buildDynamic(h.lf, h.df), dynBits = 3 + dyn.headerBits + dyn.dataBits + h.extra, fixBits = 3 + fixedBits(h.lf, h.df) + h.extra, stBits = storedBits(w.bitPos, h.bytes);
      const forced = Array.isArray(opts.force) ? opts.force[bi % opts.force.length] : opts.force, type = forced || (strategy === 'fixed' ? 'fixed' : (stBits <= Math.min(dynBits, fixBits) ? 'stored' : fixBits <= dynBits ? 'fixed' : 'dynamic'));
      const start = w.bitPos;
      if (type === 'stored') writeStored(w, data, p0, p1, final);
      else if (type === 'fixed') { w.write(final ? 1 : 0, 1); w.write(1, 2); writeTokens(w, tok, blk.a, blk.b, FIXED_LIT_CODES, FIXED_LIT, FIXED_DIST_CODES, FIXED_DIST); }
      else {
        writeDynamicHeader(w, dyn, final);
        writeTokens(w, tok, blk.a, blk.b, H.canonicalLSB(dyn.ll), dyn.ll, H.canonicalLSB(dyn.dl), dyn.dl);
      }
      if (stats) stats.push({ type, bits: w.bitPos - start, tokens: blk.b - blk.a, bytes: h.bytes, dynBits, fixBits, stBits, final });
    }
    return w.finish();
  }

  const u32be = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const u32le = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
  function zlibCompress(data, opts) {
    const level = opts && opts.level !== undefined ? opts.level : 6, fl = level < 2 ? 0 : level < 6 ? 1 : level === 6 ? 2 : 3;
    let flg = fl << 6; flg += 31 - (((0x78 << 8) | flg) % 31);
    const body = deflateRaw(data, opts), out = new Uint8Array(body.length + 6);
    out[0] = 0x78; out[1] = flg; out.set(body, 2); out.set(u32be(CK.adler32(data)), 2 + body.length);
    return out;
  }
  function gzipCompress(data, opts) {
    const level = opts && opts.level !== undefined ? opts.level : 6, body = deflateRaw(data, opts), out = new Uint8Array(body.length + 18);
    out.set([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, level === 9 ? 2 : level === 1 ? 4 : 0, 255]); out.set(body, 10);
    out.set(u32le(CK.crc32(data)), 10 + body.length); out.set(u32le(data.length >>> 0), 14 + body.length);
    return out;
  }
  return { deflateRaw, zlibCompress, gzipCompress, buildDynamic, fixedBits, histogram, BitWriter, rleLengths,
    LBASE, LEXT, DBASE, DEXT, CL_ORDER, LCODE, DCODE, FIXED_LIT, FIXED_DIST };
});
