// Randomised workflow fuzz: the same command sequence runs in real git and in Chronicle (identical identities and dates, so even commit ids
// must agree). After EVERY step we compare: success vs failure, HEAD commit id and tree id, `status --porcelain`, the branch list and the
// contents of the whole work tree. A sequence stops at its first mismatch; the known deliberate divergences (none are hit by the generator) are listed in README.md.
// usage: node fuzz.test.mjs [sequences=60] [steps=24] [seed=1] [--verbose]
import fs from 'node:fs';
import path from 'node:path';
import { js, counter, rng, tmpdir, rmrf, gitAsync, pool, CONC, requireGit } from './lib.mjs';
requireGit();
const B = js('bytes'), R = js('repo'), C = js('commands'); js('ops');
const [nSeq, nSteps, seed0] = [+(process.argv[2] || 60), +(process.argv[3] || 24), +(process.argv[4] || 1)];
const verbose = process.argv.includes('--verbose');
const t = counter('fuzz');

const FILES = ['a.txt', 'b.txt', 'c/d.txt', 'c/e.txt', 'f.md', 'g/h/i.txt', 'j.js'];
const VOCAB = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'lambda', 'mu'];

async function runSequence(seq) {
  const r = rng(seed0 * 100003 + seq);
  const dir = tmpdir('chron-fz');
  const engine = new R.Repo({ name: 'Test', email: 'test@example.invalid' }); const g = new C.Git(engine, { tty: false });
  engine.setConfig('status.renames', 'false'); // real git runs with -c status.renames=false below; we only detect exact renames, so compare without
  let ts = 1700000000 + seq * 100000;
  const envFor = () => ({ GIT_AUTHOR_DATE: `${ts} +0000`, GIT_COMMITTER_DATE: `${ts} +0000`, GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no' });
  const real = (argv) => gitAsync(dir, ['-c', 'status.renames=false', '-c', 'diff.renames=false', '-c', 'core.fileMode=false', '-c', 'merge.conflictStyle=merge', ...argv], { env: envFor() });
  await gitAsync(dir, ['init', '-q']);
  const lines = new Map(); // file -> array of lines (shadow model used only to generate content)
  const mismatches = []; const log = [];
  const writeBoth = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); engine.writeFile(rel, text); };
  const rmBoth = (rel) => { try { fs.unlinkSync(path.join(dir, rel)); } catch {} engine.removeFile(rel); for (let d = path.dirname(rel); d && d !== '.'; d = path.dirname(d)) { try { fs.rmdirSync(path.join(dir, d)); } catch { break; } } }; // empty directories do not exist in a work tree model: remove them in the real one too
  const readReal = () => { const m = new Map(); const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === '.git' && !rel) continue; const p = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) walk(path.join(d, e.name), p); else m.set(p, fs.readFileSync(path.join(d, e.name))); } }; walk(dir, ''); return m; };
  const randLines = (n) => Array.from({ length: n }, () => r.pick(VOCAB) + (r.bool(0.3) ? ' ' + r.int(5) : ''));
  const branches = () => engine.listRefs('refs/heads/').map(([k]) => k.slice(11));
  const commits = () => { const out = []; for (const [, v] of engine.refs) if (engine.isCommit(v)) out.push(v); return out; };

  async function step(i) {
    ts += 60; engine.env = envFor();
    const have = branches(), head = engine.headId(), cmds = [];
    const k = r.int(100);
    // choose an action
    if (k < 22) { // modify / create / delete a file (not a git command)
      const f = r.pick(FILES), op = r.int(5), cur = engine.work.get(f);
      if (op === 4 && cur) { rmBoth(f); return { desc: 'rm file ' + f, files: true }; }
      let ls = cur ? B.text(cur.data).split('\n').filter((x, j, a) => !(j === a.length - 1 && x === '')) : randLines(3 + r.int(4));
      if (op === 0) ls.push(...randLines(1 + r.int(2))); else if (op === 1 && ls.length) ls[r.int(ls.length)] = r.pick(VOCAB) + ' edited ' + i; else if (op === 2 && ls.length > 1) ls.splice(r.int(ls.length), 1); else ls.splice(r.int(ls.length + 1), 0, ...randLines(1));
      writeBoth(f, ls.join('\n') + (r.bool(0.9) ? '\n' : '')); return { desc: 'write ' + f, files: true };
    }
    if (k < 32) cmds.push(r.pick(['add .', 'add -A', `add ${r.pick(FILES)}`, 'add -u', `add c`, `add '*.txt'`]));
    else if (k < 47) cmds.push(r.pick([`commit -m "m${i}"`, `commit -am "m${i}"`, `commit -m "m${i}" --allow-empty`, `commit --amend -m "amended ${i}"`, `commit --amend --no-edit`]));
    else if (k < 52) cmds.push(r.pick([`branch b${r.int(4)}`, `switch -c n${r.int(4)}`, `checkout -b n${r.int(4)}`, `branch -D ${have.length ? r.pick(have) : 'zz'}`, `branch b${r.int(4)} ${head ? 'HEAD~' + r.int(3) : 'HEAD'}`]));
    else if (k < 60) cmds.push(have.length ? r.pick([`switch ${r.pick(have)}`, `checkout ${r.pick(have)}`, `switch ${r.pick(have)}`, `checkout ${r.pick(have)}`, `checkout --detach ${head ? head.slice(0, 8) : 'HEAD'}`, `switch -`]) : 'switch main');
    else if (k < 68) cmds.push(have.length ? `merge --no-edit ${r.pick(have)}` : 'merge --no-edit zz', r.bool(0.2) ? '' : '');
    else if (k < 72) cmds.push(have.length ? `merge --no-ff --no-edit ${r.pick(have)}` : 'merge x');
    else if (k < 78) cmds.push(have.length ? `rebase ${r.pick(have)}` : 'rebase main');
    else if (k < 83) cmds.push(commits().length ? `cherry-pick ${r.pick(commits())}` : 'cherry-pick HEAD');
    else if (k < 87) cmds.push(r.pick(['reset --soft HEAD~1', 'reset HEAD~1', 'reset --hard HEAD~1', 'reset --hard', 'reset', `reset ${r.pick(FILES)}`, 'reset --hard HEAD~2', 'reset --mixed HEAD~1']));
    else if (k < 91) cmds.push(r.pick(['stash', 'stash', 'stash pop', 'stash -u', 'stash apply', 'stash drop']));
    else if (k < 93) cmds.push(r.pick([`tag t${r.int(5)}`, `tag -a -m "tag ${i}" a${r.int(4)}`, `tag -d t${r.int(5)}`]));
    else if (k < 95) cmds.push(r.pick([`rm ${r.pick(FILES)}`, `rm --cached ${r.pick(FILES)}`, `rm -f ${r.pick(FILES)}`, `mv ${r.pick(FILES)} moved${i}.txt`]));
    else if (k < 97) cmds.push(r.pick([`restore --staged ${r.pick(FILES)}`, `restore ${r.pick(FILES)}`, `checkout -- ${r.pick(FILES)}`, 'restore .']));
    else cmds.push(commits().length ? `revert --no-edit ${r.pick(commits())}` : 'revert HEAD');
    return { desc: cmds.filter(Boolean).join(' && '), cmd: cmds.filter(Boolean)[0] };
  }

  const compare = async (i, desc, rc, mc) => {
    const diffs = [];
    if ((rc === 0) !== (mc === 0)) diffs.push(`exit: git ${rc}, ours ${mc}`);
    const rh = await real(['rev-parse', '-q', '--verify', 'HEAD']), mh = engine.headId();
    if ((rh.text.trim() || null) !== mh) diffs.push(`HEAD: git ${rh.text.trim().slice(0, 8)}, ours ${mh && mh.slice(0, 8)}`);
    const rt = await real(['rev-parse', '-q', '--verify', 'HEAD^{tree}']); const mt = mh ? engine.readCommit(mh).tree : null; if ((rt.text.trim() || null) !== mt) diffs.push(`HEAD tree: git ${rt.text.trim().slice(0, 8)}, ours ${mt && mt.slice(0, 8)}`);
    const rs = await real(['status', '--porcelain']); const ms = g.run('status --porcelain').out; if (rs.text !== ms) diffs.push(`status:\n--git--\n${rs.text}--ours--\n${ms}`);
    const rb = (await real(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags'])).text, mb = engine.listRefs().filter(([k]) => /^refs\/(heads|tags)\//.test(k)).map(([k, v]) => `${k} ${v}`).join('\n') + (engine.refs.size ? '\n' : ''); if (rb.trim() !== mb.trim() && (rb.trim() || mb.trim())) diffs.push(`refs:\n--git--\n${rb}--ours--\n${mb}`);
    const rw = readReal(), mw = engine.work; let wd = [];
    for (const [p, d] of rw) { const m = mw.get(p); if (!m) wd.push('only in git: ' + p); else if (Buffer.compare(d, Buffer.from(m.data)) !== 0) wd.push('content differs: ' + p); }
    for (const p of mw.keys()) if (!rw.has(p)) wd.push('only ours: ' + p);
    if (wd.length) diffs.push('worktree: ' + wd.slice(0, 4).join('; '));
    return diffs;
  };

  let steps = 0, ok = 0, bad = 0;
  for (let i = 0; i < nSteps; i++) {
    const s = await step(i); steps++;
    let rc = 0, mc = 0; let desc = s.desc;
    if (!s.files) {
      const parts = desc.split(' && ');
      for (const cmd of parts) {
        const argv = C.tokenize(cmd); const gr = await real(argv); rc = gr.code; const mr = g.run(cmd); mc = mr.code; log.push(`${i}: ${cmd} -> git ${rc} ours ${mc}` + (verbose && rc !== mc || verbose && /revert|cherry/.test(cmd) ? `\n         git: ${(gr.text + gr.etext).trim().replace(/\n/g, ' | ').slice(0, 260)}\n         ours: ${(mr.out + mr.err).trim().replace(/\n/g, ' | ').slice(0, 260)}` : ''));
        // some tools write to the work tree via real git's editor-less flows; nothing more to do
      }
      // a conflicted state: half the time resolve (take ours), otherwise abort, so the sequence can go on
      const inProg = engine.state.merge || engine.state.rebase || engine.state.cherryPick || engine.state.revert;
      const gitStatus = (await real(['status', '--porcelain'])).text; const conflicted = /^(UU|AA|DU|UD|AU|UA|DD) /m.test(gitStatus);
      if (conflicted || inProg) {
        const resolve = r.bool(0.5);
        const kind = engine.state.rebase ? 'rebase' : engine.state.merge ? 'merge' : engine.state.cherryPick ? 'cherry-pick' : engine.state.revert ? 'revert' : null;
        const cmdsFix = resolve ? ['checkout --ours .', 'add -A', kind === 'merge' ? 'commit --no-edit' : kind ? `${kind} --continue` : 'status'] : [kind ? `${kind} --abort` : 'reset --hard'];
        const pre = await compare(i, desc, rc, mc);
        if (pre.length) { bad++; mismatches.push({ seq, i, desc, diffs: pre, log: log.slice() }); break; }
        for (const cmd of cmdsFix) { ts += 1; engine.env = envFor(); const gr = await real(C.tokenize(cmd)); const mr = g.run(cmd); rc = gr.code; mc = mr.code; desc += ` && ${cmd}`; log.push(`${i}: [fix] ${cmd} -> git ${rc} ours ${mc}` + (verbose ? `\n         git: ${(gr.text + gr.etext).trim().replace(/\n/g, ' | ').slice(0, 200)}\n         ours: ${(mr.out + mr.err).trim().replace(/\n/g, ' | ').slice(0, 200)}` : '')); }
      }
    }
    const diffs = await compare(i, desc, rc, mc);
    if (diffs.length && verbose) { const extra = await real(['log', '--graph', '--oneline', '--all', '--name-status', '-8']); diffs.push('git status:\n' + (await real(['status'])).text + 'ours status:\n' + g.run('status').out + 'git history:\n' + extra.text + (await real(['ls-files', '-s'])).text); }
    if (diffs.length) { bad++; mismatches.push({ seq, i, desc, diffs, log: log.slice() }); break; }
    ok++;
  }
  rmrf(dir);
  return { steps, ok, bad, mismatches };
}

const onlySeq = process.argv.find((a) => a.startsWith('--seq='));
const seqs = onlySeq ? [+onlySeq.slice(6)] : Array.from({ length: nSeq }, (_, i) => i);
const res = await pool(seqs, CONC, runSequence);
let steps = 0, ok = 0; const mism = [];
for (const x of res) { steps += x.steps; ok += x.ok; mism.push(...x.mismatches); }
for (const m of mism.slice(0, verbose ? 40 : 8)) console.log(`MISMATCH seq ${m.seq} step ${m.i}: ${m.desc}\n   ${m.diffs.join('\n   ').slice(0, 700)}` + (verbose ? '\n   log:\n     ' + m.log.slice(-10).join('\n     ') : ''));
const byKind = {}; for (const m of mism) { const k = m.desc.split(' ')[0] + (m.desc.includes('&&') ? '+fix' : ''); byKind[k] = (byKind[k] || 0) + 1; }
console.log(`fuzz: ${nSeq} sequences, ${steps} steps compared (each step: exit status, HEAD id, HEAD tree, status --porcelain, refs, work tree), ${mism.length} sequences stopped on a mismatch`);
if (mism.length) console.log('mismatching steps by command:', JSON.stringify(byKind));
t.check(mism.length === 0, 'no mismatches');
t.done();
