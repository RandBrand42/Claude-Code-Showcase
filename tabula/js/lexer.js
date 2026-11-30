/* TABULA - lexer.js : SQL text -> tokens. Every error carries a 1-based line and column.
 *
 * Token: { t: 'num'|'str'|'id'|'kw'|'op'|'comment'|'err'|'eof', v, raw, line, col, pos, end }
 *   id   - an identifier; v is lower-cased when unquoted, exact when "quoted"
 *   kw   - a reserved word; v is lower-case
 * tokenize(src)                 throws SqlError on the first problem
 * tokenize(src, {lenient:true}) never throws: bad characters become 'err' tokens (used by the editor highlighter)
 * tokenize(src, {trivia:true})  also returns comment tokens
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Tabula = root.Tabula || {}; root.Tabula.lexer = factory(); }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  class SqlError extends Error {
    constructor(message, line, col, kind) { super(message); this.name = 'SqlError'; this.line = line || 0; this.col = col || 0; this.kind = kind || 'syntax'; }
  }

  const KEYWORDS = new Set(('select from where group by having order limit offset distinct all union intersect except join inner left right outer cross on using ' +
    'as and or not null is in exists between like escape case when then else end cast with recursive over partition rows range unbounded preceding following current row ' +
    'insert into values update set delete create drop table index unique primary key foreign references check default alter add column if ' +
    'begin commit rollback savepoint release transaction to explain analyze vacuum checkpoint asc desc nulls first last true false isolation level work glob ' +
    'cascade restrict no action constraint ').split(/\s+/).filter(Boolean));

  const isIdStart = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c > 127;
  const isDigit = (c) => c >= 48 && c <= 57;
  const OPS2 = new Set(['<>', '!=', '<=', '>=', '||', '==', '<<', '>>']);
  const OPS1 = '+-*/%=<>(),.;';

  function tokenize(src, opts) {
    opts = opts || {};
    const toks = []; let i = 0, line = 1, ls = 0; const n = src.length;
    const fail = (msg, ln, col, len, pos) => {
      if (!opts.lenient) throw new SqlError(msg, ln, col, 'syntax');
      toks.push({ t: 'err', v: src.slice(pos, pos + (len || 1)), raw: src.slice(pos, pos + (len || 1)), line: ln, col, pos, end: pos + (len || 1), msg });
    };
    while (i < n) {
      const c = src.charCodeAt(i);
      if (c === 10) { line++; i++; ls = i; continue; }
      if (c === 32 || c === 9 || c === 13) { i++; continue; }
      const start = i, col = i - ls + 1, ln = line;
      if (c === 45 && src.charCodeAt(i + 1) === 45) { // -- comment
        while (i < n && src.charCodeAt(i) !== 10) i++;
        if (opts.trivia) toks.push({ t: 'comment', v: src.slice(start, i), raw: src.slice(start, i), line: ln, col, pos: start, end: i });
        continue;
      }
      if (c === 47 && src.charCodeAt(i + 1) === 42) { // /* comment */
        i += 2; let closed = false;
        while (i < n) { if (src.charCodeAt(i) === 42 && src.charCodeAt(i + 1) === 47) { i += 2; closed = true; break; } if (src.charCodeAt(i) === 10) { line++; ls = i + 1; } i++; }
        if (!closed) fail('unterminated comment (missing */)', ln, col, i - start, start);
        else if (opts.trivia) toks.push({ t: 'comment', v: src.slice(start, i), raw: src.slice(start, i), line: ln, col, pos: start, end: i });
        continue;
      }
      if (isDigit(c) || (c === 46 && isDigit(src.charCodeAt(i + 1)))) {
        let j = i, isInt = true;
        while (isDigit(src.charCodeAt(j))) j++;
        if (src.charCodeAt(j) === 46) { isInt = false; j++; while (isDigit(src.charCodeAt(j))) j++; }
        if ((src.charCodeAt(j) | 32) === 101) { // exponent
          let k = j + 1; if (src.charCodeAt(k) === 43 || src.charCodeAt(k) === 45) k++;
          if (isDigit(src.charCodeAt(k))) { isInt = false; while (isDigit(src.charCodeAt(k))) k++; j = k; }
        }
        if (isIdStart(src.charCodeAt(j))) { let k = j; while (isIdStart(src.charCodeAt(k)) || isDigit(src.charCodeAt(k))) k++; fail(`malformed number '${src.slice(i, k)}'`, ln, col, k - i, i); i = k; continue; }
        const raw = src.slice(i, j); toks.push({ t: 'num', v: Number(raw), isInt: isInt && Number.isSafeInteger(Number(raw)), raw, line: ln, col, pos: i, end: j }); i = j; continue;
      }
      if (isIdStart(c)) {
        let j = i + 1; while (j < n && (isIdStart(src.charCodeAt(j)) || isDigit(src.charCodeAt(j)))) j++;
        const raw = src.slice(i, j), lc = raw.toLowerCase();
        toks.push({ t: KEYWORDS.has(lc) ? 'kw' : 'id', v: lc, raw, line: ln, col, pos: i, end: j }); i = j; continue;
      }
      if (c === 39) { // 'string'
        let j = i + 1, out = '', closed = false;
        while (j < n) {
          const d = src.charCodeAt(j);
          if (d === 39) { if (src.charCodeAt(j + 1) === 39) { out += "'"; j += 2; continue; } j++; closed = true; break; }
          if (d === 10) { line++; ls = j + 1; }
          out += src[j]; j++;
        }
        if (!closed) { fail('unterminated string literal', ln, col, j - i, i); i = j; continue; }
        toks.push({ t: 'str', v: out, raw: src.slice(i, j), line: ln, col, pos: i, end: j }); i = j; continue;
      }
      if (c === 34 || c === 96) { // "quoted identifier"
        let j = i + 1, out = '', closed = false;
        while (j < n) { const d = src.charCodeAt(j); if (d === c) { if (src.charCodeAt(j + 1) === c) { out += src[j]; j += 2; continue; } j++; closed = true; break; } if (d === 10) { line++; ls = j + 1; } out += src[j]; j++; }
        if (!closed) { fail('unterminated quoted identifier', ln, col, j - i, i); i = j; continue; }
        if (!out) { fail('empty identifier ""', ln, col, j - i, i); i = j; continue; }
        toks.push({ t: 'id', v: out, raw: src.slice(i, j), quoted: true, line: ln, col, pos: i, end: j }); i = j; continue;
      }
      const two = src.substr(i, 2);
      if (OPS2.has(two)) { toks.push({ t: 'op', v: two === '==' ? '=' : two === '!=' ? '<>' : two, raw: two, line: ln, col, pos: i, end: i + 2 }); i += 2; continue; }
      if (OPS1.indexOf(src[i]) >= 0) { toks.push({ t: 'op', v: src[i], raw: src[i], line: ln, col, pos: i, end: i + 1 }); i++; continue; }
      fail(`unexpected character '${src[i]}'`, ln, col, 1, i); i++;
    }
    toks.push({ t: 'eof', v: '', raw: '', line, col: i - ls + 1, pos: n, end: n });
    return toks;
  }

  return { tokenize, SqlError, KEYWORDS };
});
