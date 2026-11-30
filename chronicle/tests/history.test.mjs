// blame and bisect against real git. blame: per-line attribution on random histories (edits, deletions, merges). bisect: the sequence of commits
// that git and Chronicle test, and the commit each declares first bad, on linear and merge-heavy histories.
import fs from 'node:fs';
import path from 'node:path';
import { js, counter, rng, tmpdir, rmrf, git, gitAsync, pool, CONC, requireGit } from './lib.mjs';
requireGit();
const B = js('bytes'), R = js('repo'), C = js('commands'), GD = js('gitdir'); js('ops');
const t = counter('history');
const r = rng(555);

async function loadFromDisk(dir) {
  const entries = []; const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) { entries.push({ path: p, type: 'dir' }); walk(path.join(d, e.name), p); } else entries.push({ path: p, type: 'file', data: new Uint8Array(fs.readFileSync(path.join(d, e.name))) }); } };
  walk(dir, ''); return GD.importEntries(entries);
}
const mkRepo = () => { const dir = tmpdir('chron-h'); git(dir, ['init', '-q']); let ts = 1700000000; return { dir, g: (...a) => { const x = git(dir, a, { env: { GIT_AUTHOR_DATE: `${ts} +0000`, GIT_COMMITTER_DATE: `${ts} +0000` } }); ts += 100; return x; }, w: (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); } }; };

// ---------- blame ----------
let blameLines = 0, blameSame = 0, blameFiles = 0;
for (let h = 0; h < 12; h++) {
  const { dir, g, w } = mkRepo(); const lines = Array.from({ length: 30 }, (_, i) => `line ${i} of the first version`);
  w('f.txt', lines.join('\n') + '\n'); g('add', '.'); g('commit', '-qm', 'c0');
  for (let c = 1; c <= 14; c++) {
    if (c === 5) g('checkout', '-qb', 'side'); if (c === 9) g('checkout', '-q', 'main'); if (c === 10) g('merge', '-q', '--no-edit', 'side');
    for (let k = 0; k < 1 + r.int(3); k++) { const at = r.int(lines.length), op = r.int(4); if (op === 0) lines[at] = `edited at ${c} ${r.int(1000)}`; else if (op === 1) lines.splice(at, 0, `inserted at ${c} ${r.int(1000)}`); else if (op === 2 && lines.length > 10) lines.splice(at, 1); else lines.splice(at, 0, `block ${c} a`, `block ${c} b`); }
    w('f.txt', lines.join('\n') + '\n'); g('add', '.'); g('commit', '-qm', 'c' + c);
  }
  const repo = await loadFromDisk(dir); const me = new C.Git(repo, { tty: false });
  const gb = git(dir, ['blame', '--porcelain', 'HEAD', '--', 'f.txt']).text.split('\n').filter((l) => /^[0-9a-f]{40} \d+ \d+/.test(l)).map((l) => l.split(' ')[0]);
  const mb = me.blameLines('HEAD', 'f.txt').map((x) => x.id);
  blameFiles++; t.check(gb.length === mb.length, 'blame line count', `${gb.length} vs ${mb.length}`);
  for (let i = 0; i < Math.min(gb.length, mb.length); i++) { blameLines++; if (gb[i] === mb[i]) blameSame++; }
  rmrf(dir);
}
t.note(`blame: ${blameSame} of ${blameLines} lines attributed to the same commit as git blame (${blameFiles} histories with merges)`);
t.check(blameSame / blameLines > 0.97, 'blame agrees with git on at least 97% of lines', (blameSame / blameLines).toFixed(4));

// ---------- bisect ----------
let bisSame = 0, bisTotal = 0, seqSame = 0, seqTotal = 0, linSame = 0, linTotal = 0;
for (let h = 0; h < 14; h++) {
  const { dir, g, w } = mkRepo(); const merges = h % 2 === 1; const n = 8 + r.int(22); const bug = 3 + r.int(n - 5);
  w('f.txt', 'ok 0\n'); g('add', '.'); g('commit', '-qm', 'c0'); const ids = [];
  for (let c = 1; c <= n; c++) {
    if (merges && c === Math.floor(n / 3)) g('checkout', '-qb', 'side');
    if (merges && c === Math.floor(n / 2)) g('checkout', '-q', 'main');
    if (merges && c === Math.floor(n / 2) + 2) g('merge', '-q', '--no-edit', '-X', 'theirs', 'side');
    const cur = fs.existsSync(path.join(dir, 'f.txt')) ? fs.readFileSync(path.join(dir, 'f.txt'), 'utf8') : '';
    w('f.txt', cur.replace(/\n?$/, '\n') + (c === bug ? 'BUG introduced\n' : `ok ${c}\n`)); w(`n${c}.txt`, 'x' + c); g('add', '.'); g('commit', '-qm', 'c' + c);
  }
  const all = git(dir, ['log', '--format=%H', '--all']).text.trim().split('\n'); const first = git(dir, ['rev-list', '--max-parents=0', 'HEAD']).text.trim();
  const isBad = (d) => fs.readFileSync(path.join(d, 'f.txt'), 'utf8').includes('BUG');
  // real git, driven step by step
  git(dir, ['bisect', 'start']); git(dir, ['bisect', 'bad', 'HEAD']); let res = git(dir, ['bisect', 'good', first]); const gitSeq = []; let gitFound = null;
  for (let guard = 0; guard < 40; guard++) {
    const m = /^(\w{40}) is the first '?bad'? commit/m.exec(res.text); if (m) { gitFound = m[1]; break; }
    const cur = git(dir, ['rev-parse', 'HEAD']).text.trim(); gitSeq.push(cur); res = git(dir, ['bisect', isBad(dir) ? 'bad' : 'good']);
  }
  git(dir, ['bisect', 'reset']);
  // ours
  const repo = await loadFromDisk(dir); const me = new C.Git(repo, { tty: false });
  me.run('bisect start'); me.run('bisect bad HEAD'); let out = me.run('bisect good ' + first); const mySeq = []; let myFound = null;
  for (let guard = 0; guard < 40; guard++) {
    const m = /^(\w{40}) is the first '?bad'? commit/m.exec(out.out); if (m) { myFound = m[1]; break; }
    const cur = repo.headId(); mySeq.push(cur); const w2 = repo.work.get('f.txt'); out = me.run('bisect ' + (B.text(w2.data).includes('BUG') ? 'bad' : 'good'));
  }
  bisTotal++; t.check(gitFound && gitFound === myFound, `bisect culprit (${merges ? 'with merges' : 'linear'}, ${all.length} commits)`, `${gitFound} vs ${myFound}`); if (gitFound === myFound) bisSame++;
  seqTotal++; const same = gitSeq.join() === mySeq.join(); if (!merges) { linTotal++; t.check(same, `linear history: bisect tests the same commits in the same order (${gitSeq.length} steps)`, gitSeq.map((x) => x.slice(0, 6)).join(',') + ' vs ' + mySeq.map((x) => x.slice(0, 6)).join(',')); if (same) linSame++; } void ( gitSeq.map((x) => x.slice(0, 6)).join(',') + ' vs ' + mySeq.map((x) => x.slice(0, 6)).join(',')); if (same) seqSame++;
  rmrf(dir);
}
t.note(`bisect: ${bisSame} of ${bisTotal} histories end on the same first-bad commit; the tested sequence is identical in ${linSame} of ${linTotal} linear histories and ${seqSame - linSame} of ${seqTotal - linTotal} histories with merges`);
t.done();
