// Slot machine tests: ways evaluation, wild maths, features, determinism, and a return-to-player regression. Run: node parlor/tests/slots.test.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const SL = require(path.join(here, '..', 'js', 'slots-core.js'));
const { simulate, report } = await import('file://' + path.join(here, '..', 'tools', 'slots-sim.mjs').replace(/\\/g, '/'));
const { SYM, PARAMS } = SL;
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').join('\n       ')); } };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'expected equal') + '\n  got:      ' + JSON.stringify(a) + '\n  expected: ' + JSON.stringify(b)); };
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const near = (a, b, e, m) => { if (!(Math.abs(a - b) <= e)) throw new Error((m || 'not close') + ': ' + a + ' vs ' + b); };
/** build a grid from three rows of five symbol names */
const G = (...rows) => { const g = [[], [], [], [], []]; rows.forEach((row) => row.split(/\s+/).forEach((n, c) => g[c].push(SYM[n.toUpperCase()] ?? SL.NAMES.indexOf(n)))); return g; };
const filler = 'J Q K A J';

console.log('ways evaluation');
t('three of a kind on the first three reels pays the per-way pay once', () => {
  const g = G('LANTERN LANTERN LANTERN Q A', 'Q K J K Q', 'J Q K J A'); const e = SL.evaluate(g, 'base'); const w = e.wins.find((x) => x.sym === SYM.LANTERN);
  ok(w && w.len === 3 && w.ways === 1); near(w.pay, PARAMS.pay[SYM.LANTERN][0], 1e-9);
});
t('ways multiply: 2 x 2 x 2 x 1 matching cells is eight ways; four reels pay the four-of-a-kind rate', () => {
  const g = G('KOI KOI KOI KOI J', 'KOI KOI Q Q A', 'Q K KOI J K'); const w = SL.evaluate(g, 'base').wins.find((x) => x.sym === SYM.KOI); eq([w.len, w.ways], [4, 2 * 2 * 2 * 1]); near(w.pay, PARAMS.pay[SYM.KOI][1] * 8, 1e-9);
  const h = G('KOI KOI KOI KOI KOI', 'KOI J Q Q A', 'Q K J J K'); const x = SL.evaluate(h, 'base').wins.find((y) => y.sym === SYM.KOI); eq([x.len, x.ways], [5, 2 * 1 * 1 * 1 * 1]); near(x.pay, PARAMS.pay[SYM.KOI][2] * 2, 1e-9);
});
t('a run must start on the first reel and cannot skip a reel', () => {
  const g = G('Q INGOT INGOT INGOT INGOT', 'J K A Q K', 'J Q K J A'); ok(!SL.evaluate(g, 'base').wins.some((x) => x.sym === SYM.INGOT), 'starts on reel 2: no win');
  const h = G('INGOT INGOT Q INGOT INGOT', 'J K A Q K', 'J Q K J A'); ok(!SL.evaluate(h, 'base').wins.some((x) => x.sym === SYM.INGOT), 'gap on reel 3: no win');
});
t('wilds substitute for regular symbols but not for bonus or orbs; free-game wins with a wild are doubled', () => {
  const g = G('LOTUS J Q K A', 'WILD J Q K A', 'LOTUS J Q K A'); const base = SL.evaluate([[SYM.LOTUS, 0, 1], [SYM.WILD, 3, 2], [SYM.LOTUS, 1, 2], [0, 1, 2], [0, 1, 2]], 'base').wins.find((x) => x.sym === SYM.LOTUS);
  ok(base && base.len === 3 && base.wild && base.mult === 1); const fr = SL.evaluate([[SYM.LOTUS, 0, 1], [SYM.WILD, 3, 2], [SYM.LOTUS, 1, 2], [0, 1, 2], [0, 1, 2]], 'free').wins.find((x) => x.sym === SYM.LOTUS); near(fr.pay, base.pay * PARAMS.wildMult, 1e-9);
  const noWild = SL.evaluate([[SYM.LOTUS, 0, 1], [SYM.LOTUS, 3, 2], [SYM.LOTUS, 1, 2], [0, 1, 2], [0, 1, 2]], 'free').wins.find((x) => x.sym === SYM.LOTUS); eq(noWild.mult, 1, 'no wild, no doubling');
  const b = SL.evaluate([[SYM.BONUS, 0, 1], [SYM.WILD, 3, 2], [SYM.ORB, 1, 2], [0, 1, 2], [0, 1, 2]], 'base'); ok(!b.wins.some((x) => x.sym >= SYM.WILD), 'bonus and orb never form a line');
});
t('scatter counting: bonus symbols anywhere, with the scatter pay for 3, 4, 5', () => {
  const g = [[SYM.BONUS, 0, 1], [SYM.BONUS, 1, 2], [0, SYM.BONUS, 2], [1, 2, 3], [SYM.BONUS, 2, 3]]; const e = SL.evaluate(g, 'base'); eq(e.bonus, 4); eq(e.scatter, PARAMS.scatterPay[4]);
  eq(SL.evaluate([[9, 9, 9], [9, 9, 0], [0, 1, 2], [0, 1, 2], [0, 1, 2]], 'base').bonus, 5);
});
console.log('features');
t('hold & spin: orbs never unlock, respins reset to three on every new orb, it ends with no respins left or a full screen, totals add up', () => {
  const rng = SL.makeRng(5); let fills = 0, runs = 0;
  for (let i = 0; i < 4000; i++) {
    const scr = SL.drawGrid(rng, 'base'); const orbs = SL.count(scr.grid, SYM.ORB); if (orbs < PARAMS.hold.trigger) continue; runs++; const h = SL.holdAndSpin(rng, scr);
    ok(h.start.length === orbs, 'starting orbs are the screen orbs'); let locked = h.start.length, left = 3;
    for (const s of h.steps) { locked += s.landed.length; left = s.landed.length ? 3 : left - 1; eq(s.left, left); } ok(left === 0 || locked === 15, 'ends correctly'); eq(h.count, locked);
    const credit = h.orbs.filter((o) => o.orb.k === 'c').reduce((a, o) => a + o.orb.v, 0); near(credit, h.credit, 1e-9); eq(new Set(h.orbs.map((o) => o.cell)).size, h.orbs.length, 'each cell holds one orb'); if (h.filled) { fills++; ok(h.jackpots.includes('grand')); }
  }
  ok(runs > 5, 'enough triggered features to test (' + runs + ')');
});
t('free games: six spins, wilds double, 3 or more bonus retrigger six more, never beyond the cap', () => {
  const rng = SL.makeRng(11); let sawRetrig = false;
  for (let i = 0; i < 3000; i++) { const f = SL.freeGames(rng); ok(f.spins.length >= PARAMS.freeSpins && f.granted <= PARAMS.maxFree + 0); eq(f.spins.length, f.granted, 'every granted spin was played'); const tot = f.spins.reduce((a, s) => a + s.ev.total, 0); near(tot, f.total, 1e-9); if (f.spins.some((s) => s.retrig)) { sawRetrig = true; ok(f.granted >= PARAMS.freeSpins + PARAMS.retrigger); } ok(f.spins.every((s) => SL.count(s.scr.grid, SYM.ORB) === 0), 'no orbs in free games'); }
  ok(sawRetrig, 'a retrigger occurs in 3000 features');
});
t('symbol frequencies follow the weights; wilds only on reels 2, 3 and 4', () => {
  const rng = SL.makeRng(3), N = 40000, cnt = Array.from({ length: 5 }, () => new Array(11).fill(0)); for (let i = 0; i < N; i++) { const s = SL.drawGrid(rng, 'base'); for (let c = 0; c < 5; c++) for (let r = 0; r < 3; r++) cnt[c][s.grid[c][r]]++; }
  ok(cnt[0][SYM.WILD] === 0 && cnt[4][SYM.WILD] === 0 && cnt[1][SYM.WILD] > 0 && cnt[2][SYM.WILD] > 0, 'wild placement');
  const wsum = PARAMS.base.sym.reduce((a, b) => a + b, 0); near(cnt[0][SYM.ORB] / (N * 3), PARAMS.base.sym[SYM.ORB] / wsum, 0.006, 'orb frequency'); near(cnt[0][SYM.J] / (N * 3), PARAMS.base.sym[SYM.J] / wsum, 0.006, 'J frequency');
});
t('the same seed gives the same game; different seeds differ', () => { const a = SL.round(SL.makeRng(42)), b = SL.round(SL.makeRng(42)), c = SL.round(SL.makeRng(43)); eq(JSON.stringify(a), JSON.stringify(b)); ok(JSON.stringify(a) !== JSON.stringify(c)); });
t('no round ever produces a NaN or negative win', () => { const rng = SL.makeRng(8); for (let i = 0; i < 200000; i++) { const r = SL.round(rng); ok(Number.isFinite(r.total) && r.total >= 0, 'win ' + r.total); } });

console.log('return to player (3,000,000 rounds, seed 2026)');
t('RTP, hit rate and feature frequencies sit in their designed ranges', () => {
  const s = simulate(3000000, SL.makeRng(2026)), r = report(s); console.log('       RTP ' + r.rtp + '% (' + r.withProgressiveGrowth + '% with progressive growth) | lines ' + r.lines + ', free ' + r.free + ', hold&spin ' + r.holdCredit + ', jackpots ' + r.jackpots + ' | hit ' + r.hitFreq + ', free games ' + r.freeGames + ', hold&spin ' + r.holdSpin);
  ok(r.rtp > 89.5 && r.rtp < 95, 'RTP ' + r.rtp); ok(parseFloat(r.hitFreq) > 27 && parseFloat(r.hitFreq) < 36, 'hit ' + r.hitFreq);
  const per = (str) => +str.replace('1 in ', ''); ok(per(r.freeGames) > 80 && per(r.freeGames) < 180, 'free ' + r.freeGames); ok(per(r.holdSpin) > 100 && per(r.holdSpin) < 260, 'hold ' + r.holdSpin);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
