// Stacking: a 20-high pyramid and a 10-box column must stand still for 60 simulated seconds and go to sleep.
import { World, S, harness, floorWorld, DT } from './lib.mjs';
const { check, done, info } = harness('stacking');

function pyramid(w, n, hx, hy, mu) {
  const bodies = [];
  for (let row = 0; row < n; row++) for (let i = 0; i < n - row; i++) {
    const b = w.createBody({ x: (i - (n - row - 1) / 2) * 2 * hx, y: hy + row * 2 * hy }); b.attach(S.box(hx, hy), { density: 1, friction: mu }); bodies.push(b);
  }
  return bodies;
}
function column(w, n, hx, hy, mu) {
  const bodies = [];
  for (let i = 0; i < n; i++) { const b = w.createBody({ x: 0, y: hy + i * 2 * hy }); b.attach(S.box(hx, hy), { density: 1, friction: mu }); bodies.push(b); }
  return bodies;
}
function drive(label, w, bodies, seconds, opts) {
  const x0 = bodies.map((b) => [b.x, b.y, b.a]);
  let sleepAt = -1, maxPen = 0, maxV = 0, maxStepMs = 0;
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    const t = performance.now(); w.step(DT); maxStepMs = Math.max(maxStepMs, performance.now() - t);
    if (i % 30 === 0) maxPen = Math.max(maxPen, w.maxPenetration());
    if (sleepAt < 0 && bodies.every((b) => !b.awake)) sleepAt = (i + 1) * DT;
  }
  let drift = 0, rot = 0;
  bodies.forEach((b, k) => { drift = Math.max(drift, Math.hypot(b.x - x0[k][0], b.y - x0[k][1])); rot = Math.max(rot, Math.abs(b.a - x0[k][2])); maxV = Math.max(maxV, Math.hypot(b.vx, b.vy)); });
  const nAwake = bodies.filter((b) => b.awake).length;
  check(drift < opts.drift, `${label}: max drift ${drift.toFixed(4)} m < ${opts.drift}`);
  check(rot < 0.02, `${label}: max rotation ${rot.toFixed(5)} rad < 0.02`);
  check(maxPen < 0.03, `${label}: max penetration ${maxPen.toFixed(4)} m < 0.03`);
  if (opts.sleeps) check(sleepAt > 0 && nAwake === 0, `${label}: all ${bodies.length} bodies asleep (first time at ${sleepAt.toFixed(2)} s)`);
  else check(maxV < 1e-3, `${label}: still awake but velocities below 1e-3 (max ${maxV.toExponential(2)})`);
  info(`${label}: ${bodies.length} bodies, ${seconds} s: drift ${drift.toFixed(4)} m, rotation ${rot.toExponential(1)} rad, max penetration ${maxPen.toFixed(4)} m, asleep at ${sleepAt.toFixed(2)} s, slowest step ${maxStepMs.toFixed(2)} ms`);
}

{ const { w } = floorWorld(); drive('pyramid 20 (sleep on)', w, pyramid(w, 20, 0.3, 0.3, 0.6), 60, { drift: 0.05, sleeps: true }); }
{ const { w } = floorWorld(); drive('column 10 (sleep on)', w, column(w, 10, 0.4, 0.4, 0.6), 60, { drift: 0.05, sleeps: true }); }
{ const { w } = floorWorld({ settings: { sleeping: false } }); drive('pyramid 20 (sleep OFF, 60 s awake)', w, pyramid(w, 20, 0.3, 0.3, 0.6), 60, { drift: 0.05, sleeps: false }); }
{ const { w } = floorWorld({ settings: { sleeping: false } }); drive('column 10 (sleep OFF, 60 s awake)', w, column(w, 10, 0.4, 0.4, 0.6), 60, { drift: 0.05, sleeps: false }); }
// the same pyramid with the alternative position correction and the alternative narrowphase
{ const { w } = floorWorld({ settings: { positionCorrection: 'baumgarte' } }); drive('pyramid 20 (Baumgarte)', w, pyramid(w, 20, 0.3, 0.3, 0.6), 30, { drift: 0.08, sleeps: true }); }
{ const { w } = floorWorld({ settings: { narrowphase: 'gjk' } }); drive('pyramid 20 (GJK/EPA narrowphase)', w, pyramid(w, 20, 0.3, 0.3, 0.6), 30, { drift: 0.08, sleeps: true }); }
// warm starting is what makes stacks cheap: the same 10-high pyramid, warm vs cold start, at 4 / 10 / 80 velocity iterations
{
  const settle = (warm, iters) => {
    const { w } = floorWorld({ settings: { warmStarting: warm, velocityIterations: iters, sleeping: false } });
    const bs = pyramid(w, 10, 0.3, 0.3, 0.6), y0 = bs.map((b) => b.y); for (let i = 0; i < 600; i++) w.step(DT);
    let sag = 0; bs.forEach((b, k) => { sag = Math.max(sag, Math.abs(b.y - y0[k])); }); return sag;
  };
  const r = {};
  for (const warm of [true, false]) for (const it of [4, 10, 80]) r[(warm ? 'warm' : 'cold') + it] = settle(warm, it);
  check(r.warm10 < 0.02 && r.warm4 < 0.05, `pyramid 10 with warm starting stands at 4 and 10 iterations (sag ${r.warm4.toFixed(4)} m, ${r.warm10.toFixed(4)} m)`);
  check(r.cold10 > 0.1 && r.cold4 > 0.1, `the same pyramid cold-started at 4 / 10 iterations sags or collapses (${r.cold4.toFixed(2)} m, ${r.cold10.toFixed(2)} m): warm starting is doing real work`);
  check(r.cold80 < 0.08 && r.cold80 < r.cold10 / 3, `cold start needs about 8x the iterations: 80 iterations sag ${r.cold80.toFixed(4)} m`);
  info('warm vs cold, 10-high pyramid, max sag after 10 s: ' + Object.entries(r).map(([k, v]) => k + ' ' + v.toFixed(4)).join(', '));
}
// rounded boxes and capsule stack through the polygon-radius path
{
  const { w } = floorWorld(); const bodies = [];
  for (let i = 0; i < 8; i++) { const b = w.createBody({ x: 0, y: 0.3 + i * 0.6 }); b.attach(S.box(0.25, 0.25, 0, 0, 0, 0.05), { density: 1, friction: 0.6 }); bodies.push(b); }
  drive('column of 8 rounded boxes (radius 0.05)', w, bodies, 20, { drift: 0.05, sleeps: true });
}
done();
