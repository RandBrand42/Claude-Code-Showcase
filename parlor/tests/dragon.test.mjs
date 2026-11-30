// Tests for the node-testable parts of the fire dragon (dragon.js) and the celebration layer (fx.js): palettes, paths, verlet chains,
// spine resampling and frames, ribbon geometry, the particle pool, the frame-time governor (adaptive quality) and firework star plans.
//   node parlor/tests/dragon.test.mjs
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..');
let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log(' FAIL ' + msg); } };
const finite = (a) => { for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false; return true; };

// load the classic scripts into a DOM-less sandbox: they must not touch the DOM at load time
const sandbox = { window: { Parlor: {} }, console, Math, Float32Array, Uint8Array, Int8Array, Int16Array, Float64Array };
sandbox.window.window = sandbox.window; vm.createContext(sandbox);
for (const f of ['js/fx.js', 'js/dragon.js']) vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), sandbox, { filename: f });
const D = sandbox.window.Parlor.dragon, X = sandbox.window.Parlor.fx;
ok(D && typeof D.create === 'function' && typeof D.overlay === 'function', 'dragon: create and overlay are exported (public API kept)');
ok(X && ['burst', 'confetti', 'fireworks', 'sparkle', 'clear'].every((k) => typeof X[k] === 'function'), 'fx: burst, confetti, fireworks, sparkle, clear are kept');
ok(['shell', 'coins', 'sparkles', 'flash', 'ring'].every((k) => typeof X[k] === 'function'), 'fx: the new effects exist (shell, coins, sparkles, flash, ring)');
const Z = D._pure;

/* ---------- palettes ---------- */
ok(Z.PAL_KEYS.length >= 4 && ['crimson', 'jade', 'obsidian', 'ivory'].every((k) => Z.PAL_KEYS.includes(k)), 'palettes: crimson, jade, obsidian and ivory are defined');
const isRgb = (c) => Array.isArray(c) && c.length === 3 && c.every((v) => Number.isFinite(v) && v >= 0 && v <= 255);
for (const k of Z.PAL_KEYS) {
  const p = Z.PALETTES[k];
  for (const f of Z.PAL_REQUIRED) ok(p[f] !== undefined, 'palette ' + k + ' has ' + f);
  for (const f of ['scale', 'hi', 'lo', 'belly', 'plate', 'ember', 'spine', 'spineHi', 'membrane', 'vein', 'eye', 'eyeGlow', 'light']) ok(isRgb(p[f]), k + '.' + f + ' is an rgb triple in 0..255');
  for (const f of Z.FIRE_REQUIRED) ok(isRgb(p.fire[f]), k + '.fire.' + f + ' is rgb');
  ok(p.horn.length === 3 && p.horn.every(isRgb) && p.mane.length === 3 && p.mane.every(isRgb), k + ': horn and mane gradients have three rgb stops');
  ok(typeof p.crack === 'number' && p.crack >= 0 && p.crack <= 1, k + ': crack in 0..1');
  const lum = (c) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
  ok(lum(p.fire.core) > lum(p.fire.hot) && lum(p.fire.hot) > lum(p.fire.deep), k + ': the fire ramp cools (core brighter than hot brighter than deep)');
  const r = Z.ramp(p, 0), r1 = Z.ramp(p, 1); ok(isRgb(r) && isRgb(r1) && lum(r) > lum(r1), k + ': ramp runs from white-hot to dark smoke');
}
ok(Z.resolvePalette({}) === 'crimson' && Z.resolvePalette({ hue: 285 }) === 'amethyst' && Z.resolvePalette({ hue: 270 }) === 'amethyst' && Z.resolvePalette({ hue: 150 }) === 'jade' && Z.resolvePalette({ palette: 'obsidian' }) === 'obsidian' && Z.resolvePalette({ palette: 'nope' }) === 'crimson', 'palettes: legacy hue (purple, green) and named palettes resolve');

/* ---------- noise ---------- */
{ const o = { x: 0, y: 0 }; let bad = 0, mx = 0, sx = 0; for (let i = 0; i < 4000; i++) { Z.curl(i * 0.137 - 50, i * 0.071 + 9, o); if (!Number.isFinite(o.x) || !Number.isFinite(o.y)) bad++; mx = Math.max(mx, Math.hypot(o.x, o.y)); sx += o.x; }
  ok(bad === 0 && mx < 6 && mx > 0.05, 'curl noise: finite and bounded (max ' + mx.toFixed(2) + ')'); const v = Z.vnoise(3.3, 7.7); ok(v >= 0 && v <= 1, 'value noise in 0..1'); }

/* ---------- paths ---------- */
{ const dm = { W: 1440, H: 900 }, paths = Z.makePaths(dm), o = { x: 0, y: 0 };
  for (const k of ['swoop', 'loop', 'rise', 'circle', 'coil', 'dive']) {
    ok(typeof paths[k] === 'function', 'path ' + k + ' exists'); let bad = 0, inside = 0, maxStep = 0, px = null, py = null;
    for (let i = 0; i <= 400; i++) { paths[k](i / 400, o); if (!Number.isFinite(o.x) || !Number.isFinite(o.y)) bad++; if (o.x > 0 && o.x < dm.W && o.y > 0 && o.y < dm.H) inside++; if (px !== null) maxStep = Math.max(maxStep, Math.hypot(o.x - px, o.y - py)); px = o.x; py = o.y; }
    ok(bad === 0, 'path ' + k + ': no NaN'); ok(inside > 40, 'path ' + k + ': spends time on screen (' + inside + '/401 samples)'); ok(maxStep < 260, 'path ' + k + ': continuous (largest step ' + maxStep.toFixed(0) + 'px)');
    paths[k](0, o); const ex = o.x, ey = o.y; ok(ex < 0 || ex > dm.W || ey < 0 || ey > dm.H || k === 'dive', 'path ' + k + ': starts off screen so the body glides in (' + ex.toFixed(0) + ',' + ey.toFixed(0) + ')');
  }
  dm.W = 390; dm.H = 700; for (const k of Object.keys(paths)) { for (let i = 0; i <= 50; i++) { paths[k](i / 50, o); if (!Number.isFinite(o.x + o.y)) { ok(false, 'path ' + k + ' on a phone-sized stage'); break; } } } }

/* ---------- verlet chains (whiskers, beard, mane) ---------- */
{ let worst = 0, bad = 0, minLenErr = 0; const rng = (() => { let s = 12345; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; })();
  for (const cfg of [{ damp: 0.94, gx: 0, gy: 0.1, stiff: 0.05, rx: -1, ry: 0 }, { damp: 0.9, gy: -0.3, jx: 0.8, jy: 0.9, ph: 2, stiff: 0 }, { damp: 1, gx: 3, gy: -3, stiff: 0.2, rx: 0, ry: -1 }]) {
    const c = Z.createChain(13, 8); let ax = 100, ay = 100; Z.resetChain(c, ax, ay, -1, 0);
    for (let s = 0; s < 6000; s++) {
      if (s % 97 === 0) { ax = rng() * 1400; ay = rng() * 900; }                  // violent teleports of the anchor
      else { ax += (rng() - 0.5) * 30; ay += (rng() - 0.5) * 30; }
      const dt = s % 53 === 0 ? 7 : 0.2 + rng() * 2.4; cfg.ph = (cfg.ph || 0) + 0.05; Z.stepChain(c, ax, ay, dt, cfg);
      if (!finite(c.x) || !finite(c.y)) bad++;
      for (let i = 1; i < c.n; i++) { const d = Math.hypot(c.x[i] - c.x[i - 1], c.y[i] - c.y[i - 1]); minLenErr = Math.max(minLenErr, Math.abs(d - c.len)); }
      worst = Math.max(worst, Math.hypot(c.x[c.n - 1] - ax, c.y[c.n - 1] - ay));
    }
  }
  ok(bad === 0, 'verlet: no NaN/Infinity over 18000 steps with teleporting anchors and dt spikes'); ok(worst <= 13 * 8 + 1, 'verlet: the strand never stretches beyond its length (' + worst.toFixed(1) + ' <= 104)'); ok(minLenErr < 0.6, 'verlet: segment lengths stay rigid (max error ' + minLenErr.toFixed(3) + ')');
  const c = Z.createChain(5, 4); Z.resetChain(c, 0, 0, 1, 0); Z.stepChain(c, 0, 0, 1, { rx: 0, ry: 0 }); ok(finite(c.x) && finite(c.y), 'verlet: a degenerate (zero-rest) chain is fine');
  const c2 = Z.createChain(4, 5); for (let i = 0; i < 4; i++) { c2.x[i] = c2.px[i] = 7; c2.y[i] = c2.py[i] = 7; } Z.stepChain(c2, 7, 7, 1, {}); ok(finite(c2.x) && finite(c2.y), 'verlet: coincident points do not produce NaN'); }

/* ---------- spine ---------- */
{ const n = Z.N, hist = 2000, hx = new Float32Array(hist), hy = new Float32Array(hist); let hn = 0; const S = Z.createSpine(n); S.zph = 1;
  let worstSeg = 0, bad = 0, a = 0;
  for (let f = 0; f < 1200; f++) { a += 0.03; hx[hn] = 400 + Math.cos(a) * 300 + f * 0.3; hy[hn] = 400 + Math.sin(a * 1.3) * 200; hn++; if (hn < 3) continue; Z.resampleSpine(hx, hy, hn, 20, n, S.x, S.y, a); Z.spineFrames(S, 2, f * 16);
    if (!finite(S.x) || !finite(S.y) || !finite(S.tx) || !finite(S.r) || !finite(S.sd)) bad++;
    for (let i = 1; i < n; i++) worstSeg = Math.max(worstSeg, Math.hypot(S.x[i] - S.x[i - 1], S.y[i] - S.y[i - 1])); }
  ok(bad === 0, 'spine: finite positions, tangents, radii and sides over a long curving flight'); ok(worstSeg < 20 * 1.9 + 14, 'spine: joint spacing stays near the unit (' + worstSeg.toFixed(1) + ')');
  ok(S.r[0] < S.r[10] && S.r[10] > S.r[n - 1] && S.r[n - 1] > 0, 'spine: thin neck, thick body, tapered tail');
  const Z2 = Z.createSpine(10), X2 = new Float32Array([5]), Y2 = new Float32Array([5]); Z.resampleSpine(X2, Y2, 1, 10, 10, Z2.x, Z2.y, 0); ok(finite(Z2.x) && Z2.x[9] < Z2.x[0], 'spine: with no history it extends straight behind the head'); }

/* ---------- ribbons ---------- */
{ const M = 36, xs = new Float32Array(M), ys = new Float32Array(M), ag = new Float32Array(M), geo = Z.createRibbonGeo(M);
  for (let i = 0; i < M; i++) { xs[i] = i * 9; ys[i] = Math.sin(i * 0.4) * 20; ag[i] = (M - i) * 1.6; }
  let m = Z.buildRibbon(xs, ys, ag, M, 60, 20, geo); ok(m === M && finite(geo.lx) && finite(geo.ly) && finite(geo.rx) && finite(geo.ry) && finite(geo.t), 'ribbon: a normal ribbon has finite edges');
  const widths = []; for (let i = 0; i < M; i++) widths.push(Math.hypot(geo.lx[i] - geo.rx[i], geo.ly[i] - geo.ry[i])); ok(widths.every((w) => w >= 0 && w < 80), 'ribbon: widths are non-negative and bounded'); ok(Math.max(...widths) > Math.min(...widths) * 1.5, 'ribbon: the width varies along its length (root, swell, taper)');
  for (let i = 0; i < M; i++) { xs[i] = 50; ys[i] = 50; } m = Z.buildRibbon(xs, ys, ag, M, 60, 20, geo); ok(m === M && finite(geo.lx) && finite(geo.ry), 'ribbon: all samples at one point (zero length) stays finite');
  for (let i = 0; i < M; i++) ag[i] = 999; Z.buildRibbon(xs, ys, ag, M, 60, 20, geo); ok(finite(geo.lx) && Math.hypot(geo.lx[3] - geo.rx[3], geo.ly[3] - geo.ry[3]) < 1e-6, 'ribbon: aged-out samples collapse to zero width'); m = Z.buildRibbon(xs, ys, ag, 1, 60, 20, geo); ok(m === 1 && finite(geo.lx), 'ribbon: a single sample is fine');
  ok(Z.ribbonWidth(0) > 0 && Z.ribbonWidth(1) === 0 && Z.ribbonWidth(0.35) > Z.ribbonWidth(0), 'ribbon: width profile grows then dies'); }

/* ---------- particle pool ---------- */
{ const p = Z.createPool(100); let added = 0; for (let i = 0; i < 300; i++) if (p.add(0, i, i, 1, 1, 10 + i % 5, 5, 1, 0, 0) >= 0) added++; ok(added === 100 && p.n === 100, 'pool: hard cap respected (added ' + added + ')');
  p.clear(); for (let i = 0; i < 100; i++) p.add(0, i, 0, 0, 0, 5, 1, 1, 0, 0, 40); ok(p.n === 40, 'pool: a per-call budget cap is respected (' + p.n + ')');
  const before = p.n; p.x[5] = 555; p.remove(0); ok(p.n === before - 1 && finite(p.x) , 'pool: swap-remove keeps the pool compact'); let seen = false; for (let i = 0; i < p.n; i++) if (p.x[i] === 555) seen = true; ok(seen, 'pool: swap-remove keeps other particles'); }

/* ---------- governor: adaptive quality ---------- */
for (const [name, G] of [['dragon', Z.createGovernor], ['fx', X._pure.createGovernor]]) {
  let g = G(); ok(g.q === 1, name + ' governor: starts at full quality');
  for (let i = 0; i < 400; i++) g.sample(16.7); ok(g.q === 1, name + ' governor: a steady 60 fps keeps full quality');
  for (let i = 0; i < 400; i++) g.sample(40); ok(g.q <= 0.9, name + ' governor: a steady 25 fps starts shedding load (q=' + g.q.toFixed(2) + ')');
  g = G(); for (let i = 0; i < 400; i++) g.sample(70); ok(g.q <= 0.27 && g.q >= 0.25, name + ' governor: a slow machine bottoms out at the floor (q=' + g.q.toFixed(2) + ')');
  for (let i = 0; i < 1500; i++) g.sample(12); ok(g.q === 1, name + ' governor: recovers to full quality when frames get fast again'); const g3 = G(); const q0 = g3.q; g3.sample(5000); g3.sample(NaN); g3.sample(-3); ok(g3.q === q0, name + ' governor: ignores hidden-tab hitches and bad samples');
  g = G(); let prev = 1, mono = true; for (let i = 0; i < 300; i++) { g.sample(45); if (g.q > prev + 1e-9) mono = false; prev = g.q; } ok(mono, name + ' governor: quality never rises while frames are slow');
  g = G(); g.lock(0.5); for (let i = 0; i < 100; i++) g.sample(100); ok(g.q === 0.5, name + ' governor: a locked quality (used for deterministic screenshots) does not move');
}
{ const g = Z.createGovernor(); const hi = g.budget(2600), f1 = g.features(); for (let i = 0; i < 200; i++) g.sample(60); const lo = g.budget(2600), f2 = g.features();
  ok(hi === 2600 && lo < 1000 && lo >= 8, 'governor: the particle budget scales with quality (' + hi + ' -> ' + lo + ')'); ok(f1.bloom && f1.shimmer && f1.detail && !f2.shimmer, 'governor: optional passes (shimmer, bloom) switch off as quality falls'); }

/* ---------- fx: firework star plans ---------- */
{ let rs = 777; const rng = () => (rs = (rs * 1664525 + 1013904223) >>> 0) / 4294967296; ok(X._pure.SETS.length >= 5 && X.STYLES.length >= 6, 'fx: at least six firework styles and five colour sets');
  for (const st of X.STYLES) { let c = 0, bad = 0, mx = 0, dies = 0; X._pure.planStars(st, rng, (a, v, ls, tr, die, ci, tilt) => { c++; mx = Math.max(mx, v); if (![a, v, ls, tr, die, ci, tilt].every(Number.isFinite)) bad++; if (die) dies++; });
    ok(c >= 40 && bad === 0 && mx > 2 && mx < 12, 'fx style ' + st + ': ' + c + ' finite stars, max speed ' + mx.toFixed(1)); if (st === 'crackle' || st === 'double') ok(dies > 5, 'fx style ' + st + ' has multi-stage stars (' + dies + ')'); if (st === 'willow') { let tr = 0; X._pure.planStars(st, rng, (a, v, ls, t) => { tr += t; }); ok(tr / 46 > 0.5, 'fx willow: heavy glitter tails'); } } }

console.log(fail ? fail + ' FAILED, ' + pass + ' passed' : 'dragon.test.mjs: all ' + pass + ' checks passed');
process.exit(fail ? 1 : 0);
