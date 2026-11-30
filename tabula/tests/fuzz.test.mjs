// Parser / front-end fuzzing: 5,000+ random mutations of valid SQL (deleted, duplicated, swapped, inserted and truncated characters and
// tokens, random keywords, quote and parenthesis damage) plus random garbage strings. Requirements:
//   - the lexer and parser never throw anything but SqlError, and every syntax error carries a 1-based line and column
//   - when a mutant happens to parse, binding / planning / executing it (on a small scratch database) never crashes the engine: only SqlError
import { createRequire } from 'node:module';
import { harness, rng } from './lib.mjs';
import { makeSchema, setupSql, makeQueryGen } from './gen.mjs';
const require = createRequire(import.meta.url);
const { Engine } = require('../js/engine.js'); const P = require('../js/parser.js'); const L = require('../js/lexer.js');
const { check, done, info } = harness('fuzz');

const HAND = [
  'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT NOT NULL, qty INTEGER DEFAULT 0 CHECK (qty >= 0), code TEXT UNIQUE, f REAL, FOREIGN KEY (id) REFERENCES t(id))',
  'CREATE UNIQUE INDEX IF NOT EXISTS i1 ON t (name, qty DESC)', 'DROP TABLE IF EXISTS nothing', 'DROP INDEX i1', 'ALTER TABLE t ADD COLUMN extra TEXT DEFAULT \'x\'',
  "INSERT INTO t (id, name, qty) VALUES (1, 'a', 2), (2, 'b''c', -1)", 'INSERT INTO t SELECT id + 10, name, qty, code, f FROM t', 'UPDATE t SET qty = qty + 1, name = name || \'!\' WHERE id < 5 AND code IS NULL', 'DELETE FROM t WHERE id IN (SELECT id FROM t WHERE qty > 3)',
  'BEGIN', 'BEGIN ISOLATION LEVEL READ COMMITTED', 'COMMIT', 'ROLLBACK', 'SAVEPOINT s1', 'ROLLBACK TO s1', 'RELEASE s1', 'EXPLAIN SELECT * FROM t', 'EXPLAIN ANALYZE SELECT count(*) FROM t WHERE id > 3', 'ANALYZE', 'VACUUM', 'CHECKPOINT', 'SET join_method = hash',
  'SELECT a.id, b.name FROM t a LEFT JOIN t b ON a.id = b.id WHERE a.qty BETWEEN 1 AND 5 ORDER BY 1 DESC NULLS LAST LIMIT 3 OFFSET 1',
  'SELECT DISTINCT name, count(*) FROM t GROUP BY name HAVING count(*) > 1', 'SELECT CASE WHEN qty > 1 THEN \'big\' WHEN qty IS NULL THEN \'?\' ELSE \'small\' END, cast(qty AS REAL), coalesce(code, name) FROM t',
  'SELECT id FROM t WHERE name LIKE \'a%\' ESCAPE \'\\\' AND id NOT IN (1, 2, 3) AND EXISTS (SELECT 1 FROM t x WHERE x.id = t.id)',
  'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 5) SELECT n FROM r', 'WITH c AS (SELECT id FROM t) SELECT * FROM c UNION SELECT id FROM t EXCEPT SELECT 1',
  'SELECT id, row_number() OVER (PARTITION BY name ORDER BY id), sum(qty) OVER (ORDER BY id ROWS BETWEEN 1 PRECEDING AND CURRENT ROW), lag(qty, 1, 0) OVER (ORDER BY id) FROM t',
  'SELECT (SELECT max(qty) FROM t WHERE t.name = u.name) FROM t u', 'SELECT * FROM (SELECT id AS i FROM t) d JOIN t ON d.i = t.id', 'VALUES (1, \'a\'), (2, \'b\')', 'SELECT 1 + 2 * 3 - 4 / 2 % 3, -5, \'x\' || \'y\', NULL IS NULL, 7 IS NOT 8',
];
const rr = rng(99); const gschema = makeSchema(rr); const gen = makeQueryGen(rr, gschema);
const CORPUS = HAND.slice(); for (let i = 0; i < 160; i++) CORPUS.push(gen.query().sql);
const KW = ['SELECT', 'FROM', 'WHERE', 'GROUP BY', 'JOIN', 'ON', 'AND', 'OR', 'NOT', 'NULL', 'LIMIT', 'ORDER BY', 'UNION', 'CASE', 'WHEN', 'END', 'IN', '(', ')', ',', ';', "'", '"', '--', '/*', '*', '.', '=', '<>', 'OVER', 'WITH', 'INSERT', 'VALUES', 'BETWEEN', 'LIKE', 'EXISTS', 'DISTINCT', 'AS', 'x1', '1e', '0x', '..'];
const CH = "()',.;*=<>+-/%|\"` \n\tabcxyz019_$@#!?[]{}\\&^~:é\u0000";
const R = rng(2024); const ri = (a, b) => a + Math.floor(R() * (b - a + 1)); const pick = (a) => a[Math.floor(R() * a.length)];
function mutate(s) {
  const n = ri(1, 3);
  for (let k = 0; k < n; k++) {
    const kind = ri(0, 9), p = ri(0, Math.max(0, s.length - 1));
    switch (kind) {
      case 0: s = s.slice(0, p) + s.slice(p + 1); break;
      case 1: s = s.slice(0, p) + pick(CH) + s.slice(p); break;
      case 2: s = s.slice(0, p) + pick(CH) + s.slice(p + 1); break;
      case 3: s = s.slice(0, p); break; // truncate
      case 4: { const toks = s.split(/\s+/); const i = ri(0, toks.length - 1); toks.splice(i, 1); s = toks.join(' '); break; }
      case 5: { const toks = s.split(/\s+/); const i = ri(0, toks.length - 1); toks.splice(i, 0, toks[i]); s = toks.join(' '); break; }
      case 6: { const toks = s.split(/\s+/); if (toks.length > 1) { const i = ri(0, toks.length - 2); [toks[i], toks[i + 1]] = [toks[i + 1], toks[i]]; } s = toks.join(' '); break; }
      case 7: { const toks = s.split(/\s+/); toks.splice(ri(0, toks.length), 0, pick(KW)); s = toks.join(' '); break; }
      case 8: s = s.slice(0, p) + s.slice(p).replace(/[()]/, ''); break;
      default: { const q = ri(0, s.length); s = s.slice(0, q) + s.slice(ri(0, s.length)); break; }
    }
  }
  return s;
}
const N = 5200; let parsed = 0, syntaxErrors = 0, withPos = 0, crashes = 0, executed = 0, execOk = 0, execSql = 0, execSqlPos = 0; const bad = [];
const fresh = () => { const e = Engine.create({ poolSize: 32 }); const s = e.session(); s.execute('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT NOT NULL, qty INTEGER DEFAULT 0, code TEXT UNIQUE, f REAL)'); s.execute("INSERT INTO t VALUES (1,'a',2,'x',1.5),(2,'b',3,NULL,2.5),(3,'c',NULL,'z',NULL)"); for (const q of setupSql(gschema)) s.execute(q); return s; };
let sess = fresh();
for (let i = 0; i < N; i++) {
  const src = mutate(pick(CORPUS));
  let ast = null;
  try { ast = P.parseScript(src); parsed++; }
  catch (e) {
    if (!(e instanceof L.SqlError)) { crashes++; if (bad.length < 5) bad.push(`parser crash ${e.name}: ${e.message}  <= ${JSON.stringify(src)}`); check(false, 'parser threw a non-SqlError', e.stack); continue; }
    syntaxErrors++; const ok = e.line >= 1 && e.col >= 1 && e.message.length > 3 && e.kind === 'syntax'; if (ok) withPos++; else if (bad.length < 5) bad.push(`error without position: ${e.message} <= ${JSON.stringify(src)}`);
    check(ok, 'syntax error carries line, column and a message', src); continue;
  }
  if (i % 40 === 0) sess = fresh();
  executed++;
  try { sess.execute(src); execOk++; }
  catch (e) {
    if (e instanceof L.SqlError) { execSql++; if (e.line >= 1 && e.col >= 1) execSqlPos++; check(true, 'ok'); }
    else { crashes++; if (bad.length < 5) bad.push(`ENGINE CRASH ${e.name}: ${e.message} <= ${JSON.stringify(src)}\n${(e.stack || '').split('\n').slice(0, 4).join('\n')}`); check(false, 'engine threw a non-SqlError for a mutant that parsed', e.message); }
    if (sess.inTxn && sess.txn && sess.txn.doomed) sess = fresh();
  }
}
// random garbage
let garbage = 0; for (let i = 0; i < 1000; i++) { let s = ''; const n = ri(0, 60); for (let k = 0; k < n; k++) s += R() < 0.3 ? pick(KW) + ' ' : String.fromCharCode(ri(0, 0x2fff)); try { P.parseScript(s); garbage++; } catch (e) { if (!(e instanceof L.SqlError) || e.line < 1 || e.col < 1) { crashes++; check(false, 'garbage input: bad error', e.message); } else garbage++; } }
for (const b of bad) console.log('BAD ' + b);
info(`${N} mutated statements: ${parsed} still parsed (${executed} executed: ${execOk} ran, ${execSql} clean SQL errors, ${execSqlPos} of those with line:col), ${syntaxErrors} syntax errors (${withPos} with line, column and message)`);
info(`${garbage} random garbage strings (control and unicode characters, keyword soup): all handled with SqlError; ${crashes} crashes in total`);
check(crashes === 0, 'no crashes anywhere');
done(`${N + 1000} inputs, ${crashes} crashes`);
