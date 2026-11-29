/* LOOM - app.js : boot, the render loop, top bar (status, collaborators, offline switch, export, theme), rulers, minimap, commands,
 * keyboard shortcuts and the help sheet. */
(function () {
  'use strict';
  const L = (window.Loom = window.Loom || {}), G = L.geom, A = L.actions, store = L.store, view = L.view, $ = (id) => document.getElementById(id);
  const esc = L.exporter.esc;
  let cv, ctx, ov, stage, dpr = 1, needs = true, theme = {}, rulerTop, rulerLeft, mini, toastT = 0;

  const dirty = () => { needs = true; };
  const app = { dirty, toast, cmd, exportAs, openMenu };
  L.app = app;

  function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2600); }
  const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  function readTheme() { theme = { canvas: cssVar('--canvas') || '#e6e6e3', dot: cssVar('--dot') || 'rgba(0,0,0,.12)', dotMajor: cssVar('--dot-major') || 'rgba(0,0,0,.24)', panel: cssVar('--panel'), line: cssVar('--line'), ink: cssVar('--ink-2'), accent: cssVar('--accent'), accentSoft: cssVar('--accent-soft') }; dirty(); }
  const isDark = () => (document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches);

  // ---- sizing and the frame loop ------------------------------------------------------------------------------------------------------
  function resize() {
    const r = stage.getBoundingClientRect(); dpr = Math.min(3, window.devicePixelRatio || 1);
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    for (const [c, w, h] of [[rulerTop, r.width - 20, 20], [rulerLeft, 20, r.height - 20]]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    mini.width = Math.round(144 * dpr); mini.height = Math.round(96 * dpr);
    view.resize(r.width, r.height); dirty();
  }
  function frame() {
    requestAnimationFrame(frame);
    if (document.hidden) return;
    const zoomMoving = view.step(); if (zoomMoving || view.dirty) { needs = true; view.dirty = false; }
    if (!needs && !L.overlay.moving) return;
    needs = false;
    const sc = store.scene();
    L.render.drawScene(ctx, sc, view, dpr, theme, { hide: L.tools.editingId() });
    L.overlay.moving = L.overlay.draw(ov, store, sc, view, L.tools.state);
    if (L.tools.isEditingText()) L.tools.positionText();
    drawRulers(sc); drawMinimap(sc);
    $('zVal').textContent = Math.round(view.z * 100) + '%';
  }

  // ---- rulers ------------------------------------------------------------------------------------------------------------------------------
  function niceStep(minWorld) { const p = Math.pow(10, Math.floor(Math.log10(minWorld))), m = minWorld / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; }
  function drawRulers(sc) {
    if (stage.classList.contains('no-rulers') || getComputedStyle(rulerTop).display === 'none') return;
    let b = null; for (const id of A.topmost(sc, store.selection)) b = G.union(b, sc.aabb(id));
    const cur = store.me.cursor;
    for (const horiz of [true, false]) {
      const c = horiz ? rulerTop : rulerLeft, x = c.getContext('2d'), len = (horiz ? c.width : c.height) / dpr, off = horiz ? view.x - 20 : view.y - 20;
      x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, c.width, c.height);
      const lo = (-off) / view.z, hi = (len - off) / view.z, major = niceStep(64 / view.z), minor = major / 5;
      if (b) { const a0 = (horiz ? b.x : b.y) * view.z + off, a1 = ((horiz ? b.x + b.w : b.y + b.h)) * view.z + off; x.fillStyle = theme.accentSoft; if (horiz) x.fillRect(a0, 0, Math.max(1, a1 - a0), 20); else x.fillRect(0, a0, 20, Math.max(1, a1 - a0)); }
      x.strokeStyle = theme.ink; x.fillStyle = theme.ink; x.globalAlpha = 0.55; x.lineWidth = 1; x.font = '9.5px "Cascadia Code", Consolas, monospace'; x.textBaseline = 'top';
      x.beginPath();
      for (let v = Math.floor(lo / minor) * minor; v <= hi; v += minor) {
        const s = Math.round(v * view.z + off) + 0.5, isMajor = Math.abs(v / major - Math.round(v / major)) < 1e-6, size = isMajor ? 12 : 4;
        if (horiz) { x.moveTo(s, 20); x.lineTo(s, 20 - size); } else { x.moveTo(20, s); x.lineTo(20 - size, s); }
        if (isMajor && minor * view.z > 3) { const label = String(Math.round(v)); if (horiz) x.fillText(label, s + 3, 2); else { x.save(); x.translate(2, s + 3); x.rotate(-Math.PI / 2); x.textAlign = 'right'; x.fillText(label, 0, 0); x.restore(); } }
      }
      x.stroke(); x.globalAlpha = 1;
      if (cur) { x.strokeStyle = '#ff3d8b'; x.beginPath(); const s = Math.round((horiz ? cur.x : cur.y) * view.z + off) + 0.5; if (horiz) { x.moveTo(s, 0); x.lineTo(s, 20); } else { x.moveTo(0, s); x.lineTo(20, s); } x.stroke(); }
    }
  }

  // ---- minimap -------------------------------------------------------------------------------------------------------------------------------
  let miniMap = null;
  function drawMinimap(sc) {
    if (getComputedStyle(mini).display === 'none') return;
    const x = mini.getContext('2d'), W = mini.width / dpr, H = mini.height / dpr; x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, W, H);
    let b = null; for (const id of sc.roots) b = G.union(b, sc.aabb(id)); const vp = view.visible(); b = G.union(b, vp) || vp;
    const pad = 10, k = Math.min((W - pad * 2) / b.w, (H - pad * 2) / b.h), ox = (W - b.w * k) / 2 - b.x * k, oy = (H - b.h * k) / 2 - b.y * k; miniMap = { k, ox, oy };
    for (const id of sc.roots) {
      const q = sc.p(id); if (!q.visible) continue; const bb = sc.aabb(id), f = q.fill;
      const col = f ? (f.t === 'solid' ? f.c : f.stops[Math.floor(f.stops.length / 2)].c) : theme.ink;
      x.globalAlpha = q.type === 'group' || q.type === 'text' ? 0.45 : 0.9; x.fillStyle = col; x.beginPath();
      if (x.roundRect) x.roundRect(bb.x * k + ox, bb.y * k + oy, Math.max(1.5, bb.w * k), Math.max(1.5, bb.h * k), Math.min(4, q.radius * k)); else x.rect(bb.x * k + ox, bb.y * k + oy, Math.max(1.5, bb.w * k), Math.max(1.5, bb.h * k));
      x.fill();
    }
    x.globalAlpha = 1;
    for (const p of store.peers.values()) if (p.cursor) { x.fillStyle = p.color; x.beginPath(); x.arc(p.cursor.x * k + ox, p.cursor.y * k + oy, 3.2, 0, 7); x.fill(); }
    x.fillStyle = 'rgba(52,224,168,.10)'; x.strokeStyle = theme.accent; x.lineWidth = 1.5; x.beginPath(); x.rect(vp.x * k + ox, vp.y * k + oy, vp.w * k, vp.h * k); x.fill(); x.stroke();
  }
  function miniNav(e) {
    if (!miniMap) return; const r = mini.getBoundingClientRect(), wx = (e.clientX - r.left - miniMap.ox) / miniMap.k, wy = (e.clientY - r.top - miniMap.oy) / miniMap.k;
    view.x = view.w / 2 - wx * view.z; view.y = view.h / 2 - wy * view.z; view.touch();
  }

  // ---- menus -----------------------------------------------------------------------------------------------------------------------------------
  let menuEl = null;
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; document.removeEventListener('pointerdown', away, true); } }
  function away(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
  function openMenu(anchor, items, align) {
    closeMenu(); const m = document.createElement('div'); m.className = 'menu'; m.setAttribute('role', 'menu');
    m.innerHTML = items.map((it, i) => it.hr ? '<hr>' : it.head ? `<div class="mh">${esc(it.head)}</div>` : `<button type="button" role="menuitem" data-i="${i}"${it.disabled ? ' disabled style="opacity:.4;pointer-events:none"' : ''}>${it.icon ? L.icon(it.icon) : '<span style="width:16px"></span>'}${esc(it.label)}${it.kbd ? `<span class="kbd">${esc(it.kbd)}</span>` : ''}</button>`).join('');
    document.body.appendChild(m); const r = anchor.getBoundingClientRect(), w = m.offsetWidth;
    m.style.top = Math.min(window.innerHeight - m.offsetHeight - 8, r.bottom + 6) + 'px'; m.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, align === 'left' ? r.left : r.right - w)) + 'px';
    m.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { const it = items[+b.dataset.i]; closeMenu(); it.fn(); } });
    document.addEventListener('pointerdown', away, true); menuEl = m;
  }

  // ---- export ---------------------------------------------------------------------------------------------------------------------------------------
  function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
  function exportAs(fmt, ids, scale) {
    const sc = store.scene(), sel = ids && ids.length ? ids : null, slug = ((sel && sel.length === 1 ? sc.name(sel[0]) : $('docName').textContent) || 'loom').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'loom';
    if (!sc.paint.length) { toast('Nothing to export'); return null; }
    if (fmt === 'svg') { const out = L.exporter.toSVG(sc, sel), blob = new Blob([out.svg], { type: 'image/svg+xml' }); download(blob, slug + '.svg'); toast(`Exported ${slug}.svg (${Math.round(out.svg.length / 1024)} KB)`); return out.svg; }
    const c = L.render.exportCanvas(sc, sel, scale || 2); c.toBlob((b) => { if (b) { download(b, `${slug}${scale > 1 ? '@' + scale + 'x' : ''}.png`); toast(`Exported ${c.width} x ${c.height} PNG`); } }, 'image/png');
    return c;
  }

  // ---- commands --------------------------------------------------------------------------------------------------------------------------------------
  function cmd(name) {
    const sc = store.scene(), sel = A.topmost(sc, store.selection);
    switch (name) {
      case 'group': { if (!sel.length) return; let g; store.txn((tx, s) => { g = A.group(tx, s, sel); }); if (g) store.select([g]); toast('Grouped'); break; }
      case 'ungroup': { const out = []; store.txn((tx, s) => { for (const id of sel) if (s.p(id).type === 'group') out.push(...A.ungroup(tx, s, id)); else out.push(id); }); store.select(out); break; }
      case 'front': case 'back': case 'forward': case 'backward': if (sel.length) store.txn((tx, s) => A.reorder(tx, s, sel, name)); break;
      case 'duplicate': { if (!sel.length) return; let out = []; store.txn((tx, s) => { out = A.duplicate(tx, s, sel, 14); }); store.select(out); break; }
      case 'delete': if (sel.length) { store.txn((tx, s) => A.remove(tx, s, sel)); store.select([]); } break;
      case 'toPath': if (sel.length === 1) { store.txn((tx, s) => A.toPath(tx, s, sel[0])); toast('Converted to a path. Press Enter to edit its points'); } break;
      case 'editPath': if (sel.length === 1) L.tools.enterEdit(sel[0]); break;
      case 'selectAll': { const scope = sel.length ? sc.kids(sc.parent(sel[0]) || null) : sc.roots; store.select(scope.filter((id) => !sc.p(id).locked && sc.p(id).visible)); break; }
      case 'copy': if (store.copy(sel)) toast('Copied'); break;
      case 'cut': if (store.copy(sel)) { cmd('delete'); } break;
      case 'paste': store.paste(); break;
      case 'lock': if (sel.length) { const v = !sel.every((id) => sc.p(id).locked); store.txn((tx) => sel.forEach((id) => tx.set(id, 'locked', v))); } break;
      case 'hide': if (sel.length) { const v = !sel.every((id) => !sc.p(id).visible); store.txn((tx) => sel.forEach((id) => tx.set(id, 'visible', !v))); } break;
      case 'fit': { let b = null; for (const id of sc.roots) b = G.union(b, sc.aabb(id)); view.fit(b, Math.min(70, view.w * 0.06), true); break; }
      case 'fitSel': { let b = null; for (const id of sel) b = G.union(b, sc.aabb(id)); if (b) view.fit(b, 90, true); break; }
      case 'zoom100': view.zoomTo(1, false); break;
      case 'zoomIn': view.zoomAt(view.w / 2, view.h / 2, 1.4); break;
      case 'zoomOut': view.zoomAt(view.w / 2, view.h / 2, 1 / 1.4); break;
      case 'rulers': stage.classList.toggle('no-rulers'); dirty(); break;
      case 'rename': L.layers.rename(); break;
      case 'clear': store.resetDocument(); toast('Canvas cleared. Ctrl+Z brings it back'); break;
      case 'help': toggleHelp(); break;
      default: break;
    }
  }

  // ---- help sheet --------------------------------------------------------------------------------------------------------------------------------------
  const KEYS = [
    ['Tools', [['V', 'Move / select'], ['F', 'Frame'], ['R', 'Rectangle'], ['O', 'Ellipse'], ['L', 'Line'], ['Y / S', 'Polygon / Star'], ['P', 'Pen (Bezier)'], ['T', 'Text'], ['H or hold Space', 'Hand (pan)']]],
    ['Edit', [['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo (your edits only)'], ['Ctrl+D', 'Duplicate'], ['Ctrl+C / X / V', 'Copy, cut, paste (works across tabs)'], ['Delete', 'Delete'], ['Arrows (Shift)', 'Nudge 1 px (10 px)'], ['Alt-drag', 'Drag a copy'], ['Ctrl+A', 'Select all'], ['Enter', 'Edit points / enter group']]],
    ['Arrange', [['Ctrl+G / Ctrl+Shift+G', 'Group / ungroup'], [']  [', 'Forward / backward one step'], ['Ctrl+]  Ctrl+[', 'Bring to front / send to back'], ['Ctrl+Shift+H', 'Hide / show'], ['Ctrl+Shift+L', 'Lock / unlock'], ['Shift (drag)', 'Constrain axis, ratio, 15 degrees'], ['Alt (resize)', 'Scale from the centre'], ['Ctrl (drag)', 'Switch snapping off']]],
    ['View', [['Wheel / pinch', 'Zoom to cursor'], ['Shift+Wheel', 'Pan sideways'], ['Space-drag / middle', 'Pan'], ['Shift+1', 'Zoom to fit'], ['Shift+2', 'Zoom to selection'], ['Shift+0', '100%'], ['+ / -', 'Zoom in / out'], ['Shift+R', 'Rulers'], ['?', 'This sheet']]],
    ['Pen and paths', [['Click', 'Corner point'], ['Click-drag', 'Smooth point with handles'], ['Click first point', 'Close the shape'], ['Enter / Esc', 'Finish an open path'], ['Double-click path', 'Edit points'], ['Double-click segment', 'Add a point'], ['Double-click point', 'Smooth / corner'], ['Alt-drag handle', 'Break the mirror']]],
  ];
  function toggleHelp(force) {
    const h = $('help'), show = force === undefined ? h.hidden : force;
    if (!show) { h.hidden = true; return; }
    h.innerHTML = `<div class="sheet"><h2>Keyboard shortcuts</h2><p class="lead">Loom is keyboard first. Everything on the toolbar has a key.</p><div class="keys">${KEYS.map(([t, rows]) => `<h4>${t}</h4>${rows.map(([k, d]) => `<div class="krow"><span>${esc(d)}</span><kbd>${esc(k)}</kbd></div>`).join('')}`).join('')}</div></div>`;
    h.hidden = false; h.onclick = (e) => { if (e.target === h) toggleHelp(false); };
  }

  // ---- keyboard ----------------------------------------------------------------------------------------------------------------------------------------
  const typing = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  function onKeyDown(e) {
    if (e.key === 'Escape' && !$('help').hidden) { toggleHelp(false); return; }
    if (typing(e.target)) return;
    const k = e.key, ctrl = e.ctrlKey || e.metaKey, low = k.length === 1 ? k.toLowerCase() : k;
    if (k === ' ') { e.preventDefault(); L.tools.setSpace(true); return; }
    if (L.tools.onKey(e)) { e.preventDefault(); return; }
    if (ctrl) {
      if (low === 'z') { e.preventDefault(); e.shiftKey ? store.redo() : store.undo(); return; }
      if (low === 'y') { e.preventDefault(); store.redo(); return; }
      if (low === 'd') { e.preventDefault(); cmd('duplicate'); return; }
      if (low === 'g') { e.preventDefault(); cmd(e.shiftKey ? 'ungroup' : 'group'); return; }
      if (low === 'a') { e.preventDefault(); cmd('selectAll'); return; }
      if (low === 'c') { cmd('copy'); return; } if (low === 'x') { e.preventDefault(); cmd('cut'); return; } if (low === 'v') { e.preventDefault(); cmd('paste'); return; }
      if (e.shiftKey && low === 'h') { e.preventDefault(); cmd('hide'); return; } if (e.shiftKey && low === 'l') { e.preventDefault(); cmd('lock'); return; }
      if (k === ']') { e.preventDefault(); cmd('front'); return; } if (k === '[') { e.preventDefault(); cmd('back'); return; }
      return;
    }
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); cmd('delete'); return; }
    if (k === ']') { cmd('forward'); return; } if (k === '[') { cmd('backward'); return; }
    if (k === '?' || (k === '/' && e.shiftKey)) { toggleHelp(); return; }
    if (e.shiftKey && (k === '!' || k === '1')) { e.preventDefault(); cmd('fit'); return; }
    if (e.shiftKey && (k === '@' || k === '2')) { e.preventDefault(); cmd('fitSel'); return; }
    if (e.shiftKey && (k === ')' || k === '0')) { e.preventDefault(); cmd('zoom100'); return; }
    if (e.shiftKey && low === 'r') { cmd('rulers'); return; }
    if (k === '+' || k === '=') { cmd('zoomIn'); return; } if (k === '-' || k === '_') { cmd('zoomOut'); return; }
    if (k === 'Enter') { const sc = store.scene(), sel = A.topmost(sc, store.selection); if (sel.length === 1) { const t = sc.p(sel[0]).type; if (t === 'group' || t === 'frame') store.select(sc.kids(sel[0]).slice()); else if (t === 'text') L.tools.startText(sel[0], false); else cmd('editPath'); e.preventDefault(); } return; }
    if (k.startsWith('Arrow') && store.selection.length) {
      e.preventDefault(); const step = e.shiftKey ? 10 : 1, dx = k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0, dy = k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0;
      const ids = A.topmost(store.scene(), store.selection).filter((id) => !store.scene().p(id).locked); store.txn((tx, s) => A.moveBy(tx, s, ids, dx, dy)); return;
    }
    if (!e.altKey && L.tools.TOOLS.some((t) => t[0] === low)) { L.tools.setTool(low); return; }
  }
  const onKeyUp = (e) => { if (e.key === ' ') L.tools.setSpace(false); };

  // ---- top bar -------------------------------------------------------------------------------------------------------------------------------------------
  function renderPresence() {
    const st = store.status(), peers = [...store.peers.values()], me = store.me;
    const av = (p, you) => `<span class="av${you ? ' me' : ''}" style="background:${p.color}" title="${esc(p.name)}${you ? ' (you)' : ''}">${esc(p.name.slice(0, 2))}</span>`;
    $('avatars').innerHTML = [...peers].reverse().map((p) => av(p)).join('') + av(me, true);
    const sync = $('sync'), txt = $('syncText');
    sync.classList.toggle('off', !st.online);
    txt.textContent = st.online ? (peers.length ? `Live, ${peers.length + 1} here` : 'Live, just you') : `Offline${st.pending ? `, ${st.pending} queued` : ''}`;
    const b = $('btnOffline'); b.setAttribute('aria-pressed', String(!st.online)); b.querySelector('.lbl').textContent = st.online ? 'Online' : 'Offline';
    b.querySelector('.ico').innerHTML = L.icon(st.online ? 'wifi' : 'wifiOff');
    $('btnUndo').disabled = !store.doc.canUndo(); $('btnRedo').disabled = !store.doc.canRedo();
  }
  function setTheme(t) { document.documentElement.dataset.theme = t; try { localStorage.setItem('loom:theme', t); } catch (e) { /* private mode */ } $('btnTheme').innerHTML = L.icon(t === 'dark' ? 'sun' : 'moon'); readTheme(); }
  function initChrome() {
    L.icons.hydrate();
    $('btnTheme').innerHTML = L.icon(isDark() ? 'sun' : 'moon');
    $('btnTheme').onclick = () => setTheme(isDark() ? 'light' : 'dark');
    $('btnHelp').onclick = () => toggleHelp();
    $('btnUndo').onclick = () => store.undo(); $('btnRedo').onclick = () => store.redo();
    $('btnOffline').onclick = () => { store.setOnline(!store.online); toast(store.online ? 'Back online: merging with other windows' : 'Offline: your edits queue locally. Make some, then reconnect'); };
    $('btnShare').onclick = () => { const w = window.open(location.href.split('#')[0], '_blank'); toast(w ? 'Opened a second window. Edit in either one.' : 'Popup blocked: open this page in a second tab instead'); };
    $('btnExport').onclick = (e) => { const sel = store.selection.length > 0; openMenu(e.currentTarget, [
      { head: 'Whole page' }, { label: 'SVG', icon: 'export', fn: () => exportAs('svg', null) }, { label: 'PNG 1x', icon: 'image', fn: () => exportAs('png', null, 1) }, { label: 'PNG 2x', icon: 'image', fn: () => exportAs('png', null, 2) }, { label: 'PNG 3x', icon: 'image', fn: () => exportAs('png', null, 3) },
      { hr: true }, { head: 'Selection' }, { label: 'SVG', icon: 'export', disabled: !sel, fn: () => exportAs('svg', store.selection) }, { label: 'PNG 2x', icon: 'image', disabled: !sel, fn: () => exportAs('png', store.selection, 2) },
      { hr: true }, { label: 'Clear canvas', icon: 'trash', fn: () => cmd('clear') }]); };
    $('brand').onclick = (e) => { e.preventDefault(); cmd('fit'); };
    $('zIn').onclick = () => cmd('zoomIn'); $('zOut').onclick = () => cmd('zoomOut'); $('zFit').onclick = () => cmd('fit'); $('zVal').onclick = () => cmd('zoom100');
    const name = $('docName'), titled = store.doc.get('doc', 'title');
    if (titled) name.textContent = titled;
    name.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); name.blur(); } });
    name.addEventListener('blur', () => { const v = name.textContent.trim() || 'Untitled'; name.textContent = v; if (v !== store.doc.get('doc', 'title')) store.shipped(store.doc.transact((tx) => tx.set('doc', 'title', v), { undo: false })); });
    document.querySelectorAll('.stab').forEach((b) => b.addEventListener('click', () => {
      const which = b.dataset.sheet, on = !document.body.classList.contains('sheet-' + which);
      document.body.classList.remove('sheet-layers', 'sheet-props'); if (on) document.body.classList.add('sheet-' + which);
      document.querySelectorAll('.stab').forEach((x) => x.classList.toggle('on', on && x === b));
    }));
    mini.addEventListener('pointerdown', (e) => { mini.setPointerCapture(e.pointerId); miniNav(e); const mv = (ev) => miniNav(ev), up = () => { mini.removeEventListener('pointermove', mv); mini.removeEventListener('pointerup', up); }; mini.addEventListener('pointermove', mv); mini.addEventListener('pointerup', up); });
    store.on('presence', (info) => { renderPresence(); dirty(); if (info && info.joined) { const p = [...store.peers.values()].pop(); if (p) toast(`${p.name} joined`); } });
    store.on('status', renderPresence); store.on('doc', () => { renderPresence(); dirty(); const t = store.doc.get('doc', 'title'); if (t && document.activeElement !== name && name.textContent !== t) name.textContent = t; });
    store.on('live', dirty); store.on('sel', dirty); store.on('history', renderPresence);
    setInterval(renderPresence, 1500);
  }

  async function boot() {
    stage = $('stage'); cv = $('cv'); ctx = cv.getContext('2d'); ov = $('ov'); rulerTop = $('rulerTop'); rulerLeft = $('rulerLeft'); mini = $('minimap');
    await store.init();
    readTheme(); matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => readTheme());
    initChrome(); L.layers.init(); L.inspector.init(); L.tools.init();
    new ResizeObserver(resize).observe(stage); resize();
    // first view: the whole page, eased in from slightly further out
    const sc = store.scene(); let b = null; for (const id of sc.roots) b = G.union(b, sc.aabb(id));
    if (b) { const pad = Math.min(64, view.w * 0.06); view.fit(b, pad, false); const z = view.z; view.zoomNow(view.w / 2, view.h / 2, z * 0.9); view.fit(b, pad, true); }
    document.addEventListener('keydown', onKeyDown); document.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', () => L.tools.setSpace(false));
    renderPresence(); requestAnimationFrame(frame);
    document.documentElement.classList.add('ready');
    window.__loom = { store, view, L };
  }
  boot().catch((e) => { console.error('Loom failed to start', e); });
})();
