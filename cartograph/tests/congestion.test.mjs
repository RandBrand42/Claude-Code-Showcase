// Changing weights (congestion, closures): routes must change, stay valid, and the re-customised hierarchy must equal Dijkstra on the new weights.
import { harness, world, SEEDS, U, Graph, CH, rel } from './lib.mjs';
const { check, done, info } = harness('congestion');

for (const seed of SEEDS) {
  const { g, cch, city } = world(seed);
  const r = U.mulberry32(seed + 1000), N = 400;
  const base = Float64Array.from(g.ff);
  // scenario 1: heavy congestion on arterials, mild elsewhere; scenario 2: additionally ~3% of streets closed (Infinity)
  const scen = [];
  const w1 = Float64Array.from(base); for (let e = 0; e < g.m; e++) w1[e] *= (city.cls[e] <= 2 ? 1 + 3 * r() : 1 + 0.5 * r());
  scen.push(['congested', w1]);
  const w2 = Float64Array.from(w1); let closed = 0; for (let e = 0; e < g.m; e++) if (r() < 0.03 && city.cls[e] >= 2) { w2[e] = Infinity; if (city.rev[e] >= 0) w2[city.rev[e]] = Infinity; closed++; }
  scen.push(['congested + ' + closed + ' closures', w2]);
  const pairs = []; for (let i = 0; i < N; i++) pairs.push([Math.floor(r() * g.n), Math.floor(r() * g.n)]);
  const free = pairs.map(([s, t]) => Graph.dijkstra(g, s, t, base).edges.join(','));
  for (const [label, w] of scen) {
    let nan = 0; for (let e = 0; e < g.m; e++) if (Number.isNaN(w[e]) || w[e] < 0) nan++;
    check(nan === 0, `seed ${seed} ${label}: weights are never NaN or negative`);
    const ms = CH.customise(cch, g, w);
    let bad = 0, badPath = 0, changed = 0, unreach = 0, usesClosed = 0;
    pairs.forEach(([s, t], i) => {
      const d = Graph.dijkstra(g, s, t, w), cc = CH.queryCCH(cch, s, t), a = Graph.astar(g, s, t, w, { hs: Graph.minRate(g, w) });
      if (d.cost === Infinity) { unreach++; if (cc.cost !== Infinity || a.cost !== Infinity) bad++; return; }
      if (!rel(cc.cost, d.cost) || !rel(a.cost, d.cost)) bad++;
      for (const x of [d, cc, a]) { const p = Graph.checkPath(g, s, t, x.edges, w); if (!p.ok || !isFinite(p.cost) || !rel(p.cost, d.cost)) badPath++; }
      for (const e of cc.edges) if (w[e] === Infinity) usesClosed++;
      if (d.edges.join(',') !== free[i]) changed++;
    });
    check(bad === 0, `seed ${seed} ${label}: customised CH and A* equal Dijkstra on the new weights for ${N} pairs`, `${bad} mismatches`);
    check(badPath === 0 && usesClosed === 0, `seed ${seed} ${label}: re-routed paths are valid and avoid closed edges`, `${badPath} bad, ${usesClosed} closed-edge uses`);
    check(changed > N * 0.15, `seed ${seed} ${label}: routes actually change (${changed} of ${N})`);
    info(`seed ${seed} ${label}: ${changed}/${N} routes changed, customisation ${ms.toFixed(1)} ms, ${unreach} unreachable`);
  }
  // restoring the original weights restores the original answers
  CH.customise(cch, g, base);
  let same = 0; pairs.slice(0, 100).forEach(([s, t], i) => { if (rel(CH.queryCCH(cch, s, t).cost, Graph.dijkstra(g, s, t, base).cost)) same++; });
  check(same === 100, `seed ${seed}: re-customising with the free-flow weights restores the original costs`);
}
done();
