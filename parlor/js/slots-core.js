/* PARLOR - slots-core.js : the maths of "Lantern Link: Joy & Fortune", an original 5x3, 243-ways slot with three features:
 *
 *   HOLD & SPIN   6 or more orbs anywhere lock in place; three respins on the open cells; every new orb locks and resets the respins to three.
 *                 Orbs carry credit values or a MINI / MINOR / MAJOR jackpot. Fill all 15 cells to win the GRAND jackpot.
 *   FREE GAMES    3 to 5 BONUS symbols award 6 free spins; 3 or more BONUS during the feature add 6 more (retrigger). Wilds count double.
 *   JACKPOTS      progressive MINI / MINOR / MAJOR / GRAND meters that grow with every spin; MAJOR and GRAND can also drop at random after a spin.
 *
 * This is a game for PLAY CREDITS ONLY: nothing here can win or lose real money. The numbers are original (not copied from any machine) and are
 * checked by tools/slots-sim.mjs, which plays millions of rounds and reports the return-to-player. All amounts below are in multiples of the total bet.
 * Pure logic: runs in the page and under node.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Parlor = root.Parlor || {}; root.Parlor.slots = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const NAMES = ['J', 'Q', 'K', 'A', 'Lotus', 'Koi', 'Ingot', 'Lantern', 'Wild', 'Bonus', 'Orb'];
  const J = 0, Q = 1, Kk = 2, A = 3, LOTUS = 4, KOI = 5, INGOT = 6, LANTERN = 7, WILD = 8, BONUS = 9, ORB = 10, REGULAR = 8;
  const COLS = 5, ROWS = 3, CELLS = COLS * ROWS;

  /* ---------------- tunable parameters (multiples of the total bet) ---------------- */
  const PARAMS = {
    pay: [[0.101,0.36,1.35],[0.113,0.405,1.463],[0.135,0.495,1.8],[0.158,0.563,2.137],[0.27,0.945,4.05],[0.36,1.238,5.85],[0.54,1.912,10.125],[0.765,2.925,16.875]],
    scatterPay: { 3: 1, 4: 5, 5: 25 },
    // per-cell symbol weights: [J, Q, K, A, Lotus, Koi, Ingot, Lantern, Wild, Bonus, Orb]; wild[] is the wild weight on each reel
    base: { sym: [17,16,15,14,11,10,8,6,0,3.4,14.4], wild: [0,5,5,5,0] },
    free: { sym: [10,10,11,11,11,12,11,10,0,3,0], wild: [0,9,9,9,0] },
    freeSpins: 6, retrigger: 6, maxFree: 36, wildMult: 2,
    hold: { respins: 3, p: 0.05, pBoost: 0.002, trigger: 6 },
    orb: [['c', 1, 26], ['c', 2, 24], ['c', 3, 18], ['c', 5, 14], ['c', 8, 9], ['c', 10, 6], ['c', 15, 3.5], ['c', 20, 2.2], ['c', 50, 0.7], ['c', 100, 0.15], ['mini', 0, 1.2], ['minor', 0, 0.45], ['major', 0, 0.05]],
    meters: { mini: 15, minor: 60, major: 300, grand: 1500 },                 // starting values, in multiples of the bet
    contrib: { mini: 0.0035, minor: 0.0045, major: 0.0050, grand: 0.0055 },      // added to each meter on every paid spin
    mystery: { p: 0.00003, grandShare: 0.08 },
  };
  PARAMS.contribTotal = Object.values(PARAMS.contrib).reduce((a, b) => a + b, 0);

  function makeRng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const prep = (table) => table.wild.map((w, c) => { const ws = table.sym.slice(); ws[WILD] = w; const total = ws.reduce((a, b) => a + b, 0); let acc = 0; return { cum: ws.map((x) => (acc += x) / total), total }; });
  let TAB = { base: prep(PARAMS.base), free: prep(PARAMS.free) };
  function retune() { TAB = { base: prep(PARAMS.base), free: prep(PARAMS.free) }; ORBCUM = null; PARAMS.contribTotal = Object.values(PARAMS.contrib).reduce((a, b) => a + b, 0); }
  let ORBCUM = null;
  function drawOrb(rng) {
    if (!ORBCUM) { const tot = PARAMS.orb.reduce((a, o) => a + o[2], 0); let acc = 0; ORBCUM = PARAMS.orb.map((o) => ({ k: o[0], v: o[1], c: (acc += o[2]) / tot })); }
    const r = rng(); for (const o of ORBCUM) if (r <= o.c) return { k: o.k, v: o.v }; const l = ORBCUM[ORBCUM.length - 1]; return { k: l.k, v: l.v };
  }
  /** a screen: grid[col][row] = symbol id; orbs[col][row] = { k, v } where the symbol is an ORB */
  function drawGrid(rng, mode) {
    const T = TAB[mode], grid = [], orbs = [];
    for (let c = 0; c < COLS; c++) { const g = [], o = []; for (let r = 0; r < ROWS; r++) { const x = rng(); let s = 0; while (s < T[c].cum.length - 1 && x > T[c].cum[s]) s++; g.push(s); o.push(s === ORB ? drawOrb(rng) : null); } grid.push(g); orbs.push(o); }
    return { grid, orbs };
  }
  const count = (grid, sym) => { let n = 0; for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) if (grid[c][r] === sym) n++; return n; };

  /** line wins (243 ways, left to right, wilds substitute for regular symbols) + the scatter pay */
  function evaluate(grid, mode) {
    const wins = []; let total = 0;
    for (let s = 0; s < REGULAR; s++) {
      const cnts = []; let len = 0;
      for (let c = 0; c < COLS; c++) { let n = 0; for (let r = 0; r < ROWS; r++) if (grid[c][r] === s || grid[c][r] === WILD) n++; if (!n) break; cnts.push(n); len++; }
      if (len < 3) continue;
      let ways = 1; for (const n of cnts) ways *= n; let wild = false; const cells = [];
      for (let c = 0; c < len; c++) for (let r = 0; r < ROWS; r++) if (grid[c][r] === s || grid[c][r] === WILD) { cells.push([c, r]); if (grid[c][r] === WILD) wild = true; }
      const mult = mode === 'free' && wild ? PARAMS.wildMult : 1, pay = PARAMS.pay[s][len - 3] * ways * mult; wins.push({ sym: s, len, ways, wild, mult, pay, cells }); total += pay;
    }
    const nb = count(grid, BONUS), no = count(grid, ORB); let scatter = 0; if (nb >= 3) scatter = PARAMS.scatterPay[Math.min(5, nb)] || PARAMS.scatterPay[5];
    return { wins, lineTotal: total, bonus: nb, orbs: no, scatter, total: total + scatter };
  }

  /** hold & spin from a triggering screen. Returns the locked orbs, every respin step, and whether the grid was filled (GRAND). */
  function holdAndSpin(rng, scr) {
    const H = PARAMS.hold, locked = new Map(), steps = [];
    for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) if (scr.grid[c][r] === ORB) locked.set(c * ROWS + r, scr.orbs[c][r]);
    const start = Array.from(locked.entries()).map(([cell, orb]) => ({ cell, orb }));
    let left = H.respins;
    while (left > 0 && locked.size < CELLS) {
      const landed = [], p = H.p + H.pBoost * (locked.size - H.trigger);
      for (let cell = 0; cell < CELLS; cell++) if (!locked.has(cell) && rng() < p) { const orb = drawOrb(rng); locked.set(cell, orb); landed.push({ cell, orb }); }
      if (landed.length) left = H.respins; else left--;
      steps.push({ landed, left });
    }
    const filled = locked.size === CELLS; let credit = 0; const jp = [];
    for (const orb of locked.values()) { if (orb.k === 'c') credit += orb.v; else jp.push(orb.k); }
    if (filled) jp.push('grand');
    return { start, steps, filled, credit, jackpots: jp, count: locked.size, orbs: Array.from(locked.entries()).map(([cell, orb]) => ({ cell, orb })) };
  }

  /** a free-games feature: returns every free spin with its screen and win */
  function freeGames(rng) {
    let left = PARAMS.freeSpins, total = 0, done = 0, granted = left; const spins = [];
    while (left > 0 && done < 200) {
      const scr = drawGrid(rng, 'free'), ev = evaluate(scr.grid, 'free'); let retrig = false; left--; done++;
      if (ev.bonus >= 3 && granted < PARAMS.maxFree) { retrig = true; left += PARAMS.retrigger; granted += PARAMS.retrigger; }
      total += ev.total; spins.push({ scr, ev, retrig, left });
    }
    return { spins, total, granted };
  }

  /** one paid spin including every feature it triggers. meters: current jackpot meters in bet multiples (needed to value jackpot orbs). */
  function round(rng, meters) {
    meters = meters || PARAMS.meters; const scr = drawGrid(rng, 'base'), ev = evaluate(scr.grid, 'base'), out = { scr, ev, free: null, hold: null, mystery: null, jackpots: [], total: ev.total };
    if (ev.bonus >= 3) { out.free = freeGames(rng); out.total += out.free.total; }
    if (ev.orbs >= PARAMS.hold.trigger) { out.hold = holdAndSpin(rng, scr); out.total += out.hold.credit; for (const t of out.hold.jackpots) { out.jackpots.push({ tier: t, mult: meters[t], from: 'hold' }); out.total += meters[t]; } }
    if (!out.hold && rng() < PARAMS.mystery.p) { const tier = rng() < PARAMS.mystery.grandShare ? 'grand' : 'major'; out.mystery = { tier, mult: meters[tier] }; out.jackpots.push({ tier, mult: meters[tier], from: 'mystery' }); out.total += meters[tier]; }
    return out;
  }
  const BETS = [10, 25, 50, 100, 250, 500, 1000];
  return { NAMES, PARAMS, SYM: { J, Q, K: Kk, A, LOTUS, KOI, INGOT, LANTERN, WILD, BONUS, ORB }, COLS, ROWS, CELLS, BETS, makeRng, retune, drawGrid, evaluate, holdAndSpin, freeGames, round, drawOrb, count };
});
