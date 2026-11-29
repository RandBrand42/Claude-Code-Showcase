/**
 * Aether / ui.js - tiny DOM helpers (sliders, toggles, segmented controls), the hand-drawn icon set and the preset glyphs.
 */
(function (g) {
  'use strict';
  const A = g.Aether = g.Aether || {};
  const svg = (inner) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + inner + '</svg>';
  const ICON = {
    scene: svg('<path d="M3 8l9-5 9 5v8l-9 5-9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>'),
    object: svg('<circle cx="12" cy="12" r="8.5"/><path d="M5 9.5c3 1.5 11 1.5 14 0M5.5 15.5c3-1.4 10-1.4 13 0"/>'),
    sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1"/>'),
    camera: svg('<path d="M4 8h3.5l1.7-2.5h5.6L16.5 8H20v11H4z"/><circle cx="12" cy="13.4" r="3.6"/>'),
    sliders: svg('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
    download: svg('<path d="M12 3.5v11M7.5 10.5L12 15l4.5-4.5M4.5 19.5h15"/>'),
    reset: svg('<path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5M4.5 4v4.5H9"/>'),
    pause: svg('<path d="M8 5v14M16 5v14"/>'),
    play: svg('<path d="M7 4.5l12 7.5-12 7.5z"/>'),
    focus: svg('<circle cx="12" cy="12" r="3"/><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>'),
    help: svg('<circle cx="12" cy="12" r="9"/><path d="M9.2 9.3a3 3 0 1 1 4.3 2.7c-.9.5-1.5 1-1.5 2M12 17.3v.2"/>'),
    panel: svg('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M14.5 4.5v15"/>'),
    cube: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12L4 7.5M12 12v9"/>'),
  };

  const PRESET_GLYPH = {
    cornell: '<svg viewBox="0 0 160 52" preserveAspectRatio="xMidYMid slice"><rect width="160" height="52" fill="#1a1612"/><path d="M26 6h108l-14 10H40z" fill="#d9d2c4" opacity=".85"/><path d="M26 6l14 10v28L26 52z" fill="#b3251f"/><path d="M134 6l-14 10v28l14 8z" fill="#2f8f3f"/><path d="M40 16h80v28H40z" fill="#c9c2b4"/><rect x="62" y="1" width="36" height="3" rx="1" fill="#fff1dc"/><rect x="54" y="24" width="18" height="20" fill="#e6e0d3"/><circle cx="92" cy="38" r="8" fill="none" stroke="#bfe0f2" stroke-width="1.5"/></svg>',
    garden: '<svg viewBox="0 0 160 52" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="gg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5b94cf"/><stop offset="1" stop-color="#cfe0ea"/></linearGradient></defs><rect width="160" height="30" fill="url(#gg)"/><rect y="30" width="160" height="22" fill="#a8b09a"/><circle cx="42" cy="34" r="10" fill="#1fbf6a" opacity=".8"/><circle cx="76" cy="31" r="13" fill="none" stroke="#e8f6ff" stroke-width="2"/><circle cx="108" cy="36" r="8" fill="#f0a420" opacity=".85"/><ellipse cx="130" cy="42" rx="14" ry="5" fill="none" stroke="#3a7bff" stroke-width="3"/><circle cx="140" cy="8" r="5" fill="#fff6d8"/></svg>',
    studio: '<svg viewBox="0 0 160 52" preserveAspectRatio="xMidYMid slice"><rect width="160" height="52" fill="#0d0d10"/><rect y="34" width="160" height="18" fill="#17181c"/><circle cx="52" cy="29" r="15" fill="#c9ccd2"/><circle cx="47" cy="23" r="4" fill="#fff" opacity=".8"/><ellipse cx="96" cy="39" rx="17" ry="6" fill="none" stroke="#e6b24c" stroke-width="5"/><circle cx="126" cy="31" r="12" fill="#d1713f"/><rect x="4" y="6" width="24" height="9" rx="1.5" fill="#e8f0ff"/><rect x="132" y="6" width="22" height="9" rx="1.5" fill="#ffd9a6"/></svg>',
    courtyard: '<svg viewBox="0 0 160 52" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a3358"/><stop offset=".55" stop-color="#e0764a"/><stop offset="1" stop-color="#f6b66a"/></linearGradient></defs><rect width="160" height="52" fill="url(#cg)"/><circle cx="120" cy="26" r="7" fill="#ffe7b0"/><rect x="0" y="22" width="160" height="30" fill="#8c6b52"/><rect x="0" y="14" width="160" height="12" fill="#c79b78"/><rect x="18" y="12" width="10" height="26" fill="#d9b58f"/><circle cx="62" cy="38" r="9" fill="#f0b94d"/><rect x="84" y="32" width="12" height="12" rx="2" fill="#b3141a"/><circle cx="108" cy="40" r="6" fill="none" stroke="#ffe9d2" stroke-width="1.6"/></svg>',
  };

  const clamp01 = (v, a, b) => Math.min(1, Math.max(0, (v - a) / (b - a)));
  function el(tag, attrs, html) {
    const e = document.createElement(tag);
    if (attrs) for (const k in attrs) { if (k === 'class') e.className = attrs[k]; else if (k === 'text') e.textContent = attrs[k]; else e.setAttribute(k, attrs[k]); }
    if (html != null) e.innerHTML = html;
    return e;
  }
  /** Labelled range slider. Returns {root, input, set(v)}. */
  function slider(o) {
    const id = 'sl-' + Math.random().toString(36).slice(2, 8);
    const root = el('div', { class: 'row' });
    const label = el('label', { for: id, text: o.label });
    const input = el('input', { type: 'range', id, min: o.min, max: o.max, step: o.step || 'any' });
    const out = el('output', { for: id });
    const paint = () => { input.style.setProperty('--p', (clamp01(+input.value, +o.min, +o.max) * 100) + '%'); out.textContent = o.fmt ? o.fmt(+input.value) : (+input.value).toFixed(2); };
    input.value = o.value; paint();
    input.addEventListener('input', () => { paint(); o.onInput && o.onInput(+input.value); });
    root.append(label, input, out);
    return { root, input, set(v) { input.value = v; paint(); } };
  }
  function toggle(o) {
    const lab = el('label', { class: 'toggle' });
    const input = el('input', { type: 'checkbox' }); input.checked = !!o.checked;
    lab.append(el('span', { text: o.label }), input, el('i'));
    input.addEventListener('change', () => o.onChange && o.onChange(input.checked));
    return { root: lab, input, set(v) { input.checked = !!v; } };
  }
  function seg(o) {
    const root = el('div', { class: 'seg' + (o.mt ? ' mt' : ''), role: 'group', 'aria-label': o.label || '' });
    const btns = o.options.map((op) => {
      const b = el('button', { type: 'button', text: op.label, 'aria-pressed': 'false', title: op.title || '' });
      b.addEventListener('click', () => { o.onChange(op.v); });
      root.append(b); return [op.v, b];
    });
    const set = (v) => btns.forEach(([k, b]) => b.setAttribute('aria-pressed', String(k === v)));
    set(o.value);
    return { root, set };
  }
  function button(label, icon, cls, onClick, title) {
    const b = el('button', { type: 'button', class: 'btn ' + (cls || ''), title: title || '' }, (icon ? ICON[icon] : '') + '<span>' + label + '</span>');
    b.addEventListener('click', onClick); return b;
  }
  function section(title, icon, tag) {
    const s = el('section', { class: 'sec' });
    const h = el('h3', null, (icon ? ICON[icon] : '') + '<span>' + title + '</span>' + (tag ? '<span class="tag">' + tag + '</span>' : ''));
    s.append(h); return { root: s, head: h };
  }
  A.UI = { ICON, PRESET_GLYPH, el, slider, toggle, seg, button, section };
})(typeof self !== 'undefined' ? self : globalThis);
