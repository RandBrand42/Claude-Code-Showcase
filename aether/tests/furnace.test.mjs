// Aether - CPU reference tracer tests: white furnace, energy conservation, NEE+MIS vs brute force, preset sanity.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const M = require('../js/math.js');
const S = require('../js/scene.js');
const C = require('../js/cpu.js');

let pass = 0, fail = 0;
const check = (name, ok, info = '') => { if (ok) pass++; else { fail++; console.log('  FAIL ' + name + ' ' + info); } };
const T = S.TYPE;
const mk = (objects, sky, extra) => S.compile(Object.assign({
  objects, sky: Object.assign({ on: false, sunOn: false, env: [0, 0, 0], time: 12, gain: 1, sunIntensity: 4, sunSize: 0.03, azimuth: 0.9 }, sky),
  camera: { target: [0, 0, 0], yaw: 0, pitch: 0, dist: 6, fov: 30, aperture: 0, focus: 0 }, maxDepth: 40, exposure: 1,
}, extra));
const furnace = (objects, extra) => mk(objects, { furnace: 1 }, extra);
const obj = (type, pos, size, mat, extra) => Object.assign({ type, pos, size, yaw: 0, pitch: 0, mat, name: 'o' }, extra);
const sphereAt = (p, r, m) => obj(T.sphere, p, [r, 0, 0, 0], m);

/** mean +/- standard error of the radiance over N camera rays aimed at the scene centre (jittered inside the given NDC box) */
function estimate(c, N, opts, seed = 1, box = 0.35) {
  const rng = M.makeRng(seed), cb = S.cameraBasis(c.camera); let s = 0, s2 = 0;
  for (let i = 0; i < N; i++) {
    const ray = S.generateRay(cb, 1, (rng.next() * 2 - 1) * box, (rng.next() * 2 - 1) * box, 0, 0);
    const v = C.radiance(c, ray.ro, ray.rd, rng, opts), l = M.lum(v);
    s += l; s2 += l * l;
  }
  const mean = s / N; return { mean, se: Math.sqrt(Math.max(s2 / N - mean * mean, 0) / N) };
}
const surf = (color, rough = 1, metal = 0, coat = 0) => S.mat({ color, rough, metal, coat });

// ---- white furnace -------------------------------------------------------------------------------------------
{
  const e1 = estimate(furnace([sphereAt([0, 0, 0], 1, surf([1, 1, 1]))]), 4000, { nee: true, maxDepth: 40 });
  // the 4% dielectric specular lobe + (1 - F) diffuse lose a few percent at grazing angles, but the result must sit at 1 and never above
  check('white furnace: albedo-1 diffuse sphere radiates 1 (got ' + e1.mean.toFixed(4) + ')', e1.mean > 0.94 && e1.mean < 1.005);
  const e2 = estimate(furnace([sphereAt([0, 0, 0], 1, surf([0.5, 0.5, 0.5]))]), 4000, { nee: true, maxDepth: 40 });
  check('furnace: albedo 0.5 gives ~0.5 (got ' + e2.mean.toFixed(4) + ')', e2.mean > 0.47 && e2.mean < 0.55);
  let monotone = true, prev = 0;
  for (const a of [0.1, 0.3, 0.5, 0.7, 0.9, 1.0]) { const e = estimate(furnace([sphereAt([0, 0, 0], 1, surf([a, a, a]))]), 1500, { maxDepth: 40 }, 3); if (e.mean < prev || e.mean > 1.005) monotone = false; prev = e.mean; }
  check('furnace: reflected radiance grows with albedo and never exceeds the incident 1.0', monotone);

  // glass in a furnace conserves energy exactly (Fresnel splits, TIR, no absorption)
  for (const [ior, rough] of [[1.5, 0], [1.9, 0], [1.5, 0.3]]) {
    const e = estimate(furnace([sphereAt([0, 0, 0], 1, S.mat({ kind: S.KIND.glass, color: [1, 1, 1], ior, rough, density: 0 }))]), 6000, { maxDepth: 40 }, 4);
    check('furnace: clear glass sphere ior ' + ior + ' rough ' + rough + ' = 1 (got ' + e.mean.toFixed(4) + ' +/- ' + e.se.toFixed(4) + ')', Math.abs(e.mean - 1) < 0.03);
  }
  // Beer-Lambert: a tinted sphere darkens
  const tint = estimate(furnace([sphereAt([0, 0, 0], 1, S.mat({ kind: S.KIND.glass, color: [0.4, 0.8, 0.3], ior: 1.5, density: 1.5 }))]), 3000, { maxDepth: 40 }, 5);
  check('Beer-Lambert absorption darkens (furnace < 1: ' + tint.mean.toFixed(3) + ')', tint.mean < 0.9 && tint.mean > 0.2);

  // GGX metal with unit F0: never gains energy; smooth one ~1
  const m1 = estimate(furnace([sphereAt([0, 0, 0], 1, surf([1, 1, 1], 0.3, 1))]), 4000, { maxDepth: 40 }, 6);
  const m2 = estimate(furnace([sphereAt([0, 0, 0], 1, surf([1, 1, 1], 0.9, 1))]), 4000, { maxDepth: 40 }, 6);
  check('furnace: white GGX metal rough 0.3 in (0.9, 1.01) = ' + m1.mean.toFixed(3) + '; rough 0.9 loses energy (' + m2.mean.toFixed(3) + ' < 1)', m1.mean > 0.9 && m1.mean < 1.01 && m2.mean < 1.0 && m2.mean > 0.4);
  const cc = estimate(furnace([sphereAt([0, 0, 0], 1, surf([1, 1, 1], 0.4, 0, 1))]), 4000, { maxDepth: 40 }, 7);
  check('furnace: clear-coated white plastic <= 1 (got ' + cc.mean.toFixed(4) + ')', cc.mean < 1.01 && cc.mean > 0.9);

  // enclosure: an open-fronted albedo-1 room inside a uniform environment is in equilibrium at exactly 1
  const white = surf([1, 1, 1]);
  const room = (m) => [
    obj(T.box, [0, -0.1, 0], [2.1, 0.1, 2.1], m), obj(T.box, [0, 4.1, 0], [2.1, 0.1, 2.1], m), obj(T.box, [0, 2, -2.1], [2.1, 2.1, 0.1], m),
    obj(T.box, [-2.1, 2, 0], [0.1, 2.1, 2.1], m), obj(T.box, [2.1, 2, 0], [0.1, 2.1, 2.1], m),
  ];
  const cam = { target: [0, 2, 0], yaw: 0, pitch: 0, dist: 9, fov: 30, aperture: 0, focus: 0 };
  // near-mirror white metal walls conserve energy bounce after bounce, so the equilibrium is exactly the environment
  const encM = estimate(furnace(room(surf([1, 1, 1], 0.2, 1)), { camera: cam }), 5000, { maxDepth: 60 }, 8, 0.6);
  check('furnace enclosure: albedo-1 glossy-metal room = 1 within 3% and never above (got ' + encM.mean.toFixed(4) + ')', encM.mean > 0.97 && encM.mean < 1.01);
  // matte walls: single-scatter GGX loses a little energy per bounce at grazing angles, so the room settles below 1 - documented, never above
  const enc = estimate(furnace(room(white), { camera: cam }), 5000, { maxDepth: 60 }, 8, 0.6);
  check('furnace enclosure: albedo-1 matte room stays in (0.6, 1.0) (got ' + enc.mean.toFixed(4) + ': per-bounce loss of the single-scatter specular lobe)', enc.mean > 0.6 && enc.mean < 1.005);
  const grey = estimate(furnace(room(surf([0.7, 0.7, 0.7])), { camera: cam }), 3000, { maxDepth: 60 }, 8, 0.6);
  check('furnace enclosure: albedo 0.7 room is darker than the albedo 1.0 room (' + grey.mean.toFixed(3) + ' < ' + enc.mean.toFixed(3) + ')', grey.mean < enc.mean);
}

// ---- NEE + MIS vs brute force -------------------------------------------------------------------------------------
{
  const lightSphere = obj(T.sphere, [0.2, 2.6, 0.2], [0.55, 0, 0, 0], S.mat({ kind: S.KIND.emissive, color: [1, 0.9, 0.8], emit: 7 }));
  const base = [
    obj(T.plane, [0, 0, 0], [0, 1, 0, 0], surf([0.7, 0.7, 0.7])),
    sphereAt([-0.2, 0.7, 0], 0.7, surf([0.8, 0.3, 0.2])),
    sphereAt([1.3, 0.45, 0.6], 0.45, surf([0.9, 0.9, 0.9], 0.35, 1)),
  ];
  const cam = { target: [0.3, 0.6, 0.2], yaw: 0.3, pitch: 0.55, dist: 6, fov: 38, aperture: 0, focus: 0 };
  const run = (label, objs, sky, N) => {
    const c = mk(objs, sky, { camera: cam, maxDepth: 5 });
    const a = estimate(c, N, { nee: true, maxDepth: 5 }, 11, 0.9), b = estimate(c, N, { nee: false, maxDepth: 5 }, 12, 0.9);
    const z = Math.abs(a.mean - b.mean) / Math.hypot(a.se, b.se);
    check('NEE+MIS agrees with brute force: ' + label + ' (' + a.mean.toFixed(4) + ' vs ' + b.mean.toFixed(4) + ', z=' + z.toFixed(2) + ')', z < 4 && Math.abs(a.mean - b.mean) / b.mean < 0.05);
    check('MIS lowers the variance: ' + label + ' (se ' + a.se.toFixed(4) + ' vs ' + b.se.toFixed(4) + ')', a.se < b.se);
  };
  run('sphere light', [...base, lightSphere], {}, 150000);
  const quadLight = obj(T.quad, [0.1, 2.8, 0], [0.7, 0.6, 0.6, 0], S.mat({ kind: S.KIND.emissive, color: [1, 1, 1], emit: 5 }), { aim: [0, 0, 0] });
  run('rectangular light', [...base, quadLight], {}, 60000);
  // sun with a generous disc size, so the brute-force (BSDF-only) reference is not hopelessly noisy
  run('sun + sky', base, { on: true, sunOn: true, time: 14, sunIntensity: 3, sunSize: 0.25, azimuth: 0.6, env: [0, 0, 0] }, 60000);
  run('sphere light + sun', [...base, lightSphere], { on: true, sunOn: true, time: 15, sunIntensity: 2, sunSize: 0.25, azimuth: 1.5 }, 60000);

  // light-selection probabilities form a distribution
  const c = mk([...base, lightSphere, quadLight], { on: true, sunOn: true, time: 14, sunIntensity: 3 }, { camera: cam });
  const tot = c.lights.reduce((a, l) => a + l.prob, 0) + c.sun.prob;
  check('light selection probabilities sum to 1 (got ' + tot.toFixed(6) + ')', Math.abs(tot - 1) < 1e-6);
  const p = S.pack(c);
  check('packed light CDF is monotone and ends at 1', p.nLights === 3 && p.lightCdf[0] < p.lightCdf[1] && p.lightCdf[2] > 0.9999 && p.lightIdx[2] === -1);
}

// ---- fast-caustics mode keeps energy sane ------------------------------------------------------------------------
{
  const light = obj(T.sphere, [0, 3, 0], [0.5, 0, 0, 0], S.mat({ kind: S.KIND.emissive, color: [1, 1, 1], emit: 8 }));
  const scene = [obj(T.plane, [0, 0, 0], [0, 1, 0, 0], surf([0.7, 0.7, 0.7])), sphereAt([0, 0.6, 0], 0.6, S.mat({ kind: S.KIND.glass, color: [1, 1, 1], ior: 1.5, density: 0.2 })), light];
  const cam = { target: [0, 0.4, 0], yaw: 0, pitch: 0.9, dist: 6, fov: 30, aperture: 0, focus: 0 };
  const c = mk(scene, {}, { camera: cam, maxDepth: 8 });
  const fast = estimate(c, 20000, { nee: true, fake: true, maxDepth: 8 }, 21, 0.8), exact = estimate(c, 20000, { nee: true, fake: false, maxDepth: 8 }, 22, 0.8);
  check('fast caustics: image mean within 30% of the exact estimator (it is an approximation: glass lets light straight through, no refraction) (' + fast.mean.toFixed(3) + ' vs ' + exact.mean.toFixed(3) + ')', Math.abs(fast.mean - exact.mean) / exact.mean < 0.3);
}

// ---- every preset compiles, packs and renders finite, non-negative pixels ----------------------------------------
{
  for (const key of S.PRESET_ORDER) {
    const sc = S.make(key), c = S.compile(sc), p = S.pack(c);
    const px = C.render(c, 16, 10, 2, { nee: true, maxDepth: sc.maxDepth, fake: true }, 0, 10, 3);
    let bad = 0, sum = 0; for (const v of px) { if (!Number.isFinite(v) || v < 0) bad++; sum += v; }
    check('preset "' + sc.name + '": ' + c.n + ' objects, finite CPU render, mean ' + (sum / px.length).toFixed(3), bad === 0 && sum > 0 && p.P.length === 64 && c.n <= S.MAX_OBJ);
    const L = c.lights.reduce((a, l) => a + l.prob, 0) + (c.sun.on ? c.sun.prob : 0);
    check('preset "' + sc.name + '": has a light source and valid selection distribution', Math.abs(L - 1) < 1e-6);
  }
  // sky finite & non-negative for all times of day and directions
  let ok = true;
  for (let t = 0; t <= 24; t += 0.5) for (let i = 0; i < 40; i++) {
    const v = S.skyRadiance({ on: true, time: t, gain: 1, azimuth: 0.9, env: [0, 0, 0], sunOn: true }, M.norm([Math.sin(i) * 2, Math.cos(i * 1.7) * 2, Math.cos(i)]));
    if (!v.every((x) => Number.isFinite(x) && x >= 0)) ok = false;
  }
  check('procedural sky is finite and non-negative for every time of day', ok);
}

console.log(`furnace.test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
