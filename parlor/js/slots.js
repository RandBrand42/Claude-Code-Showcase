/* PARLOR - slots.js : "Lantern Link: Joy & Fortune", a 5x3 ways slot with Hold & Spin, Free Games and progressive jackpots (play credits only).
 * The maths and every random outcome come from slots-core.js; this file animates them: spinning reels, anticipation, win presentation, the three
 * features, jackpot celebrations, particles and sound. A round is decided in full BEFORE it is animated, like a real machine. */
(function () {
  'use strict';
  const P = window.Parlor, $ = P.$, el = P.el, sfx = P.sfx, SL = P.slots, ART = P.slotsArt, bank = P.bank;
  const SY = SL.SYM, BETS = SL.BETS, PRM = SL.PARAMS, MKEY = 'parlor.v1.slots.meters', TIERS = ['mini', 'minor', 'major', 'grand'];
  const rng = () => { try { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] / 4294967296; } catch (e) { return Math.random(); } };
  const symCache = {}; const svgFor = (s, o) => { const k = s === SY.ORB ? 'o' + o.k + o.v : s; return symCache[k] || (symCache[k] = ART.sym(s, o)); };
  const cellHTML = (s, o, cls) => `<div class="cell${cls ? ' ' + cls : ''}" data-s="${s}">${svgFor(s, o)}</div>`;
  const art = () => `<svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice"><defs><radialGradient id="lbg" cx=".5" cy=".1" r="1"><stop offset="0" stop-color="#8a1224"/><stop offset="1" stop-color="#26050b"/></radialGradient></defs><rect width="320" height="180" fill="url(#lbg)"/>
    <g fill="none" stroke="#e9b44c" stroke-width="3"><rect x="24" y="22" width="272" height="136" rx="12"/></g>
    <g>${[0, 1, 2, 3, 4].map((i) => `<rect x="${34 + i * 52}" y="32" width="46" height="116" rx="6" fill="#2a0710" stroke="#e9b44c" stroke-opacity=".5"/>`).join('')}</g>
    <g transform="translate(57 60)"><ellipse rx="17" ry="19" fill="#d11b24" stroke="#5a060d" stroke-width="2"/><rect x="-10" y="-23" width="20" height="6" rx="2" fill="#ffd15c"/><rect x="-10" y="17" width="20" height="6" rx="2" fill="#ffd15c"/></g>
    <g transform="translate(109 100)"><circle r="19" fill="#bfeeff" stroke="#1d5f84" stroke-width="2"/><text y="6" text-anchor="middle" font-family="Georgia,serif" font-weight="900" font-size="18" fill="#0b3550">5</text></g>
    <g transform="translate(161 62)"><path d="M-20 6Q-22 -8 -6 -10Q0 -22 0 -22Q10 -22 14 -10Q24 -8 22 6Q14 14 0 14Q-14 14 -20 6Z" fill="#ffd15c" stroke="#6b4408" stroke-width="2"/></g>
    <g transform="translate(213 100)"><circle r="19" fill="#a45bff" stroke="#fff" stroke-opacity=".6" stroke-width="2"/><text y="5" text-anchor="middle" font-family="Georgia,serif" font-weight="900" font-size="12" fill="#fff">MAJOR</text></g>
    <g transform="translate(265 62)"><circle r="19" fill="#ffd15c" stroke="#6b4408" stroke-width="2"/><circle r="14" fill="#d11b24"/><text y="4" text-anchor="middle" font-family="Georgia,serif" font-weight="900" font-size="9" fill="#ffe9a0">WILD</text></g>
    <text x="160" y="14" text-anchor="middle" font-family="Georgia,serif" font-weight="900" font-size="12" fill="#ffd98a" letter-spacing="3">LANTERN LINK</text></svg>`;

  function mount(root) {
    root.insertAdjacentHTML('afterbegin', ART.defs);
    let meters = Object.assign({}, PRM.meters); try { const m = JSON.parse(localStorage.getItem(MKEY) || 'null'); if (m && TIERS.every((t) => m[t] >= PRM.meters[t])) meters = m; } catch (e) { /* defaults */ }
    const S = { bi: +(localStorage.getItem('parlor.slots.bet') || 3), meters, shown: Object.assign({}, meters), busy: false, turbo: false, auto: 0, dead: false, roundOwed: 0, win: 0, cur: null, loop: null, stats: { spins: 0, wagered: 0, won: 0, best: 0 }, tickRaf: 0, hl: null };
    if (!(S.bi >= 0 && S.bi < BETS.length)) S.bi = 3;
    root.innerHTML += `<div class="mach" id="mach"><div class="embers" aria-hidden="true">${Array.from({ length: 20 }, (_, i) => `<i style="left:${(i * 37 + 5) % 100}%;animation-delay:-${((i * 0.73) % 6).toFixed(2)}s;animation-duration:${(5 + (i % 4)).toFixed(1)}s;--dx:${(i % 2 ? 1 : -1) * (12 + i * 3)}px"></i>`).join('')}</div><div class="lanterns">${[6, 22, 38, 54, 70, 86, 94].map((x, i) => `<i style="left:${x}%;animation-delay:-${i * 0.6}s"></i>`).join('')}</div>
      <div class="mq"><div class="logo">LANTERN LINK</div><div class="sub">Joy &amp; Fortune</div></div>
      <div class="jps">${['grand', 'major', 'minor', 'mini'].map((t) => `<div class="jp ${t}" data-t="${t}"><i>${t.toUpperCase()}</i><b id="jp-${t}">0</b></div>`).join('')}</div>
      <div class="slstat" id="slStat"></div>
      <div class="reelwin" id="reelwin"><div class="reels" id="reels">${[0, 1, 2, 3, 4].map(() => '<div class="reel"><div class="strip"></div></div>').join('')}</div><div class="banner" id="slBanner"></div><div class="winline" id="slWinLine"></div><canvas class="fx" id="slFx"></canvas></div>
      <div class="hud"><div class="hudbox"><div class="lcd"><small>Credits</small><b id="slCredits">0</b></div><div class="betc"><button class="rbtn" id="betDn" aria-label="Lower bet">-</button><div class="lcd"><small>Total bet</small><b id="slBet">0</b></div><button class="rbtn" id="betUp" aria-label="Raise bet">+</button></div></div>
        <div class="spinwrap" style="position:relative"><button class="spin idle" id="slSpin">SPIN</button></div>
        <div class="hudbox r"><div class="lcd win" id="slWinBox"><small>Win</small><b id="slWin">0</b></div><div style="position:relative"><button class="smallbtn" id="slAuto">Auto</button><div class="automenu" id="slAutoMenu" hidden>${[10, 25, 50, 100].map((n) => `<button data-n="${n}">${n} spins</button>`).join('')}</div></div><button class="smallbtn" id="slTurbo" aria-pressed="false">Turbo</button><button class="smallbtn" id="slInfo">Info</button></div></div></div>`;
    const mach = $('#mach', root), reels = P.$$('.reel', root), strips = reels.map((r) => r.firstElementChild), fx = $('#slFx', root), banner = $('#slBanner', root), winline = $('#slWinLine', root);
    const wait = (ms) => (S.dead ? Promise.resolve() : P.sleep(P.reduced ? Math.min(ms, 80) : ms * (S.turbo ? 0.45 : 1)));
    const bet = () => BETS[S.bi];

    /* ---------- the reel window ---------- */
    const setStrip = (c, syms, orbs, cls) => { strips[c].style.transform = ''; strips[c].innerHTML = syms.map((s, r) => cellHTML(s, orbs && orbs[r], cls)).join(''); };
    const cellAt = (c, r) => strips[c].children[r];
    const setGrid = (scr) => { for (let c = 0; c < 5; c++) setStrip(c, scr.grid[c], scr.orbs[c]); S.cur = scr; };
    const randSym = () => { const x = Math.random(); return x < 0.04 ? SY.WILD : x < 0.07 ? SY.BONUS : x < 0.13 ? SY.ORB : Math.floor(Math.random() * 8); };
    const fillerHTML = () => { const s = randSym(); return cellHTML(s, s === SY.ORB ? { k: 'c', v: [1, 2, 3, 5][Math.floor(Math.random() * 4)] } : null); };
    const clearHits = () => { P.$$('.cell.hit,.cell.wildx', root).forEach((c) => c.classList.remove('hit', 'wildx')); winline.classList.remove('on'); };

    /** spins all five reels to the screen `scr`; later reels take longer, and reels 4 and 5 slow down with a glow when a feature is close */
    async function spinReels(scr, o) {
      o = o || {}; const k = S.turbo ? 0.42 : 1, cellH = reels[0].clientHeight / 3, old = S.cur;
      const tease = (() => { let b = 0, orb = 0; for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) { if (scr.grid[c][r] === SY.BONUS) b++; if (scr.grid[c][r] === SY.ORB) orb++; } return !o.noTease && (b >= 2 || orb >= 4); })();
      const counts = { bonus: 0, orb: 0 }; clearHits(); sfx.spin();
      const jobs = [0, 1, 2, 3, 4].map(async (c) => {
        const extra = tease && c >= 3 ? (c - 2) * 950 * k : 0, dur = (650 + c * 250) * k + extra, n = Math.round(9 + c * 3 + extra / (55 * k));
        await P.sleep(c * 35 * (P.reduced ? 0 : 1));
        const olds = old ? old.grid[c] : [0, 1, 2], oo = old ? old.orbs[c] : [null, null, null]; let html = olds.map((s, r) => cellHTML(s, oo[r])).join(''); for (let i = 0; i < n; i++) html += fillerHTML(); html += scr.grid[c].map((s, r) => cellHTML(s, scr.orbs[c][r])).join('');
        strips[c].innerHTML = html; reels[c].classList.add('spinning'); if (extra) { reels[c].classList.add('anticipate'); if (c === 3) sfx.riser(1.8 * k + 0.6); }
        if (P.reduced) { await P.sleep(60); } else { const a = strips[c].animate([{ transform: 'translateY(0)' }, { transform: `translateY(${-(n + 3) * cellH - cellH * 0.14}px)`, offset: 0.93 }, { transform: `translateY(${-(n + 3) * cellH}px)` }], { duration: dur, easing: 'cubic-bezier(.3,.05,.25,1)', fill: 'forwards' }); await a.finished.catch(() => {}); a.cancel(); }
        reels[c].classList.remove('spinning', 'anticipate'); setStrip(c, scr.grid[c], scr.orbs[c]); sfx.reelStop(c);
        for (let r = 0; r < 3; r++) { const s = scr.grid[c][r]; if (s === SY.BONUS) { counts.bonus++; sfx.scatter(counts.bonus); } else if (s === SY.ORB) { counts.orb++; sfx.orb(counts.orb); } else if (s === SY.WILD) sfx.wild(); }
      });
      await Promise.all(jobs); S.cur = scr;
    }

    /* ---------- particles ---------- */
    const parts = []; let fxRaf = 0, fctx = null;
    function sizeFx() { const r = mach.getBoundingClientRect(); fx.width = Math.round(r.width); fx.height = Math.round(r.height); fx.style.width = r.width + 'px'; fx.style.height = r.height + 'px'; }
    function fxStart() { if (fxRaf || S.dead) return; fctx = fx.getContext('2d'); const stepf = () => { fxRaf = 0; if (S.dead) return; fctx.clearRect(0, 0, fx.width, fx.height); for (let i = parts.length - 1; i >= 0; i--) { const p = parts[i]; p.vy += p.g; p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.life--; if (p.life <= 0 || p.y > fx.height + 30) { parts.splice(i, 1); continue; }
        fctx.save(); fctx.translate(p.x, p.y); fctx.globalAlpha = Math.min(1, p.life / 20); if (p.kind === 'coin') { fctx.scale(Math.cos(p.rot), 1); fctx.fillStyle = '#ffd15c'; fctx.beginPath(); fctx.arc(0, 0, p.r, 0, 6.3); fctx.fill(); fctx.strokeStyle = '#a8741a'; fctx.lineWidth = 2; fctx.stroke(); fctx.fillStyle = '#fff3b0'; fctx.beginPath(); fctx.arc(-p.r * 0.25, -p.r * 0.25, p.r * 0.35, 0, 6.3); fctx.fill(); } else { fctx.fillStyle = p.c; fctx.beginPath(); fctx.arc(0, 0, p.r, 0, 6.3); fctx.fill(); } fctx.restore(); }
      if (parts.length) fxRaf = requestAnimationFrame(stepf); else fctx.clearRect(0, 0, fx.width, fx.height); }; fxRaf = requestAnimationFrame(stepf); }
    function coinRain(n, power) { if (P.reduced) return; sizeFx(); for (let i = 0; i < n; i++) parts.push({ kind: 'coin', x: Math.random() * fx.width, y: -20 - Math.random() * fx.height * 0.6, vx: (Math.random() - 0.5) * 2, vy: 2 + Math.random() * 3 * (power || 1), g: 0.18, r: 7 + Math.random() * 6, rot: Math.random() * 6, vr: 0.15 + Math.random() * 0.25, life: 220 + Math.random() * 120 }); fxStart(); }
    function burst(x, y, n, colors) { if (P.reduced) return; sizeFx(); for (let i = 0; i < n; i++) { const a = Math.random() * 6.3, v = 2 + Math.random() * 6; parts.push({ kind: 'dot', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2, g: 0.12, r: 1.5 + Math.random() * 3, rot: 0, vr: 0, c: colors[Math.floor(Math.random() * colors.length)], life: 40 + Math.random() * 40 }); } fxStart(); }
    /* ---------- the fire dragon: flies over the machine on features and big wins ---------- */
    let DRs = null; const dr = () => DRs || (DRs = P.dragon.overlay(70));
    function dragon(kind) {
      if (P.reduced || S.dead || !P.dragon) return Promise.resolve(); const d = dr(), k = S.turbo ? 0.6 : 1;
      switch (kind) {
        case 'hold': return d.fly({ path: 'swoop', dur: 3600 * k, scale: 1.05, fire: [0.18, 0.82] });
        case 'free': return d.fly({ path: 'loop', dur: 3800 * k, scale: 1, hue: 285, fire: [0.2, 0.8] });
        case 'retrig': return d.fly({ path: 'swoop', dur: 2600 * k, scale: 0.7, hue: 285, fire: [0.3, 0.7] });
        case 'big': return d.fly({ path: 'swoop', dur: 2600 * k, scale: 0.65, fire: [0.25, 0.75] });
        case 'mega': d.wall(1800 * k, 0.6); return d.fly({ path: 'rise', dur: 3000 * k, scale: 0.9, fire: [0.25, 0.8] });
        case 'super': d.wall(2600 * k, 1); return d.fly({ path: 'loop', dur: 3600 * k, scale: 1.15, fire: [0.15, 0.85] });
        default: return Promise.resolve();
      }
    }
    // a small dragon now and then drifts across an idle cabinet (3D look only)
    function ambient() { clearTimeout(S.ambT); S.ambT = setTimeout(() => { if (!S.dead && !S.busy && !P.reduced && P.look && P.look.mode === '3d' && !document.hidden) dr().fly({ path: 'swoop', dur: 6200, scale: 0.36, fire: [0.42, 0.56], alpha: 0.85 }); ambient(); }, 20000 + Math.random() * 16000); }
    const cellCenter = (c, r) => { const cell = cellAt(c, r) || reels[c], a = cell.getBoundingClientRect(), m = mach.getBoundingClientRect(); return [a.left - m.left + a.width / 2, a.top - m.top + a.height / 2]; };

    /* ---------- displays ---------- */
    const tween = (from, to, ms, cb) => new Promise((res) => { if (S.dead || P.reduced || ms <= 0 || from === to) { cb(to); res(); return; } const t0 = performance.now(), step = (t) => { if (S.dead) { res(); return; } const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3); cb(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); else res(); }; requestAnimationFrame(step); });
    const setWin = (n) => { S.win = n; $('#slWin', root).textContent = P.fmt(n); };
    const status = (html) => { $('#slStat', root).innerHTML = html || ''; };
    const showBanner = (cls, h, sub, amt) => { banner.className = 'banner on ' + (cls || ''); banner.innerHTML = '<h2>' + h + '</h2>' + (sub ? '<p>' + sub + '</p>' : '') + (amt !== undefined ? '<div class="amt" id="bnAmt">' + P.fmt(amt) + '</div>' : ''); };
    const hideBanner = () => { banner.className = 'banner'; };
    function paintMeters() {
      const b = bet(); let again = false;
      for (const t of TIERS) { const tgt = S.meters[t]; if (Math.abs(S.shown[t] - tgt) > 1e-4) { S.shown[t] += (tgt - S.shown[t]) * 0.12; again = true; } else S.shown[t] = tgt; const e = $('#jp-' + t, root); const txt = P.fmt(S.shown[t] * b); if (e && e.textContent !== txt) e.textContent = txt; }
      $('#slCredits', root).textContent = P.fmt(bank.amt); $('#slBet', root).textContent = P.fmt(b);
      return again;
    }
    function ticker() { paintMeters(); S.tickRaf = requestAnimationFrame(ticker); }
    const saveMeters = () => { try { localStorage.setItem(MKEY, JSON.stringify(S.meters)); } catch (e) { /* ignore */ } };
    function award(amount) { amount = Math.max(0, Math.round(amount)); if (amount > 0) { bank.add(amount); S.stats.won += amount; } S.roundOwed -= amount; }
    function controls() { const busy = S.busy, spin = $('#slSpin', root); spin.disabled = busy && !S.auto; spin.textContent = S.auto ? 'STOP' : 'SPIN'; spin.classList.toggle('idle', !busy); $('#betDn', root).disabled = busy || S.bi === 0; $('#betUp', root).disabled = busy || S.bi === BETS.length - 1 || BETS[S.bi + 1] > bank.amt; $('#slAuto', root).disabled = busy && !S.auto; $('#slAuto', root).textContent = S.auto ? 'Auto ' + S.auto : 'Auto'; }

    /* ---------- presenting wins ---------- */
    const NAMES = ['J', 'Q', 'K', 'A', 'Lotus', 'Koi', 'Ingot', 'Lantern'];
    async function presentWins(ev, total, o) {
      o = o || {}; if (ev.total <= 0) return 0; const b = bet(), amount = Math.round(ev.total * b), base = o.base || 0, ratio = ev.total;
      const groups = ev.wins.slice(); if (ev.scatter) groups.push({ scatter: true });
      for (let c = 0; c < 5; c++) for (let r = 0; r < 3; r++) { const cell = cellAt(c, r); if (cell && o.mode === 'free' && S.cur.grid[c][r] === SY.WILD && ev.wins.some((w) => w.wild)) cell.classList.add('wildx'); }
      const big = ratio >= 75 ? 'SUPER WIN' : ratio >= 25 ? 'MEGA WIN' : ratio >= 10 ? 'BIG WIN' : '';
      sfx.win(big ? 2 : 1); if (amount >= b * 3) sfx.chips(6); const dur = big ? 2200 : 900;
      const run = tween(base, base + amount, dur * (S.turbo ? 0.5 : 1), (v) => setWin(Math.round(v))); sfx.countUp(dur / 1000 * (S.turbo ? 0.5 : 1));
      if (big) { dragon(ratio >= 75 ? 'super' : ratio >= 25 ? 'mega' : 'big'); showBanner('', big, 'You won', 0); sfx.gong(); coinRain(ratio >= 25 ? 120 : 50, ratio >= 75 ? 2 : 1); tween(0, amount, dur * (S.turbo ? 0.5 : 1), (v) => { const a = $('#bnAmt', root); if (a) a.textContent = P.fmt(Math.round(v)); }); }
      // light up the winning cells group by group while the number counts
      const lit = async () => { for (const g of groups) { if (S.dead) return; clearHits(); if (g.scatter) { for (let c = 0; c < 5; c++) for (let r = 0; r < 3; r++) if (S.cur.grid[c][r] === SY.BONUS) cellAt(c, r).classList.add('hit'); winline.textContent = ev.bonus + ' BONUS pay ' + P.fmt(Math.round(ev.scatter * b)); } else { g.cells.forEach(([c, r]) => { const e = cellAt(c, r); if (e) e.classList.add('hit'); }); winline.textContent = g.len + ' x ' + NAMES[g.sym] + (g.ways > 1 ? ' (' + g.ways + ' ways)' : '') + (g.mult > 1 ? ' x' + g.mult : '') + '  +' + P.fmt(Math.round(g.pay * b)); const [x, y] = cellCenter(g.cells[0][0], g.cells[0][1]); burst(x, y, 14, ['#ffd15c', '#fff3b0', '#ff7a66']); } winline.classList.add('on'); await wait(big ? 900 : 760); } };
      await Promise.all([run, lit()]); if (big) await wait(700); hideBanner(); clearHits();
      award(amount); return amount;
    }

    /* ---------- the free games feature ---------- */
    async function runFree(f) {
      sfx.gong(); showBanner('free', 'FREE GAMES', PRM.freeSpins + ' free spins'); coinRain(40, 1); dragon('free'); await wait(2300); hideBanner(); mach.classList.add('free'); let granted = PRM.freeSpins, total = 0, played = 0; setWin(0);
      for (const sp of f.spins) {
        if (S.dead) return; played++; status('FREE GAME ' + played + ' OF ' + granted + ' &nbsp; <span style="color:#fff">x2 WILDS</span>'); await wait(380);
        await spinReels(sp.scr, { noTease: true }); const amt = await presentWins(sp.ev, total, { mode: 'free', base: total }); total += amt;
        if (sp.retrig) { granted += PRM.retrigger; sfx.gong(); showBanner('free', '+' + PRM.retrigger + ' FREE GAMES', 'Retrigger'); coinRain(30, 1); dragon('retrig'); await wait(1800); hideBanner(); status('FREE GAME ' + played + ' OF ' + granted); }
      }
      if (total > 0) { showBanner('free', 'FREE GAMES WIN', 'Total', total); sfx.win(2); sfx.chips(8); coinRain(70, 1.3); await wait(2300); hideBanner(); }
      mach.classList.remove('free'); status(''); setGrid(S.base);
    }

    /* ---------- the Hold & Spin feature ---------- */
    async function runHold(h, scr, jps) {
      sfx.gong(); showBanner('hold', 'HOLD &amp; SPIN', 'Fill the screen for the grand jackpot'); dragon('hold'); await wait(2400); hideBanner(); mach.classList.add('hold'); clearHits(); S.loop = sfx.holdLoop();
      const locked = new Map(); h.start.forEach((o) => locked.set(o.cell, o.orb));
      const paintCell = (cell, orb, cls) => { const c = Math.floor(cell / 3), r = cell % 3, e = cellAt(c, r); const html = orb ? cellHTML(SY.ORB, orb, 'locked' + (cls ? ' ' + cls : '')) : cellHTML(SY.J, null, 'empty'); const t = document.createElement('div'); t.innerHTML = html; const n = t.firstElementChild; if (!orb) n.innerHTML = ''; strips[c].replaceChild(n, e); return n; };
      for (let cell = 0; cell < 15; cell++) paintCell(cell, locked.get(cell) || null); sfx.thud(); let left = PRM.hold.respins, pips = () => status('HOLD &amp; SPIN &nbsp; RESPINS ' + [0, 1, 2].map((i) => '<span class="pip' + (i < left ? ' on' : '') + '"></span>').join('')); pips(); setWin(0); await wait(900);
      for (const stp of h.steps) {
        if (S.dead) return; P.$$('.cell.empty', root).forEach((e) => e.classList.add('respin')); sfx.spin(); await wait(950); P.$$('.cell.respin', root).forEach((e) => e.classList.remove('respin'));
        for (const l of stp.landed) { locked.set(l.cell, l.orb); const n = paintCell(l.cell, l.orb, 'drop'); sfx.orb(locked.size); const [x, y] = cellCenter(Math.floor(l.cell / 3), l.cell % 3); burst(x, y, 16, ['#7fe8ff', '#fff', '#bfeeff']); await wait(340); }
        left = stp.left; pips();
      }
      S.loop && S.loop(); S.loop = null; await wait(500);
      // tally: each orb pops and adds its value
      let running = 0; const b = bet(); status('HOLD &amp; SPIN &nbsp; ' + locked.size + ' ORBS');
      const ordered = Array.from(locked.entries()).sort((a, c) => a[0] - c[0]);
      for (const [cell, orb] of ordered) { if (S.dead) return; const c = Math.floor(cell / 3), r = cell % 3, e = cellAt(c, r); e.classList.add('tally'); if (orb.k === 'c') { running += orb.v; sfx.tick(1 + running / 60); setWin(Math.round(running * b)); } else sfx.bell && sfx.bell(1200, 0.08, 0); const [x, y] = cellCenter(c, r); burst(x, y, 6, ['#ffd15c', '#fff']); await wait(orb.k === 'c' ? 210 : 420); }
      const credit = Math.round(h.credit * b); if (credit > 0) { showBanner('hold', 'HOLD &amp; SPIN WIN', 'Orbs total', credit); sfx.win(2); sfx.chips(8); coinRain(60, 1.2); sfx.countUp(1.4); await wait(2200); hideBanner(); award(credit); }
      mach.classList.remove('hold'); status(''); for (const j of jps) { if (S.dead) return; await jackpotShow(j.tier, Math.round(j.mult * b)); } setGrid(S.base);
    }

    /* ---------- jackpots ---------- */
    async function jackpotShow(tier, amount, mystery) {
      const o = el('div', 'jpshow ' + tier); o.innerHTML = `<div><p>${mystery ? 'Mystery jackpot' : 'Jackpot'}</p><h2>${tier.toUpperCase()}</h2><div class="amt" id="jpAmt">0</div><p>Click to continue</p></div>`; const jcv = el('canvas'); jcv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none'; o.insertBefore(jcv, o.firstChild); document.body.appendChild(o); const jd = P.reduced || !P.dragon ? null : P.dragon.create(jcv);
      const unleash = () => { if (!jd) return; const big = tier === 'grand' ? 1.4 : tier === 'major' ? 1.15 : 0.95; jd.wall(2400, tier === 'grand' ? 1.2 : 0.7); jd.fly({ path: tier === 'mini' ? 'swoop' : 'circle', dur: 4200, scale: big, fire: [0.15, 0.9] }); if (tier === 'grand' || tier === 'major') jd.fly({ path: 'loop', dur: 4600, scale: big * 0.85, hue: tier === 'grand' ? 0 : 270, fire: [0.2, 0.9] }); if (P.fx && tier !== 'mini') { P.fx.fireworks(tier === 'grand' ? 7 : 3); if (tier === 'grand') P.fx.confetti(120); } };
      unleash();
      P.$$('.jp', root).forEach((e) => e.classList.toggle('win', e.dataset.t === tier)); sfx.jackpot(tier); coinRain(tier === 'grand' ? 220 : tier === 'major' ? 150 : 90, tier === 'grand' ? 2.4 : 1.6);
      let closed = false; const close = () => { closed = true; }; o.addEventListener('click', close); await tween(0, amount, 2600, (v) => { const a = $('#jpAmt'); if (a) a.textContent = P.fmt(Math.round(v)); }); award(amount); S.meters[tier] = PRM.meters[tier]; S.shown[tier] = Math.max(S.shown[tier], PRM.meters[tier]); saveMeters(); setWin(S.win + amount);
      for (let i = 0; i < 70 && !closed && !S.dead; i++) { await P.sleep(100); if (i % 12 === 5) coinRain(40, 1.4); if (i % 38 === 36) unleash(); } if (jd) jd.stop(); o.remove(); P.$$('.jp', root).forEach((e) => e.classList.remove('win'));
    }
    async function runMystery(m) {
      sfx.riser(1.8); showBanner('', 'MYSTERY JACKPOT', 'Something is about to drop'); await wait(1600); hideBanner(); let k = 0; const names = ['MINI', 'MINOR', 'MAJOR', 'GRAND'];
      showBanner('', names[0], ''); for (let i = 0; i < 16; i++) { k = (k + 1) % 4; banner.querySelector('h2').textContent = names[k]; sfx.tick(1 + i / 16); await wait(90 + i * 8); } banner.querySelector('h2').textContent = m.tier.toUpperCase(); sfx.thud(); if (!P.reduced) { const r = mach.getBoundingClientRect(); dr().fireball(r.left + r.width / 2, r.top + r.height * 0.45); } await wait(900); hideBanner();
      await jackpotShow(m.tier, Math.round(m.mult * bet()), true);
    }

    /* ---------- one paid spin ---------- */
    async function doSpin() {
      if (S.busy || S.dead) return; const b = bet(); sfx.init();
      if (!bank.spend(b)) { P.toast('Not enough credits for that bet'); S.auto = 0; controls(); return; }
      S.busy = true; S.stats.spins++; S.stats.wagered += b; controls(); setWin(0); status('');
      for (const t of TIERS) S.meters[t] += PRM.contrib[t]; saveMeters();
      const r = SL.round(rng, S.meters); S.roundOwed = Math.round(r.total * b); S.base = r.scr;
      await spinReels(r.scr); if (S.dead) return;
      let got = 0; got += await presentWins(r.ev, 0, { base: 0 }); if (S.dead) return;
      const feature = !!(r.free || r.hold || r.mystery);
      if (r.free) { await runFree(r.free); if (S.dead) return; }
      if (r.hold) { await runHold(r.hold, r.scr, r.jackpots.filter((j) => j.from === 'hold')); if (S.dead) return; }
      if (r.mystery) { await runMystery(r.mystery); if (S.dead) return; }
      if (S.roundOwed > 0) award(S.roundOwed);                              // rounding remainder
      S.roundOwed = 0; S.stats.best = Math.max(S.stats.best, r.total * b); if (r.total >= 50 || feature) S.auto = 1;   // stop after this spin
      S.busy = false; if (S.auto > 0) S.auto--; controls();
      if (S.auto > 0 && !S.dead) setTimeout(() => { if (!S.dead && S.auto > 0) doSpin(); }, 250);
    }
    // auto-play: S.auto is the number of spins still to run, this one included; a feature or a big win stops it
    const startAuto = (n) => { S.auto = n; $('#slAutoMenu', root).hidden = true; controls(); doSpin(); };
    const spinClick = () => { if (S.auto) { S.auto = 0; controls(); return; } doSpin(); };
    $('#slSpin', root).addEventListener('click', spinClick);
    $('#betUp', root).addEventListener('click', () => { if (S.busy || S.bi >= BETS.length - 1) return; S.bi++; try { localStorage.setItem('parlor.slots.bet', S.bi); } catch (e) { /* ignore */ } sfx.chip(); controls(); });
    $('#betDn', root).addEventListener('click', () => { if (S.busy || S.bi <= 0) return; S.bi--; try { localStorage.setItem('parlor.slots.bet', S.bi); } catch (e) { /* ignore */ } sfx.chip(); controls(); });
    $('#slTurbo', root).addEventListener('click', (e) => { S.turbo = !S.turbo; e.currentTarget.setAttribute('aria-pressed', S.turbo); sfx.click(); });
    $('#slAuto', root).addEventListener('click', () => { if (S.busy) return; sfx.click(); const m = $('#slAutoMenu', root); m.hidden = !m.hidden; });
    $('#slAutoMenu', root).addEventListener('click', (e) => { const b = e.target.closest('[data-n]'); if (b) startAuto(+b.dataset.n); });
    $('#slInfo', root).addEventListener('click', () => { sfx.click(); paytable(); });
    const keys = (e) => { if (e.code === 'Space' && !e.target.closest('input,select,textarea,button')) { e.preventDefault(); spinClick(); } }; addEventListener('keydown', keys);
    bank.subs.add(() => { if (!S.dead) controls(); });

    if (P.voucher && P.voucher.attach) {   // Cash out: the balance becomes a credit voucher; only between rounds, so winnings are always paid first (voucher.js)
      P.voucher.attach({ game: 'slots', bare: true, cls: 'smallbtn', host: $('.hudbox.r', root),
        can: () => (S.dead ? 'This machine is closed' : S.busy || S.roundOwed > 0 ? 'Wait for the spin or feature to finish: your winnings are paid first.' : bank.amt < 1 ? 'Nothing to cash out: your balance is 0.' : null),
        snapshot: () => ({ balance: bank.amt, spins: S.stats.spins, wagered: S.stats.wagered, won: S.stats.won, best: S.stats.best }),
        settle: (v) => { S.auto = 0; bank.add(-v.value); S.stats = { spins: 0, wagered: 0, won: 0, best: 0 }; status('SESSION ENDED'); setWin(0); controls(); },
        after: (v) => ({ title: 'Session ended', sub: 'You cashed out ' + P.fmt(v.value) + ' play credits. The balance is on this voucher: redeem it from the Voucher box, or take a new buy-in.', actions: [{ label: 'New buy-in (10,000)', cls: 'gold', run: (close) => { if (bank.amt === 0) bank.reset(); close(); } }, { label: 'Voucher box', run: () => P.voucher.open() }] }),
      });
    }
    function paytable() {
      const b = bet(), m = el('div', 'modal paytable'); const rows = [7, 6, 5, 4, 3, 2, 1, 0].map((s) => `<div class="pty">${svgFor(s)}<div><b>${NAMES[s]}</b>3: ${P.fmt(PRM.pay[s][0] * b)}<br>4: ${P.fmt(PRM.pay[s][1] * b)}<br>5: ${P.fmt(PRM.pay[s][2] * b)}</div></div>`).join('');
      m.innerHTML = `<div class="card"><h3 style="text-align:center">Lantern Link: Joy &amp; Fortune</h3><p style="text-align:center">243 ways, play credits only.<br>Pays shown are <b>per way</b> at your bet of ${P.fmt(b)}; matching symbols must run left to right from reel 1.</p><div class="ptgrid">${rows}
        <div class="pty">${svgFor(SY.WILD)}<div><b>Wild</b>Reels 2, 3, 4.<br>Substitutes for all but Bonus and Orbs. Doubles wins in Free Games.</div></div><div class="pty">${svgFor(SY.BONUS)}<div><b>Bonus</b>3+ anywhere:<br>6 Free Games.<br>Also pays 1x / 5x / 25x.</div></div><div class="pty">${svgFor(SY.ORB, { k: 'c', v: 5 })}<div><b>Orb</b>6+ anywhere:<br>Hold &amp; Spin.</div></div></div>
        <h4>Hold &amp; Spin</h4><p>Six or more Orbs lock in place and you get 3 respins on the empty positions. Every new Orb locks and resets the respins to 3. Orbs pay a multiple of your bet or carry a MINI, MINOR or MAJOR jackpot. Fill all 15 positions to win the GRAND jackpot.</p>
        <h4>Free Games</h4><p>3 to 5 Bonus symbols award 6 free spins. Three or more Bonus symbols during the feature add 6 more. Wins that include a Wild are doubled.</p>
        <h4>Progressive jackpots</h4><p>The four meters grow a little with every spin and are shown as multiples of your bet. MINI and MINOR are won on Orbs, MAJOR and GRAND in Hold &amp; Spin, and MAJOR or GRAND can also drop at random after a spin.</p>
        <h4>The honest numbers</h4><p>Measured by simulating millions of rounds (<code>tools/slots-sim.mjs</code>): about <b>92% return to player</b>, about 94% counting the growth of the progressive meters. Roughly 1 spin in 3 wins something; Free Games arrive about once in 119 spins and Hold &amp; Spin about once in 160. This is a showcase for play credits: no real money, no purchases, no prizes. Real slot machines are designed so that the house wins over time.</p>
        <div class="row" style="margin-top:12px"><button class="btn gold" data-x>Close</button></div></div>`;
      m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-x]')) m.remove(); }); document.body.appendChild(m); S.modal = m;
    }

    S.casino = P.casino && P.casino.attach ? P.casino.attach(root) : null;   // the toggleable casino-lobby background (casino.js)
    S.cleanup = () => { S.dead = true; if (S.casino) { S.casino.cleanup(); S.casino = null; } clearTimeout(S.ambT); if (DRs) DRs.stop(); cancelAnimationFrame(S.tickRaf); cancelAnimationFrame(fxRaf); removeEventListener('keydown', keys); S.loop && S.loop(); if (S.modal) S.modal.remove(); P.$$('.jpshow').forEach((e) => e.remove()); if (S.roundOwed > 0) bank.add(S.roundOwed); saveMeters(); };
    mount.state = S; setGrid(SL.drawGrid(rng, 'base')); S.base = S.cur; controls(); ticker(); ambient(); window.__sl = { S, SL, doSpin, runHold, runFree, jackpotShow, setGrid, spinReels };
  }
  P.register({ id: 'slots', name: 'Slots', tag: 'Hold & Spin · Free Games · Jackpots', desc: 'Lantern Link: a 243-ways slot with Hold & Spin, Free Games with doubled wilds, four progressive jackpots, synthesized sound and a simulated 92% return. Play credits only.', hue: 8, usesBank: true, art, mount, unmount() { if (mount.state) mount.state.cleanup(); mount.state = null; window.__sl = null; } });
})();
