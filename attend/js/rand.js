/* ATTEND - rand.js : seeded random numbers and small numeric helpers shared by every module. Pure UMD: window.Attend.rand / require(). */
(function (g) {
  'use strict';
  const isNode = typeof module === 'object' && module.exports;

  /** mulberry32: a tiny, fast, well-mixed 32-bit generator. Returns a function giving floats in [0,1). */
  function mulberry32(seed) {
    let a = seed >>> 0;
    const f = function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    f.getState = () => a; f.setState = (v) => { a = v >>> 0; }; // so a checkpoint can resume the exact random stream
    return f;
  }
  /** Standard normal samples via Box-Muller; the generator keeps the spare value so the sequence is a pure function of the seed. */
  function normal(rng) {
    let spare = null;
    return function () {
      if (spare !== null) { const s = spare; spare = null; return s; }
      let u = 0; while (u === 0) u = rng();
      const v = rng(), r = Math.sqrt(-2 * Math.log(u)), th = 2 * Math.PI * v;
      spare = r * Math.sin(th); return r * Math.cos(th);
    };
  }
  /** Derive an independent 32-bit seed from a seed and a stream label (FNV-1a over the label, mixed with the seed). */
  function derive(seed, label) {
    let h = 2166136261 ^ (seed >>> 0);
    for (let i = 0; i < label.length; i++) { h ^= label.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    h ^= h >>> 15; h = Math.imul(h, 2246822519) >>> 0; h ^= h >>> 13;
    return h >>> 0;
  }
  const randInt = (rng, n) => Math.floor(rng() * n);
  const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
  function shuffle(rng, arr) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = arr[i]; arr[i] = arr[j]; arr[j] = t; } return arr; }

  const api = { mulberry32, normal, derive, randInt, pick, shuffle };
  if (isNode) module.exports = api; else { g.Attend = g.Attend || {}; g.Attend.rand = api; }
})(typeof self !== 'undefined' ? self : this);
