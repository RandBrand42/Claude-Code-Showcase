// Chess engine tests. Run:  node parlor/tests/chess.test.mjs      (add --full for perft depth 5 from the start and Kiwipete depth 4)
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { createChessEngine } = require(path.join(here, '..', 'js', 'chess-engine.js'));
const full = process.argv.includes('--full');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').join('\n       ')); } };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'expected equal') + '\n  got:      ' + JSON.stringify(a) + '\n  expected: ' + JSON.stringify(b)); };
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

console.log('perft (node counts of every legal line: any move-generation bug changes these)');
const PERFT = [
  ['start position', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', [20, 400, 8902, 197281].concat(full ? [4865609] : [])],
  ['Kiwipete (castling, pins, en passant)', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', [48, 2039, 97862].concat(full ? [4085603] : [])],
  ['position 3 (en passant, discovered checks)', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', [14, 191, 2812, 43238, 674624]],
  ['position 4 (promotions, castling through check)', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', [6, 264, 9467, 422333]],
  ['position 5 (promotion + check)', 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', [44, 1486, 62379]],
  ['position 6 (middlegame)', 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', [46, 2079, 89890]],
];
for (const [name, fen, counts] of PERFT) t('perft ' + name, () => { const e = createChessEngine(); e.setFen(fen); counts.forEach((n, i) => eq(e.perft(i + 1), n, 'depth ' + (i + 1))); eq(e.getFen(), fen, 'position restored after perft'); });

console.log('notation and state');
t('FEN round trip', () => { for (const [, fen] of PERFT) { const e = createChessEngine(); e.setFen(fen); eq(e.getFen(), fen); } });
t('SAN: pawn, piece, capture, castle, promotion, check, mate, disambiguation', () => {
  const e = createChessEngine(); const san = (u) => { const m = e.parseMove(u); const s = e.sanOf(m); e.make(m); return s; };
  eq(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'e1g1', 'f6e4'].map(san), ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'O-O', 'Nxe4']);
  const f = createChessEngine(); f.setFen('4k3/P7/8/8/8/8/8/R3K2R w KQ - 0 1'); eq(f.sanOf(f.parseMove('a7a8q')), 'a8=Q+'); eq(f.sanOf(f.parseMove('a1a4')), 'Ra4'); eq(f.sanOf(f.parseMove('h1h8')), 'Rh8+');
  const g = createChessEngine(); g.setFen('R6R/8/8/8/8/4k3/8/K7 w - - 0 1'); eq(g.sanOf(g.parseMove('a8d8')), 'Rad8');
  const m = createChessEngine(); m.setFen('rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2'); eq(m.sanOf(m.parseMove('d8h4')), 'Qh4#');
});
t('checkmate, stalemate, insufficient material, fifty-move rule', () => {
  const e = createChessEngine();
  e.setFen('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3'); let s = e.status(); eq([s.over, s.result, s.reason], [true, '0-1', 'checkmate']);
  e.setFen('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'); s = e.status(); eq([s.over, s.result, s.reason], [true, '1/2-1/2', 'stalemate']);
  e.setFen('8/8/8/4k3/8/8/3KN3/8 w - - 0 1'); s = e.status(); eq(s.reason, 'insufficient material');
  e.setFen('8/8/8/4k3/8/8/3KR3/8 w - - 100 80'); s = e.status(); eq(s.reason, 'fifty-move rule');
});
t('threefold repetition', () => { const e = createChessEngine(); ok(e.loadMoves(['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8'])); eq(e.status().reason, 'threefold repetition'); });
t('en passant and castling rights are respected', () => {
  const e = createChessEngine(); e.setFen('rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 3'); ok(e.moves().some((m) => m.uci === 'd4e3' && m.ep));
  e.setFen('r3k2r/8/8/8/8/8/8/R3K2R w Kq - 0 1'); const u = e.moves().map((m) => m.uci); ok(u.includes('e1g1') && !u.includes('e1c1'));
  e.setFen('r3k2r/8/8/8/8/5r2/8/R3K2R w KQkq - 0 1'); { const u2 = e.moves().map((m) => m.uci); ok(!u2.includes('e1g1') && u2.includes('e1c1'), 'cannot castle through an attacked square (f1) but queenside is fine'); e.setFen('r3k2r/8/8/8/8/4r3/8/R3K2R w KQkq - 0 1'); ok(!e.moves().some((m) => m.castle), 'cannot castle out of check'); }
});

console.log('search');
const find = (fen, depth) => { const e = createChessEngine(); e.setFen(fen); const r = e.think({ depth: depth || 6, time: 8000 }); return { r, e }; };
const PUZZLES = [
  ['back-rank mate in 1', '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', 1, 'a1a8'],
  ['scholar mate in 1', 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', 1, 'h5f7'],
  ['fool mate in 1 (black)', 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2', 1, 'd8h4'],
  ['mate in 2: Ra6!', 'kbK5/pp6/1P6/8/8/8/8/R7 w - - 0 1', 2, 'a1a6'],
];
for (const [name, fen, n, best] of PUZZLES) t('finds ' + name, () => { const { r } = find(fen); ok(r.mate === n, 'mate ' + r.mate + ' score ' + r.score + ' move ' + r.move); if (best) eq(r.move, best); });
t('takes a free queen; plays a legal opening move', () => {
  eq(find('4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1', 5).r.move, 'e4d5');
  const e = createChessEngine(); const r = e.think({ depth: 5, time: 6000 }); ok(r.move && e.parseMove(r.move), 'legal opening move ' + r.move);
});
t('search leaves the position untouched', () => { const e = createChessEngine(); const f0 = e.getFen(); e.think({ depth: 4 }); eq(e.getFen(), f0); });
t('speed report (information only)', () => { const e = createChessEngine(); const t0 = performance.now(); const r = e.think({ depth: 6, time: 4000 }); console.log('       depth ' + r.depth + ', ' + r.nodes + ' nodes, ' + Math.round(r.nodes / (performance.now() - t0)) + ' knodes/s from the start position'); });

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
