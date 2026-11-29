/* LOOM - export.js : scene -> standalone SVG string. Pure. (PNG export lives in render.js: it re-draws the same scene on a canvas.) */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('./geom.js') : root.Loom.geom, isNode ? require('./scene.js') : root.Loom.scene);
  if (isNode) module.exports = api; else { root.Loom = root.Loom || {}; root.Loom.exporter = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (G, S) {
  'use strict';
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const n = (v) => String(Math.round(v * 1000) / 1000);
  const mat = (m) => 'matrix(' + m.map(n).join(' ') + ')';

  function pathData(anchors, closed) {
    if (!anchors.length) return '';
    let d = 'M' + n(anchors[0].x) + ' ' + n(anchors[0].y);
    for (const s of G.segments(anchors, closed)) d += G.isStraight(s) ? 'L' + n(s.p3.x) + ' ' + n(s.p3.y) : 'C' + n(s.c1.x) + ' ' + n(s.c1.y) + ' ' + n(s.c2.x) + ' ' + n(s.c2.y) + ' ' + n(s.p3.x) + ' ' + n(s.p3.y);
    return d + (closed ? 'Z' : '');
  }

  /**
   * ids: the layers to export (null = the whole page). opts.pad: extra margin. Returns {svg, width, height}.
   */
  function toSVG(scene, ids, opts) {
    opts = opts || {};
    const sel = ids && ids.length ? ids.filter((id) => scene.has(id) && !scene.ancestors(id).some((a) => ids.includes(a))) : scene.roots.slice();
    const ordered = scene.paint.filter((id) => sel.includes(id));
    let box = null;
    for (const id of ordered) {
      const q = scene.p(id), b = scene.aabb(id), fx = (q.shadow ? q.shadow.b * 2 + Math.max(Math.abs(q.shadow.x), Math.abs(q.shadow.y)) : 0) + (q.blur || 0) * 2 + (q.stroke ? q.sw / 2 : 0);
      box = G.union(box, { x: b.x - fx, y: b.y - fx, w: b.w + fx * 2, h: b.h + fx * 2 });
    }
    const pad = opts.pad === undefined ? 0 : opts.pad;
    if (!box) box = { x: 0, y: 0, w: 100, h: 100 };
    box = { x: Math.floor(box.x) - pad, y: Math.floor(box.y) - pad, w: Math.ceil(box.w) + pad * 2 + 1, h: Math.ceil(box.h) + pad * 2 + 1 };
    const defs = []; let uid = 0;

    const paint = (pnt, w, h, kind) => {            // -> attribute string for fill / stroke
      if (!pnt) return kind + '="none"';
      if (pnt.t === 'solid') return kind + '="' + esc(pnt.c) + '"' + (pnt.a < 1 ? ' ' + kind + '-opacity="' + n(pnt.a) + '"' : '');
      const id = 'g' + ++uid, stops = (pnt.stops || []).map((s) => '<stop offset="' + n(s.o) + '" stop-color="' + esc(s.c) + '"' + (s.a !== undefined && s.a < 1 ? ' stop-opacity="' + n(s.a) + '"' : '') + '/>').join('');
      if (pnt.t === 'lin') { const l = G.gradientLine(w, h, pnt.angle || 0); defs.push('<linearGradient id="' + id + '" gradientUnits="userSpaceOnUse" x1="' + n(l.x1) + '" y1="' + n(l.y1) + '" x2="' + n(l.x2) + '" y2="' + n(l.y2) + '">' + stops + '</linearGradient>'); }
      else defs.push('<radialGradient id="' + id + '" gradientUnits="userSpaceOnUse" cx="' + n(w / 2) + '" cy="' + n(h / 2) + '" r="' + n(Math.max(w, h) / 2) + '" gradientTransform="translate(' + n(w / 2) + ' ' + n(h / 2) + ') scale(' + n(w / Math.max(w, h, 1e-6)) + ' ' + n(h / Math.max(w, h, 1e-6)) + ') translate(' + n(-w / 2) + ' ' + n(-h / 2) + ')">' + stops + '</radialGradient>');
      return kind + '="url(#' + id + ')"';
    };
    const strokeAttrs = (q) => (q.stroke ? paint(q.stroke, q.w, q.h, 'stroke') + ' stroke-width="' + n(q.sw) + '"' + (q.dash ? ' stroke-dasharray="' + esc(q.dash) + '"' : '') + (q.cap !== 'butt' ? ' stroke-linecap="' + q.cap + '"' : '') + (q.join !== 'miter' ? ' stroke-linejoin="' + q.join + '"' : '') : '');
    const shapeAttrs = (q) => paint(q.fill, q.w, q.h, 'fill') + ' ' + strokeAttrs(q);

    function geometry(q, id) {
      switch (q.type) {
        case 'rect': { const r = Math.min(q.radius || 0, q.w / 2, q.h / 2); return '<rect width="' + n(q.w) + '" height="' + n(q.h) + '"' + (r ? ' rx="' + n(r) + '"' : '') + ' ' + shapeAttrs(q) + '/>'; }
        case 'ellipse': return '<ellipse cx="' + n(q.w / 2) + '" cy="' + n(q.h / 2) + '" rx="' + n(q.w / 2) + '" ry="' + n(q.h / 2) + '" ' + shapeAttrs(q) + '/>';
        case 'text': {
          const lay = q.layout, x = q.ta === 'center' ? q.w / 2 : q.ta === 'right' ? q.w : 0, anchor = q.ta === 'center' ? 'middle' : q.ta === 'right' ? 'end' : 'start';
          const tspans = lay.lines.map((ln, i) => '<tspan x="' + n(x) + '" y="' + n(lay.lh * i + lay.lh * 0.5) + '" dominant-baseline="central">' + (ln ? esc(ln) : '&#8203;') + '</tspan>').join('');
          return '<text font-family="' + esc(S.FONTS[q.ff] || S.FONTS.sans) + '" font-size="' + n(q.fs) + '" font-weight="' + q.fw + '" text-anchor="' + anchor + '" ' + paint(q.fill, q.w, q.h, 'fill') + (q.stroke ? ' ' + strokeAttrs(q) : '') + ' xml:space="preserve">' + tspans + '</text>';
        }
        default: {
          const sp = scene.subpaths(id) || []; if (!sp.length) return '';
          return '<path d="' + sp.map((s) => pathData(s.anchors, s.closed)).join('') + '" ' + shapeAttrs(q) + '/>';
        }
      }
    }
    function effects(q) {
      const parts = [];
      if (q.blur > 0) parts.push('<feGaussianBlur stdDeviation="' + n(q.blur / 2) + '"/>');
      if (q.shadow) parts.push('<feDropShadow dx="' + n(q.shadow.x) + '" dy="' + n(q.shadow.y) + '" stdDeviation="' + n(q.shadow.b / 2) + '" flood-color="' + esc(q.shadow.c) + '" flood-opacity="' + n(q.shadow.a === undefined ? 0.3 : q.shadow.a) + '"/>');
      if (!parts.length) return '';
      const id = 'f' + ++uid; defs.push('<filter id="' + id + '" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">' + parts.join('') + '</filter>');
      return ' filter="url(#' + id + ')"';
    }
    function emit(id, m) {
      const q = scene.p(id); if (!q.visible) return '';
      let attrs = ' transform="' + mat(m) + '" data-name="' + esc(scene.name(id)) + '"';
      if (q.opacity < 1) attrs += ' opacity="' + n(q.opacity) + '"';
      if (q.blend && q.blend !== 'normal') attrs += ' style="mix-blend-mode:' + q.blend + '"';
      attrs += effects(q);
      let inner = '';
      if (q.type === 'frame') {
        const r = Math.min(q.radius || 0, q.w / 2, q.h / 2), rr = r ? ' rx="' + n(r) + '"' : '';
        inner = '<rect width="' + n(q.w) + '" height="' + n(q.h) + '"' + rr + ' ' + shapeAttrs(q) + '/>';
        let kids = scene.kids(id).map((k) => emit(k, scene.M(k))).join('');
        if (q.clip && kids) { const cid = 'c' + ++uid; defs.push('<clipPath id="' + cid + '"><rect width="' + n(q.w) + '" height="' + n(q.h) + '"' + rr + '/></clipPath>'); kids = '<g clip-path="url(#' + cid + ')">' + kids + '</g>'; }
        inner += kids;
      } else if (q.type === 'group') inner = scene.kids(id).map((k) => emit(k, scene.M(k))).join('');
      else inner = geometry(q, id);
      return '<g' + attrs + '>' + inner + '</g>';
    }
    const shift = G.translate(-box.x, -box.y);
    const body = ordered.map((id) => emit(id, G.mul(shift, scene.W(id)))).join('\n');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + box.w + '" height="' + box.h + '" viewBox="0 0 ' + box.w + ' ' + box.h + '">' + (defs.length ? '<defs>' + defs.join('') + '</defs>' : '') + '\n' + body + '\n</svg>\n';
    return { svg, width: box.w, height: box.h, box };
  }
  return { toSVG, pathData, esc };
});
