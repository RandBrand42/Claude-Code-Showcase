// Liveness: after the chaos stops and the network is healed with a majority of the configuration up, (1) a leader emerges, (2) a fresh client
// write commits, (3) every committed entry is applied on every live member (same commit index, same state machine digest) - within a bound,
// in 100% of runs. Two regimes: every server restarted, and a minority of the final configuration left down.
import { harness, U } from './lib.mjs';
import { runSeeds } from './pool.mjs';

const { check, done, info } = harness('liveness');
const BOUND = 10000;                       // virtual ms after healing
const fmt = (a) => `p50 ${U.pct(a, 0.5).toFixed(0)} ms, p90 ${U.pct(a, 0.9).toFixed(0)} ms, p99 ${U.pct(a, 0.99).toFixed(0)} ms, max ${U.pct(a, 1).toFixed(0)} ms`;

for (const [label, minorityDown, from, n] of [['all servers restarted', false, 20001, 2000], ['a minority of the configuration stays down', true, 40001, 2000]]) {
  const seeds = Array.from({ length: n }, (_, i) => from + i);
  const recs = await runSeeds('liveness', seeds, { minorityDown, bound: BOUND });
  const ok = recs.filter((r) => r.live && r.live.leader !== null && r.live.probe !== null && r.live.applied !== null);
  info(label + ': ' + recs.length + ' runs, sizes 3-7, chaos then heal');
  info('  time to a leader:           ' + fmt(ok.map((r) => r.live.leader)));
  info('  time to a committed write:  ' + fmt(ok.map((r) => r.live.probe)));
  info('  time to all applied/equal:  ' + fmt(ok.map((r) => r.live.applied)));
  check(ok.length === recs.length, `${label}: all ${recs.length} runs reach a leader, a committed write and full convergence within ${BOUND} ms`, recs.filter((r) => !ok.includes(r)).slice(0, 5).map((r) => r.seed + ':' + JSON.stringify(r.live)).join(' '));
  check(recs.every((r) => !r.viol), `${label}: no safety violation while recovering`);
  check(U.pct(ok.map((r) => r.live.applied), 1) < BOUND / 2, `${label}: slowest run converged in under half the bound`, 'max ' + U.pct(ok.map((r) => r.live.applied), 1).toFixed(0));
  if (minorityDown) check(ok.some((r) => r.live.members >= 3), 'minority-down runs had configurations of 3+ members');
}
done();
