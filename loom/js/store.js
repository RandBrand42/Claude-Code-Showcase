/* LOOM - store.js : the document session. Owns the CRDT replica, the transport (BroadcastChannel, or storage events as a fallback),
 * presence (cursors, selections, live drags), persistence, selection, clipboard and the cached Scene everything renders from. */
(function () {
  'use strict';
  const L = (window.Loom = window.Loom || {}), C = L.crdt, A = L.actions, S = L.scene;
  const params = new URLSearchParams(location.search);
  const room = (params.get('room') || 'main').replace(/[^\w-]/g, '').slice(0, 32) || 'main';
  const NAMES = ['Fox', 'Heron', 'Otter', 'Lynx', 'Wren', 'Ibis', 'Newt', 'Koi', 'Puffin', 'Marten', 'Tern', 'Gecko'];
  const COLORS = ['#ff8a3d', '#4c8dff', '#a86bff', '#f2c230', '#ff5c6c', '#22c7e6', '#e879f9', '#8bd450'];
  const listeners = {};
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } };

  function openTransport(onmsg) {
    if (params.get('transport') !== 'ls' && typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel('loom-' + room);
      bc.onmessage = (e) => onmsg(e.data);
      return { kind: 'BroadcastChannel', post: (m) => bc.postMessage(m), close: () => bc.close() };
    }
    const key = 'loom:bus:' + room; let k = 0;
    window.addEventListener('storage', (e) => { if (e.key === key && e.newValue) { try { onmsg(JSON.parse(e.newValue).m); } catch (err) { /* malformed */ } } });
    return { kind: 'storage events', post: (m) => { try { localStorage.setItem(key, JSON.stringify({ k: ++k + Math.random(), m })); localStorage.removeItem(key); } catch (e) { /* quota */ } }, close() {} };
  }

  const store = {
    room, online: true, peers: new Map(), recent: [], selection: [], drafts: {}, over: {}, remoteOver: {}, liveVer: 0, pendingSave: [], opsAuthored: 0,
    on(ev, fn) { (listeners[ev] || (listeners[ev] = [])).push(fn); return fn; },
    emit(ev, a) { for (const fn of listeners[ev] || []) fn(a); },

    async init() {
      const ident = (+lsGet('loom:ident') || 0) + 1; lsSet('loom:ident', String(ident));
      const rid = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
      this.me = { id: rid, name: NAMES[ident % NAMES.length], color: COLORS[ident % COLORS.length], cursor: null, tool: 'v' };
      this.doc = new C.Doc(rid);
      this.persist = await L.persist.open(room, params.get('storage') === 'ls');
      let saved = []; try { saved = await this.persist.load(); } catch (e) { saved = []; }
      this.doc.applyAll(saved);
      if (!this.doc.opCount()) { const seed = L.demo.ops(); this.doc.applyAll(seed); this.queueSave(seed); }
      this.transport = openTransport((m) => this.onMessage(m));
      this.peer = new L.peer.Peer(this.doc, (m) => this.transport.post(m), (ops) => { this.note(ops); this.queueSave(ops); this.afterDoc(true); });
      this.peer.hello(); this.sendPresence();
      setInterval(() => { if (this.online) { this.peer.tick(); this.sendPresence(); } this.prune(); }, 2500);
      window.addEventListener('pagehide', () => { this.transport.post({ t: 'bye', from: rid }); this.flushSave(); });
      this.afterDoc(false);
    },

    // ---- scene ---------------------------------------------------------------------------------------------------------------
    scene() {
      const key = this.doc.version + ':' + this.liveVer;
      if (key !== this._sk) { this._scene = S.build(this.doc, { over: { ...this.remoteOver, ...this.over }, drafts: this.drafts }); this._sk = key; }
      return this._scene;
    },
    /** transient previews (drag in progress). null clears. Merged into the scene and broadcast as presence. */
    setOver(map) { this.over = map || {}; this.liveVer++; this.livePresence(); this.emit('live'); },
    setDraft(id, props) { if (props) this.drafts[id] = props; else delete this.drafts[id]; this.liveVer++; this.livePresence(); this.emit('live'); },
    clearLive() { this.over = {}; this.drafts = {}; this.liveVer++; this.livePresence(); this.emit('live'); },

    // ---- edits ---------------------------------------------------------------------------------------------------------------
    /** run fn(tx, scene) as one undoable transaction; ops are shared with other tabs immediately */
    txn(fn) {
      const sc = this.scene();
      const ops = this.doc.transact((tx) => fn(tx, sc));
      this.shipped(ops); return ops;
    },
    shipped(ops) {
      if (!ops.length) return;
      this.opsAuthored += ops.length; this.note(ops); this.peer.publish(ops); this.queueSave(ops); this.afterDoc(false);
    },
    undo() { this.shipped(this.doc.undo()); this.emit('history'); },
    redo() { this.shipped(this.doc.redo()); this.emit('history'); },
    /** a short feed of the latest operations (shown in the empty inspector, handy for seeing sync happen) */
    note(ops) { for (const op of ops.slice(-6)) this.recent.push({ r: op.r, o: op.o, k: op.k, c: op.c }); if (this.recent.length > 8) this.recent.splice(0, this.recent.length - 8); },
    nameOf(rid) { if (rid === this.me.id) return 'You'; const p = this.peers.get(rid); return p ? p.name : rid.slice(0, 4); },
    colorOf(rid) { if (rid === this.me.id) return 'var(--accent)'; const p = this.peers.get(rid); return p ? p.color : 'var(--ink-3)'; },
    afterDoc(remote) {
      const sc = this.scene(), keep = this.selection.filter((id) => sc.has(id));
      if (keep.length !== this.selection.length) { this.selection = keep; this.emit('sel'); this.livePresence(); }
      this.emit('doc', { remote });
    },

    // ---- selection ------------------------------------------------------------------------------------------------------------
    select(ids) {
      ids = ids.filter((id, i) => ids.indexOf(id) === i);
      if (ids.length === this.selection.length && ids.every((id, i) => id === this.selection[i])) return;
      this.selection = ids; this.emit('sel'); this.livePresence();
    },
    toggleSel(id) { this.select(this.selection.includes(id) ? this.selection.filter((x) => x !== id) : [...this.selection, id]); },

    // ---- clipboard (shared between tabs through localStorage) --------------------------------------------------------------------
    copy(ids) { if (!ids.length) return false; this.clip = A.copyData(this.scene(), ids); lsSet('loom:clip', JSON.stringify(this.clip)); return true; },
    paste(at) {
      let data = this.clip; const raw = lsGet('loom:clip'); if (raw) { try { data = JSON.parse(raw); } catch (e) { /* keep memory copy */ } }
      if (!data || !data.objs) return [];
      let out = [];
      this.txn((tx, sc) => { out = A.paste(tx, sc, data, undefined, at === undefined ? 16 : at); });
      this.select(out); return out;
    },

    // ---- network -------------------------------------------------------------------------------------------------------------------
    setOnline(on) {
      if (on === this.online) return;
      if (!on) { this.peers.clear(); this.remoteOver = {}; this.liveVer++; }
      this.online = on; this.peer.setOnline(on);
      if (on) this.sendPresence();
      this.emit('status'); this.emit('presence'); this.emit('live');
    },
    onMessage(m) {
      if (!this.online || !m || m.from === this.me.id) return;
      if (m.t === 'presence') this.gotPresence(m);
      else if (m.t === 'bye') { if (this.peers.delete(m.from)) { this.rebuildRemote(); this.emit('presence'); } }
      else { if (m.t === 'hello') this.sendPresence(); this.peer.receive(m); }
    },
    sendPresence() {
      if (!this.online || !this.transport) return;
      const live = { ...this.over }; for (const id in this.drafts) live[id] = this.drafts[id];
      this.transport.post({ t: 'presence', from: this.me.id, name: this.me.name, color: this.me.color, cursor: this.me.cursor, sel: this.selection, tool: this.me.tool, live: Object.keys(live).length ? live : null });
    },
    livePresence() {
      if (this._pt || !this.transport) return;
      this._pt = setTimeout(() => { this._pt = 0; this.sendPresence(); }, 33);
    },
    setCursor(p) { this.me.cursor = p; this.livePresence(); },
    gotPresence(m) {
      const had = this.peers.has(m.from);
      this.peers.set(m.from, { id: m.from, name: m.name, color: m.color, cursor: m.cursor, sel: m.sel || [], tool: m.tool, live: m.live, seen: performance.now() });
      this.rebuildRemote();
      this.emit('presence', { joined: !had });
    },
    rebuildRemote() {
      const o = {}; for (const p of this.peers.values()) if (p.live) for (const id in p.live) o[id] = p.live[id];
      this.remoteOver = o; this.liveVer++; this.emit('live');
    },
    prune() {
      const now = performance.now(); let gone = false;
      for (const [id, p] of this.peers) if (now - p.seen > 8000) { this.peers.delete(id); gone = true; }
      if (gone) { this.rebuildRemote(); this.emit('presence'); }
    },

    // ---- persistence ------------------------------------------------------------------------------------------------------------------
    queueSave(ops) { if (!ops.length) return; this.pendingSave.push(...ops); if (!this._st) this._st = setTimeout(() => this.flushSave(), 250); },
    flushSave() { clearTimeout(this._st); this._st = 0; const ops = this.pendingSave.splice(0); if (ops.length && this.persist) this.persist.save(ops).catch(() => {}); },
    async resetDocument() {
      // a "new document" is a set of ordinary operations (delete everything), so it merges and undoes like any other edit
      this.txn((tx, sc) => { for (const id of sc.roots) tx.remove(id); }); this.select([]);
    },
    status() {
      return { online: this.online, peers: this.peers.size, transport: this.transport ? this.transport.kind : '-', storage: this.persist ? this.persist.kind : '-', ops: this.doc.opCount(), pending: this.peer ? this.peer.pending : 0 };
    },
  };
  L.store = store;
})();
