/* TABULA - values.js : the value model. SQL values are JS null (NULL), number (INTEGER/REAL), string (TEXT) and boolean.
 *
 * Static types ('int' | 'real' | 'text' | 'bool' | 'null' | 'any') are tracked by the binder, because JS cannot tell 1 from 1.0:
 * integer division and the printed form of a number are decided at bind time from the types, never from the value.
 *
 * Ordering follows SQLite: NULL < numbers < text. Text compares by UTF-16 code unit (identical to SQLite's BINARY for ASCII).
 * LIKE is case-insensitive for ASCII letters (like SQLite). Integer / and % by zero give NULL.
 *
 * Also here: the binary row codec (tag-length-value) used by heap tuples and index keys.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./lexer.js'));
  else { root.Tabula = root.Tabula || {}; root.Tabula.values = factory(root.Tabula.lexer); }
})(typeof window !== 'undefined' ? window : globalThis, function (Lexer) {
  'use strict';
  const { SqlError } = Lexer;

  // ------------------------------------------------------------------ comparison
  const rank = (v) => (v === null || v === undefined) ? 0 : typeof v === 'string' ? 2 : 1;
  /** total order used by ORDER BY, indexes, DISTINCT (NULLs sort first and equal each other) */
  function cmp(a, b) {
    if (a === b) return 0;
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    if (ra === 0) return 0;
    if (ra === 2) return a < b ? -1 : a > b ? 1 : 0;
    const x = +a, y = +b; return x < y ? -1 : x > y ? 1 : 0;
  }
  const cmpTuple = (a, b) => { const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) { const c = cmp(a[i], b[i]); if (c) return c; } return a.length - b.length; };
  /** three-valued comparison operators: NULL in, NULL out */
  const cmp3 = {
    '=': (a, b) => (a === null || b === null) ? null : cmp(a, b) === 0,
    '<>': (a, b) => (a === null || b === null) ? null : cmp(a, b) !== 0,
    '<': (a, b) => (a === null || b === null) ? null : cmp(a, b) < 0,
    '<=': (a, b) => (a === null || b === null) ? null : cmp(a, b) <= 0,
    '>': (a, b) => (a === null || b === null) ? null : cmp(a, b) > 0,
    '>=': (a, b) => (a === null || b === null) ? null : cmp(a, b) >= 0,
  };
  /** string key for hashing: equal SQL values (incl. 1 and 1.0, NULL and NULL) give equal keys */
  const hkey = (v) => v === null ? '\u0000' : typeof v === 'string' ? 's' + v : typeof v === 'boolean' ? (v ? 'd1' : 'd0') : 'd' + v;
  const hkeys = (arr) => { let s = ''; for (let i = 0; i < arr.length; i++) s += (i ? '\u0001' : '') + hkey(arr[i]); return s; };
  const truthy = (v) => v === true || (typeof v === 'number' && v !== 0);

  // ------------------------------------------------------------------ types
  const isNum = (t) => t === 'int' || t === 'real' || t === 'bool';
  function unifyTypes(a, b) {
    if (a === b) return a; if (a === 'null') return b; if (b === 'null') return a;
    if (isNum(a) && isNum(b)) return (a === 'real' || b === 'real') ? 'real' : 'int';
    return 'any';
  }
  function coerceTo(type, v) {
    if (v === null || v === undefined) return null;
    switch (type) {
      case 'int': if (typeof v === 'number') { if (!Number.isInteger(v)) return Math.trunc(v); return v; } if (typeof v === 'boolean') return v ? 1 : 0; if (typeof v === 'string') { const n = Number(v.trim()); if (v.trim() !== '' && Number.isFinite(n)) return Math.trunc(n); } return undefined;
      case 'real': if (typeof v === 'number') return v; if (typeof v === 'boolean') return v ? 1 : 0; if (typeof v === 'string') { const n = Number(v.trim()); if (v.trim() !== '' && Number.isFinite(n)) return n; } return undefined;
      case 'text': return typeof v === 'string' ? v : typeof v === 'boolean' ? (v ? '1' : '0') : String(v);
      case 'bool': if (typeof v === 'boolean') return v; if (typeof v === 'number') return v !== 0; if (typeof v === 'string') { const s = v.toLowerCase(); if (s === 'true' || s === '1') return true; if (s === 'false' || s === '0') return false; } return undefined;
    }
    return v;
  }
  const typeName = (t) => ({ int: 'INTEGER', real: 'REAL', text: 'TEXT', bool: 'BOOLEAN', null: 'NULL', any: 'ANY' }[t] || String(t).toUpperCase());

  // ------------------------------------------------------------------ number / text formatting
  function fmtReal(v) {
    if (!Number.isFinite(v)) return v > 0 ? 'Inf' : v < 0 ? '-Inf' : 'NaN';
    const r = Number(v.toPrecision(15)); // like SQLite's %.15g: 294.45000000000005 prints as 294.45
    if (Number.isInteger(r) && Math.abs(r) < 1e15) return r.toFixed(1);
    return String(r);
  }
  /** display text of a value given its static type */
  function show(v, type) {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'number') return type === 'real' ? fmtReal(v) : (Number.isInteger(v) ? String(v) : fmtReal(v));
    return String(v);
  }

  // ------------------------------------------------------------------ LIKE
  const lowerAscii = (s) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
  const likeCache = new Map();
  function likeRegex(pat, esc, glob) {
    const key = (glob ? 'g' : 'l') + (esc || '') + '\u0000' + pat; let re = likeCache.get(key); if (re) return re;
    let out = '';
    const p = glob ? pat : lowerAscii(pat);
    for (let i = 0; i < p.length; i++) {
      const c = p[i];
      if (!glob && esc && c === esc && i + 1 < p.length) { out += p[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
      if (glob ? c === '*' : c === '%') out += '[\\s\\S]*';
      else if (glob ? c === '?' : c === '_') out += '[\\s\\S]';
      else if (glob && c === '[') { const j = p.indexOf(']', i + 1); if (j > 0) { out += '[' + p.slice(i + 1, j).replace(/^\^/, '^').replace(/\\/g, '\\\\') + ']'; i = j; } else out += '\\['; }
      else out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    re = new RegExp('^' + out + '$'); if (likeCache.size > 500) likeCache.clear(); likeCache.set(key, re); return re;
  }
  function like(s, pat, esc, glob) {
    if (s === null || pat === null) return null;
    if (esc !== null && esc !== undefined && String(esc).length !== 1) throw new SqlError('ESCAPE expression must be a single character', 0, 0, 'runtime');
    return likeRegex(String(pat), esc === null ? null : esc, glob).test(glob ? String(s) : lowerAscii(String(s)));
  }

  // ------------------------------------------------------------------ scalar functions
  const roundHalfAway = (x, n) => { const m = Math.pow(10, n); const y = Math.abs(x) * m; const r = Math.floor(y + 0.5 + 1e-9 * (y > 1 ? 0 : 0)); return Math.sign(x) * (r / m); };
  const num = (v) => typeof v === 'boolean' ? (v ? 1 : 0) : v;
  /** name -> { min, max, type(argTypes) -> result type, fn(...args) -> value, nullable: propagate NULL args (default true) } */
  const FUNCS = {
    abs: { min: 1, max: 1, type: (a) => a[0] === 'real' ? 'real' : 'int', fn: (x) => x === null ? null : Math.abs(num(x)) },
    length: { min: 1, max: 1, type: () => 'int', fn: (x) => x === null ? null : String(x).length },
    upper: { min: 1, max: 1, type: () => 'text', fn: (x) => x === null ? null : String(x).replace(/[a-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 32)) },
    lower: { min: 1, max: 1, type: () => 'text', fn: (x) => x === null ? null : lowerAscii(String(x)) },
    trim: { min: 1, max: 2, type: () => 'text', fn: (x, c) => { if (x === null || c === null) return null; const set = c === undefined ? ' ' : String(c); let s = String(x), a = 0, b = s.length; while (a < b && set.includes(s[a])) a++; while (b > a && set.includes(s[b - 1])) b--; return s.slice(a, b); } },
    ltrim: { min: 1, max: 2, type: () => 'text', fn: (x, c) => { if (x === null || c === null) return null; const set = c === undefined ? ' ' : String(c); let s = String(x), a = 0; while (a < s.length && set.includes(s[a])) a++; return s.slice(a); } },
    rtrim: { min: 1, max: 2, type: () => 'text', fn: (x, c) => { if (x === null || c === null) return null; const set = c === undefined ? ' ' : String(c); let s = String(x), b = s.length; while (b > 0 && set.includes(s[b - 1])) b--; return s.slice(0, b); } },
    substr: { min: 2, max: 3, type: () => 'text', fn: (x, st, ln) => {
      if (x === null || st === null || ln === null) return null; const s = String(x); st = Math.trunc(num(st));
      if (ln === undefined) { const b = st > 0 ? st - 1 : st < 0 ? Math.max(s.length + st, 0) : 0; return s.slice(b); }
      ln = Math.trunc(num(ln)); let b, e;
      if (st > 0) { b = st - 1; } else if (st < 0) { b = s.length + st; } else { b = -1; }   // SQLite: position 0 counts as before the string
      e = b + ln; if (ln < 0) { e = b; b = b + ln; }
      b = Math.max(b, 0); e = Math.max(Math.min(e, s.length), 0); return b >= e ? '' : s.slice(b, e);
    } },
    replace: { min: 3, max: 3, type: () => 'text', fn: (x, a, b) => (x === null || a === null || b === null) ? null : (String(a) === '' ? String(x) : String(x).split(String(a)).join(String(b))) },
    instr: { min: 2, max: 2, type: () => 'int', fn: (x, y) => (x === null || y === null) ? null : String(x).indexOf(String(y)) + 1 },
    round: { min: 1, max: 2, type: () => 'real', fn: (x, n) => { if (x === null || n === null) return null; return roundHalfAway(+num(x), n === undefined ? 0 : Math.max(0, Math.trunc(n))); } },
    coalesce: { min: 2, max: 99, nullable: false, type: (a) => a.reduce(unifyTypes, 'null'), fn: (...a) => { for (const v of a) if (v !== null) return v; return null; } },
    ifnull: { min: 2, max: 2, nullable: false, type: (a) => unifyTypes(a[0], a[1]), fn: (x, y) => x !== null ? x : y },
    nullif: { min: 2, max: 2, nullable: false, type: (a) => a[0], fn: (x, y) => (x !== null && y !== null && cmp(x, y) === 0) ? null : x },
    typeof: { min: 1, max: 1, nullable: false, type: () => 'text', fn: (x) => x === null ? 'null' : typeof x === 'string' ? 'text' : typeof x === 'boolean' ? 'integer' : (Number.isInteger(x) ? 'integer' : 'real') },
    min: { min: 2, max: 99, type: (a) => a.reduce(unifyTypes, 'null'), fn: (...a) => { let m = null; for (const v of a) { if (v === null) return null; if (m === null || cmp(v, m) < 0) m = v; } return m; } },
    max: { min: 2, max: 99, type: (a) => a.reduce(unifyTypes, 'null'), fn: (...a) => { let m = null; for (const v of a) { if (v === null) return null; if (m === null || cmp(v, m) > 0) m = v; } return m; } },
    sign: { min: 1, max: 1, type: () => 'int', fn: (x) => x === null ? null : Math.sign(num(x)) },
    hex: { min: 1, max: 1, type: () => 'text', fn: (x) => x === null ? null : Array.from(new TextEncoder().encode(String(x))).map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('') },
  };
  const AGGS = new Set(['count', 'sum', 'avg', 'min', 'max', 'total', 'group_concat']);
  const WINDOWS = new Set(['row_number', 'rank', 'dense_rank', 'lag', 'lead', 'first_value', 'last_value', 'ntile', 'percent_rank', 'cume_dist']);

  // ------------------------------------------------------------------ binary row codec
  // tags: 0 NULL | 1 int32 | 2 float64 | 3 text(u16 len) | 4 true | 5 false
  const enc = new TextEncoder(), dec = new TextDecoder();
  function sizeOf(v) {
    if (v === null || v === undefined) return 1;
    if (typeof v === 'boolean') return 1;
    if (typeof v === 'number') return (Number.isInteger(v) && v >= -2147483648 && v <= 2147483647) ? 5 : 9;
    let n = v.length, ascii = true; for (let i = 0; i < n; i++) if (v.charCodeAt(i) > 127) { ascii = false; break; }
    return 3 + (ascii ? n : enc.encode(v).length);
  }
  function sizeOfRow(vals) { let n = 0; for (let i = 0; i < vals.length; i++) n += sizeOf(vals[i]); return n; }
  /** write values at buf[off..], returns the new offset */
  function encodeInto(buf, off, vals) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (v === null || v === undefined) buf[off++] = 0;
      else if (typeof v === 'boolean') buf[off++] = v ? 4 : 5;
      else if (typeof v === 'number') {
        if (Number.isInteger(v) && v >= -2147483648 && v <= 2147483647) { buf[off++] = 1; dv.setInt32(off, v, true); off += 4; } else { buf[off++] = 2; dv.setFloat64(off, v, true); off += 8; }
      } else {
        let ascii = true; const n = v.length; for (let k = 0; k < n; k++) if (v.charCodeAt(k) > 127) { ascii = false; break; }
        buf[off++] = 3;
        if (ascii) { dv.setUint16(off, n, true); off += 2; for (let k = 0; k < n; k++) buf[off + k] = v.charCodeAt(k); off += n; }
        else { const b = enc.encode(v); dv.setUint16(off, b.length, true); off += 2; buf.set(b, off); off += b.length; }
      }
    }
    return off;
  }
  /** decode `count` values from buf at off; returns {vals, end} written into out array when given */
  function decodeFrom(buf, off, count, out) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); out = out || new Array(count);
    for (let i = 0; i < count; i++) {
      const tag = buf[off++];
      if (tag === 0) out[i] = null; else if (tag === 1) { out[i] = dv.getInt32(off, true); off += 4; } else if (tag === 2) { out[i] = dv.getFloat64(off, true); off += 8; }
      else if (tag === 3) {
        const n = dv.getUint16(off, true); off += 2; let ascii = true; for (let k = 0; k < n; k++) if (buf[off + k] > 127) { ascii = false; break; }
        if (ascii) { let s = ''; for (let k = 0; k < n; k++) s += String.fromCharCode(buf[off + k]); out[i] = s; } else out[i] = dec.decode(buf.subarray(off, off + n));
        off += n;
      } else if (tag === 4) out[i] = true; else if (tag === 5) out[i] = false; else throw new Error('corrupt row: bad tag ' + tag);
    }
    return off;
  }

  return { cmp, cmpTuple, cmp3, hkey, hkeys, truthy, unifyTypes, coerceTo, typeName, isNum, show, fmtReal, like, lowerAscii, FUNCS, AGGS, WINDOWS, roundHalfAway,
    sizeOf, sizeOfRow, encodeInto, decodeFrom, SqlError };
});
