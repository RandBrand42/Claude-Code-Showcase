/* CARTOGRAPH - ch.js : contraction hierarchies.
 *  1. build()      classic CH: nodes are contracted in order of an edge-difference priority (lazy updates), with bounded witness
 *                  searches deciding which shortcuts are needed. Static weights.
 *  2. query()      bidirectional Dijkstra on the upward graphs, then recursive unpacking of shortcuts into original edges.
 *  3. buildCCH() / customise() / queryCCH()   the same node order turned into a *customisable* hierarchy: the shortcut skeleton is
 *                  weight independent (all lower triangles), so when traffic changes edge weights only a cheap bottom-up pass
 *                  over the triangles is needed, not a new contraction. Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.Cg = root.Cg || {}; root.Cg.ch = factory(root.Cg.util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';
  const { MinHeap } = U;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  /** Classic CH with witness searches. weights default to g.ff. Returns a plain object of typed arrays (structured-clone friendly). */
  function build(g, opts) {
    opts = opts || {};
    const t0 = now(), n = g.n, m = g.m, w0 = opts.weights || g.ff, from = g.from, to = g.to;
    let cap = m * 3 + 1024, ef = new Int32Array(cap), et = new Int32Array(cap), ew = new Float64Array(cap), ec1 = new Int32Array(cap), ec2 = new Int32Array(cap), eo = new Int32Array(cap), ne = 0;
    const grow = () => {
      cap *= 2;
      const f = (A, T) => { const B = new T(cap); B.set(A); return B; };
      ef = f(ef, Int32Array); et = f(et, Int32Array); ew = f(ew, Float64Array); ec1 = f(ec1, Int32Array); ec2 = f(ec2, Int32Array); eo = f(eo, Int32Array);
    };
    const outL = new Array(n), inL = new Array(n); for (let i = 0; i < n; i++) { outL[i] = []; inL[i] = []; }
    const pair = new Map();
    const addEdge = (u, v, w, c1, c2, o) => {
      const key = u * n + v, ex = pair.get(key);
      if (ex !== undefined) { if (w < ew[ex]) { ew[ex] = w; ec1[ex] = c1; ec2[ex] = c2; eo[ex] = o; } return ex; }
      if (ne === cap) grow();
      ef[ne] = u; et[ne] = v; ew[ne] = w; ec1[ne] = c1; ec2[ne] = c2; eo[ne] = o; pair.set(key, ne); outL[u].push(ne); inL[v].push(ne); return ne++;
    };
    for (let e = 0; e < m; e++) { if (from[e] === to[e] || w0[e] === Infinity) continue; addEdge(from[e], to[e], w0[e], -1, -1, e); }

    const contracted = new Uint8Array(n), level = new Int32Array(n), cnb = new Int32Array(n), rank = new Int32Array(n).fill(-1);
    const wd = new Float64Array(n), wst = new Int32Array(n); let wgen = 0; const wheap = new MinHeap(256);
    const witness = (u, skip, limit, maxSettle) => {
      wgen++; wheap.clear(); wd[u] = 0; wst[u] = wgen; wheap.push(0, u); let settled = 0;
      while (wheap.n) {
        const x = wheap.pop(), d = wheap.topKey; if (d > wd[x]) continue; if (d > limit) break; if (++settled > maxSettle) break;
        const L = outL[x];
        for (let k = 0; k < L.length; k++) {
          const id = L[k], v = et[id]; if (v === skip || contracted[v]) continue;
          const nd = d + ew[id];
          if (wst[v] !== wgen || nd < wd[v]) { wst[v] = wgen; wd[v] = nd; wheap.push(nd, v); }
        }
      }
    };
    /** Simulates (or performs) the contraction of v; returns the number of shortcuts it needs. */
    const process = (v, doIt, maxSettle) => {
      const ins = [], outs = []; let maxOut = 0;
      for (const id of inL[v]) if (!contracted[ef[id]] && ef[id] !== v) ins.push(id);
      for (const id of outL[v]) if (!contracted[et[id]] && et[id] !== v) { outs.push(id); if (ew[id] > maxOut) maxOut = ew[id]; }
      let sc = 0;
      for (const i1 of ins) {
        const u = ef[i1], w1 = ew[i1]; witness(u, v, w1 + maxOut, maxSettle);
        for (const i2 of outs) {
          const x = et[i2]; if (x === u) continue;
          const cost = w1 + ew[i2], dw = wst[x] === wgen ? wd[x] : Infinity;
          if (dw <= cost) continue;
          sc++; if (doIt) addEdge(u, x, cost, i1, i2, -1);
        }
      }
      return { sc, deg: ins.length + outs.length, ins, outs };
    };
    const prio = (v) => { const r = process(v, false, 60); return 10 * (r.sc - r.deg) + 6 * cnb[v] + level[v]; };

    const heap = new MinHeap(n + 16);
    for (let v = 0; v < n; v++) heap.push(prio(v), v);
    let order = 0;
    while (heap.n) {
      const v = heap.pop(); if (contracted[v]) continue;
      const p = prio(v);
      if (heap.n && p > heap.peekKey()) { heap.push(p, v); continue; }
      const r = process(v, true, 400);
      contracted[v] = 1; rank[v] = order++;
      const nbs = new Set(); for (const id of r.ins) nbs.add(ef[id]); for (const id of r.outs) nbs.add(et[id]);
      for (const u of nbs) { cnb[u]++; if (level[v] + 1 > level[u]) level[u] = level[v] + 1; heap.push(prio(u), u); }
    }

    // upward graphs in CSR form
    const fCnt = new Int32Array(n + 1), bCnt = new Int32Array(n + 1);
    let nShort = 0;
    for (let id = 0; id < ne; id++) { if (ec1[id] >= 0) nShort++; if (rank[ef[id]] < rank[et[id]]) fCnt[ef[id] + 1]++; else bCnt[et[id] + 1]++; }
    for (let i = 0; i < n; i++) { fCnt[i + 1] += fCnt[i]; bCnt[i + 1] += bCnt[i]; }
    const fEdge = new Int32Array(fCnt[n]), bEdge = new Int32Array(bCnt[n]), ff = fCnt.slice(0, n), bf = bCnt.slice(0, n);
    for (let id = 0; id < ne; id++) { if (rank[ef[id]] < rank[et[id]]) fEdge[ff[ef[id]]++] = id; else bEdge[bf[et[id]]++] = id; }
    return {
      n, rank, ne, ef: ef.slice(0, ne), et: et.slice(0, ne), ew: ew.slice(0, ne), ec1: ec1.slice(0, ne), ec2: ec2.slice(0, ne), eo: eo.slice(0, ne),
      fStart: fCnt, fEdge, bStart: bCnt, bEdge,
      fTo: Int32Array.from(fEdge, (id) => et[id]), fW: Float64Array.from(fEdge, (id) => ew[id]), bTo: Int32Array.from(bEdge, (id) => ef[id]), bW: Float64Array.from(bEdge, (id) => ew[id]),
      stats: { shortcuts: nShort, originalEdges: ne - nShort, buildMs: now() - t0, maxLevel: level.reduce((a, b) => Math.max(a, b), 0) },
    };
  }

  function makeScratch(n) {
    return { n, dF: new Float64Array(n), dB: new Float64Array(n), sF: new Int32Array(n), sB: new Int32Array(n), pF: new Int32Array(n), pB: new Int32Array(n), gen: 0, hF: new MinHeap(256), hB: new MinHeap(256) };
  }

  /** Bidirectional upward search shared by the classic CH and the customised one. Both supply CSR upward adjacency:
   *  start[], target node to[], weight w[] and an optional edge-id table (id = position when null). Infinite weights are closed edges. */
  function bidir(sc, s, t, A, trace) {
    const gen = ++sc.gen, { dF, dB, sF, sB, pF, pB, hF, hB } = sc; hF.clear(); hB.clear();
    const { startF, toF, wF, idF, startB, toB, wB, idB } = A;
    dF[s] = 0; sF[s] = gen; pF[s] = -1; hF.push(0, s); dB[t] = 0; sB[t] = gen; pB[t] = -1; hB.push(0, t);
    let mu = Infinity, meet = -1, nF = 0, nB = 0; const tf = trace ? [] : null, tb = trace ? [] : null;
    while (hF.n || hB.n) {
      const kF = hF.peekKey(), kB = hB.peekKey();
      if (kF >= mu && kB >= mu) break;
      if (kF <= kB) {
        const u = hF.pop(), d = hF.topKey; if (d > dF[u] || d >= mu) continue; nF++; if (tf) tf.push(u);
        if (sB[u] === gen && d + dB[u] < mu) { mu = d + dB[u]; meet = u; }
        for (let k = startF[u], ke = startF[u + 1]; k < ke; k++) {
          const wg = wF[k]; if (wg === Infinity) continue;
          const v = toF[k], nd = d + wg;
          if (sF[v] !== gen || nd < dF[v]) { sF[v] = gen; dF[v] = nd; pF[v] = idF ? idF[k] : k; hF.push(nd, v); }
        }
      } else {
        const u = hB.pop(), d = hB.topKey; if (d > dB[u] || d >= mu) continue; nB++; if (tb) tb.push(u);
        if (sF[u] === gen && d + dF[u] < mu) { mu = d + dF[u]; meet = u; }
        for (let k = startB[u], ke = startB[u + 1]; k < ke; k++) {
          const wg = wB[k]; if (wg === Infinity) continue;
          const v = toB[k], nd = d + wg;
          if (sB[v] !== gen || nd < dB[v]) { sB[v] = gen; dB[v] = nd; pB[v] = idB ? idB[k] : k; hB.push(nd, v); }
        }
      }
    }
    return { mu, meet, nF, nB, tf, tb };
  }

  /** Classic CH query. Returns { cost, edges (original edge ids), settled, settledF, settledB, ms }. */
  function query(ch, s, t, scratch, opt) {
    const t0 = now(); opt = opt || {};
    if (s === t) return { cost: 0, edges: [], settled: 0, ms: 0 };
    const sc = scratch || (ch._sc || (ch._sc = makeScratch(ch.n)));
    const { et, ef } = ch;
    const A = ch._A || (ch._A = { startF: ch.fStart, toF: ch.fTo, wF: ch.fW, idF: ch.fEdge, startB: ch.bStart, toB: ch.bTo, wB: ch.bW, idB: ch.bEdge });
    const r = bidir(sc, s, t, A, opt.trace);
    if (r.meet < 0) return { cost: Infinity, edges: [], settled: r.nF + r.nB, settledF: r.nF, settledB: r.nB, ms: now() - t0 };
    const ids = [];
    for (let v = r.meet; v !== s;) { const id = sc.pF[v]; ids.push(id); v = ef[id]; }
    ids.reverse();
    for (let v = r.meet; v !== t;) { const id = sc.pB[v]; ids.push(id); v = et[id]; }
    const edges = [], stack = [];
    for (const id of ids) {
      stack.push(id);
      while (stack.length) { const x = stack.pop(); if (ch.ec1[x] < 0) edges.push(ch.eo[x]); else { stack.push(ch.ec2[x]); stack.push(ch.ec1[x]); } }
    }
    return { cost: r.mu, edges, settled: r.nF + r.nB, settledF: r.nF, settledB: r.nB, ms: now() - t0, traceF: r.tf ? Int32Array.from(r.tf) : null, traceB: r.tb ? Int32Array.from(r.tb) : null };
  }

  // ------------------------------------------------------------------ customisable hierarchy
  /** Nested-dissection node order: recursively bisect by coordinate, number the two halves first and the separator last.
   *  Small separators keep the customisable skeleton sparse (a node order from the witness-based CH gives far larger cliques). */
  function ndOrder(g) {
    const n = g.n, rank = new Int32Array(n), side = new Int8Array(n), alive = new Uint8Array(n).fill(1);
    let next = 0;
    const nbrs = (v, f) => { for (let k = g.outStart[v]; k < g.outStart[v + 1]; k++) f(g.to[g.outEdge[k]]); for (let k = g.inStart[v]; k < g.inStart[v + 1]; k++) f(g.from[g.inEdge[k]]); };
    const rec = (nodes) => {
      if (nodes.length <= 6) { for (const v of nodes) { rank[v] = next++; alive[v] = 0; } return; }
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const v of nodes) { if (g.x[v] < x0) x0 = g.x[v]; if (g.x[v] > x1) x1 = g.x[v]; if (g.y[v] < y0) y0 = g.y[v]; if (g.y[v] > y1) y1 = g.y[v]; }
      const useX = (x1 - x0) >= (y1 - y0), key = useX ? g.x : g.y;
      const sorted = nodes.slice().sort((a, b) => key[a] - key[b]), half = sorted.length >> 1;
      for (let i = 0; i < sorted.length; i++) side[sorted[i]] = i < half ? 1 : 2;
      const sepA = [], sepB = [];
      for (const v of sorted) { let cross = false; const sv = side[v]; nbrs(v, (u) => { if (alive[u] && side[u] !== 0 && side[u] !== sv && inSet(u)) cross = true; }); if (cross) (sv === 1 ? sepA : sepB).push(v); }
      function inSet(u) { return side[u] !== 0; }
      const sep = sepA.length <= sepB.length ? sepA : sepB, sepSet = new Set(sep);
      const A = [], B = [];
      for (const v of sorted) { if (sepSet.has(v)) continue; (side[v] === 1 ? A : B).push(v); }
      for (const v of sorted) side[v] = 0;
      rec(A); rec(B);
      for (const v of sep) { rank[v] = next++; alive[v] = 0; }
    };
    rec(Array.from({ length: n }, (_, i) => i));
    return rank;
  }

  /** Weight-independent skeleton from a node order: every node's higher-ranked neighbours become a clique (all lower triangles). */
  function buildCCH(g, rank) {
    const t0 = now(), n = g.n, m = g.m, from = g.from, to = g.to;
    const up = new Array(n); for (let i = 0; i < n; i++) up[i] = new Set();
    for (let e = 0; e < m; e++) { const a = from[e], b = to[e]; if (a === b) continue; if (rank[a] < rank[b]) up[a].add(b); else up[b].add(a); }
    const order = new Int32Array(n); for (let v = 0; v < n; v++) order[rank[v]] = v;
    for (let r = 0; r < n; r++) {
      const v = order[r], U = up[v]; if (U.size < 2) continue;
      let p = -1, pr = Infinity; for (const x of U) if (rank[x] < pr) { pr = rank[x]; p = x; }
      for (const x of U) if (x !== p) up[p].add(x);
    }
    const cStart = new Int32Array(n + 1); let ncE = 0;
    for (let v = 0; v < n; v++) { cStart[v] = ncE; ncE += up[v].size; } cStart[n] = ncE;
    const cLo = new Int32Array(ncE), cHi = new Int32Array(ncE), key = new Map();
    const sortedUp = new Array(n);
    for (let v = 0; v < n; v++) {
      const arr = Array.from(up[v]).sort((a, b) => rank[a] - rank[b]); sortedUp[v] = arr;
      for (let k = 0; k < arr.length; k++) { const id = cStart[v] + k; cLo[id] = v; cHi[id] = arr[k]; key.set(v * n + arr[k], id); }
    }
    // triangles in increasing rank of the lowest node
    let nt = 0; for (let r = 0; r < n; r++) { const k = sortedUp[order[r]].length; nt += k * (k - 1) / 2; }
    const tLow = new Int32Array(nt), tA = new Int32Array(nt), tB = new Int32Array(nt), tAB = new Int32Array(nt); let ti = 0;
    for (let r = 0; r < n; r++) {
      const x = order[r], arr = sortedUp[x];
      for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
        tLow[ti] = x; tA[ti] = cStart[x] + i; tB[ti] = cStart[x] + j; tAB[ti] = key.get(arr[i] * n + arr[j]); ti++;
      }
    }
    // original edges: which skeleton edge they belong to, and in which direction
    const eId = new Int32Array(m).fill(-1), eFwd = new Uint8Array(m);
    for (let e = 0; e < m; e++) { const a = from[e], b = to[e]; if (a === b) continue; if (rank[a] < rank[b]) { eId[e] = key.get(a * n + b); eFwd[e] = 1; } else { eId[e] = key.get(b * n + a); eFwd[e] = 0; } }
    return { n, rank, ne: ncE, cStart, cLo, cHi, nt, tLow, tA, tB, tAB, eId, eFwd,
      fw: new Float64Array(ncE), bw: new Float64Array(ncE), viaF: new Int32Array(ncE), viaB: new Int32Array(ncE), origF: new Int32Array(ncE), origB: new Int32Array(ncE),
      stats: { edges: ncE, triangles: nt, buildMs: now() - t0 }, customisedMs: 0 };
  }

  /** Re-weights the skeleton for the weight vector w (Infinity = closed). O(triangles). */
  function customise(cch, g, w) {
    const t0 = now(), { fw, bw, viaF, viaB, origF, origB, nt, tA, tB, tAB, eId, eFwd } = cch, m = g.m;
    fw.fill(Infinity); bw.fill(Infinity); viaF.fill(-1); viaB.fill(-1); origF.fill(-1); origB.fill(-1);
    for (let e = 0; e < m; e++) {
      const id = eId[e]; if (id < 0) continue; const we = w[e];
      if (eFwd[e]) { if (we < fw[id]) { fw[id] = we; origF[id] = e; } } else if (we < bw[id]) { bw[id] = we; origB[id] = e; }
    }
    for (let t = 0; t < nt; t++) {
      const a = tA[t], b = tB[t], ab = tAB[t];
      const c1 = bw[a] + fw[b]; if (c1 < fw[ab]) { fw[ab] = c1; viaF[ab] = t; origF[ab] = -1; }
      const c2 = bw[b] + fw[a]; if (c2 < bw[ab]) { bw[ab] = c2; viaB[ab] = t; origB[ab] = -1; }
    }
    cch.customisedMs = now() - t0; cch.version = (cch.version || 0) + 1;
    return cch.customisedMs;
  }

  function queryCCH(cch, s, t, scratch, opt) {
    const t0 = now(); opt = opt || {};
    if (s === t) return { cost: 0, edges: [], settled: 0, ms: 0 };
    const sc = scratch || (cch._sc || (cch._sc = makeScratch(cch.n)));
    const { cLo } = cch;
    const A = cch._A || (cch._A = { startF: cch.cStart, toF: cch.cHi, wF: cch.fw, idF: null, startB: cch.cStart, toB: cch.cHi, wB: cch.bw, idB: null });
    const r = bidir(sc, s, t, A, opt.trace);
    if (r.meet < 0) return { cost: Infinity, edges: [], settled: r.nF + r.nB, settledF: r.nF, settledB: r.nB, ms: now() - t0 };
    // forward chain s -> meet (each parent edge goes lo -> hi), backward chain meet -> t (each parent edge goes hi -> lo)
    const seq = [];
    for (let v = r.meet; v !== s;) { const id = sc.pF[v]; seq.push(id * 2); v = cLo[id]; }
    seq.reverse();
    for (let v = r.meet; v !== t;) { const id = sc.pB[v]; seq.push(id * 2 + 1); v = cLo[id]; }
    const edges = [], stack = [], { viaF, viaB, origF, origB, tA, tB } = cch;
    for (const item of seq) {
      stack.push(item);
      while (stack.length) {
        const x = stack.pop(), id = x >> 1, dir = x & 1;
        if (dir === 0) { const tr = viaF[id]; if (tr < 0) edges.push(origF[id]); else { stack.push(tB[tr] * 2); stack.push(tA[tr] * 2 + 1); } }   // a->x (bw of x-a) then x->b (fw of x-b)
        else { const tr = viaB[id]; if (tr < 0) edges.push(origB[id]); else { stack.push(tA[tr] * 2); stack.push(tB[tr] * 2 + 1); } }                // b->x (bw of x-b) then x->a (fw of x-a)
      }
    }
    return { cost: r.mu, edges, settled: r.nF + r.nB, settledF: r.nF, settledB: r.nB, ms: now() - t0, traceF: r.tf ? Int32Array.from(r.tf) : null, traceB: r.tb ? Int32Array.from(r.tb) : null };
  }

  return { build, query, ndOrder, buildCCH, customise, queryCCH, makeScratch };
});
