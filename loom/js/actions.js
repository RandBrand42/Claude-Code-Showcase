/* LOOM - actions.js : document edits expressed as property writes inside a transaction. Pure (page and node).
 * Every function takes (tx, scene, ...) where `tx` comes from Doc.transact and `scene` is the current Scene. Nothing here touches
 * the DOM, so grouping, z-order, reparenting, alignment and transforms are unit-tested in node. */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('./geom.js') : root.Loom.geom, isNode ? require('./crdt.js') : root.Loom.crdt, isNode ? require('./scene.js') : root.Loom.scene);
  if (isNode) module.exports = api; else { root.Loom = root.Loom || {}; root.Loom.actions = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (G, C, S) {
  'use strict';
  const posAfter = (scene, parent) => { const k = scene.kids(parent); return C.between(k.length ? scene.raw.get(k[k.length - 1]).pos : '', null); };
  const newId = (doc) => doc.rid + '_' + (doc.nid = (doc.nid || 0) + 1).toString(36);
  const linear = (m) => [m[0], m[1], m[2], m[3], 0, 0];
  const toLocal = (scene, id, pt) => { const par = scene.parent(id); return par ? G.apply(G.inv(scene.W(par)), pt.x, pt.y) : pt; };
  const dirToLocal = (scene, id, dx, dy) => { const par = scene.parent(id); return par ? G.apply(G.inv(linear(scene.W(par))), dx, dy) : { x: dx, y: dy }; };
  const norm = (a) => Math.round(a * 1000) / 1000;

  function create(tx, scene, type, props, parent) {
    const id = props.id || newId(tx.doc), p = { ...props }; delete p.id; for (const k in p) if (p[k] === undefined) delete p[k];
    tx.create(id, { type, ...p, parent: parent || null, pos: posAfter(scene, parent || null) });
    return id;
  }
  /** drop objects that sit under another selected object (they move with it) */
  const topmost = (scene, ids) => ids.filter((id) => scene.has(id) && !scene.ancestors(id).some((a) => ids.includes(a)));
  /** selection in paint order (bottom to top) */
  const inPaintOrder = (scene, ids) => { const set = new Set(ids); return scene.paint.filter((id) => set.has(id)); };

  function moveBy(tx, scene, ids, dx, dy) {
    for (const id of topmost(scene, ids)) {
      const d = dirToLocal(scene, id, dx, dy), q = scene.p(id);
      tx.set(id, 'x', norm(q.x + d.x)); tx.set(id, 'y', norm(q.y + d.y));
    }
  }
  function remove(tx, scene, ids) { for (const id of topmost(scene, ids)) tx.remove(id); }

  // ---- z-order -------------------------------------------------------------------------------------------------------------
  function reorder(tx, scene, ids, how) {
    const groups = new Map();
    for (const id of inPaintOrder(scene, topmost(scene, ids))) { const par = scene.parent(id) || null; (groups.get(par) || groups.set(par, []).get(par)).push(id); }
    for (const [par, sel] of groups) {
      const sibs = scene.kids(par), pos = (id) => scene.raw.get(id).pos || '', set = new Set(sel);
      if (how === 'front') { let last = pos(sibs[sibs.length - 1]); for (const id of sel) { last = C.between(last, null); tx.set(id, 'pos', last); } }
      else if (how === 'back') { let first = pos(sibs[0]); const keys = []; for (let i = sel.length - 1; i >= 0; i--) { first = C.between('', first); keys.unshift(first); } sel.forEach((id, i) => tx.set(id, 'pos', keys[i])); }
      else if (how === 'forward') {
        for (let k = sel.length - 1; k >= 0; k--) {
          const i = sibs.indexOf(sel[k]); let j = i + 1; while (j < sibs.length && set.has(sibs[j])) j++;
          if (j < sibs.length) { tx.set(sel[k], 'pos', C.between(pos(sibs[j]), j + 1 < sibs.length ? pos(sibs[j + 1]) : null)); }
        }
      } else if (how === 'backward') {
        for (const id of sel) {
          const i = sibs.indexOf(id); let j = i - 1; while (j >= 0 && set.has(sibs[j])) j--;
          if (j >= 0) tx.set(id, 'pos', C.between(j > 0 ? pos(sibs[j - 1]) : '', pos(sibs[j])));
        }
      }
    }
  }

  // ---- structure -----------------------------------------------------------------------------------------------------------
  /** move an object under another parent keeping its place on the page (translation and rotation are carried over) */
  function reparent(tx, scene, id, newParent, pos) {
    const q = scene.p(id), W = scene.W(id), parentW = newParent ? scene.W(newParent) : G.ident(), pm = G.inv(parentW);
    if (q.type === 'group') { const o = G.apply(pm, W[4], W[5]); tx.set(id, 'x', norm(o.x)); tx.set(id, 'y', norm(o.y)); }
    else {
      const c = G.apply(W, q.w / 2, q.h / 2), lc = G.apply(pm, c.x, c.y);
      tx.set(id, 'x', norm(lc.x - q.w / 2)); tx.set(id, 'y', norm(lc.y - q.h / 2));
      const rot = G.angleOf(W) - G.angleOf(parentW); if (Math.abs(rot - q.rot) > 1e-6) tx.set(id, 'rot', norm(((rot % 360) + 540) % 360 - 180));
    }
    tx.set(id, 'parent', newParent || null); tx.set(id, 'pos', pos || posAfter(scene, newParent || null));
  }
  function group(tx, scene, ids) {
    const sel = inPaintOrder(scene, topmost(scene, ids));
    if (!sel.length) return null;
    const top = sel[sel.length - 1], par = scene.parent(top) || null, gid = newId(tx.doc);
    tx.create(gid, { type: 'group', parent: par, pos: scene.raw.get(top).pos, x: 0, y: 0, name: '' });
    let key = '';
    for (const id of sel) { key = C.between(key, null); if (scene.parent(id) === par) { tx.set(id, 'parent', gid); tx.set(id, 'pos', key); } else reparentGroupMember(tx, scene, id, par, gid, key); }
    return gid;
  }
  function reparentGroupMember(tx, scene, id, par, gid, key) {   // a member coming from another parent: express its place relative to par
    const q = scene.p(id), W = scene.W(id), pm = G.inv(par ? scene.W(par) : G.ident());
    if (q.type === 'group') { const o = G.apply(pm, W[4], W[5]); tx.set(id, 'x', norm(o.x)); tx.set(id, 'y', norm(o.y)); }
    else { const c = G.apply(W, q.w / 2, q.h / 2), lc = G.apply(pm, c.x, c.y); tx.set(id, 'x', norm(lc.x - q.w / 2)); tx.set(id, 'y', norm(lc.y - q.h / 2)); }
    tx.set(id, 'parent', gid); tx.set(id, 'pos', key);
  }
  function ungroup(tx, scene, gid) {
    const g = scene.p(gid); if (g.type !== 'group') return [];
    const par = scene.parent(gid) || null, sibs = scene.kids(par), i = sibs.indexOf(gid);
    const next = sibs[i + 1] ? scene.raw.get(sibs[i + 1]).pos : null;
    let key = scene.raw.get(gid).pos || '';
    const out = [];
    for (const id of scene.kids(gid)) {
      const q = scene.p(id); key = C.between(key, next);
      tx.set(id, 'x', norm(q.x + g.x)); tx.set(id, 'y', norm(q.y + g.y)); tx.set(id, 'parent', par); tx.set(id, 'pos', key); out.push(id);
    }
    tx.remove(gid);
    return out;
  }

  // ---- clipboard / duplicate -----------------------------------------------------------------------------------------------
  /** serialisable copy of the selection and everything inside it */
  function copyData(scene, ids) {
    const roots = inPaintOrder(scene, topmost(scene, ids)), objs = [];
    const add = (id) => { const r = { ...scene.raw.get(id) }; delete r.deleted; objs.push({ id, props: r }); for (const k of scene.kids(id)) add(k); };
    roots.forEach(add);
    return { loom: 1, roots, objs };
  }
  function paste(tx, scene, data, parent, offset) {
    const map = new Map(); for (const o of data.objs) map.set(o.id, newId(tx.doc));
    const keys = new Map(), out = [];
    for (const o of data.objs) {
      const props = { ...o.props };
      if (data.roots.includes(o.id)) {
        const par = parent === undefined ? (scene.has(o.props.parent) ? o.props.parent : null) : parent || null;
        keys.set(par, C.between(keys.has(par) ? keys.get(par) : posAfter(scene, par), null));
        props.parent = par; props.pos = keys.get(par);
        if (offset) { props.x = (props.x || 0) + offset; props.y = (props.y || 0) + offset; }
        out.push(map.get(o.id));
      } else props.parent = map.get(props.parent);
      tx.create(map.get(o.id), props);
    }
    return out;
  }
  function duplicate(tx, scene, ids, offset) {
    const data = copyData(scene, ids);
    return paste(tx, scene, data, undefined, offset === undefined ? 12 : offset);
  }

  // ---- alignment -----------------------------------------------------------------------------------------------------------
  function alignSel(tx, scene, ids, mode, ref) {
    const sel = topmost(scene, ids), boxes = sel.map((id) => scene.aabb(id));
    const deltas = G.align(boxes, mode, ref || (sel.length > 1 ? null : undefined));
    sel.forEach((id, i) => { if (deltas[i].dx || deltas[i].dy) moveBy(tx, scene, [id], deltas[i].dx, deltas[i].dy); });
  }
  function distributeSel(tx, scene, ids, axis) {
    const sel = topmost(scene, ids), deltas = G.distribute(sel.map((id) => scene.aabb(id)), axis);
    sel.forEach((id, i) => { if (deltas[i].dx || deltas[i].dy) moveBy(tx, scene, [id], deltas[i].dx, deltas[i].dy); });
  }

  // ---- transforms of a whole selection -------------------------------------------------------------------------------------
  const leaves = (scene, id) => (scene.p(id).type === 'group' ? scene.kids(id).flatMap((k) => leaves(scene, k)) : [id]);
  /** scale the selection about a world-space anchor (groups scale their members) */
  function scaleAbout(tx, scene, ids, ax, ay, sx, sy) {
    for (const id of topmost(scene, ids).flatMap((i) => leaves(scene, i))) {
      const q = scene.p(id), W = scene.W(id), c = G.apply(W, q.w / 2, q.h / 2);
      const lc = toLocal(scene, id, { x: ax + (c.x - ax) * sx, y: ay + (c.y - ay) * sy });
      const w = Math.max(1, q.w * Math.abs(sx)), h = q.type === 'text' ? q.h : Math.max(q.type === 'line' ? 0 : 1, q.h * Math.abs(sy));
      tx.set(id, 'w', norm(w)); if (q.type !== 'text') tx.set(id, 'h', norm(h));
      tx.set(id, 'x', norm(lc.x - w / 2)); tx.set(id, 'y', norm(lc.y - h / 2));
    }
  }
  /** rotate the selection by `deg` about a world-space pivot */
  function rotateAbout(tx, scene, ids, pivot, deg) {
    for (const id of topmost(scene, ids).flatMap((i) => leaves(scene, i))) {
      const q = scene.p(id), c = G.apply(scene.W(id), q.w / 2, q.h / 2), r = G.rotatePoint(c, pivot, deg), lc = toLocal(scene, id, r);
      tx.set(id, 'x', norm(lc.x - q.w / 2)); tx.set(id, 'y', norm(lc.y - q.h / 2)); tx.set(id, 'rot', norm((((q.rot + deg) % 360) + 540) % 360 - 180));
    }
  }

  // ---- vector paths --------------------------------------------------------------------------------------------------------
  /** the property changes that give a path object new anchors: its box is refitted around them and it stays visually in place */
  function pathPatch(q, anchors, closed) {
    const b = anchors.length ? G.pathBounds(anchors, closed) : { x: 0, y: 0, w: 0, h: 0 };
    const pts = anchors.map((a) => ({ x: norm(a.x - b.x), y: norm(a.y - b.y), hi: a.hi ? [norm(a.hi[0]), norm(a.hi[1])] : null, ho: a.ho ? [norm(a.ho[0]), norm(a.ho[1])] : null, m: a.m || 'free' }));
    const c = { x: q.x + q.w / 2, y: q.y + q.h / 2 }, off = G.apply(G.rotation(q.rot || 0), b.x + b.w / 2 - q.w / 2, b.y + b.h / 2 - q.h / 2);
    return { pts, vw: norm(b.w), vh: norm(b.h), closed: !!closed, w: norm(b.w), h: norm(b.h), x: norm(c.x + off.x - b.w / 2), y: norm(c.y + off.y - b.h / 2) };
  }
  function setPath(tx, scene, id, anchors, closed) { const patch = pathPatch(scene.p(id), anchors, closed); for (const k in patch) tx.set(id, k, patch[k]); }
  /** turn any geometric shape into an editable path (keeps fill, stroke, transform) */
  function toPath(tx, scene, id) {
    const q = scene.p(id); if (q.type === 'path' || q.type === 'text' || q.type === 'group' || q.type === 'frame') return false;
    const sp = scene.subpaths(id)[0]; if (!sp) return false;
    tx.set(id, 'type', 'path'); tx.set(id, 'closed', sp.closed);
    tx.set(id, 'vw', q.w); tx.set(id, 'vh', q.h); tx.set(id, 'pts', sp.anchors.map((a) => ({ x: norm(a.x), y: norm(a.y), hi: a.hi && a.hi.map(norm), ho: a.ho && a.ho.map(norm), m: a.m || 'free' })));
    return true;
  }

  return { newId, create, moveBy, remove, reorder, reparent, group, ungroup, copyData, paste, duplicate, alignSel, distributeSel, scaleAbout, rotateAbout, setPath, pathPatch, toPath, topmost, inPaintOrder, posAfter, toLocal, leaves, norm };
});
