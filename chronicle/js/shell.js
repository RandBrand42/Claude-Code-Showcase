/* CHRONICLE - shell.js : the little shell around git in the terminal: ls, cat, echo, touch, rm, mv, cp, chmod, ln, grep, sed, seq, wc, head,
 * tail, sort, redirection (> >>), pipes (|), && ; and tab completion. Everything works on the repository's in-memory work tree. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'), require('./objects.js'), require('./repo.js'), require('./revs.js'), require('./commands.js'));
  else { root.Chron = root.Chron || {}; root.Chron.shell = factory(root.Chron.bytes, root.Chron.objects, root.Chron.repo, root.Chron.revs, root.Chron.commands); }
})(typeof window !== 'undefined' ? window : globalThis, function (B, O, R, V, C) {
  'use strict';
  const { Git } = C;
  const OPS = ['&&', '||', ';', '|', '>>', '>'];

  /** tokens: {t:'w', v} words (quotes removed) and {t:'op', v} */
  function lex(line) {
    const out = []; let cur = null, i = 0;
    const push = () => { if (cur !== null) { out.push({ t: 'w', v: cur }); cur = null; } };
    while (i < line.length) {
      const c = line[i];
      if (c === ' ' || c === '\t') { push(); i++; continue; }
      if (c === "'") { const j = line.indexOf("'", i + 1); if (j < 0) throw new Error('unterminated quote'); cur = (cur || '') + line.slice(i + 1, j); i = j + 1; continue; }
      if (c === '"') { i++; cur = cur || ''; while (i < line.length && line[i] !== '"') { if (line[i] === '\\' && i + 1 < line.length && '"\\$'.includes(line[i + 1])) { cur += line[i + 1]; i += 2; } else if (line[i] === '\\' && line[i + 1] === 'n') { cur += '\n'; i += 2; } else if (line[i] === '\\' && line[i + 1] === 't') { cur += '\t'; i += 2; } else cur += line[i++]; } if (i >= line.length) throw new Error('unterminated quote'); i++; continue; }
      const op = OPS.find((o) => line.startsWith(o, i));
      if (op) { push(); out.push({ t: 'op', v: op }); i += op.length; continue; }
      if (c === '\\' && i + 1 < line.length) { cur = (cur || '') + line[i + 1]; i += 2; continue; }
      cur = (cur || '') + c; i++;
    }
    push(); return out;
  }
  const norm = (p) => { p = p.replace(/^\.\//, '').replace(/^\/project\/?/, '').replace(/\/+$/, ''); const parts = []; for (const s of p.split('/')) { if (s === '' || s === '.') continue; if (s === '..') parts.pop(); else parts.push(s); } return parts.join('/'); };
  const glob = (pat, paths) => { if (!/[*?[]/.test(pat)) return null; const re = new RegExp('^' + pat.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$'); return paths.filter((p) => re.test(p)).sort(B.cmpStr); };

  class Shell {
    constructor(repo, opts) {
      this.repo = repo; this.opts = opts || {};
      this.git = new Git(repo, { color: opts && opts.color !== false, tty: true });
      this.git.shell = (argv) => this.runCommand(argv[0], argv.slice(1), '');
      this.hooks = (opts && opts.hooks) || {};
    }
    setRepo(repo) { this.repo = repo; this.git = new Git(repo, { color: this.opts.color !== false, tty: true }); this.git.shell = (argv) => this.runCommand(argv[0], argv.slice(1), ''); }
    /** run a command line; returns {out, err, code, op, detail, wrote} */
    run(line) {
      const res = { out: '', err: '', code: 0, op: null, detail: null, ran: [] };
      let toks; try { toks = lex(line); } catch (e) { res.err = e.message + '\n'; res.code = 2; return res; }
      // split into pipelines separated by && || ;
      const seq = []; let cur = []; let sep = null;
      for (const t of toks) { if (t.t === 'op' && ['&&', '||', ';'].includes(t.v)) { seq.push({ sep, toks: cur }); cur = []; sep = t.v; } else cur.push(t); }
      seq.push({ sep, toks: cur });
      let last = 0;
      for (const s of seq) {
        if (s.sep === '&&' && last !== 0) continue; if (s.sep === '||' && last === 0) continue;
        if (!s.toks.length) continue;
        const r = this.runPipeline(s.toks); res.out += r.out; res.err += r.err; last = r.code; res.code = r.code; if (r.op) { res.op = r.op; res.detail = r.detail; } res.ran.push(...(r.ran || []));
      }
      return res;
    }
    runPipeline(toks) {
      // split on |, handle > and >> on the last stage
      const stages = [[]]; for (const t of toks) { if (t.t === 'op' && t.v === '|') stages.push([]); else stages[stages.length - 1].push(t); }
      let stdin = '', out = '', err = '', code = 0, op = null, detail = null; const ran = [];
      for (let k = 0; k < stages.length; k++) {
        let words = [], redirect = null;
        for (let i = 0; i < stages[k].length; i++) { const t = stages[k][i]; if (t.t === 'op' && (t.v === '>' || t.v === '>>')) { const f = stages[k][i + 1]; if (!f) return { out: '', err: 'syntax error: expected a file after ' + t.v + '\n', code: 2 }; redirect = { mode: t.v, file: f.v }; i++; } else if (t.t === 'w') words.push(t.v); }
        if (!words.length) continue;
        const r = this.runCommand(words[0], words.slice(1), stdin); err += r.err; code = r.code; if (r.op) { op = r.op; detail = r.detail; } ran.push(words[0]);
        if (redirect) { try { const p = norm(redirect.file); const prev = redirect.mode === '>>' && this.repo.work.get(p) ? B.text(this.repo.work.get(p).data) : ''; this.repo.writeFile(p, prev + r.out); this.hooks.onWrite && this.hooks.onWrite(p); } catch (e) { err += `sh: ${e.message}\n`; code = 1; } stdin = ''; }
        else if (k === stages.length - 1) out += r.out; else stdin = r.out;
      }
      return { out, err, code, op, detail, ran };
    }
    runCommand(name, args, stdin) {
      const r = this.repo, o = { out: '', err: '', code: 0, op: null, detail: null };
      const files = () => r.workPaths().filter((p) => !p.startsWith('.git/'));
      const expand = (list) => { const out = []; for (const a of list) { const g = glob(norm(a), files()); if (g) { if (!g.length) o.err += `${name}: ${a}: No such file or directory\n`; out.push(...g); } else out.push(a); } return out; };
      const read = (p) => { const f = r.work.get(norm(p)); return f ? B.text(f.data) : null; };
      try {
        switch (name) {
          case 'git': { const x = this.git.run(args); o.out = x.out; o.err = x.err; o.code = x.code; o.op = x.op; o.detail = x.detail; break; }
          case 'ls': {
            const long = args.includes('-l') || args.includes('-la') || args.includes('-al'), all = args.some((a) => /^-.*a/.test(a)); const targets = args.filter((a) => !a.startsWith('-'));
            const dir = norm(targets[0] || '.'); const prefix = dir ? dir + '/' : ''; const seen = new Map();
            for (const p of files()) { if (prefix && !p.startsWith(prefix)) continue; const rest = p.slice(prefix.length); const seg = rest.split('/')[0]; if (!all && seg.startsWith('.')) continue; if (!seen.has(seg)) seen.set(seg, rest.includes('/') ? 'dir' : p); }
            if (!seen.size && dir && r.work.has(dir)) { o.out = dir + '\n'; break; } if (!seen.size && dir && !r.workDirExists(dir)) { o.err = `ls: cannot access '${targets[0]}': No such file or directory\n`; o.code = 2; break; }
            const names = [...seen.keys()].sort((a, b) => B.cmpStr(a, b));
            o.out = long ? names.map((n) => { const v = seen.get(n); if (v === 'dir') return `drwxr-xr-x  ${n}/`; const f = r.work.get(v); return `${f.mode === O.MODE.EXEC ? '-rwxr-xr-x' : f.mode === O.MODE.LINK ? 'lrwxrwxrwx' : '-rw-r--r--'} ${String(f.data.length).padStart(6)} ${n}`; }).join('\n') + '\n' : names.map((n) => (seen.get(n) === 'dir' ? n + '/' : n)).join('  ') + (names.length ? '\n' : ''); break;
          }
          case 'cat': { const srcs = expand(args.filter((a) => !a.startsWith('-'))); if (!srcs.length && stdin) { o.out = stdin; break; } for (const a of srcs) { const t = read(a); if (t === null) { o.err += `cat: ${a}: No such file or directory\n`; o.code = 1; } else o.out += t; } break; }
          case 'echo': { let a = args.slice(); let nl = true; if (a[0] === '-n') { nl = false; a.shift(); } if (a[0] === '-e') a.shift(); o.out = a.join(' ') + (nl ? '\n' : ''); break; }
          case 'printf': { const fmt = args[0] || ''; let i = 1; o.out = fmt.replace(/%s|%d/g, () => (args[i++] ?? '')).replace(/\\n/g, '\n').replace(/\\t/g, '\t'); break; }
          case 'touch': for (const a of expand(args)) { const p = norm(a); if (!r.work.has(p)) r.writeFile(p, ''); this.hooks.onWrite && this.hooks.onWrite(p); } break;
          case 'mkdir': for (const a of args.filter((x) => !x.startsWith('-'))) { const p = norm(a); if (!p) continue; r.writeFile(p + '/.gitkeep', ''); } if (args.length) o.out = ''; break;
          case 'rm': { const rec = args.some((a) => /^-.*[rR]/.test(a)), force = args.some((a) => /^-.*f/.test(a)); for (const a of expand(args.filter((x) => !x.startsWith('-')))) { const p = norm(a); if (r.work.has(p)) r.removeFile(p); else if (r.workDirExists(p)) { if (!rec) { o.err += `rm: cannot remove '${a}': Is a directory\n`; o.code = 1; } else for (const k of [...r.work.keys()]) if (k.startsWith(p + '/')) r.removeFile(k); } else if (!force) { o.err += `rm: cannot remove '${a}': No such file or directory\n`; o.code = 1; } } break; }
          case 'mv': case 'cp': { const rest = args.filter((a) => !a.startsWith('-')); const dst = norm(rest[rest.length - 1] || ''); const srcs = expand(rest.slice(0, -1)); if (rest.length < 2) { o.err = `${name}: missing file operand\n`; o.code = 1; break; } const dstIsDir = r.workDirExists(dst) || srcs.length > 1;
            for (const a of srcs) { const p = norm(a), f = r.work.get(p); if (!f) { o.err += `${name}: cannot stat '${a}': No such file or directory\n`; o.code = 1; continue; } const to = dstIsDir ? dst + '/' + p.split('/').pop() : dst; r.forceWrite(to, f.data, f.mode); if (name === 'mv') r.removeFile(p); } break; }
          case 'chmod': { const mode = args[0]; for (const a of expand(args.slice(1))) { const f = r.work.get(norm(a)); if (!f) { o.err += `chmod: cannot access '${a}'\n`; o.code = 1; continue; } if (/^\+x$|^[0-7]*[1357][0-7]{0,2}$|^u\+x$|^a\+x$/.test(mode)) f.mode = f.mode === O.MODE.LINK ? f.mode : O.MODE.EXEC; else if (/^-x$|^a-x$|^[0-7]*[0246]$/.test(mode) || mode === '644') f.mode = O.MODE.FILE; } break; }
          case 'ln': { const rest = args.filter((a) => !a.startsWith('-')); if (!args.includes('-s') || rest.length < 2) { o.err = 'ln: only symbolic links are supported: ln -s <target> <name>\n'; o.code = 1; break; } r.writeFile(norm(rest[1]), rest[0], O.MODE.LINK); break; }
          case 'grep': { const flags = args.filter((a) => a.startsWith('-')), rest = args.filter((a) => !a.startsWith('-')); const pat = rest.shift(); if (pat === undefined) { o.err = 'usage: grep [-inqcvE] pattern [file...]\n'; o.code = 2; break; }
            let re; try { re = new RegExp(flags.some((f) => f.includes('F')) ? pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pat, flags.some((f) => f.includes('i')) ? 'i' : ''); } catch (e) { o.err = 'grep: invalid pattern\n'; o.code = 2; break; }
            const inv = flags.some((f) => f.includes('v')), num = flags.some((f) => f.includes('n')), quiet = flags.some((f) => f.includes('q')), count = flags.some((f) => f.includes('c')), multi = rest.length > 1 || flags.some((f) => f.includes('r'));
            const srcs = rest.length ? expand(rest) : null; let hit = false;
            const scan = (text, label) => { const ls = text.split('\n'); if (ls[ls.length - 1] === '') ls.pop(); let n = 0; ls.forEach((l, i) => { if (re.test(l) !== inv) { n++; hit = true; if (!quiet && !count) o.out += (multi && label ? label + ':' : '') + (num ? (i + 1) + ':' : '') + l + '\n'; } }); if (count && !quiet) o.out += (multi && label ? label + ':' : '') + n + '\n'; };
            if (!srcs) scan(stdin, ''); else for (const a of (flags.some((f) => f.includes('r')) && !srcs.length ? files() : srcs)) { const t = read(a); if (t === null) { o.err += `grep: ${a}: No such file or directory\n`; o.code = 2; } else scan(t, norm(a)); }
            if (!hit && !o.code) o.code = 1; break; }
          case 'sed': { let inplace = false, expr = null; const files2 = []; for (const a of args) { if (a === '-i') inplace = true; else if (a === '-e') continue; else if (expr === null && a[0] !== '-') expr = a; else if (a[0] !== '-') files2.push(a); }
            const m = /^s(.)(.*?)\1(.*?)\1([gi]*)$/.exec(expr || ''); if (!m) { o.err = 'sed: only s/old/new/[gi] is supported\n'; o.code = 1; break; } const re = new RegExp(m[2], (m[4].includes('g') ? 'g' : '') + (m[4].includes('i') ? 'i' : ''));
            const sub = (t) => t.split('\n').map((l) => l.replace(re, m[3])).join('\n');
            if (!files2.length) { o.out = sub(stdin); break; } for (const f of expand(files2)) { const t = read(f); if (t === null) { o.err += `sed: can't read ${f}: No such file or directory\n`; o.code = 2; continue; } if (inplace) { r.writeFile(norm(f), sub(t)); this.hooks.onWrite && this.hooks.onWrite(norm(f)); } else o.out += sub(t); } break; }
          case 'seq': { const n = args.map(Number); const [a, b] = n.length === 1 ? [1, n[0]] : [n[0], n[1]]; const out = []; for (let i = a; i <= b; i++) out.push(i); o.out = out.join('\n') + (out.length ? '\n' : ''); break; }
          case 'wc': { const t = args.filter((a) => !a.startsWith('-')).length ? expand(args.filter((a) => !a.startsWith('-'))).map(read).join('') : stdin; const n = t === '' ? 0 : t.split('\n').length - (t.endsWith('\n') ? 1 : 0); o.out = args.includes('-l') ? n + '\n' : `${n} ${t.split(/\s+/).filter(Boolean).length} ${B.utf8(t).length}\n`; break; }
          case 'head': case 'tail': { let n = 10; const rest = []; for (let i = 0; i < args.length; i++) { if (args[i] === '-n') n = +args[++i]; else if (/^-\d+$/.test(args[i])) n = +args[i].slice(1); else rest.push(args[i]); } const t = rest.length ? read(rest[0]) : stdin; if (t === null) { o.err = `${name}: ${rest[0]}: No such file or directory\n`; o.code = 1; break; } const ls = t.split('\n'); if (ls[ls.length - 1] === '') ls.pop(); o.out = (name === 'head' ? ls.slice(0, n) : ls.slice(-n)).join('\n') + (ls.length ? '\n' : ''); break; }
          case 'sort': { const t = args.filter((a) => !a.startsWith('-')).length ? read(args.find((a) => !a.startsWith('-'))) : stdin; const ls = (t || '').split('\n'); if (ls[ls.length - 1] === '') ls.pop(); ls.sort(B.cmpStr); if (args.includes('-r')) ls.reverse(); o.out = ls.join('\n') + (ls.length ? '\n' : ''); break; }
          case 'pwd': o.out = '/project\n'; break;
          case 'whoami': o.out = (r.config.get('user.name') || 'you') + '\n'; break;
          case 'date': o.out = new Date().toUTCString() + '\n'; break;
          case 'true': break; case 'false': o.code = 1; break;
          case 'test': case '[': { const a = args.filter((x) => x !== ']'); const p = norm(a[1] || ''); o.code = (a[0] === '-f' && r.work.has(p)) || (a[0] === '-d' && r.workDirExists(p)) || (a[0] === '-e' && (r.work.has(p) || r.workDirExists(p))) ? 0 : 1; break; }
          case 'edit': case 'open': case 'vim': case 'nano': { if (!args[0]) { o.err = `${name}: which file?\n`; o.code = 1; break; } const p = norm(args[0]); if (!r.work.has(p)) r.writeFile(p, ''); this.hooks.onEdit && this.hooks.onEdit(p); o.out = `opening ${p} in the editor panel\n`; break; }
          case 'cd': { o.out = ''; if (args[0] && args[0] !== '.' && args[0] !== '/project' && args[0] !== '~') { o.err = 'cd: this terminal always works in /project (the repository root)\n'; o.code = 1; } break; }
          case 'clear': this.hooks.onClear && this.hooks.onClear(); break;
          case 'tutorial': this.hooks.onTutorial && this.hooks.onTutorial(args[0]); break;
          case 'demo': this.hooks.onDemo && this.hooks.onDemo(args[0]); break;
          case 'export': this.hooks.onExport && this.hooks.onExport(); o.out = 'exporting chronicle.tar (a work tree with a real .git directory)\n'; break;
          case 'import': this.hooks.onImport && this.hooks.onImport(); break;
          case 'help': o.out = Git.HELP + '\n'; break;
          case 'exit': o.err = 'There is nowhere to go: this is a browser tab.\n'; break;
          default: o.err = `${name}: command not found. Try 'help'.\n`; o.code = 127;
        }
      } catch (e) { o.err += `${name}: ${e.message}\n`; o.code = 1; }
      return o;
    }

    // ---------------------------------------------------------------- tab completion
    complete(line) {
      const r = this.repo; const m = /^(.*?)([^\s]*)$/.exec(line), head = m[1], word = m[2];
      const toks = head.trim().split(/\s+/).filter(Boolean);
      const gitCmds = ['add', 'bisect', 'blame', 'branch', 'checkout', 'cherry-pick', 'clean', 'commit', 'config', 'describe', 'diff', 'fsck', 'gc', 'grep', 'init', 'log', 'ls-files', 'ls-tree', 'merge', 'merge-base', 'mv', 'rebase', 'reflog', 'repack', 'reset', 'restore', 'rev-list', 'rev-parse', 'revert', 'rm', 'show', 'stash', 'status', 'switch', 'tag', 'cat-file', 'hash-object', 'count-objects', 'verify-pack', 'write-tree', 'commit-tree', 'update-ref', 'symbolic-ref', 'show-ref', 'for-each-ref', 'shortlog'];
      const shellCmds = ['git', 'ls', 'cat', 'echo', 'touch', 'rm', 'mv', 'cp', 'mkdir', 'chmod', 'ln', 'grep', 'sed', 'seq', 'wc', 'head', 'tail', 'sort', 'edit', 'clear', 'help', 'tutorial', 'demo', 'export', 'import', 'pwd'];
      const refs = () => [...r.listRefs('refs/heads/').map(([k]) => k.slice(11)), ...r.listRefs('refs/tags/').map(([k]) => k.slice(10)), 'HEAD', 'HEAD~1', 'HEAD~2', 'ORIG_HEAD'];
      const paths = () => { const set = new Set(); for (const p of r.workPaths()) { if (p.startsWith('.git/')) continue; const parts = p.split('/'); for (let i = 1; i <= parts.length; i++) set.add(parts.slice(0, i).join('/') + (i < parts.length ? '/' : '')); } for (const p of r.index.paths()) { const parts = p.split('/'); for (let i = 1; i <= parts.length; i++) set.add(parts.slice(0, i).join('/') + (i < parts.length ? '/' : '')); } return [...set]; };
      const opts = { commit: ['-m', '-am', '-a', '--amend', '--no-edit', '--allow-empty'], log: ['--oneline', '--graph', '--decorate', '--all', '--stat', '-p', '-n', '--first-parent', '--author='], diff: ['--cached', '--stat', '--name-only', '--name-status', '--patience', '--histogram'], reset: ['--soft', '--mixed', '--hard'], merge: ['--no-ff', '--ff-only', '--squash', '--abort', '--continue', '--no-edit'], rebase: ['--onto', '--abort', '--continue', '--skip'], branch: ['-d', '-D', '-m', '-a', '-v'], switch: ['-c', '--detach'], checkout: ['-b', '--detach', '--ours', '--theirs'], stash: ['push', 'pop', 'apply', 'list', 'drop', 'show', '-u'], bisect: ['start', 'good', 'bad', 'reset', 'run', 'log', 'skip'], tag: ['-a', '-m', '-d'], 'cherry-pick': ['--continue', '--abort', '-x'], gc: ['--aggressive', '--prune=now'], restore: ['--staged', '--source='], add: ['-A', '-u', '.'], status: ['-s', '-b', '--porcelain'] };
      let cands = [];
      if (toks.length === 0) cands = shellCmds;
      else if (toks[0] === 'git' && toks.length === 1) cands = gitCmds;
      else if (toks[0] === 'git') { const sub = toks[1]; if (word.startsWith('-')) cands = opts[sub] || []; else { cands = [...(opts[sub] || []).filter((o) => !o.startsWith('-')), ...(['add', 'rm', 'mv', 'restore', 'blame', 'diff', 'checkout', 'show', 'log', 'cat-file', 'ls-files'].includes(sub) ? paths() : []), ...(['switch', 'checkout', 'merge', 'rebase', 'branch', 'reset', 'cherry-pick', 'revert', 'show', 'diff', 'log', 'tag', 'bisect', 'blame', 'describe', 'rev-parse', 'rev-list', 'cat-file', 'stash', 'restore'].includes(sub) ? refs() : []), ...(sub === 'stash' ? [] : [])]; if (opts[sub] && word.startsWith('-')) cands = opts[sub]; } }
      else cands = paths().concat(toks[0] === 'chmod' ? ['+x'] : []);
      const uniq = [...new Set(cands)].filter((c) => c.startsWith(word) && c !== word).sort();
      return { head, word, candidates: uniq };
    }
  }
  return { Shell, lex, norm };
});
