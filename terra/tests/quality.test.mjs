// Quality tiers: cell counts, generation time per tier and per stage (reported), and that every tier yields a coherent world.
import { E, t, ok, eq, log, finish } from './_harness.mjs';
console.log('quality tiers');
const tiers = [['Draft', 0, 10242], ['Standard', 1, 40962], ['Fine', 2, 163842]], rows = [];
for (const [name, q, cells] of tiers) {
  t(name + ': ' + cells.toLocaleString('en-US') + ' cells, coherent world, generated in reasonable time', () => {
    const r = E.generate({ seed: 'aurelia', quality: q }); eq(r.N, cells); eq(r.elev.length, cells); eq(r.tM.length, cells * 12); eq(r.pM.length, cells * 12);
    const s = r.stats; ok(Math.abs(s.landFraction - 0.3) < 0.05, 'land fraction ' + s.landFraction); ok(s.riverCells > 250, 'rivers ' + s.riverCells); ok(s.maxElev > 3000);
    rows.push([name, cells, r.totalMs, r.times]); log(name + ': ' + r.totalMs + ' ms (tectonics ' + r.times.tectonics + ', surface ' + r.times.surface + ', climate ' + r.times.climate + ', world ' + r.times.world + '), land ' + s.landFraction + ', ' + s.riverCells + ' river cells, ' + s.lakes + ' lakes');
    ok(r.totalMs < [4000, 10000, 30000][q], 'too slow: ' + r.totalMs + ' ms');
  });
}
t('the same world at different tiers is recognisably the same planet: continents line up (land/ocean agreement at the cell level)', () => {
  const lo = E.generate({ seed: 'aurelia', quality: 0 }), hi = E.generate({ seed: 'aurelia', quality: 1 }), a = E.buildMesh(0), b = E.buildMesh(1); let agree = 0, hint;
  for (let i = 0; i < a.N; i++) { hint = b.locate(a.pos[3 * i], a.pos[3 * i + 1], a.pos[3 * i + 2], hint); if ((lo.elev[i] > 0) === (hi.elev[hint] > 0)) agree++; }
  log('land/ocean agreement between Draft and Standard: ' + (100 * agree / a.N).toFixed(1) + '%'); ok(agree / a.N > 0.9, 'tiers disagree about where the continents are');
});
t('every tier-0 world in a sweep of 12 seeds is healthy (no NaN, sane land, rivers exist)', () => {
  for (let k = 0; k < 12; k++) { const r = E.generate({ seed: 'sweep-' + k, quality: 0, plates: 4 + k * 3 }); ok(r.elev.every(Number.isFinite) && r.tAnn.every(Number.isFinite) && r.pAnn.every(Number.isFinite)); ok(r.stats.landFraction > 0.2 && r.stats.landFraction < 0.4, 'land ' + r.stats.landFraction); ok(r.stats.riverCells > 60, 'rivers in sweep-' + k); }
});
finish('quality');
