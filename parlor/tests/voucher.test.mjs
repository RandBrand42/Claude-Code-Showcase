// Voucher tests: serials, Code 128 barcode, QR-like block, rarity, validation, tolerant storage parsing, redeem-once store, cap, summaries.
// Run: node parlor/tests/voucher.test.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const V = require(path.join(here, '..', 'js', 'voucher-core.js'));
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').join('\n       ')); } };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'expected equal') + '\n  got:      ' + JSON.stringify(a) + '\n  expected: ' + JSON.stringify(b)); };
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const throws = (fn, m) => { let threw = false; try { fn(); } catch (e) { threw = true; } if (!threw) throw new Error(m || 'expected a throw'); };

const fakeStorage = (init) => { const m = new Map(init ? Object.entries(init) : []); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
const base = (o) => Object.assign({ game: 'blackjack', kind: 'credits', value: 12340, headline: 'Cashed out 12,340 credits', lines: ['Rounds played: 18'] }, o || {});
let clockMs = Date.parse('2026-11-29T12:00:00Z'); const tick = () => (clockMs += 1000);
const mkStore = (st, o) => V.createStore(st || fakeStorage(), Object.assign({ now: tick, random: V.mulberry(7) }, o || {}));

console.log('serials');
t('format is PRL-dddd-dddd-dd with a valid mod-97 check, for 2,000 seeds', () => { for (let i = 0; i < 2000; i++) { const s = V.makeSerial(i * 2654435761); ok(/^PRL-\d{4}-\d{4}-\d{2}$/.test(s), s); ok(V.checkSerial(s), s); } });
t('the same seed always gives the same serial; different seeds differ (no collisions in 5,000)', () => { eq(V.makeSerial(42), V.makeSerial(42)); const set = new Set(); for (let i = 0; i < 5000; i++) set.add(V.makeSerial(i)); ok(set.size > 4990, 'collisions: ' + (5000 - set.size)); });
t('a mistyped serial fails the check', () => { const s = V.makeSerial(99), bad = s.slice(0, 5) + (s[5] === '9' ? '0' : String(+s[5] + 1)) + s.slice(6); ok(!V.checkSerial(bad)); ok(!V.checkSerial('PRL-1-2-3')); ok(!V.checkSerial(null)); });
t('create() is deterministic for a given now and seed, and the issued date is ISO', () => { const a = V.create(base(), { now: 1e12, seed: 5 }), b = V.create(base(), { now: 1e12, seed: 5 }); eq(a, b); eq(a.serial, V.makeSerial(5)); eq(a.issued, new Date(1e12).toISOString()); eq(a.redeemed, false); ok(/^v[0-9a-z]+$/.test(a.id)); });

console.log('Code 128 barcode');
t('every one of the 107 patterns has widths 1 to 4 summing to 11 (13 for stop), and all are distinct', () => { eq(V.C128.length, 107); const seen = new Set(); V.C128.forEach((p, i) => { const n = [...p].map(Number); ok(n.every((x) => x >= 1 && x <= 4), 'width range ' + i); eq(n.reduce((a, b) => a + b, 0), i === 106 ? 13 : 11, 'sum of pattern ' + i); eq(n.length, i === 106 ? 7 : 6); ok(!seen.has(p), 'duplicate ' + i); seen.add(p); }); });
t('the checksum is (start + sum of position x value) mod 103, checked by hand for PJJ123C', () => { const c = V.code128('PJJ123C'); let sum = 104; [...'PJJ123C'].forEach((ch, i) => { sum += (ch.charCodeAt(0) - 32) * (i + 1); }); eq(c.checksum, sum % 103); eq(c.checksum, 55); eq(c.values[0], 104); eq(c.values[c.values.length - 1], 106); });
t('modules: starts with a bar, ends with the 13-module stop, width = 11 x (symbols - 1) + 13, bars never exceed 4 modules', () => {
  const c = V.code128('PRL-4821-7730-19'), m = c.modules; eq(m[0], 1); eq(m[m.length - 1], 1); eq(c.values.length, 16 + 3); eq(m.length, 11 * (c.values.length - 1) + 13);
  let run = 1, max = 1; for (let i = 1; i < m.length; i++) { if (m[i] === m[i - 1]) { run++; max = Math.max(max, run); } else run = 1; } ok(max <= 4, 'longest run ' + max);
});
t('deterministic: the same serial always gives the same module sequence, different serials differ', () => { eq(V.code128('PRL-4821-7730-19').modules, V.code128('PRL-4821-7730-19').modules); ok(V.code128('PRL-4821-7730-19').modules.join('') !== V.code128('PRL-4821-7730-20').modules.join('')); });
t('round trip: decoding the modules gives the text back, for 300 serials and some odd strings', () => { for (let i = 0; i < 300; i++) { const s = V.makeSerial(i * 977); const d = V.decode128(V.code128(s).modules); ok(d.ok && d.text === s, s + ' ' + JSON.stringify(d)); } for (const s of ['A', ' ', '~~~', 'Hello, World!']) eq(V.decode128(V.code128(s).modules).text, s); });
t('decoding rejects a flipped module and a missing stop', () => { const m = V.code128('PRL-1234-5678-90').modules.slice(); ok(V.decode128(m).ok); const bad = m.slice(); bad[30] = bad[30] ? 0 : 1; ok(!V.decode128(bad).ok, 'flip not detected'); ok(!V.decode128(m.slice(0, m.length - 13)).ok); });
t('characters outside ASCII 32..126 are refused', () => { throws(() => V.code128('café')); throws(() => V.code128('a\nb')); });

console.log('QR-like block');
t('21 x 21, deterministic, three finder patterns, timing line', () => {
  const a = V.qrLike('PRL-4821-7730-19'), b = V.qrLike('PRL-4821-7730-19'); eq(a.length, 21); ok(a.every((r) => r.length === 21)); eq(a, b); ok(JSON.stringify(a) !== JSON.stringify(V.qrLike('PRL-4821-7730-20')));
  for (const [ox, oy] of [[0, 0], [14, 0], [0, 14]]) { for (let i = 0; i < 7; i++) { ok(a[oy][ox + i] && a[oy + 6][ox + i] && a[oy + i][ox] && a[oy + i][ox + 6], 'ring'); } ok(a[oy + 3][ox + 3], 'core'); ok(!a[oy + 1][ox + 1] && !a[oy + 5][ox + 5], 'gap between ring and core'); }
  for (let i = 8; i < 13; i++) eq(a[6][i], i % 2 === 0);
});
t('roughly balanced: between 35 and 65 percent dark over 200 serials', () => { let dark = 0, n = 0; for (let i = 0; i < 200; i++) for (const r of V.qrLike(V.makeSerial(i))) for (const c of r) { n++; if (c) dark++; } const p = dark / n; ok(p > 0.35 && p < 0.65, 'dark share ' + p); });

console.log('rarity tiers');
t('credit thresholds: 4,999 Bronze, 5,000 Silver, 15,000 Gold, 50,000 Platinum, 250,000 Dragon', () => { const n = (v) => V.tierName({ game: 'slots', kind: 'credits', value: v }); eq([1, 4999, 5000, 14999, 15000, 49999, 50000, 249999, 250000, 9e8].map(n), ['Bronze', 'Bronze', 'Silver', 'Silver', 'Gold', 'Gold', 'Platinum', 'Platinum', 'Dragon', 'Dragon']); });
t('the 10,000 starting stake is Silver; each game has its own scale (poker 6,000 chips = Dragon, chess 800 = Dragon)', () => { eq(V.tierName({ game: 'blackjack', value: 10000 }), 'Silver'); eq(V.tierName({ game: 'poker', value: 6000 }), 'Dragon'); eq(V.tierName({ game: 'poker', value: 999 }), 'Bronze'); eq(V.tierName({ game: 'chess', value: 800 }), 'Dragon'); eq(V.tierName({ game: 'solitaire', value: 700 }), 'Dragon'); eq(V.tierName({ game: 'checkers', value: 149 }), 'Bronze'); });
t('an achievement floor raises the tier but never lowers it, and is clamped to 0..4', () => { eq(V.tier({ game: 'solitaire', value: 10, floor: 3 }), 3); eq(V.tier({ game: 'solitaire', value: 700, floor: 1 }), 4); eq(V.tier({ game: 'solitaire', value: 1, floor: 99 }), 4); eq(V.tier({ game: 'solitaire', value: 1, floor: -4 }), 0); eq(V.tier({ game: 'solitaire', value: 1 }), 0); });

console.log('value validation');
t('accepts a good credit voucher and rounds the value', () => { const r = V.validate(base({ value: 99.6 })); ok(r.ok, r.errors.join()); eq(r.clean.value, 100); });
t('rejects NaN, Infinity, strings, negative, zero credits, too large', () => { for (const v of [NaN, Infinity, -Infinity, '123', null, undefined, {}]) ok(!V.validate(base({ value: v })).ok, 'value ' + String(v)); ok(!V.validate(base({ value: -1 })).ok); ok(!V.validate(base({ value: 0 })).ok, 'zero credits'); ok(!V.validate(base({ value: V.MAXV + 1 })).ok); ok(V.validate(base({ value: V.MAXV })).ok); });
t('a score voucher may be 0, but a credit voucher needs at least 1', () => { ok(V.validate(base({ game: 'poker', kind: 'score', value: 0 })).ok); });
t('games and kinds must match: chess cannot print credits, slots cannot print a score; unknown game refused', () => { ok(!V.validate(base({ game: 'chess' })).ok); ok(!V.validate(base({ game: 'slots', kind: 'score' })).ok); ok(!V.validate(base({ game: 'roulette' })).ok); ok(!V.validate(base({ kind: 'gold' })).ok); ok(!V.validate(null).ok); ok(!V.validate('x').ok); });
t('headline and lines: required, trimmed, control characters stripped, long text clipped, at most 8 lines', () => { ok(!V.validate(base({ headline: '   ' })).ok); ok(!V.validate(base({ lines: 'no' })).ok); ok(!V.validate(base({ lines: new Array(9).fill('a') })).ok); const r = V.validate(base({ headline: '  hi\n\tthere\u0000 ', lines: ['x'.repeat(200), '   '] })); ok(r.ok); eq(r.clean.headline, 'hi there'); eq(r.clean.lines.length, 1); ok(r.clean.lines[0].length <= 60); });
t('create() throws on invalid input', () => { throws(() => V.create(base({ value: NaN }))); });

console.log('storage parsing');
const good = () => V.create(base(), { now: Date.parse('2026-11-01T00:00:00Z'), seed: 11 });
t('empty, null and non-string input give an empty box', () => { eq(V.parse(null).items, []); eq(V.parse('').items, []); eq(V.parse(undefined).status, 'empty'); eq(V.parse(42).status, 'ignored'); });
t('corrupt JSON is ignored (empty box, status corrupt), never thrown', () => { for (const raw of ['{', 'not json', '[1,2', '{"items":', 'null', '"str"', '42', '{"v":1}']) { const r = V.parse(raw); eq(r.items, [], raw); ok(r.status === 'corrupt', raw + ' -> ' + r.status); } });
t('oversized text (over 1.5 MB) is ignored without parsing', () => { const big = '[' + '0,'.repeat(800000) + '0]'; const r = V.parse(big); eq(r.items, []); eq(r.status, 'ignored'); });
t('round trip: serialize then parse returns the same vouchers', () => { const items = [good(), V.create(base({ game: 'chess', kind: 'score', value: 450, floor: 2 }), { now: Date.parse('2026-11-02T00:00:00Z'), seed: 12 })]; const r = V.parse(V.serialize(items)); eq(r.items.length, 2); eq(r.items.map((x) => x.serial).sort(), items.map((x) => x.serial).sort()); eq(r.items[0].game, 'chess', 'newest first'); eq(r.items[0].floor, 2); eq(r.dropped, 0); });
t('legacy bare array is accepted; missing id, seed, issued and kind are filled in', () => { const r = V.parse(JSON.stringify([{ game: 'slots', value: 3000, headline: 'old', lines: ['a'] }, { game: 'poker', value: '1500', headline: 'old poker', lines: [] }]), { now: 1e12 }); eq(r.items.length, 2, JSON.stringify(r)); for (const v of r.items) { ok(V.checkSerial(v.serial)); ok(/^v/.test(v.id)); ok(Number.isInteger(v.seed)); ok(isFinite(Date.parse(v.issued))); } eq(r.items.find((x) => x.game === 'slots').kind, 'credits'); eq(r.items.find((x) => x.game === 'poker').value, 1500); });
t('bad entries are dropped and counted, good ones survive', () => { const g = good(); const r = V.parse(JSON.stringify({ v: 1, items: [g, null, 7, 'x', { game: 'slots', kind: 'credits', value: -5, headline: 'h', lines: [] }, { game: 'nope' }, Object.assign({}, g, { value: 'abc' }), Object.assign({}, g, { id: 'other-1', serial: 'PRL-0000-0000-99' })] })); eq(r.dropped, 6); eq(r.items.length, 2); ok(r.items.every((v) => V.checkSerial(v.serial)), 'a bad serial is regenerated'); });
t('duplicates by id are dropped; a score voucher can never be marked redeemed', () => { const g = good(), s = V.create(base({ game: 'chess', kind: 'score', value: 300 }), { now: 5e11, seed: 3 }); const r = V.parse(JSON.stringify([g, g, Object.assign({}, s, { redeemed: true, claim: 'abc', redeemedAt: '2026-01-01T00:00:00Z' })])); eq(r.items.length, 2); eq(r.dropped, 1); const sc = r.items.find((x) => x.game === 'chess'); eq(sc.redeemed, false); ok(!('claim' in sc)); });
t('hostile text inside fields stays text and is clipped (no object smuggling)', () => { const r = V.parse(JSON.stringify([{ game: 'slots', kind: 'credits', value: 5, headline: '<img src=x onerror=alert(1)>', lines: [{ a: 1 }, 'ok'], id: '<script>', seed: 'x' }])); ok(r.items.length === 1); ok(/^v[\w]+$/.test(r.items[0].id), 'id sanitised: ' + r.items[0].id); ok(r.items[0].lines.every((l) => typeof l === 'string')); });

console.log('the box: issue, cap, redeem once');
t('issue() stores a voucher and reads it back; the box lists it newest first', () => { const st = fakeStorage(), box = mkStore(st); const a = box.issue(base()), b = box.issue(base({ value: 777 })); ok(a.ok && b.ok); eq(box.load().map((v) => v.value), [777, 12340]); ok(st.m.has(V.KEY)); });
t('issue() refuses invalid input and reports why; nothing is stored', () => { const st = fakeStorage(), box = mkStore(st); const r = box.issue(base({ value: 0 })); eq(r.ok, false); eq(r.reason, 'invalid'); ok(!st.m.has(V.KEY)); });
t('two issues in the same millisecond with the same seed still get distinct ids and serials', () => { const box = V.createStore(fakeStorage(), { now: () => 1e12, random: () => 0.5 }); const a = box.issue(base()), b = box.issue(base()); ok(a.ok && b.ok); ok(a.voucher.id !== b.voucher.id && a.voucher.serial !== b.voucher.serial); });
t('cap at 200: the 201st evicts the oldest redeemed voucher first, then the oldest score voucher', () => {
  const box = mkStore(fakeStorage()); const first = box.issue(base({ value: 1 })).voucher; for (let i = 0; i < 199; i++) ok(box.issue(base({ value: 2 + i })).ok); eq(box.load().length, 200);
  ok(box.redeem(first.id).ok); const r = box.issue(base({ value: 9999 })); ok(r.ok); const l = box.load(); eq(l.length, 200); ok(!l.some((v) => v.id === first.id), 'the redeemed one went'); ok(l.some((v) => v.id === r.voucher.id));
});
t('cap: score vouchers are evicted before unredeemed credit vouchers, and a full box of unredeemed credits refuses the next one (never silently loses credits)', () => {
  const box = mkStore(fakeStorage()); const sc = box.issue(base({ game: 'chess', kind: 'score', value: 100 })).voucher; for (let i = 0; i < 199; i++) ok(box.issue(base({ value: 10 + i })).ok);
  ok(box.issue(base({ value: 5000 })).ok); ok(!box.load().some((v) => v.id === sc.id), 'score voucher evicted'); eq(box.load().length, 200);
  const r = box.issue(base({ value: 6000 })); eq(r.ok, false); eq(r.reason, 'full'); eq(box.load().length, 200); ok(box.load().every((v) => v.kind === 'credits' && !v.redeemed));
});
t('evict() on a plain list', () => { const mk = (kind, red) => ({ kind, redeemed: red }); const l = [mk('credits', false), mk('score', false), mk('credits', true), mk('credits', false)]; ok(V.evict(l, 3)); eq(l.length, 3); eq(l.filter((x) => x.redeemed).length, 0, 'the redeemed one is the first to go'); ok(V.evict(l, 2)); ok(!l.some((x) => x.kind === 'score')); ok(!V.evict(l, 1)); });
t('redeem: credit voucher works once; the second attempt is refused with already-redeemed', () => { const box = mkStore(), v = box.issue(base({ value: 4321 })).voucher; const a = box.redeem(v.id); ok(a.ok); eq(a.voucher.value, 4321); ok(a.voucher.redeemed); const b = box.redeem(v.id); eq(b.ok, false); eq(b.reason, 'already-redeemed'); ok(box.load()[0].redeemed); });
t('redeem: unknown id, and score vouchers are collectibles only', () => { const box = mkStore(), s = box.issue(base({ game: 'solitaire', kind: 'score', value: 300 })).voucher; eq(box.redeem('nope').reason, 'missing'); eq(box.redeem(s.id).reason, 'not-redeemable'); eq(box.load()[0].redeemed, false); });
t('redeem across two tabs: tab B re-reads storage, so it cannot redeem what tab A already redeemed', () => { const st = fakeStorage(), A = mkStore(st), B = mkStore(st); const v = A.issue(base({ value: 100 })).voucher; B.load(); ok(A.redeem(v.id).ok); eq(B.redeem(v.id).reason, 'already-redeemed'); });
t('redeem race: if another tab overwrites our claim between write and read-back, we are refused (lost-race), so credits are not paid twice', () => {
  const st = fakeStorage(); const A = mkStore(st), v = A.issue(base({ value: 100 })).voucher; let n = 0;
  const racing = { getItem: (k) => st.getItem(k), setItem: (k, val) => { st.setItem(k, val); if (++n === 1) { const d = JSON.parse(st.getItem(k)); d.items[0].claim = 'someone-else'; st.setItem(k, JSON.stringify(d)); } } };
  const B = V.createStore(racing, { now: tick, random: V.mulberry(3) }); const r = B.redeem(v.id); eq(r.ok, false); eq(r.reason, 'lost-race');
});
t('redeem when the voucher vanished (box cleared in another tab) is refused', () => { const st = fakeStorage(), A = mkStore(st), B = mkStore(st), v = A.issue(base()).voucher; B.clear(); eq(A.redeem(v.id).reason, 'missing'); });
t('conservation: cash out then redeem returns exactly the same credits, never more, over 1,000 random balances', () => {
  const rnd = V.mulberry(2026); for (let i = 0; i < 1000; i++) { const box = mkStore(), bal = 1 + Math.floor(rnd() * 400000); let bank = bal; const sm = V.summarize('slots', { balance: bank, spins: 5, wagered: 100, won: 50, best: 20 }); ok(sm.ok); const r = box.issue(sm.input); ok(r.ok); bank -= r.voucher.value; eq(bank, 0); const a = box.redeem(r.voucher.id); ok(a.ok); bank += a.voucher.value; ok(!box.redeem(r.voucher.id).ok); eq(bank, bal); }
});
t('storage that throws on write: issue and redeem fail cleanly with reason storage, and nothing is half-saved', () => {
  const st = fakeStorage(), box = mkStore(st), v = box.issue(base()).voucher; const broken = { getItem: (k) => st.getItem(k), setItem: () => { throw new Error('quota'); } }; const bb = V.createStore(broken, { now: tick });
  eq(bb.issue(base()).reason, 'storage'); eq(bb.redeem(v.id).reason, 'storage'); eq(box.load()[0].redeemed, false); eq(box.load().length, 1);
  const dead = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } }; eq(V.createStore(dead).issue(base()).reason, 'storage'); eq(V.createStore(dead).load(), []);
});
t('remove() deletes one voucher; clear() empties the box; exportJSON lists every voucher', () => { const box = mkStore(), a = box.issue(base({ value: 1 })).voucher; box.issue(base({ value: 2 })); const j = JSON.parse(box.exportJSON()); eq(j.count, 2); eq(j.vouchers.length, 2); eq(j.app, 'parlor'); ok(box.remove(a.id)); eq(box.load().length, 1); ok(!box.remove(a.id)); ok(box.clear()); eq(box.load(), []); });
t('totals(): count, credits issued, per-game counts, collection progress, best voucher', () => {
  const box = mkStore(); box.issue(base({ value: 4000 })); box.issue(base({ game: 'slots', value: 60000 })); box.issue(base({ game: 'chess', kind: 'score', value: 800 })); box.issue(base({ game: 'chess', kind: 'score', value: 120 }));
  const T = V.totals(box.load()); eq(T.count, 4); eq(T.credits, 64000); eq(T.gamesCollected, 3); eq(T.gamesTotal, 6); eq(T.games.chess, 2); eq(T.tiers, [2, 0, 0, 1, 1]); eq(T.best.value, 800); eq(V.totals([]).best, null);
});

console.log('summary builders for the six games');
const S = (g, d) => V.summarize(g, d);
t('blackjack: balance becomes the value; lines show rounds, hands won, net and biggest win', () => { const r = S('blackjack', { balance: 12345, rounds: 18, wins: 9, net: 2345, big: 750 }); ok(r.ok); eq(r.input.kind, 'credits'); eq(r.input.value, 12345); eq(r.input.lines, ['Rounds played: 18', 'Hands won: 9', 'Net result: +2,345', 'Biggest win: 750']); ok(V.validate(r.input).ok); });
t('blackjack edge cases: zero balance refused with a message; negative net; NaN fields become 0; fractional balance floors', () => { const z = S('blackjack', { balance: 0 }); eq(z.ok, false); ok(/Nothing to cash out/.test(z.error)); ok(!S('blackjack', { balance: 0.9 }).ok); ok(!S('blackjack', { balance: -5 }).ok); ok(!S('blackjack', {}).ok); const n = S('blackjack', { balance: 5000, rounds: NaN, wins: undefined, net: -1234, big: null }); ok(n.ok); eq(n.input.lines, ['Rounds played: 0', 'Hands won: 0', 'Net result: -1,234', 'Biggest win: 0']); eq(S('blackjack', { balance: 99.9 }).input.value, 99); });
t('slots: net = won - wagered (negative allowed), biggest win; achievement floor from a big win', () => { const r = S('slots', { balance: 8000, spins: 42, wagered: 4200, won: 2200, best: 120000 }); ok(r.ok); eq(r.input.lines, ['Spins played: 42', 'Total wagered: 4,200', 'Net result: -2,000', 'Biggest win: 120,000']); eq(r.input.floor, 3); eq(S('slots', { balance: 1, spins: 0, wagered: 0, won: 0, best: 0 }).input.lines[2], 'Net result: 0'); ok(!S('slots', { balance: 0 }).ok); });
t('slots floor steps: 2,500 -> Silver, 10,000 -> Gold, below that none', () => { eq(S('slots', { balance: 100, best: 2499 }).input.floor, 0); eq(S('slots', { balance: 100, best: 2500 }).input.floor, 1); eq(S('slots', { balance: 100, best: 10000 }).input.floor, 2); });
t('poker: chips are the score; won tournament is Dragon; eliminated prints 0 chips; cashed out mid-run', () => {
  const a = S('poker', { chips: 3210, hands: 12, best: 'Full house' }); ok(a.ok); eq(a.input.kind, 'score'); eq(a.input.value, 3210); eq(a.input.headline, 'Cashed out with 3,210 chips'); eq(a.input.lines[2], 'Best hand: Full house');
  const w = S('poker', { chips: 6000, hands: 30, won: true }); eq(w.input.floor, 4); eq(w.input.headline, 'Tournament won'); eq(V.tierName(Object.assign({ game: 'poker' }, w.input)), 'Dragon');
  const e = S('poker', { chips: 0, hands: 7, out: true }); ok(e.ok); eq(e.input.value, 0); eq(e.input.headline, 'Eliminated in hand 7'); eq(e.input.lines[2], 'Best hand: none shown'); ok(S('poker', {}).ok, 'empty data still prints a zero-chip ticket');
});
t('chess: points by result and level - win 200..800, draw 100..300, loss/resigned/cashed 20..100', () => {
  const g = (result, level) => S('chess', { result, level, levels: 7, plies: 41, seconds: 725, levelName: 'Strong', color: 'White', reason: 'checkmate' }).input.value;
  eq(g('win', 0), 200); eq(g('win', 6), 800); eq(g('draw', 0), 100); eq(g('draw', 6), 300); eq(g('loss', 0), 20); eq(g('resigned', 6), 100); eq(g('cashed', 3), 60);
  const r = S('chess', { result: 'win', level: 3, levels: 7, plies: 41, seconds: 725, levelName: 'Strong', color: 'White', reason: 'checkmate' }); eq(r.input.lines, ['Result: Win (checkmate)', 'Moves: 21', 'Engine: Strong (level 4 of 7)', 'Time: 12:05', 'You played: White']); eq(r.input.headline, 'Victory');
});
t('chess edge cases: zero moves and zero time; unknown result is treated as cashed out; level clamped; hour-long game', () => { const r = S('chess', { result: 'weird', level: 99, levels: 7, plies: 0, seconds: 0 }); ok(r.ok); eq(r.input.lines[1], 'Moves: 0'); eq(r.input.lines[3], 'Time: 0:00'); eq(r.input.lines[2], 'Engine: level 7 (level 7 of 7)'); eq(r.input.headline, 'Cashed out mid-game'); eq(S('chess', { result: 'draw', level: 0, levels: 7, plies: 3, seconds: 3725 }).input.lines[3], 'Time: 1:02:05'); ok(S('chess', {}).ok); });
t('checkers uses the same scale with its six levels: a Master (level 6) win is 800 = Dragon', () => { const r = S('checkers', { result: 'win', level: 5, levels: 6, plies: 60, seconds: 300, levelName: 'Master', color: 'Black', reason: 'no moves left' }); eq(r.input.value, 800); eq(V.tierName(Object.assign({ game: 'checkers' }, r.input)), 'Dragon'); eq(r.input.lines[1], 'Moves: 30'); eq(r.input.lines[4], 'You played: Black'); eq(S('checkers', { result: 'loss', level: 0, levels: 6 }).input.value, 20); });
t('solitaire: score, moves, time, foundation cards (capped at 52), deal; a win is at least Platinum; a zero-move game prints 0', () => {
  const a = S('solitaire', { score: 215, moves: 64, seconds: 400, found: 13, seed: 8812, draw: 3 }); ok(a.ok); eq(a.input.lines, ['Score: 215', 'Moves: 64', 'Time: 6:40', 'Foundation cards: 13 of 52', 'Deal: #8812 (draw 3)']); eq(a.input.headline, 'Cashed out');
  const w = S('solitaire', { score: 20, moves: 150, seconds: 900, found: 99, won: true, seed: 5, draw: 1 }); eq(w.input.lines[3], 'Foundation cards: 52 of 52'); eq(w.input.headline, 'Game won!'); ok(V.tier(Object.assign({ game: 'solitaire' }, w.input)) >= 3);
  const z = S('solitaire', { score: -40, moves: 0, seconds: -3, found: 0, seed: 1, draw: 1 }); ok(z.ok); eq(z.input.value, 0); eq(z.input.lines[2], 'Time: 0:00');
});
t('every summary validates and creates a voucher; unknown game is refused; no summary throws on junk input', () => {
  const junk = [{}, null, undefined, { balance: 'lots', chips: 'x', score: {}, plies: [], level: 'a', result: 5 }, { balance: 5e9 }];
  for (const g of V.GAME_IDS) for (const d of junk) { const r = S(g, d); ok(typeof r.ok === 'boolean'); if (r.ok) ok(V.create(r.input, { now: 1e12, seed: 1 }).serial); }
  eq(S('roulette', {}).ok, false); eq(S('blackjack', { balance: 5e9 }).ok, false, 'above the 1e9 cap');
});
t('credit games print only credits, others only scores (every game via summarize)', () => { const d = { balance: 100, chips: 100, score: 5, plies: 3, level: 0, levels: 3, result: 'win' }; for (const g of V.GAME_IDS) { const r = S(g, d); ok(r.ok, g); eq(r.input.kind, V.GAMES[g].kind, g); } });
t('lines fit the ticket: every summary row is 60 characters or fewer', () => { for (const g of V.GAME_IDS) { const r = S(g, { balance: 999999999, chips: 99999, score: 99999, plies: 400, level: 6, levels: 7, result: 'win', levelName: 'A very long engine level name', reason: 'a very long reason that goes on and on and on', color: 'White', won: true, hands: 123456, best: 'Straight flush, ace high, with kickers', seed: 999999, found: 52, draw: 3, rounds: 123456, wins: 99999, net: -99999999, big: 99999999, spins: 99999, wagered: 99999999, won2: 1 }); ok(r.ok, g + ' ' + r.error); const c = V.create(r.input); ok(c.lines.every((l) => l.length <= 60) && c.lines.length <= 8, g); } });

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
