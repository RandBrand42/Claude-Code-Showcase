/* IMPULSE - collide.js : narrowphase. Produces a contact manifold (up to two points, world space, normal from A to B) for a shape pair.
     circle-circle            analytic
     polygon/capsule/edge-circle   Voronoi regions of the polygon core
     polygon-polygon (and capsules, edges)   SAT over face normals, reference/incident face selection, Sutherland-Hodgman clipping
                              with a closest-feature path for separated corners ("rounded" contacts)
     polygon-polygon, alternative path   GJK distance / EPA penetration for the normal, then the same clipping (world.narrowphase = 'gjk')
   Contacts carry a feature id so the solver can warm start across frames. Separations are signed (negative = penetration) and
   include the shape radii. Manifold points are generated up to `margin` of positive separation (speculative contacts). Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'), require('./shapes.js'), require('./gjk.js'));
  else { root.Impulse = root.Impulse || {}; root.Impulse.Collide = factory(root.Impulse.Util, root.Impulse.Shapes, root.Impulse.GJK); }
})(typeof self !== 'undefined' ? self : this, function (U, S, GJK) {
  'use strict';

  const CIRCLE = S.CIRCLE;
  const SLOP = U.LINEAR_SLOP;

  class ManifoldPoint {
    constructor() {
      this.x = 0; this.y = 0; this.sep = 0; this.id = 0;
      this.nI = 0; this.tI = 0;                       // accumulated impulses (persist across frames through feature ids)
      this.rAx = 0; this.rAy = 0; this.rBx = 0; this.rBy = 0;
      this.nMass = 0; this.tMass = 0; this.bias = 0; this.relVel = 0; this.pI = 0; this.rI = 0;
    }
  }
  class Manifold {
    constructor() { this.n = 0; this.nx = 0; this.ny = 0; this.pts = [new ManifoldPoint(), new ManifoldPoint()]; }
    /** Smallest separation among the points (Infinity when empty). */
    minSep() { let s = Infinity; for (let i = 0; i < this.n; i++) if (this.pts[i].sep < s) s = this.pts[i].sep; return s; }
  }

  // ---------------------------------------------------------------- scratch (grown on demand)
  let CAP = 64;
  let bx = new Float64Array(CAP), by = new Float64Array(CAP), bnx = new Float64Array(CAP), bny = new Float64Array(CAP);
  let rvx = new Float64Array(CAP), rvy = new Float64Array(CAP), rnx = new Float64Array(CAP), rny = new Float64Array(CAP);
  let ivx = new Float64Array(CAP), ivy = new Float64Array(CAP), inx = new Float64Array(CAP), iny = new Float64Array(CAP);
  function ensure(n) {
    if (n <= CAP) return;
    CAP = Math.max(n, CAP * 2);
    const f = () => new Float64Array(CAP);
    bx = f(); by = f(); bnx = f(); bny = f(); rvx = f(); rvy = f(); rnx = f(); rny = f(); ivx = f(); ivy = f(); inx = f(); iny = f();
  }
  let nR = 0, nI = 0;     // sizes of the reference / incident scratch polygons
  let sepEdgeA = 0, sepValA = 0, sepEdgeB = 0, sepValB = 0;

  // segment-segment closest points (Ericson); results in sf1, sf2 and the return value (squared distance)
  let sf1 = 0, sf2 = 0;
  function segDist(p1x, p1y, q1x, q1y, p2x, p2y, q2x, q2y) {
    const d1x = q1x - p1x, d1y = q1y - p1y, d2x = q2x - p2x, d2y = q2y - p2y, rx = p1x - p2x, ry = p1y - p2y;
    const dd1 = d1x * d1x + d1y * d1y, dd2 = d2x * d2x + d2y * d2y, rd1 = rx * d1x + ry * d1y, rd2 = rx * d2x + ry * d2y;
    const eps = 1e-24;
    let f1 = 0, f2 = 0;
    if (dd1 < eps || dd2 < eps) {
      if (dd1 >= eps) f1 = Math.min(1, Math.max(0, -rd1 / dd1));
      else if (dd2 >= eps) f2 = Math.min(1, Math.max(0, rd2 / dd2));
    } else {
      const d12 = d1x * d2x + d1y * d2y, denom = dd1 * dd2 - d12 * d12;
      if (denom !== 0) f1 = Math.min(1, Math.max(0, (d12 * rd2 - rd1 * dd2) / denom));
      f2 = (d12 * f1 + rd2) / dd2;
      if (f2 < 0) { f2 = 0; f1 = Math.min(1, Math.max(0, -rd1 / dd1)); }
      else if (f2 > 1) { f2 = 1; f1 = Math.min(1, Math.max(0, (d12 - rd1) / dd1)); }
    }
    sf1 = f1; sf2 = f2;
    const cx = p1x + d1x * f1 - (p2x + d2x * f2), cy = p1y + d1y * f1 - (p2y + d2y * f2);
    return cx * cx + cy * cy;
  }

  function toWorld(xf, m) {
    // manifold computed in xf's local frame -> world
    const c = xf.c, s = xf.s, nx = m.nx, ny = m.ny;
    m.nx = c * nx - s * ny; m.ny = s * nx + c * ny;
    for (let i = 0; i < m.n; i++) { const p = m.pts[i], x = p.x, y = p.y; p.x = xf.x + c * x - s * y; p.y = xf.y + s * x + c * y; }
  }
  const setPoint = (m, k, x, y, sep, id) => { const p = m.pts[k]; p.x = x; p.y = y; p.sep = sep; p.id = id; };

  // ---------------------------------------------------------------- circle-circle
  function collideCircles(A, xfA, B, xfB, m, margin) {
    const ax = xfA.x + xfA.c * A.x[0] - xfA.s * A.y[0], ay = xfA.y + xfA.s * A.x[0] + xfA.c * A.y[0];
    const bx_ = xfB.x + xfB.c * B.x[0] - xfB.s * B.y[0], by_ = xfB.y + xfB.s * B.x[0] + xfB.c * B.y[0];
    const dx = bx_ - ax, dy = by_ - ay, dist = Math.sqrt(dx * dx + dy * dy), sep = dist - A.r - B.r;
    if (sep > margin) return;
    let nx = 1, ny = 0;
    if (dist > 1e-12) { nx = dx / dist; ny = dy / dist; }
    m.n = 1; m.nx = nx; m.ny = ny;
    setPoint(m, 0, 0.5 * (ax + nx * A.r + bx_ - nx * B.r), 0.5 * (ay + ny * A.r + by_ - ny * B.r), sep, 0);
  }

  // ---------------------------------------------------------------- polygon (n >= 2) vs circle; manifold normal points P -> C
  function collidePolyCircle(P, xfP, C, xfC, m, margin) {
    const wx = xfC.x + xfC.c * C.x[0] - xfC.s * C.y[0], wy = xfC.y + xfC.s * C.x[0] + xfC.c * C.y[0];
    const dx = wx - xfP.x, dy = wy - xfP.y, lx = xfP.c * dx + xfP.s * dy, ly = -xfP.s * dx + xfP.c * dy;
    const n = P.n, radius = P.r + C.r;
    let sMax = -Infinity, idx = 0;
    for (let i = 0; i < n; i++) { const s = P.nx[i] * (lx - P.x[i]) + P.ny[i] * (ly - P.y[i]); if (s > sMax) { sMax = s; idx = i; } }
    if (sMax > radius + margin) return;
    const i2 = (idx + 1) % n, v1x = P.x[idx], v1y = P.y[idx], v2x = P.x[i2], v2y = P.y[i2];
    let nx, ny, sep, pPx, pPy, id;
    if (sMax > 1e-12) {
      const u1 = (lx - v1x) * (v2x - v1x) + (ly - v1y) * (v2y - v1y), u2 = (lx - v2x) * (v1x - v2x) + (ly - v2y) * (v1y - v2y);
      if (u1 < 0 || u2 < 0) {
        const vx = u1 < 0 ? v1x : v2x, vy = u1 < 0 ? v1y : v2y, ex = lx - vx, ey = ly - vy, dist = Math.sqrt(ex * ex + ey * ey);
        if (dist > radius + margin) return;
        if (dist > 1e-12) { nx = ex / dist; ny = ey / dist; } else { nx = P.nx[idx]; ny = P.ny[idx]; }
        sep = dist - radius; pPx = vx + nx * P.r; pPy = vy + ny * P.r; id = 256 + (u1 < 0 ? idx : i2);
      } else { nx = P.nx[idx]; ny = P.ny[idx]; sep = sMax - radius; pPx = lx - nx * sMax + nx * P.r; pPy = ly - ny * sMax + ny * P.r; id = idx; }
    } else { nx = P.nx[idx]; ny = P.ny[idx]; sep = sMax - radius; pPx = lx - nx * sMax + nx * P.r; pPy = ly - ny * sMax + ny * P.r; id = idx; }
    const cCx = lx - nx * C.r, cCy = ly - ny * C.r;
    m.n = 1; m.nx = nx; m.ny = ny;
    setPoint(m, 0, 0.5 * (pPx + cCx), 0.5 * (pPy + cCy), sep, id);
    toWorld(xfP, m);
  }

  // ---------------------------------------------------------------- polygon vs polygon
  /** Fill the B-in-A-frame scratch arrays. */
  function frameB(A, xfA, B, xfB) {
    ensure(Math.max(A.n, B.n) + 2);
    const dx = xfB.x - xfA.x, dy = xfB.y - xfA.y;
    const px = xfA.c * dx + xfA.s * dy, py = -xfA.s * dx + xfA.c * dy;
    const rc = xfA.c * xfB.c + xfA.s * xfB.s, rs = xfA.c * xfB.s - xfA.s * xfB.c;
    for (let j = 0; j < B.n; j++) {
      bx[j] = px + rc * B.x[j] - rs * B.y[j]; by[j] = py + rs * B.x[j] + rc * B.y[j];
      bnx[j] = rc * B.nx[j] - rs * B.ny[j]; bny[j] = rs * B.nx[j] + rc * B.ny[j];
    }
  }
  function satSeparations(A, B) {
    sepValA = -Infinity; sepValB = -Infinity;
    for (let i = 0; i < A.n; i++) {
      const nx = A.nx[i], ny = A.ny[i], vx = A.x[i], vy = A.y[i];
      let s = Infinity;
      for (let j = 0; j < B.n; j++) { const d = nx * (bx[j] - vx) + ny * (by[j] - vy); if (d < s) s = d; }
      if (s > sepValA) { sepValA = s; sepEdgeA = i; }
    }
    for (let j = 0; j < B.n; j++) {
      const nx = bnx[j], ny = bny[j], vx = bx[j], vy = by[j];
      let s = Infinity;
      for (let i = 0; i < A.n; i++) { const d = nx * (A.x[i] - vx) + ny * (A.y[i] - vy); if (d < s) s = d; }
      if (s > sepValB) { sepValB = s; sepEdgeB = j; }
    }
  }
  function loadRI(A, B, flip) {
    // R = reference polygon, I = incident polygon, both in A's frame
    if (!flip) {
      nR = A.n; for (let i = 0; i < nR; i++) { rvx[i] = A.x[i]; rvy[i] = A.y[i]; rnx[i] = A.nx[i]; rny[i] = A.ny[i]; }
      nI = B.n; for (let i = 0; i < nI; i++) { ivx[i] = bx[i]; ivy[i] = by[i]; inx[i] = bnx[i]; iny[i] = bny[i]; }
    } else {
      nR = B.n; for (let i = 0; i < nR; i++) { rvx[i] = bx[i]; rvy[i] = by[i]; rnx[i] = bnx[i]; rny[i] = bny[i]; }
      nI = A.n; for (let i = 0; i < nI; i++) { ivx[i] = A.x[i]; ivy[i] = A.y[i]; inx[i] = A.nx[i]; iny[i] = A.ny[i]; }
    }
  }
  /** Clip the incident edge against the side planes of reference edge `edge`; writes the manifold in A's frame, returns point count. */
  function clipFace(flip, edge, rRef, rInc, margin, m) {
    const radius = rRef + rInc;
    const i2 = (edge + 1) % nR, v1x = rvx[edge], v1y = rvy[edge], v2x = rvx[i2], v2y = rvy[i2];
    const rnxv = rnx[edge], rnyv = rny[edge];
    let minDot = Infinity, inc = 0;
    for (let j = 0; j < nI; j++) { const d = rnxv * inx[j] + rnyv * iny[j]; if (d < minDot) { minDot = d; inc = j; } }
    const j2 = (inc + 1) % nI;
    let ax = ivx[inc], ay = ivy[inc], fa = 0, qx = ivx[j2], qy = ivy[j2], fb = 1;
    const tl = Math.sqrt((v2x - v1x) * (v2x - v1x) + (v2y - v1y) * (v2y - v1y)) || 1;
    const tx = (v2x - v1x) / tl, ty = (v2y - v1y) / tl;
    let d1 = tx * (ax - v1x) + ty * (ay - v1y), d2 = tx * (qx - v1x) + ty * (qy - v1y);
    if (d1 < 0 && d2 < 0) return 0;
    if (d1 < 0) { const f = d1 / (d1 - d2); ax += f * (qx - ax); ay += f * (qy - ay); fa = 2; }
    else if (d2 < 0) { const f = d1 / (d1 - d2); qx = ax + f * (qx - ax); qy = ay + f * (qy - ay); fb = 2; }
    d1 = tx * (v2x - ax) + ty * (v2y - ay); d2 = tx * (v2x - qx) + ty * (v2y - qy);
    if (d1 < 0 && d2 < 0) return 0;
    if (d1 < 0) { const f = d1 / (d1 - d2); ax += f * (qx - ax); ay += f * (qy - ay); fa = 3; }
    else if (d2 < 0) { const f = d1 / (d1 - d2); qx = ax + f * (qx - ax); qy = ay + f * (qy - ay); fb = 3; }
    let k = 0;
    const base = (flip ? 1 : 0) | (edge << 1) | (inc << 9);
    for (let q = 0; q < 2; q++) {
      const px = q === 0 ? ax : qx, py = q === 0 ? ay : qy;
      const s = rnxv * (px - v1x) + rnyv * (py - v1y);
      if (s > radius + margin) continue;
      // surface points on the reference and incident shapes, midpoint between them
      const cRx = px + (rRef - s) * rnxv, cRy = py + (rRef - s) * rnyv, cIx = px - rInc * rnxv, cIy = py - rInc * rnyv;
      // penetrating: the point on the incident surface (inside the reference shape, on / inside the incident one); speculative: the midpoint
      const sep = s - radius;
      if (sep < 0) setPoint(m, k++, cIx, cIy, sep, base | ((q === 0 ? fa : fb) << 17));
      else setPoint(m, k++, 0.5 * (cRx + cIx), 0.5 * (cRy + cIy), sep, base | ((q === 0 ? fa : fb) << 17));
    }
    if (k > 0) { if (flip) { m.nx = -rnxv; m.ny = -rnyv; } else { m.nx = rnxv; m.ny = rnyv; } }
    return k;
  }

  function collidePolygons(A, xfA, B, xfB, m, margin) {
    frameB(A, xfA, B, xfB);
    satSeparations(A, B);
    const radius = A.r + B.r;
    let flip = false, edge = sepEdgeA, sepMax = sepValA;
    if (sepValB > sepValA + 0.1 * SLOP) { flip = true; edge = sepEdgeB; sepMax = sepValB; }
    if (sepMax > radius + margin) return;
    loadRI(A, B, flip);
    const rRef = flip ? B.r : A.r, rInc = flip ? A.r : B.r;
    if (sepMax > 0.1 * SLOP) {
      // cores are apart: if the closest features are two vertices, use a single vertex-vertex contact (rounded corner)
      const i2 = (edge + 1) % nR;
      let minDot = Infinity, inc = 0;
      for (let j = 0; j < nI; j++) { const d = rnx[edge] * inx[j] + rny[edge] * iny[j]; if (d < minDot) { minDot = d; inc = j; } }
      const j2 = (inc + 1) % nI;
      const d2 = segDist(rvx[edge], rvy[edge], rvx[i2], rvy[i2], ivx[inc], ivy[inc], ivx[j2], ivy[j2]);
      if ((sf1 === 0 || sf1 === 1) && (sf2 === 0 || sf2 === 1)) {
        const pRx = sf1 === 0 ? rvx[edge] : rvx[i2], pRy = sf1 === 0 ? rvy[edge] : rvy[i2];
        const pIx = sf2 === 0 ? ivx[inc] : ivx[j2], pIy = sf2 === 0 ? ivy[inc] : ivy[j2];
        const dist = Math.sqrt(d2);
        if (dist > radius + margin) return;
        const dx = (pIx - pRx) / dist, dy = (pIy - pRy) / dist;        // R -> I
        const cRx = pRx + dx * rRef, cRy = pRy + dy * rRef, cIx = pIx - dx * rInc, cIy = pIy - dy * rInc;
        m.n = 1;
        if (flip) { m.nx = -dx; m.ny = -dy; } else { m.nx = dx; m.ny = dy; }
        setPoint(m, 0, 0.5 * (cRx + cIx), 0.5 * (cRy + cIy), dist - radius, 0x40000000 | ((flip ? 1 : 0) << 29) | ((sf1 === 0 ? edge : i2) << 8) | (sf2 === 0 ? inc : j2));
        toWorld(xfA, m);
        return;
      }
    }
    const k = clipFace(flip, edge, rRef, rInc, margin, m);
    m.n = k;
    if (k > 0) toWorld(xfA, m);
  }

  // ---------------------------------------------------------------- polygon vs polygon through GJK / EPA
  const _gd = {}, _ep = {};
  function collideGJK(A, xfA, B, xfB, m, margin) {
    const radius = A.r + B.r;
    const g = GJK.distance(A, xfA, B, xfB, _gd);
    if (!g.overlap && g.dist - radius > margin) return;
    let nx, ny, sepCore, pax, pay, pbx, pby;
    if (g.overlap || g.dist < 1e-9) {
      const e = GJK.penetration(A, xfA, B, xfB, _ep);
      if (!e) return;
      nx = e.nx; ny = e.ny; sepCore = -e.depth; pax = e.ax; pay = e.ay; pbx = e.bx; pby = e.by;
    } else { nx = (g.bx - g.ax) / g.dist; ny = (g.by - g.ay) / g.dist; sepCore = g.dist; pax = g.ax; pay = g.ay; pbx = g.bx; pby = g.by; }
    // choose the reference face by alignment with the normal, in A's frame
    frameB(A, xfA, B, xfB);
    const lnx = xfA.c * nx + xfA.s * ny, lny = -xfA.s * nx + xfA.c * ny;
    let bestA = -2, eA = 0, bestB = -2, eB = 0;
    for (let i = 0; i < A.n; i++) { const d = A.nx[i] * lnx + A.ny[i] * lny; if (d > bestA) { bestA = d; eA = i; } }
    for (let j = 0; j < B.n; j++) { const d = -(bnx[j] * lnx + bny[j] * lny); if (d > bestB) { bestB = d; eB = j; } }
    // faces parallel to the normal can be clipped. When the cores overlap the EPA normal is a face normal (any tilt below 0.8 degrees counts);
    // for separated cores only exact parallelism does, otherwise the closest points are vertex-vertex and a single point is right.
    const thr = sepCore <= 0 ? 0.9999 : 1 - 1e-8, okA = bestA > thr, okB = bestB > thr;
    if (okA || okB) {
      let flip = !okA;
      if (okA && okB) {   // two candidate reference faces: keep A's unless B's is better by 0.1 slop (same hysteresis as the SAT path, so ids do not flip-flop)
        let sA = Infinity, sB = Infinity;
        for (let j = 0; j < B.n; j++) { const d = A.nx[eA] * (bx[j] - A.x[eA]) + A.ny[eA] * (by[j] - A.y[eA]); if (d < sA) sA = d; }
        for (let i = 0; i < A.n; i++) { const d = bnx[eB] * (A.x[i] - bx[eB]) + bny[eB] * (A.y[i] - by[eB]); if (d < sB) sB = d; }
        flip = sB > sA + 0.1 * SLOP;
      }
      loadRI(A, B, flip);
      const k = clipFace(flip, flip ? eB : eA, flip ? B.r : A.r, flip ? A.r : B.r, margin, m);
      if (k > 0) { m.n = k; toWorld(xfA, m); return; }
    }
    m.n = 1; m.nx = nx; m.ny = ny;
    setPoint(m, 0, 0.5 * (pax + nx * A.r + pbx - nx * B.r), 0.5 * (pay + ny * A.r + pby - ny * B.r), sepCore - radius, 0x20000000);
  }

  /**
   * Collide two shapes. Fills m (m.n = 0 when apart). opts.gjk selects the GJK/EPA path for polygon pairs.
   * Normal points from A to B; points are world space; separations include the radii.
   */
  function collide(sA, xfA, sB, xfB, m, margin, useGJK) {
    m.n = 0;
    if (sA.kind === CIRCLE) {
      if (sB.kind === CIRCLE) collideCircles(sA, xfA, sB, xfB, m, margin);
      else { collidePolyCircle(sB, xfB, sA, xfA, m, margin); if (m.n) { m.nx = -m.nx; m.ny = -m.ny; } }
    } else if (sB.kind === CIRCLE) collidePolyCircle(sA, xfA, sB, xfB, m, margin);
    else if (useGJK) collideGJK(sA, xfA, sB, xfB, m, margin);
    else collidePolygons(sA, xfA, sB, xfB, m, margin);
    return m.n;
  }

  return { Manifold, ManifoldPoint, collide, collidePolygons, collideGJK, collideCircles, collidePolyCircle };
});
