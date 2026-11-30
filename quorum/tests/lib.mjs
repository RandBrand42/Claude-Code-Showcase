// Shared helpers for the Quorum tests (not itself a test: the runner only picks *.test.mjs).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export const U = require('../js/util.js');
export const Raft = require('../js/raft.js');
export const Mon = require('../js/invariants.js');
export const Lin = require('../js/lin.js');
export const { Sim } = require('../js/sim.js');

export function harness(title) {
  let pass = 0, fail = 0; const t0 = Date.now();
  const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail !== undefined ? '  ' + detail : '')); } };
  const done = () => { console.log(`${title}: ${pass} checks passed, ${fail} failed (${((Date.now() - t0) / 1000).toFixed(1)}s)`); process.exit(fail ? 1 : 0); };
  return { check, done, info: (s) => console.log('  ' + s) };
}

/** Config for a randomised chaos run: cluster size 3..7, varied timing, snapshots, optional membership change. Fully determined by the seed. */
export function chaosConfig(seed, over) {
  const r = U.mulberry32(U.mix32(seed, 0xBADA55)); r(); r();
  const pick = (a) => a[Math.floor(r() * a.length)];
  const n = 3 + Math.floor(r() * 5);
  const cfg = {
    seed, n, pool: 7,
    raft: { snapshotThreshold: pick([0, 0, 6, 12, 25]), maxBatch: pick([4, 16]), noop: r() < 0.85, preVote: r() < 0.9, checkQuorum: r() < 0.9, stickiness: true },
    net: { dmin: pick([1, 3, 5]), dmax: pick([12, 25, 40]) },
    disk: { fsyncMin: 1, fsyncMax: pick([2, 4, 9]) },
    membership: r() < 0.35,
    chaosMs: pick([3000, 5000, 7000]), every: pick([120, 200, 350]),
  };
  return Object.assign(cfg, over || {});
}

/** One chaos run: workload + monkey for chaosMs, then (optionally) full recovery and a liveness probe. Returns what happened. */
export function chaosRun(seed, over, opts) {
  opts = opts || {};
  const cfg = chaosConfig(seed, over);
  const sim = new Sim({ seed, n: cfg.n, pool: cfg.pool, raft: cfg.raft, net: cfg.net, disk: cfg.disk, mutations: cfg.mutations || {} });
  if (opts.deep) sim.mon.deep = true;
  sim.apply({ t: 'workload', on: true, opts: { every: cfg.wlEvery || 30, nClients: 4 } });
  sim.apply({ t: 'monkey', on: true, opts: { every: cfg.every, membership: cfg.membership, profile: cfg.profile || 'default' } });
  sim.run(cfg.chaosMs);
  const out = { sim, cfg, events: sim.nEvents, violation: sim.mon.first };
  if (sim.halted || opts.noLiveness) return out;
  // ---- recovery and liveness
  const t0 = sim.now;
  sim.apply({ t: 'workload', on: false });
  if (opts.minorityDown) {                                   // heal everything but leave a minority of the final configuration's servers down
    sim.apply({ t: 'recover' });
    const mem = sim.members(), k = Math.floor((mem.length - 1) / 2), victims = mem.slice().sort((a, b) => ((a * 7919 + seed) % 13) - ((b * 7919 + seed) % 13)).slice(0, k);
    for (const id of victims) sim.crash(id, 'keep');
  } else sim.apply({ t: 'recover' });
  sim.apply({ t: 'client', cid: 'probe', op: { t: 'put', k: 'probe', v: 'seed' + seed }, persistent: true });
  const probe = sim.history[sim.history.length - 1];
  const live = { leader: null, probe: null, applied: null, bound: opts.bound || 10000 };
  const converged = () => {
    const l = sim.leader(); if (l === null) return false;
    const ln = sim.nodes[l].raft, mem = ln.config; let kv = null;
    for (const id of mem) {
      const n = sim.nodes[id]; if (!n.alive) { if (opts.minorityDown) continue; return false; }
      const r = n.raft; if (r.commitIndex !== ln.commitIndex || r.lastApplied !== ln.commitIndex) return false;
      const d = Raft.smDigest(r.sm); if (kv === null) kv = d; else if (kv !== d) return false;
    }
    return true;
  };
  sim.run(t0 + live.bound, { until: (s) => {
    if (live.leader === null && s.leader() !== null) live.leader = s.now - t0;
    if (live.probe === null && probe.ret !== null) live.probe = s.now - t0;
    if (live.probe !== null && live.applied === null && converged()) live.applied = s.now - t0;
    return live.applied !== null;
  } });
  out.live = live; out.members = sim.members();
  return out;
}
