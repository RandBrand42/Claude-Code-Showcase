/* GRIDLINE - grid.js : the canvas grid view.
 *
 * Virtualisation  a native scroller (overflow:auto) holds an invisible spacer the size of the whole sheet; one sticky canvas the size of the viewport is
 *                 redrawn on scroll with only the visible rows/columns, so 100,000 rows cost the same as 40.
 * Frozen panes    scrolling cells are drawn at (RHW + colX[c] - scrollLeft, HH + r*RH - scrollTop); frozen ones ignore the scroll offset. The sheet is painted
 *                 in four quadrants (body, frozen rows, frozen columns, corner), each clipped, then the headers.
 * Cell look       number formats, [Red] negatives, data bars, colour scales, threshold rules and sparklines are all painted here from sheet.meta.cf. */
(function (root) {
  'use strict';
  const G = root.Gridline, T = G.theme, R = G.refs, F = G.fmt, V = G.values;
  const HH = 28, DEFAULT_W = 96, MIN_W = 36, PAD = 9;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const SIDE = { l: 'left', r: 'right', c: 'center' };

  class GridView {
    constructor(app, scroller, canvas, spacer) {
      this.app = app; this.sc = scroller; this.cv = canvas; this.sp = spacer; this.ctx = canvas.getContext('2d', { alpha: false });
      this.sheet = null; this.colX = new Float64Array(2); this.RH = 26; this.RHW = 52; this.W = 0; this.H = 0; this.dpr = 1;
      this.raf = 0; this.introT0 = 0; this.intro = 1; this.cfStats = new Map(); this.frame = { ms: 0, n: 0, avg: 0, max: 0 }; this.times = [];
      this.sc.addEventListener('scroll', () => { this.request(); if (this.onScroll) this.onScroll(); }, { passive: true });
      this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(this.sc);
    }

    /* ---------- sheet geometry ---------- */
    setSheet(sheet) {
      this.sheet = sheet; this.cfStats.clear(); this.rebuild();
    }
    rebuild() {
      const sh = this.sheet; if (!sh) return;
      this.ncols = Math.max(sh.cols, sh.maxCol + 3); this.nrows = Math.max(sh.rows, sh.maxRow + 25);
      this.RH = root.matchMedia && root.matchMedia('(max-width: 760px)').matches ? 32 : 26;
      this.RHW = Math.max(46, String(this.nrows).length * 8 + 26);
      const colX = new Float64Array(this.ncols + 1); for (let c = 0; c < this.ncols; c++) colX[c + 1] = colX[c] + (sh.colW[c] || DEFAULT_W);
      this.colX = colX; this.Fr = sh.meta.freeze.rows; this.fitFreeze();
      this.sp.style.width = this.RHW + colX[this.ncols] + 'px'; this.sp.style.height = HH + this.nrows * this.RH + 'px';
      this.request();
    }
    /** frozen columns may not take more than half the viewport (phones): unfreeze from the right until they fit */
    fitFreeze() { let fc = this.sheet.meta.freeze.cols; while (fc > 0 && this.W && this.RHW + this.colX[fc] > this.W * 0.5) fc--; this.Fc = fc; }
    colW(c) { return this.colX[c + 1] - this.colX[c]; }
    setColWidth(c, w) { this.sheet.colW[c] = clamp(Math.round(w), MIN_W, 520); this.rebuild(); }
    get fW() { return this.RHW + this.colX[this.Fc]; }
    get fH() { return HH + this.Fr * this.RH; }
    /** column index containing content-x (excluding the row header) */
    colAt(x) { const a = this.colX; let lo = 0, hi = this.ncols - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a[m] <= x) lo = m; else hi = m - 1; } return lo; }

    /** viewport rectangle of a cell, honouring frozen panes (null when scrolled out of view) */
    cellRect(r, c) {
      const sl = this.sc.scrollLeft, st = this.sc.scrollTop;
      const x = this.RHW + this.colX[c] - (c < this.Fc ? 0 : sl), y = HH + r * this.RH - (r < this.Fr ? 0 : st), w = this.colW(c);
      return { x, y, w, h: this.RH, visible: x + w > (c < this.Fc ? 0 : this.fW) && x < this.W && y + this.RH > (r < this.Fr ? 0 : this.fH) && y < this.H };
    }
    /** what lies under viewport point (px, py)? -> {type, r, c} */
    hit(px, py) {
      const sl = this.sc.scrollLeft, st = this.sc.scrollTop;
      if (px < this.RHW && py < HH) return { type: 'corner' };
      let c = -1, r = -1;
      if (px >= this.RHW) { c = px < this.fW ? this.colAt(px - this.RHW) : this.colAt(px - this.RHW + sl); if (c >= this.ncols) c = this.ncols - 1; }
      if (py >= HH) { r = py < this.fH ? Math.floor((py - HH) / this.RH) : Math.floor((py - HH + st) / this.RH); r = clamp(r, 0, this.nrows - 1); }
      if (py < HH) {
        const edge = (k) => this.RHW + this.colX[k] - (k < this.Fc ? 0 : sl);   // left edge of column k
        if (c > 0 && Math.abs(px - edge(c)) <= 4) return { type: 'colresize', c: c - 1 };
        if (Math.abs(px - edge(c + 1)) <= 4) return { type: 'colresize', c };
        return { type: 'colhdr', c };
      }
      if (px < this.RHW) return { type: 'rowhdr', r };
      return { type: 'cell', r, c };
    }
    /** scroll so that cell (r,c) is fully visible beside the frozen panes */
    reveal(r, c) {
      const sc = this.sc; let sl = sc.scrollLeft, st = sc.scrollTop; if (!this.W) return;
      if (c >= this.Fc) { const left = this.colX[c] - this.colX[this.Fc], right = this.RHW + this.colX[c + 1] - this.W; if (sl > left) sl = left; else if (sl < right) sl = right; }
      if (r >= this.Fr) { const top = (r - this.Fr) * this.RH, bot = HH + (r + 1) * this.RH - this.H; if (st > top) st = top; else if (st < bot) st = bot; }
      if (sl !== sc.scrollLeft) sc.scrollLeft = sl; if (st !== sc.scrollTop) sc.scrollTop = st;
    }

    resize() {
      const w = this.sc.clientWidth, h = this.sc.clientHeight; if (!w || !h) return;
      this.dpr = Math.min(2, root.devicePixelRatio || 1); this.W = w; this.H = h; if (this.sheet) this.fitFreeze();
      this.cv.style.width = w + 'px'; this.cv.style.height = h + 'px'; this.cv.width = Math.round(w * this.dpr); this.cv.height = Math.round(h * this.dpr);
      this.request(); if (this.onScroll) this.onScroll();
    }
    request() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }
    startIntro() { this.intro = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 0; this.introT0 = 0; this.request(); }

    /* ---------- conditional formatting ---------- */
    stat(rule) {
      const wb = this.app.wb, hit = this.cfStats.get(rule); if (hit && hit.ver === wb.version) return hit;
      const sh = this.sheet, g = rule.range; let lo = Infinity, hi = -Infinity;
      for (let c = g.c1; c <= g.c2; c++) { const col = sh.v[c]; if (!col) continue; for (let r = g.r1, e = Math.min(g.r2, col.length - 1); r <= e; r++) { const v = col[r]; if (typeof v === 'number') { if (v < lo) lo = v; if (v > hi) hi = v; } } }
      const s = { ver: wb.version, lo: lo === Infinity ? 0 : lo, hi: hi === -Infinity ? 1 : hi }; this.cfStats.set(rule, s); return s;
    }
    /** -> {bg, fg, bar:{p, color}} or null for a cell */
    cfFor(rules, r, c, v) {
      let out = null;
      for (const rule of rules) {
        const g = rule.range; if (r < g.r1 || r > g.r2 || c < g.c1 || c > g.c2) continue;
        if (rule.type === 'rule') {
          let ok = false; const x = rule.value;
          if (typeof x === 'string') { if (typeof v === 'string') { const a = v.toLowerCase(), b = x.toLowerCase(); ok = rule.op === '=' ? a === b : rule.op === '<>' ? a !== b : false; } }
          else if (typeof v === 'number') ok = rule.op === '>' ? v > x : rule.op === '<' ? v < x : rule.op === '>=' ? v >= x : rule.op === '<=' ? v <= x : rule.op === '=' ? v === x : rule.op === '<>' ? v !== x : false;
          if (ok) (out = out || {}), (out.bg = rule.bg), (out.fg = rule.fg);
        } else if (typeof v === 'number') {
          const s = this.stat(rule); out = out || {};
          if (rule.type === 'bar') { const span = s.hi - Math.min(0, s.lo) || 1; out.bar = { p: clamp((v - Math.min(0, s.lo)) / span, 0, 1), color: rule.color }; }
          else {
            const st = rule.stops, mid = rule.mid !== undefined ? rule.mid : (s.lo + s.hi) / 2; let a, b, t;
            if (v <= mid) { a = st[0]; b = st[1]; t = s.lo === mid ? 1 : (v - s.lo) / (mid - s.lo); } else { a = st[1]; b = st[2]; t = s.hi === mid ? 1 : (v - mid) / (s.hi - mid); }
            const cell = 'cell', ca = a === 'none' ? cell : a, cb = b === 'none' ? cell : b;
            out.scale = T.mix(ca, cb, clamp(t, 0, 1), a === 'none' && b === 'none' ? 0 : 0.34);
          }
        }
      }
      return out;
    }

    /* ---------- painting ---------- */
    draw() {
      const t0 = performance.now(), ctx = this.ctx, sh = this.sheet; if (!sh || !this.W) return;
      const app = this.app, P = T.p, W = this.W, H = this.H, sl = this.sc.scrollLeft, st = this.sc.scrollTop, RH = this.RH, RHW = this.RHW, Fr = this.Fr, Fc = this.Fc, fW = this.fW, fH = this.fH;
      if (this.intro < 1) { if (!this.introT0) this.introT0 = t0; this.intro = clamp((t0 - this.introT0) / 900, 0, 1); }
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); ctx.fillStyle = P.cell; ctx.fillRect(0, 0, W, H);
      const r0 = Fr + Math.floor(st / RH), r1 = Math.min(this.nrows - 1, r0 + Math.ceil((H - fH) / RH) + 1);
      const x0 = this.colX[Fc] + sl, c0 = this.colAt(x0), c1 = Math.min(this.ncols - 1, this.colAt(x0 + W - fW) + 1);
      const rules = sh.meta.cf;
      const sel = app.selectionRect(), refs = app.refHighlights ? app.refHighlights() : [], drag = app.dragPreview || null;
      ctx.textBaseline = 'middle';
      const quads = [
        { rows: [r0, r1], cols: [c0, c1], clip: [fW, fH, W - fW, H - fH], fr: false, fc: false },
        { rows: [0, Fr - 1], cols: [c0, c1], clip: [fW, HH, W - fW, fH - HH], fr: true, fc: false },
        { rows: [r0, r1], cols: [0, Fc - 1], clip: [RHW, fH, fW - RHW, H - fH], fr: false, fc: true },
        { rows: [0, Fr - 1], cols: [0, Fc - 1], clip: [RHW, HH, fW - RHW, fH - HH], fr: true, fc: true },
      ];
      for (const q of quads) {
        if (q.rows[1] < q.rows[0] || q.cols[1] < q.cols[0] || q.clip[2] <= 0 || q.clip[3] <= 0) continue;
        ctx.save(); ctx.beginPath(); ctx.rect(q.clip[0], q.clip[1], q.clip[2], q.clip[3]); ctx.clip();
        const X = (c) => RHW + this.colX[c] - (q.fc ? 0 : sl), Y = (r) => HH + r * RH - (q.fr ? 0 : st);
        // grid lines under the cells, so fills and overflowing text sit on top of them
        ctx.strokeStyle = P.grid; ctx.lineWidth = 1; ctx.beginPath();
        for (let r = q.rows[0]; r <= q.rows[1] + 1; r++) { const y = Math.round(Y(r)) - .5; ctx.moveTo(X(q.cols[0]), y); ctx.lineTo(X(q.cols[1] + 1), y); }
        for (let c = q.cols[0]; c <= q.cols[1] + 1; c++) { const x = Math.round(X(c)) - .5; ctx.moveTo(x, Y(q.rows[0])); ctx.lineTo(x, Y(q.rows[1] + 1)); }
        ctx.stroke();
        // cells
        for (let r = q.rows[0]; r <= q.rows[1]; r++) {
          const y = Y(r); let a = 1;
          if (this.intro < 1) { const i = r - r0; a = clamp(this.intro * 2.2 - i * 0.045, 0, 1); if (a <= 0) continue; ctx.globalAlpha = a; }
          for (let c = q.cols[0]; c <= q.cols[1]; c++) this.drawCell(r, c, X(c), y + (a < 1 ? (1 - a) * 8 : 0), this.colW(c), RH, rules);
          if (a < 1) ctx.globalAlpha = 1;
        }
        this.drawBorders(q, X, Y, rules);
        // overlays: reference highlights, selection, drag preview
        for (const h of refs) this.rangeBox(X, Y, h, T.p[h.color] || h.color, 2, .09, false);
        if (sel) this.drawSelection(X, Y, sel, q);
        if (drag) this.rangeBox(X, Y, drag, P.accent, 1.5, .06, true);
        if (app.copyBox && app.copyBox.sid === app.sid) this.rangeBox(X, Y, app.copyBox, P.accent, 1.5, 0, true);
        ctx.restore();
      }
      this.drawHeaders(sl, st, c0, c1, r0, r1, sel);
      // frozen-pane separators
      ctx.fillStyle = P.line; if (Fc) ctx.fillRect(Math.round(fW) - 1, HH, 1.5, H); if (Fr) ctx.fillRect(RHW, Math.round(fH) - 1, W, 1.5);
      if (sl > 0 && Fc) { const g = ctx.createLinearGradient(fW, 0, fW + 8, 0); g.addColorStop(0, 'rgba(0,0,0,.10)'); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = g; ctx.fillRect(fW, HH, 8, H); }
      if (st > 0 && Fr) { const g = ctx.createLinearGradient(0, fH, 0, fH + 8); g.addColorStop(0, 'rgba(0,0,0,.10)'); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = g; ctx.fillRect(RHW, fH, W, 8); }
      if (this.intro < 1) this.request();
      const ms = performance.now() - t0; this.frame.ms = ms; this.frame.n++; this.times.push(ms); if (this.times.length > 240) this.times.shift();
    }

    drawCell(r, c, x, y, w, h, rules) {
      const ctx = this.ctx, sh = this.sheet, P = T.p, col = sh.v[c]; let v = col === undefined ? undefined : col[r];
      const st = sh.style(r, c), cf = rules.length ? this.cfFor(rules, r, c, v) : null;
      let bg = null;
      if (st && st.bg) bg = T.rgba(st.bg, st.bg === 'head' ? 1 : .22); if (st && st.bg === 'head') bg = P.head;
      if (cf && cf.scale) bg = cf.scale; if (cf && cf.bg) bg = T.rgba(cf.bg, T.dark ? .22 : .14);
      if (bg) { ctx.fillStyle = bg; ctx.fillRect(x, y, w, h); }
      if (cf && cf.bar) { const bw = Math.max(2, (w - 6) * cf.bar.p), g = ctx.createLinearGradient(x + 3, 0, x + 3 + bw, 0); g.addColorStop(0, T.rgba(cf.bar.color, T.dark ? .10 : .07)); g.addColorStop(1, T.rgba(cf.bar.color, T.dark ? .40 : .28)); ctx.fillStyle = g; ctx.fillRect(x + 3, y + 6, bw, h - 12); }
      if (v === undefined || v === null) return;
      if (v instanceof V.Spark) { this.drawSpark(v, x, y, w, h); return; }
      let text, fg = st && st.fg ? T.color(st.fg) : P.ink, align = st && st.al ? SIDE[st.al] : null;
      if (v instanceof V.XlError) { text = v.code; fg = P.bad; align = align || 'center'; }
      else if (typeof v === 'number') { const f = F.formatEx(v, st && st.nf); text = f.text; if (f.color === 'red') fg = P.bad; else if (f.color === 'green') fg = P.good; else if (f.color === 'blue') fg = P.info; align = align || 'right'; }
      else if (typeof v === 'boolean') { text = v ? 'TRUE' : 'FALSE'; align = align || 'center'; }
      else { text = String(v); align = align || 'left'; }
      if (cf && cf.fg) fg = P[cf.fg] || fg;
      if (typeof v === 'number' && text.length * 7.4 > w - PAD) { ctx.font = `13px ${T.font}`; if (ctx.measureText(text).width > w - PAD) text = '#'.repeat(Math.max(1, Math.floor((w - PAD) / 8.2))); }   // too narrow for a number: ####
      if (st && st.b) ctx.font = `600 13px ${T.font}`; else ctx.font = (st && st.i ? 'italic ' : '') + `13px ${T.font}`;
      ctx.fillStyle = fg; ctx.textAlign = align;
      const tx = align === 'left' ? x + PAD : align === 'right' ? x + w - PAD : x + w / 2, ty = y + h / 2 + .5;
      if (text.length * 7.2 > w - PAD * 2 && ctx.measureText(text).width > w - PAD * 2) {
        let span = w; if (align === 'left') { const need = ctx.measureText(text).width + PAD * 2; for (let cc = c + 1; cc < this.ncols && span < need; cc++) { const nv = sh.get(r, cc); if (nv !== undefined && nv !== null && nv !== '') break; span += this.colW(cc); } }
        if (span > w) { ctx.fillStyle = P.cell; ctx.fillRect(x + w - 1, y, span - w, h - 1); ctx.fillStyle = fg; }
        ctx.save(); ctx.beginPath(); ctx.rect(x + 1, y, span - 2, h); ctx.clip(); ctx.fillText(text, tx, ty); ctx.restore();
      } else ctx.fillText(text, tx, ty);
    }
    drawBorders(q, X, Y) {
      const sh = this.sheet, ctx = this.ctx; if (!sh.styles.size && !sh.colStyle.length) return;
      ctx.strokeStyle = T.p.line; ctx.lineWidth = 1; ctx.beginPath();
      for (let r = q.rows[0]; r <= q.rows[1]; r++) for (let c = q.cols[0]; c <= q.cols[1]; c++) {
        const st = sh.style(r, c); if (!st || (!st.bt && !st.bb)) continue;
        const x = X(c), w = this.colW(c);
        if (st.bt) { const y = Math.round(Y(r)) + .5; ctx.moveTo(x, y); ctx.lineTo(x + w, y); }
        if (st.bb) { const y = Math.round(Y(r + 1)) - .5; ctx.moveTo(x, y); ctx.lineTo(x + w, y); }
      }
      ctx.stroke();
    }
    drawSpark(s, x, y, w, h) {
      const ctx = this.ctx, d = s.data; if (d.length < 1) return; const px = 9, py = 6, iw = w - px * 2, ih = h - py * 2;
      let lo = Math.min(...d), hi = Math.max(...d); if (s.kind === 'bar') lo = Math.min(0, lo); if (hi === lo) { hi = lo + 1; }
      const Xs = (i) => x + px + (d.length === 1 ? iw / 2 : (i / (d.length - 1)) * iw), Ys = (v) => y + py + ih - ((v - lo) / (hi - lo)) * ih;
      const up = d[d.length - 1] >= d[0], col = up ? T.p.good : T.p.bad;
      if (s.kind === 'bar') { const bw = Math.max(2, iw / d.length - 2), z = Ys(Math.max(lo, 0)); d.forEach((v, i) => { ctx.fillStyle = v < 0 ? T.p.bad : T.p.accent; const yy = Ys(v); ctx.fillRect(x + px + (iw / d.length) * i + 1, Math.min(yy, z), bw, Math.max(1.5, Math.abs(yy - z))); }); return; }
      if (s.kind === 'winloss') { const bw = Math.max(2, iw / d.length - 2); d.forEach((v, i) => { ctx.fillStyle = v >= 0 ? T.p.good : T.p.bad; ctx.fillRect(x + px + (iw / d.length) * i + 1, v >= 0 ? y + py : y + h / 2, bw, ih / 2 - 1); }); return; }
      ctx.beginPath(); d.forEach((v, i) => (i ? ctx.lineTo(Xs(i), Ys(v)) : ctx.moveTo(Xs(i), Ys(v))));
      ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.lineJoin = 'round'; ctx.stroke();
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(Xs(d.length - 1), Ys(d[d.length - 1]), 2.4, 0, 7); ctx.fill();
    }

    /** selection rectangle with accent border, tint and fill handle */
    drawSelection(X, Y, s, q) {
      const ctx = this.ctx, P = T.p; const x0 = X(s.c1), x1 = X(s.c2 + 1), y0 = Y(s.r1), y1 = Y(s.r2 + 1);
      if (x1 < q.clip[0] || x0 > q.clip[0] + q.clip[2] || y1 < q.clip[1] || y0 > q.clip[1] + q.clip[3]) return;
      const multi = s.r2 > s.r1 || s.c2 > s.c1;
      if (multi) { ctx.fillStyle = P.accent; ctx.globalAlpha = .1; ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.globalAlpha = 1; }
      // the active cell stays clear
      const ax = X(s.ac), ay = Y(s.ar), aw = this.colW(s.ac);
      if (multi && s.ar >= s.r1 && s.ar <= s.r2 && s.ac >= s.c1 && s.ac <= s.c2) { ctx.fillStyle = P.cell; ctx.fillRect(ax + 1, ay + 1, aw - 2, this.RH - 2); this.drawCell(s.ar, s.ac, ax, ay, aw, this.RH, this.sheet.meta.cf); }
      ctx.strokeStyle = P.accent; ctx.lineWidth = 2; ctx.strokeRect(Math.round(x0) + 1, Math.round(y0) + 1, Math.round(x1 - x0) - 2, Math.round(y1 - y0) - 2);
      if (multi) { ctx.lineWidth = 2; ctx.strokeStyle = P.accent; ctx.strokeRect(Math.round(ax) + 1.5, Math.round(ay) + 1.5, aw - 3, this.RH - 3); }
      if (!s.full && !this.app.isEditing()) { ctx.fillStyle = P.accent; ctx.fillRect(Math.round(x1) - 5, Math.round(y1) - 5, 8, 8); ctx.strokeStyle = P.cell; ctx.lineWidth = 1.5; ctx.strokeRect(Math.round(x1) - 5, Math.round(y1) - 5, 8, 8); }
    }
    rangeBox(X, Y, g, color, lw, tint, dashed) {
      const ctx = this.ctx, x0 = X(g.c1), x1 = X(g.c2 + 1), y0 = Y(g.r1), y1 = Y(g.r2 + 1);
      ctx.save(); ctx.fillStyle = color; ctx.globalAlpha = tint; ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.globalAlpha = 1;
      ctx.strokeStyle = color; ctx.lineWidth = lw; if (dashed) ctx.setLineDash([5, 4]); ctx.strokeRect(x0 + lw / 2, y0 + lw / 2, x1 - x0 - lw, y1 - y0 - lw); ctx.restore();
    }

    drawHeaders(sl, st, c0, c1, r0, r1, sel) {
      const ctx = this.ctx, P = T.p, W = this.W, H = this.H, RH = this.RH, RHW = this.RHW, Fc = this.Fc, Fr = this.Fr;
      ctx.font = `600 12px ${T.font}`; ctx.textAlign = 'center';
      const hot = (a, b, s1, s2) => s1 !== undefined && b >= s1 && a <= s2;
      // column header strip
      ctx.save(); ctx.beginPath(); ctx.rect(RHW, 0, W - RHW, HH); ctx.clip(); ctx.fillStyle = P.head; ctx.fillRect(RHW, 0, W, HH);
      const colHdr = (c) => {
        const x = RHW + this.colX[c] - (c < Fc ? 0 : sl), w = this.colW(c), on = sel && hot(c, c, sel.c1, sel.c2);
        if (on) { ctx.fillStyle = P['head-hot']; ctx.fillRect(x, 0, w, HH); ctx.fillStyle = P.accent; ctx.fillRect(x, HH - 2, w, 2); }
        ctx.fillStyle = on ? P.accent : P.muted; ctx.fillText(R.colName(c), x + w / 2, HH / 2 + .5);
        ctx.fillStyle = P.line; ctx.fillRect(Math.round(x + w) - 1, 0, 1, HH);
      };
      for (let c = c0; c <= c1; c++) colHdr(c);
      ctx.fillStyle = P.head; ctx.fillRect(RHW, 0, this.fW - RHW, HH); for (let c = 0; c < Fc; c++) colHdr(c);
      ctx.restore();
      // row header strip
      ctx.save(); ctx.beginPath(); ctx.rect(0, HH, RHW, H - HH); ctx.clip(); ctx.fillStyle = P.head; ctx.fillRect(0, HH, RHW, H);
      const rowHdr = (r) => {
        const y = HH + r * RH - (r < Fr ? 0 : st), on = sel && hot(r, r, sel.r1, sel.r2);
        if (on) { ctx.fillStyle = P['head-hot']; ctx.fillRect(0, y, RHW, RH); ctx.fillStyle = P.accent; ctx.fillRect(RHW - 2, y, 2, RH); }
        ctx.fillStyle = on ? P.accent : P.muted; ctx.fillText(String(r + 1), RHW / 2, y + RH / 2 + .5);
        ctx.fillStyle = P.line; ctx.fillRect(0, Math.round(y + RH) - 1, RHW, 1);
      };
      for (let r = r0; r <= r1; r++) rowHdr(r);
      ctx.fillStyle = P.head; ctx.fillRect(0, HH, RHW, this.fH - HH); for (let r = 0; r < Fr; r++) rowHdr(r);
      ctx.restore();
      ctx.fillStyle = P.head; ctx.fillRect(0, 0, RHW, HH); ctx.fillStyle = P.line; ctx.fillRect(RHW - 1, 0, 1, H); ctx.fillRect(0, HH - 1, W, 1);
      // select-all corner glyph
      ctx.fillStyle = P.muted; ctx.globalAlpha = .55; ctx.beginPath(); ctx.moveTo(RHW - 8, HH - 16); ctx.lineTo(RHW - 8, HH - 8); ctx.lineTo(RHW - 16, HH - 8); ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
    }

    /** fit a column to its content (header + first 600 rows) */
    fitColumn(c) {
      const sh = this.sheet, ctx = this.ctx; ctx.font = `13px ${T.font}`; let w = 0;
      const col = sh.v[c] || [];
      for (let r = 0, e = Math.min(col.length - 1, 600); r <= e; r++) {
        const v = col[r]; if (v === undefined || v === null || v instanceof V.Spark) continue; const st = sh.style(r, c);
        const text = typeof v === 'number' ? F.format(v, st && st.nf) : v instanceof V.XlError ? v.code : String(v); w = Math.max(w, ctx.measureText(text).width);
      }
      this.setColWidth(c, Math.max(MIN_W, w + PAD * 2 + 6));
    }
    stats() { const t = this.times; if (!t.length) return { avg: 0, max: 0, n: 0 }; const s = [...t].sort((a, b) => a - b); return { avg: t.reduce((a, b) => a + b, 0) / t.length, p95: s[Math.floor(s.length * .95)], max: s[s.length - 1], n: t.length }; }
  }
  G.GridView = GridView; G.GRID = { HH, DEFAULT_W };
})(window);
