/* PARLOR - fx.js : the shared full-screen celebration layer (bursts, fireworks, confetti, coins, sparkles, flashes) used by every game.
 * One fixed canvas that never takes pointer events. Struct-of-arrays particle pool (no allocation per frame), pre-rendered glow / coin / star sprites,
 * a downscaled additive bloom, an adaptive-quality governor (particle cap and bloom scale with measured frame time) and a loop that sleeps when idle.
 * Reduced motion: no particles; flash() becomes a slow, soft glow.
 *
 *   P.fx.burst(x, y, {n, colors, speed, life, size, lift, gravity, ring, style})     radial burst (+ optional shockwave ring)
 *   P.fx.fireworks(n, {gap, styles})   multi-stage shells: peony, chrysanthemum (glitter tails), willow, ring, crackle, palm, double-break
 *   P.fx.shell(x, y, style, colors)    one burst of a named style at a point (no launch)
 *   P.fx.confetti(n, {colors})         paper and streamers with flutter       P.fx.coins(n, {x, spread})   a gold coin shower with bounce and glints
 *   P.fx.sparkles(n, {colors})         a slow glitter shower                  P.fx.flash(color, {ms, alpha})  screen-edge glow flash
 *   P.fx.ring(x, y, {r, colors})       a shockwave ring                       P.fx.sparkle(el, o)   sparkles from an element       P.fx.clear()
 *   P.fx.debug.{manual, step, stats, quality}   deterministic stepping for screenshots and tests;  P.fx._pure   node-testable parts
 */
(function () {
  'use strict';
  const P = (typeof window !== 'undefined') ? (window.Parlor = window.Parlor || {}) : {};
  const TAU = Math.PI * 2, rnd = (a, b) => a + Math.random() * (b - a), clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const COLORS = ['#ffd15c', '#fff3b0', '#ff7a66', '#7fe8ff', '#c9a0ff', '#6ff0a6'];
  const SETS = [['#ffd15c', '#fff3b0'], ['#ff5d6c', '#ffc2c8'], ['#7fe8ff', '#e2fbff'], ['#c9a0ff', '#f0e4ff'], ['#6ff0a6', '#e0ffe9'], ['#ff9a3c', '#ffe0b0'], ['#ffffff', '#ffd15c']];

  /* ---------- pure: governor, firework star plans ---------- */
  function createGovernor(o) {
    o = o || {}; const target = o.target || 36, calmMs = o.calm || 21, min = o.min === undefined ? 0.25 : o.min, s = { q: 1, ema: 16.7, cd: 0, calm: 0, locked: false };
    s.sample = function (dt) { if (s.locked || !(dt > 0) || dt > 1000) return s.q; if (dt > 250) dt = 250; s.ema += (dt - s.ema) * 0.15; if (s.cd > 0) s.cd--;
      if (s.ema > target && s.cd === 0) { s.q = Math.max(min, s.q * (s.ema > target * 1.6 ? 0.7 : 0.88)); s.cd = 6; s.calm = 0; } else if (s.ema < calmMs) { if (++s.calm > 50) { s.q = Math.min(1, s.q + 0.05); s.calm = 0; } } else s.calm = 0; return s.q; };
    s.lock = (q) => { s.locked = true; s.q = clamp(q, 0.05, 1); }; s.unlock = () => { s.locked = false; }; s.cap = (max) => Math.max(40, Math.floor(max * s.q)); return s;
  }
  const STYLES = ['peony', 'chrysanthemum', 'willow', 'ring', 'crackle', 'palm', 'double'];
  /** calls cb(angle, speed, lifeScale, trailRate, dieAction, colourIndex) for every star of a burst; die: 0 none, 1 crackle pops, 2 mini-burst */
  function planStars(style, rng, cb) {
    const n = { peony: 84, chrysanthemum: 60, willow: 46, ring: 44, crackle: 44, palm: 56, double: 56 }[style] || 60;
    if (style === 'ring') { const tilt = rng() * 0.8 + 0.2; for (let i = 0; i < n; i++) { const a = i / n * TAU; cb(a, 6.6, 1, 0.1, 0, 0, tilt); } for (let i = 0; i < 18; i++) cb(rng() * TAU, rng() * 2.4 + 0.6, 0.7, 0, 0, 1, 1); return; }
    if (style === 'palm') { for (let arm = 0; arm < 8; arm++) { const a = arm / 8 * TAU + 0.2; for (let k = 0; k < 7; k++) cb(a + (rng() - 0.5) * 0.06, 2.2 + k * 0.62, 1.1, 0.12, 0, k % 2, 1); } return; }
    for (let i = 0; i < n; i++) {
      const a = rng() * TAU, v = (0.55 + 0.45 * Math.sqrt(rng()));
      if (style === 'peony') cb(a, v * 7.4, 1.1, 0.12, 0, i % 3 === 0 ? 1 : 0, 1);
      else if (style === 'chrysanthemum') cb(a, v * 7.2, 1.2, 0.5, 0, i % 4 === 0 ? 1 : 0, 1);
      else if (style === 'willow') cb(a, v * 5, 1.9, 0.7, 0, 0, 1);
      else if (style === 'crackle') cb(a, v * 6.6, 0.9, 0.15, 1, i % 2, 1);
      else cb(a, v * 7, 1, 0.2, i % 3 === 0 ? 2 : 0, i % 2, 1);   // double: every third star breaks again
    }
  }

  /* ---------- the layer ---------- */
  const MAX = 2400, K_DOT = 0, K_STAR = 1, K_PAPER = 2, K_COIN = 3, K_GLIT = 4, K_SHELL = 5, K_PUFF = 6, K_STREAM = 7;
  let cv = null, g = null, W = 0, H = 0, dpr = 1, raf = 0, last = 0, T = 0, manual = false, simT = 0, autoQ = true, B1 = null, b1 = null; const gov = createGovernor();
  const A = (C) => new C(MAX), x = A(Float32Array), y = A(Float32Array), vx = A(Float32Array), vy = A(Float32Array), gr = A(Float32Array), drag = A(Float32Array), life = A(Float32Array), maxl = A(Float32Array), rr = A(Float32Array), rot = A(Float32Array), vr = A(Float32Array), ph = A(Float32Array), tr = A(Float32Array), ex = A(Float32Array), kind = A(Uint8Array), col = A(Uint8Array), die = A(Uint8Array), bnc = A(Uint8Array);
  const FIELDS = [x, y, vx, vy, gr, drag, life, maxl, rr, rot, vr, ph, tr, ex, kind, col, die, bnc]; let n = 0;
  const RMAX = 24, rx = new Float32Array(RMAX), ry = new Float32Array(RMAX), rR = new Float32Array(RMAX), rt = new Float32Array(RMAX), rl = new Float32Array(RMAX), rc = new Uint8Array(RMAX); let rn = 0;
  const FMAX = 6, fa = new Float32Array(FMAX), ft = new Float32Array(FMAX), fl_ = new Float32Array(FMAX), fc = new Uint8Array(FMAX); let fn = 0;
  const QMAX = 64, qAt = new Float64Array(QMAX), qSt = new Uint8Array(QMAX), qX = new Float32Array(QMAX), qV = new Float32Array(QMAX), qC = new Uint8Array(QMAX), qK = new Uint8Array(QMAX); let qn = 0;     // delayed shells: no timers to clean up
  let rnt = 0; const reduced = () => !!P.reduced;

  /* colour table: each colour gets a glow sprite, a star-flare sprite, a vignette and a ring, built on first use */
  const CT = [], CMAP = new Map();
  function mk(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; }
  function rgbOf(s) { if (/^#[0-9a-f]{6}$/i.test(s)) return [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)]; const [c, q] = mk(1, 1); q.fillStyle = s; q.fillRect(0, 0, 1, 1); const d = q.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2]]; }
  function cid(s) {
    let i = CMAP.get(s); if (i !== undefined) return i; if (CT.length >= 60) return CT.length - 1 - ((Math.random() * 10) | 0);
    const rgb = rgbOf(s), c = rgb.join(','), e = { str: s, rgb, glow: null, star: null, vig: null, ring: null }; CT.push(e); CMAP.set(s, CT.length - 1); i = CT.length - 1;
    let [cc, q] = mk(48, 48), r = q.createRadialGradient(24, 24, 0, 24, 24, 24); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.18, 'rgba(' + c + ',0.95)'); r.addColorStop(0.5, 'rgba(' + c + ',0.3)'); r.addColorStop(1, 'rgba(' + c + ',0)'); q.fillStyle = r; q.fillRect(0, 0, 48, 48); e.glow = cc;
    [cc, q] = mk(64, 64); r = q.createRadialGradient(32, 32, 0, 32, 32, 14); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.3, 'rgba(' + c + ',0.7)'); r.addColorStop(1, 'rgba(' + c + ',0)'); q.fillStyle = r; q.fillRect(0, 0, 64, 64);
    q.globalCompositeOperation = 'lighter'; for (const a of [0, Math.PI / 2]) { q.save(); q.translate(32, 32); q.rotate(a); const l = q.createLinearGradient(-30, 0, 30, 0); l.addColorStop(0, 'rgba(' + c + ',0)'); l.addColorStop(0.5, 'rgba(255,255,255,0.95)'); l.addColorStop(1, 'rgba(' + c + ',0)'); q.fillStyle = l; q.beginPath(); q.moveTo(-30, 0); q.quadraticCurveTo(0, -1.4, 30, 0); q.quadraticCurveTo(0, 1.4, -30, 0); q.fill(); q.restore(); } e.star = cc;
    [cc, q] = mk(256, 256); r = q.createRadialGradient(128, 128, 0, 128, 128, 128); r.addColorStop(0, 'rgba(' + c + ',0)'); r.addColorStop(0.66, 'rgba(' + c + ',0)'); r.addColorStop(0.88, 'rgba(' + c + ',0.2)'); r.addColorStop(1, 'rgba(' + c + ',0.75)'); q.fillStyle = r; q.fillRect(0, 0, 256, 256); e.vig = cc;
    [cc, q] = mk(256, 256); r = q.createRadialGradient(128, 128, 0, 128, 128, 128); r.addColorStop(0.7, 'rgba(' + c + ',0)'); r.addColorStop(0.9, 'rgba(255,255,255,0.8)'); r.addColorStop(0.95, 'rgba(' + c + ',0.7)'); r.addColorStop(1, 'rgba(' + c + ',0)'); q.fillStyle = r; q.fillRect(0, 0, 256, 256); e.ring = cc;
    return i;
  }
  /* coin atlas: 16 rotation frames of a gold coin (face, rim, embossed ring, specular) */
  let COIN = null;
  function coinAtlas() {
    if (COIN) return COIN; COIN = []; const S = 44;
    for (let f = 0; f < 16; f++) {
      const [c, q] = mk(S, S), phi = f / 16 * TAU, w = Math.abs(Math.cos(phi)), R = 18; q.translate(S / 2, S / 2);
      if (w < 0.16) { const g1 = q.createLinearGradient(0, -R, 0, R); g1.addColorStop(0, '#ffe9a0'); g1.addColorStop(0.5, '#d89a1c'); g1.addColorStop(1, '#8a5200'); q.fillStyle = g1; q.fillRect(-2.6, -R, 5.2, R * 2); q.strokeStyle = 'rgba(70,30,0,.6)'; q.lineWidth = 0.8; q.strokeRect(-2.6, -R, 5.2, R * 2); }
      else { q.scale(w, 1); const g1 = q.createRadialGradient(-6, -7, 1, 0, 0, R); g1.addColorStop(0, '#fff6c8'); g1.addColorStop(0.45, '#ffd04a'); g1.addColorStop(1, '#c47a08'); q.fillStyle = g1; q.beginPath(); q.arc(0, 0, R, 0, TAU); q.fill(); q.strokeStyle = '#8a5200'; q.lineWidth = 1.6; q.stroke(); q.strokeStyle = 'rgba(255,240,170,.85)'; q.lineWidth = 1.1; q.beginPath(); q.arc(0, 0, R - 3.4, 0, TAU); q.stroke(); q.strokeStyle = 'rgba(120,60,0,.5)'; q.lineWidth = 1; q.beginPath(); q.arc(0, 0, R - 4.6, 0, TAU); q.stroke(); q.fillStyle = 'rgba(150,80,0,.55)'; q.fillRect(-2, -8, 4, 16); q.fillRect(-7, -2, 14, 4); q.fillStyle = 'rgba(255,248,210,.9)'; q.fillRect(-1.2, -7, 2.4, 14); q.fillRect(-6, -1.2, 12, 2.4); const sp = Math.cos(phi) > 0 ? 1 : -1; q.fillStyle = 'rgba(255,255,255,0.5)'; q.beginPath(); q.ellipse(-6 * sp, -8, 5, 2.4, -0.7, 0, TAU); q.fill(); }
      COIN.push(c);
    }
    return COIN;
  }

  function ensure() {
    if (cv) return true; cv = document.createElement('canvas'); cv.className = 'fxlayer'; cv.setAttribute('aria-hidden', 'true'); document.body.appendChild(cv); g = cv.getContext('2d'); fit(); addEventListener('resize', fit); return true;
  }
  function fit() { dpr = Math.min(window.devicePixelRatio || 1, 1.5); W = innerWidth; H = innerHeight; cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = W + 'px'; cv.style.height = H + 'px'; B1 = document.createElement('canvas'); B1.width = Math.max(2, Math.ceil(W / 6)); B1.height = Math.max(2, Math.ceil(H / 6)); b1 = B1.getContext('2d'); }
  const cap = () => gov.cap(MAX);
  function add(k, px, py, pvx, pvy, grav, dr, lf, r, c) {
    if (n >= cap()) return -1; const i = n++; x[i] = px; y[i] = py; vx[i] = pvx; vy[i] = pvy; gr[i] = grav; drag[i] = dr; life[i] = lf; maxl[i] = lf; rr[i] = r; rot[i] = 0; vr[i] = 0; ph[i] = Math.random() * 6.3; tr[i] = 0; ex[i] = 0; kind[i] = k; col[i] = c; die[i] = 0; bnc[i] = 0; return i;
  }
  function removeAt(i) { const l = --n; if (i !== l) for (let k = 0; k < FIELDS.length; k++) FIELDS[k][i] = FIELDS[k][l]; }
  const colOf = (cols, i) => cid(cols[i % cols.length]);

  /* ---------- effects ---------- */
  function burst(px, py, o) {
    if (reduced() || !ensure()) return; o = o || {}; const cols = o.colors || COLORS, q = 0.45 + 0.55 * gov.q, nn = Math.round((o.n || 30) * q), sp = o.speed || 5, life0 = o.life || 50, streak = o.style === 'streak' || sp >= 6.5;
    for (let i = 0; i < nn; i++) { const a = Math.random() * TAU, v = rnd(0.35, 1) * sp, k = add(streak ? K_STAR : K_DOT, px, py, Math.cos(a) * v, Math.sin(a) * v - (o.lift || 0), o.gravity === undefined ? 0.09 : o.gravity, 0.965, life0 * rnd(0.7, 1.2), rnd(1, 1.3) * (o.size || 2.4), colOf(cols, i)); if (k >= 0 && streak) tr[k] = 0.18; }
    add(K_PUFF, px, py, 0, 0, 0, 1, 12, (o.size || 2.4) * 14, cid(cols[0])); if (o.ring) ringAt(px, py, o.ring, cid(cols[0]));
    kick();
  }
  function ringAt(px, py, r, c) { if (rn >= RMAX) return; rx[rn] = px; ry[rn] = py; rR[rn] = r; rt[rn] = 0; rl[rn] = 34; rc[rn] = c; rn++; }
  function ring(px, py, o) { if (reduced() || !ensure()) return; o = o || {}; ringAt(px, py, o.r || 140, cid((o.colors || COLORS)[0])); kick(); }
  function shell(px, py, style, cols) {
    if (reduced() || !ensure()) return; cols = cols || SETS[(Math.random() * SETS.length) | 0]; style = style || STYLES[(Math.random() * STYLES.length) | 0]; const q = 0.55 + 0.45 * gov.q, c0 = cid(cols[0]), c1 = cid(cols[1 % cols.length]), gld = cid('#ffd98a');
    const keep = Math.min(1, q + 0.15);
    planStars(style, Math.random, (a, v, ls, trail, dieA, ci, tilt) => {
      if (Math.random() > keep) return; const c = style === 'willow' ? gld : (ci ? c1 : c0), vxs = Math.cos(a) * v, vys = Math.sin(a) * v * (tilt || 1);
      const k = add(K_STAR, px, py, vxs, vys, style === 'willow' ? 0.045 : 0.06, style === 'willow' ? 0.972 : 0.962, (style === 'willow' ? 95 : 52) * ls * rnd(0.85, 1.15), style === 'willow' ? 1.7 : 2.1, c); if (k >= 0) { tr[k] = trail; die[k] = dieA; ex[k] = c1; }
    });
    add(K_PUFF, px, py, 0, 0, 0, 1, 16, 70, c1); add(K_PUFF, px, py, 0, 0, 0, 1, 10, 120, c0); ringAt(px, py, style === 'ring' ? 150 : 100, c0);
    if (style === 'double' || style === 'peony') for (let i = 0; i < 18 * q; i++) { const a = Math.random() * TAU, v = rnd(0.8, 3.2); const k = add(K_STAR, px, py, Math.cos(a) * v, Math.sin(a) * v, 0.05, 0.96, rnd(36, 58), 1.6, c1); if (k >= 0) tr[k] = 0.1; }
    if (gov.q > 0.5 && P.fx) flash(cols[0], { ms: 420, alpha: 0.1 });
    kick();
  }
  function launch(px, vxx, vyy, style, cols) { if (!ensure()) return; const k = add(K_SHELL, px, H + 10, vxx, vyy, 0.14, 0.995, 44 + rnd(0, 12), 2.4, cid('#fff3b0')); if (k >= 0) { tr[k] = 1; ex[k] = STYLES.indexOf(style); die[k] = 3; col[k] = cid('#fff3b0'); bnc[k] = (SETS.indexOf(cols) + 1); } if (P.sfx && P.sfx.tick) P.sfx.tick(0.8 + Math.random() * 0.6); }
  function fireworks(count, o) {
    if (reduced() || !ensure()) return; o = o || {}; const gap = o.gap || 260, styles = o.styles || STYLES, now = clock();
    for (let i = 0; i < (count || 5); i++) { if (qn >= QMAX) break; qAt[qn] = now + i * gap + rnd(0, 120); qX[qn] = rnd(W * 0.15, W * 0.85); qV[qn] = rnd(9, 12.5); qC[qn] = (Math.random() * SETS.length) | 0; qK[qn] = i % 7 === 3 ? STYLES.indexOf('crackle') : STYLES.indexOf(styles[(Math.random() * styles.length) | 0]); qSt[qn] = 1; qn++; }
    kick();
  }
  function confetti(count, o) {
    if (reduced() || !ensure()) return; o = o || {}; const cols = o.colors || COLORS, nn = Math.round((count || 80) * (0.5 + 0.5 * gov.q));
    for (let i = 0; i < nn; i++) { const streamer = Math.random() < 0.22, k = add(streamer ? K_STREAM : K_PAPER, rnd(0, W), rnd(-80, -10), rnd(-1.4, 1.4), rnd(1, 4), 0.045, 0.985, 220 + rnd(0, 140), streamer ? rnd(9, 16) : rnd(4, 8), colOf(cols, (Math.random() * cols.length) | 0)); if (k >= 0) { rot[k] = rnd(0, 6); vr[k] = rnd(-0.2, 0.2); ex[k] = rnd(0.4, 1.3); } }
    kick();
  }
  function coins(count, o) {
    if (reduced() || !ensure()) return; o = o || {}; coinAtlas(); const nn = Math.round((count || 60) * (0.45 + 0.55 * gov.q)), cx = o.x === undefined ? W / 2 : o.x, spread = o.spread === undefined ? W * 0.45 : o.spread;
    for (let i = 0; i < nn; i++) { const k = add(K_COIN, cx + rnd(-spread, spread), rnd(-260, -20), rnd(-1.2, 1.2), rnd(1.5, 4.5), 0.16, 0.998, 260 + rnd(0, 160), rnd(0.7, 1.15), 0); if (k >= 0) { rot[k] = rnd(0, TAU); vr[k] = rnd(0.12, 0.32) * (Math.random() < 0.5 ? -1 : 1); } }
    kick();
  }
  function sparkles(count, o) {
    if (reduced() || !ensure()) return; o = o || {}; const cols = o.colors || ['#fff3b0', '#ffd15c', '#ffffff'], nn = Math.round((count || 60) * (0.5 + 0.5 * gov.q));
    for (let i = 0; i < nn; i++) { const k = add(K_GLIT, rnd(0, W), rnd(-40, H * 0.5), rnd(-0.3, 0.3), rnd(0.4, 1.5), 0.004, 0.99, rnd(120, 260), rnd(5, 12), colOf(cols, i)); if (k >= 0) ph[k] = rnd(0, 60); }
    kick();
  }
  function flash(color, o) {
    if (!ensure()) return; o = o || {}; if (fn >= FMAX) fn = FMAX - 1; const i = fn++; fc[i] = cid(color || '#ffd15c'); ft[i] = 0; fl_[i] = (o.ms || 520) / 16.667 * (reduced() ? 2 : 1); fa[i] = (o.alpha === undefined ? 0.3 : o.alpha) * (reduced() ? 0.4 : 1); kick();
  }
  /** sparkles from an element (a card, a piece, a chip stack) */
  function sparkle(elm, o) { if (!elm) return; const r = elm.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height / 2, Object.assign({ n: 24, speed: 4, ring: Math.max(r.width, r.height) * 0.9 }, o)); }

  /* ---------- loop ---------- */
  const clock = () => (manual ? simT : performance.now());
  const pre = [0, 0, 0, 0];
  function update(dt, now) {
    for (let k = qn - 1; k >= 0; k--) if (qAt[k] <= now) { const px = qX[k], v = qV[k], st = STYLES[qK[k]], cols = SETS[qC[k]]; qn--; if (k !== qn) { qAt[k] = qAt[qn]; qX[k] = qX[qn]; qV[k] = qV[qn]; qC[k] = qC[qn]; qK[k] = qK[qn]; qSt[k] = qSt[qn]; } launch(px, rnd(-0.6, 0.6), -v, st, cols); }
    for (let i = n - 1; i >= 0; i--) {
      let lf = life[i] - dt; const kd = kind[i];
      if (lf <= 0 || y[i] > H + 60 && kd !== K_COIN) {
        const da = die[i], px = x[i], py = y[i], c = col[i], c1 = ex[i], bx = bnc[i], st = ex[i]; removeAt(i);
        if (da === 3) shell(px, py, STYLES[st] || 'peony', SETS[bx - 1] || undefined);
        else if (da === 1) for (let q = 0; q < 6; q++) { const a = rnd(0, TAU), v = rnd(1.5, 4); const k = add(K_STAR, px, py, Math.cos(a) * v, Math.sin(a) * v, 0.04, 0.9, rnd(8, 16), 1.5, cid('#ffffff')); if (k >= 0) tr[k] = 0; }
        else if (da === 2) for (let q = 0; q < 7; q++) { const a = rnd(0, TAU), v = rnd(1, 2.8); add(K_STAR, px, py, Math.cos(a) * v, Math.sin(a) * v, 0.05, 0.94, rnd(18, 28), 1.4, c1 | 0); }
        continue;
      }
      life[i] = lf; const f = 1 - (1 - drag[i]) * dt; let vxx = vx[i] * f, vyy = vy[i] * f + gr[i] * dt;
      if (kd === K_PAPER || kd === K_STREAM) { vxx += Math.sin(now * 0.004 * ex[i] + ph[i]) * 0.07 * dt; rot[i] += vr[i] * dt; if (vyy > 2.4) vyy = 2.4; }
      else if (kd === K_COIN) { rot[i] += vr[i] * dt; if (y[i] > H - 14 && vyy > 0 && bnc[i] < 2) { vyy *= -0.42; vxx *= 0.8; bnc[i]++; y[i] = H - 14; } }
      else if (kd === K_GLIT) vxx += Math.sin(now * 0.002 + ph[i]) * 0.02 * dt;
      vx[i] = vxx; vy[i] = vyy; x[i] += vxx * dt; y[i] += vyy * dt;
      if (tr[i] > 0 && Math.random() < tr[i] * dt * (kd === K_SHELL ? 1 : 0.6)) { const k = add(K_GLIT, x[i], y[i], rnd(-0.3, 0.3), rnd(-0.2, 0.5), 0.03, 0.95, rnd(16, kd === K_SHELL ? 30 : 46), rr[i] * 1.2, col[i]); }
    }
    for (let i = rn - 1; i >= 0; i--) { rt[i] += dt; if (rt[i] >= rl[i]) { rn--; if (i !== rn) { rx[i] = rx[rn]; ry[i] = ry[rn]; rR[i] = rR[rn]; rt[i] = rt[rn]; rl[i] = rl[rn]; rc[i] = rc[rn]; } } }
    for (let i = fn - 1; i >= 0; i--) { ft[i] += dt; if (ft[i] >= fl_[i]) { fn--; if (i !== fn) { fa[i] = fa[fn]; ft[i] = ft[fn]; fl_[i] = fl_[fn]; fc[i] = fc[fn]; } } }
  }
  function render(now) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H); g.globalCompositeOperation = 'lighter'; let hot = 0;
    for (let i = 0; i < fn; i++) { const k = ft[i] / fl_[i], a = fa[i] * Math.sin(Math.min(1, k) * Math.PI) * (1 - k * 0.3); g.globalAlpha = Math.max(0, a); g.drawImage(CT[fc[i]].vig, 0, 0, W, H); }
    for (let i = 0; i < rn; i++) { const k = rt[i] / rl[i], e = 1 - Math.pow(1 - k, 2.4), r = rR[i] * e; g.globalAlpha = Math.pow(1 - k, 1.4) * 0.85; g.drawImage(CT[rc[i]].ring, rx[i] - r, ry[i] - r, r * 2, r * 2); }
    g.lineCap = 'round';
    for (let i = 0; i < n; i++) {
      const kd = kind[i], k = 1 - life[i] / maxl[i], e = CT[col[i]];
      if (kd === K_STAR || kd === K_SHELL) { const a = Math.min(1, (1 - k) * 1.8), r = rr[i] * (0.5 + 0.5 * (1 - k)); g.globalAlpha = a; g.strokeStyle = e.str; g.lineWidth = r; g.beginPath(); g.moveTo(x[i] - vx[i] * 2.4, y[i] - vy[i] * 2.4); g.lineTo(x[i], y[i]); g.stroke(); g.drawImage(e.glow, x[i] - r * 3.6, y[i] - r * 3.6, r * 7.2, r * 7.2); hot++; }
      else if (kd === K_DOT) { const r = rr[i] * (0.4 + 0.6 * (1 - k)); g.globalAlpha = Math.min(1, (1 - k) * 1.6); g.drawImage(e.glow, x[i] - r * 2.4, y[i] - r * 2.4, r * 4.8, r * 4.8); hot++; }
      else if (kd === K_GLIT) { const tw = 0.45 + 0.55 * Math.sin(now * 0.02 + ph[i] * 9 + i), r = rr[i] * (1 - k * 0.5) * (0.5 + tw * 0.6) * 2.2; g.globalAlpha = Math.max(0, Math.min(1, (1 - k) * 1.6) * tw); g.drawImage(e.star, x[i] - r, y[i] - r, r * 2, r * 2); }
      else if (kd === K_PUFF) { const r = rr[i] * (0.6 + k); g.globalAlpha = (1 - k) * (1 - k) * 0.6; g.drawImage(e.glow, x[i] - r, y[i] - r, r * 2, r * 2); }
    }
    g.globalCompositeOperation = 'source-over';
    for (let i = 0; i < n; i++) {
      const kd = kind[i]; if (kd !== K_PAPER && kd !== K_STREAM && kd !== K_COIN) continue; const k = 1 - life[i] / maxl[i], a = Math.min(1, (1 - k) * 2.2);
      if (kd === K_COIN) { const at = COIN || coinAtlas(), fr = (((rot[i] / TAU) % 1 + 1) % 1 * 16) | 0, s = 44 * rr[i] * 0.62; g.globalAlpha = a; g.drawImage(at[fr], x[i] - s / 2, y[i] - s / 2, s, s); if (fr === 0 || fr === 8) { g.globalCompositeOperation = 'lighter'; g.globalAlpha = a * 0.9; const sz = s * 1.4; g.drawImage(CT[cid('#fff3b0')].star, x[i] - sz / 2, y[i] - sz / 2, sz, sz); g.globalCompositeOperation = 'source-over'; } continue; }
      const cs = Math.cos(rot[i] * 2.3); g.globalAlpha = a;
      if (kd === K_PAPER) { g.save(); g.translate(x[i], y[i]); g.rotate(rot[i]); g.scale(1, cs); g.fillStyle = CT[col[i]].str; g.fillRect(-rr[i], -rr[i] * 0.5, rr[i] * 2, rr[i]); if (Math.abs(cs) > 0.8) { g.fillStyle = 'rgba(255,255,255,0.3)'; g.fillRect(-rr[i], -rr[i] * 0.5, rr[i] * 2, rr[i]); } g.restore(); }
      else { g.strokeStyle = CT[col[i]].str; g.lineWidth = 2.2; const L = rr[i], sw = Math.sin(rot[i] * 1.7) * L * 0.5; g.beginPath(); g.moveTo(x[i], y[i]); g.quadraticCurveTo(x[i] + sw, y[i] + L * 0.5, x[i] - sw * 0.4, y[i] + L); g.stroke(); }
    }
    g.globalAlpha = 1;
    if (hot > 12 && gov.q >= 0.5) { b1.globalCompositeOperation = 'copy'; b1.drawImage(cv, 0, 0, cv.width, cv.height, 0, 0, B1.width, B1.height); g.globalCompositeOperation = 'lighter'; g.globalAlpha = 0.55; g.drawImage(B1, 0, 0, W, H); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; }
  }
  const alive = () => n > 0 || rn > 0 || fn > 0 || qn > 0;
  function tick(now, ms) { update(clamp(ms / 16.667, 0.15, 2.5), now); render(now); }
  function loop(now) { raf = 0; if (!cv) return; if (autoQ) gov.sample(now - last); const ms = now - last; last = now; tick(now, ms); if (alive()) raf = requestAnimationFrame(loop); else { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height); } }
  function kick() { if (!raf && !manual) { last = performance.now(); raf = requestAnimationFrame(loop); } }
  function clear() { n = 0; rn = 0; fn = 0; qn = 0; if (raf) cancelAnimationFrame(raf); raf = 0; if (g) { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height); } }
  const debug = {
    manual(on) { manual = on !== false; if (manual && raf) { cancelAnimationFrame(raf); raf = 0; } },
    step(ms) { if (!manual) debug.manual(true); ensure(); let left = ms; while (left > 0) { const d = Math.min(16.667, left); simT += d; left -= d; if (left > 0) update(clamp(d / 16.667, 0.15, 2.5), simT); else tick(simT, d); } return { n }; },
    stats() { return { particles: n, rings: rn, flashes: fn, queued: qn, quality: gov.q, cap: cap() }; },
    setQuality(q) { if (q === 'auto') { autoQ = true; gov.unlock(); } else { autoQ = false; gov.lock(+q); } },
    bench(frames) { if (!manual) debug.manual(true); ensure(); let t = 0; for (let i = 0; i < frames; i++) { simT += 16.667; const a = performance.now(); update(1, simT); render(simT); t += performance.now() - a; } return { ms: t / frames, particles: n }; },
  };
  P.fx = { burst, confetti, fireworks, sparkle, shell, coins, sparkles, glitter: sparkles, flash, ring, clear, debug, STYLES, _pure: { createGovernor, planStars, STYLES, SETS } };
})();
