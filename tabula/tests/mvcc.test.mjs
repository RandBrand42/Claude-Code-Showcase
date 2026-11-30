// MVCC and snapshot isolation. Part 1: scripted two-session schedules for the classic anomalies (dirty read, non-repeatable read, lost update,
// phantom, write skew). Part 2: 400 randomised concurrent histories on 2-4 sessions, checked against a model that predicts (a) exactly what
// each transaction's snapshot must show, including its own uncommitted writes, and (b) exactly which writes must fail under first-committer-wins.
import { createRequire } from 'node:module';
import { harness, rng } from './lib.mjs';
const require = createRequire(import.meta.url);
const { Engine } = require('../js/engine.js');
const { check, done, info } = harness('mvcc');

const mk = () => { const e = Engine.create({}); const s = e.session(); s.execute('CREATE TABLE acct (id INTEGER PRIMARY KEY, bal INTEGER, who TEXT)'); s.execute("INSERT INTO acct VALUES (1, 100, 'ann'), (2, 100, 'bob'), (3, 100, 'cy')"); return { e, a: e.session(), b: e.session(), c: e.session() }; };
const q = (s, sql) => s.execute(sql)[0].rows;
const val = (s, id) => q(s, `SELECT bal FROM acct WHERE id = ${id}`)[0]?.[0];
const fails = (s, sql, re) => { try { s.execute(sql); return false; } catch (e) { return re ? re.test(e.message) : true; } };

// ---------------------------------------------------------------- scripted schedules
{ // dirty read prevented
  const { a, b } = mk(); a.execute('BEGIN'); a.execute('UPDATE acct SET bal = 999 WHERE id = 1');
  check(val(b, 1) === 100, 'dirty read prevented: B does not see A\'s uncommitted update'); check(val(a, 1) === 999, 'A sees its own uncommitted update');
  a.execute('ROLLBACK'); check(val(b, 1) === 100, 'after A rolls back nobody ever sees 999');
}
{ // repeatable read / snapshot reads
  const { a, b } = mk(); b.execute('BEGIN'); const first = val(b, 1);
  a.execute('UPDATE acct SET bal = 150 WHERE id = 1'); // autocommit
  check(val(b, 1) === first && first === 100, 'snapshot read: B repeats the same read after A committed a change');
  check(q(b, 'SELECT sum(bal) FROM acct')[0][0] === 300, 'aggregate over the snapshot is unchanged');
  b.execute('COMMIT'); check(val(b, 1) === 150, 'a new transaction sees the committed value');
}
{ // read committed contrast: the anomaly SI prevents
  const { a, b } = mk(); b.execute('BEGIN ISOLATION LEVEL READ COMMITTED'); const first = val(b, 1);
  a.execute('UPDATE acct SET bal = 150 WHERE id = 1');
  check(first === 100 && val(b, 1) === 150, 'READ COMMITTED shows the non-repeatable read that snapshot isolation prevents'); b.execute('COMMIT');
}
{ // phantom
  const { a, b } = mk(); b.execute('BEGIN'); const n0 = q(b, 'SELECT count(*) FROM acct')[0][0];
  a.execute("INSERT INTO acct VALUES (9, 1, 'new')"); a.execute('DELETE FROM acct WHERE id = 3');
  check(q(b, 'SELECT count(*) FROM acct')[0][0] === n0 && val(b, 3) === 100 && val(b, 9) === undefined, 'no phantoms: inserts and deletes after the snapshot stay invisible'); b.execute('COMMIT');
  check(q(b, 'SELECT count(*) FROM acct')[0][0] === n0 && val(b, 9) === 1, 'visible after the snapshot ends');
}
{ // lost update prevented (first committer wins)
  const { a, b, e } = mk(); a.execute('BEGIN'); b.execute('BEGIN');
  const seen = val(b, 1); a.execute('UPDATE acct SET bal = bal + 10 WHERE id = 1'); a.execute('COMMIT');
  const conflict = fails(b, `UPDATE acct SET bal = ${seen + 20} WHERE id = 1`, /could not serialize/);
  check(conflict, 'lost update prevented: B\'s write to a row A committed after B\'s snapshot fails (first committer wins)');
  check(fails(b, 'SELECT 1', /failed|ignored/), 'the failed transaction refuses further statements until ROLLBACK'); b.execute('ROLLBACK');
  b.execute('UPDATE acct SET bal = bal + 20 WHERE id = 1'); check(val(a, 1) === 130, 'after the retry both increments are applied (110 + 20)');
  check(e.db.integrity().length === 0, 'integrity after conflict handling');
}
{ // conflict with an uncommitted writer: no waiting, no deadlock
  const { a, b } = mk(); a.execute('BEGIN'); b.execute('BEGIN');
  a.execute('UPDATE acct SET bal = 1 WHERE id = 1'); a.execute('UPDATE acct SET bal = 2 WHERE id = 2');
  let t0 = Date.now(); const c1 = fails(b, 'UPDATE acct SET bal = 5 WHERE id = 2', /being changed/); const dt = Date.now() - t0;
  check(c1 && dt < 200, 'B fails immediately (no waiting) when A holds an uncommitted change to the row'); b.execute('ROLLBACK');
  b.execute('BEGIN'); b.execute('UPDATE acct SET bal = 5 WHERE id = 3'); // different row: no conflict
  check(fails(a, 'UPDATE acct SET bal = 6 WHERE id = 3', /being changed/), 'the same rule from A\'s side: a cycle (A waits for B, B waits for A) cannot form because nobody waits');
  check(fails(a, 'SELECT 1', /failed|ignored/), 'A is doomed by its conflict'); a.execute('COMMIT'); b.execute('COMMIT'); // COMMIT of a failed transaction rolls it back
  check(val(a, 1) === 100 && val(a, 3) === 5, 'the doomed COMMIT rolled A back and B commit applied');
}
{ // unique key races
  const { a, b } = mk(); a.execute('BEGIN'); b.execute('BEGIN'); a.execute("INSERT INTO acct VALUES (50, 1, 'a')");
  check(fails(b, "INSERT INTO acct VALUES (50, 2, 'b')", /could not serialize/), 'concurrent insert of the same key conflicts'); b.execute('ROLLBACK'); a.execute('COMMIT');
  b.execute('BEGIN'); a.execute("INSERT INTO acct VALUES (51, 1, 'a')"); check(fails(b, "INSERT INTO acct VALUES (51, 2, 'b')", /UNIQUE/), 'a key committed after the snapshot is still a UNIQUE violation'); b.execute('ROLLBACK');
}
{ // delete vs update
  const { a, b } = mk(); a.execute('BEGIN'); b.execute('BEGIN'); a.execute('DELETE FROM acct WHERE id = 2'); a.execute('COMMIT');
  check(fails(b, 'UPDATE acct SET bal = 1 WHERE id = 2', /could not serialize/), 'updating a row that was deleted by a committed transaction after the snapshot fails'); b.execute('ROLLBACK');
}
{ // write skew: an anomaly snapshot isolation allows (documented)
  const { a, b, e } = mk(); a.execute('CREATE TABLE doctors (name TEXT PRIMARY KEY, oncall BOOLEAN)'); a.execute("INSERT INTO doctors VALUES ('alice', true), ('bob', true)");
  a.execute('BEGIN'); b.execute('BEGIN');
  const ca = q(a, 'SELECT count(*) FROM doctors WHERE oncall')[0][0], cb = q(b, 'SELECT count(*) FROM doctors WHERE oncall')[0][0];
  if (ca >= 2) a.execute("UPDATE doctors SET oncall = false WHERE name = 'alice'"); if (cb >= 2) b.execute("UPDATE doctors SET oncall = false WHERE name = 'bob'");
  a.execute('COMMIT'); b.execute('COMMIT');
  check(q(a, 'SELECT count(*) FROM doctors WHERE oncall')[0][0] === 0, 'WRITE SKEW (documented SI anomaly): both transactions commit and nobody is on call; serializable isolation would have stopped one');
}
{ // version chains and vacuum
  const { a, b, e } = mk(); for (let i = 0; i < 4; i++) a.execute('UPDATE acct SET bal = bal + 1 WHERE id = 1');
  const vs = e.db.versionsOf('acct', (r) => r[0] === 1); check(vs.length === 5, 'every update leaves a version: 1 original + 4 new = 5, got ' + vs.length);
  const live = vs.filter((v) => v.xmax === 0); check(live.length === 1 && live[0].row[1] === 104, 'exactly one live version, the newest');
  let chain = 0, cur = live[0]; while (cur && cur.prev) { chain++; cur = vs.find((v) => v.rid === cur.prev); } check(chain === 4, 'version chain from newest to oldest has 4 links, got ' + chain);
  b.execute('BEGIN'); val(b, 1); a.execute('UPDATE acct SET bal = bal + 1 WHERE id = 1'); // B's snapshot predates this
  const removedWhileOpen = e.db.vacuum(); check(val(b, 1) === 104, 'vacuum never removes a version an open snapshot can still see');
  b.execute('COMMIT'); const removed = e.db.vacuum(); check(removed >= 1 && e.db.versionsOf('acct', (r) => r[0] === 1).length === 1, `after the snapshot ends vacuum removes the dead versions (${removedWhileOpen} then ${removed})`);
  check(e.db.integrity().length === 0, 'integrity after vacuum');
}
{ // own writes, savepoints
  const { a, b } = mk(); a.execute('BEGIN'); a.execute("INSERT INTO acct VALUES (7, 7, 'own')"); a.execute('UPDATE acct SET bal = 0 WHERE id = 1'); a.execute('DELETE FROM acct WHERE id = 2');
  check(val(a, 7) === 7 && val(a, 1) === 0 && val(a, 2) === undefined, 'a transaction sees its own inserts, updates and deletes');
  a.execute('SAVEPOINT s'); a.execute('UPDATE acct SET bal = -1'); a.execute('ROLLBACK TO s'); check(val(a, 1) === 0 && val(a, 3) === 100, 'ROLLBACK TO undoes only the later changes');
  check(val(b, 7) === undefined, 'and none of it is visible to others'); a.execute('COMMIT'); check(val(b, 7) === 7 && val(b, 2) === undefined, 'until commit');
}

// ---------------------------------------------------------------- randomised concurrent histories
const HIST = 400, ROWS = 8; let steps = 0, reads = 0, conflictsPredicted = 0, commits = 0, aborts = 0, vacuums = 0;
for (let h = 0; h < HIST; h++) {
  const r = rng(555 + h), ri = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
  const e = Engine.create({}); const s0 = e.session(); s0.execute('CREATE TABLE kv (id INTEGER PRIMARY KEY, v INTEGER)');
  s0.execute(`INSERT INTO kv VALUES ${Array.from({ length: ROWS }, (_, i) => `(${i + 1}, 100)`).join(', ')}`);
  const states = [new Map(Array.from({ length: ROWS }, (_, i) => [i + 1, 100]))]; // committed states by commit index
  const lastChange = new Map(); const lockedBy = new Map(); let nextKey = 100;
  const nS = ri(2, 4); const T = Array.from({ length: nS }, () => ({ s: e.session(), on: false, snap: 0, pending: new Map(), doomed: false }));
  const visible = (t) => { const m = new Map(states[t.snap]); for (const [k, v] of t.pending) { if (v === null) m.delete(k); else m.set(k, v); } return m; };
  const expectRows = (t) => JSON.stringify(Array.from(visible(t).entries()).sort((a, b) => a[0] - b[0]).map(([k, v]) => [k, v]));
  const end = (t, commit) => {
    if (commit && !t.doomed) { const next = new Map(states[states.length - 1]); for (const [k, v] of t.pending) { if (v === null) next.delete(k); else next.set(k, v); lastChange.set(k, states.length); } if (t.pending.size) states.push(next); commits++; } else aborts++;
    for (const [k, who] of Array.from(lockedBy)) if (who === t) lockedBy.delete(k);
    t.on = false; t.pending = new Map(); t.doomed = false;
  };
  const write = (t, id, newV, sql) => { // predicts the outcome of a write and compares with the engine
    const vis = visible(t); const exists = vis.has(id);
    if (!exists) { t.s.execute(sql); return; } // 0 rows affected, nothing to conflict with
    const holder = lockedBy.get(id); const conflict = (holder && holder !== t) || ((lastChange.get(id) || 0) > t.snap && !t.pending.has(id));
    let failed = false; try { t.s.execute(sql); } catch (er) { failed = /could not serialize/.test(er.message); if (!failed) throw er; }
    steps++; check(failed === !!conflict, `history ${h}: write to row ${id} ${conflict ? 'must conflict' : 'must succeed'} (engine ${failed ? 'refused' : 'accepted'})`);
    if (failed) { t.doomed = true; conflictsPredicted++; } else { t.pending.set(id, newV === undefined ? null : newV); lockedBy.set(id, t); }
  };
  const OPS = ri(25, 60);
  for (let o = 0; o < OPS; o++) {
    const t = T[ri(0, nS - 1)]; const d = r();
    if (!t.on) { t.s.execute('BEGIN'); t.on = true; t.snap = states.length - 1; continue; }
    if (t.doomed) { if (d < 0.6) { t.s.execute('ROLLBACK'); end(t, false); } else { let msg = ''; try { t.s.execute('SELECT 1'); } catch (er) { msg = er.message; } check(/failed|ignored/.test(msg), `history ${h}: a failed transaction refuses statements`); } continue; }
    if (d < 0.30) { const got = JSON.stringify(q(t.s, 'SELECT id, v FROM kv ORDER BY id')); reads++; check(got === expectRows(t), `history ${h} op ${o}: snapshot read is exact`, `${got.slice(0, 80)} vs ${expectRows(t).slice(0, 80)}`); }
    else if (d < 0.55) { const id = ri(1, ROWS), delta = ri(-5, 9); const cur = visible(t).get(id); write(t, id, cur === undefined ? undefined : cur + delta, `UPDATE kv SET v = v + ${delta} WHERE id = ${id}`); }
    else if (d < 0.63) { const id = ri(1, ROWS); write(t, id, undefined, `DELETE FROM kv WHERE id = ${id}`); }
    else if (d < 0.71) { const id = nextKey++; t.s.execute(`INSERT INTO kv VALUES (${id}, 0)`); t.pending.set(id, 0); lockedBy.set(id, t); }
    else if (d < 0.86) { t.s.execute('COMMIT'); end(t, true); }
    else if (d < 0.93) { t.s.execute('ROLLBACK'); end(t, false); }
    else if (d < 0.97) { e.db.vacuum(); vacuums++; }
    else { const got = JSON.stringify(q(e.session(), 'SELECT id, v FROM kv ORDER BY id')); const want = JSON.stringify(Array.from(states[states.length - 1].entries()).sort((a, b) => a[0] - b[0])); check(got === want, `history ${h}: a fresh session sees exactly the last committed state`); }
  }
  for (const t of T) if (t.on) { if (t.doomed) { t.s.execute('ROLLBACK'); end(t, false); } else { t.s.execute('COMMIT'); end(t, true); } }
  const fin = JSON.stringify(q(e.session(), 'SELECT id, v FROM kv ORDER BY id')); check(fin === JSON.stringify(Array.from(states[states.length - 1].entries()).sort((a, b) => a[0] - b[0])), `history ${h}: final state equals the model`);
  e.db.vacuum(); check(e.db.integrity().length === 0 && e.db.txm.active.size === 0, `history ${h}: integrity, no transaction left over`);
}
info(`${HIST} random concurrent histories (2-4 sessions): ${steps} predicted writes (${conflictsPredicted} had to conflict), ${reads} snapshot reads checked exactly, ${commits} commits, ${aborts} aborts/rollbacks, ${vacuums} vacuums`);
done(`${HIST} histories`);
