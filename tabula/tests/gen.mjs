// Random schema, data and query generation for the differential tests. Everything is seeded and deterministic.
// The generator only emits SQL whose meaning SQLite and Tabula define identically (see the README for the intentional divergences it avoids):
// typed expressions, parenthesised everywhere, quarter-multiple REALs (so sums are exact), ORDER BY always ends in every output column
// (a total order) when LIMIT is used, no bare columns in aggregate queries, scalar subqueries that return at most one row.
import { rng } from './lib.mjs';

const TEXTS = ['a', 'b', 'ab', 'abc', 'x', 'xy', 'b1', 'Ab', 'zz', ''];
const PATS = ['a%', '%b', '%b%', '_b%', 'a_', '%', 'x%', '%z', 'AB%', '_'];
export const pick = (r, a) => a[Math.floor(r() * a.length)];
const chance = (r, p) => r() < p;
const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));

export function makeSchema(r) {
  const nt = int(r, 2, 4), tables = [];
  for (let i = 0; i < nt; i++) {
    const cols = [{ name: 'id', type: 'int', pk: true }, { name: 'a', type: 'int' }, { name: 'b', type: 'int' }, { name: 'c', type: 'real' }, { name: 's', type: 'text' }];
    if (i > 0) cols.push({ name: 'r', type: 'int', fk: pick(r, tables).name });
    const n = pick(r, [0, 1, 3, 8, 15, 30, 45, 60]);
    tables.push({ name: 't' + (i + 1), cols, n, data: [], indexes: [] });
  }
  for (const t of tables) {
    for (let k = 1; k <= t.n; k++) {
      const row = t.cols.map((c) => {
        if (c.pk) return k;
        const nullP = 0.18;
        if (c.type === 'int') { if (c.fk) { const p = tables.find((x) => x.name === c.fk); return chance(r, 0.12) || p.n === 0 ? null : int(r, 1, p.n); } return chance(r, nullP) ? null : int(r, -5, 12); }
        if (c.type === 'real') return chance(r, nullP) ? null : int(r, -20, 40) / 4;
        return chance(r, nullP) ? null : pick(r, TEXTS);
      });
      t.data.push(row);
    }
    const cand = t.cols.filter((c) => !c.pk).map((c) => c.name);
    const ni = pick(r, [0, 1, 1, 2, 3]);
    for (let k = 0; k < ni; k++) { const cols = chance(r, 0.25) ? [pick(r, cand), pick(r, cand)].filter((x, i, a) => a.indexOf(x) === i) : [pick(r, cand)]; const key = cols.join('_'); if (!t.indexes.some((x) => x.key === key)) t.indexes.push({ name: `i_${t.name}_${key}`, cols, key }); }
  }
  return { tables };
}
const lit = (v) => v === null ? 'NULL' : typeof v === 'string' ? `'${v}'` : String(v);
/** SQL that creates the schema and loads the data (the same text goes to both engines) */
export function setupSql(schema) {
  const out = [];
  for (const t of schema.tables) {
    out.push(`CREATE TABLE ${t.name} (${t.cols.map((c) => `${c.name} ${c.type === 'int' ? 'INTEGER' : c.type === 'real' ? 'REAL' : 'TEXT'}${c.pk ? ' PRIMARY KEY' : ''}`).join(', ')})`);
    for (const ix of t.indexes) out.push(`CREATE INDEX ${ix.name} ON ${t.name} (${ix.cols.join(', ')})`);
    for (let i = 0; i < t.data.length; i += 20) out.push(`INSERT INTO ${t.name} VALUES ${t.data.slice(i, i + 20).map((row) => '(' + row.map(lit).join(', ') + ')').join(', ')}`);
  }
  return out;
}

export function makeQueryGen(r, schema) {
  let aliasN = 0;
  const T = schema.tables;
  const colsOf = (scope, type) => { const o = []; for (const rv of scope) for (const c of rv.cols) if (type === 'num' ? c.type !== 'text' : c.type === type) o.push(`${rv.alias}.${c.name}`); return o; };
  const NUMTYPES = ['int', 'real'];

  function sub(scope, kind, depth) { // a subquery over one fresh table; may be correlated with the outer scope
    const t = pick(r, T), alias = 'q' + (++aliasN), inner = [{ alias, cols: t.cols }];
    const both = inner.concat(scope);
    let where = '';
    if (chance(r, 0.75)) { const conds = []; // prefer a correlation
      const oi = colsOf(scope, 'int'), ii = colsOf(inner, 'int');
      if (oi.length && chance(r, 0.7)) conds.push(`(${pick(r, ii)} ${pick(r, ['=', '=', '<', '>='])} ${pick(r, oi)})`);
      if (chance(r, 0.5)) conds.push(boolExpr(inner, depth + 1, true)); if (!conds.length) conds.push(boolExpr(inner, depth + 1, true));
      where = ' WHERE ' + conds.join(' AND '); }
    return { t, alias, inner, where, both };
  }
  function scalarSub(scope, type, depth) {
    const s = sub(scope, 'scalar', depth);
    if (type === 'int') { const f = pick(r, ['max', 'min', 'count', 'sum']); const col = pick(r, colsOf(s.inner, 'int')); return f === 'count' ? `(SELECT count(${chance(r, 0.5) ? '*' : col}) FROM ${s.t.name} ${s.alias}${s.where})` : `(SELECT ${f}(${col}) FROM ${s.t.name} ${s.alias}${s.where})`; }
    if (type === 'real') return `(SELECT ${pick(r, ['max', 'min', 'sum'])}(${pick(r, colsOf(s.inner, 'real'))}) FROM ${s.t.name} ${s.alias}${s.where})`;
    return `(SELECT ${pick(r, ['max', 'min'])}(${pick(r, colsOf(s.inner, 'text'))}) FROM ${s.t.name} ${s.alias}${s.where})`;
  }
  function intExpr(scope, d, noSub) {
    const cs = colsOf(scope, 'int');
    if (d <= 0 || chance(r, 0.25)) return cs.length && chance(r, 0.8) ? pick(r, cs) : String(int(r, -3, 9));
    switch (int(r, 0, 15)) {
      case 0: return `(${intExpr(scope, d - 1, noSub)} + ${intExpr(scope, d - 1, noSub)})`;
      case 1: return `(${intExpr(scope, d - 1, noSub)} - ${intExpr(scope, d - 1, noSub)})`;
      case 2: return `(${intExpr(scope, d - 1, noSub)} * ${int(r, -3, 4)})`;
      case 3: return `(${intExpr(scope, d - 1, noSub)} / ${pick(r, [2, 3, -2, 5, 0, intExpr(scope, 0)])})`;
      case 4: return `(${intExpr(scope, d - 1, noSub)} % ${pick(r, [2, 3, 4, 5, 0])})`;
      case 5: return `abs(${intExpr(scope, d - 1, noSub)})`;
      case 6: return `length(${textExpr(scope, d - 1, noSub)})`;
      case 7: return `coalesce(${intExpr(scope, d - 1, noSub)}, ${intExpr(scope, d - 1, noSub)})`;
      case 8: return `(CASE WHEN ${boolExpr(scope, d - 1, noSub)} THEN ${intExpr(scope, d - 1, noSub)} ELSE ${intExpr(scope, d - 1, noSub)} END)`;
      case 9: return `nullif(${intExpr(scope, d - 1, noSub)}, ${intExpr(scope, d - 1, noSub)})`;
      case 10: return noSub ? String(int(r, 0, 5)) : scalarSub(scope, 'int', d);
      case 11: return `CAST(${realExpr(scope, d - 1, noSub)} AS INTEGER)`;
      case 12: return `instr(${textExpr(scope, d - 1, noSub)}, ${textExpr(scope, 0, noSub)})`;
      case 13: return `(- ${intExpr(scope, d - 1, noSub)})`;
      case 14: return `(CASE ${intExpr(scope, d - 1, noSub)} WHEN ${int(r, 0, 5)} THEN ${intExpr(scope, 0, noSub)} WHEN ${int(r, 0, 5)} THEN ${int(r, 0, 9)} ELSE ${int(r, 0, 3)} END)`;
      default: return cs.length ? pick(r, cs) : '1';
    }
  }
  function realExpr(scope, d, noSub) {
    const cs = colsOf(scope, 'real');
    if (d <= 0 || chance(r, 0.3)) return cs.length && chance(r, 0.8) ? pick(r, cs) : `${int(r, -8, 16) / 4}`.replace(/^(-?\d+)$/, '$1.0');
    switch (int(r, 0, 7)) {
      case 0: return `(${realExpr(scope, d - 1, noSub)} + ${chance(r, 0.5) ? realExpr(scope, d - 1, noSub) : intExpr(scope, d - 1, noSub)})`;
      case 1: return `(${realExpr(scope, d - 1, noSub)} - ${realExpr(scope, d - 1, noSub)})`;
      case 2: return `(${realExpr(scope, d - 1, noSub)} * ${pick(r, ['2', '0.5', '-1.5', '3'])})`;
      case 3: return `(${realExpr(scope, d - 1, noSub)} / ${pick(r, ['2', '4', '0.5'])})`;
      case 4: return `abs(${realExpr(scope, d - 1, noSub)})`;
      case 5: return `coalesce(${realExpr(scope, d - 1, noSub)}, ${realExpr(scope, d - 1, noSub)})`;
      case 6: return `CAST(${intExpr(scope, d - 1, noSub)} AS REAL)`;
      default: return noSub || chance(r, 0.6) ? (cs.length ? pick(r, cs) : '1.5') : scalarSub(scope, 'real', d);
    }
  }
  function textExpr(scope, d, noSub) {
    const cs = colsOf(scope, 'text');
    if (d <= 0 || chance(r, 0.3)) return cs.length && chance(r, 0.75) ? pick(r, cs) : `'${pick(r, TEXTS)}'`;
    switch (int(r, 0, 9)) {
      case 0: return `upper(${textExpr(scope, d - 1, noSub)})`;
      case 1: return `lower(${textExpr(scope, d - 1, noSub)})`;
      case 2: return `substr(${textExpr(scope, d - 1, noSub)}, ${int(r, -3, 4)}${chance(r, 0.7) ? ', ' + int(r, -1, 4) : ''})`;
      case 3: return `(${textExpr(scope, d - 1, noSub)} || ${textExpr(scope, d - 1, noSub)})`;
      case 4: return `(${textExpr(scope, d - 1, noSub)} || ${intExpr(scope, d - 1, noSub)})`;
      case 5: return `coalesce(${textExpr(scope, d - 1, noSub)}, ${textExpr(scope, d - 1, noSub)})`;
      case 6: return `replace(${textExpr(scope, d - 1, noSub)}, '${pick(r, ['a', 'b', 'x'])}', '${pick(r, ['z', 'Q', ''])}')`;
      case 7: return `trim(${textExpr(scope, d - 1, noSub)})`;
      case 8: return `(CASE WHEN ${boolExpr(scope, d - 1, noSub)} THEN ${textExpr(scope, d - 1, noSub)} ELSE ${textExpr(scope, d - 1, noSub)} END)`;
      default: return noSub ? `'${pick(r, TEXTS)}'` : scalarSub(scope, 'text', d);
    }
  }
  function boolExpr(scope, d, noSub) {
    if (d <= 0) return cmp(scope, 0, noSub);
    switch (int(r, 0, 14)) {
      case 0: return `(${boolExpr(scope, d - 1, noSub)} AND ${boolExpr(scope, d - 1, noSub)})`;
      case 1: return `(${boolExpr(scope, d - 1, noSub)} OR ${boolExpr(scope, d - 1, noSub)})`;
      case 2: return `(NOT ${boolExpr(scope, d - 1, noSub)})`;
      case 3: { const t = pick(r, ['int', 'real', 'text']); const e = ex(t, scope, d - 1, noSub); return `(${e} IS ${chance(r, 0.5) ? 'NOT ' : ''}NULL)`; }
      case 4: { const e = intExpr(scope, d - 1, noSub); return `(${e} ${chance(r, 0.3) ? 'NOT ' : ''}IN (${Array.from({ length: int(r, 1, 4) }, () => chance(r, 0.15) ? 'NULL' : intExpr(scope, 0, noSub)).join(', ')}))`; }
      case 5: return `(${textExpr(scope, d - 1, noSub)} ${chance(r, 0.25) ? 'NOT ' : ''}LIKE '${pick(r, PATS)}')`;
      case 6: { const t = pick(r, ['int', 'real']); return `(${ex(t, scope, d - 1, noSub)} BETWEEN ${ex(t, scope, 0, noSub)} AND ${ex(t, scope, 0, noSub)})`; }
      case 7: if (noSub) return cmp(scope, d - 1, noSub); { const s = sub(scope, 'exists', d); return `(${chance(r, 0.3) ? 'NOT ' : ''}EXISTS (SELECT 1 FROM ${s.t.name} ${s.alias}${s.where}))`; }
      case 8: if (noSub) return cmp(scope, d - 1, noSub); { const s = sub(scope, 'in', d); const col = pick(r, colsOf(s.inner, 'int')); return `(${intExpr(scope, d - 1, noSub)} ${chance(r, 0.3) ? 'NOT ' : ''}IN (SELECT ${col} FROM ${s.t.name} ${s.alias}${s.where}))`; }
      case 9: { const t = pick(r, ['int', 'text']); return `(${ex(t, scope, d - 1, noSub)} IS ${chance(r, 0.3) ? 'NOT ' : ''}${ex(t, scope, d - 1, noSub)})`; }
      default: return cmp(scope, d - 1, noSub);
    }
  }
  const ex = (t, scope, d, noSub) => t === 'int' ? intExpr(scope, d, noSub) : t === 'real' ? realExpr(scope, d, noSub) : textExpr(scope, d, noSub);
  function cmp(scope, d, noSub) {
    const t = pick(r, ['int', 'int', 'real', 'text']); const op = pick(r, ['=', '<>', '<', '<=', '>', '>=']);
    if (t === 'int' && chance(r, 0.25)) return `(${intExpr(scope, d, noSub)} ${op} ${realExpr(scope, 0, noSub)})`;
    return `(${ex(t, scope, d, noSub)} ${op} ${ex(t, scope, d, noSub)})`;
  }

  // ---- FROM clauses
  function fromClause(maxTables) {
    const n = int(r, 1, maxTables), scope = []; let sql = '';
    for (let i = 0; i < n; i++) {
      const t = pick(r, T), alias = 'x' + (++aliasN);
      let item, cols = t.cols;
      if (chance(r, 0.12)) { // derived table
        const inner = [{ alias: 'z' + (++aliasN), cols: t.cols }]; const w = chance(r, 0.6) ? ' WHERE ' + boolExpr(inner, 1, true) : '';
        item = `(SELECT * FROM ${t.name} ${inner[0].alias}${w}) ${alias}`;
      } else item = `${t.name} ${alias}`;
      if (i === 0) { sql = item; scope.push({ alias, cols }); continue; }
      const kind = pick(r, ['JOIN', 'JOIN', 'LEFT JOIN', 'LEFT JOIN', 'CROSS JOIN', ',']);
      scope.push({ alias, cols });
      if (kind === 'CROSS JOIN' || kind === ',') { if (scope.length > 3 && chance(r, 0.7)) { sql += ` JOIN ${item} ON ${equiOn(scope)}`; } else sql += kind === ',' ? `, ${item}` : ` CROSS JOIN ${item}`; }
      else sql += ` ${kind} ${item} ON ${chance(r, 0.8) ? equiOn(scope) : boolExpr(scope, 1, true)}`;
    }
    return { sql, scope };
  }
  function equiOn(scope) {
    const last = scope[scope.length - 1], prev = pick(r, scope.slice(0, -1));
    const lc = colsOf([last], 'int'), pc = colsOf([prev], 'int');
    let on = `${pick(r, lc)} = ${pick(r, pc)}`;
    // follow a foreign key when there is one
    const fkc = last.cols.find((c) => c.fk && prev.cols === T.find((t) => t.name === c.fk)?.cols); if (fkc && chance(r, 0.7)) on = `${last.alias}.${fkc.name} = ${prev.alias}.id`;
    const pfk = prev.cols.find((c) => c.fk && last.cols === T.find((t) => t.name === c.fk)?.cols); if (pfk && chance(r, 0.7)) on = `${prev.alias}.${pfk.name} = ${last.alias}.id`;
    if (chance(r, 0.25)) on += ` AND ${boolExpr([last, prev], 1, true)}`;
    return on;
  }
  const TYPECOL = { int: ['int', 'text', 'real'] };

  // ---- complete queries
  /** returns { sql, ordered } */
  function select(opts) {
    opts = opts || {}; const { sql: from, scope } = fromClause(opts.maxTables || 3);
    const where = chance(r, 0.6) ? ' WHERE ' + boolExpr(scope, int(r, 1, 3)) : '';
    const sig = opts.sig; // required output types for compound members
    const kind = opts.kind || pick(r, ['plain', 'plain', 'plain', 'agg', 'agg', 'window', 'distinct']);
    if (kind === 'agg' && !sig) return aggQuery(scope, from, where, opts);
    if (kind === 'window' && !sig) return windowQuery(scope, from, where, opts);
    const n = sig ? sig.length : int(r, 1, 4); const items = [];
    for (let i = 0; i < n; i++) items.push(ex(sig ? sig[i] : pick(r, ['int', 'int', 'real', 'text']), scope, int(r, 0, 3)));
    const distinct = kind === 'distinct' || (sig && chance(r, 0.2));
    let q = `SELECT ${distinct ? 'DISTINCT ' : ''}${items.map((x, i) => `${x} AS o${i + 1}`).join(', ')} FROM ${from}${where}`;
    return finish(q, n, opts);
  }
  function finish(q, n, opts) {
    if (opts.noOrder) return { sql: q, ordered: false, n };
    if (chance(r, 0.4)) { const ords = []; for (let i = 0; i < int(r, 0, 2); i++) ords.push(`${int(r, 1, n)}${chance(r, 0.5) ? ' DESC' : ''}${chance(r, 0.15) ? pick(r, [' NULLS FIRST', ' NULLS LAST']) : ''}`); for (let i = 1; i <= n; i++) ords.push(String(i)); q += ` ORDER BY ${ords.join(', ')}`; if (chance(r, 0.6)) { q += ` LIMIT ${int(r, 0, 12)}`; if (chance(r, 0.4)) q += ` OFFSET ${int(r, 0, 5)}`; } return { sql: q, ordered: true, n }; }
    return { sql: q, ordered: false, n };
  }
  function aggQuery(scope, from, where, opts) {
    const gcols = [...new Set(Array.from({ length: int(r, 0, 2) }, () => pick(r, colsOf(scope, 'int').concat(colsOf(scope, 'text')))))];
    const gexpr = gcols.map((g) => chance(r, 0.25) && !g.endsWith('.s') ? `(${g} % 3)` : g);
    const aggs = [];
    for (let i = 0; i < int(r, 1, 3); i++) {
      const f = pick(r, ['count', 'count', 'sum', 'avg', 'min', 'max', 'countd', 'sumd']);
      const ty = pick(r, ['int', 'int', 'real']);
      const arg = ex(ty, scope, int(r, 0, 1), true);
      if (f === 'count') aggs.push(chance(r, 0.4) ? 'count(*)' : `count(${arg})`);
      else if (f === 'countd') aggs.push(`count(DISTINCT ${arg})`);
      else if (f === 'sumd') aggs.push(`sum(DISTINCT ${ex('int', scope, 0, true)})`);
      else if (f === 'min' || f === 'max') aggs.push(`${f}(${pick(r, [arg, textExpr(scope, 0, true)])})`);
      else aggs.push(`${f}(${arg})`);
    }
    const items = gexpr.concat(aggs).map((x, i) => `${x} AS o${i + 1}`);
    let q = `SELECT ${items.join(', ')} FROM ${from}${where}${gexpr.length ? ' GROUP BY ' + gexpr.join(', ') : ''}`;
    if (gexpr.length && chance(r, 0.35)) q += ` HAVING ${pick(r, [`count(*) ${pick(r, ['>', '>=', '<'])} ${int(r, 0, 4)}`, `max(${pick(r, colsOf(scope, 'int'))}) ${pick(r, ['>', '<'])} ${int(r, -2, 8)}`, `sum(${pick(r, colsOf(scope, 'int'))}) IS NOT NULL`])}`;
    return finish(q, items.length, opts);
  }
  function windowQuery(scope, from, where, opts) {
    const ints = colsOf(scope, 'int'); const first = scope[0].alias + '.id';
    const parts = chance(r, 0.6) ? `PARTITION BY ${pick(r, ints)}` : '';
    const mkWin = () => {
      const ordTotal = `ORDER BY ${pick(r, ints)}, ${first}`; // total only if ids unique per row: with joins the first table's id repeats, so combine all ids below
      const allIds = scope.map((s) => s.alias + '.id').join(', ');
      const total = `ORDER BY ${pick(r, ints)}${chance(r, 0.3) ? ' DESC' : ''}, ${allIds}`; void ordTotal;
      switch (int(r, 0, 8)) {
        case 0: return `row_number() OVER (${parts} ${total})`;
        case 1: return `rank() OVER (${parts} ORDER BY ${pick(r, ints)})`;
        case 2: return `dense_rank() OVER (${parts} ORDER BY ${pick(r, ints)} DESC)`;
        case 3: return `sum(${pick(r, ints)}) OVER (${parts} ORDER BY ${pick(r, ints)})`;
        case 4: return `count(*) OVER (${parts})`;
        case 5: return `sum(${pick(r, ints)}) OVER (${parts} ${total} ROWS BETWEEN ${pick(r, ['UNBOUNDED PRECEDING', '1 PRECEDING', '2 PRECEDING'])} AND ${pick(r, ['CURRENT ROW', '1 FOLLOWING', 'UNBOUNDED FOLLOWING'])})`;
        case 6: return `${pick(r, ['lag', 'lead'])}(${pick(r, ints)}${chance(r, 0.4) ? ', ' + int(r, 1, 2) + ', -1' : ''}) OVER (${parts} ${total})`;
        case 7: return `${pick(r, ['min', 'max', 'avg'])}(${pick(r, ints)}) OVER (${parts})`;
        default: return `first_value(${pick(r, ints)}) OVER (${parts} ${total})`;
      }
    };
    const items = [pick(r, ints)]; for (let i = 0; i < int(r, 1, 2); i++) items.push(mkWin());
    return finish(`SELECT ${items.map((x, i) => `${x} AS o${i + 1}`).join(', ')} FROM ${from}${where}`, items.length, opts);
  }
  function compound() {
    const sig = Array.from({ length: int(r, 1, 3) }, () => pick(r, ['int', 'int', 'text', 'real']));
    const k = int(r, 2, 3); let sql = '';
    for (let i = 0; i < k; i++) {
      const m = select({ sig, noOrder: true, maxTables: 2, kind: 'plain' });
      sql += (i ? ` ${pick(r, ['UNION', 'UNION ALL', 'INTERSECT', 'EXCEPT'])} ` : '') + m.sql;
    }
    const n = sig.length;
    if (chance(r, 0.5)) { sql += ' ORDER BY ' + Array.from({ length: n }, (_, i) => `${i + 1}${chance(r, 0.3) ? ' DESC' : ''}`).join(', '); if (chance(r, 0.5)) sql += ` LIMIT ${int(r, 0, 10)}`; return { sql, ordered: true, n }; }
    return { sql, ordered: false, n };
  }
  function cte() {
    const t = pick(r, T), kind = pick(r, ['plain', 'rec', 'two']);
    if (kind === 'rec') {
      const lim = int(r, 1, 8); const col = pick(r, ['n * 2 + 1', 'n + 1', 'n + 2']);
      const sql = `WITH RECURSIVE cnt(n) AS (SELECT ${int(r, 0, 3)} UNION ${pick(r, ['ALL', ''])} SELECT ${col} FROM cnt WHERE n < ${lim}) SELECT n, (n % 3) AS m FROM cnt`;
      return { sql: sql + (chance(r, 0.5) ? ' ORDER BY 1, 2' : ''), ordered: /ORDER BY/.test(sql) || false, n: 2, fix: true };
    }
    const a1 = 'w' + (++aliasN); const inner = [{ alias: 'y' + (++aliasN), cols: t.cols }];
    let sql = `WITH c1 AS (SELECT ${inner[0].alias}.id AS cid, ${intExpr(inner, 1, true)} AS cv, ${textExpr(inner, 1, true)} AS ct FROM ${t.name} ${inner[0].alias} WHERE ${boolExpr(inner, 1, true)})`;
    if (kind === 'two') sql += `, c2 AS (SELECT cid, cv + 1 AS cw FROM c1 WHERE cv IS NOT NULL)`;
    const useC = kind === 'two' ? 'c2' : 'c1';
    const t2 = pick(r, T);
    sql += ` SELECT ${a1}.cid AS o1, ${kind === 'two' ? a1 + '.cw' : a1 + '.cv'} AS o2, ${pick(r, ['x9.a', 'x9.id', 'x9.b'])} AS o3 FROM ${useC} ${a1} ${pick(r, ['JOIN', 'LEFT JOIN'])} ${t2.name} x9 ON x9.id = ${a1}.cid`;
    if (chance(r, 0.3)) sql += ` UNION ALL SELECT 0, 0, 0`;
    return { sql, ordered: false, n: 3 };
  }
  function query() {
    const d = r();
    if (d < 0.07) return compound();
    if (d < 0.14) return cte();
    return select();
  }
  return { query };
}

// ---- comparison helpers shared by the differential tests
export function normalise(rows, ordered) {
  const norm = rows.map((row) => row.map((v) => (v === true ? 1 : v === false ? 0 : typeof v === 'bigint' ? Number(v) : v)));
  if (!ordered) { const key = (row) => JSON.stringify(row.map((v) => (typeof v === 'number' ? Number(v.toPrecision(7)) : v))); norm.sort((a, b) => { const x = key(a), y = key(b); return x < y ? -1 : x > y ? 1 : 0; }); }
  return norm;
}
export function sameRows(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].length !== b[i].length) return false;
    for (let j = 0; j < a[i].length; j++) {
      const x = a[i][j], y = b[i][j];
      if (x === y) continue;
      if (typeof x === 'number' && typeof y === 'number') { if (Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y))) continue; }
      return false;
    }
  }
  return true;
}
export const showRows = (rows, n) => JSON.stringify(rows.slice(0, n || 6));
