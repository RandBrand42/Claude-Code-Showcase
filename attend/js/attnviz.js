/* ATTEND - attnviz.js : the attention visualiser (a grid of every head, one large matrix with hover, arcs between tokens) and the
 * embedding scatter plot. Canvas only; colours come from CSS custom properties. */
(function (g) {
  'use strict';
  const A = g.Attend = g.Attend || {}, C = A.charts, css = C.css;

  const glyph = (t, max) => { let s = String(t).replace(/\n/g, '↵').replace(/\t/g, '⇥').replace(/\r/g, '␍'); s = s.replace(/^ +/, (m) => '·'.repeat(Math.min(2, m.length))).replace(/ /g, '·'); if (max && s.length > max) s = s.slice(0, max - 1) + '…'; return s; };
  const hex = (h) => { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map((c) => c + c).join(''); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; };
  /** 256-entry colour ramp through three theme colours; attention weights are shown with a square-root-ish gamma so faint structure is visible. */
  function lut() {
    const a = hex(css('--hm0')), b = hex(css('--hm1')), c = hex(css('--hm2')), out = new Uint8ClampedArray(256 * 3);
    for (let i = 0; i < 256; i++) { const t = i / 255, u = t < 0.5 ? t / 0.5 : (t - 0.5) / 0.5, p = t < 0.5 ? a : b, q = t < 0.5 ? b : c; for (let k = 0; k < 3; k++) out[i * 3 + k] = p[k] + (q[k] - p[k]) * u; }
    return out;
  }
  const GAMMA = 0.55;
  const SHORT = { 'previous-token': 'prev', 'induction-like': 'induct', 'first-token sink': 'first', 'self': 'self', 'local window': 'local', 'same-token': 'same', 'broad / averaging': 'broad', 'mixed': 'mixed' };

  class AttnView {
    constructor(o) {
      this.grid = o.grid; this.big = o.big; this.arcs = o.arcs; this.tip = o.tip; this.onSelect = o.onSelect || (() => {});
      this.d = null; this.sel = { l: 0, h: 0 }; this.hoverQ = -1; this.pinQ = -1; this.hoverK = -1; this.bitmaps = []; this.layout = null; this.big_ = null; this.lutv = null;
      this.grid.addEventListener('click', (e) => { const p = this.cellAt(e); if (p) this.select(p.l, p.h, true); });
      this.grid.addEventListener('mousemove', (e) => { this.grid.style.cursor = this.cellAt(e) ? 'pointer' : 'default'; });
      this.big.addEventListener('mousemove', (e) => this.bigMove(e)); this.big.addEventListener('mouseleave', () => { this.hoverQ = -1; this.hoverK = -1; this.tip.hidden = true; this.drawBig(); this.drawArcs(); });
      this.big.addEventListener('click', (e) => { const p = this.bigCell(e); if (p) { this.pinQ = this.pinQ === p.q ? -1 : p.q; this.drawArcs(); this.drawBig(); } });
      if (window.ResizeObserver) { new ResizeObserver(() => this.draw()).observe(this.grid.parentElement); new ResizeObserver(() => this.draw()).observe(this.big.closest('.bigcol') || this.big.parentElement); }
    }
    setData(d, labels) { this.d = d; this.labels = labels || null; if (this.sel.l >= d.L) this.sel.l = 0; if (this.sel.h >= d.H) this.sel.h = 0; if (this.hoverQ >= d.T) this.hoverQ = -1; if (this.pinQ >= d.T) this.pinQ = -1; this.lutv = null; this.buildBitmaps(); this.draw(); }
    setLabels(labels) { this.labels = labels; this.draw(); }
    select(l, h, user) { this.sel = { l, h }; this.draw(); this.onSelect(l, h, user); }
    move(dl, dh) { if (!this.d) return; const { L, H } = this.d; let l = this.sel.l, h = this.sel.h + dh; if (h < 0) { h = H - 1; l = (l + L - 1) % L; } else if (h >= H) { h = 0; l = (l + 1) % L; } l = ((l + dl) % L + L) % L; this.select(l, h, true); }
    attn(l, h) { const d = this.d, T = d.T; return d.probs[l].subarray((h * T) * T, (h * T + T) * T); }
    buildBitmaps() {
      const d = this.d; if (!d) return; this.lutv = lut(); this.bitmaps = [];
      for (let l = 0; l < d.L; l++) { const row = []; for (let h = 0; h < d.H; h++) row.push(this.bitmap(this.attn(l, h), d.T)); this.bitmaps.push(row); }
    }
    bitmap(A_, T) {
      const cv = document.createElement('canvas'); cv.width = T; cv.height = T; const x = cv.getContext('2d'), im = x.createImageData(T, T), L = this.lutv, m = hex(css('--mask'));
      for (let i = 0; i < T; i++) for (let j = 0; j < T; j++) {
        const o = (i * T + j) * 4;
        if (j > i) { im.data[o] = m[0]; im.data[o + 1] = m[1]; im.data[o + 2] = m[2]; im.data[o + 3] = 255; continue; }
        const v = Math.min(255, Math.round(Math.pow(Math.min(1, A_[i * T + j]), GAMMA) * 255));
        im.data[o] = L[v * 3]; im.data[o + 1] = L[v * 3 + 1]; im.data[o + 2] = L[v * 3 + 2]; im.data[o + 3] = 255;
      }
      x.putImageData(im, 0, 0); return cv;
    }
    refreshTheme() { if (this.d) { this.buildBitmaps(); this.draw(); } }
    draw() { this.drawGrid(); this.drawBig(); this.drawArcs(); }

    // ---- grid of every head
    drawGrid() {
      const d = this.d, cv = this.grid; if (!d) { const f = C.fit(cv, 60); return; }
      const W = Math.max(120, cv.parentElement.clientWidth), padL = 24, gap = 6, cell = Math.max(26, Math.min(86, Math.floor((W - padL - gap * (d.H - 1)) / d.H)));
      const Hh = d.L * (cell + gap) + 2; cv.style.height = Hh + 'px'; cv.style.width = '100%';
      const { ctx } = C.fit(cv, Hh); const dim = css('--dim'), acc = css('--accent'), line = css('--line2');
      this.layout = { padL, gap, cell };
      ctx.imageSmoothingEnabled = false; ctx.font = '600 10.5px ' + C.MONO; ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
      for (let l = 0; l < d.L; l++) {
        ctx.fillStyle = dim; ctx.fillText('L' + l, padL - 6, l * (cell + gap) + cell / 2);
        for (let h = 0; h < d.H; h++) {
          const x = padL + h * (cell + gap), y = l * (cell + gap); ctx.drawImage(this.bitmaps[l][h], x, y, cell, cell);
          const on = this.sel.l === l && this.sel.h === h; ctx.lineWidth = on ? 2.5 : 1; ctx.strokeStyle = on ? acc : line; ctx.strokeRect(x + .5, y + .5, cell - 1, cell - 1);
          const lab = this.labels && this.labels[l] && this.labels[l][h]; if (lab && cell >= 44) { const t = SHORT[lab.label] || lab.label; ctx.font = '600 9.5px ' + C.MONO; const tw = ctx.measureText(t).width + 8; ctx.fillStyle = css('--tagbg'); ctx.fillRect(x + 3, y + 3, tw, 14); ctx.fillStyle = css('--tagfg'); ctx.textAlign = 'left'; ctx.fillText(t, x + 7, y + 10.5); ctx.textAlign = 'right'; }
        }
      }
    }
    cellAt(e) {
      if (!this.d || !this.layout) return null; const r = this.grid.getBoundingClientRect(), x = e.clientX - r.left - this.layout.padL, y = e.clientY - r.top, s = this.layout.cell + this.layout.gap;
      const h = Math.floor(x / s), l = Math.floor(y / s); if (x < 0 || h < 0 || h >= this.d.H || l < 0 || l >= this.d.L) return null; if (x - h * s > this.layout.cell || y - l * s > this.layout.cell) return null; return { l, h };
    }

    // ---- the big matrix
    geom() {
      const d = this.d, cv = this.big, col = cv.closest('.bigcol') || cv.parentElement, stacked = getComputedStyle(col.querySelector('.bigrow') || col).flexDirection === 'column', avail = stacked ? Math.max(170, Math.min(col.clientWidth, 360)) : Math.max(170, Math.min(col.clientWidth - 160, 276)), lab = 26, size = avail;
      return { size, lab, n: size - lab, T: d.T, cs: (size - lab) / d.T };
    }
    drawBig() {
      const d = this.d, cv = this.big; if (!d) return; const G = this.geom(); cv.style.width = G.size + 'px'; cv.style.height = G.size + 'px';
      const { ctx } = C.fit(cv, G.size); this.big_ = G; const dim = css('--dim'), acc = css('--accent'), tx = css('--text');
      ctx.imageSmoothingEnabled = false; ctx.drawImage(this.bitmaps[this.sel.l][this.sel.h], G.lab, G.lab, G.n, G.n);
      ctx.strokeStyle = css('--line2'); ctx.lineWidth = 1; ctx.strokeRect(G.lab + .5, G.lab + .5, G.n - 1, G.n - 1);
      const every = Math.max(1, Math.ceil(11 / G.cs)); ctx.font = '600 ' + Math.max(8, Math.min(11, G.cs * 0.9)) + 'px ' + C.MONO; ctx.fillStyle = dim;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (let i = 0; i < d.T; i += every) { const t = glyph(d.tokens[i], 1); ctx.fillStyle = (i === this.hoverQ || i === this.pinQ) ? tx : (i === this.hoverK ? acc : dim); ctx.fillText(t, G.lab + (i + .5) * G.cs, G.lab - 9); ctx.fillText(t, G.lab - 11, G.lab + (i + .5) * G.cs); }
      ctx.textAlign = 'left'; ctx.font = '600 9px ' + C.MONO; ctx.fillStyle = dim; ctx.save(); ctx.translate(2, G.lab - 2); ctx.restore();
      const q = this.hoverQ >= 0 ? this.hoverQ : this.pinQ;
      if (q >= 0) { ctx.strokeStyle = acc; ctx.lineWidth = 1.6; ctx.strokeRect(G.lab + .5, G.lab + q * G.cs + .5, G.n - 1, Math.max(1, G.cs - 1)); }
      if (this.hoverK >= 0 && this.hoverQ >= 0) { ctx.strokeStyle = tx; ctx.lineWidth = 1.6; ctx.strokeRect(G.lab + this.hoverK * G.cs + .5, G.lab + this.hoverQ * G.cs + .5, Math.max(1, G.cs - 1), Math.max(1, G.cs - 1)); }
    }
    bigCell(e) {
      if (!this.d || !this.big_) return null; const G = this.big_, r = this.big.getBoundingClientRect(), x = e.clientX - r.left - G.lab, y = e.clientY - r.top - G.lab;
      if (x < 0 || y < 0 || x >= G.n || y >= G.n) return null; return { q: Math.floor(y / G.cs), k: Math.floor(x / G.cs) };
    }
    bigMove(e) {
      const p = this.bigCell(e); if (!p) { if (this.hoverQ !== -1) { this.hoverQ = -1; this.hoverK = -1; this.tip.hidden = true; this.drawBig(); this.drawArcs(); } return; }
      const d = this.d, w = this.attn(this.sel.l, this.sel.h)[p.q * d.T + p.k]; this.hoverQ = p.q; this.hoverK = p.k; this.drawBig(); this.drawArcs();
      if (p.k > p.q) { this.tip.innerHTML = '<b>masked</b><span>a token cannot look at the future</span>'; } else this.tip.innerHTML = '<b>' + esc(glyph(d.tokens[p.q])) + ' &rarr; ' + esc(glyph(d.tokens[p.k])) + '</b><span>position ' + p.q + ' attends to ' + p.k + ': <em>' + (w * 100).toFixed(1) + '%</em></span>';
      this.tip.hidden = false; const box = this.big.parentElement.getBoundingClientRect(), r = this.big.getBoundingClientRect(), tw = this.tip.offsetWidth;
      this.tip.style.left = Math.max(4, Math.min(box.width - tw - 4, e.clientX - box.left + 14)) + 'px'; this.tip.style.top = Math.max(4, e.clientY - box.top - 8 - this.tip.offsetHeight) + 'px';
    }

    // ---- arcs
    drawArcs() {
      const d = this.d, cv = this.arcs; if (!d) return; const Hh = 112; cv.style.height = Hh + 'px'; cv.style.width = '100%'; const { ctx, w, h } = C.fit(cv, Hh);
      const acc = css('--accent'), dim = css('--dim'), tx = css('--text'), T = d.T, q = this.hoverQ >= 0 ? this.hoverQ : (this.pinQ >= 0 ? this.pinQ : T - 1);
      const padX = 10, step = (w - 2 * padX) / T, base = h - 28, X = (i) => padX + (i + .5) * step, A_ = this.attn(this.sel.l, this.sel.h);
      ctx.lineCap = 'round';
      for (let j = q; j >= 0; j--) {
        const wt = A_[q * T + j]; if (wt < 0.025) continue; const s = Math.sqrt(wt);
        ctx.strokeStyle = acc; ctx.globalAlpha = 0.18 + 0.82 * s; ctx.lineWidth = 1 + 6 * s;
        if (j === q) { ctx.beginPath(); ctx.arc(X(q), base - 9, 8, 0, 6.2832); ctx.stroke(); } else { const x1 = X(q), x2 = X(j), top = Math.min(base - 14, (Math.abs(x1 - x2)) * 0.5 + 8); ctx.beginPath(); ctx.moveTo(x1, base); ctx.quadraticCurveTo((x1 + x2) / 2, base - top * 2, x2, base); ctx.stroke(); }
        ctx.globalAlpha = 1;
      }
      ctx.globalAlpha = 1; const showAll = step >= 9, every = showAll ? 1 : Math.max(1, Math.ceil(9 / Math.max(step, 0.5))); ctx.font = '600 ' + Math.max(9, Math.min(12, step * 0.9)) + 'px ' + C.MONO; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (let i = 0; i < T; i += every) {
        const wt = i <= q ? A_[q * T + i] : 0;
        if (i === q) { ctx.fillStyle = acc; const tw = Math.max(14, step - 2); ctx.beginPath(); (ctx.roundRect ? ctx.roundRect(X(i) - tw / 2, base + 5, tw, 18, 5) : ctx.rect(X(i) - tw / 2, base + 5, tw, 18)); ctx.fill(); ctx.fillStyle = css('--accent-ink'); }
        else ctx.fillStyle = wt > 0.05 ? tx : dim;
        ctx.fillText(glyph(d.tokens[i], 1), X(i), base + 14);
        if (wt > 0.05 && i !== q) { ctx.fillStyle = acc; ctx.fillRect(X(i) - 1.5, base + 24, 3, 3); }
      }
      let best = -1, bw = 0; for (let j = 0; j <= q; j++) if (A_[q * T + j] > bw) { bw = A_[q * T + j]; best = j; }
      const hint = document.getElementById('arcHint'); if (hint) hint.textContent = 'query ' + glyph(d.tokens[q]) + ' at position ' + q + (best >= 0 ? ', most weight on ' + glyph(d.tokens[best]) + ' (' + Math.round(bw * 100) + '%)' : '') + (this.pinQ >= 0 ? ' - pinned, click the row again to release' : ' - hover or click a row');
    }
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------------------------------------------------------------------------------------------------------------- embeddings scatter
  const CLASS_COL = { digit: '--c0', letter: '--c1', upper: '--c2', space: '--c3', open: '--c4', close: '--c5', operator: '--c6', punct: '--c7', word: '--c8', other: '--c9' };
  class Scatter {
    constructor(canvas, tip) { this.cv = canvas; this.tip = tip; this.d = null; this.mode = 'class'; this.hov = -1; this.off = {}; this.pts = [];
      canvas.addEventListener('mousemove', (e) => { const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; let b = -1, bd = 14 * 14; for (const p of this.pts) { const d2 = (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y); if (d2 < bd) { bd = d2; b = p.i; } } if (b !== this.hov) { this.hov = b; this.draw(); } if (b >= 0) { const d = this.d; this.tip.hidden = false; this.tip.innerHTML = '<b>' + esc(glyph(d.tokens[b])) + '</b><span>' + d.classes[b] + ', seen ' + d.counts[b] + ' times</span>'; const bx = canvas.parentElement.getBoundingClientRect(); this.tip.style.left = Math.min(bx.width - this.tip.offsetWidth - 4, Math.max(4, e.clientX - bx.left + 12)) + 'px'; this.tip.style.top = Math.max(4, e.clientY - bx.top - 40) + 'px'; } else this.tip.hidden = true; });
      canvas.addEventListener('mouseleave', () => { this.hov = -1; this.tip.hidden = true; this.draw(); });
      if (window.ResizeObserver) new ResizeObserver(() => this.draw()).observe(canvas.parentElement); }
    setData(d) { this.d = d; this.draw(); }
    setMode(m) { this.mode = m; this.draw(); }
    toggleClass(c) { this.off[c] = !this.off[c]; this.draw(); }
    draw() {
      const cv = this.cv, box = cv.parentElement, hgt = Math.max(210, Math.min(330, Math.round(box.clientWidth * 0.42))); cv.style.height = hgt + 'px'; cv.style.width = '100%';
      const { ctx, w, h } = C.fit(cv, hgt), d = this.d; this.pts = []; if (!d) return;
      const N = d.tokens.length, xy = d.xy; let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let i = 0; i < N; i++) { if (!d.counts[i]) continue; x0 = Math.min(x0, xy[2 * i]); x1 = Math.max(x1, xy[2 * i]); y0 = Math.min(y0, xy[2 * i + 1]); y1 = Math.max(y1, xy[2 * i + 1]); }
      if (!isFinite(x0)) return; const pad = 26, sx = (w - 2 * pad) / ((x1 - x0) || 1), sy = (h - 2 * pad) / ((y1 - y0) || 1), s = Math.min(sx, sy), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      const X = (v) => w / 2 + (v - cx) * s, Y = (v) => h / 2 - (v - cy) * s, grid = css('--grid'), dim = css('--dim'), tx = css('--text');
      ctx.strokeStyle = grid; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(pad, h / 2 + .5); ctx.lineTo(w - pad, h / 2 + .5); ctx.moveTo(w / 2 + .5, pad); ctx.lineTo(w / 2 + .5, h - pad); ctx.stroke();
      ctx.font = '10.5px ' + C.MONO; ctx.fillStyle = dim; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText('PC1 ' + (d.explained[0] * 100).toFixed(0) + '%', w - pad - 52, h - pad + 8 - 4 > h - 14 ? h - 16 : h - pad + 2); ctx.save(); ctx.translate(10, pad + 40); ctx.rotate(-Math.PI / 2); ctx.fillText('PC2 ' + (d.explained[1] * 100).toFixed(0) + '%', 0, -2); ctx.restore();
      let maxc = 1; for (let i = 0; i < N; i++) maxc = Math.max(maxc, d.counts[i]);
      const order = []; for (let i = 0; i < N; i++) if (d.counts[i] > 0 && !this.off[d.classes[i]]) order.push(i); order.sort((a, b) => d.counts[a] - d.counts[b]);
      const hm0 = hex(css('--hm1')), hm1 = hex(css('--hm2'));
      for (const i of order) {
        const x = X(xy[2 * i]), y = Y(xy[2 * i + 1]), r = 3.5 + 6 * Math.sqrt(d.counts[i] / maxc); this.pts.push({ i, x, y });
        let col; if (this.mode === 'class') col = css(CLASS_COL[d.classes[i]] || '--c9'); else { const t = Math.log(1 + d.counts[i]) / Math.log(1 + maxc); col = 'rgb(' + Math.round(hm0[0] + (hm1[0] - hm0[0]) * t) + ',' + Math.round(hm0[1] + (hm1[1] - hm0[1]) * t) + ',' + Math.round(hm0[2] + (hm1[2] - hm0[2]) * t) + ')'; }
        ctx.globalAlpha = i === this.hov ? 1 : 0.82; ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y, i === this.hov ? r + 2 : r, 0, 6.2832); ctx.fill();
      }
      ctx.globalAlpha = 1; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = '600 11px ' + C.MONO; const boxes = [], lim = N > 100 ? 70 : 400, byFreq = order.slice().reverse().slice(0, lim);
      for (const i of byFreq) { const t = glyph(d.tokens[i], 8), x = X(xy[2 * i]), y = Y(xy[2 * i + 1]) - (6 + 5 * Math.sqrt(d.counts[i] / maxc)) - 5, tw = ctx.measureText(t).width + 2; let hit = false; for (const b of boxes) if (Math.abs(b[0] - x) < (b[2] + tw) / 2 && Math.abs(b[1] - y) < 12) { hit = true; break; } if (hit && i !== this.hov) continue; boxes.push([x, y, tw]); ctx.fillStyle = tx; ctx.globalAlpha = 0.9; ctx.fillText(t, x, y); }
      ctx.globalAlpha = 1;
    }
  }

  A.attnviz = { AttnView, Scatter, glyph, esc, lut, SHORT };
})(typeof self !== 'undefined' ? self : this);
