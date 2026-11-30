/* IMPULSE - app.js : the sandbox. Tools, time control with deterministic rewind, debug overlays, inspector, scene library. Browser only. */
(function (root) {
  'use strict';
  const I = root.Impulse, U = I.Util, S = I.Shapes, G = I.Geometry, W = I.World, Sc = I.Scenes, R = I.Render, Gr = I.Graphs;
  const $ = (id) => document.getElementById(id);
  const DT = 1 / 60;
  const el = { cv: $('cv'), view: $('view'), toast: $('toast'), hint: $('hint') };

  // ---------------------------------------------------------------- state
  const st = {
    world: null, scene: null, sceneId: 'pyramid', params: {}, tool: 'drag', playing: true, speed: 1, acc: 0,
    hist: [], histBytes: 0, histIndex: null, rewinding: false, wasPlaying: true, series: new Gr.Series(900),
    selected: null, staticMode: false, input: { left: false, right: false, up: false, down: false, any: false },
    pointers: new Map(), pan: null, draw: null, drag: null, hover: null, join: null, space: false, conv: null,
    frame: 0, fps: 60, lastTs: 0, polyPts: [], stepMs: 0, view0: null, follow: null,
  };
  const HIST_MAX = 620, HIST_BYTES = 110 * 1024 * 1024;
  const renderer = new R.Renderer(el.cv);
  const cam = renderer.cam;
  const OVERLAYS = [
    { k: 'contacts', label: 'Contacts', c: '#4cc9ff', key: 't', tip: 'Contact points, normals scaled by impulse, impulse labels when zoomed in' },
    { k: 'tree', label: 'AABB tree', c: '#9aa7ff', key: 'h', tip: 'Dynamic AABB tree internal nodes, coloured by depth' },
    { k: 'fat', label: 'Fat AABBs', c: '#ffb454', tip: 'Fat AABBs held by the tree (dashed) and the tight boxes (green)' },
    { k: 'islands', label: 'Islands', c: '#ff7ad9', key: 'i', tip: 'Awake bodies coloured by island' },
    { k: 'sleep', label: 'Sleep', c: '#8aa0b4', tip: 'Dim sleeping bodies' },
    { k: 'joints', label: 'Joints', c: 'var(--text)', tip: 'Anchors, limits, springs, ropes, pulleys' },
    { k: 'reactions', label: 'Reactions', c: '#ff6b6b', tip: 'Joint reaction forces' },
    { k: 'velocity', label: 'Velocity', c: '#62b6ff', tip: 'Linear velocity vectors' },
    { k: 'com', label: 'Centre of mass', c: 'var(--text)', tip: 'Centres of mass' },
    { k: 'ccd', label: 'CCD hits', c: '#ff6b6b', tip: 'Where continuous collision stopped a body this step' },
  ];
  const TOGGLES = [
    { k: 'warmStarting', label: 'Warm starting' }, { k: 'blockSolver', label: 'Block solver' }, { k: 'ccd', label: 'Continuous (CCD)' }, { k: 'sleeping', label: 'Sleeping' },
  ];

  // ---------------------------------------------------------------- helpers
  let toastTimer = 0;
  function toast(msg) { el.toast.textContent = msg; el.toast.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2600); }
  let hintTimer = 0;
  function hint(html, ms) { el.hint.innerHTML = html; el.hint.classList.toggle('show', !!html); clearTimeout(hintTimer); if (html && ms) hintTimer = setTimeout(() => el.hint.classList.remove('show'), ms); }
  const fmtN = (v, d) => (Math.abs(v) < 1e-9 ? '0' : (+v).toFixed(d === undefined ? 2 : d));
  const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage blocked */ } } };
  const isPhone = () => window.matchMedia('(max-width: 760px)').matches;

  // ---------------------------------------------------------------- scenes
  const GLYPH = {
    sandbox: '<rect x="14" y="26" width="14" height="14" rx="1.5"/><circle cx="52" cy="31" r="8"/><path d="M72 40l12-14 12 14z"/>',
    pyramid: [0, 1, 2, 3, 4].map((r) => [...Array(5 - r)].map((_, i) => `<rect x="${60 - (5 - r) * 7 + i * 14}" y="${35 - r * 7}" width="13" height="6.5"/>`).join('')).join(''),
    domino: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `<rect x="${12 + i * 11}" y="${i < 5 ? 14 : 12 + (i - 4) * 3}" width="4" height="22" transform="rotate(${i < 4 ? 0 : (i - 3) * 16} ${14 + i * 11} 36)"/>`).join('') + '<path d="M8 38h104"/>',
    cradle: [0, 1, 2, 3, 4].map((i) => `<circle cx="${40 + i * 10.4 + (i === 0 ? -14 : i === 4 ? 12 : 0)}" cy="${i === 0 || i === 4 ? 27 : 34}" r="5"/><path d="M${40 + i * 10.4} 6L${40 + i * 10.4 + (i === 0 ? -14 : i === 4 ? 12 : 0)} ${i === 0 || i === 4 ? 27 : 34}"/>`).join('') + '<path d="M30 6h62"/>',
    ragdoll: '<circle cx="60" cy="9" r="4.5"/><path d="M60 14v14M60 18l-10 8M60 18l10 7M60 28l-8 14M60 28l9 12"/><path d="M30 42h20l-6-6h-8z"/>',
    car: '<path d="M6 36c20-4 30 6 50-2s40-10 58-14"/><path d="M52 26l6-6h14l5 6zM40 27h48v5H40z"/><circle cx="50" cy="35" r="5"/><circle cx="80" cy="33" r="5"/>',
    rube: '<path d="M10 12l30 12"/><circle cx="14" cy="8" r="3.5"/><path d="M42 30h22M48 28v-8M54 28v-8M60 28v-8"/><path d="M70 36l24-4M92 20l10 14"/><path d="M96 10h14"/>',
    bridge: '<path d="M4 30h16M100 30h16M20 30q40 18 80 0"/><path d="M30 29v6M42 31v7M54 32v8M66 32v8M78 31v7M90 29v6" opacity=".6"/>',
    catapult: '<path d="M26 38l30-22 8 6-26 18z"/><circle cx="62" cy="18" r="4"/><path d="M70 14q16-8 30 6" stroke-dasharray="3 3"/><rect x="92" y="28" width="6" height="10"/><rect x="100" y="28" width="6" height="10"/>',
    cards: [0, 1, 2].map((r) => `<path d="M${42 + r * 6} ${38 - r * 11}v-9M${78 - r * 6} ${38 - r * 11}v-9M${38 + r * 6} ${29 - r * 11}h${44 - r * 12}"/>`).join('') + '<path d="M30 38h60"/>',
    wave: [...Array(9)].map((_, i) => `<path d="M${22 + i * 9.5} 5V${14 + 18 * Math.abs(Math.sin(i * 0.6))}"/><circle cx="${22 + i * 9.5}" cy="${18 + 18 * Math.abs(Math.sin(i * 0.6))}" r="3"/>`).join('') + '<path d="M14 5h96"/>',
    lab: '<rect x="12" y="22" width="14" height="14"/><rect x="44" y="18" width="18" height="18"/><rect x="82" y="14" width="22" height="22"/><path d="M28 29h12M36 25l5 4-5 4"/><path d="M6 38h108"/>',
    gear: '<circle cx="40" cy="24" r="12"/><path d="M40 8v4M40 36v4M24 24h4M52 24h4M29 13l3 3M48 32l3 3M51 13l-3 3M32 32l-3 3"/><circle cx="78" cy="24" r="8"/><path d="M78 13v3M78 32v3M67 24h3M86 24h3"/><path d="M96 6v22" /><rect x="92" y="28" width="8" height="8"/>',
    harbour: '<path d="M6 24q8-5 16 0t16 0 16 0 16 0 16 0 16 0"/><path d="M6 28h108v12H6z" opacity=".5"/><path d="M46 20l4 6h22l4-6z"/><rect x="26" y="26" width="9" height="7"/><circle cx="92" cy="36" r="4"/>',
    bullet: '<circle cx="14" cy="22" r="3.5"/><path d="M22 22h42" stroke-dasharray="5 3"/><rect x="78" y="6" width="3.5" height="34"/><rect x="94" y="30" width="8" height="8"/><rect x="94" y="22" width="8" height="8"/>',
    stress: [...Array(34)].map((_, i) => `<circle cx="${22 + (i * 37) % 80}" cy="${40 - Math.floor(i / 7) * 7 - (i % 3)}" r="3"/>`).join('') + '<path d="M12 8l18 28M108 8L90 36"/>',
  };
  function glyphSvg(id) { return `<svg class="g" viewBox="0 0 120 46" aria-hidden="true">${GLYPH[id] || ''}</svg>`; }

  function buildSceneGrid() {
    const g = $('sceneGrid'); g.innerHTML = '';
    for (const s of Sc.list) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'scene'; b.dataset.id = s.id;
      b.innerHTML = glyphSvg(s.glyph) + `<b>${s.name}</b><span>${s.blurb}</span>`;
      b.addEventListener('click', () => { loadScene(s.id); if (isPhone()) setSheet('collapsed'); });
      g.appendChild(b);
    }
  }
  function markScene() { for (const b of document.querySelectorAll('.scene')) b.classList.toggle('on', b.dataset.id === st.sceneId); $('sceneName').textContent = st.scene ? st.scene.name : ''; }

  function buildParams() {
    const box = $('sceneParams'), ps = st.scene.params || [];
    box.hidden = ps.length === 0; box.innerHTML = '';
    if (!ps.length) return;
    box.insertAdjacentHTML('beforeend', '<h3 style="margin-top:0">Scene controls</h3>');
    for (const p of ps) {
      if (st.params[p.key] === undefined) st.params[p.key] = p.value;
      const f = document.createElement('div'); f.className = 'field';
      f.innerHTML = `<label for="sp-${p.key}">${p.label} <b id="spv-${p.key}">${st.params[p.key]} ${p.unit}</b></label><input type="range" id="sp-${p.key}" min="${p.min}" max="${p.max}" step="${p.step}" value="${st.params[p.key]}">`;
      box.appendChild(f);
      f.querySelector('input').addEventListener('input', (e) => { const v = +e.target.value; st.params[p.key] = v; $('spv-' + p.key).textContent = v + ' ' + p.unit; if (st.scene.setParam) st.scene.setParam(p.key, v); });
    }
  }

  function loadScene(id, opts) {
    opts = opts || {};
    if (!Sc.byId[id]) id = 'sandbox';
    clearDrag(); st.selected = null; st.polyPts = []; st.draw = null; st.join = null;
    const w = new W.World();
    st.world = w; st.sceneId = id; w.collectStats = true;
    st.params = opts.keepParams ? st.params : {};
    const ctx = { params: st.params };
    for (const p of (Sc.byId[id].params || [])) if (st.params[p.key] === undefined) st.params[p.key] = p.value;
    st.scene = Sc.build(id, w, ctx);
    st.hist = []; st.histBytes = 0; st.histIndex = null; st.series.clear(); st.acc = 0; st.conv = null;
    w.step(1e-6); w.time = 0; w.stepCount = 0; pushHistory();
    st.view0 = st.scene.view;
    fitView();
    st.follow = st.scene.follow || null;
    buildParams(); markScene(); syncDebugUI(); updateTimeline(); renderInspector(true);
    st.playing = true; updatePlayBtn();
    drawConvergence();
    hint(st.scene.hint ? st.scene.hint : '', 6000);
    if (location.hash !== '#' + id && !opts.noHash) { try { history.replaceState(null, '', '#' + id); } catch (e) { /* file:// or sandboxed frame */ } }
  }
  function fitView() {
    renderer.resize();
    const v = st.view0 || { cx: 0, cy: 5, w: 20 }, phone = isPhone();
    // keep the scene clear of the floating cards: on desktop shift the focus a little up
    cam.scale = Math.min(cam.w / v.w, (cam.h - (phone ? 10 : 110)) / (v.h || v.w * 0.55)) * (phone && st.scene && st.scene.follow ? 1.6 : 1);
    cam.x = v.cx; cam.y = v.cy - (phone ? 0 : 0.5 / cam.scale * 20);
  }

  // ---------------------------------------------------------------- history and the step
  function jsonScene() { return st.scene && st.scene.state ? JSON.stringify(st.scene.state) : ''; }
  function pushHistory() {
    const snap = st.world.saveState();
    st.hist.push({ snap, scene: jsonScene() }); st.histBytes += snap.bytes;
    while (st.hist.length > HIST_MAX || st.histBytes > HIST_BYTES) { st.histBytes -= st.hist[0].snap.bytes; st.hist.shift(); }
  }
  /** Leave a rewound state: everything after it is discarded and the simulation continues from here. */
  function branch() {
    if (st.histIndex === null) return;
    const i = st.histIndex;
    for (let k = st.hist.length - 1; k > i; k--) st.histBytes -= st.hist[k].snap.bytes;
    st.hist.length = i + 1; st.histIndex = null;
    st.series.truncate(st.world.time);
    st.world.pruneRegistry();
    updateTimeline();
  }
  function restoreScene(js) { if (!st.scene.state || !js) return; const o = JSON.parse(js); for (const k of Object.keys(st.scene.state)) delete st.scene.state[k]; Object.assign(st.scene.state, o); }
  function rewindTo(i) {
    i = Math.max(0, Math.min(st.hist.length - 1, i));
    const h = st.hist[i]; st.world.loadState(h.snap); st.world.refreshContacts(); restoreScene(h.scene);
    st.histIndex = i; clearDrag();
    if (st.selected && !st.selected.inWorld) { st.selected = null; renderInspector(true); }
    updateTimeline();
  }
  function stepOnce() {
    if (st.histIndex !== null) branch();
    const w = st.world;
    if (st.scene.update) st.scene.update(w.time, DT, st.input, st.params);
    w.step(DT);
    pushHistory();
    st.series.push(w.time, w.measure());
    if (st.selected && !st.selected.inWorld) { st.selected = null; renderInspector(true); }
  }

  // ---------------------------------------------------------------- time controls
  function updatePlayBtn() { const b = $('btnPlay'); b.classList.toggle('paused', !st.playing); b.setAttribute('aria-label', st.playing ? 'Pause' : 'Play'); }
  function setPlaying(v) { if (v && st.histIndex !== null) branch(); st.playing = v; updatePlayBtn(); }
  function updateTimeline() {
    const r = $('tlRange'), n = st.hist.length, tl = $('timeline');
    r.max = Math.max(0, n - 1); r.value = st.histIndex === null ? n - 1 : st.histIndex;
    const t = st.histIndex === null ? st.world.time : st.hist[st.histIndex].snap.time, back = st.histIndex !== null && st.histIndex < n - 1;
    $('tlTime').textContent = 't = ' + t.toFixed(2) + ' s';
    $('tlState').textContent = back ? '-' + ((st.hist[n - 1].snap.time - t)).toFixed(2) + ' s' : 'LIVE';
    tl.classList.toggle('back', back);
  }
  function startRewind() { if (st.rewinding) return; st.rewinding = true; st.wasPlaying = st.playing; st.playing = false; updatePlayBtn(); $('btnRew').classList.add('hold'); }
  function stopRewind() { if (!st.rewinding) return; st.rewinding = false; $('btnRew').classList.remove('hold'); if (st.wasPlaying) setPlaying(true); }

  // ---------------------------------------------------------------- debug UI
  function applyWorldSettings(k, v) { st.world.settings[k] = v; }
  function syncDebugUI() {
    const s = st.world.settings;
    $('viters').value = s.velocityIterations; $('vitersV').textContent = s.velocityIterations;
    $('substeps').value = s.substeps; $('substepsV').textContent = s.substeps;
    $('poscorr').value = s.positionCorrection; $('narrow').value = s.narrowphase;
    $('grav').value = st.world.gravity.y; $('gravV').textContent = st.world.gravity.y.toFixed(1);
    for (const t of TOGGLES) { const b = document.querySelector(`.tg[data-k="${t.k}"]`); if (b) b.classList.toggle('on', !!s[t.k]); }
  }
  function buildDebugUI() {
    const chips = $('overlayChips');
    const saved = (store.get('impulse.overlays') || 'joints').split(',');
    for (const o of OVERLAYS) {
      renderer.overlays[o.k] = saved.includes(o.k);
      const b = document.createElement('button'); b.type = 'button'; b.className = 'chip' + (renderer.overlays[o.k] ? ' on' : ''); b.style.setProperty('--c', o.c); b.dataset.k = o.k; b.title = o.tip + (o.key ? ' (' + o.key.toUpperCase() + ')' : '');
      b.setAttribute('aria-pressed', renderer.overlays[o.k]); b.innerHTML = `<i></i>${o.label}`;
      b.addEventListener('click', () => toggleOverlay(o.k));
      chips.appendChild(b);
    }
    const tg = $('solverToggles');
    for (const t of TOGGLES) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'tg'; b.dataset.k = t.k; b.textContent = t.label; b.setAttribute('role', 'switch');
      b.addEventListener('click', () => { const v = !st.world.settings[t.k]; applyWorldSettings(t.k, v); b.classList.toggle('on', v); b.setAttribute('aria-checked', v); if (t.k === 'sleeping' && !v) for (const bd of st.world.bodies) bd.wake(); });
      tg.appendChild(b);
    }
    $('viters').addEventListener('input', (e) => { const v = +e.target.value; applyWorldSettings('velocityIterations', v); $('vitersV').textContent = v; drawConvergence(); });
    $('substeps').addEventListener('input', (e) => { const v = +e.target.value; applyWorldSettings('substeps', v); $('substepsV').textContent = v; });
    $('poscorr').addEventListener('change', (e) => applyWorldSettings('positionCorrection', e.target.value));
    $('narrow').addEventListener('change', (e) => applyWorldSettings('narrowphase', e.target.value));
    $('grav').addEventListener('input', (e) => { const v = +e.target.value; st.world.gravity.y = v; $('gravV').textContent = v.toFixed(1); for (const b of st.world.bodies) b.wake(); });
    $('convRun').addEventListener('click', runConvergence);
  }
  function persistOverlays() { store.set('impulse.overlays', OVERLAYS.filter((o) => renderer.overlays[o.k]).map((o) => o.k).join(',')); }
  function toggleOverlay(k, force) {
    renderer.overlays[k] = force === undefined ? !renderer.overlays[k] : force;
    const b = document.querySelector(`.chip[data-k="${k}"]`); if (b) { b.classList.toggle('on', renderer.overlays[k]); b.setAttribute('aria-pressed', renderer.overlays[k]); }
    persistOverlays();
  }
  function runConvergence() {
    const b = $('convRun'); b.disabled = true; $('convNote').textContent = 'Running 2 x 10 short rollouts...';
    setTimeout(() => {
      try { const t0 = performance.now(); st.conv = st.world.measureConvergence(); st.world.refreshContacts(); drawConvergence(); const w = st.conv.warm, c = st.conv.cold; $('convNote').textContent = `${st.world.bodies.length} bodies, ${(performance.now() - t0).toFixed(0)} ms. At ${c[3].k} iterations a cold start digs ${(c[3].pen * 1000).toFixed(0)} mm deep, warm ${(w[3].pen * 1000).toFixed(1)} mm.`; }
      catch (e) { $('convNote').textContent = 'Measurement failed: ' + e.message; }
      b.disabled = false;
    }, 30);
  }
  function drawConvergence() { Gr.drawConvergence($('convCv'), st.conv, st.world ? st.world.settings.velocityIterations : 10); }
  function updateStats() {
    const w = st.world, s = w.stats, list = $('statsList');
    if (!list.dataset.built) { list.dataset.built = '1'; list.innerHTML = ['Bodies', 'Awake', 'Contacts', 'Pairs (broadphase)', 'Islands', 'Tree height', 'Step', 'Narrowphase', 'Solver', 'Rewind buffer', 'Solver residual'].map((k, i) => `<dt>${k}</dt><dd id="st${i}">-</dd>`).join(''); }
    const set = (i, v) => { $('st' + i).textContent = v; };
    set(0, w.bodies.filter((b) => b.type !== 0 || b.shapes.length).length); set(1, s.awake); set(2, w.contactList.length); set(3, s.pairs); set(4, s.islands); set(5, s.treeHeight);
    set(6, s.stepMs.toFixed(2) + ' ms'); set(7, s.narrowMs.toFixed(2) + ' ms'); set(8, s.solveMs.toFixed(2) + ' ms'); set(9, st.hist.length + ' frames, ' + (st.histBytes / 1048576).toFixed(1) + ' MB'); set(10, s.residual.toExponential(1) + ' m/s');
  }

  // ---------------------------------------------------------------- inspector
  let inspBuilt = null;
  function renderInspector(force) {
    const b = st.selected, empty = $('inspEmpty'), box = $('inspBody');
    if (!b || !b.inWorld) { empty.hidden = false; box.hidden = true; inspBuilt = null; return; }
    empty.hidden = true; box.hidden = false;
    if (inspBuilt !== b || force) {
      inspBuilt = b;
      const sh0 = b.shapes[0], dyn = b.type === 2, kinds = b.shapes.map((s) => s.type).join(', ');
      box.innerHTML = `
        <div class="insp-head"><b>Body ${b.id}</b><span class="tag">${b.shapes.length} shape${b.shapes.length === 1 ? '' : 's'}: ${kinds}</span></div>
        <div class="seg" id="iType"><button type="button" data-t="static">Static</button><button type="button" data-t="dynamic">Dynamic</button><button type="button" data-t="kinematic">Kinematic</button></div>
        <dl class="kv"><dt>Position</dt><dd id="iPos"></dd><dt>Angle</dt><dd id="iAng"></dd><dt>Velocity</dt><dd id="iVel"></dd><dt>Spin</dt><dd id="iSpin"></dd><dt>Kinetic energy</dt><dd id="iKE"></dd><dt>Sleep</dt><dd id="iSleep"></dd></dl>
        <div class="num"><label for="iMass">Mass (kg)</label><input type="number" id="iMass" step="0.1" min="0.01" ${dyn ? '' : 'disabled'}></div>
        <div class="num"><label for="iInertia">Inertia (kg m²)</label><input type="number" id="iInertia" step="0.01" min="0.0001" ${dyn ? '' : 'disabled'}></div>
        <div class="field"><label for="iRest">Restitution <b id="iRestV"></b></label><input type="range" id="iRest" min="0" max="1" step="0.01"></div>
        <div class="field"><label for="iFric">Friction <b id="iFricV"></b></label><input type="range" id="iFric" min="0" max="1.5" step="0.01"></div>
        <div class="field"><label for="iDamp">Linear damping <b id="iDampV"></b></label><input type="range" id="iDamp" min="0" max="3" step="0.05"></div>
        <div class="checks"><label><input type="checkbox" id="iBullet"> Bullet (CCD vs everything)</label><label><input type="checkbox" id="iFixedRot"> Fixed rotation</label></div>
        <button class="danger-btn" id="iDelete" type="button">Delete body</button>`;
      const set = (id, f) => $(id).addEventListener('input', f);
      for (const bt of box.querySelectorAll('#iType button')) bt.addEventListener('click', () => { branch(); b.setType(bt.dataset.t); renderInspector(true); });
      set('iMass', (e) => { const v = +e.target.value; if (v > 0) { branch(); b.setMass(v); } });
      set('iInertia', (e) => { const v = +e.target.value; if (v > 0) { branch(); b.setInertia(v); } });
      set('iRest', (e) => { const v = +e.target.value; for (const s of b.shapes) s.restitution = v; $('iRestV').textContent = v.toFixed(2); b.wake(); });
      set('iFric', (e) => { const v = +e.target.value; for (const s of b.shapes) s.friction = v; $('iFricV').textContent = v.toFixed(2); b.wake(); });
      set('iDamp', (e) => { const v = +e.target.value; b.linearDamping = v; $('iDampV').textContent = v.toFixed(2); b.wake(); });
      $('iBullet').addEventListener('change', (e) => { b.bullet = e.target.checked; });
      $('iFixedRot').addEventListener('change', (e) => { branch(); b.fixedRotation = e.target.checked; b.resetMass(); b.wake(); });
      $('iDelete').addEventListener('click', () => deleteBody(b));
      $('iRest').value = sh0.restitution; $('iFric').value = sh0.friction; $('iDamp').value = b.linearDamping; $('iRestV').textContent = sh0.restitution.toFixed(2); $('iFricV').textContent = sh0.friction.toFixed(2); $('iDampV').textContent = b.linearDamping.toFixed(2);
      $('iBullet').checked = b.bullet; $('iFixedRot').checked = b.fixedRotation;
    }
    for (const bt of document.querySelectorAll('#iType button')) bt.classList.toggle('on', (b.type === 0 ? 'static' : b.type === 1 ? 'kinematic' : 'dynamic') === bt.dataset.t);
    $('iPos').textContent = `${fmtN(b.cx)}, ${fmtN(b.cy)} m`; $('iAng').textContent = `${fmtN(b.a * 180 / Math.PI, 1)} deg`; $('iVel').textContent = `${fmtN(b.vx)}, ${fmtN(b.vy)} m/s`; $('iSpin').textContent = `${fmtN(b.w)} rad/s`;
    $('iKE').textContent = b.type === 2 ? fmtN(b.kineticEnergy) + ' J' : '-'; $('iSleep').textContent = b.type === 0 ? 'n/a' : b.awake ? 'awake' : 'asleep ' + b.sleepTime.toFixed(1) + ' s';
    if (document.activeElement !== $('iMass')) $('iMass').value = b.type === 2 ? +b.mass.toFixed(3) : '';
    if (document.activeElement !== $('iInertia')) $('iInertia').value = b.type === 2 ? +b.I.toFixed(4) : '';
  }
  function select(b) { st.selected = b; renderInspector(true); if (b && !isPhone()) { /* keep the current tab; inspector updates in place */ } }

  // ---------------------------------------------------------------- picking
  function pick(px, py, preferDynamic) {
    const w = st.world, wx = cam.wx(px), wy = cam.wy(py), tol = 7 / cam.scale;
    let best = null, bd = Infinity;
    w.queryAABB(wx - tol, wy - tol, wx + tol, wy + tol, (sh) => {
      const b = sh.body; if (sh.isSensor && b.type === 0 && false) return true;
      const d = sh.distancePoint(b.xf, wx, wy); if (d > tol) return true;
      const score = d + (b.type === 2 ? -1e-3 : b.type === 1 ? 0 : 1e-3) + (preferDynamic && b.type !== 2 ? 1 : 0);
      if (score < bd) { bd = score; best = sh; }
      return true;
    });
    return best ? best.body : null;
  }
  function pickJoint(px, py) {
    let best = null, bd = 9;
    for (const j of st.world.joints) {
      if (j.type === 'mouse') continue;
      const a = j.anchorA(), b = j.anchorB(), ax = cam.sx(a.x), ay = cam.sy(a.y), bx = cam.sx(b.x), by = cam.sy(b.y);
      const ex = bx - ax, ey = by - ay, L = ex * ex + ey * ey; let t = L > 0 ? ((px - ax) * ex + (py - ay) * ey) / L : 0; t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - ax - t * ex, py - ay - t * ey); if (d < bd) { bd = d; best = j; }
    }
    return best;
  }

  // ---------------------------------------------------------------- creating things
  const MAT = { density: 1, friction: 0.6, restitution: 0.15 };
  function newBody(x, y, angle) { return st.world.createBody({ type: st.staticMode ? 'static' : 'dynamic', x, y, angle: angle || 0 }); }
  function added(b, what) { branch(); select(b); b.wake(); toast(`${what}${st.staticMode ? ' (static)' : ' - ' + b.mass.toFixed(2) + ' kg'}`); }
  function makeBox(x0, y0, x1, y1) {
    let hx = Math.abs(x1 - x0) / 2, hy = Math.abs(y1 - y0) / 2, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    if (hx < 0.06 && hy < 0.06) { hx = hy = 0.4; cx = x0; cy = y0; } else { hx = Math.max(hx, 0.05); hy = Math.max(hy, 0.05); }
    branch(); const b = newBody(cx, cy); b.attach(S.box(hx, hy), MAT); added(b, 'Box');
  }
  function makeCircle(cx, cy, x1, y1) {
    let r = Math.hypot(x1 - cx, y1 - cy); if (r < 0.06) r = 0.4;
    branch(); const b = newBody(cx, cy); b.attach(S.circle(r), Object.assign({}, MAT, { restitution: 0.35 })); added(b, 'Circle');
  }
  function makeCapsule(x0, y0, x1, y1) {
    let l = Math.hypot(x1 - x0, y1 - y0); if (l < 0.25) { x1 = x0 + 1.2; y1 = y0; l = 1.2; }
    const r = Math.max(0.08, Math.min(0.35, l * 0.18)), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, a = Math.atan2(y1 - y0, x1 - x0);
    branch(); const b = newBody(cx, cy, a); b.attach(S.capsule(-l / 2, 0, l / 2, 0, r), MAT); added(b, 'Capsule');
  }
  function makePolygon(pts, free) {
    let poly = free ? G.simplifyClosed(pts, Math.max(0.03, 5 / cam.scale)) : G.cleanPolygon(pts, 1e-9);
    if (poly.length < 3 || Math.abs(G.signedArea(poly)) < 0.01) { toast('That outline is too small or degenerate'); return; }
    let note = '';
    if (!G.isSimple(poly)) { poly = G.convexHull(poly); note = ' (self-intersecting: convex hull used)'; }
    const c = G.centroid(poly), local = poly.map((p) => ({ x: p.x - c.x, y: p.y - c.y }));
    const pieces = G.decompose(local, { maxVerts: 8 });
    if (!pieces.length) { toast('Could not build a polygon from that outline'); return; }
    branch(); const b = newBody(c.x, c.y);
    for (const pc of pieces) { try { b.attach(S.convex(pc), MAT); } catch (e) { /* skip a degenerate piece */ } }
    added(b, pieces.length > 1 ? `Concave polygon cut into ${pieces.length} convex pieces${note}` : 'Polygon' + note);
  }
  function addJoint(type, A, B, def) {
    branch();
    const j = st.world.createJoint(type, A, B, def);
    if (A) A.wake(); if (B) B.wake();
    return j;
  }
  function deleteBody(b) { if (!b || b === st.world.ground) return; branch(); st.world.destroyBody(b); if (st.selected === b) select(null); toast('Deleted'); }

  // ---------------------------------------------------------------- drag (mouse joint)
  function startDrag(b, wx, wy) {
    branch(); b.wake();
    const j = st.world.createJoint('mouse', st.world.ground, b, { target: { x: wx, y: wy }, maxForce: Math.max(400, 600 * b.mass), frequencyHz: 5, dampingRatio: 0.8 });
    st.drag = { joint: j, body: b };
    el.cv.classList.add('t-grab');
  }
  function clearDrag() { if (st.drag) { if (st.drag.joint && !st.drag.joint.detached) st.world.destroyJoint(st.drag.joint); st.drag = null; el.cv.classList.remove('t-grab'); } }

  // ---------------------------------------------------------------- pointer input
  function pos(e) { const r = el.cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  const TOOL_HINT = {
    drag: '<b>Drag</b> bodies to throw them; click to inspect. Drag empty space to pan, scroll to zoom.',
    box: '<b>Box</b>: drag from one corner to the opposite corner (a click makes a default box).', circle: '<b>Circle</b>: drag from the centre to set the radius.', capsule: '<b>Capsule</b>: drag along its axis.',
    poly: '<b>Polygon</b>: click the corners; double-click, Enter or a click on the first point closes it. Concave is fine.', free: '<b>Sketch</b>: draw any outline; it is simplified and cut into convex pieces.',
    pin: '<b>Pin</b>: click a body to pin it to the world at that point.', hinge: '<b>Hinge</b>: click body A at the hinge point, then body B (or empty space for the world).',
    spring: '<b>Spring</b>: drag from a body to another body or to empty space (the world).', motor: '<b>Motor</b>: click a body to hang it on a motorised hinge.', weld: '<b>Weld</b>: click body A at the weld point, then body B.',
    rope: '<b>Rope</b>: drag from a body to another body or the world; maximum-length joint.', delete: '<b>Delete</b>: click a body or a joint.',
  };
  function setTool(t) {
    if (st.draw || st.join) { st.draw = null; st.join = null; }
    st.polyPts = []; st.tool = t;
    for (const b of document.querySelectorAll('.tool[data-tool]')) { const on = b.dataset.tool === t; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    el.cv.classList.toggle('t-draw', t !== 'drag' && t !== 'delete'); el.cv.classList.toggle('t-hand', t === 'delete');
    hint(TOOL_HINT[t], 5000);
  }
  function jointAnchorBody(px, py) { const b = pick(px, py, true); return b && b.type !== undefined ? b : null; }

  el.cv.addEventListener('pointerdown', (e) => {
    el.cv.focus({ preventScroll: true }); el.cv.setPointerCapture(e.pointerId);
    const p = pos(e); st.pointers.set(e.pointerId, { x: p.x, y: p.y, t: e.pointerType });
    if (st.pointers.size === 2) { cancelAction(); const [a, b] = [...st.pointers.values()]; st.pan = { pinch: true, d0: Math.hypot(a.x - b.x, a.y - b.y), s0: cam.scale, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, cx0: cam.x, cy0: cam.y }; return; }
    if (st.pointers.size > 2) return;
    if (e.button === 1 || e.button === 2 || st.space) { st.pan = { sx: p.x, sy: p.y, cx0: cam.x, cy0: cam.y }; el.cv.style.cursor = 'grabbing'; return; }
    const wx = cam.wx(p.x), wy = cam.wy(p.y), t = st.tool;
    if (t === 'drag') {
      const b = pick(p.x, p.y, false);
      if (b) { select(b); if (b.type === 2) startDrag(b, wx, wy); else if (b.type === 1) { /* kinematic: select only */ } }
      else { select(null); st.pan = { sx: p.x, sy: p.y, cx0: cam.x, cy0: cam.y, tap: true }; }
    } else if (t === 'box' || t === 'circle' || t === 'capsule') st.draw = { t, x0: wx, y0: wy, x1: wx, y1: wy };
    else if (t === 'free') st.draw = { t, pts: [{ x: wx, y: wy }] };
    else if (t === 'poly') {
      const first = st.polyPts[0];
      if (first && st.polyPts.length >= 3 && Math.hypot(cam.sx(first.x) - p.x, cam.sy(first.y) - p.y) < 12) { const pts = st.polyPts.slice(); st.polyPts = []; makePolygon(pts, false); }
      else st.polyPts.push({ x: wx, y: wy });
    } else if (t === 'pin' || t === 'motor') {
      const b = pick(p.x, p.y, true);
      if (!b || b.type === 0) { toast('Click a movable body'); return; }
      if (t === 'pin') { addJoint('revolute', st.world.ground, b, { anchor: { x: wx, y: wy } }); toast('Pinned to the world'); }
      else { addJoint('revolute', st.world.ground, b, { anchor: { x: wx, y: wy }, enableMotor: true, motorSpeed: 3, maxMotorTorque: 80 * Math.max(1, b.mass) }); toast('Motor: 3 rad/s, torque limited'); }
    } else if (t === 'hinge' || t === 'weld') {
      if (!st.join) { const b = pick(p.x, p.y, true); st.join = { t, a: b && b.type !== 0 ? b : (b || null), x: wx, y: wy, cx: wx, cy: wy }; hint(t === 'hinge' ? 'Now click body B (or empty space for the world)' : 'Now click the second body', 4000); }
      else {
        const A = st.join.a || st.world.ground, B0 = pick(p.x, p.y, true), B = B0 || st.world.ground;
        if (A === B || (A.type === 0 && B.type === 0)) { toast('Pick two different bodies (one may be the world)'); st.join = null; return; }
        addJoint(st.join.t === 'hinge' ? 'revolute' : 'weld', A, B, { anchor: { x: st.join.x, y: st.join.y } }); toast(st.join.t === 'hinge' ? 'Hinged' : 'Welded'); st.join = null;
      }
    } else if (t === 'spring' || t === 'rope') { const b = pick(p.x, p.y, true); st.join = { t, drag: true, a: b || null, x: wx, y: wy, cx: wx, cy: wy }; }
    else if (t === 'delete') {
      const j = pickJoint(p.x, p.y), b = pick(p.x, p.y, false);
      if (j && (!b || Math.hypot(cam.sx(j.anchorB().x) - p.x, cam.sy(j.anchorB().y) - p.y) < 14)) { branch(); st.world.destroyJoint(j); toast('Joint deleted'); } else if (b) deleteBody(b); else if (j) { branch(); st.world.destroyJoint(j); toast('Joint deleted'); }
    }
  });
  el.cv.addEventListener('pointermove', (e) => {
    const p = pos(e); const ptr = st.pointers.get(e.pointerId); if (ptr) { ptr.x = p.x; ptr.y = p.y; }
    if (st.pan && st.pan.pinch && st.pointers.size >= 2) {
      const [a, b] = [...st.pointers.values()], d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      cam.scale = Math.max(4, Math.min(400, st.pan.s0 * d / st.pan.d0)); cam.x = st.pan.cx0 - (mx - st.pan.mx) / cam.scale; cam.y = st.pan.cy0 + (my - st.pan.my) / cam.scale; return;
    }
    if (st.pan && !st.pan.pinch) { cam.x = st.pan.cx0 - (p.x - st.pan.sx) / cam.scale; cam.y = st.pan.cy0 + (p.y - st.pan.sy) / cam.scale; if (Math.abs(p.x - st.pan.sx) + Math.abs(p.y - st.pan.sy) > 4) st.pan.tap = false; st.follow = null; return; }
    const wx = cam.wx(p.x), wy = cam.wy(p.y);
    if (st.drag) st.drag.joint.setTarget(wx, wy);
    if (st.draw) { if (st.draw.pts) { const l = st.draw.pts[st.draw.pts.length - 1]; if (Math.hypot(wx - l.x, wy - l.y) * cam.scale > 3) st.draw.pts.push({ x: wx, y: wy }); } else { st.draw.x1 = wx; st.draw.y1 = wy; } }
    if (st.join) { st.join.cx = wx; st.join.cy = wy; }
    st.hover = { x: p.x, y: p.y, wx, wy };
    if (st.tool === 'poly') st.hover.poly = true;
  });
  function pointerEnd(e) {
    const p = pos(e); st.pointers.delete(e.pointerId);
    if (st.pan) { if (st.pan.pinch) { if (st.pointers.size < 2) st.pan = null; } else { st.pan = null; el.cv.style.cursor = ''; } return; }
    const wx = cam.wx(p.x), wy = cam.wy(p.y);
    if (st.drag) clearDrag();
    if (st.draw) {
      const d = st.draw; st.draw = null;
      if (d.t === 'box') makeBox(d.x0, d.y0, wx, wy); else if (d.t === 'circle') makeCircle(d.x0, d.y0, wx, wy); else if (d.t === 'capsule') makeCapsule(d.x0, d.y0, wx, wy);
      else if (d.t === 'free') { if (d.pts.length > 3) makePolygon(d.pts, true); else toast('Draw a closed outline'); }
    }
    if (st.join && st.join.drag) {
      const j = st.join; st.join = null;
      const B0 = pick(p.x, p.y, true), A = j.a || st.world.ground, B = B0 || st.world.ground;
      if (A === B || (A.type === 0 && B.type === 0)) { toast('Drag from one body to another (or to the world)'); return; }
      const len = Math.hypot(wx - j.x, wy - j.y); if (len < 0.1) { toast('Drag a little further'); return; }
      if (j.t === 'spring') { addJoint('distance', A, B, { anchorA: { x: j.x, y: j.y }, anchorB: { x: wx, y: wy }, length: len, frequencyHz: 2, dampingRatio: 0.25 }); toast('Spring: 2 Hz, damping 0.25'); }
      else { addJoint('rope', A, B, { anchorA: { x: j.x, y: j.y }, anchorB: { x: wx, y: wy }, maxLength: len }); toast('Rope: maximum length ' + len.toFixed(2) + ' m'); }
    }
  }
  el.cv.addEventListener('pointerup', pointerEnd); el.cv.addEventListener('pointercancel', (e) => { st.pointers.delete(e.pointerId); cancelAction(); st.pan = null; });
  el.cv.addEventListener('pointerleave', () => { st.hover = null; });
  el.cv.addEventListener('dblclick', (e) => { if (st.tool === 'poly' && st.polyPts.length >= 3) { const pts = st.polyPts.slice(); st.polyPts = []; makePolygon(pts, false); } e.preventDefault(); });
  el.cv.addEventListener('contextmenu', (e) => e.preventDefault());
  el.cv.addEventListener('wheel', (e) => { e.preventDefault(); const p = pos(e); cam.zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015)); st.follow = null; }, { passive: false });
  function cancelAction() { clearDrag(); st.draw = null; st.join = null; }

  // ---------------------------------------------------------------- preview overlay
  function previewer() {
    return (ctx, r) => {
      const col = r.colors; ctx.save(); ctx.strokeStyle = col.accent; ctx.fillStyle = col.accent; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
      const d = st.draw;
      if (d && d.t === 'box') { const x = cam.sx(Math.min(d.x0, d.x1)), y = cam.sy(Math.max(d.y0, d.y1)); ctx.strokeRect(x, y, Math.abs(d.x1 - d.x0) * cam.scale, Math.abs(d.y1 - d.y0) * cam.scale); }
      else if (d && d.t === 'circle') { ctx.beginPath(); ctx.arc(cam.sx(d.x0), cam.sy(d.y0), Math.hypot(d.x1 - d.x0, d.y1 - d.y0) * cam.scale, 0, Math.PI * 2); ctx.moveTo(cam.sx(d.x0), cam.sy(d.y0)); ctx.lineTo(cam.sx(d.x1), cam.sy(d.y1)); ctx.stroke(); }
      else if (d && d.t === 'capsule') { ctx.beginPath(); ctx.moveTo(cam.sx(d.x0), cam.sy(d.y0)); ctx.lineTo(cam.sx(d.x1), cam.sy(d.y1)); ctx.stroke(); }
      else if (d && d.t === 'free') { ctx.setLineDash([]); ctx.beginPath(); d.pts.forEach((q, i) => { if (i) ctx.lineTo(cam.sx(q.x), cam.sy(q.y)); else ctx.moveTo(cam.sx(q.x), cam.sy(q.y)); }); ctx.stroke(); }
      if (st.polyPts.length) {
        ctx.setLineDash([]); ctx.beginPath(); st.polyPts.forEach((q, i) => { if (i) ctx.lineTo(cam.sx(q.x), cam.sy(q.y)); else ctx.moveTo(cam.sx(q.x), cam.sy(q.y)); });
        if (st.hover) ctx.lineTo(st.hover.x, st.hover.y); ctx.stroke();
        for (const q of st.polyPts) { ctx.beginPath(); ctx.arc(cam.sx(q.x), cam.sy(q.y), 4, 0, Math.PI * 2); ctx.fill(); }
        if (st.polyPts.length >= 3) { ctx.beginPath(); ctx.arc(cam.sx(st.polyPts[0].x), cam.sy(st.polyPts[0].y), 10, 0, Math.PI * 2); ctx.stroke(); }
      }
      const j = st.join;
      if (j) { ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(cam.sx(j.x), cam.sy(j.y)); ctx.lineTo(cam.sx(j.cx), cam.sy(j.cy)); ctx.stroke(); ctx.beginPath(); ctx.arc(cam.sx(j.x), cam.sy(j.y), 5, 0, Math.PI * 2); ctx.fill(); }
      ctx.restore();
    };
  }
  const preview = previewer();

  // ---------------------------------------------------------------- keyboard
  window.addEventListener('keydown', (e) => {
    if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.key !== 'Escape') return;
    const k = e.key, lk = k.toLowerCase();
    if (!$('help').hidden) { if (k === 'Escape' || k === '?') $('help').hidden = true; return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (k === 'ArrowLeft' || lk === 'a') { st.input.left = true; st.input.any = true; if (lk !== 'a') e.preventDefault(); }
    if (k === 'ArrowRight' || lk === 'd') { st.input.right = true; st.input.any = true; }
    if (k === 'ArrowUp' || lk === 'w') st.input.up = true;
    if (k === 'ArrowDown') st.input.down = true;
    if (k === ' ') { e.preventDefault(); st.space = true; if (!e.repeat) setPlaying(!st.playing); }
    else if (k === '.') { setPlaying(false); stepOnce(); updateTimeline(); }
    else if (lk === 'r') { if (!e.repeat) startRewind(); }
    else if (k === 'Backspace') { e.preventDefault(); loadScene(st.sceneId, { keepParams: true }); }
    else if (k === '[') nextScene(-1); else if (k === ']') nextScene(1);
    else if (k === '?') $('help').hidden = false;
    else if (k === 'Escape') { cancelAction(); st.polyPts = []; select(null); }
    else if (k === 'Enter' && st.tool === 'poly' && st.polyPts.length >= 3) { const pts = st.polyPts.slice(); st.polyPts = []; makePolygon(pts, false); }
    else if (k === 'Delete') { if (st.selected) deleteBody(st.selected); }
    else if (lk === 'v') setTool('drag'); else if (lk === 'b') setTool('box'); else if (lk === 'c') setTool('circle'); else if (lk === 'k') setTool('capsule'); else if (lk === 'p') setTool('poly'); else if (lk === 'f') setTool('free');
    else if (k >= '1' && k <= '7') setTool(['pin', 'hinge', 'spring', 'motor', 'weld', 'rope', 'delete'][+k - 1]);
    else if (lk === 's') toggleStatic();
    else if (lk === 'g') { const any = OVERLAYS.some((o) => renderer.overlays[o.k] && o.k !== 'joints'); for (const o of OVERLAYS) toggleOverlay(o.k, any ? (o.k === 'joints') : true); }
    else if (lk === 't') toggleOverlay('contacts'); else if (lk === 'i') toggleOverlay('islands'); else if (k === '0') { fitView(); st.follow = st.scene.follow || null; }
    else if (lk === 'h') toggleOverlay('tree');
    else if (lk === 'l') setTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light', true);
  });
  window.addEventListener('keyup', (e) => {
    const lk = e.key.toLowerCase();
    if (e.key === 'ArrowLeft' || lk === 'a') st.input.left = false; if (e.key === 'ArrowRight' || lk === 'd') st.input.right = false; if (e.key === 'ArrowUp' || lk === 'w') st.input.up = false; if (e.key === 'ArrowDown') st.input.down = false;
    st.input.any = st.input.left || st.input.right;
    if (e.key === ' ') st.space = false;
    if (lk === 'r') stopRewind();
  });
  window.addEventListener('blur', () => { st.input.left = st.input.right = st.input.up = st.input.down = st.input.any = false; stopRewind(); });
  function nextScene(d) { const i = Sc.list.findIndex((s) => s.id === st.sceneId); loadScene(Sc.list[(i + d + Sc.list.length) % Sc.list.length].id); }
  function toggleStatic() { st.staticMode = !st.staticMode; const b = $('staticBtn'); b.setAttribute('aria-pressed', st.staticMode); toast(st.staticMode ? 'New shapes will be static' : 'New shapes will be dynamic'); }

  // ---------------------------------------------------------------- UI wiring
  function setSheet(mode) { const p = $('panel'); p.classList.toggle('collapsed', mode === 'collapsed'); p.classList.toggle('tall', mode === 'tall'); if (isPhone()) { fitSoon(); } }
  function fitSoon() { setTimeout(() => renderer.resize(), 280); }
  function setTab(t) {
    for (const b of document.querySelectorAll('#tabs button')) { const on = b.dataset.tab === t; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); }
    for (const p of document.querySelectorAll('.pane')) p.classList.toggle('on', p.id === 'pane-' + t);
    if (t === 'debug') drawConvergence();
    if (isPhone() && $('panel').classList.contains('collapsed')) setSheet('normal');
  }
  for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => setTab(b.dataset.tab));
  for (const b of document.querySelectorAll('.tool[data-tool]')) b.addEventListener('click', () => setTool(b.dataset.tool));
  $('staticBtn').addEventListener('click', toggleStatic);
  $('btnPlay').addEventListener('click', () => setPlaying(!st.playing));
  $('btnStep').addEventListener('click', () => { setPlaying(false); stepOnce(); updateTimeline(); });
  $('btnReset').addEventListener('click', () => loadScene(st.sceneId, { keepParams: true }));
  $('speed').addEventListener('change', (e) => { st.speed = +e.target.value; toast(st.speed === 1 ? 'Real time' : 'Slow motion: ' + (st.speed >= 0.1 ? '1/' + Math.round(1 / st.speed) : '1/' + Math.round(1 / st.speed)) + ' speed'); });
  $('prevScene').addEventListener('click', () => nextScene(-1)); $('nextScene').addEventListener('click', () => nextScene(1));
  $('sceneBtn').addEventListener('click', () => { setTab('scenes'); if (isPhone()) setSheet('tall'); });
  $('btnRew').addEventListener('pointerdown', (e) => { e.preventDefault(); startRewind(); }); window.addEventListener('pointerup', () => stopRewind());
  $('brand').addEventListener('click', (e) => { e.preventDefault(); fitView(); });
  $('tlRange').addEventListener('input', (e) => { st.playing = false; updatePlayBtn(); rewindTo(+e.target.value); });
  $('tlLive').addEventListener('click', () => { rewindTo(st.hist.length - 1); st.histIndex = null; updateTimeline(); });
  $('themeBtn').addEventListener('click', () => setTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light', true));
  $('helpBtn').addEventListener('click', () => { $('help').hidden = false; }); $('helpClose').addEventListener('click', () => { $('help').hidden = true; });
  $('help').addEventListener('pointerdown', (e) => { if (e.target === $('help')) $('help').hidden = true; });
  $('graphToggle').addEventListener('click', () => { $('graphCard').classList.toggle('collapsed'); });
  $('sheetHandle').addEventListener('click', () => { const p = $('panel'); if (p.classList.contains('collapsed')) setSheet('normal'); else if (p.classList.contains('tall')) setSheet('collapsed'); else setSheet('tall'); });
  function setTheme(t, persist) { document.documentElement.setAttribute('data-theme', t); if (persist) store.set('impulse.theme', t); renderer.readTheme(); document.querySelector('meta[name=theme-color]').setAttribute('content', t === 'light' ? '#e6ebf0' : '#0d1217'); }
  (function initTheme() { const s = store.get('impulse.theme'); setTheme(s || (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')); })();
  function placeGraph() { const card = $('graphCard'), phone = isPhone(); const home = phone ? $('graphHome') : $('view'); if (card.parentNode !== home) { home.appendChild(card); } }
  window.matchMedia('(max-width: 760px)').addEventListener('change', () => { placeGraph(); fitSoon(); setTimeout(fitView, 300); });
  window.addEventListener('resize', () => { renderer.resize(); });

  // ---------------------------------------------------------------- the loop
  let frameCount = 0, lastStats = 0;
  function frame(ts) {
    requestAnimationFrame(frame);
    const dtReal = Math.min(0.1, Math.max(0.0005, (ts - (st.lastTs || ts)) / 1000)); st.lastTs = ts;
    st.fps += (1 / dtReal - st.fps) * 0.08;
    const w = st.world;
    if (st.rewinding) { if (st.histIndex === null) st.histIndex = st.hist.length - 1; if (st.histIndex > 0) { rewindTo(st.histIndex - Math.max(1, Math.round(dtReal / DT * st.speed))); } else if (!st.rewindNote) { st.rewindNote = true; toast('That is as far back as the buffer goes (10 s)'); } }
    else { st.rewindNote = false; }
    let nsteps = 0;
    if (st.playing && !st.rewinding) {
      st.acc += dtReal * st.speed;
      while (st.acc >= DT && nsteps < 4) { stepOnce(); st.acc -= DT; nsteps++; }
      if (st.acc > DT * 3) st.acc = 0;
      if (nsteps) frameCount++;
    }
    if (st.follow && st.follow.inWorld) { const tx = st.follow.cx + (st.scene.followLead || 0) * 0.3, ty = Math.max(st.follow.cy, 2) + 0.5; cam.x += (tx - cam.x) * 0.08; cam.y += (ty - cam.y) * 0.05; }
    renderer.draw(w, { selected: st.selected, decor: st.scene.decor, preview, noLabels: false });
    st.frame++;
    if (st.frame % 3 === 0) { Gr.drawStrips(st.series, { E: $('gcE'), P: $('gcP'), L: $('gcL'), gE: $('gE'), gP: $('gP'), gL: $('gL') }); }
    if (st.frame % 8 === 0) { renderInspector(false); updateTimeline(); }
    if (ts - lastStats > 250) {
      lastStats = ts;
      $('hBodies').textContent = w.bodies.filter((b) => b.shapes.length).length + ' bodies'; $('hStep').textContent = w.stats.stepMs.toFixed(1) + ' ms';
      $('hFps').textContent = Math.round(Math.min(st.fps, 240)) + ' fps'; $('hStep').classList.toggle('warn', w.stats.stepMs > 10);
      if ($('pane-debug').classList.contains('on')) updateStats();
    }
  }

  // ---------------------------------------------------------------- start
  buildSceneGrid(); buildDebugUI(); placeGraph(); setTool('drag'); hint('', 0);
  const start = (location.hash || '').slice(1);
  loadScene(Sc.byId[start] ? start : 'pyramid', { noHash: !Sc.byId[start] });
  if (isPhone()) { setSheet('collapsed'); setTimeout(fitView, 340); }
  fitView();
  requestAnimationFrame(frame);

  // a small handle for the verification scripts
  root.ImpulseApp = { st, loadScene, setTool, toggleOverlay, setTab, stepOnce, rewindTo, setPlaying, pick, select, cam, renderer, runConvergence, fitView, setTheme, OVERLAYS, setSheet, DT };
})(typeof self !== 'undefined' ? self : this);
