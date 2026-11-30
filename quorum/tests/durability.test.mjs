// Durability and exactly-once: the disk model, write-ahead ordering, snapshot / restore / InstallSnapshot, torn-write recovery,
// and client sessions under retries, loss and duplicate delivery (checked against an independent oracle that replays the committed log).
import { harness, Raft, Sim, U } from './lib.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const Scn = require('../js/scenarios.js');
const { check, done, info } = harness('durability');
const { RaftNode, applyOps, newSM, cloneSM, smApply, smDigest } = Raft;

// ---------------------------------------------------------------- 1. the disk model
{
  const e = (i, t, d) => ({ index: i, term: t, type: 'cmd', data: d || { client: 'c', seq: i, op: { t: 'put', k: 'x', v: i } } });
  const d = { term: 0, votedFor: null, snap: { index: 0, term: 0, config: [1, 2, 3], state: newSM() }, log: [] };
  applyOps(d, [{ k: 'hs', term: 2, votedFor: 3 }, { k: 'ent', e: e(1, 1) }, { k: 'ent', e: e(2, 1) }, { k: 'ent', e: e(3, 2) }]);
  check(d.term === 2 && d.votedFor === 3 && d.log.length === 3, 'disk: hard state and appended records land');
  applyOps(d, [{ k: 'trunc', from: 3 }, { k: 'ent', e: e(3, 3) }]);
  check(d.log.length === 3 && d.log[2].term === 3, 'disk: truncate then append replaces the tail');
  applyOps(d, [{ k: 'snap', snap: { index: 2, term: 1, config: [1, 2, 3], state: newSM() }, reset: false }]);
  check(d.snap.index === 2 && d.log.length === 1 && d.log[0].index === 3, 'disk: a snapshot drops the log prefix and keeps the suffix');
  applyOps(d, [{ k: 'snap', snap: { index: 9, term: 4, config: [1, 2, 3], state: newSM() }, reset: true }]);
  check(d.snap.index === 9 && d.log.length === 0, 'disk: a reset snapshot (InstallSnapshot, no matching suffix) empties the log');
  applyOps(d, [{ k: 'ent', e: e(10, 4) }, { k: 'trunc', from: 10 }]);
  check(d.log.length === 0, 'disk: truncating relative to the snapshot base');
}

// ---------------------------------------------------------------- 2. write-ahead ordering: nothing leaves before its write is durable
{
  const writes = [], sends = []; let seq = 0, t = 1000;
  const env = { now: () => t, rng: () => 0.5, send: (to, msg, dep) => sends.push({ to, msg, dep }), diskWrite: (ops) => { writes.push({ seq: ++seq, ops }); return seq; } };
  const n = new RaftNode(2, { mutations: {} }, env, null, [1, 2, 3]);
  n.recv(1, { type: 'RV', term: 4, cand: 1, lastIdx: 0, lastTerm: 0 });
  const vote = sends.find((s) => s.msg.type === 'RVR');
  const w = writes.find((x) => x.ops.some((o) => o.k === 'hs' && o.term === 4 && o.votedFor === 1));
  check(vote && vote.msg.granted && w && vote.dep >= w.seq, 'a vote reply is gated on the write of (term, votedFor): dep ' + (vote && vote.dep) + ' >= write ' + (w && w.seq));
  const writes2 = [], sends2 = []; let seq2 = 0;
  const env2 = { now: () => 1000, rng: () => 0.5, send: (to, msg, dep) => sends2.push({ to, msg, dep }), diskWrite: (ops) => { writes2.push({ seq: ++seq2, ops }); return seq2; } };
  const m = new RaftNode(2, { mutations: { noPersistVote: true } }, env2, null, [1, 2, 3]);
  m.recv(1, { type: 'RV', term: 4, cand: 1, lastIdx: 0, lastTerm: 0 });
  check(writes2.some((x) => x.ops.some((o) => o.k === 'hs' && o.term === 4 && o.votedFor === null)), 'the noPersistVote mutant writes the term but not the vote');
  // AppendEntries: the ack waits for the entries
  const wr = [], sd = []; let sq = 0;
  const env3 = { now: () => 1000, rng: () => 0.5, send: (to, msg, dep) => sd.push({ to, msg, dep }), diskWrite: (ops) => { wr.push({ seq: ++sq, ops }); return sq; } };
  const f = new RaftNode(2, { mutations: {} }, env3, null, [1, 2, 3]);
  f.recv(1, { type: 'AE', term: 1, leader: 1, prev: 0, prevTerm: 0, entries: [{ index: 1, term: 1, type: 'cmd', data: { client: 'c', seq: 1, op: { t: 'put', k: 'x', v: 1 } } }], commit: 0, seq: 1 });
  const ack = sd.find((s) => s.msg.type === 'AER' && s.msg.success), ent = wr.find((x) => x.ops.some((o) => o.k === 'ent'));
  check(ack && ent && ack.dep >= ent.seq, 'an AppendEntries acknowledgement is gated on the write of the entries');
  // a leader does not count its own unsynced entries toward commit
  const wl = [], sl = []; let ql = 0;
  const env4 = { now: () => 1000, rng: () => 0.5, send: (to, msg, dep) => sl.push({ to, msg, dep }), diskWrite: (ops) => { wl.push({ seq: ++ql, ops }); return ql; } };
  const solo = new RaftNode(1, { mutations: {}, noop: true }, env4, null, [1]);
  solo.electionDeadline = 0; solo.tick();
  check(solo.role === 'leader' && solo.commitIndex === 0, 'a single-server leader has not committed its no-op before the write is durable');
  solo.onSynced(ql);
  check(solo.commitIndex === 1, 'and commits it the moment the write is synced');
}

// ---------------------------------------------------------------- 3. state machine and sessions
{
  const sm = newSM(); const d = (c, s, op) => ({ client: c, seq: s, op });
  const r1 = smApply(sm, d('a', 1, { t: 'put', k: 'x', v: 1 }));
  const r2 = smApply(sm, d('a', 1, { t: 'put', k: 'x', v: 1 }));
  check(r1.executed && !r2.executed && sm.kv.x === 1, 'sessions: the second delivery of (a,1) is not executed');
  smApply(sm, d('b', 1, { t: 'put', k: 'x', v: 2 }));
  const r3 = smApply(sm, d('a', 1, { t: 'put', k: 'x', v: 1 }));
  check(!r3.executed && sm.kv.x === 2, 'sessions: a late duplicate does not overwrite a newer write by another client');
  const c1 = smApply(sm, d('a', 2, { t: 'cas', k: 'x', e: 2, v: 3 })), c2 = smApply(sm, d('a', 2, { t: 'cas', k: 'x', e: 2, v: 3 }));
  check(c1.res.ok && c2.res.ok && !c2.executed && sm.kv.x === 3, 'sessions: a duplicated cas returns the cached result (true), not a failure, and applies once');
  const snap = cloneSM(sm); smApply(sm, d('a', 3, { t: 'put', k: 'y', v: 9 }));
  check(!('y' in snap.kv) && snap.sessions.a.seq === 2, 'a snapshot is a deep copy');
  const sm2 = cloneSM(snap); smApply(sm2, d('a', 3, { t: 'put', k: 'y', v: 9 })); const dup = smApply(sm2, d('a', 2, { t: 'cas', k: 'x', e: 2, v: 3 }));
  check(smDigest(sm) === smDigest(sm2) && !dup.executed, 'restoring from a snapshot and replaying gives the same state, and its session table still suppresses duplicates');
  const nd = newSM(); smApply(nd, d('a', 1, { t: 'put', k: 'x', v: 1 }), true); const again = smApply(nd, d('a', 1, { t: 'put', k: 'x', v: 1 }), true);
  check(again.executed, 'the noDedup mutant re-executes (sanity: the test above has teeth)');
}

// ---------------------------------------------------------------- 4. snapshot, crash, restore
{
  let ok = 0, bad = 0, fromSnap = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const sim = new Sim({ seed, n: 5, pool: 5, raft: { snapshotThreshold: 6 + (seed % 7) } });
    sim.apply({ t: 'workload', on: true, opts: { every: 30, nClients: 3 } }); sim.run(2500);
    const victim = sim.ids[seed % 5], n = sim.nodes[victim], before = n.raft.snap.index;
    sim.crash(victim, 'keep'); sim.restart(victim);
    const r = n.raft, dsnap = n.disk.durable.snap;
    const startOk = r.snap.index === dsnap.index && r.lastApplied === dsnap.index && r.commitIndex === dsnap.index && smDigest(r.sm) === smDigest(dsnap.state);
    if (dsnap.index > 0) fromSnap++;
    sim.run(sim.now + 4000, { until: (s) => { const l = s.leader(); return l !== null && s.nodes[l].raft.lastApplied === r.lastApplied && r.lastApplied > before; } });
    const l = sim.leader();
    if (startOk && !sim.halted && l !== null) ok++; else bad++;
  }
  info(`snapshot restarts: ${ok} ok, ${fromSnap} from a real snapshot`);
  check(bad === 0, `restart from a snapshot restores exactly the snapshot state and index, then catches up: ${ok}/60 (${fromSnap} restarts really started from a snapshot)`, bad + ' bad');
}
// InstallSnapshot end to end
{
  const sc = Scn.byId('snapshot-catchup'), sim = new Sim(sc.cfg), script = sc.script(); Scn.runScript(sim, script, 60000);
  const l = sim.leader(), ln = sim.nodes[l].raft;
  const digs = sim.ids.map((i) => smDigest(sim.nodes[i].raft.sm)), installs = sim.net.byType.IS || 0;
  check(script.done && !sim.halted && installs > 0, 'snapshot-catchup scenario: the lagging follower was sent InstallSnapshot (' + installs + ' sent)');
  check(sim.ids.every((i) => sim.nodes[i].raft.lastApplied === ln.commitIndex) && new Set(digs).size === 1, 'afterwards all five state machines are identical at the same applied index (' + ln.commitIndex + ')');
}
// installing a snapshot over a log that already contains its last entry keeps the newer suffix; otherwise replaces the log
{
  const mk = () => { const writes = []; let q = 0; const env = { now: () => 1000, rng: () => 0.5, send: () => {}, diskWrite: (ops) => { writes.push(ops); return ++q; } }; return { env, writes }; };
  const ent = (i, t) => ({ index: i, term: t, type: 'cmd', data: { client: 'c', seq: i, op: { t: 'put', k: 'k' + i, v: i } } });
  const log = [ent(1, 1), ent(2, 1), ent(3, 2), ent(4, 2), ent(5, 2)];
  const state = { kv: { k1: 1, k2: 2, k3: 3 }, sessions: { c: { seq: 3, res: { ok: true } } } };
  let m = mk(); const a = new RaftNode(2, { mutations: {} }, m.env, { term: 2, snap: { index: 0, term: 0, config: [1, 2, 3], state: newSM() }, log }, [1, 2, 3]);
  a.recv(1, { type: 'IS', term: 2, leader: 1, snap: { index: 3, term: 2, config: [1, 2, 3], cfgIndex: 0, state } });
  check(a.snap.index === 3 && a.log.length === 2 && a.log[0].index === 4 && a.lastApplied === 3 && a.sm.kv.k3 === 3, 'InstallSnapshot with a matching entry keeps the 2 newer entries');
  check(m.writes.some((ops) => ops.some((o) => o.k === 'snap' && o.reset === false)), 'and persists it as a non-reset snapshot record');
  m = mk(); const b = new RaftNode(2, { mutations: {} }, m.env, { term: 2, snap: { index: 0, term: 0, config: [1, 2, 3], state: newSM() }, log: [ent(1, 1), ent(2, 1), ent(3, 1)] }, [1, 2, 3]);
  b.recv(1, { type: 'IS', term: 2, leader: 1, snap: { index: 3, term: 2, config: [1, 2, 3], cfgIndex: 0, state } });
  check(b.snap.index === 3 && b.log.length === 0 && b.lastIndex() === 3, 'InstallSnapshot whose last entry conflicts in term discards the whole log');
  m = mk(); const c = new RaftNode(2, { mutations: {} }, m.env, { term: 2, snap: { index: 0, term: 0, config: [1, 2, 3], state: newSM() }, log }, [1, 2, 3]);
  c.commitIndex = 4; c.lastApplied = 4; c.recv(1, { type: 'IS', term: 2, leader: 1, snap: { index: 3, term: 2, config: [1, 2, 3], cfgIndex: 0, state } });
  check(c.snap.index === 0 && c.log.length === 5, 'a snapshot older than our commit index is ignored');
}

// ---------------------------------------------------------------- 5. torn writes
{
  let bad = 0; const lens = [];
  for (let keep = 0; keep <= 6; keep++) {
    const sc = Scn.byId('torn-write'), sim = new Sim(Object.assign({}, sc.cfg, { verbose: true })), script = sc.script({ keep });
    let crashNote = null; Scn.runScript(sim, script, 60000, (c) => { if (c.t === 'kill') crashNote = c; });
    const l = sim.leader(), ln = sim.nodes[l].raft;
    const logs = sim.ids.map((i) => sim.nodes[i].raft.log.map((e) => e.term + ':' + e.index));
    const okRun = script.done && !sim.halted && sim.ids.every((i) => sim.nodes[i].raft.lastApplied === ln.commitIndex) && new Set(logs.map((x) => x.join(','))).size === 1 && sim.lin().ok === true;
    if (!okRun) { bad++; info('torn-write keep=' + keep + ' failed: ' + JSON.stringify({ done: script.done, halted: sim.halted, logs })); }
    lens.push(ln.lastIndex());
  }
  check(bad === 0, 'torn-write scenario with 0..6 of the records surviving the crash: the log is repaired, nothing violated, histories linearizable (7/7)');
  // the follower must not have promised what the disk lost: across a crash with every possible tear length, no entry that reached only the torn disk was committed
  let tornRuns = 0, promisedBad = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const sim = new Sim({ seed, n: 3, pool: 3, disk: { fsyncMin: 3, fsyncMax: 9 } });
    sim.apply({ t: 'workload', on: true, opts: { every: 12, nClients: 4 } });
    for (let k = 0; k < 6; k++) { sim.apply({ t: 'crashOnWrite', id: 'random', disk: 'tear', after: 20 + (seed % 5) * 30 }); sim.run(sim.now + 450); }
    sim.apply({ t: 'recover' }); sim.apply({ t: 'workload', on: false }); sim.run(sim.now + 3000);
    tornRuns += sim.stats.torn; if (sim.halted || sim.lin().ok !== true) promisedBad++;
  }
  info(tornRuns + ' torn multi-record writes in 400 runs');
  check(promisedBad === 0 && tornRuns > 20, `400 runs of repeated crash-during-write (${tornRuns} genuinely torn multi-record writes): no violation, histories linearizable`, promisedBad + ' bad');
}
// an unsynced write is lost with the crash and was never acknowledged or counted
{
  let lostCases = 0, bad = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const sim = new Sim({ seed, n: 3, pool: 3, disk: { fsyncMin: 6, fsyncMax: 12 } });
    sim.run(2000, { until: (s) => s.leader() !== null && s.nodes[s.leader()].raft.commitIndex >= 1 });
    const L = sim.leader(); if (L === null) continue; const ln = sim.nodes[L].raft, before = ln.commitIndex;
    sim.apply({ t: 'client', cid: 'c1', op: { t: 'put', k: 'q', v: 'lost?' }, to: L, once: true });
    sim.run(sim.now + 100, { until: (s) => ln.lastIndex() > before && s.nodes[L].disk.pending.length > 0 });
    if (!(ln.lastIndex() > before && sim.nodes[L].disk.pending.length > 0)) continue;
    lostCases++; const idx = ln.lastIndex();
    sim.crash(L, 'lose');
    const committedAnywhere = sim.ids.some((i) => sim.nodes[i].raft.commitIndex >= idx && sim.nodes[i].alive);
    if (committedAnywhere || sim.nodes[L].disk.durable.log.length >= idx) bad++;
    sim.apply({ t: 'recover' }); sim.run(sim.now + 3000);
    if (sim.halted) bad++;
  }
  info(lostCases + ' leader-crash-with-unsynced-entry cases');
  check(lostCases > 100 && bad === 0, `leader crashes with an unsynced entry (${lostCases} cases): the entry is gone from disk, was not committed by anyone, and the cluster carries on`, bad + ' bad');
}

// ---------------------------------------------------------------- 6. exactly-once under retries, loss and duplicate delivery
function oracle(log) {                                      // independent replay of a committed log: first occurrence of (client,seq) executes
  const kv = {}, seen = new Map(), results = new Map();
  for (const e of log) {
    if (e.type !== 'cmd') continue; const k = e.data.client + ':' + e.data.seq; if (seen.has(k)) continue; seen.set(k, true);
    const op = e.data.op; let res;
    if (op.t === 'put') { kv[op.k] = op.v; res = { ok: true }; } else if (op.t === 'del') { delete kv[op.k]; res = { ok: true }; }
    else if (op.t === 'cas') { const cur = op.k in kv ? kv[op.k] : null, hit = cur === op.e; if (hit) { if (op.v === null) delete kv[op.k]; else kv[op.k] = op.v; } res = { ok: hit }; }
    results.set(k, res);
  }
  return { kv, results, distinct: seen.size };
}
{
  let runs = 0, bad = 0, dupEntries = 0, retried = 0, ops = 0, compared = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const sim = new Sim({ seed, n: 3 + (seed % 3), pool: 7, raft: { snapshotThreshold: 0 }, net: { dup: 0.4, loss: 0.2, dmin: 3, dmax: 30, reorder: 0.2 } });
    sim.apply({ t: 'workload', on: true, opts: { every: 25, nClients: 3 } });
    for (let k = 0; k < 8; k++) { sim.run(sim.now + 500); sim.apply({ t: 'kill', id: 'leader', disk: 'keep' }); sim.run(sim.now + 200); sim.apply({ t: 'start', id: 'dead' }); }
    sim.apply({ t: 'workload', on: false }); sim.apply({ t: 'recover' }); sim.apply({ t: 'client', cid: 'z', op: { t: 'put', k: 'z', v: 'end' }, persistent: true }); sim.run(sim.now + 6000);
    runs++; if (sim.halted) { bad++; continue; }
    const l = sim.leader(); if (l === null) { bad++; continue; }
    const ln = sim.nodes[l].raft, log = ln.log.slice(0, ln.commitIndex - ln.snap.index), o = oracle(log);
    const cnt = new Map(); for (const e of log) if (e.type === 'cmd') { const k = e.data.client + ':' + e.data.seq; cnt.set(k, (cnt.get(k) || 0) + 1); }
    for (const v of cnt.values()) if (v > 1) dupEntries++;
    if (Raft.smDigest(ln.sm) !== Raft.smDigest({ kv: o.kv, sessions: ln.sm.sessions })) bad++;           // state machine equals the oracle's replay
    if (sim.mon.execAt.size !== o.distinct) bad++;                                                      // every distinct (client, seq) ran exactly once
    for (const h of sim.history) { if (h.ret === null || h.kind === 'get') continue; ops++; const r = o.results.get(h.cid + ':' + h.seq); if (!r) { bad++; continue; } compared++; if (h.kind === 'cas' && r.ok !== h.ok) bad++; }
    retried += [...sim.history].filter((h) => h.ret !== null).length;
  }
  check(bad === 0, `exactly-once: ${runs} runs with 40% duplication, 20% loss, reordering and leader crashes: state machine = oracle replay of the committed log, every (client,seq) executed once, every observed cas result equals the first execution's (${compared} results compared)`, bad + ' bad');
  info(dupEntries + ' duplicate (client,seq) proposals in the logs; ' + compared + ' results compared');
  check(dupEntries >= 20, 'the logs really contained duplicate proposals of the same (client, seq): ' + dupEntries + ' (suppressed at apply time)', String(dupEntries));
}
{
  let caught = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const sim = new Sim({ seed, n: 3, pool: 3, net: { dup: 0.4, loss: 0.1 }, mutations: { noDedup: true } });
    sim.apply({ t: 'workload', on: true, opts: { every: 25, nClients: 3 } }); sim.run(4000); if (sim.halted) caught++;
  }
  info('noDedup caught in ' + caught + '/40');
  check(caught >= 30, `the same workload with the session table removed is caught in ${caught}/40 runs (the test has teeth)`);
}
done();
