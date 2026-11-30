/* CHRONICLE - revs.js : revision syntax (rev-parse), history walking (rev-list orders), merge bases. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'), require('./objects.js'), require('./repo.js'));
  else { root.Chron = root.Chron || {}; root.Chron.revs = factory(root.Chron.bytes, root.Chron.objects, root.Chron.repo); }
})(typeof window !== 'undefined' ? window : globalThis, function (B, O, R) {
  'use strict';
  class GitError extends Error { constructor(msg, code) { super(msg); this.code = code || 128; } }
  const HEX = /^[0-9a-f]+$/;

  // ---------------------------------------------------------------- resolving names
  function lookupRef(repo, name) {
    if (name === 'HEAD' || name === '@') { const h = repo.headId(); if (!h) throw new GitError("ambiguous argument 'HEAD': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'"); return h; }
    const st = { ORIG_HEAD: 'origHead', MERGE_HEAD: 'mergeHead', CHERRY_PICK_HEAD: 'cherryPickHead', REVERT_HEAD: 'revertHead' };
    if (st[name] && repo.state && repo.state[st[name]]) return repo.state[st[name]];
    for (const c of [name, 'refs/' + name, 'refs/tags/' + name, 'refs/heads/' + name, 'refs/remotes/' + name]) { const v = repo.refs.get(c); if (v) return v; }
    return null;
  }
  function shortLookup(repo, pre) {
    if (pre.length < 4 || pre.length > 40 || !HEX.test(pre)) return null;
    const m = repo.odb.prefix(pre);
    if (m.length === 1) return m[0];
    if (m.length > 1) throw new GitError(`short object ID ${pre} is ambiguous`);
    return null;
  }
  /** peel tags down to a commit/tree/blob. want: 'commit' | 'tree' | 'blob' | 'tag' | '' (no type = fully peel tags) */
  function peel(repo, id, want) {
    let cur = id;
    for (;;) {
      const t = repo.typeOf(cur);
      if (want === t || (want === 'tag' && t === 'tag')) return cur;
      if (t === 'tag') { if (want === 'tag') return cur; cur = repo.readTag(cur).object; continue; }
      if (want === '' || want === undefined) return cur;
      if (want === 'tree' && t === 'commit') return repo.readCommit(cur).tree;
      if (want === 'commit') throw new GitError(`${id} cannot be peeled to a commit`);
      throw new GitError(`object ${id} is a ${t}, not a ${want}`);
    }
  }
  const asCommit = (repo, id) => peel(repo, id, 'commit');

  function reflogLookup(repo, name, n) {
    const log = repo.reflog(name);
    if (n >= log.length) { if (log.length === 0 && n === 0) { const v = lookupRef(repo, name); if (v) return v; } throw new GitError(`log for '${name}' only has ${log.length} entries`); }
    return log[log.length - 1 - n].new;
  }
  /** previous branches from HEAD's reflog: "checkout: moving from X to Y" */
  function previousBranches(repo) {
    const out = []; const log = repo.reflog('HEAD');
    for (let i = log.length - 1; i >= 0; i--) { const m = /^checkout: moving from (.+) to (.+)$/.exec(log[i].msg); if (m) out.push(m[1]); }
    return out;
  }

  /** Resolve a revision expression to an object id. Supports name, abbreviated ids, ~N ^N ^{type} ^{/re} @{N} @{-N} rev:path :path :/text. */
  function resolve(repo, spec, opts) {
    opts = opts || {};
    let s = spec; if (s === '') throw new GitError('empty revision');
    // :/text and :path (index)
    if (s[0] === ':') {
      if (s[1] === '/') { const re = new RegExp(s.slice(2)); for (const id of walk(repo, { include: [...repo.refs.values(), ...(repo.headId() ? [repo.headId()] : [])].filter((x) => repo.isCommit(x)) }))  { if (re.test(repo.readCommit(id).message)) return id; } throw new GitError(`no commit message matches '${s.slice(2)}'`); }
      let stage = 0, path = s.slice(1); const m = /^([0-3]):(.*)$/.exec(path); if (m) { stage = +m[1]; path = m[2]; }
      if (stage === 0) { const e = repo.index.get(path); if (e) return e.id; } else { const u = repo.index.unmerged.get(path); if (u && u[stage]) return u[stage].id; }
      throw new GitError(`path '${path}' does not exist (neither on disk nor in the index)`);
    }
    // split the base name from suffix operators
    let i = 0;
    while (i < s.length) { const c = s[i]; if (c === '^' || c === '~' || c === ':' ) break; if (c === '@' && s[i + 1] === '{') break; i++; }
    const base = s.slice(0, i); let rest = s.slice(i), cur = null, curName = null;
    if (base === '' && rest[0] === '@') { cur = lookupRef(repo, 'HEAD'); curName = 'HEAD'; }
    else if (base === '' && (rest[0] === '^' || rest[0] === '~')) { throw new GitError(`bad revision '${spec}'`); }
    else if (base === '' ) throw new GitError(`bad revision '${spec}'`);
    else {
      cur = lookupRef(repo, base); curName = base;
      if (!cur && base.length === 40 && HEX.test(base) && repo.odb.has(base)) cur = base;
      if (!cur) { cur = shortLookup(repo, base); curName = null; }
      if (!cur && !HEX.test(base)) curName = null;
      if (!cur) throw new GitError(`ambiguous argument '${spec}': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'`);
    }
    while (rest.length) {
      let m;
      if ((m = /^@\{(-?\d+)\}/.exec(rest))) {
        const n = +m[1];
        if (n < 0) { const prev = previousBranches(repo)[-n - 1]; if (prev === undefined) throw new GitError(`only ${previousBranches(repo).length} checkout(s) have been recorded`); const v = lookupRef(repo, prev) || shortLookup(repo, prev); if (!v) throw new GitError(`bad revision '${spec}'`); cur = v; curName = null; }
        else { const ref = curName && curName !== 'HEAD' && curName !== '@' ? (repo.refs.has('refs/heads/' + curName) ? 'refs/heads/' + curName : repo.refs.has(curName) ? curName : repo.refs.has('refs/' + curName) ? 'refs/' + curName : 'refs/tags/' + curName) : 'HEAD'; cur = reflogLookup(repo, ref, n); curName = null; }
        rest = rest.slice(m[0].length); continue;
      }
      if ((m = /^\^\{([^}]*)\}/.exec(rest))) {
        const t = m[1];
        if (t[0] === '/') { const re = new RegExp(t.slice(1)); let found = null; for (const id of walk(repo, { include: [asCommit(repo, cur)] })) if (re.test(repo.readCommit(id).message)) { found = id; break; } if (!found) throw new GitError(`bad revision '${spec}'`); cur = found; }
        else if (t === '') cur = peel(repo, cur, '');
        else if (['commit', 'tree', 'blob', 'tag'].includes(t)) cur = peel(repo, cur, t);
        else throw new GitError(`bad revision '${spec}'`);
        curName = null; rest = rest.slice(m[0].length); continue;
      }
      if ((m = /^\^(\d*)/.exec(rest))) {
        const n = m[1] === '' ? 1 : +m[1]; const c = asCommit(repo, cur);
        if (n === 0) cur = c; else { const p = repo.readCommit(c).parents[n - 1]; if (!p) throw new GitError(`bad revision '${spec}'`); cur = p; }
        curName = null; rest = rest.slice(m[0].length); continue;
      }
      if ((m = /^~(\d*)/.exec(rest))) {
        const n = m[1] === '' ? 1 : +m[1]; cur = asCommit(repo, cur);
        for (let k = 0; k < n; k++) { const p = repo.readCommit(cur).parents[0]; if (!p) throw new GitError(`bad revision '${spec}'`); cur = p; }
        curName = null; rest = rest.slice(m[0].length); continue;
      }
      if (rest[0] === ':') { // rev:path
        const path = rest.slice(1).replace(/^\.\//, ''); const tree = peel(repo, cur, 'tree');
        if (path === '') return tree;
        let t = tree; const parts = path.split('/').filter(Boolean);
        for (let k = 0; k < parts.length; k++) { const e = repo.readTree(t).find((x) => x.name === parts[k]); if (!e) throw new GitError(`path '${path}' does not exist in '${base || 'HEAD'}'`); t = e.id; }
        return t;
      }
      throw new GitError(`bad revision '${spec}'`);
    }
    return cur;
  }
  const tryResolve = (repo, spec) => { try { return resolve(repo, spec); } catch (e) { if (e instanceof GitError) return null; throw e; } };
  function resolveCommit(repo, spec) { return asCommit(repo, resolve(repo, spec)); }

  /** shortest unique abbreviation (at least `min`, default 7) */
  function abbrev(repo, id, min) {
    min = min || 7; if (!repo.odb.has(id)) return id.slice(0, min);
    let n = min; while (n < 40 && repo.odb.prefix(id.slice(0, n)).length > 1) n++; return id.slice(0, n);
  }

  // ---------------------------------------------------------------- walking
  class PQ { // max-priority queue with FIFO tie-break
    constructor(cmp) { this.a = []; this.n = 0; this.cmp = cmp; }
    put(x) { let lo = 0, hi = this.a.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (this.cmp(x, this.a[mid].x) > 0) hi = mid; else lo = mid + 1; } this.a.splice(lo, 0, { x, n: this.n++ }); } // sorted: front = best, FIFO among equals
    get() { const e = this.a.shift(); return e ? e.x : undefined; }
    get size() { return this.a.length; }
  }
  const dateOf = (repo, id) => repo.readCommit(id).committer.ts;
  function ancestors(repo, ids, opts) {
    const seen = new Set(), stack = (Array.isArray(ids) ? ids : [ids]).slice(); const fp = opts && opts.firstParent;
    while (stack.length) { const id = stack.pop(); if (seen.has(id)) continue; seen.add(id); const ps = repo.readCommit(id).parents; if (fp) { if (ps[0]) stack.push(ps[0]); } else for (const p of ps) stack.push(p); }
    return seen;
  }
  function isAncestor(repo, a, b) { return ancestors(repo, b).has(a); }
  /** best common ancestors (git merge-base --all) */
  function mergeBases(repo, a, b) {
    const A = ancestors(repo, a), B2 = ancestors(repo, b), common = [];
    for (const id of A) if (B2.has(id)) common.push(id);
    if (common.length <= 1) return common;
    const covered = new Set(), stack = [];
    for (const c of common) for (const p of repo.readCommit(c).parents) stack.push(p);
    while (stack.length) { const id = stack.pop(); if (covered.has(id)) continue; covered.add(id); for (const p of repo.readCommit(id).parents) stack.push(p); }
    return common.filter((c) => !covered.has(c)).sort((x, y) => dateOf(repo, y) - dateOf(repo, x));
  }
  /** Walk history. opts: {include:[ids], exclude:[ids], order: 'date'|'topo'|'date-order', firstParent, noMerges, maxCount, reverse, paths:[pathspecs], filter(id, commit)}
   *  Returns ids in the order `git log` prints them. */
  function walk(repo, opts) {
    const include = (opts.include || []).map((x) => asCommit(repo, x)), exclude = (opts.exclude || []).map((x) => asCommit(repo, x));
    const dead = exclude.length ? ancestors(repo, exclude, { firstParent: false }) : new Set();
    const parentsOf = (id) => { const ps = repo.readCommit(id).parents; return opts.firstParent ? ps.slice(0, 1) : ps; };
    // 1. limited list in commit-date order (what the revision machinery yields)
    const cmp = (x, y) => dateOf(repo, x) - dateOf(repo, y);
    const q = new PQ(cmp), seen = new Set(); let list = [];
    for (const id of include) if (!seen.has(id) && !dead.has(id)) { seen.add(id); q.put(id); }
    let simplifyParents = null;
    const paths = opts.paths && opts.paths.length ? opts.paths : null;
    const touches = paths ? makeTouch(repo, paths) : null;
    while (q.size) {
      const id = q.get(); let ps = parentsOf(id).filter((p) => !dead.has(p));
      if (touches) { // history simplification: follow only the first parent a merge is TREESAME to
        const all = parentsOf(id), same = all.filter((p) => !touches(id, p));
        if (all.length > 1 && same.length) ps = [same[0]].filter((p) => !dead.has(p));
      }
      list.push(id);
      for (const p of ps) if (!seen.has(p)) { seen.add(p); q.put(p); }
    }
    void simplifyParents;
    if (touches) list = list.filter((id) => { const ps = parentsOf(id); if (!ps.length) return touches(id, null); if (ps.length > 1) { const same = ps.filter((p) => !touches(id, p)); return !same.length; } return touches(id, ps[0]); });
    if (opts.noMerges) list = list.filter((id) => repo.readCommit(id).parents.length < 2);
    if (opts.order === 'topo' || opts.order === 'date-order') list = topoSort(repo, list, opts.order === 'date-order', opts.firstParent);
    if (opts.filter) list = list.filter((id) => opts.filter(id, repo.readCommit(id)));
    if (opts.reverse) list.reverse();
    if (opts.maxCount !== undefined && opts.maxCount !== null) list = list.slice(0, opts.maxCount);
    return list;
  }
  /** does commit `id` change any of the paths relative to `parent`? (null parent = empty tree) */
  function makeTouch(repo, paths) {
    const cache = new Map();
    return (id, parent) => {
      const key = id + ':' + parent; if (cache.has(key)) return cache.get(key);
      const a = parent ? repo.flatten(repo.readCommit(parent).tree) : new Map(), b = repo.flatten(repo.readCommit(id).tree);
      let ch = false;
      for (const [p, e] of b) if (paths.some((s) => R.pathspecMatch(s, p)) && !R.same(e, a.get(p))) { ch = true; break; }
      if (!ch) for (const [p] of a) if (!b.has(p) && paths.some((s) => R.pathspecMatch(s, p))) { ch = true; break; }
      cache.set(key, ch); return ch;
    };
  }
  /** git's sort_in_topological_order: no commit is shown before all its children (within the list) */
  function topoSort(repo, list, byDate, firstParent) {
    if (!list.length) return list;
    const indeg = new Map(); for (const id of list) indeg.set(id, 1);
    const parentsIn = (id) => { const ps = repo.readCommit(id).parents; return (firstParent ? ps.slice(0, 1) : ps).filter((p) => indeg.has(p)); };
    for (const id of list) for (const p of parentsIn(id)) indeg.set(p, indeg.get(p) + 1);
    const out = [];
    let stack = [], pq = byDate ? new PQ((x, y) => dateOf(repo, x) - dateOf(repo, y)) : null;
    const put = (id) => { if (pq) pq.put(id); else stack.push(id); };
    for (const id of list) if (indeg.get(id) === 1) put(id);
    if (!pq) stack.reverse();
    for (;;) {
      const id = pq ? pq.get() : stack.pop(); if (id === undefined) break;
      for (const p of parentsIn(id)) { const v = indeg.get(p); if (!v) continue; indeg.set(p, v - 1); if (v - 1 === 1) put(p); }
      indeg.set(id, 0); out.push(id);
    }
    return out;
  }

  /** Parse revision arguments of log/diff/rev-list style commands into include/exclude/paths. */
  function parseRevArgs(repo, args, o) {
    o = o || {}; const res = { include: [], exclude: [], paths: [], options: [], revArgs: [] };
    const dd = args.indexOf('--'); const before = dd < 0 ? args : args.slice(0, dd); if (dd >= 0) res.paths = args.slice(dd + 1);
    let not = false;
    for (let a of before) {
      if (a === '--not') { not = !not; continue; }
      if (a === '--all') { for (const [, v] of repo.refs) if (repo.isCommit(peelSafe(repo, v))) (not ? res.exclude : res.include).push(peelSafe(repo, v)); const h = repo.headId(); if (h) (not ? res.exclude : res.include).push(h); continue; }
      if (a === '--branches') { for (const [, v] of repo.listRefs('refs/heads/')) (not ? res.exclude : res.include).push(v); continue; }
      if (a === '--tags') { for (const [, v] of repo.listRefs('refs/tags/')) (not ? res.exclude : res.include).push(peelSafe(repo, v)); continue; }
      if (a.startsWith('-') && a.length > 1) { res.options.push(a); continue; }
      const dest = (x) => (not ? res.exclude : res.include);
      const sym = a.indexOf('...'), two = a.indexOf('..');
      try {
        if (sym > 0 || (a.startsWith('...'))) {
          const l = a.slice(0, sym) || 'HEAD', r = a.slice(sym + 3) || 'HEAD'; const x = resolveCommit(repo, l), y = resolveCommit(repo, r);
          res.include.push(x, y); res.exclude.push(...mergeBases(repo, x, y)); res.revArgs.push(a); res.symmetric = [x, y]; continue;
        }
        if (two >= 0) {
          const l = a.slice(0, two) || 'HEAD', r = a.slice(two + 2) || 'HEAD'; res.exclude.push(resolveCommit(repo, l)); res.include.push(resolveCommit(repo, r)); res.revArgs.push(a); continue;
        }
        if (a[0] === '^') { res.exclude.push(resolveCommit(repo, a.slice(1))); res.revArgs.push(a); continue; }
        dest().push(resolveCommit(repo, a)); res.revArgs.push(a);
      } catch (e) {
        if (!(e instanceof GitError)) throw e;
        if (dd < 0 && pathExists(repo, a)) { res.paths.push(a); continue; }
        throw e;
      }
    }
    return res;
  }
  const peelSafe = (repo, id) => { try { return peel(repo, id, 'commit'); } catch (e) { return id; } };
  function pathExists(repo, p) {
    if (p === '.' || p === './') return true;
    p = p.replace(/^\.\//, '').replace(/\/$/, '');
    if (repo.work.has(p) || repo.workDirExists(p) || repo.index.has(p)) return true;
    for (const k of repo.index.map.keys()) if (k.startsWith(p + '/')) return true;
    const h = repo.headId(); if (h) { const f = repo.flatten(repo.readCommit(h).tree); if (f.has(p)) return true; for (const k of f.keys()) if (k.startsWith(p + '/')) return true; }
    return /[*?[]/.test(p);
  }

  return { GitError, resolve, tryResolve, resolveCommit, peel, asCommit, abbrev, ancestors, isAncestor, mergeBases, walk, topoSort, parseRevArgs, pathExists, lookupRef, previousBranches, dateOf };
});
