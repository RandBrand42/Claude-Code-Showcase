// FFT against a naive DFT (1e-9), analytic cases (Parseval, linearity, shift, symmetry, pure-tone bins), window functions,
// and the spectrogram analysis built on top (dB scale, log-frequency rows, streaming, colour maps).
import { FFTm, SP, S, TAU } from './signals.mjs';
const { FFT, makeWindow, windowSum, nextPow2 } = FFTm;

let pass = 0, fail = 0;
const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail ? '  ' + detail : '')); } };
const r = S.rng(5);

function naiveDft(re, im, sign = -1) {
  const n = re.length, ore = new Float64Array(n), oim = new Float64Array(n);
  for (let k = 0; k < n; k++) { let sr = 0, si = 0; for (let j = 0; j < n; j++) { const a = sign * TAU * ((j * k) % n) / n, c = Math.cos(a), s = Math.sin(a); sr += re[j] * c - im[j] * s; si += re[j] * s + im[j] * c; } ore[k] = sr; oim[k] = si; }
  return [ore, oim];
}
const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };

// 1. against the naive DFT, complex random inputs
let worst = 0;
for (const n of [2, 4, 8, 16, 32, 64, 128, 256, 512, 1024]) {
  for (let rep = 0; rep < 3; rep++) {
    const re = Float64Array.from({ length: n }, () => r() * 2 - 1), im = Float64Array.from({ length: n }, () => r() * 2 - 1);
    const [nr, ni] = naiveDft(re, im), fr = re.slice(), fi = im.slice(), f = new FFT(n);
    f.forward(fr, fi);
    const d = Math.max(maxDiff(fr, nr), maxDiff(fi, ni)); worst = Math.max(worst, d);
    check(d < 1e-9, `FFT == naive DFT, n=${n}`, d.toExponential(2));
    f.inverse(fr, fi); const rd = Math.max(maxDiff(fr, re), maxDiff(fi, im));
    check(rd < 1e-12, `inverse(forward(x)) == x, n=${n}`, rd.toExponential(2));
  }
}
check(worst < 1e-9, 'worst FFT-vs-DFT error below 1e-9', worst.toExponential(2));
check(((f) => { try { new FFT(1000); return false; } catch (e) { return true; } })(), 'non power-of-two size is rejected');

// 2. analytic cases
{
  const n = 1024, f = new FFT(n);
  // Parseval
  const re = Float64Array.from({ length: n }, () => r() - 0.5), im = new Float64Array(n), e1 = re.reduce((s, v) => s + v * v, 0);
  f.forward(re, im); let e2 = 0; for (let i = 0; i < n; i++) e2 += re[i] * re[i] + im[i] * im[i];
  check(Math.abs(e1 - e2 / n) < 1e-9 * e1, 'Parseval: sum|x|^2 == sum|X|^2 / N', `${e1} vs ${e2 / n}`);
  // linearity
  const x = Float64Array.from({ length: n }, () => r()), y = Float64Array.from({ length: n }, () => r()), a = 2.5, b = -0.75;
  const xr = x.slice(), xi = new Float64Array(n), yr = y.slice(), yi = new Float64Array(n), zr = x.map((v, i) => a * v + b * y[i]), zi = new Float64Array(n);
  f.forward(xr, xi); f.forward(yr, yi); f.forward(zr, zi);
  check(Math.max(maxDiff(zr, xr.map((v, i) => a * v + b * yr[i])), maxDiff(zi, xi.map((v, i) => a * v + b * yi[i]))) < 1e-9, 'linearity: F(ax+by) = aF(x)+bF(y)');
  // impulse -> flat, DC -> bin 0
  const ir = new Float64Array(n), ii = new Float64Array(n); ir[0] = 1; f.forward(ir, ii);
  check(ir.every((v) => Math.abs(v - 1) < 1e-12) && ii.every((v) => Math.abs(v) < 1e-12), 'impulse has a flat unit spectrum');
  const dr = new Float64Array(n).fill(1), di = new Float64Array(n); f.forward(dr, di);
  check(Math.abs(dr[0] - n) < 1e-9 && dr.slice(1).every((v) => Math.abs(v) < 1e-9), 'DC input lands in bin 0 only');
  // pure tone on bin k: |X[k]| = |X[N-k]| = N/2 for a real cosine of amplitude 1, nothing elsewhere
  for (const k of [1, 7, 100, 511]) {
    const cr = Float64Array.from({ length: n }, (_, j) => Math.cos(TAU * k * j / n)), ci = new Float64Array(n); f.forward(cr, ci);
    const mag = (i) => Math.hypot(cr[i], ci[i]), others = Array.from({ length: n }, (_, i) => i).filter((i) => i !== k && i !== n - k).reduce((m, i) => Math.max(m, mag(i)), 0);
    check(Math.abs(mag(k) - n / 2) < 1e-9 && Math.abs(mag(n - k) - n / 2) < 1e-9 && others < 1e-9, `cosine on bin ${k}: |X[k]| = N/2, rest zero`, `${mag(k)} ${others}`);
  }
  // a tone between bins peaks at the nearest bin
  const tr = Float64Array.from({ length: n }, (_, j) => Math.sin(TAU * 50.3 * j / n)), ti = new Float64Array(n); f.forward(tr, ti);
  let pk = 0; for (let i = 1; i < n / 2; i++) if (Math.hypot(tr[i], ti[i]) > Math.hypot(tr[pk], ti[pk])) pk = i;
  check(pk === 50, 'tone at bin 50.3 peaks at bin 50', String(pk));
  // circular shift -> phase ramp; real input -> conjugate symmetry
  const sr_ = Float64Array.from({ length: n }, () => r()), si_ = new Float64Array(n), shift = 37, shr = new Float64Array(n), shi = new Float64Array(n);
  for (let i = 0; i < n; i++) shr[(i + shift) % n] = sr_[i];
  const a_r = sr_.slice(), a_i = si_.slice(); f.forward(a_r, a_i); f.forward(shr, shi);
  let sd = 0; for (let k = 0; k < n; k++) { const c = Math.cos(-TAU * k * shift / n), s = Math.sin(-TAU * k * shift / n); sd = Math.max(sd, Math.abs(a_r[k] * c - a_i[k] * s - shr[k]), Math.abs(a_r[k] * s + a_i[k] * c - shi[k])); }
  check(sd < 1e-9, 'shift theorem', sd.toExponential(2));
  let cs = 0; for (let k = 1; k < n; k++) cs = Math.max(cs, Math.abs(a_r[k] - a_r[n - k]), Math.abs(a_i[k] + a_i[n - k]));
  check(cs < 1e-9, 'real input gives a conjugate-symmetric spectrum', cs.toExponential(2));
}

// 3. windows
{
  const n = 1024, hann = makeWindow('hann', n), hannS = makeWindow('hann', n, true);
  check(Math.abs(windowSum(hann) - n / 2) < 1e-9, 'periodic Hann sums to N/2', String(windowSum(hann)));
  check(hann[0] === 0 && Math.abs(hann[n / 2] - 1) < 1e-15, 'periodic Hann: w[0] = 0, w[N/2] = 1');
  check(hannS[0] === 0 && Math.abs(hannS[n - 1]) < 1e-12 && Math.abs(hannS[1] - hannS[n - 2]) < 1e-15, 'symmetric Hann: both ends 0 and symmetric');
  let cola = 0; for (let i = 0; i < n / 2; i++) cola = Math.max(cola, Math.abs(hann[i] + hann[i + n / 2] - 1));
  check(cola < 1e-12, 'periodic Hann is COLA at 50% overlap (w[i] + w[i+N/2] = 1)', cola.toExponential(2));
  const ham = makeWindow('hamming', n), bl = makeWindow('blackman', n), bh = makeWindow('blackmanharris', n), ft = makeWindow('flattop', n), rc = makeWindow('rect', n);
  check(Math.abs(ham[0] - 0.08) < 1e-12 && Math.abs(ham[n / 2] - 1) < 1e-12, 'Hamming: edge 0.08, centre 1');
  check(Math.abs(bl[0]) < 1e-12 && Math.abs(bl[n / 2] - 1) < 1e-12, 'Blackman: edge 0, centre 1');
  check(Math.abs(bh[n / 2] - 1) < 1e-9 && Math.abs(bh[0] - 6e-5) < 1e-6, 'Blackman-Harris: centre 1, edge 6e-5');
  check(Math.abs(ft[n / 2] - 1) < 1e-6 && ft[0] < 0.001, 'flat-top: centre 1');
  check(windowSum(rc) === n, 'rectangular window is all ones');
  check(((f) => { try { makeWindow('nope', 8); return false; } catch (e) { return true; } })(), 'unknown window type is rejected');
  // processing gain: Hann leakage of a bin-centred sine
  const f = new FFT(n), re = Float64Array.from({ length: n }, (_, j) => hann[j] * Math.sin(TAU * 64 * j / n)), im = new Float64Array(n); f.forward(re, im);
  check(Math.abs(Math.hypot(re[64], im[64]) - 0.5 * windowSum(hann)) < 1e-9, 'windowed sine peak = A * sum(w) / 2');
}

// 4. spectrogram analysis
for (const sr of [44100, 48000, 96000]) {
  const sg = new SP.Spectrogram({ sampleRate: sr, rows: 400, fmin: 60, fmax: 4000, colsPerSec: 60 });
  check(FFTm.isPow2(sg.fftSize) && Math.abs(sg.fftSize / sr - 0.085) < 0.045, `${sr}: FFT size is a power of two near 85 ms`, String(sg.fftSize));
  // bin-centred full-scale sine reads 0 dBFS, amplitude 0.1 reads -20 dBFS
  const kBin = 40, fc = kBin * sg.binHz, x = new Float32Array(sg.fftSize * 2);
  for (const [amp, want] of [[1, 0], [0.1, -20], [0.01, -40]]) {
    for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin(TAU * fc * i / sr);
    sg.push(x, x.length);
    check(Math.abs(sg.binsDb[kBin] - want) < 0.05, `${sr}: sine amplitude ${amp} reads ${want} dBFS`, sg.binsDb[kBin].toFixed(3));
  }
  // off-bin sine: Hann scalloping at most 1.42 dB; frequency estimated from the peak within 0.3 bin
  for (const f0 of [110, 261.63, 440, 1000, 2500]) {
    const y = new Float32Array(sg.fftSize * 2); for (let i = 0; i < y.length; i++) y[i] = 0.5 * Math.sin(TAU * f0 * i / sr);
    sg.push(y, y.length);
    const lvl = sg.peakNear(f0, 100), want = 20 * Math.log10(0.5);
    check(lvl <= want + 0.01 && lvl > want - 1.5, `${sr}: ${f0} Hz sine peak within 1.5 dB of -6.02 dBFS`, lvl.toFixed(2));
    check(Math.abs(sg.peakFreq - f0) < 0.3 * sg.binHz, `${sr}: ${f0} Hz peak frequency within 0.3 bin`, sg.peakFreq.toFixed(2));
    // the strongest row sits on rowOf(f)
    let best = 0; for (let i = 1; i < sg.rows; i++) if (sg.rowsDb[i] > sg.rowsDb[best]) best = i;
    const rowsPerBin = sg.rows / Math.log2(sg.fmax / sg.fmin) * Math.log2(1 + sg.binHz / f0), tolRows = 1.6 + 0.5 * rowsPerBin;
    check(Math.abs(best - sg.rowOf(f0)) <= tolRows, `${sr}: ${f0} Hz appears on row ${sg.rowOf(f0).toFixed(1)} (+/- ${tolRows.toFixed(1)}: a bin is ${rowsPerBin.toFixed(1)} rows wide here)`, String(best));
    check(Math.abs(sg.freqOfRow(sg.rowOf(f0)) - f0) < 1e-6 * f0, `${sr}: freqOfRow(rowOf(f)) round trip`);
  }
  // streaming: odd block sizes make the same number of columns as one big push, buffers are reused
  const total = sr * 2, sig = new Float32Array(total); for (let i = 0; i < total; i++) sig[i] = 0.3 * Math.sin(TAU * 330 * i / sr);
  const a = new SP.Spectrogram({ sampleRate: sr }), b = new SP.Spectrogram({ sampleRate: sr });
  let na = 0, nb = 0, sameBuf = true, firstBuf = null;
  a.push(sig, total, () => { na++; });
  for (let p = 0; p < total;) { const n = Math.min(total - p, 1 + Math.floor(r() * 777)); b.push(sig.subarray(p, p + n), n, (rows) => { nb++; if (!firstBuf) firstBuf = rows; else if (rows !== firstBuf) sameBuf = false; }); p += n; }
  check(na === nb && Math.abs(na - (2 * 60 - Math.ceil(a.fftSize / a.colHop))) <= 1, `${sr}: column count independent of block size (${na} columns in 2 s)`, `${na} ${nb}`);
  check(sameBuf, `${sr}: the same rows buffer is reused for every column (no per-column allocation)`);
  check(Math.max(...Array.from(a.binsDb)) > -12 && a.rowsDb.every((v) => v === v), `${sr}: spectra are finite`);
  // silence -> floor
  const z = new SP.Spectrogram({ sampleRate: sr }); z.push(new Float32Array(sr), sr); check(Math.max(...Array.from(z.binsDb)) === z.floorDb, `${sr}: silence sits on the dB floor`);
  // getRecent returns the newest samples in order
  const rec = new Float32Array(100); a.getRecent(rec, 100); let ok = true; for (let i = 0; i < 100; i++) if (Math.abs(rec[i] - sig[total - 100 + i]) > 1e-6) ok = false;
  check(ok, `${sr}: getRecent() returns the newest samples oldest-first`);
}

// 5. colour maps: perceptual ordering
for (const name of ['inferno', 'viridis']) {
  const lut = SP.makeLut(name); let mono = true, prev = -1;
  for (let i = 0; i < 256; i++) { const l = SP.luminance(SP.lutRgb(lut, i)); if (l < prev - 5e-4) mono = false; prev = l; }
  check(mono, `${name}: relative luminance rises from 0 to 255 (no dip larger than 0.0005; the 10-stop interpolation of viridis wobbles by ~0.0002)`);
  const lo = SP.lutRgb(lut, 0), hi = SP.lutRgb(lut, 255);
  check(SP.luminance(lo) < 0.03 && SP.luminance(hi) > 0.6, `${name}: starts dark, ends bright`, `${SP.luminance(lo).toFixed(3)} -> ${SP.luminance(hi).toFixed(3)}`);
  check(lut[0] >>> 24 === 255 && lut[255] >>> 24 === 255, `${name}: fully opaque packed colours`);
}

console.log(`\n${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
