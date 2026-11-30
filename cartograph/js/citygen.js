/* CARTOGRAPH - citygen.js : procedural city. A seed becomes terrain (coast, bay, river), districts, a warped street lattice thinned by
 * density (grid downtown, organic suburbs), one-way streets, a few bridges, two expressways with ramps, parks, signals and building
 * footprints. Pure and deterministic: generate(seed) always returns identical data. Everything is mock/invented. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.Cg = root.Cg || {}; root.Cg.citygen = factory(root.Cg.util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';
  const { mulberry32, hash2, clamp, vnoise, fbm, segDist, pointInPoly, bearing, angDiff } = U;

  const CLS = { MOTORWAY: 0, PRIMARY: 1, SECONDARY: 2, TERTIARY: 3, RESIDENTIAL: 4, LINK: 5 };
  const CLS_NAME = ['motorway', 'primary', 'secondary', 'tertiary', 'residential', 'link'];
  const SPEED = [25, 13.9, 12.5, 11.1, 8.3, 11.1];   // limits in m/s (90, 50, 45, 40, 30, 40 km/h)
  const LANES = [2, 2, 1, 1, 1, 1];
  const HALFW = [13, 9, 7.5, 6, 4.5, 5];              // half road width in metres (setbacks, drawing)
  const mod = (a, b) => ((a % b) + b) % b;

  const WORDS = ['Alder', 'Anchor', 'Ash', 'Bell', 'Birch', 'Brick', 'Cedar', 'Chandler', 'Cinder', 'Clay', 'Cobble', 'Copper', 'Cress', 'Dove', 'Drover', 'Elm', 'Ferry', 'Fenwick', 'Flint',
    'Forge', 'Garnet', 'Gull', 'Hallam', 'Harbour', 'Hazel', 'Heron', 'Holly', 'Ivy', 'Juniper', 'Kiln', 'Lantern', 'Larch', 'Linden', 'Lock', 'Maple', 'Marsh', 'Mercer', 'Mill', 'Moss',
    'Nettle', 'Oak', 'Orchard', 'Osier', 'Pike', 'Plover', 'Quarry', 'Quay', 'Reed', 'Rook', 'Rowan', 'Saddler', 'Salt', 'Sedge', 'Sexton', 'Slate', 'Sorrel', 'Spindle', 'Stone', 'Tanner',
    'Tern', 'Thistle', 'Tide', 'Vesper', 'Wharf', 'Willow', 'Wren', 'Yarrow', 'Beacon', 'Cooper', 'Granary', 'Lamplight', 'Mariner', 'Meridian', 'Parson', 'Sable', 'Tallow'];
  const SUFFIX = [['Avenue', 'Boulevard', 'Parkway', 'Road'], ['Road', 'Street', 'Avenue'], ['Street', 'Road', 'Row', 'Way'], ['Lane', 'Street', 'Way', 'Close', 'Court', 'Place']];
  const ABBR = { Avenue: 'Ave', Boulevard: 'Blvd', Parkway: 'Pkwy', Road: 'Rd', Street: 'St', Place: 'Pl' };
  const CITY_A = ['Vel', 'Mar', 'Aur', 'Tal', 'Sor', 'Kel', 'Bri', 'Cal', 'Nor', 'Ith', 'Lor', 'Pen'];
  const CITY_B = ['ford', 'haven', 'mere', 'port', 'wick', 'stead', 'dale', 'burgh', 'ton', 'vale', 'holm', 'mouth'];

  /** Terrain: a south coast with a deep harbour bay and a headland, and a meandering river that enters at the head of the bay. */
  function makeTerrain(seed, W, H) {
    const r = mulberry32((seed ^ 0x9e3779b9) >>> 0);
    const y0 = H * 0.8, bayDepth = 560 + r() * 140, bayW = 470 + r() * 110;
    const xb = W * (0.43 + r() * 0.08), peX = Math.min(W - 420, xb + 1350 + r() * 300), baX = xb - 1900 - r() * 300;
    const rPh = r() * 6.28, rAmp = 380 + r() * 150;
    const coast = (x) => y0 - bayDepth * Math.exp(-(((x - xb) / bayW) ** 2)) + 240 * Math.exp(-(((x - peX) / 330) ** 2)) - 230 * Math.exp(-(((x - baX) / 280) ** 2)) + 110 * (fbm(x * 0.0016, 3.3, seed, 3) - 0.5);
    const yHead = coast(xb);
    const riverX = (y) => { const s = clamp(y / yHead, 0, 1); return xb + rAmp * Math.sin(y * 0.0016 + rPh) * Math.pow(1 - s, 0.8); };
    const riverW = (y) => { const s = clamp(y / yHead, 0, 1); return 46 + 44 * s * s; };
    const isWater = (x, y) => {
      if (y > coast(x)) return true;
      if (y < yHead + 30) return Math.abs(x - riverX(y)) < riverW(y) * 0.5;
      return false;
    };
    const sea = [];
    for (let x = -300; x <= W + 300; x += 30) sea.push(x, coast(x));
    sea.push(W + 300, H + 500, -300, H + 500);
    const left = [], right = [];
    for (let y = -300; y <= yHead + 70; y += 24) { const hw = riverW(y) * 0.5, cx = riverX(y); left.push(cx - hw, y); right.push(cx + hw, y); }
    const river = left.slice(); for (let i = right.length - 2; i >= 0; i -= 2) river.push(right[i], right[i + 1]);
    return { seed, w: W, h: H, xb, yHead, coast, riverX, riverW, isWater, sea, river, peX };
  }

  function makeNames(seed, rnd) {
    const pick = (a) => a[Math.floor(rnd() * a.length) % a.length];
    const a = pick(CITY_A), b = pick(CITY_B);
    const city = a + b, river = pick(WORDS) + ' River';
    return { city, river, bay: a + b.replace(/^./, (c) => c) + ' Bay', pick };
  }

  /** Catmull-Rom through waypoints, sampled roughly every `step` metres (endpoints preserved). */
  function spline(pts, step) {
    const out = [[pts[0][0], pts[0][1]]];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
      const n = Math.max(1, Math.round(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
      for (let k = 1; k <= n; k++) {
        const t = k / n, t2 = t * t, t3 = t2 * t;
        const f = (a, b, c, d) => 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
        out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
      }
    }
    return out;
  }

  function polyBlob(cx, cy, rx, ry, rot, rnd, k) {
    const pts = [], n = 16, c = Math.cos(rot), s = Math.sin(rot);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, rr = 0.82 + 0.3 * (vnoise(Math.cos(a) * 1.6 + k, Math.sin(a) * 1.6 + k * 0.7, k) - 0.3) + (rnd() - 0.5) * 0.08;
      const px = Math.cos(a) * rx * rr, py = Math.sin(a) * ry * rr;
      pts.push(cx + px * c - py * s, cy + px * s + py * c);
    }
    return pts;
  }

  /** Iterative Tarjan SCC. Returns comp id per node and the id of the largest component. */
  function scc(n, adjStart, adj) {
    const idx = new Int32Array(n).fill(-1), low = new Int32Array(n), on = new Uint8Array(n), comp = new Int32Array(n).fill(-1);
    const stack = [], cs = new Int32Array(n), ci = new Int32Array(n); let counter = 0, ncomp = 0;
    for (let s = 0; s < n; s++) {
      if (idx[s] >= 0) continue;
      let sp = 0; cs[0] = s; ci[0] = adjStart[s]; idx[s] = low[s] = counter++; stack.push(s); on[s] = 1;
      while (sp >= 0) {
        const v = cs[sp];
        if (ci[sp] < adjStart[v + 1]) {
          const w = adj[ci[sp]++];
          if (idx[w] < 0) { idx[w] = low[w] = counter++; stack.push(w); on[w] = 1; sp++; cs[sp] = w; ci[sp] = adjStart[w]; }
          else if (on[w] && idx[w] < low[v]) low[v] = idx[w];
        } else {
          if (low[v] === idx[v]) { let w; do { w = stack.pop(); on[w] = 0; comp[w] = ncomp; } while (w !== v); ncomp++; }
          sp--; if (sp >= 0) { const u = cs[sp]; if (low[v] < low[u]) low[u] = low[v]; }
        }
      }
    }
    const size = new Int32Array(ncomp); for (let i = 0; i < n; i++) size[comp[i]]++;
    let best = 0; for (let c = 1; c < ncomp; c++) if (size[c] > size[best]) best = c;
    return { comp, best, size, ncomp };
  }

  function generate(seed, opts) {
    opts = opts || {};
    const t0 = Date.now();
    const W = opts.w || 6200, H = opts.h || 4400, S = opts.spacing || 66;
    const rnd = mulberry32((seed * 2654435761 + 12345) >>> 0);
    const T = makeTerrain(seed, W, H);
    const nm = makeNames(seed, rnd);
    const C = { x: T.xb + 80, y: T.yHead - 520 };
    const ang = (rnd() - 0.5) * 0.24, cs = Math.cos(ang), sn = Math.sin(ang);
    const subs = [{ x: C.x - 1900, y: C.y - 700, s: 560, a: 0.55 }, { x: C.x + 1550, y: C.y + 250, s: 620, a: 0.5 }, { x: C.x - 500, y: 1000, s: 520, a: 0.42 }];
    const density = (x, y) => {
      let d = Math.exp(-(((x - C.x) ** 2) / (2 * 1000 * 1000) + ((y - C.y) ** 2) / (2 * 850 * 850)));
      for (const s of subs) d = Math.max(d, s.a * Math.exp(-(((x - s.x) ** 2 + (y - s.y) ** 2) / (2 * s.s * s.s))));
      return clamp(d + 0.08 * (vnoise(x * 0.002, y * 0.002, seed + 9) - 0.5), 0, 1);
    };

    // ---- districts (nearest weighted site)
    const dSites = [
      ['downtown', C.x, C.y, 1.15], ['harbour', T.xb - 560, T.yHead - 140, 0.9], ['old', T.xb - 1050, C.y - 250, 1.0], ['residential', T.xb + 1100, C.y + 150, 1.1],
      ['university', T.xb - 1900, C.y - 800, 1.0], ['residential', T.xb + 300, 650, 1.1], ['residential', T.xb - 350, 1300, 0.95], ['suburb', 800, 2300, 1.2],
      ['suburb', W - 900, 1300, 1.2], ['industrial', T.peX, T.coast(T.peX) - 160, 0.85], ['suburb', W - 1000, 2900, 1.0], ['suburb', 900, 700, 1.1],
    ];
    const DNAMES = { downtown: ['Central', 'Midtown', 'The Exchange'], harbour: ['Harbourside', 'The Docks', 'Quayside'], old: ['Old Town', 'The Quarter', 'Tannery Hill'],
      university: ['Collegeside', 'Scholars\' Row', 'University Heights'], industrial: ['Foundry Yards', 'Port Works', 'Kiln Park'] };
    const usedNames = new Set();
    const districts = dSites.map((s) => {
      let name; const t = s[0];
      if (DNAMES[t]) { name = DNAMES[t][Math.floor(rnd() * DNAMES[t].length)]; if (usedNames.has(name)) name = DNAMES[t].find((x) => !usedNames.has(x)) || name + ' II'; }
      else { do { name = nm.pick(WORDS) + ' ' + nm.pick(['Heights', 'Hill', 'Park', 'Green', 'Fields', 'Gate', 'Vale', 'End']); } while (usedNames.has(name)); }
      usedNames.add(name);
      let x = s[1], y = s[2]; for (let k = 0; k < 30 && T.isWater(x, y); k++) y -= 60;
      return { name, type: t, x, y, wt: s[3], poly: null };
    });
    const districtIdx = (x, y) => { let b = 0, bd = Infinity; for (let i = 0; i < districts.length; i++) { const d = districts[i], dd = Math.hypot(x - d.x, y - d.y) / d.wt; if (dd < bd) { bd = dd; b = i; } } return b; };
    // district polygons: cells clipped by weighted bisector half-planes (an approximation of the weighted Voronoi used by districtIdx)
    for (let i = 0; i < districts.length; i++) {
      let poly = [-200, -200, W + 200, -200, W + 200, H + 200, -200, H + 200];
      for (let j = 0; j < districts.length; j++) {
        if (j === i) continue;
        const a = districts[i], b = districts[j];
        const f = a.wt / (a.wt + b.wt), mx = a.x + (b.x - a.x) * f, my = a.y + (b.y - a.y) * f;
        let nx = b.x - a.x, ny = b.y - a.y; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
        const out = [], n = poly.length / 2;
        for (let k = 0; k < n; k++) {
          const px = poly[2 * k], py = poly[2 * k + 1], qx = poly[2 * ((k + 1) % n)], qy = poly[2 * ((k + 1) % n) + 1];
          const dp = (px - mx) * nx + (py - my) * ny, dq = (qx - mx) * nx + (qy - my) * ny;
          if (dp <= 0) out.push(px, py);
          if ((dp <= 0) !== (dq <= 0)) { const t = dp / (dp - dq); out.push(px + (qx - px) * t, py + (qy - py) * t); }
        }
        poly = out; if (poly.length < 6) break;
      }
      districts[i].poly = poly;
    }

    // ---- parks
    const parks = [];
    const addPark = (cx, cy, rx, ry, name) => {
      const poly = polyBlob(cx, cy, rx, ry, rnd() * 3.14, rnd, parks.length + (seed % 97));
      for (let i = 0; i < poly.length; i += 2) if (T.isWater(poly[i], poly[i + 1])) return false;
      if (T.isWater(cx, cy)) return false;
      const core = poly.slice(); for (let i = 0; i < core.length; i += 2) { core[i] = cx + (core[i] - cx) * 0.8; core[i + 1] = cy + (core[i + 1] - cy) * 0.8; }
      parks.push({ name, x: cx, y: cy, poly, core }); return true;
    };
    addPark(C.x + 560, C.y - 90, 290, 200, nm.pick(WORDS) + ' Park') || addPark(C.x - 560, C.y - 300, 260, 190, nm.pick(WORDS) + ' Park');
    for (let tries = 0; tries < 80 && parks.length < 8; tries++) {
      const x = 300 + rnd() * (W - 600), y = 300 + rnd() * (H - 700), d = density(x, y);
      if (d < 0.05 || d > 0.7) continue;
      if (parks.some((p) => Math.hypot(p.x - x, p.y - y) < 750)) continue;
      const kind = rnd();
      addPark(x, y, 120 + rnd() * 160, 100 + rnd() * 130, nm.pick(WORDS) + (kind < 0.4 ? ' Common' : kind < 0.7 ? ' Gardens' : ' Green'));
    }
    const inPark = (x, y) => { for (const p of parks) if (Math.abs(x - p.x) < 400 && Math.abs(y - p.y) < 400 && pointInPoly(x, y, p.core)) return p; return null; };

    // ---- lattice nodes
    const R = Math.ceil(Math.hypot(W, H) / S / 2) + 4, N1 = 2 * R + 1;
    const lat = new Int32Array(N1 * N1).fill(-1);
    const NX = [], NY = [], NI = [], NJ = [];
    for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) {
      const gx = S * (i * cs - j * sn), gy = S * (i * sn + j * cs);
      let x = C.x + gx, y = C.y + gy;
      if (x < -150 || x > W + 150 || y < -150 || y > H + 150) continue;
      const wa = 1 - density(x, y);
      const ox = x, oy = y;
      x += wa * 260 * (vnoise(ox * 0.00075, oy * 0.00075, seed + 1) - 0.5) + wa * S * 0.18 * (hash2(i, j, seed + 2) - 0.5);
      y += wa * 260 * (vnoise(ox * 0.00075 + 17.3, oy * 0.00075 - 4.1, seed + 3) - 0.5) + wa * S * 0.18 * (hash2(i, j, seed + 4) - 0.5);
      if (x < 24 || x > W - 24 || y < 24 || y > H - 24) continue;
      if (T.isWater(x, y)) continue;
      if (inPark(x, y) && mod(i, 4) !== 0 && mod(j, 4) !== 0) continue;
      lat[(i + R) * N1 + j + R] = NX.length; NX.push(x); NY.push(y); NI.push(i); NJ.push(j);
    }
    const at = (i, j) => (i < -R || i > R || j < -R || j > R ? -1 : lat[(i + R) * N1 + j + R]);
    const tierOf = (k) => (mod(k, 8) === 0 ? 0 : mod(k, 4) === 0 ? 1 : mod(k, 2) === 0 ? 2 : 3);
    const crossesWater = (ax, ay, bx, by) => { const n = Math.max(2, Math.ceil(Math.hypot(bx - ax, by - ay) / 8)); for (let k = 1; k < n; k++) if (T.isWater(ax + (bx - ax) * k / n, ay + (by - ay) * k / n)) return true; return false; };

    const E = [];   // undirected edge records
    const cand = [];
    for (let a = 0; a < NX.length; a++) {
      const i = NI[a], j = NJ[a];
      for (let axis = 0; axis < 2; axis++) {
        let b = axis === 0 ? at(i + 1, j) : at(i, j + 1);
        const line = axis === 0 ? j : i, tr = tierOf(line);
        if (b < 0) {
          // a missing neighbour is usually water: look a few cells ahead for a bridge landing on the same line
          if (tr > 2) continue;
          for (let st = 2; st <= 6 && b < 0; st++) { const c2 = axis === 0 ? at(i + st, j) : at(i, j + st); if (c2 >= 0) b = c2; }
          if (b < 0) continue;
          const L2 = Math.hypot(NX[a] - NX[b], NY[a] - NY[b]);
          if (L2 < 330 && crossesWater(NX[a], NY[a], NX[b], NY[b])) cand.push({ a, b, tr, axis, line, pos: axis === 0 ? i : j, mx: (NX[a] + NX[b]) / 2, my: (NY[a] + NY[b]) / 2 });
          continue;
        }
        const mx = (NX[a] + NX[b]) / 2, my = (NY[a] + NY[b]) / 2, d = density(mx, my);
        const allowed = d > 0.56 ? 3 : d > 0.28 ? 2 : 1;
        let keep = tr <= allowed;
        if (!keep && hash2(i * 2 + axis, j, seed + 5) < (tr - allowed === 1 ? 0.22 : 0.07)) {
          // random extra streets (cul-de-sacs, short links) must hang off a kept line
          const al = (k, x, y) => tierOf(k) <= (density(x, y) > 0.56 ? 3 : density(x, y) > 0.28 ? 2 : 1);
          keep = al(NI[a], NX[a], NY[a]) || al(NJ[a], NX[a], NY[a]) || al(NI[b], NX[b], NY[b]) || al(NJ[b], NX[b], NY[b]);
        }
        if (!keep) continue;
        if (crossesWater(NX[a], NY[a], NX[b], NY[b])) { if (tr <= 2) cand.push({ a, b, tr, axis, line, pos: axis === 0 ? i : j, mx, my }); continue; }
        // one-way streets in the dense core
        let ow = 0;
        if (tr >= 2 && ((d > 0.6) || (d > 0.45 && tr === 3))) ow = (mod(line >> 1, 2) === 0) ? 1 : -1;
        E.push({ a, b, cls: tr + 1, tr, axis, line, pos: axis === 0 ? i : j, ow, bridge: 0, name: -1, bname: null, layer: 0 });
      }
    }
    // bridges: a handful of crossings spread along the river
    const bridges = [], nb = 8;
    for (let k = 0; k < nb; k++) {
      const ty = T.yHead * (0.07 + 0.88 * (k + 0.5) / nb);
      let best = null, bs = Infinity;
      for (const c of cand) {
        if (c.used) continue;
        if (bridges.some((b) => Math.hypot(b.mx - c.mx, b.my - c.my) < 380)) continue;
        const sc = Math.abs(c.my - ty) + c.tr * 110 + (c.my > T.yHead - 100 ? 900 : 0);
        if (sc < bs) { bs = sc; best = c; }
      }
      if (best) {
        best.used = true; bridges.push(best);
        E.push({ a: best.a, b: best.b, cls: Math.min(best.tr, 1) + 1, tr: Math.min(best.tr, 1), axis: best.axis, line: best.line, pos: best.pos, ow: 0, bridge: 1, name: -1, bname: null, layer: 0 });
      }
    }

    // ---- expressways (separate "layer" nodes at the same place as ground roads, joined by ramps)
    const gx = [], gy = [], glayer = []; // all nodes: ground first
    for (let i = 0; i < NX.length; i++) { gx.push(NX[i]); gy.push(NY[i]); glayer.push(0); }
    const hwNodes = [];
    const addHighway = (wp, label, startId, endId) => {
      const samples = spline(wp, 130), ids = [];
      for (let k = 0; k < samples.length; k++) {
        let id;
        if (k === 0 && startId >= 0) id = startId; else if (k === samples.length - 1 && endId >= 0) id = endId;
        else { id = gx.length; gx.push(samples[k][0]); gy.push(samples[k][1]); glayer.push(1); }
        ids.push(id);
      }
      for (let k = 0; k + 1 < ids.length; k++) {
        const p = samples[k], q = samples[k + 1]; let br = 0;
        if (T.isWater(p[0], p[1]) || T.isWater(q[0], q[1]) || crossesWater(p[0], p[1], q[0], q[1])) br = 1;
        E.push({ a: ids[k], b: ids[k + 1], cls: 0, tr: -1, axis: 2, line: 0, pos: 0, ow: 0, bridge: br, name: -1, bname: label, layer: 1 });
      }
      hwNodes.push(ids); return ids;
    };
    const y1 = C.y - 740;
    const wp1 = [[-80, y1 + 80 + rnd() * 80], [W * 0.17, y1 + 140 - rnd() * 120], [T.xb - 950, y1 - 80], [T.xb - 120, y1 + 20 * (rnd() - 0.5)], [T.xb + 1000, y1 - 70], [W * 0.82, y1 - 220 + rnd() * 100], [W + 80, y1 - 120 + rnd() * 160]];
    for (const p of wp1) while (T.isWater(p[0], p[1]) && p[1] > 0) p[1] -= 80;
    const A1 = addHighway(wp1, 'A1', -1, -1);
    // junction for A2: the A1 sample closest to x = 0.67 W
    let J = A1[0], jd = Infinity; for (const id of A1) { const dd = Math.abs(gx[id] - W * 0.67); if (dd < jd) { jd = dd; J = id; } }
    const wp2a = [[W * 0.63, -80], [W * 0.68, 450], [gx[J], gy[J]]];
    const wp2b = [[gx[J], gy[J]], [T.xb + 1150, C.y - 330], [T.xb + 640, C.y + 120], [T.xb + 470, C.y + 420]];
    for (const p of wp2b) while (T.isWater(p[0], p[1])) p[1] -= 80;
    addHighway(wp2a, 'A2', -1, J); addHighway(wp2b, 'A2', J, -1);

    // ---- ramps: every ~700 m an expressway node links to the nearest arterial ground node
    const gridC = 220, ggrid = new Map();
    for (let i = 0; i < NX.length; i++) { const k = Math.floor(NX[i] / gridC) * 4096 + Math.floor(NY[i] / gridC); (ggrid.get(k) || ggrid.set(k, []).get(k)).push(i); }
    const nodeTier = new Int8Array(NX.length).fill(9);
    for (const e of E) if (e.layer === 0) { nodeTier[e.a] = Math.min(nodeTier[e.a], e.tr); nodeTier[e.b] = Math.min(nodeTier[e.b], e.tr); }
    const ramps = [];
    for (const ids of hwNodes) {
      let lastRamp = -999;
      for (let k = 0; k < ids.length; k++) {
        const id = ids[k]; if (glayer[id] !== 1) continue;
        const endpoint = k === 0 || k === ids.length - 1;
        if (!endpoint && k - lastRamp < 5) continue;
        const x = gx[id], y = gy[id]; let best = -1, bs = Infinity;
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
          const l = ggrid.get((Math.floor(x / gridC) + dx) * 4096 + Math.floor(y / gridC) + dy); if (!l) continue;
          for (const g of l) { if (nodeTier[g] > 2) continue; const dd = Math.hypot(NX[g] - x, NY[g] - y); if (dd > 420) continue; const sc = dd + nodeTier[g] * 60; if (sc < bs) { bs = sc; best = g; } }
        }
        if (best < 0) continue;
        lastRamp = k; ramps.push([id, best]);
        E.push({ a: id, b: best, cls: CLS.LINK, tr: -1, axis: 2, line: 0, pos: 0, ow: 0, bridge: 0, name: -1, bname: null, layer: 2 });
      }
    }

    // ---- prune to the giant strongly connected component
    const nAll = gx.length;
    const buildDir = (list) => {
      const deg = new Int32Array(nAll + 1);
      for (const e of list) { if (e.ow !== -1) deg[e.a + 1]++; if (e.ow !== 1) deg[e.b + 1]++; }
      for (let i = 0; i < nAll; i++) deg[i + 1] += deg[i];
      const adj = new Int32Array(deg[nAll]), fill = deg.slice(0, nAll);
      for (const e of list) { if (e.ow !== -1) adj[fill[e.a]++] = e.b; if (e.ow !== 1) adj[fill[e.b]++] = e.a; }
      return { deg, adj };
    };
    const used0 = new Uint8Array(nAll); for (const e of E) { used0[e.a] = 1; used0[e.b] = 1; }
    let rawNodes = 0; for (let i = 0; i < nAll; i++) rawNodes += used0[i];
    const g0 = buildDir(E), S0 = scc(nAll, g0.deg, g0.adj);
    let giantRaw = 0; for (let i = 0; i < nAll; i++) if (used0[i] && S0.comp[i] === S0.best) giantRaw++;
    if (opts.debug) { const lost = []; for (let i = 0; i < nAll; i++) if (used0[i] && S0.comp[i] !== S0.best) lost.push([Math.round(gx[i]), Math.round(gy[i]), glayer[i]]); opts.debug.lost = lost; opts.debug.cand = cand.length; opts.debug.bridges = bridges.map((b) => [Math.round(b.mx), Math.round(b.my), b.tr]); opts.debug.yHead = T.yHead; opts.debug.xb = T.xb; }
    const keepE = E.filter((e) => S0.comp[e.a] === S0.best && S0.comp[e.b] === S0.best);
    const remap = new Int32Array(nAll).fill(-1); let n = 0;
    const px = [], py = [], player = [];
    for (const e of keepE) for (const v of [e.a, e.b]) if (remap[v] < 0) { remap[v] = n++; px.push(gx[v]); py.push(gy[v]); player.push(glayer[v]); }

    // ---- street names (per lattice line and ~11-cell block, so a long avenue changes name now and then)
    const nameTable = ['']; const nameMap = new Map();
    const intern = (s) => { let v = nameMap.get(s); if (v === undefined) { v = nameTable.length; nameTable.push(s); nameMap.set(s, v); } return v; };
    const streetName = (e) => {
      const block = Math.floor(e.pos / 11), h = hash2(e.axis * 7919 + e.line, block, seed + 77);
      const w = WORDS[Math.floor(h * WORDS.length) % WORDS.length], tt = Math.min(3, e.tr);
      const suf = SUFFIX[tt][Math.floor(hash2(e.line, block, seed + 3) * 4) % SUFFIX[tt].length];
      return w + ' ' + (e.tr <= 1 ? suf : (ABBR[suf] || suf));
    };
    for (const e of keepE) {
      if (e.layer === 1) e.name = intern(e.bname + (e.bridge ? ' Viaduct' : ' Expressway'));
      else if (e.layer === 2) e.name = intern('Ramp');
      else if (e.bridge) { const w = WORDS[Math.floor(hash2(e.a, e.b, seed + 12) * WORDS.length) % WORDS.length]; e.name = intern(w + ' Bridge'); }
      else e.name = intern(streetName(e));
    }

    // ---- pack directed edges
    const from = [], to = [], len = [], cls = [], lanes = [], speed = [], name = [], bridge = [], rev = [];
    const lat0 = 40.2 + (seed % 17) * 0.05, lon0 = -72.0 + (seed % 13) * 0.07, mPerLat = 111320, mPerLon = 111320 * Math.cos(lat0 * Math.PI / 180);
    for (const e of keepE) {
      const a = remap[e.a], b = remap[e.b], l = Math.hypot(px[a] - px[b], py[a] - py[b]);
      let cl = e.cls; if (e.layer === 0 && e.bridge) cl = Math.min(cl, CLS.SECONDARY);
      const push = (f, t) => { from.push(f); to.push(t); len.push(Math.max(l, 1)); cls.push(cl); lanes.push(e.layer === 0 && e.bridge && cl > 1 ? 1 : LANES[cl]); speed.push(SPEED[cl] * (e.bridge && e.layer === 0 ? 0.9 : 1)); name.push(e.name); bridge.push(e.bridge); rev.push(-1); return from.length - 1; };
      let f = -1, r = -1;
      if (e.ow !== -1) f = push(a, b);
      if (e.ow !== 1) r = push(b, a);
      if (f >= 0 && r >= 0) { rev[f] = r; rev[r] = f; }
    }
    const m = from.length;
    const outDeg = new Int32Array(n + 1), inDeg = new Int32Array(n + 1);
    for (let e = 0; e < m; e++) { outDeg[from[e] + 1]++; inDeg[to[e] + 1]++; }
    for (let i = 0; i < n; i++) { outDeg[i + 1] += outDeg[i]; inDeg[i + 1] += inDeg[i]; }
    const inE = new Int32Array(m), inFill = inDeg.slice(0, n), outE = new Int32Array(m), outFill = outDeg.slice(0, n);
    for (let e = 0; e < m; e++) { inE[inFill[to[e]]++] = e; outE[outFill[from[e]]++] = e; }

    // ---- traffic signals: nodes where substantial roads meet get a two-phase fixed-time plan
    const WT = [4, 3, 2, 1, 0.3, 0.2];
    const signal = new Uint8Array(n), sigCycle = new Float32Array(n), sigOff = new Float32Array(n), sigGA = new Float32Array(n), ephase = new Uint8Array(m), delay = new Float32Array(m);
    let nSig = 0;
    for (let v = 0; v < n; v++) {
      if (player[v] === 1) continue;
      const nbr = new Set(); let score = 0, hasLink = false;
      for (let k = outDeg[v]; k < outDeg[v + 1]; k++) { const e = outE[k]; nbr.add(to[e]); if (cls[e] === CLS.LINK) hasLink = true; }
      for (let k = inDeg[v]; k < inDeg[v + 1]; k++) nbr.add(from[inE[k]]);
      if (nbr.size < 3 || hasLink) continue;
      const seen = new Set();
      for (let k = outDeg[v]; k < outDeg[v + 1]; k++) { const e = outE[k]; if (!seen.has(to[e])) { seen.add(to[e]); score += WT[cls[e]]; } }
      for (let k = inDeg[v]; k < inDeg[v + 1]; k++) { const f = from[inE[k]]; if (!seen.has(f)) { seen.add(f); score += WT[cls[inE[k]]]; } }
      const dens = density(px[v], py[v]);
      if (!(score >= 5.2 || (dens > 0.62 && nbr.size >= 4))) continue;
      signal[v] = 1; nSig++;
      // approach groups by bearing relative to the strongest road
      let ref = -1, rw = -1; const apps = [];
      for (let k = inDeg[v]; k < inDeg[v + 1]; k++) { const e = inE[k]; const w = WT[cls[e]]; apps.push(e); if (w > rw) { rw = w; ref = e; } }
      const rb = bearing(px[v] - px[from[ref]], py[v] - py[from[ref]]);
      let w0 = 0, w1 = 0;
      for (const e of apps) {
        const b = bearing(px[v] - px[from[e]], py[v] - py[from[e]]);
        const d = Math.abs(angDiff(rb, b)), g = (d < 45 || d > 135) ? 0 : 1;
        ephase[e] = g; if (g === 0) w0 += WT[cls[e]] + 0.5; else w1 += WT[cls[e]] + 0.5;
      }
      const cyc = [60, 72, 84, 96][Math.floor(hash2(v, seed, 5) * 4) % 4];
      sigCycle[v] = cyc; sigOff[v] = hash2(v, seed, 6) * cyc;
      const share = w1 === 0 ? 0.5 : clamp(w0 / (w0 + w1), 0.38, 0.62);
      sigGA[v] = share * (cyc - 6);
    }
    const SIG_AMBER = 3;
    for (let e = 0; e < m; e++) {
      const v = to[e];
      if (signal[v]) { const g = ephase[e] === 0 ? sigGA[v] : sigCycle[v] - 6 - sigGA[v]; const red = sigCycle[v] - g; delay[e] = (red * red) / (2 * sigCycle[v]) * 0.9; }
      else delay[e] = 0;
    }

    // ---- buildings along streets
    const buildings = makeBuildings(seed, T, px, py, from, to, len, cls, bridge, rev, districts, districtIdx, inPark, density, C);

    const lats = new Float64Array(n), lons = new Float64Array(n);
    for (let i = 0; i < n; i++) { lats[i] = lat0 - py[i] / mPerLat; lons[i] = lon0 + px[i] / mPerLon; }
    const city = {
      version: 1, seed, cityName: nm.city, riverName: nm.river, bayName: nm.bay, w: W, h: H, lat0, lon0, mPerLat, mPerLon, center: C,
      terrain: { seed, w: W, h: H },
      n, x: Float64Array.from(px), y: Float64Array.from(py), lat: lats, lon: lons, nodeLayer: Uint8Array.from(player),
      signal, sigCycle, sigOff, sigGA, sigAmber: SIG_AMBER,
      m, from: Int32Array.from(from), to: Int32Array.from(to), len: Float64Array.from(len), cls: Uint8Array.from(cls), lanes: Uint8Array.from(lanes),
      speed: Float32Array.from(speed), ename: Uint16Array.from(name), bridge: Uint8Array.from(bridge), rev: Int32Array.from(rev), ephase, delay,
      names: nameTable,
      districts: districts.map((d) => ({ name: d.name, type: d.type, x: d.x, y: d.y, wt: d.wt, poly: Float32Array.from(d.poly) })),
      parks: parks.map((p) => ({ name: p.name, x: p.x, y: p.y, poly: Float32Array.from(p.poly) })),
      water: { sea: Float32Array.from(T.sea), river: Float32Array.from(T.river) },
      buildings,
      stats: { rawNodes, rawGiantFraction: giantRaw / rawNodes, nodes: n, edges: m, bridges: bridges.length, signals: nSig, buildings: buildings.n, ramps: ramps.length, ms: Date.now() - t0 },
    };
    return city;
  }

  /** Building footprints: lots placed on both sides of every street, rejected near other roads, water and parks. */
  function makeBuildings(seed, T, px, py, from, to, len, cls, bridge, rev, districts, districtIdx, inPark, density, C) {
    const rnd = mulberry32((seed ^ 0xBADC0DE) >>> 0);
    const CELL = 120, grid = new Map(), m = from.length;
    const segs = [];
    for (let e = 0; e < m; e++) if (rev[e] < 0 || e < rev[e]) segs.push(e);
    for (const e of segs) {
      const a = from[e], b = to[e];
      const x0 = Math.min(px[a], px[b]), x1 = Math.max(px[a], px[b]), y0 = Math.min(py[a], py[b]), y1 = Math.max(py[a], py[b]);
      for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
        const k = cx * 4096 + cy; let l = grid.get(k); if (!l) { l = []; grid.set(k, l); } l.push(e);
      }
    }
    const nearRoad = (x, y, skip, rad) => {
      const l = grid.get(Math.floor(x / CELL) * 4096 + Math.floor(y / CELL)); if (!l) return false;
      for (const e of l) { if (e === skip || e === rev[skip]) continue; const a = from[e], b = to[e]; if (segDist(x, y, px[a], py[a], px[b], py[b]) < HALFW[cls[e]] + rad) return true; }
      return false;
    };
    const bgrid = new Map();
    const crowded = (cx, cy, r) => {
      for (let gx = Math.floor((cx - 70) / 60); gx <= Math.floor((cx + 70) / 60); gx++) for (let gy = Math.floor((cy - 70) / 60); gy <= Math.floor((cy + 70) / 60); gy++) {
        const l = bgrid.get(gx * 4096 + gy); if (!l) continue;
        for (let i = 0; i < l.length; i += 3) if (Math.hypot(l[i] - cx, l[i + 1] - cy) < l[i + 2] + r) return true;
      }
      return false;
    };
    const out = [];
    for (const e of segs) {
      if (cls[e] === CLS.MOTORWAY || cls[e] === CLS.LINK || bridge[e]) continue;
      const a = from[e], b = to[e], L = len[e]; if (L < 30) continue;
      const ux = (px[b] - px[a]) / L, uy = (py[b] - py[a]) / L, hw = HALFW[cls[e]];
      const mdx = (px[a] + px[b]) / 2, mdy = (py[a] + py[b]) / 2, d = density(mdx, mdy), dt = districts[districtIdx(mdx, mdy)].type;
      for (let side = -1; side <= 1; side += 2) {
        let t = 8 + rnd() * 5;
        while (t < L - 10) {
          let wl, dp;
          if (dt === 'industrial') { wl = 28 + rnd() * 40; dp = 22 + rnd() * 22; }
          else if (dt === 'harbour') { wl = 22 + rnd() * 34; dp = 14 + rnd() * 16; }
          else if (d > 0.6) { wl = 16 + rnd() * 26; dp = 14 + rnd() * 14; }
          else if (d > 0.3) { wl = 13 + rnd() * 16; dp = 11 + rnd() * 9; }
          else { wl = 11 + rnd() * 9; dp = 9 + rnd() * 6; }
          if (t + wl > L - 8) break;
          const fillP = dt === 'downtown' ? 0.97 : dt === 'suburb' ? 0.72 : dt === 'industrial' ? 0.8 : 0.88;
          const gap = 0.6 + rnd() * (d > 0.6 ? 1.5 : 5);
          const ts = t; t += wl + gap;
          if (rnd() > fillP) continue;
          const set = 2.5 + rnd() * (d > 0.6 ? 1.5 : 5), off = side * (hw + set + dp / 2);
          const cx = px[a] + ux * (ts + wl / 2) - uy * off, cy = py[a] + uy * (ts + wl / 2) + ux * off;
          const hx = ux * wl / 2, hy = uy * wl / 2, qx = -uy * dp / 2, qy = ux * dp / 2;
          const c0x = cx - hx - qx, c0y = cy - hy - qy, c1x = cx + hx - qx, c1y = cy + hy - qy, c2x = cx + hx + qx, c2y = cy + hy + qy, c3x = cx - hx + qx, c3y = cy - hy + qy;
          if (T.isWater(cx, cy) || T.isWater(c0x, c0y) || T.isWater(c1x, c1y) || T.isWater(c2x, c2y) || T.isWater(c3x, c3y)) continue;
          if (inPark(cx, cy)) continue;
          if (nearRoad(cx, cy, e, 1.5) || nearRoad(c0x, c0y, e, 1.2) || nearRoad(c1x, c1y, e, 1.2) || nearRoad(c2x, c2y, e, 1.2) || nearRoad(c3x, c3y, e, 1.2)) continue;
          const rad = Math.min(wl, dp) * 0.5;
          if (crowded(cx, cy, rad)) continue;
          const k = Math.floor(cx / 60) * 4096 + Math.floor(cy / 60); let l = bgrid.get(k); if (!l) { l = []; bgrid.set(k, l); } l.push(cx, cy, rad);
          let h, ty;
          if (dt === 'downtown') { const near = Math.exp(-(((cx - C.x) ** 2 + (cy - C.y) ** 2) / (2 * 650 * 650))); h = 12 + 80 * Math.pow(rnd(), 2.2) * (0.35 + 0.65 * near); ty = rnd() < 0.8 ? 1 : 3; }
          else if (dt === 'industrial') { h = 7 + rnd() * 9; ty = 2; }
          else if (dt === 'harbour') { h = 6 + rnd() * 9; ty = rnd() < 0.6 ? 2 : 1; }
          else if (d > 0.45) { h = 9 + rnd() * 22 * rnd(); ty = rnd() < 0.5 ? 1 : 0; }
          else { h = 4.5 + rnd() * 6; ty = rnd() < 0.06 ? 3 : 0; }
          out.push([cy, cx, Math.round(h), ty, c0x, c0y, c1x, c1y, c2x, c2y, c3x, c3y]);
          if (out.length > 70000) break;
        }
      }
    }
    out.sort((p, q) => p[0] - q[0]);
    const n = out.length, pts = new Float32Array(n * 8), h = new Uint8Array(n), t = new Uint8Array(n);
    for (let i = 0; i < n; i++) { const o = out[i]; h[i] = Math.min(255, o[2]); t[i] = o[3]; for (let k = 0; k < 8; k++) pts[i * 8 + k] = o[4 + k]; }
    return { n, pts, h, t };
  }

  return { generate, makeTerrain, scc, CLS, CLS_NAME, SPEED, LANES, HALFW };
});
