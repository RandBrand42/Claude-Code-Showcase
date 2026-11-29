// Gridline: dependency graph, incremental recalculation, cycles, cross-sheet, undo/redo, paste/fill, CSV round trip.   node gridline/tests/recalc.test.mjs
import { newBook, put, val, fill, addr, runner, ERR, refs, fmt, engine, csv } from './_h.mjs';
const t = runner('recalc');
const ids = (wb, s) => wb.sheet(s).sid;

// ---- diamond: D depends on B and C, both on A. D must be evaluated exactly once, after both.
{
  const wb = newBook(); put(wb, 'S', 'A1', 1); put(wb, 'S', 'B1', '=A1+1'); put(wb, 'S', 'C1', '=A1*2'); put(wb, 'S', 'D1', '=B1+C1');
  t.eq(val(wb, 'S', 'D1'), 4, 'diamond initial');
  const e0 = wb.stats.evals; put(wb, 'S', 'A1', 10);
  t.eq(val(wb, 'S', 'D1'), 31, 'diamond after edit'); t.eq(wb.stats.evals - e0, 3, 'diamond: B, C and D evaluated once each');
  // a wider diamond with an uneven path: E = D + A (A feeds E directly and through D)
  put(wb, 'S', 'E1', '=D1+A1'); put(wb, 'S', 'A1', 2); t.eq(val(wb, 'S', 'E1'), 9, 'uneven diamond (B=3, C=4, D=7, E=D+A=9)'); t.eq(wb.stats.lastEvals, 4, 'B, C, D, E');
}

// ---- only dependents recalc
{
  const wb = newBook(); const n = 200;
  for (let i = 1; i <= n; i++) { put(wb, 'S', 'A' + i, i); put(wb, 'S', 'B' + i, `=A${i}*2`); }
  put(wb, 'S', 'D1', '=SUM(B1:B200)'); put(wb, 'S', 'E1', '=D1+1'); put(wb, 'S', 'F1', '=1+1');
  t.eq(val(wb, 'S', 'D1'), 40200, 'sum of doubles');
  const e0 = wb.stats.evals; put(wb, 'S', 'A7', 100);
  t.eq(wb.stats.evals - e0, 3, 'edit A7 recalculates B7, D1, E1 only (not the other 199 rows, not F1)'); t.eq(val(wb, 'S', 'D1'), 40200 - 14 + 200, 'sum updated'); t.eq(val(wb, 'S', 'E1'), 40387, 'chain updated');
  const e1 = wb.stats.evals; put(wb, 'S', 'G1', 'text'); t.eq(wb.stats.evals - e1, 0, 'editing an unreferenced cell evaluates nothing');
  put(wb, 'S', 'B7', '=A8'); t.eq(wb.stats.lastEvals, 3, 'replacing a formula re-evaluates it and its dependents'); const e2 = wb.stats.evals; put(wb, 'S', 'A7', 5); t.eq(wb.stats.evals - e2, 0, 'old precedent no longer triggers the replaced formula');
  put(wb, 'S', 'A8', 50); t.eq(val(wb, 'S', 'B7'), 50, 'new precedent does');
}

// ---- 10,000-cell chain
{
  const wb = newBook(); const n = 10000; const ch = [{ sid: 0, r: 0, c: 0, raw: 1 }];
  for (let i = 1; i < n; i++) ch.push({ sid: 0, r: i, c: 0, raw: `=A${i}+1` });
  let t0 = Date.now(); wb.apply(ch, { history: false });
  t.eq(val(wb, 'S', 'A' + n), n, 'chain built in dependency-agnostic order'); const buildMs = Date.now() - t0;
  t0 = Date.now(); put(wb, 'S', 'A1', 101); const editMs = Date.now() - t0;
  t.eq(val(wb, 'S', 'A' + n), n + 100, 'chain end after head edit'); t.eq(wb.stats.lastEvals, n - 1, 'chain: exactly the 9,999 dependents recalculated'); const headEvals = wb.stats.lastEvals;
  put(wb, 'S', 'A9000', 0); t.eq(wb.stats.lastEvals, 1000, 'edit mid-chain recalculates only the 1,000 below'); t.eq(val(wb, 'S', 'A' + n), 1000, 'mid-chain value');
  // reverse-ordered insertion (formulas written bottom-up) must give the same answer
  const wb2 = newBook(); const rev = []; for (let i = n - 1; i >= 1; i--) rev.push({ sid: 0, r: i, c: 0, raw: `=A${i}+1` }); rev.push({ sid: 0, r: 0, c: 0, raw: 1 }); wb2.apply(rev, { history: false });
  t.eq(val(wb2, 'S', 'A' + n), n, 'bottom-up build'); console.log(`  chain of ${n}: build ${buildMs} ms, head edit ${editMs} ms (${headEvals} evals)`);
  t.ok(buildMs < 3000 && editMs < 1000, 'chain performance is sane');
}

// ---- cycles
{
  const wb = newBook(); put(wb, 'S', 'A1', '=B1+1'); put(wb, 'S', 'B1', '=A1+1');
  t.eq(val(wb, 'S', 'A1'), ERR.CIRC, 'two-cell cycle A1'); t.eq(val(wb, 'S', 'B1'), ERR.CIRC, 'two-cell cycle B1');
  put(wb, 'S', 'C1', '=A1+1'); t.eq(val(wb, 'S', 'C1'), ERR.CIRC, 'downstream of a cycle'); put(wb, 'S', 'D1', 5); t.eq(val(wb, 'S', 'D1'), 5, 'unrelated cell unaffected');
  put(wb, 'S', 'B1', 10); t.eq(val(wb, 'S', 'A1'), 11, 'breaking the cycle recovers A1'); t.eq(val(wb, 'S', 'C1'), 12, 'and downstream');
  put(wb, 'S', 'E1', '=E1'); t.eq(val(wb, 'S', 'E1'), ERR.CIRC, 'self reference');
  put(wb, 'S', 'F2', '=SUM(F1:F3)'); t.eq(val(wb, 'S', 'F2'), ERR.CIRC, 'range containing itself'); put(wb, 'S', 'F2', '=SUM(F1,F3)'); t.eq(val(wb, 'S', 'F2'), 0, 'fixed');
  put(wb, 'S', 'G1', '=IFERROR(G2,0)'); put(wb, 'S', 'G2', '=G1'); t.eq(val(wb, 'S', 'G2'), ERR.CIRC, 'cycle through IFERROR still circular');
  const wb3 = newBook(); put(wb3, 'S', 'A1', '=B1'); put(wb3, 'S', 'B1', '=C1'); put(wb3, 'S', 'C1', '=A1'); t.ok([val(wb3, 'S', 'A1'), val(wb3, 'S', 'B1'), val(wb3, 'S', 'C1')].every((v) => v === ERR.CIRC), 'three-cell cycle');
}

// ---- cross-sheet + ranges + whole columns
{
  const wb = newBook(['Plan', 'Actuals', 'Summary']);
  fill(wb, 'Plan', 'A1', [[100], [200], [300]]); put(wb, 'Actuals', 'A1', "=Plan!A1*1.1"); put(wb, 'Summary', 'A1', '=SUM(Plan!A1:A3)'); put(wb, 'Summary', 'A2', '=Actuals!A1+Summary!A1'); put(wb, 'Summary', 'A3', '=SUM(Plan!A:A)');
  t.near(val(wb, 'Actuals', 'A1'), 110, 'cross-sheet ref'); t.eq(val(wb, 'Summary', 'A1'), 600, 'cross-sheet range'); t.near(val(wb, 'Summary', 'A2'), 710, 'two hops across sheets'); t.eq(val(wb, 'Summary', 'A3'), 600, 'whole-column across sheets');
  put(wb, 'Plan', 'A1', 1000); t.near(val(wb, 'Summary', 'A2'), 1100 + 1500, 'edit propagates across sheets'); t.eq(val(wb, 'Summary', 'A3'), 1500, 'whole column updated');
  put(wb, 'Plan', 'A4', 500); t.eq(val(wb, 'Summary', 'A1'), 1500, 'A4 is outside A1:A3'); t.eq(val(wb, 'Summary', 'A3'), 2000, 'but inside A:A');
  put(wb, 'Summary', 'B1', '=Ghost!A1'); t.eq(val(wb, 'Summary', 'B1'), ERR.REF, 'missing sheet is #REF!');
  put(wb, 'Summary', 'B2', "=sUmMaRy!A1"); t.eq(val(wb, 'Summary', 'B2'), 1500, 'sheet names are case-insensitive');
}

// ---- huge ranges and column buckets
{
  const wb = newBook(); const n = 100000, ch = []; for (let i = 0; i < n; i++) ch.push({ sid: 0, r: i, c: 0, raw: i + 1 });
  wb.apply(ch, { history: false }); put(wb, 'S', 'C1', `=SUM(A1:A${n})`); put(wb, 'S', 'C2', '=C1/2'); t.eq(val(wb, 'S', 'C1'), n * (n + 1) / 2, '100k-row SUM');
  put(wb, 'S', 'A50000', 0); t.eq(val(wb, 'S', 'C1'), n * (n + 1) / 2 - 50000, 'edit inside the range updates the sum'); t.eq(wb.stats.lastEvals, 2, 'only the SUM and its dependent');
  put(wb, 'S', 'B1', 7); t.eq(wb.stats.lastEvals, 0, 'column B is not in the range');
}

// ---- volatile cells and the injectable clock
{
  let day = fmt.ymdToSerial(2026, 11, 29); const wb = new engine.Workbook({ clock: () => day }); wb.addSheet('S');
  put(wb, 'S', 'A1', '=TODAY()'); put(wb, 'S', 'B1', '=A1+30'); put(wb, 'S', 'C1', '=IF(B1>A1,"later","same")'); t.eq(val(wb, 'S', 'A1'), day, 'TODAY from injected clock');
  day += 5; wb.recalcVolatile(); t.eq(val(wb, 'S', 'B1'), day + 30, 'volatile recalc cascades'); put(wb, 'S', 'D1', 1); t.eq(val(wb, 'S', 'A1'), day, 'edits also refresh volatile cells');
}

// ---- undo / redo
{
  const wb = newBook(); const s = ids(wb, 'S'); const A = (a) => addr(a);
  const set = (a1, raw) => { const { r, c } = A(a1); return wb.apply([{ sid: s, r, c, raw }], { label: 'edit ' + a1 }); };
  set('A1', 5); set('B1', '=A1*2'); set('A1', 8);
  t.eq(val(wb, 'S', 'B1'), 16, 'before undo'); wb.undo(); t.eq(val(wb, 'S', 'A1'), 5, 'undo restores constant'); t.eq(val(wb, 'S', 'B1'), 10, 'undo re-flows dependents');
  wb.undo(); t.eq(val(wb, 'S', 'B1'), null, 'undo of formula entry clears it'); t.eq(wb.raw(s, 0, 1), null, 'raw cleared'); wb.redo(); t.eq(wb.raw(s, 0, 1), '=A1*2', 'redo restores formula text'); t.eq(val(wb, 'S', 'B1'), 10, 'redo recalculates'); wb.redo(); t.eq(val(wb, 'S', 'B1'), 16, 'redo again');
  t.eq(wb.redo(), null, 'nothing left to redo'); wb.undo(); set('C1', 1); t.eq(wb.redo(), null, 'a new edit clears the redo stack');
  // multi-cell edit is one step
  wb.apply([{ sid: s, r: 5, c: 0, raw: 1 }, { sid: s, r: 6, c: 0, raw: 2 }, { sid: s, r: 7, c: 0, raw: '=A6+A7' }], { label: 'paste' }); t.eq(val(wb, 'S', 'A8'), 3, 'batch'); wb.undo(); t.eq([wb.raw(s, 5, 0), wb.raw(s, 6, 0), wb.raw(s, 7, 0)], [null, null, null], 'batch undone as one step');
  // styles are undoable too
  wb.apply([{ sid: s, r: 0, c: 0, style: { b: true } }]); t.eq(wb.sheet('S').style(0, 0).b, true, 'style applied'); wb.undo(); t.eq(wb.sheet('S').style(0, 0), null, 'style undone');
  wb.apply([{ sid: s, c: 2, col: 2, colStyle: { nf: '0%' } }]); t.eq(wb.sheet('S').style(50, 2).nf, '0%', 'column style'); wb.undo(); t.eq(wb.sheet('S').style(50, 2), null, 'column style undone');
  // history survives a long run and keeps the cap
  for (let i = 0; i < 400; i++) set('J' + (i + 1), i); t.ok(wb.undoStack.length <= wb.maxHistory, 'history capped'); for (let i = 0; i < 50; i++) wb.undo(); t.eq(val(wb, 'S', 'J350'), 349, 'deep undo leaves earlier cells'); t.eq(val(wb, 'S', 'J351'), null, 'deep undo removed later cells');
}

// ---- copy / paste with reference adjustment
{
  const wb = newBook(['S', 'Other']); const s = 0;
  fill(wb, 'S', 'A1', [[1, 2], [3, 4], [5, 6]]); put(wb, 'S', 'C1', '=A1+$B$1'); put(wb, 'S', 'D1', '=SUM(A1:B1)'); put(wb, 'S', 'E1', '=Other!A1+A1');
  const block = wb.readBlock(s, 0, 2, 0, 4);
  wb.apply(wb.planPaste(s, 2, 2, block)); // paste C1:E1 down two rows to C3:E3
  t.eq(wb.raw(s, 2, 2), '=A3+$B$1', 'relative moves, absolute stays'); t.eq(wb.raw(s, 2, 3), '=SUM(A3:B3)', 'range moves'); t.eq(wb.raw(s, 2, 4), '=Other!A3+A3', 'sheet-qualified ref moves'); t.eq(val(wb, 'S', 'C3'), 5 + 2, 'pasted formula value');
  wb.apply(wb.planPaste(s, 3, 5, block)); t.eq(wb.raw(s, 3, 5), '=D4+$B$1', 'moved right and down'); wb.undo(); t.eq(wb.raw(s, 3, 5), null, 'paste undone in one step');
  wb.apply(wb.planPaste(s, 0, 0, wb.readBlock(s, 0, 2, 0, 2))); t.eq(wb.raw(s, 0, 0), '=#REF!+$B$1', 'reference pushed off the sheet becomes #REF!'); t.eq(val(wb, 'S', 'A1'), ERR.REF, 'and evaluates to #REF!');
  // block copy of values + styles
  wb.apply([{ sid: s, r: 6, c: 0, raw: 42, style: { nf: '0.0%', b: true } }]); wb.apply(wb.planPaste(s, 7, 0, wb.readBlock(s, 6, 0, 6, 0))); t.eq(val(wb, 'S', 'A8'), 42, 'pasted constant'); t.eq(wb.sheet('S').style(7, 0).nf, '0.0%', 'pasted style');
  wb.apply(wb.planPaste(s, 8, 0, wb.readBlock(s, 6, 0, 6, 0), { valuesOnly: true })); t.eq(wb.sheet('S').style(8, 0), null, 'paste values only leaves style');
  t.eq(wb.blockToTSV(wb.readBlock(s, 1, 0, 2, 1)), '3\t4\n5\t6', 'TSV for the system clipboard');
}

// ---- fill handle
{
  const wb = newBook(); const s = 0; const run = (src, dst) => wb.apply(wb.planFill(s, src, dst));
  fill(wb, 'S', 'A1', [[1], [2]]); run({ r1: 0, c1: 0, r2: 1, c2: 0 }, { r1: 0, c1: 0, r2: 4, c2: 0 }); t.eq([2, 3, 4].map((r) => val(wb, 'S', 'A' + (r + 1))), [3, 4, 5], 'linear series 1,2 -> 3,4,5');
  fill(wb, 'S', 'B1', [[10], [20], [30]]); run({ r1: 0, c1: 1, r2: 2, c2: 1 }, { r1: 0, c1: 1, r2: 4, c2: 1 }); t.eq([val(wb, 'S', 'B4'), val(wb, 'S', 'B5')], [40, 50], 'step 10');
  fill(wb, 'S', 'C1', [['Q1']]); run({ r1: 0, c1: 2, r2: 0, c2: 2 }, { r1: 0, c1: 2, r2: 3, c2: 2 }); t.eq([val(wb, 'S', 'C2'), val(wb, 'S', 'C4')], ['Q2', 'Q4'], 'text with trailing number increments');
  fill(wb, 'S', 'D1', [['P-007']]); run({ r1: 0, c1: 3, r2: 0, c2: 3 }, { r1: 0, c1: 3, r2: 2, c2: 3 }); t.eq(val(wb, 'S', 'D3'), 'P-009', 'zero padding preserved');
  fill(wb, 'S', 'E1', [[5]]); run({ r1: 0, c1: 4, r2: 0, c2: 4 }, { r1: 0, c1: 4, r2: 2, c2: 4 }); t.eq([val(wb, 'S', 'E2'), val(wb, 'S', 'E3')], [5, 5], 'single number copies');
  fill(wb, 'S', 'F1', [['a'], ['b']]); run({ r1: 0, c1: 5, r2: 1, c2: 5 }, { r1: 0, c1: 5, r2: 4, c2: 5 }); t.eq([2, 3, 4].map((r) => val(wb, 'S', 'F' + (r + 1))), ['a', 'b', 'a'], 'text pattern repeats');
  put(wb, 'S', 'G1', 1); put(wb, 'S', 'H1', '=G1*10'); run({ r1: 0, c1: 7, r2: 0, c2: 7 }, { r1: 0, c1: 7, r2: 2, c2: 7 }); t.eq(wb.raw(s, 2, 7), '=G3*10', 'formula fill adjusts references');
  put(wb, 'S', 'J5', 4); put(wb, 'S', 'K5', 6); run({ r1: 4, c1: 9, r2: 4, c2: 10 }, { r1: 4, c1: 7, r2: 4, c2: 10 }); t.eq([val(wb, 'S', 'I5'), val(wb, 'S', 'H5')], [2, 0], 'fill to the left continues the series backwards');
  put(wb, 'S', 'M1', 1); put(wb, 'S', 'N1', 2); run({ r1: 0, c1: 12, r2: 0, c2: 13 }, { r1: 0, c1: 12, r2: 0, c2: 16 }); t.eq([val(wb, 'S', 'O1'), val(wb, 'S', 'Q1')], [3, 5], 'fill to the right');
  put(wb, 'S', 'S10', 3); put(wb, 'S', 'S11', 4); run({ r1: 9, c1: 18, r2: 10, c2: 18 }, { r1: 7, c1: 18, r2: 10, c2: 18 }); t.eq([val(wb, 'S', 'S9'), val(wb, 'S', 'S8')], [2, 1], 'fill upward');
  const e0 = wb.undoStack.length; run({ r1: 0, c1: 0, r2: 1, c2: 0 }, { r1: 0, c1: 0, r2: 8, c2: 0 }); t.eq(wb.undoStack.length - e0, 1, 'a fill is one undo step');
}

// ---- CSV round trip
{
  const wb = newBook(['S', 'Copy']);
  fill(wb, 'S', 'A1', [['Project', 'Budget', 'Note', 'Start'], ['Harbour, Phase 1', 1250000.5, 'says "hi"', null], ['Line\nbreak', -3, '', null], ['Tidy', 0.125, 'x', null]]);
  put(wb, 'S', 'D2', '2026-03-01'); put(wb, 'S', 'D3', '2027-12-31'); put(wb, 'S', 'E2', '=B2*2'); put(wb, 'S', 'B5', 'TRUE');
  wb.apply([{ sid: 0, r: 1, c: 3, style: { nf: fmt.NF.iso } }, { sid: 0, r: 2, c: 3, style: { nf: fmt.NF.iso } }]);
  const text = wb.exportCSV(0, 'values'); wb.apply(wb.planImportCSV(1, text), { history: false });
  const rows0 = wb.sheetRows(0, 'values'), rows1 = wb.sheetRows(1, 'values'); t.eq(rows1, rows0, 'export -> import -> export is stable');
  t.eq(val(wb, 'Copy', 'A2'), 'Harbour, Phase 1', 'comma in quoted field'); t.eq(val(wb, 'Copy', 'C2'), 'says "hi"', 'embedded quotes'); t.eq(val(wb, 'Copy', 'A3'), 'Line\nbreak', 'embedded newline'); t.eq(val(wb, 'Copy', 'B2'), 1250000.5, 'number'); t.eq(val(wb, 'Copy', 'D2'), fmt.ymdToSerial(2026, 3, 1), 'ISO date -> serial'); t.eq(val(wb, 'Copy', 'E2'), 2500001, 'formula exported as its value');
  t.eq(val(wb, 'Copy', 'B5'), true, 'boolean');
  const f = wb.exportCSV(0, 'formulas'); t.ok(f.includes('=B2*2'), 'formulas mode keeps the formula text'); wb.apply(wb.planImportCSV(1, f, 10, 0), { history: false }); t.eq(wb.raw(1, 11, 4), '=B2*2', 'formula survives import'); t.eq(val(wb, 'Copy', 'E12'), 2500001, 'imported formula evaluates against the imported data');
  t.eq(wb.exportCSV(0, 'display').split('\r\n')[1].startsWith('"Harbour, Phase 1",1250000.5'), true, 'display mode');
}

// ---- a 100,000-formula column loads and recalculates incrementally
{
  const wb = newBook(); const n = 100000, ch = []; for (let i = 0; i < n; i++) { ch.push({ sid: 0, r: i, c: 0, raw: i }); ch.push({ sid: 0, r: i, c: 1, raw: `=A${i + 1}*2` }); }
  let t0 = Date.now(); wb.apply(ch, { history: false }); const loadMs = Date.now() - t0;
  t.eq(val(wb, 'S', 'B' + n), (n - 1) * 2, '100k formulas computed'); t0 = Date.now(); put(wb, 'S', 'A500', 1); const editMs = Date.now() - t0;
  t.eq(wb.stats.lastEvals, 1, 'one edit among 100k formulas evaluates one cell'); console.log(`  100,000 formulas: load+recalc ${loadMs} ms, single-cell edit ${editMs} ms`); t.ok(loadMs < 8000, '100k formula load under 8 s');
}
t.done();
