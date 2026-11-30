// ASCII `git log --graph --oneline`: Chronicle has its own lane layout. This compares it with real git on random branchy histories and reports how
// often the text is byte-identical (linear history, forks and ordinary merges are; some multi-lane crossings differ by a collapsing line).
import fs from 'node:fs';
import path from 'node:path';
import { js, counter, rng, tmpdir, rmrf, git, requireGit } from './lib.mjs';
requireGit();
const GD = js('gitdir'), C = js('commands'); js('ops'); js('graph');
const t = counter('graph');
const r = rng(2468);
let same = 0, total = 0, withMerge = 0, sameMerge = 0, firstDiff = null;
for (let h = 0; h < 24; h++) {
  const dir = tmpdir('chron-gr'); let ts = 1700000000; const g = (...a) => { const x = git(dir, a, { env: { GIT_AUTHOR_DATE: `${ts} +0000`, GIT_COMMITTER_DATE: `${ts} +0000` } }); ts += 100; return x; };
  const wr = (f, s) => fs.writeFileSync(path.join(dir, f), s);
  git(dir, ['init', '-q']); wr('f0', '0'); g('add', '.'); g('commit', '-qm', 'root'); const branches = ['main']; let merges = 0;
  for (let i = 1; i <= 12 + r.int(12); i++) {
    const k = r.int(10);
    if ((k === 0 || k === 5) && branches.length < 5) { const b = 'b' + branches.length; g('checkout', '-qb', b); branches.push(b); }
    else if (k === 1) g('checkout', '-q', r.pick(branches));
    else if ((k === 2 || k === 3 || k === 4) && branches.length > 1) { const other = r.pick(branches); const cur = g('rev-parse', '--abbrev-ref', 'HEAD').text.trim(); if (other !== cur && g('merge', '--no-ff', '-q', '-m', 'merge ' + other + ' ' + i, '-X', 'theirs', other).code === 0) merges++; }
    wr('f' + (i % 5), 'c' + i); g('add', '-A'); g('commit', '-qm', 'commit ' + i);
  }
  const entries = []; const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) { entries.push({ path: p, type: 'dir' }); walk(path.join(d, e.name), p); } else entries.push({ path: p, type: 'file', data: new Uint8Array(fs.readFileSync(path.join(d, e.name))) }); } }; walk(dir, '');
  const me = new C.Git(GD.importEntries(entries), { tty: false });
  for (const sp of [['--all'], ['main']]) {
    const a = git(dir, ['log', '--graph', '--oneline', ...sp]).text, b = me.run(['log', '--graph', '--oneline', ...sp]).out;
    total++; if (merges) withMerge++; if (a === b) { same++; if (merges) sameMerge++; } else if (!firstDiff) firstDiff = `--- git\n${a}--- ours\n${b}`;
  }
  rmrf(dir);
}
t.note(`log --graph --oneline: ${same} of ${total} outputs byte-identical to git (${sameMerge} of ${withMerge} on histories with merges)`);
t.check(same / total >= 0.6, 'the ASCII graph matches git in at least 60 % of random histories', (same / total).toFixed(2) + '\n' + (firstDiff || '').slice(0, 600));
t.done();
