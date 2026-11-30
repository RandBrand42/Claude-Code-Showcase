// Routing: Dijkstra, A* (haversine and Euclidean), classic CH and the customised hierarchy must agree exactly on shortest-path
// costs for thousands of random pairs over three seeds, and every returned path must be a real chain of edges whose costs add up.
import { harness, world, SEEDS, U, Graph, CH, rel } from './lib.mjs';
const { check, done, info } = harness('routing');

// 0. the binary heap is a heap
{
  const h = new U.MinHeap(4), r = U.mulberry32(9), keys = []; for (let i = 0; i < 5000; i++) { const k = r() * 1000; keys.push(k); h.push(k, i); }
  keys.sort((a, b) => a - b); let ok = true; for (let i = 0; i < keys.length; i++) { h.pop(); if (h.topKey !== keys[i]) ok = false; }
  check(ok && h.n === 0, 'heap pops in sorted order');
}

/** Independent reference: a deliberately simple Dijkstra with its own array-based priority queue (no code shared with graph.js). */
function reference(g, s, t, w) {
  const n = g.n, dist = new Float64Array(n).fill(Infinity), done = new Uint8Array(n), q = [[0, s]]; dist[s] = 0;
  while (q.length) {
    let bi = 0; for (let i = 1; i < q.length; i++) if (q[i][0] < q[bi][0]) bi = i;
    const [d, u] = q.splice(bi, 1)[0]; if (done[u]) continue; done[u] = 1; if (u === t) return d;
    for (let e = 0; e < g.m; e++) { /* scanning all edges per node would be too slow; use the CSR adjacency only for neighbours */ break; }
    for (let k = g.outStart[u]; k < g.outStart[u + 1]; k++) { const e = g.outEdge[k], v = g.to[e], nd = d + w[e]; if (nd < dist[v]) { dist[v] = nd; q.push([nd, v]); } }
  }
  return dist[t];
}

let totalPairs = 0; const agg = { dS: 0, aS: 0, cS: 0, ccS: 0, dM: 0, aM: 0, cM: 0, ccM: 0 };
for (const seed of SEEDS) {
  const { g, ch, cch, city, timings } = world(seed);
  info(`seed ${seed} (${city.cityName}): ${g.n} nodes, ${g.m} edges; CH ${ch.stats.shortcuts} shortcuts built in ${timings.ch.toFixed(0)} ms; skeleton ${cch.stats.edges} edges / ${cch.stats.triangles} triangles`);
  check(ch.rank.length === g.n && new Set(ch.rank).size === g.n, `seed ${seed}: CH order is a permutation`);
  let shortcutsOk = true;
  for (let id = 0; id < ch.ne; id++) if (ch.ec1[id] >= 0) { const a = ch.ec1[id], b = ch.ec2[id]; if (ch.et[a] !== ch.ef[b] || ch.ef[a] !== ch.ef[id] || ch.et[b] !== ch.et[id] || !rel(ch.ew[id], ch.ew[a] + ch.ew[b])) shortcutsOk = false; }
  check(shortcutsOk, `seed ${seed}: every shortcut is the exact concatenation of its two children`);
  const r = U.mulberry32(seed * 31 + 7); const N = 800; let bad = 0, badPath = 0, badRef = 0;
  for (let i = 0; i < N; i++) {
    const s = Math.floor(r() * g.n), t = Math.floor(r() * g.n);
    const d = Graph.dijkstra(g, s, t), a = Graph.astar(g, s, t), a2 = Graph.astar(g, s, t, null, { heuristic: 'euclid' }), c = CH.query(ch, s, t), cc = CH.queryCCH(cch, s, t);
    for (const x of [a, a2, c, cc]) if (!rel(x.cost, d.cost)) { bad++; if (bad < 4) console.log('  cost mismatch', seed, s, t, d.cost, x.cost); }
    for (const x of [d, a, a2, c, cc]) { const p = Graph.checkPath(g, s, t, x.edges); if (!p.ok || !rel(p.cost, d.cost)) { badPath++; if (badPath < 4) console.log('  bad path', seed, s, t, p, d.cost); } }
    if (i % 5 === 0) { const ref = reference(g, s, t, g.w); if (!rel(ref, d.cost)) badRef++; }
    agg.dS += d.settled; agg.aS += a.settled; agg.cS += c.settled; agg.ccS += cc.settled; agg.dM += d.ms; agg.aM += a.ms; agg.cM += c.ms; agg.ccM += cc.ms;
  }
  totalPairs += N;
  check(bad === 0, `seed ${seed}: A*, A*(euclid), CH and customised CH cost == Dijkstra on ${N} pairs`, `${bad} mismatches`);
  check(badPath === 0, `seed ${seed}: all returned paths are valid chains of edges whose costs sum to the reported cost`, `${badPath} bad`);
  check(badRef === 0, `seed ${seed}: Dijkstra matches an independent reference implementation on ${N / 5} pairs`, `${badRef} mismatches`);
  check(Graph.dijkstra(g, 5, 5).cost === 0 && CH.query(ch, 5, 5).cost === 0 && CH.queryCCH(cch, 5, 5).cost === 0, `seed ${seed}: source == target costs 0`);
}
check(totalPairs >= 2000, `at least 2,000 random pairs were compared (${totalPairs})`);
const f = (x) => (x / totalPairs).toFixed(3);
info(`mean nodes settled per query: Dijkstra ${(agg.dS / totalPairs).toFixed(0)}, A* ${(agg.aS / totalPairs).toFixed(0)}, CH ${(agg.cS / totalPairs).toFixed(1)}, customised CH ${(agg.ccS / totalPairs).toFixed(1)}`);
info(`mean ms per query:           Dijkstra ${f(agg.dM)}, A* ${f(agg.aM)}, CH ${f(agg.cM)}, customised CH ${f(agg.ccM)}`);
info(`speedup vs Dijkstra: CH ${(agg.dS / agg.cS).toFixed(1)}x fewer nodes / ${(agg.dM / agg.cM).toFixed(1)}x faster; customised CH ${(agg.dS / agg.ccS).toFixed(1)}x / ${(agg.dM / agg.ccM).toFixed(1)}x; A* ${(agg.dS / agg.aS).toFixed(2)}x / ${(agg.dM / agg.aM).toFixed(2)}x`);
check(agg.cS * 8 < agg.dS, 'CH settles at least 8x fewer nodes than Dijkstra');
done();
