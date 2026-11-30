// Tracker (streaming YIN + NSDF + smoothing): sample-rate independence, block-size independence, octave-jump rejection,
// hold through gaps, onset latency, step response, vibrato readout.
import { P, S, TAU, cents, median, harmonic, addNoise, track } from './signals.mjs';

let pass = 0, fail = 0;
const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail ? '  ' + detail : '')); } };
const lines = [];
const AMPS = [1, 0.55, 0.3, 0.15];

// 1. sample-rate independence: the same 220 Hz tone at nine sample rates
lines.push('sample rate   frame   hop   median error (cents)   voiced');
for (const sr of [8000, 11025, 16000, 22050, 32000, 44100, 48000, 88200, 96000]) {
  const x = harmonic({ f0: 220, sr, L: Math.round(sr * 1.2), amps: AMPS, phases: [0, 1, 2, 3] }), { tr, out } = track(x, sr, { fmax: Math.min(4500, sr * 0.45) });
  const v = out.filter((o) => o.t > 0.4), ok = v.filter((o) => o.voiced), med = median(ok.map((o) => cents(o.sf, 220)));
  lines.push(`${String(sr).padStart(10)}   ${String(tr.L).padStart(5)}  ${String(tr.hop).padStart(4)}   ${med.toFixed(3).padStart(18)}   ${(100 * ok.length / v.length).toFixed(0).padStart(5)}%`);
  check(Math.abs(med) < 1 && ok.length / v.length > 0.98, `220 Hz at ${sr} Hz sampling: median error < 1 cent, voiced`, med.toFixed(3));
}

// 2. results do not depend on how the audio is chopped into blocks
{
  const sr = 48000, x = harmonic({ f0: 330, sr, L: sr, amps: AMPS, phases: [0, 1, 2, 3], vibCents: 20, vibRate: 5 }), ref = track(x, sr).out;
  for (const chunk of [1, 128, 441, 5000]) {
    const tr = new P.Tracker({ sampleRate: sr }), out = [];
    for (let p = 0; p < x.length; p += chunk) tr.push(x.subarray(p, Math.min(x.length, p + chunk)), Math.min(chunk, x.length - p), (r) => out.push(Object.assign({}, r)));
    check(out.length === ref.length && out.every((o, i) => o.sf === ref[i].sf && o.f === ref[i].f && o.voiced === ref[i].voiced), `block size ${chunk}: identical results`);
  }
}

// 3. Smoother: octave-jump rejection
{
  const run = (seq) => { const s = new P.Smoother(), res = []; for (const f of seq) res.push(s.update(f, f > 0)); return { s, res }; };
  const steady = Array(30).fill(220), maxDev = (a) => Math.max(...a.filter((v) => v > 0).map((v) => Math.abs(cents(v, 220))));
  let { res, s } = run([...steady, 440, ...steady]); check(maxDev(res) < 2 && s.rejected === 1, 'a one-hop octave spike is rejected', maxDev(res).toFixed(2));
  ({ res } = run([...steady, ...Array(8).fill(440), ...steady])); check(maxDev(res) < 2, 'an 8-hop octave burst (< 10 hops) is still rejected', maxDev(res).toFixed(2));
  ({ res } = run([...steady, ...Array(5).fill(110), ...steady])); check(maxDev(res) < 2, 'a 5-hop octave-down burst is rejected');
  ({ res } = run([...steady, ...Array(8).fill(660), ...steady])); check(maxDev(res) < 2, 'a twelfth (x3) burst is rejected');
  ({ res } = run([...steady, ...Array(40).fill(440)])); check(Math.abs(cents(res[res.length - 1], 440)) < 2, 'a sustained octave leap (40 hops) is accepted after the confirmation delay');
  const idx = res.findIndex((v, i) => i >= 30 && Math.abs(cents(v, 440)) < 5); check(idx - 30 >= 9 && idx - 30 <= 16, 'the confirmation delay is about 10 hops (100 ms)', String(idx - 30));
  ({ res } = run([...steady, ...Array(30).fill(293.66)])); const j = res.findIndex((v, i) => i >= 30 && Math.abs(cents(v, 293.66)) < 5); check(j - 30 <= 8, 'a normal interval (a fourth up) is followed within 8 hops', String(j - 30));
  ({ res } = run([...steady, ...Array(8).fill(0), ...steady])); check(res.slice(30, 38).every((v) => v > 0), 'a gap shorter than the hold time keeps showing the last pitch');
  ({ res } = run([...steady, ...Array(20).fill(0)])); check(res[res.length - 1] === 0, 'a long gap clears the pitch');
  // median removes isolated outliers that are not octaves
  ({ res } = run([...steady, 250, ...steady])); check(maxDev(res) < 12, 'a single 250 Hz outlier moves the output by less than 12 cents', maxDev(res).toFixed(2));
}

// 4. Tracker: an octave error injected into the audio is not shown
{
  const sr = 48000, a = harmonic({ f0: 220, sr, L: sr, amps: AMPS, phases: [0, 1, 2, 3] }), b = harmonic({ f0: 440, sr, L: Math.round(0.03 * sr), amps: AMPS, phases: [0, 1, 2, 3] });
  const x = a.slice(); for (let i = 0; i < b.length; i++) x[Math.round(0.6 * sr) + i] = b[i];            // 30 ms of 440 Hz in the middle of 220 Hz
  const { out } = track(x, sr), v = out.filter((o) => o.t > 0.3 && o.voiced), worst = Math.max(...v.map((o) => Math.abs(cents(o.sf, 220))));
  check(worst < 50, 'a 30 ms burst an octave up never reaches the displayed pitch', worst.toFixed(1));
}

// 5. onset latency and step response
{
  const sr = 48000, on = 0.5, n = harmonic({ f0: 196, sr, L: sr, amps: AMPS, phases: [0, 1, 2, 3] }), x = new Float32Array(sr * 2);
  for (let i = 0; i < n.length; i++) x[Math.round(on * sr) + i] = n[i];
  const { out } = track(x, sr), first = out.find((o) => o.t > on && o.voiced);
  lines.push(`onset: first voiced hop ${(1000 * (first.t - on)).toFixed(0)} ms after the tone starts`);
  check(first.t - on < 0.15, 'voiced within 150 ms of a note onset', ((first.t - on) * 1000).toFixed(0) + ' ms');
  const a = harmonic({ f0: 220, sr, L: sr, amps: AMPS, phases: [0, 1, 2, 3] }), b = harmonic({ f0: 330, sr, L: sr, amps: AMPS, phases: [0, 1, 2, 3] }), y = new Float32Array(2 * sr);
  y.set(a, 0); y.set(b, sr);
  const r = track(y, sr).out, t = r.find((o) => o.t > 1.0 && o.voiced && Math.abs(cents(o.sf, 330)) < 10);
  lines.push(`step 220 -> 330 Hz: within 10 cents after ${(1000 * (t.t - 1)).toFixed(0)} ms`);
  check(t.t - 1 < 0.25, 'a jump to a new note settles within 250 ms', ((t.t - 1) * 1000).toFixed(0) + ' ms');
}

// 6. vibrato readout through the tracker, with and without noise
{
  const sr = 48000;
  for (const [rate, ext, snr] of [[5.5, 30, 100], [6, 20, 20], [4.8, 40, 100]]) {
    const r = S.rng(rate * 100), x0 = harmonic({ f0: 261.63, sr, L: sr * 4, amps: AMPS, phases: [0, 1, 2, 3], vibCents: ext, vibRate: rate }), x = snr < 100 ? addNoise(x0, snr, r) : x0, { tr, out } = track(x, sr), fs = sr / tr.hop;
    const tk = Float64Array.from(out.map((o) => (o.voiced ? cents(o.sf, 261.63) : NaN))), w = tk.slice(Math.round(fs * 0.8), Math.round(fs * 3.4)), v = P.vibrato(w, w.length, fs);
    check(v.present && Math.abs(v.rate - rate) < 0.3 && v.extent > 0.6 * ext && v.extent < 1.1 * ext, `vibrato ${rate} Hz +/-${ext} c at SNR ${snr}: ${v.rate.toFixed(2)} Hz +/-${v.extent.toFixed(1)} c`);
  }
  const steady = Float64Array.from({ length: 300 }, (_, i) => Math.sin(i * 0.02) * 3), v = P.vibrato(steady, 300, 100); check(!v.present, 'a slow 3-cent drift is not vibrato');
  const nanTrack = new Float64Array(300).fill(NaN); check(!P.vibrato(nanTrack, 300, 100).present, 'an empty track has no vibrato');
}

console.log(lines.join('\n'));
console.log(`\n${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
