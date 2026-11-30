// Broadphase: the dynamic AABB tree + pair manager must report exactly the brute-force O(n^2) set of overlapping fat AABBs, every step.
import { World, S, T, U, harness, DT } from './lib.mjs';
const { check, done, info } = harness('broadphase');
const rng = U.makeRng(4242);

// ---------------------------------------------------------------- 1. raw BroadPhase: random create / move / destroy
{
  let scenes = 0, compared = 0, mismatches = 0, eventMismatch = 0, treeErrors = 0, maxHeight = 0, maxBalance = 0, worstRatio = 0;
  for (let sc = 0; sc < 500; sc++) {
    scenes++;
    const bp = new T.BroadPhase((a, b) => (a.g === b.g && a.g !== 0 ? a.g > 0 : true));
    const live = new Map();   // proxy -> { tight:[...], g }
    const events = new Set();
    const onAdd = (a, b, k) => events.add(k), onRemove = (a, b, k) => { if (!events.delete(k)) eventMismatch++; };
    const mk = () => { const x = rng.range(-20, 20), y = rng.range(-20, 20), w = rng.range(0.1, 3), h = rng.range(0.1, 3); return [x, y, x + w, y + h]; };
    const N = rng.int(10, 90);
    for (let i = 0; i < N; i++) { const t = mk(), d = { g: rng() < 0.2 ? (rng() < 0.5 ? 1 : -1) : 0, id: i }; live.set(bp.createProxy(t, d), { tight: t, d }); }
    for (let step = 0; step < 8; step++) {
      // move about a third of the proxies, destroy a few, add a few
      for (const [id, o] of [...live]) {
        const r = rng();
        if (r < 0.33) { const dx = rng.range(-2, 2), dy = rng.range(-2, 2), t = o.tight; o.tight = [t[0] + dx, t[1] + dy, t[2] + dx, t[3] + dy]; bp.moveProxy(id, o.tight, dx, dy); }
        else if (r < 0.37) { bp.destroyProxy(id, onRemove); live.delete(id); }
      }
      for (let i = 0; i < rng.int(0, 4); i++) { const t = mk(), d = { g: 0, id: 1000 + step * 10 + i }; live.set(bp.createProxy(t, d), { tight: t, d }); }
      bp.updatePairs(onAdd, onRemove);
      // brute force over the fat AABBs actually stored in the tree
      const tr = bp.tree, ids = [...live.keys()].sort((a, b) => a - b), expect = new Set();
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i], b = ids[j];
        if (tr.minX[a] > tr.maxX[b] || tr.maxX[a] < tr.minX[b] || tr.minY[a] > tr.maxY[b] || tr.maxY[a] < tr.minY[b]) continue;
        if (!bp.shouldCollide(tr.data[a], tr.data[b])) continue;
        expect.add(T.pairKey(a, b));
      }
      const got = new Set(bp.pairs.keys());
      compared++;
      let ok = got.size === expect.size; if (ok) for (const k of expect) if (!got.has(k)) { ok = false; break; }
      if (!ok) mismatches++;
      // the event stream must describe the same set
      if (events.size !== got.size) eventMismatch++; else for (const k of got) if (!events.has(k)) { eventMismatch++; break; }
      // every tight AABB is inside its fat AABB
      for (const [id, o] of live) { if (!(tr.minX[id] <= o.tight[0] + 1e-12 && tr.minY[id] <= o.tight[1] + 1e-12 && tr.maxX[id] >= o.tight[2] - 1e-12 && tr.maxY[id] >= o.tight[3] - 1e-12)) treeErrors++; }
      try { const leaves = tr.validate(); if (leaves !== live.size && !(live.size === 0 && leaves === true)) treeErrors++; } catch (e) { treeErrors++; console.log('tree invalid:', e); }
      maxHeight = Math.max(maxHeight, tr.getHeight()); maxBalance = Math.max(maxBalance, tr.getMaxBalance());
      if (live.size > 8) worstRatio = Math.max(worstRatio, tr.getHeight() / Math.log2(live.size));
    }
  }
  check(mismatches === 0, `tree pair set equals brute force on ${scenes} random scenes x 8 steps (${compared} comparisons, ${mismatches} mismatches)`);
  check(eventMismatch === 0, 'begin / end pair events reproduce the pair set exactly');
  check(treeErrors === 0, 'tree structure valid after every step (parent links, heights, balance, AABB containment, fat AABB contains tight AABB)');
  check(maxBalance <= 1, `AVL-style balance: no node differs by more than 1 in child height (max ${maxBalance})`);
  info(`raw broadphase: ${compared} comparisons, max tree height ${maxHeight}, worst height / log2(n) = ${worstRatio.toFixed(2)}`);
}

// ---------------------------------------------------------------- 2. whole worlds: the contact set follows the fat AABBs, and no overlap is ever missed
{
  let worlds = 0, compared = 0, mismatches = 0, missed = 0, contained = 0, treeErrors = 0, sleepingPairs = 0, totalPairs = 0;
  for (let sc = 0; sc < 500; sc++) {
    worlds++;
    const w = new World({ gravity: { x: 0, y: -10 }, settings: { sleeping: sc % 3 === 0 } });
    const floor = w.createBody({ type: 'static', y: -0.5 }); floor.attach(S.box(15, 0.5));
    for (const sx of [-1, 1]) w.createBody({ type: 'static', x: sx * 15 }).attach(S.box(0.5, 20));
    const N = rng.int(8, 45);
    for (let i = 0; i < N; i++) {
      const b = w.createBody({ x: rng.range(-12, 12), y: rng.range(0.5, 14), angle: rng() * 6.28, vx: rng.range(-4, 4), vy: rng.range(-4, 4), w: rng.range(-3, 3) });
      const k = rng();
      const grp = rng() < 0.15 ? -1 : 0;
      if (k < 0.3) b.attach(S.circle(rng.range(0.2, 0.7)), { group: grp });
      else if (k < 0.7) b.attach(S.box(rng.range(0.2, 0.8), rng.range(0.2, 0.8)), { group: grp, mask: rng() < 0.1 ? 0xfffe : 0xffff });
      else if (k < 0.85) b.attach(S.capsule(-0.4, 0, 0.4, 0, rng.range(0.1, 0.3)), { group: grp });
      else { b.attach(S.box(0.3, 0.3, -0.4, 0)); b.attach(S.circle(0.3, 0.4, 0)); }    // compound
      if (rng() < 0.1) b.attach(S.circle(0.5), { sensor: true });
    }
    // a few joints so that connected bodies must not collide
    const bodies = w.bodies.filter((b) => b.type === 2);
    for (let j = 0; j < 4 && bodies.length > 3; j++) { const a = rng.pick(bodies), b = rng.pick(bodies); if (a !== b) w.createJoint('distance', a, b, { anchorA: { x: a.x, y: a.y }, anchorB: { x: b.x, y: b.y }, length: 1.5, frequencyHz: 2, dampingRatio: 0.5 }); }
    const shapes = []; for (const b of w.bodies) for (const sh of b.shapes) shapes.push(sh);
    for (let step = 0; step < 24; step++) {
      w.step(DT);
      const tr = w.bp.tree, expect = new Set(), a2 = [0, 0, 0, 0];
      for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) {
        const A = shapes[i], B = shapes[j], pa = A.proxy, pb = B.proxy;
        if (tr.minX[pa] > tr.maxX[pb] || tr.maxX[pa] < tr.minX[pb] || tr.minY[pa] > tr.maxY[pb] || tr.maxY[pa] < tr.minY[pb]) continue;
        if (!w._shouldCollide(A, B)) continue;
        expect.add(A.id < B.id ? A.id * 67108864 + B.id : B.id * 67108864 + A.id);
      }
      const got = new Set(); for (const c of w.contactMap.values()) got.add(c.key);
      compared++;
      let ok = got.size === expect.size; if (ok) for (const k of expect) if (!got.has(k)) { ok = false; break; }
      if (!ok) { mismatches++; if (mismatches < 4) { const miss = [...expect].filter((k) => !got.has(k)), extra = [...got].filter((k) => !expect.has(k)); console.log('world mismatch step', step, 'missing', miss.map((k) => [Math.floor(k / 67108864), k % 67108864]), 'extra', extra.map((k) => [Math.floor(k / 67108864), k % 67108864])); } }
      totalPairs += expect.size;
      // completeness: every pair whose *tight* AABBs overlap (and may collide) is in the set
      for (let i = 0; i < shapes.length; i++) {
        const A = shapes[i]; A.computeAABB(A.body.xf, a2);
        if (!(tr.minX[A.proxy] <= a2[0] + 1e-9 && tr.minY[A.proxy] <= a2[1] + 1e-9 && tr.maxX[A.proxy] >= a2[2] - 1e-9 && tr.maxY[A.proxy] >= a2[3] - 1e-9)) contained++;
      }
      for (const c of w.contactMap.values()) if (!c.bodyA.awake && !c.bodyB.awake && c.bodyA.type !== 0 && c.bodyB.type !== 0) sleepingPairs++;
      try { tr.validate(); } catch (e) { treeErrors++; }
      void missed;
    }
    // a brute-force check of tight overlaps against the final contact set
    const tight = (sh) => { const a = [0, 0, 0, 0]; sh.computeAABB(sh.body.xf, a); return a; };
    for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) {
      const A = shapes[i], B = shapes[j]; if (!w._shouldCollide(A, B)) continue;
      const a = tight(A), b = tight(B);
      if (a[0] > b[2] || a[2] < b[0] || a[1] > b[3] || a[3] < b[1]) continue;
      const k = A.id < B.id ? A.id * 67108864 + B.id : B.id * 67108864 + A.id;
      if (![...w.contactMap.values()].some((c) => c.key === k)) missed++;
    }
  }
  check(mismatches === 0, `world contact set equals brute force over fat AABBs on ${worlds} random worlds x 24 steps (${compared} comparisons, ${mismatches} mismatches)`);
  check(missed === 0, `every pair with overlapping tight AABBs has a contact (missed ${missed})`);
  check(contained === 0, `fat AABB contains the tight AABB of every shape, every step (${contained} violations)`);
  check(treeErrors === 0, 'tree valid in every world, every step');
  info(`worlds: ${compared} comparisons, ${(totalPairs / compared).toFixed(0)} pairs on average, ${sleepingPairs} sleeping-pair observations`);
}
// ---------------------------------------------------------------- 3. long runs with sleeping: pairs of sleeping bodies stay in the set, waking re-activates them
{
  let mism = 0, sleepObs = 0, comps = 0, woke = 0;
  for (let sc = 0; sc < 40; sc++) {
    const w = new World({ gravity: { x: 0, y: -10 } });
    w.createBody({ type: 'static', y: -0.5 }).attach(S.box(12, 0.5));
    for (const sx of [-1, 1]) w.createBody({ type: 'static', x: sx * 12 }).attach(S.box(0.5, 20));
    for (let i = 0; i < rng.int(10, 30); i++) { const b = w.createBody({ x: rng.range(-9, 9), y: rng.range(0.5, 8), angle: rng() * 6 }); if (rng() < 0.5) b.attach(S.box(rng.range(0.3, 0.6), rng.range(0.3, 0.6))); else b.attach(S.circle(rng.range(0.25, 0.5))); }
    const shapes = []; for (const b of w.bodies) for (const sh of b.shapes) shapes.push(sh);
    for (let step = 0; step < 420; step++) {
      if (step === 360) { const d = w.bodies.filter((b) => b.type === 2); const b = d[sc % d.length]; w.wakeBody(b); b.applyImpulse(0, 8 * b.mass); }
      w.step(DT);
      if (step % 15 !== 0 && step < 355) continue;
      const tr = w.bp.tree, expect = new Set();
      for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) {
        const A = shapes[i], B = shapes[j], pa = A.proxy, pb = B.proxy;
        if (tr.minX[pa] > tr.maxX[pb] || tr.maxX[pa] < tr.minX[pb] || tr.minY[pa] > tr.maxY[pb] || tr.maxY[pa] < tr.minY[pb]) continue;
        if (w._shouldCollide(A, B)) expect.add(A.id < B.id ? A.id * 67108864 + B.id : B.id * 67108864 + A.id);
      }
      const got = new Set(); for (const c of w.contactMap.values()) got.add(c.key);
      comps++; let ok = got.size === expect.size; if (ok) for (const k of expect) if (!got.has(k)) { ok = false; break; }
      if (!ok) mism++;
      for (const c of w.contactMap.values()) if (!c.bodyA.awake && !c.bodyB.awake && c.bodyA.type !== 0 && c.bodyB.type !== 0) sleepObs++;
      if (step >= 360 && w.bodies.some((b) => b.type === 2 && b.awake)) woke++;
    }
  }
  check(mism === 0, `long runs (420 steps, sleeping on): pair set equals brute force in ${comps} comparisons (${sleepObs} observations of sleeping-sleeping pairs kept in the set)`);
  check(sleepObs > 1000 && woke > 20, `the long runs did reach sleep (${sleepObs}) and were woken again (${woke})`);
}
done();
