# Quorum

### A complete Raft cluster you can watch and break: a deterministic simulator, chaos controls, time travel, a live safety monitor and a linearizability checker.

![Quorum in free play with the chaos monkey running: a partition, a crashed server, two spares, differently coloured log terms, the term timeline and the linearizability view](screenshots/hero.png)

## Purpose

Quorum is a distributed-consensus laboratory. It runs a real implementation of Raft (the extended paper plus the usual production
hardening) inside a simulator in which every source of nondeterminism is a seeded draw or a scheduled event, so a run is a pure function
of its seed and the commands applied to it. On top of that sit the tools you need to *understand* a consensus protocol rather than just
read about it: you can see every message in flight, damage the network and the machines in the middle of a run, switch on a known bug and
watch an invariant fail, and scrub the whole run backwards and forwards.

It is for anyone who has read the Raft paper and wants to see why each rule is there. Everything is plain JavaScript with **zero
dependencies, no build step and no network**. There is no data at all other than the keys and values the simulated clients invent.

## Feature tour

**The cluster.** Servers sit on a ring. Messages travel along the chords as dots coloured by type (vote requests amber, append and heartbeat
cyan, snapshots violet, client traffic green; replies are hollow). The arc around a follower is its election timer running down, leaders pulse
with each heartbeat, the small square on a server is an fsync in progress, and a red cross is a dropped message. Underneath, a strip per
server shows its log: entries coloured by term, the commit line, the applied marker, and the compacted snapshot prefix. The term timeline
shows each server's role over time with the leader's term printed on its segment.

**Chaos.** Click a server (crash with a random disk fate, crash and lose unsynced writes, force an election timeout, snapshot, isolate, run its
clock at half or double speed, add or remove it). Click a link (cut it both ways or one way, slow it down, make it lossy). **Drag a line across the
ring** and everything on either side is partitioned from the other. Sliders set the drop, duplicate and reorder rates and the latency. The
chaos monkey applies a random schedule of all of it, and the client workload keeps a few operations per second flowing.

![Break it: serving reads without ReadIndex. The isolated old leader returns a stale value, and the linearizability checker shows the minimal failing window](screenshots/linearizability.png)

**Break it.** Six one-line bugs can be switched on at any moment: commit without a majority, forget `votedFor` across a restart, skip the
log-matching check, count old-term entries (the figure-8 bug), serve reads without ReadIndex, and drop duplicate suppression. Each has a scripted
"Show me" recipe that triggers it deterministically. The invariant monitor goes red, the run halts at the offending event, and you can scrub back to
the events that caused it.

![A violation caught: commit without a majority. The banner and the red invariant name the broken property and the servers involved](screenshots/violation.png)

**Time travel.** The slider under the toolbar (or the term timeline, or any row in the event log) moves to any event by replaying deterministically from
the seed. Going back and forward is exact: the state at event *k* is bit-for-bit what the live run had. Playing forward from the past replays the recorded
future; issuing a command while looking at the past *branches* the timeline and discards the old future, so you can rewind to before a violation, switch
the bug off, and watch the same run survive.

![Time travel: the PAST chip, the playhead on the timeline, and the event log with the future dimmed](screenshots/timetravel.png)

**Scenario library.** Eight walkthroughs, each with a one-paragraph explanation and live captions: leader failure, split vote, a partition with a minority
leader, the figure-8 schedule from the Raft paper, a lagging follower catching up by InstallSnapshot, membership change (3 to 5 servers, then removing the
leader), a torn write, and free play. Six "Break it" recipes complete the set.

**Client panel.** Send `put`, `get` (a linearizable ReadIndex read), `cas` and `delete` as any of three clients, or a burst. Each client has one request in
flight and retries with the same sequence number; the history shows every operation, its latency, and, if the checker finds a problem, which ones are in the
failing window.

**Checks.** The monitor shows five properties after every event: election safety, leader append-only, log matching, leader completeness, and state
machine safety (including exactly-once execution). Next to them is the linearizability verdict, with every key drawn as a Gantt chart on a compressed time
axis: bars are invoke-to-return, diamonds are the linearization points the search found, and for a failure the **minimal failing window** is drawn and listed.

**Phone layout.** Under 900 px the page becomes one column: ring, monitor, logs, timeline, then the panels. Partitioning by drag needs a mouse; on touch use the
"Cut leader off" and "Split in two" buttons or the link menu.

![Phone layout at 375 px](screenshots/mobile.png)

![Light theme, a partition under way with two leaders in different terms](screenshots/light.png)

## Run it

Double-click `index.html`, or serve the repo root (`npm run serve`) and open `/quorum/`. `?s=figure-8&seed=8` opens a scenario directly. Tests:
`node quorum/tests/invariants.test.mjs` (and the other `*.test.mjs`), or `npm test -- quorum` from the repo root.

## Controls

| Action | Keys |
|---|---|
| Play / pause, one event forward, one event back | `Space`, `.`, `,` |
| Slower / faster, skip one virtual second | `[` and `]`, `S` |
| Back to the live edge | `L` |
| Kill leader, restart dead servers, heal network, cut leader off | `K`, `R`, `H`, `P` |
| Chaos monkey, client workload | `C`, `W` |
| Panels: Story, Chaos, Client, Checks, Events | `1` to `5` |
| Theme, help, close | `D`, `?`, `Esc` |
| Server actions, link actions, partition | click a server, click a link, drag across the ring |

## How it works

| File | Role |
|---|---|
| `js/util.js` | mulberry32 PRNG, 64-bit trace hasher, canonical JSON, event-queue heap |
| `js/raft.js` | One Raft server: PreVote, CheckQuorum, stickiness, replication with fast backtracking, commit rules, snapshots, ReadIndex, sessions, membership change; the key-value state machine; the disk ops model |
| `js/invariants.js` | The five-property monitor (incremental, plus a from-scratch "deep" mode used to cross-validate it) |
| `js/lin.js` | Linearizability checker (Wing & Gong search, Lowe-style memoisation), minimal failing window, brute-force reference |
| `js/sim.js` | The world: virtual clock, event queue, network, disks, crashes, clock skew, clients, workload, chaos monkey, commands, full-state digest |
| `js/timeline.js` | Time travel: replay from `(config, commands)`, branching |
| `js/scenarios.js` | Scenario library and the script runner |
| `js/render.js`, `js/panels.js`, `js/app.js`, `css/` | Canvas drawing, side panels, wiring, input, themes |

Every core module is UMD (`window.Qm.*` in the browser, `require` in node), so the tests run exactly the code the page runs.

**The node.** A `RaftNode` never touches time, the network or a disk: the host passes in a clock, a PRNG, `send` and `diskWrite`. All its persistence goes
through an explicit write-ahead op list (`hs` for term and vote, `ent`, `trunc`, `snap`). A message that depends on a write is tagged with the write's sequence
number and is held until the simulated fsync for it completes, and a leader counts its own entries toward commit only once they are durable. That is what makes
lost and torn writes meaningful: a crash applies a random prefix of the unsynced ops (none, some, or all), and the correct implementation is safe regardless
because nothing it promised depended on them.

**Elections.** Randomised timeouts in `[150, 300]` virtual ms; a timeout first runs a PreVote round (no term change, no vote recorded), and servers that heard from a leader
within the minimum timeout ignore vote requests (leader stickiness), so a returning isolated server cannot depose a healthy leader. A leader that has not heard from a majority
for a timeout steps down (CheckQuorum). Votes need an at-least-as-up-to-date log.

**Replication and commit.** `AppendEntries` carries `prev` index and term; followers truncate only on a real conflict (so duplicates and reordering are harmless), and
reject with the conflicting term and its first index, which lets the leader skip back a whole term at once. The leader pipelines optimistically and falls back to probing on a
rejection. An entry commits when a majority holds it **and** it is from the leader's current term. A server whose next index falls inside the compacted prefix is sent
`InstallSnapshot` (the whole state machine, including the client session table).

**Reads and clients.** A read waits until the leader has committed an entry of its term, records the commit index, confirms leadership with a heartbeat round that
started after the read arrived (ReadIndex), then answers once that index is applied. Writes carry `(client, seq)`; the state machine keeps the last sequence number and
result per client, so a retried or duplicated request is answered from the table and executed once, even if the duplicate was appended to the log twice.

**Membership.** One server at a time. A new server joins as a non-voting learner and is caught up from the leader's log; only when current does the leader append the
configuration entry. A server uses the latest configuration in its log as soon as it is appended. A new leader must commit an entry of its own term before it accepts a
change, and only one change may be uncommitted. A leader that removes itself keeps leading until the entry commits, then steps down.

**The simulator.** Events are kept in a heap ordered by `(time, sequence)`. Messages get a seeded delay in `[dmin, dmax]` (with an extra long tail under the reorder knob),
can be dropped (globally or per link), duplicated, blocked by a symmetric or one-way cut, or slowed by a factor per link; a message arriving at a crashed server is lost.
Each server has a clock rate and offset (skew), and its timers run on local time. `sim.traceHash` mixes in every event and the touched server's state; `sim.digest()` hashes the
entire world and is what the time-travel test compares.

**The monitor.** Hooks into the nodes (leader elected, commit advanced, entry applied, snapshot taken) plus an incremental check of the changed log suffix after each event. Log matching
uses the chain form of the property: every entry stores the term of its predecessor, so agreeing on `(index, term)` and on the predecessor's term at every index implies identical prefixes.
Leader completeness is checked both when a leader is elected and when an earlier term commits while a later-term leader exists.

**The linearizability checker.** Keys are independent registers. The search repeatedly picks a minimal (not yet preceded in real time) operation, applies it to the register model, and recurses;
a set of (operations linearized, register value) states already explored is remembered. An unanswered operation may take effect at any point after its invocation or never. On failure, the history is
truncated to the shortest prefix in time that already fails and then greedily reduced to a 1-minimal set.

## Mock data

There is no external data. The servers, their logs and the keys `x`, `y`, `z` are generated; scenarios use fixed seeds (shown in the header, editable, and the dice button picks a new one).

## Verification

All of it was actually run (`node quorum/tests/*.test.mjs`: 179 checks in 7 files; the whole directory takes about 35 s on a 32-core machine, the heavy ones use worker threads):

| Check | Result |
|---|---|
| Safety under chaos | **5,000 seeded runs**, 3 to 7 servers (973 / 975 / 1,025 / 1,016 / 1,011 of each size), **16.0 million events**, all five invariants checked after every event: **0 violations**. 46,401 elections, 367,040 leader append-only checks, 5.04 million log-matching entries, 3.86 million state-machine checks, 20,014 leader-completeness checks. 23,385 crashes (5,899 lost unsynced writes, 125 torn multi-record writes, 441 fully written), 25,938 partitions, 5,580 one-way cuts, 5,227 duplication changes, 4,045 clock skews, 82,733 snapshots (InstallSnapshot in 2,846 runs), 1,215 committed membership entries in 854 runs, 742 runs with the no-op off. 11.9 million messages (1.57 million dropped, 282 thousand duplicated). 250 of the runs also ran the from-scratch deep check (full pairwise log comparison) every 25 events. All 5,000 client histories (485,709 operations) are linearizable |
| Liveness | After the chaos and a heal, with a majority of the final configuration up, **4,000 of 4,000 runs** (2,000 with every server restarted, 2,000 with a minority left down) elected a leader, committed a fresh write and converged (equal commit index, applied everywhere, identical state machine digests) within the 10 s bound. Virtual time to a leader: p50 12 ms, p99 484 ms, max 1.2 s (all restarted) and p50 184 ms, p99 1.1 s, max 4.0 s (minority down). To full convergence: p99 811 ms, max 1.7 s and p99 1.7 s, max 4.3 s |
| Linearizability checker | 35 hand-written histories classified correctly (stale reads, flip-flops, concurrent writers read in opposite orders, sequentially consistent but not linearizable, cas duplicated, unanswered puts and cas, touching intervals, keys as independent registers); **2,000 random small histories agree with an independent brute-force permutation checker** (1,580 linearizable, 420 not, 813 with unanswered operations); every accepted history's linearization points replay to the observed results inside each interval; the minimal failing window is non-linearizable and 1-minimal (a read may not lose the write that explains it) on 129 random failures, and on a 43-operation history with a hidden stale read it is exactly the three operations that matter (put old, put new, get old); 400 chained operations check in 1 ms; 14 fully concurrent writes take 0.86 million search steps |
| Mutation testing | Each injected bug is caught by the monitor or the checker. 3,000 seeds per mutant: commit without a majority **455 (15.2 %)**, first seed 4, caught as leader completeness; forget `votedFor` **29 (1.0 %)**, first seed 146, election safety; skip log-matching **2,829 (94.3 %)**; count old-term entries **12 (0.4 %)**, first seed 78 (the no-op, PreVote and stickiness all defend this one; the profile removes them, as in the paper); serve reads without ReadIndex **152 (5.1 %)**, linearizability; no duplicate suppression **1,919 (64.0 %)**. The same 1,500 schedules for each without the bug: **0 violations**. Every bug also has a deterministic scripted recipe that triggers it |
| Determinism | 300 chaos runs repeat with identical trace hash, state digest and event count; 300 different seeds give 300 different hashes; a fresh node process reproduces the hash and digest of 6 runs; changing one command changes the hash. **Time travel**: 40 chaos runs with user commands in the middle, 4,000 events each, 1,600 seeks forwards and backwards (rebuilding from the seed) all reproduce the live full-state digest; the figure-8 scenario scrubbed one event at a time (all 315 positions) matches; a branched timeline equals a fresh replay of its commands |
| Snapshots and disk | Disk model unit tests (hard state, append, truncate, snapshot with and without a retained suffix); write-ahead ordering (a vote reply is gated on the write of term and vote, an ack on the entries, a leader's own entries do not count until synced); 60 crash-and-restart cases, all from a real snapshot (restored state, index and digest exact, then catch-up); InstallSnapshot with a matching entry keeps the newer suffix, with a conflicting one discards the log, and an old snapshot is ignored; the lagging-follower scenario ends with five identical state machines. **Torn writes**: the scenario with 0 to 6 of 5 records surviving (7 of 7 repaired), 400 runs of repeated crash-during-write (68 genuinely torn multi-record writes) with no violation, and 200 cases of a leader crashing with an unsynced entry (never committed, absent from disk, cluster carries on) |
| Exactly-once | 150 runs with 40 % duplication, 20 % loss, reordering and eight leader crashes each: the state machine equals an independent oracle replay of the committed log, every `(client, seq)` executed once, every observed `cas` result equals the first execution's, and the logs really did hold duplicate proposals (22,256 results compared); the same workload with the session table removed is caught in 40 of 40 runs |
| Protocol behaviour | Every scenario runs to its end with no violation; split vote leaves three candidates and no leader after round one; PreVote plus stickiness keeps an isolated server's term fixed and its return harmless (without them the term inflates and the leader is deposed); CheckQuorum steps a cut-off leader down in under two timeouts; a deposed leader cannot answer a ReadIndex read and the stale-read mutant does; 12,795 reads over 200 runs with leader crashes are linearizable; one configuration entry in flight at a time; a server with a 4x fast clock wins the first election in 30 of 30 runs; CheckQuorum stepped a cut-off leader down after 532 ms; the network model's delay bounds, ordering, loss rate, duplication, one-way cut and slow link measured on 100 to 2,000 messages each |
| Browser (headless Edge, real mouse and key events) | 0 console errors; all 14 scenarios load and run to their end through the UI; clicking a server opens its menu and crashing it takes effect; dragging a line across the ring partitions the network; clicking a link and cutting one way; the mutation switch, monkey and violation banner; "Jump to it", the scrubber, an event-log click and a timeline click all travel in time; branching from the past resumes cleanly; light and dark; no horizontal scroll at 375 px and 320 px on any panel |

Replay cost (node, 100,000 events of a chaos run): about 0.2 s to run live, 64 ms to seek back to event 50,000 by rebuilding from the seed, 72 ms to step back one event at event 100,000.

## Design notes

Dark theme: deep violet ink (`#0d0a16`), magenta accent `#e47bff`, amber for votes, cyan for appends, lilac for snapshots, green for clients and commit, rose for violations.
Light theme: lavender paper with deeper accents and the same hues; the canvases read their colours from CSS custom properties, so both themes share the drawing code.
Terms are drawn as `hsl(57*term + 190)` so consecutive terms are always clearly different. System font stacks only. Motion carries meaning (messages travel in virtual time, timers drain,
leaders pulse with the heartbeat) and `prefers-reduced-motion` removes the pulses and the CSS animation. The default speed is 0.15 virtual time: 25 ms of network latency takes
about 170 ms of screen time.

## What was NOT verified

- **A proof.** Five thousand random schedules plus a mutation suite is strong evidence, not a proof; there is no TLA+ model or exhaustive state exploration. Rare interleavings the monkey does not produce are not covered
  (the figure-8 bug, for instance, shows up in only 0.4 % of random schedules, which is a measure of how hard such schedules are to find by chance).
- **Real disks and real networks.** The disk model loses or tears unsynced records at record granularity and applies writes in order. It does not model bit rot, fsync failure, writes reordered between fsyncs, a torn *snapshot* file
  (a snapshot is one atomic record here), or latency spikes beyond the configured range. The network never corrupts a message. Clock skew is a constant rate and offset, with no jumps.
- **Protocol scope.** Snapshots travel in one message, not chunks. Client sessions never expire, so the session table only grows. Membership change is one server at a time (no joint consensus), and the learner catch-up
  is held by the leader only, so a leader change during it means retrying. No leadership transfer, no lease reads, no batching or flow control beyond a fixed batch size.
- **The checker's limits.** The search is exponential in the number of concurrent operations on one key; it has a step budget and answers "undecided" rather than guessing (verified: 40 concurrent writes exhaust it). Only the
  register operations `put`, `get`, `cas` and `delete` are modelled, each key independently; there are no multi-key transactions.
- **Real browsers and devices.** Only headless Edge with software rendering was used. Frame rates on real hardware were not measured (the JavaScript cost per frame was about 4 ms, but the headless compositor ran at 5 to 7 fps).
  Phone layouts were checked with device emulation at 375 and 320 px, not on a phone, and touch gestures were never exercised: dragging a partition line is mouse-only (the buttons and the link menu do the same on touch).
  Chrome, Firefox and Safari, screen readers and forced-colours mode were not tried; the canvas has a text alternative only through the leader chip, the monitor and the panels, and a node menu cannot be opened from the keyboard
  (the Chaos panel and the shortcuts offer the same actions).
- **Long runs.** The timeline keeps every event record in memory and stops at 250,000 events; replay cost grows linearly with the history. Heap use at 100,000 events was about 70 MB in node.
- **Wall-clock claims.** The speed, replay and frame numbers above are from one machine and one run.

## Post-Creation Summary

**Plan.** Core first as pure modules that run under node (Raft node, simulator, monitor, checker), prove them with tests until the monitor demonstrably has teeth, then build the canvas, panels and time travel on top, using the same modules the tests ran.
**Decisions.** The node owns no time, network or disk, so the simulator can make everything deterministic and a run is just `(config, commands)`; that one choice gives replay, branching and the trace hash for free. Persistence is an explicit write-ahead op list with
fsync-gated sends, which is what makes torn and lost writes a real test and not a decoration. The monitor checks log matching in chain form so it can be incremental. Time travel replays from the seed rather than storing snapshots because replay measured fast enough (tens of milliseconds at 100,000 events).
**Problems and fixes.** A leader with CheckQuorum off kept a stale timer deadline and woke every microsecond (found by an event count of 5 million in one run, fixed by not arming the timer); a pre-vote reply carried the responder's term and made a candidate step down (it now carries the requested term when granted);
the membership change index was lost on compaction, so a helper picked a stale configuration (the snapshot now remembers it); the first figure-8 script let a retrying client commit the entry the scenario relies on never being committed (those clients now try once); `Math.floor`-correlated node seeds made every server time out within 3 ms (seeds are now hashed).
**Size.** About 3,600 lines excluding this file: 1,800 JavaScript for the core and UI (raft 470, sim 410, scenarios 290, app 400, render 250, panels 190, monitor 150, checker 150), 330 for CSS and HTML, and 1,350 for the tests.
