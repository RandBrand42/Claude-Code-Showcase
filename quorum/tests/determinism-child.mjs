// Child process for determinism.test.mjs: prints the trace hash of a few seeded runs (to prove runs reproduce in a fresh process).
import { chaosRun } from './lib.mjs';
const out = process.argv.slice(2).map(Number).map((seed) => { const r = chaosRun(seed, {}, { noLiveness: true }); return seed + ':' + r.sim.traceHash + ':' + r.sim.digest(); });
console.log(out.join('\n'));
