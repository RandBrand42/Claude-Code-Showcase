/* CARTOGRAPH - directions.js : turn-by-turn instructions generated purely from route geometry and street names.
 * The input is the routing graph (node coordinates, edge lengths/classes/names) and a list of edge ids. Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.Cg = root.Cg || {}; root.Cg.directions = factory(root.Cg.util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';
  const { bearing, angDiff } = U;
  const LINK = 5, MOTORWAY = 0;
  const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

  /** Classifies a heading change in degrees (positive = clockwise = right). */
  function classifyTurn(delta) {
    const a = Math.abs(delta), side = delta > 0 ? 'right' : 'left';
    if (a < 20) return { kind: 'continue', side: null };
    if (a < 60) return { kind: 'slight', side };
    if (a < 135) return { kind: 'turn', side };
    if (a < 170) return { kind: 'sharp', side };
    return { kind: 'uturn', side };
  }
  const compass = (b) => COMPASS[Math.round(b / 45) % 8];
  function fmtDist(m) {
    if (m < 95) return Math.max(5, Math.round(m / 5) * 5) + ' m';
    if (m < 1000) return Math.round(m / 10) * 10 + ' m';
    return (m / 1000).toFixed(m < 10000 ? 2 : 1) + ' km';
  }
  function fmtTime(s) {
    if (!isFinite(s)) return 'unreachable';
    const m = Math.round(s / 60); if (s < 60) return Math.max(1, Math.round(s)) + ' s';
    if (m < 60) return m + ' min'; return Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
  }

  function nbrCount(g, v) {
    const set = new Set();
    for (let k = g.outStart[v]; k < g.outStart[v + 1]; k++) set.add(g.to[g.outEdge[k]]);
    for (let k = g.inStart[v]; k < g.inStart[v + 1]; k++) set.add(g.from[g.inEdge[k]]);
    return set.size;
  }

  /** directions(g, edges, w) -> { steps, distance, time }. Each step: { kind, text, name, dist, time, edge (first edge index in route), x, y, delta }.
   *  The distances of all steps add up to the route length; the "arrive" step has zero distance. */
  function directions(g, edges, w) {
    w = w || g.w; const steps = []; let total = 0, totalT = 0;
    if (!edges.length) return { steps: [{ kind: 'arrive', text: 'You are already there', name: '', dist: 0, time: 0, edge: 0, x: 0, y: 0, delta: 0 }], distance: 0, time: 0 };
    const bear = (e) => bearing(g.x[g.to[e]] - g.x[g.from[e]], g.y[g.to[e]] - g.y[g.from[e]]);
    const nameOf = (e) => g.names[g.ename[e]] || 'the road';
    const targetName = (i) => { for (let j = i; j < edges.length; j++) if (g.cls[edges[j]] !== LINK) return nameOf(edges[j]); return nameOf(edges[i]); };
    let cur = null, prevB = 0;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i], b = bear(e), L = g.len[e], T = w[e];
      let startNew = false, delta = 0, kind = 'continue', text = '', name = nameOf(e);
      if (i === 0) {
        startNew = true; kind = 'depart';
        if (g.cls[e] === LINK) { name = targetName(i); text = 'Take the ramp onto ' + name; kind = 'ramp'; }
        else text = 'Head ' + compass(b) + ' on ' + name;
      } else {
        const pe = edges[i - 1]; delta = angDiff(prevB, b);
        const t = classifyTurn(delta), prevLink = g.cls[pe] === LINK, isLink = g.cls[e] === LINK;
        if (isLink && !prevLink) {
          startNew = true; kind = 'ramp'; name = targetName(i);
          text = g.cls[pe] === MOTORWAY ? 'Take the exit onto ' + name : 'Take the ramp onto ' + name;
        } else if (prevLink || (isLink && prevLink)) {
          startNew = false;                                  // ramp edges and the road they lead to belong to the ramp step
          if (!isLink && nameOf(e) !== cur.name) { startNew = true; kind = 'continue'; text = 'Continue onto ' + name; }
        } else {
          const sameName = g.ename[e] === g.ename[pe];
          if (!sameName || Math.abs(delta) >= 60) {
            startNew = true;
            const onto = g.bridge[e] && /Bridge|Viaduct/.test(name) ? 'across ' + name : 'onto ' + name;
            if (t.kind === 'continue') { kind = 'continue'; text = (g.bridge[e] && /Bridge|Viaduct/.test(name) ? 'Cross ' : 'Continue onto ') + name; }
            else if (t.kind === 'slight') { kind = 'slight'; text = 'Bear ' + t.side + ' ' + onto; }
            else if (t.kind === 'turn') { kind = 'turn'; text = 'Turn ' + t.side + ' ' + onto; }
            else if (t.kind === 'sharp') { kind = 'sharp'; text = 'Make a sharp ' + t.side + ' ' + onto; }
            else { kind = 'uturn'; text = 'Make a U-turn ' + onto; }
          }
        }
      }
      if (startNew) {
        cur = { kind, text, name, dist: 0, time: 0, edge: i, x: g.x[g.from[e]], y: g.y[g.from[e]], delta }; steps.push(cur);
      }
      cur.dist += L; cur.time += T; total += L; totalT += T; prevB = b;
    }
    const last = edges[edges.length - 1];
    steps.push({ kind: 'arrive', text: 'Arrive at your destination', name: nameOf(last), dist: 0, time: 0, edge: edges.length - 1, x: g.x[g.to[last]], y: g.y[g.to[last]], delta: 0 });
    return { steps, distance: total, time: totalT };
  }

  return { directions, classifyTurn, fmtDist, fmtTime, compass };
});
