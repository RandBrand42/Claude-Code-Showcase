// Corrupt-stream fuzz: 5,000 mutated compressed streams (bit flips, truncation, insertion, deletion, splices, random garbage, bombs) must never hang or
// crash our INFLATE; every one ends in a clean result or a clean InflateError, and output stays under the cap. Results are also compared with node's zlib.
import { harness, D, I, zlib, makeInput, rngFor, same, buf } from './lib.mjs';
const T = harness('inflate fuzz');
const rng = rngFor(2024), N = 5000, CAP = 1 << 21;
const seeds = [];
for (let k = 0; k < 40; k++) {
  const data = makeInput(rng, k % 9, 50 + Math.floor(rng() * 6000)), cont = k % 3;
  seeds.push({ cont, comp: new Uint8Array([zlib.deflateRawSync, zlib.deflateSync, zlib.gzipSync][cont](buf(data), { level: 1 + (k % 9) })) });
  seeds.push({ cont, comp: [D.deflateRaw, D.zlibCompress, D.gzipCompress][cont](data, { level: 1 + (k % 9), segment: 200, noMerge: k % 4 === 0 }) });
}
let okBoth = 0, errBoth = 0, mineOkNodeErr = 0, mineErrNodeOk = 0, diff = 0, capped = 0, maxMs = 0, maxOut = 0, hangs = 0, crashes = 0;
const msgs = new Map();
for (let n = 0; n < N; n++) {
  const s = seeds[n % seeds.length]; let m = new Uint8Array(s.comp);
  const kind = n % 8;
  if (kind === 0) { for (let f = 1 + Math.floor(rng() * 3); f > 0; f--) m[Math.floor(rng() * m.length)] ^= 1 << Math.floor(rng() * 8); }
  else if (kind === 1) m = m.subarray(0, Math.floor(rng() * m.length));
  else if (kind === 2) { const p = Math.floor(rng() * m.length), x = new Uint8Array(m.length + 1 + Math.floor(rng() * 4)); x.set(m.subarray(0, p)); for (let i = p; i < p + (x.length - m.length); i++) x[i] = Math.floor(rng() * 256); x.set(m.subarray(p), p + x.length - m.length); m = x; }
  else if (kind === 3) { const p = Math.floor(rng() * m.length), l = 1 + Math.floor(rng() * 5); m = new Uint8Array([...m.subarray(0, p), ...m.subarray(p + l)]); }
  else if (kind === 4) { for (let f = 1 + Math.floor(rng() * 8); f > 0; f--) m[Math.floor(rng() * m.length)] = Math.floor(rng() * 256); }
  else if (kind === 5) { const o = seeds[Math.floor(rng() * seeds.length)].comp, p = Math.floor(rng() * Math.min(m.length, o.length)); m = new Uint8Array([...m.subarray(0, p), ...o.subarray(p)]); }
  else if (kind === 6) { m = new Uint8Array(20 + Math.floor(rng() * 300)).map(() => Math.floor(rng() * 256)); if (s.cont === 1) { m[0] = 0x78; m[1] = 0x9c; } if (s.cont === 2) { m[0] = 0x1f; m[1] = 0x8b; m[2] = 8; m[3] = 0; } }
  else { for (let f = 1 + Math.floor(rng() * 40); f > 0; f--) m[Math.floor(rng() * m.length)] ^= 1 << Math.floor(rng() * 8); }
  const fmt = ['raw', 'zlib', 'gzip'][s.cont];
  const t0 = process.hrtime.bigint(); let mine = null, err = null;
  try { const inf = new I.Inflater({ format: fmt, maxOutput: CAP }); if (n % 3 === 0) { for (let p = 0; p < m.length; p += 7) inf.write(m.subarray(p, p + 7)); } else inf.write(m); inf.end(); mine = inf.result(); maxOut = Math.max(maxOut, mine.length); }
  catch (e) { err = e; if (!(e instanceof I.InflateError)) { crashes++; console.log('NOT A CLEAN ERROR', n, e && e.stack); } else msgs.set(e.message, (msgs.get(e.message) || 0) + 1); if (/output limit/.test(e.message)) capped++; }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6; maxMs = Math.max(maxMs, ms); if (ms > 2000) hangs++;
  let ref = null, rerr = null;
  try { ref = [zlib.inflateRawSync, zlib.inflateSync, zlib.gunzipSync][s.cont](buf(m)); } catch (e) { rerr = e; }
  if (mine && ref) { if (same(mine, new Uint8Array(ref))) okBoth++; else { diff++; if (diff < 5) console.log('output differs from zlib', n, fmt, mine.length, ref.length); } }
  else if (!mine && !ref) errBoth++;
  else if (mine && !ref) mineOkNodeErr++; else if (!/output limit/.test(err.message)) mineErrNodeOk++;
}
T.check(crashes === 0, 'every failure is a clean InflateError (no TypeError, RangeError, hang)', crashes);
T.check(hangs === 0, 'no input took more than 2 s', 'slowest ' + maxMs.toFixed(0) + ' ms');
T.check(maxOut <= CAP + 258, 'output never exceeds the cap', maxOut);
T.check(diff === 0, 'whenever both decoders succeed, outputs are identical', diff);
console.log(`  ${N} mutated streams: both succeed (identical output) ${okBoth}, both reject ${errBoth}, we accept / zlib rejects ${mineOkNodeErr}, we reject / zlib accepts ${mineErrNodeOk}; slowest ${maxMs.toFixed(0)} ms`);
console.log('  most common rejections: ' + [...msgs].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k} (${v})`).join('; '));
T.check(mineErrNodeOk <= N * 0.003, 'we are not stricter than zlib except on a handful of inputs', mineErrNodeOk);

// zip bombs: tiny streams that expand enormously are stopped at the cap, with memory bounded by the cap
{
  const bomb = zlib.deflateRawSync(Buffer.alloc(64 << 20), { level: 9 });
  let msg = null, inf = new I.Inflater({ format: 'raw', maxOutput: 1 << 20 }); const t0 = Date.now();
  try { inf.write(new Uint8Array(bomb)); inf.end(); } catch (e) { msg = e.message; }
  T.check(/output limit/.test(msg) && inf.outLen <= (1 << 20) + 258, 'a 64 MiB zero bomb (' + bomb.length + ' bytes) stops at the 1 MiB cap', msg + ' out=' + inf.outLen);
  console.log(`  bomb: ${bomb.length} compressed bytes -> expansion ${(64 * 1048576 / bomb.length).toFixed(0)}x, stopped at ${inf.outLen} bytes in ${Date.now() - t0} ms`);
  const ok = I.inflateRaw(new Uint8Array(bomb), { maxOutput: 70 << 20 }); T.check(ok.length === 64 << 20, 'the same stream decodes in full under a larger cap');
  // nested stored blocks of length zero must not loop forever
  const z = new Uint8Array(30000); for (let i = 0; i < z.length; i += 5) { z[i] = 0; z[i + 1] = 0; z[i + 2] = 0; z[i + 3] = 0xff; z[i + 4] = 0xff; }
  let m2 = null; try { I.inflateRaw(z, { maxOutput: 1 << 20 }); } catch (e) { m2 = e.message; } T.check(m2 !== null, 'six thousand empty stored blocks without a final block end in a clean error', m2);
}
T.done();
