/* QUORUM - lin.js : a linearizability checker for a key-value register history (Wing & Gong search with Lowe's memoisation).
 *
 * A history is a list of operations { id, kind: put|get|cas|del, key, value|exp,nv|out|ok, invoke, ret }, ret = null when the client never
 * heard back. The checker asks: is there a total order of the operations, consistent with real time (an operation that returned
 * before another was invoked comes first), under which every observed result is what a single register would have produced?
 *
 *   - Keys are independent registers (linearizability is local), so each key is searched separately.
 *   - Depth-first search over the "minimal" operations, memoised on (set of operations already linearized, register value), so equivalent
 *     interleavings are explored once.
 *   - An operation with no response may have taken effect at any point after its invocation or never: it is allowed, not required.
 *   - On failure the history is cut down: first to the shortest prefix in time that is already impossible, then greedily to a
 *     1-minimal set of operations (removing any one of them makes the rest linearizable). That set is the minimal failing window.
 *   - bruteForce() is an independent exhaustive permutation checker for cross-validation in the tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Qm = root.Qm || {}; root.Qm.Lin = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** Register model. Returns the next state, or undefined when the observed result is impossible. */
  function step(state, op) {
    switch (op.kind) {
      case 'put': return op.value;
      case 'del': return null;
      case 'get': return op.out === state ? state : undefined;
      case 'cas': {
        const hit = state === op.exp;
        if (op.ret !== null && op.ok !== hit) return undefined;
        return hit ? op.nv : state;
      }
      default: return undefined;
    }
  }
  const norm = (v) => (v === undefined ? null : v);
  const prep = (o) => ({ id: o.id, kind: o.kind, key: o.key, value: norm(o.value), exp: norm(o.exp), nv: norm(o.nv), out: norm(o.out), ok: o.ok, invoke: o.invoke, ret: o.ret, cid: o.cid, seq: o.seq, _o: o });

  /** Search one register. Returns { ok:true, order:[op,...] } | { ok:false } | { ok:null } (budget exhausted). */
  function checkOps(raw, budget) {
    const ops = raw.filter((o) => !(o.ret === null && o.kind === 'get')).map(prep);   // an unanswered read constrains nothing
    const n = ops.length; if (!n) return { ok: true, order: [], steps: 0 };
    let completed = 0; for (const o of ops) if (o.ret !== null) completed++;
    const evs = [];
    for (let i = 0; i < n; i++) { evs.push({ time: ops[i].invoke, type: 0, i }); evs.push({ time: ops[i].ret === null ? Infinity : ops[i].ret, type: 1, i }); }
    evs.sort((a, b) => a.time - b.time || a.type - b.type || a.i - b.i);
    const head = { next: null, prev: null }; let last = head; const callOf = new Array(n), retOf = new Array(n);
    for (const e of evs) {
      const node = { i: e.i, call: e.type === 0, prev: last, next: null, match: null };
      last.next = node; last = node; (e.type === 0 ? callOf : retOf)[e.i] = node;
    }
    for (let i = 0; i < n; i++) { callOf[i].match = retOf[i]; retOf[i].match = callOf[i]; }
    const words = (n + 31) >>> 5, bits = new Uint32Array(words), cache = new Set(), stack = [];
    let state = null, entry = head.next, remaining = completed, steps = 0;
    const lift = (c) => { c.prev.next = c.next; if (c.next) c.next.prev = c.prev; const r = c.match; r.prev.next = r.next; if (r.next) r.next.prev = r.prev; };
    const unlift = (c) => { const r = c.match; r.prev.next = r; if (r.next) r.next.prev = r; c.prev.next = c; if (c.next) c.next.prev = c; };
    while (remaining > 0) {
      if (++steps > budget) return { ok: null, steps };
      if (entry && entry.call) {
        const op = ops[entry.i], ns = step(state, op);
        if (ns !== undefined) {
          bits[entry.i >>> 5] |= 1 << (entry.i & 31);
          const key = Array.prototype.join.call(bits, ',') + '|' + (ns === null ? '\u0000' : String(ns));
          if (!cache.has(key)) {
            cache.add(key); stack.push({ entry, state }); state = ns; lift(entry); if (op.ret !== null) remaining--; entry = head.next; continue;
          }
          bits[entry.i >>> 5] &= ~(1 << (entry.i & 31));
        }
        entry = entry.next;
      } else {
        if (!stack.length) return { ok: false, steps };
        const top = stack.pop(); entry = top.entry; state = top.state;
        bits[entry.i >>> 5] &= ~(1 << (entry.i & 31)); unlift(entry); if (ops[entry.i].ret !== null) remaining++;
        entry = entry.next;
      }
    }
    return { ok: true, order: stack.map((s) => ops[s.entry.i]), steps };
  }

  /** Spread linearization points over time: each op is placed at the earliest instant consistent with the order. */
  function points(order) {
    const out = []; let t = -Infinity;
    for (const o of order) { t = Math.max(t, o.invoke); out.push({ id: o.id, t, op: o._o }); }
    return out;
  }

  /** Truncate the history at time tau: later invocations vanish, operations still open at tau become unanswered. */
  function cut(ops, tau) {
    const r = [];
    for (const o of ops) { if (o.invoke > tau) continue; if (o.ret !== null && o.ret > tau) r.push(Object.assign({}, o, { ret: null })); else r.push(o); }
    return r;
  }

  /** Values a history reads or expects that no operation in it ever wrote (such a read is impossible on its own and says nothing about ordering). */
  function unexplained(ops) {
    const written = new Set(); for (const o of ops) { if (o.kind === 'put') written.add(norm(o.value)); else if (o.kind === 'cas') written.add(norm(o.nv)); else if (o.kind === 'del') written.add(null); }
    const out = [];
    for (const o of ops) {
      if (o.ret === null) continue;
      if (o.kind === 'get' && norm(o.out) !== null && !written.has(norm(o.out))) out.push(o);
      else if (o.kind === 'cas' && o.ok && norm(o.exp) !== null && !written.has(norm(o.exp))) out.push(o);
    }
    return out;
  }
  const bad = (ops, budget) => checkOps(ops, budget).ok === false;

  /** Shrink a non-linearizable single-key history to a failing window that is 1-minimal for removals that keep every observed value explained:
   *  an operation is dropped only if what is left still fails AND every value it reads is still written by someone in the window (when it was in
   *  the full history). Without that rule the "minimal" window would often be a lone read of a value whose write had been thrown away. */
  function minimise(ops, budget) {
    const times = ops.filter((o) => o.ret !== null).map((o) => o.ret).sort((a, b) => a - b);
    let lo = 0, hi = times.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (bad(cut(ops, times[mid]), budget)) hi = mid; else lo = mid + 1; }
    let cur = cut(ops, times[lo]).filter((o) => !(o.ret === null && o.kind === 'get'));
    if (cur.length > 160) return cur;
    const base = unexplained(cur).length;
    for (let changed = true; changed;) {                                  // repeat to a fixpoint: removing one op can make another removable
      changed = false;
      for (let i = cur.length - 1; i >= 0; i--) { const t = cur.slice(0, i).concat(cur.slice(i + 1)); if (unexplained(t).length <= base && bad(t, budget)) { cur = t; changed = true; } }
    }
    return cur;
  }

  /** Check a whole history. Returns { ok: true|false|null, keys: {key: {ok, n, order, points}}, failure } */
  function check(history, opts) {
    const budget = (opts && opts.budget) || 3000000;
    const byKey = {};
    for (const o of history) (byKey[o.key] || (byKey[o.key] = [])).push(o);
    const res = { ok: true, keys: {}, failure: null, ops: history.length, pending: 0 };
    for (const o of history) if (o.ret === null) res.pending++;
    for (const k of Object.keys(byKey).sort()) {
      const r = checkOps(byKey[k], budget);
      const info = { ok: r.ok, n: byKey[k].length, steps: r.steps };
      if (r.ok) { info.order = r.order.map((o) => o.id); info.points = points(r.order); }
      res.keys[k] = info;
      if (r.ok === false) {
        res.ok = false;
        if (!res.failure) {
          const win = minimise(byKey[k], budget);
          res.failure = { key: k, ops: win.map((o) => ({ id: o.id, kind: o.kind, key: o.key, value: o.value, exp: o.exp, nv: o.nv, out: o.out, ok: o.ok, invoke: o.invoke, ret: o.ret, cid: o.cid })), from: Math.min.apply(null, win.map((o) => o.invoke)), to: Math.max.apply(null, win.map((o) => (o.ret === null ? -Infinity : o.ret))) };
        }
      } else if (r.ok === null && res.ok === true) res.ok = null;
    }
    return res;
  }

  /** Exhaustive checker for tiny histories: tries every order that respects real time. Independent of the search above. */
  function bruteForce(raw) {
    const ops = raw.filter((o) => !(o.ret === null && o.kind === 'get')).map(prep);
    const n = ops.length, used = new Array(n).fill(false);
    let completed = 0; for (const o of ops) if (o.ret !== null) completed++;
    function rec(placed, state) {
      if (placed === completed) { // every answered operation is placed; remaining ones are unanswered and may simply not have happened
        let all = true; for (let i = 0; i < n; i++) if (!used[i] && ops[i].ret !== null) all = false; if (all) return true;
      }
      for (let i = 0; i < n; i++) {
        if (used[i]) continue;
        let minimal = true;
        for (let j = 0; j < n; j++) if (!used[j] && j !== i && ops[j].ret !== null && ops[j].ret < ops[i].invoke) { minimal = false; break; }
        if (!minimal) continue;
        const ns = step(state, ops[i]); if (ns === undefined) continue;
        used[i] = true; const ok = rec(placed + (ops[i].ret !== null ? 1 : 0), ns); used[i] = false; if (ok) return true;
      }
      return false;
    }
    return n === 0 ? true : rec(0, null);
  }

  return { check, checkOps, bruteForce, step, minimise, unexplained };
});
