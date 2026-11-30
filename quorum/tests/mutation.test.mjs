// Mutation testing: does the monitor have teeth? Six known Raft bugs are injected one at a time (sim.mutations; each is a one-line change in
// raft.js guarded by a flag). Every mutant runs on 3,000 seeded chaos schedules (the aggressive "hunt" monkey) and is caught when the invariant
// monitor fires or the linearizability checker rejects a client history. The identical schedules without the bug (controls) must stay clean.
import { harness } from './lib.mjs';
import { runSeeds } from './pool.mjs';

const { check, done, info } = harness('mutation');
const SEEDS = 3000, CONTROL = 1500;
const base = { snapshotThreshold: 0, maxBatch: 4, noop: true, preVote: true, checkQuorum: true, stickiness: true };
const MUTANTS = [
  { name: 'commitNoMajority', what: 'commit with one acknowledgement too few', raft: base },
  { name: 'noPersistVote', what: 'forget votedFor across a restart', raft: base },
  { name: 'skipLogCheck', what: 'AppendEntries without the prevLogIndex/prevLogTerm check', raft: base },
  { name: 'countOldTerm', what: 'commit earlier-term entries by counting replicas (figure-8 conditions: no term-start no-op, one entry per AppendEntries, no PreVote or stickiness)', raft: Object.assign({}, base, { noop: false, maxBatch: 1, preVote: false, stickiness: false }), extra: { every: 120, wlEvery: 60 } },
  { name: 'staleRead', what: 'serve reads from the leader without ReadIndex (CheckQuorum off)', raft: Object.assign({}, base, { checkQuorum: false }) },
  { name: 'noDedup', what: 'no client-session table (retries and duplicates execute twice)', raft: base },
];
const seeds = Array.from({ length: SEEDS }, (_, i) => i + 1);
info(`${SEEDS} seeds per mutant (monkey profile "hunt", tick 60 ms, 3-7 s of chaos), ${CONTROL} control seeds per mutant`);
info('mutant            caught   rate     first seed  caught by');
for (const m of MUTANTS) {
  const over = Object.assign({ profile: 'hunt', every: 60, raft: m.raft }, m.extra || {});
  const recs = await runSeeds('mutant', seeds, { mutation: m.name, over, noLiveness: true });
  const caught = recs.filter((r) => r.viol || r.lin === false);
  const kinds = {}; for (const r of caught) { const k = r.viol ? r.viol.inv : 'linearizability'; kinds[k] = (kinds[k] || 0) + 1; }
  const first = caught.length ? caught[0].seed : null;
  info(`${m.name.padEnd(17)} ${String(caught.length).padStart(4)}/${SEEDS}  ${(100 * caught.length / SEEDS).toFixed(1).padStart(5)}%   ${String(first).padStart(8)}   ${Object.keys(kinds).map((k) => k + ' ' + kinds[k]).join(', ')}`);
  check(caught.length >= 1, `mutant ${m.name} (${m.what}) is caught within ${SEEDS} seeds`, 'detected ' + caught.length);
  const ctl = await runSeeds('control', seeds.slice(0, CONTROL), { over, noLiveness: true });
  check(ctl.every((r) => !r.viol && r.lin === true), `control for ${m.name}: the same ${CONTROL} schedules without the bug are clean`, ctl.filter((r) => r.viol || r.lin !== true).slice(0, 3).map((r) => r.seed).join(','));
}
done();
