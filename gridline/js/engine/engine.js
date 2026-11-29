/* GRIDLINE - engine.js : workbook, sheets, dependency graph and incremental recalculation. Pure; runs in the page and under node.
 *
 * Storage      each sheet keeps column arrays of current VALUES (sheet.v[col][row]) plus a Map of formula records and a Map of style objects.
 * Dependencies cell -> dependents live in wb.cellDeps; range references are bucketed per column so a changed cell finds the formulas that
 *              read a range containing it without scanning every formula. Whole-column ranges are clamped to the used extent when evaluated.
 * Recalc       an edit seeds a set of changed keys; the transitive dependents are found breadth-first, ordered with Kahn's algorithm on that
 *              sub-graph only, and evaluated once each. Anything left over after the sort sits on (or downstream of) a cycle -> #CIRC!.
 * History      every apply() records the inverse edit list, so undo/redo are just more applies. */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const G = isNode ? { refs: require('./refs.js'), fmt: require('./fmt.js'), values: require('./values.js'), formula: require('./formula.js'), functions: require('./functions.js'), evaluator: require('./evaluator.js'), csv: require('./csv.js') } : root.Gridline;
  const api = factory(G.refs, G.fmt, G.values, G.formula, G.functions, G.evaluator, G.csv);
  if (isNode) module.exports = api; else { root.Gridline = root.Gridline || {}; root.Gridline.engine = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (R, fmt, V, Fm, F, E, CSV) {
  'use strict';
  const { ERR, isErr } = V;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const EMPTY = [];

  class Sheet {
    constructor(wb, sid, name, opts = {}) {
      this.wb = wb; this.sid = sid; this.name = name;
      this.v = [];               // v[col][row] -> value | undefined
      this.f = new Map();        // local key (row*MAXCOL+col) -> formula record
      this.styles = new Map();   // local key -> style object {nf,b,i,al,fg,bg}
      this.colStyle = [];        // per-column default style
      this.colW = [];            // per-column width in px (undefined = default)
      this.maxRow = -1; this.maxCol = -1;
      this.rows = opts.rows || 1000; this.cols = opts.cols || 26;   // nominal grid size shown by the UI
      this.meta = { freeze: { rows: 0, cols: 0 }, cf: [], note: '', headerRow: 0 };
    }
    get(r, c) { const col = this.v[c]; return col === undefined ? undefined : col[r]; }
    style(r, c) { return this.styles.get(R.lkey(r, c)) || this.colStyle[c] || null; }
    formula(r, c) { return this.f.get(R.lkey(r, c)) || null; }
  }

  class Workbook {
    constructor(opts = {}) {
      this.sheets = []; this.byName = new Map();
      this.clock = opts.clock || (() => fmt.ymdToSerial(2026, 11, 29) + 0.5);
      this.cellDeps = new Map();     // global key -> array of dependent formula keys
      this.colBuckets = [];          // [sid][col] -> array of {r1,r2,c1,c2,w,dead}
      this.wide = [];                // [sid] -> range entries spanning many columns
      this.volatile = new Set();
      this.undoStack = []; this.redoStack = []; this.maxHistory = 300;
      this.version = 0; this.listeners = new Set();
      this.stats = { evals: 0, lastEvals: 0, lastMs: 0, lastChanged: 0 };
      this.ctx = { wb: this, sheet: null, row: 0, col: 0 };
    }

    /* ---------- sheets & reads ---------- */
    addSheet(name, opts) {
      const sid = this.sheets.length, sh = new Sheet(this, sid, name, opts);
      this.sheets.push(sh); this.byName.set(name.toLowerCase(), sh); this.colBuckets[sid] = []; this.wide[sid] = [];
      return sh;
    }
    sheet(x) { return typeof x === 'number' ? this.sheets[x] : this.byName.get(String(x).toLowerCase()); }
    value(sid, r, c) { const v = this.sheets[sid].get(r, c); return v === undefined ? null : v; }
    /** what the user would edit: '=SUM(..)' for formulas, otherwise the constant (or null when empty) */
    raw(sid, r, c) { const sh = this.sheets[sid], f = sh.f.get(R.lkey(r, c)); if (f) return f.src; const v = sh.get(r, c); return v === undefined ? null : v; }
    on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

    /* ---------- editing ---------- */
    /** convenience: type text into a cell the way a user would (parses numbers/dates/booleans/formulas; keeps a typed format hint) */
    enter(sid, r, c, text, opts) {
      const p = fmt.parseInput(text), ch = { sid, r, c, raw: p.kind === 'empty' ? null : p.kind === 'formula' ? p.src : p.value };
      if (p.nf) ch.style = { ...(this.sheets[sid].style(r, c) || {}), nf: p.nf };
      return this.apply([ch], opts);
    }

    /** apply a list of edits {sid,r,c, raw?, style?, colStyle?, col?} as ONE undo step with ONE recalculation. */
    apply(changes, opts = {}) {
      const inv = [], roots = new Set();
      for (const ch of changes) this._applyOne(ch, inv, roots);
      this._volatileRoots(roots);
      if (opts.history !== false && inv.length) { this.undoStack.push({ inv, label: opts.label || '' }); if (this.undoStack.length > this.maxHistory) this.undoStack.shift(); this.redoStack.length = 0; }
      return this._finish(roots);
    }
    undo() { return this._step(this.undoStack, this.redoStack); }
    redo() { return this._step(this.redoStack, this.undoStack); }
    _step(from, to) {
      const e = from.pop(); if (!e) return null;
      const inv = [], roots = new Set();
      for (let i = e.inv.length - 1; i >= 0; i--) this._applyOne(e.inv[i], inv, roots);
      to.push({ inv, label: e.label });
      this._volatileRoots(roots);
      const res = this._finish(roots); res.label = e.label; return res;
    }
    _finish(roots) {
      this.version++;
      const res = this.recalc(roots);
      for (const fn of this.listeners) fn(res);
      return res;
    }

    _applyOne(ch, inv, roots) {
      const sh = this.sheets[ch.sid]; const back = { sid: ch.sid, r: ch.r, c: ch.c };
      if ('raw' in ch) {
        back.raw = this.raw(ch.sid, ch.r, ch.c);
        this._setRaw(sh, ch.r, ch.c, ch.raw); roots.add(R.key(ch.sid, ch.r, ch.c));
      }
      if ('style' in ch) { back.style = sh.styles.get(R.lkey(ch.r, ch.c)) || null; if (ch.style) sh.styles.set(R.lkey(ch.r, ch.c), ch.style); else sh.styles.delete(R.lkey(ch.r, ch.c)); }
      if ('colStyle' in ch) { back.col = ch.col; back.colStyle = sh.colStyle[ch.col] || null; sh.colStyle[ch.col] = ch.colStyle || undefined; }
      inv.push(back);
    }

    _setRaw(sh, r, c, raw) {
      const lk = R.lkey(r, c), gk = R.key(sh.sid, r, c), old = sh.f.get(lk);
      if (old) { this._unregister(old); sh.f.delete(lk); this.volatile.delete(gk); }
      let col = sh.v[c];
      if (raw === null || raw === undefined || raw === '') { if (col !== undefined) col[r] = undefined; return; }
      if (col === undefined) col = sh.v[c] = [];
      if (typeof raw === 'string' && raw[0] === '=' && raw.length > 1) {
        const rec = { src: raw, ast: null, sid: sh.sid, r, c, key: gk, cells: null, entries: null };
        try { const p = Fm.parse(raw); rec.ast = p.ast; this._bind(rec, p.refs, sh); } catch (e) { rec.ast = { t: 'err', v: '#NAME?' }; rec.cells = EMPTY; rec.entries = EMPTY; }
        sh.f.set(lk, rec); col[r] = null; this._register(rec);
        if (this._isVolatile(rec.ast)) this.volatile.add(gk);
      } else col[r] = raw;
      if (r > sh.maxRow) sh.maxRow = r; if (c > sh.maxCol) sh.maxCol = c;
    }
    _isVolatile(n) { if (!n) return false; if (n.t === 'call') return F.VOLATILE.has(n.name) || n.args.some((a) => this._isVolatile(a)); if (n.t === 'bin') return this._isVolatile(n.a) || this._isVolatile(n.b); return n.x ? this._isVolatile(n.x) : false; }

    /** resolve sheet names in a parsed formula to sheet ids and compute its precedents */
    _bind(rec, refs, home) {
      const cells = new Set(), entries = [];
      for (const ref of refs) {
        const sid = ref.sheet ? (this.byName.get(ref.sheet.toLowerCase())?.sid ?? -1) : home.sid; ref.sid = sid;
        if (sid < 0) continue;
        const r1 = Math.min(ref.r1, ref.r2), r2 = Math.max(ref.r1, ref.r2), c1 = Math.min(ref.c1, ref.c2), c2 = Math.max(ref.c1, ref.c2);
        if (r1 === r2 && c1 === c2) cells.add(R.key(sid, r1, c1)); else entries.push({ sid, r1, r2, c1, c2, w: rec.key, dead: false });
      }
      rec.cells = [...cells]; rec.entries = entries;
    }
    _register(rec) {
      for (const u of rec.cells) { const a = this.cellDeps.get(u); if (a) a.push(rec.key); else this.cellDeps.set(u, [rec.key]); }
      for (const e of rec.entries) {
        if (e.c2 - e.c1 > 64) this.wide[e.sid].push(e);
        else for (let c = e.c1; c <= e.c2; c++) { const b = this.colBuckets[e.sid]; (b[c] || (b[c] = [])).push(e); }
      }
    }
    _unregister(rec) {
      for (const u of rec.cells) { const a = this.cellDeps.get(u); if (!a) continue; const i = a.indexOf(rec.key); if (i >= 0) { a[i] = a[a.length - 1]; a.pop(); } if (!a.length) this.cellDeps.delete(u); }
      for (const e of rec.entries) e.dead = true;   // purged lazily when its bucket is next scanned
    }

    /** formula keys that read cell `gk` directly or through a range */
    dependentsOf(gk) {
      const sid = R.keySheet(gk), r = R.keyRow(gk), c = R.keyCol(gk);
      let out = this.cellDeps.get(gk) || EMPTY;
      for (const list of [this.colBuckets[sid][c], this.wide[sid]]) {
        if (!list || !list.length) continue;
        let dead = 0;
        for (const e of list) { if (e.dead) { dead++; continue; } if (r >= e.r1 && r <= e.r2 && c >= e.c1 && c <= e.c2) { if (out === EMPTY || out === this.cellDeps.get(gk)) out = out.slice(); out.push(e.w); } }
        if (dead) { const kept = list.filter((e) => !e.dead); list.length = 0; for (const e of kept) list.push(e); }
      }
      return out;
    }

    /* ---------- recalculation ---------- */
    fullRecalc() { this._stamp = this.clock(); const roots = new Set(); for (const sh of this.sheets) for (const lk of sh.f.keys()) roots.add(R.key(sh.sid, Math.floor(lk / R.MAXCOL), lk % R.MAXCOL)); return this._finish(roots); }
    /** TODAY()/NOW() cells re-evaluate when the injected clock has moved since they last ran (not on every edit) */
    _volatileRoots(roots) { if (!this.volatile.size) return; const t = this.clock(); if (t === this._stamp) return; this._stamp = t; for (const k of this.volatile) roots.add(k); }
    recalcVolatile() { this._stamp = this.clock(); return this._finish(new Set(this.volatile)); }

    recalc(rootKeys) {
      const t0 = now(), D = new Set(), adj = new Map(), seen = new Set(), todo = [];
      for (const k of rootKeys) { if (seen.has(k)) continue; seen.add(k); todo.push(k); if (this._rec(k)) D.add(k); }
      for (let i = 0; i < todo.length; i++) {
        const u = todo[i], deps = this.dependentsOf(u); adj.set(u, deps);
        for (const w of deps) { D.add(w); if (!seen.has(w)) { seen.add(w); todo.push(w); } }
      }
      const indeg = new Map();
      for (const u of D) for (const w of adj.get(u)) indeg.set(w, (indeg.get(w) || 0) + 1);
      const ready = []; for (const k of D) if (!indeg.get(k)) ready.push(k);
      let evals = 0;
      for (let h = 0; h < ready.length; h++) {
        const u = ready[h]; this._evalKey(u); evals++;
        for (const w of adj.get(u)) { const n = indeg.get(w) - 1; indeg.set(w, n); if (!n) ready.push(w); }
      }
      let circular = 0;
      if (evals < D.size) { for (const k of D) if (indeg.get(k) > 0) { this._store(k, ERR.CIRC); circular++; } }
      const ms = now() - t0;
      this.stats.evals += evals; this.stats.lastEvals = evals; this.stats.lastMs = ms; this.stats.lastChanged = D.size;
      return { evals, ms, circular, keys: seen, formulas: D };
    }
    _rec(gk) { const sh = this.sheets[R.keySheet(gk)]; return sh ? sh.f.get(R.lkey(R.keyRow(gk), R.keyCol(gk))) : undefined; }
    _store(gk, v) { const sh = this.sheets[R.keySheet(gk)], c = R.keyCol(gk); (sh.v[c] || (sh.v[c] = []))[R.keyRow(gk)] = v; }
    _evalKey(gk) {
      const rec = this._rec(gk); if (!rec) return;
      const ctx = this.ctx; ctx.sheet = this.sheets[rec.sid]; ctx.row = rec.r; ctx.col = rec.c;
      let v; try { v = E.evaluate(rec.ast, ctx); } catch (e) { v = ERR.VALUE; }
      ctx.sheet.v[rec.c][rec.r] = v;
    }

    /** evaluate formula text without storing it (autocomplete preview, tests) */
    preview(sid, src, r = 0, c = 0) {
      let p; try { p = Fm.parse(src); } catch (e) { return ERR.NAME; }
      const sh = this.sheets[sid], rec = { key: -1 }; this._bind(rec, p.refs, sh);
      const ctx = { wb: this, sheet: sh, row: r, col: c }; try { return E.evaluate(p.ast, ctx); } catch (e) { return ERR.VALUE; }
    }

    /* ---------- copy / paste / fill / CSV ---------- */
    readBlock(sid, r1, c1, r2, c2) {
      const sh = this.sheets[sid], rows = r2 - r1 + 1, cols = c2 - c1 + 1, cells = new Array(rows * cols);
      for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) cells[i * cols + j] = { raw: this.raw(sid, r1 + i, c1 + j), style: sh.style(r1 + i, c1 + j) };
      return { sid, r0: r1, c0: c1, rows, cols, cells };
    }
    /** edits that paste a block with its top-left at (r,c); formulas have relative references shifted by the move */
    planPaste(sid, r, c, block, opts = {}) {
      const out = [], dr = r - block.r0, dc = c - block.c0;
      for (let i = 0; i < block.rows; i++) for (let j = 0; j < block.cols; j++) {
        const cell = block.cells[i * block.cols + j], rr = r + i, cc = c + j;
        if (rr >= R.MAXROW || cc >= R.MAXCOL) continue;
        const ch = { sid, r: rr, c: cc, raw: typeof cell.raw === 'string' && cell.raw[0] === '=' ? Fm.shift(cell.raw, dr, dc) : cell.raw };
        if (!opts.valuesOnly) ch.style = cell.style;
        out.push(ch);
      }
      return out;
    }
    blockToTSV(block) {
      const rows = [];
      for (let i = 0; i < block.rows; i++) { const row = []; for (let j = 0; j < block.cols; j++) { const v = this.value(block.sid, block.r0 + i, block.c0 + j), st = this.sheets[block.sid].style(block.r0 + i, block.c0 + j); row.push(fmt.format(v, st && st.nf).replace(/[\t\r\n]+/g, ' ')); } rows.push(row.join('\t')); }
      return rows.join('\n');
    }
    /** edits that extend src ({r1,c1,r2,c2}) over dst, a rectangle that contains src and grows it in exactly one direction */
    planFill(sid, src, dst) {
      const out = [], sh = this.sheets[sid];
      const down = dst.r2 > src.r2, up = dst.r1 < src.r1, right = dst.c2 > src.c2, left = dst.c1 < src.c1, vertical = down || up;
      if (!(down || up || right || left)) return out;
      const lines = vertical ? src.c2 - src.c1 + 1 : src.r2 - src.r1 + 1, n = vertical ? src.r2 - src.r1 + 1 : src.c2 - src.c1 + 1;
      const forward = down || right, count = vertical ? (down ? dst.r2 - src.r2 : src.r1 - dst.r1) : (right ? dst.c2 - src.c2 : src.c1 - dst.c1);
      for (let L = 0; L < lines; L++) {
        const at = (k) => (vertical ? { r: forward ? src.r1 + k : src.r2 - k, c: src.c1 + L } : { r: src.r1 + L, c: forward ? src.c1 + k : src.c2 - k });
        const seq = []; for (let k = 0; k < n; k++) { const p = at(k); seq.push({ ...p, raw: this.raw(sid, p.r, p.c) }); }
        const nums = seq.map((s) => (typeof s.raw === 'number' ? s.raw : null)), allNum = n >= 2 && nums.every((x) => x !== null);
        const step = allNum ? (nums[n - 1] - nums[0]) / (n - 1) : 0, linear = allNum && nums.every((x, k) => Math.abs(x - (nums[0] + step * k)) < 1e-9 * Math.max(1, Math.abs(x)));
        for (let t = 1; t <= count; t++) {
          const pat = seq[(t - 1) % n];
          const tgt = vertical ? { r: down ? src.r2 + t : src.r1 - t, c: src.c1 + L } : { r: src.r1 + L, c: right ? src.c2 + t : src.c1 - t };
          let raw = pat.raw;
          if (linear) raw = fmt.round(nums[n - 1] + step * t, 10);
          else if (typeof raw === 'string' && raw[0] === '=') raw = Fm.shift(raw, tgt.r - pat.r, tgt.c - pat.c);
          else if (n === 1 && typeof raw === 'string') { const m = /^(.*?)(\d+)$/.exec(raw); if (m) raw = m[1] + String(+m[2] + t * (forward ? 1 : -1)).padStart(m[2].length, '0'); }
          if (tgt.r < 0 || tgt.c < 0) continue;
          out.push({ sid, r: tgt.r, c: tgt.c, raw, style: sh.style(pat.r, pat.c) });
        }
      }
      return out;
    }

    /** rows of strings for a sheet: 'values' (typed, round-trip safe), 'formulas' (keeps =...), or 'display' (formatted as shown) */
    sheetRows(sid, mode = 'values', range) {
      const sh = this.sheets[sid], r2 = range ? range.r2 : sh.maxRow, c2 = range ? range.c2 : sh.maxCol, r1 = range ? range.r1 : 0, c1 = range ? range.c1 : 0, rows = [];
      for (let r = r1; r <= r2; r++) {
        const row = [];
        for (let c = c1; c <= c2; c++) {
          const rawv = this.raw(sid, r, c), v = this.value(sid, r, c), st = sh.style(r, c);
          if (mode === 'formulas' && typeof rawv === 'string' && rawv[0] === '=') row.push(rawv);
          else if (mode === 'display') row.push(fmt.format(v, st && st.nf));
          else if (typeof v === 'number') row.push(st && fmt.isDateCode(st.nf) ? fmt.format(v, fmt.NF.iso) : String(v));
          else row.push(v === null ? '' : String(v instanceof Object && 'code' in v ? v.code : v));
        }
        rows.push(row);
      }
      return rows;
    }
    exportCSV(sid, mode, range) { return CSV.stringify(this.sheetRows(sid, mode, range)); }
    /** edits that write parsed CSV text with its top-left at (r0,c0) */
    planImportCSV(sid, text, r0 = 0, c0 = 0) {
      const out = [], rows = CSV.parse(text);
      rows.forEach((row, i) => row.forEach((cell, j) => {
        const p = fmt.parseInput(cell), ch = { sid, r: r0 + i, c: c0 + j, raw: p.kind === 'empty' ? null : p.kind === 'formula' ? p.src : p.value };
        if (p.nf) ch.style = { nf: p.nf };
        out.push(ch);
      }));
      return out;
    }
  }

  return { Workbook, Sheet, ERR, isErr };
});
