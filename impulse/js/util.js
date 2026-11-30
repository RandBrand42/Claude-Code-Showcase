/* IMPULSE - util.js : constants, seeded RNG, a bit-exact state hasher, small numeric helpers. Pure, UMD (browser and node). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Impulse = root.Impulse || {}; root.Impulse.Util = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** Engine tolerances (metres). */
  const LINEAR_SLOP = 0.005;
  const ANGULAR_SLOP = 2 / 180 * Math.PI;
  const SPECULATIVE_MARGIN = 0.02;      // contacts are generated up to this separation and treated speculatively
  const AABB_MARGIN = 0.1;              // fat AABB extension
  const AABB_PREDICT = 2;               // displacement multiplier for the fat AABB
  const MAX_ANGULAR_CORRECTION = 8 / 180 * Math.PI;
  const MAX_LINEAR_CORRECTION = 0.2;
  const TWO_PI = Math.PI * 2;

  /** mulberry32: small, fast, deterministic. Used by scenes and tests, never inside World.step. */
  function makeRng(seed) {
    let a = seed | 0;
    const r = function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    r.range = (lo, hi) => lo + (hi - lo) * r();
    r.int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
    r.pick = (arr) => arr[Math.floor(r() * arr.length)];
    r.normal = () => { let u = 0; while (u === 0) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(TWO_PI * r()); };
    return r;
  }

  /** Bit-exact hasher over doubles and ints (two independent 32-bit FNV-style lanes, printed as 16 hex digits). */
  class Hasher {
    constructor() { this.h1 = 0x811c9dc5 | 0; this.h2 = 0x9747b28c | 0; this.f = new Float64Array(1); this.u = new Uint32Array(this.f.buffer); }
    _mix(w) {
      this.h1 = Math.imul(this.h1 ^ w, 16777619);
      this.h2 = Math.imul(this.h2 ^ ((w << 13) | (w >>> 19)), 0x85ebca6b) + 0x27d4eb2f | 0;
      this.h2 ^= this.h2 >>> 15;
    }
    num(x) { this.f[0] = x; this._mix(this.u[0]); this._mix(this.u[1]); return this; }
    int(i) { this._mix(i | 0); return this; }
    hex() { return (this.h1 >>> 0).toString(16).padStart(8, '0') + (this.h2 >>> 0).toString(16).padStart(8, '0'); }
  }

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const lerp = (a, b, t) => a + (b - a) * t;

  return { LINEAR_SLOP, ANGULAR_SLOP, SPECULATIVE_MARGIN, AABB_MARGIN, AABB_PREDICT, MAX_ANGULAR_CORRECTION, MAX_LINEAR_CORRECTION, TWO_PI, makeRng, Hasher, clamp, lerp };
});
