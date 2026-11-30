/* PARLOR - poker.js : Texas hold'em against three computer opponents (a four-player freeze-out). Engine and AI: poker-core.js.
 * Chips here are tournament chips, separate from the play-credit bank. Blinds rise every six hands. */
(function () {
  'use strict';
  const P = window.Parlor, $ = P.$, el = P.el, sfx = P.sfx, K = P.cards, PK = P.poker;
  const SEATS = [{ pos: 'me', name: 'You', h: 40, human: true }, { pos: 'left', name: 'Rosa', h: 340, style: 'rock', tag: 'tight' }, { pos: 'top', name: 'Kai', h: 200, style: 'shark', tag: 'sharp' }, { pos: 'right', name: 'Ziggy', h: 20, style: 'maniac', tag: 'wild' }];
  const art = () => {
    const c = (r, s, x, rot) => `<g transform="translate(${x} 30) rotate(${rot} 40 100)" style="filter:drop-shadow(0 6px 8px rgba(0,0,0,.5))"><g transform="scale(.56)">${K.svg({ r, s }).replace(/^<svg[^>]*>/, '').replace('</svg>', '')}</g></g>`;
    return `<svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice"><defs><radialGradient id="pkf" cx=".5" cy=".3" r="1"><stop offset="0" stop-color="#17707a"/><stop offset="1" stop-color="#09353c"/></radialGradient></defs><rect width="320" height="180" fill="url(#pkf)"/><g>${c(1, 1, 60, -14)}${c(1, 0, 100, -4)}${c(13, 3, 140, 6)}${c(12, 3, 180, 14)}</g>
      <g transform="translate(246 130)"><circle r="22" fill="#6a2fb3"/><circle r="22" fill="none" stroke="#fff" stroke-width="5" stroke-dasharray="8 8"/><text y="5" font-size="12" font-weight="800" fill="#fff" text-anchor="middle" font-family="sans-serif">500</text></g><g transform="translate(278 144)"><circle r="18" fill="#d49a1f"/><circle r="18" fill="none" stroke="#fff2c4" stroke-width="4" stroke-dasharray="7 7"/></g></svg>`;
  };
  const chipVals = [1000, 500, 100, 25, 5];
  const chipStack = (amt) => { const w = el('span', ''); w.style.display = 'inline-flex'; let n = 0; for (const v of chipVals) { while (amt >= v && n < 4) { const c = el('span', 'chipb sm c' + v, '<span>' + (v >= 1000 ? '1K' : v) + '</span>'); c.style.marginLeft = n ? '-22px' : '0'; w.appendChild(c); amt -= v; n++; } } if (!n && amt > 0) { const c = el('span', 'chipb sm c5', '<span>' + amt + '</span>'); w.appendChild(c); } return w; };

  function mount(root) {
    const rng = K.mulberry((Math.random() * 4294967296) >>> 0);
    const S = { t: null, human: 0, odds: false, dead: false, wait: null, logIdx: 0, place: 0, revealed: false, winners: [], hands: 0 };
    root.innerHTML = `<div class="pk"><div><div class="ptable" id="pT"></div><div class="pact" id="pAct"></div></div>
      <aside class="pside"><div class="panel"><div class="gamebar" style="justify-content:space-between"><span class="micro">Blinds</span><b id="pBlinds" style="font-family:var(--mono)"></b></div><div class="gamebar" style="justify-content:space-between;margin-top:6px"><span class="micro">Hand</span><b id="pHandNo" style="font-family:var(--mono)"></b></div>
        <div class="gamebar" style="margin-top:10px"><span class="micro">Odds helper</span><button class="btn sm" id="pOddsBtn" aria-pressed="false">Off</button></div><div class="odds" id="pOdds"></div></div>
        <div class="panel"><div class="micro" style="margin-bottom:6px">Hand log</div><div class="plog" id="pLog"></div></div>
        <div class="panel"><button class="btn gold" id="pNew" style="width:100%">New tournament</button><p class="micro" style="text-transform:none;letter-spacing:0;font-size:12.5px;line-height:1.5;margin:10px 0 0">Four players, 1,500 chips each, blinds rise every 6 hands. Last one standing wins. Tournament chips are separate from your play credits.</p></div></aside></div>`;
    const T = $('#pT', root), act = $('#pAct', root), msgEl = (a, b) => { const m = $('#pMsg', root); if (m) m.innerHTML = a + (b ? '<small>' + b + '</small>' : ''); };

    function newTournament() {
      S.t = new PK.Table({ players: SEATS.map((s) => ({ name: s.name, human: s.human, style: s.style })), stack: 1500, rng: Math.random, handsPerLevel: 6 }); S.logIdx = 0; S.wait = null; S.revealed = false; S.winners = []; S.place = 0; S.bestHand = ''; S.bestScore = -1; S.cashed = false; S.token = (S.token || 0) + 1; $('#pLog', root).innerHTML = ''; sfx.shuffle(8); loop(S.token);
    }
    const addLog = (html) => { const l = $('#pLog', root), p = el('p', '', html); l.appendChild(p); l.scrollTop = l.scrollHeight; };
    const seatName = (i) => S.t.players[i].name;

    /* ---------- rendering ---------- */
    function render(opts) {
      opts = opts || {}; const t = S.t; T.innerHTML = '';
      SEATS.forEach((def, i) => {
        const p = t.players[i], seat = el('div', 'seat s-' + def.pos + (p.folded && !p.out ? ' folded' : '') + (p.out ? ' out' : '') + (t.toAct === i && t.phase === 'bet' ? ' turn' : '') + (S.winners.includes(i) ? ' win' : ''));
        const plate = el('div', 'plate', `<div class="av" style="--h:${def.h}">${def.name[0]}</div><div class="nm">${def.name}${def.tag ? ' <span style="color:var(--ink3);font-weight:500">' + def.tag + '</span>' : ''}<small>${p.out ? 'OUT' : P.fmt(p.stack)}</small></div>`);
        if (t.button === i && t.phase !== 'idle') plate.appendChild(el('div', 'dealerbtn', 'D')); seat.appendChild(plate);
        if (p.hole.length && !p.out) {
          const show = def.human || (S.revealed && !p.folded), row = el('div', 'hole');
          p.hole.forEach((c, k) => { const ce = K.el(c, !show); if (opts.dealIn) { ce.classList.add('deal-in'); ce.style.animationDelay = (i * 0.12 + k * 0.5) + 's'; } if (S.revealed && !def.human && show && !p.folded) { ce.classList.add('down'); setTimeout(() => ce.classList.remove('down'), 60 + i * 150); } if (p.folded && !def.human) ce.style.visibility = 'hidden'; if (S.winners.includes(i) && S.bestFive) ce.classList.add('win'); row.appendChild(ce); });
          seat.appendChild(row);
        }
        seat.appendChild(el('div', 'say', p.folded && !p.out ? 'fold' : p.last && t.phase === 'bet' ? p.last : '')); const bet = el('div', 'pbet'); if (p.bet > 0) { bet.appendChild(chipStack(p.bet)); bet.appendChild(el('span', '', P.fmt(p.bet))); } seat.appendChild(bet);
        T.appendChild(seat);
      });
      const board = el('div', 'pboard'); const row = el('div', 'board5');
      for (let i = 0; i < 5; i++) { const c = t.board[i]; if (c) { const ce = K.el(c, false); if (opts.newFrom !== undefined && i >= opts.newFrom) { ce.classList.add('deal-in'); ce.style.animationDelay = (i - opts.newFrom) * 0.16 + 's'; ce.style.setProperty('--fy', '-60px'); } if (S.winCards && S.winCards.has(K.id(c))) ce.classList.add('win'); row.appendChild(ce); } else row.appendChild(el('div', 'slot')); }
      board.appendChild(row); const pot = el('div', 'potline', '<small>Pot</small>' + P.fmt(t.potTotal())); board.appendChild(pot); board.appendChild(el('div', 'pmsg', '')); board.lastChild.id = 'pMsg'; T.appendChild(board);
      $('#pBlinds', root).textContent = t.sb + ' / ' + t.bb; $('#pHandNo', root).textContent = '#' + t.handNo; odds();
    }
    function odds() {
      const o = $('#pOdds', root); if (!S.odds || !S.t || S.t.phase === 'idle') { o.textContent = ''; return; } const p = S.t.players[S.human]; if (!p.hole.length || p.out) { o.textContent = ''; return; }
      const n = Math.max(1, S.t.inHand().length - 1), eq = PK.equity(p.hole, S.t.board, n, 600, rng), made = S.t.board.length >= 3 ? PK.describe(PK.evaluate(p.hole.concat(S.t.board))) : (p.hole[0].r === p.hole[1].r ? 'Pocket pair' : 'Starting hand');
      o.innerHTML = made + '<br>Win chance about <b>' + Math.round(eq * 100) + '%</b> against ' + n + ' random hand' + (n > 1 ? 's' : '');
    }

    /* ---------- events from the engine become sounds and log lines ---------- */
    function drain() {
      const t = S.t; while (S.logIdx < t.log.length) {
        const e = t.log[S.logIdx++];
        if (e.type === 'action') { const n = seatName(e.seat); if (e.action === 'fold') { sfx.fold(); addLog('<b>' + n + '</b> folds'); } else if (e.action === 'check') { sfx.check_(); addLog('<b>' + n + '</b> checks'); } else if (e.action === 'call') { sfx.bet(); addLog('<b>' + n + '</b> calls ' + P.fmt(e.amount)); } else if (e.action === 'raise') { sfx.bet(); addLog('<b>' + n + '</b> ' + (e.to === e.amount ? 'bets' : 'raises to') + ' ' + P.fmt(e.to)); } else { sfx.allin(); addLog('<b>' + n + '</b> is all-in (' + P.fmt(e.to || e.amount) + ')'); } }
        else if (e.type === 'street') { sfx.deal(); addLog('-- ' + e.street.toUpperCase() + ': ' + e.board.map((c) => K.RANK[c.r] + K.SUIT_CH[c.s]).join(' ')); }
        else if (e.type === 'deal') addLog('<b>Hand #' + e.hand + '</b>: ' + (e.button === S.human ? 'You have' : seatName(e.button) + ' has') + ' the button');
        else if (e.type === 'level') { addLog('<b>Blinds up to ' + e.sb + '/' + e.bb + '</b>'); P.toast('Blinds are now ' + e.sb + ' / ' + e.bb); }
      }
    }
    const sleep = (ms) => P.sleep(P.reduced ? Math.min(ms, 60) : ms);

    /* ---------- the human's action bar ---------- */
    function humanTurn() {
      return new Promise((resolve) => {
        const t = S.t, L = t.legal(S.human), p = t.players[S.human], pot = t.potTotal(); act.innerHTML = '';
        const done = (a, amt) => { S.wait = null; act.innerHTML = ''; resolve({ action: a, amount: amt }); }; S.wait = done;
        const fold = el('button', 'btn red', 'Fold'); fold.type = 'button'; fold.addEventListener('click', () => done('fold')); act.appendChild(fold);
        const call = el('button', 'btn green', L.canCheck ? 'Check' : (L.allInCall ? 'Call all-in ' + P.fmt(L.callAmt) : 'Call ' + P.fmt(L.callAmt))); call.type = 'button'; call.addEventListener('click', () => done(L.canCheck ? 'check' : 'call')); act.appendChild(call);
        if (L.canRaise) {
          const box = el('div', 'raisebox'), min = L.minRaiseTo, max = L.maxRaiseTo, slider = el('input'), num = el('input'), go = el('button', 'btn gold', ''); slider.type = 'range'; slider.min = min; slider.max = max; slider.step = 1; slider.value = min; num.type = 'number'; num.min = min; num.max = max; num.value = min; go.type = 'button';
          const lab = () => { go.textContent = (t.currentBet === 0 ? 'Bet ' : 'Raise to ') + P.fmt(+num.value) + (+num.value >= max ? ' (all-in)' : ''); }; lab();
          const set = (v) => { v = Math.max(min, Math.min(max, Math.round(v))); slider.value = v; num.value = v; lab(); sfx.tick(1 + (v - min) / Math.max(1, max - min)); };
          slider.addEventListener('input', () => set(+slider.value)); num.addEventListener('change', () => set(+num.value)); go.addEventListener('click', () => done('raise', +num.value));
          box.appendChild(slider); box.appendChild(num); [['Min', min], ['1/2 pot', t.currentBet + Math.round((pot + L.toCall) / 2)], ['Pot', t.currentBet + pot + L.toCall], ['All-in', max]].forEach(([n, v]) => { const b = el('button', 'btn sm', n); b.type = 'button'; b.addEventListener('click', () => set(v)); box.appendChild(b); }); box.appendChild(go); act.appendChild(box);
        }
      });
    }

    /* ---------- the game loop ---------- */
    async function loop(token) {
      const alive = () => !S.dead && S.token === token;
      while (alive()) {
        const t = S.t; if (t.over()) break;
        S.revealed = false; S.winners = []; S.winCards = null; t.startHand(); S.logIdx = Math.max(0, S.logIdx); sfx.shuffle(5); render({ dealIn: true }); for (let i = 0; i < 4; i++) { sfx.deal(); await sleep(120); } drain(); msgEl('Hand ' + t.handNo, 'Blinds ' + t.sb + ' / ' + t.bb);
        await sleep(P.reduced ? 20 : 900); if (!alive()) return;
        let lastBoard = t.board.length;
        while (t.phase === 'bet' && alive()) {
          const seat = t.toAct; render({ newFrom: t.board.length > lastBoard ? lastBoard : undefined }); lastBoard = t.board.length; const pl = t.players[seat];
          if (pl.human) { msgEl('Your turn', ''); odds(); const d = await humanTurn(); if (!alive()) return; try { t.act(seat, d.action, d.amount); } catch (e) { P.toast(e.message); } }
          else { msgEl(pl.name + ' is thinking', ''); await sleep(700 + Math.random() * 900); if (!alive()) return; const d = PK.decide(t, seat); t.act(seat, d.action, d.amount); }
          drain(); render({ newFrom: t.board.length > lastBoard ? lastBoard : undefined }); if (t.phase === 'bet' && t.board.length > lastBoard) { await sleep(500); } lastBoard = t.board.length;
        }
        if (!alive()) return; await showResult(); if (!alive()) return;
        if (t.over()) break;
        if (t.players[S.human].out) break;
        await nextButton(); if (!alive()) return;
      }
      if (alive()) gameOver();
    }
    async function showResult() {
      const t = S.t, r = t.result; drain(); const mine = r.hands && r.hands[S.human]; if (mine && mine.score > S.bestScore) { S.bestScore = mine.score; S.bestHand = mine.name; } S.revealed = !r.uncontested; S.winners = Array.from(new Set(r.pots.flatMap((p) => p.winners)));
      if (!r.uncontested) { const win = S.winners[0], hand = r.hands[win]; S.winCards = new Set(t.board.concat(t.players[win].hole).map(K.id)); }
      render({}); const lines = [];
      for (const pot of r.pots) { const names = pot.winners.map(seatName).join(' and '); lines.push(names + ' win' + (pot.winners.length === 1 ? 's' : '') + ' ' + P.fmt(pot.amount)); }
      const best = !r.uncontested ? r.hands[S.winners[0]].name : 'everyone else folded'; msgEl(S.winners.map(seatName).join(' & ') + (S.winners.length > 1 ? ' split' : ' wins'), lines.join(' · ') + ' - ' + best);
      addLog('<b>' + lines.join('; ') + '</b>' + (r.uncontested ? '' : ' (' + best + ')'));
      if (!r.uncontested) for (const id of Object.keys(r.hands)) if (+id !== S.winners[0]) addLog(seatName(+id) + ': ' + r.hands[id].name);
      if (S.winners.includes(S.human)) { sfx.win(S.winners.length === 1 ? 2 : 1); sfx.chips(8); if (P.fx) { P.fx.burst(innerWidth / 2, innerHeight * 0.55, { n: 44, speed: 6.5, ring: 130 }); if (S.winners.length === 1 && best && /flush|full|four|straight|royal/i.test(best)) P.fx.fireworks(3); } } else { sfx.chips(5); }
      await sleep(600);
    }
    function nextButton() {
      return new Promise((resolve) => { act.innerHTML = ''; const b = el('button', 'btn gold', 'Deal next hand'); b.type = 'button'; S.wait = () => { S.wait = null; act.innerHTML = ''; resolve(); }; b.addEventListener('click', () => S.wait && S.wait()); act.appendChild(b); b.focus({ preventScroll: true }); });
    }
    function gameOver() {
      const t = S.t, youOut = t.players[S.human].out, alive = t.players.filter((p) => !p.out), place = youOut ? t.players.filter((p) => p.out).length === t.players.length ? 4 : alive.length + 1 : 1;
      const m = el('div', 'modal'), title = !youOut && alive.length === 1 ? 'You win the tournament!' : 'You were eliminated';
      m.innerHTML = `<div class="card"><h3>${title}</h3><p>${youOut ? 'You finished in place ' + Math.min(4, place) + ' of 4.' : 'You outlasted all three opponents in ' + t.handNo + ' hands.'}</p><div class="row"><button class="btn gold" data-a="n">New tournament</button><button class="btn" data-a="c">Close</button></div></div>`;
      m.addEventListener('click', (e) => { const a = e.target.closest('[data-a]'); if (a || e.target === m) { m.remove(); if (a && a.dataset.a === 'n') newTournament(); } }); document.body.appendChild(m); S.modal = m; if (youOut) sfx.lose(); else { sfx.win(2); sfx.chips(12); if (P.fx) { P.fx.fireworks(6); P.fx.confetti(120); } }
    }
    $('#pNew', root).addEventListener('click', () => { sfx.click(); if (S.modal) S.modal.remove(); newTournament(); });
    $('#pOddsBtn', root).addEventListener('click', (e) => { S.odds = !S.odds; e.currentTarget.textContent = S.odds ? 'On' : 'Off'; e.currentTarget.setAttribute('aria-pressed', S.odds); sfx.click(); odds(); });
    const keys = (ev) => { if (!S.wait || ev.target.closest('input')) return; if (ev.key === 'f' || ev.key === 'F') { const b = act.querySelector('.btn.red'); if (b) b.click(); } else if (ev.key === 'c' || ev.key === 'C') { const b = act.querySelector('.btn.green'); if (b) b.click(); } else if (ev.key === 'Enter') { const b = act.querySelector('.btn.gold'); if (b) b.click(); } };
    addEventListener('keydown', keys);
    if (P.voucher && P.voucher.attach) {   // Cash out: ends the tournament and prints your chips on a score voucher; chips already in the pot are forfeited (voucher.js)
      const pl = () => S.t.players[S.human], host = $('#pNew', root).parentNode;
      const cb = P.voucher.attach({ game: 'poker', host, before: $('#pNew', root).nextElementSibling,
        can: () => (S.dead ? 'This table is closed' : S.cashed ? 'This tournament was already cashed out: start a new one.' : null),
        confirm: () => (S.t.over() ? null : 'Cash out and end this tournament? Your chips are printed on a collectible voucher.' + (pl().bet > 0 ? ' The ' + P.fmt(pl().bet) + ' you already put in the pot is forfeited.' : '')),
        snapshot: () => ({ chips: pl().stack, hands: S.t.handNo, best: S.bestHand, won: S.t.over() && !pl().out, out: !!pl().out }),
        settle: (v) => { S.cashed = true; S.token++; S.wait = null; act.innerHTML = ''; if (S.modal) { S.modal.remove(); S.modal = null; } render(); msgEl('Cashed out', 'Voucher ' + v.serial); const nb = el('button', 'btn gold', 'New tournament'); nb.type = 'button'; nb.addEventListener('click', () => { sfx.click(); newTournament(); }); act.appendChild(nb); },
        after: () => ({ title: 'Cashed out', sub: 'Your tournament result was printed on a collectible voucher. Score vouchers cannot be redeemed for credits.', actions: [{ label: 'New tournament', cls: 'gold', run: (close) => { close(); newTournament(); } }, { label: 'Voucher box', run: () => P.voucher.open() }] }),
      });
      cb.button.style.cssText = 'width:100%;margin-top:8px';
    }
    S.cleanup = () => { S.dead = true; S.token++; if (S.modal) S.modal.remove(); removeEventListener('keydown', keys); };
    mount.state = S; window.__pk = { S, PK }; newTournament();
  }
  P.register({ id: 'poker', name: 'Poker', tag: "Texas hold'em · Freeze-out", desc: "No-limit Texas hold'em against three computer opponents with distinct styles, side pots, rising blinds and an optional odds helper.", hue: 190, art, mount, unmount() { if (mount.state) mount.state.cleanup(); mount.state = null; window.__pk = null; } });
})();
