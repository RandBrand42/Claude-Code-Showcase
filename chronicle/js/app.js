/* CHRONICLE - app.js : wires the engine to the interface. One repository lives in memory; every command, edit or checkbox goes through the
 * same shell, then the graph, the work tree and the open panels are refreshed (and the graph animates what happened). */
(function () {
  'use strict';
  const Ch = window.Chron, $ = (id) => document.getElementById(id);
  const B = Ch.bytes;
  const app = { repo: null, demoRunning: false, op: null };
  window.chronicle = app; // handy for the tests and the console

  // ------------------------------------------------------------ repositories
  app.freshRepo = () => new Ch.repo.Repo({ name: 'You', email: 'you@example.invalid', startTime: Ch.seed.T0 });
  app.useRepo = (repo) => {
    app.repo = repo; app.shell.setRepo(repo); app.git = app.shell.git;
    repo.on((ev) => { app.lastEvent = ev; });
    app.tree && (app.tree.selected = null);
    app.dag.opts.repo = repo; app.dag.first = true; for (const g of app.dag.rows.values()) g.grp.remove(); app.dag.rows.clear(); for (const e of app.dag.edges.values()) e.path.remove(); app.dag.edges.clear(); for (const p of app.dag.pills.values()) p.g.remove(); app.dag.pills.clear();
    app.dag.selected = null; app.refresh(null, null, true); app.saveSoon();
  };
  app.playground = () => { const repo = app.freshRepo(); const sh = new Ch.shell.Shell(repo, { color: false }); Ch.seed.createPlayground(repo, sh); return repo; };

  // ------------------------------------------------------------ small UI helpers
  let toastT = 0;
  app.toast = (msg) => { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); };
  const mobile = () => window.matchMedia('(max-width: 1180px)').matches;
  app.setView = (v) => { $('app').dataset.view = v; for (const b of document.querySelectorAll('#bottomNav button')) b.classList.toggle('on', b.dataset.view === v); if (v === 'graph') requestAnimationFrame(() => app.dag.update()); };
  app.openPanel = (name) => {
    $('app').dataset.panel = name; for (const t of document.querySelectorAll('#sideTabs button')) t.setAttribute('aria-selected', String(t.dataset.panel === name));
    for (const p of document.querySelectorAll('.panel')) p.classList.toggle('on', p.dataset.panel === name);
    app.renderPanel(name); if (mobile()) app.setView('side');
  };
  app.renderPanel = (name) => { name = name || $('app').dataset.panel; if (name === 'stage') app.stage.render(); else if (name === 'object') app.inspector.render(); else if (name === 'conflict') app.resolver.render(); else if (name === 'tutorial') app.tutorial.render(); };
  app.openFile = (p) => { app.tree.select(p); app.editor.open(p); app.stage.show(p); app.openPanel('editor'); };
  app.afterWrite = (p, toast) => { app.refresh(); app.saveSoon(); if (toast) app.toast('Saved ' + p); };
  app.inspect = (id) => { if (app.inspector.open(id)) app.tutorial.onInspect(); if (app.dag) app.dag.select(id); };

  // ------------------------------------------------------------ refresh everything after a change
  app.refresh = (op, detail, hard) => {
    const r = app.repo, g = app.git; if (!r) return;
    const head = r.headId(), br = r.currentBranch();
    $('chipBranch').textContent = br || 'detached HEAD'; const ch = $('chipHead'); ch.textContent = head ? head.slice(0, 7) : 'no commits'; ch.dataset.hash = head || '';
    let dirty = 0; try { const st = g.statusData(); dirty = st.entries.length + st.untracked.length; } catch (e) { dirty = 0; }
    const d = $('chipDirty'); d.hidden = !dirty; d.textContent = dirty ? '+' + dirty : '';
    d.title = dirty ? dirty + ' path(s) with uncommitted changes or untracked files' : '';
    app.tree.render(); app.dag.update(op, detail); app.term.updatePrompt();
    const nconf = r.index.unmerged.size; const badge = $('conflictBadge'); badge.hidden = !nconf; badge.textContent = nconf;
    const active = $('app').dataset.panel; if (active !== 'tutorial' && active !== 'editor') app.renderPanel(active); if (app.tutorial && app.tutorial.cur !== null) app.tutorial.check();
    if (nconf && !app.autoOpenedConflict && !app.demoRunning) { app.autoOpenedConflict = true; if (active === 'tutorial' && app.tutorial.cur === null) app.openPanel('conflict'); } if (!nconf) app.autoOpenedConflict = false;
    if (hard) app.renderPanel(active);
  };
  let saveTimer = 0;
  app.saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(async () => { try { await Ch.persist.save(Ch.gitdir.exportTar(app.repo, { level: 1 })); } catch (e) { /* storage may be unavailable */ } }, 500); };

  // ------------------------------------------------------------ export / import / reset
  app.export = () => {
    const bytes = Ch.gitdir.exportTar(app.repo), url = URL.createObjectURL(new Blob([bytes], { type: 'application/x-tar' })), a = document.createElement('a');
    a.href = url; a.download = 'chronicle-repo.tar'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    app.toast(`Exported ${(bytes.length / 1024).toFixed(0)} KiB: tar -xf chronicle-repo.tar, then git log`);
  };
  app.import = () => $('importFile').click();
  $('importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { const repo = Ch.gitdir.importTar(new Uint8Array(await f.arrayBuffer()), { name: 'You', email: 'you@example.invalid' }); app.useRepo(repo); app.term.note(`Imported ${f.name}: ${repo.odb.allIds().length} objects, ${repo.refs.size} refs`); app.toast('Repository imported'); }
    catch (err) { app.toast('Could not import: ' + err.message); }
  });
  app.reset = () => { app.useRepo(app.playground()); app.term.clear(); app.term.note('The playground is back to its seeded state. Try: git log --oneline --graph --all'); };

  // ------------------------------------------------------------ the scripted history
  app.playDemo = async () => {
    const btn = $('demoBtn'); if (app.demoRunning) { app.demoRunning = false; return; }
    app.demoRunning = true; btn.querySelector('span').textContent = 'Stop'; btn.querySelector('svg').innerHTML = '<rect x="6" y="6" width="12" height="12" rx="2"/>'; app.term.input.disabled = true; app.setView('graph');
    const repo = app.freshRepo(); app.useRepo(repo); app.term.clear(); app.term.note('Playing a scripted history from an empty repository.');
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (const [kind, text] of Ch.seed.DEMO) {
      if (!app.demoRunning) break;
      if (kind === 'say') { app.term.note(text); await sleep(1300); continue; }
      await app.term.typeAndRun(text, 9); await sleep(/rebase|merge|reset/.test(text) ? 1700 : 650);
    }
    app.demoRunning = false; btn.querySelector('span').textContent = 'Play history'; btn.querySelector('svg').innerHTML = '<path d="M7 4.5v15l12-7.5z"/>'; app.term.input.disabled = false; app.refresh(); app.saveSoon();
  };

  // ------------------------------------------------------------ theme
  const setTheme = (t) => { document.documentElement.dataset.theme = t; try { localStorage.setItem('chronicle.theme', t); } catch (e) { /* ignore */ } };
  const initTheme = () => { let t = null; try { t = localStorage.getItem('chronicle.theme'); } catch (e) { /* ignore */ } if (!t) t = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; document.documentElement.dataset.theme = t; };
  initTheme();

  // ------------------------------------------------------------ build the components
  async function boot() {
    let repo = null, how = 'seeded';
    try { const saved = await Ch.persist.load(); if (saved) { repo = Ch.gitdir.importTar(saved.bytes, { name: 'You', email: 'you@example.invalid' }); how = 'restored from ' + saved.via; const g = new Ch.commands.Git(repo, { tty: false }); if (g.run('fsck').code) throw new Error('fsck failed'); } } catch (e) { repo = null; }
    const first = repo || app.playground();
    const shell = new Ch.shell.Shell(first, { color: true, hooks: {
      onEdit: (p) => app.openFile(p), onWrite: (p) => { if (app.editor.path === p) app.editor.open(p); },
      onClear: () => app.term.clear(), onTutorial: (n) => { app.openPanel('tutorial'); if (n) app.tutorial.start(Math.max(0, +n - 1)); }, onDemo: () => app.playDemo(), onExport: () => app.export(), onImport: () => app.import() } });
    app.shell = shell; app.git = shell.git; app.repo = first;
    app.term = new Ch.terminal.Terminal({ out: $('termOut'), input: $('termInput'), prompt: $('prompt'), scroller: $('term'), form: $('termForm'), shell, getRepo: () => app.repo, getBranch: () => app.repo.currentBranch(),
      onHash: (id) => app.inspect(id),
      onRun: (res, line) => { app.refresh(res.op, res.detail); app.saveSoon(); app.tutorial && app.tutorial.onCommand(line); if (res.op === 'checkout' || res.op === 'merge' || res.op === 'commit') { /* graph handles its own scroll */ } if (app.editor.path) app.editor.open(app.editor.path); } });
    app.dag = new Ch.dagview.DagView($('dag'), $('graphWrap'), { repo: first, V: Ch.revs, tip: $('dagTip'), empty: $('graphEmpty'), onSelect: (id) => { app.dag.select(id); app.inspect(id); }, onHash: (id) => app.inspect(id) });
    app.tree = new Ch.panels.FileTree(app, $('fileTree')); app.editor = new Ch.panels.Editor(app, $('panel-editor')); app.stage = new Ch.panels.StagingView(app, $('panel-stage'));
    app.inspector = new Ch.panels.Inspector(app, $('panel-object')); app.resolver = new Ch.panels.Resolver(app, $('panel-conflict')); app.tutorial = new Ch.tutorial.Tutorial(app, $('panel-tutorial'));
    first.on((ev) => { app.lastEvent = ev; });
    app.refresh(null, null, true); app.tutorial.render();
    if (how.startsWith('restored')) app.term.note('Welcome back: your repository was ' + how + '.'); else app.term.note('Welcome to Chronicle. This is a real (small) Git: try  git log --oneline --graph --all  or press T for the tutorial.');
    app.term.print('\x1b[2mhint: Tab completes, click any hash to open the object, the checkboxes in the work tree are git add.\x1b[0m');
    if (!mobile()) $('termInput').focus({ preventScroll: true });
  }

  // ------------------------------------------------------------ wiring of static controls
  $('tutBtn').addEventListener('click', () => { app.openPanel('tutorial'); app.tutorial.cur = null; app.tutorial.render(); });
  $('demoBtn').addEventListener('click', () => app.playDemo());
  $('exportBtn').addEventListener('click', () => app.export()); $('importBtn').addEventListener('click', () => app.import());
  $('resetBtn').addEventListener('click', () => app.reset());
  $('themeBtn').addEventListener('click', () => { setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'); });
  const helpEl = $('help'); const showHelp = (v) => { helpEl.hidden = !v; if (v) $('helpClose').focus(); };
  $('helpBtn').addEventListener('click', () => showHelp(true)); $('helpClose').addEventListener('click', () => showHelp(false)); helpEl.addEventListener('click', (e) => { if (e.target === helpEl) showHelp(false); });
  $('clearBtn').addEventListener('click', () => app.term.clear());
  $('fitBtn').addEventListener('click', () => app.dag.scrollToId(app.repo.headId()));
  $('ghostToggle').addEventListener('change', (e) => { app.dag.ghosts = e.target.checked; app.dag.update(); });
  $('chipHead').addEventListener('click', (e) => { const id = e.currentTarget.dataset.hash; if (id) app.inspect(id); });
  $('brand').addEventListener('click', (e) => { e.preventDefault(); app.openPanel('tutorial'); });
  $('sideTabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-panel]'); if (b) app.openPanel(b.dataset.panel); });
  $('bottomNav').addEventListener('click', (e) => { const b = e.target.closest('button[data-view]'); if (b) app.setView(b.dataset.view); });
  $('newFileBtn').addEventListener('click', () => { const name = 'untitled-' + (app.repo.work.size + 1) + '.txt'; app.repo.writeFile(name, ''); app.refresh(); app.openFile(name); app.term.note(`Created ${name}: rename it with  mv ${name} notes.txt`); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (!helpEl.hidden) showHelp(false); return; }
    const tag = (e.target.tagName || '').toLowerCase(); if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '?') { e.preventDefault(); showHelp(true); }
    else if (e.key === '`' || e.key === '/') { e.preventDefault(); if (mobile()) app.setView('term'); app.term.input.focus(); }
    else if (e.key === 't' || e.key === 'T') { app.openPanel('tutorial'); }
    else if (e.key === 'd' || e.key === 'D') { setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'); }
    else if (/^[1-5]$/.test(e.key)) app.openPanel(['tutorial', 'editor', 'stage', 'object', 'conflict'][+e.key - 1]);
  });
  let rz = 0; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => app.dag && app.dag.update(), 120); });
  boot().catch((e) => { console.error(e); document.body.insertAdjacentHTML('beforeend', '<pre style="position:fixed;inset:20px;background:#200;color:#fcc;padding:16px;overflow:auto">Chronicle failed to start: ' + String(e && e.stack || e).replace(/</g, '&lt;') + '</pre>'); });
})();
