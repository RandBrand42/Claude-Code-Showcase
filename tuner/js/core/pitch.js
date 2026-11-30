/**
 * pitch.js - monophonic pitch detection. UMD (window.TunerPitch / require / inline worklet via TunerPitch.__make).
 *
 *   YIN       de Cheveigne & Kawahara 2002: difference function (computed with FFT cross-correlation, O(N log N)),
 *             cumulative mean normalised difference (CMND), absolute threshold, parabolic interpolation.
 *             confidence = 1 - CMND at the chosen lag ("probability that the frame is periodic").
 *   NSDF/MPM  McLeod & Wyvill 2005: normalised square difference function from the (zero-padded, FFT) autocorrelation,
 *             key maxima between zero crossings, first peak >= k * highest peak, parabolic interpolation.
 *             confidence = clarity = the NSDF height at the chosen peak.
 *   Smoother  median-of-5 in the log-frequency domain, octave/twelfth-jump rejection with a confirmation delay,
 *             a hold time through short unvoiced gaps and a light adaptive smoothing step.
 *   Tracker   hop-based streaming wrapper: push(samples) -> a result per hop with both estimates, the fused estimate and
 *             the smoothed one. This is exactly the object that runs in the AudioWorklet.
 *   vibrato() rate/extent of vibrato from a pitch track in cents.
 *
 * Everything is sample-rate independent: the frame length and lag limits are derived from sampleRate, fmin and fmax.
 * The detectors reuse their buffers; detect() returns the same result object every call (copy what you keep).
 */
(function (root, make) {
  var dep = (typeof module === 'object' && module.exports) ? require('./fft.js') : root.TunerFFT;
  var api = make(dep);
  api.__make = make;
  if (typeof module === 'object' && module.exports) module.exports = api; else root.TunerPitch = api;
})(typeof self !== 'undefined' ? self : this, function make(F) {
  'use strict';
  var FFT = F.FFT, nextPow2 = F.nextPow2;
  var LN2 = Math.LN2;
  function log2(x) { return Math.log(x) / LN2; }

  /** Frame length (power of two) that lets a detector see periods down to fmin with room for interpolation. */
  function frameLengthFor(sampleRate, fmin) { return nextPow2(2 * (Math.ceil(sampleRate / fmin) + 3)); }

  /** Parabolic vertex offset in (-1, 1) given three equally spaced samples around an extremum; 0 if degenerate. */
  function parabola(a, b, c) {
    var den = a - 2 * b + c;
    if (den === 0) return 0;
    var d = 0.5 * (a - c) / den;
    return d > 1 ? 1 : d < -1 ? -1 : d;
  }

  // ------------------------------------------------------------------------------------------------ YIN
  function YIN(o) {
    o = o || {};
    this.sampleRate = o.sampleRate || 44100;
    this.fmin = o.fmin || 50;
    this.fmax = o.fmax || 4500;
    this.threshold = o.threshold === undefined ? 0.12 : o.threshold;
    this.relax = o.relax === undefined ? 0.1 : o.relax;
    this.interp = o.interp || 'd';                                  // parabolic interpolation on the raw difference ('d') or on the CMND ('cmnd')
    var L = this.L = o.frameLength || frameLengthFor(this.sampleRate, this.fmin);
    var W = this.W = L >> 1;
    this.fft = new FFT(L);
    this.ar = new Float64Array(L); this.ai = new Float64Array(L);
    this.xr = new Float64Array(L); this.xi = new Float64Array(L);
    this.P = new Float64Array(L + 1);
    this.d = new Float64Array(W);
    this.cmnd = new Float64Array(W);
    this.tauMin = Math.max(2, Math.floor(this.sampleRate / this.fmax));
    this.tauMax = Math.min(W - 2, Math.ceil(this.sampleRate / this.fmin) + 1);
    this.result = { freq: 0, conf: 0, tau: 0 };
  }

  /** Difference function d(tau) = sum_{j<W} (x[j] - x[j+tau])^2 for tau < W, from FFT cross-correlation. */
  YIN.prototype.difference = function (x) {
    var L = this.L, W = this.W, P = this.P, ar = this.ar, ai = this.ai, xr = this.xr, xi = this.xi, d = this.d, i, k;
    P[0] = 0;
    for (i = 0; i < L; i++) { xr[i] = x[i]; xi[i] = 0; ar[i] = i < W ? x[i] : 0; ai[i] = 0; P[i + 1] = P[i] + x[i] * x[i]; }
    this.fft.forward(ar, ai); this.fft.forward(xr, xi);
    for (k = 0; k < L; k++) {                                       // conj(A) * X
      var r = ar[k] * xr[k] + ai[k] * xi[k], im = ar[k] * xi[k] - ai[k] * xr[k];
      xr[k] = r; xi[k] = im;
    }
    this.fft.inverse(xr, xi);
    var e0 = P[W];
    for (i = 0; i < W; i++) { var v = e0 + (P[W + i] - P[i]) - 2 * xr[i]; d[i] = v > 0 ? v : 0; }
    return d;
  };

  YIN.prototype.detect = function (x) {
    var d = this.difference(x), cm = this.cmnd, tMax = this.tauMax, tMin = this.tauMin, res = this.result, t, sum = 0;
    res.freq = 0; res.conf = 0; res.tau = 0;
    cm[0] = 1;
    for (t = 1; t <= tMax + 1 && t < this.W; t++) { sum += d[t]; cm[t] = sum > 0 ? d[t] * t / sum : 1; }
    var tau = -1, thr = this.threshold;
    for (t = tMin; t < tMax; t++) {
      if (cm[t] < thr) { while (t + 1 < tMax && cm[t + 1] < cm[t]) t++; tau = t; break; }
    }
    if (tau < 0) {                                                  // no dip below the threshold: the deepest local minimum ...
      var best = Infinity;
      for (t = tMin; t < tMax; t++) if (cm[t] < best && cm[t] <= cm[t - 1] && cm[t] <= cm[t + 1]) { best = cm[t]; tau = t; }
      if (tau < 0) return res;
      var lim = best + this.relax;                                  // ... but prefer the FIRST local minimum within `relax` of it (fewer sub-octave errors in noise)
      for (t = tMin; t < tau; t++) if (cm[t] < lim && cm[t] <= cm[t - 1] && cm[t] <= cm[t + 1]) { tau = t; break; }
    }
    var tauF = tau, src = this.interp === 'cmnd' ? cm : d;
    if (tau > 1 && tau < tMax + 0) tauF = tau + parabola(src[tau - 1], src[tau], src[tau + 1]);
    var c = 1 - cm[tau];
    res.tau = tauF; res.freq = this.sampleRate / tauF; res.conf = c < 0 ? 0 : c > 1 ? 1 : c;
    return res;
  };

  // ------------------------------------------------------------------------------------------------ NSDF / McLeod
  function MPM(o) {
    o = o || {};
    this.sampleRate = o.sampleRate || 44100;
    this.fmin = o.fmin || 50;
    this.fmax = o.fmax || 4500;
    this.k = o.k === undefined ? 0.93 : o.k;
    var L = this.L = o.frameLength || frameLengthFor(this.sampleRate, this.fmin);
    this.fft = new FFT(2 * L);
    this.re = new Float64Array(2 * L); this.im = new Float64Array(2 * L);
    this.P = new Float64Array(L + 1);
    this.n = new Float64Array(L >> 1);
    this.tauMin = Math.max(2, Math.floor(this.sampleRate / this.fmax));
    this.tauMax = Math.min((L >> 1) - 2, Math.ceil(this.sampleRate / this.fmin) + 1);
    this.result = { freq: 0, conf: 0, tau: 0 };
  }

  MPM.prototype.nsdf = function (x) {
    var L = this.L, re = this.re, im = this.im, P = this.P, n = this.n, N = 2 * L, i, half = L >> 1;
    P[0] = 0;
    for (i = 0; i < L; i++) { re[i] = x[i]; P[i + 1] = P[i] + x[i] * x[i]; }
    for (i = L; i < N; i++) re[i] = 0;
    for (i = 0; i < N; i++) im[i] = 0;
    this.fft.forward(re, im);
    for (i = 0; i < N; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
    this.fft.inverse(re, im);
    for (i = 0; i < half; i++) {
      var m = P[L - i] + (P[L] - P[i]);                             // sum of x[j]^2 + x[j+tau]^2 over the overlap
      n[i] = m > 1e-30 ? 2 * re[i] / m : 0;
    }
    return n;
  };

  MPM.prototype.detect = function (x) {
    var n = this.nsdf(x), tMax = this.tauMax, tMin = this.tauMin, res = this.result, t = 1;
    res.freq = 0; res.conf = 0; res.tau = 0;
    while (t < tMax && n[t] > 0) t++;                               // leave the lobe around lag 0
    var peaks = this.peakPos || (this.peakPos = new Int32Array(64)), np = 0, maxVal = -Infinity;
    while (t < tMax && np < 64) {
      while (t < tMax && n[t] <= 0) t++;                            // negative region
      if (t >= tMax) break;
      var bi = t;
      while (t < tMax && n[t] > 0) { if (n[t] > n[bi]) bi = t; t++; }
      if (bi >= tMin && bi > 0 && bi < tMax - 1) { peaks[np++] = bi; if (n[bi] > maxVal) maxVal = n[bi]; } // (a lobe cut off by the lag limit is skipped)
    }
    if (!np) return res;
    var thr = this.k * maxVal, pick = peaks[0], j;
    for (j = 0; j < np; j++) if (n[peaks[j]] >= thr) { pick = peaks[j]; break; }
    var dlt = parabola(-n[pick - 1], -n[pick], -n[pick + 1]);       // maximum of n == minimum of -n
    var tauF = pick + dlt, clar = n[pick] - 0.25 * (n[pick - 1] - n[pick + 1]) * dlt;
    res.tau = tauF; res.freq = this.sampleRate / tauF; res.conf = clar < 0 ? 0 : clar > 1 ? 1 : clar;
    return res;
  };

  // ------------------------------------------------------------------------------------------------ smoothing
  /**
   * Median + hysteresis smoother working on log2(frequency). update() takes the fused estimate for one hop and returns the
   * smoothed frequency in Hz (0 = nothing to show). An estimate that jumps by an octave (or a twelfth) away from the
   * current pitch is held back until it persists for octaveConfirm hops: a real octave leap costs that delay, a one-off
   * detector octave error never reaches the display.
   */
  function Smoother(o) {
    o = o || {};
    this.medianLen = o.medianLen || 5;
    this.octaveConfirm = o.octaveConfirm || 10;
    this.holdFrames = o.holdFrames === undefined ? 12 : o.holdFrames;
    this.tolerance = o.octaveTolerance || 0.07;                     // in octaves (84 cents)
    this.hist = new Float64Array(this.medianLen); this.tmp = new Float64Array(this.medianLen);
    this.reset();
  }
  Smoother.prototype.reset = function () {
    this.count = 0; this.head = 0; this.cur = NaN; this.pend = NaN; this.pendN = 0; this.unv = 0; this.rejected = 0;
  };
  Smoother.prototype.update = function (f, voiced) {
    if (!voiced || !(f > 0)) {
      this.unv++;
      if (this.unv > this.holdFrames) { this.count = 0; this.head = 0; this.cur = NaN; this.pend = NaN; this.pendN = 0; return 0; }
      return this.cur === this.cur ? Math.pow(2, this.cur) : 0;
    }
    this.unv = 0;
    var x = log2(f), cur = this.cur;
    if (cur === cur) {
      var d = x - cur, ad = Math.abs(d), tol = this.tolerance, near = ad > 0.5 && (Math.abs(ad - Math.round(ad)) < tol || Math.abs(ad - 1.585) < tol);
      if (near) {
        if (this.pend === this.pend && Math.abs(x - this.pend) < 0.05) this.pendN++; else { this.pend = x; this.pendN = 1; }
        if (this.pendN < this.octaveConfirm) { x = cur; this.rejected++; }
        else { this.count = 0; this.head = 0; this.cur = NaN; cur = NaN; this.pend = NaN; this.pendN = 0; }
      } else { this.pend = NaN; this.pendN = 0; }
    }
    var len = this.medianLen, h = this.hist;
    h[this.head] = x; this.head = (this.head + 1) % len; if (this.count < len) this.count++;
    var n = this.count, t = this.tmp, i, j;
    for (i = 0; i < n; i++) t[i] = h[i];
    for (i = 1; i < n; i++) { var v = t[i]; j = i - 1; while (j >= 0 && t[j] > v) { t[j + 1] = t[j]; j--; } t[j + 1] = v; }
    var med = (n & 1) ? t[n >> 1] : 0.5 * (t[(n >> 1) - 1] + t[n >> 1]);
    if (this.cur !== this.cur) this.cur = med;
    else { var dm = Math.abs(med - this.cur); this.cur += (dm > 0.03 ? 0.9 : dm > 0.01 ? 0.7 : 0.5) * (med - this.cur); }
    return Math.pow(2, this.cur);
  };

  // ------------------------------------------------------------------------------------------------ Tracker
  /**
   * Streaming analysis. options: sampleRate (required), fmin (50), fmax (4500), hop (sampleRate/100), gateDb (-50),
   * yinThreshold (0.12), voicedConf (0.5). push(samples, n, cb) calls cb(result, hopBlock) once per hop; both arguments are
   * reused buffers. result fields (all numbers): t (seconds at the end of the hop), rms, level (hop rms), db (hop dBFS),
   * yinF, yinC, mpmF, mpmC, f, conf (fused), voiced (0/1), sf (smoothed Hz, 0 = none), agree (0/1).
   */
  function Tracker(o) {
    o = o || {};
    var sr = this.sampleRate = o.sampleRate;
    this.fmin = o.fmin || 50; this.fmax = o.fmax || 4500;
    this.hop = o.hop || Math.max(64, Math.round(sr / 100));
    this.setGateDb(o.gateDb === undefined ? -50 : o.gateDb);
    this.voicedConf = o.voicedConf === undefined ? 0.5 : o.voicedConf;
    this.minYin = 0.45; this.minMpm = 0.55;
    var L = this.L = frameLengthFor(sr, this.fmin);
    this.yin = new YIN({ sampleRate: sr, fmin: this.fmin, fmax: this.fmax, threshold: o.yinThreshold, frameLength: L });
    this.mpm = new MPM({ sampleRate: sr, fmin: this.fmin, fmax: this.fmax, frameLength: L });
    this.smoother = new Smoother(o.smoother);
    this.frame = new Float32Array(L);
    this.hopBuf = new Float32Array(this.hop);
    this.fill = 0; this.total = 0;
    this.prevLog = NaN; this.h1 = NaN; this.h2 = NaN;
    this.result = { t: 0, rms: 0, level: 0, db: -120, yinF: 0, yinC: 0, mpmF: 0, mpmC: 0, f: 0, conf: 0, voiced: 0, sf: 0, agree: 0, gated: 0 };
  }
  Tracker.prototype.setGateDb = function (db) { this.gateDb = db; this.gate = Math.pow(10, db / 20); };
  Tracker.prototype.reset = function () {
    this.frame.fill(0); this.fill = 0; this.total = 0; this.prevLog = NaN; this.h1 = NaN; this.h2 = NaN; this.smoother.reset();
  };

  Tracker.prototype.push = function (samples, n, cb) {
    var hop = this.hop, hb = this.hopBuf, i = 0;
    while (i < n) {
      var take = hop - this.fill; if (take > n - i) take = n - i;
      for (var j = 0; j < take; j++) hb[this.fill + j] = samples[i + j];
      this.fill += take; i += take;
      if (this.fill === hop) {
        this.fill = 0;
        var fr = this.frame; fr.copyWithin(0, hop); fr.set(hb, this.L - hop);
        this.total += hop;
        this.process();
        if (cb) cb(this.result, hb);
      }
    }
  };

  Tracker.prototype.process = function () {
    var r = this.result, fr = this.frame, L = this.L, hb = this.hopBuf, i, e = 0, eh = 0;
    for (i = 0; i < L; i++) e += fr[i] * fr[i];
    for (i = 0; i < hb.length; i++) eh += hb[i] * hb[i];
    r.t = this.total / this.sampleRate; r.rms = Math.sqrt(e / L); r.level = Math.sqrt(eh / hb.length);
    r.db = r.level > 1e-6 ? 20 * Math.log10(r.level) : -120;
    r.yinF = r.yinC = r.mpmF = r.mpmC = r.f = r.conf = r.agree = 0; r.voiced = 0;
    if (this.total >= L && r.rms >= this.gate) {
      var y = this.yin.detect(fr), m = this.mpm.detect(fr);
      r.yinF = y.freq; r.yinC = y.conf; r.mpmF = m.freq; r.mpmC = m.conf;
      this.fuse(r);
    }
    // consistency gate: a mid-confidence estimate must agree (within 180 cents) with the two hops before it, which removes the random
    // flicker that noise produces while costing two hops (20 ms) of latency at onsets
    var x = r.f > 0 ? log2(r.f) : NaN;
    if (r.voiced === 1 && r.conf < 0.85 && !(Math.abs(x - this.h1) < 0.15 && Math.abs(this.h1 - this.h2) < 0.15)) { r.voiced = 0; r.gated = 1; } else r.gated = 0;
    this.h2 = this.h1; this.h1 = x;
    r.sf = this.smoother.update(r.f, r.voiced === 1);
    if (r.voiced === 1) this.prevLog = x;
  };

  /** Combine the two estimates. Agreement within 40 cents -> confidence-weighted mean; disagreement -> the one nearer the previous pitch. */
  Tracker.prototype.fuse = function (r) {
    var yf = r.yinF, yc = r.yinC, mf = r.mpmF, mc = r.mpmC;
    var yOk = yf > 0 && yc >= this.minYin, mOk = mf > 0 && mc >= this.minMpm, f = 0, conf = 0;
    if (yOk && mOk) {
      var dc = Math.abs(log2(yf / mf)) * 1200;
      if (dc < 40) {
        var wy = yc, wm = mc; f = Math.pow(2, (log2(yf) * wy + log2(mf) * wm) / (wy + wm)); conf = 0.5 * (yc + mc); r.agree = 1;
      } else {
        var ly = log2(yf), lm = log2(mf), pick;
        if (this.prevLog === this.prevLog && Math.min(Math.abs(ly - this.prevLog), Math.abs(lm - this.prevLog)) < 0.25) pick = Math.abs(ly - this.prevLog) <= Math.abs(lm - this.prevLog) ? 0 : 1;
        else pick = yc >= mc ? 0 : 1;
        f = pick ? mf : yf; conf = (pick ? mc : yc) * 0.7;
      }
    } else if (yOk) { f = yf; conf = yc * 0.85; }
    else if (mOk) { f = mf; conf = mc * 0.85; }
    r.f = f; r.conf = conf > 1 ? 1 : conf;
    r.voiced = f > 0 && conf >= this.voicedConf ? 1 : 0;
  };

  // ------------------------------------------------------------------------------------------------ vibrato
  /**
   * Vibrato analysis of a pitch track. cents[0..n) is pitch in cents (NaN = no pitch), sampled at fs Hz.
   * Removes the slow trend with a moving average (about 0.33 s) and measures the oscillation left over.
   * Returns { present, rate (Hz), extent (cents, half peak-to-peak) }.
   */
  function vibrato(cents, n, fs, out) {
    out = out || {};
    out.present = false; out.rate = 0; out.extent = 0;
    var w = Math.max(3, Math.round(fs * 0.33)) | 1, half = w >> 1, i, j;
    if (n < w + 2 * Math.round(fs / 3.5)) return out;
    var res = new Float64Array(n), cnt = 0;
    for (i = half; i < n - half; i++) {
      var s = 0, ok = true;
      for (j = i - half; j <= i + half; j++) { var v = cents[j]; if (v !== v) { ok = false; break; } s += v; }
      if (!ok || cents[i] !== cents[i]) res[i] = NaN; else { res[i] = cents[i] - s / w; cnt++; }
    }
    if (cnt < fs) return out;
    var ups = [], hi = 0, lo = 0, peaksP = [], peaksN = [], state = 0, curMax = -Infinity, curMin = Infinity, thr = 2;
    for (i = half; i < n - half; i++) {
      var x = res[i];
      if (x !== x) { state = 0; curMax = -Infinity; curMin = Infinity; continue; }
      if (state <= 0 && x > thr) { if (state === -1 && curMin < Infinity) peaksN.push(curMin); state = 1; curMax = x; ups.push(i); }
      else if (state >= 0 && x < -thr) { if (state === 1 && curMax > -Infinity) peaksP.push(curMax); state = -1; curMin = x; }
      else if (state === 1 && x > curMax) curMax = x;
      else if (state === -1 && x < curMin) curMin = x;
    }
    if (ups.length < 3 || !peaksP.length || !peaksN.length) return out;
    var periods = [];
    for (i = 1; i < ups.length; i++) { var p = (ups[i] - ups[i - 1]) / fs; if (p < 0.5) periods.push(p); }
    if (periods.length < 2) return out;
    periods.sort(function (a, b) { return a - b; });
    var med = periods[periods.length >> 1], mp = 0, mn = 0;
    for (i = 0; i < peaksP.length; i++) mp += peaksP[i]; for (i = 0; i < peaksN.length; i++) mn += peaksN[i];
    out.rate = 1 / med; out.extent = 0.5 * (mp / peaksP.length - mn / peaksN.length);
    out.present = out.rate >= 3.5 && out.rate <= 9 && out.extent >= 8;
    return out;
  }

  return { YIN: YIN, MPM: MPM, Smoother: Smoother, Tracker: Tracker, vibrato: vibrato, frameLengthFor: frameLengthFor, parabola: parabola };
});
