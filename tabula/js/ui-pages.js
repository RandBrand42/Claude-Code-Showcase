/* TABULA - ui-pages.js : the page map and buffer pool. One square per 4 KB page of the database; frames in the pool, dirty pages and access heat are
 * overlaid live. Workloads run real queries, and LRU and Clock can be compared on the same access pattern. */
(function () {
  'use strict';
  const T = window.Tabula, S = T.storage, BT = T.btree;
  const $ = (s) => document.querySelector(s), esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const HUE = { authors: 38, customers: 150, books: 205, orders: 275, order_items: 330, reviews: 12 };
  let app, owners = new Map(), cells = [], raf = 0, selected = -1, maxPid = 0, hueOf = (n) => HUE[n] !== undefined ? HUE[n] : 90;
  const color = (o) => o.kind === 'meta' ? 'hsl(0 0% 55%)' : o.kind === 'index' ? `hsl(${hueOf(o.table)} 55% 68%)` : `hsl(${hueOf(o.name)} 64% 50%)`;

  function build() {
    const db = app.engine.db; owners = db.pageOwners(); maxPid = 0; for (const k of owners.keys()) if (k > maxPid) maxPid = k; maxPid = Math.max(maxPid, db.disk.pageCount - 1);
    const map = $('#pgMap'); map.innerHTML = ''; cells = [];
    const frag = document.createDocumentFragment();
    for (let p = 0; p <= maxPid; p++) { const o = owners.get(p) || { kind: 'free', name: 'free' }; const el = document.createElement('i'); el.className = 'pg' + (o.kind === 'index' ? ' idx' : ''); el.dataset.p = p; el.style.setProperty('--c', o.kind === 'free' ? 'hsl(0 0% 28%)' : color(o)); frag.appendChild(el); cells.push(el); }
    map.appendChild(frag);
    const names = Array.from(db.tables.keys());
    $('#pgLegend').innerHTML = names.map((n) => `<span><i style="--c:hsl(${hueOf(n)} 64% 50%)"></i>${esc(n)}</span>`).join('') + '<span><i class="o"></i>pale = a table\'s indexes</span><span><i style="--c:hsl(0 0% 55%)"></i>meta</span>';
    refresh();
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; refresh(); }); };
  function refresh() {
    const db = app.engine.db, pool = db.pool; if (!cells.length) return;
    let maxHeat = 1; for (const v of pool.heat.values()) if (v > maxHeat) maxHeat = v; const lm = Math.log(1 + maxHeat); let dirty = 0;
    for (let p = 0; p < cells.length; p++) {
      const el = cells[p], f = pool.frames.get(p), h = pool.heat.get(p) || 0;
      const inPool = !!f; const isDirty = !!(f && f.dirty); if (isDirty) dirty++;
      const cls = 'pg' + (el.classList.contains('idx') ? ' idx' : '') + (inPool ? ' in' : '') + (isDirty ? ' dirty' : '') + (h === 0 && pool.heat.size ? ' cold' : '') + (p === selected ? ' sel' : '');
      if (el.className !== cls) el.className = cls; if (h) el.style.setProperty('--o', (0.55 + 0.45 * Math.log(1 + h) / lm).toFixed(2)); else el.style.removeProperty('--o');
    }
    const s = pool.stats, n = s.hits + s.misses, ratio = n ? s.hits / n : 0;
    $('#pgStats').innerHTML = `<div class="wide"><b>${n ? (ratio * 100).toFixed(1) + '%' : '-'}</b><span>hit ratio (${s.hits.toLocaleString('en-US')} hits, ${s.misses.toLocaleString('en-US')} misses)</span><div class="meter"><i style="width:${(ratio * 100).toFixed(0)}%"></i></div></div><div><b>${pool.frames.size}</b><span>of ${pool.capacity} frames used</span></div><div><b>${s.evictions.toLocaleString('en-US')}</b><span>evictions</span></div><div><b>${dirty}</b><span>dirty pages</span></div><div><b>${s.flushes.toLocaleString('en-US')}</b><span>page writes</span></div>`;
    app.refreshChip();
  }
  function detail(p) {
    selected = p; const db = app.engine.db, o = owners.get(p) || { kind: 'free', name: 'unused' }, info = db.pageInfo(p);
    let body = '';
    const kind = info.type === S.T_HEAP ? 'heap page' : info.type === S.T_LEAF ? 'B+tree leaf' : info.type === S.T_INNER ? 'B+tree branch' : info.type === S.T_META ? 'meta page' : info.type === S.T_FREELIST ? 'free-list page' : 'unused page';
    if (info.slots) { const segs = info.slots.filter((s) => s[0]).map((s) => `<i style="width:${(s[1] / S.PAGE * 100).toFixed(2)}%"></i>`).join(''); body += `<div class="slotbar" title="record space, packed from the end of the page"><span style="flex:1"></span>${segs}</div><div>${info.slots.filter((s) => s[0]).length} of ${info.n} slots hold tuples</div>`; }
    else if (info.type === S.T_LEAF || info.type === S.T_INNER) body += `<div>${info.n} ${info.type === S.T_LEAF ? 'entries' : 'separator keys'}, next leaf ${info.next || 'none'}</div>`;
    const pct = info.used !== undefined ? Math.round(100 * info.used / S.PAGE) : 0;
    $('#pgDetail').innerHTML = `<h4>Page ${p} <span style="color:var(--dim);font-weight:500">${kind}</span></h4><div>owner: <b>${esc(o.kind === 'index' ? o.name + ' (index on ' + o.table + ')' : o.name)}</b></div><div>fill: <b>${pct}%</b> (${info.used || 0} of ${S.PAGE} bytes)</div>${body}<div>pageLSN <b>${info.lsn}</b> &middot; ${info.resident ? 'in the buffer pool' + (info.dirty ? ', <b style="color:var(--warm)">dirty</b>' : '') : 'on disk only'}</div><div>accesses since reset: <b>${db.pool.heat.get(p) || 0}</b></div>`;
    refresh();
  }
  // ---------------------------------------------------------------- workloads
  const run = (sql) => app.sess.execute(sql);
  function workload(kind) {
    const db = app.engine.db, pool = db.pool, s0 = Object.assign({}, pool.stats); const t0 = performance.now(); let label = '';
    const sess = app.engine.session();
    if (kind === 'scan') { sess.execute('SELECT count(*), sum(qty) FROM order_items'); label = 'Scanned order_items'; }
    else if (kind === 'lookups') { for (let i = 0; i < 500; i++) { const id = 1 + Math.floor(Math.pow(Math.random(), 2.2) * 3000); sess.execute(`SELECT * FROM customers WHERE id = ${id}`); } label = '500 customer lookups by key (skewed towards low ids)'; }
    else { for (let i = 0; i < 40; i++) sess.execute(`SELECT count(*), sum(oi.qty) FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.customer_id = ${1 + (i % 8)}`); label = '40 joins over 8 hot customers'; }
    const s = pool.stats, hits = s.hits - s0.hits, miss = s.misses - s0.misses, ms = performance.now() - t0;
    $('#pgNote').innerHTML = `<b>${label}:</b> ${(hits + miss).toLocaleString('en-US')} page requests, ${hits.toLocaleString('en-US')} hits, ${miss.toLocaleString('en-US')} misses (${hits + miss ? (100 * hits / (hits + miss)).toFixed(1) : 0}% hit) in ${ms.toFixed(0)} ms.`; refresh();
  }
  function compare() {
    const db = app.engine.db, pool = db.pool, cap = pool.capacity, was = pool.policy; const out = [];
    for (const pol of ['lru', 'clock']) {
      pool.flushAll(); pool.frames.clear(); pool.setPolicy(pol); pool.resetStats(); const sess = app.engine.session(); let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
      for (let r = 0; r < 3; r++) { for (let i = 0; i < 120; i++) sess.execute(`SELECT * FROM customers WHERE id = ${1 + Math.floor(Math.pow(rnd(), 2) * 3000)}`); sess.execute('SELECT count(*) FROM order_items WHERE qty > 5'); for (let i = 0; i < 120; i++) sess.execute(`SELECT * FROM customers WHERE id = ${1 + Math.floor(Math.pow(rnd(), 2) * 3000)}`); }
      const s = pool.stats; out.push([pol, s.hits / (s.hits + s.misses), s.misses, s.evictions]);
    }
    pool.setPolicy(was); $('#pgPolicy').value = was; pool.resetStats();
    $('#pgNote').innerHTML = `<b>Same workload, ${cap} frames:</b> ` + out.map((o) => `${o[0].toUpperCase()} ${(o[1] * 100).toFixed(1)}% hit (${o[2].toLocaleString('en-US')} misses, ${o[3].toLocaleString('en-US')} evictions)`).join(' &nbsp;|&nbsp; ') + '. The workload alternates skewed key lookups with a full scan of order_items. Clock approximates LRU with one reference bit per frame, so on a mix like this the two land close together; a scan larger than the pool evicts the hot pages under either policy.'; refresh();
  }
  function init(a) {
    app = a; const map = $('#pgMap');
    map.addEventListener('mousemove', (e) => { const el = e.target.closest('.pg'); const tip = $('#tip'); if (!el) { tip.hidden = true; return; } const p = +el.dataset.p; const o = owners.get(p) || { kind: 'free', name: 'unused' }; const pool = app.engine.db.pool;
      tip.hidden = false; tip.innerHTML = `<b>page ${p}</b> ${esc(o.kind === 'index' ? o.name : o.name)} ${o.kind === 'index' ? '(index)' : ''}<br>${pool.frames.has(p) ? 'cached' : 'on disk'} &middot; ${pool.heat.get(p) || 0} accesses`; tip.style.left = Math.min(innerWidth - 290, e.clientX + 14) + 'px'; tip.style.top = (e.clientY + 14) + 'px'; });
    map.addEventListener('mouseleave', () => { $('#tip').hidden = true; });
    map.addEventListener('click', (e) => { const el = e.target.closest('.pg'); if (el) detail(+el.dataset.p); });
    $('#pgSize').oninput = (e) => { const n = +e.target.value; $('#pgSizeV').textContent = n; app.engine.db.pool.resize(n); refresh(); };
    $('#pgPolicy').onchange = (e) => { app.engine.db.pool.setPolicy(e.target.value); };
    $('#pgReset').onclick = () => { app.engine.db.pool.resetStats(); $('#pgNote').textContent = 'Counters and heat reset.'; refresh(); };
    $('#pgCompare').onclick = compare;
    document.querySelectorAll('[data-wl]').forEach((b) => (b.onclick = () => workload(b.dataset.wl)));
    attach();
  }
  function attach() { const pool = app.engine.db.pool; $('#pgSize').value = pool.capacity; $('#pgSizeV').textContent = pool.capacity; $('#pgPolicy').value = pool.policy; pool.onEvent = schedule; }
  function show() { if (!app) return; build(); }
  T.UI = T.UI || {}; T.UI.pages = { init, show, engineChanged(e) { if (app) { attach(); if (app.view === 'pages') build(); } }, afterQuery() { if (app && app.view === 'pages') schedule(); } };
})();
