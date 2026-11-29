// Poker tests: evaluator, category frequencies, betting engine (side pots), computer players, tournament simulation. Run: node parlor/tests/poker.test.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const cards = require(path.join(here, '..', 'js', 'cards.js'));
const K = require(path.join(here, '..', 'js', 'poker-core.js'));
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').join('\n       ')); } };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'expected equal') + '\n  got:      ' + JSON.stringify(a) + '\n  expected: ' + JSON.stringify(b)); };
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const SU = { s: 0, h: 1, d: 2, c: 3 }, RK = { A: 1, T: 10, J: 11, Q: 12, K: 13 };
const C = (str) => str.trim().split(/\s+/).map((x) => ({ r: RK[x[0]] || +x[0], s: SU[x[1]] }));
const sc = (str) => K.evaluate(C(str));

console.log('hand evaluation');
t('categories are recognised from seven cards', () => {
  const cat = (s) => K.category(sc(s));
  eq(cat('2c 5d 9h Js Kc 3d 7h'), 0); eq(cat('2c 2d 9h Js Kc 3d 7h'), 1); eq(cat('2c 2d 9h 9s Kc 3d 7h'), 2); eq(cat('2c 2d 2h Js Kc 3d 7h'), 3); eq(cat('5c 6d 7h 8s 9c Kd 2h'), 4);
  eq(cat('2c 5c 9c Jc Kc 3d 7h'), 5); eq(cat('2c 2d 2h Js Jc 3d 7h'), 6); eq(cat('2c 2d 2h 2s Kc 3d 7h'), 7); eq(cat('5c 6c 7c 8c 9c Kd 2h'), 8);
});
t('wheel straight (A-2-3-4-5) is the lowest straight; steel wheel; royal flush', () => {
  ok(sc('Ac 2d 3h 4s 5c Kd 9h') < sc('2c 3d 4h 5s 6c Kd 9h')); eq(K.describe(sc('Ac 2d 3h 4s 5c Kd 9h')), 'Straight, Five high'); eq(K.describe(sc('Ac 2c 3c 4c 5c Kd 9h')), 'Straight flush, Five high'); eq(K.describe(sc('Ac Kc Qc Jc Tc 2d 9h')), 'Royal flush');
});
t('ranking order and kickers', () => {
  ok(sc('As Ad 5c 6d 9h Jc 2s') > sc('Ks Kd 5c 6d 9h Jc 2s'), 'aces beat kings'); ok(sc('As Ad Kc 6d 9h Jc 2s') > sc('As Ad Qc 6d 9h Jc 2s'), 'kicker decides');
  ok(K.category(sc('2s 2d 2c Ad Ah 9h 3s')) === 6 && K.category(sc('As Ad Ac 2d 3h 9h 5s')) === 3);
  ok(sc('As Ks Qs Js 9s 2d 3d') > sc('Ah Kh Qh Jc 9c 2s 3s') && K.category(sc('As Ks Qs Js 9s 2d 3d')) === 5, 'a flush beats a straight-less hand');
  eq(sc('As Kd 9c 7h 4s 3d 2c'), sc('Ah Kc 9d 7s 4c 3h 2d'), 'suits never break ties');
  ok(sc('As Ad Ac Kd Kh Qc Qs') > sc('Ks Kd Kc Ad Ah Qc Qs'), 'two trips: the higher trips fills the house');
});
t('two pair uses the best kicker even from a third pair; full house picks the best pair', () => {
  eq(K.describe(sc('Ks Kd 9c 9h 4s 4d 2c')), 'Two pair, Kings and Nines'); ok(sc('Ks Kd 9c 9h 4s 4d Ac') > sc('Ks Kd 9c 9h 4s 4d 2c'), 'ace kicker beats a third pair');
  eq(K.describe(sc('Ks Kd Kc 9h 9s 4d 4c')), 'Full house, Kings full of Nines');
});
t('describe covers every category', () => { for (const s of ['2c 5d 9h Js Kc 3d 7h', '2c 2d 9h Js Kc 3d 7h', '2c 2d 2h Js Kc 3d 7h', '5c 6d 7h 8s 9c Kd 2h', '2c 5c 9c Jc Kc 3d 7h', '2c 2d 2h 2s Kc 3d 7h']) ok(K.describe(sc(s)).length > 5); });

console.log('frequencies (seven-card hands, 400,000 deals)');
t('category frequencies match the published seven-card odds', () => {
  const rng = cards.mulberry(7), N = 400000, cnt = new Array(9).fill(0), deck = cards.newDeck(1);
  for (let i = 0; i < N; i++) { for (let j = 0; j < 7; j++) { const k = j + Math.floor(rng() * (52 - j)); const x = deck[j]; deck[j] = deck[k]; deck[k] = x; } cnt[K.category(K.evaluate(deck.slice(0, 7)))]++; }
  const exp = [17.4, 43.8, 23.5, 4.83, 4.62, 3.03, 2.60, 0.168, 0.0311], tol = [0.5, 0.6, 0.5, 0.15, 0.15, 0.12, 0.12, 0.05, 0.03];
  const got = cnt.map((c) => c / N * 100); console.log('       ' + K.CATS.map((n, i) => n + ' ' + got[i].toFixed(2) + '%').join(' | '));
  exp.forEach((e, i) => ok(Math.abs(got[i] - e) <= tol[i], K.CATS[i] + ' ' + got[i].toFixed(3) + '% vs ' + e + '%'));
});
t('equity: aces against one random hand is about 85 percent; 7-2 offsuit about 35', () => {
  const rng = cards.mulberry(3); const a = K.equity(C('As Ah'), [], 1, 6000, rng), b = K.equity(C('7c 2d'), [], 1, 6000, rng); console.log('       AA ' + (a * 100).toFixed(1) + '%, 72o ' + (b * 100).toFixed(1) + '%');
  ok(a > 0.82 && a < 0.88, 'AA ' + a); ok(b > 0.31 && b < 0.39, '72o ' + b);
});

console.log('betting engine');
const stackDeck = (holes, board) => { const d = []; const pushAll = [];
  // dealing order: first card to each player in seat order, then second card; then burn+flop(3), burn+turn, burn+river
  const first = holes.map((h) => h[0]), second = holes.map((h) => h[1]); const seq = [...first, ...second, { r: 2, s: 0 }, board[0], board[1], board[2], { r: 2, s: 1 }, board[3], { r: 2, s: 2 }, board[4]]; return seq.reverse(); };
const mk = (stacks, deck, extra) => new K.Table(Object.assign({ players: stacks.map((s, i) => ({ name: 'P' + i })), stack: 1000, deck }, extra));
t('everyone folds to the big blind: the blinds go to the winner and chips are conserved', () => {
  const tb = new K.Table({ players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], stack: 1000, rng: cards.mulberry(1) }); tb.startHand(); const tot = tb.chipsTotal();
  eq(tb.button, 0); eq([tb.sbSeat, tb.bbSeat], [1, 2]); eq(tb.toAct, 0); tb.act(0, 'fold'); tb.act(1, 'fold'); eq(tb.phase, 'show'); eq(tb.chipsTotal(), tot); eq(tb.players[2].stack, 1010); eq(tb.players[1].stack, 990);
});
t('heads-up: the button posts the small blind and acts first before the flop, last after it', () => {
  const tb = new K.Table({ players: [{ name: 'a' }, { name: 'b' }], stack: 1000, rng: cards.mulberry(2) }); tb.startHand(); eq(tb.sbSeat, tb.button); eq(tb.toAct, tb.button); tb.act(tb.toAct, 'call'); tb.act(tb.toAct, 'check'); eq(tb.street, 'flop'); eq(tb.toAct, tb.bbSeat);
});
t('raise rules: minimum raise enforced, big blind gets an option, check-raise works', () => {
  const tb = new K.Table({ players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], stack: 1000, rng: cards.mulberry(3) }); tb.startHand();
  let threw = false; try { tb.act(0, 'raise', 30); } catch (e) { threw = true; } ok(threw, 'a raise to 30 (less than 40) is illegal'); tb.act(0, 'call'); tb.act(1, 'call'); eq(tb.toAct, 2, 'the big blind may still act'); tb.act(2, 'raise', 100); eq(tb.toAct, 0); tb.act(0, 'call'); tb.act(1, 'fold'); eq(tb.street, 'flop');
  eq(tb.toAct, 2, 'first to act after the flop is the first live seat left of the button (seat 1 folded)'); tb.act(2, 'check'); tb.act(0, 'raise', 60); eq(tb.toAct, 2); tb.act(2, 'call'); eq(tb.street, 'turn');
});
t('side pots: a short all-in wins only the main pot; the others contest the rest', () => {
  const H = [C('As Ad'), C('Ks Kd'), C('Qs Qd')], B = C('2c 7h 9d 3s Jc'), tb = new K.Table({ players: [{ name: 'short' }, { name: 'mid' }, { name: 'big' }], stack: 1000, deck: stackDeck(H, B) });
  tb.players[0].stack = 100; tb.players[1].stack = 400; tb.players[2].stack = 1000; tb.startHand(); const tot = tb.chipsTotal();
  // button = seat 0 (first hand), sb = 1, bb = 2; first to act is seat 0
  tb.act(0, 'raise', 100); tb.act(1, 'raise', 400); tb.act(2, 'call'); eq(tb.phase, 'show'); eq(tb.chipsTotal(), tot, 'chips conserved');
  const r = tb.result; eq(r.pots.map((p) => p.amount), [300, 600]); eq(r.pots[0].winners, [0], 'aces win the main pot'); eq(r.pots[1].winners, [1], 'kings win the side pot'); eq(tb.players[0].stack, 300); eq(tb.players[1].stack, 600); eq(tb.players[2].stack, 600);
});
t('a tied pot is split between the winners', () => {
  const H = [C('As Kd'), C('Ac Kh'), C('2s 3d')], B = C('Qc Jh Td 4s 5c'), tb = new K.Table({ players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], stack: 1000, deck: stackDeck(H, B) });
  tb.startHand(); tb.act(0, 'call'); tb.act(1, 'call'); tb.act(2, 'check'); while (tb.phase === 'bet') { tb.act(tb.toAct, 'check'); } const r = tb.result; ok(r.pots[0].winners.length === 2); eq(tb.chipsTotal(), 3000); eq([tb.players[0].stack, tb.players[1].stack, tb.players[2].stack], [1010, 1010, 980], 'each tied player gets half of the 60 pot');
});
t('everyone all-in preflop runs the board out and awards correctly', () => {
  const H = [C('As Ad'), C('Ks Kd'), C('Qs Qd')], B = C('2c 7h 9d 3s Jc'), tb = new K.Table({ players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], stack: 500, deck: stackDeck(H, B) });
  tb.startHand(); tb.act(0, 'raise', 500); tb.act(1, 'call'); tb.act(2, 'call'); eq(tb.phase, 'show'); eq(tb.board.length, 5); eq(tb.players[0].stack, 1500); ok(tb.players[1].out && tb.players[2].out); ok(tb.over());
});

console.log('simulation');
t('computer players: 30 tournaments of 4 never break chip conservation, never stall, and always produce one winner', () => {
  let hands = 0, actions = 0, t0 = Date.now(); const styles = ['rock', 'shark', 'calling', 'maniac'], wins = { rock: 0, shark: 0, calling: 0, maniac: 0 };
  for (let g = 0; g < 30; g++) {
    const rng = cards.mulberry(1000 + g), tb = new K.Table({ players: styles.map((s, i) => ({ name: s, style: s })), stack: 1500, rng, handsPerLevel: 6 }); const total = tb.chipsTotal();
    while (!tb.over() && hands < 100000) {
      tb.startHand(); hands++; let guard = 0;
      while (tb.phase === 'bet') { const seat = tb.toAct; ok(seat >= 0, 'someone must be to act'); const d = K.decide(tb, seat); tb.act(seat, d.action, d.amount); actions++; ok(tb.chipsTotal() === total, 'chips changed mid-hand'); ok(tb.players.every((p) => p.stack >= 0), 'negative stack'); if (++guard > 300) throw new Error('hand did not finish'); }
      ok(tb.chipsTotal() === total, 'chips lost at the end of a hand');
    }
    ok(tb.over(), 'tournament ended'); const w = tb.players.find((p) => !p.out); ok(w, 'a winner'); wins[w.name]++;
  }
  console.log('       ' + hands + ' hands, ' + actions + ' actions, ' + (Date.now() - t0) + ' ms; wins ' + JSON.stringify(wins));
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
