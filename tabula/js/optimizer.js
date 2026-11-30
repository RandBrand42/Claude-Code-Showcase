/* TABULA - optimizer.js : turns the binder's logical plan into an executable plan with cardinality and cost estimates.
 *
 *  1. Predicate pushdown     WHERE / ON conjuncts sink to the lowest operator that has all their columns (through projections, grouping
 *                            keys and into the sides of joins); a null-rejecting WHERE on the right side turns LEFT JOIN into INNER JOIN.
 *  2. Join ordering          a cluster of inner/cross joins is ordered by dynamic programming over relation subsets (bushy plans, up to
 *                            10 relations; greedy beyond) using estimated cardinalities from table statistics.
 *  3. Join algorithm         hash join, nested loop, index nested loop (parameterised index probe on the inner side) or merge join, whichever
 *                            the cost model finds cheapest (or the one forced with SET join_method).
 *  4. Access paths           sequential scan vs index scan (equality prefix + one range column), chosen by estimated cost.
 *  5. Sort elimination       ORDER BY that an index scan already delivers (forwards or backwards) costs nothing.
 *
 * Costs are in units of one sequential page read. est = estimated output rows, cost = total, startup = cost before the first row.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./values.js'), require('./binder.js'), require('./stats.js'));
  else { root.Tabula = root.Tabula || {}; root.Tabula.optimizer = factory(root.Tabula.values, root.Tabula.binder, root.Tabula.stats); }
})(typeof window !== 'undefined' ? window : globalThis, function (V, B, Stats) {
  'use strict';
  const { colIds, conjuncts, andAll, exprKey, children, mapExpr, C, isConst } = B;
  const COST = { seq: 1.0, rand: 2.0, tuple: 0.01, op: 0.0025, idx: 0.005, descent: 0.3, hashBuild: 0.02, hashProbe: 0.012, sort: 0.004, memRows: 10000, spill: 0.08 };
  const sortCost = (n) => COST.sort * n * Math.log2(Math.max(n, 2));
  const isTrue = (c) => isConst(c) && (c.v === true || (typeof c.v === 'number' && c.v !== 0));
  const isFalse = (c) => isConst(c) && !isTrue(c);
  const idSet = (node) => new Set(node.cols.map((c) => c.id));
  const intersects = (ids, set) => { for (const i of ids) if (set.has(i)) return true; return false; };
  const subsetOf = (ids, set) => { for (const i of ids) if (!set.has(i)) return false; return true; };
  const popcount = (m) => { let c = 0; while (m) { c += m & 1; m >>= 1; } return c; };
  const subst = (e, map) => e.k === 'col' ? (map.has(e.id) ? map.get(e.id) : e) : mapExpr(e, (x) => subst(x, map));

  class Optimizer {
    /** opts: { enabled, reorder, indexes, join:'auto'|'hash'|'nl'|'merge'|'inl' } */
    constructor(db, opts) { this.db = db; this.o = Object.assign({ enabled: true, reorder: true, indexes: true, join: 'auto' }, opts || {}); this.colInfo = new Map(); this.tstats = new Map(); this.trace = []; }

    run(plan) { this.register(plan); this.subplans(plan); return this.o.enabled ? this.opt(plan) : this.annotateTree(plan); }
    register(n) {
      if (n.op === 'Scan') for (const c of n.cols) this.colInfo.set(c.id, { table: n.table, col: c.name });
      for (const c of B.planChildren(n)) this.register(c);
      if (n.op === 'CteScan' && n.cte && n.cte.plan && !n.cte.registered) { n.cte.registered = true; this.register(n.cte.plan); }
    }
    subplans(n) {
      B.planExprs(n, (e) => B.walkExpr(e, (x) => { if (x.sub && !x.sub.optimised) { x.sub.optimised = true; this.register(x.sub.plan); this.subplans(x.sub.plan); x.sub.plan = this.o.enabled ? this.opt(x.sub.plan) : this.annotateTree(x.sub.plan); } }));
      for (const c of B.planChildren(n)) this.subplans(c);
      if (n.op === 'CteScan' && n.cte && n.cte.plan && !n.cte.subplansDone) { n.cte.subplansDone = true; this.subplans(n.cte.plan); }
    }

    // ---------------------------------------------------------------- statistics access
    stats(table) { let s = this.tstats.get(table); if (!s) { s = this.db.statsFor(table); this.tstats.set(table, s); } return s; }
    colStats(id) { const i = this.colInfo.get(id); if (!i) return null; const s = this.stats(i.table); return s ? s.cols[i.col] : null; }
    rowsOf(id) { const i = this.colInfo.get(id); return i ? this.stats(i.table).rows : 1000; }
    ndv(id) { const cs = this.colStats(id); return cs ? Math.max(1, cs.ndv) : Math.max(1, Math.sqrt(this.rowsOf(id))); }
    /** estimated fraction of rows satisfying e */
    sel(e) {
      const cl = Stats.clamp;
      switch (e.k) {
        case 'const': return isTrue(e) ? 1 : 0;
        case 'bin': {
          if (e.op === 'and') return cl(this.sel(e.l) * this.sel(e.r));
          if (e.op === 'or') { const a = this.sel(e.l), b = this.sel(e.r); return cl(a + b - a * b); }
          return this.selCmp(e);
        }
        case 'un': return e.op === 'not' ? cl(1 - this.sel(e.e)) : 0.33;
        case 'isnull': { const cs = e.e.k === 'col' ? this.colStats(e.e.id) : null; const f = cs ? Math.max(cs.nullFrac, 1e-4) : 0.02; return e.neg ? cl(1 - f) : cl(f); }
        case 'like': {
          let s = 0.1; const p = e.pat;
          if (p.k === 'const' && typeof p.v === 'string' && !e.glob && e.e.k === 'col') { const m = /^([^%_]+)[%]$/.exec(p.v); const cs = this.colStats(e.e.id); if (m && cs) s = Stats.selRange(cs, m[1], true, m[1] + '￿', false, 1); else if (/^%.*%$/.test(p.v)) s = 0.1; }
          return e.neg ? cl(1 - s) : cl(s);
        }
        case 'in': { const cs = e.e.k === 'col' ? this.colStats(e.e.id) : null; const rows = e.e.k === 'col' ? this.rowsOf(e.e.id) : 1000; let s = 0; for (const x of e.list) s += (isConst(x) && cs) ? Stats.selEq(cs, x.v, rows) : (cs ? 1 / Math.max(1, cs.ndv) : 0.05); s = Math.min(1, s); return e.neg ? cl(1 - s) : cl(s); }
        case 'insub': return e.neg ? 0.75 : 0.25;
        case 'exists': return 0.5;
        case 'istrue': case 'is': return 0.5;
        case 'col': return 0.5;
      }
      return 0.33;
    }
    selCmp(e) {
      const cl = Stats.clamp; let col = null, other = null, op = e.op;
      const flip = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '=': '=', '<>': '<>' };
      if (e.l.k === 'col' && this.colInfo.has(e.l.id)) { col = e.l; other = e.r; } else if (e.r.k === 'col' && this.colInfo.has(e.r.id)) { col = e.r; other = e.l; op = flip[op]; }
      if (!col) return op === '=' ? 0.005 : op === '<>' ? 0.995 : 0.33;
      const cs = this.colStats(col.id), rows = this.rowsOf(col.id);
      if (other.k === 'col' && this.colInfo.has(other.id)) return op === '=' ? cl(1 / Math.max(this.ndv(col.id), this.ndv(other.id))) : (op === '<>' ? 0.99 : 0.33);
      const known = isConst(other);
      switch (op) {
        case '=': return known ? cl(Stats.selEq(cs, other.v, rows)) : cl(1 / this.ndv(col.id));
        case '<>': return known ? cl(1 - Stats.selEq(cs, other.v, rows) - (cs ? cs.nullFrac : 0)) : 0.99;
        case '<': return known ? Stats.selRange(cs, null, true, other.v, false, rows) : 0.33;
        case '<=': return known ? Stats.selRange(cs, null, true, other.v, true, rows) : 0.33;
        case '>': return known ? Stats.selRange(cs, other.v, false, null, true, rows) : 0.33;
        case '>=': return known ? Stats.selRange(cs, other.v, true, null, true, rows) : 0.33;
      }
      return 0.33;
    }

    // ---------------------------------------------------------------- annotation (est / cost / startup)
    annotate(n) {
      const ch = n.child;
      if (ch && (n.op === 'Filter' || n.op === 'Sort' || n.op === 'Limit' || n.op === 'Distinct')) n.cols = ch.cols; // column order follows the (possibly reordered) child
      else if (ch && n.op === 'Window') n.cols = ch.cols.concat(n.cols.slice(-n.funcs.length));
      switch (n.op) {
        case 'Scan': { const s = this.stats(n.table); const f = n.filter ? this.sel(n.filter) : 1; n.scanRows = s.rows; n.est = Math.max(s.rows * f, s.rows ? 0.05 : 0); n.cost = s.pages * COST.seq + s.rows * (COST.tuple + (n.filter ? COST.op * conjuncts(n.filter).length : 0)); n.startup = 0; break; }
        case 'Project': n.est = ch.est; n.cost = ch.cost + n.est * COST.op * 0.3 * n.exprs.length; n.startup = ch.startup; break;
        case 'Filter': n.est = Math.max(ch.est * this.sel(n.pred), 0.05); n.cost = ch.cost + ch.est * COST.op * conjuncts(n.pred).length; n.startup = ch.startup; break;
        case 'Aggregate': {
          let g = 1, keyed = Infinity; for (const x of n.groups) { const nd = x.expr.k === 'col' ? this.ndv(x.expr.id) : Math.max(2, Math.sqrt(ch.est)); g *= nd; if (x.expr.k === 'col' && this.colInfo.has(x.expr.id) && nd >= 0.95 * this.rowsOf(x.expr.id)) keyed = Math.min(keyed, nd); } // a unique column in the key bounds the groups
          if (keyed < Infinity) g = Math.min(g, keyed);
          n.est = n.groups.length ? Math.max(1, Math.min(ch.est, g)) : 1; n.cost = ch.cost + ch.est * (COST.tuple + COST.op * n.aggs.length); n.startup = n.cost; break;
        }
        case 'Sort': n.est = ch.est; n.cost = ch.cost + sortCost(ch.est); n.startup = n.cost; break;
        case 'Limit': {
          const l = n.limit && isConst(n.limit) && n.limit.v !== null ? n.limit.v : ch.est, o = n.offset && isConst(n.offset) && n.offset.v ? n.offset.v : 0;
          n.est = Math.max(0, Math.min(ch.est - o, l)); const frac = ch.est > 0 ? Math.min(1, (n.est + o) / ch.est) : 1;
          n.cost = ch.startup + (ch.cost - ch.startup) * frac; n.startup = ch.startup; break;
        }
        case 'Distinct': n.est = Math.max(1, ch.est * 0.9); n.cost = ch.cost + ch.est * COST.tuple; n.startup = ch.startup; break;
        case 'Window': n.est = ch.est; n.cost = ch.cost + sortCost(ch.est) + ch.est * COST.tuple * n.funcs.length; n.startup = n.cost; break;
        case 'SetOp': { const a = n.l.est, b = n.r.est; n.est = n.setop === 'union' ? (n.all ? a + b : (a + b) * 0.8) : n.setop === 'intersect' ? Math.min(a, b) * 0.5 : a * 0.7; n.cost = n.l.cost + n.r.cost + (a + b) * COST.tuple; n.startup = n.setop === 'union' && n.all ? n.l.startup : n.cost; break; }
        case 'CteScan': { const p = n.cte.plan; n.est = p.est || 100; n.cost = (p.cost || 0) * ((n.cte.refs || 1) > 1 ? 0.5 : 1) + n.est * COST.tuple; n.startup = n.cost * 0.5; break; }
        case 'WorkScan': n.est = 10; n.cost = 0.1; n.startup = 0; break;
        case 'RecursiveCte': n.est = Math.max(10, n.anchor.est * 10); n.cost = n.anchor.cost + n.recursive.cost * 5; n.startup = n.anchor.startup; break;
        case 'Values': n.est = n.rows.length; n.cost = n.est * COST.tuple; n.startup = 0; break;
        case 'OneRow': n.est = 1; n.cost = COST.tuple; n.startup = 0; break;
        case 'Join': { // unoptimised nested loop
          const l = n.l, r = n.r; const sel = n.cond ? this.sel(n.cond) : 1; n.est = Math.max(l.est * r.est * sel, n.kind === 'left' ? l.est : 0.05);
          n.cost = l.cost + r.cost + l.est * r.est * COST.op * (n.cond ? 1 : 0.2) + n.est * COST.tuple; n.startup = l.startup + r.cost; break;
        }
        case 'IndexScan': break;
      }
      return n;
    }
    annotateTree(n) {
      if (n.op === 'Scan') { this.annotate(n); return n; }
      if (n.op === 'Join') { n.l = this.annotateTree(n.l); n.r = this.annotateTree(n.r); }
      else if (n.op === 'SetOp') { n.l = this.annotateTree(n.l); n.r = this.annotateTree(n.r); }
      else if (n.op === 'RecursiveCte') { n.anchor = this.annotateTree(n.anchor); n.recursive = this.annotateTree(n.recursive); }
      else if (n.op === 'CteScan') { if (!n.cte.annotated) { n.cte.annotated = true; n.cte.plan = this.annotateTree(n.cte.plan); } }
      else if (n.child) n.child = this.annotateTree(n.child);
      return this.annotate(n);
    }

    // ---------------------------------------------------------------- the rewrite
    opt(n) {
      switch (n.op) {
        case 'Filter': return this.pushInto(n.child, conjuncts(n.pred));
        case 'Scan': case 'Join': return this.pushInto(n, []);
        case 'Sort': { this.orderHint(n); n.child = this.opt(n.child); const e = this.tryElideSort(n); return e || this.annotate(n); }
        case 'Limit': { if (n.child.op === 'Sort' && n.limit && isConst(n.limit) && n.limit.v !== null) n.child.limitHint = n.limit.v + (n.offset && isConst(n.offset) && n.offset.v ? n.offset.v : 0); n.child = this.opt(n.child); return this.annotate(n); }
        case 'Project': case 'Aggregate': case 'Distinct': case 'Window': n.child = this.opt(n.child); return this.annotate(n);
        case 'SetOp': n.l = this.opt(n.l); n.r = this.opt(n.r); return this.annotate(n);
        case 'RecursiveCte': n.anchor = this.opt(n.anchor); n.recursive = this.opt(n.recursive); return this.annotate(n);
        case 'CteScan': if (!n.cte.optimised) { n.cte.optimised = true; n.cte.plan = this.opt(n.cte.plan); } return this.annotate(n);
        default: return this.annotate(n);
      }
    }
    /** tell the single base scan under a Sort which order is wanted, so it can consider an ordered index scan */
    orderHint(sort) {
      if (!this.o.indexes || sort.keys.some((k) => k.e.k !== 'col') || sort.keys.some((k) => k.desc !== sort.keys[0].desc)) return;
      let c = sort.child; while (c.op === 'Project' || c.op === 'Filter' || c.op === 'Distinct') c = c.child;
      if (c.op !== 'Scan') return; const ids = idSet(c);
      if (!sort.keys.every((k) => ids.has(k.e.id))) return;
      c.wantOrder = { keys: sort.keys.map((k) => ({ id: k.e.id, desc: k.desc })), limit: sort.limitHint || null };
    }
    wrap(node, conj) { if (!conj.length) return node; const f = { op: 'Filter', pred: andAll(conj), child: node, cols: node.cols }; return this.annotate(f); }
    empty(node) { return this.annotate({ op: 'Values', rows: [], cols: node.cols, emptied: true }); }
    pushInto(node, conj) {
      if (conj.some(isFalse)) return this.empty(node);
      conj = conj.filter((c) => !isTrue(c));
      switch (node.op) {
        case 'Filter': return this.pushInto(node.child, conj.concat(conjuncts(node.pred)));
        case 'Scan': return this.finishScan(node, conj);
        case 'Join': return node.kind === 'left' ? this.optLeft(node, conj) : this.optCluster(node, conj);
        case 'Project': {
          const map = new Map(node.exprs.map((x) => [x.id, x.expr])), own = idSet(node), push = [], keep = [];
          for (const c of conj) { const ids = colIds(c); if (!B.hasSub(c) && [...ids].every((i) => !own.has(i) || (map.has(i) && !B.hasSub(map.get(i))))) push.push(subst(c, map)); else keep.push(c); }
          node.child = this.pushInto(node.child, push); this.annotate(node); return this.wrap(node, keep);
        }
        case 'Aggregate': {
          const plain = new Set(node.groups.filter((g) => g.expr.k === 'col' && g.expr.id === g.id).map((g) => g.id)), own = idSet(node), push = [], keep = [];
          for (const c of conj) { const ids = colIds(c); if (!B.hasSub(c) && [...ids].every((i) => !own.has(i) || plain.has(i))) push.push(c); else keep.push(c); }
          node.child = this.pushInto(node.child, push); this.annotate(node); return this.wrap(node, keep);
        }
        default: return this.wrap(this.opt(node), conj);
      }
    }

    // ---------------------------------------------------------------- access paths
    constish(e, scanIds) { return !intersects(colIds(e), scanIds); }
    asEq(c, id, scanIds) {
      if (c.k === 'bin' && c.op === '=') {
        if (c.l.k === 'col' && c.l.id === id && this.constish(c.r, scanIds)) return { e: c.r };
        if (c.r.k === 'col' && c.r.id === id && this.constish(c.l, scanIds)) return { e: c.l };
      }
      if (c.k === 'isnull' && !c.neg && c.e.k === 'col' && c.e.id === id) return { e: C(null), nullEq: true };
      return null;
    }
    asRange(c, id, scanIds) {
      if (c.k !== 'bin' || !['<', '<=', '>', '>='].includes(c.op)) return null;
      let op = c.op, e = null;
      if (c.l.k === 'col' && c.l.id === id && this.constish(c.r, scanIds)) e = c.r;
      else if (c.r.k === 'col' && c.r.id === id && this.constish(c.l, scanIds)) { e = c.l; op = { '<': '>', '<=': '>=', '>': '<', '>=': '<=' }[op]; }
      if (!e) return null;
      return op === '>' || op === '>=' ? { side: 'lo', e, incl: op === '>=' } : { side: 'hi', e, incl: op === '<=' };
    }
    /** best access path for a scan with these conjuncts: a Scan with a filter, or an IndexScan */
    finishScan(scan, conj) {
      const s = this.stats(scan.table), table = this.db.table(scan.table), scanIds = idSet(scan), want = scan.wantOrder || null;
      scan = Object.assign({}, scan); delete scan.filter; delete scan.wantOrder;
      if (conj.length) scan.filter = andAll(conj);
      const totalSel = conj.reduce((a, c) => a * this.sel(c), 1);
      this.annotate(scan);
      // effective cost: when an ORDER BY wants this order, a path that does not deliver it pays for the sort, and one that does is
      // credited for stopping early under a LIMIT
      const wantsOrder = !!want, sortExtra = wantsOrder ? sortCost(scan.est) : 0;
      let best = scan, bestEff = scan.cost + sortExtra;
      if (this.o.indexes && (conj.length || wantsOrder)) {
        for (const ix of table.indexes) {
          const used = new Set(), eq = []; const colId = (k) => scan.cols[ix.cols[k]].id;
          for (let k = 0; k < ix.cols.length; k++) { let m = null; for (const c of conj) if (!used.has(c)) { m = this.asEq(c, colId(k), scanIds); if (m) { used.add(c); break; } } if (!m) break; eq.push(m); }
          let lo = null, hi = null;
          if (eq.length < ix.cols.length) for (const c of conj) { if (used.has(c)) continue; const r = this.asRange(c, colId(eq.length), scanIds); if (!r) continue; if (r.side === 'lo' && !lo) { lo = r; used.add(c); } else if (r.side === 'hi' && !hi) { hi = r; used.add(c); } }
          let deliversOrder = false;
          if (wantsOrder) { deliversOrder = want.keys.length <= ix.cols.length - eq.length && want.keys.every((k, i) => k.id === colId(eq.length + i)) && want.keys.every((k) => k.desc === want.keys[0].desc); }
          if (!eq.length && !lo && !hi && !deliversOrder) continue;
          const absorbed = conj.filter((c) => used.has(c)), resid = conj.filter((c) => !used.has(c));
          const matched = Math.max(s.rows * absorbed.reduce((a, c) => a * this.sel(c), 1), s.rows ? 0.05 : 0);
          const fullUnique = ix.unique && eq.length === ix.cols.length && !eq.some((q) => q.nullEq);
          const m2 = fullUnique ? Math.min(matched, 1) : matched;
          let cost = COST.descent + m2 * COST.idx + Math.min(m2, s.pages) * COST.rand + m2 * COST.tuple + m2 * resid.length * COST.op;
          let eff = cost;
          if (wantsOrder) { if (deliversOrder) { const outRows = Math.max(s.rows * totalSel, 1); const frac = want.limit ? Math.min(1, want.limit / outRows) : 1; eff = COST.descent + (cost - COST.descent) * frac; cost = eff; } else eff = cost + sortCost(Math.max(s.rows * totalSel, 1)); }
          if (eff < bestEff) {
            bestEff = eff;
            const order = ix.cols.slice(eq.length).map((ci) => ({ id: scan.cols[ci].id, desc: false }));
            best = { op: 'IndexScan', table: scan.table, rel: scan.rel, rid: scan.rid, cols: scan.cols, index: ix.name, eq, lo: lo ? { e: lo.e, incl: lo.incl } : null, hi: hi ? { e: hi.e, incl: hi.incl } : null, desc: false, filter: resid.length ? andAll(resid) : null, order, withRid: scan.withRid,
              est: Math.max(s.rows * totalSel, s.rows ? 0.05 : 0), scanRows: m2, cost, startup: COST.descent, unique: fullUnique, seqCost: scan.cost, indexColNames: ix.def.cols.map((c) => c.name) };
            if (fullUnique) best.est = Math.min(best.est, 1);
          }
        }
      }
      return best;
    }

    // ---------------------------------------------------------------- joins
    optLeft(node, conj) {
      const L = idSet(node.l), R = idSet(node.r), above = [], leftC = [], toInner = [];
      for (const c of conj) {
        const ids = colIds(c);
        if (subsetOf(ids, L) || !intersects(ids, R)) leftC.push(c);
        else if (subsetOf(ids, R) && this.nullRejecting(c, R)) toInner.push(c);
        else above.push(c);
      }
      if (toInner.length) { // WHERE rejects NULL-extended rows: the outer join is really an inner join
        const inner = Object.assign({}, node, { kind: 'inner' });
        return this.wrap(this.optCluster(inner, leftC.concat(toInner)), above);
      }
      const onC = node.cond ? conjuncts(node.cond) : [], rightC = [], joinC = [];
      for (const c of onC) { const ids = colIds(c); if (subsetOf(ids, R) || !intersects(ids, L)) rightC.push(c); else joinC.push(c); }
      if (rightC.some(isFalse)) { rightC.length = 0; rightC.push(C(false, 'bool')); }
      const lp = this.pushInto(node.l, leftC);
      const rp = this.pushInto(node.r, rightC);
      const base = node.r.op === 'Scan' ? { scan: node.r, singles: rightC } : null;
      const j = this.makeJoin({ plan: lp, cost: lp.cost, rows: lp.est }, { plan: rp, cost: rp.cost, rows: rp.est }, joinC, null, 'left', base);
      return this.wrap(j.plan, above);
    }
    /** does c evaluate to NULL/false whenever every column in `set` is NULL? (so it rejects null-extended rows) */
    nullRejecting(c, set) {
      switch (c.k) {
        case 'bin': if (c.op === 'and') return this.nullRejecting(c.l, set) || this.nullRejecting(c.r, set); if (c.op === 'or') return this.nullRejecting(c.l, set) && this.nullRejecting(c.r, set);
          if (['=', '<>', '<', '<=', '>', '>='].includes(c.op)) return this.strictIn(c.l, set) || this.strictIn(c.r, set); return false;
        case 'like': return this.strictIn(c.e, set) || this.strictIn(c.pat, set);
        case 'in': return !c.neg && this.strictIn(c.e, set);
        case 'isnull': return c.neg && this.strictIn(c.e, set);
      }
      return false;
    }
    strictIn(e, set) { // e is NULL when its columns of `set` are NULL
      if (e.k === 'col') return set.has(e.id);
      if (e.k === 'bin' && ['+', '-', '*', '/', '%', '||'].includes(e.op)) return this.strictIn(e.l, set) || this.strictIn(e.r, set);
      if (e.k === 'un' && e.op === 'neg') return this.strictIn(e.e, set);
      if (e.k === 'cast') return this.strictIn(e.e, set);
      return false;
    }
    optCluster(node, extra) {
      const rels = [], preds = [];
      const flat = (n) => { if (n.op === 'Join' && (n.kind === 'inner' || n.kind === 'cross')) { flat(n.l); flat(n.r); if (n.cond) preds.push(...conjuncts(n.cond)); } else rels.push(n); };
      flat(node); preds.push(...extra);
      if (preds.some(isFalse)) return this.empty(node);
      const sets = rels.map(idSet), singles = rels.map(() => []), joins = [];
      for (const p of preds) {
        if (isTrue(p)) continue;
        const ids = colIds(p); let mask = 0; sets.forEach((s, i) => { if (intersects(ids, s)) mask |= 1 << i; });
        if (popcount(mask) === 0) singles[0].push(p); else if (popcount(mask) === 1) singles[Math.log2(mask)].push(p); else joins.push({ e: p, mask, ids });
      }
      const rplans = rels.map((r, i) => this.pushInto(r, singles[i]));
      const bases = rels.map((r, i) => r.op === 'Scan' ? { scan: r, singles: singles[i] } : null);
      if (rplans.length === 1) return rplans[0];
      let res;
      if (this.o.reorder && rplans.length <= 10) res = this.dp(rplans, joins, bases);
      else res = this.greedy(rplans, joins, bases);
      return res.plan;
    }
    joinSel(j) {
      const e = j.e;
      if (e.k === 'bin' && e.op === '=') {
        const a = e.l.k === 'col' ? this.ndv(e.l.id) : Math.max(5, 0), b = e.r.k === 'col' ? this.ndv(e.r.id) : 0;
        return Stats.clamp(1 / Math.max(a, b, 1));
      }
      return this.sel(e);
    }
    rowsFor(mask, rplans, joins, cache) {
      let r = cache.get(mask); if (r !== undefined) return r;
      r = 1; rplans.forEach((p, i) => { if (mask & (1 << i)) r *= Math.max(p.est, 1e-3); });
      for (const j of joins) if ((j.mask & mask) === j.mask) r *= this.joinSel(j);
      r = Math.max(r, 1e-3); cache.set(mask, r); return r;
    }
    dp(rplans, joins, bases) {
      const n = rplans.length, best = new Array(1 << n), rcache = new Map();
      for (let i = 0; i < n; i++) best[1 << i] = { plan: rplans[i], cost: rplans[i].cost, rows: rplans[i].est, mask: 1 << i };
      const masks = []; for (let m = 1; m < (1 << n); m++) if (popcount(m) >= 2) masks.push(m);
      masks.sort((a, b) => popcount(a) - popcount(b));
      for (const mask of masks) {
        const outRows = this.rowsFor(mask, rplans, joins, rcache); let bm = null;
        for (let pass = 0; pass < 2 && !bm; pass++) {
          for (let sub = (mask - 1) & mask; sub > 0; sub = (sub - 1) & mask) {
            const other = mask ^ sub; if (!best[sub] || !best[other]) continue;
            const preds = joins.filter((j) => (j.mask & mask) === j.mask && (j.mask & sub) !== j.mask && (j.mask & other) !== j.mask);
            if (pass === 0 && !preds.length) continue;
            const bi = popcount(other) === 1 ? Math.log2(other) : -1;
            const cand = this.makeJoin(best[sub], best[other], preds.map((p) => p.e), outRows, 'inner', bi >= 0 ? bases[bi] : null);
            cand.mask = mask; if (!bm || cand.cost < bm.cost) bm = cand;
          }
        }
        best[mask] = bm;
      }
      return best[(1 << n) - 1];
    }
    greedy(rplans, joins, bases) {
      const n = rplans.length, rcache = new Map(); let cur = null, curMask = 0;
      const start = rplans.map((p, i) => [p.est, i]).sort((a, b) => a[0] - b[0])[0][1];
      cur = { plan: rplans[start], cost: rplans[start].cost, rows: rplans[start].est, mask: 1 << start }; curMask = 1 << start;
      while (curMask !== (1 << n) - 1) {
        let bestC = null;
        for (let i = 0; i < n; i++) {
          if (curMask & (1 << i)) continue; const m2 = curMask | (1 << i);
          const preds = joins.filter((j) => (j.mask & m2) === j.mask && (j.mask & curMask) !== j.mask && (j.mask & (1 << i)) !== j.mask);
          const outRows = this.rowsFor(m2, rplans, joins, rcache);
          const cand = this.makeJoin(cur, { plan: rplans[i], cost: rplans[i].cost, rows: rplans[i].est, mask: 1 << i }, preds.map((p) => p.e), outRows, 'inner', bases[i]);
          cand.penalty = preds.length ? 0 : 1e9; cand.mask = m2;
          if (!bestC || cand.cost + cand.penalty < bestC.cost + bestC.penalty) bestC = cand;
        }
        cur = bestC; curMask = bestC.mask;
      }
      return cur;
    }
    /** order of rows delivered by a plan: [{id, desc}] or null */
    orderOf(p) {
      switch (p.op) {
        case 'IndexScan': return p.order ? p.order.map((o) => ({ id: o.id, desc: p.desc })) : null;
        case 'Filter': case 'Limit': case 'Distinct': return this.orderOf(p.child);
        case 'Project': { const o = this.orderOf(p.child); if (!o) return null; const keep = []; const pass = new Set(p.exprs.filter((x) => x.expr.k === 'col' && x.expr.id === x.id).map((x) => x.id)); for (const e of o) { if (!pass.has(e.id)) break; keep.push(e); } return keep.length ? keep : null; }
        case 'Join': return (p.algo === 'hash' && p.build === 'l' && p.kind !== 'left') ? null : (p.algo === 'merge' ? null : this.orderOf(p.l));
      }
      return null;
    }
    flip(p) { switch (p.op) { case 'IndexScan': p.desc = !p.desc; break; case 'Join': this.flip(p.l); break; default: if (p.child) this.flip(p.child); } }
    tryElideSort(n) {
      const ord = this.orderOf(n.child); if (!ord) return null;
      const ks = n.keys; if (ks.length > ord.length || ks.some((k) => k.e.k !== 'col')) return null;
      const dir = ks[0].desc; if (ks.some((k) => k.desc !== dir)) return null;
      for (let i = 0; i < ks.length; i++) { if (ks[i].e.id !== ord[i].id) return null; if (ks[i].nulls && ks[i].nulls !== (dir ? 'last' : 'first')) return null; }
      const want = dir; if (want !== ord[0].desc) this.flip(n.child);
      n.child.elidedSort = true; return n.child;
    }
    ordered(plan, keys) { // is the plan already sorted ascending on these key expressions?
      const o = this.orderOf(plan); if (!o || o.length < keys.length) return false;
      return keys.every((k, i) => k.k === 'col' && k.id === o[i].id && !o[i].desc);
    }
    /**
     * Cheapest way to join L and R (each {plan, cost, rows}) under the join predicates preds. kind is 'inner' or 'left'.
     * base: { scan, singles } when R is a single base table (enables the index nested loop).
     */
    makeJoin(L, R, preds, outRows, kind, base) {
      const Lids = idSet(L.plan), Rids = idSet(R.plan);
      const equi = [], resid = [];
      for (const p of preds) {
        let done = false;
        if (p.k === 'bin' && p.op === '=') {
          const a = colIds(p.l), b = colIds(p.r);
          if (a.size && b.size && subsetOf(a, Lids) && subsetOf(b, Rids)) { equi.push({ l: p.l, r: p.r, e: p }); done = true; }
          else if (a.size && b.size && subsetOf(a, Rids) && subsetOf(b, Lids)) { equi.push({ l: p.r, r: p.l, e: p }); done = true; }
        }
        if (!done) resid.push(p);
      }
      if (outRows === null || outRows === undefined) {
        let sel = 1; for (const p of preds) sel *= this.joinSel({ e: p });
        outRows = Math.max(L.rows * R.rows * sel, 1e-3);
        if (kind === 'left') outRows = Math.max(outRows, L.rows);
      } else if (kind === 'left') outRows = Math.max(outRows, L.rows);
      const cols = L.plan.cols.concat(R.plan.cols); const force = this.o.join;
      const cands = [];
      const add = (algo, cost, startup, props) => cands.push(Object.assign({ algo, cost, startup }, props));
      const lrows = Math.max(L.rows, 0), rrows = Math.max(R.rows, 0);
      const outCost = outRows * COST.tuple;
      // nested loop (right side materialised once)
      add('nl', L.cost + R.cost + lrows * rrows * COST.op * Math.max(preds.length, 0.2) + outCost, L.plan.startup + R.cost, { cond: preds });
      if (equi.length) {
        const keyRes = equi.length === preds.length ? [] : resid;
        const spill = (b, p) => b > COST.memRows ? (b + p) * COST.spill : 0;
        add('hash', L.cost + R.cost + rrows * COST.hashBuild + lrows * COST.hashProbe + spill(rrows, lrows) + outCost, R.cost + L.plan.startup, { build: 'r', cond: resid });
        if (kind === 'inner') add('hash', L.cost + R.cost + lrows * COST.hashBuild + rrows * COST.hashProbe + spill(lrows, rrows) + outCost, L.cost + R.plan.startup, { build: 'l', cond: resid });
        const lk = equi.map((q) => q.l), rk = equi.map((q) => q.r);
        const ls = this.ordered(L.plan, lk) ? 0 : sortCost(lrows), rs = this.ordered(R.plan, rk) ? 0 : sortCost(rrows);
        add('merge', L.cost + R.cost + ls + rs + (lrows + rrows) * COST.op * 2 + outCost, L.cost + R.cost + ls + rs, { cond: resid, lsort: ls > 0, rsort: rs > 0 });
      }
      if (base && equi.length && base.scan) {
        const table = this.db.table(base.scan.table), st = this.stats(base.scan.table);
        for (const ix of table.indexes) {
          const eq = []; const used = new Set();
          for (let k = 0; k < ix.cols.length; k++) {
            const cid = base.scan.cols[ix.cols[k]].id; const q = equi.find((x) => !used.has(x) && x.r.k === 'col' && x.r.id === cid); if (!q) break; used.add(q); eq.push({ e: q.l });
          }
          if (!eq.length) continue;
          const unique = ix.unique && eq.length === ix.cols.length;
          let perProbe = unique ? 1 : st.rows * eq.reduce((a, q, k) => a * (1 / this.ndv(base.scan.cols[ix.cols[k]].id)), 1);
          const singlesSel = base.singles.reduce((a, c) => a * this.sel(c), 1);
          const fetched = lrows * perProbe;
          const cost = L.cost + lrows * COST.descent + fetched * COST.idx + Math.min(fetched, st.pages) * COST.rand + fetched * (COST.tuple + base.singles.length * COST.op) + outCost;
          const rest = equi.filter((q) => !used.has(q)).map((q) => q.e).concat(resid);
          add('inl', cost, L.plan.startup, { index: ix.name, eq, cond: rest, perProbe, singlesSel });
        }
      }
      let pick = null;
      const forced = force && force !== 'auto' ? cands.filter((c) => c.algo === force) : [];
      const pool = forced.length ? forced : cands;
      for (const c of pool) if (!pick || c.cost < pick.cost) pick = c;
      return this.buildJoin(pick, L, R, kind, equi, cols, outRows, base);
    }
    buildJoin(c, L, R, kind, equi, cols, outRows, base) {
      let l = L.plan, r = R.plan;
      const node = { op: 'Join', kind, algo: c.algo, cols, est: outRows, cost: c.cost, startup: c.startup };
      if (c.algo === 'nl') { node.cond = andAll(c.cond); }
      else if (c.algo === 'hash') { node.lkeys = equi.map((q) => q.l); node.rkeys = equi.map((q) => q.r); node.build = c.build; node.cond = andAll(c.cond); }
      else if (c.algo === 'merge') {
        const lk = equi.map((q) => q.l), rk = equi.map((q) => q.r);
        const mkSort = (p, keys) => this.annotate({ op: 'Sort', keys: keys.map((k) => ({ e: k, desc: false })), child: p, cols: p.cols });
        if (c.lsort) l = mkSort(l, lk); if (c.rsort) r = mkSort(r, rk);
        node.lkeys = lk; node.rkeys = rk; node.cond = andAll(c.cond);
      } else if (c.algo === 'inl') {
        const scan = base.scan, table = this.db.table(scan.table), ix = table.indexes.find((x) => x.name === c.index);
        r = { op: 'IndexScan', table: scan.table, rel: scan.rel, rid: scan.rid, cols: scan.cols, index: ix.name, eq: c.eq, lo: null, hi: null, desc: false, filter: base.singles.length ? andAll(base.singles) : null, order: ix.def.cols.slice(c.eq.length).map((_, k) => ({ id: scan.cols[ix.cols[c.eq.length + k]].id, desc: false })), withRid: scan.withRid, indexColNames: ix.def.cols.map((c) => c.name),
          est: Math.max(c.perProbe * c.singlesSel, 0.01), scanRows: c.perProbe, cost: COST.descent + c.perProbe * (COST.idx + COST.tuple) , startup: COST.descent, param: true };
        node.cond = andAll(c.cond);
      }
      node.l = l; node.r = r;
      return { plan: node, cost: c.cost, rows: outRows, startup: c.startup };
    }
  }

  function optimize(db, plan, opts) { return new Optimizer(db, opts).run(plan); }
  return { Optimizer, optimize, COST };
});
