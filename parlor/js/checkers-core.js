/* PARLOR - checkers-core.js : American checkers (English draughts) rules and a minimax engine. Pure logic, runs in the page and under node.
 *
 * Board: 8x8, dark squares are (row + col) odd, index = row * 8 + col. Black starts at the top (rows 0-2) and moves first; Red starts at the bottom.
 * Pieces: 1 black man, 2 black king, -1 red man, -2 red king. Captures are compulsory, multi-jumps must be completed, a man that reaches the far
 * row mid-jump stops there and is crowned. Kings move one square (no flying kings). Draw: 80 plies without a capture or man move, or threefold repetition.
 * A move is { path: [from, ..., to], caps: [captured squares], promo: bool }. Verified by tests/checkers.test.mjs against the published perft counts.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Parlor = root.Parlor || {}; root.Parlor.checkers = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const BLACK = 0, RED = 1;
  const sign = (turn) => (turn === BLACK ? 1 : -1);
  const rc = (i) => [i >> 3, i & 7], at = (r, c) => r * 8 + c, inb = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;
  const DARK = (i) => ((i >> 3) + (i & 7)) % 2 === 1;
  /** standard 1..32 numbering, from Black's side, left to right */
  const num = (i) => (i >> 3) * 4 + ((i & 7) >> 1) + 1;
  const fromNum = (n) => { const r = Math.floor((n - 1) / 4), k = (n - 1) % 4; return r * 8 + k * 2 + (r % 2 === 0 ? 1 : 0); };

  function newPosition() {
    const b = new Int8Array(64);
    for (let i = 0; i < 64; i++) if (DARK(i)) { const r = i >> 3; if (r < 3) b[i] = 1; else if (r > 4) b[i] = -1; }
    return { b, turn: BLACK, quiet: 0, hist: [key(b, BLACK)] };
  }
  const key = (b, t) => { let s = t ? 'r' : 'b'; for (let i = 0; i < 64; i++) if (b[i]) s += i + ':' + b[i] + ','; return s; };
  const clone = (p) => ({ b: Int8Array.from(p.b), turn: p.turn, quiet: p.quiet, hist: p.hist.slice() });

  function jumps(b, from, p, turn, out) {
    const king = Math.abs(p) === 2, fwd = turn === BLACK ? 1 : -1, dirs = king ? [[1, 1], [1, -1], [-1, 1], [-1, -1]] : [[fwd, 1], [fwd, -1]];
    const saved = b[from]; b[from] = 0; const taken = new Set();
    const dfs = (pos, path, caps, isKing) => {
      let any = false; const [r, c] = rc(pos), kd = isKing ? [[1, 1], [1, -1], [-1, 1], [-1, -1]] : dirs;
      for (const [dr, dc] of kd) {
        const mr = r + dr, mc = c + dc, lr = r + 2 * dr, lc = c + 2 * dc; if (!inb(lr, lc)) continue;
        const mid = at(mr, mc), land = at(lr, lc), mp = b[mid];
        if (!mp || taken.has(mid) || (mp > 0) === (turn === BLACK) || b[land]) continue;
        any = true; taken.add(mid); const crown = !isKing && ((turn === BLACK && lr === 7) || (turn === RED && lr === 0));
        if (crown) out.push({ path: path.concat(land), caps: caps.concat(mid), promo: true }); else dfs(land, path.concat(land), caps.concat(mid), isKing);
        taken.delete(mid);
      }
      if (!any && path.length > 1) out.push({ path: path.slice(), caps: caps.slice(), promo: false });
    };
    dfs(from, [from], [], king); b[from] = saved;
  }
  /** all legal moves for the side to move (captures only if any exist) */
  function moves(pos) {
    const b = pos.b, turn = pos.turn, s = sign(turn), jmp = [], quiet = [];
    for (let i = 0; i < 64; i++) {
      const p = b[i]; if (!p || (p > 0) !== (s > 0)) continue; jumps(b, i, p, turn, jmp);
      const king = Math.abs(p) === 2, fwd = turn === BLACK ? 1 : -1, [r, c] = rc(i);
      for (const [dr, dc] of king ? [[1, 1], [1, -1], [-1, 1], [-1, -1]] : [[fwd, 1], [fwd, -1]]) { const nr = r + dr, nc = c + dc; if (inb(nr, nc) && !b[at(nr, nc)]) quiet.push({ path: [i, at(nr, nc)], caps: [], promo: !king && ((turn === BLACK && nr === 7) || (turn === RED && nr === 0)) }); }
    }
    return jmp.length ? jmp : quiet;
  }
  function apply(pos, m) {
    const q = clone(pos), b = q.b, from = m.path[0], to = m.path[m.path.length - 1], p = b[from];
    b[from] = 0; for (const c of m.caps) b[c] = 0; b[to] = m.promo ? sign(pos.turn) * 2 : p;
    q.quiet = (m.caps.length || Math.abs(p) === 1) ? 0 : pos.quiet + 1; q.turn = pos.turn ^ 1; if (m.caps.length || Math.abs(p) === 1) q.hist = []; q.hist.push(key(b, q.turn)); return q;
  }
  function status(pos) {
    const ms = moves(pos); if (!ms.length) return { over: true, winner: pos.turn ^ 1, reason: 'no moves left' };
    let n = 0; const k = pos.hist[pos.hist.length - 1]; for (const h of pos.hist) if (h === k) n++;
    if (n >= 3) return { over: true, winner: null, reason: 'threefold repetition' };
    if (pos.quiet >= 80) return { over: true, winner: null, reason: '40 moves without a capture or a man move' };
    return { over: false };
  }
  const pcount = (pos) => { let a = 0, b = 0, ak = 0, bk = 0; for (let i = 0; i < 64; i++) { const p = pos.b[i]; if (p > 0) { a++; if (p === 2) ak++; } else if (p < 0) { b++; if (p === -2) bk++; } } return { black: a, red: b, blackKings: ak, redKings: bk }; };
  const notation = (m) => num(m.path[0]) + (m.caps.length ? 'x' : '-') + m.path.slice(1).map(num).join(m.caps.length ? 'x' : '-');
  function perft(pos, d) { if (d === 0) return 1; const ms = moves(pos); if (d === 1) return ms.length; let n = 0; for (const m of ms) n += perft(apply(pos, m), d - 1); return n; }

  /* ---------------- evaluation and search ---------------- */
  function evaluate(pos) {                      // from the side to move's point of view
    const b = pos.b; let sc = 0, bm = 0, rm = 0;
    for (let i = 0; i < 64; i++) {
      const p = b[i]; if (!p) continue; const [r, c] = rc(i), v = p > 0 ? 1 : -1; let x;
      if (Math.abs(p) === 2) { x = 175 + (c > 1 && c < 6 && r > 1 && r < 6 ? 8 : 0); } else { const adv = p > 0 ? r : 7 - r; x = 100 + adv * 4 + (adv === 0 ? 10 : 0) + (c > 1 && c < 6 && r > 2 && r < 5 ? 5 : 0); if (p > 0) bm++; else rm++; }
      sc += v * x;
    }
    return pos.turn === BLACK ? sc : -sc;
  }
  function think(pos, opts) {
    opts = opts || {}; const t0 = Date.now(), deadline = opts.time ? t0 + opts.time : 0, maxD = opts.depth || 8; let nodes = 0, stop = false;
    const root = moves(pos); if (!root.length) return null; if (root.length === 1) return { move: root[0], score: 0, depth: 0, nodes: 0 };
    const ab = (p, d, alpha, beta, ply) => {
      nodes++; if ((nodes & 1023) === 0 && deadline && Date.now() > deadline) stop = true; if (stop) return 0;
      const ms = moves(p); if (!ms.length) return -10000 + ply;
      if (p.quiet >= 80) return 0;
      if (d <= 0 && !(ms[0].caps.length && ply < 14)) return evaluate(p);
      if (ms.length > 1) ms.sort((a, c) => (c.caps.length - a.caps.length) || ((c.promo ? 1 : 0) - (a.promo ? 1 : 0)));
      let best = -1e9; for (const m of ms) { const s = -ab(apply(p, m), d - 1, -beta, -alpha, ply + 1); if (stop) return 0; if (s > best) { best = s; if (s > alpha) { alpha = s; if (alpha >= beta) break; } } }
      return best;
    };
    let best = root[0], bestScore = 0, done = 0, scored = [];
    for (let d = 1; d <= maxD; d++) {
      let alpha = -1e9, cur = null, curS = -1e9; const list = root.slice(); if (best) list.sort((a, c) => (c === best) - (a === best));
      const sc = []; for (const m of list) { const s = -ab(apply(pos, m), d - 1, -1e9, -alpha, 1); if (stop) break; sc.push([m, s]); if (s > curS) { curS = s; cur = m; if (s > alpha) alpha = s; } }
      if (stop) break; best = cur; bestScore = curS; done = d; scored = sc; if (Math.abs(curS) > 9000) break;
    }
    if (opts.margin && scored.length) { const top = Math.max(...scored.map((x) => x[1])), pool = scored.filter((x) => top - x[1] <= opts.margin); const r = pool[Math.floor(Math.random() * pool.length)]; best = r[0]; bestScore = r[1]; }
    return { move: best, score: bestScore, depth: done, nodes, time: Date.now() - t0 };
  }
  return { BLACK, RED, newPosition, clone, moves, apply, status, pcount, notation, perft, evaluate, think, num, fromNum, rc, at, DARK, key };
});
