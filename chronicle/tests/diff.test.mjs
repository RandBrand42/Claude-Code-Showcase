// Myers diff vs `git diff --no-index --diff-algorithm=myers` on 1,000 random file pairs (byte for byte, hunks onwards), and `git apply` of our diff.
// Patience and histogram are compared with git too and the agreement is reported. Headers (diff --git / index / ---/+++) are compared separately in the repo tests.
import fs from 'node:fs';
import path from 'node:path';
import { js, counter, rng, tmpdir, rmrf, gitAsync, pool, CONC, requireGit } from './lib.mjs';
requireGit();
const B = js('bytes'), X = js('xdiff');
const t = counter('diff');
const r = rng(777);
const dir = tmpdir('chron-diff');

const vocab = ['', '', '', '}', '{', 'return x;', 'if (a) {', '  foo();', '    bar();', 'end', '# comment', 'int main(void)', 'function go() {', '\t\ttabbed', '   ', 'x', 'y', 'let z = 1;', '</div>', '<div>', '* item', '---'];
function lineOf(i) {
  const k = r.int(10);
  if (k < 4) return r.pick(vocab);
  if (k < 8) return 'line ' + r.int(60) + (r.bool(0.2) ? ' ' + 'ab'.repeat(r.int(20)) : '');
  if (k < 9) return r.pick(['été', '日本語', 'café ' + r.int(9)]);
  return '    '.repeat(r.int(4)) + 'unique_' + i + '_' + r.int(1e6);
}
function makeBase(n) { const a = []; for (let i = 0; i < n; i++) a.push(lineOf(i)); return a; }
function mutate(a) {
  const b = a.slice(); const n = r.int(8) + 1;
  for (let k = 0; k < n; k++) {
    const op = r.int(6), p = r.int(b.length + 1);
    if (op === 0) b.splice(p, 0, lineOf(1000 + k));
    else if (op === 1 && b.length) b.splice(Math.min(p, b.length - 1), 1 + r.int(3));
    else if (op === 2 && b.length > 2) { const len = 1 + r.int(Math.min(6, b.length - 1)), s = r.int(b.length - len + 1); const blk = b.splice(s, len); b.splice(r.int(b.length + 1), 0, ...blk); }
    else if (op === 3 && b.length) { const s = r.int(b.length), len = 1 + r.int(Math.min(5, b.length - s)); b.splice(r.int(b.length + 1), 0, ...b.slice(s, s + len)); }
    else if (op === 4 && b.length) { const s = r.int(b.length); b[s] = b[s] + (r.bool() ? ' changed' : ''); }
    else { const s = r.int(b.length + 1); for (let j = 0; j < 1 + r.int(12); j++) b.splice(s, 0, lineOf(2000 + j)); }
  }
  return b;
}
function render(lines, eol, finalNl) { let s = lines.join(eol); if (lines.length && finalNl) s += eol; return s; }

const cases = [];
for (let i = 0; i < 1000; i++) {
  const big = i % 50 === 7;
  const n = big ? 800 + r.int(2500) : i % 10 === 0 ? r.int(6) : r.int(120);
  const base = makeBase(n);
  let other;
  if (big && i % 100 === 7) other = makeBase(n + r.int(200) - 100); // almost nothing in common: exercises the cost heuristics
  else if (big) { other = base; for (let k = 0; k < 40; k++) other = mutate(other); }
  else other = mutate(base);
  const eolA = r.bool(0.1) ? '\r\n' : '\n';
  const eolB = r.bool(0.85) ? eolA : r.bool() ? '\r\n' : '\n';
  const nlA = r.bool(0.85), nlB = r.bool(0.8) ? nlA : !nlA;
  cases.push({ a: render(base, eolA, nlA), b: render(other, eolB, nlB) });
}
const bodyOf = (s) => { const i = s.search(/^@@ /m); return i < 0 ? '' : s.slice(i); };

const stats = { myers: [0, 0], patience: [0, 0], histogram: [0, 0] };
const applied = { own: 0, git: 0, gitTried: 0 };
await pool(cases, CONC, async (c, i) => {
  const d = path.join(dir, 'c' + i); fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'a'), B.utf8(c.a)); fs.writeFileSync(path.join(d, 'b'), B.utf8(c.b));
  const binA = B.textToBin(c.a), binB = B.textToBin(c.b);
  for (const algo of ['myers', 'patience', 'histogram']) {
    if (algo !== 'myers' && i % 2) continue; // patience/histogram on every other case, to keep the run short
    const g = await gitAsync(d, ['diff', '--no-index', '--no-color', '--diff-algorithm=' + algo, '--', 'a', 'b']);
    const theirs = bodyOf(B.binToText ? Buffer.from(g.out).toString('latin1') : '');
    const mine = X.unified(binA, binB, { algorithm: algo });
    const same = mine === theirs; stats[algo][same ? 0 : 1]++; if (!same && algo === 'histogram' && process.env.DUMP) { fs.writeFileSync(process.env.DUMP + '/h' + i + '.a', c.a); fs.writeFileSync(process.env.DUMP + '/h' + i + '.b', c.b); fs.writeFileSync(process.env.DUMP + '/h' + i + '.git', theirs, 'latin1'); }
    if (algo === 'myers') {
      t.check(same, `myers case ${i} (${binA.length}b/${binB.length}b)`, same ? '' : 'first difference near char ' + [...mine].findIndex((ch, k) => ch !== theirs[k]) + '\nmine:   ' + JSON.stringify(mine.slice(0, 160)) + '\ntheirs: ' + JSON.stringify(theirs.slice(0, 160)));
      // our patch applies with our own applier and with git apply
      const back = X.applyHunks(binA, mine); t.check(back === binB, 'own applyHunks reproduces target, case ' + i); if (back === binB) applied.own++;
      if (i % 3 === 0 && mine) {
        const hdr = '--- a/f\n+++ b/f\n'; fs.writeFileSync(path.join(d, 'f'), B.utf8(c.a)); fs.writeFileSync(path.join(d, 'p.diff'), Buffer.from(hdr + mine, 'latin1'));
        const ap = await gitAsync(d, ['apply', '--allow-empty', '--whitespace=nowarn', 'p.diff']); applied.gitTried++;
        const res = fs.readFileSync(path.join(d, 'f')); const ok = ap.code === 0 && Buffer.compare(res, Buffer.from(B.utf8(c.b))) === 0;
        t.check(ok, 'git apply of our diff reproduces the target, case ' + i, ap.etext); if (ok) applied.git++;
      }
    }
  }
  rmrf(d);
});
t.note(`myers: ${stats.myers[0]} of ${stats.myers[0] + stats.myers[1]} identical to git diff --diff-algorithm=myers (hunk text, byte for byte; trailing-newline and CRLF cases included)`);
t.note(`patience: ${stats.patience[0]} of ${stats.patience[0] + stats.patience[1]} identical to git; histogram: ${stats.histogram[0]} of ${stats.histogram[0] + stats.histogram[1]} identical to git`);
t.note(`patches applied: ${applied.own} of 1000 by our own applier, ${applied.git} of ${applied.gitTried} by git apply`);
// patience / histogram must at least be valid diffs for every case
for (let i = 0; i < 300; i++) {
  const c = cases[i], a = B.textToBin(c.a), b = B.textToBin(c.b);
  for (const algo of ['patience', 'histogram', 'minimal']) { const u = X.unified(a, b, { algorithm: algo }); t.check(X.applyHunks(a, u) === b, algo + ' diff applies, case ' + i); }
}
rmrf(dir);
if (process.argv.includes('--strict-algos')) { t.check(stats.patience[1] === 0 && stats.histogram[1] === 0, 'patience and histogram equal git'); }
t.done();
