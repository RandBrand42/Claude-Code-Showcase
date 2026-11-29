/* KERNEL - highlight.js : syntax highlighting driven by the real lexer (so it can never disagree with the language), plus diagnostic ranges.
 * highlight(src, diagnostics) -> { html, tokens }.  Template strings are split so the `${ ... }` expressions are coloured as code. */
(function (root, factory) {
  const api = factory(root.Kernel.lexer, root.Kernel.builtins);
  root.Kernel.highlight = api.highlight; root.Kernel.tokenAt = api.tokenAt;
})(window, function (lexer, builtins) {
  'use strict';
  const BUILTIN = new Set([].concat(builtins.NATIVE_NAMES, builtins.CONST_NAMES, ['map', 'filter', 'reduce', 'forEach', 'find', 'findIndex', 'some', 'every', 'sum', 'sort']));
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  /** Flat list of {s, e, c} segments (absolute offsets) describing every classified token, templates included. */
  function segments(src, from, to, startLine, startCol, out, flat) {
    const lx = lexer.tokenize(src, { from, to, line: startLine, col: startCol, trivia: true });
    const toks = lx.tokens;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.t === 'eof') break;
      flat.push(t);
      switch (t.t) {
        case 'comment': out.push({ s: t.pos, e: t.end, c: 'cm' }); break;
        case 'num': out.push({ s: t.pos, e: t.end, c: 'nu' }); break;
        case 'str': out.push({ s: t.pos, e: t.end, c: 'st' }); break;
        case 'kw': out.push({ s: t.pos, e: t.end, c: t.v === 'true' || t.v === 'false' || t.v === 'null' ? 'lit' : t.v === 'this' || t.v === 'super' ? 'self' : 'kw' }); break;
        case 'id': {
          const prev = toks[i - 1], next = toks[i + 1];
          let c = 'id';
          if (prev && prev.t === 'kw' && (prev.v === 'function' || prev.v === 'class')) c = 'def';
          else if (next && next.t === 'op' && next.v === '(') c = BUILTIN.has(t.v) ? 'bi' : 'fn';
          else if (BUILTIN.has(t.v)) c = 'bi';
          else if (prev && prev.t === 'op' && prev.v === '.') c = 'prop';
          out.push({ s: t.pos, e: t.end, c }); break;
        }
        case 'op': out.push({ s: t.pos, e: t.end, c: /^[()[\]{},;.]$/.test(t.v) ? 'pn' : 'op' }); break;
        case 'tpl': {
          let at = t.pos;
          for (const p of t.parts) {
            if (!p.e) continue;
            out.push({ s: at, e: p.start - 2, c: 'st' }); out.push({ s: p.start - 2, e: p.start, c: 'tp' });
            segments(src, p.start, p.end, p.line, p.col, out, flat);
            out.push({ s: p.end, e: Math.min(p.end + 1, t.end), c: 'tp' }); at = p.end + 1;
          }
          out.push({ s: at, e: t.end, c: 'st' }); break;
        }
        default:
      }
    }
  }

  function lineStarts(src) { const a = [0]; for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) a.push(i + 1); return a; }

  /** diagnostics: [{line, col, len, kind}] -> html with squiggles. */
  function highlight(src, diagnostics) {
    const segs = [], flat = [];
    segments(src, 0, src.length, 1, 1, segs, flat);
    segs.sort((a, b) => a.s - b.s);
    // error ranges in absolute offsets
    const ls = lineStarts(src), ranges = [];
    for (const d of diagnostics || []) {
      if (d.line < 1 || d.line > ls.length) continue;
      const s = ls[d.line - 1] + d.col - 1; let e = s + Math.max(1, d.len || 1);
      if (e > src.length) e = src.length;
      if (s >= e) { ranges.push({ s: Math.max(0, Math.min(s, src.length - 1)), e: Math.max(1, Math.min(src.length, s + 1)), k: d.kind || 'err' }); continue; }
      ranges.push({ s, e, k: d.kind === 'runtime' ? 'rt' : 'err' });
    }
    // cut points
    const cuts = new Set([0, src.length]);
    for (const g of segs) { cuts.add(g.s); cuts.add(g.e); }
    for (const r of ranges) { cuts.add(r.s); cuts.add(r.e); }
    const pts = [...cuts].filter((x) => x >= 0 && x <= src.length).sort((a, b) => a - b);
    let html = '', si = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (a === b) continue;
      while (si < segs.length && segs[si].e <= a) si++;
      let cls = '';
      for (let k = si; k < segs.length && segs[k].s <= a; k++) if (segs[k].s <= a && segs[k].e >= b) cls = segs[k].c;
      let bad = '';
      for (const r of ranges) if (r.s <= a && r.e >= b) bad = r.k;
      const text = esc(src.slice(a, b));
      const c = (cls ? cls + ' ' : '') + (bad ? 'sq-' + bad : '');
      html += c ? '<span class="' + c.trim() + '">' + text + '</span>' : text;
    }
    // a trailing newline needs a visible last line in the <pre>
    return { html: html + (src.endsWith('\n') ? ' ' : ''), tokens: flat };
  }

  /** Token starting at (line, col) -> its length in characters (for execution-pointer outlines), or 1. */
  function tokenAt(tokens, line, col) {
    for (const t of tokens) if (t.line === line && t.col === col) return Math.max(1, t.end - t.pos);
    return 1;
  }

  return { highlight, tokenAt };
});
