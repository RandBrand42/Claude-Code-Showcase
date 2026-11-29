/* LOOM - tools.js : pointer interaction. One pointer state machine for every tool:
 *   move/select (click, shift, marquee, drag, alt-drag copies, resize, rotate, snapping), shape drawing, the pen (anchors + curve handles),
 *   vector editing, inline text editing, pan (space / middle / hand / two fingers), wheel and pinch zoom.
 * Gestures are previewed through transient overrides (store.setOver) and committed as one undoable transaction on release. */
(function () {
  'use strict';
  const L = (window.Loom = window.Loom || {}), G = L.geom, A = L.actions, store = L.store, view = L.view;
  const stage = document.getElementById('stage'), te = document.getElementById('te'), hintEl = document.getElementById('hint');
  const state = { hover: null, guides: null, marquee: null, pen: null, edit: null, drag: null, angleTag: null, coarse: false, space: false };
  let tool = 'v', rect = stage.getBoundingClientRect(), last = { t: 0, x: 0, y: 0 }, textEdit = null, drawN = 0;
  const pointers = new Map();
  let pinch = null;
  const PALETTE = ['#7c9cff', '#ffb454', '#46e0b8', '#ff7f9d', '#b58cff', '#6fd0ff'];
  const TOOLS = [['v', 'move', 'Move', 'V'], ['f', 'frame', 'Frame', 'F'], ['r', 'rect', 'Rectangle', 'R'], ['o', 'ellipse', 'Ellipse', 'O'], ['l', 'line', 'Line', 'L'], ['y', 'polygon', 'Polygon', 'Y'], ['s', 'star', 'Star', 'S'], ['p', 'pen', 'Pen (Bezier)', 'P'], ['t', 'text', 'Text', 'T'], ['h', 'hand', 'Hand', 'H']];
  const HINTS = { p: 'Click for corners, drag for curves. Click the first point to close. Enter finishes.', t: 'Click to type, or drag a text box.', l: 'Drag to draw. Hold Shift for 45 degree steps.', h: 'Drag to pan the canvas.', f: 'Drag to draw a frame. Layers dropped inside move with it.' };
  const dirty = () => { if (L.app) L.app.dirty(); };
  const pos = (e) => ({ x: e.clientX - rect.left, y: e.clientY - rect.top });
  const world = (p) => view.toWorld(p.x, p.y);
  const sdist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const thr = () => 6 / view.z;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const fakeTx = (over) => ({ doc: store.doc, set: (id, k, v) => { (over[id] = over[id] || {})[k] = v; } });

  // ---- tool selection ----------------------------------------------------------------------------------------------------------------
  function setTool(t) {
    if (tool === 'p' && t !== 'p') finishPen();
    if (textEdit) finishText(true);
    if (t !== 'v') exitEdit();
    tool = t; store.me.tool = t; state.hover = null;
    document.querySelectorAll('.tool').forEach((b) => { const on = b.dataset.tool === t; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    stage.style.cursor = cursorFor();
    hint(HINTS[t]); dirty();
  }
  let hintT = 0;
  function hint(msg) { if (!msg) { hintEl.classList.remove('show'); return; } hintEl.textContent = msg; hintEl.classList.add('show'); clearTimeout(hintT); hintT = setTimeout(() => hintEl.classList.remove('show'), 4200); }
  const cursorFor = () => (state.space || tool === 'h' ? (state.drag && state.drag.kind === 'pan' ? 'grabbing' : 'grab') : tool === 'v' ? 'default' : tool === 't' ? 'text' : 'crosshair');
  const ROT_CUR = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M19 12a7 7 0 11-2.1-5" fill="none" stroke="#fff" stroke-width="4.2" stroke-linecap="round"/><path d="M19 12a7 7 0 11-2.1-5" fill="none" stroke="#111" stroke-width="2" stroke-linecap="round"/><path d="M13.5 3.5l4 3-3.2 3.3" fill="none" stroke="#111" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>')}") 12 12, grab`;
  const RES_CUR = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];
  function resizeCursor(h, rot) { const base = { e: 0, w: 0, se: 1, nw: 1, s: 2, n: 2, sw: 3, ne: 3 }[h.id]; return RES_CUR[(base + Math.round((((rot % 180) + 180) % 180) / 45)) % 4]; }

  // ---- hit helpers -------------------------------------------------------------------------------------------------------------------
  function hitHandle(geo, p) {
    const R = state.coarse ? 16 : 9;
    for (const h of geo.handles) if (Math.hypot(h.x - p.x, h.y - p.y) <= R) return { kind: 'resize', h };
    const inside = G.inPolygon(geo.quad, p);
    if (!inside) for (const c of geo.corners) if (Math.hypot(c.x - p.x, c.y - p.y) <= (state.coarse ? 34 : 26)) return { kind: 'rotate' };
    return null;
  }
  const frameAt = (sc, w, skip) => {
    for (let i = sc.paint.length - 1; i >= 0; i--) {
      const id = sc.paint[i], q = sc.p(id); if (q.type !== 'frame' || !q.visible || q.locked || (skip && (skip.includes(id) || skip.some((s) => sc.isAncestor(s, id))))) continue;
      const l = G.apply(G.inv(sc.W(id)), w.x, w.y); if (l.x >= 0 && l.y >= 0 && l.x <= q.w && l.y <= q.h) return id;
    }
    return null;
  };
  const toParent = (sc, parent, pt) => (parent ? G.apply(G.inv(sc.W(parent)), pt.x, pt.y) : pt);
  function snapTargets(sc, exclude) {
    const vis = view.visible(), pad = 200 / view.z, out = [], ex = new Set(exclude);
    for (const id of sc.paint) {
      if (ex.has(id) || sc.ancestors(id).some((a) => ex.has(a))) continue;
      const q = sc.p(id); if (!q.visible) continue; const b = sc.aabb(id);
      if (b.x > vis.x + vis.w + pad || b.y > vis.y + vis.h + pad || b.x + b.w < vis.x - pad || b.y + b.h < vis.y - pad) continue;
      out.push(b); if (out.length > 500) break;
    }
    return out;
  }
  const moveable = (sc) => A.topmost(sc, store.selection).filter((id) => !sc.p(id).locked);

  // ---- pointer down -------------------------------------------------------------------------------------------------------------------
  function onDown(e) {
    if (e.target.closest('#toolbar, .zoom, #minimap, #te, .hint')) return;
    if (e.pointerType === 'mouse' && e.button > 1) return;
    state.coarse = e.pointerType === 'touch';
    rect = stage.getBoundingClientRect(); stage.focus({ preventScroll: true });
    const p = pos(e); pointers.set(e.pointerId, { x: p.x, y: p.y });
    try { stage.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
    if (L.picker.isOpen()) L.picker.close();
    if (pointers.size === 2) { startPinch(); return; }
    if (pointers.size > 2) return;
    if (textEdit) finishText(true);
    const w = world(p), now = performance.now(), dbl = now - last.t < 380 && sdist(p, last) < 7; last = { t: dbl ? 0 : now, x: p.x, y: p.y };
    if (e.button === 1 || state.space || tool === 'h') { state.drag = { kind: 'pan', x: p.x, y: p.y }; stage.style.cursor = 'grabbing'; return; }
    if (dbl && tool === 'v') { onDouble(e, p, w); return; }
    switch (tool) {
      case 'v': downSelect(e, p, w); break;
      case 'p': downPen(e, p, w); break;
      case 't': downDraw(e, p, w); break;
      default: downDraw(e, p, w);
    }
  }
  function downSelect(e, p, w) {
    const sc = store.scene();
    if (state.edit && downEdit(e, p, w, sc)) return;
    if (state.edit) exitEdit();
    const geo = L.overlay.geometry(store, sc, view);
    if (geo && !geo.ids.every((id) => sc.p(id).locked)) {
      const h = hitHandle(geo, p);
      if (h) { if (h.kind === 'resize') startResize(geo, h.h, p, w, e); else startRotate(geo, p, w); return; }
    }
    const lab = L.overlay.labels().find((r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h + 4);
    let hit = lab ? lab.id : sc.target(sc.hit(w, 3 / view.z), e.ctrlKey || e.metaKey);
    if (hit && lab) { store.select([hit]); startMove(p, w, e); return; }
    if (hit) {
      const was = store.selection.includes(hit);
      if (e.shiftKey) { if (!was) store.select([...store.selection, hit]); } else if (!was) store.select([hit]);
      startMove(p, w, e); state.drag.toggleOff = e.shiftKey && was ? hit : null;
    } else {
      const scope = frameAt(sc, w); if (!e.shiftKey) store.select([]);
      state.drag = { kind: 'marquee', x0: p.x, y0: p.y, base: e.shiftKey ? store.selection.slice() : [], scope, sc, touchPan: state.coarse };
      if (state.coarse) state.drag.kind = 'pan', state.drag.x = p.x, state.drag.y = p.y;
    }
    dirty();
  }
  function startMove(p, w, e) {
    const sc = store.scene(), ids = moveable(sc);
    if (!ids.length) { state.drag = { kind: 'none' }; return; }
    let b0 = null; for (const id of ids) b0 = G.union(b0, sc.aabb(id));
    state.drag = { kind: 'move', p0: p, w0: w, ids, sc, b0, alt: e.altKey, dupDone: false, moved: false, targets: null, over: {} };
  }
  function startResize(geo, h, p, w, e) {
    const sc = store.scene(), ids = geo.ids; let b0 = null; for (const id of ids) b0 = G.union(b0, sc.aabb(id));
    state.drag = { kind: 'resize', h, ids, sc, b0, single: geo.single, base: geo.single ? clone(sc.p(geo.single)) : null, parentW: geo.single && sc.parent(geo.single) ? sc.W(sc.parent(geo.single)) : G.ident(), targets: null, moved: false, e0: e.shiftKey };
  }
  function startRotate(geo, p, w) {
    const sc = store.scene(), ids = geo.ids; let b0 = null; for (const id of ids) b0 = G.union(b0, sc.aabb(id));
    const pivot = geo.single ? G.apply(sc.W(geo.single), sc.p(geo.single).w / 2, sc.p(geo.single).h / 2) : { x: b0.x + b0.w / 2, y: b0.y + b0.h / 2 };
    state.drag = { kind: 'rotate', ids, sc, pivot, a0: Math.atan2(w.y - pivot.y, w.x - pivot.x) / G.RAD, rot0: geo.single ? sc.p(geo.single).rot : 0, single: !!geo.single, moved: false };
    stage.style.cursor = ROT_CUR;
  }

  // ---- drawing shapes -------------------------------------------------------------------------------------------------------------------
  function downDraw(e, p, w) {
    const sc = store.scene(), parent = frameAt(sc, w);
    let s = w; if (!e.ctrlKey) { const r = G.snapMove({ x: w.x, y: w.y, w: 0, h: 0 }, snapTargets(sc, []), thr()); s = { x: w.x + r.dx, y: w.y + r.dy }; }
    state.drag = { kind: 'draw', tool, id: A.newId(store.doc), start: s, parent, sc, p0: p, moved: false };
  }
  function styleFor(t) {
    const fill = { t: 'solid', c: PALETTE[drawN % PALETTE.length], a: 1 };
    switch (t) {
      case 'f': return { type: 'frame', name: 'Frame', fill: { t: 'solid', c: '#ffffff', a: 1 }, clip: true };
      case 'r': return { type: 'rect', fill, radius: 0 }; case 'o': return { type: 'ellipse', fill };
      case 'y': return { type: 'polygon', fill, sides: 5 }; case 's': return { type: 'star', fill, sides: 5, inner: 0.45 };
      case 'l': return { type: 'line', fill: false, stroke: { t: 'solid', c: '#1d1f24', a: 1 }, sw: 2, cap: 'round', pts: [], closed: false };
      case 't': return { type: 'text', text: '', fs: 24, fw: 500, ff: 'sans', ta: 'left', fill: { t: 'solid', c: '#16181d', a: 1 } };
      default: return { type: 'rect', fill };
    }
  }
  function drawProps(d, end, e) {
    const sc = d.sc, st = styleFor(d.tool), a = d.start; let b = end;
    if (d.tool === 'l') {
      if (e.shiftKey) { const dx = b.x - a.x, dy = b.y - a.y, ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(dx, dy); b = { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len }; }
      const la = toParent(sc, d.parent, a), lb = toParent(sc, d.parent, b), x = Math.min(la.x, lb.x), y = Math.min(la.y, lb.y), w = Math.abs(lb.x - la.x), h = Math.abs(lb.y - la.y);
      return { ...st, parent: d.parent, x, y, w, h, vw: w, vh: h, name: 'Line', pts: [{ x: la.x - x, y: la.y - y, hi: null, ho: null }, { x: lb.x - x, y: lb.y - y, hi: null, ho: null }] };
    }
    let x0 = a.x, y0 = a.y, x1 = b.x, y1 = b.y;
    if (e.shiftKey && d.tool !== 't') { const s = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)); x1 = x0 + Math.sign(x1 - x0 || 1) * s; y1 = y0 + Math.sign(y1 - y0 || 1) * s; }
    if (e.altKey) { x0 = a.x - (x1 - a.x); y0 = a.y - (y1 - a.y); }
    const wx = Math.min(x0, x1), wy = Math.min(y0, y1), lp = toParent(sc, d.parent, { x: wx, y: wy });
    return { ...st, parent: d.parent, x: lp.x, y: lp.y, w: Math.abs(x1 - x0), h: Math.abs(y1 - y0), name: undefined };
  }

  // ---- pen ------------------------------------------------------------------------------------------------------------------------------------
  function downPen(e, p, w) {
    const sc = store.scene(); let pen = state.pen;
    if (!pen) pen = state.pen = { anchors: [], cursor: w, dragging: false, nearFirst: false, parent: frameAt(sc, w) };
    if (pen.anchors.length > 2) { const f = view.toScreen(pen.anchors[0].x, pen.anchors[0].y); if (sdist(f, p) < 10) { finishPen(true); return; } }
    pen.anchors.push({ x: w.x, y: w.y, hi: null, ho: null, m: 'mirror' });
    state.drag = { kind: 'penhandle', p0: p }; pen.dragging = false; dirty();
  }
  function finishPen(closed) {
    const pen = state.pen; state.pen = null; if (state.drag && state.drag.kind === 'penhandle') state.drag = null;
    if (!pen || pen.anchors.length < 2) { dirty(); return; }
    const sc = store.scene(), anchors = pen.anchors.map((a) => { const q = toParent(sc, pen.parent, a); return { ...a, x: q.x, y: q.y }; });
    const id = A.newId(store.doc); drawN++;
    store.txn((tx, s) => { A.create(tx, s, 'path', { id, name: 'Path', ...L.demo.pathProps(anchors, !!closed), fill: closed ? { t: 'solid', c: PALETTE[drawN % PALETTE.length], a: 1 } : false, stroke: { t: 'solid', c: '#1d1f24', a: 1 }, sw: 2, cap: 'round', join: 'round' }, pen.parent); });
    store.select([id]); setTool('v'); dirty();
  }

  // ---- vector edit mode ------------------------------------------------------------------------------------------------------------------------
  function enterEdit(id) {
    const sc = store.scene();
    if (!sc.has(id)) return;
    if (!['path', 'line'].includes(sc.p(id).type)) { if (!['rect', 'ellipse', 'polygon', 'star'].includes(sc.p(id).type)) return; store.txn((tx, s) => A.toPath(tx, s, id)); }
    store.select([id]); state.edit = { id, sel: new Set(), showAll: true }; hint('Drag points and handles. Double-click a segment to add a point. Esc exits.'); dirty();
  }
  function exitEdit() { if (state.edit) { state.edit = null; dirty(); } }
  const patchOver = (id, anchors, closed, sc) => store.setOver({ [id]: A.pathPatch(sc.p(id), anchors, closed) });
  function downEdit(e, p, w, sc) {
    const ed = state.edit, id = ed.id, anchors = L.overlay.editAnchors(sc, id, view); if (!anchors) return false;
    const R = state.coarse ? 16 : 9, sp = sc.subpaths(id)[0], inv = G.inv(sc.W(id));
    const base = clone(sp.anchors), loc = (pt) => G.apply(inv, pt.x, pt.y);
    for (const a of anchors) for (const wh of ['hi', 'ho']) if (a[wh] && (ed.sel.has(a.i) || ed.showAll) && sdist(a[wh], p) <= R - 2) { state.drag = { kind: 'ehandle', i: a.i, which: wh, base, closed: sp.closed, sc, id, alt: e.altKey }; return true; }
    for (const a of anchors) if (sdist(a.p, p) <= R) {
      if (e.shiftKey) ed.sel.has(a.i) ? ed.sel.delete(a.i) : ed.sel.add(a.i); else if (!ed.sel.has(a.i)) { ed.sel.clear(); ed.sel.add(a.i); }
      state.drag = { kind: 'eanchor', base, closed: sp.closed, sc, id, start: loc(w), moved: false }; dirty(); return true;
    }
    return false;
  }
  function editDouble(p, w) {
    const sc = store.scene(), ed = state.edit, anchors = L.overlay.editAnchors(sc, ed.id, view), sp = sc.subpaths(ed.id)[0];
    for (const a of anchors) if (sdist(a.p, p) <= 10) {                                    // toggle smooth / corner
      const n = clone(sp.anchors), q = n[a.i], prev = n[(a.i + n.length - 1) % n.length], next = n[(a.i + 1) % n.length];
      if (q.hi || q.ho) { q.hi = q.ho = null; q.m = 'free'; } else { const tx = (next.x - prev.x) * 0.2, ty = (next.y - prev.y) * 0.2; q.ho = [tx, ty]; q.hi = [-tx, -ty]; q.m = 'mirror'; }
      store.txn((tx, s) => A.setPath(tx, s, ed.id, n, sp.closed)); return true;
    }
    const segs = G.segments(anchors.map((a) => ({ x: a.p.x, y: a.p.y, hi: a.hi && [a.hi.x - a.p.x, a.hi.y - a.p.y], ho: a.ho && [a.ho.x - a.p.x, a.ho.y - a.p.y] })), sp.closed);
    const n = G.nearestOnSegments(segs, p);
    if (n && n.d < 9) {                                                                       // insert a point on the curve
      const out = G.insertAnchor(sp.anchors, sp.closed, n.seg, n.t); ed.sel = new Set([n.seg + 1]);
      store.txn((tx, s) => A.setPath(tx, s, ed.id, out, sp.closed)); return true;
    }
    return false;
  }

  // ---- text -------------------------------------------------------------------------------------------------------------------------------------
  function startText(id, isNew, draft) {
    const sc = store.scene(), q = sc.p(id); if (!q) return;
    textEdit = { id, isNew, draft, orig: q.text, q };
    te.hidden = false; te.value = q.text || ''; positionText();
    te.focus({ preventScroll: true }); te.setSelectionRange(te.value.length, te.value.length);
    store.select([id]); dirty();
  }
  function positionText() {
    if (!textEdit) return;
    const sc = store.scene(), id = textEdit.id; if (!sc.has(id)) return;
    const q = sc.p(id), m = G.mul([view.z, 0, 0, view.z, view.x, view.y], sc.W(id));
    Object.assign(te.style, { width: q.w + 'px', height: q.h + 'px', fontSize: q.fs + 'px', lineHeight: q.lh, fontWeight: q.fw, fontFamily: L.scene.FONTS[q.ff] || L.scene.FONTS.sans, textAlign: q.ta, color: q.fill && q.fill.c ? q.fill.c : '#111', transform: `matrix(${m.join(',')})` });
  }
  function textInput() {
    if (!textEdit) return;
    const id = textEdit.id;
    if (textEdit.isNew) store.setDraft(id, { ...textEdit.draft, text: te.value }); else store.setOver({ [id]: { text: te.value } });
    te.style.height = store.scene().p(id).h + 'px'; dirty();
  }
  function finishText(commit) {
    if (!textEdit) return; const t = textEdit; textEdit = null; te.hidden = true;
    const val = te.value; store.clearLive();
    if (commit && t.isNew && val.trim()) { store.txn((tx, s) => { A.create(tx, s, 'text', { ...t.draft, id: t.id, text: val, name: undefined }, t.draft.parent); }); store.select([t.id]); }
    else if (commit && !t.isNew && val !== t.orig) store.txn((tx) => tx.set(t.id, 'text', val));
    if (t.isNew && !(commit && val.trim())) store.select([]);
    if (tool === 't') setTool('v'); stage.focus({ preventScroll: true }); dirty();
  }
  te.addEventListener('input', textInput);
  te.addEventListener('blur', () => { if (textEdit) finishText(true); });
  te.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') { te.value = textEdit ? textEdit.orig || '' : ''; finishText(false); } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) finishText(true); });

  function onDouble(e, p, w) {
    const sc = store.scene();
    if (state.edit && editDouble(p, w)) return;
    const leaf = sc.hit(w, 3 / view.z), id = leaf ? sc.target(leaf, false) : null;
    if (!leaf) return;
    const q = sc.p(leaf);
    if (id !== leaf) { store.select([leaf]); return; }                                        // into a group
    if (q.type === 'text') { startText(leaf, false); return; }
    if (['path', 'line', 'rect', 'ellipse', 'polygon', 'star'].includes(q.type)) enterEdit(leaf);
  }

  // ---- pointer move -----------------------------------------------------------------------------------------------------------------------------
  function onMove(e) {
    rect = stage.getBoundingClientRect();
    const p = pos(e); if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: p.x, y: p.y });
    if (pinch) { movePinch(); return; }
    const w = world(p), d = state.drag;
    if (e.target === stage || e.target.closest && e.target.closest('#stage')) store.setCursor({ x: w.x, y: w.y });
    if (!d) { hover(e, p, w); return; }
    switch (d.kind) {
      case 'pan': view.panBy(p.x - d.x, p.y - d.y); d.x = p.x; d.y = p.y; break;
      case 'move': dragMove(e, p, w, d); break;
      case 'resize': dragResize(e, p, w, d); break;
      case 'rotate': dragRotate(e, p, w, d); break;
      case 'marquee': dragMarquee(e, p, w, d); break;
      case 'draw': dragDraw(e, p, w, d); break;
      case 'penhandle': dragPen(e, p, w, d); break;
      case 'eanchor': dragAnchor(e, p, w, d); break;
      case 'ehandle': dragHandle(e, p, w, d); break;
      default: break;
    }
    dirty();
  }
  function hover(e, p, w) {
    if (e.pointerType !== 'mouse' || e.buttons) return;
    const sc = store.scene();
    if (tool === 'p' && state.pen) { state.pen.cursor = w; const a = state.pen.anchors; state.pen.nearFirst = a.length > 2 && sdist(view.toScreen(a[0].x, a[0].y), p) < 10; dirty(); }
    if (tool !== 'v') return;
    let cur = cursorFor(), hv = null;
    const geo = state.edit ? null : L.overlay.geometry(store, sc, view);
    const hh = geo && !geo.ids.every((id) => sc.p(id).locked) ? hitHandle(geo, p) : null;
    if (hh) cur = hh.kind === 'rotate' ? ROT_CUR : resizeCursor(hh.h, geo.rot);
    else { const leaf = sc.hit(w, 3 / view.z); hv = leaf ? sc.target(leaf, e.ctrlKey || e.metaKey) : null; if (state.edit) { const an = L.overlay.editAnchors(sc, state.edit.id, view) || []; if (an.some((a) => sdist(a.p, p) < 9)) cur = 'pointer'; } }
    stage.style.cursor = cur;
    if (hv !== state.hover) { state.hover = hv; dirty(); }
  }
  function dragMove(e, p, w, d) {
    if (!d.moved) { if (sdist(p, d.p0) < 3) return; d.moved = true; }
    if (d.alt && !d.dupDone && e.altKey) {                                                    // alt-drag: leave a copy behind and drag the original
      d.dupDone = true; store.clearLive(); let ids = [];
      store.txn((tx, s) => { ids = A.duplicate(tx, s, d.ids, 0); });
      void ids; d.sc = store.scene(); // the copies sit on top; the originals keep dragging
    }
    let dx = w.x - d.w0.x, dy = w.y - d.w0.y;
    if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    state.guides = null;
    if (!e.ctrlKey && !e.metaKey) {
      if (!d.targets) d.targets = snapTargets(d.sc, d.ids);
      const r = G.snapMove({ x: d.b0.x + dx, y: d.b0.y + dy, w: d.b0.w, h: d.b0.h }, d.targets, thr()); dx += r.dx; dy += r.dy; state.guides = r.guides.length ? r.guides : null;
    }
    const over = {}; A.moveBy(fakeTx(over), d.sc, d.ids, dx, dy); d.over = over; store.setOver(over);
  }
  function dragResize(e, p, w, d) {
    d.moved = true; const h = d.h, sc = d.sc, ids = d.ids, over = {}; state.guides = null;
    const edges = { l: h.hx < 0, r: h.hx > 0, t: h.hy < 0, b: h.hy > 0 };
    if (d.single && sc.p(d.single).type !== 'group') {
      const q = d.base, id = d.single, pm = G.inv(d.parentW), pt = G.apply(pm, w.x, w.y), rot = q.rot || 0, u = { x: Math.cos(rot * G.RAD), y: Math.sin(rot * G.RAD) }, v = { x: -u.y, y: u.x };
      const M0 = G.boxMatrix(q.x, q.y, q.w, q.h, rot), anchorL = e.altKey ? { x: q.w / 2, y: q.h / 2 } : { x: ((1 - h.hx) / 2) * q.w, y: ((1 - h.hy) / 2) * q.h }, Ap = G.apply(M0, anchorL.x, anchorL.y);
      const dv = { x: pt.x - Ap.x, y: pt.y - Ap.y }, k = e.altKey ? 2 : 1, minH = q.type === 'line' ? 0 : 1;
      let nw = h.hx ? Math.max(1, h.hx * (dv.x * u.x + dv.y * u.y) * k) : q.w, nh = h.hy ? Math.max(minH, h.hy * (dv.x * v.x + dv.y * v.y) * k) : q.h;
      if (e.shiftKey && q.w > 0 && q.h > 0) { const s = h.hx && h.hy ? Math.max(nw / q.w, nh / q.h) : h.hx ? nw / q.w : nh / q.h; nw = q.w * s; nh = q.h * s; }
      if (!rot && !e.ctrlKey && Math.abs(d.parentW[1]) < 1e-9 && Math.abs(d.parentW[0] - 1) < 1e-9) {          // snap dragged edges (unrotated only)
        if (!d.targets) d.targets = snapTargets(sc, ids);
        const ox = d.parentW[4], oy = d.parentW[5];
        const cx = e.altKey ? Ap.x : Ap.x, cy = Ap.y; let bx = h.hx < 0 ? cx - nw : h.hx > 0 ? cx : cx - anchorL.x, by = h.hy < 0 ? cy - nh : h.hy > 0 ? cy : cy - anchorL.y;
        if (e.altKey) { bx = cx - nw / 2; by = cy - nh / 2; }
        const r = G.snapResize({ x: bx + ox, y: by + oy, w: nw, h: nh }, d.targets, thr(), e.altKey ? {} : edges); nw = r.box.w; nh = r.box.h; state.guides = r.guides.length ? r.guides : null;
      }
      const anchorN = e.altKey ? { x: nw / 2, y: nh / 2 } : { x: ((1 - h.hx) / 2) * nw, y: ((1 - h.hy) / 2) * nh };
      const off = G.apply(G.rotation(rot), nw / 2 - anchorN.x, nh / 2 - anchorN.y), cx2 = Ap.x + off.x, cy2 = Ap.y + off.y;
      const m = { x: cx2 - nw / 2, y: cy2 - nh / 2, w: nw }; if (q.type !== 'text') m.h = nh;
      over[id] = m;
    } else {
      const b0 = d.b0, k = e.altKey ? 2 : 1, ax = e.altKey ? b0.x + b0.w / 2 : b0.x + ((1 - h.hx) / 2) * b0.w, ay = e.altKey ? b0.y + b0.h / 2 : b0.y + ((1 - h.hy) / 2) * b0.h;
      let nw = h.hx ? Math.max(1, h.hx * (w.x - ax) * k) : b0.w, nh = h.hy ? Math.max(1, h.hy * (w.y - ay) * k) : b0.h;
      if (e.shiftKey) { const s = h.hx && h.hy ? Math.max(nw / b0.w, nh / b0.h) : h.hx ? nw / b0.w : nh / b0.h; nw = b0.w * s; nh = b0.h * s; }
      A.scaleAbout(fakeTx(over), sc, ids, ax, ay, nw / Math.max(b0.w, 1e-6), nh / Math.max(b0.h, 1e-6));
    }
    d.over = over; store.setOver(over);
  }
  function dragRotate(e, p, w, d) {
    d.moved = true; const a = Math.atan2(w.y - d.pivot.y, w.x - d.pivot.x) / G.RAD; let delta = a - d.a0;
    if (e.shiftKey) delta = Math.round((d.rot0 + delta) / 15) * 15 - d.rot0;
    const over = {}; A.rotateAbout(fakeTx(over), d.sc, d.ids, d.pivot, delta); d.over = over; store.setOver(over);
    state.angleTag = { x: p.x, y: p.y, deg: ((((d.rot0 + delta) % 360) + 540) % 360) - 180 };
  }
  function dragMarquee(e, p, w, d) {
    if (!d.moved && sdist(p, { x: d.x0, y: d.y0 }) < 3) return; d.moved = true;
    state.marquee = { x0: d.x0, y0: d.y0, x1: p.x, y1: p.y };
    const a = world({ x: d.x0, y: d.y0 }), box = { x: Math.min(a.x, w.x), y: Math.min(a.y, w.y), w: Math.abs(w.x - a.x), h: Math.abs(w.y - a.y) }, sc = d.sc, hits = [];
    for (const id of sc.kids(d.scope)) {
      const q = sc.p(id); if (!q.visible || q.locked) continue; const b = sc.aabb(id);
      if (q.type === 'frame' && !d.scope ? G.boxContains(box, b) : G.boxesIntersect(box, b)) hits.push(id);
    }
    store.select([...d.base, ...hits.filter((h) => !d.base.includes(h))]);
  }
  function dragDraw(e, p, w, d) {
    if (!d.moved && sdist(p, d.p0) < 3) return; d.moved = true;
    let end = w; if (!e.ctrlKey && d.tool !== 't') { const r = G.snapMove({ x: w.x, y: w.y, w: 0, h: 0 }, snapTargets(d.sc, []), thr()); end = { x: w.x + r.dx, y: w.y + r.dy }; state.guides = r.guides.length ? r.guides : null; }
    store.setDraft(d.id, drawProps(d, end, e));
  }
  function dragPen(e, p, w, d) {
    const pen = state.pen; if (!pen) return; const a = pen.anchors[pen.anchors.length - 1];
    if (sdist(p, d.p0) < 4 && !pen.dragging) return; pen.dragging = true;
    const dx = w.x - a.x, dy = w.y - a.y; a.ho = [dx, dy]; a.hi = [-dx, -dy]; a.m = 'mirror';
  }
  function dragAnchor(e, p, w, d) {
    d.moved = true; const inv = G.inv(d.sc.W(d.id)), l = G.apply(inv, w.x, w.y); let dx = l.x - d.start.x, dy = l.y - d.start.y;
    if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    const n = clone(d.base); for (const i of state.edit.sel) { n[i].x += dx; n[i].y += dy; }
    d.anchors = n; patchOver(d.id, n, d.closed, d.sc);
  }
  function dragHandle(e, p, w, d) {
    const inv = G.inv(d.sc.W(d.id)), l = G.apply(inv, w.x, w.y), n = clone(d.base), a = n[d.i], off = [l.x - a.x, l.y - a.y], other = d.which === 'hi' ? 'ho' : 'hi';
    a[d.which] = off;
    if (!e.altKey && a.m !== 'free') { if (a.m === 'mirror' || !a[other]) a[other] = [-off[0], -off[1]]; else { const len = Math.hypot(...a[other]), k = len / (Math.hypot(...off) || 1); a[other] = [-off[0] * k, -off[1] * k]; } }
    else if (e.altKey) a.m = 'free';
    d.anchors = n; d.moved = true; patchOver(d.id, n, d.closed, d.sc);
  }

  // ---- pointer up -------------------------------------------------------------------------------------------------------------------------------
  function onUp(e) {
    const had = pointers.delete(e.pointerId);
    if (pinch) { if (pointers.size < 2) { pinch = null; state.drag = null; } return; }
    const d = state.drag; if (!d || !had) return;
    state.drag = null; state.guides = null; state.angleTag = null; state.marquee = null; stage.style.cursor = cursorFor();
    const p = pos(e), w = world(p);
    switch (d.kind) {
      case 'move': {
        if (!d.moved) { if (d.toggleOff) store.select(store.selection.filter((x) => x !== d.toggleOff)); break; }
        const over = d.over, scOver = store.scene(); store.clearLive();
        const target = frameAt(scOver, w, d.ids), cmds = d.ids.map((id) => {
          const q = scOver.p(id), par = scOver.parent(id) || null, grp = par && scOver.p(par).type === 'group';
          const keep = grp || (q.type === 'frame' && !par) || target === par || (target === null && !par);
          return { id, reparent: !keep, newParent: target };
        });
        store.txn((tx) => { for (const c of cmds) { if (c.reparent) A.reparent(tx, scOver, c.id, c.newParent); else if (over[c.id]) { tx.set(c.id, 'x', over[c.id].x); tx.set(c.id, 'y', over[c.id].y); } } });
        break;
      }
      case 'resize': case 'rotate': {
        if (!d.moved) break; const over = d.over || {}; store.clearLive();
        store.txn((tx) => { for (const id in over) for (const k in over[id]) tx.set(id, k, A.norm(over[id][k])); }); break;
      }
      case 'eanchor': case 'ehandle': {
        if (!d.moved) break; store.clearLive(); const n = d.anchors; if (n) store.txn((tx, s) => A.setPath(tx, s, d.id, n, d.closed)); break;
      }
      case 'draw': {
        let props;
        if (!d.moved) { const sz = d.tool === 'f' ? [320, 420] : d.tool === 't' ? [200, 30] : d.tool === 'l' ? [120, 0] : [100, 100], lp = toParent(d.sc, d.parent, d.start); props = { ...styleFor(d.tool), parent: d.parent, x: lp.x, y: lp.y, w: sz[0], h: sz[1], name: undefined }; if (d.tool === 'l') props = drawProps(d, { x: d.start.x + 120, y: d.start.y }, e); }
        else props = store.drafts[d.id] || drawProps(d, w, e);
        store.clearLive(); drawN++;
        if (d.tool === 't') { props = { ...props, w: Math.max(props.w || 0, d.moved ? 20 : 200) }; store.setDraft(d.id, props); startText(d.id, true, props); break; }
        if (props.w < 1 && d.tool !== 'l') props.w = 1;
        store.txn((tx, s) => { A.create(tx, s, props.type, { ...props, id: d.id, name: props.name || undefined }, props.parent); });
        store.select([d.id]); setTool('v'); break;
      }
      case 'penhandle': if (state.pen) state.pen.dragging = false; break;
      case 'marquee': break;
      default: break;
    }
    dirty();
  }

  // ---- wheel, pinch --------------------------------------------------------------------------------------------------------------------------
  function onWheel(e) {
    if (e.target.closest('#toolbar, .zoom, #minimap')) return;
    e.preventDefault(); rect = stage.getBoundingClientRect(); const p = pos(e);
    const mouseWheel = e.deltaMode === 1 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 40 && Number.isInteger(e.deltaY));
    if (e.ctrlKey || e.metaKey) view.zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.012));
    else if (e.shiftKey) view.panBy(-(e.deltaY || e.deltaX), 0);
    else if (mouseWheel) view.zoomAt(p.x, p.y, Math.exp(-(e.deltaMode === 1 ? e.deltaY * 20 : e.deltaY) * 0.0016));
    else view.panBy(-e.deltaX, -e.deltaY);
    dirty();
  }
  function startPinch() {
    cancelDrag(); const [a, b] = [...pointers.values()]; if (!a || !b) return;
    const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    pinch = { d0: Math.max(10, sdist(a, b)), z0: view.z, wp: view.toWorld(c.x, c.y) };
  }
  function movePinch() {
    const [a, b] = [...pointers.values()]; if (!a || !b || !pinch) return;
    const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, z = view.clampZ(pinch.z0 * sdist(a, b) / pinch.d0);
    view.z = view.tz = z; view.x = c.x - pinch.wp.x * z; view.y = c.y - pinch.wp.y * z; view.anim = false; view.touch(); dirty();
  }
  function cancelDrag() { if (state.drag) { store.clearLive(); state.drag = null; state.guides = null; state.marquee = null; state.angleTag = null; dirty(); } }

  // ---- keyboard (tool related) ------------------------------------------------------------------------------------------------------------------
  function onKey(e) {   // returns true when handled
    if (state.pen) {
      if (e.key === 'Enter') { finishPen(false); return true; }
      if (e.key === 'Escape') { finishPen(false); return true; }
      if (e.key === 'Backspace' || e.key === 'Delete') { state.pen.anchors.pop(); if (!state.pen.anchors.length) state.pen = null; dirty(); return true; }
    }
    if (state.edit) {
      const ed = state.edit;
      if (e.key === 'Escape' || e.key === 'Enter') { exitEdit(); return true; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && ed.sel.size) {
        const sc = store.scene(), sp = sc.subpaths(ed.id)[0], keep = sp.anchors.filter((a, i) => !ed.sel.has(i));
        if (keep.length < 2) { store.txn((tx) => tx.remove(ed.id)); exitEdit(); store.select([]); } else { ed.sel.clear(); store.txn((tx, s) => A.setPath(tx, s, ed.id, keep, sp.closed)); }
        return true;
      }
    }
    if (e.key === 'Escape') { if (state.drag) { cancelDrag(); return true; } if (tool !== 'v') { setTool('v'); return true; } if (store.selection.length) { store.select([]); return true; } }
    return false;
  }
  function setSpace(on) { if (state.space === on) return; state.space = on; stage.style.cursor = cursorFor(); }

  function init() {
    const bar = document.getElementById('toolbar');
    bar.innerHTML = TOOLS.map(([k, ico, name, key], i) => (i === 1 || i === 7 || i === 9 ? '<span class="tsep"></span>' : '') + `<button class="tool${k === 'v' ? ' on' : ''}" type="button" data-tool="${k}" title="${name} (${key})" aria-label="${name}" aria-pressed="${k === 'v'}">${L.icon(ico)}<kbd>${key}</kbd></button>`).join('');
    bar.addEventListener('click', (e) => { const b = e.target.closest('.tool'); if (b) setTool(b.dataset.tool); });
    stage.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp); window.addEventListener('pointercancel', onUp);
    stage.addEventListener('wheel', onWheel, { passive: false });
    stage.addEventListener('pointerleave', () => { if (!state.drag) { store.setCursor(null); if (state.hover) { state.hover = null; dirty(); } } });
    stage.addEventListener('contextmenu', (e) => e.preventDefault());
    new ResizeObserver(() => { rect = stage.getBoundingClientRect(); }).observe(stage);
    store.on('sel', () => { if (state.edit && !store.selection.includes(state.edit.id)) exitEdit(); dirty(); });
  }
  L.tools = { init, state, setTool, getTool: () => tool, onKey, setSpace, enterEdit, exitEdit, startText, positionText, finishPen, cancelDrag, isEditingText: () => !!textEdit, editingId: () => (textEdit ? textEdit.id : null), TOOLS };
})();
