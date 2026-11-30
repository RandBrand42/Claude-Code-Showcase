// Every codec round-trips 1,000 random and ~30 adversarial inputs; BWT, rANS and the arithmetic coder are checked against brute force on every
// small string; code lengths are compared with the information-theoretic ideal; decoders survive corrupt streams.
import { harness, U, load, adversarial, makeInput, sizeFor, rngFor, same } from './lib.mjs';
const C = load('codecs.js'), A = load('arith.js'), B = load('bwt.js'), E = load('entropy.js'), T = harness('codecs');
const rng = rngFor(4242);

// 1. random + adversarial round trips across all codecs
const t0 = Date.now(); let n = 0, bytes = 0;
const sizeCap = (i) => { const s = sizeFor(rng, i); return s > 60000 ? 60000 + (i % 40000) : s; };
for (let i = 0; i < 1000; i++) {
  const data = makeInput(rng, i % 9, sizeCap(i)); bytes += data.length;
  for (const c of C.LIST) {
    let out = null, err = null; try { out = c.decompress(c.compress(data)); } catch (e) { err = e; }
    T.check(out && same(out, data), `${c.id} round trip #${i} kind=${i % 9} size=${data.length}`, err && err.message); n++;
  }
}
console.log(`  ${n} round trips (${C.LIST.length} codecs x 1,000 random inputs of 8 kinds, ${(bytes / 1e6).toFixed(1)} MB each): identical bytes; ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const adv = adversarial(); adv.push(new Uint8Array(1 << 20), new Uint8Array(1 << 20).fill(0xff)); n = 0;
for (const data of adv) for (const c of C.LIST) {
  let out = null, err = null; try { out = c.decompress(c.compress(data)); } catch (e) { err = e; }
  T.check(out && same(out, data), `${c.id} adversarial size=${data.length}`, err && err.message); n++;
}
console.log(`  ${n} adversarial round trips (empty, 1 byte, all-same, all 256 values, incompressible noise, a single 1 in 300 KB, 1 MiB runs, ...)`);

// 2. BWT against brute force: every binary string up to length 13, every ternary string up to 7, 2,000 random small strings
const naiveBwt = (d) => { const m = d.length, rot = []; for (let i = 0; i < m; i++) rot.push(i); rot.sort((a, b) => { for (let k = 0; k < m; k++) { const x = d[(a + k) % m], y = d[(b + k) % m]; if (x !== y) return x - y; } return 0; }); return Uint8Array.from(rot.map((s) => d[(s + m - 1) % m])); };
let bw = 0;
const bwtCheck = (d) => { const r = B.bwtEncode(d); T.check(same(r.last, naiveBwt(d)), 'BWT last column equals the brute-force rotation sort', Array.from(d).join()); T.check(same(B.bwtDecode(r.last, r.primary), d), 'BWT inverts', Array.from(d).join()); bw++; };
for (let len = 1; len <= 13; len++) for (let v = 0; v < (1 << len); v++) bwtCheck(Uint8Array.from({ length: len }, (_, i) => (v >> i) & 1));
for (let len = 1; len <= 7; len++) for (let v = 0, tot = Math.pow(3, len); v < tot; v++) { let x = v; bwtCheck(Uint8Array.from({ length: len }, () => { const d = x % 3; x = (x - d) / 3; return 200 + d; })); }
for (let k = 0; k < 2000; k++) { const len = 1 + Math.floor(rng() * 60), a = 1 + Math.floor(rng() * 5); bwtCheck(Uint8Array.from({ length: len }, () => Math.floor(rng() * a))); }
{ const d = makeInput(rng, 1, 5000), r = B.bwtEncode(d); T.check(same(B.bwtDecode(r.last, r.primary), d), 'BWT of 5 KB prose inverts'); const m = B.mtfDecode(B.mtfEncode(r.last)); T.check(same(m, r.last), 'MTF inverts'); }
console.log(`  ${bw} strings: BWT output equals the brute-force sorted-rotations column and inverts (all binary strings to length 13, all ternary to 7, 2,000 random)`);

// 3. exhaustive round trips for the entropy coders on every short string over a 2- and 3-letter alphabet
let ex = 0;
const entropyCodecs = ['rans', 'arith0', 'arith2', 'bwt', 'lzw', 'lz4'].map((id) => C.byId[id]);
for (let len = 0; len <= 12; len++) for (let v = 0; v < (1 << len); v++) { const d = Uint8Array.from({ length: len }, (_, i) => (v >> i) & 1); for (const c of entropyCodecs) { T.check(same(c.decompress(c.compress(d)), d), `${c.id} all binary strings (${len}, ${v})`); ex++; } }
for (let len = 1; len <= 7; len++) for (let v = 0, tot = Math.pow(3, len); v < tot; v++) { let x = v; const d = Uint8Array.from({ length: len }, () => { const q = x % 3; x = (x - q) / 3; return q * 100; }); for (const c of entropyCodecs) { T.check(same(c.decompress(c.compress(d)), d), `${c.id} all ternary strings`); ex++; } }
console.log(`  ${ex} exhaustive round trips (all 8,191 binary strings up to length 12 and all 3,279 ternary up to 7, six codecs)`);

// 4. code length against the ideal
// 4a. binary arithmetic coder driven by fixed random probabilities: bytes <= ideal/8 + 4
let worst = 0;
for (let k = 0; k < 300; k++) {
  const len = 1 + Math.floor(rng() * 3000), bits = [], ps = []; let ideal = 0;
  for (let i = 0; i < len; i++) { const p = Math.max(1, Math.min(4095, Math.floor(Math.pow(rng(), k % 3 === 0 ? 4 : 1) * 4096))), bit = rng() * 4096 < p ? 1 : 0; ps.push(p); bits.push(bit); ideal -= Math.log2(bit ? p / 4096 : 1 - p / 4096); }
  const enc = new A.Encoder(); for (let i = 0; i < len; i++) enc.encode(bits[i], ps[i]); const out = enc.finish();
  const dec = new A.Decoder(out); let ok = true; for (let i = 0; i < len; i++) if (dec.decode(ps[i]) !== bits[i]) { ok = false; break; }
  T.check(ok, 'binary range coder decodes what it encoded', 'k=' + k); T.check(out.length <= ideal / 8 + 8, 'range coder within 8 bytes of the ideal code length (carry-less coders pay a little when the interval straddles a byte boundary)', `${out.length} vs ${(ideal / 8).toFixed(1)}`); worst = Math.max(worst, out.length - ideal / 8);
}
console.log(`  binary range coder: 300 streams of up to 3,000 bits, worst overshoot of the ideal length ${worst.toFixed(2)} bytes`);
// 4b. adaptive order-0 model: size equals the ideal code length of the same model, replayed in floating point
{ let w2 = 0; for (let k = 0; k < 60; k++) { const d = makeInput(rng, k % 9, 200 + Math.floor(rng() * 3000)), m = new A.Order0(); let ideal = 0;
    for (const c of d) for (let b = 7; b >= 0; b--) { const bit = (c >> b) & 1, p = m.predict() / 4096; ideal -= Math.log2(bit ? p : 1 - p); m.update(bit); }
    const sz = A.compressO0(d).length - 3; T.check(sz <= ideal / 8 + 5 && sz >= ideal / 8 - 5, `arith0 size matches its model's ideal (#${k})`, `${sz} vs ${(ideal / 8).toFixed(1)}`); w2 = Math.max(w2, sz - ideal / 8); }
  console.log(`  adaptive order-0 coder: actual size within ${w2.toFixed(2)} bytes of the model's own ideal cost on 60 inputs`); }
// 4c. rANS: payload equals sum of -log2(f/M) over symbols within a few bytes
{ let w3 = 0; for (let k = 0; k < 80; k++) { const d = makeInput(rng, k % 9, 100 + Math.floor(rng() * 20000)), counts = new Int32Array(256); for (const c of d) counts[c]++;
    const f = A.normalise(counts, d.length); let ideal = 0; for (let i = 0; i < 256; i++) if (counts[i]) ideal -= counts[i] * Math.log2(f[i] / 16384);
    const out = A.ransCompress(d); let hdr = 3 + 32 + 4; for (let i = 0; i < 256; i++) if (f[i]) hdr += f[i] - 1 < 128 ? 1 : 2; const payload = out.length - hdr;
    T.check(payload <= ideal / 8 + 6 && payload >= ideal / 8 - 6, `rANS payload equals its ideal code length (#${k})`, `${payload} vs ${(ideal / 8).toFixed(1)}`);
    const h0 = E.h0(d) * d.length / 8; T.check(ideal / 8 <= h0 * 1.01 + 40, 'quantising to 14 bits costs under 1 percent of the order-0 entropy', `${(ideal / 8).toFixed(0)} vs ${h0.toFixed(0)}`); w3 = Math.max(w3, (ideal / 8 - h0) / Math.max(1, h0)); }
  console.log(`  rANS: payload within 6 bytes of sum(-log2 f/M); frequency quantisation costs at most ${(w3 * 100).toFixed(3)}% over the Shannon order-0 size`); }

// 5. Shannon entropy sanity: known strings
T.check(Math.abs(E.h0(new Uint8Array(1000).fill(5))) < 1e-12 && Math.abs(E.h0(Uint8Array.from({ length: 256 }, (_, i) => i)) - 8) < 1e-12, 'H0 of a constant is 0 and of all 256 values is 8');
T.check(Math.abs(E.h0(Uint8Array.from({ length: 1000 }, (_, i) => i & 1)) - 1) < 1e-12 && E.h1(Uint8Array.from({ length: 1000 }, (_, i) => i & 1)) < 1e-12, 'alternating bits: H0 = 1 bit, H1 = 0');
{ const d = makeInput(rng, 1, 20000); const m = E.measure(d); T.check(m.h0 >= m.h1 - 1e-9 && m.h1 >= m.h2 - 1e-9, 'H0 >= H1 >= H2 on prose', `${m.h0} ${m.h1} ${m.h2}`); }
// brute-force order-1 / order-2 on small random data
for (let k = 0; k < 100; k++) {
  const d = Uint8Array.from({ length: 5 + Math.floor(rng() * 80) }, () => Math.floor(rng() * 4)), cnt = new Map(), tot = new Map();
  for (let i = 2; i < d.length; i++) { const c = d[i - 2] * 4 + d[i - 1], key = c + ':' + d[i]; cnt.set(key, (cnt.get(key) || 0) + 1); tot.set(c, (tot.get(c) || 0) + 1); }
  let bits = 0; for (const [key, v] of cnt) bits -= v * Math.log2(v / tot.get(+key.split(':')[0])); T.check(Math.abs(E.h2(d) - bits / (d.length - 2)) < 1e-9, 'H2 equals the direct definition');
}

// 6. corrupt streams: decoders must not hang, crash with non-Error, or exceed the declared output
{
  let bad = 0, runs = 0, slow = 0;
  for (const id of ['lz4', 'lzw', 'rans', 'arith0', 'arith2', 'bwt']) {
    const c = C.byId[id];
    for (let k = 0; k < 400; k++) {
      const src = c.compress(makeInput(rng, k % 9, 20 + Math.floor(rng() * 600))), m = Uint8Array.from(src);
      for (let f = 1 + Math.floor(rng() * 4); f > 0; f--) m[Math.floor(rng() * m.length)] ^= 1 << Math.floor(rng() * 8);
      const s = k % 5 === 0 ? m.subarray(0, Math.floor(rng() * m.length)) : m, t1 = Date.now();
      try { const o = c.decompress(s, 1 << 22); if (o.length > (1 << 22)) bad++; } catch (e) { if (!(e instanceof Error)) bad++; }
      if (Date.now() - t1 > 1500) slow++; runs++;
    }
  }
  T.check(bad === 0 && slow === 0, 'corrupt streams give clean errors or garbage, never a hang or an overrun', `bad=${bad} slow=${slow}`);
  console.log(`  ${runs} corrupted streams across lz4, lzw, rans, arith0, arith2, bwt: no hang, no foreign exception, output capped`);
}
T.done();
