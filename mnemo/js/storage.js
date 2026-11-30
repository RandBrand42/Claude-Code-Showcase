/* Mnemo storage engine: where notes live between sessions.
 *
 * Notes used to be one big JSON string in localStorage (about 5 MB, and pasted images are embedded as data: URIs, so real notebooks hit the wall).
 * They now live in IndexedDB, one record per note, with localStorage kept as the fallback when IndexedDB is missing or fails (private mode, blocked, broken).
 *
 * Everything here is pure logic over a tiny adapter interface so it can be unit-tested under node (tests/storage.test.mjs) with in-memory fakes:
 *
 *   adapter.name                              'indexeddb' | 'localstorage' | 'memory'
 *   await adapter.open()
 *   await adapter.get(id)  -> note | null     await adapter.list() -> note[]       await adapter.count()
 *   await adapter.put(note)                   await adapter.delete(id)             await adapter.putMany(notes)
 *   await adapter.commit({ puts, deletes })   one atomic batch (a single transaction / a single blob write)
 *   await adapter.getMeta(key)                await adapter.updateMeta(key, fn)    atomic read-modify-write; fn(old|null) returns the new value,
 *                                             null to delete, undefined to leave unchanged; resolves to the resulting value
 *
 * migrate() copies the old localStorage notebook into IndexedDB and only marks it done after the copy has been read back and the count and a checksum match.
 * Rules it follows: the old data is never modified or deleted by a migration (a later, separate purge removes it after a grace period, and never when anything was
 * skipped); a failure at any point leaves the old data in charge and the migration resumable; unreadable entries are skipped, reported and kept; two tabs
 * migrating at once are serialised by a lock record with a time-to-live.
 *
 * In the browser this file adds window.Mnemo.dbCore; under node it is module.exports.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.Mnemo = root.Mnemo || {}; root.Mnemo.dbCore = api; }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const LEGACY_KEY = 'mnemo.v1.notes';
  const MARK_KEY = 'mnemo.v1.migrated';
  const LOCK_TTL = 30000;
  const PURGE_AFTER = 7 * 864e5;
  const clone = v => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));

  /* ---------- checksums ---------- */
  function stable(v) {
    if (v === undefined) return 'null';
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  }
  /* two independent 32-bit hashes over UTF-16 code units, joined: a corruption check, not a security feature */
  function hash64(s) {
    let a = 0x811c9dc5, b = 0x9e3779b9;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619);
      b = Math.imul(b ^ c, 0x5bd1e995); b ^= b >>> 13;
    }
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
  }
  function checksum(notes) {
    const sorted = notes.slice().sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    let chars = 0;
    const parts = sorted.map(n => { const j = stable(n); chars += j.length; return n.id + '\u0001' + hash64(j); });
    return { count: sorted.length, chars, sum: hash64(parts.join('\n')) };
  }

  /* ---------- errors ---------- */
  /** Turn whatever a storage API threw into {kind, message} where message is fit to show a person. */
  function classify(e) {
    const name = (e && e.name) || '', msg = String((e && e.message) || e || '');
    if (name === 'QuotaExceededError' || (e && (e.code === 22 || e.code === 1014)) || /quota|storage is full|exceeded/i.test(msg)) {
      return { kind: 'quota', name, detail: msg, message: 'Browser storage is full, so your latest changes are NOT saved. Export a JSON backup from the menu, then free space (large pasted images take the most).' };
    }
    if (name === 'SecurityError' || name === 'NotAllowedError' || name === 'InvalidStateError' || name === 'UnknownError' || /unavailable|not available|denied|blocked|private|not supported|closed/i.test(msg)) {
      return { kind: 'unavailable', name, detail: msg, message: 'This browser is not letting Mnemo keep notes on this device (private mode or blocked storage). Your notes will be lost when the tab closes, so export a JSON backup from the menu.' };
    }
    return { kind: 'other', name, detail: msg, message: 'Mnemo could not save to browser storage (' + (msg.slice(0, 120) || name || 'unknown error') + '). Export a JSON backup from the menu to be safe.' };
  }
  class StorageError extends Error {
    constructor(cause) { const c = classify(cause); super(c.message); this.name = 'StorageError'; this.kind = c.kind; this.detail = c.detail; this.cause = cause; }
  }

  /* ---------- reading the old localStorage blob ---------- */
  /** Parse the legacy blob. Never throws. Unreadable entries are returned in `skipped` with their raw value so nothing is lost. */
  function parseLegacy(raw) {
    if (raw == null || raw === '') return { status: 'none', notes: [], skipped: [] };
    let data;
    try { data = JSON.parse(raw); } catch (e) { return { status: 'corrupt', notes: [], skipped: [], error: 'The saved notebook is not valid JSON (' + String(e.message).slice(0, 80) + ').' }; }
    const list = Array.isArray(data) ? data : data && data.notes;
    if (!Array.isArray(list)) return { status: 'corrupt', notes: [], skipped: [], error: 'The saved notebook has no notes list.' };
    const notes = [], skipped = [], seen = new Set();
    list.forEach((n, index) => {
      let reason = '';
      if (!n || typeof n !== 'object' || Array.isArray(n)) reason = 'not an object';
      else if (typeof n.id !== 'string' || !n.id) reason = 'missing id';
      else if (n.title != null && typeof n.title !== 'string') reason = 'title is not text';
      else if (n.body != null && typeof n.body !== 'string') reason = 'body is not text';
      else if (seen.has(n.id)) reason = 'duplicate id';
      if (reason) skipped.push({ index, reason, id: n && typeof n.id === 'string' ? n.id : null, raw: n });
      else { seen.add(n.id); notes.push(n); }
    });
    return { status: 'ok', notes, skipped };
  }

  /* ---------- adapters ---------- */
  class AdapterBase {
    constructor(name) { this.name = name; }
    async open() { /* overridden */ }
    async put(n) { return this.commit({ puts: [n], deletes: [] }); }
    async putMany(a) { return this.commit({ puts: a, deletes: [] }); }
    async delete(id) { return this.commit({ puts: [], deletes: [id] }); }
    async commit(d) { return this._commit((d && d.puts) || [], (d && d.deletes) || []); }
    async count() { return (await this.list()).length; }
    async replaceAll(notes) {
      const keep = new Set(notes.map(n => n.id));
      return this.commit({ puts: notes, deletes: (await this.list()).map(n => n.id).filter(id => !keep.has(id)) });
    }
    close() { /* overridden */ }
  }

  /** In-memory fake with IndexedDB-like semantics (structured clone in and out, atomic batches, a quota, failure injection). Used by the tests. */
  class MemoryAdapter extends AdapterBase {
    /** opts.hook(op, arg, callNumber) may throw to inject a failure; opts.quotaBytes simulates a full disk. */
    constructor(opts) { super('memory'); opts = opts || {}; this.notes = new Map(); this.meta = new Map(); this.quota = opts.quotaBytes || Infinity; this.hook = opts.hook || null; this.calls = {}; this.opened = false; }
    _op(op, arg) { this.calls[op] = (this.calls[op] || 0) + 1; if (this.hook) this.hook(op, arg, this.calls[op]); }
    _size(map) { let s = 0; map.forEach(v => { s += JSON.stringify(v).length; }); return s; }
    async open() { this._op('open'); this.opened = true; }
    async get(id) { this._op('get', id); const v = this.notes.get(id); return v === undefined ? null : clone(v); }
    async list() { this._op('list'); return Array.from(this.notes.keys()).sort().map(k => clone(this.notes.get(k))); }
    async count() { this._op('count'); return this.notes.size; }
    async _commit(puts, deletes) {
      this._op('commit', { puts, deletes });
      const stage = new Map(this.notes);
      puts.forEach(n => { this._op('record', n); stage.set(n.id, clone(n)); });
      deletes.forEach(id => stage.delete(id));
      if (this._size(stage) > this.quota) { const e = new Error('The quota has been exceeded.'); e.name = 'QuotaExceededError'; throw e; }
      this.notes = stage; /* all or nothing, like a transaction */
    }
    async getMeta(k) { this._op('getMeta', k); return this.meta.has(k) ? clone(this.meta.get(k)) : null; }
    async updateMeta(k, fn) {
      this._op('updateMeta', k);
      const old = this.meta.has(k) ? clone(this.meta.get(k)) : null, nv = fn(old);
      if (nv === undefined) return old;
      if (nv === null) { this.meta.delete(k); return null; }
      this.meta.set(k, clone(nv)); return clone(nv);
    }
  }

  /** The browser adapter. `factory` is window.indexedDB (or a fake in tests). One object store of notes (keyPath id) and one of small metadata records. */
  class IdbAdapter extends AdapterBase {
    constructor(factory, dbName) { super('indexeddb'); this.factory = factory; this.dbName = dbName || 'mnemo-notes'; this.db = null; }
    open() {
      return new Promise((resolve, reject) => {
        let req;
        try { if (!this.factory) throw new Error('IndexedDB is not available'); req = this.factory.open(this.dbName, 1); } catch (e) { reject(e); return; }
        req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains('notes')) db.createObjectStore('notes', { keyPath: 'id' }); if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' }); };
        req.onsuccess = () => { this.db = req.result; this.db.onversionchange = () => { try { this.db.close(); } catch (e) { /* ignore */ } this.db = null; }; resolve(); };
        req.onerror = () => reject(req.error || new Error('IndexedDB could not be opened'));
        req.onblocked = () => reject(new Error('IndexedDB open is blocked by another tab'));
      });
    }
    /* run `work(tx)` in one transaction; it may return a thunk whose value becomes the result once the transaction has committed */
    _tx(stores, mode, work) {
      return new Promise((resolve, reject) => {
        if (!this.db) { reject(new Error('IndexedDB connection is closed')); return; }
        let tx, out;
        try { tx = this.db.transaction(stores, mode); } catch (e) { reject(e); return; }
        tx.oncomplete = () => { try { resolve(typeof out === 'function' ? out() : out); } catch (e) { reject(e); } };
        tx.onabort = () => reject(tx.error || new Error('The transaction was aborted'));
        try { out = work(tx); } catch (e) { try { tx.abort(); } catch (_) { /* already finished */ } reject(e); }
      });
    }
    get(id) { return this._tx('notes', 'readonly', tx => { const q = tx.objectStore('notes').get(id); return () => (q.result === undefined ? null : q.result); }); }
    list() { return this._tx('notes', 'readonly', tx => { const q = tx.objectStore('notes').getAll(); return () => q.result; }); }
    count() { return this._tx('notes', 'readonly', tx => { const q = tx.objectStore('notes').count(); return () => q.result; }); }
    _commit(puts, deletes) {
      return this._tx('notes', 'readwrite', tx => { const s = tx.objectStore('notes'); puts.forEach(n => s.put(n)); deletes.forEach(id => s.delete(id)); });
    }
    getMeta(k) { return this._tx('meta', 'readonly', tx => { const q = tx.objectStore('meta').get(k); return () => (q.result ? q.result.v : null); }); }
    updateMeta(k, fn) {
      return this._tx('meta', 'readwrite', tx => {
        const s = tx.objectStore('meta'), q = s.get(k); let result = null;
        q.onsuccess = () => {
          const old = q.result ? q.result.v : null, nv = fn(old);
          if (nv === undefined) result = old; else if (nv === null) { s.delete(k); result = null; } else { s.put({ k, v: nv }); result = nv; }
        };
        return () => result;
      });
    }
    close() { try { this.db && this.db.close(); } catch (e) { /* ignore */ } this.db = null; }
  }

  /** The fallback: the whole notebook in one localStorage value, exactly the old format ({v:1, notes:[...]}), so a downgrade still works.
   *  `storage` is anything with getItem / setItem / removeItem. Entries that could not be read are kept and written back untouched. */
  class LocalAdapter extends AdapterBase {
    constructor(storage, key) { super('localstorage'); this.s = storage; this.key = key || LEGACY_KEY; this.map = new Map(); this.rawSkipped = []; this.metaKey = this.key + '.meta'; this.guard = null; }
    async open() {
      const raw = this.s.getItem(this.key), p = parseLegacy(raw);
      p.notes.forEach(n => this.map.set(n.id, n));
      this.rawSkipped = p.skipped.map(x => x.raw);
      this.loaded = p;
      if (p.status === 'corrupt') {
        /* never overwrite what we could not read: park a copy first, and refuse to write if even that fails */
        try { this.s.setItem(this.key + '.corrupt-' + Date.now(), raw); } catch (e) { this.guard = new Error('The old saved notebook is unreadable and a backup copy could not be made, so Mnemo will not overwrite it.'); }
      }
    }
    async get(id) { const v = this.map.get(id); return v === undefined ? null : clone(v); }
    async list() { return Array.from(this.map.values(), clone); }
    async count() { return this.map.size; }
    _write() {
      if (this.guard) throw this.guard;
      const before = new Map(this.map);
      this.s.setItem(this.key, JSON.stringify({ v: 1, notes: Array.from(this.map.values()).concat(this.rawSkipped) }));
      return before;
    }
    async _commit(puts, deletes) {
      const snap = new Map(this.map);
      puts.forEach(n => this.map.set(n.id, clone(n)));
      deletes.forEach(id => this.map.delete(id));
      try { this._write(); } catch (e) { this.map = snap; throw e; }
    }
    async replaceAll(notes) {
      const snap = this.map; this.map = new Map(notes.map(n => [n.id, clone(n)]));
      try { this._write(); } catch (e) { this.map = snap; throw e; }
    }
    _meta() { try { return JSON.parse(this.s.getItem(this.metaKey) || '{}'); } catch (e) { return {}; } }
    async getMeta(k) { const m = this._meta(); return k in m ? m[k] : null; }
    async updateMeta(k, fn) {
      const m = this._meta(), old = k in m ? m[k] : null, nv = fn(old);
      if (nv === undefined) return old;
      if (nv === null) delete m[k]; else m[k] = nv;
      try { this.s.setItem(this.metaKey, JSON.stringify(m)); } catch (e) { /* meta is best effort here */ }
      return nv;
    }
  }

  /** A localStorage stand-in for when the real one is blocked: the app keeps working for the session. */
  function memoryStorage() { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); } }; }

  /* ---------- migration ---------- */
  const sleepMs = ms => new Promise(r => setTimeout(r, ms));

  /**
   * Copy the legacy notebook into `idb`. Returns {status, ...}:
   *   'migrated'   copied, read back, count and checksum verified, marked done        'already'  nothing to do, marked done earlier
   *   'locked'     another tab holds the lock and did not finish in time              'failed'   something threw or verification failed; old data untouched and in charge
   * Never throws. Safe to call again at any point (idempotent, resumes by re-copying; copying a note is an upsert).
   */
  async function migrate(o) {
    const { idb, legacy } = o;
    const now = o.now || Date.now, owner = o.owner || 'o' + now().toString(36) + Math.random().toString(36).slice(2, 8);
    const ttl = o.ttl || LOCK_TTL, waitMs = o.waitMs || 0, batchChars = o.batchChars || 1.5e6, sleep = o.sleep || sleepMs;
    let held = false;
    const tStart = now();
    const acquire = () => idb.updateMeta('lock', old => (!old || old.owner === owner || now() - old.t > ttl ? { owner, t: now() } : undefined)).then(l => !!l && l.owner === owner);
    const release = async () => { if (held) { held = false; try { await idb.updateMeta('lock', old => (old && old.owner === owner ? null : undefined)); } catch (e) { /* the lock expires by itself */ } } };
    const heartbeat = async () => { if (!(await acquire())) throw Object.assign(new Error('Lost the migration lock to another tab'), { lost: true }); };
    try {
      let done = await idb.getMeta('migrated');
      if (done && done.done) return Object.assign({ status: 'already' }, done);

      const t0 = now();
      for (;;) {
        if (await acquire()) { held = true; break; }
        done = await idb.getMeta('migrated');
        if (done && done.done) return Object.assign({ status: 'already' }, done);
        if (now() - t0 >= waitMs) return { status: 'locked' };
        await sleep(o.pollMs || 40);
      }
      done = await idb.getMeta('migrated'); /* the other tab may have finished between our two looks */
      if (done && done.done) return Object.assign({ status: 'already' }, done);

      let raw = null, readable = true;
      if (legacy) { try { raw = legacy.getItem(LEGACY_KEY); } catch (e) { readable = false; } } else readable = false;
      const parsed = readable ? parseLegacy(raw) : { status: 'none', notes: [], skipped: [] };
      const expected = parsed.notes, sumWanted = checksum(expected);

      /* leftovers from an earlier, interrupted attempt are not user data (the app does not write to IndexedDB until migration is marked done) */
      const have = await idb.list();
      const keep = new Set(expected.map(n => n.id));
      const stale = have.map(n => n.id).filter(id => !keep.has(id));

      let batch = [], size = 0, copied = 0;
      const flush = async () => { if (!batch.length) return; await heartbeat(); await idb.putMany(batch); copied += batch.length; batch = []; size = 0; await idb.updateMeta('progress', () => ({ copied, total: expected.length, t: now(), owner })); };
      for (const n of expected) {
        const est = (typeof n.body === 'string' ? n.body.length : 0) + (Array.isArray(n.h) ? n.h.reduce((s, x) => s + (x && typeof x.b === 'string' ? x.b.length : 0), 0) : 0) + 300;
        if (batch.length && size + est > batchChars) await flush();
        batch.push(n); size += est;
      }
      await flush();
      if (stale.length) { await heartbeat(); await idb.commit({ puts: [], deletes: stale }); }

      /* verify by reading everything back */
      const back = await idb.list(), got = checksum(back);
      if (got.count !== sumWanted.count || got.sum !== sumWanted.sum) {
        const want = new Map(expected.map(n => [n.id, hash64(stable(n))])), bad = [];
        back.forEach(n => { if (want.get(n.id) !== hash64(stable(n))) bad.push(n.id); });
        return { status: 'failed', stage: 'verify', error: 'Verification failed: expected ' + sumWanted.count + ' notes (' + sumWanted.sum + '), read back ' + got.count + ' (' + got.sum + ').', bad: bad.slice(0, 10) };
      }

      /* keep what we could not read, in IndexedDB, so it survives even after the old blob is eventually purged */
      if (parsed.skipped.length || parsed.status === 'corrupt') {
        await idb.updateMeta('quarantine', () => ({ at: now(), corruptRaw: parsed.status === 'corrupt' ? raw : null, entries: parsed.skipped.slice(0, 200).map(s => ({ index: s.index, reason: s.reason, id: s.id, raw: s.raw })) }));
      }
      const record = { done: true, v: 2, at: now(), count: sumWanted.count, sum: sumWanted.sum, chars: sumWanted.chars, skipped: parsed.skipped.length, corrupt: parsed.status === 'corrupt', from: readable ? 'localStorage' : 'none', error: parsed.error || null };
      await heartbeat();
      await idb.updateMeta('migrated', () => record);
      if (legacy && record.count > 0) { try { legacy.setItem(MARK_KEY, JSON.stringify({ at: record.at, count: record.count, sum: record.sum })); } catch (e) { /* a full localStorage must not fail a verified migration */ } }
      return Object.assign({ status: 'migrated', ms: now() - tStart, skippedDetail: parsed.skipped.map(s => ({ index: s.index, reason: s.reason, id: s.id })) }, record);
    } catch (e) {
      const c = classify(e);
      return { status: 'failed', stage: e && e.lost ? 'lock' : 'copy', kind: c.kind, error: c.detail || c.message };
    } finally {
      await release();
    }
  }

  /** After a verified migration, remove the old localStorage blob once it is old enough and nothing was skipped. Returns true if it removed it. */
  async function purgeLegacy(o) {
    const { idb, legacy } = o, now = o.now || Date.now, after = o.afterMs == null ? PURGE_AFTER : o.afterMs;
    try {
      const m = await idb.getMeta('migrated');
      if (!m || !m.done || m.from !== 'localStorage' || m.skipped || m.corrupt || now() - m.at < after) return false;
      if ((await idb.count()) < 1 && m.count > 0) return false;
      if (legacy.getItem(LEGACY_KEY) == null) return false;
      legacy.removeItem(LEGACY_KEY); legacy.removeItem(MARK_KEY);
      return true;
    } catch (e) { return false; }
  }

  /* ---------- opening the right backend ---------- */
  /**
   * opts: createIdb() -> adapter (may throw), legacy (localStorage-like or null), waitMs, owner, now.
   * Resolves to { backend, adapter, notes, info, save(delta, allNotesFn) }; never rejects.
   *   info.migration  the migrate() result (or null)       info.warnings  [{kind,message}] shown to the user
   *   save({puts, deletes}, allNotes) throws StorageError (.kind 'quota' | 'unavailable' | 'other'); on a non-quota failure of IndexedDB it switches to the
   *   localStorage fallback for the rest of the session, rewriting the whole notebook there, and reports the switch in info.warnings.
   */
  async function openStorage(opts) {
    opts = opts || {};
    const info = { backend: null, migration: null, warnings: [] };
    const warn = (kind, message) => info.warnings.push({ kind, message });
    let legacy = opts.legacy || null, haveLegacy = !!legacy;
    if (!legacy) { legacy = memoryStorage(); }
    const local = new LocalAdapter(legacy);
    let adapter = null;

    try {
      const idb = opts.createIdb ? opts.createIdb() : opts.idb;
      if (!idb) throw new Error('IndexedDB is not available');
      await idb.open();
      adapter = idb;
    } catch (e) { const c = classify(e); warn('fallback', 'IndexedDB is not available here (' + (c.detail || c.name || 'unknown').slice(0, 80) + '); notes are kept in localStorage instead, which holds about 5 MB.'); adapter = null; }

    if (adapter) {
      const m = await migrate({ idb: adapter, legacy: haveLegacy ? legacy : null, owner: opts.owner, now: opts.now, waitMs: opts.waitMs == null ? 8000 : opts.waitMs, ttl: opts.ttl, batchChars: opts.batchChars, sleep: opts.sleep, pollMs: opts.pollMs });
      info.migration = m;
      if (m.status === 'failed' || m.status === 'locked') {
        warn('fallback', m.status === 'locked' ? 'Another tab is still moving the notebook to IndexedDB; this tab is using the older localStorage copy for now. Reload in a moment.' : 'Moving the notebook to IndexedDB failed (' + String(m.error).slice(0, 100) + '). Your notes are safe in localStorage and the move will be retried next time.');
        adapter.close(); adapter = null;
      } else if (m.status === 'migrated') {
        if (m.corrupt) warn('data', 'Part of the old saved notebook was unreadable (' + m.error + ') so a raw copy was set aside. A fresh notebook was started.');
        else if (m.skipped) warn('data', m.skipped + ' damaged ' + (m.skipped === 1 ? 'entry was' : 'entries were') + ' skipped while moving your notes to IndexedDB; the raw text is kept and the old copy is not deleted.');
      }
    }

    let notes, backend;
    if (adapter) {
      try { notes = await adapter.list(); backend = adapter; } catch (e) { adapter.close(); adapter = null; warn('fallback', 'Reading from IndexedDB failed (' + classify(e).detail.slice(0, 80) + '); using localStorage.'); }
    }
    if (!backend) {
      try { await local.open(); notes = await local.list(); } catch (e) { notes = []; warn('unavailable', classify(e).message); }
      backend = local;
      if (local.loaded && local.loaded.status === 'corrupt') warn('data', 'The saved notebook in this browser is unreadable. A copy was parked under a separate key and a fresh notebook was started.');
      if (local.loaded && local.loaded.skipped.length) warn('data', local.loaded.skipped.length + ' damaged note entries were skipped; they are kept untouched in storage.');
      let marker = null; try { marker = legacy.getItem(MARK_KEY); } catch (e) { /* ignore */ }
      if (marker) warn('stale', 'IndexedDB is unavailable, so this is the older copy from before the upgrade; newer edits are in IndexedDB.');
      if (!haveLegacy) warn('unavailable', 'localStorage is also blocked, so notes live only in memory until the tab closes. Export a JSON backup from the menu.');
    }
    info.backend = backend.name;

    const st = {
      backend: backend.name, adapter: backend, notes, info,
      async save(delta, allFn) {
        const puts = delta.puts || [], deletes = delta.deletes || [];
        const run = async a => {
          let chunk = [], size = 0;
          const sendChunk = async (last) => { await a.commit({ puts: chunk, deletes: last ? deletes : [] }); chunk = []; size = 0; };
          for (const n of puts) {
            const est = (typeof n.body === 'string' ? n.body.length : 0) + 300;
            if (chunk.length && size + est > 3e6) await sendChunk(false);
            chunk.push(n); size += est;
          }
          await sendChunk(true);
        };
        try { await run(st.adapter); return; } catch (e) {
          const c = classify(e);
          if (st.adapter === local || c.kind === 'quota' || typeof allFn !== 'function') throw new StorageError(e);
          /* IndexedDB broke mid-session: keep the user's work by moving to localStorage */
          try { await local.open(); await local.replaceAll(allFn()); } catch (e2) { throw new StorageError(e2); }
          st.adapter = local; st.backend = 'localstorage'; info.backend = 'localstorage';
          const w = { kind: 'fallback', message: 'Saving to IndexedDB failed (' + c.detail.slice(0, 80) + '), so notes are now saved in localStorage.' };
          info.warnings.push(w); if (st.onFallback) st.onFallback(w);
        }
      },
      onFallback: null
    };
    if (backend.name === 'indexeddb' && info.migration && info.migration.status !== 'migrated' && haveLegacy) {
      purgeLegacy({ idb: backend, legacy, now: opts.now, afterMs: opts.purgeAfterMs }).then(p => { info.purged = p; });
    }
    return st;
  }

  return { LEGACY_KEY, MARK_KEY, LOCK_TTL, PURGE_AFTER, checksum, hash64, stable, classify, StorageError, parseLegacy, AdapterBase, MemoryAdapter, IdbAdapter, LocalAdapter, memoryStorage, migrate, purgeLegacy, openStorage };
});
