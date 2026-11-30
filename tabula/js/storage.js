/* TABULA - storage.js : the simulated disk, the write-ahead log, the buffer pool and mini-transactions.
 *
 *  Disk        pages of 4096 bytes in a Map, the persisted log prefix, the master record and the catalog. Every page write and every log
 *              flush is a "write point"; the crash injector throws CrashError at the Nth one (before it takes effect).
 *  WAL         an append-only array of records; records are appended in groups that are flushed all-or-nothing (a group is one
 *              mini-transaction: all its page diffs plus the logical record that can undo it).
 *  BufferPool  fixed number of frames with LRU or CLOCK replacement; a frame is written to disk only after the log is flushed up to its
 *              pageLSN (the write-ahead rule); pinned frames (those in an open mini-transaction) are never evicted.
 *  Mtr         a mini-transaction: mutate page bytes freely; on commit the byte-range diffs become redo-only 'page' records.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Tabula = root.Tabula || {}; root.Tabula.storage = factory(); }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const PAGE = 4096, HDR = 24;
  const T_FREE = 0, T_HEAP = 1, T_LEAF = 2, T_INNER = 3, T_META = 4, T_FREELIST = 5;
  const O_TYPE = 0, O_N = 2, O_LSN = 4, O_NEXT = 8, O_FREEEND = 12, O_PREV = 16;

  class CrashError extends Error { constructor(msg, point) { super(msg); this.name = 'CrashError'; this.point = point; } }

  class Disk {
    constructor() {
      this.pages = new Map(); this.log = []; this.master = { ckpt: 0 }; this.catalog = null;
      this.writeCount = 0; this.crashAt = null; this.crashed = false; this.counters = { pageWrites: 0, pageReads: 0, logFlushes: 0 }; this.lastWrites = [];
    }
    tick(kind, id) {
      this.writeCount++;
      if (this.crashAt !== null && this.writeCount >= this.crashAt) { this.crashAt = null; this.crashed = true; throw new CrashError(`crash injected before write #${this.writeCount} (${kind}${id !== undefined ? ' ' + id : ''})`, this.writeCount); }
    }
    readPage(id) { this.counters.pageReads++; const p = this.pages.get(id); return p ? p.slice() : new Uint8Array(PAGE); }
    hasPage(id) { return this.pages.has(id); }
    writePage(id, bytes) { this.tick('page', id); this.counters.pageWrites++; this.pages.set(id, bytes.slice()); this.lastWrites.push(id); if (this.lastWrites.length > 64) this.lastWrites.shift(); }
    get pageCount() { let m = 0; for (const k of this.pages.keys()) if (k > m) m = k; return m + 1; }
    /** persist a catalog blob (not a write point: DDL is not part of the crash experiments) */
    saveCatalog(json) { this.catalog = json; }
  }

  class WAL {
    constructor(disk) { this.disk = disk; this.recs = disk.log.slice(); this.flushed = this.recs.length; }
    get tail() { return this.recs.length; }
    get(lsn) { return this.recs[lsn - 1]; }
    appendGroup(group) {
      if (!group.length) return 0;
      const last = this.recs.length + group.length;
      for (const r of group) { r.lsn = this.recs.length + 1; r.gend = last; this.recs.push(r); }
      return last;
    }
    /** make everything up to the end of lsn's group durable */
    flush(lsn) {
      if (lsn <= this.flushed) return; if (lsn > this.recs.length) lsn = this.recs.length;
      const target = this.recs[lsn - 1].gend || lsn;
      this.disk.tick('log', target);
      this.disk.counters.logFlushes++;
      for (let i = this.flushed; i < target; i++) this.disk.log.push(this.recs[i]);
      this.flushed = target;
    }
    flushAll() { this.flush(this.recs.length); }
  }

  class BufferPool {
    constructor(disk, wal, capacity, policy) {
      this.disk = disk; this.wal = wal; this.capacity = capacity || 256; this.policy = policy || 'lru';
      this.frames = new Map(); this.tick = 0; this.hand = 0;
      this.stats = { hits: 0, misses: 0, evictions: 0, flushes: 0 };
      this.heat = new Map(); // page id -> accesses (for the heat map)
      this.onEvent = null; // (type, pageId) for the UI
    }
    resetStats() { this.stats = { hits: 0, misses: 0, evictions: 0, flushes: 0 }; this.heat.clear(); }
    fetch(id) {
      let f = this.frames.get(id);
      this.heat.set(id, (this.heat.get(id) || 0) + 1);
      if (f) { this.stats.hits++; f.ref = 1; f.last = ++this.tick; f.hits++; return f; }
      this.stats.misses++;
      while (this.frames.size >= this.capacity && this.evictOne());
      const data = this.disk.readPage(id);
      f = { id, data, dv: new DataView(data.buffer), dirty: false, recLSN: 0, pins: 0, ref: 1, last: ++this.tick, hits: 0, ver: 0, node: null, nodeVer: -1, nodeNext: null };
      this.frames.set(id, f);
      if (this.onEvent) this.onEvent('read', id);
      return f;
    }
    evictOne() {
      let victim = null;
      if (this.policy === 'clock') {
        const arr = Array.from(this.frames.values()); const n = arr.length;
        for (let k = 0; k < 2 * n + 1 && !victim; k++) {
          const f = arr[this.hand % n]; this.hand = (this.hand + 1) % n;
          if (f.pins) continue; if (f.ref) { f.ref = 0; continue; } victim = f;
        }
      } else {
        for (const f of this.frames.values()) if (!f.pins && (!victim || f.last < victim.last)) victim = f;
      }
      if (!victim) return false;
      if (victim.dirty) this.flushFrame(victim);
      this.frames.delete(victim.id); this.stats.evictions++;
      if (this.onEvent) this.onEvent('evict', victim.id);
      return true;
    }
    flushFrame(f) {
      if (!f.dirty) return;
      const lsn = f.dv.getUint32(O_LSN, true);
      if (lsn) this.wal.flush(lsn);
      this.disk.writePage(f.id, f.data); f.dirty = false; f.recLSN = 0; this.stats.flushes++;
      if (this.onEvent) this.onEvent('write', f.id);
    }
    flushAll() { for (const f of Array.from(this.frames.values())) this.flushFrame(f); }
    /** flush up to n dirty pages, oldest recLSN first (a background writer) */
    flushSome(n) { const d = Array.from(this.frames.values()).filter((f) => f.dirty && !f.pins).sort((a, b) => a.recLSN - b.recLSN); for (let i = 0; i < Math.min(n, d.length); i++) this.flushFrame(d[i]); return Math.min(n, d.length); }
    dirtyTable() { const t = {}; for (const f of this.frames.values()) if (f.dirty && f.recLSN) t[f.id] = f.recLSN; return t; }
    drop() { this.frames.clear(); }
    resize(n) { this.capacity = Math.max(4, n); while (this.frames.size > this.capacity && this.evictOne()); }
    setPolicy(p) { this.policy = p; }
    mtr(logged) { return new Mtr(this, logged !== false); }

    // --- page allocation (logged through the caller's mtr)
    alloc(m) {
      const meta = m.page(0);
      if (meta.data[O_TYPE] !== T_META) { meta.data[O_TYPE] = T_META; meta.dv.setUint32(O_NEXT, 1, true); meta.dv.setUint32(12, 0, true); }
      const head = meta.dv.getUint32(12, true);
      let id;
      if (head) { const f = m.page(head); id = head; meta.dv.setUint32(12, f.dv.getUint32(O_NEXT, true), true); f.data.fill(0); }
      else { id = meta.dv.getUint32(O_NEXT, true); if (id < 1) id = 1; meta.dv.setUint32(O_NEXT, id + 1, true); m.page(id); }
      return m.page(id);
    }
    free(m, id) {
      const meta = m.page(0); const f = m.page(id); f.data.fill(0);
      f.data[O_TYPE] = T_FREELIST; f.dv.setUint32(O_NEXT, meta.dv.getUint32(12, true), true); meta.dv.setUint32(12, id, true);
    }
    allocatedPages() { const m = this.mtrPeek(0); return m; }
    mtrPeek(id) { return this.fetch(id); }
  }

  class Mtr {
    constructor(pool, logged) { this.pool = pool; this.logged = logged; this.touched = new Map(); this.done = false; }
    page(id) {
      let t = this.touched.get(id);
      if (!t) { const f = this.pool.fetch(id); f.pins++; t = { f, before: f.data.slice() }; this.touched.set(id, t); }
      return t.f;
    }
    /** commit: diff every touched page, append the redo-only page records and the optional logical records as one group */
    commit(txn, logical) {
      if (this.done) return 0; this.done = true;
      const pool = this.pool, group = [], perPage = new Map();
      for (const { f, before } of this.touched.values()) {
        const ranges = diffRanges(before, f.data);
        if (this.logged) for (const [a, b] of ranges) { const r = { type: 'page', txn: txn ? txn.id : 0, page: f.id, off: a, after: f.data.slice(a, b), before: before.slice(a, b), ptype: f.data[0] }; group.push(r); perPage.set(f.id, r); }
        if (ranges.length) f.changed = true;
      }
      if (this.logged && logical) for (const r of logical) { r.txn = txn ? txn.id : 0; group.push(r); }
      let last = 0;
      if (this.logged && group.length) {
        pool.wal.appendGroup(group); last = group[group.length - 1].lsn;
        if (txn) for (const r of group) if (r.type !== 'page') { r.prev = txn.lastLSN; txn.lastLSN = r.lsn; }
      }
      for (const { f } of this.touched.values()) {
        f.pins--;
        if (f.changed) {
          f.changed = false; f.ver++; f.nodeVer = -1; f.node = null;
          if (f.nodeNext) { f.node = f.nodeNext; f.nodeVer = f.ver; }
          const r = perPage.get(f.id);
          if (r && this.logged) { f.dv.setUint32(O_LSN, r.lsn, true); if (!f.dirty) f.recLSN = pagesFirst(group, f.id); }
          f.dirty = true; if (!this.logged && !f.recLSN) f.recLSN = 0;
          if (pool.onEvent) pool.onEvent('dirty', f.id);
        }
        f.nodeNext = null;
      }
      return last;
    }
    abort() {
      if (this.done) return; this.done = true;
      for (const { f, before } of this.touched.values()) { f.data.set(before); f.pins--; f.nodeNext = null; f.node = null; f.nodeVer = -1; }
    }
  }
  function pagesFirst(group, id) { for (const r of group) if (r.type === 'page' && r.page === id) return r.lsn; return 0; }

  /** changed byte ranges between two page images, ignoring the pageLSN field; nearby ranges are merged */
  function diffRanges(a, b) {
    const out = []; let i = 0; const n = a.length;
    while (i < n) {
      while (i < n && (a[i] === b[i] || (i >= O_LSN && i < O_LSN + 4))) i++;
      if (i >= n) break;
      let start = i, end = i + 1, gap = 0;
      for (let j = i + 1; j < n; j++) {
        if (a[j] !== b[j] && !(j >= O_LSN && j < O_LSN + 4)) { end = j + 1; gap = 0; } else if (++gap > 24) break;
      }
      out.push([start, end]); i = end;
    }
    return out;
  }

  return { PAGE, HDR, T_FREE, T_HEAP, T_LEAF, T_INNER, T_META, T_FREELIST, O_TYPE, O_N, O_LSN, O_NEXT, O_FREEEND, O_PREV, CrashError, Disk, WAL, BufferPool, Mtr, diffRanges };
});
