/* PARLOR - dragon.js : a procedural fire-breathing dragon, drawn entirely on a canvas (no images).
 *
 * The body is a chain of points that follows the head's path (so it slithers), drawn as a tapered tube with scales, dorsal spikes, legs and a
 * detailed head with horns, whiskers, a mane of flame and a jaw that opens when it breathes. The fire is a particle system with additive
 * blending (white, yellow, orange, red, then smoke). A stage is created per canvas:   const D = Parlor.dragon.create(canvas);
 *   D.fly({ path: 'swoop' | 'loop' | 'rise' | 'circle', dur: 3200, scale: 1, fire: [0.2, 0.8], alpha: 1 })  -> promise, resolved when the dragon has left
 *   D.wall(ms, strength)   a wall of flame along the bottom       D.fireball(x, y)   one bursting fireball       D.stop()   remove everything
 */
(function () {
  'use strict';
  const P = (window.Parlor = window.Parlor || {});
  const rnd = (a, b) => a + Math.random() * (b - a);
  const TAU = Math.PI * 2;

  /* pre-rendered flame sprites, one per age band (white-hot to smoke) */
  const SPR = (() => {
    const bands = [['255,255,235', '255,238,150'], ['255,236,150', '255,190,60'], ['255,170,50', '240,100,20'], ['240,90,25', '170,30,10'], ['150,30,10', '60,10,5'], ['70,60,60', '20,20,20']];
    return bands.map(([c1, c2], i) => { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'), gr = x.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(' + c1 + ',1)'); gr.addColorStop(0.35, 'rgba(' + c2 + ',' + (i === 5 ? 0.5 : 0.8) + ')'); gr.addColorStop(1, 'rgba(' + c2 + ',0)'); x.fillStyle = gr; x.fillRect(0, 0, 64, 64); return c; });
  })();

  function create(canvas) {
    const g = canvas.getContext('2d'); let W = 0, H = 0, dpr = 1, raf = 0, last = 0; const dragons = [], flames = [], walls = []; let dead = false;
    function fit() { dpr = Math.min(devicePixelRatio || 1, 1.5); const r = canvas.getBoundingClientRect(); W = Math.max(2, r.width); H = Math.max(2, r.height); canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    fit(); addEventListener('resize', fit);

    /* ---- paths: progress p in [0,1] -> a point; they start and end off-screen so the body glides in and out ---- */
    const PATHS = {
      swoop: (p) => ({ x: -0.18 * W + p * 1.4 * W, y: H * (0.5 + 0.28 * Math.sin(p * 6.3 * 1.1 + 0.4) * (1 - 0.3 * p)) }),
      loop: (p) => { const q = p * TAU * 1.15; const c = Math.min(1, p * 4); return { x: W * (0.1 + 0.8 * p) + Math.sin(q * 1.6) * W * 0.08, y: H * (0.5 - 0.3 * Math.sin(q * 0.9 + 0.5)) + Math.cos(q * 2.2) * H * 0.08 * c }; },
      rise: (p) => ({ x: W * (0.5 + 0.32 * Math.sin(p * 9) * (1 - p * 0.4)), y: H * (1.15 - 1.4 * p) }),
      circle: (p) => { const a = -1.2 + p * TAU * 1.6, r = Math.min(W, H) * (0.38 + 0.08 * Math.sin(p * 9)); const k = Math.min(1, Math.min(p, 1 - p) * 5); return { x: W * 0.5 + Math.cos(a) * r * 1.5 * k + (1 - k) * (p < 0.5 ? -W : W) * 0.6, y: H * 0.5 + Math.sin(a) * r * 0.7 * k - (1 - k) * H * 0.2 }; },
    };

    function fly(o) {
      o = o || {}; const d = { f: PATHS[o.path] || PATHS.swoop, dur: o.dur || 3200, t0: performance.now(), scale: (o.scale || 1), fire: o.fire === undefined ? [0.25, 0.75] : o.fire, alpha: o.alpha === undefined ? 1 : o.alpha, hist: [], hue: o.hue || 0, gold: o.gold || 0, strength: o.strength || 1, mouth: 0, ang: 0, res: null };
      const prom = new Promise((r) => { d.res = r; }); dragons.push(d); kick(); return prom;
    }
    function wall(ms, strength) { walls.push({ t0: performance.now(), ms: ms || 2000, k: strength || 1 }); kick(); return new Promise((r) => setTimeout(r, ms || 2000)); }
    function fireball(x, y) { for (let i = 0; i < 70; i++) { const a = rnd(0, TAU), v = rnd(1, 7); flames.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 1, life: rnd(26, 52), max: 52, s: rnd(10, 26), up: 0.07 }); } kick(); }
    function stop() { dead = true; dragons.splice(0).forEach((d) => d.res && d.res()); flames.length = 0; walls.length = 0; cancelAnimationFrame(raf); raf = 0; removeEventListener('resize', fit); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height); }
    function kick() { if (!raf && !dead) { last = performance.now(); raf = requestAnimationFrame(frame); } }

    /* ---- the dragon ---- */
    const N = 46;
    function spine(d, now) {
      const unit = 9.5 * d.scale * (Math.min(W, H) / 520 + 0.55), pts = [], h = d.hist;
      if (!h.length) return pts; let prev = h[h.length - 1], need = unit; pts.push({ x: prev.x, y: prev.y });
      for (let i = h.length - 2; i >= 0 && pts.length < N; i--) { const cur = h[i]; let dx = cur.x - prev.x, dy = cur.y - prev.y, seg = Math.hypot(dx, dy);
        while (seg >= need && pts.length < N) { const t = need / seg; prev = { x: prev.x + dx * t, y: prev.y + dy * t }; pts.push(prev); dx = cur.x - prev.x; dy = cur.y - prev.y; seg = Math.hypot(dx, dy); need = unit; }
        need -= seg; prev = cur; }
      while (pts.length < N) pts.push({ x: pts[pts.length - 1].x - Math.cos(d.ang) * unit, y: pts[pts.length - 1].y - Math.sin(d.ang) * unit });
      for (let k = 1; k < pts.length; k++) { const wob = Math.sin(now / 150 - k * 0.55) * k * 0.28 * d.scale, a = pts[k - 1], b = pts[k], dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1; pts[k] = { x: b.x - dy / L * wob, y: b.y + dx / L * wob }; }
      return pts;
    }
    function drawBody(d, pts, now) {
      const sc = d.scale * (Math.min(W, H) / 520 + 0.55), hue = d.hue;
      const col = (l, a) => 'hsla(' + (4 + hue) + ',82%,' + l + '%,' + a + ')';
      g.lineCap = 'round'; g.lineJoin = 'round'; const wAt = (i) => sc * (3 + 15 * Math.pow(1 - i / N, 0.75)) * (i < 4 ? 0.7 + i * 0.1 : 1);
      // legs (behind the body)
      [[0.24, 1], [0.27, -1], [0.55, 1], [0.58, -1]].forEach(([t, side]) => { const i = Math.min(N - 2, Math.round(t * N)), p = pts[i], q = pts[i + 1], dx = q.x - p.x, dy = q.y - p.y, L = Math.hypot(dx, dy) || 1, nx = -dy / L * side, ny = dx / L * side, w = wAt(i), sw = Math.sin(now / 160 + i) * 0.4;
        const kx = p.x + nx * w * 1.6 + dx / L * w * 0.6 * sw, ky = p.y + ny * w * 1.6 + dy / L * w * 0.6 * sw, fx = kx + nx * w * 1.1 - dx / L * w * 0.7, fy = ky + ny * w * 1.1 - dy / L * w * 0.7;
        g.strokeStyle = col(24, 1); g.lineWidth = w * 0.42; g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(kx, ky); g.lineTo(fx, fy); g.stroke(); g.strokeStyle = '#ffd15c'; g.lineWidth = 1.6 * sc; g.beginPath(); for (let c = -1; c <= 1; c++) { g.moveTo(fx, fy); g.lineTo(fx + nx * w * 0.5 + (dx / L) * c * w * 0.45, fy + ny * w * 0.5 + (dy / L) * c * w * 0.45); } g.stroke(); });
      // outline, body, belly gloss
      for (let i = N - 2; i >= 0; i--) { g.strokeStyle = 'rgba(30,4,4,.95)'; g.lineWidth = wAt(i) * 2 + 3 * sc; g.beginPath(); g.moveTo(pts[i].x, pts[i].y); g.lineTo(pts[i + 1].x, pts[i + 1].y); g.stroke(); }
      for (let i = N - 2; i >= 0; i--) { const t = i / N; g.strokeStyle = col(44 - t * 14 + (i % 4 === 0 ? 3 : 0), 1); g.lineWidth = wAt(i) * 2; g.beginPath(); g.moveTo(pts[i].x, pts[i].y); g.lineTo(pts[i + 1].x, pts[i + 1].y); g.stroke(); }
      for (let i = N - 2; i >= 0; i -= 1) { const a = pts[i], b = pts[i + 1], dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, off = wAt(i) * 0.55; g.strokeStyle = 'rgba(255,214,140,' + (0.5 - i / N * 0.35) + ')'; g.lineWidth = wAt(i) * 0.7; g.beginPath(); g.moveTo(a.x + dy / L * off, a.y - dx / L * off); g.lineTo(b.x + dy / L * off, b.y - dx / L * off); g.stroke(); }
      // scale chevrons
      g.strokeStyle = 'rgba(255,200,120,.45)'; g.lineWidth = 1.2 * sc; for (let i = 3; i < N - 2; i += 2) { const a = pts[i], b = pts[i + 1], dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L, w = wAt(i); g.beginPath(); g.moveTo(a.x + nx * w * 0.8, a.y + ny * w * 0.8); g.lineTo(a.x + dx / L * w * 0.5, a.y + dy / L * w * 0.5); g.lineTo(a.x - nx * w * 0.8, a.y - ny * w * 0.8); g.stroke(); }
      // dorsal spikes
      g.fillStyle = '#ffc94a'; g.strokeStyle = '#8a4a08'; g.lineWidth = 1 * sc; for (let i = 3; i < N - 3; i += 2) { const a = pts[i], b = pts[i + 1], dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, nx = dy / L, ny = -dx / L, w = wAt(i), hh = w * (1.0 - i / N * 0.5);
        g.beginPath(); g.moveTo(a.x + nx * w * 0.85 - dx / L * w * 0.3, a.y + ny * w * 0.85 - dy / L * w * 0.3); g.lineTo(a.x + nx * (w + hh) + dx / L * w * 0.7, a.y + ny * (w + hh) + dy / L * w * 0.7); g.lineTo(a.x + nx * w * 0.85 + dx / L * w * 0.5, a.y + ny * w * 0.85 + dy / L * w * 0.5); g.closePath(); g.fill(); g.stroke(); }
      // tail flame tuft
      const tl = pts[N - 1], tp = pts[N - 4]; g.save(); g.translate(tl.x, tl.y); g.rotate(Math.atan2(tl.y - tp.y, tl.x - tp.x)); g.fillStyle = '#ff9a2a'; g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(10 * sc, -9 * sc, 26 * sc, -2 * sc); g.quadraticCurveTo(14 * sc, 2 * sc, 28 * sc, 10 * sc); g.quadraticCurveTo(8 * sc, 10 * sc, 0, 0); g.fill(); g.restore();
    }
    function drawHead(d, pts, now) {
      const sc = d.scale * (Math.min(W, H) / 520 + 0.55), h = pts[0], ang = d.ang, open = d.mouth;
      g.save(); g.translate(h.x, h.y); g.rotate(ang); g.scale(sc * 0.95, sc * 0.95); const flip = Math.cos(ang) < 0 ? -1 : 1; g.scale(1, flip);
      // whiskers
      g.strokeStyle = '#ffd15c'; g.lineWidth = 2; g.lineCap = 'round'; [-1, 1].forEach((s) => { const w = Math.sin(now / 190 + s) * 6; g.beginPath(); g.moveTo(44, s * 5 - 4); g.bezierCurveTo(30, s * 24 + w, -10, s * 34 - w, -52, s * 26 + w); g.stroke(); });
      // mane of flame
      for (let i = 0; i < 6; i++) { const a = now / 120 + i; g.fillStyle = i % 2 ? '#ff7a1c' : '#ffb43a'; g.beginPath(); g.moveTo(-8 - i * 7, -14 - i * 0.6); g.quadraticCurveTo(-18 - i * 9, -34 - Math.sin(a) * 5, -34 - i * 10 - Math.cos(a) * 4, -22 - i * 1.2); g.quadraticCurveTo(-20 - i * 7, -16, -8 - i * 7, -8); g.fill(); }
      // horns
      const horn = (dx, dy, c) => { g.fillStyle = c; g.beginPath(); g.moveTo(-4 + dx, -16 + dy); g.bezierCurveTo(-22 + dx, -38 + dy, -40 + dx, -44 + dy, -62 + dx, -34 + dy); g.bezierCurveTo(-42 + dx, -36 + dy, -26 + dx, -28 + dy, -12 + dx, -10 + dy); g.closePath(); g.fill(); };
      horn(4, 4, '#a8620f'); horn(0, 0, '#ffd15c');
      // lower jaw (hinged at the back of the mouth)
      g.save(); g.translate(-8, 6); g.rotate(open); g.fillStyle = '#7c0f0c'; g.strokeStyle = '#2a0505'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, -2); g.lineTo(52, -2); g.bezierCurveTo(64, 0, 68, 8, 60, 12); g.bezierCurveTo(44, 20, 14, 22, -4, 14); g.closePath(); g.fill(); g.stroke();
      g.fillStyle = '#fff6df'; for (let i = 0; i < 5; i++) { g.beginPath(); g.moveTo(10 + i * 10, -2); g.lineTo(13 + i * 10, -9); g.lineTo(16 + i * 10, -2); g.fill(); } g.restore();
      // skull and snout
      const gr = g.createLinearGradient(0, -26, 0, 10); gr.addColorStop(0, '#ff6a3a'); gr.addColorStop(1, '#a01510'); g.fillStyle = gr; g.strokeStyle = '#2a0505'; g.lineWidth = 2.4; g.beginPath(); g.moveTo(-18, -14); g.bezierCurveTo(-4, -28, 24, -26, 46, -14); g.bezierCurveTo(58, -11, 68, -8, 70, -1); g.lineTo(46, 3); g.lineTo(-14, 8); g.bezierCurveTo(-24, 0, -24, -8, -18, -14); g.closePath(); g.fill(); g.stroke();
      g.fillStyle = '#fff6df'; for (let i = 0; i < 4; i++) { g.beginPath(); g.moveTo(16 + i * 11, 3.5 - i * 0.3); g.lineTo(19 + i * 11, 10); g.lineTo(22 + i * 11, 3); g.fill(); }
      // brow, eye, nostril
      g.strokeStyle = '#ffd15c'; g.lineWidth = 2.4; g.beginPath(); g.moveTo(10, -19); g.quadraticCurveTo(24, -26, 36, -17); g.stroke();
      g.save(); g.shadowColor = '#ffcc33'; g.shadowBlur = 14; g.fillStyle = '#ffe14d'; g.beginPath(); g.ellipse(24, -13, 6.5, 3.8, -0.28, 0, TAU); g.fill(); g.restore(); g.fillStyle = '#2a0505'; g.beginPath(); g.ellipse(25, -13, 1.6, 3.4, -0.28, 0, TAU); g.fill();
      g.fillStyle = '#2a0505'; g.beginPath(); g.ellipse(61, -6.5, 2.4, 1.6, 0.3, 0, TAU); g.fill();
      g.restore();
    }
    function mouthPos(d, pts) { const sc = d.scale * (Math.min(W, H) / 520 + 0.55) * 0.95, h = pts[0]; return { x: h.x + Math.cos(d.ang) * 66 * sc, y: h.y + Math.sin(d.ang) * 66 * sc }; }

    /* ---- fire ---- */
    function emit(x, y, ang, dt, scale) {
      const n = Math.max(1, Math.round(9 * dt)); for (let i = 0; i < n; i++) { const a = ang + rnd(-0.14, 0.14), v = rnd(6, 12) * scale, t = rnd(0, dt); flames.push({ x: x + Math.cos(a) * v * t + rnd(-2, 2), y: y + Math.sin(a) * v * t + rnd(-2, 2), vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: rnd(26, 52), max: 52, s: rnd(6, 14) * scale, up: 0.05, a: 0.8 }); }
    }
    function drawFlames(dt) {
      g.globalCompositeOperation = 'lighter';
      for (let i = flames.length - 1; i >= 0; i--) {
        const f = flames[i]; f.life -= dt; if (f.life <= 0) { flames.splice(i, 1); continue; } const k = 1 - f.life / f.max; f.vx *= 0.975; f.vy = f.vy * 0.975 - f.up * dt; f.x += f.vx * dt + Math.sin(f.life * 0.5 + i) * 0.6; f.y += f.vy * dt;
        const band = Math.min(5, Math.floor(k * 6)), r = f.s * (0.7 + k * 1.8); if (band === 5) { g.globalCompositeOperation = 'source-over'; g.globalAlpha = 0.18 * (1 - k); } else g.globalAlpha = Math.min(1, (1 - k) * 1.5) * 0.85 * (f.a || 1); g.drawImage(SPR[band], f.x - r, f.y - r, r * 2, r * 2); if (band === 5) g.globalCompositeOperation = 'lighter';
      }
      g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
    }

    function frame(now) {
      raf = 0; if (dead) return; const dt = Math.min(2.5, (now - last) / 16.67); last = now; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      for (let di = dragons.length - 1; di >= 0; di--) {
        const d = dragons[di], p = (now - d.t0) / d.dur; if (p >= 1.02) { dragons.splice(di, 1); d.res && d.res(); continue; }
        const pos = d.f(Math.max(0, Math.min(1, p))); const prev = d.hist[d.hist.length - 1]; if (!prev || Math.hypot(pos.x - prev.x, pos.y - prev.y) > 0.5) d.hist.push(pos); if (d.hist.length > 1400) d.hist.splice(0, 400);
        const a = d.hist[d.hist.length - 1], b = d.hist[Math.max(0, d.hist.length - 6)]; if (a !== b) d.ang = Math.atan2(a.y - b.y, a.x - b.x);
        const breathing = d.fire && p >= d.fire[0] && p <= d.fire[1]; d.mouth += ((breathing ? 0.42 : 0.07 + 0.05 * Math.sin(now / 200)) - d.mouth) * 0.2;
        g.globalAlpha = d.alpha; const pts = spine(d, now); if (pts.length > 4) { drawBody(d, pts, now); drawHead(d, pts, now); if (breathing) { const m = mouthPos(d, pts); emit(m.x, m.y, d.ang + 0.05, Math.max(0.6, dt) * d.strength, d.scale * 0.8 * (Math.min(W, H) / 520 + 0.55)); } } g.globalAlpha = 1;
      }
      for (let i = walls.length - 1; i >= 0; i--) { const w = walls[i], t = now - w.t0; if (t > w.ms) { walls.splice(i, 1); continue; } const env = Math.min(1, t / 350, (w.ms - t) / 500); const n = Math.round(W / 22 * env * w.k * Math.min(dt, 1.5)); for (let k = 0; k < n; k++) flames.push({ x: rnd(0, W), y: H + 8, vx: rnd(-0.6, 0.6), vy: -rnd(2.5, 6.5) * (0.6 + env * 0.6), life: rnd(30, 60), max: 60, s: rnd(9, 20), up: 0.04, a: 0.55 }); }
      drawFlames(dt); if (dragons.length || flames.length || walls.length) raf = requestAnimationFrame(frame); else g.clearRect(0, 0, W, H);
    }
    return { fly, wall, fireball, stop, fit, get busy() { return dragons.length > 0 || flames.length > 0 || walls.length > 0; } };
  }

  /** a ready-made full-screen overlay stage (fixed, never takes the mouse); returns the controller plus remove() */
  function overlay(z) {
    const c = document.createElement('canvas'); c.className = 'dragoncv'; c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:' + (z || 93); c.setAttribute('aria-hidden', 'true'); document.body.appendChild(c);
    const D = create(c); const stop = D.stop; D.stop = () => { stop(); c.remove(); }; return D;
  }
  P.dragon = { create, overlay };
})();
