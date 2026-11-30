/* PARLOR - voucher.js : cash-out vouchers. Draws the thermal-paper ticket (one SVG, used on screen and for "Save as image"), runs the ticket printer
 * (slot, stepped paper feed, ratchet sound, confirm chime), the Voucher box drawer (grid, filter, sort, enlarge, redeem, delete, export, clear), the
 * confirm dialog, and P.voucher.attach() which puts a "Cash out" button into a game. All the rules (serials, barcode, rarity, redeem-once store,
 * per-game summaries) live in voucher-core.js. Play credits only: a voucher has no cash value. */
(function () {
  'use strict';
  const P = window.Parlor, V = P.voucher; if (!V || !V.createStore) return;
  const $ = P.$, el = P.el, sfx = P.sfx, fmt = V.fmt;
  const snd = (name, a, b) => { try { if (sfx && sfx[name]) sfx[name](a, b); } catch (e) { /* sound is optional */ } };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------------------------------------------------------------- storage (falls back to memory if the browser blocks localStorage) */
  const mem = new Map(); let useMem = false;
  const storage = {
    getItem(k) { if (!useMem) { try { return localStorage.getItem(k); } catch (e) { useMem = true; } } return mem.has(k) ? mem.get(k) : null; },
    setItem(k, v) { if (!useMem) { try { localStorage.setItem(k, v); return; } catch (e) { useMem = true; } } mem.set(k, String(v)); },
  };
  const box = (V.box = V.createStore(storage));
  const subs = new Set();
  const emit = () => { paintBadge(); subs.forEach((f) => { try { f(); } catch (e) { console.error(e); } }); };
  V.onChange = (f) => { subs.add(f); return () => subs.delete(f); };
  function paintBadge() { const n = box.load().length, b = $('#voucherCount'), btn = $('#voucherBtn'); if (b) { b.textContent = n > 99 ? '99+' : String(n); b.hidden = n === 0; } if (btn) btn.setAttribute('aria-label', 'Voucher box, ' + n + (n === 1 ? ' voucher' : ' vouchers')); }

  /* ---------------------------------------------------------------- the ticket */
  const MONO = "'Cascadia Mono','Consolas','SF Mono','Menlo','Courier New',monospace", INK = '#2a251f', INK2 = '#6e6454', RED = '#b3261e', W = 320;
  const FOIL = [
    { n: 'Bronze', stops: ['#f7c59a', '#b4662b', '#7a431b', '#e9a46b'], ink: '#8a4a1c' },
    { n: 'Silver', stops: ['#ffffff', '#a7b0bd', '#6a7482', '#e8edf3'], ink: '#5d6573' },
    { n: 'Gold', stops: ['#fff3b0', '#e8ad2d', '#9a6a12', '#ffe27a'], ink: '#8a5d0c' },
    { n: 'Platinum', stops: ['#e9fbff', '#8fe3ff', '#b79cff', '#ffd1f0', '#8fe3ff'], ink: '#4a5d9a' },
    { n: 'Dragon', stops: ['#ff4b2b', '#ffd35a', '#b13cff', '#2cf0ff', '#ff4b2b'], ink: '#a3201a' },
  ];
  V.FOIL = FOIL;
  const ICONS = {
    blackjack: '<rect x="3.5" y="2.5" width="11" height="16" rx="2"/><rect x="9.5" y="6" width="11" height="16" rx="2" fill="#fcf7e6"/><text x="15" y="18" font-size="9" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none" font-family="Georgia,serif">A</text>',
    slots: '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M8.8 5v14M15.2 5v14"/><circle cx="5.6" cy="12" r="1.5" fill="currentColor"/><path d="M12 10.3l1.6 1.7-1.6 1.7-1.6-1.7z" fill="currentColor"/><circle cx="18.4" cy="12" r="1.5" fill="currentColor"/>',
    poker: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v3.4M12 17.6V21M3 12h3.4M17.6 12H21" stroke-width="2.6"/>',
    chess: '<path d="M6.5 21h11M7.5 21v-3h9v3M8.4 18l.9-8h5.4l.9 8M7 10V4h2.6v2h1.4V4h2v2h1.4V4H17v6z"/>',
    checkers: '<ellipse cx="12" cy="8" rx="7" ry="3.4"/><path d="M5 8v4c0 1.9 3.1 3.4 7 3.4s7-1.5 7-3.4V8M5 12.6v4c0 1.9 3.1 3.4 7 3.4s7-1.5 7-3.4v-4"/>',
    solitaire: '<path d="M12 2.5C12 2.5 3.5 9 3.5 14a4.3 4.3 0 0 0 7.6 2.7L10 21.5h4l-1.1-4.8A4.3 4.3 0 0 0 20.5 14C20.5 9 12 2.5 12 2.5z"/>',
  };
  const iconSVG = (game, size, color) => '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" fill="none" stroke="' + (color || 'currentColor') + '" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[game] || ICONS.slots) + '</svg>';
  V.iconSVG = iconSVG;
  // paper grain: a small repeating tile of speckles and fibres (a pattern is much cheaper to draw than a turbulence filter, on screen and in the PNG)
  const GRAIN = (() => { const r = V.mulberry(77); let o = ''; for (let i = 0; i < 46; i++) o += '<rect x="' + (r() * 27).toFixed(1) + '" y="' + (r() * 27).toFixed(1) + '" width="' + (r() < 0.35 ? 2.4 : 1) + '" height="1" fill="#6b5320" opacity="' + (0.07 + r() * 0.15).toFixed(2) + '"/>'; for (let i = 0; i < 5; i++) o += '<rect x="0" y="' + (r() * 27).toFixed(1) + '" width="28" height=".6" fill="#fff" opacity="' + (0.1 + r() * 0.12).toFixed(2) + '"/>'; return o; })();
  let uid = 0;
  const when = (iso) => iso.slice(0, 10) + ' ' + iso.slice(11, 16) + 'Z';

  /** the ticket as one standalone SVG string. o: { animate } shimmers the foil edge (not in thumbnails) */
  function ticketSVG(v, o) {
    o = o || {}; const id = 'vt' + ++uid, G = V.GAMES[v.game] || V.GAMES.slots, ti = V.tier(v), F = FOIL[ti], credit = v.kind === 'credits';
    const lines = v.lines.slice(0, 8), n = lines.length;
    const yR2 = 174, y0 = 196, yR3 = n ? y0 + (n - 1) * 18 + 14 : 188, yB = yR3 + 14, yBe = yB + 46, yP = yBe + 28, yQ = yP + 16, yL = yQ + 53 + 15, H = yL + 12 + 28;
    // outline: flat top, notched sides (big notches at the perforation), torn zig-zag bottom
    const notches = []; for (let y = 28; y < H - 30; y += 26) if (Math.abs(y - yP) > 20 && Math.abs(y - yR2) > 0) notches.push([y, 4]); notches.push([yP, 9]); notches.sort((a, b) => a[0] - b[0]);
    let d = 'M0 0H' + W; for (const [y, r] of notches) d += 'V' + (y - r) + 'A' + r + ' ' + r + ' 0 0 0 ' + W + ' ' + (y + r); d += 'V' + (H - 9);
    for (let x = W; x > 0; x -= 10) d += 'L' + (x - 5) + ' ' + H + 'L' + (x - 10) + ' ' + (H - 9);
    for (let i = notches.length - 1; i >= 0; i--) { const [y, r] = notches[i]; d += 'V' + (y + r) + 'A' + r + ' ' + r + ' 0 0 0 0 ' + (y - r); } d += 'Z';
    // barcode (vector rects, runs of bars) and the QR-like block
    const bc = V.code128(v.serial).modules, QZ = 10, total = bc.length + QZ * 2, mw = 272 / total; let bars = '';
    for (let i = 0; i < bc.length;) { if (!bc[i]) { i++; continue; } let j = i; while (j < bc.length && bc[j]) j++; bars += '<rect x="' + (24 + (QZ + i) * mw).toFixed(2) + '" y="' + yB + '" width="' + ((j - i) * mw + 0.08).toFixed(2) + '" height="46"/>'; i = j; }
    const qr = V.qrLike(v.serial); let qrs = ''; const cell = 53 / 21;
    for (let r = 0; r < 21; r++) for (let c = 0; c < 21;) { if (!qr[r][c]) { c++; continue; } let k = c; while (k < 21 && qr[r][k]) k++; qrs += '<rect x="' + (24 + c * cell).toFixed(2) + '" y="' + (yQ + r * cell).toFixed(2) + '" width="' + ((k - c) * cell + 0.1).toFixed(2) + '" height="' + (cell + 0.1).toFixed(2) + '"/>'; c = k; }
    const vs = fmt(v.value), vfs = Math.min(42, Math.floor(272 / (vs.length * 0.62)));
    const rows = lines.map((l, i) => { const k = l.indexOf(': '), a = k > 0 ? l.slice(0, k) : l, b = k > 0 ? l.slice(k + 2) : ''; return '<text x="24" y="' + (y0 + i * 18) + '">' + esc(a) + '</text>' + (b ? '<text x="296" y="' + (y0 + i * 18) + '" text-anchor="end" font-weight="700">' + esc(b) + '</text>' : ''); }).join('');
    const stops = F.stops.map((c, i) => '<stop offset="' + (i / (F.stops.length - 1)).toFixed(2) + '" stop-color="' + c + '"/>').join('');
    const anim = o.animate && !P.reduced && ti >= 2 ? '<animateTransform attributeName="gradientTransform" type="rotate" from="0 .5 .5" to="360 .5 .5" dur="' + (ti >= 4 ? 3 : 6) + 's" repeatCount="indefinite"/>' : '';
    const hl = 'Voucher ' + v.serial + ', ' + G.name + ', ' + fmt(v.value) + (credit ? ' play credits' : ' ' + G.label.toLowerCase()) + ', ' + F.n + (v.redeemed ? ', redeemed' : '');
    const sv = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(hl) + '" font-family="' + MONO + '">'
      + '<defs><linearGradient id="' + id + 'p" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fcf7e6"/><stop offset="1" stop-color="#eee3c2"/></linearGradient>'
      + '<linearGradient id="' + id + 'f" x1="0" y1="0" x2="1" y2="1">' + stops + anim + '</linearGradient>'
      + '<linearGradient id="' + id + 'c" x1="0" y1="0" x2="0" y2="1"><stop offset=".82" stop-color="#6b5320" stop-opacity="0"/><stop offset="1" stop-color="#6b5320" stop-opacity=".2"/></linearGradient>'
      + '<linearGradient id="' + id + 's" x1="0" y1="0" x2="1" y2=".35"><stop offset="0" stop-color="#fff" stop-opacity=".0"/><stop offset=".42" stop-color="#fff" stop-opacity=".0"/><stop offset=".5" stop-color="#fff" stop-opacity=".38"/><stop offset=".58" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".09"/></linearGradient>'
      + '<linearGradient id="' + id + 'w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a2a08" stop-opacity="0"/><stop offset="1" stop-color="#3a2a08" stop-opacity=".34"/></linearGradient>'
      + '<pattern id="' + id + 'n" width="28" height="28" patternUnits="userSpaceOnUse">' + GRAIN + '</pattern>'
      + '<clipPath id="' + id + 'k"><path d="' + d + '"/></clipPath></defs>'
      + '<path d="' + d + '" fill="url(#' + id + 'p)"/>'
      + '<g clip-path="url(#' + id + 'k)"><rect width="' + W + '" height="' + H + '" fill="url(#' + id + 'n)"/><rect width="' + W + '" height="' + H + '" fill="url(#' + id + 'c)"/>'
      + '<g class="v3d"><rect width="' + W + '" height="' + H + '" fill="url(#' + id + 's)"/><rect y="' + (H - 38) + '" width="' + W + '" height="38" fill="url(#' + id + 'w)"/><rect x="0" y="0" width="12" height="' + H + '" fill="#fff" opacity=".18"/></g>'
      + '<g fill="' + INK + '">'
      + '<g transform="translate(22 20) scale(1.5)" color="' + INK + '" fill="none" stroke="' + INK + '" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[v.game] || ICONS.slots) + '</g>'
      + '<text x="66" y="35" font-size="17" font-weight="800" letter-spacing="4">PARLOR</text><text x="66" y="51" font-size="9.5" letter-spacing="2.4" fill="' + INK2 + '">PLAY VOUCHER</text>'
      + '<text x="296" y="34" font-size="11" font-weight="800" letter-spacing="1.6" text-anchor="end" fill="' + F.ink + '">' + F.n.toUpperCase() + '</text><text x="296" y="50" font-size="9.5" letter-spacing="1.6" text-anchor="end" fill="' + INK2 + '">' + G.short + '</text>'
      + '<line x1="24" x2="296" y1="72" y2="72" stroke="' + INK2 + '" stroke-width="1" stroke-dasharray="4 3"/>'
      + '<text x="160" y="96" font-size="10" letter-spacing="3.4" text-anchor="middle" fill="' + INK2 + '">' + G.label + '</text>'
      + '<text x="160" y="138" font-size="' + vfs + '" font-weight="800" text-anchor="middle">' + vs + '</text>'
      + '<text x="160" y="160" font-size="11" text-anchor="middle" fill="' + INK2 + '">' + esc(V.clip(v.headline, 40)) + '</text>'
      + '<line x1="24" x2="296" y1="' + yR2 + '" y2="' + yR2 + '" stroke="' + INK2 + '" stroke-width="1" stroke-dasharray="4 3"/>'
      + '<g font-size="12">' + rows + '</g>'
      + '<line x1="24" x2="296" y1="' + yR3 + '" y2="' + yR3 + '" stroke="' + INK2 + '" stroke-width="1" stroke-dasharray="4 3"/>'
      + '<g>' + bars + '</g><text x="160" y="' + (yBe + 15) + '" font-size="11" letter-spacing="2.6" text-anchor="middle">' + v.serial + '</text>'
      + '<line x1="14" x2="306" y1="' + yP + '" y2="' + yP + '" stroke="' + INK2 + '" stroke-width="1.2" stroke-dasharray="1.5 4" stroke-linecap="round"/>'
      + '<g>' + qrs + '</g>'
      + '<g font-size="9.5" fill="' + INK2 + '"><text x="92" y="' + (yQ + 10) + '">ISSUED  ' + when(v.issued) + '</text><text x="92" y="' + (yQ + 25) + '">GAME    ' + G.name.toUpperCase() + '</text><text x="92" y="' + (yQ + 40) + '">RARITY  ' + F.n.toUpperCase() + '</text><text x="92" y="' + (yQ + 54) + '">TYPE    ' + (credit ? 'CREDIT' : 'COLLECTIBLE') + '</text></g>'
      + '<text x="160" y="' + yL + '" font-size="8.8" font-weight="800" letter-spacing="1.1" text-anchor="middle">PLAY CREDITS - NO CASH VALUE</text>'
      + '<text x="160" y="' + (yL + 12) + '" font-size="7.4" letter-spacing=".6" text-anchor="middle" fill="' + INK2 + '">' + (credit ? 'REDEEM ONCE IN THE PARLOR VOUCHER BOX' : 'COLLECTIBLE ONLY - NOT REDEEMABLE FOR CREDITS') + '</text>'
      + '</g>'
      + (v.redeemed ? '<g transform="rotate(-13 160 118)" opacity=".86"><rect x="66" y="93" width="188" height="42" rx="5" fill="rgba(252,247,230,.55)" stroke="' + RED + '" stroke-width="3"/><text x="160" y="124" font-size="25" font-weight="900" letter-spacing="3" text-anchor="middle" fill="' + RED + '">REDEEMED</text></g>' : '')
      + '</g><path d="' + d + '" fill="none" stroke="url(#' + id + 'f)" stroke-width="3.2" stroke-linejoin="round"/><path d="' + d + '" fill="none" stroke="rgba(255,255,255,.5)" stroke-width=".7" transform="translate(0 .6)"/></svg>';
    return { svg: sv, w: W, h: H };
  }
  V.ticketSVG = ticketSVG;
  function ticketEl(v, o) { const t = ticketSVG(v, o), d = el('div', 'vtix'); d.dataset.tier = V.tier(v); d.dataset.game = v.game; d.style.aspectRatio = t.w + ' / ' + t.h; d.innerHTML = t.svg; return d; }
  V.ticketEl = ticketEl;

  /** renders the ticket to a PNG Blob (2x, on a transparent canvas with a soft shadow) */
  V.pngBlob = function (v, scale) {
    scale = scale || 2; const t = ticketSVG(v, {}), M = 18;
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(new Blob([t.svg], { type: 'image/svg+xml;charset=utf-8' })), img = new Image();
      img.onload = () => { try { const c = document.createElement('canvas'); c.width = Math.round((t.w + M * 2) * scale); c.height = Math.round((t.h + M * 2) * scale); const x = c.getContext('2d'); x.shadowColor = 'rgba(0,0,0,.38)'; x.shadowBlur = 16 * scale; x.shadowOffsetY = 7 * scale; x.drawImage(img, M * scale, M * scale, t.w * scale, t.h * scale); URL.revokeObjectURL(url); c.toBlob((b) => (b ? res(b) : rej(new Error('PNG encoding failed'))), 'image/png'); } catch (e) { URL.revokeObjectURL(url); rej(e); } };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('could not draw the ticket')); }; img.src = url;
    });
  };
  function download(blob, name) { const a = document.createElement('a'), url = URL.createObjectURL(blob); a.href = url; a.download = name; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000); }
  const fileOf = (v) => 'parlor-voucher-' + v.serial.toLowerCase() + '.png';
  async function saveImage(v) { try { const b = await V.pngBlob(v, 2); download(b, fileOf(v)); P.toast('Saved ' + fileOf(v)); } catch (e) { console.warn(e); P.toast('Could not save the image here'); } }

  /* ---------------------------------------------------------------- layers: modal stack, focus trap, Esc */
  const stack = [];
  const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  function openLayer(node, o) {
    o = o || {}; const layer = { node, onClose: o.onClose, prev: document.activeElement }; document.body.appendChild(node); stack.push(layer); document.body.classList.add('vopen');
    requestAnimationFrame(() => { if (!layer.node.isConnected) return; const f = (o.focus && node.querySelector(o.focus)) || node.querySelector(FOCUSABLE) || node; if (f) f.focus({ preventScroll: true }); });
    return layer;
  }
  function closeLayer(layer, why) {
    const i = stack.indexOf(layer); if (i < 0) return; stack.splice(i, 1); layer.node.remove(); if (!stack.length) document.body.classList.remove('vopen');
    if (layer.onClose) layer.onClose(why); const back = layer.prev; if (back && back.isConnected && back.focus) back.focus({ preventScroll: true }); else if (stack.length) { const top = stack[stack.length - 1].node, f = top.querySelector(FOCUSABLE); if (f) f.focus({ preventScroll: true }); }
  }
  addEventListener('keydown', (e) => {
    const top = stack[stack.length - 1]; if (!top) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeLayer(top, 'esc'); return; }
    if (e.key === 'Tab') { const f = Array.from(top.node.querySelectorAll(FOCUSABLE)).filter((x) => x.offsetParent !== null); if (!f.length) { e.preventDefault(); return; } const a = f[0], z = f[f.length - 1], cur = document.activeElement; if (!top.node.contains(cur)) { e.preventDefault(); a.focus(); } else if (e.shiftKey && cur === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && cur === z) { e.preventDefault(); a.focus(); } return; }
    e.stopPropagation();   // the game underneath must not react to keys while a voucher dialog is open (Space spins the slot, N deals a new solitaire game ...)
  }, true);

  /** a themed confirm dialog; resolves true or false. Cancel has the focus unless o.focusOk. */
  function confirmBox(o) {
    return new Promise((res) => {
      const m = el('div', 'vmodal vconfirm'); m.setAttribute('role', 'alertdialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-labelledby', 'vcT'); m.setAttribute('aria-describedby', 'vcB');
      m.innerHTML = '<div class="vpanel small"><h2 id="vcT">' + esc(o.title || 'Are you sure?') + '</h2><p id="vcB">' + esc(o.body || '') + '</p><div class="vact"><button type="button" class="btn" data-no>' + esc(o.cancel || 'Cancel') + '</button><button type="button" class="btn ' + (o.danger ? 'red' : 'gold') + '" data-yes>' + esc(o.ok || 'OK') + '</button></div></div>';
      let done = false; const fin = (v) => { if (done) return; done = true; res(v); };
      const layer = openLayer(m, { focus: o.focusOk ? '[data-yes]' : '[data-no]', onClose: () => fin(false) });
      m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-no]')) closeLayer(layer, 'no'); else if (e.target.closest('[data-yes]')) { fin(true); closeLayer(layer, 'yes'); } });
    });
  }
  V.confirm = confirmBox;

  /* ---------------------------------------------------------------- redeem and delete */
  const WHY = { 'already-redeemed': 'That voucher was already redeemed.', 'lost-race': 'Another tab redeemed this voucher first.', missing: 'That voucher is no longer in the box.', storage: 'Browser storage is unavailable, so nothing was redeemed.', 'not-redeemable': 'Score vouchers are collectibles only.' };
  /** redeems a credit voucher into the bank exactly once; the voucher is marked in storage first, the credits are added after. Returns true on success. */
  V.redeem = function (id) {
    const r = box.redeem(id); if (!r.ok) { P.toast(WHY[r.reason] || 'Could not redeem'); emit(); return false; }
    P.bank.add(r.voucher.value); snd('chips', 6); snd('win', 1); P.toast('Redeemed ' + fmt(r.voucher.value) + ' play credits'); emit(); return true;
  };
  async function deleteVoucher(v) {
    const lose = v.kind === 'credits' && !v.redeemed, ok = await confirmBox({ title: 'Delete this voucher?', body: v.serial + (lose ? ' still holds ' + fmt(v.value) + ' play credits. Deleting it throws those credits away.' : ' will be removed from your box.') + ' This cannot be undone.', ok: 'Delete', danger: true });
    if (!ok) return false; if (!box.remove(v.id)) { P.toast('Could not delete that voucher'); return false; } snd('deny'); P.toast('Voucher deleted'); emit(); return true;
  }

  /* ---------------------------------------------------------------- the printer (also used to enlarge a voucher) */
  /** shows the voucher in the printer overlay. o: { title, sub, actions: [{ label, cls, run(close) }], animate (default true), kicker } */
  V.showPrint = function (v, o) {
    o = o || {}; const animate = o.animate !== false, m = el('div', 'vmodal vprintm'); m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-labelledby', 'vpT'); m.setAttribute('aria-describedby', 'vpS');
    const tix = ticketEl(v, { animate: true }), credit = v.kind === 'credits', F = FOIL[V.tier(v)];
    m.innerHTML = '<div class="vpanel"><div class="vhead"><p class="vkick">' + esc(o.kicker || 'PARLOR VOUCHER PRINTER') + '</p><h2 id="vpT">' + esc(o.title || 'Voucher') + '</h2><p id="vpS" class="vsub">' + esc(o.sub || '') + '</p></div>'
      + '<div class="vprinter" aria-hidden="true"><span class="vled"></span><span class="vlabel">' + (animate ? 'PRINTING' : 'VOUCHER') + '</span><span class="vgrille"></span><div class="vslot"></div></div>'
      + '<div class="vfeed"><div class="vpaper"></div></div><p class="vnote" role="status" aria-live="polite"></p><div class="vact"></div></div>';
    $('.vpaper', m).appendChild(tix);
    const act = $('.vact', m), note = $('.vnote', m), led = $('.vled', m), lab = $('.vlabel', m), paper = $('.vpaper', m); let closed = false;
    const layer = openLayer(m, { focus: '.vact .btn', onClose: () => { closed = true; if (o.onClose) o.onClose(); } }); const close = () => closeLayer(layer, 'button');
    (o.actions || []).concat([{ label: 'Save as image', run: () => saveImage(v) }, { label: 'Close', run: close, close: true }]).forEach((a) => { const b = el('button', 'btn ' + (a.cls || ''), esc(a.label)); b.type = 'button'; b.addEventListener('click', () => { snd('click'); a.run(close); }); act.appendChild(b); });
    note.textContent = credit && !v.redeemed ? 'Credit voucher: redeem it once from the Voucher box. Score vouchers are collectibles only.' : '';
    const done = () => { if (closed) return; led.classList.remove('busy'); led.classList.add('ok'); lab.textContent = 'PRINTED'; paper.style.setProperty('--p', 1); paper.classList.add('done'); note.textContent = (credit ? (v.redeemed ? 'Redeemed voucher ' : 'Voucher printed: ') : 'Collectible voucher printed: ') + v.serial + ' (' + F.n + '). ' + (credit ? (v.redeemed ? '' : 'Redeem it once from the Voucher box.') : 'It cannot be redeemed for credits.'); };
    if (!animate || P.reduced) { paper.style.setProperty('--p', 1); paper.classList.add('instant'); done(); if (animate) { snd('click'); snd('crown'); } return layer; }
    paper.style.setProperty('--p', 0); led.classList.add('busy'); note.textContent = 'Printing voucher...'; snd('click');
    (async () => { const N = 16; await P.sleep(260); for (let i = 1; i <= N && !closed; i++) { paper.style.setProperty('--p', (i / N).toFixed(3)); paper.style.setProperty('--r', (i % 2 ? 0.35 : -0.3) + 'deg'); snd('tick', 0.8 + (i % 3) * 0.13); await P.sleep(86 + (i === N ? 120 : 0)); } if (closed) return; paper.style.setProperty('--r', '0deg'); done(); snd('crown'); if (credit) snd('chips', 3); })();
    return layer;
  };

  /* ---------------------------------------------------------------- the voucher box (drawer) */
  const ui = { filter: 'all', sort: 'new', limit: 24 };
  let boxLayer = null;
  const cmp = { new: (a, b) => Date.parse(b.issued) - Date.parse(a.issued), value: (a, b) => b.value - a.value || Date.parse(b.issued) - Date.parse(a.issued), rarity: (a, b) => V.tier(b) - V.tier(a) || b.value - a.value };
  function enlarge(v) {
    const credit = v.kind === 'credits', actions = [];
    if (credit && !v.redeemed) actions.push({ label: 'Redeem ' + fmt(v.value), cls: 'gold', run: (close) => { if (V.redeem(v.id)) close(); } });
    actions.push({ label: 'Delete', cls: 'red', run: async (close) => { if (await deleteVoucher(v)) close(); } });
    V.showPrint(v, { animate: false, kicker: 'VOUCHER', title: V.GAMES[v.game].name + ' voucher', sub: credit ? (v.redeemed ? 'Redeemed ' + (v.redeemedAt ? v.redeemedAt.slice(0, 10) : '') + '. Its credits were added to your play credits once.' : 'Unredeemed: worth ' + fmt(v.value) + ' play credits. Redeem it once to add them back to your bank.') : 'A collectible score voucher: it keeps the result of the game and cannot be redeemed for credits.', actions, onClose: () => { if (boxLayer) renderBox(); } });
  }
  function renderBox() {
    if (!boxLayer) return; const m = boxLayer.node, all = box.load(), T = V.totals(all), keep = $('.vscroll', m) ? $('.vscroll', m).scrollTop : 0;
    let items = all.filter((v) => ui.filter === 'all' || v.game === ui.filter).sort(cmp[ui.sort]);
    const chips = ['all'].concat(V.GAME_IDS).map((g) => '<button type="button" class="vchip" data-f="' + g + '" aria-pressed="' + (ui.filter === g) + '">' + (g === 'all' ? 'All' : V.GAMES[g].name) + ' <i>' + (g === 'all' ? all.length : T.games[g] || 0) + '</i></button>').join('');
    const dots = V.GAME_IDS.map((g) => '<li class="vdot' + (T.games[g] ? ' on' : '') + '" title="' + V.GAMES[g].name + (T.games[g] ? ': ' + T.games[g] : ': not collected yet') + '"><span>' + iconSVG(g, 18) + '</span><b>' + V.GAMES[g].name + '</b></li>').join('');
    const tierRow = FOIL.map((f, i) => '<span class="vt vt' + i + '" title="' + f.n + '">' + f.n + ' <i>' + T.tiers[i] + '</i></span>').join('');
    const best = T.best ? FOIL[V.tier(T.best)].n + ' ' + V.GAMES[T.best.game].name + ' ' + fmt(T.best.value) : 'none yet';
    const shown = items.slice(0, ui.limit);
    const grid = shown.map((v, i) => { const c = v.kind === 'credits', st = c ? (v.redeemed ? '<span class="vst done">Redeemed</span>' : '<button type="button" class="btn sm gold" data-redeem="' + v.id + '" aria-label="Redeem ' + fmt(v.value) + ' credits from voucher ' + v.serial + '">Redeem ' + fmt(v.value) + '</button>') : '<span class="vst">Collectible</span>';
      return '<li class="vitem"><button type="button" class="vcell" data-open="' + v.id + '" aria-label="Open voucher ' + v.serial + ': ' + esc(V.GAMES[v.game].name) + ', ' + fmt(v.value) + ', ' + FOIL[V.tier(v)].n + (v.redeemed ? ', redeemed' : '') + '"><span class="vtix" data-tier="' + V.tier(v) + '" data-i="' + i + '" style="aspect-ratio:' + W + ' / ' + 1 + '"></span></button><div class="vcap"><span>' + esc(V.GAMES[v.game].name) + ' · ' + FOIL[V.tier(v)].n + '</span>' + st + '</div></li>'; }).join('');
    m.querySelector('.vdrawer').innerHTML = '<header class="vdh"><h2 id="vbT">Voucher box</h2><button type="button" class="iconbtn" data-close aria-label="Close the voucher box"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" fill="none"/></svg></button></header>'
      + '<div class="vscroll"><div class="vstats"><div><small>Vouchers</small><b>' + T.count + '</b></div><div><small>Credits issued</small><b>' + fmt(T.credits) + '</b></div><div class="wide"><small>Best</small><b>' + esc(best) + '</b></div></div>'
      + '<div class="vcoll" aria-label="Collection progress"><p><b>Collection:</b> ' + T.gamesCollected + ' of ' + T.gamesTotal + ' games collected</p><ul>' + dots + '</ul><p class="vtiers">' + tierRow + '</p></div>'
      + (all.length ? '<div class="vtools"><div class="vchips" role="group" aria-label="Filter by game">' + chips + '</div><label class="vsort">Sort <select aria-label="Sort vouchers"><option value="new">Newest</option><option value="value">Highest value</option><option value="rarity">Rarest</option></select></label></div>' : '')
      + (shown.length ? '<ul class="vgrid">' + grid + '</ul>' + (items.length > shown.length ? '<p class="vmore"><button type="button" class="btn sm" data-more>Show more (' + (items.length - shown.length) + ' left)</button></p>' : '')
        : '<div class="vempty"><div class="vemptyart" aria-hidden="true"></div><h3>' + (all.length ? 'No ' + (V.GAMES[ui.filter] || {}).name + ' vouchers yet' : 'Your box is empty') + '</h3><p>' + (all.length ? 'Pick another game, or cash out of this one to print a voucher.' : 'Press <b>Cash out</b> in any game to print a voucher and end the game. Blackjack and Slots print <b>credit vouchers</b> that you can redeem once for play credits; Chess, Checkers, Poker and Solitaire print <b>collectible score vouchers</b>. Collect all six games and every rarity: Bronze, Silver, Gold, Platinum and Dragon.') + '</p></div>')
      + '<p class="vfine">Play credits only: vouchers have no cash value. They are kept in this browser only' + (useMem ? ' (storage is blocked, so they will be lost when you close the page)' : '') + '.</p></div>'
      + '<footer class="vfoot"><button type="button" class="btn sm" data-export' + (all.length ? '' : ' disabled') + '>Export all as JSON</button><button type="button" class="btn sm red" data-clear' + (all.length ? '' : ' disabled') + '>Clear box</button></footer>';
    $('.vsort select', m) && ($('.vsort select', m).value = ui.sort);
    P.$$('.vcell .vtix', m).forEach((h) => { const v = shown[+h.dataset.i], t = ticketSVG(v, {}); h.style.aspectRatio = t.w + ' / ' + t.h; h.innerHTML = t.svg; });
    const sc = $('.vscroll', m); if (sc) sc.scrollTop = keep;
  }
  V.open = function () {
    if (boxLayer) return; const m = el('div', 'vmodal vbox'); m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-labelledby', 'vbT'); m.innerHTML = '<aside class="vdrawer"></aside>';
    boxLayer = openLayer(m, { focus: '[data-close]', onClose: () => { boxLayer = null; } }); paintBadge(); renderBox(); snd('click');
    m.addEventListener('click', async (e) => {
      const t = e.target; if (t === m || t.closest('[data-close]')) { closeLayer(boxLayer, 'close'); return; }
      const f = t.closest('[data-f]'); if (f) { ui.filter = f.dataset.f; ui.limit = 24; snd('tick'); renderBox(); const again = $('[data-f="' + ui.filter + '"]', m); if (again) again.focus({ preventScroll: true }); return; }
      if (t.closest('[data-more]')) { ui.limit += 24; renderBox(); return; }
      const rd = t.closest('[data-redeem]'); if (rd) { V.redeem(rd.dataset.redeem); renderBox(); return; }
      const op = t.closest('[data-open]'); if (op) { const v = box.load().find((x) => x.id === op.dataset.open); if (v) { snd('tick'); enlarge(v); } return; }
      if (t.closest('[data-export]')) { const all = box.load(); if (!all.length) return; download(new Blob([box.exportJSON()], { type: 'application/json' }), 'parlor-vouchers.json'); P.toast('Exported ' + all.length + (all.length === 1 ? ' voucher' : ' vouchers')); return; }
      if (t.closest('[data-clear]')) { const all = box.load(), lose = all.filter((v) => v.kind === 'credits' && !v.redeemed), sum = lose.reduce((a, v) => a + v.value, 0); if (await confirmBox({ title: 'Clear the whole box?', body: 'All ' + all.length + ' vouchers will be deleted.' + (lose.length ? ' ' + lose.length + ' unredeemed credit voucher' + (lose.length > 1 ? 's' : '') + ' hold ' + fmt(sum) + ' play credits that will be thrown away.' : '') + ' This cannot be undone.', ok: 'Clear box', danger: true })) { box.clear(); snd('deny'); P.toast('Voucher box cleared'); emit(); } }
    });
    m.addEventListener('change', (e) => { if (e.target.closest('.vsort select')) { ui.sort = e.target.value; renderBox(); const s = $('.vsort select', m); if (s) s.focus({ preventScroll: true }); } });
    const off = V.onChange(() => { if (boxLayer) renderBox(); else off(); });
  };

  /* ---------------------------------------------------------------- Cash out: the button and the flow every game shares */
  const TICKET_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 3h16v15l-2.7 3-2.6-3-2.7 3-2.7-3-2.6 3L4 18z"/><path d="M8 8h8M8 12h5"/></svg>';
  let flowBusy = false;
  async function run(cfg) {
    if (flowBusy) return; flowBusy = true;
    try {
      let why = cfg.can(); if (why) { P.toast(why); snd('deny'); return; }
      const c = cfg.confirm && cfg.confirm(); if (c && !(await confirmBox({ title: 'Cash out?', body: c, ok: 'Cash out', focusOk: false }))) return;
      why = cfg.can(); if (why) { P.toast(why); snd('deny'); return; }                      // the game may have moved on while the dialog was open
      const s = V.summarize(cfg.game, cfg.snapshot()); if (!s.ok) { P.toast(s.error); snd('deny'); return; }
      const r = box.issue(s.input); if (!r.ok) { P.toast(r.reason === 'full' ? 'The voucher box is full of unredeemed vouchers: redeem or delete one first.' : r.reason === 'storage' ? 'Could not save the voucher, so nothing was cashed out.' : 'Could not print: ' + (r.errors || []).join('; ')); snd('deny'); return; }
      try { cfg.settle(r.voucher); } catch (e) { console.error(e); box.remove(r.voucher.id); emit(); P.toast('Cash out failed; nothing was changed'); return; }   // never keep both the voucher and the balance
      emit(); const x = cfg.after ? cfg.after(r.voucher) : {}; V.showPrint(r.voucher, { title: x.title || 'Cashed out', sub: x.sub || '', actions: x.actions || [] });
    } finally { flowBusy = false; }
  }
  /** adds a "Cash out" button to a game. cfg: { game, host, before?, can() -> reason|null, confirm()? -> text, snapshot(), settle(voucher), after(voucher) -> { title, sub, actions } } */
  V.attach = function (cfg) {
    const b = el('button', (cfg.bare ? '' : 'btn ') + 'vcash ' + (cfg.cls || ''), TICKET_ICON + '<span>Cash out</span>'); b.type = 'button'; b.dataset.vcash = cfg.game; b.id = 'vcash-' + cfg.game;
    if (cfg.before && cfg.before.parentNode === cfg.host) cfg.host.insertBefore(b, cfg.before); else cfg.host.appendChild(b);
    const refresh = () => { let why = null; try { why = cfg.can(); } catch (e) { why = null; } b.setAttribute('aria-disabled', why ? 'true' : 'false'); b.classList.toggle('off', !!why); b.title = why || cfg.tip || 'Print a voucher and end this game'; };
    b.addEventListener('click', () => { sfx && sfx.init && sfx.init(); run(cfg); });
    const iv = setInterval(() => { if (!b.isConnected) { clearInterval(iv); return; } refresh(); }, 400); refresh(); return { button: b, refresh };
  };
  V.sessionActions = (extra) => (extra || []).concat([{ label: 'Voucher box', run: () => V.open() }]);

  /* ---------------------------------------------------------------- start-up (called from Parlor.start) */
  V.init = function () {
    const btn = $('#voucherBtn'); if (btn) btn.addEventListener('click', () => { P.sfx && P.sfx.init && P.sfx.init(); V.open(); });
    addEventListener('storage', (e) => { if (e.key === V.KEY || e.key === null) emit(); });
    paintBadge();
  };
})();
