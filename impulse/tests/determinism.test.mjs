// Determinism: identical inputs give an identical world hash (same process, fresh process), and rewind-then-replay reproduces it.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { World, S, harness, floorWorld, DT } from './lib.mjs';
import { randomScene } from './randscene.mjs';
const { check, done, info } = harness('determinism');
const SEEDS = [3, 8, 21, 34, 55, 89, 144, 233, 377, 610, 987, 1597];

const hashesFor = (seed) => {
  const { w } = randomScene(seed, { extreme: seed % 2 === 0 });
  const h = [];
  for (let i = 1; i <= 600; i++) { w.step(DT); if (i === 1 || i === 10 || i === 100 || i === 300 || i === 600) h.push(w.hash()); }
  return h;
};

// ---- same process, twice
let same = 0;
const local = {};
for (const s of SEEDS) { const a = hashesFor(s), b = hashesFor(s); local[s] = a; if (JSON.stringify(a) === JSON.stringify(b)) same++; }
check(same === SEEDS.length, `the same scene run twice in one process gives identical hashes (${same} of ${SEEDS.length} scenes, 5 checkpoints each, 600 steps)`);
check(new Set(Object.values(local).map((h) => h[4])).size === SEEDS.length, 'different scenes give different hashes (the hash is not constant)');

// ---- fresh processes
{
  const child = fileURLToPath(new URL('./det-child.mjs', import.meta.url));
  const run = () => JSON.parse(execFileSync(process.execPath, [child, ...SEEDS.map(String)], { encoding: 'utf8', maxBuffer: 1 << 24 }));
  const c1 = run(), c2 = run();
  let match = 0; for (const s of SEEDS) if (JSON.stringify(c1[s]) === JSON.stringify(local[s]) && JSON.stringify(c2[s]) === JSON.stringify(local[s])) match++;
  check(match === SEEDS.length, `two fresh node processes reproduce the in-process hashes (${match} of ${SEEDS.length} scenes)`);
  info('sample hash of scene 144 after 600 steps: ' + local[144][4]);
}

// ---- different step grouping must not matter: step(1/60) x 2 is NOT step(1/30), but the same sequence is reproducible
{
  const a = randomScene(55, {}).w, b = randomScene(55, {}).w;
  for (let i = 0; i < 100; i++) a.step(DT);
  for (let i = 0; i < 100; i++) b.step(DT);
  check(a.hash() === b.hash(), 'two worlds built by the same code from the same seed stay identical');
  b.bodies.find((x) => x.type === 2).vx += 1e-12;
  for (let i = 0; i < 20; i++) { a.step(DT); b.step(DT); }
  check(a.hash() !== b.hash(), 'a 1e-12 m/s perturbation changes the hash (the fingerprint is bit-sensitive)');
}

// ---- rewind then replay
{
  let ok = 0, total = 0, restoredAll = 0, restoreTotal = 0;
  for (const seed of [5, 12, 40, 77, 101, 250]) {
    const { w } = randomScene(seed, {});
    const snaps = [w.saveState()], hashes = [w.hash()];
    for (let i = 0; i < 400; i++) { w.step(DT); snaps.push(w.saveState()); hashes.push(w.hash()); }
    // restore every 25th snapshot and compare the restored hash with the one recorded at that step
    for (let k = 0; k <= 400; k += 25) { w.loadState(snaps[k]); restoreTotal++; if (w.hash() === hashes[k]) restoredAll++; }
    // rewind to step 130, replay to 400, compare every step
    w.loadState(snaps[130]);
    let all = true;
    for (let i = 131; i <= 400; i++) { w.step(DT); if (w.hash() !== hashes[i]) { all = false; break; } }
    total++; if (all) ok++;
    // and again from a different point, after the previous replay
    w.loadState(snaps[7]);
    let all2 = true; for (let i = 8; i <= 300; i++) { w.step(DT); if (w.hash() !== hashes[i]) { all2 = false; break; } }
    total++; if (all2) ok++;
  }
  check(restoredAll === restoreTotal, `loadState(snapshot k) gives exactly the hash recorded at step k (${restoredAll} of ${restoreTotal} restores)`);
  check(ok === total, `rewind then replay reproduces the original hash at every step (${ok} of ${total} replays of 270 to 293 steps)`);
}
// ---- rewind across edits: bodies added and removed during the recording
{
  const { w, floor } = floorWorld({ settings: { sleeping: true } }); void floor;
  const stack = []; for (let i = 0; i < 6; i++) { const b = w.createBody({ x: 0, y: 0.5 + i * 1.0 }); b.attach(S.box(0.5, 0.5)); stack.push(b); }
  const snaps = [w.saveState()], hashes = [w.hash()], count = [w.bodies.length];
  let added = null;
  for (let i = 1; i <= 300; i++) {
    if (i === 100) { added = w.createBody({ x: 1.2, y: 6 }); added.attach(S.circle(0.4), { restitution: 0.3 }); w.createJoint('distance', stack[5], added, { anchorA: { x: 0, y: 5.5 }, anchorB: { x: 1.2, y: 6 }, frequencyHz: 3, dampingRatio: 0.3 }); }
    if (i === 180) w.destroyBody(stack[2]);
    w.step(DT); snaps.push(w.saveState()); hashes.push(w.hash()); count.push(w.bodies.length);
  }
  let good = 0, n = 0;
  for (const k of [300, 50, 99, 150, 179, 200, 120, 0, 250, 181]) { w.loadState(snaps[k]); n++; if (w.hash() === hashes[k] && w.bodies.length === count[k]) good++; }
  check(good === n, `snapshots restore across body / joint creation and deletion: body count and hash match at every probe (${good} of ${n})`);
  w.loadState(snaps[150]);
  let all = true; for (let i = 151; i <= 300; i++) { if (i === 180) w.destroyBody(stack[2]); w.step(DT); if (w.hash() !== hashes[i]) { all = false; break; } }
  check(all, 'replaying 150 to 300 with the same deletion at 180 reproduces the hash at every step');
  w.loadState(snaps[60]);
  check(!added.inWorld && w.bodies.length === count[60] && w.joints.length === 0, 'rewinding to before the body was created removes it and its joint again');
}
// ---- hash of sleeping and waking
{
  const { w } = floorWorld({ settings: { sleeping: true } });
  const b = w.createBody({ x: 0, y: 0.5 }); b.attach(S.box(0.5, 0.5));
  for (let i = 0; i < 120; i++) w.step(DT);
  check(!b.awake, 'a resting box falls asleep');
  const s0 = w.saveState(), h0 = w.hash();
  w.wakeBody(b); w.step(DT); w.loadState(s0);
  check(!b.awake && w.hash() === h0, 'restoring a snapshot taken while asleep puts the body back to sleep with the same hash');
}
done();
