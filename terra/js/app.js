/* TERRA - app.js : UI, generation (Web Worker), camera interaction, info card, gallery. Everything hangs off window.Terra. */
(function () {
  'use strict';
  const T = (window.Terra = window.Terra || {});
  const $ = (s, el) => (el || document).querySelector(s), $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x), PI = Math.PI, D2R = PI / 180;
  const mk = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };
  const fmtInt = (v) => Math.round(v).toLocaleString('en-US');
  const reducedMq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  const MODES = [['natural', 'Natural'], ['elevation', 'Elevation'], ['temperature', 'Temperature'], ['rainfall', 'Rainfall'], ['biomes', 'Biomes'], ['plates', 'Plates'], ['rivers', 'Rivers']];
  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const QUALITY = [['Draft', '10k cells'], ['Standard', '41k cells'], ['Fine', '164k cells']];
  const CONTROLS = [
    { k: 'sea', label: 'Sea level', min: 0.3, max: 0.95, step: 0.01, fmt: (v) => Math.round(v * 100) + '% ocean' },
    { k: 'plates', label: 'Tectonic plates', min: 4, max: 40, step: 1, fmt: (v) => String(v) },
    { k: 'age', label: 'Planet age', min: 0, max: 1, step: 0.01, fmt: (v) => (v < 0.08 ? 'unweathered' : v > 0.92 ? 'ancient' : Math.round(v * 16) + ' erosion steps') },
    { k: 'temp', label: 'Temperature bias', min: -12, max: 12, step: 0.5, fmt: (v) => (v > 0 ? '+' : '') + v.toFixed(1) + ' °C' },
    { k: 'moist', label: 'Moisture bias', min: -1, max: 1, step: 0.05, fmt: (v) => '×' + Math.pow(2, v).toFixed(2) },
    { k: 'tilt', label: 'Axial tilt', min: 0, max: 45, step: 0.5, fmt: (v) => v.toFixed(1) + '°' },
  ];
  /* curated worlds: the seed plus the knobs that make each one distinctive */
  const GALLERY = [
    { seed: 'aurelia', name: 'Aurelia', blurb: 'The default world: twelve plates, 70% ocean, an Earth-like tilt.', p: {} },
    { seed: 'cobalt-reach-418', name: 'Cobalt Reach', blurb: 'Nine large plates, so fewer and broader continents.', p: { plates: 9 } },
    { seed: 'ember-fold-702', name: 'Ember Fold', blurb: 'Young and crowded: 28 plates and barely any erosion.', p: { plates: 28, age: 0.12 } },
    { seed: 'glacier-run-205', name: 'Glacier Run', blurb: 'Six and a half degrees colder: ice and tundra spread south.', p: { temp: -6.5 } },
    { seed: 'saffron-delta-333', name: 'Saffron Delta', blurb: 'Six degrees warmer and a third wetter: a hothouse.', p: { temp: 6, moist: 0.35 } },
    { seed: 'dune-basin-551', name: 'Dune Basin', blurb: 'Rainfall cut to a little over half: desert, dry basins, terminal lakes.', p: { moist: -0.8 } },
    { seed: 'tide-strand-640', name: 'Archipelago', blurb: '88% ocean and twenty plates: islands and volcanic arcs.', p: { sea: 0.88, plates: 20 } },
    { seed: 'basalt-spire-119', name: 'Low Tide', blurb: 'Only 46% ocean and six plates: land everywhere you look.', p: { sea: 0.46, plates: 6 } },
    { seed: 'willow-rim-876', name: 'Old Willow', blurb: 'The maximum age: ranges ground down, rivers long and slow.', p: { age: 1, plates: 10 } },
    { seed: 'nova-crown-902', name: 'Leaning World', blurb: 'A 38 degree axial tilt: step through the months to see the seasons.', p: { tilt: 38 } },
  ];

  /* ---------- state ---------- */
  const S = T.state = {
    params: Object.assign({}, T.DEFAULTS), mode: 0, month: -1, sunDeg: 62, autoRotate: !reducedMq.matches, clouds: true, atmo: true, moon: true, rivers: true, shadows: false, renderMode: 'auto', panelOpen: true, clean: false,
    world: null, mesh: null, selected: null, busy: false, genTime: 0, hover: null,
  };
  const prefs = { load() { try { return JSON.parse(localStorage.getItem('terra.prefs') || '{}'); } catch (e) { return {}; } }, save(o) { try { localStorage.setItem('terra.prefs', JSON.stringify(o)); } catch (e) { /* storage unavailable */ } } };

  /* ================================================== generation worker ================================================== */
  function makeGenerator() {
    let worker = null, pending = null, local = null, nextId = 0;
    const boot = () => {
      try {
        const src = 'const create = ' + T.createEngine.toString() + ';const E = create();const S = E.createSession();' +
          'onmessage = function (ev) { const d = ev.data; try { const r = S.run(d.params, function (f, l) { postMessage({ type: "progress", id: d.id, f: f, label: l }); });' +
          ' const x = E.exportResult(r); postMessage({ type: "done", id: d.id, result: x.result, river: x.river }, x.transfer); } catch (e) { postMessage({ type: "error", id: d.id, message: String((e && e.message) || e) }); } };';
        worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
        worker.onmessage = (ev) => { const d = ev.data; if (!pending || pending.id !== d.id) return; if (d.type === 'progress') pending.onProgress && pending.onProgress(d.f, d.label); else { const p = pending; pending = null; d.type === 'done' ? p.res({ result: d.result, river: d.river }) : p.rej(new Error(d.message)); } };
        worker.onerror = () => { worker = null; if (pending) { const p = pending; pending = null; runLocal(p.params, p.onProgress).then(p.res, p.rej); } };
      } catch (e) { worker = null; }
    };
    const runLocal = (params, onProgress) => new Promise((res, rej) => setTimeout(() => { try { local = local || T.createSession(); const r = local.run(params, onProgress); res(T.exportResult(r)); } catch (e) { rej(e); } }, 30));
    boot();
    return {
      get usesWorker() { return !!worker; },
      run(params, onProgress) {
        const id = ++nextId;
        if (!worker) return runLocal(params, onProgress);
        return new Promise((res, rej) => { pending = { id, res, rej, onProgress, params }; worker.postMessage({ id, params }); });
      },
    };
  }

  /* ================================================== boot ================================================== */
  T.start = function () {
    const canvas = $('#gl');
    let R;
    try { R = new T.Renderer(canvas); } catch (e) { $('#fallback').hidden = false; $('#boot').classList.add('gone'); document.body.classList.remove('booting'); console.warn('Terra: ' + e.message); return; }
    T.renderer = R; const gen = (T.generator = makeGenerator());
    readHash(); const stored = prefs.load(); Object.assign(S, pick(stored, ['autoRotate', 'clouds', 'atmo', 'moon', 'rivers', 'shadows', 'renderMode', 'panelOpen']));
    if (reducedMq.matches) S.autoRotate = false;
    if (window.innerWidth < 1100) S.panelOpen = false;
    buildPanel(); buildModes(); buildMonths(); buildHelp(); wireToolbar(); wireCanvas(canvas, R); wireKeys();
    applyView(); R.resize(); R.adaptive = S.renderMode === 'auto';
    let last = performance.now(), hudT = 0;
    const loop = (now) => {
      requestAnimationFrame(loop); const dt = Math.min(0.1, (now - last) / 1000); last = now; if (document.hidden) return;
      const red = reducedMq.matches; R.time += dt * (red ? 0.15 : 1); R.tick(now);
      if (S.autoRotate && !red && !R.dragging) R.view.spin += dt * 0.035;
      R.update(dt, { reduced: red }); R.draw(); updateMarker(); hudT += dt; if (hudT > 0.25) { hudT = 0; updateHud(); }
    };
    requestAnimationFrame(loop);
    window.addEventListener('resize', () => { R.resize(); if (S.card) drawCharts(1); });
    window.addEventListener('hashchange', () => { if (!S.ignoreHash && readHash()) { syncControls(); generate({ fly: true }); } S.ignoreHash = false; });
    generate({ first: true });
  };

  const pick = (o, keys) => { const r = {}; for (const k of keys) if (o[k] !== undefined) r[k] = o[k]; return r; };

  /* ---------- url hash: #s=seed&p=12&sea=0.7 ... ---------- */
  const HASHMAP = { s: 'seed', q: 'quality', p: 'plates', sea: 'sea', age: 'age', t: 'temp', m: 'moist', tilt: 'tilt' };
  function readHash() {
    const h = location.hash.replace(/^#/, ''); if (!h) return false; let any = false;
    for (const part of h.split('&')) { const [k, v] = part.split('='); if (!k) continue; const val = decodeURIComponent(v || '');
      if (HASHMAP[k]) { S.params[HASHMAP[k]] = HASHMAP[k] === 'seed' ? val : +val; any = true; } else if (k === 'v') { const i = MODES.findIndex((m) => m[0] === val); if (i >= 0) { S.mode = i; any = true; } } else if (k === 'mo') { S.month = clamp(+val | 0, -1, 11); } }
    S.params = T.normParams(S.params); return any;
  }
  function writeHash() {
    const P = S.params, D = T.DEFAULTS, parts = ['s=' + encodeURIComponent(P.seed)];
    for (const k of Object.keys(HASHMAP)) { const f = HASHMAP[k]; if (f !== 'seed' && P[f] !== D[f]) parts.push(k + '=' + P[f]); }
    if (S.mode) parts.push('v=' + MODES[S.mode][0]); if (S.month >= 0) parts.push('mo=' + S.month);
    S.ignoreHash = true; try { history.replaceState(null, '', '#' + parts.join('&')); } catch (e) { location.hash = parts.join('&'); }
  }
  T.shareUrl = () => location.href.split('#')[0] + '#' + (location.hash.replace(/^#/, '') || 's=' + encodeURIComponent(S.params.seed));

  /* ================================================== generate ================================================== */
  let queued = null;
  function generate(opts) {
    opts = opts || {}; if (S.busy) { queued = opts; return; }
    S.busy = true; S.params = T.normParams(S.params); const params = Object.assign({}, S.params); writeHash();
    const first = !S.world, prog = $('#progress');
    const setProg = (f, label) => { const pct = Math.round(f * 100); $('#progLabel').textContent = label + ' ' + pct + '%'; $('#progBar').style.width = pct + '%'; if (first) { $('#bootPhase').textContent = label; $('#bootBar').style.width = pct + '%'; } };
    setProg(0, 'Casting plates'); if (!first) prog.hidden = false;
    const t0 = performance.now();
    return T.generator.run(params, setProg).then(({ result, river }) => {
      setProg(1, 'Lighting the sky');
      return new Promise((res) => setTimeout(res, 16)).then(() => {
        const mesh = T.buildMesh(result.params.quality); S.mesh = mesh; S.world = result; S.genTime = performance.now() - t0;
        T.renderer.setMonth(S.month); T.renderer.setWorld(result, mesh, river); applyView();
        $('#planetName').textContent = result.name; updateMeta();
        document.title = result.name + ' - TERRA';
        const home = result.home, lat = Math.asin(home[1]), lon = Math.atan2(home[2], home[0]);
        if (opts.first || opts.fly) {
          const R = T.renderer, th = R.view.spin; const c = Math.cos(th), s = Math.sin(th), wx = c * home[0] + s * home[2], wz = -s * home[0] + c * home[2];
          const wlon = Math.atan2(wz, wx); R.view.sunLon = wlon + 0.95; R.placeMoon(lat * 0.8, wlon); syncSun();
          if (opts.first && !reducedMq.matches) { R.cam.lat = lat * 0.7; R.cam.lon = wlon - 0.9; R.cam.alt = 7.5; R.cam.altT = 2.5; R.flyTo(lat * 0.8, wlon, 2.5); } else R.flyTo(lat * 0.8, wlon, opts.first ? 2.5 : T.renderer.cam.altT);
        }
        if (S.selected && !opts.keepSelection) clearSelection();
        else if (S.selected) selectCell(S.selected.cell, true);
        prog.hidden = true; S.busy = false;
        if (first) { document.body.classList.remove('booting'); $('#boot').classList.add('gone'); }
        legend(); T.renderer.dirty = true;
        if (queued) { const q = queued; queued = null; generate(q); }
      });
    }).catch((e) => { console.error(e); S.busy = false; prog.hidden = true; toast('Generation failed: ' + e.message); $('#boot').classList.add('gone'); document.body.classList.remove('booting'); });
  }
  T.generate = (p, o) => { Object.assign(S.params, p || {}); syncControls(); return generate(o || {}); };

  /* ================================================== panel ================================================== */
  const sliders = {};
  function buildPanel() {
    const P = $('#panel'); P.innerHTML = '';
    const s1 = mk('section', 'sec'); s1.innerHTML = '<h4>World</h4>';
    const row = mk('div', 'seedrow'); const inp = mk('input'); inp.id = 'seedInput'; inp.type = 'text'; inp.maxLength = 40; inp.spellcheck = false; inp.autocomplete = 'off'; inp.setAttribute('aria-label', 'Seed'); inp.value = S.params.seed;
    const dice = mk('button', 'btn sq dice'); dice.type = 'button'; dice.title = 'A new random world (R)'; dice.setAttribute('aria-label', 'Random seed'); dice.innerHTML = '<svg><use href="#i-dice"/></svg>';
    row.append(inp, dice); s1.append(row);
    const commit = () => { const v = inp.value.trim() || T.DEFAULTS.seed; if (v !== S.params.seed) { S.params.seed = v; generate({ fly: true }); } };
    inp.addEventListener('change', commit); inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commit(); inp.blur(); } e.stopPropagation(); });
    dice.addEventListener('click', randomWorld);
    CONTROLS.forEach((c) => {
      const w = mk('div', 'ctl'), id = 'c_' + c.k; w.innerHTML = '<label for="' + id + '">' + c.label + '<output></output></label>'; const r = mk('input'); r.type = 'range'; r.id = id; r.min = c.min; r.max = c.max; r.step = c.step; r.value = S.params[c.k]; w.append(r);
      const out = $('output', w), paint = () => { out.textContent = c.fmt(+r.value); r.style.setProperty('--fill', ((r.value - c.min) / (c.max - c.min)) * 100 + '%'); };
      r.addEventListener('input', paint); r.addEventListener('change', () => { S.params[c.k] = +r.value; generate({ keepSelection: true }); }); paint(); sliders[c.k] = { r, paint }; s1.append(w);
    });
    const q = mk('div', 'ctl'); q.innerHTML = '<label>Mesh detail</label>'; const qs = mk('div', 'seg'); qs.setAttribute('role', 'radiogroup'); qs.id = 'qualSeg';
    QUALITY.forEach((x, i) => { const b = mk('button', '', x[0] + '<small>' + x[1] + '</small>'); b.type = 'button'; b.setAttribute('role', 'radio'); b.addEventListener('click', () => { if (S.params.quality !== i) { S.params.quality = i; syncControls(); generate({ keepSelection: false }); } }); qs.append(b); });
    q.append(qs); s1.append(q); P.append(s1);
    const s2 = mk('section', 'sec'); s2.innerHTML = '<h4>Sky and light</h4>';
    const sun = mk('div', 'ctl'); sun.innerHTML = '<label for="sunRange">Sun position<output></output></label>'; const sr = mk('input'); sr.type = 'range'; sr.id = 'sunRange'; sr.min = 0; sr.max = 360; sr.step = 1; sr.value = S.sunDeg; sun.append(sr);
    const so = $('output', sun), sp = () => { so.textContent = Math.round(sr.value) + '°'; sr.style.setProperty('--fill', (sr.value / 360) * 100 + '%'); }; sr.addEventListener('input', () => { sp(); T.renderer.view.sunLon = (+sr.value) * D2R; T.renderer.dirty = true; }); sp(); sliders.sun = { r: sr, paint: sp }; s2.append(sun);
    const sw = mk('div', 'switches');
    [['autoRotate', 'Auto-rotate'], ['clouds', 'Clouds'], ['atmo', 'Atmosphere'], ['moon', 'Moon'], ['rivers', 'Rivers'], ['shadows', 'Cloud shadows']].forEach(([k, label]) => {
      const l = mk('label', 'sw'); const i = mk('input'); i.type = 'checkbox'; i.checked = !!S[k]; i.dataset.k = k; l.append(i, mk('i'), document.createTextNode(label));
      i.addEventListener('change', () => { S[k] = i.checked; applyView(); savePrefs(); }); sw.append(l);
    });
    s2.append(sw);
    const rq = mk('div', 'ctl'); rq.innerHTML = '<label>Render resolution</label>'; const rs = mk('div', 'seg'); rs.id = 'renSeg'; rs.setAttribute('role', 'radiogroup');
    [['auto', 'Auto', 'adapts to speed'], ['crisp', 'Crisp', 'full resolution']].forEach(([v, a, b]) => { const bt = mk('button', '', a + '<small>' + b + '</small>'); bt.type = 'button'; bt.setAttribute('role', 'radio'); bt.dataset.v = v; bt.addEventListener('click', () => { S.renderMode = v; T.renderer.adaptive = v === 'auto'; if (v === 'crisp') { T.renderer.scale = 1; T.renderer.resize(); } syncControls(); savePrefs(); }); rs.append(bt); });
    rq.append(rs); s2.append(rq); P.append(s2);
    syncControls(); P.classList.toggle('closed', !S.panelOpen); $('#btnPanel').setAttribute('aria-expanded', String(S.panelOpen));
  }
  function syncControls() {
    const inp = $('#seedInput'); if (inp) inp.value = S.params.seed;
    CONTROLS.forEach((c) => { const s = sliders[c.k]; if (s) { s.r.value = S.params[c.k]; s.paint(); } });
    $$('#qualSeg button').forEach((b, i) => b.setAttribute('aria-checked', String(S.params.quality === i)));
    $$('#renSeg button').forEach((b) => b.setAttribute('aria-checked', String(S.renderMode === b.dataset.v)));
    $$('.sw input').forEach((i) => { i.checked = !!S[i.dataset.k]; });
  }
  function syncSun() { const R = T.renderer, d = ((R.view.sunLon / D2R) % 360 + 360) % 360; S.sunDeg = d; if (sliders.sun) { sliders.sun.r.value = d; sliders.sun.paint(); } }
  const savePrefs = () => prefs.save(pick(S, ['autoRotate', 'clouds', 'atmo', 'moon', 'rivers', 'shadows', 'renderMode', 'panelOpen']));
  function randomWorld() { const d = $('.dice'); if (d) { d.classList.remove('spin'); void d.offsetWidth; d.classList.add('spin'); } S.params.seed = T.randomSeed(); syncControls(); generate({ fly: true }); }

  function applyView() {
    const R = T.renderer, v = R.view; v.mode = S.mode; v.month = S.month; v.clouds = S.clouds; v.atmo = S.atmo; v.moon = S.moon; v.rivers = S.rivers; v.shadows = S.shadows;
    const tilt = S.params.tilt * D2R, m = S.month; v.sunLat = m < 0 ? 0.14 : -tilt * Math.cos((2 * PI * (m + 0.5)) / 12);
    R.setMonth(S.month); R.dirty = true;
  }

  /* ---------- view modes and months ---------- */
  function buildModes() {
    const nav = $('#modes'); nav.innerHTML = '';
    MODES.forEach(([id, label], i) => { const b = mk('button', '', '<svg><use href="#m' + i + '"/></svg>' + label + '<kbd>' + (i + 1) + '</kbd>'); b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.i = i; b.addEventListener('click', () => setMode(i)); nav.append(b); });
    refreshModes();
  }
  function refreshModes() { $$('#modes button').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.i === S.mode))); }
  function setMode(i) { S.mode = clamp(i, 0, MODES.length - 1); refreshModes(); applyView(); legend(); writeHash(); toast(MODES[S.mode][1] + (S.mode === 2 || S.mode === 3 ? (S.month < 0 ? ' (annual mean)' : ' (' + MONTH_NAMES[S.month] + ')') : '')); }
  function buildMonths() {
    const m = $('#months'); m.innerHTML = '';
    ['Annual'].concat('JFMAMJJASOND'.split('')).forEach((l, i) => { const b = mk('button', '', l === 'Annual' ? 'ANNUAL' : l); b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.m = i - 1; b.title = i ? MONTH_NAMES[i - 1] : 'Annual mean'; b.setAttribute('aria-label', i ? MONTH_NAMES[i - 1] : 'Annual mean'); b.addEventListener('click', () => setMonth(i - 1)); m.append(b); });
    refreshMonths();
  }
  function refreshMonths() { $$('#months button').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.m === S.month))); }
  function setMonth(m) { S.month = clamp(m, -1, 11); refreshMonths(); applyView(); legend(); updateMeta(); writeHash(); if (S.selected) showCard(); }

  /* ---------- legend ---------- */
  function legend() {
    const L = $('#legend'), rampCss = (stops) => 'linear-gradient(90deg,' + stops.map((s) => s[1] + ' ' + s[0] * 100 + '%').join(',') + ')';
    const mo = S.month < 0 ? 'annual mean' : MONTH_NAMES[S.month]; let h = '';
    if (S.mode === 1) h = '<h5>Elevation</h5><div class="ramp" style="background:' + rampCss(T.PAL.elev) + '"></div><div class="ticks"><span>-7 km</span><span>sea</span><span>+6.5 km</span></div>';
    else if (S.mode === 2) h = '<h5>Temperature, ' + mo + '</h5><div class="ramp" style="background:' + rampCss(T.PAL.temp) + '"></div><div class="ticks"><span>-35</span><span>0</span><span>+35 °C</span></div>';
    else if (S.mode === 3) h = '<h5>Rainfall, ' + (S.month < 0 ? 'annual mean per month' : MONTH_NAMES[S.month]) + '</h5><div class="ramp" style="background:' + rampCss(T.PAL.rain) + '"></div><div class="ticks"><span>0</span><span>75</span><span>300 mm</span></div>';
    else if (S.mode === 4) h = '<h5>Biomes</h5><ul>' + [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map((b) => '<li><i style="background:' + T.BIOME_COLORS[b][1] + '"></i>' + T.BIOME_NAMES[b].replace('Temperate', 'Temp.').replace('Tropical', 'Trop.') + '</li>').join('') + '</ul>';
    else if (S.mode === 5) h = '<h5>Plate boundaries</h5><ul style="grid-template-columns:1fr"><li><i style="background:#f25a38"></i>Convergent: mountains, trenches</li><li><i style="background:#40a0ff"></i>Divergent: rifts and ridges</li><li><i style="background:#facf4d"></i>Transform: sliding</li></ul><p>Arrows show the drift of each plate. Lighter plates carry continental crust.</p>';
    else if (S.mode === 6) h = '<h5>Rivers</h5><p>Drawn where upstream runoff exceeds a threshold; width grows with discharge. Lakes fill land depressions.</p>';
    L.hidden = !h; L.innerHTML = h;
  }

  /* ---------- toolbar, help, gallery ---------- */
  function wireToolbar() {
    $('#btnPanel').addEventListener('click', () => { S.panelOpen = !S.panelOpen; $('#panel').classList.toggle('closed', !S.panelOpen); $('#btnPanel').setAttribute('aria-expanded', String(S.panelOpen)); savePrefs(); });
    $('#btnGallery').addEventListener('click', openGallery); $('#btnHelp').addEventListener('click', () => toggleOverlay('help', true)); $('#btnShare').addEventListener('click', share); $('#btnHome').addEventListener('click', flyHome); $('#btnHide').addEventListener('click', toggleClean);
    $$('.overlay').forEach((o) => { o.addEventListener('click', (e) => { if (e.target === o || e.target.closest('[data-close]')) o.hidden = true; }); });
  }
  function toggleClean() { S.clean = !S.clean; document.body.classList.toggle('clean', S.clean); $('#btnHide').setAttribute('aria-pressed', String(S.clean)); if (S.clean) toast('Interface hidden. Press H to bring it back.'); }
  function flyHome() { if (!S.world) return; const h = S.world.home, R = T.renderer, th = R.view.spin, c = Math.cos(th), s = Math.sin(th), wx = c * h[0] + s * h[2], wz = -s * h[0] + c * h[2]; R.flyTo(Math.asin(h[1]) * 0.8, Math.atan2(wz, wx), 2.5); }
  function share() { const url = T.shareUrl(); const done = () => toast('Link to this world copied'); try { navigator.clipboard.writeText(url).then(done, () => toast(url)); } catch (e) { toast(url); } }
  let toastT = 0;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2300); }
  T.toast = toast;
  function toggleOverlay(id, on) { const o = $('#' + id); o.hidden = on === undefined ? !o.hidden : !on; if (!o.hidden) { const b = $('[data-close]', o); b && b.focus(); } }

  function buildHelp() {
    const keys = [['Drag', 'orbit'], ['Scroll / pinch', 'zoom to the ground'], ['Click', 'climate at a point'], ['Double-click', 'fly there'], ['Shift + drag', 'move the sun'], ['1 - 7', 'view modes'], ['[  ]  or  , .', 'previous / next month'], ['A', 'annual mean'], ['Space', 'auto-rotate'], ['R', 'random world'], ['G', 'gallery'], ['F', 'fly to the main continent'], ['C', 'clouds'], ['H', 'hide the interface'], ['S', 'copy link'], ['Arrows  + -', 'orbit and zoom'], ['Q  E', 'rotate the view'], ['Esc', 'close']];
    $('#helpBody').innerHTML = '<div><h4>Shortcuts</h4><div class="keys">' + keys.map(([k, v]) => '<div><span>' + v + '</span><kbd>' + k + '</kbd></div>').join('') + '</div></div>' +
      '<div><h4>What you are looking at</h4><p>Plates drift on Euler poles; where they meet, mountains rise or trenches open. Rain is advected along trade winds and westerlies, loses water to storms and ranges, and feeds a river network that erodes the land. Temperature, rainfall and elevation are then read through a Whittaker biome table. The <b>Plates</b> view shows the machinery; the <b>Biomes</b> view the result.</p></div>' +
      '<div><h4>Reading a point</h4><p>Click anywhere. The card shows its climate across twelve months and where it sits on the Whittaker diagram (temperature across, rainfall up). Step through the months at the bottom to watch seasons move over a tilted world.</p></div>' +
      '<div><h4>Sharing</h4><p>The address bar always holds the seed and settings, so a link reproduces your world exactly. All generation happens in this tab; nothing is sent anywhere.</p></div>';
  }

  /* ---------- gallery (thumbnails are drafted live in a second worker) ---------- */
  let galleryBuilt = false, thumbGen = null;
  function openGallery() {
    toggleOverlay('gallery', true); if (galleryBuilt) return; galleryBuilt = true; const grid = $('#galleryGrid'); grid.innerHTML = ''; thumbGen = thumbGen || makeGenerator();
    GALLERY.forEach((g) => {
      const b = mk('button', 'gcard'); b.type = 'button'; const cv = mk('canvas'); cv.width = 152; cv.height = 152; const meta = Object.keys(g.p).map((k) => k + ' ' + g.p[k]).join(' · ') || 'default settings';
      b.append(cv); const d = mk('div', '', '<b>' + g.name + '</b><span>' + g.blurb + '</span><em>' + g.seed + ' · ' + meta + '</em>'); b.append(d);
      b.addEventListener('click', () => { S.params = T.normParams(Object.assign({}, T.DEFAULTS, { quality: S.params.quality }, g.p, { seed: g.seed })); syncControls(); toggleOverlay('gallery', false); generate({ fly: true }); }); grid.append(b);
      g.cv = cv;
    });
    let chain = Promise.resolve(); GALLERY.forEach((g) => { chain = chain.then(() => thumbGen.run(T.normParams(Object.assign({}, T.DEFAULTS, g.p, { seed: g.seed, quality: 0 }))).then(({ result }) => drawDisc(g.cv, result)).catch(() => {})); });
  }
  /** a small lit disc of the world, painted straight from the cell data */
  function drawDisc(cv, r) {
    const n = cv.width, g = cv.getContext('2d'), id = g.createImageData(n, n), mesh = T.buildMesh(0), h = r.home, la = Math.asin(h[1]) * 0.6, lo = Math.atan2(h[2], h[0]), L = [0.55, 0.35, 0.76]; const ll = Math.hypot(...L); let hint;
    const cx = Math.cos(la), sx = Math.sin(la), c2 = Math.cos(lo), s2 = Math.sin(lo);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const u = ((x + 0.5) / n) * 2 - 1, v = 1 - ((y + 0.5) / n) * 2, d2 = u * u + v * v, o = (y * n + x) * 4; if (d2 > 1) continue;
      const z = Math.sqrt(1 - d2), px = u, py = v * cx + z * sx, pz = -v * sx + z * cx, wx = pz * c2 - px * s2, wz = pz * s2 + px * c2, cell = (hint = mesh.locate(wx, py, wz, hint));
      const e = r.elev[cell], col = T.BIOME_COLORS[r.biome[cell]][e > 0 ? 1 : 0], rr = parseInt(col.slice(1, 3), 16), gg = parseInt(col.slice(3, 5), 16), bb = parseInt(col.slice(5, 7), 16);
      const lit = clamp((u * L[0] + v * L[1] + z * L[2]) / ll, 0, 1), k = 0.22 + 0.9 * lit, rim = Math.pow(1 - z, 3) * 0.55;
      id.data[o] = clamp(rr * k + rim * 90, 0, 255); id.data[o + 1] = clamp(gg * k + rim * 150, 0, 255); id.data[o + 2] = clamp(bb * k + rim * 230, 0, 255); id.data[o + 3] = 255;
    }
    g.putImageData(id, 0, 0);
  }

  /* ================================================== canvas interaction ================================================== */
  function wireCanvas(cv, R) {
    const ptrs = new Map(); let down = null, pinch = null, sunDrag = false, lastMove = 0, hoverT = 0;
    const rel = (e) => { const b = cv.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    cv.addEventListener('pointerdown', (e) => {
      cv.setPointerCapture(e.pointerId); const p = rel(e); ptrs.set(e.pointerId, p); R.fly = null;
      if (ptrs.size === 1) { down = { x: p.x, y: p.y, t: performance.now(), moved: 0 }; R.dragging = true; R.cam.vlat = R.cam.vlon = 0; sunDrag = e.shiftKey; cv.classList.add('drag'); }
      else if (ptrs.size === 2) { const [a, b] = Array.from(ptrs.values()); pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), ang: Math.atan2(b.y - a.y, b.x - a.x) }; down = null; }
    });
    cv.addEventListener('pointermove', (e) => {
      const p = rel(e), prev = ptrs.get(e.pointerId);
      if (!prev) { if (!e.buttons && performance.now() - hoverT > 90) { hoverT = performance.now(); S.hover = R.pick(p.x, p.y); } return; }
      ptrs.set(e.pointerId, p);
      if (ptrs.size === 2 && pinch) { const [a, b] = Array.from(ptrs.values()), d = Math.hypot(a.x - b.x, a.y - b.y), ang = Math.atan2(b.y - a.y, b.x - a.x); if (pinch.d > 0) R.zoom(pinch.d / Math.max(d, 1)); R.cam.heading += (ang - pinch.ang) * -1; pinch.d = d; pinch.ang = ang; R.cam.altT = clamp(R.cam.altT, 0.00035, 9); R.cam.alt = R.cam.altT; return; }
      const dx = p.x - prev.x, dy = p.y - prev.y; if (down) down.moved += Math.abs(dx) + Math.abs(dy);
      if (sunDrag || e.shiftKey && down && down.moved > 3 && sunDrag) { R.view.sunLon += dx * 0.01; syncSun(); } else R.orbit(dx, dy);
    });
    const end = (e) => {
      const had = ptrs.delete(e.pointerId); if (!had) return; if (ptrs.size < 2) pinch = null;
      if (!ptrs.size) { R.dragging = false; cv.classList.remove('drag'); if (down && down.moved < 6 && performance.now() - down.t < 450 && !sunDrag) onClick(down.x, down.y); down = null; sunDrag = false; }
    };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end); cv.addEventListener('lostpointercapture', end);
    cv.addEventListener('pointerleave', () => { S.hover = null; });
    cv.addEventListener('wheel', (e) => { e.preventDefault(); R.fly = null; const k = e.ctrlKey ? 0.01 : 0.0016; R.zoom(Math.exp(clamp(e.deltaY, -240, 240) * k)); }, { passive: false });
    cv.addEventListener('dblclick', (e) => { const p = rel(e), hit = R.pick(p.x, p.y); if (!hit) return; const th = R.view.spin, d = hit.dir, c = Math.cos(th), s = Math.sin(th); const wx = c * d[0] + s * d[2], wz = -s * d[0] + c * d[2]; R.flyTo(Math.asin(d[1]), Math.atan2(wz, wx), Math.max(0.0012, R.cam.altT * 0.35)); });
    function onClick(x, y) { const hit = R.pick(x, y); if (hit) selectCell(hit.cell, false, hit.dir); else clearSelection(); }
  }

  /* ---------- selection, marker, info card ---------- */
  function selectCell(cell, keep) {
    const m = S.mesh; if (!m) return; S.selected = { cell, dir: [m.pos[3 * cell], m.pos[3 * cell + 1], m.pos[3 * cell + 2]] }; showCard(); $('#marker').hidden = false; if (!keep) S.cardAnim = performance.now();
  }
  function clearSelection() { S.selected = null; $('#card').hidden = true; $('#marker').hidden = true; }
  function updateMarker() {
    const mk_ = $('#marker'); if (!S.selected || !S.world) return; const R = T.renderer, c = S.selected.cell, p = R.project(S.selected.dir, S.world.elev[c] + (S.world.lake[c] > 0 ? S.world.lake[c] : 0));
    if (!p) { mk_.style.opacity = 0; return; } mk_.style.opacity = 1; mk_.style.left = p.x + 'px'; mk_.style.top = p.y + 'px';
  }
  const fmtLat = (v) => Math.abs(v).toFixed(2) + '°' + (v >= 0 ? 'N' : 'S'), fmtLon = (v) => Math.abs(v).toFixed(2) + '°' + (v >= 0 ? 'E' : 'W');
  function showCard() {
    const card = $('#card'), m = S.mesh, w = S.world, s = T.sample(w, m, S.selected.cell); S.card = s; const col = T.BIOME_COLORS[s.biome][s.elev > 0 ? 1 : 0];
    const tmin = Math.min(...s.tm), tmax = Math.max(...s.tm), wet = s.pm.indexOf(Math.max(...s.pm)), pl = w.plates[s.plate];
    const bndName = ['', 'convergent boundary', 'divergent boundary', 'transform boundary'][s.boundary];
    const mo = S.month >= 0 ? S.month : null;
    const rows = [['Elevation', (s.lake > 0 ? 'lake bed ' : '') + fmtInt(s.elev) + ' m'], ['Temperature', s.temp.toFixed(1) + ' °C mean'], ['Seasonal range', tmin.toFixed(1) + ' to ' + tmax.toFixed(1) + ' °C'], ['Rainfall', fmtInt(s.rain) + ' mm / year'], ['Wettest month', MONTH_NAMES[wet].slice(0, 3) + ' · ' + Math.round(s.pm[wet]) + ' mm']];
    if (mo !== null) rows.push([MONTH_NAMES[mo], s.tm[mo].toFixed(1) + ' °C · ' + Math.round(s.pm[mo]) + ' mm']);
    if (s.isRiver) rows.push(['River discharge', fmtInt(s.discharge) + ' m³/s']); if (s.lake > 0) rows.push(['Lake depth', fmtInt(s.lake) + ' m']);
    card.innerHTML = '<header><div class="sw-biome" style="background:' + col + '"></div><div><h3>' + s.biomeName + '</h3><p class="coords mono">' + fmtLat(s.lat) + ' · ' + fmtLon(s.lon) + '</p></div><button class="ibtn x" type="button" aria-label="Close"><svg><use href="#i-close"/></svg></button></header>' +
      '<dl>' + rows.map((r) => '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>').join('') + '</dl>' +
      '<span class="tag">' + (pl.continental ? 'continental' : 'oceanic') + ' plate ' + (s.plate + 1) + '</span>' + (bndName ? '<span class="tag">' + bndName + '</span>' : '') +
      '<h5>Climate <span>mm and °C by month</span></h5><canvas id="climateCv" aria-label="Twelve month climate chart"></canvas><h5>Whittaker diagram <span>' + s.temp.toFixed(1) + ' °C · ' + fmtInt(s.rain) + ' mm</span></h5><canvas id="whitCv" aria-label="Where this point sits on the Whittaker biome diagram"></canvas>';
    $('.x', card).addEventListener('click', clearSelection); card.hidden = false;
    let t0 = performance.now(); const anim = () => { const t = reducedMq.matches ? 1 : clamp((performance.now() - t0) / 520, 0, 1), e = 1 - Math.pow(1 - t, 3); drawCharts(e); if (t < 1) requestAnimationFrame(anim); }; anim();
  }
  function drawCharts(t) { const s = S.card; if (!s || !$('#climateCv')) return; T.drawClimate($('#climateCv'), s.tm, s.pm, t); T.drawWhittaker($('#whitCv'), s.temp, s.rain); }

  /* ---------- HUD ---------- */
  function updateMeta() {
    const w = S.world; if (!w) return; const P = w.params;
    $('#planetMeta').textContent = 'seed ' + P.seed + ' · ' + fmtInt(w.N) + ' cells · ' + (S.month < 0 ? 'annual mean' : MONTH_NAMES[S.month]);
  }
  function updateHud() {
    const R = T.renderer, w = S.world, h = $('#hud'); if (!w) return; const c = R.cam, km = c.alt * 6371, hv = S.hover;
    const l1 = 'LAT <b>' + fmtLat(c.lat / D2R) + '</b> · LON <b>' + fmtLon(-((((c.lon + R.view.spin) / D2R) % 360 + 540) % 360 - 180)) + '</b>\nALT <b>' + fmtInt(km) + ' km</b>';
    let l2 = hv ? 'CURSOR <b>' + fmtInt(hv.elev) + ' m</b> · ' + T.BIOME_NAMES[w.biome[hv.cell]] : 'CURSOR <b>-</b>';
    const l3 = 'GEN <b>' + (S.genTime / 1000).toFixed(2) + ' s</b> · ' + (T.generator.usesWorker ? 'worker' : 'main thread'), l4 = 'FRAME <b>' + R.stats.frameMs.toFixed(0) + ' ms</b> · <b>' + R.canvas.width + '×' + R.canvas.height + '</b>';
    h.innerHTML = l1 + '\n' + l2 + '\n' + l3 + '\n' + l4;
  }

  /* ---------- keyboard ---------- */
  function wireKeys() {
    window.addEventListener('keydown', (e) => {
      if (e.target.matches && e.target.matches('input[type="text"], input[type="search"]')) return; if (e.ctrlKey || e.metaKey || e.altKey) return;
      const R = T.renderer, k = e.key; const open = $$('.overlay').find((o) => !o.hidden);
      if (k === 'Escape') { if (open) open.hidden = true; else if (S.selected) clearSelection(); else if (S.clean) toggleClean(); return; }
      if (open) return;
      if (/^[1-7]$/.test(k)) setMode(+k - 1);
      else if (k === '[' || k === ',') setMonth(S.month <= -1 ? 11 : S.month - 1);
      else if (k === ']' || k === '.') setMonth(S.month >= 11 ? -1 : S.month + 1);
      else if (k === 'a' || k === 'A') setMonth(-1);
      else if (k === ' ') { e.preventDefault(); S.autoRotate = !S.autoRotate; syncControls(); savePrefs(); toast(S.autoRotate ? 'Auto-rotate on' : 'Auto-rotate off'); }
      else if (k === 'r' || k === 'R') randomWorld();
      else if (k === 'g' || k === 'G') openGallery();
      else if (k === '?' || k === '/') toggleOverlay('help');
      else if (k === 'f' || k === 'F') flyHome();
      else if (k === 'c' || k === 'C') { S.clouds = !S.clouds; syncControls(); applyView(); savePrefs(); }
      else if (k === 'h' || k === 'H') toggleClean();
      else if (k === 's' || k === 'S') share();
      else if (k === 'ArrowLeft') R.orbit(-40, 0); else if (k === 'ArrowRight') R.orbit(40, 0); else if (k === 'ArrowUp') R.orbit(0, -40); else if (k === 'ArrowDown') R.orbit(0, 40);
      else if (k === '+' || k === '=') R.zoom(0.8); else if (k === '-' || k === '_') R.zoom(1.25);
      else if (k === 'q' || k === 'Q') R.cam.heading -= 0.15; else if (k === 'e' || k === 'E') R.cam.heading += 0.15;
    });
  }

  /* public handles for tests and screenshots */
  /** park the camera over a planet-local lat/lon (degrees) and light it from the east: used by the screenshot scenarios */
  function look(latDeg, lonDeg, alt, sunAz) {
    const R = T.renderer; R.fly = null; R.cam.lat = latDeg * D2R; R.cam.lon = lonDeg * D2R - R.view.spin; R.cam.alt = R.cam.altT = alt; R.cam.heading = 0; R.cam.vlat = R.cam.vlon = 0;
    R.view.sunLon = R.cam.lon + (sunAz === undefined ? 0.95 : sunAz * D2R); R.placeMoon(R.cam.lat, R.cam.lon); syncSun(); R.dirty = true;
  }
  T.app = { look, S, setMode, setMonth, selectCell, clearSelection, flyHome, openGallery, toggleOverlay, generate, toggleClean };
})();
