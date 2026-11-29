/* PARLOR - chess-engine.js : a complete chess engine in one self-contained function.
 *
 *   createChessEngine() -> engine     (no outside references, so the page can ship its source text to a Web Worker)
 *
 * Board: 0x88 (128-entry Int8Array). Pieces: P1 N2 B3 R4 Q5 K6, black = +8.
 * Rules: all legal moves, castling, en passant, promotion, 50-move, threefold repetition, insufficient material.
 * Search: iterative deepening negamax alpha-beta, transposition table (Zobrist), quiescence, null-move pruning, late-move reductions,
 *         killer + history + MVV-LVA ordering, check extension. Eval: material + piece-square tables (tapered king) + bishop pair.
 * Verified by tests/chess.test.mjs: perft node counts for the standard positions and a mate-in-N puzzle suite.
 */
function createChessEngine() {
  'use strict';
  const STARTFEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const MATE = 30000, INF = 32000;
  const P = 1, N = 2, B_ = 3, R = 4, Q = 5, K = 6;
  const CAP = 1 << 14, EP = 1 << 15, CASTLE = 1 << 16, DPUSH = 1 << 17;
  const KN = [33, 31, 18, 14, -33, -31, -18, -14], KG = [16, -16, 1, -1, 17, 15, -17, -15], BD = [17, 15, -17, -15], RD = [16, -16, 1, -1];
  const VAL = [0, 100, 320, 330, 500, 900, 0];
  const PH = [0, 0, 1, 1, 2, 4, 0];

  /* ---------------- tables ---------------- */
  const PST_ROWS = {
    1: [0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5, 0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0],
    2: [-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15, 20, 20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50],
    3: [-20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10, 5, 5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20],
    4: [0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0],
    5: [-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0, -5, 0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20],
    6: [-30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10, 20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20],
  };
  const KING_EG = [-50, -40, -30, -20, -20, -30, -40, -50, -30, -20, -10, 0, 0, -10, -20, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -30, 0, 0, 0, 0, -30, -30, -50, -30, -30, -30, -30, -30, -30, -50];
  const MG = new Int16Array(16 * 128), EG = new Int16Array(16 * 128);
  for (let t = 1; t <= 6; t++) for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const sq = r * 16 + f, w = PST_ROWS[t][(7 - r) * 8 + f], bl = PST_ROWS[t][r * 8 + f];
    MG[t * 128 + sq] = VAL[t] + w; MG[(t + 8) * 128 + sq] = -(VAL[t] + bl);
    const we = t === 6 ? KING_EG[(7 - r) * 8 + f] : w, be = t === 6 ? KING_EG[r * 8 + f] : bl;
    EG[t * 128 + sq] = VAL[t] + we; EG[(t + 8) * 128 + sq] = -(VAL[t] + be);
  }
  // Zobrist keys (seeded, so every run hashes identically)
  let zs = 0x9e3779b9; const zr = () => { zs = (zs + 0x6D2B79F5) | 0; let t = zs; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return (t ^ (t >>> 14)) | 0; };
  const ZP1 = new Int32Array(16 * 128), ZP2 = new Int32Array(16 * 128), ZC1 = new Int32Array(16), ZC2 = new Int32Array(16), ZE1 = new Int32Array(8), ZE2 = new Int32Array(8);
  for (let i = 0; i < ZP1.length; i++) { ZP1[i] = zr(); ZP2[i] = zr(); } for (let i = 0; i < 16; i++) { ZC1[i] = zr(); ZC2[i] = zr(); } for (let i = 0; i < 8; i++) { ZE1[i] = zr(); ZE2[i] = zr(); }
  const ZS1 = zr(), ZS2 = zr();
  const CM = new Uint8Array(128).fill(15); CM[0] &= ~2; CM[4] &= ~3; CM[7] &= ~1; CM[112] &= ~8; CM[116] &= ~12; CM[119] &= ~4;

  /* ---------------- state ---------------- */
  const B = new Int8Array(128);
  let side = 0, castle = 0, ep = -1, half = 0, full = 1, h1 = 0, h2 = 0, mg = 0, eg = 0, phase = 0, sp = 0;
  const kingSq = [4, 116], nB = [0, 0], npm = [0, 0];
  const SZ = 2048;
  const uM = new Int32Array(SZ), uCap = new Int8Array(SZ), uCast = new Uint8Array(SZ), uEp = new Int16Array(SZ), uHalf = new Int16Array(SZ), uH1 = new Int32Array(SZ), uH2 = new Int32Array(SZ);
  const HH1 = new Int32Array(SZ + 1), HH2 = new Int32Array(SZ + 1);
  let nodes = 0, stop = false, deadline = 0, nodeLimit = 0;

  function add(sq, p) { B[sq] = p; h1 ^= ZP1[p * 128 + sq]; h2 ^= ZP2[p * 128 + sq]; mg += MG[p * 128 + sq]; eg += EG[p * 128 + sq]; phase += PH[p & 7]; const t = p & 7, c = p >> 3; if (t === 3) nB[c]++; if (t >= 2 && t <= 5) npm[c] += VAL[t]; }
  function del(sq, p) { B[sq] = 0; h1 ^= ZP1[p * 128 + sq]; h2 ^= ZP2[p * 128 + sq]; mg -= MG[p * 128 + sq]; eg -= EG[p * 128 + sq]; phase -= PH[p & 7]; const t = p & 7, c = p >> 3; if (t === 3) nB[c]--; if (t >= 2 && t <= 5) npm[c] -= VAL[t]; }

  function attacked(sq, by) {
    const c = by << 3;
    // pawns
    const a1 = by ? sq + 15 : sq - 15, a2 = by ? sq + 17 : sq - 17;
    if (!(a1 & 0x88) && B[a1] === (P | c)) return true; if (!(a2 & 0x88) && B[a2] === (P | c)) return true;
    for (let i = 0; i < 8; i++) { const s = sq + KN[i]; if (!(s & 0x88) && B[s] === (N | c)) return true; }
    for (let i = 0; i < 8; i++) { const s = sq + KG[i]; if (!(s & 0x88) && B[s] === (K | c)) return true; }
    for (let i = 0; i < 4; i++) { let s = sq + BD[i]; while (!(s & 0x88)) { const p = B[s]; if (p) { if (p === (B_ | c) || p === (Q | c)) return true; break; } s += BD[i]; } }
    for (let i = 0; i < 4; i++) { let s = sq + RD[i]; while (!(s & 0x88)) { const p = B[s]; if (p) { if (p === (R | c) || p === (Q | c)) return true; break; } s += RD[i]; } }
    return false;
  }
  const inCheck = () => attacked(kingSq[side], side ^ 1);

  /* ---------------- move generation ---------------- */
  function genMoves(list, capsOnly) {
    const us = side, them = us ^ 1;
    for (let sq = 0; sq < 120; sq++) {
      if (sq & 0x88) continue; const p = B[sq]; if (!p || (p >> 3) !== us) continue; const t = p & 7;
      if (t === P) {
        const dir = us ? -16 : 16, rank = sq >> 4, start = us ? 6 : 1, preP = us ? 1 : 6, one = sq + dir;
        if (!(one & 0x88) && !B[one]) {
          if (rank === preP) { list.push(sq | (one << 7) | (Q << 18)); if (!capsOnly) list.push(sq | (one << 7) | (R << 18), sq | (one << 7) | (B_ << 18), sq | (one << 7) | (N << 18)); }
          else if (!capsOnly) { list.push(sq | (one << 7)); if (rank === start) { const two = one + dir; if (!B[two]) list.push(sq | (two << 7) | DPUSH); } }
        }
        for (let k = -1; k <= 1; k += 2) {
          const to = sq + dir + k; if (to & 0x88) continue; const q = B[to];
          if (q && (q >> 3) === them) { if (rank === preP) { list.push(sq | (to << 7) | CAP | (Q << 18)); if (!capsOnly) list.push(sq | (to << 7) | CAP | (R << 18), sq | (to << 7) | CAP | (B_ << 18), sq | (to << 7) | CAP | (N << 18)); } else list.push(sq | (to << 7) | CAP); }
          else if (to === ep && !q) list.push(sq | (to << 7) | EP | CAP);
        }
      } else if (t === N || t === K) {
        const D = t === N ? KN : KG;
        for (let i = 0; i < 8; i++) { const to = sq + D[i]; if (to & 0x88) continue; const q = B[to]; if (!q) { if (!capsOnly) list.push(sq | (to << 7)); } else if ((q >> 3) === them) list.push(sq | (to << 7) | CAP); }
        if (t === K && !capsOnly) {
          const home = us ? 116 : 4; if (sq === home && !attacked(sq, them)) {
            if ((castle & (us ? 4 : 1)) && !B[sq + 1] && !B[sq + 2] && B[sq + 3] === (R | (us << 3)) && !attacked(sq + 1, them) && !attacked(sq + 2, them)) list.push(sq | ((sq + 2) << 7) | CASTLE);
            if ((castle & (us ? 8 : 2)) && !B[sq - 1] && !B[sq - 2] && !B[sq - 3] && B[sq - 4] === (R | (us << 3)) && !attacked(sq - 1, them) && !attacked(sq - 2, them)) list.push(sq | ((sq - 2) << 7) | CASTLE);
          }
        }
      } else {
        const D = t === B_ ? BD : t === R ? RD : KG, n = t === Q ? 8 : 4;
        for (let i = 0; i < n; i++) { let to = sq + D[i]; while (!(to & 0x88)) { const q = B[to]; if (!q) { if (!capsOnly) list.push(sq | (to << 7)); } else { if ((q >> 3) === them) list.push(sq | (to << 7) | CAP); break; } to += D[i]; } }
      }
    }
    return list;
  }

  function make(m) {
    const from = m & 127, to = (m >> 7) & 127, p = B[from], promo = (m >> 18) & 7, us = side;
    let cap = B[to];
    uM[sp] = m; uCast[sp] = castle; uEp[sp] = ep; uHalf[sp] = half; uH1[sp] = h1; uH2[sp] = h2;
    if (ep >= 0) { h1 ^= ZE1[ep & 7]; h2 ^= ZE2[ep & 7]; }
    h1 ^= ZC1[castle]; h2 ^= ZC2[castle]; ep = -1;
    if (m & EP) { const cs = to + (us ? 16 : -16); cap = B[cs]; del(cs, cap); } else if (cap) del(to, cap);
    uCap[sp] = cap;
    del(from, p); add(to, promo ? (promo | (us << 3)) : p);
    if (m & CASTLE) { if (to > from) { const r = B[to + 1]; del(to + 1, r); add(to - 1, r); } else { const r = B[to - 2]; del(to - 2, r); add(to + 1, r); } }
    if (m & DPUSH) ep = (from + to) >> 1;
    castle &= CM[from] & CM[to]; h1 ^= ZC1[castle]; h2 ^= ZC2[castle];
    if (ep >= 0) { h1 ^= ZE1[ep & 7]; h2 ^= ZE2[ep & 7]; }
    half = ((p & 7) === P || cap) ? 0 : half + 1; if (us) full++;
    if ((p & 7) === K) kingSq[us] = to;
    side ^= 1; h1 ^= ZS1; h2 ^= ZS2; sp++; HH1[sp] = h1; HH2[sp] = h2;
  }
  function unmake() {
    sp--; const m = uM[sp], from = m & 127, to = (m >> 7) & 127, promo = (m >> 18) & 7, cap = uCap[sp];
    side ^= 1; const us = side; if (us) full--;
    const p = promo ? (P | (us << 3)) : B[to];
    del(to, B[to]); add(from, p);
    if (m & EP) add(to + (us ? 16 : -16), cap); else if (cap) add(to, cap);
    if (m & CASTLE) { if (to > from) { const r = B[to - 1]; del(to - 1, r); add(to + 1, r); } else { const r = B[to + 1]; del(to + 1, r); add(to - 2, r); } }
    castle = uCast[sp]; ep = uEp[sp]; half = uHalf[sp]; h1 = uH1[sp]; h2 = uH2[sp];
    if ((p & 7) === K) kingSq[us] = from;
  }
  function makeNull() { uEp[sp] = ep; uH1[sp] = h1; uH2[sp] = h2; uM[sp] = 0; if (ep >= 0) { h1 ^= ZE1[ep & 7]; h2 ^= ZE2[ep & 7]; } ep = -1; side ^= 1; h1 ^= ZS1; h2 ^= ZS2; sp++; HH1[sp] = h1; HH2[sp] = h2; half++; }
  function unmakeNull() { sp--; side ^= 1; ep = uEp[sp]; h1 = uH1[sp]; h2 = uH2[sp]; half--; }

  function legalMoves() { const all = genMoves([], false), out = []; for (let i = 0; i < all.length; i++) { make(all[i]); const bad = attacked(kingSq[side ^ 1], side); unmake(); if (!bad) out.push(all[i]); } return out; }
  function hasLegal() { const all = genMoves([], false); for (let i = 0; i < all.length; i++) { make(all[i]); const bad = attacked(kingSq[side ^ 1], side); unmake(); if (!bad) return true; } return false; }

  /* ---------------- notation ---------------- */
  const FILES = 'abcdefgh', sqName = (s) => FILES[s & 7] + ((s >> 4) + 1);
  const sqOf = (str) => (str.charCodeAt(0) - 97) + (str.charCodeAt(1) - 49) * 16;
  const uci = (m) => sqName(m & 127) + sqName((m >> 7) & 127) + ((m >> 18) & 7 ? 'nbrq'[((m >> 18) & 7) - 2] : '');
  function setFen(fen) {
    const parts = fen.trim().split(/\s+/); B.fill(0); h1 = h2 = mg = eg = phase = 0; nB[0] = nB[1] = npm[0] = npm[1] = 0; sp = 0;
    const rows = parts[0].split('/');
    for (let r = 0; r < 8; r++) { let f = 0; for (const ch of rows[r]) { if (/\d/.test(ch)) f += +ch; else { const t = 'pnbrqk'.indexOf(ch.toLowerCase()) + 1, p = t | (ch === ch.toLowerCase() ? 8 : 0), sq = (7 - r) * 16 + f++; add(sq, p); if (t === K) kingSq[p >> 3] = sq; } } }
    side = parts[1] === 'b' ? 1 : 0; castle = 0; const cs = parts[2] || '-'; for (const ch of cs) castle |= ({ K: 1, Q: 2, k: 4, q: 8 })[ch] || 0;
    ep = parts[3] && parts[3] !== '-' ? sqOf(parts[3]) : -1; half = +parts[4] || 0; full = +parts[5] || 1;
    if (ep >= 0) { h1 ^= ZE1[ep & 7]; h2 ^= ZE2[ep & 7]; } h1 ^= ZC1[castle]; h2 ^= ZC2[castle]; if (side) { h1 ^= ZS1; h2 ^= ZS2; }
    HH1[0] = h1; HH2[0] = h2;
  }
  function getFen() {
    let s = ''; for (let r = 7; r >= 0; r--) { let e = 0; for (let f = 0; f < 8; f++) { const p = B[r * 16 + f]; if (!p) e++; else { if (e) { s += e; e = 0; } const ch = 'pnbrqk'[(p & 7) - 1]; s += p >> 3 ? ch : ch.toUpperCase(); } } if (e) s += e; if (r) s += '/'; }
    const cs = (castle & 1 ? 'K' : '') + (castle & 2 ? 'Q' : '') + (castle & 4 ? 'k' : '') + (castle & 8 ? 'q' : '');
    return s + ' ' + (side ? 'b' : 'w') + ' ' + (cs || '-') + ' ' + (ep >= 0 ? sqName(ep) : '-') + ' ' + half + ' ' + full;
  }
  function sanOf(m) {
    const from = m & 127, to = (m >> 7) & 127, p = B[from], t = p & 7, promo = (m >> 18) & 7; let s;
    if (m & CASTLE) s = to > from ? 'O-O' : 'O-O-O';
    else {
      s = t === P ? '' : 'PNBRQK'[t - 1];
      if (t !== P) { const others = legalMoves().filter((x) => x !== m && ((x >> 7) & 127) === to && (B[x & 127] === p)); if (others.length) { const sameF = others.some((x) => (x & 7) === (from & 7)), sameR = others.some((x) => ((x & 127) >> 4) === (from >> 4)); s += !sameF ? FILES[from & 7] : !sameR ? ((from >> 4) + 1) : FILES[from & 7] + ((from >> 4) + 1); } }
      if (m & CAP) { if (t === P) s += FILES[from & 7]; s += 'x'; }
      s += sqName(to); if (promo) s += '=' + 'PNBRQK'[promo - 1];
    }
    make(m); const chk = inCheck(), any = hasLegal(); unmake();
    return s + (chk ? (any ? '+' : '#') : '');
  }
  function parseMove(str) { const ms = legalMoves(); const u = str.trim().toLowerCase(); for (const m of ms) if (uci(m) === u) return m; return null; }

  /* ---------------- game state ---------------- */
  function insufficient() {
    const minors = []; for (let sq = 0; sq < 120; sq++) { if (sq & 0x88) continue; const p = B[sq], t = p & 7; if (!p || t === K) continue; if (t === P || t === R || t === Q) return false; minors.push([t, ((sq >> 4) + (sq & 7)) & 1]); }
    if (minors.length <= 1) return true; return minors.every(([t, c]) => t === B_ && c === minors[0][1]);
  }
  function repetitions() { let n = 0; for (let i = sp - 2; i >= 0 && i >= sp - half; i -= 2) if (HH1[i] === h1 && HH2[i] === h2) n++; return n; }
  function status() {
    const chk = inCheck();
    if (!hasLegal()) return chk ? { over: true, result: side ? '1-0' : '0-1', reason: 'checkmate', check: true } : { over: true, result: '1/2-1/2', reason: 'stalemate', check: false };
    if (half >= 100) return { over: true, result: '1/2-1/2', reason: 'fifty-move rule', check: chk };
    if (repetitions() >= 2) return { over: true, result: '1/2-1/2', reason: 'threefold repetition', check: chk };
    if (insufficient()) return { over: true, result: '1/2-1/2', reason: 'insufficient material', check: chk };
    return { over: false, result: null, reason: '', check: chk };
  }
  function perft(d) {
    if (d === 0) return 1; const ms = genMoves([], false); let n = 0;
    for (let i = 0; i < ms.length; i++) { make(ms[i]); if (!attacked(kingSq[side ^ 1], side)) n += d === 1 ? 1 : perft(d - 1); unmake(); }
    return n;
  }

  /* ---------------- evaluation + search ---------------- */
  function evaluate() {
    const ph = phase > 24 ? 24 : phase; let sc = ((mg * ph + eg * (24 - ph)) / 24) | 0;
    if (nB[0] >= 2) sc += 30; if (nB[1] >= 2) sc -= 30;
    return (side ? -sc : sc) + 8;
  }
  const TTN = 1 << 20, TTM = TTN - 1; let ttKey = new Int32Array(TTN), ttScore = new Int32Array(TTN), ttMove = new Int32Array(TTN), ttDepth = new Int8Array(TTN).fill(-1), ttFlag = new Uint8Array(TTN);
  const killers = new Int32Array(128 * 2), history = new Int32Array(16 * 128);
  function clearTables() { ttDepth.fill(-1); history.fill(0); killers.fill(0); }
  const toTT = (s, ply) => (s > MATE - 200 ? s + ply : s < -MATE + 200 ? s - ply : s), fromTT = (s, ply) => (s > MATE - 200 ? s - ply : s < -MATE + 200 ? s + ply : s);
  function score(m, ttm, ply) {
    if (m === ttm) return 2e6; const to = (m >> 7) & 127;
    if (m & CAP) { const v = (m & EP) ? P : (B[to] & 7), a = B[m & 127] & 7; return 1e6 + v * 16 - a + (((m >> 18) & 7) ? 500 : 0); }
    if ((m >> 18) & 7) return 9e5 + ((m >> 18) & 7);
    if (m === killers[ply * 2]) return 8e5; if (m === killers[ply * 2 + 1]) return 7.9e5;
    return history[B[m & 127] * 128 + to];
  }
  function sortMoves(list, ttm, ply) { const sc = list.map((m) => score(m, ttm, ply)); const idx = list.map((_, i) => i).sort((a, b) => sc[b] - sc[a]); return idx.map((i) => list[i]); }
  function timeUp() { if ((nodes & 2047) === 0 && ((deadline && performance.now() > deadline) || (nodeLimit && nodes > nodeLimit))) stop = true; return stop; }

  function quiesce(alpha, beta, ply) {
    nodes++; if (timeUp()) return 0;
    const stand = evaluate(); if (ply > 60) return stand; if (stand >= beta) return stand; if (stand > alpha) alpha = stand;
    const ms = sortMoves(genMoves([], true), 0, ply);
    for (let i = 0; i < ms.length; i++) {
      make(ms[i]); if (attacked(kingSq[side ^ 1], side)) { unmake(); continue; }
      const s = -quiesce(-beta, -alpha, ply + 1); unmake(); if (stop) return 0;
      if (s >= beta) return s; if (s > alpha) alpha = s;
    }
    return alpha;
  }
  function search(depth, alpha, beta, ply, nullOk) {
    if (ply > 0 && (half >= 100 || repetitions() >= 1)) return 0;
    const chk = inCheck(); if (chk) depth++;
    if (depth <= 0) return quiesce(alpha, beta, ply);
    nodes++; if (timeUp()) return 0;
    if (ply >= 120) return evaluate();
    const idx = h1 & TTM; let ttm = 0;
    if (ttKey[idx] === h2 && ttDepth[idx] >= 0) {
      ttm = ttMove[idx];
      if (ttDepth[idx] >= depth && ply > 0) { const s = fromTT(ttScore[idx], ply), f = ttFlag[idx]; if (f === 0 || (f === 1 && s >= beta) || (f === 2 && s <= alpha)) return s; }
    }
    const pv = beta - alpha > 1;
    if (!pv && !chk && nullOk && depth >= 3 && npm[side] > 0 && ply > 0) {
      makeNull(); const s = -search(depth - 3, -beta, -beta + 1, ply + 1, false); unmakeNull(); if (stop) return 0; if (s >= beta) return s >= MATE - 200 ? beta : s;
    }
    const ms = sortMoves(genMoves([], false), ttm, ply); let best = -INF, bestM = 0, n = 0; const a0 = alpha;
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i]; make(m); if (attacked(kingSq[side ^ 1], side)) { unmake(); continue; } n++;
      let s; const quiet = !(m & CAP) && !((m >> 18) & 7);
      if (n > 4 && depth >= 3 && quiet && !chk) { s = -search(depth - 2, -alpha - 1, -alpha, ply + 1, true); if (s > alpha && !stop) s = -search(depth - 1, -beta, -alpha, ply + 1, true); }
      else if (n > 1) { s = -search(depth - 1, -alpha - 1, -alpha, ply + 1, true); if (s > alpha && s < beta && !stop) s = -search(depth - 1, -beta, -alpha, ply + 1, true); }
      else s = -search(depth - 1, -beta, -alpha, ply + 1, true);
      unmake(); if (stop) return 0;
      if (s > best) { best = s; bestM = m; if (s > alpha) { alpha = s; if (s >= beta) { if (quiet) { if (killers[ply * 2] !== m) { killers[ply * 2 + 1] = killers[ply * 2]; killers[ply * 2] = m; } history[B[m & 127] * 128 + ((m >> 7) & 127)] += depth * depth; } break; } } }
    }
    if (!n) return chk ? -MATE + ply : 0;
    ttKey[idx] = h2; ttDepth[idx] = depth; ttScore[idx] = toTT(best, ply); ttMove[idx] = bestM; ttFlag[idx] = best <= a0 ? 2 : best >= beta ? 1 : 0;
    return best;
  }
  function pvLine(maxLen) {
    const line = [], undo = [];
    for (let i = 0; i < maxLen; i++) {
      const idx = h1 & TTM; if (ttKey[idx] !== h2 || ttDepth[idx] < 0 || !ttMove[idx]) break;
      const m = ttMove[idx], legal = legalMoves(); if (!legal.includes(m)) break;
      line.push(uci(m)); make(m); undo.push(1); if (sp > SZ - 4) break;
    }
    while (undo.pop()) unmake(); return line;
  }
  /** opts: { depth, time (ms), nodes, multi (score every root move: for weaker levels), onDepth(info) } */
  function think(opts) {
    opts = opts || {}; const maxD = opts.depth || 64; nodes = 0; stop = false; nodeLimit = opts.nodes || 0; const t0 = performance.now(); deadline = opts.time ? t0 + opts.time : 0;
    killers.fill(0); history.fill(0);
    const root = legalMoves(); if (!root.length) return { move: null, score: status().check ? -MATE : 0, depth: 0, nodes: 0, pv: [] };
    let best = root[0], bestScore = 0, doneDepth = 0, line = [uci(root[0])];
    if (root.length === 1 && !opts.multi) return { move: uci(root[0]), score: evaluate(), depth: 0, nodes: 0, pv: line, forced: true };
    for (let d = 1; d <= maxD; d++) {
      const s = search(d, -INF, INF, 0, false); if (stop) break;
      const idx = h1 & TTM; if (ttKey[idx] === h2 && ttMove[idx] && root.includes(ttMove[idx])) best = ttMove[idx];
      bestScore = s; doneDepth = d; line = pvLine(d);
      if (opts.onDepth) opts.onDepth({ depth: d, score: s, pv: line, nodes, time: performance.now() - t0 });
      if (Math.abs(s) > MATE - 100 && d >= 2 && !opts.multi) break;
      if (deadline && performance.now() > t0 + (deadline - t0) * 0.6 && d >= 3) break;   // the next iteration would not finish
    }
    let chosen = best, chosenScore = bestScore;
    if (opts.multi) {                                           // weaker levels: score each root move shallowly and sometimes pick a slightly worse one
      deadline = 0; nodeLimit = 0; stop = false;
      const d = Math.max(1, Math.min(opts.depth || 2, doneDepth || 2)), scored = [];
      for (const m of root) { make(m); const s = -search(d - 1, -INF, INF, 1, true); unmake(); scored.push([m, s]); }
      scored.sort((a, b) => b[1] - a[1]); const top = scored[0][1], pool = scored.filter((x) => top - x[1] <= (opts.margin || 80));
      const r = pool[Math.floor(Math.random() * pool.length)]; chosen = r[0]; chosenScore = r[1]; stop = false;
    }
    const sc = chosenScore, mate = Math.abs(sc) > MATE - 200 ? (sc > 0 ? 1 : -1) * Math.ceil((MATE - Math.abs(sc)) / 2) : null;
    return { move: uci(chosen), score: sc, mate, depth: doneDepth, nodes, pv: line, time: performance.now() - t0 };
  }

  setFen(STARTFEN);
  return {
    STARTFEN, setFen, getFen, legalMoves, uci, parseMove, sanOf, perft, status, evaluate, think, clearTables,
    make(m) { make(m); }, unmake() { unmake(); },
    inCheck, get side() { return side; }, get halfmove() { return half; }, get ply() { return sp; },
    at(file, rank) { return B[rank * 16 + file]; },                  // 0 empty, 1..6 white PNBRQK, 9..14 black
    kingSquare(c) { return kingSq[c]; },
    sqName, sqOf,
    /** all legal moves as {from,to,promo,uci,capture,castle,ep} for the UI */
    moves() { return legalMoves().map((m) => ({ m, from: m & 127, to: (m >> 7) & 127, promo: (m >> 18) & 7, uci: uci(m), capture: !!(m & CAP), castle: !!(m & CASTLE), ep: !!(m & EP) })); },
    loadMoves(list) { setFen(STARTFEN); for (const u of list) { const m = parseMove(u); if (!m) return false; make(m); } return true; },
  };
}
if (typeof module !== 'undefined' && module.exports) module.exports = { createChessEngine };
