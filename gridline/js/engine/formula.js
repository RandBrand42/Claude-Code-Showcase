/* GRIDLINE - formula.js : tokenizer, Pratt parser and reference shifter for spreadsheet formulas. Pure; runs in the page and under node.
 *
 * tokenize(src)  -> [{t, s, e, v, ref?}]   lenient (the UI uses it to colour references while you type)
 * parse(src)     -> {ast, refs}            throws ParseError on bad syntax
 * shift(src, dr, dc) -> string             moves every relative reference (copy/paste, fill); references pushed off the sheet become #REF!
 *
 * AST nodes: num str bool err empty | ref {ref} | name | un {op,x} | pct {x} | bin {op,a,b} | call {name,args}
 * Binding powers follow Excel: comparison < & < + - < * / < ^ < % < unary minus, so -2^2 = 4 and -50% = -0.5.
 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./refs.js') : root.Gridline.refs);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Gridline = root.Gridline || {}; root.Gridline.formula = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (R) {
  'use strict';

  class ParseError extends Error { constructor(msg, pos) { super(msg); this.pos = pos; } }

  const ERR_RE = /^#(?:DIV\/0!|REF!|NAME\?|VALUE!|N\/A|CIRC!|NUM!|NULL!)/i;
  const IDENT = /[A-Za-z0-9_.]/;

  /** scan one cell / range / whole-column / whole-row reference (with optional Sheet! prefix) starting at i */
  function scanRef(src, i) {
    let sheet = null, p = i;
    if (src[p] === "'") {
      let q = p + 1, name = '';
      for (; q < src.length; q++) { if (src[q] === "'") { if (src[q + 1] === "'") { name += "'"; q++; continue; } break; } name += src[q]; }
      if (src[q] !== "'" || src[q + 1] !== '!') return null;
      sheet = name; p = q + 2;
    } else {
      const m = /^([A-Za-z_][A-Za-z0-9_.]*)!/.exec(src.slice(p, p + 80));
      if (m) { sheet = m[1]; p += m[0].length; }
    }
    const part = (from) => {
      const s = src.slice(from, from + 24);
      let m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})/.exec(s);
      if (m && !IDENT.test(s[m[0].length] || ' ') && s[m[0].length] !== '(') {
        const c = R.colIndex(m[2]), r = +m[4] - 1;
        if (c >= 0 && r >= 0 && r < R.MAXROW) return { len: m[0].length, k: 'cell', c, r, ac: !!m[1], ar: !!m[3] };
        return null;
      }
      m = /^(\$?)([A-Za-z]{1,3})(?![A-Za-z0-9_.(])/.exec(s);
      if (m && R.colIndex(m[2]) >= 0) return { len: m[0].length, k: 'col', c: R.colIndex(m[2]), ac: !!m[1] };
      m = /^(\$?)(\d{1,7})(?![A-Za-z0-9_.(])/.exec(s);
      if (m && +m[2] >= 1 && +m[2] <= R.MAXROW) return { len: m[0].length, k: 'row', r: +m[2] - 1, ar: !!m[1] };
      return null;
    };
    const a = part(p); if (!a) return null;
    if (src[p + a.len] !== ':') {
      if (a.k !== 'cell') return null;
      return { end: p + a.len, ref: { sheet, kind: 'cell', r1: a.r, c1: a.c, r2: a.r, c2: a.c, ar1: a.ar, ac1: a.ac, ar2: a.ar, ac2: a.ac } };
    }
    const b = part(p + a.len + 1); if (!b || b.k !== a.k) return null;
    const end = p + a.len + 1 + b.len;
    if (a.k === 'cell') return { end, ref: { sheet, kind: 'range', r1: a.r, c1: a.c, r2: b.r, c2: b.c, ar1: a.ar, ac1: a.ac, ar2: b.ar, ac2: b.ac } };
    if (a.k === 'col') return { end, ref: { sheet, kind: 'col', r1: 0, c1: a.c, r2: R.MAXROW - 1, c2: b.c, ar1: true, ac1: a.ac, ar2: true, ac2: b.ac } };
    return { end, ref: { sheet, kind: 'row', r1: a.r, c1: 0, r2: b.r, c2: R.MAXCOL - 1, ar1: a.ar, ac1: true, ar2: b.ar, ac2: true } };
  }

  function tokenize(src) {
    const out = []; let i = 0; const n = src.length;
    const push = (t, s, e, v, ref) => out.push({ t, s, e, v, ref });
    while (i < n) {
      const ch = src[i];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { let j = i; while (j < n && /\s/.test(src[j])) j++; push('ws', i, j); i = j; continue; }
      if (ch === '"') {
        let j = i + 1, s = '';
        for (; j < n; j++) { if (src[j] === '"') { if (src[j + 1] === '"') { s += '"'; j++; continue; } break; } s += src[j]; }
        if (j >= n) { push('bad', i, n, 'Unterminated string'); i = n; } else { push('str', i, j + 1, s); i = j + 1; }
        continue;
      }
      if (ch === '#') { const m = ERR_RE.exec(src.slice(i, i + 8)); if (m) { push('err', i, i + m[0].length, m[0].toUpperCase()); i += m[0].length; continue; } }
      if (ch === "'" || /[A-Za-z_$0-9]/.test(ch)) {
        const r = scanRef(src, i);
        if (r) { push('ref', i, r.end, null, r.ref); i = r.end; continue; }
      }
      if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
        const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(src.slice(i)); push('num', i, i + m[0].length, parseFloat(m[0])); i += m[0].length; continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        let j = i; while (j < n && IDENT.test(src[j])) j++;
        const word = src.slice(i, j);
        if (src[j] === '(') push('func', i, j, word.toUpperCase());
        else if (/^(true|false)$/i.test(word)) push('bool', i, j, word.toLowerCase() === 'true');
        else push('name', i, j, word);
        i = j; continue;
      }
      const two = src.substr(i, 2);
      if (two === '<>' || two === '<=' || two === '>=') { push('op', i, i + 2, two); i += 2; continue; }
      if ('+-*/^&=<>%'.includes(ch)) { push('op', i, i + 1, ch); i++; continue; }
      if (ch === '(') { push('lp', i, i + 1); i++; continue; }
      if (ch === ')') { push('rp', i, i + 1); i++; continue; }
      if (ch === ',' || ch === ';') { push('comma', i, i + 1); i++; continue; }
      push('bad', i, i + 1, 'Unexpected character ' + ch); i++;
    }
    return out;
  }

  const BP = { '=': 10, '<>': 10, '<': 10, '>': 10, '<=': 10, '>=': 10, '&': 20, '+': 30, '-': 30, '*': 40, '/': 40, '^': 50 };
  const PCT_BP = 60, UNARY_BP = 70;

  function parse(src) {
    const body = src[0] === '=' ? src.slice(1) : src, off = src[0] === '=' ? 1 : 0;
    const toks = tokenize(body).filter((t) => t.t !== 'ws'); const refs = []; let p = 0;
    const fail = (msg, t) => { throw new ParseError(msg, (t ? t.s : body.length) + off); };
    const peek = () => toks[p];

    function expr(minBp) {
      let left = prefix();
      for (;;) {
        const t = peek(); if (!t || t.t !== 'op') break;
        if (t.v === '%') { if (PCT_BP < minBp) break; p++; left = { t: 'pct', x: left }; continue; }
        const bp = BP[t.v]; if (bp === undefined || bp <= minBp - 1 || bp < minBp) break;
        p++; const right = expr(bp + 1); left = { t: 'bin', op: t.v, a: left, b: right };
      }
      return left;
    }
    function prefix() {
      const t = toks[p++];
      if (!t) fail('Unexpected end of formula');
      switch (t.t) {
        case 'num': return { t: 'num', v: t.v };
        case 'str': return { t: 'str', v: t.v };
        case 'bool': return { t: 'bool', v: t.v };
        case 'err': return { t: 'err', v: t.v };
        case 'ref': refs.push(t.ref); return { t: 'ref', ref: t.ref };
        case 'name': return { t: 'name', name: t.v };
        case 'bad': fail(t.v, t); break;
        case 'op':
          if (t.v === '-' || t.v === '+') { const x = expr(UNARY_BP); return t.v === '-' ? { t: 'un', op: '-', x } : x; }
          fail('Unexpected ' + t.v, t); break;
        case 'lp': { const x = expr(0); if (!toks[p] || toks[p].t !== 'rp') fail('Missing )', toks[p]); p++; return x; }
        case 'func': {
          if (!toks[p] || toks[p].t !== 'lp') fail('Expected (', toks[p]); p++;
          const args = [];
          if (toks[p] && toks[p].t === 'rp') { p++; return { t: 'call', name: t.v, args }; }
          for (;;) {
            const nx = toks[p];
            if (!nx) fail('Missing )');
            if (nx.t === 'comma' || nx.t === 'rp') args.push({ t: 'empty' }); else args.push(expr(0));
            const sep = toks[p++]; if (!sep) fail('Missing )');
            if (sep.t === 'rp') break; if (sep.t !== 'comma') fail('Expected , or )', sep);
          }
          return { t: 'call', name: t.v, args };
        }
        default: fail('Unexpected token', t);
      }
    }
    const ast = expr(0);
    if (p < toks.length) fail('Unexpected ' + (toks[p].v ?? ')'), toks[p]);
    return { ast, refs };
  }

  /* ---------- reference printing / shifting ---------- */
  const quoteSheet = (s) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(s) && !R.parseCell(s) ? s : "'" + s.replace(/'/g, "''") + "'");
  function refToString(ref) {
    const pre = ref.sheet ? quoteSheet(ref.sheet) + '!' : '';
    const col = (c, a) => (a ? '$' : '') + R.colName(c), row = (r, a) => (a ? '$' : '') + (r + 1);
    if (ref.kind === 'cell') return pre + col(ref.c1, ref.ac1) + row(ref.r1, ref.ar1);
    if (ref.kind === 'range') return pre + col(ref.c1, ref.ac1) + row(ref.r1, ref.ar1) + ':' + col(ref.c2, ref.ac2) + row(ref.r2, ref.ar2);
    if (ref.kind === 'col') return pre + col(ref.c1, ref.ac1) + ':' + col(ref.c2, ref.ac2);
    return pre + row(ref.r1, ref.ar1) + ':' + row(ref.r2, ref.ar2);
  }
  function shiftRef(ref, dr, dc) {
    const o = { ...ref };
    if (ref.kind !== 'col') { if (!ref.ar1) o.r1 += dr; if (!ref.ar2) o.r2 += dr; }
    if (ref.kind !== 'row') { if (!ref.ac1) o.c1 += dc; if (!ref.ac2) o.c2 += dc; }
    if (o.r1 < 0 || o.c1 < 0 || o.r2 < 0 || o.c2 < 0 || o.r1 >= R.MAXROW || o.r2 >= R.MAXROW || o.c1 >= R.MAXCOL || o.c2 >= R.MAXCOL) return null;
    return o;
  }
  function shift(src, dr, dc) {
    if (src[0] !== '=' || (!dr && !dc)) return src;
    let out = '', last = 1; const body = src.slice(1);
    for (const t of tokenize(body)) {
      if (t.t !== 'ref') continue;
      const s = shiftRef(t.ref, dr, dc);
      out += body.slice(last - 1, t.s) + (s ? refToString(s) : '#REF!'); last = t.e + 1;
    }
    return '=' + out + body.slice(last - 1);
  }

  /** true when the text before `pos` ends where a reference could be pointed at with the mouse (after an operator, '(' or ',') */
  function canPoint(src, pos) {
    const toks = tokenize(src.slice(0, pos)).filter((t) => t.t !== 'ws');
    const t = toks[toks.length - 1];
    return !!t && (t.t === 'op' && t.v !== '%' || t.t === 'lp' || t.t === 'comma') || (src.slice(0, pos).trim() === '=');
  }

  return { ParseError, tokenize, parse, shift, shiftRef, refToString, scanRef, canPoint };
});
