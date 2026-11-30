// DEFLATE / zlib: our inflate decodes streams made by node's zlib (all levels and strategies); our deflate output is read back by node zlib.
import zlib from 'node:zlib';
import { js, counter, rng } from './lib.mjs';
const B = js('bytes'), { zlibDecompress, inflateRaw } = js('inflate'), { zlibCompress, deflateRaw } = js('deflate');
const t = counter('codec');
const r = rng(12345);

const textWords = ['alpha', 'beta', 'gamma', 'delta', 'function', 'return', 'const', 'the', 'of', 'and', '\n', '    ', '{', '}', ';', 'commit', 'tree', 'parent', 'blob'];
function sample(kind, n) {
  const o = new Uint8Array(n);
  if (kind === 0) for (let i = 0; i < n; i++) o[i] = r.int(256);
  else if (kind === 1) { let s = ''; while (s.length < n) s += r.pick(textWords) + ' '; o.set(B.utf8(s).subarray(0, n)); }
  else if (kind === 2) for (let i = 0; i < n; i++) o[i] = 97 + (i % 7);
  else if (kind === 3) { let v = 0; for (let i = 0; i < n; i++) { if (r.bool(0.05)) v = r.int(256); o[i] = v; } }
  else if (kind === 4) for (let i = 0; i < n; i++) o[i] = r.bool(0.9) ? 0 : r.int(4);
  else { for (let i = 0; i < n; i++) o[i] = r.int(3) + 65; }
  return o;
}
const size = () => { const k = r.int(10); return k === 0 ? 0 : k < 4 ? r.int(60) : k < 8 ? r.int(5000) : r.int(120000); };

// 1. inflate: 5,000 streams from node zlib
const strategies = [zlib.constants.Z_DEFAULT_STRATEGY, zlib.constants.Z_FILTERED, zlib.constants.Z_HUFFMAN_ONLY, zlib.constants.Z_RLE, zlib.constants.Z_FIXED];
let blocksSeen = { stored: 0, fixed: 0, dynamic: 0 };
for (let i = 0; i < 5000; i++) {
  const data = sample(r.int(6), size()), level = i % 10, strat = strategies[r.int(strategies.length)];
  const z = zlib.deflateSync(data, { level, strategy: strat, memLevel: 1 + r.int(9), windowBits: 9 + r.int(7), chunkSize: 64 * (1 + r.int(8)) });
  let ok = false, err = '';
  try { const out = zlibDecompress(new Uint8Array(z)); ok = B.eq(out.data, data) && out.end === z.length; } catch (e) { err = e.message; }
  t.check(ok, `inflate #${i} level ${level} len ${data.length}`, err);
  const raw = zlib.deflateRawSync(data, { level });
  try { const o = inflateRaw(new Uint8Array(raw)); t.check(B.eq(o.data, data) && o.end === raw.length, `inflateRaw #${i}`); } catch (e) { t.check(false, `inflateRaw #${i}`, e.message); }
}
// trailing bytes after a stream: end must point exactly past it (pack walking depends on this)
for (let i = 0; i < 300; i++) {
  const data = sample(r.int(6), r.int(3000)), z = new Uint8Array(zlib.deflateSync(data, { level: r.int(10) })), tail = sample(0, r.int(40));
  const buf = B.concat([new Uint8Array(7), z, tail]);
  try { const o = zlibDecompress(buf, 7); t.check(B.eq(o.data, data) && o.end === 7 + z.length, 'end offset with trailing bytes'); } catch (e) { t.check(false, 'end offset', e.message); }
}
// corrupt streams must throw, not loop or return garbage silently
let rejected = 0, corrupt = 0;
for (let i = 0; i < 300; i++) {
  const data = sample(1, 500 + r.int(2000)), z = new Uint8Array(zlib.deflateSync(data));
  z[2 + r.int(z.length - 2)] ^= 1 << r.int(8); corrupt++;
  try { const o = zlibDecompress(z); if (!B.eq(o.data, data)) { /* checksum should have caught it */ } } catch { rejected++; }
}
t.check(rejected >= corrupt * 0.97, 'corrupted streams are rejected', `${rejected}/${corrupt}`);

// 2. deflate: 3,000 outputs read by node zlib, all levels and modes
const modes = ['auto', 'auto', 'auto', 'stored', 'fixed', 'dynamic'];
let totalIn = 0, totalOut = 0, totalZ = 0;
for (let i = 0; i < 3000; i++) {
  const data = sample(r.int(6), size()), level = i % 10, mode = modes[r.int(modes.length)];
  const z = zlibCompress(data, { level, mode, blockTokens: r.bool(0.3) ? 500 : 16384 });
  let ok = false, err = '';
  try { ok = Buffer.compare(zlib.inflateSync(z), Buffer.from(data)) === 0; } catch (e) { err = e.message; }
  t.check(ok, `deflate #${i} level ${level} mode ${mode} len ${data.length}`, err);
  const self = zlibDecompress(z); t.check(B.eq(self.data, data), `self round trip #${i}`);
  if (mode === 'auto' && level === 6 && data.length > 1000) { totalIn += data.length; totalOut += z.length; totalZ += zlib.deflateSync(data).length; }
}
t.note(`compression on ${totalIn} bytes at level 6: ours ${totalOut} bytes, zlib ${totalZ} bytes (ratio ${(totalOut / totalZ).toFixed(3)})`);
// edge cases
for (const d of [new Uint8Array(0), new Uint8Array([0]), new Uint8Array(70000).fill(7), new Uint8Array(65535), new Uint8Array(65536).map((_, i) => i * 31), sample(0, 200000)]) {
  for (const mode of ['stored', 'fixed', 'dynamic', 'auto']) {
    const z = zlibCompress(d, { mode }); t.check(Buffer.compare(zlib.inflateSync(z), Buffer.from(d)) === 0, `edge ${d.length} ${mode}`);
  }
}
// one-symbol alphabets and the longest possible match
t.check(Buffer.compare(zlib.inflateRawSync(deflateRaw(new Uint8Array(1000).fill(65), { mode: 'dynamic' })), Buffer.alloc(1000, 65)) === 0, 'single-symbol dynamic block');
t.done();
