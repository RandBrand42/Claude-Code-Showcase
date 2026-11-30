/* PARLOR - solitaire.js : Klondike. Drag and drop, click-to-select, double-click auto-move, undo, hints, auto-complete, draw one or three,
 * the classic bouncing-card win cascade, and the game saves itself so a refresh resumes. Rules and scoring: solitaire-core.js */
(function () {
  'use strict';
  const P = window.Parlor, $ = P.$, el = P.el, sfx = P.sfx, K = P.cards, S = P.solitaire;
  const SAVE = 'parlor.v1.solitaire', SUITS = ['♠', '♥', '♦', '♣'];
  const art = () => {
    const c = (r, s, x, rot) => `<g transform="translate(${x} 22) rotate(${rot} 40 100)" style="filter:drop-shadow(0 6px 8px rgba(0,0,0,.5))"><g transform="scale(.6)">${K.svg({ r, s }).replace(/^<svg[^>]*>/, '').replace('</svg>', '')}</g></g>`;
    return `<svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice"><defs><radialGradient id="slf" cx=".5" cy=".2" r="1"><stop offset="0" stop-color="#1f8a55"/><stop offset="1" stop-color="#093d25"/></radialGradient></defs><rect width="320" height="180" fill="url(#slf)"/><g>${c(13, 1, 38, -16)}${c(12, 0, 84, -8)}${c(11, 2, 130, 0)}${c(10, 3, 176, 8)}${c(1, 1, 222, 16)}</g></svg>`;
  };
  const fmtTime = (s) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');

  function mount(root) {
    const D = { st: null, undo: [], sel: null, hint: null, t0: 0, elapsed: 0, timer: 0, over: false, drag: null, dead: false, rects: new Map(), cascade: null, draw: +(localStorage.getItem('parlor.sol.draw') || 1) };
    root.innerHTML = `<div class="solbar"><button class="btn gold" id="sNew">New game</button><button class="btn" id="sUndo">Undo</button><button class="btn" id="sHint">Hint</button><button class="btn green" id="sAuto" hidden>Auto-complete</button><button class="btn" id="sRe">Restart deal</button>
      <div class="seg" role="group" aria-label="Draw"><button data-d="1">Draw 1</button><button data-d="3">Draw 3</button></div>
      <div class="stats"><span>Score <b id="sScore">0</b></span><span>Time <b id="sTime">0:00</b></span><span>Moves <b id="sMoves">0</b></span><span id="sSeed" style="color:var(--ink3)"></span></div></div>
      <div class="solfelt" id="sol"><div class="soltop" id="solTop"></div><div class="soltab" id="solTab"></div></div>`;
    const topEl = $('#solTop', root), tabEl = $('#solTab', root), felt = $('#sol', root);
    const pile = (id, cls) => { const p = el('div', 'pile ' + (cls || '')); p.dataset.pile = id; return p; };
    const piles = {}; const mk = (host, id, slot) => { piles[id] = pile(id, slot ? 'slot' : ''); host.appendChild(piles[id]); return piles[id]; };
    mk(topEl, 'stock', true); mk(topEl, 'waste', true); topEl.appendChild(el('div')); for (let i = 0; i < 4; i++) { const f = mk(topEl, 'f' + i, true); f.dataset.suit = SUITS[i]; }
    for (let i = 0; i < 7; i++) mk(tabEl, 't' + i, true);

    /* ---------- game state ---------- */
    function save() { if (D.over) { try { localStorage.removeItem(SAVE); } catch (e) { /* ignore */ } return; } try { localStorage.setItem(SAVE, JSON.stringify({ st: D.st, elapsed: D.elapsed })); } catch (e) { /* ignore */ } }
    function newGame(seed, draw) {
      closeCascade(); D.cashed = false; D.draw = draw || D.draw; D.st = S.deal(seed || ((Math.random() * 1e6) | 0) + 1, D.draw); D.undo = []; D.sel = null; D.hint = null; D.over = false; D.elapsed = 0; D.t0 = 0; sfx.shuffle(10); render(true); stats(); save();
    }
    const stats = () => { $('#sScore', root).textContent = D.st.score; $('#sMoves', root).textContent = D.st.moves; $('#sTime', root).textContent = fmtTime(D.elapsed); $('#sSeed', root).textContent = 'Deal #' + D.st.seed; $('#sAuto', root).hidden = !S.allUp(D.st) || D.over; root.querySelectorAll('.seg button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.d === D.st.draw))); };
    D.timer = setInterval(() => { if (D.t0 && !D.over && !D.dead && !document.hidden) { D.elapsed++; $('#sTime', root).textContent = fmtTime(D.elapsed); } }, 1000);

    /* ---------- rendering (with FLIP animation: cards glide from where they were) ---------- */
    function snapshotRects() { D.rects.clear(); felt.querySelectorAll('.pc[data-id]').forEach((c) => D.rects.set(c.dataset.id, c.getBoundingClientRect())); }
    function cardEl(c, up, extra) { const e = K.el(c, !up); e.dataset.id = K.id(c); if (extra) e.className += ' ' + extra; return e; }
    function render(deal) {
      const st = D.st, cw = piles.stock.getBoundingClientRect().width || 90; Object.values(piles).forEach((p) => { while (p.firstChild) p.removeChild(p.firstChild); });
      // stock and waste
      if (st.stock.length) { const e = cardEl(st.stock[st.stock.length - 1], false); e.style.top = '0'; e.dataset.src = 'stock'; piles.stock.appendChild(e); piles.stock.classList.remove('slot'); } else piles.stock.classList.add('slot');
      const show = st.draw === 3 ? st.waste.slice(-3) : st.waste.slice(-1); show.forEach((c, i) => { const e = cardEl(c, true); e.style.top = '0'; e.style.left = (st.draw === 3 ? i * cw * 0.24 : 0) + 'px'; e.dataset.src = 'waste'; e.dataset.top = i === show.length - 1 ? '1' : ''; piles.waste.appendChild(e); }); piles.waste.classList.toggle('slot', !st.waste.length);
      for (let s = 0; s < 4; s++) { const f = st.found[s], p = piles['f' + s]; p.classList.toggle('slot', !f.length); if (f.length) { const e = cardEl(f[f.length - 1], true); e.style.top = '0'; e.dataset.src = 'f' + s; p.appendChild(e); } }
      for (let i = 0; i < 7; i++) { const col = st.tab[i], p = piles['t' + i]; p.classList.toggle('slot', !col.length); let y = 0; col.forEach((x, k) => { const e = cardEl(x.c, x.up); e.style.top = y + 'px'; e.dataset.src = 't' + i; e.dataset.idx = k; p.appendChild(e); y += x.up ? cw * 0.36 : cw * 0.2; }); p.style.minHeight = (y + cw * 1.1) + 'px'; }
      if (D.sel) { const c = D.sel.card && felt.querySelector('.pc[data-id="' + D.sel.card + '"]'); if (c) c.classList.add('sel'); }
      if (D.hint) { for (const id of D.hint.ids) { const c = felt.querySelector('.pc[data-id="' + id + '"]'); if (c) c.classList.add('hint'); } }
      if (deal) { felt.querySelectorAll('.pc').forEach((c, i) => { c.classList.add('deal-in'); c.style.animationDelay = (i * 0.012) + 's'; c.style.setProperty('--fx', '0px'); c.style.setProperty('--fy', '-80px'); }); }
      else if (D.rects.size && !P.reduced) felt.querySelectorAll('.pc[data-id]').forEach((c) => { const r0 = D.rects.get(c.dataset.id); if (!r0) return; const r1 = c.getBoundingClientRect(), dx = r0.left - r1.left, dy = r0.top - r1.top; if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return; c.style.zIndex = 30; c.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 230, easing: 'cubic-bezier(.2,.8,.2,1)' }).finished.then(() => { c.style.zIndex = ''; }).catch(() => {}); });
      D.rects.clear();
    }

    /* ---------- performing moves ---------- */
    function perform(m, quiet) {
      if (D.over) return false; const before = S.clone(D.st); snapshotRects(); const r = S.apply(D.st, m); if (!r) { sfx.deny(); D.rects.clear(); return false; }
      D.undo.push(before); if (D.undo.length > 300) D.undo.shift(); if (!D.t0) D.t0 = Date.now(); D.sel = null; D.hint = null;
      if (m.t === 'draw') sfx.deal(); else if (m.t === 'recycle') sfx.shuffle(5); else if (m.t === 'w2f' || m.t === 't2f') { const sc = m.t === 'w2f' ? before.waste[before.waste.length - 1].s : before.tab[m.from][before.tab[m.from].length - 1].c.s; sfx.foundation(D.st.found[sc].length); if (P.fx && piles['f' + sc]) P.fx.sparkle(piles['f' + sc], { n: 16, speed: 3.4 }); } else sfx.place();
      if (r.flipped) setTimeout(() => sfx.flip(), 80); render(); stats(); save();
      if (S.won(D.st)) win(); return true;
    }
    function undo() { if (!D.undo.length || D.over) return; snapshotRects(); D.st = D.undo.pop(); D.sel = null; D.hint = null; sfx.tick(); render(); stats(); save(); }
    function autoMove(src, idx) {
      const st = D.st; let card, m;
      if (src === 'waste') { card = st.waste[st.waste.length - 1]; if (card && S.canFound(st, card)) m = { t: 'w2f' }; else for (let j = 0; j < 7 && !m; j++) if (card && S.canTab(st, j, card)) m = { t: 'w2t', to: j }; }
      else if (src[0] === 't') { const i = +src[1], col = st.tab[i], k = idx === undefined ? col.length - 1 : idx; if (!col[k] || !col[k].up) return false; if (k === col.length - 1 && S.canFound(st, col[k].c)) m = { t: 't2f', from: i }; else for (let j = 0; j < 7 && !m; j++) if (j !== i && S.canTab(st, j, col[k].c) && !(k === 0 && !st.tab[j].length)) m = { t: 't2t', from: i, n: col.length - k, to: j }; }
      else if (src[0] === 'f') { const s = +src[1], f = st.found[s]; card = f[f.length - 1]; for (let j = 0; j < 7 && !m; j++) if (card && S.canTab(st, j, card)) m = { t: 'f2t', suit: s, to: j }; }
      if (!m) { sfx.deny(); return false; } return perform(m);
    }
    function showHint() {
      if (D.over) return; const h = S.hint(D.st); sfx.click();
      if (!h) { P.toast('No useful moves: try drawing from the stock'); return; }
      const st = D.st, ids = []; if (h.t === 'draw' || h.t === 'recycle') { P.toast(h.t === 'draw' ? 'Draw a card from the stock' : 'Recycle the waste pile'); const top = st.stock[st.stock.length - 1] || st.waste[st.waste.length - 1]; if (top) ids.push(K.id(top)); }
      else if (h.t === 'w2f' || h.t === 'w2t') ids.push(K.id(st.waste[st.waste.length - 1])); else if (h.t === 't2f') ids.push(K.id(st.tab[h.from][st.tab[h.from].length - 1].c)); else if (h.t === 't2t') ids.push(K.id(st.tab[h.from][st.tab[h.from].length - h.n].c)); else if (h.t === 'f2t') ids.push(K.id(st.found[h.suit][st.found[h.suit].length - 1]));
      D.hint = { ids }; render(); setTimeout(() => { if (D.hint && D.hint.ids === ids) { D.hint = null; if (!D.dead) render(); } }, 2600);
    }
    async function autoComplete() { if (!S.allUp(D.st)) return; $('#sAuto', root).hidden = true; for (let n = 0; n < 60 && !D.dead; n++) { const m = S.autoStep(D.st); if (!m) break; if (!perform(m)) break; await P.sleep(P.reduced ? 10 : 110); if (D.over) break; } }

    /* ---------- pointer input ---------- */
    felt.addEventListener('pointerdown', (e) => {
      if (e.button) return; sfx.init(); const ce = e.target.closest('.pc'); const pileEl = e.target.closest('[data-pile]'); if (!pileEl) return; const id = pileEl.dataset.pile;
      if (id === 'stock') { perform(D.st.stock.length ? { t: 'draw' } : { t: 'recycle' }); return; }
      if (!ce || ce.classList.contains('down') || D.over) return;
      const src = ce.dataset.src, idx = ce.dataset.idx === undefined ? undefined : +ce.dataset.idx;
      if (src === 'waste' && ce.dataset.top !== '1') return;
      // a selected card + a click on a destination moves it (tap to move)
      if (D.sel && D.sel.src !== src) { if (tryMoveTo(D.sel, src)) return; }
      const group = src[0] === 't' ? D.st.tab[+src[1]].slice(idx).map((x) => x.c) : [src === 'waste' ? D.st.waste[D.st.waste.length - 1] : D.st.found[+src[1]][D.st.found[+src[1]].length - 1]];
      D.drag = { src, idx, group, x: e.clientX, y: e.clientY, on: false, ghost: null, el: ce, id: K.id(group[0]) };
      felt.setPointerCapture(e.pointerId);
    });
    felt.addEventListener('pointermove', (e) => {
      const d = D.drag; if (!d) return;
      if (!d.on && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) {
        d.on = true; const first = d.el.getBoundingClientRect(), cw = first.width, g = el('div', 'solghost'); g.style.setProperty('--cw', cw + 'px'); g.style.width = cw + 'px'; g.style.height = first.height + 'px'; d.off = [d.x - first.left, d.y - first.top]; d.cw = cw;
        d.group.forEach((c, k) => { const ce = K.el(c, false); ce.style.top = k * cw * 0.36 + 'px'; ce.style.setProperty('--cw', cw + 'px'); g.appendChild(ce); felt.querySelector('.pc[data-id="' + K.id(c) + '"]').classList.add('lift'); });
        document.body.appendChild(g); d.ghost = g; sfx.tick(1.3);
      }
      if (d.on) { d.ghost.style.left = e.clientX - d.off[0] + 'px'; d.ghost.style.top = e.clientY - d.off[1] + 'px'; Object.values(piles).forEach((p) => p.classList.remove('drop')); const t = targetAt(e); if (t && legal(d, t)) piles[t].classList.add('drop'); }
    });
    function targetAt(e) { if (D.drag && D.drag.ghost) D.drag.ghost.style.display = 'none'; const t = document.elementFromPoint(e.clientX, e.clientY); if (D.drag && D.drag.ghost) D.drag.ghost.style.display = ''; const p = t && t.closest && t.closest('[data-pile]'); return p ? p.dataset.pile : null; }
    function toMove(d, dest) {
      const st = D.st, src = d.src;
      if (dest[0] === 'f') { if (d.group.length !== 1 || +dest[1] !== d.group[0].s || !S.canFound(st, d.group[0])) return null; return src === 'waste' ? { t: 'w2f' } : src[0] === 't' ? { t: 't2f', from: +src[1] } : null; }
      if (dest[0] === 't') { const to = +dest[1]; if (src[0] === 't') return +src[1] === to ? null : { t: 't2t', from: +src[1], n: d.group.length, to }; if (src === 'waste') return { t: 'w2t', to }; if (src[0] === 'f') return { t: 'f2t', suit: +src[1], to }; }
      return null;
    }
    const legal = (d, dest) => { const m = toMove(d, dest); return !!m && S.valid(D.st, m); };
    function tryMoveTo(sel, dest) { const m = toMove(sel, dest); if (!m || !S.valid(D.st, m)) return false; return perform(m); }
    function end(e) {
      const d = D.drag; if (!d) return; D.drag = null; Object.values(piles).forEach((p) => p.classList.remove('drop'));
      if (d.on) { const t = targetAt(e); d.ghost.remove(); const m = t && toMove(d, t); if (m && S.valid(D.st, m)) { perform(m); } else { felt.querySelectorAll('.lift').forEach((c) => c.classList.remove('lift')); if (t && t !== d.src) sfx.deny(); render(); } return; }
      // a plain click: select / deselect
      if (D.sel && D.sel.id === d.id) { D.sel = null; } else { D.sel = { src: d.src, idx: d.idx, group: d.group, id: d.id, card: d.id }; sfx.tick(1.1); } render();
    }
    felt.addEventListener('pointerup', end); felt.addEventListener('pointercancel', end);
    felt.addEventListener('dblclick', (e) => { const ce = e.target.closest('.pc'); if (!ce || ce.classList.contains('down')) return; const src = ce.dataset.src; if (src === 'stock') return; D.sel = null; autoMove(src, ce.dataset.idx === undefined ? undefined : +ce.dataset.idx); });

    /* ---------- winning ---------- */
    function win() {
      D.over = true; save(); stats(); sfx.win(2); const cv = el('canvas', 'cascade'); cv.width = innerWidth; cv.height = innerHeight; document.body.appendChild(cv); D.cascade = cv; const ctx = cv.getContext('2d');
      const imgs = new Map(); const get = (c) => { const k = K.id(c); if (!imgs.has(k)) { const im = new Image(); im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(K.svg(c)); imgs.set(k, im); } return imgs.get(k); };
      const cw = Math.min(110, innerWidth / 9), ch = cw * 1.43, rects = [0, 1, 2, 3].map((s) => piles['f' + s].getBoundingClientRect()), parts = []; let launched = 0, stop = false, bounces = 0;
      const order = []; for (let r = 13; r >= 1; r--) for (let s = 0; s < 4; s++) order.push({ r, s }); order.forEach((c) => get(c));
      const launch = () => { if (launched >= order.length || stop) return; const c = order[launched++], rc = rects[c.s]; parts.push({ c, x: rc.left, y: rc.top, vx: (Math.random() < 0.5 ? -1 : 1) * (2 + Math.random() * 5), vy: -Math.random() * 9 }); setTimeout(launch, P.reduced ? 20 : 190); };
      launch(); const summary = () => { if (D.dead) return; const m = el('div', 'modal'); m.innerHTML = `<div class="card"><h3>You won!</h3><p>Score ${D.st.score} in ${fmtTime(D.elapsed)} with ${D.st.moves} moves.</p><div class="row"><button class="btn gold" data-a="n">New game</button><button class="btn" data-a="c">Close</button></div></div>`; m.addEventListener('click', (e) => { const a = e.target.closest('[data-a]'); if (a || e.target === m) { m.remove(); if (a && a.dataset.a === 'n') newGame(); } }); document.body.appendChild(m); D.modal = m; };
      const t0 = performance.now(); const step = () => {
        if (stop || D.dead) return; for (const p of parts) { if (p.done) continue; p.x += p.vx; p.y += p.vy; p.vy += 0.55; if (p.y + ch > cv.height) { p.y = cv.height - ch; p.vy *= -0.82; if ((bounces++ & 3) === 0) sfx.cascade(); if (Math.abs(p.vy) < 1.5) p.done = true; } const im = get(p.c); if (im.complete) ctx.drawImage(im, p.x, p.y, cw, ch); if (p.x < -cw || p.x > cv.width + cw) p.done = true; }
        if (performance.now() - t0 > 22000 || (launched >= order.length && parts.every((p) => p.done))) { stop = true; setTimeout(() => { if (D.cascade === cv) { summary(); } }, 600); return; } requestAnimationFrame(step);
      };
      requestAnimationFrame(step); cv.addEventListener('click', () => { stop = true; closeCascade(); summary(); });
    }
    function closeCascade() { if (D.cascade) { D.cascade.remove(); D.cascade = null; } if (D.modal) { D.modal.remove(); D.modal = null; } }

    /* ---------- toolbar ---------- */
    $('#sNew', root).addEventListener('click', () => { sfx.click(); newGame(); });
    $('#sRe', root).addEventListener('click', () => { sfx.click(); newGame(D.st.seed, D.st.draw); });
    $('#sUndo', root).addEventListener('click', undo); $('#sHint', root).addEventListener('click', showHint); $('#sAuto', root).addEventListener('click', autoComplete);
    root.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => { sfx.click(); try { localStorage.setItem('parlor.sol.draw', b.dataset.d); } catch (e) { /* ignore */ } newGame(0, +b.dataset.d); }));
    const keys = (e) => { if (e.target.closest('input,select,textarea')) return; if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); } else if (e.key === 'h' || e.key === 'H') showHint(); else if (e.key === 'n' || e.key === 'N') newGame(); };
    addEventListener('keydown', keys); addEventListener('resize', () => { if (!D.dead && D.st) render(); });
    if (P.voucher && P.voucher.attach) {   // Cash out: ends the deal and prints the score on a collectible voucher (voucher.js)
      P.voucher.attach({ game: 'solitaire', host: $('#sRe', root).parentNode, before: $('#sRe', root).nextSibling,
        can: () => (D.dead ? 'This table is closed' : D.cashed ? 'This game was already cashed out: start a new one.' : !D.st || D.st.moves < 1 ? 'Make a move first.' : null),
        confirm: () => (D.over ? null : 'Cash out and end this game? Your score is printed on a collectible voucher and the deal is closed.'),
        snapshot: () => ({ score: D.st.score, moves: D.st.moves, seconds: D.elapsed, found: D.st.found.reduce((a, f) => a + f.length, 0), won: S.won(D.st), seed: D.st.seed, draw: D.st.draw }),
        settle: () => { D.cashed = true; if (!D.over) { D.over = true; D.sel = null; D.hint = null; save(); render(); stats(); } },
        after: () => ({ title: 'Cashed out', sub: 'Your game was scored and printed on a collectible voucher. Score vouchers cannot be redeemed for credits.', actions: [{ label: 'New game', cls: 'gold', run: (close) => { close(); newGame(); } }, { label: 'Voucher box', run: () => P.voucher.open() }] }),
      });
    }
    D.cleanup = () => { D.dead = true; clearInterval(D.timer); closeCascade(); removeEventListener('keydown', keys); const g = document.querySelector('.solghost'); if (g) g.remove(); };
    mount.state = D;
    let resumed = false; try { const sv = JSON.parse(localStorage.getItem(SAVE) || 'null'); if (sv && sv.st && sv.st.tab && sv.st.tab.length === 7 && S.cardsOf(sv.st).length === 52 && !S.won(sv.st)) { D.st = sv.st; D.draw = sv.st.draw; D.elapsed = sv.elapsed || 0; D.t0 = D.elapsed ? 1 : 0; resumed = true; } } catch (e) { /* start fresh */ }
    requestAnimationFrame(() => { if (D.dead) return; if (resumed) { render(); stats(); P.toast('Resumed your game'); } else newGame(); });
    window.__sol = { D, S, perform, newGame, win };
  }
  P.register({ id: 'solitaire', name: 'Solitaire', tag: 'Klondike · Draw 1 or 3', desc: 'Klondike with drag and drop, double-click moves, undo, hints, auto-complete, standard scoring and the bouncing-card victory cascade.', hue: 130, art, mount, unmount() { if (mount.state) mount.state.cleanup(); mount.state = null; window.__sol = null; } });
})();
