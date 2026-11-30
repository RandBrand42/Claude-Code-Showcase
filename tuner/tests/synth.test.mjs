// The built-in demo instruments: do they have the fundamental they claim (measured by the detector, not by the generator)?
// Also: inharmonicity really is in the spectrum, vibrato claims, stream determinism, WAV encoding.
import { P, N, S, FFTm, TAU, cents, median, track } from './signals.mjs';

let pass = 0, fail = 0;
const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail ? '  ' + detail : '')); } };
const lines = [];

// 1. claimed fundamental vs measured, every kind, a spread of notes, two sample rates
const SETS = {
  guitar: { midis: [28, 33, 40, 45, 50, 55, 59, 64, 76], tol: 3, cover: 0.97 },     // bass E1 ... high E4 ... E5
  voice: { midis: [43, 48, 55, 60, 64, 69, 72, 76], tol: 3, cover: 0.97 },
  flute: { midis: [72, 76, 81, 84, 88, 93], tol: 2, cover: 0.97 },
  noisy: { midis: [40, 45, 50, 55, 59, 64], tol: 10, cover: 0.6 }
};
lines.push('kind    sr     notes  worst median error (cents)  worst voiced coverage');
for (const sr of [44100, 48000]) for (const [kind, set] of Object.entries(SETS)) {
  let worstMed = 0, worstCover = 1;
  set.midis.forEach((m, mi) => {
    const detune = [0, -23, 17][mi % 3], f = S.midiToFreq(m) * Math.pow(2, detune / 1200), note = new S.Note(kind, { sampleRate: sr, freq: f, seed: m * 13 + sr % 7 });
    // analyse the steady part only (0.6 s .. 2.0 s): the tracker needs about 0.1 s to fill its frame, so skip the first 0.15 s of the slice
    const full = note.renderAll(), x = full.subarray(Math.round(0.6 * sr), Math.round(2.0 * sr)), { out } = track(x, sr, { fmin: f < 70 ? 25 : 50 });
    const win = out.filter((o) => o.t > 0.15), vo = win.filter((o) => o.voiced);
    const errs = vo.map((o) => cents(o.sf, f)), med = errs.length ? median(errs) : NaN, cover = vo.length / win.length;
    check(Math.abs(med) <= set.tol, `${kind} ${sr} ${N.fullName(m)} ${detune}c: median error within ${set.tol} cents`, med.toFixed(2));
    check(cover >= set.cover, `${kind} ${sr} ${N.fullName(m)} ${detune}c: voiced coverage >= ${set.cover}`, cover.toFixed(2));
    worstMed = Math.max(worstMed, Math.abs(med)); worstCover = Math.min(worstCover, cover);
  });
  lines.push(`${kind.padEnd(7)} ${String(sr).padEnd(6)} ${String(set.midis.length).padStart(5)}  ${worstMed.toFixed(2).padStart(26)}  ${(100 * worstCover).toFixed(0).padStart(20)}%`);
}

// 2. the guitar string is genuinely inharmonic: the 6th partial sits above 6*f0 by f0*6*(sqrt(1+B*36)-1)
{
  const sr = 48000, f0 = 110, B = 0.00012, note = new S.Note('guitar', { sampleRate: sr, freq: f0, B, seed: 5, tau: 8 });
  const n = 32768, x = new Float64Array(n), tmp = new Float32Array(n); note.render(tmp, 0, 2000, n);
  const w = FFTm.makeWindow('blackmanharris', n), re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = tmp[i] * w[i];
  new FFTm.FFT(n).forward(re, im);
  const peak = (fc) => { let b = Math.round(fc * n / sr), best = b; for (let i = b - 12; i <= b + 12; i++) if (Math.hypot(re[i], im[i]) > Math.hypot(re[best], im[best])) best = i; const m = (i) => Math.log(Math.hypot(re[i], im[i])), pa = m(best - 1), pb = m(best), pc = m(best + 1); return (best + 0.5 * (pa - pc) / (pa - 2 * pb + pc)) * sr / n; };   // log-magnitude parabolic interpolation
  for (const k of [1, 3, 6, 9]) {
    const want = k * f0 * Math.sqrt(1 + B * k * k), got = peak(want), harm = k * f0;
    check(Math.abs(got - want) < 0.12, `guitar partial ${k} at k*f0*sqrt(1+Bk^2) = ${want.toFixed(2)} Hz`, got.toFixed(2));
    if (k >= 6) check(Math.abs(got - want) < Math.abs(got - harm), `guitar partial ${k} is closer to the inharmonic position than to the harmonic ${harm} Hz`, `${got.toFixed(2)}`);
  }
}

// 3. vibrato claims and flute steadiness (measured through the tracker)
{
  const sr = 48000, rows = [];
  for (const [rate, ext] of [[5.6, 35], [4.5, 25], [6.5, 40], [5, 15]]) {
    const f = 261.6256, note = new S.Note('voice', { sampleRate: sr, freq: f, dur: 4, vibRate: rate, vibCents: ext, vibDelay: 0.1 }), x = note.renderAll(), { tr, out } = track(x, sr);
    const fs = sr / tr.hop, track_ = Float64Array.from(out.map((o) => (o.voiced ? cents(o.sf, f) : NaN))), win = track_.slice(Math.round(fs * 1.2), Math.round(fs * 3.4)), v = P.vibrato(win, win.length, fs);
    rows.push(`claimed ${rate} Hz +/-${ext} c -> measured ${v.rate.toFixed(2)} Hz +/-${v.extent.toFixed(1)} c`);
    check(v.present && Math.abs(v.rate - rate) < 0.3, `voice vibrato rate ${rate} Hz measured`, v.rate.toFixed(2));
    check(v.extent > 0.6 * ext && v.extent < 1.05 * ext, `voice vibrato extent +/-${ext} cents measured within -40%..+5% (the analysis window smooths it)`, v.extent.toFixed(1));
    const m = median(win.filter((c) => c === c)); check(Math.abs(m) < 3, `voice with vibrato ${rate} Hz is centred on the claim`, m.toFixed(2));
  }
  lines.push('voice vibrato readout: ' + rows.join('; '));
  const fl = new S.Note('flute', { sampleRate: sr, freq: 659.2551, dur: 4 }).renderAll(), { tr, out } = track(fl, sr), fs = sr / tr.hop;
  const win = Float64Array.from(out.slice(120, 330).map((o) => (o.voiced ? cents(o.sf, 659.2551) : NaN))), v = P.vibrato(win, win.length, fs);
  check(!v.present, 'flute is reported as having no vibrato', JSON.stringify(v));
  const sp = Math.max(...win) - Math.min(...win); check(sp < 6, 'flute stays within a 6 cent band', sp.toFixed(2));
}

// 4. DemoSource: determinism, claims, gaps, interruption
{
  const sr = 44100, mk = (o) => new S.DemoSource(Object.assign({ sampleRate: sr, kind: 'guitar', seed: 4, gap: 0.3 }, o));
  const a = mk(), b = mk(), total = sr * 9, xa = new Float32Array(total), xb = new Float32Array(total);
  a.read(xa, total);
  for (let p = 0; p < total;) { const n = Math.min(total - p, 1 + Math.floor(S.rng(p + 1)() * 3000)); b.read(xb.subarray(p, p + n), n); p += n; }
  let same = true, peak = 0, finite = true; for (let i = 0; i < total; i++) { if (xa[i] !== xb[i]) same = false; peak = Math.max(peak, Math.abs(xa[i])); if (!Number.isFinite(xa[i])) finite = false; }
  check(same, 'DemoSource output does not depend on the read block sizes');
  check(finite && peak > 0.2 && peak <= 1, 'demo stream is finite and between -1 and 1', peak.toFixed(3));
  const seen = [], c = mk({ onNote: (info) => seen.push(Object.assign({}, info)) }); c.read(new Float32Array(sr * 12), sr * 12);
  check(seen.length >= 3 && seen[0].midi === 40 && seen[1].midi === 45 && seen[2].midi === 50, 'the default guitar plan walks the strings E2, A2, D3', seen.map((s) => s.midi).join());
  check(seen.every((s) => Math.abs(s.freq - S.midiToFreq(s.midi) * Math.pow(2, s.detune / 1200)) < 1e-9), 'claimed frequency = note frequency with its detune');
  check(seen[1].startSample - seen[0].startSample === Math.round(3.6 * sr) + Math.round(0.3 * sr), 'notes follow each other every duration + gap');
  // gap is exact silence
  const gapStart = Math.round(3.6 * sr) + 50, gapEnd = Math.round(3.9 * sr) - 50; let gapMax = 0; for (let i = gapStart; i < gapEnd; i++) gapMax = Math.max(gapMax, Math.abs(xa[i]));
  check(gapMax === 0, 'the gap between notes is digital silence');
  // playNow interrupts immediately with the requested pitch
  const d = mk(), buf = new Float32Array(sr); d.read(buf, sr); d.playNow({ midi: 57, detune: -10 }); const buf2 = new Float32Array(sr); d.read(buf2, sr);
  check(Math.abs(d.current.freq - S.midiToFreq(57) * Math.pow(2, -10 / 1200)) < 1e-9 && d.current.midi === 57, 'playNow() switches the claimed note');
  const { out } = track(buf2, sr, { fmin: 25 }), v = out.filter((o) => o.t > 0.5 && o.voiced);
  check(v.length > 20 && Math.abs(cents(median(v.map((o) => o.sf)), d.current.freq)) < 3, 'the interrupting note is measured at its claimed pitch');
  // different seeds differ, same seed repeats
  const e = mk({ seed: 5 }), xe = new Float32Array(sr); e.read(xe, sr); let diff = 0; for (let i = 0; i < sr; i++) if (xe[i] !== xa[i]) diff++; check(diff > sr / 2, 'a different seed gives a different (but equally in tune) signal');
  for (const kind of S.KINDS) { const s = mk({ kind }), z = new Float32Array(sr * 3); s.read(z, z.length); let ok = true; for (let i = 0; i < z.length; i++) if (!Number.isFinite(z[i]) || Math.abs(z[i]) > 1) ok = false; check(ok && Math.max(...z.subarray(0, sr)) > 0.05, `${kind}: finite, within [-1, 1], audible`); }
  check(((f) => { try { new S.Note('banjo'); return false; } catch (err) { return true; } })(), 'unknown instrument kind throws');
}

// 5. WAV encoding (the file-upload test path)
{
  const x = Float32Array.from({ length: 2000 }, (_, i) => 0.8 * Math.sin(TAU * 440 * i / 22050)), w = S.encodeWav(x, 22050), dv = new DataView(w.buffer);
  const tag = (o) => String.fromCharCode(w[o], w[o + 1], w[o + 2], w[o + 3]);
  check(tag(0) === 'RIFF' && tag(8) === 'WAVE' && tag(12) === 'fmt ' && tag(36) === 'data' && dv.getUint16(20, true) === 1 && dv.getUint16(22, true) === 1 && dv.getUint32(24, true) === 22050 && dv.getUint16(34, true) === 16, 'WAV header fields');
  check(w.length === 44 + 4000 && dv.getUint32(40, true) === 4000 && dv.getUint32(4, true) === 36 + 4000, 'WAV sizes');
  let maxErr = 0; for (let i = 0; i < x.length; i++) maxErr = Math.max(maxErr, Math.abs(dv.getInt16(44 + 2 * i, true) / 32767 - x[i]));
  check(maxErr < 1 / 32767, 'WAV samples round trip to 16 bits', maxErr.toExponential(2));
}

console.log(lines.join('\n'));
console.log(`\n${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
