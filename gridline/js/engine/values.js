/* GRIDLINE - values.js : the value model shared by evaluator and functions - error singletons, Range / XlArray / Spark, and Excel-style coercions. Pure. */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./fmt.js') : root.Gridline.fmt);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Gridline = root.Gridline || {}; root.Gridline.values = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (fmt) {
  'use strict';

  class XlError { constructor(code) { this.code = code; } toString() { return this.code; } }
  const ERR = {
    DIV0: new XlError('#DIV/0!'), REF: new XlError('#REF!'), NAME: new XlError('#NAME?'), VALUE: new XlError('#VALUE!'),
    NA: new XlError('#N/A'), CIRC: new XlError('#CIRC!'), NUM: new XlError('#NUM!'), NULL: new XlError('#NULL!'),
  };
  const BY_CODE = {}; for (const k in ERR) BY_CODE[ERR[k].code] = ERR[k];
  const isErr = (v) => v instanceof XlError;

  /** a rectangular view onto a sheet's cells; reads straight from the column arrays */
  class Range {
    constructor(sheet, r1, c1, r2, c2) {
      this.sheet = sheet; this.r1 = Math.min(r1, r2); this.r2 = Math.max(r1, r2); this.c1 = Math.min(c1, c2); this.c2 = Math.max(c1, c2);
      this.rows = this.r2 - this.r1 + 1; this.cols = this.c2 - this.c1 + 1;
    }
    at(i, j) { const col = this.sheet.v[this.c1 + j]; return col === undefined ? undefined : col[this.r1 + i]; }
    get single() { return this.rows === 1 && this.cols === 1; }
  }
  /** a computed 2-D array (row-major) - results of array arithmetic, UNIQUE, SORT, ... */
  class XlArray {
    constructor(rows, cols, data) { this.rows = rows; this.cols = cols; this.data = data; }
    at(i, j) { return this.data[i * this.cols + j]; }
    get single() { return this.data.length === 1; }
  }
  /** SPARKLINE() result: drawn as a tiny chart by the grid, falls back to block characters as text */
  class Spark {
    constructor(data, kind) { this.data = data; this.kind = kind || 'line'; }
    toString() {
      const d = this.data; if (!d.length) return ''; let lo = Infinity, hi = -Infinity; for (const x of d) { if (x < lo) lo = x; if (x > hi) hi = x; }
      return d.map((x) => fmt.SPARK[hi === lo ? 3 : Math.round(((x - lo) / (hi - lo)) * 7)]).join('');
    }
  }
  const isGrid = (v) => v instanceof Range || v instanceof XlArray;
  const grid1 = (v) => (isGrid(v) ? v : new XlArray(1, 1, [v]));
  function toArray(g) { if (g instanceof XlArray) return g; const d = new Array(g.rows * g.cols); let k = 0; for (let i = 0; i < g.rows; i++) for (let j = 0; j < g.cols; j++) { const v = g.at(i, j); d[k++] = v === undefined ? null : v; } return new XlArray(g.rows, g.cols, d); }

  /* ---------- coercions (return a XlError instead of throwing) ---------- */
  function toNum(v) {
    switch (typeof v) {
      case 'number': return v;
      case 'boolean': return v ? 1 : 0;
      case 'undefined': return 0;
      case 'string': { const p = fmt.parseNumberText(v); return p ? p.n : ERR.VALUE; }
    }
    if (v === null) return 0;
    return v instanceof XlError ? v : ERR.VALUE;
  }
  function toStr(v) {
    switch (typeof v) {
      case 'string': return v;
      case 'number': return fmt.general(v);
      case 'boolean': return v ? 'TRUE' : 'FALSE';
      case 'undefined': return '';
    }
    if (v === null) return '';
    return v instanceof XlError ? v : String(v);
  }
  function toBool(v) {
    switch (typeof v) {
      case 'boolean': return v;
      case 'number': return v !== 0;
      case 'undefined': return false;
      case 'string': { const u = v.toUpperCase(); return u === 'TRUE' ? true : u === 'FALSE' ? false : ERR.VALUE; }
    }
    if (v === null) return false;
    return v instanceof XlError ? v : ERR.VALUE;
  }
  const typeRank = (v) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : typeof v === 'boolean' ? 2 : -1);
  /** Excel ordering: numbers < text < booleans; text is case-insensitive; empty cells equal 0 / "" / FALSE */
  function compare(a, b) {
    if (a === null || a === undefined) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
    if (b === null || b === undefined) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
    const ra = typeRank(a), rb = typeRank(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    if (ra === 1) { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }
    return a < b ? -1 : a > b ? 1 : 0;
  }
  /** Excel-ish equality for lookups: numeric/text/boolean, text case-insensitive, no cross-type coercion */
  const looseEq = (a, b) => compare(a, b) === 0 && typeRank(a) === typeRank(b);

  return { XlError, ERR, BY_CODE, isErr, Range, XlArray, Spark, isGrid, grid1, toArray, toNum, toStr, toBool, compare, looseEq, typeRank };
});
