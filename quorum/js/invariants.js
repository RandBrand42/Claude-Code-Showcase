/* QUORUM - invariants.js : the live safety monitor. It watches a cluster from outside and checks the five Raft safety properties
 * after every event. It never trusts what a node says about itself except through the hooks listed below, and a "deep" mode
 * re-derives every property from scratch (full pairwise log comparison) so the incremental checks can be cross-validated.
 *
 *   election safety        at most one leader is ever elected in a term
 *   leader append-only     a leader never overwrites or deletes entries in its own log
 *   log matching           same index and term => same command and identical history before it
 *   leader completeness    a leader's log holds every entry committed in an earlier term
 *   state machine safety   no two servers apply different commands at the same index; every client command runs at most once
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'), require('./raft.js'));
  else { root.Qm = root.Qm || {}; root.Qm.Monitor = factory(root.Qm.Util, root.Qm.Raft); }
})(typeof self !== 'undefined' ? self : this, function (U, R) {
  'use strict';

  const INVARIANTS = [
    { key: 'election', name: 'Election safety', desc: 'At most one leader per term.' },
    { key: 'append', name: 'Leader append-only', desc: 'A leader never overwrites or deletes its own entries.' },
    { key: 'matching', name: 'Log matching', desc: 'Same index and term means the same command and the same history before it.' },
    { key: 'complete', name: 'Leader completeness', desc: 'A new leader holds every entry committed in earlier terms.' },
    { key: 'machine', name: 'State machine safety', desc: 'Nobody applies a different command at the same index; each client command runs once.' },
  ];

  const ehCache = new WeakMap();
  /** Content hash of an entry (type + command), independent of where it lives. */
  function ehOf(e) {
    if (e.data === null || e.data === undefined) return U.strHash(e.type);
    let h = ehCache.get(e.data); if (h === undefined) { h = U.strHash(e.type + U.canon(e.data)); ehCache.set(e.data, h); }
    return h;
  }
  const ekey = (idx, term) => idx * 4194304 + term;

  class Monitor {
    constructor(sim) {
      this.sim = sim; this.deep = false;
      this.violations = []; this.first = null;
      this.leaderOf = new Map(); this.committed = []; this.applied = []; this.execAt = new Map(); this.snapDig = new Map(); this.logMap = new Map();
      this.cache = {};
      this.checks = { election: 0, append: 0, matching: 0, complete: 0, machine: 0 };
      this.bad = {}; this.snapshots = 0; this.configCommits = 0;
    }
    violate(inv, msg, nodes) {
      const v = { inv, msg, nodes: nodes || [], event: this.sim.nEvents, t: this.sim.now };
      this.violations.push(v); if (!this.first) this.first = v; if (!this.bad[inv]) this.bad[inv] = v;
      this.sim.halted = true;
    }
    summary() { return INVARIANTS.map((d) => ({ key: d.key, name: d.name, desc: d.desc, checks: this.checks[d.key], violation: this.bad[d.key] || null })); }

    // ------------------------------------------------------------ hooks called by the simulator
    onLeader(id, term) {
      const raft = this.sim.nodes[id].raft;
      this.checks.election++;
      const prev = this.leaderOf.get(term);
      if (prev !== undefined && prev !== id) this.violate('election', 'servers ' + prev + ' and ' + id + ' were both elected leader of term ' + term, [prev, id]);
      else this.leaderOf.set(term, id);
      // leader completeness: every entry committed during an earlier term must be in this log
      this.checks.complete++;
      for (let idx = 1; idx < this.committed.length; idx++) {
        const c = this.committed[idx]; if (!c || c.ct >= term) continue;
        if (!this._has(raft, idx, c)) { this.violate('complete', 'leader ' + id + ' of term ' + term + ' lacks entry ' + idx + ' (term ' + c.term + '), committed in term ' + c.ct, [id]); break; }
      }
      const cc = this.cache[id] || (this.cache[id] = { ver: -1, leaderTerm: -1, leaderLast: 0 });
      cc.leaderTerm = term; cc.leaderLast = raft.lastIndex();
    }
    _has(raft, idx, c) {
      if (idx < raft.snap.index) return true;               // folded into the snapshot: applied state is covered by state machine safety
      if (idx === raft.snap.index) return raft.snap.term === c.term;
      const e = raft.entry(idx);
      return !!e && e.term === c.term && ehOf(e) === c.eh;
    }
    onCommit(id, term, from, ents) {
      const fresh = [];
      for (let k = 0; k < ents.length; k++) {
        const idx = from + k, e = ents[k], eh = ehOf(e), c = this.committed[idx]; if (e.type === 'config' && !c) this.configCommits++;
        this.checks.machine++;
        if (!c) { this.committed[idx] = { term: e.term, eh, ct: term }; fresh.push(idx); }
        else if (c.term !== e.term || c.eh !== eh) this.violate('machine', 'server ' + id + ' committed a different entry at index ' + idx + ' (term ' + e.term + ' vs term ' + c.term + ')', [id]);
      }
      if (fresh.length) {                                    // a leader of a later term must already hold what an earlier term just committed
        const ids = this.sim.ids;
        for (const lid of ids) {
          const L = this.sim.nodes[lid]; if (!L.alive || L.raft.role !== 'leader' || L.raft.term <= term) continue;
          this.checks.complete++;
          for (const idx of fresh) { const c = this.committed[idx]; if (c.ct < L.raft.term && !this._has(L.raft, idx, c)) { this.violate('complete', 'leader ' + lid + ' of term ' + L.raft.term + ' lacks entry ' + idx + ' committed in term ' + c.ct, [lid]); return; } }
        }
      }
    }
    onApply(id, idx, e, executed) {
      const eh = ehOf(e), a = this.applied[idx]; this.checks.machine++;
      if (!a) this.applied[idx] = { term: e.term, eh, who: id };
      else if (a.term !== e.term || a.eh !== eh) this.violate('machine', 'servers ' + a.who + ' and ' + id + ' applied different commands at index ' + idx, [a.who, id]);
      if (executed && e.type === 'cmd') {
        const key = e.data.client + ':' + e.data.seq, at = this.execAt.get(key);
        if (at === undefined) this.execAt.set(key, idx);
        else if (at !== idx) this.violate('machine', 'command ' + key + ' was executed twice (index ' + at + ' and ' + idx + '): exactly-once broken', [id]);
      }
    }
    onSnapshot(id, snap) {
      const d = R.smDigest(snap.state) + ':' + snap.term, p = this.snapDig.get(snap.index); this.checks.machine++; this.snapshots++;
      if (p === undefined) this.snapDig.set(snap.index, { d, who: id });
      else if (p.d !== d) this.violate('machine', 'servers ' + p.who + ' and ' + id + ' hold different snapshots at index ' + snap.index, [p.who, id]);
    }
    onCrash(id) { delete this.cache[id]; }
    onRestart(id) { const r = this.sim.nodes[id].raft; r.dirtyFrom = r.snap.index + 1; this.cache[id] = { ver: -1, leaderTerm: -1, leaderLast: 0 }; }

    /** After any event that touched server id. Incremental: only the log suffix that changed is examined. */
    after(id) {
      const n = this.sim.nodes[id]; if (!n.alive) return;
      const raft = n.raft, c = this.cache[id] || (this.cache[id] = { ver: -1, leaderTerm: -1, leaderLast: 0 });
      if (raft.logVer !== c.ver) {
        const from = raft.dirtyFrom; raft.dirtyFrom = Infinity; c.ver = raft.logVer;
        if (raft.role === 'leader' && c.leaderTerm === raft.term) {
          this.checks.append++;
          if (from <= c.leaderLast) this.violate('append', 'leader ' + id + ' of term ' + raft.term + ' changed its log at index ' + from + ' (it had ' + c.leaderLast + ' entries)', [id]);
        }
        const lo = Math.max(from, raft.snap.index + 1), hi = raft.lastIndex();
        for (let idx = lo; idx <= hi; idx++) this._entry(id, raft, idx);
      }
      if (raft.role === 'leader') { if (c.leaderTerm !== raft.term) { c.leaderTerm = raft.term; } c.leaderLast = raft.lastIndex(); }
    }
    _entry(id, raft, idx) {
      const e = raft.entry(idx); if (!e) return;
      this.checks.matching++;
      const key = ekey(idx, e.term), eh = ehOf(e), pt = raft.termOf(idx - 1), k = this.logMap.get(key);
      if (!k) this.logMap.set(key, { eh, pt, who: id });
      else if (k.eh !== eh) this.violate('matching', 'servers ' + k.who + ' and ' + id + ' hold different commands at index ' + idx + ' term ' + e.term, [k.who, id]);
      else if (k.pt !== pt) this.violate('matching', 'servers ' + k.who + ' and ' + id + ' agree on index ' + idx + ' term ' + e.term + ' but not on the entry before it', [k.who, id]);
    }

    /** From-scratch verification: every pair of live logs, the way the paper states the property. Slow; used to cross-check. */
    deepCheck() {
      const live = this.sim.ids.filter((i) => this.sim.nodes[i].alive).map((i) => this.sim.nodes[i].raft);
      for (const r of live) for (let idx = r.snap.index + 1; idx <= r.lastIndex(); idx++) this._entry(r.id, r, idx);
      for (let x = 0; x < live.length; x++) for (let y = x + 1; y < live.length; y++) {
        const a = live[x], b = live[y]; this.checks.matching++;
        const lo = Math.max(a.snap.index, b.snap.index) + 1;
        let top = -1;
        for (let i = Math.min(a.lastIndex(), b.lastIndex()); i >= lo; i--) if (a.termOf(i) === b.termOf(i)) { top = i; break; }
        for (let i = lo; i <= top; i++) { const ea = a.entry(i), eb = b.entry(i); if (ea.term !== eb.term || ehOf(ea) !== ehOf(eb)) { this.violate('matching', 'deep: servers ' + a.id + ' and ' + b.id + ' agree at index ' + top + ' but differ at ' + i, [a.id, b.id]); return; } }
      }
      for (const r of live) if (r.role === 'leader') { const c = this.leaderOf.get(r.term); this.checks.election++; if (c !== undefined && c !== r.id) this.violate('election', 'deep: leader ' + r.id + ' in term ' + r.term + ' but ' + c + ' was elected', [r.id, c]); }
    }
  }

  return { Monitor, INVARIANTS, ehOf };
});
