// Branch merges vs real git (ort): random branchy histories including criss-cross merges (several merge bases).
// Clean merges: identical result trees (and even commit ids). Conflicted merges: identical set of unmerged paths, identical index stages and
// identical work-tree files (conflict markers included: git merge uses the "zealous" level and labels HEAD / branch name).
import fs from 'node:fs';
import path from 'node:path';
import { js, counter, rng, tmpdir, rmrf, gitAsync, pool, CONC, requireGit } from './lib.mjs';
requireGit();
const B = js('bytes'), R = js('repo'), C = js('commands'); js('ops');
const N = +(process.argv[2] || 120);
const t = counter('ortmerge');

async function oneHistory(seed) {
  const r = rng(seed * 7919 + 13), dir = tmpdir('chron-om'); let ts = 1700000000 + seed * 1000;
  const engine = new R.Repo({ name: 'Test', email: 'test@example.invalid' }), g = new C.Git(engine, { tty: false });
  const envFor = () => ({ GIT_AUTHOR_DATE: `${ts} +0000`, GIT_COMMITTER_DATE: `${ts} +0000` });
  const real = (argv) => gitAsync(dir, ['-c', 'merge.conflictStyle=merge', '-c', 'core.fileMode=false', ...argv], { env: envFor() });
  const both = async (cmd) => {
    ts += 60; engine.env = envFor(); const a = await real(C.tokenize(cmd)); const b = g.run(cmd);
    if (process.env.DBG2) { const rt = (await real(['rev-parse', '-q', '--verify', 'HEAD^{tree}'])).text.trim(), mt = engine.headId() ? engine.readCommit(engine.headId()).tree : ''; const rs = (await real(['status', '--porcelain'])).text, ms = g.run('status --porcelain').out; console.log(`[${cmd}] git ${a.code} ours ${b.code} ${b.code ? JSON.stringify(b.err.slice(0, 90)) : ""} tree ${rt === mt ? 'same' : 'DIFF ' + rt.slice(0, 7) + ' ' + mt.slice(0, 7)} status ${rs === ms ? 'same' : 'DIFF\n' + rs + '--\n' + ms}`); }
    return { a, b };
  };
  const wr = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); engine.writeFile(f, s); };
  await gitAsync(dir, ['init', '-q']);
  const files = ['a.txt', 'b.txt', 'c/d.txt', 'e.md'];
  const model = new Map(); const mk = (f) => Array.from({ length: 12 + r.int(20) }, (_, i) => `${f.split('.')[0]} line ${i} ${'xyz'[r.int(3)]}`);
  const flush = (f) => wr(f, model.get(f).join('\n') + '\n');
  for (const f of files) { model.set(f, mk(f)); flush(f); }
  await both('add -A'); await both('commit -m base');
  const editRandom = () => { const f = r.pick(files); if (!model.has(f)) { model.set(f, mk(f)); flush(f); return f; } const ls = model.get(f); const op = r.int(4), at = r.int(ls.length);
    if (op === 0) ls[at] = ls[at] + ' E' + r.int(9); else if (op === 1) ls.splice(at, 0, 'ins ' + r.int(99)); else if (op === 2 && ls.length > 5) ls.splice(at, 1 + r.int(2)); else ls.splice(at, 0, 'ins ' + r.int(99), 'ins ' + r.int(99)); flush(f); return f; };
  const work = async (br, n) => { await both('switch ' + br); for (let i = 0; i < n; i++) { for (let k = 0; k < 1 + r.int(2); k++) editRandom(); await both('add -A'); await both(`commit -m "${br} c${ts}"`); } };
  // models are per-branch in reality; re-read from the engine after switching so edits apply to what is checked out
  const reload = () => { for (const f of files) { const w = engine.work.get(f); if (w) model.set(f, B.text(w.data).split('\n').filter((x, i, a) => !(i === a.length - 1 && x === ''))); else model.delete(f); } };
  await both('branch x'); await both('branch y');
  const results = []; let steps = 0;
  const compareState = async (label) => {
    steps++; const out = [];
    const rh = (await real(['rev-parse', '-q', '--verify', 'HEAD'])).text.trim(), mh = engine.headId();
    if (rh !== mh) { const rt = (await real(['rev-parse', 'HEAD^{tree}'])).text.trim(); const mt = mh && engine.readCommit(mh).tree; if (rt !== mt) out.push(`${label}: HEAD tree git ${rt.slice(0, 7)} vs ours ${mt && mt.slice(0, 7)}`); else out.push(`${label}: same tree, different commit id`); }
    const ru = (await real(['ls-files', '-u'])).text, mu = g.run('ls-files -u').out; if (ru !== mu) out.push(`${label}: unmerged index entries differ\n--git--\n${ru}--ours--\n${mu}`);
    const rs = (await real(['status', '--porcelain'])).text, ms = g.run('status --porcelain').out; if (rs !== ms) out.push(`${label}: status differs\n${rs}--\n${ms}`);
    for (const f of files) { const p = path.join(dir, f); const rf = fs.existsSync(p) ? fs.readFileSync(p) : null, mf = engine.work.get(f); if ((rf === null) !== !mf || (rf && Buffer.compare(rf, Buffer.from(mf.data)) !== 0)) out.push(`${label}: work tree file ${f} differs`); }
    return out;
  };
  const bad = [];
  const tryMerge = async (target, other, label) => {
    await both('switch ' + target); reload();
    if (process.env.DBG) { const gb = (await real(['merge-base', '--all', target, other])).text.trim().split('\n'), mb = g.run(['merge-base', '--all', target, other]).out.trim().split('\n'); console.log(label, 'merge bases: git', gb.map((x) => x.slice(0, 7)).join(','), 'ours', mb.map((x) => x.slice(0, 7)).join(',')); }
    const { a, b } = await both(`merge --no-edit ${other}`);
    if (process.env.DBG && a.code !== 0) { for (const k of [1, 2, 3]) fs.writeFileSync(`C:/Apps/Claude Code Showcase/_scratch/chron/om-stage${k}.txt`, (await real(['show', `:${k}:c/d.txt`])).out); }
    if (process.env.DBG && a.code !== 0 && false) { console.log('GIT stage-1 c/d.txt:\n' + (await real(['show', ':1:c/d.txt'])).text + '\nGIT ours :2:\n' + (await real(['show', ':2:c/d.txt'])).text + '\nGIT theirs :3:\n' + (await real(['show', ':3:c/d.txt'])).text); }
    if ((a.code === 0) !== (b.code === 0)) bad.push(`${label}: exit git ${a.code} ours ${b.code}\n${a.text}${a.etext} /// ${b.out}${b.err}`);
    const d = await compareState(label); bad.push(...d);
    const conflicted = a.code !== 0 && /CONFLICT/.test(a.text);
    results.push({ conflicted, clean: a.code === 0 });
    if (conflicted) { const ab = await both('merge --abort'); bad.push(...(await compareState(label + ' after abort'))); }
  };
  await work('x', 1 + r.int(3)); reload(); await work('y', 1 + r.int(3)); reload();
  const crissCross = r.bool(0.5);
  if (crissCross) {
    const xTip = engine.refs.get('refs/heads/x'), yTip = engine.refs.get('refs/heads/y');
    await both('switch x'); await both(`merge --no-edit ${yTip}`); if (g.exit && engine.state.merge) { await both('checkout --ours .'); await both('add -A'); await both('commit --no-edit'); }
    await both('switch y'); await both(`merge --no-edit ${xTip}`); if (engine.state.merge) { await both('checkout --ours .'); await both('add -A'); await both('commit --no-edit'); }
    reload(); await work('x', 1 + r.int(2)); reload(); await work('y', 1 + r.int(2)); reload();
  }
  await tryMerge('x', 'y', crissCross ? 'criss-cross merge' : 'merge');
  if (engine.state.merge) { await both('merge --abort'); }
  await both('switch y'); reload(); await tryMerge('y', 'x', 'reverse merge');
  rmrf(dir);
  return { bad, results, steps, crissCross, bases: 0 };
}
const res = await pool(process.env.ONLY ? [+process.env.ONLY - 1] : Array.from({ length: N }, (_, i) => i), CONC, (i) => oneHistory(i + 1).catch((e) => ({ bad: ['exception: ' + e.stack], results: [], steps: 0 })));
let clean = 0, conflicted = 0, cc = 0, steps = 0, bads = 0;
for (const [i, x] of res.entries()) { steps += x.steps; if (x.crissCross) cc++; for (const m of x.results) { if (m.clean) clean++; else if (m.conflicted) conflicted++; } for (const b of x.bad) { bads++; t.check(false, `history ${i + 1}`, b); } }
t.check(clean > 100 && conflicted > 50, `generator covers both outcomes (${clean} clean, ${conflicted} conflicted merges)`);
t.note(`ort merges: ${N} random histories (${cc} with criss-cross merge bases), ${clean} clean merges and ${conflicted} conflicted merges compared; ${steps} state comparisons (result tree, commit id, unmerged paths and stages, status, work tree incl. conflict markers), ${bads} mismatches`);
t.done();
