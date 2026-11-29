/* LOOM - inspector.js : the properties panel. Controls bind to the selection; edits are previewed live (transient overrides that
 * other tabs also see) and committed as one undoable transaction when the gesture ends. */
(function () {
  'use strict';
  const L = (window.Loom = window.Loom || {}), A = L.actions, G = L.geom, store = L.store;
  const MIXED = { mixed: true };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const clampN = (v, o) => Math.min(o.max === undefined ? 1e6 : o.max, Math.max(o.min === undefined ? -1e6 : o.min, v));
  const fmt = (v, o) => (Math.round(v * (o.prec || 100)) / (o.prec || 100)).toString();
  const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstChild; };
  const esc = L.exporter.esc;
  let controls = [], lastSig = '', stopSel = 0, base = null, pending = false;

  const cur = () => { const sc = store.scene(); const ids = A.topmost(sc, store.selection); return { sc, ids, ps: ids.map((i) => sc.p(i)) }; };
  const common = (ps, key) => { for (let i = 1; i < ps.length; i++) if (!same(ps[i][key], ps[0][key])) return MIXED; return ps[0][key]; };

  // ---- writing ---------------------------------------------------------------------------------------------------------------
  const live = (fn) => { const { ids, sc } = cur(), over = {}; for (const id of ids) over[id] = fn(id, sc.p(id)); store.setOver(over); };
  const commit = (fn) => { base = null; store.clearLive(); store.txn((tx, sc) => { for (const id of A.topmost(sc, store.selection)) { const m = fn(id, sc.p(id)); for (const k in m) tx.set(id, k, m[k]); } }); };
  const write = (key, v, final) => (final ? commit(() => ({ [key]: v })) : live(() => ({ [key]: v })));
  /** x / y / w / h / rotation of a multi-selection or a group act on the selection's bounding box via the scene actions */
  function boxWrite(key, v, final) {
    if (!base) { store.clearLive(); const { sc, ids } = cur(); let b0 = null; for (const id of ids) b0 = G.union(b0, sc.aabb(id)); base = { sc, ids, b0 }; }
    const { sc, ids, b0 } = base, over = {}, ftx = { doc: store.doc, set: (id, k, val) => { (over[id] = over[id] || {})[k] = val; } };
    if (key === 'x') A.moveBy(ftx, sc, ids, v - b0.x, 0); else if (key === 'y') A.moveBy(ftx, sc, ids, 0, v - b0.y);
    else if (key === 'w') A.scaleAbout(ftx, sc, ids, b0.x, b0.y, Math.max(1, v) / Math.max(1, b0.w), 1); else if (key === 'h') A.scaleAbout(ftx, sc, ids, b0.x, b0.y, 1, Math.max(1, v) / Math.max(1, b0.h));
    else if (key === 'rot') A.rotateAbout(ftx, sc, ids, { x: b0.x + b0.w / 2, y: b0.y + b0.h / 2 }, v);
    if (final) { base = null; store.clearLive(); store.txn((tx) => { for (const id in over) for (const k in over[id]) tx.set(id, k, over[id][k]); }); } else store.setOver(over);
  }

  // ---- control builders --------------------------------------------------------------------------------------------------------
  function num(label, get, set, o) {
    o = o || {};
    const node = el(`<div class="field${o.wide ? ' wide' : ''}"><label>${label}</label><input inputmode="decimal" autocomplete="off" aria-label="${esc(o.aria || label)}"><span class="unit">${o.unit || ''}</span></div>`);
    const input = node.querySelector('input'), lab = node.querySelector('label');
    if (!o.unit) node.querySelector('.unit').remove();
    const commitVal = () => { const t = input.value.trim(); if (t === '') return refresh(true); const v = parseFloat(t); if (isFinite(v)) set(clampN(v, o), true); refresh(true); };
    input.addEventListener('change', commitVal);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { input.blur(); } if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const g = get(); const v = clampN((g === MIXED ? 0 : g) + (e.key === 'ArrowUp' ? 1 : -1) * (o.step || 1) * (e.shiftKey ? 10 : 1), o); set(v, true); refresh(true); } e.stopPropagation(); });
    input.addEventListener('focus', () => input.select());
    lab.addEventListener('pointerdown', (e) => {
      e.preventDefault(); lab.setPointerCapture(e.pointerId);
      const g = get(), start = g === MIXED ? 0 : g, x0 = e.clientX; let v = start, moved = false;
      const mv = (ev) => { moved = true; v = clampN(start + (ev.clientX - x0) * (o.step || 1) * (ev.shiftKey ? 10 : 1) * (o.scrub || 0.5), o); if (o.int) v = Math.round(v); set(v, false); input.value = fmt(v, o); };
      const up = () => { lab.removeEventListener('pointermove', mv); lab.removeEventListener('pointerup', up); lab.removeEventListener('pointercancel', up); if (moved) set(v, true); refresh(true); };
      lab.addEventListener('pointermove', mv); lab.addEventListener('pointerup', up); lab.addEventListener('pointercancel', up);
    });
    function refresh(force) {
      if (document.activeElement === input && !force) return;
      const v = get(); input.value = v === MIXED || v === undefined ? '' : fmt(v, o); input.placeholder = v === MIXED ? 'Mixed' : '';
    }
    controls.push(refresh); refresh(true); return node;
  }
  const prop = (label, key, o) => num(label, () => common(cur().ps, key), (v, fin) => write(key, v, fin), o);
  function select(label, key, options, o) {
    const node = el(`<div class="field wide"><label>${label}</label><select aria-label="${esc(label)}">${options.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('')}</select></div>`), s = node.querySelector('select');
    s.addEventListener('change', () => { const v = o && o.num ? +s.value : s.value; commit(() => ({ [key]: v })); }); s.addEventListener('keydown', (e) => e.stopPropagation());
    controls.push(() => { const v = common(cur().ps, key); s.value = v === MIXED ? '' : String(v); }); return node;
  }
  function seg(items, get, set) {
    const node = el(`<div class="seg" role="group">${items.map(([v, t, ico]) => `<button type="button" data-v="${esc(v)}" title="${esc(t)}" aria-label="${esc(t)}">${ico ? L.icon(ico) : esc(t)}</button>`).join('')}</div>`);
    node.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) set(b.dataset.v); });
    controls.push(() => { const v = get(); node.querySelectorAll('button').forEach((b) => b.classList.toggle('on', String(v) === b.dataset.v)); }); return node;
  }
  function section(title, ...kids) { const s = el(`<div class="sec"><h3>${title}</h3></div>`); for (const k of kids) if (k) s.appendChild(k); return s; }
  const row = (...kids) => { const r = el('<div class="row"></div>'); for (const k of kids) if (k) r.appendChild(k); return r; };
  const hdrBtn = (s, ico, title, fn) => { const b = el(`<button class="ib sm" type="button" title="${title}" aria-label="${title}">${L.icon(ico)}</button>`); b.onclick = fn; s.querySelector('h3').appendChild(b); return b; };

  // ---- paints ----------------------------------------------------------------------------------------------------------------------
  const docSwatches = () => { const sc = store.scene(), set = new Set(); for (const r of sc.raw.values()) for (const k of ['fill', 'stroke']) { const p = r[k]; if (p && p.t === 'solid') set.add(p.c.toLowerCase()); else if (p && p.stops) p.stops.forEach((s) => set.add(s.c.toLowerCase())); } return [...set]; };
  const css = (p) => (!p ? 'transparent' : p.t === 'solid' ? L.render.rgba(p.c, p.a) : `linear-gradient(${p.t === 'lin' ? (p.angle || 0) + 90 : 90}deg, ${p.stops.map((s) => `${L.render.rgba(s.c, s.a)} ${Math.round(s.o * 100)}%`).join(',')})`);
  const stopsCss = (p) => `linear-gradient(90deg, ${p.stops.map((s) => `${L.render.rgba(s.c, s.a)} ${Math.round(s.o * 100)}%`).join(',')})`;
  const defaultPaint = (key) => ({ t: 'solid', c: key === 'stroke' ? '#1d1f24' : '#d9d9d9', a: 1 });
  const toType = (p, t) => {
    const c = p.t === 'solid' ? p.c : p.stops[0].c, a = p.t === 'solid' ? p.a : p.stops[0].a;
    if (t === 'solid') return { t: 'solid', c, a };
    const stops = p.t === 'solid' ? [{ o: 0, c, a }, { o: 1, c: '#ffffff', a: 1 }] : p.stops;
    return t === 'lin' ? { t: 'lin', angle: p.angle || 0, stops } : { t: 'rad', stops };
  };
  /** a colour well + hex + alpha that edits colour `get()` and reports changes through set(color, alpha, final) */
  function colorRow(get, set, extraSwatch) {
    const node = el('<div class="paint"><button type="button" class="swatch" aria-label="Pick colour"><i></i></button><input class="hex" spellcheck="false" aria-label="Hex"><input class="alpha" aria-label="Opacity percent"></div>');
    const sw = node.querySelector('.swatch'), hex = node.querySelector('.hex'), al = node.querySelector('.alpha');
    sw.onclick = () => { const g = get(); L.picker.open(sw, { color: g.c, alpha: g.a, swatches: docSwatches(), onChange: (c, a, fin) => set(c, a, fin), onClose: () => {} }); };
    hex.onchange = () => { let t = hex.value.trim(); if (!t.startsWith('#')) t = '#' + t; if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(t)) { if (t.length === 4) t = t.replace(/./g, (m, i) => (i ? m + m : m)); set(t.toLowerCase(), get().a, true); } else refresh(); };
    al.onchange = () => { const v = Math.min(100, Math.max(0, parseFloat(al.value) || 0)); set(get().c, v / 100, true); };
    for (const i of [hex, al]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') i.blur(); e.stopPropagation(); });
    function refresh() { const g = get(); sw.firstChild.style.background = g.c ? L.render.rgba(g.c, g.a) : 'transparent'; if (document.activeElement !== hex) hex.value = (g.c || '').toUpperCase(); if (document.activeElement !== al) al.value = Math.round(g.a * 100) + '%'; }
    controls.push(refresh); refresh(); if (extraSwatch) node.appendChild(extraSwatch); return node;
  }
  function paintSection(title, key, grads) {
    const { ps } = cur(), p0 = common(ps, key), s = section(title);
    const setPaint = (paint, fin) => write(key, paint, fin);
    if (p0 === MIXED) { s.appendChild(el('<div class="paint"><span class="mixed" style="flex:1;padding-left:6px">Mixed</span></div>')); hdrBtn(s, 'plus', 'Replace with one colour', () => commit(() => ({ [key]: defaultPaint(key) }))); return s; }
    if (!p0) { hdrBtn(s, 'plus', 'Add ' + title.toLowerCase(), () => commit(() => ({ [key]: defaultPaint(key) }))); return s; }
    hdrBtn(s, 'minus', 'Remove ' + title.toLowerCase(), () => commit(() => ({ [key]: false })));
    if (grads) s.appendChild(row(seg([['solid', 'Solid'], ['lin', 'Linear'], ['rad', 'Radial']], () => { const q = common(cur().ps, key); return q && q !== MIXED ? q.t : ''; }, (t) => { const q = common(cur().ps, key); if (q && q !== MIXED) { stopSel = 0; commit(() => ({ [key]: toType(q, t) })); } })));
    if (p0.t === 'solid') { s.appendChild(colorRow(() => { const q = common(cur().ps, key); return q && q !== MIXED && q.t === 'solid' ? q : { c: '#000000', a: 1 }; }, (c, a, fin) => setPaint({ t: 'solid', c, a }, fin))); return s; }
    // gradient editor
    const bar = el('<div class="stops" aria-label="Gradient stops"></div>'), getP = () => { const q = common(cur().ps, key); return q && q !== MIXED && q.stops ? q : p0; };
    const renderStops = () => { const q = getP(); bar.style.background = stopsCss(q); bar.innerHTML = q.stops.map((st, i) => `<i class="st${i === stopSel ? ' on' : ''}" data-i="${i}" style="left:${st.o * 100}%;background:${L.render.rgba(st.c, 1)}"></i>`).join(''); };
    const edit = (fn, fin) => { const q = JSON.parse(JSON.stringify(getP())); fn(q); q.stops.sort((a, b) => a.o - b.o); setPaint(q, fin); };
    bar.addEventListener('pointerdown', (e) => {
      const st = e.target.closest('.st'), q = getP(), r = bar.getBoundingClientRect();
      if (!st) { const o = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); let a = q.stops[0], b = q.stops[q.stops.length - 1]; for (const t of q.stops) { if (t.o <= o) a = t; } for (const t of [...q.stops].reverse()) { if (t.o >= o) b = t; }
        const k = b.o === a.o ? 0 : (o - a.o) / (b.o - a.o), mix = (x, y) => Math.round(x + (y - x) * k), A1 = L.picker.hex2rgb(a.c), B1 = L.picker.hex2rgb(b.c);
        edit((n) => { n.stops.push({ o: Math.round(o * 100) / 100, c: L.picker.rgb2hex(mix(A1[0], B1[0]), mix(A1[1], B1[1]), mix(A1[2], B1[2])), a: a.a + (b.a - a.a) * k }); }, true); stopSel = getP().stops.findIndex((t) => Math.abs(t.o - o) < 0.011); update(true); return; }
      e.preventDefault(); stopSel = +st.dataset.i; st.setPointerCapture(e.pointerId); const idx = stopSel;
      const mv = (ev) => { const o = Math.round(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * 100) / 100; edit((n) => { n.stops[idx].o = o; }, false); };
      const up = (ev) => { st.removeEventListener('pointermove', mv); st.removeEventListener('pointerup', up); const o = Math.round(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * 100) / 100; edit((n) => { n.stops[idx].o = o; }, true); update(true); };
      st.addEventListener('pointermove', mv); st.addEventListener('pointerup', up); update(true);
    });
    s.appendChild(bar); controls.push(renderStops); renderStops();
    s.appendChild(colorRow(() => { const q = getP(), st = q.stops[Math.min(stopSel, q.stops.length - 1)]; return { c: st.c, a: st.a }; }, (c, a, fin) => edit((n) => { const st = n.stops[Math.min(stopSel, n.stops.length - 1)]; st.c = c; st.a = a; }, fin)));
    const r2 = row();
    r2.appendChild(num('Pos', () => Math.round(getP().stops[Math.min(stopSel, getP().stops.length - 1)].o * 100), (v, fin) => edit((n) => { n.stops[Math.min(stopSel, n.stops.length - 1)].o = v / 100; }, fin), { unit: '%', min: 0, max: 100, int: true, wide: true }));
    if (p0.t === 'lin') r2.appendChild(num('Angle', () => getP().angle || 0, (v, fin) => edit((n) => { n.angle = v; }, fin), { unit: '&deg;', min: -360, max: 360, wide: true }));
    else r2.appendChild(el('<span style="flex:1"></span>'));
    const rm = el(`<button class="ib sm" type="button" title="Remove stop" aria-label="Remove stop">${L.icon('trash')}</button>`); rm.onclick = () => { if (getP().stops.length > 2) { edit((n) => { n.stops.splice(Math.min(stopSel, n.stops.length - 1), 1); }, true); stopSel = 0; update(true); } };
    r2.appendChild(rm); s.appendChild(r2); return s;
  }

  // ---- the panel -------------------------------------------------------------------------------------------------------------------
  function emptyState() {
    const sc = store.scene(), pal = docSwatches().slice(0, 16), st = store.status();
    const d = el(`<div><div class="empty-insp"><b>Nothing selected</b>Click a layer on the canvas or in the Layers panel. Press <kbd class="kbd">?</kbd> for every shortcut.</div></div>`);
    const s = section('Page'); s.appendChild(el(`<div class="row"><span style="flex:1;color:var(--ink-2)">Layers</span><b>${sc.paint.length}</b></div>`));
    s.appendChild(el(`<div class="row"><span style="flex:1;color:var(--ink-2)">Operations in log</span><b>${st.ops}</b></div>`));
    s.appendChild(el(`<div class="row"><span style="flex:1;color:var(--ink-2)">Collaborators</span><b>${st.online ? st.peers + 1 : 1}</b></div>`));
    s.appendChild(el(`<div class="row"><span style="flex:1;color:var(--ink-2)">Sync</span><b>${st.online ? esc(st.transport) : 'offline'}</b></div>`));
    s.appendChild(el(`<div class="row"><span style="flex:1;color:var(--ink-2)">Saved in</span><b>${esc(st.storage)}</b></div>`));
    d.appendChild(s);
    if (store.recent.length) { const f = section('Latest operations'); const list = el('<div class="opfeed"></div>'); for (const op of store.recent.slice().reverse()) list.appendChild(el(`<div class="op"><i style="background:${store.colorOf(op.r)}"></i><b>${esc(store.nameOf(op.r))}</b><span>${esc(op.k)}</span><em>t${op.c}</em></div>`)); f.appendChild(list); d.appendChild(f); }
    if (pal.length) { const p = section('Colours in this document'); const g = el('<div class="pagepal"></div>'); for (const c of pal) { const b = el(`<button class="swatch" type="button" title="${c} (click to copy)" aria-label="Copy ${c}"><i style="background:${c}"></i></button>`); b.onclick = () => { try { navigator.clipboard.writeText(c); } catch (e) { /* clipboard unavailable */ } L.app.toast('Copied ' + c.toUpperCase()); }; g.appendChild(b); } p.appendChild(g); d.appendChild(p); }
    return d;
  }
  function build() {
    controls = []; const host = document.getElementById('inspector'), { sc, ids, ps } = cur(); host.innerHTML = '';
    if (!ids.length) { host.appendChild(emptyState()); return; }
    const single = ids.length === 1 ? ps[0] : null, direct = single && single.type !== 'group', allTypes = new Set(ps.map((q) => q.type)), has = (t) => allTypes.has(t), noGroups = !has('group');
    // arrange
    const al = el('<div class="sec"><div class="aligns" role="group" aria-label="Align"></div></div>'), ag = al.firstChild;
    const aBtn = (ico, title, fn, dis) => { const b = el(`<button class="ib" type="button" title="${title}" aria-label="${title}"${dis ? ' disabled' : ''}>${L.icon(ico)}</button>`); b.onclick = fn; ag.appendChild(b); };
    const par = single && sc.parent(ids[0]);
    const doAlign = (mode) => store.txn((tx, s) => A.alignSel(tx, s, ids, mode, par ? s.aabb(par) : undefined));
    const canAlign = ids.length > 1 || !!par;
    [['alignL', 'Align left', 'left'], ['alignH', 'Align horizontal centres', 'hcenter'], ['alignR', 'Align right', 'right'], ['alignT', 'Align top', 'top'], ['alignV', 'Align vertical centres', 'vcenter'], ['alignB', 'Align bottom', 'bottom']].forEach(([i, t, m], k) => { if (k === 3) ag.appendChild(el('<span class="sep"></span>')); aBtn(i, t, () => doAlign(m), !canAlign); });
    ag.appendChild(el('<span class="sep"></span>')); aBtn('distH', 'Distribute horizontally', () => store.txn((tx, s) => A.distributeSel(tx, s, ids, 'h')), ids.length < 3); aBtn('distV', 'Distribute vertically', () => store.txn((tx, s) => A.distributeSel(tx, s, ids, 'v')), ids.length < 3);
    host.appendChild(al);
    const act = el('<div class="sec" style="padding-top:2px"><div class="aligns" role="group" aria-label="Arrange"></div></div>'), at = act.firstChild;
    const cBtn = (ico, title, cmd, dis) => { const b = el(`<button class="ib" type="button" title="${title}" aria-label="${title}"${dis ? ' disabled' : ''}>${L.icon(ico)}</button>`); b.onclick = () => L.app.cmd(cmd); at.appendChild(b); };
    cBtn('group', 'Group (Ctrl+G)', 'group', false); cBtn('ungroup', 'Ungroup (Ctrl+Shift+G)', 'ungroup', !has('group')); at.appendChild(el('<span class="sep"></span>'));
    cBtn('front', 'Bring to front (])', 'front'); cBtn('back', 'Send to back ([)', 'back'); at.appendChild(el('<span class="sep"></span>')); cBtn('copy', 'Duplicate (Ctrl+D)', 'duplicate'); cBtn('trash', 'Delete', 'delete');
    host.appendChild(act);

    // geometry
    const geo = section(has('frame') && single ? 'Frame' : 'Layout');
    const bb = () => { const { sc: s2, ids: i2 } = cur(); let b = null; for (const id of i2) b = G.union(b, s2.aabb(id)); return b || { x: 0, y: 0, w: 0, h: 0 }; };
    const gnum = (label, key, o) => (direct ? prop(label, key, o) : num(label, () => { const b = bb(); return Math.round(b[key === 'rot' ? 'x' : key] * 100) / 100; }, (v, fin) => boxWrite(key, v, fin), o));
    geo.appendChild(row(gnum('X', 'x', { step: 1 }), gnum('Y', 'y', { step: 1 })));
    if (has('text') && ids.length === 1) geo.appendChild(row(gnum('W', 'w', { min: 1, step: 1 }), el('<span style="flex:1"></span>')));
    else geo.appendChild(row(gnum('W', 'w', { min: 1, step: 1 }), gnum('H', 'h', { min: 0, step: 1 })));
    geo.appendChild(row(direct ? prop('R', 'rot', { unit: '&deg;', min: -360, max: 360, step: 1, aria: 'Rotation' }) : num('R', () => 0, (v, fin) => boxWrite('rot', v, fin), { unit: '&deg;', min: -360, max: 360, aria: 'Rotate by' }),
      (has('rect') || has('frame')) && noGroups ? prop('Rd', 'radius', { min: 0, step: 1, aria: 'Corner radius' }) : el('<span style="flex:1"></span>')));
    if (has('frame') && ids.length === 1) { const cb = el(`<label class="row" style="gap:8px;margin-top:8px;color:var(--ink-2);cursor:pointer"><input type="checkbox" style="accent-color:var(--accent)"> Clip content</label>`), ck = cb.querySelector('input'); ck.onchange = () => commit(() => ({ clip: ck.checked })); controls.push(() => { ck.checked = common(cur().ps, 'clip') !== false; }); geo.appendChild(cb); }
    host.appendChild(geo);

    // layer
    const lay = section('Layer');
    const op = el(`<div class="row"><div class="field" style="flex:0 0 94px"><label>&alpha;</label><input inputmode="decimal" aria-label="Opacity percent"><span class="unit">%</span></div><input type="range" min="0" max="100" aria-label="Opacity"></div>`);
    const oi = op.querySelector('input'), orng = op.querySelector('input[type=range]');
    const setOp = (v, fin) => write('opacity', Math.min(1, Math.max(0, v / 100)), fin);
    oi.onchange = () => { setOp(parseFloat(oi.value) || 0, true); }; oi.onkeydown = (e) => { if (e.key === 'Enter') oi.blur(); e.stopPropagation(); };
    orng.oninput = () => setOp(+orng.value, false); orng.onchange = () => setOp(+orng.value, true);
    controls.push(() => { const v = common(cur().ps, 'opacity'); if (document.activeElement !== oi) oi.value = v === MIXED ? '' : Math.round(v * 100); orng.value = v === MIXED ? 100 : Math.round(v * 100); });
    lay.appendChild(op);
    lay.appendChild(row(select('Blend', 'blend', [['normal', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'], ['darken', 'Darken'], ['lighten', 'Lighten'], ['difference', 'Difference']])));
    host.appendChild(lay);

    if (has('text')) {
      const t = section('Text');
      t.appendChild(row(select('Aa', 'ff', [['sans', 'Sans'], ['serif', 'Serif'], ['mono', 'Mono']])));
      t.appendChild(row(prop('Sz', 'fs', { min: 4, max: 600, step: 1, aria: 'Font size' }), select('W', 'fw', [['300', 'Light'], ['400', 'Regular'], ['500', 'Medium'], ['600', 'Semibold'], ['700', 'Bold'], ['800', 'Heavy']], { num: true })));
      t.appendChild(row(seg([['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], () => common(cur().ps, 'ta'), (v) => commit(() => ({ ta: v }))), prop('LH', 'lh', { min: 0.6, max: 4, step: 0.05, prec: 100, aria: 'Line height' })));
      host.appendChild(t);
    }
    if (has('star') || has('polygon')) {
      const t = section(has('star') ? 'Star' : 'Polygon'); t.appendChild(row(prop('Pts', 'sides', { min: 3, max: 16, int: true, step: 1, scrub: 0.15, aria: 'Points' }), has('star') ? num('In', () => { const v = common(cur().ps, 'inner'); return v === MIXED ? MIXED : Math.round(v * 100); }, (v, fin) => write('inner', v / 100, fin), { unit: '%', min: 5, max: 95, int: true, aria: 'Inner radius' }) : el('<span style="flex:1"></span>'))); host.appendChild(t);
    }
    if (noGroups || true) host.appendChild(paintSection('Fill', 'fill', true));
    if (!has('group')) {
      const st = paintSection('Stroke', 'stroke', false); host.appendChild(st);
      if (common(ps, 'stroke') && common(ps, 'stroke') !== MIXED) {
        st.appendChild(row(prop('W', 'sw', { min: 0, max: 200, step: 0.5, prec: 10, aria: 'Stroke width' }), select('', 'dash', [['', 'Solid'], ['8 6', 'Dashed'], ['1 6', 'Dotted']])));
        st.appendChild(row(seg([['butt', 'Butt'], ['round', 'Round']], () => common(cur().ps, 'cap'), (v) => commit(() => ({ cap: v }))), seg([['miter', 'Miter'], ['round', 'Round']], () => common(cur().ps, 'join'), (v) => commit(() => ({ join: v })))));
      }
    }
    // effects
    const ef = section('Effects'), sh = common(ps, 'shadow');
    if (sh === MIXED || !sh) hdrBtn(ef, 'plus', 'Add drop shadow', () => commit(() => ({ shadow: { x: 0, y: 8, b: 20, c: '#000000', a: 0.25 } })));
    else {
      hdrBtn(ef, 'minus', 'Remove drop shadow', () => commit(() => ({ shadow: false })));
      const mod = (k) => (v, fin) => { const f = (id, q) => ({ shadow: { ...q.shadow, [k]: v } }); fin ? commit(f) : live(f); };
      ef.appendChild(el('<div style="font-weight:600;color:var(--ink-2);margin:0 0 6px;font-size:12px">Drop shadow</div>'));
      ef.appendChild(row(num('X', () => { const q = common(cur().ps, 'shadow'); return q && q !== MIXED ? q.x : 0; }, mod('x'), { step: 1 }), num('Y', () => { const q = common(cur().ps, 'shadow'); return q && q !== MIXED ? q.y : 0; }, mod('y'), { step: 1 })));
      ef.appendChild(row(num('B', () => { const q = common(cur().ps, 'shadow'); return q && q !== MIXED ? q.b : 0; }, mod('b'), { min: 0, step: 1, aria: 'Blur' })));
      ef.appendChild(colorRow(() => { const q = common(cur().ps, 'shadow'); return q && q !== MIXED ? { c: q.c, a: q.a === undefined ? 0.3 : q.a } : { c: '#000000', a: 0.3 }; }, (c, a, fin) => { const f = (id, q) => ({ shadow: { ...q.shadow, c, a } }); fin ? commit(f) : live(f); }));
    }
    ef.appendChild(row(prop('Bl', 'blur', { min: 0, max: 200, step: 0.5, prec: 10, aria: 'Layer blur' })));
    host.appendChild(ef);
    if (ids.length === 1 && ['rect', 'ellipse', 'polygon', 'star'].includes(single.type)) { const v = section('Vector'); const b = el(`<button class="btn" type="button" style="width:100%;justify-content:center">${L.icon('vector')} Convert to editable path</button>`); b.onclick = () => L.app.cmd('toPath'); v.appendChild(b); host.appendChild(v); }
    if (ids.length === 1 && single.type === 'path') { const v = section('Vector'); const b = el(`<button class="btn" type="button" style="width:100%;justify-content:center">${L.icon('pen')} Edit points <span class="kbd">Enter</span></button>`); b.onclick = () => L.app.cmd('editPath'); v.appendChild(b); host.appendChild(v); }
    const ex = section('Export'), scale = el('<div class="row"></div>'); let sc2 = 2;
    scale.appendChild(seg([['1', '1x'], ['2', '2x'], ['3', '3x']], () => sc2, (v) => { sc2 = +v; controls.forEach((c) => c()); }));
    const bSvg = el('<button class="btn" type="button" style="flex:1;justify-content:center">SVG</button>'), bPng = el('<button class="btn" type="button" style="flex:1;justify-content:center">PNG</button>');
    bSvg.onclick = () => L.app.exportAs('svg', store.selection, 1); bPng.onclick = () => L.app.exportAs('png', store.selection, sc2);
    ex.appendChild(scale); ex.appendChild(row(bSvg, bPng)); host.appendChild(ex);
    void sc; for (const c of controls) c();
  }
  const signature = () => {
    const { sc, ids, ps } = cur(), t = L.tools && L.tools.state;
    return ids.join(',') + '|' + ps.map((q) => [q.type, q.fill ? q.fill.t : 0, q.stroke ? 1 : 0, q.shadow ? 1 : 0, q.fill && q.fill.stops ? q.fill.stops.length : 0].join('')).join(',') + '|' + (t && t.edit ? 'e' : '') + (ids.length ? '' : sc.paint.length + ':' + store.status().peers + store.online);
  };
  function update(force) {
    const sig = signature();
    if (force === true || sig !== lastSig) { lastSig = sig; build(); } else for (const c of controls) c();
  }
  function schedule() { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; update(); }); }
  function init() {
    store.on('sel', schedule); store.on('doc', schedule); store.on('live', schedule); store.on('presence', schedule); store.on('status', schedule);
    update(true);
  }
  L.inspector = { init, update, MIXED };
})();
