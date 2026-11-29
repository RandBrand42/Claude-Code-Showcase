/* LOOM - peer.js : the sync protocol between replicas. Pure: it only needs a `send(message)` function (broadcast to every other
 * replica), so the same code runs over BroadcastChannel in the page and over a simulated lossy network in the tests.
 *
 *   hello {from, vec}            "I just joined / came back online, this is what I have"
 *   ops   {from, to?, ops, vec?, want?}   operations; a reply to hello carries my vector and asks for a return delivery (want)
 *
 * Going offline stops both sending and receiving; the log itself is the queue, so reconnecting is just another hello and the
 * two sides trade whatever the other is missing. A periodic `tick()` repeats the hello as cheap anti-entropy.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Loom = root.Loom || {}; root.Loom.peer = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const CHUNK = 1500;

  class Peer {
    constructor(doc, send, onRemote) {
      this.doc = doc; this.send = send; this.onRemote = onRemote || (() => {});
      this.online = true; this.pending = 0;     // pending = operations authored while offline, not yet shared
    }
    /** call after authoring operations locally */
    publish(ops) {
      if (!ops.length) return;
      if (this.online) this.send({ t: 'ops', from: this.doc.rid, ops });
      else this.pending += ops.length;
    }
    hello() { if (this.online) this.send({ t: 'hello', from: this.doc.rid, vec: this.doc.vector() }); }
    tick() { this.hello(); }
    setOnline(on) {
      if (on === this.online) return;
      this.online = on;
      if (on) { this.pending = 0; this.hello(); }
    }
    _ship(to, ops, vec, want) {
      for (let i = 0; i < ops.length || i === 0; i += CHUNK) {
        this.send({ t: 'ops', from: this.doc.rid, to, ops: ops.slice(i, i + CHUNK), vec: i === 0 ? vec : undefined, want: i === 0 ? want : undefined });
        if (!ops.length) break;
      }
    }
    /** handle a message from another replica; returns the operations that were new here */
    receive(msg) {
      if (!this.online || !msg || msg.from === this.doc.rid || (msg.to && msg.to !== this.doc.rid)) return [];
      if (msg.t === 'hello') {
        this._ship(msg.from, this.doc.missing(msg.vec), this.doc.vector(), true);
        return [];
      }
      if (msg.t === 'ops') {
        const fresh = this.doc.applyAll(msg.ops || []);
        if (msg.want && msg.vec) {
          const mine = this.doc.missing(msg.vec);
          if (mine.length) this._ship(msg.from, mine, undefined, false);
        }
        if (fresh.length) this.onRemote(fresh);
        return fresh;
      }
      return [];
    }
  }
  return { Peer, CHUNK };
});
