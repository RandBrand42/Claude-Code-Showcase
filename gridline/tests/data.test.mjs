// Gridline: the generated demo workbook (determinism, no error cells, cross-sheet totals) and the pivot engine.   node gridline/tests/data.test.mjs
import { L, runner, engine, values, fmt } from './_h.mjs';
const t = runner('data+pivot');
const data = L('engine/data.js'), pivot = L('engine/pivot.js');

const mk = () => { const wb = new engine.Workbook(); data.build(wb); return wb; };
const wb = mk(), wb2 = mk();
t.eq(wb.sheets.map((s) => s.name), ['Portfolio', 'Summary', 'Vendors', 'Schedule'], 'sheet order');
t.eq(wb.sheetRows(0, 'values'), wb2.sheetRows(0, 'values'), 'seeded: two builds are identical'); t.eq(wb.sheetRows(2, 'values'), wb2.sheetRows(2, 'values'), 'seeded: vendors identical');
for (const sh of wb.sheets) { let bad = 0, n = 0; for (const [lk] of sh.f) { n++; const v = sh.get(Math.floor(lk / 16384), lk % 16384); if (values.isErr(v)) { bad++; console.log('  error cell', sh.name, lk, v.code); } } t.eq(bad, 0, `no error values among ${n} formulas on ${sh.name}`); }
const P = wb.sheet('Portfolio'); t.eq(P.maxRow >= 42, true, 'portfolio has 40 projects + totals');
const ids = new Set(); for (let r = 1; r <= 40; r++) ids.add(P.get(r, 0)); t.eq(ids.size, 40, 'unique project ids'); const names = new Set(); for (let r = 1; r <= 40; r++) names.add(P.get(r, 1)); t.eq(names.size, 40, 'unique project names');
let sumBudget = 0; for (let r = 1; r <= 40; r++) sumBudget += P.get(r, 5);
t.eq(wb.value(1, 4, 1), sumBudget, 'Summary total budget (cross-sheet SUM) matches a direct sum'); t.eq(wb.value(0, 42, 5), sumBudget, 'totals row on Portfolio');
t.eq(wb.value(1, 10, 1), 40, 'project count'); t.eq(String(wb.value(1, 11, 1)).split(' / ').reduce((a, b) => a + +b, 0), 40, 'R/A/G flags add up to 40');
const divTotal = wb.value(1, 26, 2); t.eq(divTotal, sumBudget, 'division table adds up to the portfolio budget'); t.eq(wb.value(1, 26, 6), 1, 'shares add up to 100%');
const npv = wb.value(1, 14, 10), irr = wb.value(1, 15, 10); t.ok(typeof npv === 'number' && irr > 0 && irr < 1, 'capital case NPV and IRR evaluate'); wb.enter(1, 4, 10, '0.2'); t.ok(wb.value(1, 14, 10) < npv, 'raising the discount rate lowers NPV');
t.eq(wb.value(3, 1, 3).length > 5, true, 'XLOOKUP project name on the Schedule sheet');
const statuses = new Set(); for (let r = 1; r <= 40; r++) statuses.add(wb.value(3, r, 9)); t.ok(statuses.size >= 3, 'schedule shows a mix of statuses: ' + [...statuses].join(', '));
const tiers = new Set(); for (let r = 1; r <= 40; r++) tiers.add(wb.value(2, r, 8)); t.ok(tiers.size >= 2, 'vendors span risk tiers: ' + [...tiers].join(', '));

// ---- stress sheet
let t0 = Date.now(); const st = data.buildStress(wb); const stressMs = Date.now() - t0;
t.eq(st.maxRow, 100000, '100,000 data rows'); t.eq(wb.value(st.sid, 100000, 8), wb.value(st.sid, 100000, 6) * wb.value(st.sid, 100000, 7), 'last Amount is Qty x Unit price');
t.eq(wb.value(st.sid, 2, 12), 100000, 'COUNTA over 100k rows'); console.log(`  Stress sheet (100,000 rows, 100,000 formulas, 8 whole-column summaries): built and calculated in ${stressMs} ms`);
let amt = 0; for (let r = 1; r <= 100000; r++) amt += st.get(r, 8); t.near(wb.value(st.sid, 1, 12), amt, 'total spend equals a direct sum', 1e-9);
t0 = Date.now(); wb.enter(st.sid, 500, 6, '1000'); const editMs = Date.now() - t0; console.log(`  edit one Qty on Stress: ${wb.stats.lastEvals} cells re-evaluated in ${editMs} ms`);
t.ok(wb.stats.lastEvals <= 10, 'edit touches Amount + the summaries that read it, not 100k cells'); t.near(wb.value(st.sid, 500, 8), 1000 * wb.value(st.sid, 500, 7), 'Amount updated');

// ---- pivot
const f = pivot.fields(st); t.eq(f.map((x) => x.name + ':' + x.kind), ['Txn:text', 'Date:date', 'Project:text', 'Vendor:text', 'Category:text', 'Region:text', 'Qty:num', 'Unit price:num', 'Amount:num', 'Status:text'], 'fields and inferred kinds');
const brute = new Map(); for (let r = 1; r <= 100000; r++) { const k = st.get(r, 4); const a = brute.get(k) || { s: 0, n: 0 }; a.s += st.get(r, 8); a.n++; brute.set(k, a); }
const p = pivot.compute(st, { rowField: 4, valueField: 8, agg: 'sum' });
t.eq(p.rowLabels.length, 6, 'six categories'); t.ok(p.rowLabels.every((l, i) => i === 0 || p.rowTotals[i - 1] >= p.rowTotals[i]), 'sorted by value descending');
t.ok(p.rowLabels.every((l, i) => Math.abs(p.rowTotals[i] - brute.get(l).s) < 1e-4 * brute.get(l).s), 'sum per category matches brute force'); let amt2 = 0; for (let r = 1; r <= 100000; r++) amt2 += st.get(r, 8); t.near(p.grand, amt2, 'pivot grand total equals the sheet total (after the edit)', 1e-9);
const pc = pivot.compute(st, { rowField: 4, valueField: 8, agg: 'count' }); t.eq(pc.grand, 100000, 'count grand total'); t.ok(pc.rowLabels.every((l, i) => pc.rowTotals[i] === brute.get(l).n), 'count per category');
const pa = pivot.compute(st, { rowField: 4, valueField: 8, agg: 'avg' }); t.ok(pa.rowLabels.every((l, i) => Math.abs(pa.rowTotals[i] - brute.get(l).s / brute.get(l).n) < 1e-6 * pa.rowTotals[i]), 'average per category');
const px = pivot.compute(st, { rowField: 4, colField: 5, valueField: 8, agg: 'sum' }); t.eq([px.rowLabels.length, px.colLabels.length], [6, 5], 'cross-tab 6 x 5'); t.near(px.cells.flat().reduce((a, b) => a + (b || 0), 0), px.grand, 'cells add to the grand total', 1e-9);
t.near(px.colTotals.reduce((a, b) => a + b, 0), px.grand, 'column totals add to the grand total', 1e-9);
const pm = pivot.compute(st, { rowField: 1, valueField: 8, agg: 'sum' }); t.eq(pm.rowLabels[0], 'Jan 2025', 'dates group by month, in date order'); t.eq(pm.rowLabels.length, 23, '23 months Jan 2025 - Nov 2026');
const pt = pivot.compute(st, { rowField: 3, valueField: 8, agg: 'sum', topN: 5 }); t.eq(pt.rowLabels.length, 6, 'topN 5 + Other'); t.ok(pt.rowLabels[5].startsWith('Other'), 'tail folded into Other'); t.near(pt.rowTotals.reduce((a, b) => a + b, 0), pt.grand, 'Other keeps totals exact', 1e-9);
const pp = pivot.compute(wb.sheet('Portfolio'), { rowField: 2, valueField: 5, agg: 'sum' }); t.eq(pp.rowLabels.length, 6, 'portfolio pivot by division (totals row ignored: blank division)'); t.eq(pp.count, 40, 'only the 40 project rows are grouped');
t.done();
