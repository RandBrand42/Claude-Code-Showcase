// Slot machine simulator: plays millions of rounds and reports return-to-player (RTP) by source, hit frequency and feature frequencies.
//   node parlor/tools/slots-sim.mjs [rounds=2000000] [seed=1]
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const SL = require(path.join(here, '..', 'js', 'slots-core.js'));
const N = +process.argv[2] || 2000000, rng = SL.makeRng(+process.argv[3] || 1);
export function simulate(n, rngf, meters) {
  const s = { n, line: 0, scatter: 0, free: 0, holdCredit: 0, jackpots: { mini: 0, minor: 0, major: 0, grand: 0 }, jpCount: { mini: 0, minor: 0, major: 0, grand: 0 }, hits: 0, freeCount: 0, holdCount: 0, mystery: 0, fills: 0, sq: 0, total: 0, max: 0, bigWins: { x10: 0, x50: 0, x200: 0, x1000: 0 }, orbsPerHold: 0, freeSpins: 0, retrig: 0 };
  for (let i = 0; i < n; i++) {
    const r = SL.round(rngf, meters); s.line += r.ev.lineTotal; s.scatter += r.ev.scatter; s.total += r.total; s.sq += r.total * r.total; if (r.total > 0) s.hits++; if (r.total > s.max) s.max = r.total;
    if (r.total >= 10) s.bigWins.x10++; if (r.total >= 50) s.bigWins.x50++; if (r.total >= 200) s.bigWins.x200++; if (r.total >= 1000) s.bigWins.x1000++;
    if (r.free) { s.free += r.free.total; s.freeCount++; s.freeSpins += r.free.spins.length; for (const sp of r.free.spins) if (sp.retrig) s.retrig++; }
    if (r.hold) { s.holdCount++; s.holdCredit += r.hold.credit; s.orbsPerHold += r.hold.count; if (r.hold.filled) s.fills++; }
    for (const j of r.jackpots) { s.jackpots[j.tier] += j.mult; s.jpCount[j.tier]++; if (j.from === 'mystery') s.mystery++; }
  }
  return s;
}
export function report(s) {
  const pct = (x) => (x / s.n * 100).toFixed(2) + '%', per = (c) => (c ? '1 in ' + Math.round(s.n / c) : 'none');
  const jp = Object.values(s.jackpots).reduce((a, b) => a + b, 0), rtp = s.total / s.n, sd = Math.sqrt(s.sq / s.n - rtp * rtp);
  return { rtp: +(rtp * 100).toFixed(2), withProgressiveGrowth: +((rtp + SL.PARAMS.contribTotal) * 100).toFixed(2), lines: pct(s.line), scatter: pct(s.scatter), free: pct(s.free), holdCredit: pct(s.holdCredit), jackpots: pct(jp), hitFreq: (s.hits / s.n * 100).toFixed(1) + '%',
    freeGames: per(s.freeCount), freeSpinsPerFeature: s.freeCount ? (s.freeSpins / s.freeCount).toFixed(1) : 0, holdSpin: per(s.holdCount), orbsPerHold: s.holdCount ? (s.orbsPerHold / s.holdCount).toFixed(1) : 0, grandFill: per(s.fills), mystery: per(s.mystery),
    jackpotHits: Object.fromEntries(Object.entries(s.jpCount).map(([k, v]) => [k, per(v)])), volatilitySD: sd.toFixed(2), maxWin: s.max.toFixed(0) + 'x', over10x: per(s.bigWins.x10), over50x: per(s.bigWins.x50), over200x: per(s.bigWins.x200), over1000x: per(s.bigWins.x1000) };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) { const t0 = Date.now(); const s = simulate(N, rng); console.log(JSON.stringify(report(s), null, 1)); console.log(N + ' rounds in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's'); }
