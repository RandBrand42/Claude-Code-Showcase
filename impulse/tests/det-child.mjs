// Child process for determinism.test.mjs: prints the world hash at fixed steps for the given scene seeds. Not a test itself.
import { DT } from './lib.mjs';
import { randomScene } from './randscene.mjs';
const out = {};
for (const a of process.argv.slice(2)) {
  const seed = +a;
  const { w } = randomScene(seed, { extreme: seed % 2 === 0 });
  const h = [];
  for (let i = 1; i <= 600; i++) { w.step(DT); if (i === 1 || i === 10 || i === 100 || i === 300 || i === 600) h.push(w.hash()); }
  out[seed] = h;
}
console.log(JSON.stringify(out));
