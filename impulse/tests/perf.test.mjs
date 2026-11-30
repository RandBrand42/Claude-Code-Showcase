// Timings: milliseconds per step for 500 and 1,000 bodies and for the 20-high pyramid (node, single thread). Assertions are deliberately loose.
import { World, S, U, harness, DT } from './lib.mjs';
const { check, done, info } = harness('perf');
const rng = U.makeRng(2024);

function bin(n, sleeping) {
  const w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping } });
  const W = Math.sqrt(n) * 1.1 + 6;
  const floor = w.createBody({ type: 'static', y: -0.5 }); floor.attach(S.box(W, 0.5));
  for (const sx of [-1, 1]) w.createBody({ type: 'static', x: sx * W }).attach(S.box(0.5, 60));
  const cols = Math.floor(2 * W / 1.0);
  for (let i = 0; i < n; i++) {
    const b = w.createBody({ x: -W + 0.6 + (i % cols) * 1.0 + rng.range(-0.1, 0.1), y: 0.6 + Math.floor(i / cols) * 1.0, angle: rng() * 3 });
    const k = i % 3;
    if (k === 0) b.attach(S.circle(0.35), { density: 1, friction: 0.5 });
    else if (k === 1) b.attach(S.box(0.35, 0.3), { density: 1, friction: 0.5 });
    else b.attach(S.polygon([{ x: -0.35, y: -0.3 }, { x: 0.35, y: -0.3 }, { x: 0, y: 0.4 }]), { density: 1, friction: 0.5 });
  }
  return w;
}
function pyramid(n) {
  const w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
  w.createBody({ type: 'static', y: -0.5 }).attach(S.box(30, 0.5));
  for (let row = 0; row < n; row++) for (let i = 0; i < n - row; i++) { const b = w.createBody({ x: (i - (n - row - 1) / 2) * 0.6, y: 0.3 + row * 0.6 }); b.attach(S.box(0.3, 0.3), { density: 1, friction: 0.6 }); }
  return w;
}
function time(w, steps, label) {
  const ms = [];
  for (let i = 0; i < steps; i++) { const t = performance.now(); w.step(DT); ms.push(performance.now() - t); }
  ms.sort((a, b) => a - b);
  const avg = ms.reduce((s, x) => s + x, 0) / ms.length, p95 = ms[Math.floor(ms.length * 0.95)], max = ms[ms.length - 1];
  info(`${label.padEnd(44)} avg ${avg.toFixed(2).padStart(6)} ms   p95 ${p95.toFixed(2).padStart(6)} ms   max ${max.toFixed(2).padStart(6)} ms   (${w.stats.contacts} contacts, ${w.stats.awake} awake)`);
  return { avg, p95, max };
}
const out = {};
for (const n of [500, 1000]) {
  const w = bin(n, false);
  out['fall' + n] = time(w, 150, `${n} bodies filling a bin, first 2.5 s (collisions)`);
  for (let i = 0; i < 300; i++) w.step(DT);
  out['settled' + n] = time(w, 150, `${n} bodies piled up, 5 to 7.5 s (awake, sleep off)`);
}
{
  const w = pyramid(20);
  out.pyrAwake = time(w, 300, 'pyramid 20 (210 boxes), settling, sleep off');
  out.pyr = time(w, 300, 'pyramid 20 (210 boxes), settled, sleep off');
  const w2 = pyramid(20); w2.settings.sleeping = true; for (let i = 0; i < 300; i++) w2.step(DT);
  out.pyrSleep = time(w2, 120, 'pyramid 20, asleep');
}
// 60 fps budget is 16.7 ms for everything; ask for generous headroom on the physics alone (the bounds are loose on purpose: the CI machine may be busy)
check(out.fall500.avg < 25 && out.settled500.avg < 25, `500 bodies: ${out.fall500.avg.toFixed(2)} ms colliding, ${out.settled500.avg.toFixed(2)} ms piled (bound 25 ms)`);
check(out.fall1000.avg < 50 && out.settled1000.avg < 50, `1,000 bodies: ${out.fall1000.avg.toFixed(2)} ms colliding, ${out.settled1000.avg.toFixed(2)} ms piled (bound 50 ms)`);
check(out.pyr.avg < 10 && out.pyrSleep.avg < 1, `pyramid 20: ${out.pyr.avg.toFixed(2)} ms settled and awake, ${out.pyrSleep.avg.toFixed(3)} ms asleep (bounds 10 ms, 1 ms)`);
done();
