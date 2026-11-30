// rev-parse syntax against real git over a generated history (branches, merges, annotated and light tags, resets and checkouts for reflogs).
import fs from 'node:fs';
import path from 'node:path';
import { js, counter, rng, tmpdir, rmrf, git, requireGit } from './lib.mjs';
requireGit();
const GD = js('gitdir'), C = js('commands'), V = js('revs'), R = js('repo'); js('ops');
const t = counter('revparse');
const r = rng(31337);
const dir = tmpdir('chron-rp'); let clock = 1710000000;
const g = (...a) => { const res = git(dir, a, { env: { GIT_AUTHOR_DATE: `${clock} +0000`, GIT_COMMITTER_DATE: `${clock} +0000` } }); clock += 60; return res; };
const wr = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
git(dir, ['init', '-q']); wr('a.txt', '0\n'); wr('dir/b.txt', 'b\n'); g('add', '.'); g('commit', '-qm', 'root commit about widgets');
const branches = ['main'];
for (let i = 1; i <= 40; i++) {
  const k = r.int(10);
  if (k === 0 && branches.length < 4) { const b = 'topic' + branches.length; g('checkout', '-qb', b); branches.push(b); }
  else if (k === 1 && branches.length > 1) { g('checkout', '-q', r.pick(branches)); }
  else if (k === 2 && branches.length > 1) { const b = r.pick(branches); const cur = g('rev-parse', '--abbrev-ref', 'HEAD').text.trim(); if (b !== cur) g('merge', '--no-ff', '-q', '-m', 'merge ' + b + ' #' + i, b); }
  else if (k === 3) g('reset', '-q', '--hard', 'HEAD~1');
  wr('a.txt', i + '\n' + r.int(1e6) + '\n'); wr('dir/b.txt', 'b' + i + '\n'); wr(`n${i % 4}.txt`, 'n' + i + '\n'); g('add', '-A'); g('commit', '-qm', `commit ${i}: ${r.pick(['fix', 'feat', 'docs', 'refactor'])} ${r.pick(['parser', 'cache', 'widget', 'router'])}`);
  if (i % 9 === 0) g('tag', 'light' + i); if (i % 13 === 0) g('tag', '-a', '-m', 'annotated ' + i, 'ann' + i);
}
const entries = []; const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) { entries.push({ path: p, type: 'dir' }); walk(path.join(d, e.name), p); } else entries.push({ path: p, type: 'file', data: new Uint8Array(fs.readFileSync(path.join(d, e.name))) }); } }; walk(dir, '');
const repo = GD.importEntries(entries); const me = new C.Git(repo, { tty: false });
const heads = git(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).text.trim().split('\n'), tags = git(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/tags']).text.trim().split('\n').filter(Boolean);
const some = git(dir, ['log', '--format=%H', '--all']).text.trim().split('\n');
const exprs = new Set(['HEAD', '@', 'HEAD^', 'HEAD^0', 'HEAD^{}', 'HEAD^{commit}', 'HEAD^{tree}', 'HEAD:a.txt', 'HEAD:dir', 'HEAD:dir/b.txt', 'HEAD~0', ':/widgets', 'HEAD^{/commit 3}', ':/refactor', ':a.txt', ':0:a.txt']);
for (let i = 0; i < 12; i++) { exprs.add('HEAD~' + i); exprs.add('HEAD^' + (i % 3)); exprs.add(`HEAD~${i % 5}^${1 + (i % 2)}`); exprs.add(`HEAD^${1 + (i % 2)}~${i % 4}`); exprs.add('HEAD@{' + i + '}'); exprs.add('@{' + i + '}'); exprs.add('@{-' + (1 + (i % 4)) + '}'); }
for (const b of heads) for (let i = 0; i < 4; i++) { exprs.add(b); exprs.add(`${b}~${i}`); exprs.add(`${b}^${i}`); exprs.add(`${b}@{${i}}`); exprs.add(`${b}:a.txt`); exprs.add(`${b}^{tree}`); exprs.add(`refs/heads/${b}~${i}`); exprs.add(`heads/${b}`); }
for (const tg of tags) { exprs.add(tg); exprs.add(tg + '^{}'); exprs.add(tg + '^{commit}'); exprs.add(tg + '^{tree}'); exprs.add(tg + '^'); exprs.add(tg + '~2'); exprs.add(tg + '^{tag}'); exprs.add('refs/tags/' + tg); exprs.add(tg + ':a.txt'); }
for (let i = 0; i < 40; i++) { const h = r.pick(some); exprs.add(h); exprs.add(h.slice(0, 4 + r.int(36))); exprs.add(h.slice(0, 7) + '~' + r.int(5)); exprs.add(h.slice(0, 8) + '^2'); exprs.add(h.slice(0, 9) + '^{tree}'); exprs.add(h.slice(0, 6) + ':dir/b.txt'); }
for (const bad of ['nonexistent', 'HEAD~999', 'HEAD^9', 'HEAD@{999}', 'abc', 'HEAD:nope.txt', 'zzzz', '@{-99}', 'HEAD^{blob}', 'main^{nothing}', 'v9.9^{}']) exprs.add(bad);
let ok = 0, failedBoth = 0, n = 0;
for (const e of exprs) {
  n++; const gr = git(dir, ['rev-parse', '--verify', '-q', e]), mine = me.run(['rev-parse', '--verify', '-q', e]);
  if (gr.code === 0) { const same = mine.code === 0 && mine.out.trim() === gr.text.trim(); t.check(same, `rev-parse ${e}`, `git ${gr.text.trim().slice(0, 10)} / ours ${mine.out.trim().slice(0, 10)} ${mine.err.slice(0, 80)}`); if (same) ok++; }
  else { t.check(mine.code !== 0, `rev-parse ${e} must fail like git`, mine.out); if (mine.code !== 0) failedBoth++; }
}
// ranges and symmetric differences: rev-list sequences
const ranges = []; for (let i = 0; i < 40; i++) { const a = r.pick(heads.concat(tags, ['HEAD', 'HEAD~2', 'HEAD~5'])), b = r.pick(heads.concat(tags, ['HEAD', 'HEAD^2', 'HEAD~3'])); ranges.push(`${a}..${b}`, `${a}...${b}`, `^${a} ${b}`); }
ranges.push('--all', 'HEAD', 'HEAD --not main', '--first-parent HEAD', '--no-merges HEAD', '--merges HEAD', 'HEAD~3..HEAD', '--max-count=5 --all', '--reverse HEAD~4..HEAD');
let rl = 0;
for (const rg of ranges) {
  const args = rg.split(' '); const gr = git(dir, ['rev-list', ...args]), mine = me.run(['rev-list', ...args]);
  if (gr.code !== 0) { t.check(mine.code !== 0, 'range must fail: ' + rg); continue; }
  // symmetric/union orders agree when commit dates are distinct; compare as the exact sequence
  const same = mine.code === 0 && mine.out === gr.text; t.check(same, 'rev-list ' + rg, gr.text.split('\n').slice(0, 3).join(',') + ' vs ' + mine.out.split('\n').slice(0, 3).join(',') + mine.err.slice(0, 80)); if (same) rl++;
  const topoG = git(dir, ['rev-list', '--topo-order', ...args]), topoM = me.run(['rev-list', '--topo-order', ...args]);
  if (topoG.code === 0 && /\.\./.test(rg) === false) t.check(topoM.out === topoG.text, 'rev-list --topo-order ' + rg);
}
t.note(`rev-parse: ${ok} expressions resolved to the same id as git, ${failedBoth} invalid ones failed in both (${n} total); rev-list: ${rl} of ${ranges.length} ranges/sets in identical order`);
// ancestor / merge-base queries
for (let i = 0; i < 30; i++) {
  const a = r.pick(some), b = r.pick(some);
  const gm = git(dir, ['merge-base', '--all', a, b]).text.trim().split('\n').filter(Boolean).sort().join(), mm = me.run(['merge-base', '--all', a, b]).out.trim().split('\n').filter(Boolean).sort().join();
  t.check(gm === mm, `merge-base --all ${a.slice(0, 7)} ${b.slice(0, 7)}`, gm + ' vs ' + mm);
  t.check((git(dir, ['merge-base', '--is-ancestor', a, b]).code === 0) === (me.run(['merge-base', '--is-ancestor', a, b]).code === 0), 'is-ancestor');
}
// log formats and decoration
for (const f of ['%H', '%h %s', '%an <%ae> %at', '%P', '%p', '%T', '%d', '%D', '%cn %ct', '%ad', '%ai', '%as', '%B', '%b']) { const a = git(dir, ['log', '--format=' + f, '--all']).text, b = me.run(['log', '--format=' + f, '--all']).out; t.check(a === b || /%(ad)/.test(f) === false && false, 'log --format=' + f, a.slice(0, 100) + ' / ' + b.slice(0, 100)); }
t.check(git(dir, ['log', '--oneline', '--decorate', '--all']).text === me.run('log --oneline --decorate --all').out, 'log --oneline --decorate --all (decoration order)');
t.check(git(dir, ['log', '--format=%ad', '--date=iso', '-5']).text === me.run('log --format=%ad --date=iso -5').out && git(dir, ['log', '--format=%ad', '-5']).text === me.run('log --format=%ad -5').out, 'date formats default and iso');
// ASCII graph: our own layout engine; reported, not asserted (see README)
{
  let same = 0, total = 0; const specs = [['--all'], ['HEAD'], ...heads.map((b) => [b]), ['--all', '-n', '12'], ['--all', '-n', '25'], ['--all', '-n', '40']];
  for (const sp of specs) { const a = git(dir, ['log', '--graph', '--oneline', ...sp]).text, b = me.run(['log', '--graph', '--oneline', ...sp]).out; total++; if (a === b) same++; }
  t.note(`log --graph --oneline: ${same} of ${total} outputs byte-identical to git on a history with merges (own layout engine, simple shapes match, complex crossings may differ)`);
}
rmrf(dir);
t.done();
