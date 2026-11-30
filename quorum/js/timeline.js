/* QUORUM - timeline.js : time travel by deterministic replay.
 *
 * A run is completely described by (config incl. seed, [{at, cmd}]): the commands applied after `at` events had been processed.
 * Nothing else is stored. To look at the past the timeline rebuilds the simulator from the seed and replays to event k, which gives
 * exactly the state the live run had there (tests/determinism.test.mjs compares full-state fingerprints). Going forward again just
 * keeps stepping. Issuing a new command while looking at the past branches: the recorded future is discarded.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./sim.js'));
  else { root.Qm = root.Qm || {}; root.Qm.Timeline = factory(root.Qm.Sim); }
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const LIMIT = 250000;
  class Timeline {
    constructor(cfg) { this.cfg = cfg; this.onBranch = null; this.reset(); }
    reset() {
      this.sim = new S.Sim(Object.assign({}, this.cfg, { verbose: true })); this.sim.keepEvents = false;
      this.cmds = []; this.ptr = 0; this.cursor = 0; this.total = 0; this.log = [];
      this._due();
    }
    _due() { while (this.ptr < this.cmds.length && this.cmds[this.ptr].at === this.cursor) this.sim.apply(this.cmds[this.ptr++].cmd); }
    get live() { return this.cursor === this.total; }
    get halted() { return this.sim.halted; }
    /** Process one event (replaying the recorded future if we are in the past). Returns the event record or null. */
    step() {
      const sim = this.sim; if (sim.halted || this.cursor >= LIMIT) return null;
      const rec = sim.step(); if (!rec) return null;
      this.cursor++;
      if (this.cursor > this.total) { this.total = this.cursor; this.log.push(rec); }
      this._due();
      return rec;
    }
    /** Step until the next event is later than virtual time T (or `max` events were processed). */
    advanceTo(T, max) {
      let n = 0, last = null;
      while (n < (max || 4000)) { const nx = this.sim.q.peek(); if (this.sim.halted || !nx || nx.t > T) break; const r = this.step(); if (!r) break; last = r; n++; }
      return n;
    }
    /** Move to the state after k events (and the commands recorded at k). Backwards rebuilds from the seed. */
    seek(k) {
      k = Math.max(0, Math.min(this.total, k));
      if (k < this.cursor) this._rebuild();
      const v = this.sim.verbose; this.sim.verbose = false;
      while (this.cursor < k) { if (!this.step()) break; }
      this.sim.verbose = v;
      return this.cursor;
    }
    _rebuild() {
      const keep = this.cmds; this.sim = new S.Sim(Object.assign({}, this.cfg, { verbose: false })); this.sim.keepEvents = false;
      this.cursor = 0; this.ptr = 0; this.cmds = keep; this._due();
      this.sim.verbose = true;
    }
    /** Apply a command now, recording it. In the past this branches the timeline. */
    issue(cmd) {
      if (this.cursor < this.total) {
        this.cmds = this.cmds.filter((c) => c.at <= this.cursor); this.ptr = this.cmds.length; this.total = this.cursor; this.log.length = this.cursor;
        if (this.onBranch) this.onBranch();
      }
      this.sim.verbose = true; this.sim.curNotes = [];
      const ok = this.sim.apply(cmd);
      this.cmds.push({ at: this.cursor, cmd, t: this.sim.now, notes: this.sim.curNotes }); this.ptr = this.cmds.length; this.sim.curNotes = [];
      return ok;
    }
    digest() { return this.sim.digest(); }
  }
  return { Timeline, LIMIT };
});
