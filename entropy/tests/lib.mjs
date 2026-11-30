// Shared helpers for the Entropy tests (not itself a test: the runner only picks *.test.mjs).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
export const here = path.dirname(fileURLToPath(import.meta.url));
export const U = require('../js/util.js');
export const CK = require('../js/checksum.js');
export const H = require('../js/huffman.js');
export const LZ = require('../js/lz77.js');
export const D = require('../js/deflate.js');
export const I = require('../js/inflate.js');
export const zlib = require('node:zlib');
export const nodeCrypto = require('node:crypto');
export const load = (name) => require('../js/' + name);

export function harness(title) {
  let pass = 0, fail = 0; const t0 = Date.now();
  const check = (cond, label, detail) => { if (cond) pass++; else { fail++; if (fail <= 40) console.log('FAIL ' + label + (detail !== undefined ? '  ' + detail : '')); } };
  const done = () => { console.log(`${title}: ${pass} checks passed, ${fail} failed (${((Date.now() - t0) / 1000).toFixed(1)}s)`); process.exit(fail ? 1 : 0); };
  return { check, done, info: (s) => console.log('  ' + s), get pass() { return pass; }, get fail() { return fail; } };
}

const WORDS = 'the of and to in is that for it as was with be by on not he this are or his from at which but have an had they you were their one all we can her has there been if more when will would who so no'.split(' ')
  .concat('compress entropy symbol window literal distance length block table stream decoder encoder header checksum buffer pointer lattice kernel galaxy harbour river bridge signal packet'.split(' '));

/** A deterministic family of test inputs: random bytes, text, runs, structured records, mutated repeats, tiny alphabets, sparse. */
export function makeInput(rng, kind, size) {
  const out = new Uint8Array(size);
  const ri = (n) => Math.floor(rng() * n);
  switch (kind) {
    case 0: for (let i = 0; i < size; i++) out[i] = ri(256); break;                                   // incompressible
    case 1: { let s = '', i = 0; while (s.length < size) { s += WORDS[ri(WORDS.length)] + (rng() < 0.1 ? '.\n' : rng() < 0.08 ? ', ' : ' '); } for (; i < size; i++) out[i] = s.charCodeAt(i); break; }
    case 2: { let i = 0; while (i < size) { const b = ri(256), r = 1 + (rng() < 0.2 ? ri(1000) : ri(12)); for (let k = 0; k < r && i < size; k++) out[i++] = b; } break; }
    case 3: { let i = 0, id = ri(1000); while (i < size) { const row = `{"id":${id++},"name":"user${ri(300)}","score":${(rng() * 100).toFixed(2)},"ok":${rng() < 0.5}}\n`; for (let k = 0; k < row.length && i < size; k++) out[i++] = row.charCodeAt(k); } break; }
    case 4: { const plen = 1 + ri(60), pat = new Uint8Array(plen); for (let i = 0; i < plen; i++) pat[i] = ri(256); for (let i = 0; i < size; i++) out[i] = rng() < 0.03 ? ri(256) : pat[i % plen]; break; }
    case 5: { const a = 2 + ri(4); for (let i = 0; i < size; i++) out[i] = 97 + ri(a); break; }       // tiny alphabet
    case 6: for (let i = 0; i < size; i++) out[i] = rng() < 0.04 ? ri(256) : 0; break;               // sparse
    case 7: { const dv = new DataView(out.buffer); let v = ri(1000); for (let i = 0; i + 4 <= size; i += 4) { v += ri(7); dv.setUint32(i, v, true); } break; } // counters
    default: out.fill(ri(256));
  }
  return out;
}
export function sizeFor(rng, i) {
  if (i < 12) return [0, 1, 2, 3, 4, 5, 255, 256, 257, 258, 259, 1000][i];
  const r = rng();
  if (r < 0.45) return Math.floor(rng() * 300);
  if (r < 0.85) return Math.floor(rng() * 12000);
  if (r < 0.98) return Math.floor(rng() * 70000);
  return 70000 + Math.floor(rng() * 180000);
}
/** Inputs that stress edge cases for any codec. */
export function adversarial() {
  const rng = U.mulberry32(99), L = [];
  L.push(new Uint8Array(0), new Uint8Array([0]), new Uint8Array([255]), new Uint8Array([1, 2]));
  for (const n of [2, 3, 4, 5, 15, 16, 17, 255, 256, 257, 1000, 65535, 65536, 65537, 100000]) L.push(new Uint8Array(n).fill(7));
  const all = new Uint8Array(256); for (let i = 0; i < 256; i++) all[i] = i; L.push(all);
  const all4 = new Uint8Array(1024); for (let i = 0; i < 1024; i++) all4[i] = i & 255; L.push(all4);
  const rev = new Uint8Array(256); for (let i = 0; i < 256; i++) rev[i] = 255 - i; L.push(rev);
  const noise = new Uint8Array(70000); for (let i = 0; i < noise.length; i++) noise[i] = Math.floor(rng() * 256); L.push(noise);
  const zs = new Uint8Array(300000); zs[299999] = 1; L.push(zs);
  const ab = new Uint8Array(50001); for (let i = 0; i < ab.length; i++) ab[i] = i & 1 ? 98 : 97; L.push(ab);
  const fib = [97, 98]; while (fib.length < 20000) fib.push(...[...fib.slice(0, fib.length)].slice(-Math.min(fib.length, 5000))); L.push(Uint8Array.from(fib.slice(0, 20000)));
  return L;
}
/** A fixed text corpus drawn from files of this repository that do not belong to the Entropy app, plus generated documents. */
export function corpus() {
  const root = path.resolve(here, '..', '..'), files = ['kernel/README.md', 'cartograph/README.md', 'kernel/js/compiler.js', 'cartograph/js/citygen.js', 'tools/browse.mjs', 'tools/smoke.mjs', 'assets/showcase-nav.js'];
  const out = [];
  for (const f of files) { try { out.push({ name: f, data: new Uint8Array(fs.readFileSync(path.join(root, f))) }); } catch (e) { /* file moved by someone else: skip */ } }
  const rng = U.mulberry32(5);
  out.push({ name: 'generated prose 200 KB', data: makeInput(rng, 1, 200000) }, { name: 'generated JSON 200 KB', data: makeInput(rng, 3, 200000) });
  return out;
}
export const rngFor = (seed) => U.mulberry32(seed);
export const buf = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.length);
export const same = (a, b) => a.length === b.length && Buffer.compare(buf(a), buf(b)) === 0;
