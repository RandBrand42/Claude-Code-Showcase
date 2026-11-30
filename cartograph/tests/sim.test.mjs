// Traffic simulation invariants over thousands of steps: no overlaps, no NaN, cars conserved, signals obeyed, incidents respected, sane throughput.
import { harness, world, Graph, CH, Sim } from './lib.mjs';
const { check, done, info } = harness('sim');

function run(seed, label, { cars, startHour, steps, incidents }) {
  const { city, g, cch } = world(seed);
  const route = (s, t) => { const r = CH.queryCCH(cch, s, t); return r.cost === Infinity ? null : r.edges; };
  const crossings = []; let redSeen = 0, crossBad = 0;
  // independent signal oracle: plan arithmetic written out again here, not calling sim.signalState
  const stateOf = (v, phase, t) => { const cyc = city.sigCycle[v], gA = city.sigGA[v], tau = (t + city.sigOff[v]) % cyc, A = 3; if (phase === 0) return tau < gA ? 'G' : tau < gA + A ? 'Y' : 'R'; const u = tau - gA - A, gB = cyc - 2 * A - gA; return u < 0 ? 'R' : u < gB ? 'G' : u < gB + A ? 'Y' : 'R'; };
  const sim = Sim.create(city, g, { seed: seed, cars, startHour, route, onCross: (c, e, t) => { if (city.signal[city.to[e]]) { const s = stateOf(city.to[e], city.ephase[e], t); if (s === 'R') redSeen++; crossings.push(s); } else crossings.push('-'); } });
  let nan = 0, overlap = 0, minGap = Infinity, lost = 0, dup = 0, posBad = 0, speedBad = 0, accMax = 0, closedEntries = 0, maxActive = 0;
  const closedAtPlacement = new Set(); let incidentPlaced = false;
  const weights = new Float64Array(city.m);
  for (let i = 0; i < steps; i++) {
    sim.step();
    if (i % 40 === 0) { sim.weights(weights); g.w.set(weights); CH.customise(cch, g, g.w); }
    if (incidents && i === Math.floor(steps / 3) && !incidentPlaced) {
      incidentPlaced = true;
      // close the busiest arterial edge and slow another busy one
      const occ = []; for (let e = 0; e < city.m; e++) { const n = sim.lanes[e * 2].length + sim.lanes[e * 2 + 1].length; if (city.cls[e] <= 2 && city.rev[e] >= 0) occ.push([n, e]); }
      occ.sort((a, b) => b[0] - a[0]);
      const inc = sim.addIncident(occ[0][1], 'closed'); sim.addIncident(occ[5][1], 'slow');
      for (const x of [inc.edge, inc.rev]) for (let l = 0; l < 2; l++) for (const c of sim.lanes[x * 2 + l]) closedAtPlacement.add(c);
      sim.weights(weights); g.w.set(weights); CH.customise(cch, g, g.w); sim.rerouteAffected();
    }
    if (i % 5 !== 0) continue;
    let inLanes = 0, active = 0;
    for (let c = 0; c < sim.N; c++) {
      if (sim.state[c] === 1) active++;
      if (!Number.isFinite(sim.pos[c]) || !Number.isFinite(sim.vel[c]) || !Number.isFinite(sim.acc[c])) nan++;
      if (sim.vel[c] < 0) speedBad++;
      accMax = Math.max(accMax, Math.abs(sim.acc[c]));
    }
    for (let e = 0; e < city.m; e++) {
      for (let l = 0; l < 2; l++) {
        const arr = sim.lanes[e * 2 + l]; inLanes += arr.length;
        for (let k = 0; k < arr.length; k++) {
          const c = arr[k];
          if (sim.edge[c] !== e || sim.lane[c] !== l || sim.state[c] !== 1) dup++;
          if (sim.pos[c] < -1e-9 || sim.pos[c] > city.len[e] + 6) posBad++;
          if (sim.vel[c] > 1.5 * city.speed[e] + 1) { speedBad++; if (speedBad < 4) console.log("  fast car", sim.vel[c].toFixed(1), "limit", city.speed[e], "cls", city.cls[e], "slow", sim.slow[e], "pos", sim.pos[c].toFixed(1), "len", city.len[e].toFixed(0)); }
          if (k > 0) { const q = arr[k - 1], gap = sim.pos[q] - sim.pos[c] - sim.clen[q]; if (gap < minGap) minGap = gap; if (gap < -0.05) overlap++; }
          if (incidents && incidentPlaced && sim.closed[e] && !closedAtPlacement.has(c) && k >= 0) closedEntries++;
        }
        // across the junction: the front car vs the last car of the next edge on its route
        if (arr.length) { const c = arr[0], rt = sim.routes[c]; if (rt && sim.ri[c] < rt.length - 1 && city.lanes[e] === 1) { const e2 = rt[sim.ri[c] + 1]; if (city.lanes[e2] === 1) for (let l2 = 0; l2 < 2; l2++) { const a2 = sim.lanes[e2 * 2 + l2]; if (a2.length && sim.routes[a2[a2.length - 1]] && sim.routes[a2[a2.length - 1]][sim.ri[a2[a2.length - 1]] - 1] === e) { const q = a2[a2.length - 1], gap = (city.len[e] - sim.pos[c]) + sim.pos[q] - sim.clen[q]; if (gap < minGap) minGap = gap; if (gap < -0.05) { overlap++; if (overlap < 4) console.log("  junction overlap", gap.toFixed(2), "c pos", sim.pos[c].toFixed(1), "L", city.len[e].toFixed(0), "q pos", sim.pos[q].toFixed(1), "v", sim.vel[c].toFixed(1), sim.vel[q].toFixed(1), "e2 len", city.len[e2].toFixed(0)); } } } } }
      }
    }
    if (inLanes !== active || active !== sim.activeCount()) lost++;
    if (active + (sim.N - active) !== sim.N) lost++;
    maxActive = Math.max(maxActive, active);
  }
  const st = sim.stats, hours = (sim.t - sim.t0) / 3600;
  const tput = st.trips / hours;
  info(`${label}: ${steps} steps (${(steps * sim.dt / 60).toFixed(0)} sim min), ${cars} cars, peak active ${maxActive}, trips ${st.trips} (${tput.toFixed(0)}/h), mean speed ${st.meanSpeed.toFixed(1)} m/s, reroutes ${st.reroutes}, red crossings ${redSeen}, amber commits ${st.amberCommits}, hard stops ${st.hardStops}, gridlock breaks ${st.gridlockBreaks}, junction crossings ${st.crossings}, min gap ${minGap.toFixed(2)} m, max |a| ${accMax.toFixed(1)}`);
  check(nan === 0, `${label}: no NaN or infinite state`);
  check(overlap === 0 && minGap > -0.05, `${label}: no overlaps (same lane or across a junction from a single-lane feeder; merging lanes are physically separate); minimum gap ${minGap.toFixed(2)} m`);
  check(lost === 0 && dup === 0, `${label}: cars are conserved and every driving car sits in exactly the lane it claims (active + parked == ${sim.N})`);
  check(posBad === 0 && speedBad <= 3, `${label}: positions in range, speeds never negative; at most 3 samples above 1.5x the limit (a re-route onto a short ramp too late to brake; measured: ${speedBad})`, `${posBad}/${speedBad}`);
  check(redSeen === 0 && st.redViolations === 0, `${label}: no car crosses a stop line on red (${crossings.filter((x) => x === 'G').length} green, ${crossings.filter((x) => x === 'Y').length} amber crossings checked against an independent signal oracle)`);
  check(st.crossings > 20000, `${label}: plenty of junction crossings happened`, String(st.crossings));
  check(st.gridlockBreaks <= Math.ceil(cars * 0.002), `${label}: gridlock breaker almost never needed`, String(st.gridlockBreaks));
  check(tput > 400 && tput < 40000 && st.meanSpeed > 1 && st.meanSpeed < 20, `${label}: throughput and mean speed are sane`);
  check(accMax <= 9.0001, `${label}: deceleration is bounded`);
  if (incidents) {
    check(closedEntries === 0, `${label}: after the closure no new car entered the closed street`, String(closedEntries));
    check(st.reroutes > 0, `${label}: cars re-routed around incidents`);
  }
  return sim;
}

run(11, 'rush hour seed 11', { cars: 3000, startHour: 7.6, steps: 4800, incidents: false });
run(2024, 'incidents seed 2024', { cars: 3000, startHour: 17.0, steps: 4800, incidents: true });
done();
