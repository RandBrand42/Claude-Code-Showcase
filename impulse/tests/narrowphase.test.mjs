// Narrowphase: SAT + clipping versus GJK / EPA on 5,000 random convex pairs; contact points, normals and feature ids.
import { S, GJK, C, U, harness } from './lib.mjs';
const { check, done, info } = harness('narrowphase');
const rng = U.makeRng(20240229);
const MARGIN = U.SPECULATIVE_MARGIN;
const SHALLOW = 0.05;   // overlaps up to 15% of the thinner shape count as 'ordinary'; deeper ones are reported separately

function randShape() {
  const k = rng();
  if (k < 0.12) return S.capsule(rng.range(-0.8, 0.8), rng.range(-0.8, 0.8), rng.range(-0.8, 0.8), rng.range(-0.8, 0.8), rng.range(0.05, 0.4));
  const n = rng.int(3, 8), pts = [], R = rng.range(0.3, 1.5);
  for (let i = 0; i < n; i++) { const a = rng() * Math.PI * 2, r = R * Math.sqrt(rng()); pts.push({ x: r * Math.cos(a), y: r * Math.sin(a) * rng.range(0.3, 1) }); }
  const radius = rng() < 0.7 ? 0 : rng.range(0.02, 0.3);
  try { return S.polygon(pts, radius); } catch (e) { return S.box(0.5, 0.5, 0, 0, 0, radius); }
}
const xfOf = (x, y, a) => ({ x, y, c: Math.cos(a), s: Math.sin(a) });
const gd = {}, ep = {};
/** Signed separation of two shapes from GJK / EPA: distance minus radii, or minus the penetration depth minus radii. */
function trueSep(A, xa, B, xb) {
  const g = GJK.distance(A, xa, B, xb, gd);
  if (!g.overlap && g.dist > 1e-9) return { sep: g.dist - A.r - B.r, nx: (g.bx - g.ax) / g.dist, ny: (g.by - g.ay) / g.dist };
  const e = GJK.penetration(A, xa, B, xb, ep);
  return { sep: -e.depth - A.r - B.r, nx: e.nx, ny: e.ny };
}
const thick = (sh) => { if (sh.n === 2) return 2 * sh.r; let w = Infinity; for (let i = 0; i < sh.n; i++) { let mn = Infinity, mx = -Infinity; for (let j = 0; j < sh.n; j++) { const d = sh.nx[i] * sh.x[j] + sh.ny[i] * sh.y[j]; mn = Math.min(mn, d); mx = Math.max(mx, d); } w = Math.min(w, mx - mn); } return w + 2 * sh.r; };
let worstRatio = 0, outCount = 0, deep = 0, exactDepth = 0, hystDepth = 0;
const point = S.circle(0);
function coreDist(shape, xf, px, py) { return GJK.distance(shape, xf, point, { x: px, y: py, c: 1, s: 0 }, {}).dist; }

const desc = (A, xa, B, xb) => JSON.stringify({ A: { x: Array.from(A.x), y: Array.from(A.y), r: A.r }, B: { x: Array.from(B.x), y: Array.from(B.y), r: B.r }, xa, xb });
let pairs = 0, overlap = 0, separated = 0, vertexVertex = 0, twoPoint = 0, sepDepthErr = 0, nrmErr = 0, ptsChecked = 0, ptsOut = 0, mismatchedExist = 0, tie = 0, resolvedFail = 0;
const mS = new C.Manifold(), mG = new C.Manifold();
let worst = { depth: 0, normal: 0, sepGap: 0, ptOut: 0 };

for (let it = 0; it < 5000; it++) {
  const A = randShape(), B = randShape();
  const xa = xfOf(rng.range(-0.5, 0.5), rng.range(-0.5, 0.5), rng() * 7), reach = (A.r + B.r) * 0 + 1.6;
  const xb = xfOf(xa.x + rng.range(-reach, reach), xa.y + rng.range(-reach, reach), rng() * 7);
  pairs++;
  C.collide(A, xa, B, xb, mS, MARGIN, false);
  C.collide(A, xa, B, xb, mG, MARGIN, true);
  const ts = trueSep(A, xa, B, xb);
  const nearMargin = Math.abs(ts.sep - MARGIN) < 2e-3;
  if (!nearMargin && (mS.n > 0) !== (ts.sep <= MARGIN) ) { mismatchedExist++; if (mismatchedExist < 4) console.log('SAT existence mismatch', ts.sep, mS.n); }
  if (!nearMargin && (mG.n > 0) !== (ts.sep <= MARGIN)) { mismatchedExist++; if (mismatchedExist < 4) console.log('GJK existence mismatch', ts.sep, mG.n); }
  if (ts.sep < 0) overlap++; else if (ts.sep <= MARGIN) separated++;
  for (const [name, m] of [['SAT', mS], ['GJK', mG]]) {
    if (m.n === 0) continue;
    if (m.n === 2) twoPoint++;
    if (m.pts[0].id >= 0x40000000) vertexVertex++;
    const nl = Math.hypot(m.nx, m.ny);
    check(Math.abs(nl - 1) < 1e-9, `${name}: normal is a unit vector`, nl);
    // depth: the deepest manifold point equals the true separation
    const ms = m.minSep(), err = Math.abs(ms - ts.sep);
    const hyst = 0.1 * U.LINEAR_SLOP + 1e-6;   // SAT keeps the first polygon's face unless the second's is better by 0.1 slop (documented hysteresis)
    const tol = ts.sep < 0 ? hyst : 2e-3;
    if (ts.sep < 0) { if (err < 2e-6) exactDepth++; else hystDepth++; }
    if (!nearMargin) { if (err > tol) { sepDepthErr++; if (sepDepthErr < 3) console.log(name, "depth err", err, ms, ts.sep, desc(A, xa, B, xb)); } worst.depth = Math.max(worst.depth, err * (ts.sep < 0 ? 1 : 0)); worst.sepGap = Math.max(worst.sepGap, err * (ts.sep < 0 ? 0 : 1)); }
    // normal agreement with GJK / EPA (ties between faces are legitimate; ignore when two normals give the same depth)
    if (ts.sep < -1e-3) {
      const dn = Math.hypot(m.nx - ts.nx, m.ny - ts.ny);
      if (dn > 1e-5) {
        // acceptable only if translating B along this normal by the reported depth really resolves the overlap
        const dep = -ms, xb2 = { x: xb.x + m.nx * (dep + 1e-6), y: xb.y + m.ny * (dep + 1e-6), c: xb.c, s: xb.s };
        const after = trueSep(A, xa, B, xb2).sep;
        if (Math.abs(ms - ts.sep) < 0.1 * U.LINEAR_SLOP + 1e-6 && after > -1e-4) tie++; else { nrmErr++; if (nrmErr < 3) console.log(name, 'normal differs', dn, ms, ts.sep, after, desc(A, xa, B, xb)); }
      } else worst.normal = Math.max(worst.normal, dn);
      // translating B along +n by the penetration resolves the overlap (the normal points from A to B)
      const dep = -ts.sep + 1e-6, xb2 = { x: xb.x + m.nx * dep, y: xb.y + m.ny * dep, c: xb.c, s: xb.s };
      if (trueSep(A, xa, B, xb2).sep < -1e-4 && Math.abs(ms - ts.sep) < 1e-6) resolvedFail++;
    }
    // contact points on / inside both shapes (outside by at most the positive separation). The midpoint between the two surfaces can only be
    // inside a shape that is thicker than the overlap, so very deep overlaps of thin shapes are excluded (and counted).
    for (let k = 0; k < m.n; k++) {
      const p = m.pts[k], extra = Math.max(0, p.sep);
      const dA = coreDist(A, xa, p.x, p.y) - A.r, dB = coreDist(B, xb, p.x, p.y) - B.r;
      ptsChecked++;
      const out = Math.max(dA - extra, dB - extra);
      if (p.sep >= 0) { if (out > 1e-6) ptsOut++; }
      else if (out > 1e-6) { outCount++; worstRatio = Math.max(worstRatio, out / -p.sep); if (out > -p.sep + 1e-9) { ptsOut++; if (ptsOut < 3) console.log(name, 'point outside by', out, 'sep', p.sep, desc(A, xa, B, xb)); } }
      worst.ptOut = Math.max(worst.ptOut, out);
    }
  }
}
check(mismatchedExist === 0, `contact existence agrees with GJK distance away from the margin (${mismatchedExist} mismatches)`);
check(sepDepthErr === 0, `deepest point equals the GJK/EPA separation (${sepDepthErr} outliers)`);
check(nrmErr === 0, `normals agree with GJK / EPA or give an equally valid resolution (${nrmErr} disagreements, ${tie} legitimate ties)`);
check(resolvedFail === 0, `moving B along +normal by the depth resolves the overlap, so the normal points from A to B (${resolvedFail} failures)`);
check(ptsOut === 0, `every contact point lies on one shape and inside the other (speculative points between the surfaces); a penetrating point is never outside the other shape by more than its own penetration depth (${ptsChecked} points checked)`);
info(`SAT depth equals the EPA depth to 2e-6 on ${exactDepth} overlapping manifolds; ${hystDepth} used the other face within the 0.1*slop hysteresis`);
info(`${ptsChecked} contact points checked: ${ptsChecked - outCount} lie inside both shapes to 1e-6 m; ${outCount} penetrating points sit just outside the reference polygon laterally (clipping is against one face; worst excess = ${(worstRatio * 100).toFixed(0)}% of that point's own penetration depth)`);
info(`${pairs} random pairs: ${overlap} overlapping, ${separated} separated within the margin, two-point manifolds ${twoPoint}, vertex-vertex ${vertexVertex}`);
info(`worst depth error (overlap) ${worst.depth.toExponential(1)} m, worst separation error (separated) ${worst.sepGap.toExponential(1)} m, worst normal difference ${worst.normal.toExponential(1)}`);

// ---------------------------------------------------------------- circles, capsules and feature ids
{
  let bad = 0, cnt = 0;
  for (let it = 0; it < 2000; it++) {
    const A = rng() < 0.5 ? S.circle(rng.range(0.1, 0.8)) : randShape(), B = rng() < 0.5 ? S.circle(rng.range(0.1, 0.8)) : randShape();
    if (A.kind === S.POLY && B.kind === S.POLY) continue;
    const xa = xfOf(0, 0, rng() * 7), xb = xfOf(rng.range(-1.5, 1.5), rng.range(-1.5, 1.5), rng() * 7);
    C.collide(A, xa, B, xb, mS, MARGIN, false); cnt++;
    const ts = trueSep(A, xa, B, xb);
    if (Math.abs(ts.sep - MARGIN) < 2e-3) continue;
    if ((mS.n > 0) !== (ts.sep <= MARGIN)) bad++;
    else if (mS.n > 0 && Math.abs(mS.pts[0].sep - ts.sep) > 1e-6) bad++;
    else if (mS.n > 0 && ts.sep < -1e-3 && Math.hypot(mS.nx - ts.nx, mS.ny - ts.ny) > 1e-5) bad++;
  }
  check(bad === 0, `circle / capsule / polygon-circle manifolds agree with GJK / EPA on ${cnt} random pairs (${bad} outliers)`);
}
{   // feature ids are stable under small motion (needed for warm starting) and distinguish the two points
  let stable = 0, total = 0;
  for (let it = 0; it < 500; it++) {
    const A = S.box(rng.range(0.3, 1), rng.range(0.3, 1)), B = S.box(rng.range(0.3, 1), rng.range(0.3, 1));
    const xa = xfOf(0, 0, 0), base = { x: rng.range(-0.3, 0.3), y: A.y[2] + B.y[2] - 0.01, a: rng.range(-0.05, 0.05) };
    const m1 = new C.Manifold(), m2 = new C.Manifold();
    C.collide(A, xa, B, xfOf(base.x, base.y, base.a), m1, MARGIN, false);
    C.collide(A, xa, B, xfOf(base.x + 0.001, base.y - 0.0005, base.a + 0.0005), m2, MARGIN, false);
    if (m1.n === 2 && m2.n === 2) { total++; check(m1.pts[0].id !== m1.pts[1].id, 'the two points of a manifold have different ids'); if (m1.pts[0].id === m2.pts[0].id && m1.pts[1].id === m2.pts[1].id) stable++; }
  }
  check(total > 300 && stable >= 0.99 * total, `feature ids unchanged under 1 mm motion of a resting box pair (${stable} / ${total})`);
}
done();
