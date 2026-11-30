/* ENTROPY - huffman.js : optimal length-limited prefix codes (package-merge), plain Huffman for reference, canonical codes, and
   the merge sequence used by the tree-builder animation. UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.En = root.En || {}; root.En.huffman = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * Package-merge (Larmore and Hirschberg): optimal code lengths with every length <= maxLen.
   * Symbols with freq 0 get length 0. One used symbol gets length 1. Cost-minimal among all prefix codes with the limit.
   */
  function limitedLengths(freq, maxLen) {
    const len = new Uint8Array(freq.length), idx = [];
    for (let i = 0; i < freq.length; i++) if (freq[i] > 0) idx.push(i);
    idx.sort((a, b) => freq[a] - freq[b] || a - b);
    const n = idx.length;
    if (n === 0) return len;
    if (n === 1) { len[idx[0]] = 1; return len; }
    if (n > Math.pow(2, maxLen)) throw new Error('cannot fit ' + n + ' symbols in ' + maxLen + ' bits');
    const lw = idx.map((i) => freq[i]);
    // lists[d] = items of denomination 2^-d, as parallel arrays: weight and "is a leaf"
    const W = new Array(maxLen + 2), F = new Array(maxLen + 2);
    W[maxLen] = lw.slice(); F[maxLen] = new Uint8Array(n).fill(1);
    for (let d = maxLen - 1; d >= 1; d--) {
      const pw = W[d + 1], np = pw.length >> 1, total = n + np;
      const w = new Array(total), f = new Uint8Array(total);
      let a = 0, b = 0, k = 0;
      while (a < n || b < np) {
        const pkg = b < np ? pw[2 * b] + pw[2 * b + 1] : Infinity;
        if (a < n && lw[a] <= pkg) { w[k] = lw[a++]; f[k++] = 1; } else { w[k] = pkg; f[k++] = 0; b++; }
      }
      W[d] = w; F[d] = f;
    }
    let take = 2 * n - 2;
    for (let d = 1; d <= maxLen; d++) {
      const f = F[d]; let c = 0;
      for (let i = 0; i < take; i++) c += f[i];
      for (let i = 0; i < c; i++) len[idx[i]]++;
      take = 2 * (take - c);
    }
    return len;
  }

  /** Ordinary Huffman code lengths (no limit), the textbook optimum. Two-queue construction. */
  function huffmanLengths(freq) {
    const len = new Uint8Array(freq.length), idx = [];
    for (let i = 0; i < freq.length; i++) if (freq[i] > 0) idx.push(i);
    idx.sort((a, b) => freq[a] - freq[b] || a - b);
    const n = idx.length;
    if (n === 0) return len;
    if (n === 1) { len[idx[0]] = 1; return len; }
    const w = new Array(2 * n - 1), parent = new Int32Array(2 * n - 1).fill(-1);
    for (let i = 0; i < n; i++) w[i] = freq[idx[i]];
    let q1 = 0, q2 = n, next = n;
    const pick = () => (q1 < n && (q2 >= next || w[q1] <= w[q2])) ? q1++ : q2++;
    while (next < 2 * n - 1) { const a = pick(), b = pick(); w[next] = w[a] + w[b]; parent[a] = parent[b] = next++; }
    for (let i = 0; i < n; i++) { let d = 0, p = i; while (parent[p] >= 0) { p = parent[p]; d++; } len[idx[i]] = d; }
    return len;
  }

  /** Like limitedLengths but guarantees at least two used symbols (DEFLATE decoders reject some one-symbol trees). */
  function deflateLengths(freq, maxLen) {
    let used = 0; for (let i = 0; i < freq.length; i++) if (freq[i] > 0) used++;
    if (used >= 2) return limitedLengths(freq, maxLen);
    const f = Array.from(freq);
    for (let i = 0; i < f.length && used < 2; i++) if (f[i] === 0) { f[i] = 1; used++; }
    return limitedLengths(f, maxLen);
  }

  /** Canonical codes (RFC 1951 3.2.2): returns {code, len} with MSB-first code values. */
  function canonical(lengths) {
    let max = 0; for (const l of lengths) if (l > max) max = l;
    const count = new Uint32Array(max + 2), next = new Uint32Array(max + 2), code = new Uint32Array(lengths.length);
    for (const l of lengths) if (l) count[l]++;
    let c = 0;
    for (let b = 1; b <= max; b++) { c = (c + count[b - 1]) << 1; next[b] = c; }
    for (let i = 0; i < lengths.length; i++) if (lengths[i]) code[i] = next[lengths[i]]++;
    return { code, len: lengths };
  }
  function reverseBits(v, n) { let r = 0; for (let i = 0; i < n; i++) { r = (r << 1) | (v & 1); v >>>= 1; } return r; }
  /** Codes reversed for an LSB-first bit writer (what DEFLATE transmits). */
  function canonicalLSB(lengths) {
    const c = canonical(lengths), out = new Uint32Array(lengths.length);
    for (let i = 0; i < lengths.length; i++) if (lengths[i]) out[i] = reverseBits(c.code[i], lengths[i]);
    return out;
  }
  /** Kraft sum as an integer scaled by 2^maxLen: complete code <=> equals 2^maxLen. Returns [sum, 2^maxLen]. */
  function kraft(lengths, scaleBits) {
    let s = 0, m = scaleBits || 0;
    if (!m) for (const l of lengths) if (l > m) m = l;
    for (const l of lengths) if (l) s += Math.pow(2, m - l);
    return [s, Math.pow(2, m)];
  }
  function cost(freq, lengths) { let c = 0; for (let i = 0; i < freq.length; i++) c += freq[i] * lengths[i]; return c; }

  /**
   * The Huffman construction as an explicit sequence of merges, for the animation: nodes 0..n-1 are leaves (symbols sorted by
   * frequency), each step merges the two lightest roots. Returns {leaves:[{sym,freq}], steps:[{a,b,id,w}], lengths}.
   */
  function huffmanSteps(freq) {
    const leaves = []; for (let i = 0; i < freq.length; i++) if (freq[i] > 0) leaves.push({ sym: i, freq: freq[i] });
    leaves.sort((a, b) => a.freq - b.freq || a.sym - b.sym);
    const steps = [], roots = leaves.map((l, i) => ({ id: i, w: l.freq }));
    let id = leaves.length;
    while (roots.length > 1) {
      roots.sort((a, b) => a.w - b.w || a.id - b.id);
      const a = roots.shift(), b = roots.shift(), node = { id: id++, w: a.w + b.w };
      steps.push({ a: a.id, b: b.id, id: node.id, w: node.w }); roots.push(node);
    }
    return { leaves, steps, lengths: huffmanLengths(freq) };
  }
  return { limitedLengths, huffmanLengths, deflateLengths, canonical, canonicalLSB, reverseBits, kraft, cost, huffmanSteps };
});
