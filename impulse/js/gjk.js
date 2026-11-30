/* IMPULSE - gjk.js : GJK distance, EPA penetration, and time of impact by conservative advancement.
   Works on any pair of shapes (their cores; the radii are added by the callers). Transforms are { x, y, c, s }. Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.Impulse = root.Impulse || {}; root.Impulse.GJK = factory(root.Impulse.Util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';

  // simplex scratch (3 vertices)
  const wAx = new Float64Array(3), wAy = new Float64Array(3), wBx = new Float64Array(3), wBy = new Float64Array(3);
  const wx = new Float64Array(3), wy = new Float64Array(3), lam = new Float64Array(3);
  const iA = new Int32Array(3), iB = new Int32Array(3);
  const saveA = new Int32Array(3), saveB = new Int32Array(3);
  let count = 0;

  function copyV(d, s) { wAx[d] = wAx[s]; wAy[d] = wAy[s]; wBx[d] = wBx[s]; wBy[d] = wBy[s]; wx[d] = wx[s]; wy[d] = wy[s]; lam[d] = lam[s]; iA[d] = iA[s]; iB[d] = iB[s]; }
  function setVertex(k, ia, ib, sA, xfA, sB, xfB) {
    iA[k] = ia; iB[k] = ib;
    const ax = sA.x[ia], ay = sA.y[ia], bx = sB.x[ib], by = sB.y[ib];
    wAx[k] = xfA.x + xfA.c * ax - xfA.s * ay; wAy[k] = xfA.y + xfA.s * ax + xfA.c * ay;
    wBx[k] = xfB.x + xfB.c * bx - xfB.s * by; wBy[k] = xfB.y + xfB.s * bx + xfB.c * by;
    wx[k] = wBx[k] - wAx[k]; wy[k] = wBy[k] - wAy[k];
  }
  function solve2() {
    const e12x = wx[1] - wx[0], e12y = wy[1] - wy[0];
    const d12_2 = -(wx[0] * e12x + wy[0] * e12y);
    if (d12_2 <= 0) { lam[0] = 1; count = 1; return; }
    const d12_1 = wx[1] * e12x + wy[1] * e12y;
    if (d12_1 <= 0) { lam[1] = 1; count = 1; copyV(0, 1); return; }
    const inv = 1 / (d12_1 + d12_2);
    lam[0] = d12_1 * inv; lam[1] = d12_2 * inv; count = 2;
  }
  function solve3() {
    const e12x = wx[1] - wx[0], e12y = wy[1] - wy[0];
    const d12_1 = wx[1] * e12x + wy[1] * e12y, d12_2 = -(wx[0] * e12x + wy[0] * e12y);
    const e13x = wx[2] - wx[0], e13y = wy[2] - wy[0];
    const d13_1 = wx[2] * e13x + wy[2] * e13y, d13_2 = -(wx[0] * e13x + wy[0] * e13y);
    const e23x = wx[2] - wx[1], e23y = wy[2] - wy[1];
    const d23_1 = wx[2] * e23x + wy[2] * e23y, d23_2 = -(wx[1] * e23x + wy[1] * e23y);
    const n123 = e12x * e13y - e12y * e13x;
    const d123_1 = n123 * (wx[1] * wy[2] - wy[1] * wx[2]);
    const d123_2 = n123 * (wx[2] * wy[0] - wy[2] * wx[0]);
    const d123_3 = n123 * (wx[0] * wy[1] - wy[0] * wx[1]);
    if (d12_2 <= 0 && d13_2 <= 0) { lam[0] = 1; count = 1; return; }
    if (d12_1 > 0 && d12_2 > 0 && d123_3 <= 0) { const inv = 1 / (d12_1 + d12_2); lam[0] = d12_1 * inv; lam[1] = d12_2 * inv; count = 2; return; }
    if (d13_1 > 0 && d13_2 > 0 && d123_2 <= 0) { const inv = 1 / (d13_1 + d13_2); lam[0] = d13_1 * inv; lam[2] = d13_2 * inv; count = 2; copyV(1, 2); return; }
    if (d12_1 <= 0 && d23_2 <= 0) { lam[1] = 1; count = 1; copyV(0, 1); return; }
    if (d13_1 <= 0 && d23_1 <= 0) { lam[2] = 1; count = 1; copyV(0, 2); return; }
    if (d23_1 > 0 && d23_2 > 0 && d123_1 <= 0) { const inv = 1 / (d23_1 + d23_2); lam[1] = d23_1 * inv; lam[2] = d23_2 * inv; count = 2; copyV(0, 2); return; }
    const inv = 1 / (d123_1 + d123_2 + d123_3);
    lam[0] = d123_1 * inv; lam[1] = d123_2 * inv; lam[2] = d123_3 * inv; count = 3;
  }

  /**
   * GJK distance between the cores of sA and sB. out receives { dist, ax, ay, bx, by (witness points, world), overlap, iters, simplex }.
   * When the cores overlap, dist = 0 and out.simplex holds the three Minkowski-difference vertices (for EPA).
   */
  function distance(sA, xfA, sB, xfB, out) {
    count = 1;
    setVertex(0, 0, 0, sA, xfA, sB, xfB); lam[0] = 1;
    let iter = 0;
    while (iter < 30) {
      const sc = count;
      for (let i = 0; i < sc; i++) { saveA[i] = iA[i]; saveB[i] = iB[i]; }
      if (count === 2) solve2(); else if (count === 3) solve3();
      if (count === 3) break;
      let dx, dy;
      if (count === 1) { dx = -wx[0]; dy = -wy[0]; }
      else {
        const ex = wx[1] - wx[0], ey = wy[1] - wy[0], sgn = ex * (-wy[0]) - ey * (-wx[0]);
        if (sgn > 0) { dx = -ey; dy = ex; } else { dx = ey; dy = -ex; }
      }
      if (dx * dx + dy * dy < 1e-30) break;
      // support of A along -d, of B along +d (world directions -> local)
      const ldAx = xfA.c * -dx + xfA.s * -dy, ldAy = -xfA.s * -dx + xfA.c * -dy;
      const ldBx = xfB.c * dx + xfB.s * dy, ldBy = -xfB.s * dx + xfB.c * dy;
      const ia = sA.support(ldAx, ldAy), ib = sB.support(ldBx, ldBy);
      iter++;
      let dup = false;
      for (let i = 0; i < sc; i++) if (ia === saveA[i] && ib === saveB[i]) { dup = true; break; }
      if (dup) break;
      setVertex(count, ia, ib, sA, xfA, sB, xfB);
      count++;
    }
    let ax = 0, ay = 0, bx = 0, by = 0;
    for (let i = 0; i < count; i++) { ax += lam[i] * wAx[i]; ay += lam[i] * wAy[i]; bx += lam[i] * wBx[i]; by += lam[i] * wBy[i]; }
    out.iters = iter; out.overlap = count === 3;
    if (count === 3) {
      out.dist = 0; out.ax = out.bx = ax; out.ay = out.by = ay;
      out.simplex = out.simplex || [{}, {}, {}];
      for (let i = 0; i < 3; i++) { const v = out.simplex[i]; v.x = wx[i]; v.y = wy[i]; v.ax = wAx[i]; v.ay = wAy[i]; v.bx = wBx[i]; v.by = wBy[i]; }
    } else { out.ax = ax; out.ay = ay; out.bx = bx; out.by = by; out.dist = Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay)); }
    return out;
  }

  function supportDiff(sA, xfA, sB, xfB, dx, dy, v) {
    // Minkowski difference B - A farthest along (dx, dy)
    const ia = sA.support(xfA.c * -dx + xfA.s * -dy, -xfA.s * -dx + xfA.c * -dy);
    const ib = sB.support(xfB.c * dx + xfB.s * dy, -xfB.s * dx + xfB.c * dy);
    v.ax = xfA.x + xfA.c * sA.x[ia] - xfA.s * sA.y[ia]; v.ay = xfA.y + xfA.s * sA.x[ia] + xfA.c * sA.y[ia];
    v.bx = xfB.x + xfB.c * sB.x[ib] - xfB.s * sB.y[ib]; v.by = xfB.y + xfB.s * sB.x[ib] + xfB.c * sB.y[ib];
    v.x = v.bx - v.ax; v.y = v.by - v.ay;
    return v;
  }

  /**
   * Expanding polytope algorithm on the cores. Returns { nx, ny (unit, from A towards B), depth, ax, ay, bx, by } where moving B by
   * +depth * n separates the cores, or null when they are disjoint. depth is the core penetration (radii are added by the caller).
   */
  function penetration(sA, xfA, sB, xfB, out) {
    const g = distance(sA, xfA, sB, xfB, _g);
    if (!g.overlap && g.dist > 1e-9) return null;
    let poly;
    if (g.overlap) poly = g.simplex.map((v) => ({ x: v.x, y: v.y, ax: v.ax, ay: v.ay, bx: v.bx, by: v.by }));
    else {
      // touching / degenerate: build a polytope from supports in several directions
      poly = [];
      const K = 12;
      for (let k = 0; k < K; k++) {
        const a = (k / K) * U.TWO_PI, v = supportDiff(sA, xfA, sB, xfB, Math.cos(a), Math.sin(a), {});
        if (!poly.length || Math.abs(poly[poly.length - 1].x - v.x) + Math.abs(poly[poly.length - 1].y - v.y) > 1e-12) poly.push(v);
      }
      // remove duplicates (adjacent and wrap-around)
      while (poly.length > 1 && Math.abs(poly[0].x - poly[poly.length - 1].x) + Math.abs(poly[0].y - poly[poly.length - 1].y) <= 1e-12) poly.pop();
    }
    // make counter-clockwise
    if (poly.length >= 3) { let a2 = 0; for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; a2 += p.x * q.y - q.x * p.y; } if (a2 < 0) poly.reverse(); }
    if (poly.length < 3) {   // fully degenerate: both cores collapse to a point/segment difference
      out.nx = 1; out.ny = 0; out.depth = 0; out.ax = g.ax; out.ay = g.ay; out.bx = g.bx; out.by = g.by; return out;
    }
    let bestI = 0, bestD = Infinity, bnx = 0, bny = 0;
    for (let iter = 0; iter < 64; iter++) {
      bestD = Infinity;
      const n = poly.length;
      for (let i = 0; i < n; i++) {
        const a = poly[i], b = poly[(i + 1) % n], ex = b.x - a.x, ey = b.y - a.y, l = Math.sqrt(ex * ex + ey * ey);
        if (l < 1e-300) continue;
        const nx = ey / l, ny = -ex / l, d = nx * a.x + ny * a.y;
        if (d < bestD) { bestD = d; bestI = i; bnx = nx; bny = ny; }
      }
      const v = supportDiff(sA, xfA, sB, xfB, bnx, bny, {});
      const d = bnx * v.x + bny * v.y;
      if (d - bestD < 1e-10) break;
      // replace every edge that is visible from the new vertex (a plain split of the closest edge is not enough: the origin could
      // end up outside a new edge); the visible edges are one contiguous chain of the convex polytope
      const n2 = poly.length, vis = new Array(n2);
      for (let i = 0; i < n2; i++) {
        const a_ = poly[i], b_ = poly[(i + 1) % n2], ex = b_.x - a_.x, ey = b_.y - a_.y, l = Math.sqrt(ex * ex + ey * ey) || 1;
        vis[i] = (ey / l) * (v.x - a_.x) + (-ex / l) * (v.y - a_.y) > 1e-12;
      }
      let first = -1;
      for (let i = 0; i < n2; i++) if (vis[i] && !vis[(i + n2 - 1) % n2]) { first = i; break; }
      if (first < 0) { poly.splice(bestI + 1, 0, v); continue; }
      let last = first; while (vis[(last + 1) % n2]) last = (last + 1) % n2;
      const keep = [];
      for (let k = (last + 1) % n2; ; k = (k + 1) % n2) { keep.push(poly[k]); if (k === first) break; }   // from the end of the chain round to its start
      keep.push(v);
      poly = keep;
    }
    const a = poly[bestI], b = poly[(bestI + 1) % poly.length];
    const ex = b.x - a.x, ey = b.y - a.y, L2 = ex * ex + ey * ey;
    let t = L2 > 0 ? -(a.x * ex + a.y * ey) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    out.nx = -bnx; out.ny = -bny; out.depth = Math.max(0, bestD);
    out.ax = a.ax + t * (b.ax - a.ax); out.ay = a.ay + t * (b.ay - a.ay); out.bx = a.bx + t * (b.bx - a.bx); out.by = a.by + t * (b.by - a.by);
    return out;
  }
  const _g = {};

  // ---------------------------------------------------------------- sweeps and time of impact
  /** Motion of a body's centre of mass from (c0, a0) to (c1, a1); lc = local centre; rmax = largest distance of a core point from the COM (the shape radius does not rotate, so it is not included). */
  function makeSweep(c0x, c0y, a0, c1x, c1y, a1, lcx, lcy, rmax) { return { c0x, c0y, a0, c1x, c1y, a1, lcx, lcy, rmax }; }
  function sweepXf(sw, t, out) {
    const a = sw.a0 + (sw.a1 - sw.a0) * t, c = Math.cos(a), s = Math.sin(a);
    const cx = sw.c0x + (sw.c1x - sw.c0x) * t, cy = sw.c0y + (sw.c1y - sw.c0y) * t;
    out.c = c; out.s = s; out.x = cx - (c * sw.lcx - s * sw.lcy); out.y = cy - (s * sw.lcx + c * sw.lcy);
    return out;
  }
  const _xa = { x: 0, y: 0, c: 1, s: 0 }, _xb = { x: 0, y: 0, c: 1, s: 0 }, _gd = {};

  /**
   * Conservative-advancement time of impact between two sweeping shapes over t in [0, tMax].
   * out.state: 'hit' (separation reached target at out.t), 'overlap' (already within target at t = 0), or 'none'.
   */
  function timeOfImpact(sA, swA, sB, swB, target, tMax, out) {
    const radii = sA.r + sB.r, tol = 0.25 * U.LINEAR_SLOP;
    const Dx = (swB.c1x - swB.c0x) - (swA.c1x - swA.c0x), Dy = (swB.c1y - swB.c0y) - (swA.c1y - swA.c0y);
    const wBound = Math.abs(swA.a1 - swA.a0) * swA.rmax + Math.abs(swB.a1 - swB.a0) * swB.rmax;
    let t = 0, tgt = target;
    out.state = 'none'; out.t = tMax; out.iters = 0;
    for (let iter = 0; iter < 48; iter++) {
      sweepXf(swA, t, _xa); sweepXf(swB, t, _xb);
      const g = distance(sA, _xa, sB, _xb, _gd);
      out.iters = iter + 1;
      const d = g.overlap ? -1 : g.dist - radii;
      if (iter === 0 && d <= target + tol) {
        // already touching: the contact solver owns this pair. Only intervene when the *actual* motion of the two witness points would carry the
        // shapes through each other this step (e.g. a box pivoting about a corner at speed); the conservative rotation bound would freeze sliders.
        out.state = 'overlap'; out.t = 0;
        if (g.overlap || d <= 0 || target <= 0) return out;
        const nx0 = (g.bx - g.ax) / g.dist, ny0 = (g.by - g.ay) / g.dist, qx = 0.5 * (g.ax + g.bx), qy = 0.5 * (g.ay + g.by);
        const dBa = swB.a1 - swB.a0, dAa = swA.a1 - swA.a0;
        const vBx = (swB.c1x - swB.c0x) - dBa * (qy - swB.c0y), vBy = (swB.c1y - swB.c0y) + dBa * (qx - swB.c0x);
        const vAx = (swA.c1x - swA.c0x) - dAa * (qy - swA.c0y), vAy = (swA.c1y - swA.c0y) + dAa * (qx - swA.c0x);
        const closing0 = -((vBx - vAx) * nx0 + (vBy - vAy) * ny0);
        const room = Math.max(d - 0.25 * target, 0);
        if (closing0 > room + tol) { const tt = room / closing0; if (tt < tMax) { out.state = 'hit'; out.t = tt; out.nx = nx0; out.ny = ny0; out.px = qx; out.py = qy; } }
        return out;
      }
      if (d <= tgt + tol) {
        out.state = 'hit'; out.t = t;
        out.nx = g.overlap ? 0 : (g.bx - g.ax) / (g.dist || 1); out.ny = g.overlap ? 0 : (g.by - g.ay) / (g.dist || 1);
        out.px = 0.5 * (g.ax + g.bx); out.py = 0.5 * (g.ay + g.by);
        return out;
      }
      const nx = (g.bx - g.ax) / g.dist, ny = (g.by - g.ay) / g.dist;
      const closing = -(Dx * nx + Dy * ny) + wBound;
      if (closing <= 1e-12) return out;
      t += (d - tgt) / closing;
      if (t >= tMax) return out;
    }
    out.state = 'hit'; out.t = t;     // iteration cap: t is still a safe (non-tunnelling) lower bound
    return out;
  }

  return { distance, penetration, supportDiff, makeSweep, sweepXf, timeOfImpact };
});
