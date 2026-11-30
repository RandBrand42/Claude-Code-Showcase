/* PARLOR - blackjack.js : the blackjack table. Betting with chips, animated dealing, hit / stand / double / split / insurance, a basic-strategy hint,
 * session statistics. Credits come from the shared play-credit bank. Rules and chart: blackjack-core.js */
(function () {
  'use strict';
  const P = window.Parlor, $ = P.$, el = P.el, sfx = P.sfx, K = P.cards, B = P.blackjack, bank = P.bank;
  const CHIPS = [5, 25, 100, 500, 1000], MIN = 5, MAX = 2500;
  const art = () => {
    const c = (r, s, x, rot) => `<g transform="translate(${x} 34) rotate(${rot} 40 100)" style="filter:drop-shadow(0 6px 8px rgba(0,0,0,.5))"><g transform="scale(.58)">${K.svg({ r, s }).replace(/^<svg[^>]*>/, '').replace('</svg>', '')}</g></g>`;
    return `<svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice"><defs><radialGradient id="bjf" cx=".5" cy="0" r="1"><stop offset="0" stop-color="#1f8a55"/><stop offset="1" stop-color="#093d25"/></radialGradient></defs><rect width="320" height="180" fill="url(#bjf)"/>
      <g>${c(1, 0, 78, -10)}${c(13, 1, 120, 4)}</g><g transform="translate(206 112)"><circle r="26" fill="#23262e"/><circle r="26" fill="none" stroke="#e8e8e8" stroke-width="6" stroke-dasharray="9 9"/><circle r="17" fill="none" stroke="rgba(255,255,255,.5)" stroke-dasharray="3 3"/><text y="5" font-size="13" font-weight="800" fill="#fff" text-anchor="middle" font-family="sans-serif">100</text></g><g transform="translate(250 130)"><circle r="22" fill="#c1272d"/><circle r="22" fill="none" stroke="#fff" stroke-width="5" stroke-dasharray="8 8"/><text y="5" font-size="12" font-weight="800" fill="#fff" text-anchor="middle" font-family="sans-serif">5</text></g></svg>`;
  };
  const chipEl = (v, small) => { const b = el(small ? 'span' : 'button', 'chipb c' + v + (small ? ' sm' : ''), '<span>' + (v >= 1000 ? v / 1000 + 'K' : v) + '</span>'); if (!small) { b.type = 'button'; b.setAttribute('aria-label', 'Add ' + v + ' to the bet'); } return b; };
  const chipsFor = (amt) => { const out = []; for (let i = CHIPS.length - 1; i >= 0; i--) while (amt >= CHIPS[i] && out.length < 6) { out.push(CHIPS[i]); amt -= CHIPS[i]; } return out; };
  const stackEl = (amt) => { const s = el('div', 'stack'); chipsFor(amt).forEach((v, i) => { const c = chipEl(v, true); c.style.bottom = i * 5 + 'px'; s.appendChild(c); }); return s; };

  function mount(root) {
    const S = { shoe: B.makeShoe(6), bet: 0, last: 0, hands: [], dealer: [], phase: 'bet', active: -1, wait: null, hint: false, dead: false, sess: { net: 0, rounds: 0, wins: 0, best: 0 }, insBet: 0 };
    root.innerHTML = `<div class="bj"><div class="felt"><div class="shoe"><span id="bjShoe"></span><i></i></div><div class="arc">Blackjack pays 3 to 2</div>
      <div class="bjtable"><div class="bjzone" id="bjDealer"></div><div><div class="bjmsg" id="bjMsg">Place your bet</div><div class="hintline" id="bjHint"></div></div><div class="bjzone" id="bjPlayer"></div>
        <div class="bjctl"><div class="bjbet" id="bjBetRow"></div><div class="rack" id="bjRack"></div><div class="acts" id="bjActs"></div></div></div></div>
      <aside class="bjside"><div class="panel"><div class="micro" style="margin-bottom:8px">This session</div><div id="bjStats"></div></div>
        <div class="panel"><div class="gamebar"><span class="micro">Strategy hint</span><button class="btn sm" id="bjHintBtn" aria-pressed="false">Off</button></div><p class="micro" style="text-transform:none;letter-spacing:0;font-size:12.5px;line-height:1.5;margin:8px 0 0">Highlights the basic-strategy play for the current hand.</p></div>
        <div class="panel"><div class="micro" style="margin-bottom:6px">Table rules</div><ul class="rules"><li>6 decks, reshuffled at 75%</li><li>Dealer stands on all 17s</li><li>Blackjack pays 3 to 2</li><li>Double on any two cards, also after a split</li><li>Split up to 4 hands; split aces get one card</li><li>Insurance pays 2 to 1</li><li>Limits ${MIN} to ${P.fmt(MAX)}</li></ul></div></aside></div>`;
    const dz = $('#bjDealer', root), pz = $('#bjPlayer', root), msg = (a, b) => { $('#bjMsg', root).innerHTML = a + (b ? '<small>' + b + '</small>' : ''); };

    /* ---------- drawing ---------- */
    function handView(h, idx) {
      const v = B.value(h.cards, h.split), d = el('div', 'bjhand' + (idx === S.active ? ' active' : '')), row = el('div', 'bjcards');
      h.cards.forEach((c, i) => { const e = K.el(c, h.down && h.down.includes(i)); e.dataset.i = i; row.appendChild(e); });
      d.appendChild(row);
      if (h.cards.length) { const down = h.down && h.down.length; const tag = el('div', 'badge ' + (h.badge || ''), down ? '?' : (v.natural ? 'BLACKJACK' : v.bust ? 'BUST ' + v.total : (v.soft ? 'Soft ' : '') + v.total)); if (v.natural && !down) tag.classList.add('bj'); if (v.bust) tag.classList.add('bust'); d.appendChild(tag); }
      if (h.bet) { const b = el('div', 'bjbet'); b.appendChild(stackEl(h.bet)); b.appendChild(el('span', '', P.fmt(h.bet))); d.appendChild(b); }
      if (h.note) d.appendChild(el('div', 'badge ' + h.badge, h.note));
      return d;
    }
    function draw() {
      dz.innerHTML = '<div class="lbl">Dealer</div>'; const dh = { cards: S.dealer, down: S.dealerDown ? [1] : [], bet: 0 }; if (S.dealer.length) dz.appendChild(handView(dh, -1));
      pz.innerHTML = '<div class="lbl">' + (S.hands.length > 1 ? 'Your hands' : 'You') + '</div>'; const row = el('div', 'bjhands'); S.hands.forEach((h, i) => row.appendChild(handView(h, i))); pz.appendChild(row);
      $('#bjShoe', root).textContent = S.shoe.length + ' cards'; stats(); controls();
    }
    function stats() {
      const s = S.sess, net = s.net; $('#bjStats', root).innerHTML = `<div class="stat">Rounds<b>${s.rounds}</b></div><div class="stat">Hands won<b>${s.wins}</b></div><div class="stat">Net result<b class="${net > 0 ? 'pos' : net < 0 ? 'neg' : ''}">${net > 0 ? '+' : ''}${P.fmt(net)}</b></div><div class="stat">Credits<b>${P.fmt(bank.amt)}</b></div>`;
    }
    function controls() {
      const rack = $('#bjRack', root), acts = $('#bjActs', root), betRow = $('#bjBetRow', root); rack.innerHTML = ''; acts.innerHTML = ''; betRow.innerHTML = '';
      if (S.phase === 'bet') {
        betRow.innerHTML = ''; if (S.bet) { betRow.appendChild(stackEl(S.bet)); betRow.appendChild(el('span', '', 'Bet ' + P.fmt(S.bet))); } else betRow.appendChild(el('span', '', 'Choose chips'));
        CHIPS.forEach((v) => { const b = chipEl(v); b.disabled = bank.amt - S.bet < v || S.bet + v > MAX; b.addEventListener('click', () => { S.bet += v; sfx.chip(); draw(); }); rack.appendChild(b); });
        const deal = el('button', 'btn gold', 'Deal'); deal.type = 'button'; deal.disabled = S.bet < MIN; deal.addEventListener('click', () => start());
        const clr = el('button', 'btn', 'Clear'); clr.type = 'button'; clr.disabled = !S.bet; clr.addEventListener('click', () => { S.bet = 0; sfx.click(); draw(); });
        const re = el('button', 'btn', 'Rebet ' + (S.last ? P.fmt(S.last) : '')); re.type = 'button'; re.disabled = !S.last || S.last > bank.amt || S.last > MAX; re.addEventListener('click', () => { S.bet = S.last; sfx.chips(3); draw(); });
        acts.append(clr, re, deal); if (bank.amt < MIN && !S.bet) { const t = el('button', 'btn green', 'Out of credits: get 10,000 more'); t.type = 'button'; t.addEventListener('click', () => { bank.reset(); draw(); }); acts.appendChild(t); }
        return;
      }
      if (S.phase === 'insure') { const y = el('button', 'btn gold', 'Insure for ' + P.fmt(Math.floor(S.hands[0].bet / 2))), n = el('button', 'btn', 'No insurance'); y.type = n.type = 'button'; y.addEventListener('click', () => S.wait && S.wait(true)); n.addEventListener('click', () => S.wait && S.wait(false)); acts.append(y, n); return; }
      if (S.phase === 'play' && S.wait) {
        const h = S.hands[S.active], can = canDo(h), rec = S.hint ? B.strategy(h.cards, S.dealer[0], can) : null;
        [['H', 'Hit', true], ['S', 'Stand', true], ['D', 'Double', can.double], ['P', 'Split', can.split]].forEach(([k, label, on]) => { const b = el('button', 'btn' + (k === 'S' ? ' gold' : ''), label); b.type = 'button'; b.disabled = !on; if (rec === k) b.classList.add('rec'); b.addEventListener('click', () => S.wait && S.wait(k)); acts.appendChild(b); });
        $('#bjHint', root).textContent = S.hint ? 'Basic strategy: ' + B.ACTION[rec] : '';
      } else $('#bjHint', root).textContent = '';
    }
    const canDo = (h) => ({ double: h.cards.length === 2 && bank.amt >= h.bet && !h.aces, split: h.cards.length === 2 && B.val(h.cards[0]) === B.val(h.cards[1]) && S.hands.length < 4 && bank.amt >= h.bet && !h.aces });
    const ask = () => new Promise((res) => { S.wait = (v) => { S.wait = null; res(v); }; });

    /* ---------- dealing ---------- */
    async function giveDealer(down) { if (S.shoe.length < 1) S.shoe = B.makeShoe(6); const c = S.shoe.pop(); S.dealer.push(c); if (down) S.dealerDown = true; sfx.deal(); draw(); const e = Array.from(dz.querySelectorAll('.pc')).pop(); if (e && !P.reduced) e.classList.add('flying'); await P.sleep(P.reduced ? 20 : 330); }
    async function givePlayer(h) { if (S.shoe.length < 1) S.shoe = B.makeShoe(6); h.cards.push(S.shoe.pop()); sfx.deal(); draw(); const hs = pz.querySelectorAll('.bjhand'); const e = hs[S.hands.indexOf(h)] && Array.from(hs[S.hands.indexOf(h)].querySelectorAll('.pc')).pop(); if (e && !P.reduced) e.classList.add('flying'); await P.sleep(P.reduced ? 20 : 330); }

    async function start() {
      if (S.phase !== 'bet' || S.bet < MIN || !bank.spend(S.bet)) { P.toast('Not enough credits for that bet'); return; }
      sfx.init(); sfx.chips(3); S.last = S.bet; S.phase = 'deal'; S.dealer = []; S.dealerDown = false; S.insBet = 0; S.hands = [{ cards: [], bet: S.bet }]; S.active = -1; S.bet = 0; msg('Dealing...'); draw();
      if (S.shoe.length < 78) { msg('Shuffling...'); sfx.shuffle(14); S.shoe = B.makeShoe(6); await P.sleep(900); msg('Dealing...'); }
      const h = S.hands[0]; await givePlayer(h); await giveDealer(false); await givePlayer(h); await giveDealer(true); if (S.dead) return;
      const up = S.dealer[0], pN = B.value(h.cards).natural;
      if (up.r === 1 && bank.amt >= Math.floor(h.bet / 2)) { S.phase = 'insure'; msg('Insurance?', 'Dealer shows an Ace: insure against blackjack for half your bet (pays 2 to 1)'); const pend2 = ask(); draw(); const yes = await pend2; if (S.dead) return; if (yes) { S.insBet = Math.floor(h.bet / 2); bank.spend(S.insBet); sfx.chips(2); } }
      if (up.r === 1 || B.val(up) === 10) { msg('Dealer checks for blackjack...'); S.phase = 'deal'; draw(); await P.sleep(900); if (B.value(S.dealer).natural) { return finish(true); } else if (S.insBet) { P.toast('No blackjack: insurance lost'); S.insBet = -S.insBet; } }
      if (pN) return finish(false);
      S.phase = 'play'; for (let i = 0; i < S.hands.length; i++) { await playHand(i); if (S.dead) return; } finish(false);
    }
    async function playHand(i) {
      const h = S.hands[i]; S.active = i;
      while (true) {
        const v = B.value(h.cards, h.split); if (v.bust || v.total === 21 || (h.aces && h.cards.length >= 2)) break;
        S.phase = 'play'; msg(S.hands.length > 1 ? 'Hand ' + (i + 1) + ' of ' + S.hands.length : 'Your move', v.soft ? 'Soft ' + v.total : 'You have ' + v.total); const pending = ask(); draw(); const a = await pending; if (S.dead) return;
        if (a === 'S') break;
        if (a === 'H') { await givePlayer(h); continue; }
        if (a === 'D') { bank.spend(h.bet); sfx.chips(3); h.bet *= 2; await givePlayer(h); break; }
        if (a === 'P') { bank.spend(h.bet); sfx.chips(2); const c2 = h.cards.pop(), aceSplit = c2.r === 1; h.split = true; const nh = { cards: [c2], bet: h.bet, split: true, aces: aceSplit }; h.aces = aceSplit; S.hands.splice(i + 1, 0, nh); draw(); await givePlayer(h); await givePlayer(nh); if (aceSplit) break; continue; }
      }
      S.active = -1; S.wait = null; draw();
    }
    async function finish(dealerNatural) {
      S.phase = 'settle'; S.wait = null; S.active = -1; S.dealerDown = false; draw(); sfx.flip(); await P.sleep(500);
      const live = S.hands.some((h) => { const v = B.value(h.cards, h.split); return !v.bust && !(v.natural); });
      if (!dealerNatural && live) { msg('Dealer plays'); while (B.value(S.dealer).total < 17) { await giveDealer(false); if (S.dead) return; } }
      let net = 0, wins = 0, best = null, bjHit = false;
      if (S.insBet > 0) { if (dealerNatural) { net += S.insBet * 2; bank.add(S.insBet * 3); sfx.chips(5); } } else if (S.insBet < 0) net += S.insBet;
      for (const h of S.hands) {
        const r = B.settle(h.cards, S.dealer, h.split), profit = r.result === 'blackjack' ? Math.floor(h.bet * 1.5) : h.bet * r.mult, back = h.bet + profit; if (back > 0) bank.add(back); net += profit;       // 3:2 rounds down to a whole credit
        h.badge = r.result === 'win' || r.result === 'blackjack' ? 'win' : r.result === 'push' ? 'push' : 'lose'; h.note = r.result === 'blackjack' ? '+' + P.fmt(Math.floor(h.bet * 1.5)) : r.result === 'win' ? '+' + P.fmt(h.bet) : r.result === 'push' ? 'Push' : '-' + P.fmt(h.bet);
        if (r.mult > 0) wins++; if (r.result === 'blackjack') bjHit = true; if (!best || r.mult > best) best = r.result; h.bet = 0;
      }
      S.sess.net += net; S.sess.rounds++; S.sess.wins += wins; S.sess.big = Math.max(S.sess.big || 0, net);
      const headline = bjHit ? 'Blackjack!' : net > 0 ? 'You win ' + P.fmt(net) : net < 0 ? (S.hands.every((h) => B.value(h.cards, h.split).bust) ? 'Bust' : 'Dealer wins') : 'Push';
      msg(headline, net > 0 ? 'Paid to your credits' : net < 0 ? 'Lost ' + P.fmt(-net) : 'Bet returned');
      if (bjHit) { sfx.blackjack(); if (P.fx) { P.fx.fireworks(3); P.fx.confetti(70); } } else if (net > 0) { sfx.win(1); sfx.chips(6); if (P.fx) P.fx.burst(innerWidth / 2, innerHeight * 0.6, { n: 40, speed: 6, ring: 120 }); } else if (net < 0) { if (S.hands.every((h) => B.value(h.cards, h.split).bust)) sfx.bust(); else sfx.lose(); } else sfx.push();
      S.phase = 'bet'; S.bet = 0; draw(); S.hands.forEach((h) => { h.bet = 0; });
    }
    $('#bjHintBtn', root).addEventListener('click', (e) => { S.hint = !S.hint; e.currentTarget.textContent = S.hint ? 'On' : 'Off'; e.currentTarget.setAttribute('aria-pressed', S.hint); sfx.click(); draw(); });
    const unsub = (n) => { if (S.phase === 'bet') draw(); }; bank.subs.add(unsub);
    if (P.voucher && P.voucher.attach) {   // Cash out: the whole balance leaves the table as a credit voucher and the session ends (voucher.js)
      const pn = el('div', 'panel vcashpanel'); pn.innerHTML = '<div class="micro">Cash out</div><p>Take your whole balance off the table as a collectible voucher and end the session. Redeem it later from the Voucher box.</p>'; const side = $('.bjside', root); side.insertBefore(pn, side.firstChild);
      P.voucher.attach({ game: 'blackjack', host: pn,
        can: () => (S.dead ? 'This table is closed' : S.phase !== 'bet' ? 'Finish the hand first: your chips are on the table.' : bank.amt < 1 ? 'Nothing to cash out: your balance is 0.' : null),
        snapshot: () => ({ balance: bank.amt, rounds: S.sess.rounds, wins: S.sess.wins, net: S.sess.net, big: S.sess.big || 0 }),
        settle: (v) => { S.bet = 0; bank.add(-v.value); S.sess = { net: 0, rounds: 0, wins: 0, best: 0, big: 0 }; msg('Session ended', 'Voucher ' + v.serial + ' printed'); draw(); },
        after: (v) => ({ title: 'Session ended', sub: 'You cashed out ' + P.fmt(v.value) + ' play credits. The balance is on this voucher: redeem it from the Voucher box, or take a new buy-in.', actions: [{ label: 'New buy-in (10,000)', cls: 'gold', run: (close) => { if (bank.amt === 0) bank.reset(); close(); } }, { label: 'Voucher box', run: () => P.voucher.open() }] }),
      });
    }
    S.cleanup = () => { S.dead = true; S.wait = null; bank.subs.delete(unsub); };
    mount.state = S; draw(); window.__bj = { S, B };
  }
  P.register({ id: 'blackjack', name: 'Blackjack', tag: 'Play credits · Strategy hints', desc: 'Six-deck blackjack with split, double and insurance, animated dealing, chip betting and a hint button backed by the basic-strategy chart.', hue: 150, usesBank: true, art, mount, unmount() { if (mount.state) mount.state.cleanup(); mount.state = null; window.__bj = null; } });
})();
