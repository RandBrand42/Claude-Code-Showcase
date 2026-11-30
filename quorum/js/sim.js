/* QUORUM - sim.js : a deterministic simulator for a Raft cluster.
 *
 * Everything that could be nondeterministic is a seeded draw or a scheduled event: a virtual clock, a priority queue of events,
 * a message network with delay, loss, duplication, reordering, symmetric and one-way partitions and slow links; servers with
 * per-node clock skew and a simulated disk whose unsynced writes can be lost or torn by a crash; clients with retry; a chaos
 * "monkey". The same config + seed + command script always produces a bit-identical run (sim.traceHash).
 *
 * Events: D deliver, W node wake-up, S fsync complete, C command, T client timer, G workload, M monkey.
 * Commands (sim.apply) are plain objects, so a run is fully described by (config, [{at, cmd}]), which is what time travel replays.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'), require('./raft.js'), require('./invariants.js'), require('./lin.js'));
  else { root.Qm = root.Qm || {}; root.Qm.Sim = factory(root.Qm.Util, root.Qm.Raft, root.Qm.Monitor, root.Qm.Lin); }
})(typeof self !== 'undefined' ? self : this, function (U, R, M, Lin) {
  'use strict';

  const KIND = { D: 1, W: 2, S: 3, C: 4, T: 5, G: 6, M: 7, K: 8 };
  const ROLE = { follower: 0, precandidate: 1, candidate: 2, leader: 3 };
  const TNAME = { AE: 'AppendEntries', AER: 'AppendEntries reply', RV: 'RequestVote', RVR: 'vote reply', PV: 'PreVote', PVR: 'PreVote reply', IS: 'InstallSnapshot', CReq: 'client request', CRep: 'client reply' };
  const MTYPE = { AE: 1, AER: 2, RV: 3, RVR: 4, PV: 5, PVR: 6, IS: 7, CReq: 8, CRep: 9 };
  const TICK = 25;                                           // a quiet clock tick so virtual time always moves, even with every server down
  const DEFAULTS = {
    seed: 1, n: 5, pool: 7, verbose: false,
    raft: {},                                              // overrides for raft.DEFAULTS (electionMin, snapshotThreshold, noop ...)
    net: { dmin: 5, dmax: 25, loss: 0, dup: 0, reorder: 0 },
    disk: { fsyncMin: 1, fsyncMax: 4 },
    mutations: {},
    clientTimeout: 300, maxAttempts: 25,
  };

  class Sim {
    constructor(cfg) {
      cfg = Object.assign({}, DEFAULTS, cfg || {}); cfg.net = Object.assign({}, DEFAULTS.net, cfg.net || {}); cfg.disk = Object.assign({}, DEFAULTS.disk, cfg.disk || {});
      this.cfg = cfg; this.verbose = !!cfg.verbose;
      this.rng = U.mulberry32(cfg.seed); this.crng = U.mulberry32(U.mix32(cfg.seed, 0xC4A05)); this.rng(); this.crng();
      this.now = 0; this.seq = 0; this.nEvents = 0; this.q = new U.Heap(); this.halted = false;
      this.mutations = Object.assign({}, cfg.mutations);
      this.raftOpts = Object.assign({}, R.DEFAULTS, cfg.raft, { mutations: this.mutations });
      this.hasher = new U.Hasher(); this.msgId = 0;
      this.net = { cut: new Set(), slow: new Map(), linkLoss: new Map(), loss: cfg.net.loss, dup: cfg.net.dup, reorder: cfg.net.reorder, dmin: cfg.net.dmin, dmax: cfg.net.dmax, inflight: new Map(), drops: [], sent: 0, delivered: 0, dropped: 0, duplicated: 0, byType: {} };
      this.ids = []; for (let i = 1; i <= cfg.pool; i++) this.ids.push(i);
      this.keepEvents = true; this.stats = { kill: 0, bounce: 0, torn: 0, lost: 0, kept: 0, crashOnWrite: 0, start: 0, partition: 0, isolate: 0, cut: 0, heal: 0, loss: 0, dup: 0, reorder: 0, slow: 0, skew: 0, timeout: 0, snapshot: 0, add: 0, remove: 0, client: 0 }; this.nodes = {}; this.clients = {}; this.history = []; this.curNotes = []; this.events = [];
      this.wl = { on: false, tok: 0, every: 100, nClients: 3, keys: ['x', 'y', 'z'], counter: 0, last: {} };
      this.monkey = { on: false, tok: 0, every: 250, membership: false };
      this.mon = new M.Monitor(this);
      const members = this.ids.slice(0, cfg.n);
      for (const id of this.ids) {
        const node = { id, alive: true, raft: null, epoch: 0, rate: 1, offset: 0, wakeGen: 0, wakeAt: Infinity, rng: null,
          disk: { durable: { term: 0, votedFor: null, snap: { index: 0, term: 0, config: members.indexOf(id) >= 0 ? members.slice() : [], state: R.newSM() }, log: [] }, pending: [], writeSeq: 0, syncedSeq: 0, lastSync: 0, outbox: [] } };
        this.nodes[id] = node;
      }
      for (const id of this.ids) { this._boot(this.nodes[id]); this._resched(this.nodes[id]); }
      this._push(TICK, 'K', null);
    }

    // ------------------------------------------------------------------ nodes
    _env(node) {
      const sim = this;
      return {
        now: () => node.offset + node.rate * sim.now,
        rng: () => node.rng(),
        send: (to, msg, dep) => sim._sendFrom(node, to, msg, dep),
        diskWrite: (ops) => sim._diskWrite(node, ops),
        onLeader: (id, term) => sim.mon.onLeader(id, term),
        onCommit: (id, term, from, ents) => sim.mon.onCommit(id, term, from, ents),
        onApply: (id, idx, e, ex) => sim.mon.onApply(id, idx, e, ex),
        onSnapshot: (id, snap) => sim.mon.onSnapshot(id, snap),
        note: (id, kind, text) => { if (sim.verbose) sim.curNotes.push({ id, kind, text }); },
      };
    }
    _boot(node) {
      const d = node.disk.durable;
      node.rng = U.mulberry32(U.mix32(U.mix32(U.mix32(this.cfg.seed, node.id), node.epoch + 1), 0x51ed27)); node.rng(); node.rng();
      node.raft = new R.RaftNode(node.id, this.raftOpts, this._env(node), { term: d.term, votedFor: d.votedFor, snap: d.snap, log: d.log.slice() });
    }
    leader() { let best = null; for (const id of this.ids) { const n = this.nodes[id]; if (n.alive && n.raft.role === 'leader' && (!best || n.raft.term > best.raft.term)) best = n; } return best ? best.id : null; }
    aliveIds() { return this.ids.filter((i) => this.nodes[i].alive); }
    members() { const l = this.leader(); if (l) return this.nodes[l].raft.config.slice(); const a = this.aliveIds().map((i) => this.nodes[i].raft).filter((r) => r.config.length).sort((x, y) => y.cfgIndex - x.cfgIndex); return a.length ? a[0].config.slice() : []; }
    toReal(node, local) { return (local - node.offset) / node.rate; }

    _resched(node) {
      if (!node.alive) { node.wakeAt = Infinity; return; }
      const w = node.raft.nextWake();
      if (w === Infinity) { if (node.wakeAt !== Infinity) { node.wakeGen++; node.wakeAt = Infinity; } return; }
      const t = Math.max(this.toReal(node, w), this.now + 1e-3);
      if (node.wakeAt === t) return;
      node.wakeGen++; node.wakeAt = t; this._push(t, 'W', { id: node.id, gen: node.wakeGen });
    }
    _push(t, k, d) { this.q.push({ t, s: ++this.seq, k, d }); }
    _post(node) { this._resched(node); this.mon.after(node.id); }

    // ------------------------------------------------------------------ disk
    _diskWrite(node, ops) {
      const dk = node.disk, seq = ++dk.writeSeq; dk.pending.push({ seq, ops });
      const c = this.cfg.disk, lat = c.fsyncMin + this.rng() * (c.fsyncMax - c.fsyncMin);
      const t = Math.max(this.now + lat, dk.lastSync); dk.lastSync = t;
      this._push(t, 'S', { id: node.id, seq, epoch: node.epoch });
      return seq;
    }
    _fsync(node, seq) {
      const dk = node.disk;
      while (dk.pending.length && dk.pending[0].seq <= seq) R.applyOps(dk.durable, dk.pending.shift().ops);
      dk.syncedSeq = seq;
      const ob = dk.outbox; let k = 0;
      while (k < ob.length && ob[k].dep <= seq) { this._transmit(node.id, ob[k].to, ob[k].body); k++; }
      if (k) ob.splice(0, k);
      node.raft.onSynced(seq);
    }

    // ------------------------------------------------------------------ network
    _sendFrom(node, to, body, dep) {
      if (dep > node.disk.syncedSeq) node.disk.outbox.push({ to, body, dep }); else this._transmit(node.id, to, body);
    }
    _blocked(a, b) { return this.net.cut.size > 0 && typeof a === 'number' && typeof b === 'number' && this.net.cut.has(a + '>' + b); }
    _drop(from, to, body, reason) {
      const n = this.net; n.dropped++; n.drops.push({ t: this.now, from, to, type: body.type, reason }); if (n.drops.length > 64) n.drops.shift();
      if (this.verbose) this.curNotes.push({ id: typeof from === 'number' ? from : to, kind: 'drop', text: TNAME[body.type] + ' ' + (typeof from === 'number' ? 'S' + from : from) + ' → ' + (typeof to === 'number' ? 'S' + to : to) + ' lost: ' + reason });
    }
    _transmit(from, to, body) {
      const n = this.net; n.sent++; n.byType[body.type] = (n.byType[body.type] || 0) + 1;
      if (this._blocked(from, to)) return this._drop(from, to, body, 'partition');
      let p = n.loss; if (n.linkLoss.size) { const l = n.linkLoss.get(from + '>' + to); if (l !== undefined && l > p) p = l; }
      if (p > 0 && this.rng() < p) return this._drop(from, to, body, 'loss');
      this._enqueue(from, to, body);
      if (n.dup > 0 && this.rng() < n.dup) { n.duplicated++; this._enqueue(from, to, body); }
    }
    _enqueue(from, to, body) {
      const n = this.net;
      let d = n.dmin + this.rng() * (n.dmax - n.dmin);
      if (n.slow.size) { const f = n.slow.get(from + '>' + to); if (f) d *= f; }
      if (n.reorder > 0 && this.rng() < n.reorder) d += this.rng() * n.dmax * 4;
      d = Math.round(d * 100) / 100;
      const m = { id: ++this.msgId, from, to, body, t0: this.now, t1: this.now + d };
      n.inflight.set(m.id, m); this._push(m.t1, 'D', m);
    }

    // ------------------------------------------------------------------ clients and history
    _client(cid) { return this.clients[cid] || (this.clients[cid] = { id: cid, seq: 0, hint: null, rr: 0, cur: null, queue: [] }); }
    clientOp(cid, op) {
      const c = this._client(cid);
      if (c.cur) { c.queue.push(op); return; }
      this._clientStart(c, op);
    }
    _clientStart(c, op) {
      const seq = ++c.seq;
      const h = { id: this.history.length, cid: c.id, seq, kind: op.t, key: op.k, invoke: this.now, ret: null };
      if (op.t === 'put') h.value = op.v; else if (op.t === 'cas') { h.exp = op.e; h.nv = op.v; }
      this.history.push(h);
      c.cur = { seq, op, h, attempts: 0, tok: 0 };
      this._clientSend(c);
    }
    _clientSend(c) {
      const cur = c.cur; cur.attempts++; cur.tok++;
      if (cur.attempts > (c.maxAttempts || this.cfg.maxAttempts)) { cur.h.gaveUp = true; c.cur = null; this._clientNext(c); return; }
      let target = c.hint;
      if (target === null || target === undefined) { target = this.ids[c.rr % this.ids.length]; c.rr++; }
      this._transmit(c.id, target, { type: 'CReq', cid: c.id, seq: cur.seq, kind: cur.op.t === 'get' ? 'r' : 'w', op: cur.op });
      this._push(this.now + this.cfg.clientTimeout, 'T', { cid: c.id, tok: cur.tok, to: true });
    }
    _clientNext(c) { if (!c.cur && c.queue.length) this._clientStart(c, c.queue.shift()); }
    _clientRecv(from, cid, body) {
      const c = this.clients[cid]; if (!c || !c.cur || body.seq !== c.cur.seq) return;
      const cur = c.cur, h = cur.h;
      if (body.ok) {
        h.ret = this.now;
        if (h.kind === 'get') h.out = body.value; else if (h.kind === 'cas') { h.ok = body.res.ok; h.prev = body.res.prev; } else h.ok = true;
        c.hint = typeof from === 'number' ? from : c.hint; c.cur = null;
        if (this.verbose) this.curNotes.push({ id: from, kind: 'client', text: cid + ' ' + this.fmtOp(h) + ' completed' });
        this._clientNext(c);
      } else {
        cur.tok++; c.hint = body.leader != null ? body.leader : null;
        this._push(this.now + (c.hint != null ? 4 : 40), 'T', { cid, tok: cur.tok });
      }
    }
    fmtOp(h) {
      switch (h.kind) {
        case 'put': return 'put ' + h.key + '=' + h.value;
        case 'get': return 'get ' + h.key + (h.ret !== null ? ' -> ' + (h.out === null || h.out === undefined ? 'nil' : h.out) : '');
        case 'cas': return 'cas ' + h.key + ' ' + (h.exp === null ? 'nil' : h.exp) + '->' + (h.nv === null ? 'nil' : h.nv) + (h.ret !== null ? (h.ok ? ' ok' : ' failed') : '');
        default: return 'del ' + h.key;
      }
    }
    _workloadOp() {
      const w = this.wl, r = this.crng(), k = w.keys[Math.floor(this.crng() * w.keys.length)];
      const cid = 'c' + (1 + Math.floor(this.crng() * w.nClients));
      let op;
      if (r < 0.42) { w.counter++; w.last[k] = 'v' + w.counter; op = { t: 'put', k, v: 'v' + w.counter }; }
      else if (r < 0.76) op = { t: 'get', k };
      else if (r < 0.95) { w.counter++; const e = this.crng() < 0.7 && w.last[k] !== undefined ? w.last[k] : null; w.last[k] = 'v' + w.counter; op = { t: 'cas', k, e, v: 'v' + w.counter }; }
      else op = { t: 'del', k };
      this.clientOp(cid, op);
    }

    // ------------------------------------------------------------------ commands
    _resolve(id) {
      if (typeof id === 'number') return id;
      const alive = this.aliveIds();
      if (id === 'leader') return this.leader();
      if (id === 'random') return alive.length ? alive[Math.floor(this.crng() * alive.length)] : null;
      if (id === 'follower') { const l = this.leader(), f = alive.filter((x) => x !== l); return f.length ? f[Math.floor(this.crng() * f.length)] : null; }
      if (id === 'dead') { const d = this.ids.filter((x) => !this.nodes[x].alive); return d.length ? d[Math.floor(this.crng() * d.length)] : null; }
      return null;
    }
    _note(id, kind, text) { if (this.verbose) this.curNotes.push({ id, kind, text }); }
    /** Apply a command now. Returns true when it did something. */
    apply(cmd) {
      const hs = this.hasher; hs.add(KIND.C).add(cmd.t.length).add(cmd.t.charCodeAt(0)).add(typeof cmd.id === 'number' ? cmd.id : 0);
      const net = this.net; if (this.stats[cmd.t] !== undefined) this.stats[cmd.t]++;
      switch (cmd.t) {
        case 'kill': { const id = this._resolve(cmd.id); if (id === null || !this.nodes[id].alive) return false; this.crash(id, cmd.disk || 'random'); return true; }
        case 'start': { const id = this._resolve(cmd.id); if (id === null || this.nodes[id].alive) return false; this.restart(id); return true; }
        case 'partition': {
          const g = cmd.groups; net.cut.clear();
          for (let i = 0; i < g.length; i++) for (let j = 0; j < g.length; j++) if (i !== j) for (const a of g[i]) for (const b of g[j]) net.cut.add(a + '>' + b);
          this._note(0, 'chaos', 'partition ' + g.map((x) => '{' + x.join(',') + '}').join(' | ')); return true;
        }
        case 'isolate': { const id = this._resolve(cmd.id); if (id === null) return false; net.cut.clear(); for (const o of this.ids) if (o !== id) { net.cut.add(id + '>' + o); net.cut.add(o + '>' + id); } this._note(id, 'chaos', 'server ' + id + ' isolated'); return true; }
        case 'cut': { net.cut.add(cmd.from + '>' + cmd.to); if (cmd.both) net.cut.add(cmd.to + '>' + cmd.from); this._note(cmd.from, 'chaos', 'link ' + cmd.from + (cmd.both ? '<>' : '>') + cmd.to + ' cut'); return true; }
        case 'uncut': { net.cut.delete(cmd.from + '>' + cmd.to); if (cmd.both) net.cut.delete(cmd.to + '>' + cmd.from); return true; }
        case 'heal': { net.cut.clear(); net.slow.clear(); net.linkLoss.clear(); net.loss = 0; net.dup = 0; net.reorder = 0; this._note(0, 'chaos', 'network healed'); return true; }
        case 'loss': net.loss = cmd.p; return true;
        case 'dup': net.dup = cmd.p; return true;
        case 'reorder': net.reorder = cmd.p; return true;
        case 'delay': net.dmin = cmd.min; net.dmax = cmd.max; return true;
        case 'slow': { const f = cmd.factor; if (f === 1) { net.slow.delete(cmd.a + '>' + cmd.b); net.slow.delete(cmd.b + '>' + cmd.a); } else { net.slow.set(cmd.a + '>' + cmd.b, f); net.slow.set(cmd.b + '>' + cmd.a, f); } this._note(cmd.a, 'chaos', 'link ' + cmd.a + '<>' + cmd.b + ' x' + f + ' slower'); return true; }
        case 'linkLoss': { if (cmd.p <= 0) { net.linkLoss.delete(cmd.a + '>' + cmd.b); net.linkLoss.delete(cmd.b + '>' + cmd.a); } else { net.linkLoss.set(cmd.a + '>' + cmd.b, cmd.p); net.linkLoss.set(cmd.b + '>' + cmd.a, cmd.p); } return true; }
        case 'skew': { const id = this._resolve(cmd.id); if (id === null) return false; const n = this.nodes[id], loc = n.offset + n.rate * this.now; n.rate = cmd.rate; n.offset = loc - n.rate * this.now; this._note(id, 'chaos', 'clock of ' + id + ' now runs at ' + cmd.rate + 'x'); this._resched(n); return true; }
        case 'timeout': { const id = this._resolve(cmd.id); if (id === null || !this.nodes[id].alive) return false; const n = this.nodes[id]; n.raft.forceTimeout(); this._post(n); return true; }
        case 'snapshot': { const id = this._resolve(cmd.id); if (id === null || !this.nodes[id].alive) return false; const n = this.nodes[id]; const ok = n.raft.takeSnapshot(); n.raft._flush(); this._post(n); return ok; }
        case 'client': { const c = this._client(cmd.cid); if (cmd.persistent) c.maxAttempts = 1e9; if (cmd.once) c.maxAttempts = 1; if (cmd.to) c.hint = cmd.to; this.clientOp(cmd.cid, cmd.op); return true; }
        case 'add': case 'remove': {
          const l = this.leader(); if (l === null) { this._note(0, 'config', 'no leader to ' + cmd.t + ' server ' + cmd.id); return false; }
          const n = this.nodes[l], r = cmd.t === 'add' ? n.raft.adminAdd(cmd.id) : n.raft.adminRemove(cmd.id); this._post(n);
          if (!r.ok) this._note(l, 'config', cmd.t + ' ' + cmd.id + ' refused: ' + r.err);
          return r.ok;
        }
        case 'mutation': { if (cmd.on) this.mutations[cmd.name] = true; else delete this.mutations[cmd.name]; this._note(0, 'chaos', 'mutation ' + cmd.name + (cmd.on ? ' ON' : ' off')); return true; }
        case 'workload': { const w = this.wl; Object.assign(w, cmd.opts || {}); w.on = !!cmd.on; w.tok++; if (w.on) this._push(this.now + 1, 'G', { tok: w.tok }); return true; }
        case 'monkey': { const m = this.monkey; Object.assign(m, cmd.opts || {}); m.on = !!cmd.on; m.tok++; if (m.on) this._push(this.now + m.every, 'M', { tok: m.tok }); this._note(0, 'chaos', 'chaos monkey ' + (m.on ? 'ON' : 'off')); return true; }
        case 'recover': {
          net.cut.clear(); net.slow.clear(); net.linkLoss.clear(); net.loss = 0; net.dup = 0; net.reorder = 0; this.monkey.on = false; this.monkey.tok++;
          for (const id of this.ids) { const n = this.nodes[id]; if (!n.alive) this.restart(id); if (n.rate !== 1) { const loc = n.offset + n.rate * this.now; n.rate = 1; n.offset = loc - this.now; this._resched(n); } }
          this._note(0, 'chaos', 'everything recovered'); return true;
        }
        case 'note': this._note(0, 'note', cmd.text); return true;
        case 'crashOnWrite': { const id = this._resolve(cmd.id); if (id === null) return false; this.trap = { id, disk: cmd.disk || 'tear', after: cmd.after || 30 }; return true; }
        case 'bounce': { const id = this._resolve(cmd.id); if (id === null || !this.nodes[id].alive) return false; this.crash(id, cmd.disk || 'random'); this._push(this.now + (cmd.after || 20), 'C', { cmd: { t: 'start', id } }); return true; }
        default: return false;
      }
    }
    crash(id, mode) {
      const n = this.nodes[id], dk = n.disk; if (!n.alive) return;
      const ops = []; for (const w of dk.pending) for (const o of w.ops) ops.push(o);
      let keep = 0, how = mode;
      if (how === 'random') { const r = this.rng(); how = r < 0.4 ? 'lose' : r < 0.8 ? 'tear' : 'keep'; }
      if (how === 'keep') keep = ops.length; else if (how === 'tear') keep = ops.length ? Math.floor(this.rng() * ops.length) : 0; else keep = 0;
      if (typeof mode === 'object' && mode !== null) keep = Math.min(ops.length, mode.keep);
      R.applyOps(dk.durable, ops.slice(0, keep)); if (ops.length) { if (keep === ops.length) this.stats.kept++; else if (keep === 0) this.stats.lost++; else this.stats.torn++; }
      this._note(id, 'crash', 'server ' + id + ' crashes' + (ops.length ? '; ' + (keep === ops.length ? 'its pending writes reached the disk' : keep === 0 ? ops.length + ' unsynced write(s) lost' : 'disk write torn: ' + keep + ' of ' + ops.length + ' records survive') : ''));
      dk.pending = []; dk.outbox = []; dk.syncedSeq = dk.writeSeq;
      n.alive = false; n.epoch++; n.wakeGen++; n.wakeAt = Infinity;
      this.mon.onCrash(id);
    }
    restart(id) {
      const n = this.nodes[id]; if (n.alive) return;
      n.alive = true; this._boot(n); n.wakeAt = Infinity; this.mon.onRestart(id); this._note(id, 'restart', 'server ' + id + ' restarts from disk: term ' + n.raft.term + ', log ' + n.raft.lastIndex() + (n.raft.snap.index ? ' (snapshot @' + n.raft.snap.index + ')' : ''));
      this._post(n);
    }

    // ------------------------------------------------------------------ chaos monkey
    _monkeyAct() {
      const r = this.crng.bind(this), alive = this.aliveIds(), dead = this.ids.filter((i) => !this.nodes[i].alive);
      const pick = (a) => a[Math.floor(r() * a.length)];
      const hunt = this.monkey.profile === 'hunt';
      const acts = hunt ? [
        [14, () => ({ t: 'kill', id: 'leader', disk: 'random' })],
        [14, () => alive.length ? { t: 'bounce', id: pick(alive), after: 2 + Math.floor(r() * 120), disk: 'random' } : null],
        [8, () => alive.length ? { t: 'crashOnWrite', id: pick(alive), disk: pick(['tear', 'lose', 'random']), after: 5 + Math.floor(r() * 150) } : null],
        [10, () => ({ t: 'bounce', id: 'leader', after: 5 + Math.floor(r() * 400), disk: 'random' })],
        [14, () => ({ t: 'isolate', id: 'leader' })],
        [12, () => ({ t: 'heal' })],
        [12, () => dead.length ? { t: 'start', id: pick(dead) } : null],
        [6, () => ({ t: 'timeout', id: pick(this.ids) })],
        [6, () => { const g = [[], []]; for (const i of this.ids) g[r() < 0.5 ? 0 : 1].push(i); return g[0].length && g[1].length ? { t: 'partition', groups: g } : null; }],
        [4, () => ({ t: 'loss', p: pick([0, 0.1, 0.3]) })],
        [4, () => ({ t: 'reorder', p: pick([0, 0.3, 0.6]) })],
        [4, () => ({ t: 'dup', p: pick([0, 0.2]) })],
        [4, () => { const a = pick(this.ids), b = pick(this.ids); return a !== b ? { t: 'slow', a, b, factor: pick([1, 5, 12]) } : null; }],
        [4, () => ({ t: 'skew', id: pick(this.ids), rate: pick([0.5, 0.8, 1, 1.3]) })],
        [6, () => alive.length ? { t: 'kill', id: pick(alive), disk: 'random' } : null],
      ] : [
        [10, () => alive.length ? { t: 'kill', id: pick(alive), disk: 'random' } : null],
        [8, () => ({ t: 'kill', id: 'leader', disk: 'random' })],
        [7, () => alive.length ? { t: 'crashOnWrite', id: pick(alive), disk: pick(['tear', 'tear', 'lose', 'random']), after: 10 + Math.floor(r() * 300) } : null],
        [13, () => dead.length ? { t: 'start', id: pick(dead) } : null],
        [8, () => { const g = [[], []]; for (const i of this.ids) g[r() < 0.5 ? 0 : 1].push(i); return g[0].length && g[1].length ? { t: 'partition', groups: g } : null; }],
        [8, () => ({ t: 'isolate', id: 'leader' })],
        [4, () => ({ t: 'isolate', id: pick(this.ids) })],
        [5, () => { const a = pick(this.ids), b = pick(this.ids); return a !== b ? { t: 'cut', from: a, to: b, both: false } : null; }],
        [10, () => ({ t: 'heal' })],
        [6, () => ({ t: 'loss', p: pick([0, 0, 0.05, 0.15, 0.3]) })],
        [4, () => ({ t: 'dup', p: pick([0, 0.1, 0.3]) })],
        [3, () => ({ t: 'reorder', p: pick([0, 0.1, 0.4]) })],
        [4, () => { const a = pick(this.ids), b = pick(this.ids); return a !== b ? { t: 'slow', a, b, factor: pick([1, 4, 10]) } : null; }],
        [3, () => ({ t: 'skew', id: pick(this.ids), rate: pick([0.7, 0.85, 1, 1.2, 1.4]) })],
        [4, () => ({ t: 'timeout', id: pick(this.ids) })],
        [3, () => ({ t: 'snapshot', id: pick(this.ids) })],
        [this.monkey.membership ? 6 : 0, () => {
          const mem = this.members(); if (!mem.length || this.leader() === null) return null;
          const spare = this.ids.filter((i) => mem.indexOf(i) < 0);
          if (mem.length > 3 && (r() < 0.5 || !spare.length)) return { t: 'remove', id: pick(mem) };
          return spare.length ? { t: 'add', id: pick(spare) } : null;
        }],
      ];
      let tot = 0; for (const a of acts) tot += a[0];
      let x = r() * tot;
      for (const a of acts) { x -= a[0]; if (x <= 0) { const c = a[1](); if (c) this.apply(c); return; } }
    }

    // ------------------------------------------------------------------ the event loop
    /** Process the next event. Returns its record (when verbose) or true; null when the queue is empty. */
    step() {
      const h = this.hasher;
      for (;;) {
        const ev = this.q.pop(); if (!ev) return null;
        const d = ev.d; let node = null;
        if (ev.k === 'W') { node = this.nodes[d.id]; if (!node.alive || d.gen !== node.wakeGen) continue; }
        else if (ev.k === 'S') { node = this.nodes[d.id]; if (d.epoch !== node.epoch) continue; }
        else if (ev.k === 'T') { const c = this.clients[d.cid]; if (!c || !c.cur || c.cur.tok !== d.tok) continue; }
        else if (ev.k === 'G') { if (!this.wl.on || d.tok !== this.wl.tok) continue; }
        else if (ev.k === 'M') { if (!this.monkey.on || d.tok !== this.monkey.tok) continue; }
        this.now = ev.t; this.nEvents++;
        if (this.verbose) this.curNotes = [];
        let rec = null;
        if (this.verbose) rec = { i: this.nEvents, t: this.now, k: ev.k, node: 0 };
        h.add(KIND[ev.k]).add(Math.round(ev.t * 1000));
        switch (ev.k) {
          case 'D': {
            this.net.inflight.delete(d.id);
            const to = d.to; h.add(typeof d.from === 'number' ? d.from : 0).add(typeof to === 'number' ? to : 0).add(MTYPE[d.body.type]);
            if (rec) { rec.from = d.from; rec.to = to; rec.mt = d.body.type; rec.m = d.body; rec.node = typeof to === 'number' ? to : d.from; rec.sent = d.t0; }
            if (typeof to === 'string') { this.net.delivered++; this._clientRecv(d.from, to, d.body); break; }
            node = this.nodes[to];
            if (!node.alive) { this._drop(d.from, to, d.body, 'server down'); if (rec) rec.dropped = 'down'; node = null; break; }
            if (this._blocked(d.from, to)) { this._drop(d.from, to, d.body, 'partition'); if (rec) rec.dropped = 'partition'; node = null; break; }
            this.net.delivered++; node.raft.recv(d.from, d.body); break;
          }
          case 'W': node.raft.tick(); h.add(d.id); if (rec) rec.node = d.id; break;
          case 'S': this._fsync(node, d.seq); h.add(d.id); if (rec) rec.node = d.id; break;
          case 'T': { const c = this.clients[d.cid]; if (d.to) c.hint = null; this._clientSend(c); break; }
          case 'K': this._push(this.now + TICK, 'K', null); break;
          case 'C': this.apply(d.cmd); break;
          case 'G': { this._workloadOp(); const w = this.wl; this._push(this.now + w.every * (0.5 + this.crng()), 'G', { tok: w.tok }); break; }
          case 'M': { this._monkeyAct(); const m = this.monkey; this._push(this.now + m.every * (0.4 + this.crng() * 1.2), 'M', { tok: m.tok }); break; }
          default: break;
        }
        if (node) {
          const r = node.raft; h.add(r.term).add(ROLE[r.role]).add(r.lastIndex()).add(r.commitIndex).add(r.lastApplied).add(r.votedFor === null ? 0 : r.votedFor);
          this._post(node);
          if (this.trap && this.trap.id === node.id && node.alive && node.disk.pending.length) { const tp = this.trap; this.trap = null; this.crash(tp.id, tp.disk); this._push(this.now + tp.after, 'C', { cmd: { t: 'start', id: tp.id } }); }
          if (rec) { rec.term = r.term; rec.role = r.role; }
        }
        if (this.mon.deep && this.nEvents % 25 === 0) this.mon.deepCheck();
        if (rec) { rec.notes = this.curNotes; this.curNotes = []; if (this.keepEvents) this.events.push(rec); }
        return rec || true;
      }
    }
    /** Run until `pred()` is true, the virtual time passes tEnd, an event budget is spent, or a violation halts the run. */
    run(tEnd, opts) {
      const maxEvents = (opts && opts.maxEvents) || 5e6, pred = opts && opts.until;
      let n = 0;
      while (!this.halted) {
        const nx = this.q.peek(); if (!nx || nx.t > tEnd) break;
        if (!this.step()) break;
        if (++n > maxEvents) break;
        if (pred && pred(this)) return true;
      }
      return pred ? !!pred(this) : false;
    }
    get traceHash() { return this.hasher.hex(); }

    // ------------------------------------------------------------------ analysis helpers
    lin() { return Lin.check(this.history); }
    /** Full state fingerprint (used to prove that time travel reproduces the live state exactly). */
    digest() {
      const h = new U.Hasher();
      h.add(Math.round(this.now * 1000)).add(this.nEvents).add(this.seq).add(this.rng.state()).add(this.crng.state()).addStr(this.traceHash);
      for (const id of this.ids) {
        const n = this.nodes[id], r = n.raft, d = n.disk.durable;
        h.add(id).add(n.alive ? 1 : 0).add(n.epoch).add(Math.round(n.rate * 1e6)).add(Math.round(n.offset * 1e3)).add(n.rng.state());
        h.add(d.term).add(d.votedFor === null ? -1 : d.votedFor).add(d.snap.index).add(d.log.length).add(n.disk.pending.length).add(n.disk.outbox.length).add(n.disk.writeSeq).add(n.disk.syncedSeq);
        for (const e of d.log) h.add(e.index).add(e.term).add(M.ehOf(e));
        h.add(r.term).add(r.votedFor === null ? -1 : r.votedFor).add(ROLE[r.role]).add(r.commitIndex).add(r.lastApplied).add(r.snap.index).add(r.log.length).add(Math.round(Math.min(r.electionDeadline, 1e12) * 1e3)).add(r.hbSeq);
        for (const e of r.log) h.add(e.index).add(e.term).add(M.ehOf(e));
        h.addStr(R.smDigest(r.sm)).addStr(r.config.join(','));
      }
      const nf = [...this.net.inflight.values()].sort((a, b) => a.id - b.id);
      for (const m of nf) h.add(m.id).add(typeof m.from === 'number' ? m.from : -1).add(typeof m.to === 'number' ? m.to : -1).add(Math.round(m.t1 * 1000)).add(MTYPE[m.body.type]);
      h.add(this.net.sent).add(this.net.dropped).add([...this.net.cut].length);
      for (const x of this.history) h.add(x.id).add(Math.round(x.invoke * 1000)).add(x.ret === null ? -1 : Math.round(x.ret * 1000));
      return h.hex();
    }
  }

  return { Sim, DEFAULTS, ROLE };
});
