/* LOOM - crdt.js : the collaboration engine. Pure (runs in the page and in node).
 *
 * Model
 *   A document is a set of objects; an object is a bag of properties; every property is a last-writer-wins register.
 *   Each register remembers the operation that wrote it: { v, c, r, n } = value, Lamport clock, replica id, replica sequence.
 *   Register order is (c, r): higher Lamport clock wins, ties go to the larger replica id, so every replica picks the same
 *   winner whatever order the operations arrive in. Applying an operation is commutative, associative and idempotent.
 *
 *   Everything that looks structural is just a property:
 *     parent   id of the containing frame/group (or null for the page)
 *     pos      fractional index (string) - siblings are ordered by (pos, id), so layer order converges
 *     deleted  tombstone flag - objects are never removed, only hidden by a newer `deleted` write
 *
 *   Operation: { r, n, c, o, k, v }   replica, per-replica sequence (1,2,3...), Lamport clock, object id, key, value (null = unset).
 *
 * Sync support: every replica keeps the full operation log; `vector()` summarises it as the contiguous prefix seen per replica
 * and `missing(vector)` returns what a peer lacks, so a freshly opened tab can be brought up to date from any other tab.
 *
 * Undo is per user: a transaction records, for each property it wrote, the value it replaced. Undo writes those old values
 * back as brand-new operations, but only where my write is still the visible one - if someone else has changed the property
 * since, their change is left alone.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Loom = root.Loom || {}; root.Loom.crdt = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  // ---- fractional indexing (base-62 keys, ASCII ordered) ------------------------------------------------------------------
  const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  function midpoint(a, b) {
    if (b !== null) {
      let n = 0;
      while ((a[n] || '0') === b[n]) n++;
      if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
    }
    const da = a ? DIGITS.indexOf(a[0]) : 0, db = b !== null ? DIGITS.indexOf(b[0]) : DIGITS.length;
    if (b === null && a && da < DIGITS.length - 1) return DIGITS[da + 1];      // appending: step up, so long runs of appends stay short
    if (a === '' && b !== null && db > 1) return DIGITS[db - 1];              // prepending: step down
    if (db - da > 1) return DIGITS[Math.round((da + db) / 2)];
    if (b !== null && b.length > 1) return b.slice(0, 1);
    return DIGITS[da] + midpoint(a.slice(1), null);
  }
  /** A key strictly between a and b (null = open end). If a >= b (two replicas picked the same key) the result goes after a. */
  function between(a, b) {
    a = a || ''; b = b || null;
    if (b !== null && a >= b) b = null;
    return midpoint(a, b);
  }

  const clone = (v) => (v === undefined ? null : v !== null && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);
  const same = (a, b) => a === b || (a !== null && b !== null && typeof a === 'object' && JSON.stringify(a) === JSON.stringify(b));
  const beats = (c, r, reg) => c > reg.c || (c === reg.c && r > reg.r);

  class Doc {
    constructor(rid) {
      this.rid = rid; this.clock = 0; this.seq = 0;
      this.regs = new Map();            // object id -> Map(key -> {v,c,r,n})
      this.seen = Object.create(null);  // replica -> {pre, extra:Set}
      this.ops = Object.create(null);   // replica -> Map(n -> op)
      this.undoStack = []; this.redoStack = [];
      this.version = 0;                 // bumps on every effective change (cheap cache key)
    }
    has(r, n) { const s = this.seen[r]; return !!s && (n <= s.pre || s.extra.has(n)); }
    _mark(r, n) {
      const s = this.seen[r] || (this.seen[r] = { pre: 0, extra: new Set() });
      if (n === s.pre + 1) { s.pre = n; while (s.extra.has(s.pre + 1)) { s.extra.delete(s.pre + 1); s.pre++; } } else if (n > s.pre) s.extra.add(n);
    }
    /** Merge one operation. Returns true if it was new. Safe to call twice, in any order. */
    apply(op) {
      if (this.has(op.r, op.n)) return false;
      this._mark(op.r, op.n);
      (this.ops[op.r] || (this.ops[op.r] = new Map())).set(op.n, op);
      if (op.c > this.clock) this.clock = op.c;
      let m = this.regs.get(op.o);
      if (!m) this.regs.set(op.o, (m = new Map()));
      const reg = m.get(op.k);
      if (!reg || beats(op.c, op.r, reg)) { m.set(op.k, { v: op.v, c: op.c, r: op.r, n: op.n }); this.version++; }
      return true;
    }
    applyAll(ops) { const fresh = []; for (const op of ops) if (this.apply(op)) fresh.push(op); return fresh; }
    /** Author an operation locally. */
    local(o, k, v) {
      const op = { r: this.rid, n: ++this.seq, c: ++this.clock, o, k, v: clone(v) };
      this.apply(op);
      return op;
    }
    reg(o, k) { const m = this.regs.get(o); return m ? m.get(k) : undefined; }
    get(o, k) { const g = this.reg(o, k); return g && g.v !== null ? g.v : undefined; }
    /** ids of every object that has ever been given a type (deleted ones included). */
    ids() { const out = []; for (const [o, m] of this.regs) { const t = m.get('type'); if (t && t.v !== null) out.push(o); } return out; }
    props(o) { const m = this.regs.get(o), out = {}; if (m) for (const [k, g] of m) if (g.v !== null) out[k] = g.v; return out; }

    // ---- sync ------------------------------------------------------------------------------------------------------------
    vector() { const v = {}; for (const r in this.seen) v[r] = this.seen[r].pre; return v; }
    /** every logged operation a peer with state vector `vec` may lack (may include a few it already has - apply() dedupes) */
    missing(vec) {
      const out = [];
      for (const r in this.ops) { const have = (vec && vec[r]) || 0; for (const [n, op] of this.ops[r]) if (n > have) out.push(op); }
      return out;
    }
    opCount() { let t = 0; for (const r in this.ops) t += this.ops[r].size; return t; }
    allOps() { return this.missing({}); }

    /** Stable text form of the whole replicated state (registers incl. tombstones and clocks). Equal strings = converged. */
    canonical() {
      const rows = [];
      for (const [o, m] of this.regs) for (const [k, g] of m) rows.push([o, k, g.v, g.c, g.r]);
      rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
      return JSON.stringify(rows);
    }

    // ---- transactions and per-user undo ----------------------------------------------------------------------------------
    /** Run fn(tx); every tx.set becomes an operation. Returns the operations (for broadcasting). */
    transact(fn, opt) {
      const ops = [], entries = [], self = this;
      const tx = {
        doc: this,
        set(o, k, v) {
          const cur = self.get(o, k);
          if (same(cur === undefined ? null : cur, clone(v))) return null;
          const op = self.local(o, k, v); ops.push(op); entries.push({ o, k, old: cur === undefined ? null : cur }); return op;
        },
        /** a new object: its properties are not undoable one by one - undoing the creation just tombstones it */
        create(o, props) {
          ops.push(self.local(o, 'type', props.type));
          for (const k of Object.keys(props)) if (k !== 'type') ops.push(self.local(o, k, props[k]));
          ops.push(self.local(o, 'deleted', false)); entries.push({ o, k: 'deleted', old: true }); return o;
        },
        remove(o) { return tx.set(o, 'deleted', true); },
      };
      fn(tx);
      if (ops.length && !(opt && opt.undo === false)) { this.undoStack.push(entries); this.redoStack.length = 0; if (this.undoStack.length > 300) this.undoStack.shift(); }
      return ops;
    }
    _swap(from, to) {
      while (from.length) {
        const e = from.pop(), ops = [], rev = [];
        for (let i = e.length - 1; i >= 0; i--) {
          const { o, k, old } = e[i], g = this.reg(o, k);
          if (g && g.r !== this.rid) continue;                 // someone else wrote this property since: leave their change alone
          const cur = this.get(o, k);
          if (same(cur === undefined ? null : cur, old)) continue;
          ops.push(this.local(o, k, old)); rev.push({ o, k, old: cur === undefined ? null : cur });
        }
        if (ops.length) { rev.reverse(); to.push(rev); return ops; }
      }
      return [];
    }
    undo() { return this._swap(this.undoStack, this.redoStack); }
    redo() { return this._swap(this.redoStack, this.undoStack); }
    canUndo() { return this.undoStack.length > 0; }
    canRedo() { return this.redoStack.length > 0; }
  }

  return { Doc, between, midpoint, DIGITS };
});
