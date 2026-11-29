/* GRIDLINE - app.js : wires the engine to the views: workbook + sheets, selection, keyboard, mouse / touch, clipboard, fill handle, toolbar,
 * conditional-format menu, KPI strip, status bar, help overlay and the scroll benchmark. */
(function (root) {
  'use strict';
  const G = root.Gridline, T = G.theme, R = G.refs, F = G.fmt, V = G.values, Fm = G.formula, Fn = G.functions;
  const $ = (id) => document.getElementById(id);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const nonEmpty = (v) => v !== undefined && v !== null && v !== '';
  const reduced = () => !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const store = { get(k) { try { return localStorage.getItem('gridline.' + k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem('gridline.' + k, v); } catch (e) { /* storage unavailable */ } } };
  const SHEETS = ['Portfolio', 'Summary', 'Vendors', 'Schedule', 'Stress'];

  const app = {
    wb: null, sid: 0, sel: { ar: 1, ac: 1, fr: 1, fc: 1, full: null }, views: {}, clip: null, dragPreview: null, copyBox: null, drag: null, stressMs: 0, last: null, tap: null,

    /* =============================== boot =============================== */
    start() {
      T.read(); this.el = {};
      for (const id of ['app', 'scroller', 'gridCanvas', 'spacer', 'gridWrap', 'cellEditor', 'cInput', 'cMirror', 'fInput', 'fMirror', 'fWrap', 'fPreview', 'fBtns', 'fOk', 'fNo', 'ac', 'hint', 'nameBox', 'tabs', 'panel', 'panelChart', 'panelPivot', 'stSel', 'stCalc', 'stFps', 'menu', 'toast', 'help', 'helpBody', 'loading', 'loadingText', 'kpis', 'sr']) this.el[id] = $(id);
      this.el.cEditor = this.el.cellEditor;
      const wb = (this.wb = new G.engine.Workbook()); G.data.build(wb);
      this.grid = new G.GridView(this, this.el.scroller, this.el.gridCanvas, this.el.spacer);
      this.editor = new G.Editor(this, this.el);
      this.chartPanel = new G.ChartPanel(this, this.el.panelChart); this.pivotPanel = new G.PivotPanel(this, this.el.panelPivot);
      this.grid.onScroll = () => { this.placeEditor(); };
      wb.on((res) => this.onWbChange(res));
      this.bind(); this.renderTabs(); this.initKpis();
      this.openSheet(0, true); this.grid.resize(); this.grid.startIntro();
      const wide = root.innerWidth >= 1180, saved = store.get('panel');
      if (saved === 'none' ? false : wide || saved) this.showPanel(saved === 'pivot' ? 'pivot' : 'chart', false);
      T.listeners.push(() => { this.grid.request(); this.chartPanel.refresh(true); this.pivotPanel.refresh(true); });
      this.updateTools(); this.afterSelect(true);
      root.Gridline.app = this;
      this.statusTimer = setInterval(() => this.updateStatus(), 700);
      document.addEventListener('visibilitychange', () => { if (document.hidden) clearInterval(this.statusTimer); else this.statusTimer = setInterval(() => this.updateStatus(), 700); });
    },

    /* =============================== sheets =============================== */
    get sheet() { return this.wb.sheets[this.sid]; },
    renderTabs() {
      this.el.tabs.innerHTML = SHEETS.map((n) => `<button class="tab" role="tab" type="button" data-n="${n}" aria-selected="${this.wb.sheet(n) && this.wb.sheet(n).sid === this.sid}">${n}${n === 'Stress' ? '<em>100k rows</em>' : ''}</button>`).join('');
    },
    async openSheet(target, quiet) {
      const name = typeof target === 'number' ? this.wb.sheets[target].name : target;
      if (this.editor.active && !this.editor.canPointNow()) this.editor.commit(null);
      if (!this.wb.sheet(name)) await this.makeStress();
      const sh = this.wb.sheet(name); if (!sh) return;
      if (this.grid.sheet) this.views[this.sid] = { sel: { ...this.sel }, sl: this.el.scroller.scrollLeft, st: this.el.scroller.scrollTop };
      this.sid = sh.sid; this.grid.setSheet(sh);
      const v = this.views[sh.sid]; this.sel = v ? { ...v.sel } : { ar: sh.meta.freeze.rows, ac: 0, fr: sh.meta.freeze.rows, fc: 0, full: null };
      if (!v && name === 'Portfolio') this.sel = { ar: 1, ac: 5, fr: 8, fc: 7, full: null };   // the range the chart panel plots
      this.el.scroller.scrollLeft = v ? v.sl : 0; this.el.scroller.scrollTop = v ? v.st : 0;
      this.renderTabs(); this.afterSelect(true); this.placeEditor(); this.pivotPanel.onSheet(sh.sid); this.updateTools();
      if (!quiet) this.grid.startIntro();
    },
    async makeStress() {
      this.el.loading.hidden = false; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const t0 = performance.now(); G.data.buildStress(this.wb); this.stressMs = performance.now() - t0;
      this.el.loading.hidden = true; this.pivotPanel.fillSources();
      this.toast(`Generated 100,000 rows and 100,000 formulas in ${Math.round(this.stressMs)} ms`);
    },

    /* =============================== selection =============================== */
    selectionRect() {
      const s = this.sel, g = this.grid; if (!g || !g.sheet) return null;
      let r1 = Math.min(s.ar, s.fr), r2 = Math.max(s.ar, s.fr), c1 = Math.min(s.ac, s.fc), c2 = Math.max(s.ac, s.fc);
      if (s.full === 'col' || s.full === 'all') { r1 = 0; r2 = g.nrows - 1; } if (s.full === 'row' || s.full === 'all') { c1 = 0; c2 = g.ncols - 1; }
      return { r1, c1, r2, c2, ar: s.ar, ac: s.ac, full: s.full };
    },
    isEditing() { return this.editor && this.editor.active; },
    select(r, c, o = {}) {
      const g = this.grid; r = clamp(r, 0, g.nrows - 1); c = clamp(c, 0, g.ncols - 1); const s = this.sel;
      if (o.extend) { s.fr = r; s.fc = c; } else { s.ar = s.fr = r; s.ac = s.fc = c; s.full = null; }
      this.afterSelect();
    },
    selectRange(r1, c1, r2, c2) { Object.assign(this.sel, { ar: r1, ac: c1, fr: r2, fc: c2, full: null }); this.afterSelect(); },
    move(dr, dc, extend) { const s = this.sel; const r = (extend ? s.fr : s.ar) + dr, c = (extend ? s.fc : s.ac) + dc; if (extend && s.full) s.full = null; this.select(r, c, { extend }); },
    /** Ctrl+arrow: jump to the edge of the data block, as in Excel */
    jump(dr, dc, extend) {
      const sh = this.sheet, g = this.grid, s = this.sel; let r = extend ? s.fr : s.ar, c = extend ? s.fc : s.ac;
      const get = (a, b) => sh.get(a, b), inb = (a, b) => a >= 0 && b >= 0 && a < g.nrows && b < g.ncols;
      const cur = nonEmpty(get(r, c)), nxt = inb(r + dr, c + dc) && nonEmpty(get(r + dr, c + dc));
      if (cur && nxt) { while (inb(r + dr, c + dc) && nonEmpty(get(r + dr, c + dc))) { r += dr; c += dc; } }
      else { r += dr; c += dc; while (inb(r, c) && !nonEmpty(get(r, c))) { if ((dr > 0 && r > sh.maxRow) || (dc > 0 && c > sh.maxCol)) { r = dr > 0 ? g.nrows - 1 : r; c = dc > 0 ? g.ncols - 1 : c; break; } r += dr; c += dc; } }
      this.select(clamp(r, 0, g.nrows - 1), clamp(c, 0, g.ncols - 1), { extend });
    },
    afterSelect(quiet) {
      const s = this.selectionRect(), sh = this.sheet; if (!s) return;
      this.el.nameBox.value = s.full === 'all' ? 'A1:' + R.cellName(this.grid.nrows - 1, this.grid.ncols - 1) : s.full === 'col' ? (R.colName(s.c1) + ':' + R.colName(s.c2)) : s.full === 'row' ? (s.r1 + 1) + ':' + (s.r2 + 1) : R.rangeName(s.r1, s.c1, s.r2, s.c2);
      if (!this.isEditing()) this.showStatic(this.editTextFor(this.sid, s.ar, s.ac));
      this.announce(s);
      this.grid.reveal(this.sel.fr, this.sel.fc); this.grid.request(); this.updateSelStats(); this.updateTools();
      if (!quiet && this.chartPanel.follow) this.chartPanel.fromSelection(false);
      void sh;
    },
    /** screen-reader announcement of the active cell (the canvas itself is not readable) */
    announce(s) {
      clearTimeout(this.annT); this.annT = setTimeout(() => {
        const sh = this.sheet, v = sh.get(s.ar, s.ac), st = sh.style(s.ar, s.ac), hdr = sh.get(0, s.ac);
        this.el.sr.textContent = `${R.cellName(s.ar, s.ac)}${typeof hdr === 'string' && s.ar > 0 ? ', ' + hdr : ''}: ${v === undefined || v === null ? 'empty' : F.format(v, st && st.nf)}`;
      }, 120);
    },
    showStatic(text) { this.el.fInput.value = text; this.el.fMirror.textContent = text; this.el.fPreview.hidden = true; },
    requestDraw() { this.grid.request(); },
    revealCell(r, c) { this.grid.reveal(r, c); this.placeEditor(); },

    /* =============================== editing =============================== */
    editTextFor(sid, r, c) {
      const raw = this.wb.raw(sid, r, c); if (raw === null || raw === undefined) return '';
      if (typeof raw === 'string' && raw[0] === '=') return raw;
      const st = this.wb.sheets[sid].style(r, c); return F.editText(raw, st && st.nf);
    },
    startEdit(text, mode = 'edit') { this.editor.begin(this.sel.ar, this.sel.ac, { text, mode }); },
    beginFromBar() { this.editor.begin(this.sel.ar, this.sel.ac, { mode: 'edit', focus: 'bar' }); },
    placeEditor() {
      const e = this.editor, box = this.el.cellEditor; if (!e || !e.active) { if (box) box.hidden = true; return; }
      // a hidden input would lose focus (and commit the edit), so an editor whose cell is scrolled away or on another sheet is parked off-screen instead
      box.hidden = false; const rect = e.sid === this.sid ? this.grid.cellRect(e.r, e.c) : { visible: false, x: 0, y: 0, w: 96, h: this.grid.RH };
      if (!rect.visible) { box.style.left = '-10000px'; box.style.top = '0px'; return; }
 box.style.setProperty('--eh', rect.h + 'px'); box.style.left = rect.x + 'px'; box.style.top = rect.y + 'px'; this.resizeEditor(rect);
    },
    resizeEditor(rect) {
      const e = this.editor; if (!e.active) return; rect = rect || this.grid.cellRect(e.r, e.c); const box = this.el.cellEditor;
      const w = Math.max(rect.w, e.textW(e.text + 'mm', e.text[0] === '=') + 26); box.style.width = Math.min(w, this.grid.W - rect.x - 8) + 'px'; box.style.height = rect.h + 'px';
    },
    commitEdit(text, move) {
      const e = this.editor, sid = e.sid, r = e.r, c = e.c;
      if (text[0] === '=' && text.length > 1) {
        let open = 0, q = false; for (const ch of text) { if (ch === '"') q = !q; else if (!q && ch === '(') open++; else if (!q && ch === ')') open--; }
        if (open > 0) text += ')'.repeat(open);
        try { Fm.parse(text); } catch (err) { this.toast('Formula error: ' + err.message); const p = Math.min(err.pos ?? text.length, text.length); e.focusInput(); document.activeElement.setSelectionRange(p, p); return; }
      }
      if (sid !== this.sid) { e.close(); this.el.cellEditor.hidden = true; this.openSheet(sid).then(() => this.commitInto(sid, r, c, text, move)); return; }
      e.close(); this.el.cellEditor.hidden = true; this.commitInto(sid, r, c, text, move);
    },
    commitInto(sid, r, c, text, move) {
      const p = F.parseInput(text), cur = this.wb.raw(sid, r, c), raw = p.kind === 'empty' ? null : p.kind === 'formula' ? p.src : p.value;
      const st = this.wb.sheets[sid].style(r, c);
      if (!(raw === cur || (raw === null && cur === null))) { const ch = { sid, r, c, raw }; if (p.nf) ch.style = { ...(st || {}), nf: p.nf }; this.wb.apply([ch], { label: 'Edit ' + R.cellName(r, c) }); }
      this.el.scroller.focus({ preventScroll: true });
      if (move) { const d = { down: [1, 0], up: [-1, 0], left: [0, -1], right: [0, 1] }[move]; this.sel.ar = this.sel.fr = r; this.sel.ac = this.sel.fc = c; this.sel.full = null; this.move(d[0], d[1], false); }
      else { this.afterSelect(true); }
    },
    cancelEdit() { this.editor.close(); this.el.cellEditor.hidden = true; this.el.scroller.focus({ preventScroll: true }); this.afterSelect(true); this.grid.request(); },
    refHighlights() {
      const e = this.editor; if (!e.active) return []; const g = this.grid;
      return e.refs.filter((x) => x.sid === this.sid).map((x) => ({ ...x, r2: Math.min(x.r2, g.nrows - 1), c2: Math.min(x.c2, g.ncols - 1), r1: Math.min(x.r1, g.nrows - 1), c1: Math.min(x.c1, g.ncols - 1) }));
    },

    /* =============================== data changes =============================== */
    apply(changes, label) { if (changes.length) return this.wb.apply(changes, { label }); },
    onWbChange(res) {
      const g = this.grid, sh = this.sheet; this.last = { evals: res.evals, ms: res.ms, at: performance.now() };
      if (sh && g.sheet === sh && sh.maxRow + 25 > g.nrows) g.rebuild();
      g.request(); this.updateTools();
      if (res.formulas && res.formulas.size > 20000) return;
      if (!this.isEditing()) this.showStatic(this.editTextFor(this.sid, this.sel.ar, this.sel.ac));
      this.updateSelStats(); this.updateStatus(); this.updateKpis();
      if (!this.panelRaf) this.panelRaf = requestAnimationFrame(() => { this.panelRaf = 0; if (!this.el.panel.hidden) { if (this.panelTab === 'chart') this.chartPanel.refresh(false); else this.pivotPanel.refresh(false); } });
    },
    undo() { const r = this.wb.undo(); if (r) this.toast('Undid: ' + (r.label || 'edit')); else this.toast('Nothing to undo'); },
    redo() { const r = this.wb.redo(); if (r) this.toast('Redid: ' + (r.label || 'edit')); else this.toast('Nothing to redo'); },
    cellsOf(s, cap = 400000) {
      const sh = this.sheet, r2 = s.full ? Math.min(s.r2, sh.maxRow) : s.r2, c2 = s.full ? Math.min(s.c2, sh.maxCol) : s.c2, out = [];
      if ((r2 - s.r1 + 1) * (c2 - s.c1 + 1) > cap) { this.toast('That selection is too large for this action'); return null; }
      for (let r = s.r1; r <= r2; r++) for (let c = s.c1; c <= c2; c++) out.push([r, c]); return out;
    },
    clearSelection() {
      const s = this.selectionRect(), cells = this.cellsOf(s); if (!cells) return;
      this.apply(cells.filter(([r, c]) => this.wb.raw(this.sid, r, c) !== null).map(([r, c]) => ({ sid: this.sid, r, c, raw: null })), 'Clear ' + R.rangeName(s.r1, s.c1, s.r2, s.c2));
    },
    applyStyle(patch, label) {
      const s = this.selectionRect(), sh = this.sheet, mk = (cur) => { const n = { ...(cur || {}), ...patch }; for (const k in n) if (n[k] === null || n[k] === undefined) delete n[k]; return Object.keys(n).length ? n : null; };
      if (s.full === 'col' || s.full === 'all') {
        const ch = []; for (let c = s.c1; c <= Math.min(s.c2, sh.maxCol + 1); c++) ch.push({ sid: this.sid, r: 0, c, col: c, colStyle: mk(sh.colStyle[c]) });
        const cells = this.cellsOf({ ...s, full: true }); if (cells) for (const [r, c] of cells) if (sh.styles.has(R.lkey(r, c))) ch.push({ sid: this.sid, r, c, style: mk(sh.styles.get(R.lkey(r, c))) });
        this.apply(ch, label); return;
      }
      const cells = this.cellsOf(s); if (!cells) return; this.apply(cells.map(([r, c]) => ({ sid: this.sid, r, c, style: mk(sh.style(r, c)) })), label);
    },

    /* =============================== clipboard & fill =============================== */
    copy(cut) {
      const s = this.selectionRect(), sh = this.sheet, r2 = Math.min(s.r2, Math.max(sh.maxRow, s.r1)), c2 = Math.min(s.c2, Math.max(sh.maxCol, s.c1));
      if ((r2 - s.r1 + 1) * (c2 - s.c1 + 1) > 400000) { this.toast('Too many cells to copy'); return null; }
      const block = this.wb.readBlock(this.sid, s.r1, s.c1, r2, c2), tsv = this.wb.blockToTSV(block);
      this.clip = { block, tsv, cut: !!cut, sid: this.sid }; this.copyBox = { sid: this.sid, r1: s.r1, c1: s.c1, r2, c2 }; this.grid.request();
      this.toast(cut ? 'Cut: select a cell and paste' : `Copied ${(r2 - s.r1 + 1) * (c2 - s.c1 + 1)} cell${(r2 - s.r1 + c2 - s.c1) ? 's' : ''}`);
      return tsv;
    },
    paste(text) {
      const s = this.selectionRect(), sid = this.sid, norm = (x) => x.replace(/\r\n/g, '\n').replace(/\n$/, ''); let ch = [], rows, cols;
      if (this.clip && (text === undefined || norm(text) === norm(this.clip.tsv))) {
        const b = this.clip.block; rows = b.rows; cols = b.cols;
        const single = b.rows === 1 && b.cols === 1 && (s.r2 > s.r1 || s.c2 > s.c1) && !s.full;
        if (single) { for (let r = s.r1; r <= s.r2; r++) for (let c = s.c1; c <= s.c2; c++) ch.push(...this.wb.planPaste(sid, r, c, b)); rows = s.r2 - s.r1 + 1; cols = s.c2 - s.c1 + 1; }
        else ch = this.wb.planPaste(sid, s.r1, s.c1, b);
        if (this.clip.cut) { const src = this.copyBox, keep = new Set(ch.map((x) => x.sid + ':' + x.r + ':' + x.c)); for (let r = src.r1; r <= src.r2; r++) for (let c = src.c1; c <= src.c2; c++) if (!keep.has(this.clip.sid + ':' + r + ':' + c)) ch.unshift({ sid: this.clip.sid, r, c, raw: null, style: null }); this.clip = null; }
      } else if (text) {
        const grid = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').map((l) => l.split('\t')); rows = grid.length; cols = Math.max(...grid.map((x) => x.length));
        grid.forEach((row, i) => row.forEach((cell, j) => { const p = F.parseInput(cell), x = { sid, r: s.r1 + i, c: s.c1 + j, raw: p.kind === 'empty' ? null : p.kind === 'formula' ? p.src : p.value }; if (p.nf) x.style = { nf: p.nf }; ch.push(x); }));
      } else { this.toast('Nothing to paste'); return; }
      this.copyBox = null; this.apply(ch, 'Paste'); this.selectRange(s.r1, s.c1, s.r1 + rows - 1, s.c1 + cols - 1);
    },
    fillShortcut(dir) {
      const s = this.selectionRect(); if (dir === 'down' && s.r2 > s.r1) this.apply(this.wb.planFill(this.sid, { r1: s.r1, c1: s.c1, r2: s.r1, c2: s.c2 }, s), 'Fill down');
      else if (dir === 'right' && s.c2 > s.c1) this.apply(this.wb.planFill(this.sid, { r1: s.r1, c1: s.c1, r2: s.r2, c2: s.c1 }, s), 'Fill right');
    },
    /** fill-handle target: grow the selection along its dominant axis to include cell (r,c) */
    fillTarget(r, c) {
      const s = this.selectionRect(), dr = r > s.r2 ? r - s.r2 : r < s.r1 ? r - s.r1 : 0, dc = c > s.c2 ? c - s.c2 : c < s.c1 ? c - s.c1 : 0;
      if (!dr && !dc) return null;
      if (Math.abs(dr) >= Math.abs(dc) && dr) return dr > 0 ? { r1: s.r1, c1: s.c1, r2: r, c2: s.c2 } : { r1: r, c1: s.c1, r2: s.r2, c2: s.c2 };
      return dc > 0 ? { r1: s.r1, c1: s.c1, r2: s.r2, c2: c } : { r1: s.r1, c1: c, r2: s.r2, c2: s.c2 };
    },
    fillTo(dst) {
      const s = this.selectionRect(); if (!dst) return;
      this.apply(this.wb.planFill(this.sid, { r1: s.r1, c1: s.c1, r2: s.r2, c2: s.c2 }, dst), 'Fill ' + R.rangeName(dst.r1, dst.c1, dst.r2, dst.c2));
      this.selectRange(dst.r1, dst.c1, dst.r2, dst.c2);
    },
    autoFillDown() {
      const s = this.selectionRect(), sh = this.sheet, ref = s.c1 > 0 ? s.c1 - 1 : s.c2 + 1; let r = s.r2;
      while (nonEmpty(sh.get(r + 1, ref))) r++; if (r > s.r2) this.fillTo({ r1: s.r1, c1: s.c1, r2: r, c2: s.c2 });
    },

    /* =============================== pointer & touch =============================== */
    bind() {
      const sc = this.el.scroller, el = this.el, cv = this.el.gridCanvas;
      const pos = (e) => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
      const handlePos = () => { const s = this.selectionRect(); if (!s || s.full || this.isEditing()) return null; const a = this.grid.cellRect(s.r2, s.c2); return a.visible ? { x: a.x + a.w, y: a.y + a.h } : null; };
      sc.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || e.target !== cv) return; const [x, y] = pos(e), h = this.grid.hit(x, y), g = this.grid, touch = e.pointerType === 'touch';
        if (this.isEditing()) {
          if (h.type === 'cell' && this.editor.canPointNow()) { e.preventDefault(); this.editor.pointStart(h.r, h.c); this.drag = { mode: 'point' }; sc.setPointerCapture(e.pointerId); return; }
          this.editor.commit(null);
        }
        if (touch) { this.tap = { x, y, t: performance.now(), h, moved: false, sc: sc.scrollTop, sl: sc.scrollLeft }; return; }
        sc.focus({ preventScroll: true });
        if (h.type === 'colresize') { this.drag = { mode: 'resize', c: h.c, x0: e.clientX, w0: g.colW(h.c) }; sc.setPointerCapture(e.pointerId); e.preventDefault(); return; }
        if (h.type === 'corner') { this.sel = { ar: 0, ac: 0, fr: g.nrows - 1, fc: g.ncols - 1, full: 'all' }; this.afterSelect(); return; }
        if (h.type === 'colhdr') { if (e.shiftKey && this.sel.full === 'col') { this.sel.fc = h.c; } else this.sel = { ar: 0, ac: h.c, fr: 0, fc: h.c, full: 'col' }; this.drag = { mode: 'cols' }; sc.setPointerCapture(e.pointerId); this.afterSelect(); return; }
        if (h.type === 'rowhdr') { if (e.shiftKey && this.sel.full === 'row') { this.sel.fr = h.r; } else this.sel = { ar: h.r, ac: 0, fr: h.r, fc: 0, full: 'row' }; this.drag = { mode: 'rows' }; sc.setPointerCapture(e.pointerId); this.afterSelect(); return; }
        const hp = handlePos();
        if (hp && Math.abs(x - hp.x) <= 7 && Math.abs(y - hp.y) <= 7) { this.drag = { mode: 'fill' }; sc.setPointerCapture(e.pointerId); e.preventDefault(); return; }
        this.select(h.r, h.c, { extend: e.shiftKey }); this.drag = { mode: 'select' }; sc.setPointerCapture(e.pointerId);
      });
      sc.addEventListener('pointermove', (e) => {
        const [x, y] = pos(e), g = this.grid;
        if (this.tap) { if (Math.hypot(x - this.tap.x, y - this.tap.y) > 8 || Math.abs(sc.scrollTop - this.tap.sc) > 2 || Math.abs(sc.scrollLeft - this.tap.sl) > 2) this.tap.moved = true; return; }
        if (!this.drag) { if (e.target !== cv) return; const h = g.hit(x, y), hp = handlePos(); cv.style.cursor = h.type === 'colresize' ? 'col-resize' : hp && Math.abs(x - hp.x) <= 7 && Math.abs(y - hp.y) <= 7 ? 'crosshair' : h.type === 'colhdr' || h.type === 'rowhdr' ? 'default' : 'cell'; return; }
        this.drag.px = e.clientX; this.drag.py = e.clientY; this.dragStep(x, y, e);
        this.autoscroll();
      });
      const end = (e) => {
        if (this.tap) { const t = this.tap; this.tap = null; if (!t.moved && e.type === 'pointerup') this.onTap(t); return; }
        if (!this.drag) return; const d = this.drag; this.drag = null;
        if (d.mode === 'fill' && this.dragPreview) { const dst = this.fillTarget(this.dragPreview.fr, this.dragPreview.fc); this.dragPreview = null; this.fillTo(dst); }
        this.dragPreview = null; this.grid.request();
        if (d.mode === 'resize') { this.updateTools(); }
        try { sc.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
      };
      sc.addEventListener('pointerup', end); sc.addEventListener('pointercancel', (e) => { this.tap = null; end(e); });
      sc.addEventListener('dblclick', (e) => {
        if (e.target !== cv) return; const [x, y] = pos(e), h = this.grid.hit(x, y), hp = handlePos();
        if (h.type === 'colresize') this.grid.fitColumn(h.c); else if (hp && Math.abs(x - hp.x) <= 7 && Math.abs(y - hp.y) <= 7) this.autoFillDown(); else if (h.type === 'cell') this.startEdit(undefined, 'edit');
      });
      sc.addEventListener('keydown', (e) => this.onKey(e));
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { this.closeMenu(); if (!el.help.hidden) el.help.hidden = true; } if (e.key === '?' && !this.isEditing() && !/INPUT|SELECT|TEXTAREA/.test((document.activeElement || {}).tagName || '')) { e.preventDefault(); this.showHelp(); } });
      document.addEventListener('copy', (e) => { if (this.isEditing() || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return; const t = this.copy(false); if (t !== null) { e.clipboardData.setData('text/plain', t); e.preventDefault(); } });
      document.addEventListener('cut', (e) => { if (this.isEditing() || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return; const t = this.copy(true); if (t !== null) { e.clipboardData.setData('text/plain', t); e.preventDefault(); } });
      document.addEventListener('paste', (e) => { if (this.isEditing() || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return; e.preventDefault(); this.paste(e.clipboardData.getData('text/plain')); });
      el.tabs.addEventListener('pointerdown', (e) => { if (this.editor.canPointNow()) e.preventDefault(); });
      el.tabs.addEventListener('click', (e) => { const b = e.target.closest('.tab'); if (b) this.openSheet(b.dataset.n); });
      el.nameBox.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.goTo(el.nameBox.value); el.scroller.focus({ preventScroll: true }); } else if (e.key === 'Escape') { this.afterSelect(true); el.scroller.focus({ preventScroll: true }); } });
      el.nameBox.addEventListener('focus', () => el.nameBox.select());
      $('tUndo').addEventListener('click', () => this.undo()); $('tRedo').addEventListener('click', () => this.redo());
      $('tBold').addEventListener('click', () => { const st = this.sheet.style(this.sel.ar, this.sel.ac); this.applyStyle({ b: st && st.b ? null : true }, 'Bold'); });
      document.querySelectorAll('[data-nf]').forEach((b) => b.addEventListener('click', () => { const k = b.dataset.nf; this.applyStyle({ nf: k === 'general' ? null : F.NF[k] }, 'Format'); }));
      document.querySelectorAll('[data-al]').forEach((b) => b.addEventListener('click', () => this.applyStyle({ al: b.dataset.al }, 'Align')));
      $('tFill').addEventListener('click', (e) => this.fillMenu(e.currentTarget)); $('tCf').addEventListener('click', (e) => this.cfMenu(e.currentTarget));
      $('tSpark').addEventListener('click', () => this.insertSparklines()); $('tImport').addEventListener('click', () => $('fileCsv').click());
      $('fileCsv').addEventListener('change', (e) => this.importFile(e.target.files[0])); $('tExport').addEventListener('click', () => this.exportCsv());
      $('btnTheme').addEventListener('click', () => T.toggle()); $('btnHelp').addEventListener('click', () => this.showHelp());
      $('btnChart').addEventListener('click', () => this.togglePanel('chart')); $('btnPivot').addEventListener('click', () => this.togglePanel('pivot'));
      $('panelClose').addEventListener('click', () => this.showPanel(null)); $('tabChart').addEventListener('click', () => this.showPanel('chart')); $('tabPivot').addEventListener('click', () => this.showPanel('pivot'));
      $('helpClose').addEventListener('click', () => { el.help.hidden = true; }); el.help.addEventListener('pointerdown', (e) => { if (e.target === el.help) el.help.hidden = true; });
      document.addEventListener('pointerdown', (e) => { if (!el.menu.hidden && !el.menu.contains(e.target) && !e.target.closest('#tFill,#tCf')) this.closeMenu(); });
      root.addEventListener('resize', () => { this.grid.rebuild(); this.grid.resize(); this.placeEditor(); });
    },
    onTap(t) {
      const h = t.h, now = performance.now(); if (h.type === 'cell') {
        const same = this.sel.ar === h.r && this.sel.ac === h.c && !this.sel.full;
        if (same && this.lastTap && now - this.lastTap < 600) { this.startEdit(undefined, 'edit'); this.lastTap = 0; return; }
        this.lastTap = now; this.select(h.r, h.c);
      } else if (h.type === 'colhdr') { this.sel = { ar: 0, ac: h.c, fr: 0, fc: h.c, full: 'col' }; this.afterSelect(); }
      else if (h.type === 'rowhdr') { this.sel = { ar: h.r, ac: 0, fr: h.r, fc: 0, full: 'row' }; this.afterSelect(); }
      else if (h.type === 'corner') { this.sel = { ar: 0, ac: 0, fr: this.grid.nrows - 1, fc: this.grid.ncols - 1, full: 'all' }; this.afterSelect(); }
    },
    dragStep(x, y, e) {
      const g = this.grid, d = this.drag, h = g.hit(clamp(x, 0, g.W - 1), clamp(y, 0, g.H - 1));
      if (d.mode === 'resize') { g.setColWidth(d.c, d.w0 + e.clientX - d.x0); this.placeEditor(); return; }
      if (d.mode === 'select') { if (h.r !== undefined) this.sel.fr = h.r; if (h.c !== undefined) this.sel.fc = h.c; this.afterSelectSoft(); }
      else if (d.mode === 'cols') { this.sel.fc = h.c !== undefined ? h.c : this.sel.fc; this.afterSelectSoft(); }
      else if (d.mode === 'rows') { this.sel.fr = h.r !== undefined ? h.r : this.sel.fr; this.afterSelectSoft(); }
      else if (d.mode === 'point') { if (h.type === 'cell') this.editor.pointDrag(h.r, h.c); }
      else if (d.mode === 'fill') { const dst = h.type === 'cell' ? this.fillTarget(h.r, h.c) : null; this.dragPreview = dst ? { ...dst, fr: h.r, fc: h.c } : null; g.request(); }
    },
    afterSelectSoft() { const s = this.selectionRect(); this.el.nameBox.value = R.rangeName(s.r1, s.c1, s.r2, s.c2); this.grid.request(); this.updateSelStats(); },
    /** while dragging past the viewport edge, keep scrolling */
    autoscroll() {
      if (this.scrolling || !this.drag || this.drag.mode === 'resize') return; this.scrolling = true;
      const sc = this.el.scroller, tick = () => {
        const d = this.drag; if (!d) { this.scrolling = false; return; }
        const b = this.el.gridCanvas.getBoundingClientRect(), g = this.grid; let dx = 0, dy = 0;
        if (d.py > b.bottom - 18) dy = Math.min(40, (d.py - b.bottom + 18) / 2 + 4); else if (d.py < b.top + g.fH + 6) dy = -Math.min(40, (b.top + g.fH + 6 - d.py) / 2 + 4);
        if (d.px > b.right - 18) dx = Math.min(40, (d.px - b.right + 18) / 2 + 4); else if (d.px < b.left + g.fW + 6) dx = -Math.min(40, (b.left + g.fW + 6 - d.px) / 2 + 4);
        if ((dx || dy) && d.mode !== 'point') { sc.scrollLeft += dx; sc.scrollTop += dy; this.dragStep(d.px - b.left, d.py - b.top, { clientX: d.px }); requestAnimationFrame(tick); } else { this.scrolling = false; }
      }; requestAnimationFrame(tick);
    },
    goTo(text) {
      text = text.trim(); let sheetName = null; const m = /^(?:'([^']+)'|([A-Za-z_][\w.]*))!(.+)$/.exec(text); if (m) { sheetName = m[1] || m[2]; text = m[3]; }
      const apply = () => {
        const rg = /^([A-Za-z]+\d+)(?::([A-Za-z]+\d+))?$/.exec(text), a = rg && R.parseCell(rg[1]), b = rg && rg[2] ? R.parseCell(rg[2]) : a;
        if (a && b) { this.selectRange(a.r, a.c, b.r, b.c); return; }
        const cm = /^([A-Za-z]+):([A-Za-z]+)$/.exec(text); if (cm && R.colIndex(cm[1]) >= 0 && R.colIndex(cm[2]) >= 0) { this.sel = { ar: 0, ac: R.colIndex(cm[1]), fr: 0, fc: R.colIndex(cm[2]), full: 'col' }; this.afterSelect(); return; }
        this.toast('Not a cell or range: ' + text); this.afterSelect(true);
      };
      if (sheetName && this.wb.sheet(sheetName)) this.openSheet(this.wb.sheet(sheetName).name).then(apply); else apply();
    },

    /* =============================== keyboard =============================== */
    onKey(e) {
      if (this.isEditing()) return;
      const k = e.key, mod = e.ctrlKey || e.metaKey, s = this.sel, g = this.grid;
      const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      if (arrows[k]) { e.preventDefault(); const d = arrows[k]; if (mod) this.jump(d[0], d[1], e.shiftKey); else this.move(d[0], d[1], e.shiftKey); return; }
      if (mod) {
        const l = k.toLowerCase();
        if (l === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); } else if (l === 'y') { e.preventDefault(); this.redo(); }
        else if (l === 'b') { e.preventDefault(); $('tBold').click(); } else if (l === 'd') { e.preventDefault(); this.fillShortcut('down'); } else if (l === 'r') { e.preventDefault(); this.fillShortcut('right'); }
        else if (l === 'a') { e.preventDefault(); this.sel = { ar: 0, ac: 0, fr: g.nrows - 1, fc: g.ncols - 1, full: 'all' }; this.afterSelect(); }
        else if (k === 'Home') { e.preventDefault(); this.select(this.sheet.meta.freeze.rows, 0, { extend: e.shiftKey }); }
        else if (k === 'End') { e.preventDefault(); this.select(this.sheet.maxRow, this.sheet.maxCol, { extend: e.shiftKey }); }
        else if (k === 'PageDown' || k === 'PageUp') { e.preventDefault(); const n = this.wb.sheets.length, i = (this.sid + (k === 'PageDown' ? 1 : -1) + n) % n; this.openSheet(i); }
        return;
      }
      if (k === 'Enter') { e.preventDefault(); this.move(e.shiftKey ? -1 : 1, 0, false); return; }
      if (k === 'Tab') { e.preventDefault(); this.move(0, e.shiftKey ? -1 : 1, false); return; }
      if (k === 'F2') { e.preventDefault(); this.startEdit(undefined, 'edit'); return; }
      if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); this.clearSelection(); return; }
      if (k === 'Escape') { this.copyBox = null; this.clip = null; g.request(); return; }
      if (k === 'Home') { e.preventDefault(); this.select(s.ar, 0, { extend: e.shiftKey }); return; }
      if (k === 'End') { e.preventDefault(); this.select(s.ar, this.sheet.maxCol, { extend: e.shiftKey }); return; }
      if (k === 'PageDown' || k === 'PageUp') { e.preventDefault(); const n = Math.max(1, Math.floor((g.H - g.fH) / g.RH) - 1); this.move(k === 'PageDown' ? n : -n, 0, e.shiftKey); return; }
      if (k.length === 1 && !e.altKey && k !== '?') { e.preventDefault(); this.startEdit(k, 'enter'); }
    },

    /* =============================== toolbar actions =============================== */
    fillMenu(anchor) {
      const tokens = ['good', 'warn', 'bad', 'info', 'accent', 'muted'];
      this.openMenu(anchor, `<div class="mh">Fill colour</div><div class="swatches">${tokens.map((t) => `<button class="sw" type="button" data-bg="${t}" aria-label="${t}" style="background:${T.rgba(t, T.dark ? .45 : .35)}"></button>`).join('')}</div><hr><button type="button" data-bg="">No fill</button>`, (b) => { this.applyStyle({ bg: b.dataset.bg || null }, 'Fill'); });
    },
    cfMenu(anchor) {
      this.openMenu(anchor, `<div class="mh">Conditional formatting</div>
        <button type="button" data-cf="bar">Data bars</button><button type="button" data-cf="scale-gr">Colour scale: green to red</button><button type="button" data-cf="scale-rg">Colour scale: red to green</button><button type="button" data-cf="div">Diverging scale around zero</button><hr>
        <div class="mh">Highlight cells that are</div><form id="cfForm"><select class="sel" id="cfOp"><option value=">">greater than</option><option value="<">less than</option><option value=">=">at least</option><option value="<=">at most</option><option value="=">equal to</option></select><input class="in" id="cfVal" type="text" value="0" aria-label="Threshold" style="font-family:var(--font)"><button type="submit">Add rule</button></form><hr>
        <button type="button" data-cf="clear">Clear rules on this selection</button>`, (b) => { if (b.dataset.cf) this.addCf(b.dataset.cf); });
      const f = this.el.menu.querySelector('#cfForm'); f.addEventListener('submit', (e) => { e.preventDefault(); const v = f.querySelector('#cfVal').value.trim(), n = F.parseNumberText(v); this.addCf('rule', f.querySelector('#cfOp').value, n ? n.n : v); this.closeMenu(); });
    },
    addCf(type, op, value) {
      const s = this.selectionRect(), sh = this.sheet, range = { r1: s.r1, c1: s.c1, r2: Math.min(s.r2, Math.max(sh.maxRow, s.r1)), c2: Math.min(s.c2, Math.max(sh.maxCol, s.c1)) }, cf = sh.meta.cf;
      if (type === 'clear') { const before = cf.length; sh.meta.cf = cf.filter((q) => q.range.r2 < range.r1 || q.range.r1 > range.r2 || q.range.c2 < range.c1 || q.range.c1 > range.c2); this.toast(before === sh.meta.cf.length ? 'No rules in this selection' : 'Cleared rules'); }
      else if (type === 'bar') cf.push({ type: 'bar', range, color: 'info' });
      else if (type === 'scale-gr') cf.push({ type: 'scale', range, stops: ['good', 'warn', 'bad'] });
      else if (type === 'scale-rg') cf.push({ type: 'scale', range, stops: ['bad', 'warn', 'good'] });
      else if (type === 'div') cf.push({ type: 'scale', range, stops: ['bad', 'none', 'good'], mid: 0 });
      else if (type === 'rule') cf.push({ type: 'rule', range, op, value, bg: 'warn', fg: 'warn' });
      this.grid.cfStats.clear(); this.grid.request(); this.closeMenu(); if (type !== 'clear') this.toast('Conditional format added to ' + R.rangeName(range.r1, range.c1, range.r2, range.c2));
    },
    /** a SPARKLINE formula per selected row, written just right of the selection (or one for a column selection) */
    insertSparklines() {
      const s = this.selectionRect(), sid = this.sid, ch = [], col = s.c2 + 1;
      if (s.c2 > s.c1) for (let r = s.r1; r <= s.r2; r++) ch.push({ sid, r, c: col, raw: `=SPARKLINE(${R.rangeName(r, s.c1, r, s.c2)})` });
      else if (s.r2 > s.r1) ch.push({ sid, r: s.r1, c: col, raw: `=SPARKLINE(${R.rangeName(s.r1, s.c1, s.r2, s.c2)},"bar")` });
      else { this.toast('Select a row of numbers (two or more cells) first'); return; }
      this.apply(ch, 'Insert sparkline'); this.toast(`Inserted ${ch.length} sparkline${ch.length > 1 ? 's' : ''}`);
    },
    importFile(file) {
      if (!file) return; const rd = new FileReader();
      rd.onload = () => { const s = this.selectionRect(), ch = this.wb.planImportCSV(this.sid, String(rd.result), s.r1, s.c1); this.apply(ch, 'Import CSV'); const rows = ch.length ? Math.max(...ch.map((x) => x.r)) - s.r1 + 1 : 0; this.toast(`Imported ${ch.length.toLocaleString('en-US')} cells (${rows} rows) at ${R.cellName(s.r1, s.c1)}`); };
      rd.readAsText(file); $('fileCsv').value = '';
    },
    exportCsv() {
      const sh = this.sheet, text = this.wb.exportCSV(this.sid, 'values'), blob = new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }), a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'gridline-' + sh.name.toLowerCase() + '.csv'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      this.toast(`Exported ${sh.name} as CSV (${(text.length / 1024).toFixed(0)} KB)`);
    },
    updateTools() {
      if (!this.wb) return; $('tUndo').disabled = !this.wb.undoStack.length; $('tRedo').disabled = !this.wb.redoStack.length;
      const st = this.sheet && this.sheet.style(this.sel.ar, this.sel.ac); $('tBold').classList.toggle('on', !!(st && st.b));
      document.querySelectorAll('[data-al]').forEach((b) => b.classList.toggle('on', !!(st && st.al === b.dataset.al)));
    },

    /* =============================== panels =============================== */
    showPanel(which, persist = true) {
      const p = this.el.panel; this.panelTab = which || this.panelTab;
      if (!which) { p.hidden = true; if (persist) store.set('panel', 'none'); } else {
        p.hidden = false; this.el.panelChart.hidden = which !== 'chart'; this.el.panelPivot.hidden = which !== 'pivot';
        $('tabChart').setAttribute('aria-selected', String(which === 'chart')); $('tabPivot').setAttribute('aria-selected', String(which === 'pivot'));
        (which === 'chart' ? this.chartPanel : this.pivotPanel).onShow(); if (persist) store.set('panel', which);
      }
      $('btnChart').setAttribute('aria-pressed', String(!p.hidden && which === 'chart')); $('btnPivot').setAttribute('aria-pressed', String(!p.hidden && which === 'pivot'));
      this.grid.resize();
    },
    togglePanel(which) { if (!this.el.panel.hidden && this.panelTab === which) this.showPanel(null); else this.showPanel(which); },

    /* =============================== KPI strip, status, toast, menus =============================== */
    initKpis() {
      this.kpiDefs = [
        { label: 'Total budget', cell: [1, 4, 1], fmt: (v) => G.chartCompact(v, '$#,##0'), id: 0 },
        { label: 'Variance to budget', cell: [1, 6, 1], fmt: (v) => (v >= 0 ? '+' : '') + G.chartCompact(v, '$#,##0'), sign: true, id: 1 },
        { label: 'Burn vs budget', cell: [1, 9, 1], fmt: (v) => F.round(v * 100, 1) + '%', id: 2 },
        { label: 'High-risk projects', cell: [1, 13, 1], fmt: (v) => String(Math.round(v)), id: 3 },
      ];
      this.el.kpis.innerHTML = this.kpiDefs.map((k) => `<div class="kpi"><small>${k.label}</small><b data-k="${k.id}">-</b></div>`).join('');
      this.kpiShown = this.kpiDefs.map(() => 0); this.kpiFirst = true; this.updateKpis();
    },
    updateKpis() {
      if (!this.kpiDefs) return;
      this.kpiDefs.forEach((k, i) => {
        const v = this.wb.value(k.cell[0], k.cell[1], k.cell[2]); if (typeof v !== 'number') return; const el = this.el.kpis.querySelector(`[data-k="${k.id}"]`);
        const from = this.kpiShown[i], t0 = performance.now(), dur = this.kpiFirst ? 1100 : 380; cancelAnimationFrame(k.raf);
        if (reduced()) { this.kpiShown[i] = v; el.textContent = k.fmt(v); el.classList.toggle('neg', !!k.sign && v < 0); el.classList.toggle('pos', !!k.sign && v >= 0); return; }
        const step = (now) => { const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3), x = from + (v - from) * e; el.textContent = k.fmt(x); el.classList.toggle('neg', !!k.sign && x < 0); el.classList.toggle('pos', !!k.sign && x >= 0); this.kpiShown[i] = x; if (p < 1) k.raf = requestAnimationFrame(step); else this.kpiShown[i] = v; };
        k.raf = requestAnimationFrame(step);
      });
      this.kpiFirst = false;
    },
    updateSelStats() {
      const s = this.selectionRect(), sh = this.sheet; if (!s) return; const r2 = Math.min(s.r2, sh.maxRow), c2 = Math.min(s.c2, sh.maxCol);
      if (r2 < s.r1 || c2 < s.c1 || (r2 - s.r1 + 1) * (c2 - s.c1 + 1) < 2) { this.el.stSel.innerHTML = root.matchMedia('(max-width: 760px)').matches ? '' : this.isEditing() ? 'Editing' : 'Ready'; return; }
      let sum = 0, n = 0, cnt = 0, lo = Infinity, hi = -Infinity; const area = (r2 - s.r1 + 1) * (c2 - s.c1 + 1); if (area > 2.5e6) { this.el.stSel.textContent = area.toLocaleString('en-US') + ' cells'; return; }
      for (let c = s.c1; c <= c2; c++) { const col = sh.v[c]; if (!col) continue; for (let r = s.r1, e = Math.min(r2, col.length - 1); r <= e; r++) { const v = col[r]; if (v !== undefined && v !== null && v !== '') cnt++; if (typeof v === 'number') { sum += v; n++; if (v < lo) lo = v; if (v > hi) hi = v; } } }
      const nf = (sh.style(s.r1, s.c1) || {}).nf, f = (x) => F.format(x, nf && !F.isDateCode(nf) ? nf : F.NF.num).replace(/\.00$/, '');
      this.el.stSel.innerHTML = n ? `Sum <b>${f(sum)}</b> &nbsp; Avg <b>${f(sum / n)}</b> &nbsp; Min <b>${f(lo)}</b> &nbsp; Max <b>${f(hi)}</b> &nbsp; Count <b>${n.toLocaleString('en-US')}</b>` : `Count <b>${cnt.toLocaleString('en-US')}</b>`;
    },
    updateStatus() {
      const l = this.last, st = this.grid.stats();
      this.el.stCalc.innerHTML = l ? `Recalc <b>${l.evals.toLocaleString('en-US')}</b> cell${l.evals === 1 ? '' : 's'} in <b>${l.ms < 10 ? l.ms.toFixed(2) : Math.round(l.ms)} ms</b>` : '';
      this.el.stFps.innerHTML = st.n ? `Frame <b>${st.avg.toFixed(1)} ms</b>` : '';
    },
    toast(msg) { const t = this.el.toast; t.textContent = msg; t.classList.add('show'); clearTimeout(this.toastT); this.toastT = setTimeout(() => t.classList.remove('show'), 2600); },
    openMenu(anchor, html, onClick) {
      const m = this.el.menu; m.innerHTML = html; m.hidden = false; const b = anchor.getBoundingClientRect();
      m.style.top = b.bottom + 6 + 'px'; m.style.left = Math.max(8, Math.min(b.left, root.innerWidth - m.offsetWidth - 8)) + 'px';
      m.onclick = (e) => { const t = e.target.closest('button[type="button"]'); if (t) { onClick(t); if (!t.dataset.cf) this.closeMenu(); } };
    },
    closeMenu() { this.el.menu.hidden = true; this.el.menu.onclick = null; },

    /* =============================== help + benchmark =============================== */
    showHelp() {
      const rows = (a) => a.map(([k, d]) => `<div class="krow"><span>${d}</span><span>${k.split(' ').map((x) => `<kbd>${x}</kbd>`).join(' ')}</span></div>`).join('');
      this.el.helpBody.innerHTML = `
        <h3>Move and select</h3>${rows([['Arrows', 'Move'], ['Shift Arrows', 'Extend selection'], ['Ctrl Arrows', 'Jump to the edge of the data'], ['Enter', 'Down (Shift: up)'], ['Tab', 'Right (Shift: left)'], ['Ctrl Home', 'First cell'], ['Ctrl End', 'Last used cell'], ['Ctrl A', 'Select all'], ['Ctrl PgDn', 'Next sheet']])}
        <h3>Edit</h3>${rows([['F2', 'Edit the cell'], ['Type', 'Replace the cell'], ['Esc', 'Cancel an edit'], ['Delete', 'Clear contents'], ['Ctrl Z', 'Undo'], ['Ctrl Y', 'Redo'], ['Ctrl B', 'Bold']])}
        <h3>Formulas</h3>${rows([['=', 'Start a formula'], ['Tab', 'Accept a suggestion'], ['F4', 'Cycle $ anchors'], ['Arrows', 'Point at a cell after + ( ,'], ['Click', 'Point with the mouse (any sheet)']])}
        <h3>Clipboard and fill</h3>${rows([['Ctrl C', 'Copy'], ['Ctrl X', 'Cut'], ['Ctrl V', 'Paste (references shift)'], ['Ctrl D', 'Fill down'], ['Ctrl R', 'Fill right'], ['Drag handle', 'Fill a series'], ['Double-click handle', 'Fill to the end of the data']])}
        <h3>Mouse</h3>${rows([['Drag header edge', 'Resize a column'], ['Double-click edge', 'Fit a column'], ['Click header', 'Select a column or row'], ['?', 'This panel']])}
        <p>Gridline evaluates <code>${Fn.names.length}</code> functions with an incremental dependency graph: edit a cell and only the cells that depend on it recalculate, in topological order. Cycles show <code>#CIRC!</code>. Try <code>=SUMIFS(F2:F41,C2:C41,"Grid",N2:N41,"&gt;50")</code> or <code>=XLOOKUP("P-1007",A2:A41,B2:B41)</code> on the Portfolio sheet.</p>
        <p><button class="btn txt" id="benchBtn" type="button" style="border:1px solid var(--line)">Run the scroll benchmark on 100,000 rows</button> <span id="benchOut" class="note"></span></p>`;
      this.el.help.hidden = false; const b = $('benchBtn'); b.addEventListener('click', async () => { b.disabled = true; $('benchOut').textContent = 'Scrolling the Stress sheet...'; const r = await this.bench(); b.disabled = false; $('benchOut').textContent = `${r.frames} frames: avg ${r.avgFrame.toFixed(1)} ms between frames (p95 ${r.p95Frame.toFixed(1)}), paint ${r.avgDraw.toFixed(2)} ms avg (max ${r.maxDraw.toFixed(1)}).`; });
      b.focus();
    },
    /** scroll the 100k-row sheet programmatically and report real frame intervals and paint times */
    async bench(frames = 120, step = 2400) {
      await this.openSheet('Stress'); const sc = this.el.scroller, g = this.grid; sc.scrollTop = 0; g.times.length = 0;
      await new Promise((r) => requestAnimationFrame(r));
      const gaps = []; let last = performance.now(), n = 0, dir = 1;
      await new Promise((res) => { const tick = (t) => { gaps.push(t - last); last = t; sc.scrollTop += step * dir; if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 10) dir = -1; if (++n < frames) requestAnimationFrame(tick); else res(); }; requestAnimationFrame(tick); });
      const sorted = [...gaps].sort((a, b) => a - b), d = [...g.times].sort((a, b) => a - b), avg = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
      return { frames, rows: g.nrows, avgFrame: avg(gaps), p95Frame: sorted[Math.floor(sorted.length * .95)], maxFrame: sorted[sorted.length - 1], avgDraw: avg(d), p95Draw: d[Math.floor(d.length * .95)], maxDraw: d[d.length - 1], drawn: d.length, pxPerFrame: step };
    },
  };
  G.app = app;
})(window);
