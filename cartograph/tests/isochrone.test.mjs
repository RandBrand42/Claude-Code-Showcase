// Isochrones: the contour bands must agree with an exact brute-force travel-time oracle. The raster is 24 m, so a contour can be off by
// about one cell of walking (24 m / 1.4 m/s = 17 s); the tolerance below is exactly that, plus the Chaikin smoothing (<= cell/4 more).
import { harness, world, U, CityGen, Graph, Iso } from './lib.mjs';
const { check, done, info } = harness('isochrone');
const CELL = 24, WALK = 1.4, TOL = CELL / WALK + (CELL / 4) / WALK; // seconds

for (const [seed, origins, slow] of [[11, 3, 1], [2024, 2, 1], [11, 2, 3], [77, 2, 3]]) {
  const { g, city } = world(seed); const ww = Float64Array.from(g.w, (x) => x * slow);
  const T = CityGen.makeTerrain(seed, city.w, city.h), r = U.mulberry32(seed + 5);
  for (let o = 0; o < origins; o++) {
    const origin = Math.floor(r() * g.n);
    const iso = Iso.isochrone(g, origin, ww, { cell: CELL, walk: WALK, isWater: T.isWater });
    const [r5, r10, r15, r20] = iso.rings;
    const label = `seed ${seed} origin ${origin}${slow > 1 ? " (times x" + slow + ")" : ""}`;
    check(iso.rings.every((x) => x.length > 0), `${label}: every band has at least one ring`);
    // nesting and growth
    const area = (rings) => rings.reduce((a, ring) => { let s = 0; for (let i = 0, n = ring.length / 2; i < n; i++) { const j = (i + 1) % n; s += ring[2 * i] * ring[2 * j + 1] - ring[2 * j] * ring[2 * i + 1]; } return a + s / 2; }, 0);
    const areas = iso.rings.map((x) => Math.abs(area(x)));
    check(areas[0] > 0 && areas[3] >= areas[0], `${label}: band areas are positive and the outer band is the larger`);
    // sample 5,000 points over the field's extent and compare each against the exact oracle
    const f = iso.field; let in10 = 0, out20 = 0, worstIn = -Infinity, worstOut = Infinity, bad10 = 0, bad20 = 0, in5ok = 0, in5 = 0, nest = 0, in20 = 0;
    // two oracles bracket the raster resolution at the 120 m walking cap and the shoreline: a generous one (cap + one cell, water ignored)
    // for points the band claims are reachable, and a strict one (cap - one cell, skipped when water is within half a cell) for points it excludes
    const exactGen = (x, y) => Iso.exactTime(g, iso.times, ww, x, y, { walk: WALK, maxWalk: 120 + CELL });
    const nearWater = (x, y) => T.isWater(x, y) || T.isWater(x + CELL / 2, y) || T.isWater(x - CELL / 2, y) || T.isWater(x, y + CELL / 2) || T.isWater(x, y - CELL / 2);
    const exactStrict = (x, y) => (nearWater(x, y) ? NaN : Iso.exactTime(g, iso.times, ww, x, y, { walk: WALK, maxWalk: 120 - CELL }));
    const exact = (x, y) => Iso.exactTime(g, iso.times, ww, x, y, { walk: WALK, isWater: T.isWater });
    const x1 = f.x0 + f.nx * CELL, y1 = f.y0 + f.ny * CELL;
    for (let i = 0; i < 5000; i++) {
      const x = f.x0 + r() * (x1 - f.x0), y = f.y0 + r() * (y1 - f.y0);
      const tg = exactGen(x, y), ts = exactStrict(x, y), i5 = Iso.contains(r5, x, y), i10 = Iso.contains(r10, x, y), i20 = Iso.contains(r20, x, y);
      if (i10) { in10++; if (tg - 600 > worstIn) worstIn = tg - 600; if (tg > 600 + TOL) bad10++; }
      if (!i20 && !Number.isNaN(ts)) { out20++; if (ts - 1200 < worstOut) worstOut = ts - 1200; if (ts < 1200 - TOL) bad20++; } else if (i20) in20++;
      if (i5) { in5++; if (tg <= 300 + TOL) in5ok++; if (!i10) nest++; }
    }
    info(`${label}: ${in10} sampled points inside the 10 min band (worst overshoot ${worstIn.toFixed(1)} s), ${out20} outside the 20 min band (worst margin to 20 min ${worstOut.toFixed(1)} s); tolerance ${TOL.toFixed(1)} s`);
    check(in10 > 100, `${label}: enough samples fell inside the 10 minute band`, String(in10));
    check(bad10 === 0, `${label}: every sampled point inside the 10 min band has exact travel time <= 10 min (+${TOL.toFixed(0)} s raster tolerance)`, `${bad10} violations`);
    check(out20 > 200 && bad20 === 0, `${label}: no sampled point outside the 20 min band is reachable within 20 min (-${TOL.toFixed(0)} s tolerance)`, `${bad20} violations`);
    check(in5 === in5ok && nest === 0, `${label}: the 5 minute band is nested inside the 10 minute band and honest too`, `${in5 - in5ok} / ${nest}`);
    // the raster itself equals the oracle at grid points
    let fieldBad = 0; for (let k = 0; k < 300; k++) { const i = Math.floor(r() * f.nx), j = Math.floor(r() * f.ny), v = f.F[j * f.nx + i], t = exact(f.x0 + i * CELL, f.y0 + j * CELL); if (!(v === Infinity ? !(t <= 1200) : Math.abs(v - t) < 1e-6) && !(v === Infinity && t > 1200)) fieldBad++; }
    check(fieldBad === 0, `${label}: raster field equals the brute-force oracle at 300 random cells`, String(fieldBad));
    // dijkstra times themselves vs the independent point query on nodes
    let nodeBad = 0; for (let k = 0; k < 100; k++) { const v = Math.floor(r() * g.n); const d = Graph.dijkstra(g, origin, v, ww); if (iso.times[v] <= 1200 && Math.abs(iso.times[v] - d.cost) > 1e-6) nodeBad++; }
    check(nodeBad === 0, `${label}: node travel times equal point-to-point Dijkstra`);
  }
}
// closing a road changes the isochrone (it shrinks or stays, never grows)
{
  const { g, city } = world(11), T = CityGen.makeTerrain(11, city.w, city.h);
  const origin = Math.floor(g.n / 2), a = Iso.isochrone(g, origin, g.w, { isWater: T.isWater });
  const w = Float64Array.from(g.w); for (let e = 0; e < g.m; e++) if (city.cls[e] <= 1) w[e] *= 2.5;
  const b = Iso.isochrone(g, origin, w, { isWater: T.isWater });
  check(b.reachableNodes <= a.reachableNodes, 'slower arterials never enlarge the reachable set', `${b.reachableNodes} vs ${a.reachableNodes}`);
  check(a.ms < 600, 'an isochrone is computed in well under a second', a.ms.toFixed(0) + ' ms');
  info(`isochrone from a central node: ${a.reachableNodes} nodes within 20 min, computed in ${a.ms.toFixed(0)} ms (Dijkstra + raster + 4 contours)`);
}
done();
