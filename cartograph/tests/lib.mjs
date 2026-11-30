// Shared helpers for the Cartograph tests (not itself a test: the runner only picks *.test.mjs).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export const U = require('../js/util.js');
export const CityGen = require('../js/citygen.js');
export const Graph = require('../js/graph.js');
export const CH = require('../js/ch.js');
export const Sim = require('../js/sim.js');
export const Iso = require('../js/isochrone.js');
export const Dir = require('../js/directions.js');
export const Build = require('../js/build.js');

export const SEEDS = [11, 2024, 77];
export function harness(title) {
  let pass = 0, fail = 0; const t0 = Date.now();
  const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail !== undefined ? '  ' + detail : '')); } };
  const done = () => { console.log(`${title}: ${pass} checks passed, ${fail} failed (${((Date.now() - t0) / 1000).toFixed(1)}s)`); process.exit(fail ? 1 : 0); };
  return { check, done, info: (s) => console.log('  ' + s) };
}
/** Full build for a seed: city, routing graph, classic CH and a customised hierarchy ready on free-flow weights. */
export function world(seed) {
  const R = Build.run(seed, {});
  const g = Graph.build(R.city);
  CH.customise(R.cch, g, g.w);
  return { city: R.city, g, ch: R.ch, cch: R.cch, timings: R.timings };
}
export const rel = (a, b) => Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(a), Math.abs(b));
