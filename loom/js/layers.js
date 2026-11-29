/* LOOM - layers.js : the layers panel - a nested tree (top layer first) with rename, hide/lock, collapse and drag-to-reorder
 * (drop above, below, or inside a frame/group). Rows also show a coloured dot for each collaborator who has the layer selected. */
(function () {
  'use strict';
  const L = (window.Loom = window.Loom || {}), A = L.actions, C = L.crdt, store = L.store, esc = L.exporter.esc;
  const ICON = { frame: 'frame', rect: 'rect', ellipse: 'ellipse', line: 'line', polygon: 'polygon', star: 'star', text: 'text', path: 'vector', group: 'group' };
  const collapsed = new Set();
  let host, lastSig = '', pending = false, drag = null, lastSelKey = '';

  function rows() {
    const sc = store.scene(), out = [];
    const walk = (id, depth, dim) => {
      const q = sc.p(id), kids = sc.kids(id).slice().reverse(), open = !collapsed.has(id);
      out.push({ id, depth, q, kids: kids.length, open, dim: dim || !q.visible, name: sc.name(id) });
      if (open) for (const k of kids) walk(k, depth + 1, dim || !q.visible);
    };
    for (const id of sc.roots.slice().reverse()) walk(id, 0, false);
    return out;
  }
  function render() {
    if (host.querySelector('input')) return;                        // mid-rename: leave the DOM alone
    const sc = store.scene(), list = rows(), sel = new Set(store.selection);
    // reveal selected layers inside collapsed parents
    for (const id of sel) for (const a of sc.ancestors(id)) if (collapsed.has(a)) { collapsed.delete(a); return render(); }
    const peers = [...store.peers.values()];
    const sig = JSON.stringify(list.map((r) => [r.id, r.depth, r.name, r.open, r.dim, r.q.locked, r.q.visible, sel.has(r.id), peers.filter((p) => (p.sel || []).includes(r.id)).map((p) => p.color)]));
    document.getElementById('layerCount').textContent = sc.paint.length ? sc.paint.length : '';
    if (sig === lastSig) return; lastSig = sig;
    if (!list.length) { host.innerHTML = '<div class="layers-empty">This page is empty.<br>Pick a tool below and drag on the canvas to draw.</div>'; return; }
    host.innerHTML = list.map((r) => {
      const dots = peers.filter((p) => (p.sel || []).includes(r.id)).map((p) => `<i style="background:${p.color}"></i>`).join('');
      return `<div class="lrow${sel.has(r.id) ? ' sel' : ''}${r.dim ? ' dim' : ''}" role="treeitem" aria-selected="${sel.has(r.id)}" data-id="${esc(r.id)}" style="padding-left:${4 + r.depth * 14}px">` +
        `<button class="lcaret${r.kids ? (r.open ? ' open' : '') : ' none'}" type="button" tabindex="-1" aria-label="Toggle children" data-act="caret">${L.icon('chevron')}</button>` +
        `<span class="lico">${L.icon(ICON[r.q.type] || 'rect')}</span><span class="lname">${esc(r.name)}</span>` +
        (dots ? `<span class="ldots">${dots}</span>` : '') +
        `<button class="lbtn${r.q.locked ? ' on' : ''}" type="button" data-act="lock" title="${r.q.locked ? 'Unlock' : 'Lock'}" aria-label="${r.q.locked ? 'Unlock' : 'Lock'} layer">${L.icon(r.q.locked ? 'lock' : 'unlock')}</button>` +
        `<button class="lbtn${r.q.visible ? '' : ' on'}" type="button" data-act="eye" title="${r.q.visible ? 'Hide' : 'Show'}" aria-label="${r.q.visible ? 'Hide' : 'Show'} layer">${L.icon(r.q.visible ? 'eye' : 'eyeOff')}</button></div>`;
    }).join('');
    const key = store.selection.join(',');
    if (key !== lastSelKey) { lastSelKey = key; const first = host.querySelector('.lrow.sel');
      if (first) { const top = first.offsetTop, bottom = top + first.offsetHeight; if (top < host.scrollTop) host.scrollTop = top - 6; else if (bottom > host.scrollTop + host.clientHeight) host.scrollTop = bottom - host.clientHeight + 6; }
      // (not scrollIntoView: that would also scroll the page when the phone sheet is off-screen)
    }
  }
  const schedule = () => { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; render(); }); };

  function rename(rowEl) {
    const id = rowEl.dataset.id, nm = rowEl.querySelector('.lname'), cur = store.scene().name(id);
    nm.innerHTML = `<input value="${esc(cur)}" aria-label="Layer name" spellcheck="false">`;
    const input = nm.firstChild; input.focus(); input.select(); let done = false;
    const finish = (ok) => {
      if (done) return; done = true; const v = input.value.trim(); nm.textContent = v || cur;
      if (ok && v && v !== cur) store.txn((tx) => tx.set(id, 'name', v));
      lastSig = ''; render();
    };
    input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); };
    input.onblur = () => finish(true);
  }

  // ---- drag to reorder -----------------------------------------------------------------------------------------------------------
  function dropTarget(e) {
    const rowsEl = [...host.querySelectorAll('.lrow')]; let best = null;
    for (const r of rowsEl) { const b = r.getBoundingClientRect(); if (e.clientY >= b.top && e.clientY <= b.bottom) { best = { r, b }; break; } }
    if (!best) { const last = rowsEl[rowsEl.length - 1]; if (last && e.clientY > last.getBoundingClientRect().bottom) return { r: last, mode: 'after' }; if (rowsEl[0] && e.clientY < rowsEl[0].getBoundingClientRect().top) return { r: rowsEl[0], mode: 'before' }; return null; }
    const sc = store.scene(), id = best.r.dataset.id, container = sc.p(id).type === 'frame' || sc.p(id).type === 'group', f = (e.clientY - best.b.top) / best.b.height;
    const mode = container ? (f < 0.25 ? 'before' : f > 0.75 ? 'after' : 'inside') : f < 0.5 ? 'before' : 'after';
    return { r: best.r, mode };
  }
  function performDrop(ids, t) {
    store.txn((tx, sc) => {
      const tid = t.r.dataset.id; ids = A.topmost(sc, ids).filter((id) => id !== tid && !sc.isAncestor(id, tid));
      if (!ids.length) return;
      const order = A.inPaintOrder(sc, ids);
      let parent, lo, hi;
      if (t.mode === 'inside') { parent = tid; const k = sc.kids(tid).filter((x) => !ids.includes(x)); lo = k.length ? sc.raw.get(k[k.length - 1]).pos : ''; hi = null; }
      else {
        parent = sc.parent(tid) || null; const sibs = sc.kids(parent).filter((x) => !ids.includes(x)), i = sibs.indexOf(tid), P = (x) => sc.raw.get(x).pos || '';
        // the list is drawn top-first, so "before" in the panel means higher in z-order
        if (t.mode === 'before') { lo = P(tid); hi = sibs[i + 1] ? P(sibs[i + 1]) : null; } else { lo = sibs[i - 1] ? P(sibs[i - 1]) : ''; hi = P(tid); }
      }
      let key = lo;
      for (const id of order) { key = C.between(key, hi); if ((sc.parent(id) || null) === (parent || null)) tx.set(id, 'pos', key); else A.reparent(tx, sc, id, parent, key); }
    });
  }
  function onDown(e) {
    const btn = e.target.closest('[data-act]'), row = e.target.closest('.lrow'); if (!row || e.button) return;
    if (btn || e.target.tagName === 'INPUT') return;
    const id = row.dataset.id, x0 = e.clientX, y0 = e.clientY; let started = false;
    const sel = store.selection.includes(id) ? store.selection.slice() : [id];
    const mv = (ev) => {
      if (!started && Math.hypot(ev.clientX - x0, ev.clientY - y0) > 5) { started = true; row.classList.add('dragging'); document.body.style.cursor = 'grabbing'; }
      if (!started) return;
      host.querySelectorAll('.drop-before,.drop-after,.drop-in').forEach((n) => n.classList.remove('drop-before', 'drop-after', 'drop-in'));
      const t = dropTarget(ev); drag = t; if (t) t.r.classList.add(t.mode === 'inside' ? 'drop-in' : 'drop-' + t.mode);
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); document.body.style.cursor = '';
      if (started) { const t = dropTarget(ev); if (t && ev.type === 'pointerup') performDrop(sel, t); lastSig = ''; render(); return; }
      // plain click selects (shift or ctrl toggles)
      if (ev.shiftKey || ev.ctrlKey || ev.metaKey) store.toggleSel(id); else store.select([id]);
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  }
  function init() {
    host = document.getElementById('layers');
    host.addEventListener('pointerdown', onDown);
    host.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]'); if (!b) return; const row = b.closest('.lrow'), id = row.dataset.id, q = store.scene().p(id);
      if (b.dataset.act === 'caret') { collapsed.has(id) ? collapsed.delete(id) : collapsed.add(id); lastSig = ''; render(); }
      else if (b.dataset.act === 'eye') store.txn((tx) => tx.set(id, 'visible', !q.visible));
      else if (b.dataset.act === 'lock') store.txn((tx) => tx.set(id, 'locked', !q.locked));
    });
    host.addEventListener('dblclick', (e) => { const row = e.target.closest('.lrow'); if (row && !e.target.closest('[data-act]')) rename(row); });
    for (const ev of ['doc', 'sel', 'presence']) store.on(ev, schedule);
    render();
  }
  L.layers = { init, render, rename: () => { const r = host.querySelector('.lrow.sel'); if (r) rename(r); } };
})();
