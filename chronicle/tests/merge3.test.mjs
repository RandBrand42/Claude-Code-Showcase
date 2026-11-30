// Three-way line merge vs `git merge-file -p`: 1,000 random cases, output (conflict markers included) must be byte-identical and the conflict count equal.
// Marker labels: we pass the same -L labels to git (ours / base / theirs); `git merge` itself labels with HEAD and the branch name, see the branch-merge tests.
import fs from 'node:fs';
import path from 'node:path';
import { js, counter, rng, tmpdir, rmrf, gitAsync, pool, CONC, requireGit } from './lib.mjs';
requireGit();
const B = js('bytes'), X = js('xdiff');
const t = counter('merge3');
const r = rng(4242);
const dir = tmpdir('chron-merge3');

const vocab = ['', '}', '{', 'return x;', 'if (a) {', '  foo();', '    bar();', 'end', '// note', '   ', 'x', 'y', 'let z = 1;', '----', '===', '!!', '()', ';'];
const lineOf = (i) => { const k = r.int(10); return k < 3 ? r.pick(vocab) : k < 8 ? 'line ' + r.int(40) : k < 9 ? r.pick(['été', 'café']) : 'unique_' + i + '_' + r.int(1e6); };
function edit(a, near) {
  const b = a.slice(), n = 1 + r.int(4);
  for (let k = 0; k < n; k++) {
    const p = near !== undefined && r.bool(0.7) ? Math.max(0, Math.min(b.length, near + r.int(5) - 2)) : r.int(b.length + 1), op = r.int(4);
    if (op === 0) b.splice(p, 0, ...Array.from({ length: 1 + r.int(3) }, (_, j) => lineOf(900 + k * 7 + j)));
    else if (op === 1 && b.length) b.splice(Math.min(p, b.length - 1), 1 + r.int(2));
    else if (op === 2 && b.length) { const s = Math.min(p, b.length - 1); b[s] = b[s] + ' edit' + r.int(3); }
    else if (b.length) { const s = Math.min(p, b.length - 1); b.splice(s, 1, ...Array.from({ length: 1 + r.int(2) }, (_, j) => lineOf(500 + j))); }
  }
  return b;
}
const render = (lines, eol, nl) => { let s = lines.join(eol); if (lines.length && nl) s += eol; return s; };
const cases = [];
for (let i = 0; i < 1000; i++) {
  const n = i % 20 === 0 ? 0 : 2 + r.int(i % 10 === 0 ? 150 : 40), base = Array.from({ length: n }, (_, j) => lineOf(j));
  const spot = r.int(Math.max(1, n));
  const ours = r.bool(0.05) ? base : edit(base, spot), theirs = r.bool(0.05) ? base : edit(base, r.bool(0.6) ? spot : undefined);
  const crlf = r.bool(0.08), nl = r.bool(0.85), eol = crlf ? '\r\n' : '\n';
  cases.push({ base: render(base, eol, nl), ours: render(ours, eol, r.bool(0.9) ? nl : !nl), theirs: render(theirs, eol, r.bool(0.9) ? nl : !nl) });
}
let identical = 0, conflicted = 0, clean = 0, mismatchLevel = 0;
await pool(cases, CONC, async (c, i) => {
  const d = path.join(dir, 'c' + i); fs.mkdirSync(d);
  for (const k of ['base', 'ours', 'theirs']) fs.writeFileSync(path.join(d, k), B.utf8(c[k]));
  const g = await gitAsync(d, ['merge-file', '-p', '-L', 'ours', '-L', 'base', '-L', 'theirs', 'ours', 'base', 'theirs']);
  const theirsOut = Buffer.from(g.out).toString('latin1');
  const m = X.merge3(B.textToBin(c.ours), B.textToBin(c.base), B.textToBin(c.theirs), { label1: 'ours', labelBase: 'base', label2: 'theirs', level: 'zealousAlnum' });
  const ok = m.text === theirsOut && m.conflicts === Math.min(g.code, 127);
  t.check(ok, `merge case ${i}`, ok ? '' : `git exit ${g.code}, ours ${m.conflicts} conflicts\n--- git:\n${theirsOut.slice(0, 300)}\n--- ours:\n${m.text.slice(0, 300)}`);
  if (ok) { identical++; if (g.code > 0) conflicted++; else clean++; }
  // diff3 style too, on a subset
  if (i % 4 === 0) {
    const g3 = await gitAsync(d, ['merge-file', '-p', '--diff3', '-L', 'ours', '-L', 'base', '-L', 'theirs', 'ours', 'base', 'theirs']);
    const m3 = X.merge3(B.textToBin(c.ours), B.textToBin(c.base), B.textToBin(c.theirs), { label1: 'ours', labelBase: 'base', label2: 'theirs', level: 'zealousAlnum', style: 'diff3' });
    const ok3 = m3.text === Buffer.from(g3.out).toString('latin1'); t.check(ok3, `diff3 merge case ${i}`); if (ok3) mismatchLevel++;
  }
  rmrf(d);
});
t.note(`merge-file: ${identical} of 1000 byte-identical to git merge-file -p (${conflicted} with conflicts, ${clean} clean); diff3 style: ${mismatchLevel} of 250`);
// the favour options and the marker size
{
  const o = B.textToBin('a\nX\nc\n'), b = B.textToBin('a\nb\nc\n'), th = B.textToBin('a\nY\nc\n');
  t.check(X.merge3(o, b, th, { favor: 'ours' }).text === o && X.merge3(o, b, th, { favor: 'theirs' }).text === th, 'favor ours/theirs');
  t.check(X.merge3(o, b, th, { markerSize: 9, label1: 'A', label2: 'B' }).text === 'a\n<<<<<<<<< A\nX\n=========\nY\n>>>>>>>>> B\nc\n', 'marker size and labels');
}
rmrf(dir);
t.done();
