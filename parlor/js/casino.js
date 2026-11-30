/* PARLOR - casino.js : a luxury casino-lobby background for the Slots screen, drawn entirely in code on one <canvas> (no images, no libraries).
 *
 * Two halves in one file:
 *   PURE (no DOM, runs under node, unit-tested): mulberry32/hash, the seeded scene layout (rows of six different slot-machine builds receding
 *   into the distance, patrons, pillars, chandeliers, ceiling lights), the depth -> blur / haze / resolution / frame-rate functions, and the
 *   machine timeline (reels that spin and stop one after another, win flashes) as a pure function of time.
 *   RENDERER (browser): every depth row is drawn to its own off-screen "slice" at a resolution and frame rate that fall with its blur, blurred
 *   with ctx.filter (or a down/up-scale fallback when the browser has no ctx.filter), tinted with atmospheric haze, given bokeh discs for its
 *   lights and composited far to near over a pre-blurred marble floor and coffered ceiling. P.casino.attach(root) wires it to the Slots screen.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { const P = (root.Parlor = root.Parlor || {}); P.casino = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const TAU = Math.PI * 2, clamp = (v, a, b) => (v < a ? a : v > b ? b : v), lerp = (a, b, k) => a + (b - a) * k, fract = (v) => v - Math.floor(v);

  /* ================================================================== PURE: random, geometry, depth of field */
  function mulberry32(a) { a >>>= 0; return function () { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function hash(a, b, c) { let h = (a | 0) ^ Math.imul((b | 0) + 0x9e3779b9, 0x85ebca6b) ^ Math.imul((c | 0) + 0x7f4a7c15, 0xc2b2ae35); h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h = Math.imul(h ^ (h >>> 13), 0x45d9f3b); h ^= h >>> 16; return (h >>> 0) / 4294967296; }
  const hint = (a, b, c) => Math.floor(hash(a, b, c) * 4294967295);

  const EYE = 1.6, CEIL = 4.4, FOCUS_Z = 5.2, WALL_Z = 78, FORE_Z = 3.4;
  const ROW_Z = [6.4, 8.6, 11.4, 15.2, 20.2, 27, 36, 48];                       // metres from the viewer; row 0 is the one next to the player's cabinet
  const DOF = { focusZ: FOCUS_Z, aperture: 13, nearK: 0.5, hazeScale: 95, hazeMax: 0.62 };

  /** circle-of-confusion radius in px for an object z metres away on a 900px-tall screen (thin-lens shape: zero at the focus plane, rising
   *  continuously and without bound-clamping behind it, softer in front of it). Scale by viewHeight / 900 for other screens. */
  function blurRadius(z, o) {
    const d = o ? Object.assign({}, DOF, o) : DOF; z = Math.max(z, 0.4);
    return z >= d.focusZ ? d.aperture * (1 - d.focusZ / z) : d.nearK * d.aperture * (d.focusZ - z) / Math.max(z, 1.2);
  }
  /** atmospheric haze, 0 at the focus plane and rising with distance */
  const hazeAmount = (z, o) => { const d = o ? Object.assign({}, DOF, o) : DOF; return d.hazeMax * (1 - Math.exp(-Math.max(0, z - d.focusZ) / d.hazeScale)); };
  /** the blurrier a slice is, the fewer pixels and frames it needs */
  const sliceRes = (coc) => clamp(1 - 0.052 * coc, 0.42, 1);
  const sliceFps = (coc) => clamp(30 * Math.exp(-coc / 7), 6, 30);

  /* ------------------------------------------------------------------ the six builds */
  const BUILDS = {
    video:    { id: 'video',    name: 'Tall curved-glass video slot',        w: 0.82, h: 2.0,  reels: 5, rows: 3, weight: 0.27 },
    classic:  { id: 'classic',  name: 'Classic three-reel mechanical, lever', w: 0.72, h: 1.62, reels: 3, rows: 3, weight: 0.14 },
    slant:    { id: 'slant',    name: 'Banked slant-top',                    w: 0.78, h: 1.5,  reels: 5, rows: 3, weight: 0.17 },
    carousel: { id: 'carousel', name: 'Wide-area progressive carousel',      w: 3.2,  h: 3.1,  reels: 3, rows: 3, weight: 0.06 },
    ultra:    { id: 'ultra',    name: 'Ultra-wide dual screen',              w: 1.5,  h: 1.9,  reels: 5, rows: 3, weight: 0.14 },
    candy:    { id: 'candy',    name: 'Candy-bright themed cabinet',         w: 0.84, h: 1.95, reels: 5, rows: 3, weight: 0.14 },
  };
  const BUILD_IDS = Object.keys(BUILDS);
  const FORCED = { 1: { '-1': 'classic', 1: 'video' }, 2: { '-1': 'slant', 1: 'ultra' }, 3: { '-1': 'candy', 1: 'carousel' }, 5: { '-1': 'carousel', 1: 'video' } };   // so the rows nearest the player always show variety
  const pickBuild = (r) => { let x = r(), a = 0; for (const id of BUILD_IDS) { a += BUILDS[id].weight; if (x < a) return id; } return 'video'; };

  /** the whole scene, deterministic for (seed, tanHalf). tanHalf is how wide the screen sees at 1 metre of depth (about 0.52 for 1440x900). */
  function layout(seed, o) {
    o = o || {}; seed = seed | 0; const tan = clamp(o.tanHalf || 0.8, 0.3, 1.6), layers = [];
    layers.push({ id: 'wall', kind: 'wall', z: WALL_Z, machines: [], patrons: [], walkers: [], pillars: [], lights: wallLights(seed, tan), chandeliers: [] });
    for (let i = ROW_Z.length - 1; i >= 0; i--) layers.push(buildRow(seed, i, ROW_Z[i], tan));
    layers.push(buildFore(seed, tan));
    const all = layers.reduce((a, L) => a.concat(L.machines), []), byBuild = {}; BUILD_IDS.forEach((b) => (byBuild[b] = 0)); all.forEach((m) => byBuild[m.build]++);
    return { seed, tanHalf: tan, eye: EYE, ceil: CEIL, focusZ: FOCUS_Z, layers, machineCount: all.length, byBuild };
  }
  function wallLights(seed, tan) { const r = mulberry32(hint(seed, 900, 1)), out = [], lim = WALL_Z * tan + 3; for (let x = -lim; x < lim; x += 3 + r() * 2) out.push({ x, y: 0.4 + r() * 2.4, hue: r() < 0.7 ? 0 : 1, size: 0.1 + r() * 0.08, tw: r() * 6 }); return out; }
  function buildFore(seed, tan) {
    const r = mulberry32(hint(seed, 950, 1)), z = FORE_Z, lim = z * tan + 1;
    const lights = [{ x: -1.9, y: 1.75, hue: 0, size: 0.07, tw: 1 }, { x: 2.1, y: 1.4, hue: 1, size: 0.06, tw: 2 }, { x: -1.1, y: 2.25, hue: 0, size: 0.05, tw: 3 }, { x: 1.4, y: 2.1, hue: 0, size: 0.06, tw: 4 }];
    const walkers = [{ x0: (r() - 0.5) * 4, v: 0.55 + r() * 0.2, shirt: 1, ph: r() * 6, z: z + 0.2, span: lim + 1 }];
    return { id: 'fore', kind: 'fore', z, machines: [], patrons: [], walkers, pillars: [{ x: -1.62, z }, { x: 1.62, z }], lights, chandeliers: [] };
  }
  function buildRow(seed, i, z, tan) {
    const lim = z * tan + 2.6, machines = [], pillars = [], patrons = [], lights = [], chandeliers = [];
    for (const side of [-1, 1]) {
      const r = mulberry32(hint(seed, 1000 + i, side + 2)); let cnt = 0, cur = (z <= 16 ? 1.7 : 0.15) + r() * 0.3, first = true;
      while (cur < lim) {
        const build = first && FORCED[i] && FORCED[i][side] ? FORCED[i][side] : pickBuild(r); first = false;
        const n = build === 'carousel' ? 1 : build === 'ultra' ? 1 + ((r() * 2) | 0) : 2 + ((r() * 4) | 0);
        for (let k = 0; k < n && cur < lim; k++) {
          const B = BUILDS[build], w = B.w * (0.97 + r() * 0.06), h = B.h * (0.97 + r() * 0.06), period = 9.6 + r() * 5;
          machines.push({ build, x: side * (cur + w / 2), w, h, seed: hint(seed, i * 977 + cnt++, side + 7), period, offset: r() * period, idle: 0.4 + r() * 1.5, spinBase: 1 + r() * 0.5, stagger: 0.28 + r() * 0.18, winRate: 0.22 + r() * 0.18, winDur: 2 + r() * 1.2, row: i, text: (r() * 6) | 0, tint: r() });
          cur += w + (build === 'carousel' ? 0.3 : 0.06);
        }
        cur += 0.9 + r() * 0.8; if (r() < 0.4) pillars.push({ x: side * (cur - 0.45), z });
      }
    }
    machines.sort((a, b) => a.x - b.x); machines.forEach((m, k) => (m.idx = k));
    machines.forEach((m) => { const q = (n) => hash(m.seed, 2000, n); if (m.build !== 'carousel' && q(0) < 0.55) m.patron = { dx: (q(1) - 0.5) * 0.34 + (m.build === 'ultra' ? (q(2) < 0.5 ? -0.3 : 0.3) : 0), shirt: (q(3) * 6) | 0, skin: (q(4) * 3) | 0, mood: q(5) }; });
    const rp = mulberry32(hint(seed, 2500 + i, 3));
    const nw = z < 20 ? 3 : 2, walkers = []; for (let k = 0; k < nw; k++) walkers.push({ x0: (rp() - 0.5) * 2 * lim, v: (0.4 + rp() * 0.7) * (rp() < 0.5 ? -1 : 1), shirt: (rp() * 6) | 0, ph: rp() * 6, z: z - 0.85, span: lim });
    const rl = mulberry32(hint(seed, 3000 + i, 5)); for (const sd of [-1, 1]) for (let x = 0.5 + rl() * 0.5; x < lim; x += 2.3 + rl() * 0.5) lights.push({ x: sd * x, y: CEIL - 0.06, hue: rl() < 0.72 ? 0 : rl() < 0.5 ? 1 : 2, size: 0.07 + rl() * 0.05, tw: rl() * 6 });
    const rc = mulberry32(hint(seed, 4000 + i, 9));
    if (i % 2) chandeliers.push({ x: 0, y: 3.3, r: 0.55 + rc() * 0.12, seed: hint(seed, 4100 + i, 1) }); else for (const s of [-1, 1]) chandeliers.push({ x: s * (3 + rc() * 1.2), y: 3.3, r: 0.5 + rc() * 0.12, seed: hint(seed, 4200 + i, s + 2) });
    let jackpot = null; if (i >= 3) { const cand = machines.filter((m) => Math.abs(m.x) < z * tan * 0.85 && m.build !== 'carousel'); if (cand.length) jackpot = { machine: cand[Math.floor(rc() * cand.length)].idx, period: 17 + rc() * 18, offset: rc() * 40, dur: 4.5 }; }
    return { id: 'row' + i, kind: 'row', index: i, z, machines, patrons, walkers, pillars, lights, chandeliers, jackpot };
  }
  /** a walker's x at time t (wraps around the row) */
  const walkerX = (w, t) => { const span = w.span * 2, u = w.x0 + w.v * t + w.span; return ((u % span) + span) % span - w.span; };

  /* ------------------------------------------------------------------ one machine's timeline: a pure function of time */
  const SYM_N = 8, STRIP = 12;
  const stripSym = (m, reel, j) => (j % STRIP === 0 ? m.seed % SYM_N : Math.floor(hash(m.seed, reel * 31 + j, 5) * SYM_N));
  const tgt = (m, k, i) => (hash(m.seed, k, 1) < m.winRate ? STRIP - 1 : 1 + Math.floor(hash(m.seed, k * 17 + i, 2) * (STRIP - 2)));   // a win parks strip index 0 (the winning symbol) on the middle row
  function machineState(m, t) {
    const B = BUILDS[m.build], n = B.reels, u = t + m.offset, k = Math.floor(u / m.period), tt = u - k * m.period, r = hash(m.seed, k, 1), win = r < m.winRate, pos = [], stopAt = [], spinning = [];
    const anticip = r > 0.5 && r < 0.78 ? 0.7 : 0;                                         // a tease: the last reel hangs a little longer
    for (let i = 0; i < n; i++) {
      stopAt[i] = m.idle + m.spinBase + i * m.stagger + (i === n - 1 ? anticip : 0);
      const target = tgt(m, k, i), prev = tgt(m, k - 1, i);
      const d = stopAt[i] - tt; let p;
      if (tt < m.idle) { p = prev; spinning[i] = false; }
      else if (d > 0) { const sp = 15 + i; p = target + (d > 0.3 ? sp * (d - 0.15) : sp * d * d / 0.6); spinning[i] = d > 0.3; }
      else { const e = -d; p = target + 0.05 * Math.exp(-e * 11) * Math.sin(e * 28); spinning[i] = false; }
      pos[i] = p;
    }
    const lastStop = stopAt[n - 1], wt = tt - lastStop;
    return { cycle: k, t: tt, win, pos, spinning, stopAt, lastStop, winOn: win && wt >= 0 && wt < m.winDur, winT: wt, pull: clamp(1 - Math.abs(tt - m.idle - 0.15) / 0.45, 0, 1), anyStopped: tt >= stopAt[0] };
  }
  /** the far-machine jackpot light bar: 0 outside the event window, 0..1 inside it */
  function jackpotLevel(j, t) { if (!j) return 0; const u = t + j.offset, tt = u - Math.floor(u / j.period) * j.period; return tt < j.dur ? Math.sin(Math.PI * tt / j.dur) : 0; }

  /* ================================================================== RENDERER */
  const PAL = { gold: '#e9b44c', gold2: '#ffd98a', burg: '#3a0a14', burg2: '#5a1220', emer: '#0e4a3a', emer2: '#14684f' };
  const SYMC = ['#e0262e', '#ffd24a', '#f2efe6', '#3ad0ff', '#52d36e', '#ff8a2a', '#b070ff', '#ff5fa8'], CANDYC = ['#ff5fa8', '#ffe36b', '#62e3c3', '#ff8a5c', '#b58cff', '#7ad0ff', '#ff4f6d', '#a5f26b'];
  const SHIRTS = ['#1c1418', '#2a1822', '#14202a', '#22201a', '#2d1414', '#16241e'], SKINS = ['#3a2a22', '#4a3328', '#2a1f1a'];
  const BOKEH = [[255, 214, 150], [255, 170, 110], [150, 255, 205]];
  const MARQ = ['LUCKY SEVENS', 'GOLD RUSH', 'WILD CHERRY', 'FORTUNE FALLS', 'ROYAL FLUSH', 'DIAMOND NIGHTS'];

  function rrect(c, x, y, w, h, r) { r = Math.min(r, w / 2, h / 2); c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
  function lg(c, x0, y0, x1, y1, stops) { const g = c.createLinearGradient(x0, y0, x1, y1); for (let i = 0; i < stops.length; i += 2) g.addColorStop(stops[i], stops[i + 1]); return g; }
  /** text at metre-sized dimensions: the font is set in real pixels so tiny sizes do not get rounded away */
  function txt(c, s, str, x, y, size, color, align, glow) { const px = size * s; if (px < 3.2) return; c.save(); c.scale(1 / s, 1 / s); c.font = '700 ' + px.toFixed(1) + 'px Georgia, serif'; c.textAlign = align || 'center'; c.textBaseline = 'middle'; if (glow) { c.globalAlpha *= 0.35; c.lineWidth = px * 0.18; c.strokeStyle = glow; c.strokeText(str, x * s, y * s); c.globalAlpha /= 0.35; } c.fillStyle = color; c.fillText(str, x * s, y * s); c.restore(); }
  function sym(c, id, x, y, r, pal) {
    const col = (pal || SYMC)[id]; c.fillStyle = col;
    switch (id) {
      case 0: c.beginPath(); c.arc(x - r * 0.38, y + r * 0.28, r * 0.42, 0, TAU); c.arc(x + r * 0.38, y + r * 0.28, r * 0.42, 0, TAU); c.fill(); c.strokeStyle = '#3ca24a'; c.lineWidth = r * 0.12; c.beginPath(); c.moveTo(x - r * 0.38, y - r * 0.1); c.quadraticCurveTo(x - r * 0.1, y - r * 0.8, x + r * 0.15, y - r * 0.75); c.moveTo(x + r * 0.38, y - r * 0.1); c.quadraticCurveTo(x + r * 0.3, y - r * 0.6, x + r * 0.15, y - r * 0.75); c.stroke(); break;
      case 1: c.beginPath(); c.ellipse(x, y, r * 0.8, r * 0.6, 0, 0, TAU); c.fill(); c.fillStyle = 'rgba(255,255,255,.45)'; c.beginPath(); c.ellipse(x - r * 0.25, y - r * 0.2, r * 0.25, r * 0.14, -0.4, 0, TAU); c.fill(); break;
      case 2: rrect(c, x - r * 0.85, y - r * 0.38, r * 1.7, r * 0.76, r * 0.12); c.fill(); c.fillStyle = '#16161a'; c.fillRect(x - r * 0.6, y - r * 0.24, r * 1.2, r * 0.12); c.fillRect(x - r * 0.6, y + r * 0.06, r * 1.2, r * 0.12); break;
      case 3: c.beginPath(); c.moveTo(x, y - r * 0.85); c.lineTo(x + r * 0.7, y - r * 0.1); c.lineTo(x, y + r * 0.85); c.lineTo(x - r * 0.7, y - r * 0.1); c.closePath(); c.fill(); c.fillStyle = 'rgba(255,255,255,.4)'; c.beginPath(); c.moveTo(x, y - r * 0.85); c.lineTo(x - r * 0.7, y - r * 0.1); c.lineTo(x, y - r * 0.05); c.closePath(); c.fill(); break;
      case 4: for (let k = 0; k < 3; k++) { c.beginPath(); c.arc(x + Math.cos(k * 2.1 - 1.5) * r * 0.38, y + Math.sin(k * 2.1 - 1.5) * r * 0.38, r * 0.38, 0, TAU); c.fill(); } break;
      case 5: c.beginPath(); c.arc(x, y + r * 0.05, r * 0.68, 0, TAU); c.fill(); c.fillStyle = 'rgba(255,255,255,.35)'; c.beginPath(); c.arc(x - r * 0.22, y - r * 0.2, r * 0.2, 0, TAU); c.fill(); break;
      case 6: c.beginPath(); c.moveTo(x - r * 0.7, y + r * 0.5); c.quadraticCurveTo(x - r * 0.6, y - r * 0.8, x, y - r * 0.8); c.quadraticCurveTo(x + r * 0.6, y - r * 0.8, x + r * 0.7, y + r * 0.5); c.closePath(); c.fill(); c.fillStyle = '#ffd24a'; c.beginPath(); c.arc(x, y + r * 0.62, r * 0.16, 0, TAU); c.fill(); break;
      default: c.strokeStyle = col; c.lineCap = 'round'; c.lineWidth = r * 0.3; c.beginPath(); c.moveTo(x - r * 0.5, y - r * 0.55); c.lineTo(x + r * 0.5, y - r * 0.55); c.lineTo(x - r * 0.12, y + r * 0.6); c.stroke();
    }
  }
  /** a reel window: the strips scroll while spinning (streaked), settle with a bounce, and the middle row lights up on a win */
  function reels(c, m, st, x, y, w, h, n, rows, detail, pal, t, s) {
    c.save(); rrect(c, x, y, w, h, Math.min(w, h) * 0.04); c.fillStyle = '#0a0508'; c.fill(); c.clip(); const rw = w / n, ch = h / rows;
    for (let i = 0; i < n; i++) {
      const rx = x + i * rw, p = st.pos[i], base = Math.floor(p), fr = p - base; c.fillStyle = lg(c, rx, y, rx + rw, y, [0, '#241018', 0.5, '#f1e6d2', 1, '#241018']); c.globalAlpha = 0.9; c.fillRect(rx + rw * 0.04, y, rw * 0.92, h); c.globalAlpha = 1;
      for (let j = -1; j <= rows; j++) {
        const id = stripSym(m, i, ((base + j) % STRIP + STRIP) % STRIP), cy = y + (j + 0.5 - fr) * ch, cx = rx + rw / 2;
        if (detail < 1) { c.fillStyle = (pal || SYMC)[id]; c.fillRect(cx - rw * 0.3, cy - ch * 0.28, rw * 0.6, ch * 0.56); } else { c.globalAlpha = st.spinning[i] ? 0.55 : 1; sym(c, id, cx, cy, Math.min(rw, ch) * 0.4, pal); c.globalAlpha = 1; }
      }
      if (st.spinning[i]) { c.fillStyle = lg(c, 0, y, 0, y + h, [0, 'rgba(0,0,0,.55)', 0.5, 'rgba(255,255,255,.18)', 1, 'rgba(0,0,0,.55)']); c.fillRect(rx, y, rw, h); }
    }
    c.fillStyle = lg(c, 0, y, 0, y + h, [0, 'rgba(0,0,0,.6)', 0.22, 'rgba(0,0,0,0)', 0.78, 'rgba(0,0,0,0)', 1, 'rgba(0,0,0,.6)']); c.fillRect(x, y, w, h);
    if (st.winOn) { const f = 0.55 + 0.45 * Math.sin(t * 14); c.strokeStyle = 'rgba(255,225,120,' + f.toFixed(2) + ')'; c.lineWidth = Math.max(ch * 0.07, 0.004); c.strokeRect(x + ch * 0.04, y + ch * 1.02, w - ch * 0.08, ch * 0.96); c.globalCompositeOperation = 'lighter'; c.fillStyle = 'rgba(255,200,80,' + (0.16 * f).toFixed(2) + ')'; c.fillRect(x, y + ch, w, ch); c.globalCompositeOperation = 'source-over'; }
    c.restore();
  }
  function glass(c, x, y, w, h, curve) { c.fillStyle = lg(c, x, y, x + w, y + h, [0, 'rgba(255,255,255,.22)', 0.35, 'rgba(255,255,255,.04)', 0.5, 'rgba(255,255,255,0)', 1, 'rgba(255,255,255,.07)']); c.fillRect(x, y, w, h); if (curve) { c.fillStyle = lg(c, x, 0, x + w, 0, [0, 'rgba(0,0,0,.55)', 0.14, 'rgba(0,0,0,0)', 0.86, 'rgba(0,0,0,0)', 1, 'rgba(0,0,0,.55)']); c.fillRect(x, y, w, h); } }
  /** buttons with candle flicker */
  function buttons(c, x, y, w, n, r, t, seedv, lit) { for (let i = 0; i < n; i++) { const bx = x + (i + 0.5) * w / n, f = 0.62 + 0.38 * (0.5 + 0.5 * Math.sin(t * (7 + hash(seedv, i, 3) * 5) + i * 2.1)) * (0.7 + 0.3 * Math.sin(t * 23 + i)); c.fillStyle = 'rgba(60,20,10,.9)'; c.beginPath(); c.arc(bx, y, r * 1.25, 0, TAU); c.fill(); c.fillStyle = (i === (n >> 1) ? 'rgba(255,90,70,' : 'rgba(255,200,110,') + (f * (lit ? 1 : 0.8)).toFixed(2) + ')'; c.beginPath(); c.arc(bx, y, r, 0, TAU); c.fill(); } }
  function ledPanel(c, s, x, y, w, h, str, t, col, speed) { c.fillStyle = '#07040a'; rrect(c, x, y, w, h, h * 0.2); c.fill(); if (h * s < 5) { c.fillStyle = col; c.globalAlpha = 0.7; c.fillRect(x + w * 0.1, y + h * 0.4, w * 0.8, h * 0.2); c.globalAlpha = 1; return; } c.save(); rrect(c, x, y, w, h, h * 0.2); c.clip(); const tw = str.length * h * 0.62, off = (t * speed * h) % (tw + w); txt(c, s, str, x + w - off + tw / 2, y + h / 2, h * 0.7, col, 'center', col); c.restore(); }
  function trim(c, x, y, w, h, r, lw) { rrect(c, x, y, w, h, r); c.strokeStyle = lg(c, x, y, x, y + h, [0, '#fff0b0', 0.5, '#d19a2c', 1, '#7a4f0a']); c.lineWidth = lw; c.stroke(); }
  function plinthShadow(c, w) { c.fillStyle = 'rgba(0,0,0,.35)'; c.beginPath(); c.ellipse(0, 0.02, w * 0.55, 0.07, 0, 0, TAU); c.fill(); }
  function ledStrip(c, x, y0, y1, t, hueBase, win) { for (let k = 0; k < 6; k++) { const yy = y0 + (y1 - y0) * (k + 0.5) / 6, on = win ? Math.sin(t * 16 - k) > 0 : Math.sin(t * 4 - k * 0.9) > -0.2; c.fillStyle = on ? 'hsl(' + ((hueBase + t * 30 + k * 18) % 360).toFixed(0) + ',90%,65%)' : 'rgba(80,40,30,.6)'; c.fillRect(x - 0.012, yy - 0.035, 0.024, 0.07); } }

  /* ---- the six cabinets: origin at the middle of the feet, y up is negative, units are metres ---- */
  function drawVideo(c, m, st, t, s, ph) {
    const w = m.w, h = m.h, x = -w / 2; plinthShadow(c, w); c.fillStyle = lg(c, x, 0, x + w, 0, [0, '#4a1020', 0.35, '#7d1c30', 0.7, '#4a1020', 1, '#2a0810']); rrect(c, x, -h + 0.05, w, h - 0.06, 0.06); c.fill();
    c.fillStyle = '#16080c'; c.fillRect(x + 0.03, -0.1, w - 0.06, 0.1);
    if (ph > 26) trim(c, x + 0.015, -h + 0.065, w - 0.03, h - 0.1, 0.05, 0.014);
    c.fillStyle = '#0b0407'; rrect(c, x + 0.04, -h + 0.07, w - 0.08, 0.26, 0.03); c.fill(); if (ph > 50) ledPanel(c, s, x + 0.07, -h + 0.095, w - 0.14, 0.2, MARQ[m.text], t, '#ffcf63', 0.7); else { c.fillStyle = '#ffcf63'; c.globalAlpha = 0.7; c.fillRect(x + 0.08, -h + 0.18, w - 0.16, 0.04); c.globalAlpha = 1; }
    const sy = -h + 0.4, sh = 0.72; reels(c, m, st, x + 0.07, sy, w - 0.14, sh, 5, 3, ph > 60 ? 1 : 0, null, t, s); glass(c, x + 0.07, sy, w - 0.14, sh, true);
    c.fillStyle = '#1c0a10'; c.beginPath(); c.moveTo(x + 0.03, sy + sh + 0.02); c.lineTo(x + w - 0.03, sy + sh + 0.02); c.lineTo(x + w - 0.01, sy + sh + 0.2); c.lineTo(x + 0.01, sy + sh + 0.2); c.closePath(); c.fill();
    buttons(c, x + 0.08, sy + sh + 0.11, w - 0.16, 7, 0.022, t, m.seed, st.winOn || st.t < m.idle + 0.5);
    c.fillStyle = '#0d0507'; c.fillRect(x + 0.1, sy + sh + 0.27, w * 0.3, 0.07); c.fillStyle = 'rgba(90,255,150,.8)'; c.fillRect(x + w * 0.5, sy + sh + 0.285, w * 0.3, 0.02);
    ledStrip(c, x + 0.014, -h + 0.45, -0.2, t, 20, st.winOn); ledStrip(c, x + w - 0.014, -h + 0.45, -0.2, t, 20, st.winOn);
  }
  function drawClassic(c, m, st, t, s, ph) {
    const w = m.w, h = m.h, x = -w / 2; plinthShadow(c, w); c.fillStyle = lg(c, x, 0, x + w, 0, [0, '#8a8e96', 0.3, '#e9ecf0', 0.55, '#9a9ea8', 1, '#4a4e58']); rrect(c, x, -h + 0.06, w, h - 0.08, 0.07); c.fill();
    c.fillStyle = lg(c, x, 0, x + w, 0, [0, '#6a1018', 0.4, '#c8283a', 1, '#5a0c14']); rrect(c, x + 0.02, -h + 0.07, w - 0.04, 0.42, 0.05); c.fill();
    c.fillStyle = '#fff3c0'; c.globalAlpha = 0.9; rrect(c, x + 0.08, -h + 0.13, w - 0.16, 0.3, 0.03); c.fill(); c.globalAlpha = 1; if (ph > 40) { txt(c, s, '7  7  7', 0, -h + 0.28, 0.22, '#c8102e', 'center'); }
    const wy = -h + 0.62; c.fillStyle = '#17090a'; rrect(c, x + 0.07, wy - 0.04, w - 0.14, 0.4, 0.04); c.fill(); reels(c, m, st, x + 0.12, wy, w - 0.24, 0.32, 3, 3, ph > 50 ? 1 : 0, null, t, s); glass(c, x + 0.12, wy, w - 0.24, 0.32, true);
    c.fillStyle = '#2a1a1c'; c.fillRect(x + 0.07, wy + 0.46, w - 0.14, 0.12); buttons(c, x + 0.1, wy + 0.52, w - 0.2, 3, 0.02, t, m.seed, st.winOn);
    c.fillStyle = '#4a2a14'; rrect(c, x + 0.1, wy + 0.65, w - 0.2, 0.34, 0.03); c.fill(); c.fillStyle = '#111'; c.fillRect(x + w * 0.3, -0.16, w * 0.4, 0.1);
    const px = w / 2 + 0.01, py = -1.0, a = st.pull, bx = px + 0.1 + 0.03 * a, by = py - 0.4 * (1 - a) + 0.1 * a; c.strokeStyle = '#c9ccd2'; c.lineWidth = 0.035; c.lineCap = 'round'; c.beginPath(); c.moveTo(px, py); c.lineTo(bx, by); c.stroke(); c.fillStyle = '#d8101c'; c.beginPath(); c.arc(bx, by, 0.055 * (1 + 0.35 * a), 0, TAU); c.fill(); c.fillStyle = 'rgba(255,255,255,.55)'; c.beginPath(); c.arc(bx - 0.018, by - 0.02, 0.016, 0, TAU); c.fill();
    if (st.winOn) { c.globalCompositeOperation = 'lighter'; c.fillStyle = 'rgba(255,220,120,' + (0.25 + 0.2 * Math.sin(t * 15)).toFixed(2) + ')'; c.fillRect(x + 0.08, -h + 0.13, w - 0.16, 0.3); c.globalCompositeOperation = 'source-over'; }
  }
  function drawSlant(c, m, st, t, s, ph) {
    const w = m.w, h = m.h, x = -w / 2; plinthShadow(c, w); c.fillStyle = lg(c, x, 0, x + w, 0, [0, '#06382c', 0.4, '#0e6b50', 1, '#04281f']); rrect(c, x, -h + 0.04, w, h - 0.05, 0.05); c.fill(); if (ph > 26) trim(c, x + 0.012, -h + 0.055, w - 0.024, h - 0.08, 0.04, 0.012);
    c.fillStyle = '#080406'; rrect(c, x + 0.05, -h + 0.07, w - 0.1, 0.24, 0.03); c.fill(); ledPanel(c, s, x + 0.08, -h + 0.095, w - 0.16, 0.19, MARQ[(m.text + 2) % 6], t, '#9bffd0', 0.55);
    const ty = -h + 0.4; c.save(); c.beginPath(); c.moveTo(x + 0.1, ty); c.lineTo(x + w - 0.1, ty); c.lineTo(x + w - 0.03, ty + 0.4); c.lineTo(x + 0.03, ty + 0.4); c.closePath(); c.clip(); c.translate(0, ty); c.transform(1, 0, 0, 0.62, 0, 0); reels(c, m, st, x + 0.03, 0, w - 0.06, 0.62, 5, 3, ph > 55 ? 1 : 0, null, t, s); c.restore();
    c.fillStyle = lg(c, 0, ty, 0, ty + 0.4, [0, 'rgba(255,255,255,.2)', 0.4, 'rgba(255,255,255,0)', 1, 'rgba(0,0,0,.25)']); c.beginPath(); c.moveTo(x + 0.1, ty); c.lineTo(x + w - 0.1, ty); c.lineTo(x + w - 0.03, ty + 0.4); c.lineTo(x + 0.03, ty + 0.4); c.closePath(); c.fill();
    c.fillStyle = '#0a2a22'; c.fillRect(x + 0.02, ty + 0.4, w - 0.04, 0.09); c.fillStyle = lg(c, x, 0, x + w, 0, [0, '#c18a28', 0.5, '#ffe9a0', 1, '#c18a28']); c.fillRect(x + 0.02, ty + 0.4, w - 0.04, 0.012); buttons(c, x + 0.08, ty + 0.455, w - 0.16, 6, 0.02, t, m.seed, st.winOn || st.t < m.idle + 0.5);
    c.fillStyle = '#04201a'; rrect(c, x + 0.08, ty + 0.55, w - 0.16, h - (ty + 0.55 + h) - 0.15 + 0.0, 0.04); c.fill(); c.strokeStyle = 'rgba(255,217,138,.4)'; c.lineWidth = 0.01; c.beginPath(); c.arc(0, -0.45, 0.17, 0, TAU); c.stroke();
    ledStrip(c, x + 0.012, -h + 0.4, -0.2, t, 130, st.winOn);
  }
  function drawUltra(c, m, st, t, s, ph) {
    const w = m.w, h = m.h, x = -w / 2; plinthShadow(c, w); c.fillStyle = lg(c, x, 0, x + w, 0, [0, '#16161c', 0.5, '#2a2a34', 1, '#101016']); rrect(c, x, -h + 0.05, w, h - 0.06, 0.08); c.fill();
    const hue = (t * 40 + m.tint * 360) % 360; c.strokeStyle = st.winOn ? (Math.sin(t * 16) > 0 ? '#fff6c2' : '#ffb43a') : 'hsl(' + hue.toFixed(0) + ',90%,62%)'; c.lineWidth = 0.022; rrect(c, x + 0.012, -h + 0.062, w - 0.024, h - 0.085, 0.07); c.stroke();
    const ux = x + 0.08, uw = w - 0.16, uy = -h + 0.12, uh = 0.5; c.save(); rrect(c, ux, uy, uw, uh, 0.03); c.clip(); c.fillStyle = lg(c, ux, uy, ux + uw, uy + uh, [0, '#14063a', 0.5, '#3a0f6a', 1, '#06223a']); c.fillRect(ux, uy, uw, uh);
    for (let k = 0; k < 5; k++) { const px = ux + ((k * 0.31 + t * 0.12 * (1 + k * 0.2)) % 1) * uw; c.fillStyle = 'hsla(' + ((hue + k * 50) % 360).toFixed(0) + ',90%,60%,.35)'; c.beginPath(); c.arc(px, uy + uh * (0.3 + 0.4 * ((k * 0.37) % 1)), uh * 0.22, 0, TAU); c.fill(); }
    if (ph > 60) txt(c, s, MARQ[(m.text + 4) % 6], ux + uw / 2, uy + uh * 0.5, uh * 0.3, '#ffe9a0', 'center', '#ff9a30'); c.restore();
    const sy = uy + uh + 0.07, sh = 0.62; reels(c, m, st, ux, sy, uw, sh, 5, 3, ph > 60 ? 1 : 0, null, t, s); glass(c, ux, sy, uw, sh, true);
    c.fillStyle = '#0c0c12'; c.beginPath(); c.moveTo(x + 0.04, sy + sh + 0.03); c.lineTo(x + w - 0.04, sy + sh + 0.03); c.lineTo(x + w - 0.02, sy + sh + 0.22); c.lineTo(x + 0.02, sy + sh + 0.22); c.closePath(); c.fill(); buttons(c, x + 0.12, sy + sh + 0.13, w - 0.24, 10, 0.022, t, m.seed, st.winOn);
  }
  function drawCandy(c, m, st, t, s, ph) {
    const w = m.w, h = m.h, x = -w / 2; plinthShadow(c, w); c.fillStyle = lg(c, x, 0, x + w, 0, [0, '#c8407e', 0.4, '#ff8cbc', 1, '#b03068']); rrect(c, x, -h + 0.28, w, h - 0.3, 0.09); c.fill();
    if (ph > 30) { c.save(); rrect(c, x, -h + 0.28, w, h - 0.3, 0.09); c.clip(); c.fillStyle = 'rgba(255,255,255,.22)'; for (let k = -6; k < 12; k++) { c.beginPath(); c.moveTo(x + k * 0.14, 0); c.lineTo(x + k * 0.14 + 0.07, 0); c.lineTo(x + k * 0.14 + 0.07 + h * 0.5, -h); c.lineTo(x + k * 0.14 + h * 0.5, -h); c.closePath(); c.fill(); } c.restore(); }
    c.fillStyle = lg(c, x, 0, x + w, 0, [0, '#3fbf9f', 0.5, '#9bf2d8', 1, '#3fbf9f']); c.beginPath(); c.ellipse(0, -h + 0.32, w * 0.52, 0.32, 0, Math.PI, TAU); c.fill(); c.fillRect(x - 0.02, -h + 0.31, w + 0.04, 0.05);
    const sw = 0.17, a = t * 1.2; c.save(); c.translate(0, -h + 0.14); c.fillStyle = '#ffe9f2'; c.beginPath(); c.arc(0, 0, sw, 0, TAU); c.fill(); c.lineWidth = sw * 0.3; c.lineCap = 'round'; c.strokeStyle = '#ff4f8f'; c.beginPath(); for (let k = 0; k < 40; k++) { const q = k / 40, rr = sw * 0.85 * q, an = a + q * 9; k ? c.lineTo(Math.cos(an) * rr, Math.sin(an) * rr) : c.moveTo(Math.cos(an) * rr, Math.sin(an) * rr); } c.stroke(); c.restore();
    const sy = -h + 0.42, sh = 0.72; c.fillStyle = '#fff1a8'; rrect(c, x + 0.04, sy - 0.03, w - 0.08, sh + 0.06, 0.05); c.fill(); reels(c, m, st, x + 0.07, sy, w - 0.14, sh, 5, 3, ph > 60 ? 1 : 0, CANDYC, t, s); glass(c, x + 0.07, sy, w - 0.14, sh, true);
    c.fillStyle = '#ff6fa8'; c.fillRect(x + 0.03, sy + sh + 0.04, w - 0.06, 0.13); buttons(c, x + 0.08, sy + sh + 0.105, w - 0.16, 6, 0.024, t, m.seed, true); c.fillStyle = '#7a1f4a'; c.fillRect(x + 0.1, sy + sh + 0.22, w - 0.2, 0.2);
    if (ph > 40) txt(c, s, 'CANDY POP', 0, sy + sh + 0.32, 0.1, '#fff6c2', 'center', '#ff4f8f');
    if (st.winOn) { c.globalCompositeOperation = 'lighter'; for (let k = 0; k < 6; k++) { c.fillStyle = 'hsla(' + (k * 60) + ',90%,65%,.5)'; c.beginPath(); c.arc(x + w * (k + 0.5) / 6, sy - 0.07 + Math.sin(t * 12 + k) * 0.015, 0.02, 0, TAU); c.fill(); } c.globalCompositeOperation = 'source-over'; }
  }
  function drawCarousel(c, m, st, t, s, ph) {
    const w = m.w, h = m.h; plinthShadow(c, w); c.fillStyle = lg(c, -0.1, 0, 0.1, 0, [0, '#8a6a22', 0.5, '#ffe9a0', 1, '#6a4a12']); c.fillRect(-0.09, -2.3, 0.18, 2.3);
    c.fillStyle = '#08040a'; rrect(c, -w / 2, -h, w, 0.82, 0.08); c.fill(); trim(c, -w / 2 + 0.01, -h + 0.01, w - 0.02, 0.8, 0.07, 0.025);
    const n = Math.floor(t * 37 + m.seed % 9000) + 1000000, str = '$' + n.toLocaleString('en-US'), blink = Math.sin(t * 5) > -0.3;
    if (ph > 36) { txt(c, s, 'GRAND PROGRESSIVE', 0, -h + 0.2, 0.17, '#ffd98a', 'center', '#ff9a30'); txt(c, s, str, 0, -h + 0.52, 0.34, blink ? '#ff3b3b' : '#ff7a6a', 'center', '#ff2a2a'); } else { c.fillStyle = '#ff3b3b'; c.globalAlpha = 0.85; c.fillRect(-w * 0.35, -h + 0.38, w * 0.7, 0.2); c.fillStyle = '#ffd98a'; c.fillRect(-w * 0.3, -h + 0.14, w * 0.6, 0.08); c.globalAlpha = 1; }
    c.globalCompositeOperation = 'lighter'; c.fillStyle = 'rgba(255,60,50,.22)'; rrect(c, -w / 2 - 0.1, -h - 0.1, w + 0.2, 1.0, 0.2); c.fill(); const ba = t * 3; c.fillStyle = 'rgba(255,230,140,.55)'; c.beginPath(); c.arc(Math.cos(ba) * 0.2, -h - 0.12, 0.07, 0, TAU); c.fill(); c.globalCompositeOperation = 'source-over';
    const kids = [-1.17, -0.39, 0.39, 1.17];
    kids.forEach((kx, k) => { const km = { seed: m.seed + k * 101, build: 'video', offset: m.offset + k * 1.7, period: m.period, idle: m.idle, spinBase: m.spinBase, stagger: m.stagger, winRate: m.winRate, winDur: m.winDur, w: 0.64, h: 1.4, text: m.text + k, tint: m.tint }; const ks = machineState(km, t); c.save(); c.translate(kx, 0); c.scale(1, 1); const kc = 0.64; c.fillStyle = lg(c, -kc / 2, 0, kc / 2, 0, [0, '#4a1020', 0.5, '#8a2036', 1, '#3a0a16']); rrect(c, -kc / 2, -1.36, kc, 1.34, 0.06); c.fill(); reels(c, km, ks, -kc / 2 + 0.05, -1.1, kc - 0.1, 0.62, 5, 3, ph > 90 ? 1 : 0, null, t, s); glass(c, -kc / 2 + 0.05, -1.1, kc - 0.1, 0.62, true); buttons(c, -kc / 2 + 0.06, -0.38, kc - 0.12, 5, 0.018, t, km.seed, ks.winOn); c.restore(); });
  }
  const DRAW = { video: drawVideo, classic: drawClassic, slant: drawSlant, carousel: drawCarousel, ultra: drawUltra, candy: drawCandy };
  /** a machine too small to see detail on: a body block and a glowing, shimmering screen */
  function drawTiny(c, m, st, t) { const w = m.w, h = m.h; c.fillStyle = m.build === 'candy' ? '#b04078' : m.build === 'slant' ? '#0b4a38' : m.build === 'classic' ? '#9a9ea8' : m.build === 'ultra' ? '#22222c' : '#5a1626'; c.fillRect(-w / 2, -h, w, h); const sp = st.spinning.some(Boolean), a = st.winOn ? 0.95 : sp ? 0.55 + 0.3 * Math.sin(t * 30 + m.seed) : 0.65; c.fillStyle = 'rgba(255,' + (st.winOn ? 220 : 180) + ',' + (st.winOn ? 110 : 90) + ',' + a.toFixed(2) + ')'; c.fillRect(-w * 0.36, -h * 0.74, w * 0.72, h * 0.3); if (m.build === 'carousel') { c.fillStyle = 'rgba(255,70,60,.9)'; c.fillRect(-w * 0.4, -h, w * 0.8, h * 0.2); } }

  /* ---- patrons: dark silhouettes with a warm rim light ---- */
  function seated(c, m, st, t, s) {
    const p = m.patron, big = p.big, cel = st.winOn && p.mood < 0.8, x = p.dx; c.save(); c.translate(x, 0); const dark = SHIRTS[p.shirt];
    c.fillStyle = '#1a0c10'; c.beginPath(); c.ellipse(0, -0.5, 0.17, 0.045, 0, 0, TAU); c.fill(); c.fillRect(-0.012, -0.5, 0.024, 0.5);
    const sway = Math.sin(t * 1.3 + m.seed) * 0.01; c.fillStyle = dark; rrect(c, -0.21 + sway, -1.12, 0.42, 0.62, 0.12); c.fill();
    c.fillStyle = SKINS[p.skin]; c.beginPath(); c.arc(sway, -1.27 + (cel ? Math.sin(t * 14) * 0.012 : 0), 0.095, 0, TAU); c.fill(); c.fillStyle = '#120a0c'; c.beginPath(); c.arc(sway, -1.3, 0.1, Math.PI * 1.05, TAU * 0.98); c.fill();
    c.strokeStyle = dark; c.lineCap = 'round'; c.lineWidth = 0.075; c.beginPath();
    if (cel) { const wv = Math.sin(t * 11) * 0.06; c.moveTo(-0.19, -1.05); c.lineTo(-0.3, -1.45 + wv); c.moveTo(0.19, -1.05); c.lineTo(0.3, -1.45 - wv); } else { const tap = Math.sin(t * 9 + m.seed) * 0.02; c.moveTo(-0.19, -1.02); c.lineTo(-0.16, -0.78); c.lineTo(-0.1, -0.7 + tap); c.moveTo(0.19, -1.02); c.lineTo(0.17, -0.8); c.lineTo(0.1, -0.7); } c.stroke();
    c.strokeStyle = 'rgba(255,190,110,.3)'; c.lineWidth = 0.012; c.beginPath(); c.moveTo(-0.2, -1.0); c.quadraticCurveTo(-0.21, -1.12, -0.1, -1.12); c.stroke(); c.restore();
  }
  function walker(c, w, t, s) {
    const x = walkerX(w, t), ph = t * 5.2 * Math.abs(w.v) / 0.8 + w.ph, d = w.v > 0 ? 1 : -1, sw = Math.sin(ph), dark = SHIRTS[w.shirt], bob = Math.abs(Math.cos(ph)) * 0.015;
    c.save(); c.translate(x, -bob); c.lineCap = 'round'; c.strokeStyle = '#150b10'; c.lineWidth = 0.125; c.beginPath(); c.moveTo(-0.07, -0.86); c.lineTo(-0.07 + d * sw * 0.2, -0.05); c.moveTo(0.07, -0.86); c.lineTo(0.07 - d * sw * 0.2, -0.05); c.stroke();
    c.fillStyle = '#0c0608'; c.fillRect(-0.07 + d * sw * 0.2 - 0.06, -0.06, 0.12, 0.06); c.fillRect(0.07 - d * sw * 0.2 - 0.06, -0.06, 0.12, 0.06);
    c.fillStyle = dark; rrect(c, -0.23, -1.56, 0.46, 0.74, 0.14); c.fill(); c.strokeStyle = dark; c.lineWidth = 0.085; c.beginPath(); c.moveTo(-0.24, -1.42); c.lineTo(-0.27 - d * sw * 0.07, -0.95); c.moveTo(0.24, -1.42); c.lineTo(0.27 + d * sw * 0.07, -0.95); c.stroke();
    c.fillStyle = SKINS[w.shirt % 3]; c.beginPath(); c.arc(d * 0.01, -1.67, 0.105, 0, TAU); c.fill(); c.fillStyle = '#100808'; c.beginPath(); c.arc(d * 0.01, -1.7, 0.108, Math.PI * 1.02, TAU * 0.99); c.fill();
    c.strokeStyle = 'rgba(255,190,110,.32)'; c.lineWidth = 0.014; c.beginPath(); c.moveTo(-0.23, -1.38); c.quadraticCurveTo(-0.24, -1.55, -0.1, -1.56); c.stroke(); c.restore();
  }
  function pillar(c, x, hgt, wd) {
    const w = wd || 0.44; c.fillStyle = lg(c, x - w / 2, 0, x + w / 2, 0, [0, '#4a3008', 0.18, '#b8801c', 0.34, '#fff0b0', 0.46, '#d9a02c', 0.78, '#7a5010', 1, '#2a1a04']); c.fillRect(x - w / 2, -hgt, w, hgt);
    c.fillStyle = '#2a1a06'; c.fillRect(x - w * 0.66, -0.14, w * 1.32, 0.14); c.fillRect(x - w * 0.6, -0.28, w * 1.2, 0.14); c.fillStyle = lg(c, x - w, 0, x + w, 0, [0, '#8a5c14', 0.5, '#ffe9a0', 1, '#8a5c14']); c.fillRect(x - w * 0.66, -0.15, w * 1.32, 0.03); c.fillRect(x - w * 0.6, -0.29, w * 1.2, 0.03);
    c.fillStyle = 'rgba(0,0,0,.18)'; for (let k = 1; k < 5; k++) c.fillRect(x - w / 2 + (w * k) / 5 - 0.004, -hgt + 0.3, 0.008, hgt - 0.6);
  }
  function chandelier(c, ch, t, s) {
    const r = ch.r, h = hash; c.save(); c.strokeStyle = 'rgba(233,180,76,.7)'; c.lineWidth = 0.012; c.beginPath(); c.moveTo(0, -1.5); c.lineTo(0, -0.1); c.stroke();
    c.fillStyle = '#c9962c'; c.beginPath(); c.ellipse(0, 0, 0.07, 0.16, 0, 0, TAU); c.fill();
    for (let k = 0; k < 3; k++) { const w = r * (0.45 + k * 0.28), y = 0.05 + k * 0.2; c.strokeStyle = 'rgba(255,217,138,.85)'; c.lineWidth = 0.018; c.beginPath(); c.ellipse(0, y, w, w * 0.2, 0, 0.1, Math.PI - 0.1); c.stroke(); const nd = 7 + k * 3; for (let q = 0; q < nd; q++) { const a = 0.18 + (q / (nd - 1)) * (Math.PI - 0.36), dx = Math.cos(a) * w, dy = y + Math.sin(a) * w * 0.2, len = 0.1 + h(ch.seed, k * 40 + q, 1) * 0.1; c.strokeStyle = 'rgba(210,235,255,.55)'; c.lineWidth = 0.007; c.beginPath(); c.moveTo(dx, dy); c.lineTo(dx, dy + len); c.stroke(); } }
    c.globalCompositeOperation = 'lighter'; const g = c.createRadialGradient(0, 0.3, 0, 0, 0.3, r * 2.1); g.addColorStop(0, 'rgba(255,200,120,.42)'); g.addColorStop(1, 'rgba(255,200,120,0)'); c.fillStyle = g; c.fillRect(-r * 2.2, -r * 1.8, r * 4.4, r * 4.4);
    for (let k = 0; k < 16; k++) { const q = h(ch.seed, k, 2), tw = Math.pow(Math.max(0, Math.sin(t * (0.5 + q * 0.9) + q * 60)), 10), kk = (k % 3), a = 0.2 + h(ch.seed, k, 3) * (Math.PI - 0.4), px = Math.cos(a) * r * (0.45 + kk * 0.28), py = 0.05 + kk * 0.2 + Math.sin(a) * r * (0.45 + kk * 0.28) * 0.2 + 0.1; c.fillStyle = 'rgba(255,248,225,' + (0.12 + 0.88 * tw).toFixed(2) + ')'; c.beginPath(); c.arc(px, py, 0.012 + 0.03 * tw, 0, TAU); c.fill(); if (tw > 0.45) { c.strokeStyle = 'rgba(255,250,235,' + (tw * 0.7).toFixed(2) + ')'; c.lineWidth = 0.006; const L = 0.07 * tw; c.beginPath(); c.moveTo(px - L, py); c.lineTo(px + L, py); c.moveTo(px, py - L * 1.4); c.lineTo(px, py + L * 1.4); c.stroke(); } }
    c.globalCompositeOperation = 'source-over'; c.restore();
  }

  /* ---- layer renderers: called with c transformed so that 1 unit = 1 css px (plus the parallax margin) ---- */
  function drawRow(c, L, t, g) {
    const z = L.z, s = g.f / z, fy = g.hy + EYE * s, cx = g.cx, lim = z * g.tan + 3, ms = L.machines, st = new Array(ms.length), phs = ms.map((m) => m.h * s);
    for (let i = 0; i < ms.length; i++) { const m = ms[i], sx = cx + m.x * s; if (sx < -m.w * s - 20 || sx > g.W + m.w * s + 20 || phs[i] < 3) continue; st[i] = machineState(m, t); c.save(); c.translate(sx, fy); c.scale(s, s); if (phs[i] < 24) drawTiny(c, m, st[i], t); else DRAW[m.build](c, m, st[i], t, s, phs[i]); c.restore(); }
    // the polished floor throws a faded mirror image of the machines back up at us
    const rh = Math.min(2.6 * s, fy), rw = g.W + 2 * g.M; if (rh > 4 && g.reflect) { const T = g.tmp(rw, rh); T.c.setTransform(1, 0, 0, 1, 0, 0); T.c.clearRect(0, 0, T.cv.width, T.cv.height); const k = g.res; T.c.save(); T.c.translate(0, rh * k); T.c.scale(1, -1); T.c.drawImage(g.scratch, 0, (fy + g.M - rh) * k, rw * k, rh * k, 0, 0, rw * k, rh * k); T.c.restore(); T.c.globalCompositeOperation = 'destination-out'; T.c.fillStyle = lg(T.c, 0, 0, 0, rh * k, [0, 'rgba(0,0,0,.72)', 1, 'rgba(0,0,0,1)']); T.c.fillRect(0, 0, rw * k, rh * k); T.c.globalCompositeOperation = 'source-over'; c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(T.cv, 0, 0, rw * k, rh * k, 0, (fy + g.M) * k, rw * k, rh * k); c.restore(); }
    for (const p of L.pillars) { const sx = cx + p.x * s; if (sx < -60 || sx > g.W + 60) continue; c.save(); c.translate(0, fy); c.scale(s, s); pillar(c, (sx - 0) / s - 0, CEIL + 0.4); c.restore(); }
    for (let i = 0; i < ms.length; i++) { const m = ms[i]; if (!m.patron || !st[i] || phs[i] < 18) continue; const sx = cx + m.x * s; c.save(); c.translate(sx, fy + 0.5 * s); c.scale(s, s); seated(c, m, st[i], t, s); c.restore(); }
    const ws = g.f / (z - 0.85), wfy = g.hy + EYE * ws; for (const w of L.walkers) { const sx = cx + walkerX(w, t) * ws; if (sx < -40 || sx > g.W + 40) continue; c.save(); c.translate(cx, wfy); c.scale(ws, ws); walker(c, w, t, ws); c.restore(); }
    for (const ch of L.chandeliers) { const sx = cx + ch.x * s, sy = g.hy - (ch.y - EYE) * s; if (sx < -ch.r * 3 * s || sx > g.W + ch.r * 3 * s) continue; c.save(); c.translate(sx, sy); c.scale(s, s); chandelier(c, ch, t, s); c.restore(); }
    const jl = jackpotLevel(L.jackpot, t); if (jl > 0.02) { const m = ms[L.jackpot.machine]; if (m) { const sx = cx + m.x * s, ty = fy - m.h * s; c.save(); c.globalCompositeOperation = 'lighter'; const beam = c.createLinearGradient(0, ty, 0, ty - 5 * s); beam.addColorStop(0, 'rgba(255,215,110,' + (0.8 * jl).toFixed(2) + ')'); beam.addColorStop(1, 'rgba(255,120,60,0)'); c.fillStyle = beam; c.fillRect(sx - 0.18 * s, ty - 5 * s, 0.36 * s, 5 * s); for (let k = 0; k < 8; k++) { const a = t * 2.4 + k * 0.785; c.fillStyle = k % 2 ? 'rgba(255,240,170,' + (0.9 * jl).toFixed(2) + ')' : 'rgba(255,70,60,' + (0.9 * jl).toFixed(2) + ')'; c.beginPath(); c.arc(sx + Math.cos(a) * 0.3 * s, ty - 0.08 * s + Math.sin(a) * 0.05 * s, 0.06 * s, 0, TAU); c.fill(); } const gl = c.createRadialGradient(sx, ty, 0, sx, ty, 2.2 * s); gl.addColorStop(0, 'rgba(255,200,90,' + (0.6 * jl).toFixed(2) + ')'); gl.addColorStop(1, 'rgba(255,200,90,0)'); c.fillStyle = gl; c.fillRect(sx - 2.3 * s, ty - 2.3 * s, 4.6 * s, 4.6 * s); c.restore(); } }
  }
  function drawWall(c, L, t, g) {
    const z = L.z, s = g.f / z, fy = g.hy + EYE * s, top = g.hy - (CEIL - EYE) * s, lim = g.W / 2 + 40;
    c.fillStyle = lg(c, 0, top, 0, fy, [0, '#2a0c14', 0.5, '#4a1a22', 1, '#14301f']); c.fillRect(-40, top, g.W + 80, fy - top);
    for (let x = -lim; x < lim; x += 5.2 * s) { const sx = g.cx + x; c.fillStyle = 'rgba(233,180,76,.55)'; c.fillRect(sx - 0.12 * s, top, 0.24 * s, fy - top); c.fillStyle = 'rgba(14,74,58,.8)'; c.fillRect(sx + 0.5 * s, top + 0.7 * s, 4.2 * s, fy - top - 1.2 * s); }
    for (let k = -3; k <= 3; k++) { const sx = g.cx + k * 11 * s, aw = 1.6 * s; c.fillStyle = 'rgba(255,196,110,.85)'; c.beginPath(); c.moveTo(sx - aw, fy); c.lineTo(sx - aw, fy - 1.9 * s); c.arc(sx, fy - 1.9 * s, aw, Math.PI, 0); c.lineTo(sx + aw, fy); c.closePath(); c.fill(); }
    c.fillStyle = lg(c, 0, fy - 0.3 * s, 0, fy + 0.4 * s, [0, 'rgba(255,200,120,.5)', 1, 'rgba(255,200,120,0)']); c.fillRect(-40, fy - 0.3 * s, g.W + 80, 0.7 * s);
    c.globalCompositeOperation = 'lighter'; for (let x = -lim; x < lim; x += 2.2 * s) { c.fillStyle = 'rgba(255,214,150,' + (0.35 + 0.25 * Math.sin(t * 1.7 + x)).toFixed(2) + ')'; c.fillRect(g.cx + x, top + 0.3 * s, 0.2 * s, 0.12 * s); } c.globalCompositeOperation = 'source-over';
  }
  function drawFore(c, L, t, g) {
    const z = L.z, s = g.f / z, fy = g.hy + EYE * s; for (const p of L.pillars) { c.save(); c.translate(g.cx + p.x * s, fy); c.scale(s, s); pillar(c, 0, CEIL + 0.5, 0.26); c.restore(); }
    c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.globalCompositeOperation = 'source-atop'; c.fillStyle = 'rgba(14,3,6,.42)'; c.fillRect(0, 0, g.scratch.width, g.scratch.height); c.restore();   // the nearest pillars sit in shadow so they frame the scene rather than dominate it
    for (const w of L.walkers) { const ws = g.f / w.z, wfy = g.hy + EYE * ws; c.save(); c.translate(g.cx, wfy); c.scale(ws, ws); walker(c, w, t, ws); c.restore(); }
  }

  /* ---- the bokeh sprites and the layer's light discs ---- */
  let bokehSprites = null;
  function makeBokeh(doc) { return BOKEH.map(([r, g, b]) => { const cv = doc.createElement('canvas'); cv.width = cv.height = 96; const c = cv.getContext('2d'), gr = c.createRadialGradient(48, 48, 0, 48, 48, 46); gr.addColorStop(0, 'rgba(' + r + ',' + g + ',' + b + ',.5)'); gr.addColorStop(0.72, 'rgba(' + r + ',' + g + ',' + b + ',.62)'); gr.addColorStop(0.9, 'rgba(255,255,255,.95)'); gr.addColorStop(1, 'rgba(' + r + ',' + g + ',' + b + ',0)'); c.fillStyle = gr; c.beginPath(); c.arc(48, 48, 46, 0, TAU); c.fill(); return cv; }); }
  function drawBokeh(c, L, t, g, coc) {
    const s = g.f / L.z, sprites = g.sprites; c.save(); c.globalCompositeOperation = 'lighter';
    for (const l of L.lights) { const sx = g.cx + l.x * s, sy = g.hy - (l.y - EYE) * s; if (sx < -30 || sx > g.W + 30 || sy < -30 || sy > g.H + 30) continue; const r = Math.max(1.1, coc * 1.05 + l.size * s * 0.5), tw = 0.75 + 0.25 * Math.sin(t * 0.9 + l.tw * 3), a = clamp(1.1 * Math.pow(2.4 / Math.max(r, 2.4), 1.35), 0.07, 0.7) * tw; c.globalAlpha = a; c.drawImage(sprites[l.hue % 3], sx - r, sy - r, r * 2, r * 2); }
    c.restore();
  }

  /* ---- blur: ctx.filter when the browser has it, a down/up-scale fallback otherwise ---- */
  function hasFilter(doc) { try { const c = doc.createElement('canvas').getContext('2d'); c.filter = 'blur(2px)'; const ok = c.filter === 'blur(2px)'; c.filter = 'none'; return ok; } catch (e) { return false; } }
  /** blur the region of `src` (same coordinates as dc) into dc; a region of the whole canvas when no rect is given */
  function blurDraw(dc, src, st, rx, ry, rw, rh, sigma) {
    if (sigma < 0.3) { dc.drawImage(src, rx, ry, rw, rh, rx, ry, rw, rh); return; }
    const pad = Math.ceil(sigma * 3), x0 = Math.max(0, rx - pad), y0 = Math.max(0, ry - pad), x1 = Math.min(src.width, rx + rw + pad), y1 = Math.min(src.height, ry + rh + pad), w = x1 - x0, h = y1 - y0;
    dc.save(); dc.beginPath(); dc.rect(rx, ry, rw, rh); dc.clip();
    if (st.filter) { dc.filter = 'blur(' + sigma.toFixed(2) + 'px)'; dc.drawImage(src, x0, y0, w, h, x0, y0, w, h); dc.filter = 'none'; }
    else { const k = Math.max(1.5, sigma * 1.7), a = st.tmp(Math.max(2, Math.round(w / k)), Math.max(2, Math.round(h / k)), true), b = st.tmp(Math.max(2, Math.round(w / (k * 2))), Math.max(2, Math.round(h / (k * 2))), true, 1); a.c.imageSmoothingEnabled = b.c.imageSmoothingEnabled = dc.imageSmoothingEnabled = true; a.c.clearRect(0, 0, a.w, a.h); a.c.drawImage(src, x0, y0, w, h, 0, 0, a.w, a.h); b.c.clearRect(0, 0, b.w, b.h); b.c.drawImage(a.cv, 0, 0, a.w, a.h, 0, 0, b.w, b.h); a.c.clearRect(0, 0, a.w, a.h); a.c.drawImage(b.cv, 0, 0, b.w, b.h, 0, 0, a.w, a.h); const o = k * 0.3; dc.drawImage(a.cv, 0, 0, a.w, a.h, x0 - o, y0 - o, w + 2 * o, h + 2 * o); dc.globalAlpha = 0.5; dc.drawImage(a.cv, 0, 0, a.w, a.h, x0 + o, y0 + o, w, h); dc.globalAlpha = 1; }
    dc.restore();
  }

  /* ---- the static backdrop: coffered ceiling and marble floor, blurred in strips by depth ---- */
  function drawEnv(c, g, rng) {
    const { W, H, hy, f, cx } = g;
    c.fillStyle = lg(c, 0, 0, 0, hy, [0, '#12040a', 0.55, '#2a0c14', 1, '#4a2a22']); c.fillRect(0, 0, W, hy);
    const cz = (CEIL - EYE); for (let z = 10; z < 140; z += 3.2) { const y = hy - cz * f / z, y2 = hy - cz * f / (z + 0.5); if (y < -4) continue; c.fillStyle = 'rgba(0,0,0,.35)'; c.fillRect(0, y2, W, y - y2); c.fillStyle = 'rgba(233,180,76,' + clamp(0.28 - z * 0.002, 0.08, 0.3).toFixed(2) + ')'; c.fillRect(0, y2 - 0.6, W, 1.2); }
    c.strokeStyle = 'rgba(233,180,76,.16)'; c.lineWidth = 1; for (let k = -12; k <= 12; k++) { c.beginPath(); c.moveTo(cx + k * 3.3 * f / 14, 0); c.lineTo(cx + k * 3.3 * f / 400, hy); c.stroke(); }
    c.fillStyle = lg(c, 0, hy, 0, H, [0, '#352a22', 0.2, '#241c18', 1, '#0e0a0a']); c.fillRect(0, hy, W, H - hy);
    const T = 1.5, zs = []; for (let z = 3.4; z < 120; z += T) zs.push(z); const nx = Math.ceil((W / 2 / f) * 120 / T) + 2;
    for (let j = zs.length - 1; j >= 0; j--) { const z0 = zs[j], z1 = z0 + T, y0 = hy + EYE * f / z0, y1 = hy + EYE * f / z1; if (y0 < hy || y1 > H + 2) { if (y1 > H + 2) continue; }
      const sx0 = f / z0, sx1 = f / z1; for (let i = -Math.min(nx, 90); i < Math.min(nx, 90); i++) { const X0 = i * T, X1 = X0 + T, xa = cx + X0 * sx0, xb = cx + X1 * sx0; if (xb < -5 || xa > W + 5) continue; const light = ((i + j) & 1) === 0, carpet = Math.abs(X0 + T / 2) < 1.4, br = clamp(1.2 - z0 * 0.006, 0.55, 1.2);
        c.fillStyle = carpet ? 'hsl(350,52%,' + (12 * br).toFixed(1) + '%)' : light ? 'hsl(38,26%,' + (36 * br).toFixed(1) + '%)' : 'hsl(160,26%,' + (14 * br).toFixed(1) + '%)'; c.beginPath(); c.moveTo(xa, y0); c.lineTo(xb, y0); c.lineTo(cx + X1 * sx1, y1); c.lineTo(cx + X0 * sx1, y1); c.closePath(); c.fill();
        if (light && !carpet && z0 < 60) { const q = hash(i, j, 77); c.strokeStyle = 'rgba(90,70,50,' + (0.22 - z0 * 0.002).toFixed(2) + ')'; c.lineWidth = 1; c.beginPath(); c.moveTo(lerp(xa, xb, q), y0); c.lineTo(lerp(cx + X0 * sx1, cx + X1 * sx1, 1 - q * 0.7), y1); c.stroke(); } } }
    c.strokeStyle = 'rgba(233,180,76,.3)'; c.lineWidth = 1; for (let z = 3.4; z < 90; z += T) { const y = hy + EYE * f / z; if (y > H) continue; c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); } for (let i = -60; i <= 60; i++) { c.beginPath(); c.moveTo(cx + i * T * f / 3.4, hy + EYE * f / 3.4); c.lineTo(cx + i * T * f / 130, hy + EYE * f / 130); c.stroke(); }
    c.globalCompositeOperation = 'lighter'; const pool = (X, z, rx, a) => { const sx = cx + X * f / z, sy = hy + EYE * f / z, R = rx * f / z, gr = c.createRadialGradient(sx, sy, 0, sx, sy, R); gr.addColorStop(0, 'rgba(255,190,110,' + a + ')'); gr.addColorStop(1, 'rgba(255,190,110,0)'); c.save(); c.translate(sx, sy); c.scale(1, 0.22); c.translate(-sx, -sy); c.fillStyle = gr; c.fillRect(sx - R, sy - R, 2 * R, 2 * R); c.restore(); };
    [9, 17, 31, 52].forEach((z) => pool(0, z, 4.5, 0.33)); [11.4, 20, 36].forEach((z) => { pool(-3.4, z, 3.5, 0.22); pool(3.4, z, 3.5, 0.22); });
    const hg = c.createLinearGradient(0, hy - 26, 0, hy + 90); hg.addColorStop(0, 'rgba(255,170,100,0)'); hg.addColorStop(0.3, 'rgba(255,170,100,.2)'); hg.addColorStop(1, 'rgba(255,170,100,0)'); c.fillStyle = hg; c.fillRect(0, hy - 26, W, 116); c.globalCompositeOperation = 'source-over';
  }

  /* ================================================================== the engine */
  function create(canvas, opts) {
    opts = opts || {}; const doc = canvas.ownerDocument || document, win = doc.defaultView || window, seed = opts.seed == null ? 20260 : opts.seed | 0;
    const reduced = opts.reduced != null ? !!opts.reduced : !!(win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const S = { enabled: false, running: false, paused: false, destroyed: false, raf: 0, resizeT: 0, built: false, q: 1, W: 0, H: 0, dpr: 1, f: 1000, hy: 0, M: 28, slices: [], t0: 0, last: 0, composites: 0, frame: { last: 0, avg: 0, full: 0, n: 0, slow: 0, max: 0, over33: 0 }, mx: 0, my: 0, px: 0, py: 0, lay: null, fps: reduced ? 0 : 30, qT: 0 };
    const filterOk = !opts.forceFallback && hasFilter(doc), pool = {}, ctx = canvas.getContext('2d', { alpha: false });
    const tmp = (w, h, exact, slot) => { const key = (slot || 0) + (exact ? 'e' : 'r'); let T = pool[key]; w = Math.max(1, Math.ceil(w)); h = Math.max(1, Math.ceil(h)); if (!T) { const cv = doc.createElement('canvas'); T = pool[key] = { cv, c: cv.getContext('2d') }; } if (T.cv.width < w || T.cv.height < h) { T.cv.width = Math.max(T.cv.width, w); T.cv.height = Math.max(T.cv.height, h); } T.w = w; T.h = h; return T; };
    const bst = { filter: filterOk, tmp };
    let envC = null, envSharp = null;

    function geom() { const W = S.W, H = S.H, f = Math.min(H * 1.55, Math.max(W * 1.9, H * 0.9)); S.f = f; S.hy = H * 0.4; return { W, H, f, hy: S.hy, cx: W / 2, tan: W / 2 / f, M: S.M, eye: EYE, sprites: bokehSprites, reflect: true }; }
    const blurFor = (z) => blurRadius(z) * S.H / 900;
    function build() {
      S.W = Math.max(280, canvas.clientWidth || win.innerWidth || 1280); S.H = Math.max(280, canvas.clientHeight || win.innerHeight || 800); S.dpr = Math.min(win.devicePixelRatio || 1, 1.5);
      const k = S.dpr * S.q; canvas.width = Math.round(S.W * k); canvas.height = Math.round(S.H * k); const g = S.g = geom(); S.k = k;
      const tanH = Math.ceil(g.tan * 20) / 20; S.lay = layout(seed, { tanHalf: tanH }); if (!bokehSprites) bokehSprites = makeBokeh(doc); g.sprites = bokehSprites;
      S.slices.length = 0;
      for (const L of S.lay.layers) { const coc = blurFor(L.z), res = sliceRes(coc * 900 / S.H) * k, sw = Math.ceil((S.W + 2 * S.M) * res), sh = Math.ceil((S.H + 2 * S.M) * res), a = doc.createElement('canvas'), b = doc.createElement('canvas'); a.width = b.width = sw; a.height = b.height = sh; S.slices.push({ L, coc, res, sw, sh, a, b, ac: a.getContext('2d'), bc: b.getContext('2d'), fps: sliceFps(coc * 900 / S.H), next: 0, haze: hazeAmount(L.z) }); }
      // floor and ceiling: draw sharp once, then blur in horizontal strips, each by the depth of the surface it shows
      const er = Math.min(1, 0.75 * k), ew = Math.ceil(S.W * er), eh = Math.ceil(S.H * er); envSharp = doc.createElement('canvas'); envSharp.width = ew; envSharp.height = eh; const sc = envSharp.getContext('2d'); sc.setTransform(er, 0, 0, er, 0, 0); drawEnv(sc, g);
      envC = doc.createElement('canvas'); envC.width = ew; envC.height = eh; const ec = envC.getContext('2d'); const N = 26; for (let j = 0; j < N; j++) { const y0 = Math.round(j * eh / N), y1 = Math.round((j + 1) * eh / N), ym = (y0 + y1) / 2 / er; let z; if (ym < g.hy) z = Math.min(200, (CEIL - EYE) * g.f / Math.max(g.hy - ym, 1)); else z = Math.min(200, EYE * g.f / Math.max(ym - g.hy, 1)); const sig = blurFor(z) * 0.5 * er; blurDraw(ec, envSharp, bst, 0, y0, ew, y1 - y0, sig); }
      envSharp.width = envSharp.height = 1; S.built = true; S.slices.forEach((s) => (s.next = 0));
    }
    function updateSlice(sl, t) {
      const g = S.g, c = sl.ac; c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, sl.sw, sl.sh); c.setTransform(sl.res, 0, 0, sl.res, S.M * sl.res, S.M * sl.res);
      const gg = Object.assign({}, g, { scratch: sl.a, res: sl.res, tmp: (w, h) => tmp(w * sl.res, h * sl.res, false, 2), M: S.M }); const L = sl.L;
      if (L.kind === 'row') drawRow(c, L, t, gg); else if (L.kind === 'wall') drawWall(c, L, t, gg); else drawFore(c, L, t, gg);
      const b = sl.bc; b.setTransform(1, 0, 0, 1, 0, 0); b.clearRect(0, 0, sl.sw, sl.sh); blurDraw(b, sl.a, bst, 0, 0, sl.sw, sl.sh, sl.coc * 0.5 * sl.res);
      if (sl.haze > 0.01) { b.globalCompositeOperation = 'source-atop'; b.globalAlpha = sl.haze; b.fillStyle = '#7a5440'; b.fillRect(0, 0, sl.sw, sl.sh); b.globalAlpha = 1; b.globalCompositeOperation = 'source-over'; }
      b.setTransform(sl.res, 0, 0, sl.res, S.M * sl.res, S.M * sl.res); drawBokeh(b, L, t, gg, sl.coc); b.setTransform(1, 0, 0, 1, 0, 0); sl.t = t;
    }
    function render(t, full) {
      if (!S.built) { build(); full = true; } const t0 = performance.now(), k = S.k; let upd = 0, budget = full ? 99 : 2;
      for (const sl of S.slices) { if ((full || t >= sl.next) && upd < budget) { updateSlice(sl, t); sl.next = t + 1 / sl.fps; upd++; } }
      ctx.setTransform(k, 0, 0, k, 0, 0); ctx.drawImage(envC, 0, 0, S.W, S.H);
      S.px += (S.mx - S.px) * 0.07; S.py += (S.my - S.py) * 0.07; const dxm = reduced ? 0 : S.px, dym = reduced ? 0 : S.py;
      for (const sl of S.slices) { const inv = 1 / sl.L.z - 1 / FOCUS_Z, sh = S.f * inv; ctx.drawImage(sl.b, 0, 0, sl.sw, sl.sh, -S.M + dxm * 0.09 * sh, -S.M + dym * 0.05 * sh, S.W + 2 * S.M, S.H + 2 * S.M); }
      // vignette and a soft pool of darkness behind the cabinet so it stays the brightest thing on screen
      const vg = ctx.createRadialGradient(S.W / 2, S.H * 0.48, S.H * 0.2, S.W / 2, S.H * 0.5, Math.max(S.W, S.H) * 0.78); vg.addColorStop(0, 'rgba(8,2,6,.38)'); vg.addColorStop(0.45, 'rgba(8,2,6,0)'); vg.addColorStop(1, 'rgba(6,1,4,.66)'); ctx.fillStyle = vg; ctx.fillRect(0, 0, S.W, S.H);
      const ms = performance.now() - t0; const F = S.frame; F.last = ms; if (full) F.full = ms; else { F.avg = F.n ? F.avg * 0.92 + ms * 0.08 : ms; F.n++; if (ms > F.max) F.max = ms; if (ms > 33) F.over33++; } S.composites++; return ms;
    }
    function adapt(ms, now) {   // if composites keep costing more than ~9 ms, drop the pixel budget one notch (at most every 3 s)
      if (ms > 9) S.frame.slow++; else S.frame.slow = Math.max(0, S.frame.slow - 1);
      if (S.frame.slow > 45 && S.q > 0.56 && now - S.qT > 3000) { S.q = Math.max(0.55, S.q - 0.15); S.qT = now; S.frame.slow = 0; build(); }
    }
    function loop(now) { if (!S.running || S.paused || S.destroyed) { S.raf = 0; return; } S.raf = win.requestAnimationFrame(loop); if (now - S.last < 1000 / S.fps - 1.5) return; S.last = now; const ms = render((now - S.t0) / 1000 + 31.7); adapt(ms, now); }
    function kick() { if (S.raf || S.destroyed || !S.enabled || !S.running) return; if (reduced) { render(31.7, true); return; } if (S.paused) return; S.t0 = performance.now(); S.last = 0; S.raf = win.requestAnimationFrame(loop); }
    const onVis = () => { S.paused = doc.hidden; if (!S.paused) kick(); else if (S.raf) { win.cancelAnimationFrame(S.raf); S.raf = 0; } };
    const onMove = (e) => { S.mx = (e.clientX / (S.W || 1) - 0.5) * 2; };
    const onScroll = () => { S.my = clamp((win.scrollY || 0) / 600, 0, 1) * 2 - 1; };
    const onResize = () => { win.clearTimeout(S.resizeT); S.resizeT = win.setTimeout(() => { if (S.destroyed) return; S.built = false; if (S.enabled && S.running) { if (reduced) render(31.7, true); } }, 160); };
    doc.addEventListener('visibilitychange', onVis); win.addEventListener('pointermove', onMove, { passive: true }); win.addEventListener('scroll', onScroll, { passive: true }); win.addEventListener('resize', onResize);
    const api = {
      start() { S.running = true; S.paused = doc.hidden; if (S.enabled) kick(); return api; },
      stop() { S.running = false; if (S.raf) { win.cancelAnimationFrame(S.raf); S.raf = 0; } return api; },
      setEnabled(on) { on = !!on; if (on === S.enabled) return api; S.enabled = on; if (on) { if (S.running) kick(); } else if (S.raf) { win.cancelAnimationFrame(S.raf); S.raf = 0; } return api; },
      render(t, full) { return render(t == null ? 31.7 : t, full === undefined ? true : !!full); },
      resize() { S.built = false; },
      destroy() { api.stop(); S.destroyed = true; win.clearTimeout(S.resizeT); doc.removeEventListener('visibilitychange', onVis); win.removeEventListener('pointermove', onMove); win.removeEventListener('scroll', onScroll); win.removeEventListener('resize', onResize); S.slices.length = 0; envC = envSharp = null; Object.keys(pool).forEach((k) => delete pool[k]); },
      layout() { return S.lay || layout(seed, { tanHalf: 0.55 }); },
      stats() {
        if (!S.built) { try { build(); } catch (e) { /* no DOM sizes yet */ } } const lay = S.lay || layout(seed, { tanHalf: 0.55 }), F = S.frame;
        return { seed, enabled: S.enabled, running: S.running, reduced, filterBlur: filterOk, size: [S.W, S.H], dpr: S.dpr, quality: S.q, machines: lay.machineCount, byBuild: lay.byBuild, builds: BUILD_IDS.filter((b) => lay.byBuild[b] > 0).length,
          layers: S.slices.map((s) => ({ id: s.L.id, z: s.L.z, machines: s.L.machines.length, blurPx: +s.coc.toFixed(2), haze: +s.haze.toFixed(3), resolution: +(s.res / S.k).toFixed(2), fps: +s.fps.toFixed(1) })),
          blurByDepth: [FOCUS_Z, 6.4, 8.6, 11.4, 15.2, 20.2, 27, 36, 48, 78].map((z) => ({ z, blurPx: +blurRadius(z).toFixed(3) })), frame: { lastMs: +F.last.toFixed(2), avgMs: +F.avg.toFixed(2), fullRedrawMs: +F.full.toFixed(2), maxMs: +F.max.toFixed(1), over33ms: F.over33, composites: S.composites } };
      },
    };
    return api;
  }

  /* ================================================================== wiring into the Slots screen */
  const store = { get() { try { return localStorage.getItem('parlor.v2.casino'); } catch (e) { return null; } }, set(v) { try { localStorage.setItem('parlor.v2.casino', v); } catch (e) { /* ignore */ } } };
  const subs = new Set(), notify = () => subs.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
  /** on in the 3D look unless the person switched it off; off in the 2D look unless they switched it on */
  const effective = () => { const v = store.get(), P = typeof window !== 'undefined' && window.Parlor; return v === 'on' ? true : v === 'off' ? false : !(P && P.look && P.look.mode === '2d'); };
  const toggle = () => { store.set(effective() ? 'off' : 'on'); notify(); return effective(); };
  function attach(rootEl) {
    const P = window.Parlor, doc = document, cv = doc.createElement('canvas'); cv.className = 'casino-bg'; cv.setAttribute('aria-hidden', 'true'); cv.hidden = true;
    const room = doc.querySelector('.room'); if (room) room.after(cv); else doc.body.prepend(cv);
    const btn = doc.createElement('button'); btn.type = 'button'; btn.className = 'casino-tog'; btn.id = 'slCasino'; btn.title = 'Show or hide the casino-lobby background'; rootEl.appendChild(btn);
    const eng = create(cv, { seed: 20260, reduced: P && P.reduced }); let dead = false;
    function sync() { if (dead) return; const on = effective(); btn.setAttribute('aria-pressed', String(on)); btn.innerHTML = '<i></i>Casino lobby: <b>' + (on ? 'On' : 'Off') + '</b>'; cv.hidden = !on; doc.body.classList.toggle('casino-on', on); eng.setEnabled(on); if (on) eng.start(); else eng.stop(); }
    btn.addEventListener('click', () => { if (P && P.sfx) P.sfx.click(); toggle(); });
    subs.add(sync); const un = P && P.look && P.look.onChange ? P.look.onChange(sync) : null; sync();
    return { engine: eng, canvas: cv, sync, cleanup() { dead = true; subs.delete(sync); if (un) un(); eng.destroy(); cv.remove(); btn.remove(); doc.body.classList.remove('casino-on'); } };
  }

  return { BUILDS, BUILD_IDS, ROW_Z, DOF, FOCUS_Z, EYE, CEIL, mulberry32, hash, layout, walkerX, machineState, jackpotLevel, stripSym, blurRadius, hazeAmount, sliceRes, sliceFps, create, attach, effective, toggle, onChange: (f) => { subs.add(f); return () => subs.delete(f); }, pref: () => store.get() || 'auto' };
});
