/* IMPULSE - render.js : camera, canvas renderer and the debug overlays that expose the engine. Browser only. */
(function (root) {
  'use strict';
  const I = root.Impulse = root.Impulse || {};
  const S = I.Shapes;

  class Camera {
    constructor() { this.x = 0; this.y = 5; this.scale = 40; this.w = 100; this.h = 100; this.dpr = 1; }
    sx(x) { return (x - this.x) * this.scale + this.w / 2; }
    sy(y) { return this.h / 2 - (y - this.y) * this.scale; }
    wx(px) { return (px - this.w / 2) / this.scale + this.x; }
    wy(py) { return this.y - (py - this.h / 2) / this.scale; }
    zoomAt(px, py, f) {
      const ns = Math.max(4, Math.min(400, this.scale * f)), wx = this.wx(px), wy = this.wy(py);
      this.scale = ns; this.x = wx - (px - this.w / 2) / ns; this.y = wy + (py - this.h / 2) / ns;
    }
    fit(view, w, h) {
      const sw = w / view.w, sh = h ? h / (view.h || view.w * h / w) : sw;
      this.scale = Math.min(sw, sh); this.x = view.cx; this.y = view.cy;
    }
  }

  /** Smallest 1-2-5 step that is at least `min`. */
  function niceStep(min) { const p = Math.pow(10, Math.floor(Math.log10(min))); for (const m of [1, 2, 5, 10]) if (m * p >= min) return m * p; return 10 * p; }
  const hsl = (h, s, l, a) => `hsl(${((h % 360) + 360) % 360} ${s}% ${l}% / ${a === undefined ? 1 : a})`;
  const PALETTE = [198, 28, 160, 330, 265, 48, 120, 8];
  const hashHue = (id) => PALETTE[Math.abs(Math.floor(id)) % PALETTE.length];

  class Renderer {
    constructor(canvas) {
      this.cv = canvas; this.ctx = canvas.getContext('2d'); this.cam = new Camera();
      this.overlays = {}; this.theme = 'dark'; this.colors = {};
      this.readTheme();
    }
    readTheme() {
      const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue(n).trim();
      this.theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      const L = this.theme === 'light';
      this.colors = {
        bg: v('--canvas') || (L ? '#eef2f6' : '#0d1319'), grid: L ? 'rgba(30,50,80,.07)' : 'rgba(150,180,210,.055)', gridMajor: L ? 'rgba(30,50,80,.13)' : 'rgba(150,180,210,.11)',
        axis: L ? 'rgba(30,50,80,.32)' : 'rgba(170,200,230,.28)', text: v('--text'), dim: v('--dim'), accent: v('--accent'), warm: v('--warm'), bad: v('--bad'), good: v('--good'), blue: v('--blue'),
        staticFill: L ? '#b7c3d0' : '#2b3948', staticStroke: L ? '#7e90a3' : '#52667b', staticHatch: L ? 'rgba(60,80,100,.18)' : 'rgba(180,200,225,.09)',
      };
    }
    resize() {
      const r = this.cv.getBoundingClientRect(), d = Math.min(2.5, window.devicePixelRatio || 1);
      const w = Math.max(10, Math.round(r.width)), h = Math.max(10, Math.round(r.height));
      if (this.cv.width !== Math.round(w * d) || this.cv.height !== Math.round(h * d)) { this.cv.width = Math.round(w * d); this.cv.height = Math.round(h * d); }
      this.cam.w = w; this.cam.h = h; this.cam.dpr = d;
    }

    // ------------------------------------------------------------------ main draw
    draw(world, ctxState) {
      const ctx = this.ctx, cam = this.cam, col = this.colors, ov = this.overlays;
      this.resize();
      ctx.setTransform(cam.dpr, 0, 0, cam.dpr, 0, 0);
      ctx.fillStyle = col.bg; ctx.fillRect(0, 0, cam.w, cam.h);
      this.grid();
      const decor = ctxState.decor || [];
      for (const d of decor) if (d.type === 'beam') this.decorBeam(d);
      const vis = this.visible();
      const sel = ctxState.selected, drawBody = (b) => this.body(b, b === sel, ctxState);
      for (const b of world.bodies) if (b.type === 0 && b.shapes.length && vis(b)) drawBody(b);
      for (const b of world.bodies) if (b.type !== 0 && vis(b)) drawBody(b);
      for (const f of world.fluids) this.fluid(f);
      for (const d of decor) if (d.type === 'water') this.water(d);
      for (const d of decor) if (d.type === 'pulley') this.pulley(d);
      if (ov.joints) this.joints(world, ctxState);
      if (ov.tree || ov.fat) this.tree(world);
      if (ov.contacts) this.contacts(world, ctxState);
      if (ov.velocity) this.velocities(world);
      if (ov.com) this.coms(world);
      if (ov.ccd) this.ccd(world);
      if (sel && sel.inWorld) this.selection(sel);
      if (ctxState.preview) ctxState.preview(ctx, this);
      this.scaleBar();
    }
    visible() {
      const cam = this.cam, x0 = cam.wx(-30), x1 = cam.wx(cam.w + 30), y1 = cam.wy(-30), y0 = cam.wy(cam.h + 30), a = [0, 0, 0, 0];
      return (b) => { if (b.shapes.length === 0) return false; const sh = b.shapes[0]; if (b.shapes.length === 1) { sh.computeAABB(b.xf, a); return !(a[2] < x0 || a[0] > x1 || a[3] < y0 || a[1] > y1); } return true; };
    }
    grid() {
      const ctx = this.ctx, cam = this.cam, col = this.colors;
      const step = niceStep(44 / cam.scale);
      const x0 = cam.wx(0), x1 = cam.wx(cam.w), y1 = cam.wy(0), y0 = cam.wy(cam.h);
      ctx.lineWidth = 1; ctx.beginPath();
      for (let x = Math.floor(x0 / step) * step; x <= x1; x += step) { const px = Math.round(cam.sx(x)) + 0.5; ctx.moveTo(px, 0); ctx.lineTo(px, cam.h); }
      for (let y = Math.floor(y0 / step) * step; y <= y1; y += step) { const py = Math.round(cam.sy(y)) + 0.5; ctx.moveTo(0, py); ctx.lineTo(cam.w, py); }
      ctx.strokeStyle = col.grid; ctx.stroke();
      ctx.beginPath(); const big = step * 5;
      for (let x = Math.floor(x0 / big) * big; x <= x1; x += big) { const px = Math.round(cam.sx(x)) + 0.5; ctx.moveTo(px, 0); ctx.lineTo(px, cam.h); }
      for (let y = Math.floor(y0 / big) * big; y <= y1; y += big) { const py = Math.round(cam.sy(y)) + 0.5; ctx.moveTo(0, py); ctx.lineTo(cam.w, py); }
      ctx.strokeStyle = col.gridMajor; ctx.stroke();
      const gy = cam.sy(0);
      if (gy > -2 && gy < cam.h + 2) { ctx.strokeStyle = col.axis; ctx.beginPath(); ctx.moveTo(0, Math.round(gy) + 0.5); ctx.lineTo(cam.w, Math.round(gy) + 0.5); ctx.stroke(); }
    }
    scaleBar() {
      const ctx = this.ctx, cam = this.cam, col = this.colors;
      let m;
      m = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100].reduce((a, b) => (Math.abs(b * cam.scale - 90) < Math.abs(a * cam.scale - 90) ? b : a));
      const x = cam.w - 20 - m * cam.scale, y = cam.h - 54;
      ctx.strokeStyle = col.dim; ctx.fillStyle = col.dim; ctx.lineWidth = 1.5; ctx.globalAlpha = 0.8;
      ctx.beginPath(); ctx.moveTo(x, y - 4); ctx.lineTo(x, y); ctx.lineTo(x + m * cam.scale, y); ctx.lineTo(x + m * cam.scale, y - 4); ctx.stroke();
      ctx.font = '600 10.5px ' + getComputedStyle(document.body).getPropertyValue('--mono'); ctx.textAlign = 'center'; ctx.fillText(m + ' m', x + m * cam.scale / 2, y - 7); ctx.globalAlpha = 1;
    }

    // ------------------------------------------------------------------ bodies
    bodyHue(b, sh) { return sh.hue >= 0 ? sh.hue : b.hue >= 0 ? b.hue : hashHue(b.id * 3 + 17); }
    body(b, selected, st) {
      const ctx = this.ctx, cam = this.cam, col = this.colors, ov = this.overlays, L = this.theme === 'light';
      const asleep = b.type !== 0 && !b.awake;
      for (const sh of b.shapes) {
        const hue = this.bodyHue(b, sh);
        let fill, stroke;
        if (b.type === 0) { fill = col.staticFill; stroke = col.staticStroke; }
        else if (ov.islands && b.awake) { const ih = (b.island * 67 + 20) % 360; fill = hsl(ih, 70, L ? 50 : 58, 0.88); stroke = hsl(ih, 70, L ? 32 : 38, 1); }
        else { fill = hsl(hue, L ? 58 : 56, L ? 55 : 57, asleep && ov.sleep ? 0.34 : 0.92); stroke = hsl(hue, 60, L ? 34 : 38, asleep && ov.sleep ? 0.5 : 1); }
        if (sh.isSensor) { fill = hsl(hue, 70, 55, 0.10 + (sh.sensorCount ? 0.22 : 0)); stroke = hsl(hue, 80, 60, 0.9); }
        ctx.fillStyle = fill; ctx.strokeStyle = stroke; ctx.lineWidth = b.type === 0 ? 1.4 : 1.6; ctx.lineJoin = 'round';
        if (sh.isSensor) ctx.setLineDash([5, 4]);
        this.shapePath(b, sh);
        ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
        if (sh.kind === S.CIRCLE && b.type !== 0 && !sh.isSensor) {
          const cx = cam.sx(b.xf.x + b.xf.c * sh.x[0] - b.xf.s * sh.y[0]), cy = cam.sy(b.xf.y + b.xf.s * sh.x[0] + b.xf.c * sh.y[0]), r = sh.r * cam.scale;
          ctx.strokeStyle = stroke; ctx.globalAlpha = 0.85; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(-b.a) * r * 0.92, cy + Math.sin(-b.a) * r * 0.92); ctx.stroke(); ctx.globalAlpha = 1;
        }
        if (b.userData && b.userData.teeth && sh.kind === S.CIRCLE) this.teeth(b, sh, fill, stroke);
      }
      if (asleep && ov.sleep && b.shapes.length) { const a = [0, 0, 0, 0]; b.shapes[0].computeAABB(b.xf, a); if (cam.scale > 14) { ctx.fillStyle = col.dim; ctx.font = '700 9px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('zz', cam.sx((a[0] + a[2]) / 2), cam.sy((a[1] + a[3]) / 2) + 3); } }
      void st; void selected;
    }
    teeth(b, sh, fill, stroke) {
      const ctx = this.ctx, cam = this.cam, n = b.userData.teeth, r0 = sh.r * cam.scale, cx = cam.sx(b.xf.x + b.xf.c * sh.x[0] - b.xf.s * sh.y[0]), cy = cam.sy(b.xf.y + b.xf.s * sh.x[0] + b.xf.c * sh.y[0]);
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const a = -b.a + i / n * Math.PI * 2, w = Math.PI / n * 0.55;
        ctx.moveTo(cx + Math.cos(a - w) * r0, cy + Math.sin(a - w) * r0); ctx.lineTo(cx + Math.cos(a - w * 0.5) * r0 * 1.13, cy + Math.sin(a - w * 0.5) * r0 * 1.13);
        ctx.lineTo(cx + Math.cos(a + w * 0.5) * r0 * 1.13, cy + Math.sin(a + w * 0.5) * r0 * 1.13); ctx.lineTo(cx + Math.cos(a + w) * r0, cy + Math.sin(a + w) * r0);
      }
      ctx.fillStyle = fill; ctx.strokeStyle = stroke; ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, r0 * 0.18, 0, Math.PI * 2); ctx.fillStyle = stroke; ctx.fill();
    }
    shapePath(b, sh) {
      const ctx = this.ctx, cam = this.cam, xf = b.xf, c = xf.c, s = xf.s;
      ctx.beginPath();
      if (sh.kind === S.CIRCLE) {
        const wx = xf.x + c * sh.x[0] - s * sh.y[0], wy = xf.y + s * sh.x[0] + c * sh.y[0];
        ctx.arc(cam.sx(wx), cam.sy(wy), Math.max(0.5, sh.r * cam.scale), 0, Math.PI * 2);
        return;
      }
      const n = sh.n, rp = sh.r * cam.scale, px = new Array(n), py = new Array(n);
      for (let i = 0; i < n; i++) { px[i] = cam.sx(xf.x + c * sh.x[i] - s * sh.y[i]); py[i] = cam.sy(xf.y + s * sh.x[i] + c * sh.y[i]); }
      if (sh.r === 0) {
        ctx.moveTo(px[0], py[0]); for (let i = 1; i < n; i++) ctx.lineTo(px[i], py[i]);
        if (n > 2) ctx.closePath(); else { ctx.lineWidth = 2.2; }
        return;
      }
      // rounded polygon / capsule: an arc around every vertex between the normals of its two edges. World normals are flipped into screen space,
      // where the polygon runs clockwise, so every arc sweeps anticlockwise (decreasing canvas angle).
      const wn = (i) => { const nx = c * sh.nx[i] - s * sh.ny[i], ny = s * sh.nx[i] + c * sh.ny[i]; return Math.atan2(-ny, nx); };
      for (let i = 0; i < n; i++) {
        const a0 = wn((i + n - 1) % n); let a1 = wn(i); if (a1 > a0) a1 -= Math.PI * 2;
        ctx.arc(px[i], py[i], rp, a0, a1, true);
      }
      ctx.closePath();
    }
    selection(b) {
      const ctx = this.ctx, col = this.colors;
      ctx.save(); ctx.strokeStyle = col.accent; ctx.lineWidth = 2.6; ctx.globalAlpha = 0.95; ctx.setLineDash([6, 4]);
      for (const sh of b.shapes) { this.shapePath(b, sh); ctx.stroke(); }
      ctx.restore();
      const cam = this.cam; ctx.beginPath(); ctx.arc(cam.sx(b.cx), cam.sy(b.cy), 4, 0, Math.PI * 2); ctx.fillStyle = col.accent; ctx.fill();
    }

    // ------------------------------------------------------------------ fluid and decor
    fluid(f) {
      const ctx = this.ctx, cam = this.cam, x0 = Math.max(f.x0, cam.wx(0)), x1 = Math.min(f.x1, cam.wx(cam.w));
      const ytop = cam.sy(f.y), ybot = cam.sy(f.y - Math.min(f.depth, 1e4));
      ctx.fillStyle = this.theme === 'light' ? 'rgba(40,130,220,.16)' : 'rgba(70,150,240,.15)';
      ctx.fillRect(cam.sx(x0), ytop, cam.sx(x1) - cam.sx(x0), Math.min(ybot, cam.h + 5) - ytop);
      ctx.strokeStyle = this.theme === 'light' ? 'rgba(30,110,210,.8)' : 'rgba(110,180,255,.8)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(cam.sx(x0), ytop); ctx.lineTo(cam.sx(x1), ytop); ctx.stroke();
    }
    water() { /* drawn by fluid() */ }
    decorBeam(d) {
      const ctx = this.ctx, cam = this.cam, col = this.colors;
      ctx.fillStyle = col.staticFill; ctx.strokeStyle = col.staticStroke; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.rect(cam.sx(d.x0), cam.sy(d.y) - 3, (d.x1 - d.x0) * cam.scale, 6); ctx.fill(); ctx.stroke();
    }
    pulley(d) {
      const ctx = this.ctx, cam = this.cam, col = this.colors, x = cam.sx(d.x), y = cam.sy(d.y), r = d.r * cam.scale;
      ctx.fillStyle = col.staticFill; ctx.strokeStyle = col.staticStroke; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.beginPath(); ctx.arc(x, y, r * 0.25, 0, Math.PI * 2); ctx.fillStyle = col.staticStroke; ctx.fill();
    }

    // ------------------------------------------------------------------ joints
    spring(x1, y1, x2, y2, coils, amp) {
      const ctx = this.ctx, dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L, nx = -uy, ny = ux, lead = Math.min(10, L * 0.18);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x1 + ux * lead, y1 + uy * lead);
      const n = coils * 2, body = L - 2 * lead;
      for (let i = 1; i <= n; i++) { const t = (i - 0.5) / n, a = (i % 2 ? 1 : -1) * amp; ctx.lineTo(x1 + ux * (lead + body * t) + nx * a, y1 + uy * (lead + body * t) + ny * a); }
      ctx.lineTo(x2 - ux * lead, y2 - uy * lead); ctx.lineTo(x2, y2); ctx.stroke();
    }
    joints(world, st) {
      const ctx = this.ctx, cam = this.cam, col = this.colors, ov = this.overlays, invDt = (world.settings.substeps || 1) * 60;
      ctx.lineWidth = 1.8; ctx.lineJoin = 'round';
      for (const j of world.joints) {
        const a = j.anchorA(), b = j.anchorB(), ax = cam.sx(a.x), ay = cam.sy(a.y), bx = cam.sx(b.x), by = cam.sy(b.y);
        ctx.strokeStyle = col.text; ctx.globalAlpha = 0.8; ctx.fillStyle = col.bg;
        let reactAt = [bx, by];
        switch (j.type) {
          case 'distance':
            if (j.frequencyHz > 0) { ctx.strokeStyle = col.warm; this.spring(ax, ay, bx, by, Math.max(4, Math.round(Math.hypot(bx - ax, by - ay) / 16)), 6); }
            else { ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); }
            this.dot(ax, ay, 3.2); this.dot(bx, by, 3.2); break;
          case 'rope': {
            const d = Math.hypot(bx - ax, by - ay), maxL = j.maxLength * cam.scale, sag = Math.sqrt(Math.max(0, maxL * maxL - d * d)) * 0.6;
            ctx.strokeStyle = '#c9a36a'; ctx.lineWidth = 2.2; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo((ax + bx) / 2, (ay + by) / 2 + sag, bx, by); ctx.stroke(); ctx.lineWidth = 1.8;
            this.dot(ax, ay, 3); this.dot(bx, by, 3); break;
          }
          case 'revolute': {
            if (j.enableLimit && (cam.scale > 70 || (st && (st.selected === j.bodyA || st.selected === j.bodyB)))) {
              const base = -(j.bodyA.a + j.referenceAngle), r = 0.4 * cam.scale + 4;
              ctx.strokeStyle = col.warm; ctx.globalAlpha = 0.65; ctx.beginPath(); ctx.arc(ax, ay, r, base - j.upperAngle, base - j.lowerAngle, false); ctx.stroke();
              const cur = base - j.angle; ctx.strokeStyle = col.text; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + Math.cos(cur) * r, ay + Math.sin(cur) * r); ctx.stroke();
            }
            if (j.enableMotor) { ctx.strokeStyle = col.accent; ctx.globalAlpha = 0.9; ctx.beginPath(); ctx.arc(ax, ay, 9, 0.4, 5.2); ctx.stroke(); }
            ctx.globalAlpha = 0.95; ctx.strokeStyle = col.text; this.dot(ax, ay, 4.4, true); reactAt = [ax, ay]; break;
          }
          case 'weld': ctx.strokeStyle = col.text; ctx.globalAlpha = 0.95; ctx.strokeRect(ax - 4, ay - 4, 8, 8); ctx.beginPath(); ctx.moveTo(ax - 4, ay - 4); ctx.lineTo(ax + 4, ay + 4); ctx.stroke(); reactAt = [ax, ay]; break;
          case 'prismatic': case 'wheel': {
            j._geom(); const ux = j.axx, uy = j.axy, k = 1.0 * cam.scale;
            ctx.strokeStyle = j.type === 'wheel' ? col.warm : col.text; ctx.globalAlpha = 0.85;
            if (j.type === 'wheel') { const ex = cam.sx(a.x - ux * 0.0), ey = cam.sy(a.y - uy * 0.0); this.spring(ex, ey, bx, by, 5, 5); }
            else { ctx.beginPath(); ctx.moveTo(ax - ux * k, ay + uy * k); ctx.lineTo(ax + ux * k, ay - uy * k); ctx.stroke(); }
            this.dot(bx, by, 3.6, true); reactAt = [bx, by]; break;
          }
          case 'pulley': {
            const ga = j.groundA, gb = j.groundB; ctx.strokeStyle = '#c9a36a'; ctx.lineWidth = 2;
            ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(cam.sx(ga.x), cam.sy(ga.y)); ctx.lineTo(cam.sx(gb.x), cam.sy(gb.y)); ctx.lineTo(bx, by); ctx.stroke(); ctx.lineWidth = 1.8;
            this.dot(ax, ay, 3); this.dot(bx, by, 3); break;
          }
          case 'gear': {
            const A = j.bodyA, B = j.bodyB; ctx.setLineDash([3, 4]); ctx.strokeStyle = col.dim; ctx.beginPath(); ctx.moveTo(cam.sx(A.cx), cam.sy(A.cy)); ctx.lineTo(cam.sx(B.cx), cam.sy(B.cy)); ctx.stroke(); ctx.setLineDash([]); break;
          }
          case 'mouse': ctx.strokeStyle = col.accent; ctx.globalAlpha = 0.9; this.spring(bx, by, cam.sx(j.targetX), cam.sy(j.targetY), 5, 4); this.dot(cam.sx(j.targetX), cam.sy(j.targetY), 3.4); continue;
          default: break;
        }
        ctx.globalAlpha = 1;
        if (ov.reactions && j.type !== 'gear') {
          const f = j.reactionForce(invDt), mag = Math.hypot(f.x, f.y);
          if (mag > 1e-6) this.arrow(reactAt[0], reactAt[1], f.x / mag, -f.y / mag, 10 + 34 * Math.min(1, Math.log10(1 + mag) / 3), col.bad, mag > 1 && world.joints.length < 10 ? mag.toFixed(mag < 10 ? 1 : 0) + ' N' : null);
        }
      }
      ctx.globalAlpha = 1;
    }
    dot(x, y, r, ring) { const ctx = this.ctx; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); if (ring) { ctx.fillStyle = this.colors.bg; ctx.fill(); } else { ctx.fillStyle = this.colors.text; ctx.fill(); } ctx.stroke(); }
    arrow(x, y, ux, uy, len, color, label) {
      const ctx = this.ctx, x2 = x + ux * len, y2 = y + uy * len, hs = Math.min(6, len * 0.45);
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x2, y2); ctx.lineTo(x2 - ux * hs - uy * hs * 0.55, y2 - uy * hs + ux * hs * 0.55); ctx.lineTo(x2 - ux * hs + uy * hs * 0.55, y2 - uy * hs - ux * hs * 0.55); ctx.closePath(); ctx.fill();
      if (label && this.cam.scale > 18) { ctx.font = '600 10px ' + getComputedStyle(document.body).getPropertyValue('--mono'); ctx.textAlign = 'left'; ctx.fillText(label, x2 + 4, y2 - 3); }
    }

    // ------------------------------------------------------------------ engine overlays
    tree(world) {
      const ctx = this.ctx, cam = this.cam, ov = this.overlays, t = world.bp.tree;
      ctx.lineWidth = 1;
      if (ov.tree) {
        t.forEachNode((x0, y0, x1, y1, d, leaf) => {
          if (leaf) return;
          ctx.strokeStyle = `hsl(${(205 + d * 22) % 360} 80% ${this.theme === 'light' ? 42 : 62}% / ${Math.max(0.18, 0.7 - d * 0.045)})`;
          ctx.strokeRect(cam.sx(x0), cam.sy(y1), (x1 - x0) * cam.scale, (y1 - y0) * cam.scale);
        });
      }
      if (ov.fat) {
        ctx.strokeStyle = this.colors.warm; ctx.globalAlpha = 0.75; ctx.setLineDash([3, 3]);
        t.forEachNode((x0, y0, x1, y1, d, leaf) => { if (leaf) ctx.strokeRect(cam.sx(x0), cam.sy(y1), (x1 - x0) * cam.scale, (y1 - y0) * cam.scale); });
        ctx.setLineDash([]); ctx.globalAlpha = 1;
        // the tight AABB of every shape, so the margin and the predictive extension are visible
        ctx.strokeStyle = this.colors.good; ctx.globalAlpha = 0.7; const a = [0, 0, 0, 0];
        for (const b of world.bodies) if (b.type !== 0) for (const sh of b.shapes) { sh.computeAABB(b.xf, a); ctx.strokeRect(cam.sx(a[0]), cam.sy(a[3]), (a[2] - a[0]) * cam.scale, (a[3] - a[1]) * cam.scale); }
        ctx.globalAlpha = 1;
      }
    }
    contacts(world, st) {
      const ctx = this.ctx, cam = this.cam, col = this.colors, invDt = (world.settings.substeps || 1) * 60;
      const labels = cam.scale > 34 && world.contactList.length < 160 && !st.noLabels;
      ctx.font = '600 9.5px ' + getComputedStyle(document.body).getPropertyValue('--mono'); ctx.textAlign = 'left';
      for (const c of world.contactList) {
        const m = c.m; if (m.n === 0 || c.sensor) continue;
        const dim = c.bodyA.type !== 0 && !c.bodyA.awake && (c.bodyB.type === 0 || !c.bodyB.awake);
        for (let k = 0; k < m.n; k++) {
          const p = m.pts[k], sx = cam.sx(p.x), sy = cam.sy(p.y), nI = p.nI;
          const e = Math.min(1, Math.log10(1 + nI * 400) / 2.5), hue = 205 - 205 * e, len = 7 + 26 * e;
          const color = `hsl(${hue} 90% ${this.theme === 'light' ? 42 : 60}% / ${dim ? 0.35 : 1})`;
          ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.8;
          ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + m.nx * len, sy - m.ny * len); ctx.stroke();
          ctx.beginPath(); ctx.arc(sx, sy, p.sep > 0 ? 2.2 : 3.2, 0, Math.PI * 2); if (p.sep > 0) ctx.stroke(); else ctx.fill();
          if (labels && nI > 1e-4) { ctx.fillStyle = col.text; ctx.globalAlpha = 0.9; ctx.fillText((nI * invDt).toFixed(nI * invDt < 10 ? 1 : 0), sx + m.nx * len + 4, sy - m.ny * len - 2); ctx.globalAlpha = 1; }
        }
      }
    }
    velocities(world) {
      const cam = this.cam, col = this.colors;
      for (const b of world.bodies) {
        if (b.type === 0 || !b.awake) continue;
        const v = Math.hypot(b.vx, b.vy); if (v < 0.05) continue;
        const len = Math.min(80, 5 + v * 6);
        this.arrow(cam.sx(b.cx), cam.sy(b.cy), b.vx / v, -b.vy / v, len, col.blue, null);
      }
    }
    coms(world) {
      const ctx = this.ctx, cam = this.cam; ctx.lineWidth = 1.4; ctx.strokeStyle = this.colors.text; ctx.fillStyle = this.colors.bg;
      for (const b of world.bodies) {
        if (b.type !== 2) continue;
        const x = cam.sx(b.cx), y = cam.sy(b.cy);
        ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x - 4, y); ctx.lineTo(x + 4, y); ctx.moveTo(x, y - 4); ctx.lineTo(x, y + 4); ctx.stroke();
      }
    }
    ccd(world) {
      const ctx = this.ctx, cam = this.cam;
      ctx.strokeStyle = this.colors.bad; ctx.lineWidth = 2;
      for (const h of world.lastCcd) { const x = cam.sx(h.x), y = cam.sy(h.y); ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.moveTo(x - 13, y); ctx.lineTo(x + 13, y); ctx.moveTo(x, y - 13); ctx.lineTo(x, y + 13); ctx.stroke(); }
    }
  }

  I.Render = { Camera, Renderer, hsl, hashHue };
})(typeof self !== 'undefined' ? self : this);
