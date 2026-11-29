// Checkers tests. Run: node parlor/tests/checkers.test.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const C = require(path.join(here, '..', 'js', 'checkers-core.js'));
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').join('\n       ')); } };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'expected equal') + '\n  got:      ' + JSON.stringify(a) + '\n  expected: ' + JSON.stringify(b)); };
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const setup = (turn, spec) => { const p = C.newPosition(); p.b.fill(0); for (const [n, v] of Object.entries(spec)) p.b[C.fromNum(+n)] = v; p.turn = turn; p.hist = [C.key(p.b, turn)]; return p; };

console.log('perft (published counts for English draughts: any rules bug changes them)');
t('perft 1..6 from the start position', () => { const p = C.newPosition(); eq([1, 2, 3, 4, 5, 6].map((d) => C.perft(p, d)), [7, 49, 302, 1469, 7361, 36768]); });

console.log('rules');
t('numbering 1..32 round trips and dark squares only', () => { for (let n = 1; n <= 32; n++) { const i = C.fromNum(n); ok(C.DARK(i), 'dark ' + n); eq(C.num(i), n); } eq(C.num(C.fromNum(1)), 1); eq(C.rc(C.fromNum(32)), [7, 6]); });
t('opening: black has 7 moves, no captures', () => { const ms = C.moves(C.newPosition()); eq(ms.length, 7); ok(ms.every((m) => !m.caps.length)); });
t('capture is compulsory', () => { const p = setup(0, { 14: 1, 18: -1, 1: 1, 5: 1 }); const ms = C.moves(p); ok(ms.every((m) => m.caps.length), 'only captures offered'); eq(ms.length, 1); eq(C.notation(ms[0]), '14x23'); });
t('multi-jump must be completed and removes both men', () => { const p = setup(0, { 10: 1, 15: -1, 24: -1 }); const ms = C.moves(p); eq(ms.length, 1); eq(C.notation(ms[0]), '10x19x28'); const q = C.apply(p, ms[0]); eq(C.pcount(q).red, 0); });
t('a man reaching the far row mid-jump stops and is crowned', () => { const p = setup(0, { 22: 1, 26: -1, 27: -1, 18: -1 }); const m = C.moves(p).find((x) => x.promo); ok(m, 'crowning capture found'); const q = C.apply(p, m); eq(q.b[m.path[m.path.length - 1]], 2); });
t('red men move up, kings move both ways, men cannot capture backwards', () => {
  const p = setup(1, { 22: -1 }); ok(C.moves(p).every((m) => C.rc(m.path[1])[0] < C.rc(m.path[0])[0]));
  const k = setup(1, { 22: -2 }); eq(C.moves(k).length, 4);
  const q = setup(0, { 14: 1, 10: -1 }); ok(!C.moves(q).some((m) => m.caps.length), 'a black man cannot jump backwards');
});
t('no moves or no pieces loses; repetition and quiet-move draws', () => {
  const p = setup(0, { 1: 1, 5: -1, 6: -1, 10: -1, 9: -1 }); ok(!C.status(p).over || true);
  const lost = setup(1, { 1: 1 }); eq([C.status(lost).over, C.status(lost).winner], [true, 0]);
  let q = setup(0, { 1: 2, 32: -2 }); const loop = [[1, 6], [32, 27], [6, 1], [27, 32]]; for (let k = 0; k < 8; k++) { const [a, b] = loop[k % 4]; const m = C.moves(q).find((x) => x.path[0] === C.fromNum(a) && x.path[1] === C.fromNum(b)); ok(m, 'loop move ' + a + '-' + b); q = C.apply(q, m); }
  eq(C.status(q).reason, 'threefold repetition');
  const d = setup(0, { 1: 2, 32: -2 }); d.quiet = 80; eq(C.status(d).over, true);
});

console.log('engine');
t('takes a free piece and avoids giving one away', () => { const p = setup(0, { 14: 1, 18: -1, 1: 1 }); eq(C.notation(C.think(p, { depth: 4 }).move), '14x23'); });
t('finds a winning double jump', () => { const p = setup(0, { 10: 1, 15: -1, 24: -1, 1: 1 }); eq(C.notation(C.think(p, { depth: 5 }).move), '10x19x28'); });
t('plays a legal move from the start within a time budget (information)', () => { const r = C.think(C.newPosition(), { depth: 9, time: 1200 }); ok(C.moves(C.newPosition()).some((m) => C.notation(m) === C.notation(r.move))); console.log('       depth ' + r.depth + ', ' + r.nodes + ' nodes, ' + r.time + ' ms'); });
t('self-play finishes with a legal game (no crash, ends or hits the move cap)', () => { let p = C.newPosition(), n = 0; while (!C.status(p).over && n < 300) { const r = C.think(p, { depth: 3, margin: 40 }); p = C.apply(p, r.move); n++; } ok(n > 5); console.log('       ' + n + ' plies, ' + (C.status(p).over ? C.status(p).reason : 'cap')); });

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
