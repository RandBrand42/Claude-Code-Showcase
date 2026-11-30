/* PARLOR - dragon.js : a procedural fire dragon, drawn entirely on canvases (no images, no libraries).
 *
 * BODY    a chain of joints that follows the head's path. Each body segment is a pre-rendered, lit cross-section texture (overlapping scale rows
 *         with per-scale colour, rim/specular highlights, a darker belly with lighter ventral plates, an ember-lit underside) mapped onto the
 *         segment with one affine drawImage. Coils that cross are depth-sorted (front/back) with contact shadows (ambient occlusion). Dorsal spines
 *         carry a translucent veined membrane, clawed legs hang from the belly, whiskers/beard are verlet chains, and the mane is living flame
 *         (verlet strands drawn additively). The head (horns, brow, slit-pupil eye, teeth, jaw) is pre-rendered per palette.
 *         Fire light (mouth, mane, wake) is composited onto the body with source-atop so highlights follow the flames.
 * FIRE    one struct-of-arrays particle pool advected by curl noise: flames (white-hot to smoke ramp), sparks, embers, smoke, glows, flashes; long
 *         wake ribbons; shockwave rings; a half-resolution additive fire layer with a downscaled bloom and a faux heat shimmer. A frame-time governor
 *         scales the particle budget and drops optional passes so it holds ~30 fps on a modest machine. Reduced motion draws a calm static glow.
 *
 *   const D = Parlor.dragon.create(canvas);
 *   D.fly({ path: 'swoop'|'loop'|'rise'|'circle'|'coil'|'dive', dur: 3200, scale: 1, fire: [0.2, 0.8], alpha: 1,
 *           palette: 'crimson'|'jade'|'obsidian'|'ivory'|'amethyst' (or legacy hue: 285 -> amethyst), trail: 1, strength: 1 })  -> promise, resolved when it has left
 *   D.wall(ms, strength)   a wall of flame along the bottom     D.fireball(x, y, opt)   a bursting fireball with shockwave
 *   D.breathe(x, y, angle, ms, opt)   a free-standing cone of fire     D.stop()   remove everything (timers, rAF, listeners)
 *   D.setQuality(q | 'auto')   D.quality   D.debug.{manual, step, bench, stats}   deterministic stepping for screenshots and tests
 *   Parlor.dragon.overlay(z)   a full-screen overlay stage that never takes the mouse.      Parlor.dragon._pure   the node-testable parts.
 */
(function () {
  'use strict';
  const P = (typeof window !== 'undefined') ? (window.Parlor = window.Parlor || {}) : {};
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const hash2 = (a, b, s) => { let h = (a * 374761393 + b * 668265263 + s * 2147483647) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  function mulberry32(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  /* ============================================================================================================================
   *  PURE PARTS (no DOM): palettes, noise, paths, verlet chains, spine resampling, ribbon geometry, particle pool, frame governor
   * ========================================================================================================================== */

  /* ---- palettes: every colour the dragon, its fire and its lighting use ---- */
  const PALETTES = {
    crimson: { label: 'Crimson & gold', scale: [172, 22, 32], hi: [255, 116, 88], lo: [56, 6, 14], belly: [118, 48, 30], plate: [248, 198, 122], ember: [255, 120, 40],
      spine: [232, 170, 66], spineHi: [255, 238, 176], horn: [[92, 30, 18], [214, 150, 72], [255, 238, 192]], membrane: [206, 46, 34], vein: [255, 178, 98], eye: [255, 198, 46], eyeGlow: [255, 172, 50],
      fire: { core: [255, 250, 228], hot: [255, 214, 112], mid: [255, 122, 26], deep: [186, 30, 10], smoke: [62, 44, 44] }, mane: [[255, 250, 205], [255, 178, 52], [232, 62, 20]], light: [255, 172, 98], crack: 0.12 },
    jade: { label: 'Jade & gold', scale: [18, 126, 92], hi: [128, 244, 176], lo: [3, 40, 38], belly: [70, 110, 70], plate: [238, 226, 160], ember: [120, 255, 170],
      spine: [232, 190, 80], spineHi: [255, 244, 190], horn: [[24, 70, 54], [208, 184, 90], [255, 246, 200]], membrane: [30, 172, 122], vein: [210, 255, 176], eye: [255, 214, 64], eyeGlow: [255, 236, 130],
      fire: { core: [240, 255, 236], hot: [196, 255, 150], mid: [44, 214, 124], deep: [8, 108, 92], smoke: [30, 52, 48] }, mane: [[238, 255, 214], [124, 242, 154], [20, 150, 112]], light: [140, 255, 192], crack: 0.1 },
    obsidian: { label: 'Obsidian & ember', scale: [34, 31, 42], hi: [150, 140, 176], lo: [5, 4, 9], belly: [66, 36, 34], plate: [168, 96, 58], ember: [255, 104, 24],
      spine: [255, 138, 44], spineHi: [255, 226, 160], horn: [[16, 14, 20], [88, 56, 44], [255, 156, 54]], membrane: [150, 24, 10], vein: [255, 130, 40], eye: [255, 120, 22], eyeGlow: [255, 160, 50],
      fire: { core: [255, 246, 214], hot: [255, 192, 72], mid: [255, 92, 16], deep: [168, 20, 6], smoke: [40, 34, 34] }, mane: [[255, 242, 192], [255, 124, 22], [200, 30, 10]], light: [255, 142, 72], crack: 0.95 },
    ivory: { label: 'Ivory & azure', scale: [226, 222, 208], hi: [255, 255, 252], lo: [100, 116, 150], belly: [140, 164, 204], plate: [244, 248, 255], ember: [90, 172, 255],
      spine: [96, 156, 242], spineHi: [214, 236, 255], horn: [[84, 106, 160], [200, 220, 250], [255, 255, 255]], membrane: [74, 144, 232], vein: [196, 228, 255], eye: [96, 204, 255], eyeGlow: [168, 234, 255],
      fire: { core: [250, 254, 255], hot: [176, 232, 255], mid: [54, 144, 255], deep: [22, 52, 172], smoke: [40, 52, 74] }, mane: [[242, 251, 255], [112, 192, 255], [42, 94, 232]], light: [154, 212, 255], crack: 0.08 },
    amethyst: { label: 'Amethyst & gold', scale: [100, 42, 152], hi: [226, 156, 255], lo: [22, 8, 48], belly: [146, 88, 160], plate: [255, 216, 236], ember: [255, 112, 204],
      spine: [255, 204, 124], spineHi: [255, 244, 206], horn: [[58, 20, 90], [204, 152, 232], [255, 232, 255]], membrane: [152, 52, 202], vein: [255, 184, 255], eye: [255, 232, 92], eyeGlow: [255, 212, 124],
      fire: { core: [255, 246, 255], hot: [255, 204, 250], mid: [212, 72, 232], deep: [112, 22, 172], smoke: [48, 30, 60] }, mane: [[255, 242, 255], [242, 124, 242], [142, 42, 212]], light: [224, 146, 255], crack: 0.1 },
  };
  const PAL_KEYS = Object.keys(PALETTES);
  const PAL_REQUIRED = ['label', 'scale', 'hi', 'lo', 'belly', 'plate', 'ember', 'spine', 'spineHi', 'horn', 'membrane', 'vein', 'eye', 'eyeGlow', 'fire', 'mane', 'light', 'crack'];
  const FIRE_REQUIRED = ['core', 'hot', 'mid', 'deep', 'smoke'];
  /** legacy `hue` (0 red, ~285 purple, ~150 green, ~220 blue) and the new `palette` name both resolve here */
  function resolvePalette(o) {
    o = o || {}; if (typeof o.palette === 'string' && PALETTES[o.palette]) return o.palette;
    const h = ((+o.hue || 0) % 360 + 360) % 360; if (!o.hue) return 'crimson';
    if (h >= 255 && h <= 335) return 'amethyst'; if (h >= 85 && h <= 185) return 'jade'; if (h > 185 && h < 255) return 'ivory'; return 'crimson';
  }

  /* ---- value noise and curl noise (divergence-free flow field for turbulence) ---- */
  const PERM = new Uint8Array(512); { const r = mulberry32(20240229), a = []; for (let i = 0; i < 256; i++) a.push(i); for (let i = 255; i > 0; i--) { const j = (r() * (i + 1)) | 0, t = a[i]; a[i] = a[j]; a[j] = t; } for (let i = 0; i < 512; i++) PERM[i] = a[i & 255]; }
  function vnoise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, X = xi & 255, Y = yi & 255, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = PERM[PERM[X] + Y], b = PERM[PERM[X + 1] + Y], c = PERM[PERM[X] + Y + 1], d = PERM[PERM[X + 1] + Y + 1], top = a + (b - a) * u, bot = c + (d - c) * u; return (top + (bot - top) * v) / 255;
  }
  const psi = (x, y) => vnoise(x, y) + 0.5 * vnoise(x * 2.13 + 5.2, y * 2.13 + 1.3);
  function curl(x, y, o) { const e = 0.3, a = psi(x, y + e) - psi(x, y - e), b = psi(x + e, y) - psi(x - e, y); o.x = a / (2 * e); o.y = -b / (2 * e); return o; }

  /* ---- paths: progress p in [0,1] -> a point written into o; they start and end off-screen so the body glides in and out ---- */
  function makePaths(dm) {
    const off = (o, p, k, ox, oy) => { const w = 1 - k; o.x = o.x * k + ox * w; o.y = o.y * k + oy * w; return o; };
    return {
      swoop: (p, o) => { const W = dm.W, H = dm.H; o.x = -0.18 * W + p * 1.4 * W; o.y = H * (0.5 + 0.28 * Math.sin(p * 6.3 * 1.1 + 0.4) * (1 - 0.3 * p)); return o; },
      loop: (p, o) => { const W = dm.W, H = dm.H, q = p * TAU * 1.15, c = Math.min(1, p * 4); o.x = W * (0.1 + 0.8 * p) + Math.sin(q * 1.6) * W * 0.08 - (1 - Math.min(1, p * 9)) * 0.35 * W; o.y = H * (0.5 - 0.3 * Math.sin(q * 0.9 + 0.5)) + Math.cos(q * 2.2) * H * 0.08 * c; return o; },
      rise: (p, o) => { const W = dm.W, H = dm.H; o.x = W * (0.5 + 0.32 * Math.sin(p * 9) * (1 - p * 0.4)); o.y = H * (1.15 - 1.4 * p); return o; },
      circle: (p, o) => { const W = dm.W, H = dm.H, a = -1.2 + p * TAU * 1.6, r = Math.min(W, H) * (0.38 + 0.08 * Math.sin(p * 9)), k = Math.min(1, Math.min(p, 1 - p) * 5); o.x = W * 0.5 + Math.cos(a) * r * 1.5 * k + (1 - k) * (p < 0.5 ? -W : W) * 0.6; o.y = H * 0.5 + Math.sin(a) * r * 0.7 * k - (1 - k) * H * 0.2; return o; },
      /* a figure of eight that crosses itself: shows the coil depth-sorting */
      coil: (p, o) => { const W = dm.W, H = dm.H, a = -1.6 + p * TAU * 1.05, k = Math.min(1, Math.min(p, 1 - p) * 6), d = 1 + Math.sin(a) * Math.sin(a); o.x = W * 0.5 + (W * 0.36 * Math.cos(a)) / d * 1.25; o.y = H * 0.5 + (H * 0.34 * Math.sin(a) * Math.cos(a)) / d * 1.9; return off(o, p, k, p < 0.5 ? -0.25 * W : 1.25 * W, H * 0.3); },
      dive: (p, o) => { const W = dm.W, H = dm.H; o.x = W * (0.8 - 0.65 * p) + Math.sin(p * 7) * W * 0.05; o.y = H * (-0.2 + 1.3 * Math.pow(Math.sin(p * Math.PI * 0.95), 0.8)) - (p > 0.6 ? 0 : 0); return o; },
    };
  }

  /* ---- verlet chains: whiskers, beard, mane strands ---- */
  function createChain(n, len) { const c = { n, len, x: new Float32Array(n), y: new Float32Array(n), px: new Float32Array(n), py: new Float32Array(n) }; return c; }
  function resetChain(c, ax, ay, dx, dy) { for (let i = 0; i < c.n; i++) { c.x[i] = c.px[i] = ax + dx * c.len * i; c.y[i] = c.py[i] = ay + dy * c.len * i; } }
  /** advance one chain: anchor (ax, ay) is pinned; (gx, gy) is a constant acceleration (buoyancy / sag); (rx, ry) a unit rest direction the strand gently relaxes toward */
  function stepChain(c, ax, ay, dt, o) {
    const n = c.n, x = c.x, y = c.y, px = c.px, py = c.py, damp = o.damp === undefined ? 0.94 : o.damp, gx = o.gx || 0, gy = o.gy || 0, stiff = o.stiff || 0, rx = o.rx || 0, ry = o.ry || 0, jx = o.jx || 0, jy = o.jy || 0, ph = o.ph || 0, len = c.len, maxV = len * 2.2;
    dt = clamp(dt, 0, 2.5);
    x[0] = px[0] = ax; y[0] = py[0] = ay;
    for (let i = 1; i < n; i++) {
      let vx = (x[i] - px[i]) * damp, vy = (y[i] - py[i]) * damp, sp = Math.hypot(vx, vy); if (sp > maxV) { vx *= maxV / sp; vy *= maxV / sp; }
      px[i] = x[i]; py[i] = y[i];
      let tx = x[i] + vx * dt + (gx + jx * Math.sin(i * 0.45 + ph)) * dt * dt, ty = y[i] + vy * dt + (gy + jy * Math.cos(i * 0.4 + ph * 0.8)) * dt * dt;
      if (stiff) { const f = stiff * (1 - i / n), wx = ax + rx * len * i, wy = ay + ry * len * i; tx += (wx - tx) * f; ty += (wy - ty) * f; }
      x[i] = tx; y[i] = ty;
    }
    for (let it = 0; it < 3; it++) for (let i = 1; i < n; i++) { let dx = x[i] - x[i - 1], dy = y[i] - y[i - 1], d = Math.hypot(dx, dy); if (d < 1e-6) { dx = rx || 1; dy = ry; d = Math.hypot(dx, dy) || 1; } const k = len / d; x[i] = x[i - 1] + dx * k; y[i] = y[i - 1] + dy * k; }
    for (let i = 1; i < n; i++) if (!(x[i] === x[i] && y[i] === y[i]) || Math.abs(x[i]) > 1e7 || Math.abs(y[i]) > 1e7) { resetChain(c, ax, ay, rx || -1, ry); break; }
  }

  /* ---- spine: arc-length resample of the head's path history, then wobble, tangents/normals, radius, depth ---- */
  function createSpine(n) { const f = () => new Float32Array(n); return { n, x: f(), y: f(), tx: f(), ty: f(), nx: f(), ny: f(), r: f(), z: f(), sd: (() => { const a = f(); a.fill(1); return a; })(), s: new Int8Array(n).fill(1), zph: 0 }; }
  function resampleSpine(hx, hy, hn, unit, n, ox, oy, ang) {
    ox[0] = hx[hn - 1]; oy[0] = hy[hn - 1]; let k = 1, px = ox[0], py = oy[0], need = unit;
    for (let i = hn - 2; i >= 0 && k < n; i--) {
      const cx = hx[i], cy = hy[i]; let dx = cx - px, dy = cy - py, seg = Math.hypot(dx, dy);
      while (seg >= need && k < n) { const t = need / seg; px += dx * t; py += dy * t; ox[k] = px; oy[k] = py; k++; dx = cx - px; dy = cy - py; seg = Math.hypot(dx, dy); need = unit; }
      need -= seg; px = cx; py = cy;
    }
    const ca = Math.cos(ang), sa = Math.sin(ang); while (k < n) { ox[k] = ox[k - 1] - ca * unit; oy[k] = oy[k - 1] - sa * unit; k++; } return k;
  }
  const radiusAt = (i, n, sc) => sc * (2.4 + 18 * Math.pow(1 - i / n, 0.85)) * (i < 7 ? 0.7 + 0.3 * (i / 7) : 1) * (1 + 0.14 * Math.exp(-Math.pow((i - 12) / 6, 2)));
  function tangents(S) { const n = S.n, x = S.x, y = S.y; for (let i = 0; i < n; i++) { const i0 = i > 0 ? i - 1 : 0, i1 = i < n - 1 ? i + 1 : n - 1; let dx = x[i0] - x[i1], dy = y[i0] - y[i1], L = Math.hypot(dx, dy); if (L < 1e-6) { dx = 1; dy = 0; L = 1; } S.tx[i] = dx / L; S.ty[i] = dy / L; S.nx[i] = S.ty[i]; S.ny[i] = -S.tx[i]; } }
  function spineFrames(S, sc, T) {
    const n = S.n; tangents(S);
    for (let i = 1; i < n; i++) { const amp = (1 - Math.exp(-i / 7)) * i * 0.26 * sc * 0.55, w = Math.sin(T / 150 - i * 0.55) * amp; S.x[i] += S.nx[i] * w; S.y[i] += S.ny[i] * w; }
    tangents(S);
    for (let i = 0; i < n; i++) {
      S.r[i] = radiusAt(i, n, sc); S.z[i] = Math.sin(i * 0.17 + S.zph); const tx = S.tx[i];
      if (tx > 0.28) S.s[i] = 1; else if (tx < -0.28) S.s[i] = -1; S.sd[i] += (S.s[i] - S.sd[i]) * 0.25;
    }
  }

  /* ---- ribbon geometry: a flame ribbon from aged samples -> left/right edge points ---- */
  const ribbonWidth = (a) => (0.3 + 1.5 * a) * (1 - a * a) * (1 - a);
  function createRibbonGeo(m) { const f = () => new Float32Array(m); return { lx: f(), ly: f(), rx: f(), ry: f(), t: f(), n: 0 }; }
  /** xs/ys: sample positions oldest -> newest; ages in frames; produces edges with half-width w0 * ribbonWidth(age/maxAge) */
  function buildRibbon(xs, ys, ages, n, maxAge, w0, out) {
    let m = 0;
    for (let i = 0; i < n; i++) {
      const i0 = i > 0 ? i - 1 : 0, i1 = i < n - 1 ? i + 1 : n - 1; let dx = xs[i1] - xs[i0], dy = ys[i1] - ys[i0], L = Math.hypot(dx, dy); if (L < 1e-5) { dx = 1; dy = 0; L = 1; }
      const a = clamp(ages[i] / maxAge, 0, 1), w = w0 * ribbonWidth(a), nx = -dy / L, ny = dx / L;
      out.lx[m] = xs[i] + nx * w; out.ly[m] = ys[i] + ny * w; out.rx[m] = xs[i] - nx * w; out.ry[m] = ys[i] - ny * w; out.t[m] = a; m++;
    }
    out.n = m; return m;
  }

  /* ---- frame-time governor: scales the particle budget and optional passes so the effect never starves a modest machine ---- */
  function createGovernor(o) {
    o = o || {}; const target = o.target || 36, calmMs = o.calm || 21, min = o.min === undefined ? 0.25 : o.min;
    const s = { q: o.start === undefined ? 1 : o.start, ema: 16.7, cd: 0, calm: 0, locked: false, frames: 0, min };
    s.sample = function (dt) {
      if (s.locked || !(dt > 0) || dt > 1000) return s.q; if (dt > 250) dt = 250;
      s.frames++; s.ema += (dt - s.ema) * 0.15; if (s.cd > 0) s.cd--;
      if (s.ema > target && s.cd === 0) { s.q = Math.max(min, s.q * (s.ema > target * 1.6 ? 0.7 : 0.88)); s.cd = 6; s.calm = 0; }
      else if (s.ema < calmMs) { if (++s.calm > 50) { s.q = Math.min(1, s.q + 0.05); s.calm = 0; } } else s.calm = 0;
      return s.q;
    };
    s.lock = function (q) { s.locked = true; s.q = clamp(q, 0.05, 1); };
    s.unlock = function () { s.locked = false; };
    s.budget = (max) => Math.max(8, Math.floor(max * s.q));
    s.features = () => ({ bloom: s.q >= 0.45, shimmer: s.q >= 0.7, detail: s.q >= 0.35, ribbons: s.q >= 0.3 });
    return s;
  }

  /* ---- particle pool (struct of arrays, swap-remove, hard cap): no allocation after creation ---- */
  const K_FLAME = 0, K_SPARK = 1, K_SMOKE = 2, K_EMBER = 3, K_GLOW = 4, K_FLASH = 5;
  function createPool(max) {
    const A = (T) => new T(max), x = A(Float32Array), y = A(Float32Array), vx = A(Float32Array), vy = A(Float32Array), life = A(Float32Array), maxl = A(Float32Array), size = A(Float32Array), alpha = A(Float32Array), g = A(Float32Array), seed = A(Float32Array), kind = A(Uint8Array), pal = A(Uint8Array);
    const fl = [x, y, vx, vy, life, maxl, size, alpha, g, seed, kind, pal];
    const pool = { max, n: 0, x, y, vx, vy, life, maxl, size, alpha, g, seed, kind, pal };
    pool.add = function (k, px, py, pvx, pvy, lf, sz, al, grav, pl, cap) {
      const lim = cap === undefined ? max : Math.min(max, cap); if (pool.n >= lim) return -1; const i = pool.n++;
      x[i] = px; y[i] = py; vx[i] = pvx; vy[i] = pvy; life[i] = lf; maxl[i] = lf; size[i] = sz; alpha[i] = al; g[i] = grav; seed[i] = Math.random() * 40; kind[i] = k; pal[i] = pl; return i;
    };
    pool.remove = function (i) { const l = --pool.n; if (i !== l) for (let k = 0; k < fl.length; k++) fl[k][i] = fl[k][l]; };
    pool.clear = function () { pool.n = 0; };
    return pool;
  }

  /* ============================================================================================================================
   *  COLOUR HELPERS + SPRITE FACTORIES (need a DOM: only called from create())
   * ========================================================================================================================== */
  const ci = (v) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);
  const rgba = (c, a, k) => { k = k === undefined ? 1 : k; return 'rgba(' + ci(c[0] * k) + ',' + ci(c[1] * k) + ',' + ci(c[2] * k) + ',' + (a === undefined ? 1 : +a.toFixed(3)) + ')'; };
  const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const mulc = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  function ramp(pal, t) { const f = pal.fire; t = clamp(t, 0, 1); if (t < 0.18) return mixc(f.core, f.hot, t / 0.18); if (t < 0.44) return mixc(f.hot, f.mid, (t - 0.18) / 0.26); if (t < 0.74) return mixc(f.mid, f.deep, (t - 0.44) / 0.3); return mixc(f.deep, mulc(f.smoke, 0.8), (t - 0.74) / 0.26); }
  function mk(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); return [c, c.getContext('2d')]; }
  function radial(size, stops) { const [c, x] = mk(size, size), h = size / 2, gr = x.createRadialGradient(h, h, 0, h, h, h); for (const s of stops) gr.addColorStop(s[0], s[1]); x.fillStyle = gr; x.fillRect(0, 0, size, size); return c; }

  const NB = 10, LITN = 8, BODY = { PW: 40, M: 5, PH: 72 };
  function scalePath(x, cx, cy, l, h) { x.beginPath(); x.moveTo(cx - l * 0.5, cy); x.bezierCurveTo(cx - l * 0.5, cy - h * 0.62, cx + l * 0.12, cy - h * 0.6, cx + l * 0.5, cy); x.bezierCurveTo(cx + l * 0.12, cy + h * 0.6, cx - l * 0.5, cy + h * 0.62, cx - l * 0.5, cy); }

  /** a lit cross-section of the body: x runs along the spine (tail-ward), y from the dorsal edge (0) to the belly (PH); tiles seamlessly along x */
  function buildBodySprite(pal, tone, seed) {
    const PW = BODY.PW, M = BODY.M, EW = PW + 2 * M, PH = BODY.PH, MR = 2, bodyH = PH - 2 * MR, [c, x] = mk(EW, PH);
    const dim = [1, 0.8, 0.6][tone], sc = pal.scale, hi = pal.hi, lo = pal.lo, bel = pal.belly, pl = pal.plate;
    let gr = x.createLinearGradient(0, 0, 0, PH); gr.addColorStop(0, rgba(lo)); gr.addColorStop(0.5, rgba(sc, 1, dim)); gr.addColorStop(1, rgba(bel, 1, dim * 0.9)); x.fillStyle = gr; x.fillRect(0, MR, EW, bodyH);
    const K = 9, cols = 2, pitch = PW / cols, LY = -0.55, LZ = 0.835, HY = -0.3, HZ = 0.954, order = []; for (let k = 0; k < K; k++) order.push(k); order.sort((a, b) => Math.abs(b - (K - 1) / 2) - Math.abs(a - (K - 1) / 2));
    for (const k of order) {
      const phi = -Math.PI / 2 + (k + 0.5) * Math.PI / K, v = Math.sin(phi), nz = Math.cos(phi), cy = MR + (v + 1) / 2 * bodyH, h = bodyH / 2 * Math.PI / K * nz * 1.9 + 2.6, l = pitch * 1.34;
      const diff = Math.max(0, v * LY + nz * LZ), spec = Math.pow(Math.max(0, v * HY + nz * HZ), 26), belly = v > 0.62;
      for (let j = Math.ceil(EW / pitch) + 2; j >= -2; j--) {
        const cx = j * pitch + (k & 1) * pitch / 2, idx = ((j % cols) + cols) % cols, r1 = hash2(k, idx, seed + 11), r2 = hash2(idx, k, seed + 29);
        let col = belly ? mixc(mulc(bel, dim), mulc(pl, dim * 0.85), 0.3 + 0.4 * diff) : mixc(lo, mulc(sc, dim), 0.28 + 0.72 * Math.min(1, diff * 1.1));
        col = mixc(col, hi, spec * 0.75 * (0.5 + 0.5 * dim)); col = mulc(mixc(col, r2 > 0.5 ? hi : lo, Math.abs(r2 - 0.5) * 0.22), 0.86 + 0.28 * r1);
        const g2 = x.createLinearGradient(cx - l / 2, 0, cx + l / 2, 0); g2.addColorStop(0, rgba(col, 1, 0.7)); g2.addColorStop(0.45, rgba(col, 1, 1.14)); g2.addColorStop(1, rgba(col, 1, 0.88));
        scalePath(x, cx, cy, l, h); x.fillStyle = g2; x.fill();
        if (pal.crack > 0.2) { x.strokeStyle = rgba(pal.ember, pal.crack * 0.7); x.lineWidth = 1.5; x.stroke(); }
        x.strokeStyle = rgba(lo, 0.7); x.lineWidth = 0.9; x.stroke();
        x.strokeStyle = rgba(hi, 0.12 + spec * 0.7); x.lineWidth = 0.9; x.beginPath(); x.moveTo(cx - l * 0.42, cy - h * 0.12); x.quadraticCurveTo(cx - l * 0.2, cy - h * 0.46, cx + l * 0.14, cy - h * 0.4); x.stroke();
        if (pal.crack > 0.2) { x.strokeStyle = rgba(pal.ember, 0.55 * pal.crack * (0.5 + 0.5 * r1)); x.lineWidth = 0.7; x.beginPath(); x.moveTo(cx + l * 0.5, cy); x.lineTo(cx + l * 0.1, cy + (r2 - 0.5) * h * 0.4); x.stroke(); }
      }
    }
    // ventral plates: lighter bars across the belly
    const y0 = MR + (0.62 + 1) / 2 * bodyH, y1 = MR + 0.985 * bodyH;
    for (let j = Math.ceil(EW / pitch) + 1; j >= -1; j--) {
      const idx = ((j % cols) + cols) % cols, r1 = hash2(idx, 3, seed + 5), px0 = j * pitch + 1.2, pw = pitch - 2.2, g3 = x.createLinearGradient(0, y0, 0, y1);
      g3.addColorStop(0, rgba(pl, 1, 0.74 * dim + 0.1 * r1)); g3.addColorStop(0.55, rgba(pl, 1, 0.9 * dim)); g3.addColorStop(1, rgba(bel, 1, 0.75 * dim));
      x.fillStyle = g3; x.beginPath(); x.moveTo(px0, y0); x.lineTo(px0 + pw, y0); x.quadraticCurveTo(px0 + pw + 1, (y0 + y1) / 2, px0 + pw - 1.4, y1); x.lineTo(px0 + 1.4, y1); x.quadraticCurveTo(px0 - 1, (y0 + y1) / 2, px0, y0); x.closePath(); x.fill();
      x.strokeStyle = rgba(lo, 0.55); x.lineWidth = 0.8; x.stroke(); x.strokeStyle = rgba([255, 255, 255], 0.16); x.beginPath(); x.moveTo(px0 + 1.5, y0 + 1.5); x.lineTo(px0 + pw - 1.5, y0 + 1.5); x.stroke();
    }
    // cross-section shading: occlusion on the dorsal rim, a core shadow above the belly, an ember-lit underside
    gr = x.createLinearGradient(0, 0, 0, PH); gr.addColorStop(0, 'rgba(0,0,0,0.62)'); gr.addColorStop(0.1, 'rgba(0,0,0,0.22)'); gr.addColorStop(0.24, 'rgba(0,0,0,0)'); gr.addColorStop(0.5, 'rgba(0,0,0,0)'); gr.addColorStop(0.7, 'rgba(0,0,0,0.3)'); gr.addColorStop(0.83, 'rgba(0,0,0,0.12)'); gr.addColorStop(1, 'rgba(0,0,0,0.5)');
    x.fillStyle = gr; x.fillRect(0, MR, EW, bodyH);
    gr = x.createLinearGradient(0, PH * 0.78, 0, PH); gr.addColorStop(0, rgba(pal.ember, 0)); gr.addColorStop(0.85, rgba(pal.ember, 0.34 * (0.5 + 0.5 * dim))); gr.addColorStop(1, rgba(pal.ember, 0.62)); x.fillStyle = gr; x.fillRect(0, PH * 0.78, EW, PH * 0.22 - MR + 0.5);
    gr = x.createLinearGradient(0, 0, 0, PH * 0.3); gr.addColorStop(0, rgba(hi, 0)); gr.addColorStop(0.55, rgba(hi, 0.2 * dim)); gr.addColorStop(1, rgba(hi, 0)); x.fillStyle = gr; x.fillRect(0, MR, EW, PH * 0.3);
    x.fillStyle = 'rgba(8,0,2,0.85)'; x.fillRect(0, MR, EW, 1.1); x.fillRect(0, PH - MR - 1.1, EW, 1.1);
    return c;
  }

  /* ---- head art (pre-rendered per palette at a given supersample) ---- */
  function mkSprite(X0, Y0, w, h, HS, fn) { const [c, x] = mk(w * HS, h * HS); x.setTransform(HS, 0, 0, HS, -X0 * HS, -Y0 * HS); x.lineJoin = 'round'; x.lineCap = 'round'; fn(x); return { c, X0, Y0, w, h }; }
  function bez(p, t, o) { const u = 1 - t; o.x = u * u * u * p[0] + 3 * u * u * t * p[2] + 3 * u * t * t * p[4] + t * t * t * p[6]; o.y = u * u * u * p[1] + 3 * u * u * t * p[3] + 3 * u * t * t * p[5] + t * t * t * p[7]; return o; }
  /** a tapered polygon along a cubic bezier: returns the centreline samples and fills the outline */
  function taperFill(x, p, w0, w1, steps, pw) {
    const L = [], R = [], C = [], a = {}, b = {}; pw = pw || 1;
    for (let i = 0; i <= steps; i++) { const t = i / steps; bez(p, t, a); bez(p, Math.min(1, t + 0.01), b); let dx = b.x - a.x, dy = b.y - a.y; if (i === steps) { bez(p, t - 0.01, b); dx = a.x - b.x; dy = a.y - b.y; } const d = Math.hypot(dx, dy) || 1, w = lerp(w0, w1, Math.pow(t, pw)); C.push([a.x, a.y, dx / d, dy / d, w]); L.push([a.x - dy / d * w, a.y + dx / d * w]); R.push([a.x + dy / d * w, a.y - dx / d * w]); }
    x.beginPath(); x.moveTo(L[0][0], L[0][1]); for (let i = 1; i <= steps; i++) x.lineTo(L[i][0], L[i][1]); for (let i = steps; i >= 0; i--) x.lineTo(R[i][0], R[i][1]); x.closePath(); return C;
  }
  function hornArt(x, pal, p, w0, dimk, prong) {
    const hc = pal.horn, C = taperFill(x, p, w0, 0.3, 22, 0.8), gr = x.createLinearGradient(p[0], p[1], p[6], p[7]);
    gr.addColorStop(0, rgba(hc[0], 1, dimk)); gr.addColorStop(0.5, rgba(hc[1], 1, dimk)); gr.addColorStop(1, rgba(hc[2], 1, dimk)); x.fillStyle = gr; x.fill(); x.strokeStyle = 'rgba(20,4,4,0.9)'; x.lineWidth = 1; x.stroke();
    x.save(); x.clip(); for (let i = 2; i < C.length - 1; i += 2) { const q = C[i]; x.strokeStyle = 'rgba(30,8,4,' + (0.34 - i * 0.008) + ')'; x.lineWidth = 0.8; x.beginPath(); x.moveTo(q[0] - q[3] * q[4] * 1.2, q[1] + q[2] * q[4] * 1.2); x.lineTo(q[0] + q[3] * q[4] * 1.2, q[1] - q[2] * q[4] * 1.2); x.stroke(); }
    x.strokeStyle = rgba(hc[2], 0.55 * dimk); x.lineWidth = 0.9; x.beginPath(); for (let i = 0; i < C.length; i++) { const q = C[i], ox = q[0] + q[3] * q[4] * 0.45, oy = q[1] - q[2] * q[4] * 0.45; if (i) x.lineTo(ox, oy); else x.moveTo(ox, oy); } x.stroke(); x.restore();
    if (prong) { const q = C[8]; taperFill(x, [q[0], q[1], q[0] + 2, q[1] - 10, q[0] - 7, q[1] - 17, q[0] - 17, q[1] - 20], 3, 0.2, 10, 1); x.fillStyle = rgba(hc[1], 1, dimk); x.fill(); x.strokeStyle = 'rgba(20,4,4,0.9)'; x.stroke(); }
  }
  function tooth(x, tx, ty, w, h, lean, up) { const s = up ? -1 : 1; x.beginPath(); x.moveTo(tx - w / 2, ty); x.quadraticCurveTo(tx - w * 0.3 + lean * 0.4, ty + s * h * 0.6, tx + lean, ty + s * h); x.quadraticCurveTo(tx + w * 0.3 + lean * 0.4, ty + s * h * 0.55, tx + w / 2, ty); x.closePath(); const g = x.createLinearGradient(0, ty, 0, ty + s * h); g.addColorStop(0, '#d9cdb0'); g.addColorStop(0.6, '#fff8e6'); g.addColorStop(1, '#ffffff'); x.fillStyle = g; x.fill(); x.strokeStyle = 'rgba(40,10,8,0.8)'; x.lineWidth = 0.55; x.stroke(); }
  function buildHead(pal, HS) {
    const sc = pal.scale, hi = pal.hi, lo = pal.lo, hc = pal.horn, sp = pal.spine, H = {};
    H.horns = mkSprite(-104, -92, 116, 90, HS, (x) => {
      hornArt(x, pal, [6, -22, -16, -48, -46, -62, -92, -52], 6.2, 0.55, 0.62, false);               // far horn (darker, higher)
    });
    H.hornNear = mkSprite(-104, -92, 116, 90, HS, (x) => { hornArt(x, pal, [-2, -24, -24, -46, -54, -54, -96, -34], 7.4, 1, 1, true); });
    H.frill = mkSprite(-60, -20, 72, 56, HS, (x) => {
      const tips = [[-44, -6], [-52, 8], [-46, 22], [-30, 32]], bx = 4, by = 4;
      for (let i = 0; i < tips.length; i++) { const t = tips[i], n = tips[i + 1] || [-14, 36]; x.beginPath(); x.moveTo(bx, by); x.lineTo(t[0], t[1]); x.quadraticCurveTo((t[0] + n[0]) / 2 + 6, (t[1] + n[1]) / 2 - 7, n[0], n[1]); x.closePath(); x.fillStyle = rgba(pal.membrane, 0.55); x.fill(); x.strokeStyle = rgba(pal.vein, 0.5); x.lineWidth = 0.5; x.beginPath(); x.moveTo(bx, by); x.quadraticCurveTo((t[0] + n[0]) / 2 + 14, (t[1] + n[1]) / 2 - 3, (t[0] * 0.5 + n[0] * 0.5), (t[1] * 0.5 + n[1] * 0.5)); x.stroke(); }
      x.lineWidth = 2.2; for (const t of tips) { x.strokeStyle = rgba(sp, 1, 0.55); x.lineWidth = 2.6; x.beginPath(); x.moveTo(bx, by); x.lineTo(t[0], t[1]); x.stroke(); x.strokeStyle = rgba(pal.spineHi); x.lineWidth = 1; x.beginPath(); x.moveTo(bx, by - 0.5); x.lineTo(t[0], t[1] - 0.5); x.stroke(); }
    });
    H.skull = mkSprite(-34, -46, 142, 72, HS, (x) => {
      const path = () => { x.beginPath(); x.moveTo(-24, -6); x.bezierCurveTo(-24, -20, -12, -31, 4, -29); x.bezierCurveTo(14, -28, 22, -28, 31, -24); x.bezierCurveTo(39, -20, 46, -17, 54, -17); x.bezierCurveTo(64, -17, 72, -14, 80, -11.5); x.bezierCurveTo(88, -9.5, 94, -7, 94, -1); x.bezierCurveTo(94, 2.5, 90, 4, 85, 4); x.lineTo(62, 5.5); x.bezierCurveTo(48, 6.5, 36, 9, 22, 9); x.bezierCurveTo(8, 9, -6, 8.5, -14, 6); x.bezierCurveTo(-22, 3, -24, -1, -24, -6); x.closePath(); };
      let gr = x.createLinearGradient(0, -31, 0, 10); gr.addColorStop(0, rgba(mixc(sc, hi, 0.5))); gr.addColorStop(0.32, rgba(sc, 1, 1.05)); gr.addColorStop(0.75, rgba(lo, 1, 1.5)); gr.addColorStop(1, rgba(mixc(lo, pal.ember, 0.45)));
      path(); x.fillStyle = gr; x.fill(); x.save(); path(); x.clip();
      for (let r = 0; r < 4; r++) for (let j = 0; j < 9; j++) { const cx = -20 + j * 6 + (r & 1) * 3, cy = -22 + r * 7; if (cx > 32) continue; scalePath(x, cx, cy, 8, 7); x.strokeStyle = rgba(lo, 0.5); x.lineWidth = 0.6; x.stroke(); x.fillStyle = rgba(hi, 0.07 + 0.05 * hash2(r, j, 3)); x.fill(); }
      for (let i = 0; i < 6; i++) { x.strokeStyle = rgba(lo, 0.4); x.lineWidth = 0.6; x.beginPath(); x.moveTo(40 + i * 8, -17 + i * 0.6); x.quadraticCurveTo(43 + i * 8, -10, 40 + i * 8, -3 + (i > 3 ? 1 : 0)); x.stroke(); }
      gr = x.createRadialGradient(46, -22, 2, 46, -20, 40); gr.addColorStop(0, rgba(hi, 0.5)); gr.addColorStop(0.5, rgba(hi, 0.14)); gr.addColorStop(1, rgba(hi, 0)); x.fillStyle = gr; x.fillRect(-30, -46, 140, 60);
      gr = x.createLinearGradient(0, -2, 0, 9); gr.addColorStop(0, rgba(pal.ember, 0)); gr.addColorStop(1, rgba(pal.ember, 0.5)); x.fillStyle = gr; x.fillRect(-30, -2, 140, 14);
      gr = x.createRadialGradient(32, -12, 3, 32, -12, 17); gr.addColorStop(0, 'rgba(0,0,0,0.7)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = gr; x.fillRect(10, -32, 50, 40);
      x.restore(); path(); x.strokeStyle = 'rgba(20,3,5,0.95)'; x.lineWidth = 1.5; x.stroke();
      // rim light on the top contour
      x.save(); path(); x.clip(); x.strokeStyle = rgba(hi, 0.7); x.lineWidth = 1.1; x.beginPath(); x.moveTo(-18, -22); x.bezierCurveTo(-8, -28, 0, -28.6, 8, -27.6); x.bezierCurveTo(18, -26.8, 24, -26.4, 31, -22.6); x.bezierCurveTo(39, -18.8, 46, -15.8, 54, -15.8); x.bezierCurveTo(66, -15.8, 72, -13.6, 80, -10.6); x.stroke(); x.restore();
      // brow ridge (bone/gold) with two spikes, and the nose
      x.strokeStyle = rgba(sp, 1, 0.6); x.lineWidth = 4.2; x.beginPath(); x.moveTo(12, -24); x.bezierCurveTo(22, -29, 40, -25, 54, -15.5); x.stroke(); x.strokeStyle = rgba(pal.spineHi); x.lineWidth = 1.3; x.beginPath(); x.moveTo(13, -25.4); x.bezierCurveTo(23, -30, 40, -26.4, 53, -17); x.stroke();
      for (const sx of [20, 33]) { x.beginPath(); x.moveTo(sx - 3, -25.5); x.lineTo(sx - 9, -34); x.lineTo(sx + 2.5, -26.5); x.closePath(); x.fillStyle = rgba(sp, 1, 0.9); x.fill(); x.strokeStyle = 'rgba(30,6,4,0.8)'; x.lineWidth = 0.6; x.stroke(); }
      x.fillStyle = 'rgba(10,0,2,0.95)'; x.beginPath(); x.ellipse(83, -7.5, 2.6, 1.7, 0.45, 0, TAU); x.fill(); x.strokeStyle = rgba(hi, 0.5); x.lineWidth = 0.8; x.beginPath(); x.arc(83.5, -9.5, 3.8, 3.4, 5.6); x.stroke();
      // the eye: socket, almond, iris, slit pupil, glint, heavy lid
      x.fillStyle = 'rgba(10,0,2,0.85)'; x.beginPath(); x.moveTo(19, -12.5); x.quadraticCurveTo(31, -22, 45, -9); x.quadraticCurveTo(33, -4.5, 19, -12.5); x.fill();
      x.save(); x.beginPath(); x.moveTo(21.5, -12.6); x.quadraticCurveTo(31, -19.6, 43, -9.8); x.quadraticCurveTo(33, -6.8, 21.5, -12.6); x.closePath(); x.clip();
      gr = x.createRadialGradient(33, -12.5, 0.5, 33, -12.5, 8); gr.addColorStop(0, '#fffbe0'); gr.addColorStop(0.28, rgba(pal.eye)); gr.addColorStop(0.8, rgba(mixc(pal.eye, pal.ember, 0.6), 1, 0.85)); gr.addColorStop(1, rgba(lo, 1, 1.2)); x.fillStyle = gr; x.fillRect(18, -24, 30, 20);
      x.fillStyle = '#12020a'; x.beginPath(); x.ellipse(33.2, -12.6, 1.35, 4.3, 0.38, 0, TAU); x.fill();
      x.fillStyle = 'rgba(255,255,255,0.95)'; x.beginPath(); x.ellipse(29.6, -14.6, 1.25, 0.8, 0.5, 0, TAU); x.fill();
      x.fillStyle = 'rgba(8,0,2,0.78)'; x.beginPath(); x.moveTo(19, -20); x.lineTo(46, -20); x.lineTo(45, -11.2); x.quadraticCurveTo(32, -17.6, 20, -13); x.closePath(); x.fill(); x.restore();
      x.strokeStyle = 'rgba(8,0,2,0.95)'; x.lineWidth = 1.1; x.beginPath(); x.moveTo(20.5, -13); x.quadraticCurveTo(31, -20.4, 44, -9.6); x.stroke(); x.strokeStyle = rgba(pal.eyeGlow, 0.5); x.lineWidth = 0.6; x.beginPath(); x.moveTo(23, -11.3); x.quadraticCurveTo(33, -6.6, 43, -9.2); x.stroke();
      // upper teeth hang below the lip line
      const lip = (xx) => 9 - (xx - 22) * 0.075; for (const t of [[26, 5, 7], [34, 5.5, 8.5], [42, 6, 7], [50, 7.5, 9.5], [58, 6, 7.5], [66, 10.5, 14], [75, 6, 8]]) tooth(x, t[0], lip(t[0]) - 0.8, t[1], t[2], -1.4, false);
      x.strokeStyle = 'rgba(20,3,5,0.9)'; x.lineWidth = 1; x.beginPath(); x.moveTo(-14, 6.5); x.bezierCurveTo(8, 9, 36, 9.4, 62, 5.6); x.lineTo(85, 4); x.stroke();
    });
    H.jaw = mkSprite(-14, -12, 108, 38, HS, (x) => {
      const path = () => { x.beginPath(); x.moveTo(-2, -1); x.lineTo(58, -2); x.lineTo(84, -3.4); x.bezierCurveTo(90, -2, 92, 3.6, 88, 7.4); x.bezierCurveTo(70, 14.4, 32, 15.2, 6, 11.6); x.bezierCurveTo(-4, 10, -9, 4, -2, -1); x.closePath(); };
      let gr = x.createLinearGradient(0, -3, 0, 14); gr.addColorStop(0, rgba(mixc(lo, pal.ember, 0.3), 1, 1.3)); gr.addColorStop(0.35, rgba(sc, 1, 0.9)); gr.addColorStop(1, rgba(mixc(pal.belly, pal.plate, 0.45), 1, 0.9)); path(); x.fillStyle = gr; x.fill();
      x.save(); path(); x.clip(); for (let i = 0; i < 9; i++) { x.strokeStyle = rgba(lo, 0.5); x.lineWidth = 0.7; x.beginPath(); x.moveTo(6 + i * 9, 5); x.lineTo(8 + i * 9, 16); x.stroke(); } x.strokeStyle = rgba(pal.ember, 0.5); x.lineWidth = 1.6; x.beginPath(); x.moveTo(-4, 12); x.bezierCurveTo(30, 16.6, 66, 14.4, 90, 7); x.stroke(); x.restore();
      path(); x.strokeStyle = 'rgba(20,3,5,0.95)'; x.lineWidth = 1.4; x.stroke();
      for (const t of [[22, 5, 6], [32, 5, 7.5], [43, 5, 6.5], [54, 5.5, 7], [64, 6, 9], [74, 6, 12]]) tooth(x, t[0], -2.2 - (t[0] - 30) * 0.012, t[1], t[2], 1.6, true);
    });
    return H;
  }

  /* ---- everything one palette needs, built once ---- */
  const KITS = {};
  function kitFor(name) {
    if (KITS[name]) return KITS[name]; const pal = PALETTES[name], k = { name, pal, pi: PAL_KEYS.indexOf(name), head: {} }; KITS[name] = k;
    k.flame = []; for (let b = 0; b < NB; b++) { const t = b / (NB - 1), c1 = ramp(pal, Math.max(0, t - 0.1)), c2 = ramp(pal, t), a = b >= NB - 2 ? 0.5 : 1; k.flame.push(radial(64, [[0, rgba(mulc(c1, 1.05), a)], [0.3, rgba(c2, 0.85 * a)], [0.65, rgba(c2, 0.35 * a)], [1, rgba(c2, 0)]])); }
    k.smoke = radial(64, [[0, rgba(mixc(pal.fire.smoke, [0, 0, 0], 0.3), 0.6)], [0.5, rgba(pal.fire.smoke, 0.28)], [1, rgba(pal.fire.smoke, 0)]]);
    k.glow = radial(128, [[0, rgba(pal.fire.mid, 0.5)], [0.35, rgba(pal.fire.mid, 0.2)], [1, rgba(pal.fire.deep, 0)]]);
    k.flash = radial(128, [[0, rgba(pal.fire.core, 1)], [0.22, rgba(pal.fire.hot, 0.75)], [0.55, rgba(pal.fire.mid, 0.25)], [1, rgba(pal.fire.deep, 0)]]);
    k.light = radial(128, [[0, rgba(pal.light, 0.6)], [0.5, rgba(pal.light, 0.22)], [1, rgba(pal.light, 0)]]);
    k.ring = radial(256, [[0, 'rgba(0,0,0,0)'], [0.74, rgba(pal.fire.deep, 0)], [0.88, rgba(pal.fire.hot, 0.7)], [0.94, rgba(pal.fire.core, 0.95)], [0.985, rgba(pal.fire.mid, 0.25)], [1, 'rgba(0,0,0,0)']]);
    k.ramp = []; for (let i = 0; i < 16; i++) k.ramp.push(rgba(ramp(pal, i / 15)));
    k.spark = []; for (let i = 0; i < 6; i++) k.spark.push(rgba(ramp(pal, i / 5 * 0.8)));
    k.spike = []; k.memb = []; k.vein = []; for (let i = 0; i < LITN; i++) { const t = i / (LITN - 1); k.spike.push(rgba(mixc(pal.spine, pal.light, t * 0.55), 1, 0.85 + 0.2 * t)); k.memb.push(rgba(mixc(pal.membrane, pal.light, t * 0.5), 0.36 + 0.2 * t)); k.vein.push(rgba(mixc(pal.vein, [255, 255, 255], t * 0.4), 0.4 + 0.3 * t)); }
    k.legFar = rgba(mixc(pal.scale, pal.lo, 0.55)); k.legNear = rgba(mixc(pal.scale, pal.lo, 0.12)); k.legHi = rgba(pal.hi, 0.5); k.claw = rgba(pal.spineHi); k.outline = 'rgba(14,2,4,0.95)'; k.spineEdge = rgba(pal.spineHi); k.spineDark = rgba(pal.spine, 1, 0.4);
    k.body = []; for (let t = 0; t < 3; t++) { const a = []; for (let s = 0; s < 4; s++) a.push(buildBodySprite(pal, t, s + 1)); k.body.push(a); }
    const [ac, ax] = mk(BODY.PW + 2 * BODY.M, BODY.PH); const g = ax.createRadialGradient(ac.width / 2, ac.height / 2, 2, ac.width / 2, ac.height / 2, ac.height * 0.55); g.addColorStop(0, 'rgba(0,0,0,0.6)'); g.addColorStop(0.6, 'rgba(0,0,0,0.3)'); g.addColorStop(1, 'rgba(0,0,0,0)'); ax.fillStyle = g; ax.fillRect(0, 0, ac.width, ac.height); k.ao = ac;
    return k;
  }
  const headFor = (kit, hsIdx) => kit.head[hsIdx] || (kit.head[hsIdx] = buildHead(kit.pal, hsIdx ? 3 : 1.5));

  /* ============================================================================================================================
   *  THE STAGE
   * ========================================================================================================================== */
  const N = 54, HC = 3000, FS = 0.5, MAXP = 2600;
  const MANE_A = [[-2, -25], [-10, -27], [-18, -25], [-26, -21], [-33, -16], [-40, -11], [-46, -6]];
  const DRAG = [0.032, 0.01, 0.045, 0.04, 0.08, 0.1], TURB = [0.55, 0.04, 0.3, 0.35, 0, 0];

  function create(canvas) {
    const g = canvas.getContext('2d'), dm = { W: 0, H: 0 }, gov = createGovernor(); let dpr = 1, raf = 0, last = 0, dead = false, manual = false, simT = 0, T = 0, fireAmt = 0, autoQ = true;
    const dragons = [], walls = [], balls = [], breaths = [], calms = [], ribbons = [], pool = createPool(MAXP), co = { x: 0, y: 0 }, pt = { x: 0, y: 0 };
    const RING_MAX = 24, rg = { x: new Float32Array(RING_MAX), y: new Float32Array(RING_MAX), r0: new Float32Array(RING_MAX), r1: new Float32Array(RING_MAX), t: new Float32Array(RING_MAX), l: new Float32Array(RING_MAX), pi: new Uint8Array(RING_MAX), n: 0 };
    let BL = null, bl = null, FL = null, fl = null, B1 = null, b1 = null, B2 = null, b2 = null; const paths = makePaths(dm);
    const reduced = () => !!(P.reduced || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches));
    const clock = () => (manual ? simT : performance.now());
    let sc0 = 1; const scOf = (s) => s * (Math.min(dm.W, dm.H) / 520 + 0.55);

    function fit() {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5); const r = canvas.getBoundingClientRect(); dm.W = Math.max(2, r.width); dm.H = Math.max(2, r.height); canvas.width = Math.round(dm.W * dpr); canvas.height = Math.round(dm.H * dpr);
      [BL] = mk(canvas.width, canvas.height); bl = BL.getContext('2d'); [FL] = mk(dm.W * FS, dm.H * FS); fl = FL.getContext('2d'); [B1] = mk(Math.ceil(dm.W / 8), Math.ceil(dm.H / 8)); b1 = B1.getContext('2d'); [B2] = mk(Math.ceil(dm.W / 24), Math.ceil(dm.H / 24)); b2 = B2.getContext('2d');
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; bl.imageSmoothingEnabled = true; bl.imageSmoothingQuality = 'high';
    }
    fit(); addEventListener('resize', fit);
    const kick = () => { if (!raf && !dead && !manual) { last = performance.now(); raf = requestAnimationFrame(frame); } };
    const busy = () => dragons.length > 0 || pool.n > 0 || walls.length > 0 || balls.length > 0 || breaths.length > 0 || calms.length > 0 || rg.n > 0 || ribbons.length > 0;

    /* ---- public: fly ---- */
    function fly(o) {
      o = o || {}; const palName = resolvePalette(o), kit = kitFor(palName), now = clock();
      let res = null; const prom = new Promise((r) => { res = r; });
      if (reduced()) { const p = (paths[o.path] || paths.swoop)(0.5, { x: 0, y: 0 }); calms.push({ t0: now, ms: Math.min(o.dur || 3200, 1600), x: p.x, y: p.y, r: Math.min(dm.W, dm.H) * 0.3 * (o.scale || 1), kit, res }); kick(); return prom; }
      const d = { f: typeof o.path === 'function' ? o.path : (paths[o.path] || paths.swoop), dur: o.dur || 3200, t0: now, scale: o.scale || 1, fire: o.fire === undefined ? [0.25, 0.75] : o.fire, alpha: o.alpha === undefined ? 1 : o.alpha, strength: o.strength || 1, trail: o.trail === undefined ? 1 : o.trail, kit, pal: kit.pal, pi: kit.pi,
        hx: new Float32Array(HC), hy: new Float32Array(HC), hn: 0, ang: 0, mouth: 0, res, S: createSpine(N), carry: 0, sparkC: 0, emC: 0, smokeC: 0, vx: 0, vy: 0, flip: 1, hsIdx: 1, mane: [], whisk: [], beard: [], rib: [], ready: false,
        lift: new Uint8Array(N), ov: new Uint8Array(N), lit: new Uint8Array(N), ord: new Int16Array(N), lights: [{ x: 0, y: 0, r: 1, i: 0 }, { x: 0, y: 0, r: 1, i: 0 }, { x: 0, y: 0, r: 1, i: 0 }, { x: 0, y: 0, r: 1, i: 0 }], bb: [0, 0, 0, 0], mouthPos: { x: 0, y: 0 }, seed: o.seed || ((Math.random() * 1e6) | 0) };
      d.S.zph = rnd(0, TAU); d.f(0, pt); const a0 = { x: pt.x, y: pt.y }; d.f(0.02, pt); d.ang = Math.atan2(pt.y - a0.y, pt.x - a0.x);
      for (let i = 0; i < MANE_A.length; i++) d.mane.push(createChain(9, 6)); for (let i = 0; i < 2; i++) d.whisk.push(createChain(13, 8)); for (let i = 0; i < 2; i++) d.beard.push(createChain(8, 5));
      d.flip = Math.cos(d.ang) < 0 ? -1 : 1; d.hflip = d.flip; for (const s of [d.S]) { s.s.fill(d.flip); s.sd.fill(d.flip); }
      const rs = [[N - 1, 22, 60, 1.1], [Math.round(N * 0.6), 14, 46, 0.8], [11, 9, 36, 0.6]]; for (const q of rs) { const r = newRibbon(kit, q[0], q[1], q[2], q[3]); d.rib.push(r); }
      dragons.push(d); kick(); return prom;
    }
    function newRibbon(kit, joint, w, maxAge, power) { const M = 36, r = { kit, joint, w, maxAge, power, n: 0, x: new Float32Array(M), y: new Float32Array(M), vx: new Float32Array(M), vy: new Float32Array(M), age: new Float32Array(M), geo: createRibbonGeo(M), live: true, M, acc: 0 }; ribbons.push(r); return r; }
    function wall(ms, strength, palette) { const wk = kitFor(PALETTES[palette] ? palette : 'crimson'); let res = null; const prom = new Promise((r) => { res = r; }); if (reduced()) { calms.push({ t0: clock(), ms: Math.min(ms || 2000, 1400), x: dm.W / 2, y: dm.H * 1.02, r: dm.W * 0.6, kit: wk, res, wide: true }); kick(); return prom; } walls.push({ t0: clock(), ms: ms || 2000, k: strength || 1, res, pi: wk.pi }); kick(); return prom; }
    function fireball(x, y, o) {
      o = o || {}; const kit = kitFor(resolvePalette(o)), s = (o.size || 1) * (Math.min(dm.W, dm.H) / 520 + 0.55), q = Math.max(0.35, gov.q);
      if (reduced()) { calms.push({ t0: clock(), ms: 1200, x, y, r: 90 * s, kit, res: null }); kick(); return; }
      const pi = kit.pi, cap = gov.budget(MAXP);
      pool.add(K_FLASH, x, y, 0, 0, 14, 90 * s, 1, 0, pi, cap); pool.add(K_FLASH, x, y, 0, 0, 22, 140 * s, 0.7, 0, pi, cap);
      for (let i = 0; i < 62 * q; i++) { const a = rnd(0, TAU), v = rnd(0.6, 1) * rnd(2, 9) * s * 0.7; pool.add(K_FLAME, x + Math.cos(a) * rnd(0, 8 * s), y + Math.sin(a) * rnd(0, 8 * s), Math.cos(a) * v, Math.sin(a) * v - 0.8, rnd(30, 62), rnd(9, 22) * s, rnd(0.6, 0.95), -0.03, pi, cap); }
      for (let i = 0; i < 70 * q; i++) { const a = rnd(0, TAU), v = rnd(3, 15) * s * 0.7; pool.add(K_SPARK, x, y, Math.cos(a) * v, Math.sin(a) * v - 2, rnd(34, 80), rnd(1, 2.2) * s, 1, 0.13, pi, cap); }
      for (let i = 0; i < 16 * q; i++) { const a = rnd(0, TAU), v = rnd(0.5, 3.4) * s; pool.add(K_EMBER, x, y, Math.cos(a) * v, Math.sin(a) * v - 1.4, rnd(70, 150), rnd(2.5, 6) * s, 1, -0.012, pi, cap); }
      for (let i = 0; i < 14 * q; i++) { const a = rnd(0, TAU), v = rnd(0.3, 2) * s; pool.add(K_SMOKE, x + Math.cos(a) * 14 * s, y + Math.sin(a) * 10 * s, Math.cos(a) * v, Math.sin(a) * v * 0.5 - 0.5, rnd(70, 130), rnd(22, 46) * s, rnd(0.5, 0.9), -0.02, pi, cap); }
      pool.add(K_GLOW, x, y, 0, 0, 150, 150 * s, 0.55, 0, pi, cap); pool.add(K_GLOW, x, y, 0, 0, 90, 220 * s, 0.25, 0, pi, cap);
      addRing(x, y, 14 * s, 280 * s, 36, pi); addRing(x, y, 8 * s, 170 * s, 26, pi); balls.push({ x, y, t0: clock(), s, kit }); kick();
    }
    function addRing(x, y, r0, r1, life, pi) { if (rg.n >= RING_MAX) return; const i = rg.n++; rg.x[i] = x; rg.y[i] = y; rg.r0[i] = r0; rg.r1[i] = r1; rg.t[i] = 0; rg.l[i] = life; rg.pi[i] = pi; }
    function breathe(x, y, ang, ms, o) { o = o || {}; let res = null; const prom = new Promise((r) => { res = r; }); breaths.push({ x, y, ang, t0: clock(), ms: ms || 1500, kit: kitFor(resolvePalette(o)), scale: o.scale || 1, power: o.power || 1, res, c: 0, sc: 0 }); kick(); return prom; }
    function stop() {
      dead = true; dragons.splice(0).forEach((d) => d.res && d.res()); walls.splice(0).forEach((w) => w.res && w.res()); breaths.splice(0).forEach((b) => b.res && b.res()); calms.splice(0).forEach((c) => c.res && c.res());
      balls.length = 0; ribbons.length = 0; pool.clear(); rg.n = 0; cancelAnimationFrame(raf); raf = 0; removeEventListener('resize', fit); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height); BL = FL = B1 = B2 = bl = fl = b1 = b2 = null;
    }

    /* ---- emitters ---- */
    function emitBreath(x, y, ang, dt, k, pw, kit, carry) {
      const q = Math.max(0.3, gov.q), cap = gov.budget(MAXP), pi = kit.pi, ca = Math.cos(ang), sa = Math.sin(ang);
      carry.c = (carry.c || 0) + 7.5 * dt * q * pw; let n = carry.c | 0; carry.c -= n;
      while (n-- > 0) { const half = rnd(-1, 1) * rnd(0.06, 0.34), a = ang + half, v = rnd(8, 17) * k, tt = rnd(0, dt); pool.add(K_FLAME, x + Math.cos(a) * v * tt, y + Math.sin(a) * v * tt, Math.cos(a) * v, Math.sin(a) * v, rnd(30, 56), rnd(9, 19) * k, rnd(0.65, 1), -0.02, pi, cap); }
      carry.core = (carry.core || 0) + 1.4 * dt * q * pw; let m = carry.core | 0; carry.core -= m; while (m-- > 0) { const a = ang + rnd(-0.04, 0.04), v = rnd(14, 22) * k; pool.add(K_FLAME, x, y, Math.cos(a) * v, Math.sin(a) * v, rnd(14, 26), rnd(6, 11) * k, 1, 0, pi, cap); }
      carry.sp = (carry.sp || 0) + 1.7 * dt * q * pw; let s = carry.sp | 0; carry.sp -= s; while (s-- > 0) { const a = ang + rnd(-0.5, 0.5), v = rnd(9, 24) * k; pool.add(K_SPARK, x, y, Math.cos(a) * v, Math.sin(a) * v, rnd(26, 64), rnd(0.9, 1.8) * Math.max(0.8, k * 0.7), 1, 0.1, pi, cap); }
      carry.em = (carry.em || 0) + 0.35 * dt * q * pw; let e = carry.em | 0; carry.em -= e; while (e-- > 0) { const a = ang + rnd(-0.6, 0.6), v = rnd(2, 8) * k; pool.add(K_EMBER, x, y, Math.cos(a) * v, Math.sin(a) * v, rnd(60, 130), rnd(2, 4.5) * Math.max(0.8, k * 0.7), 1, -0.015, pi, cap); }
      carry.sm = (carry.sm || 0) + 0.3 * dt * q * pw; let b = carry.sm | 0; carry.sm -= b; while (b-- > 0) { const a = ang + rnd(-0.3, 0.3), v = rnd(3, 8) * k; pool.add(K_SMOKE, x + ca * 60 * k, y + sa * 60 * k, Math.cos(a) * v, Math.sin(a) * v - 0.4, rnd(60, 110), rnd(20, 36) * k, rnd(0.4, 0.8), -0.03, pi, cap); }
      pool.add(K_FLASH, x, y, 0, 0, 5, 22 * k, 0.28 * pw, 0, pi, cap);
    }

    /* ---- simulation ---- */
    function headPt(d, lx, ly, out) { const hs = d.hs, ca = Math.cos(d.ang), sa = Math.sin(d.ang), fy = d.hflip, px = d.S.x[0], py = d.S.y[0]; out.x = px + hs * (ca * lx - sa * ly * fy); out.y = py + hs * (sa * lx + ca * ly * fy); return out; }
    const hp = { x: 0, y: 0 };
    function updateDragon(d, dt, now) {
      const W = dm.W, H = dm.H, p = (now - d.t0) / d.dur, sc = scOf(d.scale), S = d.S, feat = gov.features(); d.sc = sc; d.hs = sc * 0.9;
      d.f(clamp(p, 0, 1), pt); const hn = d.hn, lx = hn ? d.hx[hn - 1] : pt.x - 1, ly = hn ? d.hy[hn - 1] : pt.y;
      if (!hn || Math.hypot(pt.x - lx, pt.y - ly) > 0.5) { if (d.hn >= HC) { d.hx.copyWithin(0, HC - 1400, HC); d.hy.copyWithin(0, HC - 1400, HC); d.hn = 1400; } d.hx[d.hn] = pt.x; d.hy[d.hn] = pt.y; d.hn++; }
      d.vx += ((pt.x - lx) / Math.max(dt, 0.2) - d.vx) * 0.3; d.vy += ((pt.y - ly) / Math.max(dt, 0.2) - d.vy) * 0.3;
      if (d.hn > 6) { const a = d.hn - 1, b = Math.max(0, d.hn - 7); const ta = Math.atan2(d.hy[a] - d.hy[b], d.hx[a] - d.hx[b]); let da = ta - d.ang; da = Math.atan2(Math.sin(da), Math.cos(da)); d.ang += da * Math.min(1, 0.4 * dt); }
      const breathing = d.fire && p >= d.fire[0] && p <= d.fire[1]; d.mouth += ((breathing ? 0.46 : 0.07 + 0.05 * Math.sin(now / 200)) - d.mouth) * Math.min(1, 0.2 * dt);
      resampleSpine(d.hx, d.hy, d.hn, 9.5 * sc, N, S.x, S.y, d.ang); spineFrames(S, sc, now); d.hflip += ((S.sd[1] < 0 ? -1 : 1) - (d.hflip === undefined ? 1 : d.hflip)) * 0.2; if (d.hflip === undefined || isNaN(d.hflip)) d.hflip = 1;
      d.hsIdx = d.hs > 1.5 ? 1 : 0;
      // body bbox + crossings (depth order) + fire light on the body
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (let i = 0; i < N; i++) { const x = S.x[i], y = S.y[i]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } const pad = 118 * d.hs; d.bb[0] = x0 - pad; d.bb[1] = y0 - pad; d.bb[2] = x1 + pad; d.bb[3] = y1 + pad;
      d.lift.fill(0); d.ov.fill(0); for (let i = 0; i < N - 10; i++) for (let j = i + 10; j < N; j++) { const dx = S.x[i] - S.x[j], dy = S.y[i] - S.y[j], rr = (S.r[i] + S.r[j]) * 0.82; if (dx * dx + dy * dy < rr * rr) { d.ov[i] = d.ov[j] = 1; if (S.z[j] > S.z[i]) d.lift[j] = 1; } }
      for (let i = N - 1; i >= 0; i--) if (d.lift[i]) { if (i > 0) d.lift[i - 1] = d.lift[i - 1] || 2; if (i < N - 1) d.lift[i + 1] = d.lift[i + 1] || 2; } for (let i = 0; i < N; i++) if (d.lift[i] === 2) d.lift[i] = 1;
      let k = 0; for (let i = N - 2; i >= 0; i--) if (!d.lift[i]) d.ord[k++] = i; d.nA = k; for (let i = N - 2; i >= 0; i--) if (d.lift[i]) d.ord[k++] = i; d.nord = k;
      const Ls = d.lights, fl0 = 0.6 + 0.4 * Math.sin(now / 70 + d.seed) * Math.sin(now / 113);
      headPt(d, 90, 2, d.mouthPos); Ls[0].x = S.x[0]; Ls[0].y = S.y[0]; Ls[0].r = 170 * d.hs; Ls[0].i = 0.34 * fl0 + 0.3 * d.mouth; Ls[1].x = d.mouthPos.x; Ls[1].y = d.mouthPos.y; Ls[1].r = 250 * d.hs; Ls[1].i = breathing ? 1.1 * fl0 : 0;
      Ls[2].x = S.x[N - 1]; Ls[2].y = S.y[N - 1]; Ls[2].r = 150 * d.hs; Ls[2].i = 0.5 * d.trail; Ls[3].i = 0;
      for (const b of balls) { const age = (now - b.t0) / 700; if (age < 1) { Ls[3].x = b.x; Ls[3].y = b.y; Ls[3].r = 420 * b.s; Ls[3].i = 1.2 * (1 - age); } }
      for (let i = 0; i < N; i++) { let v = 0; for (let l = 0; l < 4; l++) { const L = Ls[l]; if (L.i <= 0) continue; const dx = S.x[i] - L.x, dy = S.y[i] - L.y, f = 1 - Math.sqrt(dx * dx + dy * dy) / L.r; if (f > 0) v += L.i * f * f; } d.lit[i] = clamp((v * LITN) | 0, 0, LITN - 1); }
      // chains: mane (living flame), whiskers, beard
      const hs = d.hs, tim = now / 1000;
      for (let i = 0; i < MANE_A.length; i++) { const c = d.mane[i]; c.len = (6 + i * 0.3) * hs * 0.95; headPt(d, MANE_A[i][0], MANE_A[i][1], hp); if (!d.ready) resetChain(c, hp.x, hp.y, -Math.cos(d.ang), -Math.sin(d.ang)); curl(hp.x * 0.01 + tim * 0.8, hp.y * 0.01 + i, co); const sp = (i - 3) * 0.1, ca0 = Math.cos(d.ang), sa0 = Math.sin(d.ang); stepChain(c, hp.x, hp.y, dt, { ph: tim * 5 + i, damp: 0.9, gy: -0.07 * hs + co.y * 0.2 * hs, gx: co.x * 0.4 * hs, jy: 0.14 * hs, jx: 0.1 * hs, stiff: 0.06, rx: -ca0 - sa0 * sp * d.hflip, ry: -sa0 + ca0 * sp * d.hflip - 0.2 }); }
      for (let i = 0; i < 2; i++) { const c = d.whisk[i]; c.len = (8.2 - i * 0.6) * hs; headPt(d, 82 - i * 3, -1 + i * 3, hp); const wa = d.ang + (i ? 0.5 : -0.4) * d.hflip; if (!d.ready) resetChain(c, hp.x, hp.y, Math.cos(wa), Math.sin(wa)); stepChain(c, hp.x, hp.y, dt, { ph: tim * 3 + i * 2, damp: 0.95, gx: -d.vx * 0.03, gy: 0.02 * hs - d.vy * 0.03, jx: 0.16 * hs, jy: 0.2 * hs, stiff: 0.05, rx: Math.cos(wa), ry: Math.sin(wa) }); }
      for (let i = 0; i < 2; i++) { const c = d.beard[i]; c.len = (5.6 - i * 0.6) * hs; headPt(d, 66 - i * 6, 14 + i * 1.5, hp); if (!d.ready) resetChain(c, hp.x, hp.y, -Math.cos(d.ang), -Math.sin(d.ang) + 0.3); stepChain(c, hp.x, hp.y, dt, { ph: tim * 3 + i * 3, damp: 0.92, gy: 0.05 * hs, jx: 0.08 * hs, jy: 0.1 * hs, stiff: 0.03, rx: -Math.cos(d.ang), ry: -Math.sin(d.ang) + 0.4 }); }
      d.ready = true;
      // fire: breath cone, nostril smoke, mane embers, shed sparks
      const q = Math.max(0.3, gov.q), cap = gov.budget(MAXP), kit = d.kit, pi = kit.pi;
      if (breathing) emitBreath(d.mouthPos.x, d.mouthPos.y, d.ang, dt, hs * 0.62, d.strength, kit, d);
      d.smokeC += 0.07 * dt * q; if (d.smokeC > 1) { d.smokeC = 0; headPt(d, 83, -8, hp); pool.add(K_SMOKE, hp.x, hp.y, d.vx * 0.2 + rnd(-0.3, 0.3), d.vy * 0.2 - rnd(0.3, 0.8), rnd(40, 70), rnd(5, 9) * hs, 0.5, -0.02, pi, cap); }
      d.emC += (0.5 + 1.1 * d.trail) * dt * q; while (d.emC >= 1) { d.emC -= 1; const j = 3 + ((Math.random() * (N - 6)) | 0), sd = S.s[j], ex = S.x[j] + S.nx[j] * sd * S.r[j], ey = S.y[j] + S.ny[j] * sd * S.r[j];
        if (Math.random() < 0.55) pool.add(K_EMBER, ex, ey, d.vx * 0.15 + S.nx[j] * sd * rnd(0.2, 1.6), d.vy * 0.15 + S.ny[j] * sd * rnd(0.2, 1.6) - 0.4, rnd(40, 100), rnd(1.6, 3.6) * hs, 1, -0.015, pi, cap);
        else pool.add(K_SPARK, ex, ey, d.vx * 0.2 + rnd(-1.5, 1.5), d.vy * 0.2 + rnd(-1.5, 0.5), rnd(24, 52), rnd(0.8, 1.5) * Math.max(0.8, hs * 0.5), 1, 0.06, pi, cap); }
      d.carry += 0.9 * dt * q * d.trail; while (d.carry >= 1) { d.carry -= 1; const j = N - 1 - ((Math.random() * 4) | 0); pool.add(K_FLAME, S.x[j] + rnd(-3, 3), S.y[j] + rnd(-3, 3), d.vx * 0.25 + rnd(-0.6, 0.6), d.vy * 0.25 - rnd(0.1, 0.7), rnd(24, 46), rnd(6, 12) * hs, 0.7, -0.04, pi, cap); }
      for (let i = 0; i < MANE_A.length; i += 2) if (Math.random() < 0.12 * dt * q) { const c = d.mane[i], e = c.n - 1; pool.add(K_FLAME, c.x[e], c.y[e], d.vx * 0.2, d.vy * 0.2 - 0.4, rnd(18, 32), rnd(4, 8) * hs, 0.7, -0.05, pi, cap); }
      for (const r of d.rib) { r.srcx = S.x[r.joint]; r.srcy = S.y[r.joint]; r.vx0 = d.vx; r.vy0 = d.vy; r.on = d.trail > 0 && p < 1.0; }
      return p;
    }
    function updateRibbons(dt, now) {
      const T3 = now * 0.0007;
      for (let ri = ribbons.length - 1; ri >= 0; ri--) {
        const r = ribbons[ri], M = r.M; let n = r.n;
        for (let i = 0; i < n; i++) { r.age[i] += dt; curl(r.x[i] * 0.009 + T3 * 1.2, r.y[i] * 0.009 - T3, co); const k = r.age[i] / r.maxAge, tb = 0.9 + 2.6 * k; r.vx[i] = r.vx[i] * (1 - 0.06 * dt) + co.x * 0.22 * dt; r.vy[i] = r.vy[i] * (1 - 0.06 * dt) + co.y * 0.22 * dt - 0.05 * dt; r.x[i] += (r.vx[i] + co.x * tb * 0.35) * dt; r.y[i] += (r.vy[i] + co.y * tb * 0.35) * dt; }
        while (n > 0 && r.age[0] > r.maxAge) { r.x.copyWithin(0, 1, n); r.y.copyWithin(0, 1, n); r.vx.copyWithin(0, 1, n); r.vy.copyWithin(0, 1, n); r.age.copyWithin(0, 1, n); n--; }
        if (r.on && gov.features().ribbons) { r.acc += dt; if (r.acc >= 0.7) { r.acc = 0; if (n >= M) { r.x.copyWithin(0, 1, n); r.y.copyWithin(0, 1, n); r.vx.copyWithin(0, 1, n); r.vy.copyWithin(0, 1, n); r.age.copyWithin(0, 1, n); n--; } r.x[n] = r.srcx; r.y[n] = r.srcy; r.vx[n] = r.vx0 * 0.1; r.vy[n] = r.vy0 * 0.1; r.age[n] = 0; n++; } }
        r.n = n; if (!r.on && n === 0) ribbons.splice(ri, 1);
      }
    }
    function updatePool(dt, now) {
      const p = pool, T3 = now * 0.0007, W = dm.W, H = dm.H;
      for (let i = p.n - 1; i >= 0; i--) {
        const life = p.life[i] - dt; if (life <= 0) { p.remove(i); continue; } p.life[i] = life; const k = 1 - life / p.maxl[i], kind = p.kind[i]; let vx = p.vx[i], vy = p.vy[i];
        const tb = TURB[kind]; if (tb) { curl(p.x[i] * 0.011 + T3 * 1.3 + p.seed[i], p.y[i] * 0.011 - T3, co); const m = tb * dt * (0.3 + k * 1.1); vx += co.x * m; vy += co.y * m; }
        const f = 1 - DRAG[kind] * dt; vx *= f; vy = vy * f + p.g[i] * dt; p.vx[i] = vx; p.vy[i] = vy; p.x[i] += vx * dt; p.y[i] += vy * dt;
        if (p.x[i] < -300 || p.x[i] > W + 300 || p.y[i] < -300 || p.y[i] > H + 400) p.remove(i);
      }
      for (let i = rg.n - 1; i >= 0; i--) { rg.t[i] += dt; if (rg.t[i] >= rg.l[i]) { const l = --rg.n; if (i !== l) { rg.x[i] = rg.x[l]; rg.y[i] = rg.y[l]; rg.r0[i] = rg.r0[l]; rg.r1[i] = rg.r1[l]; rg.t[i] = rg.t[l]; rg.l[i] = rg.l[l]; rg.pi[i] = rg.pi[l]; } } }
    }
    function update(dt, now) {
      T = now; const q = Math.max(0.3, gov.q), cap = gov.budget(MAXP), W = dm.W, H = dm.H;
      for (let di = dragons.length - 1; di >= 0; di--) { const d = dragons[di], p = updateDragon(d, dt, now); if (p >= 1.02) { dragons.splice(di, 1); for (const r of d.rib) r.on = false; d.res && d.res(); } }
      for (let i = walls.length - 1; i >= 0; i--) {
        const w = walls[i], t = now - w.t0; if (t > w.ms) { walls.splice(i, 1); w.res && w.res(); continue; } const env = Math.min(1, t / 350, (w.ms - t) / 500), pi = w.pi; w.c = (w.c || 0) + W / 30 * env * w.k * Math.min(dt, 1.5) * q; let n = w.c | 0; w.c -= n;
        while (n-- > 0) { const x = rnd(-10, W + 10); pool.add(K_FLAME, x, H + 10, rnd(-0.6, 0.6), -rnd(3, 8.5) * (0.6 + env * 0.6), rnd(34, 72), rnd(14, 30), 0.55, -0.05, pi, cap); }
        w.e = (w.e || 0) + W / 140 * env * dt * q; let e = w.e | 0; w.e -= e; while (e-- > 0) pool.add(K_EMBER, rnd(0, W), H + 4, rnd(-1.2, 1.2), -rnd(2, 6), rnd(70, 150), rnd(2, 4.5), 1, -0.012, pi, cap);
        if (Math.random() < 0.5 * env * dt) pool.add(K_GLOW, rnd(0, W), H - rnd(0, 40), 0, -0.4, rnd(40, 80), rnd(120, 220), 0.5 * env, 0, pi, cap);
        if (Math.random() < 0.12 * env * dt * q) pool.add(K_SMOKE, rnd(0, W), H - 30, rnd(-0.5, 0.5), -rnd(1, 2.5), rnd(60, 110), rnd(30, 56), 0.5, -0.03, pi, cap);
      }
      for (let i = breaths.length - 1; i >= 0; i--) { const b = breaths[i], t = now - b.t0; if (t > b.ms) { breaths.splice(i, 1); b.res && b.res(); continue; } const env = Math.min(1, t / 200, (b.ms - t) / 250); emitBreath(b.x, b.y, b.ang, dt, 1.4 * b.scale * (Math.min(W, H) / 520 + 0.55) * 0.6, b.power * env, b.kit, b); }
      for (let i = balls.length - 1; i >= 0; i--) if (now - balls[i].t0 > 900) balls.splice(i, 1);
      for (let i = calms.length - 1; i >= 0; i--) if (now - calms[i].t0 > calms[i].ms) { const c = calms.splice(i, 1)[0]; c.res && c.res(); }
      updateRibbons(dt, now); updatePool(dt, now);
    }

    /* ---- rendering ---- */
    const sT = (ctx, a, b, c, d, e, f) => ctx.setTransform(a * dpr, b * dpr, c * dpr, d * dpr, e * dpr, f * dpr);
    function drawLeg(c, d, i, far) {
      const S = d.S, kit = d.kit, s = S.s[i], sd = Math.abs(S.sd[i]), r = S.r[i], vx = -S.nx[i] * s, vy = -S.ny[i] * s, tx = S.tx[i], ty = S.ty[i], sw = Math.sin(T * 0.009 + i * 1.3 + (far ? 1.7 : 0)) * 0.3;
      const hx = S.x[i] + vx * r * 0.5 + (far ? tx * r * 0.6 : 0), hy = S.y[i] + vy * r * 0.5 + (far ? ty * r * 0.6 : 0), L1 = r * 1.35 * (0.6 + 0.4 * sd), L2 = r * 1.15 * (0.6 + 0.4 * sd);
      const a1 = 1.4 + sw * 0.5, dx1 = vx * Math.cos(a1) - tx * Math.sin(a1), dy1 = vy * Math.cos(a1) - ty * Math.sin(a1), kx = hx + dx1 * L1, ky = hy + dy1 * L1, a2 = a1 - 0.95 + sw * 0.5, dx2 = vx * Math.cos(a2) - tx * Math.sin(a2), dy2 = vy * Math.cos(a2) - ty * Math.sin(a2), fx = kx + dx2 * L2, fy = ky + dy2 * L2;
      const limb = (ax, ay, bx, by, w0, w1, col) => { const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L; c.beginPath(); c.moveTo(ax + nx * w0, ay + ny * w0); c.lineTo(bx + nx * w1, by + ny * w1); c.lineTo(bx - nx * w1, by - ny * w1); c.lineTo(ax - nx * w0, ay - ny * w0); c.closePath(); c.fillStyle = col; c.fill(); };
      c.lineJoin = 'round'; c.lineCap = 'round'; c.strokeStyle = kit.outline; c.lineWidth = 2.4;
      const base = far ? kit.legFar : kit.legNear;
      for (let pass = 0; pass < 2; pass++) { const wk = pass ? 0.8 : 1; limb(hx, hy, kx, ky, r * 0.4 * wk, r * 0.24 * wk, pass ? base : kit.outline); limb(kx, ky, fx, fy, r * 0.24 * wk, r * 0.13 * wk, pass ? base : kit.outline); c.fillStyle = pass ? base : kit.outline; c.beginPath(); c.arc(kx, ky, r * 0.33 * wk, 0, TAU); c.fill(); c.beginPath(); c.arc(hx, hy, r * 0.52 * wk, 0, TAU); c.fill(); }
      if (!far) { c.strokeStyle = kit.legHi; c.lineWidth = r * 0.12; c.beginPath(); c.moveTo(hx - vx * r * 0.2 - tx * r * 0.2, hy - vy * r * 0.2 - ty * r * 0.2); c.lineTo(kx - vx * r * 0.14, ky - vy * r * 0.14); c.lineTo(fx - vx * r * 0.08, fy - vy * r * 0.08); c.stroke(); c.strokeStyle = 'rgba(0,0,0,0.28)'; c.lineWidth = r * 0.18; c.beginPath(); c.moveTo(hx + vx * r * 0.25, hy + vy * r * 0.25); c.lineTo(kx + vx * r * 0.18, ky + vy * r * 0.18); c.stroke(); }
      c.fillStyle = kit.spike[2]; c.beginPath(); c.moveTo(kx, ky); c.lineTo(kx - tx * r * 0.5 + vx * r * 0.1, ky - ty * r * 0.5 + vy * r * 0.1); c.lineTo(kx + vx * r * 0.28, ky + vy * r * 0.28); c.closePath(); c.fill();
      c.fillStyle = kit.legNear; c.beginPath(); c.arc(fx, fy, r * 0.2, 0, TAU); c.fill();
      c.strokeStyle = kit.claw; c.lineWidth = Math.max(1, r * 0.075); for (let k = -1; k <= 1; k++) { const a3 = a2 + k * 0.42, cx = vx * Math.cos(a3) - tx * Math.sin(a3), cy = vy * Math.cos(a3) - ty * Math.sin(a3); c.beginPath(); c.moveTo(fx, fy); c.quadraticCurveTo(fx + cx * r * 0.4, fy + cy * r * 0.4, fx + cx * r * 0.6 - tx * r * 0.14, fy + cy * r * 0.6 - ty * r * 0.14); c.stroke(); }
    }
    function drawSpike(c, d, i) {
      const S = d.S, kit = d.kit, j = i + 2, sd = S.sd[i], s = S.s[i]; if (j >= N - 3) return; const ha = Math.abs(sd); if (ha < 0.05) return;
      const lv = d.lit[i], r0 = S.r[i], r1 = S.r[j], prof = 0.55 + 0.45 * Math.exp(-Math.pow((i - 8) / 14, 2)) + 0.2 * Math.sin(i * 1.7), h0 = r0 * (0.5 + 0.75 * prof) * ha, h1 = r1 * (0.5 + 0.75 * prof) * ha;
      const d0x = S.nx[i] * s, d0y = S.ny[i] * s, d1x = S.nx[j] * s, d1y = S.ny[j] * s, bx0 = S.x[i] + d0x * r0 * 0.9, by0 = S.y[i] + d0y * r0 * 0.9, bx1 = S.x[j] + d1x * r1 * 0.9, by1 = S.y[j] + d1y * r1 * 0.9;
      const sw0 = h0 * 0.5, sw1 = h1 * 0.5, tx0 = bx0 - S.tx[i] * sw0 + d0x * h0, ty0 = by0 - S.ty[i] * sw0 + d0y * h0, tx1 = bx1 - S.tx[j] * sw1 + d1x * h1, ty1 = by1 - S.ty[j] * sw1 + d1y * h1;
      if (gov.features().detail) {
        c.fillStyle = kit.memb[lv]; c.beginPath(); c.moveTo(bx0, by0); c.lineTo(tx0, ty0); c.quadraticCurveTo((tx0 + tx1) / 2 + (bx0 - tx0 + bx1 - tx1) * 0.18, (ty0 + ty1) / 2 + (by0 - ty0 + by1 - ty1) * 0.18, tx1, ty1); c.lineTo(bx1, by1); c.closePath(); c.fill();
        c.strokeStyle = kit.vein[lv]; c.lineWidth = 0.7; c.beginPath(); c.moveTo((bx0 + bx1) / 2, (by0 + by1) / 2); c.lineTo((tx0 * 0.5 + tx1 * 0.5 + bx0 * 0.2 + bx1 * 0.2) * 0.77, (ty0 * 0.5 + ty1 * 0.5 + by0 * 0.2 + by1 * 0.2) * 0.77); c.moveTo(bx0 * 0.7 + bx1 * 0.3, by0 * 0.7 + by1 * 0.3); c.lineTo(tx0 * 0.45 + tx1 * 0.55 + (bx0 - tx0) * 0.35, ty0 * 0.45 + ty1 * 0.55 + (by0 - ty0) * 0.35); c.stroke();
      }
      const w0 = r0 * 0.34; c.beginPath(); c.moveTo(bx0 - S.tx[i] * w0, by0 - S.ty[i] * w0); c.lineTo(tx0, ty0); c.lineTo(bx0 + S.tx[i] * w0 * 0.9, by0 + S.ty[i] * w0 * 0.9); c.closePath(); c.fillStyle = kit.spike[lv]; c.fill(); c.strokeStyle = kit.spineDark; c.lineWidth = 0.8; c.stroke();
      c.strokeStyle = kit.spineEdge; c.lineWidth = 0.9; c.beginPath(); c.moveTo(bx0 + S.tx[i] * w0 * 0.7, by0 + S.ty[i] * w0 * 0.7); c.lineTo(tx0 + S.tx[i] * 0.4, ty0 + S.ty[i] * 0.4); c.stroke();
    }
    function drawSegment(c, d, i, kit) {
      const S = d.S, x0 = S.x[i], y0 = S.y[i], x1 = S.x[i + 1], y1 = S.y[i + 1], z = (S.z[i] + S.z[i + 1]) * 0.5, r = (S.r[i] + S.r[i + 1]) * 0.5 * (1 + 0.08 * z), s = S.s[i];
      const nx = (S.nx[i] + S.nx[i + 1]) * 0.5, ny = (S.ny[i] + S.ny[i + 1]) * 0.5, nl = Math.hypot(nx, ny) || 1, dx = nx / nl * s, dy = ny / nl * s; // dorsal direction
      const tone = i < 14 ? 0 : i < 34 ? 1 : 2, spr = kit.body[tone][(i >> 1) & 3], PW = BODY.PW, M = BODY.M, PH = BODY.PH;
      if (d.ov[i]) { sT(c, (x1 - x0) / PW * 1.5, (y1 - y0) / PW * 1.5, -dx * 1.8 * r / PH, -dy * 1.8 * r / PH, x0 + dx * 1.45 * r - (x1 - x0) * 0.25, y0 + dy * 1.45 * r - (y1 - y0) * 0.25); c.globalCompositeOperation = 'source-atop'; c.globalAlpha = 0.55; c.drawImage(kit.ao, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; }
      sT(c, (x1 - x0) / PW, (y1 - y0) / PW, -dx * 2 * r / PH, -dy * 2 * r / PH, x0 + dx * r - (x1 - x0) * M / PW, y0 + dy * r - (y1 - y0) * M / PW); c.drawImage(spr, 0, 0); sT(c, 1, 0, 0, 1, 0, 0);
    }
    function drawDragon(d, now) {
      const kit = d.kit, S = d.S, c = bl, bb = d.bb; if (!d.ready) return;
      const bx = Math.max(0, Math.floor(bb[0])), by = Math.max(0, Math.floor(bb[1])), bw = Math.min(dm.W, Math.ceil(bb[2])) - bx, bh = Math.min(dm.H, Math.ceil(bb[3])) - by; if (bw <= 2 || bh <= 2) return;
      c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; c.clearRect(Math.floor(bx * dpr) - 1, Math.floor(by * dpr) - 1, Math.ceil(bw * dpr) + 3, Math.ceil(bh * dpr) + 3); sT(c, 1, 0, 0, 1, 0, 0);
      const feat = gov.features(), legs = [[12, true], [13, false], [31, true], [32, false]];
      for (let k = 0; k < d.nord; k++) {
        const i = d.ord[k]; for (let grp = 0; grp < 2; grp++) if (k === (grp ? d.nA : 0) && (grp ? d.nord : d.nA) > k) { const end = grp ? d.nord : d.nA; c.lineCap = 'round'; c.strokeStyle = kit.outline; for (let m = k; m < end; m++) { const j = d.ord[m], rr = (S.r[j] + S.r[j + 1]) * 0.5 * (1 + 0.08 * (S.z[j] + S.z[j + 1]) * 0.5); c.lineWidth = 2 * rr + 2.6; c.beginPath(); c.moveTo(S.x[j], S.y[j]); c.lineTo(S.x[j + 1], S.y[j + 1]); c.stroke(); } } if (feat.detail) for (const l of legs) if (l[1] && l[0] === i) { sT(c, 1, 0, 0, 1, 0, 0); drawLeg(c, d, i, true); }
        drawSegment(c, d, i, kit); sT(c, 1, 0, 0, 1, 0, 0);
        if ((i & 1) === 0) drawSpike(c, d, i);
        if (feat.detail) for (const l of legs) if (!l[1] && l[0] === i) drawLeg(c, d, i, false);
      }
      // tail tuft (a small flame comb) is the ribbon source, so only a dark tip here
      const hs = d.hs, hk = headFor(kit, d.hsIdx), hsz = hs, ca = Math.cos(d.ang), sa = Math.sin(d.ang), fy = d.hflip, hx = S.x[0], hy = S.y[0];
      const headT = () => sT(c, ca * hsz, sa * hsz, -sa * hsz * fy, ca * hsz * fy, hx, hy); const spr = (s) => c.drawImage(s.c, s.X0, s.Y0, s.w, s.h);
      headT(); spr(hk.frill); spr(hk.horns);
      c.save(); // mouth interior
      const th = d.mouth; if (th > 0.03) { const jx = 8 + Math.cos(th) * 84 + Math.sin(th) * 3, jy = 7 + Math.sin(th) * 84 - Math.cos(th) * 3; c.beginPath(); c.moveTo(8, 7); c.lineTo(88, 4); c.lineTo(jx, jy); c.closePath(); c.fillStyle = 'rgba(54,4,8,1)'; c.fill(); c.beginPath(); c.moveTo(12, 7.5); c.lineTo(74, 5); c.quadraticCurveTo(jx * 0.7 + 22, (7 + jy) / 2 + 2, jx * 0.82 + 12, jy * 0.9 + 0.5); c.closePath(); c.fillStyle = rgba(kit.pal.ember, 0.4 + th); c.fill(); c.beginPath(); c.moveTo(18, 8); c.quadraticCurveTo(46, 11 + th * 30, 70, 8 + th * 40 * 0.8); c.quadraticCurveTo(46, 8 + th * 16, 18, 8); c.fillStyle = 'rgba(190,52,60,0.9)'; c.fill(); }
      c.restore();
      sT(c, ca * hsz, sa * hsz, -sa * hsz * fy, ca * hsz * fy, hx, hy); c.save(); c.translate(8, 7); c.rotate(th); c.drawImage(hk.jaw.c, hk.jaw.X0 - 0, hk.jaw.Y0 - 0, hk.jaw.w, hk.jaw.h); c.restore();
      spr(hk.skull); spr(hk.hornNear);
      // eye + mouth glow (additive)
      c.globalCompositeOperation = 'lighter'; const fk = 0.65 + 0.35 * Math.sin(now / 90 + d.seed); c.globalAlpha = 0.55 * fk; c.drawImage(kit.flash, 33 - 12, -12.6 - 12, 24, 24); c.globalAlpha = 1;
      if (th > 0.12) { c.globalAlpha = Math.min(1, (th - 0.1) * 2.2); c.drawImage(kit.flash, 62, -16, 56, 40); c.drawImage(kit.light, 20, -8, 74, 38); c.globalAlpha = 1; } c.globalCompositeOperation = 'source-over';
      sT(c, 1, 0, 0, 1, 0, 0);
      // whiskers and beard
      c.lineCap = 'round'; c.lineJoin = 'round';
      const strand = (ch, w0, col, hi) => { const n = ch.n; for (let pass = 0; pass < 2; pass++) { c.strokeStyle = pass ? hi : col; for (let i = 0; i < n - 1; i++) { const t = i / (n - 1); c.lineWidth = Math.max(0.5, (w0 * (1 - t) + 0.4) * (pass ? 0.4 : 1)); c.beginPath(); c.moveTo(ch.x[i], ch.y[i] - (pass ? w0 * 0.2 : 0)); c.lineTo(ch.x[i + 1], ch.y[i + 1] - (pass ? w0 * 0.2 : 0)); c.stroke(); } } };
      for (let i = 0; i < 2; i++) strand(d.whisk[i], 2.6 * hs * 0.8, kit.spike[3], kit.spineEdge); for (let i = 0; i < 2; i++) strand(d.beard[i], 2.4 * hs * 0.8, kit.spike[2], kit.spineEdge);
      // fire light on the body (source-atop = only where the body already is)
      c.globalCompositeOperation = 'source-atop'; for (const L of d.lights) { if (L.i <= 0) continue; c.globalAlpha = clamp(L.i, 0, 1) * 0.5; c.drawImage(kit.light, L.x - L.r, L.y - L.r, L.r * 2, L.r * 2); } c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
      // composite onto the stage
      g.globalAlpha = d.alpha; g.drawImage(BL, bx * dpr, by * dpr, bw * dpr, bh * dpr, bx, by, bw, bh); g.globalAlpha = 1;
    }
    function drawMane(d, ctx) {
      const kit = d.kit, mc = kit.pal.mane, hs = d.hs;
      for (let i = 0; i < MANE_A.length; i++) {
        const ch = d.mane[i], n = ch.n, w0 = (7.2 - i * 0.45) * hs * (0.8 + 0.2 * Math.sin(T / 90 + i * 2)); const xs = ch.x, ys = ch.y;
        for (let pass = 0; pass < 3; pass++) { const wk = [1, 0.6, 0.22][pass]; ctx.fillStyle = rgba(mc[2 - pass], [0.34, 0.42, 0.5][pass] * d.alpha); ctx.beginPath();
          for (let k = 0; k < n; k++) { const k0 = k > 0 ? k - 1 : 0, k1 = k < n - 1 ? k + 1 : n - 1; let dx = xs[k1] - xs[k0], dy = ys[k1] - ys[k0]; const L = Math.hypot(dx, dy) || 1, t = k / (n - 1), w = w0 * wk * Math.pow(1 - t, 0.7) * (k ? 1 : 0.6); const px = xs[k] - dy / L * w, py = ys[k] + dx / L * w; if (k) ctx.lineTo(px, py); else ctx.moveTo(px, py); }
          for (let k = n - 1; k >= 0; k--) { const k0 = k > 0 ? k - 1 : 0, k1 = k < n - 1 ? k + 1 : n - 1; let dx = xs[k1] - xs[k0], dy = ys[k1] - ys[k0]; const L = Math.hypot(dx, dy) || 1, t = k / (n - 1), w = w0 * wk * Math.pow(1 - t, 0.7) * (k ? 1 : 0.6); ctx.lineTo(xs[k] + dy / L * w, ys[k] - dx / L * w); }
          ctx.closePath(); ctx.fill(); }
      }
    }
    function drawRibbon(r, ctx, kit) {
      const n = r.n; if (n < 2) return; buildRibbon(r.x, r.y, r.age, n, r.maxAge, r.w * r.power, r.geo); const geo = r.geo, rp = kit.ramp, fs_ = kit.flame;
      for (let i = 0; i < n; i++) {
        const t = geo.t[i], wd = Math.hypot(geo.lx[i] - geo.rx[i], geo.ly[i] - geo.ry[i]) * 0.5, rad = wd * 1.7 + 3 + r.w * 0.25 * t, band = Math.min(NB - 1, ((t * 0.95 + 0.12) * NB) | 0), a = Math.pow(1 - t, 1.1) * 0.42 * r.power * Math.min(1, t * 14 + 0.25);
        ctx.globalAlpha = a; ctx.drawImage(fs_[band], r.x[i] - rad, r.y[i] - rad, rad * 2, rad * 2);
        if (i < n - 1) { const mx = (r.x[i] + r.x[i + 1]) * 0.5, my = (r.y[i] + r.y[i + 1]) * 0.5; ctx.drawImage(fs_[band], mx - rad, my - rad, rad * 2, rad * 2); }
      }
      for (let i = 0; i < n - 1; i++) { const t = Math.max(0, Math.min(1, geo.t[i] * 0.8)), a = (1 - geo.t[i]) * 0.3 * r.power; if (a <= 0.01) continue; const wk = 0.3;
        const cx0 = (geo.lx[i] + geo.rx[i]) / 2, cy0 = (geo.ly[i] + geo.ry[i]) / 2, cx1 = (geo.lx[i + 1] + geo.rx[i + 1]) / 2, cy1 = (geo.ly[i + 1] + geo.ry[i + 1]) / 2;
        ctx.globalAlpha = Math.min(1, a); ctx.fillStyle = rp[(t * 15) | 0]; ctx.beginPath(); ctx.moveTo(cx0 + (geo.lx[i] - cx0) * wk, cy0 + (geo.ly[i] - cy0) * wk); ctx.lineTo(cx1 + (geo.lx[i + 1] - cx1) * wk, cy1 + (geo.ly[i + 1] - cy1) * wk); ctx.lineTo(cx1 + (geo.rx[i + 1] - cx1) * wk, cy1 + (geo.ry[i + 1] - cy1) * wk); ctx.lineTo(cx0 + (geo.rx[i] - cx0) * wk, cy0 + (geo.ry[i] - cy0) * wk); ctx.closePath(); ctx.fill(); }
      ctx.globalAlpha = 1;
    }
    function render(now) {
      const W = dm.W, H = dm.H, feat = gov.features(), p = pool, nowT = now;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, W, H);
      fl.setTransform(1, 0, 0, 1, 0, 0); fl.clearRect(0, 0, FL.width, FL.height); fl.setTransform(FS, 0, 0, FS, 0, 0); fl.globalCompositeOperation = 'lighter';
      // calm glows (reduced motion): static soft light, no movement
      for (const cm of calms) { const t = (nowT - cm.t0) / cm.ms, a = Math.min(1, t * 6, (1 - t) * 3) * 0.45; g.globalCompositeOperation = 'lighter'; g.globalAlpha = Math.max(0, a); g.drawImage(cm.kit.glow, cm.x - cm.r, cm.y - cm.r, cm.r * 2, cm.r * 2); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; }
      // smoke under the dragon
      for (let i = 0; i < p.n; i++) if (p.kind[i] === K_SMOKE) { const k = 1 - p.life[i] / p.maxl[i], r = p.size[i] * (0.6 + 2.0 * k), a = p.alpha[i] * 0.3 * Math.min(1, k * 8) * (1 - k); g.globalAlpha = a; g.drawImage(KITS[PAL_KEYS[p.pal[i]]].smoke, p.x[i] - r, p.y[i] - r, r * 2, r * 2); } g.globalAlpha = 1;
      // halos behind the body, then the bodies
      for (const d of dragons) { if (!d.ready) continue; g.globalCompositeOperation = 'lighter'; const S = d.S, kit = d.kit; for (let i = 2; i < N - 2; i += 3) { const r = S.r[i] * 3.6; g.globalAlpha = (0.13 + 0.07 * Math.sin(nowT / 160 + i)) * d.alpha * (1 - i / N * 0.6); g.drawImage(kit.glow, S.x[i] - r, S.y[i] - r, r * 2, r * 2); } g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; drawDragon(d, nowT); }
      // fire layer (half resolution, additive)
      for (const r of ribbons) if (feat.ribbons) drawRibbon(r, fl, r.kit);
      for (const d of dragons) if (d.ready) drawMane(d, fl);
      for (let i = 0; i < p.n; i++) {
        const kind = p.kind[i]; if (kind === K_FLAME) { const k = 1 - p.life[i] / p.maxl[i], band = Math.min(NB - 1, ((k * 1.2 + 0.1) * NB) | 0), r = p.size[i] * (0.55 + 2.1 * Math.pow(k, 0.8)), a = p.alpha[i] * 0.6 * Math.min(1, k * 9 + 0.2) * Math.pow(1 - k, 0.9); fl.globalAlpha = a; fl.drawImage(KITS[PAL_KEYS[p.pal[i]]].flame[band], p.x[i] - r, p.y[i] - r, r * 2, r * 2); }
        else if (kind === K_GLOW) { const k = 1 - p.life[i] / p.maxl[i], r = p.size[i] * (1 + 0.3 * k); fl.globalAlpha = p.alpha[i] * Math.min(1, k * 6) * Math.pow(1 - k, 1.3); fl.drawImage(KITS[PAL_KEYS[p.pal[i]]].glow, p.x[i] - r, p.y[i] - r, r * 2, r * 2); }
        else if (kind === K_FLASH) { const k = 1 - p.life[i] / p.maxl[i], r = p.size[i] * (0.7 + 1.5 * k); fl.globalAlpha = p.alpha[i] * Math.pow(1 - k, 2); fl.drawImage(KITS[PAL_KEYS[p.pal[i]]].flash, p.x[i] - r, p.y[i] - r, r * 2, r * 2); }
      }
      fl.globalAlpha = 1; fl.globalCompositeOperation = 'source-over';
      const fireOn = p.n > 0 || ribbons.length > 0 || dragons.length > 0;
      g.globalCompositeOperation = 'lighter'; if (fireOn) g.drawImage(FL, 0, 0, FL.width, FL.height, 0, 0, W, H);
      // crisp sparks, embers, shockwave rings
      g.lineCap = 'round'; for (let i = 0; i < p.n; i++) {
        const kind = p.kind[i]; if (kind === K_SPARK) { const k = 1 - p.life[i] / p.maxl[i], kit = KITS[PAL_KEYS[p.pal[i]]]; g.strokeStyle = kit.spark[Math.min(5, (k * 6) | 0)]; g.globalAlpha = Math.min(1, (1 - k) * 2.2) * p.alpha[i]; g.lineWidth = p.size[i] * (1 - k * 0.5); g.beginPath(); g.moveTo(p.x[i] - p.vx[i] * 0.95, p.y[i] - p.vy[i] * 0.95); g.lineTo(p.x[i], p.y[i]); g.stroke(); }
        else if (kind === K_EMBER) { const k = 1 - p.life[i] / p.maxl[i], band = Math.min(NB - 3, 1 + ((k * (NB - 3)) | 0)), r = p.size[i] * (1 - k * 0.5) * (0.75 + 0.25 * Math.sin(nowT / 60 + p.seed[i] * 9)); g.globalAlpha = Math.min(1, (1 - k) * 2) * p.alpha[i]; g.drawImage(KITS[PAL_KEYS[p.pal[i]]].flame[band], p.x[i] - r * 2, p.y[i] - r * 2, r * 4, r * 4); }
      }
      for (let i = 0; i < rg.n; i++) { const k = rg.t[i] / rg.l[i], e = 1 - Math.pow(1 - k, 2.4), r = lerp(rg.r0[i], rg.r1[i], e), kit = KITS[PAL_KEYS[rg.pi[i]]]; g.globalAlpha = Math.pow(1 - k, 1.4) * 0.9; g.drawImage(kit.ring, rg.x[i] - r, rg.y[i] - r, r * 2, r * 2); g.strokeStyle = kit.ramp[1]; g.lineWidth = 3 * (1 - k) + 0.6; g.globalAlpha = (1 - k) * 0.6; g.beginPath(); g.arc(rg.x[i], rg.y[i], r * 0.93, 0, TAU); g.stroke(); }
      g.globalAlpha = 1;
      // bloom: a downscaled copy of the fire layer drawn back additively (cheap), with a faux heat shimmer in the widest layer
      if (fireOn && feat.bloom) {
        b1.globalCompositeOperation = 'copy'; b1.drawImage(FL, 0, 0, FL.width, FL.height, 0, 0, B1.width, B1.height); b2.globalCompositeOperation = 'copy'; b2.drawImage(B1, 0, 0, B1.width, B1.height, 0, 0, B2.width, B2.height);
        g.globalAlpha = 0.45; g.drawImage(B1, 0, 0, W, H);
        if (feat.shimmer) { const amp = 2 + 5 * Math.min(1, p.n / 400); g.globalAlpha = 0.36; g.drawImage(B2, Math.sin(nowT * 0.0061) * amp, Math.cos(nowT * 0.0047) * amp * 0.6 - amp * 0.4, W, H); g.drawImage(B2, -Math.sin(nowT * 0.0053 + 1) * amp, -Math.cos(nowT * 0.0069) * amp * 0.6 - amp * 0.4, W, H); } else { g.globalAlpha = 0.7; g.drawImage(B2, 0, 0, W, H); }
      }
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    }

    /* ---- loop ---- */
    function tick(now, rawMs) {
      const dt = clamp(rawMs / 16.667, 0.15, 2.5); update(dt, now); render(now);
    }
    function frame(now) {
      raf = 0; if (dead) return; const raw = now - last; last = now; if (autoQ) gov.sample(raw); tick(now, raw);
      if (busy()) raf = requestAnimationFrame(frame); else { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height); }
    }
    function setQuality(q) { if (q === 'auto') { autoQ = true; gov.unlock(); } else { autoQ = false; gov.lock(+q); } }
    const debug = {
      manual(on) { manual = on !== false; if (manual) { cancelAnimationFrame(raf); raf = 0; } else kick(); },
      /** advance the simulation by `ms` in 16.7 ms steps (render only the last one) */
      step(ms, every) { if (!manual) debug.manual(true); const st = every || 16.667; let left = ms; while (left > 0) { const d = Math.min(st, left); simT += d; left -= d; if (left > 0) update(clamp(d / 16.667, 0.15, 2.5), simT); else tick(simT, d); } return { t: simT, particles: pool.n }; },
      bench(frames) { if (!manual) debug.manual(true); let tu = 0, tr = 0; for (let i = 0; i < frames; i++) { simT += 16.667; const a = performance.now(); update(1, simT); const b = performance.now(); render(simT); tr += performance.now() - b; tu += b - a; } return { update: tu / frames, render: tr / frames, total: (tu + tr) / frames, particles: pool.n }; },
      stats() { return { t: simT, particles: pool.n, dragons: dragons.length, ribbons: ribbons.length, rings: rg.n, quality: gov.q, W: dm.W, H: dm.H, dpr }; },
      get now() { return simT; }, get dragons() { return dragons; }, get layers() { return { BL, FL, B1, B2 }; },
    };
    return { fly, wall, fireball, breathe, stop, fit, setQuality, get quality() { return gov.q; }, debug, get busy() { return busy(); } };
  }

  /** a ready-made full-screen overlay stage (fixed, never takes the mouse); returns the controller plus remove() */
  function overlay(z) {
    const c = document.createElement('canvas'); c.className = 'dragoncv'; c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:' + (z || 93); c.setAttribute('aria-hidden', 'true'); document.body.appendChild(c);
    const D = create(c); const stop = D.stop; D.stop = () => { stop(); c.remove(); }; D.canvas = c; return D;
  }
  /** pre-render a palette's sprites (call when idle so the first flight does not hitch) */
  function warm(name) { try { kitFor(PALETTES[name] ? name : 'crimson'); } catch (e) { /* no DOM */ } }
  P.dragon = { create, overlay, warm, _kit: kitFor, _headFor: headFor, palettes: PAL_KEYS, _pure: { PALETTES, PAL_KEYS, PAL_REQUIRED, FIRE_REQUIRED, resolvePalette, vnoise, curl, makePaths, createChain, resetChain, stepChain, createSpine, resampleSpine, spineFrames, radiusAt, buildRibbon, createRibbonGeo, ribbonWidth, createGovernor, createPool, ramp, N } };
})();
