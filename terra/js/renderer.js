/* TERRA - renderer.js : WebGL2 scene (stars, terrain mesh, river ribbons, atmosphere/cloud/moon pass), orbit camera with inertia, picking. */
(function () {
  'use strict';
  const T = (window.Terra = window.Terra || {});
  const PI = Math.PI, D2R = PI / 180, clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

  /* ---------- palettes (shared with the legend in the UI) ---------- */
  const PAL = {
    temp: [[0, '#3a1f78'], [0.15, '#2b4fc0'], [0.3, '#4aa0d8'], [0.4, '#cfe9ef'], [0.5, '#f2efc2'], [0.6, '#f6d36a'], [0.7, '#f0a040'], [0.8, '#e0602a'], [0.9, '#b0281e'], [1, '#5e0f1c']],
    rain: [[0, '#e8d8a2'], [0.14, '#d4de9a'], [0.34, '#7cc096'], [0.55, '#2f9fb8'], [0.78, '#2a5fb0'], [1, '#3a1f8a']],
    elev: [[0, '#081a3a'], [0.3, '#16426e'], [0.5, '#4a8fb0'], [0.505, '#4a8a4e'], [0.58, '#9bb05a'], [0.7, '#b99b5c'], [0.82, '#8a6b4c'], [0.92, '#bdb7af'], [1, '#fafafa']],
  };
  const hex2rgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  function palAt(stops, t) {
    t = clamp(t, 0, 1);
    for (let i = 1; i < stops.length; i++) if (t <= stops[i][0]) { const a = stops[i - 1], b = stops[i], f = (t - a[0]) / (b[0] - a[0] || 1), ca = hex2rgb(a[1]), cb = hex2rgb(b[1]); return ca.map((v, k) => v + (cb[k] - v) * f); }
    return hex2rgb(stops[stops.length - 1][1]);
  }
  T.PAL = PAL; T.palAt = palAt;

  const m4 = {
    persp(f, a, n, fa) { const t = 1 / Math.tan(f / 2), nf = 1 / (n - fa); return [t / a, 0, 0, 0, 0, t, 0, 0, 0, 0, (fa + n) * nf, -1, 0, 0, 2 * fa * n * nf, 0]; },
    look(e, f, u) { // f forward, u up (both unit), right-handed view matrix
      const r = [f[1] * u[2] - f[2] * u[1], f[2] * u[0] - f[0] * u[2], f[0] * u[1] - f[1] * u[0]]; const rl = Math.hypot(r[0], r[1], r[2]); r[0] /= rl; r[1] /= rl; r[2] /= rl;
      const uu = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
      return { m: [r[0], uu[0], -f[0], 0, r[1], uu[1], -f[1], 0, r[2], uu[2], -f[2], 0, -(r[0] * e[0] + r[1] * e[1] + r[2] * e[2]), -(uu[0] * e[0] + uu[1] * e[1] + uu[2] * e[2]), f[0] * e[0] + f[1] * e[1] + f[2] * e[2], 1], r, u: uu };
    },
    mul(a, b) { const o = new Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; },
  };

  T.Renderer = function Renderer(canvas, opts) {
    opts = opts || {};
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: true, stencil: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available');
    const S = T.SHADERS, self = this, EX = 0.0036;
    this.gl = gl; this.canvas = canvas; this.EX = EX;

    /* ---------- programs ---------- */
    const compile = (type, src, name) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(name + ' shader: ' + gl.getShaderInfoLog(s)); return s; };
    function program(vs, fs, name, attribs) {
      const p = gl.createProgram(); gl.attachShader(p, compile(gl.VERTEX_SHADER, vs, name + ' vertex')); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs, name + ' fragment'));
      (attribs || []).forEach((a, i) => gl.bindAttribLocation(p, i, a));
      gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(name + ' link: ' + gl.getProgramInfoLog(p));
      const loc = {}; return { p, u: (n) => (n in loc ? loc[n] : (loc[n] = gl.getUniformLocation(p, n))) };
    }
    const TA = ['aPos', 'aNrm', 'aElev', 'aWd', 'aTa', 'aPa', 'aWet', 'aPlate', 'aBnd', 'aTm', 'aPm'];
    const progTerrain = program(S.TERRAIN_VS, S.TERRAIN_FS, 'terrain', TA);
    const progRiver = program(S.RIVER_VS, S.RIVER_FS, 'river', ['aC', 'aPerp', 'aSide', 'aW', 'aE', 'aQ']);
    const progStars = program(S.QUAD_VS, S.STARS_FS, 'stars');
    const progSky = program(S.QUAD_VS, S.SKY_FS, 'sky');
    const emptyVao = gl.createVertexArray();

    /* ---------- textures ---------- */
    const tex = (w, h, data, opt) => {
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, opt.fmt || gl.RGBA8, w, h, 0, opt.base || gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, opt.nearest ? gl.NEAREST : gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, opt.nearest ? gl.NEAREST : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, opt.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    const palTex = (stops) => { const d = new Uint8Array(256 * 4); for (let i = 0; i < 256; i++) { const c = palAt(stops, i / 255); d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255; } return tex(256, 1, d, {}); };
    const texPalT = palTex(PAL.temp), texPalP = palTex(PAL.rain), texPalH = palTex(PAL.elev);
    const E = T; let texNat, texBiome;
    (function buildLUTs() {
      const lut = E.biomeLUT(), W = lut.w, nat = new Float32Array(W * W * 3), bio = new Uint8Array(W * W * 4);
      for (let i = 0; i < W * W; i++) { const b = lut.table[i], n = hex2rgb(E.BIOME_COLORS[b][0]), f = hex2rgb(E.BIOME_COLORS[b][1]); for (let k = 0; k < 3; k++) nat[i * 3 + k] = n[k]; bio[i * 4] = f[0]; bio[i * 4 + 1] = f[1]; bio[i * 4 + 2] = f[2]; bio[i * 4 + 3] = 255; }
      let src = nat; for (let pass = 0; pass < 2; pass++) { const dst = new Float32Array(src.length); for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) for (let k = 0; k < 3; k++) { let s = 0, n = 0; for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= W) continue; s += src[(yy * W + xx) * 3 + k]; n++; } dst[(y * W + x) * 3 + k] = s / n; } src = dst; }
      const nd = new Uint8Array(W * W * 4); for (let i = 0; i < W * W; i++) { nd[i * 4] = src[i * 3]; nd[i * 4 + 1] = src[i * 3 + 1]; nd[i * 4 + 2] = src[i * 3 + 2]; nd[i * 4 + 3] = 255; }
      texNat = tex(W, W, nd, {}); texBiome = tex(W, W, bio, { nearest: true });
    })();
    const CW = 256, CH = 128; let texCloud = tex(CW, CH, new Uint8Array(CW * CH).fill(90), { fmt: gl.R8, base: gl.RED, repeat: true });

    /* ---------- world buffers ---------- */
    let world = null, mesh = null;
    const W = { vaoT: gl.createVertexArray(), vbS: gl.createBuffer(), vbD: gl.createBuffer(), ib: gl.createBuffer(), nIdx: 0, vaoR: gl.createVertexArray(), vbR: gl.createBuffer(), ibR: gl.createBuffer(), nR: 0, month: -1 };
    const A = { vao: gl.createVertexArray(), vb: gl.createBuffer(), ib: gl.createBuffer(), n: 0 };
    const STRIDE = 15 * 4;
    gl.bindVertexArray(W.vaoT);
    gl.bindBuffer(gl.ARRAY_BUFFER, W.vbS);
    [[3, 0], [3, 3], [1, 6], [1, 7], [1, 8], [1, 9], [1, 10], [1, 11], [3, 12]].forEach(([n, o], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, STRIDE, o * 4); });
    gl.bindBuffer(gl.ARRAY_BUFFER, W.vbD); [[1, 0], [1, 1]].forEach(([n, o], i) => { gl.enableVertexAttribArray(9 + i); gl.vertexAttribPointer(9 + i, n, gl.FLOAT, false, 8, o * 4); });
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, W.ib);
    gl.bindVertexArray(W.vaoR); gl.bindBuffer(gl.ARRAY_BUFFER, W.vbR);
    [[3, 0], [3, 3], [1, 6], [1, 7], [1, 8], [1, 9]].forEach(([n, o], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 40, o * 4); });
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, W.ibR);
    gl.bindVertexArray(A.vao); gl.bindBuffer(gl.ARRAY_BUFFER, A.vb);
    [[3, 0], [3, 3], [1, 6], [1, 7], [1, 8], [1, 9]].forEach(([n, o], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 40, o * 4); });
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, A.ib); gl.bindVertexArray(null);

    const plateColor = (id, continental) => { const h = ((id * 0.61803398875) % 1), s = continental ? 0.5 : 0.62, l = continental ? 0.58 : 0.44, a = s * Math.min(l, 1 - l), f = (n) => { const k = (n + h * 12) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); }; return [f(0), f(8), f(4)].map((v) => Math.round(v * 255)); };

    /** one arrow per plate along its drift direction (ribbon vertex format: centre, perpendicular, side, width, elevation, discharge) */
    function buildArrows(plates) {
      const verts = [], idx = [];
      for (const p of plates) {
        const c = p.center, v = p.velocity, d = v[0] * c[0] + v[1] * c[1] + v[2] * c[2]; let tx = v[0] - d * c[0], ty = v[1] - d * c[1], tz = v[2] - d * c[2]; const tl = Math.hypot(tx, ty, tz), speed = Math.min(1, tl); if (tl < 1e-6) continue; tx /= tl; ty /= tl; tz /= tl;
        const len = 0.12 + 0.22 * speed, w = 0.0085, N = 8, pts = [];
        for (let k = 0; k <= N; k++) { const t = k / N, a = (t - 0.5) * len; let x = c[0] * Math.cos(a) + tx * Math.sin(a), y = c[1] * Math.cos(a) + ty * Math.sin(a), z = c[2] * Math.cos(a) + tz * Math.sin(a); const dx = -c[0] * Math.sin(a) + tx * Math.cos(a), dy = -c[1] * Math.sin(a) + ty * Math.cos(a), dz = -c[2] * Math.sin(a) + tz * Math.cos(a); pts.push([x, y, z, dx, dy, dz, k < N - 2 ? w : k === N - 2 ? w * 2.8 : 0]); }
        let prev = -1;
        for (const q of pts) { const px = q[1] * q[5] - q[2] * q[4], py = q[2] * q[3] - q[0] * q[5], pz = q[0] * q[4] - q[1] * q[3], l = Math.hypot(px, py, pz) || 1, base = verts.length / 10; for (const s of [-1, 1]) verts.push(q[0], q[1], q[2], px / l, py / l, pz / l, s, q[6], 4200, 6000); if (prev >= 0) idx.push(prev, prev + 1, base, prev + 1, base + 1, base); prev = base; }
      }
      return { verts: Float32Array.from(verts), idx: Uint32Array.from(idx) };
    }

    /** Upload a generated world. `r` is the engine result (typed arrays), `river` its ribbon geometry. */
    this.setWorld = function (r, m, river) {
      mesh = m; world = r; const N = m.N, pos = m.pos, tri = m.tri, data = new Float32Array(N * 15), rad = new Float32Array(N);
      for (let i = 0; i < N; i++) { const wd = r.lake[i] > 0 ? r.lake[i] : -r.elev[i]; rad[i] = 1 + (EX * 3 * Math.max(0, r.elev[i] + Math.max(wd, 0))) / 1000; } // normals use extra-exaggerated relief so hillshading reads at planet scale
      const nrm = new Float32Array(N * 3);
      for (let f = 0; f < tri.length; f += 3) {
        const a = tri[f], b = tri[f + 1], c = tri[f + 2], ra = rad[a], rb = rad[b], rc = rad[c];
        const ax = pos[3 * a] * ra, ay = pos[3 * a + 1] * ra, az = pos[3 * a + 2] * ra, ux = pos[3 * b] * rb - ax, uy = pos[3 * b + 1] * rb - ay, uz = pos[3 * b + 2] * rb - az, vx = pos[3 * c] * rc - ax, vy = pos[3 * c + 1] * rc - ay, vz = pos[3 * c + 2] * rc - az;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        for (const k of [a, b, c]) { nrm[3 * k] += nx; nrm[3 * k + 1] += ny; nrm[3 * k + 2] += nz; }
      }
      const pc = r.plates.map((p) => { const c = plateColor(p.id, p.continental); return c[0] + c[1] * 256 + c[2] * 65536; });
      const edge = m.spacing * 1.3;
      for (let i = 0; i < N; i++) {
        const o = i * 15, l = Math.hypot(nrm[3 * i], nrm[3 * i + 1], nrm[3 * i + 2]) || 1, wd = r.lake[i] > 0 ? r.lake[i] : -r.elev[i];
        data[o] = pos[3 * i]; data[o + 1] = pos[3 * i + 1]; data[o + 2] = pos[3 * i + 2]; data[o + 3] = nrm[3 * i] / l; data[o + 4] = nrm[3 * i + 1] / l; data[o + 5] = nrm[3 * i + 2] / l;
        data[o + 6] = r.elev[i]; data[o + 7] = wd; data[o + 8] = r.tAnn[i]; data[o + 9] = r.pAnn[i]; data[o + 10] = r.wet[i]; data[o + 11] = pc[r.plate[i]];
        const bt = r.bnd[i]; if (bt && r.bd[i] < edge) data[o + 11 + bt] = 1;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, W.vbS); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, W.ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, tri, gl.STATIC_DRAW); W.nIdx = tri.length;
      gl.bindBuffer(gl.ARRAY_BUFFER, W.vbR); gl.bufferData(gl.ARRAY_BUFFER, river.verts, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, W.ibR); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, river.idx, gl.STATIC_DRAW); W.nR = river.idx.length;
      const ar = buildArrows(r.plates); gl.bindBuffer(gl.ARRAY_BUFFER, A.vb); gl.bufferData(gl.ARRAY_BUFFER, ar.verts, gl.STATIC_DRAW); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, A.ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ar.idx, gl.STATIC_DRAW); A.n = ar.idx.length;
      W.month = -2; this.setMonth(this.month === undefined ? -1 : this.month);
      // cloud cover map: rainfall (and a little humidity from warmth) rasterised to an equirectangular texture
      const cm = new Uint8Array(CW * CH); let hint;
      for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
        const lo = ((x + 0.5) / CW - 0.5) * 2 * PI, la = ((y + 0.5) / CH - 0.5) * PI, c = (hint = m.locate(Math.cos(la) * Math.cos(lo), Math.sin(la), Math.cos(la) * Math.sin(lo), hint));
        cm[y * CW + x] = clamp(Math.round(255 * (0.15 + 0.85 * Math.sqrt(clamp(r.pAnn[c] / 2600, 0, 1)))), 0, 255);
      }
      gl.bindTexture(gl.TEXTURE_2D, texCloud); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, CW, CH, gl.RED, gl.UNSIGNED_BYTE, cm);
      // fast ray-march picking needs the surface height by cell
      this.dirty = true;
    };
    /** month -1 = annual; 0-11 = that month's temperature and rainfall go into the dynamic buffer */
    this.setMonth = function (mo) {
      this.month = mo; if (!world || W.month === mo) return; W.month = mo; const N = mesh.N, d = new Float32Array(N * 2);
      for (let i = 0; i < N; i++) { d[2 * i] = mo < 0 ? world.tAnn[i] : world.tM[i * 12 + mo]; d[2 * i + 1] = mo < 0 ? world.pAnn[i] / 12 : world.pM[i * 12 + mo]; }
      gl.bindBuffer(gl.ARRAY_BUFFER, W.vbD); gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW); this.dirty = true;
    };

    /* ---------- camera ---------- */
    const cam = this.cam = { lat: 0.35, lon: 0.5, alt: 2.4, altT: 2.4, heading: 0, vlat: 0, vlon: 0, fov: 38 * D2R };
    this.view = { spin: 0, sunLon: 1.1, sunLat: 0, mode: 0, month: -1, clouds: true, atmo: true, moon: true, stars: true, shadows: false, rivers: true, seaDepth: 1, riverWidth: 1 };
    this.scale = 1; this.dprCap = 2; this.adaptive = true; this.time = 0; this.dirty = true;
    this.stats = { frameMs: 0, fps: 0, scale: 1 };

    const heightAt = (dir) => { if (!mesh || !world) return 0; this._hint = mesh.locate(dir[0], dir[1], dir[2], this._hint); const i = this._hint; return Math.max(0, world.elev[i] + (world.lake[i] > 0 ? world.lake[i] : 0)); };
    const spinRot = (th) => [Math.cos(th), 0, -Math.sin(th), 0, 1, 0, Math.sin(th), 0, Math.cos(th)]; // mat3, column-major: local -> world
    const toLocal = (v, th) => { const c = Math.cos(th), s = Math.sin(th); return [c * v[0] - s * v[2], v[1], s * v[0] + c * v[2]]; };
    const toWorld = (v, th) => { const c = Math.cos(th), s = Math.sin(th); return [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]]; };
    this.toLocal = toLocal;

    const frame = () => {
      const lat = cam.lat, lon = cam.lon, r = [Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)], d = 1 + cam.alt;
      const el = Math.hypot(r[2], r[0]), e = el < 1e-6 ? [1, 0, 0] : [r[2] / el, 0, -r[0] / el], n = [r[1] * e[2] - r[2] * e[1], r[2] * e[0] - r[0] * e[2], r[0] * e[1] - r[1] * e[0]];
      const ch = Math.cos(cam.heading), sh = Math.sin(cam.heading), h = [ch * n[0] + sh * e[0], ch * n[1] + sh * e[1], ch * n[2] + sh * e[2]];
      const tilt = (1 - clamp((cam.alt - 0.02) / 0.5, 0, 1)) ** 1.5 * 1.2, ct = Math.cos(tilt), st = Math.sin(tilt);
      const f = [-r[0] * ct + h[0] * st, -r[1] * ct + h[1] * st, -r[2] * ct + h[2] * st], u = [r[0] * st + h[0] * ct, r[1] * st + h[1] * ct, r[2] * st + h[2] * ct];
      return { pos: [r[0] * d, r[1] * d, r[2] * d], r, f, u, tilt };
    };
    this.frame = frame;

    /* ---------- sizing ---------- */
    let cssW = 1, cssH = 1;
    this.resize = function () {
      const dpr = Math.min(window.devicePixelRatio || 1, this.dprCap); cssW = canvas.clientWidth || window.innerWidth; cssH = canvas.clientHeight || window.innerHeight;
      const w = Math.max(2, Math.round(cssW * dpr * this.scale)), h = Math.max(2, Math.round(cssH * dpr * this.scale));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      // portrait screens widen the vertical field of view so the whole globe still fits across
      const asp = cssW / cssH; cam.fov = 2 * Math.atan(Math.tan((38 * D2R) / 2) * Math.max(1, 1.12 / asp)); this.dirty = true;
    };

    /* ---------- draw ---------- */
    const sunVec = () => { const v = this.view, cl = Math.cos(v.sunLat); return [cl * Math.cos(v.sunLon), Math.sin(v.sunLat), cl * Math.sin(v.sunLon)]; };
    this.sun = sunVec;
    this.moon0 = [-6, 1.2, 3.5];
    /** the moon starts just off the planet's upper-left limb as seen from (lat, lon), then drifts around the planet */
    this.placeMoon = function (lat, lon) { const r = [Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)], e = [r[2] / Math.hypot(r[0], r[2]), 0, -r[0] / Math.hypot(r[0], r[2])], n = [r[1] * e[2] - r[2] * e[1], r[2] * e[0] - r[0] * e[2], r[0] * e[1] - r[1] * e[0]]; this.moon0 = [0, 1, 2].map((k) => -r[k] * 6.5 + e[k] * 4.6 + n[k] * 0.9); this.time0 = this.time; };
    this.moonPos = () => { const a = (this.time - (this.time0 || 0)) * 0.006, c = Math.cos(a), s = Math.sin(a), p = this.moon0; return [c * p[0] + s * p[2], p[1], -s * p[0] + c * p[2]]; };
    this.draw = function () {
      const v = this.view, W_ = canvas.width, H_ = canvas.height, fr = frame(), asp = W_ / H_, near = Math.max(2e-5, cam.alt * 0.06), far = fr.pos[0] * 0 + 1 + cam.alt + 3;
      const view = m4.look(fr.pos, fr.f, fr.u), P = m4.persp(cam.fov, asp, near, far), VP = m4.mul(P, view.m), tanH = Math.tan(cam.fov / 2), th = v.spin;
      const rot = spinRot(th), rotInv = [rot[0], rot[3], rot[6], rot[1], rot[4], rot[7], rot[2], rot[5], rot[8]], sun = sunVec();
      gl.viewport(0, 0, W_, H_); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.depthMask(true); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      // stars
      gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.useProgram(progStars.p); gl.bindVertexArray(emptyVao);
      const camUniforms = (pr) => { gl.uniform3fv(pr.u('uRight'), view.r); gl.uniform3fv(pr.u('uUp'), view.u); gl.uniform3fv(pr.u('uFwd'), fr.f); gl.uniform1f(pr.u('uTan'), tanH); gl.uniform1f(pr.u('uAspect'), asp); };
      camUniforms(progStars); gl.uniform1f(progStars.u('uTime'), this.time); gl.uniform1f(progStars.u('uStarVis'), v.stars ? 1 : 0.15); gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (world) {
        gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
        gl.useProgram(progTerrain.p); const u = progTerrain.u;
        gl.uniformMatrix4fv(u('uVP'), false, VP); gl.uniformMatrix3fv(u('uRot'), false, rot); gl.uniformMatrix3fv(u('uRotInv'), false, rotInv); gl.uniform1f(u('uEx'), EX);
        gl.uniform1i(u('uMode'), v.mode); gl.uniform3fv(u('uSun'), sun); gl.uniform3fv(u('uCam'), fr.pos); gl.uniform1f(u('uTime'), this.time); gl.uniform1f(u('uSeaDepthScale'), v.seaDepth);
        gl.uniform1f(u('uMonthOn'), v.month >= 0 ? 1 : 0); gl.uniform1f(u('uShadows'), v.shadows ? 1 : 0);
        [['uNat', texNat], ['uPalT', texPalT], ['uPalP', texPalP], ['uPalH', texPalH], ['uBiomeMap', texBiome], ['uCloudMap', texCloud]].forEach(([n, t], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(u(n), i); });
        gl.bindVertexArray(W.vaoT); gl.drawElements(gl.TRIANGLES, W.nIdx, gl.UNSIGNED_INT, 0);
        // rivers
        const vis = v.mode === 6 ? 1 : v.mode === 0 || v.mode === 4 || v.mode === 1 ? (v.rivers ? 1 : 0) : 0;
        if (vis > 0 && W.nR) {
          gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.disable(gl.CULL_FACE); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-2, -2);
          gl.useProgram(progRiver.p); const r_ = progRiver.u;
          gl.uniformMatrix4fv(r_('uVP'), false, VP); gl.uniformMatrix3fv(r_('uRot'), false, rot); gl.uniform1f(r_('uEx'), EX); gl.uniform3fv(r_('uCam'), fr.pos);
          gl.uniform1f(r_('uPxScale'), (2 * tanH) / H_); gl.uniform1f(r_('uLift'), 0.00003 + cam.alt * 0.0004); gl.uniform1f(r_('uWidthMul'), v.riverWidth); gl.uniform3fv(r_('uSun'), sun); gl.uniform1i(r_('uMode'), v.mode); gl.uniform1f(r_('uVis'), vis);
          gl.bindVertexArray(W.vaoR); gl.drawElements(gl.TRIANGLES, W.nR, gl.UNSIGNED_INT, 0);
          gl.disable(gl.POLYGON_OFFSET_FILL);
        }
        if (v.mode === 5 && A.n) {
          gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.disable(gl.CULL_FACE); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-3, -3);
          gl.useProgram(progRiver.p); const r_ = progRiver.u;
          gl.uniformMatrix4fv(r_('uVP'), false, VP); gl.uniformMatrix3fv(r_('uRot'), false, rot); gl.uniform1f(r_('uEx'), EX); gl.uniform3fv(r_('uCam'), fr.pos); gl.uniform1f(r_('uPxScale'), (2 * tanH) / H_); gl.uniform1f(r_('uLift'), 0.0006); gl.uniform1f(r_('uWidthMul'), 1); gl.uniform3fv(r_('uSun'), sun); gl.uniform1i(r_('uMode'), 5); gl.uniform1f(r_('uVis'), 1);
          gl.bindVertexArray(A.vao); gl.drawElements(gl.TRIANGLES, A.n, gl.UNSIGNED_INT, 0); gl.disable(gl.POLYGON_OFFSET_FILL);
        }
        // atmosphere, clouds, moon
        gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.CULL_FACE);
        gl.useProgram(progSky.p); const s = progSky.u; camUniforms(progSky); gl.uniform3fv(s('uCam'), fr.pos); gl.uniform3fv(s('uSun'), sun); gl.uniform3fv(s('uMoon'), this.moonPos()); gl.uniform1f(s('uMoonR'), 0.27);
        gl.uniform1f(s('uCloudVis'), v.clouds && v.mode === 0 ? 1 : 0); gl.uniform1f(s('uAtmoVis'), v.atmo ? 1 : 0); gl.uniform1f(s('uAtmoGain'), v.mode === 0 ? 1 : 0.4); gl.uniform1f(s('uMoonVis'), v.moon ? 1 : 0); gl.uniform1f(s('uPlanetRot'), th); gl.uniform1f(s('uTime'), this.time); gl.uniform1f(s('uPxAng'), (2 * tanH) / H_);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texCloud); gl.uniform1i(s('uCloudMap'), 0);
        gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.BLEND);
      }
      gl.bindVertexArray(null);
      this._last = { VP, pos: fr.pos, th, fr, view };
    };

    /* ---------- projection and picking ---------- */
    /** world point (planet-local direction at the given height) -> css pixel position, or null when hidden behind the planet */
    this.project = function (dirLocal, elevM) {
      if (!this._last) return null; const L = this._last, w = toWorld(dirLocal, L.th), rr = 1 + (EX * Math.max(0, elevM || 0)) / 1000, p = [w[0] * rr, w[1] * rr, w[2] * rr];
      const vis = (p[0] - L.pos[0]) * w[0] + (p[1] - L.pos[1]) * w[1] + (p[2] - L.pos[2]) * w[2];
      const M = L.VP, cx = M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12], cy = M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13], cw = M[3] * p[0] + M[7] * p[1] + M[11] * p[2] + M[15];
      if (cw <= 0 || vis > 0) return null; return { x: ((cx / cw) * 0.5 + 0.5) * cssW, y: (1 - ((cy / cw) * 0.5 + 0.5)) * cssH };
    };
    /** css pixel -> { cell, dir, elev } on the surface, or null when the ray misses the planet */
    this.pick = function (px, py) {
      if (!mesh || !world) return null; const fr = frame(), asp = cssW / cssH, tanH = Math.tan(cam.fov / 2), nx = (px / cssW) * 2 - 1, ny = 1 - (py / cssH) * 2;
      const right = [fr.f[1] * fr.u[2] - fr.f[2] * fr.u[1], fr.f[2] * fr.u[0] - fr.f[0] * fr.u[2], fr.f[0] * fr.u[1] - fr.f[1] * fr.u[0]]; const rl = Math.hypot(right[0], right[1], right[2]);
      let rd = [fr.f[0] + (nx * asp * tanH * right[0]) / rl + ny * tanH * fr.u[0], fr.f[1] + (nx * asp * tanH * right[1]) / rl + ny * tanH * fr.u[1], fr.f[2] + (nx * asp * tanH * right[2]) / rl + ny * tanH * fr.u[2]]; const dl = Math.hypot(rd[0], rd[1], rd[2]); rd = rd.map((x) => x / dl);
      const ro = fr.pos, b = ro[0] * rd[0] + ro[1] * rd[1] + ro[2] * rd[2], rTop = 1 + EX * 9.5 * 0.001, c = ro[0] ** 2 + ro[1] ** 2 + ro[2] ** 2 - rTop * rTop, disc = b * b - c; if (disc < 0) return null;
      let t0 = Math.max(0, -b - Math.sqrt(disc)); const tEnd = -b + Math.sqrt(disc), th = this.view.spin; let prevT = t0, hit = -1, loc, cell;
      const step = Math.max((tEnd - t0) / 90, 2e-4);
      for (let t = t0; t <= tEnd + step; t += step) {
        const p = [ro[0] + rd[0] * t, ro[1] + rd[1] * t, ro[2] + rd[2] * t], l = Math.hypot(p[0], p[1], p[2]); loc = toLocal([p[0] / l, p[1] / l, p[2] / l], th);
        const h = heightAt(loc); if (l <= 1 + (EX * h) / 1000) { hit = t; break; } prevT = t;
      }
      if (hit < 0) return null;
      let lo = prevT, hi = hit; for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2, p = [ro[0] + rd[0] * mid, ro[1] + rd[1] * mid, ro[2] + rd[2] * mid], l = Math.hypot(p[0], p[1], p[2]), q = toLocal([p[0] / l, p[1] / l, p[2] / l], th); if (l <= 1 + (EX * heightAt(q)) / 1000) hi = mid; else lo = mid; }
      const p = [ro[0] + rd[0] * hi, ro[1] + rd[1] * hi, ro[2] + rd[2] * hi], l = Math.hypot(p[0], p[1], p[2]); loc = toLocal([p[0] / l, p[1] / l, p[2] / l], th);
      cell = mesh.locate(loc[0], loc[1], loc[2], this._hint); this._hint = cell; return { cell, dir: loc, elev: world.elev[cell] };
    };
    /** nearest-cell lookup of a planet-local direction */
    this.cellAt = (dir) => (mesh ? (this._hint = mesh.locate(dir[0], dir[1], dir[2], this._hint)) : -1);

    /* ---------- camera motion ---------- */
    const dragRate = () => ((2 * Math.tan(cam.fov / 2)) / Math.max(cssH, 1)) * clamp(cam.alt, 0.0008, 3) * 0.95;
    this.orbit = function (dx, dy) { // dx, dy in css pixels: the surface follows the pointer
      const k = dragRate(), lat0 = cam.lat, ch = Math.cos(cam.heading), sh = Math.sin(cam.heading);
      const rx = -dx * k, ry = dy * k; // camera moves opposite to the drag, expressed in screen axes (right, up)
      const dn = rx * -sh + ry * ch, de = rx * ch + ry * sh; // rotate by heading into north / east
      cam.lat = clamp(cam.lat + dn, -1.5, 1.5); cam.lon += de / Math.max(0.12, Math.cos(lat0)); cam.lon = ((cam.lon + PI) % (2 * PI) + 2 * PI) % (2 * PI) - PI;
      cam.vlat = dn; cam.vlon = de / Math.max(0.12, Math.cos(lat0));
    };
    this.zoom = function (factor) { cam.altT = clamp(cam.altT * factor, minAlt(), 9); };
    const minAlt = () => { const h = mesh && world ? heightAt(toLocal([Math.cos(cam.lat) * Math.cos(cam.lon), Math.sin(cam.lat), Math.cos(cam.lat) * Math.sin(cam.lon)], self.view.spin)) : 0; return (EX * h) / 1000 + 0.00035; };
    this.flyTo = function (latRad, lonRad, alt) { this.fly = { lat: latRad, lon: lonRad, alt: alt === undefined ? cam.altT : alt, t: 0, from: { lat: cam.lat, lon: cam.lon, alt: cam.alt } }; };
    this.update = function (dt, opts) {
      const reduced = opts && opts.reduced, damp = reduced ? 1 : Math.exp(-dt * 3.2);
      if (this.fly) {
        const f = this.fly; f.t = Math.min(1, f.t + dt / (reduced ? 0.01 : 1.6)); const e = f.t < 0.5 ? 4 * f.t ** 3 : 1 - Math.pow(-2 * f.t + 2, 3) / 2;
        let dl = f.lon - f.from.lon; dl = ((dl + PI) % (2 * PI) + 2 * PI) % (2 * PI) - PI; cam.lat = f.from.lat + (f.lat - f.from.lat) * e; cam.lon = f.from.lon + dl * e; cam.altT = f.alt; cam.alt = f.from.alt + (f.alt - f.from.alt) * e; if (f.t >= 1) this.fly = null; this.dirty = true;
      } else if (!this.dragging) { if (Math.abs(cam.vlat) + Math.abs(cam.vlon) > 1e-6) { cam.lat = clamp(cam.lat + cam.vlat, -1.5, 1.5); cam.lon += cam.vlon; this.dirty = true; } cam.vlat *= damp; cam.vlon *= damp; if (Math.abs(cam.vlat) < 1e-6) cam.vlat = 0; if (Math.abs(cam.vlon) < 1e-6) cam.vlon = 0; }
      const mn = minAlt(); cam.altT = Math.max(cam.altT, mn);
      const ka = reduced ? 1 : 1 - Math.exp(-dt * 9); if (Math.abs(cam.altT - cam.alt) > 1e-6 * cam.alt) { cam.alt += (cam.altT - cam.alt) * ka; this.dirty = true; } cam.alt = Math.max(cam.alt, mn);
    };

    /* ---------- adaptive resolution ---------- */
    let slow = 0, fast = 0, lastT = 0;
    this.tick = function (now) {
      const dt = lastT ? now - lastT : 16; lastT = now; this.stats.frameMs = this.stats.frameMs * 0.9 + dt * 0.1; this.stats.fps = 1000 / this.stats.frameMs; this.stats.scale = this.scale;
      if (!this.adaptive) return;
      if (dt > 40) { slow++; fast = 0; } else if (dt < 22) { fast++; slow = 0; } else { slow = 0; fast = 0; }
      if (slow >= 4 && this.scale > 0.45) { this.scale = Math.max(0.45, this.scale * 0.85); slow = 0; this.resize(); } else if (fast >= 90 && this.scale < 1) { this.scale = Math.min(1, this.scale * 1.12); fast = 0; this.resize(); }
    };
    /** render n frames with a GPU sync after each; returns the average milliseconds (used by the benchmark in the README) */
    this.benchmark = function (n) { const px = new Uint8Array(4), t0 = performance.now(); for (let i = 0; i < n; i++) { this.time += 0.016; this.draw(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); } return (performance.now() - t0) / n; };
    this.dispose = function () { const e = gl.getExtension('WEBGL_lose_context'); if (e) e.loseContext(); };
    this.mesh = () => mesh; this.world = () => world;
  };
})();
