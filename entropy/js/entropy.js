/* ENTROPY - entropy.js : empirical Shannon entropy of a byte string, order 0, 1 and 2 (conditional on the previous 0, 1 or 2 bytes).
   These are lower bounds for a coder that uses a fixed model of that order and gets the model for free; real coders pay for the model. UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.En = root.En || {}; root.En.entropy = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const L2 = Math.log2;
  /** Order-0: H = -sum p log2 p, bits per byte. */
  function h0(d) {
    const n = d.length; if (!n) return 0; const c = new Float64Array(256); for (let i = 0; i < n; i++) c[d[i]]++;
    let h = 0; for (let i = 0; i < 256; i++) if (c[i]) h -= (c[i] / n) * L2(c[i] / n); return h;
  }
  /** Order-1: H(X | previous byte), averaged over positions 1..n-1. */
  function h1(d) {
    const n = d.length; if (n < 2) return 0; const pair = new Float64Array(65536), ctx = new Float64Array(256);
    for (let i = 1; i < n; i++) { pair[(d[i - 1] << 8) | d[i]]++; ctx[d[i - 1]]++; }
    let bits = 0; for (let k = 0; k < 65536; k++) if (pair[k]) bits -= pair[k] * L2(pair[k] / ctx[k >> 8]);
    return bits / (n - 1);
  }
  /** Order-2: H(X | previous two bytes), averaged over positions 2..n-1 (sort-and-count, so it stays fast and exact on large inputs). */
  function h2(d) {
    const n = d.length; if (n < 3) return 0; const keys = new Int32Array(n - 2);
    for (let i = 2; i < n; i++) keys[i - 2] = (d[i - 2] << 16) | (d[i - 1] << 8) | d[i];
    keys.sort(); let bits = 0, i = 0;
    while (i < keys.length) {
      const ctx = keys[i] >> 8; let j = i, tot = 0; const runs = [];
      while (j < keys.length && (keys[j] >> 8) === ctx) { let k = j; while (k < keys.length && keys[k] === keys[j]) k++; runs.push(k - j); tot += k - j; j = k; }
      for (const r of runs) bits -= r * L2(r / tot);
      i = j;
    }
    return bits / (n - 2);
  }
  /** {h0,h1,h2} in bits per byte and the matching size bounds in bytes (the first `order` bytes are counted raw). */
  function measure(d) {
    const n = d.length, a = h0(d), b = h1(d), c = h2(d);
    return { n, h0: a, h1: b, h2: c, bound0: (n * a) / 8, bound1: (8 + (n - 1) * b) / 8 * (n > 0 ? 1 : 0), bound2: n >= 2 ? (16 + (n - 2) * c) / 8 : n };
  }
  return { h0, h1, h2, measure };
});
