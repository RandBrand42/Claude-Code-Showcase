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
    const k = c ? id(c) : 'back:' + backId; if (cache.has(k)) return cache.get(k);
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
  /* ---------------------------------------------------------------- card backs (selectable; each draws into a 140x200 box) */
  const FRAME = (id, edge) => '<rect x="1" y="1" width="138" height="198" rx="12" fill="#fff" stroke="#b9b5a8" stroke-width="1.5"/><rect x="7" y="7" width="126" height="186" rx="8" fill="url(#' + id + 'g)" stroke="' + edge + '" stroke-width="2"/><rect x="14" y="14" width="112" height="172" rx="5" fill="none" stroke="' + edge + '" stroke-opacity=".7"/>';
  const grad = (id, c1, c2, rad) => '<' + (rad ? 'radialGradient cx=".5" cy=".45" r=".75"' : 'linearGradient x1="0" y1="0" x2="0" y2="1"') + ' id="' + id + 'g"><stop offset="0" stop-color="' + c1 + '"/><stop offset="1" stop-color="' + c2 + '"/></' + (rad ? 'radialGradient' : 'linearGradient') + '>';
  const BACKS = {
    crimson: { name: 'Royal Crimson', draw: () => '<defs><pattern id="bkc" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="14" height="14" fill="#7a1230"/><path d="M0 7H14M7 0V14" stroke="#e7b86a" stroke-opacity=".5" stroke-width="1"/><circle cx="7" cy="7" r="2" fill="#e7b86a" fill-opacity=".55"/></pattern><radialGradient id="bkcg" cx=".5" cy=".5" r=".6"><stop offset="0" stop-color="#ffd98a"/><stop offset="1" stop-color="#b8802c"/></radialGradient></defs><rect x="1" y="1" width="138" height="198" rx="12" fill="#fff" stroke="#b9b5a8" stroke-width="1.5"/><rect x="8" y="8" width="124" height="184" rx="8" fill="url(#bkc)" stroke="#e7b86a" stroke-width="2"/><rect x="15" y="15" width="110" height="170" rx="5" fill="none" stroke="#e7b86a" stroke-opacity=".8"/><circle cx="70" cy="100" r="27" fill="#5a0c24" stroke="url(#bkcg)" stroke-width="3"/><path d="M70 76L84 100L70 124L56 100Z" fill="url(#bkcg)"/><circle cx="70" cy="100" r="5" fill="#5a0c24"/>' },
    dragon: { name: 'Fire Dragon', draw: () => '<defs>' + grad('bkd', '#3a0508', '#0d0102', 1) + '<radialGradient id="bkdf" cx=".5" cy=".9" r=".9"><stop offset="0" stop-color="#fff3a0"/><stop offset=".35" stop-color="#ffae2a"/><stop offset=".7" stop-color="#e2380f"/><stop offset="1" stop-color="#6a0a05"/></radialGradient><linearGradient id="bkdh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd15c"/><stop offset="1" stop-color="#b8610f"/></linearGradient></defs>' + FRAME('bkd', '#ffb43a') +
      '<g fill="url(#bkdf)"><path d="M70 176C34 168 22 132 36 108C38 124 46 128 50 120C42 98 54 78 62 62C64 78 72 82 76 74C70 54 80 40 92 30C92 46 104 56 106 78C112 66 118 76 112 96C122 108 118 132 104 148C108 138 100 134 96 140C98 156 84 170 70 176Z" opacity=".9"/></g>' +
      '<g fill="#1a0305" stroke="url(#bkdh)" stroke-width="2.4" stroke-linejoin="round"><path d="M70 150C52 150 40 134 42 116C44 100 52 92 56 82C60 90 66 92 70 90C74 92 80 90 84 82C88 92 96 100 98 116C100 134 88 150 70 150Z"/></g>' +
      '<g fill="none" stroke="url(#bkdh)" stroke-width="3" stroke-linecap="round"><path d="M52 90C44 78 40 66 44 54M88 90C96 78 100 66 96 54"/><path d="M46 124C34 126 26 132 22 142M94 124C106 126 114 132 118 142"/></g>' +
      '<g fill="#ffd15c"><path d="M49 112L64 118L60 124L47 120ZM91 112L76 118L80 124L93 120Z"/></g><g fill="#fff6c2"><circle cx="56" cy="118" r="1.6"/><circle cx="84" cy="118" r="1.6"/></g>' +
      '<g fill="#ffae2a"><ellipse cx="62" cy="138" rx="2.6" ry="4"/><ellipse cx="78" cy="138" rx="2.6" ry="4"/></g><path d="M58 146Q70 154 82 146" fill="none" stroke="#ffd15c" stroke-width="2" stroke-linecap="round"/>' +
      '<g fill="#ffd15c" opacity=".9"><circle cx="26" cy="30" r="2"/><circle cx="114" cy="34" r="2"/><circle cx="24" cy="170" r="2"/><circle cx="116" cy="166" r="2"/></g>' },
    sapphire: { name: 'Midnight Sapphire', draw: () => '<defs>' + grad('bks', '#1b3f86', '#081733', 1) + '<pattern id="bksp" width="16" height="16" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0H16M0 0V16" stroke="#cfd8ee" stroke-opacity=".28" stroke-width="1"/></pattern></defs>' + FRAME('bks', '#cfd8ee') + '<rect x="14" y="14" width="112" height="172" rx="5" fill="url(#bksp)"/><circle cx="70" cy="100" r="30" fill="#0a1a3d" stroke="#cfd8ee" stroke-width="2.5"/><path d="M70 66L76 94L104 100L76 106L70 134L64 106L36 100L64 94Z" fill="#cfd8ee"/><path d="M70 78L74 96L92 100L74 104L70 122L66 104L48 100L66 96Z" fill="#2c5fc4"/><circle cx="70" cy="100" r="4" fill="#fff"/>' },
    emerald: { name: 'Emerald Deco', draw: () => '<defs>' + grad('bke', '#0f6b4c', '#04251b', 1) + '<pattern id="bkep" width="24" height="12" patternUnits="userSpaceOnUse"><path d="M0 12A12 12 0 0 1 24 12M-12 12A12 12 0 0 1 12 12M12 12A12 12 0 0 1 36 12" fill="none" stroke="#e8c15a" stroke-opacity=".5" stroke-width="1"/></pattern></defs>' + FRAME('bke', '#e8c15a') + '<rect x="14" y="14" width="112" height="172" rx="5" fill="url(#bkep)"/><g fill="#03281d" stroke="#e8c15a" stroke-width="2"><path d="M70 56L102 100L70 144L38 100Z"/><path d="M70 72L90 100L70 128L50 100Z" fill="none"/></g><g fill="#e8c15a"><path d="M70 84L78 100L70 116L62 100Z"/><circle cx="70" cy="50" r="3"/><circle cx="70" cy="150" r="3"/></g>' },
    neon: { name: 'Neon Grid', draw: () => '<defs>' + grad('bkn', '#1d0b45', '#080318', 0) + '<linearGradient id="bkns" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe14d"/><stop offset="1" stop-color="#ff2fa0"/></linearGradient><clipPath id="bknc"><rect x="15" y="15" width="110" height="170" rx="4"/></clipPath></defs>' + FRAME('bkn', '#35e6ff') + '<g clip-path="url(#bknc)"><circle cx="70" cy="92" r="30" fill="url(#bkns)"/><rect x="15" y="100" width="110" height="86" fill="#0b0420"/><g stroke="#ff2fa0" stroke-width="1" opacity=".9"><path d="M15 112H125M15 124H125M15 140H125M15 160H125"/><path d="M70 100V186M50 100L24 186M30 100L-10 186M90 100L116 186M110 100L150 186"/></g><g stroke="#0b0420" stroke-width="3"><path d="M40 78H100M44 88H96M50 98H90"/></g></g>' },
    cosmos: { name: 'Cosmos', draw: () => '<defs>' + grad('bkm', '#3a1a78', '#050414', 1) + '<radialGradient id="bkmp" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#ffd7a8"/><stop offset=".6" stop-color="#d96a8f"/><stop offset="1" stop-color="#4a1d78"/></radialGradient></defs>' + FRAME('bkm', '#b9a8ff') + '<g fill="#fff">' + [[28, 30, 1.2], [104, 40, 1], [40, 160, 1.4], [112, 150, 1], [88, 24, 0.8], [26, 110, 1], [118, 100, 1.2], [60, 46, 0.8], [78, 168, 0.9], [34, 70, 0.8], [100, 70, 0.8]].map(([x, y, r]) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '"/>').join('') + '</g><g fill="none" stroke="#b9a8ff" stroke-opacity=".5"><ellipse cx="70" cy="100" rx="52" ry="18" transform="rotate(-24 70 100)"/><ellipse cx="70" cy="100" rx="40" ry="42"/></g><circle cx="70" cy="100" r="22" fill="url(#bkmp)"/><ellipse cx="70" cy="100" rx="40" ry="11" transform="rotate(-24 70 100)" fill="none" stroke="#ffe3c0" stroke-opacity=".85" stroke-width="2.5" stroke-dasharray="46 80" stroke-dashoffset="-60"/>' },
    lantern: { name: 'Lantern Gold', draw: () => '<defs>' + grad('bkl', '#f6d77a', '#b8801c', 0) + '<pattern id="bklp" width="28" height="34" patternUnits="userSpaceOnUse"><rect x="8" y="7" width="12" height="3" fill="#7a1017"/><ellipse cx="14" cy="17" rx="8" ry="8.5" fill="#c4141c" stroke="#7a1017"/><rect x="8" y="24" width="12" height="3" fill="#7a1017"/><path d="M14 27V33" stroke="#7a1017" stroke-width="1.5"/></pattern></defs>' + FRAME('bkl', '#7a1017') + '<rect x="14" y="14" width="112" height="172" rx="5" fill="url(#bklp)"/><circle cx="70" cy="100" r="24" fill="#7a1017" stroke="#ffe9a0" stroke-width="3"/><circle cx="70" cy="100" r="15" fill="#ffd15c" stroke="#7a1017" stroke-width="1.5"/><path d="M70 90V110M60 100H80" stroke="#7a1017" stroke-width="3" stroke-linecap="round"/>' },
    ink: { name: 'Minimal Ink', draw: () => '<defs><pattern id="bki" width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="5" cy="5" r="1.1" fill="#161a24"/></pattern></defs><rect x="1" y="1" width="138" height="198" rx="12" fill="#f6f3ea" stroke="#b9b5a8" stroke-width="1.5"/><rect x="9" y="9" width="122" height="182" rx="7" fill="url(#bki)" stroke="#161a24" stroke-width="2"/><rect x="18" y="18" width="104" height="164" rx="4" fill="#f6f3ea" stroke="#161a24" stroke-width="1"/><g fill="none" stroke="#161a24" stroke-width="1.4"><circle cx="70" cy="100" r="34"/><circle cx="70" cy="100" r="24"/><circle cx="70" cy="100" r="14"/></g><path d="M70 66V134M36 100H104" stroke="#161a24" stroke-width="1.4"/><circle cx="70" cy="100" r="5" fill="#161a24"/>' },
  };
  let backId = 'crimson';
  const back = () => (BACKS[backId] || BACKS.crimson).draw();
  const backSvg = (bid) => '<svg viewBox="0 0 140 200" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="' + BACKS[bid].name + ' card back">' + BACKS[bid].draw() + '</svg>';
  /** choose the back used by every card; refreshes any back already in the document */
  function setBack(bid) { if (!BACKS[bid]) bid = 'crimson'; backId = bid; if (typeof document !== 'undefined') Array.from(document.querySelectorAll('.pc-b')).forEach((n) => { n.innerHTML = svg(null); }); }
  /** a DOM element with both faces, flippable with the .down class */
  function el(c, down) {
    const d = document.createElement('div'); d.className = 'pc' + (down ? ' down' : ''); d.dataset.id = c ? id(c) : '';
    d.innerHTML = `<div class="pc-in"><div class="pc-f">${svg(c)}</div><div class="pc-b">${svg(null)}</div></div>`; return d;
  }
  return { RANK, SUIT_CH, SUIT_NAME, isRed, id, name, newDeck, shuffle, mulberry, svg, el, BACKS, backSvg, setBack, get backId() { return backId; } };
});
