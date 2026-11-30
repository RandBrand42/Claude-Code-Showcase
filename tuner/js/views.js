/**
 * views.js - canvas renderers: needle gauge, strobe, scrolling spectrogram (ImageData ring buffer), spectrum, waveform,
 * pitch-over-time trace and the session history chart. Nothing here allocates per frame: typed arrays are created once
 * (or when a canvas is resized) and reused; the draw calls only use numbers.
 */
(function () {
  'use strict';
  var N = window.TunerNotes, SP = window.TunerSpectro;
  var Pal = {};
  var KEYS = ['panel', 'line', 'text', 'dim', 'accent', 'ok', 'warn', 'bad', 'vizbg', 'vizgrid', 'viztext', 'vizline'];
  function readPalette() { var cs = getComputedStyle(document.documentElement); KEYS.forEach(function (k) { Pal[k] = cs.getPropertyValue('--' + k).trim() || '#888'; }); return Pal; }
  var FONT = '"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,sans-serif', MONO = '"Cascadia Mono","Cascadia Code",Consolas,"SF Mono",monospace';

  /** Size a canvas to its CSS box times devicePixelRatio (only when it changed) and return a 2D context in CSS pixels. */
  function fit(cv) {
    var r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1), w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.__dirty = true; }
    var g = cv.__g || (cv.__g = cv.getContext('2d'));
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g: g, w: w, h: h, resized: !!cv.__dirty, clear: function () { cv.__dirty = false; } };
  }
  function alpha(hex, a) { // '#rrggbb' or 'rgb(...)' -> rgba with alpha
    if (hex[0] === '#') { var v = hex.length === 4 ? hex.replace(/#(.)(.)(.)/, '#$1$1$2$2$3$3') : hex; return 'rgba(' + parseInt(v.substr(1, 2), 16) + ',' + parseInt(v.substr(3, 2), 16) + ',' + parseInt(v.substr(5, 2), 16) + ',' + a + ')'; }
    return hex.replace(/rgb\((.*)\)/, 'rgba($1,' + a + ')');
  }

  // -------------------------------------------------------------------------------------------------- needle + strobe
  function Gauge() { this.c = 0; this.vis = 0; this.off = [0, 0, 0]; }
  Gauge.prototype.draw = function (cv, st) {
    var f = fit(cv), g = f.g, w = f.w, h = f.h, i;
    g.clearRect(0, 0, w, h);
    var target = st.active ? Math.max(-60, Math.min(60, st.cents)) : 0;
    if (st.reduced) { this.c = target; this.vis = st.active ? 1 : 0; }
    else { this.c += (target - this.c) * (1 - Math.exp(-st.dt * 14)); this.vis += ((st.active ? 1 : 0) - this.vis) * (1 - Math.exp(-st.dt * 8)); }
    var inTune = st.active && Math.abs(st.cents) <= 5, col = inTune ? Pal.ok : Math.abs(st.cents) < 15 ? Pal.warn : Pal.accent;
    if (st.style === 'strobe' && !st.reduced) return this.strobe(g, w, h, st, inTune, col);
    var cx = w / 2, cy = h - 12, R = Math.min(w * 0.47, h - 34), span = Math.PI * 0.7, a0 = -Math.PI / 2 - span / 2;
    var ang = function (c) { return -Math.PI / 2 + (c / 50) * (span / 2); };
    g.lineCap = 'round';
    g.lineWidth = 8; g.strokeStyle = Pal.line; g.beginPath(); g.arc(cx, cy, R, a0, a0 + span); g.stroke();
    g.strokeStyle = alpha(Pal.ok, 0.85); g.beginPath(); g.arc(cx, cy, R, ang(-5), ang(5)); g.stroke();
    g.lineWidth = 2;
    for (i = -50; i <= 50; i += 5) {
      var major = i % 25 === 0, mid = i % 10 === 0, a = ang(i), r1 = R - 12, r2 = R - (major ? 28 : mid ? 21 : 16);
      g.strokeStyle = major ? Pal.text : Pal.dim; g.globalAlpha = major ? 0.9 : 0.55; g.lineWidth = major ? 2.2 : 1.4;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2); g.stroke();
    }
    g.globalAlpha = 1; g.fillStyle = Pal.dim; g.font = '600 11px ' + MONO; g.textAlign = 'center'; g.textBaseline = 'middle';
    [-50, -25, 0, 25, 50].forEach(function (c) { var a = ang(c), r = R - 44; g.fillText(c === 0 ? '0' : (c > 0 ? '+' : '−') + Math.abs(c), cx + Math.cos(a) * r, cy + Math.sin(a) * r); });
    g.font = '700 17px ' + FONT; g.fillStyle = Pal.dim; g.fillText('♭', cx + Math.cos(ang(-58)) * (R + 2) , cy + Math.sin(ang(-58)) * (R + 2) + 2); g.fillText('♯', cx + Math.cos(ang(58)) * (R + 2), cy + Math.sin(ang(58)) * (R + 2) + 2);
    // needle
    var na = ang(this.c), L = R - 6; g.globalAlpha = 0.25 + 0.75 * this.vis;
    g.strokeStyle = col; g.lineWidth = 3.2; g.shadowColor = col; g.shadowBlur = inTune ? 14 : 0;
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(na) * L, cy + Math.sin(na) * L); g.stroke(); g.shadowBlur = 0;
    g.fillStyle = col; g.beginPath(); g.arc(cx, cy, 8, 0, 7); g.fill(); g.fillStyle = Pal.panel; g.beginPath(); g.arc(cx, cy, 3.2, 0, 7); g.fill(); g.globalAlpha = 1;
  };
  Gauge.prototype.strobe = function (g, w, h, st, inTune, col) {
    var rows = 3, rh = (h - 16) / rows, period = 44, mult = [1, 2, 4], i, x;
    g.fillStyle = Pal.vizbg; g.beginPath(); g.roundRect ? g.roundRect(0, 4, w, h - 8, 10) : g.rect(0, 4, w, h - 8); g.fill();
    g.save(); g.beginPath(); g.rect(0, 8, w, h - 16); g.clip();
    for (i = 0; i < rows; i++) {
      this.off[i] = (this.off[i] + this.c * 5.2 * mult[i] * st.dt) % period;
      g.fillStyle = col; g.globalAlpha = (0.25 + 0.65 * this.vis) * (1 - i * 0.12);
      for (x = -period + this.off[i]; x < w; x += period) g.fillRect(x, 8 + i * rh + 2, period / 2, rh - 4);
    }
    g.restore(); g.globalAlpha = 1;
    var gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, Pal.vizbg); gr.addColorStop(0.18, 'rgba(0,0,0,0)'); gr.addColorStop(0.82, 'rgba(0,0,0,0)'); gr.addColorStop(1, Pal.vizbg);
    g.fillStyle = gr; g.fillRect(0, 4, w, h - 8);
    g.strokeStyle = Pal.text; g.globalAlpha = 0.6; g.lineWidth = 1.5; g.beginPath(); g.moveTo(w / 2, 2); g.lineTo(w / 2, h - 2); g.stroke(); g.globalAlpha = 1;
    g.fillStyle = Pal.viztext; g.font = '600 11px ' + MONO; g.textAlign = 'left'; g.textBaseline = 'top'; g.fillText('♭ flat', 12, 12); g.textAlign = 'right'; g.fillText('sharp ♯', w - 12, 12);
  };

  // -------------------------------------------------------------------------------------------------- spectrogram
  function SpectrogramView(cols, rows) {
    this.W = cols; this.H = rows; this.off = document.createElement('canvas'); this.off.width = cols; this.off.height = rows;
    this.og = this.off.getContext('2d'); this.img = this.og.createImageData(cols, rows); this.u32 = new Uint32Array(this.img.data.buffer);
    this.head = 0; this.traceF = new Float32Array(cols); this.lut = SP.makeLut('inferno'); this.floor = -90; this.ceil = -10; this.dirty = true; this.bg = 0;
    this.clear();
  }
  SpectrogramView.prototype.setMap = function (name) { this.lut = SP.makeLut(name); this.bg = this.lut[0]; };
  SpectrogramView.prototype.clear = function () { this.bg = this.lut[0]; this.u32.fill(this.bg); this.traceF.fill(0); this.dirty = true; };
  SpectrogramView.prototype.addColumn = function (rows, f0) {
    var W = this.W, H = this.H, x = this.head, u = this.u32, lut = this.lut, k = 255 / (this.ceil - this.floor), fl = this.floor;
    for (var y = 0; y < H; y++) { var v = (rows[y] - fl) * k; u[y * W + x] = lut[v < 0 ? 0 : v > 255 ? 255 : v | 0]; }
    this.traceF[x] = f0; this.head = (x + 1) % W; this.dirty = true;
  };
  SpectrogramView.prototype.draw = function (cv, st) {
    var f = fit(cv), g = f.g, w = f.w, h = f.h, W = this.W, H = this.H, head = this.head, i;
    if (this.dirty) { this.og.putImageData(this.img, 0, 0); this.dirty = false; }
    g.fillStyle = Pal.vizbg; g.fillRect(0, 0, w, h);
    var L = 64, B = 18, pw = w - L, ph = h - B;                                  // plot area
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    var w1 = (W - head) / W * pw;
    g.drawImage(this.off, head, 0, W - head, H, L, 0, w1, ph);
    if (head > 0) g.drawImage(this.off, 0, 0, head, H, L + w1, 0, pw - w1, ph);
    var sg = st.sg, ry = function (hz) { return sg.rowOf(hz) / (H - 1) * ph; };
    // frequency grid: every A (55, 110 ...) plus a few round numbers
    g.font = '600 10.5px ' + MONO; g.textAlign = 'right'; g.textBaseline = 'middle'; g.lineWidth = 1;
    for (i = 0; i < 8; i++) {
      var hz = 55 * Math.pow(2, i) * (st.a4 / 440); if (hz < sg.fmin * 1.04 || hz > sg.fmax * 0.97) continue;
      var y = Math.round(ry(hz)) + 0.5; g.strokeStyle = Pal.vizgrid; g.beginPath(); g.moveTo(L, y); g.lineTo(w, y); g.stroke();
      g.fillStyle = Pal.viztext; g.fillText('A' + (i + 1) + '  ' + Math.round(hz), L - 6, y);
    }
    // pitch trace overlay
    var tr = this.traceF, px = pw / W, started = false, lx = 0;
    if (st.trace) {
      g.lineJoin = 'round'; g.lineCap = 'round';
      for (var pass = 0; pass < 2; pass++) {
        g.strokeStyle = pass ? '#ffffff' : 'rgba(0,0,0,0.7)'; g.lineWidth = pass ? 2 : 4.6; g.beginPath(); started = false;
        for (i = 0; i < W; i++) {
          var fv = tr[(head + i) % W];
          if (fv > sg.fmin * 0.8 && fv < sg.fmax * 1.2) { var xx = L + (i + 0.5) * px, yy = ry(fv); if (!started) { g.moveTo(xx, yy); started = true; } else g.lineTo(xx, yy); } else started = false;
        }
        g.stroke();
      }
    }
    // harmonic markers at the right edge, following the current pitch
    if (st.f0 > 0 && st.harmonics) {
      g.textAlign = 'left'; g.font = '700 10.5px ' + MONO;
      for (var k = 1; k <= 10; k++) {
        var hf = st.f0 * k; if (hf > sg.fmax) break; var yk = ry(hf);
        g.strokeStyle = k === 1 ? Pal.accent : 'rgba(255,255,255,0.45)'; g.lineWidth = k === 1 ? 1.4 : 1; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(w - 0.16 * pw, yk); g.lineTo(w - 22, yk); g.stroke(); g.setLineDash([]);
        g.fillStyle = k === 1 ? Pal.accent : '#fff'; g.beginPath(); g.moveTo(w - 4, yk); g.lineTo(w - 12, yk - 4); g.lineTo(w - 12, yk + 4); g.fill();
        g.fillText(k === 1 ? 'f0' : k + '×', w - 40, yk - 6);
      }
    }
    // time axis
    g.fillStyle = Pal.viztext; g.font = '600 10.5px ' + MONO; g.textBaseline = 'top'; g.textAlign = 'left';
    var secs = W / st.colsPerSec; for (i = 0; i <= 4; i++) { var tx = L + pw * i / 4; g.textAlign = i === 4 ? 'right' : i === 0 ? 'left' : 'center'; g.fillText(i === 4 ? 'now' : '−' + Math.round(secs * (4 - i) / 4) + ' s', tx, ph + 4); }
    g.strokeStyle = Pal.vizline; g.lineWidth = 1; g.strokeRect(L + 0.5, 0.5, pw - 1, ph - 1);
  };

  // -------------------------------------------------------------------------------------------------- spectrum
  function SpectrumView() { this.peak = new Float32Array(0); this.px = new Float32Array(0); this.lo = new Float32Array(0); this.hi = new Float32Array(0); this.key = ''; this.vals = new Float32Array(0); }
  SpectrumView.prototype.draw = function (cv, st) {
    var f = fit(cv), g = f.g, w = f.w, h = f.h, sg = st.sg, i, L = 44, B = 20, T = 10, pw = w - L - 8, ph = h - B - T;
    var key = pw + '|' + sg.fmin + '|' + sg.fmax + '|' + sg.sampleRate;
    if (key !== this.key) {
      this.key = key; this.peak = new Float32Array(pw); this.vals = new Float32Array(pw); this.lo = new Float32Array(pw); this.hi = new Float32Array(pw); this.peak.fill(-200);
      var span = Math.log(sg.fmax / sg.fmin);
      for (i = 0; i < pw; i++) { this.lo[i] = sg.fmin * Math.exp(span * i / pw) / sg.binHz; this.hi[i] = sg.fmin * Math.exp(span * (i + 1) / pw) / sg.binHz; }
    }
    g.fillStyle = Pal.vizbg; g.fillRect(0, 0, w, h);
    var db = sg.binsDb, bins = sg.bins, fl = st.floor, ce = st.ceil, yDb = function (d) { return T + ph * (1 - (d - fl) / (ce - fl)); };
    g.font = '600 10.5px ' + MONO; g.textBaseline = 'middle'; g.textAlign = 'right'; g.lineWidth = 1;
    for (var d = Math.ceil(fl / 10) * 10; d <= ce; d += 10) { var y = Math.round(yDb(d)) + 0.5; g.strokeStyle = Pal.vizgrid; g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke(); g.fillStyle = Pal.viztext; g.fillText(d + ' dB', L - 6, y); }
    g.textAlign = 'center'; g.textBaseline = 'top';
    for (i = 0; i < 8; i++) {
      var hz = 55 * Math.pow(2, i); if (hz < sg.fmin * 1.04 || hz > sg.fmax * 0.97) continue; var x = Math.round(L + pw * Math.log(hz / sg.fmin) / Math.log(sg.fmax / sg.fmin)) + 0.5;
      g.strokeStyle = Pal.vizgrid; g.beginPath(); g.moveTo(x, T); g.lineTo(x, T + ph); g.stroke(); g.fillStyle = Pal.viztext; g.fillText(Math.round(hz) + ' Hz', x, T + ph + 5);
    }
    var vals = this.vals, peak = this.peak, lo = this.lo, hi = this.hi;
    for (i = 0; i < pw; i++) {
      var a = lo[i], b = hi[i], v = fl;
      if (b - a <= 1) { var c = 0.5 * (a + b), ci = Math.floor(c), fr = c - ci; v = ci >= 0 && ci < bins - 1 ? db[ci] * (1 - fr) + db[ci + 1] * fr : fl; }
      else { var ia = Math.max(0, Math.ceil(a)), ib = Math.min(bins - 1, Math.floor(b)); for (var j = ia; j <= ib; j++) if (db[j] > v) v = db[j]; }
      vals[i] = v; peak[i] = st.reduced ? v : Math.max(v, peak[i] - st.dt * 18);
    }
    var gr = g.createLinearGradient(0, T, 0, T + ph); gr.addColorStop(0, alpha(Pal.accent, 0.5)); gr.addColorStop(1, alpha(Pal.accent, 0.02));
    g.beginPath(); g.moveTo(L, T + ph); for (i = 0; i < pw; i++) g.lineTo(L + i + 0.5, Math.max(T, Math.min(T + ph, yDb(vals[i])))); g.lineTo(L + pw, T + ph); g.closePath(); g.fillStyle = gr; g.fill();
    g.beginPath(); for (i = 0; i < pw; i++) { var yy = Math.max(T, Math.min(T + ph, yDb(vals[i]))); if (i) g.lineTo(L + i + 0.5, yy); else g.moveTo(L + 0.5, yy); } g.strokeStyle = Pal.accent; g.lineWidth = 1.6; g.stroke();
    g.beginPath(); for (i = 0; i < pw; i++) { var yp = Math.max(T, Math.min(T + ph, yDb(peak[i]))); if (i) g.lineTo(L + i + 0.5, yp); else g.moveTo(L + 0.5, yp); } g.strokeStyle = alpha(Pal.text, 0.35); g.lineWidth = 1; g.stroke();
    if (st.f0 > 0 && st.harmonics) {
      g.textBaseline = 'bottom'; g.textAlign = 'center'; g.font = '700 10.5px ' + MONO;
      for (var k = 1; k <= 12; k++) {
        var hf = st.f0 * k; if (hf > sg.fmax) break; var xk = L + pw * Math.log(hf / sg.fmin) / Math.log(sg.fmax / sg.fmin); if (xk < L) continue;
        var lvl = sg.peakNear(hf, 60), ypk = Math.max(T + 12, yDb(lvl));
        g.strokeStyle = k === 1 ? Pal.accent : alpha(Pal.text, 0.5); g.setLineDash([2, 4]); g.beginPath(); g.moveTo(xk, ypk); g.lineTo(xk, T + ph); g.stroke(); g.setLineDash([]);
        g.fillStyle = k === 1 ? Pal.accent : Pal.text; g.beginPath(); g.arc(xk, ypk, 3.2, 0, 7); g.fill(); g.fillText(k === 1 ? 'f0' : String(k), xk, ypk - 6);
      }
    }
    g.strokeStyle = Pal.vizline; g.strokeRect(L + 0.5, T + 0.5, pw - 1, ph - 1);
  };

  // -------------------------------------------------------------------------------------------------- waveform
  function WaveView() { this.buf = new Float32Array(4096); this.gain = 1; }
  WaveView.prototype.draw = function (cv, st) {
    var f = fit(cv), g = f.g, w = f.w, h = f.h, sg = st.sg, buf = this.buf, i, L = 14, T = 12, pw = w - 2 * L, ph = h - 2 * T;
    g.fillStyle = Pal.vizbg; g.fillRect(0, 0, w, h);
    sg.getRecent(buf, 4096);
    var n = st.f0 > 0 ? Math.max(256, Math.min(2048, Math.round(3.2 * sg.sampleRate / st.f0))) : 1024, start = 4096 - 2048 - n < 0 ? 0 : 4096 - 2048 - n, s0 = start;
    for (i = start; i < start + 2048; i++) if (buf[i] <= 0 && buf[i + 1] > 0) { s0 = i; break; }      // rising zero crossing as the trigger
    var pk = 0.02; for (i = 0; i < n; i++) { var a = Math.abs(buf[s0 + i]); if (a > pk) pk = a; }
    this.gain += (Math.min(40, 0.8 / pk) - this.gain) * (st.reduced ? 1 : 0.15);
    g.strokeStyle = Pal.vizgrid; g.lineWidth = 1; for (i = 0; i <= 4; i++) { var y = Math.round(T + ph * i / 4) + 0.5; g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke(); }
    if (st.f0 > 0) { var per = sg.sampleRate / st.f0; g.setLineDash([3, 5]); for (var k = 1; k * per < n; k++) { var x = L + pw * k * per / n; g.strokeStyle = alpha(Pal.accent, 0.5); g.beginPath(); g.moveTo(x, T); g.lineTo(x, T + ph); g.stroke(); } g.setLineDash([]); }
    g.beginPath(); var gn = this.gain;
    if (n > pw * 1.5) { for (i = 0; i < pw; i++) { var i0 = Math.floor(i * n / pw), i1 = Math.floor((i + 1) * n / pw), mn = 9, mx = -9; for (var j = i0; j <= i1; j++) { var v = buf[s0 + j]; if (v < mn) mn = v; if (v > mx) mx = v; } g.moveTo(L + i + 0.5, T + ph / 2 - Math.min(1, mx * gn) * ph / 2); g.lineTo(L + i + 0.5, T + ph / 2 - Math.max(-1, mn * gn) * ph / 2); } }
    else for (i = 0; i < n; i++) { var xx = L + pw * i / (n - 1), yy = T + ph / 2 - Math.max(-1, Math.min(1, buf[s0 + i] * gn)) * ph / 2; if (i) g.lineTo(xx, yy); else g.moveTo(xx, yy); }
    g.strokeStyle = Pal.accent; g.lineWidth = n > pw * 1.5 ? 1 : 2; g.lineJoin = 'round'; g.stroke();
    g.fillStyle = Pal.viztext; g.font = '600 10.5px ' + MONO; g.textAlign = 'left'; g.textBaseline = 'top';
    g.fillText(((n / sg.sampleRate) * 1000).toFixed(1) + ' ms window' + (st.f0 > 0 ? ' · dashed lines = one period (' + (1000 / st.f0).toFixed(2) + ' ms)' : ''), L + 4, T + 4);
    g.textBaseline = 'bottom'; g.textAlign = 'right'; g.fillText('auto gain ×' + this.gain.toFixed(1), L + pw - 4, T + ph - 4);
  };

  // -------------------------------------------------------------------------------------------------- pitch over time
  function TraceView() { this.center = 62; this.span = 24; }
  TraceView.prototype.draw = function (cv, st) {
    var f = fit(cv), g = f.g, w = f.w, h = f.h, tr = st.traceF, W = tr.length, head = st.head, i, L = 54, B = 18, T = 8, pw = w - L - 10, ph = h - B - T, a4 = st.a4, tp = st.transpose;
    g.fillStyle = Pal.vizbg; g.fillRect(0, 0, w, h);
    var mn = 999, mx = -999, recent = Math.min(W, st.colsPerSec * 4);
    for (i = 0; i < recent; i++) { var fv = tr[(head - 1 - i + W * 2) % W]; if (fv > 0) { var m = N.freqToMidi(fv, a4) + tp; if (m < mn) mn = m; if (m > mx) mx = m; } }
    if (mx > -999) { var tc = (mn + mx) / 2, ts = Math.max(24, mx - mn + 10); this.center += (tc - this.center) * (st.reduced ? 1 : 0.05); this.span += (ts - this.span) * (st.reduced ? 1 : 0.05); }
    var lo = this.center - this.span / 2, hi = this.center + this.span / 2, ym = function (m) { return T + ph * (1 - (m - lo) / (hi - lo)); };
    g.font = '600 10.5px ' + MONO; g.textAlign = 'right'; g.textBaseline = 'middle';
    var laneH = ph / (hi - lo);
    for (var m0 = Math.ceil(lo); m0 <= Math.floor(hi); m0++) {
      var inS = N.inScale(m0, st.scale, st.root), isRoot = N.pitchClass(m0 - st.root) === 0, y = ym(m0);
      if (inS) { g.fillStyle = isRoot ? alpha(Pal.accent, 0.2) : alpha(Pal.text, 0.07); g.fillRect(L, y - laneH * 0.42, pw, laneH * 0.84); g.strokeStyle = isRoot ? alpha(Pal.accent, 0.6) : Pal.vizgrid; g.setLineDash([2, 5]); g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke(); g.setLineDash([]); if (laneH > 9) { g.fillStyle = isRoot ? Pal.accent : Pal.viztext; g.font = (isRoot ? '700 ' : '600 ') + '10.5px ' + MONO; g.fillText(N.fullName(m0, st.flats), L - 8, y); } }
    }
    var px = pw / W, started = false, lastX = 0, lastY = 0, lastC = '';
    g.lineWidth = 2.4; g.lineCap = 'round'; g.lineJoin = 'round';
    for (i = 0; i < W; i++) {
      var fz = tr[(head + i) % W];
      if (fz > 0) {
        var mm = N.freqToMidi(fz, a4) + tp, xx = L + (i + 0.5) * px, yy = ym(mm), t = N.nearestScaleTone(mm, st.scale, st.root), ac = Math.abs(t.cents), col = ac <= 10 ? Pal.ok : ac <= 25 ? Pal.warn : Pal.bad;
        if (started) { g.strokeStyle = col; g.beginPath(); g.moveTo(lastX, lastY); g.lineTo(xx, yy); g.stroke(); }
        started = true; lastX = xx; lastY = yy;
      } else started = false;
    }
    if (started) { g.fillStyle = Pal.text; g.beginPath(); g.arc(lastX, lastY, 4, 0, 7); g.fill(); }
    g.fillStyle = Pal.viztext; g.font = '600 10.5px ' + MONO; g.textBaseline = 'top';
    var secs = W / st.colsPerSec; for (i = 0; i <= 4; i++) { g.textAlign = i === 4 ? 'right' : i === 0 ? 'left' : 'center'; g.fillText(i === 4 ? 'now' : '−' + Math.round(secs * (4 - i) / 4) + ' s', L + pw * i / 4, T + ph + 4); }
    g.strokeStyle = Pal.vizline; g.strokeRect(L + 0.5, T + 0.5, pw - 1, ph - 1);
    g.fillStyle = Pal.viztext; g.textAlign = 'left'; g.fillText('lane = scale tone · green within 10¢', L + 6, T + 6);
  };

  // -------------------------------------------------------------------------------------------------- history chart
  function HistoryChart() {}
  HistoryChart.prototype.draw = function (cv, list) {
    var f = fit(cv), g = f.g, w = f.w, h = f.h, i, L = 34, R = 34, T = 8, B = 20, pw = w - L - R, ph = h - T - B;
    g.clearRect(0, 0, w, h);
    var n = list.length; if (!n) { g.fillStyle = Pal.dim; g.font = '13px ' + FONT; g.textAlign = 'center'; g.fillText('No sessions yet', w / 2, h / 2); return; }
    var maxS = 100; for (i = 0; i < n; i++) maxS = Math.max(maxS, list[i].score);
    maxS = Math.ceil(maxS / 200) * 200;
    g.font = '600 10px ' + MONO; g.textBaseline = 'middle'; g.lineWidth = 1;
    for (i = 0; i <= 4; i++) { var y = Math.round(T + ph * i / 4) + 0.5; g.strokeStyle = Pal.line; g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke(); g.fillStyle = Pal.dim; g.textAlign = 'right'; g.fillText(Math.round(maxS * (1 - i / 4)), L - 5, y); g.textAlign = 'left'; g.fillText(Math.round(100 * (1 - i / 4)) + '%', L + pw + 5, y); }
    var bw = Math.min(26, pw / n * 0.62), sx = function (k) { return L + pw * (k + 0.5) / n; };
    for (i = 0; i < n; i++) {
      var s = list[i], bh = ph * s.score / maxS, x = sx(i) - bw / 2;
      g.fillStyle = alpha(Pal.accent, s.sample ? 0.32 : 0.85); g.fillRect(x, T + ph - bh, bw, bh);
      if (s.sample) { g.strokeStyle = alpha(Pal.accent, 0.6); g.setLineDash([3, 3]); g.strokeRect(x + 0.5, T + ph - bh + 0.5, bw - 1, Math.max(0, bh - 1)); g.setLineDash([]); }
    }
    g.beginPath(); for (i = 0; i < n; i++) { var yy = T + ph * (1 - Math.max(0, Math.min(1, list[i].within5))); if (i) g.lineTo(sx(i), yy); else g.moveTo(sx(i), yy); } g.strokeStyle = Pal.ok; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
    for (i = 0; i < n; i++) { g.fillStyle = Pal.ok; g.beginPath(); g.arc(sx(i), T + ph * (1 - Math.max(0, Math.min(1, list[i].within5))), 3, 0, 7); g.fill(); }
    g.fillStyle = Pal.dim; g.textAlign = 'center'; g.textBaseline = 'top';
    var every = Math.ceil(n / Math.max(2, Math.floor(pw / 62)));
    for (i = 0; i < n; i += every) { var d = new Date(list[i].t); g.fillText((d.getMonth() + 1) + '/' + d.getDate(), sx(i), T + ph + 5); }
  };

  window.TunerViews = { Pal: Pal, readPalette: readPalette, Gauge: Gauge, SpectrogramView: SpectrogramView, SpectrumView: SpectrumView, WaveView: WaveView, TraceView: TraceView, HistoryChart: HistoryChart, fit: fit };
})();
