// Robustness fuzz: 2,000 random scenes (shapes, stacks, joints, mass ratios up to 1000:1, speeds up to 30 m/s), 240 to 400 steps each.
import { U, harness, DT } from './lib.mjs';
import { randomScene, jointError } from './randscene.mjs';
const { check, done, info } = harness('fuzz');
const SCENES = 2000;

const pctl = (a, p) => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.floor(p * b.length))] : 0; };
let nonFinite = 0, scenes = 0, steps = 0, jointsTotal = 0, jointsOk = 0, worstJoint = 0, worstJointSeed = 0, ccdHits = 0, slept = 0, sleepyScenes = 0;
const penRatio = [], penNormal = [], penExtreme = [], penFinal = [], energyRatio = [], energyBaum = [];
const jointTypes = {};

for (let s = 1; s <= SCENES; s++) {
  const extreme = s % 2 === 0, spaced = s % 4 < 2, passive = s % 3 === 0, seed = s * 7919;
  const { w, info: si } = randomScene(seed, { extreme, spaced, passive });
  const nsteps = 240 + (s % 5) * 40;
  const hasSpring = si.springs || si.motors;
  const e0 = w.measure().e; let mass = 0; for (const b of w.bodies) if (b.type === 2) mass += b.mass;
  let maxPen = 0, bad = false, eMax = -Infinity, vTop = 0;
  const jmax = new Map();
  for (let i = 0; i < nsteps; i++) {
    w.step(DT); steps++;
    for (const b of w.bodies) if (!Number.isFinite(b.x + b.y + b.a + b.vx + b.vy + b.w + b.sleepTime)) { bad = true; break; }
    if (!bad && i % 20 === 0) { const tmp = new Float64Array(8); for (const j of w.joints) { j.saveState(tmp, 0); for (let k = 0; k < 8; k++) if (!Number.isFinite(tmp[k])) bad = true; } for (const c of w.contactMap.values()) for (let k = 0; k < c.m.n; k++) if (!Number.isFinite(c.m.pts[k].nI + c.m.pts[k].tI + c.m.pts[k].sep + c.m.pts[k].x + c.m.pts[k].y)) bad = true; }
    if (bad) { nonFinite++; console.log('non-finite state in scene seed ' + seed + ' step ' + i); break; }
    for (const b of w.bodies) if (b.type === 2) { const v = Math.abs(b.vx) + Math.abs(b.vy); if (v > vTop) vTop = v; }
    if (i % 6 === 0) {
      if (spaced) maxPen = Math.max(maxPen, w.maxPenetration());
      for (const j of w.joints) jmax.set(j, Math.max(jmax.get(j) || 0, jointError(j)));
    }
    if (passive && spaced && !hasSpring) eMax = Math.max(eMax, w.measure().e - e0);
    ccdHits += w.lastCcd.length;
  }
  scenes++;
  if (spaced) { (extreme ? penExtreme : penNormal).push(maxPen); penRatio.push(maxPen / (2 * vTop * DT + 0.1)); } else penFinal.push(w.maxPenetration());
  for (const [j, e] of jmax) { jointsTotal++; jointTypes[j.type] = (jointTypes[j.type] || 0) + 1; if (e <= 1) jointsOk++; if (e > worstJoint) { worstJoint = e; worstJointSeed = seed; } }
  if (eMax > -Infinity) { const ratio = eMax / (Math.abs(e0) + mass * 10); (w.settings.positionCorrection === 'split' ? energyRatio : energyBaum).push(ratio); }
  if (w.bodies.some((b) => b.type === 2 && !b.awake)) sleepyScenes++;
  for (const b of w.bodies) if (b.type === 2 && !b.awake) slept++;
}

check(nonFinite === 0, `no NaN or Infinity in ${scenes} scenes / ${steps} steps (bodies, joint impulses, contact impulses and points; ${nonFinite} failures)`);
check(pctl(penRatio, 1) < 1.3, `penetration is bounded by one step of closing motion: max penetration / (2 v_max dt + 0.1 m) is at most ${pctl(penRatio, 1).toFixed(2)} over ${penRatio.length} scenes (bound 1.3)`);
check(pctl(penNormal, 1) < 1.6 && pctl(penExtreme, 1) < 1.6, `absolute penetration over all ${penRatio.length} scenes: ordinary worst ${pctl(penNormal, 1).toFixed(3)} m, extreme worst ${pctl(penExtreme, 1).toFixed(3)} m (bound 1.6 m: bodies are 0.2 to 1.6 m across, falls reach 17 m/s and shots 30 m/s, so a closing speed of 60 m/s covers 1 m in one step)`);
check(pctl(penFinal, 1) < 1.0, `bodies spawned overlapping are pushed apart: penetration after the run, worst ${pctl(penFinal, 1).toFixed(3)} m over ${penFinal.length} scenes (bound 1.0 m)`);
check(worstJoint < 40, `no joint ever diverges: worst anchor / length error ${worstJoint.toFixed(2)} m (scene seed ${worstJointSeed}) over ${jointsTotal} joints (bound 40 m)`);
check(jointsOk / jointsTotal > 0.96, `${(jointsOk / jointsTotal * 100).toFixed(1)}% of joints stay within 1 m of their constraint for the whole run (bound 96%)`);
check(energyRatio.length > 100 && pctl(energyRatio, 1) < 0.05, `passive scenes (position correction: split impulse): energy never rises by more than 5% of |E0| + m g (1 m): worst ${(pctl(energyRatio, 1) * 100).toFixed(2)}% over ${energyRatio.length} scenes`);
info(`joint error: worst ${worstJoint.toFixed(2)} m (seed ${worstJointSeed}), ${(jointsOk / jointsTotal * 100).toFixed(1)}% of ${jointsTotal} joints never exceeded 1 m`);
info(`${scenes} scenes, ${steps} steps, ${jointsTotal} joints by type ${JSON.stringify(jointTypes)}`);
info(`max penetration / (2 v_max dt + 0.1 m): median ${pctl(penRatio, 0.5).toFixed(2)}, p99 ${pctl(penRatio, 0.99).toFixed(2)}, max ${pctl(penRatio, 1).toFixed(2)}`);
info(`penetration (spaced scenes) p50 / p99 / max: ordinary ${pctl(penNormal, 0.5).toFixed(3)} / ${pctl(penNormal, 0.99).toFixed(3)} / ${pctl(penNormal, 1).toFixed(3)} m, extreme ${pctl(penExtreme, 0.5).toFixed(3)} / ${pctl(penExtreme, 0.99).toFixed(3)} / ${pctl(penExtreme, 1).toFixed(3)} m`);
info(`energy rise vs |E0| + m g: split impulse median ${(pctl(energyRatio, 0.5) * 100).toFixed(3)}%, p99 ${(pctl(energyRatio, 0.99) * 100).toFixed(3)}%; Baumgarte (injects energy by construction, not asserted) median ${(pctl(energyBaum, 0.5) * 100).toFixed(3)}%, max ${(pctl(energyBaum, 1) * 100).toFixed(2)}%`);
info(`CCD clamps ${ccdHits}; scenes in which something slept ${sleepyScenes}; sleeping bodies at the end ${slept}`);
void U;
done();
