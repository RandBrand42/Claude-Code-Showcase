/* TABULA - explain.js : turns an optimised (and possibly executed) plan into a displayable tree and into EXPLAIN text.
 * describe(plan) -> { op, label, details:[...], est, cost, startup, act:{rows,loops,ms}|null, children:[...], subplans:[{label, tree}] }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./values.js'), require('./binder.js'));
  else { root.Tabula = root.Tabula || {}; root.Tabula.explain = factory(root.Tabula.values, root.Tabula.binder); }
})(typeof window !== 'undefined' ? window : globalThis, function (V, B) {
  'use strict';

  function collectNames(plan, names, seen) {
    seen = seen || new Set(); if (seen.has(plan)) return; seen.add(plan);
    for (const c of plan.cols || []) if (!names.has(c.id) || plan.op === 'Scan' || plan.op === 'IndexScan') names.set(c.id, plan.op === 'Scan' || plan.op === 'IndexScan' || plan.op === 'CteScan' ? `${c.rel}.${c.name}` : c.name);
    for (const ch of B.planChildren(plan)) collectNames(ch, names, seen);
    if (plan.op === 'CteScan' && plan.cte.plan) collectNames(plan.cte.plan, names, seen);
    B.planExprs(plan, (e) => B.walkExpr(e, (x) => { if (x.sub) collectNames(x.sub.plan, names, seen); }));
    if (plan.op === 'Aggregate') for (const a of plan.aggs) names.set(a.id, `${a.fn}(${a.star ? '*' : (a.distinct ? 'DISTINCT ' : '') + a.args.map((x) => exprText(x, names, true)).join(', ')})`);
  }
  const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  function exprText(e, names, top) {
    const t = (x) => exprText(x, names, false);
    switch (e.k) {
      case 'const': return e.v === null ? 'NULL' : typeof e.v === 'string' ? q(e.v) : typeof e.v === 'boolean' ? (e.v ? 'true' : 'false') : (e.type === 'real' ? V.fmtReal(e.v) : String(e.v));
      case 'col': return names.get(e.id) || e.id;
      case 'un': return e.op === 'not' ? `NOT ${t(e.e)}` : `-${t(e.e)}`;
      case 'bin': { const s = `${t(e.l)} ${e.op === 'and' ? 'AND' : e.op === 'or' ? 'OR' : e.op} ${t(e.r)}`; return top ? s : `(${s})`; }
      case 'isnull': return `${t(e.e)} IS ${e.neg ? 'NOT ' : ''}NULL`;
      case 'istrue': return `${t(e.e)} IS ${e.neg ? 'NOT ' : ''}${e.val ? 'TRUE' : 'FALSE'}`;
      case 'is': return `${t(e.l)} IS ${e.neg ? 'NOT ' : ''}${t(e.r)}`;
      case 'like': return `${t(e.e)} ${e.neg ? 'NOT ' : ''}${e.glob ? 'GLOB' : 'LIKE'} ${t(e.pat)}`;
      case 'in': return `${t(e.e)} ${e.neg ? 'NOT ' : ''}IN (${e.list.map(t).join(', ')})`;
      case 'insub': return `${t(e.e)} ${e.neg ? 'NOT ' : ''}IN (subquery${e.sub.correlated ? ', correlated' : ''})`;
      case 'exists': return `${e.neg ? 'NOT ' : ''}EXISTS (subquery${e.sub.correlated ? ', correlated' : ''})`;
      case 'scalar': return `(subquery${e.sub.correlated ? ', correlated' : ''})`;
      case 'case': return 'CASE ... END';
      case 'cast': return `CAST(${t(e.e)} AS ${V.typeName(e.type)})`;
      case 'fn': return `${e.name}(${e.args.map(t).join(', ')})`;
    }
    return '?';
  }
  const conjText = (e, names) => B.conjuncts(e).map((c) => exprText(c, names, false)).join(' AND ');

  function describe(n, names, underLimit) {
    names = names || new Map(); if (!names.size) collectNames(n, names);
    const d = { op: n.op, label: '', details: [], est: n.est, cost: n.cost, startup: n.startup, act: n.act ? { rows: n.act.rows, loops: n.act.loops, ms: n.act.ms, scanned: n.act.scanned, removed: n.act.removed, built: n.act.built, sorted: n.act.sorted, groups: n.act.groups } : null, children: [], subplans: [], cols: (n.cols || []).filter((c) => !c.hidden).map((c) => names.get(c.id) || c.name), table: n.table, index: n.index, kind: n.kind, algo: n.algo, elided: !!n.elidedSort, limited: !!underLimit };
    const below = n.op === 'Limit' || (underLimit && (n.op === 'Project' || n.op === 'Sort' || n.op === 'Filter' || n.op === 'Distinct'));
    const ex = (e) => exprText(e, names, true);
    switch (n.op) {
      case 'Scan': d.label = `Seq Scan on ${n.table}${n.rel !== n.table ? ' ' + n.rel : ''}`; if (n.filter) d.details.push('Filter: ' + conjText(n.filter, names)); d.scanRows = n.scanRows; break;
      case 'IndexScan': {
        d.label = `Index ${n.desc ? 'Scan Backward' : 'Scan'} using ${n.index} on ${n.table}${n.rel !== n.table ? ' ' + n.rel : ''}`;
        const conds = [];
        n.eq.forEach((q2, k) => conds.push(`${n.indexColNames ? n.indexColNames[k] : 'key' + (k + 1)} ${q2.nullEq ? 'IS' : '='} ${ex(q2.e)}`));
        if (n.lo) conds.push(`${n.indexColNames ? n.indexColNames[n.eq.length] : 'key'} ${n.lo.incl ? '>=' : '>'} ${ex(n.lo.e)}`);
        if (n.hi) conds.push(`${n.indexColNames ? n.indexColNames[n.eq.length] : 'key'} ${n.hi.incl ? '<=' : '<'} ${ex(n.hi.e)}`);
        d.details.push('Index Cond: ' + conds.join(' AND ')); if (n.filter) d.details.push('Filter: ' + conjText(n.filter, names)); d.scanRows = n.scanRows; if (n.unique) d.unique = true; break;
      }
      case 'Filter': d.label = 'Filter'; d.details.push(conjText(n.pred, names)); break;
      case 'Project': d.label = n.derived ? 'Subquery' : 'Project'; d.details.push(n.exprs.map((x) => ex(x.expr)).join(', ')); d.light = true; break;
      case 'Join': {
        const kind = n.kind === 'left' ? 'Left ' : n.kind === 'cross' ? 'Cross ' : '';
        if (n.algo === 'hash') { d.label = `Hash ${kind}Join`; d.details.push('Hash Cond: ' + n.lkeys.map((k, i) => `${ex(k)} = ${ex(n.rkeys[i])}`).join(' AND ')); d.details.push(`Build side: ${n.build === 'l' ? 'left' : 'right'} input`); }
        else if (n.algo === 'merge') { d.label = `Merge ${kind}Join`; d.details.push('Merge Cond: ' + n.lkeys.map((k, i) => `${ex(k)} = ${ex(n.rkeys[i])}`).join(' AND ')); }
        else if (n.algo === 'inl') d.label = `Index Nested Loop ${kind}Join`.replace(/s+Join$/, ' Join');
        else d.label = n.kind === 'cross' ? 'Nested Loop (cross)' : n.kind === 'left' ? 'Nested Loop Left Join' : 'Nested Loop';
        if (n.cond) d.details.push((n.algo === 'nl' || n.algo === 'inl' ? 'Join Cond: ' : 'Join Filter: ') + conjText(n.cond, names));
        break;
      }
      case 'Aggregate': d.label = n.groups.length ? 'HashAggregate' : 'Aggregate'; if (n.groups.length) d.details.push('Group Key: ' + n.groups.map((g) => ex(g.expr)).join(', ')); break;
      case 'Sort': d.label = 'Sort'; d.details.push('Sort Key: ' + n.keys.map((k) => ex(k.e) + (k.desc ? ' DESC' : '')).join(', ')); break;
      case 'Limit': d.label = 'Limit' + (n.limit ? ' ' + ex(n.limit) : '') + (n.offset ? ' offset ' + ex(n.offset) : ''); break;
      case 'Distinct': d.label = 'Distinct'; break;
      case 'Window': d.label = 'WindowAgg'; d.details.push(n.funcs.map((f) => `${f.fn}(${f.star ? '*' : f.args.map(ex).join(', ')}) over (${f.part.length ? 'partition by ' + f.part.map(ex).join(', ') : ''}${f.order.length ? ' order by ' + f.order.map((o) => ex(o.e) + (o.desc ? ' desc' : '')).join(', ') : ''})`).join('; ')); break;
      case 'SetOp': d.label = n.setop === 'union' ? (n.all ? 'Union All' : 'Union') : n.setop === 'intersect' ? 'Intersect' : 'Except'; break;
      case 'CteScan': d.label = `CTE Scan on ${n.cte.name}`; break;
      case 'WorkScan': d.label = 'WorkTable Scan'; break;
      case 'RecursiveCte': d.label = 'Recursive Union'; break;
      case 'Values': d.label = n.emptied ? 'Result (constant false: no rows)' : 'Values Scan'; break;
      case 'OneRow': d.label = 'Result'; break;
      default: d.label = n.op;
    }
    // children
    if (n.op === 'Join' || n.op === 'SetOp') { d.children.push(describe(n.l, names, false), describe(n.r, names, false)); }
    else if (n.op === 'RecursiveCte') { d.children.push(describe(n.anchor, names), describe(n.recursive, names)); d.children[0].role = 'anchor'; d.children[1].role = 'recursive'; }
    else if (n.op === 'CteScan') { if (n.cte.plan) { const c = describe(n.cte.plan, names); c.role = 'cte ' + n.cte.name; d.children.push(c); } }
    else if (n.child) d.children.push(describe(n.child, names, below));
    B.planExprs(n, (e) => B.walkExpr(e, (x) => { if (x.sub && !d.subplans.some((s) => s.id === x.sub.id)) d.subplans.push({ id: x.sub.id, label: `SubPlan (${x.sub.kind}${x.sub.correlated ? ', correlated' : ', runs once'})`, tree: describe(x.sub.plan, names) }); }));
    if (n.op === 'Scan' || n.op === 'IndexScan') d.nodeId = n.rel;
    return d;
  }
  /** assign preorder ids (for selection in the UI) */
  function number(tree) { let i = 0; const walk = (t) => { t.id = i++; t.children.forEach(walk); t.subplans.forEach((s) => walk(s.tree)); }; walk(tree); return i; }

  function fmtCost(x) { return x >= 1000 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2); }
  function fmtRows(x) { return x >= 10 ? String(Math.round(x)) : x >= 1 ? x.toFixed(1) : x.toFixed(2); }
  /** relative error of an estimate: factor >= 1 */
  function errFactor(t) { if (!t.act || !t.act.loops) return 1; const a = t.act.rows / t.act.loops, e = t.est; if (t.limited && a < e) return 1; /* a LIMIT above stopped the node early */ const A = Math.max(a, 1), E = Math.max(e, 1); return Math.max(A / E, E / A); }
  function text(tree, analyze) {
    const lines = [];
    const walk = (t, depth, prefix) => {
      const pad = '  '.repeat(depth);
      let s = `${pad}${depth ? '-> ' : ''}${t.label}  (cost=${fmtCost(t.startup)}..${fmtCost(t.cost)} rows=${fmtRows(t.est)})`;
      if (analyze && t.act) { s += `  (actual rows=${Math.round(t.act.rows / Math.max(1, t.act.loops))} loops=${t.act.loops} time=${t.act.ms.toFixed(2)}ms)`; const f = errFactor(t); if (f >= 10) s += `  <-- estimate off by ${f >= 100 ? Math.round(f) : f.toFixed(0)}x`; }
      if (t.elided) s += '  [sort satisfied by index order]';
      lines.push(s);
      for (const dl of t.details) lines.push(`${pad}${depth ? '   ' : '  '}${dl}`);
      if (analyze && t.act && t.act.removed) lines.push(`${pad}${depth ? '   ' : '  '}Rows removed by filter: ${t.act.removed}`);
      t.children.forEach((c) => walk(c, depth + 1));
      for (const sp of t.subplans) { lines.push(`${pad}   ${sp.label}`); walk(sp.tree, depth + 2); }
    };
    walk(tree, 0); return lines;
  }
  return { describe, number, text, exprText, errFactor, collectNames, fmtCost, fmtRows };
});
