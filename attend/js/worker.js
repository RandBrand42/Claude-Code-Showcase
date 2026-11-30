/* ATTEND - worker.js : the training Web Worker. It loads the same modules the page loads and answers Host messages, so the model,
 * the optimiser and every analysis run off the main thread and the interface stays smooth while the loss falls. */
'use strict';
importScripts('rand.js', 'ad.js', 'gpt.js', 'optim.js', 'tokenizer.js', 'corpus.js', 'sample.js', 'ckpt.js', 'analysis.js', 'train.js');
const host = new self.Attend.train.Host(function (msg, transfer) { self.postMessage(msg, transfer || []); }, { sliceMs: 45 });
self.onmessage = function (ev) { host.handle(ev.data); };
self.postMessage({ evt: 'ready' });
