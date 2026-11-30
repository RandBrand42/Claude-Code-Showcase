/* CARTOGRAPH - render.js : the map on a single <canvas>. Pan/zoom camera, level of detail by zoom, light and dark palettes,
 * crisp at devicePixelRatio. World coordinates are metres (x east, y south); the camera is { cx, cy, s } with s in pixels per metre. */
(function () {
  'use strict';
  window.Cg = window.Cg || {};
  const CLS = { MOTORWAY: 0, PRIMARY: 1, SECONDARY: 2, TERTIARY: 3, RESIDENTIAL: 4, LINK: 5 };
  const WIDTH_M = [24, 16, 13, 10, 8, 8], MIN_PX = [3.2, 2.6, 2.1, 1.7, 1.3, 1.6], DRAW_ORDER = [4, 3, 2, 1, 5, 0];

  const PAL = {
    light: {
      land: '#f1efe9', sea: '#a9d0e6', seaLine: '#8bbbd6', park: '#cde5bf', parkLine: '#b5d3a5', district: ['#ece9e0', '#f1efe9'],
      bldg: '#dedad1', bldgSide: '#c9c4b8', bldgRoof: '#ebe8e0', bldgEdge: '#cbc6ba', ind: '#d5d3cc', com: '#e2d9cf',
      road: ['#e6a93b', '#ffffff', '#ffffff', '#ffffff', '#fbfaf7', '#f7f5ee'], casing: ['#b97a14', '#c7cdd4', '#cfd5db', '#d7dbe0', '#dcdfe3', '#d4d8dd'],
      bridge: '#8c96a1', label: '#4f5b68', labelHalo: 'rgba(255,255,255,.85)', district_label: 'rgba(60,72,88,.42)', water_label: '#4a86a8', park_label: '#4d7a46',
      car: ['#243447', '#9a5a12', '#8f1f2b'], carOutline: 'rgba(255,255,255,.9)', carStop: '#d3404a', sig: ['#2ecc71', '#f0b429', '#e5484d'],
      accent: '#0b7fc4', routeCase: '#ffffff', route: '#1a73e8', alt: '#7f8c9b', altCase: '#ffffff', search: ['#7b4dff', '#e8710a'], marker: '#1a73e8', markerB: '#d93025',
      iso: ['#18b890', '#2aa5df', '#6c7cf0', '#a266e6'], isoLine: ['#0e8f70', '#1c85b8', '#4d5cd1', '#7c47c2'], traffic: ['#27ae60', '#e9b800', '#f07f1c', '#d92b3a', '#7b0f1d'], hover: 'rgba(26,115,232,.28)',
    },
    dark: {
      land: '#0e1520', sea: '#09263a', seaLine: '#0f3a57', park: '#10301f', parkLine: '#174229', district: ['#101926', '#0e1520'],
      bldg: '#1d2b3d', bldgSide: '#111b28', bldgRoof: '#2a3b52', bldgEdge: '#0b1119', ind: '#212d3b', com: '#243750',
      road: ['#c8962f', '#5b6f86', '#4a5b6f', '#3b4a5b', '#2c3846', '#35465a'], casing: ['#4a3410', '#0c121a', '#0c121a', '#0c121a', '#0c121a', '#0c121a'],
      bridge: '#8fa3b8', label: '#a3b4c6', labelHalo: 'rgba(10,15,22,.88)', district_label: 'rgba(170,190,210,.34)', water_label: '#4a7da0', park_label: '#5c9a6b',
      car: ['#f4f9ff', '#ffd27a', '#ffffff'], carOutline: 'rgba(5,10,18,.85)', carStop: '#ff5d6c', sig: ['#35e08a', '#ffc83d', '#ff4d5e'],
      accent: '#4cc2ff', routeCase: '#06121f', route: '#4cc2ff', alt: '#7d90a6', altCase: '#06121f', search: ['#b18cff', '#ffb454'], marker: '#4cc2ff', markerB: '#ff6b7a',
      iso: ['#2dd4a3', '#4cc9f0', '#7b8cff', '#b77cff'], isoLine: ['#2dd4a3', '#4cc9f0', '#7b8cff', '#b77cff'], traffic: ['#2fd37c', '#f4c430', '#ff8a3d', '#ff4d5e', '#c1122f'], hover: 'rgba(76,194,255,.3)',
    },
  };

  function create(canvas, S) {
    const ctx = canvas.getContext('2d'), cam = S.cam;
    let W = 1, H = 1, dpr = 1, city = null, prep = null;
    const cache = { text: new Map() };

    function resize() {
      const r = canvas.getBoundingClientRect(); dpr = Math.min(window.devicePixelRatio || 1, 3);
      W = Math.max(1, r.width); H = Math.max(1, r.height);
      const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
      if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
      S.dirty = true;
    }

    function setCity(c, g) {
      city = c;
      const segs = [[], [], [], [], [], []], seen = new Uint8Array(c.m);
      for (let e = 0; e < c.m; e++) { if (seen[e]) continue; seen[e] = 1; if (c.rev[e] >= 0) seen[c.rev[e]] = 1; segs[c.cls[e]].push(e); }
      const sigs = []; for (let v = 0; v < c.n; v++) if (c.signal[v]) sigs.push(v);
      // spatial grids for hit testing
      const CELL = 100, eg = new Map(), ng = new Map();
      for (const list of segs) for (const e of list) {
        const a = c.from[e], b = c.to[e];
        for (let cx = Math.floor(Math.min(c.x[a], c.x[b]) / CELL); cx <= Math.floor(Math.max(c.x[a], c.x[b]) / CELL); cx++) for (let cy = Math.floor(Math.min(c.y[a], c.y[b]) / CELL); cy <= Math.floor(Math.max(c.y[a], c.y[b]) / CELL); cy++) { const k = cx * 4096 + cy; let l = eg.get(k); if (!l) eg.set(k, l = []); l.push(e); }
      }
      for (let v = 0; v < c.n; v++) { const k = Math.floor(c.x[v] / CELL) * 4096 + Math.floor(c.y[v] / CELL); let l = ng.get(k); if (!l) ng.set(k, l = []); l.push(v); }
      prep = { segs, sigs, eg, ng, CELL, bY: new Float32Array(c.buildings.n) };
      for (let i = 0; i < c.buildings.n; i++) prep.bY[i] = (c.buildings.pts[i * 8 + 1] + c.buildings.pts[i * 8 + 5]) / 2;
      S.dirty = true;
    }
    const sx = (x) => (x - cam.cx) * cam.s + W / 2, sy = (y) => (y - cam.cy) * cam.s + H / 2;
    const wx = (px) => (px - W / 2) / cam.s + cam.cx, wy = (py) => (py - H / 2) / cam.s + cam.cy;

    function nearestEdge(px, py, maxPx) {
      if (!prep) return null;
      const x = wx(px), y = wy(py), rad = maxPx / cam.s, CELL = prep.CELL; let best = -1, bd = rad;
      for (let cx = Math.floor((x - rad) / CELL); cx <= Math.floor((x + rad) / CELL); cx++) for (let cy = Math.floor((y - rad) / CELL); cy <= Math.floor((y + rad) / CELL); cy++) {
        const l = prep.eg.get(cx * 4096 + cy); if (!l) continue;
        for (const e of l) {
          if (!S.visibleClass(city.cls[e])) continue;
          const a = city.from[e], b = city.to[e], dx = city.x[b] - city.x[a], dy = city.y[b] - city.y[a], l2 = dx * dx + dy * dy;
          let t = l2 ? ((x - city.x[a]) * dx + (y - city.y[a]) * dy) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
          const d = Math.hypot(city.x[a] + dx * t - x, city.y[a] + dy * t - y) - WIDTH_M[city.cls[e]] / 2 * 0.5;
          if (d < bd) { bd = d; best = e; }
        }
      }
      return best < 0 ? null : best;
    }
    function nearestNode(px, py, ground) {
      if (!prep) return -1;
      const x = wx(px), y = wy(py), CELL = prep.CELL; let best = -1, bd = Infinity;
      for (let ring = 1; ring <= 12 && best < 0; ring++) for (let cx = Math.floor(x / CELL) - ring; cx <= Math.floor(x / CELL) + ring; cx++) for (let cy = Math.floor(y / CELL) - ring; cy <= Math.floor(y / CELL) + ring; cy++) {
        const l = prep.ng.get(cx * 4096 + cy); if (!l) continue;
        for (const v of l) { if (ground && city.nodeLayer[v] !== 0) continue; const d = (city.x[v] - x) ** 2 + (city.y[v] - y) ** 2; if (d < bd) { bd = d; best = v; } }
      }
      return best;
    }

    function fit(animate) {
      const pad = W < 700 ? 20 : 40, availH = H - (S.insetBottom || 0);
      const il = S.insetLeft || 0, ir = S.insetRight || 0, s = Math.min((W - pad * 2 - il - ir) / city.w, (availH - pad * 2) / (city.h * 0.86));
      S.flyTo(city.w / 2 - (il - ir) / 2 / s, city.h * 0.47 + (S.insetBottom || 0) / 2 / s, s, animate);
    }

    // ---------------------------------------------------------------- drawing
    function pathPoly(arr, close) { const n = arr.length / 2; if (!n) return; ctx.moveTo(sx(arr[0]), sy(arr[1])); for (let i = 1; i < n; i++) ctx.lineTo(sx(arr[2 * i]), sy(arr[2 * i + 1])); if (close) ctx.closePath(); }

    function drawBase(P) {
      const s = cam.s, c = city, vx0 = wx(-50), vx1 = wx(W + 50), vy0 = wy(-50), vy1 = wy(H + 50);
      ctx.fillStyle = P.land; ctx.fillRect(0, 0, W, H);
      // districts: faint alternating tint
      if (S.layers.labels) {
        c.districts.forEach((d, i) => { ctx.beginPath(); pathPoly(d.poly, true); ctx.fillStyle = P.district[i % 2]; ctx.fill(); });
      }
      // parks
      ctx.fillStyle = P.park; ctx.strokeStyle = P.parkLine; ctx.lineWidth = 1;
      for (const p of c.parks) { ctx.beginPath(); pathPoly(p.poly, true); ctx.fill(); ctx.stroke(); }
      // water
      ctx.fillStyle = P.sea; ctx.strokeStyle = P.seaLine; ctx.lineWidth = Math.max(1, 3 * s);
      ctx.beginPath(); pathPoly(c.water.sea, true); ctx.fill(); ctx.stroke();
      ctx.beginPath(); pathPoly(c.water.river, true); ctx.fill(); ctx.stroke();
      // buildings
      if (S.layers.buildings && s > 0.14) {
        const B = c.buildings, pts = B.pts, by = prep.bY;
        let lo = 0, hi = B.n; const yMin = vy0 - 90; while (lo < hi) { const mid = (lo + hi) >> 1; if (by[mid] < yMin) lo = mid + 1; else hi = mid; }
        const ext = s > 0.5, k = Math.min(0.55, (s - 0.3) * 0.5) * 0.9;
        const idx = []; for (let i = lo; i < B.n && by[i] <= vy1 + 40; i++) { const x = pts[i * 8]; if (x > vx0 - 60 && x < vx1 + 60) idx.push(i); }
        if (!ext) {
          // many small sub-paths in one fill are slow to rasterise, so fill in chunks of 120 footprints
          for (let ty = 0; ty < 4; ty++) {
            ctx.fillStyle = ty === 2 ? P.ind : ty === 1 ? P.com : ty === 3 ? P.bldgSide : P.bldg; let cnt = 0; ctx.beginPath();
            for (const i of idx) {
              if (B.t[i] !== ty) continue; const o = i * 8; ctx.moveTo(sx(pts[o]), sy(pts[o + 1])); ctx.lineTo(sx(pts[o + 2]), sy(pts[o + 3])); ctx.lineTo(sx(pts[o + 4]), sy(pts[o + 5])); ctx.lineTo(sx(pts[o + 6]), sy(pts[o + 7])); ctx.closePath();
              if (++cnt === 120) { ctx.fill(); ctx.beginPath(); cnt = 0; }
            }
            if (cnt) ctx.fill();
          }
        } else {
          // slightly extruded: each building is a wall block plus a roof shifted up by its height; painter's order is south to north
          ctx.lineJoin = 'round';
          for (const i of idx) {
            const o = i * 8, h = B.h[i] * k * s * 0.55 + 0.5, X = [sx(pts[o]), sx(pts[o + 2]), sx(pts[o + 4]), sx(pts[o + 6])], Y = [sy(pts[o + 1]), sy(pts[o + 3]), sy(pts[o + 5]), sy(pts[o + 7])];
            ctx.fillStyle = P.bldgSide; ctx.beginPath();
            ctx.moveTo(X[0], Y[0]); ctx.lineTo(X[1], Y[1]); ctx.lineTo(X[2], Y[2]); ctx.lineTo(X[3], Y[3]); ctx.lineTo(X[3], Y[3] - h); ctx.lineTo(X[2], Y[2] - h); ctx.lineTo(X[1], Y[1] - h); ctx.lineTo(X[0], Y[0] - h); ctx.closePath(); ctx.fill();
            ctx.beginPath(); ctx.moveTo(X[0], Y[0] - h); ctx.lineTo(X[1], Y[1] - h); ctx.lineTo(X[2], Y[2] - h); ctx.lineTo(X[3], Y[3] - h); ctx.closePath();
            ctx.fillStyle = B.t[i] === 1 ? P.bldgRoof : B.t[i] === 2 ? P.ind : B.t[i] === 3 ? P.bldgSide : P.bldgRoof; ctx.fill(); ctx.strokeStyle = P.bldgEdge; ctx.lineWidth = 0.6; ctx.stroke();
          }
        }
      }
    }

    function roadVisible(cls) { return S.visibleClass(cls); }

    function drawIsochrone(P) {
      const iso = S.iso; if (!iso || !S.layers.iso) return;
      for (let L = iso.rings.length - 1; L >= 0; L--) {
        ctx.beginPath(); for (const r of iso.rings[L]) pathPoly(r, true);
        ctx.fillStyle = hexA(P.iso[L], [0.3, 0.2, 0.14, 0.1][L]); ctx.fill('evenodd');
        ctx.lineWidth = 1.6; ctx.strokeStyle = hexA(P.isoLine[L], 0.95); ctx.lineJoin = 'round'; ctx.stroke();
      }
    }

    function drawRoads(P) {
      const s = cam.s, c = city, vx0 = wx(-30), vx1 = wx(W + 30), vy0 = wy(-30), vy1 = wy(H + 30);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (let pass = 0; pass < 2; pass++) {
        for (const cls of DRAW_ORDER) {
          if (!roadVisible(cls)) continue;
          const w = Math.max(MIN_PX[cls], WIDTH_M[cls] * s * 0.9), list = prep.segs[cls];
          ctx.beginPath();
          for (let i = 0; i < list.length; i++) {
            const e = list[i], a = c.from[e], b = c.to[e], ax = c.x[a], ay = c.y[a], bx = c.x[b], by = c.y[b];
            if ((ax < vx0 && bx < vx0) || (ax > vx1 && bx > vx1) || (ay < vy0 && by < vy0) || (ay > vy1 && by > vy1)) continue;
            if (pass === 0 || !c.bridge[e]) { ctx.moveTo(sx(ax), sy(ay)); ctx.lineTo(sx(bx), sy(by)); }
          }
          if (pass === 0) { ctx.strokeStyle = P.casing[cls]; ctx.lineWidth = w + Math.min(2.6, 1.2 + w * 0.12); } else { ctx.strokeStyle = P.road[cls]; ctx.lineWidth = w; }
          ctx.stroke();
          if (pass === 1) { // bridge decks: lighter casing so they read as raised
            ctx.beginPath(); let any = false;
            for (let i = 0; i < list.length; i++) { const e = list[i]; if (!c.bridge[e]) continue; const a = c.from[e], b = c.to[e]; any = true; ctx.moveTo(sx(c.x[a]), sy(c.y[a])); ctx.lineTo(sx(c.x[b]), sy(c.y[b])); }
            if (any) { ctx.strokeStyle = P.bridge; ctx.lineWidth = w + Math.min(3.5, 2 + w * 0.2); ctx.lineCap = 'butt'; ctx.stroke(); ctx.strokeStyle = P.road[cls]; ctx.lineWidth = w; ctx.stroke(); ctx.lineCap = 'round'; }
          }
        }
      }
    }

    function drawTraffic(P) {
      const sim = S.sim; if (!sim || !S.layers.traffic) return;
      const s = cam.s, c = city, vx0 = wx(-30), vx1 = wx(W + 30), vy0 = wy(-30), vy1 = wy(H + 30);
      const buckets = [[], [], [], [], []], showMinor = s > 0.32, off = Math.min(3.2, Math.max(0, 5 * s)) ;
      for (let e = 0; e < c.m; e++) {
        const cls = c.cls[e]; if (!roadVisible(cls)) continue; if (cls >= 3 && cls !== 5 && !showMinor) continue;
        const a = c.from[e], b = c.to[e], ax = c.x[a], ay = c.y[a], bx = c.x[b], by = c.y[b];
        if ((ax < vx0 && bx < vx0) || (ax > vx1 && bx > vx1) || (ay < vy0 && by < vy0) || (ay > vy1 && by > vy1)) continue;
        let bk;
        if (sim.closed[e]) bk = 4; else { const r = sim.edgeRatio(e); bk = r > 0.78 ? 0 : r > 0.55 ? 1 : r > 0.3 ? 2 : 3; if (bk === 0 && cls >= 2) continue; }
        buckets[bk].push(e);
      }
      ctx.lineCap = 'butt';
      for (let bk = 0; bk < 5; bk++) {
        const list = buckets[bk]; if (!list.length) continue; ctx.beginPath();
        for (const e of list) {
          const a = c.from[e], b = c.to[e], ux = sim.eux[e], uy = sim.euy[e], o = c.rev[e] >= 0 ? off : 0;
          ctx.moveTo(sx(c.x[a]) - uy * o, sy(c.y[a]) + ux * o); ctx.lineTo(sx(c.x[b]) - uy * o, sy(c.y[b]) + ux * o);
        }
        ctx.strokeStyle = P.traffic[bk]; ctx.lineWidth = bk === 0 ? Math.max(1.1, Math.min(2.0, 2 * s + 0.8)) : Math.max(1.6, Math.min(3.6, 3.4 * s + 1.2)); ctx.globalAlpha = bk === 0 ? 0.5 : 0.9; ctx.stroke(); ctx.globalAlpha = 1;
      }
      ctx.lineCap = 'round';
    }

    function drawRouteLayer(P) {
      const c = city, line = (edges, color, caseColor, w, alpha) => {
        if (!edges || !edges.length) return;
        ctx.beginPath(); ctx.moveTo(sx(c.x[c.from[edges[0]]]), sy(c.y[c.from[edges[0]]]));
        for (const e of edges) ctx.lineTo(sx(c.x[c.to[e]]), sy(c.y[c.to[e]]));
        ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.globalAlpha = alpha; ctx.strokeStyle = caseColor; ctx.lineWidth = w + 4; ctx.stroke(); ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke(); ctx.globalAlpha = 1;
      };
      const R = S.route; if (!R) return;
      const w = Math.max(4.5, Math.min(11, 12 * cam.s + 3));
      R.options.forEach((o, i) => { if (i !== R.sel) line(o.edges, P.alt, P.altCase, w * 0.8, 0.85); });
      line(R.options[R.sel].edges, P.route, P.routeCase, w, 1);
      if (S.hoverStep != null && R.dir) {
        const st = R.dir.steps[S.hoverStep]; if (st) { ctx.beginPath(); ctx.arc(sx(st.x), sy(st.y), 10, 0, 6.3); ctx.fillStyle = P.hover; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = P.route; ctx.stroke(); }
      }
    }

    function drawSearch(P, now) {
      const A = S.search; if (!A) return;
      const c = city, el = (now - A.t0) / A.dur, p = Math.min(1, el), eased = 1 - Math.pow(1 - p, 2.2);
      let fade = 1; if (p >= 1 && !S.holdSearch) { fade = 1 - (now - A.t0 - A.dur - 1200) / 1600; if (fade <= 0) { S.search = null; S.dirty = true; if (S.onSearchDone) S.onSearchDone(true); return; } fade = Math.min(1, fade); S.dirty = true; }
      ctx.save();
      const dot = (list, col, upto) => {
        if (!list || !list.length) return; const n = Math.floor(list.length * upto); if (!n) return;
        const r = Math.max(2.3, Math.min(5, 1.4 + cam.s * 7)), split = Math.floor(n * 0.7);
        ctx.fillStyle = col; ctx.globalAlpha = fade * 0.5; ctx.beginPath();
        for (let i = 0; i < split; i++) { const v = list[i], x = sx(c.x[v]), y = sy(c.y[v]); ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, 6.2832); }
        ctx.fill(); ctx.globalAlpha = fade * 0.92; ctx.beginPath();
        for (let i = split; i < n; i++) { const v = list[i], x = sx(c.x[v]), y = sy(c.y[v]); ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, 6.2832); }
        ctx.fill();
        // the frontier: the most recently settled nodes get a ring
        const f0 = Math.max(0, n - Math.max(8, Math.floor(list.length * 0.03)));
        ctx.globalAlpha = fade; ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.beginPath();
        for (let i = f0; i < n; i++) { const v = list[i], x = sx(c.x[v]), y = sy(c.y[v]); ctx.moveTo(x + r * 2.1, y); ctx.arc(x, y, r * 2.1, 0, 6.2832); }
        ctx.stroke();
      };
      if (A.kind === 'ch') { dot(A.f, P.search[0], eased); dot(A.b, P.search[1], eased); } else dot(A.order, P.search[0], eased);
      ctx.restore(); S.searchProgress = p; if (p >= 1 && !A.done) { A.done = true; if (S.onSearchDone) S.onSearchDone(); }
      if (p < 1) S.dirty = true;
    }

    function drawCars(P) {
      const sim = S.sim; if (!sim || !S.layers.cars) return;
      const s = cam.s, c = city, N = sim.N, long = s > 0.8, vx0 = wx(-20), vx1 = wx(W + 20), vy0 = wy(-20), vy1 = wy(H + 20);
      const groups = [[], [], []];
      for (let i = 0; i < N; i++) {
        if (sim.state[i] !== 1) continue;
        const e = sim.edge[i], p = sim.pos[i], lanes2 = c.lanes[e] > 1, off = lanes2 ? 1.9 + 3.3 * sim.lane[i] : 2.2, ux = sim.eux[e], uy = sim.euy[e];
        const x = c.x[c.from[e]] + ux * p - uy * off, y = c.y[c.from[e]] + sim.euy[e] * p + ux * off;
        if (x < vx0 || x > vx1 || y < vy0 || y > vy1) continue;
        const v = sim.vel[i], lim = c.speed[e] * sim.slow[e];
        groups[v < 0.6 ? 2 : v < lim * 0.45 ? 1 : 0].push(x, y, ux, uy);
      }
      for (let gi = 0; gi < 3; gi++) {
        const g = groups[gi]; if (!g.length) continue; ctx.fillStyle = P.car[gi]; ctx.beginPath();
        if (long) { const hl = Math.max(2.9, 2.5 * s), hw = Math.max(1.4, 1.15 * s); for (let k = 0; k < g.length; k += 4) { const px = sx(g[k]), py = sy(g[k + 1]), ux = g[k + 2], uy = g[k + 3]; ctx.moveTo(px - ux * hl - uy * hw, py - uy * hl + ux * hw); ctx.lineTo(px + ux * hl - uy * hw, py + uy * hl + ux * hw); ctx.lineTo(px + ux * hl + uy * hw, py + uy * hl - ux * hw); ctx.lineTo(px - ux * hl + uy * hw, py - uy * hl - ux * hw); ctx.closePath(); } }
        else { const r = s > 0.25 ? 1.6 : s > 0.1 ? 1.25 : 0.95; for (let k = 0; k < g.length; k += 4) ctx.rect(sx(g[k]) - r, sy(g[k + 1]) - r, r * 2, r * 2); }
        if (long) { ctx.lineWidth = 1.2; ctx.strokeStyle = P.carOutline; ctx.stroke(); }
        ctx.fill();
      }
      // signals
      if (s > 0.55) {
        for (const v of prep.sigs) {
          const x = sx(c.x[v]), y = sy(c.y[v]); if (x < -10 || x > W + 10 || y < -10 || y > H + 10) continue;
          const t = sim.t, r = Math.min(4, 1.2 + s * 2.2), st0 = sim.signalState(v, 0, t), st1 = sim.signalState(v, 1, t);
          ctx.fillStyle = P.sig[st0]; ctx.fillRect(x - r * 1.6, y - r * 0.5, r * 1.2, r); ctx.fillStyle = P.sig[st1]; ctx.fillRect(x + r * 0.4, y - r * 0.5, r * 1.2, r);
        }
      }
    }

    function drawIncidents(P) {
      const sim = S.sim; if (!sim) return;
      for (const inc of sim.incidents) {
        const x = sx(inc.x), y = sy(inc.y); if (x < -30 || x > W + 30 || y < -30 || y > H + 30) continue;
        const closed = inc.type === 'closed', col = closed ? P.traffic[3] : P.traffic[2], r = 11;
        ctx.save(); ctx.translate(x, y); ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 6; ctx.fillStyle = col; ctx.beginPath();
        ctx.moveTo(0, -r - 5); ctx.lineTo(r + 3, r - 2); ctx.lineTo(-r - 3, r - 2); ctx.closePath(); ctx.fill(); ctx.shadowBlur = 0;
        ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.fillStyle = '#fff'; ctx.font = '700 13px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(closed ? '×' : '!', 0, 2); ctx.restore();
      }
    }

    function marker(x, y, col, label) {
      ctx.save(); ctx.translate(x, y); ctx.shadowColor = 'rgba(0,0,0,.4)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.bezierCurveTo(-14, -16, -13, -33, 0, -33); ctx.bezierCurveTo(13, -33, 14, -16, 0, 0); ctx.fillStyle = col; ctx.fill(); ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.fillStyle = '#fff'; ctx.font = '700 12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, 0, -21); ctx.restore();
    }
    function drawMarkers(P) {
      const c = city;
      if (S.iso && S.layers.iso) { const v = S.iso.origin, x = sx(c.x[v]), y = sy(c.y[v]); ctx.beginPath(); ctx.arc(x, y, 8, 0, 6.3); ctx.fillStyle = P.accent; ctx.fill(); ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.beginPath(); ctx.arc(x, y, 14 + 3 * Math.sin(performance.now() / 300), 0, 6.3); ctx.lineWidth = 1.5; ctx.strokeStyle = P.accent; ctx.globalAlpha = 0.6; ctx.stroke(); ctx.globalAlpha = 1; }
      if (S.A != null) marker(sx(c.x[S.A]), sy(c.y[S.A]), P.marker, 'A');
      if (S.B != null) marker(sx(c.x[S.B]), sy(c.y[S.B]), P.markerB, 'B');
    }

    // ---------------------------------------------------------------- labels
    function textW(font, str) { const k = font + '|' + str; let w = cache.text.get(k); if (w === undefined) { ctx.font = font; w = ctx.measureText(str).width; if (cache.text.size > 4000) cache.text.clear(); cache.text.set(k, w); } return w; }
    function drawLabels(P) {
      const s = cam.s, c = city; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
      const placed = [], hit = (x, y, w, h) => { for (const r of placed) if (Math.abs(x - r[0]) < (w + r[2]) / 2 && Math.abs(y - r[1]) < (h + r[3]) / 2) return true; return false; };
      // districts (big, faint, letter-spaced) fade as the street level appears
      const da = Math.max(0, Math.min(1, (0.5 - s) / 0.25)); if (da > 0.02) {
        const fs = Math.max(11, Math.min(24, 100 * s + 6)); ctx.font = '700 ' + fs.toFixed(1) + 'px "Segoe UI Variable Display","Segoe UI",system-ui,sans-serif';
        if ('letterSpacing' in ctx) ctx.letterSpacing = (fs * 0.24).toFixed(1) + 'px';
        ctx.fillStyle = P.district_label; ctx.globalAlpha = da;
        for (const d of c.districts) { const x = sx(d.x), y = sy(d.y); if (x < -80 || x > W + 80 || y < -30 || y > H + 30) continue; ctx.fillText(d.name.toUpperCase(), x, y); placed.push([x, y, textW(ctx.font, d.name) * 1.3, fs]); }
        ctx.globalAlpha = 1; if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
      }
      // water and parks
      const ws = Math.max(10, Math.min(18, 40 * s + 5)); ctx.font = 'italic 600 ' + ws.toFixed(1) + 'px "Segoe UI",system-ui,sans-serif'; ctx.fillStyle = P.water_label;
      if ('letterSpacing' in ctx) ctx.letterSpacing = '2px';
      const bx = sx(S.labelPts.bay[0]), by = sy(S.labelPts.bay[1]); ctx.fillText(c.bayName.toUpperCase(), bx, by);
      const rp = S.labelPts.river; ctx.save(); ctx.translate(sx(rp[0]), sy(rp[1])); ctx.rotate(rp[2]); ctx.fillText(c.riverName.toUpperCase(), 0, 0); ctx.restore();
      if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
      if (s > 0.12) { ctx.font = '600 ' + Math.max(10, Math.min(15, 22 * s + 6)).toFixed(1) + 'px "Segoe UI",system-ui,sans-serif'; ctx.fillStyle = P.park_label; for (const p of c.parks) { const x = sx(p.x), y = sy(p.y); if (x < -60 || x > W + 60 || y < -20 || y > H + 20) continue; ctx.fillText(p.name, x, y); } }
      // streets
      if (!S.layers.labels) return;
      const minCls = s > 0.9 ? 4 : s > 0.45 ? 3 : s > 0.2 ? 2 : s > 0.11 ? 1 : -1; if (minCls < 0) return;
      const fs = Math.max(9, Math.min(13, 9 + s * 3)), font = '600 ' + fs.toFixed(1) + 'px "Segoe UI",system-ui,sans-serif', vx0 = wx(-20), vx1 = wx(W + 20), vy0 = wy(-20), vy1 = wy(H + 20);
      const lastByName = new Map(); let count = 0; ctx.font = font; ctx.lineWidth = 3.2; ctx.strokeStyle = P.labelHalo; ctx.fillStyle = P.label;
      for (let cls = 0; cls <= minCls && count < 140; cls++) {
        if (cls === CLS.LINK) continue; const list = prep.segs[cls];
        for (let i = 0; i < list.length && count < 140; i++) {
          const e = list[i], a = c.from[e], b = c.to[e], ax = c.x[a], ay = c.y[a], bx2 = c.x[b], by2 = c.y[b];
          if ((ax < vx0 && bx2 < vx0) || (ax > vx1 && bx2 > vx1) || (ay < vy0 && by2 < vy0) || (ay > vy1 && by2 > vy1)) continue;
          const name = c.names[c.ename[e]]; if (!name || c.bridge[e] && cls > 2) continue;
          const len = c.len[e] * s, tw = textW(font, name); if (tw + 8 > len) continue;
          const mx = sx((ax + bx2) / 2), my = sy((ay + by2) / 2); if (mx < 10 || mx > W - 10 || my < 10 || my > H - 10) continue;
          const lp = lastByName.get(name); if (lp && lp.some((q) => Math.abs(q[0] - mx) + Math.abs(q[1] - my) < 300)) continue;
          if (hit(mx, my, tw + 6, fs + 4)) continue;
          let ang = Math.atan2(by2 - ay, bx2 - ax); if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
          ctx.save(); ctx.translate(mx, my); ctx.rotate(ang); ctx.strokeText(name, 0, 0); ctx.fillText(name, 0, 0); ctx.restore();
          placed.push([mx, my, Math.abs(Math.cos(ang)) * tw + Math.abs(Math.sin(ang)) * fs, Math.abs(Math.sin(ang)) * tw + Math.abs(Math.cos(ang)) * fs]);
          if (!lp) lastByName.set(name, [[mx, my]]); else lp.push([mx, my]); count++;
        }
      }
    }

    function hexA(hex, a) { const n = parseInt(hex.slice(1), 16); return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')'; }

    function draw(now) {
      if (!city || !prep) return;
      const P = PAL[S.theme]; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawBase(P); drawIsochrone(P); drawRoads(P); drawTraffic(P); drawSearch(P, now); drawRouteLayer(P); drawCars(P); drawIncidents(P); drawLabels(P); drawMarkers(P);
      // hovered street
      if (S.hoverEdge != null) {
        const e = S.hoverEdge, a = city.from[e], b = city.to[e]; ctx.beginPath(); ctx.moveTo(sx(city.x[a]), sy(city.y[a])); ctx.lineTo(sx(city.x[b]), sy(city.y[b]));
        ctx.lineWidth = Math.max(6, WIDTH_M[city.cls[e]] * cam.s + 4); ctx.strokeStyle = P.hover; ctx.lineCap = 'round'; ctx.stroke();
      }
      S.dirty = false;
    }

    return { resize, setCity, draw, fit, nearestEdge, nearestNode, sx, sy, wx, wy, size: () => ({ W, H, dpr }), PAL };
  }
  window.Cg.render = { create, PAL };
})();
