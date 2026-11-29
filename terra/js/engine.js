/* TERRA - engine.js : the planet generator. Pure and deterministic: the same seed + parameters give byte-identical output.
 *
 * This file is a UMD module. It works in Node (the tests import it), on the page, and inside a Web Worker: the page builds the
 * worker from `Terra.createEngine.toString()`, so everything below lives inside ONE self-contained factory function (no outer references).
 *
 * Pipeline (each stage caches its output, so a slider only re-runs the stages downstream of it):
 *   A  tectonics   seed, plates, quality        Voronoi plates (noisy Dijkstra) + Euler poles -> boundaries -> crust + uplift -> raw elevation
 *   B  surface     + sea, age                   sea level by ocean-cover quantile -> stream-power erosion -> priority-flood lakes
 *   C  climate     + tilt, temp                 monthly temperature (insolation + lapse + maritime) and moisture advected along Hadley-cell winds
 *   D  world       + moist                      runoff -> river network (flow accumulation), terminal lakes, biomes (Whittaker), river ribbons
 *
 * Units: elevation in metres relative to sea level, temperature in deg C, rainfall in mm, discharge in m3/s, angles in radians.
 * Axes: y is up (the rotation axis), x/z span the equator.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Terra = root.Terra || {}; Object.assign(root.Terra, factory()); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function createTerraEngine() {
    'use strict';
    const PI = Math.PI, TAU = PI * 2, D2R = PI / 180, R_KM = 6371, EPS = 1e-3;
    const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
    const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
    const bell = (x, w) => Math.exp(-(x * x) / (w * w));
    const LEVELS = [5, 6, 7]; // icosphere subdivisions -> 10,242 / 40,962 / 163,842 cells
    const DEFAULTS = { seed: 'aurelia', quality: 1, plates: 12, sea: 0.7, age: 0.5, temp: 0, moist: 0, tilt: 23.5 };
    const RANGES = { quality: [0, 2], plates: [4, 40], sea: [0.3, 0.95], age: [0, 1], temp: [-12, 12], moist: [-1, 1], tilt: [0, 45] };

    /* ================================================== biomes ================================================== */
    const B = { DEEP: 0, SHALLOW: 1, SEAICE: 2, ICE: 3, TUNDRA: 4, TAIGA: 5, STEPPE: 6, GRASS: 7, FOREST: 8, TEMPRAIN: 9, MEDI: 10, DESERT: 11, SAVANNA: 12, TROPSEASON: 13, RAINFOREST: 14, ALPINE: 15, WETLAND: 16, LAKE: 17 };
    const BIOME_NAMES = ['Deep ocean', 'Shallow sea', 'Sea ice', 'Ice sheet', 'Tundra', 'Taiga', 'Cold steppe', 'Grassland', 'Temperate forest', 'Temperate rainforest', 'Mediterranean scrub', 'Desert', 'Savanna', 'Tropical seasonal forest', 'Tropical rainforest', 'Alpine', 'Wetland', 'Lake'];
    // [natural colour, map colour] as sRGB hex
    const BIOME_COLORS = [
      ['#06223f', '#16365c'], ['#0d4a73', '#2a6a93'], ['#dce9f2', '#e8f2fa'], ['#f2f6f9', '#ffffff'], ['#8c8b72', '#a6a98a'], ['#2b5a3a', '#3f6a55'], ['#a09468', '#c0b585'],
      ['#7e9c42', '#a9bc58'], ['#2f6b34', '#4f8a43'], ['#1f5c42', '#2f7a62'], ['#9a8a4c', '#c4a95a'], ['#c99a5a', '#e8c27a'], ['#a8a043', '#d6c050'], ['#46801f', '#6aa338'], ['#146628', '#1f8a3a'],
      ['#7e7a72', '#9a958c'], ['#4b6b52', '#5d9a8a'], ['#1b5f8e', '#2d7fb8'],
    ];
    /** Whittaker-style classification of a LAND point by mean annual temperature (C) and rainfall (mm). Pure in (T, P): the page builds a lookup texture from it. */
    function classifyTP(T, P) {
      if (T < -10) return B.ICE;
      if (T < -1) return B.TUNDRA;
      if (T < 4) return P < 250 ? B.STEPPE : B.TAIGA;
      if (T < 14) return P < 250 ? B.STEPPE : P < 550 ? B.GRASS : P < 1700 || T < 7 ? B.FOREST : B.TEMPRAIN;
      if (T < 21) return P < 250 ? B.DESERT : P < 850 ? (P < 450 && T < 17 ? B.GRASS : B.MEDI) : P < 2000 ? B.FOREST : B.TROPSEASON;
      return P < 300 ? B.DESERT : P < 1000 ? B.SAVANNA : P < 2100 ? B.TROPSEASON : B.RAINFOREST;
    }
    /** Full land classification: Whittaker plus altitude (alpine, glacier) and wetness. */
    function classifyLand(T, P, elev, wet) {
      let b = classifyTP(T, P);
      if (b !== B.ICE && elev > 3300) b = B.ALPINE;
      else if (b === B.TUNDRA && elev > 1500) b = B.ALPINE;
      else if (wet > 0.55 && elev < 400 && P > 500 && T > -2 && b !== B.ICE) b = B.WETLAND;
      return b;
    }
    const LUT_T = [-40, 40], LUT_P = 4000, LUT_W = 96;
    /** 96x96 table indexed [pRow][tCol]: rows by sqrt(P/4000), columns by temperature. */
    function biomeLUT() {
      const t = new Uint8Array(LUT_W * LUT_W);
      for (let r = 0; r < LUT_W; r++) { const f = (r + 0.5) / LUT_W, P = f * f * LUT_P; for (let c = 0; c < LUT_W; c++) t[r * LUT_W + c] = classifyTP(LUT_T[0] + ((c + 0.5) / LUT_W) * (LUT_T[1] - LUT_T[0]), P); }
      return { w: LUT_W, table: t, tRange: LUT_T, pMax: LUT_P };
    }

    /* ================================================== randomness + noise ================================================== */
    function hashStr(s) { s = String(s); let h = 1779033703 ^ s.length; for (let i = 0; i < s.length; i++) { h = Math.imul(h ^ s.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); } h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return (h ^ (h >>> 16)) >>> 0; }
    function mulberry(a) { return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

    const GR = [1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1];
    /** Seeded 3D gradient noise (Perlin's improved noise), range about [-1, 1]. */
    function makeNoise(seed) {
      const rng = mulberry(seed), p = new Uint8Array(512), perm = new Uint8Array(256);
      for (let i = 0; i < 256; i++) perm[i] = i;
      for (let i = 255; i > 0; i--) { const j = Math.floor(rng() * (i + 1)), t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
      for (let i = 0; i < 512; i++) p[i] = perm[i & 255];
      const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10), lerp = (t, a, b) => a + t * (b - a);
      const g = (h, x, y, z) => { const i = (h % 12) * 3; return GR[i] * x + GR[i + 1] * y + GR[i + 2] * z; };
      function noise(x, y, z) {
        let X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z); x -= X; y -= Y; z -= Z; X &= 255; Y &= 255; Z &= 255;
        const u = fade(x), v = fade(y), w = fade(z), A = p[X] + Y, AA = p[A] + Z, AB = p[A + 1] + Z, Bq = p[X + 1] + Y, BA = p[Bq] + Z, BB = p[Bq + 1] + Z;
        return lerp(w, lerp(v, lerp(u, g(p[AA], x, y, z), g(p[BA], x - 1, y, z)), lerp(u, g(p[AB], x, y - 1, z), g(p[BB], x - 1, y - 1, z))),
          lerp(v, lerp(u, g(p[AA + 1], x, y, z - 1), g(p[BA + 1], x - 1, y, z - 1)), lerp(u, g(p[AB + 1], x, y - 1, z - 1), g(p[BB + 1], x - 1, y - 1, z - 1))));
      }
      function fbm(x, y, z, oct) { let a = 1, f = 1, s = 0, n = 0; for (let i = 0; i < oct; i++) { s += a * noise(x * f, y * f, z * f); n += a; a *= 0.5; f *= 2.03; } return s / n; }
      function ridged(x, y, z, oct) { let a = 1, f = 1, s = 0, n = 0; for (let i = 0; i < oct; i++) { let r = 1 - Math.abs(noise(x * f, y * f, z * f)); r *= r; s += a * r; n += a; a *= 0.5; f *= 2.1; } return s / n; }
      return { noise, fbm, ridged };
    }

    /** Binary min-heap of (key, integer value) pairs on typed arrays. */
    function makeHeap(cap) {
      let n = 0, keys = new Float64Array(cap || 1024), vals = new Int32Array(cap || 1024);
      const h = {
        key: 0, get size() { return n; }, clear() { n = 0; },
        push(k, v) {
          if (n === keys.length) { const nk = new Float64Array(n * 2), nv = new Int32Array(n * 2); nk.set(keys); nv.set(vals); keys = nk; vals = nv; }
          let i = n++;
          while (i > 0) { const p = (i - 1) >> 1; if (keys[p] <= k) break; keys[i] = keys[p]; vals[i] = vals[p]; i = p; }
          keys[i] = k; vals[i] = v;
        },
        pop() {
          const top = vals[0]; h.key = keys[0]; n--;
          if (n > 0) {
            const k = keys[n], v = vals[n]; let i = 0;
            for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && keys[c + 1] < keys[c]) c++; if (keys[c] >= k) break; keys[i] = keys[c]; vals[i] = vals[c]; i = c; }
            keys[i] = k; vals[i] = v;
          }
          return top;
        },
      };
      return h;
    }

    /* ================================================== the sphere mesh ================================================== */
    const meshCache = new Map();
    /** Icosphere with neighbour tables: every cell has 5 or 6 neighbours (nb is N*6, -1 padded). Cached per quality level. */
    function buildMesh(quality) {
      const level = LEVELS[clamp(quality | 0, 0, 2)];
      if (meshCache.has(level)) return meshCache.get(level);
      const N = 10 * Math.pow(4, level) + 2, t = (1 + Math.sqrt(5)) / 2;
      const P = new Float64Array(3 * N);
      const base = [-1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, 0, 0, -1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, t, 0, -1, t, 0, 1, -t, 0, -1, -t, 0, 1];
      let nv = 12;
      for (let i = 0; i < 12; i++) { const x = base[3 * i], y = base[3 * i + 1], z = base[3 * i + 2], l = Math.hypot(x, y, z); P[3 * i] = x / l; P[3 * i + 1] = y / l; P[3 * i + 2] = z / l; }
      let F = Int32Array.from([0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1]);
      for (let l = 0; l < level; l++) {
        const mid = new Map(), nf = new Int32Array(F.length * 4);
        const getMid = (a, b) => {
          const key = a < b ? a * N + b : b * N + a; let m = mid.get(key);
          if (m === undefined) { m = nv++; const x = P[3 * a] + P[3 * b], y = P[3 * a + 1] + P[3 * b + 1], z = P[3 * a + 2] + P[3 * b + 2], ln = Math.hypot(x, y, z); P[3 * m] = x / ln; P[3 * m + 1] = y / ln; P[3 * m + 2] = z / ln; mid.set(key, m); }
          return m;
        };
        let o = 0;
        for (let f = 0; f < F.length; f += 3) {
          const a = F[f], b = F[f + 1], c = F[f + 2], ab = getMid(a, b), bc = getMid(b, c), ca = getMid(c, a);
          nf[o++] = a; nf[o++] = ab; nf[o++] = ca; nf[o++] = b; nf[o++] = bc; nf[o++] = ab; nf[o++] = c; nf[o++] = ca; nf[o++] = bc; nf[o++] = ab; nf[o++] = bc; nf[o++] = ca;
        }
        F = nf;
      }
      const pos = new Float32Array(3 * N), tri = Uint32Array.from(F);
      for (let i = 0; i < 3 * N; i++) pos[i] = P[i];
      const nb = new Int32Array(N * 6).fill(-1), deg = new Uint8Array(N);
      const link = (a, b) => { const o = a * 6; for (let k = 0; k < deg[a]; k++) if (nb[o + k] === b) return; nb[o + deg[a]++] = b; };
      const area = new Float64Array(N);
      for (let f = 0; f < tri.length; f += 3) {
        const a = tri[f], b = tri[f + 1], c = tri[f + 2];
        link(a, b); link(b, a); link(b, c); link(c, b); link(c, a); link(a, c);
        const ax = pos[3 * a], ay = pos[3 * a + 1], az = pos[3 * a + 2], ux = pos[3 * b] - ax, uy = pos[3 * b + 1] - ay, uz = pos[3 * b + 2] - az, vx = pos[3 * c] - ax, vy = pos[3 * c + 1] - ay, vz = pos[3 * c + 2] - az;
        const ar = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 3; area[a] += ar; area[b] += ar; area[c] += ar;
      }
      let tot = 0; for (let i = 0; i < N; i++) tot += area[i]; for (let i = 0; i < N; i++) area[i] *= 4 * PI / tot; // steradians, sums to 4 pi
      const nd = new Float32Array(N * 6), lat = new Float32Array(N), lon = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2]; lat[i] = Math.asin(clamp(y, -1, 1)); lon[i] = Math.atan2(-z, x); // east-positive: seen from outside with north up, longitude grows to the right
        for (let k = 0; k < deg[i]; k++) { const j = nb[i * 6 + k]; nd[i * 6 + k] = Math.acos(clamp(x * pos[3 * j] + y * pos[3 * j + 1] + z * pos[3 * j + 2], -1, 1)); }
      }
      const mesh = { N, level, pos, tri, nb, deg, nd, area, lat, lon, spacing: Math.sqrt((4 * PI) / N) * 1.05 };
      /** nearest cell to a direction, by greedy walk from a hint (brute force without one) */
      mesh.locate = (x, y, z, hint) => {
        let c = hint | 0, best;
        if (hint === undefined || hint < 0) { best = -2; for (let i = 0; i < N; i++) { const d = pos[3 * i] * x + pos[3 * i + 1] * y + pos[3 * i + 2] * z; if (d > best) { best = d; c = i; } } return c; }
        best = pos[3 * c] * x + pos[3 * c + 1] * y + pos[3 * c + 2] * z;
        for (let guard = 0; guard < 4096; guard++) {
          let nc = c;
          for (let k = 0; k < deg[c]; k++) { const j = nb[c * 6 + k], d = pos[3 * j] * x + pos[3 * j + 1] * y + pos[3 * j + 2] * z; if (d > best) { best = d; nc = j; } }
          if (nc === c) break; c = nc;
        }
        return c;
      };
      meshCache.set(level, mesh);
      return mesh;
    }

    /* ================================================== parameters ================================================== */
    function normParams(p) {
      const o = {}; p = p || {};
      o.seed = p.seed === undefined || p.seed === '' ? DEFAULTS.seed : String(p.seed).slice(0, 48);
      for (const k of Object.keys(RANGES)) { const v = p[k] === undefined ? DEFAULTS[k] : +p[k]; o[k] = clamp(Number.isFinite(v) ? v : DEFAULTS[k], RANGES[k][0], RANGES[k][1]); }
      o.quality = Math.round(o.quality); o.plates = Math.round(o.plates);
      return o;
    }
    const num = (v) => Math.round(v * 1000) / 1000;

    /* ================================================== stage A: plate tectonics ================================================== */
    function stageA(mesh, P, prog) {
      const { N, pos, nb, deg, nd } = mesh, seedN = hashStr(P.seed), rng = mulberry(seedN ^ 0x5bd1e995), nz = makeNoise(seedN), nP = P.plates;
      prog(0.0, 'Casting plates');
      // plate seed points: best-candidate sampling keeps them spread out but irregular
      const sp = [];
      for (let i = 0; i < nP; i++) {
        let best = null, bestScore = -9;
        for (let t = 0, tries = i === 0 ? 1 : 12; t < tries; t++) {
          const z = rng() * 2 - 1, a = rng() * TAU, r = Math.sqrt(1 - z * z), c = [r * Math.cos(a), z, r * Math.sin(a)];
          let mx = -2; for (const s of sp) mx = Math.max(mx, s[0] * c[0] + s[1] * c[1] + s[2] * c[2]);
          if (-mx > bestScore) { bestScore = -mx; best = c; }
        }
        sp.push(best);
      }
      const weight = sp.map(() => 0.6 + 1.0 * rng());
      const wv = new Float32Array(N);
      for (let i = 0; i < N; i++) { const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2]; wv[i] = 0.4 + 1.2 * clamp(0.5 + 1.1 * (0.55 * nz.noise(x * 2.6 + 9, y * 2.6, z * 2.6) + 0.3 * nz.noise(x * 6.5 + 3, y * 6.5, z * 6.5) + 0.15 * nz.noise(x * 15, y * 15 + 4, z * 15)), 0, 1); }
      const plate = new Int16Array(N).fill(-1), dist = new Float64Array(N).fill(Infinity), heap = makeHeap(N * 2);
      for (let i = 0; i < nP; i++) { const c = mesh.locate(sp[i][0], sp[i][1], sp[i][2]); plate[c] = i; dist[c] = 0; heap.push(0, c); }
      while (heap.size) {
        const c = heap.pop(), k = heap.key; if (k > dist[c]) continue;
        const pc = plate[c], wc = weight[pc];
        for (let j = 0; j < deg[c]; j++) { const w = nb[c * 6 + j], nk = k + (nd[c * 6 + j] * 0.5 * (wv[c] + wv[w])) / wc; if (nk < dist[w]) { dist[w] = nk; plate[w] = pc; heap.push(nk, w); } }
      }
      prog(0.1, 'Spinning Euler poles');
      const area = new Float64Array(nP); for (let i = 0; i < N; i++) area[plate[i]] += mesh.area[i];
      // crust: continental plates are chosen at random until they cover about 42% of the sphere
      const adj = Array.from({ length: nP }, () => new Set());
      for (let i = 0; i < N; i++) for (let k = 0; k < deg[i]; k++) { const j = nb[i * 6 + k]; if (plate[j] !== plate[i]) adj[plate[i]].add(plate[j]); }
      // crust: continental plates are picked at random until they cover about 42% of the sphere; neighbours of a continent are usually passed over so land comes in separate masses
      const order = sp.map((_, i) => i).sort((a, b) => rng() - rng()), crust = new Uint8Array(nP); let cum = 0;
      for (let pass = 0; pass < 2 && cum < 4 * PI * 0.42; pass++) for (const i of order) {
        if (cum >= 4 * PI * 0.42) break; if (crust[i]) continue;
        let touching = false; for (const j of adj[i]) if (crust[j]) touching = true;
        if (pass === 0 && touching && rng() < 0.75) continue;
        crust[i] = 1; cum += area[i];
      }
      if (crust.every((x) => x)) crust[order[order.length - 1]] = 0;
      const axis = [], omega = new Float64Array(nP), dens = new Float64Array(nP);
      for (let i = 0; i < nP; i++) { const z = rng() * 2 - 1, a = rng() * TAU, r = Math.sqrt(1 - z * z); axis.push([r * Math.cos(a), z, r * Math.sin(a)]); omega[i] = (0.3 + 0.7 * rng()) * (crust[i] ? 0.7 : 1); dens[i] = rng(); }
      const vel = (pl, x, y, z, out) => { const a = axis[pl], w = omega[pl]; out[0] = w * (a[1] * z - a[2] * y); out[1] = w * (a[2] * x - a[0] * z); out[2] = w * (a[0] * y - a[1] * x); };
      // boundary cells and their relative motion
      const conv = new Float32Array(N), bnd = new Uint8Array(N), other = new Int16Array(N).fill(-1), va = [0, 0, 0], vb = [0, 0, 0];
      for (let i = 0; i < N; i++) {
        const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2]; let sum = 0, n = 0, shear = 0, strongest = 0;
        for (let k = 0; k < deg[i]; k++) {
          const j = nb[i * 6 + k]; if (plate[j] === plate[i]) continue;
          let tx = pos[3 * j] - x, ty = pos[3 * j + 1] - y, tz = pos[3 * j + 2] - z; const d = tx * x + ty * y + tz * z; tx -= d * x; ty -= d * y; tz -= d * z; const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
          vel(plate[i], x, y, z, va); vel(plate[j], pos[3 * j], pos[3 * j + 1], pos[3 * j + 2], vb);
          const rx = va[0] - vb[0], ry = va[1] - vb[1], rz = va[2] - vb[2], cv = rx * tx + ry * ty + rz * tz;
          sum += cv; n++; shear += Math.abs(rx * (ty * z - tz * y) + ry * (tz * x - tx * z) + rz * (tx * y - ty * x));
          if (Math.abs(cv) >= strongest) { strongest = Math.abs(cv); other[i] = plate[j]; }
        }
        if (n) { conv[i] = sum / n; bnd[i] = 3; }
      }
      // smooth the convergence rate along each boundary so the type changes gradually rather than cell by cell
      for (let pass = 0; pass < 3; pass++) {
        const cn = Float32Array.from(conv);
        for (let i = 0; i < N; i++) { if (!bnd[i]) continue; let s = conv[i], n = 1; for (let k = 0; k < deg[i]; k++) { const j = nb[i * 6 + k]; if (bnd[j] && (plate[j] === plate[i] || other[j] === plate[i] || other[i] === plate[j])) { s += conv[j]; n++; } } cn[i] = s / n; }
        conv.set(cn);
      }
      for (let i = 0; i < N; i++) if (bnd[i]) { const c = conv[i]; bnd[i] = c > 0.16 ? 1 : c < -0.16 ? 2 : 3; }
      prog(0.2, 'Raising mountains');
      // distance to the nearest boundary cell (remembering which one) and signed distance to the continental/oceanic interface
      const dB = new Float64Array(N).fill(Infinity), srcB = new Int32Array(N).fill(-1), dI = new Float64Array(N).fill(Infinity); // doubles: a float32 distance would make popped heap keys look stale
      heap.clear();
      for (let i = 0; i < N; i++) if (bnd[i]) { dB[i] = 0; srcB[i] = i; heap.push(0, i); }
      while (heap.size) { const c = heap.pop(), k = heap.key; if (k > dB[c]) continue; for (let j = 0; j < deg[c]; j++) { const w = nb[c * 6 + j], nk = k + nd[c * 6 + j]; if (nk < dB[w]) { dB[w] = nk; srcB[w] = srcB[c]; heap.push(nk, w); } } }
      heap.clear();
      for (let i = 0; i < N; i++) for (let k = 0; k < deg[i]; k++) { const j = nb[i * 6 + k]; if (crust[plate[i]] !== crust[plate[j]]) { dI[i] = 0; heap.push(0, i); break; } }
      while (heap.size) { const c = heap.pop(), k = heap.key; if (k > dI[c]) continue; for (let j = 0; j < deg[c]; j++) { const w = nb[c * 6 + j], nk = k + nd[c * 6 + j]; if (nk < dI[w]) { dI[w] = nk; heap.push(nk, w); } } }
      // hotspot island chains
      const hot = [];
      for (let h = 0; h < 6; h++) {
        const z = rng() * 2 - 1, a = rng() * TAU, r = Math.sqrt(1 - z * z), c = [r * Math.cos(a), z, r * Math.sin(a)], pl = plate[mesh.locate(c[0], c[1], c[2])], v = [0, 0, 0]; vel(pl, c[0], c[1], c[2], v);
        const vl = Math.hypot(v[0], v[1], v[2]) || 1, big = 3600 + 1400 * rng();
        for (let j = 0; j < 5; j++) { const q = [c[0] - (v[0] / vl) * j * 0.05, c[1] - (v[1] / vl) * j * 0.05, c[2] - (v[2] / vl) * j * 0.05], ql = Math.hypot(q[0], q[1], q[2]); hot.push([q[0] / ql, q[1] / ql, q[2] / ql, big * (1 - 0.2 * j) * (0.75 + 0.5 * rng())]); }
      }
      prog(0.3, 'Raising mountains');
      const E = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2], mp = plate[i], s = srcB[i], sPlate = plate[s], wd = 1 + 0.5 * nz.noise(x * 3.1 + 2, y * 3.1, z * 3.1) + 0.012 * nz.noise(x * 9, y * 9, z * 9) / 0.05;
        const opp = mp === sPlate ? other[s] : sPlate, cm = crust[mp], co = opp >= 0 ? crust[opp] : cm, ty = bnd[s], c = conv[s], d = Math.max(0, dB[i] * wd + 0.02 * nz.noise(x * 7 + 5, y * 7, z * 7)), cs = clamp(Math.abs(c) / 0.8, 0.4, 1.5);
        const wx = x + 0.3 * nz.noise(x * 1.4 + 3.1, y * 1.4, z * 1.4), wy = y + 0.3 * nz.noise(x * 1.4, y * 1.4 + 5.2, z * 1.4), wz = z + 0.3 * nz.noise(x * 1.4, y * 1.4, z * 1.4 + 7.7);
        const sd = (dI[i] * (0.75 + 0.5 * nz.noise(x * 3.7, y * 3.7 + 8, z * 3.7)) + 0.03 * nz.noise(x * 6 + 1, y * 6, z * 6) - 0.015) * (cm ? 1 : -1);
        // crust: oceanic floor, continental slope, shelf and plain, with a ragged margin
        let e = sd >= 0 ? -250 + 1050 * smooth(0, 0.2, sd) : -4300 + 4050 * smooth(-0.085, 0, sd);
        if (!cm) e += 450 * nz.fbm(x * 3 + 1, y * 3, z * 3, 3);
        // tectonic uplift by boundary type and the crust on each side
        let et = 0;
        if (ty === 1) {
          if (cm && co) et = 6400 * cs * bell(d, 0.17) + 1300 * cs * bell(d, 0.45);
          else if (cm) et = 4900 * cs * bell(d - 0.07, 0.1) + 900 * bell(d, 0.3);
          else if (co) et = -3300 * cs * bell(d, 0.035) + 250 * bell(d - 0.08, 0.05);
          else if (dens[mp] > dens[opp]) et = -3000 * cs * bell(d, 0.035);
          else et = 5200 * cs * bell(d - 0.05, 0.045) * (0.25 + 1.1 * smooth(-0.2, 0.35, nz.noise(x * 9, y * 9 + 2, z * 9)));
        } else if (ty === 2) { et = cm ? -650 * bell(d, 0.03) + 500 * bell(d - 0.08, 0.05) : 2100 * bell(d, 0.1) * (0.6 + 0.4 * cs); }
        else if (ty === 3) et = 320 * bell(d, 0.06) * (0.5 + 0.5 * nz.noise(x * 8, y * 8, z * 8));
        const big = nz.fbm(wx * 0.9, wy * 0.9, wz * 0.9, 3), low = nz.fbm(wx * 2.4, wy * 2.4, wz * 2.4, 5), rid = nz.ridged(wx * 5.5, wy * 5.5, wz * 5.5, 4), det = nz.fbm(x * 16, y * 16, z * 16, 3);
        e += et + big * (cm ? 380 : 150) + low * (cm ? 260 : 140) + rid * clamp(et, 0, 7000) * 0.7 + det * (cm ? 80 : 30) * (1 + Math.max(et, 0) / 2500);
        for (const h of hot) { const dt = x * h[0] + y * h[1] + z * h[2]; if (dt > 0.985) e += h[3] * Math.exp(-Math.pow(Math.acos(Math.min(1, dt)) / 0.024, 2)); }
        E[i] = Math.min(e, 9400);
      }
      const info = [];
      for (let i = 0; i < nP; i++) {
        const c = sp[i], v = [0, 0, 0]; vel(i, c[0], c[1], c[2], v);
        info.push({ id: i, continental: !!crust[i], area: num(area[i] / (4 * PI)), axis: axis[i].map(num), omega: num(omega[i]), center: c.map(num), velocity: v.map(num) });
      }
      return { plate, crust, plates: info, bnd, bd: Float32Array.from(dB), conv, E };
    }

    /* ================================================== flood-fill hydrology ================================================== */
    /** Priority-flood with epsilon (Barnes): fills every land depression so water can always reach the sea. Cells popped in ascending filled height. */
    function flood(mesh, h, filled, order) {
      const { N, nb, deg } = mesh, closed = new Uint8Array(N), heap = makeHeap(N >> 1); let cnt = 0;
      for (let i = 0; i < N; i++) if (h[i] <= 0) { filled[i] = h[i]; closed[i] = 1; }
      for (let i = 0; i < N; i++) if (h[i] <= 0) for (let k = 0; k < deg[i]; k++) if (h[nb[i * 6 + k]] > 0) { heap.push(h[i], i); break; }
      while (heap.size) {
        const c = heap.pop(); order[cnt++] = c; const fc = filled[c];
        for (let k = 0; k < deg[c]; k++) { const w = nb[c * 6 + k]; if (closed[w]) continue; closed[w] = 1; const f = h[w] > fc + EPS ? h[w] : fc + EPS; filled[w] = f; heap.push(f, w); }
      }
      for (let i = 0; i < N; i++) if (!closed[i]) { filled[i] = h[i]; closed[i] = 1; }  // landlocked world with no sea: leave alone
      return cnt;
    }
    /** Steepest-descent receiver on the filled surface (-1 for sea cells). */
    function receivers(mesh, filled, h, rcv) {
      const { N, nb, deg, nd } = mesh;
      for (let i = 0; i < N; i++) {
        rcv[i] = -1; if (h[i] <= 0) continue;
        let best = -1, bs = 0; const f = filled[i];
        for (let k = 0; k < deg[i]; k++) { const j = nb[i * 6 + k], s = (f - filled[j]) / nd[i * 6 + k]; if (s > bs) { bs = s; best = j; } }
        rcv[i] = best;
      }
    }

    /* ================================================== stage B: sea level, erosion, lakes ================================================== */
    function stageB(mesh, A, P, prog) {
      const { N, pos, nb, deg, nd, area } = mesh, nz = makeNoise(hashStr(P.seed) ^ 0x7f4a7c15);
      prog(0.0, 'Filling the oceans');
      const sorted = Float32Array.from(A.E).sort(), sea = sorted[Math.min(N - 1, Math.floor(P.sea * N))];
      const h = new Float64Array(N); for (let i = 0; i < N; i++) h[i] = A.E[i] - sea;
      const iters = Math.round(P.age * 16), filled = new Float64Array(N), order = new Int32Array(N), rcv = new Int32Array(N), acc = new Float64Array(N), hn = new Float64Array(N);
      const cellSr = (4 * PI) / N, Kdt = 0.05;
      for (let it = 0; it < iters; it++) {
        prog(0.05 + 0.75 * (it / Math.max(1, iters)), 'Eroding the land');
        const cnt = flood(mesh, h, filled, order); receivers(mesh, filled, h, rcv);
        acc.fill(0); for (let i = 0; i < N; i++) if (h[i] > 0) acc[i] = area[i];
        for (let q = cnt - 1; q >= 0; q--) { const v = order[q]; if (h[v] > 0 && rcv[v] >= 0) acc[rcv[v]] += acc[v]; }
        for (let q = 0; q < cnt; q++) { // receivers come first, so the implicit stream-power update is stable for any step
          const v = order[q]; if (h[v] <= 0) continue; const r = rcv[v]; if (r < 0) continue;
          let k = -1; for (let j = 0; j < deg[v]; j++) if (nb[v * 6 + j] === r) { k = j; break; }
          const c = (Kdt * Math.sqrt(acc[v])) / nd[v * 6 + k]; // dimensionless: K * A^0.5 * dt / dx
          if (h[r] < h[v]) { const nh = (h[v] + c * h[r]) / (1 + c); h[v] = nh < 0.5 ? 0.5 : nh; }
        }
        // hillslope diffusion softens ridges; land only, and never pulls a coast below sea level
        hn.set(h);
        for (let v = 0; v < N; v++) { if (h[v] <= 0) continue; let s = 0; for (let k = 0; k < deg[v]; k++) s += h[nb[v * 6 + k]]; const nh = h[v] + 0.12 * (s / deg[v] - h[v]); hn[v] = nh < 0.5 ? 0.5 : nh; }
        for (let v = 0; v < N; v++) if (h[v] > 0) h[v] = hn[v];
      }
      // fine relief that survives erosion, scaled by how rugged the land is
      for (let i = 0; i < N; i++) if (h[i] > 0) { const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2]; h[i] += (nz.fbm(x * 22, y * 22, z * 22, 3) * 52 + nz.fbm(x * 7 + 3, y * 7, z * 7, 2) * 70) * (0.4 + Math.min(h[i], 3000) / 1500); if (h[i] < 0.5) h[i] = 0.5; }
      prog(0.85, 'Settling the lakes');
      const cnt = flood(mesh, h, filled, order);
      // lakes: the deepest depressions that hold water; smaller ones are filled in
      const depth = new Float32Array(N); let landN = 0;
      for (let i = 0; i < N; i++) if (h[i] > 0) { landN++; depth[i] = Math.max(0, filled[i] - h[i]); }
      const ds = []; for (let i = 0; i < N; i++) if (depth[i] > 4) ds.push(depth[i]); ds.sort((a, b) => a - b);
      const cap = Math.floor(landN * 0.022), thr = Math.max(9, ds.length > cap ? ds[ds.length - cap - 1] : 0), lake = new Float32Array(N);
      for (let i = 0; i < N; i++) if (depth[i] > thr) lake[i] = depth[i]; else if (h[i] > 0) h[i] = filled[i];
      // drop isolated single-cell ponds
      for (let i = 0; i < N; i++) if (lake[i] > 0) { let any = false; for (let k = 0; k < deg[i]; k++) if (lake[nb[i * 6 + k]] > 0) { any = true; break; } if (!any) { lake[i] = 0; h[i] = filled[i]; } }
      receivers(mesh, filled, h, rcv);
      const elev = new Float32Array(N); for (let i = 0; i < N; i++) elev[i] = h[i];
      return { sea, elev, lake, filled: Float32Array.from(filled), order: order.slice(0, cnt), rcv };
    }

    /* ================================================== stage C: climate ================================================== */
    const qs = (T) => Math.exp(0.05 * (T - 28)); // saturation humidity relative to a 28 C ocean
    const pet = (T) => (T > 0 ? 140 + 38 * T : 140 * Math.exp(0.1 * T)); // mm / year
    function insolation(phi, dec) {
      const a = -Math.tan(phi) * Math.tan(dec), h0 = a >= 1 ? 0 : a <= -1 ? PI : Math.acos(a);
      return (h0 * Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.sin(h0)) / PI;
    }
    const decl = (tilt, t) => -tilt * Math.cos((TAU * t) / 12); // t in months from 1 Jan, mid-January = most southern sun
    const sinPow = (phi, n) => Math.pow(Math.abs(Math.sin(phi)), n);

    /** Climate from an elevation field (also used on synthetic terrain by the tests). */
    function stageC(mesh, elev, P, prog) {
      const { N, pos, nb, deg, lat } = mesh, tilt = P.tilt * D2R, s0 = 3 * mesh.spacing;
      prog(0.0, 'Reading the coastline');
      const ocean = new Uint8Array(N); for (let i = 0; i < N; i++) ocean[i] = elev[i] <= 0 ? 1 : 0;
      // local frame for the wind
      const ex = new Float32Array(N), ez = new Float32Array(N), nx = new Float32Array(N), ny = new Float32Array(N), nzv = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2], l = Math.hypot(z, x);
        if (l < 1e-6) { ex[i] = 1; ez[i] = 0; } else { ex[i] = z / l; ez[i] = -x / l; }
        const nxx = -y * x, nyy = 1 - y * y, nzz = -y * z, nl = Math.hypot(nxx, nyy, nzz) || 1; nx[i] = nxx / nl; ny[i] = nyy / nl; nzv[i] = nzz / nl;
      }
      const wind = (i, dec) => { // returns [wx, wy, wz, speed, rainRate] in out[]
        const phi = lat[i], pe = clamp(phi - 0.5 * dec, -PI / 2, PI / 2), a = Math.abs(pe), ad = a / D2R;
        const u = Math.cos((PI * (ad - 45)) / 30), v = -Math.sign(pe || 1) * 0.5 * Math.sin((PI * ad) / 30);
        const sp = Math.min(1.15, Math.hypot(u, v)) ;
        const rho = 0.5 + 7.5 * Math.exp(-Math.pow(ad / 8.5, 2)) + 4.4 * Math.exp(-Math.pow((ad - 52) / 12, 2)) + 0.6 * Math.exp(-Math.pow((ad - 88) / 14, 2)) - 0.3 * Math.exp(-Math.pow((ad - 27) / 9, 2));
        return { x: u * ex[i] + v * nx[i], y: v * ny[i], z: u * ez[i] + v * nzv[i], sp: 0.25 + 0.75 * sp, rho };
      };
      const src = new Int32Array(N), stepS = new Float32Array(N), rho = new Float32Array(N);
      const buildSources = (dec) => {
        for (let i = 0; i < N; i++) {
          const w = wind(i, dec), l = Math.hypot(w.x, w.y, w.z) || 1, s = s0 * w.sp, px = pos[3 * i], py = pos[3 * i + 1], pz = pos[3 * i + 2];
          let qx = px - (w.x / l) * s, qy = py - (w.y / l) * s, qz = pz - (w.z / l) * s; const ql = Math.hypot(qx, qy, qz); qx /= ql; qy /= ql; qz /= ql;
          src[i] = mesh.locate(qx, qy, qz, i); stepS[i] = s; rho[i] = w.rho;
        }
      };
      const passes = clamp(Math.round(1.6 / s0), 14, 48), M = new Float32Array(N), M2 = new Float32Array(N), Ia = new Float32Array(N), I2 = new Float32Array(N), rain = new Float32Array(N);
      prog(0.05, 'Tracing the trade winds');
      // maritime influence: how much of the air arriving at a cell has recently been over the sea (annual-mean winds)
      buildSources(0);
      for (let i = 0; i < N; i++) Ia[i] = ocean[i];
      for (let p = 0; p < passes; p++) { for (let i = 0; i < N; i++) I2[i] = ocean[i] ? 1 : Ia[src[i]] * Math.exp(-s0 / 0.32); Ia.set(I2); }
      // monthly temperature
      const T = new Float32Array(N * 12), Tann = new Float32Array(N);
      const Qann = new Float32Array(N);
      for (let i = 0; i < N; i++) { let s = 0; for (let m = 0; m < 12; m++) s += insolation(lat[i], decl(tilt, m + 0.5)); Qann[i] = s / 12; }
      for (let i = 0; i < N; i++) {
        const phi = lat[i], I = Ia[i], amp = ocean[i] ? 0.34 : 0.34 + 0.66 * (1 - I), lag = 0.7 + 1.1 * I, sn = Math.abs(Math.sin(phi));
        const westWarm = 4 * I * Math.sin(2 * Math.min(Math.abs(phi), PI / 2)) * (ocean[i] ? 0.3 : 1);
        const mean = 27.5 - 20 * sn * sn - 27 * Math.pow(sn, 6) + westWarm - 3 * (1 - I) * Math.pow(sn, 2) + P.temp - 6.5 * Math.max(0, elev[i]) / 1000;
        let sum = 0;
        for (let m = 0; m < 12; m++) { const t = mean + amp * 74 * (insolation(phi, decl(tilt, m + 0.5 - lag)) - Qann[i]); T[i * 12 + m] = t; sum += t; }
        Tann[i] = sum / 12;
      }
      // monthly moisture: semi-Lagrangian advection with rain-out (convergence zones, orographic lift)
      const Pm = new Float32Array(N * 12), anchors = [0, 2, 4, 6, 8, 10], PA = anchors.map(() => new Float32Array(N));
      const Kp = 40, LAND_RAIN = 2.0;
      anchors.forEach((m, ai) => {
        prog(0.15 + 0.7 * (ai / 6), 'Raining on the mountains');
        buildSources(decl(tilt, m + 0.5));
        for (let i = 0; i < N; i++) M[i] = ocean[i] ? qs(T[i * 12 + m]) : 0.25;
        const out = PA[ai];
        for (let p = 0; p < passes; p++) {
          for (let i = 0; i < N; i++) {
            const sIdx = src[i], Ti = T[i * 12 + m], q = qs(Ti); let mi = M[sIdx], mo, f;
            if (ocean[i]) { mo = mi + (q - mi) * (Ti < -6 ? 0.1 : 0.55); f = 1 - Math.exp(-rho[i] * s0 * 1.7); }
            else {
              mo = mi + Math.max(0, 0.7 * q - mi) * 0.13;
              const lift = Math.max(0, elev[i] - Math.max(0, elev[sIdx])) / 1000, drop = Math.max(0, Math.max(0, elev[sIdx]) - elev[i]) / 1000;
              const fo = Math.min(0.9, 0.75 * lift), r = rho[i] * (drop > 0.35 ? 0.35 : 1);
              f = 1 - Math.exp(-r * s0 * 0.5) * (1 - fo);
            }
            const rn = mo * f; M2[i] = mo - rn; rain[i] = rn;
          }
          M.set(M2);
        }
        for (let i = 0; i < N; i++) out[i] = ((Kp * rain[i]) / s0) * (ocean[i] ? 1 : LAND_RAIN); // a single-layer model has no convective re-evaporation, so land is scaled up to Earth-like totals
      });
      prog(0.9, 'Settling the seasons');
      for (let i = 0; i < N; i++) {
        for (let m = 0; m < 12; m++) {
          let v; const a = m >> 1;
          if (!(m & 1)) v = PA[a][i]; else v = (-PA[(a + 5) % 6][i] + 9 * PA[a][i] + 9 * PA[(a + 1) % 6][i] - PA[(a + 2) % 6][i]) / 16;
          Pm[i * 12 + m] = v <= 0 ? 0 : v / Math.sqrt(1 + (v / 900) * (v / 900)); // soft ceiling: orographic peaks cannot rain more than about 900 mm a month
        }
      }
      return { T, Pm, Tann, Imar: Ia };
    }

    /* ================================================== stage D: rivers, biomes ================================================== */
    function stageD(mesh, B_, C, P, prog) {
      const { N, nb, deg, nd, area } = mesh, { elev, lake, order, rcv: rcv0 } = B_, moistK = Math.pow(2, P.moist), R2 = R_KM * R_KM;
      prog(0.0, 'Growing the biomes');
      const Pann = new Float32Array(N), pm = new Float32Array(N * 12), tm = C.T;
      for (let i = 0; i < N; i++) { let s = 0; for (let m = 0; m < 12; m++) { const v = C.Pm[i * 12 + m] * moistK; pm[i * 12 + m] = v; s += v; } Pann[i] = s; }
      // runoff (mm/yr) and discharge accumulation, lakes in dry basins evaporate and become terminal
      const rcv = Int32Array.from(rcv0), cellKm2 = (i) => area[i] * R2, flux = new Float64Array(N), vol = new Float64Array(N);
      for (let i = 0; i < N; i++) if (elev[i] > 0) { const run = Math.max(0, Pann[i] - 0.6 * pet(C.Tann[i])); vol[i] = run * 1e-6 * cellKm2(i); }
      const comp = new Int32Array(N).fill(-1), deficit = []; let nc = 0;
      for (let i = 0; i < N; i++) {
        if (lake[i] <= 0 || comp[i] >= 0) continue; const stack = [i]; comp[i] = nc; let def = 0;
        while (stack.length) { const c = stack.pop(); def += Math.max(0, 0.9 * pet(C.Tann[c]) - Pann[c]) * 1e-6 * cellKm2(c); for (let k = 0; k < deg[c]; k++) { const w = nb[c * 6 + k]; if (lake[w] > 0 && comp[w] < 0) { comp[w] = nc; stack.push(w); } } }
        deficit.push(def); nc++;
      }
      for (let i = 0; i < N; i++) flux[i] = vol[i];
      const catchment = new Float32Array(N); for (let i = 0; i < N; i++) if (elev[i] > 0) catchment[i] = 1;
      const spilled = new Uint8Array(nc), terminal = new Uint8Array(nc);
      for (let q = order.length - 1; q >= 0; q--) {
        const v = order[q]; if (elev[v] <= 0) continue; const r = rcv[v];
        if (lake[v] > 0 && (r < 0 || comp[r] !== comp[v]) && !spilled[comp[v]]) { // the lake's exit cell
          spilled[comp[v]] = 1; const d = deficit[comp[v]];
          if (flux[v] < d) { terminal[comp[v]] = 1; rcv[v] = -1; continue; } else flux[v] -= d;
        }
        if (r >= 0) { flux[r] += flux[v]; catchment[r] += catchment[v]; }
      }
      const Q = new Float32Array(N); for (let i = 0; i < N; i++) Q[i] = flux[i] * 31.688; // km3/yr -> m3/s
      const slopeOf = (i) => { const r = rcv[i]; if (r < 0) return 0; let d = 0.01; for (let k = 0; k < deg[i]; k++) if (nb[i * 6 + k] === r) d = nd[i * 6 + k]; return Math.max(0, B_.filled[i] - B_.filled[r]) / (d * R_KM * 1000); };
      // wetness near lakes and along big slow rivers
      const wet = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        if (elev[i] <= 0 || lake[i] > 0) continue; let w = 0;
        for (let k = 0; k < deg[i]; k++) if (lake[nb[i * 6 + k]] > 0) w = 0.75;
        if (Q[i] > 1500 && slopeOf(i) < 0.0006 && elev[i] < 300) w = Math.max(w, 0.8);
        wet[i] = w;
      }
      // biomes
      const biome = new Uint8Array(N);
      for (let i = 0; i < N; i++) {
        const T = C.Tann[i], Pn = Pann[i];
        if (elev[i] <= 0) biome[i] = T < -4 ? B.SEAICE : elev[i] > -250 ? B.SHALLOW : B.DEEP;
        else if (lake[i] > 0) biome[i] = B.LAKE;
        else biome[i] = classifyLand(T, Pn, elev[i], wet[i]);
      }
      // statistics
      let landA = 0, tA = 0, tmin = 1e9, tmax = -1e9, rivers = 0, lakes = nc, landN = 0, emax = -1e9, emin = 1e9;
      for (let i = 0; i < N; i++) { if (elev[i] > 0 && !(lake[i] > 0)) { landA += area[i]; landN++; } tA += C.Tann[i] * area[i]; emax = Math.max(emax, elev[i]); emin = Math.min(emin, elev[i]); }
      // a cell is a river when it carries enough water AND drains enough land (so wet coasts do not turn every cell into a river)
      const riverMin = riverThreshold(), minCells = Math.max(3, Math.round(55000 / (area[0] * R2))), river = new Uint8Array(N);
      for (let i = 0; i < N; i++) if (elev[i] > 0 && lake[i] <= 0 && Q[i] >= riverMin && catchment[i] >= minCells) { river[i] = 1; rivers++; }
      const stats = { landFraction: num(landA / (4 * PI)), meanTemp: num(tA / (4 * PI)), maxElev: Math.round(emax), minElev: Math.round(emin), riverCells: rivers, lakes: nc, terminalLakes: terminal.reduce((a, b) => a + b, 0), cells: N };
      return { Pann, Pm: pm, Q, rcv, wet, biome, river, lakeComp: comp, terminal, stats, riverMin };
    }
    /** discharge (m3/s) above which a cell is drawn as a river: a fixed physical size (about 80,000 km2 of catchment at 300 mm of runoff), so quality tiers show the same rivers */
    function riverThreshold() { return 600; }

    /** Ribbon geometry for rivers: 10 floats per vertex (centre xyz, perpendicular xyz, side, width, elevation, discharge). Width is in radians of arc.
     *  Each cell-to-cell segment is a Hermite curve whose end tangents follow the main tributary and the next reach, so rivers flow in smooth curves; noise adds meanders. */
    function buildRivers(mesh, r) {
      const { pos } = mesh, N = mesh.N, nz = makeNoise(77), verts = [], idx = [], up = new Int32Array(N).fill(-1), upQ = new Float32Array(N);
      const isRiver = (i) => r.river[i] === 1;
      for (let i = 0; i < N; i++) if (isRiver(i)) { const j = r.rcv[i]; if (j >= 0 && r.Q[i] > upQ[j]) { upQ[j] = r.Q[i]; up[j] = i; } }
      const wOf = (q) => 0.0015 * Math.pow(Math.max(q, 1) / 8000, 0.42);
      const emit = (cx, cy, cz, px, py, pz, side, w, e, q) => { verts.push(cx, cy, cz, px, py, pz, side, w, e, q); return verts.length / 10 - 1; };
      const SEG = 8;
      for (let i = 0; i < N; i++) {
        if (!isRiver(i)) continue; const j = r.rcv[i]; if (j < 0) continue;
        const ax = pos[3 * i], ay = pos[3 * i + 1], az = pos[3 * i + 2], bx = pos[3 * j], by = pos[3 * j + 1], bz = pos[3 * j + 2];
        const cx = bx - ax, cy = by - ay, cz = bz - az, dl = Math.hypot(cx, cy, cz) || 1;
        let px = ax - cx, py = ay - cy, pz = az - cz; if (up[i] >= 0) { px = pos[3 * up[i]]; py = pos[3 * up[i] + 1]; pz = pos[3 * up[i] + 2]; }
        let t1x = bx - px, t1y = by - py, t1z = bz - pz; const l1 = Math.hypot(t1x, t1y, t1z) || 1; t1x *= dl / l1; t1y *= dl / l1; t1z *= dl / l1;
        let t2x = cx, t2y = cy, t2z = cz; const jj = r.elev[j] > 0 ? r.rcv[j] : -1; if (jj >= 0) { t2x = pos[3 * jj] - ax; t2y = pos[3 * jj + 1] - ay; t2z = pos[3 * jj + 2] - az; const l2 = Math.hypot(t2x, t2y, t2z) || 1; t2x *= dl / l2; t2y *= dl / l2; t2z *= dl / l2; }
        const pts = [];
        for (let k = 0; k <= SEG; k++) {
          const t = k / SEG, t2 = t * t, t3 = t2 * t, h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
          let x = h00 * ax + h10 * t1x + h01 * bx + h11 * t2x, y = h00 * ay + h10 * t1y + h01 * by + h11 * t2y, z = h00 * az + h10 * t1z + h01 * bz + h11 * t2z; let l = Math.hypot(x, y, z); x /= l; y /= l; z /= l;
          // meander: a smooth sideways wander (noise sampled by position, wavelength about three cells), strongest mid-segment
          let sx = y * cz - z * cy, sy = z * cx - x * cz, sz = x * cy - y * cx; const sl = Math.hypot(sx, sy, sz) || 1, F = 0.33 / dl; const off = (nz.noise(x * F + 3, y * F, z * F) * 0.42 + nz.noise(x * F * 2.6, y * F * 2.6 + 9, z * F * 2.6) * 0.14) * dl * Math.sin(Math.PI * t);
          x += (sx / sl) * off; y += (sy / sl) * off; z += (sz / sl) * off; l = Math.hypot(x, y, z);
          pts.push([x / l, y / l, z / l, r.elev[i] + (r.elev[j] - r.elev[i]) * t, r.Q[i] + (r.Q[j] - r.Q[i]) * t]);
        }
        let prev = -1;
        for (let k = 0; k <= SEG; k++) {
          const a = pts[Math.max(0, k - 1)], b = pts[Math.min(SEG, k + 1)], p = pts[k], tx = b[0] - a[0], ty = b[1] - a[1], tz = b[2] - a[2];
          let qx = p[1] * tz - p[2] * ty, qy = p[2] * tx - p[0] * tz, qz = p[0] * ty - p[1] * tx; const ql = Math.hypot(qx, qy, qz) || 1; qx /= ql; qy /= ql; qz /= ql;
          const w = wOf(p[4]), a0 = emit(p[0], p[1], p[2], qx, qy, qz, -1, w, p[3], p[4]); emit(p[0], p[1], p[2], qx, qy, qz, 1, w, p[3], p[4]);
          if (prev >= 0) idx.push(prev, prev + 1, a0, prev + 1, a0 + 1, a0);
          prev = a0;
        }
      }
      return { verts: Float32Array.from(verts), idx: Uint32Array.from(idx) };
    }

    /* ================================================== sessions: staged, cached generation ================================================== */
    function createSession() {
      const S = { kA: '', kB: '', kC: '', kD: '' };
      function run(params, onProgress) {
        const P = normParams(params), mesh = buildMesh(P.quality), t0 = Date.now(), times = {};
        const report = (lo, hi, name) => (f, label) => { if (onProgress) onProgress(lo + (hi - lo) * clamp(f, 0, 1), label || name); };
        const kA = [P.seed, P.quality, P.plates].join('|'), kB = kA + '|' + [P.sea, P.age].join('|'), kC = kB + '|' + [P.tilt, P.temp].join('|'), kD = kC + '|' + P.moist;
        let t = Date.now(); const lap = (n) => { times[n] = Date.now() - t; t = Date.now(); };
        if (S.kA !== kA) { S.A = stageA(mesh, P, report(0, 0.2)); S.kA = kA; S.kB = S.kC = S.kD = ''; lap('tectonics'); }
        if (S.kB !== kB) { S.B = stageB(mesh, S.A, P, report(0.2, 0.55)); S.kB = kB; S.kC = S.kD = ''; lap('surface'); }
        if (S.kC !== kC) { S.C = stageC(mesh, S.B.elev, P, report(0.55, 0.9)); S.kC = kC; S.kD = ''; lap('climate'); }
        if (S.kD !== kD) { S.D = stageD(mesh, S.B, S.C, P, report(0.9, 1)); S.kD = kD; lap('world'); }
        if (onProgress) onProgress(1, 'Done');
        const r = {
          params: P, N: mesh.N, level: mesh.level, seaLevelRaw: S.B.sea,
          elev: S.B.elev, lake: S.B.lake, plate: S.A.plate, plates: S.A.plates, bnd: S.A.bnd, bd: S.A.bd, conv: S.A.conv,
          tM: S.C.T, tAnn: S.C.Tann, maritime: S.C.Imar, pM: S.D.Pm, pAnn: S.D.Pann, Q: S.D.Q, rcv: S.D.rcv, wet: S.D.wet, biome: S.D.biome,
          river: S.D.river, riverMin: S.D.riverMin, stats: S.D.stats, times, totalMs: Date.now() - t0, name: planetName(P.seed),
        };
        return r;
      }
      return { run, reset() { S.kA = S.kB = S.kC = S.kD = ''; } };
    }
    function generate(params, onProgress) { return createSession().run(params, onProgress); }

    /* ================================================== helpers for the page and the tests ================================================== */
    const SYL = ['ka', 'lo', 'ri', 'sen', 'tha', 'vor', 'mi', 'dun', 'el', 'ar', 'no', 'qua', 'zel', 'ith', 'or', 'ba', 'su', 'ven', 'ly', 'ma', 'ta', 'ro', 'ne', 'ph'];
    const ENDS = ['a', 'is', 'on', 'us', 'ea', 'ar', 'um', 'ix', 'ora', 'ium'];
    function planetName(seed) { const r = mulberry(hashStr('name:' + seed)), n = 2 + Math.floor(r() * 2); let s = ''; for (let i = 0; i < n; i++) s += SYL[Math.floor(r() * SYL.length)]; s += ENDS[Math.floor(r() * ENDS.length)]; return s[0].toUpperCase() + s.slice(1); }
    function randomSeed(rand) { const A = ['amber', 'basalt', 'cobalt', 'dune', 'ember', 'fjord', 'glacier', 'harbor', 'indigo', 'jade', 'kelp', 'lunar', 'mist', 'nova', 'onyx', 'polar', 'quartz', 'reef', 'saffron', 'tide', 'umber', 'verdant', 'willow', 'zephyr'], Bw = ['reach', 'vale', 'shore', 'crown', 'drift', 'basin', 'spire', 'strand', 'fold', 'rim', 'delta', 'run']; const r = rand || Math.random; return A[Math.floor(r() * A.length)] + '-' + Bw[Math.floor(r() * Bw.length)] + '-' + (100 + Math.floor(r() * 900)); }
    /** 64-bit FNV-1a over the bytes of the arrays that define a world. */
    function hashResult(r) {
      let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x9e3779b1;
      for (const k of ['elev', 'lake', 'plate', 'bnd', 'tAnn', 'pAnn', 'pM', 'Q', 'rcv', 'biome']) {
        const a = r[k], b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
        for (let i = 0; i < b.length; i++) { h1 = Math.imul(h1 ^ b[i], 16777619); h2 = Math.imul(h2 + b[i] + 1, 2246822519) ^ (h2 >>> 13); }
      }
      return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
    }
    function lonLatToVec(lonDeg, latDeg) { const la = latDeg * D2R, lo = lonDeg * D2R; return [Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo)]; }
    /** everything the info card needs about one cell */
    function sample(r, mesh, i) {
      const tm = [], pm = []; for (let m = 0; m < 12; m++) { tm.push(num(r.tM[i * 12 + m])); pm.push(num(r.pM[i * 12 + m])); }
      return {
        cell: i, lat: mesh.lat[i] / D2R, lon: mesh.lon[i] / D2R, elev: Math.round(r.elev[i]), lake: Math.round(r.lake[i]), temp: num(r.tAnn[i]), rain: Math.round(r.pAnn[i]), tm, pm,
        biome: r.biome[i], biomeName: BIOME_NAMES[r.biome[i]], discharge: Math.round(r.Q[i]), isRiver: r.river[i] === 1, plate: r.plate[i], boundary: r.bnd[i] && r.bd[i] < mesh.spacing * 1.5 ? r.bnd[i] : 0,
      };
    }

    /** direction to the middle of the largest landmass (where the camera flies to) */
    function largestLand(mesh, r) {
      const { N, nb, deg, pos, area } = mesh, seen = new Uint8Array(N); let best = null, bestA = -1;
      for (let i = 0; i < N; i++) {
        if (seen[i] || !(r.elev[i] > 0)) continue; const st = [i]; seen[i] = 1; let a = 0, x = 0, y = 0, z = 0, first = i;
        while (st.length) { const c = st.pop(); a += area[c]; x += pos[3 * c] * area[c]; y += pos[3 * c + 1] * area[c]; z += pos[3 * c + 2] * area[c]; for (let k = 0; k < deg[c]; k++) { const w = nb[c * 6 + k]; if (!seen[w] && r.elev[w] > 0) { seen[w] = 1; st.push(w); } } }
        if (a > bestA) { bestA = a; best = [x, y, z, first]; }
      }
      if (!best) return [1, 0, 0];
      const l = Math.hypot(best[0], best[1], best[2]); if (l < 0.35 * bestA) { const f = best[3]; return [pos[3 * f], pos[3 * f + 1], pos[3 * f + 2]]; }
      return [best[0] / l, best[1] / l, best[2] / l];
    }
    /** a copy of a result that can be posted (and transferred) out of a worker without detaching the session's cached arrays */
    function exportResult(r) {
      const mesh = buildMesh(r.params.quality), out = {}, transfer = [];
      for (const k of Object.keys(r)) { const v = r[k]; if (ArrayBuffer.isView(v)) { const c = v.slice(); out[k] = c; transfer.push(c.buffer); } else out[k] = v; }
      const river = buildRivers(mesh, r); transfer.push(river.verts.buffer, river.idx.buffer); out.home = largestLand(mesh, r);
      return { result: out, river, transfer };
    }

    return {
      exportResult, largestLand, DEFAULTS, RANGES, LEVELS, B, BIOME_NAMES, BIOME_COLORS, normParams, buildMesh, createSession, generate, hashResult, classifyTP, classifyLand, biomeLUT, buildRivers, riverThreshold, planetName, randomSeed, sample, lonLatToVec,
      stageC, makeNoise, mulberry, hashStr, insolation, qs, pet,
    };
  }

  const api = createTerraEngine();
  api.createEngine = createTerraEngine;
  return api;
});
