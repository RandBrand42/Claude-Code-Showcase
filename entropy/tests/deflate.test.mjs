// DEFLATE compressor: 5,000 random inputs at every level, strategy and container are inflated by node's zlib (the oracle) and by our own
// INFLATE; then compression ratio against zlib at levels 1, 6 and 9 on a text corpus.
import { harness, D, I, CK, zlib, makeInput, sizeFor, rngFor, same, buf, corpus, adversarial } from './lib.mjs';
const T = harness('deflate');
const rng = rngFor(777), N = 5000, strategies = ['default', 'default', 'default', 'rle', 'huffman', 'fixed'];
let bytes = 0, outBytes = 0, tmine = 0, combos = new Set(), types = { stored: 0, fixed: 0, dynamic: 0 }, t0 = Date.now();
for (let n = 0; n < N; n++) {
  const data = makeInput(rng, n % 9, sizeFor(rng, n)), level = Math.floor(rng() * 10), strategy = strategies[Math.floor(rng() * strategies.length)], cont = Math.floor(rng() * 3);
  const opts = { level, strategy, stats: [] };
  if (n % 11 === 0) { opts.segment = 1 + Math.floor(rng() * 400); opts.noMerge = true; }            // many small blocks
  if (n % 13 === 0) opts.force = ['stored', 'fixed', 'dynamic'][Math.floor(rng() * 3)];
  combos.add(level + '/' + strategy + '/' + cont);
  const s0 = process.hrtime.bigint();
  const comp = [D.deflateRaw, D.zlibCompress, D.gzipCompress][cont](data, opts);
  tmine += Number(process.hrtime.bigint() - s0) / 1e9; bytes += data.length; outBytes += comp.length;
  for (const b of opts.stats) types[b.type]++;
  let viaNode = null, err = null;
  try { viaNode = [zlib.inflateRawSync, zlib.inflateSync, zlib.gunzipSync][cont](buf(comp)); } catch (e) { err = e; }
  T.check(viaNode && same(new Uint8Array(viaNode), data), `node inflates ours #${n} kind=${n % 9} level=${level} ${strategy} cont=${cont} size=${data.length} force=${opts.force}`, err && err.message);
  if (n % 4 === 0) { let own = null; try { own = [I.inflateRaw, I.inflateZlib, I.inflateGzip][cont](comp); } catch (e) { err = e; } T.check(own && same(own, data), `our inflate inflates ours #${n}`, err && err.message); }
  if (opts.stats.length && !opts.force) T.check(opts.stats.reduce((a, b) => a + b.tokens, 0) >= 0, 'stats');
}
console.log(`  ${N} inputs, ${(bytes / 1e6).toFixed(1)} MB -> ${(outBytes / 1e6).toFixed(1)} MB, ${combos.size} level/strategy/container combinations; blocks written: ${types.stored} stored, ${types.fixed} fixed, ${types.dynamic} dynamic; ${((Date.now() - t0) / 1000).toFixed(1)}s`);
T.check(combos.size >= 120, 'combination coverage', combos.size);

// adversarial inputs at every level, all containers
let adv = 0;
for (const data of adversarial()) for (let level = 0; level <= 9; level++) {
  const c = D.zlibCompress(data, { level });
  T.check(same(new Uint8Array(zlib.inflateSync(buf(c))), data), `adversarial size=${data.length} level=${level}`); adv++;
  if (level === 6) { T.check(same(new Uint8Array(zlib.gunzipSync(buf(D.gzipCompress(data, { level })))), data), 'gzip adversarial ' + data.length); T.check(same(new Uint8Array(zlib.inflateRawSync(buf(D.deflateRaw(data, { level })))), data), 'raw adversarial ' + data.length); }
}
console.log(`  ${adv} adversarial (empty, 1 byte, runs, all 256 values, noise, one 1 in 300 KB of zeros, ...) x 10 levels: ok`);

// every dynamic block is a complete, length-limited code (checked by decoding our own streams with the strict decoder, which rejects incomplete or over-subscribed sets)
{ const data = makeInput(rngFor(4), 1, 200000), info = D.deflateRaw(data, { level: 9, segment: 300, noMerge: true }); const a = I.annotate(info, { format: 'raw' });
  T.check(!a.error && same(a.data, data), 'multi-block dynamic stream decodes'); let maxLen = 0; for (const b of a.blocks) if (b.lens) for (const l of b.lens) maxLen = Math.max(maxLen, l); T.check(maxLen <= 15 && maxLen > 0, 'code lengths <= 15', maxLen); }

// ratio versus zlib on the corpus
const rows = [], C = corpus(), res = { 1: [], 6: [], 9: [] };
for (const f of C) {
  const row = { name: f.name, size: f.data.length };
  for (const lv of [1, 6, 9]) {
    const t1 = process.hrtime.bigint(); const mine = D.zlibCompress(f.data, { level: lv }); const tm = Number(process.hrtime.bigint() - t1) / 1e9;
    const z = zlib.deflateSync(buf(f.data), { level: lv }); row['L' + lv] = [mine.length, z.length, mine.length / z.length, f.data.length / tm / 1e6];
    res[lv].push(mine.length / z.length); T.check(same(new Uint8Array(zlib.inflateSync(buf(mine))), f.data), 'corpus roundtrip ' + f.name + ' L' + lv);
  }
  rows.push(row);
}
console.log('\n  file'.padEnd(34) + 'size'.padStart(9) + '   level 1 ours/zlib   level 6 ours/zlib   level 9 ours/zlib');
for (const r of rows) console.log('  ' + r.name.padEnd(32) + String(r.size).padStart(9) + [1, 6, 9].map((l) => (`${r['L' + l][0]}/${r['L' + l][1]} (${(r['L' + l][2] * 100 - 100 >= 0 ? '+' : '') + (r['L' + l][2] * 100 - 100).toFixed(1)}%)`).padStart(20)).join(''));
const gm = (a) => Math.exp(a.reduce((s, x) => s + Math.log(x), 0) / a.length);
for (const lv of [1, 6, 9]) { const g = gm(res[lv]); console.log(`  level ${lv}: geometric mean size ratio ours/zlib = ${g.toFixed(4)} (${g >= 1 ? '+' : ''}${((g - 1) * 100).toFixed(2)}%), best ${((Math.min(...res[lv]) - 1) * 100).toFixed(2)}%, worst ${((Math.max(...res[lv]) - 1) * 100).toFixed(2)}%`); }
T.check(gm(res[6]) < 1.05 && gm(res[9]) < 1.05, 'within 5% of zlib at levels 6 and 9 (text corpus, geometric mean)', gm(res[6]) + ' ' + gm(res[9]));
T.check(gm(res[1]) < 1.06, 'within 6% of zlib at level 1', gm(res[1]));
T.done();
