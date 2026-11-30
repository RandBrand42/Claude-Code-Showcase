/* PARLOR - checkers.js : the checkers table. Click-to-move with step-by-step multi-jumps, animated jumps, crowns, hints, undo, seven strengths. */
(function () {
  'use strict';
  const P = window.Parlor, $ = P.$, el = P.el, sfx = P.sfx, C = P.checkers;
  const LEVELS = [{ n: 'Beginner', depth: 2, margin: 120 }, { n: 'Casual', depth: 4, margin: 40 }, { n: 'Club', depth: 6, time: 400 }, { n: 'Strong', depth: 8, time: 800 }, { n: 'Expert', depth: 11, time: 1500 }, { n: 'Master', depth: 14, time: 3000 }];
  const CROWN = '<svg viewBox="0 0 24 24"><path d="M3 18L2 7l5 4 5-7 5 7 5-4-1 11z" fill="#ffd166" stroke="#a8741a" stroke-width="1.2" stroke-linejoin="round"/><rect x="3" y="18.5" width="18" height="2.6" rx="1" fill="#e0a432" stroke="#a8741a" stroke-width="1"/></svg>';
  const art = () => {
    let sq = ''; for (let r = 0; r < 6; r++) for (let f = 0; f < 10; f++) sq += `<rect x="${f * 32}" y="${r * 32}" width="32" height="32" fill="${(r + f) % 2 ? '#5a3320' : '#e8cf9f'}"/>`;
    const disc = (x, y, c1, c2, k) => `<g><circle cx="${x}" cy="${y + 3}" r="22" fill="rgba(0,0,0,.45)"/><circle cx="${x}" cy="${y}" r="22" fill="url(#${c1})"/><circle cx="${x}" cy="${y}" r="15" fill="none" stroke="rgba(0,0,0,.3)" stroke-width="1.5"/><circle cx="${x}" cy="${y}" r="9" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="1.5"/>${k ? `<path d="M${x - 9} ${y + 6}l-1-11 5 4 5-7 5 7 5-4-1 11z" fill="#ffd166" stroke="#a8741a"/>` : ''}</g>`;
    return `<svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice"><defs><radialGradient id="ckr" cx=".34" cy=".28" r=".8"><stop offset="0" stop-color="#ff8d8d"/><stop offset=".4" stop-color="#d12b3a"/><stop offset="1" stop-color="#7d0f1f"/></radialGradient><radialGradient id="ckb" cx=".34" cy=".28" r=".8"><stop offset="0" stop-color="#6a6f7a"/><stop offset=".4" stop-color="#272a31"/><stop offset="1" stop-color="#0c0d10"/></radialGradient></defs>${sq}<rect width="320" height="180" fill="rgba(10,6,3,.3)"/>${disc(96, 96, 'ckr')}${disc(160, 64, 'ckb')}${disc(224, 112, 'ckr', 1)}${disc(128, 140, 'ckb')}</svg>`;
  };

  function mount(root) {
    const S = { pos: C.newPosition(), stack: [], human: C.BLACK, level: +(localStorage.getItem('parlor.ck.level') || 3), sel: -1, prefix: null, busy: false, anim: false, over: false, token: 0, dead: false, log: [], hint: null, last: null };
    root.innerHTML = `<div class="checkers"><div class="ckcol"><div class="ckcap" id="ckTop"></div><div class="ckboard" id="ckBoard"></div><div class="ckcap" id="ckBot"></div></div>
      <div class="ckpanel"><div class="panel"><div class="ckstatus" id="ckStatus">&nbsp;</div></div>
        <div class="panel"><div class="gamebar" style="margin-bottom:8px"><span class="micro">New game</span><button class="btn sm gold" data-new="0">Black (you move first)</button><button class="btn sm gold" data-new="1">Red</button></div>
          <div class="gamebar"><span class="micro">Level</span><select class="btn sm" id="ckLevel" aria-label="Engine level"></select><button class="btn sm" id="ckUndo">Undo</button><button class="btn sm" id="ckHint">Hint</button><button class="btn sm" id="ckResign">Resign</button></div>
          <p class="micro" style="margin:12px 0 0;text-transform:none;letter-spacing:0;font-size:12.5px;line-height:1.5">Captures are compulsory and multi-jumps must be completed. Click a piece, then a highlighted square (click each landing in turn for a multi-jump).</p></div>
        <div class="panel"><div class="micro" style="margin-bottom:6px">Moves</div><div class="ckmoves" id="ckMoves"></div></div></div></div>`;
    const bd = $('#ckBoard', root), lv = $('#ckLevel', root), sqs = [];
    LEVELS.forEach((l, i) => { const o = el('option', '', (i + 1) + ' - ' + l.n); o.value = i; lv.appendChild(o); }); lv.value = S.level;
    function buildBoard() { bd.innerHTML = ''; for (let k = 0; k < 64; k++) { const i = S.human === C.BLACK ? 63 - k : k, d = el('div', 'cs ' + (C.DARK(i) ? 'd' : 'l')); d.dataset.i = i; sqs[i] = d; bd.appendChild(d); } }   // the human always sits at the bottom
    const legal = () => C.moves(S.pos);
    const myTurn = () => !S.over && !S.busy && !S.anim && S.pos.turn === S.human;
    const status = (a, b) => { $('#ckStatus', root).innerHTML = a + (b ? '<small>' + b + '</small>' : ''); };

    function render() {
      const ms = myTurn() ? legal() : [], movable = new Set(ms.map((m) => m.path[0])), tg = new Set();
      const cand = S.sel >= 0 ? ms.filter((m) => m.path[0] === S.sel && (!S.prefix || S.prefix.every((p, k) => m.path[k] === p))) : [];
      const k = S.prefix ? S.prefix.length : 1; cand.forEach((m) => tg.add(m.path[k]));
      for (let i = 0; i < 64; i++) {
        const d = sqs[i]; if (!d) continue; d.classList.toggle('sel', i === S.sel); d.classList.toggle('tgt', tg.has(i)); d.classList.toggle('hint', !!S.hint && S.hint.path.includes(i)); d.classList.toggle('last', !!S.last && (i === S.last.path[0] || i === S.last.path[S.last.path.length - 1]));
        let pe = d.querySelector('.ck'); const p = S.pos.b[i];
        if (!p) { if (pe) pe.remove(); continue; }
        const cls = 'ck ' + (p > 0 ? 'b' : 'r') + (i === S.sel ? ' sel' : '') + (movable.has(i) && S.sel < 0 ? ' canmove' : '');
        if (!pe) { pe = el('div', cls); d.appendChild(pe); } else pe.className = cls;
        const kg = pe.querySelector('.kg'); if (Math.abs(p) === 2 && !kg) pe.appendChild(el('div', 'kg', CROWN)); else if (Math.abs(p) === 1 && kg) kg.remove();
      }
      const pc = C.pcount(S.pos), mk = (cls, c, n) => `<span class="dot" style="background:${c}"></span>${cls} <b>${n}</b>`;
      const top = S.human === C.BLACK ? 'Red' : 'Black', topN = S.human === C.BLACK ? pc.red : pc.black, topC = S.human === C.BLACK ? '#c0283a' : '#25272d', botC = S.human === C.BLACK ? '#25272d' : '#c0283a', botN = S.human === C.BLACK ? pc.black : pc.red;
      $('#ckTop', root).innerHTML = mk('Engine - ' + top, topC, topN); $('#ckBot', root).innerHTML = mk('You - ' + (S.human === C.BLACK ? 'Black' : 'Red'), botC, botN);
      const m = $('#ckMoves', root); m.innerHTML = ''; for (let i = 0; i < S.log.length; i += 2) { m.appendChild(el('span', 'no', (i / 2 + 1) + '.')); for (let k2 = 0; k2 < 2; k2++) m.appendChild(el('span', 'm' + (i + k2 === S.log.length - 1 ? ' last' : ''), S.log[i + k2] || '')); }
      m.scrollTop = m.scrollHeight;
    }
    function refreshStatus() {
      if (S.over) return; const forced = legal().some((m) => m.caps.length);
      if (S.busy) status('Engine is thinking...', ''); else if (S.pos.turn === S.human) status('Your move', forced ? 'Capture is compulsory' : ''); else status('Engine to move', '');
    }
    const place = (i) => { const r = bd.getBoundingClientRect(), d = sqs[i].getBoundingClientRect(); return [d.left - r.left, d.top - r.top]; };
    async function animate(m) {
      S.anim = true; const from = sqs[m.path[0]], pe = from.querySelector('.ck'); if (!pe || P.reduced) { S.anim = false; return; }
      const fly = pe.cloneNode(true); fly.classList.add('fly'); fly.classList.remove('canmove', 'sel'); const sz = sqs[0].getBoundingClientRect().width; fly.style.width = sz * 0.78 + 'px'; fly.style.height = sz * 0.78 + 'px';
      const off = sz * 0.11; bd.appendChild(fly); pe.style.visibility = 'hidden'; let [x, y] = place(m.path[0]); fly.style.left = x + off + 'px'; fly.style.top = y + off + 'px';
      for (let k = 1; k < m.path.length; k++) {
        const [nx, ny] = place(m.path[k]), jumped = m.caps.length > 0;
        await fly.animate([{ transform: 'translate(0,0) scale(1)' }, { transform: `translate(${(nx - x) / 2}px,${(ny - y) / 2}px) scale(${jumped ? 1.25 : 1.05})`, offset: .5 }, { transform: `translate(${nx - x}px,${ny - y}px) scale(1)` }], { duration: jumped ? 300 : 220, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'forwards' }).finished.catch(() => {});
        fly.style.left = nx + off + 'px'; fly.style.top = ny + off + 'px'; fly.getAnimations().forEach((a) => a.cancel());
        if (jumped) { const cap = sqs[m.caps[k - 1]].querySelector('.ck'); if (cap) { cap.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.4) rotate(40deg)' }], { duration: 220, fill: 'forwards' }); sfx.jump(1); } }
        x = nx; y = ny;
      }
      fly.remove(); S.anim = false;
    }
    async function play(m, byHuman) {
      S.stack.push({ pos: S.pos, log: S.log.slice(), last: S.last }); S.sel = -1; S.prefix = null; S.hint = null; const note = C.notation(m);
      if (!m.caps.length) sfx.slide(); await animate(m); if (S.dead) return;
      S.pos = C.apply(S.pos, m); S.log.push(note); S.last = m; if (m.promo) { sfx.crown(); const ce = sqs[m.path[m.path.length - 1]]; if (P.fx && ce) P.fx.sparkle(ce, { colors: ['#ffd166', '#fff3b0', '#ffae2a'] }); } render();
      const st = C.status(S.pos); if (st.over) return finish(st); refreshStatus(); if (S.pos.turn !== S.human) engine();
    }
    function finish(st) {
      S.over = true; S.res = st; S.busy = false; const win = st.winner === S.human, draw = st.winner === null;
      status(draw ? 'Draw' : win ? 'You win!' : 'Engine wins', st.reason); if (draw) sfx.draw(); else if (win) { sfx.win(2); if (P.fx) { P.fx.fireworks(5); P.fx.confetti(90); } } else sfx.lose();
      setTimeout(() => { if (S.dead) return; const m = el('div', 'modal'); m.innerHTML = `<div class="card"><h3>${draw ? 'Draw' : win ? 'You win!' : 'Engine wins'}</h3><p>${st.reason}</p><div class="row"><button class="btn gold" data-a="n">New game</button><button class="btn" data-a="c">Close</button></div></div>`; m.addEventListener('click', (e) => { const a = e.target.closest('[data-a]'); if (a || e.target === m) { m.remove(); if (a && a.dataset.a === 'n') newGame(S.human); } }); document.body.appendChild(m); S.modal = m; }, 700);
    }
    function engine() {
      if (S.busy || S.over) return; S.busy = true; const my = ++S.token, lvl = LEVELS[S.level]; refreshStatus();
      setTimeout(() => {
        if (S.dead || S.token !== my) return; const t0 = Date.now(), r = C.think(S.pos, { depth: lvl.depth, time: lvl.time, margin: lvl.margin });
        setTimeout(() => { if (S.dead || S.token !== my) return; S.busy = false; if (r && r.move) play(r.move, false); }, Math.max(0, 420 - (Date.now() - t0)));
      }, 30);
    }
    function click(i) {
      if (!myTurn() || !C.DARK(i)) return; sfx.init(); const ms = legal(), p = S.pos.b[i];
      if (S.sel >= 0) {
        const k = S.prefix ? S.prefix.length : 1, cand = ms.filter((m) => m.path[0] === S.sel && (!S.prefix || S.prefix.every((q, n) => m.path[n] === q)) && m.path[k] === i);
        if (cand.length) {
          const full = cand.find((m) => m.path.length === k + 1);
          if (full && cand.length === 1) return play(full, true);
          if (full) return play(full, true);
          S.prefix = (S.prefix || [S.sel]).concat(i); sfx.tick(1.4); return render();   // multi-jump: pick the next landing
        }
      }
      if (p && (p > 0) === (S.human === C.BLACK) && ms.some((m) => m.path[0] === i)) { S.sel = i; S.prefix = null; sfx.tick(1.2); render(); }
      else { if (S.sel >= 0) sfx.deny(); S.sel = -1; S.prefix = null; render(); if (p && (p > 0) === (S.human === C.BLACK) && ms.some((m) => m.caps.length)) P.toast('A capture is required'); }
    }
    bd.addEventListener('click', (e) => { const d = e.target.closest('.cs'); if (d) click(+d.dataset.i); });
    function newGame(color) {
      S.token++; S.busy = false; S.anim = false; if (S.modal) S.modal.remove(); S.vt0 = Date.now(); S.cashed = false; S.res = null; S.human = +color; S.pos = C.newPosition(); S.stack = []; S.log = []; S.sel = -1; S.prefix = null; S.over = false; S.hint = null; S.last = null; buildBoard(); sfx.shuffle(3); render(); refreshStatus(); if (S.pos.turn !== S.human) engine();
    }
    root.addEventListener('click', (e) => { const b = e.target.closest('[data-new]'); if (b) { sfx.click(); newGame(b.dataset.new); } });
    lv.addEventListener('change', () => { S.level = +lv.value; try { localStorage.setItem('parlor.ck.level', S.level); } catch (e) { /* ignore */ } sfx.click(); });
    $('#ckUndo', root).addEventListener('click', () => {
      sfx.click(); if (S.busy || S.anim || !S.stack.length) return; S.token++;
      let n = S.pos.turn === S.human ? 2 : 1; while (n-- && S.stack.length) { const s = S.stack.pop(); S.pos = s.pos; S.log = s.log; S.last = s.last; }
      S.over = false; S.sel = -1; S.prefix = null; S.hint = null; render(); refreshStatus(); if (S.pos.turn !== S.human) engine();
    });
    $('#ckHint', root).addEventListener('click', () => { sfx.click(); if (!myTurn()) return; const r = C.think(S.pos, { depth: 8, time: 700 }); if (r && r.move) { S.hint = r.move; render(); } });
    $('#ckResign', root).addEventListener('click', () => { if (S.over) return; sfx.click(); finish({ over: true, winner: S.human ^ 1, reason: 'resignation' }); });
    if (P.voucher && P.voucher.attach) {   // Cash out: ends the game (counts as a resignation if it is still running) and prints a score voucher (voucher.js)
      P.voucher.attach({ game: 'checkers', host: $('#ckResign', root).parentNode, cls: 'sm',
        can: () => (S.dead ? 'This table is closed' : S.cashed ? 'This game was already cashed out: start a new game.' : S.anim ? 'Wait for the move to finish.' : !S.log.length ? 'Play at least one move first.' : null),
        confirm: () => (S.over ? null : 'Cash out and end this game? It counts as a resignation: the position is scored on a collectible voucher and cannot be resumed.'),
        snapshot: () => { const r = S.over && S.res && 'winner' in S.res ? S.res : null; let result = 'cashed'; if (r) result = r.winner === null ? 'draw' : r.winner === S.human ? 'win' : r.reason === 'resignation' ? 'resigned' : 'loss'; return { result, reason: r ? r.reason : '', plies: S.log.length, level: S.level, levels: LEVELS.length, levelName: LEVELS[S.level].n, seconds: (Date.now() - S.vt0) / 1000, color: S.human === C.BLACK ? 'Black' : 'Red' }; },
        settle: (v) => { S.cashed = true; if (!S.over) { S.token++; S.busy = false; S.over = true; S.res = { cashed: true }; S.sel = -1; S.prefix = null; S.hint = null; status('Cashed out', 'Voucher ' + v.serial); render(); } },
        after: () => ({ title: 'Cashed out', sub: 'Your game was scored and printed on a collectible voucher. Score vouchers cannot be redeemed for credits.', actions: [{ label: 'New game', cls: 'gold', run: (close) => { close(); newGame(S.human); } }, { label: 'Voucher box', run: () => P.voucher.open() }] }),
      });
    }
    S.cleanup = () => { S.dead = true; S.token++; if (S.modal) S.modal.remove(); };
    mount.state = S; newGame(C.BLACK); window.__ck = { S, C, play, newGame };
  }
  P.register({ id: 'checkers', name: 'Checkers', tag: 'Engine · Six levels', desc: 'American checkers with compulsory captures, animated multi-jumps, crowns, hints and an engine you can dial from beginner to master.', hue: 350, art, mount, unmount() { if (mount.state) mount.state.cleanup(); mount.state = null; window.__ck = null; } });
})();
