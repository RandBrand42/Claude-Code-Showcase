// Solitaire tests. Run: node parlor/tests/solitaire.test.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const cards = require(path.join(here, '..', 'js', 'cards.js'));
const S = require(path.join(here, '..', 'js', 'solitaire-core.js'));
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').join('\n       ')); } };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'expected equal') + '\n  got:      ' + JSON.stringify(a) + '\n  expected: ' + JSON.stringify(b)); };
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const intact = (st) => { const ids = S.cardsOf(st).map(cards.id); return ids.length === 52 && new Set(ids).size === 52; };
const empty = () => ({ stock: [], waste: [], found: [[], [], [], []], tab: [[], [], [], [], [], [], []], score: 0, moves: 0, draw: 1, passes: 0, seed: 0 });
const c = (r, s) => ({ r, s });

console.log('deal');
t('a deal has 28 tableau cards (one face up per column), 24 in the stock, 52 distinct cards, and is repeatable from its seed', () => {
  const d = S.deal(12345, 1); eq(d.tab.map((x) => x.length), [1, 2, 3, 4, 5, 6, 7]); ok(d.tab.every((col) => col.every((x, i) => x.up === (i === col.length - 1)))); eq(d.stock.length, 24); ok(intact(d));
  eq(S.cardsOf(S.deal(12345, 1)).map(cards.id), S.cardsOf(d).map(cards.id)); ok(S.cardsOf(S.deal(12346, 1)).map(cards.id).join() !== S.cardsOf(d).map(cards.id).join());
});
console.log('rules');
t('tableau accepts only descending alternating colours; empty columns take only kings', () => {
  const st = empty(); st.tab[0] = [{ c: c(7, 0), up: true }]; st.tab[1] = []; ok(S.canTab(st, 0, c(6, 1)) && !S.canTab(st, 0, c(6, 3)) && !S.canTab(st, 0, c(5, 1)) && !S.canTab(st, 0, c(8, 1)));
  ok(S.canTab(st, 1, c(13, 2)) && !S.canTab(st, 1, c(12, 2)));
  st.tab[2] = [{ c: c(9, 1), up: false }]; ok(!S.canTab(st, 2, c(8, 0)), 'cannot build on a face-down card');
});
t('foundations build up by suit from the ace', () => { const st = empty(); ok(S.canFound(st, c(1, 2)) && !S.canFound(st, c(2, 2))); st.found[2] = [c(1, 2)]; ok(S.canFound(st, c(2, 2)) && !S.canFound(st, c(2, 1))); });
t('moving a run moves every card and turns up the card beneath (+5)', () => {
  const st = empty(); st.tab[0] = [{ c: c(3, 0), up: false }, { c: c(9, 0), up: true }, { c: c(8, 1), up: true }]; st.tab[1] = [{ c: c(10, 1), up: true }];
  const r = S.apply(st, { t: 't2t', from: 0, n: 2, to: 1 }); ok(r); eq(st.tab[1].map((x) => cards.id(x.c)), ['10h', '9s', '8h']); eq(st.tab[0].map((x) => x.up), [true]); eq(st.score, 5);
});
t('illegal moves are refused and change nothing', () => { const st = empty(); st.tab[0] = [{ c: c(5, 0), up: true }]; st.tab[1] = [{ c: c(9, 0), up: true }]; const before = JSON.stringify(st); eq(S.apply(st, { t: 't2t', from: 0, n: 1, to: 1 }), false); eq(JSON.stringify(st), before); });
t('draw one and draw three; recycling the waste costs points in draw one', () => {
  const d1 = S.deal(5, 1); S.apply(d1, { t: 'draw' }); eq([d1.waste.length, d1.stock.length], [1, 23]); const d3 = S.deal(5, 3); S.apply(d3, { t: 'draw' }); eq([d3.waste.length, d3.stock.length], [3, 21]);
  const st = empty(); st.waste = [c(2, 0), c(3, 0)]; st.score = 250; S.apply(st, { t: 'recycle' }); eq(st.stock.map(cards.id), ['3s', '2s'], 'the waste is turned over'); eq(st.score, 150); eq(st.passes, 1);
});
t('foundation to tableau costs 15, waste to foundation earns 10, a king may fill an empty column', () => {
  const st = empty(); st.found[0] = [c(1, 0), c(2, 0)]; st.tab[0] = [{ c: c(3, 1), up: true }]; st.score = 100; S.apply(st, { t: 'f2t', suit: 0, to: 0 }); eq(st.score, 85); eq(st.tab[0].length, 2);
  const w = empty(); w.waste = [c(1, 2)]; S.apply(w, { t: 'w2f' }); eq(w.score, 10); const k = empty(); k.waste = [c(13, 3)]; ok(S.apply(k, { t: 'w2t', to: 4 })); eq(k.tab[4].length, 1);
});
t('hint prefers a foundation move and never suggests an illegal one; won() and auto-complete', () => {
  const st = empty(); st.waste = [c(1, 0)]; st.tab[0] = [{ c: c(5, 0), up: true }]; eq(S.hint(st).t, 'w2f');
  const d = S.deal(99, 1); for (let i = 0; i < 40; i++) { const h = S.hint(d); if (!h) break; ok(S.valid(d, h), 'hint legal'); S.apply(d, h); } ok(intact(d));
  const w = empty(); w.found = [0, 1, 2, 3].map((s) => Array.from({ length: 13 }, (_, i) => c(i + 1, s))); ok(S.won(w));
  const a = empty(); a.tab[0] = [{ c: c(2, 0), up: true }, { c: c(1, 0), up: true }]; a.found[0] = []; let guard = 0; ok(S.allUp(a)); while (S.autoStep(a) && guard++ < 10) S.apply(a, S.autoStep(a)); eq(a.found[0].map((x) => x.r), [1, 2]);
});

console.log('simulation');
t('a greedy player on 300 random deals never reaches an illegal or inconsistent state (and wins some)', () => {
  let wins = 0, plies = 0;
  for (let g = 0; g < 300; g++) {
    const st = S.deal(g + 1, g % 2 ? 3 : 1); let stall = 0, last = S.cardsOf(st).length;
    for (let i = 0; i < 600 && !S.won(st); i++) {
      const h = S.hint(st); if (!h) break; if (h.t === 'recycle') { if (++stall > 6) break; } else if (h.t !== 'draw') stall = 0;
      ok(S.apply(st, h), 'hint move applied'); plies++; if (i % 25 === 0) ok(S.cardsOf(st).length === 52, 'card count');
    }
    ok(intact(st), 'deal ' + g + ' intact'); if (S.won(st)) wins++;
  }
  console.log('       greedy hints won ' + wins + ' of 300 deals in ' + plies + ' moves (classic odds for a simple strategy: a few percent)');
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
