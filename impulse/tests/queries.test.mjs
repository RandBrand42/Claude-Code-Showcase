// Queries: ray casts, shape casts and AABB queries against brute force and against an independent sphere-tracing oracle;
// sleeping and waking; collision filtering; sensors.
import { World, S, GJK, U, harness, floorWorld, DT, run } from './lib.mjs';
const { check, done, info } = harness('queries');
const rng = U.makeRng(99);

function scene(n) {
  const w = new World({ gravity: { x: 0, y: 0 } });
  for (let i = 0; i < n; i++) {
    const b = w.createBody({ type: rng() < 0.3 ? 'static' : 'dynamic', x: rng.range(-10, 10), y: rng.range(-10, 10), angle: rng() * 6.28 });
    const k = rng();
    if (k < 0.25) b.attach(S.circle(rng.range(0.2, 1.2)));
    else if (k < 0.55) b.attach(S.box(rng.range(0.2, 1), rng.range(0.2, 1), 0, 0, 0, rng() < 0.3 ? rng.range(0.02, 0.2) : 0));
    else if (k < 0.7) b.attach(S.capsule(-rng.range(0.2, 1), 0, rng.range(0.2, 1), 0, rng.range(0.1, 0.4)));
    else if (k < 0.8) b.attach(S.edge(-rng.range(0.5, 2), 0, rng.range(0.5, 2), rng.range(-1, 1)));
    else { const pts = []; for (let j = 0; j < rng.int(3, 7); j++) { const a = rng() * 6.28, r = rng.range(0.3, 1); pts.push({ x: r * Math.cos(a), y: r * Math.sin(a) }); } try { b.attach(S.polygon(pts, rng() < 0.3 ? 0.05 : 0)); } catch (e) { b.attach(S.circle(0.4)); } }
  }
  w.step(1e-6);
  return w;
}
const allShapes = (w) => { const a = []; for (const b of w.bodies) for (const s of b.shapes) a.push(s); return a; };
const point = S.circle(0), xfp = (x, y) => ({ x, y, c: 1, s: 0 });
/** Signed distance from a point to a shape (core distance minus radius; negative inside). */
function sdist(sh, x, y) { const g = GJK.distance(sh, sh.body.xf, point, xfp(x, y), {}); if (!g.overlap) return g.dist - sh.r; const e = GJK.penetration(sh, sh.body.xf, point, xfp(x, y), {}); return -(e ? e.depth : 0) - sh.r; }
const sdAll = (shapes, x, y) => { let d = Infinity; for (const s of shapes) d = Math.min(d, sdist(s, x, y)); return d; };

// ---------------------------------------------------------------- ray casts
{
  let rays = 0, hits = 0, mismatch = 0, oracleBad = 0, onSurfaceBad = 0, normalBad = 0, worstOracle = 0, skippedInside = 0, allBad = 0;
  for (let sc = 0; sc < 300; sc++) {
    const w = scene(rng.int(8, 40)), shapes = allShapes(w);
    for (let r = 0; r < 14; r++) {
      const x1 = rng.range(-14, 14), y1 = rng.range(-14, 14), a = rng() * 6.28, L = rng.range(3, 25);
      const x2 = x1 + L * Math.cos(a), y2 = y1 + L * Math.sin(a);
      if (sdAll(shapes, x1, y1) < 1e-3) { skippedInside++; continue; }       // a ray that starts inside reports no hit; keep origins outside
      rays++;
      const h = w.rayCast(x1, y1, x2, y2);
      // brute force: every shape, keep the closest
      let best = null; const tmp = {};
      for (const s of shapes) if (s.rayCast(s.body.xf, x1, y1, x2, y2, 1, tmp) && (!best || tmp.fraction < best.fraction)) best = { shape: s, fraction: tmp.fraction, nx: tmp.nx, ny: tmp.ny };
      if (!!h !== !!best || (h && (h.shape !== best.shape || Math.abs(h.fraction - best.fraction) > 1e-12))) { mismatch++; continue; }
      // independent oracle: sphere tracing against the exact distance field (GJK) - the first point where the distance reaches 0
      let t = 0, hit = false;
      for (let i = 0; i < 400; i++) { const d = sdAll(shapes, x1 + t * (x2 - x1), y1 + t * (y2 - y1)); if (d < 1e-7) { hit = true; break; } t += d / L; if (t > 1) break; }
      if (hit !== !!h) { oracleBad++; if (oracleBad < 4) console.log('oracle disagrees', hit, !!h, t, h && h.fraction); continue; }
      if (h) {
        hits++;
        worstOracle = Math.max(worstOracle, Math.abs(t - h.fraction) * L);
        if (Math.abs(t - h.fraction) * L > 1e-5) oracleBad++;
        const d = sdist(h.shape, h.x, h.y); if (Math.abs(d) > 1e-6) onSurfaceBad++;
        if (Math.abs(Math.hypot(h.nx, h.ny) - 1) > 1e-9 || (h.nx * (x2 - x1) + h.ny * (y2 - y1) > 1e-9 && h.shape.type !== 'edge')) normalBad++;
      }
      // all-hits version: first element is the closest hit and the list is sorted
      const all = w.rayCastAll(x1, y1, x2, y2);
      if ((all.length > 0) !== !!h || (h && (all[0].shape !== h.shape)) || all.some((q, i) => i > 0 && q.fraction < all[i - 1].fraction)) allBad++;
    }
  }
  check(mismatch === 0, `tree ray cast equals the brute-force closest hit on ${rays} random rays in 300 scenes (${mismatch} mismatches)`);
  check(oracleBad === 0, `ray cast agrees with sphere tracing on the exact distance field: ${hits} hits within ${worstOracle.toExponential(1)} m (bound 1e-5), ${rays - hits} clean misses agree`);
  check(onSurfaceBad === 0, `every hit point lies on the shape's surface to 1e-6 m (${onSurfaceBad} off)`);
  check(normalBad === 0, `hit normals are unit and face the ray origin (${normalBad} bad)`);
  check(allBad === 0, 'rayCastAll: sorted, and its first hit is the closest hit');
  info(`${rays} rays (${skippedInside} skipped for starting inside a shape), ${hits} hits`);
}

// ---------------------------------------------------------------- shape casts
{
  let casts = 0, hits = 0, mismatch = 0, contactBad = 0, earlyBad = 0, worstGap = 0;
  const tmp = {};
  for (let sc = 0; sc < 200; sc++) {
    const w = scene(rng.int(8, 30)), shapes = allShapes(w);
    for (let r = 0; r < 8; r++) {
      const kind = rng.int(0, 2), sh = kind === 0 ? S.circle(rng.range(0.1, 0.5)) : kind === 1 ? S.box(rng.range(0.1, 0.5), rng.range(0.1, 0.5)) : S.capsule(-0.3, 0, 0.3, 0, 0.1);
      const xf = { x: rng.range(-12, 12), y: rng.range(-12, 12), c: 1, s: 0 }; const ang = rng() * 6.28; xf.c = Math.cos(ang); xf.s = Math.sin(ang);
      const a = rng() * 6.28, L = rng.range(2, 20), tx = L * Math.cos(a), ty = L * Math.sin(a);
      // start separated from everything
      let startOk = true; for (const s of shapes) { const g = GJK.distance(sh, xf, s, s.body.xf, {}); if (g.overlap || g.dist - sh.r - s.r < 0.02) { startOk = false; break; } }
      if (!startOk) continue;
      casts++;
      const h = w.shapeCast(sh, xf, tx, ty);
      let best = null;
      const ang0 = Math.atan2(xf.s, xf.c); let rmax = 0; for (let i = 0; i < sh.n; i++) rmax = Math.max(rmax, Math.hypot(sh.x[i], sh.y[i]));
      const swA = GJK.makeSweep(xf.x, xf.y, ang0, xf.x + tx, xf.y + ty, ang0, 0, 0, rmax);
      for (const s of shapes) { const O = s.body, swO = GJK.makeSweep(O.cx, O.cy, O.a, O.cx, O.cy, O.a, O.lcx, O.lcy, O.rmax); GJK.timeOfImpact(sh, swA, s, swO, 0, 1, tmp); if (tmp.state === 'hit' && (!best || tmp.t < best.t)) best = { shape: s, t: tmp.t }; }
      if (!!h !== !!best || (h && Math.abs(h.fraction - best.t) > 1e-12)) { mismatch++; continue; }
      if (!h) continue;
      hits++;
      // at the hit fraction the swept shape touches the hit shape (separation about 0), and it is separated from everything before it
      const at = (f) => ({ x: xf.x + f * tx, y: xf.y + f * ty, c: xf.c, s: xf.s });
      const gh = GJK.distance(sh, at(h.fraction), h.shape, h.shape.body.xf, {}); let gap; if (gh.overlap) { const e = GJK.penetration(sh, at(h.fraction), h.shape, h.shape.body.xf, {}); gap = -(e ? e.depth : 0) - sh.r - h.shape.r; } else gap = gh.dist - sh.r - h.shape.r;
      worstGap = Math.max(worstGap, Math.abs(gap)); if (Math.abs(gap) > 2 * U.LINEAR_SLOP * 0.25 + 1e-9) contactBad++;
      for (let f = 0; f < h.fraction - 1e-3; f += Math.max(0.01, h.fraction / 40)) for (const s of shapes) { const g = GJK.distance(sh, at(f), s, s.body.xf, {}); if (g.overlap || g.dist - sh.r - s.r < -1e-6) { earlyBad++; break; } }
    }
  }
  check(mismatch === 0, `tree shape cast equals the brute-force first time of impact on ${casts} random casts (${mismatch} mismatches)`);
  check(contactBad === 0, `at the reported fraction the shapes touch: worst gap ${worstGap.toExponential(1)} m over ${hits} hits (bound 0.25 slop = 1.25e-3 m)`);
  check(earlyBad === 0, `the swept shape is clear of every shape before the hit (sampled along the path; ${earlyBad} violations)`);
}

// ---------------------------------------------------------------- AABB and point queries
{
  let bad = 0, n = 0, pbad = 0;
  for (let sc = 0; sc < 200; sc++) {
    const w = scene(rng.int(5, 40)), shapes = allShapes(w), a = [0, 0, 0, 0];
    for (let q = 0; q < 6; q++) {
      const x = rng.range(-12, 12), y = rng.range(-12, 12), hw = rng.range(0.1, 5), hh = rng.range(0.1, 5);
      const got = new Set(); w.queryAABB(x - hw, y - hh, x + hw, y + hh, (s) => { got.add(s.id); });
      const exp = new Set(); for (const s of shapes) { s.computeAABB(s.body.xf, a); if (!(a[0] > x + hw || a[2] < x - hw || a[1] > y + hh || a[3] < y - hh)) exp.add(s.id); }
      n++; if (got.size !== exp.size || [...exp].some((i) => !got.has(i))) bad++;
      const pts = w.queryPoint(x, y), expP = shapes.filter((s) => s.testPoint(s.body.xf, x, y)).map((s) => s.id).sort((u, v) => v - u);
      if (pts.length !== expP.length || pts.some((s, i) => s.id !== expP[i])) pbad++;
    }
  }
  check(bad === 0, `AABB queries equal brute force over tight AABBs (${n} queries, ${bad} mismatches)`);
  check(pbad === 0, `point queries equal brute force (${pbad} mismatches)`);
}

// ---------------------------------------------------------------- sleeping and waking
{
  const { w } = floorWorld();
  const stack = []; for (let i = 0; i < 5; i++) { const b = w.createBody({ x: 0, y: 0.5 + i }); b.attach(S.box(0.5, 0.5)); stack.push(b); }
  const far = w.createBody({ x: 20, y: 0.5 }); far.attach(S.box(0.5, 0.5));
  run(w, 3);
  check(stack.every((b) => !b.awake) && !far.awake, 'resting stack and a separate box fall asleep after about 0.5 s of stillness');
  const y0 = stack.map((b) => b.y);
  run(w, 2);
  check(stack.every((b, i) => b.y === y0[i]) && w.stats.awake === 0, 'sleeping bodies do not move and cost nothing (0 awake bodies, positions bit-identical for 2 s)');
  // a ball that falls well away does not wake the stack, one that lands on it wakes the island
  const ball1 = w.createBody({ x: 8, y: 6 }); ball1.attach(S.circle(0.3), { density: 1 });
  run(w, 1.2);
  check(stack.every((b) => !b.awake), 'a ball bouncing on the ground 8 m away does not wake the stack');
  const ball2 = w.createBody({ x: 0.02, y: 7 }); ball2.attach(S.box(0.4, 0.4), { density: 3 });
  let wokeAt = -1;
  for (let i = 0; i < 240 && wokeAt < 0; i++) { w.step(DT); if (stack.some((b) => b.awake)) wokeAt = i; }
  check(wokeAt > 0 && stack.every((b) => b.awake), `a ball landing on the top box wakes the whole stack (all 5 awake at step ${wokeAt})`);
  check(!far.awake, 'and leaves the far box asleep');
  run(w, 10);
  check(stack.every((b) => !b.awake) && !ball2.awake, `the island falls asleep again once it settles (stack asleep: ${stack.filter((b) => !b.awake).length} of 5, dropped box asleep: ${!ball2.awake})`);
  // joints carry the wake-up
  const w2 = new World({ gravity: { x: 0, y: -10 } });
  const g = w2.createBody({ type: 'static', y: -0.5 }); g.attach(S.box(30, 0.5));
  const a = w2.createBody({ x: 0, y: 0.5 }), b = w2.createBody({ x: 3, y: 0.5 }); a.attach(S.box(0.5, 0.5)); b.attach(S.box(0.5, 0.5));
  w2.createJoint('distance', a, b, { anchorA: { x: 0, y: 0.5 }, anchorB: { x: 3, y: 0.5 }, length: 3 });
  run(w2, 2); const both = !a.awake && !b.awake;
  const ball = w2.createBody({ x: 0, y: 5 }); ball.attach(S.circle(0.3), { density: 2 });
  run(w2, 1.0);
  check(both && a.awake && b.awake, `a ball landing on one body of a jointed pair wakes its partner too (both asleep before: ${both}; both awake after: ${a.awake && b.awake})`);
}

// ---------------------------------------------------------------- filtering and sensors
{
  const mk = (catA, maskA, groupA, catB, maskB, groupB) => {
    const w = new World({ gravity: { x: 0, y: -10 } });
    const g = w.createBody({ type: 'static', y: -0.5 }); g.attach(S.box(10, 0.5), { category: 1, mask: 0xffff });
    const a = w.createBody({ x: 0, y: 0.5 }); a.attach(S.box(0.5, 0.5), { category: catA, mask: maskA, group: groupA });
    const b = w.createBody({ x: 0, y: 2.5 }); b.attach(S.box(0.5, 0.5), { category: catB, mask: maskB, group: groupB });
    run(w, 3); return { a, b };
  };
  let r = mk(2, 0xffff, 0, 4, 0xffff, 0);
  check(r.b.y > 1.4, 'default masks: boxes collide and stack');
  r = mk(2, 0xfffb, 0, 4, 0xffff, 0);         // a refuses category 4
  check(r.b.y < 0.6, 'mask: A does not collide with category 4, so B falls through A down to the floor');
  r = mk(2, 0xffff, -3, 4, 0xffff, -3);
  check(r.b.y < 0.6, 'negative group: same negative group never collide');
  r = mk(2, 0x0001, 5, 4, 0x0001, 5);        // masks accept only the floor, but both share positive group 5
  check(r.b.y > 1.4, 'positive group: same positive group always collide, even when the masks refuse each other');
  // sensor
  const w = new World({ gravity: { x: 0, y: -10 } });
  const zone = w.createBody({ type: 'static', x: 0, y: 2 }); const sensor = zone.attach(S.box(2, 1), { sensor: true });
  const ball = w.createBody({ x: 0, y: 6 }); ball.attach(S.circle(0.3), { restitution: 0 });
  const ev = []; w.onBegin = (s, o) => ev.push('begin'); w.onEnd = (s, o) => ev.push('end');
  const floor = w.createBody({ type: 'static', y: -0.5 }); floor.attach(S.box(10, 0.5));
  let maxCount = 0; for (let i = 0; i < 180; i++) { w.step(DT); maxCount = Math.max(maxCount, sensor.sensorCount); }
  check(ev[0] === 'begin' && ev[1] === 'end' && ev.length === 2, `a sensor reports begin then end as a ball falls through it (${ev.join(', ')}), without ever pushing the ball`);
  check(maxCount === 1 && sensor.sensorCount === 0, 'sensor overlap count rises to 1 and returns to 0');
  check(ball.y < 1, 'the ball passed through the sensor volume and reached the floor');
}
done();
