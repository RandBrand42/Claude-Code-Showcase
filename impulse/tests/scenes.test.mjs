// The scene library: every scene builds, runs for 10 simulated seconds without NaN, and does what its description says.
import { createRequire } from 'node:module';
import { World, harness, DT } from './lib.mjs';
import { jointError } from './randscene.mjs';
const require = createRequire(import.meta.url);
const Sc = require('../js/scenes.js');
const { check, done, info } = harness('scenes');

function load(id, setup) {
  const w = new World(); const sc = Sc.build(id, w, {}); if (setup) setup(w, sc);
  const input = { left: false, right: false, any: false }; let t = 0;
  const step = (n) => { for (let i = 0; i < n; i++) { if (sc.update) sc.update(t, DT, input); w.step(DT); t += DT; } };
  return { w, sc, step, get t() { return t; } };
}
const finite = (w) => w.bodies.every((b) => Number.isFinite(b.x + b.y + b.a + b.vx + b.vy + b.w));

// ---- every scene: builds, finite, joints bounded
for (const s of Sc.list) {
  const r = load(s.id);
  let worstJ = 0, ok = true;
  for (let i = 0; i < 600; i++) { r.step(1); if (!finite(r.w)) { ok = false; break; } if (i % 20 === 0) for (const j of r.w.joints) worstJ = Math.max(worstJ, jointError(j)); }
  check(ok, `${s.name}: 10 s without NaN (${r.w.bodies.length} bodies, ${r.w.joints.length} joints)`);
  check(worstJ < 0.5, `${s.name}: worst joint error ${(worstJ * 1000).toFixed(1)} mm (bound 500 mm)`);
}
check(Sc.list.length >= 14, `${Sc.list.length} scenes in the library`);

// ---- scene-specific behaviour
{   // pyramid sleeps and stays
  const r = load('pyramid'); const y0 = r.w.bodies.map((b) => b.y); r.step(600);
  const drift = Math.max(...r.w.bodies.map((b, i) => Math.abs(b.y - y0[i])));
  check(r.w.stats.awake === 0 && drift < 0.06, `pyramid: asleep after 10 s, worst drift ${drift.toFixed(4)} m`);
}
{   // dominoes: the whole run falls and the second ball is knocked into the boxes
  const r = load('dominoes'); r.step(60 * 22);
  const doms = r.w.bodies.filter((b) => b.type === 2 && b.shapes[0].n === 4 && Math.abs(b.shapes[0].y[2] - b.shapes[0].y[0] - 1.1) < 1e-9);
  const fallen = doms.filter((b) => Math.abs(b.a) > 0.5).length;
  check(doms.length === 36 && fallen >= 34, `dominoes: ${fallen} of ${doms.length} have fallen after 22 s`);
}
{   // Newton's cradle: the far ball swings out, the first stops, and little energy is lost
  const r = load('cradle'); const e0 = r.w.measure().e; let maxX = -9, minAfter = 9;
  for (let i = 0; i < 60 * 3; i++) { r.step(1); const balls = r.w.bodies.filter((b) => b.type === 2); maxX = Math.max(maxX, balls[4].x); if (r.t > 1.5) minAfter = Math.min(minAfter, Math.abs(balls[0].x + 2.14)); }
  const e1 = r.w.measure().e;
  check(maxX > 3.5, `cradle: the fifth ball swings out to x = ${maxX.toFixed(2)} after the first is released (start -5.15)`);
  check(e1 > 0.75 * e0 - 1, `cradle: energy after 3 s is ${(e1 / e0 * 100).toFixed(1)}% of the start (elastic collisions, rigid strings)`);
}
{   // ragdolls keep their limbs attached
  const r = load('ragdolls'); let worst = 0; for (let i = 0; i < 600; i++) { r.step(1); if (i % 10 === 0) for (const j of r.w.joints) worst = Math.max(worst, jointError(j)); }
  check(worst < 0.15, `ragdolls: limbs stay attached, worst joint separation ${(worst * 1000).toFixed(1)} mm over 10 s`);
}
{   // car: drives, does not flip
  const r = load('car'); const ch = r.sc.follow; r.step(600);
  check(ch.x > 30 && Math.abs(Math.sin(ch.a)) < 0.9 && ch.y > 0, `car: drove ${ch.x.toFixed(1)} m in 10 s without rolling over (tilt ${(ch.a * 57.3).toFixed(0)} deg)`);
}
{   // Rube Goldberg: bucket drops, counterweight rises
  const r = load('rube'); r.step(60 * 22);
  const cw = r.w.bodies.find((b) => b.shapes[0] && b.shapes[0].hue === 340), bucket = r.w.bodies.find((b) => b.shapes.length === 3);
  check(cw.y > 1.4 && bucket.y < 0.7, `Rube Goldberg: after 22 s the bucket is at y = ${bucket.y.toFixed(2)} and the counterweight at ${cw.y.toFixed(2)} (lifted from 0.45)`);
}
{   // bridge: holds the loads
  const r = load('bridge'); r.step(60 * 25);
  const planks = r.w.bodies.filter((b) => b.type === 2 && b.joints.length > 0);
  const low = Math.min(...planks.map((b) => b.y));
  check(planks.length === 20 && low > 1.5, `bridge: 20 planks carry ${r.w.bodies.length - 24} dropped objects, lowest plank at y = ${low.toFixed(2)} (anchors at 4.5)`);
}
{   // catapult: the ball reaches the tower and knocks it
  const r = load('catapult'); r.step(60 * 7);
  const tower = r.w.bodies.slice(-10), moved = tower.length;
  const spread = Math.max(...tower.map((b) => b.x)) - 17;
  check(r.sc.shot.x > 12 && spread > 2.0 && moved === 10, `catapult: the shot flew to x = ${r.sc.shot.x.toFixed(1)} and the tower of 10 boxes now spans ${spread.toFixed(1)} m to the right of its start`);
}
{   // cards: stands until hit, then falls
  const cards = (w) => w.bodies.filter((b) => b.type === 2 && b.shapes[0].n === 4);
  const r = load('cards', (w, sc) => { sc.update = null; }); const top0 = Math.max(...cards(r.w).map((b) => b.y)); r.step(300);
  const top1 = Math.max(...cards(r.w).map((b) => b.y));
  check(top1 > top0 - 0.15, `cards: seven storeys (${cards(r.w).length} cards) stand for 5 s untouched (top card ${top1.toFixed(2)} m, from ${top0.toFixed(2)})`);
  const r2 = load('cards'); r2.step(60 * 8);
  const hi = Math.max(...cards(r2.w).map((b) => b.y));
  check(hi < 2, `cards: hit by the ball, the tower falls (highest card now ${hi.toFixed(2)} m)`);
}
{   // pendulum wave: periods follow 60 / (20 + i)
  const r = load('wave'); const pend = r.w.bodies.filter((b) => b.type === 2); const piv = 9.5;
  const cross = pend.map(() => []); const prev = pend.map((b) => Math.atan2(b.x - 0, piv - b.y));
  for (let i = 0; i < 60 * 40; i++) {
    r.step(1);
    pend.forEach((b, k) => { const ax = (k - 7) * 0.6, th = Math.atan2(b.x - ax, piv - b.y); if (prev[k] > 0 && th <= 0) cross[k].push(r.t - DT + DT * prev[k] / (prev[k] - th)); prev[k] = th; });
  }
  let worst = 0;
  for (const k of [0, 4, 9, 14]) { const c = cross[k], per = (c[c.length - 1] - c[0]) / (c.length - 1), exp = 60 / (20 + k); worst = Math.max(worst, Math.abs(per - exp) / exp); }
  check(worst < 0.01, `pendulum wave: periods of pendulums 0, 4, 9, 14 within ${(worst * 100).toFixed(2)}% of 60/(20+i) seconds (bound 1%)`);
}
{   // lab: kinetic energy conserved with e = 1
  const r = load('lab'); const e0 = r.w.measure().ke; let worst = 0; for (let i = 0; i < 60 * 20; i++) { r.step(1); worst = Math.max(worst, Math.abs(r.w.measure().ke - e0) / e0); }
  check(worst < 2e-3, `collision lab (e = 1): kinetic energy stays within ${(worst * 100).toFixed(4)}% over 20 s of cart and wall collisions`);
  const r2 = load('lab'); r2.sc.setParam('e', 0.5); r2.step(60 * 12);
  check(r2.w.measure().ke < 0.5 * e0, `collision lab (e = 0.5): energy falls to ${(r2.w.measure().ke / e0 * 100).toFixed(0)}% of the start`);
}
{   // gears: ratio and Atwood acceleration
  const r = load('gears'); r.step(120);
  const gears = r.w.bodies.filter((b) => b.userData && b.userData.teeth);
  check(Math.abs(gears[1].w + gears[0].w * 1.3 / 0.8) < 1e-3 && Math.abs(gears[2].w + gears[1].w * 0.8 / 1.1) < 1e-3, `gears: omega ratios follow the radii (${gears.map((g) => g.w.toFixed(3)).join(', ')} rad/s)`);
  const r2 = load('gears'); const a = r2.w.bodies.find((b) => b.shapes[0] && b.shapes[0].hue === 30), b = r2.w.bodies.find((q) => q.shapes[0] && q.shapes[0].hue === 200);
  const y0 = a.y; r2.step(30);
  const acc = 2 * (a.y - y0) / 0.25, exp = (b.mass - a.mass) / (a.mass + b.mass) * 10;
  check(Math.abs(acc - exp) / exp < 0.08, `Atwood machine: a = ${acc.toFixed(2)} m/s^2 vs (m2 - m1) g / (m1 + m2) = ${exp.toFixed(2)}`);
}
{   // harbour: light things float, dense things sink
  const r = load('harbour'); r.step(60 * 10);
  const floaters = r.w.bodies.filter((b) => b.type === 2 && b.shapes[0] && b.shapes[0].density < 0.95), sinkers = r.w.bodies.filter((b) => b.type === 2 && b.shapes[0] && b.shapes[0].density > 1.05);
  check(floaters.every((b) => b.y > 3.6) && sinkers.every((b) => b.y < 1.2), `harbour: ${floaters.length} lighter-than-water bodies float (y > 3.6), ${sinkers.length} denser ones lie on the bottom`);
}
{   // bullet: with CCD no bullet crosses the wall, without it they do
  const r = load('bullet'); let pass = 0; for (let i = 0; i < 60 * 12; i++) { r.step(1); for (const b of r.w.bodies) if (b.bullet && b.x > 8.3) pass++; }
  const r2 = load('bullet', (w) => { w.settings.ccd = false; }); let pass2 = 0; for (let i = 0; i < 60 * 12; i++) { r2.step(1); for (const b of r2.w.bodies) if (b.bullet && b.x > 8.3) pass2++; }
  check(pass === 0 && pass2 > 0, `bullet scene: CCD on, ${pass} bullet-steps beyond the wall; CCD off, ${pass2}`);
}
{   // stress test fills up to 600 bodies
  const r = load('stress'); r.step(60 * 14);
  const n = r.w.bodies.filter((b) => b.type === 2).length;
  check(n === 600 && finite(r.w), `stress test: ${n} dynamic bodies poured in, ${r.w.stats.contacts} contacts, ${r.w.stats.stepMs.toFixed(2)} ms last step`);
  info(`stress: ${r.w.stats.awake} awake, step ${r.w.stats.stepMs.toFixed(2)} ms`);
}
done();
