/* TABULA - ui-editor.js : a SQL editor made of a transparent <textarea> over a highlighted <pre>, with a line-number gutter, error underline,
 * auto-indent, Tab indentation and the run / explain / save shortcuts. The tokenizer is the engine's own lenient lexer. */
(function () {
  'use strict';
  const T = window.Tabula, L = T.lexer, V = T.values;
  const FUNCS = new Set(Object.keys(V.FUNCS)); V.AGGS.forEach((x) => FUNCS.add(x)); V.WINDOWS.forEach((x) => FUNCS.add(x));
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  function highlight(src, markOffset) {
    const toks = L.tokenize(src, { lenient: true, trivia: true }); let out = '', pos = 0, marked = false;
    const wrap = (cls, text, tok) => {
      let h = esc(text);
      if (markOffset !== null && !marked && tok && markOffset >= tok.pos && markOffset < tok.end) { marked = true; h = `<span class="err">${h}</span>`; }
      return cls ? `<span class="${cls}">${h}</span>` : h;
    };
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i]; if (t.t === 'eof') break;
      if (t.pos > pos) out += esc(src.slice(pos, t.pos));
      const text = src.slice(t.pos, t.end); let cls = '';
      switch (t.t) {
        case 'kw': cls = 'k'; break;
        case 'id': cls = (toks[i + 1] && toks[i + 1].t === 'op' && toks[i + 1].v === '(' && FUNCS.has(t.v)) ? 'f' : (t.quoted ? 'q' : ''); break;
        case 'num': cls = 'n'; break; case 'str': cls = 's'; break; case 'comment': cls = 'c'; break; case 'op': cls = 'o'; break; case 'err': cls = 'err'; break;
      }
      out += (t.t === 'err') ? `<span class="err">${esc(text)}</span>` : wrap(cls, text, t); pos = t.end;
    }
    if (pos < src.length) out += esc(src.slice(pos));
    if (markOffset !== null && !marked) out += '<span class="err"> </span>';
    return out + '\n';
  }
  const offsetOf = (src, line, col) => { let off = 0; for (let l = 1; l < line; l++) { const i = src.indexOf('\n', off); if (i < 0) return src.length; off = i + 1; } return Math.min(src.length, off + col - 1); };

  class Editor {
    constructor(o) {
      this.ta = o.ta; this.hl = o.hl; this.gutter = o.gutter; this.cb = o; this.mark = null; this.gutterInner = document.createElement('div'); this.gutter.appendChild(this.gutterInner);
      const upd = () => this.refresh();
      this.ta.addEventListener('input', () => { this.mark = null; upd(); if (o.onChange) o.onChange(); });
      this.ta.addEventListener('scroll', () => { this.hl.scrollTop = this.ta.scrollTop; this.hl.scrollLeft = this.ta.scrollLeft; this.gutterInner.style.transform = `translateY(${-this.ta.scrollTop}px)`; });
      this.ta.addEventListener('keyup', () => this.curLine()); this.ta.addEventListener('click', () => this.curLine());
      this.ta.addEventListener('keydown', (e) => this.key(e));
      this.refresh();
    }
    get value() { return this.ta.value; } set value(v) { this.ta.value = v; this.mark = null; this.refresh(); this.ta.scrollTop = 0; }
    /** the selected text, or '' (the offset of the selection start is kept for error positions) */
    selection() { const s = this.ta.selectionStart, e = this.ta.selectionEnd; return e > s ? { text: this.ta.value.slice(s, e), start: s } : null; }
    setMark(line, col, base) { // base: offset in the editor where the executed text began
      const src = this.ta.value; let off = offsetOf(src.slice(base || 0), line, col) + (base || 0); this.mark = off; this.refresh();
    }
    clearMark() { if (this.mark !== null) { this.mark = null; this.refresh(); } }
    refresh() {
      const src = this.ta.value; this.hl.innerHTML = highlight(src, this.mark);
      const n = src.split('\n').length; if (this.n !== n) { this.n = n; let h = ''; for (let i = 1; i <= n; i++) h += `<div>${i}</div>`; this.gutterInner.innerHTML = h; }
      this.curLine();
    }
    curLine() { const ln = this.ta.value.slice(0, this.ta.selectionStart).split('\n').length; if (this.cl === ln) return; this.cl = ln; const g = this.gutterInner.children; for (let i = 0; i < g.length; i++) g[i].classList.toggle('cur', i === ln - 1); }
    insert(text) { const ta = this.ta, s = ta.selectionStart, e = ta.selectionEnd; ta.setRangeText(text, s, e, 'end'); ta.dispatchEvent(new Event('input')); }
    key(e) {
      const mod = e.ctrlKey || e.metaKey, ta = this.ta;
      if (mod && e.key === 'Enter') { e.preventDefault(); e.shiftKey ? this.cb.onAnalyze() : this.cb.onRun(); return; }
      if (mod && (e.key === 'e' || e.key === 'E')) { e.preventDefault(); this.cb.onExplain(); return; }
      if (mod && (e.key === 's' || e.key === 'S')) { e.preventDefault(); this.cb.onSave(); return; }
      if (e.key === 'Tab') {
        e.preventDefault(); const s = ta.selectionStart, en = ta.selectionEnd, v = ta.value;
        if (s !== en && v.slice(s, en).includes('\n')) { // indent / outdent whole lines
          const ls = v.lastIndexOf('\n', s - 1) + 1; const block = v.slice(ls, en); const out = e.shiftKey ? block.replace(/^( {1,2}|\t)/gm, '') : block.replace(/^/gm, '  ');
          ta.setRangeText(out, ls, en, 'select'); ta.dispatchEvent(new Event('input')); return;
        }
        this.insert('  '); return;
      }
      if (e.key === 'Enter' && !mod && !e.shiftKey) {
        const s = ta.selectionStart, v = ta.value, ls = v.lastIndexOf('\n', s - 1) + 1; const m = /^[ \t]*/.exec(v.slice(ls, s))[0];
        e.preventDefault(); this.insert('\n' + m);
      }
    }
  }
  window.Tabula.Editor = Editor; window.Tabula.highlight = highlight;
})();
