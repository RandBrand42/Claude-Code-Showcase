// Worker for pool.mjs: executes seeded chaos runs and reports one small record per seed.
import { parentPort, workerData } from 'node:worker_threads';
import { chaosRun, Lin } from './lib.mjs';

const { job, seeds, params } = workerData;
const out = [];
for (const seed of seeds) {
  const over = Object.assign({}, params.over || {});
  if (params.mutation) over.mutations = { [params.mutation]: true };
  const r = chaosRun(seed, over, { deep: !!params.deepEvery && seed % params.deepEvery === 0, noLiveness: !!params.noLiveness, minorityDown: !!params.minorityDown, bound: params.bound });
  const sim = r.sim, L = Lin.check(sim.history);
  const rec = { seed, n: r.cfg.n, events: sim.nEvents, viol: r.violation ? { inv: r.violation.inv, msg: r.violation.msg, event: r.violation.event } : null,
    lin: L.ok, linFail: L.failure ? { key: L.failure.key, n: L.failure.ops.length } : null, ops: sim.history.length, done: sim.history.filter((h) => h.ret !== null).length, pending: L.pending,
    checks: sim.mon.checks, stats: sim.stats, snaps: sim.mon.snapshots, installs: sim.net.byType.IS || 0, cfgCommits: sim.mon.configCommits,
    sent: sim.net.sent, dropped: sim.net.dropped, dup: sim.net.duplicated, deep: !!(params.deepEvery && seed % params.deepEvery === 0), snapThreshold: r.cfg.raft.snapshotThreshold, noop: r.cfg.raft.noop,
    live: r.live ? { leader: r.live.leader, probe: r.live.probe, applied: r.live.applied, bound: r.live.bound, members: r.members ? r.members.length : 0 } : null };
  out.push(rec);
}
parentPort.postMessage(out);
