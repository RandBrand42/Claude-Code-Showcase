// Convex decomposition (ear clipping + Hertel-Mehlhorn) on 500 random simple polygons, plus the free-draw simplifier.
import { G, S, U, harness } from './lib.mjs';
const { check, done, info } = harness('decompose');
const rng = U.makeRng(31337);

function star(n) {   // star-shaped: sorted angles, random radii (always simple)
  const ang = []; for (let i = 0; i < n; i++) ang.push(rng() * Math.PI * 2); ang.sort((a, b) => a - b);
  const pts = []; for (let i = 0; i < n; i++) if (i === 0 || ang[i] - ang[i - 1] > 1e-3) { const r = rng.range(0.25, 1) * 3; pts.push({ x: r * Math.cos(ang[i]), y: r * Math.sin(ang[i]) }); }
  return pts;
}
function spiral(turns) {   // a thick spiral band
  const out = [], inn = [], N = Math.round(turns * 14);
  for (let i = 0; i <= N; i++) { const t = i / N * turns * Math.PI * 2, r = 0.8 + 0.5 * t; out.push({ x: r * Math.cos(t), y: r * Math.sin(t) }); inn.push({ x: (r - 0.32) * Math.cos(t), y: (r - 0.32) * Math.sin(t) }); }
  return out.concat(inn.reverse());
}
function stair(n) {   // orthogonal staircase
  const pts = [{ x: 0, y: 0 }]; let x = 0, y = 0;
  for (let i = 0; i < n; i++) { x += rng.range(0.3, 1); pts.push({ x, y }); y += rng.range(0.3, 1); pts.push({ x, y }); }
  pts.push({ x: 0, y }); return pts;
}
function zigzag(n) {
  const top = [], bot = [];
  for (let i = 0; i < n; i++) { top.push({ x: i * 0.7, y: 1 + (i % 2) * rng.range(0.5, 1.5) }); bot.push({ x: i * 0.7, y: (i % 2 ? 0 : -rng.range(0.3, 1)) * 0.5 }); }
  return bot.concat(top.reverse());
}
function randomWalkBlob() {   // radial polygon with strong noise and many vertices
  const n = rng.int(12, 40), pts = [];
  for (let i = 0; i < n; i++) { const a = (i + rng() * 0.8) / n * Math.PI * 2, r = 2 + Math.sin(a * rng.int(2, 6)) * rng.range(0.2, 1.2) + rng.range(-0.3, 0.3); pts.push({ x: r * Math.cos(a), y: r * Math.sin(a) }); }
  return pts;
}

let polys = 0, bad = 0, convexBad = 0, areaBad = 0, coverBad = 0, overlapBad = 0, outsideBad = 0, maxPieces = 0, totalPieces = 0, vertsBad = 0, worstAreaRel = 0;
const kinds = { star: 0, zigzag: 0, spiral: 0, stair: 0, blob: 0 };
for (let it = 0; it < 500; it++) {
  const k = it % 6; let pts;
  if (k === 0) { pts = star(rng.int(5, 40)); kinds.star++; }
  else if (k === 1) { pts = zigzag(rng.int(4, 16)); kinds.zigzag++; }
  else if (k === 2) { pts = spiral(rng.range(0.8, 2.2)); kinds.spiral++; }
  else if (k === 3) { pts = stair(rng.int(2, 9)); kinds.stair++; }
  else if (k === 4) { pts = randomWalkBlob(); kinds.blob++; }
  else { pts = star(rng.int(8, 60)); kinds.star++; }
  if (rng() < 0.5) pts.reverse();                                    // either winding
  if (!G.isSimple(pts) || pts.length < 3) continue;
  polys++;
  const maxVerts = rng.pick([4, 6, 8, 12]);
  const pieces = G.decompose(pts, { maxVerts });
  const area = Math.abs(G.signedArea(pts)), sum = pieces.reduce((s, p) => s + G.signedArea(p), 0);
  totalPieces += pieces.length; maxPieces = Math.max(maxPieces, pieces.length);
  let ok = true;
  if (!pieces.every((p) => p.length >= 3 && p.length <= Math.max(maxVerts, 3) && G.isConvex(p, 1e-9) && G.signedArea(p) > 0)) { convexBad++; ok = false; }
  if (!pieces.every((p) => p.length <= maxVerts)) vertsBad++;
  const rel = Math.abs(sum - area) / area; worstAreaRel = Math.max(worstAreaRel, rel);
  if (rel > 1e-9) { areaBad++; ok = false; }
  // coverage and non-overlap by sampling
  let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9; for (const p of pts) { minx = Math.min(minx, p.x); maxx = Math.max(maxx, p.x); miny = Math.min(miny, p.y); maxy = Math.max(maxy, p.y); }
  const inPiece = (p, x, y, eps) => { for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; if ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < -eps) return false; } return true; };
  for (let s = 0; s < 150; s++) {
    const x = rng.range(minx, maxx), y = rng.range(miny, maxy), inside = G.pointInPolygon(pts, x, y);
    let cnt = 0, strict = 0; for (const p of pieces) { if (inPiece(p, x, y, 1e-9)) cnt++; if (inPiece(p, x, y, -1e-7)) strict++; }
    if (inside && cnt < 1) { coverBad++; ok = false; break; }
    if (!inside && strict > 0) { outsideBad++; ok = false; break; }
    if (strict > 1) { overlapBad++; ok = false; break; }
  }
  if (!ok) { bad++; if (bad < 4) console.log('bad polygon', JSON.stringify(pts.map((p) => [+p.x.toFixed(3), +p.y.toFixed(3)]))); }
}
check(polys >= 450, `${polys} simple polygons generated (star-shaped, zigzag, spiral band, staircase, noisy blob)`);
check(convexBad === 0, `every piece is convex, counter-clockwise and has at most maxVerts vertices (${convexBad} violations)`);
check(areaBad === 0, `sum of piece areas equals the polygon area to 1e-9 relative (worst ${worstAreaRel.toExponential(1)})`);
check(coverBad === 0, `every sampled point inside the polygon lies in at least one piece (${coverBad} misses)`);
check(outsideBad === 0, `no piece sticks out of the polygon (${outsideBad} points)`);
check(overlapBad === 0, `pieces do not overlap (${overlapBad} double-covered samples)`);
info(`${polys} polygons, ${(totalPieces / polys).toFixed(1)} pieces on average, at most ${maxPieces}; kinds ${JSON.stringify(kinds)}`);

// ---------------------------------------------------------------- a decomposed body behaves like the polygon: area, mass and centroid add up
{
  const l = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 4 }, { x: 0, y: 4 }];   // an L, area 7
  const pieces = G.decompose(l, { maxVerts: 8 });
  const mass = pieces.reduce((s, p) => s + S.convex(p).computeMass(1).mass, 0);
  check(pieces.length === 2 && Math.abs(mass - 7) < 1e-9, `an L-shaped polygon becomes ${pieces.length} convex pieces with total mass ${mass.toFixed(6)} (area 7)`);
  const cx = pieces.reduce((s, p) => { const m = S.convex(p).computeMass(1); return s + m.mass * m.cx; }, 0) / 7, cy = pieces.reduce((s, p) => { const m = S.convex(p).computeMass(1); return s + m.mass * m.cy; }, 0) / 7;
  const c = G.centroid(l);
  check(Math.abs(cx - c.x) < 1e-9 && Math.abs(cy - c.y) < 1e-9, 'centre of mass of the pieces equals the polygon centroid');
  check(G.decompose([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]).length === 1, 'a convex polygon stays one piece');
  check(G.decompose([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }]).length === 1, 'collinear vertices are removed');
}
// ---------------------------------------------------------------- free-draw simplification
{
  let worst = 0, n = 0;
  for (let it = 0; it < 100; it++) {
    const R = rng.range(0.5, 3), N = 200, stroke = [];
    for (let i = 0; i < N; i++) { const a = i / N * Math.PI * 2, r = R * (1 + 0.25 * Math.sin(a * 3)) ; stroke.push({ x: r * Math.cos(a) + rng.range(-0.004, 0.004), y: r * Math.sin(a) + rng.range(-0.004, 0.004) }); }
    const eps = 0.05, s = G.simplifyClosed(stroke, eps);
    if (s.length < 4 || s.length > 60) continue;
    n++;
    // Hausdorff distance from the stroke to the simplified polygon boundary must be within eps (plus the closing segment)
    for (const p of stroke) { let d = 1e9; for (let i = 0; i < s.length; i++) { const a = s[i], b = s[(i + 1) % s.length], ex = b.x - a.x, ey = b.y - a.y, L = ex * ex + ey * ey; let t = L ? ((p.x - a.x) * ex + (p.y - a.y) * ey) / L : 0; t = Math.max(0, Math.min(1, t)); d = Math.min(d, Math.hypot(p.x - a.x - t * ex, p.y - a.y - t * ey)); } worst = Math.max(worst, d); }
  }
  check(n > 80 && worst <= 0.05 + 1e-9, `simplifying a 200-point stroke with eps 0.05 keeps every sample within ${worst.toFixed(4)} m of the result (${n} strokes)`);
}
done();
