/* IMPULSE - graphs.js : the live energy / momentum / angular-momentum strips and the solver convergence chart. Browser only. */
(function (root) {
  'use strict';
  const I = root.Impulse = root.Impulse || {};

  /** Ring buffer of conservation samples (one per simulation step). */
  class Series {
    constructor(cap) { this.cap = cap; this.n = 0; this.head = 0; this.ke = new Float64Array(cap); this.pe = new Float64Array(cap); this.px = new Float64Array(cap); this.py = new Float64Array(cap); this.L = new Float64Array(cap); this.t = new Float64Array(cap); }
    push(t, m) { const i = this.head; this.ke[i] = m.ke; this.pe[i] = m.pe; this.px[i] = m.px; this.py[i] = m.py; this.L[i] = m.L; this.t[i] = t; this.head = (i + 1) % this.cap; if (this.n < this.cap) this.n++; }
    clear() { this.n = 0; this.head = 0; }
    /** Index of sample k (0 = oldest). */
    at(k) { return (this.head - this.n + k + this.cap * 2) % this.cap; }
    /** Drop samples newer than time t (after a rewind). */
    truncate(t) { while (this.n > 0 && this.t[(this.head - 1 + this.cap) % this.cap] > t + 1e-9) { this.head = (this.head - 1 + this.cap) % this.cap; this.n--; } }
  }

  function fit(cv, ratio) {
    const d = Math.min(2.5, window.devicePixelRatio || 1), w = Math.max(20, cv.clientWidth), h = Math.round(w * ratio);
    if (cv.width !== Math.round(w * d) || cv.height !== Math.round(h * d)) { cv.width = Math.round(w * d); cv.height = Math.round(h * d); }
    const ctx = cv.getContext('2d'); ctx.setTransform(d, 0, 0, d, 0, 0); return { ctx, w, h };
  }
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const fmt = (v, unit) => {
    const a = Math.abs(v); if (!isFinite(v)) return '--';
    const s = a >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : a >= 1e4 ? (v / 1e3).toFixed(1) + 'k' : a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : a >= 0.01 || a === 0 ? v.toFixed(2) : v.toExponential(1);
    return s + (unit ? ' ' + unit : '');
  };

  function line(ctx, ser, key, f, x0, w, y0, h, lo, hi, color, lw, offset) {
    ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.beginPath();
    const n = ser.n, span = hi - lo || 1;
    for (let k = 0; k < n; k++) {
      const i = ser.at(k), v = (f ? f(i) : ser[key][i]) - (offset || 0), x = x0 + (n === 1 ? 0 : k / (ser.cap - 1) * w), y = y0 + h - (v - lo) / span * h;
      if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  function drawStrips(ser, els) {
    const colors = { ke: '#62b6ff', pe: '#ffb454', e: css('--accent') || '#b6f04e', dim: css('--faint') || '#667', grid: css('--line') || '#223' };
    // ---- energy
    { const { ctx, w, h } = fit(els.E, 0.19); ctx.clearRect(0, 0, w, h);
      let lo = Infinity, hi = -Infinity;
      for (let k = 0; k < ser.n; k++) { const i = ser.at(k); lo = Math.min(lo, ser.ke[i], ser.pe[i], ser.ke[i] + ser.pe[i]); hi = Math.max(hi, ser.ke[i], ser.pe[i], ser.ke[i] + ser.pe[i]); }
      if (!isFinite(lo)) { lo = 0; hi = 1; } if (hi - lo < 1e-9) hi = lo + 1;
      const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
      ctx.strokeStyle = colors.grid; ctx.lineWidth = 1; ctx.beginPath(); for (let g = 0; g <= 2; g++) { const y = Math.round(h * g / 2) + 0.5; ctx.moveTo(0, y); ctx.lineTo(w, y); } ctx.stroke();
      if (lo < 0 && hi > 0) { const y = h - (0 - lo) / (hi - lo) * h; ctx.strokeStyle = colors.dim; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); ctx.setLineDash([]); }
      line(ctx, ser, 'ke', null, 0, w, 0, h, lo, hi, colors.ke, 1.4); line(ctx, ser, 'pe', null, 0, w, 0, h, lo, hi, colors.pe, 1.4);
      line(ctx, ser, null, (i) => ser.ke[i] + ser.pe[i], 0, w, 0, h, lo, hi, colors.e, 2.0);
      if (ser.n) { const i = ser.at(ser.n - 1), i0 = ser.at(0), e = ser.ke[i] + ser.pe[i], e0 = ser.ke[i0] + ser.pe[i0], d = e0 !== 0 ? (e - e0) / Math.abs(e0) * 100 : 0; els.gE.textContent = fmt(e, 'J') + (Math.abs(d) > 0.005 && Math.abs(d) < 500 && Math.abs(e0) > 1e-2 ? '  ' + (d > 0 ? '+' : '') + d.toFixed(Math.abs(d) < 1 ? 2 : 1) + '%' : ''); }
    }
    // ---- linear momentum
    { const { ctx, w, h } = fit(els.P, 0.13); ctx.clearRect(0, 0, w, h);
      let hi = 1e-9, lo = -1e-9; for (let k = 0; k < ser.n; k++) { const i = ser.at(k); hi = Math.max(hi, ser.px[i], ser.py[i]); lo = Math.min(lo, ser.px[i], ser.py[i]); }
      const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
      if (lo < 0 && hi > 0) { const y = h - (0 - lo) / (hi - lo) * h; ctx.strokeStyle = colors.dim; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); ctx.setLineDash([]); }
      line(ctx, ser, 'px', null, 0, w, 0, h, lo, hi, '#62b6ff', 1.6); line(ctx, ser, 'py', null, 0, w, 0, h, lo, hi, '#ffb454', 1.6);
      if (ser.n) { const i = ser.at(ser.n - 1); els.gP.textContent = `(${fmt(ser.px[i])}, ${fmt(ser.py[i])})`; }
    }
    // ---- angular momentum
    { const { ctx, w, h } = fit(els.L, 0.13); ctx.clearRect(0, 0, w, h);
      let hi = 1e-9, lo = -1e-9; for (let k = 0; k < ser.n; k++) { const i = ser.at(k); hi = Math.max(hi, ser.L[i]); lo = Math.min(lo, ser.L[i]); }
      const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
      if (lo < 0 && hi > 0) { const y = h - (0 - lo) / (hi - lo) * h; ctx.strokeStyle = colors.dim; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); ctx.setLineDash([]); }
      line(ctx, ser, 'L', null, 0, w, 0, h, lo, hi, colors.e, 1.8);
      if (ser.n) els.gL.textContent = fmt(ser.L[ser.at(ser.n - 1)]);
    }
  }

  /** Convergence chart: deepest penetration (log scale) against velocity iterations, warm vs cold start. */
  function drawConvergence(cv, res, current, notes) {
    const { ctx, w, h } = fit(cv, 0.5); ctx.clearRect(0, 0, w, h);
    const accent = css('--accent') || '#b6f04e', warm = css('--warm') || '#ffb454', dim = css('--faint') || '#667', text = css('--dim') || '#99a', line2 = css('--line2') || '#333';
    const mono = '600 10px ' + getComputedStyle(document.body).getPropertyValue('--mono');
    ctx.font = mono; ctx.textBaseline = 'middle';
    if (!res) { ctx.fillStyle = dim; ctx.textAlign = 'center'; ctx.fillText('press Measure', w / 2, h / 2); return; }
    const L = 34, R = 8, T = 14, B = 22, pw = w - L - R, ph = h - T - B, K = res.iters;
    const all = res.warm.concat(res.cold).map((r) => Math.max(r.pen, 1e-5)); let lo = Math.log10(Math.min(...all)), hi = Math.log10(Math.max(...all));
    lo = Math.floor(lo - 0.15); hi = Math.ceil(hi + 0.1); if (hi - lo < 1.5) hi = lo + 1.5;
    const X = (k) => L + (Math.log2(k) - Math.log2(K[0])) / (Math.log2(K[K.length - 1]) - Math.log2(K[0])) * pw, Y = (v) => T + (hi - Math.log10(Math.max(v, 1e-5))) / (hi - lo) * ph;
    ctx.strokeStyle = line2; ctx.lineWidth = 1; ctx.fillStyle = dim; ctx.textAlign = 'right';
    for (let e = Math.ceil(lo); e <= hi; e++) { const y = Math.round(T + (hi - e) / (hi - lo) * ph) + 0.5; ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(w - R, y); ctx.stroke(); ctx.fillText((e >= -2 ? Math.pow(10, e).toFixed(e >= 0 ? 0 : -e) : '1e' + e) + (e >= -2 ? '' : ''), L - 4, y); }
    ctx.textAlign = 'center'; for (const k of K) if ([1, 2, 4, 8, 16, 32].includes(k)) ctx.fillText(k, X(k), h - 9);
    ctx.fillStyle = text; ctx.textAlign = 'left'; ctx.fillText('penetration (m)', L + 4, 6);
    for (const [arr, color, name] of [[res.cold, warm, 'cold start'], [res.warm, accent, 'warm start']]) {
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath(); arr.forEach((r, i) => { const x = X(r.k), y = Y(r.pen); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.stroke();
      ctx.fillStyle = color; arr.forEach((r) => { ctx.beginPath(); ctx.arc(X(r.k), Y(r.pen), 2.6, 0, Math.PI * 2); ctx.fill(); });
    }
    if (current >= K[0] && current <= K[K.length - 1]) { const x = X(current); ctx.strokeStyle = text; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(x, T); ctx.lineTo(x, T + ph); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = text; ctx.textAlign = 'center'; ctx.fillText('now', x, T + 8); }
    ctx.textAlign = 'right'; ctx.fillStyle = accent; ctx.fillText('warm', w - R - 2, 6); ctx.fillStyle = warm; ctx.fillText('cold', w - R - 44, 6);
    void notes;
  }

  I.Graphs = { Series, drawStrips, drawConvergence };
})(typeof self !== 'undefined' ? self : this);
