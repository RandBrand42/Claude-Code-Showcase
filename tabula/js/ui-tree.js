/* TABULA - ui-tree.js : the B+tree view. Top: a small real BTree (four keys per node) drawn live; each insert / delete / search is animated
 * (the search path lights up, then splits, merges and borrows flash). Bottom: any real index of the bookshop, shown level by level, with the
 * path a lookup takes from the root to a leaf. */
(function () {
  'use strict';
  const T = window.Tabula, S = T.storage, V = T.values, BT = T.btree;
  const $ = (s) => document.querySelector(s), esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const NW = 34, GAP = 18, LVL = 84, TOP = 34;
  const START = [50, 20, 80, 10, 30, 60, 90, 25, 35, 65, 85, 95, 5, 15, 22, 28, 70, 40];
  let app, tree, pool, busy = false, nextAsc = 100; const present = new Set();
  let stage, svg; const els = new Map();

  function make() {
    const disk = new S.Disk(), wal = new S.WAL(disk); pool = new S.BufferPool(disk, wal, 64, 'lru');
    const m = pool.mtr(); tree = BT.BTree.create(pool, m, { ncols: 1, maxKeys: 4 }); m.commit(null); present.clear();
  }
  const ins = (k) => { const m = pool.mtr(); const ok = tree.insert(m, [k], k); m.commit(null); if (ok) present.add(k); return ok; };
  const del = (k) => { const m = pool.mtr(); const ok = tree.delete(m, [k], k); m.commit(null); if (ok) present.delete(k); return ok; };

  function layout() {
    const recs = new Map(), levels = []; let x = 0;
    const dfs = (id, d) => {
      const n = tree.node(id); const r = { id, leaf: n.leaf, keys: n.keys.map((k) => k[0]), kids: n.leaf ? [] : n.children.slice(), d, next: n.next }; recs.set(id, r); (levels[d] = levels[d] || []).push(r);
      r.w = Math.max(1, r.keys.length) * NW + 2;
      if (n.leaf) { r.x = x; x += r.w + GAP; } else { r.kids.forEach((c) => dfs(c, d + 1)); const a = recs.get(r.kids[0]), b = recs.get(r.kids[r.kids.length - 1]); r.x = (a.x + a.w / 2 + b.x + b.w / 2) / 2 - r.w / 2; }
      r.y = TOP + d * LVL;
    };
    dfs(tree.root, 0); return { recs, levels, width: Math.max(x - GAP, 60), height: TOP + levels.length * LVL };
  }
  function render(opts) {
    opts = opts || {}; const L = layout(); const box = $('#treeBox'); const avail = Math.max(300, box.clientWidth - 8); const sc = Math.max(0.5, Math.min(1, avail / (L.width + 40))); const offX = Math.max(20, (avail / sc - L.width) / 2);
    stage.style.transformOrigin = '0 0'; stage.style.transform = sc < 1 ? `scale(${sc})` : ''; stage.style.width = (L.width + offX * 2) + 'px'; stage.style.height = (L.height + 10) + 'px'; box.style.overflowX = sc <= 0.5 ? 'auto' : 'hidden'; box.style.height = Math.round((L.height + 24) * sc + 16) + 'px';
    const seen = new Set();
    for (const r of L.recs.values()) {
      seen.add(r.id); let el = els.get(r.id);
      if (!el) { el = document.createElement('div'); el.className = 'bnode enter'; el.style.left = (r.x + offX) + 'px'; el.style.top = r.y + 'px'; stage.appendChild(el); els.set(r.id, el); requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('enter'))); }
      el.classList.toggle('leaf', r.leaf); el.style.left = (r.x + offX) + 'px'; el.style.top = r.y + 'px'; el.style.width = r.w + 'px';
      el.innerHTML = `<span class="pid">#${r.id}</span>` + (r.keys.length ? r.keys.map((k) => `<i data-k="${k}">${k}</i>`).join('') : '<i style="color:var(--faint)">empty</i>');
    }
    for (const [id, el] of els) if (!seen.has(id)) { el.style.opacity = 0; el.style.transform = 'scale(.6)'; els.delete(id); setTimeout(() => el.remove(), 450); }
    // edges: parent bottom-centre to child top-centre; dashed links between sibling leaves
    let d = '', leafLn = '';
    for (const r of L.recs.values()) {
      for (const c of r.kids) { const k = L.recs.get(c); const x1 = r.x + offX + r.w / 2, y1 = r.y + 30, x2 = k.x + offX + k.w / 2, y2 = k.y; d += `M${x1} ${y1}C${x1} ${y1 + 26} ${x2} ${y2 - 26} ${x2} ${y2}`; }
      if (r.leaf && r.next && L.recs.get(r.next)) { const k = L.recs.get(r.next); leafLn += `M${r.x + offX + r.w} ${r.y + 15}L${k.x + offX} ${k.y + 15}`; }
    }
    svg.setAttribute('width', L.width + offX * 2); svg.setAttribute('height', L.height + 10); svg.innerHTML = `<path d="${d}"/><path class="leafln" d="${leafLn}"/>`;
    const st = tree.check(); const fill = st.leaves ? Math.round(100 * st.entries / (st.leaves * 4)) : 0;
    $('#btStats').innerHTML = `<div><b>${st.height}</b><span>height</span></div><div><b>${st.nodes}</b><span>nodes</span></div><div><b>${st.entries}</b><span>keys</span></div><div><b>${fill}%</b><span>leaf fill</span></div>`;
    return L;
  }
  const flash = (id, cls, ms) => { const el = els.get(id); if (!el) return; el.classList.add(cls); setTimeout(() => el.classList.remove(cls), ms || 1100); };
  const kindName = (id) => { try { return tree.node(id).leaf ? 'leaf' : 'branch'; } catch (e) { return 'node'; } };
  function logEvents(evs, key, before) {
    const out = [];
    for (const e of evs) {
      switch (e.type) {
        case 'insert': out.push(['insert', `Inserted <b>${key}</b> into leaf <b>#${e.page}</b>`]); break;
        case 'delete': out.push(['delete', `Removed <b>${key}</b> from leaf <b>#${e.page}</b>`]); break;
        case 'split': out.push(['split', `${kindName(e.page)} <b>#${e.page}</b> overflowed (more than 4 keys) and split in two: the new right half is <b>#${e.other}</b>; a separator key moved up to the parent`]); break;
        case 'rootsplit': out.push(['split', `The <b>root</b> split. A new root <b>#${e.page}</b> now sits above <b>#${e.other}</b> and its sibling, so the tree is <b>one level taller</b>`]); break;
        case 'merge': out.push(['merge', `<b>#${e.other}</b> fell below half full and was <b>merged</b> into <b>#${e.page}</b>; its page went back to the free list`]); break;
        case 'borrow': out.push(['borrow', `<b>#${e.page}</b> and <b>#${e.other}</b> too full to merge: they <b>rebalanced</b> and the parent separator changed`]); break;
        case 'collapse': out.push(['merge', `The root was left with one child, so the child moved up: the tree is <b>one level shorter</b>`]); break;
      }
    }
    const ul = $('#btLog'); for (const [t, h] of out.reverse()) { const li = document.createElement('li'); li.className = 'new t-' + t; li.innerHTML = `<span class="tag">${t}</span>${h}`; ul.insertBefore(li, ul.firstChild); }
    while (ul.children.length > 40) ul.removeChild(ul.lastChild);
  }
  const delay = () => [1100, 700, 450, 250, 90][+$('#btSpeed').value - 1];
  async function walk(path, key) { for (const id of path) { flash(id, 'flash-path', delay() * 1.6); await sleep(delay() * 0.8); } }
  async function op(kind, key) {
    if (busy) return; if (!Number.isFinite(key)) { app.toast('Type a whole number first'); return; }
    busy = true; try {
      const path = tree.path([key]);
      if (kind === 'find') {
        await walk(path, key); const leaf = tree.node(path[path.length - 1]); const hit = leaf.keys.some((k) => k[0] === key);
        const li = document.createElement('li'); li.className = 'new t-found'; li.innerHTML = `<span class="tag">search</span>${hit ? `Found <b>${key}</b> in leaf <b>#${leaf.id}</b>` : `<b>${key}</b> is not in the tree (the search ends in leaf <b>#${leaf.id}</b>)`} after reading <b>${path.length}</b> page${path.length > 1 ? 's' : ''}: ${path.map((p) => '#' + p).join(' &rarr; ')}`; $('#btLog').insertBefore(li, $('#btLog').firstChild);
        if (hit && els.get(leaf.id)) els.get(leaf.id).querySelectorAll('i').forEach((i) => i.classList.toggle('hit', +i.dataset.k === key)); setTimeout(() => stage.querySelectorAll('.hit').forEach((i) => i.classList.remove('hit')), 2500);
        return;
      }
      if (kind === 'insert' && present.has(key)) { app.toast(`${key} is already in the tree`); return; }
      if (kind === 'delete' && !present.has(key)) { app.toast(`${key} is not in the tree`); return; }
      await walk(path, key);
      kind === 'insert' ? ins(key) : del(key);
      const evs = tree.events.slice(); render(); logEvents(evs, key);
      for (const e of evs) { if (e.type === 'split') { flash(e.page, 'flash-split'); flash(e.other, 'flash-new'); } else if (e.type === 'rootsplit') { flash(e.page, 'flash-split'); } else if (e.type === 'merge') { flash(e.page, 'flash-merge'); } else if (e.type === 'borrow') { flash(e.page, 'flash-split'); flash(e.other, 'flash-split'); } else if (e.type === 'insert') flash(e.page, 'flash-new'); }
      await sleep(delay());
    } finally { busy = false; }
  }
  async function many(list, kind) { for (const k of list) { await op(kind, k); } }
  const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

  // ---------------------------------------------------------------- the real index explorer
  function riFill() {
    const sel = $('#riSel'); const prev = sel.value; sel.innerHTML = '';
    for (const t of app.engine.db.tables.values()) for (const ix of t.indexes) { const o = document.createElement('option'); o.value = t.name + '|' + ix.name; o.textContent = `${ix.name}  (${t.name}: ${ix.def.cols.map((c) => c.name).join(', ')})`; sel.appendChild(o); }
    if (prev && Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev; else { const o = Array.from(sel.options).find((x) => /idx_orders_customer/.test(x.value)); if (o) sel.value = o.value; }
  }
  function riLookup() {
    const [tn, iname] = $('#riSel').value.split('|'); const t = app.engine.db.table(tn); const ix = t.indexes.find((x) => x.name === iname); if (!ix) return;
    const raw = $('#riKey').value.trim(); const key = raw !== '' && !isNaN(Number(raw)) ? Number(raw) : raw; const tr = ix.tree;
    const st = tr.check(); const levelsIds = []; const walk = (id, d) => { (levelsIds[d] = levelsIds[d] || []).push(id); const n = tr.node(id); if (!n.leaf) n.children.forEach((c) => walk(c, d + 1)); }; walk(tr.root, 0);
    const path = key === '' ? [] : tr.path([key]); const pset = new Set(path);
    $('#riLevels').innerHTML = levelsIds.map((ids, d) => {
      const leaf = d === levelsIds.length - 1; const cap = 360; const cells = ids.slice(0, cap).map((id) => `<i class="cell${pset.has(id) ? ' path' : ''}${d === 0 ? ' root' : ''}" title="page #${id}"></i>`).join('') + (ids.length > cap ? `<span class="hint">+${ids.length - cap}</span>` : '');
      const keys = st.levels[d] ? st.levels[d].keys : 0;
      return `<div class="lvl${leaf ? '' : ' int'}"><div class="lt"><b>${d === 0 ? (leaf ? 'root (leaf)' : 'root') : leaf ? 'leaves' : 'branches'}</b> ${ids.length.toLocaleString('en-US')} page${ids.length > 1 ? 's' : ''}<br>${keys.toLocaleString('en-US')} ${leaf ? 'entries' : 'separators'}</div><div class="cells">${cells}</div></div>`;
    }).join('');
    let leafHtml = '';
    if (path.length) { const leaf = tr.node(path[path.length - 1]); const idx = leaf.keys.findIndex((k) => V.cmp(k[0], key) >= 0); const a = Math.max(0, idx < 0 ? leaf.keys.length - 6 : idx - 3), b = Math.min(leaf.keys.length, a + 9);
      leafHtml = `leaf #${leaf.id}: ` + leaf.keys.slice(a, b).map((k, i) => { const hit = V.cmp(k[0], key) === 0; const rid = leaf.rids[a + i]; return `${hit ? '<b>' : ''}${esc(String(k[0]))}${hit ? '</b>' : ''} &rarr; row ${Math.floor(rid / 4096)}:${rid % 4096}`; }).join(' &nbsp; ') + (a > 0 ? '' : ''); }
    $('#riHint').textContent = path.length ? `A lookup reads ${path.length} page${path.length > 1 ? 's' : ''} (blue) out of ${st.nodes.toLocaleString('en-US')}: ${path.map((p) => '#' + p).join(' > ')}` : `${st.nodes} pages, height ${st.height}, ${st.entries.toLocaleString('en-US')} entries, leaves ${(st.fill * 100).toFixed(0)}% full`;
    const lv = document.createElement('div'); lv.className = 'leafview'; lv.innerHTML = leafHtml; $('#riLevels').appendChild(lv);
  }

  function init(a) {
    app = a; stage = document.createElement('div'); stage.style.cssText = 'position:relative;min-width:100%;'; svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'bedges'); stage.appendChild(svg); $('#treeBox').appendChild(stage);
    reset(); riFill();
    $('#btIns').onclick = () => op('insert', parseInt($('#btKey').value, 10)); $('#btDel').onclick = () => op('delete', parseInt($('#btKey').value, 10)); $('#btFind').onclick = () => op('find', parseInt($('#btKey').value, 10));
    $('#btKey').onkeydown = (e) => { if (e.key === 'Enter') $('#btIns').click(); };
    $('#btSeq').onclick = () => { const mx = Math.max(nextAsc, ...present, 0); const ks = Array.from({ length: 10 }, (_, i) => mx + 1 + i); nextAsc = mx + 11; many(ks, 'insert'); };
    $('#btRand').onclick = () => { const ks = []; while (ks.length < 10) { const k = rand(1, 199); if (!present.has(k) && !ks.includes(k)) ks.push(k); } many(ks, 'insert'); };
    $('#btRemoveSome').onclick = () => { const arr = Array.from(present); const ks = []; while (ks.length < Math.min(5, arr.length)) { const k = arr[rand(0, arr.length - 1)]; if (!ks.includes(k)) ks.push(k); } many(ks, 'delete'); };
    $('#btReset').onclick = () => { if (!busy) reset(); };
    $('#riGo').onclick = riLookup; $('#riSel').onchange = () => { $('#riKey').value = ''; riLookup(); }; $('#riKey').onkeydown = (e) => { if (e.key === 'Enter') riLookup(); };
  }
  function reset() { make(); for (const k of START) ins(k); nextAsc = 100; els.forEach((e) => e.remove()); els.clear(); $('#btLog').innerHTML = '<li class="new"><span class="tag">start</span>A tree with 18 keys. Every node holds at most 4 keys; try inserting <b>42</b>, then <b>+10 ascending</b>.</li>'; render(); }
  function show() { if (!app) return; riFill(); riLookup(); setTimeout(() => render(), 30); }
  T.UI = T.UI || {}; T.UI.tree = { init, show, engineChanged() { if (app) { riFill(); } } };
})();
