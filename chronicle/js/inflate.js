/* CHRONICLE - inflate.js : DEFLATE decoder (RFC 1951) and zlib wrapper (RFC 1950), written from scratch.
 * Canonical Huffman decoding with count/symbol tables; reports where the stream ended so packs can be walked without an index. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'));
  else { root.Chron = root.Chron || {}; root.Chron.inflate = factory(root.Chron.bytes); }
})(typeof window !== 'undefined' ? window : globalThis, function (B) {
  'use strict';
  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  /** Build a decoding table from code lengths: {count, symbol} as in zlib's puff.c. Throws on an over-subscribed set. */
  function build(lengths, n) {
    const count = new Uint16Array(16), symbol = new Uint16Array(n);
    for (let i = 0; i < n; i++) count[lengths[i]]++;
    let left = 1;
    for (let l = 1; l < 16; l++) { left <<= 1; left -= count[l]; if (left < 0) throw new Error('over-subscribed Huffman code'); }
    const offs = new Uint16Array(16);
    for (let l = 1; l < 15; l++) offs[l + 1] = offs[l] + count[l];
    for (let s = 0; s < n; s++) if (lengths[s]) symbol[offs[lengths[s]]++] = s;
    return { count, symbol, incomplete: left > 0 };
  }
  let FIXED = null;
  function fixedTables() {
    if (FIXED) return FIXED;
    const l = new Uint8Array(288); for (let i = 0; i < 144; i++) l[i] = 8; for (let i = 144; i < 256; i++) l[i] = 9; for (let i = 256; i < 280; i++) l[i] = 7; for (let i = 280; i < 288; i++) l[i] = 8;
    const d = new Uint8Array(30).fill(5);
    return (FIXED = { lit: build(l, 288), dist: build(d, 30) });
  }

  /** Inflate a raw deflate stream starting at `start`. Returns {data, end}: end is the index of the first byte after the stream. */
  function inflateRaw(src, start) {
    let pos = start || 0, bitbuf = 0, bitcnt = 0;
    let out = new Uint8Array(Math.max(1024, (src.length - pos) * 3)), op = 0;
    const need = (n) => { if (op + n > out.length) { const o = new Uint8Array(Math.max(out.length * 2, op + n)); o.set(out.subarray(0, op)); out = o; } };
    const bits = (n) => {
      let v = bitbuf;
      while (bitcnt < n) { if (pos >= src.length) throw new Error('unexpected end of deflate data'); v |= src[pos++] << bitcnt; bitcnt += 8; }
      bitbuf = v >>> n; bitcnt -= n;
      return v & ((1 << n) - 1);
    };
    const decode = (h) => {
      let code = 0, first = 0, index = 0;
      for (let len = 1; len <= 15; len++) {
        code |= bits(1);
        const c = h.count[len];
        if (code - c < first) return h.symbol[index + (code - first)];
        index += c; first += c; first <<= 1; code <<= 1;
      }
      throw new Error('invalid Huffman code');
    };
    const codes = (lit, dist) => {
      for (;;) {
        let sym = decode(lit);
        if (sym < 256) { need(1); out[op++] = sym; }
        else if (sym === 256) return;
        else {
          sym -= 257; if (sym >= 29) throw new Error('invalid length symbol');
          const len = LBASE[sym] + bits(LEXT[sym]);
          const ds = decode(dist); if (ds >= 30) throw new Error('invalid distance symbol');
          const d = DBASE[ds] + bits(DEXT[ds]);
          if (d > op) throw new Error('distance too far back');
          need(len);
          for (let i = 0; i < len; i++, op++) out[op] = out[op - d];
        }
      }
    };
    let last;
    do {
      last = bits(1);
      const type = bits(2);
      if (type === 0) {
        bitbuf = 0; bitcnt = 0;
        if (pos + 4 > src.length) throw new Error('truncated stored block');
        const len = src[pos] | (src[pos + 1] << 8), nlen = src[pos + 2] | (src[pos + 3] << 8); pos += 4;
        if ((len ^ 0xFFFF) !== nlen) throw new Error('stored block length mismatch');
        if (pos + len > src.length) throw new Error('truncated stored block');
        need(len); out.set(src.subarray(pos, pos + len), op); op += len; pos += len;
      } else if (type === 1) { const f = fixedTables(); codes(f.lit, f.dist); }
      else if (type === 2) {
        const nlen = bits(5) + 257, ndist = bits(5) + 1, ncode = bits(4) + 4;
        if (nlen > 286 || ndist > 30) throw new Error('bad dynamic block counts');
        const lengths = new Uint8Array(19);
        for (let i = 0; i < ncode; i++) lengths[ORDER[i]] = bits(3);
        const lencode = build(lengths, 19);
        if (lencode.incomplete && 19 - lencode.count[0] !== 1) throw new Error('incomplete code-length code');
        const ll = new Uint8Array(320);
        for (let i = 0; i < nlen + ndist;) {
          const sym = decode(lencode);
          if (sym < 16) ll[i++] = sym;
          else {
            let len = 0, rep;
            if (sym === 16) { if (i === 0) throw new Error('repeat with no previous length'); len = ll[i - 1]; rep = 3 + bits(2); }
            else if (sym === 17) rep = 3 + bits(3); else rep = 11 + bits(7);
            if (i + rep > nlen + ndist) throw new Error('too many code lengths');
            while (rep--) ll[i++] = len;
          }
        }
        if (ll[256] === 0) throw new Error('no end-of-block code');
        const lit = build(ll.subarray(0, nlen), nlen), dist = build(ll.subarray(nlen, nlen + ndist), ndist);
        if (lit.incomplete && nlen - lit.count[0] !== 1) throw new Error('incomplete literal/length code');
        if (dist.incomplete && ndist - dist.count[0] !== 1) throw new Error('incomplete distance code');
        codes(lit, dist);
      } else throw new Error('invalid block type');
    } while (!last);
    pos -= bitcnt >> 3; // whole bytes still in the bit buffer were read ahead of the stream end
    return { data: out.slice(0, op), end: pos };
  }

  /** zlib stream: 2-byte header, deflate data, Adler-32. */
  function zlibDecompress(src, start) {
    start = start || 0;
    if (src.length - start < 6) throw new Error('zlib stream too short');
    const cmf = src[start], flg = src[start + 1];
    if ((cmf & 15) !== 8) throw new Error('not a deflate zlib stream');
    if (((cmf << 8) | flg) % 31) throw new Error('bad zlib header check');
    if (flg & 32) throw new Error('preset dictionary not supported');
    const r = inflateRaw(src, start + 2);
    if (r.end + 4 > src.length) throw new Error('missing Adler-32');
    if (B.adler32(r.data) !== B.rd32(src, r.end)) throw new Error('Adler-32 mismatch');
    return { data: r.data, end: r.end + 4, header: [cmf, flg] };
  }
  return { inflateRaw, zlibDecompress };
});
