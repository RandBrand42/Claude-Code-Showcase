// Shared helpers for the Tabula tests (not itself a test: the runner only picks *.test.mjs).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export const Lexer = require('../js/lexer.js');
export const Parser = require('../js/parser.js');
export const V = require('../js/values.js');
export const S = require('../js/storage.js');
export const Heap = require('../js/heap.js');
export const BT = require('../js/btree.js');
export function harness(title) {
  let pass = 0, fail = 0; const t0 = Date.now();
  const check = (cond, label, detail) => { if (cond) pass++; else { fail++; if (fail <= 40) console.log('FAIL ' + label + (detail !== undefined ? '  ' + detail : '')); } };
  const done = (extra) => { console.log(`${title}: ${pass} checks passed, ${fail} failed${extra ? ' | ' + extra : ''} (${((Date.now() - t0) / 1000).toFixed(1)}s)`); process.exit(fail ? 1 : 0); };
  return { check, done, info: (s) => console.log('  ' + s), get pass() { return pass; }, get fail() { return fail; } };
}
/** small deterministic PRNG */
export function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
