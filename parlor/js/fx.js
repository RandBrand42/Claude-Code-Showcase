/* PARLOR - fx.js : a shared full-screen particle layer (bursts, confetti, fireworks, rings) used by every game for wins and celebrations.
 * One fixed canvas that never takes pointer events; the loop sleeps when no particles are alive. Respects reduced motion. */
(function () {
  'use strict';
  const P = (window.Parlor = window.Parlor || {});
  let cv = null, g = null, raf = 0, W = 0, H = 0, dpr = 1; const parts = [], rings = [];
  const rnd = (a, b) => a + Math.random() * (b - a);
  function ensure() {
    if (cv) return true; cv = document.createElement('canvas'); cv.className = 'fxlayer'; cv.setAttribute('aria-hidden', 'true'); document.body.appendChild(cv); g = cv.getContext('2d'); fit(); addEventListener('resize', fit); return true;
  }
  function fit() { dpr = Math.min(devicePixelRatio || 1, 1.5); W = innerWidth; H = innerHeight; cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = W + 'px'; cv.style.height = H + 'px'; }
  function loop() {
    raf = 0; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    for (let i = rings.length - 1; i >= 0; i--) { const r = rings[i]; r.t++; const k = r.t / r.life; if (k >= 1) { rings.splice(i, 1); continue; } g.globalAlpha = (1 - k) * 0.8; g.strokeStyle = r.c; g.lineWidth = 4 * (1 - k) + 1; g.beginPath(); g.arc(r.x, r.y, r.r * k, 0, 6.3); g.stroke(); }
    g.globalCompositeOperation = 'lighter';
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i]; p.life--; if (p.life <= 0 || p.y > H + 40) { parts.splice(i, 1); continue; }
      p.vx *= p.drag; p.vy = p.vy * p.drag + p.g; p.x += p.vx; p.y += p.vy; p.rot += p.vr; const k = p.life / p.max; g.globalAlpha = Math.min(1, k * 1.6);
      if (p.shape === 'paper') { g.globalCompositeOperation = 'source-over'; g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.scale(1, Math.cos(p.rot * 2.3)); g.fillStyle = p.c; g.fillRect(-p.r, -p.r * 0.5, p.r * 2, p.r); g.restore(); g.globalCompositeOperation = 'lighter'; }
      else { const r = p.r * (0.4 + 0.6 * k); const gr = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 2.4); gr.addColorStop(0, p.c); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.beginPath(); g.arc(p.x, p.y, r * 2.4, 0, 6.3); g.fill(); }
      if (p.trail && Math.random() < 0.5) parts.push({ x: p.x, y: p.y, vx: rnd(-0.3, 0.3), vy: rnd(-0.3, 0.3), g: 0.02, drag: 0.95, rot: 0, vr: 0, r: p.r * 0.5, c: p.c, life: 16, max: 16, shape: 'dot' });
      if (p.boom && p.life === 1) burst(p.x, p.y, { n: 46, colors: p.boom, speed: 5.5, life: 54, size: 3 });
    }
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
    if (parts.length || rings.length) raf = requestAnimationFrame(loop); else g.clearRect(0, 0, W, H);
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(loop); };
  const COLORS = ['#ffd15c', '#fff3b0', '#ff7a66', '#7fe8ff', '#c9a0ff', '#6ff0a6'];
  /** a radial burst at screen position (x, y) */
  function burst(x, y, o) {
    if (P.reduced || !ensure()) return; o = o || {}; const n = o.n || 30, cols = o.colors || COLORS;
    for (let i = 0; i < n; i++) { const a = Math.random() * 6.3, v = rnd(0.35, 1) * (o.speed || 5); parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - (o.lift || 0), g: o.gravity === undefined ? 0.09 : o.gravity, drag: 0.965, rot: 0, vr: 0, r: rnd(1.2, 1) * (o.size || 2.4), c: cols[(Math.random() * cols.length) | 0], life: (o.life || 50) * rnd(0.7, 1.2), max: (o.life || 50) * 1.2, shape: 'dot' }); }
    if (o.ring) rings.push({ x, y, r: o.ring, t: 0, life: 28, c: cols[0] });
    kick();
  }
  /** colourful paper falling from the top of the screen */
  function confetti(n, o) {
    if (P.reduced || !ensure()) return; o = o || {}; const cols = o.colors || COLORS;
    for (let i = 0; i < (n || 80); i++) parts.push({ x: rnd(0, W), y: rnd(-60, -10), vx: rnd(-1.4, 1.4), vy: rnd(1, 4), g: 0.05, drag: 0.99, rot: rnd(0, 6), vr: rnd(-0.18, 0.18), r: rnd(4, 8), c: cols[(Math.random() * cols.length) | 0], life: 200 + rnd(0, 120), max: 320, shape: 'paper' });
    kick();
  }
  /** shells that climb and burst */
  function fireworks(n, o) {
    if (P.reduced || !ensure()) return; o = o || {};
    for (let i = 0; i < (n || 5); i++) setTimeout(() => { if (!cv) return; const x = rnd(W * 0.15, W * 0.85), cols = [COLORS[(Math.random() * COLORS.length) | 0], '#fff']; parts.push({ x, y: H + 10, vx: rnd(-0.6, 0.6), vy: -rnd(9, 12.5), g: 0.14, drag: 0.995, rot: 0, vr: 0, r: 2.4, c: '#fff3b0', life: 44 + rnd(0, 12), max: 60, shape: 'dot', trail: true, boom: cols }); kick(); if (P.sfx && P.sfx.tick) P.sfx.tick(0.8 + Math.random() * 0.6); }, i * (o.gap || 260) + rnd(0, 120));
  }
  /** sparkles from an element (a card, a piece, a chip stack) */
  function sparkle(elm, o) { if (!elm) return; const r = elm.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height / 2, Object.assign({ n: 24, speed: 4, ring: Math.max(r.width, r.height) * 0.9 }, o)); }
  P.fx = { burst, confetti, fireworks, sparkle, clear() { parts.length = 0; rings.length = 0; } };
})();
