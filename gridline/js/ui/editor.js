/* GRIDLINE - editor.js : cell and formula-bar editing.
 *
 * One edit session, two inputs (the in-cell editor and the formula bar) kept in sync. Each input sits on top of a "mirror" element that paints the same
 * text with colour-coded references, so the grid can outline the very same ranges in the same colours.
 *   enter mode   typed straight into a cell: arrows commit and move       edit mode   F2 / double-click: arrows move the caret
 *   pointing     after an operator, "(" or ",": arrows and mouse clicks insert / move a reference instead (also across sheets)
 *   autocomplete function names while typing, Tab or Enter accepts        hint   signature with the current argument in bold        F4 cycles $ anchors */
(function (root) {
  'use strict';
  const G = root.Gridline, R = G.refs, Fm = G.formula, F = G.fmt, V = G.values, Fn = G.functions;
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const mctx = document.createElement('canvas').getContext('2d');

  class Editor {
    constructor(app, els) {
      this.app = app; this.el = els; this.active = false; this.text = ''; this.mode = 'edit'; this.pointing = null; this.refs = []; this.acList = []; this.acIdx = 0; this.sid = 0; this.r = 0; this.c = 0;
      for (const inp of [els.cInput, els.fInput]) {
        inp.addEventListener('input', () => this.onInput(inp));
        inp.addEventListener('keydown', (e) => this.onKey(e, inp));
        inp.addEventListener('keyup', () => { if (this.active) this.updateHints(); });
        inp.addEventListener('click', () => { if (this.active) { this.pointing = null; this.updateHints(); } });
        inp.addEventListener('scroll', () => { els.fMirror.scrollLeft = els.fInput.scrollLeft; });
        inp.addEventListener('blur', () => setTimeout(() => this.onBlur(), 0));
      }
      els.fInput.addEventListener('focus', () => { if (!this.active) app.beginFromBar(); });
      els.fOk.addEventListener('click', () => this.commit('down')); els.fNo.addEventListener('click', () => this.cancel());
      els.ac.addEventListener('pointerdown', (e) => { e.preventDefault(); const li = e.target.closest('li'); if (li) { this.acIdx = +li.dataset.i; this.acceptAc(); } });
    }

    /* ---------- lifecycle ---------- */
    begin(r, c, { text, mode = 'edit', focus = 'cell' } = {}) {
      const app = this.app; this.active = true; this.sid = app.sid; this.r = r; this.c = c; this.mode = mode; this.pointing = null;
      if (text === undefined) text = app.editTextFor(this.sid, r, c);
      this.setText(text); this.el.fBtns.hidden = false;
      app.placeEditor(); const inp = focus === 'bar' ? this.el.fInput : this.el.cInput; inp.focus({ preventScroll: true });
      const end = this.text.length; inp.setSelectionRange(end, end); this.updateHints();
    }
    setText(t, caret) {
      this.text = t; for (const inp of [this.el.cInput, this.el.fInput]) if (inp.value !== t) inp.value = t;
      if (caret !== undefined) for (const inp of [this.el.cInput, this.el.fInput]) if (document.activeElement === inp) inp.setSelectionRange(caret, caret);
      this.paint(); this.app.resizeEditor();
    }
    onInput(inp) {
      if (!this.active) { this.app.beginFromBar(); }
      this.text = inp.value; this.pointing = null; const other = inp === this.el.cInput ? this.el.fInput : this.el.cInput; if (other.value !== this.text) other.value = this.text;
      this.mode = this.mode === 'enter' && this.text === '' ? 'enter' : this.mode; this.paint(); this.app.resizeEditor(); this.updateHints(); this.app.requestDraw();
    }
    onBlur() {
      if (!this.active || this.keepFocus) return; const a = document.activeElement;
      if (a === this.el.cInput || a === this.el.fInput || (a && a.closest && a.closest('#ac'))) return;
      this.commit(null);
    }
    focusInput() { const inp = document.activeElement === this.el.fInput ? this.el.fInput : this.el.cInput; inp.focus({ preventScroll: true }); }
    close() { this.active = false; this.pointing = null; this.refs = []; this.el.fBtns.hidden = true; this.el.fPreview.hidden = true; this.hideAc(); this.el.hint.hidden = true; this.paint(); }
    commit(move) { if (this.active) this.app.commitEdit(this.text, move); }
    cancel() { if (this.active) this.app.cancelEdit(); }

    /* ---------- painting: colour-coded mirror + reference list ---------- */
    paint() {
      const t = this.text, isF = t[0] === '=' && this.active; let html = '', refs = [];
      if (isF) {
        const toks = Fm.tokenize(t.slice(1)), colorOf = new Map(); html = '<span class="tok-op">=</span>';
        for (const k of toks) {
          const s = t.slice(1 + k.s, 1 + k.e); let cls = '', style = '';
          if (k.t === 'ref') {
            const key = Fm.refToString({ ...k.ref, ar1: false, ac1: false, ar2: false, ac2: false }).toUpperCase(); if (!colorOf.has(key)) colorOf.set(key, colorOf.size % 6 + 1);
            const n = colorOf.get(key); cls = 'tok-ref'; style = ` style="color:var(--ref${n})"`;
            const sh = k.ref.sheet ? this.app.wb.sheet(k.ref.sheet) : this.app.wb.sheets[this.sid];
            if (sh) refs.push({ sid: sh.sid, r1: Math.min(k.ref.r1, k.ref.r2), r2: Math.max(k.ref.r1, k.ref.r2), c1: Math.min(k.ref.c1, k.ref.c2), c2: Math.max(k.ref.c1, k.ref.c2), color: 'ref' + n, s: 1 + k.s, e: 1 + k.e });
          } else cls = { num: 'tok-num', str: 'tok-str', func: 'tok-fn', err: 'tok-err', bad: 'tok-bad', op: 'tok-op', lp: 'tok-op', rp: 'tok-op', comma: 'tok-op', bool: 'tok-fn', name: 'tok-bad' }[k.t] || '';
          html += cls ? `<span class="${cls}"${style}>${esc(s)}</span>` : esc(s);
        }
      } else html = esc(t);
      this.refs = refs; this.el.cMirror.innerHTML = html; this.el.fMirror.innerHTML = html || ''; this.el.fMirror.scrollLeft = this.el.fInput.scrollLeft;
      this.el.cEditor.classList.toggle('formula', isF);
      this.updatePreview(isF);
    }
    updatePreview(isF) {
      const p = this.el.fPreview; if (!isF) { p.hidden = true; return; }
      let src = this.text, open = 0, q = false; for (const ch of src) { if (ch === '"') q = !q; else if (!q && ch === '(') open++; else if (!q && ch === ')') open--; }
      if (open > 0) src += ')'.repeat(open);
      try { Fm.parse(src); } catch (e) { p.hidden = true; return; }
      const v = this.app.wb.preview(this.sid, src, this.r, this.c); p.hidden = false; p.classList.toggle('err', V.isErr(v));
      p.textContent = '= ' + (v instanceof V.Spark ? String(v) : V.isErr(v) ? v.code : typeof v === 'number' ? F.format(v, F.NF.num).replace(/\.00$/, '') : String(v));
    }

    /* ---------- pointing ---------- */
    caret() { const a = document.activeElement; const inp = a === this.el.fInput ? a : this.el.cInput; return inp.selectionStart ?? this.text.length; }
    canPointNow() { return this.active && this.text[0] === '=' && (!!this.pointing || Fm.canPoint(this.text, this.caret())); }
    refText(r1, c1, r2, c2) {
      const sh = this.app.wb.sheets[this.app.sid], pre = this.app.sid === this.sid ? null : sh.name;
      const ref = { sheet: pre, kind: r1 === r2 && c1 === c2 ? 'cell' : 'range', r1, c1, r2, c2, ar1: false, ac1: false, ar2: false, ac2: false }; return Fm.refToString(ref);
    }
    pointSet(r1, c1, r2, c2) {
      const t = this.text, st = this.pointing ? this.pointing.start : this.caret(), en = this.pointing ? this.pointing.end : st, ins = this.refText(Math.min(r1, r2), Math.min(c1, c2), Math.max(r1, r2), Math.max(c1, c2));
      this.pointing = { start: st, end: st + ins.length, ar: r1, ac: c1, fr: r2, fc: c2 };
      this.setText(t.slice(0, st) + ins + t.slice(en), st + ins.length); this.updateHints();
    }
    pointStart(r, c) { this.pointSet(r, c, r, c); }   // a still-active pointing is replaced, not duplicated
    pointDrag(r, c) { if (this.pointing) this.pointSet(this.pointing.ar, this.pointing.ac, r, c); }
    pointMove(dr, dc, extend) {
      const p = this.pointing; let ar, ac, fr, fc;
      if (!p) { ar = fr = this.r; ac = fc = this.c; } else ({ ar, ac, fr, fc } = p);
      fr = Math.max(0, fr + dr); fc = Math.max(0, fc + dc); if (!extend) { ar = fr; ac = fc; }
      if (!p) { const st = this.caret(); this.pointing = { start: st, end: st, ar, ac, fr, fc }; }
      this.pointSet(ar, ac, fr, fc); this.app.revealCell(fr, fc);
    }
    /** F4: cycle $ anchoring of the reference under the caret */
    cycleAbs() {
      const c = this.caret(), k = this.refs.find((x) => c >= x.s && c <= x.e); if (!k) return;
      const body = this.text.slice(k.s, k.e), m = /^(.*!)?(\$?)([A-Z]+)(\$?)(\d+)(?::(\$?)([A-Z]+)(\$?)(\d+))?$/i.exec(body); if (!m) return;
      const state = (m[2] ? 1 : 0) + (m[4] ? 2 : 0), next = { 0: 3, 3: 2, 2: 1, 1: 0 }[state];   // A1 > $A$1 > A$1 > $A1 > A1
      const mk = (col, row) => ((next & 1) ? '$' : '') + col + ((next & 2) ? '$' : '') + row;
      const out = (m[1] || '') + mk(m[3], m[5]) + (m[7] ? ':' + mk(m[7], m[9]) : '');
      this.setText(this.text.slice(0, k.s) + out + this.text.slice(k.e), k.s + out.length);
    }

    /* ---------- autocomplete + signature hint ---------- */
    updateHints() {
      if (!this.active) return; const t = this.text, caret = this.caret();
      if (t[0] !== '=') { this.hideAc(); this.el.hint.hidden = true; return; }
      const before = t.slice(0, caret), m = /([A-Za-z][A-Za-z0-9._]*)$/.exec(before);
      const inStr = (before.match(/"/g) || []).length % 2 === 1, prev = m ? before[m.index - 1] : '';
      if (m && !inStr && (!prev || /[=+\-*\/^&<>(,;\s]/.test(prev))) {
        const pre = m[1].toUpperCase(), list = Fn.names.filter((n) => n.startsWith(pre)).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).slice(0, 8);
        if (list.length && !(list.length === 1 && list[0] === pre && t[caret] === '(')) { this.acList = list; this.acIdx = Math.min(this.acIdx, list.length - 1); this.showAc(m.index); this.el.hint.hidden = true; return; }
      }
      this.hideAc(); this.showHint(before);
    }
    anchorBox() {
      const wrap = this.el.gridWrap.getBoundingClientRect(), viaBar = document.activeElement === this.el.fInput || parseInt(this.el.cEditor.style.left, 10) < -1000, base = (viaBar ? this.el.fWrap : this.el.cEditor).getBoundingClientRect();
      return { wrap, base, viaBar };
    }
    textW(s, mono = true) { mctx.font = mono ? `12.5px ${G.theme.mono}` : `13px ${G.theme.font}`; return mctx.measureText(s).width; }
    showAc(tokStart) {
      const ac = this.el.ac, { wrap, base, viaBar } = this.anchorBox();
      ac.innerHTML = this.acList.map((n, i) => `<li role="option" data-i="${i}" aria-selected="${i === this.acIdx}"><b>${esc(n)}</b><span>${esc(Fn.table[n].desc)}</span></li>`).join('');
      ac.hidden = false; const x = base.left - wrap.left + 10 + this.textW(this.text.slice(0, tokStart), true) - (viaBar ? this.el.fInput.scrollLeft : 0);
      ac.style.left = Math.max(6, Math.min(x, wrap.width - 300)) + 'px'; ac.style.top = base.bottom - wrap.top + 4 + 'px';
    }
    hideAc() { this.el.ac.hidden = true; this.acList = []; this.acIdx = 0; }
    acceptAc() {
      if (this.el.ac.hidden || !this.acList.length) return false;
      const caret = this.caret(), before = this.text.slice(0, caret), m = /([A-Za-z][A-Za-z0-9._]*)$/.exec(before), name = this.acList[this.acIdx];
      const after = this.text.slice(caret), ins = name + (after[0] === '(' ? '' : '(');
      this.setText(before.slice(0, m.index) + ins + after, m.index + name.length + 1); this.hideAc(); this.updateHints(); return true;
    }
    showHint(before) {
      const toks = Fm.tokenize(before.slice(1)).filter((k) => k.t !== 'ws'), stack = []; let pend = null;
      for (const k of toks) { if (k.t === 'func') pend = k.v; else if (k.t === 'lp') { stack.push({ name: pend, arg: 0 }); pend = null; } else if (k.t === 'comma' && stack.length) stack[stack.length - 1].arg++; else if (k.t === 'rp') stack.pop(); else pend = null; }
      let top = null; for (let i = stack.length - 1; i >= 0; i--) if (stack[i].name && Fn.table[stack[i].name]) { top = stack[i]; break; }
      const h = this.el.hint; if (!top) { h.hidden = true; return; }
      const def = Fn.table[top.name], inner = def.sig.slice(def.sig.indexOf('(') + 1, def.sig.lastIndexOf(')')), parts = inner ? inner.split(/,\s*/) : [];
      let idx = top.arg; if (parts.length && idx >= parts.length) idx = /\.\.\./.test(parts[parts.length - 1]) ? parts.length - 1 : -1;
      const body = parts.map((p, i) => (i === idx ? `<b>${esc(p)}</b>` : esc(p))).join(', ');
      h.innerHTML = `${esc(top.name)}(${body})<em>${esc(def.desc)}</em>`; h.hidden = false;
      const { wrap, base } = this.anchorBox(); h.style.left = Math.max(6, base.left - wrap.left) + 'px'; h.style.top = Math.max(2, base.bottom - wrap.top + 6) + 'px';
    }

    /* ---------- keys ---------- */
    onKey(e, inp) {
      if (!this.active) return; const k = e.key, mod = e.ctrlKey || e.metaKey;
      const acOpen = !this.el.ac.hidden && this.acList.length;
      if (acOpen && (k === 'ArrowDown' || k === 'ArrowUp')) { e.preventDefault(); this.acIdx = (this.acIdx + (k === 'ArrowDown' ? 1 : -1) + this.acList.length) % this.acList.length; [...this.el.ac.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === this.acIdx))); return; }
      if (acOpen && (k === 'Tab' || k === 'Enter')) { e.preventDefault(); this.acceptAc(); return; }
      if (k === 'Escape') { e.preventDefault(); if (acOpen) this.hideAc(); else this.cancel(); return; }
      if (k === 'Enter') { e.preventDefault(); this.commit(e.shiftKey ? 'up' : 'down'); return; }
      if (k === 'Tab') { e.preventDefault(); this.commit(e.shiftKey ? 'left' : 'right'); return; }
      if (k === 'F4') { e.preventDefault(); this.cycleAbs(); return; }
      if (k === 'F2') { e.preventDefault(); this.mode = 'edit'; return; }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k) && !mod) {
        const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[k];
        if (this.canPointNow()) { e.preventDefault(); this.pointMove(d[0], d[1], e.shiftKey); return; }
        if (this.mode === 'enter' && inp === this.el.cInput && !e.shiftKey) { e.preventDefault(); this.commit(k.slice(5).toLowerCase()); }
      }
    }
  }
  G.Editor = Editor;
})(window);
