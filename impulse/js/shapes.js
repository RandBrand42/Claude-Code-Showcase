/* IMPULSE - shapes.js : circle, convex polygon (with radius rounding), capsule and edge/chain shapes.
   Every shape is the Minkowski sum of a "core" (1 point, a segment, or a convex polygon) and a disc of radius r, which is what
   lets one GJK / SAT code path serve all of them:
     circle  = 1 point + r            capsule = 2 points + r
     edge    = 2 points + 0           polygon = n >= 3 points + r (r = 0 for sharp polygons)
   Local coordinates are relative to the owning body's origin. Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'), require('./geometry.js'));
  else { root.Impulse = root.Impulse || {}; root.Impulse.Shapes = factory(root.Impulse.Util, root.Impulse.Geometry); }
})(typeof self !== 'undefined' ? self : this, function (U, G) {
  'use strict';

  const CIRCLE = 0, POLY = 1;
  let nextShapeId = 1;

  class Shape {
    constructor(kind, type, xs, ys, r) {
      this.kind = kind; this.type = type;
      this.n = xs.length;
      this.x = Float64Array.from(xs); this.y = Float64Array.from(ys);
      this.r = r;
      this.nx = new Float64Array(this.n); this.ny = new Float64Array(this.n);
      if (kind === POLY) this._normals();
      // fixture properties (set by Body.attach)
      this.density = 1; this.friction = 0.6; this.restitution = 0; this.isSensor = false;
      this.category = 1; this.mask = 0xffff; this.group = 0;
      this.body = null; this.id = 0; this.proxy = -1; this.userData = null;
      this.hue = -1;                 // optional render hint
      this.sensorCount = 0;          // number of shapes currently overlapping this sensor
    }
    _normals() {
      const n = this.n;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, ex = this.x[j] - this.x[i], ey = this.y[j] - this.y[i], l = Math.sqrt(ex * ex + ey * ey) || 1;
        this.nx[i] = ey / l; this.ny[i] = -ex / l;
      }
    }
    assignId() { this.id = nextShapeId++; return this; }
    get isCircle() { return this.kind === CIRCLE; }

    /** Mass data about the body origin: { mass, cx, cy, I } (I about the origin). */
    computeMass(density) {
      const d = density === undefined ? this.density : density;
      if (this.kind === CIRCLE) {
        const r = this.r, mass = d * Math.PI * r * r, cx = this.x[0], cy = this.y[0];
        return { mass, cx, cy, I: mass * (0.5 * r * r + cx * cx + cy * cy) };
      }
      if (this.n === 2) {
        const r = this.r, x1 = this.x[0], y1 = this.y[0], x2 = this.x[1], y2 = this.y[1];
        if (r === 0) return { mass: 0, cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, I: 0 };
        const rr = r * r, length = Math.hypot(x2 - x1, y2 - y1), ll = length * length;
        const circleMass = d * Math.PI * rr, boxMass = d * (2 * r * length), mass = circleMass + boxMass;
        const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
        const lc = 4 * r / (3 * Math.PI), h = 0.5 * length;
        const circleI = circleMass * (0.5 * rr + h * h + 2 * h * lc), boxI = boxMass * (4 * rr + ll) / 12;
        return { mass, cx, cy, I: circleI + boxI + mass * (cx * cx + cy * cy) };
      }
      // polygon: sharp polygons exactly; rounded ones by pushing the vertices out along the bisector (approximation)
      let vx = this.x, vy = this.y;
      const n = this.n;
      if (this.r > 0) {
        vx = new Float64Array(n); vy = new Float64Array(n);
        for (let i = 0; i < n; i++) {
          const j = (i + n - 1) % n;
          let mx = this.nx[j] + this.nx[i], my = this.ny[j] + this.ny[i]; const l = Math.hypot(mx, my) || 1;
          vx[i] = this.x[i] + 1.412 * this.r * mx / l; vy[i] = this.y[i] + 1.412 * this.r * my / l;
        }
      }
      const sx = vx[0], sy = vy[0];
      let area = 0, cx = 0, cy = 0, I = 0;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, e1x = vx[i] - sx, e1y = vy[i] - sy, e2x = vx[j] - sx, e2y = vy[j] - sy;
        const D = e1x * e2y - e1y * e2x, tri = 0.5 * D;
        area += tri; cx += tri * (e1x + e2x) / 3; cy += tri * (e1y + e2y) / 3;
        I += (0.25 / 3) * D * (e1x * e1x + e2x * e1x + e2x * e2x + e1y * e1y + e2y * e1y + e2y * e2y);
      }
      const mass = d * area;
      cx /= area; cy /= area;
      const ccx = cx + sx, ccy = cy + sy;
      return { mass, cx: ccx, cy: ccy, I: d * I + mass * (ccx * ccx + ccy * ccy - cx * cx - cy * cy) };
    }

    /** Tight AABB under transform xf = {x, y, c, s}; writes [minx, miny, maxx, maxy] into out. */
    computeAABB(xf, out) {
      const c = xf.c, s = xf.s;
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      for (let i = 0; i < this.n; i++) {
        const px = xf.x + c * this.x[i] - s * this.y[i], py = xf.y + s * this.x[i] + c * this.y[i];
        if (px < minx) minx = px; if (px > maxx) maxx = px; if (py < miny) miny = py; if (py > maxy) maxy = py;
      }
      out[0] = minx - this.r; out[1] = miny - this.r; out[2] = maxx + this.r; out[3] = maxy + this.r;
      return out;
    }

    /** Index of the core vertex farthest along the local direction (dx, dy). */
    support(dx, dy) {
      let best = 0, bv = this.x[0] * dx + this.y[0] * dy;
      for (let i = 1; i < this.n; i++) { const v = this.x[i] * dx + this.y[i] * dy; if (v > bv) { bv = v; best = i; } }
      return best;
    }

    /** Distance from a local point to the core (0 inside a polygon core). */
    coreDistanceLocal(px, py) {
      const n = this.n;
      if (n === 1) return Math.hypot(px - this.x[0], py - this.y[0]);
      let best = Infinity, inside = n >= 3;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, ax = this.x[i], ay = this.y[i], ex = this.x[j] - ax, ey = this.y[j] - ay;
        if (inside && this.nx[i] * (px - ax) + this.ny[i] * (py - ay) > 0) inside = false;
        const L = ex * ex + ey * ey; let t = L > 0 ? ((px - ax) * ex + (py - ay) * ey) / L : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(px - ax - t * ex, py - ay - t * ey); if (d < best) best = d;
        if (n === 2) break;
      }
      return inside ? 0 : best;
    }
    /** Distance from a world point to the shape's surface (0 inside). */
    distancePoint(xf, wx, wy) {
      const dx = wx - xf.x, dy = wy - xf.y, lx = xf.c * dx + xf.s * dy, ly = -xf.s * dx + xf.c * dy;
      return Math.max(0, this.coreDistanceLocal(lx, ly) - this.r);
    }
    testPoint(xf, wx, wy) {
      const dx = wx - xf.x, dy = wy - xf.y, lx = xf.c * dx + xf.s * dy, ly = -xf.s * dx + xf.c * dy;
      return this.coreDistanceLocal(lx, ly) <= this.r;
    }

    /**
     * Ray cast against the shape (world segment p1 -> p2, fraction in [0, maxFraction]). A ray that starts inside reports no hit.
     * Writes { fraction, nx, ny } (world normal) into out and returns true on a hit.
     */
    rayCast(xf, p1x, p1y, p2x, p2y, maxFraction, out) {
      const c = xf.c, s = xf.s;
      const ax = p1x - xf.x, ay = p1y - xf.y, bx = p2x - xf.x, by = p2y - xf.y;
      const lx1 = c * ax + s * ay, ly1 = -s * ax + c * ay, lx2 = c * bx + s * by, ly2 = -s * bx + c * by;
      const dx = lx2 - lx1, dy = ly2 - ly1;
      let fr = Infinity, nxl = 0, nyl = 0;
      const test = (circleCx, circleCy, r) => {   // ray vs circle, entering root
        const L = Math.sqrt(dx * dx + dy * dy); if (L < 1e-300) return;
        const ux = dx / L, uy = dy / L, sx = lx1 - circleCx, sy = ly1 - circleCy;
        const cc = sx * sx + sy * sy - r * r; if (cc < 0) return;
        const b = sx * ux + sy * uy, disc = b * b - cc; if (disc < 0) return;
        const t = -b - Math.sqrt(disc); if (t < 0 || t > maxFraction * L) return;
        if (t / L < fr) { fr = t / L; const hx = sx + t * ux, hy = sy + t * uy, hl = Math.sqrt(hx * hx + hy * hy) || 1; nxl = hx / hl; nyl = hy / hl; }
      };
      const testSeg = (x1, y1, x2, y2, nx, ny) => {  // ray vs segment, entering side only (denominator < 0 against outward normal)
        const den = nx * dx + ny * dy; if (den >= 0) return;
        const t = (nx * (x1 - lx1) + ny * (y1 - ly1)) / den; if (t < 0 || t > maxFraction) return;
        const qx = lx1 + t * dx, qy = ly1 + t * dy, rx = x2 - x1, ry = y2 - y1, rr = rx * rx + ry * ry;
        const u = rr > 0 ? ((qx - x1) * rx + (qy - y1) * ry) / rr : 0; if (u < 0 || u > 1) return;
        if (t < fr) { fr = t; nxl = nx; nyl = ny; }
      };
      if (this.kind === CIRCLE) test(this.x[0], this.y[0], this.r);
      else if (this.r === 0) {
        if (this.n === 2) {      // two-sided thin edge: report the side the ray comes from
          const nx = this.nx[0], ny = this.ny[0], den = nx * dx + ny * dy;
          if (den === 0) return false;
          const t = (nx * (this.x[0] - lx1) + ny * (this.y[0] - ly1)) / den; if (t < 0 || t > maxFraction) return false;
          const qx = lx1 + t * dx, qy = ly1 + t * dy, rx = this.x[1] - this.x[0], ry = this.y[1] - this.y[0], rr = rx * rx + ry * ry;
          const u = ((qx - this.x[0]) * rx + (qy - this.y[0]) * ry) / rr; if (u < 0 || u > 1) return false;
          fr = t; if (den < 0) { nxl = nx; nyl = ny; } else { nxl = -nx; nyl = -ny; }
        } else {
          let lower = 0, upper = maxFraction, index = -1;
          for (let i = 0; i < this.n; i++) {
            const num = this.nx[i] * (this.x[i] - lx1) + this.ny[i] * (this.y[i] - ly1), den = this.nx[i] * dx + this.ny[i] * dy;
            if (den === 0) { if (num < 0) return false; }
            else if (den < 0 && num < lower * den) { lower = num / den; index = i; }
            else if (den > 0 && num < upper * den) upper = num / den;
            if (upper < lower) return false;
          }
          if (index < 0) return false;
          fr = lower; nxl = this.nx[index]; nyl = this.ny[index];
        }
      } else {
        if (this.coreDistanceLocal(lx1, ly1) < this.r) return false;
        for (let i = 0; i < this.n; i++) {
          test(this.x[i], this.y[i], this.r);
          const j = (i + 1) % this.n, nx = this.nx[i], ny = this.ny[i];
          testSeg(this.x[i] + nx * this.r, this.y[i] + ny * this.r, this.x[j] + nx * this.r, this.y[j] + ny * this.r, nx, ny);
        }
      }
      if (!(fr <= maxFraction)) return false;
      out.fraction = fr; out.nx = c * nxl - s * nyl; out.ny = s * nxl + c * nyl;
      return true;
    }

    clone() {
      const sh = new Shape(this.kind, this.type, this.x, this.y, this.r);
      sh.density = this.density; sh.friction = this.friction; sh.restitution = this.restitution; sh.isSensor = this.isSensor;
      sh.category = this.category; sh.mask = this.mask; sh.group = this.group; sh.hue = this.hue;
      return sh;
    }
  }

  // ---------------------------------------------------------------- factories
  function circle(r, cx, cy) { const s = new Shape(CIRCLE, 'circle', [cx || 0], [cy || 0], r); return s; }
  /** Convex polygon from points (the convex hull is taken, so any order works). Optional rounding radius. */
  function polygon(points, radius) {
    const h = G.convexHull(points);
    if (h.length < 3) throw new Error('polygon needs 3 non-collinear points');
    return new Shape(POLY, 'polygon', h.map((p) => p.x), h.map((p) => p.y), radius || 0);
  }
  /** Polygon from an already convex, counter-clockwise point list (no hull pass). */
  function convex(points, radius) { return new Shape(POLY, 'polygon', points.map((p) => p.x), points.map((p) => p.y), radius || 0); }
  function box(hx, hy, cx, cy, angle, radius) {
    cx = cx || 0; cy = cy || 0; angle = angle || 0; radius = radius || 0;
    const c = Math.cos(angle), s = Math.sin(angle), xs = [], ys = [];
    for (const [px, py] of [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]]) { xs.push(cx + c * px - s * py); ys.push(cy + s * px + c * py); }
    return new Shape(POLY, 'polygon', xs, ys, radius);
  }
  function capsule(x1, y1, x2, y2, r) {
    if (Math.hypot(x2 - x1, y2 - y1) < 1e-9) return circle(r, x1, y1);
    return new Shape(POLY, 'capsule', [x1, x2], [y1, y2], r);
  }
  function edge(x1, y1, x2, y2) { return new Shape(POLY, 'edge', [x1, x2], [y1, y2], 0); }
  /** A polyline as separate two-sided edge shapes (each attached to the same body by the caller). */
  function chain(points, loop) {
    const out = [], n = points.length;
    for (let i = 0; i < (loop ? n : n - 1); i++) { const a = points[i], b = points[(i + 1) % n]; out.push(edge(a.x, a.y, b.x, b.y)); }
    return out;
  }

  return { CIRCLE, POLY, Shape, circle, polygon, convex, box, capsule, edge, chain };
});
