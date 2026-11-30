/* ATMOS - tiers.js : how much extra work the scenery layers may do, decided from the screen size and the adaptive quality value.
 *
 * Pure (no DOM), so it is unit-tested under node (tests/tiers.test.mjs). sky.js computes one tier per frame and hands it to scene.js through the shared
 * environment object; every number the layers used to hard-code now comes from here.
 *
 *   phone   screen narrower than 700 css px (the same breakpoint the layout uses)
 *   glitter sun-glitter specks on the water        ghosts  lens-flare ghost discs (the flare streak itself is one cheap gradient and stays)
 *   motes / leaves / rain / snow   multipliers on the particle counts
 *   maxScale  ceiling for the canvas resolution scale (device pixels per css pixel)
 *
 * Desktop values are exactly what the layers used before this file existed, so the desktop picture does not change.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Atmos = root.Atmos || {}; root.Atmos.Tier = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const PHONE_W = 700;
  const cache = new Map();
  /** @param {number} W css width  @param {number} quality 0.35..1 (adaptive)  @param {boolean} reduced prefers-reduced-motion */
  function pick(W, quality, reduced) {
    const phone = W < PHONE_W, hi = quality > 0.6, key = (phone ? 'p' : 'd') + (hi ? 'h' : 'l') + (reduced ? 'r' : 'm');
    let t = cache.get(key); if (t) return t;
    t = Object.freeze(phone
      ? { phone: true, glitter: hi ? 26 : 12, ghosts: 0, motes: 0.5, leaves: 0.5, rain: 0.6, snow: 0.65, maxScale: 1.25 }
      : { phone: false, glitter: hi ? 70 : 36, ghosts: 5, motes: 1, leaves: 1, rain: 1, snow: 1, maxScale: 1.5 });
    cache.set(key, t); return t;
  }
  /** Canvas resolution scale: device pixel ratio, limited by the tier ceiling and by a pixel budget (about 3.2 million device pixels). */
  function scale(W, H, dpr, quality) {
    const cap = Math.sqrt(3.2e6 / (W * H));
    return Math.max(0.6, Math.min(dpr || 1, pick(W, 1, false).maxScale, cap) * (quality < 0.6 ? 0.8 : 1));
  }
  return { PHONE_W, pick, scale };
});
