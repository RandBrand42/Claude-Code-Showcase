/* KERNEL - app.js : the debugger front end. One Session owns the VM; every user action (step, run, scrub, collect, edit) mutates it and calls render(),
 * which projects the machine state onto the panels: editor pointer, console, animated call stack, variables, bytecode + operand stack, heap graph, timeline. */
(function () {
  'use strict';
  const K = window.Kernel, Ref = K.builtins.Ref, MODE = K.MODE;
  const $ = (s, r) => (r || document).querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const SPEEDS = [1, 2, 5, 10, 30, 60, 150, 400, 1500, 6000, 40000, 0];
  const speedLabel = (i) => (SPEEDS[i] === 0 ? 'MAX' : SPEEDS[i] >= 1000 ? SPEEDS[i] / 1000 + 'k/s' : SPEEDS[i] + '/s');
  const STORE = 'kernel.v1';

  const S = {
    prog: null, edits: {}, vm: null, program: null, errors: [], playing: false, speed: 5, sel: null, gc: null, autoplay: false, dirty: false,
    bps: new Set(), prevSteps: 0, prevFn: -1, prevPc: -1, seenGC: 0, last: { vars: new Map() }, tipHidden: {}, lastDiagKey: '', compileTimer: 0, raf: 0, t0: 0, acc: 0,
  };

  // ------------------------------------------------------------ persistence
  const load = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; } };
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify({ prog: S.prog && S.prog.id, speed: S.speed, edits: S.edits, tipHidden: S.tipHidden })); } catch (e) { /* storage unavailable */ } };

  // ------------------------------------------------------------ elements
  const ui = {};
  for (const id of ['prog', 'status', 'statusText', 'speed', 'speedOut', 'bRestart', 'bBack', 'bBackI', 'bPlay', 'bFwdI', 'bIn', 'bOver', 'bOut', 'bEnd', 'timeline', 'tlmark', 'stepNow', 'stepMax', 'tipbar', 'tipText', 'tipClose',
    'editor', 'diagbar', 'srcMeta', 'bFormat', 'console', 'outMeta', 'frames', 'stackMeta', 'vars', 'varsMeta', 'bc', 'bcMeta', 'ostack', 'heapMeta', 'gcAuto', 'gcThr', 'gcThrOut', 'bFit', 'bGC', 'graph', 'graphHost',
    'gcbar', 'gcPhase', 'gcProg', 'gcN', 'gcSkip', 'gempty', 'gtip', 'help', 'helpBtn', 'helpClose', 'toast', 'tabs', 'grid', 'brand']) ui[id] = document.getElementById(id);

  let toastTimer = 0;
  function toast(msg) { ui.toast.textContent = msg; ui.toast.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => ui.toast.classList.remove('on'), 2200); }
  const fill = (input) => { const min = +input.min || 0, max = +input.max || 0; input.style.setProperty('--fill', (max > min ? ((input.value - min) / (max - min)) * 100 : 0) + '%'); };

  // ------------------------------------------------------------ editor + graph
  const editor = new K.Editor(ui.editor, {
    onChange: () => { S.dirty = true; pause(); scheduleCompile(); },
    onBreakpoints: (set) => { S.bps = set; },
  });
  const graph = new K.HeapGraph(ui.graph, { onHover: hoverNode });

  function hoverNode(n, x, y) {
    const tip = ui.gtip;
    if (!n || !S.vm) { tip.hidden = true; return; }
    const o = S.vm.heap.objs.get(n.id); if (!o) { tip.hidden = true; return; }
    tip.hidden = false; tip.textContent = '';
    const b = el('b', '', (n.label || o.t).toUpperCase() + '  #' + n.id); tip.appendChild(b);
    tip.appendChild(document.createTextNode(S.vm.show(new Ref(n.id), 3, 14)));
    const w = 350, left = Math.min(x + 16, window.innerWidth - w - 8);
    tip.style.left = Math.max(8, left) + 'px'; tip.style.top = Math.min(y + 18, window.innerHeight - 90) + 'px';
  }

  // ------------------------------------------------------------ program loading
  function fillPicker() {
    ui.prog.innerHTML = '';
    for (const p of K.programs.list) { const o = el('option', '', p.title + '  ·  ' + p.short); o.value = p.id; ui.prog.appendChild(o); }
  }
  function openProgram(id, autoplay) {
    const p = K.programs.byId(id) || K.programs.list[0];
    S.prog = p; ui.prog.value = p.id; S.bps = new Set(); editor.setBreakpoints(S.bps);
    editor.setValue(S.edits[p.id] != null ? S.edits[p.id] : p.src);
    ui.bFormat.disabled = S.edits[p.id] == null;
    ui.gcThr.value = (p.opts && p.opts.gcThreshold) || 256; ui.gcAuto.checked = true; ui.gcThrOut.textContent = ui.gcThr.value; fill(ui.gcThr);
    showTip();
    restart();
    if (autoplay) { S.autoplay = true; setTimeout(() => { if (S.autoplay && S.vm && S.vm.status === 'ready') play(); }, 650); }
    save();
  }
  function showTip() {
    const p = S.prog, hide = S.tipHidden[p.id];
    ui.tipbar.hidden = !!hide; ui.tipText.textContent = p.tip; ui.tipText.title = p.tip;
  }

  /** Compile the editor text and (re)create the VM at the first statement. */
  function restart() {
    stopAll();
    const src = editor.value, res = K.compile(src);
    S.errors = res.errors; S.sel = null; S.last.vars = new Map(); S.lastDiagKey = '';
    if (!res.ok) { S.vm = null; S.program = null; render(); return; }
    const opts = { record: true, snapEvery: 256, gcAuto: ui.gcAuto.checked, gcThreshold: +ui.gcThr.value };
    S.program = res.program; S.vm = new K.VM(res.program, opts);
    S.vm.stepLine(MODE.IN, true); S.start = S.vm.steps;      // the first statement is where "start" is
    S.prevSteps = S.vm.steps; S.prevFn = -1; S.seenGC = S.vm.gcCount; S.dirty = false;
    graph.clear(); render();
  }
  function scheduleCompile() {
    clearTimeout(S.compileTimer);
    S.compileTimer = setTimeout(() => {
      const res = K.compile(editor.value);
      S.errors = res.errors;
      if (res.ok) {
        if (S.prog) { if (editor.value === S.prog.src) delete S.edits[S.prog.id]; else S.edits[S.prog.id] = editor.value; ui.bFormat.disabled = S.edits[S.prog.id] == null; save(); }
        restart();
      } else render();
    }, 380);
  }

  // ------------------------------------------------------------ transport
  function stopAll() { S.playing = false; cancelAnimationFrame(S.raf); if (S.gc) { clearTimeout(S.gc.timer); S.gc = null; graph.setGC(null); ui.gcbar.hidden = true; } }
  function pause() { if (S.playing) { S.playing = false; cancelAnimationFrame(S.raf); render(); } S.autoplay = false; }
  const ready = () => S.vm && S.vm.status === 'ready' && !S.gc && !S.errors.length;
  function play() {
    if (!ready()) return;
    S.playing = true; S.t0 = performance.now(); S.acc = 0; render();
    S.raf = requestAnimationFrame(playTick);
  }
  function playTick(t) {
    if (!S.playing) return;
    const vm = S.vm, dt = Math.min(100, t - S.t0); S.t0 = t;
    const ips = SPEEDS[S.speed], ctl = { mode: MODE.CONT, depth0: 0, bps: S.bps.size ? S.bps : null };
    let r = 'max';
    if (ips === 0) { const t1 = performance.now(); do { r = vm.run(40000, ctl); } while (r === 'max' && performance.now() - t1 < 11); }
    else { S.acc += (ips * dt) / 1000; const n = Math.floor(S.acc); S.acc -= n; if (n > 0) r = vm.run(n, ctl); }
    if (r === 'break') { S.playing = false; toast('Breakpoint hit at line ' + vm.current().line); }
    else if (r === 'done' || r === 'error') S.playing = false;
    render();
    if (S.playing) S.raf = requestAnimationFrame(playTick);
  }
  function togglePlay() { S.autoplay = false; if (S.playing) pause(); else play(); }
  function act(fn) { S.autoplay = false; if (S.gc) return; if (S.playing) { S.playing = false; cancelAnimationFrame(S.raf); } if (!S.vm || S.errors.length) return; fn(S.vm); S.sel = null; render(); }
  const stepIn = () => act((vm) => { if (vm.status === 'ready') vm.stepLine(MODE.IN); });
  const stepOver = () => act((vm) => { if (vm.status === 'ready') vm.stepLine(MODE.OVER); });
  const stepOut = () => act((vm) => { if (vm.status === 'ready') vm.stepLine(vm.frames.length > 1 ? MODE.OUT : MODE.OVER); });
  const stepBack = () => act((vm) => { if (vm.steps > S.start) { vm.stepBack(false); if (vm.steps < S.start) vm.seek(S.start); } });
  const instr = (d) => act((vm) => { if (d > 0) { if (vm.status === 'ready') vm.stepInstr(); } else vm.seek(vm.steps - 1); });
  const toStart = () => act((vm) => { vm.seek(S.start); });
  const toEnd = () => { S.autoplay = false; if (!ready()) return; S.speed = SPEEDS.length - 1; ui.speed.value = S.speed; syncSpeed(); play(); };

  // ------------------------------------------------------------ garbage collection (animated, step by step)
  function collect() {
    S.autoplay = false;
    const vm = S.vm; if (!vm || S.gc || S.errors.length) return;
    if (S.playing) { S.playing = false; cancelAnimationFrame(S.raf); }
    const cyc = vm.gcBegin(), total = vm.heap.objs.size;
    if (!total) { toast('The heap is empty: nothing to collect'); return; }
    const per = Math.max(10, Math.min(95, 2600 / (total * 1.4)));
    S.gc = { cyc, total, timer: 0, hold: 0, white: 0, swept: 0, per: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 8 : per };
    ui.gcbar.hidden = false; graph.setGC({ colors: cyc.color, phase: 'mark' });
    render(); gcTick();
  }
  function gcTick() {
    const g = S.gc; if (!g) return;
    const cyc = g.cyc; let delay = g.per;
    if (cyc.phase === 'mark') {
      const r = cyc.stepMark();
      if (r === null) { g.white = cyc.sweepList.length; delay = 420; graph.setGC({ colors: cyc.color, phase: 'sweep' }); }
    } else {
      const r = cyc.stepSweep();
      if (r === null) return gcFinish();
      g.swept++; delay = g.per * 1.1;
    }
    paintGC(); renderHeap(true);
    g.timer = setTimeout(gcTick, delay);
  }
  function paintGC() {
    const g = S.gc, c = g.cyc, sweeping = c.phase !== 'mark';
    ui.gcPhase.textContent = sweeping ? 'SWEEP' : 'MARK'; ui.gcPhase.classList.toggle('sweep', sweeping);
    const p = sweeping ? 0.5 + 0.5 * (g.white ? g.swept / g.white : 1) : 0.5 * (g.total ? c.marked / Math.max(1, c.marked + c.gray.length - c.head) : 1);
    ui.gcProg.style.width = Math.round(p * 100) + '%';
    ui.gcN.textContent = sweeping ? g.swept + ' / ' + g.white + ' freed' : c.marked + ' reachable';
  }
  function gcFinish() {
    const g = S.gc; if (!g) return;
    clearTimeout(g.timer);
    const past = S.vm.steps < S.vm.maxStep, info = S.vm.userGC(g.cyc);
    S.gc = null; S.seenGC = S.vm.gcCount; graph.setGC(null); ui.gcbar.hidden = true;
    toast((past ? 'Later history discarded. ' : '') + (info.freed.length ? 'Collected ' + info.freed.length + ' unreachable object' + (info.freed.length === 1 ? '' : 's') + ', kept ' + info.marked : 'Nothing to free: all ' + info.marked + ' objects are reachable'));
    render();
  }

  // ------------------------------------------------------------ rendering
  function statusOf() {
    if (S.errors.length) return ['error', 'Fix errors'];
    const vm = S.vm; if (!vm) return ['', 'No program'];
    if (S.gc) return ['gc', 'Collecting'];
    if (vm.status === 'error') return ['error', 'Error'];
    if (vm.status === 'done') return ['done', 'Finished'];
    if (S.playing) return ['running', 'Running'];
    return ['paused', vm.steps <= S.start ? 'Ready' : 'Paused'];
  }
  function render() {
    const vm = S.vm, st = statusOf();
    ui.status.dataset.s = st[0]; ui.statusText.textContent = st[1];
    ui.grid.classList.toggle('stale', S.errors.length > 0);
    const live = !!vm && !S.errors.length;
    ui.bPlay.classList.toggle('on', S.playing); ui.bPlay.setAttribute('aria-label', S.playing ? 'Pause' : 'Run');
    const can = live && vm.status === 'ready' && !S.gc;
    ui.bPlay.disabled = !can; ui.bIn.disabled = !can; ui.bOver.disabled = !can; ui.bOut.disabled = !can; ui.bFwdI.disabled = !can; ui.bEnd.disabled = !can;
    const back = live && vm.steps > S.start && !S.gc;
    ui.bBack.disabled = !back; ui.bRestart.disabled = !back; ui.bBackI.disabled = !(live && vm.steps > vm.minStep && !S.gc);
    ui.bGC.disabled = !live || !!S.gc;
    renderEditor(); renderConsole(); renderStack(); renderVars(); renderBytecode(); renderHeap(false); renderTimeline();
    if (vm) { S.prevSteps = vm.steps; }
  }

  function renderEditor() {
    const vm = S.vm; let exec = null, frame = null, errLine = 0, diags = S.errors.map((e) => ({ line: e.line, col: e.col, len: e.len, message: e.message, kind: 'compile' }));
    if (vm && !S.errors.length) {
      if (vm.status === 'error' && vm.error) {
        const e = vm.error; exec = { line: e.line, col: e.col, kind: 'error' };
        diags = [{ line: e.line, col: e.col, len: K.tokenAt(editor.tokens, e.line, e.col), message: e.name + ': ' + e.message, kind: 'runtime' }];
      } else if (vm.status === 'ready') {
        const cur = vm.current(); exec = cur ? (cur.lib ? { kind: 'lib' } : { line: cur.line, col: cur.col, kind: 'now' }) : null;
        if (S.sel != null) { const cs = vm.callStack(); if (cs[S.sel] && S.sel < cs.length - 1) frame = { line: cs[S.sel].line }; }
      }
    }
    const key = JSON.stringify(diags);
    if (key !== S.lastDiagKey) { S.lastDiagKey = key; editor.setDiagnostics(diags); }
    editor.setExec(exec, frame, errLine);
    if (exec && exec.line) editor.revealLine(exec.line);
    // message bar under the editor
    const bar = ui.diagbar;
    if (diags.length) {
      const d = diags[0]; bar.hidden = false; bar.className = 'diagbar' + (d.kind === 'runtime' ? ' rt' : ''); bar.textContent = '';
      bar.append(el('b', '', d.kind === 'runtime' ? 'RUNTIME' : diags.length > 1 ? diags.length + ' ERRORS' : 'ERROR'), el('span', '', d.message), el('em', '', 'line ' + d.line + ':' + d.col));
      bar.onclick = () => { editor.focus(); editor.revealLine(d.line); };
    } else bar.hidden = true;
    const p = S.prog; ui.srcMeta.textContent = p ? p.title + (S.edits[p.id] != null ? '  ·  edited' : '') : '';
  }

  function renderConsole() {
    const vm = S.vm, box = ui.console; if (!vm) { box.textContent = ''; ui.outMeta.textContent = ''; return; }
    const out = vm.out, err = vm.status === 'error' ? vm.error : null, key = (vm.status) + (err ? err.message : '');
    const c = S.con || (S.con = { n: 0, key: '', vm: null });
    const append = c.vm === vm && out.length >= c.n && c.key === key;
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    if (!append) { box.textContent = ''; c.n = 0; }
    const from = append ? c.n : Math.max(0, out.length - 300);
    if (!append && out.length > 300) box.appendChild(el('div', 'note', '… ' + (out.length - 300) + ' earlier lines'));
    for (let i = from; i < out.length; i++) box.appendChild(el('div', 'ln', out[i]));
    c.n = out.length; c.vm = vm;
    if (!append || c.key !== key) {
      for (const x of box.querySelectorAll('.tail')) x.remove();
      if (err) {
        const e = el('div', 'errln tail'); e.append(el('b', '', err.name + ': '), document.createTextNode(err.message), el('em', '', 'line ' + err.line + ', column ' + err.col + (err.trace.length > 1 ? '  ·  in ' + err.trace.filter((t) => !t.lib).map((t) => t.name).slice(0, 4).join(' ← ') : '')));
        e.onclick = () => { editor.revealLine(err.line); }; box.appendChild(e);
      } else if (vm.status === 'done') box.appendChild(el('div', 'note ok tail', '● finished in ' + vm.steps.toLocaleString('en-US') + ' instructions'));
      c.key = key;
    }
    if (!out.length && !err && vm.status !== 'done') { if (!box.querySelector('.empty')) box.appendChild(el('div', 'empty tail', 'Program output appears here. print() writes a line per call.')); }
    else for (const x of box.querySelectorAll('.empty')) x.remove();
    if (atBottom || !append) box.scrollTop = box.scrollHeight;
    ui.outMeta.textContent = out.length ? out.length + (out.length === 1 ? ' line' : ' lines') : '';
  }

  // call stack: DOM nodes are reused by depth so pushes and pops animate
  const frameEls = [];
  function renderStack() {
    const vm = S.vm, box = ui.frames;
    if (!vm) { box.textContent = ''; frameEls.length = 0; ui.stackMeta.textContent = ''; return; }
    const cs = vm.status === 'done' ? [] : vm.callStack(), n = cs.length;
    ui.stackMeta.textContent = n ? 'depth ' + n : '';
    if (!box.querySelector('.base')) { box.textContent = ''; frameEls.length = 0; box.appendChild(el('div', 'base', 'STACK BASE')); }
    const room = Math.max(60, box.clientHeight - 34), dense = n > Math.floor(room / 54), MAXF = Math.max(4, Math.floor(room / (dense ? 30 : 54)));
    box.classList.toggle('dense', dense);
    // collapse the middle of absurdly deep stacks: keep main plus the newest frames
    const view = n > MAXF ? [cs[0]].concat(cs.slice(n - MAXF + 2)) : cs;
    const more = box.querySelector('.more');
    if (n > MAXF) { if (!more) box.insertBefore(el('div', 'more', ''), box.children[1]); box.querySelector('.more').textContent = '⋯ ' + (n - MAXF + 1) + ' more frames ⋯'; } else if (more) more.remove();
    const rows = box.querySelectorAll('.frame:not(.leave)');
    for (let i = 0; i < view.length; i++) {
      const f = view[i]; let e = rows[i];
      const isNew = !e;
      if (isNew) { e = el('div', 'frame enter'); e.append(el('span', 'fn'), el('span', 'at'), el('span', 'args')); e.addEventListener('click', () => { const idx = +e.dataset.i; S.sel = idx === vm.frames.length - 1 ? null : idx; render(); }); e.addEventListener('animationend', () => e.classList.remove('enter')); box.appendChild(e); }
      e.dataset.i = f.index;
      e.children[0].textContent = f.name === '<main>' ? 'main program' : f.name + '()';
      e.children[1].textContent = f.lib ? '' : 'line ' + f.line;
      e.children[2].innerHTML = ''; e.children[2].hidden = !f.args.length;
      f.args.forEach((a, k) => { if (k) e.children[2].append(', '); e.children[2].append(a.name + '=', el('b', '', a.text.length > 22 ? a.text.slice(0, 21) + '…' : a.text)); });
      const top = f.index === n - 1;
      e.classList.toggle('top', top); e.classList.toggle('lib', !!f.lib);
      e.classList.toggle('sel', S.sel === f.index);
    }
    for (let i = rows.length - 1; i >= view.length; i--) { const e = rows[i]; e.classList.remove('enter'); e.classList.add('leave'); setTimeout(() => e.remove(), 230); }
    if (!n) { if (!box.querySelector('.empty')) box.appendChild(el('div', 'empty', vm.status === 'done' ? 'The program has finished: the stack is empty.' : '')); } else for (const x of box.querySelectorAll('.empty')) x.remove();
  }

  // variables
  const vclass = (t) => (t === '(not yet defined)' ? 'dim' : t[0] === '"' ? 'str' : /^-?[0-9]/.test(t) || t === 'NaN' || /^-?Infinity$/.test(t) ? 'num' : t === 'true' || t === 'false' || t === 'null' ? 'kw' : /^<(fn|native)/.test(t) ? 'fnv' : 'ref');
  function varRow(key, name, text, value, kind) {
    const row = el('div', 'var'); const k = el('span', 'k' + (kind ? ' ' + kind : ''), name), v = el('span', 'v ' + vclass(text), text);
    row.append(k, v); v.title = text;
    const id = value instanceof Ref ? value.id : 0;
    if (id) { const p = el('span', 'id', '#' + id); row.append(p); row.addEventListener('mouseenter', () => graph.setFocus(id)); row.addEventListener('mouseleave', () => graph.setFocus(0)); p.addEventListener('click', () => { graph.setFocus(id); graph.fit(); }); }
    else row.append(el('span'));
    const prev = S.last.vars.get(key); if (prev !== undefined && prev !== text) row.classList.add('chg');
    S.last.next.set(key, text);
    return row;
  }
  function renderVars() {
    const vm = S.vm, box = ui.vars; S.last.next = new Map();
    const frag = document.createDocumentFragment();
    if (!vm) { box.textContent = ''; return; }
    const cs = vm.frames.length ? vm.callStack() : [], fi = S.sel != null && S.sel < cs.length ? S.sel : cs.length - 1;
    if (fi >= 0) {
      const f = cs[fi], locals = vm.activeLocals(fi);
      ui.varsMeta.textContent = f.name === '<main>' ? 'main program' : f.name + '()';
      const h = el('h3', '', f.name === '<main>' ? 'LOCALS' : 'LOCALS · ' + f.name.toUpperCase()); frag.append(h);
      if (!locals.length) frag.append(el('div', 'var', '')), frag.lastChild.append(el('span', 'v dim', 'no locals in scope here'));
      for (const l of locals) { const r = varRow('L' + f.fn + ':' + l.name, l.name, l.text, l.value, l.isThis ? 'this' : ''); if (l.cell) r.querySelector('.k').append(el('span', 'cellmark', '◆')); frag.append(r); }
    } else ui.varsMeta.textContent = vm.status === 'done' ? 'finished' : '';
    const gl = vm.globalsView();
    if (gl.length) {
      frag.append(el('h3', '', 'GLOBALS'));
      const data = gl.filter((g) => !/^<fn/.test(g.text)), fns = gl.filter((g) => /^<fn/.test(g.text));
      for (const g of data.concat(fns)) frag.append(varRow('G:' + g.name, g.name, g.text, g.value, 'glob'));
    }
    box.textContent = ''; box.append(frag);
    S.last.vars = S.last.next;
  }

  // bytecode
  let bcKey = '', bcRows = [], bcDis = [];
  function renderBytecode() {
    const vm = S.vm;
    if (!vm || !S.program) { ui.bc.textContent = ''; bcKey = ''; ui.bcMeta.textContent = ''; renderOStack(null, -1); return; }
    const cs = vm.frames.length ? vm.callStack() : [], fi = S.sel != null && S.sel < cs.length ? S.sel : cs.length - 1;
    if (fi < 0) { ui.bcMeta.textContent = 'finished'; for (const r of bcRows) r.classList.remove('cur'); renderOStack(null, -1); return; }
    const f = vm.frames[fi], proto = S.program.protos[f.fn], top = fi === vm.frames.length - 1, pcRef = top ? f.pc : Math.max(0, f.pc - 1);
    const key = (S.program === S.bcProgram ? 'p' : 'q') + f.fn;
    if (key !== bcKey || S.program !== S.bcProgram) {
      S.bcProgram = S.program; bcKey = key; bcDis = K.disasm(S.program, f.fn); bcRows = [];
      const frag = document.createDocumentFragment();
      for (const d of bcDis) {
        const r = el('div', 'bcr' + (d.stmt && !proto.lib ? ' st' : '') + (/^J|^FOR_NEXT|^TRY/.test(d.op) ? ' jump' : '')); r.setAttribute('role', 'listitem');
        r.append(el('span', 'pc', String(d.pc)), el('span', 'op', d.op), el('span', 'ar', d.arg), el('span', 'ln', proto.lib ? '' : String(d.line)));
        bcRows.push(r); frag.append(r);
      }
      ui.bc.textContent = ''; ui.bc.append(frag);
    }
    ui.bcMeta.textContent = (proto.name === '<main>' ? 'main' : proto.name) + (proto.lib ? ' (built-in)' : '') + '  ·  ' + proto.ops.length + ' instr';
    const was = ui.bc.querySelector('.cur');
    if (was) was.classList.remove('cur');
    const row = bcRows[pcRef];
    if (row) {
      row.classList.add('cur');
      if (S.playing === false || SPEEDS[S.speed] <= 150) {
        if (S.prevFn === f.fn && S.prevPc !== pcRef && S.prevSteps + 1 === vm.steps && bcRows[S.prevPc]) { const h = bcRows[S.prevPc]; h.classList.remove('hot'); void h.offsetWidth; h.classList.add('hot'); }
      }
      const bc = ui.bc, top0 = row.offsetTop, h = bc.clientHeight;
      if (top0 < bc.scrollTop + 20 || top0 > bc.scrollTop + h - 40) bc.scrollTop = Math.max(0, top0 - h * 0.4);
    }
    S.prevFn = f.fn; S.prevPc = pcRef;
    renderOStack(vm, fi);
  }
  const ostackEls = [];
  function renderOStack(vm, fi) {
    const box = ui.ostack;
    const temps = vm && fi >= 0 ? vm.temps(fi) : [];
    for (let i = 0; i < temps.length; i++) {
      let c = ostackEls[i];
      if (!c || !c.isConnected) { c = el('div', 'chip'); ostackEls[i] = c; box.appendChild(c); }
      const t = temps[i].text; if (c.textContent !== t) { c.textContent = t; c.title = t; c.classList.remove('chip'); void c.offsetWidth; c.classList.add('chip'); }
      c.className = 'chip ' + vclass(t) + (i === temps.length - 1 ? ' top' : '');
    }
    while (ostackEls.length > temps.length) { const c = ostackEls.pop(); if (c) c.remove(); }
    const empty = box.querySelector('.empty');
    if (!temps.length) { if (!empty) { const e = el('div', 'empty', 'empty'); box.appendChild(e); } } else if (empty) empty.remove();
  }

  // heap
  let heapStamp = 0;
  function renderHeap(force) {
    const vm = S.vm; if (!vm) { graph.clear(); ui.gempty.hidden = false; ui.heapMeta.textContent = ''; return; }
    const now = performance.now(), size = vm.heap.objs.size;
    if (!force && S.playing && size > 250 && now - heapStamp < 130) return;
    heapStamp = now;
    graph.setData(vm.heapGraph(), now);
    ui.gempty.hidden = size > 0;
    ui.heapMeta.textContent = size + (size === 1 ? ' object' : ' objects') + (vm.gcCount ? '  ·  ' + vm.gcCount + ' GC' : '');
    if (vm.lastGC && vm.gcCount !== S.seenGC) {
      if (vm.gcCount > S.seenGC && vm.lastGC.freed.length && !S.gc) toast('GC freed ' + vm.lastGC.freed.length + ' object' + (vm.lastGC.freed.length === 1 ? '' : 's'));
      S.seenGC = vm.gcCount;
    }
  }

  function renderTimeline() {
    const vm = S.vm, t = ui.timeline;
    if (!vm) { t.max = 0; t.value = 0; ui.stepNow.textContent = '0'; ui.stepMax.textContent = '0'; fill(t); return; }
    t.min = vm.minStep; t.max = Math.max(vm.maxStep, vm.minStep); t.value = vm.steps; fill(t);
    ui.stepNow.textContent = vm.steps.toLocaleString('en-US'); ui.stepMax.textContent = vm.maxStep.toLocaleString('en-US');
    t.disabled = !!S.gc || !!S.errors.length;
  }

  // ------------------------------------------------------------ wiring
  function syncSpeed() { ui.speedOut.textContent = speedLabel(S.speed); fill(ui.speed); save(); }
  function buildTicks() { let h = ''; for (let i = 0; i <= 60; i++) h += '<i class="' + (i % 10 === 0 ? 'maj' : '') + '" style="left:calc(' + (i / 60) * 100 + '% + ' + (7 - (i / 60) * 14) + 'px)"></i>'; ui.tlmark.innerHTML = h; }

  function openHelp(open) {
    ui.help.hidden = !open;
    if (open) { S.helpFrom = document.activeElement; $('#helpClose').focus(); } else if (S.helpFrom && S.helpFrom !== document.body && S.helpFrom.focus) S.helpFrom.focus(); else if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }
  function setTab(tab) {
    for (const b of ui.tabs.children) b.classList.toggle('on', b.dataset.tab === tab);
    for (const p of document.querySelectorAll('.panel')) p.classList.toggle('on', p.dataset.tab === tab);
    ui.grid.classList.toggle('stackmode', tab === 'stack');
    if (tab === 'heap') { graph.resize(); graph.fit(); }
    if (tab === 'code') editor.layout();
  }

  function bind() {
    ui.prog.addEventListener('change', () => { pause(); openProgram(ui.prog.value, false); ui.prog.blur(); });
    ui.brand.addEventListener('click', (e) => { e.preventDefault(); openProgram('tree', false); });
    ui.bPlay.addEventListener('click', togglePlay); ui.bIn.addEventListener('click', stepIn); ui.bOver.addEventListener('click', stepOver); ui.bOut.addEventListener('click', stepOut);
    ui.bBack.addEventListener('click', stepBack); ui.bBackI.addEventListener('click', () => instr(-1)); ui.bFwdI.addEventListener('click', () => instr(1));
    ui.bRestart.addEventListener('click', toStart); ui.bEnd.addEventListener('click', toEnd); ui.bGC.addEventListener('click', collect); ui.gcSkip.addEventListener('click', gcFinish);
    ui.bFit.addEventListener('click', () => graph.fit());
    ui.bFormat.addEventListener('click', () => { if (!S.prog) return; delete S.edits[S.prog.id]; save(); openProgram(S.prog.id, false); toast('Program reset to the original'); });
    ui.speed.addEventListener('input', () => { S.speed = +ui.speed.value; syncSpeed(); });
    ui.timeline.addEventListener('input', () => { S.autoplay = false; if (S.playing) { S.playing = false; cancelAnimationFrame(S.raf); } if (S.vm) { S.vm.seek(+ui.timeline.value); S.sel = null; render(); } });
    ui.gcAuto.addEventListener('change', gcCfg); ui.gcThr.addEventListener('input', () => { ui.gcThrOut.textContent = ui.gcThr.value; fill(ui.gcThr); });
    ui.gcThr.addEventListener('change', gcCfg);
    ui.tipClose.addEventListener('click', () => { S.tipHidden[S.prog.id] = true; ui.tipbar.hidden = true; save(); });
    ui.helpBtn.addEventListener('click', () => openHelp(true)); $('#helpClose').addEventListener('click', () => openHelp(false));
    ui.help.addEventListener('mousedown', (e) => { if (e.target === ui.help) openHelp(false); });
    ui.tabs.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTab(b.dataset.tab); });
    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  }
  function gcCfg() {
    const vm = S.vm; ui.gcThrOut.textContent = ui.gcThr.value; fill(ui.gcThr);
    if (!vm || S.gc) return;
    const past = vm.steps < vm.maxStep;
    vm.setGC(ui.gcAuto.checked, +ui.gcThr.value); render();
    if (past) toast('Settings changed in the past: later history was discarded');
  }

  function onKey(e) {
    const t = e.target, typing = t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox' || t.tagName === 'SELECT');
    if (!ui.help.hidden) { if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); openHelp(false); } return; }
    const k = e.key;
    // keys that work everywhere, including inside the editor
    if (k === 'F5') { e.preventDefault(); return togglePlay(); }
    if (k === 'F10') { e.preventDefault(); return stepOver(); }
    if (k === 'F11') { e.preventDefault(); return e.shiftKey ? stepOut() : stepIn(); }
    if (k === 'F9') { e.preventDefault(); return editor.toggleBreakpoint(editor.caretLine()); }
    if (e.ctrlKey && k === 'Enter') { e.preventDefault(); return togglePlay(); }
    if (e.altKey && !e.ctrlKey) {
      if (k === 'ArrowLeft') { e.preventDefault(); return e.shiftKey ? instr(-1) : stepBack(); }
      if (k === 'ArrowRight') { e.preventDefault(); return e.shiftKey ? instr(1) : stepOver(); }
      if (k === 'ArrowDown') { e.preventDefault(); return stepIn(); }
      if (k === 'ArrowUp') { e.preventDefault(); return stepOut(); }
      if (k === 'r' || k === 'R') { e.preventDefault(); return toStart(); }
      if (k === 'g' || k === 'G') { e.preventDefault(); return collect(); }
    }
    if (k === 'Escape') { if (typing) t.blur(); return; }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    switch (k) {
      case ' ': if (t.tagName === 'BUTTON' || t.tagName === 'SELECT') return; e.preventDefault(); return togglePlay();
      case 's': return stepIn(); case 'n': return stepOver(); case 'o': return stepOut(); case 'b': return stepBack();
      case ',': return instr(-1); case '.': return instr(1); case 'r': return toStart(); case 'g': return collect();
      case '[': S.speed = Math.max(0, S.speed - 1); ui.speed.value = S.speed; return syncSpeed();
      case ']': S.speed = Math.min(SPEEDS.length - 1, S.speed + 1); ui.speed.value = S.speed; return syncSpeed();
      case 'Home': if (t.tagName === 'INPUT') return; e.preventDefault(); return toStart();
      case 'End': if (t.tagName === 'INPUT') return; e.preventDefault(); return act((vm) => vm.seek(vm.maxStep));
      case '?': return openHelp(true);
      case '1': case '2': case '3': case '4': case '5': return setTab(['code', 'out', 'stack', 'bytecode', 'heap'][+k - 1]);
      default:
    }
  }

  // ------------------------------------------------------------ start
  function init() {
    const saved = load(); S.edits = saved.edits || {}; S.tipHidden = saved.tipHidden || {};
    if (typeof saved.speed === 'number' && saved.speed >= 0 && saved.speed < SPEEDS.length) S.speed = saved.speed;
    ui.speed.value = S.speed; syncSpeed(); fill(ui.gcThr); buildTicks();
    fillPicker(); bind();
    const hashProg = (location.hash || '').slice(1);
    const first = K.programs.byId(hashProg) ? hashProg : saved.prog && K.programs.byId(saved.prog) ? saved.prog : 'tree';
    openProgram(first, !hashProg && !saved.prog);   // first visit: start running by itself
    window.addEventListener('resize', () => { editor.layout(); });
  }
  window.KernelApp = { S, editor, graph, collect, play, pause, stepIn, stepOver, stepOut, stepBack, openProgram, render, setTab, toStart };
  init();
})();
