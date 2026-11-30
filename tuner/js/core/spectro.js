/**
 * spectro.js - spectrogram analysis (no canvas here, so node can test it). UMD (window.TunerSpectro / require).
 *
 *   Spectrogram   push(block, n, onColumn): keeps a ring of recent samples and, every 1/colsPerSec seconds of audio, applies a Hann
 *                 window, runs the FFT and produces (a) binsDb: the full spectrum in dBFS (a full-scale sine reads 0 dB) and
 *                 (b) rowsDb: that spectrum resampled onto a LOG-frequency axis of `rows` rows (row 0 = fmax, last row = fmin;
 *                 rows covering several bins take the maximum so narrow peaks never vanish). No allocation per column.
 *   LUTs          makeLut(name) -> Uint32Array(256) of packed 0xAABBGGRR colours for ImageData's Uint32 view.
 *   luminance     relative luminance helper used by the tests to prove the maps are perceptually ordered.
 */
(function (root, make) {
  var dep = (typeof module === 'object' && module.exports) ? require('./fft.js') : root.TunerFFT;
  var api = make(dep);
  if (typeof module === 'object' && module.exports) module.exports = api; else root.TunerSpectro = api;
})(typeof self !== 'undefined' ? self : this, function make(F) {
  'use strict';
  var STOPS = {
    inferno: ['#000004', '#160b39', '#420a68', '#6a176e', '#932667', '#bc3754', '#dd513a', '#f37819', '#fca50a', '#f6d746', '#fcffa4'],
    viridis: ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725']
  };
  function hex(c) { return [parseInt(c.substr(1, 2), 16), parseInt(c.substr(3, 2), 16), parseInt(c.substr(5, 2), 16)]; }
  function makeLut(name) {
    var st = (STOPS[name] || STOPS.inferno).map(hex), lut = new Uint32Array(256), i;
    for (i = 0; i < 256; i++) {
      var p = i / 255 * (st.length - 1), k = Math.min(st.length - 2, Math.floor(p)), f = p - k, a = st[k], b = st[k + 1];
      var r = Math.round(a[0] + (b[0] - a[0]) * f), g = Math.round(a[1] + (b[1] - a[1]) * f), bl = Math.round(a[2] + (b[2] - a[2]) * f);
      lut[i] = (255 << 24 | bl << 16 | g << 8 | r) >>> 0;
    }
    return lut;
  }
  function lutRgb(lut, i) { var v = lut[i]; return [v & 255, (v >>> 8) & 255, (v >>> 16) & 255]; }
  function luminance(rgb) {
    var c = rgb.map(function (v) { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }

  function Spectrogram(o) {
    o = o || {};
    var sr = this.sampleRate = o.sampleRate || 44100;
    var N = this.fftSize = o.fftSize || F.nextPow2(Math.round(sr * 0.085));
    this.rows = o.rows || 360;
    this.colsPerSec = o.colsPerSec || 60;
    this.colHop = sr / this.colsPerSec;
    this.fft = new F.FFT(N);
    this.win = F.makeWindow('hann', N);
    this.gainNorm = 2 / F.windowSum(this.win);                      // full-scale sine -> magnitude 1
    this.re = new Float64Array(N); this.im = new Float64Array(N);
    this.ring = new Float32Array(N); this.wp = 0; this.acc = 0; this.filled = 0;
    this.bins = N >> 1;
    this.binsDb = new Float32Array(this.bins);
    this.rowsDb = new Float32Array(this.rows);
    this.binHz = sr / N;
    this.floorDb = o.floorDb === undefined ? -120 : o.floorDb;
    this.setRange(o.fmin || 60, o.fmax || 4000);
  }

  /** Rebuild the row -> bin mapping for a new display range. */
  Spectrogram.prototype.setRange = function (fmin, fmax) {
    var rows = this.rows, bh = this.binHz, i;
    fmax = Math.min(fmax, this.sampleRate / 2 * 0.98);
    this.fmin = fmin; this.fmax = fmax;
    this.lo = new Float32Array(rows); this.hi = new Float32Array(rows);
    var span = Math.log(fmax / fmin), step = span / (rows - 1);
    for (i = 0; i < rows; i++) {
      var fc = fmax * Math.exp(-i * step);                          // row 0 at the top = fmax
      this.lo[i] = fc * Math.exp(-step / 2) / bh; this.hi[i] = fc * Math.exp(step / 2) / bh;
    }
  };
  /** Row (0..rows-1, fractional) of a frequency on the current axis; negative / > rows-1 when outside the range. */
  Spectrogram.prototype.rowOf = function (f) { return (Math.log(this.fmax / f) / Math.log(this.fmax / this.fmin)) * (this.rows - 1); };
  Spectrogram.prototype.freqOfRow = function (r) { return this.fmax * Math.exp(-r / (this.rows - 1) * Math.log(this.fmax / this.fmin)); };

  Spectrogram.prototype.compute = function () {
    var N = this.fftSize, re = this.re, im = this.im, ring = this.ring, w = this.win, i, p = this.wp, bins = this.bins, k = 10 / Math.LN10, fl = this.floorDb;
    for (i = 0; i < N; i++) { re[i] = ring[p] * w[i]; im[i] = 0; p = (p + 1) & (N - 1); }
    this.fft.forward(re, im);
    var g2 = this.gainNorm * this.gainNorm, db = this.binsDb;
    for (i = 0; i < bins; i++) {
      var pw = (re[i] * re[i] + im[i] * im[i]) * g2, d = pw > 1e-24 ? k * Math.log(pw) : -240;
      db[i] = d < fl ? fl : d;
    }
    var rows = this.rows, out = this.rowsDb, lo = this.lo, hi = this.hi;
    for (i = 0; i < rows; i++) {
      var a = lo[i], b = hi[i], v;
      if (b - a <= 1.0) {                                           // sub-bin resolution: interpolate between the neighbouring bins
        var c = 0.5 * (a + b), ci = Math.floor(c), fr = c - ci;
        if (ci < 0) v = fl; else if (ci >= bins - 1) v = db[bins - 1]; else v = db[ci] * (1 - fr) + db[ci + 1] * fr;
      } else {                                                      // many bins per row: keep the strongest
        var ia = Math.max(0, Math.ceil(a)), ib = Math.min(bins - 1, Math.floor(b)); v = fl;
        for (var j = ia; j <= ib; j++) if (db[j] > v) v = db[j];
      }
      out[i] = v;
    }
  };

  Spectrogram.prototype.push = function (block, n, onColumn) {
    var ring = this.ring, mask = this.fftSize - 1, hop = this.colHop;
    for (var i = 0; i < n; i++) {
      ring[this.wp] = block[i]; this.wp = (this.wp + 1) & mask;
      if (this.filled < this.fftSize) this.filled++;
      this.acc += 1;
      if (this.acc >= hop) {
        this.acc -= hop;
        if (this.filled >= this.fftSize) { this.compute(); if (onColumn) onColumn(this.rowsDb, this.binsDb); }
      }
    }
  };

  /** Copy the most recent n samples (oldest first) into out. */
  Spectrogram.prototype.getRecent = function (out, n) {
    var N = this.fftSize, mask = N - 1, p = (this.wp - n + N * 2) & mask;
    for (var i = 0; i < n; i++) { out[i] = this.ring[p]; p = (p + 1) & mask; }
  };

  /** Strongest level (dB) within +/- cents of frequency f in the last spectrum; also returns it via .peakFreq. */
  Spectrogram.prototype.peakNear = function (f, cents) {
    var r = Math.pow(2, (cents || 40) / 1200), a = Math.max(1, Math.floor(f / r / this.binHz)), b = Math.min(this.bins - 2, Math.ceil(f * r / this.binHz)), best = this.floorDb, bi = a;
    for (var i = a; i <= b; i++) if (this.binsDb[i] > best) { best = this.binsDb[i]; bi = i; }
    if (bi > 0 && bi < this.bins - 1) {                             // parabolic refinement of the peak frequency
      var A = this.binsDb[bi - 1], B = this.binsDb[bi], C = this.binsDb[bi + 1], den = A - 2 * B + C;
      this.peakFreq = (bi + (den < 0 ? 0.5 * (A - C) / den : 0)) * this.binHz;
    } else this.peakFreq = bi * this.binHz;
    return best;
  };

  return { Spectrogram: Spectrogram, makeLut: makeLut, lutRgb: lutRgb, luminance: luminance, STOPS: STOPS };
});
