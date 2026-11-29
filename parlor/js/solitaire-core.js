/* PARLOR - solitaire-core.js : Klondike solitaire rules, scoring, hints. Pure logic (page and node).
 *
 * State: { stock: [card], waste: [card], found: [[card] x4] (index = suit), tab: [[{c, up}] x7], score, moves, draw: 1|3, passes, seed }
 * A card is { r: 1..13, s: 0..3 }. Scoring follows the classic "Standard" table: waste to tableau +5, to foundation +10, tableau to foundation +10,
 * turning a tableau card +5, foundation back to tableau -15, recycling the waste -100 in draw-one (draw-three: free, then -20 after three passes).
 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./cards.js') : root.Parlor.cards);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Parlor = root.Parlor || {}; root.Parlor.solitaire = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (K) {
  'use strict';
  const red = (c) => c.s === 1 || c.s === 2;
  function deal(seed, draw) {
    const d = K.shuffle(K.newDeck(1), K.mulberry(seed)), tab = [];
    for (let i = 0; i < 7; i++) { const col = []; for (let j = 0; j <= i; j++) col.push({ c: d.pop(), up: j === i }); tab.push(col); }
    return { stock: d.reverse(), waste: [], found: [[], [], [], []], tab, score: 0, moves: 0, draw: draw || 1, passes: 0, seed };
  }
  const clone = (st) => ({ stock: st.stock.slice(), waste: st.waste.slice(), found: st.found.map((f) => f.slice()), tab: st.tab.map((col) => col.map((x) => ({ c: x.c, up: x.up }))), score: st.score, moves: st.moves, draw: st.draw, passes: st.passes, seed: st.seed });
  const canFound = (st, c) => { const f = st.found[c.s]; return f.length === c.r - 1; };
  const canTab = (st, col, c) => { const t = st.tab[col]; if (!t.length) return c.r === 13; const top = t[t.length - 1]; return top.up && top.c.r === c.r + 1 && red(top.c) !== red(c); };
  const won = (st) => st.found.every((f) => f.length === 13);

  /** a move: {t:'draw'} | {t:'recycle'} | {t:'w2f'} | {t:'w2t', to} | {t:'t2f', from} | {t:'t2t', from, n, to} | {t:'f2t', suit, to} */
  function moves(st) {
    const out = [];
    if (st.stock.length) out.push({ t: 'draw' }); else if (st.waste.length) out.push({ t: 'recycle' });
    const w = st.waste[st.waste.length - 1];
    if (w) { if (canFound(st, w)) out.push({ t: 'w2f' }); for (let i = 0; i < 7; i++) if (canTab(st, i, w)) out.push({ t: 'w2t', to: i }); }
    for (let i = 0; i < 7; i++) {
      const col = st.tab[i]; if (!col.length) continue; const top = col[col.length - 1];
      if (top.up && canFound(st, top.c)) out.push({ t: 't2f', from: i });
      for (let k = 0; k < col.length; k++) { if (!col[k].up) continue; for (let j = 0; j < 7; j++) { if (j === i) continue; if (canTab(st, j, col[k].c)) { if (!(k === 0 && st.tab[j].length === 0 && col[k].c.r === 13)) out.push({ t: 't2t', from: i, n: col.length - k, to: j }); } } }
    }
    for (let s = 0; s < 4; s++) { const f = st.found[s]; if (f.length) { const c = f[f.length - 1]; for (let j = 0; j < 7; j++) if (canTab(st, j, c)) out.push({ t: 'f2t', suit: s, to: j }); } }
    return out;
  }
  const valid = (st, m) => moves(st).some((x) => x.t === m.t && x.from === m.from && x.to === m.to && x.n === m.n && x.suit === m.suit);
  /** applies a move (mutating st); returns false if it is illegal. Scoring and the turn-over bonus are included. */
  function apply(st, m) {
    if (!valid(st, m)) return false; let pts = 0, flipped = false;
    const reveal = (i) => { const col = st.tab[i]; if (col.length && !col[col.length - 1].up) { col[col.length - 1].up = true; pts += 5; flipped = true; } };
    switch (m.t) {
      case 'draw': { const n = Math.min(st.draw, st.stock.length); for (let i = 0; i < n; i++) st.waste.push(st.stock.pop()); break; }
      case 'recycle': { st.stock = st.waste.reverse(); st.waste = []; st.passes++; if (st.draw === 1) pts -= 100; else if (st.passes > 3) pts -= 20; break; }
      case 'w2f': { const c = st.waste.pop(); st.found[c.s].push(c); pts += 10; break; }
      case 'w2t': { st.tab[m.to].push({ c: st.waste.pop(), up: true }); pts += 5; break; }
      case 't2f': { const x = st.tab[m.from].pop(); st.found[x.c.s].push(x.c); pts += 10; reveal(m.from); break; }
      case 't2t': { const run = st.tab[m.from].splice(st.tab[m.from].length - m.n, m.n); st.tab[m.to].push(...run); reveal(m.from); break; }
      case 'f2t': { st.tab[m.to].push({ c: st.found[m.suit].pop(), up: true }); pts -= 15; break; }
    }
    st.score = Math.max(0, st.score + pts); st.moves++; return { pts, flipped };
  }
  /** a hint that prefers useful progress: foundation, a turned-over card, then moves that expose; draw as a last resort */
  function hint(st) {
    const ms = moves(st), score = (m) => {
      if (m.t === 'w2f' || m.t === 't2f') return 100;
      if (m.t === 't2t') { const col = st.tab[m.from], below = col.length - m.n - 1; if (below >= 0 && !col[below].up) return st.tab[m.to].length || col[col.length - m.n].c.r === 13 ? 90 : 0; return -10; }   // only moves that turn a card over are worth suggesting
      if (m.t === 'w2t') return 60; if (m.t === 'f2t') return -50; if (m.t === 'draw') return 5; if (m.t === 'recycle') return 1; return 0;
    };
    let best = null, bs = -1e9; for (const m of ms) { const s = score(m); if (s > bs) { bs = s; best = m; } } return bs > -5 ? best : null;
  }
  const allUp = (st) => !st.stock.length && !st.waste.length && st.tab.every((col) => col.every((x) => x.up));
  /** when every card is face up, the game can be finished by repeatedly moving cards to the foundations */
  function autoStep(st) { for (let i = 0; i < 7; i++) { const col = st.tab[i]; if (col.length && col[col.length - 1].up && canFound(st, col[col.length - 1].c)) return { t: 't2f', from: i }; } const w = st.waste[st.waste.length - 1]; if (w && canFound(st, w)) return { t: 'w2f' }; return null; }
  const cardsOf = (st) => [...st.stock, ...st.waste, ...st.found.flat(), ...st.tab.flat().map((x) => x.c)];
  return { red, deal, clone, moves, apply, hint, won, allUp, autoStep, canFound, canTab, cardsOf, valid };
});
