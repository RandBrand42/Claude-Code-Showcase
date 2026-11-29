/* GRIDLINE - pivot.js : group-by / aggregate over a sheet's column arrays (header in row 0). Pure; runs in the page and under node.
 *
 * fields(sheet)            -> [{col, name, kind: 'num'|'text'|'date'}]   (kind inferred from the data and the column's number format)
 * compute(sheet, spec)     -> {rowLabels, colLabels, cells[r][c], rowTotals, colTotals, grand, count}
 *   spec = {rowField, colField?, valueField, agg: 'sum'|'avg'|'count'|'min'|'max', topN?, sort?: 'value'|'label'}
 * Dates group by month. Extra groups beyond topN fold into "Other". Every cell keeps {sum,count,min,max} so folding and totals are exact. */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('./fmt.js') : root.Gridline.fmt, isNode ? require('./values.js') : root.Gridline.values);
  if (isNode) module.exports = api; else { root.Gridline = root.Gridline || {}; root.Gridline.pivot = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (fmt, V) {
  'use strict';

  function fields(sheet, header = 0) {
    const out = [];
    for (let c = 0; c <= sheet.maxCol; c++) {   // the contiguous header block starting at column A
      const name = sheet.get(header, c); if (typeof name !== 'string' || !name) break;
      const st = sheet.style(header + 1, c), col = sheet.v[c] || []; let nums = 0, texts = 0;
      for (let r = header + 1, n = 0; r < col.length && n < 200; r++) { const v = col[r]; if (v === undefined || v === null) continue; n++; if (typeof v === 'number') nums++; else if (typeof v === 'string') texts++; }
      out.push({ col: c, name, kind: texts > nums ? 'text' : fmt.isDateCode(st && st.nf) ? 'date' : 'num' });
    }
    return out;
  }

  const monthStart = (s) => { const d = fmt.serialToYMD(s); return fmt.ymdToSerial(d.y, d.m, 1); };
  const acc = () => ({ sum: 0, count: 0, min: Infinity, max: -Infinity });
  const add = (a, x, counted) => { a.count++; if (counted) { a.sum += x; if (x < a.min) a.min = x; if (x > a.max) a.max = x; a.n = (a.n || 0) + 1; } };
  const merge = (a, b) => { a.sum += b.sum; a.count += b.count; a.n = (a.n || 0) + (b.n || 0); if (b.min < a.min) a.min = b.min; if (b.max > a.max) a.max = b.max; };
  const finish = (a, agg) => {
    if (!a || !a.count) return null;
    switch (agg) { case 'count': return a.count; case 'sum': return a.sum; case 'avg': return a.n ? a.sum / a.n : null; case 'min': return a.n ? a.min : null; default: return a.n ? a.max : null; }
  };

  function compute(sheet, spec, header = 0) {
    const fs = fields(sheet, header), byCol = new Map(fs.map((f) => [f.col, f]));
    const rf = byCol.get(spec.rowField), cf = spec.colField === undefined || spec.colField === null ? null : byCol.get(spec.colField), vf = byCol.get(spec.valueField);
    if (!rf) return null;
    const keyOf = (f, v) => (f.kind === 'date' && typeof v === 'number' ? monthStart(v) : typeof v === 'string' ? v.trim() : v);
    const labelOf = (f, k) => (f.kind === 'date' ? fmt.format(k, 'mmm yyyy') : typeof k === 'number' ? fmt.general(k) : String(k));
    const rc = sheet.v[rf.col] || [], cc = cf ? sheet.v[cf.col] || [] : null, vc = vf ? sheet.v[vf.col] || [] : null;
    const cells = new Map(), rowKeys = new Set(), colKeys = new Set(); let count = 0;
    for (let r = header + 1; r <= sheet.maxRow; r++) {
      const rv = rc[r]; if (rv === undefined || rv === null || rv === '' || V.isErr(rv)) continue;
      const rk = keyOf(rf, rv); let ck = '';
      if (cc) { const cv = cc[r]; if (cv === undefined || cv === null || cv === '' || V.isErr(cv)) continue; ck = keyOf(cf, cv); }
      const x = vc ? vc[r] : undefined, numeric = typeof x === 'number';
      const id = rk + '\u0000' + ck; let a = cells.get(id); if (!a) { a = acc(); cells.set(id, a); }
      add(a, numeric ? x : 0, numeric); rowKeys.add(rk); if (cc) colKeys.add(ck); count++;
    }
    const agg = spec.agg || 'sum', ckeys = cc ? [...colKeys] : [''];
    const rowAcc = new Map();   // per-row totals (for ordering + totals)
    for (const rk of rowKeys) { const t = acc(); for (const ck of ckeys) { const a = cells.get(rk + '\u0000' + ck); if (a) merge(t, a); } rowAcc.set(rk, t); }
    let rows = [...rowKeys];
    if (spec.sort === 'label' || rf.kind === 'date') rows.sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true })));
    else rows.sort((a, b) => (finish(rowAcc.get(b), agg) ?? -Infinity) - (finish(rowAcc.get(a), agg) ?? -Infinity));
    if (cc) ckeys.sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true })));
    // fold the tail into "Other"
    let folded = null;
    if (spec.topN && rows.length > spec.topN) { folded = rows.slice(spec.topN); rows = rows.slice(0, spec.topN); }
    const out = rows.map((rk) => ckeys.map((ck) => cells.get(rk + '\u0000' + ck) || null));
    const rowLabels = rows.map((k) => labelOf(rf, k)), rowTot = rows.map((k) => rowAcc.get(k));
    if (folded) {
      const other = ckeys.map((ck) => { const a = acc(); for (const rk of folded) { const x = cells.get(rk + '\u0000' + ck); if (x) merge(a, x); } return a.count ? a : null; });
      const t = acc(); for (const rk of folded) merge(t, rowAcc.get(rk));
      out.push(other); rowLabels.push('Other (' + folded.length + ')'); rowTot.push(t);
    }
    const colTot = ckeys.map((_, j) => { const t = acc(); for (const row of out) if (row[j]) merge(t, row[j]); return t; }), grand = acc(); for (const t of rowTot) merge(grand, t);
    return {
      rowLabels, colLabels: cc ? ckeys.map((k) => labelOf(cf, k)) : [], count, agg, rowName: rf.name, colName: cf ? cf.name : null, valueName: vf ? vf.name : null, valueKind: vf ? vf.kind : 'num',
      cells: out.map((row) => row.map((a) => finish(a, agg))), rowTotals: rowTot.map((a) => finish(a, agg)), colTotals: colTot.map((a) => finish(a, agg)), grand: finish(grand, agg),
    };
  }

  return { fields, compute };
});
