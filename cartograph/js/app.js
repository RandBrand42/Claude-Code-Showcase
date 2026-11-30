/* CARTOGRAPH - app.js : the interface. Builds the city in a Web Worker (main-thread fallback), then wires the map, the tools,
 * the routing panels, the live simulation loop and the keyboard. All data is generated; nothing leaves the page. */
(function () {
  'use strict';
  const Cg = window.Cg, U = Cg.util, Graph = Cg.graph, CH = Cg.ch, Sim = Cg.sim, Iso = Cg.isochrone, Dir = Cg.directions, Routes = Cg.routes, CityGen = Cg.citygen;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const SEED = 11;
  const CLASS_NAME = ['expressway', 'arterial', 'collector', 'street', 'local street', 'ramp'];
  const SPEEDS = [1, 5, 15, 60, 240];
  const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } } };

  const S = {
    cam: { cx: 3100, cy: 2000, s: 0.15 }, theme: 'dark', layers: { traffic: true, buildings: true, labels: true, cars: true, iso: true }, dirty: true, tool: 'route',
    A: null, B: null, route: null, search: null, iso: null, sim: null, hoverEdge: null, hoverStep: null, labelPts: null, insetLeft: 0, insetBottom: 0, minS: 0.05,
    speedIdx: 2, paused: false, incType: 'closed', wVer: 0, cchVer: -1, bench: null, searchKind: 'dijkstra', engineNote: '', anim: null, buildMode: 'worker', lastCustMs: 0,
    visibleClass: (c) => (c === 4 ? S.cam.s > 0.085 : c === 3 ? S.cam.s > 0.05 : c === 5 ? S.cam.s > 0.06 : true),
  };
  let city = null, g = null, ch = null, cch = null, terrain = null, renderer = null, sim = null, Wbuf = null, acc = 0, lastT = 0, lastWSim = 0, lastWReal = 0, lastRouteRefresh = 0, lastUi = 0, isoWater = null;

  // ------------------------------------------------------------------ theme and small UI helpers
  (function theme() {
    const saved = store.get('cartograph-theme');
    S.theme = saved === 'light' || saved === 'dark' ? saved : (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    document.documentElement.dataset.theme = S.theme;
    const mq = window.matchMedia && matchMedia('(prefers-color-scheme: light)');
    if (mq && mq.addEventListener) mq.addEventListener('change', (e) => { if (!store.get('cartograph-theme')) setTheme(e.matches ? 'light' : 'dark', false); });
  })();
  function setTheme(t, save) {
    S.theme = t; document.documentElement.dataset.theme = t; if (save !== false) store.set('cartograph-theme', t); S.dirty = true;
    const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = t === 'light' ? '#e9edf2' : '#0e1520';
    drawDemand();
  }
  let toastTimer = 0;
  function toast(msg, ms) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), ms || 3400); }
  const clockStr = (t) => { const m = Math.floor(t / 60) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
  function period(h) { return h < 5 ? 'night' : h < 7 ? 'early morning' : h < 10 ? 'morning rush' : h < 16 ? 'daytime' : h < 19 ? 'evening rush' : h < 23 ? 'evening' : 'night'; }
  const isPhone = () => window.matchMedia('(max-width: 760px)').matches;

  // ------------------------------------------------------------------ build (worker with main-thread fallback)
  function setSplash(msg, f) { $('splashMsg').textContent = msg; $('splashBar').style.width = Math.round(f * 100) + '%'; }
  function startBuild() {
    setSplash('Starting', 0.02);
    let worker = null, settled = false;
    const fallback = (why) => {
      if (settled) return; settled = true; S.buildMode = 'main thread'; if (worker) { try { worker.terminate(); } catch (e) { /* ignore */ } }
      setSplash('Building on the main thread (' + why + ')', 0.1);
      setTimeout(() => { const r = Cg.build.run(SEED, {}, (m, f) => setSplash(m, f)); ready(r); }, 80);
    };
    try {
      if (/[?&]noworker/.test(location.search)) throw new Error('worker disabled by ?noworker');
      worker = new Worker('js/worker.js');
      worker.onmessage = (ev) => {
        const d = ev.data;
        if (d.type === 'progress') setSplash(d.msg, d.f);
        else if (d.type === 'done') { settled = true; worker.terminate(); ready(d.result); }
        else if (d.type === 'error') fallback('worker error');
      };
      worker.onerror = () => fallback('workers unavailable here');
      worker.postMessage({ cmd: 'build', seed: SEED, opts: {} });
      setTimeout(() => { if (!settled && $('splashBar').style.width === '2%') fallback('worker did not start'); }, 6000);
    } catch (e) { fallback('workers unavailable'); }
  }

  function ready(r) {
    city = r.city; ch = r.ch; cch = r.cch; S.timings = r.timings;
    g = Graph.build(city); Wbuf = new Float64Array(city.m); S.hs = Graph.minRate(g, g.w);
    terrain = CityGen.makeTerrain(city.seed, city.w, city.h);
    const rp = terrain.riverX, ry = terrain.yHead * 0.42, a = Math.atan2(24, rp(ry + 12) - rp(ry - 12));
    S.labelPts = { bay: [terrain.xb, terrain.yHead + 330], river: [rp(ry), ry, a > Math.PI / 2 ? a - Math.PI : a < -Math.PI / 2 ? a + Math.PI : a] };
    $('cityName').textContent = city.cityName;
    document.title = 'CARTOGRAPH - ' + city.cityName;
    ensureCustomised();
    renderer = Cg.render.create($('map'), S); renderer.setCity(city, g);
    initInput(); wire(); initSheet();
    layout(); renderer.resize(); fitCity(false);
    makeSim(7.75); $('map').classList.add('t-pick');
    $('splash').classList.add('gone'); setTimeout(() => ($('splash').hidden = true), 600);
    buildChips();
    updateClock(); updateTraffic(true); updateChInfo(); drawDemand(); updateEngineChip();
    requestAnimationFrame(frame);
    if (!/[?&]quiet/.test(location.search)) demoRoute(true);
    window.Cartograph = api;
  }

  // ------------------------------------------------------------------ routing plumbing
  function ensureCustomised() {
    if (cch && S.cchVer !== S.wVer) { S.lastCustMs = CH.customise(cch, g, g.w); S.cchVer = S.wVer; S.custAt = sim ? sim.t : 7.75 * 3600; }
  }
  function pickEngine() { const v = $('engineSel').value; return v === 'auto' ? (cch ? 'ch' : 'astar') : v; }
  function runEngine(kind, s, t, trace) {
    if (kind === 'dijkstra') return Graph.dijkstra(g, s, t, g.w, { trace });
    if (kind === 'astar') return Graph.astar(g, s, t, g.w, { hs: S.hs, heuristic: $('heurSel').value, trace });
    ensureCustomised(); return CH.queryCCH(cch, s, t, null, { trace });
  }
  const routeFn = (s, t) => { const r = cch ? (ensureCustomised(), CH.queryCCH(cch, s, t)) : Graph.astar(g, s, t, g.w, { hs: S.hs, heuristic: 'euclid' }); return r.cost === Infinity ? null : r.edges; };
  function updateEngineChip() {
    const el = $('engineChip'), kind = pickEngine(), name = kind === 'ch' ? 'customised contraction hierarchy' : kind === 'astar' ? 'A*' : 'Dijkstra';
    let note;
    if (!cch && $('engineSel').value !== 'dijkstra') note = '<b>A*</b> fallback: the hierarchy is not available yet';
    else if ($('engineSel').value === 'auto' || kind === 'ch') note = '<b>' + name + '</b> on live weights from ' + clockStr(S.custAt || 0) + ' (re-customised in ' + S.lastCustMs.toFixed(1) + ' ms)';
    else note = '<b>' + name + '</b> on live weights (' + (kind === 'astar' ? 'chosen by you' : 'baseline') + ')';
    el.innerHTML = note; el.classList.toggle('warn', !cch);
  }

  const nodeLabel = (v) => { const e0 = g.outEdge[g.outStart[v]], nm = city.names[city.ename[e0]]; return nm || 'Node ' + v; };
  function setPoint(which, v) {
    S[which] = v; $(which.toLowerCase() + 'Txt').textContent = v == null ? (which === 'A' ? 'Click the map to set the start' : 'then the destination') : nodeLabel(v);
    $(which.toLowerCase() + 'Txt').classList.toggle('set', v != null); $(which.toLowerCase() + 'Clr').hidden = v == null; S.dirty = true;
  }

  function computeRoute(opt) {
    opt = opt || {};
    if (S.A == null || S.B == null || S.A === S.B) { S.route = null; renderRoute(); return; }
    const kind = pickEngine(), t0 = performance.now(), best = runEngine(kind, S.A, S.B, false);
    if (!isFinite(best.cost)) { S.route = null; renderRoute(); toast('No route between those points'); return; }
    const alts = Routes.alternatives(g, S.A, S.B, g.w, best.edges, { count: 2 });
    const opts = [{ edges: best.edges, cost: best.cost, dist: Routes.routeLen(g, best.edges) }].concat(alts.map((a) => ({ edges: a.edges, cost: a.cost, dist: a.dist })));
    opts.forEach((o) => { o.ff = Routes.routeCost(o.edges, g.ff); });
    const prevSel = S.route && opt.keepSel ? S.route.sel : 0;
    S.route = { options: opts, sel: Math.min(prevSel, opts.length - 1), kind, ms: performance.now() - t0, dir: null };
    S.route.dir = Dir.directions(g, opts[S.route.sel].edges, g.w);
    renderRoute(); updateEngineChip(); S.dirty = true;
    if (opt.bench) { runBench(); if (opt.play) playSearch(S.searchKind); }
  }

  function selectOption(i) {
    if (!S.route || i === S.route.sel || i >= S.route.options.length) return;
    S.route.sel = i; S.route.dir = Dir.directions(g, S.route.options[i].edges, g.w); renderRoute(); S.dirty = true;
  }

  // ------------------------------------------------------------------ benchmark and search animation
  function runBench() {
    if (S.A == null || S.B == null) return;
    ensureCustomised();
    const rows = [], reps = 24, A = S.A, B = S.B, heur = $('heurSel').value;
    const defs = [
      ['dijkstra', 'Dijkstra', 'baseline', () => Graph.dijkstra(g, A, B, g.w, { trace: true }), () => Graph.dijkstra(g, A, B, g.w)],
      ['astar', 'A*', heur === 'haversine' ? 'haversine heuristic' : 'euclidean heuristic', () => Graph.astar(g, A, B, g.w, { hs: S.hs, heuristic: heur, trace: true }), () => Graph.astar(g, A, B, g.w, { hs: S.hs, heuristic: heur })],
      ['ch', 'Contraction hierarchy', 'customised, bidirectional upward', () => CH.queryCCH(cch, A, B, null, { trace: true }), () => CH.queryCCH(cch, A, B)],
    ];
    for (const [id, name, sub, first, again] of defs) {
      if (id === 'ch' && !cch) continue;
      const r = first(); const t0 = performance.now(); for (let i = 0; i < reps; i++) again(); const ms = (performance.now() - t0) / reps;
      rows.push({ id, name, sub, settled: r.settled, ms, cost: r.cost, trace: id === 'ch' ? { f: r.traceF, b: r.traceB } : r.trace, len: r.edges.length });
    }
    S.bench = { rows, A, B }; renderCompare(); $('replayBtn').disabled = false;
  }
  function playSearch(kind) {
    if (!S.bench) return; const row = S.bench.rows.find((r) => r.id === kind) || S.bench.rows[0]; if (!row) return;
    S.searchKind = row.id;
    S.search = row.id === 'ch' ? { kind: 'ch', f: row.trace.f, b: row.trace.b, t0: performance.now(), dur: 1500, name: row.name } : { kind: 'tree', order: row.trace, t0: performance.now(), dur: row.id === 'astar' ? 2000 : 2600, name: row.name };
    $('hideSearchBtn').disabled = false; S.dirty = true; renderCompare();
  }
  S.onSearchDone = (gone) => { if (gone) { $('hideSearchBtn').disabled = true; renderCompare(); } };
  function hideSearch() { S.search = null; $('hideSearchBtn').disabled = true; S.dirty = true; renderCompare(); }

  // ------------------------------------------------------------------ isochrones
  const MODES = { drive: { label: 'driving', speed: 0 }, bike: { label: 'cycling at 15 km/h', speed: 15 / 3.6 }, walk: { label: 'walking at 5 km/h', speed: 5 / 3.6 } };
  function modeWeights(mode, live) {
    if (mode === 'drive') return live ? g.w : g.ff;
    const v = MODES[mode].speed, w = new Float64Array(city.m);
    for (let e = 0; e < city.m; e++) w[e] = city.cls[e] === 0 || city.cls[e] === 5 ? Infinity : city.len[e] / v;   // expressways and ramps are closed to bikes and walkers
    return w;
  }
  function computeIso(node) {
    const mode = $('isoMode').value, live = $('isoLive').checked && mode === 'drive';
    S.iso = Iso.isochrone(g, node, modeWeights(mode, live), { cell: mode === 'walk' ? 12 : 24, walk: 1.4, maxWalk: 120, isWater: terrain.isWater }); S.iso.live = live; S.iso.mode = mode; S.iso.at = sim ? sim.t : 0;
    S.layers.iso = true; renderIso(); S.dirty = true;
  }

  // ------------------------------------------------------------------ simulation
  function makeSim(hour) {
    const keep = sim ? sim.incidents.map((i) => ({ edge: i.edge, type: i.type })) : [];
    sim = Sim.create(city, g, { seed: 5, cars: 3500, startHour: hour, route: routeFn }); S.sim = sim; acc = 0;
    for (const i of keep) sim.addIncident(i.edge, i.type);
    refreshWeights(true);
  }
  function refreshWeights(force) {
    sim.weights(Wbuf); g.w.set(Wbuf); S.hs = Graph.minRate(g, g.w); S.wVer++; ensureCustomised(); lastWSim = sim.t; lastWReal = performance.now(); updateEngineChip();
    if (S.route && performance.now() - lastRouteRefresh > 1500) { lastRouteRefresh = performance.now(); computeRoute({ keepSel: true }); }
    void force;
  }
  function stepSim(dtReal) {
    const dt = sim.dt; acc += dtReal * SPEEDS[S.speedIdx]; let n = 0; const t0 = performance.now();
    while (acc >= dt && n < 80 && performance.now() - t0 < 9) { sim.step(); acc -= dt; n++; }
    if (acc > dt * 6) acc = dt * 6;
    if (sim.t - lastWSim >= 20 && performance.now() - lastWReal > 250) refreshWeights();
  }
  function afterIncident(msg) {
    sim.weights(Wbuf); g.w.set(Wbuf); S.hs = Graph.minRate(g, g.w); S.wVer++; ensureCustomised(); lastWSim = sim.t; lastWReal = performance.now();
    const n = sim.rerouteAffected(); updateEngineChip();
    if (S.route) computeRoute({ keepSel: true });
    renderIncidents(); S.dirty = true;
    toast(msg + (n ? ' ' + n + ' cars re-routed.' : '') + ' Hierarchy re-customised in ' + S.lastCustMs.toFixed(1) + ' ms.');
  }

  // ------------------------------------------------------------------ camera
  function layout() {
    const phone = isPhone(), panel = $('panel');
    S.insetLeft = phone ? 0 : 372 + 12; S.insetRight = 56; S.insetBottom = phone ? panel.getBoundingClientRect().height : 0;
  }
  function fitCity(animate) { layout(); renderer.fit(animate); }
  S.flyTo = (cx, cy, s, animate) => {
    if (!animate) { S.cam.cx = cx; S.cam.cy = cy; S.cam.s = s; S.anim = null; S.dirty = true; if (!S.fitDone) { S.minS = s * 0.75; S.fitDone = true; } return; }
    S.anim = { from: { cx: S.cam.cx, cy: S.cam.cy, s: S.cam.s }, to: { cx, cy, s }, t0: performance.now(), dur: 650 };
  };
  function animateCamera(now) {
    const a = S.anim; if (!a) return; const p = Math.min(1, (now - a.t0) / a.dur), e = 1 - Math.pow(1 - p, 3);
    S.cam.cx = a.from.cx + (a.to.cx - a.from.cx) * e; S.cam.cy = a.from.cy + (a.to.cy - a.from.cy) * e; S.cam.s = Math.exp(Math.log(a.from.s) + (Math.log(a.to.s) - Math.log(a.from.s)) * e);
    S.dirty = true; if (p >= 1) S.anim = null;
  }
  function zoomAt(px, py, factor) {
    const cam = S.cam, s2 = Math.min(5, Math.max(S.minS, cam.s * factor)), k = s2 / cam.s, { W, H } = renderer.size();
    const wx = (px - W / 2) / cam.s + cam.cx, wy = (py - H / 2) / cam.s + cam.cy;
    cam.s = s2; cam.cx = wx - (px - W / 2) / s2; cam.cy = wy - (py - H / 2) / s2; S.anim = null; S.dirty = true; void k;
  }
  function flyToWorld(x, y, s) { const { W, H } = renderer.size(); const vx = (S.insetLeft - S.insetRight) / 2, vy = S.insetBottom / 2; S.flyTo(x - vx / s, y + vy / s, s, true); void W; void H; }
  function fitRoute() {
    if (!S.route) return; const edges = S.route.options[S.route.sel].edges; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const e of edges) for (const v of [g.from[e], g.to[e]]) { x0 = Math.min(x0, city.x[v]); x1 = Math.max(x1, city.x[v]); y0 = Math.min(y0, city.y[v]); y1 = Math.max(y1, city.y[v]); }
    const { W, H } = renderer.size(), availW = W - S.insetLeft - S.insetRight - (isPhone() ? 40 : 90), availH = H - S.insetBottom - 100, s = Math.min(1.4, Math.max(S.minS, Math.min(availW / Math.max(300, x1 - x0), availH / Math.max(300, y1 - y0))));
    flyToWorld((x0 + x1) / 2, (y0 + y1) / 2, s);
  }

  // ------------------------------------------------------------------ panels: route
  const ICON = {
    straight: 'M12 20V5M6 11l6-6 6 6', right: 'M6 20v-9a4 4 0 0 1 4-4h9M15 3l4 4-4 4', slight: 'M8 20c0-7 3-10 9-13M12 6.5l5.5.2-.9 5.4', sharp: 'M6 5h8a4 4 0 0 1 4 4v10M14 15l4 4 4-4',
    uturn: 'M7 20V9a4 4 0 0 1 8 0v8M11 13l4 4 4-4', ramp: 'M6 20c0-6 4-8 8-8h5M15 8l4 4-4 4', arrive: 'M6 21V4l12 4-12 5', depart: 'M12 20V5M6 11l6-6 6 6', bridge: 'M3 16h18M5 16v-5a7 7 0 0 1 14 0v5M12 4v12',
  };
  function stepIcon(st) {
    let k = st.kind; if (k === 'continue') k = st.text.startsWith('Cross') ? 'bridge' : 'straight'; if (k === 'turn') k = 'right';
    const flip = (st.kind === 'turn' || st.kind === 'slight' || st.kind === 'sharp') && st.delta < 0;
    return '<svg viewBox="0 0 24 24" aria-hidden="true"' + (flip ? ' style="transform:scaleX(-1)"' : '') + '><path d="' + (ICON[k] || ICON.straight) + '"/></svg>';
  }
  function renderRoute() {
    const R = S.route; $('routeOut').hidden = !R; $('routeHint').hidden = !!R; if (!R) { $('replayBtn').disabled = !S.bench; return; }
    const arr = R.options, now = sim ? sim.t : 0;
    $('alts').innerHTML = arr.map((o, i) => '<button type="button" class="alt' + (i === R.sel ? ' on' : '') + '" data-alt="' + i + '" role="radio" aria-checked="' + (i === R.sel) + '"><em>' + (i === 0 ? 'Fastest' : 'Option ' + (i + 1)) + '</em><b>' + Dir.fmtTime(o.cost) + '</b><span>' + Dir.fmtDist(o.dist) + (i ? ' · +' + Math.max(0, Math.round((o.cost - arr[0].cost) / 60)) + ' min' : '') + '</span></button>').join('');
    const o = arr[R.sel], d = R.dir, delay = o.cost - o.ff;
    $('sum').innerHTML = '<div><b>' + Dir.fmtTime(o.cost) + '</b><span>drive time</span></div><div><b>' + Dir.fmtDist(o.dist) + '</b><span>distance</span></div><div><b>' + clockStr(now + o.cost) + '</b><span>arrive</span></div>'
      + '<div style="grid-column:1/-1;font-size:12px" class="delay' + (delay < 30 ? ' ok' : '') + '">' + (delay < 30 ? 'No traffic delay on this route' : '+' + Dir.fmtTime(delay) + ' because of traffic (free flow ' + Dir.fmtTime(o.ff) + ')') + ' · found by ' + (R.kind === 'ch' ? 'CH' : R.kind === 'astar' ? 'A*' : 'Dijkstra') + ' in ' + R.ms.toFixed(1) + ' ms</div>';
    $('steps').innerHTML = d.steps.map((st, i) => '<li tabindex="0" data-step="' + i + '">' + stepIcon(st) + '<div class="t"><b>' + esc(st.text) + '</b>' + (st.kind !== 'arrive' ? '<span>' + Dir.fmtTime(st.time) + '</span>' : '') + '</div>' + (st.kind !== 'arrive' ? '<div class="d">' + Dir.fmtDist(st.dist) + '</div>' : '') + '</li>').join('');
  }

  function renderCompare() {
    const B = S.bench, out = $('cmpOut'); if (!B) { out.innerHTML = '<p class="hint">Set a route first: the same query is then run by all three algorithms on the same live weights.</p>'; return; }
    const maxS = Math.max(...B.rows.map((r) => r.settled)), maxM = Math.max(...B.rows.map((r) => r.ms));
    const dj = B.rows[0], chr = B.rows.find((r) => r.id === 'ch');
    const same = B.rows.every((r) => Math.abs(r.cost - dj.cost) < 1e-6 * Math.max(1, dj.cost));
    out.innerHTML = '<table class="cmp"><thead><tr><th>Algorithm</th><th class="num">Settled</th><th class="num">ms</th></tr></thead><tbody>'
      + B.rows.map((r) => '<tr data-alg="' + r.id + '" tabindex="0" class="' + (S.search && S.searchKind === r.id ? 'sel' : '') + '"><td class="nm">' + r.name + '<small>' + r.sub + '</small><span class="bar"><i style="width:' + Math.max(2, (r.settled / maxS) * 100).toFixed(1) + '%"></i></span></td><td class="num">' + r.settled + '</td><td class="num">' + (r.ms < 0.01 ? '<0.01' : r.ms.toFixed(r.ms < 1 ? 3 : 2)) + '</td></tr>').join('')
      + '</tbody></table>'
      + '<p class="fine">' + (same ? 'All engines return the same cost: ' + Dir.fmtTime(dj.cost) + ' (' + dj.cost.toFixed(1) + ' s).' : 'Costs differ!') + ' Timings are averages of 24 repeats. Click a row to animate its search.</p>'
      + (chr ? '<div class="speedup">CH settled <b>' + (dj.settled / Math.max(1, chr.settled)).toFixed(1) + 'x fewer</b> nodes than Dijkstra and ran <b>' + (dj.ms / Math.max(1e-6, chr.ms)).toFixed(1) + 'x faster</b>. A* settled ' + (dj.settled / Math.max(1, B.rows[1].settled)).toFixed(2) + 'x fewer; a straight-line bound is weak when expressways are ~3x faster than streets.</div>' : '')
      + (S.search ? '<p class="fine">' + (S.search.kind === 'ch' ? '<span style="color:var(--accent)">&#9679;</span> forward upward search &nbsp; <span style="color:var(--warm)">&#9679;</span> backward upward search from the destination.' : 'Dots are nodes in the order they were settled; the bright ring is the search frontier.') + '</p>' : '');
  }
  function updateChInfo() {
    const T = S.timings || {}; $('chInfo').textContent = 'Preprocessing ran in a ' + S.buildMode + ': city ' + (T.generate || 0).toFixed(0) + ' ms, classic CH ' + (T.ch || 0).toFixed(0) + ' ms (' + (ch ? ch.stats.shortcuts : 0) + ' shortcuts over ' + (ch ? ch.stats.originalEdges : 0) + ' edges), customisable skeleton ' + (T.cch || 0).toFixed(0) + ' ms. Live weights re-customise in a few ms.';
  }

  // ------------------------------------------------------------------ panels: traffic and reach
  function buildChips() {
    $('speedSeg').innerHTML = SPEEDS.map((v, i) => '<button type="button" data-speed="' + i + '" role="radio" aria-checked="' + (i === S.speedIdx) + '" class="' + (i === S.speedIdx ? 'on' : '') + '">' + v + 'x</button>').join('');
    $('jumpRow').innerHTML = [['06:00', 6], ['08:15', 8.25], ['12:30', 12.5], ['17:30', 17.5], ['02:00', 2]].map(([l, h]) => '<button type="button" data-hour="' + h + '">' + l + '</button>').join('');
  }
  function setSpeed(i) { S.speedIdx = Math.max(0, Math.min(SPEEDS.length - 1, i)); document.querySelectorAll('#speedSeg button').forEach((b, k) => { b.classList.toggle('on', k === S.speedIdx); b.setAttribute('aria-checked', k === S.speedIdx); }); }
  function setPaused(p) { S.paused = p; $('playBtn').classList.toggle('paused', p); $('playBtn').setAttribute('aria-label', p ? 'Resume the simulation' : 'Pause the simulation'); $('clockChip').classList.toggle('paused', p); if (!p) lastT = performance.now(); }
  function updateClock() { const t = sim.t, h = (t / 3600) % 24, c = clockStr(t); $('clockTop').textContent = c; $('clockBig').textContent = c; $('clockSub').textContent = period(h); $('clockLbl').textContent = period(h) + ' · demand ' + Math.round(Sim.demand(h) * 100) + '%'; }
  function updateTraffic(full) {
    if (!sim) return; updateClock();
    const st = sim.stats; let slow = 0, act = 0, jamE = 0, tot = 0;
    for (let c = 0; c < sim.N; c++) if (sim.state[c] === 1) { act++; if (sim.vel[c] < 0.25 * city.speed[sim.edge[c]]) slow++; }
    for (let e = 0; e < city.m; e++) if (city.cls[e] <= 2) { tot++; if (sim.edgeRatio(e) < 0.5) jamE++; }
    if (!isFinite(sim.throughput())) return;
    $('stats').innerHTML = '<div><dt>On the road</dt><dd>' + act + ' <small style="font-weight:400;color:var(--dim)">/ ' + sim.N + '</small></dd></div><div><dt>Mean speed</dt><dd>' + (st.meanSpeed * 3.6).toFixed(0) + ' km/h</dd></div><div><dt>Slow cars</dt><dd>' + (act ? Math.round(100 * slow / act) : 0) + '%</dd></div><div><dt>Congested arterials</dt><dd>' + (tot ? Math.round(100 * jamE / tot) : 0) + '%</dd></div><div><dt>Trips per hour</dt><dd>' + Math.round(sim.throughput()) + '</dd></div><div><dt>Re-routes</dt><dd>' + st.reroutes + '</dd></div>';
    if (full) renderIncidents(); drawDemand();
  }
  function renderIncidents() {
    const list = sim.incidents; $('incList').innerHTML = list.map((i) => '<div class="inc" style="--c:' + (i.type === 'closed' ? 'var(--t3)' : 'var(--t2)') + '"><i></i><span>' + (i.type === 'closed' ? 'Closed' : 'Slowed') + ': ' + esc(city.names[city.ename[i.edge]]) + '</span><button class="mini" data-inc-del="' + i.id + '" aria-label="Remove incident">&times;</button></div>').join('');
  }
  function drawDemand() {
    const cv = $('demand'); if (!cv || !sim) return; const dpr = Math.min(2, window.devicePixelRatio || 1), w = cv.clientWidth || 340, h = 70;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const x = cv.getContext('2d'), cs = getComputedStyle(document.documentElement); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h);
    const acc = cs.getPropertyValue('--accent').trim(), dim = cs.getPropertyValue('--faint').trim(), line = cs.getPropertyValue('--line').trim(), warm = cs.getPropertyValue('--warm').trim();
    x.strokeStyle = line; x.lineWidth = 1; x.fillStyle = dim; x.font = '10px system-ui'; x.textAlign = 'center';
    for (let hh = 0; hh <= 24; hh += 6) { const px = 4 + (w - 8) * hh / 24; x.beginPath(); x.moveTo(px, 4); x.lineTo(px, h - 14); x.stroke(); x.fillText(String(hh).padStart(2, '0'), Math.min(w - 8, Math.max(8, px)), h - 3); }
    x.beginPath(); for (let i = 0; i <= 96; i++) { const hh = i / 4, px = 4 + (w - 8) * hh / 24, py = h - 14 - (h - 22) * Sim.demand(hh); if (i) x.lineTo(px, py); else x.moveTo(px, py); }
    x.strokeStyle = acc; x.lineWidth = 2; x.stroke(); x.lineTo(w - 4, h - 14); x.lineTo(4, h - 14); x.closePath(); x.globalAlpha = 0.14; x.fillStyle = acc; x.fill(); x.globalAlpha = 1;
    const hr = (sim.t / 3600) % 24, mx = 4 + (w - 8) * hr / 24; x.strokeStyle = warm; x.lineWidth = 2; x.beginPath(); x.moveTo(mx, 2); x.lineTo(mx, h - 14); x.stroke();
    x.fillStyle = warm; x.beginPath(); x.arc(mx, h - 14 - (h - 22) * Sim.demand(hr), 3.5, 0, 6.3); x.fill();
  }
  function renderIso() {
    const I = S.iso, el = $('isoOut'); if (!I) { el.innerHTML = '<p class="hint">Use the Reach tool and click the map: bands show where you can get to in 5, 10, 15 and 20 minutes (by car, bike or on foot), plus a short walk of up to 120 m from the street.</p>'; return; }
    const f = I.field, areas = I.levels.map((L) => { let n = 0; for (let k = 0; k < f.F.length; k++) if (f.F[k] <= L) n++; return n * f.cell * f.cell / 1e6; });
    const cols = ['--iso0', '--iso1', '--iso2', '--iso3'], pal = Cg.render.PAL[S.theme].iso;
    el.innerHTML = '<div class="isoleg">' + I.levels.map((L, i) => '<div style="--c:' + pal[i] + '"><i></i><b>' + L / 60 + ' minutes</b><span>' + areas[i].toFixed(1) + ' km&sup2;</span></div>').join('') + '</div>'
      + '<p class="fine">From ' + esc(nodeLabel(I.origin)) + ' at ' + clockStr(I.at) + ', ' + (I.mode === 'drive' ? (I.live ? 'driving on the live traffic times' : 'driving at free-flow speeds') : MODES[I.mode].label + ' on the street network (one-way rules still apply)') + '. ' + I.reachableNodes + ' junctions reachable within 20 minutes. Computed in ' + I.ms.toFixed(0) + ' ms: Dijkstra, a 24 m raster of travel time (street time + walking), then marching squares and smoothing.</p>';
    void cols;
  }

  // ------------------------------------------------------------------ actions
  function demoRoute(play) {
    const subs = city.districts.filter((d) => d.type === 'suburb').sort((p, q) => q.x - p.x), sub = subs[0], har = city.districts.find((d) => d.type === 'old');
    const near = (x, y) => renderer.nearestNode(renderer.sx(x), renderer.sy(y), true);
    setPoint('A', near(sub.x, sub.y)); setPoint('B', near(har.x, har.y));
    computeRoute({ bench: true, play: play !== false }); fitRoute(); openPane('route'); expandSheet();
  }
  function clearAll() { setPoint('A', null); setPoint('B', null); S.route = null; S.search = null; S.bench = null; S.iso = null; $('hideSearchBtn').disabled = true; $('replayBtn').disabled = true; renderRoute(); renderCompare(); renderIso(); S.dirty = true; }
  function setTool(t) {
    S.tool = t; document.querySelectorAll('.tool').forEach((b) => { const on = b.dataset.tool === t; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
    $('map').classList.toggle('t-pick', true); if (t === 'iso') openPane('reach'); else if (t === 'incident') openPane('traffic'); else openPane('route');
    toast(t === 'route' ? 'Route tool: click a start, then a destination' : t === 'iso' ? 'Reach tool: click anywhere to draw 5, 10, 15 and 20 minute bands' : 'Incident tool: click a street to ' + (S.incType === 'closed' ? 'close it' : 'slow it') + '; click a marker to clear it', 2600);
  }
  function openPane(name) {
    document.querySelectorAll('#tabs button').forEach((b) => { const on = b.dataset.tab === name; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === name));
    S.holdSearch = name === 'compare'; if (name === 'compare' && S.A != null && S.B != null && !S.bench) runBench(); if (name === 'traffic') { updateTraffic(true); }
  }

  function onMapClick(px, py) {
    if (!renderer) return;
    if (S.tool === 'route') {
      const v = renderer.nearestNode(px, py, true); if (v < 0) return;
      if (S.A == null) setPoint('A', v); else if (S.B == null) setPoint('B', v); else { setPoint('A', v); setPoint('B', null); S.route = null; S.search = null; S.bench = null; renderRoute(); renderCompare(); }
      if (S.A != null && S.B != null) { computeRoute({ bench: true, play: true }); openPane('route'); expandSheet(); }
      S.dirty = true;
    } else if (S.tool === 'iso') {
      const v = renderer.nearestNode(px, py, true); if (v >= 0) { computeIso(v); openPane('reach'); expandSheet(); }
    } else if (S.tool === 'incident') {
      const hit = incidentAt(px, py);
      if (hit) { sim.removeIncident(hit.id); afterIncident('Incident cleared.'); return; }
      const e = renderer.nearestEdge(px, py, 18); if (e == null || city.cls[e] === 0 && false) return;
      const inc = sim.addIncident(e, S.incType); afterIncident((inc.type === 'closed' ? 'Road closed: ' : 'Slowed to 25%: ') + city.names[city.ename[e]] + '.');
    }
  }
  function incidentAt(px, py) { for (const i of sim.incidents) if (Math.hypot(renderer.sx(i.x) - px, renderer.sy(i.y) - py) < 20) return i; return null; }

  // ------------------------------------------------------------------ pointer input
  const ptrs = new Map(); let drag = null, pinch = null, downAt = 0, moved = 0;
  function initInput() {
    const cv = $('map');
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('pointerdown', (e) => {
      cv.setPointerCapture(e.pointerId); const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top; ptrs.set(e.pointerId, { x: px, y: py });
      if (ptrs.size === 1) {
        downAt = performance.now(); moved = 0; drag = { x: px, y: py, marker: null };
        for (const k of ['A', 'B']) if (S[k] != null) { const mx = renderer.sx(city.x[S[k]]), my = renderer.sy(city.y[S[k]]) - 16; if (Math.hypot(px - mx, py - my) < 20) drag.marker = k; }
      } else if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }; drag = null; moved = 99; }
      S.anim = null;
    });
    cv.addEventListener('pointermove', (e) => {
      const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, p = ptrs.get(e.pointerId);
      if (p) { p.x = px; p.y = py; }
      if (pinch && ptrs.size === 2) {
        const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        S.cam.cx -= (mx - pinch.mx) / S.cam.s; S.cam.cy -= (my - pinch.my) / S.cam.s; zoomAt(mx, my, d / pinch.d); pinch.d = d; pinch.mx = mx; pinch.my = my; return;
      }
      if (drag && ptrs.size === 1) {
        const dx = px - drag.x, dy = py - drag.y; moved += Math.abs(dx) + Math.abs(dy);
        if (drag.marker && moved > 4) { const v = renderer.nearestNode(px, py + 16, true); if (v >= 0 && v !== S[drag.marker]) { setPoint(drag.marker, v); if (S.A != null && S.B != null) computeRoute({ keepSel: false }); } }
        else if (!drag.marker) { S.cam.cx -= dx / S.cam.s; S.cam.cy -= dy / S.cam.s; S.dirty = true; }
        drag.x = px; drag.y = py;
      } else if (e.pointerType === 'mouse') hover(px, py, e);
    });
    const up = (e) => {
      const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, was = ptrs.has(e.pointerId); ptrs.delete(e.pointerId);
      if (ptrs.size < 2) pinch = null;
      if (was && drag && ptrs.size === 0) {
        if (drag.marker && moved > 4) { computeRoute({ bench: true, play: false }); }
        else if (moved < 7 && performance.now() - downAt < 600 && e.type === 'pointerup') onMapClick(px, py);
        drag = null;
      }
    };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('pointerleave', () => { S.hoverEdge = null; $('tip').hidden = true; S.dirty = true; });
    cv.addEventListener('wheel', (e) => { e.preventDefault(); const r = cv.getBoundingClientRect(); const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY; zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-dy * 0.0016)); }, { passive: false });
    cv.addEventListener('dblclick', (e) => { const r = cv.getBoundingClientRect(); zoomAt(e.clientX - r.left, e.clientY - r.top, 1.9); });
  }
  function hover(px, py, e) {
    const tip = $('tip'); if (S.tool === 'incident' && incidentAt(px, py)) { S.hoverEdge = null; tip.hidden = true; return; }
    const ed = renderer.nearestEdge(px, py, 10); const old = S.hoverEdge; S.hoverEdge = ed;
    if (ed == null) { tip.hidden = true; } else {
      const ratio = sim ? sim.edgeRatio(ed) : 1, lim = Math.round(city.speed[ed] * 3.6), now = Math.round(city.speed[ed] * 3.6 * Math.min(1, ratio / 0.82 + 0.0));
      tip.innerHTML = '<b>' + esc(city.names[city.ename[ed]]) + '</b><span>' + CLASS_NAME[city.cls[ed]] + (city.rev[ed] < 0 ? ', one-way' : '') + (city.bridge[ed] ? ', bridge' : '') + ' · limit ' + lim + ' km/h · now ~' + now + ' km/h</span>';
      const sr = $('stage').getBoundingClientRect(); tip.hidden = false; tip.style.left = Math.min(sr.width - 270, e.clientX - sr.left + 14) + 'px'; tip.style.top = Math.min(sr.height - 60, e.clientY - sr.top + 14) + 'px';
    }
    if (old !== ed) S.dirty = true;
  }

  // ------------------------------------------------------------------ bottom sheet (phone)
  let sheet = 'mid';
  const sheetPx = (k) => { const vh = window.innerHeight; return k === 'min' ? 92 : k === 'mid' ? Math.round(vh * 0.46) : Math.round(vh * 0.84); };
  function setSheet(k) { sheet = k; $('panel').style.setProperty('--sheet', sheetPx(k) + 'px'); document.documentElement.style.setProperty('--sheet', sheetPx(k) + 'px'); setTimeout(() => { layout(); S.dirty = true; }, 300); layout(); }
  function expandSheet() { if (isPhone() && sheet === 'min') setSheet('mid'); }
  function initSheet() {
    const h = $('sheetHandle'); let y0 = 0, hh = 0, dragging = false;
    h.addEventListener('pointerdown', (e) => { dragging = true; y0 = e.clientY; hh = $('panel').getBoundingClientRect().height; $('panel').classList.add('drag'); h.setPointerCapture(e.pointerId); });
    h.addEventListener('pointermove', (e) => { if (!dragging) return; const v = Math.max(80, Math.min(window.innerHeight * 0.9, hh + (y0 - e.clientY))); $('panel').style.setProperty('--sheet', v + 'px'); document.documentElement.style.setProperty('--sheet', v + 'px'); });
    h.addEventListener('pointerup', (e) => {
      if (!dragging) return; dragging = false; $('panel').classList.remove('drag'); const cur = $('panel').getBoundingClientRect().height, moved = Math.abs(e.clientY - y0);
      if (moved < 5) { setSheet(sheet === 'min' ? 'mid' : sheet === 'mid' ? 'max' : 'min'); return; }
      let best = 'mid', bd = 1e9; for (const k of ['min', 'mid', 'max']) { const d = Math.abs(sheetPx(k) - cur); if (d < bd) { bd = d; best = k; } } setSheet(best);
    });
    h.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSheet(sheet === 'min' ? 'mid' : sheet === 'mid' ? 'max' : 'min'); } });
    if (isPhone()) setSheet('mid');
  }

  // ------------------------------------------------------------------ wiring
  function wire() {
    document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
    $('tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; openPane(b.dataset.tab); expandSheet(); });
    $('themeBtn').addEventListener('click', () => setTheme(S.theme === 'dark' ? 'light' : 'dark'));
    $('helpBtn').addEventListener('click', () => toggleHelp(true)); $('helpClose').addEventListener('click', () => toggleHelp(false));
    $('help').addEventListener('click', (e) => { if (e.target === $('help')) toggleHelp(false); });
    $('brand').addEventListener('click', (e) => { e.preventDefault(); fitCity(true); });
    $('zIn').addEventListener('click', () => { const { W, H } = renderer.size(); zoomAt(W / 2, H / 2, 1.6); });
    $('zOut').addEventListener('click', () => { const { W, H } = renderer.size(); zoomAt(W / 2, H / 2, 1 / 1.6); });
    $('zFit').addEventListener('click', () => fitCity(true));
    const lay = (id, key) => $(id).addEventListener('click', () => toggleLayer(key));
    lay('lTraffic', 'traffic'); lay('lBuild', 'buildings'); lay('lLabels', 'labels');
    $('swapBtn').addEventListener('click', swap); $('demoBtn').addEventListener('click', () => demoRoute(true)); $('clearBtn').addEventListener('click', clearAll);
    $('aClr').addEventListener('click', () => { setPoint('A', null); S.route = null; renderRoute(); S.dirty = true; }); $('bClr').addEventListener('click', () => { setPoint('B', null); S.route = null; renderRoute(); S.dirty = true; });
    $('alts').addEventListener('click', (e) => { const b = e.target.closest('[data-alt]'); if (b) selectOption(+b.dataset.alt); });
    const stepAct = (li) => { const i = +li.dataset.step, st = S.route && S.route.dir.steps[i]; if (st) flyToWorld(st.x, st.y, Math.max(S.cam.s, 0.9)); };
    $('steps').addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) stepAct(li); });
    $('steps').addEventListener('keydown', (e) => { if (e.key === 'Enter') { const li = e.target.closest('li'); if (li) stepAct(li); } });
    $('steps').addEventListener('mouseover', (e) => { const li = e.target.closest('li'); S.hoverStep = li ? +li.dataset.step : null; S.dirty = true; });
    $('steps').addEventListener('mouseleave', () => { S.hoverStep = null; S.dirty = true; });
    $('engineSel').addEventListener('change', () => { updateEngineChip(); if (S.route) computeRoute({ bench: true, play: false, keepSel: true }); });
    $('heurSel').addEventListener('change', () => { if (S.A != null && S.B != null) { runBench(); } });
    $('cmpOut').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-alg]'); if (tr) playSearch(tr.dataset.alg); });
    $('replayBtn').addEventListener('click', () => playSearch(S.searchKind)); $('hideSearchBtn').addEventListener('click', hideSearch);
    $('speedSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setSpeed(+b.dataset.speed); });
    $('jumpRow').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { makeSim(+b.dataset.hour); updateTraffic(true); toast('Jumped to ' + clockStr(+b.dataset.hour * 3600) + '; the fleet starts fresh.'); } });
    $('playBtn').addEventListener('click', () => setPaused(!S.paused));
    $('incSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.incType = b.dataset.inc; document.querySelectorAll('#incSeg button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); }); });
    $('incList').addEventListener('click', (e) => { const b = e.target.closest('[data-inc-del]'); if (b) { sim.removeIncident(+b.dataset.incDel); afterIncident('Incident cleared.'); } });
    $('isoDemoBtn').addEventListener('click', () => { const uni = city.districts.find((d) => d.type === 'university') || { x: city.center.x, y: city.center.y }; const v = renderer.nearestNode(renderer.sx(uni.x), renderer.sy(uni.y), true); setTool('iso'); computeIso(v); if (S.cam.s > 0.32) fitCity(true); expandSheet(); });
    $('isoClearBtn').addEventListener('click', () => { S.iso = null; renderIso(); S.dirty = true; });
    $('isoLive').addEventListener('change', () => { if (S.iso) computeIso(S.iso.origin); });
    $('isoMode').addEventListener('change', () => { $('isoLive').disabled = $('isoMode').value !== 'drive'; if (S.iso) computeIso(S.iso.origin); });
    window.addEventListener('resize', () => { renderer.resize(); layout(); drawDemand(); if (isPhone()) setSheet(sheet); });
    if (window.ResizeObserver) new ResizeObserver(() => { renderer.resize(); }).observe($('stage'));
    window.addEventListener('keydown', onKey);
  }
  function toggleLayer(key) {
    S.layers[key] = !S.layers[key]; const id = { traffic: 'lTraffic', buildings: 'lBuild', labels: 'lLabels' }[key]; $(id).classList.toggle('on', S.layers[key]); $(id).setAttribute('aria-pressed', S.layers[key]); $('legend').hidden = !S.layers.traffic; S.dirty = true;
  }
  function swap() { const a = S.A, b = S.B; setPoint('A', b); setPoint('B', a); if (S.A != null && S.B != null) computeRoute({ bench: true, play: false }); }
  function toggleHelp(on) { $('help').hidden = !on; if (on) $('helpClose').focus(); else $('map').focus(); }
  function onKey(e) {
    const tag = (e.target && e.target.tagName) || '';
    if (e.key === 'Escape') { if (!$('help').hidden) toggleHelp(false); else if (S.search) hideSearch(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || tag === 'SELECT' || tag === 'INPUT') return;
    const k = e.key, { W, H } = renderer.size(), pan = 80 / S.cam.s;
    const map = {
      r: () => setTool('route'), i: () => setTool('iso'), x: () => setTool('incident'), c: clearAll, s: swap, a: () => playSearch(S.searchKind), d: () => setTheme(S.theme === 'dark' ? 'light' : 'dark'),
      t: () => toggleLayer('traffic'), b: () => toggleLayer('buildings'), l: () => toggleLayer('labels'), ' ': () => setPaused(!S.paused), '[': () => setSpeed(S.speedIdx - 1), ']': () => setSpeed(S.speedIdx + 1),
      '1': () => openPane('route'), '2': () => openPane('compare'), '3': () => openPane('traffic'), '4': () => openPane('reach'), '?': () => toggleHelp(true), '0': () => fitCity(true),
      '+': () => zoomAt(W / 2, H / 2, 1.4), '=': () => zoomAt(W / 2, H / 2, 1.4), '-': () => zoomAt(W / 2, H / 2, 1 / 1.4),
      ArrowLeft: () => { S.cam.cx -= pan; S.dirty = true; }, ArrowRight: () => { S.cam.cx += pan; S.dirty = true; }, ArrowUp: () => { S.cam.cy -= pan; S.dirty = true; }, ArrowDown: () => { S.cam.cy += pan; S.dirty = true; },
      n: () => { if (S.route && S.route.options.length > 1) { selectOption((S.route.sel + 1) % S.route.options.length); } else return false; },
    };
    const f = map[k.length === 1 ? k.toLowerCase() : k]; if (f) { const r = f(); if (r !== false) e.preventDefault(); }
  }

  // ------------------------------------------------------------------ frame loop
  function scaleBar() {
    const s = S.cam.s, target = 90 / s, steps = [10, 20, 50, 100, 200, 500, 1000, 2000], m = steps.reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
    $('scaleLine').style.width = (m * s).toFixed(0) + 'px'; $('scaleTxt').textContent = m >= 1000 ? m / 1000 + ' km' : m + ' m';
  }
  function frame(now) {
    requestAnimationFrame(frame);
    const dtReal = Math.min(0.1, (now - (lastT || now)) / 1000); lastT = now;
    animateCamera(now);
    if (sim && !S.paused) { stepSim(dtReal); S.dirty = true; }
    if (S.dirty || S.search) { renderer.draw(now); scaleBar(); }
    if (now - lastUi > 280) { lastUi = now; if (sim) { updateClock(); if ($('pane-traffic').classList.contains('on')) updateTraffic(false); else if (sim.stats) updateClock(); } }
  }

  const api = {
    state: S, get city() { return city; }, get graph() { return g; }, get sim() { return sim; }, get renderer() { return renderer; }, routeTo: (a, b) => { setPoint('A', a); setPoint('B', b); computeRoute({ bench: true, play: true }); fitRoute(); },
    setTool, openPane, computeIso, setPaused, setSpeed, setTheme, fitCity, fitRoute, zoomAt, demoRoute, makeSim, flyToWorld, toggleLayer, setSheet, playSearch,
    advance: (sec) => { for (let t = 0; t < sec; t += 20) { sim.advance(Math.min(20, sec - t)); sim.weights(Wbuf); g.w.set(Wbuf); S.wVer++; ensureCustomised(); } S.hs = Graph.minRate(g, g.w); lastWSim = sim.t; refreshWeights(); S.dirty = true; updateTraffic(true); }, incident: (e, type) => { sim.addIncident(e, type || 'closed'); afterIncident('Incident placed.'); }, refreshWeights, fps: () => 0,
  };

  document.addEventListener('DOMContentLoaded', startBuild);
})();
