/* ENTROPY - ui.js : tiny DOM helpers, formatting, theme, toast and a shared "player" (play / step / reset) used by every animation. */
(function () {
  'use strict';
  const En = window.En = window.En || {};
  const SVGNS = 'http://www.w3.org/2000/svg';

  /** h('div.card#id', {onclick, class, 'data-x'}, ...children). Strings become text nodes; arrays flatten; null/false are skipped. */
  function mk(ns, sel, props) {
    const m = /^([a-zA-Z0-9]+)((?:[.#][\w-]+)*)$/.exec(sel); const el = ns ? document.createElementNS(SVGNS, m[1]) : document.createElement(m[1]);
    const rest = m[2].match(/[.#][\w-]+/g) || []; const cls = [];
    for (const r of rest) { if (r[0] === '.') cls.push(r.slice(1)); else el.id = r.slice(1); }
    if (cls.length) el.setAttribute('class', cls.join(' '));
    if (props) for (const k in props) {
      const v = props[k]; if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.setAttribute('class', (el.getAttribute('class') ? el.getAttribute('class') + ' ' : '') + v);
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
    return el;
  }
  function add(el, kids) {
    for (const c of kids) { if (c === null || c === undefined || c === false) continue; if (Array.isArray(c)) add(el, c); else el.appendChild(c.nodeType ? c : document.createTextNode(String(c))); }
    return el;
  }
  const h = (sel, props, ...kids) => { if (props && (props.nodeType || typeof props === 'string' || Array.isArray(props))) { kids.unshift(props); props = null; } return add(mk(false, sel, props), kids); };
  const s = (sel, props, ...kids) => { if (props && (props.nodeType || typeof props === 'string' || Array.isArray(props))) { kids.unshift(props); props = null; } return add(mk(true, sel, props), kids); };
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const U = En.util;
  const fmt = {
    int: (n) => Math.round(n).toLocaleString('en-US'),
    bytes: (n) => (n < 10000 ? Math.round(n).toLocaleString('en-US') + ' B' : n < 1e6 ? (n / 1000).toFixed(1) + ' kB' : (n / 1e6).toFixed(2) + ' MB'),
    pct: (x, d) => (x * 100).toFixed(d === undefined ? 1 : d) + '%',
    ms: (t) => (t < 1 ? t.toFixed(2) : t < 10 ? t.toFixed(1) : Math.round(t).toLocaleString('en-US')) + ' ms',
    rate: (bytesPerSec) => { const m = bytesPerSec / 1e6; return (m >= 100 ? Math.round(m) : m >= 10 ? m.toFixed(1) : m.toFixed(2)) + ' MB/s'; },
    hex: (u8, max) => { const t = U.hex(max && u8.length > max ? u8.subarray(0, max) : u8); return max && u8.length > max ? t + '…' : t; },
    hex32: (w) => (w >>> 0).toString(16).padStart(8, '0'),
    bits: (v, n) => v.toString(2).padStart(n, '0'),
  };
  function groupHex(hexstr, n) { const out = []; for (let i = 0; i < hexstr.length; i += n) out.push(hexstr.slice(i, i + n)); return out.join(' '); }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const idle = () => new Promise((r) => setTimeout(r, 0));
  const debounce = (fn, ms) => { let t; return function () { const a = arguments, c = this; clearTimeout(t); t = setTimeout(() => fn.apply(c, a), ms); }; };
  const reduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- theme
  const theme = {
    get() { return document.documentElement.getAttribute('data-theme') || (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'); },
    set(t) { document.documentElement.setAttribute('data-theme', t); try { localStorage.setItem('entropy-theme', t); } catch (e) { /* storage blocked: fine */ } window.dispatchEvent(new Event('entropy:theme')); },
    init() { let t = null; try { t = localStorage.getItem('entropy-theme'); } catch (e) { /* ignore */ } if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t); },
    toggle() { theme.set(theme.get() === 'dark' ? 'light' : 'dark'); },
  };
  /** Read a CSS custom property as a string (for canvas drawing). */
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  let toastTimer = 0;
  function toast(msg) { const t = document.getElementById('toast'); if (!t) return; t.textContent = msg; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2200); }

  /**
   * A play/step/reset controller for animations. steps = number of states (0..steps-1). onChange(i) renders state i.
   * Returns { el (controls), set(i), get(), stop(), setSteps(n) }.
   */
  function player(opts) {
    let i = 0, steps = opts.steps || 0, timer = 0, playing = false, speed = opts.speed || 1;
    const label = h('span.pl-count', { 'aria-live': 'off' });
    const bPlay = h('button.btn.sm', { type: 'button', 'aria-label': 'Play' }, 'Play');
    const bPrev = h('button.btn.sm.ghost', { type: 'button', 'aria-label': 'Step back', title: 'Step back' }, '◀');
    const bNext = h('button.btn.sm.ghost', { type: 'button', 'aria-label': 'Step forward', title: 'Step forward' }, '▶');
    const bReset = h('button.btn.sm.ghost', { type: 'button', 'aria-label': 'Restart' }, 'Reset');
    const range = h('input.pl-range', { type: 'range', min: 0, max: Math.max(0, steps - 1), value: 0, 'aria-label': opts.label || 'Step' });
    const spd = h('select.pl-speed', { 'aria-label': 'Speed' }, [['0.5', 'slow'], ['1', 'normal'], ['2', 'fast'], ['5', 'faster']].map(([v, t]) => h('option', { value: v, selected: v === String(speed) }, t)));
    const el = h('div.player', bReset, bPrev, bPlay, bNext, range, label, spd);
    function render() { range.max = Math.max(0, steps - 1); range.value = i; label.textContent = (steps ? i : 0) + ' / ' + Math.max(0, steps - 1); bPlay.textContent = playing ? 'Pause' : 'Play'; bPlay.setAttribute('aria-label', playing ? 'Pause' : 'Play'); opts.onChange(i); }
    function set(n) { i = Math.max(0, Math.min(steps - 1, n)); render(); }
    function stop() { playing = false; clearTimeout(timer); bPlay.textContent = 'Play'; bPlay.setAttribute('aria-label', 'Play'); }
    function tick() { if (!playing) return; if (i >= steps - 1) { stop(); return; } i++; render(); timer = setTimeout(tick, (opts.delay || 700) / speed); }
    bPlay.onclick = () => { if (playing) { stop(); return; } if (i >= steps - 1) i = 0; playing = true; render(); timer = setTimeout(tick, (opts.delay || 700) / speed); };
    bNext.onclick = () => { stop(); set(i + 1); }; bPrev.onclick = () => { stop(); set(i - 1); }; bReset.onclick = () => { stop(); set(0); };
    range.oninput = () => { stop(); set(+range.value); }; spd.onchange = () => { speed = +spd.value; };
    return { el, set, get: () => i, stop, setSteps(n, keep) { steps = n; if (!keep || i >= n) i = 0; render(); }, isPlaying: () => playing };
  }

  /** Canvas helper: size to its CSS box at device pixel ratio; returns {ctx, w, h}. */
  function fitCanvas(cv, hCss) {
    const dpr = Math.min(2, window.devicePixelRatio || 1), w = Math.max(10, Math.floor(cv.clientWidth)), hh = hCss || Math.max(10, Math.floor(cv.clientHeight));
    if (cv.width !== Math.floor(w * dpr) || cv.height !== Math.floor(hh * dpr)) { cv.width = Math.floor(w * dpr); cv.height = Math.floor(hh * dpr); }
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); return { ctx, w, h: hh };
  }
  /** A labelled hex/bytes block that shows a copy button. */
  function copyBtn(getText) { return h('button.ib.mini', { type: 'button', 'aria-label': 'Copy', title: 'Copy', onclick: () => { const t = getText(); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast('Copied'), () => toast('Copy is not available here')); } }, h('span.cp', '⧉')); }

  En.ui = { h, s, $, $$, fmt, groupHex, sleep, nextFrame, idle, debounce, reduced, theme, css, toast, player, fitCanvas, copyBtn };
  En.tabs = En.tabs || {};
})();
