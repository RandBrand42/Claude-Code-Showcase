// Tests for the 2D/3D look layer: the card backs, the per-game themes and the 3D chess piece renderer.
//   node parlor/tests/look.test.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..');
let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log(' FAIL ' + msg); } };

/* ---------- card backs ---------- */
const cards = require(path.join(root, 'js/cards.js'));
const ids = Object.keys(cards.BACKS);
ok(ids.length >= 8, 'at least eight card backs (' + ids.length + ')');
const seen = new Map();
for (const id of ids) {
  const svg = cards.backSvg(id), defined = [...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]), used = [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]);
  ok(svg.startsWith('<svg') && svg.endsWith('</svg>') && /viewBox="0 0 140 200"/.test(svg), id + ': a complete 140x200 SVG');
  ok(used.every((u) => defined.includes(u)), id + ': every url(#...) reference is defined inside the same back (' + used.filter((u) => !defined.includes(u)).join(',') + ')');
  ok(new Set(defined).size === defined.length, id + ': no duplicate ids inside the back');
  for (const d of defined) { ok(!seen.has(d), id + ': id "' + d + '" is not shared with ' + seen.get(d)); seen.set(d, id); }
  const opens = (svg.match(/<(?!\/|!)[a-zA-Z]+/g) || []).length, selfs = (svg.match(/\/>/g) || []).length, closes = (svg.match(/<\//g) || []).length;
  ok(opens === selfs + closes, id + ': balanced tags (' + opens + ' opened, ' + (selfs + closes) + ' closed)');
  ok(!/NaN|undefined/.test(svg), id + ': no NaN/undefined in the markup');
}
cards.setBack('dragon'); ok(cards.backId === 'dragon' && cards.svg(null).includes("bkdf"), 'setBack switches the back used by cards');
cards.setBack('nope'); ok(cards.backId === 'crimson', 'an unknown back falls back to the default');

/* ---------- themes ---------- */
globalThis.window = globalThis; globalThis.Parlor = { cards, sfx: { packs: { classic: {} }, setPack() {} } };
require(path.join(root, 'js/look.js'));
const L = globalThis.Parlor.look, css = fs.readdirSync(path.join(root, 'css')).map((f) => fs.readFileSync(path.join(root, 'css', f), 'utf8')).join('\n');
for (const g of ['chess', 'checkers', 'blackjack', 'poker', 'solitaire', 'slots']) {
  const ts = L.THEMES[g]; ok(Array.isArray(ts) && ts.length >= 3, g + ': at least three themes');
  ok(new Set(ts.map((t) => t.id)).size === ts.length, g + ': theme ids are unique');
  ok(ts[0].id === 'classic' || g === 'slots', g + ': the first theme is the classic look');
  for (const t of ts) {
    ok(t.name && t.sw && t.sw.length === 2, g + '/' + t.id + ': has a name and two swatch colours');
    for (const k of Object.keys(t.vars)) { ok(/^--[a-z0-9]+$/.test(k) && css.includes('var(' + k), g + '/' + t.id + ': ' + k + ' is read by the stylesheets'); ok(/^#[0-9a-fA-F]{6}$/.test(t.vars[k]), g + '/' + t.id + ': ' + k + ' is a hex colour'); }
    if (['blackjack', 'poker', 'solitaire'].includes(g)) ok(cards.BACKS[t.back], g + '/' + t.id + ': its card back exists');
    if (g === 'chess') ok(['wood', 'marble', 'glass', 'royal'].includes(t.mat), g + '/' + t.id + ': has a piece material');
  }
}
ok(L.mode === '3d', 'the 3D look is the default');

/* ---------- 3D chess pieces ---------- */
const P3 = require(path.join(root, 'js/pieces3d.js')), R = P3.createPieceRenderer(), W = 132, H = 178;
const stat = (px) => { let solid = 0, top = H, bottom = 0, lum = 0; const cols = new Array(W).fill(0);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4, a = px[o + 3]; if (a > 128) { solid++; if (y < top) top = y; if (y > bottom) bottom = y; lum += (px[o] + px[o + 1] + px[o + 2]) / 3; cols[x]++; } }
  return { solid, top, bottom, lum: solid ? lum / solid : 0, cols }; };
const mirror = (px) => { let both = 0, either = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const a = px[(y * W + x) * 4 + 3] > 128, b = px[(y * W + (W - 1 - x)) * 4 + 3] > 128; if (a && b) both++; if (a || b) either++; } return either ? both / either : 0; };
const t0 = performance.now(), sprites = {};
for (const mat of ['wood', 'marble', 'glass', 'royal']) for (let c = 0; c < 2; c++) for (let p = 1; p <= 6; p++) sprites[mat + c + p] = R.render(p, c, mat, W, H);
const ms = performance.now() - t0; console.log(' rendered 48 sprites in ' + Math.round(ms) + ' ms');
for (const mat of ['wood', 'marble', 'glass', 'royal']) for (let c = 0; c < 2; c++) for (let p = 1; p <= 6; p++) {
  const s = stat(sprites[mat + c + p]), frac = s.solid / (W * H), tag = mat + '/' + (c ? 'black' : 'white') + '/' + 'PNBRQK'[p - 1];
  ok(frac > 0.06 && frac < 0.5, tag + ': fills a sensible part of the sprite (' + (frac * 100).toFixed(1) + '%)');
  ok(s.bottom > H * 0.8 && s.bottom < H - 2, tag + ': stands on the base line and is not clipped at the bottom');
  ok(s.top > 2, tag + ': is not clipped at the top');
}
const h = (mat, p) => stat(sprites[mat + '0' + p]); const height = (p) => h('wood', p).bottom - h('wood', p).top;
ok(height(1) < height(2) && height(1) < height(3) && height(1) < height(4), 'the pawn is the shortest piece');
ok(height(6) > height(5) && height(5) > height(3) && height(3) > height(4), 'heights run king > queen > bishop > rook');
ok(height(6) === Math.max(...[1, 2, 3, 4, 5, 6].map(height)), 'the king is the tallest piece');
for (const p of [1, 4, 5, 6]) ok(mirror(sprites['wood0' + p]) > 0.96, 'turned piece ' + 'PNBRQK'[p - 1] + ' is left-right symmetric (' + mirror(sprites['wood0' + p]).toFixed(3) + ')');
ok(mirror(sprites['wood02']) < 0.9, 'the knight is not symmetric: it faces sideways (' + mirror(sprites['wood02']).toFixed(3) + ')');
for (const mat of ['wood', 'marble']) for (let p = 1; p <= 6; p++) ok(stat(sprites[mat + '0' + p]).lum > stat(sprites[mat + '1' + p]).lum + 25, mat + '/' + 'PNBRQK'[p - 1] + ': the white piece is clearly lighter than the black one');
const again = R.render(5, 1, 'marble', W, H); ok(Buffer.compare(Buffer.from(again), Buffer.from(sprites['marble15'])) === 0, 'rendering is deterministic');
ok(ms < 12000, 'all 48 sprites render within 12 s (' + Math.round(ms) + ' ms)');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
