// Safety under chaos: thousands of seeded runs, every safety invariant checked after every event.
// Each run: cluster of 3..7 servers, workload from 4 clients, then a chaos monkey (crashes with lost or torn writes, symmetric and one-way
// partitions, loss, duplication, reordering, slow links, clock skew, forced timeouts, snapshots, membership changes) for 3-7 virtual seconds,
// then full recovery. The monitor checks election safety, leader append-only, log matching, leader completeness and state machine safety
// (incl. exactly-once) after EVERY event; the linearizability checker runs on each run's complete client history.
import { harness } from './lib.mjs';
import { runSeeds } from './pool.mjs';

const { check, done, info } = harness('invariants');
const RUNS = 5000;
const seeds = Array.from({ length: RUNS }, (_, i) => i + 1);
const recs = await runSeeds('safety', seeds, { deepEvery: 20 });

const sum = (f) => recs.reduce((a, r) => a + f(r), 0);
const events = sum((r) => r.events);
const viol = recs.filter((r) => r.viol), linBad = recs.filter((r) => r.lin !== true);
const bySize = {}; for (const r of recs) bySize[r.n] = (bySize[r.n] || 0) + 1;
const chk = (k) => sum((r) => r.checks[k]);
info(`${recs.length} runs, ${events.toLocaleString('en')} events, cluster sizes ${Object.keys(bySize).map((k) => k + ':' + bySize[k]).join(' ')}`);
info(`invariant evaluations: election ${chk('election').toLocaleString('en')}, leader append-only ${chk('append').toLocaleString('en')}, log matching ${chk('matching').toLocaleString('en')}, leader completeness ${chk('complete').toLocaleString('en')}, state machine ${chk('machine').toLocaleString('en')}`);
const st = (k) => sum((r) => r.stats[k] || 0);
info(`chaos applied: ${st('kill') + st('bounce')} crashes (${st('torn')} torn writes, ${st('lost')} lost unsynced writes, ${st('kept')} fully written), ${st('partition') + st('isolate')} partitions, ${st('cut')} one-way cuts, ${st('loss')} loss changes, ${st('dup')} duplication changes, ${st('slow')} slow links, ${st('skew')} clock skews, ${st('timeout')} forced timeouts, ${st('snapshot')} forced snapshots, ${st('add') + st('remove')} membership changes`);
info(`coverage: ${sum((r) => r.snaps).toLocaleString('en')} snapshots taken, ${recs.filter((r) => r.installs > 0).length} runs with InstallSnapshot, ${sum((r) => r.cfgCommits)} configuration entries committed in ${recs.filter((r) => r.cfgCommits > 0).length} runs, ${recs.filter((r) => !r.noop).length} runs without the term-start no-op`);
info(`messages: ${sum((r) => r.sent).toLocaleString('en')} sent, ${sum((r) => r.dropped).toLocaleString('en')} dropped, ${sum((r) => r.dup).toLocaleString('en')} duplicated; client operations ${sum((r) => r.ops).toLocaleString('en')} (${sum((r) => r.pending)} unanswered)`);
info(`deep mode (full pairwise log comparison every 25 events): ${recs.filter((r) => r.deep).length} runs`);

check(recs.length >= 3000, 'at least 3,000 runs', String(recs.length));
check(Object.keys(bySize).length === 5, 'all cluster sizes 3 to 7 exercised', JSON.stringify(bySize));
check(viol.length === 0, 'zero safety violations in ' + recs.length + ' runs', viol.slice(0, 3).map((r) => 'seed ' + r.seed + ': ' + r.viol.inv + ' ' + r.viol.msg).join(' | '));
check(linBad.length === 0, 'every client history is linearizable (' + recs.length + ' histories)', linBad.slice(0, 3).map((r) => 'seed ' + r.seed + ' ' + r.lin + ' ' + JSON.stringify(r.linFail)).join(' | '));
check(chk('election') > 1000 && chk('matching') > 1e6 && chk('machine') > 1e6, 'monitor evaluated the invariants at scale');
check(st('torn') > 100 && st('lost') > 100, 'torn and lost unsynced writes were exercised', st('torn') + ' torn, ' + st('lost') + ' lost');
check(recs.filter((r) => r.installs > 0).length > 100, 'InstallSnapshot exercised in over 100 runs');
check(recs.filter((r) => r.cfgCommits > 0).length > 100, 'membership change exercised in over 100 runs');
check(recs.every((r) => r.live && r.live.applied !== null), 'every run recovered after the chaos', recs.filter((r) => !r.live || r.live.applied === null).map((r) => r.seed).slice(0, 5).join(','));
done();
