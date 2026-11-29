// Plates, boundaries, elevation and sea level.
import { E, t, ok, eq, near, log, finish, wmean } from './_harness.mjs';
console.log('tectonics and mass');
const mesh = E.buildMesh(0), N = mesh.N;
const landFrac = (r) => wmean(mesh, () => true, (i) => (r.elev[i] > 0 ? 1 : 0));
t('the mesh is a sound sphere: 10,242 cells, 12 pentagons, neighbours symmetric, areas sum to 4 pi', () => {
  eq(N, 10242); let five = 0, six = 0, area = 0;
  for (let i = 0; i < N; i++) {
    if (mesh.deg[i] === 5) five++; else if (mesh.deg[i] === 6) six++; area += mesh.area[i];
    for (let k = 0; k < mesh.deg[i]; k++) { const j = mesh.nb[i * 6 + k]; let back = false; for (let q = 0; q < mesh.deg[j]; q++) if (mesh.nb[j * 6 + q] === i) back = true; ok(back, 'asymmetric neighbour'); }
  }
  eq(five, 12); eq(six, N - 12); near(area, 4 * Math.PI, 1e-6);
});
t('land fraction falls monotonically as sea level rises, and tracks the requested ocean cover', () => {
  const seas = [0.4, 0.55, 0.7, 0.85, 0.93]; let prev = 2;
  for (const sea of seas) { const r = E.generate({ seed: 'aurelia', quality: 0, sea }), lf = landFrac(r); log('ocean ' + sea + ' -> land ' + lf.toFixed(3)); ok(lf < prev, 'not monotonic at ' + sea); near(lf, 1 - sea, 0.045, 'land fraction far from 1 - ocean cover'); prev = lf; }
});
t('monotonic for several seeds', () => { for (const seed of ['x1', 'x2', 'x3']) { let prev = 2; for (const sea of [0.45, 0.65, 0.85]) { const lf = landFrac(E.generate({ seed, quality: 0, sea })); ok(lf < prev, seed + ' ' + sea); prev = lf; } } });
t('the requested number of plates exists, every plate has cells, and sizes vary', () => {
  for (const n of [4, 9, 16, 30, 40]) {
    const r = E.generate({ seed: 'plates', quality: 0, plates: n }); eq(r.plates.length, n);
    const count = new Array(n).fill(0); for (let i = 0; i < N; i++) count[r.plate[i]]++;
    ok(count.every((c) => c > 0), 'an empty plate at n=' + n); const sum = r.plates.reduce((a, p) => a + p.area, 0); near(sum, 1, 0.01, 'plate areas should sum to the sphere');
    if (n >= 9) ok(Math.max(...count) > 1.5 * Math.min(...count), 'sizes too uniform');
  }
});
t('plates have both crust types and rotation poles are unit vectors', () => {
  const r = E.generate({ seed: 'crust', quality: 0, plates: 14 }); ok(r.plates.some((p) => p.continental) && r.plates.some((p) => !p.continental));
  for (const p of r.plates) near(Math.hypot(...p.axis), 1, 0.01);
  const cont = r.plates.filter((p) => p.continental).reduce((a, p) => a + p.area, 0); ok(cont > 0.2 && cont < 0.7, 'continental share ' + cont); log('continental plate share ' + cont.toFixed(2));
});
t('boundaries: all three kinds occur, only on plate edges, and convergent ones are the highest', () => {
  const r = E.generate({ seed: 'aurelia', quality: 1, plates: 14 }), m = E.buildMesh(1), cnt = [0, 0, 0, 0]; let conv = 0, cn = 0, div = 0, dn = 0, land = 0, ln = 0;
  for (let i = 0; i < m.N; i++) {
    const b = r.bnd[i]; cnt[b]++;
    if (b) { let edge = false; for (let k = 0; k < m.deg[i]; k++) if (r.plate[m.nb[i * 6 + k]] !== r.plate[i]) edge = true; ok(edge, 'boundary cell that is not on a plate edge'); }
    if (b === 1 && r.elev[i] > 0) { conv += r.elev[i]; cn++; } if (b === 2 && r.elev[i] > 0) { div += r.elev[i]; dn++; } if (r.elev[i] > 0) { land += r.elev[i]; ln++; }
  }
  log('boundary cells: convergent ' + cnt[1] + ', divergent ' + cnt[2] + ', transform ' + cnt[3]); ok(cnt[1] > 0 && cnt[2] > 0 && cnt[3] > 0, 'a boundary type is missing');
  ok(cn > 20 && conv / cn > 1.15 * (land / ln), 'convergent land boundaries should stand above the average land (' + (conv / cn).toFixed(0) + ' vs ' + (land / ln).toFixed(0) + ' m)');
  // mountains: most of the very high ground is near a convergent boundary or a hotspot-free plate edge
  const conv1 = []; for (let i = 0; i < m.N; i++) if (r.bnd[i] === 1) conv1.push(i);
  let peaks = 0, near1 = 0; for (let i = 0; i < m.N; i++) { if (r.elev[i] < 3000) continue; peaks++; let best = -1; for (const c of conv1) { const d = m.pos[3 * i] * m.pos[3 * c] + m.pos[3 * i + 1] * m.pos[3 * c + 1] + m.pos[3 * i + 2] * m.pos[3 * c + 2]; if (d > best) best = d; } if (Math.acos(Math.min(1, best)) < 0.3) near1++; }
  log(peaks + ' cells above 3,000 m, ' + near1 + ' (' + (100 * near1 / Math.max(1, peaks)).toFixed(0) + '%) within 0.3 rad of a convergent boundary'); ok(peaks > 40 && near1 / peaks > 0.7, 'high mountains should sit at convergent boundaries');
  log('mean land elevation: convergent boundaries ' + Math.round(conv / cn) + ' m, divergent ' + (dn ? Math.round(div / dn) : '-') + ' m, all land ' + Math.round(land / ln) + ' m');
});
t('elevation range is plausible: peaks below 10 km, trenches above -11 km', () => {
  for (const seed of ['aurelia', 'k2', 'k3']) { const r = E.generate({ seed, quality: 1 }); log(seed + ': ' + r.stats.minElev + ' to ' + r.stats.maxElev + ' m'); ok(r.stats.maxElev > 2500 && r.stats.maxElev < 10000, 'peak ' + r.stats.maxElev); ok(r.stats.minElev < -3000 && r.stats.minElev > -11000, 'trench ' + r.stats.minElev); }
});
t('older planets are more eroded: mean land elevation and the highest peak fall with age', () => {
  const stat = (age) => { const r = E.generate({ seed: 'aurelia', quality: 0, age }); return { mean: wmean(mesh, (i) => r.elev[i] > 0, (i) => r.elev[i]), max: r.stats.maxElev }; };
  const y = stat(0), m = stat(0.5), o = stat(1);
  log('mean land elevation: age 0 ' + Math.round(y.mean) + ' m, 0.5 ' + Math.round(m.mean) + ' m, 1 ' + Math.round(o.mean) + ' m; peaks ' + y.max + ' / ' + m.max + ' / ' + o.max);
  ok(y.mean > m.mean && m.mean > o.mean, 'mean elevation should fall'); ok(y.max > o.max, 'peaks should fall');
});
t('no NaN or infinities in the surface', () => { const r = E.generate({ seed: 'aurelia', quality: 0 }); for (const k of ['elev', 'lake', 'bd', 'conv']) ok(r[k].every(Number.isFinite), k + ' has a non-finite value'); });
finish('tectonics');
