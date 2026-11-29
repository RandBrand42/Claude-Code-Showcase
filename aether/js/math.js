/**
 * Aether / math.js - shared light-transport maths (UMD: browser global Aether.Math, or require() in Node).
 *
 * Everything the GPU shader does per path vertex has a plain-JS twin here (PCG hash, GGX microfacet BRDF with
 * Smith height-correlated masking, visible-normal sampling, Schlick dielectric Fresnel with total internal
 * reflection, ACES tone map). The CPU reference tracer (cpu.js) and the Node tests are built on these functions,
 * and shader.js is a line-for-line GLSL port of them.
 *
 * Conventions: vectors are plain [x,y,z] arrays; BSDF functions work in a local frame where +z is the surface
 * normal and the outgoing direction wo (towards the viewer) has wo.z > 0.
 */
(function (g, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { g.Aether = g.Aether || {}; g.Aether.Math = api; }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';
  const PI = Math.PI;

  // ---- vec3 helpers ---------------------------------------------------------------------------------------
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const mulv = (a, b) => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  /** world -> local (row-major 3x3 R, local = R * v) and back (world = R^T * v) */
  const rotMul = (R, v) => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
  const rotMulT = (R, v) => [R[0] * v[0] + R[3] * v[1] + R[6] * v[2], R[1] * v[0] + R[4] * v[1] + R[7] * v[2], R[2] * v[0] + R[5] * v[1] + R[8] * v[2]];

  /** Orthonormal basis around n (Duff et al. 2017). Returns [t, b]. */
  function basis(n) {
    const s = n[2] >= 0 ? 1 : -1, a = -1 / (s + n[2]), b = n[0] * n[1] * a;
    return [[1 + s * n[0] * n[0] * a, s * b, -s * n[0]], [b, s + n[1] * n[1] * a, -n[1]]];
  }
  const toLocal = (v, t, b, n) => [dot(v, t), dot(v, b), dot(v, n)];
  const toWorld = (v, t, b, n) => [t[0] * v[0] + b[0] * v[1] + n[0] * v[2], t[1] * v[0] + b[1] * v[1] + n[1] * v[2], t[2] * v[0] + b[2] * v[1] + n[2] * v[2]];

  // ---- RNG: PCG hash (identical integer arithmetic in the GLSL port) --------------------------------------
  function pcgHash(x) {
    const state = (Math.imul(x, 747796405) + 2891336453) >>> 0;
    const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737) >>> 0;
    return ((word >>> 22) ^ word) >>> 0;
  }
  /** Stateful generator: next() returns a float in [0,1) with 24 random bits (never exactly 1.0). */
  function makeRng(seed) {
    let s = pcgHash((seed >>> 0) ^ 0x9e3779b9);
    return { next() { s = pcgHash(s); return (s >>> 8) / 16777216; }, get state() { return s; } };
  }
  /** Per-pixel seed used by the shader: hash of pixel coords and sample index. */
  const pixelSeed = (x, y, frame) => pcgHash((x >>> 0) ^ pcgHash((y >>> 0) ^ pcgHash(frame >>> 0)));

  /** R2 low-discrepancy sequence (Roberts) - the "blue-noise-ish" jitter used for pixel and lens samples. */
  function r2(n, ox, oy) {
    const a1 = 0.7548776662466927, a2 = 0.5698402909980532;
    const x = (ox + a1 * n) % 1, y = (oy + a2 * n) % 1;
    return [x, y];
  }

  // ---- sampling -------------------------------------------------------------------------------------------
  const sampleCosine = (u1, u2) => { const r = Math.sqrt(u1), p = 2 * PI * u2; return [r * Math.cos(p), r * Math.sin(p), Math.sqrt(Math.max(0, 1 - u1))]; };
  const sampleDisk = (u1, u2) => { const r = Math.sqrt(u1), p = 2 * PI * u2; return [r * Math.cos(p), r * Math.sin(p)]; };
  /** Uniform direction inside a cone of half-angle acos(cosMax) around +z. pdf = 1 / (2 pi (1 - cosMax)). */
  const sampleCone = (cosMax, u1, u2) => { const c = 1 - u1 * (1 - cosMax), s = Math.sqrt(Math.max(0, 1 - c * c)), p = 2 * PI * u2; return [s * Math.cos(p), s * Math.sin(p), c]; };

  // ---- Fresnel / refraction -------------------------------------------------------------------------------
  const schlick = (cosT, F0) => { const x = 1 - clamp(cosT, 0, 1), x2 = x * x; return F0 + (1 - F0) * x2 * x2 * x; };
  /** Exact unpolarised dielectric Fresnel for a ray going from index n1 into n2. */
  function fresnelExact(cosI, n1, n2) {
    cosI = clamp(cosI, 0, 1);
    const sin2T = (n1 / n2) * (n1 / n2) * (1 - cosI * cosI);
    if (sin2T >= 1) return 1;
    const cosT = Math.sqrt(1 - sin2T);
    const rs = (n1 * cosI - n2 * cosT) / (n1 * cosI + n2 * cosT), rp = (n2 * cosI - n1 * cosT) / (n2 * cosI + n1 * cosT);
    return 0.5 * (rs * rs + rp * rp);
  }
  /** Schlick's approximation for a dielectric interface, with total internal reflection when n1 > n2. */
  function fresnelSchlickDielectric(cosI, n1, n2) {
    let r0 = (n1 - n2) / (n1 + n2); r0 *= r0;
    if (n1 > n2) {
      const sin2T = (n1 / n2) * (n1 / n2) * (1 - cosI * cosI);
      if (sin2T > 1) return 1;
      cosI = Math.sqrt(1 - sin2T);
    }
    return schlick(cosI, r0);
  }
  const reflect = (d, n) => sub(d, mul(n, 2 * dot(d, n)));
  /** Refract unit direction d through unit normal n (facing against d); eta = n1/n2. Returns null on TIR. */
  function refract(d, n, eta) {
    const cosI = -dot(d, n), k = 1 - eta * eta * (1 - cosI * cosI);
    if (k < 0) return null;
    return add(mul(d, eta), mul(n, eta * cosI - Math.sqrt(k)));
  }

  // ---- GGX microfacet -------------------------------------------------------------------------------------
  const MIN_ALPHA = 0.015, COAT_ALPHA = 0.05, FAVG = 0.0857; // FAVG: hemispherical mean of Schlick F (F0 = 0.04)
  const alphaOf = (rough) => Math.max(rough * rough, MIN_ALPHA);
  const ggxD = (nh, a2) => { const d = nh * nh * (a2 - 1) + 1; return a2 / (PI * d * d); };
  const lambdaSmith = (c, a2) => { const c2 = c * c; return (-1 + Math.sqrt(1 + a2 * (1 - c2) / c2)) * 0.5; };
  const smithG1 = (c, a2) => 1 / (1 + lambdaSmith(c, a2));
  const smithG2 = (co, ci, a2) => 1 / (1 + lambdaSmith(co, a2) + lambdaSmith(ci, a2));
  /** Heitz 2018 visible-normal sampling: half vector h distributed as D_wo(h) = G1(wo) max(0,wo.h) D(h) / wo.z */
  function sampleVNDF(wo, alpha, u1, u2) {
    const Vh = norm([alpha * wo[0], alpha * wo[1], wo[2]]);
    const lsq = Vh[0] * Vh[0] + Vh[1] * Vh[1];
    const T1 = lsq > 0 ? [-Vh[1] / Math.sqrt(lsq), Vh[0] / Math.sqrt(lsq), 0] : [1, 0, 0];
    const T2 = cross(Vh, T1);
    const r = Math.sqrt(u1), phi = 2 * PI * u2;
    const t1 = r * Math.cos(phi); let t2 = r * Math.sin(phi);
    const s = 0.5 * (1 + Vh[2]);
    t2 = (1 - s) * Math.sqrt(Math.max(0, 1 - t1 * t1)) + s * t2;
    const w = Math.sqrt(Math.max(0, 1 - t1 * t1 - t2 * t2));
    const Nh = [t1 * T1[0] + t2 * T2[0] + w * Vh[0], t1 * T1[1] + t2 * T2[1] + w * Vh[1], t1 * T1[2] + t2 * T2[2] + w * Vh[2]];
    return norm([alpha * Nh[0], alpha * Nh[1], Math.max(0, Nh[2])]);
  }
  /** pdf (w.r.t. solid angle of wi) of reflecting wo about a VNDF-sampled half vector: G1(wo) D(h) / (4 wo.z) */
  const pdfVNDFReflect = (woz, nh, a2) => smithG1(woz, a2) * ggxD(nh, a2) / (4 * woz);

  /**
   * Layered surface BSDF: Lambert diffuse + GGX specular (F0 = mix(0.04, albedo, metallic)) + optional clearcoat.
   * m = {color:[r,g,b], rough, metal, coat}. Returns {f:[r,g,b], pdf} for local-frame wo, wi (f excludes the cosine).
   */
  function lobeProbs(wo, m) {
    const fw = Math.pow(1 - wo[2], 5);
    const F0 = lerp([0.04, 0.04, 0.04], m.color, m.metal);
    const Fv = [F0[0] + (1 - F0[0]) * fw, F0[1] + (1 - F0[1]) * fw, F0[2] + (1 - F0[2]) * fw];
    const sw = Math.max(lum(Fv), 0.04), dw = (1 - m.metal) * lum(m.color), cw = m.coat * (0.04 + 0.96 * fw);
    const tot = sw + dw + cw;
    return { F0, pd: dw / tot, ps: sw / tot, pc: cw / tot };
  }
  function bsdfEval(wo, wi, m) {
    if (wo[2] <= 0 || wi[2] <= 0) return { f: [0, 0, 0], pdf: 0 };
    const lp = lobeProbs(wo, m);
    const h = norm(add(wo, wi)), voh = Math.max(dot(wo, h), 0), fv = Math.pow(1 - voh, 5);
    const a = alphaOf(m.rough), a2 = a * a, ac2 = COAT_ALPHA * COAT_ALPHA;
    const D = ggxD(h[2], a2), G = smithG2(wo[2], wi[2], a2), den = 4 * wo[2] * wi[2];
    // Fresnel-coupled layering (energy conserving): light enters through (1 - F(wi)) and leaves through (1 - F(wo));
    // dividing by the hemispherical mean 1 - FAVG keeps the diffuse albedo at its nominal value.
    const Fo = 0.04 + 0.96 * Math.pow(1 - wo[2], 5), Fi = 0.04 + 0.96 * Math.pow(1 - wi[2], 5);
    const kd = (1 - Fo) * (1 - Fi) / (1 - FAVG);
    const Fco = m.coat * Fo, Fci = m.coat * Fi, layer = (1 - Fco) * (1 - Fci);
    const Fc = m.coat * (0.04 + 0.96 * fv);
    const f = [0, 0, 0];
    const coatSpec = Fc * ggxD(h[2], ac2) * smithG2(wo[2], wi[2], ac2) / den;
    for (let i = 0; i < 3; i++) {
      const Fs = lp.F0[i] + (1 - lp.F0[i]) * fv;
      const diff = (1 - m.metal) * m.color[i] / PI * kd / (1 - m.coat * FAVG);
      f[i] = (diff + Fs * D * G / den) * layer + coatSpec;
    }
    const pdf = lp.pd * wi[2] / PI + lp.ps * pdfVNDFReflect(wo[2], h[2], a2) + lp.pc * pdfVNDFReflect(wo[2], h[2], ac2);
    return { f, pdf };
  }
  /** Sample an incoming direction. Returns {wi, f, pdf, weight:[r,g,b]} (weight = f * cos / pdf) or null if invalid. */
  function bsdfSample(wo, m, uLobe, u1, u2) {
    const lp = lobeProbs(wo, m);
    let wi;
    if (uLobe < lp.pd) wi = sampleCosine(u1, u2);
    else {
      const alpha = uLobe < lp.pd + lp.ps ? alphaOf(m.rough) : COAT_ALPHA;
      const h = sampleVNDF(wo, alpha, u1, u2);
      wi = sub(mul(h, 2 * dot(wo, h)), wo);
    }
    if (wi[2] <= 1e-6) return null;
    const e = bsdfEval(wo, wi, m);
    if (!(e.pdf > 0)) return null;
    return { wi, f: e.f, pdf: e.pdf, weight: mul(e.f, wi[2] / e.pdf) };
  }

  /**
   * Smooth / rough dielectric interface. d = incoming unit direction, n = unit normal facing against d,
   * entering = ray goes from vacuum into the glass. Returns {dir, transmit}. u = [lobe, a, b] randoms.
   */
  function glassScatter(d, n, ior, entering, rough, u0, u1, u2) {
    const n1 = entering ? 1 : ior, n2 = entering ? ior : 1;
    let nm = n;
    if (rough > 0.02) { // sample a microfacet normal; fall back to the smooth normal if it faces away
      const [t, b] = basis(n), wo = toLocal(mul(d, -1), t, b, n);
      const h = sampleVNDF(wo, alphaOf(rough), u1, u2), hw = toWorld(h, t, b, n);
      if (dot(mul(d, -1), hw) > 0) nm = hw;
    }
    const F = fresnelSchlickDielectric(-dot(d, nm), n1, n2);
    let dir = null, transmit = false;
    if (u0 >= F) { dir = refract(d, nm, n1 / n2); transmit = dir !== null; }
    if (!dir) dir = reflect(d, nm);
    // keep the result on the correct side of the geometric surface
    if (transmit ? dot(dir, n) > 0 : dot(dir, n) < 0) {
      if (u0 >= F) { dir = refract(d, n, n1 / n2); transmit = dir !== null; } else { dir = null; }
      if (!dir) { dir = reflect(d, n); transmit = false; }
    }
    return { dir: norm(dir), transmit };
  }

  // ---- tone mapping ---------------------------------------------------------------------------------------
  /** Narkowicz ACES filmic fit. Monotonic, 0 -> 0, -> 1 as x -> inf. */
  const acesFilm = (x) => clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0, 1);
  const linearToSrgb = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
  /** exposure -> ACES -> sRGB OETF; returns 0..1 */
  const tonemap = (x, exposure) => linearToSrgb(acesFilm(Math.max(0, x) * exposure));

  return {
    PI, add, sub, mul, mulv, dot, cross, len, norm, lerp, clamp, lum, smoothstep, rotMul, rotMulT, basis, toLocal, toWorld,
    pcgHash, makeRng, pixelSeed, r2, sampleCosine, sampleDisk, sampleCone,
    schlick, fresnelExact, fresnelSchlickDielectric, reflect, refract,
    MIN_ALPHA, COAT_ALPHA, FAVG, alphaOf, ggxD, lambdaSmith, smithG1, smithG2, sampleVNDF, pdfVNDFReflect,
    lobeProbs, bsdfEval, bsdfSample, glassScatter, acesFilm, linearToSrgb, tonemap,
  };
});
