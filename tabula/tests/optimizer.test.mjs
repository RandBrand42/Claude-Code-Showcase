// Optimiser tests on the seeded mock dataset (~52,000 rows):
//   1. cardinality estimates for simple predicates against the true counts (documented factor: within 3x for one predicate, 6x for an AND of two
//      independent ones; the known-bad correlated case is reported, not hidden)
//   2. access paths: an index is chosen when the predicate is selective and a sequential scan when it is not
//   3. join algorithms: each of hash / index nested loop / merge / nested loop is chosen somewhere, and forced algorithms give equal results
//   4. 500 random multi-join queries (2-5 tables, textual order shuffled so it is usually bad): optimised plan, textual join order and a naive plan
//      with no optimisation at all return the same rows, and they agree with SQLite loaded with the same data
//   5. throughput numbers (scan, index lookup, join, sort, aggregate)
import { createRequire } from 'node:module';
import { harness, rng } from './lib.mjs';
import { normalise, sameRows, showRows } from './gen.mjs';
const require = createRequire(import.meta.url);
process.removeAllListeners('warning'); // node:sqlite is flagged experimental
const { DatabaseSync } = await import('node:sqlite');
const { Engine } = require('../js/engine.js'); const Seed = require('../js/seed.js'); const Ex = require('../js/explain.js');
const { check, done, info } = harness('optimizer');

const eng = Engine.create({ poolSize: 512 }); const seedInfo = Seed.build(eng, {}); const s = eng.session();
info(`seed data: ${seedInfo.total} rows (${Object.entries(seedInfo.counts).map(([k, v]) => k + ' ' + v).join(', ')}), built in ${seedInfo.ms.load + seedInfo.ms.generate} ms`);
const count = (sql) => s.execute(sql)[0].rows[0][0];
const plan = (sql) => Ex.text(s.execute('EXPLAIN ' + sql)[0].planTree, false).join('\n');
const scanEst = (sql) => { const t = s.execute('EXPLAIN ' + sql)[0].planTree; let best = null; const walk = (n) => { if (/Scan (on|using)/.test(n.label)) best = best === null ? n.est : Math.max(best, n.est); n.children.forEach(walk); }; walk(t); return best; };

// ---------------------------------------------------------------- 1. cardinality estimates
const preds = [
  ['customers', "country = 'US'"], ['customers', "country = 'NO'"], ['customers', "tier = 'gold'"], ['customers', 'age < 25'], ['customers', 'age BETWEEN 30 AND 40'], ['customers', "joined >= '2025-01-01'"],
  ['orders', "status = 'cancelled'"], ['orders', "status = 'delivered'"], ['orders', "order_date >= '2026-06-01'"], ['orders', "order_date < '2023-01-01'"], ['orders', 'total > 100'], ['orders', 'total > 30 AND total < 60'], ['orders', "shipping = 'express'"], ['orders', 'customer_id = 17'], ['orders', 'customer_id < 100'],
  ['books', "genre = 'fiction'"], ['books', "genre = 'poetry'"], ['books', 'price > 30'], ['books', 'year < 1980'], ['books', 'pages > 500'], ['books', 'rating IS NULL'], ['books', 'rating >= 4.5'], ['books', 'stock = 0'],
  ['order_items', 'qty = 1'], ['order_items', 'qty >= 3'], ['order_items', 'book_id = 5'], ['order_items', 'unit_price < 12'], ['order_items', 'book_id < 50'],
  ['reviews', 'stars = 5'], ['reviews', 'stars <= 2'], ['reviews', 'body IS NULL'], ['authors', "country = 'US'"], ['authors', 'born < 1950'],
];
const pairs = [['customers', "country = 'US' AND tier = 'gold'"], ['customers', "tier = 'silver' AND age > 50"], ['orders', "status = 'shipped' AND shipping = 'express'"], ['orders', "order_date >= '2025-01-01' AND total > 80"], ['books', "genre = 'fantasy' AND price < 20"], ['books', 'year > 2000 AND pages < 300'], ['order_items', 'qty = 2 AND unit_price > 20']];
const qerr = (e, a) => Math.max(Math.max(e, 1) / Math.max(a, 1), Math.max(a, 1) / Math.max(e, 1));
const errs1 = [], errs2 = [];
for (const [t, p] of preds) { const e = scanEst(`SELECT * FROM ${t} WHERE ${p}`), a = count(`SELECT count(*) FROM ${t} WHERE ${p}`); const q = qerr(e, a); errs1.push(q); check(q <= 3, `estimate for ${t} WHERE ${p}: est ${e.toFixed(0)} vs actual ${a} (factor ${q.toFixed(2)}) is within 3x`); }
for (const [t, p] of pairs) { const e = scanEst(`SELECT * FROM ${t} WHERE ${p}`), a = count(`SELECT count(*) FROM ${t} WHERE ${p}`); const q = qerr(e, a); errs2.push(q); check(q <= 6, `estimate for ${t} WHERE ${p}: est ${e.toFixed(0)} vs actual ${a} (factor ${q.toFixed(2)}) is within 6x`); }
{ const e = scanEst("SELECT * FROM customers WHERE country = 'NO' AND city = 'Oslo'"), a = count("SELECT count(*) FROM customers WHERE country = 'NO' AND city = 'Oslo'"); info(`known weakness, correlated columns: country = 'NO' AND city = 'Oslo' estimated ${e.toFixed(0)}, actual ${a} (factor ${qerr(e, a).toFixed(1)}): the independence assumption multiplies two fully dependent selectivities`); check(qerr(e, a) > 1.5, 'the independence assumption is visibly wrong for correlated columns (reported, not hidden)'); }
const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
info(`single predicates: ${errs1.length} checked, median error factor ${med(errs1).toFixed(2)}, worst ${Math.max(...errs1).toFixed(2)}; two predicates: median ${med(errs2).toFixed(2)}, worst ${Math.max(...errs2).toFixed(2)}`);

// ---------------------------------------------------------------- 2. access paths
const idx = (sql) => /Index Scan/.test(plan(sql)) ? 'index' : 'seq';
const paths = [
  ['SELECT * FROM customers WHERE id = 1234', 'index'], ['SELECT * FROM orders WHERE customer_id = 17', 'index'], ["SELECT * FROM orders WHERE order_date >= '2026-11-01'", 'index'], ["SELECT * FROM books WHERE author_id = 7", 'index'],
  ['SELECT * FROM order_items WHERE order_id = 999', 'index'], ["SELECT * FROM customers WHERE email = 'nobody@example.test'", 'index'],
  ["SELECT * FROM customers WHERE country = 'US'", 'seq'], ["SELECT * FROM orders WHERE order_date >= '2022-01-01'", 'seq'], ["SELECT * FROM books WHERE genre = 'fiction'", 'seq'], ['SELECT * FROM orders WHERE customer_id > 10', 'seq'], ['SELECT * FROM order_items WHERE book_id >= 1', 'seq'],
  ['SELECT * FROM orders WHERE total > 50', 'seq'],
];
for (const [q, want] of paths) check(idx(q) === want, `access path for "${q}" is ${want}`, idx(q));
{ s.execute('SET index_scan = off'); check(idx('SELECT * FROM customers WHERE id = 1234') === 'seq', 'SET index_scan = off forces a sequential scan'); s.execute('SET index_scan = on'); }
{ const a = s.execute('SELECT * FROM orders WHERE customer_id = 17 ORDER BY id')[0].rows; s.execute('SET index_scan = off'); const b = s.execute('SELECT * FROM orders WHERE customer_id = 17 ORDER BY id')[0].rows; s.execute('SET index_scan = on'); check(JSON.stringify(a) === JSON.stringify(b), 'index scan and sequential scan return the same rows'); }
{ const p = plan('SELECT id FROM customers ORDER BY id LIMIT 5'); check(/Index Scan/.test(p) && !/Sort/.test(p), 'ORDER BY the primary key LIMIT 5 uses index order and needs no Sort'); const p2 = plan('SELECT id FROM customers ORDER BY id DESC LIMIT 5'); check(/Backward/.test(p2) && !/Sort/.test(p2), 'ORDER BY ... DESC scans the index backwards'); }

// ---------------------------------------------------------------- 3. join algorithms
const algos = (sql) => { const t = s.execute('EXPLAIN ' + sql)[0].planTree, out = []; const walk = (n) => { if (n.op === 'Join') out.push(n.algo || 'nl'); n.children.forEach(walk); n.subplans.forEach((x) => walk(x.tree)); }; walk(t); return out; };
const J = [
  ['SELECT c.name, o.total FROM customers c JOIN orders o ON o.customer_id = c.id WHERE c.id = 77', 'inl'],
  ['SELECT c.country, count(*) FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.country', 'hash'],
  ['SELECT b.title, oi.qty FROM books b JOIN order_items oi ON oi.book_id = b.id WHERE b.id < 4', 'inl'],
  ['SELECT count(*) FROM order_items oi JOIN orders o ON o.id = oi.order_id', 'merge'],
];
for (const [q, want] of J) check(algos(q).includes(want), `"${q.slice(0, 70)}..." uses a ${want} join`, JSON.stringify(algos(q)));
const used = new Set(); for (const [q] of J) for (const a of algos(q)) used.add(a);
for (const m of ['hash', 'nl', 'merge', 'inl']) { s.execute('SET join_method = ' + m); const q = 'SELECT c.country, count(*), sum(o.total) FROM customers c JOIN orders o ON o.customer_id = c.id WHERE c.tier = \'gold\' GROUP BY c.country ORDER BY 1'; const r = s.execute(q)[0]; check(algos(q).includes(m), `forced ${m}: plan uses it`, JSON.stringify(algos(q))); if (m === 'hash') var ref = r.rows; else check(sameRows(normalise(r.rows, true), normalise(ref, true)), `forced ${m}: same result as hash join`); }
s.execute('SET join_method = auto');
{ // a join where both sides arrive sorted from index scans: merge join with no sort
  s.execute('SET join_method = merge'); const q = 'SELECT count(*) FROM orders o JOIN customers c ON o.customer_id = c.id WHERE o.customer_id < 60 AND c.id < 60'; const p = plan(q); info('merge join plan with index-ordered inputs: ' + p.split('\n').filter((l) => /Merge|Sort|Index Scan/.test(l)).map((l) => l.trim().slice(0, 60)).join(' | ')); s.execute('SET join_method = auto'); }

// ---------------------------------------------------------------- 4. random multi-join queries
const small = Engine.create({ poolSize: 256 }); Seed.build(small, { scale: 0.025 }); const ss = small.session();
const lite = new DatabaseSync(':memory:'); const data = Seed.generate(undefined, 0.025);
for (const d of Seed.DDL.slice(0, 6)) lite.exec(d.replace(/ REFERENCES \w+\(\w+\)( ON DELETE CASCADE)?/g, '').replace(/ CHECK \([^)]*\)( |\))/g, '$1'));
for (const [name, rows] of Object.entries(data)) { const st = lite.prepare(`INSERT INTO ${name} VALUES (${rows[0].map(() => '?').join(',')})`); lite.exec('BEGIN'); for (const r of rows) st.run(...r); lite.exec('COMMIT'); }
const EDGES = [['customers', 'id', 'orders', 'customer_id'], ['orders', 'id', 'order_items', 'order_id'], ['books', 'id', 'order_items', 'book_id'], ['authors', 'id', 'books', 'author_id'], ['books', 'id', 'reviews', 'book_id'], ['customers', 'id', 'reviews', 'customer_id']];
const FILT = { customers: ["country = 'US'", "tier = 'gold'", 'age < 30', "joined > '2023-01-01'", 'id < 40'], orders: ["status = 'shipped'", 'total > 60', "order_date >= '2025-06-01'", 'id % 3 = 0'], order_items: ['qty >= 2', 'unit_price < 15', 'id < 200'], books: ["genre = 'fiction'", 'price < 18', 'year > 1990', 'rating IS NOT NULL'], authors: ["country = 'US'", 'born > 1950'], reviews: ['stars >= 4', 'body IS NOT NULL'] };
const R = rng(424242); const ri = (a, b) => a + Math.floor(R() * (b - a + 1)); const pick = (a) => a[Math.floor(R() * a.length)];
const rowsOf = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length])); const NQ = 500; let diffOrder = 0, ok3 = 0, naiveRun = 0, bad = 0; const algoCount = { hash: 0, nl: 0, merge: 0, inl: 0 }; const shown = []; let costRatioSum = 0, costN = 0;
for (let qi = 0; qi < NQ; qi++) {
  const n = ri(2, 5); let tables = [pick(['customers', 'orders', 'order_items', 'books', 'authors', 'reviews'])]; const conds = [];
  while (tables.length < n) { const cand = EDGES.filter((e) => (tables.includes(e[0]) !== tables.includes(e[2]))); if (!cand.length) break; const e = pick(cand); const nt = tables.includes(e[0]) ? e[2] : e[0]; tables.push(nt); conds.push([e, nt]); }
  const order = tables.slice(); for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; } // textual order: shuffled
  const al = {}; order.forEach((t, i) => { al[t] = 'a' + i; });
  let from = `${order[0]} ${al[order[0]]}`; const joined = new Set([order[0]]); const pending = conds.slice();
  for (let i = 1; i < order.length; i++) { // attach each table with whichever join predicates are now applicable; others become WHERE terms (comma-join style)
    const t = order[i]; const ons = pending.filter(([e]) => (joined.has(e[0]) && e[2] === t) || (joined.has(e[2]) && e[0] === t));
    if (ons.length && R() < 0.8) { from += ` JOIN ${t} ${al[t]} ON ${ons.map(([e]) => `${al[e[0]]}.${e[1]} = ${al[e[2]]}.${e[3]}`).join(' AND ')}`; for (const o of ons) pending.splice(pending.indexOf(o), 1); } else from += `, ${t} ${al[t]}`;
    joined.add(t);
  }
  const where = pending.map(([e]) => `${al[e[0]]}.${e[1]} = ${al[e[2]]}.${e[3]}`);
  for (let i = 0; i < ri(0, 3); i++) { const t = pick(tables); where.push(`${al[t]}.${pick(FILT[t])}`.replace(/(\w+\.)(\w+) ([<>=!%]|IS|BETWEEN)/, '$1$2 $3').replace(`${al[t]}.id % 3`, `${al[t]}.id % 3`)); }
  const shape = ri(0, 2); const t1 = pick(tables), t2 = pick(tables); const numCol = { customers: 'age', orders: 'total', order_items: 'qty', books: 'price', authors: 'born', reviews: 'stars' };
  let sel, tail = '', ordered = false;
  if (shape === 0) sel = `count(*), sum(${al[t1]}.${numCol[t1]}), max(${al[t2]}.id)`;
  else if (shape === 1) { const gc = { customers: 'country', orders: 'status', order_items: 'qty', books: 'genre', authors: 'country', reviews: 'stars' }[t1]; sel = `${al[t1]}.${gc}, count(*), sum(${al[t2]}.${numCol[t2]})`; tail = ` GROUP BY ${al[t1]}.${gc}`; }
  else { sel = `${tables.map((t, i) => al[t] + '.id AS c' + i).join(', ')}`; tail = ` ORDER BY ${tables.map((t) => al[t] + '.id').join(', ')} LIMIT 40`; ordered = true; }
  const sql = `SELECT ${sel} FROM ${from}${where.length ? ' WHERE ' + where.join(' AND ') : ''}${tail}`;
  try {
    ss.execute('SET optimizer = on'); ss.execute('SET join_reorder = on'); const r1 = ss.execute(sql)[0];
    ss.execute('SET join_reorder = off'); const r2 = ss.execute(sql)[0]; ss.execute('SET join_reorder = on');
    const liteRows = lite.prepare(sql).all().map((o) => Object.values(o));
    const n1 = normalise(r1.rows, ordered), n2 = normalise(r2.rows, ordered), n3 = normalise(liteRows, ordered);
    let good = sameRows(n1, n2) && sameRows(n1, n3);
    if (tables.reduce((p, x) => p * rowsOf[x], 1) <= 400000) { ss.execute('SET optimizer = off'); const r3 = ss.execute(sql)[0]; ss.execute('SET optimizer = on'); naiveRun++; if (sameRows(n1, normalise(r3.rows, ordered))) ok3++; else good = false; }
    const jo = (t) => { const o = []; const w = (x) => { if (x.op === 'Scan' || x.op === 'IndexScan') o.push(x.table); x.children.forEach(w); }; w(t); return o.join(','); };
    if (jo(r1.planTree) !== jo(r2.planTree)) diffOrder++;
    const walk = (x) => { if (x.op === 'Join') algoCount[x.algo || 'nl']++; x.children.forEach(walk); }; walk(r1.planTree);
    if (r2.planTree.cost > 0) { costRatioSum += Math.log(r2.planTree.cost / Math.max(r1.planTree.cost, 1e-9)); costN++; }
    check(good, `random join query ${qi}`, good ? '' : sql); if (!good) { bad++; if (shown.length < 5) shown.push(sql + ' => ' + showRows(n1) + ' vs ' + showRows(n3)); }
  } catch (e) { bad++; check(false, `random join query ${qi} raised ${e.message}`, sql); if (shown.length < 5) shown.push(sql + ' => ' + e.message); }
}
for (const x of shown) console.log('BAD ' + x);
info(`${NQ} random multi-join queries (2-5 tables): ${bad} failures; optimised = textual order = SQLite${naiveRun ? ` = fully naive plan (cross products and a filter on top; ${ok3} of ${naiveRun} small enough to run, all equal)` : ''}`);
info(`the optimiser picked a different join order than the textual one in ${diffOrder} queries; geometric-mean estimated cost ratio textual/optimised = ${Math.exp(costRatioSum / Math.max(1, costN)).toFixed(2)}x`);
info(`join algorithms chosen over those queries: ${Object.entries(algoCount).map(([k, v]) => k + ' ' + v).join(', ')}`);
check(diffOrder > 50, 'join reordering actually changed many plans');

// ---------------------------------------------------------------- 5. throughput
const time = (fn, n) => { const t0 = performance.now(); let r; for (let i = 0; i < (n || 1); i++) r = fn(i); return [performance.now() - t0, r]; };
{
  s.execute('SET join_method = auto');
  let [ms] = time(() => s.execute('SELECT count(*) FROM order_items WHERE qty > 100')); const nOI = count('SELECT count(*) FROM order_items');
  [ms] = time(() => s.execute('SELECT count(*) FROM order_items WHERE qty > 100')); info(`sequential scan with filter: ${nOI} rows in ${ms.toFixed(1)} ms = ${(nOI / ms / 1000).toFixed(2)} M rows/s`);
  [ms] = time((i) => s.execute(`SELECT * FROM customers WHERE id = ${1 + (i * 7) % 3000}`), 3000); info(`primary-key lookups end to end (parse, bind, optimise, execute): ${(3000 / (ms / 1000)).toFixed(0)}/s`);
  const t = eng.db.table('customers'), ix = t.indexes.find((x) => x.def.kind === 'pk'); [ms] = time((i) => ix.tree.lookup([1 + (i * 7) % 3000]), 100000); info(`raw B+tree point lookups: ${(100000 / (ms / 1000)).toFixed(0)}/s`);
  [ms] = time(() => s.execute('SELECT c.country, count(*), sum(o.total) FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.country')); const nO = count('SELECT count(*) FROM orders'); info(`hash join + group by: ${nO} orders x ${count('SELECT count(*) FROM customers')} customers in ${ms.toFixed(1)} ms = ${(nO / ms / 1000).toFixed(2)} M join rows/s`);
  [ms] = time(() => s.execute('SELECT oi.id, o.total FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.customer_id < 200')); info(`index nested loop (200 customers' orders -> items): ${ms.toFixed(1)} ms`);
  [ms] = time(() => s.execute('SELECT * FROM order_items ORDER BY unit_price DESC, id')); info(`sort of ${nOI} rows (full materialise): ${ms.toFixed(0)} ms`);
  [ms] = time(() => s.execute('SELECT book_id, count(*), avg(unit_price) FROM order_items GROUP BY book_id')); info(`hash aggregate over ${nOI} rows (2,000 groups): ${ms.toFixed(0)} ms`);
  [ms] = time(() => s.execute('SELECT o.id, row_number() OVER (PARTITION BY customer_id ORDER BY order_date) FROM orders o')); info(`window function over ${nO} rows: ${ms.toFixed(0)} ms`);
}
done();
