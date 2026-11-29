/* LOOM - render.js : draws a Scene onto a 2D canvas (fills, gradients, strokes, shadows, blur, blend modes, clipping, text),
 * plus the dotted backdrop and the PNG export, which simply re-draws the same scene into an off-screen canvas. */
(function () {
  'use strict';
  const L = (window.Loom = window.Loom || {}), G = L.geom, S = L.scene;
  const BLEND = { normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten', difference: 'difference', 'color-dodge': 'color-dodge', hue: 'hue' };

  // text measurement for the scene's line breaking
  const mctx = document.createElement('canvas').getContext('2d');
  const fontOf = (q) => `${q.fw} ${q.fs}px ${S.FONTS[q.ff] || S.FONTS.sans}`;
  S.hooks.measure = (str, q) => { mctx.font = fontOf(q); return mctx.measureText(str).width; };

  const rgbaCache = new Map();
  function rgba(hex, a) {
    const key = hex + a; let v = rgbaCache.get(key);
    if (!v) {
      let h = String(hex).replace('#', ''); if (h.length === 3) h = h.replace(/./g, '$&$&');
      const n = parseInt(h, 16) || 0; v = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a === undefined ? 1 : a})`;
      if (rgbaCache.size > 3000) rgbaCache.clear(); rgbaCache.set(key, v);
    }
    return v;
  }
  function rrect(p, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    if (!r) { p.rect(x, y, w, h); return; }
    p.moveTo(x + r, y); p.arcTo(x + w, y, x + w, y + h, r); p.arcTo(x + w, y + h, x, y + h, r); p.arcTo(x, y + h, x, y, r); p.arcTo(x, y, x + w, y, r); p.closePath();
  }
  function shapePath(q, scene, id) {
    const p = new Path2D();
    switch (q.type) {
      case 'rect': case 'frame': rrect(p, 0, 0, q.w, q.h, q.radius); break;
      case 'ellipse': p.ellipse(q.w / 2, q.h / 2, Math.max(q.w / 2, 0.01), Math.max(q.h / 2, 0.01), 0, 0, Math.PI * 2); break;
      default:
        for (const s of scene.subpaths(id) || []) {
          p.moveTo(s.anchors[0].x, s.anchors[0].y);
          for (const g of G.segments(s.anchors, s.closed)) p.bezierCurveTo(g.c1.x, g.c1.y, g.c2.x, g.c2.y, g.p3.x, g.p3.y);
          if (s.closed) p.closePath();
        }
    }
    return p;
  }
  function gradient(ctx, pnt, w, h) {
    const g = pnt.t === 'lin' ? (() => { const l = G.gradientLine(w, h, pnt.angle || 0); return ctx.createLinearGradient(l.x1, l.y1, l.x2, l.y2); })()
      : ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h, 1) / 2);
    for (const s of pnt.stops || []) g.addColorStop(Math.min(1, Math.max(0, s.o)), rgba(s.c, s.a));
    return g;
  }
  /** fill a path with a paint; non-square radial gradients are squashed with a transform inside a clip */
  function fillPaint(ctx, pnt, path, w, h) {
    if (pnt.t === 'solid') { ctx.fillStyle = rgba(pnt.c, pnt.a); ctx.fill(path); return; }
    if (pnt.t === 'rad' && Math.abs(w - h) > 0.5) {
      const m = Math.max(w, h, 1);
      ctx.save(); ctx.clip(path); ctx.translate(w / 2, h / 2); ctx.scale(w / m, h / m); ctx.translate(-w / 2, -h / 2);
      ctx.fillStyle = gradient(ctx, pnt, m, m); ctx.translate(w / 2 - m / 2, h / 2 - m / 2); ctx.fillRect(-m, -m, m * 3, m * 3); ctx.restore(); return;
    }
    ctx.fillStyle = gradient(ctx, pnt, w, h); ctx.fill(path);
  }

  const layers = [];
  function layer(depth, w, h) {
    let c = layers[depth]; if (!c) c = layers[depth] = document.createElement('canvas');
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return c;
  }
  const needsLayer = (q) => (q.type === 'group' || q.type === 'frame') && (q.opacity < 1 || (q.blend && q.blend !== 'normal') || q.blur > 0 || (q.type === 'group' && q.shadow));

  /** o: {k: pixels per world unit, hide: id, cull: world box|null, depth, W, H} */
  function drawNode(ctx, scene, id, parentM, o) {
    const q = scene.p(id); if (!q.visible || q.id === o.hide && q.type === 'text') return;
    const m = G.mul(parentM, scene.M(id));
    if (o.cull) { const b = scene.aabb(id), pad = (q.shadow ? q.shadow.b + 40 : 0) + (q.blur || 0) * 2 + (q.stroke ? q.sw : 0); if (b.x - pad > o.cull.x + o.cull.w || b.y - pad > o.cull.y + o.cull.h || b.x + b.w + pad < o.cull.x || b.y + b.h + pad < o.cull.y) return; }
    if (needsLayer(q)) {
      const depth = o.depth || 0, lc = layer(depth, o.W, o.H), lctx = lc.getContext('2d');
      lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.clearRect(0, 0, o.W, o.H);
      drawContent(lctx, scene, id, q, m, { ...o, depth: depth + 1 }, true);
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = q.opacity; ctx.globalCompositeOperation = BLEND[q.blend] || 'source-over';
      if (q.blur > 0) ctx.filter = `blur(${q.blur * o.k}px)`;
      if (q.shadow) applyShadow(ctx, q.shadow, o.k);
      ctx.drawImage(lc, 0, 0); ctx.restore(); return;
    }
    ctx.save();
    if (q.opacity < 1) ctx.globalAlpha *= q.opacity;
    if (q.blend && q.blend !== 'normal') ctx.globalCompositeOperation = BLEND[q.blend] || 'source-over';
    if (q.blur > 0) ctx.filter = `blur(${q.blur * o.k}px)`;
    drawContent(ctx, scene, id, q, m, o, false);
    ctx.restore();
  }
  function applyShadow(ctx, sh, k) {
    ctx.shadowColor = rgba(sh.c, sh.a === undefined ? 0.3 : sh.a); ctx.shadowBlur = sh.b * k; ctx.shadowOffsetX = sh.x * k; ctx.shadowOffsetY = sh.y * k;
  }
  const noShadow = (ctx) => { ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 0; };
  function drawContent(ctx, scene, id, q, m, o, inLayer) {
    ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    if (q.type === 'group') { for (const k of scene.kids(id)) drawNode(ctx, scene, k, m, o); return; }
    if (q.type === 'text') {
      if (!q.fill || !q.layout) return;
      if (q.fs * o.k < 1.2) return;
      ctx.font = fontOf(q); ctx.textBaseline = 'middle'; ctx.textAlign = q.ta === 'center' ? 'center' : q.ta === 'right' ? 'right' : 'left';
      const x = q.ta === 'center' ? q.w / 2 : q.ta === 'right' ? q.w : 0;
      if (q.shadow && !inLayer) applyShadow(ctx, q.shadow, o.k);
      ctx.fillStyle = q.fill.t === 'solid' ? rgba(q.fill.c, q.fill.a) : gradient(ctx, q.fill, q.w, q.h);
      q.layout.lines.forEach((ln, i) => ctx.fillText(ln, x, q.layout.lh * i + q.layout.lh / 2));
      return;
    }
    const path = shapePath(q, scene, id);
    if (q.shadow && !inLayer) applyShadow(ctx, q.shadow, o.k);
    if (q.fill && (q.type !== 'line')) { fillPaint(ctx, q.fill, path, q.w, q.h); if (q.shadow) noShadow(ctx); }
    if (q.stroke && q.sw > 0) {
      ctx.lineWidth = q.sw; ctx.lineCap = q.cap; ctx.lineJoin = q.join; ctx.setLineDash(q.dash ? q.dash.split(/[ ,]+/).map(Number).filter((n) => n >= 0) : []);
      ctx.strokeStyle = q.stroke.t === 'solid' ? rgba(q.stroke.c, q.stroke.a) : gradient(ctx, q.stroke, q.w, q.h); ctx.stroke(path); ctx.setLineDash([]);
    }
    noShadow(ctx);
    if (q.type === 'frame') {
      const kids = scene.kids(id); if (!kids.length) return;
      if (q.clip) { ctx.save(); ctx.clip(path); }
      for (const k of kids) drawNode(ctx, scene, k, m, o);
      if (q.clip) ctx.restore();
    }
  }

  /** dotted infinite grid + background */
  function backdrop(ctx, view, dpr, theme) {
    const W = view.w * dpr, H = view.h * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = theme.canvas; ctx.fillRect(0, 0, W, H);
    let step = 8; while (step * view.z < 14) step *= 2;
    const sp = step * view.z * dpr, x0 = view.x * dpr, y0 = view.y * dpr;
    if (sp < 6) return;
    const cols = Math.ceil(W / sp) + 2, rows = Math.ceil(H / sp) + 2;
    if (cols * rows > 40000) return;
    const sx = Math.floor(-x0 / sp), sy = Math.floor(-y0 / sp), d = Math.max(1, Math.round(1.1 * dpr));
    ctx.fillStyle = theme.dot;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const gi = sx + i, gj = sy + j, major = gi % 8 === 0 && gj % 8 === 0;
      const px = Math.round(x0 + gi * sp), py = Math.round(y0 + gj * sp);
      if (major) { ctx.fillStyle = theme.dotMajor; ctx.fillRect(px - d, py - d, d * 2 + 1, d * 2 + 1); ctx.fillStyle = theme.dot; } else ctx.fillRect(px, py, d, d);
    }
  }
  function drawScene(ctx, scene, view, dpr, theme, opts) {
    backdrop(ctx, view, dpr, theme);
    const k = view.z * dpr, base = [k, 0, 0, k, view.x * dpr, view.y * dpr], vis = view.visible();
    const o = { k, hide: opts && opts.hide, cull: vis, depth: 0, W: Math.round(view.w * dpr), H: Math.round(view.h * dpr) };
    for (const id of scene.roots) drawNode(ctx, scene, id, base, o);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  /** off-screen render of the given layers (or the whole page) at `scale` -> canvas */
  function exportCanvas(scene, ids, scale, background) {
    const info = L.exporter.toSVG(scene, ids, { pad: 0 }), box = info.box;
    const W = Math.max(1, Math.round(box.w * scale)), H = Math.max(1, Math.round(box.h * scale));
    const c = document.createElement('canvas'); c.width = W; c.height = H; const ctx = c.getContext('2d');
    if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, W, H); }
    const base = [scale, 0, 0, scale, -box.x * scale, -box.y * scale], o = { k: scale, depth: 5, W, H };
    const sel = ids && ids.length ? ids.filter((id) => scene.has(id) && !scene.ancestors(id).some((a) => ids.includes(a))) : scene.roots;
    for (const id of scene.paint.filter((i) => sel.includes(i))) { const par = scene.parent(id); drawNode(ctx, scene, id, par ? G.mul(base, scene.W(par)) : base, o); }
    return c;
  }
  L.render = { drawScene, exportCanvas, rgba, fontOf, shapePath };
})();
