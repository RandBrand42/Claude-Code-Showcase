/* CARTOGRAPH - build.js : the heavy, one-off preprocessing as a single function: generate the city, build the routing graph,
 * run the classic contraction-hierarchy build and the nested-dissection skeleton for live re-weighting. Runs inside a Web Worker
 * (worker.js) and, if workers are unavailable, on the main thread. Everything it returns is plain typed arrays (structured-clone safe). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./citygen.js'), require('./graph.js'), require('./ch.js'));
  else { root.Cg = root.Cg || {}; root.Cg.build = factory(root.Cg.citygen, root.Cg.graph, root.Cg.ch); }
})(typeof self !== 'undefined' ? self : this, function (CityGen, Graph, CH) {
  'use strict';
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  function run(seed, opts, progress) {
    const say = progress || (() => {}), T = {}; let t = now();
    say('Surveying terrain, districts and streets', 0.05);
    const city = CityGen.generate(seed, opts); T.generate = now() - t; t = now();
    say('Building the routing graph', 0.45);
    const g = Graph.build(city); T.graph = now() - t; t = now();
    say('Contracting nodes (edge difference + witness searches)', 0.55);
    const ch = CH.build(g); T.ch = now() - t; t = now();
    say('Preparing the customisable hierarchy', 0.9);
    const rank = CH.ndOrder(g), cch = CH.buildCCH(g, rank); delete cch.tLow; T.cch = now() - t;
    say('Done', 1);
    T.total = T.generate + T.graph + T.ch + T.cch;
    return { city, ch, cch, timings: T };
  }
  return { run };
});
