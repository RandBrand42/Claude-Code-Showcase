/* WAV encoder test (pure code, no browser): header fields, clipping, interleaving, round trip.
 *   node resonance/tests/wav.test.mjs        exit 0 when all checks pass */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const Wav = require(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'js', 'wav.js'));

let checks = 0, fails = 0;
const eq = (a, b, msg) => { checks++; if (a !== b) { fails++; console.log('FAIL  ' + msg + ': got ' + a + ', want ' + b); } };
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log('FAIL  ' + msg); } };
const f32 = (...a) => new Float32Array(a);

/* ---- header of a known file: 2 channels, 44100 Hz, 5 frames split over two chunks ---- */
{
  const L = [f32(0, 0.5, -0.5), f32(1, -1)], Rr = [f32(0.25, -0.25, 0.125), f32(0.75, -0.75)];
  const buf = Wav.encode([L, Rr], 44100), v = new DataView(buf), frames = 5;
  const tag = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  eq(buf.byteLength, 44 + frames * 4, 'file length');
  eq(tag(0), 'RIFF', 'RIFF tag'); eq(tag(8), 'WAVE', 'WAVE tag'); eq(tag(12), 'fmt ', 'fmt tag'); eq(tag(36), 'data', 'data tag');
  eq(v.getUint32(4, true), 36 + frames * 4, 'RIFF chunk size (file length - 8)');
  eq(v.getUint32(16, true), 16, 'fmt chunk size');
  eq(v.getUint16(20, true), 1, 'format = 1 (PCM)');
  eq(v.getUint16(22, true), 2, 'channels');
  eq(v.getUint32(24, true), 44100, 'sample rate');
  eq(v.getUint32(28, true), 44100 * 4, 'byte rate');
  eq(v.getUint16(32, true), 4, 'block align');
  eq(v.getUint16(34, true), 16, 'bits per sample');
  eq(v.getUint32(40, true), frames * 4, 'data length');
  // interleaving: L0 R0 L1 R1 ... across the chunk boundary
  const want = [[0, 0.25], [0.5, -0.25], [-0.5, 0.125], [1, 0.75], [-1, -0.75]];
  want.forEach(([l, r], i) => {
    eq(v.getInt16(44 + i * 4, true), Wav.toInt16(l), 'frame ' + i + ' left');
    eq(v.getInt16(44 + i * 4 + 2, true), Wav.toInt16(r), 'frame ' + i + ' right');
  });
  const p = Wav.parse(buf);
  ok(p.ok, 'parse() accepts the encoder output: ' + p.errors.join('; '));
  eq(p.frames, frames, 'parsed frames');
}

/* ---- clipping: out-of-range, infinite and NaN samples ---- */
{
  const buf = Wav.encode([[f32(2, -2, 1.0000001, -1.0000001, Infinity, -Infinity, NaN, 0.99999)], [f32(0, 0, 0, 0, 0, 0, 0, 0)]], 48000), v = new DataView(buf);
  const at = (i) => v.getInt16(44 + i * 4, true);
  eq(at(0), 32767, '+2 clips to +32767'); eq(at(1), -32768, '-2 clips to -32768');
  eq(at(2), 32767, 'just above 1 clips'); eq(at(3), -32768, 'just below -1 clips');
  eq(at(4), 32767, '+Infinity clips'); eq(at(5), -32768, '-Infinity clips');
  eq(at(6), 0, 'NaN becomes silence');
  eq(at(7), 32767, '0.99999 stays full-scale (rounds up)');
  ok(Wav.parse(buf).ok, 'clipped file still parses');
  eq(Wav.toInt16(0), 0, 'zero'); eq(Wav.toInt16(1), 32767, 'full scale +1'); eq(Wav.toInt16(-1), -32768, 'full scale -1');
  eq(Wav.toInt16(0.5), 16384, '0.5 -> 16384'); eq(Wav.toInt16(-0.5), -16384, '-0.5 -> -16384');
}

/* ---- other shapes: mono, 48 kHz, empty, a long multi-chunk take, header-corruption detection ---- */
{
  const mono = Wav.encode([[f32(0.1, 0.2, 0.3)]], 22050), v = new DataView(mono);
  eq(v.getUint16(22, true), 1, 'mono channel count'); eq(v.getUint32(28, true), 22050 * 2, 'mono byte rate'); eq(v.getUint16(32, true), 2, 'mono block align');
  eq(v.getUint32(40, true), 6, 'mono data length'); ok(Wav.parse(mono).ok, 'mono parses');

  const empty = Wav.encode([[], []], 48000);
  eq(empty.byteLength, 44, 'empty recording is a 44-byte header'); ok(Wav.parse(empty).ok, 'empty parses'); eq(Wav.parse(empty).frames, 0, 'empty has 0 frames');

  // 3 s of a 440 Hz sine in 4096-frame chunks (the recorder's block size) plus a partial last block, left louder than right
  const sr = 48000, N = sr * 3 + 1234, L = [], Rr = [];
  for (let s = 0; s < N; s += 4096) {
    const n = Math.min(4096, N - s), a = new Float32Array(n), b = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = Math.sin(2 * Math.PI * 440 * (s + i) / sr); a[i] = 0.8 * x; b[i] = 0.4 * x; }
    L.push(a); Rr.push(b);
  }
  const buf = Wav.encode([L, Rr], sr), p = Wav.parse(buf);
  ok(p.ok, 'long take parses: ' + p.errors.join('; '));
  eq(p.frames, N, 'long take frame count');
  ok(Math.abs(p.seconds - N / sr) < 1e-9, 'duration');
  ok(p.peak > 0.79 && p.peak < 0.81, 'peak about 0.8 (got ' + p.peak.toFixed(3) + ')');
  ok(p.rms > 0.4 && p.rms < 0.5, 'rms is not silent (got ' + p.rms.toFixed(3) + ')');
  // spot check channel separation: right channel is half the left everywhere
  const dv = new DataView(buf);
  let worst = 0;
  for (let i = 0; i < N; i += 997) worst = Math.max(worst, Math.abs(dv.getInt16(44 + i * 4, true) - 2 * dv.getInt16(44 + i * 4 + 2, true)));
  ok(worst <= 2, 'left is twice right at every sampled frame (worst diff ' + worst + ')');

  // validator must be able to fail
  const bad = (mut) => { const c = buf.slice(0); mut(new DataView(c)); return Wav.parse(c).ok; };
  ok(!bad((d) => d.setUint32(4, 1, true)), 'validator rejects a wrong RIFF size');
  ok(!bad((d) => d.setUint16(20, 3, true)), 'validator rejects non-PCM format');
  ok(!bad((d) => d.setUint32(28, 1, true)), 'validator rejects a wrong byte rate');
  ok(!bad((d) => d.setUint16(32, 2, true)), 'validator rejects a wrong block align');
  ok(!bad((d) => d.setUint32(40, 8, true)), 'validator rejects a wrong data length');
  ok(!bad((d) => d.setUint8(8, 0x58)), 'validator rejects a missing WAVE tag');
  ok(!Wav.parse(new ArrayBuffer(10)).ok, 'validator rejects a truncated file');

  // mismatched channels are an error, not a corrupt file
  let threw = false; try { Wav.encode([[f32(1, 2)], [f32(1)]], 48000); } catch (e) { threw = true; }
  ok(threw, 'encode() throws when channels differ in length');
  threw = false; try { Wav.encode([[f32(1, 2)], [f32(1), f32(2)]], 48000); } catch (e) { threw = true; }
  ok(threw, 'encode() throws when chunk boundaries differ between channels');
}

console.log(fails ? '\nFAILED: ' + fails + ' of ' + checks + ' checks' : 'OK: ' + checks + ' WAV checks passed');
process.exit(fails ? 1 : 0);
