// Blackjack tests: hand values, settlement, strategy chart, and a Monte-Carlo house-edge estimate. Run: node parlor/tests/blackjack.test.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const cards = require(path.join(here, '..', 'js', 'cards.js'));
const B = require(path.join(here, '..', 'js', 'blackjack-core.js'));
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').join('\n       ')); } };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'expected equal') + '\n  got:      ' + JSON.stringify(a) + '\n  expected: ' + JSON.stringify(b)); };
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const H = (...rs) => rs.map((r, i) => ({ r, s: i % 4 }));

console.log('cards and shoe');
t('a 6-deck shoe has 312 cards, 24 of each rank, and shuffles deterministically with a seed', () => {
  const s = B.makeShoe(6, cards.mulberry(1)), s2 = B.makeShoe(6, cards.mulberry(1)), s3 = B.makeShoe(6, cards.mulberry(2)); eq(s.length, 312); for (let r = 1; r <= 13; r++) eq(s.filter((c) => c.r === r).length, 24); eq(s.map(cards.id), s2.map(cards.id)); ok(s.map(cards.id).join() !== s3.map(cards.id).join());
});
t('every card draws as SVG with its name', () => { for (const c of cards.newDeck(1)) { const v = cards.svg(c); ok(v.includes('<svg') && v.includes(cards.name(c)), cards.id(c)); } ok(cards.svg(null).includes('Card back')); });

console.log('hand values');
t('aces count as 11 or 1; soft totals; natural; bust', () => {
  eq(B.value(H(1, 13)).total, 21); ok(B.value(H(1, 13)).natural); eq(B.value(H(1, 6)).soft, true); eq(B.value(H(1, 6, 10)).total, 17); eq(B.value(H(1, 6, 10)).soft, false);
  eq(B.value(H(1, 1)).total, 12); eq(B.value(H(1, 1, 9)).total, 21); ok(!B.value(H(1, 13), true).natural, 'a split ace plus ten is 21, not a blackjack'); ok(B.value(H(10, 6, 8)).bust);
  ok(!B.value(H(7, 7, 7)).natural, 'three-card 21 is not a natural');
});
t('dealer stands on all 17s including soft 17, draws to 16', () => { const sh = [{ r: 5, s: 0 }, { r: 10, s: 0 }]; eq(B.dealerPlay(H(1, 6), sh.slice()).length, 2); const d = B.dealerPlay(H(10, 6), [{ r: 5, s: 1 }]); eq(B.value(d).total, 21); });

console.log('settlement');
t('payouts: win 1:1, blackjack 3:2, push 0, loss -1, bust -1, dealer natural beats a 21', () => {
  eq(B.settle(H(10, 9), H(10, 8)).mult, 1); eq(B.settle(H(1, 13), H(10, 8)).mult, 1.5); eq(B.settle(H(10, 8), H(10, 8)).mult, 0); eq(B.settle(H(10, 7), H(10, 8)).mult, -1);
  eq(B.settle(H(10, 6, 8), H(10, 8)).mult, -1); eq(B.settle(H(7, 7, 7), H(1, 13)).mult, -1); eq(B.settle(H(1, 13), H(1, 12)).mult, 0); eq(B.settle(H(10, 8), H(10, 6, 8)).mult, 1);
  eq(B.settle(H(1, 13), H(10, 8), true).mult, 1, 'a split 21 pays 1:1, not 3:2');
});

console.log('basic strategy chart (S17, DAS)');
const act = (hand, up, can) => B.strategy(hand, { r: up, s: 0 }, can);
t('hard totals', () => { eq(act(H(10, 6), 10), 'H'); eq(act(H(10, 6), 6), 'S'); eq(act(H(10, 2), 4), 'S'); eq(act(H(10, 2), 2), 'H'); eq(act(H(5, 6), 6), 'D'); eq(act(H(5, 6), 1), 'H'); eq(act(H(5, 5), 9), 'D'); eq(act(H(5, 5), 10), 'H'); eq(act(H(5, 4), 3), 'D'); eq(act(H(5, 4), 7), 'H'); eq(act(H(10, 7), 1), 'S'); });
t('soft totals', () => { eq(act(H(1, 7), 6), 'D'); eq(act(H(1, 7), 9), 'H'); eq(act(H(1, 7), 7), 'S'); eq(act(H(1, 8), 6), 'S'); eq(act(H(1, 6), 4), 'D'); eq(act(H(1, 6), 7), 'H'); eq(act(H(1, 2), 5), 'D'); eq(act(H(1, 2), 2), 'H'); });
t('pairs', () => { eq(act(H(1, 1), 10), 'P'); eq(act(H(8, 8), 10), 'P'); eq(act(H(10, 10), 6), 'S'); eq(act(H(9, 9), 7), 'S'); eq(act(H(9, 9), 6), 'P'); eq(act(H(7, 7), 8), 'H'); eq(act(H(6, 6), 7), 'H'); eq(act(H(5, 5), 6), 'D'); });
t('falls back when double or split is not allowed', () => { eq(act(H(5, 6), 6, { double: false, split: true }), 'H'); eq(act(H(1, 7), 6, { double: false, split: true }), 'S'); eq(act(H(8, 8), 10, { double: true, split: false }), 'H'); });

console.log('house edge simulation (information, and a sanity bound)');
t('basic strategy over 600,000 rounds lands near the textbook edge for these rules (about 0.4 to 0.6 percent)', () => {
  const rng = cards.mulberry(20260101); let shoe = B.makeShoe(6, rng), net = 0, rounds = 600000, staked = 0;
  const draw = () => { if (shoe.length < 80) shoe = B.makeShoe(6, rng); return shoe.pop(); };
  for (let k = 0; k < rounds; k++) {
    const player = [draw()], dealer = [draw()]; player.push(draw()); dealer.push(draw());
    const hands = [{ cards: player, bet: 1, split: false, aces: false }]; const dUp = dealer[0], dNat = B.value(dealer).natural;
    if (dNat) { for (const h of hands) { staked += h.bet; net += B.settle(h.cards, dealer, false).mult * h.bet; } continue; }
    for (let i = 0; i < hands.length; i++) {
      const h = hands[i]; if (B.value(h.cards, h.split).natural) continue;
      for (;;) {
        if (h.aces && h.cards.length >= 2) break;
        const can = { double: h.cards.length === 2, split: h.cards.length === 2 && h.cards[0].r === h.cards[1].r || (h.cards.length === 2 && B.val(h.cards[0]) === B.val(h.cards[1])) };
        if (hands.length >= 4) can.split = false; if (h.aces) can.split = false;
        const a = B.strategy(h.cards, dUp, can);
        if (a === 'S') break;
        if (a === 'H') { h.cards.push(draw()); if (B.value(h.cards).bust) break; continue; }
        if (a === 'D') { h.cards.push(draw()); h.bet *= 2; break; }
        if (a === 'P') { const c2 = h.cards.pop(); const isAce = c2.r === 1; h.cards.push(draw()); hands.push({ cards: [c2, draw()], bet: 1, split: true, aces: isAce }); h.split = true; h.aces = isAce; if (isAce) break; continue; }
      }
    }
    if (hands.some((h) => !B.value(h.cards).bust)) B.dealerPlay(dealer, { pop: draw });
    for (const h of hands) { staked += h.bet; net += B.settle(h.cards, dealer, h.split).mult * h.bet; }
  }
  const edge = -net / rounds * 100; console.log('       edge ' + edge.toFixed(2) + '% of the initial bet over ' + rounds + ' rounds (staked ' + staked + ')');
  ok(edge > -0.3 && edge < 1.2, 'edge ' + edge.toFixed(2) + '% is outside a sane range for basic strategy (a bug in the rules or the chart)');
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
