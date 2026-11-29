/* KERNEL - graph.js : the live heap graph. A hand-rolled force-directed layout (repulsion, edge springs, a left-to-right flow bias so lists read as lists,
 * rectangle collision) drawn on a canvas as little cards. New objects pulse in, objects that vanish fade out as red ghosts, and during a collection the
 * cards are coloured by tri-colour state (white = not reached, amber = discovered, teal = scanned). Pan with a drag, zoom with the wheel, drag cards to
 * pin them. Frames are only drawn while something is moving. */
(function () {
  'use strict';

  const TYPE = {
    array: { c: '#35f2c2', n: 'array' }, object: { c: '#ffb547', n: 'object' }, closure: { c: '#a99cff', n: 'closure' },
    cell: { c: '#5cc8ff', n: 'cell' }, class: { c: '#ff7b93', n: 'class' }, bound: { c: '#8aa0ad', n: 'bound' },
  };
  const FONT = '10.5px "Cascadia Mono","Cascadia Code",Consolas,"SF Mono",monospace';
  const HFONT = '600 10px "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif';
  const HEAD = 19, ROW = 14.5;

  class HeapGraph {
    constructor(canvas, opts) {
      this.cv = canvas; this.ctx = canvas.getContext('2d'); this.opts = opts || {};
      this.nodes = new Map(); this.ghosts = []; this.edges = []; this.roots = [];
      this.view = { s: 1, tx: 0, ty: 0 }; this.autoFit = true; this.alpha = 1; this.running = false; this.animUntil = 0;
      this.hover = null; this.focusId = 0; this.drag = null; this.gc = null; this.reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      this.W = 300; this.H = 200; this.dpr = 1; this.pins = new Map();
      this.resize(); this.bind();
      if (window.ResizeObserver) new ResizeObserver(() => { this.resize(); this.kick(); }).observe(canvas.parentElement);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) this.kick(); });
    }

    resize() {
      const r = this.cv.parentElement.getBoundingClientRect();
      this.dpr = Math.min(2, window.devicePixelRatio || 1);
      this.W = Math.max(60, r.width); this.H = Math.max(60, r.height);
      this.cv.width = Math.round(this.W * this.dpr); this.cv.height = Math.round(this.H * this.dpr);
      this.cv.style.width = this.W + 'px'; this.cv.style.height = this.H + 'px';
    }

    // ---------------------------------------------------------------- data
    /** graph: {nodes, edges, roots} from vm.heapGraph(). Positions persist by object id. */
    setData(graph, now) {
      now = now || performance.now();
      const incoming = new Map();
      for (const e of graph.edges) if (!incoming.has(e.to)) incoming.set(e.to, e.from);
      const seen = new Set(); let changed = false;
      for (const n of graph.nodes) {
        seen.add(n.id);
        let o = this.nodes.get(n.id);
        if (!o) {
          o = { id: n.id, x: 0, y: 0, vx: 0, vy: 0, born: now, sig: '' };
          const par = this.nodes.get(incoming.get(n.id));
          if (par) { o.x = par.x + par.w / 2 + 70 + Math.random() * 20; o.y = par.y + (Math.random() - 0.5) * 70; }
          else { const c = this.centroid(); o.x = c.x + (Math.random() - 0.5) * 160; o.y = c.y + (Math.random() - 0.5) * 120; }
          this.nodes.set(n.id, o); changed = true;
          this.animUntil = Math.max(this.animUntil, now + 900);
        }
        const sig = n.label + '|' + n.rows.map((r) => r.k + ':' + r.v + ':' + r.ref).join(',');
        if (sig !== o.sig) { o.sig = sig; this.sizeNode(o, n); if (o.hadSig) o.flash = now; o.hadSig = true; changed = true; }
        o.type = n.type; o.label = n.label; o.rows = n.rows; o.size = n.size;
      }
      for (const [id, o] of this.nodes) if (!seen.has(id)) {
        this.ghosts.push({ x: o.x, y: o.y, w: o.w, h: o.h, type: o.type, label: o.label, at: now, id });
        this.nodes.delete(id); changed = true; this.animUntil = Math.max(this.animUntil, now + 800);
      }
      this.edges = graph.edges.filter((e) => this.nodes.has(e.from) && this.nodes.has(e.to));
      this.roots = graph.roots.filter((r) => this.nodes.has(r.id));
      for (const o of this.nodes.values()) o.rooted = false;
      for (const r of this.roots) this.nodes.get(r.id).rooted = true;
      this.count = graph.nodes.length;
      if (changed) { this.alpha = Math.max(this.alpha, 0.65); this.kick(); } else this.kick();
    }
    centroid() {
      let x = 0, y = 0, n = 0; for (const o of this.nodes.values()) { x += o.x; y += o.y; n++; }
      return n ? { x: x / n, y: y / n } : { x: 0, y: 0 };
    }
    sizeNode(o, n) {
      const ctx = this.ctx; ctx.font = FONT; let w = 70;
      for (const r of n.rows) { const t = r.ref ? '#' + r.ref : r.v; w = Math.max(w, ctx.measureText(r.k).width + ctx.measureText(t).width + 30); }
      ctx.font = HFONT; w = Math.max(w, ctx.measureText(n.label).width + 44);
      o.w = Math.min(190, Math.ceil(w)); o.h = HEAD + Math.max(1, n.rows.length) * ROW + 5;
    }
    setGC(state) { this.gc = state; this.animUntil = performance.now() + 400; this.kick(); }
    setFocus(id) { this.focusId = id || 0; this.kick(); }
    fit() { this.autoFit = true; this.kick(); }
    clear() { this.nodes.clear(); this.ghosts.length = 0; this.edges = []; this.roots = []; this.alpha = 1; this.kick(); }

    // ---------------------------------------------------------------- simulation
    tick() {
      const ns = [...this.nodes.values()], n = ns.length, a = this.alpha;
      if (!n) return;
      for (let i = 0; i < n; i++) {
        const p = ns[i];
        for (let j = i + 1; j < n; j++) {
          const q = ns[j];
          let dx = q.x - p.x, dy = q.y - p.y, d2 = dx * dx + dy * dy;
          if (d2 > 160000) continue;
          if (d2 < 4) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 4; }
          const d = Math.sqrt(d2);
          let f = 6500 / d2; if (f > 3) f = 3;
          const fx = (dx / d) * f * a, fy = (dy / d) * f * a;
          p.vx -= fx; p.vy -= fy; q.vx += fx; q.vy += fy;
          // rectangles must not overlap
          const pad = (p.rooted ? 44 : 0) + (q.rooted ? 44 : 0), ox = (p.w + q.w + pad) / 2 + 22 - Math.abs(dx), oy = (p.h + q.h) / 2 + 14 - Math.abs(dy);
          if (ox > 0 && oy > 0) {
            if (ox < oy) { const s = (dx < 0 ? -1 : 1) * ox * 0.06; p.vx -= s; q.vx += s; } else { const s = (dy < 0 ? -1 : 1) * oy * 0.06; p.vy -= s; q.vy += s; }
          }
        }
        p.vx -= p.x * 0.0034 * a; p.vy -= p.y * 0.0024 * a;
      }
      for (const e of this.edges) {
        if (e.label === 'home') continue;
        const s = this.nodes.get(e.from), t = this.nodes.get(e.to);
        if (!s || !t || s === t) continue;
        const dx = t.x - s.x, dy = t.y - s.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
        const rest = 52 + (s.w + t.w) / 2, f = (d - rest) * 0.012 * a;
        s.vx += (dx / d) * f; s.vy += (dy / d) * f; t.vx -= (dx / d) * f; t.vy -= (dy / d) * f;
        const flow = (s.x + (s.w + t.w) / 2 + 34 - t.x) * 0.006 * a;            // reading direction: references point rightwards
        t.vx += flow; s.vx -= flow * 0.4;
        const lvl = (s.y - t.y) * 0.0007 * a; t.vy += lvl; s.vy -= lvl * 0.3;
      }
      for (const p of ns) {
        if (this.drag && this.drag.node === p) { p.vx = p.vy = 0; continue; }
        p.vx *= 0.8; p.vy *= 0.8;
        const sp = Math.hypot(p.vx, p.vy); if (sp > 14) { p.vx *= 14 / sp; p.vy *= 14 / sp; }
        p.x += p.vx; p.y += p.vy;
      }
      this.alpha *= 0.985;
    }

    bounds() {
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (const o of this.nodes.values()) { x0 = Math.min(x0, o.x - o.w / 2 - (this.hasRoot(o.id) ? 92 : 0)); x1 = Math.max(x1, o.x + o.w / 2); y0 = Math.min(y0, o.y - o.h / 2); y1 = Math.max(y1, o.y + o.h / 2); }
      return { x0, y0, x1, y1 };
    }
    hasRoot(id) { return this.roots.some((r) => r.id === id); }

    // ---------------------------------------------------------------- loop
    kick() { if (!this.running && !document.hidden) { this.running = true; requestAnimationFrame((t) => this.frame(t)); } }
    frame(now) {
      this.running = false;
      if (document.hidden) return;
      let moving = this.alpha > 0.012;
      if (moving) { this.tick(); if (this.alpha > 0.4) this.tick(); }
      // camera
      let camMoving = false;
      if (this.autoFit && this.nodes.size) {
        const b = this.bounds(), bw = Math.max(80, b.x1 - b.x0), bh = Math.max(60, b.y1 - b.y0), m = 34;
        const s = Math.min((this.W - m * 2) / bw, (this.H - m * 2) / bh, 1.25), tx = this.W / 2 - ((b.x0 + b.x1) / 2) * s, ty = this.H / 2 - ((b.y0 + b.y1) / 2) * s;
        const v = this.view, k = this.reduced ? 1 : 0.14;
        const ds = (s - v.s), dtx = tx - v.tx, dty = ty - v.ty;
        if (Math.abs(ds) > 0.0008 || Math.abs(dtx) > 0.3 || Math.abs(dty) > 0.3) { v.s += ds * k; v.tx += dtx * k; v.ty += dty * k; camMoving = true; }
      }
      const animating = now < this.animUntil || this.ghosts.length > 0 || !!this.gc || this.hover || this.drag;
      this.draw(now);
      if (moving || camMoving || animating) this.kick();
    }

    // ---------------------------------------------------------------- drawing
    w2s(x, y) { const v = this.view; return [x * v.s + v.tx, y * v.s + v.ty]; }
    rowY(o, label) {
      for (let i = 0; i < o.rows.length; i++) if (o.rows[i].k === label && o.rows[i].ref) return o.y - o.h / 2 + HEAD + (i + 0.5) * ROW;
      return o.y - o.h / 2 + HEAD * 0.5;
    }
    draw(now) {
      const ctx = this.ctx, v = this.view, dpr = this.dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, this.W, this.H);
      ctx.save(); ctx.translate(v.tx, v.ty); ctx.scale(v.s, v.s);
      const lod = v.s < 0.42, hot = this.hover ? this.hover.id : this.focusId;
      // edges
      const connected = new Set();
      if (hot) for (const e of this.edges) if (e.from === hot || e.to === hot) { connected.add(e.from); connected.add(e.to); }
      for (const e of this.edges) {
        if (e.label === 'home') continue;
        const s = this.nodes.get(e.from), t = this.nodes.get(e.to); if (!s || !t) continue;
        const lit = hot && (e.from === hot || e.to === hot);
        this.edge(ctx, s, t, e, lit, !!hot && !lit, lod);
      }
      // ghosts (freed objects fading out)
      this.ghosts = this.ghosts.filter((g) => now - g.at < 700);
      for (const g of this.ghosts) {
        const k = (now - g.at) / 700, sc = 1 - k * 0.25;
        ctx.save(); ctx.globalAlpha = (1 - k) * 0.85; ctx.translate(g.x, g.y + k * 8); ctx.scale(sc, sc);
        this.round(ctx, -g.w / 2, -g.h / 2, g.w, g.h, 6); ctx.fillStyle = 'rgba(255,90,110,.16)'; ctx.fill(); ctx.strokeStyle = '#ff5a6e'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = '#ff8896'; ctx.font = HFONT; ctx.textBaseline = 'middle'; ctx.fillText(g.label, -g.w / 2 + 8, -g.h / 2 + HEAD / 2 + 1);
        ctx.restore();
      }
      // nodes
      const order = [...this.nodes.values()];
      for (const o of order) this.card(ctx, o, now, lod, hot, connected);
      // root pills
      this.drawRoots(ctx);
      ctx.restore();
    }
    round(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }

    edge(ctx, s, t, e, lit, dim, lod) {
      const meta = e.kind === 'meta', cell = e.kind === 'cell';
      let x0, y0, x1, y1;
      const right = t.x - t.w / 2 > s.x + s.w / 2 - 6;
      if (s === t) return;
      if (right) { x0 = s.x + s.w / 2; y0 = this.rowY(s, e.label); x1 = t.x - t.w / 2; y1 = t.y - t.h / 2 + HEAD * 0.5; }
      else { x0 = s.x - s.w / 2; y0 = this.rowY(s, e.label); x1 = t.x + t.w / 2; y1 = t.y - t.h / 2 + HEAD * 0.5; if (t.x > s.x - s.w / 2 - 6) { x0 = s.x + s.w / 2; x1 = t.x + t.w / 2; } }
      const dx = Math.max(36, Math.abs(x1 - x0) * 0.5) * (right ? 1 : (x1 > x0 ? 1 : -1));
      const c = meta ? '#9a8cff' : cell ? '#5cc8ff' : '#35f2c2';
      ctx.beginPath(); ctx.moveTo(x0, y0);
      ctx.bezierCurveTo(x0 + dx, y0, x1 - dx, y1, x1, y1);
      ctx.lineWidth = lit ? 2 : 1.2; ctx.globalAlpha = dim ? 0.12 : lit ? 1 : meta ? 0.32 : 0.62; ctx.strokeStyle = c;
      ctx.setLineDash(meta ? [2, 4] : cell ? [5, 3] : []); ctx.stroke(); ctx.setLineDash([]);
      // arrow head
      const dir = dx > 0 ? 0 : Math.PI;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x1 - Math.cos(dir) * 7 - Math.sin(dir) * 3.6, y1 - Math.sin(dir) * 7 + Math.cos(dir) * 3.6); ctx.lineTo(x1 - Math.cos(dir) * 7 + Math.sin(dir) * 3.6, y1 - Math.sin(dir) * 7 - Math.cos(dir) * 3.6); ctx.closePath();
      ctx.fillStyle = c; ctx.fill();
      if (!lod && (meta || cell || lit) && e.label) {
        ctx.font = '9px "Segoe UI",system-ui,sans-serif'; ctx.fillStyle = c; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillText(e.label, (x0 + x1) / 2, (y0 + y1) / 2 - 3); ctx.textAlign = 'left';
      }
      ctx.globalAlpha = 1;
    }

    card(ctx, o, now, lod, hot, connected) {
      const T = TYPE[o.type] || TYPE.object, x = o.x - o.w / 2, y = o.y - o.h / 2;
      const age = now - o.born, born = this.reduced ? 1 : Math.min(1, age / 380), ease = 1 - Math.pow(1 - born, 3);
      let col = T.c; if (o.label === 'error') col = '#ff6b7a';
      let alpha = 1; const g = this.gc && this.gc.colors ? this.gc.colors.get(o.id) : null;
      const gcOn = !!(this.gc && this.gc.phase);
      if (gcOn && !g) alpha = 0.42;
      if (hot && !connected.has(o.id) && o.id !== hot) alpha *= 0.55;
      ctx.save(); ctx.globalAlpha = alpha * (0.25 + 0.75 * ease);
      ctx.translate(o.x, o.y); const sc = 0.82 + 0.18 * ease; ctx.scale(sc, sc); ctx.translate(-o.x, -o.y);
      // allocation pulse ring
      if (!this.reduced && age < 900) { const k = age / 900; ctx.save(); ctx.globalAlpha = (1 - k) * 0.7; ctx.strokeStyle = col; ctx.lineWidth = 2; this.round(ctx, x - 4 - k * 14, y - 4 - k * 14, o.w + 8 + k * 28, o.h + 8 + k * 28, 10 + k * 8); ctx.stroke(); ctx.restore(); }
      // glow for GC colours / hover
      if (g === 1 || g === 2 || o.id === hot) { ctx.shadowColor = g === 1 ? '#ffb547' : col; ctx.shadowBlur = g === 1 ? 16 : g === 2 ? 12 : 14; }
      this.round(ctx, x, y, o.w, o.h, 6);
      const grad = ctx.createLinearGradient(0, y, 0, y + o.h); grad.addColorStop(0, '#112030'); grad.addColorStop(1, '#0b1520');
      ctx.fillStyle = grad; ctx.fill(); ctx.shadowBlur = 0;
      ctx.lineWidth = g === 2 || g === 1 || o.id === hot ? 2 : 1.2;
      ctx.strokeStyle = g === 1 ? '#ffb547' : col; ctx.globalAlpha *= g || o.id === hot ? 1 : 0.7; ctx.stroke(); ctx.globalAlpha = alpha * (0.25 + 0.75 * ease);
      if (gcOn && !g) { ctx.setLineDash([3, 3]); ctx.strokeStyle = '#6f8794'; this.round(ctx, x, y, o.w, o.h, 6); ctx.stroke(); ctx.setLineDash([]); }
      if (g === 2) { this.round(ctx, x, y, o.w, o.h, 6); ctx.fillStyle = 'rgba(53,242,194,.10)'; ctx.fill(); }
      if (g === 1) { this.round(ctx, x, y, o.w, o.h, 6); ctx.fillStyle = 'rgba(255,181,71,.13)'; ctx.fill(); }
      if (o.flash && now - o.flash < 500 && !this.reduced) { this.round(ctx, x, y, o.w, o.h, 6); ctx.fillStyle = 'rgba(255,255,255,' + (0.16 * (1 - (now - o.flash) / 500)) + ')'; ctx.fill(); }
      // header
      ctx.save(); this.round(ctx, x, y, o.w, HEAD, 6); ctx.clip();
      ctx.fillStyle = col; ctx.globalAlpha *= 0.16; ctx.fillRect(x, y, o.w, HEAD); ctx.restore();
      ctx.font = HFONT; ctx.textBaseline = 'middle'; ctx.fillStyle = col;
      ctx.fillText(o.label, x + 8, y + HEAD / 2 + 0.5);
      ctx.fillStyle = '#6f8794'; ctx.textAlign = 'right'; ctx.fillText('#' + o.id, x + o.w - 7, y + HEAD / 2 + 0.5); ctx.textAlign = 'left';
      if (!lod) {
        ctx.font = FONT;
        for (let i = 0; i < o.rows.length; i++) {
          const r = o.rows[i], ry = y + HEAD + (i + 0.5) * ROW + 0.5;
          ctx.fillStyle = '#6f8794'; ctx.fillText(r.k, x + 8, ry);
          let txt = r.ref ? '#' + r.ref : r.v;
          const room = o.w - 22 - ctx.measureText(r.k).width;
          if (ctx.measureText(txt).width > room) { while (txt.length > 2 && ctx.measureText(txt + '…').width > room) txt = txt.slice(0, -1); txt += '…'; }
          ctx.fillStyle = r.ref ? col : /^"/.test(r.v) ? '#9ef0b0' : /^-?[0-9]/.test(r.v) ? '#c4b2ff' : '#9fb3bf';
          ctx.textAlign = 'right'; ctx.fillText(txt, x + o.w - 8, ry); ctx.textAlign = 'left';
          if (r.ref) { ctx.beginPath(); ctx.arc(x + o.w, ry, 2.6, 0, 6.3); ctx.fillStyle = col; ctx.fill(); }
        }
      }
      ctx.restore();
    }

    drawRoots(ctx) {
      const per = new Map();
      for (const r of this.roots) {
        const o = this.nodes.get(r.id); if (!o) continue;
        const k = per.get(r.id) || 0; per.set(r.id, k + 1);
        const col = r.kind === 'global' ? '#ffb547' : r.kind === 'temp' ? '#8aa0ad' : '#35f2c2';
        const txt = r.label.length > 16 ? r.label.slice(0, 15) + '…' : r.label;
        ctx.font = '600 10px "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif';
        const w = ctx.measureText(txt).width + 14, h = 16;
        const x = o.x - o.w / 2 - 24 - w, y = o.y - o.h / 2 + 3 + k * 19;
        ctx.save(); ctx.globalAlpha = 0.95;
        ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.moveTo(x + w, y + h / 2); ctx.lineTo(o.x - o.w / 2, y + h / 2); ctx.stroke();
        ctx.globalAlpha = 1; this.round(ctx, x, y, w, h, 8); ctx.fillStyle = 'rgba(8,14,20,.92)'; ctx.fill(); ctx.strokeStyle = col; ctx.stroke();
        ctx.fillStyle = col; ctx.textBaseline = 'middle'; ctx.fillText(txt, x + 7, y + h / 2 + 0.5);
        ctx.beginPath(); ctx.arc(o.x - o.w / 2, y + h / 2, 2.4, 0, 6.3); ctx.fill();
        ctx.restore();
      }
    }

    // ---------------------------------------------------------------- interaction
    bind() {
      const cv = this.cv;
      const pt = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
      const toWorld = (x, y) => [(x - this.view.tx) / this.view.s, (y - this.view.ty) / this.view.s];
      const hit = (x, y) => {
        const [wx, wy] = toWorld(x, y); let best = null;
        for (const o of this.nodes.values()) if (Math.abs(wx - o.x) <= o.w / 2 && Math.abs(wy - o.y) <= o.h / 2) best = o;
        return best;
      };
      cv.addEventListener('pointerdown', (e) => {
        const [x, y] = pt(e), n = hit(x, y); cv.setPointerCapture(e.pointerId);
        this.drag = n ? { node: n, mode: 'node', ox: x, oy: y, moved: false } : { mode: 'pan', x, y, tx: this.view.tx, ty: this.view.ty };
        cv.classList.add('grab');
      });
      cv.addEventListener('pointermove', (e) => {
        const [x, y] = pt(e);
        if (this.drag) {
          if (this.drag.mode === 'pan') { this.autoFit = false; this.view.tx = this.drag.tx + x - this.drag.x; this.view.ty = this.drag.ty + y - this.drag.y; }
          else { const [wx, wy] = toWorld(x, y); this.drag.node.x = wx; this.drag.node.y = wy; this.drag.moved = true; this.alpha = Math.max(this.alpha, 0.3); }
          this.kick(); return;
        }
        const n = hit(x, y);
        if (n !== this.hover) { this.hover = n; cv.style.cursor = n ? 'pointer' : 'grab'; if (this.opts.onHover) this.opts.onHover(n, e.clientX, e.clientY); this.kick(); }
        else if (n && this.opts.onHover) this.opts.onHover(n, e.clientX, e.clientY);
      });
      const up = () => { this.drag = null; cv.classList.remove('grab'); this.kick(); };
      cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
      cv.addEventListener('pointerleave', () => { if (!this.drag && this.hover) { this.hover = null; if (this.opts.onHover) this.opts.onHover(null); this.kick(); } });
      cv.addEventListener('wheel', (e) => {
        e.preventDefault(); this.autoFit = false;
        const [x, y] = pt(e), v = this.view, k = Math.exp(-e.deltaY * 0.0015), ns = Math.min(3, Math.max(0.15, v.s * k));
        v.tx = x - (x - v.tx) * (ns / v.s); v.ty = y - (y - v.ty) * (ns / v.s); v.s = ns; this.kick();
      }, { passive: false });
      cv.addEventListener('dblclick', () => this.fit());
    }
  }

  window.Kernel.HeapGraph = HeapGraph;
})();
