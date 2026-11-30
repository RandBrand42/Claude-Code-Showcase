/* PARLOR - app.js : the shell. Game registry, hash router (#chess, #slots ...), lobby, play-credit bank, sound controls, toasts.
 * Each game registers { id, name, tag, desc, hue, art, mount(el), unmount() } with Parlor.register().
 */
(function () {
  'use strict';
  const P = (window.Parlor = window.Parlor || {});
  const $ = (s, r) => (r || document).querySelector(s);
  P.$ = $; P.$$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  P.el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  P.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  P.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  P.fmt = (n) => Math.round(n).toLocaleString('en-US');
  const games = (P.games = []), byId = {};
  P.register = (g) => { games.push(g); byId[g.id] = g; };

  /* ---------------------------------------------------------------- toast */
  let toastT = 0;
  P.toast = (msg, ms) => { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms || 2200); };

  /* ---------------------------------------------------------------- bank (play credits shared by Blackjack and Slots) */
  const KEY = 'parlor.v1.bank', START = 10000;
  const bank = (P.bank = { amt: START, shown: START, subs: new Set() });
  try { const v = +localStorage.getItem(KEY); if (isFinite(v) && v >= 0 && localStorage.getItem(KEY) !== null) bank.amt = bank.shown = Math.floor(v); } catch (e) { /* storage unavailable */ }
  const persist = () => { try { localStorage.setItem(KEY, String(bank.amt)); } catch (e) { /* ignore */ } };
  bank.add = (n) => { bank.amt = Math.max(0, Math.round(bank.amt + n)); persist(); bank.subs.forEach((f) => f(bank.amt)); paintBank(); };
  bank.canAfford = (n) => bank.amt >= n;
  bank.spend = (n) => { if (bank.amt < n) return false; bank.add(-n); return true; };
  bank.reset = () => { bank.amt = START; persist(); bank.subs.forEach((f) => f(bank.amt)); paintBank(); P.toast('Play credits reset to ' + P.fmt(START)); };
  let bankRaf = 0;
  function paintBank() {
    cancelAnimationFrame(bankRaf);
    const step = () => { const d = bank.amt - bank.shown; if (Math.abs(d) < 1 || P.reduced) bank.shown = bank.amt; else bank.shown += d * 0.18; $('#bankAmt').textContent = P.fmt(bank.shown); if (bank.shown !== bank.amt) bankRaf = requestAnimationFrame(step); };
    step();
  }

  /* ---------------------------------------------------------------- sound controls */
  const ICON_ON = '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" fill="none"/></svg>';
  const ICON_OFF = '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9l5 6M21 9l-5 6" fill="none"/></svg>';
  function paintSound() { const s = P.sfx.state; $('#sndBtn').innerHTML = s.on && s.vol > 0 ? ICON_ON : ICON_OFF; $('#volRange').value = s.vol; $('#sndBtn').setAttribute('aria-pressed', String(!s.on)); }

  /* ---------------------------------------------------------------- lobby */
  function lobby(el) {
    el.innerHTML = '';
    const wrap = P.el('section', 'lobby');
    wrap.innerHTML = `<div class="hero"><p class="eyebrow">A game room in your browser</p><h1>Six games.<br><em>One room.</em></h1>
      <p class="lede">A chess engine you can race, checkers, blackjack, Texas hold'em, Klondike solitaire and a Hold &amp; Spin slot, all drawn and scored in code with synthesized sound. Pick a table.</p></div>
      <div class="tiles" id="tiles"></div>`;
    const tiles = $('#tiles', wrap);
    games.forEach((g, i) => {
      const t = P.el('a', 'tile'); t.href = '#' + g.id; t.style.setProperty('--h', g.hue); t.style.setProperty('--i', i);
      t.innerHTML = `<div class="art">${g.art()}</div><div class="meta"><span class="tag">${g.tag}</span><h2>${g.name}</h2><p>${g.desc}</p><span class="go">Play <i></i></span></div>`;
      t.addEventListener('click', () => P.sfx.click());
      tiles.appendChild(t);
    });
    el.appendChild(wrap);
    // the chess tile swaps its flat glyphs for the 3D pieces once they have been rendered (the same cache the chess table uses)
    if (P.look && P.look.mode === '3d' && P.pieces3d) { const th = P.look.theme('chess'); P.pieces3d.load((th && th.mat) || 'wood').then((m) => { const art = $('.tile[href="#chess"] .art', wrap); if (!art || !art.isConnected) return; art.classList.add('has3d'); art.insertAdjacentHTML('beforeend', '<div class="p3art">' + ['wN', 'bQ', 'wP'].map((k) => '<img alt="" src="' + m[k] + '">').join('') + '</div>'); }).catch(() => {}); }
  }

  /* ---------------------------------------------------------------- router */
  let cur = null, curEl = null;
  async function route() {
    const id = location.hash.replace('#', '') || 'lobby', g = byId[id];
    if (cur && cur.unmount) { try { cur.unmount(); } catch (e) { console.error(e); } }
    cur = null; const st = $('#stage'); st.innerHTML = ''; st.scrollTop = 0; window.scrollTo(0, 0);
    document.body.dataset.game = g ? g.id : 'lobby';
    P.$$('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.id === (g ? g.id : '')));
    const onTab = $('#tabs a.on'); if (onTab) { const bar = $('#tabs'); bar.scrollLeft = Math.max(0, onTab.offsetLeft - (bar.clientWidth - onTab.offsetWidth) / 2); }   // keep the current game's tab visible on phones
    $('#bankBtn').hidden = !(g && g.usesBank);
    if (!g) { if (P.look) P.look.enter(null, null); lobby(st); document.title = 'PARLOR - six games, one room'; return; }
    curEl = P.el('section', 'game g-' + g.id); st.appendChild(curEl); cur = g; document.title = g.name + ' - PARLOR'; if (P.look) P.look.enter(g.id, curEl);
    try { g.mount(curEl); } catch (e) { console.error(e); curEl.textContent = 'This game failed to start: ' + e.message; }
  }

  P.start = function () {
    const tabs = $('#tabs');
    games.forEach((g) => { const a = P.el('a', 'tab'); a.href = '#' + g.id; a.dataset.id = g.id; a.innerHTML = `<i style="--h:${g.hue}"></i>${g.name}`; tabs.appendChild(a); });
    $('#sndBtn').addEventListener('click', () => { P.sfx.init(); P.sfx.setOn(!P.sfx.state.on); paintSound(); if (P.sfx.state.on) P.sfx.click(); });
    $('#volRange').addEventListener('input', (e) => { P.sfx.init(); if (!P.sfx.state.on) P.sfx.setOn(true); P.sfx.setVol(+e.target.value); paintSound(); });
    $('#volRange').addEventListener('change', () => P.sfx.tick());
    $('#bankBtn').addEventListener('click', (e) => { e.stopPropagation(); const m = $('#bankMenu'); m.hidden = !m.hidden; });
    $('#bankReset').addEventListener('click', () => { bank.reset(); $('#bankMenu').hidden = true; });
    document.addEventListener('click', (e) => { if (!e.target.closest('#bankMenu')) $('#bankMenu').hidden = true; });
    addEventListener('hashchange', route);
    if (P.look) P.look.init(); if (P.voucher && P.voucher.init) P.voucher.init(); paintSound(); paintBank(); route();
  };
})();
