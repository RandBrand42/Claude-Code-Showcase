// DML differential test: random INSERT / UPDATE / DELETE / INSERT..SELECT statements (with NOT NULL, CHECK, UNIQUE, PRIMARY KEY, DEFAULT,
// FOREIGN KEY restrict and cascade, multi-row statements that fail half way) mixed with BEGIN / COMMIT / ROLLBACK / SAVEPOINT are applied
// to SQLite and to Tabula. After EVERY statement both must agree on success or failure (and the kind of constraint that failed) and the
// table contents must be identical. Finally Tabula's B+tree and heap integrity is checked.
import { createRequire } from 'node:module';
import { harness, rng } from './lib.mjs';
const require = createRequire(import.meta.url);
process.removeAllListeners('warning'); // node:sqlite is flagged experimental
const { DatabaseSync } = await import('node:sqlite');
const { Engine } = require('../js/engine.js');
const { check, done, info } = harness('dml');

const DDL = [
  `CREATE TABLE p (id INTEGER PRIMARY KEY, name TEXT NOT NULL, qty INTEGER DEFAULT 0 CHECK (qty >= 0), code TEXT UNIQUE)`,
  `CREATE TABLE c (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES p(id), note TEXT, amt REAL)`,
  `CREATE TABLE d (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES p(id) ON DELETE CASCADE, v INTEGER)`,
  `CREATE INDEX c_pid ON c (pid)`, `CREATE INDEX d_pid ON d (pid)`, `CREATE INDEX p_qty ON p (qty)`,
];
const NAMES = ['ann', 'bob', 'cy', 'di', 'ed', 'flo'], CODES = ['A1', 'B2', 'C3', 'D4', 'E5', null, null];
const kindOf = (m) => /UNIQUE/i.test(m) ? 'unique' : /NOT NULL/i.test(m) ? 'notnull' : /CHECK/i.test(m) ? 'check' : /FOREIGN KEY/i.test(m) ? 'fk' : /datatype|cannot store/i.test(m) ? 'type' : 'other:' + m;
const SEQS = +(process.env.SEQS || 150), STMTS = 60;
let stmts = 0, errors = 0, agreedErrors = 0, mismatches = 0, rollbacks = 0, commits = 0, savepoints = 0; const kinds = {};
const shown = [];
const q = (v) => v === null ? 'NULL' : typeof v === 'string' ? `'${v}'` : String(v);

for (let si = 0; si < SEQS; si++) {
  const r = rng(31000 + si), pick = (a) => a[Math.floor(r() * a.length)], ri = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
  const lite = new DatabaseSync(':memory:'); lite.exec('PRAGMA foreign_keys = ON'); for (const s of DDL) lite.exec(s);
  const eng = Engine.create({ poolSize: 16 }); const sess = eng.session(); for (const s of DDL) sess.execute(s);
  let inTxn = false, depth = 0; const sps = [];
  const dump = (src) => ['p', 'c', 'd'].map((t) => JSON.stringify((src === 'lite' ? lite.prepare(`SELECT * FROM ${t} ORDER BY id`).all().map((o) => Object.values(o)) : sess.execute(`SELECT * FROM ${t} ORDER BY id`)[0].rows).map((row) => row.map((v) => (typeof v === 'boolean' ? +v : v))))).join('|');
  for (let k = 0; k < STMTS; k++) {
    let sql;
    const d = r();
    if (d < 0.04 && !inTxn) { sql = 'BEGIN'; inTxn = true; }
    else if (d < 0.08 && inTxn) { sql = r() < 0.55 ? 'COMMIT' : 'ROLLBACK'; inTxn = false; sps.length = 0; if (sql === 'COMMIT') commits++; else rollbacks++; }
    else if (d < 0.11 && inTxn) { const n = 'sp' + (++depth); sps.push(n); sql = 'SAVEPOINT ' + n; savepoints++; }
    else if (d < 0.14 && inTxn && sps.length) { sql = (r() < 0.7 ? 'ROLLBACK TO ' : 'RELEASE ') + sps[sps.length - 1]; if (sql.startsWith('RELEASE')) sps.pop(); else rollbacks++; }
    else {
      const w = ri(0, 18);
      if (w <= 3) sql = `INSERT INTO p (id, name, qty, code) VALUES ${Array.from({ length: ri(1, 3) }, () => `(${r() < 0.1 ? 'NULL' : ri(1, 25)}, ${r() < 0.08 ? 'NULL' : q(pick(NAMES))}, ${r() < 0.1 ? ri(-3, -1) : ri(0, 9)}, ${q(pick(CODES))})`).join(', ')}`;
      else if (w === 4) sql = `INSERT INTO p (name) VALUES (${q(pick(NAMES))})`;
      else if (w === 5) sql = `INSERT INTO c (id, pid, note, amt) VALUES ${Array.from({ length: ri(1, 3) }, () => `(${ri(1, 40)}, ${r() < 0.15 ? 'NULL' : ri(1, 28)}, ${q(pick(NAMES))}, ${ri(0, 20) / 4})`).join(', ')}`;
      else if (w === 6) sql = `INSERT INTO d (id, pid, v) VALUES (${ri(1, 40)}, ${r() < 0.15 ? 'NULL' : ri(1, 28)}, ${ri(0, 9)})`;
      else if (w === 7) sql = `INSERT INTO c (id, pid, note, amt) SELECT id + ${ri(50, 120)}, id, name, qty * 1.5 FROM p WHERE qty > ${ri(0, 6)}`;
      else if (w === 8) sql = `UPDATE p SET qty = qty + ${ri(-3, 4)} WHERE ${pick([`id <= ${ri(1, 25)}`, `name = ${q(pick(NAMES))}`, `qty > ${ri(0, 8)}`, `code IS NULL`])}`;
      else if (w === 9) sql = `UPDATE p SET code = ${q(pick(CODES))} WHERE id = ${ri(1, 25)}`;
      else if (w === 10) sql = `UPDATE p SET id = ${ri(1, 28)} WHERE id = ${ri(1, 25)}`;
      else if (w === 11) sql = `UPDATE c SET note = note || 'x', amt = coalesce(amt, 0) + 0.25 WHERE ${pick([`pid = ${ri(1, 25)}`, `id < ${ri(5, 40)}`, `amt IS NULL OR amt > 2`])}`;
      else if (w === 12) sql = `UPDATE c SET pid = ${r() < 0.2 ? 'NULL' : ri(1, 28)} WHERE id = ${ri(1, 40)}`;
      else if (w === 13) sql = `DELETE FROM p WHERE ${pick([`id = ${ri(1, 25)}`, `qty = ${ri(0, 5)}`, `id > ${ri(15, 30)}`])}`;
      else if (w === 14) sql = `DELETE FROM c WHERE ${pick([`id = ${ri(1, 40)}`, `pid = ${ri(1, 25)}`, `amt > ${ri(1, 4)}`, 'pid IS NULL'])}`;
      else if (w === 15) sql = `DELETE FROM d WHERE v < ${ri(0, 9)}`;
      else if (w === 16) sql = `UPDATE d SET v = v * 2 WHERE pid IN (SELECT id FROM p WHERE qty > ${ri(0, 5)})`;
      else if (w === 17) sql = `INSERT INTO d (id, pid, v) SELECT id + 200, id, qty FROM p WHERE code IS NOT NULL`;
      else sql = `DELETE FROM p WHERE id IN (SELECT pid FROM c WHERE amt > ${ri(2, 4)})`;
    }
    let ea = null, eb = null;
    try { lite.exec(sql); } catch (e) { ea = e; }
    try { sess.execute(sql); } catch (e) { eb = e; }
    stmts++;
    let ok = true, why = '';
    if (!!ea !== !!eb) { ok = false; why = `success/failure disagree: sqlite ${ea ? ea.message : 'ok'} | tabula ${eb ? eb.message : 'ok'}`; }
    else if (ea) { errors++; const ka = kindOf(ea.message), kb = kindOf(eb.message); if (ka === kb) { agreedErrors++; kinds[ka] = (kinds[ka] || 0) + 1; } else { ok = false; why = `error kinds differ: sqlite ${ea.message} | tabula ${eb.message}`; } }
    if (ok) { const a = dump('lite'), b = dump('tabula'); if (a !== b) { ok = false; why = `tables differ after statement\n  sqlite: ${a.slice(0, 300)}\n  tabula: ${b.slice(0, 300)}`; } }
    if (!ok) { mismatches++; if (shown.length < 8) shown.push(`seq ${si} stmt ${k}: ${sql}\n  ${why}`); }
    check(ok, `seq ${si} stmt ${k}`);
    if (!ok) break;
  }
  if (inTxn) { try { lite.exec('ROLLBACK'); } catch (e) { /* ignore */ } sess.execute('ROLLBACK'); }
  const bad = eng.db.integrity(); check(bad.length === 0, `seq ${si}: integrity`, bad.slice(0, 2).join('; '));
  if (bad.length) mismatches++;
}
for (const s of shown) console.log('MISMATCH ' + s);
info(`${SEQS} sequences, ${stmts} statements (${commits} commits, ${rollbacks} rollbacks / rollbacks to savepoint, ${savepoints} savepoints), ${errors} constraint errors (${agreedErrors} agreed on the kind)`);
info('constraint failures seen: ' + Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(', '));
info(`${mismatches} mismatches in table contents or outcomes; integrity checked after every sequence`);
done(`${stmts} statements, ${mismatches} mismatches`);
