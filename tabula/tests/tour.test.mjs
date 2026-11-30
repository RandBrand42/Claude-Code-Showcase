// The 12 guided-tour queries all run on the seeded dataset, return rows, produce the plan feature the tour text points at, and finish quickly.
import { createRequire } from 'node:module';
import { harness } from './lib.mjs';
const require = createRequire(import.meta.url);
const { Engine } = require('../js/engine.js'); const Seed = require('../js/seed.js'); const Tour = require('../js/tour.js'); const Ex = require('../js/explain.js');
const { check, done, info } = harness('tour');
const e = Engine.create({ poolSize: 256 }); Seed.build(e, {}); const s = e.session(); s.analyze = true;
check(Tour.length === 12, 'the tour has 12 queries');
for (const [i, q] of Tour.entries()) {
  const t0 = performance.now(); let r, err = null; try { r = s.execute(q.sql)[0]; } catch (x) { err = x; }
  const ms = performance.now() - t0;
  check(!err, `tour ${i + 1} "${q.title}" runs`, err && err.message);
  if (err) continue;
  check(r.rows.length > 0, `tour ${i + 1} returns rows`, r.rows.length);
  const txt = Ex.text(r.planTree, true).join('\n'); check(q.expect.test(txt), `tour ${i + 1} plan shows ${q.expect}`, txt.split('\n').slice(0, 3).join(' | '));
  check(ms < 2500, `tour ${i + 1} takes under 2.5 s`, ms.toFixed(0));
  info(`${String(i + 1).padStart(2)}. ${q.title.padEnd(52)} ${String(r.rows.length).padStart(5)} rows  ${ms.toFixed(0).padStart(4)} ms`);
}
{ const r = s.execute("EXPLAIN ANALYZE SELECT * FROM customers WHERE country = 'NO' AND city = 'Oslo'")[0]; const bad = Ex.errFactor(r.planTree.children[0] || r.planTree); check(bad >= 10, 'tour 12 shows an estimate that is off by >= 10x', bad.toFixed(1)); }
done();
