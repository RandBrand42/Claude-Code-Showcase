/* ATTEND - charts.js : canvas drawing helpers and the line charts (loss curves with baselines, multi-series monitors).
 * Everything is drawn from CSS custom properties, so the light and dark themes just work; call redraw() after a theme change. */
(function (g) {
  'use strict';
  const A = g.Attend = g.Attend || {};
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  /** Size a canvas to its CSS box at the device pixel ratio and return a 2-D context scaled to CSS pixels, plus the CSS size. */
  function fit(canvas, cssH) {
    const dpr = Math.min(3, window.devicePixelRatio || 1), box = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(10, Math.floor(canvas.clientWidth || box.width)), h = Math.max(10, Math.floor(cssH || canvas.clientHeight || box.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    return { ctx, w, h, dpr };
  }
  const niceStep = (range, n) => { const raw = range / n, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; };
  const fmt = (v) => (v === 0 ? '0' : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : Math.abs(v) >= 1 ? v.toFixed(2) : Math.abs(v) >= 0.01 ? v.toFixed(3) : v.toExponential(1));
  const fmtInt = (v) => (v >= 10000 ? (v / 1000).toFixed(v >= 100000 ? 0 : 1) + 'k' : String(Math.round(v)));
  const MONO = '"Cascadia Mono","SF Mono",Consolas,"Liberation Mono",monospace';

  // ---------------------------------------------------------------------------------------------------------------- loss chart
  class LossChart {
    constructor(canvas, tipEl) {
      this.cv = canvas; this.tip = tipEl; this.reset(); this.hover = -1;
      canvas.addEventListener('mousemove', (e) => { const r = canvas.getBoundingClientRect(); this.hover = e.clientX - r.left; this.draw(); });
      canvas.addEventListener('mouseleave', () => { this.hover = -1; this.draw(); });
      if (window.ResizeObserver) new ResizeObserver(() => this.draw()).observe(canvas.parentElement);
    }
    reset(base, vocab) { this.train = []; this.val = []; this.base = base || null; this.vocab = vocab || 0; this.ema = []; this.total = 0; this.draw(); }
    setBase(base) { this.base = base; this.draw(); }
    add(firstStep, losses) { for (let i = 0; i < losses.length; i++) { const s = firstStep + i - 1; this.train[s] = losses[i]; const prev = s > 0 && this.ema[s - 1] !== undefined ? this.ema[s - 1] : losses[i], k = Math.max(4, Math.min(60, s / 25)), a = 2 / (k + 1); this.ema[s] = prev + a * (losses[i] - prev); } this.draw(); }
    addVal(v) { this.val.push(v); }
    last() { return this.train.length; }
    emaAt(s) { return this.ema[Math.min(this.ema.length - 1, s)]; }
    draw() {
      const { ctx, w, h } = fit(this.cv), N = this.train.length, S = { l: 44, r: 92, t: 10, b: 24 };
      const pw = w - S.l - S.r, ph = h - S.t - S.b; if (pw < 20 || ph < 20) return;
      const tx = css('--text'), dim = css('--dim'), grid = css('--grid'), acc = css('--accent'), va = css('--val'), bg1 = css('--base1'), bg2 = css('--base2');
      const base = this.base || {}, uni = base.unigram, bi = base.bigram;
      let xmax = Math.max(80, N); for (const v of this.val) xmax = Math.max(xmax, v.step);
      const first = N ? this.train.slice(0, Math.min(N, 5)).reduce((a, b) => a + b, 0) / Math.min(N, 5) : (uni || 3);
      let ymax = Math.max(first, uni || 0, ...(this.val.length ? [this.val[0].loss] : [0]));
      if (base.uniform) ymax = Math.min(ymax, base.uniform * 1.35); ymax = Math.max(ymax * 1.06, 0.5);
      let ymin = 0; const ts = niceStep(ymax - ymin, 5); ymax = Math.ceil(ymax / ts) * ts;
      const X = (s) => S.l + (s / xmax) * pw, Y = (v) => S.t + ph - ((Math.min(ymax, Math.max(ymin, v)) - ymin) / (ymax - ymin)) * ph;
      ctx.font = '11px ' + MONO; ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
      for (let v = ymin; v <= ymax + 1e-9; v += ts) { const y = Y(v); ctx.strokeStyle = grid; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(S.l, y + .5); ctx.lineTo(S.l + pw, y + .5); ctx.stroke(); ctx.fillStyle = dim; ctx.fillText(v.toFixed(ts < 0.1 ? 2 : ts < 1 ? 1 : 0), S.l - 7, y); }
      ctx.textAlign = 'center'; ctx.textBaseline = 'top'; const xs = niceStep(xmax, Math.max(2, Math.floor(pw / 90)));
      for (let s = 0; s <= xmax + 1e-9; s += xs) { const x = X(s); ctx.fillStyle = dim; ctx.fillText(fmtInt(s), Math.min(Math.max(x, S.l + 8), S.l + pw - 8), S.t + ph + 7); ctx.strokeStyle = grid; ctx.beginPath(); ctx.moveTo(x + .5, S.t + ph); ctx.lineTo(x + .5, S.t + ph + 4); ctx.stroke(); }
      ctx.save(); ctx.beginPath(); ctx.rect(S.l, S.t - 2, pw, ph + 4); ctx.clip();
      // baselines
      const dash = (v, col) => { if (v === undefined || !isFinite(v)) return; ctx.setLineDash([6, 4]); ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(S.l, Y(v)); ctx.lineTo(S.l + pw, Y(v)); ctx.stroke(); ctx.setLineDash([]); };
      dash(uni, bg2); dash(bi, bg1);
      // raw training loss, thin (averaged into pixel columns so a 20k-step run stays crisp)
      if (N > 1) {
        const bucket = Math.max(1, Math.floor(N / (pw * 1.2))); ctx.strokeStyle = acc; ctx.globalAlpha = 0.28; ctx.lineWidth = 1; ctx.beginPath(); let started = false;
        for (let s = 0; s < N; s += bucket) { let a = 0, c = 0; for (let k = s; k < Math.min(N, s + bucket); k++) { if (this.train[k] !== undefined) { a += this.train[k]; c++; } } if (!c) continue; const x = X(s + bucket / 2 + 1), y = Y(a / c); if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y); }
        ctx.stroke(); ctx.globalAlpha = 1;
        // smoothed
        ctx.strokeStyle = acc; ctx.lineWidth = 2.4; ctx.lineJoin = 'round'; ctx.beginPath(); started = false; const sb = Math.max(1, Math.floor(N / (pw * 1.5)));
        for (let s = 0; s < N; s += sb) { const v = this.ema[s]; if (v === undefined) continue; const x = X(s + 1), y = Y(v); if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y); }
        if (this.ema[N - 1] !== undefined) ctx.lineTo(X(N), Y(this.ema[N - 1])); ctx.stroke();
      }
      if (this.val.length) {
        ctx.strokeStyle = va; ctx.lineWidth = 2; ctx.beginPath(); this.val.forEach((v, i) => { const x = X(v.step), y = Y(v.loss); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke();
        if (this.val.length < 90) { ctx.fillStyle = va; this.val.forEach((v) => { ctx.beginPath(); ctx.arc(X(v.step), Y(v.loss), 2.6, 0, 6.2832); ctx.fill(); }); }
      }
      ctx.restore();
      // baseline labels at the right edge
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = '600 11px ' + MONO;
      const lab = (v, t, col) => { if (v === undefined || !isFinite(v)) return; ctx.fillStyle = col; ctx.fillText(t + ' ' + v.toFixed(2), S.l + pw + 6, Y(v)); };
      let yu = uni !== undefined ? Y(uni) : -99, yb = bi !== undefined ? Y(bi) : 99;
      if (Math.abs(yu - yb) < 14) { const up = (14 - Math.abs(yu - yb)) / 2; ctx.save(); ctx.translate(0, yu <= yb ? -up : up); lab(uni, 'unigram', bg2); ctx.restore(); ctx.save(); ctx.translate(0, yu <= yb ? up : -up); lab(bi, 'bigram', bg1); ctx.restore(); } else { lab(uni, 'unigram', bg2); lab(bi, 'bigram', bg1); }
      // hover
      if (this.hover >= S.l && this.hover <= S.l + pw && N > 0) {
        const s = Math.max(1, Math.min(N, Math.round(((this.hover - S.l) / pw) * xmax))), x = X(s);
        ctx.strokeStyle = dim; ctx.lineWidth = 1; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(x + .5, S.t); ctx.lineTo(x + .5, S.t + ph); ctx.stroke(); ctx.setLineDash([]);
        let vv = null; for (const v of this.val) if (v.step <= s) vv = v; const tv = this.ema[s - 1], tr = this.train[s - 1];
        ctx.fillStyle = acc; ctx.beginPath(); ctx.arc(x, Y(tv), 4, 0, 6.2832); ctx.fill();
        this.tip.hidden = false; this.tip.innerHTML = '<b>step ' + s + '</b><span>train ' + (tr !== undefined ? tr.toFixed(3) : '-') + ' (smoothed ' + (tv !== undefined ? tv.toFixed(3) : '-') + ')</span>' + (vv ? '<span style="color:' + va + '">validation ' + vv.loss.toFixed(3) + ' at step ' + vv.step + '</span>' : '');
        const tw = this.tip.offsetWidth; this.tip.style.left = Math.min(w - tw - 6, Math.max(6, x + 12)) + 'px'; this.tip.style.top = (S.t + 6) + 'px';
      } else this.tip.hidden = true;
    }
  }

  // ---------------------------------------------------------------------------------------------------------------- multi-series monitor
  class MultiLine {
    /** opts: { log: bool, fmt } */
    constructor(canvas, opts) { this.cv = canvas; this.opts = opts || {}; this.series = []; if (window.ResizeObserver) new ResizeObserver(() => this.draw()).observe(canvas.parentElement); }
    setSeries(s) { this.series = s; this.draw(); }
    draw() {
      const { ctx, w, h } = fit(this.cv, 150), S = { l: 40, r: 8, t: 8, b: 20 }, pw = w - S.l - S.r, ph = h - S.t - S.b, log = !!this.opts.log;
      const dim = css('--dim'), grid = css('--grid'); ctx.font = '10.5px ' + MONO;
      let xmax = 1, lo = Infinity, hi = -Infinity; for (const s of this.series) for (const p of s.pts) { xmax = Math.max(xmax, p[0]); const v = log ? Math.log10(Math.max(1e-12, p[1])) : p[1]; if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
      if (!isFinite(lo)) { ctx.fillStyle = dim; ctx.textAlign = 'center'; ctx.fillText('collects every 10 steps once training runs', w / 2, h / 2); return; }
      if (log) { lo = Math.floor(lo - 0.15); hi = Math.ceil(hi + 0.15); if (hi - lo < 1) hi = lo + 1; } else { const pad = (hi - lo) * 0.12 || 0.5; lo = Math.max(0, lo - pad); hi = hi + pad; }
      const X = (s) => S.l + (s / xmax) * pw, Y = (v) => S.t + ph - (((log ? Math.log10(Math.max(1e-12, v)) : v) - lo) / (hi - lo)) * ph;
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      const n = log ? hi - lo : 4;
      for (let i = 0; i <= n; i++) { const v = lo + (hi - lo) * i / n, y = S.t + ph - (i / n) * ph; ctx.strokeStyle = grid; ctx.beginPath(); ctx.moveTo(S.l, y + .5); ctx.lineTo(S.l + pw, y + .5); ctx.stroke(); ctx.fillStyle = dim; ctx.fillText(log ? '1e' + Math.round(v) : fmt(v), S.l - 5, y); }
      ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = dim; ctx.fillText('0', S.l, S.t + ph + 5); ctx.fillText(fmtInt(xmax), S.l + pw - 6, S.t + ph + 5);
      ctx.lineWidth = 1.8; ctx.lineJoin = 'round';
      this.series.forEach((s) => { ctx.strokeStyle = s.color; ctx.beginPath(); s.pts.forEach((p, i) => { const x = X(p[0]), y = Y(p[1]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke(); });
    }
  }

  A.charts = { fit, css, niceStep, fmt, fmtInt, LossChart, MultiLine, MONO };
})(typeof self !== 'undefined' ? self : this);
