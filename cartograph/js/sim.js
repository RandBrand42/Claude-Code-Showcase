/* CARTOGRAPH - sim.js : agent-based traffic. A fixed fleet of cars drives routed trips on the real graph:
 *  - car following with the Intelligent Driver Model (IDM), one ordered queue per edge lane, hard no-overlap clamps
 *  - fixed-time two-phase signals (green / amber / red), cars stop for red and for amber when they can stop comfortably
 *  - turn-speed limits, entry gating (a car only enters an edge when there is room), gridlock breaker as a last resort
 *  - time-of-day demand (morning and evening rush), trips chosen by a home/work gravity model, adaptive re-routing
 *  - incidents (closed / slowed) that change the live edge weights the router uses
 * The simulation never creates or destroys cars: active + parked === fleet size at every step. Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.Cg = root.Cg || {}; root.Cg.sim = factory(root.Cg.util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';
  const { mulberry32, clamp, bearing, angDiff } = U;
  const P = { amax: 1.6, b: 2.2, T: 1.3, s0: 2.0, bmaxStop: 6.0, minGap: 0.3, dt: 0.5 };
  const HOME_W = { residential: 1.0, suburb: 1.1, old: 0.7, downtown: 0.25, university: 0.35, harbour: 0.2, industrial: 0.05 };
  const WORK_W = { downtown: 1.2, harbour: 0.7, industrial: 0.9, university: 0.7, old: 0.5, residential: 0.15, suburb: 0.1 };

  /** Fraction of the fleet that wants to be on the road at a given hour: night lull, morning and evening peaks, midday shoulder. */
  function demand(hour) {
    const g = (h, mu, sd) => { let d = Math.abs(h - mu); d = Math.min(d, 24 - d); return Math.exp(-(d * d) / (2 * sd * sd)); };
    return clamp(0.12 + 0.92 * g(hour, 8.2, 1.15) + 0.85 * g(hour, 17.4, 1.5) + 0.38 * g(hour, 12.6, 2.2) + 0.1 * g(hour, 21, 1.8), 0.1, 1);
  }

  /** Signal state at node v for an approach in `phase` at time t: 0 green, 1 amber, 2 red. */
  function signalState(city, v, phase, t) {
    const cyc = city.sigCycle[v], gA = city.sigGA[v], A = city.sigAmber;
    const tau = (t + city.sigOff[v]) % cyc;
    if (phase === 0) return tau < gA ? 0 : tau < gA + A ? 1 : 2;
    const u = tau - (gA + A), gB = cyc - 2 * A - gA;
    return u < 0 ? 2 : u < gB ? 0 : u < gB + A ? 1 : 2;
  }

  function create(city, g, opts) {
    opts = opts || {};
    const rnd = mulberry32((opts.seed || 1) >>> 0);
    const N = opts.cars || 3000, dt = opts.dt || P.dt, m = city.m, n = city.n;
    const route = opts.route;                                    // (s, t) -> array of edge ids or null, using the live weights
    const from = city.from, to = city.to, elen = city.len, speed = city.speed, lanesOf = city.lanes, signal = city.signal, ephase = city.ephase;
    const brg = new Float64Array(m), eux = new Float64Array(m), euy = new Float64Array(m);
    for (let e = 0; e < m; e++) { const dx = city.x[to[e]] - city.x[from[e]], dy = city.y[to[e]] - city.y[from[e]]; brg[e] = bearing(dx, dy); eux[e] = dx / elen[e]; euy[e] = dy / elen[e]; }

    // trip choice weights per node
    const dIdx = (x, y) => { let b = 0, bd = Infinity; for (let i = 0; i < city.districts.length; i++) { const d = city.districts[i], dd = Math.hypot(x - d.x, y - d.y) / (d.wt || 1); if (dd < bd) { bd = dd; b = i; } } return b; };
    const cumHome = new Float64Array(n), cumWork = new Float64Array(n); let sh = 0, sw = 0;
    for (let v = 0; v < n; v++) {
      const ty = city.nodeLayer[v] === 0 ? city.districts[dIdx(city.x[v], city.y[v])].type : null;
      sh += ty ? HOME_W[ty] : 0; sw += ty ? WORK_W[ty] : 0; cumHome[v] = sh; cumWork[v] = sw;
    }
    const pick = (cum, tot) => { const r = rnd() * tot; let lo = 0, hi = n - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; } return lo; };

    const S = {
      city, g, N, dt, t: (opts.startHour === undefined ? 7 : opts.startHour) * 3600, steps: 0,
      state: new Uint8Array(N), edge: new Int32Array(N), lane: new Uint8Array(N), pos: new Float64Array(N), vel: new Float64Array(N), np: new Float64Array(N),
      acc: new Float64Array(N), blocked: new Uint8Array(N), commit: new Uint8Array(N), moved: new Int32Array(N).fill(-1),
      clen: new Float32Array(N), vf: new Float32Array(N), stuck: new Float32Array(N), node: new Int32Array(N), dest: new Int32Array(N), ri: new Int32Array(N),
      departAt: new Float64Array(N), rerouteAt: new Float64Array(N), tripStart: new Float64Array(N), routes: new Array(N).fill(null),
      lanes: new Array(m * 2), vAvg: new Float32Array(m), vlim: new Float32Array(m), closed: new Uint8Array(m), slow: new Float32Array(m).fill(1), occ: new Int32Array(m),
      incidents: [], nextIncident: 1,
      stats: { active: 0, parked: N, meanSpeed: 0, trips: 0, tripTimeSum: 0, reroutes: 0, gridlockBreaks: 0, redViolations: 0, amberCommits: 0, hardStops: 0, crossings: 0, departures: 0, failedRoutes: 0, jam: 0 },
      recent: [], onCross: opts.onCross || null, demandScale: opts.demandScale === undefined ? 1 : opts.demandScale, speedLimitScale: 1,
    };
    for (let i = 0; i < m * 2; i++) S.lanes[i] = [];
    for (let e = 0; e < m; e++) { S.vAvg[e] = speed[e]; S.vlim[e] = speed[e]; }
    for (let c = 0; c < N; c++) { S.clen[c] = 4.1 + rnd() * 1.0; S.vf[c] = 0.92 + rnd() * 0.16; }

    const hour = () => (S.t / 3600) % 24;
    const target = () => Math.round(N * demand(hour()) * S.demandScale);
    let activeCount = 0;

    // ---- initial placement: the cars that should already be out depart over the first two minutes
    {
      const tg = target();
      for (let c = 0; c < N; c++) {
        S.node[c] = pick(cumHome, sh); S.state[c] = 0;
        S.departAt[c] = S.t + (c < tg ? rnd() * 120 : 60 + rnd() * 1800);
      }
    }

    const sigAt = (e) => { const v = to[e]; return signal[v] ? signalState(city, v, ephase[e], S.t) : 0; };

    function chooseLane(e2, pref) {
      const nl = lanesOf[e2]; if (nl === 1) return 0;
      const rg = (l) => { const a = S.lanes[e2 * 2 + l]; if (!a.length) return 1e9; const q = a[a.length - 1]; return S.pos[q] - S.clen[q]; };
      const a = rg(pref), b = rg(1 - pref);
      return b > a + 12 ? 1 - pref : pref;
    }
    function turnLimit(e, e2) {
      const a = Math.abs(angDiff(brg[e], brg[e2]));
      return a < 20 ? 99 : a < 60 ? 9 : a < 135 ? 5.5 : 3;
    }

    function dispatch(c) {
      // pick a destination, route, and try to place the car at the start of its first edge
      const mix = hour() < 11 ? 0.8 : hour() < 15 ? 0.5 : 0.25;
      let dst = -1, r = null;
      for (let tries = 0; tries < 4 && !r; tries++) {
        dst = rnd() < mix ? pick(cumWork, sw) : pick(cumHome, sh);
        if (dst === S.node[c]) continue;
        const dd = Math.hypot(city.x[dst] - city.x[S.node[c]], city.y[dst] - city.y[S.node[c]]); if (dd < 500) continue;
        r = route(S.node[c], dst);
        if (r && !r.length) r = null;
      }
      if (!r) { S.stats.failedRoutes++; S.departAt[c] = S.t + 5 + rnd() * 20; return false; }
      const e = r[0]; if (S.closed[e]) { S.departAt[c] = S.t + 10; return false; }
      const l = chooseLane(e, 0), arr = S.lanes[e * 2 + l];
      if (arr.length) { const q = arr[arr.length - 1]; if (S.pos[q] - S.clen[q] < S.clen[c] + 3) { S.departAt[c] = S.t + 2 + rnd() * 4; return false; } }
      S.routes[c] = r; S.ri[c] = 0; S.edge[c] = e; S.lane[c] = l; S.pos[c] = 0.5; S.vel[c] = 0; S.dest[c] = dst; S.state[c] = 1; S.stuck[c] = 0; S.commit[c] = 0;
      S.tripStart[c] = S.t; S.rerouteAt[c] = S.t + 30 + rnd() * 60; arr.push(c); activeCount++; S.stats.departures++;
      return true;
    }

    function step() {
      const t = S.t + dt;
      // ---- departures
      const tg = target(); let launched = 0;
      for (let c = 0; c < N && launched < 8; c++) {
        if (S.state[c] !== 0 || S.departAt[c] > S.t) continue;
        if (activeCount >= tg) { S.departAt[c] = S.t + 4 + rnd() * 16; continue; }
        if (dispatch(c)) launched++;
      }
      // ---- phase 1: accelerations from the old state
      for (let e = 0; e < m; e++) {
        const L = elen[e], v0e = Math.min(speed[e], S.vlim[e]) * S.slow[e];
        for (let l = 0; l < 2; l++) {
          const arr = S.lanes[e * 2 + l]; if (!arr.length) continue;
          for (let i = 0; i < arr.length; i++) {
            const c = arr[i], v = S.vel[c]; let v0 = v0e * S.vf[c], gap = 1e9, lv = 0, blk = 0;
            if (i > 0) { const q = arr[i - 1]; gap = S.pos[q] - S.pos[c] - S.clen[q]; lv = S.vel[q]; }
            else {
              const D = L - S.pos[c], rt = S.routes[c], ri = S.ri[c];
              if (ri < rt.length - 1) {
                const e2 = rt[ri + 1];
                const st = signal[to[e]] ? sigAt(e) : 0;
                if (st === 2) { gap = D + 1.5; lv = 0; blk = 1; }
                else if (st === 1 && !S.commit[c]) { if (v * v / (2 * P.bmaxStop) <= D - 0.5) { gap = D + 1.5; lv = 0; blk = 1; } else S.commit[c] = 1; }
                if (S.closed[e2]) { gap = Math.min(gap, D + 1.5); lv = 0; blk = 1; }
                { let acc2 = Math.max(0, D - 2);
                  for (let h = 1; h <= 2 && ri + h < rt.length; h++) {
                    const ee = rt[ri + h]; let vl = speed[ee] * S.slow[ee] * S.vf[c]; if (h === 1) vl = Math.min(vl, turnLimit(e, ee));
                    v0 = Math.min(v0, Math.sqrt(vl * vl + 2 * P.b * acc2)); acc2 += elen[ee];
                  } }
                if (!blk) {
                  let acc = D;
                  for (let h = 0; h < 3 && ri + 1 + h < rt.length; h++) {
                    const ee = rt[ri + 1 + h], l2 = chooseLane(ee, l), a2 = S.lanes[ee * 2 + l2];
                    if (a2.length) { const q = a2[a2.length - 1]; gap = acc + S.pos[q] - S.clen[q]; lv = S.vel[q]; break; }
                    acc += elen[ee]; if (acc > 140) break;
                  }
                }
              }
            }
            const dv = v - lv, sstar = P.s0 + Math.max(0, v * P.T + (v * dv) / (2 * Math.sqrt(P.amax * P.b)));
            const free = 1 - Math.pow(v / Math.max(v0, 0.5), 4);
            const a = P.amax * (free - (gap < 1e8 ? (sstar * sstar) / (Math.max(gap, 0.3) * Math.max(gap, 0.3)) : 0));
            S.acc[c] = a < -9 ? -9 : a; S.blocked[c] = blk;
          }
        }
      }
      // ---- phase 2: integrate, front to back, with hard no-overlap clamps and edge transfers
      const startE = S.steps % m;
      for (let q = 0; q < m; q++) {
        const e = (startE + q) % m, L = elen[e];
        for (let l = 0; l < 2; l++) {
          const arr = S.lanes[e * 2 + l]; if (!arr.length) continue;
          let transferred = false, arrived = false;
          for (let i = 0; i < arr.length; i++) {
            const c = arr[i];
            if (S.moved[c] === S.steps) { S.np[c] = S.pos[c]; continue; }
            const v = S.vel[c]; let nv = Math.max(0, v + S.acc[c] * dt), np = S.pos[c] + 0.5 * (v + nv) * dt, hard = false;
            if (i > 0) { const qd = arr[i - 1], lim = S.np[qd] - S.clen[qd] - P.minGap; if (np > lim) { np = Math.max(S.pos[c], lim); hard = true; } }
            let e2 = -1, l2 = 0;
            const rt = S.routes[c], ri = S.ri[c], lastEdge = ri === rt.length - 1;
            if (i === 0 && !lastEdge) {
              e2 = rt[ri + 1]; l2 = chooseLane(e2, l);
              const a2 = S.lanes[e2 * 2 + l2];
              if (a2.length) { const qd = a2[a2.length - 1], lim = L + S.pos[qd] - S.clen[qd] - P.minGap; if (np > lim) { np = Math.max(S.pos[c], lim); hard = true; } }
              if (np >= L) {
                const st = signal[to[e]] ? sigAt(e) : 0;
                if (S.closed[e2] || st === 2) { np = Math.min(np, L - 0.3); np = Math.max(np, S.pos[c]); hard = true; if (st === 2 && v > 3) S.stats.hardStops++; }
              }
            }
            if (hard) nv = Math.min(nv, Math.max(0, (np - S.pos[c]) / dt));
            S.np[c] = np;
            if (i === 0 && np >= L) {
              if (lastEdge) {   // trip complete: park at the destination
                S.pos[c] = np; S.vel[c] = nv; arrived = true;
                S.stats.trips++; S.stats.tripTimeSum += t - S.tripStart[c]; S.recent.push(t);
                continue;
              }
              const st = signal[to[e]] ? sigAt(e) : 0;
              S.stats.crossings++;
              if (signal[to[e]] && st === 2) S.stats.redViolations++;
              if (st === 1 && S.commit[c]) S.stats.amberCommits++;
              if (S.onCross) S.onCross(c, e, S.t, st, S.commit[c]);
              S.commit[c] = 0; S.ri[c] = ri + 1; S.edge[c] = e2; S.lane[c] = l2; S.pos[c] = np - L; S.vel[c] = nv; S.moved[c] = S.steps; S.np[c] = S.pos[c];
              S.lanes[e2 * 2 + l2].push(c); transferred = true; continue;
            }
            S.pos[c] = np; S.vel[c] = nv;
            if (nv < 0.15 && S.blocked[c] === 0 && i === 0) S.stuck[c] += dt; else if (nv < 0.15 && i === 0) S.stuck[c] += dt * 0.25; else S.stuck[c] = 0;
          }
          if (transferred) arr.shift();
          if (arrived) { const c = arr[0]; if (S.routes[c] && S.ri[c] === S.routes[c].length - 1 && S.pos[c] >= L) { arr.shift(); S.state[c] = 0; S.node[c] = to[e]; S.routes[c] = null; S.departAt[c] = t + 20 + rnd() * 160; S.vel[c] = 0; activeCount--; } }
        }
      }
      S.t = t; S.steps++;
      // ---- bookkeeping every 5 simulated seconds: measured speeds, re-routing, gridlock breaker
      if (S.steps % Math.round(5 / dt) === 0) housekeeping();
    }

    function housekeeping() {
      let sumV = 0, cnt = 0, jam = 0;
      S.occ.fill(0);
      const sumE = housekeeping.sumE || (housekeeping.sumE = new Float32Array(m));
      sumE.fill(0);
      for (let c = 0; c < N; c++) if (S.state[c] === 1) { const e = S.edge[c]; S.occ[e]++; sumE[e] += S.vel[c]; sumV += S.vel[c]; cnt++; if (S.vel[c] < 1 && S.stuck[c] > 20) jam++; }
      for (let e = 0; e < m; e++) {
        const v0 = Math.min(speed[e], S.vlim[e]) * S.slow[e];
        if (S.occ[e]) S.vAvg[e] = 0.55 * S.vAvg[e] + 0.45 * Math.max(0.3, Math.min(v0, sumE[e] / S.occ[e]));
        else S.vAvg[e] += (v0 - S.vAvg[e]) * 0.12;
      }
      S.stats.active = cnt; S.stats.parked = N - cnt; S.stats.active = cnt; S.stats.meanSpeed = cnt ? sumV / cnt : 0; S.stats.jam = jam;
      while (S.recent.length && S.recent[0] < S.t - 600) S.recent.shift();
      // gridlock breaker + adaptive re-routing
      let rr = 0;
      for (let c = 0; c < N; c++) {
        if (S.state[c] !== 1) continue;
        if (S.stuck[c] > 240) { const e = S.edge[c], arr = S.lanes[e * 2 + S.lane[c]]; const k = arr.indexOf(c); if (k >= 0) arr.splice(k, 1); S.state[c] = 0; S.node[c] = to[e]; S.routes[c] = null; S.departAt[c] = S.t + 30; S.vel[c] = 0; S.stats.gridlockBreaks++; continue; }
        if (S.rerouteAt[c] <= S.t && rr < 160) { rr++; S.rerouteAt[c] = S.t + 45 + rnd() * 60; tryReroute(c, false); }
        else if (S.stuck[c] > 40 && S.rerouteAt[c] - S.t > 10) tryReroute(c, true);
      }
    }

    /** Re-routes car c from the end of its current edge. force = take any valid route; otherwise only when clearly faster. */
    function tryReroute(c, force) {
      const rt = S.routes[c], ri = S.ri[c]; if (!rt || ri >= rt.length - 1) return;
      const e = S.edge[c], v = to[e];
      const nr = route(v, S.dest[c]); if (!nr) return;
      const w = g.w; let oldC = 0, bad = false;
      for (let j = ri + 1; j < rt.length; j++) { oldC += w[rt[j]]; if (w[rt[j]] === Infinity) bad = true; }
      let newC = 0; for (const x of nr) newC += w[x];
      if (nr.length && (bad || force || newC < oldC * 0.88 - 3)) {
        if (nr[0] === rt[ri + 1] && !bad) return;
        S.routes[c] = rt.slice(0, ri + 1).concat(nr); S.stats.reroutes++;
      }
    }

    /** Fills w with the live edge travel times: measured speeds plus signal delay; closed edges are Infinity. */
    S.weights = (w) => {
      for (let e = 0; e < m; e++) {
        if (S.closed[e]) { w[e] = Infinity; continue; }
        const rEff = clamp(S.vAvg[e] / (speed[e] * 0.82), 0.05, 1);
        w[e] = Math.max(g.ff[e], elen[e] / (speed[e] * rEff) + city.delay[e]);
      }
      return w;
    };
    S.edgeRatio = (e) => clamp(S.vAvg[e] / Math.max(0.1, speed[e] * 0.82), 0, 1);
    S.addIncident = (e, type) => {
      const r = city.rev[e], inc = { id: S.nextIncident++, edge: e, rev: r, type, x: (city.x[from[e]] + city.x[to[e]]) / 2, y: (city.y[from[e]] + city.y[to[e]]) / 2, t: S.t };
      S.incidents.push(inc);
      for (const x of r >= 0 ? [e, r] : [e]) { if (type === 'closed') S.closed[x] = 1; else S.slow[x] = 0.25; }
      return inc;
    };
    S.removeIncident = (id) => {
      const k = S.incidents.findIndex((i) => i.id === id); if (k < 0) return false;
      const inc = S.incidents[k]; S.incidents.splice(k, 1);
      for (const x of inc.rev >= 0 ? [inc.edge, inc.rev] : [inc.edge]) { S.closed[x] = 0; S.slow[x] = 1; }
      for (const o of S.incidents) for (const x of o.rev >= 0 ? [o.edge, o.rev] : [o.edge]) { if (o.type === 'closed') S.closed[x] = 1; else S.slow[x] = 0.25; }
      return true;
    };
    /** After an incident or a weight refresh: cars whose remaining route crosses a closed or slowed edge look for another way. */
    S.rerouteAffected = () => {
      let k = 0;
      for (let c = 0; c < N; c++) {
        if (S.state[c] !== 1) continue; const rt = S.routes[c]; let hit = false;
        for (let j = S.ri[c] + 1; j < rt.length; j++) if (S.closed[rt[j]] || S.slow[rt[j]] < 1) { hit = true; break; }
        if (hit) { tryReroute(c, true); k++; }
      }
      return k;
    };
    S.carXY = (c, out) => {
      const e = S.edge[c], off = lanesOf[e] > 1 ? 1.9 + 3.3 * S.lane[c] : 2.2, p = S.pos[c], x = city.x[from[e]] + eux[e] * p, y = city.y[from[e]] + euy[e] * p;
      out.x = x - euy[e] * off; out.y = y + eux[e] * off; out.ux = eux[e]; out.uy = euy[e]; return out;
    };
    S.step = step;
    S.advance = (seconds) => { const k = Math.round(seconds / dt); for (let i = 0; i < k; i++) step(); };
    S.hour = hour; S.target = target; S.activeCount = () => activeCount;
    S.signalState = (v, phase, t) => signalState(city, v, phase, t === undefined ? S.t : t);
    S.eux = eux; S.euy = euy; S.brg = brg;
    S.throughput = () => (S.recent.length * 3600) / Math.min(600, Math.max(60, S.t - (S.t0 || 0)));
    S.t0 = S.t;
    return S;
  }

  return { create, demand, signalState, P };
});
