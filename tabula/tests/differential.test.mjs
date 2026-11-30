// Differential testing against real SQLite (node:sqlite): thousands of random queries over random schemas with random data (NULLs,
// joins, aggregates, subqueries, CASE, LIKE, set operations, window functions, CTEs). Each query runs on SQLite and on Tabula (under a
// random optimiser configuration: forced join algorithm, optimiser off, index scans off) and the results must be identical.
import { createRequire } from 'node:module';
import { harness, rng } from './lib.mjs';
import { makeSchema, setupSql, makeQueryGen, normalise, sameRows, showRows } from './gen.mjs';
const require = createRequire(import.meta.url);
process.removeAllListeners('warning'); // node:sqlite is flagged experimental
const { DatabaseSync } = await import('node:sqlite');
const { Engine } = require('../js/engine.js');
const { check, done, info } = harness('differential');

const SCHEMAS = +(process.env.SCHEMAS || 150), PER = 36;
let executed = 0, mismatches = 0, bothErr = 0, tabulaOnlyErr = 0, sqliteOnlyErr = 0, rowsTotal = 0, nonEmpty = 0;
const cat = { join: 0, leftjoin: 0, agg: 0, subq: 0, exists: 0, window: 0, compound: 0, cte: 0, recursive: 0, like: 0, caseWhen: 0, ordered: 0 };
const used = { 'Index Scan': 0, 'Hash Join': 0, 'Merge Join': 0, 'Index Nested Loop': 0, 'Nested Loop': 0, 'Sort': 0, 'Seq Scan': 0 };
const forced = { hash: [0, 0], merge: [0, 0], nl: [0, 0], inl: [0, 0] }; const forcedLabel = { hash: 'Hash', merge: 'Merge', nl: 'Nested Loop', inl: 'Index Nested Loop' };
const shown = [];
const t0 = Date.now();

for (let si = 0; si < SCHEMAS; si++) {
  const r = rng(7000 + si), schema = makeSchema(r), setup = setupSql(schema);
  const lite = new DatabaseSync(':memory:'); for (const s of setup) lite.exec(s);
  const eng = Engine.create({ poolSize: 64 }); const sess = eng.session();
  for (const s of setup) sess.execute(s);
  const gen = makeQueryGen(r, schema);
  for (let qi = 0; qi < PER; qi++) {
    const q = gen.query();
    const cfg = rng(si * 1000 + qi + 5)(); // pick a random optimiser configuration for Tabula
    const jm = ['auto', 'auto', 'hash', 'nl', 'merge', 'inl'][Math.floor(rng(si * 31 + qi * 7 + 1)() * 6)];
    sess.opts.join = jm; sess.opts.enabled = cfg > 0.12; sess.opts.indexes = cfg < 0.88 || cfg > 0.94;
    if (process.env.TRACE) process.stderr.write(`[${si}:${qi}] join=${jm} opt=${sess.opts.enabled} idx=${sess.opts.indexes} ${q.sql}
`);
    if (process.env.ONLY && process.env.ONLY !== si + ":" + qi) continue;
    let a = null, b = null, ea = null, eb = null;
    try { a = lite.prepare(q.sql).all(); a = a.map((o) => Object.values(o)); } catch (e) { ea = e; }
    let plan = null;
    try { const res = sess.execute(q.sql)[0]; b = res.rows; plan = res.planTree; } catch (e) { eb = e; }
    executed++;
    if (/ JOIN /.test(q.sql) || /, x\d/.test(q.sql)) cat.join++; if (/LEFT JOIN/.test(q.sql)) cat.leftjoin++;
    if (/count\(|sum\(|avg\(|max\(|min\(/.test(q.sql) && /GROUP BY|SELECT (count|sum|avg|max|min)/.test(q.sql)) cat.agg++;
    if (/\(SELECT /.test(q.sql)) cat.subq++; if (/EXISTS/.test(q.sql)) cat.exists++; if (/ OVER \(/.test(q.sql)) cat.window++;
    if (/ (UNION|INTERSECT|EXCEPT) /.test(q.sql)) cat.compound++; if (/^WITH /.test(q.sql)) cat.cte++; if (/RECURSIVE/.test(q.sql)) cat.recursive++; if (/LIKE/.test(q.sql)) cat.like++; if (/CASE/.test(q.sql)) cat.caseWhen++; if (q.ordered) cat.ordered++;
    if (plan && jm === 'auto' && sess.opts.enabled) { const walk = (t) => { for (const k of Object.keys(used)) if (t.label.includes(k)) used[k]++; t.children.forEach(walk); t.subplans.forEach((s) => walk(s.tree)); }; walk(plan); }
    if (plan && forced[jm] && sess.opts.enabled && / JOIN | CROSS JOIN |, xd/.test(q.sql)) { let has = false; const walk = (n) => { if (n.label.includes(forcedLabel[jm])) has = true; n.children.forEach(walk); n.subplans.forEach((s) => walk(s.tree)); }; walk(plan); forced[jm][0]++; if (has) forced[jm][1]++; }
    let ok = true, why = '';
    if (ea && eb) { bothErr++; ok = false; why = `both engines raised errors: sqlite: ${ea.message} | tabula: ${eb.message}`; }
    else if (ea) { sqliteOnlyErr++; ok = false; why = 'only SQLite failed: ' + ea.message; }
    else if (eb) { tabulaOnlyErr++; ok = false; why = 'only Tabula failed: ' + eb.message + (eb.line ? ` (${eb.line}:${eb.col})` : ''); }
    else {
      const na = normalise(a, q.ordered), nb = normalise(b, q.ordered); rowsTotal += na.length; if (na.length) nonEmpty++;
      if (!sameRows(na, nb)) { ok = false; why = `results differ: sqlite ${na.length} rows ${showRows(na)} | tabula ${nb.length} rows ${showRows(nb)}`; }
    }
    if (!ok) { mismatches++; if (shown.length < 12) shown.push({ sql: q.sql, why, cfg: `join=${jm} opt=${sess.opts.enabled} idx=${sess.opts.indexes}` }); }
    check(ok, `query ${executed}`);
  }
}
for (const m of shown) console.log(`MISMATCH [${m.cfg}] ${m.why}\n   ${m.sql}`);
info(`${executed} random queries executed against SQLite 3.51 and Tabula over ${SCHEMAS} random schemas; ${mismatches} mismatches`);
info(`errors: both ${bothErr}, only Tabula ${tabulaOnlyErr}, only SQLite ${sqliteOnlyErr}; ${nonEmpty} queries returned rows (${rowsTotal} rows in total)`);
info('coverage: ' + Object.entries(cat).map(([k, v]) => `${k} ${v}`).join(', '));
info('plan operators seen (default optimiser): ' + Object.entries(used).map(([k, v]) => `${k} ${v}`).join(', '));
info('forced join algorithm actually used (queries with joins): ' + Object.entries(forced).map(([k, v]) => `${k} ${v[1]}/${v[0]}`).join(', '));
info(`${((Date.now() - t0) / 1000).toFixed(1)} s, ${(executed / ((Date.now() - t0) / 1000)).toFixed(0)} queries/s`);
done(`${executed} queries, ${mismatches} mismatches`);
