/* TABULA - ui-wal.js : the write-ahead log, a "crash now" button and a step-by-step replay of ARIES recovery (analysis, redo, undo) with the
 * transaction table and dirty page table. The recovery itself runs for real (Engine.open on the crashed disk); this view replays its trace. */
(function () {
  'use strict';
  const T = window.Tabula;
  const $ = (s) => document.querySelector(s), esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let app, state = 'live', crashed = null, events = [], pos = 0, timer = 0, eng2 = null, expected = null, hidePages = true, demoSessions = [], newRecs = [], redone = new Set(), counters = null, cur = 0, att = null, dpt = null, verify = null;

  const desc = (r) => {
    switch (r.type) {
      case 'page': return `page ${r.page}: ${r.after.length} bytes at +${r.off}`;
      case 'hins': return `${r.table}: insert tuple at ${Math.floor(r.rid / 4096)}:${r.rid % 4096}`;
      case 'hxmax': return `${r.table}: row ${Math.floor(r.rid / 4096)}:${r.rid % 4096} deleted by txn ${r.new}`;
      case 'iins': return `${r.index}: insert key ${JSON.stringify(r.key)}`;
      case 'clr': return `undo of LSN ${r.undid} (${r.of}); next to undo: ${r.undoNext || 'none'}`;
      case 'begin': return `transaction ${r.txn} starts writing`; case 'commit': return `COMMIT, log flushed here`; case 'abort': return 'ROLLBACK begins'; case 'end': return 'transaction finished';
      case 'ckpt': return `checkpoint: ${r.att.length} active transaction(s), ${Object.keys(r.dpt).length} dirty page(s)`;
    }
    return r.type;
  };
  function listHtml(recs, flushedTo, startLsn, extraCls) {
    let from = 0; if (startLsn !== undefined) { const i = recs.findIndex((r) => r.lsn >= startLsn); from = i < 0 ? recs.length : i; } else from = Math.max(0, recs.length - 320);
    let h = '';
    for (let i = from; i < recs.length; i++) {
      const r = recs[i]; if (hidePages && r.type === 'page' && !(cur && r.lsn === cur)) continue;
      const cls = ['wr', r.type, r.lsn <= flushedTo ? 'flushed' : '', r.lsn === cur ? 'cur' : '', redone.has(r.lsn) ? 'done-redo' : '', r.isNew ? 'new' : '', extraCls || ''].filter(Boolean).join(' ');
      h += `<div class="${cls}" data-l="${r.lsn}"><span class="l">${r.lsn}</span><span class="tx">${r.txn ? 'T' + r.txn : ''}</span><span class="ty">${r.type === 'page' ? 'page' : r.type}</span><span class="de">${esc(desc(r))}</span></div>`;
    }
    return h;
  }
  function renderList() {
    const el = $('#walList'); const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (state === 'live') {
      const w = app.engine.db.wal, ck = app.engine.db.disk.master.ckpt || 0;
      el.innerHTML = listHtml(w.recs, w.flushed, Math.max(1, ck - 2)); $('#walInfo').textContent = `${w.tail} records, flushed up to LSN ${w.flushed}${w.tail > w.flushed ? ` (${w.tail - w.flushed} only in memory)` : ''}`;
      if (atEnd || !el.scrollTop) el.scrollTop = el.scrollHeight;
    } else {
      const lost = crashed.recs.length - crashed.flushed;
      el.innerHTML = listHtml(crashed.recs.slice(0, crashed.flushed), crashed.flushed, Math.max(1, crashed.ckpt - 2)) +
        `<div class="wr crashline"><span class="de">CRASH. ${lost} log record(s) and ${crashed.dirty} modified page(s) were only in memory and are gone.</span></div>` + listHtml(newRecs, Infinity, 0);
      $('#walInfo').textContent = `${crashed.flushed} records on disk; ${lost} were still in memory when the power went${newRecs.length ? `; recovery appended ${newRecs.length}` : ''}`;
      const c = el.querySelector('.cur'); if (c) c.scrollIntoView({ block: 'nearest' }); else if (newRecs.length) el.scrollTop = el.scrollHeight;
    }
  }
  function setState(s) {
    state = s; const lab = { live: 'running', crashed: 'CRASHED: memory lost', recovering: 'recovering...', recovered: 'recovered' }[s]; const el = $('#walState'); el.textContent = lab; el.className = 'walstate' + (s === 'crashed' ? ' crashed' : s === 'recovered' ? ' ok' : '');
    $('#walDemo').disabled = s !== 'live'; $('#walCkpt').disabled = s !== 'live'; $('#walCrash').disabled = s !== 'live'; $('#walRecover').disabled = s !== 'crashed'; $('#walStep').disabled = s !== 'recovering'; $('#walPlay').disabled = s !== 'recovering';
    app.crashed = s === 'crashed' || s === 'recovering';
  }
  const q1 = (sess, sql) => sess.execute(sql)[0].rows[0][0];
  const checks = (sess) => ({ stock: q1(sess, 'SELECT sum(stock) FROM books WHERE id <= 5'), cancelled: q1(sess, "SELECT count(*) FROM orders WHERE status = 'cancelled' AND id <= 80"), express: q1(sess, "SELECT count(*) FROM orders WHERE shipping = 'express' AND id BETWEEN 61 AND 80"), reviews: q1(sess, "SELECT count(*) FROM reviews WHERE body = 'Crash test'") });

  function demo() {
    const e = app.engine, db = e.db; for (const s of demoSessions) if (s.txn) { try { s.execute('ROLLBACK'); } catch (x) { /* ignore */ } } demoSessions = [];
    const a = e.session(), b = e.session(), c = e.session(); demoSessions.push(a, b, c);
    a.execute('BEGIN'); a.execute('UPDATE books SET stock = stock + 10 WHERE id <= 5'); a.execute('COMMIT');
    db.checkpoint();
    b.execute('BEGIN'); b.execute("UPDATE orders SET status = 'cancelled' WHERE id <= 60");
    c.execute('BEGIN'); c.execute("INSERT INTO reviews (book_id, customer_id, stars, posted, body) VALUES (7, 12, 5, '2026-11-28', 'Crash test')"); c.execute('COMMIT');
    db.pool.flushSome(4);
    b.execute("UPDATE orders SET shipping = 'express' WHERE id BETWEEN 61 AND 80");
    expected = checks(e.session()); setState('live'); renderList(); renderTables(); $('#recov').innerHTML = phases(); app.toast('Three transactions ran: two committed, one still open. Now press Crash now.'); $('#walTables').innerHTML = '<p class="hint">The demo ran: <b>T1</b> updated five books and committed, <b>T2</b> inserted a review and committed, <b>T3</b> is still cancelling orders and has not committed. A background writer already pushed some dirty pages (including pages T3 touched) to disk. Press <b>Crash now</b>.</p>';
    $('#walList').scrollTop = 1e9;
  }
  function crash() {
    const e = app.engine, db = e.db; if (!db.wal.tail) return;
    if (!expected) { demo(); }
    const dirty = Array.from(db.pool.frames.values()).filter((f) => f.dirty).length; const recs = db.wal.recs.slice(), flushed = db.wal.flushed;
    const disk = db.crash(); crashed = { disk, recs, flushed, dirty, ckpt: db.disk.master.ckpt || 0 }; newRecs = []; redone = new Set(); cur = 0;
    setState('crashed'); renderList(); $('#recov').innerHTML = phases(); $('#walTables').innerHTML = `<p class="hint">Power lost. Gone from memory: <b>${recs.length - flushed}</b> log records that were not yet flushed, <b>${dirty}</b> modified pages that were never written, and every open transaction. What is on disk: the flushed log (up to LSN ${flushed}) and whatever pages the buffer pool had already written. Press <b>Recover</b>.</p>`;
    $('#recov').innerHTML = phases();
  }
  function phases(ph) {
    const c = counters || { scanned: 0, losers: 0, winners: 0, applied: 0, skipped: 0, undone: 0, clrs: 0 }; const row = (key, title, text, stat) => `<div class="phase ${ph === key ? 'on' : ph && ['analysis', 'redo', 'undo', 'done'].indexOf(ph) > ['analysis', 'redo', 'undo'].indexOf(key) ? 'done' : ''}"><b>${title}</b><span>${text}</span><em>${stat}</em></div>`;
    return row('analysis', '1 Analysis', 'scan the log from the last checkpoint; rebuild the transaction table and the dirty page table; find which transactions committed', counters ? `${c.scanned} records` : '') +
      row('redo', '2 Redo', 'repeat history: re-apply every logged page change whose page on disk is older than the log record, for ALL transactions', counters ? `${c.applied} applied, ${c.skipped} skipped` : '') +
      row('undo', '3 Undo', 'roll back the transactions that never committed, newest change first, writing a compensation record (CLR) for each step', counters ? `${c.undone} undone` : '') +
      (verify ? verify : '');
  }
  function renderTables() {
    if (!att && !dpt) { $('#walTables').innerHTML = '<p class="hint">The transaction table (who is still running) and the dirty page table (which pages may differ from disk) appear here during recovery.</p>'; return; }
    let h = '<table><tr><th>transaction</th><th>outcome</th></tr>';
    for (const [t, kind] of att || []) h += `<tr><td>T${t}</td><td class="${kind === 'loser' ? 'bad' : 'ok'}">${kind === 'loser' ? 'never committed: roll back' : 'committed: keep'}</td></tr>`;
    h += '</table><table><tr><th>dirty page</th><th>recLSN (oldest change not on disk)</th></tr>';
    for (const [p, l] of (dpt || []).slice(0, 10)) h += `<tr><td>page ${p}</td><td>${l}</td></tr>`; if ((dpt || []).length > 10) h += `<tr><td colspan="2">... and ${dpt.length - 10} more</td></tr>`;
    $('#walTables').innerHTML = h + '</table>';
  }
  function recover() {
    if (state !== 'crashed') return; events = []; pos = 0; counters = { scanned: 0, losers: 0, winners: 0, applied: 0, skipped: 0, undone: 0, clrs: 0 }; att = null; dpt = null; verify = null; newRecs = []; redone = new Set();
    try { eng2 = T.engine.Engine.open(crashed.disk, { poolSize: 160 }, (ev) => events.push(ev)); } catch (e) { app.toast('Recovery failed: ' + e.message); console.error(e); return; }
    setState('recovering'); $('#recov').innerHTML = phases('analysis'); renderTables(); renderList(); app.toast('Recovery is ready to replay: press Step or Play');
  }
  const INTERESTING = (ev) => ev.step === 'start' || ev.step === 'done' || ev.step === 'apply' || ev.step === 'undo' || ev.step === 'end' || ev.phase === 'done';
  function apply(ev) {
    const c = counters; cur = ev.lsn || cur;
    if (ev.phase === 'analysis') { if (ev.step === 'rec') c.scanned++; if (ev.step === 'done') { c.losers = ev.losers.length; c.winners = ev.winners.length; att = ev.losers.map((t) => [t, 'loser']).concat(ev.winners.map((t) => [t, 'winner'])); dpt = ev.dpt.slice().sort((a, b) => a[1] - b[1]); renderTables(); } }
    else if (ev.phase === 'redo') { if (ev.step === 'apply') { c.applied++; redone.add(ev.lsn); } if (ev.step === 'skip') c.skipped++; }
    else if (ev.phase === 'undo') { if (ev.step === 'undo') { c.undone++; c.clrs++; const rec = eng2.db.wal.get(ev.clr); if (rec) newRecs.push(Object.assign({}, rec, { isNew: true })); } }
    $('#recov').innerHTML = phases(ev.phase === 'done' ? 'done' : ev.phase);
  }
  function finish() {
    clearInterval(timer); timer = 0; cur = 0; const db2 = eng2.db; const info = db2.recoveryInfo; const integ = db2.integrity();
    const s = eng2.session(); let after; try { after = checks(s); } catch (e) { after = {}; }
    const ok = (a, b) => (a === b ? '<td class="ok">same</td>' : '<td class="bad">DIFFERENT</td>'); const rows = [['books 1-5 stock (committed +50)', 'stock'], ['orders cancelled by the open transaction', 'cancelled'], ['orders set to express by it', 'express'], ['review from the 2nd committed transaction', 'reviews']];
    verify = `<div class="phase done" style="display:block"><b style="display:block;flex:none">Result</b><table style="width:100%;font:11.5px var(--mono);margin-top:4px"><tr><th style="text-align:left;color:var(--faint)">check</th><th style="text-align:left;color:var(--faint)">before crash</th><th style="text-align:left;color:var(--faint)">after recovery</th><th></th></tr>${rows.map(([l, k]) => `<tr><td>${l}</td><td>${expected ? expected[k] : '?'}</td><td>${after[k]}</td>${expected ? ok(expected[k], after[k]) : '<td></td>'}</tr>`).join('')}</table><div style="margin-top:6px;color:var(--dim)">${info.losers.length} unfinished transaction(s) rolled back, ${info.winners.length} transaction(s) that committed after the checkpoint kept (earlier commits were already safe on disk). Integrity check (B+trees and indexes vs heap): <b class="${integ.length ? 'bad' : 'ok'}" style="color:var(--${integ.length ? 'bad' : 'good'})">${integ.length ? integ.length + ' problem(s)' : 'passed'}</b>.</div></div>`;
    $('#recov').innerHTML = phases('done'); crashed.recs = crashed.recs; app.setEngine(eng2); setState('recovered'); newRecs = db2.wal.recs.slice(crashed.recs.length).map((r) => Object.assign({}, r, { isNew: true })); renderList(); app.toast('Recovered: committed work kept, unfinished work rolled back');
    expected = null;
  }
  function stepOnce() {
    if (state !== 'recovering') return; let n = 0;
    while (pos < events.length && n < 40) { const ev = events[pos++]; apply(ev); n++; if (INTERESTING(ev) && ev.step !== 'start') break; }
    renderList(); if (pos >= events.length) finish();
  }
  function play() {
    if (timer) { clearInterval(timer); timer = 0; $('#walPlay').textContent = 'Play'; return; }
    $('#walPlay').textContent = 'Pause'; const per = Math.max(1, Math.ceil(events.length / 90));
    timer = setInterval(() => { for (let i = 0; i < per && pos < events.length; i++) apply(events[pos++]); renderList(); if (pos >= events.length) { $('#walPlay').textContent = 'Play'; finish(); } }, 70);
  }
  function init(a) {
    app = a;
    const bar = document.querySelector('#view-wal .tbar'); const lab = document.createElement('label'); lab.className = 'opt chk'; lab.innerHTML = '<input type="checkbox" id="walHide" checked><span>Hide page-change records</span>'; bar.insertBefore(lab, bar.querySelector('.grow'));
    $('#walHide').onchange = (e) => { hidePages = e.target.checked; renderList(); };
    $('#walDemo').onclick = demo; $('#walCkpt').onclick = () => { const l = app.engine.db.checkpoint({ flushSome: 0 }); app.toast('Checkpoint written at LSN ' + l); renderList(); };
    $('#walCrash').onclick = crash; $('#walRecover').onclick = recover; $('#walStep').onclick = stepOnce; $('#walPlay').onclick = play;
    setState('live'); $('#recov').innerHTML = phases(); renderTables();
  }
  let first = true;
  function show() { if (!app) return; if (first && state === 'live') { first = false; try { demo(); } catch (e) { console.error(e); } } if (state === 'live') renderList(); }
  T.UI = T.UI || {}; T.UI.wal = { init, show, afterQuery() { if (app && app.view === 'wal' && state === 'live') renderList(); }, engineChanged() { if (app && state === 'live') renderList(); } };
})();
