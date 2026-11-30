/* TABULA - stats.js : table statistics (ANALYZE) and selectivity estimation.
 *
 * Per table: row count and page count. Per column: distinct count, NULL fraction, min / max, a most-common-values list and an equi-depth
 * histogram (32 buckets over all non-NULL values). Estimators combine them: equality uses the MCV list or the uniform remainder, ranges
 * interpolate inside histogram buckets, AND multiplies (independence assumption), OR uses inclusion-exclusion.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./values.js'));
  else { root.Tabula = root.Tabula || {}; root.Tabula.stats = factory(root.Tabula.values); }
})(typeof window !== 'undefined' ? window : globalThis, function (V) {
  'use strict';
  const BUCKETS = 32, MCV = 30;

  function analyzeTable(db, table) {
    const txn = db.begin('snapshot'); txn.snapTs = db.wal.tail;
    const rows = []; for (const [, row] of table.scan(txn)) rows.push(row);
    db.txm.active.delete(txn.id); txn.state = 'committed';
    const n = rows.length, cols = {};
    table.cols.forEach((c, ci) => {
      const counts = new Map(); let nulls = 0, min = null, max = null; const vals = [];
      for (const r of rows) {
        const v = r[ci]; if (v === null) { nulls++; continue; }
        const k = V.hkey(v); const e = counts.get(k); if (e) e.n++; else counts.set(k, { v, n: 1 });
        vals.push(v);
      }
      vals.sort(V.cmp); if (vals.length) { min = vals[0]; max = vals[vals.length - 1]; }
      const top = Array.from(counts.values()).sort((a, b) => b.n - a.n).slice(0, MCV).filter((e) => e.n > 1 && (counts.size <= MCV || e.n > 1.25 * (vals.length / counts.size)));
      const hist = []; if (vals.length) { for (let b = 0; b <= BUCKETS; b++) hist.push(vals[Math.min(vals.length - 1, Math.floor(b * (vals.length - 1) / BUCKETS))]); }
      cols[c.name] = { ndv: counts.size, nullFrac: n ? nulls / n : 0, min, max, mcv: top.map((e) => [e.v, e.n / n]), hist };
    });
    return { rows: n, pages: table.heap.pages.length, cols, at: db.wal.tail };
  }

  const clamp = (x) => Math.max(1e-7, Math.min(1, x));
  /** fraction of non-null values <= v (or < v when strict) from the histogram */
  function cdf(cs, v, strict) {
    const h = cs.hist; if (!h || !h.length) return 0.5; const B = h.length - 1;
    if (V.cmp(v, h[0]) < 0) return 0; if (V.cmp(v, h[B]) > 0) return 1;
    let lo = 0, hi = B; // first bucket edge >= v
    while (lo < hi) { const mid = (lo + hi) >> 1; if (V.cmp(h[mid], v) < 0) lo = mid + 1; else hi = mid; }
    // edges equal to v form a run [a, b]; the mass of a value at v lies inside it
    let a = lo; while (a > 0 && V.cmp(h[a - 1], v) === 0) a--; let b = lo; while (b < B && V.cmp(h[b + 1], v) === 0) b++;
    if (V.cmp(h[lo], v) === 0) return strict ? a / B : b / B;
    const x0 = h[lo - 1], x1 = h[lo]; let f = 0.5;
    if (typeof v === 'number' && typeof x0 === 'number' && typeof x1 === 'number' && x1 !== x0) f = (v - x0) / (x1 - x0);
    return ((lo - 1) + f) / B;
  }
  function selEq(cs, v, rows) {
    if (!cs) return 0.005; if (v === null) return 0;
    for (const [mv, f] of cs.mcv) if (V.cmp(mv, v) === 0) return f;
    if (cs.min !== null && (V.cmp(v, cs.min) < 0 || V.cmp(v, cs.max) > 0)) return clamp(0.5 / Math.max(1, rows));
    const mcvTotal = cs.mcv.reduce((s, x) => s + x[1], 0), restNdv = Math.max(1, cs.ndv - cs.mcv.length);
    return clamp((1 - cs.nullFrac - mcvTotal) / restNdv);
  }
  function selRange(cs, lo, loIncl, hi, hiIncl, rows) {
    if (!cs) return 0.33; if (cs.min === null) return 0.0001;
    const a = lo === undefined || lo === null ? 0 : (loIncl ? cdf(cs, lo, true) : cdf(cs, lo, false));
    const b = hi === undefined || hi === null ? 1 : (hiIncl ? cdf(cs, hi, false) : cdf(cs, hi, true));
    return clamp(Math.max(0, b - a) * (1 - cs.nullFrac));
  }

  return { analyzeTable, cdf, selEq, selRange, clamp, BUCKETS };
});
