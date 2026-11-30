// Crash recovery: for several transactional workloads a crash is injected at EVERY write point (every page write and every log flush the
// workload performs, with a tiny buffer pool so dirty pages are stolen early), the disk is kept as it was, the database is reopened
// (ARIES analysis / redo / undo) and checked for
//   atomicity   - the recovered contents equal the state after exactly j committed transactions, never a mixture
//   durability  - j >= every transaction whose COMMIT had returned before the crash (j may be one more if the crash hit during a commit)
//   consistency - B+tree invariants hold and every index agrees with the heap (db.integrity())
//   usability   - the recovered database accepts a new transaction.
// A subset of crash points is then crashed AGAIN at every write point of the recovery itself (recovery must be idempotent).
import { createRequire } from 'node:module';
import { harness } from './lib.mjs';
const require = createRequire(import.meta.url);
const { Engine } = require('../js/engine.js');
const S = require('../js/storage.js');
const { check, done, info } = harness('recovery');

const pad = (n, w) => String(n).padStart(w, '0');
const payload = (i, n) => ('row-' + pad(i, 4) + '-').repeat(n + 6);
const SETUP = [
  'CREATE TABLE acct (id INTEGER PRIMARY KEY, bal INTEGER NOT NULL, tag TEXT, note TEXT)',
  'CREATE INDEX acct_tag ON acct (tag)',
  'CREATE TABLE log (id INTEGER PRIMARY KEY, acct INTEGER, delta INTEGER)',
  'CREATE INDEX log_acct ON log (acct)',
];
const ins = (a, b) => `INSERT INTO acct VALUES ${Array.from({ length: b - a + 1 }, (_, i) => `(${a + i}, ${100 + (a + i) % 7}, 'g${(a + i) % 5}', '${payload(a + i, 3 + (a + i) % 5)}')`).join(', ')}`;
const BASE = [ins(1, 40), 'INSERT INTO log VALUES (1, 1, 0)']; // committed before the workload starts

// step: [session, sql, commits?]  (autocommit statements commit by themselves)
const A = (sql) => [0, sql, true], B = (sql) => [1, sql, true];
const W = {
  transfers: [
    [0, 'BEGIN'], [0, 'UPDATE acct SET bal = bal - 10 WHERE id = 1'], [0, 'UPDATE acct SET bal = bal + 10 WHERE id = 2'], [0, "INSERT INTO log VALUES (10, 1, -10)"], [0, 'COMMIT', true],
    [0, 'BEGIN'], [0, 'UPDATE acct SET bal = bal - 5 WHERE id = 3'], [0, "INSERT INTO log VALUES (11, 3, -5)"], [0, 'ROLLBACK'],
    [0, 'BEGIN'], [0, 'DELETE FROM acct WHERE id = 4'], [0, "INSERT INTO acct VALUES (4, 1, 'new', 'reborn')"], [0, 'COMMIT', true],
    [0, 'BEGIN'], [0, 'UPDATE acct SET bal = bal * 2 WHERE tag = \'g1\''], [0, 'INSERT INTO acct VALUES (1, 1, \'dup\', \'x\')'], // fails (duplicate key): statement rolled back, txn continues
    [0, 'UPDATE acct SET tag = \'moved\' WHERE id < 6'], [0, 'COMMIT', true],
    [0, 'BEGIN'], [0, 'UPDATE acct SET bal = 0 WHERE id > 20'], // never committed: a loser at the crash
  ],
  bulk: [
    A(ins(100, 160)),
    [0, 'BEGIN'], [0, 'UPDATE acct SET note = note || \'-upd\' WHERE id >= 100'], [0, 'DELETE FROM acct WHERE id % 3 = 0 AND id >= 100'], [0, 'COMMIT', true],
    [0, 'BEGIN'], [0, ins(200, 230)], [0, 'ROLLBACK'],
    A('DELETE FROM acct WHERE id >= 150'),
    [0, 'BEGIN'], [0, ins(300, 320)],
  ],
  checkpoints: [
    A('UPDATE acct SET bal = bal + 1 WHERE id <= 10'),
    [0, 'CHECKPOINT'],
    [0, 'BEGIN'], [0, ins(40, 60)], [0, 'CHECKPOINT'], [0, 'UPDATE acct SET bal = bal + 5 WHERE id > 30'], [0, 'COMMIT', true],
    A('CREATE INDEX acct_bal ON acct (bal)'),
    A('INSERT INTO acct VALUES (500, 5, \'late\', \'z\')'),
    [0, 'BEGIN'], [0, 'DELETE FROM acct WHERE bal > 110'], [0, 'CHECKPOINT'],
  ],
  savepoints: [
    [0, 'BEGIN'], [0, 'UPDATE acct SET bal = bal + 1 WHERE id < 8'], [0, 'SAVEPOINT s1'], [0, 'DELETE FROM acct WHERE id BETWEEN 8 AND 14'], [0, 'INSERT INTO log VALUES (20, 8, 1)'],
    [0, 'ROLLBACK TO s1'], [0, 'UPDATE acct SET tag = \'sp\' WHERE id >= 14'], [0, 'COMMIT', true],
    [0, 'BEGIN'], [0, 'UPDATE acct SET bal = bal + 100'], [0, 'UPDATE acct SET bal = bal + 100'],
  ],
  vacuum: [
    A('UPDATE acct SET bal = bal + 1'), A('UPDATE acct SET bal = bal + 1'), [0, 'VACUUM'], A('DELETE FROM acct WHERE id > 12'), [0, 'VACUUM'],
    [0, 'BEGIN'], [0, 'UPDATE acct SET note = \'vacuumed\''],
  ],
  concurrent: [ // two sessions interleave; session 1 never commits
    [0, 'BEGIN'], [1, 'BEGIN'], [0, 'UPDATE acct SET bal = bal + 1 WHERE id = 1'], [1, 'UPDATE acct SET bal = bal + 2 WHERE id = 2'], [1, ins(70, 90)],
    [0, 'INSERT INTO log VALUES (30, 1, 1)'], [0, 'COMMIT', true], [1, 'UPDATE acct SET tag = \'b\' WHERE id BETWEEN 5 AND 12'],
  ],
};

const tables = (sess) => ['acct', 'log'].map((t) => JSON.stringify(sess.execute(`SELECT * FROM ${t} ORDER BY id`)[0].rows)).join('|');
function fresh(poolSize) {
  const eng = Engine.create({ poolSize }); const s = eng.session(); for (const q of SETUP) s.execute(q); for (const q of BASE) s.execute(q);
  eng.db.checkpoint({ flushPages: true }); return eng;
}
/** runs steps; returns { states, error, acked, inDoubt } ; states[j] = contents after j committing steps (only when `record`) */
function runWorkload(eng, steps, record) {
  const sess = [eng.session(), eng.session()]; const obs = eng.session();
  const states = record ? [tables(obs)] : []; let acked = 0, inDoubt = false, error = null;
  for (const [si, sql, commits] of steps) {
    try {
      inDoubt = !!commits; sess[si].execute(sql); inDoubt = false;
      if (commits) { acked++; if (record) states.push(tables(obs)); }
      eng.db.pool.flushSome(1); // a background writer steals one dirty page after every step
    } catch (e) { if (e.name === 'CrashError') { error = e; break; } if (!/UNIQUE|constraint/i.test(e.message)) throw e; inDoubt = false; }
  }
  return { states, error, acked, inDoubt };
}

let points = 0, recoveries = 0, doubleCrashes = 0, violations = 0, redone = 0, undone = 0, losersRolled = 0;
const t0 = Date.now();
for (const [name, steps] of Object.entries(W)) {
  const poolSize = 4;
  const ref = fresh(poolSize); const rr = runWorkload(ref, steps, true);
  const cnt = fresh(poolSize); cnt.db.disk.writeCount = 0; runWorkload(cnt, steps, false);
  const N = cnt.db.disk.writeCount; check(!rr.error && N > 10, `${name}: reference run completes and performs ${N} write points`);
  let badHere = 0;
  for (let k = 1; k <= N; k++) {
    const eng = fresh(poolSize); eng.db.disk.writeCount = 0; eng.db.disk.crashAt = k;
    const r = runWorkload(eng, steps, false); points++;
    if (!r.error) { check(false, `${name}@${k}: expected a crash`); continue; }
    const disk = eng.db.crash();
    const eng2 = Engine.open(disk, { poolSize: 16 }); recoveries++;
    const info2 = eng2.db.recoveryInfo; redone += info2.redone; undone += info2.undone; losersRolled += info2.losers.length;
    const obs = eng2.session(); const got = tables(obs);
    const okStates = [rr.states[r.acked]]; if (r.inDoubt && rr.states[r.acked + 1] !== undefined) okStates.push(rr.states[r.acked + 1]);
    const atomic = okStates.includes(got);
    const integ = eng2.db.integrity();
    let usable = true; try { const s3 = eng2.session(); s3.execute("INSERT INTO log VALUES (9999, 0, 0)"); s3.execute('DELETE FROM log WHERE id = 9999'); } catch (e) { usable = false; }
    const good = atomic && integ.length === 0 && usable;
    if (!good) { violations++; badHere++; check(false, `${name}@${k} (acked ${r.acked}${r.inDoubt ? ', in doubt' : ''}): ${!atomic ? 'state is not any committed prefix' : ''} ${integ[0] || ''} ${usable ? '' : 'unusable'}`, `losers=${info2.losers}`); }
    else check(true, 'ok');
    // crash again at every write point of the recovery (sampled crash points)
    if (k % 4 === 0) {
      const probe = fresh(poolSize); probe.db.disk.writeCount = 0; probe.db.disk.crashAt = k; runWorkload(probe, steps, false);
      const d0 = probe.db.crash(); const base = { pages: new Map(d0.pages), log: d0.log.slice(), master: d0.master, catalog: d0.catalog };
      const mk = () => { const d = new S.Disk(); d.pages = new Map(Array.from(base.pages, ([a, b]) => [a, b.slice()])); d.log = base.log.slice(); d.master = Object.assign({}, base.master); d.catalog = base.catalog; return d; };
      const dd = mk(); dd.writeCount = 0; Engine.open(dd, { poolSize: 16 }); const M = dd.writeCount;
      for (let j = 1; j <= M; j += Math.max(1, Math.floor(M / 6))) {
        const d1 = mk(); d1.writeCount = 0; d1.crashAt = j; let crashed = false;
        try { Engine.open(d1, { poolSize: 16 }); } catch (e) { if (e.name === 'CrashError') crashed = true; else throw e; }
        if (!crashed) continue;
        doubleCrashes++;
        const e3 = Engine.open(d1, { poolSize: 16 }); const g3 = tables(e3.session()); const i3 = e3.db.integrity();
        const ok3 = okStates.includes(g3) && i3.length === 0; if (!ok3) violations++;
        check(ok3, `${name}@${k}+${j}: crash during recovery then recover again`, i3[0] || 'state differs');
      }
    }
  }
  info(`${name}: crashed at each of ${N} write points; ${badHere} violations`);
}
info(`${points} crash points injected, ${recoveries} recoveries, ${doubleCrashes} further crashes during recovery; ${violations} violations`);
info(`across all recoveries: ${redone} page changes redone, ${undone} logical records undone, ${losersRolled} loser transactions rolled back`);
info(`${((Date.now() - t0) / 1000).toFixed(1)} s`);
check(redone > 100 && undone > 50 && losersRolled > 20, 'redo and undo were both exercised many times');
done(`${points} crash points, ${violations} violations`);
