/**
 * Aether / app.js - application shell: state, panel, camera + object interaction, the render loop, export,
 * test hooks (window.Aether.*) and the no-WebGL2 CPU fallback.
 */
(function () {
  'use strict';
  const A = window.Aether, M = A.Math, S = A.Scene, C = A.CPU, UI = A.UI, el = UI.el;
  const $ = (id) => document.getElementById(id);
  const qs = new URLSearchParams(location.search);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('aether.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('aether.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
  };
  const isPhone = () => window.innerWidth <= 860;
  const TIERS = { auto: 0.5, draft: 0.4, balanced: 0.7, high: 1.0 };
  const PRESET_INFO = {
    cornell: ['Cornell Box', 'colour bleeding, soft area light'],
    garden: ['Glass Garden', 'tinted glass, caustic-ish light'],
    studio: ['Studio Metal', 'GGX metals, softboxes'],
    courtyard: ['Sunset Courtyard', 'low sun, long shadows'],
  };

  const st = {
    key: 'cornell', scene: null, compiled: null, home: null, sel: -1, focusMode: false,
    tier: store.get('tier', 'auto'), scale: 0.5, fixed: null, depth: null, ev: 0, lightGain: 1, lightScale: 1,
    hold: false, camDirty: false, lastRead: 0, autoAt: 0, noiseAt: 0, hintGone: false, ui: {},
  };
  if (!TIERS[st.tier]) st.tier = 'auto';
  st.scale = TIERS[st.tier];
  let R = null;

  // ------------------------------------------------------------------------------------------------ toast
  let toastT = 0;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2300); }

  // ------------------------------------------------------------------------------------------------ scene state
  function loadPreset(key) {
    if (!S.PRESETS[key]) return;
    st.key = key; st.scene = S.make(key);
    st.scene.fakeCaustics = store.get('fake', true);
    st.home = JSON.parse(JSON.stringify(st.scene.camera));
    st.sel = -1; st.lightGain = 1; st.lightScale = 1; st.ev = Math.log2(st.scene.exposure);
    if (st.depth == null) st.depth = st.scene.maxDepth; else st.scene.maxDepth = st.depth;
    $('vfScene').textContent = PRESET_INFO[key][0].toUpperCase();
    rebuild(); renderSelection(); drawReticle(); syncAll(); updatePresetButtons();
  }
  /** Re-compile the scene (applying the global lamp sliders) and hand it to the renderer; restarts accumulation. */
  function rebuild() {
    const sc = st.scene;
    const objects = sc.objects.map((o) => {
      if (o.mat.kind !== S.KIND.emissive || (o.type !== S.TYPE.sphere && o.type !== S.TYPE.quad)) return o;
      const k = st.lightScale, c = Object.assign({}, o);
      c.mat = Object.assign({}, o.mat, { emit: o.mat.emit * st.lightGain });
      c.size = o.size.map((v, i) => (i < (o.type === S.TYPE.quad ? 2 : 1) ? v * k : v));
      return c;
    });
    st.compiled = S.compile(Object.assign({}, sc, { objects, maxDepth: st.depth }));
    if (R) { R.settings.exposure = Math.pow(2, st.ev); R.setCompiled(st.compiled); }
  }
  const cam = () => st.scene.camera;
  function camChanged() { st.camDirty = true; }

  // ------------------------------------------------------------------------------------------------ resolution
  const stageSize = () => { const r = $('stage').getBoundingClientRect(); return [Math.max(64, r.width), Math.max(64, r.height)]; };
  function moveScale(w, h) {
    const px = 12 / Math.max(R.msPerPx, 1e-5);
    return Math.min(0.6, Math.max(0.18, Math.sqrt(px / (w * h))));
  }
  function applyResolution() {
    if (!R) return;
    const [cw, ch] = stageSize(); let w, h;
    if (st.fixed) [w, h] = st.fixed;
    else {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = cw * dpr * st.scale; h = ch * dpr * st.scale;
      const k = Math.min(1, Math.sqrt(2.2e6 / (w * h))); w *= k; h *= k;
    }
    R.resize(w, h, st.fixed ? 0.5 : moveScale(w, h)); R.minSlicePx = Math.max(6000, 0.5 * w * h);
    const c = $('gl').style; // a fixed test resolution is letter-boxed instead of stretched
    if (st.fixed) { const k = Math.min(cw / w, ch / h); c.inset = 'auto'; c.left = '50%'; c.top = '50%'; c.width = w * k + 'px'; c.height = h * k + 'px'; c.transform = 'translate(-50%,-50%)'; }
    else { c.inset = '0'; c.left = c.top = ''; c.width = c.height = '100%'; c.transform = ''; }
  }
  let resizeT = 0;
  function onResize() { clearTimeout(resizeT); resizeT = setTimeout(() => { applyResolution(); drawReticle(); }, 140); }

  // ------------------------------------------------------------------------------------------------ panel
  function buildPanel() {
    const P = $('panel'); P.innerHTML = '';
    const u = st.ui;

    // scene presets
    const sScene = UI.section('Scene', 'scene', 'keys 1-4');
    const grid = el('div', { class: 'presets' }); u.presetBtns = {};
    S.PRESET_ORDER.forEach((k, i) => {
      const b = el('button', { type: 'button', class: 'preset', 'aria-pressed': 'false', title: PRESET_INFO[k][0] }, UI.PRESET_GLYPH[k] + '<span>' + PRESET_INFO[k][0] + '<small>' + PRESET_INFO[k][1] + '</small></span><em class="key">' + (i + 1) + '</em>');
      b.addEventListener('click', () => { loadPreset(k); toast(PRESET_INFO[k][0]); });
      grid.append(b); u.presetBtns[k] = b;
    });
    sScene.root.append(grid); P.append(sScene.root);

    // selection
    u.selSec = UI.section('Selection', 'object'); u.selBody = el('div'); u.selSec.root.append(u.selBody); P.append(u.selSec.root);

    // lights & sky
    const sSky = UI.section('Lights & sky', 'sun'); u.sky = {};
    u.sky.on = UI.toggle({ label: 'Sky & sun light', checked: true, onChange: (v) => { st.scene.sky.on = v; st.scene.sky.sunOn = v; rebuild(); } });
    u.sky.time = UI.slider({ label: 'Time of day', min: 4.5, max: 19.5, step: 0.05, value: 14, fmt: (v) => { const h = Math.floor(v), m = Math.round((v - h) * 60); return String(h).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }, onInput: (v) => { st.scene.sky.time = v; rebuild(); } });
    u.sky.sun = UI.slider({ label: 'Sun power', min: 0, max: 10, step: 0.05, value: 4, fmt: (v) => v.toFixed(1), onInput: (v) => { st.scene.sky.sunIntensity = v; rebuild(); } });
    u.sky.size = UI.slider({ label: 'Sun size', min: 0.005, max: 0.25, step: 0.001, value: 0.03, fmt: (v) => (v * 114.6).toFixed(1) + '°', onInput: (v) => { st.scene.sky.sunSize = v; rebuild(); } });
    u.sky.gain = UI.slider({ label: 'Sky glow', min: 0, max: 3, step: 0.02, value: 1, fmt: (v) => v.toFixed(2), onInput: (v) => { st.scene.sky.gain = v; rebuild(); } });
    u.lampGain = UI.slider({ label: 'Lamp power', min: 0, max: 4, step: 0.02, value: 1, fmt: (v) => '×' + v.toFixed(2), onInput: (v) => { st.lightGain = v; rebuild(); } });
    u.lampSize = UI.slider({ label: 'Lamp size', min: 0.2, max: 3, step: 0.02, value: 1, fmt: (v) => '×' + v.toFixed(2), onInput: (v) => { st.lightScale = v; rebuild(); } });
    sSky.root.append(u.sky.on.root, u.sky.time.root, u.sky.sun.root, u.sky.size.root, u.sky.gain.root, u.lampGain.root, u.lampSize.root); P.append(sSky.root);

    // camera
    const sCam = UI.section('Camera', 'camera'); u.cam = {};
    u.cam.fov = UI.slider({ label: 'Field of view', min: 14, max: 80, step: 0.5, value: 36, fmt: (v) => v.toFixed(0) + '°', onInput: (v) => { cam().fov = v; camChanged(); } });
    u.cam.ap = UI.slider({ label: 'Aperture', min: 0, max: 0.25, step: 0.002, value: 0, fmt: (v) => (v === 0 ? 'pin' : v.toFixed(3)), onInput: (v) => { cam().aperture = v; camChanged(); } });
    u.cam.focus = UI.slider({ label: 'Focus distance', min: 1, max: 30, step: 0.05, value: 8, fmt: (v) => v.toFixed(1), onInput: (v) => { cam().focus = v; camChanged(); } });
    u.focusBtn = UI.button('Pick focus', 'focus', '', () => toggleFocusMode(), 'Click a surface to focus on it (F)');
    const bb = el('div', { class: 'btns' }); bb.append(u.focusBtn, UI.button('Reset view', 'reset', '', () => { st.scene.camera = JSON.parse(JSON.stringify(st.home)); st.compiled.camera = st.scene.camera; syncCamera(); camChanged(); }, 'Back to the preset camera (Home)'));
    sCam.root.append(u.cam.fov.root, u.cam.ap.root, u.cam.focus.root, bb); P.append(sCam.root);

    // render
    const sRen = UI.section('Render', 'sliders'); u.ren = {};
    u.ren.tier = UI.seg({ label: 'Resolution', mt: true, value: st.tier, options: [{ v: 'auto', label: 'Auto', title: 'Pick a resolution that keeps a sample pass under about a third of a second' }, { v: 'draft', label: 'Draft' }, { v: 'balanced', label: 'Balanced' }, { v: 'high', label: 'High' }], onChange: (v) => setTier(v) });
    u.ren.depth = UI.slider({ label: 'Bounces', min: 1, max: 12, step: 1, value: 6, fmt: (v) => String(v), onInput: (v) => { st.depth = v; st.scene.maxDepth = v; rebuild(); $('rdDepth').textContent = v; } });
    u.ren.ev = UI.slider({ label: 'Exposure', min: -3, max: 3, step: 0.05, value: 0, fmt: (v) => (v >= 0 ? '+' : '') + v.toFixed(1) + ' EV', onInput: (v) => { st.ev = v; R.settings.exposure = Math.pow(2, v); R.dirty = true; } });
    u.ren.bloom = UI.slider({ label: 'Bloom', min: 0, max: 1.5, step: 0.01, value: 0.22, fmt: (v) => v.toFixed(2), onInput: (v) => { R.settings.bloom = v; store.set('bloom', v); R.dirty = true; } });
    u.ren.denoise = UI.toggle({ label: 'Denoise (a-trous)', checked: true, onChange: (v) => { R.settings.denoise = v; store.set('denoise', v); R.dirty = true; toast(v ? 'Denoise on' : 'Raw samples'); } });
    u.ren.fake = UI.toggle({ label: 'Fast caustics through glass', checked: true, onChange: (v) => { st.scene.fakeCaustics = v; store.set('fake', v); rebuild(); } });
    u.ren.stop = UI.seg({ label: 'Stop at', mt: true, value: 1024, options: [{ v: 256, label: '256' }, { v: 1024, label: '1k' }, { v: 4096, label: '4k' }, { v: 1e9, label: '∞' }], onChange: (v) => { R.settings.targetSamples = v; store.set('stop', v); u.ren.stop.set(v); R.dirty = true; } });
    sRen.root.append(u.ren.tier.root, u.ren.depth.root, u.ren.ev.root, u.ren.bloom.root, u.ren.denoise.root, u.ren.fake.root, u.ren.stop.root);
    const ob = el('div', { class: 'btns' });
    u.pauseBtn = UI.button('Pause', 'pause', '', () => togglePause(), 'Pause / resume (Space)');
    ob.append(u.pauseBtn, UI.button('Restart', 'reset', '', () => { R.reset(); toast('Accumulation restarted'); }, 'Restart accumulation (R)'),
      UI.button('Render PNG', 'download', 'primary full', () => exportPNG(), 'Save the current image as a PNG (P)'));
    sRen.root.append(ob); P.append(sRen.root);
    const foot = el('p', { class: 'note' }, 'Press <kbd>?</kbd> for shortcuts. No network, no libraries: every pixel is computed by one hand-written fragment shader.');
    P.append(foot);
  }
  function updatePresetButtons() { for (const k in st.ui.presetBtns) st.ui.presetBtns[k].setAttribute('aria-pressed', String(k === st.key)); }
  function syncCamera() { const c = cam(), u = st.ui.cam; u.fov.set(c.fov); u.ap.set(c.aperture); u.focus.set(c.focus > 0 ? c.focus : c.dist); }
  function syncAll() {
    const u = st.ui, sk = st.scene.sky;
    u.sky.on.set(sk.on); u.sky.time.set(sk.time); u.sky.sun.set(sk.sunIntensity); u.sky.size.set(sk.sunSize); u.sky.gain.set(sk.gain);
    u.lampGain.set(st.lightGain); u.lampSize.set(st.lightScale);
    syncCamera(); u.ren.depth.set(st.depth); u.ren.ev.set(st.ev); u.ren.fake.set(st.scene.fakeCaustics !== false);
    $('rdDepth').textContent = st.depth;
  }

  // ---- selection panel (rebuilt whenever the selection or the material kind changes) ----
  function renderSelection() {
    const body = st.ui.selBody; body.innerHTML = '';
    const o = st.scene.objects[st.sel];
    if (!o) { body.append(el('p', { class: 'empty' }, 'Click an object to edit its material. Drag movable objects and lamps across the floor.')); return; }
    const m = o.mat, kindLabel = ['SURFACE', 'GLASS', 'LIGHT'][m.kind];
    const head = el('div', { class: 'sel-head' }, '<span class="nm"></span><span class="pill">' + kindLabel + '</span>'); head.querySelector('.nm').textContent = o.name;
    body.append(head);
    const set = () => rebuild();
    if (o.movable) {
      body.append(UI.seg({ label: 'Material type', mt: true, value: m.kind, options: [{ v: 0, label: 'Surface' }, { v: 1, label: 'Glass' }, { v: 2, label: 'Light' }], onChange: (k) => {
        if (k === m.kind) return;
        m.kind = k;
        if (k === 2 && m.emit < 1) m.emit = 6;
        if (k === 1) { m.ior = m.ior || 1.5; m.rough = Math.min(m.rough, 0.3); if (o.type === S.TYPE.plane) m.kind = 0; }
        if (k === 0 && m.rough < 0.02) m.rough = 0.3;
        renderSelection(); set();
      } }).root);
    }
    const color = el('input', { type: 'color', 'aria-label': 'Colour' }); color.value = S.linearToHex(m.color);
    color.addEventListener('input', () => { m.color = S.hexToLinear(color.value); set(); });
    const crow = el('div', { class: 'row wide' }); crow.append(el('label', { text: m.kind === 1 ? 'Tint' : 'Colour' }), color); body.append(crow);
    const sl = (label, key, min, max, step, fmt) => body.append(UI.slider({ label, min, max, step, value: m[key], fmt, onInput: (v) => { m[key] = v; set(); } }).root);
    if (m.kind === 0) { sl('Roughness', 'rough', 0, 1, 0.01, (v) => v.toFixed(2)); sl('Metallic', 'metal', 0, 1, 0.01, (v) => v.toFixed(2)); sl('Clearcoat', 'coat', 0, 1, 0.01, (v) => v.toFixed(2)); }
    else if (m.kind === 1) { sl('IOR', 'ior', 1.0, 2.6, 0.01, (v) => v.toFixed(2)); sl('Roughness', 'rough', 0, 0.5, 0.01, (v) => v.toFixed(2)); sl('Absorption', 'density', 0, 8, 0.05, (v) => v.toFixed(1)); }
    else {
      sl('Emission', 'emit', 0, 40, 0.1, (v) => v.toFixed(1));
      if (o.type === S.TYPE.sphere || o.type === S.TYPE.quad) {
        o.size0 = o.size0 || o.size.slice();
        const cur = o.size[0] / o.size0[0];
        body.append(UI.slider({ label: 'Size', min: 0.15, max: 3, step: 0.01, value: cur, fmt: (v) => '×' + v.toFixed(2), onInput: (v) => { o.size = o.size0.map((x, i) => (i < (o.type === S.TYPE.quad ? 2 : 1) ? x * v : x)); set(); } }).root);
      }
    }
    if (!o.movable) body.append(el('p', { class: 'note' }, 'Fixed scene geometry: its material is editable, its position is not.'));
  }
  function select(id) { st.sel = id; renderSelection(); drawReticle(); }

  // ------------------------------------------------------------------------------------------------ actions
  function setTier(v) { st.tier = v; st.scale = TIERS[v]; st.ui.ren.tier.set(v); store.set('tier', v); st.fixed = null; applyResolution(); toast('Resolution: ' + v); }
  function togglePause() { R.paused = !R.paused; st.ui.pauseBtn.setAttribute('aria-pressed', String(R.paused)); st.ui.pauseBtn.querySelector('span').textContent = R.paused ? 'Resume' : 'Pause'; toast(R.paused ? 'Paused' : 'Resumed'); }
  function toggleFocusMode(on) {
    st.focusMode = on == null ? !st.focusMode : on;
    $('gl').classList.toggle('focus-pick', st.focusMode); st.ui.focusBtn.setAttribute('aria-pressed', String(st.focusMode));
    if (st.focusMode) toast('Click a surface to focus');
  }
  function setFocus(d) { cam().focus = d; st.ui.cam.focus.set(d); camChanged(); toast('Focus distance ' + d.toFixed(2)); }
  function togglePanel(force) {
    const closed = force == null ? !document.body.classList.contains('panel-closed') : !force;
    document.body.classList.toggle('panel-closed', closed); $('btnPanel').setAttribute('aria-expanded', String(!closed)); store.set('panelClosed', closed);
    setTimeout(onResize, 350);
  }
  /** Present the current accumulation and save it as a PNG. Resolves to {width,height,spp,bytes,dataUrl?}. */
  function exportPNG(opts) {
    opts = opts || {};
    return new Promise((resolve) => {
      R.present();
      const c = $('gl'), spp = Math.max(R.still.n, R.still.n ? 0 : R.move.n);
      c.toBlob((blob) => {
        if (!blob) { toast('Export failed'); resolve(null); return; }
        const name = 'aether-' + st.key + '-' + spp + 'spp.png';
        if (opts.download !== false) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); toast('Saved ' + name + ' (' + c.width + '×' + c.height + ')'); }
        if (opts.dataUrl) { const fr = new FileReader(); fr.onload = () => resolve({ width: c.width, height: c.height, spp, bytes: blob.size, name, dataUrl: fr.result }); fr.readAsDataURL(blob); }
        else resolve({ width: c.width, height: c.height, spp, bytes: blob.size, name });
      }, 'image/png');
    });
  }

  // ------------------------------------------------------------------------------------------------ pointer interaction
  const pointers = new Map(); let drag = null, pinch = null;
  function rayOf(e) {
    const r = $('gl').getBoundingClientRect(), nx = (e.clientX - r.left) / r.width * 2 - 1, ny = 1 - (e.clientY - r.top) / r.height * 2;
    const cb = S.cameraBasis(cam(), r.width / r.height), ray = S.generateRay(cb, r.width / r.height, nx, ny, 0, 0);
    return { ro: ray.ro, rd: ray.rd, cb };
  }
  function pickAt(e) {
    const { ro, rd, cb } = rayOf(e), h = C.sceneHit(st.compiled, ro, rd, Infinity, -1);
    return h ? { id: h.id, t: h.t, depth: h.t * M.dot(rd, cb.f) } : null;
  }
  const touch = () => { R.interacting(performance.now()); if (!st.hintGone) { st.hintGone = true; $('hint').classList.add('gone'); } };
  function planePoint(e, y) {
    const { ro, rd } = rayOf(e);
    if (Math.abs(rd[1]) < 1e-4) return null;
    const t = (y - ro[1]) / rd[1];
    return t > 0 ? [ro[0] + rd[0] * t, y, ro[2] + rd[2] * t] : null;
  }
  function bindPointer() {
    const gl = $('gl');
    gl.addEventListener('contextmenu', (e) => e.preventDefault());
    gl.addEventListener('pointerdown', (e) => {
      gl.focus({ preventScroll: true });
      try { gl.setPointerCapture(e.pointerId); } catch (err) { /* synthetic or already-released pointer */ }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }; drag = { mode: 'pinch', moved: true }; return; }
      const hit = pickAt(e);
      if (e.altKey || st.focusMode) { if (hit) setFocus(hit.depth); toggleFocusMode(false); drag = null; return; }
      const pan = e.button === 2 || e.shiftKey || e.ctrlKey || e.metaKey;
      const o = hit ? st.scene.objects[hit.id] : null;
      if (!pan && o && o.movable) {
        select(hit.id);
        const p = planePoint(e, o.pos[1]);
        drag = { mode: 'obj', id: hit.id, sx: e.clientX, sy: e.clientY, off: p ? [o.pos[0] - p[0], o.pos[2] - p[2]] : [0, 0], moved: false };
      } else drag = { mode: pan ? 'pan' : 'orbit', sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, moved: false, hit: hit ? hit.id : -1 };
      gl.classList.add('dragging'); touch();
    });
    gl.addEventListener('pointermove', (e) => {
      const p = pointers.get(e.pointerId);
      if (!drag) {
        if (e.pointerType === 'mouse' && !st.focusMode) { const h = pickAt(e); gl.classList.toggle('over-obj', !!(h && st.scene.objects[h.id].movable)); }
        return;
      }
      if (drag.mode === 'pinch' && pointers.size === 2 && p) {
        p.x = e.clientX; p.y = e.clientY;
        const [a, b] = [...pointers.values()], d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const c = cam(); c.dist = Math.min(40, Math.max(1.5, c.dist * pinch.d / Math.max(d, 1))); panBy(mx - pinch.mx, my - pinch.my);
        pinch.d = d; pinch.mx = mx; pinch.my = my; camChanged(); touch(); return;
      }
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 4) drag.moved = true;
      if (!drag.moved) return;
      touch();
      if (drag.mode === 'orbit') {
        const c = cam(); c.yaw -= (e.clientX - drag.lx) * 0.0055; c.pitch = Math.min(1.5, Math.max(-0.08, c.pitch + (e.clientY - drag.ly) * 0.0055));
        drag.lx = e.clientX; drag.ly = e.clientY; camChanged();
      } else if (drag.mode === 'pan') { panBy(e.clientX - drag.lx, e.clientY - drag.ly); drag.lx = e.clientX; drag.ly = e.clientY; camChanged(); }
      else if (drag.mode === 'obj') {
        const o = st.scene.objects[drag.id], pt = planePoint(e, o.pos[1]);
        if (pt) { const lim = st.key === 'cornell' ? 1.45 : 7; o.pos[0] = Math.max(-lim, Math.min(lim, pt[0] + drag.off[0])); o.pos[2] = Math.max(-lim, Math.min(lim, pt[2] + drag.off[1])); rebuild(); }
      }
    });
    const up = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2 && drag && drag.mode === 'pinch') { drag = null; pinch = null; }
      else if (drag && !drag.moved && drag.mode !== 'pinch') { // a click
        if (drag.mode === 'obj') { /* already selected */ } else select(drag.hit);
      }
      if (pointers.size === 0) { drag = null; gl.classList.remove('dragging'); }
    };
    gl.addEventListener('pointerup', up); gl.addEventListener('pointercancel', up);
    gl.addEventListener('wheel', (e) => { e.preventDefault(); const c = cam(); c.dist = Math.min(40, Math.max(1.5, c.dist * Math.exp(e.deltaY * 0.0012))); camChanged(); touch(); }, { passive: false });
    gl.addEventListener('dblclick', (e) => { const h = pickAt(e); if (h) { setFocus(h.depth); } });
  }
  function panBy(dx, dy) {
    const c = cam(), gr = $('gl').getBoundingClientRect(), cb = S.cameraBasis(c, gr.width / gr.height), k = 2 * c.dist * cb.tanHalf / gr.height;
    c.target = M.add(c.target, M.add(M.mul(cb.r, -dx * k), M.mul(cb.u, dy * k)));
    c.target[1] = Math.max(-0.5, Math.min(4.5, c.target[1]));
  }

  // ------------------------------------------------------------------------------------------------ selection reticle
  function drawReticle() {
    const svg = $('reticle'), o = st.scene && st.scene.objects[st.sel];
    if (!o || !isFinite(st.compiled.objs[st.sel].bound) || st.compiled.objs[st.sel].bound > 1e4) { svg.innerHTML = ''; return; }
    const r = $('gl').getBoundingClientRect(), cb = S.cameraBasis(cam(), r.width / r.height), c = st.compiled.objs[st.sel];
    const v = M.sub(c.pos, cb.pos), z = M.dot(v, cb.f);
    if (z < 0.2) { svg.innerHTML = ''; return; }
    const sr = $('stage').getBoundingClientRect(), aspect = r.width / r.height;
    const px = (M.dot(v, cb.r) / (z * cb.tanHalf * aspect) * 0.5 + 0.5) * r.width + r.left - sr.left, py = (0.5 - M.dot(v, cb.u) / (z * cb.tanHalf) * 0.5) * r.height + r.top - sr.top;
    const h = Math.min(Math.max(c.bound / (z * cb.tanHalf) * r.height * 0.5 * 0.78 + 10, 22), r.height * 0.45), L = Math.min(14, h * 0.45);
    const x0 = px - h, x1 = px + h, y0 = py - h, y1 = py + h;
    const d = `M${x0} ${y0 + L}V${y0}H${x0 + L} M${x1 - L} ${y0}H${x1}V${y0 + L} M${x1} ${y1 - L}V${y1}H${x1 - L} M${x0 + L} ${y1}H${x0}V${y1 - L}`;
    svg.innerHTML = `<path class="br" d="${d}"/><text x="${x0}" y="${y0 - 7}">${o.name.toUpperCase()}</text>`;
  }

  // ------------------------------------------------------------------------------------------------ keyboard + help
  const HELP = [
    [['1'], ['4'], 'Switch scene preset'], [['Drag'], null, 'Orbit; drag an object or lamp to move it on its floor plane'], [['Right-drag'], null, 'Pan (or Shift-drag; two-finger drag on touch)'],
    [['Wheel'], null, 'Zoom (pinch on touch)'], [['Click'], null, 'Select an object to edit its material'], [['F'], null, 'Pick focus: then click a surface (or Alt-click / double-click any time)'],
    [['D'], null, 'Toggle denoise (raw samples vs cleaned)'], [['B'], null, 'Toggle bloom'], [['['], [']'], 'Fewer / more light bounces'], [['-'], ['+'], 'Exposure down / up'],
    [['Space'], null, 'Pause / resume accumulation'], [['R'], null, 'Restart accumulation'], [['P'], null, 'Render the current image to PNG'], [['Home'], null, 'Reset camera'], [['H'], null, 'Hide / show the controls'], [['Esc'], null, 'Deselect, cancel focus pick, close this'],
  ];
  function buildHelp() {
    const h = $('help');
    let dl = '';
    for (const [a, b, d] of HELP) dl += '<dt>' + a.map((k) => '<kbd>' + k + '</kbd>').join('') + (b ? '<span style="color:var(--faint)">–</span>' + b.map((k) => '<kbd>' + k + '</kbd>').join('') : '') + '</dt><dd>' + d + '</dd>';
    h.innerHTML = '<div class="card"><h2>Shortcuts</h2><dl>' + dl + '</dl><p class="foot">Aether accumulates one path-traced sample per pixel per pass. Anything that changes the picture restarts accumulation; while you move, it renders a small preview and returns to full quality when you stop. Samples are averaged forever up to the “Stop at” limit.</p></div>';
    h.addEventListener('click', (e) => { if (e.target === h) toggleHelp(false); });
  }
  function toggleHelp(on) { const h = $('help'); h.hidden = on == null ? !h.hidden : !on; }
  function bindKeys() {
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target && e.target.tagName === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
      const k = e.key;
      if (k === '?' || k === '/') { toggleHelp(); e.preventDefault(); return; }
      if (k === 'Escape') { if (!$('help').hidden) toggleHelp(false); else if (st.focusMode) toggleFocusMode(false); else if (st.sel >= 0) select(-1); return; }
      if (!$('help').hidden) return;
      const n = '1234'.indexOf(k);
      if (n >= 0 && k.length === 1) { loadPreset(S.PRESET_ORDER[n]); toast(PRESET_INFO[S.PRESET_ORDER[n]][0]); return; }
      switch (k.toLowerCase()) {
        case 'f': toggleFocusMode(); break;
        case 'd': st.ui.ren.denoise.set(!R.settings.denoise); R.settings.denoise = !R.settings.denoise; store.set('denoise', R.settings.denoise); R.dirty = true; toast(R.settings.denoise ? 'Denoise on' : 'Raw samples'); break;
        case 'b': { const v = R.settings.bloom > 0 ? 0 : 0.22; R.settings.bloom = v; st.ui.ren.bloom.set(v); R.dirty = true; break; }
        case '[': case ']': { const d = k === ']' ? 1 : -1; st.depth = Math.max(1, Math.min(12, st.depth + d)); st.scene.maxDepth = st.depth; st.ui.ren.depth.set(st.depth); $('rdDepth').textContent = st.depth; rebuild(); toast('Bounces: ' + st.depth); break; }
        case '-': case '_': case '=': case '+': { st.ev = Math.max(-3, Math.min(3, st.ev + (k === '-' || k === '_' ? -0.25 : 0.25))); R.settings.exposure = Math.pow(2, st.ev); st.ui.ren.ev.set(st.ev); R.dirty = true; break; }
        case ' ': if (e.target.tagName !== 'BUTTON') { togglePause(); e.preventDefault(); } break;
        case 'r': R.reset(); toast('Accumulation restarted'); break;
        case 'p': exportPNG(); break;
        case 'h': togglePanel(); break;
        case 'home': st.scene.camera = JSON.parse(JSON.stringify(st.home)); st.compiled.camera = st.scene.camera; syncCamera(); camChanged(); break;
        default: break;
      }
    });
  }

  // ------------------------------------------------------------------------------------------------ render loop
  const pad = (n, w) => String(n).padStart(w, '0');
  function updateReadouts() {
    const tgt = R.settings.targetSamples;
    const done = R.still.n >= tgt, rendering = !R.paused && !done;
    $('rdSpp').textContent = pad(R.still.n, 4);
    $('rdMs').textContent = (R.msPerPx * R.still.w * R.still.h).toFixed(R.msPerPx * R.still.w * R.still.h < 100 ? 1 : 0);
    $('rdRes').textContent = R.still.w + '×' + R.still.h;
    const nz = R.stats.noise; $('rdNoise').textContent = Number.isFinite(nz) ? (nz * 100).toFixed(nz < 0.1 ? 1 : 0) + '%' : (R.floatOK ? '-' : 'n/a');
    const frac = tgt > 1e8 ? (R.still.n % 256) / 256 : R.still.n / tgt; // unlimited mode: the ring cycles every 256 samples
    $('ringN').textContent = R.still.n; $('ringBar').style.strokeDashoffset = String(100 - 100 * Math.min(1, frac));
    $('ring').classList.toggle('done', done);
    $('rec').className = 'rec' + (rendering ? ' on' : done ? ' done' : '');
  }
  let raf = 0;
  function tick(now) {
    raf = requestAnimationFrame(tick);
    if (document.hidden || st.hold) return;
    if (st.camDirty) { st.camDirty = false; R.setCamera(cam()); drawReticle(); }
    const moving = now - R.lastInteract < 220;
    if (moving && !st.wasMoving) { // entering interaction: size the preview target from measured speed
      const [w, h] = [R.still.w, R.still.h], ms = moveScale(w, h), mw = Math.round(w * ms), mh = Math.round(h * ms);
      if (Math.abs(mw - R.move.w) / R.move.w > 0.25) R.resize(w, h, ms);
    }
    st.wasMoving = moving;
    R.frame(now);
    if (!moving && st.tier === 'auto' && !st.fixed && now > st.autoAt && R.still.n >= 1) autoResolution(now);
    if (!moving && R.floatOK && now - st.noiseAt > 700 && R.still.n >= 2 && R.still.n <= R.settings.targetSamples) { st.noiseAt = now; R.measureNoise(); }
    if (now - st.lastRead > 120) { st.lastRead = now; updateReadouts(); if (st.sel >= 0) drawReticle(); }
  }
  /** Auto tier: keep one full sample pass near a third of a second by nudging the resolution scale (with hysteresis). */
  function autoResolution(now) {
    st.autoAt = now + 2500;
    const est = R.msPerPx * R.still.w * R.still.h; let s = st.scale;
    if (est > 520 && s > 0.2) s = Math.max(0.2, s * Math.max(0.6, Math.sqrt(300 / est)));
    else if (est < 110 && s < 1) s = Math.min(1, s * Math.min(1.5, Math.sqrt(300 / Math.max(est, 20))));
    else return;
    s = Math.round(s * 20) / 20;
    if (Math.abs(s - st.scale) < 0.04) return;
    st.scale = s; applyResolution();
  }

  // ------------------------------------------------------------------------------------------------ test / automation hooks
  function installHooks() {
    A.app = st; A.R = R;
    A.debugReadback = (which) => R.debugReadback(which);
    A.readLinear = async () => { const r = await R.readLinear(); return r && { width: r.width, height: r.height, samples: r.samples, data: Array.from(r.data) }; };
    A.setPreset = (k) => loadPreset(k);
    A.select = (i) => select(i);
    A.setFixedResolution = (w, h) => { st.fixed = w ? [w, h] : null; applyResolution(); };
    A.setCamera = (patch) => { Object.assign(cam(), patch); syncCamera(); camChanged(); st.camDirty = false; R.setCamera(cam()); drawReticle(); };
    A.moveObject = (i, x, z) => { const o = st.scene.objects[i]; o.pos[0] = x; o.pos[2] = z; rebuild(); drawReticle(); };
    A.setMaterial = (i, patch) => { Object.assign(st.scene.objects[i].mat, patch); rebuild(); if (st.sel === i) renderSelection(); };
    A.setSetting = (name, v) => {
      if (name === 'depth') { st.depth = v; st.scene.maxDepth = v; st.ui.ren.depth.set(v); rebuild(); }
      else if (name === 'ev') { st.ev = v; R.settings.exposure = Math.pow(2, v); st.ui.ren.ev.set(v); R.dirty = true; }
      else if (name === 'sky') { Object.assign(st.scene.sky, v); st.ui.sky.time.set(st.scene.sky.time); rebuild(); }
      else if (name === 'lamp') { st.lightGain = v; st.ui.lampGain.set(v); rebuild(); }
      else { R.settings[name] = v; R.dirty = true; }
    };
    A.pause = (on) => { st.hold = !!on; };
    A.state = () => ({
      preset: st.key, still: { n: R.still.n, w: R.still.w, h: R.still.h }, move: { n: R.move.n, w: R.move.w, h: R.move.h }, msPerPx: R.msPerPx,
      noise: R.stats.noise, float: R.floatOK, renderer: R.info().renderer, selected: st.sel, camera: JSON.parse(JSON.stringify(cam())), depth: st.depth,
      objects: st.scene.objects.map((o) => ({ name: o.name, pos: o.pos.slice(), movable: o.movable, kind: o.mat.kind })),
      ring: $('ringN').textContent, passes: R.still.n,
    });
    /** Render the full-quality target to exactly n samples (blocking in slices so the page stays alive). */
    A.renderSamples = async (n, opts) => {
      opts = opts || {}; const target = opts.target === 'move' ? R.move : R.still, saved = R.settings.targetSamples, t0 = performance.now();
      st.hold = true; R.settings.targetSamples = n; R.lastInteract = -1e9; R.paused = false;
      const limit = opts.timeoutMs || 150000; let n0 = target.n;
      while (target.n < n && performance.now() - t0 < limit) {
        if (opts.target === 'move') { R.lastInteract = performance.now(); }
        R.frame(performance.now()); await new Promise((r) => setTimeout(r, 2));
      }
      R.settings.targetSamples = saved;
      if (R.floatOK && target === R.still && target.n >= 2) { R.measureNoise(); await new Promise((r) => setTimeout(r, 250)); } // so the NOISE readout is real
      R.present(); updateReadouts(); if (!opts.hold) st.hold = false;
      const ms = performance.now() - t0;
      return { samples: target.n, ms, msPerSample: ms / Math.max(1, target.n - n0), width: target.w, height: target.h };
    };
    A.setScale = (s) => { st.tier = 'draft'; st.scale = s; st.ui.ren.tier.set('draft'); st.fixed = null; applyResolution(); };
    /** Client-space position (and approximate radius in px) of object i's centre, so automation can click and drag it. */
    A.project = (i) => {
      const r = $('gl').getBoundingClientRect(), cb = S.cameraBasis(cam(), r.width / r.height), c = st.compiled.objs[i], v = M.sub(c.pos, cb.pos), z = M.dot(v, cb.f);
      return { x: r.left + (M.dot(v, cb.r) / (z * cb.tanHalf * (r.width / r.height)) * 0.5 + 0.5) * r.width, y: r.top + (0.5 - M.dot(v, cb.u) / (z * cb.tanHalf) * 0.5) * r.height, radius: c.bound / (z * cb.tanHalf) * r.height * 0.5 };
    };
    A.exportPNG = (o) => exportPNG(o);
    A.present = () => R.present();
    A.settleNoise = async () => { R.measureNoise(); await new Promise((r) => setTimeout(r, 300)); return R.stats.noise; };
  }

  // ------------------------------------------------------------------------------------------------ CPU fallback (no WebGL2)
  function startFallback(reason) {
    $('noGL').hidden = false; document.body.classList.remove('booting');
    $('noGLmsg').textContent = reason;
    $('cpuGo').addEventListener('click', () => {
      $('cpuGo').disabled = true; const cv = $('cpuCanvas'); cv.hidden = false;
      const sc = S.make('cornell'), c = S.compile(sc), W = 160, H = 100, ctx = cv.getContext('2d'), img = ctx.createImageData(W, H), acc = new Float32Array(W * H * 3);
      let pass = 0, row = 0; const t0 = performance.now();
      (function step() {
        const end = performance.now() + 30;
        while (row < H && performance.now() < end) {
          const px = C.render(c, W, H, 1, { nee: true, maxDepth: 5, fake: true }, row, row + 1, pass);
          for (let x = 0; x < W; x++) for (let k = 0; k < 3; k++) {
            const i = (row * W + x) * 3 + k; acc[i] += px[x * 3 + k];
            img.data[(row * W + x) * 4 + k] = Math.round(M.tonemap(acc[i] / (pass + 1), 1.25) * 255);
          }
          for (let x = 0; x < W; x++) img.data[(row * W + x) * 4 + 3] = 255;
          row++;
        }
        ctx.putImageData(img, 0, 0);
        if (row >= H) { row = 0; pass++; }
        $('cpuInfo').textContent = 'pass ' + pass + ' · ' + (pass * W * H / ((performance.now() - t0) / 1000) / 1000).toFixed(1) + ' kpaths/s · ' + W + '×' + H;
        if (pass < 256) setTimeout(step, 0);
      })();
    });
  }

  // ------------------------------------------------------------------------------------------------ boot
  function boot() {
    buildHelp();
    let reason = '';
    const canvas = $('gl');
    if (qs.has('nogl')) reason = 'GPU rendering was switched off with ?nogl.';
    else {
      try { R = A.Renderer.create(canvas, { forceRGBA8: qs.has('rgba8') }); if (!R) reason = 'WebGL2 is not available in this browser, so the GPU path tracer cannot run.'; }
      catch (e) { console.error(e); reason = 'The GPU path tracer could not start (' + e.message.split('\n')[0] + ').'; R = null; }
    }
    if (!R) { startFallback(reason); return; }
    buildPanel();
    R.settings.denoise = store.get('denoise', true); R.settings.bloom = R.floatOK ? store.get('bloom', 0.22) : 0; R.settings.targetSamples = store.get('stop', 1024);
    if (qs.get('denoise') === '0') R.settings.denoise = false;
    st.ui.ren.denoise.set(R.settings.denoise); st.ui.ren.bloom.set(R.settings.bloom); st.ui.ren.stop.set(R.settings.targetSamples);
    if (!R.floatOK) { st.ui.ren.denoise.input.disabled = true; st.ui.ren.bloom.input.disabled = true; st.ui.ren.denoise.set(false); R.settings.denoise = false; toast('Float render targets unavailable: RGBA8 dithered fallback (no denoise / bloom)'); }
    if (qs.get('res')) { const m = /^(\d+)x(\d+)$/.exec(qs.get('res')); if (m) st.fixed = [+m[1], +m[2]]; }
    if (qs.get('scale')) st.scale = Math.min(1, Math.max(0.1, +qs.get('scale')));
    if (qs.get('depth')) st.depth = Math.max(1, Math.min(12, +qs.get('depth')));
    if (isPhone() || store.get('panelClosed', false) || qs.get('panel') === '0') document.body.classList.add('panel-closed');
    $('btnPanel').innerHTML = UI.ICON.panel; $('btnPanel').addEventListener('click', () => togglePanel());
    $('btnPanel').setAttribute('aria-expanded', String(!document.body.classList.contains('panel-closed')));
    if (isPhone() && st.tier === 'auto') st.scale = 0.45;
    R.setCompiled(S.compile(S.make('cornell')));
    loadPreset(S.PRESETS[qs.get('preset')] ? qs.get('preset') : 'cornell');
    applyResolution();
    bindPointer(); bindKeys(); installHooks();
    new ResizeObserver(onResize).observe($('stage'));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) R.dirty = true; });
    $('gl').addEventListener('webglcontextlost', (e) => { e.preventDefault(); toast('GPU context lost - reload to resume'); cancelAnimationFrame(raf); });
    raf = requestAnimationFrame(tick);
    setTimeout(() => document.body.classList.remove('booting'), 60);
    setTimeout(() => $('hint').classList.add('gone'), 11000);
    if (qs.get('spp')) A.renderSamples(+qs.get('spp'));
    document.title = 'Aether - a progressive path tracer';
  }
  boot();
})();
