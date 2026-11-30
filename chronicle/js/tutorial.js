/* CHRONICLE - tutorial.js : ten guided scenarios. Each one builds its own small repository, then walks through the steps; a step is ticked
 * automatically when the repository reaches the state it describes. Commands in the text are buttons that type themselves into the terminal. */
(function (root, factory) { root.Chron = root.Chron || {}; root.Chron.tutorial = factory(root.Chron); })(typeof window !== 'undefined' ? window : globalThis, function (Ch) {
  'use strict';
  const F = Ch.seed.FILES, B = Ch.bytes, V = Ch.revs;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---- helpers to build the starting repositories
  const commit = (x, msg, files) => { for (const [p, t] of Object.entries(files || {})) x.repo.writeFile(p, t); x.run('git add -A'); x.run(`git commit -m "${msg}"`); };
  function base(x, n) {
    commit(x, 'Initial commit: README and package manifest', { 'README.md': F['README.md'], 'package.json': F['package.json'], '.gitignore': F['.gitignore'] });
    commit(x, 'Add mean and median', { 'src/stats.js': F['src/stats.js'], 'src/index.js': F['src/index.js'] });
    commit(x, 'Add number formatting helper', { 'src/format.js': F['src/format.js'] });
    if (n > 3) commit(x, 'Add first tests', { 'test/stats.test.js': F['test/stats.test.js'] });
    if (n > 4) commit(x, 'Document usage', { 'docs/usage.md': '# Using Tally\n\nRequire the package and call the functions you need.\n' });
  }
  const read = (repo, p) => { const f = repo.work.get(p); return f ? B.text(f.data) : ''; };
  const head = (repo) => repo.headId(), parents = (repo) => (repo.headId() ? repo.readCommit(repo.headId()).parents : []);
  const tip = (repo, b) => repo.getRef('refs/heads/' + b);
  const branch = (repo) => repo.currentBranch();

  const SC = [
    { id: 'first', title: 'Your first commit', blurb: 'Stage files, then record a snapshot.', setup(x) { for (const k of ['README.md', 'package.json', '.gitignore', 'src/stats.js']) x.repo.writeFile(k, F[k]); },
      steps: [
        { title: 'See what Git sees', text: 'Four files exist, but Git tracks none of them yet. <code>git status</code> lists them as <b>untracked</b>.', cmds: ['git status'], done: (c) => c.did(/\bstatus\b/) },
        { title: 'Stage some files', text: '<code>git add</code> copies a file\'s current content into the <b>index</b>, the staging area. You can also tick the checkbox next to a file in the work tree.', cmds: ['git add README.md src'], done: (c) => c.repo.index.size >= 2 },
        { title: 'Record the snapshot', text: '<code>git commit</code> turns the index into a tree, wraps it in a commit object and moves the branch. Watch the first node appear in the graph.', cmds: ['git commit -m "My first commit"'], done: (c) => !!head(c.repo) },
        { title: 'Open the objects', text: 'A commit is just a small text file named by its SHA-1. Click the hash in the graph (or run the command) to see its bytes and how the name was computed.', cmds: ['git cat-file -p HEAD'], done: (c) => c.did(/cat-file/) || c.inspected }] },
    { id: 'branch', title: 'Branching', blurb: 'A branch is a movable label.', setup(x) { base(x, 3); },
      steps: [
        { title: 'Create and enter a branch', text: '<code>git switch -c</code> creates a label on the current commit and moves <b>HEAD</b> onto it. No files are copied.', cmds: ['git switch -c experiment'], done: (c) => branch(c.repo) === 'experiment' },
        { title: 'Commit on the branch', text: 'Change a file and commit. Only <code>experiment</code> moves; <code>main</code> stays where it was.', cmds: ['echo "// experiment: fancier mean" >> src/stats.js', 'git commit -am "Try a fancier mean"'], done: (c) => tip(c.repo, 'experiment') !== tip(c.repo, 'main') },
        { title: 'Switch back', text: 'Switching rewrites the work tree to match the other branch. Run <code>cat src/stats.js</code> afterwards: your experiment is gone from the files, not from history.', cmds: ['git switch main', 'cat src/stats.js'], done: (c) => branch(c.repo) === 'main' && c.did(/switch (main|-)/) },
        { title: 'See both lines of history', text: 'The graph now has two lanes.', cmds: ['git log --oneline --graph --all'], done: (c) => c.did(/log/) }] },
    { id: 'ff', title: 'Fast-forward or merge?', blurb: 'When Git can just move a label, and when it must make a merge commit.', setup(x) { base(x, 3); x.run('git switch -c quick'); commit(x, 'Tweak the readme', { 'README.md': F['README.md'] + '\nMore soon.\n' }); x.run('git switch main'); x.run('git switch -c big'); commit(x, 'Add usage docs', { 'docs/usage.md': '# Using Tally\n' }); x.run('git switch main'); },
      steps: [
        { title: 'Merge a branch that is simply ahead', text: '<code>quick</code> is just one commit ahead of <code>main</code>. Nothing has diverged, so Git only has to <b>fast-forward</b> the label.', cmds: ['git merge quick'], done: (c) => tip(c.repo, 'main') === tip(c.repo, 'quick') },
        { title: 'Merge a diverged branch', text: '<code>big</code> was forked before that happened, so both sides have new commits. Git builds a <b>merge commit</b> with two parents.', cmds: ['git merge big -m "Merge big"'], done: (c) => parents(c.repo).length === 2 },
        { title: 'Look at the shape', text: 'The merge draws a second edge.', cmds: ['git log --oneline --graph'], done: (c) => c.did(/log/) }] },
    { id: 'conflict', title: 'Resolve a conflict', blurb: 'Two edits to one line, and you decide.', setup(x) { base(x, 3); x.run('git switch -c feature'); commit(x, 'Return a number from formatNumber', { 'src/format.js': F['src/format.js'].replace('return n.toFixed(digits);', 'return Number(n.toFixed(digits));') }); x.run('git switch main'); commit(x, 'Pad formatted numbers', { 'src/format.js': F['src/format.js'].replace('return n.toFixed(digits);', 'return n.toFixed(digits).padStart(8);') }); },
      steps: [
        { title: 'Start the merge', text: 'Both branches changed the same line of <code>src/format.js</code>. Git cannot choose, so it stops and marks the file.', cmds: ['git merge feature'], done: (c) => !!c.repo.state.merge },
        { title: 'Decide', text: 'Open the <b>Conflicts</b> tab. Pick ours, theirs or both for the hunk (or edit the file by hand). The markers disappear.', cmds: ['git diff'], panel: 'conflict', done: (c) => c.repo.state.merge && !/^<{7}/m.test(read(c.repo, 'src/format.js')) },
        { title: 'Mark it resolved', text: '<code>git add</code> on the file replaces the three conflict stages in the index with your version.', cmds: ['git add src/format.js'], done: (c) => c.repo.state.merge && c.repo.index.unmerged.size === 0 },
        { title: 'Finish the merge', text: 'The commit message was prepared for you.', cmds: ['git commit'], done: (c) => !c.repo.state.merge && parents(c.repo).length === 2 }] },
    { id: 'rebase', title: 'Rebase vs merge', blurb: 'Replay commits instead of merging.', setup(x) { base(x, 3); x.run('git switch -c feature'); for (const [i, t] of ['Add usage guide', 'Document mean', 'Document median'].entries()) commit(x, t, { 'docs/usage.md': '# Using Tally\n' + '\nline '.repeat(i + 1) + '\n' }); x.run('git switch main'); commit(x, 'Add first tests', { 'test/stats.test.js': F['test/stats.test.js'] }); commit(x, 'Note the project status', { 'README.md': F['README.md'] + '\nEarly days.\n' }); },
      steps: [
        { title: 'Two histories', text: '<code>main</code> moved on while <code>feature</code> was being written. A merge would tie them together with a new commit.', cmds: ['git log --oneline --graph --all'], done: (c) => c.did(/log/) },
        { title: 'Go to the feature', text: '', cmds: ['git switch feature'], done: (c) => branch(c.repo) === 'feature' },
        { title: 'Replay it on main', text: '<code>git rebase main</code> takes each feature commit in turn and re-applies it on top of <code>main</code>. The new commits are copies: same changes, new parents, new hashes. Watch them appear one by one.', cmds: ['git rebase main'], done: (c) => c.repo.getRef('refs/heads/feature') && V.isAncestor(c.repo, tip(c.repo, 'main'), tip(c.repo, 'feature')) },
        { title: 'Fast-forward main', text: 'History is now a straight line, so merging is a fast-forward.', cmds: ['git switch main', 'git merge feature'], done: (c) => tip(c.repo, 'main') === tip(c.repo, 'feature') && branch(c.repo) === 'main' }] },
    { id: 'detached', title: 'Detached HEAD', blurb: 'Standing on a commit instead of a branch.', setup(x) { base(x, 4); },
      steps: [
        { title: 'Check out an old commit', text: 'Giving a commit instead of a branch name detaches <b>HEAD</b>: it points at the commit directly.', cmds: ['git checkout HEAD~2'], done: (c) => !c.repo.head.ref },
        { title: 'Commit while detached', text: 'The commit is created, but no branch label follows it.', cmds: ['echo "// scratch idea" >> README.md', 'git commit -am "A scratch idea"'], done: (c) => !c.repo.head.ref && c.repo.headId() !== tip(c.repo, 'main') && !!c.did(/commit/) },
        { title: 'Walk away', text: 'Going back to <code>main</code> leaves the scratch commit unreachable. It fades in the graph: only the reflog still remembers it.', cmds: ['git switch main'], done: (c) => branch(c.repo) === 'main' && c.did(/switch main|checkout main/) },
        { title: 'Rescue it', text: '<code>HEAD@{1}</code> is "where HEAD was one move ago". Give it a branch label and it is safe.', cmds: ['git branch rescue HEAD@{1}', 'git log --oneline --all'], done: (c) => !!c.repo.getRef('refs/heads/rescue') && c.repo.getRef('refs/heads/rescue') !== tip(c.repo, 'main') }] },
    { id: 'reset', title: 'Reset: soft, mixed, hard', blurb: 'Three ways to move a branch back.', setup(x) { base(x, 4); },
      steps: [
        { title: 'Make a mistake', text: 'Commit something you are about to regret.', cmds: ['echo "oops: debugging output" >> README.md', 'git commit -am "Oops"'], done: (c) => c.did(/Oops/) && /oops/.test(read(c.repo, 'README.md')) },
        { title: 'Soft reset', text: '<code>--soft</code> moves the branch only. The work tree and the index keep your change, so it is still staged. Open the <b>Staging</b> tab to see the three places.', cmds: ['git reset --soft HEAD~1'], panel: 'stage', done: (c) => c.did(/--soft/) && c.git.statusData().entries.some((e) => e.x === 'M') },
        { title: 'Mixed reset', text: 'The default also resets the index, so the change is back to unstaged.', cmds: ['git reset'], done: (c) => c.did(/reset$|reset --mixed/) && c.git.statusData().entries.some((e) => e.y === 'M' && e.x === ' ') },
        { title: 'Hard reset', text: '<code>--hard</code> also overwrites the work tree: the change is gone for good (uncommitted work cannot be recovered).', cmds: ['git reset --hard'], done: (c) => c.did(/--hard/) && !/oops/.test(read(c.repo, 'README.md')) }] },
    { id: 'stash', title: 'Stash', blurb: 'Park unfinished work.', setup(x) { base(x, 3); x.run('git switch -c other'); commit(x, 'Change the readme heading', { 'README.md': F['README.md'].replace('# Tally', '# Tally (other)') }); x.run('git switch main'); x.repo.writeFile('README.md', F['README.md'].replace('# Tally', '# Tally, half edited')); },
      steps: [
        { title: 'Try to switch with a dirty tree', text: 'README.md has uncommitted edits, and <code>other</code> changes the same file. Git refuses rather than lose your work.', cmds: ['git switch other'], done: (c) => c.did(/switch other/) && branch(c.repo) === 'main' },
        { title: 'Stash the work', text: '<code>git stash</code> saves the index and work tree as commits on a hidden ref and restores a clean tree.', cmds: ['git stash'], done: (c) => !!c.repo.getRef('refs/stash') },
        { title: 'Switch freely', text: '', cmds: ['git switch other', 'git switch main'], done: (c) => c.did(/switch other/) && branch(c.repo) === 'main' && c.did(/switch main/) },
        { title: 'Bring the work back', text: '<code>git stash pop</code> merges the saved changes into the current tree and drops the stash.', cmds: ['git stash pop'], done: (c) => !c.repo.getRef('refs/stash') && /half edited/.test(read(c.repo, 'README.md')) }] },
    { id: 'bisect', title: 'Bisect a bug', blurb: 'Binary search through history.', setup(x) { x.repo.writeFile('config.ini', '[tally]\nmode = safe\n'); x.run('git add -A'); x.run('git commit -m "Add config"'); x.run('git tag v1.0'); for (let i = 2; i <= 12; i++) { const bug = i === 8; commit(x, bug ? 'Tune the mode for speed' : `Update notes ${i}`, { 'config.ini': `[tally]\nmode = ${i >= 8 ? 'fast' : 'safe'}\nrevision = ${i}\n`, 'notes.txt': `note ${i}\n` }); } },
      steps: [
        { title: 'Start bisecting', text: 'Something broke between <code>v1.0</code> and now: the config no longer says <code>mode = safe</code>. Tell Git what you know.', cmds: ['git bisect start', 'git bisect bad', 'git bisect good v1.0'], done: (c) => !!c.repo.state.bisect && !!c.repo.state.bisect.bad && c.repo.state.bisect.good.length > 0 },
        { title: 'Let Git test it', text: 'Git checks out the middle commit and runs your test. Exit code 0 means good, non-zero means bad. About log2(12) steps.', cmds: ['git bisect run grep -q "mode = safe" config.ini'], done: (c) => !!(c.repo.state.bisect && c.repo.state.bisect.found) },
        { title: 'Read the verdict', text: 'The first bad commit is "Tune the mode for speed". Click its hash to open it.', cmds: ['git bisect log'], done: (c) => c.did(/bisect log/) || c.inspected },
        { title: 'Come back', text: '', cmds: ['git bisect reset'], done: (c) => !c.repo.state.bisect && !!c.repo.head.ref }] },
    { id: 'reflog', title: 'Recover a lost commit', blurb: 'Nothing is lost until it is garbage collected.', setup(x) { base(x, 5); },
      steps: [
        { title: 'Throw commits away', text: 'Reset the branch three commits back. In the graph they turn into faded ghosts: no branch reaches them any more.', cmds: ['git reset --hard HEAD~3'], done: (c) => c.did(/reset --hard HEAD~3/) },
        { title: 'Ask the reflog', text: 'Every move of HEAD is logged. <code>HEAD@{1}</code> is where you were before the reset.', cmds: ['git reflog'], done: (c) => c.did(/reflog/) },
        { title: 'Put it back', text: 'Reset to the logged position. The ghosts solidify again.', cmds: ['git reset --hard HEAD@{1}'], done: (c) => c.did(/HEAD@\{1\}/) && c.repo.reflog('HEAD').length > 0 && V.walk(c.repo, { include: [c.repo.headId()] }).length >= 5 }] },
  ];

  class Tutorial {
    constructor(app, root) {
      this.app = app; this.root = root; this.cur = null; this.step = 0; this.hist = []; this.completed = new Set(); this.inspected = false;
      try { this.completed = new Set(JSON.parse(localStorage.getItem('chronicle.tutorial') || '[]')); } catch (e) { /* ignore */ }
      root.addEventListener('click', (e) => {
        const s = e.target.closest('[data-sc]'); if (s) { this.start(+s.dataset.sc); return; }
        const c = e.target.closest('[data-run]'); if (c) { this.app.term.typeAndRun(c.dataset.run, 12).then(() => this.check()); const st = this.cur && SC[this.cur].steps[this.step]; if (st && st.panel) this.app.openPanel(st.panel); return; }
        if (e.target.closest('[data-back]')) { this.cur = null; this.render(); return; } if (e.target.closest('[data-restart]')) this.start(this.cur); if (e.target.closest('[data-next]')) this.start((this.cur + 1) % SC.length);
        const st = e.target.closest('[data-panel]'); if (st) this.app.openPanel(st.dataset.panel);
      });
    }
    ctx() { const self = this; return { repo: this.app.repo, git: this.app.git, hist: this.hist, did: (re) => this.hist.some((l) => re.test(l)), get inspected() { return self.inspected; } }; }
    list() {
      this.root.innerHTML = `<div class="tut-head"><h3 style="margin:0">Guided tutorial</h3><span class="chip">${this.completed.size} of ${SC.length} done</span></div><p>Ten short scenarios. Each one builds its own small repository, so you can break things freely. The step you are on lights up and ticks itself when the repository gets there.</p><div class="tut-list">${SC.map((s, i) => `<button type="button" class="tut-item ${this.completed.has(s.id) ? 'done' : ''}" data-sc="${i}"><span class="n">${this.completed.has(s.id) ? '&#10003;' : i + 1}</span><span><b>${esc(s.title)}</b><span>${esc(s.blurb)}</span></span></button>`).join('')}</div><p class="hint" style="margin-top:12px">Or ignore all this and just type: the terminal is a real (if small) Git.</p>`;
    }
    start(i) {
      const sc = SC[i]; sc.steps.forEach((st) => { st.ok = false; st.reset = true; }); this.cur = i; this.step = 0; this.hist = []; this.inspected = false; const repo = this.app.freshRepo(); const x = Ch.seed.runner(repo, new Ch.shell.Shell(repo, { color: false }), Ch.seed.T0 - 86400 * 3);
      x.at(Ch.seed.T0 - 86400 * 3); sc.setup(x); this.app.useRepo(repo); this.app.term.note(`Tutorial ${i + 1}: ${sc.title}`); this.app.openPanel('tutorial'); this.render();
    }
    onCommand(line) { if (this.cur === null) return; this.hist.push(line); this.check(); }
    onInspect() { this.inspected = true; if (this.cur !== null) this.check(); }
    check() {
      if (this.cur === null) return; const sc = SC[this.cur], c = this.ctx(); let changed = false;
      sc.steps.forEach((s) => { if (!s.ok) { let ok = false; try { ok = !!s.done(c); } catch (e) { ok = false; } if (ok) { s.ok = true; changed = true; } } });
      // ticking a later step also ticks the earlier ones (you may have skipped ahead)
      const lastOk = sc.steps.map((s) => !!s.ok).lastIndexOf(true); for (let i = 0; i < lastOk; i++) if (!sc.steps[i].ok) { sc.steps[i].ok = true; changed = true; }
      // the current step is the first one not ticked
      const next = sc.steps.findIndex((s) => !s.ok); this.step = next < 0 ? sc.steps.length : next;
      if (next < 0 && !this.completed.has(sc.id)) { this.completed.add(sc.id); try { localStorage.setItem('chronicle.tutorial', JSON.stringify([...this.completed])); } catch (e) { /* ignore */ } this.app.toast(`Scenario complete: ${sc.title}`); }
      if (changed || true) this.render();
    }
    render() {
      if (this.cur === null) { this.list(); return; }
      const sc = SC[this.cur];
      if (!sc.steps.every((s) => s.reset)) { sc.steps.forEach((s) => { s.reset = true; s.ok = false; }); }
      const doneAll = this.step >= sc.steps.length;
      this.root.innerHTML = `<div class="tut-head"><button class="btn sm ghost" data-back type="button">&larr; All scenarios</button><button class="btn sm ghost" data-restart type="button">Restart</button></div><h3 style="margin-top:4px">Scenario ${this.cur + 1} of ${SC.length}</h3><p style="color:var(--text);font:650 16px var(--display);margin-bottom:4px">${esc(sc.title)}</p><p>${esc(sc.blurb)}</p><div class="dots">${sc.steps.map((s, i) => `<i class="${s.ok ? 'done' : i === this.step ? 'on' : ''}"></i>`).join('')}</div><div class="steps">${sc.steps.map((s, i) => `<div class="step ${s.ok ? 'done' : ''} ${i === this.step ? 'on' : ''}"><h4><span class="tick"></span>${esc(s.title)}</h4>${s.text ? `<p>${s.text}</p>` : ''}<div class="cmds">${s.cmds.map((cm) => `<button type="button" class="chip run" data-run="${esc(cm)}" title="Type this into the terminal">${esc(cm)}</button>`).join('')}${s.panel ? `<button type="button" class="chip" data-panel="${s.panel}">open ${s.panel === 'conflict' ? 'Conflicts' : 'Staging'} tab</button>` : ''}</div></div>`).join('')}</div>${doneAll ? `<div class="card"><b>Scenario complete.</b><p style="margin:4px 0 8px">Everything you did is in the graph. Poke around, or move on.</p><button class="btn sm" data-next type="button">Next scenario &rarr;</button></div>` : ''}`;
    }
  }
  return { Tutorial, SCENARIOS: SC };
});
