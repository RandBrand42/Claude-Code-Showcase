// Shared helpers for the Attend tests (not itself a test: the runner only picks *.test.mjs).
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
export const here = path.dirname(fileURLToPath(import.meta.url));
export const R = require('../js/rand.js');
export const AD = require('../js/ad.js');
export const Optim = require('../js/optim.js');
export const GPTm = require('../js/gpt.js');
export const Tok = require('../js/tokenizer.js');
export const Corpus = require('../js/corpus.js');
export const Sample = require('../js/sample.js');
export const Ckpt = require('../js/ckpt.js');
export const Train = require('../js/train.js');
export const Heads = require('../js/analysis.js');

export function harness(title) {
  let pass = 0, fail = 0; const t0 = Date.now();
  const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail !== undefined ? '  ' + detail : '')); } };
  const done = () => { console.log(`${title}: ${pass} checks passed, ${fail} failed (${((Date.now() - t0) / 1000).toFixed(1)}s)`); process.exit(fail ? 1 : 0); };
  return { check, done, info: (s) => console.log('  ' + s) };
}
export const tinyCfg = (o) => Object.assign({ vocab: 7, ctx: 5, dim: 8, heads: 2, layers: 2, tie: true, dropout: 0 }, o);
