// Rivers and lakes: every river reaches the sea or a terminal lake, nothing flows uphill, discharge never shrinks downstream (except to lake evaporation).
import { E, t, ok, eq, log, finish } from './_harness.mjs';
console.log('hydrology');

/** trace every river cell downstream; returns counts and the first violation */
function audit(r, mesh) {
  const N = mesh.N, isLand = (i) => r.elev[i] > 0, isRiver = (i) => r.river[i] === 1;
  const wl = (i) => (r.lake[i] > 0 ? r.elev[i] + r.lake[i] : r.elev[i]); // water-surface height: lakes are flat at their rim
  const out = { rivers: 0, toSea: 0, toLake: 0, longest: 0, uphill: 0, shrink: 0, badEnd: 0, loops: 0, totalLen: 0, mouths: 0 };
  const lengthMemo = new Int32Array(N).fill(-1);
  for (let s = 0; s < N; s++) {
    if (!isRiver(s)) continue; out.rivers++; let c = s, steps = 0, ended = '';
    for (;;) {
      const n = r.rcv[c];
      if (n < 0) { ended = isLand(c) && r.lake[c] > 0 ? 'lake' : isLand(c) ? 'bad' : 'sea'; break; }
      if (wl(n) > wl(c) + 1e-3) out.uphill++;
      if (isLand(n) && r.Q[n] < r.Q[c] * 0.999) out.shrink++;
      if (!isLand(n)) { ended = 'sea'; if (steps === 0 || isRiver(c)) out.mouths++; break; }
      c = n; if (++steps > N) { out.loops++; break; }
    }
    if (ended === 'sea') out.toSea++; else if (ended === 'lake') out.toLake++; else if (ended === 'bad') out.badEnd++;
    out.longest = Math.max(out.longest, steps); out.totalLen += steps;
  }
  return out;
}

t('rivers end in water, never flow uphill, and carry more water downstream (5 worlds)', () => {
  let tot = 0, sea = 0, lakeEnd = 0, longest = 0;
  for (const [seed, q] of [['aurelia', 1], ['borealis', 1], ['cinder-9', 0], ['tide-strand-640', 0], ['saffron-delta-333', 0]]) {
    const r = E.generate({ seed, quality: q }), m = E.buildMesh(q), a = audit(r, m);
    log(seed + ' (' + m.N + ' cells): ' + a.rivers + ' river cells -> ' + a.toSea + ' reach the sea, ' + a.toLake + ' end in a terminal lake; longest ' + a.longest + ' cells; ' + r.stats.lakes + ' lakes (' + r.stats.terminalLakes + ' terminal)');
    eq(a.badEnd, 0, seed + ': a river ended on dry land'); eq(a.uphill, 0, seed + ': a river flows uphill'); eq(a.loops, 0, seed + ': a drainage loop'); eq(a.shrink, 0, seed + ': discharge shrinks downstream'); ok(a.rivers > 150, seed + ': too few rivers (' + a.rivers + ')');
    tot += a.rivers; sea += a.toSea; lakeEnd += a.toLake; longest = Math.max(longest, a.longest);
  }
  log('total river cells ' + tot + ': ' + sea + ' to the sea, ' + lakeEnd + ' to terminal lakes, longest ' + longest + ' cells');
  eq(sea + lakeEnd, tot);
});
t('every land cell drains: following receivers from any land cell reaches the sea or a lake exit', () => {
  const r = E.generate({ seed: 'aurelia', quality: 0 }), m = E.buildMesh(0); let bad = 0;
  for (let s = 0; s < m.N; s++) { if (!(r.elev[s] > 0)) continue; let c = s, n = 0; while (r.rcv[c] >= 0 && r.elev[r.rcv[c]] > 0 && n++ < m.N) c = r.rcv[c]; if (n >= m.N) bad++; else if (r.rcv[c] < 0 && !(r.lake[c] > 0)) bad++; }
  eq(bad, 0, bad + ' land cells do not drain');
});
t('dry worlds grow terminal lakes: more land drains inland (to a lake with no outlet) than in wet worlds, and some rivers end there', () => {
  const inland = (r, m) => { let n = 0; for (let s = 0; s < m.N; s++) { if (!(r.elev[s] > 0)) continue; let c = s, k = 0; while (r.rcv[c] >= 0 && r.elev[r.rcv[c]] > 0 && k++ < m.N) c = r.rcv[c]; if (r.rcv[c] < 0 && r.lake[c] > 0) n++; } return n; };
  let dry = 0, wet = 0, dryLakes = 0, wetLakes = 0, riverEnds = 0; const m = E.buildMesh(0);
  for (const seed of ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'x', 'y']) { const rd = E.generate({ seed, quality: 0, moist: -0.8 }), rw = E.generate({ seed, quality: 0, moist: 0.8 }); dry += inland(rd, m); wet += inland(rw, m); dryLakes += rd.stats.terminalLakes; wetLakes += rw.stats.terminalLakes; riverEnds += audit(rd, m).toLake; }
  log('over 8 seeds (Draft): terminal lakes dry ' + dryLakes + ' vs wet ' + wetLakes + '; land cells draining inland: dry ' + dry + ' vs wet ' + wet + '; river cells ending in a terminal lake (dry): ' + riverEnds);
  ok(dryLakes >= wetLakes && dryLakes > 0, 'dry worlds should have terminal lakes'); ok(dry > wet, 'more inland drainage when it is dry');
});
t('lakes sit in real depressions: water surface is flat across a lake and above its bed', () => {
  const r = E.generate({ seed: 'y', quality: 1 }), m = E.buildMesh(1); let n = 0;
  for (let i = 0; i < m.N; i++) if (r.lake[i] > 0) { n++; ok(r.lake[i] >= 9, 'lake shallower than the threshold'); for (let k = 0; k < m.deg[i]; k++) { const j = m.nb[i * 6 + k]; if (r.lake[j] > 0) ok(Math.abs(r.elev[i] + r.lake[i] - (r.elev[j] + r.lake[j])) < 2, 'lake surface not level'); } }
  log(n + ' lake cells in ' + r.stats.lakes + ' lakes'); ok(n >= 20, 'expected a world with lakes'); ok(r.elev.every((e, i) => !(r.lake[i] > 0) || e > 0), 'lake below sea level');
});
t('more rain means more water in the rivers', () => {
  const sum = (moist) => { const r = E.generate({ seed: 'aurelia', quality: 0, moist }); let s = 0; for (let i = 0; i < r.N; i++) if (r.elev[i] > 0 && r.rcv[i] >= 0 && r.elev[r.rcv[i]] <= 0) s += r.Q[i]; return s; };
  const a = sum(-0.6), b = sum(0), c = sum(0.6); log('total discharge to the sea (m3/s): dry ' + Math.round(a) + ', default ' + Math.round(b) + ', wet ' + Math.round(c)); ok(a < b && b < c);
});
t('river ribbon geometry is well formed', () => {
  const r = E.generate({ seed: 'aurelia', quality: 0 }), g = E.buildRivers(E.buildMesh(0), r); eq(g.verts.length % 10, 0); ok(g.idx.length % 3 === 0 && g.idx.length > 600); const nv = g.verts.length / 10; ok(g.idx.every((i) => i < nv)); ok(g.verts.every(Number.isFinite));
});
finish('hydrology');
