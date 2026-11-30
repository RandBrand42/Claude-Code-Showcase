// Robustness of YIN and NSDF: harmonic tones with a missing / weak fundamental, additive noise at 20, 10 and 0 dB SNR, vibrato,
// plucked-string amplitude decay, octave-error rate over 1,000 random signals, and silence / noise-only false positives.
// All numbers are printed so degradation is visible; assertions are set a little below what was measured, and documented in README.
import { P, S, TAU, cents, harmonic, addNoise, whiteNoise, pinkNoise, brownNoise, track } from './signals.mjs';

let pass = 0, fail = 0;
const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail ? '  ' + detail : '')); } };
const sr = 48000, yin = new P.YIN({ sampleRate: sr, fmin: 50 }), mpm = new P.MPM({ sampleRate: sr, fmin: 50 }), L = yin.L;
const isOctave = (e) => { const k = Math.abs(e) / 1200; return Math.abs(e) >= 50 && Math.abs(k - Math.round(k)) < 0.05 && Math.round(k) >= 1; };

/** Random harmonic spectrum whose fundamental period is well defined: two adjacent harmonics >= 0.3 (starting at 1..4, or 2..4 when the fundamental is weak). */
function randomSpec(r, weakFund) {
  const f0 = 80 * Math.pow(1000 / 80, r()), K = 8, amps = new Array(K).fill(0).map(() => (r() < 0.35 ? 0 : r()));
  const weak = weakFund === undefined ? r() < 0.3 : weakFund, k = weak ? 2 + Math.floor(r() * 3) : 1 + Math.floor(r() * 4);
  amps[k - 1] = 0.3 + 0.7 * r(); amps[k] = 0.3 + 0.7 * r();
  if (weak) amps[0] = 0.02 * r();
  return { f0, amps, phases: amps.map(() => r() * TAU), weak };
}
function frame(spec, r, o = {}) {
  let x = harmonic({ f0: spec.f0, sr, L, amps: spec.amps, phases: spec.phases, vibCents: o.vib || 0, vibRate: 3 + 4 * r(), vibPhase: r() * TAU, decay: o.decay || 0, t0: r() * 0.4 });
  let pk = 0; for (let i = 0; i < L; i++) pk = Math.max(pk, Math.abs(x[i]));
  for (let i = 0; i < L; i++) x[i] *= 0.5 / (pk || 1);
  return o.snr !== undefined && o.snr < 200 ? addNoise(x, o.snr, r) : x;
}
function run(n, r, make, spec = randomSpec) {
  const res = { yin: [], mpm: [] };
  for (let i = 0; i < n; i++) {
    const sp = spec(r), x = make(sp, r), a = yin.detect(x), b = mpm.detect(x);
    res.yin.push(a.freq ? cents(a.freq, sp.f0) : NaN); res.mpm.push(b.freq ? cents(b.freq, sp.f0) : NaN);
  }
  return res;
}
const rate = (errs, pred) => errs.filter(pred).length / errs.length;
const within = (lim) => (e) => Math.abs(e) < lim;
const pc = (v) => (100 * v).toFixed(1) + '%';
const lines = [];

// ---- (2a) harmonic-rich signals with a missing / weak fundamental, with noise
const r1 = S.rng(11);
lines.push('harmonic tones (8 random harmonics, 30% with a nearly missing fundamental), 400 frames per row, 48 kHz, frame 2048');
lines.push('SNR        YIN within 50c / 10c    NSDF within 50c / 10c    YIN octave errs   NSDF octave errs');
const floorYin = { 100: 0.98, 20: 0.98, 10: 0.94, 0: 0.85 }, floorMpm = { 100: 0.98, 20: 0.98, 10: 0.97, 0: 0.9 };
for (const snr of [100, 20, 10, 0]) {
  const res = run(400, r1, (sp, r) => frame(sp, r, { snr }));
  const ry = rate(res.yin, within(50)), rm = rate(res.mpm, within(50));
  lines.push(`${(snr === 100 ? 'clean' : snr + ' dB').padEnd(10)} ${pc(ry).padStart(7)} / ${pc(rate(res.yin, within(10))).padStart(6)}       ${pc(rm).padStart(7)} / ${pc(rate(res.mpm, within(10))).padStart(6)}        ${String(res.yin.filter(isOctave).length).padStart(4)}              ${String(res.mpm.filter(isOctave).length).padStart(4)}`);
  check(ry >= floorYin[snr], `YIN accuracy at SNR ${snr}`, pc(ry)); check(rm >= floorMpm[snr], `NSDF accuracy at SNR ${snr}`, pc(rm));
}
{ // weak fundamental only
  const res = run(400, S.rng(12), (sp, r) => frame(sp, r, { snr: 30 }), (r) => randomSpec(r, true));
  const ry = rate(res.yin, within(50)), rm = rate(res.mpm, within(50));
  lines.push(`weak/missing fundamental only, 30 dB SNR: YIN ${pc(ry)}  NSDF ${pc(rm)} within 50 cents`);
  check(ry >= 0.97 && rm >= 0.97, 'missing-fundamental tones are resolved to the true period', `${pc(ry)} ${pc(rm)}`);
}

// ---- (2b) vibrato and amplitude envelope
const r2 = S.rng(21);
for (const [label, o, floor] of [['vibrato +/-25 cents', { vib: 25, snr: 30 }, 0.99], ['vibrato +/-40 cents', { vib: 40, snr: 30 }, 0.97], ['vibrato +/-60 cents (error measured against the centre)', { vib: 60, snr: 30 }, 0.5], ['pluck decay 3 /s', { decay: 3, snr: 30 }, 0.97], ['pluck decay 6 /s', { decay: 6, snr: 30 }, 0.95]]) {
  const res = run(300, r2, (sp, r) => frame(sp, r, o));
  const ry = rate(res.yin, within(50)), rm = rate(res.mpm, within(50));
  lines.push(`${label.padEnd(56)} YIN ${pc(ry).padStart(6)}  NSDF ${pc(rm).padStart(6)} within 50 cents`);
  check(Math.max(ry, rm) >= floor && Math.min(ry, rm) >= floor - 0.05, label, `${pc(ry)} ${pc(rm)}`);
}

// ---- (3) octave errors over 1,000 random signals (random f0, spectrum, SNR 8..infinite, vibrato 0..35 cents, decay 0..5 /s)
const r3 = S.rng(31), N3 = 1000;
const mixed = run(N3, r3, (sp, r) => frame(sp, r, { snr: [100, 40, 25, 15, 10, 8][Math.floor(r() * 6)], vib: r() < 0.5 ? 0 : 35 * r(), decay: r() < 0.5 ? 0 : 5 * r() }));
const octY = mixed.yin.filter(isOctave).length, octM = mixed.mpm.filter(isOctave).length;
const grossY = mixed.yin.filter((e) => !isOctave(e) && !(Math.abs(e) < 50)).length, grossM = mixed.mpm.filter((e) => !isOctave(e) && !(Math.abs(e) < 50)).length;
lines.push(`1,000 random mixed signals: octave errors YIN ${octY} (${pc(octY / N3)})  NSDF ${octM} (${pc(octM / N3)});  other errors > 50 cents: YIN ${grossY}  NSDF ${grossM}`);
const OCT_LIMIT = 0.01;
check(octY / N3 < OCT_LIMIT, `YIN octave-error rate < ${OCT_LIMIT * 100}% over 1,000 signals`, pc(octY / N3));
check(octM / N3 < OCT_LIMIT, `NSDF octave-error rate < ${OCT_LIMIT * 100}% over 1,000 signals`, pc(octM / N3));
{ // the fused + smoothed tracker output on the same kind of signals (1 s tones), counted per voiced hop
  const r = S.rng(32); let hops = 0, bad = 0, oct = 0;
  for (let i = 0; i < 60; i++) {
    const sp = randomSpec(r), x = harmonic({ f0: sp.f0, sr, L: sr, amps: sp.amps, phases: sp.phases, vibCents: 20 * r(), vibRate: 5.5 });
    const noisy = addNoise(x, [30, 15, 10][i % 3], r), { out } = track(noisy, sr);
    for (const o of out) if (o.t > 0.3 && o.voiced) { hops++; const e = cents(o.sf, sp.f0); if (Math.abs(e) >= 50) { bad++; if (isOctave(e)) oct++; } }
  }
  lines.push(`tracker (fused + smoothed) on 60 one-second tones: ${hops} voiced hops, ${pc(bad / hops)} off by >= 50 cents, of which octave errors ${oct}`);
  check(hops > 3000 && bad / hops < 0.02, 'tracker output: < 2% of voiced hops off by 50 cents or more', pc(bad / hops));
}

// ---- silence / noise only: false positives
lines.push('\nsilence and noise only (2 s each, 48 kHz): fraction of hops reported as voiced by the Tracker (gate -50 dBFS), and by the raw detectors');
const r4 = S.rng(41);
const noiseCases = [['digital silence', new Float32Array(sr * 2), 0], ['tiny noise (-100 dBFS)', whiteNoise(sr * 2, 1e-5, r4), 0], ['white noise -30 dBFS', whiteNoise(sr * 2, 0.03, r4), 0.005], ['white noise -10 dBFS', whiteNoise(sr * 2, 0.3, r4), 0.005],
  ['pink noise -30 dBFS', pinkNoise(sr * 2, 0.03, r4), 0.005], ['pink noise -10 dBFS', pinkNoise(sr * 2, 0.3, r4), 0.005], ['brown noise -30 dBFS', brownNoise(sr * 2, 0.03, r4), 0.005], ['brown noise -10 dBFS', brownNoise(sr * 2, 0.3, r4), 0.005]];
for (const [label, x, lim] of noiseCases) {
  const { out } = track(x, sr), v = out.filter((o) => o.t > 0.2), fp = v.filter((o) => o.voiced).length / v.length, raw = v.filter((o) => o.yinC >= 0.5 || o.mpmC >= 0.55).length / v.length;
  lines.push(`${label.padEnd(26)} tracker voiced ${pc(fp).padStart(6)}   raw detector above its confidence floor ${pc(raw).padStart(6)}`);
  check(fp <= lim, `false-positive rate for ${label} <= ${lim * 100}%`, pc(fp));
}
// a quiet real tone must NOT be gated away, and the gate must follow the setting
{
  const sp = { f0: 220, amps: [1, 0.5, 0.25], phases: [0, 1, 2] }, x = harmonic({ f0: 220, sr, L: sr, amps: sp.amps, phases: sp.phases }), q = x.map((v) => v * 0.01);   // about -43 dBFS
  const a = track(q, sr, { gateDb: -50 }).out.filter((o) => o.t > 0.3), b = track(q, sr, { gateDb: -30 }).out.filter((o) => o.t > 0.3);
  check(a.filter((o) => o.voiced).length / a.length > 0.95, 'a -43 dBFS tone is detected with the -50 dB gate');
  check(b.filter((o) => o.voiced).length === 0, 'the same tone is gated out with a -30 dB gate');
}

console.log(lines.join('\n'));
console.log(`\n${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
