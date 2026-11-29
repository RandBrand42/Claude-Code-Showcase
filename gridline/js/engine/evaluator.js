/* GRIDLINE - evaluator.js : walks a parsed formula. References evaluate to Range views (no copying); operators lift over arrays, so
 * =SUMPRODUCT((A1:A9>5)*B1:B9) works. ctx = {wb, sheet, row, col}; ref nodes are bound to sheet ids by the engine (ref.sid). Pure. */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('./values.js') : root.Gridline.values, isNode ? require('./functions.js') : root.Gridline.functions, isNode ? require('./refs.js') : root.Gridline.refs);
  if (isNode) module.exports = api; else { root.Gridline = root.Gridline || {}; root.Gridline.evaluator = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (V, F, R) {
  'use strict';
  const { ERR, XlError, Range, XlArray, isErr, isGrid, toArray, grid1, toNum, toStr, compare } = V;

  function rangeOf(ref, ctx) {
    const sh = ref.sid === undefined ? ctx.sheet : ctx.wb.sheets[ref.sid];
    if (!sh) return ERR.REF;
    const r2 = ref.kind === 'col' ? Math.max(ref.r1, Math.min(ref.r2, sh.maxRow)) : ref.r2;
    const c2 = ref.kind === 'row' ? Math.max(ref.c1, Math.min(ref.c2, sh.maxCol)) : ref.c2;
    return new Range(sh, ref.r1, ref.c1, r2, c2);
  }

  function scalarBin(op, a, b) {
    if (isErr(a)) return a; if (isErr(b)) return b;
    if (op === '&') { const x = toStr(a), y = toStr(b); return isErr(x) ? x : isErr(y) ? y : x + y; }
    if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
      const c = compare(a, b);
      switch (op) { case '=': return c === 0; case '<>': return c !== 0; case '<': return c < 0; case '>': return c > 0; case '<=': return c <= 0; default: return c >= 0; }
    }
    const x = toNum(a); if (isErr(x)) return x; const y = toNum(b); if (isErr(y)) return y;
    let r;
    switch (op) {
      case '+': r = x + y; break; case '-': r = x - y; break; case '*': r = x * y; break;
      case '/': if (y === 0) return ERR.DIV0; r = x / y; break;
      case '^': if (x === 0 && y === 0) return ERR.NUM; r = Math.pow(x, y); break;
    }
    return isFinite(r) ? r : ERR.NUM;
  }

  function lift2(op, a, b) {
    const A = toArray(grid1(a)), B = toArray(grid1(b));
    const rows = Math.max(A.rows, B.rows), cols = Math.max(A.cols, B.cols), out = new Array(rows * cols);
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
      const ai = A.rows === 1 ? 0 : i, aj = A.cols === 1 ? 0 : j, bi = B.rows === 1 ? 0 : i, bj = B.cols === 1 ? 0 : j;
      out[i * cols + j] = (ai >= A.rows || aj >= A.cols || bi >= B.rows || bj >= B.cols) ? ERR.NA : scalarBin(op, A.data[ai * A.cols + aj], B.data[bi * B.cols + bj]);
    }
    return new XlArray(rows, cols, out);
  }
  const mapArr = (a, fn) => new XlArray(a.rows, a.cols, a.data.map(fn));

  /** evaluate a node in "value" position: cell refs read directly, multi-cell ranges become arrays */
  function operand(n, ctx) {
    if (n.t === 'ref' && n.ref.kind === 'cell' && n.ref.sid !== undefined) {
      const sh = ctx.wb.sheets[n.ref.sid]; if (!sh) return ERR.REF;
      const col = sh.v[n.ref.c1]; const v = col === undefined ? undefined : col[n.ref.r1]; return v === undefined ? null : v;
    }
    const v = evalNode(n, ctx);
    if (v instanceof Range) return v.single ? (v.at(0, 0) ?? null) : toArray(v);
    if (v instanceof XlArray && v.data.length === 1) return v.data[0];
    return v;
  }

  function evalNode(n, ctx) {
    switch (n.t) {
      case 'num': case 'str': case 'bool': return n.v;
      case 'err': return V.BY_CODE[n.v] || ERR.VALUE;
      case 'empty': return null;
      case 'ref': return rangeOf(n.ref, ctx);
      case 'name': return ERR.NAME;
      case 'un': { const x = operand(n.x, ctx); if (x instanceof XlArray) return mapArr(x, (e) => scalarBin('*', -1, e)); return isErr(x) ? x : scalarBin('*', -1, x); }
      case 'pct': { const x = operand(n.x, ctx); if (x instanceof XlArray) return mapArr(x, (e) => scalarBin('/', e, 100)); return scalarBin('/', x, 100); }
      case 'bin': {
        const a = operand(n.a, ctx), b = operand(n.b, ctx);
        return (a instanceof XlArray || b instanceof XlArray) ? lift2(n.op, a, b) : scalarBin(n.op, a, b);
      }
      case 'call': {
        const def = F.table[n.name]; if (!def) return ERR.NAME;
        if (n.args.length < def.min || n.args.length > def.max) return ERR.VALUE;
        if (def.lazy) return def.f(n.args, ctx, (x) => operand(x, ctx));
        const args = new Array(n.args.length);
        for (let i = 0; i < args.length; i++) {
          const a = n.args[i], v = a.t === 'ref' ? evalNode(a, ctx) : operand(a, ctx);
          if (!def.errs && isErr(v)) return v;
          args[i] = v;
        }
        return def.f(args, ctx);
      }
    }
    return ERR.VALUE;
  }

  /** evaluate a formula to the single value a cell stores */
  function evaluate(ast, ctx) {
    let v = evalNode(ast, ctx);
    if (v instanceof Range) v = v.at(0, 0);
    else if (v instanceof XlArray) v = v.data[0];
    if (v === undefined || v === null) return 0;
    if (typeof v === 'number' && !isFinite(v)) return ERR.NUM;
    return v;
  }

  return { evaluate, evalNode, operand, scalarBin, rangeOf };
});
