/* TERRA - charts.js : the 12-month climate chart and the mini Whittaker diagram, drawn on canvas. */
(function () {
  'use strict';
  const T = (window.Terra = window.Terra || {});
  const MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
  const INK = '#dfe6ee', DIM = '#7f8b9a', LINE = 'rgba(255,255,255,0.09)', WARM = '#f0b268', COOL = '#6fb6e6';
  const MONO = '10px "Cascadia Code","SF Mono",Consolas,monospace';

  function setup(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2), w = canvas.clientWidth || canvas.width, h = canvas.clientHeight || canvas.height;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); return { g, w, h };
  }
  const niceMax = (v) => { const steps = [50, 100, 150, 200, 300, 400, 600, 800, 1200]; for (const s of steps) if (v <= s) return s; return Math.ceil(v / 400) * 400; };

  /** bars = monthly rainfall (mm), line = monthly temperature (C). `t` in 0..1 animates the entrance. */
  T.drawClimate = function (canvas, tm, pm, t) {
    const { g, w, h } = setup(canvas); t = t === undefined ? 1 : t;
    const L = 30, R = 34, Tp = 18, Bt = 20, pw = w - L - R, ph = h - Tp - Bt;
    const tmin = Math.min(-5, Math.floor(Math.min(...tm) / 10) * 10), tmax = Math.max(30, Math.ceil(Math.max(...tm) / 10) * 10), pmax = niceMax(Math.max(...pm));
    const X = (i) => L + (pw / 12) * (i + 0.5), YT = (v) => Tp + ph - ((v - tmin) / (tmax - tmin)) * ph, YP = (v) => Tp + ph - (v / pmax) * ph;
    g.font = MONO; g.textBaseline = 'middle'; g.lineWidth = 1;
    for (let v = Math.ceil(tmin / 10) * 10; v <= tmax; v += 10) { const y = Math.round(YT(v)) + 0.5; g.strokeStyle = v === 0 ? 'rgba(255,255,255,0.22)' : LINE; g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke(); g.fillStyle = DIM; g.textAlign = 'right'; g.fillText(v + '', L - 5, y); }
    g.textAlign = 'left'; g.fillStyle = DIM; [0, 0.5, 1].forEach((f) => { g.fillText(Math.round(pmax * f) + '', w - R + 5, YP(pmax * f)); });
    const bw = Math.max(4, pw / 12 - 6);
    for (let i = 0; i < 12; i++) {
      const y = YP(pm[i] * t), x = X(i) - bw / 2, grad = g.createLinearGradient(0, y, 0, Tp + ph); grad.addColorStop(0, 'rgba(111,182,230,0.85)'); grad.addColorStop(1, 'rgba(111,182,230,0.18)');
      g.fillStyle = grad; g.beginPath(); g.roundRect ? g.roundRect(x, y, bw, Tp + ph - y, [2, 2, 0, 0]) : g.rect(x, y, bw, Tp + ph - y); g.fill();
      g.fillStyle = DIM; g.textAlign = 'center'; g.fillText(MONTHS[i], X(i), h - 8);
    }
    g.strokeStyle = WARM; g.lineWidth = 1.8; g.lineJoin = 'round'; g.beginPath();
    for (let i = 0; i < 12; i++) { const y = YT(tmin + (tm[i] - tmin) * t); i ? g.lineTo(X(i), y) : g.moveTo(X(i), y); } g.stroke();
    g.fillStyle = '#0b0f16'; g.strokeStyle = WARM; g.lineWidth = 1.5;
    for (let i = 0; i < 12; i++) { g.beginPath(); g.arc(X(i), YT(tmin + (tm[i] - tmin) * t), 2.4, 0, 6.283); g.fill(); g.stroke(); }
    g.fillStyle = WARM; g.textAlign = 'right'; g.fillText('°C', L - 5, 6); g.fillStyle = COOL; g.textAlign = 'left'; g.fillText('mm', w - R + 5, 6);
  };

  let whitCache = null;
  /** the biome table as a picture (rows = rainfall on a square-root scale, columns = temperature), with the sampled climate marked */
  T.drawWhittaker = function (canvas, temp, rain) {
    const { g, w, h } = setup(canvas), lut = T.biomeLUT(), W = lut.w, t0 = -20, t1 = 32, L = 26, Bt = 16, pw = w - L - 4, ph = h - Bt - 4;
    if (!whitCache) {
      const c = document.createElement('canvas'); c.width = W; c.height = W; const cg = c.getContext('2d'), id = cg.createImageData(W, W);
      for (let r = 0; r < W; r++) for (let q = 0; q < W; q++) { const b = lut.table[r * W + q], col = T.BIOME_COLORS[b][1], o = ((W - 1 - r) * W + q) * 4; id.data[o] = parseInt(col.slice(1, 3), 16); id.data[o + 1] = parseInt(col.slice(3, 5), 16); id.data[o + 2] = parseInt(col.slice(5, 7), 16); id.data[o + 3] = 255; }
      cg.putImageData(id, 0, 0); whitCache = c;
    }
    const sx = ((t0 + 40) / 80) * W, sw = ((t1 - t0) / 80) * W; g.imageSmoothingEnabled = false; g.globalAlpha = 0.62; g.drawImage(whitCache, sx, 0, sw, W, L, 4, pw, ph); g.globalAlpha = 1;
    g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 1; g.strokeRect(L + 0.5, 4.5, pw - 1, ph - 1);
    g.font = MONO; g.fillStyle = DIM; g.textBaseline = 'middle'; g.textAlign = 'right';
    [0, 1000, 2000, 4000].forEach((p) => { const y = 4 + ph - Math.sqrt(p / lut.pMax) * ph; g.fillText(p === 0 ? '0' : p / 1000 + 'k', L - 4, y); if (p) { g.strokeStyle = 'rgba(255,255,255,0.08)'; g.beginPath(); g.moveTo(L, Math.round(y) + 0.5); g.lineTo(L + pw, Math.round(y) + 0.5); g.stroke(); } });
    g.textAlign = 'center'; [-10, 0, 10, 20, 30].forEach((tt) => { const x = L + ((tt - t0) / (t1 - t0)) * pw; g.fillText(tt + '', x, h - 6); g.strokeStyle = 'rgba(255,255,255,0.08)'; g.beginPath(); g.moveTo(Math.round(x) + 0.5, 4); g.lineTo(Math.round(x) + 0.5, 4 + ph); g.stroke(); });
    const x = L + ((Math.max(t0, Math.min(t1, temp)) - t0) / (t1 - t0)) * pw, y = 4 + ph - Math.sqrt(Math.max(0, Math.min(rain, lut.pMax)) / lut.pMax) * ph;
    g.strokeStyle = 'rgba(255,255,255,0.55)'; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(x, 4); g.lineTo(x, 4 + ph); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#fff'; g.strokeStyle = '#0b0f16'; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 4.2, 0, 6.283); g.stroke(); g.fill();
  };
})();
