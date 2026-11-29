/* PARLOR - cards.js : decks, seeded shuffling and hand-drawn SVG playing cards (faces and backs), shared by Blackjack, Poker and Solitaire.
 * A card is { r: 1..13 (1 = Ace), s: 0..3 (spade, heart, diamond, club) }. Pure helpers work under node (tests); svg()/el() need a DOM only for el().
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Parlor = root.Parlor || {}; root.Parlor.cards = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const RANK = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const SUIT_NAME = ['spades', 'hearts', 'diamonds', 'clubs'];
  const SUIT_CH = ['♠', '♥', '♦', '♣'];
  const isRed = (c) => c.s === 1 || c.s === 2;
  const id = (c) => RANK[c.r] + 'shdc'[c.s];
  const name = (c) => (c.r === 1 ? 'Ace' : c.r === 11 ? 'Jack' : c.r === 12 ? 'Queen' : c.r === 13 ? 'King' : String(c.r)) + ' of ' + SUIT_NAME[c.s];

  function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const rand = () => { try { const a = new Uint32Array(1); (globalThis.crypto || window.crypto).getRandomValues(a); return a[0] / 4294967296; } catch (e) { return Math.random(); } };
  function newDeck(decks) { const d = []; for (let k = 0; k < (decks || 1); k++) for (let s = 0; s < 4; s++) for (let r = 1; r <= 13; r++) d.push({ r, s }); return d; }
  /** Fisher-Yates; rng defaults to the browser's cryptographic generator (so a deal cannot be predicted) */
  function shuffle(d, rng) { const f = rng || rand; for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(f() * (i + 1)); const t = d[i]; d[i] = d[j]; d[j] = t; } return d; }

  /* ---------------------------------------------------------------- artwork */
  const SUIT_SVG = [
    '<path d="M50 5C50 5 91 38 91 60C91 74 80 82 68 82C61 82 55 79 52 74C53 84 57 90 67 95L33 95C43 90 47 84 48 74C45 79 39 82 32 82C20 82 9 74 9 60C9 38 50 5 50 5Z"/>',
    '<path d="M50 90C20 64 6 48 6 32C6 17 18 8 30 8C40 8 47 14 50 23C53 14 60 8 70 8C82 8 94 17 94 32C94 48 80 64 50 90Z"/>',
    '<path d="M50 4C62 22 78 36 92 50C78 64 62 78 50 96C38 78 22 64 8 50C22 36 38 22 50 4Z"/>',
    '<g><circle cx="50" cy="29" r="21"/><circle cx="27" cy="58" r="21"/><circle cx="73" cy="58" r="21"/><path d="M50 50L50 68C50 82 44 89 35 95L65 95C56 89 50 82 50 68Z"/></g>',
  ];
  const INK = ['#161a24', '#c81e2f', '#c81e2f', '#161a24'];
  const suit = (s, x, y, size, flip) => `<g transform="translate(${x - size / 2},${y - size / 2}) scale(${size / 100})${flip ? ' rotate(180 50 50)' : ''}" fill="${INK[s]}">${SUIT_SVG[s]}</g>`;
  const PIPS = {
    1: [[70, 100]], 2: [[70, 46], [70, 154, 1]], 3: [[70, 46], [70, 100], [70, 154, 1]],
    4: [[44, 46], [96, 46], [44, 154, 1], [96, 154, 1]], 5: [[44, 46], [96, 46], [70, 100], [44, 154, 1], [96, 154, 1]],
    6: [[44, 46], [96, 46], [44, 100], [96, 100], [44, 154, 1], [96, 154, 1]], 7: [[44, 46], [96, 46], [70, 73], [44, 100], [96, 100], [44, 154, 1], [96, 154, 1]],
    8: [[44, 46], [96, 46], [70, 73], [44, 100], [96, 100], [70, 127, 1], [44, 154, 1], [96, 154, 1]],
    9: [[44, 46], [96, 46], [44, 82], [96, 82], [70, 100], [44, 118, 1], [96, 118, 1], [44, 154, 1], [96, 154, 1]],
    10: [[44, 46], [96, 46], [70, 64], [44, 82], [96, 82], [44, 118, 1], [96, 118, 1], [70, 136, 1], [44, 154, 1], [96, 154, 1]],
  };
  const cache = new Map();
  /** SVG markup (viewBox 140x200) for a card, or the back when c is falsy */
  function svg(c) {
    const k = c ? id(c) : 'back'; if (cache.has(k)) return cache.get(k);
    let b;
    if (!c) b = back(); else {
      const ink = INK[c.s], rk = RANK[c.r], small = rk === '10' ? 15 : 19;
      const corner = (flip) => `<g ${flip ? 'transform="rotate(180 70 100)"' : ''}><text x="${rk === '10' ? 8 : 12}" y="27" font-size="${small}" font-weight="700" fill="${ink}" font-family="Georgia,'Times New Roman',serif">${rk}</text>${suit(c.s, 19, 44, 16)}</g>`;
      let mid;
      if (c.r >= 11) {
        mid = `<rect x="29" y="30" width="82" height="140" rx="6" fill="url(#fc${c.s})" stroke="${ink}" stroke-opacity=".5" stroke-width="1.5"/>
          <rect x="35" y="36" width="70" height="128" rx="4" fill="none" stroke="${ink}" stroke-opacity=".28"/>
          <text x="70" y="119" text-anchor="middle" font-size="64" font-weight="700" fill="${ink}" font-family="Georgia,'Times New Roman',serif">${rk}</text>
          ${suit(c.s, 70, 62, 26)}${suit(c.s, 70, 138, 26, 1)}`;
      } else if (c.r === 1) mid = suit(c.s, 70, 100, 74);
      else mid = PIPS[c.r].map(([x, y, f]) => suit(c.s, x, y, 30, f)).join('');
      b = `<defs><linearGradient id="fc${c.s}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff8e6"/><stop offset="1" stop-color="${c.s === 1 || c.s === 2 ? '#fde4e4' : '#e4e9f5'}"/></linearGradient>
        <linearGradient id="cf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#f1efe8"/></linearGradient></defs>
        <rect x="1" y="1" width="138" height="198" rx="12" fill="url(#cf)" stroke="#b9b5a8" stroke-width="1.5"/>${corner(0)}${corner(1)}${mid}`;
    }
    const s = `<svg viewBox="0 0 140 200" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${c ? name(c) : 'Card back'}" preserveAspectRatio="xMidYMid meet">${b}</svg>`;
    cache.set(k, s); return s;
  }
  function back() {
    return `<defs><pattern id="bk" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="14" height="14" fill="#7a1230"/><path d="M0 7H14M7 0V14" stroke="#e7b86a" stroke-opacity=".5" stroke-width="1"/><circle cx="7" cy="7" r="2" fill="#e7b86a" fill-opacity=".55"/></pattern>
      <radialGradient id="bg2" cx=".5" cy=".5" r=".6"><stop offset="0" stop-color="#ffd98a"/><stop offset="1" stop-color="#b8802c"/></radialGradient></defs>
      <rect x="1" y="1" width="138" height="198" rx="12" fill="#fff" stroke="#b9b5a8" stroke-width="1.5"/>
      <rect x="8" y="8" width="124" height="184" rx="8" fill="url(#bk)" stroke="#e7b86a" stroke-width="2"/>
      <rect x="15" y="15" width="110" height="170" rx="5" fill="none" stroke="#e7b86a" stroke-opacity=".8"/>
      <circle cx="70" cy="100" r="27" fill="#5a0c24" stroke="url(#bg2)" stroke-width="3"/>
      <path d="M70 76L84 100L70 124L56 100Z" fill="url(#bg2)"/><circle cx="70" cy="100" r="5" fill="#5a0c24"/>`;
  }
  /** a DOM element with both faces, flippable with the .down class */
  function el(c, down) {
    const d = document.createElement('div'); d.className = 'pc' + (down ? ' down' : ''); d.dataset.id = c ? id(c) : '';
    d.innerHTML = `<div class="pc-in"><div class="pc-f">${svg(c)}</div><div class="pc-b">${svg(null)}</div></div>`; return d;
  }
  return { RANK, SUIT_CH, SUIT_NAME, isRed, id, name, newDeck, shuffle, mulberry, svg, el };
});
