/**
 * synth.js - the built-in demo instruments (so the tuner works with no microphone) plus small signal helpers. UMD.
 *
 *   Note(kind, o)     one note, rendered on demand: render(out, outOffset, startSample, n). Stateless per sample index, so any
 *                     block can be rendered in any order. kinds:
 *                       guitar  plucked string: additive partials with inharmonicity f_k = k f0 sqrt(1 + B k^2), pluck-position comb,
 *                               frequency-dependent decay, a short pick-noise burst
 *                       voice   sung vowel: glottal-like 1/k harmonic series shaped by three formants, vibrato (rate/extent), drift, breath
 *                       flute   strong fundamental with weak harmonics, breath noise, tremolo, tiny pitch wobble
 *                       noisy   the guitar with broadband hiss and mains hum added
 *   DemoSource(o)     endless stream of notes with gaps. read(out, n) fills the next n samples; .current says which note is playing.
 *   defaultPlan(...)  deterministic note sequences for each kind.
 *   encodeWav(...)    16-bit PCM mono WAV bytes (used to test the file-upload path).
 *   rng / gauss       seeded generators for tests.
 *
 * Claimed pitch: Note.freq is the nominal fundamental in Hz. For the guitar the measurable fundamental is f0 * sqrt(1 + B), up
 * to +0.35 cent above the claim at the default inharmonicity; for the voice it is the vibrato centre.
 */
(function (root, make) {
  var api = make();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.TunerSynth = api;
})(typeof self !== 'undefined' ? self : this, function make() {
  'use strict';
  var TAU = Math.PI * 2;
  var KINDS = ['guitar', 'voice', 'flute', 'noisy'];
  var KIND_LABEL = { guitar: 'Plucked guitar string', voice: 'Sung voice (vibrato)', flute: 'Flute', noisy: 'Noisy guitar (hiss + hum)' };

  function hash32(x) { x = x | 0; x = Math.imul(x ^ (x >>> 16), 0x7feb352d); x = Math.imul(x ^ (x >>> 15), 0x846ca68b); return (x ^ (x >>> 16)) >>> 0; }
  /** Stateless uniform noise in [-1, 1) for sample index i. */
  function noiseAt(i, seed) { return hash32((Math.imul(i | 0, 0x9e3779b1) ^ seed) | 0) / 2147483648 - 1; }
  function rng(seed) { var a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function gauss(r) { var u = 1 - r(), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v); }
  function midiToFreq(m, a4) { return (a4 || 440) * Math.pow(2, (m - 69) / 12); }

  function Note(kind, o) {
    o = o || {};
    if (KINDS.indexOf(kind) < 0) throw new Error('unknown demo kind ' + kind);
    this.kind = kind;
    this.sr = o.sampleRate || 44100;
    this.freq = o.freq || 220;
    this.dur = o.dur || (kind === 'guitar' || kind === 'noisy' ? 3.6 : 2.2);
    this.N = Math.round(this.dur * this.sr);
    this.seed = (o.seed || 1) | 0;
    this.amp = o.amp || 0.5;
    var r = rng(this.seed ^ 0x51ed270b), f0 = this.freq, sr = this.sr, k;
    var K, B = 0;
    this.render = renderers[kind === 'noisy' ? 'guitar' : kind];
    this.noiseSigma = 0; this.hum = 0;
    if (kind === 'guitar' || kind === 'noisy') {
      B = o.B !== undefined ? o.B : (f0 < 110 ? 0.00012 : f0 < 330 ? 0.00008 : 0.00004);
      K = Math.max(1, Math.min(18, Math.floor(0.45 * sr / f0)));
      this.tau1 = o.tau || (f0 < 120 ? 3.2 : 2.6);
      var pluck = o.pluckPos || 0.17;
      if (kind === 'noisy') { this.noiseSigma = o.noise !== undefined ? o.noise : 0.022; this.hum = o.hum !== undefined ? o.hum : 0.012; }
    } else if (kind === 'voice') {
      K = Math.max(1, Math.min(26, Math.floor(0.45 * sr / f0)));
      this.vibRate = o.vibRate !== undefined ? o.vibRate : 5.6;
      this.vibCents = o.vibCents !== undefined ? o.vibCents : 35;
      this.vibDelay = o.vibDelay !== undefined ? o.vibDelay : 0.25;
    } else {
      K = Math.max(1, Math.min(8, Math.floor(0.45 * sr / f0)));
      this.vibRate = o.vibRate !== undefined ? o.vibRate : 4.8;
      this.vibCents = o.vibCents !== undefined ? o.vibCents : 2.5;
    }
    this.K = K; this.B = B;
    this.w = new Float64Array(K); this.a = new Float64Array(K); this.invTau = new Float64Array(K); this.ph = new Float64Array(K);
    var sum = 0, FL = [700, 1220, 2600], FG = [1, 0.6, 0.3], FB = [130, 80, 170], FLUTE = [1, 0.3, 0.1, 0.05, 0.03, 0.02, 0.012, 0.008];
    for (k = 1; k <= K; k++) {
      var i = k - 1, amp;
      this.ph[i] = r() * TAU;
      if (kind === 'guitar' || kind === 'noisy') {
        this.w[i] = TAU * k * f0 * Math.sqrt(1 + B * k * k);
        amp = Math.abs(Math.sin(Math.PI * k * pluck)) / k;
        this.invTau[i] = (1 + 0.5 * (k - 1)) / this.tau1;
      } else if (kind === 'voice') {
        this.w[i] = TAU * k * f0;
        var fk = k * f0, g = 0.04, j;
        for (j = 0; j < 3; j++) { var q = (fk - FL[j]) / FB[j]; g += FG[j] / (1 + q * q); }
        amp = g / Math.pow(k, 0.9);
      } else { this.w[i] = TAU * k * f0; amp = FLUTE[i]; }
      this.a[i] = amp; sum += amp;
    }
    this.gain = this.amp / sum;
    this.nz = (this.seed * 7919) | 0;
  }

  function smoothstep(x) { return x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x); }

  var renderers = {
    guitar: function (out, off, i0, n) {
      var sr = this.sr, K = this.K, w = this.w, a = this.a, iT = this.invTau, ph = this.ph, N = this.N, g = this.gain, ns = this.noiseSigma * 1.7320508, hum = this.hum, seed = this.nz;
      for (var i = 0; i < n; i++) {
        var gi = i0 + i;
        if (gi >= N || gi < 0) { out[off + i] = 0; continue; }
        var t = gi / sr, s = 0, k;
        for (k = 0; k < K; k++) s += a[k] * Math.exp(-t * iT[k]) * Math.sin(w[k] * t + ph[k]);
        s *= g * (1 - Math.exp(-t / 0.0025));
        s += 0.18 * this.amp * noiseAt(gi, seed) * Math.exp(-t / 0.004);   // pick noise
        if (ns) s += ns * noiseAt(gi, seed ^ 0x1234567) + hum * Math.sin(TAU * 50 * t) + 0.6 * hum * Math.sin(TAU * 150 * t + 1);
        var rel = (N - gi) / (0.03 * sr); out[off + i] = rel < 1 ? s * rel : s;   // 30 ms release so the stream has no click
      }
    },
    voice: function (out, off, i0, n) {
      var sr = this.sr, K = this.K, w = this.w, a = this.a, ph = this.ph, N = this.N, g = this.gain * 1.2, f0 = this.freq, seed = this.nz;
      var vr = TAU * this.vibRate, c = this.vibCents * Math.LN2 / 1200, i;
      for (i = 0; i < n; i++) {
        var gi = i0 + i;
        if (gi >= N || gi < 0) { out[off + i] = 0; continue; }
        var t = gi / sr, ramp = smoothstep((t - this.vibDelay) / 0.5);
        // phase deviation of a sinusoidal frequency modulation (+/- c f0, ramped in) plus a slow +/-2 cent drift
        var dev = -(f0 * c * ramp / vr) * Math.cos(vr * t) * TAU;
        dev += -(f0 * 0.0012 / 0.8) * Math.cos(0.8 * TAU * t + 1) - (f0 * 0.0008 / 1.9) * Math.cos(1.9 * TAU * t + 2);
        var s = 0, k, p0 = dev;
        for (k = 0; k < K; k++) s += a[k] * Math.sin(w[k] * t + (k + 1) * p0 + ph[k]);
        s *= g * (1 + 0.04 * Math.sin(TAU * 3.1 * t));
        s += 0.02 * noiseAt(gi, seed);
        var env = Math.min(1, t / 0.05), rel = (N - gi) / (0.1 * sr); if (rel < 1) env *= rel;
        out[off + i] = s * env;
      }
    },
    flute: function (out, off, i0, n) {
      var sr = this.sr, K = this.K, w = this.w, a = this.a, ph = this.ph, N = this.N, g = this.gain, f0 = this.freq, seed = this.nz;
      var vr = TAU * this.vibRate, c = this.vibCents * Math.LN2 / 1200, i;
      for (i = 0; i < n; i++) {
        var gi = i0 + i;
        if (gi >= N || gi < 0) { out[off + i] = 0; continue; }
        var t = gi / sr, dev = -(f0 * c / vr) * Math.cos(vr * t) * TAU, s = 0, k;
        for (k = 0; k < K; k++) s += a[k] * Math.sin(w[k] * t + (k + 1) * dev + ph[k]);
        s *= g * (1 + 0.03 * Math.sin(TAU * 5.2 * t));
        var br = (noiseAt(gi, seed) + noiseAt(gi - 1, seed) + noiseAt(gi - 2, seed) + noiseAt(gi - 3, seed)) * 0.25;
        s += 0.035 * br * (1 + 2.5 * Math.exp(-t / 0.05));
        var env = Math.min(1, t / 0.07), rel = (N - gi) / (0.08 * sr); if (rel < 1) env *= rel;
        out[off + i] = s * env;
      }
    }
  };
  Note.prototype.renderAll = function () { var o = new Float32Array(this.N); this.render(o, 0, 0, this.N); return o; };

  // ------------------------------------------------------------------------------------------------ the stream
  /**
   * DemoSource({ sampleRate, kind, seed, next, gap, a4 }). next() -> { midi, detune (cents), dur? }  (or { freq }).
   * onNote(info) is called when a new note starts. current = { kind, midi, detune, freq, dur, startSample, name? } (the claim).
   */
  function DemoSource(o) {
    o = o || {};
    this.sampleRate = o.sampleRate || 44100;
    this.kind = o.kind || 'guitar';
    this.seed = o.seed || 1;
    this.a4 = o.a4 || 440;
    this.gap = o.gap === undefined ? 0.35 : o.gap;
    this.next = o.next || defaultPlan(this.kind, { a4: this.a4 });
    this.onNote = o.onNote || null;
    this.options = o.options || {};
    this.note = null; this.pos = 0; this.total = 0; this.counter = 0; this.current = null; this.sounding = false; this.forced = null; this.segLen = 0;
  }
  DemoSource.prototype.setKind = function (kind, next) { this.kind = kind; if (next) this.next = next; this.note = null; };
  DemoSource.prototype.playNow = function (spec) { this.forced = spec; this.note = null; };
  DemoSource.prototype._start = function () {
    var spec = this.forced || this.next();
    this.forced = null;
    var freq = spec.freq || midiToFreq(spec.midi, this.a4) * Math.pow(2, (spec.detune || 0) / 1200);
    var opts = { sampleRate: this.sampleRate, freq: freq, seed: this.seed * 1000 + (++this.counter), dur: spec.dur };
    for (var k in this.options) opts[k] = this.options[k];
    if (spec.options) for (k in spec.options) opts[k] = spec.options[k];
    this.note = new Note(this.kind, opts);
    this.pos = 0; this.segLen = this.note.N + Math.round(this.gap * this.sampleRate);
    this.current = { kind: this.kind, midi: spec.midi, detune: spec.detune || 0, freq: freq, dur: this.note.dur, startSample: this.total, index: this.counter };
    if (this.onNote) this.onNote(this.current, this.note);
  };
  DemoSource.prototype.read = function (out, n) {
    var i = 0;
    while (i < n) {
      if (!this.note) this._start();
      var left = this.segLen - this.pos, take = left < n - i ? left : n - i, nl = this.note.N - this.pos;
      if (nl > 0) { var m = nl < take ? nl : take; this.note.render(out, i, this.pos, m); for (var j = m; j < take; j++) out[i + j] = 0; this.sounding = true; }
      else { for (var q = 0; q < take; q++) out[i + q] = 0; this.sounding = false; }
      this.pos += take; i += take; this.total += take;
      if (this.pos >= this.segLen) this.note = null;
    }
  };

  /** Deterministic plans. opt: notes (MIDI list), detunes (cents list), dur, a4. */
  function defaultPlan(kind, opt) {
    opt = opt || {};
    var notes = opt.notes, detunes = opt.detunes, i = 0;
    if (!notes) {
      if (kind === 'voice') notes = [60, 64, 67, 64, 62, 65, 69, 65, 60, 67, 72, 67];                      // C4 E4 G4 ... a singable arc
      else if (kind === 'flute') notes = [74, 78, 81, 78, 76, 79, 83, 79];                                  // D5 F#5 A5 ...
      else notes = [40, 45, 50, 55, 59, 64];                                                                // standard guitar
    }
    if (!detunes) detunes = kind === 'voice' ? [0, 12, -9, 6, -14, 0, 8, -5] : kind === 'flute' ? [0, 6, -7, 11, -4, 0] : [-22, 14, -6, 31, -11, 4];
    return function next() { var s = { midi: notes[i % notes.length], detune: detunes[i % detunes.length] }; if (opt.dur) s.dur = opt.dur; i++; return s; };
  }

  function encodeWav(samples, sampleRate) {
    var n = samples.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf), i;
    function str(o, s) { for (var j = 0; j < s.length; j++) v.setUint8(o + j, s.charCodeAt(j)); }
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
    for (i = 0; i < n; i++) { var s = samples[i]; s = s < -1 ? -1 : s > 1 ? 1 : s; v.setInt16(44 + i * 2, Math.round(s * 32767), true); }
    return new Uint8Array(buf);
  }

  return { KINDS: KINDS, KIND_LABEL: KIND_LABEL, Note: Note, DemoSource: DemoSource, defaultPlan: defaultPlan, encodeWav: encodeWav, rng: rng, gauss: gauss, noiseAt: noiseAt, midiToFreq: midiToFreq };
});
