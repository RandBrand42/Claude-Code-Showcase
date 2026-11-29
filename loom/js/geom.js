/* LOOM - geom.js : pure geometry. Matrices, Bezier curves, hit-testing helpers, snapping, alignment, polygon generators.
 * Matrices are [a,b,c,d,e,f] exactly like canvas/SVG: x' = a*x + c*y + e, y' = b*x + d*y + f. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Loom = root.Loom || {}; root.Loom.geom = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const RAD = Math.PI / 180, KAPPA = 0.5522847498307936;

  // ---- matrices ------------------------------------------------------------------------------------------------------------
  const ident = () => [1, 0, 0, 1, 0, 0];
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  function inv(m) {
    const det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-12) return ident();
    const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
    return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
  }
  const apply = (m, x, y) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
  const translate = (x, y) => [1, 0, 0, 1, x, y];
  const rotation = (deg) => { const c = Math.cos(deg * RAD), s = Math.sin(deg * RAD); return [c, s, -s, c, 0, 0]; };
  /** local transform of a box at (x,y) size (w,h) rotated by `rot` degrees about its centre */
  function boxMatrix(x, y, w, h, rot) {
    if (!rot) return [1, 0, 0, 1, x, y];
    return mul(translate(x + w / 2, y + h / 2), mul(rotation(rot), translate(-w / 2, -h / 2)));
  }
  const angleOf = (m) => Math.atan2(m[1], m[0]) / RAD;

  // ---- boxes and points ----------------------------------------------------------------------------------------------------
  const corners = (m, x, y, w, h) => [apply(m, x, y), apply(m, x + w, y), apply(m, x + w, y + h), apply(m, x, y + h)];
  function aabb(pts) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  function union(a, b) {
    if (!a) return b; if (!b) return a;
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
  }
  const boxesIntersect = (a, b) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
  const boxContains = (a, b) => b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h;
  const rotatePoint = (p, c, deg) => { const m = mul(translate(c.x, c.y), mul(rotation(deg), translate(-c.x, -c.y))); return apply(m, p.x, p.y); };
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  // ---- Bezier --------------------------------------------------------------------------------------------------------------
  const cubic = (p0, p1, p2, p3, t) => {
    const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
  };
  /** split a cubic at t (de Casteljau) -> [left, right], each {p0,c1,c2,p3} */
  function splitCubic(s, t) {
    const L = (a, b) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    const ab = L(s.p0, s.c1), bc = L(s.c1, s.c2), cd = L(s.c2, s.p3), abc = L(ab, bc), bcd = L(bc, cd), m = L(abc, bcd);
    return [{ p0: s.p0, c1: ab, c2: abc, p3: m }, { p0: m, c1: bcd, c2: cd, p3: s.p3 }];
  }
  /** the cubic segments of one sub-path. Anchor: {x,y,hi:[dx,dy]|null,ho:[dx,dy]|null} (handles are offsets from the anchor) */
  function segments(anchors, closed) {
    const out = [], n = anchors.length;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const a = anchors[i], b = anchors[(i + 1) % n];
      out.push({ p0: { x: a.x, y: a.y }, c1: { x: a.x + (a.ho ? a.ho[0] : 0), y: a.y + (a.ho ? a.ho[1] : 0) }, c2: { x: b.x + (b.hi ? b.hi[0] : 0), y: b.y + (b.hi ? b.hi[1] : 0) }, p3: { x: b.x, y: b.y }, i });
    }
    return out;
  }
  const isStraight = (s) => s.c1.x === s.p0.x && s.c1.y === s.p0.y && s.c2.x === s.p3.x && s.c2.y === s.p3.y;
  /** polyline approximation of a segment list, tolerance in the path's own units */
  function flatten(segs, tol) {
    const pts = [];
    if (!segs.length) return pts;
    pts.push({ x: segs[0].p0.x, y: segs[0].p0.y });
    for (const s of segs) {
      if (isStraight(s)) { pts.push({ x: s.p3.x, y: s.p3.y }); continue; }
      const len = dist(s.p0, s.c1) + dist(s.c1, s.c2) + dist(s.c2, s.p3);
      const n = Math.max(4, Math.min(64, Math.ceil(Math.sqrt(len / (tol || 0.5)) * 1.6)));
      for (let k = 1; k <= n; k++) pts.push(cubic(s.p0, s.c1, s.c2, s.p3, k / n));
    }
    return pts;
  }
  /** exact bounding box of a cubic segment (extrema from the derivative's roots) */
  function cubicBounds(s) {
    const ts = [0, 1];
    for (const ax of ['x', 'y']) {
      const a = -s.p0[ax] + 3 * s.c1[ax] - 3 * s.c2[ax] + s.p3[ax], b = 2 * (s.p0[ax] - 2 * s.c1[ax] + s.c2[ax]), c = s.c1[ax] - s.p0[ax];
      if (Math.abs(a) < 1e-12) { if (Math.abs(b) > 1e-12) ts.push(-c / b); } else {
        const disc = b * b - 4 * a * c;
        if (disc >= 0) { const q = Math.sqrt(disc); ts.push((-b + q) / (2 * a), (-b - q) / (2 * a)); }
      }
    }
    return aabb(ts.filter((t) => t >= 0 && t <= 1).map((t) => cubic(s.p0, s.c1, s.c2, s.p3, t)));
  }
  function pathBounds(anchors, closed) {
    if (anchors.length === 1) return { x: anchors[0].x, y: anchors[0].y, w: 0, h: 0 };
    let b = null; for (const s of segments(anchors, closed)) b = union(b, cubicBounds(s)); return b;
  }
  /** nearest point on a segment list to p -> {d, t, seg, pt} (t in 0..1 within segment index `seg`) */
  function nearestOnSegments(segs, p) {
    let best = null;
    segs.forEach((s, idx) => {
      const N = isStraight(s) ? 1 : 24;
      let bt = 0, bd = Infinity;
      for (let k = 0; k <= N; k++) { const q = cubic(s.p0, s.c1, s.c2, s.p3, k / N), d = dist(p, q); if (d < bd) { bd = d; bt = k / N; } }
      let lo = Math.max(0, bt - 1 / N), hi = Math.min(1, bt + 1 / N);   // refine by ternary search
      for (let it = 0; it < 22 && !isStraight(s); it++) {
        const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
        if (dist(p, cubic(s.p0, s.c1, s.c2, s.p3, m1)) < dist(p, cubic(s.p0, s.c1, s.c2, s.p3, m2))) hi = m2; else lo = m1;
      }
      if (isStraight(s)) {
        const dx = s.p3.x - s.p0.x, dy = s.p3.y - s.p0.y, l2 = dx * dx + dy * dy;
        bt = l2 ? Math.max(0, Math.min(1, ((p.x - s.p0.x) * dx + (p.y - s.p0.y) * dy) / l2)) : 0;
      } else bt = (lo + hi) / 2;
      const pt = cubic(s.p0, s.c1, s.c2, s.p3, bt), d = dist(p, pt);
      if (!best || d < best.d) best = { d, t: bt, seg: idx, pt };
    });
    return best;
  }
  /** insert a new anchor on segment `seg` at parameter t without changing the curve's shape -> new anchors array */
  function insertAnchor(anchors, closed, seg, t) {
    const segs = segments(anchors, closed), s = segs[seg], [l, r] = splitCubic(s, t);
    const out = anchors.map((a) => ({ ...a }));
    const i = seg, j = (seg + 1) % anchors.length;
    const A = out[i], B = out[j];
    A.ho = isStraight(s) ? null : [l.c1.x - A.x, l.c1.y - A.y];
    B.hi = isStraight(s) ? null : [r.c2.x - B.x, r.c2.y - B.y];
    const mid = { x: l.p3.x, y: l.p3.y, hi: isStraight(s) ? null : [l.c2.x - l.p3.x, l.c2.y - l.p3.y], ho: isStraight(s) ? null : [r.c1.x - r.p0.x, r.c1.y - r.p0.y], m: 'free' };
    out.splice(i + 1, 0, mid);
    return out;
  }
  /** point inside a polygon (even-odd) */
  function inPolygon(pts, p) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j];
      if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }
  function distToPolyline(pts, p, closed) {
    let best = Infinity;
    const n = pts.length;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const a = pts[i], b = pts[(i + 1) % n], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
      best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
    }
    return best;
  }

  // ---- shape generators (in a w x h box) -----------------------------------------------------------------------------------
  function ellipseAnchors(w, h) {
    const rx = w / 2, ry = h / 2, cx = rx, cy = ry, kx = rx * KAPPA, ky = ry * KAPPA;
    return [
      { x: cx, y: 0, hi: [-kx, 0], ho: [kx, 0], m: 'mirror' }, { x: w, y: cy, hi: [0, -ky], ho: [0, ky], m: 'mirror' },
      { x: cx, y: h, hi: [kx, 0], ho: [-kx, 0], m: 'mirror' }, { x: 0, y: cy, hi: [0, ky], ho: [0, -ky], m: 'mirror' },
    ];
  }
  /** regular polygon (inner = 1) or star (inner < 1) with `n` points, inscribed in the box, first vertex at the top */
  function polygonAnchors(n, w, h, inner) {
    const out = [], cx = w / 2, cy = h / 2, star = inner > 0 && inner < 1, cnt = star ? n * 2 : n;
    for (let i = 0; i < cnt; i++) {
      const a = (-90 + (360 / cnt) * i) * RAD, k = star && i % 2 ? inner : 1;
      out.push({ x: cx + Math.cos(a) * cx * k, y: cy + Math.sin(a) * cy * k, hi: null, ho: null });
    }
    return out;
  }
  /** the linear gradient axis for an angle (0 = left to right, 90 = top to bottom) across a w x h box */
  function gradientLine(w, h, angle) {
    const a = angle * RAD, dx = Math.cos(a), dy = Math.sin(a), half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2, cx = w / 2, cy = h / 2;
    return { x1: cx - dx * half, y1: cy - dy * half, x2: cx + dx * half, y2: cy + dy * half };
  }

  // ---- snapping ------------------------------------------------------------------------------------------------------------
  function bestSnap(mv, tv, thr) {
    let best = null;
    for (const m of mv) for (const t of tv) { const d = t - m; if (Math.abs(d) <= thr && (!best || Math.abs(d) < Math.abs(best))) best = d; }
    return best;
  }
  /** guide lines that line up after moving by `d` on one axis. axis 'x' = vertical guide lines (constant x). */
  function alignedGuides(axis, d, box, targets) {
    const o = axis === 'x' ? 'y' : 'x', sz = axis === 'x' ? 'w' : 'h', osz = axis === 'x' ? 'h' : 'w', out = [], seen = new Set();
    const mv = [box[axis] + d, box[axis] + d + box[sz] / 2, box[axis] + d + box[sz]];
    for (const t of targets) {
      const tv = [t[axis], t[axis] + t[sz] / 2, t[axis] + t[sz]];
      for (const m of mv) for (const v of tv) {
        if (Math.abs(m - v) > 0.01) continue;
        const a = Math.min(box[o], t[o]), b = Math.max(box[o] + box[osz], t[o] + t[osz]), key = axis + v.toFixed(2);
        const ex = out.find((g) => g.key === key);
        if (ex) { ex.a = Math.min(ex.a, a); ex.b = Math.max(ex.b, b); } else { out.push({ type: 'line', axis, v, a, b, key }); seen.add(key); }
      }
    }
    return out;
  }
  /** equal-spacing candidates on one axis: returns {d, gaps:[{from,to,at}]} for the nearest one within thr, else null */
  function spacingSnap(axis, box, targets, thr) {
    const o = axis === 'x' ? 'y' : 'x', sz = axis === 'x' ? 'w' : 'h', osz = axis === 'x' ? 'h' : 'w';
    const row = targets.filter((t) => t[o] < box[o] + box[osz] && t[o] + t[osz] > box[o]).sort((a, b) => a[axis] - b[axis]);
    const pos = box[axis], size = box[sz], at = box[o] + box[osz] / 2;
    let best = null;
    const consider = (want, gaps) => { const d = want - pos; if (Math.abs(d) <= thr && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, gaps }; };
    for (let i = 0; i + 1 < row.length; i++) {
      const a = row[i], b = row[i + 1], ar = a[axis] + a[sz], gap = b[axis] - ar;
      if (gap <= 0) continue;
      consider(b[axis] + b[sz] + gap, [{ from: ar, to: b[axis], at }, { from: b[axis] + b[sz], to: b[axis] + b[sz] + gap, at }]);          // right of b, same gap
      consider(a[axis] - gap - size, [{ from: a[axis] - gap, to: a[axis], at }, { from: ar, to: b[axis], at }]);                          // left of a, same gap
      if (gap > size) { const g = (gap - size) / 2; consider(ar + g, [{ from: ar, to: ar + g, at }, { from: ar + g + size, to: b[axis], at }]); } // centred between
    }
    return best;
  }
  /** Snap a moving box to the other boxes. Returns {dx, dy, guides}. Edge/centre alignment wins over equal spacing. */
  function snapMove(box, targets, thr) {
    let dx = bestSnap([box.x, box.x + box.w / 2, box.x + box.w], targets.flatMap((t) => [t.x, t.x + t.w / 2, t.x + t.w]), thr);
    let dy = bestSnap([box.y, box.y + box.h / 2, box.y + box.h], targets.flatMap((t) => [t.y, t.y + t.h / 2, t.y + t.h]), thr);
    const guides = [];
    let sx = null, sy = null;
    if (dx === null) { sx = spacingSnap('x', box, targets, thr); if (sx) dx = sx.d; }
    if (dy === null) { sy = spacingSnap('y', box, targets, thr); if (sy) dy = sy.d; }
    dx = dx || 0; dy = dy || 0;
    const moved = { x: box.x + dx, y: box.y + dy, w: box.w, h: box.h };
    guides.push(...alignedGuides('x', dx, box, targets), ...alignedGuides('y', dy, box, targets));
    if (sx) guides.push({ type: 'gap', axis: 'x', gaps: sx.gaps });
    if (sy) guides.push({ type: 'gap', axis: 'y', gaps: sy.gaps.map((g) => ({ from: g.from, to: g.to, at: g.at })) });
    return { dx, dy, guides, box: moved };
  }
  /** Snap the edges that are being dragged during a resize. edges: {l,r,t,b} booleans. Returns the adjusted box + guides. */
  function snapResize(box, targets, thr, edges) {
    const tx = targets.flatMap((t) => [t.x, t.x + t.w / 2, t.x + t.w]), ty = targets.flatMap((t) => [t.y, t.y + t.h / 2, t.y + t.h]);
    let { x, y, w, h } = box;
    if (edges.l) { const d = bestSnap([x], tx, thr); if (d !== null) { x += d; w -= d; } }
    if (edges.r) { const d = bestSnap([x + w], tx, thr); if (d !== null) w += d; }
    if (edges.t) { const d = bestSnap([y], ty, thr); if (d !== null) { y += d; h -= d; } }
    if (edges.b) { const d = bestSnap([y + h], ty, thr); if (d !== null) h += d; }
    const out = { x, y, w, h };
    const guides = [];
    for (const g of [...alignedGuides('x', 0, out, targets), ...alignedGuides('y', 0, out, targets)]) {
      const hit = (g.axis === 'x' && ((edges.l && Math.abs(g.v - x) < 0.01) || (edges.r && Math.abs(g.v - x - w) < 0.01))) || (g.axis === 'y' && ((edges.t && Math.abs(g.v - y) < 0.01) || (edges.b && Math.abs(g.v - y - h) < 0.01)));
      if (hit) guides.push(g);
    }
    return { box: out, guides };
  }

  // ---- alignment and distribution ------------------------------------------------------------------------------------------
  /** deltas {dx,dy} per box so they align to `ref` (default: the union of the boxes) */
  function align(boxes, mode, ref) {
    const r = ref || boxes.reduce((u, b) => union(u, b), null);
    return boxes.map((b) => {
      switch (mode) {
        case 'left': return { dx: r.x - b.x, dy: 0 };
        case 'hcenter': return { dx: r.x + r.w / 2 - (b.x + b.w / 2), dy: 0 };
        case 'right': return { dx: r.x + r.w - (b.x + b.w), dy: 0 };
        case 'top': return { dx: 0, dy: r.y - b.y };
        case 'vcenter': return { dx: 0, dy: r.y + r.h / 2 - (b.y + b.h / 2) };
        case 'bottom': return { dx: 0, dy: r.y + r.h - (b.y + b.h) };
        default: return { dx: 0, dy: 0 };
      }
    });
  }
  /** equal gaps between boxes along an axis ('h' or 'v'); the two outermost stay where they are */
  function distribute(boxes, axis) {
    const p = axis === 'h' ? 'x' : 'y', s = axis === 'h' ? 'w' : 'h';
    const order = boxes.map((b, i) => i).sort((a, b) => boxes[a][p] - boxes[b][p]);
    const out = boxes.map(() => ({ dx: 0, dy: 0 }));
    if (boxes.length < 3) return out;
    const first = boxes[order[0]], last = boxes[order[order.length - 1]];
    const total = boxes.reduce((t, b) => t + b[s], 0), gap = (last[p] + last[s] - first[p] - total) / (boxes.length - 1);
    let cur = first[p] + first[s] + gap;
    for (let k = 1; k < order.length - 1; k++) {
      const b = boxes[order[k]]; out[order[k]][axis === 'h' ? 'dx' : 'dy'] = cur - b[p]; cur += b[s] + gap;
    }
    return out;
  }

  return {
    RAD, KAPPA, ident, mul, inv, apply, translate, rotation, boxMatrix, angleOf, corners, aabb, union, boxesIntersect, boxContains, rotatePoint, dist,
    cubic, splitCubic, segments, isStraight, flatten, cubicBounds, pathBounds, nearestOnSegments, insertAnchor, inPolygon, distToPolyline,
    ellipseAnchors, polygonAnchors, gradientLine, snapMove, snapResize, spacingSnap, align, distribute,
  };
});
