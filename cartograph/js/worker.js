/* CARTOGRAPH - worker.js : runs Cg.build.run off the main thread so the page stays responsive while the city is generated. */
'use strict';
importScripts('util.js', 'citygen.js', 'graph.js', 'ch.js', 'build.js');
self.onmessage = function (ev) {
  const d = ev.data;
  if (d.cmd !== 'build') return;
  try {
    const r = self.Cg.build.run(d.seed, d.opts, (msg, f) => self.postMessage({ type: 'progress', msg, f }));
    self.postMessage({ type: 'done', result: r });
  } catch (e) { self.postMessage({ type: 'error', message: String(e && e.stack || e) }); }
};
