/* ENTROPY - inflate.js : a streaming INFLATE decoder (RFC 1951) with zlib and gzip containers.
   - push input in any chunk sizes (down to one byte); every symbol, header and table is decoded atomically and rolled back if bits are missing
   - hard output cap (maxOutput) against decompression bombs, strict validation like zlib (over-subscribed / incomplete codes, bad distances)
   - optional trace: every bit of the stream is attributed to exactly one annotated event (the Bit explorer is built on it). UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./checksum.js'));
  else { root.En = root.En || {}; root.En.inflate = factory(root.En.checksum); }
})(typeof self !== 'undefined' ? self : this, function (CK) {
  'use strict';
  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  const S = { HEAD: 0, BLOCK: 1, STORED: 2, CODES: 3, FINISH: 4, TRAILER: 5, MEMBER: 6, DONE: 7, ERROR: 8 };

  class InflateError extends Error { constructor(msg, bit) { super(msg); this.name = 'InflateError'; this.bit = bit; } }

  /** Table-driven decoder: entry = (codeLength << 16) | symbol, indexed by the next `bits` stream bits (LSB-first). */
  function buildTable(lens, off, n, kind) {
    const count = new Uint16Array(16);
    for (let i = 0; i < n; i++) count[lens[off + i]]++;
    let max = 15; while (max >= 1 && count[max] === 0) max--;
    if (max === 0) { if (kind === 'codes') throw new InflateError('no code-length codes'); return { tab: new Int32Array(1), max: 0 }; }
    let left = 1;
    for (let l = 1; l <= max; l++) { left = (left << 1) - count[l]; if (left < 0) throw new InflateError('over-subscribed ' + (kind === 'dist' ? 'distance' : kind === 'codes' ? 'code length' : 'literal/length') + ' code set'); }
    if (left > 0 && (kind === 'codes' || max !== 1)) throw new InflateError('incomplete ' + (kind === 'dist' ? 'distance' : kind === 'codes' ? 'code length' : 'literal/length') + ' code set');
    const next = new Uint16Array(17); let c = 0;
    for (let l = 1; l <= max; l++) { c = (c + count[l - 1]) << 1; next[l] = c; }
    const size = 1 << max, tab = new Int32Array(size);
    for (let s = 0; s < n; s++) {
      const l = lens[off + s]; if (!l) continue;
      let code = next[l]++, r = 0; for (let b = 0; b < l; b++) { r = (r << 1) | (code & 1); code >>= 1; }
      const e = (l << 16) | s, step = 1 << l;
      for (let j = r; j < size; j += step) tab[j] = e;
    }
    return { tab, max };
  }
  let FIXED = null;
  function fixedTables() {
    if (FIXED) return FIXED;
    const ll = new Uint8Array(288), dl = new Uint8Array(32).fill(5);
    for (let i = 0; i < 288; i++) ll[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
    return (FIXED = { lit: buildTable(ll, 0, 288, 'lens'), dist: buildTable(dl, 0, 32, 'dist') });
  }
  const peek = (b, p, n) => ((b[p >> 3] | b[(p >> 3) + 1] << 8 | b[(p >> 3) + 2] << 16) >>> (p & 7)) & ((1 << n) - 1);

  class Inflater {
    /** opts: format 'raw'|'zlib'|'gzip'|'auto', maxOutput (bytes, default 256 MiB), trace (bool), maxTrace (events), sink(chunk) */
    constructor(o) {
      o = o || {};
      this.format = o.format || 'raw'; this.maxOutput = o.maxOutput || 0x10000000; this.sink = o.sink || null;
      this.trace = o.trace ? [] : null; this.maxTrace = o.maxTrace || 600000;
      this.inb = new Uint8Array(0); this.inLen = 0; this.bp = 0; this.base = 0; this.ownsIn = true; this.ended = false;
      this.out = new Uint8Array(1 << 14); this.outLen = 0; this.outBase = 0; this.summed = 0; this.flushed = 0;
      this.state = this.format === 'raw' ? S.BLOCK : S.HEAD; this.final = false; this.blocks = []; this.blk = null;
      this.crc = 0; this.adler = 1; this.isize = 0; this.trailing = 0; this.container = this.format === 'auto' ? null : this.format;
      this.members = 0; this.storedLeft = 0; this.err = null; this.lt = this.dt = null; this.lmask = this.dmask = this.lmax = this.dmax = 0;
    }
    err_(msg) { return new InflateError(msg, this.base + this.bp); }
    ev(k, s, e, o) {
      const t = this.trace; if (!t) return;
      if (t.length >= this.maxTrace) { if (!this.traceCut) { this.traceCut = true; } return; }
      const x = { k, s: this.base + s, e: this.base + e, b: this.blk ? this.blk.idx : -1 };
      if (o) for (const key in o) x[key] = o[key];
      t.push(x);
    }
    get consumedBits() { return this.base + this.bp; }

    write(chunk) {
      if (this.state === S.ERROR) throw this.err;
      if (this.state === S.DONE) { this.trailing += chunk.length; return this; }
      this.append(chunk);
      return this.run();
    }
    end() {
      if (this.state === S.ERROR) throw this.err;
      this.ended = true;
      this.run();
      if (this.state !== S.DONE) { this.state = S.ERROR; this.err = this.err_('unexpected end of stream'); throw this.err; }
      return this;
    }
    append(chunk) {
      if (this.inLen === 0 && this.bp === 0 && this.ownsIn !== null) { this.inb = chunk; this.inLen = chunk.length; this.ownsIn = false; return; }
      const keep = this.bp >> 3, remain = this.inLen - keep, nb = new Uint8Array(remain + chunk.length + 8);
      nb.set(this.inb.subarray(keep, this.inLen)); nb.set(chunk, remain);
      this.base += keep * 8; this.bp -= keep * 8; this.inb = nb; this.inLen = remain + chunk.length; this.ownsIn = true;
    }
    run() {
      try {
        while (this.state !== S.DONE) {
          if (!this.step()) { if (this.ended) throw this.err_('unexpected end of stream'); break; }
        }
      } catch (e) { this.state = S.ERROR; this.err = e instanceof InflateError ? e : new InflateError(String(e && e.message || e), this.consumedBits); this.sum(); throw this.err; }
      this.sum();
      if (this.state === S.DONE && !this.tcount) { this.tcount = true; this.trailing += Math.max(0, this.inLen - ((this.bp + 7) >> 3)); }
      if (this.sink) this.flush();
      return this;
    }
    sum() {
      if (this.outLen > this.summed) {
        const r = this.out.subarray(this.summed, this.outLen);
        if (this.container === 'gzip') this.crc = CK.crc32(r, this.crc); else if (this.container === 'zlib') this.adler = CK.adler32(r, this.adler);
        this.isize = (this.isize + r.length) >>> 0; this.summed = this.outLen;
      }
    }
    flush() {
      if (this.outLen > this.flushed) { this.sink(this.out.subarray(this.flushed, this.outLen)); this.flushed = this.outLen; }
      if (this.outLen > (1 << 20)) {
        const drop = this.outLen - 32768; this.out.copyWithin(0, drop, this.outLen);
        this.outBase += drop; this.outLen = 32768; this.summed = this.flushed = 32768;
      }
    }
    result() { return this.out.slice(0, this.outLen); }

    step() {
      switch (this.state) {
        case S.HEAD: return this.readHeader();
        case S.BLOCK: return this.readBlock();
        case S.STORED: return this.copyStored();
        case S.CODES: return this.codes();
        case S.FINISH: return this.finishStream();
        case S.TRAILER: return this.readTrailer();
        case S.MEMBER: return this.nextMember();
      }
      return false;
    }

    // ---- container headers
    readHeader() {
      const b = this.inb, end = this.inLen * 8; let p = this.bp;
      if (p % 8) p = (p + 7) & ~7;
      if (this.container === null) {
        if (p + 16 > end) return false;
        const b0 = b[p >> 3], b1 = b[(p >> 3) + 1];
        this.container = (b0 === 0x1f && b1 === 0x8b) ? 'gzip' : ((b0 & 15) === 8 && ((b0 << 8) | b1) % 31 === 0) ? 'zlib' : 'raw';
        if (this.container === 'raw') { this.state = S.BLOCK; return true; }
      }
      const start = p, i0 = p >> 3, ev = [];
      if (this.container === 'zlib') {
        if (p + 16 > end) return false;
        const cmf = b[i0], flg = b[i0 + 1];
        if ((cmf & 15) !== 8) throw this.err_('unknown compression method');
        if ((cmf >> 4) > 7) throw this.err_('invalid window size');
        if (((cmf << 8) | flg) % 31) throw this.err_('incorrect header check');
        if (flg & 32) throw this.err_('preset dictionaries are not supported');
        ev.push(['hdr', p, p + 8, { name: 'CMF', v: cmf, d: 'deflate, ' + (1 << ((cmf >> 4) + 8)) + ' byte window' }], ['hdr', p + 8, p + 16, { name: 'FLG', v: flg, d: 'level hint ' + (flg >> 6) + ', check bits' }]);
        p += 16;
      } else {
        if (p + 80 > end) return false;
        if (b[i0] !== 0x1f || b[i0 + 1] !== 0x8b) throw this.err_('not a gzip stream');
        if (b[i0 + 2] !== 8) throw this.err_('unknown compression method');
        const flg = b[i0 + 3]; if (flg & 0xe0) throw this.err_('unknown header flags set');
        ev.push(['hdr', p, p + 16, { name: 'ID1 ID2', v: 0x1f8b, d: 'gzip magic' }], ['hdr', p + 16, p + 24, { name: 'CM', v: 8, d: 'deflate' }], ['hdr', p + 24, p + 32, { name: 'FLG', v: flg, d: 'flags' }],
          ['hdr', p + 32, p + 64, { name: 'MTIME', v: (b[i0 + 4] | b[i0 + 5] << 8 | b[i0 + 6] << 16 | b[i0 + 7] << 24) >>> 0, d: 'modification time' }], ['hdr', p + 64, p + 72, { name: 'XFL', v: b[i0 + 8], d: 'extra flags' }], ['hdr', p + 72, p + 80, { name: 'OS', v: b[i0 + 9], d: 'operating system' }]);
        p += 80;
        if (flg & 4) {
          if (p + 16 > end) return false;
          const xl = b[p >> 3] | b[(p >> 3) + 1] << 8; if (p + 16 + xl * 8 > end) return false;
          ev.push(['hdr', p, p + 16, { name: 'XLEN', v: xl, d: 'extra field length' }]); if (xl) ev.push(['hdr', p + 16, p + 16 + xl * 8, { name: 'EXTRA', v: xl, d: 'extra field' }]); p += 16 + xl * 8;
        }
        for (const [bit, nm] of [[8, 'FNAME'], [16, 'FCOMMENT']]) if (flg & bit) {
          let q = p >> 3; while (q < this.inLen && b[q] !== 0) q++;
          if (q >= this.inLen) return false;
          ev.push(['hdr', p, (q + 1) * 8, { name: nm, v: q - (p >> 3), d: nm === 'FNAME' ? 'file name' : 'comment' }]); p = (q + 1) * 8;
        }
        if (flg & 2) { if (p + 16 > end) return false; ev.push(['hdr', p, p + 16, { name: 'FHCRC', v: b[p >> 3] | b[(p >> 3) + 1] << 8, d: 'header checksum' }]); p += 16; }
      }
      if (start > this.bp) this.ev('pad', this.bp, start, {});
      for (const e of ev) this.ev(e[0], e[1], e[2], e[3]);
      this.bp = p; this.state = S.BLOCK; this.members++;
      this.crc = 0; this.adler = 1; this.isize = 0; this.summed = this.outLen; this.hdrDone = true;
      return true;
    }

    // ---- block headers (atomic: header, padding and length words, or the whole dynamic table description)
    readBlock() {
      const b = this.inb, end = this.inLen * 8, start = this.bp; let p = start;
      if (p + 3 > end) return false;
      const bfinal = peek(b, p, 1), btype = peek(b, p + 1, 2);
      if (btype === 3) throw this.err_('invalid block type');
      const idx = this.blocks.length, blk = { idx, type: btype, final: !!bfinal, s: this.base + start, e: 0, nsym: 0, outStart: this.outBase + this.outLen, outEnd: 0 };
      const evs = [['bfinal', p, p + 1, { v: bfinal }], ['btype', p + 1, p + 3, { v: btype }]];
      p += 3;
      let lit, dist;
      if (btype === 0) {
        const pad = (8 - (p & 7)) & 7;
        if (p + pad + 32 > end) return false;
        if (pad) evs.push(['pad', p, p + pad, {}]);
        p += pad;
        const len = b[p >> 3] | b[(p >> 3) + 1] << 8, nlen = b[(p >> 3) + 2] | b[(p >> 3) + 3] << 8;
        if ((len ^ 0xffff) !== nlen) throw this.err_('invalid stored block lengths');
        evs.push(['stlen', p, p + 16, { v: len }], ['stnlen', p + 16, p + 32, { v: nlen }]);
        p += 32; this.storedLeft = len;
      } else if (btype === 1) { const f = fixedTables(); lit = f.lit; dist = f.dist; }
      else {
        if (p + 14 > end) return false;
        const hlit = peek(b, p, 5) + 257, hdist = peek(b, p + 5, 5) + 1, hclen = peek(b, p + 10, 4) + 4;
        if (hlit > 286) throw this.err_('too many length symbols');
        if (hdist > 30) throw this.err_('too many distance symbols');
        evs.push(['hlit', p, p + 5, { v: hlit }], ['hdist', p + 5, p + 10, { v: hdist }], ['hclen', p + 10, p + 14, { v: hclen }]);
        p += 14;
        if (p + 3 * hclen > end) return false;
        const cl = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) { cl[CL_ORDER[i]] = peek(b, p, 3); evs.push(['clen', p, p + 3, { sym: CL_ORDER[i], v: cl[CL_ORDER[i]] }]); p += 3; }
        const ct = buildTable(cl, 0, 19, 'codes'), total = hlit + hdist, lens = new Uint8Array(total);
        let i = 0, prev = 0;
        while (i < total) {
          const e = ct.tab[peek(b, p, 7) & ((1 << ct.max) - 1)], l = e >>> 16, sym = e & 0xffff;
          if (p + l > end) return false;
          let rep = 1, val = 0, xb = 0;
          if (sym < 16) { val = sym; prev = sym; }
          else {
            xb = sym === 16 ? 2 : sym === 17 ? 3 : 7;
            if (p + l + xb > end) return false;
            const x = peek(b, p + l, xb);
            if (sym === 16) { if (i === 0) throw this.err_('invalid bit length repeat'); val = prev; rep = 3 + x; }
            else { val = 0; prev = 0; rep = sym === 17 ? 3 + x : 11 + x; }
            if (i + rep > total) throw this.err_('invalid bit length repeat');
          }
          evs.push(['lens', p, p + l, { sym, l, i, n: rep, v: val }]);
          if (xb) evs.push(['lensx', p + l, p + l + xb, { sym, v: peek(b, p + l, xb), nb: xb, i, n: rep }]);
          for (let k = 0; k < rep; k++) lens[i++] = val;
          p += l + xb;
        }
        if (lens[256] === 0) throw this.err_('invalid code -- missing end-of-block');
        lit = buildTable(lens, 0, hlit, 'lens'); dist = buildTable(lens, hlit, hdist, 'dist');
        blk.hlit = hlit; blk.hdist = hdist; blk.hclen = hclen; blk.lens = lens;
      }
      // commit
      this.blocks.push(blk); this.blk = blk; this.final = !!bfinal;
      if (this.trace) for (const e of evs) this.ev(e[0], e[1], e[2], e[3]);
      this.bp = p;
      if (btype === 0) { this.state = S.STORED; }
      else { this.lt = lit.tab; this.lmask = (1 << lit.max) - 1; this.lmax = lit.max; this.dt = dist.tab; this.dmask = (1 << dist.max) - 1; this.dmax = dist.max; this.state = S.CODES; }
      return true;
    }
    grow(need) {
      if (this.outBase + need > this.maxOutput) throw this.err_('output limit exceeded');
      if (need > this.out.length) { const nb = new Uint8Array(Math.min(Math.max(need, this.out.length * 2), Math.max(need, this.maxOutput - this.outBase + 258))); nb.set(this.out.subarray(0, this.outLen)); this.out = nb; }
    }
    copyStored() {
      const avail = Math.min(this.storedLeft, (this.inLen * 8 - this.bp) >> 3);
      if (this.storedLeft > 0 && avail === 0) return false;
      if (avail > 0) {
        this.grow(this.outLen + avail);
        const o0 = this.outBase + this.outLen, i0 = this.bp >> 3;
        this.out.set(this.inb.subarray(i0, i0 + avail), this.outLen); this.outLen += avail; this.storedLeft -= avail;
        this.ev('stdata', this.bp, this.bp + avail * 8, { n: avail, o0, o1: o0 + avail }); this.bp += avail * 8;
        this.blk.nsym += avail;
      }
      if (this.storedLeft === 0) this.endBlock();
      return true;
    }
    endBlock() {
      this.blk.e = this.base + this.bp; this.blk.outEnd = this.outBase + this.outLen;
      this.state = this.final ? S.FINISH : S.BLOCK;
    }

    /** The symbol loop. Each symbol is decoded as a unit; if its bits are not all there yet the position rolls back to its start. */
    codes() {
      const buf = this.inb, end = this.inLen * 8, lt = this.lt, lm = this.lmask, dt = this.dt, dm = this.dmask, tr = this.trace;
      let bp = this.bp, out = this.out, op = this.outLen, cap = out.length, limOp = this.maxOutput - this.outBase, lim = Math.min(cap, limOp), status = 0, n = 0;
      for (;;) {
        const i = bp >> 3, w = (buf[i] | buf[i + 1] << 8 | buf[i + 2] << 16 | buf[i + 3] << 24) >>> (bp & 7);
        const e = lt[w & lm], l = e >>> 16;
        if (l === 0) { if (end - bp >= this.lmax) { this.bp = bp; this.outLen = op; this.blk.nsym += n; throw this.err_('invalid literal/length code'); } status = 1; break; }
        const sym = e & 0xffff; let p2 = bp + l;
        if (sym < 256) {
          if (p2 > end) { status = 1; break; }
          if (op >= lim) { this.outLen = op; this.grow(op + 1); out = this.out; cap = out.length; lim = Math.min(cap, limOp); }
          if (tr) this.ev('lit', bp, p2, { sym, l, v: sym, o0: this.outBase + op, o1: this.outBase + op + 1 });
          out[op++] = sym; bp = p2; n++; continue;
        }
        if (sym === 256) { if (p2 > end) { status = 1; break; } if (tr) this.ev('eob', bp, p2, { sym, l, o0: this.outBase + op, o1: this.outBase + op }); bp = p2; n++; status = 2; break; }
        if (sym > 285) { this.bp = bp; this.outLen = op; throw this.err_('invalid literal/length code'); }
        const li = sym - 257, eb = LEXT[li], len = LBASE[li] + (eb ? (w >>> l) & ((1 << eb) - 1) : 0), pl = p2 + eb;
        const j = pl >> 3, w2 = (buf[j] | buf[j + 1] << 8 | buf[j + 2] << 16 | buf[j + 3] << 24) >>> (pl & 7);
        const e2 = dt[w2 & dm], l2 = e2 >>> 16;
        if (l2 === 0) { if (end - pl >= Math.max(1, this.dmax)) { this.bp = bp; this.outLen = op; throw this.err_('invalid distance code'); } status = 1; break; }
        const ds = e2 & 0xffff;
        if (ds > 29) { this.bp = bp; this.outLen = op; throw this.err_('invalid distance code'); }
        const db = DEXT[ds], pd = pl + l2, pe = pd + db;
        if (pe > end) { status = 1; break; }
        const dist = DBASE[ds] + (db ? peek(buf, pd, db) : 0);
        if (dist > op) { this.bp = bp; this.outLen = op; throw this.err_('invalid distance too far back'); }
        if (op + len > lim) { this.outLen = op; this.grow(op + len); out = this.out; cap = out.length; lim = Math.min(cap, limOp); }
        if (tr) {
          const o0 = this.outBase + op, o1 = o0 + len;
          this.ev('len', bp, p2, { sym, l, v: len, o0, o1 }); if (eb) this.ev('lenx', p2, pl, { v: len - LBASE[li], nb: eb, o0, o1 });
          this.ev('dist', pl, pd, { sym: ds, l: l2, v: dist, o0, o1 }); if (db) this.ev('distx', pd, pe, { v: dist - DBASE[ds], nb: db, o0, o1 });
        }
        if (dist === 1) out.fill(out[op - 1], op, op + len);
        else if (dist >= len && len > 12) out.copyWithin(op, op - dist, op - dist + len);
        else for (let k = 0, s = op - dist; k < len; k++) out[op + k] = out[s + k];
        op += len; bp = pe; n++;
      }
      this.bp = bp; this.outLen = op; this.blk.nsym += n;
      if (status === 2) { this.endBlock(); return true; }
      return false;
    }
    finishStream() {
      const pad = (8 - (this.bp & 7)) & 7;
      if (pad) { this.ev('pad', this.bp, this.bp + pad, {}); this.bp += pad; }
      this.state = this.container === 'raw' || this.container === null ? S.DONE : S.TRAILER;
      return true;
    }
    readTrailer() {
      const b = this.inb, end = this.inLen * 8, p = this.bp, i = p >> 3;
      this.sum();
      if (this.container === 'zlib') {
        if (p + 32 > end) return false;
        const v = ((b[i] << 24) | b[i + 1] << 16 | b[i + 2] << 8 | b[i + 3]) >>> 0;
        if (v !== this.adler) throw this.err_('incorrect data check (adler32)');
        this.ev('tail', p, p + 32, { name: 'ADLER32', v, d: 'checksum of the uncompressed data' }); this.bp += 32; this.state = S.DONE;
      } else {
        if (p + 64 > end) return false;
        const crc = (b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24) >>> 0, sz = (b[i + 4] | b[i + 5] << 8 | b[i + 6] << 16 | b[i + 7] << 24) >>> 0;
        if (crc !== this.crc) throw this.err_('incorrect data check (crc32)');
        if (sz !== this.isize) throw this.err_('incorrect length check');
        this.ev('tail', p, p + 32, { name: 'CRC32', v: crc, d: 'checksum of the uncompressed data' }); this.ev('tail', p + 32, p + 64, { name: 'ISIZE', v: sz, d: 'uncompressed size mod 2^32' });
        this.bp += 64; this.state = S.MEMBER;
      }
      return true;
    }
    nextMember() {
      const avail = this.inLen - (this.bp >> 3);
      if (avail < 2) { if (this.ended) { this.state = S.DONE; return true; } return false; }
      const i = this.bp >> 3;
      if (this.inb[i] === 0x1f && this.inb[i + 1] === 0x8b) { this.state = S.HEAD; return true; }
      this.state = S.DONE; return true;
    }
  }

  function run(data, o) {
    const inf = new Inflater(o); inf.write(data); inf.end();
    if (o && o.info) o.info.inflater = inf;
    return inf.result();
  }
  const inflateRaw = (d, o) => run(d, Object.assign({}, o, { format: 'raw' }));
  const inflateZlib = (d, o) => run(d, Object.assign({}, o, { format: 'zlib' }));
  const inflateGzip = (d, o) => run(d, Object.assign({}, o, { format: 'gzip' }));
  const inflateAuto = (d, o) => run(d, Object.assign({}, o, { format: 'auto' }));

  /** Decode with full annotation. Never throws: returns {data, events, blocks, totalBits, error}. Events tile [0, totalBits) exactly. */
  function annotate(data, o) {
    o = Object.assign({ format: 'auto', maxOutput: 1 << 24 }, o, { trace: true });
    const inf = new Inflater(o); let error = null;
    try { inf.write(data); inf.end(); } catch (e) { error = e; }
    return { data: inf.result(), events: inf.trace, blocks: inf.blocks, totalBits: inf.consumedBits, container: inf.container, error, cut: !!inf.traceCut, trailing: inf.trailing };
  }

  /** Short human text for an event (used by the Bit explorer and the tests). */
  function describe(ev) {
    const ch = (v) => (v >= 32 && v < 127 ? "'" + String.fromCharCode(v) + "'" : '0x' + v.toString(16).padStart(2, '0'));
    switch (ev.k) {
      case 'bfinal': return ev.v ? 'BFINAL = 1: the last block' : 'BFINAL = 0: more blocks follow';
      case 'btype': return 'BTYPE = ' + ev.v + ': ' + ['stored (raw bytes)', 'fixed Huffman codes', 'dynamic Huffman codes', 'reserved'][ev.v];
      case 'hlit': return 'HLIT: ' + ev.v + ' literal/length codes (257 + ' + (ev.v - 257) + ')';
      case 'hdist': return 'HDIST: ' + ev.v + ' distance codes (1 + ' + (ev.v - 1) + ')';
      case 'hclen': return 'HCLEN: ' + ev.v + ' code-length code lengths (4 + ' + (ev.v - 4) + ')';
      case 'clen': return 'code-length code ' + ev.sym + ' has length ' + ev.v + (ev.v ? '' : ' (unused)');
      case 'lens': return ev.sym < 16 ? 'length of symbol ' + ev.i + ' = ' + ev.v : ev.sym === 16 ? 'repeat previous length ' + ev.n + ' times (from symbol ' + ev.i + ')' : 'run of ' + ev.n + ' zero lengths (from symbol ' + ev.i + ')';
      case 'lensx': return 'repeat count extra bits = ' + ev.v + ' (so ' + ev.n + ' repeats)';
      case 'lit': return 'literal ' + ch(ev.v) + ' (symbol ' + ev.sym + ', ' + ev.l + '-bit code)';
      case 'len': return 'length ' + ev.v + ' (symbol ' + ev.sym + ', ' + ev.l + '-bit code)';
      case 'lenx': return 'length extra bits = ' + ev.v + ' (' + ev.nb + ' bits)';
      case 'dist': return 'distance ' + ev.v + ' (code ' + ev.sym + ', ' + ev.l + '-bit code)';
      case 'distx': return 'distance extra bits = ' + ev.v + ' (' + ev.nb + ' bits)';
      case 'eob': return 'end of block (symbol 256)';
      case 'stlen': return 'LEN = ' + ev.v + ' stored bytes';
      case 'stnlen': return 'NLEN = ' + ev.v + ' (ones\' complement of LEN)';
      case 'stdata': return ev.n + ' stored byte' + (ev.n === 1 ? '' : 's') + ', copied as they are';
      case 'pad': return 'padding up to the next byte boundary';
      case 'hdr': return ev.name + ': ' + ev.d;
      case 'tail': return ev.name + ': ' + ev.d;
    }
    return ev.k;
  }
  const KIND_GROUP = { bfinal: 'block', btype: 'block', hlit: 'table', hdist: 'table', hclen: 'table', clen: 'cl', lens: 'lens', lensx: 'lens', lit: 'lit', len: 'len', lenx: 'len', dist: 'dist', distx: 'dist', eob: 'eob', stlen: 'stored', stnlen: 'stored', stdata: 'stdata', pad: 'pad', hdr: 'hdr', tail: 'tail' };

  return { Inflater, InflateError, inflateRaw, inflateZlib, inflateGzip, inflateAuto, annotate, describe, KIND_GROUP, buildTable };
});
