/* IMPULSE - scenes.js : the scene library. Each scene builds bodies and joints into a world and returns
   { view: {cx, cy, w}, update(t, dt, input), params: [...], decor: [...], follow }. Pure, UMD (the node tests build every scene). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'), require('./shapes.js'), require('./geometry.js'));
  else { root.Impulse = root.Impulse || {}; root.Impulse.Scenes = factory(root.Impulse.Util, root.Impulse.Shapes, root.Impulse.Geometry); }
})(typeof self !== 'undefined' ? self : this, function (U, S, G) {
  'use strict';

  const PI = Math.PI;
  /** A static ground whose top surface is y = 0. */
  function ground(w, half, friction, restitution) {
    const g = w.createBody({ type: 'static', x: 0, y: -0.5 }); g.attach(S.box(half || 60, 0.5), { friction: friction === undefined ? 0.7 : friction, restitution: restitution || 0 }); g.label = 'ground'; return g;
  }
  function walls(w, x0, x1, h, thick) {
    for (const x of [x0, x1]) w.createBody({ type: 'static', x: x + (x < 0 ? -1 : 1) * (thick || 0.5), y: h / 2 }).attach(S.box(thick || 0.5, h / 2), { friction: 0.3 });
  }
  const box = (w, x, y, hx, hy, props, def) => { const b = w.createBody(Object.assign({ x, y }, def || {})); b.attach(S.box(hx, hy), props || { density: 1, friction: 0.6 }); return b; };
  const ball = (w, x, y, r, props, def) => { const b = w.createBody(Object.assign({ x, y }, def || {})); b.attach(S.circle(r), props || { density: 1, friction: 0.5 }); return b; };
  const stat = (w, x, y, hx, hy, angle, props) => { const b = w.createBody({ type: 'static', x, y, angle: angle || 0 }); b.attach(S.box(hx, hy), props || { friction: 0.7 }); return b; };

  const scenes = [];
  const add = (s) => { scenes.push(s); return s; };

  // ------------------------------------------------------------------ Sandbox
  add({
    id: 'sandbox', name: 'Sandbox', glyph: 'sandbox', blurb: 'An empty yard. Draw boxes, circles, polygons and free-form shapes, join them, and push them around.',
    build(w) {
      ground(w, 40); walls(w, -14, 14, 24);
      const rnd = U.makeRng(5);
      for (let i = 0; i < 6; i++) box(w, -4 + i * 1.6, 1 + (i % 2) * 0.01, 0.4, 0.4, { density: 1, friction: 0.6 }, { angle: rnd.range(-0.05, 0.05) });
      ball(w, 2, 5, 0.6, { density: 1, restitution: 0.5, friction: 0.4 });
      return { view: { cx: 0, cy: 4.6, w: 21, h: 10.5 } };
    },
  });

  // ------------------------------------------------------------------ Pyramid
  add({
    id: 'pyramid', name: 'Pyramid, 20 high', glyph: 'pyramid', blurb: '210 boxes in a 20-row pyramid. Stable thanks to warm starting; turn it off in Debug and watch it sag. Sleeps after two seconds.',
    build(w) {
      ground(w, 40);
      const n = 20, hx = 0.3, hy = 0.3;
      for (let row = 0; row < n; row++) for (let i = 0; i < n - row; i++) box(w, (i - (n - row - 1) / 2) * 2 * hx, hy + row * 2 * hy, hx, hy, { density: 1, friction: 0.6, hue: 178 + row * 6.5 + (i % 2) * 7 });
      return { view: { cx: 0, cy: 6.4, w: 18, h: 14.2 } };
    },
  });

  // ------------------------------------------------------------------ Domino run
  add({
    id: 'dominoes', name: 'Domino run', glyph: 'domino', blurb: 'A ball rolls down a ramp and starts a run of 36 dominoes; the last one tips a second ball into a stack of boxes.',
    build(w) {
      ground(w, 60);
      stat(w, -10.5, 2.0, 4, 0.12, -0.32);                                          // ramp
      stat(w, -7.2, 0.5, 0.5, 0.5, 0);                                              // small step at the ramp's foot
      ball(w, -13.4, 4.3, 0.5, { density: 2, friction: 0.5, restitution: 0.1 });
      const N = 36; for (let i = 0; i < N; i++) box(w, -4 + i * 0.62, 0.55, 0.09, 0.55, { density: 1, friction: 0.55, restitution: 0.05 });
      const last = -4 + (N - 1) * 0.62;
      ball(w, last + 1.45, 0.7, 0.7, { density: 1.2, friction: 0.3, restitution: 0.3 });   // the last domino falls onto this ball
      for (let k = 0; k < 3; k++) box(w, last + 3.7, 0.35 + k * 0.7, 0.35, 0.35, { density: 0.4, friction: 0.5 });
      return { view: { cx: 3, cy: 3.6, w: 38, h: 10 } };
    },
  });

  // ------------------------------------------------------------------ Newton's cradle
  add({
    id: 'cradle', name: "Newton's cradle", glyph: 'cradle', blurb: 'Five elastic balls on rigid strings. Restitution 1, no friction: momentum and energy pass down the line.',
    build(w) {
      const L = 5, r = 0.5, y0 = 9;
      stat(w, 0, y0 + 0.3, 4.5, 0.12, 0, { friction: 0.5 }).shapes[0].mask = 0;
      const balls = [];
      for (let i = 0; i < 5; i++) {
        const ax = (i - 2) * (2 * r + 0.035), b = w.createBody({ x: ax, y: y0 - L, linearDamping: 0 });
        b.attach(S.circle(r), { density: 7, friction: 0, restitution: 1 });
        w.createJoint('distance', w.ground, b, { anchorA: { x: ax, y: y0 }, anchorB: { x: ax, y: y0 - L }, length: L });
        balls.push(b);
      }
      const a = 38 * PI / 180, b0 = balls[0], ax0 = -2 * (2 * r + 0.035);
      b0.setTransform(ax0 - L * Math.sin(a), y0 - L * Math.cos(a), 0);
      for (const b of w.bodies) b.sleepTime = 0;
      w.settings.sleeping = false; w.settings.velocityIterations = 16; w.settings.substeps = 2;
      return { view: { cx: 0, cy: 5.2, w: 16, h: 11 }, decor: [{ type: 'beam', x0: -4.8, x1: 4.8, y: y0 + 0.3 }] };
    },
  });

  // ------------------------------------------------------------------ Ragdolls
  function ragdoll(w, x, y, group, rnd, tint) {
    const P = { density: 1, friction: 0.6, restitution: 0.05, group, hue: tint };
    const mk = (cx, cy, shape) => { const b = w.createBody({ x: x + cx, y: y + cy, angle: 0 }); b.attach(shape, P); return b; };
    const torso = mk(0, 0, S.box(0.22, 0.4)), head = mk(0, 0.64, S.circle(0.2));
    const J = (a, b, px, py, lo, hi) => w.createJoint('revolute', a, b, { anchor: { x: x + px, y: y + py }, enableLimit: true, lowerAngle: lo, upperAngle: hi });
    J(torso, head, 0, 0.42, -0.5, 0.5);
    for (const s of [-1, 1]) {
      const ua = mk(s * 0.3, 0.12, S.capsule(0, 0.2, 0, -0.2, 0.07)), la = mk(s * 0.3, -0.3, S.capsule(0, 0.18, 0, -0.18, 0.06));
      J(torso, ua, s * 0.3, 0.32, -2.2, 2.2); J(ua, la, s * 0.3, -0.08, -2.4, 0.1);
      const ul = mk(s * 0.12, -0.7, S.capsule(0, 0.27, 0, -0.27, 0.1)), ll = mk(s * 0.12, -1.28, S.capsule(0, 0.27, 0, -0.27, 0.08));
      J(torso, ul, s * 0.12, -0.4, -1.4, 1.4); J(ul, ll, s * 0.12, -0.98, -0.1, 2.3);
    }
    return torso;
  }
  add({
    id: 'ragdolls', name: 'Ragdolls', glyph: 'ragdoll', blurb: 'Three jointed dolls tumble down a staircase: revolute joints with angle limits, capsules for limbs, a collision group per doll.',
    build(w) {
      ground(w, 60, 0.8);
      for (let i = 0; i < 6; i++) stat(w, 1 + i * 1.3, 0.35 * (6 - i) - 0.2, 0.65, 0.35 * (6 - i), 0, { friction: 0.8 });
      stat(w, -6, 1.0, 2.0, 0.12, -0.25, { friction: 0.8 });
      const rnd = U.makeRng(11);
      ragdoll(w, -6.5, 5.5, -1, rnd, 20); ragdoll(w, -3.6, 8.5, -2, rnd, 330); ragdoll(w, -0.9, 12, -3, rnd, 150);
      for (const b of w.bodies) if (b.type === 2) b.angularDamping = 0.05;
      return { view: { cx: 2.2, cy: 5.8, w: 22, h: 14.5 } };
    },
  });

  // ------------------------------------------------------------------ Car over hills
  function terrain(w, x0, x1) {
    const pts = [];
    for (let x = x0; x <= x1; x += 1.5) {
      let y = 0;
      if (x > 6) { const t = Math.min(1, (x - 6) / 10); y = t * (0.95 * Math.sin(x * 0.13) + 0.5 * Math.sin(x * 0.31 + 1) + 0.18 * Math.sin(x * 0.7) + 0.6); }
      pts.push({ x, y });
    }
    const t = w.createBody({ type: 'static' });
    for (const e of S.chain(pts)) t.attach(e, { friction: 0.9 });
    return { body: t, pts };
  }
  add({
    id: 'car', name: 'Car on hills', glyph: 'car', blurb: 'A chassis on two wheel joints (spring and damper) with motors. Arrow keys or A / D to drive; it also drives itself.',
    params: [{ key: 'speed', label: 'Motor speed', min: 0, max: 40, step: 1, value: 14, unit: 'rad/s' }, { key: 'freq', label: 'Suspension', min: 0.5, max: 8, step: 0.1, value: 3.5, unit: 'Hz' }],
    build(w, ctx) {
      ground(w, 5, 0.9).shapes[0].mask = 0;       // visual only (terrain starts flat)
      terrain(w, -20, 260); stat(w, 262, 5, 0.5, 6, 0, { friction: 0.5 });
      const chassis = w.createBody({ x: 0, y: 1.6, linearDamping: 0.02, angularDamping: 0.6 }); chassis.attach(S.polygon([{ x: -1.6, y: -0.3 }, { x: 1.6, y: -0.3 }, { x: 1.6, y: 0.2 }, { x: 0.9, y: 0.25 }, { x: 0.5, y: 0.75 }, { x: -0.7, y: 0.75 }, { x: -1.0, y: 0.25 }, { x: -1.6, y: 0.2 }]), { density: 1, friction: 0.3, group: -1, hue: 12 });
      const wheels = [], joints = [];
      for (const dx of [-1.1, 1.1]) {
        const wh = w.createBody({ x: dx, y: 0.95 }); wh.attach(S.circle(0.45), { density: 1.2, friction: 1.0, group: -1, hue: 215 }); wheels.push(wh);
        joints.push(w.createJoint('wheel', chassis, wh, { anchor: { x: dx, y: 0.95 }, axis: { x: 0, y: 1 }, frequencyHz: 3.5, dampingRatio: 0.7, enableMotor: true, motorSpeed: 0, maxMotorTorque: 40 }));
      }
      w.settings.sleeping = false;
      const st = { params: ctx && ctx.params ? ctx.params : { speed: 14, freq: 3.5 } };
      return {
        view: { cx: 6, cy: 3.2, w: 17, h: 8 }, follow: chassis, followLead: 3.5, wheels, joints,
        update(t, dt, input, params) {
          const p = params || st.params, dir = (input.right ? 1 : 0) - (input.left ? 1 : 0), auto = !input.left && !input.right && !input.any;
          const target = auto ? -p.speed * 0.8 : -dir * p.speed;
          for (const j of joints) { j.motorSpeed = target; j.maxMotorTorque = 40; j.frequencyHz = p.freq; }
          for (const wh of wheels) wh.wake(); chassis.wake();
        },
      };
    },
  });

  // ------------------------------------------------------------------ Rube Goldberg
  add({
    id: 'rube', name: 'Rube Goldberg machine', glyph: 'rube', blurb: 'Ramp, ball, a run of dominoes, a ball dropped onto a seesaw that flings a small one into a funnel, and a bucket on a pulley that lifts a counterweight.',
    build(w) {
      ground(w, 60);
      const decor = [];
      // 1 ramp, a ball, and a catch shelf
      stat(w, -9.2, 4.4, 3.2, 0.12, -0.3);
      ball(w, -11.6, 6.0, 0.4, { density: 3, friction: 0.4, restitution: 0.1 });
      stat(w, -5.5, 2.4, 0.9, 0.12, 0, { friction: 0.6 });
      // 2 dominoes on a long shelf; the ball at its end is tipped over the edge
      stat(w, 0.4, 2.2, 5.5, 0.12, 0, { friction: 0.6 });
      for (let i = 0; i < 14; i++) box(w, -4.4 + i * 0.7, 2.32 + 0.45, 0.08, 0.45, { density: 1, friction: 0.5 });
      ball(w, 5.45, 2.32 + 0.45, 0.45, { density: 5, friction: 0.15, restitution: 0.05, hue: 280 });   // pushed by the last domino, rolls off the shelf edge
      // 3 a bucket under the shelf edge, hung on a pulley rope; a counterweight on the other side
      const bx = 6.8, by = 1.9;
      const bucket = w.createBody({ x: bx, y: by });
      bucket.attach(S.box(0.8, 0.06, 0, -0.4), { density: 2, friction: 0.5, hue: 60 }); bucket.attach(S.box(0.06, 0.7, 0.74, 0.25), { density: 2, hue: 60 }); bucket.attach(S.box(0.06, 0.3, -0.74, -0.1), { density: 2, hue: 60 });
      const cx = 11.0, cw = box(w, cx, 0.45, 0.45, 0.45, { density: 1, friction: 0.5, hue: 340 });  // 2.4 kg after setMass
      w.createJoint('pulley', bucket, cw, { groundA: { x: bx, y: 8.8 }, groundB: { x: cx, y: 8.8 }, anchorA: { x: bx, y: by + 0.45 }, anchorB: { x: cx, y: 0.9 }, ratio: 1 });
      decor.push({ type: 'pulley', x: bx, y: 8.8, r: 0.45 }, { type: 'pulley', x: cx, y: 8.8, r: 0.45 });
      bucket.setMass(0.5); cw.setMass(2.4); bucket.fixedRotation = true; bucket.resetMass();
      // 4 a light ball rides up on the counterweight and is flipped off when the rope stops it
      ball(w, cx, 0.9 + 0.25, 0.25, { density: 1, friction: 0.6, restitution: 0.3, hue: 190 });
      stat(w, cx + 2.3, 0.1, 1.4, 0.1, 0.12, { friction: 0.6 });
      return { view: { cx: -0.5, cy: 4.6, w: 27, h: 11 }, decor, bucket, counterweight: cw };
    },
  });

  // ------------------------------------------------------------------ Bridge
  add({
    id: 'bridge', name: 'Bridge of revolute joints', glyph: 'bridge', blurb: '20 planks pinned end to end between two cliffs. Boxes and a heavy ball fall onto it; two solver substeps keep it taut.',
    build(w) {
      const left = stat(w, -14, 2, 5, 2.5, 0, { friction: 0.8 }), right = stat(w, 14, 2, 5, 2.5, 0, { friction: 0.8 });
      ground(w, 60).shapes[0].mask = 0;
      const n = 20, x0 = -9, pw = 0.45; let prev = left;
      const planks = [];
      for (let i = 0; i < n; i++) {
        const b = box(w, x0 + (i + 0.5) * (18 / n), 4.5, 18 / n / 2, 0.12, { density: 1, friction: 0.8, hue: 170 + i * 6 }); planks.push(b);
        w.createJoint('revolute', prev, b, { anchor: { x: x0 + i * (18 / n), y: 4.5 } }); prev = b;
      }
      w.createJoint('revolute', prev, right, { anchor: { x: x0 + 18, y: 4.5 } });
      w.settings.substeps = 2; w.settings.velocityIterations = 14;
      void pw;
      const state = { next: 1.5, n: 0 };     // script state is plain numbers so that rewinding can restore it
      return {
        view: { cx: 0, cy: 5.8, w: 30, h: 13.5 }, state,
        update(t) {
          if (t >= state.next && state.n < 26) {
            state.n++; state.next += state.n % 5 === 0 ? 2.5 : 0.7;
            const rnd = U.makeRng(900 + state.n), x = rnd.range(-6, 6), k = state.n % 6;
            if (k === 0) ball(w, x, 12, 0.7, { density: 4, friction: 0.5, restitution: 0.1 });
            else if (k === 3) ball(w, x, 11, 0.35, { density: 1, friction: 0.5, restitution: 0.2 });
            else box(w, x, 11, rnd.range(0.3, 0.5), rnd.range(0.3, 0.5), { density: 1, friction: 0.5 }, { angle: rnd.range(-0.5, 0.5) });
          }
        },
      };
    },
  });

  // ------------------------------------------------------------------ Catapult
  add({
    id: 'catapult', name: 'Catapult', glyph: 'catapult', blurb: 'A motor-driven throwing arm on a revolute joint with angle limits. It swings over the top, hits the stop and the ball flies on into a tower of boxes.',
    params: [{ key: 'speed', label: 'Arm speed', min: 1, max: 8, step: 0.1, value: 2.75, unit: 'rad/s' }],
    build(w, ctx) {
      ground(w, 80);
      const px = 0, py = 3.3, L2 = 5.2, L1 = 1.3;
      stat(w, px, py / 2 - 0.2, 0.3, py / 2 - 0.2, 0);                               // post
      stat(w, px - 1.2, 0.15, 1.6, 0.15, 0, { friction: 0.8 });                      // buffer under the rest position
      const th0 = Math.PI + 0.5, thStop = Math.PI * 0.75;                            // rests pointing left and down, stops pointing up-left
      const arm = w.createBody({ x: px, y: py, angle: th0 });
      arm.attach(S.box((L1 + L2) / 2, 0.1, (L2 - L1) / 2, 0), { density: 0.6, friction: 0.6, hue: 30 });
      arm.attach(S.box(0.09, 0.55, L2, -0.4), { density: 0.6, friction: 0.5, hue: 30 });            // lip of the cup at the tip
      arm.attach(S.box(0.45, 0.5, -L1, -0.4), { density: 6, friction: 0.5, hue: 30 });             // counterweight on the short arm
      const jt = w.createJoint('revolute', w.ground, arm, { anchor: { x: px, y: py }, enableLimit: true, lowerAngle: thStop - th0, upperAngle: 0, enableMotor: false, motorSpeed: -(ctx && ctx.params ? ctx.params.speed : 2.75), maxMotorTorque: 400 });
      const lx = L2 - 0.4, ly = -0.38, cx = px + Math.cos(th0) * lx - Math.sin(th0) * ly, cy = py + Math.sin(th0) * lx + Math.cos(th0) * ly;
      const shot = ball(w, cx, cy, 0.28, { density: 8, friction: 0.4, restitution: 0.2, hue: 10 });
      for (let r = 0; r < 4; r++) for (let c = 0; c < 4 - r; c++) box(w, 17 + c * 0.8 + r * 0.4, 0.4 + r * 0.8, 0.4, 0.4, { density: 0.6, friction: 0.6 });
      const st = { fired: 0 };
      return {
        view: { cx: 7, cy: 4.8, w: 31, h: 12 }, state: st, shot,
        setParam(k, v) { if (k === 'speed') jt.motorSpeed = -v; },
        update(t) { if (t >= 0.9) { jt.enableMotor = true; if (!st.fired) { st.fired = 1; arm.wake(); } } else jt.enableMotor = false; },
      };
    },
  });

  // ------------------------------------------------------------------ Tower of cards
  add({
    id: 'cards', name: 'Tower of thin cards', glyph: 'cards', blurb: 'Thin vertical cards carry flat cards, seven storeys high. Friction holds it; throw the ball at it.',
    build(w) {
      ground(w, 40, 0.8);
      const th = 0.022, H = 1.0;
      let y = 0;
      for (let st = 0; st < 7; st++) {
        for (const x of [-0.9, 0.9]) box(w, x, y + H / 2, th, H / 2, { density: 1, friction: 0.8 });
        y += H;
        box(w, 0, y + th, 1.15, th, { density: 1, friction: 0.8 });
        y += 2 * th;
      }
      const slingBall = ball(w, -9, 0.5, 0.5, { density: 4, friction: 0.4, restitution: 0.1 });
      const st = { shot: 0 };
      return {
        view: { cx: -1.5, cy: 4.4, w: 22, h: 10 }, shot: slingBall, state: st,
        update(t) { if (!st.shot && t >= 1.5) { st.shot = 1; slingBall.applyImpulse(slingBall.mass * 16, 1.5); } },
      };
    },
  });

  // ------------------------------------------------------------------ Pendulum wave
  add({
    id: 'wave', name: 'Pendulum wave', glyph: 'wave', blurb: 'Fifteen pendulums whose lengths give 20, 21, 22 ... 34 swings in 60 s: they drift in and out of phase and re-align after a minute.',
    build(w) {
      const N = 15, g = 10, beam = 10, y0 = 9.5;
      stat(w, 0, y0 + 0.25, 4.6, 0.12, 0, { friction: 0.5 }).shapes[0].mask = 0;
      for (let i = 0; i < N; i++) {
        const T = 60 / (20 + i), L = g * Math.pow(T / (2 * PI), 2), ax = (i - (N - 1) / 2) * 0.6;
        const th = 0.3, b = w.createBody({ x: ax + L * Math.sin(th), y: y0 - L * Math.cos(th) });
        b.attach(S.circle(0.2), { density: 3, friction: 0.2, group: -1, hue: 190 + i * 9 });
        w.createJoint('distance', w.ground, b, { anchorA: { x: ax, y: y0 }, anchorB: { x: b.x, y: b.y }, length: L });
      }
      w.settings.sleeping = false; w.settings.substeps = 2;
      void beam;
      return { view: { cx: 0, cy: 5.6, w: 14, h: 11.5 }, decor: [{ type: 'beam', x0: -4.6, x1: 4.6, y: y0 + 0.25 }] };
    },
  });

  // ------------------------------------------------------------------ Elastic collision lab
  add({
    id: 'lab', name: 'Elastic collision lab', glyph: 'lab', blurb: 'Three carts on a frictionless track, no gravity. Watch momentum and energy in the graph; change the restitution to lose energy.',
    params: [{ key: 'e', label: 'Restitution', min: 0, max: 1, step: 0.05, value: 1, unit: '' }],
    build(w) {
      w.gravity.y = 0; w.settings.sleeping = false;
      const track = stat(w, 0, -0.62, 15, 0.1, 0, { friction: 0 }); track.shapes[0].mask = 0;
      for (const sx of [-1, 1]) stat(w, sx * 15.6, 0.6, 0.6, 1.4, 0, { friction: 0, restitution: 1 });
      const mk = (x, hx, hy, dens, v, hue) => { const b = box(w, x, 0, hx, hy, { density: dens, friction: 0, restitution: 1, hue }, { vx: v }); b.fixedRotation = true; b.resetMass(); return b; };
      const carts = [mk(-8, 0.6, 0.6, 1, 9, 20), mk(-1, 0.8, 0.8, 2, 0, 160), mk(7, 1.0, 1.0, 4, 0, 260)];
      void carts;
      return {
        view: { cx: 0, cy: 1.2, w: 36, h: 7 },
        setParam(k, v) { if (k === 'e') for (const b of w.bodies) for (const sh of b.shapes) sh.restitution = v; },
      };
    },
  });

  // ------------------------------------------------------------------ Gears and pulleys
  add({
    id: 'gears', name: 'Gears and pulleys', glyph: 'gear', blurb: 'An Atwood machine and a 1:2 block and tackle (pulley joints), beside a motor-driven gear train coupled by gear joints.',
    build(w) {
      ground(w, 60).shapes[0].mask = 0;
      const decor = [];
      // Atwood machine
      decor.push({ type: 'pulley', x: -9, y: 9, r: 0.5 }, { type: 'pulley', x: -6.6, y: 9, r: 0.5 });
      const a = box(w, -9.5, 4, 0.4, 0.4, { density: 3, friction: 0.5, hue: 30 }), b = box(w, -6.1, 4, 0.5, 0.5, { density: 3, friction: 0.5, hue: 200 });
      w.createJoint('pulley', a, b, { groundA: { x: -9.5, y: 9 }, groundB: { x: -6.1, y: 9 }, anchorA: { x: -9.5, y: 4.4 }, anchorB: { x: -6.1, y: 4.5 }, ratio: 1 });
      a.setMass(2); b.setMass(3.2);
      // block and tackle ratio 2
      decor.push({ type: 'pulley', x: -2.6, y: 9, r: 0.5 }, { type: 'pulley', x: -0.4, y: 9, r: 0.5 });
      const c = box(w, -3.1, 3, 0.5, 0.5, { density: 3, friction: 0.5, hue: 100 }), d = box(w, 0.1, 3, 0.5, 0.5, { density: 3, friction: 0.5, hue: 300 });
      w.createJoint('pulley', c, d, { groundA: { x: -3.1, y: 9 }, groundB: { x: 0.1, y: 9 }, anchorA: { x: -3.1, y: 3.5 }, anchorB: { x: 0.1, y: 3.5 }, ratio: 2 });
      c.setMass(8); d.setMass(5);
      // gear train
      const radii = [1.3, 0.8, 1.1], xs = [6, 8.1, 10.1 + 0.0], bodies = [];
      for (let i = 0; i < 3; i++) {
        const g = w.createBody({ x: xs[i], y: 5 }); g.attach(S.circle(radii[i]), { density: 1, friction: 0.3, hue: 40 + i * 70, group: -1 }); g.userData = { teeth: Math.round(radii[i] * 12) };
        g.label = 'gear'; w.createJoint('revolute', w.ground, g, { anchor: { x: xs[i], y: 5 }, enableMotor: i === 0, motorSpeed: 1.8, maxMotorTorque: 300 }); bodies.push(g);
      }
      for (let i = 0; i < 2; i++) w.createJoint('gear', bodies[i], bodies[i + 1], { ratio: radii[i + 1] / radii[i] });
      bodies[0].setTransform(6, 5, 0);
      // crank bar on the last gear lifting a block (just a visual load)
      const crank = box(w, 10.1 + 0.6, 5, 0.6, 0.06, { density: 0.3, friction: 0.5, hue: 0, group: -1 });
      w.createJoint('weld', bodies[2], crank, { anchor: { x: 10.1, y: 5 } });
      w.settings.sleeping = false; w.settings.substeps = 2;
      return { view: { cx: 0.6, cy: 5.6, w: 29, h: 11.5 }, decor };
    },
  });

  // ------------------------------------------------------------------ Harbour (buoyancy)
  add({
    id: 'harbour', name: 'Harbour (buoyancy)', glyph: 'harbour', blurb: 'A tank of water with a buoyancy region: wood floats, steel sinks, a hollow-ish boat rides the surface. Density decides.',
    build(w) {
      ground(w, 40);
      stat(w, -8, 3, 0.4, 3.0, 0, { friction: 0.2 }); stat(w, 8, 3, 0.4, 3.0, 0, { friction: 0.2 });
      w.addFluid({ x0: -7.6, x1: 7.6, y: 4.2, depth: 4.2, density: 1.0, drag: 2.5, angularDrag: 1.5 });
      const rnd = U.makeRng(8);
      for (let i = 0; i < 5; i++) box(w, -5 + i * 2.4, 6 + rnd() * 3, 0.5 + rnd() * 0.3, 0.4 + rnd() * 0.2, { density: 0.35 + 0.1 * i, friction: 0.4, hue: 35 }, { angle: rnd.range(-0.4, 0.4) });
      ball(w, -2, 9, 0.45, { density: 2.5, friction: 0.4, hue: 210 }); ball(w, 3, 8, 0.3, { density: 0.2, friction: 0.4, hue: 330 }); ball(w, 5.5, 10, 0.6, { density: 1.6, friction: 0.4, hue: 160 });
      const hull = w.createBody({ x: 0, y: 6 });
      hull.attach(S.box(1.4, 0.15, 0, -0.35), { density: 0.6, friction: 0.5, hue: 20 }); hull.attach(S.box(0.1, 0.4, -1.3, 0), { density: 0.6, hue: 20 }); hull.attach(S.box(0.1, 0.4, 1.3, 0), { density: 0.6, hue: 20 });
      return { view: { cx: 0, cy: 5.8, w: 21, h: 11.5 }, decor: [{ type: 'water', x0: -7.6, x1: 7.6, y: 4.2, depth: 4.2 }] };
    },
  });

  // ------------------------------------------------------------------ CCD bullet
  add({
    id: 'bullet', name: 'Bullet vs thin wall', glyph: 'bullet', blurb: 'A 500 m/s bullet fired at a 0.1 m wall. With continuous collision it stops; switch CCD off in Debug and it tunnels straight through.',
    params: [{ key: 'speed', label: 'Muzzle speed', min: 50, max: 2000, step: 50, value: 500, unit: 'm/s' }],
    build(w, ctx) {
      w.gravity.y = -2; w.settings.sleeping = false;
      ground(w, 40);
      const wall = stat(w, 8, 4, 0.05, 4, 0, { friction: 0.3 });
      void wall;
      for (let i = 0; i < 5; i++) box(w, 11 + (i % 2) * 0.1, 0.4 + i * 0.8, 0.4, 0.4, { density: 0.5, friction: 0.5 });
      const st = { speed: ctx && ctx.params ? ctx.params.speed : 500, next: 0.8, n: 0 };
      return {
        view: { cx: 2, cy: 3.8, w: 28, h: 9 }, state: st,
        setParam(k, v) { if (k === 'speed') st.speed = v; },
        update(t) {
          if (t >= st.next) {
            st.next = t + 2.6; st.n++;
            const y = 1.5 + ((st.n * 1.37) % 5), b = ball(w, -12, y, 0.1, { density: 20, friction: 0.2, restitution: 0.1, hue: 40 }, { bullet: true, vx: st.speed, vy: 0, linearDamping: 0 });
            b.gravityScale = 0;
          }
          for (const b of w.bodies.slice()) if (b.bullet && (b.x > 40 || b.x < -40 || b.y < -30)) w.destroyBody(b);
        },
      };
    },
  });

  // ------------------------------------------------------------------ Stress test
  add({
    id: 'stress', name: 'Stress test, 600 bodies', glyph: 'stress', blurb: 'A hopper pours 600 boxes, discs and triangles into a bowl. About 2,000 contacts and a 60 fps target.',
    build(w) {
      ground(w, 40);
      stat(w, -9, 3.5, 4.5, 0.2, -0.55, { friction: 0.4 }); stat(w, 9, 3.5, 4.5, 0.2, 0.55, { friction: 0.4 });
      stat(w, -6.2, 8.7, 0.2, 2.2, 0, { friction: 0.2 }); stat(w, 6.2, 8.7, 0.2, 2.2, 0, { friction: 0.2 });
      walls(w, -16, 16, 20);
      const st = { count: 0, acc: 0 };
      return {
        view: { cx: 0, cy: 8.2, w: 32, h: 17 }, state: st,
        update(t, dt) {
          st.acc += dt;
          while (st.acc > 1 / 20 && st.count < 600) {
            st.acc -= 1 / 20;
            for (let k = 0; k < 3 && st.count < 600; k++, st.count++) {
              const count = st.count, rnd = U.makeRng(77 + count * 31);
              const x = rnd.range(-5.5, 5.5), y = 12 + rnd.range(0, 3), kind = count % 3, hue = (count * 13) % 360;
              const b = w.createBody({ x, y, angle: rnd() * 6 });
              if (kind === 0) b.attach(S.circle(rnd.range(0.2, 0.34)), { density: 1, friction: 0.4, restitution: 0.2, hue });
              else if (kind === 1) b.attach(S.box(rnd.range(0.2, 0.32), rnd.range(0.2, 0.32)), { density: 1, friction: 0.5, hue });
              else b.attach(S.polygon([{ x: -0.3, y: -0.25 }, { x: 0.3, y: -0.25 }, { x: 0, y: 0.35 }]), { density: 1, friction: 0.5, hue });
            }
          }
        },
      };
    },
  });

  const byId = {}; for (const s of scenes) byId[s.id] = s;
  /** Build a scene into a fresh world configuration. */
  function build(id, w, ctx) { const s = byId[id]; const out = s.build(w, ctx || {}) || {}; out.id = id; out.name = s.name; out.params = s.params || []; return out; }
  return { list: scenes, byId, build, ragdoll, terrain };
});
