/* PARLOR - poker-core.js : Texas hold'em. A seven-card hand evaluator, a Monte-Carlo equity estimator, a no-limit betting engine with side pots,
 * and computer opponents with different styles. Pure logic: runs in the page and under node (tests/poker.test.mjs).
 *
 * Card = { r: 1..13 (1 = Ace), s: 0..3 }. Scores are integers: bigger is better; score >> 20 is the category 0..8
 * (high card, pair, two pair, trips, straight, flush, full house, quads, straight flush).
 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./cards.js') : root.Parlor.cards);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Parlor = root.Parlor || {}; root.Parlor.poker = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (cards) {
  'use strict';
  const CATS = ['High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight', 'Flush', 'Full house', 'Four of a kind', 'Straight flush'];
  const RN = ['', '', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'], RNP = ['', '', 'Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces'];
  const hi = (c) => (c.r === 1 ? 14 : c.r);
  const pack = (cat, ks) => { let s = cat << 20; for (let i = 0; i < 5; i++) s |= (ks[i] || 0) << (16 - i * 4); return s; };      // 5 kickers of 4 bits (ranks 2..14 fit in 4 bits as r-1... see below)
  // ranks are 2..14: store r - 1 (1..13) in four bits so 14 fits
  const P5 = (cat, ks) => pack(cat, ks.map((k) => k - 1));

  /** best five-card score from up to seven cards */
  function evaluate(cs) {
    const cnt = new Array(15).fill(0), suit = [[], [], [], []];
    for (const c of cs) { const r = hi(c); cnt[r]++; suit[c.s].push(r); }
    const straightHigh = (has) => { for (let h = 14; h >= 5; h--) { let ok = true; for (let k = 0; k < 5; k++) { const r = h - k === 1 ? 14 : h - k; if (!has(r)) { ok = false; break; } } if (ok) return h; } return 0; };
    for (let s = 0; s < 4; s++) if (suit[s].length >= 5) {
      const set = new Set(suit[s]), sf = straightHigh((r) => set.has(r)); if (sf) return P5(8, [sf]);
      const top = suit[s].slice().sort((a, b) => b - a).slice(0, 5); return P5(5, top);
    }
    const quads = [], trips = [], pairs = [], singles = [];
    for (let r = 14; r >= 2; r--) { if (cnt[r] === 4) quads.push(r); else if (cnt[r] === 3) trips.push(r); else if (cnt[r] === 2) pairs.push(r); else if (cnt[r] === 1) singles.push(r); }
    if (quads.length) { const kick = [...trips, ...pairs, ...singles].sort((a, b) => b - a)[0]; return P5(7, [quads[0], kick]); }
    if (trips.length && (trips.length > 1 || pairs.length)) { const pr = trips.length > 1 ? Math.max(trips[1], pairs[0] || 0) : pairs[0]; return P5(6, [trips[0], pr]); }
    const st = straightHigh((r) => cnt[r] > 0); if (st) return P5(4, [st]);
    if (trips.length) return P5(3, [trips[0], ...singles.concat(pairs).sort((a, b) => b - a).slice(0, 2)]);
    if (pairs.length >= 2) { const kick = [...pairs.slice(2), ...singles].sort((a, b) => b - a)[0]; return P5(2, [pairs[0], pairs[1], kick]); }
    if (pairs.length === 1) return P5(1, [pairs[0], ...singles.slice(0, 3)]);
    return P5(0, singles.slice(0, 5));
  }
  const category = (score) => score >> 20;
  const kicker = (score, i) => ((score >> (16 - i * 4)) & 15) + 1;
  /** a human description such as "Full house, Kings full of Fives" */
  function describe(score) {
    const c = category(score), k = (i) => kicker(score, i);
    switch (c) {
      case 8: return k(0) === 14 ? 'Royal flush' : 'Straight flush, ' + RN[k(0)] + ' high';
      case 7: return 'Four of a kind, ' + RNP[k(0)];
      case 6: return 'Full house, ' + RNP[k(0)] + ' full of ' + RNP[k(1)];
      case 5: return 'Flush, ' + RN[k(0)] + ' high';
      case 4: return 'Straight, ' + RN[k(0)] + ' high';
      case 3: return 'Three of a kind, ' + RNP[k(0)];
      case 2: return 'Two pair, ' + RNP[k(0)] + ' and ' + RNP[k(1)];
      case 1: return 'Pair of ' + RNP[k(0)];
      default: return 'High card, ' + RN[k(0)];
    }
  }

  /** estimated chance that `hole` wins (ties count half) against nOpp random hands, completing the board at random */
  function equity(hole, board, nOpp, trials, rng) {
    const f = rng || Math.random, used = new Set(hole.concat(board).map(cards.id)), deck = cards.newDeck(1).filter((c) => !used.has(cards.id(c)));
    let win = 0; const need = 5 - board.length, n = deck.length;
    for (let t = 0; t < trials; t++) {
      const take = need + nOpp * 2; for (let i = 0; i < take; i++) { const j = i + Math.floor(f() * (n - i)); const x = deck[i]; deck[i] = deck[j]; deck[j] = x; }
      const full = board.concat(deck.slice(0, need)), mine = evaluate(hole.concat(full)); let best = 0, ties = 0;
      for (let o = 0; o < nOpp; o++) { const sc = evaluate([deck[need + o * 2], deck[need + o * 2 + 1]].concat(full)); if (sc > best) { best = sc; ties = 1; } else if (sc === best) ties++; }
      if (mine > best) win += 1; else if (mine === best) win += 1 / (ties + 1);
    }
    return win / trials;
  }

  /* ------------------------------------------------------------------ the table */
  const LEVELS = [[10, 20], [15, 30], [25, 50], [50, 100], [75, 150], [100, 200], [150, 300], [200, 400], [300, 600], [500, 1000]];
  const STYLES = { rock: { tight: 0.8, aggr: 0.35, bluff: 0.05 }, shark: { tight: 0.55, aggr: 0.75, bluff: 0.14 }, calling: { tight: 0.15, aggr: 0.2, bluff: 0.03 }, maniac: { tight: 0.1, aggr: 0.95, bluff: 0.3 } };

  class Table {
    constructor(opts) {
      this.rng = opts.rng || Math.random; this.fixedDeck = opts.deck || null; this.handsPerLevel = opts.handsPerLevel || 8; this.level = 0; this.handNo = 0; this.log = []; this.board = []; this.deck = []; this.phase = 'idle'; this.button = -1; this.toAct = -1; this.result = null;
      this.players = opts.players.map((p, i) => ({ id: i, name: p.name, human: !!p.human, style: p.style || 'shark', stack: opts.stack || 1500, hole: [], bet: 0, total: 0, folded: false, allIn: false, out: false, acted: false, locked: false, last: '' }));
      this.sb = LEVELS[0][0]; this.bb = LEVELS[0][1]; this.currentBet = 0; this.minRaise = this.bb; this.street = 'pre';
    }
    emit(e) { this.log.push(e); }
    live() { return this.players.filter((p) => !p.out); }
    inHand() { return this.players.filter((p) => !p.out && !p.folded); }
    potTotal() { return this.players.reduce((a, p) => a + p.total, 0); }
    chipsTotal() { return this.players.reduce((a, p) => a + p.stack + p.total, 0); }
    next(from, pred) { const n = this.players.length; for (let k = 1; k <= n; k++) { const s = (from + k) % n; if (pred(this.players[s])) return s; } return -1; }
    post(p, amt) { const a = Math.min(amt, p.stack); p.stack -= a; p.bet += a; p.total += a; if (!p.stack) p.allIn = true; return a; }

    startHand() {
      const alive = this.live().filter((p) => p.stack > 0); this.players.forEach((p) => { if (p.stack <= 0) p.out = true; });
      if (alive.length < 2) { this.phase = 'over'; return false; }
      this.handNo++; if (this.handNo > 1 && (this.handNo - 1) % this.handsPerLevel === 0 && this.level < LEVELS.length - 1) { this.level++; this.emit({ type: 'level', level: this.level, sb: LEVELS[this.level][0], bb: LEVELS[this.level][1] }); }
      [this.sb, this.bb] = LEVELS[this.level]; this.result = null; this.board = []; this.street = 'pre'; this.phase = 'bet';
      this.players.forEach((p) => { p.hole = []; p.bet = 0; p.total = 0; p.folded = p.out; p.allIn = false; p.acted = false; p.locked = false; p.last = ''; });
      this.button = this.next(this.button, (p) => !p.out);
      const heads = alive.length === 2; const sbSeat = heads ? this.button : this.next(this.button, (p) => !p.out), bbSeat = this.next(sbSeat, (p) => !p.out);
      this.deck = this.fixedDeck ? this.fixedDeck.slice() : cards.shuffle(cards.newDeck(1), this.rng); for (let r = 0; r < 2; r++) for (const p of this.players) if (!p.out) p.hole.push(this.deck.pop());
      this.post(this.players[sbSeat], this.sb); this.post(this.players[bbSeat], this.bb); this.currentBet = this.bb; this.minRaise = this.bb; this.sbSeat = sbSeat; this.bbSeat = bbSeat;
      this.emit({ type: 'deal', hand: this.handNo, button: this.button, sb: sbSeat, bb: bbSeat });
      this.toAct = this.next(bbSeat, (p) => this.needs(p)); if (this.toAct < 0 || this.soleCanActMatched()) { this.toAct = -1; this.advance(); }
      return true;
    }
    needs(p) { return !p.out && !p.folded && !p.allIn && (!p.acted || p.bet < this.currentBet); }
    legal(seat) {
      const p = this.players[seat], toCall = Math.max(0, this.currentBet - p.bet), callAmt = Math.min(toCall, p.stack);
      const canRaise = p.stack > toCall && !p.locked, minTo = Math.min(p.bet + p.stack, this.currentBet + this.minRaise), maxTo = p.bet + p.stack;
      return { toCall, callAmt, canCheck: toCall === 0, canRaise, minRaiseTo: minTo, maxRaiseTo: maxTo, allInCall: toCall >= p.stack && toCall > 0 };
    }
    /** action: 'fold' | 'check' | 'call' | 'raise' (amount = total bet for the street, "raise to"). Throws on an illegal action. */
    act(seat, action, amount) {
      if (this.phase !== 'bet' || seat !== this.toAct) throw new Error('not this player\'s turn');
      const p = this.players[seat], L = this.legal(seat);
      if (action === 'fold') { p.folded = true; p.last = 'fold'; this.emit({ type: 'action', seat, action: 'fold' }); }
      else if (action === 'check') { if (!L.canCheck) throw new Error('cannot check'); p.last = 'check'; this.emit({ type: 'action', seat, action: 'check' }); }
      else if (action === 'call') { if (L.canCheck) { p.last = 'check'; this.emit({ type: 'action', seat, action: 'check' }); } else { const a = this.post(p, L.callAmt); p.last = p.allIn ? 'all-in' : 'call'; this.emit({ type: 'action', seat, action: p.allIn ? 'allin' : 'call', amount: a }); } }
      else if (action === 'raise') {
        if (!L.canRaise) throw new Error('cannot raise'); let to = Math.round(amount); if (to > L.maxRaiseTo) to = L.maxRaiseTo; if (to < L.minRaiseTo && to < L.maxRaiseTo) throw new Error('raise too small (minimum ' + L.minRaiseTo + ')');
        const add = to - p.bet, raiseBy = to - this.currentBet, wasBet = this.currentBet === 0; this.post(p, add);
        if (raiseBy >= this.minRaise) { this.minRaise = raiseBy; this.players.forEach((o) => { if (o !== p && !o.out && !o.folded && !o.allIn) { o.acted = false; o.locked = false; } }); }
        else this.players.forEach((o) => { if (o !== p && o.acted && !o.out && !o.folded && !o.allIn) o.locked = true; });
        this.currentBet = Math.max(this.currentBet, p.bet); p.last = p.allIn ? 'all-in' : wasBet ? 'bet' : 'raise';
        this.emit({ type: 'action', seat, action: p.allIn ? 'allin' : 'raise', amount: add, to: p.bet });
      } else throw new Error('unknown action');
      p.acted = true; this.advance();
    }
    advance() {
      for (;;) {
        const inh = this.inHand();
        if (inh.length === 1) return this.award([inh[0]], true);
        const need = this.players.findIndex((p) => this.needs(p));
        if (need >= 0 && !this.soleCanActMatched()) { this.toAct = this.next(this.toAct < 0 ? this.button : this.toAct, (p) => this.needs(p)); if (this.toAct >= 0) return; }
        // betting round complete
        this.players.forEach((p) => { p.bet = 0; p.acted = false; p.locked = false; }); this.currentBet = 0; this.minRaise = this.bb;
        const canAct = this.players.filter((p) => !p.out && !p.folded && !p.allIn);
        if (this.street === 'river') return this.showdown();
        this.street = { pre: 'flop', flop: 'turn', turn: 'river' }[this.street]; const n = this.street === 'flop' ? 3 : 1; this.deck.pop(); for (let i = 0; i < n; i++) this.board.push(this.deck.pop());
        this.emit({ type: 'street', street: this.street, board: this.board.slice() });
        if (canAct.length < 2) { this.toAct = -1; continue; }                       // everyone else is all-in: run the board out
        this.toAct = this.next(this.button, (p) => this.needs(p)); return;
      }
    }
    soleCanActMatched() { const can = this.players.filter((p) => !p.out && !p.folded && !p.allIn); return can.length === 1 && can[0].bet >= this.currentBet; }

    pots() {
      const live = this.players.filter((p) => p.total > 0), levels = [...new Set(live.map((p) => p.total))].sort((a, b) => a - b), pots = []; let prev = 0;
      for (const lv of levels) {
        let amount = 0; for (const p of live) amount += Math.max(0, Math.min(p.total, lv) - prev);
        const elig = this.players.filter((p) => !p.folded && !p.out && p.total >= lv).map((p) => p.id);
        if (elig.length === 0 && pots.length) pots[pots.length - 1].amount += amount; else pots.push({ amount, eligible: elig }); prev = lv;
      }
      // a leading pot with no eligible player (cannot normally happen) is merged forward
      while (pots.length > 1 && pots[0].eligible.length === 0) { pots[1].amount += pots[0].amount; pots.shift(); }
      return pots;
    }
    award(winners, uncontested) {
      const hands = {}, results = [];
      if (uncontested) { const w = winners[0], amt = this.potTotal(); w.stack += amt; results.push({ amount: amt, winners: [w.id], eligible: [w.id] }); this.players.forEach((p) => { p.total = 0; }); }
      else {
        for (const p of this.inHand()) hands[p.id] = { score: evaluate(p.hole.concat(this.board)) };
        for (const pot of this.pots()) {
          let best = -1, win = []; for (const id of pot.eligible) { const sc = hands[id].score; if (sc > best) { best = sc; win = [id]; } else if (sc === best) win.push(id); }
          const share = Math.floor(pot.amount / win.length); let rem = pot.amount - share * win.length; const order = win.slice().sort((a, b) => ((a - this.button - 1 + 99) % this.players.length) - ((b - this.button - 1 + 99) % this.players.length));
          for (const id of order) { this.players[id].stack += share + (rem-- > 0 ? 1 : 0); } results.push({ amount: pot.amount, winners: order, eligible: pot.eligible, best });
        }
        this.players.forEach((p) => { p.total = 0; });
        for (const id of Object.keys(hands)) hands[id].name = describe(hands[id].score);
      }
      this.phase = 'show'; this.toAct = -1; this.result = { pots: results, hands, uncontested: !!uncontested, board: this.board.slice() };
      this.players.forEach((p) => { if (p.stack <= 0) p.out = true; this.players[p.id].allIn = false; });
      this.emit({ type: 'award', result: this.result });
    }
    showdown() { this.emit({ type: 'showdown' }); this.award(this.inHand(), false); }
    over() { return this.live().length < 2; }
  }

  /* ------------------------------------------------------------------ computer players */
  function decide(t, seat) {
    const p = t.players[seat], L = t.legal(seat), st = STYLES[p.style] || STYLES.shark, f = t.rng, pot = t.potTotal(), nOpp = Math.max(1, t.inHand().length - 1);
    const eq = equity(p.hole, t.board, nOpp, t.street === 'pre' ? 260 : 220, f), needed = L.toCall / (pot + L.toCall || 1), pre = t.street === 'pre';
    const size = (frac) => { const to = Math.round(t.currentBet + Math.max(t.minRaise, frac * (pot + L.toCall))); return Math.max(L.minRaiseTo, Math.min(L.maxRaiseTo, to)); };
    const mult = 1 - 0.07 * (nOpp - 1);                              // equity against a random hand overstates strength against several
    const e = eq * (nOpp > 1 ? mult + (1 - mult) * 0.25 : 1);
    if (L.canCheck) {
      if (e > 0.62 - 0.1 * st.aggr && L.canRaise && f() < 0.35 + 0.6 * st.aggr) return { action: 'raise', amount: size(e > 0.78 ? 0.85 : 0.55) };
      if (L.canRaise && !pre && f() < st.bluff * 0.5) return { action: 'raise', amount: size(0.5) };
      return { action: 'check' };
    }
    const margin = 0.04 + 0.12 * st.tight, allInRisk = L.callAmt >= p.stack * 0.6;
    if (e > 0.74 - 0.06 * st.aggr && L.canRaise && f() < 0.45 + 0.5 * st.aggr) return { action: 'raise', amount: size(e > 0.85 ? 1 : 0.7) };
    if (e > needed + margin + (allInRisk ? 0.08 : 0)) return { action: 'call' };
    if (L.canRaise && !allInRisk && f() < st.bluff * 0.35 && L.toCall <= t.bb * 3) return { action: 'raise', amount: size(0.6) };
    if (L.toCall <= t.bb && pre && e > 0.3 + 0.2 * st.tight && f() < 0.6) return { action: 'call' };
    return { action: 'fold' };
  }
  return { evaluate, category, describe, equity, Table, decide, LEVELS, STYLES, CATS, hi };
});
