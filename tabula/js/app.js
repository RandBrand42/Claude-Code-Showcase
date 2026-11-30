/* TABULA - app.js : boots the engine and the dataset, wires the query view (editor, results, plan), the schema / tour / saved panels, themes,
 * the help overlay and the keyboard shortcuts. The other views (B+tree, pages, recovery, sessions) are separate modules initialised from here. */
(function () {
  'use strict';
  const T = window.Tabula, V = T.values, $ = (s, r) => (r || document).querySelector(s), $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const store = { get(k, d) { try { const v = localStorage.getItem('tabula.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem('tabula.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } } };
  const App = { engine: null, sess: null, store, modules: {}, view: 'query', ready: false };
  window.TabulaApp = App;
  const tick = () => new Promise((r) => setTimeout(r, 20));
  const fmt = (n) => Number(n).toLocaleString('en-US');

  let editor, toastTimer, lastRes = null, rt = 'results';
  const toast = (msg) => { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2400); };
  App.toast = toast; App.fmt = fmt; App.esc = esc;

  // ---------------------------------------------------------------- boot
  async function boot() {
    const msg = $('#splashMsg'), bar = $('#splashBar'); const step = (m, p) => { msg.textContent = m; bar.style.width = p + '%'; };
    step('Creating the database', 4); await tick();
    const engine = T.engine.Engine.create({ poolSize: 160 }); const Seed = T.seed; const s = engine.session();
    for (const q of Seed.DDL) s.execute(q);
    step('Generating about 50,000 invented rows', 14); await tick();
    const data = Seed.generate(); let done = 0; const names = ['authors', 'customers', 'books', 'orders', 'order_items', 'reviews'];
    const total = names.reduce((a, n) => a + data[n].length, 0);
    for (const n of names) { step(`Writing ${n} (${fmt(data[n].length)} rows) and building its indexes`, 20 + 70 * done / total); await tick(); engine.db.bulkInsert(n, data[n]); done += data[n].length; }
    step('Collecting statistics', 94); await tick(); names.forEach((n) => engine.statsFor(n));
    App.setEngine(engine); App.counts = Object.fromEntries(names.map((n) => [n, data[n].length]));
    step('Ready', 100);
  }
  App.setEngine = (engine) => {
    App.engine = engine; App.sess = engine.session(); App.sess.analyze = true; applyOpts(); App.refreshSchema(); App.refreshChip();
    for (const m of Object.values(App.modules)) if (m.engineChanged) m.engineChanged(engine);
  };
  function applyOpts() { if (!App.sess) return; App.sess.opts.join = $('#joinSel').value; App.sess.opts.enabled = $('#optChk').checked; }

  // ---------------------------------------------------------------- schema panel
  App.refreshSchema = () => {
    const el = $('#schemaList'); const open = new Set($$('#schemaList details[open]').map((d) => d.dataset.t)); const sch = App.engine.schema(); let total = 0;
    el.innerHTML = sch.map((t) => {
      let rows = t.rows; if (rows === null) { try { rows = App.engine.exec(`SELECT count(*) FROM ${t.name}`).rows[0][0]; } catch (e) { rows = 0; } } total += rows;
      const cols = t.cols.map((c) => `<li data-ins="${esc(c.name)}" title="${esc(V.typeName(c.type))}${c.def ? ', default ' + esc(c.def) : ''}"><span class="cn">${esc(c.name)}</span>${c.pk ? '<span class="tag pk">PK</span>' : ''}${t.fks.some((f) => f.cols.includes(c.name)) ? '<span class="tag fk">FK</span>' : ''}${c.notNull && !c.pk ? '<span class="tag">NN</span>' : ''}<span class="ct">${V.typeName(c.type).toLowerCase()}</span></li>`).join('');
      const ix = t.indexes.map((i) => `<li data-ins="${esc(i.name)}" title="${i.unique ? 'unique ' : ''}index"><span class="cn">${esc(i.name)}</span><span class="tag ix">${i.unique ? 'UQ' : 'IX'}</span><span class="ct">(${esc(i.cols.join(', '))})</span></li>`).join('');
      const fk = t.fks.map((f) => `<li><span class="cn" style="color:var(--dim)">${esc(f.cols.join(', '))} &rarr; ${esc(f.table)}(${esc(f.refCols.join(', '))})</span></li>`).join('');
      return `<details data-t="${t.name}"${open.has(t.name) ? ' open' : ''}><summary><svg class="caret" viewBox="0 0 10 10"><path d="M3 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg><span class="tname">${esc(t.name)}</span><em>${fmt(rows)}</em><button class="go" data-q="${t.name}" title="SELECT * FROM ${t.name}">view</button></summary><ul>${cols}${ix ? '<h4>indexes</h4>' + ix : ''}${fk ? '<h4>foreign keys</h4>' + fk : ''}${t.checks.length ? '<h4>checks</h4>' + t.checks.map((c) => `<li><span class="cn" style="color:var(--dim)">${esc(c)}</span></li>`).join('') : ''}</ul></details>`;
    }).join('');
    App.totalRows = total; $('#dbRows').textContent = fmt(total) + ' rows';
  };
  $('#schemaList').addEventListener('click', (e) => {
    const g = e.target.closest('.go'); if (g) { e.preventDefault(); editor.value = `SELECT * FROM ${g.dataset.q} LIMIT 100;`; run('run'); return; }
    const li = e.target.closest('li[data-ins]'); if (li) { editor.ta.focus(); editor.insert(li.dataset.ins); }
  });
  App.refreshChip = () => { const s = App.engine.db.pool.stats, n = s.hits + s.misses; $('#dbPool').textContent = n ? `pool ${(100 * s.hits / n).toFixed(0)}% hit` : 'pool cold'; };

  // ---------------------------------------------------------------- tour, saved
  function buildTour() {
    $('#tourList').innerHTML = T.tour.map((q, i) => `<li data-i="${i}"><button type="button">${esc(q.title)}</button><p>${esc(q.note)}</p></li>`).join('');
    $('#tourList').addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) loadTour(+li.dataset.i); });
  }
  function loadTour(i) {
    const q = T.tour[i]; $$('#tourList li').forEach((l, j) => l.classList.toggle('on', i === j));
    setView('query'); editor.value = q.sql; run('run'); setResTab(q.tab === 'plan' ? 'plan' : 'results'); closeDrawer();
    store.set('tour', i);
  }
  App.loadTour = loadTour;
  function renderSaved() {
    const sn = store.get('snippets', []), hi = store.get('history', []);
    $('#snipList').innerHTML = sn.map((s, i) => `<li><button class="it" data-sn="${i}" title="${esc(s.sql)}"><b>${esc(s.name)}</b><span>${esc(s.sql.replace(/\s+/g, ' '))}</span></button><button class="x" data-rm="${i}" aria-label="Delete snippet">&times;</button></li>`).join('');
    $('#snipHint').hidden = sn.length > 0;
    $('#histList').innerHTML = hi.length ? hi.map((h, i) => `<li><button class="it" data-hi="${i}" title="${esc(h.sql)}"><b>${h.ok ? '' : 'failed: '}${esc(h.sql.replace(/\s+/g, ' ').slice(0, 40))}</b><span>${esc(h.when)}</span></button></li>`).join('') : '<li><span class="hint">Queries you run appear here.</span></li>';
  }
  $('#pane-saved').addEventListener('click', (e) => {
    const sn = e.target.closest('[data-sn]'), hi = e.target.closest('[data-hi]'), rm = e.target.closest('[data-rm]');
    if (rm) { const a = store.get('snippets', []); a.splice(+rm.dataset.rm, 1); store.set('snippets', a); renderSaved(); return; }
    if (sn) { editor.value = store.get('snippets', [])[+sn.dataset.sn].sql; setView('query'); closeDrawer(); }
    if (hi) { editor.value = store.get('history', [])[+hi.dataset.hi].sql; setView('query'); closeDrawer(); }
  });
  function saveSnippet() {
    const sql = editor.value.trim(); if (!sql) return toast('Nothing to save');
    const a = store.get('snippets', []); const name = sql.replace(/--.*$/gm, '').replace(/\s+/g, ' ').trim().slice(0, 34) || 'query';
    if (!a.some((x) => x.sql === sql)) { a.unshift({ name, sql }); store.set('snippets', a.slice(0, 40)); }
    renderSaved(); toast('Saved to snippets'); setSidePane('saved');
  }
  function addHistory(sql, ok) {
    const h = store.get('history', []).filter((x) => x.sql !== sql); h.unshift({ sql, ok, when: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }); store.set('history', h.slice(0, 40)); renderSaved();
  }

  // ---------------------------------------------------------------- running queries
  function run(mode) {
    if (App.crashed) { toast('The database has crashed: press Recover on the Recovery tab first'); setView('wal'); return; }
    applyOpts(); editor.clearMark();
    const sel = editor.selection(); const text = (sel ? sel.text : editor.value).replace(/\s+$/, ''); const base = sel ? sel.start : 0;
    if (!text.trim()) { toast('Type some SQL first'); return; }
    const prefix = mode === 'explain' ? 'EXPLAIN ' : mode === 'analyze' ? 'EXPLAIN ANALYZE ' : ''; const src = prefix + text.replace(/;\s*$/, '');
    const msgs = []; const t0 = performance.now(); let results = [];
    try { results = App.sess.execute(src); }
    catch (e) {
      results = e.results || []; showError(e, base, prefix.length);
      for (const r of results) msgs.push({ ok: true, sql: r.sql, text: msgText(r) });
      msgs.push({ ok: false, sql: e.stmt ? e.stmt.sql : src, text: errText(e) }); renderMsgs(msgs); addHistory(text, false);
      $('#rinfo').textContent = 'error'; setResTab('msgs'); App.afterRun(); return;
    }
    $('#errBar').hidden = true;
    for (const r of results) msgs.push({ ok: true, sql: r.sql, text: msgText(r) }); renderMsgs(msgs);
    const last = results[results.length - 1]; lastRes = last; addHistory(text, true);
    T.Grid.render($('#grid'), last); T.PlanView.render($('#plan'), last.planTree ? last : null);
    $('#rcount').textContent = last.rows && last.cols.length ? fmt(last.rows.length) : ''; $('#pcount').textContent = last.planTree ? last.planTree.cost.toFixed(0) : '';
    const ms = performance.now() - t0; $('#rinfo').textContent = last.cols && last.cols.length ? `${fmt(last.rows.length)} row${last.rows.length === 1 ? '' : 's'} in ${ms < 10 ? ms.toFixed(1) : ms.toFixed(0)} ms` : `${last.message || 'done'} in ${ms.toFixed(1)} ms`;
    setResTab(last.kind === 'explain' ? 'plan' : (last.kind === 'select' ? (rt === 'plan' ? 'plan' : 'results') : 'results'));
    if (last.kind !== 'select' && last.kind !== 'explain') { if (['insert', 'update', 'delete', 'ddl'].includes(last.kind) || results.some((r) => ['ddl'].includes(r.kind))) App.refreshSchema(); }
    App.afterRun();
  }
  function updateTx() {
    const t = App.sess && App.sess.txn, chip = $('#txChip'); chip.hidden = !t; if (!t) return;
    chip.classList.toggle('failed', !!t.doomed); $('#txLabel').textContent = t.doomed ? `transaction ${t.id} FAILED: roll back` : `in transaction ${t.id} (${t.mode === 'rc' ? 'read committed' : 'snapshot'})`;
  }
  App.afterRun = () => { updateTx(); App.refreshChip(); for (const m of Object.values(App.modules)) if (m.afterQuery) m.afterQuery(); };
  const msgText = (r) => `${r.message || (r.kind === 'select' ? `${fmt(r.rows.length)} row(s)` : r.kind)}${r.ms !== undefined ? '  (' + r.ms.toFixed(1) + ' ms)' : ''}`;
  const errText = (e) => `${e.message}${e.line ? `  (line ${e.line}, column ${e.col})` : ''}`;
  function renderMsgs(list) { $('#msgs').innerHTML = list.map((m) => `<li><span class="${m.ok ? 'ok' : 'no'}">${m.ok ? 'OK' : 'ERROR'}</span><span class="sq">${esc((m.sql || '').split('\n')[0].slice(0, 90))}\n<span class="ms">${esc(m.text)}</span></span></li>`).join(''); }
  function showError(e, base, prefixLen) {
    const bar = $('#errBar'); const isSql = e && e.name === 'SqlError'; let where = '';
    if (isSql && e.line >= 1) { let line = e.line, col = e.col; if (line === 1) col = Math.max(1, col - prefixLen); editor.setMark(line, col, base); where = ` line ${line}, column ${col}`; }
    bar.hidden = false; bar.innerHTML = `<b>${isSql ? (e.kind === 'syntax' ? 'Syntax error' : e.kind === 'txn' ? 'Transaction' : e.kind === 'constraint' ? 'Constraint' : 'Error') : 'Error'}</b><span>${esc(e.message)}${where ? ' <span style="color:var(--faint)">(' + where.trim() + ')</span>' : ''}</span>`;
  }
  App.run = run; App.loadSql = (sql, go) => { editor.value = sql; if (go) run('run'); };

  const isSplit = () => window.innerWidth >= 1280;
  function setResTab(name) {
    rt = name; const split = isSplit(); $('#results').classList.toggle('split', split);
    const shown = (n) => split ? (name === 'msgs' ? n === 'msgs' : n !== 'msgs') : n === name;
    $$('#rtabs button').forEach((b) => { const on = shown(b.dataset.rt); b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    $$('.rpane').forEach((p) => p.classList.toggle('on', shown(p.id.slice(3))));
  }
  window.addEventListener('resize', () => setResTab(rt));

  // ---------------------------------------------------------------- views, theme, help, drawer
  function setView(name) {
    App.view = name; $$('#views button').forEach((b) => { const on = b.dataset.view === name; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    $$('.view').forEach((v) => { const on = v.id === 'view-' + name; v.classList.toggle('on', on); v.hidden = !on; });
    closeDrawer(); const m = App.modules[name]; if (m && m.show) m.show(); store.set('view', name);
  }
  App.setView = setView;
  function setSidePane(n) { $$('#stabs button').forEach((b) => { const on = b.dataset.pane === n; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); }); $$('.spane').forEach((p) => p.classList.toggle('on', p.id === 'pane-' + n)); }
  const openDrawer = () => { $('#side').classList.add('open'); $('#scrim').hidden = false; $('#menuBtn').setAttribute('aria-expanded', 'true'); };
  const closeDrawer = () => { $('#side').classList.remove('open'); $('#scrim').hidden = true; $('#menuBtn').setAttribute('aria-expanded', 'false'); };
  function setTheme(t, persist) { document.documentElement.dataset.theme = t; $('meta[name=theme-color]').setAttribute('content', t === 'light' ? '#edf2ef' : '#0b100e'); if (persist) store.set('theme', t); for (const m of Object.values(App.modules)) if (m.themeChanged) m.themeChanged(); }
  const toggleHelp = (on) => { const h = $('#help'); h.hidden = on === undefined ? !h.hidden : !on; if (!h.hidden) $('#helpClose').focus(); };

  function wire() {
    $('#runBtn').onclick = () => run('run'); $('#explainBtn').onclick = () => run('explain'); $('#analyzeBtn').onclick = () => run('analyze');
    $('#txCommit').onclick = () => { App.loadSql('COMMIT', true); }; $('#txRollback').onclick = () => { App.loadSql('ROLLBACK', true); };
    $('#saveBtn').onclick = saveSnippet; $('#clearBtn').onclick = () => { editor.value = ''; editor.ta.focus(); };
    $('#joinSel').onchange = applyOpts; $('#optChk').onchange = () => { applyOpts(); toast($('#optChk').checked ? 'Optimiser on' : 'Optimiser off: plans keep the written join order, no pushdown, no indexes'); };
    $$('#views button').forEach((b) => (b.onclick = () => setView(b.dataset.view))); $('#brand').onclick = (e) => { e.preventDefault(); setView('query'); };
    $$('#stabs button').forEach((b) => (b.onclick = () => setSidePane(b.dataset.pane)));
    $$('#rtabs button').forEach((b) => (b.onclick = () => setResTab(b.dataset.rt)));
    $('#themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light', true);
    $('#helpBtn').onclick = () => toggleHelp(); $('#helpClose').onclick = () => toggleHelp(false); $('#help').onclick = (e) => { if (e.target.id === 'help') toggleHelp(false); };
    $('#menuBtn').onclick = () => ($('#side').classList.contains('open') ? closeDrawer() : openDrawer()); $('#scrim').onclick = closeDrawer;
    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase(), typing = tag === 'input' || tag === 'textarea' || tag === 'select';
      if (e.key === 'Escape') { if (!$('#help').hidden) toggleHelp(false); else closeDrawer(); return; }
      if (e.altKey && /^[1-5]$/.test(e.key)) { e.preventDefault(); setView(['query', 'tree', 'pages', 'wal', 'sessions'][+e.key - 1]); return; }
      if (e.altKey && (e.key === 't' || e.key === 'T')) { e.preventDefault(); $('#themeBtn').click(); return; }
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '?' || (e.key === '/' && e.shiftKey))) { e.preventDefault(); toggleHelp(); }
    });
  }

  const DEFAULT_SQL = "SELECT c.name, c.tier, count(o.id) AS orders, round(sum(o.total)) AS spent\nFROM customers c\nJOIN orders o ON o.customer_id = c.id\nWHERE c.country = 'NO' AND c.city = 'Oslo'\nGROUP BY c.id, c.name, c.tier\nORDER BY spent DESC\nLIMIT 15;";
  // ---------------------------------------------------------------- start
  function start() {
    const saved = store.get('theme', null); setTheme(saved || (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'), false);
    editor = new T.Editor({ ta: $('#sql'), hl: $('#hl'), gutter: $('#gutter'), onRun: () => run('run'), onExplain: () => run('explain'), onAnalyze: () => run('analyze'), onSave: saveSnippet });
    App.editor = editor; buildTour(); renderSaved(); wire();
    for (const [name, mod] of Object.entries(T.UI || {})) App.modules[name] = mod;
    boot().then(() => {
      for (const m of Object.values(App.modules)) if (m.init) m.init(App);
      const q = new URLSearchParams(location.search); const view = q.get('view') || 'query'; const tour = q.get('tour');
      if (tour !== null && T.tour[+tour]) loadTour(+tour); else { editor.value = DEFAULT_SQL; run('run'); setResTab('plan'); }
      if (view !== 'query') setView(view);
      App.bootMs = Math.round(performance.now()); $('#splash').classList.add('gone'); setTimeout(() => ($('#splash').hidden = true), 400); App.ready = true;
    }).catch((e) => { console.error(e); $('#splashMsg').textContent = 'Failed to start: ' + e.message; });
  }
  start();
})();
