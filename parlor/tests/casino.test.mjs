// Tests for the casino-lobby background: the pure half of parlor/js/casino.js (seeded layout, depth-of-field functions, machine timeline).
//   node parlor/tests/casino.test.mjs
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const C = require(path.join(here, '..', 'js', 'casino.js'));
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log(' FAIL ' + m); } };
const fin = (v) => typeof v === 'number' && Number.isFinite(v);

/* ---------- determinism ---------- */
const A = C.layout(12345, { tanHalf: 0.55 }), B = C.layout(12345, { tanHalf: 0.55 }), D = C.layout(54321, { tanHalf: 0.55 });
ok(JSON.stringify(A) === JSON.stringify(B), 'the same seed and view width give an identical layout');
ok(JSON.stringify(A) !== JSON.stringify(D), 'a different seed gives a different layout');
const A2 = C.layout(12345, { tanHalf: 0.8 }), r3a = A.layers.find((l) => l.id === 'row3'), r3b = A2.layers.find((l) => l.id === 'row3');
ok(r3a.machines.every((m) => r3b.machines.some((n) => n.x === m.x && n.build === m.build && n.seed === m.seed)), 'widening the view only adds machines at the edges: the ones already in view do not change');
ok(JSON.stringify(C.machineState(A.layers[3].machines[0] || A.layers[2].machines[0], 7.7)) === JSON.stringify(C.machineState(A.layers[3].machines[0] || A.layers[2].machines[0], 7.7)), 'machineState is a pure function of time');

/* ---------- builds ---------- */
const kinds = Object.entries(A.byBuild).filter(([, n]) => n > 0).map(([k]) => k);
ok(kinds.length >= 5, 'at least 5 distinct machine builds appear (' + kinds.join(', ') + ')');
ok(C.BUILD_IDS.length === 6 && C.BUILD_IDS.every((b) => A.byBuild[b] > 0), 'all six builds appear in the scene: ' + JSON.stringify(A.byBuild));
ok(A.machineCount === Object.values(A.byBuild).reduce((a, b) => a + b, 0), 'per-build counts add up to the machine count');
const nearKinds = new Set([...A.layers.find((l) => l.id === 'row1').machines, ...A.layers.find((l) => l.id === 'row2').machines, ...A.layers.find((l) => l.id === 'row3').machines].map((m) => m.build));
ok(nearKinds.size >= 5, 'the three rows nearest the player already show at least 5 builds (' + nearKinds.size + ')');
for (const seed of [1, 7, 99, 2026, 20260]) { const k = Object.values(C.layout(seed, { tanHalf: 0.52 }).byBuild).filter((n) => n > 0).length; ok(k >= 5, 'seed ' + seed + ': at least 5 builds (' + k + ')'); }

/* ---------- sizes and bounds ---------- */
for (const tan of [0.35, 0.52, 0.8, 1.2]) {
  const L = C.layout(20260, { tanHalf: tan });
  ok(L.layers.length === C.ROW_Z.length + 2 && L.layers[0].id === 'wall' && L.layers[L.layers.length - 1].id === 'fore', 'tanHalf ' + tan + ': wall, ' + C.ROW_Z.length + ' rows and a foreground layer');
  ok(L.layers.every((l, i) => i === 0 || l.z <= L.layers[i - 1].z), 'tanHalf ' + tan + ': layers are ordered far to near');
  let bad = 0, outside = 0;
  for (const l of L.layers) {
    ok(fin(l.z) && l.z > 0, l.id + ': finite positive depth');
    const lim = l.z * L.tanHalf + 2.6 + 3.3;
    for (const m of l.machines) { if (!(fin(m.x) && fin(m.w) && fin(m.h) && fin(m.period) && fin(m.offset) && fin(m.idle) && fin(m.spinBase) && fin(m.stagger) && m.w > 0 && m.h > 0 && m.period > 0 && m.stagger > 0)) bad++; if (Math.abs(m.x) - m.w / 2 > lim) outside++; if (m.idle + m.spinBase + 4 * m.stagger + 0.7 + m.winDur >= m.period) bad++; }
    for (const p of l.pillars) if (!fin(p.x) || Math.abs(p.x) > lim + 1) outside++;
    for (const c of l.chandeliers) if (!(fin(c.x) && c.r > 0 && c.y < C.CEIL)) bad++;
    for (const w of l.walkers) { if (!(fin(w.x0) && fin(w.v) && w.span > 0)) bad++; for (const t of [0, 5, 123.4, 9999]) if (Math.abs(C.walkerX(w, t)) > w.span + 1e-9) outside++; }
    for (const g of l.lights) if (!(fin(g.x) && fin(g.y) && g.size > 0)) bad++;
    for (let i = 1; i < l.machines.length; i++) if (l.machines[i].x < l.machines[i - 1].x) bad++;
  }
  ok(bad === 0, 'tanHalf ' + tan + ': no NaN, zero or negative sizes, and every machine cycle leaves room to finish (' + bad + ' bad)');
  ok(outside === 0, 'tanHalf ' + tan + ': everything lies within the view bounds plus a margin (' + outside + ' outside)');
  // machines in one row do not overlap each other
  let overlap = 0; for (const l of L.layers) for (let i = 1; i < l.machines.length; i++) { const a = l.machines[i - 1], b = l.machines[i]; if (a.x + a.w / 2 > b.x - b.w / 2 + 1e-9) overlap++; } ok(overlap === 0, 'tanHalf ' + tan + ': machines in a row never overlap (' + overlap + ')');
}

/* ---------- depth of field: continuous, monotone ---------- */
const zf = C.FOCUS_Z;
ok(C.blurRadius(zf) === 0, 'no blur exactly at the focus plane');
let prev = -1, strict = true, finite = true; for (let z = zf; z <= 400; z += 0.37) { const b = C.blurRadius(z); if (!fin(b) || b < 0) finite = false; if (!(b > prev)) strict = false; prev = b; }
ok(finite, 'blur is finite and never negative'); ok(strict, 'blur is strictly increasing with depth behind the focus plane (continuous, not bucketed)');
prev = Infinity; strict = true; for (let z = 0.5; z <= zf; z += 0.05) { const b = C.blurRadius(z); if (!(b < prev + 1e-12) || b < 0) strict = false; prev = b; } ok(strict, 'in front of the focus plane blur falls towards it');
ok(C.blurRadius(3.4) > 0 && C.blurRadius(3.4) < C.blurRadius(11.4), 'a near foreground item is slightly blurred, less than a mid-distance one');
ok(Math.abs(C.blurRadius(10.2) - C.blurRadius(10.0)) < 0.2 && C.blurRadius(10.2) !== C.blurRadius(10.0), 'blur changes smoothly between nearby depths');
const zs = C.ROW_Z.concat([78]), bl = zs.map((z) => C.blurRadius(z)), hz = zs.map((z) => C.hazeAmount(z));
ok(bl.every((b, i) => i === 0 || b > bl[i - 1]), 'row blur increases from row to row'); ok(hz.every((h, i) => i === 0 || h > hz[i - 1]) && hz.every((h) => h >= 0 && h < 1), 'haze increases with depth and stays below 1');
ok(C.hazeAmount(zf) === 0 && C.hazeAmount(1) === 0, 'no haze at or in front of the focus plane');
ok(C.blurRadius(48) > 8 && C.blurRadius(48) < 14, 'the far row is clearly blurred (' + C.blurRadius(48).toFixed(1) + ' px) without being a smear');
const res = bl.map(C.sliceRes), fps = bl.map(C.sliceFps);
ok(res.every((r, i) => r > 0 && r <= 1 && (i === 0 || r <= res[i - 1])), 'blurrier slices render at the same or lower resolution'); ok(fps.every((f, i) => f >= 6 && f <= 30 && (i === 0 || f <= fps[i - 1])) && fps[0] > 2 * fps[fps.length - 1], 'blurrier slices update less often (' + fps.map((f) => f.toFixed(0)).join('/') + ' fps)');

/* ---------- machine timeline ---------- */
const at = (m, k, x) => x - m.offset + (k + 1) * m.period;   // the time at which cycle k of machine m is x seconds in
let winsSeen = 0;
for (const l of A.layers) for (const m of l.machines.slice(0, 40)) {
  const B = C.BUILDS[m.build]; let sawSpin = false;
  for (let t = 0; t < m.period * 6; t += 0.05) {
    const s = C.machineState(m, t); if (!s.pos.every(fin) || s.pos.length !== B.reels) { fail++; console.log(' FAIL bad pos ' + m.build); break; }
    if (s.spinning.some(Boolean)) sawSpin = true;
  }
  ok(sawSpin, m.build + ' #' + m.idx + ': reels actually spin during a cycle');
  for (let k = 0; k < 8; k++) {
    const s = C.machineState(m, at(m, k, m.idle + m.spinBase + (B.reels - 1) * m.stagger + 0.7 + 0.4));   // just after the last reel has stopped
    ok(s.spinning.every((x) => !x), m.build + ': nothing is spinning after the last reel stops');
    if (s.win) { winsSeen++; const mid = s.pos.map((p, i) => C.stripSym(m, i, ((Math.round(p) + 1) % 12 + 12) % 12)); ok(mid.every((x) => x === mid[0]), m.build + ': a win shows the same symbol on every reel (' + mid.join(',') + ')'); ok(s.winOn, m.build + ': the win lights are on'); }
  }
}
ok(winsSeen > 20, 'wins do occur across the scene (' + winsSeen + ' sampled)');
{
  const m = A.layers.find((l) => l.id === 'row1').machines.find((x) => x.build === 'video');
  for (let k = 0; k < 4; k++) { const s = C.machineState(m, at(m, k, 0.01)); ok(s.stopAt.every((v, i) => i === 0 || v > s.stopAt[i - 1]), 'reels stop one after another, left to right (' + s.stopAt.map((v) => v.toFixed(2)).join(' < ') + ')'); }
  ok(C.machineState(m, at(m, 1, m.idle + 0.25)).spinning.every(Boolean), 'every reel is spinning shortly after the spin starts');
  const mid = C.machineState(m, at(m, 1, m.idle + m.spinBase + 1.5 * m.stagger)); ok(mid.spinning[0] === false && mid.spinning[4] === true, 'the first reel has settled while the last is still spinning');
  ok(!C.machineState(m, at(m, 1, 0.01)).spinning.some(Boolean), 'the machine sits idle (attract mode) before it spins');
}
let j = 0; for (const l of A.layers) if (l.jackpot) { j++; let max = 0, min = 1; for (let t = 0; t < l.jackpot.period * 2; t += 0.1) { const v = C.jackpotLevel(l.jackpot, t); max = Math.max(max, v); min = Math.min(min, v); } ok(max > 0.95 && min === 0, l.id + ': the jackpot light bar flares up and goes out again'); ok(l.machines[l.jackpot.machine] && l.machines[l.jackpot.machine].build !== 'carousel', l.id + ': the jackpot machine exists'); }
ok(j >= 4 && A.layers.filter((l) => l.jackpot).every((l) => l.index >= 3), 'jackpot light bars run on the far rows only (' + j + ' rows)');

console.log('\ncasino: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
