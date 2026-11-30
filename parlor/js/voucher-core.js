/* PARLOR - voucher-core.js : the pure logic behind cash-out vouchers (no DOM, runs in the page and under node).
 * A voucher is a collectible ticket printed when you cash out of a game. Play credits only: a voucher has no cash value.
 *   { id, serial 'PRL-4821-7730-19', game, kind: 'credits' | 'score', value, headline, lines: [short rows], issued: ISO, redeemed, seed, floor? }
 * Blackjack and Slots print CREDIT vouchers (the balance leaves the table and can be redeemed back into the bank exactly once);
 * Chess, Checkers, Poker and Solitaire print SCORE vouchers (collectibles only). This file holds: seeded serials, a real Code 128 barcode encoder
 * (plus a decoder used by the tests), a QR-like decoration, rarity tiers, validation, tolerant storage parsing, the redeem-once store, and the
 * per-game summary builders. voucher.js draws it all. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { const P = (root.Parlor = root.Parlor || {}); P.voucher = Object.assign(P.voucher || {}, api); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const KEY = 'parlor.v2.vouchers', CAP = 200, MAXV = 1e9, MAX_RAW = 1500000, MAX_LINES = 8, MAX_LINE = 60, MAX_HEAD = 80;
  const GAMES = {
    blackjack: { name: 'Blackjack', kind: 'credits', label: 'PLAY CREDITS', short: 'BLACKJACK' },
    slots: { name: 'Slots', kind: 'credits', label: 'PLAY CREDITS', short: 'SLOTS' },
    poker: { name: 'Poker', kind: 'score', label: 'TOURNAMENT CHIPS', short: 'POKER' },
    chess: { name: 'Chess', kind: 'score', label: 'POINTS', short: 'CHESS' },
    checkers: { name: 'Checkers', kind: 'score', label: 'POINTS', short: 'CHECKERS' },
    solitaire: { name: 'Solitaire', kind: 'score', label: 'SCORE', short: 'SOLITAIRE' },
  };
  const GAME_IDS = Object.keys(GAMES);
  const TIERS = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Dragon'];
  // value thresholds for Silver, Gold, Platinum, Dragon (Bronze below the first); a voucher can also carry an achievement floor
  const THRESH = { credits: [5000, 15000, 50000, 250000], poker: [1000, 2000, 3500, 5500], chess: [150, 300, 500, 800], checkers: [150, 300, 500, 800], solitaire: [100, 250, 450, 700] };

  const fmt = (n) => { n = Math.round(+n); return (isFinite(n) ? n : 0).toLocaleString('en-US'); };
  const signed = (n) => { n = Math.round(+n); if (!isFinite(n)) n = 0; return (n > 0 ? '+' : n < 0 ? '-' : '') + Math.abs(n).toLocaleString('en-US'); };
  const num = (x, d) => { x = +x; return isFinite(x) ? x : (d || 0); };
  const int = (x) => Math.max(0, Math.floor(num(x)));
  const clock = (sec) => { sec = int(sec); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s).padStart(2, '0'); };
  const clip = (s, n) => { s = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '.' : s; };

  /* ------------------------------------------------------------ seeded randomness and serials */
  function hash32(s) { let h = 0x811c9dc5; s = String(s); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }
  function mulberry(a) { return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const pad = (n, w) => String(n).padStart(w, '0');
  const check97 = (a, b) => (a * 10000 + b) % 97;
  /** 'PRL-AAAA-BBBB-CC': two 4-digit groups drawn from the seed and a 2-digit check (mod 97 of the first eight digits) */
  function makeSerial(seed) { const r = mulberry((seed >>> 0) ^ 0x5eed1234), a = Math.floor(r() * 10000), b = Math.floor(r() * 10000); return 'PRL-' + pad(a, 4) + '-' + pad(b, 4) + '-' + pad(check97(a, b), 2); }
  function checkSerial(s) { const m = /^PRL-(\d{4})-(\d{4})-(\d{2})$/.exec(String(s)); return !!m && check97(+m[1], +m[2]) === +m[3]; }

  /* ------------------------------------------------------------ Code 128 (subset B) */
  // widths of bar, space, bar, space, bar, space (11 modules per symbol), values 0..105; 106 is the 13-module stop pattern
  const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112').split(' ');
  const START_B = 104, STOP = 106;
  const runs = (pat) => { const out = []; for (let i = 0; i < pat.length; i++) { const w = +pat[i]; for (let k = 0; k < w; k++) out.push(i % 2 === 0 ? 1 : 0); } return out; };
  /** the symbol values (start, data, checksum, stop) and the bar/space modules (1 = bar) for text in Code 128 B; throws for characters outside ASCII 32..126 */
  function code128(text) {
    text = String(text); const vals = [START_B]; let sum = START_B;
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); if (c < 32 || c > 126) throw new Error('Code 128 B cannot encode character code ' + c); const v = c - 32; vals.push(v); sum += v * (i + 1); }
    const checksum = sum % 103; vals.push(checksum, STOP);
    const modules = []; vals.forEach((v) => runs(C128[v]).forEach((m) => modules.push(m)));
    return { values: vals, checksum, modules, width: modules.length };
  }
  /** reads modules back into text; returns { ok, text, error } (used to prove the encoder round-trips) */
  function decode128(modules) {
    let a = 0, b = modules.length; while (a < b && !modules[a]) a++; while (b > a && !modules[b - 1]) b--; const m = modules.slice(a, b);
    const widths = []; let cur = m[0], n = 0; for (const x of m) { if (x === cur) n++; else { widths.push(n); cur = x; n = 1; } } widths.push(n);
    if (widths.length < 6 * 3 + 7 || (widths.length - 7) % 6) return { ok: false, error: 'bad run count' };
    if (widths.slice(widths.length - 7).join('') !== C128[STOP]) return { ok: false, error: 'no stop pattern' };
    const sym = []; for (let i = 0; i < (widths.length - 7) / 6; i++) sym.push(widths.slice(i * 6, i * 6 + 6).join(''));
    const vals = sym.map((s) => C128.indexOf(s)); if (vals.some((v) => v < 0 || v > 105)) return { ok: false, error: 'unknown symbol' };
    if (vals[0] !== START_B) return { ok: false, error: 'not Code 128 B' };
    let sum = vals[0]; for (let i = 1; i < vals.length - 1; i++) sum += vals[i] * i; if (sum % 103 !== vals[vals.length - 1]) return { ok: false, error: 'checksum mismatch' };
    return { ok: true, text: vals.slice(1, -1).map((v) => String.fromCharCode(v + 32)).join('') };
  }

  /* ------------------------------------------------------------ a QR-like block pattern (decoration only: not a scannable QR code) */
  function qrLike(serial, n) {
    n = n || 21; const r = mulberry(hash32(serial) ^ 0x9e3779b9), g = []; for (let y = 0; y < n; y++) { g.push([]); for (let x = 0; x < n; x++) g[y].push(r() < 0.5); }
    const finder = (ox, oy) => { for (let y = -1; y <= 7; y++) for (let x = -1; x <= 7; x++) { const X = ox + x, Y = oy + y; if (X < 0 || Y < 0 || X >= n || Y >= n) continue; const edge = x === -1 || y === -1 || x === 7 || y === 7, ring = x === 0 || y === 0 || x === 6 || y === 6, core = x >= 2 && x <= 4 && y >= 2 && y <= 4; g[Y][X] = !edge && (ring || core); } };
    finder(0, 0); finder(n - 7, 0); finder(0, n - 7);
    for (let i = 8; i < n - 8; i++) { g[6][i] = i % 2 === 0; g[i][6] = i % 2 === 0; }
    return g;
  }

  /* ------------------------------------------------------------ rarity */
  const kindOf = (game) => (GAMES[game] ? GAMES[game].kind : 'score');
  const threshOf = (game) => THRESH[kindOf(game) === 'credits' ? 'credits' : game] || THRESH.chess;
  /** 0 Bronze .. 4 Dragon: by value for the game, raised to the voucher's achievement floor if it has one */
  function tier(v) { const th = threshOf(v.game); let t = 0; for (const x of th) if (v.value >= x) t++; return Math.max(t, Math.min(4, Math.max(0, int(v.floor)))); }
  const tierName = (v) => TIERS[tier(v)];

  /* ------------------------------------------------------------ validation and creation */
  /** checks the input of a new voucher; returns { ok, errors, clean } where clean has trimmed text and a rounded value */
  function validate(input) {
    const errors = []; const i = input && typeof input === 'object' ? input : {}; if (!input || typeof input !== 'object') errors.push('input must be an object');
    const g = GAMES[i.game]; if (!g) errors.push('unknown game'); const kind = i.kind;
    if (kind !== 'credits' && kind !== 'score') errors.push('kind must be credits or score'); else if (g && g.kind !== kind) errors.push(g.name + ' prints ' + g.kind + ' vouchers');
    let value = i.value;
    if (typeof value !== 'number' || !isFinite(value)) { errors.push('value must be a finite number'); value = 0; }
    else { value = Math.round(value); if (value < 0) errors.push('value cannot be negative'); if (value > MAXV) errors.push('value is too large'); if (kind === 'credits' && value < 1) errors.push('a credit voucher needs at least 1 credit'); }
    if (typeof i.headline !== 'string' || !clip(i.headline, MAX_HEAD)) errors.push('headline is required');
    if (!Array.isArray(i.lines)) errors.push('lines must be an array'); else if (i.lines.length > MAX_LINES) errors.push('at most ' + MAX_LINES + ' lines');
    const floor = i.floor === undefined ? 0 : Math.round(+i.floor); if (!(floor >= 0 && floor <= 4)) errors.push('floor must be 0 to 4');
    const clean = { game: i.game, kind, value, headline: clip(i.headline, MAX_HEAD), lines: (Array.isArray(i.lines) ? i.lines : []).slice(0, MAX_LINES).map((l) => clip(l, MAX_LINE)).filter(Boolean), floor: floor > 0 ? floor : 0 };
    return { ok: !errors.length, errors, clean };
  }
  /** builds a voucher record. opts: { now (ms), seed (uint32), random () } - serial, id and issued are deterministic for a given now and seed */
  function create(input, opts) {
    opts = opts || {}; const v = validate(input); if (!v.ok) throw new Error('invalid voucher: ' + v.errors.join('; '));
    const now = opts.now === undefined ? Date.now() : opts.now, rand = opts.random || Math.random, seed = (opts.seed === undefined ? Math.floor(rand() * 4294967296) : opts.seed) >>> 0;
    const out = { id: 'v' + Math.floor(now).toString(36) + seed.toString(36), serial: makeSerial(seed), game: v.clean.game, kind: v.clean.kind, value: v.clean.value, headline: v.clean.headline, lines: v.clean.lines, issued: new Date(now).toISOString(), redeemed: false, seed };
    if (v.clean.floor) out.floor = v.clean.floor; return out;
  }

  /* ------------------------------------------------------------ storage: tolerant parse, serialize, cap */
  /** reads whatever is in storage: null, corrupt or oversized text gives an empty box; a bare array (older format) or { v, items } is accepted;
   * entries that fail validation are dropped; missing optional fields are filled in; duplicates by id are dropped. Newest first. */
  function parse(raw, opts) {
    const now = (opts && opts.now) === undefined ? Date.now() : opts.now, res = { items: [], dropped: 0, status: 'ok' };
    if (raw === null || raw === undefined || raw === '') { res.status = 'empty'; return res; }
    if (typeof raw !== 'string' || raw.length > MAX_RAW) { res.status = 'ignored'; return res; }
    let data; try { data = JSON.parse(raw); } catch (e) { res.status = 'corrupt'; return res; }
    const arr = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray(data.items) ? data.items : null; if (!arr) { res.status = 'corrupt'; return res; }
    const seen = new Set();
    for (const x of arr) {
      if (!x || typeof x !== 'object') { res.dropped++; continue; }
      const kind = x.kind === undefined && GAMES[x.game] ? GAMES[x.game].kind : x.kind;
      const v = validate({ game: x.game, kind, value: typeof x.value === 'string' && /^\d+$/.test(x.value) ? +x.value : x.value, headline: x.headline, lines: Array.isArray(x.lines) ? x.lines : [], floor: x.floor });
      if (!v.ok) { res.dropped++; continue; }
      const t = Date.parse(x.issued), issued = isFinite(t) ? new Date(t).toISOString() : new Date(now).toISOString();
      const serial = typeof x.serial === 'string' && checkSerial(x.serial) ? x.serial : null, seed = Number.isInteger(x.seed) && x.seed >= 0 && x.seed <= 4294967295 ? x.seed : hash32(serial || x.id || JSON.stringify(x));
      const out = { id: typeof x.id === 'string' && /^[\w-]{3,40}$/.test(x.id) ? x.id : 'v' + (isFinite(t) ? t : now).toString(36) + seed.toString(36), serial: serial || makeSerial(seed), game: v.clean.game, kind: v.clean.kind, value: v.clean.value, headline: v.clean.headline, lines: v.clean.lines, issued, redeemed: x.redeemed === true, seed };
      if (v.clean.floor) out.floor = v.clean.floor; if (typeof x.claim === 'string') out.claim = x.claim.slice(0, 40); if (typeof x.redeemedAt === 'string' && isFinite(Date.parse(x.redeemedAt))) out.redeemedAt = x.redeemedAt;
      if (out.kind === 'score') { out.redeemed = false; delete out.claim; delete out.redeemedAt; }
      if (seen.has(out.id)) { res.dropped++; continue; } seen.add(out.id); res.items.push(out);
    }
    res.items.sort((a, b) => Date.parse(b.issued) - Date.parse(a.issued));
    return res;
  }
  const serialize = (items) => JSON.stringify({ v: 1, items });
  /** makes room for one more: drops the oldest redeemed voucher, else the oldest score voucher; never an unredeemed credit voucher. Returns false if it cannot. */
  function evict(items, cap) {
    cap = cap || CAP;
    while (items.length > cap) {
      let at = -1; for (let i = items.length - 1; i >= 0 && at < 0; i--) if (items[i].redeemed) at = i;
      for (let i = items.length - 1; i >= 0 && at < 0; i--) if (items[i].kind === 'score') at = i;
      if (at < 0) return false; items.splice(at, 1);
    }
    return true;
  }
  function totals(items) {
    const games = {}, tiers = [0, 0, 0, 0, 0]; let credits = 0, best = null;
    for (const v of items) { games[v.game] = (games[v.game] || 0) + 1; if (v.kind === 'credits') credits += v.value; tiers[tier(v)]++; if (!best || tier(v) > tier(best) || (tier(v) === tier(best) && v.value > best.value)) best = v; }
    return { count: items.length, credits, best, games, gamesCollected: Object.keys(games).length, gamesTotal: GAME_IDS.length, tiers };
  }

  /** the voucher box over any Storage-like object { getItem, setItem }. Every operation re-reads storage first, so two tabs never act on stale data. */
  function createStore(storage, o) {
    o = o || {}; const key = o.key || KEY, cap = o.cap || CAP, now = o.now || (() => Date.now()), rand = o.random || Math.random;
    const read = () => { let raw; try { raw = storage.getItem(key); } catch (e) { return { items: [], dropped: 0, status: 'unavailable' }; } return parse(raw, { now: now() }); };
    const write = (items) => { try { storage.setItem(key, serialize(items)); return true; } catch (e) { return false; } };
    return {
      key, read, load: () => read().items,
      /** validates, creates and saves a voucher; confirms it by reading it back. { ok, voucher } or { ok: false, reason: 'invalid' | 'full' | 'storage', errors } */
      issue(input, opts) {
        const v = validate(input); if (!v.ok) return { ok: false, reason: 'invalid', errors: v.errors };
        const r = read(); if (r.status === 'unavailable') return { ok: false, reason: 'storage' };
        let rec, tries = 0; const o2 = Object.assign({ now: now(), random: rand }, opts || {}); do { rec = create(input, o2); o2.seed = (rec.seed + 7919 * (tries + 1)) >>> 0; } while (r.items.some((x) => x.id === rec.id || x.serial === rec.serial) && ++tries < 20);
        const items = [rec].concat(r.items); if (!evict(items, cap)) return { ok: false, reason: 'full' };
        if (!write(items)) return { ok: false, reason: 'storage' };
        if (!read().items.some((x) => x.id === rec.id)) return { ok: false, reason: 'storage' };
        return { ok: true, voucher: rec };
      },
      /** marks a credit voucher redeemed exactly once. Re-reads storage, writes a claim token and reads it back; { ok, voucher } or { ok: false, reason } */
      redeem(id) {
        const r = read(); if (r.status === 'unavailable') return { ok: false, reason: 'storage' };
        const v = r.items.find((x) => x.id === id); if (!v) return { ok: false, reason: 'missing' }; if (v.kind !== 'credits') return { ok: false, reason: 'not-redeemable' }; if (v.redeemed) return { ok: false, reason: 'already-redeemed' };
        const token = 'c' + Math.floor(rand() * 4294967296).toString(36) + Math.floor(now()).toString(36); v.redeemed = true; v.claim = token; v.redeemedAt = new Date(now()).toISOString();
        if (!write(r.items)) return { ok: false, reason: 'storage' };
        const back = read().items.find((x) => x.id === id); if (!back || back.claim !== token) return { ok: false, reason: 'lost-race' };
        return { ok: true, voucher: back };
      },
      remove(id) { const r = read(); if (r.status === 'unavailable') return false; const n = r.items.filter((x) => x.id !== id); if (n.length === r.items.length) return false; return write(n); },
      clear() { return write([]); },
      exportJSON() { const items = read().items; return JSON.stringify({ app: 'parlor', note: 'Play credits only. No cash value.', exported: new Date(now()).toISOString(), count: items.length, vouchers: items }, null, 2); },
    };
  }

  /* ------------------------------------------------------------ summary builders (one per game) */
  const fail = (error) => ({ ok: false, error });
  const finish = (game, data) => { const input = Object.assign({ game }, data), v = validate(input); if (!v.ok) return fail(v.errors.join('; ')); return { ok: true, input }; };
  const creditFloor = (big) => (big >= 100000 ? 3 : big >= 10000 ? 2 : big >= 2500 ? 1 : 0);
  const SUMMARY = {
    blackjack(d) {
      const value = Math.floor(num(d.balance)); if (value < 1) return fail('Nothing to cash out: your balance is 0.');
      return finish('blackjack', { kind: 'credits', value, headline: 'Cashed out ' + fmt(value) + ' credits', floor: creditFloor(num(d.big)), lines: ['Rounds played: ' + int(d.rounds), 'Hands won: ' + int(d.wins), 'Net result: ' + signed(num(d.net)), 'Biggest win: ' + fmt(int(d.big))] });
    },
    slots(d) {
      const value = Math.floor(num(d.balance)); if (value < 1) return fail('Nothing to cash out: your balance is 0.');
      const net = num(d.won) - num(d.wagered);
      return finish('slots', { kind: 'credits', value, headline: 'Cashed out ' + fmt(value) + ' credits', floor: creditFloor(num(d.best)), lines: ['Spins played: ' + int(d.spins), 'Total wagered: ' + fmt(int(d.wagered)), 'Net result: ' + signed(net), 'Biggest win: ' + fmt(int(d.best))] });
    },
    poker(d) {
      const chips = int(d.chips), won = !!d.won, out = !!d.out && !won;
      return finish('poker', { kind: 'score', value: chips, floor: won ? 4 : 0, headline: won ? 'Tournament won' : out ? 'Eliminated in hand ' + int(d.hands) : 'Cashed out with ' + fmt(chips) + ' chips', lines: ['Tournament chips: ' + fmt(chips), 'Hands played: ' + int(d.hands), 'Best hand: ' + (clip(d.best, 24) || 'none shown'), 'Result: ' + (won ? 'Last player standing' : out ? 'Eliminated' : 'Cashed out')] });
    },
    chess(d) { return board('chess', d); },
    checkers(d) { return board('checkers', d); },
    solitaire(d) {
      const score = int(d.score), won = !!d.won, f = Math.min(52, int(d.found));
      return finish('solitaire', { kind: 'score', value: score, floor: won ? 3 : 0, headline: won ? 'Game won!' : 'Cashed out', lines: ['Score: ' + fmt(score), 'Moves: ' + int(d.moves), 'Time: ' + clock(d.seconds), 'Foundation cards: ' + f + ' of 52', 'Deal: #' + int(d.seed) + (+d.draw === 3 ? ' (draw 3)' : ' (draw 1)')] });
    },
  };
  /** chess and checkers: points depend on the result and the engine level (win 200-800, draw 100-300, otherwise 20-100) */
  function board(game, d) {
    const levels = Math.max(1, int(d.levels)), lv = Math.min(levels - 1, int(d.level)), frac = levels > 1 ? lv / (levels - 1) : 0;
    const res = ['win', 'draw', 'loss', 'resigned', 'cashed'].includes(d.result) ? d.result : 'cashed';
    const value = res === 'win' ? 200 + Math.round(600 * frac) : res === 'draw' ? 100 + Math.round(200 * frac) : 20 + Math.round(80 * frac);
    const heads = { win: 'Victory', draw: 'Drawn game', loss: 'Defeat', resigned: 'Resigned', cashed: 'Cashed out mid-game' }, plies = int(d.plies);
    const reason = clip(d.reason, 34);
    return finish(game, { kind: 'score', value, headline: heads[res], lines: ['Result: ' + ({ win: 'Win', draw: 'Draw', loss: 'Loss', resigned: 'Resigned', cashed: 'Cashed out' }[res]) + (reason ? ' (' + reason + ')' : ''), 'Moves: ' + Math.ceil(plies / 2), 'Engine: ' + (clip(d.levelName, 16) || 'level ' + (lv + 1)) + ' (level ' + (lv + 1) + ' of ' + levels + ')', 'Time: ' + clock(d.seconds), 'You played: ' + (clip(d.color, 10) || 'unknown')] });
  }
  /** { ok, input } ready for store.issue, or { ok: false, error } (for example a zero balance) */
  function summarize(game, data) { const f = SUMMARY[game]; if (!f) return fail('unknown game'); try { return f(data || {}); } catch (e) { return fail(String(e.message || e)); } }

  return { KEY, CAP, MAXV, GAMES, GAME_IDS, TIERS, THRESH, fmt, signed, clock, clip, hash32, mulberry, makeSerial, checkSerial, code128, decode128, C128, qrLike, tier, tierName, validate, create, parse, serialize, evict, totals, createStore, summarize };
});
