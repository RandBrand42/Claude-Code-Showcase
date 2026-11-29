/* GRIDLINE - fmt.js : Excel-style serial dates, number-format codes (used by cell formats and TEXT()), and typed-input parsing. Pure. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Gridline = root.Gridline || {}; root.Gridline.fmt = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /* ---------- dates: serial 0 = 1899-12-30 (Excel's 1900 system, valid from 1900-03-01 onward) ---------- */
  const DAY = 86400000, EPOCH = Date.UTC(1899, 11, 30);
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const ymdToSerial = (y, m, d) => Math.round((Date.UTC(y, m - 1, d) - EPOCH) / DAY);
  function serialToYMD(s) { const dt = new Date(EPOCH + Math.floor(s) * DAY); return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), wd: dt.getUTCDay() }; }
  const validYMD = (y, m, d) => { const dt = new Date(Date.UTC(y, m - 1, d)); return y >= 1900 && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d; };
  const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

  /* ---------- number helpers ---------- */
  /** round half away from zero to d decimals without binary-fraction surprises */
  function round(x, d) {
    if (!isFinite(x)) return x; const s = x < 0 ? -1 : 1, a = Math.abs(x);
    const r = Number(Math.round(Number(a + 'e' + d)) + 'e' + (-d)); return s * (isNaN(r) ? Math.round(a * 10 ** d) / 10 ** d : r);
  }
  function general(n) {
    if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
    const a = Math.abs(n); if (a >= 1e11 || a < 1e-5) return n.toExponential(5).replace(/\.?0+e/, 'e').replace('e+', 'E+').replace('e-', 'E-');
    return String(Number(n.toPrecision(11)));
  }
  const group = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  /* ---------- format-code compiler ---------- */
  const cache = new Map();
  /** split a code on ';' outside quotes */
  function sections(code) { const out = []; let cur = '', q = false; for (const ch of code) { if (ch === '"') q = !q; if (ch === ';' && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; }
  const strip = (s) => s.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
  const isDateSection = (s) => /[ymdhs]/i.test(strip(s)) && !/[0#?]/.test(strip(s));

  function compileNumber(sec) {
    const st = { pre: '', post: '', minInt: 0, minDec: 0, maxDec: 0, thousands: false, scale: 0, pct: 0, hasNum: false, color: null };
    let i = 0, part = 'pre', pat = '';
    const lit = (t) => { st[part === 'pre' ? 'pre' : 'post'] += t; };
    while (i < sec.length) {
      const ch = sec[i];
      if (ch === '"') { const j = sec.indexOf('"', i + 1); lit(sec.slice(i + 1, j < 0 ? sec.length : j)); i = j < 0 ? sec.length : j + 1; continue; }
      if (ch === '[') { const j = sec.indexOf(']', i); const tag = sec.slice(i + 1, j).toLowerCase(); if (/^(red|green|blue|black|magenta|cyan|yellow|white)$/.test(tag)) st.color = tag; i = j + 1; continue; }
      if (ch === '\\') { lit(sec[i + 1] || ''); i += 2; continue; }
      if (ch === '_' || ch === '*') { if (ch === '_') lit(' '); i += 2; continue; }
      if (ch === '%') { st.pct++; lit('%'); i++; continue; }
      if (/[0#?.,]/.test(ch) && part !== 'post') { if (part === 'pre') part = 'num'; pat += ch; i++; continue; }
      if (part === 'num') part = 'post';
      lit(ch); i++;
    }
    st.hasNum = pat.length > 0;
    st.scale = (pat.match(/,+$/) || [''])[0].length; pat = pat.replace(/,+$/, '');   // trailing commas divide by 1000 each
    const [ip, dp = ''] = pat.split('.');
    st.thousands = /,/.test(ip);
    const idig = ip.replace(/,/g, ''); st.minInt = (idig.match(/[0?]/g) || []).length;
    st.minDec = (dp.match(/0/g) || []).length; st.maxDec = dp.replace(/,/g, '').length;
    return st;
  }

  function compileDate(sec) {
    const toks = []; let i = 0;
    while (i < sec.length) {
      const rest = sec.slice(i);
      let m;
      if (sec[i] === '"') { const j = sec.indexOf('"', i + 1); toks.push({ lit: sec.slice(i + 1, j < 0 ? sec.length : j) }); i = j < 0 ? sec.length : j + 1; }
      else if (sec[i] === '[') { const j = sec.indexOf(']', i); i = j + 1; }
      else if (sec[i] === '\\') { toks.push({ lit: sec[i + 1] || '' }); i += 2; }
      else if ((m = /^(yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|AM\/PM|A\/P)/i.exec(rest))) { const l = m[1].toLowerCase(); toks.push({ f: l === 'am/pm' || l === 'a/p' ? m[1].toUpperCase() : l }); i += m[1].length; }
      else { toks.push({ lit: sec[i] }); i++; }
    }
    // an "m"/"mm" next to hours or seconds means minutes
    for (let k = 0; k < toks.length; k++) {
      if (toks[k].f === 'm' || toks[k].f === 'mm') {
        const prev = toks.slice(0, k).reverse().find((t) => t.f), next = toks.slice(k + 1).find((t) => t.f);
        if ((prev && (prev.f === 'h' || prev.f === 'hh')) || (next && (next.f === 's' || next.f === 'ss'))) toks[k].min = true;
      }
    }
    return { toks, ampm: toks.some((t) => t.f === 'AM/PM' || t.f === 'A/P') };
  }

  function compile(code) {
    let c = cache.get(code);
    if (c) return c;
    c = { secs: sections(code).map((s) => (isDateSection(s) ? { date: compileDate(s) } : { num: compileNumber(s) })), general: /^general$/i.test(code.trim()) };
    cache.set(code, c);
    return c;
  }

  const pad = (n, w) => String(n).padStart(w, '0');
  function formatDate(v, d) {
    let secs = Math.round((v - Math.floor(v)) * 86400), adj = 0; if (secs >= 86400) { secs = 0; adj = 1; }
    const { y, m, d: dd, wd } = serialToYMD(Math.floor(v) + adj), H = Math.floor(secs / 3600), M = Math.floor(secs / 60) % 60, S = secs % 60;
    let out = '';
    for (const t of d.toks) {
      if (t.lit !== undefined) { out += t.lit; continue; }
      switch (t.f) {
        case 'yyyy': out += pad(y, 4); break; case 'yy': out += pad(y % 100, 2); break;
        case 'mmmmm': out += MONTHS[m - 1][0]; break; case 'mmmm': out += MONTHS[m - 1]; break; case 'mmm': out += MONTHS[m - 1].slice(0, 3); break;
        case 'mm': out += pad(t.min ? M : m, 2); break; case 'm': out += t.min ? M : m; break;
        case 'dddd': out += DAYS[wd]; break; case 'ddd': out += DAYS[wd].slice(0, 3); break; case 'dd': out += pad(dd, 2); break; case 'd': out += dd; break;
        case 'hh': out += pad(d.ampm ? (H % 12) || 12 : H, 2); break; case 'h': out += d.ampm ? (H % 12) || 12 : H; break;
        case 'ss': out += pad(S, 2); break; case 's': out += S; break;
        case 'AM/PM': out += H < 12 ? 'AM' : 'PM'; break; case 'A/P': out += H < 12 ? 'A' : 'P'; break;
      }
    }
    return out;
  }

  function formatNumber(v, st, signed) {
    let x = v * Math.pow(100, st.pct) / Math.pow(1000, st.scale);
    const neg = x < 0 && signed; x = Math.abs(x);
    if (!st.hasNum) return (neg ? '-' : '') + st.pre + st.post;
    x = round(x, st.maxDec);
    let [ip, dp = ''] = x.toFixed(st.maxDec).split('.');
    dp = dp.replace(/0+$/, ''); while (dp.length < st.minDec) dp += '0';
    ip = ip.replace(/^0+/, ''); while (ip.length < st.minInt) ip = '0' + ip;
    if (st.thousands) ip = group(ip);
    return (neg ? '-' : '') + st.pre + ip + (dp ? '.' + dp : '') + st.post;
  }

  /** format any cell value. Returns {text, color}; color is a keyword from a [Red]-style tag or null */
  function formatEx(v, code) {
    if (v === null || v === undefined) return { text: '', color: null };
    if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE', color: null };
    if (typeof v === 'string') return { text: v, color: null };
    if (typeof v !== 'number') return { text: String(v.code || v), color: null };
    if (!isFinite(v)) return { text: '#NUM!', color: null };
    const c = compile(code || 'General');
    if (c.general) return { text: general(v), color: null };
    let sec, signed = true;
    if (c.secs.length === 1) sec = c.secs[0];
    else if (c.secs.length === 2) { sec = v < 0 ? c.secs[1] : c.secs[0]; signed = false; }
    else { sec = v < 0 ? c.secs[1] : v === 0 ? c.secs[2] : c.secs[0]; signed = false; }
    if (sec.date) return { text: v < 0 ? '#NUM!' : formatDate(v, sec.date), color: null };
    return { text: formatNumber(v, sec.num, signed), color: sec.num.color };
  }
  const format = (v, code) => formatEx(v, code).text;

  /* ---------- named formats offered in the UI ---------- */
  const NF = {
    general: 'General', int: '#,##0', num: '#,##0.00', usd: '$#,##0;[Red]-$#,##0', usd2: '$#,##0.00;[Red]-$#,##0.00', compact: '$#,##0.0,"K"', mil: '$#,##0.00,,"M"',
    pct: '0%', pct1: '0.0%', date: 'mmm d, yyyy', iso: 'yyyy-mm-dd', month: 'mmm yyyy',
  };
  const isDateCode = (code) => !!code && sections(code).some(isDateSection);
  const isPercentCode = (code) => !!code && /%/.test(code.replace(/"[^"]*"/g, ''));

  /* ---------- typed input ---------- */
  const NUM_RE = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:e[-+]?\d+)?$/i;
  /** text -> {n, pct, usd, dec} or null (accepts 1,234.5  $12  15%  1e3  (40)) */
  function parseNumberText(s) {
    s = s.trim(); if (!s) return null;
    let pct = false, usd = false, neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    if (s.endsWith('%')) { pct = true; s = s.slice(0, -1).trim(); }
    const m = /^([-+]?)\$(.*)$/.exec(s); if (m) { usd = true; s = m[1] + m[2]; }
    if (!NUM_RE.test(s) || !/\d/.test(s)) return null;
    let n = Number(s.replace(/,/g, '')); if (isNaN(n)) return null;
    if (pct) n /= 100; if (neg) n = -n;
    return { n, pct, usd, dec: (/\.(\d+)/.exec(s) || [, ''])[1].length };
  }
  /** classify what the user typed. -> {kind:'empty'|'formula'|'bool'|'num'|'date'|'str', value, nf?, src?} */
  function parseInput(text) {
    if (text === null || text === undefined) return { kind: 'empty' };
    if (typeof text === 'number') return { kind: 'num', value: text };
    if (typeof text === 'boolean') return { kind: 'bool', value: text };
    const t = String(text).trim();
    if (t === '') return { kind: 'empty' };
    if (t[0] === '=' && t.length > 1) return { kind: 'formula', src: t };
    if (/^(true|false)$/i.test(t)) return { kind: 'bool', value: t.toLowerCase() === 'true' };
    const p = parseNumberText(t);
    if (p) { const nf = p.pct ? (p.dec ? '0.' + '0'.repeat(p.dec) + '%' : '0%') : p.usd ? (p.dec ? '$#,##0.00' : '$#,##0') : null; return { kind: 'num', value: p.n, nf }; }
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
    if (m && validYMD(+m[1], +m[2], +m[3])) return { kind: 'date', value: ymdToSerial(+m[1], +m[2], +m[3]), nf: NF.iso };
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
    if (m && validYMD(+m[3], +m[1], +m[2])) return { kind: 'date', value: ymdToSerial(+m[3], +m[1], +m[2]), nf: 'm/d/yyyy' };
    return { kind: 'str', value: String(text) };
  }
  /** the text shown when a cell is opened for editing */
  function editText(v, nf) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') {
      if (isDateCode(nf)) return format(v, NF.iso);
      if (isPercentCode(nf)) return String(round(v * 100, 10)) + '%';
      return String(v);
    }
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return typeof v === 'string' ? v : String(v.code || v);
  }

  const SPARK = '▁▂▃▄▅▆▇█';
  return { DAY, MONTHS, DAYS, ymdToSerial, serialToYMD, validYMD, daysInMonth, round, general, format, formatEx, NF, isDateCode, isPercentCode, parseInput, parseNumberText, editText, SPARK };
});
