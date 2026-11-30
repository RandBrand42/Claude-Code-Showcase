/* TABULA - ui-grid.js : the result grid. Rows are windowed (only the visible ones exist in the DOM) so 50,000 rows scroll smoothly. */
(function () {
  'use strict';
  const V = window.Tabula.values, ROW = 26, NUMW = 46;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  let obs = null;
  function render(el, res, opts) {
    el.innerHTML = ''; el.scrollTop = 0; el.scrollLeft = 0;
    if (!res || !res.cols || !res.cols.length) { el.innerHTML = `<div class="empty"><div><b>${res && res.message ? esc(res.message) : 'No result yet'}</b>${res && res.rowCount !== undefined && res.kind !== 'txn' && res.kind !== 'ddl' ? res.rowCount + ' row(s) affected' : 'Run a query with Ctrl+Enter'}</div></div>`; return; }
    const cols = res.cols, rows = res.rows, n = rows.length;
    if (!n) { const hd = cols.map((c) => `<span style="width:${Math.max(90, c.name.length * 8 + 30)}px">${esc(c.name)}<small>${V.typeName(c.type)}</small></span>`).join(''); el.innerHTML = `<div class="gh"><span class="rn" style="width:${NUMW}px"></span>${hd}</div><div class="empty"><div><b>0 rows</b>The query ran and returned nothing</div></div>`; return; }
    const widths = cols.map((c, i) => { let w = c.name.length * 7.2 + 44; const lim = Math.min(n, 300); for (let r = 0; r < lim; r++) { const v = rows[r][i]; const l = v === null ? 4 : String(typeof v === 'number' && c.type === 'real' ? V.fmtReal(v) : v).length; const t = l * 7.4 + 24; if (t > w) w = t; } return Math.round(Math.max(64, Math.min(w, 380))); });
    const head = document.createElement('div'); head.className = 'gh';
    head.innerHTML = `<span class="rn" style="width:${NUMW}px"></span>` + cols.map((c, i) => `<span style="width:${widths[i]}px" title="${esc(c.name)} (${V.typeName(c.type)})">${esc(c.name)}<small>${V.typeName(c.type).toLowerCase()}</small></span>`).join('');
    const body = document.createElement('div'); body.className = 'body2'; body.style.height = n * ROW + 'px';
    el.appendChild(head); el.appendChild(body);
    const num = cols.map((c) => c.type === 'int' || c.type === 'real');
    const cell = (v, i) => {
      if (v === null || v === undefined) return `<span class="nul" style="width:${widths[i]}px">NULL</span>`;
      const t = cols[i].type, s = esc(V.show(v, t)); const cls = typeof v === 'boolean' ? 'b' : num[i] ? 'r' : '';
      return `<span class="${cls}" style="width:${widths[i]}px" title="${s.length > 30 ? s : ''}">${s}</span>`;
    };
    let first = -1, last = -1, raf = 0;
    const draw = () => {
      raf = 0; const h = el.clientHeight, top = el.scrollTop;
      const a = Math.max(0, Math.floor((top - 30) / ROW) - 4), b = Math.min(n, Math.ceil((top + h) / ROW) + 4);
      if (a === first && b === last) return; first = a; last = b;
      let html = '';
      for (let r = a; r < b; r++) { const row = rows[r]; let cs = `<span class="rn" style="width:${NUMW}px">${r + 1}</span>`; for (let i = 0; i < cols.length; i++) cs += cell(row[i], i); html += `<div class="gr" style="top:${r * ROW}px">${cs}</div>`; }
      body.innerHTML = html;
    };
    el.onscroll = () => { if (!raf) raf = requestAnimationFrame(draw); };
    draw(); if (obs) obs.disconnect(); if (window.ResizeObserver) { obs = new ResizeObserver(() => { first = last = -1; draw(); }); obs.observe(el); }
  }
  window.Tabula.Grid = { render };
})();
