/* TABULA - ui-plan.js : EXPLAIN / EXPLAIN ANALYZE as an interactive tree. Each operator is a card with estimated vs actual rows (amber when the
 * estimate is off by 3x, red from 10x), its time split into self and children, and a bar for its share of the run. Click a card to expand it. */
(function () {
  'use strict';
  const Ex = window.Tabula.explain;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const fmtN = (x) => x >= 100 ? Math.round(x).toLocaleString('en-US') : x >= 10 ? x.toFixed(0) : x >= 1 ? x.toFixed(1) : x.toFixed(2);
  const fmtMs = (x) => x >= 100 ? x.toFixed(0) + ' ms' : x >= 1 ? x.toFixed(1) + ' ms' : (x * 1000).toFixed(0) + ' us';
  const COLOR = { Scan: 'var(--blue)', IndexScan: 'var(--accent)', Join: 'var(--violet)', Aggregate: 'var(--teal)', Sort: 'var(--warm)', Window: 'var(--teal)', Limit: 'var(--dim)', Filter: 'var(--dim)', Project: 'var(--faint)', Distinct: 'var(--teal)', SetOp: 'var(--violet)', CteScan: 'var(--blue)', RecursiveCte: 'var(--violet)', WorkScan: 'var(--blue)', Values: 'var(--faint)', OneRow: 'var(--faint)' };

  function render(el, res) {
    el.innerHTML = '';
    if (!res || !res.planTree) { el.innerHTML = '<div class="empty"><div><b>No plan yet</b>Run a SELECT, or press Explain, to see how Tabula executes it</div></div>'; return; }
    const tree = res.planTree, analyze = !!tree.act; let total = tree.act ? tree.act.ms : 0;
    const maxCost = tree.cost || 1;
    const sum = document.createElement('div'); sum.className = 'psum';
    const io = res.io ? ` <span>buffer pool: <b>${res.io.hits}</b> hits, <b>${res.io.misses}</b> misses</span>` : '';
    sum.innerHTML = `<span>planning <b>${fmtMs(res.planMs || 0)}</b></span>` + (analyze ? `<span>execution <b>${fmtMs(res.execMs || total)}</b></span>` : '<span>not executed (estimates only)</span>') + (analyze && (res.resultRows !== undefined || res.kind === 'select') ? `<span><b>${(res.resultRows !== undefined ? res.resultRows : res.rowCount).toLocaleString('en-US')}</b> rows out</span>` : '') + io +
      `<span class="pleg"><span><i style="background:var(--warm)"></i>estimate off 3x</span><span><i style="background:var(--bad)"></i>off 10x or more</span></span>`;
    el.appendChild(sum);
    const ul = document.createElement('ul'); ul.className = 'ptree'; ul.appendChild(node(tree, analyze, total, maxCost, null)); el.appendChild(ul);
    el.onclick = (e) => { const n = e.target.closest('.pn'); if (!n) return; const was = n.classList.contains('sel'); el.querySelectorAll('.pn.sel').forEach((x) => x.classList.remove('sel')); if (!was) n.classList.add('sel'); };
  }
  function node(t, analyze, total, maxCost, role) {
    const li = document.createElement('li'); const card = document.createElement('div'); const compact = ['Limit', 'Project', 'Distinct', 'Sort', 'Filter'].includes(t.op); card.className = 'pn' + (t.light ? ' light' : '') + (compact ? ' compact' : ''); card.style.setProperty('--c', COLOR[t.op] || 'var(--accent)');
    const act = t.act; let est = `<span class="est">est <b>${fmtN(t.est)}</b></span>`, actual = '', self = 0;
    if (analyze && act) {
      const per = act.rows / Math.max(1, act.loops), f = Ex.errFactor(t), cls = f >= 10 ? 'red' : f >= 3 ? 'amber' : '';
      est = `<span class="est ${cls}" title="${cls ? 'the optimiser estimated ' + fmtN(t.est) + ' rows per run, the node produced ' + fmtN(per) : 'estimate close to the truth'}">est <b>${fmtN(t.est)}</b>${cls ? ' vs <b>' + fmtN(per) + '</b>' : ''}</span>`;
      actual = `<span>actual <b>${fmtN(per)}</b>${act.loops > 1 ? ' x ' + act.loops.toLocaleString('en-US') + ' loops' : ''}</span>`;
      const kids = t.children.reduce((s, c) => s + (c.act ? c.act.ms : 0), 0) + t.subplans.reduce((s, c) => s + (c.tree.act ? c.tree.act.ms : 0), 0); self = Math.max(0, act.ms - kids);
      actual += `<span><b>${fmtMs(act.ms)}</b></span>`;
    }
    const det = t.details.map((d) => `<div>${esc(d)}</div>`).join('') + (act && act.removed ? `<div>rows removed by filter: ${act.removed.toLocaleString('en-US')} of ${(act.scanned || 0).toLocaleString('en-US')} read</div>` : (act && act.scanned && !act.removed && t.op !== 'Project' ? `<div>rows read: ${act.scanned.toLocaleString('en-US')}</div>` : '')) + (act && act.built !== undefined ? `<div>hash table built from ${act.built.toLocaleString('en-US')} rows</div>` : '') + (act && act.sorted ? `<div>rows sorted: ${act.sorted.toLocaleString('en-US')}</div>` : '') + (t.elided ? '<div>the index already delivers this order, so no Sort is needed</div>' : '');
    const bar = analyze && act && total > 0 ? `<div class="pbar" title="self time ${fmtMs(self)}"><i style="width:${Math.min(100, self / total * 100).toFixed(1)}%"></i></div>` : `<div class="pbar" title="cost ${t.cost.toFixed(1)}"><i class="cost" style="width:${Math.min(100, t.cost / maxCost * 100).toFixed(1)}%"></i></div>`;
    const exp = `<div class="pexp">${analyze && act ? `<div>estimated <b>${fmtN(t.est)}</b> rows, actual <b>${fmtN(act.rows / Math.max(1, act.loops))}</b> per run over <b>${act.loops}</b> run(s); self time <b>${fmtMs(self)}</b> of <b>${fmtMs(act.ms)}</b>${Ex.errFactor(t) >= 3 ? `; the estimate is off by <b>${Ex.errFactor(t).toFixed(0)}x</b>` : ''}</div>` : ''}<div>cost <b>${Ex.fmtCost(t.startup)}..${Ex.fmtCost(t.cost)}</b> (startup..total, in units of one sequential page read)</div><div>output: ${esc(t.cols.slice(0, 14).join(', '))}${t.cols.length > 14 ? ', ...' : ''}</div></div>`;
    const inline = compact ? t.details.map((d) => esc((d.length > 70 ? d.slice(0, 68) + '..' : d).replace(/^Sort Key: /, 'by '))).join('; ') : '';
    card.innerHTML = `<div class="phead"><span class="plab">${role ? `<small>${esc(role)}: </small>` : ''}${esc(t.label)}${inline ? ` <small>${inline}</small>` : ''}</span><span class="prow">${est}${actual}<span title="total cost">cost <b>${Ex.fmtCost(t.cost)}</b></span></span></div>${!compact && det ? `<div class="pdet">${det}</div>` : ''}${compact ? '' : bar}${exp}`;
    li.appendChild(card);
    const kids = t.children.slice(); const subs = t.subplans;
    if (kids.length || subs.length) {
      const ul = document.createElement('ul');
      kids.forEach((c) => ul.appendChild(node(c, analyze, total, maxCost, c.role || null)));
      subs.forEach((s) => { const sl = document.createElement('li'); sl.innerHTML = `<div class="psub">${esc(s.label)}</div>`; const u2 = document.createElement('ul'); u2.appendChild(node(s.tree, analyze, total, maxCost, null)); sl.appendChild(u2); ul.appendChild(sl); });
      li.appendChild(ul);
    }
    return li;
  }
  window.Tabula.PlanView = { render };
})();
