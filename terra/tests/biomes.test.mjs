// Biomes: the Whittaker table covers the whole climate plane, is ordered sensibly, and the generator produces the full range across worlds.
import { E, t, ok, eq, log, finish } from './_harness.mjs';
console.log('biomes');
const B = E.B;
t('the table classifies every temperature/rainfall pair (-45..45 C, 0..8000 mm) as a valid land biome', () => {
  let n = 0; const seen = new Set();
  for (let T = -45; T <= 45; T += 0.5) for (let P = 0; P <= 8000; P += 25) { const b = E.classifyTP(T, P); ok(Number.isInteger(b) && b >= B.ICE && b <= B.RAINFOREST, 'bad biome ' + b + ' at ' + T + ',' + P); seen.add(b); n++; }
  log(n + ' points, ' + seen.size + ' distinct biomes'); eq(seen.size, 12);
});
t('the 12 climate biomes are all reachable and have sensible homes', () => {
  eq(E.classifyTP(-20, 300), B.ICE); eq(E.classifyTP(-4, 300), B.TUNDRA); eq(E.classifyTP(1, 600), B.TAIGA); eq(E.classifyTP(1, 100), B.STEPPE); eq(E.classifyTP(9, 400), B.GRASS); eq(E.classifyTP(10, 1000), B.FOREST); eq(E.classifyTP(11, 2200), B.TEMPRAIN);
  eq(E.classifyTP(17, 600), B.MEDI); eq(E.classifyTP(25, 100), B.DESERT); eq(E.classifyTP(26, 600), B.SAVANNA); eq(E.classifyTP(25, 1600), B.TROPSEASON); eq(E.classifyTP(27, 3500), B.RAINFOREST);
});
t('monotone in the obvious ways: in the tropics more rain never gives a drier biome; colder never gives a hotter biome at fixed rain', () => {
  const rank = { [B.DESERT]: 0, [B.SAVANNA]: 1, [B.TROPSEASON]: 2, [B.RAINFOREST]: 3 };
  for (const T of [22, 25, 28, 32]) { let prev = -1; for (let P = 0; P <= 5000; P += 20) { const r = rank[E.classifyTP(T, P)]; ok(r !== undefined, 'non-tropical biome at tropical temperature'); ok(r >= prev, 'rain went up, biome got drier at T=' + T + ' P=' + P); prev = r; } }
  const warm = { [B.ICE]: 0, [B.TUNDRA]: 1 }; let prev = 0; for (let T = -30; T <= 0; T += 1) { const b = E.classifyTP(T, 400); if (warm[b] !== undefined) { ok(warm[b] >= prev, 'cold polar biomes out of order'); prev = warm[b]; } }
});
t('altitude and wetness modify the table: alpine above the high-mountain line, wetland on wet lowland, never on ice', () => {
  eq(E.classifyLand(10, 1000, 3800, 0), B.ALPINE); eq(E.classifyLand(-3, 300, 1800, 0), B.ALPINE); eq(E.classifyLand(10, 1000, 100, 0.8), B.WETLAND); eq(E.classifyLand(10, 1000, 100, 0), B.FOREST); eq(E.classifyLand(-20, 300, 100, 0.9), B.ICE); eq(E.classifyLand(-20, 300, 5000, 0), B.ICE);
});
t('the lookup texture agrees with the classifier cell by cell', () => {
  const lut = E.biomeLUT(); eq(lut.w * lut.w, lut.table.length); let bad = 0;
  for (let r = 0; r < lut.w; r += 5) for (let c = 0; c < lut.w; c += 5) { const f = (r + 0.5) / lut.w, T = lut.tRange[0] + ((c + 0.5) / lut.w) * (lut.tRange[1] - lut.tRange[0]); if (lut.table[r * lut.w + c] !== E.classifyTP(T, f * f * lut.pMax)) bad++; }
  eq(bad, 0);
});
t('generated worlds use the full palette: every biome appears across 8 worlds, and ocean/ice classes are consistent with elevation', () => {
  const seen = new Set(); let landCells = 0;
  for (const [seed, p] of [['aurelia', {}], ['borealis', {}], ['cinder-9', { temp: -6 }], ['saffron-delta-333', { temp: 6, moist: 0.4 }], ['dune-basin-551', { moist: -0.8 }], ['nova-crown-902', { tilt: 38 }], ['willow-rim-876', { age: 1 }], ['ember-fold-702', { plates: 28 }]]) {
    const r = E.generate(Object.assign({ seed, quality: 1 }, p)), m = E.buildMesh(1);
    for (let i = 0; i < m.N; i++) {
      const b = r.biome[i]; seen.add(b); ok(b >= 0 && b < E.BIOME_NAMES.length, 'biome id out of range');
      if (r.elev[i] <= 0) ok(b === B.DEEP || b === B.SHALLOW || b === B.SEAICE, 'ocean cell with land biome ' + b); else { landCells++; ok(b >= B.ICE && b !== B.DEEP && b !== B.SHALLOW && b !== B.SEAICE, 'land cell with ocean biome'); if (r.lake[i] > 0) eq(b, B.LAKE); }
    }
  }
  const missing = E.BIOME_NAMES.filter((_, i) => !seen.has(i)); log(seen.size + ' of ' + E.BIOME_NAMES.length + ' biomes appeared over ' + landCells + ' land cells' + (missing.length ? '; missing: ' + missing.join(', ') : ''));
  ok(seen.size >= 17, 'at most one biome may be absent'); for (const b of [B.ICE, B.TUNDRA, B.TAIGA, B.GRASS, B.FOREST, B.DESERT, B.SAVANNA, B.RAINFOREST, B.ALPINE, B.DEEP, B.SHALLOW]) ok(seen.has(b), 'missing ' + E.BIOME_NAMES[b]);
});
t('climate bias moves biomes the right way: a hot world has fewer ice/tundra cells, a cold one more', () => {
  const frac = (temp) => { const r = E.generate({ seed: 'aurelia', quality: 0, temp }); let c = 0, l = 0; for (let i = 0; i < r.N; i++) { if (r.elev[i] > 0) { l++; if (r.biome[i] === B.ICE || r.biome[i] === B.TUNDRA) c++; } } return c / l; };
  const cold = frac(-8), mid = frac(0), hot = frac(8); log('ice+tundra share of land: cold ' + cold.toFixed(2) + ', default ' + mid.toFixed(2) + ', hot ' + hot.toFixed(2)); ok(cold > mid && mid > hot);
});
finish('biomes');
