/* ENTROPY - lz77.js : the DEFLATE match finder. Hash chains over 3-byte prefixes, a 32 KiB window, and zlib's nine effort levels
   (chain length, "good" and "nice" lengths, lazy matching). Output is a token stream.
   token: literal = byte value (0..255); match = 0x80000000 | (length-3) << 15 | (distance-1). UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.En = root.En || {}; root.En.lz77 = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const WSIZE = 32768, WMASK = WSIZE - 1, MAX_DIST = WSIZE - 262, HBITS = 15, HSIZE = 1 << HBITS, MIN_MATCH = 3, MAX_MATCH = 258, TOO_FAR = 4096;
  const MATCH_FLAG = 0x80000000;
  // level: good = chain is quartered once a match this long is already found; lazy = (fast: max insert length) stop lazy search above this;
  // nice = stop searching at this length; chain = max candidates examined; fast = greedy (no lazy matching)
  const LEVELS = [null,
    { good: 4, lazy: 4, nice: 8, chain: 4, fast: true }, { good: 4, lazy: 5, nice: 16, chain: 8, fast: true }, { good: 4, lazy: 6, nice: 32, chain: 32, fast: true },
    { good: 4, lazy: 4, nice: 16, chain: 16 }, { good: 8, lazy: 16, nice: 32, chain: 32 }, { good: 8, lazy: 16, nice: 128, chain: 128 },
    { good: 8, lazy: 32, nice: 128, chain: 256 }, { good: 32, lazy: 128, nice: 258, chain: 1024 }, { good: 32, lazy: 258, nice: 258, chain: 4096 }];

  const tokLen = (t) => ((t >>> 15) & 255) + 3;
  const tokDist = (t) => (t & 32767) + 1;
  const isMatch = (t) => (t & MATCH_FLAG) !== 0;
  const mk = (len, dist) => (MATCH_FLAG | ((len - 3) << 15) | (dist - 1)) >>> 0;

  /** Tokenise `data` (Uint8Array). level 1..9; strategy 'default' | 'rle' (distance-1 runs only) | 'huffman' (no matching). */
  function tokenize(data, level, strategy) {
    const n = data.length;
    let tok = new Uint32Array(Math.max(16, n + 1)), nt = 0;
    if (strategy === 'huffman') { for (let i = 0; i < n; i++) tok[nt++] = data[i]; return { tok, n: nt }; }
    if (strategy === 'rle') {
      for (let i = 0; i < n;) {
        let r = 0;
        if (i > 0) { const b = data[i - 1], m = Math.min(MAX_MATCH, n - i); while (r < m && data[i + r] === b) r++; }
        if (r >= MIN_MATCH) { tok[nt++] = mk(r, 1); i += r; } else tok[nt++] = data[i++];
      }
      return { tok, n: nt };
    }
    const cfg = LEVELS[Math.max(1, Math.min(9, level | 0))];
    const head = new Int32Array(HSIZE).fill(-1), prev = new Int32Array(WSIZE).fill(-1);
    const good = cfg.good, nice = cfg.nice, maxChain = cfg.chain;
    const hashAt = (i) => (Math.imul(data[i] | data[i + 1] << 8 | data[i + 2] << 16, 0x9E3779B1) >>> (32 - HBITS));
    let matchStart = 0;
    /** longest match for position pos among the chain starting at `cand`; must beat `bestLen`. Sets matchStart. */
    function longest(pos, cand, bestLen) {
      const maxLen = Math.min(MAX_MATCH, n - pos);
      let chain = bestLen >= good ? maxChain >> 2 : maxChain;
      const limit = pos - MAX_DIST;
      let best = bestLen;
      if (best >= maxLen) return maxLen;
      while (cand >= 0 && cand > limit - 1 && chain-- > 0) {
        if (data[cand + best] === data[pos + best] && data[cand] === data[pos] && data[cand + 1] === data[pos + 1]) {
          let l = 2; while (l < maxLen && data[cand + l] === data[pos + l]) l++;
          if (l > best) { best = l; matchStart = cand; if (l >= nice || l >= maxLen) break; }
        }
        const nx = prev[cand & WMASK];
        if (nx >= cand) break;
        cand = nx;
      }
      return best < maxLen ? best : maxLen;
    }
    const insert = (i) => { const h = hashAt(i), hd = head[h]; prev[i & WMASK] = hd; head[h] = i; return hd; };

    if (cfg.fast) {
      const maxInsert = cfg.lazy;
      let i = 0;
      while (i < n) {
        let hd = -1;
        if (i + 2 < n) hd = insert(i);
        let ml = 2;
        if (hd >= 0 && i - hd <= MAX_DIST) ml = longest(i, hd, 2);
        if (ml >= MIN_MATCH) {
          tok[nt++] = mk(ml, i - matchStart);
          if (ml <= maxInsert) { for (let k = 1; k < ml; k++) if (i + k + 2 < n) insert(i + k); }
          i += ml;
        } else tok[nt++] = data[i++];
      }
      return { tok, n: nt };
    }
    // lazy matching (zlib deflate_slow)
    const maxLazy = cfg.lazy;
    let matchLen = MIN_MATCH - 1, prevLen, prevStart, avail = false, i = 0;
    while (i < n) {
      let hd = -1;
      if (i + 2 < n) hd = insert(i);
      prevLen = matchLen; prevStart = matchStart; matchLen = MIN_MATCH - 1;
      if (hd >= 0 && prevLen < maxLazy && i - hd <= MAX_DIST) {
        matchLen = longest(i, hd, prevLen);
        if (matchLen === MIN_MATCH && i - matchStart > TOO_FAR) matchLen = MIN_MATCH - 1;
      }
      if (prevLen >= MIN_MATCH && matchLen <= prevLen) {
        tok[nt++] = mk(prevLen, i - 1 - prevStart);
        const end = i - 1 + prevLen;
        for (let k = i + 1; k < end; k++) if (k + 2 < n) insert(k);
        i = end; avail = false; matchLen = MIN_MATCH - 1;
      } else if (avail) { tok[nt++] = data[i - 1]; i++; }
      else { avail = true; i++; }
    }
    if (avail) tok[nt++] = data[n - 1];
    return { tok, n: nt };
  }

  /** Teaching matcher: greedy longest match inside a window of `win` bytes (brute force, no hashing). Same token format. */
  function tokenizeNaive(data, win, minLen) {
    const n = data.length, tok = new Uint32Array(n + 1); let nt = 0; minLen = minLen || 3;
    for (let i = 0; i < n;) {
      let bl = 0, bd = 0; const maxL = Math.min(MAX_MATCH, n - i);
      for (let j = Math.max(0, i - win); j < i; j++) { let l = 0; while (l < maxL && data[j + l] === data[i + l]) l++; if (l > bl || (l === bl && l >= minLen && i - j < bd)) { bl = l; bd = i - j; } }
      if (bl >= minLen) { tok[nt++] = mk(bl, bd); i += bl; } else tok[nt++] = data[i++];
    }
    return { tok, n: nt };
  }

  /** Expand tokens back to bytes (used by tests and the animation). */
  function detokenize(tok, nt) {
    let total = 0; for (let i = 0; i < nt; i++) total += isMatch(tok[i]) ? tokLen(tok[i]) : 1;
    const out = new Uint8Array(total); let o = 0;
    for (let i = 0; i < nt; i++) {
      const t = tok[i];
      if (isMatch(t)) { const l = tokLen(t), d = tokDist(t); for (let k = 0; k < l; k++, o++) out[o] = out[o - d]; } else out[o++] = t;
    }
    return out;
  }
  return { tokenize, tokenizeNaive, detokenize, tokLen, tokDist, isMatch, mk, LEVELS, WSIZE, MAX_DIST };
});
