/* TABULA - binder.js : AST -> bound expressions and a logical plan. Resolves names, checks types, expands *, builds the aggregate and
 * window stages, plans CTEs and subqueries, and folds constants. Errors are SqlError with the line/col of the offending token.
 *
 * Plan nodes are plain objects { op, cols:[{id,name,rel,type,hidden}], ... }. Columns are identified by unique ids ("alias.col"), never by
 * position, so the optimiser can reorder joins and push predicates freely; positions are resolved when the executor compiles a plan.
 * Bound expressions: const, col, un, bin, isnull, is, istrue, like, in, insub, exists, scalar, case, fn, cast.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./lexer.js'), require('./values.js'), require('./parser.js'));
  else { root.Tabula = root.Tabula || {}; root.Tabula.binder = factory(root.Tabula.lexer, root.Tabula.values, root.Tabula.parser); }
})(typeof window !== 'undefined' ? window : globalThis, function (Lexer, V, Parser) {
  'use strict';
  const { SqlError } = Lexer;
  const bindErr = (msg, n, kind) => new SqlError(msg, n && n.line || 0, n && n.col || 0, kind || 'bind');

  // ------------------------------------------------------------------ expression helpers (shared with the optimiser)
  const C = (v, type) => ({ k: 'const', v, type: type || (v === null ? 'null' : typeof v === 'string' ? 'text' : typeof v === 'boolean' ? 'bool' : Number.isInteger(v) ? 'int' : 'real') });
  const TRUE = C(true, 'bool'), FALSE = C(false, 'bool'), NULLC = C(null, 'null');
  const isConst = (e) => e.k === 'const';
  /** canonical text of a bound expression (structural equality) */
  function exprKey(e) {
    switch (e.k) {
      case 'const': return e.v === null ? 'NULL' : typeof e.v === 'string' ? JSON.stringify(e.v) : (e.type === 'real' ? 'r' : '') + String(e.v);
      case 'col': return '$' + e.id;
      case 'un': return `(${e.op} ${exprKey(e.e)})`;
      case 'bin': return `(${exprKey(e.l)} ${e.op} ${exprKey(e.r)})`;
      case 'isnull': return `(${exprKey(e.e)} isnull${e.neg ? '!' : ''})`;
      case 'is': return `(${exprKey(e.l)} is${e.neg ? 'not' : ''} ${exprKey(e.r)})`;
      case 'istrue': return `(${exprKey(e.e)} is${e.neg ? 'not' : ''} ${e.val})`;
      case 'like': return `(${exprKey(e.e)} ${e.neg ? 'not ' : ''}${e.glob ? 'glob' : 'like'} ${exprKey(e.pat)}${e.esc ? ' esc ' + exprKey(e.esc) : ''})`;
      case 'in': return `(${exprKey(e.e)} ${e.neg ? 'not ' : ''}in [${e.list.map(exprKey).join(',')}])`;
      case 'insub': return `(${exprKey(e.e)} ${e.neg ? 'not ' : ''}in #${e.sub.id})`;
      case 'exists': return `(${e.neg ? 'not ' : ''}exists #${e.sub.id})`;
      case 'scalar': return `(#${e.sub.id})`;
      case 'case': return `(case ${e.operand ? exprKey(e.operand) : ''} ${e.whens.map((w) => exprKey(w.w) + '=>' + exprKey(w.t)).join(';')} else ${e.else ? exprKey(e.else) : ''})`;
      case 'fn': return `${e.name}(${e.distinct ? 'distinct ' : ''}${e.star ? '*' : e.args.map(exprKey).join(',')})`;
      case 'cast': return `(cast ${exprKey(e.e)} ${e.type})`;
    }
    return '?' + e.k;
  }
  /** child expressions (not descending into subquery plans) */
  function children(e) {
    switch (e.k) {
      case 'un': case 'isnull': case 'istrue': case 'cast': return [e.e];
      case 'bin': return [e.l, e.r]; case 'is': return [e.l, e.r];
      case 'like': return e.esc ? [e.e, e.pat, e.esc] : [e.e, e.pat];
      case 'in': return [e.e, ...e.list]; case 'insub': return [e.e];
      case 'case': { const o = e.operand ? [e.operand] : []; for (const w of e.whens) o.push(w.w, w.t); if (e.else) o.push(e.else); return o; }
      case 'fn': return e.args;
    }
    return [];
  }
  function mapExpr(e, f) { // rebuild with children transformed by f
    const g = (x) => x && f(x);
    switch (e.k) {
      case 'un': case 'isnull': case 'istrue': case 'cast': return Object.assign({}, e, { e: g(e.e) });
      case 'bin': case 'is': return Object.assign({}, e, { l: g(e.l), r: g(e.r) });
      case 'like': return Object.assign({}, e, { e: g(e.e), pat: g(e.pat), esc: g(e.esc) });
      case 'in': return Object.assign({}, e, { e: g(e.e), list: e.list.map(g) });
      case 'insub': return Object.assign({}, e, { e: g(e.e) });
      case 'case': return Object.assign({}, e, { operand: g(e.operand), whens: e.whens.map((w) => ({ w: g(w.w), t: g(w.t) })), else: g(e.else) });
      case 'fn': return Object.assign({}, e, { args: e.args.map(g) });
    }
    return e;
  }
  /** set of column ids referenced (subquery bodies contribute their outer references through sub.outerIds) */
  function colIds(e, out) {
    out = out || new Set();
    if (e.k === 'col') out.add(e.id);
    else if ((e.k === 'insub' || e.k === 'exists' || e.k === 'scalar') && e.sub.outerIds) for (const id of e.sub.outerIds) out.add(id);
    if (e.k === 'insub') colIds(e.e, out);
    else for (const c of children(e)) colIds(c, out);
    return out;
  }
  const hasSub = (e) => e.k === 'insub' || e.k === 'exists' || e.k === 'scalar' || children(e).some(hasSub);
  const conjuncts = (e, out) => { out = out || []; if (e.k === 'bin' && e.op === 'and') { conjuncts(e.l, out); conjuncts(e.r, out); } else out.push(e); return out; };
  const andAll = (list) => list.length ? list.reduce((a, b) => ({ k: 'bin', op: 'and', l: a, r: b, type: 'bool' })) : null;

  // ------------------------------------------------------------------ the binder
  let subCounter = 0;
  class Binder {
    /** db: the Database (catalog access); opts: { fold:true } */
    constructor(db, opts) { this.db = db; this.opts = opts || {}; this.relCount = new Map(); this.idn = 0; this.cteId = 0; }
    newId(p) { return p + (++this.idn); }
    relId(alias) { const n = (this.relCount.get(alias) || 0) + 1; this.relCount.set(alias, n); return n === 1 ? alias : alias + '_' + n; }

    // ---------------------------------------------------------------- queries
    /** returns { plan, cols } ; scope is the enclosing scope (for correlated subqueries), ctes the visible CTE map */
    bindQuery(q, scope, ctes) {
      ctes = new Map(ctes || []);
      if (q.with) {
        for (const c of q.with.ctes) {
          const entry = { name: c.name, id: ++this.cteId, query: c.query, colNames: c.cols, recursive: false, plan: null, def: c };
          ctes.set(c.name, entry);
          const isRec = q.with.recursive && this.refersTo(c.query, c.name);
          if (isRec) this.bindRecursiveCte(entry, scope, ctes); else this.bindCte(entry, scope, ctes);
        }
      }
      const body = q.body;
      if (body.k === 'core') return this.bindCore(body, q, scope, ctes);
      if (body.k === 'paren') {
        const inner = this.bindQuery(body.query, scope, ctes);
        if (!q.orderBy && q.limit == null && q.offset == null) return inner;
        return this.finishCompound(inner, q, scope, ctes);
      }
      const res = this.bindBody(body, scope, ctes);
      return this.finishCompound(res, q, scope, ctes);
    }
    bindCte(entry, scope, ctes) {
      const visible = new Map(ctes); visible.delete(entry.name); // a non-recursive CTE cannot see itself
      const r = this.bindQuery(entry.query, scope, visible);
      const names = this.cteNames(entry, r.cols);
      entry.plan = r.plan; entry.cols = r.cols.map((c, i) => ({ name: names[i], type: c.type, srcId: c.id }));
    }
    cteNames(entry, cols) {
      if (entry.colNames) { if (entry.colNames.length !== cols.length) throw bindErr(`CTE ${entry.name} has ${cols.length} columns but ${entry.colNames.length} names were given`, entry.def); return entry.colNames; }
      return cols.map((c) => c.name);
    }
    bindRecursiveCte(entry, scope, ctes) {
      const q = entry.query, body = q.body;
      if (body.k !== 'setop' || (body.op !== 'union') || body.l.k === 'setop') throw bindErr(`recursive CTE ${entry.name} must be "anchor UNION [ALL] recursive-part"`, entry.def);
      const anchorQ = { k: 'select', with: null, body: body.l, orderBy: null, limit: null, offset: null, line: body.line, col: body.col };
      const anchor = this.bindQuery(anchorQ, scope, new Map([...ctes].filter(([k]) => k !== entry.name)));
      const names = this.cteNames(entry, anchor.cols);
      entry.recursive = true; entry.cols = anchor.cols.map((c, i) => ({ name: names[i], type: c.type, srcId: c.id }));
      entry.work = { id: entry.id };
      const recQ = { k: 'select', with: null, body: body.r, orderBy: null, limit: null, offset: null, line: body.line, col: body.col };
      const rec = this.bindQuery(recQ, scope, ctes);
      if (rec.cols.length !== anchor.cols.length) throw bindErr(`recursive CTE ${entry.name}: the recursive part returns ${rec.cols.length} columns, the anchor ${anchor.cols.length}`, entry.def);
      const outCols = entry.cols.map((c, i) => ({ id: this.newId('r'), name: c.name, rel: entry.name, type: V.unifyTypes(c.type, rec.cols[i].type) }));
      entry.plan = { op: 'RecursiveCte', cteId: entry.id, all: body.all, anchor: anchor.plan, anchorCols: anchor.cols.map((c) => c.id), recursive: rec.plan, recCols: rec.cols.map((c) => c.id), cols: outCols };
      entry.cols = outCols.map((c) => ({ name: c.name, type: c.type, srcId: c.id }));
    }
    refersTo(q, name) {
      let found = false;
      const walkQ = (qq) => {
        if (!qq || found) return; if (qq.with) qq.with.ctes.forEach((c) => walkQ(c.query));
        walkBody(qq.body);
      };
      const walkBody = (b) => {
        if (!b || found) return;
        if (b.k === 'setop') { walkBody(b.l); walkBody(b.r); } else if (b.k === 'paren') walkQ(b.query);
        else if (b.k === 'core') { if (b.from) walkFrom(b.from); }
      };
      const walkFrom = (f) => { if (f.k === 'table') { if (f.name === name) found = true; } else if (f.k === 'join') { walkFrom(f.l); walkFrom(f.r); } else if (f.k === 'subq') walkQ(f.query); };
      walkQ(q); return found;
    }
    /** set operations: both sides bound as queries, columns matched by position */
    bindBody(b, scope, ctes) {
      if (b.k === 'values') return this.bindValues(b, scope, ctes);
      if (b.k === 'core') return this.bindCore(b, { orderBy: null, limit: null, offset: null }, scope, ctes);
      if (b.k === 'paren') return this.bindQuery(b.query, scope, ctes);
      const l = this.bindBody(b.l, scope, ctes), r = this.bindBody(b.r, scope, ctes);
      if (l.cols.length !== r.cols.length) throw bindErr(`SELECTs to the left and right of ${b.op.toUpperCase()} do not have the same number of result columns (${l.cols.length} vs ${r.cols.length})`, b);
      if (b.all && b.op !== 'union') throw bindErr(`${b.op.toUpperCase()} ALL is not supported`, b);
      const cols = l.cols.map((c, i) => {
        const t = V.unifyTypes(c.type, r.cols[i].type);
        if (t === 'any' && c.type !== 'any' && r.cols[i].type !== 'any') throw bindErr(`column ${i + 1} of ${b.op.toUpperCase()} mixes ${V.typeName(c.type)} and ${V.typeName(r.cols[i].type)}`, b, 'type');
        return { id: this.newId('s'), name: c.name, rel: null, type: t };
      });
      return { plan: { op: 'SetOp', setop: b.op, all: !!b.all, l: l.plan, r: r.plan, lids: l.cols.map((c) => c.id), rids: r.cols.map((c) => c.id), cols }, cols };
    }
    bindValues(b, scope, ctes) {
      const ctx = { scope: new Scope(scope), ctes };
      const rows = b.rows.map((row) => row.map((e) => this.bindExpr(e, ctx)));
      const n = rows[0].length; for (const r of rows) if (r.length !== n) throw bindErr('all VALUES rows must have the same number of terms', b);
      const cols = []; for (let i = 0; i < n; i++) cols.push({ id: this.newId('v'), name: 'column' + (i + 1), rel: null, type: rows.reduce((t, r) => V.unifyTypes(t, r[i].type), 'null') });
      return { plan: { op: 'Values', rows, cols }, cols };
    }
    finishCompound(res, q, scope, ctes) {
      let { plan, cols } = res;
      if (q.orderBy) {
        const keys = q.orderBy.map((o) => {
          let idx = -1;
          if (o.e.k === 'num' && o.e.isInt) { idx = o.e.v - 1; if (idx < 0 || idx >= cols.length) throw bindErr(`ORDER BY position ${o.e.v} is out of range (1..${cols.length})`, o.e); }
          else if (o.e.k === 'col' && !o.e.table) { idx = cols.findIndex((c) => c.name.toLowerCase() === o.e.name); if (idx < 0) throw bindErr(`ORDER BY term "${o.e.name}" does not match any result column`, o.e); }
          else throw bindErr('ORDER BY on a compound query must use a column name or position', o.e);
          return { e: { k: 'col', id: cols[idx].id, type: cols[idx].type }, desc: o.desc, nulls: o.nulls };
        });
        plan = { op: 'Sort', keys, child: plan, cols };
      }
      if (q.limit != null || q.offset != null) plan = this.mkLimit(plan, q, scope, ctes);
      return { plan, cols };
    }
    mkLimit(plan, q, scope, ctes) {
      const ctx = { scope: new Scope(scope), ctes };
      const bindN = (e, what) => { const b = this.bindExpr(e, ctx); if (!isConst(b) && colIds(b).size) throw bindErr(`${what} must be a constant expression`, e); if (b.type !== 'int' && b.type !== 'null' && b.type !== 'any') throw bindErr(`${what} must be an integer`, e, 'type'); return b; };
      return { op: 'Limit', limit: q.limit != null ? bindN(q.limit, 'LIMIT') : null, offset: q.offset != null ? bindN(q.offset, 'OFFSET') : null, child: plan, cols: plan.cols };
    }

    // ---------------------------------------------------------------- SELECT core
    bindCore(core, q, outerScope, ctes) {
      const scope = new Scope(outerScope);
      let plan;
      if (core.from) plan = this.bindFrom(core.from, scope, ctes); else plan = { op: 'OneRow', cols: [] };
      const ctx = { scope, ctes, agg: null, win: { funcs: [], keys: new Map() } };
      // expand select items
      const items = [];
      for (const it of core.items) {
        if (it.star) {
          const rels = it.table ? scope.rels.filter((r) => r.alias === it.table) : scope.rels;
          if (it.table && !rels.length) throw bindErr(`no such table: ${it.table}`, it);
          if (!rels.length) throw bindErr('SELECT * with no FROM clause', it);
          for (const r of rels) for (const c of r.cols) if (!c.hidden && !c.using) items.push({ pre: { k: 'col', id: c.id, type: c.type }, name: c.name, line: it.line, col: it.col });
        } else items.push({ ast: it.expr, alias: it.alias, text: it.text, line: it.line, col: it.col });
      }
      if (core.where) {
        if (this.hasAggAst(core.where)) throw bindErr('aggregate functions are not allowed in WHERE', core.where);
        const w = this.bindExpr(core.where, Object.assign({}, ctx, { win: null })); this.needBool(w, core.where);
        if (!(isConst(w) && w.v === true)) plan = { op: 'Filter', pred: w, child: plan, cols: plan.cols };
      }
      const aggMode = !!core.groupBy || !!core.having || items.some((i) => i.ast && this.hasAggAst(i.ast)) || (q.orderBy && q.orderBy.some((o) => this.hasAggAst(o.e)));
      if (aggMode) {
        const groups = (core.groupBy || []).map((g) => {
          let ge = g; // GROUP BY 1 / alias
          if (g.k === 'num' && g.isInt) { const it = items[g.v - 1]; if (!it) throw bindErr(`GROUP BY position ${g.v} is out of range`, g); if (!it.ast) return it.pre; ge = it.ast; }
          else if (g.k === 'col' && !g.table && !scope.has(g.name)) { const it = items.find((i) => i.alias === g.name); if (it && it.ast) ge = it.ast; }
          if (this.hasAggAst(ge)) throw bindErr('aggregate functions are not allowed in GROUP BY', g);
          return this.bindExpr(ge, ctx);
        });
        ctx.agg = { groupKeys: new Map(), groupCols: [], aggs: [], aggKeys: new Map(), pre: Object.assign({}, ctx, { agg: null }) };
        for (const g of groups) {
          const key = exprKey(g); if (ctx.agg.groupKeys.has(key)) continue;
          const id = g.k === 'col' ? g.id : this.newId('g');
          const name = g.k === 'col' ? this.colName(g, scope) : 'group';
          ctx.agg.groupKeys.set(key, { id, type: g.type }); ctx.agg.groupCols.push({ expr: g, id, name, type: g.type });
        }
      }
      // select list (post-aggregation binding)
      const sel = items.map((it, i) => {
        if (it.pre) { const e = aggMode ? this.bindPost(it.pre, ctx, true) : it.pre; return { e, name: it.name, ast: null }; }
        const e = this.bindTop(it.ast, ctx);
        return { e, name: it.alias || (it.ast.k === 'col' ? it.ast.name : it.text || `column${i + 1}`), ast: it.ast };
      });
      let havingB = null;
      if (core.having) { havingB = this.bindTop(core.having, ctx); this.needBool(havingB, core.having); }
      // ORDER BY terms (bound before the stages are assembled so they can add aggregates / windows)
      const orderTerms = (q.orderBy || []).map((o) => {
        let e = null, idx = -1;
        if (o.e.k === 'num' && o.e.isInt) { idx = o.e.v - 1; if (idx < 0 || idx >= sel.length) throw bindErr(`ORDER BY position ${o.e.v} is out of range (1..${sel.length})`, o.e); }
        else if (o.e.k === 'col' && !o.e.table) { const al = items.findIndex((it) => it.alias === o.e.name); if (al >= 0) idx = al; }
        if (idx < 0) e = this.bindTop(o.e, ctx);
        return { idx, e, desc: o.desc, nulls: o.nulls, node: o.e };
      });
      // assemble stages
      if (aggMode) {
        const a = ctx.agg; const cols = [];
        for (const g of a.groupCols) cols.push({ id: g.id, name: g.name, rel: null, type: g.type });
        for (const x of a.aggs) cols.push({ id: x.id, name: x.name, rel: null, type: x.type });
        plan = { op: 'Aggregate', groups: a.groupCols.map((g) => ({ expr: g.expr, id: g.id })), aggs: a.aggs.map((x) => ({ fn: x.fn, args: x.args, star: x.star, distinct: x.distinct, id: x.id, type: x.type })), child: plan, cols };
        if (havingB) plan = { op: 'Filter', pred: havingB, child: plan, cols: plan.cols };
      }
      if (ctx.win && ctx.win.funcs.length) {
        const cols = plan.cols.concat(ctx.win.funcs.map((f) => ({ id: f.id, name: f.fn, rel: null, type: f.type })));
        plan = { op: 'Window', funcs: ctx.win.funcs, child: plan, cols };
      }
      // projection: visible select columns plus hidden ORDER BY terms
      const projExprs = [], used = new Set(); const outCols = [];
      const addProj = (e, name, hidden) => {
        let id = e.k === 'col' && !used.has(e.id) ? e.id : this.newId('p'); used.add(id);
        const col = { id, name, rel: null, type: e.type, hidden: !!hidden };
        projExprs.push({ expr: e, id }); outCols.push(col); return col;
      };
      sel.forEach((s) => addProj(s.e, s.name, false));
      const sortKeys = [];
      for (const t of orderTerms) {
        let col;
        if (t.idx >= 0) col = outCols[t.idx];
        else {
          const key = exprKey(t.e); const m = sel.findIndex((s) => exprKey(s.e) === key);
          if (m >= 0) col = outCols[m];
          else { if (core.distinct) throw bindErr('for SELECT DISTINCT, ORDER BY terms must appear in the select list', t.node); col = addProj(t.e, 'order', true); }
        }
        sortKeys.push({ e: { k: 'col', id: col.id, type: col.type }, desc: t.desc, nulls: t.nulls });
      }
      plan = { op: 'Project', exprs: projExprs, child: plan, cols: outCols };
      if (core.distinct) plan = { op: 'Distinct', child: plan, cols: plan.cols };
      if (sortKeys.length) plan = { op: 'Sort', keys: sortKeys, child: plan, cols: plan.cols };
      if (q.limit != null || q.offset != null) plan = this.mkLimit(plan, q, outerScope, ctes);
      const visible = outCols.filter((c) => !c.hidden);
      if (visible.length !== outCols.length) plan = { op: 'Project', exprs: visible.map((c) => ({ expr: { k: 'col', id: c.id, type: c.type }, id: c.id })), child: plan, cols: visible };
      return { plan, cols: visible };
    }
    colName(g, scope) { for (const r of scope.rels) for (const c of r.cols) if (c.id === g.id) return c.name; return 'col'; }
    hasAggAst(e) {
      if (!e || typeof e !== 'object') return false;
      if (e.k === 'fn' && !e.over && V.AGGS.has(e.name) && !(e.name === 'min' || e.name === 'max') ) return true;
      if (e.k === 'fn' && !e.over && (e.name === 'min' || e.name === 'max') && e.args.length === 1) return true;
      if (e.k === 'subq' || e.k === 'exists') return false;
      if (e.k === 'in' && e.query) return this.hasAggAst(e.e);
      for (const key of ['l', 'r', 'e', 'pat', 'esc', 'lo', 'hi', 'operand', 'else']) if (e[key] && this.hasAggAst(e[key])) return true;
      if (e.args && e.args.some((a) => this.hasAggAst(a))) return true;
      if (e.list && e.list.some((a) => this.hasAggAst(a))) return true;
      if (e.whens && e.whens.some((w) => this.hasAggAst(w.w) || this.hasAggAst(w.t))) return true;
      if (e.over && (e.over.partition.some((p) => this.hasAggAst(p)) || e.over.order.some((o) => this.hasAggAst(o.e)))) return true;
      return false;
    }
    needBool(e, node) { if (!(e.type === 'bool' || V.isNum(e.type) || e.type === 'null' || e.type === 'any')) throw bindErr(`a condition must be true or false, found ${V.typeName(e.type)}`, node, 'type'); }

    // ---------------------------------------------------------------- FROM
    bindFrom(f, scope, ctes) {
      if (f.k === 'table') {
        const cte = ctes.get(f.name), alias = f.alias || f.name, rid = this.relId(alias);
        if (cte) {
          const cols = cte.cols.map((c) => ({ id: rid + '.' + c.name, name: c.name, rel: alias, type: c.type }));
          scope.rels.push({ alias, cols });
          if (cte.recursive && !cte.plan) return { op: 'WorkScan', cteId: cte.id, cols };
          cte.refs = (cte.refs || 0) + 1;
          return { op: 'CteScan', cteId: cte.id, cte, rel: alias, cols };
        }
        const table = this.db.hasTable(f.name) ? this.db.table(f.name) : null;
        if (!table) throw bindErr(`no such table: ${f.name}`, f);
        const cols = table.cols.map((c) => ({ id: rid + '.' + c.name, name: c.name, rel: alias, type: c.type }));
        scope.rels.push({ alias, cols, table });
        return { op: 'Scan', table: table.name, rel: alias, rid, cols, tableRef: table };
      }
      if (f.k === 'subq') {
        const r = this.bindQuery(f.query, scope.parent, ctes); const alias = f.alias, rid = this.relId(alias);
        const cols = r.cols.map((c) => ({ id: rid + '.' + c.name, name: c.name, rel: alias, type: c.type }));
        scope.rels.push({ alias, cols });
        return { op: 'Project', derived: true, exprs: r.cols.map((c, i) => ({ expr: { k: 'col', id: c.id, type: c.type }, id: cols[i].id })), child: r.plan, cols };
      }
      // join
      const l = this.bindFrom(f.l, scope, ctes);
      const lRels = scope.rels.length;
      const r = this.bindFrom(f.r, scope, ctes);
      let type = f.type, a = l, b = r;
      let on = null;
      if (f.using) { // USING (c): ON l.c = r.c, the right copy is hidden from *
        const conds = f.using.map((name) => {
          const lc = this.findInRels(scope.rels.slice(0, lRels), name, f), rc = this.findInRels(scope.rels.slice(lRels), name, f);
          rc.using = true; const e = this.mkBin('=', { k: 'col', id: lc.id, type: lc.type }, { k: 'col', id: rc.id, type: rc.type }, f); return e;
        });
        on = andAll(conds);
      } else if (f.on) { on = this.bindExpr(f.on, { scope, ctes, agg: null, win: null }); this.needBool(on, f.on); }
      if (type === 'right') { type = 'left'; a = r; b = l; }
      let plan;
      if (type === 'cross') plan = { op: 'Join', kind: 'cross', cond: null, l: a, r: b, cols: a.cols.concat(b.cols) };
      else plan = { op: 'Join', kind: type, cond: on, l: a, r: b, cols: a.cols.concat(b.cols) };
      if (f.type === 'right') { // keep the textual column order: left table's columns first
        const cols = l.cols.concat(r.cols);
        plan = { op: 'Project', exprs: cols.map((c) => ({ expr: { k: 'col', id: c.id, type: c.type }, id: c.id })), child: plan, cols };
      }
      return plan;
    }
    findInRels(rels, name, node) {
      for (const r of rels) for (const c of r.cols) if (c.name === name && !c.using) return c;
      throw bindErr(`USING column "${name}" not found on both sides of the join`, node);
    }

    // ---------------------------------------------------------------- expressions
    /** bind in the current context; handles aggregate and window context by delegating to bindPost */
    bindTop(e, ctx) { return ctx.agg ? this.bindPost(e, ctx, false) : this.bindExpr(e, ctx); }
    /** binding in post-aggregation context: group keys and aggregates only */
    bindPost(e, ctx, isBound) {
      const agg = ctx.agg;
      if (isBound) { // an already-bound column (from *): must be a group key
        const g = agg.groupKeys.get(exprKey(e)); if (g) return { k: 'col', id: g.id, type: g.type };
        throw bindErr(`column ${e.id} must appear in the GROUP BY clause or be used in an aggregate function`, null);
      }
      if (e.k === 'fn' && e.over) return this.bindWindow(e, ctx);
      if (e.k === 'fn' && this.isAggCall(e)) return this.registerAgg(e, ctx);
      if (!this.hasAggAst(e) && !this.hasWinAst(e) && e.k !== 'subq' && e.k !== 'exists' && !(e.k === 'in' && e.query)) {
        const pre = this.bindExpr(e, agg.pre);
        const g = agg.groupKeys.get(exprKey(pre)); if (g) return { k: 'col', id: g.id, type: g.type };
        const ids = colIds(pre);
        if (!ids.size) return pre;
        if (pre.k === 'col') { if (pre.outer) return pre; throw bindErr(`column "${e.table ? e.table + '.' : ''}${e.name}" must appear in the GROUP BY clause or be used in an aggregate function`, e); }
        // composite expression over non-grouped columns: only fine if it is built from group keys; recurse by structure
      }
      switch (e.k) {
        case 'col': { const pre = this.bindExpr(e, agg.pre); if (pre.outer) return pre; throw bindErr(`column "${e.table ? e.table + '.' : ''}${e.name}" must appear in the GROUP BY clause or be used in an aggregate function`, e); }
        case 'num': case 'str': case 'null': case 'bool': return this.bindExpr(e, ctx);
        case 'subq': case 'exists': return this.bindExpr(e, Object.assign({}, ctx, { agg: null, postScope: true }));
        case 'in': if (e.query) return this.bindExpr(e, Object.assign({}, ctx, { agg: null })); break;
      }
      // generic: rewrite children through bindPost by building a shallow bound node with a custom recursion
      return this.bindExpr(e, Object.assign({}, ctx, { post: true }));
    }
    hasWinAst(e) {
      if (!e || typeof e !== 'object') return false; if (e.k === 'fn' && e.over) return true; if (e.k === 'subq' || e.k === 'exists') return false;
      for (const key of ['l', 'r', 'e', 'pat', 'esc', 'lo', 'hi', 'operand', 'else']) if (e[key] && this.hasWinAst(e[key])) return true;
      if (e.args && e.args.some((a) => this.hasWinAst(a))) return true; if (e.list && e.list.some((a) => this.hasWinAst(a))) return true;
      if (e.whens && e.whens.some((w) => this.hasWinAst(w.w) || this.hasWinAst(w.t))) return true; return false;
    }
    isAggCall(e) { return e.k === 'fn' && !e.over && V.AGGS.has(e.name) && (e.name !== 'min' && e.name !== 'max' || e.args.length === 1); }
    registerAgg(e, ctx) {
      const agg = ctx.agg, name = e.name;
      if (ctx.inAgg) throw bindErr('aggregate functions cannot be nested', e);
      const pre = Object.assign({}, agg.pre, { inAgg: true });
      if (e.star && name !== 'count') throw bindErr(`${name}(*) is not valid`, e);
      if (!e.star && e.args.length !== (name === 'group_concat' ? Math.min(Math.max(e.args.length, 1), 2) : 1)) throw bindErr(`${name}() takes exactly one argument`, e);
      const args = e.args.map((a) => this.bindExpr(a, pre));
      let type;
      const at = args.length ? args[0].type : 'int';
      switch (name) {
        case 'count': type = 'int'; break;
        case 'sum': if (!(V.isNum(at) || at === 'null' || at === 'any')) throw bindErr(`sum() needs a number, found ${V.typeName(at)}`, e, 'type'); type = at === 'real' ? 'real' : 'int'; break;
        case 'total': type = 'real'; break;
        case 'avg': if (!(V.isNum(at) || at === 'null' || at === 'any')) throw bindErr(`avg() needs a number, found ${V.typeName(at)}`, e, 'type'); type = 'real'; break;
        case 'min': case 'max': type = at === 'bool' ? 'int' : at; break;
        case 'group_concat': type = 'text'; break;
      }
      const key = `${name}${e.distinct ? ':d' : ''}(${e.star ? '*' : args.map(exprKey).join(',')})`;
      let a = agg.aggKeys.get(key);
      if (!a) { a = { id: this.newId('a'), fn: name, args, star: e.star, distinct: e.distinct, type, name: `${name}(${e.star ? '*' : (e.distinct ? 'distinct ' : '') + args.map((x) => x.k === 'col' ? x.id.split('.').pop() : '...').join(', ')})` }; agg.aggs.push(a); agg.aggKeys.set(key, a); }
      return { k: 'col', id: a.id, type: a.type };
    }
    bindWindow(e, ctx) {
      if (!ctx.win) throw bindErr(`window function ${e.name}() is only allowed in the SELECT list and ORDER BY`, e);
      const post = (x) => ctx.agg ? this.bindPost(x, ctx, false) : this.bindExpr(x, ctx);
      const name = e.name;
      const isAgg = V.AGGS.has(name) && name !== 'group_concat', isWin = V.WINDOWS.has(name);
      if (!isAgg && !isWin) throw bindErr(`${name}() cannot be used as a window function`, e);
      const args = e.args.map(post);
      const part = e.over.partition.map(post), order = e.over.order.map((o) => ({ e: post(o.e), desc: o.desc, nulls: o.nulls }));
      let type, at = args.length ? args[0].type : 'int';
      switch (name) {
        case 'row_number': case 'rank': case 'dense_rank': case 'ntile': case 'count': type = 'int'; break;
        case 'percent_rank': case 'cume_dist': case 'avg': case 'total': type = 'real'; break;
        case 'sum': type = at === 'real' ? 'real' : 'int'; break;
        default: type = at === 'bool' ? 'int' : at;
      }
      if (['lag', 'lead'].includes(name) && args.length < 1) throw bindErr(`${name}() needs an argument`, e);
      if (['row_number', 'rank', 'dense_rank'].includes(name) && !order.length && name !== 'row_number') throw bindErr(`${name}() needs ORDER BY in its OVER clause`, e);
      const frame = e.over.frame ? { unit: e.over.frame.unit, a: e.over.frame.a, b: e.over.frame.b } : null;
      const key = `${name}(${e.star ? '*' : args.map(exprKey).join(',')})|${part.map(exprKey).join(',')}|${order.map((o) => exprKey(o.e) + (o.desc ? 'd' : '')).join(',')}|${JSON.stringify(frame)}`;
      let f = ctx.win.keys.get(key);
      if (!f) { f = { id: this.newId('w'), fn: name, args, star: e.star, distinct: e.distinct, part, order, frame, type, isAgg }; ctx.win.funcs.push(f); ctx.win.keys.set(key, f); }
      return { k: 'col', id: f.id, type };
    }

    needNum(e, node, what) { if (!(V.isNum(e.type) || e.type === 'null' || e.type === 'any')) throw bindErr(`${what} needs numbers, found ${V.typeName(e.type)}`, node, 'type'); }
    mk(e) { return this.opts.fold === false ? e : this.fold(e); }
    fold(e) {
      switch (e.k) {
        case 'bin': {
          if (e.op === 'and') { if (isConst(e.l)) { if (e.l.v === false || (typeof e.l.v === 'number' && e.l.v === 0)) return FALSE; if (e.l.v === true) return e.r; } if (isConst(e.r)) { if (e.r.v === false) return FALSE; if (e.r.v === true) return e.l; } }
          if (e.op === 'or') { if (isConst(e.l)) { if (e.l.v === true) return TRUE; if (e.l.v === false) return e.r; } if (isConst(e.r)) { if (e.r.v === true) return TRUE; if (e.r.v === false) return e.l; } }
          break;
        }
        case 'un': if (e.op === 'not' && isConst(e.e) && typeof e.e.v === 'boolean') return e.e.v ? FALSE : TRUE; break;
      }
      if (children(e).length && children(e).every(isConst) && !hasSub(e) && e.k !== 'col') {
        try { const v = Binder.evalConst(e); return C(v, e.type === 'any' ? undefined : e.type); } catch (err) { if (err instanceof SqlError) throw err; return e; }
      }
      return e;
    }
    mkBin(op, l, r, node) {
      let type;
      if (op === 'and' || op === 'or') { this.needBool(l, node); this.needBool(r, node); type = 'bool'; }
      else if (['=', '<>', '<', '<=', '>', '>='].includes(op)) {
        const a = l.type, b = r.type;
        const ok = a === 'null' || b === 'null' || a === 'any' || b === 'any' || (V.isNum(a) && V.isNum(b)) || (a === 'text' && b === 'text');
        if (!ok) throw bindErr(`cannot compare ${V.typeName(a)} with ${V.typeName(b)} (${op})`, node, 'type');
        type = 'bool';
      } else if (op === '||') type = 'text';
      else { this.needNum(l, node, `operator ${op}`); this.needNum(r, node, `operator ${op}`); type = (l.type === 'real' || r.type === 'real') ? 'real' : (l.type === 'null' && r.type === 'null' ? 'null' : 'int'); if (l.type === 'any' || r.type === 'any') type = (l.type === 'real' || r.type === 'real') ? 'real' : 'any'; }
      return this.mk({ k: 'bin', op, l, r, type });
    }
    bindExpr(e, ctx) {
      const sub = (x) => ctx.post ? this.bindPost(x, Object.assign({}, ctx, { post: false }), false) : this.bindExpr(x, ctx);
      switch (e.k) {
        case 'num': return C(e.v, e.isInt ? 'int' : 'real');
        case 'str': return C(e.v, 'text');
        case 'null': return NULLC;
        case 'bool': return e.v ? TRUE : FALSE;
        case 'col': {
          const r = ctx.scope.resolve(e.table, e.name, e);
          return { k: 'col', id: r.col.id, type: r.col.type, outer: r.depth > 0 };
        }
        case 'un': {
          const x = sub(e.e);
          if (e.op === 'not') { this.needBool(x, e); return this.mk({ k: 'un', op: 'not', e: x, type: 'bool' }); }
          this.needNum(x, e, 'unary minus'); return this.mk({ k: 'un', op: 'neg', e: x, type: x.type === 'bool' ? 'int' : x.type });
        }
        case 'bin': return this.mkBin(e.op, sub(e.l), sub(e.r), e);
        case 'isnull': return this.mk({ k: 'isnull', e: sub(e.e), neg: e.neg, type: 'bool' });
        case 'istrue': return this.mk({ k: 'istrue', e: sub(e.e), val: e.val, neg: e.neg, type: 'bool' });
        case 'is': { const l = sub(e.l), r = sub(e.r); const ok = l.type === 'null' || r.type === 'null' || (V.isNum(l.type) && V.isNum(r.type)) || l.type === r.type || l.type === 'any' || r.type === 'any'; if (!ok) throw bindErr(`cannot compare ${V.typeName(l.type)} with ${V.typeName(r.type)}`, e, 'type'); return this.mk({ k: 'is', l, r, neg: e.neg, type: 'bool' }); }
        case 'like': {
          const x = sub(e.e), p = sub(e.pat), esc = e.esc ? sub(e.esc) : null;
          for (const [t, n] of [[x, e.e], [p, e.pat]]) if (!(t.type === 'text' || t.type === 'null' || t.type === 'any')) throw bindErr(`${e.glob ? 'GLOB' : 'LIKE'} needs text, found ${V.typeName(t.type)}`, n, 'type');
          return this.mk({ k: 'like', e: x, pat: p, esc, neg: e.neg, glob: e.glob, type: 'bool' });
        }
        case 'between': {
          const x = sub(e.e), lo = sub(e.lo), hi = sub(e.hi);
          const r = this.mkBin('and', this.mkBin('>=', x, lo, e), this.mkBin('<=', x, hi, e), e);
          return e.neg ? this.mk({ k: 'un', op: 'not', e: r, type: 'bool' }) : r;
        }
        case 'in': {
          const x = sub(e.e);
          if (e.query) {
            const sp = this.subPlan(e.query, ctx, 'in'); if (sp.cols.length !== 1) throw bindErr('a subquery used with IN must return one column', e);
            this.checkComparable(x.type, sp.cols[0].type, e);
            return { k: 'insub', e: x, sub: sp, neg: e.neg, type: 'bool' };
          }
          const list = e.list.map(sub); for (const it of list) this.checkComparable(x.type, it.type, e);
          if (!list.length) return e.neg ? TRUE : FALSE;
          return this.mk({ k: 'in', e: x, list, neg: e.neg, type: 'bool' });
        }
        case 'exists': { const sp = this.subPlan(e.query, ctx, 'exists'); return { k: 'exists', sub: sp, neg: e.neg, type: 'bool' }; }
        case 'subq': { const sp = this.subPlan(e.query, ctx, 'scalar'); if (sp.cols.length !== 1) throw bindErr('a scalar subquery must return one column', e); return { k: 'scalar', sub: sp, type: sp.cols[0].type }; }
        case 'case': {
          const operand = e.operand ? sub(e.operand) : null; const whens = []; let type = 'null';
          for (const w of e.whens) {
            let cond = sub(w.w);
            if (operand) cond = this.mkBin('=', operand, cond, w.w); else this.needBool(cond, w.w);
            const t = sub(w.t); type = V.unifyTypes(type, t.type); whens.push({ w: cond, t });
          }
          const els = e.else ? sub(e.else) : null; if (els) type = V.unifyTypes(type, els.type);
          return this.mk({ k: 'case', operand: null, whens, else: els, type: type === 'bool' ? 'bool' : type });
        }
        case 'cast': { const x = sub(e.e); return this.mk({ k: 'cast', e: x, type: e.type }); }
        case 'fn': if (e.over) return this.bindWindow(e, ctx); return this.bindFn(e, ctx, sub);
      }
      throw bindErr('unsupported expression', e);
    }
    checkComparable(a, b, node) { const ok = a === 'null' || b === 'null' || a === 'any' || b === 'any' || (V.isNum(a) && V.isNum(b)) || (a === 'text' && b === 'text'); if (!ok) throw bindErr(`cannot compare ${V.typeName(a)} with ${V.typeName(b)}`, node, 'type'); }
    bindFn(e, ctx, sub) {
      if (e.over) throw bindErr(`window function ${e.name}() is only allowed in the SELECT list and ORDER BY`, e);
      if (V.AGGS.has(e.name) && !(e.name === 'min' || e.name === 'max') || ((e.name === 'min' || e.name === 'max') && e.args.length === 1)) {
        throw bindErr(`aggregate function ${e.name}() is not allowed here`, e);
      }
      const f = V.FUNCS[e.name]; if (!f) throw bindErr(`no such function: ${e.name}`, e);
      if (e.args.length < f.min || e.args.length > f.max) throw bindErr(`${e.name}() takes ${f.min === f.max ? f.min : f.min + ' to ' + f.max} argument(s), got ${e.args.length}`, e);
      if (e.distinct || e.star) throw bindErr(`${e.name}() does not take DISTINCT or *`, e);
      const args = e.args.map(sub);
      return this.mk({ k: 'fn', name: e.name, args, type: f.type(args.map((a) => a.type)) });
    }
    /** bind a subquery; correlated references to the enclosing scopes are recorded in outerIds */
    subPlan(query, ctx, kind) {
      const inner = new Scope(ctx.scope); inner.sub = true;
      const r = this.bindQuery(query, ctx.scope, ctx.ctes);
      const outerIds = new Set(); collectOuter(r.plan, outerIds);
      const own = new Set(); collectOwn(r.plan, own); for (const id of own) outerIds.delete(id);
      const sp = { id: ++subCounter, plan: r.plan, cols: r.cols, correlated: outerIds.size > 0, outerIds, kind };
      if (kind === 'scalar' && !this.opts.noScalarCheck) { /* a runtime check enforces at most one row */ }
      return sp;
    }
    /** table-level expressions (CHECK, DEFAULT, UPDATE SET): columns resolve to ids "table.col" */
    bindTableExpr(table, e, alias) {
      const scope = new Scope(null); const a = alias || table.name;
      scope.rels.push({ alias: a, cols: table.cols.map((c) => ({ id: a + '.' + c.name, name: c.name, type: c.type })) });
      return this.bindExpr(e, { scope, ctes: new Map(), agg: null, win: null });
    }
    /** a constant expression (DEFAULT, LIMIT, INSERT VALUES) evaluated now */
    static evalConst(e) { const X = (typeof module === 'object' && module.exports) ? require('./executor.js') : root.Tabula.executor; return X.evalConst(e); }
  }

  class Scope {
    constructor(parent) { this.parent = parent; this.rels = []; }
    has(name) { return this.rels.some((r) => r.cols.some((c) => c.name === name)); }
    resolve(table, name, node) {
      let depth = 0;
      for (let s = this; s; s = s.parent, depth++) {
        const found = [];
        for (const r of s.rels) {
          if (table && r.alias !== table) continue;
          for (const c of r.cols) if (c.name === name && (table || !c.using)) found.push(c);
        }
        if (found.length > 1) throw bindErr(`ambiguous column name: ${table ? table + '.' : ''}${name}`, node);
        if (found.length === 1) return { col: found[0], depth };
        if (table && s.rels.some((r) => r.alias === table)) throw bindErr(`no such column: ${table}.${name}` + suggest(name, s.rels.filter((r) => r.alias === table).flatMap((r) => r.cols.map((c) => c.name))), node);
      }
      const all = []; for (let s = this; s; s = s.parent) for (const r of s.rels) for (const c of r.cols) all.push(c.name);
      throw bindErr(`no such column: ${table ? table + '.' : ''}${name}` + suggest(name, all), node);
    }
  }
  function suggest(name, all) {
    let best = null, bd = 3; for (const c of new Set(all)) { const d = lev(name, c); if (d < bd) { bd = d; best = c; } }
    return best ? ` (did you mean "${best}"?)` : '';
  }
  function lev(a, b) { const m = a.length, n = b.length; if (Math.abs(m - n) > 2) return 9; const d = []; for (let i = 0; i <= m; i++) { d[i] = [i]; } for (let j = 1; j <= n; j++) d[0][j] = j; for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[m][n]; }

  /** every column id referenced anywhere inside a plan (expressions at every level, including nested subplans) */
  function planExprs(p, f) {
    const each = (e) => { if (e) f(e); };
    switch (p.op) {
      case 'Filter': each(p.pred); break; case 'Project': p.exprs.forEach((x) => each(x.expr)); break;
      case 'Join': each(p.cond); (p.lkeys || []).forEach(each); (p.rkeys || []).forEach(each); break; case 'Aggregate': p.groups.forEach((g) => each(g.expr)); p.aggs.forEach((a) => a.args.forEach(each)); break;
      case 'Sort': p.keys.forEach((k) => each(k.e)); break; case 'Limit': each(p.limit); each(p.offset); break;
      case 'Window': p.funcs.forEach((w) => { w.args.forEach(each); w.part.forEach(each); w.order.forEach((o) => each(o.e)); }); break;
      case 'Values': p.rows.forEach((r) => r.forEach(each)); break;
      case 'Scan': each(p.filter); break;
      case 'IndexScan': each(p.filter); p.eq.forEach((q) => each(q.e)); if (p.lo) each(p.lo.e); if (p.hi) each(p.hi.e); break;
    }
  }
  const planChildren = (p) => p.op === 'Join' || p.op === 'SetOp' ? [p.l, p.r] : p.op === 'RecursiveCte' ? [p.anchor, p.recursive] : p.op === 'CteScan' ? [] : p.child ? [p.child] : [];
  function collectOuter(p, out) {
    planExprs(p, (e) => walkExpr(e, (x) => { if (x.k === 'col') out.add(x.id); else if (x.sub && x.sub.outerIds) for (const id of x.sub.outerIds) out.add(id); }));
    for (const c of planChildren(p)) collectOuter(c, out);
    if (p.op === 'CteScan' && p.cte && p.cte.plan && !p.cte.visited) { p.cte.visited = true; collectOuter(p.cte.plan, out); p.cte.visited = false; }
  }
  /** ids the plan itself produces (so they are not "outer") */
  function collectOwn(p, out) { for (const c of p.cols || []) out.add(c.id); for (const c of planChildren(p)) collectOwn(c, out); if (p.op === 'Aggregate') { p.groups.forEach((g) => out.add(g.id)); p.aggs.forEach((a) => out.add(a.id)); } if (p.op === 'Window') p.funcs.forEach((w) => out.add(w.id)); if (p.op === 'CteScan' && p.cte && p.cte.plan && !p.cte.visitedOwn) { p.cte.visitedOwn = true; collectOwn(p.cte.plan, out); p.cte.visitedOwn = false; } }
  function walkExpr(e, f) { f(e); if (e.k === 'insub') walkExpr(e.e, f); else for (const c of children(e)) walkExpr(c, f); }

  return { Binder, Scope, exprKey, children, mapExpr, colIds, hasSub, conjuncts, andAll, walkExpr, planChildren, planExprs, C, TRUE, FALSE, NULLC, isConst, bindErr };
});
