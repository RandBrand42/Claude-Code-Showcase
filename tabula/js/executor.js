/* TABULA - executor.js : a Volcano-style iterator executor. Every plan node becomes a generator function run(env) that yields rows
 * (arrays) one at a time, so LIMIT stops the whole pipeline early. Bound expressions are compiled to closures (row, env) => value.
 *
 * env: { db, txn, outer:[rows of enclosing queries, innermost first], cteRows: Map, work: Map, subCache: Map, analyze: bool }
 * With env.analyze each node accumulates node.act = { rows, loops, ms } (ms is inclusive of children, like PostgreSQL's actual time).
 * Row operators never mutate the rows they receive, so a row array can be shared (CTE materialisation, hash join build sides).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./lexer.js'), require('./values.js'), require('./heap.js'));
  else { root.Tabula = root.Tabula || {}; root.Tabula.executor = factory(root.Tabula.lexer, root.Tabula.values, root.Tabula.heap); }
})(typeof window !== 'undefined' ? window : globalThis, function (Lexer, V, H) {
  'use strict';
  const { SqlError } = Lexer;
  const truthy = (v) => v === true || (typeof v === 'number' && v !== 0);
  const tv = (v) => v === null || v === undefined ? null : typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : false;
  const num = (v) => typeof v === 'boolean' ? (v ? 1 : 0) : v;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const mapOf = (cols) => { const m = new Map(); cols.forEach((c, i) => m.set(c.id, i)); return m; };

  function castValue(v, type, from) {
    if (v === null) return null;
    switch (type) {
      case 'int': if (typeof v === 'number') return Math.trunc(v); if (typeof v === 'boolean') return v ? 1 : 0; { const m = /^\s*[+-]?\d+/.exec(v); return m ? Number(m[0]) : 0; }
      case 'real': if (typeof v === 'number') return v; if (typeof v === 'boolean') return v ? 1 : 0; { const m = /^\s*[+-]?(\d+\.?\d*([eE][+-]?\d+)?|\.\d+([eE][+-]?\d+)?)/.exec(v); return m ? Number(m[0]) : 0; }
      case 'text': return typeof v === 'string' ? v : typeof v === 'boolean' ? (v ? '1' : '0') : (from === 'real' ? V.fmtReal(v) : String(v));
      case 'bool': return typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : /^\s*(true|1)\s*$/i.test(v);
    }
    return v;
  }
  const toText = (v, type) => typeof v === 'string' ? v : typeof v === 'boolean' ? (v ? '1' : '0') : (type === 'real' ? V.fmtReal(v) : String(v));

  // ------------------------------------------------------------------ expression compiler
  function cx(e, maps, ctx) {
    const R = (x) => cx(x, maps, ctx);
    switch (e.k) {
      case 'const': { const v = e.v; return () => v; }
      case 'col': {
        for (let d = 0; d < maps.length; d++) {
          const i = maps[d].get(e.id);
          if (i !== undefined) { if (d === 0) return (r) => r[i]; const dd = d - 1; return (r, env) => env.outer[dd][i]; }
        }
        throw new Error('internal: unresolved column ' + e.id);
      }
      case 'un': { const f = R(e.e); if (e.op === 'not') return (r, env) => { const v = tv(f(r, env)); return v === null ? null : !v; }; return (r, env) => { const v = f(r, env); return v === null ? null : -num(v); }; }
      case 'bin': return compileBin(e, R);
      case 'isnull': { const f = R(e.e), neg = e.neg; return (r, env) => (f(r, env) === null) !== neg; }
      case 'istrue': { const f = R(e.e), val = e.val, neg = e.neg; return (r, env) => { const v = tv(f(r, env)); return (v === val) !== neg; }; }
      case 'is': { const a = R(e.l), b = R(e.r), neg = e.neg; return (r, env) => (V.cmp(a(r, env), b(r, env)) === 0) !== neg; }
      case 'like': {
        const f = R(e.e), p = R(e.pat), esc = e.esc ? R(e.esc) : null, neg = e.neg, glob = e.glob, tt = e.e.type, tp = e.pat.type;
        return (r, env) => { const s = f(r, env), pt = p(r, env); const res = V.like(s === null ? null : toText(s, tt), pt === null ? null : toText(pt, tp), esc ? esc(r, env) : null, glob); return res === null ? null : res !== neg; };
      }
      case 'in': {
        const f = R(e.e), neg = e.neg;
        if (e.list.every((x) => x.k === 'const')) {
          const set = new Set(); let hasNull = false; for (const x of e.list) { if (x.v === null) hasNull = true; else set.add(V.hkey(x.v)); }
          return (r, env) => { const v = f(r, env); if (v === null) return null; const hit = set.has(V.hkey(v)); if (hit) return !neg; return hasNull ? null : neg; };
        }
        const items = e.list.map(R);
        return (r, env) => {
          const v = f(r, env); if (v === null) return null; let sawNull = false;
          for (const it of items) { const w = it(r, env); if (w === null) sawNull = true; else if (V.cmp(v, w) === 0) return !neg; }
          return sawNull ? null : neg;
        };
      }
      case 'insub': {
        const f = R(e.e), neg = e.neg, sub = e.sub, run = ctx.subRunner(sub, maps);
        if (!sub.correlated) {
          return (r, env) => {
            const v = f(r, env); let c = env.subCache.get(sub.id);
            if (!c) { c = { set: new Set(), hasNull: false, n: 0 }; for (const row of run(env, null)) { c.n++; if (row[0] === null) c.hasNull = true; else c.set.add(V.hkey(row[0])); } env.subCache.set(sub.id, c); }
            if (c.n === 0) return neg; if (v === null) return null;
            if (c.set.has(V.hkey(v))) return !neg; return c.hasNull ? null : neg;
          };
        }
        return (r, env) => {
          const v = f(r, env); let n = 0, sawNull = false;
          for (const row of run(env, r)) { n++; const w = row[0]; if (w === null) sawNull = true; else if (v !== null && V.cmp(v, w) === 0) return !neg; }
          if (n === 0) return neg; if (v === null) return null; return sawNull ? null : neg;
        };
      }
      case 'exists': {
        const sub = e.sub, run = ctx.subRunner(sub, maps), neg = e.neg;
        if (!sub.correlated) return (r, env) => { let c = env.subCache.get(sub.id); if (c === undefined) { c = false; for (const _ of run(env, null)) { c = true; break; } env.subCache.set(sub.id, c); } return c !== neg; };
        return (r, env) => { for (const _ of run(env, r)) return !neg; return neg; };
      }
      case 'scalar': {
        const sub = e.sub, run = ctx.subRunner(sub, maps);
        const once = (r, env) => { let first = null, n = 0; for (const row of run(env, r)) { if (++n > 1) throw new SqlError('a scalar subquery returned more than one row', 0, 0, 'runtime'); first = row[0]; } return first; };
        if (!sub.correlated) return (r, env) => { if (env.subCache.has(sub.id)) return env.subCache.get(sub.id); const v = once(null, env); env.subCache.set(sub.id, v); return v; };
        return once;
      }
      case 'case': {
        const whens = e.whens.map((w) => [R(w.w), R(w.t)]), els = e.else ? R(e.else) : null;
        return (r, env) => { for (const [c, t] of whens) if (tv(c(r, env)) === true) return t(r, env); return els ? els(r, env) : null; };
      }
      case 'cast': { const f = R(e.e), t = e.type, from = e.e.type; return (r, env) => castValue(f(r, env), t, from); }
      case 'fn': {
        const def = V.FUNCS[e.name], args = e.args.map(R), fn = def.fn, types = e.args.map((a) => a.type);
        if (e.name === 'typeof') return (r, env) => fn(args[0](r, env));
        if (args.length === 1) { const a = args[0]; return (r, env) => fn(a(r, env)); }
        if (args.length === 2) { const a = args[0], b = args[1]; return (r, env) => fn(a(r, env), b(r, env)); }
        return (r, env) => fn(...args.map((a) => a(r, env)));
      }
    }
    throw new Error('internal: cannot compile expression ' + e.k);
  }
  function compileBin(e, R) {
    const a = R(e.l), b = R(e.r), op = e.op;
    switch (op) {
      case 'and': return (r, env) => { const x = tv(a(r, env)); if (x === false) return false; const y = tv(b(r, env)); if (y === false) return false; return (x === null || y === null) ? null : true; };
      case 'or': return (r, env) => { const x = tv(a(r, env)); if (x === true) return true; const y = tv(b(r, env)); if (y === true) return true; return (x === null || y === null) ? null : false; };
      case '=': return (r, env) => { const x = a(r, env), y = b(r, env); if (x === null || y === null) return null; return x === y || V.cmp(x, y) === 0; };
      case '<>': return (r, env) => { const x = a(r, env), y = b(r, env); if (x === null || y === null) return null; return !(x === y || V.cmp(x, y) === 0); };
      case '<': case '<=': case '>': case '>=': { const f = V.cmp3[op]; return (r, env) => f(a(r, env), b(r, env)); }
      case '||': { const lt = e.l.type, rt = e.r.type; return (r, env) => { const x = a(r, env), y = b(r, env); if (x === null || y === null) return null; return toText(x, lt) + toText(y, rt); }; }
      case '+': return (r, env) => { const x = a(r, env), y = b(r, env); return (x === null || y === null) ? null : num(x) + num(y); };
      case '-': return (r, env) => { const x = a(r, env), y = b(r, env); return (x === null || y === null) ? null : num(x) - num(y); };
      case '*': return (r, env) => { const x = a(r, env), y = b(r, env); return (x === null || y === null) ? null : num(x) * num(y); };
      case '/': {
        const lt = e.l.type, rt = e.r.type, dyn = lt === 'any' || rt === 'any', ints = !dyn && lt !== 'real' && rt !== 'real';
        return (r, env) => { let x = a(r, env), y = b(r, env); if (x === null || y === null) return null; x = num(x); y = num(y); if (y === 0) return null; if (ints || (dyn && Number.isInteger(x) && Number.isInteger(y) && lt !== 'real' && rt !== 'real')) return Math.trunc(x / y); return x / y; };
      }
      case '%': return (r, env) => { let x = a(r, env), y = b(r, env); if (x === null || y === null) return null; x = Math.trunc(num(x)); y = Math.trunc(num(y)); if (y === 0) return null; return x % y; };
    }
    throw new Error('internal: operator ' + op);
  }
  function evalConst(e) { return cx(e, [new Map()], { subRunner() { throw new Error('subquery in constant'); } })([], { outer: [], subCache: new Map() }); }

  // ------------------------------------------------------------------ aggregates
  function makeAcc(a) {
    const fn = a.fn, star = a.star;
    switch (fn) {
      case 'count': return star ? { n: 0, step() { this.n++; }, res() { return this.n; } } : { n: 0, step(v) { if (v !== null) this.n++; }, res() { return this.n; } };
      case 'sum': return { s: null, step(v) { if (v !== null) this.s = (this.s === null ? 0 : this.s) + num(v); }, res() { return this.s; } };
      case 'total': return { s: 0, step(v) { if (v !== null) this.s += num(v); }, res() { return this.s; } };
      case 'avg': return { s: 0, n: 0, step(v) { if (v !== null) { this.s += num(v); this.n++; } }, res() { return this.n ? this.s / this.n : null; } };
      case 'min': return { m: null, step(v) { if (v !== null && (this.m === null || V.cmp(v, this.m) < 0)) this.m = v; }, res() { return this.m; } };
      case 'max': return { m: null, step(v) { if (v !== null && (this.m === null || V.cmp(v, this.m) > 0)) this.m = v; }, res() { return this.m; } };
      case 'group_concat': return { p: [], sep: ',', step(v, sep) { if (v !== null) { this.p.push(String(v)); if (sep !== undefined && sep !== null) this.sep = String(sep); } }, res() { return this.p.length ? this.p.join(this.sep) : null; } };
    }
    throw new Error('unknown aggregate ' + fn);
  }

  // ------------------------------------------------------------------ operators
  const ctxOf = (db, opts) => {
    const ctx = { db, opts: opts || {}, cteOps: new Map(),
      subRunner(sub, maps) {
        const op = buildOp(sub.plan, maps, ctx);
        return (env, row) => { const env2 = row ? Object.assign({}, env, { outer: [row].concat(env.outer) }) : env; return op.run(env2); };
      } };
    return ctx;
  };
  function buildOp(node, outerMaps, ctx) {
    const op = BUILD[node.op](node, outerMaps, ctx);
    if (ctx.opts.analyze) {
      const inner = op.run; const a = node.act = { rows: 0, loops: 0, ms: 0 };
      op.run = function* (env) { a.loops++; const it = inner(env); for (;;) { const t0 = now(); const r = it.next(); a.ms += now() - t0; if (r.done) return; a.rows++; yield r.value; } };
    }
    return op;
  }
  const keyExprs = (list, maps, ctx) => list.map((x) => cx(x, maps, ctx));
  const nulls = (n) => new Array(n).fill(null);

  const BUILD = {
    OneRow() { return { run: function* () { yield []; } }; },
    Values(node, om, ctx) { const maps = [new Map(), ...om]; const rows = node.rows.map((r) => r.map((x) => cx(x, maps, ctx))); return { run: function* (env) { for (const r of rows) yield r.map((f) => f([], env)); } }; },
    Scan(node, om, ctx) {
      const table = ctx.db.table(node.table), maps = [mapOf(node.cols), ...om], filter = node.filter ? cx(node.filter, maps, ctx) : null, withRid = !!node.withRid, a = () => node.act;
      return { run: function* (env) {
        const txn = env.txn, t = ctx.db.txm, ts = txn.ts, pages = table.heap.pages.slice(); let scanned = 0, removed = 0;
        for (const pid of pages) {
          const f = table.heap.frame(pid), n = H.nSlots(f);
          for (let s = 0; s < n; s++) {
            const h = H.header(f, s); if (!h || !t.visible(h, txn, ts)) continue;
            const row = table.rowOf(f, h); scanned++; if (withRid) row.push(H.ridOf(pid, s));
            if (filter && !truthy(filter(row, env))) { removed++; continue; }
            yield row;
          }
        }
        if (node.act) { node.act.scanned = (node.act.scanned || 0) + scanned; node.act.removed = (node.act.removed || 0) + removed; }
      } };
    },
    IndexScan(node, om, ctx) {
      const table = ctx.db.table(node.table), ix = table.indexes.find((x) => x.name === node.index), maps = [mapOf(node.cols), ...om];
      const eq = node.eq.map((x) => ({ f: cx(x.e, maps, ctx), nullEq: !!x.nullEq })), lo = node.lo ? { f: cx(node.lo.e, maps, ctx), incl: node.lo.incl } : null, hi = node.hi ? { f: cx(node.hi.e, maps, ctx), incl: node.hi.incl } : null;
      const filter = node.filter ? cx(node.filter, maps, ctx) : null, withRid = !!node.withRid, desc = !!node.desc;
      return { run: function* (env) {
        const txn = env.txn, t = ctx.db.txm, ts = txn.ts; const prefix = [];
        for (const q of eq) { const v = q.f([], env); if (v === null && !q.nullEq) return; prefix.push(v); }
        let loK = prefix, hiK = prefix, loI = true, hiI = true;
        if (lo) { const v = lo.f([], env); if (v === null) return; loK = prefix.concat([v]); loI = lo.incl; }
        if (hi) { const v = hi.f([], env); if (v === null) return; hiK = prefix.concat([v]); hiI = hi.incl; }
        let scanned = 0, removed = 0;
        const skipNull = hi && !lo ? eq.length : -1; // NULLs sort first in the tree but never satisfy a range
        for (const [key, rid] of ix.tree.range(loK.length ? loK : null, loI, hiK.length ? hiK : null, hiI, desc)) {
          if (skipNull >= 0 && key[skipNull] === null) continue;
          const f = table.heap.frame(H.ridPage(rid)), h = H.header(f, H.ridSlot(rid));
          if (!h || !t.visible(h, txn, ts)) continue;
          const row = table.rowOf(f, h); scanned++; if (withRid) row.push(rid);
          if (filter && !truthy(filter(row, env))) { removed++; continue; }
          yield row;
        }
        if (node.act) { node.act.scanned = (node.act.scanned || 0) + scanned; node.act.removed = (node.act.removed || 0) + removed; }
      } };
    },
    Filter(node, om, ctx) {
      const child = buildOp(node.child, om, ctx), pred = cx(node.pred, [mapOf(node.child.cols), ...om], ctx);
      return { run: function* (env) { for (const r of child.run(env)) if (truthy(pred(r, env))) yield r; } };
    },
    Project(node, om, ctx) {
      const child = buildOp(node.child, om, ctx), maps = [mapOf(node.child.cols), ...om], fs = node.exprs.map((x) => cx(x.expr, maps, ctx)), n = fs.length;
      return { run: function* (env) { for (const r of child.run(env)) { const out = new Array(n); for (let i = 0; i < n; i++) out[i] = fs[i](r, env); yield out; } } };
    },
    Limit(node, om, ctx) {
      const child = buildOp(node.child, om, ctx), lim = node.limit ? cx(node.limit, [new Map(), ...om], ctx) : null, off = node.offset ? cx(node.offset, [new Map(), ...om], ctx) : null;
      return { run: function* (env) {
        let l = lim ? lim([], env) : -1, o = off ? off([], env) : 0; if (l === null) l = -1; if (o === null) o = 0;
        if (l === 0) return; let skipped = 0, n = 0;
        for (const r of child.run(env)) { if (skipped < o) { skipped++; continue; } yield r; if (l >= 0 && ++n >= l) return; }
      } };
    },
    Distinct(node, om, ctx) { const child = buildOp(node.child, om, ctx); return { run: function* (env) { const seen = new Set(); for (const r of child.run(env)) { const k = V.hkeys(r); if (seen.has(k)) continue; seen.add(k); yield r; } } }; },
    Sort(node, om, ctx) {
      const child = buildOp(node.child, om, ctx), maps = [mapOf(node.child.cols), ...om], keys = node.keys.map((k) => ({ f: cx(k.e, maps, ctx), desc: k.desc, nulls: k.nulls }));
      return { run: function* (env) {
        const rows = []; for (const r of child.run(env)) rows.push({ r, k: keys.map((k) => k.f(r, env)) });
        rows.sort((x, y) => { for (let i = 0; i < keys.length; i++) { const c = cmpKey(x.k[i], y.k[i], keys[i].desc, keys[i].nulls); if (c) return c; } return 0; });
        if (node.act) node.act.sorted = rows.length;
        for (const x of rows) yield x.r;
      } };
    },
    Aggregate(node, om, ctx) {
      const child = buildOp(node.child, om, ctx), maps = [mapOf(node.child.cols), ...om];
      const gf = node.groups.map((g) => cx(g.expr, maps, ctx)), aggs = node.aggs.map((a) => ({ a, args: a.args.map((x) => cx(x, maps, ctx)) }));
      return { run: function* (env) {
        const groups = new Map();
        const mk = (gv) => ({ gv, accs: aggs.map((x) => makeAcc(x.a)), seen: aggs.map((x) => x.a.distinct ? new Set() : null) });
        for (const r of child.run(env)) {
          const gv = gf.map((f) => f(r, env)); const key = gv.length === 1 ? V.hkey(gv[0]) : V.hkeys(gv);
          let g = groups.get(key); if (!g) { g = mk(gv); groups.set(key, g); }
          for (let i = 0; i < aggs.length; i++) {
            const x = aggs[i]; const v = x.args.length ? x.args[0](r, env) : null;
            if (x.a.distinct) { if (v === null) continue; const hk = V.hkey(v); if (g.seen[i].has(hk)) continue; g.seen[i].add(hk); }
            g.accs[i].step(v, x.args.length > 1 ? x.args[1](r, env) : undefined);
          }
        }
        if (!groups.size && !gf.length) { const g = mk([]); groups.set('', g); }
        if (node.act) node.act.groups = groups.size;
        for (const g of groups.values()) yield g.gv.concat(g.accs.map((a) => a.res()));
      } };
    },
    Join(node, om, ctx) { return (JOIN[node.algo || 'nl'])(node, om, ctx); },
    SetOp(node, om, ctx) {
      const l = buildOp(node.l, om, ctx), r = buildOp(node.r, om, ctx), op = node.setop, all = node.all;
      return { run: function* (env) {
        if (op === 'union') {
          if (all) { yield* l.run(env); yield* r.run(env); return; }
          const seen = new Set(); for (const side of [l, r]) for (const row of side.run(env)) { const k = V.hkeys(row); if (!seen.has(k)) { seen.add(k); yield row; } } return;
        }
        const rs = new Set(); for (const row of r.run(env)) rs.add(V.hkeys(row));
        const seen = new Set();
        for (const row of l.run(env)) { const k = V.hkeys(row); if (seen.has(k)) continue; if ((op === 'intersect') === rs.has(k)) { seen.add(k); yield row; } }
      } };
    },
    CteScan(node, om, ctx) {
      let op = ctx.cteOps.get(node.cteId); if (!op) { op = buildOp(node.cte.plan, [], ctx); ctx.cteOps.set(node.cteId, op); }
      const shared = (node.cte.refs || 1) > 1;
      return { run: function* (env) {
        if (!shared) { yield* op.run(Object.assign({}, env, { outer: [] })); return; }
        let rows = env.cteRows.get(node.cteId); if (!rows) { rows = Array.from(op.run(Object.assign({}, env, { outer: [] }))); env.cteRows.set(node.cteId, rows); }
        yield* rows;
      } };
    },
    WorkScan(node) { return { run: function* (env) { yield* (env.work.get(node.cteId) || []); } }; },
    RecursiveCte(node, om, ctx) {
      const anchor = buildOp(node.anchor, om, ctx), rec = buildOp(node.recursive, om, ctx), all = node.all;
      return { run: function* (env) {
        const seen = all ? null : new Set(); let work = [], total = 0;
        for (const r of anchor.run(env)) { if (seen) { const k = V.hkeys(r); if (seen.has(k)) continue; seen.add(k); } work.push(r); total++; yield r; }
        let iter = 0;
        while (work.length) {
          if (++iter > 100000) throw new SqlError('recursive query did not terminate after 100,000 iterations', 0, 0, 'runtime');
          env.work.set(node.cteId, work); const next = [];
          for (const r of rec.run(env)) { if (seen) { const k = V.hkeys(r); if (seen.has(k)) continue; seen.add(k); } next.push(r); if (++total > 2000000) throw new SqlError('recursive query produced more than 2,000,000 rows', 0, 0, 'runtime'); yield r; }
          work = next;
        }
        env.work.delete(node.cteId);
      } };
    },
    Window(node, om, ctx) { return buildWindow(node, om, ctx); },
  };

  function cmpKey(x, y, desc, nulls) {
    if (x === null || y === null) {
      if (x === y) return 0; const nf = nulls ? nulls === 'first' : !desc;
      return x === null ? (nf ? -1 : 1) : (nf ? 1 : -1);
    }
    const c = V.cmp(x, y); return desc ? -c : c;
  }

  // ------------------------------------------------------------------ joins
  const JOIN = {
    nl(node, om, ctx) {
      const l = buildOp(node.l, om, ctx), r = buildOp(node.r, om, ctx), kind = node.kind, rn = node.r.cols.length;
      const cond = node.cond ? cx(node.cond, [mapOf(node.cols), ...om], ctx) : null;
      return { run: function* (env) {
        const rrows = Array.from(r.run(env));
        for (const lr of l.run(env)) {
          let matched = false;
          for (let i = 0; i < rrows.length; i++) { const row = lr.concat(rrows[i]); if (!cond || truthy(cond(row, env))) { matched = true; yield row; } }
          if (!matched && kind === 'left') yield lr.concat(nulls(rn));
        }
      } };
    },
    /** the right side is a parameterised index scan: each left row is its outer row */
    inl(node, om, ctx) {
      const l = buildOp(node.l, om, ctx), r = buildOp(node.r, [mapOf(node.l.cols), ...om], ctx), kind = node.kind, rn = node.r.cols.length;
      const cond = node.cond ? cx(node.cond, [mapOf(node.cols), ...om], ctx) : null;
      return { run: function* (env) {
        for (const lr of l.run(env)) {
          const env2 = Object.assign({}, env, { outer: [lr].concat(env.outer) }); let matched = false;
          for (const rr of r.run(env2)) { const row = lr.concat(rr); if (!cond || truthy(cond(row, env))) { matched = true; yield row; } }
          if (!matched && kind === 'left') yield lr.concat(nulls(rn));
        }
      } };
    },
    hash(node, om, ctx) {
      const l = buildOp(node.l, om, ctx), r = buildOp(node.r, om, ctx), kind = node.kind, ln = node.l.cols.length, rn = node.r.cols.length;
      const lk = keyExprs(node.lkeys, [mapOf(node.l.cols), ...om], ctx), rk = keyExprs(node.rkeys, [mapOf(node.r.cols), ...om], ctx);
      const resid = node.cond ? cx(node.cond, [mapOf(node.cols), ...om], ctx) : null; const buildLeft = node.build === 'l' && kind !== 'left';
      const hk = (fs, row, env) => { if (fs.length === 1) { const v = fs[0](row, env); return v === null ? null : V.hkey(v); } const vs = fs.map((f) => f(row, env)); for (const v of vs) if (v === null) return null; return V.hkeys(vs); };
      return { run: function* (env) {
        const table = new Map(); const bs = buildLeft ? l : r, bk = buildLeft ? lk : rk, ps = buildLeft ? r : l, pk = buildLeft ? rk : lk; let built = 0;
        for (const row of bs.run(env)) { const k = hk(bk, row, env); built++; if (k === null) continue; let a = table.get(k); if (!a) table.set(k, a = []); a.push(row); }
        if (node.act) node.act.built = built;
        for (const pr of ps.run(env)) {
          const k = hk(pk, pr, env); let matched = false; const a = k === null ? null : table.get(k);
          if (a) for (const br of a) { const row = buildLeft ? br.concat(pr) : pr.concat(br); if (!resid || truthy(resid(row, env))) { matched = true; yield row; } }
          if (!matched && kind === 'left') yield pr.concat(nulls(rn));
        }
      } };
    },
    merge(node, om, ctx) {
      const l = buildOp(node.l, om, ctx), r = buildOp(node.r, om, ctx), kind = node.kind, rn = node.r.cols.length;
      const lk = keyExprs(node.lkeys, [mapOf(node.l.cols), ...om], ctx), rk = keyExprs(node.rkeys, [mapOf(node.r.cols), ...om], ctx);
      const resid = node.cond ? cx(node.cond, [mapOf(node.cols), ...om], ctx) : null;
      const cmpK = (a, b) => { for (let i = 0; i < a.length; i++) { const c = V.cmp(a[i], b[i]); if (c) return c; } return 0; };
      return { run: function* (env) {
        const lit = l.run(env)[Symbol.iterator](), rit = r.run(env)[Symbol.iterator]();
        const next = (it, fs) => { const n = it.next(); if (n.done) return null; return { row: n.value, key: fs.map((f) => f(n.value, env)) }; };
        let a = next(lit, lk), b = next(rit, rk);
        while (a) {
          if (a.key.some((v) => v === null)) { if (kind === 'left') yield a.row.concat(nulls(rn)); a = next(lit, lk); continue; }
          while (b && (b.key.some((v) => v === null) || cmpK(b.key, a.key) < 0)) b = next(rit, rk);
          if (!b || cmpK(b.key, a.key) > 0) { if (kind === 'left') yield a.row.concat(nulls(rn)); a = next(lit, lk); continue; }
          // gather the right group with this key, then pair every left row of the group with it
          const group = []; const gk = b.key; while (b && cmpK(b.key, gk) === 0) { group.push(b.row); b = next(rit, rk); }
          while (a && !a.key.some((v) => v === null) && cmpK(a.key, gk) === 0) {
            let matched = false; for (const rr of group) { const row = a.row.concat(rr); if (!resid || truthy(resid(row, env))) { matched = true; yield row; } }
            if (!matched && kind === 'left') yield a.row.concat(nulls(rn));
            a = next(lit, lk);
          }
        }
      } };
    },
  };

  // ------------------------------------------------------------------ window functions
  function buildWindow(node, om, ctx) {
    const child = buildOp(node.child, om, ctx), maps = [mapOf(node.child.cols), ...om];
    const funcs = node.funcs.map((f) => ({
      f, args: f.args.map((x) => cx(x, maps, ctx)), part: f.part.map((x) => cx(x, maps, ctx)), order: f.order.map((o) => ({ fn: cx(o.e, maps, ctx), desc: o.desc, nulls: o.nulls })),
    }));
    return { run: function* (env) {
      const rows = Array.from(child.run(env)), n = rows.length; const out = funcs.map(() => new Array(n));
      funcs.forEach((w, fi) => {
        const parts = new Map();
        for (let i = 0; i < n; i++) { const k = w.part.length ? V.hkeys(w.part.map((p) => p(rows[i], env))) : ''; let a = parts.get(k); if (!a) parts.set(k, a = []); a.push(i); }
        for (const idxs of parts.values()) {
          const keyed = idxs.map((i) => ({ i, k: w.order.map((o) => o.fn(rows[i], env)) }));
          if (w.order.length) keyed.sort((x, y) => { for (let j = 0; j < w.order.length; j++) { const c = cmpKey(x.k[j], y.k[j], w.order[j].desc, w.order[j].nulls); if (c) return c; } return 0; });
          computeWindow(w, keyed, rows, out[fi], env);
        }
      });
      for (let i = 0; i < n; i++) yield rows[i].concat(out.map((o) => o[i]));
    } };
  }
  function computeWindow(w, keyed, rows, out, env) {
    const m = keyed.length, f = w.f, name = f.fn, hasOrder = w.order.length > 0;
    const peerEq = (a, b) => { for (let j = 0; j < w.order.length; j++) if (V.cmp(keyed[a].k[j], keyed[b].k[j]) !== 0) return false; return true; };
    const peerStart = new Array(m), peerEnd = new Array(m);
    for (let i = 0; i < m; i++) peerStart[i] = (i > 0 && hasOrder && peerEq(i, i - 1)) ? peerStart[i - 1] : i;
    for (let i = m - 1; i >= 0; i--) peerEnd[i] = (i < m - 1 && hasOrder && peerEq(i, i + 1)) ? peerEnd[i + 1] : i;
    if (!hasOrder) for (let i = 0; i < m; i++) { peerStart[i] = 0; peerEnd[i] = m - 1; }
    const argv = (i, k) => w.args[k](rows[keyed[i].i], env);
    switch (name) {
      case 'row_number': for (let i = 0; i < m; i++) out[keyed[i].i] = i + 1; return;
      case 'rank': for (let i = 0; i < m; i++) out[keyed[i].i] = peerStart[i] + 1; return;
      case 'dense_rank': { let d = 0; for (let i = 0; i < m; i++) { if (i === 0 || peerStart[i] === i) d++; out[keyed[i].i] = d; } return; }
      case 'percent_rank': for (let i = 0; i < m; i++) out[keyed[i].i] = m > 1 ? peerStart[i] / (m - 1) : 0; return;
      case 'cume_dist': for (let i = 0; i < m; i++) out[keyed[i].i] = (peerEnd[i] + 1) / m; return;
      case 'ntile': { const nt = Math.max(1, argv(0, 0) || 1), q = Math.floor(m / nt), rem = m % nt; for (let i = 0; i < m; i++) { const big = rem * (q + 1); out[keyed[i].i] = i < big ? Math.floor(i / (q + 1)) + 1 : rem + Math.floor((i - big) / Math.max(q, 1)) + 1; } return; }
      case 'lag': case 'lead': {
        const off = w.args.length > 1 ? argv(0, 1) : 1, def = w.args.length > 2 ? argv(0, 2) : null;
        for (let i = 0; i < m; i++) { const j = name === 'lag' ? i - off : i + off; out[keyed[i].i] = (j >= 0 && j < m) ? argv(j, 0) : def; } return;
      }
    }
    // frame based: first_value, last_value and the aggregates
    const fr = f.frame;
    const bounds = (i) => {
      let s, e;
      if (!fr) { s = 0; e = hasOrder ? peerEnd[i] : m - 1; return [s, e]; }
      const pos = (b, isStart) => {
        switch (b.t) {
          case 'unbounded_pre': return 0; case 'unbounded_fol': return m - 1;
          case 'current': return fr.unit === 'range' ? (isStart ? peerStart[i] : peerEnd[i]) : i;
          case 'pre': if (fr.unit === 'range') throw new SqlError('RANGE frames with an offset are not supported (use ROWS)', 0, 0, 'runtime'); return i - b.n;
          case 'fol': if (fr.unit === 'range') throw new SqlError('RANGE frames with an offset are not supported (use ROWS)', 0, 0, 'runtime'); return i + b.n;
        }
      };
      s = Math.max(0, pos(fr.a, true)); e = Math.min(m - 1, pos(fr.b, false)); return [s, e];
    };
    const mk = () => makeAcc({ fn: name === 'first_value' || name === 'last_value' ? 'count' : name, star: f.star });
    if (name === 'first_value' || name === 'last_value') { for (let i = 0; i < m; i++) { const [s, e] = bounds(i); out[keyed[i].i] = s > e ? null : argv(name === 'first_value' ? s : e, 0); } return; }
    // aggregates over a frame: sliding sum/count/avg, otherwise recompute
    const sliding = name === 'sum' || name === 'count' || name === 'avg' || name === 'total';
    if (sliding) {
      let s0 = 0, e0 = -1, sum = 0, cnt = 0, nonnull = 0;
      const val = (j) => (f.star ? 1 : argv(j, 0));
      for (let i = 0; i < m; i++) {
        const [s, e] = bounds(i);
        while (e0 < e) { e0++; const v = val(e0); if (v !== null) { sum += num(v); nonnull++; } cnt++; }
        while (s0 < s && s0 <= e0) { const v = val(s0); if (v !== null) { sum -= num(v); nonnull--; } cnt--; s0++; }
        if (s0 < s) s0 = s;
        let r;
        if (s > e) r = name === 'count' ? 0 : name === 'total' ? 0 : null;
        else if (name === 'count') r = f.star ? cnt : nonnull; else if (name === 'sum') r = nonnull ? sum : null; else if (name === 'total') r = sum; else r = nonnull ? sum / nonnull : null;
        out[keyed[i].i] = r;
      }
      return;
    }
    for (let i = 0; i < m; i++) { const [s, e] = bounds(i); const acc = mk(); for (let j = s; j <= e; j++) acc.step(argv(j, 0)); out[keyed[i].i] = s > e ? null : acc.res(); }
  }

  /** run a plan: returns { rows } ; env supplies db, txn */
  function run(plan, env, opts) {
    const ctx = ctxOf(env.db, opts); const op = buildOp(plan, [], ctx);
    env = Object.assign({ outer: [], cteRows: new Map(), work: new Map(), subCache: new Map() }, env);
    return Array.from(op.run(env));
  }
  /** lazily iterate (used by DML to materialise) */
  function iterate(plan, env, opts) { const ctx = ctxOf(env.db, opts); const op = buildOp(plan, [], ctx); env = Object.assign({ outer: [], cteRows: new Map(), work: new Map(), subCache: new Map() }, env); return op.run(env); }
  /** compile a row-level expression over named columns (CHECK constraints, UPDATE SET): returns (row, env) => value */
  function compileRowExpr(e, cols, db) { const ctx = ctxOf(db, {}); return cx(e, [mapOf(cols)], ctx); }

  return { run, iterate, cx, evalConst, compileRowExpr, mapOf, cmpKey, castValue, truthy, tv };
});
