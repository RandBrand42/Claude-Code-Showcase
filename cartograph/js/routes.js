/* CARTOGRAPH - routes.js : alternative routes by the penalty method.
 * Take the best route, inflate the weights of its edges (and, more mildly, their neighbours), search again, and keep a result
 * only if it is genuinely different (limited overlap), not much slower under the TRUE weights (stretch bound), and valid.
 * The searches are A* on the penalised weights; the penalised vector is never below the true one, so the heuristic stays admissible. Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./graph.js'));
  else { root.Cg = root.Cg || {}; root.Cg.routes = factory(root.Cg.graph); }
})(typeof self !== 'undefined' ? self : this, function (Graph) {
  'use strict';

  function sharedLength(g, a, b) { const set = new Set(b); let s = 0; for (const e of a) if (set.has(e)) s += g.len[e]; return s; }
  const routeLen = (g, r) => { let s = 0; for (const e of r) s += g.len[e]; return s; };
  const routeCost = (r, w) => { let s = 0; for (const e of r) s += w[e]; return s; };

  /** alternatives(g, s, t, w, best, opt) -> [{ edges, cost, dist, shared, stretch }] (best itself is not included). */
  function alternatives(g, s, t, w, best, opt) {
    opt = opt || {}; const want = opt.count || 2, maxStretch = opt.maxStretch || 1.5, maxShared = opt.maxShared || 0.75, found = [];
    if (!best || !best.length) return found;
    const wp = Float64Array.from(w), hs = Graph.minRate(g, w), bestCost = routeCost(best, w), bestLen = routeLen(g, best), accepted = [best];
    let factor = 1.0;
    for (let iter = 0; iter < 9 && found.length < want; iter++) {
      factor += 0.45;
      for (const r of accepted) for (const e of r) {
        if (wp[e] === Infinity) continue; wp[e] = Math.max(wp[e], w[e] * factor);
        const rv = g.rev ? g.rev[e] : -1; if (rv >= 0 && wp[rv] !== Infinity) wp[rv] = Math.max(wp[rv], w[rv] * (1 + (factor - 1) * 0.5));
      }
      const r = Graph.astar(g, s, t, wp, { hs, heuristic: 'euclid' });
      if (!isFinite(r.cost) || !r.edges.length) continue;
      const cost = routeCost(r.edges, w), stretch = cost / bestCost;
      if (stretch > maxStretch) break;
      let dup = false, worst = 0;
      for (const a of accepted) { const sh = sharedLength(g, r.edges, a) / Math.max(1, routeLen(g, r.edges)); worst = Math.max(worst, sh); if (sh > maxShared) dup = true; }
      if (dup) continue;
      accepted.push(r.edges); found.push({ edges: r.edges, cost, dist: routeLen(g, r.edges), shared: sharedLength(g, r.edges, best) / Math.max(1, routeLen(g, r.edges)), stretch });
    }
    return found;
  }
  return { alternatives, routeLen, routeCost, sharedLength };
});
