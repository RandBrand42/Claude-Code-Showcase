/* TABULA - ui-sessions.js : two connections to a small private database, side by side, with scripted scenarios for the classic isolation
 * anomalies and a live view of the row versions (xmin / xmax) and which session can see which. Writers never wait: the second one loses. */
(function () {
  'use strict';
  const T = window.Tabula, V = T.values;
  const $ = (s) => document.querySelector(s), esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let app, eng, S = {}, scenario = null, step = 0, table = 'accounts';

  const SC = [
    { name: 'Dirty read prevented', steps: [
      ['A', 'BEGIN', 'Session A opens a transaction.'],
      ['A', 'UPDATE accounts SET balance = 999 WHERE id = 1', 'A changes Ann\'s balance but has not committed. The new version exists in the heap with xmin = A\'s transaction.'],
      ['B', 'SELECT id, balance FROM accounts WHERE id = 1', 'B still sees <b>100</b>. Its snapshot only includes transactions that committed; A\'s version is invisible to everyone else.'],
      ['A', 'ROLLBACK', 'A changes its mind. Recovery-style undo removes the new version and clears xmax on the old one.'],
      ['B', 'SELECT id, balance FROM accounts WHERE id = 1', '<b>100</b> before, during and after: nobody ever saw 999.'] ] },
    { name: 'Snapshot read (repeatable)', steps: [
      ['B', 'BEGIN', 'B starts a transaction; its snapshot is fixed at this log position.'],
      ['B', 'SELECT sum(balance) FROM accounts', 'B reads a total of <b>300</b>.'],
      ['A', 'UPDATE accounts SET balance = balance + 50 WHERE id = 2', 'A updates and commits at once (autocommit).'],
      ['B', 'SELECT sum(balance) FROM accounts', 'B <b>still sees 300</b>: its snapshot predates A\'s commit. A read-committed system would show 350 here (a non-repeatable read).'],
      ['B', 'COMMIT', 'B ends its snapshot.'],
      ['B', 'SELECT sum(balance) FROM accounts', 'A new snapshot sees A\'s change: <b>350</b>.'] ] },
    { name: 'Read committed, for contrast', steps: [
      ['B', 'BEGIN ISOLATION LEVEL READ COMMITTED', 'B asks for the weaker level: each statement takes a fresh snapshot.'],
      ['B', 'SELECT balance FROM accounts WHERE id = 1', 'B reads <b>100</b>.'],
      ['A', 'UPDATE accounts SET balance = 120 WHERE id = 1', 'A commits a change.'],
      ['B', 'SELECT balance FROM accounts WHERE id = 1', 'B now reads <b>120</b>: same transaction, two different answers. That is the <b>non-repeatable read</b> that snapshot isolation prevents.'],
      ['B', 'COMMIT', 'Done.'] ] },
    { name: 'Lost update prevented', steps: [
      ['A', 'BEGIN', 'Both sessions start a transaction.'], ['B', 'BEGIN', ''],
      ['A', 'SELECT balance FROM accounts WHERE id = 1', 'A reads 100.'], ['B', 'SELECT balance FROM accounts WHERE id = 1', 'B reads 100 too, and plans to add 20.'],
      ['A', 'UPDATE accounts SET balance = 150 WHERE id = 1', 'A adds 50 and writes 150.'], ['A', 'COMMIT', 'A commits first.'],
      ['B', 'UPDATE accounts SET balance = 120 WHERE id = 1', '<b>First committer wins.</b> B\'s write is refused: the row was changed after B\'s snapshot. Without this check B would silently overwrite A\'s +50 (a lost update).'],
      ['B', 'ROLLBACK', 'B must roll back and retry.'], ['B', 'UPDATE accounts SET balance = balance + 20 WHERE id = 1', 'The retry reads 150 and writes <b>170</b>: both updates survive.'] ] },
    { name: 'Write conflict without waiting', steps: [
      ['A', 'BEGIN', ''], ['B', 'BEGIN', ''],
      ['A', 'UPDATE accounts SET balance = balance - 10 WHERE id = 2', 'A holds an uncommitted change to Bob\'s row.'],
      ['B', 'UPDATE accounts SET balance = balance + 10 WHERE id = 2', 'B does <b>not wait</b>: it fails at once. Because nobody ever waits for a lock, a cycle of waiting transactions (a deadlock) cannot form.'],
      ['B', 'ROLLBACK', 'B gives up.'], ['A', 'COMMIT', 'A commits normally.'] ] },
    { name: 'Phantoms stay invisible', steps: [
      ['B', 'BEGIN', ''], ['B', 'SELECT count(*) FROM accounts', 'B counts <b>3</b> accounts.'],
      ['A', "INSERT INTO accounts VALUES (4, 'dee', 100)", 'A inserts a new account and commits.'],
      ['B', 'SELECT count(*) FROM accounts', 'Still <b>3</b>: the new row\'s xmin is a transaction B cannot see.'], ['B', 'COMMIT', ''], ['B', 'SELECT count(*) FROM accounts', 'Now <b>4</b>.'] ] },
    { name: 'Write skew (the anomaly SI allows)', steps: [
      ['A', 'BEGIN', 'Rule: at least one doctor must stay on call.'], ['B', 'BEGIN', ''],
      ['A', 'SELECT count(*) FROM doctors WHERE oncall', 'A sees <b>2</b> on call, so it is safe for Alice to leave.'], ['B', 'SELECT count(*) FROM doctors WHERE oncall', 'B sees 2 as well, so Bob decides he can leave too.'],
      ['A', "UPDATE doctors SET oncall = false WHERE name = 'alice'", 'A changes Alice\'s row.'], ['B', "UPDATE doctors SET oncall = false WHERE name = 'bob'", 'B changes a <i>different</i> row, so there is no write-write conflict.'],
      ['A', 'COMMIT', ''], ['B', 'COMMIT', 'Both commit.'], ['A', 'SELECT count(*) FROM doctors WHERE oncall', '<b>0</b> doctors on call: the rule is broken. Snapshot isolation does not detect read-write dependencies; serializable isolation (not implemented here) would have aborted one of them.'] ] },
  ];

  function reset() {
    eng = T.engine.Engine.create({ poolSize: 64 }); const s = eng.session();
    s.execute('CREATE TABLE accounts (id INTEGER PRIMARY KEY, owner TEXT, balance INTEGER)'); s.execute("INSERT INTO accounts VALUES (1, 'ann', 100), (2, 'bob', 100), (3, 'cy', 100)");
    s.execute('CREATE TABLE doctors (name TEXT PRIMARY KEY, oncall BOOLEAN)'); s.execute("INSERT INTO doctors VALUES ('alice', true), ('bob', true)");
    S = { A: { name: 'A', sess: eng.session() }, B: { name: 'B', sess: eng.session() } }; step = 0;
    for (const k of ['A', 'B']) { S[k].sess.analyze = false; $('#ses' + k).innerHTML = colHtml(k); wireCol(k); }
    $('#sesMid').innerHTML = `<div class="shead"><h3>Row versions</h3><select id="verTbl" aria-label="Table"><option value="accounts">accounts</option><option value="doctors">doctors</option></select></div><div class="vers" id="vers"></div>`;
    $('#verTbl').value = table; $('#verTbl').onchange = (e) => { table = e.target.value; versions(); };
    status(); versions(); note();
  }
  const colHtml = (k) => `<div class="shead"><h3>Session ${k}</h3><span class="st" id="st${k}">idle</span></div><div class="sin"><input id="in${k}" type="text" placeholder="SQL for session ${k}, Enter to run" aria-label="SQL for session ${k}" spellcheck="false" autocomplete="off"><button class="btn" id="go${k}" type="button">Run</button></div><div class="slog" id="log${k}"></div>`;
  function wireCol(k) { const inp = $('#in' + k), go = () => { const v = inp.value.trim(); if (v) { exec(k, v); inp.value = ''; } }; $('#go' + k).onclick = go; inp.onkeydown = (e) => { if (e.key === 'Enter') go(); }; }
  function status() {
    for (const k of ['A', 'B']) { const s = S[k].sess, el = $('#st' + k); if (!s.txn) { el.textContent = 'idle'; el.className = 'st'; } else if (s.txn.doomed) { el.textContent = `transaction ${s.txn.id}: FAILED`; el.className = 'st failed'; } else { el.textContent = `transaction ${s.txn.id} (${s.txn.mode === 'rc' ? 'read committed' : 'snapshot @' + s.txn.snapTs})`; el.className = 'st active'; } }
  }
  function exec(k, sql, cur) {
    const s = S[k].sess, log = $('#log' + k); const e = document.createElement('div'); e.className = 'le' + (cur ? ' cur' : ''); let html = `<div class="q">${esc(sql)}</div>`;
    try {
      const r = s.execute(sql); const last = r[r.length - 1];
      if (last.kind === 'select' && last.cols.length) { html += `<table><tr>${last.cols.map((c) => `<th>${esc(c.name)}</th>`).join('')}</tr>${last.rows.slice(0, 6).map((row) => `<tr>${row.map((v) => `<td>${esc(V.show(v))}</td>`).join('')}</tr>`).join('')}</table>`; if (last.rows.length > 6) html += `<div class="m">${last.rows.length} rows</div>`; }
      else html += `<div class="m">${esc(last.message || 'ok')}</div>`;
      e.classList.add('ok');
    } catch (x) { html += `<div class="m">${esc(x.message)}</div>`; e.classList.add('err'); }
    e.innerHTML = html; log.appendChild(e); log.scrollTop = log.scrollHeight; status(); versions();
  }
  function versions() {
    const db = eng.db, vs = db.versionsOf(table, () => true).sort((a, b) => (a.row[0] < b.row[0] ? -1 : a.row[0] > b.row[0] ? 1 : a.rid - b.rid)).slice(0, 14);
    const owner = (id) => { if (id === 1) return 'T1 bootstrap'; if (db.txm.committed(id)) return `T${id} committed`; for (const k of ['A', 'B']) if (S[k].sess.txn && S[k].sess.txn.id === id) return `T${id} open in ${k}`; return `T${id}`; };
    const visFor = (k, v) => { const s = S[k].sess; const txn = s.txn || { id: 0, ts: db.wal.tail }; return db.txm.visible({ xmin: v.xmin, xmax: v.xmax }, txn, txn.ts); };
    $('#vers').innerHTML = `<h4>newest version last, per row</h4>` + vs.map((v) => `<div class="vrow ${v.xmax === 0 ? 'live' : 'dead'}"><div class="vv">${esc(v.row.map((x) => V.show(x)).join('  |  '))}</div><div class="vt"><span>created by <b>${owner(v.xmin)}</b></span></div><div class="vt"><span>${v.xmax ? 'replaced/deleted by <b>' + owner(v.xmax) + '</b>' : '<b>current</b> version'}</span></div><div class="vis"><i class="${visFor('A', v) ? 'y' : ''}">A ${visFor('A', v) ? 'sees it' : 'does not'}</i><i class="${visFor('B', v) ? 'y' : ''}">B ${visFor('B', v) ? 'sees it' : 'does not'}</i></div></div>`).join('') || '<p class="hint">No rows.</p>';
  }
  function note(txt) { $('#scNote').innerHTML = txt || (scenario ? `<b>${esc(scenario.name)}</b> <span class="dim">&mdash; ${scenario.steps.length} steps. Press Next step.</span>` : 'Pick a scenario, or type statements in either session. Try <code>BEGIN</code>, an <code>UPDATE</code> in A, then a <code>SELECT</code> in B.'); }
  function pick(i) { reset(); scenario = SC[i]; note(); $('#scNext').disabled = false; }
  function next() {
    if (!scenario || step >= scenario.steps.length) return; const [who, sql, why] = scenario.steps[step++];
    $$('.le.cur').forEach((x) => x.classList.remove('cur')); exec(who, sql, true);
    note(`<b>Step ${step} of ${scenario.steps.length}, session ${who}:</b> <code>${esc(sql)}</code><br>${why || '<span class="dim">&nbsp;</span>'}`); $('#scNext').disabled = step >= scenario.steps.length;
  }
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  function init(a) {
    app = a; $('#scSel').innerHTML = SC.map((s, i) => `<option value="${i}">${esc(s.name)}</option>`).join('') + '<option value="-1">Free play</option>';
    $('#scSel').onchange = (e) => { const i = +e.target.value; if (i < 0) { reset(); scenario = null; note(); $('#scNext').disabled = true; } else pick(i); };
    $('#scNext').onclick = next; $('#scAll').onclick = () => { if (!scenario) return; while (step < scenario.steps.length) next(); }; $('#scReset').onclick = () => { const i = +$('#scSel').value; if (i < 0) { reset(); scenario = null; note(); } else pick(i); };
    pick(0);
  }
  function show() { if (app && eng) { status(); versions(); } }
  T.UI = T.UI || {}; T.UI.sessions = { init, show };
})();
