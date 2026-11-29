/* PARLOR - pieces3d.js : true 3D chess pieces, rendered in code.
 *
 * Every piece is a signed distance field (lathe-turned Staunton shapes built from rounded cones, tori and spheres; the knight is a carved head on a
 * turned base). A small ray marcher renders each piece once per material set into a sprite with soft shadows, ambient occlusion and a studio
 * reflection, in a Web Worker (or on the main thread if workers are blocked). The sprites are then placed on the board as images.
 * createPieceRenderer() is one self-contained function so it can be shipped to a worker as source text and also run under node for the tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Parlor = root.Parlor || {}; root.Parlor.pieces3d = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function createPieceRenderer() {
    const sqrt = Math.sqrt, abs = Math.abs, min = Math.min, max = Math.max, sin = Math.sin, cos = Math.cos, PI = Math.PI;
    const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
    const mix = (a, b, t) => a + (b - a) * t;
    const smin = (a, b, k) => { const h = max(k - abs(a - b), 0) / k; return min(a, b) - h * h * k * 0.25; };
    const smax = (a, b, k) => -smin(-a, -b, k);
    const sphere = (x, y, z, r) => sqrt(x * x + y * y + z * z) - r;
    // vertical round cone from (0,y0) radius r1 to (0,y1) radius r2 (iq's formula)
    const rcone = (x, y, z, y0, r1, y1, r2) => { const h = y1 - y0, qy = y - y0, qx = sqrt(x * x + z * z), b = (r1 - r2) / h, a = sqrt(1 - b * b), k = qx * -b + qy * a; if (k < 0) return sqrt(qx * qx + qy * qy) - r1; if (k > a * h) return sqrt(qx * qx + (qy - h) * (qy - h)) - r2; return qx * a + qy * b - r1; };
    // rounded cylinder centred at y0 with radius ra, rounding rb, half-height h
    const rcyl = (x, y, z, y0, ra, rb, h) => { const dx = sqrt(x * x + z * z) - ra + rb, dy = abs(y - y0) - h, ax = max(dx, 0), ay = max(dy, 0); return min(max(dx, dy), 0) + sqrt(ax * ax + ay * ay) - rb; };
    const box = (x, y, z, bx, by, bz) => { const qx = abs(x) - bx, qy = abs(y) - by, qz = abs(z) - bz, ax = max(qx, 0), ay = max(qy, 0), az = max(qz, 0); return sqrt(ax * ax + ay * ay + az * az) + min(max(qx, qy, qz), 0); };
    // tapered capsule between a and b
    const tcap = (x, y, z, ax, ay, az, bx, by, bz, r1, r2) => { const bax = bx - ax, bay = by - ay, baz = bz - az, pax = x - ax, pay = y - ay, paz = z - az; const t = clamp((pax * bax + pay * bay + paz * baz) / (bax * bax + bay * bay + baz * baz), 0, 1); const dx = pax - bax * t, dy = pay - bay * t, dz = paz - baz * t; return sqrt(dx * dx + dy * dy + dz * dz) - mix(r1, r2, t); };

    const base = (x, y, z) => smin(rcyl(x, y, z, 0.045, 0.355, 0.03, 0.04), rcone(x, y, z, 0.07, 0.3, 0.16, 0.21), 0.05);
    const SDF = {
      1: (x, y, z) => { let d = base(x, y, z); d = smin(d, rcone(x, y, z, 0.1, 0.21, 0.44, 0.1), 0.06); d = smin(d, rcyl(x, y, z, 0.47, 0.17, 0.02, 0.02), 0.03); return smin(d, sphere(x, y - 0.6, z, 0.15), 0.06); },
      4: (x, y, z) => {
        let d = smin(base(x, y, z), rcone(x, y, z, 0.1, 0.27, 0.6, 0.21), 0.05); d = smin(d, rcyl(x, y, z, 0.655, 0.28, 0.02, 0.035), 0.02);
        let top = rcyl(x, y, z, 0.77, 0.255, 0.015, 0.08); const cut = min(box(x, y - 0.85, z, 0.06, 0.07, 0.5), box(x, y - 0.85, z, 0.5, 0.07, 0.06)); top = smax(top, -cut, 0.008);
        return smin(d, top, 0.015);
      },
      3: (x, y, z) => {
        let d = smin(base(x, y, z), rcone(x, y, z, 0.1, 0.23, 0.5, 0.1), 0.05); d = smin(d, rcyl(x, y, z, 0.52, 0.2, 0.02, 0.02), 0.03);
        const ex = x / 0.145, ey = (y - 0.7) / 0.25, ez = z / 0.145; d = smin(d, (sqrt(ex * ex + ey * ey + ez * ez) - 1) * 0.145, 0.05); d = smin(d, sphere(x, y - 0.96, z, 0.052), 0.03);
        const s = x * 0.82 + (y - 0.76) * 0.57, slit = max(abs(s) - 0.013, abs(y - 0.8) - 0.12); return smax(d, -slit, 0.006);
      },
      5: (x, y, z) => {
        let d = smin(base(x, y, z), rcone(x, y, z, 0.1, 0.25, 0.68, 0.1), 0.05); d = smin(d, rcyl(x, y, z, 0.42, 0.18, 0.02, 0.02), 0.03); d = smin(d, rcyl(x, y, z, 0.66, 0.15, 0.02, 0.02), 0.03);
        d = smin(d, rcone(x, y, z, 0.68, 0.1, 0.88, 0.205), 0.05); const r = sqrt(x * x + z * z), a = Math.atan2(z, x), sec = PI / 4, aa = ((a % sec) + sec) % sec - sec / 2;
        d = smin(d, sphere(r * cos(aa) - 0.19, y - 0.92, r * sin(aa), 0.048), 0.03); d = smax(d, -sphere(x, y - 1.05, z, 0.15), 0.02); return smin(d, sphere(x, y - 0.99, z, 0.065), 0.03);
      },
      6: (x, y, z) => {
        let d = smin(base(x, y, z), rcone(x, y, z, 0.1, 0.26, 0.7, 0.1), 0.05); d = smin(d, rcyl(x, y, z, 0.43, 0.185, 0.02, 0.02), 0.03); d = smin(d, rcyl(x, y, z, 0.68, 0.16, 0.02, 0.02), 0.03);
        d = smin(d, rcone(x, y, z, 0.7, 0.1, 0.9, 0.2), 0.05); d = smin(d, rcyl(x, y, z, 0.93, 0.19, 0.02, 0.02), 0.025);
        const cr = min(box(x, y - 1.08, z, 0.032, 0.1, 0.032) - 0.012, box(x, y - 1.1, z, 0.085, 0.03, 0.032) - 0.012); return smin(d, cr, 0.02);
      },
      2: (x, y, z) => {
        let d = base(x, y, z); const zz = z * 1.4, k = 0.72;                       // the head is narrower than it is tall: squeeze z
        let h = tcap(x, y, zz, 0.04, 0.14, 0, 0.02, 0.6, 0, 0.205, 0.13) * k;                               // neck and chest
        h = smin(h, tcap(x, y, zz, 0.02, 0.66, 0, -0.17, 0.56, 0, 0.14, 0.095) * k, 0.06);                // skull
        h = smin(h, tcap(x, y, zz, -0.13, 0.58, 0, -0.27, 0.46, 0, 0.09, 0.06) * k, 0.04);                // muzzle
        h = smin(h, tcap(x, y, zz, 0.13, 0.28, 0, 0.1, 0.76, 0, 0.04, 0.035) * k, 0.05);                  // mane ridge
        h = smin(h, min(tcap(x, y, zz - 0.07, 0.07, 0.79, 0, 0.055, 0.92, 0, 0.034, 0.012), tcap(x, y, zz + 0.07, 0.07, 0.79, 0, 0.055, 0.92, 0, 0.034, 0.012)) * k, 0.02);   // ears
        h = smax(h, -min(sphere(x + 0.075, y - 0.64, zz - 0.18, 0.026), sphere(x + 0.075, y - 0.64, zz + 0.18, 0.026)), 0.01);                  // eyes
        return smin(d, h, 0.05);
      },
    };
    const HEIGHT = { 1: 0.75, 2: 0.95, 3: 1.02, 4: 0.9, 5: 1.06, 6: 1.2 };

    /* value noise for veining and grain */
    const hash = (x, y, z) => { let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 2147483647)) | 0; n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
    const vnoise = (x, y, z) => { const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), fx = x - xi, fy = y - yi, fz = z - zi, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz); const l = (a, b, t) => a + (b - a) * t;
      return l(l(l(hash(xi, yi, zi), hash(xi + 1, yi, zi), sx), l(hash(xi, yi + 1, zi), hash(xi + 1, yi + 1, zi), sx), sy), l(l(hash(xi, yi, zi + 1), hash(xi + 1, yi, zi + 1), sx), l(hash(xi, yi + 1, zi + 1), hash(xi + 1, yi + 1, zi + 1), sx), sy), sz); };
    const fbm = (x, y, z) => vnoise(x, y, z) * 0.55 + vnoise(x * 2.1, y * 2.1, z * 2.1) * 0.3 + vnoise(x * 4.3, y * 4.3, z * 4.3) * 0.15;

    const norm = (v) => { const l = sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const KEY = norm([-0.55, 0.78, 0.62]), FILL = norm([0.75, 0.25, 0.35]), K1 = norm([-0.6, 0.7, 0.6]), K2 = norm([0.8, 0.35, 0.5]);
    const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
    /** a small studio: a bright sky, two soft boxes, a warm floor */
    const env = (r) => {
      const t = r[1] * 0.5 + 0.5; let c = r[1] < 0 ? [0.3 + 0.1 * t, 0.2 + 0.08 * t, 0.12 + 0.05 * t] : [mix(0.16, 0.8, t * t), mix(0.15, 0.84, t * t), mix(0.2, 0.95, t * t)];
      const b1 = Math.pow(max(dot(r, K1), 0), 26) * 2.2, b2 = Math.pow(max(dot(r, K2), 0), 38) * 1.3, strip = smooth(0.82, 0.95, r[1]) * 0.9;
      return [c[0] + b1 + b2 + strip, c[1] + b1 + b2 + strip, c[2] + b1 * 0.96 + b2 * 1.05 + strip];
    };
    const MATS = {
      wood: { // boxwood and ebony
        w: { alb: [0.9, 0.74, 0.5], f0: 0.045, env: 0.4, ks: 0.35, sh: 48, grain: [0.86, 0.1] },
        b: { alb: [0.1, 0.06, 0.045], f0: 0.045, env: 0.38, ks: 0.45, sh: 60, grain: [0.8, 0.2] },
      },
      marble: {
        w: { alb: [0.93, 0.92, 0.9], f0: 0.06, env: 0.5, ks: 0.6, sh: 120, vein: [0.52, 0.55, 0.6], vk: 0.5 },
        b: { alb: [0.06, 0.06, 0.075], f0: 0.07, env: 0.65, ks: 0.8, sh: 140, vein: [0.85, 0.68, 0.32], vk: 0.42 },
      },
      glass: {
        w: { alb: [0.5, 0.85, 1.0], f0: 0.09, env: 0.9, ks: 1, sh: 200, glass: [0.25, 0.75, 1.0] },
        b: { alb: [0.45, 0.15, 0.8], f0: 0.09, env: 0.8, ks: 1, sh: 200, glass: [0.85, 0.2, 0.9] },
      },
      royal: { // gold against dark steel
        w: { alb: [1.0, 0.76, 0.32], f0: 0.9, env: 1, ks: 0.9, sh: 90, metal: true },
        b: { alb: [0.34, 0.37, 0.46], f0: 0.8, env: 0.95, ks: 0.9, sh: 90, metal: true },
      },
    };

    function render(piece, color, mat, W, H) {
      const f = SDF[piece], M = (MATS[mat] || MATS.wood)[color ? 'b' : 'w'], out = new Uint8ClampedArray(W * H * 4);
      const phi = 20 * PI / 180, sp = sin(phi), cp = cos(phi), dirv = [0, -sp, -cp], upv = [0, cp, -sp];
      const X0 = -0.55, XW = 1.1, V1 = 1.32, VH = 1.49, pix = XW / W, cy = HEIGHT[piece] * 0.5, cz = 0;
      const e = 0.0011, nrm = (x, y, z) => { const a = f(x + e, y - e, z - e), b = f(x - e, y - e, z + e), c = f(x - e, y + e, z - e), d = f(x + e, y + e, z + e); return norm([a - b - c + d, -a - b + c + d, -a + b - c + d]); };
      for (let j = 0; j < H; j++) {
        const v = V1 - (j + 0.5) / H * VH;
        for (let i = 0; i < W; i++) {
          const u = X0 + (i + 0.5) / W * XW, ox = u, oy = v * cp + 6 * sp, oz = -v * sp + 6 * cp;
          // march only through the bounding sphere around the piece
          const tc = (0 - ox) * dirv[0] + (cy - oy) * dirv[1] + (cz - oz) * dirv[2];
          let t = tc - 0.95, tEnd = tc + 0.95, hit = false, md = 1e9, px = 0, py = 0, pz = 0;
          for (let s = 0; s < 70 && t < tEnd; s++) {
            px = ox + dirv[0] * t; py = oy + dirv[1] * t; pz = oz + dirv[2] * t;
            if (py < -0.05) break;
            const dd = f(px, py, pz); if (dd < md) md = dd;
            if (dd < 0.0007) { hit = true; break; } t += dd * 0.92;
          }
          const o = (j * W + i) * 4;
          if (!hit) {
            const cov = clamp(1 - md / pix, 0, 1) * (md < pix ? 1 : 0); if (cov <= 0) continue;
            const a = M.alb; out[o] = a[0] * 110; out[o + 1] = a[1] * 110; out[o + 2] = a[2] * 110; out[o + 3] = cov * 200; continue;
          }
          const n = nrm(px, py, pz), V = [-dirv[0], -dirv[1], -dirv[2]], ndv = max(dot(n, V), 0);
          // soft shadow toward the key light (self shadowing) and ambient occlusion
          let sh = 1, ts = 0.02; for (let s = 0; s < 14; s++) { const d2 = f(px + n[0] * 0.006 + KEY[0] * ts, py + n[1] * 0.006 + KEY[1] * ts, pz + n[2] * 0.006 + KEY[2] * ts); sh = min(sh, 7 * d2 / ts); ts += clamp(d2, 0.02, 0.15); if (sh < 0.02 || ts > 1.2) break; }
          sh = clamp(sh, 0, 1); let occ = 0; for (let k = 1; k <= 3; k++) { const h = k * 0.035, d2 = f(px + n[0] * h, py + n[1] * h, pz + n[2] * h); occ += (h - d2) / (k * 1.5); } const ao = clamp(1 - 2.1 * occ, 0.15, 1);
          const dk = max(dot(n, KEY), 0) * sh, df = max(dot(n, FILL), 0) * 0.3, hemi = 0.28 + 0.26 * n[1];
          const H2 = norm([KEY[0] + V[0], KEY[1] + V[1], KEY[2] + V[2]]), spec = Math.pow(max(dot(n, H2), 0), M.sh) * M.ks * sh;
          const rd = dot(n, dirv) * 2, R = [dirv[0] - n[0] * rd, dirv[1] - n[1] * rd, dirv[2] - n[2] * rd], E = env(norm(R)), fr = M.f0 + (1 - M.f0) * Math.pow(1 - ndv, 5);
          let alb = M.alb.slice();
          if (M.grain) { const g = fbm(px * 5, py * 38, pz * 5) * 1.6 + vnoise(px * 80, py * 3, pz * 80) * 0.3; const gm = M.grain[0] + M.grain[1] * g; alb = [alb[0] * gm, alb[1] * gm, alb[2] * gm]; }
          if (M.vein) { const q = abs(fbm(px * 5 + 3, py * 4, pz * 5) - 0.5) * 2, vv = (1 - smooth(0.0, 0.1, q)) * M.vk, vv2 = (1 - smooth(0.0, 0.05, abs(fbm(px * 9, py * 7 + 5, pz * 9) - 0.5) * 2)) * M.vk * 0.5; const w = clamp(vv + vv2, 0, 1); alb = [mix(alb[0], M.vein[0], w), mix(alb[1], M.vein[1], w), mix(alb[2], M.vein[2], w)]; }
          let r, g, b;
          if (M.metal) { const kk = 0.35 + 0.65 * ao; r = alb[0] * (E[0] * 0.95 * kk + dk * 0.15) + spec * 0.6; g = alb[1] * (E[1] * 0.95 * kk + dk * 0.15) + spec * 0.6; b = alb[2] * (E[2] * 0.95 * kk + dk * 0.15) + spec * 0.6; }
          else if (M.glass) {
            const rim = Math.pow(1 - ndv, 2.2), gl = M.glass; const inner = 0.22 + 0.35 * rim + 0.2 * dk;
            r = alb[0] * inner * (0.5 + 0.5 * ao) + gl[0] * rim * 0.55 + E[0] * fr * M.env * 1.3 + spec; g = alb[1] * inner * (0.5 + 0.5 * ao) + gl[1] * rim * 0.55 + E[1] * fr * M.env * 1.3 + spec; b = alb[2] * inner * (0.5 + 0.5 * ao) + gl[2] * rim * 0.55 + E[2] * fr * M.env * 1.3 + spec;
          } else {
            const lit = (dk + df + hemi * ao) * (0.55 + 0.45 * ao), er = fr * M.env;
            r = alb[0] * lit + E[0] * er + spec; g = alb[1] * lit + E[1] * er + spec; b = alb[2] * lit + E[2] * er + spec;
          }
          const tm = (c) => { c = c / (1 + c * 0.18); return 255 * Math.pow(clamp(c, 0, 1), 1 / 2.2); };
          out[o] = tm(r); out[o + 1] = tm(g); out[o + 2] = tm(b); out[o + 3] = 255;
        }
      }
      return out;
    }
    return { render, SDF, MATS, HEIGHT };
  }

  /* ---------------------------------------------------------------- browser side: build the 12 sprites for a material set */
  const W = 132, H = 178, MATERIALS = { wood: 'Boxwood & ebony', marble: 'Marble', glass: 'Crystal', royal: 'Gold & steel' };
  const cache = {};      // material -> { 'wP': blobUrl, ... }
  let worker = null, workerFailed = false, jobId = 0; const pending = new Map();
  function getWorker() {
    if (worker || workerFailed || typeof Worker === 'undefined') return worker;
    try {
      const src = 'const R = (' + createPieceRenderer.toString() + ')(); onmessage = (ev) => { const d = ev.data; const px = R.render(d.piece, d.color, d.mat, d.w, d.h); postMessage({ id: d.id, px }, [px.buffer]); };';
      worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      worker.onmessage = (ev) => { const p = pending.get(ev.data.id); if (p) { pending.delete(ev.data.id); p(ev.data.px); } };
      worker.onerror = () => { worker = null; workerFailed = true; pending.forEach((p) => p(null)); pending.clear(); };
    } catch (e) { worker = null; workerFailed = true; }
    return worker;
  }
  let local = null;
  function renderOne(piece, color, mat) {
    return new Promise((res) => {
      const w = getWorker(); if (w) { const id = ++jobId; pending.set(id, (px) => res(px || fallback())); w.postMessage({ id, piece, color, mat, w: W, h: H }); return; }
      res(fallback());
      function fallback() { local = local || createPieceRenderer(); return local.render(piece, color, mat, W, H); }
    });
  }
  const toUrl = (px) => new Promise((res) => { const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').putImageData(new ImageData(px, W, H), 0, 0); if (c.toBlob) c.toBlob((b) => res(b ? URL.createObjectURL(b) : c.toDataURL()), 'image/png'); else res(c.toDataURL()); });
  /** resolves to { wP, wN, wB, wR, wQ, wK, bP, ... } -> image URLs; onProgress(done, total) is called as sprites finish */
  function load(mat, onProgress) {
    if (cache[mat] && cache[mat].then) return cache[mat]; if (cache[mat]) return Promise.resolve(cache[mat]);
    const out = {}; let done = 0; const names = { 1: 'P', 2: 'N', 3: 'B', 4: 'R', 5: 'Q', 6: 'K' }, jobs = [];
    for (let c = 0; c < 2; c++) for (let p = 1; p <= 6; p++) jobs.push([c, p]);
    cache[mat] = (async () => { for (const [c, p] of jobs) { const px = await renderOne(p, c, mat); out[(c ? 'b' : 'w') + names[p]] = await toUrl(px); done++; if (onProgress) onProgress(done, jobs.length); } cache[mat] = out; return out; })();
    return cache[mat];
  }
  return { createPieceRenderer, MATERIALS, load, W, H, key: (p) => (p >> 3 ? 'b' : 'w') + 'PNBRQK'[(p & 7) - 1] };
});
