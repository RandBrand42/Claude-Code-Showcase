/* ATTEND - backend.js : where the model lives. Tries a Web Worker; if it cannot start (file:// in some browsers, blocked workers,
 * ?noworker) it runs the very same Host on the main thread in short slices. Either way the page sees one promise-based interface:
 *   const b = await Attend.backend.create(); b.call('build', spec).then(...); b.on('progress', fn);   b.mode === 'worker' | 'main thread'  */
(function (g) {
  'use strict';
  const A = g.Attend;

  function Listeners() { this.m = {}; }
  Listeners.prototype.on = function (evt, fn) { (this.m[evt] = this.m[evt] || []).push(fn); };
  Listeners.prototype.emit = function (evt, data) { const a = this.m[evt]; if (a) for (let i = 0; i < a.length; i++) a[i](data); };

  function make(post) {
    // post(msg, transfer) sends a command to wherever the host lives; handlers are fed with incoming messages via deliver().
    const L = new Listeners(), pending = new Map(); let nextId = 1;
    const api = {
      mode: 'worker',
      call(cmd, args) { return new Promise((res, rej) => { const id = nextId++; pending.set(id, { res, rej }); post({ id, cmd, args: args || {} }); }); },
      on(evt, fn) { L.on(evt, fn); },
      deliver(m) {
        if (m.evt) { L.emit(m.evt, m); return; }
        const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.ok ? p.res(m.result) : p.rej(new Error(m.error));
      },
      terminate() { /* replaced below */ },
    };
    return api;
  }

  function mainThread() {
    const b = make((msg) => { setTimeout(() => host.handle(msg), 0); });
    const host = new A.train.Host((msg) => { setTimeout(() => b.deliver(msg), 0); }, { sliceMs: 12 });
    b.mode = 'main thread'; b.terminate = function () { host.cmd_pause(); };
    return b;
  }

  /** Resolves to a ready backend. opts.forceMain: skip the worker. */
  function create(opts) {
    opts = opts || {};
    return new Promise((resolve) => {
      const fallback = (why) => { const b = mainThread(); b.note = why; resolve(b); };
      if (opts.forceMain || typeof Worker === 'undefined') return fallback(opts.forceMain ? 'forced' : 'no Worker support');
      let w, done = false;
      try { w = new Worker('js/worker.js'); } catch (e) { return fallback('worker blocked: ' + (e && e.name)); }
      const b = make((msg, tr) => w.postMessage(msg, tr || []));
      b.terminate = function () { try { w.terminate(); } catch (e) { /* gone */ } };
      const timer = setTimeout(() => { if (done) return; done = true; try { w.terminate(); } catch (e) { /* ignore */ } fallback('worker did not start'); }, 4000);
      w.onmessage = (ev) => {
        const m = ev.data;
        if (m && m.evt === 'ready' && !done) { done = true; clearTimeout(timer); resolve(b); return; }
        b.deliver(m);
      };
      w.onerror = (ev) => { if (!done) { done = true; clearTimeout(timer); try { w.terminate(); } catch (e) { /* ignore */ } fallback('worker failed to load'); } else if (ev && ev.preventDefault) { /* runtime error inside the worker: surfaced via call() rejections */ } };
    });
  }

  A.backend = { create };
})(typeof self !== 'undefined' ? self : this);
