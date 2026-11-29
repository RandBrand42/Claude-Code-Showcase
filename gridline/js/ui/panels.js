/* GRIDLINE - panels.js : the live chart panel (plots any ranges, redraws as you type) and the pivot panel (group / aggregate over a whole sheet, with a chart). */
(function (root) {
  'use strict';
  const G = root.Gridline, F = G.fmt, V = G.values, Fm = G.formula, R = G.refs, P = G.pivot;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const MAXPTS = 40;

  /** "Sheet!B2:B9" -> {sid, r1, c1, r2, c2} or null */
  function parseRange(app, text, defSid) {
    text = (text || '').trim(); if (!text) return null;
    const m = Fm.scanRef(text, 0); if (!m || m.end !== text.length) return null;
    const ref = m.ref, sh = ref.sheet ? app.wb.sheet(ref.sheet) : app.wb.sheets[defSid]; if (!sh) return null;
    const lastR = Math.max(sh.maxRow, 0), lastC = Math.max(sh.maxCol, 0);
    return { sid: sh.sid, r1: Math.min(ref.r1, ref.r2), r2: Math.min(lastR, Math.max(ref.r1, ref.r2)), c1: Math.min(ref.c1, ref.c2), c2: Math.min(lastC, Math.max(ref.c1, ref.c2)) };
  }
  const rangeText = (app, g) => { const sh = app.wb.sheets[g.sid]; return Fm.refToString({ sheet: sh.name, kind: g.r1 === g.r2 && g.c1 === g.c2 ? 'cell' : 'range', r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c2, ar1: false, ac1: false, ar2: false, ac2: false }); };

  class ChartPanel {
    constructor(app, host) {
      this.app = app; this.host = host; this.cfg = { kind: 'bar', labels: 'Portfolio!B2:B9', values: 'Portfolio!F2:H9' }; this.follow = false; this.sig = '';
      host.innerHTML = `
        <div class="seg" role="group" aria-label="Chart type"><button type="button" data-k="bar" aria-pressed="true">Bars</button><button type="button" data-k="column" aria-pressed="false">Columns</button><button type="button" data-k="line" aria-pressed="false">Line</button><button type="button" data-k="area" aria-pressed="false">Area</button></div>
        <div class="chartbox grow"><canvas aria-label="Chart of the selected ranges" role="img"></canvas></div>
        <div class="legend" id="cLegend"></div>
        <div class="field"><label for="cLabels">Labels (category range)</label><input class="in" id="cLabels" spellcheck="false" autocomplete="off"></div>
        <div class="field"><label for="cValues">Values (one series per column)</label><input class="in" id="cValues" spellcheck="false" autocomplete="off"></div>
        <div class="row2"><button class="btn txt" id="cSel" type="button" style="border-color:var(--line)">Plot selection</button><button class="btn txt" id="cFollow" type="button" aria-pressed="false" style="border-color:var(--line)">Follow selection</button></div>
        <p class="note" id="cNote"></p>`;
      this.chart = new G.Chart(host.querySelector('canvas')); this.legend = host.querySelector('#cLegend'); this.note = host.querySelector('#cNote');
      this.iL = host.querySelector('#cLabels'); this.iV = host.querySelector('#cValues'); this.iL.value = this.cfg.labels; this.iV.value = this.cfg.values;
      host.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => { this.cfg.kind = b.dataset.k; host.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); this.refresh(true); }));
      for (const i of [this.iL, this.iV]) i.addEventListener('input', () => this.refresh(true));
      host.querySelector('#cSel').addEventListener('click', () => this.fromSelection(true));
      const fb = host.querySelector('#cFollow'); fb.addEventListener('click', () => { this.follow = !this.follow; fb.setAttribute('aria-pressed', String(this.follow)); if (this.follow) this.fromSelection(false); });
    }
    /** plot the current selection: a leading text column becomes the labels */
    fromSelection(toast) {
      const app = this.app, s = app.selectionRect(), sh = app.wb.sheets[app.sid]; if (!s) return;
      let { r1, r2, c1, c2 } = s; r2 = Math.min(r2, sh.maxRow); c2 = Math.min(c2, sh.maxCol);
      const firstTextual = (() => { for (let r = r1; r <= Math.min(r2, r1 + 8); r++) { const v = sh.get(r, c1); if (typeof v === 'string') return true; if (typeof v === 'number') return false; } return false; })();
      let lab, val;
      if (firstTextual && c2 > c1) { lab = { sid: sh.sid, r1, r2, c1, c2: c1 }; val = { sid: sh.sid, r1, r2, c1: c1 + 1, c2 }; }
      else { lab = { sid: sh.sid, r1, r2, c1: Math.max(0, c1 - 1), c2: Math.max(0, c1 - 1) }; val = { sid: sh.sid, r1, r2, c1, c2 }; if (typeof sh.get(r1, lab.c1) !== 'string') lab = null; }
      if (r2 < r1 || val.c2 < val.c1) { if (toast) app.toast('Select some numbers to plot'); return; }
      this.iV.value = rangeText(app, val); this.iL.value = lab ? rangeText(app, lab) : ''; this.refresh(true);
    }
    spec() {
      const app = this.app, wb = app.wb, v = parseRange(app, this.iV.value, app.sid), l = parseRange(app, this.iL.value, app.sid);
      this.iV.classList.toggle('bad', !v && !!this.iV.value.trim()); this.iL.classList.toggle('bad', !l && !!this.iL.value.trim());
      if (!v) return null; const sh = wb.sheets[v.sid], rows = Math.min(v.r2 - v.r1 + 1, MAXPTS), series = [];
      for (let c = v.c1; c <= v.c2; c++) {
        const hdr = v.r1 > 0 ? sh.get(v.r1 - 1, c) : null, vals = []; for (let r = v.r1; r < v.r1 + rows; r++) { const x = sh.get(r, c); vals.push(typeof x === 'number' ? x : 0); }
        series.push({ name: typeof hdr === 'string' ? hdr : 'Series ' + (series.length + 1), values: vals });
      }
      const ls = l ? wb.sheets[l.sid] : null, labels = []; for (let i = 0; i < rows; i++) { const x = ls ? ls.get(l.r1 + i, l.c1) : undefined; labels.push(x === undefined || x === null ? String(v.r1 + i + 1) : F.format(x, ls.style(l.r1 + i, l.c1) && ls.style(l.r1 + i, l.c1).nf)); }
      const nf = (sh.style(v.r1, v.c1) || {}).nf;
      return { kind: this.cfg.kind, labels, series, nf, truncated: v.r2 - v.r1 + 1 > MAXPTS, total: v.r2 - v.r1 + 1 };
    }
    refresh(force) {
      const sp = this.spec(); if (!sp) { this.legend.innerHTML = ''; this.note.textContent = 'Enter a values range such as Portfolio!F2:H9.'; return; }
      const sig = JSON.stringify([sp.kind, sp.labels, sp.series]); if (!force && sig === this.sig) return; this.sig = sig;
      this.chart.set(sp); this.chart.resize();
      this.legend.innerHTML = sp.series.map((s, i) => `<span><i style="background:${G.theme.series(i)}"></i>${esc(s.name)}</span>`).join('');
      this.note.innerHTML = `Live: edit any plotted cell and the chart tweens to the new value.${sp.truncated ? ` Showing the first ${MAXPTS} of ${sp.total} rows.` : ''}`;
    }
    onShow() { this.chart.resize(); this.refresh(true); }
  }

  const AGGS = [['sum', 'Sum'], ['avg', 'Average'], ['count', 'Count'], ['min', 'Minimum'], ['max', 'Maximum']];
  const PRESETS = { Portfolio: ['Division', 'Budget'], Vendors: ['Category', 'Contract value'], Schedule: ['Status', 'Work days'], Stress: ['Category', 'Amount'], Summary: [null, null] };

  class PivotPanel {
    constructor(app, host) {
      this.app = app; this.host = host; this.spec = { sid: 0, rowField: null, colField: null, valueField: null, agg: 'sum', topN: 8 }; this.userPicked = false; this.result = null; this.sig = '';
      host.innerHTML = `
        <div class="row2"><div class="field"><label for="pSrc">Source sheet</label><select class="sel" id="pSrc"></select></div><div class="field"><label for="pAgg">Aggregate</label><select class="sel" id="pAgg">${AGGS.map((a) => `<option value="${a[0]}">${a[1]}</option>`).join('')}</select></div></div>
        <div class="row2"><div class="field"><label for="pRow">Group rows by</label><select class="sel" id="pRow"></select></div><div class="field"><label for="pCol">Split columns by</label><select class="sel" id="pCol"></select></div></div>
        <div class="row2"><div class="field"><label for="pVal">Value field</label><select class="sel" id="pVal"></select></div><div class="field"><label for="pTop">Show</label><select class="sel" id="pTop"><option value="6">Top 6</option><option value="8" selected>Top 8</option><option value="12">Top 12</option><option value="0">All groups</option></select></div></div>
        <div class="chartbox"><canvas aria-label="Pivot chart" role="img"></canvas></div>
        <div class="legend" id="pLegend"></div>
        <div class="ptable" id="pTable"></div>
        <p class="note" id="pNote"></p>`;
      this.q = (s) => host.querySelector(s); this.chart = new G.Chart(host.querySelector('canvas'));
      for (const id of ['pSrc', 'pAgg', 'pRow', 'pCol', 'pVal', 'pTop']) this.q('#' + id).addEventListener('change', () => this.onChange(id));
      this.fillSources();
    }
    fillSources() {
      const sel = this.q('#pSrc'), names = this.app.wb.sheets.filter((s) => P.fields(s).length > 1).map((s) => s.name);
      sel.innerHTML = names.map((n) => `<option>${esc(n)}</option>`).join('');
    }
    onChange(id) {
      this.userPicked = true; const q = this.q;
      if (id === 'pSrc') { this.spec.sid = this.app.wb.sheet(q('#pSrc').value).sid; this.spec.rowField = this.spec.valueField = this.spec.colField = null; this.defaults(); }
      else { this.spec.agg = q('#pAgg').value; this.spec.rowField = +q('#pRow').value; this.spec.colField = q('#pCol').value === '' ? null : +q('#pCol').value; this.spec.valueField = +q('#pVal').value; this.spec.topN = +q('#pTop').value; }
      this.fillFields(); this.refresh(true);
    }
    /** follow the active sheet until the user chooses a source */
    onSheet(sid) { if (this.userPicked && this.app.wb.sheets[this.spec.sid]) return; this.use(sid, false); }
    use(sid) {
      const sh = this.app.wb.sheets[sid]; this.fillSources(); if (P.fields(sh).length < 2) return;
      this.spec.sid = sid; this.spec.rowField = this.spec.valueField = this.spec.colField = null; this.defaults(); this.fillFields(); this.refresh(true);
    }
    defaults() {
      const sh = this.app.wb.sheets[this.spec.sid], fs = P.fields(sh), pre = PRESETS[sh.name] || [null, null];
      const byName = (n) => fs.find((f) => f.name === n);
      const rf = byName(pre[0]) || fs.find((f) => f.kind === 'text') || fs[0], vf = byName(pre[1]) || fs.find((f) => f.kind === 'num' && f !== rf) || fs[0];
      this.spec.rowField = rf.col; this.spec.valueField = vf.col; this.spec.colField = null;
    }
    fillFields() {
      const sh = this.app.wb.sheets[this.spec.sid], fs = P.fields(sh), q = this.q;
      const opt = (f, sel) => `<option value="${f.col}"${f.col === sel ? ' selected' : ''}>${esc(f.name)}</option>`;
      q('#pSrc').value = sh.name; q('#pRow').innerHTML = fs.map((f) => opt(f, this.spec.rowField)).join(''); q('#pVal').innerHTML = fs.map((f) => opt(f, this.spec.valueField)).join('');
      q('#pCol').innerHTML = '<option value="">(none)</option>' + fs.filter((f) => f.kind !== 'num' || f.col === this.spec.colField).map((f) => opt(f, this.spec.colField)).join('');
      q('#pAgg').value = this.spec.agg; q('#pTop').value = String(this.spec.topN);
    }
    refresh(force) {
      const app = this.app, sh = app.wb.sheets[this.spec.sid]; if (!sh) return;
      if (this.spec.rowField === null) { this.defaults(); this.fillFields(); }
      const t0 = performance.now(), res = P.compute(sh, { rowField: this.spec.rowField, colField: this.spec.colField, valueField: this.spec.valueField, agg: this.spec.agg, topN: this.spec.topN || undefined });
      const ms = performance.now() - t0; this.result = res; this.q('#pTable');
      if (!res || !res.rowLabels.length) { this.q('#pTable').innerHTML = '<div class="empty">No groups to show for this field.</div>'; this.q('#pNote').textContent = ''; return; }
      const sig = JSON.stringify([res.rowLabels, res.cells, res.agg, res.colLabels]); if (!force && sig === this.sig) { this.q('#pNote').innerHTML = this.noteText(res, ms); return; } this.sig = sig;
      const vst = sh.style(1, this.spec.valueField), nf = res.agg === 'count' ? F.NF.int : (vst && vst.nf) || F.NF.num, fm = (x) => (x === null || x === undefined ? '' : F.format(x, nf));
      const cols = res.colLabels, hasCols = cols.length > 0;
      this.q('#pTable').innerHTML = `<table><thead><tr><th>${esc(res.rowName)}</th>${hasCols ? cols.map((c) => `<th>${esc(c)}</th>`).join('') + '<th>Total</th>' : `<th>${esc(AGGS.find((a) => a[0] === res.agg)[1])} of ${esc(res.valueName)}</th>`}</tr></thead>
        <tbody>${res.rowLabels.map((l, i) => `<tr><td>${esc(l)}</td>${hasCols ? res.cells[i].map((x) => `<td>${fm(x)}</td>`).join('') + `<td><b>${fm(res.rowTotals[i])}</b></td>` : `<td>${fm(res.rowTotals[i])}</td>`}</tr>`).join('')}</tbody>
        <tfoot><tr><td>Total</td>${hasCols ? res.colTotals.map((x) => `<td>${fm(x)}</td>`).join('') + `<td>${fm(res.grand)}</td>` : `<td>${fm(res.grand)}</td>`}</tr></tfoot></table>`;
      const series = hasCols ? cols.slice(0, 8).map((c, j) => ({ name: c, values: res.cells.map((row) => row[j] || 0) })) : [{ name: res.valueName || 'Count', values: res.rowTotals.map((x) => x || 0) }];
      const kind = hasCols ? 'column' : res.rowLabels.length > 7 || res.rowLabels.some((l) => l.length > 9) ? 'bar' : 'column';
      this.chart.set({ kind, labels: res.rowLabels, series, stacked: hasCols, nf: res.agg === 'count' ? undefined : nf, format: (x) => fm(x) }); this.chart.resize();
      this.q('#pLegend').innerHTML = hasCols ? series.map((s, i) => `<span><i style="background:${G.theme.series(i)}"></i>${esc(s.name)}</span>`).join('') : '';
      this.q('#pNote').innerHTML = this.noteText(res, ms);
    }
    noteText(res, ms) { return `<b>${res.count.toLocaleString('en-US')}</b> rows grouped in <b>${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms</b>. Edits to the sheet update the pivot live.`; }
    onShow() { this.chart.resize(); this.refresh(true); }
  }

  G.ChartPanel = ChartPanel; G.PivotPanel = PivotPanel; G.parseRange = parseRange;
})(window);
