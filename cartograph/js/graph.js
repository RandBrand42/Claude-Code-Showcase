/* CARTOGRAPH - graph.js : the routing graph (CSR adjacency over directed edges) and the textbook algorithms on it:
 * Dijkstra, A* (haversine or Euclidean heuristic), and a full single-source tree for isochrones. Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.Cg = root.Cg || {}; root.Cg.graph = factory(root.Cg.util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';
  const { MinHeap } = U;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  /** Builds the CSR routing graph from a generated city. g.ff = free-flow seconds per edge (length / limit + average signal delay). */
  function build(city) {
    const n = city.n, m = city.m, from = city.from, to = city.to;
    const outStart = new Int32Array(n + 1), inStart = new Int32Array(n + 1);
    for (let e = 0; e < m; e++) { outStart[from[e] + 1]++; inStart[to[e] + 1]++; }
    for (let i = 0; i < n; i++) { outStart[i + 1] += outStart[i]; inStart[i + 1] += inStart[i]; }
    const outEdge = new Int32Array(m), inEdge = new Int32Array(m), of = outStart.slice(0, n), inf = inStart.slice(0, n);
    for (let e = 0; e < m; e++) { outEdge[of[from[e]]++] = e; inEdge[inf[to[e]]++] = e; }
    const ff = new Float64Array(m); let vmax = 0;
    for (let e = 0; e < m; e++) { ff[e] = city.len[e] / city.speed[e] + city.delay[e]; if (city.speed[e] > vmax) vmax = city.speed[e]; }
    const g = {
      n, m, from, to, len: city.len, x: city.x, y: city.y, lat: city.lat, lon: city.lon, speed: city.speed, cls: city.cls, ename: city.ename, names: city.names, bridge: city.bridge, rev: city.rev,
      outStart, outEdge, inStart, inEdge, ff, w: Float64Array.from(ff), vmax,
      dist: new Float64Array(n), par: new Int32Array(n), stamp: new Int32Array(n), done: new Int32Array(n), gen: 0, heap: new MinHeap(1024),
    };
    g.hs = 1 / vmax;
    return g;
  }

  /** Lower bound of seconds per metre over all edges for a weight vector: the scale that keeps the A* heuristic admissible. */
  function minRate(g, w) { let r = Infinity; for (let e = 0; e < g.m; e++) { const v = w[e] / Math.max(g.len[e], 1e-9); if (v < r) r = v; } return r; }

  function pathFromPar(g, s, t) { const out = []; let v = t; while (v !== s) { const e = g.par[v]; out.push(e); v = g.from[e]; } return out.reverse(); }

  /** Dijkstra from s to t (stops when t is settled). Returns { cost, edges, settled, ms, trace? }. cost = Infinity when unreachable. */
  function dijkstra(g, s, t, w, opt) {
    w = w || g.w; opt = opt || {};
    const t0 = now(), heap = g.heap, dist = g.dist, par = g.par, stamp = g.stamp, done = g.done, from = g.from, to = g.to, os = g.outStart, oe = g.outEdge;
    const gen = ++g.gen; heap.clear();
    const trace = opt.trace ? [] : null;
    dist[s] = 0; stamp[s] = gen; par[s] = -1; heap.push(0, s); let settled = 0;
    while (heap.n) {
      const u = heap.pop(), d = heap.topKey;
      if (done[u] === gen) continue; done[u] = gen; settled++; if (trace) trace.push(u);
      if (u === t) break;
      for (let k = os[u], ke = os[u + 1]; k < ke; k++) {
        const e = oe[k], we = w[e]; if (we === Infinity) continue;
        const v = to[e], nd = d + we;
        if (stamp[v] !== gen || nd < dist[v]) { stamp[v] = gen; dist[v] = nd; par[v] = e; heap.push(nd, v); }
      }
    }
    void from;
    const ok = stamp[t] === gen && done[t] === gen;
    return { cost: ok ? dist[t] : Infinity, edges: ok ? pathFromPar(g, s, t) : [], settled, ms: now() - t0, trace: trace ? Int32Array.from(trace) : null };
  }

  /** A*. opt.heuristic = 'haversine' (default) | 'euclid' | 'none'; opt.hs = seconds-per-metre lower bound (default: free-flow top speed). */
  function astar(g, s, t, w, opt) {
    w = w || g.w; opt = opt || {};
    const t0 = now(), heap = g.heap, dist = g.dist, par = g.par, stamp = g.stamp, done = g.done, to = g.to, os = g.outStart, oe = g.outEdge;
    const kind = opt.heuristic || 'haversine';
    let hs = opt.hs !== undefined ? opt.hs : minRate(g, w); if (kind === 'none') hs = 0;
    const tx = g.x[t], ty = g.y[t], tlat = g.lat[t], tlon = g.lon[t], P = Math.PI / 180, ct = Math.cos(tlat * P);
    const lat = g.lat, lon = g.lon, X = g.x, Y = g.y, Re2 = 2 * U.R_EARTH;
    // 0.995 keeps the haversine heuristic consistent with the planar edge lengths (the lat/lon grid is equirectangular)
    const H = kind === 'haversine'
      ? (v) => { const dl = (lat[v] - tlat) * P / 2, dn = (lon[v] - tlon) * P / 2; const a = Math.sin(dl) * Math.sin(dl) + Math.cos(lat[v] * P) * ct * Math.sin(dn) * Math.sin(dn); return 0.995 * hs * Re2 * Math.asin(Math.min(1, Math.sqrt(a))); }
      : kind === 'euclid' ? (v) => hs * Math.hypot(X[v] - tx, Y[v] - ty) : () => 0;
    const gen = ++g.gen; heap.clear();
    const trace = opt.trace ? [] : null;
    const hc = g.hc || (g.hc = new Float64Array(g.n)), hg = g.hg || (g.hg = new Int32Array(g.n));
    const Hc = (v) => { if (hg[v] !== gen) { hg[v] = gen; hc[v] = H(v); } return hc[v]; };
    dist[s] = 0; stamp[s] = gen; par[s] = -1; heap.push(Hc(s), s); let settled = 0;
    while (heap.n) {
      const u = heap.pop();
      if (done[u] === gen) continue; done[u] = gen; settled++; if (trace) trace.push(u);
      if (u === t) break;
      const d = dist[u];
      for (let k = os[u], ke = os[u + 1]; k < ke; k++) {
        const e = oe[k], we = w[e]; if (we === Infinity) continue;
        const v = to[e]; if (done[v] === gen) continue;
        const nd = d + we;
        if (stamp[v] !== gen || nd < dist[v]) { stamp[v] = gen; dist[v] = nd; par[v] = e; heap.push(nd + Hc(v), v); }
      }
    }
    const ok = stamp[t] === gen && done[t] === gen;
    return { cost: ok ? dist[t] : Infinity, edges: ok ? pathFromPar(g, s, t) : [], settled, ms: now() - t0, trace: trace ? Int32Array.from(trace) : null };
  }

  /** Single-source shortest-path times to every node (cut off at maxT seconds). Returns a fresh Float64Array (Infinity = unreached). */
  function dijkstraAll(g, s, w, maxT) {
    w = w || g.w; maxT = maxT === undefined ? Infinity : maxT;
    const n = g.n, dist = new Float64Array(n).fill(Infinity), heap = new MinHeap(1024), to = g.to, os = g.outStart, oe = g.outEdge, done = new Uint8Array(n);
    dist[s] = 0; heap.push(0, s);
    while (heap.n) {
      const u = heap.pop(), d = heap.topKey; if (done[u]) continue; done[u] = 1;
      for (let k = os[u], ke = os[u + 1]; k < ke; k++) {
        const e = oe[k], we = w[e]; if (we === Infinity) continue;
        const v = to[e], nd = d + we; if (nd > maxT) continue;
        if (nd < dist[v]) { dist[v] = nd; heap.push(nd, v); }
      }
    }
    return dist;
  }

  /** Cost of an edge sequence under w, and a validity check (each edge starts where the previous ended). */
  function checkPath(g, s, t, edges, w) {
    w = w || g.w; let v = s, c = 0;
    for (const e of edges) { if (e < 0 || e >= g.m || g.from[e] !== v) return { ok: false, cost: NaN }; c += w[e]; v = g.to[e]; }
    return { ok: v === t, cost: c };
  }

  /** Nearest node to a point (linear scan is fine at this size; a grid keeps it quick for the sim's repeated queries). */
  function nearestNode(g, x, y, filter) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < g.n; i++) { if (filter && !filter(i)) continue; const dx = g.x[i] - x, dy = g.y[i] - y, d = dx * dx + dy * dy; if (d < bd) { bd = d; best = i; } }
    return best;
  }

  return { build, dijkstra, astar, dijkstraAll, checkPath, nearestNode, minRate };
});
