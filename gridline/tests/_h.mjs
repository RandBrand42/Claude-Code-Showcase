// Shared helpers for the Gridline tests: loads the UMD engine modules under node and provides a tiny assertion runner.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const js = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'js');
export const L = (rel) => require(path.join(js, rel));
export const refs = L('engine/refs.js'), fmt = L('engine/fmt.js'), values = L('engine/values.js'), formula = L('engine/formula.js'), functions = L('engine/functions.js');
export const csv = L('engine/csv.js'), engine = L('engine/engine.js');
export const { ERR, XlError, Spark } = values;

export function runner(name) {
  let pass = 0, fail = 0; const t0 = Date.now();
  const show = (v) => (v instanceof XlError ? v.code : typeof v === 'string' ? JSON.stringify(v) : Array.isArray(v) ? JSON.stringify(v) : String(v));
  const same = (a, b) => (a instanceof XlError && b instanceof XlError ? a.code === b.code : Array.isArray(a) && Array.isArray(b) ? JSON.stringify(a) === JSON.stringify(b) : Object.is(a, b) || a === b);
  const r = {
    ok(cond, msg) { if (cond) pass++; else { fail++; console.log('  FAIL ' + msg); } },
    eq(actual, expected, msg) { if (same(actual, expected)) pass++; else { fail++; console.log(`  FAIL ${msg || ''}: expected ${show(expected)}, got ${show(actual)}`); } },
    near(actual, expected, msg, eps = 1e-6) { if (typeof actual === 'number' && Math.abs(actual - expected) <= eps * Math.max(1, Math.abs(expected))) pass++; else { fail++; console.log(`  FAIL ${msg || ''}: expected ~${expected}, got ${show(actual)}`); } },
    throws(fn, msg) { try { fn(); fail++; console.log('  FAIL ' + msg + ': did not throw'); } catch (e) { pass++; } },
    done() { console.log(`${name}: ${pass} passed, ${fail} failed (${Date.now() - t0} ms)`); process.exit(fail ? 1 : 0); },
  };
  return r;
}

/** A1-notation convenience over a workbook: put(wb,'S','B2','=A1*2'), val(wb,'S','B2') */
export function addr(a1) { const c = refs.parseCell(a1); if (!c) throw new Error('bad address ' + a1); return c; }
export function put(wb, sheet, a1, input) { const { r, c } = addr(a1); return wb.enter(wb.sheet(sheet).sid, r, c, input, { history: false }); }
export function val(wb, sheet, a1) { const { r, c } = addr(a1); return wb.value(wb.sheet(sheet).sid, r, c); }
export function fill(wb, sheet, topLeft, rows) { const { r, c } = addr(topLeft); const sid = wb.sheet(sheet).sid; const ch = []; rows.forEach((row, i) => row.forEach((x, j) => { if (x !== null) ch.push({ sid, r: r + i, c: c + j, raw: x }); })); return wb.apply(ch, { history: false }); }
export const newBook = (sheets = ['S']) => { const wb = new engine.Workbook(); for (const s of sheets) wb.addSheet(s); return wb; };
