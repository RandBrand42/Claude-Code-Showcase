/* GRIDLINE - refs.js : A1 notation helpers and the numeric cell-key scheme shared by every engine module. Pure; runs in the page and under node. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Gridline = root.Gridline || {}; root.Gridline.refs = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const MAXROW = 1048576, MAXCOL = 16384;

  /** 0-based column index -> "A", "AB" ... */
  function colName(c) { let s = ''; for (c += 1; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; }
  /** "ab" -> 27 (0-based) or -1 when it is not a column label */
  function colIndex(name) {
    if (!/^[A-Za-z]{1,3}$/.test(name)) return -1;
    let n = 0; for (let i = 0; i < name.length; i++) n = n * 26 + (name.charCodeAt(i) & 31);
    return n - 1 < MAXCOL ? n - 1 : -1;
  }
  const cellName = (r, c) => colName(c) + (r + 1);
  const rangeName = (r1, c1, r2, c2) => (r1 === r2 && c1 === c2) ? cellName(r1, c1) : cellName(r1, c1) + ':' + cellName(r2, c2);

  /** "$B$3" -> {r:2,c:1,ar:true,ac:true} or null */
  function parseCell(s) {
    const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)$/.exec(s); if (!m) return null;
    const c = colIndex(m[2]), r = +m[4] - 1; if (c < 0 || r < 0 || r >= MAXROW) return null;
    return { r, c, ac: !!m[1], ar: !!m[3] };
  }

  // Cell keys are plain numbers so they work as Map keys without allocation: ((sheetId * MAXROW) + row) * MAXCOL + col  (< 2^53 for 512 sheets).
  const key = (sid, r, c) => (sid * MAXROW + r) * MAXCOL + c;
  const keyCol = (k) => k % MAXCOL;
  const keyRow = (k) => Math.floor(k / MAXCOL) % MAXROW;
  const keySheet = (k) => Math.floor(k / (MAXROW * MAXCOL));
  const lkey = (r, c) => r * MAXCOL + c;  // sheet-local key

  return { MAXROW, MAXCOL, colName, colIndex, cellName, rangeName, parseCell, key, keyCol, keyRow, keySheet, lkey };
});
