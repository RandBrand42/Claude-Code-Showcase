// City generation: determinism, connectivity (one giant strongly connected component), sane weights and geometry.
import { harness, CityGen, Graph, SEEDS, Build } from './lib.mjs';
const { check, done, info } = harness('citygen');

/** Independent strongly-connected-components count (Kosaraju, iterative) on the packed directed edge list. */
function sccSizes(n, from, to) {
  const adj = Array.from({ length: n }, () => []), radj = Array.from({ length: n }, () => []);
  for (let e = 0; e < from.length; e++) { adj[from[e]].push(to[e]); radj[to[e]].push(from[e]); }
  const seen = new Uint8Array(n), order = [];
  for (let s = 0; s < n; s++) {
    if (seen[s]) continue; const st = [[s, 0]]; seen[s] = 1;
    while (st.length) { const top = st[st.length - 1], v = top[0]; if (top[1] < adj[v].length) { const w = adj[v][top[1]++]; if (!seen[w]) { seen[w] = 1; st.push([w, 0]); } } else { order.push(v); st.pop(); } }
  }
  const comp = new Int32Array(n).fill(-1), sizes = [];
  for (let i = n - 1; i >= 0; i--) {
    const s = order[i]; if (comp[s] >= 0) continue; const id = sizes.length; let cnt = 0; const st = [s]; comp[s] = id;
    while (st.length) { const v = st.pop(); cnt++; for (const w of radj[v]) if (comp[w] < 0) { comp[w] = id; st.push(w); } }
    sizes.push(cnt);
  }
  return sizes;
}
const digest = (c) => { let h = 2166136261 >>> 0; const mix = (v) => { h = Math.imul(h ^ (v | 0), 16777619) >>> 0; }; for (let i = 0; i < c.n; i++) { mix(Math.round(c.x[i] * 100)); mix(Math.round(c.y[i] * 100)); } for (let e = 0; e < c.m; e++) { mix(c.from[e]); mix(c.to[e]); mix(c.cls[e]); mix(c.ename[e]); } for (let i = 0; i < c.buildings.n * 8; i++) mix(Math.round(c.buildings.pts[i] * 10)); return h + ':' + c.n + ':' + c.m + ':' + c.buildings.n; };

const digests = [];
for (const seed of SEEDS) {
  const c = CityGen.generate(seed), c2 = CityGen.generate(seed), d1 = digest(c);
  digests.push(d1);
  check(d1 === digest(c2), `seed ${seed}: generation is deterministic (identical digest on a second run)`);
  const s = c.stats;
  info(`seed ${seed} "${c.cityName}": ${c.n} nodes, ${c.m} directed edges, ${s.bridges} bridges, ${s.signals} signals, ${c.buildings.n} buildings, ${c.parks.length} parks, ${c.districts.length} districts`);
  check(c.n > 2500 && c.m > 6000, `seed ${seed}: city is a sensible size`, `${c.n}/${c.m}`);
  // connectivity: before pruning (what the generator produced) and after (what is routable)
  check(s.rawGiantFraction >= 0.98, `seed ${seed}: giant SCC covers >= 98% of the generated nodes before pruning`, (s.rawGiantFraction * 100).toFixed(2) + '%');
  const sizes = sccSizes(c.n, c.from, c.to);
  check(sizes.length === 1, `seed ${seed}: the routable graph is one strongly connected component (independent Kosaraju)`, 'components: ' + sizes.length);
  info(`  raw giant SCC ${(s.rawGiantFraction * 100).toFixed(2)}% of ${s.rawNodes} generated nodes (${s.rawNodes - c.n} pruned)`);
  // weights and geometry
  let badW = 0, badLen = 0, selfLoops = 0, badRev = 0, nanXY = 0;
  const g = Graph.build(c);
  for (let e = 0; e < c.m; e++) {
    const w = g.ff[e]; if (!(w > 0) || !isFinite(w)) badW++;
    if (!(c.len[e] >= 1) || !isFinite(c.len[e])) badLen++;
    if (c.from[e] === c.to[e]) selfLoops++;
    const r = c.rev[e]; if (r >= 0 && (c.from[r] !== c.to[e] || c.to[r] !== c.from[e] || c.rev[r] !== e)) badRev++;
    if (!(c.speed[e] > 0) || c.delay[e] < 0 || !isFinite(c.delay[e])) badW++;
  }
  for (let i = 0; i < c.n; i++) if (!isFinite(c.x[i]) || !isFinite(c.y[i]) || !isFinite(c.lat[i]) || !isFinite(c.lon[i])) nanXY++;
  check(badW === 0, `seed ${seed}: no zero, negative, NaN or infinite free-flow weights`, String(badW));
  check(badLen === 0 && selfLoops === 0 && badRev === 0 && nanXY === 0, `seed ${seed}: lengths, twins and coordinates are valid`, `${badLen}/${selfLoops}/${badRev}/${nanXY}`);
  let oneway = 0; for (let e = 0; e < c.m; e++) if (c.rev[e] < 0) oneway++;
  check(oneway > c.m * 0.03 && oneway < c.m * 0.5, `seed ${seed}: one-way streets exist but are a minority`, `${oneway} of ${c.m}`);
  check(c.stats.bridges >= 4, `seed ${seed}: the river is crossed by several bridges`, String(c.stats.bridges));
  const classes = [0, 0, 0, 0, 0, 0]; for (let e = 0; e < c.m; e++) classes[c.cls[e]]++;
  check(classes.every((k) => k > 0), `seed ${seed}: every road class is present`, classes.join(','));
  let sig = 0, signalPhaseBad = 0; for (let v = 0; v < c.n; v++) if (c.signal[v]) { sig++; if (!(c.sigCycle[v] >= 60) || !(c.sigGA[v] > 5) || !(c.sigCycle[v] - c.sigGA[v] - 2 * c.sigAmber > 5)) signalPhaseBad++; }
  check(sig > 200 && signalPhaseBad === 0, `seed ${seed}: signals have valid fixed-time plans`, `${sig} signals, ${signalPhaseBad} bad`);
  // buildings stay out of the water
  const T = CityGen.makeTerrain(seed, c.w, c.h); let wet = 0;
  for (let i = 0; i < c.buildings.n; i += 3) { const p = c.buildings.pts; if (T.isWater((p[i * 8] + p[i * 8 + 4]) / 2, (p[i * 8 + 1] + p[i * 8 + 5]) / 2)) wet++; }
  check(wet === 0, `seed ${seed}: no building centre is in the water`, String(wet));
  // the worker pipeline returns structured-clone-safe plain data
  const R = Build.run(seed, {});
  check(R.city.n === c.n && R.ch.ne > c.m && R.cch.ne > 0, `seed ${seed}: build pipeline output matches`);
}
check(new Set(digests).size === SEEDS.length, 'different seeds give different cities');
done();
