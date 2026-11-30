// Huffman code construction: Kraft equality, the length limit, optimality (against ordinary Huffman, and against exhaustive search for small
// alphabets), canonical-code prefix freedom, and CRC-32 / Adler-32 against node's zlib.
import { harness, H, CK, zlib, buf, rngFor } from './lib.mjs';
const T = harness('huffman and checksums');
const rng = rngFor(31);
const randFreq = (n, p) => { const f = []; for (let i = 0; i < n; i++) f.push(rng() < p ? 0 : 1 + Math.floor(Math.pow(rng(), 3 + rng() * 6) * (rng() < 0.3 ? 1e6 : 200))); return f; };

// 1. Kraft equality + limit + optimality vs unlimited Huffman, 4,000 random histograms
let bound = 0, hits = 0;
for (let t = 0; t < 4000; t++) {
  const n = 2 + Math.floor(rng() * (t % 5 === 0 ? 286 : 40)), f = randFreq(n, rng() * 0.5), used = f.filter((x) => x > 0).length;
  if (used < 2) continue;
  const lim = [15, 15, 15, 12, 10, 9, 8, 7][t % 8]; if (used > (1 << lim)) continue;
  const l = H.limitedLengths(f, lim), u = H.huffmanLengths(f), k = H.kraft(l, lim);
  T.check(k[0] === k[1], 'Kraft equality (complete code)', `t=${t} lim=${lim}`);
  T.check(Math.max(...l) <= lim, 'length limit respected');
  T.check(l.every((x, i) => (x > 0) === (f[i] > 0)), 'zero-frequency symbols get no code');
  T.check(H.cost(f, l) >= H.cost(f, u), 'limited cost never below the unlimited optimum');
  if (Math.max(...u) <= lim) { T.check(H.cost(f, l) === H.cost(f, u), 'limit not binding => same cost as Huffman', `t=${t}`); hits++; } else bound++;
}
console.log(`  4,000 histograms: ${hits} where the limit does not bind (cost identical to unlimited Huffman), ${bound} where it binds`);

// 2. exhaustive optimum for small alphabets: enumerate every length assignment 1..L that satisfies Kraft equality
function brute(f, L) {
  const idx = f.map((x, i) => i).filter((i) => f[i] > 0), n = idx.length; let best = Infinity;
  const rec = (i, kr, c) => { if (c >= best) return; if (i === n) { if (kr === (1 << L)) best = c; return; } for (let l = 1; l <= L; l++) { const k = kr + (1 << (L - l)); if (k > (1 << L)) continue; rec(i + 1, k, c + f[idx[i]] * l); } };
  rec(0, 0, 0); return best;
}
let bf = 0;
for (let t = 0; t < 600; t++) {
  const n = 2 + Math.floor(rng() * 7), f = randFreq(n, 0.15), used = f.filter((x) => x > 0).length; if (used < 2) continue;
  const L = Math.max(Math.ceil(Math.log2(used)), 2 + Math.floor(rng() * 4));
  T.check(brute(f, L) === H.cost(f, H.limitedLengths(f, L)), `package-merge equals exhaustive optimum n=${used} L=${L}`, JSON.stringify(f)); bf++;
}
console.log(`  ${bf} small alphabets: package-merge cost equals the exhaustive minimum over all complete codes`);

// 3. canonical codes are prefix-free and ordered
for (let t = 0; t < 300; t++) {
  const f = randFreq(2 + Math.floor(rng() * 80), 0.2); if (f.filter((x) => x).length < 2) continue;
  const l = H.limitedLengths(f, 15), c = H.canonical(l), codes = [];
  for (let i = 0; i < l.length; i++) if (l[i]) codes.push(c.code[i].toString(2).padStart(l[i], '0'));
  let ok = true; for (let a = 0; a < codes.length && ok; a++) for (let b = 0; b < codes.length; b++) if (a !== b && codes[b].startsWith(codes[a])) { ok = false; break; }
  T.check(ok, 'canonical code is prefix-free');
}
// 4. single and double symbol
T.check(H.limitedLengths([0, 5, 0], 15)[1] === 1, 'one symbol gets length 1');
T.check(H.deflateLengths([0, 5, 0], 15).filter((x) => x).length === 2, 'deflateLengths forces two codes');
T.check(H.limitedLengths([1, 1, 1, 1], 2).every((x) => x === 2), 'four equal symbols at limit 2');
const fl = new Array(286).fill(0).map((_, i) => Math.pow(2, Math.min(i, 40))); // Fibonacci-like worst case forces deep trees
const deep = H.huffmanLengths(fl), lim15 = H.limitedLengths(fl, 15);
T.check(Math.max(...deep) > 15 && Math.max(...lim15) <= 15 && H.kraft(lim15, 15)[0] === 32768, 'skewed histogram: Huffman exceeds 15 bits, package-merge stays at 15 and complete', Math.max(...deep));
console.log(`  skewed 286-symbol histogram: unlimited Huffman needs ${Math.max(...deep)} bits, package-merge ${Math.max(...lim15)} (cost +${(100 * (H.cost(fl, lim15) / H.cost(fl, deep) - 1)).toFixed(4)}%)`);

// 5. CRC-32 and Adler-32 vs zlib on random data (and incremental use)
let cn = 0;
for (let t = 0; t < 2000; t++) {
  const n = t < 300 ? t : Math.floor(rng() * (t % 50 === 0 ? 200000 : 3000)), d = new Uint8Array(n); for (let i = 0; i < n; i++) d[i] = Math.floor(rng() * 256);
  const ref = zlib.crc32(buf(d)); T.check(CK.crc32(d) === ref, 'crc32 equals zlib', 'n=' + n);
  const adRef = (() => { let a = 1, b = 0; for (let i = 0; i < n; i++) { a = (a + d[i]) % 65521; b = (b + a) % 65521; } return ((b << 16) | a) >>> 0; })();
  T.check(CK.adler32(d) === adRef, 'adler32 equals the definition', 'n=' + n);
  if (n > 10) { const k = 1 + Math.floor(rng() * (n - 1)); T.check(CK.crc32(d.subarray(k), CK.crc32(d.subarray(0, k))) === ref, 'crc32 incremental'); T.check(CK.adler32(d.subarray(k), CK.adler32(d.subarray(0, k))) === adRef, 'adler32 incremental'); }
  cn++;
}
// adler32 cross-check with zlib itself: the trailer of a zlib stream is the adler32 of the data
for (let t = 0; t < 200; t++) { const d = new Uint8Array(Math.floor(rng() * 5000)).map(() => Math.floor(rng() * 256)); const z = zlib.deflateSync(buf(d)); T.check(((z[z.length - 4] << 24 | z[z.length - 3] << 16 | z[z.length - 2] << 8 | z[z.length - 1]) >>> 0) === CK.adler32(d), 'adler32 equals the trailer zlib writes'); }
T.check(CK.crc32(new Uint8Array(0)) === 0 && CK.adler32(new Uint8Array(0)) === 1, 'empty input checksums');
T.check(CK.crc32(new TextEncoder().encode('123456789')) === 0xcbf43926, 'CRC-32 check value 0xCBF43926');
console.log(`  ${cn} random buffers: CRC-32 equals zlib.crc32, Adler-32 equals both the definition and zlib's stream trailers`);
T.done();
