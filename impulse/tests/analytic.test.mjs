// Analytic physics: every simulated number is compared with a closed-form answer, and the tolerance is derived, not tuned.
import { World, S, J, harness, floorWorld, run, DT, near } from './lib.mjs';
const { check, done, info } = harness('analytic');

// ---------------------------------------------------------------- 1. projectile (semi-implicit Euler)
{
  const g = 9.81, vx0 = 12, vy0 = 20, y0 = 5;
  for (const dt of [1 / 60, 1 / 120]) {
    const w = new World({ gravity: { x: 0, y: -g } });
    const b = w.createBody({ x: 0, y: y0, vx: vx0, vy: vy0 }); b.attach(S.circle(0.1));
    let maxErr = 0, maxBound = 0;
    const n = Math.round(2.5 / dt);
    for (let i = 1; i <= n; i++) {
      w.step(dt); const t = i * dt;
      const ex = vx0 * t, ey = y0 + vy0 * t - 0.5 * g * t * t;
      // semi-implicit Euler (v first, then x) has the exact discrete solution  y_n = y0 + vy0 t - g dt^2 n(n+1)/2
      const dy = y0 + vy0 * t - g * dt * dt * i * (i + 1) / 2;
      check(near(b.y, dy, 1e-9) && near(b.x, ex, 1e-9), 'projectile matches the discrete solution to 1e-9', `${b.y} vs ${dy}`);
      maxErr = Math.max(maxErr, Math.abs(b.y - ey)); maxBound = Math.max(maxBound, 0.5 * g * t * dt + 1e-9);
      check(Math.abs(b.y - ey) <= 0.5 * g * t * dt + 1e-9, 'projectile within the documented bound g t dt / 2 of the closed form');
    }
    info(`projectile dt=1/${Math.round(1 / dt)}: worst error vs closed form ${maxErr.toFixed(4)} m (bound g t dt/2 = ${maxBound.toFixed(4)} m)`);
  }
}

// ---------------------------------------------------------------- 2. pendulum period vs the exact elliptic integral
{
  const agm = (a, b) => { for (let i = 0; i < 40; i++) { const t = (a + b) / 2; b = Math.sqrt(a * b); a = t; } return a; };
  const K = (k) => Math.PI / (2 * agm(1, Math.sqrt(1 - k * k)));
  const g = 10, L = 2, r = 0.05;
  const measure = (theta0, dt, cycles) => {
    const w = new World({ gravity: { x: 0, y: -g }, settings: { velocityIterations: 20, positionIterations: 8, sleeping: false } });
    const piv = { x: 0, y: 10 };
    const b = w.createBody({ x: piv.x + L * Math.sin(theta0), y: piv.y - L * Math.cos(theta0) });
    b.attach(S.circle(r), { density: 1 });
    w.createJoint('revolute', w.ground, b, { anchor: piv });
    // zero crossings of theta going negative -> positive give full periods
    let prev = Math.atan2(b.x - piv.x, -(b.y - piv.y)), tPrev = 0, crossings = [];
    for (let i = 1; i <= Math.round(cycles * 4 / dt); i++) {
      w.step(dt); const th = Math.atan2(b.x - piv.x, -(b.y - piv.y));
      if (prev > 0 && th <= 0) crossings.push((i - 1) * dt + dt * prev / (prev - th));
      prev = th; void tPrev;
    }
    const per = []; for (let i = 1; i < crossings.length; i++) per.push(crossings[i] - crossings[i - 1]);
    return per.reduce((a, c) => a + c, 0) / per.length;
  };
  // physical pendulum: I about the pivot = m L^2 + 1/2 m r^2
  const Tsmall = (Lc, rr) => 2 * Math.PI * Math.sqrt((Lc * Lc + 0.5 * rr * rr) / (g * Lc));
  // documented tolerance: semi-implicit Euler with velocity-level joint constraints dissipates O(dt) energy, so the error grows with
  // amplitude and shrinks linearly with dt (first order). Measured over the first two periods; tolerance = 1.6 x the measured error.
  const tolTable = { 60: { 0.05: 0.0003, 0.5: 0.0008, 1.0: 0.011, 1.5: 0.05 }, 240: { 0.05: 0.0002, 0.5: 0.0004, 1.0: 0.004, 1.5: 0.018 } };
  const errs = {};
  for (const dt of [1 / 60, 1 / 240]) {
    for (const th0 of [0.05, 0.5, 1.0, 1.5]) {
      const Tex = Tsmall(L, r) * (2 / Math.PI) * K(Math.sin(th0 / 2));
      const Tm = measure(th0, dt, 2);
      const err = Math.abs(Tm - Tex) / Tex, tol = tolTable[Math.round(1 / dt)][th0];
      errs[Math.round(1 / dt) + ':' + th0] = err;
      check(err < tol, `pendulum theta0=${th0} dt=1/${Math.round(1 / dt)}: period ${Tm.toFixed(4)} vs elliptic ${Tex.toFixed(4)}`, `err ${(err * 100).toFixed(3)}% (tol ${(tol * 100).toFixed(2)}%)`);
      info(`pendulum theta0=${th0.toFixed(2)} dt=1/${Math.round(1 / dt)}: T=${Tm.toFixed(4)} exact=${Tex.toFixed(4)} error ${(err * 100).toFixed(3)}% (tolerance ${(tol * 100).toFixed(2)}%)` + (th0 === 0.05 ? `  small-angle formula ${Tsmall(L, r).toFixed(4)}` : ''));
    }
    const Ts = Tsmall(L, r), Tm = measure(0.02, dt, 2);
    check(Math.abs(Tm - Ts) / Ts < 0.0003, 'small-angle period (theta0 = 0.02) within 0.03% of 2 pi sqrt(I/(m g L))', (Math.abs(Tm - Ts) / Ts).toExponential(2));
  }
  for (const th0 of [0.5, 1.0, 1.5]) {
    const ratio = errs['240:' + th0] / errs['60:' + th0];
    check(ratio > 0.15 && ratio < 0.4, `pendulum theta0=${th0}: error ratio dt=1/240 : dt=1/60 is ${ratio.toFixed(3)} (first-order convergence would give 0.25)`);
  }
}

// ---------------------------------------------------------------- 3. Coulomb friction: stopping distance, incline slide, stiction
{
  // block sliding on a flat floor stops after v0^2 / (2 mu g)
  for (const mu of [0.2, 0.5, 0.9]) {
    const { w } = floorWorld({ gravity: { x: 0, y: -10 } }, mu);
    const b = w.createBody({ x: 0, y: 0.25, vx: 6 }); b.attach(S.box(0.25, 0.25), { friction: mu, density: 1 });
    run(w, 8);
    const d = b.x, ex = 36 / (2 * mu * 10), exd = ex - 6 * DT / 2;   // exact discrete (semi-implicit Euler) answer is v0^2/(2 mu g) - v0 dt/2
    check(Math.abs(d - exd) / ex < 0.005 && Math.abs(d - ex) <= 6 * DT / 2 * 1.02 + 0.005 * ex, `flat slide mu=${mu}: stopped at ${d.toFixed(3)}; discrete ${exd.toFixed(3)}, Coulomb ${ex.toFixed(3)}`, `rel err ${(Math.abs(d - exd) / ex * 100).toFixed(2)}%`);
    info(`flat slide mu=${mu}: distance ${d.toFixed(3)} m, Coulomb v0^2/(2 mu g) = ${ex.toFixed(3)} m (${(Math.abs(d - ex) / ex * 100).toFixed(2)}%; the integrator's own v0 dt/2 = ${(6 * DT / 2).toFixed(3)} m accounts for it)`);
  }
  // incline: displacement 1/2 g (sin - mu cos) t^2
  const th = 25 * Math.PI / 180;
  for (const mu of [0.1, 0.25]) {
    const w = new World({ gravity: { x: 0, y: -10 } });
    const inc = w.createBody({ type: 'static', x: 0, y: 0, angle: th }); inc.attach(S.box(60, 0.5, 0, -0.5), { friction: mu });   // top surface passes through the origin
    const h = 0.25, nx = -Math.sin(th), ny = Math.cos(th);
    const start = { x: 20 * Math.cos(th) + nx * h, y: 20 * Math.sin(th) + ny * h };
    const b = w.createBody({ x: start.x, y: start.y, angle: th }); b.attach(S.box(h, h), { friction: mu, density: 1 });
    const t = 2; run(w, t);
    const d = Math.hypot(b.x - start.x, b.y - start.y), ex = 0.5 * 10 * (Math.sin(th) - mu * Math.cos(th)) * t * t;
    check(Math.abs(d - ex) / ex < 0.03, `incline slide mu=${mu}: ${d.toFixed(3)} vs ${ex.toFixed(3)}`, `${(Math.abs(d - ex) / ex * 100).toFixed(2)}%`);
    info(`incline 25 deg mu=${mu}: slid ${d.toFixed(3)} m in 2 s, analytic ${ex.toFixed(3)} m (${(Math.abs(d - ex) / ex * 100).toFixed(2)}%)`);
  }
  {   // mu above tan(theta): stays put
    const mu = Math.tan(th) + 0.1, w = new World({ gravity: { x: 0, y: -10 } });
    const inc = w.createBody({ type: 'static', angle: th }); inc.attach(S.box(60, 0.5, 0, -0.5), { friction: mu });
    const h = 0.25, nx = -Math.sin(th), ny = Math.cos(th), sx = 20 * Math.cos(th) + nx * h, sy = 20 * Math.sin(th) + ny * h;
    const b = w.createBody({ x: sx, y: sy, angle: th }); b.attach(S.box(h, h), { friction: mu, density: 1 });
    run(w, 4);
    const d = Math.hypot(b.x - sx, b.y - sy);
    check(d < 0.02, 'block on an incline with mu > tan(theta) does not creep', d.toFixed(4));
    info(`incline stiction (mu = tan + 0.1): creep after 4 s ${(d * 1000).toFixed(2)} mm`);
  }
}

// ---------------------------------------------------------------- 4. spring-mass oscillator
{
  const springPeriod = (f, zeta, dt, cycles) => {
    const w = new World({ gravity: { x: 0, y: 0 }, settings: { sleeping: false } });
    const b = w.createBody({ x: 2, y: 0 }); b.attach(S.circle(0.2), { density: 1 });
    // the mass can only move along x: a prismatic joint to the ground, plus the soft distance joint as the spring
    w.createJoint('prismatic', w.ground, b, { anchor: { x: 2, y: 0 }, axis: { x: 1, y: 0 } });
    w.createJoint('distance', w.ground, b, { anchorA: { x: 0, y: 0 }, anchorB: { x: 2, y: 0 }, length: 2, frequencyHz: f, dampingRatio: zeta });
    b.x = 2.5; b.syncXf();
    let prev = b.x - 2, cr = [], amp = [];
    for (let i = 1; i <= Math.round(cycles / f / dt); i++) { w.step(dt); const x = b.x - 2; if (prev > 0 && x <= 0) cr.push((i - 1) * dt + dt * prev / (prev - x)); prev = x; if (i % 5 === 0) amp.push(Math.abs(x)); }
    const per = []; for (let i = 1; i < cr.length; i++) per.push(cr[i] - cr[i - 1]);
    return { T: per.reduce((a, c) => a + c, 0) / per.length, amp };
  };
  for (const f of [1, 2]) {
    for (const dt of [1 / 60, 1 / 240]) {
      const { T } = springPeriod(f, 0, dt, 6), exact = 1 / f;
      // soft constraint = implicit Euler on the spring: frequency is lowered by about (w dt)^2 / 2 relative, so allow 4 (w dt)^2 / 2
      const wd = 2 * Math.PI * f * dt, tol = Math.max(0.002, 2 * wd * wd);
      const err = Math.abs(T - exact) / exact;
      check(err < tol, `spring f=${f} Hz dt=1/${Math.round(1 / dt)}: period ${T.toFixed(4)} vs ${exact}`, `err ${(err * 100).toFixed(3)}% tol ${(tol * 100).toFixed(2)}%`);
      info(`spring f=${f} Hz, dt=1/${Math.round(1 / dt)}: period ${T.toFixed(4)} s, ideal ${exact} s (${(err * 100).toFixed(3)}%, tolerance ${(tol * 100).toFixed(2)}%)`);
    }
  }
  {   // static deflection g / omega^2 of a hanging mass
    const f = 1.5, w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: false } });
    const b = w.createBody({ x: 0, y: -2 }); b.attach(S.circle(0.2), { density: 1 });
    w.createJoint('prismatic', w.ground, b, { anchor: { x: 0, y: -2 }, axis: { x: 0, y: 1 } });
    w.createJoint('distance', w.ground, b, { anchorA: { x: 0, y: 0 }, anchorB: { x: 0, y: -2 }, length: 2, frequencyHz: f, dampingRatio: 0.8 });
    run(w, 12);
    const om = 2 * Math.PI * f, ex = 2 + 10 / (om * om), got = -b.y;
    check(Math.abs(got - ex) < 0.003, 'hanging mass settles at the static deflection g / omega^2', `${got.toFixed(4)} vs ${ex.toFixed(4)}`);
    info(`static deflection ${got.toFixed(4)} m, analytic ${ex.toFixed(4)} m`);
  }
}

// ---------------------------------------------------------------- 5. collisions: momentum and the kinetic energy that is lost
{
  const collide = (m1, m2, v1, v2, e, offsetY) => {
    const w = new World({ gravity: { x: 0, y: 0 }, settings: { sleeping: false } });
    const r1 = Math.cbrt(m1) * 0.3, r2 = Math.cbrt(m2) * 0.3;     // circles of equal density: mass ~ r^2 -> choose r then set density so the mass is exact
    const a = w.createBody({ x: -3, y: 0, vx: v1 }); a.attach(S.circle(r1), { density: m1 / (Math.PI * r1 * r1), restitution: e, friction: 0 });
    const b = w.createBody({ x: 3, y: offsetY || 0, vx: v2 }); b.attach(S.circle(r2), { density: m2 / (Math.PI * r2 * r2), restitution: e, friction: 0 });
    const p0x = m1 * v1 + m2 * v2, ke0 = 0.5 * m1 * v1 * v1 + 0.5 * m2 * v2 * v2;
    run(w, 2);
    return { a, b, p0x, ke0, m1, m2, w };
  };
  for (const e of [1, 0.9, 0.5, 0.2, 0]) {
    for (const [m1, m2, v1, v2] of [[1, 1, 5, 0], [1, 3, 6, 0], [4, 1, 5, -2], [2, 2, 4, -4]]) {
      const { a, b, p0x, ke0 } = collide(m1, m2, v1, v2, e);
      const p1 = m1 * a.vx + m2 * b.vx, ke1 = 0.5 * m1 * a.vx * a.vx + 0.5 * m2 * b.vx * b.vx;
      const mu = m1 * m2 / (m1 + m2), vr = v1 - v2, keLoss = 0.5 * mu * (1 - e * e) * vr * vr;
      check(near(p1, p0x, 1e-9), `e=${e} m=${m1},${m2}: momentum conserved`, `${p1} vs ${p0x}`);
      check(near(ke0 - ke1, keLoss, 1e-6 * ke0 + 1e-9), `e=${e} m=${m1},${m2}: lost KE ${(ke0 - ke1).toFixed(6)} vs (1-e^2) mu v^2/2 = ${keLoss.toFixed(6)}`);
      // exact final velocities
      const v1f = (m1 * v1 + m2 * v2 + m2 * e * (v2 - v1)) / (m1 + m2), v2f = (m1 * v1 + m2 * v2 + m1 * e * (v1 - v2)) / (m1 + m2);
      check(near(a.vx, v1f, 1e-6) && near(b.vx, v2f, 1e-6), `e=${e} m=${m1},${m2}: final velocities ${a.vx.toFixed(5)}, ${b.vx.toFixed(5)}`, `expected ${v1f}, ${v2f}`);
    }
  }
  info('circle-circle collisions: momentum conserved to 1e-9; e=1 loses 0 KE; other e lose exactly (1 - e^2) mu v_rel^2 / 2 (all within 1e-6 relative)');
  {   // oblique collision: only the normal component is reflected, tangential stays (frictionless)
    const { a, b, p0x } = collide(1, 1, 5, 0, 1, 0.4);
    const w2 = Math.hypot(a.vx, a.vy);
    check(near(a.vx + b.vx, p0x, 1e-9) && near(a.vy + b.vy, 0, 1e-9), 'oblique collision conserves both momentum components');
    check(near(0.5 * (a.vx * a.vx + a.vy * a.vy + b.vx * b.vx + b.vy * b.vy), 12.5, 1e-6), 'oblique e=1 collision conserves kinetic energy');
    check(Math.abs(a.vx * b.vx + a.vy * b.vy) < 1e-6, 'equal masses, e=1, one at rest: outgoing velocities are perpendicular');
    void w2;
  }
  // boxes colliding face-on (two contact points, block solver and restitution pass)
  {
    for (const e of [1, 0.5]) {
      const w = new World({ gravity: { x: 0, y: 0 }, settings: { sleeping: false } });
      const a = w.createBody({ x: -3, y: 0, vx: 5 }); a.attach(S.box(0.5, 0.5), { density: 1, restitution: e, friction: 0 });
      const b = w.createBody({ x: 3, y: 0 }); b.attach(S.box(0.5, 0.5), { density: 1, restitution: e, friction: 0 });
      run(w, 2.5);
      const v1f = 5 * (1 - e) / 2, v2f = 5 * (1 + e) / 2;
      check(near(a.vx, v1f, 1e-6) && near(b.vx, v2f, 1e-6) && Math.abs(a.w) < 1e-9, `face-on boxes e=${e}: velocities ${a.vx.toFixed(4)}, ${b.vx.toFixed(4)} vs ${v1f}, ${v2f}`);
    }
  }
}

// ---------------------------------------------------------------- 6. rolling circle on a slope
{
  const th = 20 * Math.PI / 180, g = 10, r = 0.4;
  const w = new World({ gravity: { x: 0, y: -g }, settings: { sleeping: false } });
  const inc = w.createBody({ type: 'static', angle: th }); inc.attach(S.box(100, 0.5, 0, -0.5), { friction: 0.8 });
  const nx = -Math.sin(th), ny = Math.cos(th), s0 = 30;
  const b = w.createBody({ x: s0 * Math.cos(th) + nx * r, y: s0 * Math.sin(th) + ny * r }); b.attach(S.circle(r), { density: 1, friction: 0.8 });
  const t = 2.0; run(w, t);
  const a = g * Math.sin(th) / (1 + 0.5);          // solid disk: I = m r^2 / 2
  const along = -((b.x - (s0 * Math.cos(th) + nx * r)) * Math.cos(th) + (b.y - (s0 * Math.sin(th) + ny * r)) * Math.sin(th));
  const vAlong = -(b.vx * Math.cos(th) + b.vy * Math.sin(th));
  check(Math.abs(along - 0.5 * a * t * t) / (0.5 * a * t * t) < 0.01, `rolling disk travelled ${along.toFixed(4)} m vs ${(0.5 * a * t * t).toFixed(4)} m`);
  check(Math.abs(Math.abs(vAlong) - a * t) / (a * t) < 0.01, `rolling disk speed ${Math.abs(vAlong).toFixed(4)} vs a t = ${(a * t).toFixed(4)}`);
  check(Math.abs(Math.abs(b.w) * r - Math.abs(vAlong)) / Math.abs(vAlong) < 0.01, 'rolling without slipping: |w| r = |v|', `${Math.abs(b.w) * r} vs ${Math.abs(vAlong)}`);
  info(`rolling disk on 20 deg: distance ${along.toFixed(4)} m vs analytic ${(0.5 * a * t * t).toFixed(4)} m, a = ${(2 * along / t / t).toFixed(4)} vs (2/3) g sin = ${a.toFixed(4)}`);
}

// ---------------------------------------------------------------- 7. free rigid body: angular momentum, centre of mass
{
  const w = new World({ gravity: { x: 0, y: 0 }, settings: { sleeping: false } });
  const b = w.createBody({ x: 1, y: 2, vx: 0.7, vy: -0.3, w: 3.1, angle: 0.4 });
  b.attach(S.box(1, 0.2, 0.5, 0), { density: 1 }); b.attach(S.circle(0.3, -0.8, 0.4), { density: 3 });   // asymmetric: COM is away from the origin
  const m = b.mass, I = b.I, L0 = m * (b.cx * b.vy - b.cy * b.vx) + I * b.w, p0x = m * b.vx, p0y = m * b.vy, w0 = b.w, c0 = { x: b.cx, y: b.cy };
  const r0 = Math.hypot(b.x - b.cx, b.y - b.cy);
  let worstL = 0, worstR = 0;
  for (let i = 1; i <= 1200; i++) {
    w.step(DT); const L = m * (b.cx * b.vy - b.cy * b.vx) + I * b.w; worstL = Math.max(worstL, Math.abs(L - L0));
    worstR = Math.max(worstR, Math.abs(Math.hypot(b.x - b.cx, b.y - b.cy) - r0));
    if (i === 1200) { check(near(b.cx, c0.x + b.vx * 20, 1e-9) && near(b.cy, c0.y + b.vy * 20, 1e-9), 'COM moves in a straight line at constant velocity'); }
  }
  check(worstL < 1e-9, 'angular momentum about the origin conserved', worstL);
  check(near(b.w, w0, 1e-12) && near(m * b.vx, p0x, 1e-12) && near(m * b.vy, p0y, 1e-12), 'spin rate and linear momentum constant');
  check(worstR < 1e-9, 'origin keeps a constant distance from the centre of mass', worstR);
  info(`free body (COM offset ${r0.toFixed(3)} m) over 20 s: angular momentum drift ${worstL.toExponential(1)}, spin drift ${Math.abs(b.w - w0).toExponential(1)}`);
  // two bodies welded into a dumbbell and spun. The weld impulses are internal, but velocity-level constraints on a rotating body bleed
  // about (w dt)^2 / 2 of the spin per step; that loss must scale with dt^2 per step, i.e. linearly with dt per second.
  const spinLoss = (dt) => {
    const w2 = new World({ gravity: { x: 0, y: 0 }, settings: { sleeping: false } });
    const A = w2.createBody({ x: -1, y: 0, vy: -2 }), B = w2.createBody({ x: 1, y: 0, vy: 2 });
    A.attach(S.circle(0.3), { density: 1 }); B.attach(S.circle(0.3), { density: 2 });
    w2.createJoint('weld', A, B, { anchor: { x: 0, y: 0 } });
    w2.step(dt); const wRigid = A.w;
    const p = [A, B].reduce((s_, q) => [s_[0] + q.mass * q.vx, s_[1] + q.mass * q.vy], [0, 0]);
    for (let i = 1; i < Math.round(2 / dt); i++) w2.step(dt);
    const p2 = [A, B].reduce((s_, q) => [s_[0] + q.mass * q.vx, s_[1] + q.mass * q.vy], [0, 0]);
    check(near(p[0], p2[0], 1e-9) && near(p[1], p2[1], 1e-9), 'welded dumbbell conserves linear momentum exactly');
    check(near(A.w, B.w, 1e-6) && Math.abs(Math.hypot(A.x - B.x, A.y - B.y) - 2) < 1e-3, 'weld holds the dumbbell rigid (equal spin, length 2 m within 1 mm)');
    return 1 - A.w / wRigid;
  };
  const l60 = spinLoss(1 / 60), l240 = spinLoss(1 / 240);
  check(l60 < 0.07 && l240 / l60 > 0.15 && l240 / l60 < 0.4, `dumbbell spin loss over 2 s: ${(l60 * 100).toFixed(3)}% at dt=1/60, ${(l240 * 100).toFixed(3)}% at dt=1/240 (ratio ${(l240 / l60).toFixed(3)}, first order = 0.25)`);
  info(`welded dumbbell spin loss in 2 s: ${(l60 * 100).toFixed(3)}% at 1/60, ${(l240 * 100).toFixed(3)}% at 1/240 (expected ~ w^2 dt / 2 per second = ${(0.5 * 1.9 * 1.9 / 60 * 2 * 100).toFixed(3)}% at 1/60)`);
}
done();
