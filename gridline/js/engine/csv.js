/* GRIDLINE - csv.js : RFC 4180 CSV parser / writer (quotes, embedded newlines, "" escapes; delimiter auto-detected). Pure. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Gridline = root.Gridline || {}; root.Gridline.csv = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /** pick , ; or tab by counting them (outside quotes) on the first line */
  function detect(text) {
    const line = text.split(/\r?\n/, 1)[0]; let best = ',', n = -1;
    for (const d of [',', ';', '\t']) { let q = false, c = 0; for (const ch of line) { if (ch === '"') q = !q; else if (ch === d && !q) c++; } if (c > n) { n = c; best = d; } }
    return best;
  }
  function parse(text, delim) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    delim = delim || detect(text);
    const rows = []; let row = [], cur = '', q = false, i = 0; const n = text.length;
    while (i < n) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i += 2; continue; } q = false; i++; continue; }
        cur += ch; i++; continue;
      }
      if (ch === '"' && cur === '') { q = true; i++; continue; }
      if (ch === delim) { row.push(cur); cur = ''; i++; continue; }
      if (ch === '\r' || ch === '\n') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; i++; continue; }
      cur += ch; i++;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }
  const quote = (s, d) => (/["\r\n]/.test(s) || s.includes(d) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
  function stringify(rows, delim = ',') { return rows.map((r) => r.map((c) => quote(String(c ?? ''), delim)).join(delim)).join('\r\n'); }

  return { parse, stringify, detect };
});
