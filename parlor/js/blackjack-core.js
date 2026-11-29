/* PARLOR - blackjack-core.js : blackjack rules, hand maths, payouts and the basic-strategy chart. Pure logic (runs in the page and under node).
 * Table rules: 6 decks, dealer stands on all 17s, blackjack pays 3:2, double on any first two cards (also after a split), split up to 4 hands,
 * split aces get one card each and cannot be re-split, insurance pays 2:1, dealer peeks for blackjack, no surrender.
 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./cards.js') : root.Parlor.cards);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Parlor = root.Parlor || {}; root.Parlor.blackjack = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (cards) {
  'use strict';
  const val = (c) => (c.r === 1 ? 11 : c.r >= 10 ? 10 : c.r);
  /** { total, soft, bust, natural (two-card 21), pair } for a list of cards */
  function value(hand, fromSplit) {
    let t = 0, aces = 0; for (const c of hand) { t += val(c); if (c.r === 1) aces++; }
    while (t > 21 && aces) { t -= 10; aces--; }
    return { total: t, soft: aces > 0 && t <= 21, bust: t > 21, natural: hand.length === 2 && t === 21 && !fromSplit, pair: hand.length === 2 && val(hand[0]) === val(hand[1]) };
  }
  function makeShoe(decks, rng) { return cards.shuffle(cards.newDeck(decks || 6), rng); }
  /** dealer draws to 17 (stands on soft 17) */
  function dealerPlay(hand, shoe) { while (value(hand).total < 17) hand.push(shoe.pop()); return hand; }
  /** outcome of one player hand against the finished dealer hand: returns { result, mult } where mult is the profit multiple of the bet (1.5, 1, 0, -1) */
  function settle(player, dealer, fromSplit) {
    const p = value(player, fromSplit), d = value(dealer);
    if (p.bust) return { result: 'bust', mult: -1 };
    if (p.natural && !d.natural) return { result: 'blackjack', mult: 1.5 };
    if (d.natural && !p.natural) return { result: 'lose', mult: -1 };
    if (d.bust) return { result: 'win', mult: 1 };
    if (p.total > d.total) return { result: 'win', mult: 1 };
    if (p.total < d.total) return { result: 'lose', mult: -1 };
    return { result: 'push', mult: 0 };
  }
  /** basic strategy: returns 'H' hit, 'S' stand, 'D' double, 'P' split (already reduced to what is allowed) */
  function strategy(hand, up, can) {
    const u = val(up), v = value(hand); can = can || { double: true, split: true };
    const dbl = (a, alt) => (can.double ? a : alt);
    if (hand.length === 2 && v.pair && can.split) {
      const r = val(hand[0]);
      if (r === 11 || r === 8) return 'P'; if (r === 10) return 'S';
      if (r === 9) return [7, 10, 11].includes(u) ? 'S' : 'P';
      if (r === 7) return u <= 7 ? 'P' : 'H'; if (r === 6) return u <= 6 ? 'P' : 'H';
      if (r === 4) return u === 5 || u === 6 ? 'P' : 'H'; if (r === 3 || r === 2) return u <= 7 ? 'P' : 'H';
      // fives fall through to hard 10
    }
    const t = v.total;
    if (v.soft) {
      if (t >= 19) return 'S';
      if (t === 18) return u >= 3 && u <= 6 ? dbl('D', 'S') : u === 2 || u === 7 || u === 8 ? 'S' : 'H';
      if (t === 17) return u >= 3 && u <= 6 ? dbl('D', 'H') : 'H';
      if (t === 16 || t === 15) return u >= 4 && u <= 6 ? dbl('D', 'H') : 'H';
      return u === 5 || u === 6 ? dbl('D', 'H') : 'H';          // soft 13, 14
    }
    if (t >= 17) return 'S';
    if (t >= 13) return u <= 6 ? 'S' : 'H';
    if (t === 12) return u >= 4 && u <= 6 ? 'S' : 'H';
    if (t === 11) return u <= 10 ? dbl('D', 'H') : 'H';
    if (t === 10) return u <= 9 ? dbl('D', 'H') : 'H';
    if (t === 9) return u >= 3 && u <= 6 ? dbl('D', 'H') : 'H';
    return 'H';
  }
  const ACTION = { H: 'Hit', S: 'Stand', D: 'Double', P: 'Split' };
  return { val, value, makeShoe, dealerPlay, settle, strategy, ACTION };
});
