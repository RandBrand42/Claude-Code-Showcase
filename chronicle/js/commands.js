/* CHRONICLE - commands.js : the porcelain. `new Git(repo).run('commit -m "x"')` behaves like the real command: same arguments, same output
 * (colour optional), same effect on the repository. Core commands are here; ops.js adds merge, rebase, cherry-pick, revert, stash, bisect, blame, gc, fsck. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'), require('./objects.js'), require('./xdiff.js'), require('./repo.js'), require('./revs.js'), require('./diffgen.js'), require('./treeops.js'));
  else { root.Chron = root.Chron || {}; root.Chron.commands = factory(root.Chron.bytes, root.Chron.objects, root.Chron.xdiff, root.Chron.repo, root.Chron.revs, root.Chron.diffgen, root.Chron.treeops); }
})(typeof window !== 'undefined' ? window : globalThis, function (B, O, X, R, V, G, T) {
  'use strict';
  const { GitError } = V, { MODE } = O, same = R.same;

  // ---------------------------------------------------------------- small utilities
  /** shell-like tokenizer: quotes, escapes. Returns tokens (strings). */
  function tokenize(line) {
    const out = []; let cur = null, i = 0; const n = line.length;
    const push = () => { if (cur !== null) { out.push(cur); cur = null; } };
    while (i < n) {
      const c = line[i];
      if (c === ' ' || c === '\t' || c === '\n') { push(); i++; continue; }
      if (cur === null) cur = '';
      if (c === "'") { const j = line.indexOf("'", i + 1); if (j < 0) throw new GitError('unterminated quote'); cur += line.slice(i + 1, j); i = j + 1; continue; }
      if (c === '"') { i++; while (i < n && line[i] !== '"') { if (line[i] === '\\' && i + 1 < n && '"\\$`'.includes(line[i + 1])) { cur += line[i + 1]; i += 2; } else if (line[i] === '\\' && line[i + 1] === 'n') { cur += '\n'; i += 2; } else cur += line[i++]; } if (i >= n) throw new GitError('unterminated quote'); i++; continue; }
      if (c === '\\' && i + 1 < n) { cur += line[i + 1]; i += 2; continue; }
      cur += c; i++;
    }
    push(); return out;
  }
  /** option parser. spec: {bool:['-a','--all'], val:['-m','--message'], alias:{'--staged':'--cached'}} -> {o, pos, dd} ; values of repeated val options are arrays */
  function parseOpts(args, spec) {
    const bool = new Set(spec.bool || []), val = new Set(spec.val || []), alias = spec.alias || {}, o = {}, pos = [];
    let dd = null;
    const setv = (k, v) => { k = alias[k] || k; o[k] = o[k] === undefined ? [v] : o[k].concat([v]); };
    for (let i = 0; i < args.length; i++) {
      let a = args[i];
      if (dd) { dd.push(a); continue; }
      if (a === '--') { dd = []; continue; }
      if (a.length > 1 && a[0] === '-' && !/^-\d+$/.test(a)) {
        if (a.startsWith('--')) {
          const eq = a.indexOf('='), k = eq < 0 ? a : a.slice(0, eq), key = alias[k] || k;
          if (val.has(k) || val.has(key)) { if (eq >= 0) setv(k, a.slice(eq + 1)); else { if (i + 1 >= args.length) throw new GitError(`error: option \`${k.slice(2)}' requires a value`, 129); setv(k, args[++i]); } }
          else if (bool.has(k) || bool.has(key)) o[key] = true;
          else if (spec.prefix && spec.prefix.some((p) => a.startsWith(p))) o[a] = true;
          else if (spec.lenient) pos.push(a);
          else throw new GitError(`error: unknown option \`${a.slice(2)}'`, 129);
        } else {
          for (let j = 1; j < a.length; j++) {
            const k = '-' + a[j];
            if (val.has(k)) { const rest = a.slice(j + 1); if (rest) setv(k, rest); else { if (i + 1 >= args.length) throw new GitError(`error: switch \`${a[j]}' requires a value`, 129); setv(k, args[++i]); } break; }
            else if (bool.has(k)) o[alias[k] || k] = true;
            else if (spec.prefix && spec.prefix.some((p) => a.startsWith(p))) { o[a] = true; break; }
            else if (spec.lenient) { pos.push(a); break; }
            else throw new GitError(`error: unknown switch \`${a[j]}'`, 129);
          }
        }
        continue;
      }
      pos.push(a);
    }
    return { o, pos, dd: dd || [], hasDD: dd !== null };
  }
  const last = (v) => (v === undefined ? undefined : v[v.length - 1]);

  /** commit message cleanup (git's "whitespace" mode): trim line ends, collapse blank runs, strip leading/trailing blanks, end with one newline */
  function cleanMessage(m) {
    const lines = m.split('\n').map((l) => l.replace(/[ \t\r]+$/, '')); const out = [];
    for (const l of lines) { if (l === '' && (out.length === 0 || out[out.length - 1] === '')) continue; out.push(l); }
    while (out.length && out[out.length - 1] === '') out.pop();
    return out.length ? out.join('\n') + '\n' : '';
  }
  const subjectOf = (msg) => msg.split('\n')[0];
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDate(ts, tz, style, nowTs) {
    const off = (tz[0] === '-' ? -1 : 1) * (parseInt(tz.slice(1, 3), 10) * 60 + parseInt(tz.slice(3, 5), 10)), d = new Date((ts + off * 60) * 1000);
    const p2 = (n) => String(n).padStart(2, '0');
    const Y = d.getUTCFullYear(), M = d.getUTCMonth(), D = d.getUTCDate(), h = p2(d.getUTCHours()), mi = p2(d.getUTCMinutes()), s = p2(d.getUTCSeconds());
    switch (style) {
      case 'iso': case 'iso8601': return `${Y}-${p2(M + 1)}-${p2(D)} ${h}:${mi}:${s} ${tz}`;
      case 'iso-strict': return `${Y}-${p2(M + 1)}-${p2(D)}T${h}:${mi}:${s}${tz.slice(0, 3)}:${tz.slice(3)}`;
      case 'short': return `${Y}-${p2(M + 1)}-${p2(D)}`;
      case 'raw': return `${ts} ${tz}`;
      case 'unix': return String(ts);
      case 'rfc': case 'rfc2822': return `${DAYS[d.getUTCDay()]}, ${D} ${MONTHS[M]} ${Y} ${h}:${mi}:${s} ${tz}`;
      case 'relative': {
        let diff = (nowTs === undefined ? Date.now() / 1000 : nowTs) - ts; if (diff < 0) return 'in the future';
        const f = (n, u) => `${n} ${u}${n === 1 ? '' : 's'} ago`;
        if (diff < 90) return f(Math.round(diff), 'second'); diff = Math.round(diff / 60); if (diff < 90) return f(diff, 'minute');
        diff = Math.round(diff / 60); if (diff < 36) return f(diff, 'hour'); diff = Math.round(diff / 24); if (diff < 14) return f(diff, 'day');
        if (diff < 70) return f(Math.round(diff / 7), 'week'); if (diff < 365) return f(Math.round(diff / 30), 'month');
        const yrs = Math.floor(diff / 365.25); const months = Math.round((diff - yrs * 365.25) / 30.44); return diff < 1825 ? (months ? `${yrs} year${yrs === 1 ? '' : 's'}, ${months} month${months === 1 ? '' : 's'} ago` : f(yrs, 'year')) : f(yrs, 'year');
      }
      default: return `${DAYS[d.getUTCDay()]} ${MONTHS[M]} ${D} ${h}:${mi}:${s} ${Y} ${tz}`;
    }
  }

  // ---------------------------------------------------------------- the command runner
  class Git {
    constructor(repo, opts) { this.repo = repo; this.opts = opts || {}; this.color = !!this.opts.color; this.tty = this.opts.tty !== false; this.reset(); this.commands = Git.prototype; }
    reset() { this.outBuf = []; this.errBuf = []; this.exit = 0; this.op = null; this.detail = null; }
    P(s) { this.outBuf.push(s); }
    W(s) { this.errBuf.push(s); }
    c(name, s) { return G.paint(this.color, name, s); }
    get cfgRenames() { return this.repo.getConfig('status.renames') !== 'false'; }

    /** run one git command given as a line or an argv array (without the leading "git") */
    run(input) {
      this.reset(); const rp = this.repo, wasFrozen = rp.freezeTime; rp.freezeTime = true; rp._frozen = null;
      try { return this.runInner(input); } finally { rp.freezeTime = wasFrozen; rp._frozen = null; }
    }
    runInner(input) {
      const argv = Array.isArray(input) ? input.slice() : tokenize(input.replace(/^\s*git\s+/, ''));
      try {
        // global options: -C is ignored; -c k=v sets config for this command
        const saved = [];
        while (argv[0] === '-c' && argv.length > 1) { const [k, ...v] = argv[1].split('='); saved.push([k.toLowerCase(), this.repo.config.get(k.toLowerCase())]); this.repo.setConfig(k, v.join('=')); argv.splice(0, 2); }
        const name = argv.shift();
        try {
          if (!name || name === 'help' || name === '--help') this.cmd_help(argv);
          else {
            const alias = this.repo.getConfig('alias.' + name); if (alias) return this.run([...tokenize(alias), ...argv]);
            const fn = this['cmd_' + name.replace(/-/g, '_')];
            if (!fn) throw new GitError(`git: '${name}' is not a git command. See 'git --help'.`, 1);
            this.name = name; fn.call(this, argv);
          }
        } finally { for (const [k, v] of saved.reverse()) { if (v === undefined) this.repo.config.delete(k); else this.repo.config.set(k, v); } }
      } catch (e) {
        if (e instanceof GitError) { this.W(/^(error|warning|hint):/.test(e.message) || e.message.startsWith('usage:') ? e.message + '\n' : 'fatal: ' + e.message + '\n'); this.exit = e.code; }
        else throw e;
      }
      return { out: this.outBuf.join(''), err: this.errBuf.join(''), code: this.exit, op: this.op, detail: this.detail };
    }
    cmd_help() { this.P(HELP); }

    // ------------------------------------------------------------ helpers
    requireHead() { const h = this.repo.headId(); if (!h) throw new GitError("your current branch '" + (this.repo.currentBranch() || 'HEAD') + "' does not have any commits yet"); return h; }
    headFlat() { const h = this.repo.headId(); return h ? this.repo.flatten(this.repo.readCommit(h).tree) : new Map(); }
    workEntries(paths) { const m = new Map(); for (const [p, f] of this.repo.work) if (!paths || paths.has(p)) m.set(p, { mode: f.mode, id: this.repo.workIdOf(f), data: f.data }); return m; }
    indexFlat() { return this.repo.index.flat(); }
    writeIndexTree() { return this.repo.treeFromFlat(this.repo.index.flat()); }
    shortId(id) { return V.abbrev(this.repo, id, 7); }
    hasUnmerged() { return this.repo.index.unmerged.size > 0; }
    makeCommit(o) {
      const r = this.repo, author = o.author || r.ident('author'), committer = o.committer || r.ident('committer');
      return r.commitTree({ tree: o.tree, parents: o.parents || [], author, committer, message: o.message, extra: o.extra || [] });
    }
    opInProgress() {
      const s = this.repo.state; return s.rebase ? 'rebase' : s.merge ? 'merge' : s.cherryPick ? 'cherry-pick' : s.revert ? 'revert' : null;
    }
    decorations() {
      const r = this.repo, m = new Map(), add = (id, label, pri) => { if (!m.has(id)) m.set(id, []); m.get(id).push({ label, pri }); };
      const refs = r.listRefs(); const headRef = r.head.ref;
      for (let i = refs.length - 1; i >= 0; i--) {
        const [name, id] = refs[i]; let target = id;
        if (name.startsWith('refs/tags/')) { try { target = V.peel(r, id, 'commit'); } catch (e) { target = id; } add(target, 'tag: ' + name.slice(10), 1); }
        else if (name.startsWith('refs/heads/')) { if (name === headRef) add(id, 'HEAD -> ' + name.slice(11), 0); else add(id, name.slice(11), 3); }
        else if (name.startsWith('refs/remotes/')) add(id, name.slice(13), 2);
        else if (name === 'refs/stash') add(id, 'refs/stash', 4);
      }
      if (!headRef && r.headId()) add(r.headId(), 'HEAD', 0);
      for (const [id, l] of m) m.set(id, l.sort((a, b) => a.pri - b.pri).map((x) => x.label));
      return m;
    }
    decoText(list) { return list && list.length ? ' (' + list.map((l, i) => (l.startsWith('HEAD') ? this.c('boldcyan', l.replace('HEAD -> ', 'HEAD -> ').split(' -> ')[0]) + (l.includes(' -> ') ? this.c('yellow', ' -> ') + this.c('boldgreen', l.split(' -> ')[1]) : '') : l.startsWith('tag: ') ? this.c('boldyellow', l) : l.includes('/') && false ? this.c('boldred', l) : this.c('boldgreen', l))).join(this.c('yellow', ', ')) + this.c('yellow', ')') : ''; }
    wrapDeco(list) { if (!list || !list.length) return ''; if (!this.color) return ' (' + list.join(', ') + ')'; const Y = (s) => this.c('yellow', s); return Y(' (') + list.map((l) => { if (l.startsWith('HEAD')) { const p = l.split(' -> '); return this.c('boldcyan', p[0]) + (p[1] ? Y(' -> ') + this.c('boldgreen', p[1]) : ''); } if (l.startsWith('tag: ')) return this.c('boldyellow', l); return this.c('boldgreen', l); }).join(Y(', ')) + Y(')'); }

    // ------------------------------------------------------------ init / config
    cmd_init(args) {
      const { o, pos } = parseOpts(args, { bool: ['-q', '--quiet', '--bare'], val: ['-b', '--initial-branch'] });
      const r = this.repo; const br = last(o['-b']) || last(o['--initial-branch']);
      if (r.refs.size || r.index.size || r.odb.loose.size) { this.P('Reinitialized existing Git repository in /project/.git/\n'); return; }
      if (br) r.head = { ref: 'refs/heads/' + br };
      if (!o['-q'] && !o['--quiet']) this.P(`Initialized empty Git repository in /project/.git/\n`);
    }
    cmd_config(args) {
      const { o, pos } = parseOpts(args, { bool: ['--list', '-l', '--global', '--local', '--unset', '--get'], val: [] });
      const r = this.repo;
      if (o['--list'] || o['-l']) { for (const [k, v] of [...r.config].sort()) this.P(`${k}=${v}\n`); return; }
      if (o['--unset']) { r.config.delete(pos[0].toLowerCase()); return; }
      if (pos.length === 1) { const v = r.getConfig(pos[0]); if (v === undefined) { this.exit = 1; return; } this.P(v + '\n'); return; }
      if (pos.length >= 2) { r.setConfig(pos[0], pos.slice(1).join(' ')); return; }
      throw new GitError('usage: git config [<options>] <name> [<value>]', 129);
    }

    // ------------------------------------------------------------ add / rm / mv
    cmd_add(args) {
      const { o, pos, dd } = parseOpts(args, { bool: ['-A', '--all', '-u', '--update', '-n', '--dry-run', '-v', '--verbose', '-f', '--force', '-N', '--intent-to-add', '--no-all'], alias: { '--all': '-A', '--update': '-u', '--dry-run': '-n', '--verbose': '-v', '--force': '-f' } });
      const r = this.repo, specs = pos.concat(dd);
      if (!specs.length && !o['-A'] && !o['-u']) { this.W('Nothing specified, nothing added.\nhint: Maybe you wanted to say \'git add .\'?\n'); return; }
      const ign = r.makeIgnorer(), tracked = new Set([...r.index.map.keys(), ...r.index.unmerged.keys()]);
      const candidates = new Set(tracked); if (!o['-u']) for (const p of r.work.keys()) if (!p.startsWith('.git/') && (tracked.has(p) || o['-f'] || !ign(p))) candidates.add(p);
      const toStage = new Set(), ignoredHit = [];
      const specList = specs.length ? specs : ['.'];
      for (const s of specList) {
        let n = 0; const clean = s.replace(/^\.\//, '');
        for (const p of candidates) if (R.pathspecMatch(clean, p)) { toStage.add(p); n++; }
        if (!n) {
          // maybe the pathspec names ignored files
          let hit = false; for (const p of r.work.keys()) if (R.pathspecMatch(clean, p) && ign(p)) { hit = true; ignoredHit.push(p); }
          if (!hit && specs.length && clean !== '.' && clean !== '') throw new GitError(`pathspec '${s}' did not match any files`);
        }
      }
      if (ignoredHit.length) { this.W('The following paths are ignored by one of your .gitignore files:\n' + [...new Set(ignoredHit)].join('\n') + '\nhint: Use -f if you really want to add them.\n'); this.exit = 1; }
      for (const p of [...toStage].sort(B.cmpStr)) {
        const f = r.work.get(p), cur = r.index.get(p);
        if (f) { const id = r.writeBlob(f.data); if (o['-n']) { this.P(`add '${p}'\n`); continue; } if (!cur || cur.id !== id || cur.mode !== f.mode || r.index.isUnmerged(p)) { r.index.set(p, f.mode, id); if (o['-v']) this.P(`add '${p}'\n`); } }
        else if (tracked.has(p)) { if (o['-n']) { this.P(`remove '${p}'\n`); continue; } r.index.remove(p); if (o['-v']) this.P(`remove '${p}'\n`); }
      }
      this.op = 'add'; r.emit({ type: 'index' });
    }
    cmd_rm(args) {
      const { o, pos, dd } = parseOpts(args, { bool: ['-f', '--force', '-r', '-n', '--dry-run', '--cached', '-q', '--quiet'], alias: { '--force': '-f', '--dry-run': '-n', '--quiet': '-q' } });
      const r = this.repo, specs = pos.concat(dd); if (!specs.length) throw new GitError('usage: git rm [-f] [--cached] [-r] <file>...', 129);
      const head = this.headFlat(); const targets = [];
      for (const s of specs) {
        const clean = s.replace(/^\.\//, ''); const ms = [...r.index.map.keys()].filter((p) => R.pathspecMatch(clean, p) && (p === clean || /[*?[]/.test(clean) || o['-r'] || false));
        const isDir = [...r.index.map.keys()].some((p) => p.startsWith(clean + '/'));
        if (!ms.length && isDir && !o['-r']) throw new GitError(`not removing '${clean}' recursively without -r`);
        const all = [...r.index.map.keys()].filter((p) => R.pathspecMatch(clean, p) && (p === clean || o['-r'] || /[*?[]/.test(clean)));
        if (!all.length) throw new GitError(`pathspec '${s}' did not match any files`);
        targets.push(...all);
      }
      const problems = { staged: [], local: [] };
      if (!o['-f']) for (const p of targets) {
        const cur = r.index.get(p), f = r.work.get(p), h = head.get(p);
        const wtDiff = f && (f.mode !== cur.mode || r.workIdOf(f) !== cur.id), stDiff = !same(cur, h);
        if (o['--cached']) { if (stDiff && wtDiff !== false && !(f && same({ mode: f.mode, id: r.workIdOf(f) }, cur) ) && !same(cur, h) && (!f || r.workIdOf(f) !== cur.id)) problems.staged.push(p); }
        else if (stDiff && wtDiff) problems.staged.push(p);
        else if (stDiff) problems.staged.push(p);
        else if (wtDiff) problems.local.push(p);
      }
      if (problems.staged.length || problems.local.length) {
        let m = '';
        if (problems.staged.length) m += `error: the following ${problems.staged.length === 1 ? 'file has' : 'files have'} changes staged in the index:\n` + problems.staged.map((p) => '    ' + p).join('\n') + '\n(use --cached to keep the file, or -f to force removal)\n';
        if (problems.local.length) m += `error: the following ${problems.local.length === 1 ? 'file has' : 'files have'} local modifications:\n` + problems.local.map((p) => '    ' + p).join('\n') + '\n(use --cached to keep the file, or -f to force removal)\n';
        this.W(m); this.exit = 1; return;
      }
      for (const p of targets.sort(B.cmpStr)) { if (o['-n']) { this.P(`rm '${p}'\n`); continue; } r.index.remove(p); if (!o['--cached']) r.removeFile(p); if (!o['-q']) this.P(`rm '${p}'\n`); }
      this.op = 'rm';
    }
    cmd_mv(args) {
      const { o, pos } = parseOpts(args, { bool: ['-f', '--force', '-n', '-k', '-v'], alias: { '--force': '-f' } });
      const r = this.repo; if (pos.length < 2) throw new GitError('usage: git mv [-f] <source>... <destination>', 129);
      const dest = pos[pos.length - 1].replace(/\/$/, ''), srcs = pos.slice(0, -1).map((s) => s.replace(/\/$/, '')), destIsDir = r.workDirExists(dest) || [...r.index.map.keys()].some((p) => p.startsWith(dest + '/'));
      if (srcs.length > 1 && !destIsDir) throw new GitError(`destination '${dest}' is not a directory`);
      for (const s of srcs) {
        const moves = r.index.has(s) && !r.workDirExists(s) ? [[s, destIsDir ? dest + '/' + s.split('/').pop() : dest]] : [...r.index.map.keys()].filter((p) => p.startsWith(s + '/')).map((p) => [p, (destIsDir ? dest + '/' + s.split('/').pop() : dest) + p.slice(s.length)]);
        if (!moves.length) throw new GitError(`bad source, source=${s}, destination=${dest}`);
        for (const [a, b] of moves) {
          if (!r.work.has(a)) throw new GitError(`bad source, source=${a}, destination=${b}`);
          if ((r.work.has(b) || r.index.has(b)) && !o['-f']) throw new GitError(`destination exists, source=${a}, destination=${b}`);
        }
        for (const [a, b] of moves) { const e = r.index.get(a), f = r.work.get(a); r.index.remove(a); r.removeFile(a); r.forceWrite(b, f.data, f.mode); r.index.set(b, e.mode, e.id); }
      }
      this.op = 'mv';
    }

    // ------------------------------------------------------------ status
    statusData() {
      const r = this.repo, head = this.headFlat(), idx = r.index, entries = [];
      const idxFlat = idx.map; const all = new Set([...head.keys(), ...idx.paths()]);
      const stagedAdds = [], stagedDels = [];
      for (const p of [...all].sort(B.cmpStr)) {
        if (idx.isUnmerged(p)) {
          const u = idx.unmerged.get(p); const code = (u[1] ? 'U' : 'A') ; const s2 = !!u[2], s3 = !!u[3], s1 = !!u[1];
          let xy; if (s1 && s2 && s3) xy = 'UU'; else if (!s1 && s2 && s3) xy = 'AA'; else if (s1 && !s2 && s3) xy = 'DU'; else if (s1 && s2 && !s3) xy = 'UD'; else if (!s1 && s2 && !s3) xy = 'AU'; else if (!s1 && !s2 && s3) xy = 'UA'; else xy = 'DD';
          void code; entries.push({ path: p, x: xy[0], y: xy[1], unmerged: true }); continue;
        }
        const h = head.get(p), i = idxFlat.get(p), f = r.work.get(p);
        let x = ' ', y = ' ';
        if (h && !i) x = 'D'; else if (!h && i) x = 'A'; else if (h && i && !same(h, i)) x = ((h.mode === MODE.LINK) !== (i.mode === MODE.LINK)) ? 'T' : 'M';
        if (i) {
          if (!f) y = 'D'; else if (f.mode !== i.mode || r.workIdOf(f) !== i.id) y = ((f.mode === MODE.LINK) !== (i.mode === MODE.LINK)) ? 'T' : 'M';
        }
        if (x !== ' ' || y !== ' ') { const e = { path: p, x, y }; entries.push(e); if (x === 'A') stagedAdds.push(e); if (x === 'D') stagedDels.push(e); }
      }
      if (this.cfgRenames) { // exact renames between staged deletions and additions
        for (const a of stagedAdds) {
          if (a.y !== ' ') continue; const ai = idxFlat.get(a.path); if (ai.id === O.hashObject('blob', new Uint8Array(0))) continue;
          const d = stagedDels.find((x) => !x.used && head.get(x.path).id === ai.id && head.get(x.path).mode === ai.mode); if (!d) continue;
          d.used = true; a.x = 'R'; a.from = d.path; d.drop = true;
        }
        for (let k = entries.length - 1; k >= 0; k--) if (entries[k].drop) entries.splice(k, 1);
      }
      // untracked, directories collapsed
      const ign = r.makeIgnorer(), trackedDirs = new Set();
      for (const p of idx.paths()) { const parts = p.split('/'); for (let k = 1; k < parts.length; k++) trackedDirs.add(parts.slice(0, k).join('/')); }
      const untracked = new Set(), ignored = new Set();
      for (const p of r.work.keys()) {
        if (idx.has(p) || p.startsWith('.git/')) continue;
        if (ign(p)) { ignored.add(p); continue; }
        const parts = p.split('/'); let rep = p;
        for (let k = 1; k < parts.length; k++) { const d = parts.slice(0, k).join('/'); if (!trackedDirs.has(d)) { rep = d + '/'; break; } }
        untracked.add(rep);
      }
      return { entries, untracked: [...untracked].sort(B.cmpStr), ignored: [...ignored].sort(B.cmpStr), head };
    }
    cmd_status(args) {
      const { o } = parseOpts(args, { bool: ['-s', '--short', '--porcelain', '-b', '--branch', '-u', '--ignored', '--long', '--no-renames', '-uno', '-unormal', '-uall', '--untracked-files'], val: [], lenient: true, prefix: ['-u', '--untracked'] });
      const r = this.repo; if (o['--no-renames']) { const old = r.config.get('status.renames'); r.setConfig('status.renames', 'false'); try { this.cmd_status(args.filter((a) => a !== '--no-renames')); } finally { if (old === undefined) r.config.delete('status.renames'); else r.setConfig('status.renames', old); } return; }
      const st = this.statusData(); const noUntracked = args.includes('-uno') || args.includes('--untracked-files=no');
      const porcelain = o['--porcelain'] || o['-s'] || o['--short'];
      const lines = (colorize) => st.entries.map((e) => { const p = e.from ? `${e.from} -> ${e.path}` : e.path; let xy = e.x + e.y; if (colorize) xy = (e.x !== ' ' && !e.unmerged ? this.c('green', e.x) : e.x) + (e.y !== ' ' || e.unmerged ? this.c('red', e.y) : ' '); return `${xy} ${p}\n`; });
      if (porcelain) {
        if (o['-b'] || o['--branch']) this.P(r.currentBranch() ? (r.headId() ? `## ${r.currentBranch()}` : `## No commits yet on ${r.currentBranch()}`) + '\n' : '## HEAD (no branch)\n');
        for (const l of lines(!o['--porcelain'] && this.color)) this.P(l);
        if (!noUntracked) for (const u of st.untracked) this.P(`${this.color && !o['--porcelain'] ? this.c('red', '??') : '??'} ${u}\n`);
        return;
      }
      let out = '';
      const branch = r.currentBranch();
      if (branch) out += `On branch ${branch}\n`; else { const d = r.headId(); const det = r.reflog('HEAD').slice().reverse().find((x) => /^checkout: moving from .* to /.test(x.msg)); out += `HEAD detached at ${d ? this.shortId(d) : ''}\n`; void det; }
      const op = this.opInProgress();
      if (r.state.rebase) out += `You are currently rebasing branch '${r.state.rebase.branch || 'HEAD'}' on '${this.shortId(r.state.rebase.onto)}'.\n  (fix conflicts and then run "git rebase --continue")\n  (use "git rebase --skip" to skip this patch)\n  (use "git rebase --abort" to check out the original branch)\n\n`;
      else if (r.state.merge && this.hasUnmerged()) out += 'You have unmerged paths.\n  (fix conflicts and run "git commit")\n  (use "git merge --abort" to abort the merge)\n\n';
      else if (r.state.merge) out += 'All conflicts fixed but you are still merging.\n  (use "git commit" to conclude merge)\n\n';
      else if (r.state.cherryPick) out += `You are currently cherry-picking commit ${this.shortId(r.state.cherryPick.commit)}.\n  (${this.hasUnmerged() ? 'fix conflicts and run "git cherry-pick --continue"' : 'all conflicts fixed: run "git cherry-pick --continue"'})\n  (use "git cherry-pick --skip" to skip this patch)\n  (use "git cherry-pick --abort" to cancel the cherry-pick operation)\n\n`;
      else if (r.state.revert) out += `You are currently reverting commit ${this.shortId(r.state.revert.commit)}.\n  (${this.hasUnmerged() ? 'fix conflicts and run "git revert --continue"' : 'all conflicts fixed: run "git revert --continue"'})\n  (use "git revert --abort" to cancel the revert operation)\n\n`;
      void op;
      if (!r.headId()) out += '\nNo commits yet\n\n';
      const NAMES = { M: 'modified:   ', A: 'new file:   ', D: 'deleted:    ', T: 'typechange: ', R: 'renamed:    ' };
      const staged = st.entries.filter((e) => !e.unmerged && e.x !== ' '), unstaged = st.entries.filter((e) => !e.unmerged && e.y !== ' '), unmerged = st.entries.filter((e) => e.unmerged);
      const UN = { UU: 'both modified:   ', AA: 'both added:      ', DU: 'deleted by us:   ', UD: 'deleted by them: ', AU: 'added by us:     ', UA: 'added by them:   ', DD: 'both deleted:    ' };
      if (staged.length) { out += `Changes to be committed:\n  (use "git ${r.headId() ? 'restore --staged' : 'rm --cached'} <file>..." to unstage)\n` + staged.map((e) => '\t' + this.c('green', `${NAMES[e.x]}${e.from ? e.from + ' -> ' : ''}${e.path}`) + '\n').join('') + '\n'; }
      if (unmerged.length) { out += 'Unmerged paths:\n  (use "git add <file>..." to mark resolution)\n' + unmerged.map((e) => '\t' + this.c('red', `${UN[e.x + e.y]}${e.path}`) + '\n').join('') + '\n'; }
      if (unstaged.length) { out += 'Changes not staged for commit:\n  (use "git add' + (unstaged.some((e) => e.y === 'D') ? '/rm' : '') + ' <file>..." to update what will be committed)\n  (use "git restore <file>..." to discard changes in working directory)\n' + unstaged.map((e) => '\t' + this.c('red', `${NAMES[e.y]}${e.path}`) + '\n').join('') + '\n'; }
      if (st.untracked.length && !noUntracked) out += 'Untracked files:\n  (use "git add <file>..." to include in what will be committed)\n' + st.untracked.map((u) => '\t' + this.c('red', u) + '\n').join('') + '\n';
      if (!staged.length && !unstaged.length && !unmerged.length) {
        if (st.untracked.length && !noUntracked) out += 'nothing added to commit but untracked files present (use "git add" to track)\n';
        else out += r.headId() ? 'nothing to commit, working tree clean\n' : 'nothing to commit (create/copy files and use "git add" to track)\n';
      } else if (!staged.length && !unmerged.length) out += unstaged.length ? 'no changes added to commit (use "git add" and/or "git commit -a")\n' : '';
      this.P(out);
    }

    // ------------------------------------------------------------ commit
    cmd_commit(args) {
      const { o } = parseOpts(args, { bool: ['-a', '--all', '--amend', '--no-edit', '--allow-empty', '-q', '--quiet', '-s', '--signoff', '--no-verify', '-n', '--reset-author', '--allow-empty-message', '-e', '--edit'], val: ['-m', '--message', '-F', '--file', '--author', '--date', '-C', '-c'], alias: { '--all': '-a', '--message': '-m', '--quiet': '-q', '--file': '-F' } });
      const r = this.repo, st = r.state;
      if (st.rebase && !args.length) { /* allow committing during a rebase stop */ }
      if (o['-a']) { for (const p of [...r.index.map.keys()]) { const f = r.work.get(p); if (f) { const id = r.writeBlob(f.data); r.index.set(p, f.mode, id); } else r.index.remove(p); } }
      if (this.hasUnmerged()) { const ps = [...r.index.unmerged.keys()].sort(B.cmpStr); throw new GitError(ps.map((p) => `error: Committing is not possible because you have unmerged files.\nhint: Fix them up in the work tree, and then use 'git add/rm <file>'\nhint: as appropriate to mark resolution and make a commit.`)[0] + '\nfatal: exiting because of an unresolved conflict.', 128); }
      const head = r.headId(), treeId = this.writeIndexTree();
      let parents = head ? [head] : [], author = null, msg = null, extra = [];
      let amendOf = null;
      if (o['--amend']) {
        if (!head) throw new GitError('You have nothing to amend.', 128);
        if (st.merge) throw new GitError('You are in the middle of a merge -- cannot amend.', 128);
        if (st.cherryPick) throw new GitError('You are in the middle of a cherry-pick -- cannot amend.', 128);
        amendOf = r.readCommit(head); parents = amendOf.parents.slice(); author = amendOf.author; msg = amendOf.message; extra = amendOf.extra.filter(([k]) => k !== 'gpgsig');
        if (o['--reset-author']) author = null;
      }
      let mergeMsg = null;
      if (st.merge) { parents = [head, ...st.merge.heads]; mergeMsg = st.merge.msg; }
      if (st.cherryPick) { const cp = r.readCommit(st.cherryPick.commit); author = cp.author; mergeMsg = st.cherryPick.msg || cp.message; }
      if (st.revert) { mergeMsg = st.revert.msg; }
      const mflag = o['-m'] ? o['-m'].join('\n\n') : o['-F'] ? last(o['-F']) : null;
      if (mflag !== null) msg = mflag; else if (!o['--amend'] || (!o['--no-edit'] && !msg)) { if (mergeMsg) msg = mergeMsg; else if (!o['--amend']) throw new GitError('error: no commit message given (this terminal has no editor: use -m "message")', 1); }
      if (!msg || !cleanMessage(msg)) { if (!o['--allow-empty-message']) throw new GitError('Aborting commit due to empty commit message.', 1); }
      msg = cleanMessage(msg || ''); if (o['-s']) msg += `\nSigned-off-by: ${r.config.get('user.name')} <${r.config.get('user.email')}>\n`;
      const headTree = head ? r.readCommit(head).tree : O.EMPTY_TREE;
      const isMerge = parents.length > (o['--amend'] ? (amendOf.parents.length) : (head ? 1 : 0)) && !!st.merge;
      if (!o['--allow-empty'] && !o['--amend'] && !isMerge && treeId === headTree) {
        if (st.cherryPick || st.revert) { const kind = st.cherryPick ? 'cherry-pick' : 'revert'; this.W(`On branch ${r.currentBranch() || 'HEAD'}
You are currently ${kind === 'revert' ? 'reverting' : 'cherry-picking'} commit ${this.shortId((st.cherryPick || st.revert).commit)}.

nothing to commit, working tree clean
The previous ${kind} is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git ${kind} --skip'
`); this.exit = 1; return; }
        const savedOut = this.outBuf; this.outBuf = []; this.cmd_status([]); const s = this.outBuf.join(''); this.outBuf = savedOut; this.P(s); this.exit = 1; return;
      }
      if (o['--amend'] && !o['--allow-empty'] && !isMerge) { const pt = parents.length ? r.readCommit(parents[0]).tree : O.EMPTY_TREE; if (treeId === pt) { this.W('You asked to amend the most recent commit, but doing so would make\nit empty. You can repeat your command with --allow-empty, or you can\nremove the commit entirely with "git reset HEAD^".\n'); this.exit = 1; return; } }
      const aOverride = {}; if (last(o['--author'])) { const m = /^(.*?)\s*<([^>]*)>$/.exec(last(o['--author'])); if (!m) throw new GitError("--author '" + last(o['--author']) + "' is not 'Name <email>' and matches no existing author", 128); aOverride.name = m[1]; aOverride.email = m[2]; }
      if (!author) author = r.ident('author', aOverride); else if (aOverride.name) author = Object.assign({}, author, aOverride);
      if (last(o['--date'])) { const m = /^(?:@)?(\d+)(?: ([+-]\d{4}))?$/.exec(last(o['--date'])); if (m) author = Object.assign({}, author, { ts: +m[1], tz: m[2] || '+0000' }); }
      const id = this.makeCommit({ tree: treeId, parents, message: msg, author, extra });
      const kind = o['--amend'] ? 'commit (amend)' : isMerge ? 'commit (merge)' : !head ? 'commit (initial)' : st.cherryPick ? 'cherry-pick' : st.revert ? 'revert' : 'commit';
      const prevHead = head;
      if (st.rebase && st.rebase.current) { /* committing a resolved rebase step is handled by rebase --continue */ }
      r.moveHead(id, `${kind}: ${subjectOf(msg)}`);
      const wasMerge = !!st.merge, wasCP = st.cherryPick;
      delete st.merge; delete st.cherryPick; delete st.revert; if (!st.rebase) { /* keep ORIG_HEAD */ }
      this.op = o['--amend'] ? 'amend' : wasMerge ? 'merge-commit' : 'commit'; this.detail = { id, parents };
      r.emit({ type: 'commit', id });
      if (!(o['-q'])) {
        const br = r.currentBranch();
        this.P(`[${br || 'detached HEAD'}${!prevHead && !o['--amend'] ? ' (root-commit)' : ''} ${this.shortId(id)}] ${subjectOf(msg)}\n`);
        const a = parents.length && parents[0] ? r.flatten(r.readCommit(parents[0]).tree) : new Map(), b = r.flatten(treeId);
        const ch = G.computeChanges(a, b, { renames: this.cfgRenames });
        if (o['--amend'] || true) { /* date line only when author differs */ }
        this.P(G.shortStat(r, ch) + G.summaryLines(ch));
        void wasCP;
      }
    }

    // ------------------------------------------------------------ log / show
    formatCommit(id, fmt, o) {
      const r = this.repo, c = r.readCommit(id), deco = (o && o.deco) || null; const ds = (o && o.dateStyle) || 'default';
      const nowTs = (o && o.nowTs);
      const ident = (p, style) => fmtDate(p.ts, p.tz, style || ds, nowTs);
      const body = c.message.replace(/^[^\n]*\n?/, '').replace(/^\n/, '');
      const F = (s) => s;
      const map = {
        H: () => id, h: () => this.shortId(id), T: () => c.tree, t: () => this.shortId(c.tree), P: () => c.parents.join(' '), p: () => c.parents.map((x) => this.shortId(x)).join(' '),
        an: () => c.author.name, ae: () => c.author.email, aN: () => c.author.name, aE: () => c.author.email, ad: () => ident(c.author), aD: () => fmtDate(c.author.ts, c.author.tz, 'rfc'), ai: () => fmtDate(c.author.ts, c.author.tz, 'iso'), aI: () => fmtDate(c.author.ts, c.author.tz, 'iso-strict'), as: () => fmtDate(c.author.ts, c.author.tz, 'short'), ar: () => fmtDate(c.author.ts, c.author.tz, 'relative', nowTs), at: () => String(c.author.ts),
        cn: () => c.committer.name, ce: () => c.committer.email, cd: () => ident(c.committer), cD: () => fmtDate(c.committer.ts, c.committer.tz, 'rfc'), ci: () => fmtDate(c.committer.ts, c.committer.tz, 'iso'), cI: () => fmtDate(c.committer.ts, c.committer.tz, 'iso-strict'), cs: () => fmtDate(c.committer.ts, c.committer.tz, 'short'), cr: () => fmtDate(c.committer.ts, c.committer.tz, 'relative', nowTs), ct: () => String(c.committer.ts),
        s: () => subjectOf(c.message), b: () => body, B: () => c.message, e: () => '', n: () => '\n', '%': () => '%',
        d: () => (deco && deco.get(id) ? ' (' + deco.get(id).join(', ') + ')' : ''), D: () => (deco && deco.get(id) ? deco.get(id).join(', ') : ''),
      };
      void F;
      return fmt.replace(/%(C\([^)]*\)|C[a-z]+|a[nNeEdDiIsrt]|c[nNeEdDiIsrt]|[HhTtPpsbBenxdD%]|x[0-9a-f]{2})/g, (m, k) => {
        if (k[0] === 'C') { if (!this.color) return ''; const nm = k.replace(/^C\(?|\)$/g, ''); const t = { red: '31', green: '32', yellow: '33', blue: '34', magenta: '35', cyan: '36', reset: '0', bold: '1', 'bold red': '1;31', 'bold green': '1;32', 'bold yellow': '1;33', 'bold blue': '1;34' }[nm]; return t ? `\x1b[${t === '0' ? '' : t}m` : ''; }
        if (k[0] === 'x') return String.fromCharCode(parseInt(k.slice(1), 16));
        return map[k] ? map[k]() : m;
      });
    }
    commitHeaderLines(id, o) {
      const r = this.repo, c = r.readCommit(id), deco = o.deco, style = o.pretty || 'medium';
      const dateS = (p) => fmtDate(p.ts, p.tz, o.dateStyle || 'default', o.nowTs);
      const lines = []; const idHex = this.c('yellow', 'commit ' + id) + (deco ? this.wrapDeco(deco.get(id)) : '');
      lines.push(idHex);
      if (c.parents.length > 1) lines.push('Merge: ' + c.parents.map((p) => this.shortId(p)).join(' '));
      lines.push(`Author: ${c.author.name} <${c.author.email}>`);
      if (style === 'fuller') { lines.push(`AuthorDate: ${dateS(c.author)}`, `Commit:     ${c.committer.name} <${c.committer.email}>`, `CommitDate: ${dateS(c.committer)}`); }
      else lines.push(`Date:   ${dateS(c.author)}`);
      return lines;
    }
    cmd_log(args) { this.logImpl(args, false); }
    logImpl(args, isShow) {
      const r = this.repo;
      const spec = { bool: ['--oneline', '--graph', '--decorate', '--no-decorate', '--all', '--first-parent', '--no-merges', '--merges', '--reverse', '--topo-order', '--date-order', '-p', '--patch', '--stat', '--shortstat', '--name-only', '--name-status', '--no-patch', '-s', '--abbrev-commit', '--no-abbrev-commit', '--follow', '--no-renames', '--cc', '--summary', '--branches', '--tags', '--source', '--left-right', '--full-history', '--simplify-by-decoration', '--numstat', '--patience', '--histogram', '--minimal', '--color', '--no-color', '--not', '-r', '--raw', '--root', '--decorate=short', '--decorate=full', '--first-parent', '-m'], val: ['-n', '--max-count', '--format', '--pretty', '--author', '--grep', '--date', '--since', '--until', '--after', '--before', '-U', '--diff-algorithm', '--skip', '--committer', '--format=', '-i'], alias: { '-s': '--no-patch', '--patch': '-p', '--max-count': '-n' }, prefix: ['--pretty=', '--format=', '-U', '--max-count='], lenient: true };
      const { o, pos, dd, hasDD } = parseOpts(args.map((a) => (/^-\d+$/.test(a) ? '-n' + a.slice(1) : a)), spec);
      const revArgs = pos.slice(); const pathArgs = dd;
      for (const k of Object.keys(o)) if (k.startsWith('--pretty=') || k.startsWith('--format=')) { o['--format'] = [k.split('=').slice(1).join('=')]; }
      const pr = parseRevArgsFor(r, revArgs, hasDD ? pathArgs : null);
      let include = pr.include, exclude = pr.exclude, paths = pr.paths;
      if (o['--all']) { for (const [, v] of r.refs) { try { include.push(V.peel(r, v, 'commit')); } catch (e) { /* skip non-commits */ } } if (r.headId()) include.push(r.headId()); }
      if (!include.length && !pr.revArgs.length && !o['--all']) { include = r.headId() ? [r.headId()] : []; if (!include.length) throw new GitError(`your current branch '${r.currentBranch() || 'HEAD'}' does not have any commits yet`); }
      const nopt = last(o['-n']); const maxCount = nopt !== undefined ? parseInt(nopt, 10) : (isShow ? 1 : undefined);
      const style = last(o['--format']); const oneline = o['--oneline'] || style === 'oneline';
      const wantDeco = (!o['--no-decorate'] && (o['--decorate'] || this.tty)) || (style && /%[dD]/.test(style)); const deco = wantDeco ? this.decorations() : null;
      const authorRe = last(o['--author']) ? new RegExp(last(o['--author']), 'i') : null, grepRe = last(o['--grep']) ? new RegExp(last(o['--grep']), o['-i'] ? 'i' : '') : null;
      let ids = V.walk(r, { include, exclude, order: o['--graph'] || o['--topo-order'] ? 'topo' : o['--date-order'] ? 'date-order' : 'date', firstParent: !!o['--first-parent'], noMerges: !!o['--no-merges'], reverse: !!o['--reverse'], paths: paths.length ? paths : null,
        filter: (authorRe || grepRe || o['--merges'] || last(o['--skip'])) ? ((id, c) => (!authorRe || authorRe.test(c.author.name + ' <' + c.author.email + '>')) && (!grepRe || grepRe.test(c.message)) && (!o['--merges'] || c.parents.length > 1)) : null });
      if (last(o['--skip'])) ids = ids.slice(+last(o['--skip']));
      if (maxCount !== undefined) ids = ids.slice(0, maxCount);
      const wantPatch = o['-p'] || (isShow && !o['--no-patch'] && !o['--stat'] && !o['--name-only'] && !o['--name-status'] && !o['--shortstat'] && !o['--numstat'] && !o['--raw'] || false);
      const dateStyle = last(o['--date']) || 'default';
      const diffOpts = { algorithm: o['--patience'] ? 'patience' : o['--histogram'] ? 'histogram' : o['--minimal'] ? 'minimal' : last(o['--diff-algorithm']) || 'myers', context: undefined, color: this.color && !o['--no-color'] };
      const uopt = Object.keys(o).find((k) => /^-U\d+$/.test(k)); if (last(o['-U'])) diffOpts.context = +last(o['-U']); else if (uopt) diffOpts.context = +uopt.slice(2);
      const nowTs = undefined; const base = { deco, dateStyle, nowTs, pretty: style };
      const showDiff = (id) => {
        const c = r.readCommit(id); if (c.parents.length > 1 && !o['-m']) return '';
        const a = c.parents.length ? r.flatten(r.readCommit(c.parents[0]).tree) : new Map(), b = r.flatten(c.tree);
        const ch = G.computeChanges(a, b, { paths: paths.length ? paths : null, renames: this.cfgRenames && !o['--no-renames'] }); let out = '';
        if (o['--stat']) out += G.formatStat(r, ch, { color: this.color, algorithm: diffOpts.algorithm }) + (o['--summary'] ? G.summaryLines(ch) : '');
        else if (o['--shortstat']) out += G.shortStat(r, ch);
        if (o['--name-only']) out += G.nameStatus(ch, false);
        if (o['--name-status']) out += G.nameStatus(ch, true);
        if (o['--numstat']) out += ch.map((x) => { const n = G.countLines(r, x); return n.bin ? `-\t-\t${x.path}\n` : `${n.add}\t${n.del}\t${x.path}\n`; }).join('');
        if (wantPatch) out += G.formatPatch(r, ch, diffOpts);
        return out;
      };
      const hasDiff = wantPatch || o['--stat'] || o['--name-only'] || o['--name-status'] || o['--shortstat'] || o['--numstat'];
      if (o['--graph']) { const L = require_graph(); this.P(L.render(this, r, ids, { oneline, fmt: style && !oneline ? style.replace(/^(tformat|format):/, '') : null, base, showDiff: hasDiff ? showDiff : null })); return; }
      let first = true;
      for (const id of ids) {
        const c = r.readCommit(id);
        if (oneline) { this.P(`${this.c('yellow', o['--no-abbrev-commit'] ? id : this.shortId(id))}${deco ? this.wrapDeco(deco.get(id)) : ''} ${subjectOf(c.message)}\n`); }
        else if (style && !['medium', 'full', 'fuller', 'short', 'raw'].includes(style)) { this.P(this.formatCommit(id, style.replace(/^(tformat|format):/, ''), base) + '\n'); }
        else {
          if (!first) this.P('\n'); const lines = this.commitHeaderLines(id, base); this.P(lines.join('\n') + '\n\n');
          if (style === 'short') this.P('    ' + subjectOf(c.message) + '\n'); else this.P(c.message.replace(/\n$/, '').split('\n').map((l) => (l ? '    ' + l : '')).join('\n') + '\n');
        }
        if (hasDiff) { const d = showDiff(id); if (d) { if (!oneline && !(style && !['medium', 'full', 'fuller', 'short'].includes(style))) this.P('\n'); this.P(d); } }
        first = false;
      }
      this.op = 'log';
    }
    cmd_show(args) {
      const r = this.repo, { o, pos } = parseOpts(args, { bool: ['--stat', '--name-only', '--name-status', '--no-patch', '-s', '--oneline', '--no-decorate', '--patch', '-p', '--no-renames', '--shortstat', '--color'], val: ['--format', '--pretty', '-U', '--date', '--diff-algorithm'], prefix: ['--pretty=', '--format=', '-U'], lenient: true });
      const targets = pos.length ? pos : ['HEAD'];
      for (const t of targets) {
        const id = V.resolve(r, t); const type = r.typeOf(id);
        if (type === 'blob') { this.P(B.text(r.blob(id))); continue; }
        if (type === 'tree') { this.P(`tree ${t}\n\n` + r.readTree(id).map((e) => e.name + (O.isTreeMode(e.mode) ? '/' : '') + '\n').join('')); continue; }
        if (type === 'tag') {
          const tg = r.readTag(id); this.P(`${this.c('yellow', 'tag ' + tg.tag)}\nTagger: ${tg.tagger.name} <${tg.tagger.email}>\nDate:   ${fmtDate(tg.tagger.ts, tg.tagger.tz, 'default')}\n\n${tg.message}\n`);
          if (tg.type === 'commit') this.logImpl([tg.object, '-n1', ...args.filter((a) => a.startsWith('-') && !/^-n/.test(a))], true); continue;
        }
        this.logImpl([id, '-n1', ...args.filter((a) => a.startsWith('-'))], true);
      }
    }

    // ------------------------------------------------------------ diff
    cmd_diff(args) {
      const r = this.repo;
      const { o, pos, dd, hasDD } = parseOpts(args, { bool: ['--cached', '--staged', '--stat', '--shortstat', '--numstat', '--name-only', '--name-status', '--no-renames', '-M', '--find-renames', '--patience', '--histogram', '--minimal', '--color', '--no-color', '--exit-code', '--quiet', '-R', '--summary', '--no-prefix', '-w', '--check', '-p', '--patch', '--raw', '--no-index'], val: ['--diff-algorithm', '-U', '--unified', '-O'], alias: { '--staged': '--cached' }, prefix: ['-U', '--unified=', '--diff-algorithm='] , lenient: true });
      const opt = { algorithm: o['--patience'] ? 'patience' : o['--histogram'] ? 'histogram' : o['--minimal'] ? 'minimal' : last(o['--diff-algorithm']) || 'myers', color: this.color && !o['--no-color'], noPrefix: !!o['--no-prefix'] };
      const uopt = Object.keys(o).find((k) => /^-U\d+$/.test(k)); if (last(o['-U'])) opt.context = +last(o['-U']); else if (uopt) opt.context = +uopt.slice(2);
      if (last(o['--unified'])) opt.context = +last(o['--unified']);
      let a, b, paths = dd.slice(); const revs = [];
      for (const p of pos) { if (hasDD) revs.push(p); else if (/\.\.\.?/.test(p) || V.tryResolve(r, p)) revs.push(p); else paths.push(p); }
      const unresolved = pos.filter((p) => !hasDD && !revs.includes(p) && !V.pathExists(r, p)); if (unresolved.length) throw new GitError(`ambiguous argument '${unresolved[0]}': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'`);
      const treeFlat = (rev) => r.flatten(r.readCommit(V.resolveCommit(r, rev)).tree);
      let unmergedNote = '';
      if (revs.length === 0) {
        if (o['--cached']) { a = this.headFlat(); b = this.indexFlat(); }
        else { a = this.indexFlat(); b = this.workEntries(new Set(r.index.map.keys())); for (const p of r.index.unmerged.keys()) unmergedNote += `* Unmerged path ${p}\n`; }
      } else if (revs.length === 1 && !/\.\./.test(revs[0])) {
        if (o['--cached']) { a = treeFlat(revs[0]); b = this.indexFlat(); }
        else { a = treeFlat(revs[0]); b = this.workEntries(new Set([...r.index.map.keys()])); }
      } else {
        let x, y;
        if (revs.length === 1) { const m = /^(.*?)(\.\.\.?)(.*)$/.exec(revs[0]); x = m[1] || 'HEAD'; y = m[3] || 'HEAD'; if (m[2] === '...') { const bs = V.mergeBases(r, V.resolveCommit(r, x), V.resolveCommit(r, y)); if (!bs.length) throw new GitError('no merge base'); x = bs[0]; } }
        else [x, y] = revs;
        a = treeFlat(x); b = treeFlat(y);
      }
      if (o['-R']) [a, b] = [b, a];
      const ch = G.computeChanges(a, b, { paths: paths.length ? paths : null, renames: this.cfgRenames && !o['--no-renames'] });
      let out = unmergedNote;
      if (o['--stat']) out += G.formatStat(r, ch, { color: this.color, algorithm: opt.algorithm }); else if (o['--shortstat']) out += G.shortStat(r, ch);
      if (o['--numstat']) out += ch.map((x) => { const n = G.countLines(r, x); return n.bin ? `-\t-\t${x.path}\n` : `${n.add}\t${n.del}\t${x.path}\n`; }).join('');
      if (o['--name-only']) out += G.nameStatus(ch, false); if (o['--name-status']) out += G.nameStatus(ch, true);
      if (o['--summary']) out += G.summaryLines(ch);
      if (!(o['--stat'] || o['--shortstat'] || o['--numstat'] || o['--name-only'] || o['--name-status'] || o['--quiet'] || o['--raw'])) out += G.formatPatch(r, ch, opt);
      if (!o['--quiet']) this.P(out);
      if ((o['--exit-code'] || o['--quiet']) && ch.length) this.exit = 1;
      this.op = 'diff'; this.detail = { changes: ch.length };
    }

    // ------------------------------------------------------------ branches
    cmd_branch(args) {
      const r = this.repo;
      const { o, pos } = parseOpts(args, { bool: ['-d', '--delete', '-D', '-m', '-M', '--move', '-f', '--force', '-v', '-vv', '--verbose', '-a', '--all', '-l', '--list', '--show-current', '-r', '--remotes', '-c', '--copy', '--merged', '--no-merged', '--contains', '-q'], val: ['--contains-x'], alias: { '--delete': '-d', '--verbose': '-v', '--all': '-a', '--force': '-f', '--list': '-l', '--move': '-m' }, lenient: false });
      if (o['--show-current']) { const b = r.currentBranch(); if (b) this.P(b + '\n'); return; }
      const del = o['-d'] || o['-D'];
      if (del) {
        if (!pos.length) throw new GitError('branch name required', 128);
        for (const name of pos) {
          const ref = 'refs/heads/' + name, id = r.getRef(ref);
          if (!id) { this.W(`error: branch '${name}' not found.\n`); this.exit = 1; continue; }
          if (r.head.ref === ref) { this.W(`error: Cannot delete branch '${name}' checked out at '/project'\n`); this.exit = 1; continue; }
          if (!o['-D'] && r.headId() && !V.isAncestor(r, id, r.headId())) { this.W(`error: The branch '${name}' is not fully merged.\nIf you are sure you want to delete it, run 'git branch -D ${name}'.\n`); this.exit = 1; continue; }
          r.deleteRef(ref); this.P(`Deleted branch ${name} (was ${this.shortId(id)}).\n`); this.op = 'branch-delete';
        }
        return;
      }
      if (o['-m'] || o['-M']) {
        let from, to; if (pos.length === 1) { from = r.currentBranch(); to = pos[0]; } else [from, to] = pos;
        if (!from) throw new GitError('cannot rename the current branch while not on any.', 128);
        const id = r.getRef('refs/heads/' + from); if (!id) throw new GitError(`no branch named '${from}'`, 128);
        if (r.getRef('refs/heads/' + to) && !(o['-M'] || o['-f'])) throw new GitError(`a branch named '${to}' already exists`, 128);
        r.refs.set('refs/heads/' + to, id); r.refs.delete('refs/heads/' + from);
        if (r.reflogs.has('refs/heads/' + from)) { r.reflogs.set('refs/heads/' + to, r.reflogs.get('refs/heads/' + from)); r.reflogs.delete('refs/heads/' + from); }
        if (r.head.ref === 'refs/heads/' + from) r.head = { ref: 'refs/heads/' + to };
        this.op = 'branch-rename'; return;
      }
      if (o['-c']) { const [from, to] = pos.length === 1 ? [r.currentBranch(), pos[0]] : pos; const id = r.getRef('refs/heads/' + from); if (!id) throw new GitError(`no branch named '${from}'`, 128); r.updateRef('refs/heads/' + to, id, 'branch: Created from ' + from); return; }
      if (pos.length && !o['-l']) {
        const name = pos[0], start = pos[1] || 'HEAD';
        if (!/^[^\s~^:?*[\\]+$/.test(name) || name.startsWith('-') || name.endsWith('/') || name.endsWith('.lock') || name.includes('..') || name === 'HEAD') throw new GitError(`'${name}' is not a valid branch name`, 128);
        if (r.getRef('refs/heads/' + name) && !o['-f']) throw new GitError(`a branch named '${name}' already exists`, 128);
        let id; try { id = V.resolveCommit(r, start); } catch (e) { if (!r.headId() && start === 'HEAD') throw new GitError('not a valid object name: \'' + (r.currentBranch() || 'HEAD') + '\'', 128); throw new GitError(`not a valid object name: '${start}'`, 128); }
        const old = r.getRef('refs/heads/' + name); r.refs.set('refs/heads/' + name, id); r.logTo('refs/heads/' + name, old, id, `branch: Created from ${start}`);
        this.op = 'branch'; this.detail = { name, id }; r.emit({ type: 'branch', name }); return;
      }
      let list = r.listRefs('refs/heads/').map(([k, v]) => [k.slice(11), v]);
      if (o['--merged'] || o['--no-merged']) { const t = r.headId(); list = list.filter(([, v]) => (t && V.isAncestor(r, v, t)) === !!o['--merged']); }
      const cur = r.currentBranch(); const w = Math.max(0, ...list.map(([k]) => k.length));
      if (!r.headId() && !list.length) return;
      if (!cur && r.headId()) this.P(`* ${this.c('green', '(HEAD detached at ' + this.shortId(r.headId()) + ')')}\n`);
      for (const [name, id] of list) {
        const mark = name === cur ? '* ' : '  ', nm = name === cur ? this.c('green', name) : name;
        if (o['-v']) this.P(`${mark}${nm}${' '.repeat(w - name.length)} ${this.shortId(id)} ${subjectOf(r.readCommit(id).message)}\n`); else this.P(`${mark}${nm}\n`);
      }
    }

    // ------------------------------------------------------------ checkout / switch / restore
    detachedNote(id) {
      return `Note: switching to '${this.shortId(id)}'.\n\nYou are in 'detached HEAD' state. You can look around, make experimental\nchanges and commit them, and you can discard any commits you make in this\nstate without impacting any branches by switching back to a branch.\n\nIf you want to create a new branch to retain commits you create, you may\ndo so (now or later) by using -c with the switch command. Example:\n\n  git switch -c <new-branch-name>\n\nOr undo this operation with:\n\n  git switch -\n\nTurn off this advice by setting config variable advice.detachedHead to false\n\n`;
    }
    /** move to commit/branch: shared by checkout and switch */
    switchTo(target, o) {
      const r = this.repo;
      const busy = r.state.rebase ? ['rebasing', 'rebase'] : r.state.merge ? ['merging', 'merge'] : r.state.cherryPick ? ['cherry-picking', 'cherry-pick'] : r.state.revert ? ['reverting', 'revert'] : null;
      if (busy && this.name === 'switch' && !o.force) throw new GitError(`cannot switch branch while ${busy[0]}\nConsider "git ${busy[1]} --quit" or "git worktree add".`, 128);
      const oldHead = r.headId(), oldBranch = r.currentBranch();
      const newId = target.id, oldTree = oldHead ? r.flatten(r.readCommit(oldHead).tree) : new Map(), newTree = r.flatten(r.readCommit(newId).tree);
      const plan = T.planCheckout(r, oldTree, newTree, !!o.force);
      if (plan.errors.local.length || plan.errors.untracked.length || plan.errors.unmerged.length) { this.W(T.overwriteMessage(plan.errors, 'checkout')); this.exit = 1; return false; }
      T.runPlan(r, plan.plan);
      const from = oldBranch || (oldHead ? oldHead : 'HEAD'), msg = `checkout: moving from ${oldBranch || (oldHead ? this.shortId(oldHead) : 'HEAD')} to ${target.branch || (target.name && !/^[0-9a-f]{7,40}$/.test(target.name) ? target.name : this.shortId(newId))}`;
      void from;
      if (target.branch) { const ref = 'refs/heads/' + target.branch; if (target.create) { r.refs.set(ref, newId); r.logTo(ref, null, newId, 'branch: Created from ' + (target.startName || 'HEAD')); } r.head = { ref }; r.logTo('HEAD', oldHead, newId, msg); }
      else { r.head = { id: newId }; r.logTo('HEAD', oldHead, newId, msg); }
      delete r.state.merge; delete r.state.cherryPick; delete r.state.revert; delete r.state.squashMsg; // switching branches ends a stopped merge or pick, like git's remove_branch_state
      this.op = 'checkout'; this.detail = { from: oldHead, to: newId, branch: target.branch || null };
      r.emit({ type: 'checkout' });
      return true;
    }
    cmd_switch(args) {
      const r = this.repo, { o, pos } = parseOpts(args, { bool: ['-d', '--detach', '-f', '--force', '--discard-changes', '-q', '--quiet', '--guess', '--no-guess'], val: ['-c', '--create', '-C', '--force-create'], alias: { '--detach': '-d', '--create': '-c', '--force': '-f', '--discard-changes': '-f', '--quiet': '-q', '--force-create': '-C' } });
      const create = last(o['-c']) || last(o['-C']); let name = create ? pos[0] : pos[0];
      if (create) {
        const start = pos[0] || 'HEAD'; if (r.getRef('refs/heads/' + create) && !o['-C']) throw new GitError(`a branch named '${create}' already exists`, 128);
        if (!r.headId() && start === 'HEAD') { r.head = { ref: 'refs/heads/' + create }; this.P(`Switched to a new branch '${create}'
`); return; }
        let id; try { id = V.resolveCommit(r, start); } catch (e) { throw new GitError(`invalid reference: ${start}`, 128); }
        if (this.switchTo({ id, branch: create, create: true, startName: start }, { force: o['-f'] })) this.P(`Switched to a new branch '${create}'\n`); return;
      }
      if (!name) throw new GitError('missing branch or commit argument', 128);
      if (name === '-') { const prev = V.previousBranches(r)[0]; if (!prev) throw new GitError('invalid reference: @{-1}', 128); name = prev; }
      const ref = 'refs/heads/' + name;
      if (o['-d']) { const id = V.resolveCommit(r, name); if (this.switchTo({ id, name }, { force: o['-f'] })) this.P(`HEAD is now at ${this.shortId(id)} ${subjectOf(r.readCommit(id).message)}\n`); return; }
      if (!r.refs.has(ref)) { if (V.tryResolve(r, name)) throw new GitError(`a branch is expected, got commit '${name}'`, 128); throw new GitError(`invalid reference: ${name}`, 128); }
      if (r.head.ref === ref) { r.logTo('HEAD', r.refs.get(ref), r.refs.get(ref), `checkout: moving from ${name} to ${name}`); this.P(`Already on '${name}'\n`); return; }
      if (this.switchTo({ id: r.refs.get(ref), branch: name }, { force: o['-f'] })) this.P(`Switched to branch '${name}'\n`);
    }
    cmd_checkout(args) {
      const r = this.repo, { o, pos, dd, hasDD } = parseOpts(args, { bool: ['-f', '--force', '-q', '--quiet', '--detach', '-d', '--ours', '--theirs', '-p', '--merge', '-m', '--orphan'], val: ['-b', '-B', '--orphan-x'], alias: { '--force': '-f', '--quiet': '-q', '--detach': '-d' } });
      const newBranch = last(o['-b']) || last(o['-B']);
      if (hasDD) { // checkout [<tree-ish>] -- <paths>
        const paths = dd; if (!paths.length) throw new GitError('you must specify path(s) to restore', 128);
        const src = pos[0] ? V.resolveCommit(r, pos[0]) : null; this.restorePaths(paths, { source: src, worktree: true, staged: !!src || false, ours: o['--ours'], theirs: o['--theirs'], from: src ? 'tree' : 'index' }); return;
      }
      if (o['--orphan']) throw new GitError('--orphan is not supported in this environment', 1);
      if (newBranch) {
        const start = pos[0] || 'HEAD'; if (!r.headId() && start === 'HEAD' && !r.getRef('refs/heads/' + newBranch)) { r.head = { ref: 'refs/heads/' + newBranch }; this.P(`Switched to a new branch '${newBranch}'
`); return; } let id; try { id = V.resolveCommit(r, start); } catch (e) { throw new GitError(`'${start}' is not a commit and a branch '${newBranch}' cannot be created from it`, 128); }
        if (r.getRef('refs/heads/' + newBranch) && !o['-B']) throw new GitError(`a branch named '${newBranch}' already exists`, 128);
        if (this.switchTo({ id, branch: newBranch, create: true, startName: start }, { force: o['-f'] })) { this.P(`Switched to a new branch '${newBranch}'\n`); this.reportCarried(); } return;
      }
      let name = pos[0];
      if (!name) { this.P(''); return; }
      if (name === '-') { const prev = V.previousBranches(r)[0]; if (!prev) throw new GitError('invalid reference: @{-1}', 128); name = prev; }
      const ref = 'refs/heads/' + name;
      if (r.refs.has(ref) && !o['--detach'] && !o['-d']) {
        if (r.head.ref === ref) { r.logTo('HEAD', r.refs.get(ref), r.refs.get(ref), `checkout: moving from ${name} to ${name}`); this.P(`Already on '${name}'\n`); this.reportCarried(); return; }
        if (this.switchTo({ id: r.refs.get(ref), branch: name }, { force: o['-f'] })) { this.P(`Switched to branch '${name}'\n`); this.reportCarried(); } return;
      }
      let id = V.tryResolve(r, name);
      if (!id) { // maybe a path: git checkout <path>
        if (pos.every((p) => V.pathExists(r, p))) { this.restorePaths(pos, { worktree: true, from: 'index', ours: o['--ours'], theirs: o['--theirs'] }); return; }
        throw new GitError(`pathspec '${name}' did not match any file(s) known to git`, 1);
      }
      id = V.asCommit(r, id);
      if (r.headId() === id && !r.head.ref) { this.P(`HEAD is now at ${this.shortId(id)} ${subjectOf(r.readCommit(id).message)}\n`); return; }
      if (this.switchTo({ id, name }, { force: o['-f'] })) { this.P(this.detachedNote(id) + `HEAD is now at ${this.shortId(id)} ${subjectOf(r.readCommit(id).message)}\n`); this.reportCarried(); }
    }
    reportCarried() { const st = this.statusData(); for (const e of st.entries) { if (e.unmerged) continue; const c = e.y !== ' ' ? e.y : e.x; this.P(`${c}\t${e.path}\n`); } }
    /** restore index and/or work tree files for pathspecs. opts: {source (commit id|null), staged, worktree, from:'index'|'tree'} */
    restorePaths(paths, opts) {
      const r = this.repo; if (opts.staged && !opts.source && !r.headId()) throw new GitError('could not resolve HEAD', 128);
      const src = opts.source; const tree = src ? r.flatten(r.readCommit(src).tree) : (opts.staged && !opts.worktree ? this.headFlat() : null);
      const universe = new Set([...r.index.paths(), ...(tree ? tree.keys() : [])]);
      const matched = new Set();
      for (const s of paths) { let n = 0; for (const p of universe) if (R.pathspecMatch(s, p)) { matched.add(p); n++; } if (!n) throw new GitError(`pathspec '${s}' did not match any file(s) known to git`, 1); }
      for (const p of [...matched].sort(B.cmpStr)) {
        if ((opts.ours || opts.theirs) && r.index.unmerged.has(p)) { const u = r.index.unmerged.get(p); const e = u && (opts.ours ? u[2] : u[3]); if (!e) { this.W(`error: path '${p}' does not have ${opts.ours ? 'our' : 'their'} version\n`); this.exit = 1; continue; } r.forceWrite(p, r.blob(e.id), e.mode); continue; }
        const srcEntry = tree ? tree.get(p) : r.index.get(p);
        if (opts.staged) { if (srcEntry) r.index.set(p, srcEntry.mode, srcEntry.id); else r.index.remove(p); }
        if (opts.worktree) {
          const e = srcEntry; if (!e) { r.removeFile(p); if (src && !opts.staged) { /* restoring from a commit that lacks the path: remove it */ } } else r.forceWrite(p, r.blob(e.id), e.mode);
          if (src && !opts.staged && false) r.index.set(p, e.mode, e.id);
        }
        if (!opts.staged && src && opts.from === 'tree' && opts.worktree && r.index.get(p) !== undefined && false) void 0;
      }
      if (opts.from === 'tree' && src && opts.worktree && !opts.staged) { /* checkout <tree> -- path also updates the index */ for (const p of matched) { const e = tree.get(p); if (e) r.index.set(p, e.mode, e.id); else r.index.remove(p); } }
      this.op = 'restore'; r.emit({ type: 'index' });
    }
    cmd_restore(args) {
      const { o, pos, dd } = parseOpts(args, { bool: ['-S', '--staged', '-W', '--worktree', '-q', '--ours', '--theirs', '-p'], val: ['-s', '--source'], alias: { '--staged': '-S', '--worktree': '-W', '--source': '-s' } });
      const paths = pos.concat(dd); if (!paths.length) throw new GitError('you must specify path(s) to restore', 128);
      const src = last(o['-s']) ? V.resolveCommit(this.repo, last(o['-s'])) : null;
      const staged = !!o['-S'], worktree = !!o['-W'] || !staged;
      this.restorePaths(paths, { source: src, staged, worktree, from: 'restore', ours: o['--ours'], theirs: o['--theirs'] });
    }

    // ------------------------------------------------------------ reset
    cmd_reset(args) {
      const r = this.repo, { o, pos, dd, hasDD } = parseOpts(args, { bool: ['--soft', '--mixed', '--hard', '--merge', '--keep', '-q', '--quiet', '-p'], alias: { '--quiet': '-q' } });
      let rev = null, paths = dd.slice();
      for (const p of pos) { if (!rev && !hasDD && V.tryResolve(r, p) && !(V.pathExists(r, p) && !V.tryResolve(r, p))) rev = p; else paths.push(p); }
      if (paths.length) { // reset [<tree-ish>] -- <paths>: unstage
        const tgt = rev ? V.resolveCommit(r, rev) : r.headId(); const tree = tgt ? r.flatten(r.readCommit(tgt).tree) : new Map();
        const universe = new Set([...r.index.paths(), ...tree.keys()]);
        for (const s of paths) { let n = 0; for (const p of universe) if (R.pathspecMatch(s, p)) { n++; const e = tree.get(p); if (e) r.index.set(p, e.mode, e.id); else r.index.remove(p); } if (!n && [...r.work.keys()].some((p) => R.pathspecMatch(s, p))) n = 1; if (!n) throw new GitError(`ambiguous argument '${s}': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'`, 128); }
        this.op = 'reset-paths'; r.emit({ type: 'index' }); return;
      }
      const mode = o['--hard'] ? 'hard' : o['--soft'] ? 'soft' : o['--merge'] ? 'merge' : o['--keep'] ? 'keep' : 'mixed';
      const old = r.headId();
      if (!old && !rev) { if (mode === 'hard') for (const p of r.index.paths()) r.removeFile(p); if (mode !== 'soft') r.index.clear(); return; }
      const target = V.resolveCommit(r, rev || 'HEAD');
      if (old) r.state.origHead = old;
      const oldFlat = this.headFlat();
      if (mode === 'hard') { const nf = r.flatten(r.readCommit(target).tree); T.hardReset(r, nf, oldFlat); delete r.state.merge; delete r.state.cherryPick; delete r.state.revert; }
      else if (mode === 'mixed') { r.index = R.Index.fromFlat(r.flatten(r.readCommit(target).tree)); delete r.state.merge; }
      else if (mode === 'merge' || mode === 'keep') {
        const nf = r.flatten(r.readCommit(target).tree), plan = T.planCheckout(r, oldFlat, nf, false);
        if (plan.errors.local.length) { this.W(T.overwriteMessage(plan.errors, 'merge').replace(/merge:/, 'merge:')); this.exit = 1; return; }
        T.runPlan(r, plan.plan);
      }
      const arg = rev || 'HEAD';
      r.moveHead(target, `reset: moving to ${arg}`);
      if (mode === 'hard') this.P(`HEAD is now at ${this.shortId(target)} ${subjectOf(r.readCommit(target).message)}\n`);
      else if (mode === 'mixed' && !o['-q']) { const st = this.statusData(); if (st.entries.some((e) => e.y !== ' ')) { this.P('Unstaged changes after reset:\n'); for (const e of st.entries) if (e.y !== ' ' && !e.unmerged) this.P(`${e.y}\t${e.path}\n`); } }
      this.op = 'reset'; this.detail = { mode, from: old, to: target }; r.emit({ type: 'reset' });
    }

    // ------------------------------------------------------------ tags
    cmd_tag(args) {
      const r = this.repo, { o, pos } = parseOpts(args, { bool: ['-a', '--annotate', '-d', '--delete', '-l', '--list', '-f', '--force', '-n', '--no-sign', '-s', '--contains-x', '-v'], val: ['-m', '--message', '-F', '--points-at'], alias: { '--annotate': '-a', '--delete': '-d', '--list': '-l', '--force': '-f', '--message': '-m' } });
      if (o['-d']) { for (const t of pos) { const ref = 'refs/tags/' + t, id = r.getRef(ref); if (!id) { this.W(`error: tag '${t}' not found.\n`); this.exit = 1; continue; } r.deleteRef(ref); this.P(`Deleted tag '${t}' (was ${this.shortId(id)})\n`); this.op = 'tag-delete'; } return; }
      if (!pos.length || o['-l']) {
        let tags = r.listRefs('refs/tags/').map(([k, v]) => [k.slice(10), v]);
        if (pos.length) { const re = new RegExp('^' + pos[0].replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$'); tags = tags.filter(([k]) => re.test(k)); }
        for (const [k, v] of tags) { if (o['-n']) this.P(`${k.padEnd(15)} ${(r.typeOf(v) === 'tag' ? subjectOf(r.readTag(v).message) : subjectOf(r.readCommit(v).message))}\n`); else this.P(k + '\n'); } return;
      }
      const name = pos[0], target = pos[1] || 'HEAD';
      if (!/^[^\s~^:?*[\\]+$/.test(name) || name.startsWith('-') || name.endsWith('/') || name.includes('..')) throw new GitError(`'${name}' is not a valid tag name.`, 128);
      if (r.getRef('refs/tags/' + name) && !o['-f']) throw new GitError(`tag '${name}' already exists`, 128);
      let id; try { id = V.resolve(r, target); } catch (e) { throw new GitError(`Failed to resolve '${target}' as a valid ref.`, 128); }
      const msg = o['-m'] ? o['-m'].join('\n\n') : null;
      if (o['-a'] || msg !== null) {
        if (msg === null) throw new GitError('error: no tag message (this terminal has no editor: use -m "message")', 1);
        const type = r.typeOf(id), tobj = O.serializeTag({ object: id, type, tag: name, tagger: r.ident('committer'), message: cleanMessage(msg) });
        id = r.odb.put('tag', tobj);
      }
      r.refs.set('refs/tags/' + name, id); this.op = 'tag'; this.detail = { name, id }; r.emit({ type: 'tag', name });
    }

    // ------------------------------------------------------------ reflog
    cmd_reflog(args) {
      const r = this.repo, sub = args[0] && !args[0].startsWith('-') && ['show', 'expire', 'delete', 'exists'].includes(args[0]) ? args.shift() : 'show';
      if (sub === 'expire') return;
      const { o, pos } = parseOpts(args, { bool: ['--all', '--no-decorate'], val: ['-n', '--max-count'], lenient: true, alias: { '--max-count': '-n' } });
      let name = pos[0] || 'HEAD'; let ref = name;
      if (name !== 'HEAD') ref = r.refs.has(name) ? name : r.refs.has('refs/heads/' + name) ? 'refs/heads/' + name : r.refs.has('refs/tags/' + name) ? 'refs/tags/' + name : name;
      const log = r.reflog(ref).slice().reverse(); const limit = last(o['-n']) ? +last(o['-n']) : log.length;
      log.slice(0, limit).forEach((e, i) => { this.P(`${this.c('yellow', this.shortId(e.new))} ${name}@{${i}}: ${e.msg}\n`); });
      this.op = 'reflog';
    }
  }

  function parseRevArgsFor(repo, revArgs, ddPaths) {
    const res = V.parseRevArgs(repo, ddPaths ? revArgs.concat(['--']).concat(ddPaths) : revArgs); return res;
  }
  function require_graph() { if (!Git.graph && typeof module === 'object' && module.exports) require('./graph.js'); if (!Git.graph) throw new GitError('the graph renderer is not loaded', 1); return Git.graph; }
  const HELP = `usage: git <command> [<args>]

start a repository            init, config
work on the current change    add, rm, mv, restore, status, commit
examine history and state     log, show, diff, blame, bisect, reflog, rev-parse, rev-list, shortlog
grow and tweak history        branch, switch, checkout, merge, rebase, cherry-pick, revert, reset, tag, stash
housekeeping and plumbing     gc, repack, count-objects, fsck, verify-pack, cat-file, hash-object, ls-tree, ls-files, write-tree, commit-tree, update-ref

Also available in this terminal: ls cat echo touch rm mv cp mkdir chmod ln grep sed seq wc head tail date clear help tutorial demo export
`;
  Git.tokenize = tokenize; Git.parseOpts = parseOpts; Git.cleanMessage = cleanMessage; Git.fmtDate = fmtDate; Git.subjectOf = subjectOf; Git.last = last; Git.HELP = HELP;
  return { Git, tokenize, parseOpts, cleanMessage, fmtDate, subjectOf, last };
});
