/* CHRONICLE - ops.js : the heavy commands: merge, cherry-pick, revert, rebase, stash, bisect, blame, gc/repack, fsck and the plumbing. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'), require('./objects.js'), require('./xdiff.js'), require('./repo.js'), require('./revs.js'), require('./diffgen.js'), require('./treeops.js'), require('./commands.js'), require('./pack.js'));
  else { root.Chron = root.Chron || {}; root.Chron.ops = factory(root.Chron.bytes, root.Chron.objects, root.Chron.xdiff, root.Chron.repo, root.Chron.revs, root.Chron.diffgen, root.Chron.treeops, root.Chron.commands, root.Chron.pack); }
})(typeof window !== 'undefined' ? window : globalThis, function (B, O, X, R, V, G, T, C, P) {
  'use strict';
  const { Git, parseOpts, cleanMessage, fmtDate, subjectOf, last } = C, { GitError } = V, { MODE } = O, same = R.same, proto = Git.prototype;

  // ---------------------------------------------------------------- shared: applying a tree-merge result to index and work tree
  /** Put a merge result into the index and the work tree. `oursFlat` is the HEAD tree (the index is assumed to equal it for the touched paths). */
  proto.applyMerge = function (m, oursFlat) {
    const r = this.repo, touched = new Set([...m.result.keys(), ...m.conflicts.map((c) => c.path)]);
    for (const p of oursFlat.keys()) if (!m.result.has(p) && !touched.has(p)) touched.add(p); // deleted by the merge
    for (const p of touched) {
      const cf = m.conflicts.find((c) => c.path === p), o = oursFlat.get(p);
      if (cf) {
        r.index.setUnmerged(p, { 1: cf.stages[1] ? { ...cf.stages[1] } : undefined, 2: cf.stages[2] ? { ...cf.stages[2] } : undefined, 3: cf.stages[3] ? { ...cf.stages[3] } : undefined });
        if (cf.kind === 'directory/file') { r.forceWrite(cf.work.path, cf.work.data, cf.work.mode); }
        else r.forceWrite(p, cf.work.data, cf.work.mode);
        continue;
      }
      const e = m.result.get(p);
      if (!e) { if (o) { r.index.remove(p); r.removeFile(p); } continue; }
      if (!o || !same(o, e)) { r.index.set(p, e.mode, e.id); r.forceWrite(p, r.blob(e.id), e.mode); }
    }
  };
  /** paths a merge result would change that have local modifications (work tree differing from index, or untracked files in the way) */
  proto.mergeBlockers = function (m, oursFlat) {
    const r = this.repo, paths = [];
    for (const [p, e] of m.result) if (!same(oursFlat.get(p), e)) paths.push(p);
    for (const p of oursFlat.keys()) if (!m.result.has(p)) paths.push(p);
    for (const c of m.conflicts) paths.push(c.path);
    return T.dirtyPaths(r, paths);
  };
  /** `git reset --merge`: put the index and the files the operation touched back to `flat`, but keep work tree changes that were never staged */
  proto.resetMerge = function (flat) {
    const r = this.repo, cur = r.index;
    for (const p of new Set([...cur.paths(), ...flat.keys()])) {
      const e = cur.get(p), h = flat.get(p);
      if (cur.isUnmerged(p) || !same(e, h)) { if (h) { r.index.set(p, h.mode, h.id); r.forceWrite(p, r.blob(h.id), h.mode); } else { r.index.remove(p); r.removeFile(p); } }
    }
  };
  proto.stagedPaths = function () { // paths where the index differs from HEAD
    const h = this.headFlat(), i = this.indexFlat(), out = [];
    for (const p of new Set([...h.keys(), ...i.keys()])) if (!same(h.get(p), i.get(p))) out.push(p);
    return out.sort(B.cmpStr);
  };
  proto.diffStatBetween = function (a, b) { const r = this.repo; const ch = G.computeChanges(r.flatten(r.readCommit(a).tree), r.flatten(r.readCommit(b).tree), { renames: this.cfgRenames }); return G.formatStat(r, ch, { color: this.color }) + G.summaryLines(ch); };
  proto.writeConflictMessages = function (m) {
    const lines = [];
    const items = [...m.autoMerged.map((p) => ({ p, t: 'a' })), ...m.conflicts.map((c) => ({ p: c.path, t: 'c', c }))].sort((x, y) => B.cmpStr(x.p, y.p) || (x.t === 'a' ? -1 : 1));
    for (const it of items) { if (it.t === 'a') lines.push(`Auto-merging ${it.p}`); else lines.push(it.c.text); }
    return lines.length ? lines.join('\n') + '\n' : '';
  };
  proto.setConflictState = function (kind, data) { this.repo.state[kind] = data; };

  /** git appends this block to MERGE_MSG; with --no-edit it stays in the commit message */
  const conflictsHint = (conflicts) => '\n# Conflicts:\n' + conflicts.map((c) => '#\t' + c.path + '\n').join('');

  // ---------------------------------------------------------------- merge
  proto.cmd_merge = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['--no-ff', '--ff', '--ff-only', '--squash', '--no-commit', '--commit', '--abort', '--continue', '--quit', '-q', '--quiet', '--no-edit', '--edit', '-e', '--no-stat', '--stat', '-n', '--verbose', '-v', '--allow-unrelated-histories', '--no-verify'], val: ['-m', '-s', '--strategy', '-X', '--strategy-option', '--log'], alias: { '--quiet': '-q', '--strategy': '-s', '--strategy-option': '-X' }, prefix: ['--log'] });
    const st = r.state;
    if (o['--abort']) {
      if (!st.merge) throw new GitError('There is no merge to abort (MERGE_HEAD missing).', 128);
      this.resetMerge(this.headFlat()); delete st.merge; this.op = 'merge-abort'; r.emit({ type: 'reset' }); return;
    }
    if (o['--continue']) { if (!st.merge) throw new GitError('There is no merge in progress (MERGE_HEAD missing).', 128); return this.cmd_commit([]); }
    if (!pos.length) throw new GitError('No remote for the current branch.', 128);
    if (pos.length > 1) throw new GitError('this terminal supports merging one branch at a time (octopus merges are not implemented)', 128);
    if (st.cherryPick) throw new GitError('You have not concluded your cherry-pick (CHERRY_PICK_HEAD exists).\nPlease, commit your changes before you merge.', 128);
    if (st.revert) throw new GitError('You have not concluded your revert (REVERT_HEAD exists).\nPlease, commit your changes before you merge.', 128);
    if (st.merge) throw new GitError('error: You have not concluded your merge (MERGE_HEAD exists).\nhint: Please, commit your changes before merging.\nfatal: Exiting because of unfinished merge.', 128);
    if (this.hasUnmerged()) throw new GitError("error: Merging is not possible because you have unmerged files.\nhint: Fix them up in the work tree, and then use 'git add/rm <file>'\nhint: as appropriate to mark resolution and make a commit.\nfatal: Exiting because of an unresolved conflict.", 128);
    const name = pos[0]; let theirs;
    try { theirs = V.resolveCommit(r, name); } catch (e) { throw new GitError(`${name} - not something we can merge`, 1); }
    const head = r.headId();
    const kindWord = r.refs.has('refs/heads/' + name) ? `branch '${name}'` : r.refs.has('refs/tags/' + name) ? `tag '${name}'` : `commit '${name}'`;
    const defBranch = r.getConfig('init.defaultbranch') || 'main', cur = r.currentBranch();
    let msg = last(o['-m']) !== undefined ? last(o['-m']) : `Merge ${kindWord}` + (cur && cur !== defBranch && cur !== 'master' && cur !== 'main' ? ` into ${cur}` : !cur ? ' into HEAD' : '');
    if (!head) { // unborn branch: just take the commit
      const nf = r.flatten(r.readCommit(theirs).tree); T.hardReset(r, nf, new Map()); r.moveHead(theirs, `merge ${name}: initial pull`); this.op = 'merge-ff'; this.detail = { from: null, to: theirs }; r.emit({ type: 'merge' }); return;
    }
    if (V.isAncestor(r, theirs, head)) { this.P('Already up to date.\n'); return; }
    const oursFlat = this.headFlat(), theirsFlat = r.flatten(r.readCommit(theirs).tree);
    const canFF = V.isAncestor(r, head, theirs);
    if (canFF && !o['--no-ff'] && !o['--squash']) {
      const plan = T.planCheckout(r, oursFlat, theirsFlat, false);
      if (plan.errors.local.length || plan.errors.untracked.length || plan.errors.unmerged.length) { this.W(T.overwriteMessage(plan.errors, 'merge')); this.exit = 1; return; }
      r.state.origHead = head; T.runPlan(r, plan.plan);
      r.moveHead(theirs, `merge ${name}: Fast-forward`);
      this.P(`Updating ${this.shortId(head)}..${this.shortId(theirs)}\nFast-forward\n` + this.diffStatBetween(head, theirs)); this.op = 'merge-ff'; this.detail = { from: head, to: theirs }; r.emit({ type: 'merge' }); return;
    }
    if (o['--ff-only']) throw new GitError('Not possible to fast-forward, aborting.', 128);
    const staged = this.stagedPaths();
    if (staged.length) { this.W('error: Your local changes to the following files would be overwritten by merge:\n' + staged.map((p) => '  ' + p).join('\n') + '\nMerge with strategy ort failed.\n'); this.exit = 2; return; }
    if (!V.mergeBases(r, head, theirs).length && !o['--allow-unrelated-histories']) throw new GitError('refusing to merge unrelated histories', 128);
    const base = T.baseFor(r, head, theirs, { level: 'zealous' });
    const x = last(o['-X']);
    const m = T.mergeTrees(r, base.flat, oursFlat, theirsFlat, { label1: 'HEAD', label2: name, labelBase: base.virtual ? 'merged common ancestors' : this.shortId(base.id || head), level: 'zealous', favor: x === 'ours' || x === 'theirs' ? x : undefined });
    const blockers = this.mergeBlockers(m, oursFlat);
    if (blockers.local.length || blockers.untracked.length) { this.W(T.overwriteMessage(blockers, 'merge')); this.exit = 1; return; }
    r.state.origHead = head;
    this.applyMerge(m, oursFlat);
    this.P(this.writeConflictMessages(m));
    this.op = 'merge'; this.detail = { from: head, theirs, conflicts: m.conflicts.length };
    if (m.conflicts.length) {
      st.merge = { heads: [theirs], msg: msg + '\n' + conflictsHint(m.conflicts), name };
      this.P('Automatic merge failed; fix conflicts and then commit the result.\n'); this.exit = 1; r.emit({ type: 'merge', conflict: true }); return;
    }
    if (o['--squash']) { st.squashMsg = `Squashed commit of the following:\n\n` + V.walk(r, { include: [theirs], exclude: [head] }).map((id) => `commit ${id}\nAuthor: ${r.readCommit(id).author.name} <${r.readCommit(id).author.email}>\n\n    ${subjectOf(r.readCommit(id).message)}\n`).join('\n'); this.P('Squash commit -- not updating HEAD\n'); return; }
    if (o['--no-commit']) { st.merge = { heads: [theirs], msg: msg + '\n', name }; this.P('Automatic merge went well; stopped before committing as requested\n'); r.emit({ type: 'merge' }); return; }
    const tree = r.treeFromFlat(r.index.flat());
    const id = this.makeCommit({ tree, parents: [head, theirs], message: cleanMessage(msg) });
    r.moveHead(id, `merge ${name}: Merge made by the 'ort' strategy.`);
    this.P(`Merge made by the 'ort' strategy.\n` + this.diffStatBetween(head, id)); this.op = 'merge-commit'; this.detail = { from: head, theirs, id }; r.emit({ type: 'merge', id });
  };

  // ---------------------------------------------------------------- cherry-pick / revert
  /** One pick/revert as a tree merge. Returns {m, ours, theirs, base, commit} */
  proto.pickMerge = function (commitId, reverse, mainline, headId) {
    const r = this.repo, c = r.readCommit(commitId);
    if (c.parents.length > 1 && !mainline) throw new GitError(`commit ${commitId} is a merge but no -m option was given.`, 128);
    const parent = c.parents.length ? c.parents[mainline ? mainline - 1 : 0] : null;
    const parentFlat = parent ? r.flatten(r.readCommit(parent).tree) : new Map(), cFlat = r.flatten(c.tree);
    const oursFlat = r.flatten(r.readCommit(headId).tree);
    const short = this.shortId(commitId) + ' (' + subjectOf(c.message) + ')';
    const [base, theirs] = reverse ? [cFlat, parentFlat] : [parentFlat, cFlat];
    const m = T.mergeTrees(r, base, oursFlat, theirs, { label1: 'HEAD', label2: reverse ? `parent of ${short}` : short, labelBase: reverse ? short : `parent of ${short}`, level: 'zealous' });
    return { m, oursFlat, commit: c };
  };
  proto.pickSequence = function (kind, ids, o) {
    const r = this.repo, st = r.state;
    for (let k = 0; k < ids.length; k++) {
      const id = ids[k], head = r.headId(); if (!head) throw new GitError("You do not have an initial commit yet — cannot " + kind, 128);
      const staged = this.stagedPaths();
      if (staged.length) { this.W(`error: your local changes would be overwritten by ${kind}.\nhint: commit your changes or stash them to proceed.\nfatal: ${kind} failed\n`); this.exit = 128; return false; }
      const reverse = kind === 'revert', { m, oursFlat, commit } = this.pickMerge(id, reverse, o.mainline, head);
      const blockers = this.mergeBlockers(m, oursFlat);
      if (blockers.local.length || blockers.untracked.length) { this.W(T.overwriteMessage(blockers, kind).replace(/Please commit your changes or stash them before you .*\n/, 'Please commit your changes or stash them before you ' + kind + '.\n') + 'fatal: ' + kind + ' failed\n'); this.exit = 128; return false; }
      r.state.origHead = r.state.origHead || head;
      const subj = subjectOf(commit.message), rv = /^Revert "(.*)"$/.exec(subj);
      const msgBase = reverse ? `${rv ? 'Reapply' : 'Revert'} "${rv ? rv[1] : subj}"\n\nThis reverts commit ${id}.\n` : commit.message + (o.x ? `\n(cherry picked from commit ${id})\n` : '');
      const rest = ids.slice(k + 1);
      this.applyMerge(m, oursFlat);
      if (m.conflicts.length) {
        this.P(this.writeConflictMessages(m));
        st[reverse ? 'revert' : 'cherryPick'] = { commit: id, msg: msgBase.replace(/\n*$/, '\n') + conflictsHint(m.conflicts), remaining: rest, origHead: st.pickOrig || r.state.origHead, noCommit: !!o.noCommit, x: !!o.x, mainline: o.mainline };
        this.W(`error: could not ${reverse ? 'revert' : 'apply'} ${this.shortId(id)}... ${subjectOf(commit.message)}\nhint: After resolving the conflicts, mark them with\nhint: "git add/rm <pathspec>", then run\nhint: "git ${kind} --continue".\nhint: You can instead skip this commit with "git ${kind} --skip".\nhint: To abort and get back to the state before "git ${kind}",\nhint: run "git ${kind} --abort".\n`);
        this.exit = 1; this.op = kind; this.detail = { conflict: true, commit: id }; r.emit({ type: kind, conflict: true }); return false;
      }
      if (o.noCommit) { this.op = kind; continue; }
      const tree = r.treeFromFlat(r.index.flat());
      if (tree === r.readCommit(head).tree && reverse) { const sv = this.outBuf; this.outBuf = []; this.cmd_status([]); const txt = this.outBuf.join(''); this.outBuf = sv; this.W(txt); this.exit = 1; return false; }
      if (tree === r.readCommit(head).tree) {
        st[reverse ? 'revert' : 'cherryPick'] = { commit: id, msg: msgBase, remaining: rest, origHead: r.state.origHead, empty: true };
        this.W(`On branch ${r.currentBranch() || 'HEAD'}\nYou are currently ${reverse ? 'reverting' : 'cherry-picking'} commit ${this.shortId(id)}.\n\nnothing to commit, working tree clean\nThe previous ${kind} is now empty, possibly due to conflict resolution.\nIf you wish to commit it anyway, use:\n\n    git commit --allow-empty\n\nOtherwise, please use 'git ${kind} --skip'\n`);
        this.exit = 1; return false;
      }
      const author = reverse ? r.ident('author') : commit.author;
      const nid = this.makeCommit({ tree, parents: [head], message: msgBase, author });
      r.moveHead(nid, `${kind}: ${subjectOf(msgBase)}`); delete st.cherryPick; delete st.revert; // making a commit ends any stopped pick
      this.P(`[${r.currentBranch() || 'detached HEAD'} ${this.shortId(nid)}] ${subjectOf(msgBase)}\n`);
      if (!reverse && commit.author.ts !== r.readCommit(nid).committer.ts) this.P(` Date: ${fmtDate(commit.author.ts, commit.author.tz, 'default')}\n`);
      const ch = G.computeChanges(r.flatten(r.readCommit(head).tree), r.flatten(tree), { renames: this.cfgRenames }); this.P(G.shortStat(r, ch) + G.summaryLines(ch));
      this.op = kind; this.detail = { id: nid, from: id }; r.emit({ type: kind, id: nid });
    }
    return true;
  };
  proto.pickDriver = function (kind, args) {
    const r = this.repo, st = r.state, key = kind === 'revert' ? 'revert' : 'cherryPick';
    const { o, pos } = parseOpts(args, { bool: ['--continue', '--abort', '--skip', '--quit', '-x', '-n', '--no-commit', '--allow-empty', '-e', '--edit', '--no-edit', '-s', '--ff', '--keep-redundant-commits', '--allow-empty-message'], val: ['-m', '--mainline', '--strategy', '-X'], alias: { '--no-commit': '-n', '--mainline': '-m' } });
    if (o['--abort'] || o['--quit']) {
      if (!st[key]) throw new GitError(`no ${kind} in progress`, 128);
      if (o['--abort']) { const origin = st[key].origHead || r.headId(); const nf = r.flatten(r.readCommit(origin).tree); this.resetMerge(nf); if (r.headId() !== origin) r.moveHead(origin, `${kind}: abort`); }
      delete st[key]; this.op = kind + '-abort'; r.emit({ type: 'reset' }); return;
    }
    if (o['--continue'] || o['--skip']) {
      const cur = st[key]; if (!cur) throw new GitError(`no ${kind} in progress`, 128);
      if (o['--skip']) { const h = this.headFlat(); T.hardReset(r, h, h); delete st[key]; }
      else { if (this.hasUnmerged()) throw new GitError(`error: Committing is not possible because you have unmerged files.\nhint: Fix them up in the work tree, and then use 'git add/rm <file>'\nhint: as appropriate to mark resolution and make a commit.\nfatal: ${kind} failed`, 128); const rest = cur.remaining; this.cmd_commit([]); if (this.exit) return; st[key] = undefined; delete st[key]; if (rest.length) { st.pickOrig = cur.origHead; this.pickSequence(kind, rest, { mainline: cur.mainline, x: cur.x }); } return; }
      const rest = cur.remaining; if (rest.length) this.pickSequence(kind, rest, { mainline: cur.mainline, x: cur.x }); return;
    }
    if (st[key] || st.merge || st.rebase) throw new GitError(`${kind} is already in progress`, 128);
    if (!pos.length) throw new GitError(`usage: git ${kind} <commit>...`, 129);
    const ids = [];
    for (const p of pos) {
      if (/\.\./.test(p)) { const pr = V.parseRevArgs(r, [p]); ids.push(...V.walk(r, { include: pr.include, exclude: pr.exclude, order: 'topo' }).reverse()); }
      else ids.push(V.resolveCommit(r, p));
    }
    delete st.pickOrig; r.state.origHead = r.headId();
    this.pickSequence(kind, ids, { x: !!o['-x'], noCommit: !!o['-n'], mainline: last(o['-m']) ? +last(o['-m']) : 0 });
  };
  proto.cmd_cherry_pick = function (args) { this.pickDriver('cherry-pick', args); };
  proto.cmd_revert = function (args) { this.pickDriver('revert', args); };

  // ---------------------------------------------------------------- rebase
  /** a stable fingerprint of what a commit changes (like git patch-id: ignores line numbers and context) */
  proto.patchId = function (id) {
    const r = this.repo, c = r.readCommit(id); if (c.parents.length !== 1 && c.parents.length !== 0) return null;
    const a = c.parents.length ? r.flatten(r.readCommit(c.parents[0]).tree) : new Map(), ch = G.computeChanges(a, r.flatten(c.tree), {}); let acc = '';
    for (const x of ch) { const ad = x.old ? r.blob(x.old.id) : new Uint8Array(0), bd = x.new ? r.blob(x.new.id) : new Uint8Array(0); const d = X.unified(B.bin(ad), B.bin(bd), { context: 0, funcname: false }); acc += x.path + '\n' + d.split('\n').filter((l) => l[0] === '+' || l[0] === '-').map((l) => l.replace(/\s+/g, '')).join('\n'); }
    return B.sha1(B.utf8(acc));
  };
  proto.rebaseStep = function () {
    // continue the replay stored in state.rebase.todo; stops at a conflict
    const r = this.repo, rb = r.state.rebase;
    while (rb.todo.length) {
      const id = rb.todo[0], c = r.readCommit(id), head = r.headId();
      const oursFlat = r.flatten(r.readCommit(head).tree), parent = c.parents.length ? r.flatten(r.readCommit(c.parents[0]).tree) : new Map();
      const short = this.shortId(id) + ' (' + subjectOf(c.message) + ')';
      const m = T.mergeTrees(r, parent, oursFlat, r.flatten(c.tree), { label1: 'HEAD', label2: short, labelBase: 'parent of ' + short, level: 'zealous' });
      if (m.conflicts.length) {
        T.hardReset(r, oursFlat, oursFlat); // index and work tree = the current HEAD, then lay the conflict over it
        this.applyMerge(m, oursFlat); this.P(this.writeConflictMessages(m));
        rb.current = id; rb.todo.shift();
        this.W(`error: could not apply ${this.shortId(id)}... ${subjectOf(c.message)}\nhint: Resolve all conflicts manually, mark them as resolved with\nhint: "git add/rm <conflicted_files>", then run "git rebase --continue".\nhint: You can instead skip this commit: run "git rebase --skip".\nhint: To abort and get back to the state before "git rebase", run "git rebase --abort".\nCould not apply ${this.shortId(id)}... ${subjectOf(c.message)}\n`);
        this.exit = 1; this.op = 'rebase'; this.detail = { conflict: true, commit: id }; r.emit({ type: 'rebase', conflict: true }); return false;
      }
      const flat = new Map(m.result), tree = r.treeFromFlat(flat);
      rb.todo.shift();
      if (tree === r.readCommit(head).tree) { rb.dropped = (rb.dropped || 0) + 1; continue; } // became empty: dropped
      const nid = this.makeCommit({ tree, parents: [head], message: c.message, author: c.author, extra: c.extra.filter(([k]) => k !== 'gpgsig') });
      r.detach(nid, `rebase (pick): ${subjectOf(c.message)}`); rb.done.push(id); rb.map = rb.map || {}; rb.map[id] = nid;
      this.op = 'rebase';
    }
    return true;
  };
  proto.rebaseFinish = function () {
    const r = this.repo, rb = r.state.rebase, newHead = r.headId();
    const flat = r.flatten(r.readCommit(newHead).tree); T.hardReset(r, flat, this.headFlat());
    if (rb.branch) { r.updateRef(rb.branch, newHead, `rebase (finish): ${rb.branch} onto ${rb.onto}`, { noLog: false }); r.head = { ref: rb.branch }; r.logTo('HEAD', newHead, newHead, `rebase (finish): returning to ${rb.branch}`); }
    this.P(`Successfully rebased and updated ${rb.branch || 'HEAD'}.\n`);
    delete r.state.rebase; this.op = 'rebase'; this.detail = { map: rb.map || {}, onto: rb.onto, newHead, finished: true }; r.emit({ type: 'rebase', done: true });
  };
  proto.cmd_rebase = function (args) {
    const r = this.repo, st = r.state, { o, pos } = parseOpts(args, { bool: ['--continue', '--abort', '--skip', '--quit', '-i', '--interactive', '--force-rebase', '-f', '--no-ff', '--root', '--keep-base', '--autostash', '--no-autostash', '-q', '--reapply-cherry-picks', '--rebase-merges', '-r', '--no-verify'], val: ['--onto', '-s', '-X', '--exec', '-x'], alias: { '--force-rebase': '-f', '--no-ff': '-f' } });
    if (o['-i'] || o['--interactive']) throw new GitError("interactive rebase needs an editor; this terminal supports the non-interactive form: git rebase [--onto <newbase>] <upstream>", 1);
    if (o['--abort']) {
      if (!st.rebase) throw new GitError('No rebase in progress?', 128); const rb = st.rebase, orig = rb.origHead;
      const nf = r.flatten(r.readCommit(orig).tree); T.hardReset(r, nf, this.headFlat());
      if (rb.branch) { r.refs.set(rb.branch, orig); r.head = { ref: rb.branch }; r.logTo('HEAD', r.headId(), orig, `rebase (abort): returning to ${rb.branch}`); } else r.detach(orig, 'rebase (abort): returning to HEAD');
      delete st.rebase; this.op = 'rebase-abort'; r.emit({ type: 'reset' }); return;
    }
    if (o['--quit']) { delete st.rebase; return; }
    if (o['--continue'] || o['--skip']) {
      const rb = st.rebase; if (!rb) throw new GitError('No rebase in progress?', 128);
      if (o['--skip']) { const h = this.headFlat(); T.hardReset(r, h, h); rb.current = null; }
      else if (rb.current) {
        if (this.hasUnmerged()) throw new GitError('error: Committing is not possible because you have unmerged files.\nhint: Fix them up in the work tree, and then use \'git add/rm <file>\'\nhint: as appropriate to mark resolution and make a commit.\nYou must edit all merge conflicts and then\nmark them as resolved using git add', 1);
        const c = r.readCommit(rb.current), head = r.headId(), tree = r.treeFromFlat(r.index.flat());
        if (tree !== r.readCommit(head).tree) { const nid = this.makeCommit({ tree, parents: [head], message: c.message, author: c.author }); r.detach(nid, `rebase (continue): ${subjectOf(c.message)}`); rb.map = rb.map || {}; rb.map[rb.current] = nid; }
        rb.current = null;
      }
      if (this.rebaseStep()) this.rebaseFinish(); return;
    }
    if (st.rebase) throw new GitError('It seems that there is already a rebase in progress.', 128);
    let upstreamName = pos[0]; const branchArg = pos[1];
    if (!upstreamName && !last(o['--onto'])) throw new GitError('There is no tracking information for the current branch.\nPlease specify which branch you want to rebase against.', 1);
    if (branchArg) { const sw = new Git(r, this.opts); const res = sw.run(['switch', branchArg]); if (res.code) { this.W(res.err); this.exit = res.code; return; } }
    const head = r.headId(); if (!head) throw new GitError("fatal: Needed a single revision\ninvalid upstream '" + upstreamName + "'", 128);
    if (this.stagedPaths().length) { this.W('error: cannot rebase: Your index contains uncommitted changes.\nerror: Please commit or stash them.\n'); this.exit = 1; return; }
    const unstaged = [...r.index.map.entries()].filter(([p, e]) => { const f = r.work.get(p); return !f || f.mode !== e.mode || r.workIdOf(f) !== e.id; }); if (unstaged.length) { this.W('error: cannot rebase: You have unstaged changes.\nerror: Please commit or stash them.\n'); this.exit = 1; return; }
    let upstream; try { upstream = V.resolveCommit(r, upstreamName || last(o['--onto'])); } catch (e) { throw new GitError(`invalid upstream '${upstreamName}'`, 128); }
    let onto = last(o['--onto']) ? V.resolveCommit(r, last(o['--onto'])) : upstream;
    if (o['--keep-base']) onto = V.mergeBases(r, head, upstream)[0] || upstream;
    const force = !!o['-f'];
    const branch = r.head.ref;
    if (V.isAncestor(r, onto, head) && V.isAncestor(r, upstream, head) && !last(o['--onto']) && !force) { this.P(`Current branch ${r.currentBranch() || 'HEAD'} is up to date.\n`); return; }
    if (st.merge) throw new GitError('cannot rebase: you have an operation in progress', 128);
    if (V.isAncestor(r, head, onto) && !force) { // fast-forward
      const plan = T.planCheckout(r, this.headFlat(), r.flatten(r.readCommit(onto).tree), false);
      r.state.origHead = head; T.runPlan(r, plan.plan);
      if (branch) r.updateRef(branch, onto, `rebase (finish): ${branch} onto ${onto}`); else r.detach(onto, 'rebase (finish)');
      this.P(`Successfully rebased and updated ${branch || 'HEAD'}.\n`); this.op = 'rebase'; this.detail = { map: {}, onto, newHead: onto, finished: true, ff: true }; r.emit({ type: 'rebase', done: true }); return;
    }
    // commits to replay: upstream..HEAD, oldest first, no merges, none whose patch is already upstream
    const mine = V.walk(r, { include: [head], exclude: [upstream], order: 'topo' }).reverse().filter((id) => r.readCommit(id).parents.length < 2);
    const theirIds = new Set(); for (const id of V.walk(r, { include: [upstream], exclude: [head] })) { const p = this.patchId(id); if (p) theirIds.add(p); }
    const todo = o['--reapply-cherry-picks'] ? mine : mine.filter((id) => { const p = this.patchId(id); return !(p && theirIds.has(p)); });
    st.origHead = head;
    st.rebase = { branch, origHead: head, onto, upstream, todo: todo.slice(), done: [], map: {}, current: null };
    // check out `onto` (detached) like git does
    const plan = T.planCheckout(r, this.headFlat(), r.flatten(r.readCommit(onto).tree), false);
    if (plan.errors.local.length || plan.errors.untracked.length) { delete st.rebase; this.W(T.overwriteMessage(plan.errors, 'checkout')); this.exit = 1; return; }
    T.runPlan(r, plan.plan); r.detach(onto, `rebase (start): checkout ${upstreamName || last(o['--onto'])}`);
    if (this.rebaseStep()) this.rebaseFinish();
  };

  // ---------------------------------------------------------------- stash
  proto.stashList = function () { return this.repo.reflog('refs/stash').slice().reverse(); };
  proto.cmd_stash = function (args) {
    const r = this.repo; let sub = args[0] && !args[0].startsWith('-') ? args.shift() : 'push';
    if (sub === 'save') sub = 'push'; if (sub === 'drop' || sub === 'pop' || sub === 'apply' || sub === 'show' || sub === 'list' || sub === 'clear' || sub === 'push' || sub === 'branch') { /* ok */ } else { args.unshift(sub); sub = 'push'; }
    const { o, pos } = parseOpts(args, { bool: ['-u', '--include-untracked', '-a', '--all', '-k', '--keep-index', '--index', '-q', '--quiet', '-p', '--stat', '--patch', '-m'], val: ['-m', '--message'], alias: { '--include-untracked': '-u', '--message': '-m', '--quiet': '-q' }, lenient: true });
    const list = this.stashList(); const pick = (n) => { const i = n === undefined ? 0 : parseInt(/@\{(\d+)\}/.exec(n)?.[1] ?? n, 10); if (Number.isNaN(i) || !list[i]) throw new GitError(`${n || 'stash@{0}'} is not a valid reference`, 1); return { i, e: list[i] }; };
    if (sub === 'list') { list.forEach((e, i) => this.P(`stash@{${i}}: ${e.msg}\n`)); return; }
    if (sub === 'clear') { r.deleteRef('refs/stash'); return; }
    if (sub === 'drop') { const { i } = pick(pos[0]); const log = r.reflog('refs/stash'); log.splice(log.length - 1 - i, 1); if (!log.length) r.deleteRef('refs/stash'); else r.refs.set('refs/stash', log[log.length - 1].new); this.P(`Dropped refs/stash@{${i}} (${list[i].new})\n`); return; }
    if (sub === 'show') { const { e } = pick(pos[0]); const c = r.readCommit(e.new); const a = r.flatten(r.readCommit(c.parents[0]).tree), b = r.flatten(c.tree); const ch = G.computeChanges(a, b, { renames: this.cfgRenames }); this.P(o['-p'] || o['--patch'] ? G.formatPatch(r, ch, { color: this.color }) : G.formatStat(r, ch, { color: this.color })); return; }
    if (sub === 'apply' || sub === 'pop' || sub === 'branch') {
      if (sub === 'branch') { const name = pos[0], { i } = pick(pos[1]); const c = r.readCommit(list[i].new); const sw = new Git(r, this.opts); const res = sw.run(['switch', '-c', name, c.parents[0]]); this.P(res.out); if (res.code) { this.W(res.err); this.exit = res.code; return; } const rr = this.stashApply(i, false); if (rr) { const log = r.reflog('refs/stash'); log.splice(log.length - 1 - i, 1); if (!log.length) r.deleteRef('refs/stash'); else r.refs.set('refs/stash', log[log.length - 1].new); } return; }
      if (!list.length) throw new GitError('No stash entries found.', 1);
      const { i } = pick(pos[0]); const ok = this.stashApply(i, !!o['--index']);
      if (ok && sub === 'pop') { const log = r.reflog('refs/stash'); log.splice(log.length - 1 - i, 1); if (!log.length) r.deleteRef('refs/stash'); else r.refs.set('refs/stash', log[log.length - 1].new); this.P(`Dropped refs/stash@{${i}} (${list[i].new})\n`); }
      else if (!ok && this.exit === 1) this.P('The stash entry is kept in case you need it again.\n');
      return;
    }
    // push
    const head = r.headId(); if (!head) throw new GitError('You do not have the initial commit yet', 128);
    const st = this.statusData(); const pathsOnly = pos.length || false;
    const changed = st.entries.filter((e) => !e.unmerged); if (st.entries.some((e) => e.unmerged)) throw new GitError('error: could not write index', 128);
    const includeU = o['-u'] || o['-a'];
    if (!changed.length && !(includeU && st.untracked.length)) { this.P('No local changes to save\n'); return; }
    const branch = r.currentBranch() || '(no branch)', hc = r.readCommit(head);
    const base = `${branch}: ${this.shortId(head)} ${subjectOf(hc.message)}`;
    const idxTree = this.writeIndexTree();
    const w = this.repo.ident('committer');
    const indexCommit = this.makeCommit({ tree: idxTree, parents: [head], message: `index on ${base}\n`, author: w, committer: w });
    // worktree tree: the index with tracked files updated from the work tree
    const wflat = r.index.flat();
    for (const p of [...wflat.keys()]) { const f = r.work.get(p); if (!f) wflat.delete(p); else wflat.set(p, { mode: f.mode, id: r.writeBlob(f.data) }); }
    let uCommit = null;
    if (includeU) {
      const uf = new Map(); const ign = r.makeIgnorer(); for (const [p, f] of r.work) if (!r.index.has(p) && !p.startsWith('.git/') && (o['-a'] || !ign(p))) uf.set(p, { mode: f.mode, id: r.writeBlob(f.data) });
      if (uf.size) uCommit = this.makeCommit({ tree: r.treeFromFlat(uf), parents: [], message: `untracked files on ${base}\n`, author: w, committer: w });
      r.stashUntracked = [...uf.keys()];
    }
    const msg = last(o['-m']) ? `On ${branch}: ${last(o['-m'])}` : `WIP on ${base}`;
    const wTree = r.treeFromFlat(wflat);
    const sid = this.makeCommit({ tree: wTree, parents: uCommit ? [head, indexCommit, uCommit] : [head, indexCommit], message: msg + '\n', author: w, committer: w });
    const old = r.refs.get('refs/stash') || null; r.refs.set('refs/stash', sid); r.logTo('refs/stash', old, sid, msg);
    // reset --hard (+ remove untracked files when -u)
    const hflat = this.headFlat(); T.hardReset(r, hflat, hflat);
    if (uCommit) for (const p of r.flatten(r.readCommit(uCommit).tree).keys()) r.removeFile(p);
    this.P(`Saved working directory and index state ${msg}\n`); this.op = 'stash'; this.detail = { id: sid }; r.emit({ type: 'stash' });
  };
  proto.stashApply = function (i, withIndex) {
    const r = this.repo, e = this.stashList()[i], sc = r.readCommit(e.new);
    const baseFlat = r.flatten(r.readCommit(sc.parents[0]).tree), theirs = r.flatten(sc.tree);
    const cTree = this.writeIndexTree(), oursFlat = r.flatten(cTree);
    const m = T.mergeTrees(r, baseFlat, oursFlat, theirs, { label1: 'Updated upstream', label2: 'Stashed changes', labelBase: 'Stash base', level: 'zealous' });
    const blockers = this.mergeBlockers(m, oursFlat);
    if (blockers.local.length || blockers.untracked.length) { this.W(T.overwriteMessage(blockers, 'merge')); this.exit = 1; return false; }
    // files added by the stash stay staged (git re-adds them after resetting the index)
    const added = [...theirs.keys()].filter((p) => !baseFlat.has(p) && !oursFlat.has(p) && m.result.has(p));
    this.applyMerge(m, oursFlat);
    if (sc.parents[2]) { const uf = r.flatten(r.readCommit(sc.parents[2]).tree); for (const [p, en] of uf) { if (r.work.has(p)) { this.W(`${p} already exists, no checkout\nCould not restore untracked files from stash entry\n`); this.exit = 1; return false; } r.forceWrite(p, r.blob(en.id), en.mode); } }
    void added; void withIndex;
    if (m.conflicts.length) { this.P(this.writeConflictMessages(m)); this.exit = 1; this.op = 'stash-apply'; r.emit({ type: 'stash', conflict: true }); return false; }
    // unstage everything except the files the stash added; leaves the rest as unstaged changes
    const idx = R.Index.fromFlat(r.flatten(cTree)); for (const p of added) { const f = r.work.get(p); if (f) idx.set(p, f.mode, r.writeBlob(f.data)); } r.index = idx;
    this.P(this.statusSummaryForStash()); this.op = 'stash-apply'; r.emit({ type: 'stash' });
    return true;
  };
  proto.statusSummaryForStash = function () { const saved = this.outBuf; this.outBuf = []; this.cmd_status([]); const s = this.outBuf.join(''); this.outBuf = saved; return s; };

  // ---------------------------------------------------------------- bisect
  proto.cmd_bisect = function (args) {
    const r = this.repo, st = r.state, sub = args.shift();
    const need = () => { if (!st.bisect) throw new GitError("You need to start by \"git bisect start\"", 1); return st.bisect; };
    if (sub === 'start') {
      const revs = args.filter((a) => !a.startsWith('-')); const head = r.headId(); if (!head) throw new GitError('bisect requires a commit', 1);
      st.bisect = { bad: null, good: [], skip: [], log: [], startBranch: r.head.ref || head, startHead: head }; st.bisect.log.push('git bisect start'); this.P('status: waiting for both good and bad commits\n');
      if (revs.length) { st.bisect.bad = V.resolveCommit(r, revs[0]); for (const g of revs.slice(1)) st.bisect.good.push(V.resolveCommit(r, g)); this.bisectNext(); }
      this.op = 'bisect'; return;
    }
    if (sub === 'reset') {
      const b = need(); const target = args[0] ? V.resolveCommit(r, args[0]) : null;
      const home = target || (typeof b.startBranch === 'string' && b.startBranch.startsWith('refs/') ? r.refs.get(b.startBranch) : b.startBranch);
      const nf = r.flatten(r.readCommit(home).tree); T.hardReset(r, nf, this.headFlat());
      if (!target && typeof b.startBranch === 'string' && b.startBranch.startsWith('refs/')) { r.head = { ref: b.startBranch }; r.logTo('HEAD', r.headId(), home, `checkout: moving from ${this.shortId(r.headId())} to ${b.startBranch.slice(11)}`); } else r.detach(home, 'checkout: bisect reset');
      delete st.bisect; this.P(`Previous HEAD position was ${this.shortId(r.headId())}\nSwitched to ${b.startBranch && typeof b.startBranch === 'string' && b.startBranch.startsWith('refs/') ? "branch '" + b.startBranch.slice(11) + "'" : 'a detached HEAD'}\n`); this.op = 'bisect-reset'; r.emit({ type: 'checkout' }); return;
    }
    if (sub === 'log') { need().log.forEach((l) => this.P(l + '\n')); return; }
    if (['good', 'bad', 'new', 'old', 'skip'].includes(sub)) {
      const b = need(); const kind = sub === 'new' ? 'bad' : sub === 'old' ? 'good' : sub;
      const ids = args.length ? args.map((a) => V.resolveCommit(r, a)) : [r.headId()];
      for (const id of ids) {
        if (kind === 'bad') b.bad = id; else if (kind === 'good') { if (!b.good.includes(id)) b.good.push(id); } else b.skip.push(id);
        b.log.push(`git bisect ${kind} ${id}`);
      }
      this.bisectNext(); this.op = 'bisect'; return;
    }
    if (sub === 'run') {
      const b = need(); if (!args.length) throw new GitError('bisect run failed: no command provided.', 1);
      if (!this.shell) throw new GitError('bisect run needs the terminal shell', 1);
      for (let guard = 0; guard < 200; guard++) {
        if (!b.bad || !b.good.length) throw new GitError('bisect run failed: you need to mark good and bad first', 1);
        const code = this.shell(args).code; this.P(`running '${args.join(' ')}'\n`);
        if (code === 125) b.skip.push(r.headId()); else if (code >= 128 || code < 0) { this.P('bisect run failed: exit code ' + code + '\n'); this.exit = 1; return; }
        else if (code === 0) { b.good.push(r.headId()); b.log.push(`git bisect good ${r.headId()}`); } else { b.bad = r.headId(); b.log.push(`git bisect bad ${r.headId()}`); }
        if (this.bisectNext()) { this.P('bisect found first bad commit\n'); return; }
      }
      return;
    }
    throw new GitError('usage: git bisect [start|bad|good|skip|reset|log|run]', 129);
  };
  /** candidates = ancestors of bad that are not ancestors of any good. Returns true when the first bad commit is known. */
  proto.bisectNext = function () {
    const r = this.repo, b = r.state.bisect;
    if (!b.bad || !b.good.length) { if (b.bad && !b.good.length) this.P('status: waiting for good commit(s), bad commit known\n'); else if (!b.bad && b.good.length) this.P('status: waiting for bad commit, ' + b.good.length + ' good commit(s) known\n'); return false; }
    const list = V.walk(r, { include: [b.bad], exclude: b.good });
    const set = new Set(list), nr = list.length;
    if (!nr) { this.P('The merge base is bad!\n'); return true; }
    if (nr === 1 && list[0] === b.bad) { this.bisectFound(b.bad); return true; }
    // reach: number of candidate commits that are ancestors of c (inclusive)
    const memo = new Map();
    const reach = (id) => { if (memo.has(id)) return memo.get(id); const seen = new Set(), st = [id]; while (st.length) { const x = st.pop(); if (seen.has(x) || !set.has(x)) continue; seen.add(x); for (const p of r.readCommit(x).parents) st.push(p); } memo.set(id, seen.size); return seen.size; };
    let best = null, bw = -1, bestReach = 0; const skip = new Set(b.skip);
    // git (bisect.c do_find_bisection): walk oldest first; roots get their weight without a check, then merges, then single-parent commits are
    // checked and the first one within one of the exact half-way point wins; otherwise the commit with the largest min(reach, rest) is taken.
    const oldestFirst = list.slice().reverse(), inSetParents = (id) => r.readCommit(id).parents.filter((p) => set.has(p)).length;
    const half = (id) => Math.abs(2 * reach(id) - nr) <= 1;
    for (const grp of [oldestFirst.filter((id) => inSetParents(id) >= 2), oldestFirst.filter((id) => inSetParents(id) === 1)]) { const hit = grp.find((id) => !skip.has(id) && half(id)); if (hit) { best = hit; bestReach = reach(hit); break; } }
    if (!best) for (const id of oldestFirst) { if (skip.has(id) && nr > 1) continue; const rc = reach(id), w = Math.min(rc, nr - rc); if (w > bw) { bw = w; best = id; bestReach = rc; } }
    if (!best) { best = list[0]; bestReach = reach(best); }
    const left = nr - bestReach - 1, steps = (() => { if (nr < 3) return 0; let n = Math.floor(Math.log2(nr)); const e = 1 << n, x = nr - e; return e < 3 * x ? n : n - 1; })();
    const old = r.headId(); const nf = r.flatten(r.readCommit(best).tree); T.hardReset(r, nf, this.headFlat()); r.detach(best, `checkout: moving from ${r.currentBranch() || this.shortId(old)} to ${this.shortId(best)}`);
    this.P(`Bisecting: ${left} revision${left === 1 ? '' : 's'} left to test after this (roughly ${steps} step${steps === 1 ? '' : 's'})\n[${best}] ${subjectOf(r.readCommit(best).message)}\n`);
    this.detail = { best, candidates: nr }; r.emit({ type: 'checkout' }); return false;
  };
  proto.bisectFound = function (id) {
    const r = this.repo, c = r.readCommit(id);
    this.P(`${id} is the first 'bad' commit\n` + this.commitHeaderLines(id, { deco: null, dateStyle: 'default' }).join('\n') + '\n\n' + c.message.replace(/\n$/, '').split('\n').map((l) => '    ' + l).join('\n') + '\n\n');
    const a = c.parents.length ? r.flatten(r.readCommit(c.parents[0]).tree) : new Map(), ch = G.computeChanges(a, r.flatten(c.tree), { renames: this.cfgRenames }); this.P(G.formatStat(r, ch, { color: false }) + G.summaryLines(ch));
    r.state.bisect.found = id;
  };

  // ---------------------------------------------------------------- blame
  /** attribute every line of `path` at `rev` to the commit that introduced it. Returns [{id, text, final, orig}] */
  proto.blameLines = function (rev, path) {
    const r = this.repo; const tip = V.resolveCommit(r, rev);
    const content = (cid) => { const e = r.flatten(r.readCommit(cid).tree).get(path); return e ? B.bin(r.blob(e.id)) : null; };
    const text = content(tip); if (text === null) throw new GitError(`no such path ${path} in ${rev}`, 128);
    const lines = X.splitLines(text), res = new Array(lines.length).fill(null);
    // work list: [{cid, idxs:[[finalLine, lineInThisVersion]]}]
    const queue = [{ cid: tip, items: lines.map((_, i) => [i, i]) }]; const byCommit = new Map();
    while (queue.length) {
      const { cid, items } = queue.shift(); const me = content(cid); const parents = r.readCommit(cid).parents;
      let pending = items;
      for (const p of parents) {
        if (!pending.length) break; const pc = content(p); if (pc === null) continue;
        const myLines = X.splitLines(me), pLines = X.splitLines(pc), d = X.diffRecords(pLines, myLines, { algorithm: 'myers', indent: false });
        // map line in me -> line in parent for unchanged lines
        const map = new Map(); let pi = 0, mi = 0;
        for (const s of d.script.concat([{ i1: pLines.length, i2: myLines.length, chg1: 0, chg2: 0 }])) { while (pi < s.i1 && mi < s.i2) map.set(mi++, pi++); pi = s.i1 + s.chg1; mi = s.i2 + s.chg2; }
        const pass = [], keep = []; for (const [fin, li] of pending) { if (map.has(li)) pass.push([fin, map.get(li)]); else keep.push([fin, li]); }
        if (pass.length) queue.push({ cid: p, items: pass }); pending = keep;
      }
      for (const [fin, li] of pending) { res[fin] = { id: cid, orig: li + 1 }; }
      void byCommit;
    }
    return lines.map((t, i) => ({ id: res[i].id, text: t, final: i + 1, orig: res[i].orig }));
  };
  proto.cmd_blame = function (args) {
    const r = this.repo, { o, pos, dd } = parseOpts(args, { bool: ['-s', '-e', '--porcelain', '-w', '--root'], val: ['-L'], lenient: true });
    const paths = pos.concat(dd); let rev = 'HEAD', path;
    if (paths.length === 2) [rev, path] = paths; else path = paths[0]; if (!path) throw new GitError('usage: git blame [<options>] [<rev>] [--] <file>', 129);
    let lines = this.blameLines(rev, path);
    if (last(o['-L'])) { const m = /^(\d+),(\+?)(\d+)$/.exec(last(o['-L'])); if (m) lines = lines.slice(+m[1] - 1, m[2] ? +m[1] - 1 + +m[3] : +m[3]); }
    const authors = lines.map((l) => r.readCommit(l.id).author.name), aw = Math.max(...authors.map((a) => [...a].length), 0), nw = String(Math.max(...lines.map((l) => l.final), 1)).length;
    for (const [i, l] of lines.entries()) {
      const c = r.readCommit(l.id), boundary = !c.parents.length; const h = (boundary ? '^' + l.id.slice(0, 7) : l.id.slice(0, 8));
      const txt = l.text.replace(/\n$/, ''); const d = fmtDate(c.author.ts, c.author.tz, 'iso');
      this.P(o['-s'] ? `${this.c('yellow', h)} ${String(l.final).padStart(nw)}) ${txt}\n` : `${this.c('yellow', h)} (${authors[i].padEnd(aw)} ${d} ${String(l.final).padStart(nw)}) ${txt}\n`);
    }
    this.op = 'blame'; this.detail = { lines: lines.map((l) => l.id) };
  };

  // ---------------------------------------------------------------- gc / repack / pack tools
  /** every object reachable from refs, HEAD, reflogs, the index and in-progress states */
  proto.reachableObjects = function () {
    const r = this.repo, seen = new Map(), names = new Map(); const stack = [];
    const root = (id) => { if (id && r.odb.has(id)) stack.push([id, '']); };
    for (const [, v] of r.refs) root(v); if (r.headId()) root(r.headId());
    for (const log of r.reflogs.values()) for (const e of log) { root(e.new); if (e.old && !/^0+$/.test(e.old)) root(e.old); }
    for (const e of r.index.map.values()) root(e.id); for (const u of r.index.unmerged.values()) for (const k of [1, 2, 3]) if (u[k]) root(u[k].id);
    for (const k of ['origHead', 'mergeHead']) root(r.state[k]); if (r.state.merge) for (const h of r.state.merge.heads) root(h);
    while (stack.length) {
      const [id, name] = stack.pop(); if (seen.has(id)) continue; const ob = r.odb.get(id); if (!ob) continue; seen.set(id, ob); if (name) names.set(id, name);
      if (ob.type === 'commit') { const c = r.readCommit(id); stack.push([c.tree, ''], ...c.parents.map((p) => [p, ''])); }
      else if (ob.type === 'tree') for (const e of r.readTree(id)) { if (e.mode === MODE.GITLINK) continue; stack.push([e.id, (name ? name + '/' : '') + e.name]); }
      else if (ob.type === 'tag') stack.push([r.readTag(id).object, '']);
    }
    return { seen, names };
  };
  proto.repackAll = function (o) {
    const r = this.repo, { seen, names } = this.reachableObjects();
    // newest commits first so that the pack's commit order is recency order
    const list = []; const order = V.walk(r, { include: [...seen].filter(([, v]) => v.type === 'commit').map(([k]) => k), order: 'date' });
    const pushed = new Set();
    for (const id of order) { list.push({ id, type: 'commit', data: seen.get(id).data }); pushed.add(id); }
    for (const [id, ob] of seen) if (!pushed.has(id)) list.push({ id, type: ob.type, data: ob.data, name: names.get(id) });
    const res = P.writePack(list, { window: o.window || 10, depth: o.depth || 50, refDelta: !!o.refDelta });
    // keep unreachable objects that only lived in old packs as loose objects
    const old = r.odb.packs; const keepLoose = [];
    for (const p of old) for (const id of p.ids()) if (!seen.has(id)) keepLoose.push([id, p.get(id)]);
    r.odb.packs = [new P.PackFile(res.pack, res.idx)];
    for (const [id] of [...r.odb.loose]) if (seen.has(id)) r.odb.loose.delete(id);
    for (const [id, ob] of keepLoose) r.odb.loose.set(id, ob);
    return { res, count: list.length };
  };
  proto.cmd_repack = function (args) {
    const { o } = parseOpts(args, { bool: ['-a', '-d', '-l', '-q', '-f', '-F', '--no-reuse-delta'], val: ['--depth', '--window'], lenient: true });
    const out = this.repackAll({ depth: last(o['--depth']) ? +last(o['--depth']) : undefined, window: last(o['--window']) ? +last(o['--window']) : undefined, refDelta: args.includes('--ref-delta') });
    const s = out.res.stats; if (!o['-q']) this.P(`Enumerating objects: ${out.count}, done.\nCounting objects: 100% (${out.count}/${out.count}), done.\nDelta compression using up to 8 threads\nCompressing objects: 100% (${s.objects - s.deltas}/${s.objects - s.deltas}), done.\nWriting objects: 100% (${out.count}/${out.count}), done.\nTotal ${out.count} (delta ${s.deltas}), reused 0 (delta 0), pack-reused 0\n`);
    this.op = 'gc'; this.detail = { stats: s, name: out.res.name }; this.repo.emit({ type: 'gc' });
  };
  proto.cmd_gc = function (args) {
    const { o } = parseOpts(args, { bool: ['--aggressive', '--auto', '-q', '--quiet'], val: ['--prune'], prefix: ['--prune'], lenient: true });
    this.cmd_repack(['-a', '-d', ...(o['--aggressive'] ? ['--depth', '250', '--window', '250'] : []), ...(o['-q'] || o['--quiet'] ? ['-q'] : [])]);
    const prune = last(o['--prune']) || Object.keys(o).find((k) => k.startsWith('--prune=')); const r = this.repo;
    if (prune && /now/.test(String(prune))) { const { seen } = this.reachableObjects(); let n = 0; for (const id of [...r.odb.loose.keys()]) if (!seen.has(id)) { r.odb.loose.delete(id); n++; } this.P(`Removing ${n} unreachable object${n === 1 ? '' : 's'}\n`); }
  };
  proto.cmd_prune = function () { const r = this.repo, { seen } = this.reachableObjects(); let n = 0; for (const id of [...r.odb.loose.keys()]) if (!seen.has(id)) { r.odb.loose.delete(id); n++; } this.P(n ? `pruned ${n} unreachable object${n === 1 ? '' : 's'}\n` : ''); };
  proto.cmd_count_objects = function (args) {
    const r = this.repo, s = r.odb.stats(), v = args.includes('-v');
    if (!v) { this.P(`${s.loose} objects, ${Math.ceil(s.looseBytes / 1024)} kilobytes\n`); return; }
    this.P(`count: ${s.loose}\nsize: ${Math.ceil(s.looseBytes / 1024)}\nin-pack: ${s.packed}\npacks: ${s.packs}\nsize-pack: ${Math.ceil(s.packBytes / 1024)}\nprune-packable: 0\ngarbage: 0\nsize-garbage: 0\n`);
  };
  proto.cmd_verify_pack = function (args) {
    const r = this.repo, { o } = parseOpts(args, { bool: ['-v', '-s'], lenient: true }); if (!r.odb.packs.length) throw new GitError('no packs in this repository', 1);
    for (const pf of r.odb.packs) {
      const d = pf.describe().sort((a, b) => a.offset - b.offset); const chains = new Map();
      if (o['-v']) for (const x of d) { this.P(`${x.id} ${x.type.padEnd(6)} ${x.size} ${x.packedSize} ${x.offset}` + (x.depth ? ` ${x.depth} ${x.baseId}` : '') + '\n'); }
      for (const x of d) if (x.depth) chains.set(x.depth, (chains.get(x.depth) || 0) + 1);
      if (o['-v']) { this.P(`non delta: ${d.filter((x) => !x.depth).length} object${d.filter((x) => !x.depth).length === 1 ? '' : 's'}\n`); for (const [k, n] of [...chains].sort((a, b) => a[0] - b[0])) this.P(`chain length = ${k}: ${n} object${n === 1 ? '' : 's'}\n`); }
      this.P(`.git/objects/pack/pack-${pf.name}.pack: ok\n`);
    }
  };
  proto.cmd_fsck = function () {
    const r = this.repo; let problems = 0; const dangling = [];
    const ids = r.odb.allIds(); const referenced = new Set();
    for (const id of ids) {
      const ob = r.odb.get(id);
      if (O.hashObject(ob.type, ob.data) !== id) { this.W(`error: hash mismatch for ${id}\n`); problems++; continue; }
      try {
        if (ob.type === 'tree') for (const e of O.parseTree(ob.data)) { referenced.add(e.id); if (e.mode !== MODE.GITLINK && !r.odb.has(e.id)) { this.W(`broken link from    tree ${id}\n              to    ${O.typeOfMode(e.mode)} ${e.id}\nmissing ${O.typeOfMode(e.mode)} ${e.id}\n`); problems++; } }
        else if (ob.type === 'commit') { const c = O.parseCommit(ob.data); for (const x of [c.tree, ...c.parents]) { referenced.add(x); if (!r.odb.has(x)) { this.W(`broken link from  commit ${id}\n              to    object ${x}\nmissing object ${x}\n`); problems++; } } }
        else if (ob.type === 'tag') { const t = O.parseTag(ob.data); referenced.add(t.object); if (!r.odb.has(t.object)) { this.W(`missing object ${t.object}\n`); problems++; } }
      } catch (e) { this.W(`error: ${id}: ${e.message}\n`); problems++; }
    }
    const { seen } = this.reachableObjects(); for (const id of ids) if (!seen.has(id)) dangling.push(id);
    for (const [name, id] of r.refs) if (!r.odb.has(id)) { this.W(`error: ${name}: invalid sha1 pointer ${id}\n`); problems++; }
    this.P(`Checking object directories: 100% (256/256), done.\nChecking objects: 100% (${ids.length}/${ids.length}), done.\n`);
    for (const id of dangling.filter((x) => !referenced.has(x))) this.P(`dangling ${r.typeOf(id)} ${id}\n`);
    if (problems) this.exit = 2;
  };

  // ---------------------------------------------------------------- plumbing
  proto.cmd_rev_parse = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['--verify', '--git-dir', '--show-toplevel', '--is-inside-work-tree', '--is-bare-repository', '--abbrev-ref', '--symbolic-full-name', '-q', '--quiet', '--show-prefix', '--show-cdup', '--git-path'], val: ['--short', '--abbrev'], prefix: ['--short='], lenient: true });
    const shortN = last(o['--short']) || (Object.keys(o).find((k) => k.startsWith('--short=')) || '').split('=')[1] || (o['--short'] === true ? 7 : null);
    if (o['--git-dir']) { this.P('.git\n'); return; } if (o['--show-toplevel']) { this.P('/project\n'); return; } if (o['--is-inside-work-tree']) { this.P('true\n'); return; } if (o['--is-bare-repository']) { this.P('false\n'); return; } if (o['--show-prefix']) { this.P('\n'); return; }
    for (const a of pos) {
      if (a === 'HEAD' && o['--abbrev-ref']) { this.P((r.currentBranch() || 'HEAD') + '\n'); continue; }
      if (o['--abbrev-ref'] || o['--symbolic-full-name']) { const full = r.refs.has('refs/heads/' + a) ? 'refs/heads/' + a : r.refs.has('refs/tags/' + a) ? 'refs/tags/' + a : a === 'HEAD' ? r.head.ref : null; if (full) { this.P((o['--abbrev-ref'] ? full.replace(/^refs\/(heads|tags|remotes)\//, '') : full) + '\n'); continue; } }
      let id; try { id = V.resolve(r, a); } catch (e) { if (o['--verify'] || o['-q']) { this.exit = 1; if (!o['-q'] && !o['--quiet']) this.W(`fatal: Needed a single revision\n`); return; } throw e; }
      this.P((shortN ? V.abbrev(r, id, +shortN || 7) : id) + '\n');
    }
  };
  proto.cmd_rev_list = function (args) {
    const r = this.repo, { o, pos, dd, hasDD } = parseOpts(args, { bool: ['--count', '--reverse', '--all', '--first-parent', '--no-merges', '--topo-order', '--date-order', '--parents', '--merges', '--objects'], val: ['--max-count', '-n'], prefix: ['--max-count='], lenient: true, alias: { '-n': '--max-count' } });
    const pr = V.parseRevArgs(r, hasDD ? pos.concat(['--'], dd) : pos); const mc = last(o['--max-count']) || (Object.keys(o).find((k) => k.startsWith('--max-count=')) || '').split('=')[1];
    let include = pr.include; if (o['--all']) { include = [...r.refs.values()].filter((v) => r.isCommit(v)); if (r.headId()) include.push(r.headId()); }
    if (!include.length && r.headId() && !pr.revArgs.length) include = [r.headId()];
    const ids = V.walk(r, { include, exclude: pr.exclude, order: o['--topo-order'] ? 'topo' : o['--date-order'] ? 'date-order' : 'date', firstParent: !!o['--first-parent'], noMerges: !!o['--no-merges'], reverse: !!o['--reverse'], maxCount: mc ? +mc : undefined, paths: pr.paths.length ? pr.paths : null, filter: o['--merges'] ? (id, c) => c.parents.length > 1 : null });
    if (o['--count']) { this.P(ids.length + '\n'); return; }
    for (const id of ids) this.P(id + (o['--parents'] ? r.readCommit(id).parents.map((p) => ' ' + p).join('') : '') + '\n');
  };
  proto.cmd_merge_base = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['--all', '-a', '--is-ancestor', '--octopus'] });
    const [a, b] = pos.map((p) => V.resolveCommit(r, p));
    if (o['--is-ancestor']) { this.exit = V.isAncestor(r, a, b) ? 0 : 1; return; }
    const bs = V.mergeBases(r, a, b); if (!bs.length) { this.exit = 1; return; }
    this.P((o['--all'] || o['-a'] ? bs : bs.slice(0, 1)).join('\n') + '\n');
  };
  proto.cmd_cat_file = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['-t', '-s', '-p', '-e', '--batch', '--batch-check'] });
    if (o['-e']) { const id = V.tryResolve(r, pos[0]); this.exit = id && r.odb.has(id) ? 0 : 1; return; }
    let type = null, spec = pos[0]; if (pos.length === 2) { type = pos[0]; spec = pos[1]; }
    const id = V.resolve(r, spec), ob = r.obj(id);
    if (o['-t']) { this.P(ob.type + '\n'); return; } if (o['-s']) { this.P(ob.data.length + '\n'); return; }
    if (type && type !== ob.type) { const peeled = V.peel(r, id, type); this.P(B.text(r.obj(peeled).data)); return; }
    if (o['-p'] || type) {
      if (ob.type === 'tree') this.P(r.readTree(id).map((e) => `${e.mode} ${O.typeOfMode(e.mode)} ${e.id}\t${e.name}\n`).join('')); else this.P(B.text(ob.data));
    } else this.P(B.text(ob.data));
  };
  proto.cmd_hash_object = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['-w', '--stdin'], val: ['-t'] }); const type = last(o['-t']) || 'blob';
    for (const p of pos) { const f = r.work.get(p.replace(/^\.\//, '')); if (!f) throw new GitError(`could not open '${p}' for reading: No such file or directory`, 128); this.P((o['-w'] ? r.odb.put(type, f.data) : O.hashObject(type, f.data)) + '\n'); }
  };
  proto.cmd_ls_tree = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['-r', '-t', '-l', '--long', '--name-only', '--name-status', '-d'] });
    const id = V.peel(r, V.resolve(r, pos[0] || 'HEAD'), 'tree'); const filter = pos.slice(1).map((p) => p.replace(/\/$/, ''));
    const emit = (treeId, prefix) => {
      for (const e of r.readTree(treeId)) {
        const p = prefix + e.name, isT = O.isTreeMode(e.mode);
        if (filter.length && !filter.some((f) => p === f || p.startsWith(f + '/') || f.startsWith(p + '/'))) continue;
        if (isT && o['-r']) { if (o['-t']) this.P(this.lsRow(e, p, o, r)); emit(e.id, p + '/'); continue; }
        this.P(this.lsRow(e, p, o, r));
      }
    };
    emit(id, '');
  };
  proto.lsRow = function (e, p, o, r) { const isT = O.isTreeMode(e.mode); if (o['--name-only']) return p + '\n'; const sz = o['-l'] || o['--long'] ? (isT ? '       -' : String(r.blob(e.id).length).padStart(8)) + '\t' : ''; return `${e.mode} ${O.typeOfMode(e.mode)} ${e.id}${sz ? ' ' + sz : '\t'}${p}\n`; };
  proto.cmd_ls_files = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['-s', '--stage', '-u', '--unmerged', '-c', '--cached', '-o', '--others', '-m', '--modified', '-d', '--deleted', '--exclude-standard'], alias: { '--stage': '-s', '--unmerged': '-u', '--cached': '-c', '--others': '-o', '--modified': '-m', '--deleted': '-d' } });
    const filter = (p) => !pos.length || pos.some((s) => R.pathspecMatch(s, p));
    if (o['-o']) { const ign = r.makeIgnorer(); for (const p of r.workPaths()) if (!r.index.has(p) && !p.startsWith('.git/') && !ign(p) && filter(p)) this.P(p + '\n'); return; }
    if (o['-m'] || o['-d']) { for (const p of r.index.paths()) { const e = r.index.get(p), f = r.work.get(p); if (!e || !filter(p)) continue; if (o['-d'] && !f) this.P(p + '\n'); else if (o['-m'] && f && (f.mode !== e.mode || r.workIdOf(f) !== e.id)) this.P(p + '\n'); } return; }
    for (const row of r.index.rows()) { if (!filter(row.path)) continue; if (o['-u'] && row.stage === 0) continue; this.P(o['-s'] || o['-u'] ? `${row.mode} ${row.id} ${row.stage}\t${row.path}\n` : row.path + '\n'); }
  };
  proto.cmd_write_tree = function () { if (this.hasUnmerged()) throw new GitError('error: invalid object / unmerged entries in the index\nfatal: git-write-tree: error building trees', 128); this.P(this.writeIndexTree() + '\n'); };
  proto.cmd_commit_tree = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { val: ['-p', '-m', '-F'] }); const tree = V.peel(r, V.resolve(r, pos[0]), 'tree');
    const id = this.makeCommit({ tree, parents: (o['-p'] || []).map((p) => V.resolveCommit(r, p)), message: (o['-m'] || ['']).join('\n\n') + '\n' }); this.P(id + '\n');
  };
  proto.cmd_update_ref = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['-d', '--no-deref'], val: ['-m'] }); const [name, val] = pos;
    if (o['-d']) { r.deleteRef(name); return; }
    const id = V.resolve(r, val); if (name === 'HEAD') { r.moveHead(id, last(o['-m']) || 'update-ref'); return; } r.updateRef(name, id, last(o['-m']) || '');
  };
  proto.cmd_symbolic_ref = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['--short', '-q', '-d'], val: ['-m'] });
    if (pos.length === 1) { if (!r.head.ref) { this.exit = 1; this.W('fatal: ref HEAD is not a symbolic ref\n'); return; } this.P((o['--short'] ? r.head.ref.replace(/^refs\/heads\//, '') : r.head.ref) + '\n'); return; }
    if (pos[0] === 'HEAD') { r.head = { ref: pos[1] }; return; } throw new GitError('only HEAD is supported', 128);
  };
  proto.cmd_show_ref = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['--heads', '--tags', '-d', '--head', '--verify', '-q'], lenient: true });
    if (o['--head'] && r.headId()) this.P(`${r.headId()} HEAD\n`);
    for (const [k, v] of r.listRefs()) { if (o['--heads'] && !k.startsWith('refs/heads/')) continue; if (o['--tags'] && !k.startsWith('refs/tags/')) continue; if (pos.length && !pos.some((p) => k === p || k.endsWith('/' + p))) continue; this.P(`${v} ${k}\n`); if (o['-d'] && r.typeOf(v) === 'tag') this.P(`${V.peel(r, v, '')} ${k}^{}\n`); }
  };
  proto.cmd_for_each_ref = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { val: ['--format', '--sort'], prefix: ['--format=', '--sort='] }); const fmt = last(o['--format']) || '%(objectname) %(objecttype)\t%(refname)';
    for (const [k, v] of r.listRefs()) { if (pos.length && !pos.some((p) => k.startsWith(p))) continue; this.P(fmt.replace(/%\(([a-z:]+)\)/g, (m, f) => ({ objectname: v, 'objectname:short': V.abbrev(r, v, 7), objecttype: r.typeOf(v), refname: k, 'refname:short': k.replace(/^refs\/(heads|tags|remotes)\//, ''), subject: r.typeOf(v) === 'commit' ? subjectOf(r.readCommit(v).message) : '' }[f] ?? m)) + '\n'); }
  };
  proto.cmd_clean = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['-f', '--force', '-n', '--dry-run', '-d', '-x', '-X', '-q', '-i'], alias: { '--force': '-f', '--dry-run': '-n' } });
    if (!o['-f'] && !o['-n']) throw new GitError('clean.requireForce defaults to true and neither -i, -n, nor -f given; refusing to clean', 128);
    const st = this.statusData(); let list = st.untracked.filter((u) => o['-d'] || !u.endsWith('/')); if (o['-x']) list = list.concat(st.ignored);
    if (pos.length) list = list.filter((p) => pos.some((s) => R.pathspecMatch(s, p.replace(/\/$/, ''))));
    for (const u of list) { this.P(`${o['-n'] ? 'Would remove' : 'Removing'} ${u}\n`); if (!o['-n']) for (const p of [...r.work.keys()]) if (p === u || (u.endsWith('/') && p.startsWith(u))) r.removeFile(p); }
    this.op = 'clean';
  };
  proto.cmd_grep = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['-n', '-i', '-l', '-c', '-q', '-w', '--cached', '-v', '-E', '-F', '--line-number', '-I'], val: ['-e'], alias: { '--line-number': '-n' } });
    const pat = last(o['-e']) || pos.shift(); if (pat === undefined) throw new GitError('no pattern given', 128);
    const re = o['-F'] ? new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), o['-i'] ? 'i' : '') : new RegExp(o['-w'] ? '\\b(?:' + pat + ')\\b' : pat, o['-i'] ? 'i' : ''); let found = false;
    for (const p of r.index.paths()) {
      if (pos.length && !pos.some((s) => R.pathspecMatch(s, p))) continue; const f = r.work.get(p); const data = o['--cached'] ? (r.index.get(p) ? r.blob(r.index.get(p).id) : null) : f && f.data; if (!data || G.isBinary(data)) continue;
      const lines = B.text(data).split('\n'); if (lines[lines.length - 1] === '') lines.pop();
      let n = 0; for (let i = 0; i < lines.length; i++) if (re.test(lines[i]) !== !!o['-v']) { n++; found = true; if (!o['-l'] && !o['-c'] && !o['-q']) this.P(`${p}:${o['-n'] ? (i + 1) + ':' : ''}${lines[i]}\n`); }
      if (o['-l'] && n) this.P(p + '\n'); if (o['-c'] && n) this.P(`${p}:${n}\n`);
    }
    if (!found) this.exit = 1;
  };
  proto.cmd_shortlog = function (args) {
    const r = this.repo, { o } = parseOpts(args, { bool: ['-s', '-n', '-e'], lenient: true }), ids = V.walk(r, { include: r.headId() ? [r.headId()] : [] }); const m = new Map();
    for (const id of ids) { const c = r.readCommit(id), k = c.author.name; if (!m.has(k)) m.set(k, []); m.get(k).push(subjectOf(c.message)); }
    const rows = [...m].sort((a, b) => (o['-n'] ? b[1].length - a[1].length : 0) || B.cmpStr(a[0], b[0]));
    for (const [k, v] of rows) { if (o['-s']) this.P(`${String(v.length).padStart(6)}\t${k}\n`); else this.P(`${k} (${v.length}):\n` + v.reverse().map((s) => '      ' + s + '\n').join('') + '\n'); }
  };
  proto.cmd_describe = function (args) {
    const r = this.repo, { o, pos } = parseOpts(args, { bool: ['--tags', '--always', '--all', '--long'] }); const id = V.resolveCommit(r, pos[0] || 'HEAD');
    const tags = new Map(); for (const [k, v] of r.listRefs('refs/tags/')) { let c; try { c = V.peel(r, v, 'commit'); } catch (e) { continue; } if (o['--tags'] || r.typeOf(v) === 'tag') tags.set(c, k.slice(10)); }
    const walk = V.walk(r, { include: [id], order: 'date' }); let n = 0;
    for (const c of walk) { if (tags.has(c)) { this.P(n === 0 && !o['--long'] ? tags.get(c) + '\n' : `${tags.get(c)}-${n}-g${this.shortId(id)}\n`); return; } n++; }
    if (o['--always']) { this.P(this.shortId(id) + '\n'); return; } throw new GitError('No names found, cannot describe anything.', 128);
  };
  proto.cmd_apply = function () { throw new GitError('apply is not implemented in this terminal (use the editor or a three-way merge)', 1); };
  proto.cmd_version = function () { this.P('git version 2.55.0.chronicle\n'); };
  proto.cmd_ls_remote = function () { this.exit = 128; this.W('fatal: no remote repository in this offline environment\n'); };
  for (const n of ['fetch', 'pull', 'push', 'clone', 'remote']) proto['cmd_' + n] = function () { throw new GitError(`'${n}' needs a network and a remote; Chronicle is entirely offline and works on one local repository`, 1); };

  return { Git };
});
