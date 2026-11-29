/* GRIDLINE - chart.js : a small canvas chart (columns, horizontal bars, line, area; grouped or stacked) with eased value transitions and hover tooltips.
 * spec = {kind, labels[], series:[{name, values[]}], stacked?, nf?}  ->  chart.set(spec) tweens from what is currently on screen to the new values. */
(function (root) {
  'use strict';
  const G = root.Gridline, T = G.theme, F = G.fmt;
  const reduced = () => !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const ease = (t) => 1 - Math.pow(1 - t, 3);

  function niceScale(lo, hi, ticks) {
    if (lo === hi) { hi = lo + 1; }
    const span = hi - lo, raw = span / Math.max(1, ticks), mag = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / mag;
    const step = (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
    return { lo: Math.floor(lo / step) * step, hi: Math.ceil(hi / step) * step, step };
  }
  /** axis label: 1.2M, 340K, 12%, $4.5M ... follows the number format's prefix / percent */
  function compact(v, nf) {
    const pct = nf && F.isPercentCode(nf), cur = nf && /\$/.test(nf) ? '$' : '';
    if (pct) return F.round(v * 100, 1) + '%';
    const a = Math.abs(v), s = v < 0 ? '-' : '';
    const f = (x, u) => s + cur + (x >= 100 ? Math.round(x) : F.round(x, 1)) + u;
    return a >= 1e9 ? f(a / 1e9, 'B') : a >= 1e6 ? f(a / 1e6, 'M') : a >= 1e3 ? f(a / 1e3, 'K') : s + cur + F.round(a, a < 10 ? 2 : 1);
  }

  class Chart {
    constructor(canvas) {
      this.cv = canvas; this.ctx = canvas.getContext('2d'); this.spec = null; this.from = null; this.to = null; this.k = 1; this.hover = -1; this.raf = 0; this.t0 = 0; this.dpr = 1; this.w = 0; this.h = 0;
      this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(canvas.parentElement);
      canvas.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); this.pointer(e.clientX - r.left, e.clientY - r.top); });
      canvas.addEventListener('pointerleave', () => { this.hover = -1; this.draw(); });
    }
    destroy() { this.ro.disconnect(); cancelAnimationFrame(this.raf); }
    resize() {
      const b = this.cv.parentElement.getBoundingClientRect(); if (!b.width) return;
      this.dpr = Math.min(2, root.devicePixelRatio || 1); this.w = b.width; this.h = b.height;
      this.cv.width = Math.round(b.width * this.dpr); this.cv.height = Math.round(b.height * this.dpr); this.draw();
    }
    set(spec) {
      const prev = this.to, same = prev && prev.length === spec.series.length && prev[0] && prev[0].length === spec.labels.length && this.spec && this.spec.kind === spec.kind;
      this.from = same ? this.current() : spec.series.map((s) => s.values.map(() => 0));
      this.spec = spec; this.to = spec.series.map((s) => s.values.map((v) => (typeof v === 'number' && isFinite(v) ? v : 0)));
      this.hover = -1; this.k = reduced() ? 1 : 0; this.t0 = 0;
      cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame((t) => this.tick(t));
    }
    current() { return this.to.map((s, i) => s.map((v, j) => { const f = this.from && this.from[i] ? this.from[i][j] || 0 : 0; return f + (v - f) * ease(this.k); })); }
    tick(t) {
      if (!this.t0) this.t0 = t; this.k = Math.min(1, (t - this.t0) / 520); this.draw();
      if (this.k < 1) this.raf = requestAnimationFrame((x) => this.tick(x));
    }
    layout() {
      const s = this.spec, ctx = this.ctx, horiz = s.kind === 'bar', n = s.labels.length;
      ctx.font = `11px ${T.font}`;
      const vals = this.shown(), all = vals.flat();
      let lo = Math.min(0, ...all), hi = Math.max(0, ...all);
      if (s.stacked) { lo = 0; hi = 0; for (let j = 0; j < n; j++) { let pos = 0, neg = 0; for (const sr of vals) { if (sr[j] >= 0) pos += sr[j]; else neg += sr[j]; } hi = Math.max(hi, pos); lo = Math.min(lo, neg); } }
      if ((s.kind === 'line') && all.length && Math.min(...all) > 0 && (Math.max(...all) - Math.min(...all)) < 0.6 * Math.max(...all)) { const mn = Math.min(...all), mx = Math.max(...all), pad = (mx - mn) * 0.15 || mx * 0.1; lo = mn - pad; hi = mx + pad; }
      const sc = niceScale(lo, hi, horiz ? 4 : 5);
      const axisW = Math.max(...[sc.lo, sc.hi].map((v) => ctx.measureText(compact(v, s.nf)).width)) + 10;
      const labW = horiz ? Math.min(132, Math.max(40, ...s.labels.map((l) => ctx.measureText(String(l)).width)) + 12) : 0;
      const pad = { l: horiz ? labW : axisW, r: 14, t: 12, b: horiz ? 22 : 26 };
      return { sc, pad, horiz, n, plot: { x: pad.l, y: pad.t, w: this.w - pad.l - pad.r, h: this.h - pad.t - pad.b } };
    }
    shown() { return this.to.map((s, i) => s.map((v, j) => { const f = this.from && this.from[i] ? this.from[i][j] || 0 : 0; return f + (v - f) * ease(this.k); })); }
    pointer(x, y) {
      if (!this.spec) return; const L = this.layout(), p = L.plot; let idx;
      if (L.horiz) idx = Math.floor((y - p.y) / (p.h / L.n)); else idx = this.spec.kind === 'line' || this.spec.kind === 'area' ? Math.round((x - p.x - (p.w / L.n) / 2) / (p.w / L.n)) : Math.floor((x - p.x) / (p.w / L.n));
      this.hover = idx >= 0 && idx < L.n && x >= p.x - 4 && x <= p.x + p.w + 4 && y >= p.y && y <= p.y + p.h ? idx : -1; this.draw();
    }
    draw() {
      const ctx = this.ctx; if (!this.spec || !this.w) return;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); ctx.clearRect(0, 0, this.w, this.h);
      const s = this.spec, L = this.layout(), { plot: p, sc, horiz, n } = L, vals = this.shown();
      if (!n || !s.series.length) { ctx.fillStyle = T.p.muted; ctx.font = `13px ${T.font}`; ctx.textAlign = 'center'; ctx.fillText('Nothing to plot yet', this.w / 2, this.h / 2); return; }
      const V = (v) => (horiz ? p.x + ((v - sc.lo) / (sc.hi - sc.lo)) * p.w : p.y + p.h - ((v - sc.lo) / (sc.hi - sc.lo)) * p.h);
      const band = (horiz ? p.h : p.w) / n;
      // value-axis grid + labels
      ctx.font = `11px ${T.font}`; ctx.lineWidth = 1;
      for (let v = sc.lo; v <= sc.hi + sc.step / 2; v += sc.step) {
        const q = Math.round(V(v)) + .5; ctx.strokeStyle = v === 0 ? T.p.muted : T.p.grid; ctx.globalAlpha = v === 0 ? .55 : 1; ctx.beginPath();
        if (horiz) { ctx.moveTo(q, p.y); ctx.lineTo(q, p.y + p.h); } else { ctx.moveTo(p.x, q); ctx.lineTo(p.x + p.w, q); } ctx.stroke(); ctx.globalAlpha = 1;
        ctx.fillStyle = T.p.muted; ctx.textAlign = horiz ? 'center' : 'right'; ctx.textBaseline = horiz ? 'top' : 'middle';
        if (horiz) ctx.fillText(compact(v, s.nf), q, p.y + p.h + 6); else ctx.fillText(compact(v, s.nf), p.x - 7, q);
      }
      // category labels
      ctx.fillStyle = T.p.ink2; ctx.textBaseline = 'middle';
      const maxLab = horiz ? p.x - 10 : band - 4, stepLab = !horiz ? Math.max(1, Math.ceil(26 / band)) : Math.max(1, Math.ceil(13 / band));
      for (let j = 0; j < n; j += stepLab) {
        const lab = this.fit(String(s.labels[j]), horiz ? maxLab : Math.max(maxLab * stepLab, 36)), c = (horiz ? p.y : p.x) + band * (j + .5);
        ctx.globalAlpha = this.hover === j ? 1 : .86; ctx.font = (this.hover === j ? '600 ' : '') + `11px ${T.font}`;
        if (horiz) { ctx.textAlign = 'right'; ctx.fillText(lab, p.x - 8, c); } else { ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillText(lab, c, p.y + p.h + 8); ctx.textBaseline = 'middle'; }
      }
      ctx.globalAlpha = 1;
      const ns = vals.length;
      if (s.kind === 'column' || s.kind === 'bar') {
        const inner = band * (s.stacked || ns === 1 ? .62 : .74), bw = s.stacked ? inner : inner / ns;
        const pos = new Array(n).fill(0), neg = new Array(n).fill(0);
        for (let i = 0; i < ns; i++) for (let j = 0; j < n; j++) {
          const v = vals[i][j]; let a, b;
          if (s.stacked) { if (v >= 0) { a = pos[j]; pos[j] += v; b = pos[j]; } else { a = neg[j]; neg[j] += v; b = neg[j]; } } else { a = 0; b = v; }
          const c = (horiz ? p.y : p.x) + band * j + (band - inner) / 2 + (s.stacked ? 0 : bw * i);
          const u1 = V(a), u2 = V(b); ctx.fillStyle = T.series(i); ctx.globalAlpha = this.hover >= 0 && this.hover !== j ? .45 : 1;
          const rr = Math.min(3, bw / 2);
          const cap = s.stacked && i < ns - 1 ? 0 : rr;
          if (horiz) this.rrect(Math.min(u1, u2), c, Math.abs(u2 - u1), bw - (s.stacked ? 0 : 1), cap, false); else this.rrect(c, Math.min(u1, u2), bw - (s.stacked ? 0 : 1), Math.abs(u2 - u1), cap, true);
        }
        ctx.globalAlpha = 1;
      } else {
        const X = (j) => p.x + band * (j + .5);
        for (let i = 0; i < ns; i++) {
          const col = T.series(i); ctx.beginPath();
          vals[i].forEach((v, j) => (j ? ctx.lineTo(X(j), V(v)) : ctx.moveTo(X(j), V(v))));
          if (s.kind === 'area' || ns === 1) {
            ctx.save(); ctx.lineTo(X(n - 1), V(Math.max(sc.lo, 0))); ctx.lineTo(X(0), V(Math.max(sc.lo, 0))); ctx.closePath();
            const g = ctx.createLinearGradient(0, p.y, 0, p.y + p.h); g.addColorStop(0, T.rgba(col, s.kind === 'area' ? .3 : .22)); g.addColorStop(1, T.rgba(col, 0)); ctx.fillStyle = g; ctx.fill(); ctx.restore(); ctx.beginPath();
            vals[i].forEach((v, j) => (j ? ctx.lineTo(X(j), V(v)) : ctx.moveTo(X(j), V(v))));
          }
          ctx.strokeStyle = col; ctx.lineWidth = 2.2; ctx.lineJoin = 'round'; ctx.stroke();
          if (n <= 40) { ctx.fillStyle = T.p.cell; for (let j = 0; j < n; j++) { ctx.beginPath(); ctx.arc(X(j), V(vals[i][j]), this.hover === j ? 4.5 : 2.8, 0, 7); ctx.fill(); ctx.stroke(); } }
        }
        ctx.lineWidth = 1;
      }
      if (this.hover >= 0) this.tooltip(L, V, band);
    }
    fit(text, w) { const ctx = this.ctx; if (ctx.measureText(text).width <= w) return text; let t = text; while (t.length > 1 && ctx.measureText(t + '…').width > w) t = t.slice(0, -1); return t + '…'; }
    rrect(x, y, w, h, r2, vertical) {
      const ctx = this.ctx; if (w <= 0 || h <= 0) return;
      ctx.beginPath();
      if (vertical) { ctx.moveTo(x, y + h); ctx.lineTo(x, y + r2); ctx.quadraticCurveTo(x, y, x + r2, y); ctx.lineTo(x + w - r2, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r2); ctx.lineTo(x + w, y + h); }
      else { ctx.moveTo(x, y); ctx.lineTo(x + w - r2, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r2); ctx.lineTo(x + w, y + h - r2); ctx.quadraticCurveTo(x + w, y + h, x + w - r2, y + h); ctx.lineTo(x, y + h); }
      ctx.closePath(); ctx.fill();
    }
    tooltip(L, V, band) {
      const ctx = this.ctx, s = this.spec, j = this.hover, p = L.plot, rows = s.series.map((sr, i) => [sr.name, (s.format || ((v) => F.format(v, s.nf)))(this.to[i][j]), T.series(i)]);
      ctx.font = `12px ${T.font}`; const head = String(s.labels[j]);
      const w = Math.max(ctx.measureText(head).width, ...rows.map((r) => ctx.measureText(r[0] + '  ' + r[1]).width + 16)) + 20, h = 14 + 18 * (rows.length + 1);
      let x = L.horiz ? p.x + p.w * .5 : p.x + band * (j + .5) + 14, y = L.horiz ? p.y + band * (j + .5) + 12 : p.y + 6;
      if (x + w > this.w - 6) x = (L.horiz ? this.w - w - 6 : p.x + band * (j + .5) - w - 14); if (x < 6) x = 6; if (y + h > this.h - 6) y = this.h - h - 6;
      ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.25)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 4; ctx.fillStyle = T.p.ink; ctx.beginPath(); ctx.roundRect(x, y, w, h, 9); ctx.fill(); ctx.restore();
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = T.p.panel; ctx.font = `600 12px ${T.font}`; ctx.fillText(head, x + 10, y + 16);
      ctx.font = `12px ${T.font}`;
      rows.forEach((r, i) => { const yy = y + 16 + 18 * (i + 1); ctx.fillStyle = r[2]; ctx.fillRect(x + 10, yy - 4, 8, 8); ctx.fillStyle = T.p.panel; ctx.globalAlpha = .75; ctx.fillText(r[0], x + 24, yy); ctx.globalAlpha = 1; ctx.textAlign = 'right'; ctx.font = `600 12px ${T.font}`; ctx.fillText(r[1], x + w - 10, yy); ctx.textAlign = 'left'; ctx.font = `12px ${T.font}`; });
    }
  }
  G.Chart = Chart; G.chartCompact = compact;
})(window);
