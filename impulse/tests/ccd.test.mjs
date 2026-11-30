// Continuous collision: bullets at 100, 500 and 2,000 m/s against a 0.1 m wall never pass with CCD on, and do pass with it off.
import { World, S, U, harness, DT } from './lib.mjs';
const { check, done, info } = harness('ccd');
const rng = U.makeRng(777);

function shoot({ speed, shape, ccd, wall, trial, restitution = 0, angular = 0 }) {
  const w = new World({ gravity: { x: 0, y: 0 }, settings: { ccd } });
  const wb = w.createBody({ type: 'static', x: 0, y: 0 });
  if (wall === 'box') wb.attach(S.box(0.05, 8), { restitution });
  else wb.attach(S.edge(0, -8, 0, 8), { restitution });          // zero thickness
  const y0 = rng.range(-3, 3), x0 = -10 - rng.range(0, 3);
  const b = w.createBody({ x: x0, y: y0, vx: speed, vy: rng.range(-2, 2), angle: rng() * 6.28, w: angular, bullet: true });
  if (shape === 'circle') b.attach(S.circle(0.05), { density: 5, restitution });
  else if (shape === 'box') b.attach(S.box(0.1, 0.03), { density: 5, restitution });
  else b.attach(S.capsule(-0.15, 0, 0.15, 0, 0.03), { density: 5, restitution });
  let maxX = -Infinity, passed = false;
  const steps = Math.ceil((14 / speed + 0.4) / DT);
  for (let i = 0; i < steps; i++) {
    w.step(DT);
    // the shape's extreme x (use the AABB of every shape)
    const a = [0, 0, 0, 0]; b.shapes[0].computeAABB(b.xf, a);
    maxX = Math.max(maxX, a[2]);
    if (b.x > 0.06) { passed = true; break; }
  }
  void trial;
  return { passed, maxX };
}

for (const wall of ['box', 'edge']) {
  for (const shape of ['circle', 'box', 'capsule']) {
    for (const speed of [100, 500, 2000]) {
      let onPass = 0, offPass = 0; const N = 20;
      for (let t = 0; t < N; t++) {
        if (shoot({ speed, shape, ccd: true, wall, trial: t }).passed) onPass++;
        if (shoot({ speed, shape, ccd: false, wall, trial: t }).passed) offPass++;
      }
      check(onPass === 0, `${wall} wall, ${shape} at ${speed} m/s, CCD on: tunnelled ${onPass} of ${N}`);
      check(offPass >= 0.8 * N, `${wall} wall, ${shape} at ${speed} m/s, CCD off: tunnelled ${offPass} of ${N} (the test has teeth)`);
      info(`${(wall + ' wall').padEnd(9)} ${shape.padEnd(7)} ${String(speed).padStart(4)} m/s: CCD on ${onPass}/${N} through, CCD off ${offPass}/${N} through`);
    }
  }
}
// spinning bullets and bouncing bullets
{
  let thru = 0, N = 20;
  for (let t = 0; t < N; t++) if (shoot({ speed: 500, shape: 'box', ccd: true, wall: 'box', trial: t, angular: 80 }).passed) thru++;
  check(thru === 0, `spinning (80 rad/s) box bullet at 500 m/s, CCD on: tunnelled ${thru} of ${N}`);
  let back = 0;
  for (let t = 0; t < N; t++) {
    const w = new World({ gravity: { x: 0, y: 0 } });
    w.createBody({ type: 'static' }).attach(S.box(0.05, 8), { restitution: 0.6 });
    const b = w.createBody({ x: -10, y: 0.3 * t - 3, vx: 500, bullet: true }); b.attach(S.circle(0.05), { density: 5, restitution: 0.6 });
    for (let i = 0; i < 60; i++) w.step(DT);
    if (b.vx < -100 && b.x < 0) back++;
  }
  check(back === N, `with restitution 0.6 a 500 m/s bullet rebounds (${back} of ${N} bounced back at more than 100 m/s)`);
}
// a bullet against a thin DYNAMIC plank (only bullets sweep against moving bodies)
{
  let stopped = 0, passedNoBullet = 0, N = 20;
  for (let t = 0; t < N; t++) {
    for (const bullet of [true, false]) {
      const w = new World({ gravity: { x: 0, y: 0 } });
      const plank = w.createBody({ x: 0, y: 0 }); plank.attach(S.box(0.05, 3), { density: 5 });
      const b = w.createBody({ x: -10, y: rng.range(-2, 2), vx: 500, bullet }); b.attach(S.circle(0.05), { density: 1 });
      let crossed = false;
      for (let i = 0; i < 40; i++) { w.step(DT); const lx = plank.xf.c * (b.x - plank.x) + plank.xf.s * (b.y - plank.y); if (lx > 0.02) { crossed = true; break; } }   // crossed = bullet centre beyond the plank's centre line
      if (bullet && !crossed) stopped++;
      if (!bullet && crossed) passedNoBullet++;
    }
  }
  check(stopped === N, `bullet flag: a 500 m/s bullet never crosses a thin dynamic plank (${stopped} of ${N})`);
  check(passedNoBullet >= 0.8 * N, `without the bullet flag it does cross a dynamic plank (${passedNoBullet} of ${N}): only static geometry is swept for ordinary bodies`);
}
// the minimum cost: ordinary slow bodies are not swept
{
  const w = new World({ gravity: { x: 0, y: -10 } });
  w.createBody({ type: 'static', y: -0.5 }).attach(S.box(50, 0.5));
  for (let i = 0; i < 50; i++) { const b = w.createBody({ x: i * 0.7 - 17, y: 0.5 + (i % 5) * 0.4 }); b.attach(S.box(0.3, 0.3)); }
  let hits = 0; for (let i = 0; i < 120; i++) { w.step(DT); hits += w.lastCcd.length; }
  info(`50 falling boxes (max speed ~ 6 m/s): ${hits} CCD clamps in 2 s (they move less than half their size per step)`);
  check(hits === 0, 'slow bodies never trigger the sweep');
}
done();
