/* QUORUM - raft.js : one Raft server, per the extended paper plus the usual production hardening.
 *
 *   leader election with randomised timeouts, PreVote, leader stickiness and CheckQuorum
 *   log replication with the consistency check, fast conflict backtracking, optimistic pipelining
 *   commit rule: majority AND current term only (a mutation switch turns each safeguard off)
 *   persistence of term / votedFor / log through an explicit write-ahead ops list; no message that depends on a write leaves before it is durable
 *   snapshots, log compaction and InstallSnapshot
 *   single-server membership change with a learner catch-up phase
 *   linearizable reads by ReadIndex, client sessions with exactly-once semantics, a replicated key-value state machine
 *
 * The node is a pure state machine. It never touches time, the network or a disk directly: the host (sim.js) supplies
 *   env.now()            local clock (ms)               env.rng()          deterministic [0,1)
 *   env.send(to,msg,dep) transmit msg once write #dep is durable
 *   env.diskWrite(ops)   queue write-ahead ops, returns a sequence number
 *   env.onLeader / onCommit / onApply / onSnapshot / note    observation hooks for the invariant monitor and the UI
 * Entries are immutable once created; nodes share them by reference and copy on receipt.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.Qm = root.Qm || {}; root.Qm.Raft = factory(root.Qm.Util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';

  const DEFAULTS = {
    electionMin: 150, electionMax: 300, heartbeat: 50,
    snapshotThreshold: 0,      // compact once this many applied entries sit above the last snapshot (0 = never)
    maxBatch: 16,              // entries per AppendEntries
    preVote: true, checkQuorum: true, stickiness: true,
    noop: true,                // leader appends a no-op on election (the paper's scenario 8 is reproduced with this off)
    mutations: {},             // commitNoMajority, noPersistVote, skipLogCheck, countOldTerm, staleRead, noDedup
  };

  // ------------------------------------------------------------------ key-value state machine with client sessions
  const newSM = () => ({ kv: {}, sessions: {} });
  function cloneSM(sm) {
    const kv = {}, sessions = {};
    for (const k in sm.kv) kv[k] = sm.kv[k];
    for (const c in sm.sessions) { const s = sm.sessions[c]; sessions[c] = { seq: s.seq, res: s.res }; }
    return { kv, sessions };
  }
  const smDigest = (sm) => U.strHash(U.canon(sm)).toString(16);
  /** Applies one client command. Returns { executed, res }. A repeated (client, seq) is answered from the session table and not executed again. */
  function smApply(sm, d, noDedup) {
    const s = sm.sessions[d.client];
    if (!noDedup && s && d.seq <= s.seq) return { executed: false, res: d.seq === s.seq ? s.res : { ok: true, stale: true } };
    const op = d.op; let res;
    switch (op.t) {
      case 'put': sm.kv[op.k] = op.v; res = { ok: true }; break;
      case 'del': delete sm.kv[op.k]; res = { ok: true }; break;
      case 'cas': { const cur = op.k in sm.kv ? sm.kv[op.k] : null; const hit = cur === op.e; if (hit) { if (op.v === null) delete sm.kv[op.k]; else sm.kv[op.k] = op.v; } res = { ok: hit, prev: cur }; break; }
      default: res = { ok: false, err: 'unknown op' };
    }
    sm.sessions[d.client] = { seq: d.seq, res };
    return { executed: true, res };
  }

  const sortIds = (a) => a.slice().sort((x, y) => x - y);

  class RaftNode {
    /** restore = { term, votedFor, snap, log } as read back from the (simulated) disk, or null for a pristine server. */
    constructor(id, opts, env, restore, initialMembers) {
      this.id = id; this.o = Object.assign({}, DEFAULTS, opts || {}); this.mut = this.o.mutations || {}; this.env = env; this.rng = env.rng;
      const r = restore || {};
      this.term = r.term || 0; this.votedFor = r.votedFor == null ? null : r.votedFor;
      this.snap = r.snap || { index: 0, term: 0, config: sortIds(initialMembers || []), state: newSM() };
      this.log = (r.log || []).slice();                     // entries snap.index+1 ... ; entry i lives at log[i - snap.index - 1]
      this.sm = cloneSM(this.snap.state);
      this.logVer = 0; this.dirtyFrom = Infinity;           // monitor hints: bumped on every log change, lowest index touched
      this.role = 'follower'; this.leaderId = null;
      this.commitIndex = this.snap.index; this.lastApplied = this.snap.index;
      this.pendingOps = []; this.outbox = []; this.hsDirty = false; this.lastWriteSeq = 0; this.writeIdx = []; this.durableLast = this.lastIndex();
      this.lastLeaderContact = -Infinity;
      this.votes = null; this.prevotes = null;
      this.prog = null; this.hbSeq = 0; this.reads = []; this.readWait = []; this.pending = null; this.hbDeadline = Infinity; this.cqDeadline = Infinity;
      this.config = []; this.cfgIndex = 0; this._recomputeConfig();
      this.electionDeadline = Infinity; this._resetElection();
    }

    // ---------------------------------------------------------------- log helpers
    lastIndex() { return this.snap.index + this.log.length; }
    lastTerm() { return this.log.length ? this.log[this.log.length - 1].term : this.snap.term; }
    entry(i) { return i > this.snap.index ? this.log[i - this.snap.index - 1] : undefined; }
    termOf(i) { if (i === this.snap.index) return this.snap.term; const e = this.entry(i); return e ? e.term : -1; }
    isMember() { return this.config.indexOf(this.id) >= 0; }
    quorum() { return (this.config.length >> 1) + 1; }
    _recomputeConfig() {
      let cfg = null, idx = 0;
      for (let k = this.log.length - 1; k >= 0; k--) { const e = this.log[k]; if (e.type === 'config') { cfg = e.data.members; idx = this.snap.index + 1 + k; break; } }
      const was = this.config.indexOf(this.id) >= 0;
      this.config = cfg ? sortIds(cfg) : this.snap.config.slice(); this.cfgIndex = cfg ? idx : (this.snap.cfgIndex || 0);
      const now = this.config.indexOf(this.id) >= 0;
      if (was !== now && this.role !== 'leader') this._resetElection();
      if (this.role === 'leader') this._syncProgress();
    }
    _configAt(idx) {
      for (let i = idx; i > this.snap.index; i--) { const e = this.entry(i); if (e && e.type === 'config') return { members: sortIds(e.data.members), index: i }; }
      return { members: this.snap.config.slice(), index: this.snap.cfgIndex || 0 };
    }
    _appendEntry(e) {
      this.log.push(e); this.pendingOps.push({ k: 'ent', e }); this.logVer++; const i = this.snap.index + this.log.length; if (i < this.dirtyFrom) this.dirtyFrom = i;
      if (e.type === 'config') this._recomputeConfig();
      return e;
    }
    _truncateFrom(i) {
      if (i > this.lastIndex()) return;
      this.log.length = Math.max(0, i - this.snap.index - 1);
      this.pendingOps.push({ k: 'trunc', from: i }); this.logVer++; if (i < this.dirtyFrom) this.dirtyFrom = i;
      if (this.commitIndex > this.lastIndex()) this.commitIndex = this.lastIndex();
      this._recomputeConfig();
    }
    _send(to, msg) { this.outbox.push({ to, msg }); }
    _hs() { this.hsDirty = true; }
    note(kind, text, extra) { if (this.env.note) this.env.note(this.id, kind, text, extra); }

    // ---------------------------------------------------------------- host interface
    /** Local time of the next thing this node wants to do (Infinity = nothing). */
    nextWake() { return this.role === 'leader' ? Math.min(this.hbDeadline, this.cqDeadline) : this.electionDeadline; }
    /** Called by the host when the wake-up time arrives. */
    tick() {
      const now = this.env.now();
      if (this.role === 'leader') {
        if (this.o.checkQuorum && now >= this.cqDeadline) this._checkQuorum(now);
        if (this.role === 'leader' && now >= this.hbDeadline) this._broadcast();
      } else if (now >= this.electionDeadline) this._electionTimeout();
      this._flush();
    }
    /** Make the election timer fire right now (used by scenarios and chaos). */
    forceTimeout() { if (this.role !== 'leader') { this.electionDeadline = this.env.now(); this.tick(); } }
    recv(from, m) {
      switch (m.type) {
        case 'AE': this._onAE(from, m); break;
        case 'AER': this._onAER(from, m); break;
        case 'RV': this._onRV(from, m, false); break;
        case 'PV': this._onRV(from, m, true); break;
        case 'RVR': this._onRVR(from, m); break;
        case 'PVR': this._onPVR(from, m); break;
        case 'IS': this._onIS(from, m); break;
        case 'CReq': this._onClient(from, m); break;
        default: break;
      }
      this._flush();
    }
    /** The write with sequence number seq reached stable storage. */
    onSynced(seq) {
      while (this.writeIdx.length && this.writeIdx[0].seq <= seq) this.durableLast = this.writeIdx.shift().last;
      if (this.role === 'leader') { this._maybeCommit(); this._flush(); }
    }
    _flush() {
      let ops = this.pendingOps;
      if (this.hsDirty) { ops = [{ k: 'hs', term: this.term, votedFor: this.mut.noPersistVote ? null : this.votedFor }].concat(ops); this.hsDirty = false; }
      if (ops.length) {
        this.pendingOps = [];
        this.lastWriteSeq = this.env.diskWrite(ops);
        this.writeIdx.push({ seq: this.lastWriteSeq, last: this.lastIndex() });
      }
      if (this.outbox.length) { const ob = this.outbox; this.outbox = []; for (let i = 0; i < ob.length; i++) this.env.send(ob[i].to, ob[i].msg, this.lastWriteSeq); }
    }

    // ---------------------------------------------------------------- timers and role changes
    _resetElection() {
      if (!this.isMember()) { this.electionDeadline = Infinity; return; }
      const span = this.o.electionMax - this.o.electionMin;
      this.electionDeadline = this.env.now() + this.o.electionMin + Math.floor(this.rng() * (span + 1));
    }
    _becomeFollower(term, leader) {
      if (term > this.term) { this.term = term; this.votedFor = null; this._hs(); }
      if (this.role === 'leader') this._leaderCleanup();
      if (this.role !== 'follower') this.note('role', 'steps down to follower in term ' + this.term);
      this.role = 'follower'; this.leaderId = leader || null; this.votes = null; this.prevotes = null;
      this._resetElection();
    }
    _inLease() {
      if (!this.o.stickiness) return false;
      if (this.role === 'leader') return this.o.checkQuorum;
      return this.leaderId != null && this.env.now() - this.lastLeaderContact < this.o.electionMin;
    }
    _electionTimeout() {
      if (!this.isMember()) { this.electionDeadline = Infinity; return; }
      this.leaderId = null;
      if (this.o.preVote) this._startPreVote(); else this._startElection();
    }
    _startPreVote() {
      this.role = 'precandidate'; this.prevotes = new Set([this.id]); this._resetElection();
      this.note('prevote', 'times out; asks for pre-votes for term ' + (this.term + 1));
      for (const p of this.config) if (p !== this.id) this._send(p, { type: 'PV', term: this.term + 1, cand: this.id, lastIdx: this.lastIndex(), lastTerm: this.lastTerm() });
      if (this.prevotes.size >= this.quorum()) this._startElection();
    }
    _startElection() {
      this.term++; this.votedFor = this.id; this.role = 'candidate'; this.votes = new Set([this.id]); this.prevotes = null; this._hs(); this._resetElection();
      this.note('election', 'starts an election for term ' + this.term);
      for (const p of this.config) if (p !== this.id) this._send(p, { type: 'RV', term: this.term, cand: this.id, lastIdx: this.lastIndex(), lastTerm: this.lastTerm() });
      if (this.votes.size >= this.quorum()) this._becomeLeader();
    }
    _upToDate(lastIdx, lastTerm) { const mt = this.lastTerm(); return lastTerm > mt || (lastTerm === mt && lastIdx >= this.lastIndex()); }

    _onRV(from, m, pre) {
      const rep = (granted) => this._send(from, pre ? { type: 'PVR', term: granted ? m.term : this.term, granted, reqTerm: m.term } : { type: 'RVR', term: this.term, granted });
      if (m.term > this.term && this._inLease()) return;                          // leader stickiness: ignore disruptive servers
      if (pre) {                                                                  // PreVote never changes this server's state
        if (m.term < this.term || (m.term === this.term && (this.role === 'leader' || (this.votedFor !== null && this.votedFor !== from)))) return rep(false);
        return rep(this._upToDate(m.lastIdx, m.lastTerm) && !this._inLease());
      }
      if (m.term < this.term) return rep(false);
      if (m.term > this.term) this._becomeFollower(m.term, null);
      const ok = (this.votedFor === null || this.votedFor === from) && this._upToDate(m.lastIdx, m.lastTerm);
      if (ok) { if (this.votedFor !== from) { this.votedFor = from; this._hs(); } this._resetElection(); this.note('vote', 'votes for ' + from + ' in term ' + this.term); }
      rep(ok);
    }
    _onPVR(from, m) {
      if (!m.granted) { if (m.term > this.term) this._becomeFollower(m.term, null); return; }
      if (this.role !== 'precandidate' || m.reqTerm !== this.term + 1) return;
      this.prevotes.add(from);
      if (this.prevotes.size >= this.quorum()) this._startElection();
    }
    _onRVR(from, m) {
      if (m.term > this.term) return this._becomeFollower(m.term, null);
      if (this.role !== 'candidate' || m.term !== this.term || !m.granted) return;
      this.votes.add(from);
      let n = 0; for (const p of this.config) if (this.votes.has(p)) n++;
      if (n >= this.quorum()) this._becomeLeader();
    }

    _becomeLeader() {
      const now = this.env.now();
      this.role = 'leader'; this.leaderId = this.id; this.votes = null; this.prevotes = null;
      this.prog = {}; this.reads = []; this.readWait = []; this.pending = new Map(); this.hbSeq = 0;
      this.cqDeadline = this.o.checkQuorum ? now + this.o.electionMax : Infinity; this.electionDeadline = Infinity;
      this.note('leader', 'wins the election and becomes leader of term ' + this.term);
      this._syncProgress(true);
      if (this.env.onLeader) this.env.onLeader(this.id, this.term);
      if (this.o.noop) this._appendEntry({ index: this.lastIndex() + 1, term: this.term, type: 'noop', data: null });
      this._broadcast();
      this._maybeCommit();
    }
    _leaderCleanup() {
      if (this.pending) for (const [c, p] of this.pending) this._send(p.from, { type: 'CRep', cid: c, seq: p.seq, ok: false, redirect: true, leader: null });
      for (const r of this.reads.concat(this.readWait)) this._send(r.from, { type: 'CRep', cid: r.cid, seq: r.seq, ok: false, redirect: true, leader: null });
      this.pending = null; this.reads = []; this.readWait = []; this.prog = null; this.hbDeadline = Infinity; this.cqDeadline = Infinity;
    }
    /** Keep per-peer replication progress in step with the configuration (and any learners being caught up). */
    _syncProgress(fresh) {
      if (!this.prog) return;
      const now = this.env.now(), last = this.lastIndex();
      for (const p of this.config) if (p !== this.id && !this.prog[p]) this.prog[p] = { next: last + 1, match: 0, mode: 'probe', probing: false, ackSeq: 0, lastAck: now, learner: false };
      for (const k in this.prog) { const p = this.prog[k]; if (this.config.indexOf(+k) >= 0) p.learner = false; else if (!p.learner) delete this.prog[k]; }
    }
    _checkQuorum(now) {
      const since = this.cqDeadline - this.o.electionMax; let n = this.isMember() ? 1 : 0;
      for (const p of this.config) if (p !== this.id && this.prog[p] && this.prog[p].lastAck >= since) n++;
      if (n < this.quorum()) { this.note('role', 'has not heard from a majority; steps down (CheckQuorum)'); this._becomeFollower(this.term, null); return; }
      this.cqDeadline = now + this.o.electionMax;
    }

    // ---------------------------------------------------------------- leader: replication
    _broadcast() {
      this.hbSeq++;
      for (const k in this.prog) this._sendAppend(+k);
      this.hbDeadline = this.env.now() + this.o.heartbeat;
    }
    _sendAppend(pid) {
      const pr = this.prog[pid]; if (!pr) return;
      const next = pr.next;
      if (next - 1 < this.snap.index) return this._sendSnapshot(pid);
      const prev = next - 1, last = this.lastIndex(), ents = [];
      for (let i = next; i <= last && ents.length < this.o.maxBatch; i++) ents.push(this.entry(i));
      this._send(pid, { type: 'AE', term: this.term, leader: this.id, prev, prevTerm: this.termOf(prev), entries: ents, commit: this.commitIndex, seq: this.hbSeq });
      if (pr.mode === 'replicate') pr.next = next + ents.length; else pr.probing = true;
    }
    _sendSnapshot(pid) {
      const pr = this.prog[pid];
      this._send(pid, { type: 'IS', term: this.term, leader: this.id, snap: this.snap });
      this.note('snapshot', 'sends snapshot @' + this.snap.index + ' to ' + pid);
      pr.next = this.snap.index + 1; pr.mode = 'probe'; pr.probing = true;
    }
    _replicate() { for (const k in this.prog) { const p = this.prog[k]; if (p.mode === 'replicate' || !p.probing) this._sendAppend(+k); } }

    _onAER(from, m) {
      if (m.term > this.term) return this._becomeFollower(m.term, null);
      if (this.role !== 'leader' || m.term < this.term) return;
      const pr = this.prog[from]; if (!pr) return;
      pr.lastAck = this.env.now(); pr.probing = false; if (m.seq > pr.ackSeq) pr.ackSeq = m.seq;
      if (m.success) {
        if (m.match > pr.match) pr.match = m.match;
        if (pr.next < pr.match + 1) pr.next = pr.match + 1;
        pr.mode = 'replicate';
        if (pr.next <= this.lastIndex()) this._sendAppend(from);
        this._maybeCommit(); this._learnerProgress();
      } else {
        let next = m.hintIdx;
        if (m.hintTerm > 0) for (let i = this.lastIndex(); i > this.snap.index; i--) if (this.termOf(i) === m.hintTerm) { next = i + 1; break; }
        next = Math.max(pr.match + 1, Math.min(next, this.lastIndex() + 1), 1);
        pr.next = next; pr.mode = 'probe'; this._sendAppend(from);
      }
      this._serviceReads();
    }
    _selfMatch() { return this.isMember() ? this.durableLast : 0; }
    _maybeCommit() {
      if (this.role !== 'leader' || !this.config.length) return;
      const ms = [];
      for (const p of this.config) ms.push(p === this.id ? this._selfMatch() : (this.prog[p] ? this.prog[p].match : 0));
      ms.sort((a, b) => b - a);
      let q = this.quorum(); if (this.mut.commitNoMajority) q = Math.max(1, q - 1);
      const n = ms[q - 1];
      if (n > this.commitIndex && n <= this.lastIndex() && (this.mut.countOldTerm || this.termOf(n) === this.term)) { this._setCommit(n); this._replicate(); }
    }
    _setCommit(n) {
      if (n <= this.commitIndex) return;
      const from = this.commitIndex + 1, ents = [];
      for (let i = from; i <= n; i++) { const e = this.entry(i); if (e) ents.push(e); }
      this.commitIndex = n;
      if (this.env.onCommit) this.env.onCommit(this.id, this.term, from, ents);
      this._apply();
      if (this.role === 'leader') this._flushReadWait();
    }

    // ---------------------------------------------------------------- follower: AppendEntries / InstallSnapshot
    _onAE(from, m) {
      const fail = (hi, ht) => this._send(from, { type: 'AER', term: this.term, success: false, match: 0, seq: m.seq, hintIdx: hi, hintTerm: ht });
      if (m.term < this.term) return fail(0, 0);
      if (m.term > this.term || this.role !== 'follower') this._becomeFollower(m.term, from);
      this.leaderId = from; this.lastLeaderContact = this.env.now(); this._resetElection();
      let prev = m.prev, prevTerm = m.prevTerm, ents = m.entries;
      const okMatch = prev + ents.length;
      if (prev < this.snap.index) {                                              // the head of this batch is already inside our snapshot
        const skip = this.snap.index - prev;
        if (skip >= ents.length) { this._send(from, { type: 'AER', term: this.term, success: true, match: okMatch, seq: m.seq }); return; }
        ents = ents.slice(skip); prev = this.snap.index; prevTerm = this.snap.term;
      }
      if (!this.mut.skipLogCheck) {
        if (prev > this.lastIndex()) return fail(this.lastIndex() + 1, 0);
        const t = this.termOf(prev);
        if (t !== prevTerm) { let ci = prev; while (ci - 1 > this.snap.index && this.termOf(ci - 1) === t) ci--; return fail(ci, t); }
      } else if (prev > this.lastIndex()) prev = this.lastIndex();             // MUTANT: no consistency check, append wherever it fits
      let idx = prev;
      for (let k = 0; k < ents.length; k++) {
        const e = ents[k]; idx++;
        if (idx <= this.lastIndex()) { if (this.termOf(idx) === e.term) continue; this._truncateFrom(idx); }
        this._appendEntry({ index: idx, term: e.term, type: e.type, data: e.data });
      }
      const lastNew = prev + ents.length;
      if (m.commit > this.commitIndex) { const n = Math.min(m.commit, lastNew); if (n > this.commitIndex) this._setCommit(n); }
      this._send(from, { type: 'AER', term: this.term, success: true, match: okMatch, seq: m.seq });
    }
    _onIS(from, m) {
      if (m.term < this.term) return this._send(from, { type: 'AER', term: this.term, success: false, match: 0, seq: 0, hintIdx: 0, hintTerm: 0 });
      if (m.term > this.term || this.role !== 'follower') this._becomeFollower(m.term, from);
      this.leaderId = from; this.lastLeaderContact = this.env.now(); this._resetElection();
      const s = m.snap;
      if (s.index <= this.commitIndex) { this._send(from, { type: 'AER', term: this.term, success: true, match: s.index, seq: 0, snap: true }); return; }
      const keep = s.index <= this.lastIndex() && this.termOf(s.index) === s.term;
      const tail = keep ? this.log.slice(s.index - this.snap.index) : [];
      this.snap = { index: s.index, term: s.term, config: s.config.slice(), cfgIndex: s.cfgIndex || 0, state: s.state };
      this.log = tail; this.sm = cloneSM(s.state);
      this.commitIndex = s.index; this.lastApplied = s.index;
      this.pendingOps.push({ k: 'snap', snap: this.snap, reset: !keep }); this.logVer++; this.dirtyFrom = Math.min(this.dirtyFrom, s.index + 1);
      this._recomputeConfig();
      this.note('snapshot', 'installs snapshot @' + s.index + (keep ? ' (kept ' + tail.length + ' newer entries)' : ''));
      if (this.env.onSnapshot) this.env.onSnapshot(this.id, this.snap);
      this._send(from, { type: 'AER', term: this.term, success: true, match: s.index, seq: 0, snap: true });
    }

    // ---------------------------------------------------------------- applying and snapshotting
    _apply() {
      while (this.lastApplied < this.commitIndex) {
        const i = ++this.lastApplied, e = this.entry(i); if (!e) continue;
        let executed = false, res = null;
        if (e.type === 'cmd') { const r = smApply(this.sm, e.data, !!this.mut.noDedup); executed = r.executed; res = r.res; }
        if (this.env.onApply) this.env.onApply(this.id, i, e, executed);
        if (this.role === 'leader' && this.pending) {
          if (e.type === 'cmd') { const p = this.pending.get(e.data.client); if (p && p.seq === e.data.seq) { this.pending.delete(e.data.client); this._send(p.from, { type: 'CRep', cid: e.data.client, seq: e.data.seq, ok: true, res }); } }
          else if (e.type === 'config' && this.config.indexOf(this.id) < 0 && i >= this.cfgIndex) { this.note('role', 'was removed from the cluster; steps down'); this._becomeFollower(this.term, null); }
        }
      }
      if (this.role === 'leader') { this._serviceReads(); this._learnerProgress(); }
      if (this.o.snapshotThreshold > 0 && this.lastApplied - this.snap.index >= this.o.snapshotThreshold) this.takeSnapshot();
    }
    /** Compact the log up to lastApplied. */
    takeSnapshot() {
      const idx = this.lastApplied; if (idx <= this.snap.index) return false;
      const term = this.termOf(idx), cfg = this._configAt(idx);
      const rest = this.log.slice(idx - this.snap.index);
      this.snap = { index: idx, term, config: cfg.members, cfgIndex: cfg.index, state: cloneSM(this.sm) };
      this.log = rest; this.pendingOps.push({ k: 'snap', snap: this.snap, reset: false }); this.logVer++;
      this.note('snapshot', 'takes snapshot @' + idx + ', log compacted to ' + rest.length + ' entries');
      if (this.env.onSnapshot) this.env.onSnapshot(this.id, this.snap);
      return true;
    }

    // ---------------------------------------------------------------- clients: writes, ReadIndex reads, membership changes
    _onClient(from, m) {
      const reply = (o) => this._send(from, Object.assign({ type: 'CRep', cid: m.cid, seq: m.seq }, o));
      if (this.role !== 'leader') return reply({ ok: false, redirect: true, leader: this.leaderId });
      if (m.kind === 'r') return this._onRead(from, m);
      const s = this.sm.sessions[m.cid];
      if (s && s.seq === m.seq && !this.mut.noDedup) return reply({ ok: true, res: s.res });
      if (s && s.seq > m.seq && !this.mut.noDedup) return;
      const p = this.pending.get(m.cid);
      if (p && p.seq === m.seq) { p.from = from; return; }
      const e = this._appendEntry({ index: this.lastIndex() + 1, term: this.term, type: 'cmd', data: { client: m.cid, seq: m.seq, op: m.op } });
      this.pending.set(m.cid, { seq: m.seq, index: e.index, from });
      this._replicate(); this._maybeCommit();
    }
    _onRead(from, m) {
      if (this.mut.staleRead) { this._send(from, { type: 'CRep', cid: m.cid, seq: m.seq, ok: true, value: m.op.k in this.sm.kv ? this.sm.kv[m.op.k] : null }); return; }
      const r = { from, cid: m.cid, seq: m.seq, key: m.op.k, readIndex: 0, readSeq: 0 };
      if (this.termOf(this.commitIndex) !== this.term) { this.readWait.push(r); return; }  // wait for the first commit of this term
      this._startRead(r);
    }
    _startRead(r) {
      r.readIndex = this.commitIndex; r.readSeq = this.hbSeq + 1; this.reads.push(r);
      this._broadcast(); this._serviceReads();
    }
    _flushReadWait() { if (this.readWait.length && this.termOf(this.commitIndex) === this.term) { const w = this.readWait; this.readWait = []; for (const r of w) this._startRead(r); } }
    _serviceReads() {
      if (this.role !== 'leader' || !this.reads.length) return;
      const q = this.quorum(), keep = [];
      for (const r of this.reads) {
        let n = this.isMember() ? 1 : 0; for (const p of this.config) if (p !== this.id && this.prog[p] && this.prog[p].ackSeq >= r.readSeq) n++;
        if (n >= q && this.lastApplied >= r.readIndex) this._send(r.from, { type: 'CRep', cid: r.cid, seq: r.seq, ok: true, value: r.key in this.sm.kv ? this.sm.kv[r.key] : null });
        else keep.push(r);
      }
      this.reads = keep;
    }
    _canChangeConfig() { return this.role === 'leader' && this.termOf(this.commitIndex) === this.term && this.cfgIndex <= this.commitIndex; }
    /** Administrator calls, routed to whichever server is leader. */
    adminAdd(id) {
      if (this.role !== 'leader') return { ok: false, err: 'not leader' };
      if (this.config.indexOf(id) >= 0) return { ok: true, note: 'already a member' };
      if (!this._canChangeConfig()) return { ok: false, err: 'a configuration change is already in flight (or this term has not committed yet)' };
      if (!this.prog[id]) this.prog[id] = { next: this.lastIndex() + 1, match: 0, mode: 'probe', probing: false, ackSeq: 0, lastAck: this.env.now(), learner: true };
      this.note('config', 'adds server ' + id + ' as a learner; catching it up first');
      this._sendAppend(id); this._flush(); return { ok: true };
    }
    adminRemove(id) {
      if (this.role !== 'leader') return { ok: false, err: 'not leader' };
      if (this.config.indexOf(id) < 0) return { ok: true, note: 'not a member' };
      if (!this._canChangeConfig()) return { ok: false, err: 'a configuration change is already in flight (or this term has not committed yet)' };
      if (this.config.length <= 1) return { ok: false, err: 'cannot remove the last server' };
      this._appendEntry({ index: this.lastIndex() + 1, term: this.term, type: 'config', data: { members: sortIds(this.config.filter((x) => x !== id)) } });
      this.note('config', 'removes server ' + id + ' from the configuration');
      this._replicate(); this._maybeCommit(); this._flush(); return { ok: true };
    }
    _learnerProgress() {
      if (this.role !== 'leader') return;
      for (const k in this.prog) {
        const p = this.prog[k];
        if (p.learner && p.match >= this.commitIndex && p.match > 0 && this._canChangeConfig()) {
          this._appendEntry({ index: this.lastIndex() + 1, term: this.term, type: 'config', data: { members: sortIds(this.config.concat([+k])) } });
          this.note('config', 'server ' + k + ' has caught up; adds it to the configuration');
          this._replicate(); this._maybeCommit(); break;
        }
      }
    }

    describe() {
      return { id: this.id, role: this.role, term: this.term, votedFor: this.votedFor, leader: this.leaderId, commit: this.commitIndex, applied: this.lastApplied, last: this.lastIndex(), snap: this.snap.index, config: this.config.slice(), member: this.isMember() };
    }
  }

  /** Apply write-ahead ops to a durable image (what the disk holds). Used by the simulated disk at fsync and at crash. */
  function applyOps(d, ops) {
    for (const op of ops) {
      if (op.k === 'hs') { d.term = op.term; d.votedFor = op.votedFor; }
      else if (op.k === 'trunc') { d.log.length = Math.max(0, Math.min(d.log.length, op.from - d.snap.index - 1)); }
      else if (op.k === 'ent') { d.log.push(op.e); }
      else if (op.k === 'snap') { d.snap = op.snap; d.log = op.reset ? [] : d.log.filter((e) => e.index > op.snap.index); }
    }
  }

  return { RaftNode, DEFAULTS, newSM, cloneSM, smApply, smDigest, applyOps, sortIds };
});
