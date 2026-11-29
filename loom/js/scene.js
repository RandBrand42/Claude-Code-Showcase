/* LOOM - scene.js : turns the replicated registers into something drawable. Pure.
 *
 * `Scene.build(doc, extra)` resolves property defaults, the parent/child tree, z-order, world matrices and bounds.
 *   extra.over   { id: {prop: value} }  transient previews (my drag in progress, other users' drags) laid over the document
 *   extra.drafts { id: {props} }        objects that exist only as previews (a shape being drawn)
 *
 * Tree rules that make concurrent structure edits safe (all computed from state alone, so every replica agrees):
 *   - siblings are ordered by (pos, id)
 *   - a parent that is missing, or is not a frame/group, counts as "the page"
 *   - if two users drag A into B and B into A at the same time the parents form a cycle; the cycle member with the smallest id
 *     is put back on the page
 *   - an object is alive only if it and every ancestor are not deleted (deleting a group hides its children, undo brings them back)
 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./geom.js') : root.Loom.geom);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Loom = root.Loom || {}; root.Loom.scene = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (G) {
  'use strict';
  const CONTAINERS = { frame: 1, group: 1 };
  const SHAPES = ['frame', 'rect', 'ellipse', 'line', 'polygon', 'star', 'text', 'path', 'group'];
  const solid = (c, a) => ({ t: 'solid', c, a: a === undefined ? 1 : a });
  const COMMON = { x: 0, y: 0, w: 100, h: 100, rot: 0, opacity: 1, visible: true, locked: false, blend: 'normal', blur: 0, shadow: null, name: '', fill: solid('#d9d9d9'), stroke: null, sw: 1, dash: '', cap: 'butt', join: 'miter', radius: 0 };
  const DEFAULTS = {
    frame: { w: 320, h: 400, fill: solid('#ffffff'), clip: true },
    rect: {}, ellipse: {},
    polygon: { sides: 5 }, star: { sides: 5, inner: 0.5 },
    line: { fill: null, stroke: solid('#222222'), sw: 2, closed: false, pts: [], vw: 0, vh: 0 },
    path: { closed: false, pts: [], vw: 0, vh: 0 },
    text: { w: 200, h: 30, text: '', fs: 24, fw: 400, ff: 'sans', ta: 'left', lh: 1.25, fill: solid('#111111') },
    group: {},
  };
  const FONTS = { sans: '"Segoe UI Variable Display","Segoe UI",system-ui,-apple-system,sans-serif', serif: '"Iowan Old Style","Palatino Linotype",Georgia,serif', mono: '"Cascadia Code","SF Mono",Consolas,monospace' };
  const LABEL = { frame: 'Frame', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', polygon: 'Polygon', star: 'Star', text: 'Text', path: 'Vector', group: 'Group' };

  /** text measurement hook: the page installs a canvas-based one; node falls back to an average glyph width */
  const hooks = { measure: (str, p) => str.length * p.fs * 0.55 };
  function layoutText(p) {
    const lines = [], lh = p.fs * p.lh, wrap = p.w > 0;
    for (const para of String(p.text || '').split('\n')) {
      if (!wrap || !para) { lines.push(para); continue; }
      let line = '';
      for (const word of para.split(/(?<=\s)/)) {
        const t = line + word;
        if (line && hooks.measure(t.replace(/\s+$/, ''), p) > p.w) { lines.push(line.replace(/\s+$/, '')); line = word; } else line = t;
      }
      lines.push(line.replace(/\s+$/, ''));
    }
    return { lines, lh, h: Math.max(1, lines.length) * lh };
  }

  /** sub-paths of a shape in its own box coordinates -> [{closed, anchors}] (null for shapes that have no path form) */
  function subpaths(p) {
    switch (p.type) {
      case 'ellipse': return [{ closed: true, anchors: G.ellipseAnchors(p.w, p.h) }];
      case 'polygon': return [{ closed: true, anchors: G.polygonAnchors(p.sides, p.w, p.h, 1) }];
      case 'star': return [{ closed: true, anchors: G.polygonAnchors(p.sides, p.w, p.h, p.inner) }];
      case 'rect': case 'frame': case 'text': return [{ closed: true, anchors: [{ x: 0, y: 0 }, { x: p.w, y: 0 }, { x: p.w, y: p.h }, { x: 0, y: p.h }].map((a) => ({ ...a, hi: null, ho: null })) }];
      case 'line': case 'path': {
        const sx = p.vw > 0 ? p.w / p.vw : 1, sy = p.vh > 0 ? p.h / p.vh : 1;
        const a = (p.pts || []).map((q) => ({ x: q.x * sx, y: q.y * sy, hi: q.hi ? [q.hi[0] * sx, q.hi[1] * sy] : null, ho: q.ho ? [q.ho[0] * sx, q.ho[1] * sy] : null, m: q.m }));
        return a.length ? [{ closed: !!p.closed, anchors: a }] : [];
      }
      default: return null;
    }
  }

  function build(doc, extra) {
    extra = extra || {};
    const over = extra.over || {}, drafts = extra.drafts || {};
    const raw = new Map();
    for (const id of doc.ids()) raw.set(id, doc.props(id));
    for (const id in drafts) if (!raw.has(id)) raw.set(id, { ...drafts[id], deleted: false });
    for (const id in over) { const base = raw.get(id); if (base) raw.set(id, { ...base, ...over[id] }); else if (over[id] && over[id].type) raw.set(id, { ...over[id], deleted: false }); }

    // ---- tree --------------------------------------------------------------------------------------------------------------
    const parent = new Map();
    for (const [id, r] of raw) parent.set(id, r.parent && raw.has(r.parent) && raw.get(r.parent).type in CONTAINERS && r.parent !== id ? r.parent : null);
    const sorted = [...raw.keys()].sort();
    const done = new Set();
    for (const id of sorted) {                      // break parent cycles deterministically
      if (done.has(id)) continue;
      const path = [], onPath = new Map();
      let cur = id;
      while (cur !== null && !done.has(cur)) {
        if (onPath.has(cur)) { const cyc = path.slice(onPath.get(cur)); parent.set(cyc.reduce((a, b) => (a < b ? a : b)), null); break; }
        onPath.set(cur, path.length); path.push(cur); cur = parent.get(cur);
      }
      for (const q of path) done.add(q);
    }
    const aliveMemo = new Map();
    const alive = (id) => {
      let v = aliveMemo.get(id);
      if (v === undefined) { const r = raw.get(id); v = r.deleted !== true && (parent.get(id) === null || alive(parent.get(id))); aliveMemo.set(id, v); }
      return v;
    };
    const kids = new Map(), roots = [];
    for (const [id, r] of raw) {
      if (!alive(id)) continue;
      const par = parent.get(id);
      if (par === null) roots.push(id); else (kids.get(par) || kids.set(par, []).get(par)).push(id);
    }
    const order = (a, b) => { const pa = raw.get(a).pos || '', pb = raw.get(b).pos || ''; return pa < pb ? -1 : pa > pb ? 1 : a < b ? -1 : a > b ? 1 : 0; };
    roots.sort(order); for (const k of kids.values()) k.sort(order);

    // ---- resolved properties -----------------------------------------------------------------------------------------------
    const pcache = new Map();
    function p(id) {
      let v = pcache.get(id);
      if (v) return v;
      const r = raw.get(id), t = r.type;
      v = { ...COMMON, ...(DEFAULTS[t] || {}), id, type: t, parent: parent.get(id) };
      for (const k in r) if (k !== 'parent' && r[k] !== null && r[k] !== undefined) v[k] = r[k];
      for (const k of ['fill', 'stroke', 'shadow']) if (v[k] === false) v[k] = null;   // false = explicitly none (null in a register means "unset")
      if (t === 'text') { v.layout = layoutText(v); v.h = v.layout.h; }
      if (t === 'group') { v.fill = null; v.stroke = null; }
      v.w = Math.max(0, +v.w || 0); v.h = Math.max(0, +v.h || 0);
      pcache.set(id, v); return v;
    }
    const matCache = new Map(), boxCache = new Map(), worldCache = new Map();
    const M = (id) => { let m = matCache.get(id); if (!m) { const q = p(id); m = q.type === 'group' ? G.translate(q.x, q.y) : G.boxMatrix(q.x, q.y, q.w, q.h, q.rot); matCache.set(id, m); } return m; };
    const W = (id) => { let m = worldCache.get(id); if (!m) { const par = parent.get(id); m = par ? G.mul(W(par), M(id)) : M(id); worldCache.set(id, m); } return m; };
    /** the object's own box in its own coordinates (a group's is the union of its children) */
    const lbox = (id) => {
      let b = boxCache.get(id);
      if (b) return b;
      const q = p(id);
      if (q.type === 'group') {
        b = null;
        for (const k of kids.get(id) || []) { const kb = lbox(k); b = G.union(b, G.aabb(G.corners(M(k), kb.x, kb.y, kb.w, kb.h))); }
        b = b || { x: 0, y: 0, w: 0, h: 0 };
      } else b = { x: 0, y: 0, w: q.w, h: q.h };
      boxCache.set(id, b); return b;
    };
    const quad = (id) => { const b = lbox(id); return G.corners(W(id), b.x, b.y, b.w, b.h); };
    const aabb = (id) => G.aabb(quad(id));
    const paint = []; const walk = (id) => { paint.push(id); for (const k of kids.get(id) || []) walk(k); };
    for (const id of roots) walk(id);

    // ---- hit testing -------------------------------------------------------------------------------------------------------
    const fl = new Map();
    function flat(id) {
      const q = p(id); let f = fl.get(id);
      if (!f) {
        const sp = subpaths(q) || [];
        f = sp.map((s) => ({ closed: s.closed, pts: G.flatten(G.segments(s.anchors, s.closed), 0.5) }));
        fl.set(id, f);
      }
      return f;
    }
    const insideClips = (id, pt) => {
      for (let a = parent.get(id); a; a = parent.get(a)) { const q = p(a); if (q.type === 'frame' && q.clip) { const l = G.apply(G.inv(W(a)), pt.x, pt.y); if (l.x < 0 || l.y < 0 || l.x > q.w || l.y > q.h) return false; } }
      return true;
    };
    function hitOne(id, pt, tol) {
      const q = p(id); if (q.type === 'group' || !insideClips(id, pt)) return false;
      const l = G.apply(G.inv(W(id)), pt.x, pt.y), sw = q.stroke ? q.sw / 2 : 0, t = tol + sw;
      switch (q.type) {
        case 'rect': case 'frame': case 'text': return l.x >= -t && l.y >= -t && l.x <= q.w + t && l.y <= q.h + t;
        case 'ellipse': {
          const rx = q.w / 2 + t, ry = q.h / 2 + t; if (rx <= 0 || ry <= 0) return false;
          const dx = (l.x - q.w / 2) / rx, dy = (l.y - q.h / 2) / ry;
          if (q.fill) return dx * dx + dy * dy <= 1;
          const ix = q.w / 2 - t, iy = q.h / 2 - t; const inner = ix > 0 && iy > 0 ? ((l.x - q.w / 2) / ix) ** 2 + ((l.y - q.h / 2) / iy) ** 2 : 2;
          return dx * dx + dy * dy <= 1 && inner >= 1;
        }
        default: {
          for (const s of flat(id)) {
            if (s.closed && q.fill && G.inPolygon(s.pts, l)) return true;
            if (G.distToPolyline(s.pts, l, s.closed) <= t) return true;
          }
          return false;
        }
      }
    }
    /** topmost leaf under a world point (not hidden, not locked) */
    function hit(pt, tol) {
      for (let i = paint.length - 1; i >= 0; i--) {
        const id = paint[i], q = p(id);
        if (!q.visible || q.locked || q.type === 'group') continue;
        let ok = true; for (let a = parent.get(id); a; a = parent.get(a)) { const aq = p(a); if (!aq.visible || aq.locked) { ok = false; break; } }
        if (ok && hitOne(id, pt, tol || 0)) return id;
      }
      return null;
    }
    /** what a click selects: climb to the outermost group (unless `deep`) */
    function target(leaf, deep) {
      if (!leaf || deep) return leaf;
      let t = leaf; for (let a = parent.get(leaf); a; a = parent.get(a)) if (p(a).type === 'group') t = a;
      return t;
    }
    const ancestors = (id) => { const out = []; for (let a = parent.get(id); a; a = parent.get(a)) out.push(a); return out; };
    const isAncestor = (a, id) => ancestors(id).includes(a);

    return {
      raw, roots, paint, p, M, W, lbox, quad, aabb, hit, target, ancestors, isAncestor, flat,
      has: (id) => raw.has(id) && alive(id),
      kids: (id) => (id ? kids.get(id) || [] : roots),
      parent: (id) => parent.get(id),
      subpaths: (id) => subpaths(p(id)),
      siblings: (id) => (parent.get(id) ? kids.get(parent.get(id)) : roots),
      name: (id) => p(id).name || LABEL[p(id).type] || 'Layer',
      /** the canonical paint order as text - identical on every converged replica */
      signature: () => JSON.stringify(paint.map((id) => [id, parent.get(id)])),
    };
  }

  return { build, hooks, layoutText, subpaths, DEFAULTS, COMMON, FONTS, LABEL, SHAPES, CONTAINERS, solid };
});
