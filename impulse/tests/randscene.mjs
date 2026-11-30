// Random scene generator and joint-error helper shared by the fuzz and determinism tests (not itself a test).
import { World, S, U } from './lib.mjs';

/**
 * Random world from a seed. opt.spaced: place bodies on a grid so nothing overlaps at t = 0; opt.passive: no motors, no soft springs,
 * restitution <= 1 (so total mechanical energy can only fall); opt.extreme: mass ratios up to 1000:1, speeds up to 60 m/s.
 */
export function randomScene(seed, opt) {
  opt = opt || {};
  const rng = U.makeRng(seed);
  const w = new World({
    gravity: { x: 0, y: -10 },
    settings: {
      velocityIterations: rng.int(4, 12), positionIterations: rng.int(2, 6), positionCorrection: rng() < 0.8 ? 'split' : 'baumgarte',
      narrowphase: rng() < 0.85 ? 'sat' : 'gjk', warmStarting: rng() < 0.9, sleeping: rng() < 0.6, blockSolver: rng() < 0.9,
    },
  });
  const info = { joints: [], springs: false, motors: false, bodies: [] };
  const floor = w.createBody({ type: 'static', y: -0.5 }); floor.attach(S.box(30, 0.5), { friction: rng.range(0, 1), restitution: rng() < 0.3 ? rng.range(0, 1) : 0 });
  if (rng() < 0.7) for (const sx of [-1, 1]) w.createBody({ type: 'static', x: sx * 14 }).attach(S.box(0.5, 30), { friction: 0.3 });
  if (rng() < 0.4) { const ramp = w.createBody({ type: 'static', x: rng.range(-6, 6), y: rng.range(1, 4), angle: rng.range(-0.6, 0.6) }); ramp.attach(S.box(rng.range(2, 5), 0.2), { friction: rng.range(0.1, 1) }); }
  if (rng() < 0.3) { const pts = []; for (let i = 0; i <= 12; i++) pts.push({ x: -12 + i * 2, y: rng.range(0, 1.5) }); const t = w.createBody({ type: 'static' }); for (const e of S.chain(pts)) t.attach(e, { friction: 0.7 }); }
  const n = rng.int(4, 20), cells = [];
  for (let cx = -5; cx <= 5; cx++) for (let cy = 0; cy < 6; cy++) cells.push([cx * 2.6, 1.5 + cy * 2.6]);
  for (let i = cells.length - 1; i > 0; i--) { const j = rng.int(0, i); const t = cells[i]; cells[i] = cells[j]; cells[j] = t; }
  const vmax = opt.extreme ? 30 : 8, bodies = [];
  const density = () => opt.extreme ? (rng() < 0.15 ? 1000 : rng() < 0.15 ? 1 : Math.pow(10, rng.range(-1.2, 1.5))) : Math.pow(10, rng.range(-0.7, 0.7));
  for (let i = 0; i < n; i++) {
    const pos = opt.spaced ? cells[i] : [rng.range(-10, 10), rng.range(0.6, 14)];
    const b = w.createBody({ x: pos[0], y: pos[1], angle: rng() * 6.28, vx: rng.range(-vmax, vmax), vy: rng.range(-vmax, vmax), w: rng.range(-4, 4), bullet: rng() < 0.1, linearDamping: rng() < 0.1 ? 0.2 : 0 });
    const k = rng(), d = density(), fr = rng.range(0, 1.2), re = opt.passive ? rng.range(0, 1) : rng.range(0, 1.2);
    const props = { density: d, friction: fr, restitution: re };
    if (k < 0.25) b.attach(S.circle(rng.range(0.1, 0.8)), props);
    else if (k < 0.5) b.attach(S.box(rng.range(0.1, 0.8), rng.range(0.1, 0.8), 0, 0, 0, rng() < 0.2 ? 0.05 : 0), props);
    else if (k < 0.7) {
      const m = rng.int(3, 8), pts = [], R = rng.range(0.2, 0.8);
      for (let j = 0; j < m; j++) { const a = rng() * 6.28; pts.push({ x: R * Math.cos(a) * rng.range(0.4, 1), y: R * Math.sin(a) * rng.range(0.4, 1) }); }
      try { b.attach(S.polygon(pts, rng() < 0.2 ? 0.04 : 0), props); } catch (e) { b.attach(S.circle(0.3), props); }
    } else if (k < 0.85) b.attach(S.capsule(-rng.range(0.1, 0.6), 0, rng.range(0.1, 0.6), 0, rng.range(0.08, 0.3)), props);
    else { b.attach(S.box(0.3, 0.2, -0.4, 0), props); b.attach(S.circle(0.25, 0.4, 0.1), { ...props, density: d * 2 }); }
    // the whole scene stays inside a 1000:1 mass range (0.05 kg .. 50 kg)
    if (b.mass < 0.05) b.setMass(0.05); else if (b.mass > 50) b.setMass(50);
    bodies.push(b);
  }
  if (rng() < 0.35) {   // a column with an extreme mass ratio on top
    const x0 = rng.range(-8, 8), m = rng.int(3, 7); let y = 0;
    for (let i = 0; i < m; i++) {
      const h = rng.range(0.2, 0.5), b = w.createBody({ x: x0 + rng.range(-0.05, 0.05), y: y + h });
      b.attach(S.box(rng.range(0.4, 0.8), h), { density: i === m - 1 && opt.extreme ? 1000 : density(), friction: 0.6 }); y += 2 * h;
      if (b.mass < 0.05) b.setMass(0.05); else if (b.mass > 50) b.setMass(50);
      bodies.push(b);
    }
  }
  const nj = rng.int(0, 6), usedA = new Set(), usedB = new Set(), pairs = new Set();   // each body is the first body of at most one joint and the second of at most one: chains, no over-constrained clusters
  for (let j = 0; j < nj && bodies.length > 1; j++) {
    let a = rng() < 0.2 ? null : rng.pick(bodies); const b = rng.pick(bodies); if (a === b) continue;
    if (a && Math.hypot(a.x - b.x, a.y - b.y) > 5) continue;   // joints connect neighbours; a 10 m lever on a 0.02 kg body is not a physically sensible joint
    if ((a && usedA.has(a)) || usedB.has(b)) continue;
    const pk = (a ? a.id : 0) + ':' + b.id, rk = b.id + ':' + (a ? a.id : 0);
    if (pairs.has(pk) || pairs.has(rk)) continue;   // never two joints between the same pair of bodies (that is an over-constrained system, not a fuzz target)
    pairs.add(pk); if (a) usedA.add(a); usedB.add(b);
    const A = a || w.ground, ax = (A.x + b.x) / 2, ay = (A.y + b.y) / 2, t = rng.pick(['revolute', 'revolute', 'distance', 'prismatic', 'weld', 'wheel', 'rope', 'pulley']);
    let jt;
    if (t === 'revolute') {
      const limit = rng() < 0.4, motor = !opt.passive && rng() < 0.3;
      jt = w.createJoint('revolute', a, b, { anchor: { x: ax, y: ay }, enableLimit: limit, lowerAngle: -rng.range(0.2, 1.5), upperAngle: rng.range(0.2, 1.5), enableMotor: motor, motorSpeed: rng.range(-5, 5), maxMotorTorque: rng.range(1, 500) });
      if (motor) info.motors = true;
    } else if (t === 'distance') {
      const soft = !opt.passive && rng() < 0.6, len = Math.hypot(A.x - b.x, A.y - b.y); if (len < 0.05) continue;
      jt = w.createJoint('distance', a, b, { anchorA: { x: A.x, y: A.y }, anchorB: { x: b.x, y: b.y }, length: len, frequencyHz: soft ? rng.range(0.5, 8) : 0, dampingRatio: rng.range(0, 1) });
      if (soft) info.springs = true;
    } else if (t === 'prismatic') {
      const motor = !opt.passive && rng() < 0.3;
      jt = w.createJoint('prismatic', a, b, { anchor: { x: ax, y: ay }, axis: { x: rng.range(-1, 1), y: rng.range(-1, 1) }, enableLimit: rng() < 0.5, lowerTranslation: -rng.range(0.2, 2), upperTranslation: rng.range(0.2, 2), enableMotor: motor, motorSpeed: rng.range(-3, 3), maxMotorForce: rng.range(1, 400) });
      if (motor) info.motors = true;
    } else if (t === 'weld') jt = w.createJoint('weld', a, b, { anchor: { x: ax, y: ay } });
    else if (t === 'wheel') {
      jt = w.createJoint('wheel', a, b, { anchor: { x: b.x, y: b.y }, axis: { x: rng.range(-1, 1), y: rng.range(0.3, 1) }, frequencyHz: opt.passive ? 0 : rng.range(1, 6), dampingRatio: rng.range(0, 1) });
      if (!opt.passive) info.springs = true;
    } else if (t === 'rope') {
      const len = Math.hypot(A.x - b.x, A.y - b.y); if (len < 0.05) continue;
      jt = w.createJoint('rope', a, b, { anchorA: { x: A.x, y: A.y }, anchorB: { x: b.x, y: b.y }, maxLength: len * rng.range(1, 1.5) });
    } else jt = w.createJoint('pulley', a, b, { groundA: { x: A.x, y: A.y + 6 }, groundB: { x: b.x, y: b.y + 6 }, anchorA: { x: A.x, y: A.y }, anchorB: { x: b.x, y: b.y }, ratio: rng.range(0.5, 2) });
    info.joints.push(jt);
  }
  info.bodies = bodies;
  return { w, rng, info };
}

/** Current constraint error of a joint (metres). Soft springs and the one-sided rope slack are not errors. */
export function jointError(j) {
  const a = j.anchorA(), b = j.anchorB();
  switch (j.type) {
    case 'revolute': case 'weld': return Math.hypot(a.x - b.x, a.y - b.y);
    case 'distance': return j.frequencyHz > 0 ? 0 : Math.abs(Math.hypot(a.x - b.x, a.y - b.y) - j.length);
    case 'rope': return Math.max(0, Math.hypot(a.x - b.x, a.y - b.y) - j.maxLength);
    case 'prismatic': j._geom(); return Math.abs(j.px * j.dx + j.py * j.dy);
    case 'wheel': j._geom(); return Math.abs(j.ayx * j.dx + j.ayy * j.dy);
    case 'pulley': { const l = j.lengths(); return Math.abs(j.constant - l[0] - j.ratio * l[1]); }
    default: return 0;
  }
}
