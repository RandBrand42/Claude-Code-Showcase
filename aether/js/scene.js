/**
 * Aether / scene.js - the scene description shared by the WebGL renderer and the CPU reference tracer (UMD).
 *
 * A scene is plain JSON-able data: objects (analytic primitives + signed-distance shapes, each with one material),
 * a procedural sky/sun, a thin-lens camera and a few render settings. `compile()` turns it into the flat form both
 * renderers consume (rotation matrices, bounding radii, light-selection probabilities, sun cone) and `pack()` writes
 * the typed arrays that become shader uniforms. Also home of the procedural sky and camera-ray maths, which the
 * fragment shader mirrors.
 */
(function (g, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('./math.js') : g.Aether.Math);
  if (isNode) module.exports = api; else { g.Aether = g.Aether || {}; g.Aether.Scene = api; }
})(typeof self !== 'undefined' ? self : globalThis, function (M) {
  'use strict';
  const { PI, clamp, norm, cross, dot, sub, mul, add, lerp, smoothstep, lum } = M;

  const TYPE = { sphere: 0, box: 1, plane: 2, roundbox: 3, torus: 4, blob: 5, quad: 6 };
  const KIND = { surface: 0, glass: 1, emissive: 2 };
  const MAX_OBJ = 16, MAX_LIGHTS = 8;
  const SDF_TYPES = [TYPE.roundbox, TYPE.torus, TYPE.blob];

  // sRGB <-> linear for the colour pickers
  const s2l = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const l2s = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
  const hexToLinear = (hex) => { const n = parseInt(hex.slice(1), 16); return [s2l((n >> 16 & 255) / 255), s2l((n >> 8 & 255) / 255), s2l((n & 255) / 255)]; };
  const linearToHex = (c) => '#' + c.map((v) => Math.round(clamp(l2s(clamp(v, 0, 1)), 0, 1) * 255).toString(16).padStart(2, '0')).join('');
  /** Authoring helper: colours below are written in sRGB hex and stored linear. */
  const hx = hexToLinear;

  // ---- materials ------------------------------------------------------------------------------------------
  const mat = (o) => Object.assign({ kind: KIND.surface, color: [0.8, 0.8, 0.8], rough: 0.5, metal: 0, ior: 1.5, emit: 0, coat: 0, density: 1.5, checker: 0 }, o);
  const diffuse = (color, o) => mat(Object.assign({ color, rough: 1, metal: 0 }, o));
  const metal = (color, rough, o) => mat(Object.assign({ color, rough, metal: 1 }, o));
  const glass = (color, o) => mat(Object.assign({ kind: KIND.glass, color: color || [1, 1, 1], rough: 0, ior: 1.5, density: 1.5 }, o));
  const light = (color, emit) => mat({ kind: KIND.emissive, color, emit });

  let uid = 0;
  const obj = (name, type, pos, size, material, o) => Object.assign({ id: ++uid, name, type, pos, size, yaw: 0, pitch: 0, mat: material, movable: true }, o);
  const sphere = (name, pos, r, m, o) => obj(name, TYPE.sphere, pos, [r, 0, 0, 0], m, o);
  const box = (name, pos, half, m, o) => obj(name, TYPE.box, pos, [half[0], half[1], half[2], 0], m, o);
  const wall = (name, pos, half, m) => box(name, pos, half, m, { movable: false });
  const plane = (name, y, m) => obj(name, TYPE.plane, [0, y, 0], [0, 1, 0, y], m, { movable: false });
  const roundbox = (name, pos, half, r, m, o) => obj(name, TYPE.roundbox, pos, [half[0], half[1], half[2], r], m, o);
  const torus = (name, pos, R, r, m, o) => obj(name, TYPE.torus, pos, [R, r, 0, 0], m, o);
  const blob = (name, pos, r, m, o) => obj(name, TYPE.blob, pos, [r, r * 0.55, r * 0.35, r * 0.42], m, o);
  const quad = (name, pos, hx, hz, aim, m) => obj(name, TYPE.quad, pos, [hx, hz, 0, 0], m, { aim, isLight: true });

  const baseSky = (o) => Object.assign({ on: true, time: 14, gain: 1, sunOn: true, sunIntensity: 4, sunSize: 0.03, azimuth: 0.9, env: [0, 0, 0] }, o);
  const baseCam = (o) => Object.assign({ target: [0, 1, 0], yaw: 0.5, pitch: 0.28, dist: 8, fov: 34, aperture: 0, focus: 0 }, o);

  // ---- presets --------------------------------------------------------------------------------------------
  const PRESETS = {
    cornell() {
      const white = diffuse(hx('#d9d5cc'));
      return {
        name: 'Cornell Box', exposure: 1.25, maxDepth: 6,
        sky: baseSky({ on: false, sunOn: false }),
        camera: baseCam({ target: [0, 1.95, 0], yaw: 0, pitch: 0.02, dist: 9.4, fov: 36 }),
        objects: [
          wall('Floor', [0, -0.1, 0], [2.1, 0.1, 2.1], white),
          wall('Ceiling', [0, 4.1, 0], [2.1, 0.1, 2.1], white),
          wall('Back wall', [0, 2, -2.1], [2.1, 2.1, 0.1], white),
          wall('Left wall', [-2.1, 2, 0], [0.1, 2.1, 2.1], diffuse(hx('#b3251f'))),
          wall('Right wall', [2.1, 2, 0], [0.1, 2.1, 2.1], diffuse(hx('#2f8f3f'))),
          quad('Ceiling light', [0, 3.99, 0], 0.62, 0.62, [0, 0, 0], light(hx('#fff1dc'), 22)),
          box('Tall block', [-0.75, 1.2, -0.65], [0.62, 1.2, 0.62], white, { yaw: 0.4 }),
          sphere('Glass sphere', [0.78, 0.62, 0.55], 0.62, glass(hx('#f4fbff'), { ior: 1.52, density: 0.4 })),
          roundbox('Gold cube', [-1.2, 0.34, 0.85], [0.34, 0.34, 0.34], 0.07, metal(hx('#e8b44f'), 0.22, { coat: 0 }), { yaw: 0.45 }),
        ],
      };
    },
    garden() {
      return {
        name: 'Glass Garden', exposure: 1.0, maxDepth: 8,
        sky: baseSky({ time: 15.2, gain: 1, sunIntensity: 4.2, sunSize: 0.04, azimuth: 0.7 }),
        camera: baseCam({ target: [0, 0.55, 0], yaw: -0.35, pitch: 0.2, dist: 7.6, fov: 36, aperture: 0.045, focus: 7.1 }),
        objects: [
          plane('Lawn tiles', 0, diffuse(hx('#a8b09a'), { checker: 1.0, rough: 1 })),
          sphere('Clear glass', [-0.15, 0.7, 0.2], 0.7, glass([1, 1, 1], { ior: 1.5, density: 0.2 })),
          sphere('Emerald glass', [1.35, 0.5, 0.95], 0.5, glass(hx('#1fbf6a'), { ior: 1.58, density: 1.9 })),
          sphere('Amber glass', [-1.55, 0.42, 1.0], 0.42, glass(hx('#f0a420'), { ior: 1.45, density: 1.7 })),
          torus('Sapphire ring', [-1.35, 0.2, -1.3], 0.7, 0.2, glass(hx('#3a7bff'), { ior: 1.55, density: 2.2 }), { pitch: 0.35, yaw: 0.4 }),
          blob('Rose blob', [1.55, 0.62, -0.9], 0.66, glass(hx('#ff6f91'), { ior: 1.5, density: 1.6, rough: 0 }), { yaw: 0.8 }),
          sphere('Terracotta', [0.35, 0.32, 1.75], 0.32, diffuse(hx('#c8603a'), { rough: 0.8 })),
          sphere('Brass', [0.4, 0.26, -1.55], 0.26, metal(hx('#d8a84a'), 0.12)),
          box('Slate block', [3.2, 0.35, 0.2], [0.55, 0.35, 0.55], diffuse(hx('#4b5058')), { yaw: 0.5 }),
        ],
      };
    },
    studio() {
      const floor = mat({ color: hx('#16171a'), rough: 0.18, metal: 0, coat: 1, checker: 0 });
      return {
        name: 'Studio Metal', exposure: 1.35, maxDepth: 6,
        sky: baseSky({ on: false, sunOn: false, env: [0.03, 0.032, 0.04] }),
        camera: baseCam({ target: [0, 0.8, 0], yaw: 0.0, pitch: 0.2, dist: 8.2, fov: 38, aperture: 0.03, focus: 7.9 }),
        objects: [
          plane('Studio floor', 0, floor),
          sphere('Chrome sphere', [-1.55, 0.75, 0.15], 0.75, metal([0.95, 0.95, 0.96], 0.0)),
          torus('Gold ring', [0.0, 0.34, 0.9], 0.62, 0.22, metal(hx('#e6b24c'), 0.28), { pitch: 0.0 }),
          blob('Copper blob', [0.95, 0.65, -0.55], 0.68, metal(hx('#d1713f'), 0.13), { yaw: -0.4 }),
          roundbox('Satin block', [-0.3, 0.45, -1.35], [0.45, 0.45, 0.45], 0.1, metal(hx('#aeb4be'), 0.5), { yaw: 0.6 }),
          sphere('Ember', [2.2, 0.25, 1.2], 0.25, light(hx('#ffb25c'), 6)),
          quad('Softbox left', [-2.35, 2.75, 0.6], 0.6, 0.5, [0, 0.6, 0], light(hx('#e8f0ff'), 17)),
          quad('Softbox right', [2.55, 2.45, 0.4], 0.55, 0.7, [0, 0.6, 0], light(hx('#ffd9a6'), 18)),
          quad('Rim strip', [0.6, 3.3, -3.6], 1.6, 0.2, [0, 0.6, 0], light(hx('#ffffff'), 16)),
        ],
      };
    },
    courtyard() {
      const plaster = diffuse(hx('#d9b58f'), { rough: 1 });
      return {
        name: 'Sunset Courtyard', exposure: 1.0, maxDepth: 6,
        sky: baseSky({ time: 17.05, gain: 1, sunIntensity: 4.6, sunSize: 0.035, azimuth: -0.75 }),
        camera: baseCam({ target: [0.2, 0.8, -0.2], yaw: 0.5, pitch: 0.14, dist: 9.6, fov: 38, aperture: 0.03, focus: 9.2 }),
        objects: [
          plane('Flagstones', 0, diffuse(hx('#b79d83'), { checker: 1.5, rough: 1 })),
          wall('Back wall', [0, 2.2, -4.2], [6, 2.2, 0.35], plaster),
          wall('Pillar left', [-3.3, 1.7, -2.2], [0.4, 1.7, 0.4], plaster),
          wall('Pillar right', [3.4, 1.7, -2.0], [0.4, 1.7, 0.4], plaster),
          roundbox('Lacquer cube', [-1.4, 0.55, 0.3], [0.55, 0.55, 0.55], 0.12, mat({ color: hx('#b3141a'), rough: 0.15, metal: 0, coat: 1 }), { yaw: 0.5 }),
          sphere('Gold orb', [0.35, 0.75, -0.55], 0.75, metal(hx('#f0b94d'), 0.08)),
          sphere('Glass orb', [1.85, 0.5, 0.75], 0.5, glass(hx('#ffe9d2'), { ior: 1.5, density: 0.6 })),
          torus('Copper ring', [-2.1, 0.62, -1.1], 0.62, 0.17, metal(hx('#c8744a'), 0.22), { pitch: 1.5, yaw: 0.5 }),
          blob('Jade blob', [2.7, 0.55, -0.7], 0.55, mat({ color: hx('#3f9d7a'), rough: 0.25, coat: 1 }), { yaw: 0.3 }),
        ],
      };
    },
  };
  const PRESET_ORDER = ['cornell', 'garden', 'studio', 'courtyard'];
  const make = (key) => PRESETS[key]();
  const clone = (s) => JSON.parse(JSON.stringify(s));

  // ---- sky / sun ------------------------------------------------------------------------------------------
  /** Sun elevation (radians) from the time-of-day slider: horizon at 06:00 and 18:00, 70 degrees at noon. */
  const sunElevation = (time) => Math.sin(PI * (time - 6) / 12) * 1.22;
  function sunDirection(sky) {
    const e = sunElevation(sky.time), c = Math.cos(e);
    return [c * Math.sin(sky.azimuth), Math.sin(e), c * Math.cos(sky.azimuth)];
  }
  /** Sun irradiance colour: warm and dimmer near the horizon (crude air-mass reddening). */
  function sunColor(e) {
    const w = smoothstep(0.0, 0.5, e);
    const col = lerp([1.0, 0.42, 0.16], [1.0, 0.95, 0.86], w);
    return mul(col, smoothstep(-0.06, 0.14, e));
  }
  /** Procedural sky radiance without the sun disc (the disc is sampled explicitly). Mirrors skyRad() in shader.js. */
  function skyRadiance(sky, rd) {
    let r = [sky.env[0], sky.env[1], sky.env[2]];
    if (sky.furnace !== undefined) return [sky.furnace, sky.furnace, sky.furnace];
    if (!sky.on) return r;
    const sd = sunDirection(sky), e = sd[1];
    const day = smoothstep(-0.18, 0.2, e);
    const tw = Math.exp(-Math.abs(e) * 5) * smoothstep(-0.3, -0.05, e);
    const zen = lerp([0.004, 0.007, 0.02], [0.13, 0.3, 0.72], day);
    let hor = lerp([0.012, 0.014, 0.03], [0.62, 0.76, 0.92], day);
    hor = lerp(hor, [0.95, 0.4, 0.14], tw * 0.75);
    const k = Math.pow(1 - Math.max(rd[1], 0), 4);
    let col = lerp(zen, hor, k);
    const s = Math.max(dot(rd, sd), 0);
    const glow = tw * Math.pow(s, 6) * 0.9 + day * Math.pow(s, 40) * 0.25;
    col = add(col, mul([1.0, 0.5, 0.2], glow));
    if (rd[1] < 0) { // ground haze below the horizon
      const gcol = mul(lerp([0.3, 0.32, 0.3], hor, 0.4), 0.2 + 0.8 * day);
      col = lerp(hor, gcol, smoothstep(0, 0.12, -rd[1]));
    }
    return add(r, mul(col, sky.gain));
  }
  function sunInfo(sky) {
    if (!sky.on || !sky.sunOn) return { on: false, dir: [0, 1, 0], cosMax: 1, omega: 0, rad: [0, 0, 0], irradiance: [0, 0, 0] };
    const dir = sunDirection(sky), col = sunColor(dir[1]);
    const cosMax = Math.cos(sky.sunSize), omega = 2 * PI * (1 - cosMax);
    const irr = mul(col, sky.sunIntensity);
    return { on: lum(irr) > 1e-4, dir, cosMax, omega, rad: mul(irr, 1 / omega), irradiance: irr };
  }

  // ---- compile --------------------------------------------------------------------------------------------
  /** local->world axes (columns): Ry(yaw) Rx(pitch); for aimed quads the local -Y axis points at `aim`. */
  function frameOf(o) {
    if (o.type === TYPE.quad && o.aim) {
      const y = norm(sub(o.pos, o.aim)); // emission leaves along local -Y, i.e. towards the aim point
      const up = Math.abs(y[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0];
      const x = norm(cross(up, y)), z = cross(x, y);
      return [x, y, z];
    }
    const cy = Math.cos(o.yaw), sy = Math.sin(o.yaw), cp = Math.cos(o.pitch), sp = Math.sin(o.pitch);
    // Ry*Rx columns
    return [[cy, 0, -sy], [sy * sp, cp, cy * sp], [sy * cp, -sp, cy * cp]];
  }
  const boundRadius = (o) => {
    const s = o.size;
    switch (o.type) {
      case TYPE.sphere: return s[0];
      case TYPE.box: return Math.hypot(s[0], s[1], s[2]);
      case TYPE.roundbox: return Math.hypot(s[0], s[1], s[2]);
      case TYPE.torus: return s[0] + s[1];
      case TYPE.blob: return s[1] + s[0] * 1.05 + s[2] * 0.6;
      case TYPE.quad: return Math.hypot(s[0], s[2] || s[1]);
      default: return 1e30;
    }
  };

  function compile(scene) {
    if (scene.objects.length > MAX_OBJ) throw new Error('too many objects');
    const objs = scene.objects.map((o, idx) => {
      const ax = frameOf(o); // columns of local->world
      const R = [ax[0][0], ax[0][1], ax[0][2], ax[1][0], ax[1][1], ax[1][2], ax[2][0], ax[2][1], ax[2][2]]; // rows = axes => world->local
      const size = o.type === TYPE.quad ? [o.size[0], o.size[1], o.size[1], 0] : o.size.slice();
      if (o.type === TYPE.plane) { size[3] = o.pos[1]; }
      return { idx, type: o.type, pos: o.pos.slice(), size, R, bound: boundRadius(Object.assign({}, o, { size })), mat: o.mat, name: o.name, lightProb: 0, emitN: o.type === TYPE.quad ? mul(ax[1], -1) : null };
    });
    const sun = sunInfo(scene.sky);
    // light-selection probabilities proportional to a crude power estimate (floored so every light is reachable)
    const lights = [];
    objs.forEach((o) => {
      if (o.mat.kind !== KIND.emissive || (o.type !== TYPE.sphere && o.type !== TYPE.quad)) return;
      const L = lum(o.mat.color) * o.mat.emit;
      const area = o.type === TYPE.sphere ? 4 * PI * o.size[0] * o.size[0] : 4 * o.size[0] * o.size[1];
      if (L * area > 0) lights.push({ idx: o.idx, w: L * area });
    });
    const sunShare = sun.on ? (lights.length ? 0.5 : 1) : 0;
    const total = lights.reduce((a, l) => a + l.w, 0);
    lights.forEach((l) => { l.prob = (1 - sunShare) * Math.max(l.w / total, 0.04); });
    const norm2 = lights.reduce((a, l) => a + l.prob, 0);
    if (norm2 > 0) lights.forEach((l) => { l.prob *= (1 - sunShare) / norm2; objs[l.idx].lightProb = l.prob; });
    sun.prob = sunShare;
    return { n: objs.length, objs, lights: lights.slice(0, MAX_LIGHTS - 1), sun, sky: scene.sky, camera: scene.camera, maxDepth: scene.maxDepth, exposure: scene.exposure, fakeCaustics: scene.fakeCaustics !== false };
  }

  /** Typed arrays for the shader uniforms (see shader.js). Rotation matrices are written column-major. */
  function pack(c) {
    const P = new Float32Array(MAX_OBJ * 4), S = new Float32Array(MAX_OBJ * 4), X = new Float32Array(MAX_OBJ * 4);
    const A = new Float32Array(MAX_OBJ * 4), B = new Float32Array(MAX_OBJ * 4), C = new Float32Array(MAX_OBJ * 4), R = new Float32Array(MAX_OBJ * 9);
    c.objs.forEach((o, i) => {
      P.set([o.pos[0], o.pos[1], o.pos[2], o.type], i * 4);
      S.set(o.size, i * 4);
      X.set([Math.min(o.bound, 1e5), 0, 0, 0], i * 4);
      A.set([o.mat.color[0], o.mat.color[1], o.mat.color[2], o.mat.kind], i * 4);
      B.set([o.mat.rough, o.mat.metal, o.mat.ior, o.mat.emit], i * 4);
      C.set([o.mat.coat, o.mat.density, o.mat.checker, o.lightProb], i * 4);
      for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) R[i * 9 + q * 3 + r] = o.R[r * 3 + q];
    });
    const idx = new Int32Array(MAX_LIGHTS).fill(-2), cdf = new Float32Array(MAX_LIGHTS).fill(2);
    let acc = 0, n = 0;
    c.lights.forEach((l) => { acc += l.prob; idx[n] = l.idx; cdf[n++] = acc; });
    if (c.sun.on) { acc += c.sun.prob; idx[n] = -1; cdf[n++] = 1.0; }
    if (n > 0) cdf[n - 1] = 1.0001;
    return { P, S, X, A, B, C, R, lightIdx: idx, lightCdf: cdf, nLights: n };
  }

  // ---- camera ---------------------------------------------------------------------------------------------
  /** aspect (optional): portrait frames widen the vertical field of view so the horizontal coverage never drops below that of a 1.2:1 frame. */
  function cameraBasis(cam, aspect) {
    const cp = Math.cos(cam.pitch);
    const pos = add(cam.target, mul([cp * Math.sin(cam.yaw), Math.sin(cam.pitch), cp * Math.cos(cam.yaw)], cam.dist));
    const f = norm(sub(cam.target, pos)), r = norm(cross(f, [0, 1, 0])), u = cross(r, f);
    return { pos, f, r, u, tanHalf: Math.tan(cam.fov * PI / 360) * (aspect && aspect < 1.2 ? 1.2 / aspect : 1), aperture: cam.aperture, focus: cam.focus > 0 ? cam.focus : cam.dist };
  }
  /** Thin-lens primary ray. ndc in [-1,1] (y up); (lx,ly) a unit-disk lens sample. */
  function generateRay(cb, aspect, nx, ny, lx, ly) {
    const dp = norm(add(add(cb.f, mul(cb.r, nx * aspect * cb.tanHalf)), mul(cb.u, ny * cb.tanHalf)));
    const fp = add(cb.pos, mul(dp, cb.focus / dot(dp, cb.f)));
    const ro = add(cb.pos, add(mul(cb.r, lx * cb.aperture), mul(cb.u, ly * cb.aperture)));
    return { ro, rd: norm(sub(fp, ro)) };
  }

  return { TYPE, KIND, MAX_OBJ, MAX_LIGHTS, SDF_TYPES, PRESETS, PRESET_ORDER, make, clone, mat, hexToLinear, linearToHex, sunElevation, sunDirection, sunColor, skyRadiance, sunInfo, compile, pack, cameraBasis, generateRay, frameOf };
});
