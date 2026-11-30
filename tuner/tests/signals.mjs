// Shared synthetic-signal helpers for the tuner tests (not a test file itself).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export const P = require('../js/core/pitch.js');
export const N = require('../js/core/notes.js');
export const S = require('../js/core/synth.js');
export const FFTm = require('../js/core/fft.js');
export const SP = require('../js/core/spectro.js');
export const PR = require('../js/core/practice.js');
export const MIC = require('../js/core/mic.js');

export const TAU = 2 * Math.PI;
export const cents = (f, ref) => 1200 * Math.log2(f / ref);
export const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
export const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };

/** Pure sine, amplitude amp, random-ish phase. */
export function sine(f, sr, L, phase = 0, amp = 0.5) { const x = new Float32Array(L); for (let i = 0; i < L; i++) x[i] = amp * Math.sin(TAU * f * i / sr + phase); return x; }

/**
 * Harmonic tone. o: f0, sr, L, amps (amplitudes of harmonics 1..K), phases, vibCents, vibRate, decay (1/s), t0 (start time offset for
 * the envelope and vibrato phase).
 */
export function harmonic(o) {
  const { f0, sr, L, amps } = o, x = new Float32Array(L), c = (o.vibCents || 0) * Math.LN2 / 1200, vr = TAU * (o.vibRate || 5.5), t0 = o.t0 || 0;
  let ph = 0;
  for (let i = 0; i < L; i++) {
    const t = t0 + i / sr;
    ph += TAU * f0 * (1 + c * Math.sin(vr * t + (o.vibPhase || 0))) / sr;
    let s = 0;
    for (let k = 0; k < amps.length; k++) if (k + 1 < sr * 0.49 / f0) s += amps[k] * Math.sin((k + 1) * ph + (o.phases ? o.phases[k] : 0));
    x[i] = s * (o.decay ? Math.exp(-o.decay * t) : 1);
  }
  return x;
}
export function rms(x) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / x.length); }
/** Add Gaussian white noise at the given SNR (dB) measured over this frame. */
export function addNoise(x, snrDb, r) {
  const sig = rms(x), sigma = sig / Math.pow(10, snrDb / 20), y = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) y[i] = x[i] + sigma * S.gauss(r);
  return y;
}
export function whiteNoise(n, amp, r) { const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = amp * S.gauss(r); return x; }
/** Pink noise (Paul Kellet's filter) normalised to the requested rms. */
export function pinkNoise(n, amp, r) {
  const x = new Float32Array(n); let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = S.gauss(r); b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    x[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362; b6 = w * 0.115926;
  }
  const g = amp / rms(x); for (let i = 0; i < n; i++) x[i] *= g; return x;
}
/** Brown(ian) noise: integrated white noise with a leak so it stays bounded; normalised to rms. */
export function brownNoise(n, amp, r) {
  const x = new Float32Array(n); let a = 0;
  for (let i = 0; i < n; i++) { a = 0.998 * a + S.gauss(r); x[i] = a; }
  const g = amp / rms(x); for (let i = 0; i < n; i++) x[i] *= g; return x;
}

/** Run a tracker over a whole signal and return the per-hop results as plain objects. */
export function track(x, sr, opt = {}) {
  const tr = new P.Tracker(Object.assign({ sampleRate: sr }, opt)), out = [];
  tr.push(x, x.length, (r) => out.push(Object.assign({}, r)));
  return { tr, out };
}
