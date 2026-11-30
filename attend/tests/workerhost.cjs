// Entry point for a node worker_threads Worker that runs the same Host the browser Web Worker runs (see js/worker.js).
// Not a test (the runner only picks *.test.mjs and test-*.mjs).
const { parentPort } = require('node:worker_threads');
const T = require('../js/train.js');
const host = new T.Host((msg, transfer) => parentPort.postMessage(msg, transfer || []), { sliceMs: 20 });
parentPort.on('message', (m) => host.handle(m));
