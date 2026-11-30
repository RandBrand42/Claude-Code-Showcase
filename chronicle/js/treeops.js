/* CHRONICLE - treeops.js : three-way tree merge (ort-style: per-path, with recursive merge bases for criss-cross histories),
 * the two-way checkout rules of Git's unpack-trees (what may be overwritten), and helpers that apply results to index and work tree. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'), require('./objects.js'), require('./xdiff.js'), require('./revs.js'), require('./repo.js'));
  else { root.Chron = root.Chron || {}; root.Chron.treeops = factory(root.Chron.bytes, root.Chron.objects, root.Chron.xdiff, root.Chron.revs, root.Chron.repo); }
})(typeof window !== 'undefined' ? window : globalThis, function (B, O, X, V, R) {
  'use strict';
  const { MODE } = O, same = R.same;
  const isRegular = (e) => e && (e.mode === MODE.FILE || e.mode === MODE.EXEC);
  const looksBinary = (u8) => { const n = Math.min(u8.length, 8000); for (let i = 0; i < n; i++) if (u8[i] === 0) return true; return false; };

  /** Merge three flat trees. opts: {label1, label2, labelBase, level, favor}
   *  -> {result: Map path->{mode,id} (everything that merged cleanly), conflicts: [{path, kind, stages, work:{data,mode}|null, text}], messages: [string], autoMerged:[path]} */
  function mergeTrees(repo, base, ours, theirs, opts) {
    opts = opts || {}; const result = new Map(), conflicts = [], messages = [], autoMerged = [];
    const all = new Set([...base.keys(), ...ours.keys(), ...theirs.keys()]);
    const paths = [...all].sort(B.cmpStr);
    // directory/file conflicts: a path that is a file on one side and a directory (prefix of other paths) on the other
    const dfPaths = new Set();
    for (const p of paths) { const parts = p.split('/'); for (let i = 1; i < parts.length; i++) { const d = parts.slice(0, i).join('/'); if (all.has(d)) dfPaths.add(d); } }
    for (const p of paths) {
      const b = base.get(p), o = ours.get(p), t = theirs.get(p);
      if (dfPaths.has(p)) {
        if (same(o, t)) { if (o) result.set(p, o); continue; }
        if (same(b, o)) { if (t) result.set(p, t); continue; }
        if (same(b, t)) { if (o) result.set(p, o); continue; }
        // file vs directory: keep the directory's files, put the file under another name
        const side = o ? 'ours' : 'theirs', e = o || t, label = o ? (opts.label1 || 'HEAD') : (opts.label2 || 'theirs');
        conflicts.push({ path: p, kind: 'directory/file', stages: { 1: b, 2: o, 3: t }, work: { data: repo.blob(e.id), mode: e.mode, path: p + '~' + label }, text: `CONFLICT (file/directory): directory in the way of ${p} from ${side === 'ours' ? opts.label1 || 'HEAD' : opts.label2}; moving it to ${p}~${label} instead.` });
        continue;
      }
      if (same(o, t)) { if (o) result.set(p, o); continue; }
      if (same(b, o)) { if (t) result.set(p, t); continue; }
      if (same(b, t)) { if (o) result.set(p, o); continue; }
      // genuinely changed on both sides
      if (o && t) {
        let mode, modeConflict = false;
        if (o.mode === t.mode) mode = o.mode; else if (b && b.mode === o.mode) mode = t.mode; else if (b && b.mode === t.mode) mode = o.mode; else { mode = o.mode; modeConflict = true; }
        if (!isRegular(o) || !isRegular(t) || (b && !isRegular(b) && b.mode !== o.mode && false)) {
          conflicts.push({ path: p, kind: 'content', stages: { 1: b, 2: o, 3: t }, work: { data: repo.blob(o.id), mode: o.mode }, text: `CONFLICT (content): Merge conflict in ${p}` });
          continue;
        }
        if (o.id === t.id) { if (modeConflict) conflicts.push({ path: p, kind: 'mode', stages: { 1: b, 2: o, 3: t }, work: { data: repo.blob(o.id), mode: o.mode }, text: `CONFLICT (modify/modify): permissions differ in ${p}` }); else result.set(p, { mode, id: o.id }); continue; }
        const od = repo.blob(o.id), td = repo.blob(t.id), bd = b ? repo.blob(b.id) : new Uint8Array(0);
        if (looksBinary(od) || looksBinary(td) || (b && looksBinary(bd))) {
          conflicts.push({ path: p, kind: 'binary', stages: { 1: b, 2: o, 3: t }, work: { data: od, mode: o.mode }, text: `warning: Cannot merge binary files: ${p} (${opts.label1 || 'HEAD'} vs. ${opts.label2 || 'theirs'})\nCONFLICT (content): Merge conflict in ${p}` });
          continue;
        }
        autoMerged.push(p);
        const m = X.merge3(B.bin(od), B.bin(bd), B.bin(td), { label1: opts.label1 || 'HEAD', label2: opts.label2 || 'theirs', labelBase: opts.labelBase || 'merged common ancestors', level: opts.level || 'zealous', markerSize: opts.markerSize || 7, favor: opts.favor });
        const merged = B.unbin(m.text);
        if (m.clean && !modeConflict) { result.set(p, { mode, id: repo.writeBlob(merged) }); }
        else conflicts.push({ path: p, kind: b ? 'content' : 'add/add', stages: { 1: b, 2: o, 3: t }, work: { data: merged, mode }, text: `CONFLICT (${b ? 'content' : 'add/add'}): Merge conflict in ${p}`, mergedId: repo.writeBlob(merged) });
        continue;
      }
      // modify/delete (one side deleted what the other changed)
      const kept = o || t, dels = o ? opts.label2 || 'theirs' : opts.label1 || 'HEAD', keeps = o ? opts.label1 || 'HEAD' : opts.label2 || 'theirs';
      conflicts.push({ path: p, kind: 'modify/delete', stages: { 1: b, 2: o, 3: t }, work: { data: repo.blob(kept.id), mode: kept.mode },
        text: `CONFLICT (modify/delete): ${p} deleted in ${dels} and modified in ${keeps}.  Version ${keeps} of ${p} left in tree.` });
    }
    return { result, conflicts, messages, autoMerged };
  }

  /** The tree to use as merge base for commits a and b: their (single) merge base, the empty tree, or for criss-cross histories
   *  the merge of the merge bases computed recursively (a virtual commit; conflicts are committed as marker text, like git does). */
  function baseFor(repo, a, b, opts, depth) {
    depth = depth || 0; const bases = V.mergeBases(repo, a, b).reverse(); // git folds the bases oldest first
    if (!bases.length) return { flat: new Map(), id: null, count: 0 };
    if (bases.length === 1) return { flat: repo.flatten(repo.readCommit(bases[0]).tree), id: bases[0], count: 1 };
    let acc = bases[0], accTreeFlat = repo.flatten(repo.readCommit(acc).tree);
    for (let i = 1; i < bases.length; i++) {
      const next = bases[i], inner = baseFor(repo, acc, next, opts, depth + 1);
      const m = mergeTrees(repo, inner.flat, accTreeFlat, repo.flatten(repo.readCommit(next).tree), { label1: 'Temporary merge branch 1', label2: 'Temporary merge branch 2', level: opts && opts.level, markerSize: 7 + 2 * (depth + 1) });
      const flat = new Map(m.result);
      for (const c of m.conflicts) { const data = c.work.data; flat.set(c.path, { mode: c.work.mode, id: repo.writeBlob(data) }); }
      const tree = repo.treeFromFlat(flat);
      const when = Math.max(V.dateOf(repo, acc), V.dateOf(repo, next)), who = { name: 'merge', email: 'merge@virtual', ts: when, tz: '+0000' };
      const c = { tree, parents: [acc, next], author: who, committer: who, message: 'virtual merge base\n', extra: [] };
      const id = O.hashObject('commit', O.serializeCommit(c)); const parsed = O.parseCommit(O.serializeCommit(c)); parsed.id = id; repo.virtualCommits.set(id, parsed);
      acc = id; accTreeFlat = flat;
    }
    return { flat: accTreeFlat, id: acc, count: bases.length, virtual: true };
  }

  // ---------------------------------------------------------------- applying results to the index and work tree
  /** paths whose work tree file differs from the index (or exist untracked) among `paths` */
  function dirtyPaths(repo, paths) {
    const local = [], untracked = [];
    for (const p of paths) {
      const f = repo.work.get(p), ie = repo.index.get(p);
      if (repo.index.isUnmerged(p)) { local.push(p); continue; }
      if (!f) continue; // deleted in the work tree counts as clean for overwriting
      if (!ie) { untracked.push(p); continue; }
      if (f.mode !== ie.mode || repo.workIdOf(f) !== ie.id) local.push(p);
    }
    return { local, untracked };
  }

  /** Git's two-way merge decision table (unpack-trees twoway_merge) for checkout/switch. oldFlat = HEAD tree, newFlat = target tree.
   *  Returns {errors:{local, untracked, unmerged}, plan: [{path, op:'write'|'delete', entry}]}. force = ignore local changes (checkout -f, reset --hard). */
  function planCheckout(repo, oldFlat, newFlat, force) {
    const plan = [], local = [], untracked = [], paths = new Set([...oldFlat.keys(), ...newFlat.keys(), ...repo.index.map.keys(), ...repo.index.unmerged.keys()]);
    const unmerged = [];
    const wtMatchesIndex = (p, cur) => { const f = repo.work.get(p); if (!f) return true; return f.mode === cur.mode && repo.workIdOf(f) === cur.id; };
    for (const p of [...paths].sort(B.cmpStr)) {
      const cur = repo.index.get(p), old = oldFlat.get(p), nw = newFlat.get(p);
      if (force) {
        if (nw) { const f = repo.work.get(p); if (!cur || !same(cur, nw) || !f || f.mode !== nw.mode || repo.workIdOf(f) !== nw.id || repo.index.isUnmerged(p)) plan.push({ path: p, op: 'write', entry: nw }); }
        else if (cur || old || repo.index.isUnmerged(p)) plan.push({ path: p, op: 'delete' });
        continue;
      }
      if (repo.index.isUnmerged(p)) { if (same(old, nw)) { if (nw) plan.push({ path: p, op: 'write', entry: nw }); else plan.push({ path: p, op: 'delete' }); } else unmerged.push(p); continue; }
      if (cur) {
        if ((!old && !nw) || (!old && nw && same(cur, nw)) || (old && nw && same(old, nw)) || (old && nw && !same(old, nw) && same(cur, nw))) continue; // keep
        if (old && !nw && same(cur, old)) { if (!wtMatchesIndex(p, cur)) local.push(p); else plan.push({ path: p, op: 'delete' }); continue; }
        if (old && nw && same(cur, old) && !same(cur, nw)) { if (!wtMatchesIndex(p, cur)) local.push(p); else plan.push({ path: p, op: 'write', entry: nw }); continue; }
        local.push(p); continue;
      }
      if (nw) {
        if (old) { if (same(old, nw)) continue; local.push(p); continue; } // the path was deleted from the index; the target changes it
        const f = repo.work.get(p); if (f) { untracked.push(p); continue; }
        // a file where the new tree wants a directory (or the other way round) is untracked content in the way too
        const parts = p.split('/'); let blocked = false; for (let i = 1; i < parts.length; i++) if (repo.work.has(parts.slice(0, i).join('/')) && !repo.index.has(parts.slice(0, i).join('/'))) blocked = true;
        if (blocked) { untracked.push(p); continue; }
        plan.push({ path: p, op: 'write', entry: nw }); continue;
      }
    }
    return { errors: { local, untracked, unmerged }, plan };
  }
  function runPlan(repo, plan) {
    for (const a of plan) {
      if (a.op === 'write') { repo.index.set(a.path, a.entry.mode, a.entry.id); repo.forceWrite(a.path, a.entry.data || repo.blob(a.entry.id), a.entry.mode); }
      else { repo.index.remove(a.path); repo.removeFile(a.path); }
    }
  }
  /** message git prints when a checkout/merge would overwrite local changes */
  function overwriteMessage(errors, what) {
    let m = '';
    if (errors.unmerged && errors.unmerged.length) m += 'error: you need to resolve your current index first\n' + errors.unmerged.map((p) => `${p}: needs merge`).join('\n') + '\n';
    if (errors.local.length) m += `error: Your local changes to the following files would be overwritten by ${what}:\n` + errors.local.map((p) => '\t' + p).join('\n') + `\nPlease commit your changes or stash them before you ${what === 'checkout' ? 'switch branches' : what}.\nAborting\n`;
    if (errors.untracked.length) m += `error: The following untracked working tree files would be overwritten by ${what}:\n` + errors.untracked.map((p) => '\t' + p).join('\n') + `\nPlease move or remove them before you ${what === 'checkout' ? 'switch branches' : what}.\nAborting\n`;
    return m;
  }

  /** Make index and work tree equal to `flat` (reset --hard semantics). Untracked files stay unless a tracked path needs the space. */
  function hardReset(repo, flat, oldFlat) {
    const touched = new Set([...flat.keys(), ...(oldFlat ? oldFlat.keys() : []), ...repo.index.map.keys(), ...repo.index.unmerged.keys()]);
    for (const p of touched) {
      const e = flat.get(p);
      if (e) { const f = repo.work.get(p); if (!f || f.mode !== e.mode || repo.workIdOf(f) !== e.id) repo.forceWrite(p, repo.blob(e.id), e.mode); }
      else repo.removeFile(p);
    }
    repo.index = R.Index.fromFlat(flat);
  }

  return { mergeTrees, baseFor, dirtyPaths, planCheckout, runPlan, overwriteMessage, hardReset, looksBinary, isRegular };
});
