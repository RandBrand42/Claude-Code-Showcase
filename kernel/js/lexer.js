/* KERNEL - lexer.js : turns Kern source text into tokens. Never throws: problems are collected as {message, line, col, len} and lexing carries on,
 * so the editor can underline every mistake at once and the highlighter can colour half-typed code.
 *
 * Token: { t: 'num'|'str'|'tpl'|'id'|'kw'|'op'|'comment'|'eof', v, line, col, pos, end, nl }
 *   nl  - a line break came before this token (the parser uses it for semicolon-free line endings)
 *   tpl - a `template ${string}`; v is the cooked text, parts = [{s:'text'} | {e:true, start, end, line, col}] (expression source ranges)
 * Lines and columns are 1-based; a column counts UTF-16 units from the start of the line.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Kernel = root.Kernel || {}; root.Kernel.lexer = factory(); }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const KEYWORDS = new Set(['let', 'const', 'function', 'return', 'if', 'else', 'while', 'for', 'in', 'of', 'break', 'continue', 'try', 'catch',
    'throw', 'class', 'extends', 'new', 'this', 'super', 'true', 'false', 'null', 'typeof']);
  const OPS3 = ['===', '!==', '**=', '...'];
  const OPS2 = ['==', '!=', '<=', '>=', '&&', '||', '??', '++', '--', '+=', '-=', '*=', '/=', '%=', '=>', '**'];
  const OPS1 = '+-*/%=<>!?:;,.()[]{}';
  const ESC = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\0', '\\': '\\', '"': '"', "'": "'", '`': '`', '$': '$' };

  const isIdStart = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c > 127;
  const isDigit = (c) => c >= 48 && c <= 57;
  const isIdPart = (c) => isIdStart(c) || isDigit(c);
  const isHex = (c) => isDigit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);

  /** opts: {from, to, line, col} lex only src[from..to) as if it began at line/col (used for `${}` parts); {trivia:true} also emits comment tokens. */
  function tokenize(src, opts) {
    opts = opts || {};
    let i = opts.from || 0;
    const end = opts.to == null ? src.length : opts.to;
    let line = opts.line || 1, lineStart = i - ((opts.col || 1) - 1);
    const tokens = [], errors = [];
    let nl = false;
    const err = (message, len, ln, col) => errors.push({ message, line: ln, col, len: len || 1, kind: 'syntax' });
    const push = (t, v, start, stop, ln, col, extra) => {
      const tk = { t, v, line: ln, col, pos: start, end: stop, nl };
      if (extra) Object.assign(tk, extra);
      tokens.push(tk); nl = false; return tk;
    };

    // Skip over a quoted string inside a template expression; returns index after the closing quote.
    function skipString(j, q) {
      j++;
      while (j < end) {
        const c = src.charCodeAt(j);
        if (c === 92) j += 2; else if (c === q) return j + 1; else if (c === 10) return j; else j++;
      }
      return j;
    }
    // Skip a nested template literal starting at the backtick at j.
    function skipTemplate(j) {
      j++;
      while (j < end) {
        const c = src.charCodeAt(j);
        if (c === 92) j += 2;
        else if (c === 96) return j + 1;
        else if (c === 36 && src.charCodeAt(j + 1) === 123) j = skipBraces(j + 2);
        else { if (c === 10) { line++; lineStart = j + 1; } j++; }
      }
      return j;
    }
    // From just after `${`, return the index of the matching `}` (or end).
    function skipBraces(j) {
      let depth = 1;
      while (j < end) {
        const c = src.charCodeAt(j);
        if (c === 123) depth++;
        else if (c === 125) { if (--depth === 0) return j + 1; }
        else if (c === 34 || c === 39) { j = skipString(j, c); continue; }
        else if (c === 96) { j = skipTemplate(j); continue; }
        else if (c === 10) { line++; lineStart = j + 1; }
        j++;
      }
      return j;
    }

    while (i < end) {
      const c = src.charCodeAt(i);
      if (c === 10) { nl = true; line++; lineStart = ++i; continue; }
      if (c === 32 || c === 9 || c === 13 || c === 160 || c === 0xFEFF) { i++; continue; }
      const start = i, sl = line, sc = i - lineStart + 1;

      if (c === 47 && src.charCodeAt(i + 1) === 47) {                       // line comment
        while (i < end && src.charCodeAt(i) !== 10) i++;
        if (opts.trivia) tokens.push({ t: 'comment', v: src.slice(start, i), line: sl, col: sc, pos: start, end: i, nl: false });
        continue;
      }
      if (c === 47 && src.charCodeAt(i + 1) === 42) {                       // block comment
        i += 2; let closed = false;
        while (i < end) {
          if (src.charCodeAt(i) === 42 && src.charCodeAt(i + 1) === 47) { i += 2; closed = true; break; }
          if (src.charCodeAt(i) === 10) { line++; lineStart = i + 1; nl = true; }
          i++;
        }
        if (!closed) err('Unterminated comment: add */ to close it', 2, sl, sc);
        if (opts.trivia) tokens.push({ t: 'comment', v: src.slice(start, i), line: sl, col: sc, pos: start, end: i, nl: false });
        continue;
      }

      if (isDigit(c) || (c === 46 && isDigit(src.charCodeAt(i + 1)))) {     // number
        let val;
        const n1 = src.charCodeAt(i + 1) | 32;
        if (c === 48 && (n1 === 120 || n1 === 98 || n1 === 111)) {         // 0x 0b 0o
          const radix = n1 === 120 ? 16 : n1 === 98 ? 2 : 8; i += 2;
          const ds = i;
          while (i < end && (isHex(src.charCodeAt(i)) || src.charCodeAt(i) === 95)) i++;
          const digits = src.slice(ds, i).replace(/_/g, '');
          val = digits && /^[0-9a-f]+$/i.test(digits) ? parseInt(digits, radix) : NaN;
          if (radix !== 16 && digits && !new RegExp('^[0-' + (radix - 1) + ']+$').test(digits)) val = NaN;
        } else {
          while (i < end && (isDigit(src.charCodeAt(i)) || src.charCodeAt(i) === 95)) i++;
          if (src.charCodeAt(i) === 46 && isDigit(src.charCodeAt(i + 1))) { i++; while (i < end && (isDigit(src.charCodeAt(i)) || src.charCodeAt(i) === 95)) i++; }
          const e = src.charCodeAt(i) | 32;
          if (e === 101) {
            let j = i + 1; const s = src.charCodeAt(j);
            if (s === 43 || s === 45) j++;
            if (isDigit(src.charCodeAt(j))) { i = j; while (i < end && isDigit(src.charCodeAt(i))) i++; }
          }
          val = Number(src.slice(start, i).replace(/_/g, ''));
        }
        if (i < end && isIdPart(src.charCodeAt(i))) { while (i < end && isIdPart(src.charCodeAt(i))) i++; val = NaN; }
        if (Number.isNaN(val)) { err("Invalid number '" + src.slice(start, i) + "'", i - start, sl, sc); val = 0; }
        push('num', val, start, i, sl, sc); continue;
      }

      if (isIdStart(c)) {                                                    // identifier / keyword
        while (i < end && isIdPart(src.charCodeAt(i))) i++;
        const word = src.slice(start, i);
        push(KEYWORDS.has(word) ? 'kw' : 'id', word, start, i, sl, sc); continue;
      }

      if (c === 34 || c === 39) {                                            // "string" or 'string'
        i++; let out = '', closed = false;
        while (i < end) {
          const d = src.charCodeAt(i);
          if (d === c) { i++; closed = true; break; }
          if (d === 10) break;
          if (d === 92) {
            const e = src[i + 1];
            if (e === 'x' && isHex(src.charCodeAt(i + 2)) && isHex(src.charCodeAt(i + 3))) { out += String.fromCharCode(parseInt(src.substr(i + 2, 2), 16)); i += 4; continue; }
            if (e === 'u' && src[i + 2] === '{') {
              const close = src.indexOf('}', i + 3);
              const cp = close > 0 && close < end ? parseInt(src.slice(i + 3, close), 16) : NaN;
              if (cp >= 0 && cp <= 0x10FFFF) { out += String.fromCodePoint(cp); i = close + 1; continue; }
            } else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(src.substr(i + 2, 4))) { out += String.fromCharCode(parseInt(src.substr(i + 2, 4), 16)); i += 6; continue; }
            if (e !== undefined && Object.prototype.hasOwnProperty.call(ESC, e)) { out += ESC[e]; i += 2; continue; }
            err("Unknown escape '\\" + (e || '') + "'", 2, line, i - lineStart + 1); out += e || ''; i += 2; continue;
          }
          out += src[i]; i++;
        }
        if (!closed) err('Unterminated string: add a closing ' + String.fromCharCode(c), i - start, sl, sc);
        push('str', out, start, i, sl, sc); continue;
      }

      if (c === 96) {                                                        // `template ${x}`
        i++; const parts = []; let cur = '', closed = false;
        while (i < end) {
          const d = src.charCodeAt(i);
          if (d === 96) { i++; closed = true; break; }
          if (d === 92) { const e = src[i + 1]; if (e !== undefined && Object.prototype.hasOwnProperty.call(ESC, e)) { cur += ESC[e]; i += 2; continue; } cur += e || ''; i += 2; continue; }
          if (d === 36 && src.charCodeAt(i + 1) === 123) {
            if (cur) parts.push({ s: cur }); cur = '';
            const es = i + 2, eLine = line, eCol = es - lineStart + 1;
            const after = skipBraces(es);
            const closedBrace = src.charCodeAt(after - 1) === 125 && after - 1 >= es;
            parts.push({ e: true, start: es, end: closedBrace ? after - 1 : after, line: eLine, col: eCol });
            i = after; continue;
          }
          if (d === 10) { line++; lineStart = i + 1; }
          cur += src[i]; i++;
        }
        if (cur || !parts.length) parts.push({ s: cur });
        if (!closed) err('Unterminated template string: add a closing `', 1, sl, sc);
        push('tpl', parts.map((p) => (p.e ? '${}' : p.s)).join(''), start, i, sl, sc, { parts }); continue;
      }

      // operators and punctuation, longest match first
      let op = null;
      const s3 = src.substr(i, 3), s2 = src.substr(i, 2);
      if (OPS3.includes(s3)) op = s3; else if (OPS2.includes(s2)) op = s2; else if (OPS1.includes(src[i])) op = src[i];
      if (op) {
        i += op.length;
        push('op', op === '===' ? '==' : op === '!==' ? '!=' : op, start, i, sl, sc, op.length === 3 && op !== '**=' && op !== '...' ? { alias: op } : undefined);
        continue;
      }
      const ch = src[i];
      let hint = '';
      if (ch === '&') hint = ' (Kern has && for logical and)';
      else if (ch === '|') hint = ' (Kern has || for logical or)';
      else if (ch === '#' || ch === '@') hint = ' (not part of Kern)';
      err("Unexpected character '" + ch + "'" + hint, 1, sl, sc); i++;
    }
    tokens.push({ t: 'eof', v: '', line, col: i - lineStart + 1, pos: i, end: i, nl: true });
    return { tokens, errors };
  }

  return { tokenize, KEYWORDS };
});
