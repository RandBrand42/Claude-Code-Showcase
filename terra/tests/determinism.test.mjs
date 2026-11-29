// Determinism: the same seed and parameters give a byte-identical world, different seeds or settings do not, and the staged cache never changes a result.
import { E, t, ok, eq, log, finish } from './_harness.mjs';
const H = (p) => E.hashResult(E.generate(p));
console.log('determinism');
t('same seed + params -> identical hash (three fresh runs)', () => { const a = H({ seed: 'aurelia', quality: 0 }), b = H({ seed: 'aurelia', quality: 0 }), c = H({ seed: 'aurelia', quality: 0 }); eq(a, b); eq(b, c); log('hash ' + a); });
t('identical hash at the default quality (41k cells) too', () => { eq(H({ seed: 'ember-fold-702', quality: 1 }), H({ seed: 'ember-fold-702', quality: 1 })); });
t('byte-identical arrays, not just the hash', () => {
  const a = E.generate({ seed: 'basalt', quality: 0 }), b = E.generate({ seed: 'basalt', quality: 0 });
  for (const k of ['elev', 'lake', 'plate', 'bnd', 'tAnn', 'pAnn', 'pM', 'tM', 'Q', 'rcv', 'biome', 'wet']) { const x = new Uint8Array(a[k].buffer, a[k].byteOffset, a[k].byteLength), y = new Uint8Array(b[k].buffer, b[k].byteOffset, b[k].byteLength); ok(x.length === y.length && x.every((v, i) => v === y[i]), k + ' differs'); }
});
t('different seeds give different worlds', () => { const hs = new Set(['a', 'b', 'c', 'd', 'e', 'f'].map((s) => H({ seed: s, quality: 0 }))); eq(hs.size, 6); });
t('every setting changes the world', () => {
  const base = { seed: 'aurelia', quality: 0 }, h0 = H(base), seen = new Set([h0]);
  for (const [k, v] of [['plates', 20], ['sea', 0.85], ['age', 0.1], ['temp', 5], ['moist', 0.6], ['tilt', 5]]) { const h = H(Object.assign({}, base, { [k]: v })); ok(!seen.has(h), k + ' had no effect'); seen.add(h); }
});
t('the staged cache gives exactly what a fresh run gives, whatever the slider order', () => {
  const s = E.createSession(), base = { seed: 'cinder-9', quality: 0 };
  s.run(base); const steps = [{ moist: 0.5 }, { moist: 0.5, temp: -4 }, { moist: 0.5, temp: -4, age: 0.9 }, { moist: 0.5, temp: -4, age: 0.9, sea: 0.8 }, { moist: -0.3, temp: 2, age: 0.2, sea: 0.6, plates: 18 }, base];
  for (const st of steps) { const p = Object.assign({}, base, st); eq(E.hashResult(s.run(p)), H(p), 'cached run differs from a fresh run for ' + JSON.stringify(st)); }
});
t('cached re-runs are much cheaper than a full run', () => {
  const s = E.createSession(), base = { seed: 'aurelia', quality: 1 }; const full = s.run(base).totalMs, moist = s.run(Object.assign({}, base, { moist: 0.4 })).totalMs, sea = s.run(Object.assign({}, base, { moist: 0.4, sea: 0.8 })).totalMs;
  log('full ' + full + ' ms, moisture only ' + moist + ' ms, sea level ' + sea + ' ms'); ok(moist < full * 0.2, 'moisture slider should skip tectonics, erosion and climate'); ok(sea < full, 'sea level should skip tectonics');
});
t('parameters are clamped and sanitised', () => { const p = E.normParams({ seed: '', plates: 999, sea: -3, tilt: 'x', moist: 9 }); eq(p.plates, 40); eq(p.sea, 0.3); eq(p.tilt, 23.5); eq(p.moist, 1); eq(p.seed, 'aurelia'); });
finish('determinism');
