// Joints: anchor error, limits, motor torque limits, stiffness, suspension, pulley, gear, rope, mouse joint, reaction forces.
import { World, S, harness, floorWorld, run, DT, near } from './lib.mjs';
import { jointError } from './randscene.mjs';
const { check, done, info } = harness('joints');

// ---------------------------------------------------------------- revolute: a 10-link chain under load
{
  const w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
  let prev = w.ground, px = 0, worst = 0; const js = [];
  const links = [];
  for (let i = 0; i < 10; i++) {
    const b = w.createBody({ x: px + 0.5, y: 10 }); b.attach(S.box(0.5, 0.08), { density: 1, group: -1 });
    js.push(w.createJoint('revolute', prev, b, { anchor: { x: px, y: 10 } })); prev = b; px += 1; links.push(b);
  }
  const ball = w.createBody({ x: px + 0.5, y: 10 }); ball.attach(S.circle(0.4), { density: 50, group: -1 });   // 100:1 end mass on the chain
  js.push(w.createJoint('revolute', prev, ball, { anchor: { x: px, y: 10 } }));
  let steps = 0;
  for (let i = 0; i < 600; i++) { w.step(DT); steps++; for (const j of js) worst = Math.max(worst, jointError(j)); }
  check(worst < 0.2, `revolute chain (10 links + a 100x heavier ball, swinging for 10 s): worst anchor error ${(worst * 1000).toFixed(1)} mm (bound 200 mm)`);
  info(`revolute chain: worst anchor separation ${(worst * 1000).toFixed(2)} mm over ${steps} steps and 11 joints`);
}
// ---------------------------------------------------------------- revolute: limits
{
  const w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
  const b = w.createBody({ x: 1, y: 5 }); b.attach(S.box(1, 0.1), { density: 1 });
  const j = w.createJoint('revolute', w.ground, b, { anchor: { x: 0, y: 5 }, enableLimit: true, lowerAngle: -0.4, upperAngle: 0.6, enableMotor: true, motorSpeed: 3, maxMotorTorque: 1e6 });
  let maxA = -9, minA = 9;
  for (let i = 0; i < 240; i++) { w.step(DT); maxA = Math.max(maxA, j.angle); minA = Math.min(minA, j.angle); }
  check(maxA < 0.6 + 0.03 && j.angle > 0.6 - 0.03, `motor driving into the upper limit: angle stops at ${j.angle.toFixed(4)} (limit 0.6, peak ${maxA.toFixed(4)})`);
  j.motorSpeed = -3; let hit = 9;
  for (let i = 0; i < 300; i++) { w.step(DT); hit = Math.min(hit, j.angle); }
  check(hit > -0.4 - 0.03 && j.angle < -0.4 + 0.03, `reversed motor: angle stops at ${j.angle.toFixed(4)} (limit -0.4)`);
  info(`revolute limits [-0.4, 0.6]: overshoot ${((maxA - 0.6) * 1000).toFixed(2)} mrad upper, ${((-0.4 - hit) * 1000).toFixed(2)} mrad lower`);
}
// ---------------------------------------------------------------- revolute: motor torque limit
{
  // an unloaded wheel accelerates at T / I until it reaches the motor speed
  const w = new World({ gravity: { x: 0, y: 0 }, settings: { sleeping: false } });
  const wheel = w.createBody({ x: 0, y: 0 }); wheel.attach(S.circle(0.5), { density: 2 });
  const T = 3, speed = 20;
  const j = w.createJoint('revolute', w.ground, wheel, { anchor: { x: 0, y: 0 }, enableMotor: true, motorSpeed: speed, maxMotorTorque: T });
  const I = wheel.I; const t = 1.0;
  run(w, t);
  const expected = Math.min(speed, T / I * t);
  check(near(wheel.w, expected, 0.002 * expected), `motor with torque limit ${T} N m on inertia ${I.toFixed(4)}: w after 1 s = ${wheel.w.toFixed(4)} vs T t / I = ${expected.toFixed(4)}`);
  check(near(j.reactionTorque(1 / DT), T, 1e-6), `the motor torque saturates exactly at maxMotorTorque (${j.reactionTorque(1 / DT).toFixed(6)})`);
  run(w, 20);
  check(near(wheel.w, speed, 1e-6), `and then holds the commanded speed (${wheel.w.toFixed(6)} rad/s)`);
  // stalled: a load heavier than the torque limit pulls the arm down and the joint still only supplies T
  const w2 = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
  const arm = w2.createBody({ x: 1, y: 0 }); arm.attach(S.box(1, 0.05), { density: 100 });      // weight ~ 100*2*0.1*10 = 200 N at 1 m
  const jj = w2.createJoint('revolute', w2.ground, arm, { anchor: { x: 0, y: 0 }, enableMotor: true, motorSpeed: 1, maxMotorTorque: 50 });
  run(w2, 0.4);
  check(arm.w < -1 && arm.a < -0.2 && near(Math.abs(jj.reactionTorque(1 / DT)), 50, 1e-3), `a motor with 50 N m cannot hold a ~200 N m load: the arm falls (w = ${arm.w.toFixed(2)}, angle ${arm.a.toFixed(2)}) and the motor torque stays at its limit (${jj.reactionTorque(1 / DT).toFixed(3)})`);
}
// ---------------------------------------------------------------- reaction force
{
  const w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
  const b = w.createBody({ x: 0, y: 3 }); b.attach(S.circle(0.3), { density: 5 });
  const j = w.createJoint('revolute', w.ground, b, { anchor: { x: 0, y: 4 } });
  run(w, 3);
  const f = j.reactionForce(1 / DT), m = b.mass;
  check(near(Math.hypot(f.x, f.y), m * 10, 0.01 * m * 10), `a body hanging on a revolute joint: reaction force ${Math.hypot(f.x, f.y).toFixed(4)} N vs m g = ${(m * 10).toFixed(4)} N`);
  const dj = w.createBody({ x: 3, y: 3 }); dj.attach(S.circle(0.3), { density: 5 });
  const d = w.createJoint('distance', w.ground, dj, { anchorA: { x: 3, y: 5 }, anchorB: { x: 3, y: 3 }, length: 2 });
  run(w, 3);
  const g = d.reactionForce(1 / DT);
  check(near(Math.hypot(g.x, g.y), dj.mass * 10, 0.01 * dj.mass * 10), `rigid distance joint: tension ${Math.hypot(g.x, g.y).toFixed(4)} N vs m g = ${(dj.mass * 10).toFixed(4)} N`);
}
// ---------------------------------------------------------------- distance joint: stiffness and damping
{
  const w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
  const b = w.createBody({ x: 0, y: 8 }); b.attach(S.circle(0.3), { density: 2 * 1000 / 5.65 });   // heavy: about 2000 kg
  const j = w.createJoint('distance', w.ground, b, { anchorA: { x: 0, y: 10 }, anchorB: { x: 0, y: 8 }, length: 2 });
  let worst = 0; for (let i = 0; i < 300; i++) { w.step(DT); worst = Math.max(worst, jointError(j)); }
  check(worst < 0.01, `a rigid distance joint holds a ${b.mass.toFixed(0)} kg mass: length error ${(worst * 1000).toFixed(2)} mm (bound 10 mm)`);
  // damping: the decay of a spring's peaks follows exp(-zeta omega t) for the numerically damped system
  const decay = (zeta) => {
    const w3 = new World({ gravity: { x: 0, y: 0 }, settings: { sleeping: false } });
    const m = w3.createBody({ x: 2.5, y: 0 }); m.attach(S.circle(0.2), { density: 1 });
    w3.createJoint('prismatic', w3.ground, m, { anchor: { x: 2.5, y: 0 }, axis: { x: 1, y: 0 } });
    w3.createJoint('distance', w3.ground, m, { anchorA: { x: 0, y: 0 }, anchorB: { x: 2.5, y: 0 }, length: 2, frequencyHz: 2, dampingRatio: zeta });
    const peaks = []; let prev = 0.5, prev2 = 0.5;
    for (let i = 0; i < 600; i++) { w3.step(1 / 240); const x = Math.abs(m.x - 2); if (prev > x && prev > prev2 && prev > 1e-4) peaks.push(prev); prev2 = prev; prev = x; }
    return peaks;
  };
  for (const zeta of [0.1, 0.3]) {
    const pk = decay(zeta), ratio = pk[2] / pk[1], expect = Math.exp(-Math.PI * zeta / Math.sqrt(1 - zeta * zeta));   // |x| peaks come every half period
    check(Math.abs(ratio - expect) / expect < 0.12, `spring 2 Hz, damping ratio ${zeta}: ratio of successive |x| peaks ${ratio.toFixed(3)} vs exp(-pi zeta / sqrt(1 - zeta^2)) = ${expect.toFixed(3)} (implicit Euler damps a little more)`);
  }
}
// ---------------------------------------------------------------- prismatic: limits, motor, perpendicular error
{
  const w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
  const b = w.createBody({ x: 0, y: 5 }); b.attach(S.box(0.4, 0.2), { density: 2 });
  const j = w.createJoint('prismatic', w.ground, b, { anchor: { x: 0, y: 5 }, axis: { x: 1, y: 0.5 }, enableLimit: true, lowerTranslation: -1, upperTranslation: 2, enableMotor: true, motorSpeed: 4, maxMotorForce: 1000 });
  let perp = 0, over = 0;
  for (let i = 0; i < 240; i++) { w.step(DT); perp = Math.max(perp, jointError(j)); over = Math.max(over, j.translationValue - 2); }
  check(near(j.translationValue, 2, 0.02) && over < 0.03, `prismatic motor pushing into the upper limit: translation ${j.translationValue.toFixed(4)} (limit 2, overshoot ${(over * 1000).toFixed(1)} mm)`);
  j.motorSpeed = -4; let lo = 0; for (let i = 0; i < 300; i++) { w.step(DT); perp = Math.max(perp, jointError(j)); lo = Math.min(lo, j.translationValue); }
  check(near(j.translationValue, -1, 0.02) && lo > -1.03, `reversed: translation ${j.translationValue.toFixed(4)} (limit -1)`);
  check(perp < 0.002 && Math.abs(b.a) < 0.002, `perpendicular drift ${(perp * 1000).toFixed(3)} mm and rotation ${b.a.toExponential(1)} rad stay locked`);
  // motor force limit: a weak motor cannot lift a heavy block against gravity along a vertical rail
  const w2 = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
  const blk = w2.createBody({ x: 0, y: 5 }); blk.attach(S.box(0.4, 0.4), { density: 25 });   // 16 kg
  const pj = w2.createJoint('prismatic', w2.ground, blk, { anchor: { x: 0, y: 5 }, axis: { x: 0, y: 1 }, enableMotor: true, motorSpeed: 2, maxMotorForce: 100 });
  run(w2, 2); const weak = blk.y < 5;
  pj.maxMotorForce = 400; run(w2, 2);
  check(weak && blk.vy > 1.9, `prismatic motor: 100 N cannot lift 160 N (block sank to ${blk.y.toFixed(2)}), 400 N lifts it at the commanded 2 m/s (now ${blk.vy.toFixed(3)})`);
}
// ---------------------------------------------------------------- weld: a chain is as stiff as the iteration count allows
{
  const cantilever = (iters, substeps) => {
    const w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false, velocityIterations: iters, substeps } });
    const base = w.createBody({ x: 0, y: 5 }); base.attach(S.box(0.2, 0.2), { density: 1 });
    const joints = [w.createJoint('weld', w.ground, base, { anchor: { x: 0, y: 5 } })]; let prev = base;
    for (let i = 1; i <= 6; i++) { const b = w.createBody({ x: i * 0.8, y: 5 }); b.attach(S.box(0.4, 0.15), { density: 1 }); joints.push(w.createJoint('weld', prev, b, { anchor: { x: i * 0.8 - 0.4, y: 5 } })); prev = b; }
    const tip = w.createBody({ x: 5.2, y: 5.3 }); tip.attach(S.box(0.25, 0.25), { density: 4 }); joints.push(w.createJoint('weld', prev, tip, { anchor: { x: 5.2, y: 5 } }));
    let worst = 0, sum = 0, n = 0; for (let i = 0; i < 600; i++) { w.step(DT); for (const j of joints) worst = Math.max(worst, jointError(j)); if (i >= 480) { sum += tip.y; n++; } }
    return { sag: 5.3 - sum / n, worst };   // mean over the last 2 s (the tip still bobs a little)
  };
  const r10 = cantilever(10, 1), r40 = cantilever(40, 1), r10s = cantilever(10, 4), r100 = cantilever(100, 1);
  info(`welded cantilever (8 bodies, 5.2 m, heavy tip), mean tip sag over the last 2 s of 10: 10 iterations ${r10.sag.toFixed(3)} m, 40 iterations ${r40.sag.toFixed(3)} m, 100 iterations ${r100.sag.toFixed(3)} m, 10 iterations x 4 substeps ${r10s.sag.toFixed(3)} m`);
  check(r40.sag < r10.sag && r100.sag < r40.sag && r10s.sag < r10.sag, 'weld chains stiffen with more iterations and with substeps (sag falls monotonically)');
  check(r100.sag < 0.5 && r100.worst < 0.1, `with 100 iterations the cantilever sags ${r100.sag.toFixed(3)} m over 5.2 m (worst anchor error ${(r100.worst * 1000).toFixed(1)} mm)`);
  check(r10.sag < 3.5 && r10.worst < 0.5, `and at the default 10 iterations it is soft but does not fall apart (sag ${r10.sag.toFixed(3)} m, worst anchor error ${(r10.worst * 1000).toFixed(0)} mm)`);
}
// ---------------------------------------------------------------- wheel joint: suspension
{
  const settle = (freq, damping) => {
    const { w } = floorWorld({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
    const chassis = w.createBody({ x: 0, y: 1.5 }); chassis.attach(S.box(1.2, 0.2), { density: 1, group: -1 });
    const wheels = [];
    for (const dx of [-0.9, 0.9]) {
      const wh = w.createBody({ x: dx, y: 0.9 }); wh.attach(S.circle(0.4), { density: 1, friction: 0.9, group: -1 }); wheels.push(wh);
      w.createJoint('wheel', chassis, wh, { anchor: { x: dx, y: 0.9 }, axis: { x: 0, y: 1 }, frequencyHz: freq, dampingRatio: damping, enableMotor: false });
    }
    let minY = 9; const ys = [];
    for (let i = 0; i < 600; i++) { w.step(DT); minY = Math.min(minY, chassis.y); ys.push(chassis.y); }
    return { y: chassis.y, minY, vy: chassis.vy, wheels, ys, chassis };
  };
  const soft = settle(1.5, 0.7), stiff = settle(4.5, 0.7);
  const compSoft = 1.0 - soft.y, compStiff = 1.0 - stiff.y;       // the spring rests at an offset of 0.6 m: chassis y = wheel y (0.4) + 0.6 unloaded
  check(Math.abs(soft.vy) < 1e-3 && Math.abs(stiff.vy) < 1e-3, 'suspended chassis comes to rest (damped)');
  const ratio = compSoft / compStiff;
  check(Math.abs(ratio - 9) / 9 < 0.25, `static compression scales as 1 / omega^2: 1.5 Hz compresses ${(compSoft * 1000).toFixed(1)} mm, 4.5 Hz ${(compStiff * 1000).toFixed(1)} mm (ratio ${ratio.toFixed(1)}, ideal 9; implicit Euler softens the stiffer spring a little)`);
  // damping: the underdamped chassis overshoots when dropped, the well damped one does not
  const bouncy = settle(3, 0.05), damped = settle(3, 1.0);
  const overshoot = (r) => { const fin = r.y; let mx = -9; for (const y of r.ys.slice(0, 200)) mx = Math.max(mx, y); return mx - fin; };
  const xover = (r) => { let c = 0; for (let i = 1; i < r.ys.length; i++) if ((r.ys[i - 1] - r.y) * (r.ys[i] - r.y) < 0) c++; return c; };
  check(xover(bouncy) > xover(damped) + 4, `damping ratio 0.05 rings (${xover(bouncy)} crossings of the rest height) while 1.0 settles quietly (${xover(damped)})`);
  void overshoot;
  // motor: the wheels drive the car
  const { w } = floorWorld({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
  const chassis = w.createBody({ x: 0, y: 1.4 }); chassis.attach(S.box(1.2, 0.2), { density: 1, group: -1 });
  for (const dx of [-0.9, 0.9]) { const wh = w.createBody({ x: dx, y: 0.45 }); wh.attach(S.circle(0.4), { density: 1, friction: 1.2, group: -1 }); w.createJoint('wheel', chassis, wh, { anchor: { x: dx, y: 0.45 }, axis: { x: 0, y: 1 }, frequencyHz: 4, dampingRatio: 0.7, enableMotor: true, motorSpeed: -12, maxMotorTorque: 60 }); }
  run(w, 4);
  check(chassis.x > 8 && Math.abs(chassis.vx - 4.8) < 0.8, `motorised wheels (12 rad/s, radius 0.4 m) drive the car at ${chassis.vx.toFixed(2)} m/s (rolling speed 4.8) and ${chassis.x.toFixed(1)} m in 4 s`);
}
// ---------------------------------------------------------------- pulley: Atwood machine
{
  const run1 = (m1, m2, ratio) => {
    const w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
    const a = w.createBody({ x: -2, y: 5 }), b = w.createBody({ x: 2, y: 5 });
    const rA = Math.sqrt(m1 / 1 / Math.PI) * 0 + 0.3, rB = 0.3;
    a.attach(S.circle(rA), { density: m1 / (Math.PI * rA * rA) }); b.attach(S.circle(rB), { density: m2 / (Math.PI * rB * rB) });
    w.createJoint('pulley', a, b, { groundA: { x: -2, y: 12 }, groundB: { x: 2, y: 12 }, anchorA: { x: -2, y: 5 }, anchorB: { x: 2, y: 5 }, ratio });
    const y0 = a.y, yb0 = b.y; const t = 0.8; run(w, t);
    return { aA: 2 * (a.y - y0) / (t * t), aB: 2 * (b.y - yb0) / (t * t) };
  };
  for (const [m1, m2, ratio] of [[1, 3, 1], [2, 5, 1], [3, 5, 2]]) {
    const r = run1(m1, m2, ratio), expB = -(m2 - ratio * m1) * 10 / (m2 + ratio * ratio * m1);   // B accelerates downward when it is heavier
    check(Math.abs(r.aB - expB) / Math.abs(expB) < 0.04 && Math.abs(r.aA + ratio * r.aB) < 0.1 * Math.abs(r.aB), `pulley m1=${m1} m2=${m2} ratio ${ratio}: a_B = ${r.aB.toFixed(3)} vs ${expB.toFixed(3)} m/s^2, a_A = ${r.aA.toFixed(3)} (= -ratio a_B)`);
  }
}
// ---------------------------------------------------------------- gear
{
  const w = new World({ gravity: { x: 0, y: 0 }, settings: { sleeping: false } });
  const g1 = w.createBody({ x: 0, y: 0 }), g2 = w.createBody({ x: 2, y: 0 });
  g1.attach(S.circle(1), { density: 1 }); g2.attach(S.circle(0.5), { density: 1 });
  const m = w.createJoint('revolute', w.ground, g1, { anchor: { x: 0, y: 0 }, enableMotor: true, motorSpeed: 2, maxMotorTorque: 1000 });
  w.createJoint('revolute', w.ground, g2, { anchor: { x: 2, y: 0 } });
  w.createJoint('gear', g1, g2, { ratio: 0.5 });        // theta1 + 0.5 theta2 = const: the half-radius gear turns twice as fast, the other way
  run(w, 2);
  check(near(g2.w, -2 * g1.w, 1e-6) && near(g1.w, 2, 1e-3), `gear pair (radii 1 and 0.5): driver ${g1.w.toFixed(4)} rad/s, driven ${g2.w.toFixed(4)} rad/s (= -2 x driver)`);
  check(near(g1.a + 0.5 * g2.a, 0, 1e-3), `the coupled angle stays constant (error ${(g1.a + 0.5 * g2.a).toExponential(2)} rad)`);
  void m;
}
// ---------------------------------------------------------------- rope
{
  const w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
  const b = w.createBody({ x: 3, y: 10 }); b.attach(S.circle(0.2), { density: 2 });
  const j = w.createJoint('rope', w.ground, b, { anchorA: { x: 0, y: 10 }, anchorB: { x: 3, y: 10 }, maxLength: 3 });
  let worst = 0, slackFall = false;
  for (let i = 0; i < 360; i++) { w.step(DT); worst = Math.max(worst, jointError(j)); }
  check(worst < 0.01, `rope: a ball dropped sideways swings and never stretches the rope by more than ${(worst * 1000).toFixed(2)} mm`);
  // slack: moving closer than maxLength is unconstrained
  const w2 = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
  const c = w2.createBody({ x: 0, y: 9 }); c.attach(S.circle(0.2), { density: 2 });
  w2.createJoint('rope', w2.ground, c, { anchorA: { x: 0, y: 10 }, anchorB: { x: 0, y: 9 }, maxLength: 4 });
  run(w2, 0.5); slackFall = near(c.vy, -5, 0.1);
  check(slackFall, `slack rope exerts no force: free fall for 0.5 s gives v = ${c.vy.toFixed(3)} m/s (-5)`);
}
// ---------------------------------------------------------------- mouse joint
{
  const w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
  const b = w.createBody({ x: 0, y: 5 }); b.attach(S.box(0.5, 0.5), { density: 1 });
  const mj = w.createJoint('mouse', w.ground, b, { target: { x: 0, y: 5 }, maxForce: 1000 * b.mass, frequencyHz: 5, dampingRatio: 0.9 });
  mj.setTarget(6, 8); run(w, 3);
  check(Math.hypot(b.x - 6, b.y - 8) < 0.05 + 10 / (Math.pow(2 * Math.PI * 5, 2)), `mouse joint drags a body to the target: ${b.x.toFixed(3)}, ${b.y.toFixed(3)} vs (6, 8)`);
  mj.maxForce = 2; mj.setTarget(0, 20); const y1 = b.y; run(w, 1);
  const f = mj.reactionForce(1 / DT);
  check(Math.hypot(f.x, f.y) <= 2 * (1 + 1e-6) && b.y < y1, `a weak mouse joint (max force 2 N) cannot lift a ${b.mass} kg block: force ${Math.hypot(f.x, f.y).toFixed(3)} N`);
}
done();
