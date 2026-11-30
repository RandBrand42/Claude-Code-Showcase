/* CHRONICLE - terminal.js : the terminal widget. History, tab completion, ANSI colour, clickable object ids, typed-in commands for the tutorials. */
(function (root, factory) { root.Chron = root.Chron || {}; root.Chron.terminal = factory(root.Chron); })(typeof window !== 'undefined' ? window : globalThis, function (Ch) {
  'use strict';
  const CODES = { 30: 'c-black', 31: 'c-red', 32: 'c-green', 33: 'c-yellow', 34: 'c-blue', 35: 'c-magenta', 36: 'c-cyan', 37: 'c-white' };
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

  /** ANSI colour codes -> HTML; also turns object ids into clickable spans */
  function ansiToHtml(text, linkify) {
    let out = '', cls = [], open = false; const re = /\x1b\[([0-9;]*)m/g; let last = 0, m;
    const chunk = (s) => (linkify ? linkify(esc(s)) : esc(s));
    const flush = (s) => { if (!s) return; out += open || cls.length ? `<span class="${cls.join(' ')}">${chunk(s)}</span>` : chunk(s); };
    while ((m = re.exec(text))) {
      flush(text.slice(last, m.index)); last = re.lastIndex;
      for (const code of (m[1] || '0').split(';').map(Number)) { if (code === 0) cls = []; else if (code === 1) { if (!cls.includes('bold')) cls.push('bold'); } else if (code === 2) cls.push('dimc'); else if (CODES[code]) cls = cls.filter((c) => !c.startsWith('c-')).concat(CODES[code]); }
    }
    flush(text.slice(last)); return out;
  }

  class Terminal {
    constructor(o) {
      this.out = o.out; this.input = o.input; this.promptEl = o.prompt; this.scroller = o.scroller; this.shell = o.shell; this.onRun = o.onRun; this.onHash = o.onHash; this.getRepo = o.getRepo; this.getBranch = o.getBranch;
      this.hist = []; this.hi = 0; this.tabState = null; this.busy = false;
      try { this.hist = JSON.parse(localStorage.getItem('chronicle.hist') || '[]').slice(-120); } catch (e) { this.hist = []; }
      this.hi = this.hist.length;
      o.form.addEventListener('submit', (e) => { e.preventDefault(); const v = this.input.value; this.input.value = ''; this.exec(v); });
      this.input.addEventListener('keydown', (e) => this.key(e));
      this.scroller.addEventListener('mouseup', () => { if (!String(getSelection())) this.input.focus({ preventScroll: true }); });
      this.out.addEventListener('click', (e) => { const h = e.target.closest('[data-hash]'); if (h && this.onHash) this.onHash(h.dataset.hash); });
      this.updatePrompt();
    }
    updatePrompt() { const b = this.getBranch(); this.promptEl.innerHTML = `<span class="p1">you@tally</span><span class="p4">:</span><span class="p2">~/project</span> <span class="p3">${b ? '(' + esc(b) + ')' : '(detached)'}</span> <span class="p4">$</span>`; }
    linkify(html) {
      const repo = this.getRepo(); let n = 0;
      return html.replace(/\b[0-9a-f]{7,40}\b/g, (tok) => { if (n > 400 || !/[a-f]/.test(tok) || !/[0-9]/.test(tok)) return tok; n++; let ok = false; try { ok = repo.odb.prefix(tok).length === 1 || repo.virtualCommits.has(tok); } catch (e) { ok = false; } return ok ? `<span class="h" data-hash="${tok}">${tok}</span>` : tok; });
    }
    line(html, cls) { const d = document.createElement('span'); d.className = 'ln' + (cls ? ' ' + cls : ''); d.innerHTML = html; this.out.appendChild(d); while (this.out.childNodes.length > 700) this.out.removeChild(this.out.firstChild); this.scroll(); return d; }
    print(text, cls) { if (text === '') return; const body = text.endsWith('\n') ? text.slice(0, -1) : text; this.line(ansiToHtml(body, cls === 'err' ? null : (h) => this.linkify(h)), cls); }
    note(text) { this.line(esc(text), 'note'); }
    scroll() { this.scroller.scrollTop = this.scroller.scrollHeight; }
    clear() { this.out.innerHTML = ''; }
    echo(line) { this.line(`<span class="cmd">${this.promptEl.innerHTML} ${esc(line)}</span>`); }
    exec(line) {
      line = line.trim(); this.tabState = null; if (!line) { this.echo(''); return null; }
      this.echo(line); if (this.hist[this.hist.length - 1] !== line) { this.hist.push(line); try { localStorage.setItem('chronicle.hist', JSON.stringify(this.hist.slice(-120))); } catch (e) { /* ignore */ } } this.hi = this.hist.length;
      let res; try { res = this.shell.run(line); } catch (e) { res = { out: '', err: 'internal error: ' + e.message + '\n', code: 1 }; }
      if (res.out) this.print(res.out); if (res.err) this.print(res.err, 'err');
      this.updatePrompt(); if (this.onRun) this.onRun(res, line); return res;
    }
    key(e) {
      const inp = this.input;
      if (e.key === 'ArrowUp') { e.preventDefault(); if (this.hi > 0) { this.hi--; inp.value = this.hist[this.hi]; } }
      else if (e.key === 'ArrowDown') { e.preventDefault(); if (this.hi < this.hist.length) { this.hi++; inp.value = this.hist[this.hi] || ''; } }
      else if (e.key === 'Tab') { e.preventDefault(); this.complete(); }
      else if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); this.clear(); }
      else if (e.key === 'c' && e.ctrlKey && !String(getSelection())) { e.preventDefault(); if (inp.value) this.line(`<span class="cmd">${this.promptEl.innerHTML} ${esc(inp.value)}^C</span>`); inp.value = ''; }
      else if (e.key === 'u' && e.ctrlKey) { e.preventDefault(); inp.value = inp.value.slice(inp.selectionStart); }
      else if (e.key === 'a' && e.ctrlKey) { e.preventDefault(); inp.setSelectionRange(0, 0); }
      else if (e.key === 'e' && e.ctrlKey) { e.preventDefault(); inp.setSelectionRange(inp.value.length, inp.value.length); }
      else if (e.key !== 'Shift') this.tabState = null;
    }
    complete() {
      const inp = this.input, before = inp.value.slice(0, inp.selectionStart), after = inp.value.slice(inp.selectionStart);
      const c = this.shell.complete(before); if (!c.candidates.length) return;
      if (c.candidates.length === 1) { const add = c.candidates[0]; inp.value = c.head + add + (add.endsWith('/') || add.endsWith('=') ? '' : ' ') + after; const p = (c.head + add).length + (add.endsWith('/') || add.endsWith('=') ? 0 : 1); inp.setSelectionRange(p, p); return; }
      let pre = c.candidates[0]; for (const x of c.candidates) { let i = 0; while (i < pre.length && i < x.length && pre[i] === x[i]) i++; pre = pre.slice(0, i); }
      if (pre.length > c.word.length) { inp.value = c.head + pre + after; inp.setSelectionRange((c.head + pre).length, (c.head + pre).length); }
      else if (this.tabState === before) { this.line(`<span class="cands">${esc(c.candidates.join('  '))}</span>`); }
      this.tabState = before;
    }
    /** type a command into the prompt like a person would, then run it */
    async typeAndRun(line, speed) {
      if (this.busy) return null; this.busy = true; const inp = this.input; inp.value = ''; inp.focus({ preventScroll: true });
      const delay = speed === undefined ? 14 : speed;
      if (delay) for (const ch of line) { inp.value += ch; await new Promise((r) => setTimeout(r, delay)); }
      else inp.value = line;
      await new Promise((r) => setTimeout(r, delay ? 160 : 0)); inp.value = ''; this.busy = false; return this.exec(line);
    }
  }
  return { Terminal, ansiToHtml };
});
