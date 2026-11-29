/* LOOM - picker.js : colour picker popover (saturation/value square, hue, alpha, hex, document swatches). */
(function () {
  'use strict';
  const L = (window.Loom = window.Loom || {});
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const hex2rgb = (h) => { h = String(h).replace('#', ''); if (h.length === 3) h = h.replace(/./g, '$&$&'); const n = parseInt(h, 16) || 0; return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const rgb2hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
  function rgb2hsv(r, g, b) {
    r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; let h = 0;
    if (d) h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, mx ? d / mx : 0, mx];
  }
  function hsv2rgb(h, s, v) {
    const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return [f(5) * 255, f(3) * 255, f(1) * 255];
  }
  let current = null;
  function close() { if (current) { const c = current; current = null; c.el.remove(); document.removeEventListener('pointerdown', c.away, true); document.removeEventListener('keydown', c.key, true); if (c.opts.onClose) c.opts.onClose(); } }

  /** opts: {color, alpha, swatches[], onChange(color, alpha, final), onClose} */
  function open(anchor, opts) {
    close();
    const el = document.createElement('div'); el.className = 'picker'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Colour picker');
    el.innerHTML = '<div class="sv" tabindex="0" aria-label="Saturation and brightness"><i class="knob"></i></div><div class="bar hue" tabindex="0" aria-label="Hue"><i class="knob"></i></div><div class="bar alpha" tabindex="0" aria-label="Opacity"><i class="knob"></i></div>' +
      '<div class="prow"><div class="field wide"><label>#</label><input class="hexin" maxlength="7" spellcheck="false" aria-label="Hex colour"></div><div class="field" style="flex:0 0 76px"><input class="alin" aria-label="Alpha percent" style="text-align:right"><span class="unit">%</span></div></div><div class="swatches"></div>';
    document.body.appendChild(el);
    const sv = el.querySelector('.sv'), hue = el.querySelector('.hue'), alpha = el.querySelector('.alpha'), hexin = el.querySelector('.hexin'), alin = el.querySelector('.alin'), sw = el.querySelector('.swatches');
    let [h, s, v] = rgb2hsv(...hex2rgb(opts.color || '#000000')), a = opts.alpha === undefined ? 1 : opts.alpha;
    const color = () => rgb2hex(...hsv2rgb(h, s, v));
    const paint = (skipHex) => {
      const c = color(); sv.style.setProperty('--hue', rgb2hex(...hsv2rgb(h, 1, 1)));
      sv.firstChild.style.left = s * 100 + '%'; sv.firstChild.style.top = (1 - v) * 100 + '%';
      hue.firstChild.style.left = (h / 360) * 100 + '%'; alpha.style.setProperty('--cur', c); alpha.firstChild.style.left = a * 100 + '%';
      if (!skipHex) hexin.value = c.toUpperCase(); alin.value = Math.round(a * 100);
    };
    const emit = (final) => { if (opts.onChange) opts.onChange(color(), a, final); };
    const drag = (node, fn) => {
      node.addEventListener('pointerdown', (e) => {
        e.preventDefault(); node.setPointerCapture(e.pointerId);
        const go = (ev) => { const r = node.getBoundingClientRect(); fn(clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)); paint(); emit(false); };
        go(e);
        const up = () => { node.removeEventListener('pointermove', go); node.removeEventListener('pointerup', up); node.removeEventListener('pointercancel', up); emit(true); };
        node.addEventListener('pointermove', go); node.addEventListener('pointerup', up); node.addEventListener('pointercancel', up);
      });
    };
    drag(sv, (x, y) => { s = x; v = 1 - y; }); drag(hue, (x) => { h = x * 359.999; }); drag(alpha, (x) => { a = Math.round(x * 100) / 100; });
    hexin.addEventListener('change', () => { let t = hexin.value.trim(); if (!t.startsWith('#')) t = '#' + t; if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(t)) { [h, s, v] = rgb2hsv(...hex2rgb(t)); paint(); emit(true); } else paint(); });
    alin.addEventListener('change', () => { a = clamp((parseFloat(alin.value) || 0) / 100, 0, 1); paint(); emit(true); });
    for (const c of (opts.swatches || []).slice(0, 16)) {
      const b = document.createElement('button'); b.type = 'button'; b.style.background = c; b.title = c; b.setAttribute('aria-label', 'Use ' + c);
      b.onclick = () => { [h, s, v] = rgb2hsv(...hex2rgb(c)); paint(); emit(true); }; sw.appendChild(b);
    }
    if (!sw.children.length) sw.remove();
    paint();
    // position beside the anchor, kept inside the viewport
    const r = anchor.getBoundingClientRect(), w = 244, ph = el.offsetHeight;
    let x = r.left - w - 12; if (x < 8) x = Math.min(window.innerWidth - w - 8, r.right + 12);
    el.style.left = Math.max(8, x) + 'px'; el.style.top = clamp(r.top - 30, 8, Math.max(8, window.innerHeight - ph - 8)) + 'px';
    const away = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) close(); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', key, true);
    current = { el, away, key, opts };
    return { close };
  }
  L.picker = { open, close, hex2rgb, rgb2hex, isOpen: () => !!current };
})();
