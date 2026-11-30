/* IMPULSE - geometry.js : convex hull, polygon queries, Ramer-Douglas-Peucker, and convex decomposition of simple polygons
   (ear clipping, then Hertel-Mehlhorn merging). Points are {x, y}. Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Impulse = root.Impulse || {}; root.Impulse.Geometry = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const cross = (ax, ay, bx, by) => ax * by - ay * bx;

  /** Signed area: positive for counter-clockwise polygons. */
  function signedArea(p) {
    let a = 0;
    for (let i = 0, n = p.length; i < n; i++) { const q = p[i], r = p[(i + 1) % n]; a += q.x * r.y - r.x * q.y; }
    return a / 2;
  }
  function centroid(p) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0, n = p.length; i < n; i++) { const q = p[i], r = p[(i + 1) % n], c = q.x * r.y - r.x * q.y; a += c; cx += (q.x + r.x) * c; cy += (q.y + r.y) * c; }
    return Math.abs(a) < 1e-300 ? { x: p[0].x, y: p[0].y } : { x: cx / (3 * a), y: cy / (3 * a) };
  }

  /** Andrew's monotone chain. Returns the CCW hull without collinear or duplicate points. */
  function convexHull(points) {
    const pts = points.map((q) => ({ x: q.x, y: q.y })).sort((a, b) => a.x - b.x || a.y - b.y);
    const u = [];
    for (const q of pts) if (!u.length || u[u.length - 1].x !== q.x || u[u.length - 1].y !== q.y) u.push(q);
    if (u.length < 3) return u;
    const lower = [];
    for (const q of u) {
      while (lower.length >= 2 && cross(lower[lower.length - 1].x - lower[lower.length - 2].x, lower[lower.length - 1].y - lower[lower.length - 2].y, q.x - lower[lower.length - 1].x, q.y - lower[lower.length - 1].y) <= 0) lower.pop();
      lower.push(q);
    }
    const upper = [];
    for (let i = u.length - 1; i >= 0; i--) {
      const q = u[i];
      while (upper.length >= 2 && cross(upper[upper.length - 1].x - upper[upper.length - 2].x, upper[upper.length - 1].y - upper[upper.length - 2].y, q.x - upper[upper.length - 1].x, q.y - upper[upper.length - 1].y) <= 0) upper.pop();
      upper.push(q);
    }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }

  function isConvex(p, tol) {
    tol = tol || 0;
    const n = p.length;
    if (n < 3) return true;
    for (let i = 0; i < n; i++) {
      const a = p[i], b = p[(i + 1) % n], c = p[(i + 2) % n];
      if (cross(b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y) < -tol) return false;
    }
    return true;
  }

  function pointInPolygon(p, x, y) {
    let inside = false;
    for (let i = 0, n = p.length, j = n - 1; i < n; j = i++) {
      const a = p[i], b = p[j];
      if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }

  function segmentsIntersect(a, b, c, d) {
    const d1 = cross(b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y), d2 = cross(b.x - a.x, b.y - a.y, d.x - a.x, d.y - a.y);
    const d3 = cross(d.x - c.x, d.y - c.y, a.x - c.x, a.y - c.y), d4 = cross(d.x - c.x, d.y - c.y, b.x - c.x, b.y - c.y);
    return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0)) && d1 !== 0 && d2 !== 0 && d3 !== 0 && d4 !== 0;
  }
  /** True when no two non-adjacent edges cross (proper crossings only; touching vertices are tolerated by the caller's cleanup). */
  function isSimple(p) {
    const n = p.length;
    for (let i = 0; i < n; i++) {
      const a = p[i], b = p[(i + 1) % n];
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        if (segmentsIntersect(a, b, p[j], p[(j + 1) % n])) return false;
      }
    }
    return true;
  }

  /** Drop consecutive duplicates and collinear vertices (relative tolerance), force counter-clockwise order. */
  function cleanPolygon(pts, tol) {
    let p = pts.map((q) => ({ x: q.x, y: q.y }));
    tol = tol === undefined ? 1e-9 : tol;
    let changed = true;
    while (changed && p.length >= 3) {
      changed = false;
      const out = [];
      const n = p.length;
      for (let i = 0; i < n; i++) {
        const a = p[(i + n - 1) % n], b = p[i], c = p[(i + 1) % n];
        const l1 = Math.hypot(b.x - a.x, b.y - a.y), l2 = Math.hypot(c.x - b.x, c.y - b.y);
        if (l1 < 1e-12 || l2 < 1e-12) { changed = true; continue; }
        if (Math.abs(cross(b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y)) <= tol * l1 * l2 && (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) > 0) { changed = true; continue; }
        out.push(b);
      }
      if (changed) p = out;
    }
    if (p.length >= 3 && signedArea(p) < 0) p.reverse();
    return p;
  }

  /** Ramer-Douglas-Peucker on an open polyline. */
  function simplifyPolyline(pts, eps) {
    if (pts.length < 3) return pts.slice();
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [s, e] = stack.pop();
      const a = pts[s], b = pts[e], dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy);
      let md = -1, mi = -1;
      for (let i = s + 1; i < e; i++) {
        const d = L < 1e-12 ? Math.hypot(pts[i].x - a.x, pts[i].y - a.y) : Math.abs(cross(dx, dy, pts[i].x - a.x, pts[i].y - a.y)) / L;
        if (d > md) { md = d; mi = i; }
      }
      if (md > eps) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
    }
    const out = [];
    for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
    return out;
  }
  /** Simplify a free-drawn closed stroke: RDP on the open path, close it, clean. */
  function simplifyClosed(pts, eps) {
    if (pts.length < 4) return cleanPolygon(pts);
    // split at the farthest point from the start so that RDP does not collapse the loop
    let fi = 0, fd = -1;
    for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i].x - pts[0].x, pts[i].y - pts[0].y); if (d > fd) { fd = d; fi = i; } }
    const a = simplifyPolyline(pts.slice(0, fi + 1), eps), b = simplifyPolyline(pts.slice(fi).concat([pts[0]]), eps);
    return cleanPolygon(a.concat(b.slice(1, b.length - 1)), 1e-6);
  }

  // ---------------------------------------------------------------- ear clipping
  function triangulate(poly) {
    const n = poly.length, tris = [];
    if (n < 3) return tris;
    let sc = 0;
    for (const q of poly) sc = Math.max(sc, Math.abs(q.x), Math.abs(q.y));
    const eps = 1e-12 * Math.max(1, sc * sc);
    const idx = []; for (let i = 0; i < n; i++) idx.push(i);
    let guard = 0;
    const inTri = (p, a, b, c) => {
      if ((p.x === a.x && p.y === a.y) || (p.x === b.x && p.y === b.y) || (p.x === c.x && p.y === c.y)) return false;
      return cross(b.x - a.x, b.y - a.y, p.x - a.x, p.y - a.y) >= -eps && cross(c.x - b.x, c.y - b.y, p.x - b.x, p.y - b.y) >= -eps && cross(a.x - c.x, a.y - c.y, p.x - c.x, p.y - c.y) >= -eps;
    };
    while (idx.length > 3 && guard++ < 4 * n * n) {
      const m = idx.length;
      let ear = -1, bestConvex = -1, bestCross = 0;
      for (let i = 0; i < m; i++) {
        const ia = idx[(i + m - 1) % m], ib = idx[i], ic = idx[(i + 1) % m];
        const a = poly[ia], b = poly[ib], c = poly[ic];
        const cr = cross(b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y);
        if (cr <= eps) continue;
        if (cr > bestCross) { bestCross = cr; bestConvex = i; }
        let ok = true;
        for (let k = 0; k < m; k++) { const ik = idx[k]; if (ik === ia || ik === ib || ik === ic) continue; if (inTri(poly[ik], a, b, c)) { ok = false; break; } }
        if (ok) { ear = i; break; }
      }
      if (ear < 0) {
        // numerically degenerate: drop a zero-area vertex if there is one, otherwise force the most convex corner
        let zi = -1;
        for (let i = 0; i < m; i++) { const a = poly[idx[(i + m - 1) % m]], b = poly[idx[i]], c = poly[idx[(i + 1) % m]]; if (Math.abs(cross(b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y)) <= eps) { zi = i; break; } }
        if (zi >= 0) { idx.splice(zi, 1); continue; }
        ear = bestConvex >= 0 ? bestConvex : 0;
      }
      const m2 = idx.length;
      tris.push([idx[(ear + m2 - 1) % m2], idx[ear], idx[(ear + 1) % m2]]);
      idx.splice(ear, 1);
    }
    if (idx.length === 3) tris.push([idx[0], idx[1], idx[2]]);
    return tris;
  }

  /**
   * Convex decomposition of a simple polygon (any winding). Returns an array of CCW convex polygons whose union is the input.
   * opts.maxVerts (default 8) bounds the piece size. For a self-intersecting input the caller should
   * check isSimple() first and fall back to the convex hull.
   */
  function decompose(points, opts) {
    const maxVerts = (opts && opts.maxVerts) || 8;
    const poly = cleanPolygon(points, 1e-10);
    if (poly.length < 3) return [];
    if (isConvex(poly, 0) && poly.length <= maxVerts) return [poly];
    const tris = triangulate(poly);
    const polys = tris.map((t) => t.slice());
    const convexAt = (a, b, c) => cross(b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y) >= -1e-12;
    let merged = true;
    while (merged) {
      merged = false;
      outer: for (let i = 0; i < polys.length; i++) {
        const P = polys[i];
        for (let j = i + 1; j < polys.length; j++) {
          const Q = polys[j];
          if (P.length + Q.length - 2 > maxVerts) continue;
          // find edge a->b in P with b->a in Q
          let pa = -1, qa = -1;
          for (let x = 0; x < P.length && pa < 0; x++) {
            const a = P[x], b = P[(x + 1) % P.length];
            for (let y = 0; y < Q.length; y++) if (Q[y] === b && Q[(y + 1) % Q.length] === a) { pa = x; qa = y; break; }
          }
          if (pa < 0) continue;
          const out = [];
          for (let k = 1; k <= P.length; k++) out.push(P[(pa + k) % P.length]);        // b ... a
          for (let k = 2; k < Q.length; k++) out.push(Q[(qa + k) % Q.length]);        // after a, up to before b
          let ok = true;
          for (let k = 0; k < out.length && ok; k++) ok = convexAt(poly[out[(k + out.length - 1) % out.length]], poly[out[k]], poly[out[(k + 1) % out.length]]);
          if (!ok) continue;
          polys[i] = out; polys.splice(j, 1); merged = true; break outer;
        }
      }
    }
    const res = [];
    for (const idxs of polys) {
      const pts = cleanPolygon(idxs.map((k) => poly[k]), 1e-12);
      if (pts.length >= 3 && Math.abs(signedArea(pts)) > 1e-14) res.push(pts);
    }
    return res;
  }

  return { signedArea, centroid, convexHull, isConvex, isSimple, pointInPolygon, cleanPolygon, simplifyPolyline, simplifyClosed, triangulate, decompose };
});
