/* CARTOGRAPH - util.js : seeded RNG, noise, binary heap and small geometry helpers. Pure, UMD (browser, worker, node). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Cg = root.Cg || {}; root.Cg.util = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /** Integer hash of up to three ints -> [0,1). */
  function hash2(a, b, c) {
    let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul((c | 0) + 0x9e3779b9, 0x85ebca6b);
    h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  }
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  /** Smooth value noise in [0,1]. */
  function vnoise(x, y, seed) {
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = hash2(x0, y0, seed), b = hash2(x0 + 1, y0, seed), c = hash2(x0, y0 + 1, seed), d = hash2(x0 + 1, y0 + 1, seed);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  }
  function fbm(x, y, seed, oct) {
    let s = 0, a = 0.5, f = 1, n = 0;
    for (let i = 0; i < (oct || 3); i++) { s += a * vnoise(x * f, y * f, seed + i * 31); n += a; a *= 0.5; f *= 2; }
    return s / n;
  }

  /** Binary min-heap of (key, value) pairs in typed arrays; duplicates allowed (lazy deletion). */
  class MinHeap {
    constructor(cap) { this.k = new Float64Array(cap || 512); this.v = new Int32Array(cap || 512); this.n = 0; this.topKey = 0; }
    clear() { this.n = 0; }
    push(key, val) {
      if (this.n === this.k.length) {
        const k2 = new Float64Array(this.n * 2), v2 = new Int32Array(this.n * 2); k2.set(this.k); v2.set(this.v); this.k = k2; this.v = v2;
      }
      const k = this.k, v = this.v; let i = this.n++;
      while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
      k[i] = key; v[i] = val;
    }
    peekKey() { return this.n ? this.k[0] : Infinity; }
    /** Removes the minimum and returns its value; its key is left in this.topKey. */
    pop() {
      const k = this.k, v = this.v, rv = v[0]; this.topKey = k[0];
      const n = --this.n;
      if (n > 0) {
        const key = k[n], val = v[n]; let i = 0;
        for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= key) break; k[i] = k[c]; v[i] = v[c]; i = c; }
        k[i] = key; v[i] = val;
      }
      return rv;
    }
  }

  const R_EARTH = 6371008.8;
  function haversine(lat1, lon1, lat2, lon2) {
    const p = Math.PI / 180, dLat = (lat2 - lat1) * p, dLon = (lon2 - lon1) * p;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin(dLon / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  /** Distance from point to segment, plus the clamped parameter along it. */
  function segDist(px, py, ax, ay, bx, by, out) {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = ax + dx * t - px, qy = ay + dy * t - py;
    if (out) out.t = t;
    return Math.sqrt(qx * qx + qy * qy);
  }
  /** Even-odd point in polygon for a flat [x0,y0,x1,y1,...] array. */
  function pointInPoly(x, y, pts) {
    let inside = false; const n = pts.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = pts[2 * i], yi = pts[2 * i + 1], xj = pts[2 * j], yj = pts[2 * j + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  /** Compass bearing in degrees (0 = north = up the screen = -y, clockwise) of a vector in screen coordinates. */
  const bearing = (dx, dy) => { const b = Math.atan2(dx, -dy) * 180 / Math.PI; return b < 0 ? b + 360 : b; };
  /** Signed smallest angle from a to b in (-180, 180]; positive = clockwise (a right turn). */
  const angDiff = (a, b) => { let d = (b - a) % 360; if (d > 180) d -= 360; if (d <= -180) d += 360; return d; };

  return { mulberry32, hash2, clamp, lerp, smoothstep, vnoise, fbm, MinHeap, haversine, segDist, pointInPoly, bearing, angDiff, R_EARTH };
});
