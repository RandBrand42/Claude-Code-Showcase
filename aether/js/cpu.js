/**
 * Aether / cpu.js - the CPU reference path tracer (UMD; runs in Node tests and as the no-WebGL fallback).
 *
 * Same scene description (scene.js), same BRDF maths (math.js) and the same estimator structure as the GLSL
 * kernel: thin-lens camera, analytic + sphere-traced SDF intersection, next-event estimation for sphere / quad
 * lights and the sun with power-heuristic MIS, Russian roulette, Beer-Lambert glass and the optional
 * "fast caustics" mode. It favours clarity over speed (small arrays, no tricks).
 */
(function (g, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('./math.js') : g.Aether.Math, isNode ? require('./scene.js') : g.Aether.Scene);
  if (isNode) module.exports = api; else { g.Aether = g.Aether || {}; g.Aether.CPU = api; }
})(typeof self !== 'undefined' ? self : globalThis, function (M, S) {
  'use strict';
  const { PI, add, sub, mul, mulv, dot, norm, len, rotMul, rotMulT, lum, clamp } = M;
  const { TYPE, KIND } = S;
  const TMIN = 1e-3, EPS = 2e-3, PLANE_MAX = 150, GLASS_MAX = 24, FOG = 0.0105; // planes fade into the sky haze beyond PLANE_MAX (float precision)

  // ---- signed distance fields (local space) ---------------------------------------------------------------
  const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
  const smax = (a, b, k) => -smin(-a, -b, k);
  function sdf(o, p) {
    const s = o.size;
    if (o.type === TYPE.roundbox) {
      const q = [Math.abs(p[0]) - (s[0] - s[3]), Math.abs(p[1]) - (s[1] - s[3]), Math.abs(p[2]) - (s[2] - s[3])];
      return Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0)) + Math.min(Math.max(q[0], q[1], q[2]), 0) - s[3];
    }
    if (o.type === TYPE.torus) return Math.hypot(Math.hypot(p[0], p[2]) - s[0], p[1]) - s[1];
    const d1 = Math.hypot(p[0] + s[1], p[1], p[2]) - s[0];
    const d2 = Math.hypot(p[0] - s[1], p[1] - 0.45 * s[1], p[2] - 0.2 * s[1]) - s[0] * 0.78;
    const d3 = Math.hypot(p[0], p[1] - s[0] * 0.75, p[2] - s[0] * 0.55) - s[3];
    return smax(smin(d1, d2, s[2]), -d3, s[2] * 0.5);
  }
  function sdfNormal(o, p) {
    const e = 1e-4, k = [[1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, 1, 1]];
    let n = [0, 0, 0];
    for (const v of k) n = add(n, mul(v, sdf(o, [p[0] + v[0] * e, p[1] + v[1] * e, p[2] + v[2] * e])));
    return norm(n);
  }

  /**
   * Ray / object. Returns {t, n} with n the outward geometric normal, or null. `inside` selects the far side of a
   * closed shape (used for rays travelling inside glass).
   */
  function isect(o, ro, rd, inside, tmax) {
    const s = o.size, c = o.pos;
    switch (o.type) {
      case TYPE.sphere: {
        const oc = sub(ro, c), b = dot(oc, rd), d = b * b - (dot(oc, oc) - s[0] * s[0]);
        if (d < 0) return null;
        const sq = Math.sqrt(d), t = inside ? -b + sq : -b - sq;
        if (t < TMIN || t > tmax) return null;
        return { t, n: mul(sub(add(ro, mul(rd, t)), c), 1 / s[0]) };
      }
      case TYPE.box: case TYPE.quad: {
        const lo = rotMul(o.R, sub(ro, c)), ld = rotMul(o.R, rd);
        if (o.type === TYPE.quad) {
          const t = -lo[1] / ld[1];
          if (!(t >= TMIN) || t > tmax) return null;
          if (Math.abs(lo[0] + ld[0] * t) > s[0] || Math.abs(lo[2] + ld[2] * t) > s[2]) return null;
          return { t, n: o.emitN };
        }
        let tn = -Infinity, tf = Infinity, an = 0, af = 0;
        for (let a = 0; a < 3; a++) {
          const inv = 1 / (Math.abs(ld[a]) < 1e-9 ? 1e-9 : ld[a]);
          let t1 = (-s[a] - lo[a]) * inv, t2 = (s[a] - lo[a]) * inv;
          if (t1 > t2) { const x = t1; t1 = t2; t2 = x; }
          if (t1 > tn) { tn = t1; an = a; }
          if (t2 < tf) { tf = t2; af = a; }
        }
        if (tn > tf || tf < TMIN) return null;
        const t = inside ? tf : tn;
        if (t < TMIN || t > tmax) return null;
        const ax = inside ? af : an, nl = [0, 0, 0];
        nl[ax] = inside ? Math.sign(ld[ax]) : -Math.sign(ld[ax]);
        return { t, n: rotMulT(o.R, nl) };
      }
      case TYPE.plane: {
        const n = [s[0], s[1], s[2]], dn = dot(n, rd);
        if (Math.abs(dn) < 1e-9) return null;
        const t = (s[3] - dot(n, ro)) / dn;
        return t < TMIN || t > tmax || t > PLANE_MAX ? null : { t, n };
      }
      default: { // SDF: sphere-trace inside the bounding sphere
        const oc = sub(ro, c), b = dot(oc, rd), disc = b * b - (dot(oc, oc) - o.bound * o.bound);
        if (disc < 0) return null;
        const sq = Math.sqrt(disc), t1 = -b + sq;
        let t = inside ? 0 : Math.max(-b - sq, 0);
        const te = Math.min(t1, tmax);
        if (te < t) return null;
        const lo = rotMul(o.R, sub(ro, c)), ld = rotMul(o.R, rd), sg = inside ? -1 : 1;
        for (let i = 0; i < 160; i++) {
          const p = [lo[0] + ld[0] * t, lo[1] + ld[1] * t, lo[2] + ld[2] * t], d = sg * sdf(o, p);
          if (d < 0.0004 + 0.0004 * t) return t < TMIN ? null : { t, n: rotMulT(o.R, sdfNormal(o, p)) };
          t += d * 0.85;
          if (t > te) return null;
        }
        return null;
      }
    }
  }
  function sceneHit(c, ro, rd, tmax, inObj) {
    let best = null;
    if (inObj >= 0) { const h = isect(c.objs[inObj], ro, rd, true, tmax); return h ? Object.assign(h, { id: inObj }) : null; }
    for (let i = 0; i < c.n; i++) {
      const h = isect(c.objs[i], ro, rd, false, best ? best.t : tmax);
      if (h) { best = h; best.id = i; }
    }
    return best;
  }

  // ---- lights ---------------------------------------------------------------------------------------------
  const Le = (o) => mul(o.mat.color, o.mat.emit);
  /** Solid-angle pdf (including selection probability) for hitting light `o` from x along rd at distance t. */
  function lightPdf(o, x, t, rd) {
    if (o.type === TYPE.sphere) {
      const d2 = dot(sub(o.pos, x), sub(o.pos, x)), r2 = o.size[0] * o.size[0];
      const cosMax = Math.sqrt(Math.max(0, 1 - r2 / d2));
      return o.lightProb / (2 * PI * (1 - cosMax));
    }
    const cosL = Math.abs(dot(o.emitN, rd)), A = 4 * o.size[0] * o.size[2];
    return o.lightProb * t * t / (cosL * A);
  }
  /** Draw one light sample for shading point x. Returns {wi, dist, pdf, L} or null. */
  function sampleLight(c, x, rng) {
    const u = rng.next(); let acc = 0, pick = null;
    for (const l of c.lights) { acc += l.prob; if (u < acc) { pick = l; break; } }
    if (!pick && !(c.sun.on && c.sun.prob > 0)) return null;
    const u1 = rng.next(), u2 = rng.next();
    if (!pick) { // sun
      const [t, b] = M.basis(c.sun.dir), s = M.sampleCone(c.sun.cosMax, u1, u2);
      return { wi: M.toWorld(s, t, b, c.sun.dir), dist: Infinity, pdf: c.sun.prob / c.sun.omega, L: c.sun.rad };
    }
    const o = c.objs[pick.idx];
    if (o.type === TYPE.sphere) {
      const toC = sub(o.pos, x), d = len(toC), r = o.size[0];
      if (d <= r * 1.001) return null;
      const dir = mul(toC, 1 / d), cosMax = Math.sqrt(1 - r * r / (d * d));
      const [t, b] = M.basis(dir), s = M.sampleCone(cosMax, u1, u2), wi = M.toWorld(s, t, b, dir);
      const sinT2 = 1 - s[2] * s[2], dist = d * s[2] - Math.sqrt(Math.max(0, r * r - d * d * sinT2));
      return { wi, dist, pdf: pick.prob / (2 * PI * (1 - cosMax)), L: Le(o) };
    }
    const lp = [(u1 * 2 - 1) * o.size[0], 0, (u2 * 2 - 1) * o.size[2]];
    const p = add(o.pos, rotMulT(o.R, lp)), v = sub(p, x), d = len(v), wi = mul(v, 1 / d);
    const cosL = -dot(o.emitN, wi);
    if (cosL <= 1e-6) return null;
    return { wi, dist: d, pdf: pick.prob * d * d / (cosL * 4 * o.size[0] * o.size[2]), L: Le(o) };
  }
  /** Transmittance along a shadow ray: 0 if blocked, tinted if it only crosses glass in fast-caustics mode. */
  function shadow(c, ro, rd, tmax, fake) {
    let tr = [1, 1, 1];
    for (let k = 0; k < 6; k++) {
      const h = sceneHit(c, ro, rd, tmax, -1);
      if (!h) return tr;
      const o = c.objs[h.id];
      if (!fake || o.mat.kind !== KIND.glass) return [0, 0, 0];
      const p = add(ro, mul(rd, h.t)), ex = isect(o, add(p, mul(rd, EPS)), rd, true, Infinity);
      if (!ex) return [0, 0, 0];
      tr = mulv(tr, mul(absorb(o.mat, ex.t), 0.92));
      const adv = h.t + ex.t + EPS;
      ro = add(p, mul(rd, ex.t + EPS)); tmax -= adv;
    }
    return [0, 0, 0];
  }
  const absorb = (m, t) => [0, 1, 2].map((i) => Math.pow(clamp(m.color[i], 0.001, 1), m.density * t));
  const checker = (o, p) => { const s = o.mat.checker; if (!s) return 1; return ((Math.floor(p[0] / s) + Math.floor(p[2] / s)) & 1) ? 1 : 0.45; };

  // ---- the path tracer ------------------------------------------------------------------------------------
  /**
   * Radiance along a ray. opts: {nee:true, maxDepth, fake:false}. nee=false is the brute-force reference
   * (BSDF sampling only) used to validate the MIS estimator.
   */
  function radiance(c, ro, rd, rng, opts) {
    const nee = opts.nee !== false, fake = !!opts.fake, maxDepth = opts.maxDepth || 6;
    let L = [0, 0, 0], T = [1, 1, 1], mode = 0, prevPdf = 0, prevX = null, inObj = -1;
    let glassSteps = 0, fogT = -1;
    const rd0 = rd;
    for (let depth = 0; depth <= maxDepth; depth++) {
      const h = sceneHit(c, ro, rd, Infinity, inObj);
      if (!h) { // escape: sky (never light-sampled) + sun disc (MIS against the sun sample)
        L = add(L, mulv(T, S.skyRadiance(c.sky, rd)));
        if (c.sun.on && mode !== 2 && dot(rd, c.sun.dir) > c.sun.cosMax) {
          const w = mode === 1 && nee ? misW(prevPdf, c.sun.prob / c.sun.omega) : 1;
          L = add(L, mulv(T, mul(c.sun.rad, w)));
        }
        break;
      }
      const o = c.objs[h.id], m = o.mat;
      if (depth === 0 && glassSteps === 0 && fogT < 0) fogT = h.t;
      if (inObj >= 0) T = mulv(T, absorb(m, h.t));
      const x = add(ro, mul(rd, h.t));
      if (m.kind === KIND.emissive) {
        const facing = o.type !== TYPE.quad || dot(o.emitN, rd) < 0;
        if (facing && mode !== 2) {
          let w = 1;
          if (mode === 1 && nee && o.lightProb > 0) w = misW(prevPdf, lightPdf(o, prevX, h.t, rd));
          L = add(L, mulv(T, mul(Le(o), w)));
        }
        break;
      }
      let n = h.n; if (dot(n, rd) > 0) n = mul(n, -1);
      if (m.kind === KIND.glass) {
        const entering = inObj < 0;
        const sc = M.glassScatter(rd, n, m.ior, entering, m.rough, rng.next(), rng.next(), rng.next());
        if (sc.transmit) inObj = entering ? h.id : -1;
        ro = add(x, mul(n, sc.transmit ? -EPS : EPS)); rd = sc.dir;
        if (mode === 1) mode = fake ? 2 : 0;
        if (++glassSteps < GLASS_MAX) depth--; // glass crossings do not use up the diffuse-bounce budget
        continue;
      }
      // opaque surface
      const [tt, bb] = M.basis(n), wo = M.toLocal(mul(rd, -1), tt, bb, n);
      const sm = { color: m.color.map((v) => v * checker(o, x)), rough: m.rough, metal: m.metal, coat: m.coat };
      if (nee) {
        const ls = sampleLight(c, x, rng);
        if (ls) {
          const wi = M.toLocal(ls.wi, tt, bb, n);
          if (wi[2] > 0) {
            const sh = shadow(c, add(x, mul(n, EPS)), ls.wi, ls.dist === Infinity ? Infinity : ls.dist * 0.999 - 2 * EPS, fake);
            if (sh[0] + sh[1] + sh[2] > 0) {
              const e = M.bsdfEval(wo, wi, sm);
              const w = misW(ls.pdf, e.pdf);
              L = add(L, mulv(T, mulv(sh, mul(mulv(e.f, ls.L), wi[2] * w / ls.pdf))));
            }
          }
        }
        mode = 1;
      }
      const bs = M.bsdfSample(wo, sm, rng.next(), rng.next(), rng.next());
      if (!bs) break;
      T = mulv(T, bs.weight);
      prevPdf = bs.pdf; prevX = x;
      rd = M.toWorld(bs.wi, tt, bb, n); ro = add(x, mul(n, EPS));
      if (depth >= 3) { // Russian roulette
        const q = clamp(Math.max(T[0], T[1], T[2]), 0.05, 0.95);
        if (rng.next() > q) break;
        T = mul(T, 1 / q);
      }
    }
    if (c.sky.on && fogT > 0) { // aerial perspective: distant surfaces fade into the horizon haze
      const tr = Math.exp(-(fogT * FOG) * (fogT * FOG)), hz = S.skyRadiance(c.sky, norm([rd0[0], 0.02, rd0[2]]));
      L = add(mul(L, tr), mul(hz, 1 - tr));
    }
    return L;
  }
  const misW = (a, b) => (a * a) / (a * a + b * b);

  /**
   * Render a rectangle of the image. Returns Float32Array RGB (linear, averaged over spp). Used by tests and the
   * no-WebGL fallback. seed makes it reproducible.
   */
  function render(c, w, h, spp, opts, y0, y1, seed) {
    opts = opts || {}; y0 = y0 || 0; y1 = y1 == null ? h : y1;
    const cb = S.cameraBasis(c.camera), aspect = w / h, out = new Float32Array(w * (y1 - y0) * 3);
    const clampL = opts.clamp || 60;
    for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) {
      const rng = M.makeRng(M.pixelSeed(x, y, seed || 0));
      let r = 0, gg = 0, b = 0;
      for (let s = 0; s < spp; s++) {
        const nx = ((x + rng.next()) / w) * 2 - 1, ny = 1 - ((y + rng.next()) / h) * 2;
        const lens = M.sampleDisk(rng.next(), rng.next());
        const ray = S.generateRay(cb, aspect, nx, ny, lens[0], lens[1]);
        const v = radiance(c, ray.ro, ray.rd, rng, opts), mx = Math.max(v[0], v[1], v[2]);
        const k = mx > clampL ? clampL / mx : 1;
        if (Number.isFinite(mx)) { r += v[0] * k; gg += v[1] * k; b += v[2] * k; }
      }
      const i = ((y - y0) * w + x) * 3; out[i] = r / spp; out[i + 1] = gg / spp; out[i + 2] = b / spp;
    }
    return out;
  }

  return { sdf, isect, sceneHit, radiance, render, sampleLight, lightPdf, shadow, CONST: { TMIN, EPS, PLANE_MAX, GLASS_MAX, FOG } };
});
