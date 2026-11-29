/* GRIDLINE - functions.js : the function library (~100 functions). Each entry: {f, min, max, sig, desc, lazy?, errs?}.
 *   f(args, ctx)            args are evaluated values: scalars, Range views or XlArrays; error scalars short-circuit unless def.errs
 *   lazy f(nodes, ctx, ev)  receives AST nodes and an evaluator, so only the taken branch runs (IF, IFS, IFERROR, CHOOSE, SWITCH)
 * Pure; runs in the page and under node. */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('./values.js') : root.Gridline.values, isNode ? require('./fmt.js') : root.Gridline.fmt);
  if (isNode) module.exports = api; else { root.Gridline = root.Gridline || {}; root.Gridline.functions = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (V, fmt) {
  'use strict';
  const { ERR, XlError, Range, XlArray, Spark, isErr, isGrid, grid1, toArray, toNum, toStr, toBool, compare, looseEq, typeRank } = V;
  const table = Object.create(null);
  const def = (name, min, max, f, sig, desc, opts) => { table[name] = { name, f, min, max, sig, desc, ...opts }; };
  const alias = (to, from) => { table[to] = { ...table[from], name: to }; };

  /* ---------- argument helpers ---------- */
  /** scalar view of an argument: single-cell ranges/arrays unwrap, larger ones are a #VALUE! */
  const sc = (v) => (v instanceof Range ? (v.single ? (v.at(0, 0) ?? null) : ERR.VALUE) : v instanceof XlArray ? (v.data.length === 1 ? v.data[0] : ERR.VALUE) : v);
  const num = (v) => toNum(sc(v));
  const str = (v) => { v = sc(v); return isErr(v) ? v : toStr(v); };
  const opt = (a, i, d) => (a.length > i && a[i] !== null ? a[i] : d);
  const optNum = (a, i, d) => (a.length > i && a[i] !== null ? num(a[i]) : d);

  /** visit every number the way SUM does: numbers in ranges, coerced direct arguments. Returns an XlError or undefined. */
  function eachNum(args, cb) {
    for (const a of args) {
      if (a instanceof Range) {
        const sh = a.sheet;
        for (let c = a.c1; c <= a.c2; c++) {
          const col = sh.v[c]; if (col === undefined) continue;
          for (let r = a.r1, hi = Math.min(a.r2, col.length - 1); r <= hi; r++) { const v = col[r]; if (typeof v === 'number') cb(v); else if (v instanceof XlError) return v; }
        }
      } else if (a instanceof XlArray) {
        for (const v of a.data) { if (typeof v === 'number') cb(v); else if (v instanceof XlError) return v; }
      } else if (a !== null) { const n = toNum(a); if (isErr(n)) return n; cb(n); }
    }
  }
  /** visit raw cell values (ranges/arrays flattened); cb(v, fromGrid) */
  function eachVal(args, cb) {
    for (const a of args) {
      if (a instanceof Range) {
        const sh = a.sheet;
        for (let c = a.c1; c <= a.c2; c++) { const col = sh.v[c]; if (col === undefined) continue; for (let r = a.r1, hi = Math.min(a.r2, col.length - 1); r <= hi; r++) { const v = col[r]; if (v !== undefined) cb(v, true); } }
      } else if (a instanceof XlArray) { for (const v of a.data) cb(v, true); } else cb(a, false);
    }
  }
  function numList(args) { const out = []; const e = eachNum(args, (n) => out.push(n)); return e || out; }
  const flat = (v) => (isGrid(v) ? toArray(v).data : [v]);

  /** COUNTIF-style criterion -> predicate */
  function wildRe(p) { return new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/~\*/g, '\u0001').replace(/~\?/g, '\u0002').replace(/\*/g, '[\\s\\S]*').replace(/\?/g, '[\\s\\S]').replace(/\u0001/g, '\\*').replace(/\u0002/g, '\\?') + '$', 'i'); }
  function criterion(c) {
    c = sc(c);
    if (typeof c === 'number') return (v) => typeof v === 'number' && v === c;
    if (typeof c === 'boolean') return (v) => v === c;
    if (c === null || c === undefined) return (v) => v === null || v === undefined || v === '';
    if (isErr(c)) return (v) => v instanceof XlError && v.code === c.code;
    const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(c), op = m[1] || '=', rest = m[2];
    const p = fmt.parseNumberText(rest);
    if (p && rest.trim() !== '') {
      const n = p.n;
      return (v) => {
        if (typeof v === 'string') { if (op === '=') return v.trim().toLowerCase() === rest.trim().toLowerCase(); if (op === '<>') return v.trim().toLowerCase() !== rest.trim().toLowerCase(); return false; }
        if (typeof v !== 'number') return op === '<>';
        switch (op) { case '=': return v === n; case '<>': return v !== n; case '<': return v < n; case '>': return v > n; case '<=': return v <= n; default: return v >= n; }
      };
    }
    if (op === '=' || op === '<>') {
      if (rest === '') return op === '=' ? (v) => v === null || v === undefined || v === '' : (v) => !(v === null || v === undefined || v === '');
      const re = wildRe(rest), eq = op === '=';
      return (v) => (typeof v === 'string' ? re.test(v) === eq : !eq);
    }
    const lo = rest.toLowerCase();
    return (v) => { if (typeof v !== 'string') return false; const x = v.toLowerCase(); switch (op) { case '<': return x < lo; case '>': return x > lo; case '<=': return x <= lo; default: return x >= lo; } };
  }
  /** iterate matches across paired (range, criterion) lists: cb(i, j) for every position where all criteria hold */
  function matchAll(pairs, cb) {
    const first = pairs[0][0]; if (!isGrid(first)) return ERR.VALUE;
    const rows = first.rows, cols = first.cols;
    const g = pairs.map(([r, c]) => ({ r, ok: criterion(c) }));
    for (const x of g) if (!isGrid(x.r) || x.r.rows !== rows || x.r.cols !== cols) return ERR.VALUE;
    for (let j = 0; j < cols; j++) for (let i = 0; i < rows; i++) {
      let ok = true;
      for (let k = 0; k < g.length; k++) { const v = g[k].r.at(i, j); if (!g[k].ok(v === undefined ? null : v)) { ok = false; break; } }
      if (ok) cb(i, j);
    }
  }
  const pairsFrom = (a, from) => { const p = []; for (let i = from; i + 1 < a.length; i += 2) p.push([a[i], a[i + 1]]); return p; };
  const numAt = (g, i, j) => { const v = g.at(i, j); return typeof v === 'number' ? v : null; };

  /* ================= math & aggregation ================= */
  def('SUM', 1, 255, (a) => { let s = 0; return eachNum(a, (n) => { s += n; }) || s; }, 'SUM(number1, [number2], ...)', 'Adds all the numbers in the arguments.');
  def('PRODUCT', 1, 255, (a) => { let s = 1; return eachNum(a, (n) => { s *= n; }) || s; }, 'PRODUCT(number1, [number2], ...)', 'Multiplies the numbers.');
  def('SUMSQ', 1, 255, (a) => { let s = 0; return eachNum(a, (n) => { s += n * n; }) || s; }, 'SUMSQ(number1, ...)', 'Sum of the squares.');
  def('AVERAGE', 1, 255, (a) => { let s = 0, k = 0; const e = eachNum(a, (n) => { s += n; k++; }); return e || (k ? s / k : ERR.DIV0); }, 'AVERAGE(number1, [number2], ...)', 'Arithmetic mean of the numbers.');
  def('MIN', 1, 255, (a) => { let m = Infinity; const e = eachNum(a, (n) => { if (n < m) m = n; }); return e || (m === Infinity ? 0 : m); }, 'MIN(number1, ...)', 'Smallest number.');
  def('MAX', 1, 255, (a) => { let m = -Infinity; const e = eachNum(a, (n) => { if (n > m) m = n; }); return e || (m === -Infinity ? 0 : m); }, 'MAX(number1, ...)', 'Largest number.');
  def('COUNT', 1, 255, (a) => { let k = 0; eachVal(a, (v, g) => { if (typeof v === 'number' || (!g && (typeof v === 'boolean' || (typeof v === 'string' && fmt.parseNumberText(v))))) k++; }); return k; }, 'COUNT(value1, ...)', 'Counts the cells that contain numbers.', { errs: true });
  def('COUNTA', 1, 255, (a) => { let k = 0; eachVal(a, (v) => { if (v !== null) k++; }); return k; }, 'COUNTA(value1, ...)', 'Counts the cells that are not empty.', { errs: true });
  def('COUNTBLANK', 1, 1, (a) => { const g = a[0]; if (!isGrid(g)) return 0; let k = 0; for (let i = 0; i < g.rows; i++) for (let j = 0; j < g.cols; j++) { const v = g.at(i, j); if (v === undefined || v === null || v === '') k++; } return k; }, 'COUNTBLANK(range)', 'Counts empty cells in a range.');
  def('COUNTIF', 2, 2, (a) => { let k = 0; return matchAll([[a[0], a[1]]], () => k++) || k; }, 'COUNTIF(range, criteria)', 'Counts cells that meet one condition.');
  def('COUNTIFS', 2, 254, (a) => { let k = 0; return matchAll(pairsFrom(a, 0), () => k++) || k; }, 'COUNTIFS(range1, criteria1, ...)', 'Counts cells that meet all conditions.');
  def('SUMIF', 2, 3, (a) => {
    const sumR = a.length > 2 ? a[2] : a[0]; if (!isGrid(sumR) || !isGrid(a[0])) return ERR.VALUE; let s = 0;
    return matchAll([[a[0], a[1]]], (i, j) => { const n = numAt(sumR, i, j); if (n !== null) s += n; }) || s;
  }, 'SUMIF(range, criteria, [sum_range])', 'Adds the cells that meet a condition.');
  def('SUMIFS', 3, 255, (a) => { let s = 0; return matchAll(pairsFrom(a, 1), (i, j) => { const n = numAt(a[0], i, j); if (n !== null) s += n; }) || s; }, 'SUMIFS(sum_range, range1, criteria1, ...)', 'Adds the cells that meet all conditions.');
  def('AVERAGEIF', 2, 3, (a) => {
    const avgR = a.length > 2 ? a[2] : a[0]; if (!isGrid(avgR)) return ERR.VALUE; let s = 0, k = 0;
    const e = matchAll([[a[0], a[1]]], (i, j) => { const n = numAt(avgR, i, j); if (n !== null) { s += n; k++; } }); return e || (k ? s / k : ERR.DIV0);
  }, 'AVERAGEIF(range, criteria, [average_range])', 'Averages the cells that meet a condition.');
  def('AVERAGEIFS', 3, 255, (a) => { let s = 0, k = 0; const e = matchAll(pairsFrom(a, 1), (i, j) => { const n = numAt(a[0], i, j); if (n !== null) { s += n; k++; } }); return e || (k ? s / k : ERR.DIV0); }, 'AVERAGEIFS(average_range, range1, criteria1, ...)', 'Averages the cells that meet all conditions.');
  def('MAXIFS', 3, 255, (a) => { let m = -Infinity; const e = matchAll(pairsFrom(a, 1), (i, j) => { const n = numAt(a[0], i, j); if (n !== null && n > m) m = n; }); return e || (m === -Infinity ? 0 : m); }, 'MAXIFS(max_range, range1, criteria1, ...)', 'Largest value among cells that meet all conditions.');
  def('MINIFS', 3, 255, (a) => { let m = Infinity; const e = matchAll(pairsFrom(a, 1), (i, j) => { const n = numAt(a[0], i, j); if (n !== null && n < m) m = n; }); return e || (m === Infinity ? 0 : m); }, 'MINIFS(min_range, range1, criteria1, ...)', 'Smallest value among cells that meet all conditions.');
  def('SUMPRODUCT', 1, 30, (a) => {
    const g = a.map((x) => toArray(grid1(x))); const n = g[0].data.length;
    for (const x of g) if (x.rows !== g[0].rows || x.cols !== g[0].cols) return ERR.VALUE;
    let s = 0;
    for (let k = 0; k < n; k++) { let p = 1; for (const x of g) { const v = x.data[k]; if (v instanceof XlError) return v; p *= typeof v === 'number' ? v : (typeof v === 'boolean' ? 0 : 0); } s += p; }
    return s;
  }, 'SUMPRODUCT(array1, [array2], ...)', 'Multiplies arrays element by element and adds the products.');

  const digits = (a, i) => { const d = optNum(a, i, 0); return isErr(d) ? d : Math.trunc(d); };
  def('ROUND', 1, 2, (a) => { const n = num(a[0]), d = digits(a, 1); return isErr(n) ? n : isErr(d) ? d : fmt.round(n, d); }, 'ROUND(number, [digits])', 'Rounds half away from zero.');
  def('ROUNDUP', 1, 2, (a) => { const n = num(a[0]), d = digits(a, 1); if (isErr(n)) return n; if (isErr(d)) return d; const p = 10 ** d, x = Math.abs(n) * p; return Math.sign(n) * Math.ceil(Number(x.toPrecision(14))) / p; }, 'ROUNDUP(number, [digits])', 'Rounds away from zero.');
  def('ROUNDDOWN', 1, 2, (a) => { const n = num(a[0]), d = digits(a, 1); if (isErr(n)) return n; if (isErr(d)) return d; const p = 10 ** d, x = Math.abs(n) * p; return Math.sign(n) * Math.floor(Number(x.toPrecision(14))) / p; }, 'ROUNDDOWN(number, [digits])', 'Rounds toward zero.');
  def('TRUNC', 1, 2, (a) => table.ROUNDDOWN.f(a), 'TRUNC(number, [digits])', 'Truncates to an integer or given digits.');
  def('CEILING', 1, 2, (a) => { const n = num(a[0]), s = optNum(a, 1, 1); if (isErr(n)) return n; if (isErr(s)) return s; return s === 0 ? 0 : Math.ceil(n / s) * s; }, 'CEILING(number, [significance])', 'Rounds up to a multiple.');
  def('FLOOR', 1, 2, (a) => { const n = num(a[0]), s = optNum(a, 1, 1); if (isErr(n)) return n; if (isErr(s)) return s; return s === 0 ? ERR.DIV0 : Math.floor(n / s) * s; }, 'FLOOR(number, [significance])', 'Rounds down to a multiple.');
  const unary = (name, fn, sig, desc) => def(name, 1, 1, (a) => { const n = num(a[0]); if (isErr(n)) return n; const r = fn(n); return isNaN(r) ? ERR.NUM : r; }, sig, desc);
  unary('ABS', Math.abs, 'ABS(number)', 'Absolute value.');
  unary('SQRT', (n) => (n < 0 ? NaN : Math.sqrt(n)), 'SQRT(number)', 'Square root.');
  unary('INT', Math.floor, 'INT(number)', 'Rounds down to the nearest integer.');
  unary('SIGN', Math.sign, 'SIGN(number)', '1, 0 or -1 by the sign of the number.');
  unary('EXP', Math.exp, 'EXP(number)', 'e raised to a power.');
  unary('LN', (n) => (n <= 0 ? NaN : Math.log(n)), 'LN(number)', 'Natural logarithm.');
  unary('LOG10', (n) => (n <= 0 ? NaN : Math.log10(n)), 'LOG10(number)', 'Base-10 logarithm.');
  def('LOG', 1, 2, (a) => { const n = num(a[0]), b = optNum(a, 1, 10); if (isErr(n)) return n; if (isErr(b)) return b; return n <= 0 || b <= 0 || b === 1 ? ERR.NUM : Math.log(n) / Math.log(b); }, 'LOG(number, [base])', 'Logarithm to a base (default 10).');
  def('POWER', 2, 2, (a) => { const x = num(a[0]), y = num(a[1]); if (isErr(x)) return x; if (isErr(y)) return y; const r = Math.pow(x, y); return isFinite(r) ? r : ERR.NUM; }, 'POWER(number, power)', 'Raises a number to a power.');
  def('MOD', 2, 2, (a) => { const x = num(a[0]), y = num(a[1]); if (isErr(x)) return x; if (isErr(y)) return y; return y === 0 ? ERR.DIV0 : x - y * Math.floor(x / y); }, 'MOD(number, divisor)', 'Remainder after division (sign of the divisor).');
  def('PI', 0, 0, () => Math.PI, 'PI()', 'The constant pi.');

  /* ================= statistics ================= */
  def('MEDIAN', 1, 255, (a) => { const l = numList(a); if (isErr(l)) return l; if (!l.length) return ERR.NUM; l.sort((x, y) => x - y); const m = l.length >> 1; return l.length % 2 ? l[m] : (l[m - 1] + l[m]) / 2; }, 'MEDIAN(number1, ...)', 'Middle value.');
  def('MODE', 1, 255, (a) => { const l = numList(a); if (isErr(l)) return l; const cnt = new Map(); let best = null, bc = 1; for (const x of l) { const c = (cnt.get(x) || 0) + 1; cnt.set(x, c); if (c > bc) { bc = c; best = x; } } return best === null ? ERR.NA : best; }, 'MODE(number1, ...)', 'Most frequent value.');
  const variance = (a, sample) => { const l = numList(a); if (isErr(l)) return l; const n = l.length; if (n < (sample ? 2 : 1)) return ERR.DIV0; const mean = l.reduce((s, x) => s + x, 0) / n; return l.reduce((s, x) => s + (x - mean) ** 2, 0) / (sample ? n - 1 : n); };
  const withSqrt = (v) => (isErr(v) ? v : Math.sqrt(v));
  def('VAR', 1, 255, (a) => variance(a, true), 'VAR(number1, ...)', 'Sample variance.');
  def('VARP', 1, 255, (a) => variance(a, false), 'VARP(number1, ...)', 'Population variance.');
  def('STDEV', 1, 255, (a) => withSqrt(variance(a, true)), 'STDEV(number1, ...)', 'Sample standard deviation.');
  def('STDEVP', 1, 255, (a) => withSqrt(variance(a, false)), 'STDEVP(number1, ...)', 'Population standard deviation.');
  alias('VAR.S', 'VAR'); alias('VAR.P', 'VARP'); alias('STDEV.S', 'STDEV'); alias('STDEV.P', 'STDEVP');
  def('LARGE', 2, 2, (a) => { const l = numList([a[0]]); const k = num(a[1]); if (isErr(l)) return l; if (isErr(k)) return k; if (k < 1 || k > l.length) return ERR.NUM; l.sort((x, y) => y - x); return l[Math.ceil(k) - 1]; }, 'LARGE(array, k)', 'The k-th largest value.');
  def('SMALL', 2, 2, (a) => { const l = numList([a[0]]); const k = num(a[1]); if (isErr(l)) return l; if (isErr(k)) return k; if (k < 1 || k > l.length) return ERR.NUM; l.sort((x, y) => x - y); return l[Math.ceil(k) - 1]; }, 'SMALL(array, k)', 'The k-th smallest value.');
  def('RANK', 2, 3, (a) => { const x = num(a[0]), ord = optNum(a, 2, 0); if (isErr(x)) return x; const l = numList([a[1]]); if (isErr(l)) return l; if (!l.includes(x)) return ERR.NA; let r = 1; for (const v of l) if (ord ? v < x : v > x) r++; return r; }, 'RANK(number, ref, [order])', 'Rank of a number in a list (0 = descending).');
  def('PERCENTILE', 2, 2, (a) => { const l = numList([a[0]]), k = num(a[1]); if (isErr(l)) return l; if (isErr(k)) return k; if (!l.length || k < 0 || k > 1) return ERR.NUM; l.sort((x, y) => x - y); const p = k * (l.length - 1), lo = Math.floor(p); return l[lo] + (l[Math.min(lo + 1, l.length - 1)] - l[lo]) * (p - lo); }, 'PERCENTILE(array, k)', 'k-th percentile, k from 0 to 1.');
  def('CORREL', 2, 2, (a) => {
    const x = toArray(grid1(a[0])).data, y = toArray(grid1(a[1])).data; if (x.length !== y.length) return ERR.NA;
    const px = [], py = []; for (let i = 0; i < x.length; i++) if (typeof x[i] === 'number' && typeof y[i] === 'number') { px.push(x[i]); py.push(y[i]); }
    const n = px.length; if (n < 2) return ERR.DIV0; const mx = px.reduce((s, v) => s + v, 0) / n, my = py.reduce((s, v) => s + v, 0) / n; let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) { sxy += (px[i] - mx) * (py[i] - my); sxx += (px[i] - mx) ** 2; syy += (py[i] - my) ** 2; }
    return sxx && syy ? sxy / Math.sqrt(sxx * syy) : ERR.DIV0;
  }, 'CORREL(array1, array2)', 'Correlation coefficient of two series.');

  /* ================= logic ================= */
  def('IF', 2, 3, (nodes, ctx, ev) => {
    const c = ev(nodes[0]); if (isErr(c)) return c;
    if (c instanceof XlArray) {
      const t = toArray(grid1(ev(nodes[1]))), f = nodes.length > 2 ? toArray(grid1(ev(nodes[2]))) : grid1(false);
      return new XlArray(c.rows, c.cols, c.data.map((x, k) => { const b = toBool(x); return isErr(b) ? b : (b ? t : f).data[(b ? t : f).data.length === 1 ? 0 : k]; }));
    }
    const b = toBool(c); if (isErr(b)) return b;
    return b ? ev(nodes[1]) : (nodes.length > 2 ? ev(nodes[2]) : false);
  }, 'IF(condition, then, [else])', 'Returns one value if true and another if false.', { lazy: true });
  def('IFS', 2, 254, (nodes, ctx, ev) => {
    if (nodes.length % 2) return ERR.VALUE;
    for (let i = 0; i < nodes.length; i += 2) { const c = ev(nodes[i]); if (isErr(c)) return c; const b = toBool(c); if (isErr(b)) return b; if (b) return ev(nodes[i + 1]); }
    return ERR.NA;
  }, 'IFS(condition1, value1, [condition2, value2], ...)', 'First value whose condition is true.', { lazy: true });
  def('IFERROR', 2, 2, (nodes, ctx, ev) => { const v = ev(nodes[0]); return isErr(v) ? ev(nodes[1]) : v; }, 'IFERROR(value, value_if_error)', 'Replaces any error with a fallback.', { lazy: true });
  def('IFNA', 2, 2, (nodes, ctx, ev) => { const v = ev(nodes[0]); return v === ERR.NA ? ev(nodes[1]) : v; }, 'IFNA(value, value_if_na)', 'Replaces #N/A with a fallback.', { lazy: true });
  def('CHOOSE', 2, 255, (nodes, ctx, ev) => { const i = ev(nodes[0]); if (isErr(i)) return i; const n = toNum(i); if (isErr(n)) return n; const k = Math.floor(n); return k < 1 || k >= nodes.length ? ERR.VALUE : ev(nodes[k]); }, 'CHOOSE(index, value1, [value2], ...)', 'Picks the n-th value.', { lazy: true });
  def('SWITCH', 3, 254, (nodes, ctx, ev) => {
    const x = ev(nodes[0]); if (isErr(x)) return x;
    let i = 1; for (; i + 1 < nodes.length; i += 2) { const c = ev(nodes[i]); if (isErr(c)) return c; if (looseEq(x, c)) return ev(nodes[i + 1]); }
    return i < nodes.length ? ev(nodes[i]) : ERR.NA;
  }, 'SWITCH(expression, value1, result1, ..., [default])', 'Matches a value against a list.', { lazy: true });
  const logic = (name, init, step, sig, desc) => def(name, 1, 255, (a) => {
    let acc = init, seen = false, err = null;
    eachVal(a, (v, g) => { if (err) return; if (isErr(v)) { err = v; return; } if (g && typeof v === 'string') return; const b = toBool(v); if (isErr(b)) { err = b; return; } seen = true; acc = step(acc, b); });
    return err || (seen ? acc : ERR.VALUE);
  }, sig, desc, { errs: true });
  logic('AND', true, (x, y) => x && y, 'AND(logical1, ...)', 'True when every argument is true.');
  logic('OR', false, (x, y) => x || y, 'OR(logical1, ...)', 'True when any argument is true.');
  logic('XOR', false, (x, y) => x !== y, 'XOR(logical1, ...)', 'True when an odd number of arguments are true.');
  def('NOT', 1, 1, (a) => { const b = toBool(sc(a[0])); return isErr(b) ? b : !b; }, 'NOT(logical)', 'Reverses true and false.');
  def('TRUE', 0, 0, () => true, 'TRUE()', 'The logical value TRUE.');
  def('FALSE', 0, 0, () => false, 'FALSE()', 'The logical value FALSE.');
  def('NA', 0, 0, () => ERR.NA, 'NA()', 'The #N/A error.');
  def('ISNUMBER', 1, 1, (a) => typeof sc(a[0]) === 'number', 'ISNUMBER(value)', 'True when the value is a number.', { errs: true });
  def('ISTEXT', 1, 1, (a) => typeof sc(a[0]) === 'string', 'ISTEXT(value)', 'True when the value is text.', { errs: true });
  def('ISBLANK', 1, 1, (a) => { const v = sc(a[0]); return v === null || v === undefined; }, 'ISBLANK(value)', 'True when the cell is empty.', { errs: true });
  def('ISERROR', 1, 1, (a) => isErr(sc(a[0])), 'ISERROR(value)', 'True for any error value.', { errs: true });
  def('ISNA', 1, 1, (a) => sc(a[0]) === ERR.NA, 'ISNA(value)', 'True for #N/A.', { errs: true });

  /* ================= lookup & reference ================= */
  const vec = (g) => { g = grid1(g); if (g.rows !== 1 && g.cols !== 1) return null; return g.rows === 1 ? { n: g.cols, at: (k) => g.at(0, k), horiz: true, g } : { n: g.rows, at: (k) => g.at(k, 0), horiz: false, g }; };
  const norm = (v) => (v === undefined ? null : v);
  function findIn(look, v, mode, reverse) {
    const n = v.n; let best = -1;
    const wild = mode === 2 && typeof look === 'string' ? wildRe(look) : null;
    for (let t = 0; t < n; t++) {
      const k = reverse ? n - 1 - t : t, x = norm(v.at(k));
      if (mode === 0 || mode === 2) { if (wild ? (typeof x === 'string' && wild.test(x)) : looseEq(look, x)) return k; continue; }
      if (typeRank(x) !== typeRank(look) || x instanceof XlError) continue;
      const c = compare(x, look);
      if (c === 0) return k;
      if (mode === -1 && c < 0 && (best < 0 || compare(x, norm(v.at(best))) > 0)) best = k;
      if (mode === 1 && c > 0 && (best < 0 || compare(x, norm(v.at(best))) < 0)) best = k;
    }
    return best;
  }
  def('XLOOKUP', 3, 6, (a) => {
    const look = sc(a[0]); const L = vec(a[1]); if (!L) return ERR.VALUE;
    const mode = optNum(a, 4, 0), sm = optNum(a, 5, 1); if (isErr(mode)) return mode; if (isErr(sm)) return sm;
    const k = findIn(look, L, mode, sm === -1);
    if (k < 0) return a.length > 3 && a[3] !== null ? sc(a[3]) : ERR.NA;
    const Rg = grid1(a[2]);
    if (L.horiz) { if (k >= Rg.cols) return ERR.REF; return Rg.rows === 1 ? norm(Rg.at(0, k)) : new XlArray(Rg.rows, 1, Array.from({ length: Rg.rows }, (_, i) => norm(Rg.at(i, k)))); }
    if (k >= Rg.rows) return ERR.REF;
    return Rg.cols === 1 ? norm(Rg.at(k, 0)) : new XlArray(1, Rg.cols, Array.from({ length: Rg.cols }, (_, j) => norm(Rg.at(k, j))));
  }, 'XLOOKUP(lookup, lookup_array, return_array, [if_not_found], [match_mode], [search_mode])', 'Finds a value in one range and returns the match from another.', { errs: true });
  const vh = (horizontal) => (a) => {
    const look = sc(a[0]); if (isErr(look)) return look; const T = grid1(a[1]), idx = num(a[2]); if (isErr(idx)) return idx;
    const approx = a.length > 3 && a[3] !== null ? toBool(sc(a[3])) : true; if (isErr(approx)) return approx;
    const span = horizontal ? T.cols : T.rows, depth = horizontal ? T.rows : T.cols, ix = Math.trunc(idx);
    if (ix < 1) return ERR.VALUE; if (ix > depth) return ERR.REF;
    const key = (k) => norm(horizontal ? T.at(0, k) : T.at(k, 0)); let hit = -1;
    if (approx) { for (let k = 0; k < span; k++) { const x = key(k); if (typeRank(x) !== typeRank(look)) continue; const c = compare(x, look); if (c <= 0) hit = k; else break; } }
    else { const wild = typeof look === 'string' ? wildRe(look) : null; for (let k = 0; k < span; k++) { const x = key(k); if (wild ? (typeof x === 'string' && wild.test(x)) : looseEq(look, x)) { hit = k; break; } } }
    if (hit < 0) return ERR.NA;
    return norm(horizontal ? T.at(ix - 1, hit) : T.at(hit, ix - 1));
  };
  def('VLOOKUP', 3, 4, vh(false), 'VLOOKUP(lookup, table, col_index, [approximate])', 'Looks down the first column of a table.', { errs: true });
  def('HLOOKUP', 3, 4, vh(true), 'HLOOKUP(lookup, table, row_index, [approximate])', 'Looks across the first row of a table.', { errs: true });
  def('MATCH', 2, 3, (a) => {
    const look = sc(a[0]); if (isErr(look)) return look; const v = vec(a[1]); if (!v) return ERR.NA; const t = optNum(a, 2, 1); if (isErr(t)) return t;
    if (t === 0) { const k = findIn(look, v, typeof look === 'string' ? 2 : 0, false); return k < 0 ? ERR.NA : k + 1; }
    let hit = -1;
    for (let k = 0; k < v.n; k++) { const x = norm(v.at(k)); if (typeRank(x) !== typeRank(look)) continue; const c = compare(x, look); if (t > 0 ? c <= 0 : c >= 0) hit = k; else break; }
    return hit < 0 ? ERR.NA : hit + 1;
  }, 'MATCH(lookup, array, [match_type])', 'Position of a value in a range (0 = exact, 1 = largest <=, -1 = smallest >=).', { errs: true });
  def('INDEX', 2, 3, (a) => {
    const g = a[0]; if (!isGrid(g)) return a[0]; let r = num(a[1]), c = a.length > 2 && a[2] !== null ? num(a[2]) : null; if (isErr(r)) return r; if (c !== null && isErr(c)) return c;
    r = Math.trunc(r); if (c !== null) c = Math.trunc(c);
    if (c === null) { if (g.cols === 1) c = 1; else if (g.rows === 1) { c = r; r = 1; } else c = 0; }
    if (r < 0 || c < 0 || r > g.rows || c > g.cols) return ERR.REF;
    const r0 = r ? r - 1 : 0, r1 = r ? r - 1 : g.rows - 1, c0 = c ? c - 1 : 0, c1 = c ? c - 1 : g.cols - 1;
    if (g instanceof Range) return new Range(g.sheet, g.r1 + r0, g.c1 + c0, g.r1 + r1, g.c1 + c1);
    const d = []; for (let i = r0; i <= r1; i++) for (let j = c0; j <= c1; j++) d.push(g.at(i, j));
    return d.length === 1 ? d[0] : new XlArray(r1 - r0 + 1, c1 - c0 + 1, d);
  }, 'INDEX(array, row, [column])', 'Value at a row/column position (0 returns a whole row or column).', { errs: true });
  def('ROW', 0, 1, (a, ctx) => (a.length && a[0] instanceof Range ? a[0].r1 + 1 : ctx.row + 1), 'ROW([reference])', 'Row number of a reference (or of this cell).');
  def('COLUMN', 0, 1, (a, ctx) => (a.length && a[0] instanceof Range ? a[0].c1 + 1 : ctx.col + 1), 'COLUMN([reference])', 'Column number of a reference (or of this cell).');
  def('ROWS', 1, 1, (a) => (isGrid(a[0]) ? a[0].rows : 1), 'ROWS(array)', 'Number of rows.');
  def('COLUMNS', 1, 1, (a) => (isGrid(a[0]) ? a[0].cols : 1), 'COLUMNS(array)', 'Number of columns.');

  /* ================= arrays ================= */
  def('UNIQUE', 1, 1, (a) => { const d = toArray(grid1(a[0])); const seen = new Set(), out = []; for (const v of d.data) { const k = typeof v + ':' + (typeof v === 'string' ? v.toLowerCase() : String(v)); if (!seen.has(k)) { seen.add(k); out.push(v); } } return new XlArray(out.length, 1, out); }, 'UNIQUE(array)', 'Distinct values, in order of first appearance (shows the first one: no spilling).');
  def('COUNTUNIQUE', 1, 255, (a) => { const seen = new Set(); eachVal(a, (v) => { if (v !== null) seen.add(typeof v + ':' + (typeof v === 'string' ? v.toLowerCase() : String(v))); }); return seen.size; }, 'COUNTUNIQUE(value1, ...)', 'How many distinct values.', { errs: true });
  def('SORT', 1, 3, (a) => {
    const g = toArray(grid1(a[0])), col = Math.max(1, Math.trunc(optNum(a, 1, 1))) - 1, asc = a.length > 2 ? num(a[2]) !== -1 : true;
    const rows = Array.from({ length: g.rows }, (_, i) => g.data.slice(i * g.cols, (i + 1) * g.cols)); rows.sort((x, y) => (asc ? 1 : -1) * compare(x[col], y[col]));
    return new XlArray(g.rows, g.cols, [].concat(...rows));
  }, 'SORT(array, [sort_column], [order])', 'Sorts rows (order -1 for descending).');
  def('FILTER', 2, 3, (a) => {
    const g = toArray(grid1(a[0])), c = toArray(grid1(a[1])); const out = [], vertical = c.cols === 1;
    const n = vertical ? g.rows : g.cols; if ((vertical ? c.rows : c.cols) !== n) return ERR.VALUE;
    for (let k = 0; k < n; k++) if (c.data[k] === true || (typeof c.data[k] === 'number' && c.data[k] !== 0)) out.push(k);
    if (!out.length) return a.length > 2 ? sc(a[2]) : ERR.NA;
    return vertical ? new XlArray(out.length, g.cols, [].concat(...out.map((i) => g.data.slice(i * g.cols, (i + 1) * g.cols)))) : new XlArray(g.rows, out.length, Array.from({ length: g.rows * out.length }, (_, q) => g.data[Math.floor(q / out.length) * g.cols + out[q % out.length]]));
  }, 'FILTER(array, include, [if_empty])', 'Keeps rows where the test is true.');
  def('SEQUENCE', 1, 4, (a) => { const r = Math.trunc(num(a[0])), c = Math.trunc(optNum(a, 1, 1)), s = optNum(a, 2, 1), st = optNum(a, 3, 1); if (isErr(r)) return r; if (r < 1 || c < 1 || r * c > 1e6) return ERR.VALUE; return new XlArray(r, c, Array.from({ length: r * c }, (_, k) => s + k * st)); }, 'SEQUENCE(rows, [columns], [start], [step])', 'A grid of sequential numbers.');
  def('SPARKLINE', 1, 2, (a) => { const l = numList([a[0]]); if (isErr(l)) return l; const kind = a.length > 1 ? str(a[1]) : 'line'; return new Spark(l, kind === 'bar' || kind === 'column' ? 'bar' : kind === 'winloss' ? 'winloss' : 'line'); }, 'SPARKLINE(range, [type])', 'Draws a tiny chart in the cell: "line" (default), "bar" or "winloss".');

  /* ================= text ================= */
  def('CONCAT', 1, 255, (a) => { let s = ''; let err = null; eachVal(a, (v) => { if (err) return; if (isErr(v)) { err = v; return; } s += toStr(v); }); return err || s; }, 'CONCAT(text1, ...)', 'Joins text, including whole ranges.', { errs: true });
  def('CONCATENATE', 1, 255, (a) => { let s = ''; for (const x of a) { const t = str(x); if (isErr(t)) return t; s += t; } return s; }, 'CONCATENATE(text1, ...)', 'Joins text.');
  def('TEXTJOIN', 3, 255, (a) => { const d = str(a[0]), ig = toBool(sc(a[1])); const parts = []; let err = null; eachVal(a.slice(2), (v) => { if (isErr(v)) err = err || v; else if (!(ig === true && (v === null || v === ''))) parts.push(toStr(v)); }); return err || parts.join(d); }, 'TEXTJOIN(delimiter, ignore_empty, text1, ...)', 'Joins text with a separator.', { errs: true });
  const textArg = (f) => (a) => { const t = str(a[0]); return isErr(t) ? t : f(t, a); };
  def('LEN', 1, 1, textArg((t) => t.length), 'LEN(text)', 'Number of characters.');
  def('UPPER', 1, 1, textArg((t) => t.toUpperCase()), 'UPPER(text)', 'Converts to upper case.');
  def('LOWER', 1, 1, textArg((t) => t.toLowerCase()), 'LOWER(text)', 'Converts to lower case.');
  def('PROPER', 1, 1, textArg((t) => t.toLowerCase().replace(/(^|[^a-z0-9'])([a-z])/g, (m, p, c) => p + c.toUpperCase())), 'PROPER(text)', 'Capitalises each word.');
  def('TRIM', 1, 1, textArg((t) => t.trim().replace(/\s+/g, ' ')), 'TRIM(text)', 'Removes extra spaces.');
  def('LEFT', 1, 2, (a) => { const t = str(a[0]), n = optNum(a, 1, 1); return isErr(t) ? t : isErr(n) ? n : n < 0 ? ERR.VALUE : t.slice(0, n); }, 'LEFT(text, [count])', 'First characters.');
  def('RIGHT', 1, 2, (a) => { const t = str(a[0]), n = optNum(a, 1, 1); return isErr(t) ? t : isErr(n) ? n : n < 0 ? ERR.VALUE : n === 0 ? '' : t.slice(-n); }, 'RIGHT(text, [count])', 'Last characters.');
  def('MID', 3, 3, (a) => { const t = str(a[0]), s = num(a[1]), n = num(a[2]); return isErr(t) ? t : isErr(s) ? s : isErr(n) ? n : s < 1 || n < 0 ? ERR.VALUE : t.substr(s - 1, n); }, 'MID(text, start, count)', 'Characters from the middle.');
  def('SUBSTITUTE', 3, 4, (a) => {
    const t = str(a[0]), o = str(a[1]), n = str(a[2]); if (isErr(t)) return t; if (isErr(o)) return o; if (isErr(n)) return n; if (o === '') return t;
    if (a.length < 4 || a[3] === null) return t.split(o).join(n);
    const inst = num(a[3]); if (isErr(inst)) return inst; let k = 0, pos = -1;
    for (;;) { pos = t.indexOf(o, pos + 1); if (pos < 0) return t; if (++k === inst) return t.slice(0, pos) + n + t.slice(pos + o.length); }
  }, 'SUBSTITUTE(text, old, new, [instance])', 'Replaces text.');
  def('REPT', 2, 2, (a) => { const t = str(a[0]), n = num(a[1]); return isErr(t) ? t : isErr(n) ? n : n < 0 || t.length * n > 32767 ? ERR.VALUE : t.repeat(n); }, 'REPT(text, times)', 'Repeats text.');
  const finder = (ci) => (a) => { const f = str(a[0]), w = str(a[1]), s = optNum(a, 2, 1); if (isErr(f)) return f; if (isErr(w)) return w; if (isErr(s)) return s; const k = (ci ? w.toLowerCase() : w).indexOf(ci ? f.toLowerCase() : f, s - 1); return k < 0 || s < 1 ? ERR.VALUE : k + 1; };
  def('FIND', 2, 3, finder(false), 'FIND(find, within, [start])', 'Position of text (case-sensitive).');
  def('SEARCH', 2, 3, finder(true), 'SEARCH(find, within, [start])', 'Position of text (ignores case).');
  def('EXACT', 2, 2, (a) => { const x = str(a[0]), y = str(a[1]); return isErr(x) ? x : isErr(y) ? y : x === y; }, 'EXACT(text1, text2)', 'Case-sensitive equality.');
  def('VALUE', 1, 1, (a) => { const v = sc(a[0]); const n = typeof v === 'string' ? (fmt.parseNumberText(v) || { n: undefined }).n : toNum(v); return n === undefined ? ERR.VALUE : n; }, 'VALUE(text)', 'Converts text to a number.');
  def('TEXT', 2, 2, (a) => { let v = sc(a[0]); const f = str(a[1]); if (isErr(f)) return f; if (typeof v === 'string') { const p = fmt.parseNumberText(v); if (!p) return v; v = p.n; } if (v === null) v = 0; return fmt.format(toNum(v), f); }, 'TEXT(value, format)', 'Formats a number as text, e.g. "#,##0.00", "0%", "mmm yyyy".');

  /* ================= dates ================= */
  const dateArg = (v) => { v = sc(v); if (typeof v === 'string') { const p = fmt.parseInput(v); if (p.kind === 'date') return p.value; } return toNum(v); };
  const D = fmt.serialToYMD, ser = fmt.ymdToSerial;
  def('TODAY', 0, 0, (a, ctx) => Math.floor(ctx.wb.clock()), 'TODAY()', 'Today\'s date (the workbook clock is injectable and fixed in this demo).');
  def('NOW', 0, 0, (a, ctx) => ctx.wb.clock(), 'NOW()', 'Current date and time.');
  def('DATE', 3, 3, (a) => { let y = num(a[0]), m = num(a[1]), d = num(a[2]); if (isErr(y)) return y; if (isErr(m)) return m; if (isErr(d)) return d; y = Math.trunc(y); if (y < 0) return ERR.NUM; if (y < 1900) y += 1900; return ser(y, Math.trunc(m), Math.trunc(d)); }, 'DATE(year, month, day)', 'Builds a date; months and days may overflow.');
  const dpart = (name, k, desc) => def(name, 1, 1, (a) => { const s = dateArg(a[0]); return isErr(s) ? s : s < 0 ? ERR.NUM : D(s)[k]; }, name + '(date)', desc);
  dpart('YEAR', 'y', 'Year of a date.'); dpart('MONTH', 'm', 'Month of a date (1-12).'); dpart('DAY', 'd', 'Day of the month.');
  def('WEEKDAY', 1, 2, (a) => { const s = dateArg(a[0]), t = optNum(a, 1, 1); if (isErr(s)) return s; const w = D(s).wd; return t === 2 ? (w + 6) % 7 + 1 : t === 3 ? (w + 6) % 7 : w + 1; }, 'WEEKDAY(date, [type])', 'Day of the week (type 1: Sunday = 1).');
  def('DAYS', 2, 2, (a) => { const e = dateArg(a[0]), s = dateArg(a[1]); return isErr(e) ? e : isErr(s) ? s : Math.floor(e) - Math.floor(s); }, 'DAYS(end, start)', 'Days between two dates.');
  def('EDATE', 2, 2, (a) => { const s = dateArg(a[0]), m = num(a[1]); if (isErr(s)) return s; if (isErr(m)) return m; const { y, m: mo, d } = D(s); const t = (y * 12 + mo - 1) + Math.trunc(m), ny = Math.floor(t / 12), nm = t % 12 + 1; return ser(ny, nm, Math.min(d, fmt.daysInMonth(ny, nm))); }, 'EDATE(start, months)', 'The same day some months later.');
  def('EOMONTH', 2, 2, (a) => { const s = dateArg(a[0]), m = num(a[1]); if (isErr(s)) return s; if (isErr(m)) return m; const { y, m: mo } = D(s); const t = (y * 12 + mo - 1) + Math.trunc(m), ny = Math.floor(t / 12), nm = t % 12 + 1; return ser(ny, nm, fmt.daysInMonth(ny, nm)); }, 'EOMONTH(start, months)', 'Last day of a month.');
  def('DATEDIF', 3, 3, (a) => {
    let s = dateArg(a[0]), e = dateArg(a[1]); const u = str(a[2]); if (isErr(s)) return s; if (isErr(e)) return e; if (isErr(u)) return u; s = Math.floor(s); e = Math.floor(e); if (s > e) return ERR.NUM;
    const A = D(s), B = D(e), lt = B.d < A.d;
    switch (u.toUpperCase()) {
      case 'Y': return B.y - A.y - (B.m < A.m || (B.m === A.m && lt) ? 1 : 0);
      case 'M': return (B.y - A.y) * 12 + B.m - A.m - (lt ? 1 : 0);
      case 'D': return e - s;
      case 'MD': return lt ? B.d - A.d + fmt.daysInMonth(B.m === 1 ? B.y - 1 : B.y, B.m === 1 ? 12 : B.m - 1) : B.d - A.d;
      case 'YM': return ((B.m - A.m - (lt ? 1 : 0)) % 12 + 12) % 12;
      case 'YD': { let anchor = ser(B.y, A.m, Math.min(A.d, fmt.daysInMonth(B.y, A.m))); if (anchor > e) anchor = ser(B.y - 1, A.m, Math.min(A.d, fmt.daysInMonth(B.y - 1, A.m))); return e - anchor; }
    }
    return ERR.NUM;
  }, 'DATEDIF(start, end, unit)', 'Difference between dates in "Y", "M", "D", "MD", "YM" or "YD".');
  const holidaySet = (a, i) => { const s = new Set(); if (a.length > i) for (const v of flat(a[i])) if (typeof v === 'number') s.add(Math.floor(v)); return s; };
  const isWork = (d, hol) => { const w = (d % 7 + 7) % 7; /* serial 0 = Saturday 1899-12-30 */ return w !== 0 && w !== 1 && !hol.has(d); };
  def('NETWORKDAYS', 2, 3, (a) => {
    let s = dateArg(a[0]), e = dateArg(a[1]); if (isErr(s)) return s; if (isErr(e)) return e; s = Math.floor(s); e = Math.floor(e);
    const hol = holidaySet(a, 2), sign = s <= e ? 1 : -1, lo = Math.min(s, e), hi = Math.max(s, e); let n = 0; for (let d = lo; d <= hi; d++) if (isWork(d, hol)) n++; return n * sign;
  }, 'NETWORKDAYS(start, end, [holidays])', 'Working days between two dates, inclusive.');
  def('WORKDAY', 2, 3, (a) => { let s = Math.floor(dateArg(a[0])), n = Math.trunc(num(a[1])); if (isNaN(s) || isNaN(n)) return ERR.VALUE; const hol = holidaySet(a, 2), step = n < 0 ? -1 : 1; while (n !== 0) { s += step; if (isWork(s, hol)) n -= step; } return s; }, 'WORKDAY(start, days, [holidays])', 'The date some working days away.');

  /* ================= finance ================= */
  def('NPV', 2, 255, (a) => { const r = num(a[0]); if (isErr(r)) return r; const l = numList(a.slice(1)); if (isErr(l)) return l; if (r === -1) return ERR.DIV0; return l.reduce((s, v, i) => s + v / (1 + r) ** (i + 1), 0); }, 'NPV(rate, value1, ...)', 'Net present value of end-of-period cash flows.');
  def('IRR', 1, 2, (a) => {
    const l = numList([a[0]]); if (isErr(l)) return l; const g = optNum(a, 1, 0.1); if (isErr(g)) return g;
    if (!l.some((v) => v > 0) || !l.some((v) => v < 0)) return ERR.NUM;
    const f = (r) => l.reduce((s, v, i) => s + v / (1 + r) ** i, 0), df = (r) => l.reduce((s, v, i) => s - i * v / (1 + r) ** (i + 1), 0);
    let r = g; for (let i = 0; i < 60; i++) { const d = df(r); if (!d) break; const nr = r - f(r) / d; if (!isFinite(nr) || nr <= -1) break; if (Math.abs(nr - r) < 1e-12) return nr; r = nr; }
    let lo = -0.9999, hi = 10; if (f(lo) * f(hi) > 0) return ERR.NUM;
    for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (f(lo) * f(mid) <= 0) hi = mid; else lo = mid; }
    return (lo + hi) / 2;
  }, 'IRR(values, [guess])', 'Internal rate of return.');
  const fin = (name, sig, desc, fn) => def(name, 3, 5, (a) => { const v = a.map((x, i) => (i < a.length && a[i] !== null ? num(x) : 0)); for (const x of v) if (isErr(x)) return x; const r = fn(v[0], v[1], v[2], v[3] || 0, v[4] || 0); return isFinite(r) ? r : ERR.NUM; }, sig, desc);
  fin('PMT', 'PMT(rate, nper, pv, [fv], [type])', 'Loan payment per period.', (r, n, pv, fv, t) => (r === 0 ? -(pv + fv) / n : -(r * (pv * (1 + r) ** n + fv)) / ((1 + r * t) * ((1 + r) ** n - 1))));
  fin('FV', 'FV(rate, nper, pmt, [pv], [type])', 'Future value of an investment.', (r, n, p, pv, t) => (r === 0 ? -(pv + p * n) : -(pv * (1 + r) ** n + p * (1 + r * t) * ((1 + r) ** n - 1) / r)));
  fin('PV', 'PV(rate, nper, pmt, [fv], [type])', 'Present value of an investment.', (r, n, p, fv, t) => (r === 0 ? -(fv + p * n) : -(fv + p * (1 + r * t) * ((1 + r) ** n - 1) / r) / (1 + r) ** n));

  const VOLATILE = new Set(['TODAY', 'NOW']);
  const names = Object.keys(table).sort();
  return { table, names, VOLATILE, criterion, eachNum };
});
