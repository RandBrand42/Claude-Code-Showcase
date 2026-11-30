// Alternative routes (penalty method): valid, different from the best route, bounded stretch, never cheaper than the optimum.
import { harness, world, SEEDS, U, Graph, CH } from './lib.mjs';
import { createRequire } from 'node:module';
const R = createRequire(import.meta.url)('../js/routes.js');
const { check, done, info } = harness('routes');
for (const seed of SEEDS) {
  const { g, cch } = world(seed), r = U.mulberry32(seed + 99);
  let withAlt = 0, total = 0, bad = 0, cheaper = 0, shareBad = 0, stretchBad = 0, maxStretch = 0, nAlt = 0;
  for (let i = 0; i < 120; i++) {
    const s = Math.floor(r() * g.n), t = Math.floor(r() * g.n); if (s === t) continue;
    const best = CH.queryCCH(cch, s, t); if (best.edges.length < 12) continue; total++;
    const alts = R.alternatives(g, s, t, g.w, best.edges);
    if (alts.length) withAlt++;
    for (const a of alts) {
      nAlt++; const p = Graph.checkPath(g, s, t, a.edges, g.w);
      if (!p.ok || Math.abs(p.cost - a.cost) > 1e-6) bad++;
      if (a.cost < best.cost - 1e-9) cheaper++;
      if (a.shared > 0.75 + 1e-9) shareBad++;
      if (a.stretch > 1.5 + 1e-9) stretchBad++;
      maxStretch = Math.max(maxStretch, a.stretch);
    }
  }
  info(`seed ${seed}: ${withAlt}/${total} queries produced at least one alternative (${nAlt} in total, max stretch ${maxStretch.toFixed(2)})`);
  check(bad === 0, `seed ${seed}: alternatives are valid paths with correct costs`);
  check(cheaper === 0, `seed ${seed}: no alternative beats the optimal route`);
  check(shareBad === 0 && stretchBad === 0, `seed ${seed}: overlap <= 75% and stretch <= 1.5`);
  check(withAlt > total * 0.5, `seed ${seed}: most queries have an alternative`, `${withAlt}/${total}`);
}
done();
