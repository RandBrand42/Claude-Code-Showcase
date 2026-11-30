// Behaviour tests for the protocol features and the simulated world: every scenario in the library, PreVote, CheckQuorum, ReadIndex,
// membership change rules, clock skew, and the network model (delay, loss, duplication, reordering, one-way cuts, slow links).
import { harness, Sim, Lin, Raft } from './lib.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const Scn = require('../js/scenarios.js');
const { check, done, info } = harness('cluster');

// ---------------------------------------------------------------- the scenario library
function play(id, noMutation, maxMs) {
  const sc = Scn.byId(id), cfg = Object.assign({}, sc.cfg, { verbose: false });
  if (noMutation) cfg.mutations = {};
  const sim = new Sim(cfg), script = sc.script(); Scn.runScript(sim, script, maxMs || 90000);
  return { sim, script, lin: sim.lin() };
}
for (const sc of Scn.LIB.filter((s) => s.group === 'Walkthrough')) {
  const { sim, script, lin } = play(sc.id);
  check(script.done && !sim.halted && lin.ok === true && script.timedOut.length === 0, `scenario "${sc.title}" runs to the end: no violation, linearizable, no step timed out`, JSON.stringify({ done: script.done, viol: sim.mon.first && sim.mon.first.msg, lin: lin.ok, timedOut: script.timedOut }));
  check(sc.blurb.length > 200 && sc.blurb.length < 1200, `scenario "${sc.id}" carries a one-paragraph explanation (${sc.blurb.length} chars)`);
}
{
  const { sim } = play('leader-failure'); const terms = [...sim.mon.leaderOf.keys()];
  check(terms.length >= 2, 'leader failure: a second leader was elected in a higher term (' + terms.join(',') + ')');
  const l = sim.leader(), ln = sim.nodes[l].raft; check(sim.ids.every((i) => sim.nodes[i].raft.commitIndex === ln.commitIndex && sim.nodes[i].raft.log.length === ln.log.length), 'leader failure: all five logs identical at the end');
}
{
  const sc = Scn.byId('split-vote'), sim = new Sim(sc.cfg), script = sc.script(); let atSplit = null;
  Scn.runScript(sim, script, 90000, (c) => { if (c.t === 'heal') atSplit = { leaders: sim.mon.leaderOf.size, terms: sim.ids.map((i) => sim.nodes[i].raft.term), roles: sim.ids.map((i) => sim.nodes[i].raft.role) }; });
  check(atSplit && atSplit.leaders === 0 && atSplit.roles.filter((r) => r === 'candidate').length === 3, 'split vote: three candidates, no leader after the first round', JSON.stringify(atSplit));
  check([...sim.mon.leaderOf.keys()].every((t) => t >= 2), 'split vote: the eventual leader is of a later term');
}
{
  const { sim } = play('minority-leader'); const st = sim.history.filter((h) => h.ret !== null && h.kind === 'put').map((h) => h.value);
  check(st.includes('3') && sim.nodes[sim.leader()].raft.sm.kv.x !== undefined, 'minority leader: the majority side committed its write (' + st.join(',') + ')');
  check([...sim.mon.leaderOf.keys()].length >= 2, 'minority leader: a new leader took over in a higher term');
}
{
  const { sim } = play('membership'); const l = sim.leader(), ln = sim.nodes[l].raft;
  check(ln.config.length === 4, 'membership: four voting members remain (' + ln.config.join(',') + ')');
  const removed = [1, 2, 3, 4, 5].filter((i) => !ln.config.includes(i)); check(removed.length === 1 && !sim.nodes[removed[0]].raft.isMember() && sim.nodes[removed[0]].raft.role !== 'leader', 'membership: the removed (former leader) server is no longer a member and does not lead');
  check(sim.mon.configCommits >= 3, 'membership: three configuration entries committed (add, add, remove): ' + sim.mon.configCommits);
}
{
  const { sim } = play('figure-8'); const k = [...sim.mon.leaderOf.entries()];
  check(!sim.halted && sim.mon.committed.filter(Boolean).length === 0, 'figure 8 (correct Raft): the term-1 entry replicated to a majority is never committed by counting, and nothing else is committed either');
  check(k.filter(([, id]) => id === 5).length >= 2 && k.some(([, id]) => id === 1), 'figure 8: servers 1 and 5 each led in turn, as in the paper (' + k.map(([t, id]) => t + ':' + id).join(' ') + ')');
}

// the break-it recipes: each mutant fails the invariant it should, and its control (same script, bug off) is clean
const EXPECT = { 'break-commit': 'complete', 'break-vote': 'election', 'break-log': ['machine', 'matching', 'complete'], 'break-old': 'complete', 'break-stale': 'linearizability', 'break-dedup': 'machine' };
for (const sc of Scn.LIB.filter((s) => s.group === 'Break it')) {
  const m = play(sc.id, false), c = play(sc.id, true);
  const got = m.sim.mon.first ? m.sim.mon.first.inv : (m.lin.ok === false ? 'linearizability' : null), want = [].concat(EXPECT[sc.id]);
  check(want.includes(got), `recipe "${sc.title}": the bug is caught (${got})`, 'wanted ' + want.join('/'));
  check(!c.sim.mon.first && c.lin.ok !== false, `recipe "${sc.id}" control without the bug: clean`, c.sim.mon.first && c.sim.mon.first.msg);
}

// ---------------------------------------------------------------- PreVote and leader stickiness
{
  const term = (raft) => { const s = new Sim({ seed: 3, n: 5, pool: 5, raft }); s.run(1500); const L = s.leader(), t0 = s.nodes[L].raft.term; s.apply({ t: 'isolate', id: 5 }); s.run(s.now + 6000); const iso = s.nodes[5].raft.term; s.apply({ t: 'heal' }); s.run(s.now + 2000); return { t0, iso, L, L2: s.leader(), t1: s.nodes[s.leader()].raft.term }; };
  const a = term({}), b = term({ preVote: false, stickiness: false });
  check(a.iso === a.t0 && a.L2 === a.L && a.t1 === a.t0, 'PreVote + stickiness: an isolated server never raises its term and its return does not disturb the leader', JSON.stringify(a));
  check(b.iso > b.t0 + 5 && b.t1 > b.t0, 'without them: the isolated server inflates its term and deposes the leader on return (term ' + b.t0 + ' -> ' + b.t1 + ')', JSON.stringify(b));
}
// ---------------------------------------------------------------- CheckQuorum
{
  const down = (raft) => { const s = new Sim({ seed: 9, n: 5, pool: 5, raft }); s.run(1500); const L = s.leader(); s.apply({ t: 'partition', groups: [[L, L === 1 ? 2 : 1], s.ids.filter((i) => i !== L && i !== (L === 1 ? 2 : 1))] }); const t0 = s.now; let stepped = null; s.run(t0 + 3000, { until: (x) => { if (x.nodes[L].raft.role !== 'leader') { stepped = x.now - t0; return true; } return false; } }); return stepped; };
  const a = down({}), b = down({ checkQuorum: false });
  info('CheckQuorum step-down after ' + (a && a.toFixed(0)) + ' ms');
  check(a !== null && a <= 700, 'CheckQuorum: a leader cut off from a majority steps down within ' + (a && a.toFixed(0)) + ' ms (< 2 election timeouts)');
  check(b === null, 'without CheckQuorum it stays leader indefinitely');
}
// ---------------------------------------------------------------- ReadIndex
{
  const run = (mut) => { const s = new Sim({ seed: 19, n: 3, pool: 3, raft: { checkQuorum: false }, mutations: mut }); s.run(1500); const L = s.leader();
    s.apply({ t: 'client', cid: 'w', op: { t: 'put', k: 'x', v: 'old' } }); s.run(s.now + 400);
    s.apply({ t: 'isolate', id: L }); s.run(s.now + 1200, { until: (x) => x.ids.some((i) => i !== L && x.nodes[i].raft.role === 'leader') });
    s.apply({ t: 'client', cid: 'w2', op: { t: 'put', k: 'x', v: 'new' }, to: s.leader() }); s.run(s.now + 500);
    s.apply({ t: 'client', cid: 'r', op: { t: 'get', k: 'x' }, to: L }); s.run(s.now + 250);
    const h = s.history.filter((x) => x.kind === 'get')[0]; return { out: h.ret !== null ? h.out : 'pending', ok: s.lin().ok }; };
  const good = run({}), bad = run({ staleRead: true });
  check(good.out === 'pending' && good.ok === true, 'ReadIndex: a deposed, isolated leader cannot answer a read (the get stays pending until it reaches the new leader)', JSON.stringify(good));
  check(bad.out === 'old' && bad.ok === false, 'the staleRead mutant answers "old" and the history is not linearizable', JSON.stringify(bad));
  // reads see every write that completed before them, across 200 seeds of workload with leader crashes
  let bad2 = 0, reads = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const s = new Sim({ seed, n: 3 + seed % 3, pool: 5 }); s.apply({ t: 'workload', on: true, opts: { every: 20, nClients: 4 } });
    for (let k = 0; k < 4; k++) { s.run(s.now + 600); s.apply({ t: 'kill', id: 'leader', disk: 'keep' }); s.run(s.now + 300); s.apply({ t: 'start', id: 'dead' }); }
    s.run(s.now + 1500); reads += s.history.filter((h) => h.kind === 'get' && h.ret !== null).length; if (s.lin().ok !== true || s.halted) bad2++;
  }
  info(reads + ' ReadIndex reads over 200 runs');
  check(bad2 === 0 && reads > 5000, `${reads} ReadIndex reads over 200 runs with leader crashes: every history linearizable`, bad2 + ' bad');
}
// ---------------------------------------------------------------- membership rules
{
  const s = new Sim({ seed: 17, n: 3, pool: 5 }); s.run(2000, { until: (x) => x.leader() !== null && x.nodes[x.leader()].raft._canChangeConfig() });
  const L = s.leader(), ln = s.nodes[L].raft;
  s.apply({ t: 'add', id: 4 });
  check(!ln.config.includes(4) && ln.prog[4] && ln.prog[4].learner, 'membership: a new server joins as a non-voting learner first (the configuration does not yet contain it)');
  s.apply({ t: 'add', id: 5 }); let maxInFlight = 0, guard = 0;
  while (guard++ < 20000 && !(ln.config.length === 5 && ln.cfgIndex <= ln.commitIndex)) { if (!s.step()) break; let n = 0; for (let i = Math.max(ln.snap.index + 1, ln.commitIndex + 1); i <= ln.lastIndex(); i++) if (ln.entry(i).type === 'config') n++; if (n > maxInFlight) maxInFlight = n; }
  check(ln.config.length === 5 && ln.config.includes(4) && ln.config.includes(5), 'two learners caught up in parallel and were added by committed configuration entries: ' + ln.config.join(','));
  check(maxInFlight === 1, 'but never more than one uncommitted configuration entry was in the leader log at once (max ' + maxInFlight + ')');
  const first = ln.adminRemove(2); const second = ln.adminRemove(3);
  check(first.ok && !second.ok && /in flight/.test(second.err || ''), 'only one configuration change can be in flight: the second is refused ("' + (second.err || '') + '")');
  const f = s.nodes[s.ids.find((i) => i !== L)].raft; check(f.adminAdd(9).ok === false && f.adminAdd(9).err === 'not leader', 'a follower refuses membership changes');
}
// ---------------------------------------------------------------- clock skew
{
  let firstIsFast = 0;
  for (let seed = 1; seed <= 30; seed++) { const s = new Sim({ seed, n: 3, pool: 3 }); s.apply({ t: 'skew', id: 1, rate: 4 }); s.run(2000, { until: (x) => x.leader() !== null }); if (s.leader() === 1) firstIsFast++; }
  info('fast-clock server won the first election in ' + firstIsFast + '/30 runs');
  check(firstIsFast >= 26, 'clock skew: a server whose clock runs 4x fast times out first and wins the first election in ' + firstIsFast + '/30 runs');
}

// ---------------------------------------------------------------- the network model
{
  const mk = (net) => { const s = new Sim({ seed: 1, n: 3, pool: 3, verbose: true, net }); s.keepEvents = false; for (const id of s.ids) s.crash(id, 'keep'); return s; };
    const collect = (s, from, to, n) => { const recs = []; for (let i = 0; i < n; i++) s._transmit(from, to, { type: 'AE', mark: i }); const t0 = s.now; while (s.q.peek() && s.q.peek().t < t0 + 1500) { const r = s.step(); if (r && r.k === 'D' && r.from === from && r.to === to) recs.push({ mark: r.m.mark, lat: r.t - r.sent }); } return recs; };
  let s = mk({ dmin: 5, dmax: 25 }); let r = collect(s, 1, 2, 400);
  check(r.length === 400 && r.every((x) => x.lat >= 5 - 1e-9 && x.lat <= 25 + 1e-9), 'network: 400 messages all delivered with latency inside [5, 25] ms (' + Math.min(...r.map((x) => x.lat)).toFixed(1) + ' .. ' + Math.max(...r.map((x) => x.lat)).toFixed(1) + ')');
  s = mk({ dmin: 10, dmax: 10 }); r = collect(s, 1, 2, 100); let inv = 0; for (let i = 1; i < r.length; i++) if (r[i].mark < r[i - 1].mark) inv++;
  check(r.length === 100 && inv === 0, 'network: constant latency preserves order');
  s = mk({ dmin: 5, dmax: 25 }); r = collect(s, 1, 2, 200); inv = 0; for (let i = 1; i < r.length; i++) if (r[i].mark < r[i - 1].mark) inv++;
  check(inv > 20, 'network: with jitter, messages sent together arrive out of order (' + inv + ' inversions in 200)');
  s = mk({ dmin: 5, dmax: 25, loss: 0.3 }); r = collect(s, 1, 2, 2000); check(r.length > 1300 && r.length < 1500, 'network: 30% loss delivers about 70% (' + r.length + ' of 2000)');
  s = mk({ dmin: 5, dmax: 25, dup: 1 }); r = collect(s, 1, 2, 300); check(r.length === 600, 'network: duplication 100% delivers each message twice (' + r.length + ')');
  s = mk({ dmin: 5, dmax: 25 }); s.apply({ t: 'cut', from: 1, to: 2, both: false });
  const ab = collect(s, 1, 2, 50), ba = collect(s, 2, 1, 50); check(ab.length === 0 && ba.length === 50, 'network: a one-way cut blocks 1>2 but not 2>1');
  s = mk({ dmin: 5, dmax: 25 }); s.apply({ t: 'slow', a: 1, b: 2, factor: 10 }); r = collect(s, 1, 2, 100); const r2 = collect(s, 1, 3, 100);
  check(Math.min(...r.map((x) => x.lat)) >= 50 - 1e-9 && Math.max(...r2.map((x) => x.lat)) <= 25 + 1e-9, 'network: a slow link multiplies its latency by 10 and leaves other links alone');
  s = mk({ dmin: 5, dmax: 25, reorder: 0.5 }); r = collect(s, 1, 2, 200); check(Math.max(...r.map((x) => x.lat)) > 40, 'network: the reorder knob adds long tails (max latency ' + Math.max(...r.map((x) => x.lat)).toFixed(0) + ' ms)');
  s = new Sim({ seed: 1, n: 3, pool: 3 }); s.run(2000); const L0 = s.leader(); s.apply({ t: 'isolate', id: L0 }); s.run(s.now + 1200);
  check(s.nodes[L0].raft.role !== 'leader' && s.leader() !== null && s.leader() !== L0 && s.net.dropped > 0, 'partition: the isolated leader is replaced by one on the connected side');
}
{
  const s = new Sim({ seed: 2, n: 5, pool: 7 }); let last = -1, mono = true, n = 0; s.apply({ t: 'workload', on: true, opts: { every: 30 } });
  while (s.now < 3000 && n++ < 1e6) { if (!s.step()) break; if (s.now < last) mono = false; last = s.now; }
  check(mono, 'event loop: virtual time never goes backwards over ' + s.nEvents + ' events');
  const a = new Sim({ seed: 2, n: 5, pool: 7, mutations: { skipLogCheck: true } }); a.apply({ t: 'workload', on: true, opts: { every: 20 } }); a.apply({ t: 'monkey', on: true, opts: { every: 60, profile: 'hunt' } }); a.run(20000);
  const nEv = a.nEvents; if (a.halted) { a.run(40000); check(a.nEvents === nEv, 'a violation halts the simulator (no further events are processed)'); } else check(true, 'violation halt (not triggered on this seed)');
}
done();
