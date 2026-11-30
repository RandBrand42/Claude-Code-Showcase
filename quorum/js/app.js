/* QUORUM - app.js : wires the simulator, the timeline (time travel), the canvases and the panels together. */
(function () {
  'use strict';
  const Q = window.Qm, { Timeline } = Q.Timeline, Scn = Q.Scenarios, Render = Q.Render, Lin = Q.Lin;
  const $ = (s, r) => (r || document).querySelector(s);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage may be blocked */ } } };
  const reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const SPEED = { free: 0.18, 'leader-failure': 0.2, 'split-vote': 0.15, 'minority-leader': 0.2, 'figure-8': 0.3, 'snapshot-catchup': 0.5, membership: 0.3, 'torn-write': 0.3 };

  const S = {
    sc: null, script: null, tl: null, T: 0, playing: true, speed: 0.15, sel: null, hover: null, linkHover: null, cut: null, menu: null,
    tab: 'story', evAll: [], evVis: [], segs: {}, marks: [], recorded: 0, viol: null, linRes: null, linSig: '', linAt: 0, badOps: new Set(), last: 0, seekReq: null, dirty: true, gLast: -1, tick: 0,
  };
  let ringL = null, logsHit = null, tlHit = null;
  const app = {};
  window.QuorumApp = app;
  app.sim = () => S.tl.sim;
  app.state = S;
  app.ring = () => ringL;
  let P = null;

  // ================================================================== theme
  const root = document.documentElement;
  function applyTheme(t) {
    if (t) root.dataset.theme = t; else delete root.dataset.theme;
    const dark = t ? t === 'dark' : !(window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches);
    root.dataset.mode = dark ? 'dark' : 'light'; S.pal = Render.palette(root); S.dirty = true;
  }
  const saved = store.get('quorum-theme'); applyTheme(saved === 'dark' || saved === 'light' ? saved : null);
  if (window.matchMedia) matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (!store.get('quorum-theme')) applyTheme(null); });
  app.toggleTheme = () => { const next = root.dataset.mode === 'dark' ? 'light' : 'dark'; store.set('quorum-theme', next); applyTheme(next); };

  // ================================================================== toast
  let toastT = 0;
  app.toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); };

  // ================================================================== scenarios
  function fillPicker() {
    const sel = $('#scn'); sel.innerHTML = '';
    for (const g of ['Walkthrough', 'Break it']) {
      const og = document.createElement('optgroup'); og.label = g === 'Walkthrough' ? 'Walkthroughs' : 'Break it (inject a bug)';
      for (const sc of Scn.LIB.filter((x) => x.group === g)) { const o = document.createElement('option'); o.value = sc.id; o.textContent = sc.title; og.appendChild(o); }
      sel.appendChild(og);
    }
  }
  app.loadScenario = (id, seed) => {
    const sc = Scn.byId(id) || Scn.byId('free'); S.sc = sc; app.scenario = sc;
    const cfg = Object.assign({}, sc.cfg, { mutations: Object.assign({}, sc.cfg.mutations) }); if (seed !== undefined && seed !== null) cfg.seed = seed;
    S.cfg = cfg; S.tl = new Timeline(cfg); S.tl.onBranch = onBranch; S.script = sc.script();
    S.T = 0; S.evAll = []; S.evVis = []; S.segs = {}; S.marks = []; S.recorded = 0; S.viol = null; S.linRes = null; S.linSig = ''; S.badOps = new Set(); S.sel = null; closeMenu();
    S.speed = SPEED[sc.id] || 0.15; setSpeedUI(S.speed); S.playing = true; syncPlay();
    $('#scn').value = sc.id; $('#seed').value = String(cfg.seed); $('#banner').hidden = true;
    setTab(S.tab === 'story' || id !== 'free' ? 'story' : S.tab, true);
    P.story(sc, S.script); P.chaos(); S.dirty = true; S.hashShown = '';
    try { history.replaceState(null, '', '?s=' + encodeURIComponent(sc.id) + '&seed=' + cfg.seed); } catch (e) { /* file:// */ }
  };
  app.nextScenario = () => { const l = Scn.LIB.filter((x) => x.group === S.sc.group), i = l.indexOf(S.sc); app.loadScenario(l[(i + 1) % l.length].id); };

  function onBranch() {
    const c = S.tl.cursor;
    S.evAll = S.evAll.filter((it) => it.i <= c); S.evVis = S.evVis.filter((it) => it.i <= c); S.recorded = c;
    const t = S.tl.sim.now;
    for (const id in S.segs) { S.segs[id] = S.segs[id].filter((s) => s.t0 <= t); const l = S.segs[id][S.segs[id].length - 1]; if (l) l.t1 = null; }
    S.marks = S.marks.filter((m) => m.t <= t);
    if (S.viol && S.viol.event > c) { S.viol = null; $('#banner').hidden = true; }
    if (S.script && !S.script.done) { S.script = null; app.toast('Branched the timeline: the future was discarded and the scripted story stopped'); }
    else app.toast('Branched the timeline: the recorded future was discarded');
    S.playing = true; syncPlay();
  }

  // ================================================================== events list
  function describe(rec) {
    const m = rec.m, t = rec.mt, f = typeof rec.from === 'number' ? 'S' + rec.from : rec.from, to = typeof rec.to === 'number' ? 'S' + rec.to : rec.to;
    switch (t) {
      case 'AE': return m.entries.length ? f + ' → ' + to + '  AppendEntries ' + m.entries.length + (m.entries.length === 1 ? ' entry' : ' entries') + ' (prev ' + m.prev + ', commit ' + m.commit + ')' : f + ' → ' + to + '  heartbeat (commit ' + m.commit + ')';
      case 'AER': return f + ' → ' + to + (m.success ? '  ack, match ' + m.match : '  reject, hint ' + m.hintIdx);
      case 'RV': return f + ' → ' + to + '  RequestVote term ' + m.term;
      case 'RVR': return f + ' → ' + to + (m.granted ? '  vote granted' : '  vote refused') + ' (term ' + m.term + ')';
      case 'PV': return f + ' → ' + to + '  PreVote for term ' + m.term;
      case 'PVR': return f + ' → ' + to + (m.granted ? '  pre-vote granted' : '  pre-vote refused');
      case 'IS': return f + ' → ' + to + '  InstallSnapshot @' + m.snap.index;
      case 'CReq': return f + ' → ' + to + '  request ' + (m.kind === 'r' ? 'get ' + m.op.k : m.op.t + ' ' + m.op.k + (m.op.v !== undefined ? '=' + m.op.v : ''));
      case 'CRep': return f + ' → ' + to + (m.ok ? '  reply ok' : m.redirect ? '  not leader (hint ' + (m.leader === null || m.leader === undefined ? 'none' : 'S' + m.leader) + ')' : '  reply');
      default: return f + ' → ' + to + '  ' + t;
    }
  }
  const SIG = { RV: 1, PV: 1, RVR: 1, PVR: 1, IS: 1 };
  function itemsOf(rec, chat) {
    const out = [];
    if (rec.k === 'D') {
      if (rec.dropped) { /* the drop itself is reported by the simulator as a note */ }
      else if (SIG[rec.mt] || chat) out.push({ i: rec.i, t: rec.t, node: typeof rec.to === 'number' ? rec.to : rec.from, kind: SIG[rec.mt] ? 'msg' : 'chat', text: describe(rec) });
    }
    for (const n of rec.notes || []) if (n.kind !== 'drop' || chat) out.push({ i: rec.i, t: rec.t, node: n.id || 0, kind: n.kind, text: n.text });
    return out;
  }
  function cmdItems(c) { return (c.notes || []).map((n) => ({ i: c.at, t: c.t, node: n.id || 0, kind: n.kind, text: n.text })); }
  app.rebuildEvents = () => {
    const chat = P.showChat(), tl = S.tl; S.evAll = []; let ci = 0;
    const flush = (k) => { while (ci < tl.cmds.length && tl.cmds[ci].at <= k) { S.evAll.push.apply(S.evAll, cmdItems(tl.cmds[ci])); ci++; } };
    flush(0);
    for (let k = 1; k <= tl.log.length; k++) { S.evAll.push.apply(S.evAll, itemsOf(tl.log[k - 1], chat)); flush(k); }
    S.evVis = S.evAll; S.evDirty = true;
  };

  // ================================================================== recording of live events
  const roleOf = (n) => (n.alive ? n.raft.role : 'down');
  function record(rec) {
    const tl = S.tl, sim = tl.sim, chat = P.showChat();
    if (tl.cursor <= S.recorded) return; S.recorded = tl.cursor;
    for (const it of itemsOf(rec, chat)) S.evAll.push(it);
    for (const id of sim.ids) {
      const n = sim.nodes[id], role = roleOf(n), term = n.raft.term, a = S.segs[id] || (S.segs[id] = []), l = a[a.length - 1];
      const key = role + ':' + (role === 'leader' ? term : 0);
      if (!l || l.key !== key) { if (l) l.t1 = rec.t; a.push({ t0: rec.t, t1: null, role: role === 'down' ? 'follower' : role, term, alive: n.alive, key }); }
    }
    S.evDirty = true;
    if (sim.halted && !S.viol && sim.mon.first) {
      const v = sim.mon.first; S.viol = v; S.playing = false; syncPlay();
      S.evAll.push({ i: tl.cursor, t: v.t, node: v.nodes[0] || 0, kind: 'violation', text: 'INVARIANT VIOLATED: ' + v.msg });
      $('#bannerTxt').textContent = v.msg; $('#banner').hidden = false; app.toast('The invariant monitor caught a violation');
      S.linAt = 0;
    }
  }
  function markFor(c) {
    const k = { kill: 'kill', bounce: 'kill', crashOnWrite: 'kill', partition: 'part', isolate: 'part', cut: 'part', heal: 'heal', recover: 'heal', mutation: 'mutation' }[c.t];
    if (k) S.marks.push({ t: S.tl.sim.now, kind: k });
  }
  app.cmd = (c) => {
    if (S.viol && S.tl.live) { app.toast('The run is halted on a violation. Scrub back to before it to branch, or load a scenario.'); return false; }
    const ok = S.tl.issue(c); markFor(c);
    const rec = S.tl.cmds[S.tl.cmds.length - 1]; if (rec) S.evAll.push.apply(S.evAll, cmdItems(rec));
    S.evDirty = true; S.dirty = true; if (!S.playing && c.t !== 'note') { /* paused: state is visible immediately */ }
    P.chaos(); return ok;
  };
  function pollScript() {
    if (!S.script || S.script.done || !S.tl.live || S.viol) return;
    for (const c of S.script.poll(S.tl.sim)) { S.tl.issue(c); markFor(c); const rec = S.tl.cmds[S.tl.cmds.length - 1]; if (rec) S.evAll.push.apply(S.evAll, cmdItems(rec)); S.evDirty = true; }
  }

  // ================================================================== advancing and seeking
  function advance(goal, maxEv) {
    const tl = S.tl; let n = 0;
    while (n < maxEv && !tl.halted) {
      pollScript();
      const nx = tl.sim.q.peek(); if (!nx || nx.t > goal) break;
      const rec = tl.step(); if (!rec) { if (tl.cursor >= Q.Timeline.LIMIT && S.playing) { S.playing = false; syncPlay(); app.toast('Timeline limit reached (' + Q.Timeline.LIMIT.toLocaleString('en') + ' events). Restart the scenario to keep going.'); } break; } record(rec); n++;
    }
    if (n >= maxEv) S.T = Math.min(S.T, tl.sim.now + 1);
    return n;
  }
  app.seek = (k) => {
    S.playing = false; syncPlay(); S.tl.seek(k); S.T = S.tl.sim.now; S.dirty = true; S.evDirty = true; S.linSig = ''; refreshSoon();
  };
  const stepOne = () => { S.playing = false; syncPlay(); if (S.viol && S.tl.live) return; pollScript(); const rec = S.tl.step(); if (rec) { record(rec); S.T = S.tl.sim.now; } S.dirty = true; refreshSoon(); };
  const stepBack = () => { S.playing = false; syncPlay(); S.tl.seek(S.tl.cursor - 1); S.T = S.tl.sim.now; S.dirty = true; S.evDirty = true; S.linSig = ''; refreshSoon(); };
  const skip = () => { const goal = S.tl.sim.now + 1000; let guard = 0; while (S.tl.sim.now < goal && !S.tl.halted && guard++ < 20000) { pollScript(); const rec = S.tl.step(); if (!rec) break; record(rec); } S.T = S.tl.sim.now; S.dirty = true; refreshSoon(); };
  function syncPlay() { $('#bPlay').classList.toggle('on', S.playing); $('#bPlay').setAttribute('aria-label', S.playing ? 'Pause' : 'Play'); }
  const setSpeedUI = (v) => { const x = Math.round(clamp(Math.log10(v / 0.01) / 2.6 * 100, 0, 100)); const el = $('#speed'); el.value = x; el.style.setProperty('--fill', x + '%'); $('#speedOut').textContent = fmtSpeed(S.speed); };
  const fmtSpeed = (v) => (v >= 1 ? v.toFixed(1) : v >= 0.1 ? v.toFixed(2) : v.toFixed(3)) + 'x';
  const speedFrom = (x) => 0.01 * Math.pow(10, x / 100 * 2.6);

  // ================================================================== node / link actions
  const members = () => { const sim = S.tl.sim; return sim.members(); };
  app.action = (a) => {
    const sim = S.tl.sim, L = sim.leader();
    switch (a) {
      case 'killLeader': if (L === null) return app.toast('There is no leader to kill right now'); return app.cmd({ t: 'kill', id: L, disk: 'random' });
      case 'killRandom': { const al = sim.aliveIds(); if (!al.length) return; return app.cmd({ t: 'kill', id: al[Math.floor(Math.random() * al.length)], disk: 'random' }); }
      case 'restart': { const d = sim.ids.filter((i) => !sim.nodes[i].alive); if (!d.length) return app.toast('Nothing is down'); for (const id of d) app.cmd({ t: 'start', id }); return; }
      case 'timeout': { const al = sim.aliveIds().filter((i) => i !== L && sim.nodes[i].raft.isMember()); if (!al.length) return; return app.cmd({ t: 'timeout', id: al[Math.floor(Math.random() * al.length)] }); }
      case 'snapshot': for (const id of sim.aliveIds()) app.cmd({ t: 'snapshot', id }); return;
      case 'partLeader': if (L === null) return app.toast('There is no leader to cut off'); return app.cmd({ t: 'isolate', id: L });
      case 'split': { const m = members(); if (m.length < 2) return; const k = Math.floor(m.length / 2); const first = (L !== null ? [L].concat(m.filter((x) => x !== L)) : m).slice(0, k); return app.cmd({ t: 'partition', groups: [first, sim.ids.filter((i) => first.indexOf(i) < 0)] }); }
      case 'heal': return app.cmd({ t: 'heal' });
      case 'monkey': return app.cmd({ t: 'monkey', on: !sim.monkey.on, opts: { every: +$('#aMonkeyRate').value, membership: true } });
      case 'workload': return app.cmd({ t: 'workload', on: !sim.wl.on, opts: { every: 220, nClients: 3 } });
      default: return null;
    }
  };

  function closeMenu() { if (S.menu) { S.menu.remove(); S.menu = null; } }
  function openMenu(html, x, y, onPick) {
    closeMenu(); const card = $('#ringCard'), m = document.createElement('div'); m.className = 'menu'; m.innerHTML = html; card.appendChild(m);
    const w = m.offsetWidth, h = m.offsetHeight; m.style.left = clamp(x + 10, 6, card.clientWidth - w - 6) + 'px'; m.style.top = clamp(y - 10, 6, card.clientHeight - h - 6) + 'px';
    m.addEventListener('pointerdown', (e) => e.stopPropagation()); m.addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (b) { onPick(b.dataset.k); closeMenu(); } });
    S.menu = m;
  }
  function nodeMenu(id, x, y) {
    const sim = S.tl.sim, n = sim.nodes[id], r = n.raft; S.sel = id;
    let h = '<h3>S' + id + ' &middot; ' + (n.alive ? r.role : 'down') + ' &middot; term ' + r.term + '</h3>';
    if (n.alive) h += '<button data-k="kill">Crash (random disk fate)</button><button data-k="killLose">Crash, losing unsynced writes</button><button data-k="timeout">Force election timeout</button><button data-k="snapshot">Take a snapshot now</button><button data-k="isolate">Isolate from the others</button><hr><button data-k="slowc">Clock runs slow (0.5x)</button><button data-k="fastc">Clock runs fast (2x)</button><button data-k="normc">Clock normal</button>';
    else h += '<button data-k="start">Restart from disk</button>';
    h += '<hr>' + (r.isMember() ? '<button data-k="remove" class="danger">Remove from the cluster</button>' : '<button data-k="add">Add to the cluster</button>');
    openMenu(h, x, y, (k) => {
      const c = { kill: { t: 'kill', id, disk: 'random' }, killLose: { t: 'kill', id, disk: 'lose' }, timeout: { t: 'timeout', id }, snapshot: { t: 'snapshot', id }, isolate: { t: 'isolate', id }, start: { t: 'start', id }, slowc: { t: 'skew', id, rate: 0.5 }, fastc: { t: 'skew', id, rate: 2 }, normc: { t: 'skew', id, rate: 1 }, remove: { t: 'remove', id }, add: { t: 'add', id } }[k];
      if (c) { const ok = app.cmd(c); if ((k === 'add' || k === 'remove') && ok === false) app.toast('The change was refused (no leader yet, or another change is in flight)'); }
    });
  }
  function linkMenu(a, b, x, y) {
    openMenu('<h3>link S' + a + ' &harr; S' + b + '</h3><button data-k="cut">Cut both ways</button><button data-k="ab">Cut S' + a + ' &rarr; S' + b + ' only</button><button data-k="ba">Cut S' + b + ' &rarr; S' + a + ' only</button><button data-k="slow">Slow it down (x8)</button><button data-k="loss">Make it lossy (40%)</button><hr><button data-k="fix">Restore this link</button>', x, y, (k) => {
      const net = S.tl.sim.net;
      if (k === 'cut') app.cmd({ t: 'cut', from: a, to: b, both: true }); else if (k === 'ab') app.cmd({ t: 'cut', from: a, to: b, both: false }); else if (k === 'ba') app.cmd({ t: 'cut', from: b, to: a, both: false });
      else if (k === 'slow') app.cmd({ t: 'slow', a, b, factor: 8 }); else if (k === 'loss') app.cmd({ t: 'linkLoss', a, b, p: 0.4 });
      else { if (net.cut.has(a + '>' + b)) app.cmd({ t: 'uncut', from: a, to: b, both: true }); if (net.cut.has(b + '>' + a)) app.cmd({ t: 'uncut', from: b, to: a, both: false }); app.cmd({ t: 'slow', a, b, factor: 1 }); app.cmd({ t: 'linkLoss', a, b, p: 0 }); }
    });
  }

  // ================================================================== canvases
  const cv = { ring: $('#ring'), logs: $('#logs'), tl: $('#tl') };
  const ctx = {}; for (const k in cv) ctx[k] = cv[k].getContext('2d');
  const dims = { ring: { w: 0, h: 0 }, logs: { w: 0, h: 0 }, tl: { w: 0, h: 0 } };
  let dpr = 1;
  function fit(k, w, h) {
    const c = cv[k], d = dims[k]; dpr = Math.min(2, window.devicePixelRatio || 1);
    if (d.w !== w || d.h !== h || d.dpr !== dpr) { d.w = w; d.h = h; d.dpr = dpr; c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); c.style.height = k === 'ring' ? '' : h + 'px'; }
    ctx[k].setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  const activeIds = () => { const sim = S.tl.sim; return sim.ids.filter((id) => { const r = sim.nodes[id].raft; return r.isMember() || r.lastIndex() > 0 || r.snap.index > 0 || sim.nodes[id].disk.durable.term > 0; }); };

  function draw() {
    const sim = S.tl.sim, pal = S.pal, rc = $('#ringCard');
    const w = rc.clientWidth, h = rc.clientHeight; if (w < 20 || h < 20) return;
    fit('ring', w, h);
    ringL = Render.drawRing(ctx.ring, w, h, { sim, T: S.T, pal, ids: sim.ids, sel: S.sel, hover: S.hover, cut: S.cut, linkHover: S.linkHover, reduced, cap: !!S.capOn || !document.getElementById('banner').hidden, pending: sim.history.reduce((a, x) => a + (x.ret === null && !x.gaveUp ? 1 : 0), 0) });
    if (S.gLast !== S.tl.cursor || S.dirty) {
      S.gLast = S.tl.cursor; const ids = activeIds();
      const lw = $('.logs-card').clientWidth, lh = Math.max(60, 30 + ids.length * 22); fit('logs', lw, lh);
      logsHit = Render.drawLogs(ctx.logs, lw, lh, { sim, pal, ids, hover: S.logHover });
      const tw = $('.tl-card').clientWidth, th = 36 + ids.length * 14 + 6; fit('tl', tw, th);
      tlHit = Render.drawTimeline(ctx.tl, tw, th, { pal, ids, segs: S.segs, now: sim.now, cursorT: sim.now, tMax: Math.max(S.tl.log.length ? S.tl.log[S.tl.log.length - 1].t : 0, sim.now), marks: S.marks, viol: S.viol ? S.viol.t : null });
      S.dirty = false;
    }
  }

  // ================================================================== pointer input on the ring
  const tip = document.createElement('div'); tip.className = 'tip'; tip.hidden = true; document.body.appendChild(tip);
  const showTip = (html, x, y) => { if (S.menu) return; tip.innerHTML = html; tip.hidden = false; const w = tip.offsetWidth, h = tip.offsetHeight; tip.style.left = clamp(x + 14, 4, innerWidth - w - 4) + 'px'; tip.style.top = clamp(y + 14, 4, innerHeight - h - 4) + 'px'; };
  const hideTip = () => { tip.hidden = true; };
  function nodeTip(id) {
    const sim = S.tl.sim, n = sim.nodes[id], r = n.raft; const kv = Object.keys(r.sm.kv).sort().slice(0, 5).map((k) => k + '=' + r.sm.kv[k]).join(' ');
    return '<b>S' + id + '</b> ' + (n.alive ? r.role : 'DOWN') + (r.isMember() ? '' : ' (not a member)') + '<br>term ' + r.term + ' &middot; voted ' + (r.votedFor ? 'S' + r.votedFor : 'nobody') + ' &middot; leader ' + (r.leaderId ? 'S' + r.leaderId : '?') + '<br>log ' + r.lastIndex() + ' &middot; commit ' + r.commitIndex + ' &middot; applied ' + r.lastApplied + (r.snap.index ? ' &middot; snap ' + r.snap.index : '') + '<br>config {' + r.config.join(',') + '}' + (kv ? '<br>kv ' + kv : '') + (n.disk.pending.length ? '<br><b>fsync in progress</b>' : '');
  }
  const ring = cv.ring; let down = null;
  const pt = (e) => { const r = ring.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  ring.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !ringL) return; closeMenu(); const p = pt(e), sim = S.tl.sim;
    down = { x: p.x, y: p.y, node: Render.hitNode(ringL, sim.ids, p.x, p.y), link: null, moved: false, id: e.pointerId };
    if (down.node === null) down.link = Render.hitLink(ringL, sim.ids, p.x, p.y);
    try { ring.setPointerCapture(e.pointerId); } catch (er) { /* synthetic events */ }
  });
  ring.addEventListener('pointermove', (e) => {
    if (!ringL) return; const p = pt(e), sim = S.tl.sim;
    if (down) {
      if (!down.moved && Math.hypot(p.x - down.x, p.y - down.y) > 8 && down.node === null && !down.link) down.moved = true;
      if (down.moved) { S.cut = { x1: down.x, y1: down.y, x2: p.x, y2: p.y }; hideTip(); }
      return;
    }
    const n = Render.hitNode(ringL, sim.ids, p.x, p.y), l = n === null ? Render.hitLink(ringL, sim.ids, p.x, p.y) : null;
    S.hover = n; S.linkHover = l; ring.style.cursor = n !== null || l ? 'pointer' : 'crosshair';
    if (n !== null) showTip(nodeTip(n), e.clientX, e.clientY); else if (l) showTip('<b>S' + l.a + ' &harr; S' + l.b + '</b><br>click to cut, slow or degrade this link', e.clientX, e.clientY); else hideTip();
  });
  ring.addEventListener('pointerleave', () => { if (!down) { S.hover = null; S.linkHover = null; hideTip(); } });
  const finish = (e, cancel) => {
    if (!down) return; const d = down; down = null; S.cut = null; try { ring.releasePointerCapture(d.id); } catch (er) { /* ignore */ }
    if (cancel) return; const p = pt(e), sim = S.tl.sim;
    if (d.moved) {
      const c = { x1: d.x, y1: d.y, x2: p.x, y2: p.y }, sides = Render.sidesOf(ringL, sim.ids, c);
      if (sides[0].length && sides[1].length) { app.cmd({ t: 'partition', groups: sides }); app.toast('Partitioned {' + sides[0].map((i) => 'S' + i).join(',') + '} from {' + sides[1].map((i) => 'S' + i).join(',') + '}'); }
      return;
    }
    if (d.node !== null) nodeMenu(d.node, p.x, p.y); else if (d.link) linkMenu(d.link.a, d.link.b, p.x, p.y); else S.sel = null;
  };
  ring.addEventListener('pointerup', (e) => finish(e, false)); ring.addEventListener('pointercancel', (e) => finish(e, true));
  // log strip tooltips
  cv.logs.addEventListener('pointermove', (e) => {
    if (!logsHit) return; const r = cv.logs.getBoundingClientRect(), c = logsHit.hit(e.clientX - r.left, e.clientY - r.top);
    const prev = S.logHover; S.logHover = c ? { id: c.id, idx: c.idx } : null; if ((prev && prev.idx) !== (S.logHover && S.logHover.idx) || (prev && prev.id) !== (S.logHover && S.logHover.id)) S.dirty = true;
    if (!c) return hideTip();
    const en = S.tl.sim.nodes[c.id].raft.entry(c.idx); if (!en) return hideTip();
    const txt = en.type === 'cmd' ? en.data.client + '#' + en.data.seq + ' ' + en.data.op.t + ' ' + en.data.op.k + (en.data.op.v !== undefined && en.data.op.v !== null ? '=' + en.data.op.v : '') : en.type === 'config' ? 'config {' + en.data.members.join(',') + '}' : 'no-op (start of term)';
    showTip('<b>S' + c.id + '</b> index ' + c.idx + ' &middot; term ' + en.term + '<br>' + txt + '<br>' + (c.idx <= S.tl.sim.nodes[c.id].raft.commitIndex ? 'committed' : 'not yet committed'), e.clientX, e.clientY);
  });
  cv.logs.addEventListener('pointerleave', () => { hideTip(); if (S.logHover) { S.logHover = null; S.dirty = true; } });
  // timeline scrubbing
  let tlDown = false;
  const tlSeek = (e) => { if (!tlHit) return; const r = cv.tl.getBoundingClientRect(), t = tlHit.timeAt(e.clientX - r.left), log = S.tl.log; let lo = 0, hi = log.length; while (lo < hi) { const m = (lo + hi) >> 1; if (log[m].t < t) lo = m + 1; else hi = m; } S.seekReq = lo; };
  cv.tl.addEventListener('pointerdown', (e) => { tlDown = true; try { cv.tl.setPointerCapture(e.pointerId); } catch (er) { /* ignore */ } tlSeek(e); });
  cv.tl.addEventListener('pointermove', (e) => { if (tlDown) tlSeek(e); });
  cv.tl.addEventListener('pointerup', () => { tlDown = false; });

  // ================================================================== header, transport, tabs
  function setTab(t, quiet) {
    S.tab = t; for (const b of document.querySelectorAll('.tab')) b.setAttribute('aria-selected', b.dataset.tab === t ? 'true' : 'false');
    for (const p of document.querySelectorAll('.pane')) p.hidden = p.id !== 'p-' + t;
    S.evDirty = true; S.linSig = ''; if (!quiet) refreshSoon();
  }
  $('#tabbar').addEventListener('click', (e) => { const b = e.target.closest('.tab'); if (b) setTab(b.dataset.tab); });
  $('#scn').onchange = () => app.loadScenario($('#scn').value);
  $('#seed').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { const v = parseInt($('#seed').value, 10); if (isFinite(v)) app.loadScenario(S.sc.id, v); } });
  $('#seed').addEventListener('change', () => { const v = parseInt($('#seed').value, 10); if (isFinite(v) && v !== S.cfg.seed) app.loadScenario(S.sc.id, v); });
  $('#reseed').onclick = () => app.loadScenario(S.sc.id, 1 + Math.floor(Math.random() * 99999));
  $('#brand').onclick = (e) => { e.preventDefault(); app.loadScenario('free'); };
  $('#themeBtn').onclick = app.toggleTheme;
  const helpEl = $('#help'); const toggleHelp = (v) => { helpEl.hidden = v === undefined ? !helpEl.hidden : !v; if (!helpEl.hidden) $('#helpClose').focus(); };
  $('#helpBtn').onclick = () => toggleHelp(); $('#helpClose').onclick = () => toggleHelp(false); helpEl.addEventListener('pointerdown', (e) => { if (e.target === helpEl) toggleHelp(false); });
  $('#bPlay').onclick = () => { if (S.viol && S.tl.live) return app.toast('Halted on a violation. Scrub back to branch, or load a scenario.'); S.playing = !S.playing; syncPlay(); };
  $('#bStep').onclick = stepOne; $('#bBack').onclick = stepBack; $('#bSkip').onclick = skip;
  $('#speed').addEventListener('input', () => { S.speed = speedFrom(+$('#speed').value); $('#speedOut').textContent = fmtSpeed(S.speed); $('#speed').style.setProperty('--fill', $('#speed').value + '%'); });
  let scrubBusy = false;
  let scrubT = 0;
  $('#scrub').addEventListener('input', () => { S.seekReq = +$('#scrub').value; scrubBusy = true; clearTimeout(scrubT); scrubT = setTimeout(() => { scrubBusy = false; }, 500); });
  $('#scrub').addEventListener('change', () => { scrubBusy = false; });
  $('#liveBtn').onclick = () => { S.tl.seek(S.tl.total); S.T = S.tl.sim.now; if (!S.viol) { S.playing = true; syncPlay(); } S.dirty = true; S.evDirty = true; S.linSig = ''; };
  $('#bannerGo').onclick = () => { if (S.viol) app.seek(Math.max(0, S.viol.event)); };
  document.addEventListener('pointerdown', (e) => { if (S.menu && !S.menu.contains(e.target) && e.target !== ring) closeMenu(); });

  document.addEventListener('keydown', (e) => {
    const tg = e.target && e.target.tagName; if (tg === 'INPUT' || tg === 'TEXTAREA' || (tg === 'SELECT' && e.key.length === 1 && e.key !== '?')) { if (e.key === 'Escape') e.target.blur(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === 'Escape') { if (!helpEl.hidden) toggleHelp(false); closeMenu(); return; }
    if (k === '?') { toggleHelp(); e.preventDefault(); return; }
    if (!helpEl.hidden) return;
    if (k === ' ') { e.preventDefault(); $('#bPlay').click(); }
    else if (k === '.') stepOne(); else if (k === ',') stepBack(); else if (k === 's' || k === 'S') skip();
    else if (k === '[' || k === ']') { const x = clamp(+$('#speed').value + (k === ']' ? 6 : -6), 0, 100); $('#speed').value = x; $('#speed').dispatchEvent(new Event('input')); }
    else if (k === 'l' || k === 'L') $('#liveBtn').click();
    else if (k === 'k' || k === 'K') app.action('killLeader'); else if (k === 'r' || k === 'R') app.action('restart'); else if (k === 'h' || k === 'H') app.action('heal');
    else if (k === 'p' || k === 'P') app.action('partLeader'); else if (k === 'c' || k === 'C') app.action('monkey'); else if (k === 'w' || k === 'W') app.action('workload');
    else if (k === 'd' || k === 'D') app.toggleTheme(); else if (/^[1-5]$/.test(k)) setTab(['story', 'chaos', 'client', 'checks', 'events'][+k - 1]);
  });

  // ================================================================== periodic refresh of the DOM parts
  const INV_ICON = { ok: '<svg viewBox="0 0 12 12"><path d="M2.5 6.5l2.4 2.4 4.6-5"/></svg>', bad: '<svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9"/></svg>', unk: '<svg viewBox="0 0 12 12"><path d="M6 3v4M6 9.3v.1"/></svg>' };
  function refreshInv() {
    const sim = S.tl.sim, sum = sim.mon.summary(), rows = [];
    for (const s of sum) rows.push({ name: s.name, ct: s.checks, st: s.violation ? 'bad' : 'ok', tip: s.violation ? s.violation.msg : s.desc });
    const lr = S.linRes; rows.push({ name: 'Linearizability', ct: lr ? lr.ops : 0, st: !lr || lr.ok === true ? 'ok' : lr.ok === false ? 'bad' : 'unk', wide: true, tip: lr && lr.ok === false ? 'Client history is not linearizable' : 'Client histories are searched for a valid single-copy order' });
    const html = rows.map((r) => '<div class="row ' + (r.st === 'bad' ? 'bad' : r.st === 'unk' ? 'unk' : '') + (r.wide ? ' wide' : '') + '" title="' + r.tip.replace(/"/g, '&quot;') + '"><span class="dot">' + INV_ICON[r.st] + '</span><span class="nm">' + r.name + '</span><span class="ct">' + (r.ct >= 1000 ? (r.ct / 1000).toFixed(r.ct >= 10000 ? 0 : 1) + 'k' : r.ct) + '</span></div>').join('');
    if (html !== S.invHtml) { S.invHtml = html; $('#invRows').innerHTML = html; }
    return sum;
  }
  function computeLin(force) {
    const sim = S.tl.sim, h = sim.history, done = h.reduce((a, x) => a + (x.ret !== null ? 1 : 0), 0), sig = h.length + ':' + done + ':' + S.tl.cursor;
    const t = performance.now(); if (sig === S.linSig || (!force && t - S.linAt < 450 && S.tl.live)) return; S.linSig = sig; S.linAt = t;
    S.linRes = h.length ? Lin.check(h, { budget: 500000 }) : null;
    S.badOps = new Set(S.linRes && S.linRes.failure ? S.linRes.failure.ops.map((o) => o.id) : []);
  }
  let lastRefresh = 0;
  function refresh(now) {
    if (now - lastRefresh < 140) return; lastRefresh = now;
    const tl = S.tl, sim = tl.sim;
    computeLin(); const sum = refreshInv();
    const L = sim.leader(), maxTerm = Math.max.apply(null, sim.ids.map((i) => sim.nodes[i].raft.term));
    const lc = $('#leaderChip'); lc.classList.toggle('lead', L !== null); const vNow = !!S.viol && tl.cursor >= S.viol.event; lc.classList.toggle('bad', vNow); $('#leaderTxt').textContent = vNow ? 'violation' : L !== null ? 'S' + L + ' leads term ' + sim.nodes[L].raft.term : 'no leader (term ' + maxTerm + ')';
    if (S.viol) { const ahead = tl.cursor < S.viol.event; const b = $('#banner b'); const w = ahead ? 'violation ahead' : 'violation'; if (b.textContent !== w) b.textContent = w; }
    const hx = sim.traceHash.slice(0, 8); if (hx !== S.hashShown) { S.hashShown = hx; $('#hashTxt').textContent = 'trace ' + hx + ' · ' + sim.nEvents.toLocaleString('en') + ' ev'; }
    const sc = $('#scrub'); if (!scrubBusy) { sc.max = tl.total; sc.value = tl.cursor; sc.style.setProperty('--fill', (tl.total ? tl.cursor / tl.total * 100 : 0) + '%'); }
    $('#pos').innerHTML = '<b>' + tl.cursor.toLocaleString('en') + '</b> / ' + tl.total.toLocaleString('en') + ' &middot; ' + (sim.now / 1000).toFixed(2) + ' s';
    const lb = $('#liveBtn'), live = tl.live; lb.className = 'livebtn ' + (live ? 'live' : 'past'); lb.textContent = live ? 'LIVE' : 'PAST';
    // caption: the latest scripted note at or before the cursor
    let cap = ''; for (let i = tl.cmds.length - 1; i >= 0; i--) { const c = tl.cmds[i]; if (c.at <= tl.cursor && c.cmd.t === 'note') { cap = c.cmd.text; break; } } if ($('#caption').textContent !== cap) $('#caption').textContent = cap; S.capOn = !!cap;
    const nt = sim.net, st = $('#stats'); const sh = '<span>sent</span><b>' + nt.sent.toLocaleString('en') + '</b><span>delivered</span><b>' + nt.delivered.toLocaleString('en') + '</b><span>dropped</span><b>' + nt.dropped.toLocaleString('en') + '</b><span>duplicated</span><b>' + nt.duplicated.toLocaleString('en') + '</b><span>elections won</span><b>' + sim.mon.checks.election + '</b><span>snapshots</span><b>' + sim.mon.snapshots + '</b>'; if (sh !== S.statsHtml) { S.statsHtml = sh; st.innerHTML = sh; }
    if (S.tab === 'story') P.story(S.sc, S.script);
    else if (S.tab === 'chaos') P.chaos();
    else if (S.tab === 'client') P.client(S.badOps);
    else if (S.tab === 'checks') { if (S.checksSig !== S.linSig + ':' + sum.map((s) => s.checks > 0 ? 1 : 0).join('') + (S.viol ? 'v' : '')) { S.checksSig = S.linSig + ':' + sum.map((s) => s.checks > 0 ? 1 : 0).join('') + (S.viol ? 'v' : ''); P.checks(S.linRes, sim.history, sum); } else P.invDesc(sum); }
    else if (S.tab === 'events') { P.events(S.evAll, tl.cursor, tl.live && S.playing); S.evDirty = false; }
    $('#nClient').textContent = sim.history.length ? String(sim.history.length) : '';
  }
  function refreshSoon() { lastRefresh = 0; }

  // ================================================================== main loop
  function frame(ts) {
    const dt = Math.min(80, ts - (S.last || ts)); S.last = ts;
    const tl = S.tl;
    try {
      if (S.seekReq !== null) { const k = S.seekReq; S.seekReq = null; app.seek(k); }
      else if (S.playing && !tl.halted) {
        S.T += dt * S.speed; if (S.T < tl.sim.now - 2000) S.T = tl.sim.now;
        const ta = performance.now(); const n = advance(S.T, 500); if (n) S.dirty = true; const pf = S.perf || (S.perf = { draw: 0, refresh: 0, adv: 0, n: 0 }); pf.adv += performance.now() - ta;
      }
      const t1 = performance.now(); draw(); const t2 = performance.now(); refresh(ts); const t3 = performance.now(); const pf = S.perf || (S.perf = { draw: 0, refresh: 0, adv: 0, n: 0 }); pf.draw += t2 - t1; pf.refresh += t3 - t2; pf.n++;
    } catch (err) { console.error(err); S.playing = false; }
    requestAnimationFrame(frame);
  }

  // ================================================================== boot
  P = Q.Panels.init(app); app.P = P;
  new ResizeObserver(() => { S.dirty = true; }).observe($('#main'));
  fillPicker();
  const qs = new URLSearchParams(location.search); const sid = qs.get('s'), sd = qs.get('seed');
  app.loadScenario(Scn.byId(sid) ? sid : 'free', sd && isFinite(parseInt(sd, 10)) ? parseInt(sd, 10) : undefined);
  const tabQ = qs.get('tab'); if (tabQ && ['story', 'chaos', 'client', 'checks', 'events'].indexOf(tabQ) >= 0) setTab(tabQ);
  if (qs.get('paused')) { S.playing = false; syncPlay(); }
  requestAnimationFrame(frame);
})();
