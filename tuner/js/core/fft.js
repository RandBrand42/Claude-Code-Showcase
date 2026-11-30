/**
 * fft.js - radix-2 FFT and window functions. UMD: works as a classic <script> (window.TunerFFT), in node (require) and,
 * through `TunerFFT.__make.toString()`, inside the inline AudioWorklet module (no imports there).
 *
 * FFT(n)             in-place iterative decimation-in-time transform on separate Float64/Float32 re/im arrays.
 *   .forward(re, im)   X[k] = sum x[j] exp(-2 pi i j k / n)
 *   .inverse(re, im)   x[j] = (1/n) sum X[k] exp(+2 pi i j k / n)
 * makeWindow(type, n, symmetric)   'hann' | 'hamming' | 'blackman' | 'blackmanharris' | 'flattop' | 'rect'
 *                                   (periodic by default, which is the right form for spectral analysis)
 * windowSum(w)       coherent gain: a full-scale sine of amplitude A gives |X[k]| = A * windowSum / 2 at its bin
 */
(function (root, make) {
  var api = make();
  api.__make = make;
  if (typeof module === 'object' && module.exports) module.exports = api; else root.TunerFFT = api;
})(typeof self !== 'undefined' ? self : this, function make() {
  'use strict';

  function isPow2(n) { return n >= 2 && (n & (n - 1)) === 0; }
  function nextPow2(x) { var p = 1; while (p < x) p <<= 1; return p; }

  function FFT(n) {
    if (!isPow2(n)) throw new Error('FFT size must be a power of two >= 2, got ' + n);
    this.n = n;
    var half = n >> 1, levels = 0, i, j;
    while ((1 << levels) < n) levels++;
    this.cos = new Float64Array(half);
    this.sin = new Float64Array(half);
    for (i = 0; i < half; i++) { this.cos[i] = Math.cos(2 * Math.PI * i / n); this.sin[i] = Math.sin(2 * Math.PI * i / n); }
    this.rev = new Uint32Array(n);
    for (i = 0; i < n; i++) {
      var r = 0, x = i;
      for (j = 0; j < levels; j++) { r = (r << 1) | (x & 1); x >>= 1; }
      this.rev[i] = r;
    }
  }

  FFT.prototype.forward = function (re, im) {
    var n = this.n, rev = this.rev, cos = this.cos, sin = this.sin, i, j, k, l, t, size, half, step, tre, tim;
    for (i = 0; i < n; i++) {
      j = rev[i];
      if (j > i) { t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (size = 2; size <= n; size <<= 1) {
      half = size >> 1; step = n / size;
      for (i = 0; i < n; i += size) {
        for (j = i, k = 0; j < i + half; j++, k += step) {
          l = j + half;
          tre = re[l] * cos[k] + im[l] * sin[k];
          tim = im[l] * cos[k] - re[l] * sin[k];
          re[l] = re[j] - tre; im[l] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
  };

  /** Inverse via the swap trick: IFFT(x) = swap(FFT(swap(x))) / n. */
  FFT.prototype.inverse = function (re, im) {
    this.forward(im, re);
    var n = this.n, s = 1 / n;
    for (var i = 0; i < n; i++) { re[i] *= s; im[i] *= s; }
  };

  function makeWindow(type, n, symmetric) {
    var w = new Float64Array(n), d = symmetric ? n - 1 : n, i, x;
    if (d < 1) d = 1;
    for (i = 0; i < n; i++) {
      x = 2 * Math.PI * i / d;
      switch (type) {
        case 'hann': w[i] = 0.5 - 0.5 * Math.cos(x); break;
        case 'hamming': w[i] = 0.54 - 0.46 * Math.cos(x); break;
        case 'blackman': w[i] = 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x); break;
        case 'blackmanharris': w[i] = 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x); break;
        case 'flattop': w[i] = 0.21557895 - 0.41663158 * Math.cos(x) + 0.277263158 * Math.cos(2 * x) - 0.083578947 * Math.cos(3 * x) + 0.006947368 * Math.cos(4 * x); break;
        case 'rect': w[i] = 1; break;
        default: throw new Error('unknown window ' + type);
      }
    }
    return w;
  }

  function windowSum(w) { var s = 0; for (var i = 0; i < w.length; i++) s += w[i]; return s; }

  /** 20*log10 with a floor so silence does not produce -Infinity. */
  function dbFromMag(m, floorDb) { var d = m > 1e-12 ? 20 * Math.log10(m) : -240; return d < floorDb ? floorDb : d; }

  return { FFT: FFT, makeWindow: makeWindow, windowSum: windowSum, dbFromMag: dbFromMag, isPow2: isPow2, nextPow2: nextPow2 };
});
