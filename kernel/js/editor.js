/* KERNEL - editor.js : a small code editor. A transparent <textarea> sits exactly over a highlighted <pre> (so typing, selection, undo and IME stay native);
 * a sticky gutter shows line numbers and breakpoints; absolutely positioned bands mark the execution line and errors; squiggles come from highlight.js. */
(function () {
  'use strict';
  const K = window.Kernel;

  class Editor {
    constructor(host, opts) {
      this.host = host; this.opts = opts || {};
      this.diags = []; this.bps = new Set(); this.tokens = []; this.lines = 1; this.exec = null; this.frame = null; this.errLine = 0;
      host.classList.add('ed');
      host.innerHTML =
        '<div class="ed-scroll" tabindex="-1"><div class="ed-gutter" aria-hidden="true"></div>' +
        '<div class="ed-text"><div class="ed-band exec" hidden></div><div class="ed-band frame" hidden></div><div class="ed-band err" hidden></div>' +
        '<pre class="ed-hl" aria-hidden="true"></pre><div class="ed-tok" hidden></div>' +
        '<textarea class="ed-ta" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" wrap="off" aria-label="Kern source code"></textarea></div></div>' +
        '<div class="ed-tip" role="tooltip" hidden></div>';
      this.scroll = host.querySelector('.ed-scroll'); this.gutter = host.querySelector('.ed-gutter'); this.text = host.querySelector('.ed-text');
      this.pre = host.querySelector('.ed-hl'); this.ta = host.querySelector('.ed-ta'); this.tip = host.querySelector('.ed-tip'); this.tok = host.querySelector('.ed-tok');
      this.bandExec = host.querySelector('.band.exec, .ed-band.exec'); this.bandFrame = host.querySelector('.ed-band.frame'); this.bandErr = host.querySelector('.ed-band.err');
      this.measure();
      this.ta.addEventListener('input', () => this.changed(true));
      this.ta.addEventListener('keydown', (e) => this.keydown(e));
      this.ta.addEventListener('scroll', () => { this.ta.scrollTop = 0; this.ta.scrollLeft = 0; });
      this.ta.addEventListener('mousemove', (e) => this.hover(e));
      this.ta.addEventListener('mouseleave', () => { this.tip.hidden = true; });
      this.ta.addEventListener('keyup', () => this.opts.onCaret && this.opts.onCaret(this.caretLine()));
      this.ta.addEventListener('click', () => this.opts.onCaret && this.opts.onCaret(this.caretLine()));
      this.gutter.addEventListener('mousedown', (e) => {
        const row = e.target.closest('.gl'); if (!row) return;
        e.preventDefault(); this.toggleBreakpoint(+row.dataset.n);
      });
      if (window.ResizeObserver) new ResizeObserver(() => { this.measure(); this.layout(); }).observe(host);
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { this.measure(); this.layout(); });
    }

    measure() {
      const probe = document.createElement('span'); probe.textContent = 'M'.repeat(40); probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;font:inherit';
      this.pre.appendChild(probe); const w = probe.getBoundingClientRect().width / 40; probe.remove();
      this.cw = w || 8; this.lh = parseFloat(getComputedStyle(this.pre).lineHeight) || 21;
      this.pad = parseFloat(getComputedStyle(this.pre).paddingTop) || 12; this.padX = parseFloat(getComputedStyle(this.pre).paddingLeft) || 14;
    }

    get value() { return this.ta.value; }
    setValue(v) { this.ta.value = v; this.changed(false); this.scroll.scrollTop = 0; this.scroll.scrollLeft = 0; }
    focus() { this.ta.focus(); }
    hasFocus() { return document.activeElement === this.ta; }
    setReadonly(b) { this.ta.readOnly = !!b; }
    caretLine() { return this.ta.value.slice(0, this.ta.selectionStart).split('\n').length; }

    changed(user) {
      this.render();
      if (user && this.opts.onChange) this.opts.onChange(this.ta.value);
    }
    render() {
      const src = this.ta.value, h = K.highlight(src, this.diags);
      this.pre.innerHTML = h.html; this.tokens = h.tokens;
      const n = src.split('\n').length;
      if (n !== this.lines || !this.gutter.firstChild) { this.lines = n; this.buildGutter(); }
      this.layout();
      this.paintBands();
    }
    layout() {
      const src = this.ta.value; let max = 0;
      for (const l of src.split('\n')) if (l.length > max) max = l.length;
      const w = Math.max(this.scroll.clientWidth - 52, (max + 6) * this.cw + this.padX * 2);
      const hgt = Math.max(this.scroll.clientHeight, this.lines * this.lh + this.pad * 2 + 40);
      this.text.style.width = w + 'px'; this.text.style.height = hgt + 'px';
      this.gutter.style.height = hgt + 'px';
    }
    buildGutter() {
      let html = '';
      for (let i = 1; i <= this.lines; i++) html += '<div class="gl' + (this.bps.has(i) ? ' bp' : '') + '" data-n="' + i + '"><i></i><span>' + i + '</span></div>';
      this.gutter.innerHTML = html;
      this.markGutter();
    }
    markGutter() {
      const rows = this.gutter.children, errLines = new Set(this.diags.map((d) => d.line));
      for (let i = 0; i < rows.length; i++) {
        const n = i + 1, r = rows[i];
        r.classList.toggle('bp', this.bps.has(n)); r.classList.toggle('bad', errLines.has(n));
        r.classList.toggle('now', !!this.exec && this.exec.line === n);
      }
    }

    setDiagnostics(list) { this.diags = list || []; this.render(); }
    setBreakpoints(set) { this.bps = set; this.markGutter(); }
    toggleBreakpoint(n) {
      if (this.bps.has(n)) this.bps.delete(n); else this.bps.add(n);
      this.markGutter(); if (this.opts.onBreakpoints) this.opts.onBreakpoints(this.bps);
    }
    /** exec: {line, col, kind:'now'|'error'|'lib'} or null; frame: {line} for a selected non-top stack frame. */
    setExec(exec, frame, errLine) { this.exec = exec; this.frame = frame || null; this.errLine = errLine || 0; this.paintBands(); this.markGutter(); }
    paintBands() {
      const place = (el, line) => { if (!line || line < 1 || line > this.lines) { el.hidden = true; return false; } el.hidden = false; el.style.top = (this.pad + (line - 1) * this.lh) + 'px'; el.style.height = this.lh + 'px'; return true; };
      const e = this.exec;
      this.bandExec.hidden = true;
      if (e && e.kind !== 'lib' && place(this.bandExec, e.line)) this.bandExec.className = 'ed-band exec' + (e.kind === 'error' ? ' bad' : '');
      place(this.bandFrame, this.frame && (!e || e.line !== this.frame.line) ? this.frame.line : 0);
      place(this.bandErr, this.errLine && (!e || e.line !== this.errLine) ? this.errLine : 0);
      if (e && e.kind !== 'lib' && e.line >= 1 && e.line <= this.lines) {
        const len = K.tokenAt(this.tokens, e.line, e.col);
        this.tok.hidden = false; this.tok.className = 'ed-tok' + (e.kind === 'error' ? ' bad' : '');
        this.tok.style.cssText = 'top:' + (this.pad + (e.line - 1) * this.lh + 2) + 'px;left:' + (this.padX + (e.col - 1) * this.cw - 2) + 'px;width:' + (len * this.cw + 4) + 'px;height:' + (this.lh - 4) + 'px';
      } else this.tok.hidden = true;
    }
    revealLine(line) {
      if (!line) return;
      const top = this.pad + (line - 1) * this.lh, sc = this.scroll, vh = sc.clientHeight;
      if (top < sc.scrollTop + this.lh) sc.scrollTop = Math.max(0, top - vh * 0.3);
      else if (top + this.lh * 2 > sc.scrollTop + vh) sc.scrollTop = top - vh * 0.6;
    }

    // ---- editing helpers (execCommand keeps the native undo stack intact)
    insert(text) { this.ta.focus(); if (!document.execCommand('insertText', false, text)) { const s = this.ta.selectionStart; this.ta.setRangeText(text, s, this.ta.selectionEnd, 'end'); this.changed(true); } }
    keydown(e) {
      const ta = this.ta;
      if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        const v = ta.value, s = ta.selectionStart, en = ta.selectionEnd;
        if (s === en && !e.shiftKey) return this.insert('  ');
        const a = v.lastIndexOf('\n', s - 1) + 1, b = en, block = v.slice(a, b), lines = block.split('\n');
        const out = e.shiftKey ? lines.map((l) => l.replace(/^ {1,2}/, '')) : lines.map((l) => '  ' + l);
        ta.setSelectionRange(a, b); this.insert(out.join('\n'));
        ta.setSelectionRange(a, a + out.join('\n').length);
        return;
      }
      if (e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        const v = ta.value, s = ta.selectionStart, ls = v.lastIndexOf('\n', s - 1) + 1, line = v.slice(ls, s);
        const indent = /^\s*/.exec(line)[0], opens = /[{(\[]\s*$/.test(line), nextCloses = /^\s*[})\]]/.test(v.slice(s, s + 2));
        e.preventDefault();
        if (opens && nextCloses) { this.insert('\n' + indent + '  \n' + indent); ta.setSelectionRange(s + indent.length + 3, s + indent.length + 3); }
        else this.insert('\n' + indent + (opens ? '  ' : ''));
        this.revealCaret(); return;
      }
      if (e.key === '/' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        const v = ta.value, s = ta.selectionStart, en = ta.selectionEnd, a = v.lastIndexOf('\n', s - 1) + 1, lines = v.slice(a, en).split('\n');
        const all = lines.every((l) => /^\s*\/\//.test(l) || !l.trim());
        const out = lines.map((l) => (all ? l.replace(/^(\s*)\/\/ ?/, '$1') : l.replace(/^(\s*)/, '$1// '))).join('\n');
        ta.setSelectionRange(a, en); this.insert(out); ta.setSelectionRange(a, a + out.length);
      }
    }
    revealCaret() {
      const line = this.caretLine(), top = this.pad + (line - 1) * this.lh, sc = this.scroll;
      if (top < sc.scrollTop) sc.scrollTop = top - this.lh; else if (top + this.lh * 2 > sc.scrollTop + sc.clientHeight) sc.scrollTop = top + this.lh * 2 - sc.clientHeight;
    }

    // ---- diagnostic tooltips
    hover(e) {
      if (!this.diags.length) { this.tip.hidden = true; return; }
      const r = this.text.getBoundingClientRect();
      const line = Math.floor((e.clientY - r.top - this.pad) / this.lh) + 1, col = Math.floor((e.clientX - r.left - this.padX) / this.cw) + 1;
      const d = this.diags.find((x) => x.line === line && col >= x.col && col < x.col + Math.max(1, x.len || 1) + 0.5);
      if (!d) { this.tip.hidden = true; return; }
      this.tip.hidden = false; this.tip.className = 'ed-tip' + (d.kind === 'runtime' ? ' rt' : '');
      this.tip.textContent = d.message;
      const hr = this.host.getBoundingClientRect();
      this.tip.style.left = Math.min(Math.max(8, e.clientX - hr.left + 12), Math.max(8, hr.width - 280)) + 'px';
      this.tip.style.top = (e.clientY - hr.top + 18) + 'px';
    }
  }

  window.Kernel.Editor = Editor;
})();
