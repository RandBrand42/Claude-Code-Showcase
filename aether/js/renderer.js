/**
 * Aether / renderer.js - the WebGL2 progressive path-tracing engine.
 *
 *  - Two accumulation "targets": `still` (full quality, resolution = tier scale) and `move` (small, used while the
 *    camera moves and as an instant preview after any change). Each target is a ping-pong pair of float framebuffers
 *    (RGBA32F running mean + E[L^2], RGBA16F first-hit normal/depth) or, without float render targets, one RGBA8
 *    dithered sqrt-encoded pair.
 *  - A "round" is one new sample for every pixel. Rounds are cut into horizontal bands (scissor) sized from the
 *    measured ms-per-pixel so a single animation frame never blocks for long, even on a software rasteriser.
 *  - Display pass: optional a-trous denoise, bloom, exposure, ACES, sRGB, dither.
 */
(function (g) {
  'use strict';
  const A = g.Aether = g.Aether || {};
  const SH = A.Shaders, SC = A.Scene;

  function compile(gl, type, src, label) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader "' + label + '" failed: ' + gl.getShaderInfoLog(s));
    return s;
  }
  function program(gl, fs, label, defines) {
    const ins = (src) => (defines ? src.replace('\n', '\n' + defines + '\n') : src);
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, SH.VERT, 'vert'));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, ins(fs), label));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Link "' + label + '" failed: ' + gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i), name = info.name.replace(/\[0\]$/, ''); u[name] = gl.getUniformLocation(p, info.name); }
    return { p, u };
  }

  function create(canvas, options) {
    options = options || {};
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    if (!gl) return null;
    const hasFloat = !!gl.getExtension('EXT_color_buffer_float') && !options.forceRGBA8;
    const F8 = !hasFloat;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);

    const progs = {
      trace: program(gl, SH.TRACE, 'trace', F8 ? '#define F8' : '#define MRT'),
      display: program(gl, SH.DISPLAY, 'display'),
    };
    if (!F8) {
      progs.denoise = program(gl, SH.DENOISE, 'denoise');
      progs.bloomDown = program(gl, SH.BLOOM_DOWN, 'bloomDown');
      progs.bloomBlur = program(gl, SH.BLOOM_BLUR, 'bloomBlur');
      progs.noise = program(gl, SH.NOISE, 'noise');
    }

    // ---- textures / targets ----
    function tex(w, h, internal, linear) {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
      const f = linear ? gl.LINEAR : gl.NEAREST;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    }
    function fbo(attachments) {
      const f = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      attachments.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
      gl.drawBuffers(attachments.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer incomplete');
      return f;
    }
    function makeTarget(w, h) {
      w = Math.max(8, Math.round(w)); h = Math.max(8, Math.round(h));
      const t = { w, h, n: 0, row: 0, read: 0, tex0: [], tex1: [], fb: [], dn: [], dnFb: [] };
      for (let i = 0; i < 2; i++) {
        if (F8) { t.tex0.push(tex(w, h, gl.RGBA8)); t.fb.push(fbo([t.tex0[i]])); }
        else {
          t.tex0.push(tex(w, h, gl.RGBA32F)); t.tex1.push(tex(w, h, gl.RGBA16F));
          t.fb.push(fbo([t.tex0[i], t.tex1[i]]));
          t.dn.push(tex(w, h, gl.RGBA16F)); t.dnFb.push(fbo([t.dn[i]]));
        }
      }
      return t;
    }
    function freeTarget(t) {
      if (!t) return;
      [...t.tex0, ...t.tex1, ...t.dn].forEach((x) => gl.deleteTexture(x));
      [...t.fb, ...t.dnFb].forEach((x) => gl.deleteFramebuffer(x));
    }
    const bloom = { w: 0, h: 0, tex: [], fb: [] };
    function ensureBloom(w, h) {
      const bw = Math.max(8, w >> 2), bh = Math.max(8, h >> 2);
      if (bloom.w === bw && bloom.h === bh) return;
      bloom.tex.forEach((x) => gl.deleteTexture(x)); bloom.fb.forEach((x) => gl.deleteFramebuffer(x));
      bloom.w = bw; bloom.h = bh; bloom.tex = []; bloom.fb = [];
      for (let i = 0; i < 2; i++) { bloom.tex.push(tex(bw, bh, gl.RGBA16F, true)); bloom.fb.push(fbo([bloom.tex[i]])); }
    }
    let noiseTex = null, noiseFb = null;
    if (!F8) { noiseTex = tex(32, 32, gl.RGBA32F); noiseFb = fbo([noiseTex]); }

    const R = {
      gl, canvas, floatOK: !F8,
      still: null, move: null, compiled: null, packed: null,
      settings: { exposure: 1.2, bloom: 0.22, denoise: true, vignette: 0.18, clamp: 40, targetSamples: 1024 },
      msPerPx: 0.0005, stats: { noise: NaN, mean: 0 }, // msPerPx: measured path-tracing cost, feeds the resolution controller
      lastInteract: -1e9, salt: 1, dirty: true, paused: false, calibrated: false,
    };

    // ---- scene / camera uniforms ----
    function setSceneUniforms() {
      const c = R.compiled, p = R.packed, u = progs.trace.u;
      gl.useProgram(progs.trace.p);
      gl.uniform1i(u.uNObj, c.n);
      gl.uniform4fv(u.uP, p.P); gl.uniform4fv(u.uS, p.S); gl.uniform4fv(u.uX, p.X);
      gl.uniform4fv(u.uA, p.A); gl.uniform4fv(u.uB, p.B); gl.uniform4fv(u.uC, p.C);
      gl.uniformMatrix3fv(u.uRot, false, p.R);
      gl.uniform1i(u.uNLights, p.nLights); gl.uniform1iv(u.uLightIdx, p.lightIdx); gl.uniform1fv(u.uLightCdf, p.lightCdf);
      const sun = c.sun, sky = c.sky, sd = SC.sunDirection(sky);
      gl.uniform3fv(u.uSunDir, sd); gl.uniform3fv(u.uSunRad, sun.rad); gl.uniform3fv(u.uEnv, sky.env);
      gl.uniform1f(u.uSunOn, sun.on ? 1 : 0); gl.uniform1f(u.uCosSun, sun.cosMax); gl.uniform1f(u.uSunOmega, sun.omega || 1);
      gl.uniform1f(u.uSunProb, sun.prob || 0); gl.uniform1f(u.uSkyOn, sky.on ? 1 : 0); gl.uniform1f(u.uSkyGain, sky.gain);
      gl.uniform1i(u.uMaxDepth, c.maxDepth); gl.uniform1i(u.uFake, c.fakeCaustics ? 1 : 0); gl.uniform1f(u.uClamp, R.settings.clamp);
      const cb = SC.cameraBasis(c.camera, R.still ? R.still.w / R.still.h : 1.5);
      gl.uniform3fv(u.uCamPos, cb.pos); gl.uniform3fv(u.uCamF, cb.f); gl.uniform3fv(u.uCamR, cb.r); gl.uniform3fv(u.uCamU, cb.u);
      gl.uniform1f(u.uTanHalf, cb.tanHalf); gl.uniform1f(u.uAperture, cb.aperture); gl.uniform1f(u.uFocus, cb.focus);
    }

    /** Give the renderer a (compiled) scene; resets accumulation. Call again after any scene/camera/setting change. */
    R.setCompiled = function (c) {
      R.compiled = c; R.packed = SC.pack(c);
      setSceneUniforms(); R.reset();
    };
    /** Camera-only update (cheap): new camera uniforms, restart accumulation. */
    R.setCamera = function (cam) {
      R.compiled.camera = cam;
      const u = progs.trace.u, cb = SC.cameraBasis(cam, R.still.w / R.still.h);
      gl.useProgram(progs.trace.p);
      gl.uniform3fv(u.uCamPos, cb.pos); gl.uniform3fv(u.uCamF, cb.f); gl.uniform3fv(u.uCamR, cb.r); gl.uniform3fv(u.uCamU, cb.u);
      gl.uniform1f(u.uTanHalf, cb.tanHalf); gl.uniform1f(u.uAperture, cb.aperture); gl.uniform1f(u.uFocus, cb.focus);
      R.reset();
    };
    R.reset = function () {
      for (const t of [R.still, R.move]) if (t) { t.n = 0; t.row = 0; t.read = 0; }
      R.salt = (R.salt * 1664525 + 1013904223) >>> 0; R.dirty = true; R.stats.noise = NaN;
    };
    R.interacting = function (now) { R.lastInteract = now; };

    R.resize = function (w, h, moveScale) {
      w = Math.max(16, Math.round(w)); h = Math.max(16, Math.round(h));
      const mw = Math.max(16, Math.round(w * moveScale)), mh = Math.max(16, Math.round(h * moveScale));
      if (!R.still || R.still.w !== w || R.still.h !== h) { freeTarget(R.still); R.still = makeTarget(w, h); canvas.width = w; canvas.height = h; }
      if (!R.move || R.move.w !== mw || R.move.h !== mh) { freeTarget(R.move); R.move = makeTarget(mw, mh); }
      if (R.compiled) R.setCamera(R.compiled.camera); else R.reset(); // the aspect ratio may have changed
    };

    // ---- rendering ----
    function renderBand(t, rows) {
      const u = progs.trace.u, wr = 1 - t.read;
      gl.useProgram(progs.trace.p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb[wr]);
      gl.viewport(0, 0, t.w, t.h);
      gl.enable(gl.SCISSOR_TEST); gl.scissor(0, t.row, t.w, rows);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.tex0[t.read]); gl.uniform1i(u.uPrev0, 0);
      if (!F8) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, t.tex1[t.read]); gl.uniform1i(u.uPrev1, 1); }
      gl.uniform2f(u.uRes, t.w, t.h); gl.uniform1i(u.uFrame, t.n); gl.uniform1ui(u.uSalt, R.salt);
      gl.uniform1f(u.uBlend, 1 / (t.n + 1));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.SCISSOR_TEST);
      t.row += rows;
      if (t.row >= t.h) { t.row = 0; t.read = wr; t.n++; R.dirty = true; }
      return wr;
    }
    /**
     * Pick what to render next: while the camera moves (or right after a change) the small preview target, otherwise the
     * full-quality target until it reaches the sample limit.
     */
    function chooseTarget(now) {
      const moving = now - R.lastInteract < 220;
      if (moving) return R.move.n < 6 ? R.move : null;
      if (R.still.n === 0 && R.move.n < 1) return R.move;
      return R.still.n < R.settings.targetSamples ? R.still : null;
    }
    const work = { px: 30000, fence: null, reduced: false, lastPx: 0, lastT: 0, presentEvery: 16, lastPresent: -1e9 };
    R.minSlicePx = 6000;
    R.rate = 0; // pixels per millisecond actually sustained while rendering (feeds the resolution controller)
    /**
     * One animation frame of GPU work: a slice of path tracing plus (when something changed and it is due) the display pass.
     * The slice size is tuned by feedback (AIMD) so a frame's work finishes within about one display frame: a fence is
     * polled at the start of the next frame (no blocking readback, so no driver stall warnings). If it has signalled, the
     * slice grows and presenting speeds up; if not, nothing more is queued, the slice shrinks and presenting backs off.
     */
    R.frame = function (now) {
      if (!R.still) return false;
      const dt = Math.min(now - (work.lastT || now), 100); work.lastT = now;
      if (work.fence) {
        if (gl.getSyncParameter(work.fence, gl.SYNC_STATUS) === gl.SIGNALED) {
          gl.deleteSync(work.fence); work.fence = null; work.reduced = false;
          work.px = Math.min(work.px * 1.25, 6e6); work.presentEvery = Math.max(16, work.presentEvery * 0.7);
          R.busyMs = (R.busyMs || 0) + dt; R.pxDone = (R.pxDone || 0) + work.lastPx;
          if (R.busyMs > 700) { const r = R.pxDone / R.busyMs; R.rate = R.rate ? R.rate * 0.5 + r * 0.5 : r; R.busyMs = 0; R.pxDone = 0; R.calibrated = true; R.msPerPx = 1 / R.rate; }
        } else {
          if (!work.reduced) { work.px = Math.max(work.px * 0.7, R.minSlicePx); work.presentEvery = Math.min(work.presentEvery * 1.6, 450); work.reduced = true; }
          R.busyMs = (R.busyMs || 0) + dt;
          return false;
        }
      }
      let remaining = R.paused ? 0 : work.px, did = false, guard = 0;
      while (remaining > 0 && guard++ < 96) {
        const t = chooseTarget(now); if (!t) break;
        const rows = Math.max(1, Math.min(Math.floor(remaining / t.w), t.h - t.row));
        renderBand(t, rows); remaining -= rows * t.w; did = true;
      }
      let shown = false;
      if (R.dirty && now - work.lastPresent >= (did ? work.presentEvery : 0)) { shown = R.present(); work.lastPresent = now; }
      if (did || shown) { work.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); work.lastPx = did ? work.px - Math.max(remaining, 0) : 0; work.reduced = false; }
      return did;
    };

    /** Async framebuffer readback (pixel pack buffer + fence poll: never stalls the pipeline). Resolves to Float32Array RGBA. */
    function readAsync(fb, attachment, w, h) {
      return new Promise((resolve, reject) => {
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf); gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 16, gl.STREAM_READ);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.readBuffer(gl.COLOR_ATTACHMENT0 + attachment);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, 0);
        gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
        const poll = () => {
          const r = gl.clientWaitSync(fence, 0, 0);
          if (r === gl.WAIT_FAILED) { gl.deleteSync(fence); gl.deleteBuffer(buf); reject(new Error('readback failed')); return; }
          if (r === gl.TIMEOUT_EXPIRED) { setTimeout(poll, 4); return; }
          const out = new Float32Array(w * h * 4);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          gl.deleteBuffer(buf); gl.deleteSync(fence); resolve(out);
        };
        poll();
      });
    }

    // ---- presenting ----
    function bindTex(unit, t) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); }
    function fullscreen(f, w, h) { gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.viewport(0, 0, w, h); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    R.displayTarget = function () {
      if (R.still && R.still.n > 0) return R.still;
      if (R.move && R.move.n > 0) return R.move;
      return null;
    };
    R.present = function () {
      const t = R.displayTarget(); if (!t) return false;
      const S = R.settings; let src = t.tex0[t.read];
      if (!F8 && S.denoise && t.n >= 1) { // 3 a-trous iterations: tex0 -> dn0 -> dn1 -> dn0
        const u = progs.denoise.u; gl.useProgram(progs.denoise.p);
        const sigma = Math.min(Math.max(Number.isFinite(R.stats.noise) ? R.stats.noise : 0.2, 0.004), 0.5);
        bindTex(1, t.tex1[t.read]); gl.uniform1i(u.uAux, 1); gl.uniform1f(u.uSigma, sigma);
        let from = src;
        for (let i = 0; i < 3; i++) {
          bindTex(0, from); gl.uniform1i(u.uColor, 0); gl.uniform1i(u.uStep, 1 << i);
          fullscreen(t.dnFb[i & 1], t.w, t.h); from = t.dn[i & 1];
        }
        src = from;
      }
      let bloomOn = !F8 && S.bloom > 0;
      if (bloomOn) {
        ensureBloom(t.w, t.h);
        gl.useProgram(progs.bloomDown.p); bindTex(0, src); gl.uniform1i(progs.bloomDown.u.uSrc, 0);
        gl.uniform1f(progs.bloomDown.u.uExposure, S.exposure); gl.uniform1i(progs.bloomDown.u.uF8, 0);
        fullscreen(bloom.fb[0], bloom.w, bloom.h);
        gl.useProgram(progs.bloomBlur.p); gl.uniform1i(progs.bloomBlur.u.uSrc, 0);
        for (let k = 0; k < 2; k++) { // two separable passes: radius ~ 8 quarter-res texels
          bindTex(0, bloom.tex[0]); gl.uniform2f(progs.bloomBlur.u.uDir, 1, 0); fullscreen(bloom.fb[1], bloom.w, bloom.h);
          bindTex(0, bloom.tex[1]); gl.uniform2f(progs.bloomBlur.u.uDir, 0, 1); fullscreen(bloom.fb[0], bloom.w, bloom.h);
        }
      }
      const u = progs.display.u; gl.useProgram(progs.display.p);
      bindTex(0, src); gl.uniform1i(u.uSrc, 0);
      bindTex(1, bloomOn ? bloom.tex[0] : src); gl.uniform1i(u.uBloom, 1);
      gl.uniform1f(u.uExposure, S.exposure); gl.uniform1f(u.uBloomAmt, bloomOn ? S.bloom : 0); gl.uniform1f(u.uVig, S.vignette);
      gl.uniform1f(u.uSeed, (t.n * 7.13) % 97); gl.uniform1i(u.uF8, F8 ? 1 : 0); gl.uniform2f(u.uOut, canvas.width, canvas.height);
      fullscreen(null, canvas.width, canvas.height);
      R.dirty = false;
      return true;
    };

    /** Relative standard error of the pixel means (image average), via a 32x32 GPU reduction read back asynchronously. */
    let noisePending = false;
    R.measureNoise = function () {
      const t = R.still; if (F8 || !t || t.n < 2 || noisePending) return;
      noisePending = true;
      const u = progs.noise.u, n = t.n; gl.useProgram(progs.noise.p);
      bindTex(0, t.tex0[t.read]); gl.uniform1i(u.uAcc, 0); gl.uniform1f(u.uN, n);
      fullscreen(noiseFb, 32, 32);
      readAsync(noiseFb, 0, 32, 32).then((buf) => {
        let s = 0, m = 0, k = 0;
        for (let i = 0; i < buf.length; i += 4) if (Number.isFinite(buf[i])) { s += buf[i]; m += buf[i + 1]; k++; }
        if (R.still && R.still.n >= n) { R.stats.noise = k ? s / k : NaN; R.stats.mean = k ? m / k : 0; }
        noisePending = false;
      }, () => { noisePending = false; });
    };

    /** Test hook: read the accumulation buffer (RGBA32F: rgb mean, E[L^2]) and the normal/depth buffer; count corrupted values. */
    R.debugReadback = async function (which) {
      const t = which === 'move' ? R.move : R.still;
      if (F8 || !t || t.n === 0) return { available: false, samples: t ? t.n : 0 };
      const fb = t.fb[t.read], n = t.n;
      const [buf, aux] = await Promise.all([readAsync(fb, 0, t.w, t.h), readAsync(fb, 1, t.w, t.h)]); // both reads are queued before any await
      let nan = 0, inf = 0, neg = 0, max = 0, lumSum = 0, cnt = 0;
      const scan = (a, isAux) => { for (let i = 0; i < a.length; i++) { const v = a[i]; if (v !== v) nan++; else if (v === Infinity || v === -Infinity) inf++; else if (v < 0 && (!isAux || (i & 3) === 3)) neg++; } };
      scan(buf, false); scan(aux, true);
      for (let i = 0; i < buf.length; i += 4) { const l = 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2]; lumSum += l; if (l > max) max = l; cnt++; }
      return { available: true, samples: n, width: t.w, height: t.h, pixels: cnt, values: (buf.length + aux.length), nan, inf, negative: neg, maxLuminance: max, meanLuminance: lumSum / cnt };
    };
    /** Test hook: the accumulated linear image (RGBA32F, rows bottom-up) for CPU-vs-GPU comparison. */
    R.readLinear = async function () {
      const t = R.still; if (F8 || !t || t.n === 0) return null;
      const data = await readAsync(t.fb[t.read], 0, t.w, t.h);
      return { width: t.w, height: t.h, samples: t.n, data };
    };

    R.dispose = function () { freeTarget(R.still); freeTarget(R.move); };
    R.info = function () {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return { renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), float: !F8 };
    };
    return R;
  }

  A.Renderer = { create };
})(typeof self !== 'undefined' ? self : globalThis);
