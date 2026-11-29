// Tiny shared test harness (not itself a test): load the UMD engine, count passes and failures, print a summary, exit non-zero on failure.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
export const here = path.dirname(fileURLToPath(import.meta.url));
export const E = require(path.join(here, '..', 'js', 'engine.js'));
let pass = 0, fail = 0; const t0 = Date.now();
export const t = (name, fn) => { try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').join('\n       ')); } };
export const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
export const eq = (a, b, m) => { if (a !== b && JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'expected equal') + '\n  got:      ' + JSON.stringify(a) + '\n  expected: ' + JSON.stringify(b)); };
export const near = (a, b, e, m) => { if (!(Math.abs(a - b) <= e)) throw new Error((m || 'not close') + ': ' + a + ' vs ' + b + ' (tolerance ' + e + ')'); };
export const log = (s) => console.log('       ' + s);
export const finish = (name) => { console.log('\n' + name + ': ' + pass + ' passed, ' + fail + ' failed (' + ((Date.now() - t0) / 1000).toFixed(1) + 's)'); process.exit(fail ? 1 : 0); };
/** area-weighted mean of f(i) over cells where pick(i) is true */
export const wmean = (mesh, pick, f) => { let s = 0, a = 0; for (let i = 0; i < mesh.N; i++) if (pick(i)) { s += f(i) * mesh.area[i]; a += mesh.area[i]; } return a ? s / a : NaN; };
export const D2R = Math.PI / 180;
