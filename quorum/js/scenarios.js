/* QUORUM - scenarios.js : the scenario library and the script runner.
 *
 * A scenario is { id, group, title, cfg (simulator config), blurb (the one-paragraph explanation), script() }.
 * script() builds a fresh Script: a list of steps that is polled after every event and answers with the commands to apply now.
 *   { say }            a caption (becomes a note in the event log)
 *   { cmd }            a command object, or a function (sim) => command(s) evaluated at that moment (so it can say "kill the leader")
 *   { wait: ms }       virtual milliseconds
 *   { until, max }     until predicate(sim) is true, or max ms have passed
 * Commands are recorded by the timeline, so a replay never re-evaluates a script: it just replays what the script did.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./raft.js'));
  else { root.Qm = root.Qm || {}; root.Qm.Scenarios = factory(root.Qm.Raft); }
})(typeof self !== 'undefined' ? self : this, function (R) {
  'use strict';

  class Script {
    constructor(steps) { this.steps = steps; this.i = 0; this.entered = -1; this.t0 = 0; this.caption = ''; this.done = false; this.timedOut = []; }
    get progress() { return this.steps.length ? this.i / this.steps.length : 1; }
    /** Commands to apply right now; [] when waiting. */
    poll(sim) {
      const out = [];
      while (this.i < this.steps.length) {
        const st = this.steps[this.i];
        if (st.say !== undefined) { out.push({ t: 'note', text: st.say }); this.caption = st.say; this.i++; continue; }
        if (st.t !== undefined) { out.push(st); this.i++; continue; }       // a bare command object is a step too
        if (st.cmd !== undefined) {
          if (typeof st.cmd === 'function') { if (out.length) return out; const c = st.cmd(sim); if (c) { if (Array.isArray(c)) out.push.apply(out, c); else out.push(c); } }
          else if (Array.isArray(st.cmd)) out.push.apply(out, st.cmd);
          else out.push(st.cmd);
          this.i++; continue;
        }
        if (out.length) return out;                         // let the commands above take effect before testing a condition
        if (this.entered !== this.i) { this.entered = this.i; this.t0 = sim.now; }
        if (st.wait !== undefined) { if (sim.now - this.t0 >= st.wait) { this.i++; continue; } return out; }
        if (st.until) { if (st.until(sim)) { this.i++; continue; } if (sim.now - this.t0 >= (st.max || 5000)) { this.timedOut.push(this.i); this.i++; continue; } return out; }
        this.i++;
      }
      this.done = true; return out;
    }
  }
  const say = (text) => ({ say: text });
  const cmd = (c) => ({ cmd: c });
  const wait = (ms) => ({ wait: ms });
  const until = (pred, max) => ({ until: pred, max: max || 5000 });

  const hasLeader = (s) => s.leader() !== null;
  const put = (cid, k, v, to, once) => ({ t: 'client', cid, op: { t: 'put', k, v }, to, once });
  const get = (cid, k, to) => ({ t: 'client', cid, op: { t: 'get', k }, to });
  const ready = (s) => { const l = s.leader(); return l !== null && s.nodes[l].raft._canChangeConfig(); };
  const settled = (s) => {                                  // every live member has applied everything the leader committed
    const l = s.leader(); if (l === null) return false; const ln = s.nodes[l].raft;
    return ln.config.every((id) => { const n = s.nodes[id]; return n.alive && n.raft.lastApplied === ln.commitIndex && n.raft.commitIndex === ln.commitIndex; });
  };
  const quiet = (s) => { for (const k in s.clients) { const c = s.clients[k]; if (c.cur || c.queue.length) return false; } return settled(s); };   // settled AND no client request still on its way
  const violated = (s) => s.halted;

  // ---------------------------------------------------------------------------------------------------------------- scenarios
  const LIB = [];
  const add = (sc) => { LIB.push(sc); return sc; };

  add({
    id: 'free', group: 'Walkthrough', title: 'Playground (five servers, free play)',
    cfg: { seed: 42, n: 5, pool: 7 },
    blurb: 'Five servers, no script. A leader is elected within a few hundred virtual milliseconds and a client writes to it. Everything on the screen is the real protocol: kill servers, drag a line across the ring to cut the network, slow a link, raise the drop rate, send puts and gets, then scrub the timeline back and watch the same run replay from its seed. Servers 6 and 7 are spares you can add to the cluster.',
    script: () => new Script([
      until(hasLeader, 3000), put('c1', 'x', '1'), wait(250), put('c1', 'y', '2'), wait(250), get('c2', 'x'),
      cmd({ t: 'workload', on: true, opts: { every: 260, nClients: 3 } }),
    ]),
  });

  add({
    id: 'leader-failure', group: 'Walkthrough', title: 'Leader failure',
    cfg: { seed: 11, n: 5, pool: 5 },
    blurb: 'The basic promise of Raft. A leader serves clients and sends heartbeats. When it crashes, the followers stop hearing from it, one of them times out first, asks for votes with a higher term, and wins a majority. Because a candidate can only win with a log at least as up to date as a majority of the cluster, the new leader already holds every committed entry, so nothing a client was told is "done" is lost. When the old leader restarts it sees the higher term, steps down, and its log is brought in line.',
    script: () => { let dead = null; return new Script([
      say('Five servers boot with empty logs. Each waits a random 150-300 ms, then asks for votes.'),
      until(hasLeader, 3000),
      say('A leader is elected. A client writes x=1; it counts as committed once a majority has stored it.'),
      put('c1', 'x', '1'), wait(350),
      say('The leader crashes with no warning. The followers stop receiving heartbeats.'),
      cmd((s) => { dead = s.leader(); return { t: 'kill', id: dead, disk: 'keep' }; }),
      until((s) => s.leader() !== null && s.leader() !== dead, 3000),
      say('A follower timed out first, won a majority in a higher term, and is the new leader. Another write goes through.'),
      put('c1', 'x', '2'), wait(500),
      say('The old leader restarts from its disk, learns of the higher term, steps down and catches up.'),
      cmd(() => ({ t: 'start', id: dead })), until(settled, 3000), wait(200),
      say('All five logs agree again.'),
    ]); },
  });

  add({
    id: 'split-vote', group: 'Walkthrough', title: 'Split vote',
    cfg: { seed: 5, n: 5, pool: 5, raft: { preVote: false, stickiness: false } },
    blurb: 'If several servers time out at nearly the same moment they all become candidates, and each can only vote once per term. Here servers 1, 2 and 3 start an election together while the links are arranged so that server 4 hears from 1 first and server 5 hears from 2 first: the votes split 2-2-1 and nobody reaches three. Nothing breaks, nobody leads, and the randomised timeouts do their job: whichever candidate times out first in the next term gets the cluster to itself. (PreVote is off here so the classic collision is visible.)',
    script: () => new Script([
      say('Servers 1, 2 and 3 will time out at the same instant. Links 1-5, 2-4, 3-4 and 3-5 are slow.'),
      cmd([{ t: 'slow', a: 1, b: 5, factor: 12 }, { t: 'slow', a: 2, b: 4, factor: 12 }, { t: 'slow', a: 3, b: 4, factor: 12 }, { t: 'slow', a: 3, b: 5, factor: 12 }]),
      wait(4),
      cmd([{ t: 'timeout', id: 1 }, { t: 'timeout', id: 2 }, { t: 'timeout', id: 3 }]),
      say('Three candidates in term 1. Server 4 votes for 1, server 5 votes for 2, server 3 gets only its own vote.'),
      wait(110),
      cmd({ t: 'heal' }),
      say('Nobody has three votes. The links are repaired; the next randomised timeout decides.'),
      until((s) => s.leader() !== null, 3000), wait(300),
      say('One candidate timed out first in a later term and won. A split costs time, not safety.'),
    ]),
  });

  add({
    id: 'minority-leader', group: 'Walkthrough', title: 'Partition with a minority leader',
    cfg: { seed: 23, n: 5, pool: 5 },
    blurb: 'The network splits into {leader, one follower} and three others. The old leader keeps accepting a client write but can never get it to three servers, so it is never committed. The three-server side elects a new leader and commits other writes. The old leader notices it has lost contact with a majority and steps down (CheckQuorum); when the network heals its uncommitted entry is overwritten by the new leader\'s log. Committed data is never lost; uncommitted data may be. (Flip on "commit without majority" and rerun this to see what the majority rule protects.)',
    script: () => { let L = null, F = null; return new Script([
      until(hasLeader, 3000), put('c1', 'x', '1'), until(quiet, 2000),
      say('The cluster is healthy and x=1 is committed everywhere.'),
      cmd((s) => { L = s.leader(); F = s.ids.filter((i) => i !== L)[0]; return { t: 'partition', groups: [[L, F], s.ids.filter((i) => i !== L && i !== F)] }; }),
      say('Partition: the leader keeps one follower, the other three are cut off.'),
      cmd(() => put('c2', 'x', '2', L)),
      say('A client writes x=2 to the old leader. It appends it, but only two of five servers can ever have it.'),
      until((s) => s.ids.some((i) => i !== L && i !== F && s.nodes[i].raft.role === 'leader'), 3000),
      say('The majority side elected a new leader. It commits x=3.'),
      cmd((s) => put('c3', 'x', '3', s.leader())), wait(500),
      say('The old leader heard from no majority and stepped down. The network heals.'),
      cmd({ t: 'heal' }), until(settled, 4000), wait(300),
      say('Servers converge on the new leader\'s log; the minority write is gone, but it was never acknowledged as committed.'),
    ]); },
  });

  add({
    id: 'figure-8', group: 'Walkthrough', title: 'Figure 8: why old terms never commit by counting',
    cfg: { seed: 8, n: 5, pool: 5, raft: { noop: false, preVote: false, stickiness: false } },
    blurb: 'Figure 8 of the Raft paper. Server 1 replicates a term-1 entry to a minority, then crashes. Server 5 wins term 2 and writes a different entry. Server 1 comes back, wins a later term, and replicates its old entry to a majority. It looks committed, but if server 1 dies and server 5 (whose last entry has a higher term) wins, that entry is overwritten. So Raft only commits an entry from an earlier term indirectly, when a current-term entry on top of it reaches a majority. This run follows the paper\'s schedule exactly (the term-start no-op is turned off, because the no-op is itself what hides this case in practice). It ends safely. Flip on "count old-term entries" and replay it to watch leader completeness fail.',
    script: () => { const sk = [{ t: 'skew', id: 2, rate: 0.2 }, { t: 'skew', id: 3, rate: 0.2 }, { t: 'skew', id: 4, rate: 0.2 }]; return new Script([
      say('(a) Server 1 is elected leader of term 1. Servers 2, 3 and 4 get slow clocks so their own timeouts do not interfere with the script.'),
      cmd(sk), cmd({ t: 'timeout', id: 1 }), until((s) => s.leader() === 1, 2000),
      cmd({ t: 'partition', groups: [[1, 2], [3, 4, 5]] }),
      put('c1', 'x', 'A', 1, true), until((s) => s.nodes[2].raft.lastIndex() >= 1, 1000), wait(40),
      say('(a) Server 1 stores the entry (term 1) and copies it to server 2 only. Two of five: not committed.'),
      cmd({ t: 'kill', id: 1, disk: 'keep' }), cmd({ t: 'heal' }),
      say('(b) Server 1 crashes. Server 5 times out and wins term 2 with votes from 3 and 4.'),
      cmd({ t: 'timeout', id: 5 }), until((s) => s.leader() === 5, 2000),
      cmd({ t: 'isolate', id: 5 }), put('c2', 'x', 'B', 5, true), until((s) => s.nodes[5].raft.lastIndex() >= 1, 1000), wait(20),
      say('(b) Server 5 appends its own entry for index 1 (term 2) but is cut off before copying it anywhere.'),
      cmd({ t: 'kill', id: 5, disk: 'keep' }), cmd({ t: 'heal' }), cmd({ t: 'start', id: 1 }), cmd({ t: 'partition', groups: [[1, 2, 3], [4]] }),
      say('(c) Server 5 crashes, server 1 restarts and wins a later term, then copies its term-1 entry to server 3: now 1, 2 and 3 hold it, a majority.'),
      cmd({ t: 'timeout', id: 1 }), until((s) => s.leader() === 1, 2000), until((s) => s.nodes[3].raft.lastIndex() >= 1, 1500), wait(150),
      say('The correct rule refuses to commit it: the entry is from term 1, not from the leader\'s current term.'),
      cmd({ t: 'kill', id: 1, disk: 'keep' }), cmd({ t: 'heal' }), cmd({ t: 'start', id: 5 }),
      say('(d) Server 1 crashes again. Server 5 (last entry term 2) is more up to date than servers 2 and 3 (last entry term 1), so it can win.'),
      cmd({ t: 'timeout', id: 5 }), wait(60), cmd({ t: 'timeout', id: 5 }), until((s) => s.leader() === 5, 2000), cmd(sk.map((c) => ({ t: 'skew', id: c.id, rate: 1 }))),
      say('Server 5 wins again, in a later term, and overwrites index 1 everywhere. Had that entry been committed by counting, this would have lost it.'),
      wait(800),
    ]); },
  });

  add({
    id: 'snapshot-catchup', group: 'Walkthrough', title: 'Lagging follower catches up via snapshot',
    cfg: { seed: 31, n: 5, pool: 5, raft: { snapshotThreshold: 8 } },
    blurb: 'A follower is cut off while the cluster keeps working. Every server snapshots its state machine and discards the log prefix once enough entries are applied, so by the time the follower returns, the entries it is missing no longer exist anywhere in the leader\'s log. Replaying them is impossible, so the leader sends InstallSnapshot: the whole state machine (key-value map and client sessions) at an index. The follower replaces its state, keeps any consistent suffix, and resumes normal replication. The log strips show the snapshot boundary moving.',
    script: () => { let F = null; return new Script([
      until(hasLeader, 3000), put('c1', 'x', '0'), until(quiet, 2000),
      say('A healthy cluster. Snapshots are taken every 8 applied entries.'),
      cmd((s) => { F = s.ids.filter((i) => i !== s.leader())[0]; return { t: 'partition', groups: [[F], s.ids.filter((i) => i !== F)] }; }),
      say('One follower is cut off. A workload writes about 40 entries.'),
      cmd({ t: 'workload', on: true, opts: { every: 45, nClients: 2 } }), wait(1800), cmd({ t: 'workload', on: false }),
      say('The others compacted their logs past what the isolated follower has. The network heals.'),
      cmd({ t: 'heal' }), until((s) => s.nodes[F].raft.snap.index > 0 && settled(s), 4000), wait(300),
      say('The leader sent InstallSnapshot; the follower is current again without replaying the discarded entries.'),
    ]); },
  });

  add({
    id: 'membership', group: 'Walkthrough', title: 'Membership change',
    cfg: { seed: 17, n: 3, pool: 5 },
    blurb: 'Changing the cluster is itself a log entry. Raft changes one server at a time, because any majority of the old and the new configuration then overlap. A new server first joins as a non-voting learner and is caught up from the leader\'s log; only when it is current does the leader append the configuration entry. Each server uses the latest configuration in its log as soon as it is appended. Here the cluster grows from three to five and then removes its own leader, which keeps leading until the new configuration is committed and then steps down.',
    script: () => { let old = null; return new Script([
      until(ready, 3000), put('c1', 'x', '1'), until(quiet, 2000),
      say('Three servers. Servers 4 and 5 are spares with empty logs.'),
      cmd({ t: 'add', id: 4 }), until((s) => s.nodes[4].raft.config.length === 4, 4000), until(settled, 2000),
      say('Server 4 caught up as a learner, then joined the configuration. Now server 5.'),
      until(ready, 3000), cmd({ t: 'add', id: 5 }), until((s) => s.nodes[5].raft.config.length === 5, 4000), until(settled, 2000),
      put('c1', 'y', '2'), until(quiet, 2000),
      say('Five voting members. Now the leader removes itself.'),
      until(ready, 3000), cmd((s) => { old = s.leader(); return { t: 'remove', id: old }; }),
      until((s) => s.leader() !== null && s.leader() !== old, 4000),
      say('The old leader committed the new configuration, stepped down, and another server took over. Four members remain.'),
      put('c2', 'z', '3'), until(quiet, 3000), wait(300),
    ]); },
  });

  add({
    id: 'torn-write', group: 'Walkthrough', title: 'Torn write',
    cfg: { seed: 13, n: 3, pool: 3, disk: { fsyncMin: 4, fsyncMax: 8 } },
    blurb: 'A server\'s acknowledgement is a promise: it only replies after the entries are durable (fsync). Here a lagging follower receives a batch of five entries and the machine crashes mid-write: only some of the records reach the disk. Because the follower had not yet replied, the leader never counted it and nothing promised is lost. After restart the follower reads back its shorter log, rejects the leader\'s next AppendEntries with a hint, and the missing entries are sent again.',
    script: (o) => { let F = null; const keep = o && o.keep !== undefined ? o.keep : 2; return new Script([
      until(hasLeader, 3000), put('c1', 'x', '0'), until(quiet, 2000),
      cmd((s) => { F = s.ids.filter((i) => i !== s.leader())[0]; return { t: 'isolate', id: F }; }),
      say('A follower is isolated while a client writes five more entries.'),
      put('c1', 'a', '1'), put('c1', 'b', '2'), put('c1', 'c', '3'), put('c1', 'd', '4'), put('c1', 'e', '5'),
      until((s) => s.history.filter((h) => h.ret !== null).length >= 6, 4000),
      say('The network heals and the leader sends the follower all five entries at once...'),
      cmd({ t: 'heal' }),
      until((s) => s.nodes[F].disk.pending.reduce((n, w) => n + w.ops.length, 0) >= 3, 2000),
      cmd(() => ({ t: 'kill', id: F, disk: { keep } })),
      say('...and the follower loses power while writing: only ' + keep + ' of the records made it to disk, the rest are gone, and no reply was sent.'),
      wait(400), cmd(() => ({ t: 'start', id: F })),
      say('Restart: the follower recovers its shorter log from disk and the leader repairs it.'),
      until(settled, 4000), wait(250),
      say('All logs match again. The torn write cost a retransmission, not data.'),
    ]); },
  });

  // ---------------------------------------------------------------------------------------------------------------- "break it" recipes
  const mutantRecipe = (id, mut, title, base, extra) => {
    const b = LIB.find((x) => x.id === base);
    add(Object.assign({ id, group: 'Break it', title, mutation: mut, cfg: Object.assign({}, b ? b.cfg : {}, { mutations: { [mut]: true } }) }, extra));
  };
  {
    const mc = LIB.find((x) => x.id === 'minority-leader');
    mutantRecipe('break-commit', 'commitNoMajority', 'Break it: commit without a majority', 'minority-leader', {
      blurb: 'The same partition as the minority-leader walkthrough, but every server counts one acknowledgement too few: the isolated leader and a single follower "commit" x=2 with two of five. The healthy side then elects a leader that never saw the entry, and leader completeness fails the moment that election finishes.',
      script: () => { const s = mc.script(); s.steps.push(until(violated, 100)); return s; },
    });
  }
  add({
    id: 'break-vote', group: 'Break it', title: 'Break it: forget votedFor on restart', mutation: 'noPersistVote',
    cfg: { seed: 3, n: 3, pool: 3, raft: { noop: false }, mutations: { noPersistVote: true } },
    blurb: 'A server may vote once per term, and must remember it across a crash: the vote has to be on disk before the reply leaves. Here the vote is not written. Server 2 votes for server 1, crashes and restarts with no memory of it, and then votes again for server 3 in the same term. Two servers each hold a majority of two for term 1: election safety is broken, and with it every other guarantee.',
    script: () => new Script([
      say('Server 1 and server 3 cannot talk to each other. Server 2 can reach both.'),
      cmd({ t: 'cut', from: 1, to: 3, both: true }), wait(5),
      cmd({ t: 'timeout', id: 1 }), until((s) => s.leader() === 1, 2000),
      say('Server 2 voted for server 1 in term 1, so server 1 leads term 1. Now server 1 can no longer reach server 2 (a one-way cut).'),
      cmd({ t: 'cut', from: 1, to: 2, both: false }),
      cmd({ t: 'bounce', id: 2, after: 6, disk: 'keep' }), until((s) => s.nodes[2].alive, 500),
      say('Server 2 crashes and restarts. Server 3, hearing nothing from a leader, runs for term 1 as well.'),
      cmd({ t: 'timeout', id: 3 }), until(violated, 1500), wait(100),
    ]),
  });
  mutantRecipe('break-log', 'skipLogCheck', 'Break it: skip the log-matching check', 'free', {
    blurb: 'AppendEntries normally carries the index and term of the entry just before the new ones, and the follower refuses unless it has exactly that entry. That check is what makes logs identical. With it removed, any lost, duplicated or reordered message lets entries land at the wrong place, and followers silently diverge. The chaos monkey hunts for it; the log-matching or state-machine monitor lights up within a second or two.',
    script: () => new Script([
      say('The chaos monkey kills, partitions and delays while a workload writes. With the consistency check gone, divergence is only a matter of time.'),
      cmd({ t: 'workload', on: true, opts: { every: 30, nClients: 3 } }), cmd({ t: 'monkey', on: true, opts: { every: 150, profile: 'hunt' } }),
      until(violated, 20000),
    ]),
  });
  {
    const f8 = LIB.find((x) => x.id === 'figure-8');
    mutantRecipe('break-old', 'countOldTerm', 'Break it: commit old-term entries by counting', 'figure-8', {
      blurb: 'The paper\'s figure 8 with the safeguard removed: server 1 counts replicas of an entry from an earlier term and declares it committed at three of five. Server 5 then wins an election it should not have been able to win without that entry, overwrites it, and a "committed" write has vanished. Leader completeness fires at that election.',
      script: () => { const s = f8.script(); return s; },
    });
  }
  add({
    id: 'break-stale', group: 'Break it', title: 'Break it: serve reads without ReadIndex', mutation: 'staleRead',
    cfg: { seed: 19, n: 3, pool: 3, raft: { checkQuorum: false }, mutations: { staleRead: true } },
    blurb: 'A leader that answers reads from its own state machine is only right if it is still the leader, and a partitioned leader cannot know that it is not. ReadIndex makes the leader confirm with a majority before it answers. Here that step is skipped: the isolated old leader returns the old value after a new leader has committed a newer one, and the linearizability checker finds the history impossible. (CheckQuorum is off so the stale leader stays confident.)',
    script: () => { let L = null; return new Script([
      until(hasLeader, 3000), put('c1', 'x', 'old'), until(quiet, 2000),
      cmd((s) => { L = s.leader(); return { t: 'isolate', id: L }; }),
      until((s) => s.ids.some((i) => i !== L && s.nodes[i].raft.role === 'leader'), 3000),
      say('The old leader is cut off; a new leader is elected and a client writes x=new through it.'),
      cmd((s) => put('c2', 'x', 'new', s.leader())), until((s) => s.history.filter((h) => h.ret !== null).length >= 2, 3000), wait(30),
      say('A client now reads x from the old leader.'),
      cmd(() => get('c3', 'x', L)), wait(600), until((s) => s.history.filter((h) => h.kind === 'get' && h.ret !== null).length >= 1, 1500),
      say('Reading x from the deposed leader returned "old" after "new" was committed: no single-copy order explains that. The linearizability checker flags the history (see Checks).'),
    ]); },
  });
  add({
    id: 'break-dedup', group: 'Break it', title: 'Break it: no duplicate suppression', mutation: 'noDedup',
    cfg: { seed: 29, n: 3, pool: 3, net: { dup: 0.5 }, mutations: { noDedup: true } },
    blurb: 'Clients retry, and networks duplicate packets, so the same request can reach the leader twice. Exactly-once execution needs a session table in the replicated state machine: (client, sequence number) is applied once and later copies get the remembered answer. Without it a retried put or compare-and-swap runs twice. The monitor notices a command executed at two log indexes.',
    script: () => new Script([
      say('The network duplicates half of all packets, including client requests.'),
      until(hasLeader, 3000), cmd({ t: 'workload', on: true, opts: { every: 40, nClients: 3 } }), until(violated, 6000),
    ]),
  });

  const byId = (id) => LIB.find((x) => x.id === id) || null;

  /** Run a script against a simulator until it finishes, the sim halts on a violation, or maxMs of virtual time pass. Used by tests. */
  function runScript(sim, script, maxMs, onCmd) {
    const t0 = sim.now;
    for (;;) {
      for (const c of script.poll(sim)) { sim.apply(c); if (onCmd) onCmd(c); }
      if (script.done || sim.halted || sim.now - t0 > maxMs) break;
      if (!sim.step()) break;
    }
    return script;
  }

  return { Script, LIB, byId, runScript, helpers: { hasLeader, settled, quiet, ready, violated } };
});
