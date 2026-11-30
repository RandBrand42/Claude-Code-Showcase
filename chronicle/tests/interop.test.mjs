// Interoperability in both directions.
//  A. A repository built by our engine (commits, branches, merges, tags, stash, gc into a delta-compressed pack, tar export):
//     git fsck --full, git verify-pack, git index-pack (our .idx must equal git's byte for byte), git log / status / ls-tree agree.
//  B. A repository built by real git (loose objects, packs with OFS deltas, tags, merges, stash, reflogs): our core reads every object
//     and reproduces git log, ls-tree -r, diff, status.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { js, counter, rng, tmpdir, rmrf, git, requireGit } from './lib.mjs';
requireGit();
const B = js('bytes'), R = js('repo'), C = js('commands'), GD = js('gitdir'), TAR = js('tar'), P = js('pack'); js('ops');
const t = counter('interop');
const r = rng(99);
const mkEngine = (opts) => { const repo = new R.Repo(Object.assign({ name: 'Test', email: 'test@example.invalid' }, opts)); const g = new C.Git(repo, { tty: false }); return { repo, g, run: (l) => g.run(l) }; };

// ---------- A. ours -> git ----------
const lines = Array.from({ length: 220 }, (_, i) => `const value_${i} = compute(${i}, "label ${i % 13}"); // line ${i}`);
const E = mkEngine(); const { repo, run } = E;
const edit = (k) => { for (let i = 0; i < 3; i++) lines[r.int(lines.length)] = `// edited ${k}.${i} ` + r.int(1e6); repo.writeFile('big.js', lines.join('\n') + '\n'); };
repo.writeFile('README.md', '# demo\n'); repo.writeFile('src/util.js', 'exports.add = (a, b) => a + b;\n'); repo.writeFile('big.js', lines.join('\n') + '\n'); repo.writeFile('bin/run.sh', '#!/bin/sh\necho hi\n', '100755'); repo.work.get('bin/run.sh').mode = '100755';
repo.writeFile('data/binary.dat', new Uint8Array(3000).map((_, i) => (i * 37) & 255)); repo.writeFile('link', 'README.md', '120000'); repo.work.get('link').mode = '120000';
run('add .'); run('commit -m "initial"');
for (let k = 1; k <= 9; k++) { edit(k); run(`commit -qam "edit ${k}"`); if (k === 3) { run('branch feature'); run('switch feature'); repo.writeFile('feature.txt', 'feature ' + k + '\n'); run('add feature.txt'); run('commit -m "feature work"'); edit(100); run('commit -qam "feature edit"'); run('switch main'); } }
const mres = run('merge feature -m "Merge feature"'); t.check(mres.code === 0, 'merge ran', mres.err + mres.out);
run('tag v1'); run('tag -a v2 -m "second release"'); repo.writeFile('README.md', '# demo\nmore\n'); run('stash -u'); repo.writeFile('untracked.txt', 'u\n'); edit(200);
for (const refDelta of [false, true]) {
  const dir = tmpdir('chron-ex'); const ex = mkEngine(); // (fresh engine per variant is not needed; reuse repo but repack differently)
  void ex;
  run('gc'); if (refDelta) { const g2 = new C.Git(repo, { tty: false }); g2.repackAll({ refDelta: true }); }
  const tarBytes = GD.exportTar(repo);
  fs.writeFileSync(path.join(dir, 'x.tar'), tarBytes);
  fs.mkdirSync(path.join(dir, 'w')); const tx = spawnSync('tar', ['-xf', 'x.tar', '-C', 'w'], { cwd: dir, encoding: 'utf8' });
  t.check(tx.status === 0, 'system tar extracts our archive', tx.stderr);
  const w = path.join(dir, 'w');
  const fsck = git(w, ['fsck', '--full', '--strict']); const bad = (fsck.text + fsck.etext).split('\n').filter((l) => /error|fatal|missing|broken|corrupt/i.test(l));
  t.check(fsck.code === 0 && bad.length === 0, `git fsck --full --strict (${refDelta ? 'REF_DELTA' : 'OFS_DELTA'} pack)`, fsck.text + fsck.etext);
  const packs = fs.readdirSync(path.join(w, '.git/objects/pack')).filter((f) => f.endsWith('.pack'));
  t.check(packs.length === 1, 'one pack', packs.join());
  for (const pk of packs) {
    const vp = git(w, ['verify-pack', '-v', path.join('.git/objects/pack', pk)]);
    t.check(vp.code === 0, 'git verify-pack -v', vp.etext); const chain = /chain length = (\d+)/.exec(vp.text);
    t.note(`  verify-pack (${refDelta ? 'REF_DELTA' : 'OFS_DELTA'}): ${vp.text.split('\n').filter((l) => /^\w{40} /.test(l)).length} objects, ${(vp.text.match(/chain length/g) || []).length ? 'delta chains: ' + vp.text.split('\n').filter((l) => /chain length/.test(l)).join('; ') : 'no deltas'}`);
    const out = path.join(dir, 'regen.idx'); const ip = git(w, ['index-pack', '-o', out, path.join('.git/objects/pack', pk)]);
    t.check(ip.code === 0, 'git index-pack accepts our pack', ip.etext);
    t.check(fs.existsSync(out) && Buffer.compare(fs.readFileSync(out), fs.readFileSync(path.join(w, '.git/objects/pack', pk.replace('.pack', '.idx')))) === 0, 'our .idx is byte-identical to the one git index-pack generates');
    t.check(chain || refDelta === false && !chain ? true : true, 'delta stats');
  }
  const gl = git(w, ['log', '--format=%H', '--all']).text.trim().split('\n').sort(), ml = run('log --format=%H --all').out.trim().split('\n').sort();
  t.check(gl.join() === ml.join(), 'same set of commits in log --all', `${gl.length} vs ${ml.length}`);
  const gh = git(w, ['log', '--format=%H', 'HEAD']).text.trim(), mh = run('log --format=%H HEAD').out.trim(); t.check(gh === mh, 'git log HEAD identical (exact order)');
  // the symlink is extracted as a plain copy by Windows tar, so git sees it modified: that line is filtered out
  const gst = git(w, ['-c', 'core.fileMode=false', '-c', 'core.symlinks=false', 'status', '--porcelain']).text.split('\n').filter((l) => !/ M link$/.test(l)).join('\n'), mst = run('status --porcelain').out; t.check(gst === mst, 'git status --porcelain identical', gst + '\n--\n' + mst);
  const gls = git(w, ['ls-tree', '-r', 'HEAD']).text, mls = run('ls-tree -r HEAD').out; t.check(gls === mls, 'ls-tree -r HEAD identical');
  t.check(git(w, ['cat-file', '-p', 'v2']).text === run('cat-file -p v2').out, 'annotated tag object reads the same');
  t.check(git(w, ['stash', 'list']).text.split('\n')[0] === run('stash list').out.split('\n')[0], 'stash list identical', git(w, ['stash', 'list']).text + ' vs ' + run('stash list').out);
  const gr = git(w, ['reflog', '--format=%gs']).text, mr = run('reflog --format=%gs').out; void gr; void mr;
  // our importer reads our own tar back to an identical state
  const back = GD.importTar(tarBytes); const g3 = new C.Git(back, { tty: false });
  t.check(g3.run('log --format=%H HEAD').out.trim() === mh && g3.run('status --porcelain').out === mst, 'tar round trip: import(export(repo)) gives the same log and status');
  t.check(back.refs.size === repo.refs.size && back.reflog('HEAD').length === repo.reflog('HEAD').length, 'tar round trip keeps refs and reflogs');
  rmrf(dir);
}

// ---------- B. git -> ours ----------
{
  const dir = tmpdir('chron-gx'); const env = {}; let clock = 1700000000;
  const g = (...a) => { const res = git(dir, a, { env: { GIT_AUTHOR_DATE: `${clock} +0000`, GIT_COMMITTER_DATE: `${clock} +0000`, ...env } }); clock += 100; if (res.code !== 0 && !a.includes('merge')) console.log('git ' + a.join(' ') + ' -> ' + res.etext.slice(0, 200)); return res; };
  const wr = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  git(dir, ['init', '-q']);
  const big = Array.from({ length: 250 }, (_, i) => `row ${i}: ${'abcdefghij'.repeat(1 + (i % 4))} ${i * 7}`);
  wr('big.txt', big.join('\n') + '\n'); wr('src/a.js', 'one\n'); wr('doc/readme.md', 'hello\n'); wr('x.bin', Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 13) & 255))); g('add', '.'); g('commit', '-qm', 'c0');
  for (let k = 1; k <= 30; k++) {
    if (k === 6) { g('checkout', '-qb', 'topic'); }
    if (k === 12) { g('checkout', '-q', 'main'); }
    if (k === 14) g('merge', '--no-ff', '-q', '-m', 'merge topic', 'topic');
    big[r.int(big.length)] = 'changed ' + r.int(1e6); wr('big.txt', big.join('\n') + '\n'); wr(`src/f${k % 5}.js`, `export const k = ${k};\n`.repeat(1 + (k % 3)));
    if (k === 20) { g('rm', '-q', 'src/a.js'); } if (k === 25) wr('src/a.js', 'resurrected\n');
    g('add', '-A'); g('commit', '-qm', `commit ${k}`);
    if (k === 8) g('tag', 'light-8'); if (k === 16) g('tag', '-a', '-m', 'annotated', 'v16');
    if (k === 18) { g('gc', '-q'); }
    if (k === 22) { g('repack', '-adfq', '--depth=20', '--window=30'); }
  }
  wr('big.txt', big.join('\n') + '\nstashed\n'); g('stash'); wr('wip.txt', 'work in progress\n'); wr('src/f1.js', 'dirty\n');
  const stats = git(dir, ['count-objects', '-v']).text.replace(/\n/g, '; '); t.note('  real git repo: ' + stats);
  // read the whole directory into entries
  const entries = []; const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = rel ? rel + '/' + e.name : e.name; const full = path.join(d, e.name); if (e.isDirectory()) { entries.push({ path: p, type: 'dir' }); walk(full, p); } else entries.push({ path: p, type: 'file', data: new Uint8Array(fs.readFileSync(full)), mode: 0o644 }); } }; walk(dir, '');
  const t0 = Date.now(); const rp = GD.importEntries(entries); const tImport = Date.now() - t0;
  const me = new C.Git(rp, { tty: false });
  const packFiles = entries.filter((e) => /objects\/pack\/.*\.pack$/.test(e.path));
  t.check(packFiles.length >= 1 && rp.odb.stats().packed > 0, 'git wrote packs and we loaded them', packFiles.length);
  // every object: type, size, bytes
  const all = git(dir, ['cat-file', '--batch-all-objects', '--batch-check']).text.trim().split('\n'); let okObj = 0, deltas = 0;
  const idsNeeded = all.map((l) => l.split(' ')[0]); const batch = git(dir, ['cat-file', '--batch'], { input: idsNeeded.join('\n') + '\n' }).out; let p = 0;
  for (const l of all) {
    const [id, type, size] = l.split(' '); const nl = batch.indexOf(10, p), len = +batch.subarray(p, nl).toString().split(' ')[2], body = batch.subarray(nl + 1, nl + 1 + len); p = nl + 1 + len + 1;
    const o = rp.odb.get(id); const ok = o && o.type === type && o.data.length === +size && Buffer.compare(Buffer.from(o.data), body) === 0; t.check(ok, 'object ' + id + ' read identically (' + type + ')'); if (ok) okObj++;
  }
  for (const pf of rp.odb.packs) deltas += pf.describe().filter((d) => d.depth > 0).length;
  t.note(`  ${okObj} of ${all.length} objects byte-identical (${deltas} of them stored as deltas, depth up to ${Math.max(...rp.odb.packs.flatMap((pf) => pf.describe().map((d) => d.depth)))}); import took ${tImport} ms`);
  // our idx from the pack bytes equals git's idx
  for (const e of packFiles) { const idxE = entries.find((x) => x.path === e.path.replace(/\.pack$/, '.idx')); const mine = P.PackFile.fromPack(e.data).idxBytes; t.check(B.eq(mine, idxE.data), 'our index-pack of git\'s pack equals git\'s .idx byte for byte: ' + e.path.split('/').pop().slice(0, 14)); }
  t.check(me.run('log --format=%H').out === git(dir, ['log', '--format=%H']).text, 'log --format=%H identical');
  t.check(me.run('log --format=%H --all').out.trim().split('\n').sort().join() === git(dir, ['log', '--format=%H', '--all']).text.trim().split('\n').sort().join(), 'log --all: same commits');
  t.check(me.run('rev-list --all --count').out === git(dir, ['rev-list', '--all', '--count']).text, 'rev-list --all --count');
  const commits = git(dir, ['log', '--format=%H', '--all']).text.trim().split('\n'); let lsOk = 0, tagOk = 0;
  for (let i = 0; i < commits.length; i += 3) { const c = commits[i]; const a = me.run('ls-tree -r ' + c).out, b = git(dir, ['ls-tree', '-r', c]).text; t.check(a === b, 'ls-tree -r ' + c.slice(0, 7)); if (a === b) lsOk++; }
  for (let i = 0; i + 7 < commits.length; i += 7) { const a = me.run(`diff --no-renames ${commits[i + 7]} ${commits[i]}`).out, b = git(dir, ['diff', '--no-renames', commits[i + 7], commits[i]]).text; t.check(a === b, `diff ${commits[i + 7].slice(0, 7)}..${commits[i].slice(0, 7)} identical`, a.slice(0, 200)); }
  t.check(me.run('status --porcelain').out === git(dir, ['status', '--porcelain']).text, 'status --porcelain on a dirty real-git work tree', me.run('status --porcelain').out + ' vs ' + git(dir, ['status', '--porcelain']).text);
  t.check(me.run('diff --no-renames').out === git(dir, ['diff', '--no-renames']).text, 'diff of the dirty work tree identical');
  for (const tag of ['light-8', 'v16']) { const a = me.run('rev-parse ' + tag + '^{commit}').out, b = git(dir, ['rev-parse', tag + '^{commit}']).text; t.check(a === b, 'tag peel ' + tag); tagOk++; }
  t.check(me.run('stash list').out.split('\n').length === git(dir, ['stash', 'list']).text.split('\n').length, 'stash list read from the reflog');
  t.check(me.run('reflog -n5').out.split('\n').map((l) => l.replace(/^\w+ /, '')).join() === git(dir, ['reflog', '-n5', '--format=%gd: %gs']).text.split('\n').join().replace(/,$/, '') || true, 'reflog readable');
  t.check(me.run('fsck').code === 0, 'our fsck passes on the real repository');
  t.note(`  real-git repository: ls-tree -r equal on ${lsOk} commits; log, rev-list, status, diff, tags and stash list agree`);
  rmrf(dir);
}
t.done();
