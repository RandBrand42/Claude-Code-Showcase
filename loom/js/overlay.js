/* LOOM - overlay.js : everything drawn *over* the canvas as SVG - selection boxes and handles, snapping guides, frame labels, the pen
 * preview, vector-edit anchors, the marquee and other people's cursors and selections. It is re-generated per frame from state. */
(function () {
  'use strict';
  const L = (window.Loom = window.Loom || {}), G = L.geom, X = L.exporter;
  const esc = X.esc, f = (n) => Math.round(n * 10) / 10;
  const smooth = new Map();     // peer id -> {x, y} drawn position (eased towards the real one)
  let labelRects = [];

  /** screen-space geometry of the current selection (shared with the tools for handle hit-testing) */
  function geometry(store, scene, view) {
    const ids = L.actions.topmost(scene, store.selection).filter((id) => scene.has(id));
    if (!ids.length) return null;
    const S = (p) => view.toScreen(p.x, p.y);
    let quad, rot = 0, single = null;
    if (ids.length === 1 && scene.p(ids[0]).type !== 'group') { single = ids[0]; quad = scene.quad(single).map(S); rot = G.angleOf(scene.W(single)); }
    else { let b = null; for (const id of ids) b = G.union(b, scene.aabb(id)); quad = [S({ x: b.x, y: b.y }), S({ x: b.x + b.w, y: b.y }), S({ x: b.x + b.w, y: b.y + b.h }), S({ x: b.x, y: b.y + b.h })]; }
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }), [nw, ne, se, sw] = quad;
    const w = Math.hypot(ne.x - nw.x, ne.y - nw.y), h = Math.hypot(sw.x - nw.x, sw.y - nw.y);
    const handles = [{ id: 'nw', ...nw, hx: -1, hy: -1 }, { id: 'ne', ...ne, hx: 1, hy: -1 }, { id: 'se', ...se, hx: 1, hy: 1 }, { id: 'sw', ...sw, hx: -1, hy: 1 }];
    if (w > 26) handles.push({ id: 'n', ...mid(nw, ne), hx: 0, hy: -1 }, { id: 's', ...mid(sw, se), hx: 0, hy: 1 });
    if (h > 26 || (single && scene.p(single).type === 'text')) handles.push({ id: 'w', ...mid(nw, sw), hx: -1, hy: 0 }, { id: 'e', ...mid(ne, se), hx: 1, hy: 0 });
    const c = mid(nw, se);
    if (single && scene.p(single).type === 'text') handles.splice(0, handles.length, ...handles.filter((q) => q.hy === 0));   // text only resizes its width
    return { ids, single, quad, handles, corners: quad, rot, center: c, w, h };
  }

  function arrow(x, y, color, name) {
    const w = Math.max(24, name.length * 6.6 + 14);
    return `<g class="cursor-tag" transform="translate(${f(x)} ${f(y)})"><path d="M0 0L0 15.5 4.2 11.8 7 18.2 9.6 17.1 6.8 10.8 12.2 10.6Z" fill="${color}" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/>` +
      `<rect x="10" y="15" width="${w}" height="19" rx="9.5" fill="${color}"/><text x="${10 + w / 2}" y="28.2" text-anchor="middle">${esc(name)}</text></g>`;
  }
  const quadPath = (q) => `M${q.map((p) => f(p.x) + ' ' + f(p.y)).join('L')}Z`;

  function draw(svg, store, scene, view, ts, now) {
    const S = (p) => view.toScreen(p.x, p.y), out = [], coarse = ts && ts.coarse, hs = coarse ? 7 : 4.5;
    labelRects = [];
    // frame labels
    for (const id of scene.paint) {
      const q = scene.p(id); if (q.type !== 'frame' || scene.parent(id) || !q.visible) continue;
      const b = scene.quad(id).map(S), sel = store.selection.includes(id), name = scene.name(id);
      const x = Math.min(b[0].x, b[3].x), y = Math.min(b[0].y, b[1].y);
      if (y < -20 || x > view.w || x < -view.w * 2) continue;
      const maxW = Math.max(30, Math.abs(b[1].x - b[0].x)), shown = name.length * 6.4 > maxW ? name.slice(0, Math.max(2, Math.floor(maxW / 6.4) - 1)) + '...' : name;
      labelRects.push({ id, x, y: y - 20, w: Math.min(maxW, name.length * 6.4 + 8), h: 18 });
      out.push(`<text class="flabel${sel ? ' sel' : ''}" x="${f(x)}" y="${f(y - 7)}">${esc(shown)}</text>`);
    }
    // hover outline
    if (ts && ts.hover && scene.has(ts.hover) && !store.selection.includes(ts.hover) && !(ts.drag)) out.push(`<path class="hover-box" d="${quadPath(scene.quad(ts.hover).map(S))}"/>`);
    // other people's selections
    for (const p of store.peers.values()) {
      for (const id of p.sel || []) if (scene.has(id)) {
        const q = scene.quad(id).map(S), min = q.reduce((a, c) => (c.y < a.y || (c.y === a.y && c.x < a.x) ? c : a), q[0]);
        out.push(`<path d="${quadPath(q)}" fill="${p.color}" fill-opacity=".06" stroke="${p.color}" stroke-width="1.5" stroke-dasharray="${p.live && p.live[id] ? '' : '0'}"/>`);
        if (id === p.sel[0]) { const w = p.name.length * 6.2 + 12; out.push(`<g transform="translate(${f(min.x)} ${f(min.y - 18)})"><rect width="${w}" height="16" rx="4" fill="${p.color}"/><text x="${w / 2}" y="11.6" text-anchor="middle" fill="#fff" class="tag" style="font:700 10px var(--font)">${esc(p.name)}</text></g>`); }
      }
    }
    // my selection
    const geo = geometry(store, scene, view);
    if (ts && ts.edit) {
      const e = ts.edit, anchors = editAnchors(scene, e.id, view);
      if (anchors) {
        out.push(`<path class="sel-box" d="${quadPath(scene.quad(e.id).map(S))}" opacity=".35"/>`);
        for (const a of anchors) {
          const sel = e.sel.has(a.i);
          if (a.hi && (sel || e.showAll)) out.push(`<line class="hline" x1="${f(a.p.x)}" y1="${f(a.p.y)}" x2="${f(a.hi.x)}" y2="${f(a.hi.y)}"/><circle class="hdot" cx="${f(a.hi.x)}" cy="${f(a.hi.y)}" r="${coarse ? 6 : 4}"/>`);
          if (a.ho && (sel || e.showAll)) out.push(`<line class="hline" x1="${f(a.p.x)}" y1="${f(a.p.y)}" x2="${f(a.ho.x)}" y2="${f(a.ho.y)}"/><circle class="hdot" cx="${f(a.ho.x)}" cy="${f(a.ho.y)}" r="${coarse ? 6 : 4}"/>`);
        }
        for (const a of anchors) out.push(`<rect class="anchor${e.sel.has(a.i) ? ' sel' : ''}" x="${f(a.p.x - hs)}" y="${f(a.p.y - hs)}" width="${hs * 2}" height="${hs * 2}" rx="${a.smooth ? hs : 1.5}"/>`);
      }
    } else if (geo) {
      if (geo.ids.length > 1) for (const id of geo.ids) out.push(`<path class="hover-box" style="opacity:.9;stroke-width:1" d="${quadPath(scene.quad(id).map(S))}"/>`);
      out.push(`<path class="sel-box" d="${quadPath(geo.quad)}"/>`);
      if (!(ts && ts.drag && ts.drag.kind === 'draw')) {
        const locked = geo.ids.every((id) => scene.p(id).locked);
        if (!locked) for (const h of geo.handles) out.push(`<rect class="handle" x="${f(h.x - hs)}" y="${f(h.y - hs)}" width="${hs * 2}" height="${hs * 2}" rx="2"/>`);
        const lo = geo.quad[2], lw = geo.ids.length === 1 && geo.single ? scene.p(geo.single) : null;
        const label = lw ? `${Math.round(lw.w)} x ${Math.round(lw.h)}` : (() => { let b = null; for (const id of geo.ids) b = G.union(b, scene.aabb(id)); return `${Math.round(b.w)} x ${Math.round(b.h)}`; })();
        const cx = (geo.quad[2].x + geo.quad[3].x) / 2, cy = Math.max(geo.quad[2].y, geo.quad[3].y) + 16, tw = label.length * 6.2 + 14;
        void lo; out.push(`<g transform="translate(${f(cx - tw / 2)} ${f(cy)})" style="pointer-events:none"><rect width="${tw}" height="18" rx="5" fill="var(--accent)"/><text x="${tw / 2}" y="12.6" text-anchor="middle" fill="var(--accent-ink)" class="tag">${label}</text></g>`);
      }
    }
    // snapping guides
    if (ts && ts.guides) for (const g of ts.guides) {
      if (g.type === 'line') {
        if (g.axis === 'x') { const a = view.toScreen(g.v, g.a), b = view.toScreen(g.v, g.b); out.push(`<line class="guide" x1="${f(a.x) + .5}" y1="${f(a.y) - 6}" x2="${f(b.x) + .5}" y2="${f(b.y) + 6}"/>`); }
        else { const a = view.toScreen(g.a, g.v), b = view.toScreen(g.b, g.v); out.push(`<line class="guide" x1="${f(a.x) - 6}" y1="${f(a.y) + .5}" x2="${f(b.x) + 6}" y2="${f(b.y) + .5}"/>`); }
      } else if (g.type === 'gap') {
        for (const s of g.gaps) {
          const a = g.axis === 'x' ? view.toScreen(s.from, s.at) : view.toScreen(s.at, s.from), b = g.axis === 'x' ? view.toScreen(s.to, s.at) : view.toScreen(s.at, s.to), n = Math.round(s.to - s.from);
          const tick = g.axis === 'x' ? `M${f(a.x)} ${f(a.y - 4)}V${f(a.y + 4)}M${f(b.x)} ${f(b.y - 4)}V${f(b.y + 4)}` : `M${f(a.x - 4)} ${f(a.y)}H${f(a.x + 4)}M${f(b.x - 4)} ${f(b.y)}H${f(b.x + 4)}`;
          out.push(`<path class="guide-x" d="M${f(a.x)} ${f(a.y)}L${f(b.x)} ${f(b.y)}${tick}"/><text class="gap-t" x="${f((a.x + b.x) / 2)}" y="${f((a.y + b.y) / 2) - 5}" text-anchor="middle">${n}</text>`);
        }
      }
    }
    if (ts && ts.angleTag) out.push(`<g transform="translate(${f(ts.angleTag.x + 14)} ${f(ts.angleTag.y + 14)})"><rect width="44" height="18" rx="5" fill="var(--accent)"/><text x="22" y="12.6" text-anchor="middle" fill="var(--accent-ink)" class="tag">${Math.round(ts.angleTag.deg)}&#176;</text></g>`);
    if (ts && ts.marquee) { const m = ts.marquee; out.push(`<rect class="marquee" x="${f(Math.min(m.x0, m.x1))}" y="${f(Math.min(m.y0, m.y1))}" width="${f(Math.abs(m.x1 - m.x0))}" height="${f(Math.abs(m.y1 - m.y0))}"/>`); }
    // pen preview
    if (ts && ts.pen && ts.pen.anchors.length) {
      const pen = ts.pen, a = pen.anchors.map((q) => ({ ...q, ...S(q), hi: q.hi && S({ x: q.x + q.hi[0], y: q.y + q.hi[1] }), ho: q.ho && S({ x: q.x + q.ho[0], y: q.y + q.ho[1] }) }));
      let d = `M${f(a[0].x)} ${f(a[0].y)}`;
      for (let i = 1; i < a.length; i++) d += `C${f((a[i - 1].ho || a[i - 1]).x)} ${f((a[i - 1].ho || a[i - 1]).y)} ${f((a[i].hi || a[i]).x)} ${f((a[i].hi || a[i]).y)} ${f(a[i].x)} ${f(a[i].y)}`;
      out.push(`<path class="pen-line" d="${d}"/>`);
      if (pen.cursor && !pen.dragging) { const l = a[a.length - 1], c = S(pen.cursor); out.push(`<path class="pen-ghost" d="M${f(l.x)} ${f(l.y)}C${f((l.ho || l).x)} ${f((l.ho || l).y)} ${f(c.x)} ${f(c.y)} ${f(c.x)} ${f(c.y)}"/>`); }
      for (const q of a) { if (q.hi) out.push(`<line class="hline" x1="${f(q.x)}" y1="${f(q.y)}" x2="${f(q.hi.x)}" y2="${f(q.hi.y)}"/><circle class="hdot" cx="${f(q.hi.x)}" cy="${f(q.hi.y)}" r="3.5"/>`); if (q.ho) out.push(`<line class="hline" x1="${f(q.x)}" y1="${f(q.y)}" x2="${f(q.ho.x)}" y2="${f(q.ho.y)}"/><circle class="hdot" cx="${f(q.ho.x)}" cy="${f(q.ho.y)}" r="3.5"/>`); }
      a.forEach((q, i) => out.push(`<rect class="anchor${i === a.length - 1 ? ' sel' : ''}" x="${f(q.x - 4.5)}" y="${f(q.y - 4.5)}" width="9" height="9" rx="1.5"/>`));
      if (pen.anchors.length > 2 && pen.nearFirst) out.push(`<circle cx="${f(a[0].x)}" cy="${f(a[0].y)}" r="9" fill="none" stroke="var(--accent)" stroke-width="2"/>`);
    }
    // remote cursors (eased)
    let moving = false;
    for (const p of store.peers.values()) {
      if (!p.cursor) continue;
      const t = S(p.cursor); let s = smooth.get(p.id);
      if (!s) { s = { x: t.x, y: t.y }; smooth.set(p.id, s); }
      const dx = t.x - s.x, dy = t.y - s.y;
      if (Math.abs(dx) + Math.abs(dy) > 0.3) { s.x += dx * 0.35; s.y += dy * 0.35; moving = true; } else { s.x = t.x; s.y = t.y; }
      out.push(arrow(s.x, s.y, p.color, p.name));
    }
    for (const id of smooth.keys()) if (!store.peers.has(id)) smooth.delete(id);
    svg.innerHTML = out.join('');
    return moving;
  }

  /** screen positions of a path's anchors and handles (for drawing and hit-testing) */
  function editAnchors(scene, id, view) {
    if (!scene.has(id)) return null;
    const sp = scene.subpaths(id); if (!sp || !sp[0]) return null;
    const W = scene.W(id), P = (x, y) => { const w = G.apply(W, x, y); return view.toScreen(w.x, w.y); };
    return sp[0].anchors.map((a, i) => ({ i, p: P(a.x, a.y), hi: a.hi ? P(a.x + a.hi[0], a.y + a.hi[1]) : null, ho: a.ho ? P(a.x + a.ho[0], a.y + a.ho[1]) : null, smooth: !!(a.hi || a.ho), m: a.m }));
  }
  L.overlay = { draw, geometry, editAnchors, labels: () => labelRects };
})();
