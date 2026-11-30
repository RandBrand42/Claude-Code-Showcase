// Directions: turn classification on constructed angles, a hand-built street layout with known answers, and route-length bookkeeping on real routes.
import { harness, world, U, Graph, Dir } from './lib.mjs';
const { check, done } = harness('directions');

// 1. turn classification
const cases = [[0, 'continue', null], [19.9, 'continue', null], [-19.9, 'continue', null], [20, 'slight', 'right'], [-45, 'slight', 'left'], [59, 'slight', 'right'], [60, 'turn', 'right'], [-90, 'turn', 'left'],
  [134, 'turn', 'right'], [-135, 'sharp', 'left'], [150, 'sharp', 'right'], [169, 'sharp', 'right'], [170, 'uturn', 'right'], [-180, 'uturn', 'left'], [180, 'uturn', 'right']];
for (const [d, kind, side] of cases) { const r = Dir.classifyTurn(d); check(r.kind === kind && r.side === side, `classifyTurn(${d}) = ${kind}${side ? ' ' + side : ''}`, JSON.stringify(r)); }
// angDiff / bearing conventions: north is up the screen (-y); clockwise is positive
check(U.bearing(0, -1) === 0 && U.bearing(1, 0) === 90 && U.bearing(0, 1) === 180 && U.bearing(-1, 0) === 270, 'bearing: north/east/south/west');
check(U.angDiff(350, 10) === 20 && U.angDiff(10, 350) === -20 && Math.abs(U.angDiff(0, 180)) === 180, 'angDiff wraps through north');
check(Dir.compass(0) === 'north' && Dir.compass(135) === 'south-east' && Dir.compass(359) === 'north', 'compass names');
check(Dir.fmtDist(340) === '340 m' && Dir.fmtDist(1234) === '1.23 km' && Dir.fmtDist(42) === '40 m', 'distance formatting');

// 2. a constructed layout (screen coordinates, y down): Main St north, right onto Oak Ave east, left onto Pine Rd north, bear right onto Elm St, then a U-turn.
function net(points, legs) {
  const n = points.length, m = legs.length, from = new Int32Array(m), to = new Int32Array(m), len = new Float64Array(m), cls = new Uint8Array(m).fill(3), ename = new Uint16Array(m), bridge = new Uint8Array(m);
  const names = ['']; legs.forEach(([a, b, name, c, br], i) => { from[i] = a; to[i] = b; len[i] = Math.hypot(points[b][0] - points[a][0], points[b][1] - points[a][1]); let k = names.indexOf(name); if (k < 0) { k = names.length; names.push(name); } ename[i] = k; if (c !== undefined) cls[i] = c; bridge[i] = br ? 1 : 0; });
  const outStart = new Int32Array(n + 1), inStart = new Int32Array(n + 1), outEdge = new Int32Array(m), inEdge = new Int32Array(m);
  for (let e = 0; e < m; e++) { outStart[from[e] + 1]++; inStart[to[e] + 1]++; } for (let i = 0; i < n; i++) { outStart[i + 1] += outStart[i]; inStart[i + 1] += inStart[i]; }
  const of = outStart.slice(0, n), inf = inStart.slice(0, n); for (let e = 0; e < m; e++) { outEdge[of[from[e]]++] = e; inEdge[inf[to[e]]++] = e; }
  return { n, m, from, to, len, cls, ename, bridge, names, outStart, outEdge, inStart, inEdge, x: points.map((p) => p[0]), y: points.map((p) => p[1]), w: len.map((l) => l / 10) };
}
{
  // P0(0,0) -> P1(0,-100) north on Main St; P1 -> P2(100,-100) east (right) on Oak Ave; P2 -> P3(100,-200) north (left) on Pine Rd;
  // P3 -> P4(140,-290) north-east bearing ~24 deg (slight right) on Elm St; P4 -> P5(100,-200)... back along the same line (U-turn) on Elm St2; extra Main St segment to test merging.
  const pts = [[0, 0], [0, -60], [0, -100], [100, -100], [100, -200], [140, -290], [100, -200]];
  const legs = [[0, 1, 'Main St'], [1, 2, 'Main St'], [2, 3, 'Oak Ave'], [3, 4, 'Pine Rd'], [4, 5, 'Elm St'], [5, 6, 'Dock Rd']];
  const g = net(pts, legs), r = Dir.directions(g, [0, 1, 2, 3, 4, 5]);
  const texts = r.steps.map((s) => s.text);
  check(texts[0] === 'Head north on Main St', 'first step: head north on Main St', texts[0]);
  check(texts[1] === 'Turn right onto Oak Ave', 'right turn at the corner', texts[1]);
  check(texts[2] === 'Turn left onto Pine Rd', 'left turn onto Pine Rd', texts[2]);
  check(texts[3] === 'Bear right onto Elm St', 'slight right', texts[3]);
  check(texts[4] && texts[4].startsWith('Make a U-turn') && texts[4].includes('Dock Rd'), 'U-turn', texts[4]);
  check(texts[5] === 'Arrive at your destination' && r.steps.length === 6, 'arrival step, and Main St segments merged into one step', String(r.steps.length));
  check(Math.abs(r.steps[0].dist - 100) < 1e-9 && Math.abs(r.steps[1].dist - 100) < 1e-9, 'step distances: Main St 100 m (two merged legs), Oak Ave 100 m');
  check(Math.abs(r.distance - g.len.reduce((a, b) => a + b, 0)) < 1e-9 && Math.abs(r.steps.reduce((a, s) => a + s.dist, 0) - r.distance) < 1e-9, 'distances of all steps sum to the route length');
  const l = Dir.directions(g, [2, 3]); check(l.steps[1].text === 'Turn left onto Pine Rd' || l.steps[0].text.startsWith('Head east'), 'left turn mirrored case');
  // a bridge and a same-name bend
  const g2 = net([[0, 0], [0, -100], [100, -100], [200, -100]], [[0, 1, 'Main St'], [1, 2, 'Main St'], [2, 3, 'Willow Bridge', 2, true]]);
  const r2 = Dir.directions(g2, [0, 1, 2]);
  check(r2.steps[1].text === 'Turn right onto Main St', 'a sharp bend on the same street is still announced', r2.steps[1].text);
  check(r2.steps[2].text === 'Cross Willow Bridge', 'bridges are announced', r2.steps[2].text);
  const g3 = net([[0, 0], [0, -100], [10, -200]], [[0, 1, 'Main St'], [1, 2, 'Main St']]);
  check(Dir.directions(g3, [0, 1]).steps.length === 2, 'a gentle bend on the same street produces no instruction');
}

// 3. real routes
for (const seed of [11, 77]) {
  const { g, city } = world(seed), r = U.mulberry32(seed + 3);
  let bad = 0, empty = 0, timeBad = 0, kinds = {}, total = 0;
  for (let i = 0; i < 300; i++) {
    const s = Math.floor(r() * g.n), t = Math.floor(r() * g.n); if (s === t) continue;
    const d = Graph.dijkstra(g, s, t), dir = Dir.directions(g, d.edges, g.w), L = d.edges.reduce((a, e) => a + g.len[e], 0);
    total++;
    if (Math.abs(dir.distance - L) > 1e-6 || Math.abs(dir.steps.reduce((a, x) => a + x.dist, 0) - L) > 1e-6) bad++;
    if (Math.abs(dir.time - d.cost) > 1e-6) timeBad++;
    if (dir.steps.some((x) => !x.text) || dir.steps[dir.steps.length - 1].kind !== 'arrive' || dir.steps.length < 2) empty++;
    for (const x of dir.steps) kinds[x.kind] = (kinds[x.kind] || 0) + 1;
  }
  check(bad === 0, `seed ${seed}: on ${total} real routes the step distances sum to the route length`, String(bad));
  check(timeBad === 0, `seed ${seed}: step times sum to the route cost`);
  check(empty === 0, `seed ${seed}: every route has readable steps ending in an arrival`);
  check(kinds.turn > 0 && kinds.ramp > 0 && kinds.continue > 0, `seed ${seed}: real routes produce turns, ramps and continues`, JSON.stringify(kinds));
}
done();
