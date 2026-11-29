// Climate: temperature structure, winds and rain shadows (on a synthetic ridge), seasons, and sanity of every number.
import { E, t, ok, eq, near, log, finish, wmean, D2R } from './_harness.mjs';
console.log('climate');
const m0 = E.buildMesh(0), N0 = m0.N;
const lat = (m, i) => m.lat[i] / D2R, lon = (m, i) => m.lon[i] / D2R;

t('the equator is warmer than the poles, and temperature falls from equator to pole in each hemisphere', () => {
  const r = E.generate({ seed: 'aurelia', quality: 0 }); const band = (a, b) => wmean(m0, (i) => Math.abs(lat(m0, i)) >= a && Math.abs(lat(m0, i)) < b, (i) => r.tAnn[i]);
  const eqT = band(0, 15), mid = band(30, 45), sub = band(55, 70), pole = band(75, 91); log('mean T by band: equator ' + eqT.toFixed(1) + ', 30-45 ' + mid.toFixed(1) + ', 55-70 ' + sub.toFixed(1) + ', poles ' + pole.toFixed(1)); ok(eqT > mid && mid > sub && sub > pole, 'not monotonic'); ok(eqT - pole > 30, 'pole-equator contrast too small');
  ok(eqT > 18 && eqT < 32, 'tropics implausible'); ok(Math.abs(r.stats.meanTemp - 15) < 5, 'global mean temperature ' + r.stats.meanTemp);
});
t('temperature falls with altitude (about 6.5 C per km), compared within the same latitude band', () => {
  const r = E.generate({ seed: 'aurelia', quality: 1 }), m = E.buildMesh(1); const lowish = wmean(m, (i) => Math.abs(lat(m, i)) < 40 && r.elev[i] > 0 && r.elev[i] < 400, (i) => r.tAnn[i]), high = wmean(m, (i) => Math.abs(lat(m, i)) < 40 && r.elev[i] > 2500, (i) => r.tAnn[i]), hh = wmean(m, (i) => Math.abs(lat(m, i)) < 40 && r.elev[i] > 2500, (i) => r.elev[i]);
  log('low land ' + lowish.toFixed(1) + ' C, high land (' + Math.round(hh) + ' m) ' + high.toFixed(1) + ' C'); ok(lowish - high > 8, 'mountains should be much colder');
});
t('temperature bias shifts the whole planet by that amount', () => {
  const a = E.generate({ seed: 'aurelia', quality: 0, temp: 0 }), b = E.generate({ seed: 'aurelia', quality: 0, temp: 6 }); near(b.stats.meanTemp - a.stats.meanTemp, 6, 0.01);
});
t('moisture bias scales rainfall (x2 per +1)', () => {
  const a = E.generate({ seed: 'aurelia', quality: 0, moist: 0 }), b = E.generate({ seed: 'aurelia', quality: 0, moist: 1 }); let ra = 0, rb = 0; for (let i = 0; i < N0; i++) { ra += a.pAnn[i]; rb += b.pAnn[i]; } near(rb / ra, 2, 0.01);
});
t('no NaN, no infinity, no negative rain, in any month, for 8 very different worlds', () => {
  const worlds = [{}, { temp: 12, moist: 1 }, { temp: -12, moist: -1 }, { tilt: 45 }, { tilt: 0 }, { sea: 0.95 }, { sea: 0.3, plates: 40 }, { age: 1, plates: 4 }];
  worlds.forEach((p, k) => { const r = E.generate(Object.assign({ seed: 'nan' + k, quality: 0 }, p)); for (const key of ['tM', 'pM', 'tAnn', 'pAnn', 'Q', 'elev', 'wet']) ok(r[key].every(Number.isFinite), key + ' non-finite in world ' + JSON.stringify(p)); ok(r.pM.every((v) => v >= 0), 'negative rain ' + JSON.stringify(p)); ok(r.tM.every((v) => v > -90 && v < 70), 'implausible temperature ' + JSON.stringify(p)); ok(r.pAnn.every((v) => v < 16000), 'implausible rainfall'); });
});
t('tropical belt is wet and the subtropics drier, over the ocean (convergence zone vs subsidence)', () => {
  const r = E.generate({ seed: 'aurelia', quality: 1 }), m = E.buildMesh(1); const oc = (a, b) => wmean(m, (i) => r.elev[i] <= 0 && Math.abs(lat(m, i)) >= a && Math.abs(lat(m, i)) < b, (i) => r.pAnn[i]); const itcz = oc(0, 10), sub = oc(20, 32), mid = oc(40, 55);
  log('ocean rainfall: tropics ' + Math.round(itcz) + ' mm, subtropics ' + Math.round(sub) + ' mm, mid-latitudes ' + Math.round(mid) + ' mm'); ok(itcz > 1.8 * sub, 'ITCZ should be much wetter than the subtropical highs'); ok(mid > sub * 0.8, 'storm track should not be drier than the dry belt');
});

/** a synthetic world: sea everywhere except a northern land strip crossed by a north-south ridge at longitude 0 */
function ridgeWorld(withRidge) {
  const elev = new Float32Array(N0);
  for (let i = 0; i < N0; i++) { const la = lat(m0, i), lo = lon(m0, i); if (la > 24 && la < 62 && Math.abs(lo) < 75) { const ridge = withRidge ? 3200 * Math.exp(-Math.pow(lo / 6, 2)) : 0; elev[i] = 150 + ridge; } else elev[i] = -3000; }
  return elev;
}
t('rain shadow: on a synthetic ridge the windward (west) slope is much wetter than the lee (east) side', () => {
  const P = E.normParams({ quality: 0 }), flat = E.stageC(m0, ridgeWorld(false), P, () => {}), ridge = E.stageC(m0, ridgeWorld(true), P, () => {});
  const ann = (C, i) => { let s = 0; for (let k = 0; k < 12; k++) s += C.Pm[i * 12 + k]; return s; }, sel = (a, b) => (i) => lat(m0, i) > 34 && lat(m0, i) < 52 && lon(m0, i) > a && lon(m0, i) < b;
  const mean = (C, a, b) => wmean(m0, sel(a, b), (i) => ann(C, i));
  const windward = mean(ridge, -22, -7), lee = mean(ridge, 7, 22), windFlat = mean(flat, -22, -7), leeFlat = mean(flat, 7, 22);
  log('annual rain (mm): ridge windward ' + Math.round(windward) + ', ridge lee ' + Math.round(lee) + '; flat control west ' + Math.round(windFlat) + ' / east ' + Math.round(leeFlat));
  ok(windward > lee * 1.35, 'windward side should be at least 35% wetter than the lee'); ok(lee < leeFlat * 0.9, 'the ridge should dry out the lee compared with flat terrain'); ok(windward > windFlat * 1.1, 'the ridge should wet the windward side');
  ok(windFlat > leeFlat * 0.7 && windFlat < leeFlat * 1.6, 'without a ridge the two sides should be comparable (control)');
});
t('rain shadow also appears on generated worlds: across ridges in the westerlies the windward side is usually wetter than the lee (3 worlds)', () => {
  // along each parallel, compare rainfall 4.5 degrees west and east of every high land cell that stands clearly above land on both sides
  let n = 0, wetter = 0, ratio = 0;
  for (const seed of ['aurelia', 'borealis', 'ember-fold-702']) {
    const r = E.generate({ seed, quality: 1 }), m = E.buildMesh(1);
    for (let i = 0; i < m.N; i++) {
      const la = lat(m, i); if (!(Math.abs(la) > 28 && Math.abs(la) < 58) || r.elev[i] < 1500) continue;
      const find = (dlon) => { const v = E.lonLatToVec(lon(m, i) + dlon, la); return m.locate(v[0], v[1], v[2], i); };
      const w = find(-4.5), e = find(4.5); if (!(r.elev[w] > 0 && r.elev[e] > 0) || r.elev[w] > r.elev[i] - 500 || r.elev[e] > r.elev[i] - 500) continue;
      n++; if (r.pAnn[w] > r.pAnn[e]) wetter++; ratio += Math.log(Math.max(r.pAnn[w], 1) / Math.max(r.pAnn[e], 1));
    }
  }
  log(n + ' ridge cells with lower land on both sides: windward side wetter in ' + wetter + ' (' + (100 * wetter / Math.max(n, 1)).toFixed(0) + '%), geometric-mean windward/lee rainfall ratio ' + Math.exp(ratio / Math.max(n, 1)).toFixed(2));
  ok(n > 25, 'too few ridge samples (' + n + ')'); ok(wetter / n > 0.6, 'windward side should usually be wetter'); ok(Math.exp(ratio / n) > 1.15, 'windward side should be wetter on average');
});
t('seasons: no tilt means no seasons; with tilt, high-latitude interiors swing and the hemispheres are opposed', () => {
  const flat = E.generate({ seed: 'aurelia', quality: 0, tilt: 0 }), tilted = E.generate({ seed: 'aurelia', quality: 0, tilt: 23.5 }), big = E.generate({ seed: 'aurelia', quality: 0, tilt: 45 });
  const swing = (r, pick) => wmean(m0, pick, (i) => { let lo = 1e9, hi = -1e9; for (let k = 0; k < 12; k++) { const v = r.tM[i * 12 + k]; lo = Math.min(lo, v); hi = Math.max(hi, v); } return hi - lo; });
  const hi = (i) => Math.abs(lat(m0, i)) > 45 && Math.abs(lat(m0, i)) < 70 && flat.elev[i] > 0;
  const s0 = swing(flat, hi), s1 = swing(tilted, hi), s2 = swing(big, hi); log('mean annual swing over land at 45-70 degrees: tilt 0 -> ' + s0.toFixed(1) + ' C, 23.5 -> ' + s1.toFixed(1) + ' C, 45 -> ' + s2.toFixed(1) + ' C'); ok(s0 < 3, 'no tilt, no seasons'); ok(s1 > 14, 'seasons should be strong over high-latitude land'); ok(s2 > s1, 'more tilt, bigger swing');
  const north = (r, mo) => wmean(m0, (i) => lat(m0, i) > 40 && lat(m0, i) < 70, (i) => r.tM[i * 12 + mo]), south = (r, mo) => wmean(m0, (i) => lat(m0, i) < -40 && lat(m0, i) > -70, (i) => r.tM[i * 12 + mo]);
  ok(north(tilted, 6) > north(tilted, 0) + 8, 'northern summer is July'); ok(south(tilted, 0) > south(tilted, 6) + 2, 'southern summer is January');
});
t('land is more continental than sea: bigger seasonal swing inland than on islands at the same latitude', () => {
  const r = E.generate({ seed: 'aurelia', quality: 1 }), m = E.buildMesh(1); const swing = (i) => { let lo = 1e9, hi = -1e9; for (let k = 0; k < 12; k++) { const v = r.tM[i * 12 + k]; lo = Math.min(lo, v); hi = Math.max(hi, v); } return hi - lo; };
  const band = (i) => lat(m, i) > 35 && lat(m, i) < 60; const land = wmean(m, (i) => band(i) && r.elev[i] > 0 && r.maritime[i] < 0.35, swing), sea = wmean(m, (i) => band(i) && r.elev[i] <= 0, swing); log('seasonal swing 35-60 N: continental interior ' + land.toFixed(1) + ' C vs open ocean ' + sea.toFixed(1) + ' C'); ok(land > sea * 1.5);
});
finish('climate');
