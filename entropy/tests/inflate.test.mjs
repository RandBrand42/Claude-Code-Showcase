// INFLATE: decode 5,000 inputs compressed by node's zlib at every level, strategy and container; streaming in odd chunks;
// annotation coverage; clean failures on invalid streams.
import { harness, I, CK, zlib, makeInput, sizeFor, rngFor, same, buf } from './lib.mjs';
const T = harness('inflate');
const rng = rngFor(1234), N = 5000;
const strategies = [zlib.constants.Z_DEFAULT_STRATEGY, zlib.constants.Z_FILTERED, zlib.constants.Z_HUFFMAN_ONLY, zlib.constants.Z_RLE, zlib.constants.Z_FIXED];
const combos = new Set(); let bytes = 0, chunked = 0, annotated = 0, t0 = Date.now(), blockTypes = [0, 0, 0];
for (let n = 0; n < N; n++) {
  const kind = n % 9, data = makeInput(rng, kind, sizeFor(rng, n)), level = Math.floor(rng() * 10), strat = strategies[Math.floor(rng() * 5)], cont = Math.floor(rng() * 3);
  const opts = { level, strategy: strat, windowBits: 9 + Math.floor(rng() * 7), memLevel: 1 + Math.floor(rng() * 9) };
  const comp = [zlib.deflateRawSync, zlib.deflateSync, zlib.gzipSync][cont](buf(data), opts), fmt = ['raw', 'zlib', 'gzip'][cont];
  combos.add(level + '/' + strat + '/' + fmt); bytes += data.length;
  let out = null, err = null;
  try { out = I.inflateAuto === undefined ? null : (fmt === 'raw' ? I.inflateRaw(comp) : fmt === 'zlib' ? I.inflateZlib(comp) : I.inflateGzip(comp)); } catch (e) { err = e; }
  T.check(out && same(out, data), `inflate #${n} kind=${kind} level=${level} strat=${strat} ${fmt} size=${data.length}`, err && err.message);
  if (n % 5 === 0) {   // streaming: random chunk sizes, including single bytes
    const inf = new I.Inflater({ format: fmt }); let p = 0; const cs = [1, 2, 3, 5, 17, 100, 4096][Math.floor(rng() * 7)];
    try { while (p < comp.length) { const c = 1 + Math.floor(rng() * cs); inf.write(comp.subarray(p, p + c)); p += c; } inf.end(); chunked++; T.check(same(inf.result(), data), `streamed #${n} chunk<=${cs}`); } catch (e) { T.check(false, `streamed #${n}`, e.message); }
  }
  if (n % 17 === 0 && comp.length < 40000) {   // every bit attributed exactly once
    const a = I.annotate(comp, { format: fmt }); annotated++;
    let p = 0, ok = !a.error, gap = '';
    for (const e of a.events) { if (e.s !== p || e.e <= e.s) { ok = false; gap = `gap at ${p}: ${e.k} ${e.s}-${e.e}`; break; } p = e.e; }
    T.check(ok && p === comp.length * 8 && same(a.data, data), `annotation covers every bit #${n} ${fmt}`, gap + ' covered=' + p + ' of ' + comp.length * 8 + (a.error ? ' ' + a.error.message : ''));
    for (const b of a.blocks) blockTypes[b.type]++;
  }
}
console.log(`  decoded ${N} streams (${(bytes / 1e6).toFixed(1)} MB output), ${combos.size} distinct level/strategy/container combinations, ${chunked} streamed in small chunks, ${annotated} annotated; blocks seen: stored ${blockTypes[0]}, fixed ${blockTypes[1]}, dynamic ${blockTypes[2]}; ${((Date.now() - t0) / 1000).toFixed(1)}s`);
T.check(combos.size >= 140, 'combination coverage', combos.size);

// multi-member gzip, trailing garbage, stored blocks bigger than a chunk
{
  const a = new Uint8Array(1000).map((_, i) => i * 7 & 255), b = new Uint8Array(3000).map((_, i) => i * 13 & 255);
  const two = Buffer.concat([zlib.gzipSync(buf(a)), zlib.gzipSync(buf(b))]);
  const o = I.inflateGzip(new Uint8Array(two)); T.check(same(o, new Uint8Array(Buffer.concat([buf(a), buf(b)]))), 'two gzip members concatenated');
  const g = zlib.gzipSync(Buffer.from('hello')), tr = new Uint8Array(Buffer.concat([g, Buffer.from('xx')]));
  const inf = new I.Inflater({ format: 'gzip' }); inf.write(tr); inf.end(); T.check(inf.trailing === 2 && Buffer.from(inf.result()).toString() === 'hello', 'trailing bytes after the stream are counted, not decoded');
  const named = zlib.gzipSync(Buffer.from('x')); // gzip header with FNAME, FEXTRA and FCOMMENT built by hand
  const hdr = Buffer.from([0x1f, 0x8b, 8, 4 | 8 | 16, 0, 0, 0, 0, 0, 3, 3, 0, 65, 66, 67, ...Buffer.from('file.txt\0'), ...Buffer.from('note\0')]);
  const hand = Buffer.concat([hdr, named.subarray(10)]); T.check(Buffer.from(I.inflateGzip(new Uint8Array(hand))).toString() === 'x', 'gzip FEXTRA/FNAME/FCOMMENT header parsed');
}

// output sink: a multi-megabyte stream is delivered in pieces while the decoder keeps only a 32 KiB window (plus what has not been flushed)
{
  const big = new Uint8Array(6 << 20); for (let i = 0; i < big.length; i++) big[i] = (i * 7 + (i >> 9)) & 255 ^ ((i % 4093) === 0 ? 255 : 0);
  for (const [fmt, comp] of [['gzip', zlib.gzipSync(buf(big))], ['zlib', zlib.deflateSync(buf(big), { level: 1 })], ['raw', zlib.deflateRawSync(buf(big))]]) {
    const parts = []; let got = 0, peak = 0; const inf = new I.Inflater({ format: fmt, sink: (c) => { parts.push(c.slice()); got += c.length; } });
    for (let p = 0; p < comp.length; p += 9000) { inf.write(new Uint8Array(comp.subarray(p, p + 9000))); peak = Math.max(peak, inf.out.length); } inf.end();
    const all = new Uint8Array(got); let o = 0; for (const c of parts) { all.set(c, o); o += c.length; }
    T.check(same(all, big), `sink delivers all ${fmt} output in order (${parts.length} pieces)`); T.check(peak < (4 << 20), `sink keeps the decoder buffer small (${(peak / 1048576).toFixed(1)} MiB for 6 MiB of output)`, peak);
  }
}

// invalid input must fail cleanly with a message
const bad = (name, bytes, fmt) => { let msg = null; try { I.inflateRaw === undefined; (fmt === 'zlib' ? I.inflateZlib : fmt === 'gzip' ? I.inflateGzip : I.inflateRaw)(new Uint8Array(bytes)); } catch (e) { msg = e.message; } T.check(msg !== null && e_ok(msg), 'rejects: ' + name, msg); };
const e_ok = (m) => typeof m === 'string' && m.length > 3;
bad('reserved block type', [0x07], 'raw');
bad('stored LEN/NLEN mismatch', [0x01, 5, 0, 0, 0], 'raw');
bad('truncated stored block', [0x01, 5, 0, 0xfa, 0xff, 1, 2], 'raw');
bad('empty input', [], 'raw');
bad('distance before the start', [0x03, 0x02 | 0x00 ? 0x22 : 0], 'raw');
{ const z = zlib.deflateSync(Buffer.from('some data to checksum')); z[z.length - 1] ^= 1; bad('zlib bad adler32', z, 'zlib'); }
{ const g = zlib.gzipSync(Buffer.from('some data to checksum')); g[g.length - 6] ^= 1; bad('gzip bad crc32', g, 'gzip'); }
{ const g = zlib.gzipSync(Buffer.from('some data to checksum')); bad('gzip truncated trailer', g.subarray(0, g.length - 3), 'gzip'); }
bad('zlib bad header check', [0x78, 0x9d, 3, 0], 'zlib');
bad('gzip not gzip', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'gzip');
{ // dynamic header with an over-subscribed code-length code: HLIT=0 HDIST=0 HCLEN=15, all 3-bit lengths = 1
  const bits = []; const w = (v, n) => { for (let i = 0; i < n; i++) bits.push((v >> i) & 1); };
  w(1, 1); w(2, 2); w(0, 5); w(0, 5); w(15, 4); for (let i = 0; i < 19; i++) w(1, 3);
  const o = new Uint8Array(Math.ceil(bits.length / 8)); bits.forEach((b, i) => { o[i >> 3] |= b << (i & 7); }); bad('over-subscribed code-length code', o, 'raw'); }
{ const o = I.annotate(new Uint8Array([0x03, 0x00])); T.check(!o.error && o.events.length === 4 && o.totalBits === 16, 'empty fixed block annotates as BFINAL, BTYPE, EOB, padding', o.events.map((e) => e.k).join()); }
T.done();
