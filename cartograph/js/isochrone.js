/* CARTOGRAPH - isochrone.js : "how far can I get in N minutes".
 *  1. Dijkstra gives the travel time to every node.
 *  2. A raster travel-time field: a cell's time is the best of (time at a point on a nearby street + walking from that street).
 *     Streets are used along their direction of travel; motorways and ramps are not walkable; water cells are unreachable.
 *  3. Marching squares on that field gives closed contour rings for each time level (linear interpolation along cell edges,
 *     Chaikin-smoothed). Even-odd filling handles holes. Pure, UMD.
 *  Accuracy: the field is exactly the minimum over streets of (time + distance/walk), which is 1/walk Lipschitz, so a contour
 *  point is within about one cell/walk of its level: with 24 m cells and 1.4 m/s walking that is ~17 s. Tests measure this. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'), require('./graph.js'));
  else { root.Cg = root.Cg || {}; root.Cg.isochrone = factory(root.Cg.util, root.Cg.graph); }
})(typeof self !== 'undefined' ? self : this, function (U, Graph) {
  'use strict';
  const { segDist } = U;
  const MOTORWAY = 0, LINK = 5;
  const LEVELS = [300, 600, 900, 1200];

  /** Raster of travel times (seconds). times = node travel times from dijkstraAll; w = the same weights used for them. */
  function timeField(g, times, w, opt) {
    opt = opt || {};
    const cell = opt.cell || 24, walk = opt.walk || 1.4, maxWalk = opt.maxWalk || 120, maxT = opt.maxT || 1200, isWater = opt.isWater || (() => false);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let v = 0; v < g.n; v++) if (times[v] <= maxT) { if (g.x[v] < x0) x0 = g.x[v]; if (g.x[v] > x1) x1 = g.x[v]; if (g.y[v] < y0) y0 = g.y[v]; if (g.y[v] > y1) y1 = g.y[v]; }
    if (x0 === Infinity) return null;
    x0 -= maxWalk + cell; y0 -= maxWalk + cell; x1 += maxWalk + cell; y1 += maxWalk + cell;
    const nx = Math.ceil((x1 - x0) / cell) + 1, ny = Math.ceil((y1 - y0) / cell) + 1;
    const F = new Float64Array(nx * ny).fill(Infinity), out = { t: 0 };
    for (let e = 0; e < g.m; e++) {
      const a = g.from[e], b = g.to[e], tu = times[a];
      if (!(tu <= maxT) || w[e] === Infinity || g.cls[e] === MOTORWAY || g.cls[e] === LINK) continue;
      const ax = g.x[a], ay = g.y[a], bx = g.x[b], by = g.y[b], we = w[e];
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - maxWalk - x0) / cell)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + maxWalk - x0) / cell));
      const j0 = Math.max(0, Math.floor((Math.min(ay, by) - maxWalk - y0) / cell)), j1 = Math.min(ny - 1, Math.ceil((Math.max(ay, by) + maxWalk - y0) / cell));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const d = segDist(x0 + i * cell, y0 + j * cell, ax, ay, bx, by, out); if (d > maxWalk) continue;
        const tau = tu + out.t * we + d / walk, k = j * nx + i; if (tau < F[k]) F[k] = tau;
      }
    }
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (F[j * nx + i] !== Infinity && isWater(x0 + i * cell, y0 + j * cell)) F[j * nx + i] = Infinity;
    return { F, nx, ny, x0, y0, cell, walk, maxWalk };
  }

  // case -> pairs of cell edges (0 bottom, 1 right, 2 top, 3 left); 5 and 10 are saddles handled separately
  const CASES = [[], [[3, 0]], [[0, 1]], [[3, 1]], [[1, 2]], null, [[0, 2]], [[3, 2]], [[3, 2]], [[0, 2]], null, [[1, 2]], [[3, 1]], [[0, 1]], [[3, 0]], []];

  /** Marching squares at one level. Returns closed rings as flat world-coordinate arrays (unsmoothed). */
  function contour(field, level) {
    const { nx, ny, x0, y0, cell } = field, NX = nx + 2, NY = ny + 2;
    const P = new Float64Array(NX * NY).fill(Infinity);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) P[(j + 1) * NX + i + 1] = field.F[j * nx + i];
    const inside = (v) => v <= level;
    const ptCache = new Map(), pts = [], adj = [];
    // contour point on a grid edge: kind 0 = horizontal edge (i,j)-(i+1,j), kind 1 = vertical edge (i,j)-(i,j+1)
    const point = (kind, i, j) => {
      const key = (j * NX + i) * 2 + kind; let id = ptCache.get(key); if (id !== undefined) return id;
      const a = P[j * NX + i], b = kind === 0 ? P[j * NX + i + 1] : P[(j + 1) * NX + i];
      const t = (isFinite(a) && isFinite(b) && a !== b) ? Math.min(1, Math.max(0, (level - a) / (b - a))) : 0.5;
      const gx = i - 1, gy = j - 1;
      pts.push(x0 + (gx + (kind === 0 ? t : 0)) * cell, y0 + (gy + (kind === 1 ? t : 0)) * cell);
      id = pts.length / 2 - 1; ptCache.set(key, id); adj.push([]); return id;
    };
    const edgePt = (e, i, j) => (e === 0 ? point(0, i, j) : e === 1 ? point(1, i + 1, j) : e === 2 ? point(0, i, j + 1) : point(1, i, j));
    const link = (i, j, e1, e2) => { const a = edgePt(e1, i, j), b = edgePt(e2, i, j); adj[a].push(b); adj[b].push(a); };
    for (let j = 0; j < NY - 1; j++) for (let i = 0; i < NX - 1; i++) {
      const c0 = P[j * NX + i], c1 = P[j * NX + i + 1], c2 = P[(j + 1) * NX + i + 1], c3 = P[(j + 1) * NX + i];
      const idx = (inside(c0) ? 1 : 0) | (inside(c1) ? 2 : 0) | (inside(c2) ? 4 : 0) | (inside(c3) ? 8 : 0);
      if (idx === 0 || idx === 15) continue;
      if (idx === 5 || idx === 10) {
        const fin = [c0, c1, c2, c3].map((v) => (isFinite(v) ? v : level + 60)), centreIn = (fin[0] + fin[1] + fin[2] + fin[3]) / 4 <= level;
        if (idx === 5) { if (centreIn) { link(i, j, 0, 1); link(i, j, 2, 3); } else { link(i, j, 3, 0); link(i, j, 1, 2); } }
        else if (centreIn) { link(i, j, 3, 0); link(i, j, 1, 2); } else { link(i, j, 0, 1); link(i, j, 2, 3); }
        continue;
      }
      for (const [e1, e2] of CASES[idx]) link(i, j, e1, e2);
    }
    const seen = new Uint8Array(adj.length), rings = [];
    for (let s = 0; s < adj.length; s++) {
      if (seen[s] || adj[s].length !== 2) continue;
      const ring = []; let prev = -1, cur = s;
      for (;;) {
        seen[cur] = 1; ring.push(pts[2 * cur], pts[2 * cur + 1]);
        const nb = adj[cur], nxt = nb[0] !== prev ? nb[0] : nb[1];
        if (nxt === s || seen[nxt]) break; prev = cur; cur = nxt;
      }
      if (ring.length >= 6) rings.push(ring);
    }
    return rings;
  }

  function chaikin(ring, iters) {
    let r = ring;
    for (let it = 0; it < iters; it++) {
      const n = r.length / 2, o = new Array(n * 4);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, ax = r[2 * i], ay = r[2 * i + 1], bx = r[2 * j], by = r[2 * j + 1];
        o[4 * i] = 0.75 * ax + 0.25 * bx; o[4 * i + 1] = 0.75 * ay + 0.25 * by; o[4 * i + 2] = 0.25 * ax + 0.75 * bx; o[4 * i + 3] = 0.25 * ay + 0.75 * by;
      }
      r = o;
    }
    return Float32Array.from(r);
  }

  /** Full pipeline. Returns { times, field, levels, rings: [per level: Float32Array[]], reachableNodes, ms }. */
  function isochrone(g, origin, w, opt) {
    opt = opt || {}; const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const levels = opt.levels || LEVELS, maxT = levels[levels.length - 1];
    const times = Graph.dijkstraAll(g, origin, w, maxT);
    const field = timeField(g, times, w, Object.assign({}, opt, { maxT }));
    let reach = 0; for (let v = 0; v < g.n; v++) if (times[v] <= maxT) reach++;
    const rings = field ? levels.map((L) => contour(field, L).map((r) => chaikin(r, opt.smooth === undefined ? 2 : opt.smooth))) : levels.map(() => []);
    return { origin, times, field, levels, rings, reachableNodes: reach, ms: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0 };
  }

  /** Even-odd containment across all rings of one level. */
  function contains(rings, x, y) { let c = 0; for (const r of rings) if (U.pointInPoly(x, y, r)) c++; return (c & 1) === 1; }

  /** Brute-force exact travel time to an arbitrary point (every street considered; no spatial index). Used as the test oracle. */
  function exactTime(g, times, w, x, y, opt) {
    opt = opt || {}; const walk = opt.walk || 1.4, maxWalk = opt.maxWalk || 120, out = { t: 0 };
    if (opt.isWater && opt.isWater(x, y)) return Infinity;
    let best = Infinity;
    for (let e = 0; e < g.m; e++) {
      const a = g.from[e]; if (times[a] === Infinity || w[e] === Infinity || g.cls[e] === MOTORWAY || g.cls[e] === LINK) continue;
      const b = g.to[e], d = segDist(x, y, g.x[a], g.y[a], g.x[b], g.y[b], out); if (d > maxWalk) continue;
      const tau = times[a] + out.t * w[e] + d / walk; if (tau < best) best = tau;
    }
    return best;
  }

  return { isochrone, timeField, contour, chaikin, contains, exactTime, LEVELS };
});
