/* QUORUM - util.js : seeded PRNG, hashing, binary heap. Pure, UMD (browser and node). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Qm = root.Qm || {}; root.Qm.Util = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** mulberry32: small, fast, good enough, and exactly reproducible across engines (integer maths only). */
  function mulberry32(seed) {
    let a = seed | 0;
    const f = function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    f.state = () => a; f.setState = (v) => { a = v | 0; };
    return f;
  }

  /** Mix a small integer into a 32-bit state (murmur-like finaliser step). */
  function mix32(h, n) {
    h = Math.imul(h ^ (n | 0), 0x9E3779B1);
    h ^= h >>> 15;
    h = Math.imul(h, 0x85EBCA6B);
    return h ^ (h >>> 13);
  }

  /** Two independent 32-bit lanes: 64 bits of trace hash, printed as 16 hex digits. */
  class Hasher {
    constructor() { this.a = 0x811C9DC5 | 0; this.b = 0x1B873593 | 0; this.n = 0; }
    add(x) { x |= 0; this.a = mix32(this.a, x); this.b = mix32(this.b ^ 0x5bd1e995, x + this.n); this.n++; return this; }
    addStr(s) { for (let i = 0; i < s.length; i++) this.add(s.charCodeAt(i)); return this.add(s.length); }
    hex() { return (this.a >>> 0).toString(16).padStart(8, '0') + (this.b >>> 0).toString(16).padStart(8, '0'); }
  }

  /** Stable string hash (FNV-1a, 32 bit). */
  function strHash(s) { let h = 0x811C9DC5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

  /** Canonical JSON: keys sorted, so equal states always give equal text. */
  function canon(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  }

  /** Min-heap on (time, seq) for the event queue. Items are plain objects with numeric t and s. */
  class Heap {
    constructor() { this.a = []; }
    get size() { return this.a.length; }
    push(x) {
      const a = this.a; let i = a.length; a.push(x);
      while (i > 0) { const p = (i - 1) >> 1, y = a[p]; if (y.t < x.t || (y.t === x.t && y.s < x.s)) break; a[i] = y; i = p; }
      a[i] = x;
    }
    peek() { return this.a[0]; }
    pop() {
      const a = this.a, top = a[0], last = a.pop();
      if (a.length) {
        let i = 0; const n = a.length;
        for (;;) {
          let c = 2 * i + 1; if (c >= n) break;
          if (c + 1 < n && (a[c + 1].t < a[c].t || (a[c + 1].t === a[c].t && a[c + 1].s < a[c].s))) c++;
          const y = a[c]; if (last.t < y.t || (last.t === y.t && last.s < y.s)) break;
          a[i] = y; i = c;
        }
        a[i] = last;
      }
      return top;
    }
  }

  const pct = (arr, p) => { if (!arr.length) return 0; const s = arr.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]; };

  return { mulberry32, mix32, Hasher, strHash, canon, Heap, pct };
});
