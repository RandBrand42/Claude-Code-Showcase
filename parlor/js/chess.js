/* PARLOR - chess.js : the chess table. Board, drag and click moves, animated pieces, engine in a Web Worker, evaluation bar and graph,
 * opening names, review mode, puzzles, hint arrows, PGN export. The rules and search live in chess-engine.js. */
(function () {
  'use strict';
  const P = window.Parlor, $ = P.$, el = P.el, sfx = P.sfx;
  const GL = ['', '♟︎', '♞︎', '♝︎', '♜︎', '♛︎', '♚︎'];
  const PV = [0, 1, 3, 3, 5, 9, 0];
  const LEVELS = [
    { n: 'Beginner', depth: 1, multi: true, margin: 300, time: 200 }, { n: 'Casual', depth: 2, multi: true, margin: 150, time: 300 }, { n: 'Club', depth: 3, multi: true, margin: 60, time: 400 },
    { n: 'Strong', depth: 4, time: 500 }, { n: 'Expert', depth: 6, time: 1200 }, { n: 'Master', depth: 9, time: 2500 }, { n: 'Maximum', depth: 20, time: 5000 },
  ];
  const OPEN = [
    ['e4', "King's Pawn Opening"], ['e4 e5', "King's Pawn Game"], ['e4 e5 Nf3', "King's Knight Opening"], ['e4 e5 Nf3 Nc6', "King's Knight Game"], ['e4 e5 Nf3 Nc6 Bb5', 'Ruy Lopez'], ['e4 e5 Nf3 Nc6 Bb5 a6', 'Ruy Lopez: Morphy Defence'],
    ['e4 e5 Nf3 Nc6 Bc4', 'Italian Game'], ['e4 e5 Nf3 Nc6 Bc4 Bc5', 'Giuoco Piano'], ['e4 e5 Nf3 Nc6 Bc4 Nf6', 'Two Knights Defence'], ['e4 e5 Nf3 Nc6 d4', 'Scotch Game'], ['e4 e5 Nf3 Nf6', "Petrov's Defence"],
    ['e4 e5 f4', "King's Gambit"], ['e4 e5 Nc3', 'Vienna Game'], ['e4 e5 Bc4', "Bishop's Opening"], ['e4 c5', 'Sicilian Defence'], ['e4 c5 Nf3', 'Sicilian Defence: Open'], ['e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6', 'Sicilian Defence: Najdorf'],
    ['e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6 Nc3 e5', 'Sicilian Defence: Sveshnikov'], ['e4 c5 c3', 'Sicilian Defence: Alapin'], ['e4 e6', 'French Defence'], ['e4 e6 d4 d5', 'French Defence: Normal'], ['e4 e6 d4 d5 e5', 'French Defence: Advance'],
    ['e4 c6', 'Caro-Kann Defence'], ['e4 c6 d4 d5 e5', 'Caro-Kann: Advance'], ['e4 d5', 'Scandinavian Defence'], ['e4 d6', 'Pirc / Modern Defence'], ['e4 g6', 'Modern Defence'], ['e4 Nf6', "Alekhine's Defence"],
    ['d4', "Queen's Pawn Opening"], ['d4 d5', "Queen's Pawn Game"], ['d4 d5 c4', "Queen's Gambit"], ['d4 d5 c4 e6', "Queen's Gambit Declined"], ['d4 d5 c4 dxc4', "Queen's Gambit Accepted"], ['d4 d5 c4 c6', 'Slav Defence'],
    ['d4 d5 Bf4', 'London System'], ['d4 d5 Nf3 Nf6 Bf4', 'London System'], ['d4 Nf6', 'Indian Defence'], ['d4 Nf6 c4 g6', "King's Indian Defence"], ['d4 Nf6 c4 e6 Nc3 Bb4', 'Nimzo-Indian Defence'], ['d4 Nf6 c4 e6 Nf3 b6', "Queen's Indian Defence"],
    ['d4 Nf6 c4 c5 d5', 'Benoni Defence'], ['d4 f5', 'Dutch Defence'], ['c4', 'English Opening'], ['Nf3', 'Réti Opening'], ['Nf3 d5 c4', 'Réti Opening'], ['b3', 'Nimzo-Larsen Attack'], ['f4', "Bird's Opening"], ['g3', "King's Fianchetto Opening"],
  ].map(([m, n]) => [m.split(' '), n]);
  const openingName = (sans) => { let best = ''; const s = sans.map((x) => x.replace(/[+#]/g, '')); for (const [seq, n] of OPEN) { if (seq.length <= s.length && seq.every((x, i) => s[i] === x)) best = n; } return best; };

  /* ---------------- the search runs in a Web Worker built from the engine's own source text ---------------- */
  function makeBrain() {
    let w = null, id = 0, pend = new Map(), local = null;
    const boot = () => {
      try {
        const src = 'const create = ' + createChessEngine.toString() + '; const E = create();' +
          'onmessage = (ev) => { const d = ev.data; E.setFen(d.start); for (const u of d.moves) { const m = E.parseMove(u); if (!m) break; E.make(m); }' +
          ' const r = E.think(Object.assign({}, d.opts, { onDepth: (i) => postMessage({ type: "info", id: d.id, info: i }) })); postMessage({ type: "done", id: d.id, res: r }); };';
        w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
        w.onmessage = (ev) => { const d = ev.data, p = pend.get(d.id); if (!p) return; if (d.type === 'info') { if (p.on) p.on(d.info); } else { pend.delete(d.id); p.res(d.res); } };
        w.onerror = () => { w = null; };
      } catch (e) { w = null; }
    };
    boot();
    return {
      think(start, moves, opts, on) {
        const my = ++id;
        return new Promise((res) => {
          if (w) { pend.set(my, { res, on }); w.postMessage({ id: my, start, moves, opts }); return; }
          setTimeout(() => { local = local || createChessEngine(); local.setFen(start); for (const u of moves) local.make(local.parseMove(u)); res(local.think(Object.assign({}, opts, { onDepth: on }))); }, 20);
        });
      },
      reset() { if (w) { w.terminate(); w = null; } pend.clear(); boot(); },
      destroy() { if (w) w.terminate(); w = null; pend.clear(); },
    };
  }

  const art = () => {
    let sq = ''; for (let r = 0; r < 6; r++) for (let f = 0; f < 10; f++) sq += `<rect x="${f * 32}" y="${r * 32}" width="32" height="32" fill="${(r + f) % 2 ? '#8b5e3c' : '#e9d3a8'}"/>`;
    return `<svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="chg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#cdbb92"/></linearGradient><linearGradient id="chb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5b5348"/><stop offset="1" stop-color="#0d0b08"/></linearGradient></defs>
      <g opacity=".92">${sq}</g><rect width="320" height="180" fill="rgba(10,6,3,.35)"/>
      <g font-family="Segoe UI Symbol,Noto Sans Symbols 2,DejaVu Sans,serif" font-size="84" text-anchor="middle" stroke-width="2.2" paint-order="stroke"><text x="110" y="132" fill="url(#chg)" stroke="#2b1a0b">♞︎</text><text x="205" y="128" fill="url(#chb)" stroke="#e8d9b8">♛︎</text><text x="268" y="132" fill="url(#chg)" stroke="#2b1a0b" font-size="60">♟︎</text></g></svg>`;
  };

  function mount(root) {
    const g = createChessEngine(), v = createChessEngine(), brain = makeBrain();
    const S = {
      start: g.STARTFEN, hist: [], fens: [g.STARTFEN], evals: [0], human: 0, level: +(localStorage.getItem('parlor.chess.level') || 3), flip: false, tilt: P.look && P.look.mode === '3d', p3: P.look && P.look.mode === '3d', sprites: null, spriteMat: '', sel: -1, targets: [], last: null, view: null,
      busy: false, token: 0, over: false, watch: false, puzzle: null, hint: null, drag: null, dead: false, lastInfo: '',
    };
    const done = (() => { try { return JSON.parse(localStorage.getItem('parlor.chess.puz') || '{}'); } catch (e) { return {}; } })();
    const PUZ = P.chessPuzzles || [];

    root.innerHTML = `<div class="chess">
      <div class="cboard-col"><div class="capbar" id="capTop"></div><div class="midrow"><div class="evalbar" id="evBar" title="Evaluation"><i class="n top" id="evT"></i><div class="w" id="evW"></div><i class="n bot" id="evB"></i></div><div class="stage3d" id="stage3d"><div class="board" id="board"><svg class="arrows" id="arrows" viewBox="0 0 8 8"></svg></div></div></div><div class="capbar" id="capBot"></div><div class="revbar" id="revbar" role="group" aria-label="Review moves"><button class="btn sm" data-rv="first" aria-label="First position" title="First position">&#9198;</button><button class="btn sm" data-rv="prev" aria-label="Previous move" title="Previous move (Left arrow)">&#9664;</button><button class="btn sm" data-rv="next" aria-label="Next move" title="Next move (Right arrow)">&#9654;</button><button class="btn sm" data-rv="live" aria-label="Back to the live position" title="Live (End)">&#9197; Live</button></div></div>
      <div class="cpanel">
        <div class="panel"><div class="cstatus" id="cStatus">&nbsp;</div><div class="copen" id="cOpen"></div><div class="cthink" id="cThink"></div></div>
        <div class="panel"><div class="crow" style="margin-bottom:8px"><label>New game</label><button class="btn sm gold" data-new="0">White</button><button class="btn sm gold" data-new="1">Black</button><button class="btn sm" data-new="r">Random</button></div>
          <div class="crow"><label>Level</label><select class="btn sm" id="cLevel" aria-label="Engine level"></select><button class="btn sm" id="cUndo">Undo</button><button class="btn sm" id="cHint">Hint</button><button class="btn sm" id="cFlip">Flip</button><button class="btn sm" id="cTilt" aria-pressed="false" title="Tilt the board for a 3D camera angle">Tilt</button><button class="btn sm" id="cWatch">Watch engines</button><button class="btn sm" id="cResign">Resign</button></div></div>
        <div class="panel"><div class="micro" style="margin-bottom:6px">Evaluation <span class="viewing" id="cViewing"></span></div><svg class="cgraph" id="cGraph" viewBox="0 0 300 70" preserveAspectRatio="none"></svg></div>
        <div class="panel"><div class="crow" style="justify-content:space-between;margin-bottom:6px"><span class="micro">Moves</span><span><button class="btn sm" id="cCopy">Copy PGN</button> <button class="btn sm" id="cFen">Copy FEN</button></span></div><div class="cmoves" id="cMoves"></div></div>
        <div class="panel"><div class="crow" style="justify-content:space-between;margin-bottom:6px"><span class="micro">Mate puzzles</span><span class="micro" id="cPuzCount"></span></div><div class="cpuz" id="cPuz"></div></div>
      </div></div>`;
    const board = $('#board', root), arrows = $('#arrows', root), sqEls = {};
    const lvSel = $('#cLevel', root); LEVELS.forEach((l, i) => { const o = el('option', '', (i + 1) + ' - ' + l.n); o.value = i; lvSel.appendChild(o); }); lvSel.value = S.level;

    /* ---------------- rendering ---------------- */
    const cur = () => (S.view === null ? g : (v.setFen(S.fens[S.view]), v));
    const col = (f) => (S.flip ? 7 - f : f), row = (r) => (S.flip ? r : 7 - r);
    function buildSquares() {
      Array.from(board.querySelectorAll('.sq')).forEach((n) => n.remove());
      const cells = [];
      for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) { const rank = S.flip ? r : 7 - r, file = S.flip ? 7 - f : f, sq = rank * 16 + file; const d = el('div', 'sq ' + ((rank + file) % 2 ? 'l' : 'd')); d.dataset.sq = sq;
        if (f === 0) d.appendChild(el('i', 'co r', String(rank + 1))); if (r === 7) d.appendChild(el('i', 'co f', 'abcdefgh'[file])); sqEls[sq] = d; cells.push(d); }
      cells.forEach((c) => board.insertBefore(c, arrows));
    }
    function render() {
      const e = cur(), chk = e.inCheck() ? e.kingSquare(e.side) : -1;
      for (let sq = 0; sq < 120; sq++) { if (sq & 0x88) continue; const d = sqEls[sq]; if (!d) continue;
        d.classList.toggle('sel', sq === S.sel); d.classList.toggle('chk', sq === chk); d.classList.toggle('tgt', S.view === null && S.targets.some((m) => m.to === sq)); d.classList.toggle('cap', S.view === null && S.targets.some((m) => m.to === sq && (m.capture)));
        const lm = S.view === null ? S.last : (S.view > 0 ? S.hist[S.view - 1] : null); d.classList.toggle('last', !!lm && (sq === lm.from || sq === lm.to)); d.classList.toggle('hint', !!S.hint && (sq === S.hint.from || sq === S.hint.to));
        const p = e.at(sq & 7, sq >> 4); let pe = d.querySelector('.cp');
        if (!p) { if (pe) pe.remove(); continue; }
        const use3 = !!(S.p3 && S.sprites), key = use3 ? S.spriteMat + P.pieces3d.key(p) : GL[p & 7] + (p >> 3), cls = 'cp ' + (p >> 3 ? 'b' : 'w') + (use3 ? ' p3' : '');
        if (!pe) { pe = el('div', ''); d.appendChild(pe); }
        if (pe.dataset.k !== key || pe.classList.contains('drag')) { pe.className = cls; pe.dataset.k = key; pe.textContent = ''; pe.style.backgroundImage = ''; if (use3) { pe.style.backgroundImage = 'url(' + S.sprites[P.pieces3d.key(p)] + ')'; pe.appendChild(el('i', 'hit')); } else pe.textContent = GL[p & 7]; }
      }
      renderCaptured(e); renderMoves(); renderGraph(); renderEval(); renderArrows();
      $('#cViewing', root).textContent = S.view !== null && S.view !== S.hist.length ? 'viewing move ' + S.view + ' (press End or click Live)' : '';
    }
    function renderCaptured(e) {
      const start = { 1: 8, 2: 2, 3: 2, 4: 2, 5: 1 }, have = [{ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }, { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }];
      for (let sq = 0; sq < 120; sq++) { if (sq & 0x88) continue; const p = e.at(sq & 7, sq >> 4); if (p && (p & 7) !== 6) have[p >> 3][p & 7]++; }
      const lost = (c) => { const out = []; for (const t of [5, 4, 3, 2, 1]) for (let i = have[c][t]; i < start[t]; i++) out.push(t); return out; };
      const mat = (c) => Object.keys(have[c]).reduce((a, t) => a + have[c][t] * PV[t], 0), diff = mat(0) - mat(1);
      const fill = (host, capturer, name) => { const lostOpp = lost(capturer ^ 1); host.innerHTML = '<span class="nm">' + name + '</span>' + lostOpp.map((t) => `<span class="cg" style="color:${capturer ? '#e8d9b8' : '#1d1812'};${capturer ? '' : '-webkit-text-stroke:.6px #e8d9b8'}">${GL[t]}</span>`).join('') + (((capturer === 0 && diff > 0) || (capturer === 1 && diff < 0)) ? `<span class="adv">+${Math.abs(diff)}</span>` : ''); };
      const topC = S.flip ? 0 : 1, botC = S.flip ? 1 : 0, nm = (c) => (S.watch ? (c ? 'Black engine' : 'White engine') : c === S.human ? 'You' : 'Engine');
      fill($('#capTop', root), topC, nm(topC)); fill($('#capBot', root), botC, nm(botC));
    }
    function renderMoves() {
      const m = $('#cMoves', root); m.innerHTML = '';
      for (let i = 0; i < S.hist.length; i += 2) {
        m.appendChild(el('span', 'no', String(i / 2 + 1) + '.'));
        for (let k = 0; k < 2; k++) { const h = S.hist[i + k]; if (!h) { m.appendChild(el('span')); continue; } const b = el('button', (S.view === i + k + 1 || (S.view === null && i + k + 1 === S.hist.length)) ? 'on' : '', h.san); b.type = 'button'; b.dataset.ply = i + k + 1; m.appendChild(b); }
      }
      const on = m.querySelector('.on'); if (on) { const top = on.offsetTop, bot = top + on.offsetHeight; if (top < m.scrollTop) m.scrollTop = Math.max(0, top - 4); else if (bot > m.scrollTop + m.clientHeight) m.scrollTop = bot - m.clientHeight + 4; }   // scroll the list itself, not the window
    }
    function evText(cp, mate) { if (mate) return (mate > 0 ? 'M' : '-M') + Math.abs(mate); return (cp >= 0 ? '+' : '') + (cp / 100).toFixed(1); }
    function renderEval() {
      const ply = S.view === null ? S.hist.length : S.view, cp = S.evals[ply] === undefined ? (S.evals[S.evals.length - 1] || 0) : S.evals[ply];
      const pct = 50 + 50 * Math.tanh(cp / 450); $('#evBar', root).classList.toggle('flip', S.flip); $('#evW', root).style.height = pct + '%';
      const lab = Math.abs(cp) > 29000 ? (cp > 0 ? 'M' : '-M') : (cp >= 0 ? '+' : '') + (cp / 100).toFixed(1), whiteEnd = S.flip ? 'top' : 'bot', at = cp >= 0 ? whiteEnd : (S.flip ? 'bot' : 'top');
      const t = $('#evT', root), n = $('#evB', root); t.textContent = at === 'top' ? lab : ''; n.textContent = at === 'bot' ? lab : ''; (at === 'top' ? t : n).style.color = cp >= 0 ? '#3a3a3a' : '#cfc6b3';
    }
    function renderGraph() {
      const gr = $('#cGraph', root), n = S.evals.length; let last = 0; const pts = [];
      for (let i = 0; i < n; i++) { if (S.evals[i] !== undefined) last = S.evals[i]; const c = Math.max(-1000, Math.min(1000, last)); pts.push([n === 1 ? 0 : (i / (n - 1)) * 300, 35 - 33 * Math.tanh(c / 450)]); }
      const line = pts.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' '), cursor = S.view === null ? n - 1 : S.view, cx = n === 1 ? 0 : (cursor / (n - 1)) * 300;
      gr.innerHTML = `<rect x="0" y="0" width="300" height="70" fill="rgba(255,255,255,.03)"/><line x1="0" x2="300" y1="35" y2="35" stroke="rgba(255,255,255,.2)" stroke-dasharray="3 3"/>` + (n > 1 ? `<polygon points="0,35 ${line} 300,35" fill="rgba(231,184,106,.18)"/><polyline points="${line}" fill="none" stroke="#e7b86a" stroke-width="1.6" vector-effect="non-scaling-stroke"/>` : '') + `<line x1="${cx}" x2="${cx}" y1="0" y2="70" stroke="#fff" stroke-opacity=".55" vector-effect="non-scaling-stroke"/>`;
    }
    function renderArrows() {
      const lines = []; const add = (m, color) => { if (!m) return; const f = (sq) => [col(sq & 7) + 0.5, row(sq >> 4) + 0.5], a = f(m.from), b = f(m.to), dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1, hx = b[0] - (dx / L) * 0.3, hy = b[1] - (dy / L) * 0.3;
        lines.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${hx}" y2="${hy}" stroke="${color}" stroke-width=".16" stroke-linecap="round" opacity=".85"/><polygon points="${b[0]},${b[1]} ${hx - dy / L * 0.2},${hy + dx / L * 0.2} ${hx + dy / L * 0.2},${hy - dx / L * 0.2}" fill="${color}" opacity=".85"/>`); };
      if (S.hint && S.view === null) add(S.hint, '#4aa3ff'); arrows.innerHTML = lines.join('');
    }
    function setStatus(main, sub) { $('#cStatus', root).innerHTML = main + (sub ? '<small>' + sub + '</small>' : ''); }
    function refreshStatus() {
      const st = g.status(), who = g.side ? 'Black' : 'White';
      if (S.over) return;
      if (S.puzzle) { setStatus('Mate in ' + S.puzzle.rem + (S.puzzle.rem > 1 ? '' : '') + ' for ' + (S.human ? 'Black' : 'White'), 'Find the forcing move' + (S.busy ? ' (opponent replying...)' : '')); return; }
      if (S.watch) { setStatus(who + ' engine thinking', st.check ? 'Check' : ''); return; }
      if (S.busy) setStatus('Engine is thinking...', st.check ? 'You gave check' : ''); else setStatus(g.side === S.human ? 'Your move' : who + ' to move', st.check ? 'You are in check' : '');
    }

    /* ---------------- moves ---------------- */
    function slide(from, to) {
      if (P.reduced) return; const a = sqEls[from], b = sqEls[to], pe = b && b.querySelector('.cp'); if (!a || !pe) return;
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); pe.style.transition = 'none'; pe.style.translate = (ra.left - rb.left) + 'px ' + (ra.top - rb.top) + 'px'; pe.style.zIndex = 6; void pe.offsetWidth;
      pe.style.transition = 'translate .2s cubic-bezier(.2,.8,.2,1)'; pe.style.translate = '0 0'; setTimeout(() => { pe.style.zIndex = ''; pe.style.transition = ''; pe.style.translate = ''; }, 260);
    }
    function commit(m, byHuman) {
      const san = g.sanOf(m.m); g.make(m.m); S.hist.push({ uci: m.uci, san, from: m.from, to: m.to }); S.fens.push(g.getFen()); S.last = { from: m.from, to: m.to }; S.sel = -1; S.targets = []; S.hint = null; S.view = null;
      const st = g.status();
      if (st.over && st.reason === 'checkmate') sfx.mate(); else if (st.check) sfx.check(); else if (m.promo) sfx.promote(); else if (m.castle) sfx.castle(); else if (m.capture) sfx.capture(); else sfx.move();
      render(); slide(m.from, m.to); celebrate(m, st); if (m.castle) slide(m.to > m.from ? m.to + 1 : m.to - 2, m.to > m.from ? m.to - 1 : m.to + 1);
      $('#cOpen', root).textContent = openingName(S.hist.map((h) => h.san)); S.evals.length = S.hist.length + 1;
      if (st.over) return finish(st);
      refreshStatus(); next(byHuman);
    }
    function celebrate(m, st) {
      if (P.reduced || !P.fx) return; const at = (sq) => { const r = sqEls[sq] && sqEls[sq].getBoundingClientRect(); return r ? [r.left + r.width / 2, r.top + r.height / 2] : null; };
      if (st.over && st.reason === 'checkmate') { const k = at(m.to); if (k) P.fx.burst(k[0], k[1], { n: 60, speed: 7, ring: 90, colors: ['#ffd15c', '#fff3b0', '#ff7a66'] }); P.fx.fireworks(4); return; }
      if (st.check) { const ksq = g.kingSquare(g.side), k = ksq >= 0 && at(ksq); if (k) P.fx.burst(k[0], k[1], { n: 16, speed: 3.5, ring: 60, colors: ['#ff4d5e', '#ffb3ba'] }); return; }
      if (m.capture) { const k = at(m.to); if (k) P.fx.burst(k[0], k[1], { n: 18, speed: 4, gravity: 0.14, colors: ['#fff3b0', '#ffd15c', '#c9a46a'], size: 2 }); }
      else if (m.promo) { const k = at(m.to); if (k) P.fx.burst(k[0], k[1], { n: 34, speed: 5, ring: 70 }); }
    }
    function finish(st) {
      S.over = true; S.res = st; S.busy = false; const youWon = (st.result === '1-0' && S.human === 0) || (st.result === '0-1' && S.human === 1), draw = st.result === '1/2-1/2';
      const title = S.watch ? (draw ? 'Draw' : (st.result === '1-0' ? 'White wins' : 'Black wins')) : draw ? 'Draw' : youWon ? 'You win!' : 'Engine wins';
      setStatus(title, st.reason); S.watch = false; $('#cWatch', root).textContent = 'Watch engines'; render();
      if (S.puzzle) return; if (draw) sfx.draw(); else if (youWon) sfx.win(2); else sfx.lose();
      setTimeout(() => modal(title, 'by ' + st.reason + ' (' + st.result + ')'), 600);
    }
    function modal(title, sub) {
      if (S.dead) return; const m = el('div', 'modal'); m.innerHTML = `<div class="card"><h3>${title}</h3><p>${sub}</p><div class="row"><button class="btn gold" data-a="new">New game</button><button class="btn" data-a="review">Review</button></div></div>`;
      m.addEventListener('click', (e) => { const a = e.target.closest('[data-a]'); if (a || e.target === m) { m.remove(); if (a && a.dataset.a === 'new') newGame(S.human); } }); document.body.appendChild(m); S.modal = m;
    }
    function next(byHuman) {
      if (S.over || S.dead) return;
      if (S.puzzle) { if (byHuman) puzzleCheck(); return; }
      if (S.watch || g.side !== S.human) engineTurn(); else analyze();
    }
    async function engineTurn() {
      if (S.busy) return; S.busy = true; const my = ++S.token, lv = LEVELS[S.level]; refreshStatus();
      const t0 = performance.now(), opts = { depth: lv.depth, time: lv.time, multi: !!lv.multi, margin: lv.margin };
      const r = await brain.think(S.start, S.hist.map((h) => h.uci), opts, (i) => { if (S.token === my && !S.dead) $('#cThink', root).innerHTML = '<b>depth ' + i.depth + '</b>  ' + evText(g.side === 1 ? -i.score : i.score) + '  ' + Math.round(i.nodes / 1000) + 'k nodes<br>' + i.pv.slice(0, 5).join(' '); });
      if (S.token !== my || S.dead) return; const wait = Math.max(0, 450 - (performance.now() - t0)); await P.sleep(wait); if (S.token !== my || S.dead) return;
      S.busy = false; if (!r.move) return; const m = g.moves().find((x) => x.uci === r.move); if (!m) return;
      const cpW = g.side === 0 ? r.score : -r.score; S.evals[S.hist.length] = Math.max(-30000, Math.min(30000, cpW)); renderEval();
      commit(m, false);
    }
    async function analyze() {
      const my = ++S.token, ply = S.hist.length; const r = await brain.think(S.start, S.hist.map((h) => h.uci), { depth: 6, time: 280 }, null);
      if (S.token !== my || S.dead || !r) return; S.evals[ply] = Math.max(-30000, Math.min(30000, g.side === 0 ? r.score : -r.score)); renderEval(); renderGraph();
      if (r.pv && r.pv.length) $('#cThink', root).innerHTML = '<b>best line</b> ' + r.pv.slice(0, 5).join(' ');
    }
    function humanMove(from, to) {
      if (S.view !== null || S.over || S.busy || (!S.puzzle && g.side !== S.human) || (S.puzzle && g.side !== S.human)) return false;
      const cand = g.moves().filter((m) => m.from === from && m.to === to); if (!cand.length) { sfx.deny(); return false; }
      if (cand.length > 1) { choosePromo(cand); return true; } commit(cand[0], true); return true;
    }
    function choosePromo(cand) {
      const to = cand[0].to, host = sqEls[to], pr = el('div', 'promo'); const c = g.side, down = (S.flip ? !(to >> 4 === 7) : (to >> 4) === 0) ? true : false;
      [5, 4, 3, 2].forEach((t) => { const b = el('button'); b.type = 'button'; b.innerHTML = `<span class="cp ${c ? 'b' : 'w'}" style="cursor:pointer">${GL[t]}</span>`; b.addEventListener('click', (e) => { e.stopPropagation(); pr.remove(); const m = cand.find((x) => x.promo === t); if (m) commit(m, true); }); pr.appendChild(b); });
      pr.style.left = host.offsetLeft + 'px'; pr.style[down ? 'bottom' : 'top'] = '0'; if (down) pr.style.bottom = (board.clientHeight - host.offsetTop - host.offsetHeight) + 'px'; else pr.style.top = host.offsetTop + 'px'; board.appendChild(pr);
      const close = (e) => { if (!pr.contains(e.target)) { pr.remove(); document.removeEventListener('pointerdown', close, true); } }; setTimeout(() => document.addEventListener('pointerdown', close, true), 0);
    }

    /* ---------------- input: click and drag ---------------- */
    function sqFromEvent(e) { const t = document.elementFromPoint(e.clientX, e.clientY); const d = t && t.closest && t.closest('.sq'); return d && board.contains(d) ? +d.dataset.sq : -1; }
    function select(sq) { S.sel = sq; S.targets = sq >= 0 ? g.moves().filter((m) => m.from === sq) : []; if (sq >= 0 && S.targets.length) sfx.tick(1.2); render(); }
    board.addEventListener('pointerdown', (e) => {
      if (e.button) return; const sq = sqFromEvent(e); if (sq < 0 || S.view !== null || S.over) return; sfx.init();
      if (S.sel >= 0 && S.targets.some((m) => m.to === sq)) { humanMove(S.sel, sq); return; }
      const p = g.at(sq & 7, sq >> 4), mine = p && (p >> 3) === g.side && g.side === S.human && !S.busy && !S.watch;
      if (mine) { select(sq); S.drag = { from: sq, x: e.clientX, y: e.clientY, on: false, el: null }; board.setPointerCapture(e.pointerId); } else select(-1);
    });
    board.addEventListener('pointermove', (e) => {
      const d = S.drag; if (!d) return;
      if (!d.on && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) { d.on = true; const src = sqEls[d.from].querySelector('.cp'); if (!src) { S.drag = null; return; } d.el = src.cloneNode(true); d.el.classList.add('drag'); document.body.appendChild(d.el); src.classList.add('ghost'); }
      if (d.on) { d.el.style.left = e.clientX + 'px'; d.el.style.top = e.clientY + 'px'; }
    });
    const endDrag = (e) => {
      const d = S.drag; if (!d) return; S.drag = null; if (!d.on) return; d.el.remove(); const src = sqEls[d.from].querySelector('.cp'); if (src) src.classList.remove('ghost');
      const to = sqFromEvent(e); if (to >= 0 && to !== d.from && S.targets.some((m) => m.to === to)) humanMove(d.from, to); else if (to >= 0 && to !== d.from) { sfx.deny(); }
    };
    board.addEventListener('pointerup', endDrag); board.addEventListener('pointercancel', endDrag);

    /* ---------------- game flow ---------------- */
    function newGame(color, startFen) {
      brain.reset(); S.token++; if (S.modal) S.modal.remove(); S.puzzle = null; S.watch = false; $('#cWatch', root).textContent = 'Watch engines'; S.vt0 = Date.now(); S.cashed = false; S.res = null;
      S.human = color === 'r' ? (Math.random() < 0.5 ? 0 : 1) : +color; S.start = startFen || g.STARTFEN; g.setFen(S.start); S.hist = []; S.fens = [S.start]; S.evals = [0]; S.last = null; S.sel = -1; S.targets = []; S.view = null; S.over = false; S.busy = false; S.hint = null;
      S.flip = S.human === 1; buildSquares(); sfx.shuffle(4); render(); $('#cOpen', root).textContent = ''; $('#cThink', root).textContent = ''; refreshStatus(); next(false);
    }
    function loadPuzzle(p, i) {
      brain.reset(); S.token++; if (S.modal) S.modal.remove(); S.watch = false; S.start = p.fen; g.setFen(p.fen); S.human = g.side; S.hist = []; S.fens = [p.fen]; S.evals = [0]; S.last = null; S.sel = -1; S.targets = []; S.view = null; S.over = false; S.busy = false; S.hint = null;
      S.puzzle = { i, rem: p.n, p, solved: false }; S.flip = S.human === 1; buildSquares(); render(); $('#cOpen', root).textContent = p.title; $('#cThink', root).textContent = 'Find the fastest forced mate. Hint shows the first move.'; refreshStatus(); sfx.shuffle(3);
    }
    async function puzzleCheck() {
      const pz = S.puzzle; if (!pz) return; const st = g.status();
      if (st.over && st.reason === 'checkmate') { pz.solved = true; S.over = true; done[pz.i] = 1; try { localStorage.setItem('parlor.chess.puz', JSON.stringify(done)); } catch (e) { /* ignore */ } renderPuz(); setStatus('Solved!', 'Mate in ' + pz.p.n); sfx.win(2); return; }
      if (st.over) { return puzzleFail('That is not mate'); }
      // the move is right if the opponent is now mated within rem-1 moves
      S.busy = true; refreshStatus(); const r = await brain.think(S.start, S.hist.map((h) => h.uci), { depth: 2 * pz.rem, time: 3000 }, null); S.busy = false; if (S.dead || S.puzzle !== pz) return;
      if (r.mate !== null && r.mate < 0 && -r.mate <= pz.rem - 1) { pz.rem--; refreshStatus(); const m = g.moves().find((x) => x.uci === r.move); await P.sleep(500); if (S.dead || S.puzzle !== pz) return; if (m) { commit(m, false); refreshStatus(); } } else puzzleFail('Not the fastest mate');
    }
    function puzzleFail(msg) { sfx.deny(); P.toast(msg + '. Try again.'); setTimeout(() => { if (S.dead || !S.puzzle) return; undo(1); }, 500); }
    function undo(plies) {
      if (S.busy && !S.puzzle) { P.toast('Wait for the engine'); return; } S.token++; S.busy = false; const keep = S.hist.slice(0, Math.max(0, S.hist.length - plies)).map((h) => h.uci);
      g.setFen(S.start); S.hist = []; S.fens = [S.start]; for (const u of keep) { const m = g.moves().find((x) => x.uci === u); const san = g.sanOf(m.m); g.make(m.m); S.hist.push({ uci: u, san, from: m.from, to: m.to }); S.fens.push(g.getFen()); }
      S.evals.length = S.hist.length + 1; S.last = S.hist.length ? S.hist[S.hist.length - 1] : null; S.over = false; S.view = null; S.sel = -1; S.targets = []; S.hint = null; render(); refreshStatus(); sfx.tick(); if (!S.puzzle && g.side !== S.human) engineTurn();
    }
    function renderPuz() {
      const host = $('#cPuz', root); host.innerHTML = ''; PUZ.forEach((p, i) => { const b = el('button', done[i] ? 'done' : '', '<b>' + p.title + '</b><span>mate in ' + p.n + ' · ' + p.side + '</span>'); b.type = 'button'; b.addEventListener('click', () => loadPuzzle(p, i)); host.appendChild(b); });
      $('#cPuzCount', root).textContent = Object.keys(done).length + ' / ' + PUZ.length + ' solved';
    }

    /* ---------------- panel wiring ---------------- */
    root.addEventListener('click', (e) => {
      const nb = e.target.closest('[data-new]'); if (nb) { sfx.click(); newGame(nb.dataset.new); return; }
      const mv = e.target.closest('#cMoves button'); if (mv) { S.view = +mv.dataset.ply === S.hist.length ? null : +mv.dataset.ply; render(); sfx.tick(); }
    });
    $('#cGraph', root).addEventListener('click', (e) => { const r = e.currentTarget.getBoundingClientRect(), n = S.evals.length; if (n < 2) return; const ply = Math.round(((e.clientX - r.left) / r.width) * (n - 1)); S.view = ply >= S.hist.length ? null : ply; render(); sfx.tick(); });
    const goPly = (i) => { const n = S.hist.length; S.view = i === null || i >= n ? null : Math.max(0, i); render(); sfx.tick(); };
    $('#revbar', root).addEventListener('click', (e) => { const b = e.target.closest('[data-rv]'); if (!b) return; const c = S.view === null ? S.hist.length : S.view, a = b.dataset.rv; if (a === 'first') goPly(0); else if (a === 'prev') goPly(c - 1); else if (a === 'next') goPly(c + 1); else goPly(null); });
    function spritesFor() {
      const th = P.look && P.look.theme('chess'), mat = (th && th.mat) || 'wood'; if (!P.look || P.look.mode !== '3d' || S.spriteMat === mat || S.loading === mat) return; S.loading = mat;
      P.pieces3d.load(mat).then((map) => { if (S.dead) return; S.sprites = map; S.spriteMat = mat; S.loading = ''; render(); }).catch((er) => { S.loading = ''; console.error(er); });
    }
    const lookSub = P.look ? P.look.onChange((mode, why) => {
      if (S.dead) return; S.p3 = mode === '3d'; if (why !== 'theme') { S.tilt = mode === '3d'; $('#cTilt', root).setAttribute('aria-pressed', String(S.tilt)); $('#stage3d', root).classList.toggle('tilt', S.tilt); }
      if (S.p3) spritesFor(); render();
    }) : null;
    lvSel.addEventListener('change', () => { S.level = +lvSel.value; try { localStorage.setItem('parlor.chess.level', S.level); } catch (e) { /* ignore */ } sfx.click(); });
    $('#cUndo', root).addEventListener('click', () => { sfx.click(); if (S.puzzle) { undo(1); return; } if (S.watch) return; undo(g.side === S.human ? 2 : 1); });
    $('#cFlip', root).addEventListener('click', () => { sfx.click(); S.flip = !S.flip; buildSquares(); render(); });
    $('#cTilt', root).addEventListener('click', (e) => { sfx.click(); S.tilt = !S.tilt; e.currentTarget.setAttribute('aria-pressed', S.tilt); $('#stage3d', root).classList.toggle('tilt', S.tilt); });
    $('#cHint', root).addEventListener('click', async () => {
      sfx.click(); if (S.over || S.view !== null) return; if (S.puzzle) { const m = g.moves().find((x) => x.uci === S.puzzle.p.solution); if (m && S.hist.length === 0) { S.hint = m; render(); return; } }
      if (S.busy) return; const r = await brain.think(S.start, S.hist.map((h) => h.uci), { depth: 7, time: 1500 }, null); const m = g.moves().find((x) => x.uci === r.move); if (m && !S.dead) { S.hint = m; render(); $('#cThink', root).innerHTML = '<b>hint</b> ' + evText(g.side ? -r.score : r.score, r.mate); }
    });
    $('#cWatch', root).addEventListener('click', (e) => { sfx.click(); if (S.puzzle) return; S.watch = !S.watch; e.currentTarget.textContent = S.watch ? 'Stop watching' : 'Watch engines'; if (S.watch && !S.over) { S.view = null; render(); engineTurn(); } else { S.token++; S.busy = false; refreshStatus(); } });
    $('#cResign', root).addEventListener('click', () => { if (S.over || S.puzzle || S.watch) return; sfx.click(); finish({ over: true, result: S.human === 0 ? '0-1' : '1-0', reason: 'resignation' }); });
    const copy = async (txt, ok) => { try { await navigator.clipboard.writeText(txt); P.toast(ok); } catch (e) { P.toast('Copy is not available here'); } };
    $('#cCopy', root).addEventListener('click', () => { const st = g.status(); let pgn = '[Event "Parlor"]\n[Result "' + (st.over ? st.result : '*') + '"]\n' + (S.start !== g.STARTFEN ? '[FEN "' + S.start + '"]\n' : '') + '\n'; S.hist.forEach((h, i) => { pgn += (i % 2 === 0 ? (i / 2 + 1) + '. ' : '') + h.san + ' '; }); copy(pgn + (st.over ? st.result : '*'), 'PGN copied'); });
    $('#cFen', root).addEventListener('click', () => copy(g.getFen(), 'FEN copied'));
    const keys = (e) => { if (e.target.closest('input,select,textarea')) return; if (e.key === 'ArrowLeft') { const c = S.view === null ? S.hist.length : S.view; S.view = Math.max(0, c - 1); render(); } else if (e.key === 'ArrowRight') { const c = S.view === null ? S.hist.length : S.view; S.view = c + 1 >= S.hist.length ? null : c + 1; render(); } else if (e.key === 'End') { S.view = null; render(); } };
    addEventListener('keydown', keys);
    if (P.voucher && P.voucher.attach) {   // Cash out: ends the game (counts as a resignation if it is still running) and prints a score voucher (voucher.js)
      const gone = () => S.over && S.res && S.res.result;
      P.voucher.attach({ game: 'chess', host: $('#cResign', root).parentNode, before: $('#cResign', root).nextSibling, cls: 'sm',
        can: () => (S.dead ? 'This table is closed' : S.puzzle ? 'Not available in puzzles.' : S.watch ? 'Stop watching the engines first.' : S.cashed ? 'This game was already cashed out: start a new game.' : !S.hist.length ? 'Play at least one move first.' : null),
        confirm: () => (S.over ? null : 'Cash out and end this game? It counts as a resignation: the position is scored on a collectible voucher and cannot be resumed.'),
        snapshot: () => { const r = gone() ? S.res : null; let result = 'cashed'; if (r) { const won = (r.result === '1-0' && S.human === 0) || (r.result === '0-1' && S.human === 1); result = r.result === '1/2-1/2' ? 'draw' : won ? 'win' : r.reason === 'resignation' ? 'resigned' : 'loss'; } return { result, reason: r ? r.reason : '', plies: S.hist.length, level: S.level, levels: LEVELS.length, levelName: LEVELS[S.level].n, seconds: (Date.now() - S.vt0) / 1000, color: S.human ? 'Black' : 'White' }; },
        settle: (v) => { S.cashed = true; if (!S.over) { S.token++; S.busy = false; S.over = true; S.res = { cashed: true }; brain.reset(); setStatus('Cashed out', 'Voucher ' + v.serial); $('#cThink', root).textContent = ''; render(); } },
        after: () => ({ title: 'Cashed out', sub: 'Your game was scored and printed on a collectible voucher. Score vouchers cannot be redeemed for credits.', actions: [{ label: 'New game', cls: 'gold', run: (close) => { close(); newGame(S.human); } }, { label: 'Voucher box', run: () => P.voucher.open() }] }),
      });
    }
    S.cleanup = () => { S.dead = true; if (lookSub) lookSub(); brain.destroy(); removeEventListener('keydown', keys); if (S.modal) S.modal.remove(); const d = S.drag; if (d && d.el) d.el.remove(); };
    mount.state = S;
    $('#cTilt', root).setAttribute('aria-pressed', String(S.tilt)); $('#stage3d', root).classList.toggle('tilt', S.tilt);
    buildSquares(); renderPuz(); newGame(0); if (S.p3) spritesFor();
    window.__chess = { g, S, newGame, loadPuzzle, commit, brain };      // test hook for the verification harness
  }
  P.register({ id: 'chess', name: 'Chess', tag: 'Engine · Puzzles · Review', desc: 'A from-scratch engine with seven levels, evaluation bar and graph, opening names, hints, review mode and verified mate puzzles.', hue: 32, art, mount, unmount() { if (mount.state) mount.state.cleanup(); mount.state = null; window.__chess = null; } });
})();
