// Unit tests for the quality tiers (js/tiers.js): the phone clamp must not silently regress, and desktop must stay exactly as it was.
// Run:  node atmos/tests/tiers.test.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const T = require(path.join(here, '..', 'js', 'tiers.js'));

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').join('\n       ')); } };
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'expected equal') + '\n  got:      ' + JSON.stringify(a) + '\n  expected: ' + JSON.stringify(b)); };

console.log('phone clamp');
t('no lens ghosts under 700 px, at any quality', () => { for (const W of [320, 375, 390, 430, 699]) for (const q of [0.35, 0.6, 0.61, 1]) ok(T.pick(W, q, false).ghosts === 0, W + ' @' + q); });
t('700 px and up keeps the full lens flare', () => { for (const W of [700, 768, 1024, 1440, 2560]) eq(T.pick(W, 1, false).ghosts, 5); });
t('the breakpoint is the layout\'s own 700 px', () => { eq(T.PHONE_W, 700); ok(T.pick(699, 1, false).phone && !T.pick(700, 1, false).phone); });
t('glitter on phones is under half of desktop, at both quality levels', () => { for (const q of [0.4, 1]) ok(T.pick(375, q, false).glitter * 2 < T.pick(1440, q, false).glitter, 'q ' + q); });
t('glitter never rises with lower quality', () => { for (const W of [375, 1440]) ok(T.pick(W, 0.4, false).glitter < T.pick(W, 1, false).glitter); });
t('every phone particle multiplier is a real reduction', () => { const p = T.pick(375, 1, false); for (const k of ['motes', 'leaves', 'rain', 'snow']) ok(p[k] > 0 && p[k] < 1, k + ' = ' + p[k]); });
t('phone canvas resolution is capped below desktop', () => { ok(T.pick(375, 1, false).maxScale < T.pick(1440, 1, false).maxScale); eq(T.scale(375, 812, 3, 1), 1.25); eq(T.scale(375, 812, 1, 1), 1); });

console.log('desktop is unchanged');
t('desktop glitter is the original 70 / 36 and every multiplier is 1', () => {
  eq(T.pick(1440, 1, false), { phone: false, glitter: 70, ghosts: 5, motes: 1, leaves: 1, rain: 1, snow: 1, maxScale: 1.5 });
  eq(T.pick(1440, 0.5, false).glitter, 36); eq(T.pick(1440, 0.6, false).glitter, 36, 'threshold is strictly above 0.6'); eq(T.pick(1440, 0.61, false).glitter, 70);
});
t('desktop resolution scale matches the old formula (min of dpr, 1.5 and the pixel budget; x0.8 when quality is low)', () => {
  const old = (W, H, dpr, q) => Math.max(0.6, Math.min(dpr || 1, 1.5, Math.sqrt(3.2e6 / (W * H))) * (q < 0.6 ? 0.8 : 1));
  for (const [W, H, d, q] of [[1440, 900, 1, 1], [1440, 900, 2, 1], [2560, 1440, 2, 0.4], [1920, 1080, 1.25, 0.7], [1024, 768, 3, 1], [800, 600, 2, 0.5]]) eq(T.scale(W, H, d, q), old(W, H, d, q), [W, H, d, q].join('x'));
});

console.log('reduced motion and caching');
t('reduced motion does not enlarge any tier', () => { for (const W of [375, 1440]) ok(T.pick(W, 1, true).glitter <= T.pick(W, 1, false).glitter); });
t('tiers are frozen and shared, so a frame allocates nothing', () => { const a = T.pick(375, 1, false); ok(a === T.pick(380, 0.9, false)); ok(Object.isFrozen(a)); });

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
