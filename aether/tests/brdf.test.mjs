// Aether - maths tests: Fresnel / refraction, GGX + layered BSDF energy and pdf checks, RNG, tone map, camera.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const M = require('../js/math.js');
const S = require('../js/scene.js');

let pass = 0, fail = 0;
const check = (name, ok, info = '') => { if (ok) pass++; else { fail++; console.log('  FAIL ' + name + ' ' + info); } };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const rng = M.makeRng(12345);
const rad = (d) => d * Math.PI / 180;

// ---- Snell / TIR / Fresnel ---------------------------------------------------------------------------------
{
  let maxSnell = 0, tirOk = true, lenOk = true;
  for (let i = 0; i < 2000; i++) {
    const n1 = 1 + rng.next() * 1.5, n2 = 1 + rng.next() * 1.5, th = rng.next() * Math.PI / 2 * 0.999;
    const n = [0, 0, 1], d = [Math.sin(th), 0, -Math.cos(th)];
    const t = M.refract(d, n, n1 / n2), crit = n1 > n2 ? Math.asin(n2 / n1) : Math.PI;
    if (th > crit) { if (t !== null) tirOk = false; continue; }
    if (!t) { tirOk = false; continue; }
    maxSnell = Math.max(maxSnell, Math.abs(n1 * Math.sin(th) - n2 * Math.hypot(t[0], t[1])));
    if (!near(M.len(t), 1, 1e-9) || t[2] >= 0) lenOk = false;
  }
  check('Snell law n1 sin(ti) = n2 sin(tt)', maxSnell < 1e-9, 'err ' + maxSnell);
  check('total internal reflection exactly beyond the critical angle', tirOk);
  check('refracted ray is unit length and continues through the surface', lenOk);

  const r = M.reflect([0.6, 0, -0.8], [0, 0, 1]);
  check('mirror reflection', near(r[0], 0.6, 1e-12) && near(r[2], 0.8, 1e-12));

  let maxErr = 0, maxIn = 0, tirAgree = true;
  for (const ior of [1.33, 1.45, 1.5, 1.9, 2.4]) {
    check('Schlick = exact at normal incidence (ior ' + ior + ')', near(M.fresnelSchlickDielectric(1, 1, ior), M.fresnelExact(1, 1, ior), 1e-12));
    for (let a = 0; a <= 89; a++) maxErr = Math.max(maxErr, Math.abs(M.fresnelSchlickDielectric(Math.cos(rad(a)), 1, ior) - M.fresnelExact(Math.cos(rad(a)), 1, ior)));
    // inside the medium (n1 > n2): both must be exactly 1 past the critical angle, and Schlick uses the transmitted cosine
    const crit = Math.asin(1 / ior);
    for (let a = 0; a < 90; a++) {
      const th = rad(a), s = M.fresnelSchlickDielectric(Math.cos(th), ior, 1), e = M.fresnelExact(Math.cos(th), ior, 1);
      if (th > crit + 1e-6 && (s !== 1 || e !== 1)) tirAgree = false;
      if (th < crit - 1e-6) maxIn = Math.max(maxIn, Math.abs(s - e));
    }
  }
  check('Schlick within 0.08 of exact Fresnel entering glass (max ' + maxErr.toFixed(4) + ') and 0.06 leaving it (max ' + maxIn.toFixed(4) + ')', maxErr < 0.08 && maxIn < 0.06);
  check('Fresnel = 1 for all angles past the critical angle', tirAgree);
  let mono = true; for (let a = 1; a < 90; a++) if (M.fresnelExact(Math.cos(rad(a)), 1, 1.5) < M.fresnelExact(Math.cos(rad(a - 1)), 1, 1.5)) mono = false;
  check('exact Fresnel rises monotonically toward grazing', mono);
}

// ---- GGX: normalisation, sampling ---------------------------------------------------------------------------
{
  // D(h) cos(theta_h) integrates to 1 over the hemisphere (projected-area normalisation)
  for (const rough of [0.2, 0.5, 0.9]) {
    const a2 = M.alphaOf(rough) ** 2; let s = 0; const N = 4000;
    for (let i = 0; i < N; i++) { const th = (i + 0.5) / N * Math.PI / 2; s += M.ggxD(Math.cos(th), a2) * Math.cos(th) * Math.sin(th) * (Math.PI / 2 / N) * 2 * Math.PI; }
    check('GGX D normalised, roughness ' + rough, near(s, 1, 0.01), 'got ' + s.toFixed(4));
  }
  // Smith G1 -> 1 at normal incidence and G2 <= min(G1, G1)
  let gOk = true;
  for (let i = 0; i < 500; i++) { const a2 = M.alphaOf(rng.next()) ** 2, c1 = 0.02 + rng.next() * 0.98, c2 = 0.02 + rng.next() * 0.98; const g2 = M.smithG2(c1, c2, a2); if (g2 > Math.min(M.smithG1(c1, a2), M.smithG1(c2, a2)) + 1e-12 || g2 < 0) gOk = false; }
  check('Smith G2 <= min(G1(wo), G1(wi))', gOk);

  // VNDF sampling: sampled h must follow D_wo(h); compare E[g(h)] against a quadrature of the analytic density
  const wo = M.norm([0.5, 0.2, 0.6]), rough = 0.5, alpha = M.alphaOf(rough), a2 = alpha * alpha;
  let mSamp = 0, N = 60000;
  for (let i = 0; i < N; i++) { const h = M.sampleVNDF(wo, alpha, rng.next(), rng.next()); mSamp += h[0]; }
  mSamp /= N;
  let mQuad = 0, norm = 0; const NT = 600, NP = 360;
  for (let i = 0; i < NT; i++) for (let j = 0; j < NP; j++) {
    const th = (i + 0.5) / NT * Math.PI / 2, ph = (j + 0.5) / NP * 2 * Math.PI;
    const h = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)], woh = M.dot(wo, h);
    if (woh <= 0) continue;
    const dens = M.smithG1(wo[2], a2) * woh * M.ggxD(h[2], a2) / wo[2], dw = Math.sin(th) * (Math.PI / 2 / NT) * (2 * Math.PI / NP);
    norm += dens * dw; mQuad += dens * dw * h[0];
  }
  check('visible-normal density integrates to 1', near(norm, 1, 0.01), 'got ' + norm.toFixed(4));
  check('VNDF samples follow the analytic density (E[h.x])', near(mSamp, mQuad / norm, 0.01), mSamp.toFixed(4) + ' vs ' + (mQuad / norm).toFixed(4));
}

// ---- energy conservation of the layered BSDF (Monte Carlo directional albedo) ----------------------------------
{
  const woAt = (deg) => [Math.sin(rad(deg)), 0, Math.cos(rad(deg))];
  const albedo = (m, wo, N) => { let s = [0, 0, 0]; for (let i = 0; i < N; i++) { const b = M.bsdfSample(wo, m, rng.next(), rng.next(), rng.next()); if (b) s = M.add(s, b.weight); } return M.mul(s, 1 / N); };
  let worst = 0, worstWhat = '', count = 0;
  const lumps = [];
  for (const rough of [0.0, 0.1, 0.3, 0.6, 1.0]) for (const metal of [0, 0.5, 1]) for (const coat of [0, 1]) for (const col of [[1, 1, 1], [0.8, 0.5, 0.2], [0.2, 0.2, 0.2]]) for (const ang of [0, 45, 80]) {
    const m = { color: col, rough, metal, coat }, a = albedo(m, woAt(ang), 3000);
    const mx = Math.max(a[0], a[1], a[2]); count++;
    if (mx > worst) { worst = mx; worstWhat = JSON.stringify(m) + ' @' + ang; }
    lumps.push(mx);
  }
  check('directional albedo <= 1 over ' + count + ' material/angle combinations (max ' + worst.toFixed(3) + ')', worst < 1.06, worstWhat);

  // pure diffuse never gains energy: weight per sample equals albedo (cosine sampling), exactly
  let diffOk = true;
  for (const a of [0.1, 0.5, 0.9, 1.0]) for (let i = 0; i < 200; i++) {
    const b = M.bsdfSample(woAt(rng.next() * 80), { color: [a, a, a], rough: 1, metal: 0, coat: 0 }, rng.next(), rng.next(), rng.next());
    // diffuse lobe weight includes the (1 - F) specular complement and the small GGX share, so it must not exceed albedo-bound + spec-bound
    if (b && Math.max(...b.weight) > 1.5) diffOk = false;
  }
  check('per-sample BSDF weights stay bounded (no energy blow-up)', diffOk);
  let dg = 0;
  for (const a of [0.2, 0.6, 1.0]) { const al = albedo({ color: [a, a, a], rough: 1, metal: 0, coat: 0 }, woAt(30), 20000); dg = Math.max(dg, al[0] - a); }
  check('diffuse albedo a gives total reflectance <= a + 0.05 (it adds only the 4% dielectric specular)', dg < 0.05, 'excess ' + dg.toFixed(4));

  // white GGX metal: single-scatter loses energy at high roughness, never gains
  const w1 = albedo({ color: [1, 1, 1], rough: 0.8, metal: 1, coat: 0 }, woAt(0), 40000)[0], w2 = albedo({ color: [1, 1, 1], rough: 0.05, metal: 1, coat: 0 }, woAt(0), 40000)[0];
  check('white GGX metal albedo: near-mirror in (0.95,1.0]; rough 0.8 loses multiple-scattering energy (single-scatter model) but stays in (0.45,1.0]', w1 > 0.45 && w1 <= 1.01 && w2 > 0.95 && w2 <= 1.01, w1.toFixed(3) + ' ' + w2.toFixed(3));
}

// ---- pdfs ----------------------------------------------------------------------------------------------------
{
  const wo = M.norm([0.4, -0.3, 0.7]);
  // (a) cosine pdf: integral over hemisphere of cos/pi = 1
  let s = 0; const NT = 800, NP = 400;
  for (let i = 0; i < NT; i++) { const th = (i + 0.5) / NT * Math.PI / 2; s += Math.cos(th) / Math.PI * Math.sin(th) * (Math.PI / 2 / NT) * 2 * Math.PI; }
  check('cosine pdf integrates to 1', near(s, 1, 1e-3), s.toFixed(5));
  // (b) cone pdf: sampled directions inside the cone, pdf constant = 1/(2 pi (1 - cosMax))
  let inCone = true; const cm = Math.cos(0.3);
  for (let i = 0; i < 2000; i++) { const d = M.sampleCone(cm, rng.next(), rng.next()); if (d[2] < cm - 1e-12 || !near(M.len(d), 1, 1e-9)) inCone = false; }
  check('cone sampling stays inside the cone', inCone);
  // (c) mixture BSDF pdf integrates to (1 - lost fraction); lost = sampled directions that fall below the horizon
  for (const m of [{ color: [0.7, 0.4, 0.3], rough: 0.5, metal: 0, coat: 0 }, { color: [0.9, 0.9, 0.9], rough: 0.8, metal: 0.4, coat: 1 }, { color: [0.6, 0.6, 0.6], rough: 0.3, metal: 0, coat: 1 }]) {
    let q = 0; for (let i = 0; i < NT; i++) for (let j = 0; j < NP; j++) {
      const th = (i + 0.5) / NT * Math.PI / 2, ph = (j + 0.5) / NP * 2 * Math.PI;
      const wi = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)];
      q += M.bsdfEval(wo, wi, m).pdf * Math.sin(th) * (Math.PI / 2 / NT) * (2 * Math.PI / NP);
    }
    const lp = M.lobeProbs(wo, m); let lost = 0, N = 40000;
    for (let i = 0; i < N; i++) {
      const u = rng.next(); if (u < lp.pd) continue;
      const h = M.sampleVNDF(wo, u < lp.pd + lp.ps ? M.alphaOf(m.rough) : M.COAT_ALPHA, rng.next(), rng.next());
      if (2 * M.dot(wo, h) * h[2] - wo[2] <= 0) lost++;
    }
    const expect = 1 - lost / N;
    check('BSDF pdf integral = 1 - horizon loss (' + q.toFixed(3) + ' vs ' + expect.toFixed(3) + ', rough ' + m.rough + ')', near(q, expect, 0.02));
  }
  // (d) sampling distribution matches the reported pdf: E[cos / pdf] over samples = integral of cos = pi
  const m = { color: [0.7, 0.5, 0.4], rough: 0.5, metal: 0, coat: 1 }; let acc = 0, N = 100000;
  for (let i = 0; i < N; i++) { const b = M.bsdfSample(wo, m, rng.next(), rng.next(), rng.next()); if (b) acc += b.wi[2] / b.pdf; }
  check('E[cos/pdf] over BSDF samples = pi (sampling matches pdf)', near(acc / N, Math.PI, 0.05), (acc / N).toFixed(4));
}

// ---- RNG -------------------------------------------------------------------------------------------------------
{
  const r = M.makeRng(777), N = 1 << 20, bins = new Array(64).fill(0); let sum = 0, lag = 0, prev = r.next(), mx = 0;
  for (let i = 0; i < N; i++) { const x = r.next(); bins[Math.floor(x * 64)]++; sum += x; lag += (x - 0.5) * (prev - 0.5); prev = x; mx = Math.max(mx, x); }
  const exp = N / 64, chi = bins.reduce((a, b) => a + (b - exp) ** 2 / exp, 0);
  check('PCG uniform: chi-square over 64 bins (' + chi.toFixed(1) + ', 63 dof)', chi < 100);
  check('PCG mean ~0.5 and never reaches 1.0', near(sum / N, 0.5, 0.002) && mx < 1);
  check('PCG lag-1 correlation ~0', Math.abs(lag / N / (1 / 12)) < 0.004, (lag / N / (1 / 12)).toFixed(5));
  // neighbouring pixels / consecutive frames must be decorrelated
  let cx = 0, cf = 0; const M2 = 50000;
  for (let i = 0; i < M2; i++) {
    const a = M.makeRng(M.pixelSeed(i, 3, 0)).next(), b = M.makeRng(M.pixelSeed(i + 1, 3, 0)).next(), c = M.makeRng(M.pixelSeed(i, 3, 1)).next();
    cx += (a - 0.5) * (b - 0.5); cf += (a - 0.5) * (c - 0.5);
  }
  check('pixel seeds: adjacent-pixel and next-frame correlation ~0', Math.abs(cx / M2 * 12) < 0.02 && Math.abs(cf / M2 * 12) < 0.02);
  // R2 sequence stratification: 1024 points in 16x16 cells, each expects 4
  const cells = new Array(256).fill(0);
  for (let n = 0; n < 1024; n++) { const p = M.r2(n, 0.3, 0.7); cells[Math.floor(p[0] * 16) * 16 + Math.floor(p[1] * 16)]++; }
  check('R2 jitter sequence covers 16x16 cells evenly (min/max ' + Math.min(...cells) + '/' + Math.max(...cells) + ')', Math.min(...cells) >= 1 && Math.max(...cells) <= 7);
}

// ---- tone mapping ----------------------------------------------------------------------------------------------
{
  let mono = true, fin = true, prev = -1;
  for (let e = -8; e <= 12; e += 0.01) { const y = M.tonemap(Math.pow(2, e), 1.3); if (!Number.isFinite(y) || y < 0 || y > 1) fin = false; if (y < prev - 1e-12) mono = false; prev = y; }
  check('tone map monotonic non-decreasing over 20 stops', mono);
  check('tone map finite and within [0,1] (incl. 1e30, 0, negative)', fin && [1e30, 0, -5].every((x) => { const y = M.tonemap(x, 1); return Number.isFinite(y) && y >= 0 && y <= 1; }));
  check('tone map: 0 -> 0 and bright -> ~1', M.tonemap(0, 1) === 0 && M.tonemap(1e4, 1) > 0.999);
  check('sRGB encode round-trips the known mid-grey (0.18 -> ~0.46)', near(M.linearToSrgb(0.18), 0.461, 0.002));
}

// ---- camera ---------------------------------------------------------------------------------------------------
{
  const cam = { target: [0, 1, 0], yaw: 0.7, pitch: 0.3, dist: 6, fov: 40, aperture: 0, focus: 0 }, cb = S.cameraBasis(cam);
  const c = S.generateRay(cb, 16 / 9, 0, 0, 0, 0);
  check('centre pixel ray points at the target', M.len(M.sub(M.norm(M.sub(cam.target, cb.pos)), c.rd)) < 1e-9);
  const top = S.generateRay(cb, 16 / 9, 0, 1, 0, 0), ang = Math.acos(M.dot(top.rd, c.rd)) * 180 / Math.PI;
  check('vertical half-FOV matches the fov setting (' + ang.toFixed(3) + ' deg)', near(ang, 20, 1e-6));
  const right = S.generateRay(cb, 16 / 9, 1, 0, 0, 0), hang = Math.acos(M.dot(right.rd, c.rd)) * 180 / Math.PI;
  check('horizontal extent scales with aspect', near(Math.tan(rad(hang)), Math.tan(rad(20)) * 16 / 9, 1e-6));
  check('camera basis is orthonormal (right, up, -forward right-handed)', near(M.dot(cb.f, cb.r), 0, 1e-12) && near(M.dot(cb.r, cb.u), 0, 1e-12) && near(M.dot(M.cross(cb.r, cb.u), cb.f), -1, 1e-9));
  // depth of field: lens-sampled rays all pass through the same point on the focal plane
  const dcam = Object.assign({}, cam, { aperture: 0.2, focus: 5 }), db = S.cameraBasis(dcam);
  let spread = 0;
  const ref = S.generateRay(db, 1.5, 0.2, -0.1, 0, 0), f0 = M.add(ref.ro, M.mul(ref.rd, 5 / M.dot(ref.rd, db.f)));
  for (let i = 0; i < 50; i++) { const l = M.sampleDisk(rng.next(), rng.next()), r = S.generateRay(db, 1.5, 0.2, -0.1, l[0], l[1]); const t = M.dot(M.sub(f0, r.ro), db.f) / M.dot(r.rd, db.f); spread = Math.max(spread, M.len(M.sub(M.add(r.ro, M.mul(r.rd, t)), f0))); }
  check('thin lens: all lens samples converge on the focal-plane point', spread < 1e-9);
  const l0 = S.generateRay(db, 1.5, 0.2, -0.1, 1, 0);
  check('aperture offsets the ray origin by the lens radius', near(M.len(M.sub(l0.ro, db.pos)), 0.2, 1e-9));
}

console.log(`brdf.test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
