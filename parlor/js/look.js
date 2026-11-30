/* PARLOR - look.js : the 2D / 3D look switch, per-game themes (table, board and cabinet colours), card backs and sound packs.
 * Everything is remembered per device. A theme is a set of CSS custom properties applied to the game's root element, plus an optional card
 * back and, for chess, a piece material. The router calls Parlor.look.enter(gameId, element) every time a game opens.
 */
(function () {
  'use strict';
  const P = (window.Parlor = window.Parlor || {});
  const $ = (s, r) => (r || document).querySelector(s);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('parlor.v2.' + k); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('parlor.v2.' + k, v); } catch (e) { /* storage unavailable */ } },
  };

  /* ---------------------------------------------------------------- the themes */
  const CARD_THEMES = [
    { id: 'classic', name: 'Classic', vars: {}, back: 'crimson', sw: ['#1f8a55', '#b8892f'] },
    { id: 'royal', name: 'Royal Blue', vars: { '--f1': '#2f62b8', '--f2': '#1a3f85', '--f3': '#0d2150', '--rail': '#2a2a3d', '--trim': '#cfd8ee' }, back: 'sapphire', sw: ['#2f62b8', '#cfd8ee'] },
    { id: 'dragon', name: 'Dragon Red', vars: { '--f1': '#a3283a', '--f2': '#6b1224', '--f3': '#3a0714', '--rail': '#2b1208', '--trim': '#ffb43a' }, back: 'dragon', sw: ['#a3283a', '#ffb43a'] },
    { id: 'neon', name: 'Neon Night', vars: { '--f1': '#43208a', '--f2': '#250f55', '--f3': '#10052b', '--rail': '#150a30', '--trim': '#35e6ff' }, back: 'neon', sw: ['#43208a', '#35e6ff'] },
    { id: 'deco', name: 'Emerald Deco', vars: { '--f1': '#12795a', '--f2': '#094d3a', '--f3': '#032b20', '--rail': '#1d1409', '--trim': '#e8c15a' }, back: 'emerald', sw: ['#12795a', '#e8c15a'] },
    { id: 'gold', name: 'Lantern Gold', vars: { '--f1': '#a97a1f', '--f2': '#6d4a0f', '--f3': '#3a2406', '--rail': '#3a0c10', '--trim': '#ffd98a' }, back: 'lantern', sw: ['#a97a1f', '#7a1017'] },
    { id: 'cosmos', name: 'Cosmos', vars: { '--f1': '#3b2a7a', '--f2': '#1f1650', '--f3': '#0a0724', '--rail': '#14102b', '--trim': '#b9a8ff' }, back: 'cosmos', sw: ['#3b2a7a', '#b9a8ff'] },
    { id: 'ink', name: 'Ink & Paper', vars: { '--f1': '#e9e4d4', '--f2': '#cfc8b2', '--f3': '#a39b82', '--rail': '#2a2a2e', '--trim': '#161a24' }, back: 'ink', sw: ['#e9e4d4', '#161a24'] },
  ];
  const THEMES = {
    chess: [
      { id: 'classic', name: 'Walnut & Maple', vars: {}, mat: 'wood', sw: ['#f0d9b5', '#b58863'] },
      { id: 'marble', name: 'Marble Hall', vars: { '--cl1': '#ecebe8', '--cl2': '#d3d2d0', '--cd1': '#7a808c', '--cd2': '#5b616d', '--cframe': '#23262e' }, mat: 'marble', sw: ['#ecebe8', '#6b717d'] },
      { id: 'crystal', name: 'Midnight Crystal', vars: { '--cl1': '#4a6ca6', '--cl2': '#3a5a92', '--cd1': '#162447', '--cd2': '#101b38', '--cframe': '#0a1226' }, mat: 'glass', sw: ['#4a6ca6', '#162447'] },
      { id: 'royal', name: 'Gold & Emerald', vars: { '--cl1': '#eadfc2', '--cl2': '#d9ccA6', '--cd1': '#1f7556', '--cd2': '#165a43', '--cframe': '#5a3b12' }, mat: 'royal', sw: ['#eadfc2', '#1f7556'] },
    ],
    checkers: [
      { id: 'classic', name: 'Maple & Walnut', vars: {}, sw: ['#efd9b0', '#6b3f26'] },
      { id: 'slate', name: 'Slate & Pearl', vars: { '--cl1': '#d7dde8', '--cl2': '#c4ccda', '--cd1': '#3b4660', '--cd2': '#2d3750', '--cframe': '#1c2336', '--kb1': '#f6f1e4', '--kb2': '#cfc7b0', '--kb3': '#8f866c', '--kr1': '#6fe3d3', '--kr2': '#1e9a96', '--kr3': '#0b4f56' }, sw: ['#d7dde8', '#3b4660'] },
      { id: 'jade', name: 'Jade & Gold', vars: { '--cl1': '#e7efd9', '--cl2': '#d3e0bf', '--cd1': '#34735a', '--cd2': '#275944', '--cframe': '#17301f', '--kb1': '#4b4f58', '--kb2': '#1b1d22', '--kb3': '#08090b', '--kr1': '#ffe9a0', '--kr2': '#e0a432', '--kr3': '#8a5a0c' }, sw: ['#e7efd9', '#34735a'] },
      { id: 'ember', name: 'Ember', vars: { '--cl1': '#f3d9b8', '--cl2': '#e6c79e', '--cd1': '#7d2c1c', '--cd2': '#611f12', '--cframe': '#2b0c06', '--kb1': '#5a5560', '--kb2': '#221f27', '--kb3': '#0a090c', '--kr1': '#ffc477', '--kr2': '#ee6a1d', '--kr3': '#8a2208' }, sw: ['#f3d9b8', '#7d2c1c'] },
    ],
    blackjack: CARD_THEMES, poker: CARD_THEMES, solitaire: CARD_THEMES,
    slots: [
      { id: 'lantern', name: 'Lantern Link', vars: {}, sw: ['#7d1020', '#e9b44c'] },
      { id: 'jade', name: 'Jade Dragon', vars: { '--m1': '#12794f', '--m2': '#0a4a33', '--m3': '#03231a', '--trim': '#ffd36a', '--ring': '#0b3b2a', '--r1': '#052a1d', '--r2': '#0b4a35' }, sw: ['#12794f', '#ffd36a'] },
      { id: 'pearl', name: 'Ocean Pearl', vars: { '--m1': '#1b5ca8', '--m2': '#0f3a78', '--m3': '#06193a', '--trim': '#e6f0ff', '--ring': '#0b2a5c', '--r1': '#07204a', '--r2': '#0f3a78' }, sw: ['#1b5ca8', '#e6f0ff'] },
      { id: 'fortune', name: 'Golden Fortune', vars: { '--m1': '#8a5a0c', '--m2': '#4a2c06', '--m3': '#1d1002', '--trim': '#fff0b0', '--ring': '#3a2305', '--r1': '#241503', '--r2': '#4e300a' }, sw: ['#8a5a0c', '#fff0b0'] },
    ],
  };
  const CARD_GAMES = { blackjack: 1, poker: 1, solitaire: 1 };

  /* ---------------------------------------------------------------- state */
  const L = (P.look = { mode: store.get('look', '3d') === '2d' ? '2d' : '3d', THEMES, subs: new Set(), game: null, root: null, applied: [] });
  L.onChange = (fn) => { L.subs.add(fn); return () => L.subs.delete(fn); };
  const themes = (g) => THEMES[g] || [];
  L.theme = (g) => { const id = store.get('theme.' + g, ''); return themes(g).find((t) => t.id === id) || themes(g)[0] || null; };
  L.back = (g) => { const id = store.get('back.' + g, ''); return P.cards && P.cards.BACKS[id] ? id : (L.theme(g) && L.theme(g).back) || 'crimson'; };
  L.pack = (g) => { const id = store.get('snd.' + g, ''); return P.sfx && P.sfx.packs[id] ? id : 'classic'; };

  L.setMode = (m) => {
    L.mode = m === '2d' ? '2d' : '3d'; store.set('look', L.mode); document.body.dataset.look = L.mode;
    const seg = $('#lookSeg'); if (seg) Array.from(seg.children).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === L.mode)));
    L.subs.forEach((f) => { try { f(L.mode); } catch (e) { console.error(e); } }); renderPanel();
  };
  function paintVars() {
    const root = L.root; if (!root) return; L.applied.forEach((k) => root.style.removeProperty(k)); L.applied = [];
    const t = L.theme(L.game); if (!t) return; root.dataset.theme = t.id;
    Object.keys(t.vars).forEach((k) => { root.style.setProperty(k, t.vars[k]); L.applied.push(k); });
  }
  /** called by the router whenever a table opens (or the lobby: g = null) */
  L.enter = (g, root) => {
    L.game = g; L.root = root || null; paintVars();
    if (P.cards && CARD_GAMES[g]) P.cards.setBack(L.back(g));
    if (P.sfx) P.sfx.setPack(g ? L.pack(g) : 'classic');
    $('#styleBtn').hidden = !g; if (!g) closePanel(); else renderPanel();
  };
  L.setTheme = (g, id) => {
    store.set('theme.' + g, id); const t = L.theme(g); if (t && t.back) { store.set('back.' + g, t.back); if (P.cards && CARD_GAMES[g]) P.cards.setBack(t.back); }
    paintVars(); L.subs.forEach((f) => { try { f(L.mode, 'theme'); } catch (e) { console.error(e); } }); renderPanel();
  };
  L.setBack = (g, id) => { store.set('back.' + g, id); if (P.cards) P.cards.setBack(id); renderPanel(); };
  L.setPack = (g, id) => { store.set('snd.' + g, id); if (P.sfx) { P.sfx.setPack(id); P.sfx.preview(); } renderPanel(); };

  /* ---------------------------------------------------------------- the style panel */
  function closePanel() { const p = $('#stylePop'); if (p) p.hidden = true; const b = $('#styleBtn'); if (b) b.setAttribute('aria-expanded', 'false'); }
  // the preview SVGs live in a popover that is display:none while closed, so their gradient and pattern ids must not collide with the ones the cards use
  const uniq = (svg) => svg.replace(/id="([^"]+)"/g, 'id="sp-$1"').replace(/url\(#([^)]+)\)/g, 'url(#sp-$1)');
  function renderPanel() {
    const pop = $('#stylePop'); if (!pop) return; const g = L.game; if (!g) { pop.innerHTML = ''; return; }
    const ts = themes(g), cur = L.theme(g), back = L.back(g), pack = L.pack(g), esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    let h = '<div class="sp-sec"><h4>Look</h4><div class="seg"><button type="button" data-m="3d" aria-pressed="' + (L.mode === '3d') + '">3D</button><button type="button" data-m="2d" aria-pressed="' + (L.mode === '2d') + '">2D</button></div></div>';
    h += '<div class="sp-sec"><h4>' + (g === 'slots' ? 'Cabinet' : g === 'chess' || g === 'checkers' ? 'Board' : 'Table') + '</h4><div class="sp-grid">' + ts.map((t) => '<button type="button" class="sp-th" data-theme="' + t.id + '" aria-pressed="' + (t === cur) + '" title="' + esc(t.name) + '"><i style="background:linear-gradient(135deg,' + t.sw[0] + ' 50%,' + t.sw[1] + ' 50%)"></i><span>' + esc(t.name) + '</span></button>').join('') + '</div></div>';
    if (CARD_GAMES[g] && P.cards) h += '<div class="sp-sec"><h4>Card back</h4><div class="sp-backs">' + Object.keys(P.cards.BACKS).map((id) => '<button type="button" class="sp-back" data-back="' + id + '" aria-pressed="' + (id === back) + '" title="' + esc(P.cards.BACKS[id].name) + '">' + uniq(P.cards.backSvg(id)) + '<span>' + esc(P.cards.BACKS[id].name) + '</span></button>').join('') + '</div></div>';
    if (g === 'slots' && P.casino) { const on = P.casino.effective(); h += '<div class="sp-sec"><h4>Background</h4><button type="button" class="sp-casino" data-casino aria-pressed="' + on + '"><b>Casino lobby</b><span>' + (on ? 'On' : 'Off') + '</span></button></div>'; }
    if (g === 'chess') h += '<p class="sp-note">Pieces are drawn in 3D from their own shapes. The material follows the board theme.</p>';
    h += '<div class="sp-sec"><h4>Sound pack</h4><div class="sp-packs">' + Object.keys(P.sfx.packs).map((id) => '<button type="button" class="sp-pack" data-pack="' + id + '" aria-pressed="' + (id === pack) + '"><b>' + esc(P.sfx.packs[id].name) + '</b><span>' + esc(P.sfx.packs[id].note) + '</span></button>').join('') + '</div></div>';
    pop.innerHTML = h;
  }
  function bind() {
    const pop = $('#stylePop'), btn = $('#styleBtn'), seg = $('#lookSeg');
    seg.addEventListener('click', (e) => { const b = e.target.closest('[data-m]'); if (b) { P.sfx && P.sfx.click(); L.setMode(b.dataset.m); } });
    btn.addEventListener('click', (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; btn.setAttribute('aria-expanded', String(!pop.hidden)); if (!pop.hidden) renderPanel(); });
    pop.addEventListener('click', (e) => {
      e.stopPropagation(); const g = L.game; if (!g) return;
      const m = e.target.closest('[data-m]'); if (m) { P.sfx.click(); L.setMode(m.dataset.m); return; }
      const t = e.target.closest('[data-theme]'); if (t) { P.sfx.click(); L.setTheme(g, t.dataset.theme); return; }
      const b = e.target.closest('[data-back]'); if (b) { P.sfx.flip(); L.setBack(g, b.dataset.back); return; }
      const k = e.target.closest('[data-pack]'); if (k) { L.setPack(g, k.dataset.pack); return; }
      if (e.target.closest('[data-casino]') && P.casino) { P.sfx.click(); P.casino.toggle(); renderPanel(); }
    });
    document.addEventListener('click', (e) => { if (!e.target.closest('#stylePop')) closePanel(); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape') closePanel(); });
  }
  L.init = () => { document.body.dataset.look = L.mode; bind(); if (P.casino) P.casino.onChange(() => { const pop = $('#stylePop'); if (pop && !pop.hidden) renderPanel(); }); Array.from($('#lookSeg').children).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === L.mode))); };
})();
