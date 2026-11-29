/* GRIDLINE - theme.js : reads the CSS custom properties once per theme so canvas code (grid, charts) can use the same palette as the DOM.
 * Cell styles and conditional-format rules refer to colours by semantic token (good / warn / bad / info / accent / muted ...), so one rule looks right in both themes. */
(function (root) {
  'use strict';
  const NAMES = ['cell', 'bg', 'panel', 'ink', 'ink2', 'muted', 'line', 'grid', 'head', 'head-hot', 'accent', 'accent-ink', 'good', 'warn', 'bad', 'info', 's1', 's2', 's3', 's4', 's5', 's6', 'ref1', 'ref2', 'ref3', 'ref4', 'ref5', 'ref6'];
  const T = { p: {}, rgbs: {}, font: '', mono: '', dark: false, listeners: [] };

  function parse(c) {
    c = (c || '').trim();
    let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
    if (m) { let h = m[1]; if (h.length === 3) h = h.replace(/./g, '$&$&'); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; }
    m = /^rgba?\(([^)]+)\)/.exec(c); if (m) { const p = m[1].split(',').map(Number); return [p[0], p[1], p[2]]; }
    return [128, 128, 128];
  }
  T.read = function () {
    const cs = getComputedStyle(document.documentElement);
    for (const n of NAMES) { T.p[n] = cs.getPropertyValue('--' + n).trim(); T.rgbs[n] = parse(T.p[n]); }
    T.font = cs.getPropertyValue('--font').trim() || 'system-ui, sans-serif'; T.mono = cs.getPropertyValue('--mono').trim() || 'monospace';
    T.dark = document.documentElement.dataset.theme === 'dark';
    return T;
  };
  /** token or literal -> [r,g,b] */
  T.rgb = (tok) => (T.rgbs[tok] || (tok && tok[0] === '#' ? parse(tok) : null) || T.rgbs.muted);
  T.color = (tok) => T.p[tok] || tok;
  T.rgba = (tok, a) => { const c = T.rgb(tok); return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; };
  /** blend two tokens/colours: t = 0 gives a, 1 gives b */
  T.mix = (a, b, t, alpha = 1) => { const x = T.rgb(a), y = T.rgb(b); return 'rgba(' + Math.round(x[0] + (y[0] - x[0]) * t) + ',' + Math.round(x[1] + (y[1] - x[1]) * t) + ',' + Math.round(x[2] + (y[2] - x[2]) * t) + ',' + alpha + ')'; };
  T.series = (i) => T.p['s' + ((i % 6) + 1)];
  T.set = function (name) {
    document.documentElement.dataset.theme = name;
    try { localStorage.setItem('gridline.theme', name); } catch (e) { /* storage may be unavailable */ }
    T.read(); for (const fn of T.listeners) fn(name);
  };
  T.toggle = () => T.set(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  root.Gridline = root.Gridline || {}; root.Gridline.theme = T;
})(window);
