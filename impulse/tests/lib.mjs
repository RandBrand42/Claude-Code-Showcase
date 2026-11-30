// Shared helpers for the Impulse tests (not itself a test: the runner only picks *.test.mjs).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export const U = require('../js/util.js');
export const G = require('../js/geometry.js');
export const S = require('../js/shapes.js');
export const T = require('../js/tree.js');
export const GJK = require('../js/gjk.js');
export const C = require('../js/collide.js');
export const J = require('../js/joints.js');
export const W = require('../js/world.js');
export const { World, Body } = W;

export function harness(title) {
  let pass = 0, fail = 0; const t0 = Date.now();
  const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail !== undefined ? '  ' + detail : '')); } };
  const done = () => { console.log(`${title}: ${pass} checks passed, ${fail} failed (${((Date.now() - t0) / 1000).toFixed(1)}s)`); process.exit(fail ? 1 : 0); };
  return { check, done, info: (s) => console.log('  ' + s) };
}
export const DT = 1 / 60;
export const near = (a, b, tol) => Math.abs(a - b) <= tol;
export const rel = (a, b) => Math.abs(a - b) / Math.max(1e-12, Math.abs(b));

/** World with a wide static floor whose top surface is y = 0. */
export function floorWorld(opts, friction) {
  const w = new World(opts);
  const f = w.createBody({ type: 'static', x: 0, y: -0.5 });
  f.attach(S.box(200, 0.5), { friction: friction === undefined ? 0.6 : friction });
  return { w, floor: f };
}
export function run(w, seconds, dt) { dt = dt || DT; const n = Math.round(seconds / dt); for (let i = 0; i < n; i++) w.step(dt); }
