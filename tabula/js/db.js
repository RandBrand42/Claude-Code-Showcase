/* TABULA - db.js : the storage-engine core. No SQL in here: catalog, tables, indexes, transactions, MVCC visibility, write-ahead logging,
 * ARIES-style recovery and vacuum.
 *
 * LOGGING.  Every page change is a redo-only 'page' record (byte-range diff) written by a mini-transaction. The logical record that can
 *           UNDO the change (hins / hxmax / iins) is appended in the same all-or-nothing group. Redo repeats history physically; undo of
 *           losers is logical (remove the tuple, restore xmax, delete the index entry) and writes compensation records (clr).
 * MVCC.     Rows are versioned in place: xmin = creating transaction, xmax = deleting/replacing transaction, prev = older version.
 *           A snapshot is a log position: a version is visible when its creator committed at or before that position and its deleter did not.
 *           Writers never wait: a write to a row another transaction has already changed fails at once (first committer wins), so
 *           deadlock cannot happen. Snapshot isolation allows write skew (documented, shown in the Sessions demo).
 * RECOVERY. analysis (from the last checkpoint) -> redo (repeat history from the oldest dirty page) -> undo (roll back loser transactions).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./lexer.js'), require('./values.js'), require('./storage.js'), require('./heap.js'), require('./btree.js'));
  else { root.Tabula = root.Tabula || {}; root.Tabula.db = factory(root.Tabula.lexer, root.Tabula.values, root.Tabula.storage, root.Tabula.heap, root.Tabula.btree); }
})(typeof window !== 'undefined' ? window : globalThis, function (Lexer, V, S, H, BT) {
  'use strict';
  const { SqlError } = Lexer;
  const { BTree } = BT;
  const BOOTSTRAP = 1; // transaction id of frozen (bulk-loaded) rows

  class Txn {
    constructor(db, id, mode) {
      this.db = db; this.id = id; this.mode = mode || 'snapshot'; this.state = 'active'; this.lastLSN = 0; this.began = false; this.savepoints = [];
      this.snapTs = db.wal.tail; this.stmtTs = this.snapTs; this.doomed = false; this.wrote = false; this.reads = 0; this.writes = 0;
    }
    get ts() { return this.mode === 'rc' ? this.stmtTs : this.snapTs; }
  }

  class Table {
    constructor(db, def) {
      this.db = db; this.def = def; this.name = def.name; this.cols = def.cols; this.heap = new H.HeapFile(db.pool, def.first); this.mods = 0; this.stats = null; this.statsMods = 0;
      this.indexes = def.indexes.map((d) => this.openIndex(d));
    }
    openIndex(d) { return { def: d, name: d.name, unique: d.unique, cols: d.cols.map((c) => this.colIndex(c.name)), tree: new BTree(this.db.pool, d.root, { ncols: d.cols.length, unique: d.unique, name: d.name }) }; }
    colIndex(name) { const i = this.cols.findIndex((c) => c.name === name); if (i < 0) throw new SqlError(`no such column: ${this.name}.${name}`, 0, 0, 'bind'); return i; }
    /** decode a tuple into a row array of the current width (older tuples get the column default) */
    rowOf(f, h) {
      const row = new Array(h.ncols); V.decodeFrom(f.data, h.off + H.TUP, h.ncols, row);
      for (let i = h.ncols; i < this.cols.length; i++) row.push(this.cols[i].defVal === undefined ? null : this.cols[i].defVal);
      return row;
    }
    keyOf(ix, row) { return ix.cols.map((i) => row[i]); }

    /** type-coerce and check NOT NULL; returns the stored values */
    prepare(vals) {
      const out = new Array(this.cols.length);
      for (let i = 0; i < this.cols.length; i++) {
        const c = this.cols[i]; let v = vals[i] === undefined ? null : vals[i];
        if (v !== null) { const cv = V.coerceTo(c.type, v); if (cv === undefined) throw new SqlError(`cannot store ${typeof v === 'string' ? 'TEXT' : 'a number'} value ${JSON.stringify(v)} in ${V.typeName(c.type)} column ${this.name}.${c.name}`, 0, 0, 'constraint'); v = cv; }
        if (v === null && c.notNull) throw new SqlError(`NOT NULL constraint failed: ${this.name}.${c.name}`, 0, 0, 'constraint');
        out[i] = v;
      }
      return out;
    }
    /** throws if a live (or concurrently written) row already has the key of a unique index */
    checkUnique(txn, row, ignoreRid) {
      for (const ix of this.indexes) {
        if (!ix.unique) continue; const key = this.keyOf(ix, row); if (key.some((v) => v === null)) continue;
        for (const rid of ix.tree.lookup(key)) {
          if (rid === ignoreRid) continue;
          const f = this.heap.frame(H.ridPage(rid)); const h = H.header(f, H.ridSlot(rid)); if (!h) continue;
          const t = this.db.txm;
          let dead = false;
          if (h.xmin === txn.id) { if (h.xmax === txn.id) dead = true; }
          else if (!t.committed(h.xmin)) { this.db.serializationFailure(txn, `concurrent insert of the same key in ${this.name} by transaction ${h.xmin}`); }
          if (!dead) {
            if (h.xmax === txn.id) dead = true;
            else if (h.xmax !== 0 && t.committed(h.xmax)) dead = true;
            else if (h.xmax !== 0) this.db.serializationFailure(txn, `row of ${this.name} is being changed by transaction ${h.xmax}`);
          }
          if (!dead) throw new SqlError(`UNIQUE constraint failed: ${this.name}.${ix.def.cols.map((c) => c.name).join(', ')}`, 0, 0, 'constraint');
        }
      }
    }
    /** insert a new row version; returns its rid. Constraint checks (NOT NULL, unique, CHECK, FK) all run before anything is written. */
    insert(txn, vals, prevRid) {
      const row = this.prepare(vals);
      if (this.db.rowCheck) this.db.rowCheck(this, row, txn, 'insert');
      this.checkUnique(txn, row, prevRid || 0);
      return this.insertRaw(txn, row, prevRid);
    }
    insertRaw(txn, row, prevRid) {
      const db = this.db; db.begun(txn);
      const bytes = H.makeTuple(txn.id, prevRid || 0, row);
      let m = db.pool.mtr(); const rid = this.heap.insert(m, bytes);
      m.commit(txn, [{ type: 'hins', table: this.name, rid }]);
      for (const ix of this.indexes) {
        const key = this.keyOf(ix, row); m = db.pool.mtr(); ix.tree.insert(m, key, rid);
        m.commit(txn, [{ type: 'iins', table: this.name, index: ix.name, key, rid }]);
      }
      txn.wrote = true; txn.writes++; this.mods++; db.dml.inserts++;
      return rid;
    }
    /** mark the version at rid deleted by txn (checks for write-write conflicts first) */
    conflictCheck(txn, rid) {
      const db = this.db, f = this.heap.frame(H.ridPage(rid)), h = H.header(f, H.ridSlot(rid));
      if (!h) throw new SqlError('internal: row vanished', 0, 0, 'runtime');
      if (h.xmax !== 0 && h.xmax !== txn.id) {
        if (db.txm.committed(h.xmax)) db.serializationFailure(txn, `row of ${this.name} was already changed by transaction ${h.xmax}, which committed first`);
        else db.serializationFailure(txn, `row of ${this.name} is being changed by transaction ${h.xmax} (first committer wins, no waiting)`);
      }
      return h;
    }
    delete(txn, rid) {
      const db = this.db, h = this.conflictCheck(txn, rid);
      db.begun(txn); const m = db.pool.mtr(); this.heap.setXmax(m, rid, txn.id);
      m.commit(txn, [{ type: 'hxmax', table: this.name, rid, old: h.xmax, new: txn.id }]);
      txn.wrote = true; txn.writes++; this.mods++; db.dml.deletes++;
    }
    update(txn, rid, newVals) {
      const row = this.prepare(newVals);
      this.conflictCheck(txn, rid);   // first-committer-wins is decided before any constraint is looked at
      if (this.db.rowCheck) this.db.rowCheck(this, row, txn, 'update', rid);
      this.checkUnique(txn, row, rid);
      this.delete(txn, rid);
      this.db.dml.updates++;
      return this.insertRaw(txn, row, rid);
    }
    /** every version visible to txn: yields [rid, row] */
    *scan(txn) {
      const t = this.db.txm, ts = txn.ts;
      for (const pid of this.heap.pages) {
        const f = this.heap.frame(pid), n = H.nSlots(f);
        for (let s = 0; s < n; s++) { const h = H.header(f, s); if (h && t.visible(h, txn, ts)) yield [H.ridOf(pid, s), this.rowOf(f, h)]; }
      }
    }
    /** read the version at rid if visible */
    fetch(txn, rid) {
      const f = this.heap.frame(H.ridPage(rid)), h = H.header(f, H.ridSlot(rid));
      if (!h || !this.db.txm.visible(h, txn, txn.ts)) return null;
      return this.rowOf(f, h);
    }
    get rowEstimate() { let n = 0; for (const p of this.heap.pages) n += H.nSlots(this.heap.frame(p)); return n; }
  }

  class TxnManager {
    constructor(db) { this.db = db; this.next = 2; this.commits = new Map([[BOOTSTRAP, 0]]); this.active = new Map(); }
    committed(id) { return this.commits.has(id); }
    committedBy(id, ts) { const c = this.commits.get(id); return c !== undefined && c <= ts; }
    /** is this tuple version visible to txn under snapshot position ts? */
    visible(h, txn, ts) {
      if (h.xmin === txn.id) { if (h.xmax === txn.id) return false; return !(h.xmax !== 0 && this.committedBy(h.xmax, ts)); }
      if (!this.committedBy(h.xmin, ts)) return false;
      if (h.xmax === 0) return true;
      if (h.xmax === txn.id) return false;
      return !this.committedBy(h.xmax, ts);
    }
    oldestSnapshot() { let m = this.db.wal.tail; for (const t of this.active.values()) m = Math.min(m, t.mode === 'rc' ? t.stmtTs : t.snapTs); return m; }
  }

  const UNDOABLE = { hins: 1, hxmax: 1, iins: 1 };

  class Database {
    constructor(disk, opts) {
      opts = opts || {}; this.disk = disk; this.opts = opts;
      this.wal = new S.WAL(disk); this.pool = new S.BufferPool(disk, this.wal, opts.poolSize || 256, opts.policy || 'lru');
      this.txm = new TxnManager(this); this.tables = new Map(); this.catalog = { tables: [] }; this.rowCheck = null;
      this.dml = { inserts: 0, updates: 0, deletes: 0 }; this.crashed = false; this.recoveryInfo = null; this.hooks = {};
    }
    static create(opts) {
      const disk = (opts && opts.disk) || new S.Disk(); const db = new Database(disk, opts);
      const m = db.pool.mtr(); const meta = m.page(0); meta.data[0] = S.T_META; meta.dv.setUint32(S.O_NEXT, 1, true); m.commit(null); // page 0 is the meta page
      db.pool.flushAll(); db.saveCatalog(); return db;
    }
    /** open a database over an existing (possibly crashed) disk: runs recovery. trace(event) receives every analysis/redo/undo step. */
    static open(disk, opts, trace) { const db = new Database(disk, opts); disk.crashed = false; db.recover(trace); return db; }

    // ------------------------------------------------------------------ catalog / DDL
    saveCatalog() { this.disk.saveCatalog(JSON.stringify(this.catalog)); }
    table(name) { const t = this.tables.get(name); if (!t) throw new SqlError(`no such table: ${name}`, 0, 0, 'bind'); return t; }
    hasTable(name) { return this.tables.has(name); }
    findIndex(name) { for (const t of this.tables.values()) for (const ix of t.indexes) if (ix.name === name) return { table: t, ix }; return null; }
    ddlBarrier() {
      if (this.txm.active.size) throw new SqlError('DDL needs a quiet database: finish the open transactions first', 0, 0, 'txn');
    }
    afterDDL() { this.pool.flushAll(); this.wal.flushAll(); this.saveCatalog(); this.checkpoint(); }
    createTable(def) {
      this.ddlBarrier(); if (this.tables.has(def.name)) throw new SqlError(`table ${def.name} already exists`, 0, 0, 'bind');
      const m = this.pool.mtr(); def.first = H.HeapFile.create(this.pool, m); def.indexes = def.indexes || []; m.commit(null);
      this.catalog.tables.push(def); const t = new Table(this, def); this.tables.set(def.name, t);
      for (const ixd of def.pendingIndexes || []) this.createIndexOn(t, ixd, true);
      delete def.pendingIndexes; this.afterDDL(); return t;
    }
    createIndexOn(t, spec, deferFlush) {
      const m0 = this.pool.mtr(); const root = BTree.create(this.pool, m0, { ncols: spec.cols.length }).root; m0.commit(null);
      const d = { name: spec.name, cols: spec.cols.map((c) => ({ name: c.name || c, desc: !!c.desc })), unique: !!spec.unique, root, kind: spec.kind || 'user' };
      const ix = t.openIndex(d);
      // build from every tuple that is not already dead to everyone
      const entries = []; const oldest = this.txm.oldestSnapshot();
      t.heap.forEach((f, slot, h, pid) => {
        if (h.xmax !== 0 && this.txm.committedBy(h.xmax, oldest)) return;
        const row = t.rowOf(f, h); entries.push([ix.cols.map((i) => row[i]), H.ridOf(pid, slot), h]);
      });
      if (d.unique) { // existing data must satisfy the constraint
        const seen = new Set(); for (const [k, , h] of entries) { if (k.some((v) => v === null)) continue; if (h.xmax !== 0) continue; const s = V.hkeys(k); if (seen.has(s)) { { const mm = this.pool.mtr(); ix.tree.dropAll(mm); mm.commit(null); } throw new SqlError(`UNIQUE constraint failed: ${t.name}.${d.cols.map((c) => c.name).join(', ')} (existing rows contain duplicates)`, 0, 0, 'constraint'); } seen.add(s); }
      }
      entries.sort((a, b) => BT.cmpEntry(a[0], a[1], b[0], b[1]));
      ix.tree.bulkLoad(entries.map((e) => [e[0], e[1]]), () => this.pool.mtr(), 0.85);
      t.def.indexes.push(d); t.indexes.push(ix);
      if (!deferFlush) this.afterDDL();
      return ix;
    }
    createIndex(spec) {
      this.ddlBarrier(); const t = this.table(spec.table); if (this.findIndex(spec.name)) throw new SqlError(`index ${spec.name} already exists`, 0, 0, 'bind');
      for (const c of spec.cols) t.colIndex(c.name || c);
      this.vacuum(); return this.createIndexOn(t, spec);
    }
    dropIndex(name) {
      this.ddlBarrier(); const f = this.findIndex(name); if (!f) throw new SqlError(`no such index: ${name}`, 0, 0, 'bind');
      if (f.ix.def.kind !== 'user') throw new SqlError(`index ${name} enforces a constraint and cannot be dropped`, 0, 0, 'bind');
      const m = this.pool.mtr(); f.ix.tree.dropAll(m); m.commit(null);
      f.table.indexes = f.table.indexes.filter((x) => x !== f.ix); f.table.def.indexes = f.table.def.indexes.filter((x) => x !== f.ix.def); this.afterDDL();
    }
    dropTable(name) {
      this.ddlBarrier(); const t = this.table(name);
      for (const o of this.tables.values()) if (o !== t) for (const fk of o.def.fks || []) if (fk.ref.table === name) throw new SqlError(`cannot drop table ${name}: referenced by a foreign key in ${o.name}`, 0, 0, 'constraint');
      let m = this.pool.mtr(); for (const ix of t.indexes) ix.tree.dropAll(m); t.heap.dropAll(m); m.commit(null);
      this.tables.delete(name); this.catalog.tables = this.catalog.tables.filter((d) => d !== t.def); this.afterDDL();
    }
    addColumn(tableName, col) {
      this.ddlBarrier(); const t = this.table(tableName); if (t.cols.some((c) => c.name === col.name)) throw new SqlError(`duplicate column name: ${col.name}`, 0, 0, 'bind');
      if (col.notNull && (col.defVal === undefined || col.defVal === null)) throw new SqlError('cannot add a NOT NULL column with default value NULL', 0, 0, 'constraint');
      t.def.cols.push(col); t.cols = t.def.cols; this.afterDDL();
    }

    /**
     * Load many rows into an empty table the fast way: tuples are written straight into heap pages (frozen: xmin = bootstrap), the indexes
     * are bulk-loaded from sorted entries, pages go to disk and a checkpoint is taken. Unlogged, like COPY into a new table; constraints
     * are the caller's business. (Not for tables that already have data.)
     */
    bulkInsert(name, rows) {
      this.ddlBarrier(); const t = this.table(name); const prepared = [], rids = [];
      let m = this.pool.mtr(false), n = 0;
      for (const vals of rows) {
        const row = t.prepare(vals); prepared.push(row);
        rids.push(t.heap.insert(m, H.makeTuple(BOOTSTRAP, 0, row)));
        if (++n % 64 === 0) { m.commit(null); m = this.pool.mtr(false); }
      }
      m.commit(null);
      for (const ix of t.indexes) {
        const entries = prepared.map((row, i) => [t.keyOf(ix, row), rids[i]]);
        entries.sort((a, b) => BT.cmpEntry(a[0], a[1], b[0], b[1]));
        ix.tree.bulkLoad(entries, () => this.pool.mtr(false), 0.85);
      }
      t.mods += rows.length; this.pool.flushAll(); this.wal.flushAll(); this.checkpoint();
      return rids.length;
    }

    // ------------------------------------------------------------------ transactions
    begin(mode) { const t = new Txn(this, this.txm.next++, mode); this.txm.active.set(t.id, t); return t; }
    /** log the begin record lazily at the first write */
    begun(txn) { if (txn.began) return; txn.began = true; this.wal.appendGroup([{ type: 'begin', txn: txn.id, prev: 0 }]); txn.lastLSN = this.wal.tail; }
    beginStatement(txn) { txn.stmtTs = this.wal.tail; return txn.lastLSN; }
    commit(txn) {
      if (txn.state !== 'active') throw new SqlError('transaction is not active', 0, 0, 'txn');
      if (txn.wrote) {
        const rec = { type: 'commit', txn: txn.id, prev: txn.lastLSN }; this.wal.appendGroup([rec]); txn.lastLSN = rec.lsn;
        this.wal.flush(rec.lsn);          // durability point: if this flush crashes the transaction was never committed
        this.txm.commits.set(txn.id, rec.lsn);
        this.wal.appendGroup([{ type: 'end', txn: txn.id, prev: rec.lsn }]);
      }
      txn.state = 'committed'; this.txm.active.delete(txn.id);
    }
    rollback(txn) {
      if (txn.state !== 'active') return;
      if (txn.began) { const r = { type: 'abort', txn: txn.id, prev: txn.lastLSN }; this.wal.appendGroup([r]); txn.lastLSN = r.lsn; this.undoTo(txn, 0); this.wal.appendGroup([{ type: 'end', txn: txn.id, prev: txn.lastLSN }]); }
      txn.state = 'aborted'; this.txm.active.delete(txn.id);
    }
    /** roll back the transaction's changes made after log position stopLSN (statement or savepoint rollback) */
    undoTo(txn, stopLSN) {
      let lsn = txn.lastLSN;
      while (lsn > stopLSN) {
        const rec = this.wal.get(lsn);
        if (rec.type === 'clr') { lsn = rec.undoNext; continue; }
        if (UNDOABLE[rec.type]) { this.undoRecord(txn, rec); }
        lsn = rec.prev || 0;
      }
    }
    undoRecord(txn, rec) {
      const m = this.pool.mtr(), t = this.tables.get(rec.table);
      if (rec.type === 'hins') t.heap.remove(m, rec.rid);
      else if (rec.type === 'hxmax') t.heap.setXmax(m, rec.rid, rec.old);
      else if (rec.type === 'iins') { const ix = t.indexes.find((x) => x.name === rec.index); ix.tree.delete(m, rec.key, rec.rid); }
      m.commit(txn, [{ type: 'clr', undoNext: rec.prev || 0, undid: rec.lsn, of: rec.type }]);
    }
    savepoint(txn, name) { txn.savepoints.push({ name, lsn: txn.lastLSN }); }
    rollbackTo(txn, name) {
      const i = txn.savepoints.map((s) => s.name).lastIndexOf(name); if (i < 0) throw new SqlError(`no such savepoint: ${name}`, 0, 0, 'txn');
      this.undoTo(txn, txn.savepoints[i].lsn); txn.savepoints.length = i + 1;
    }
    release(txn, name) { const i = txn.savepoints.map((s) => s.name).lastIndexOf(name); if (i < 0) throw new SqlError(`no such savepoint: ${name}`, 0, 0, 'txn'); txn.savepoints.length = i; }
    serializationFailure(txn, why) { txn.doomed = true; throw new SqlError(`could not serialize access: ${why}`, 0, 0, 'txn'); }

    // ------------------------------------------------------------------ checkpoint, vacuum, crash
    checkpoint(opts) {
      opts = opts || {};
      if (opts.flushPages) this.pool.flushAll(); else if (opts.flushSome) this.pool.flushSome(opts.flushSome);
      const att = []; for (const t of this.txm.active.values()) if (t.began) att.push({ txn: t.id, lastLSN: t.lastLSN });
      const rec = { type: 'ckpt', txn: 0, att, dpt: this.pool.dirtyTable(), commits: Array.from(this.txm.commits.entries()), nextTxn: this.txm.next };
      this.wal.appendGroup([rec]); this.wal.flush(rec.lsn); this.disk.tick('master'); this.disk.master = { ckpt: rec.lsn };
      return rec.lsn;
    }
    /** remove row versions no snapshot can see any more (and their index entries); returns the number removed */
    vacuum() {
      const oldest = this.txm.oldestSnapshot(); let n = 0;
      for (const t of this.tables.values()) {
        const dead = [];
        t.heap.forEach((f, slot, h, pid) => { if (h.xmax !== 0 && this.txm.committedBy(h.xmax, oldest)) dead.push([H.ridOf(pid, slot), t.rowOf(f, h)]); });
        for (const [rid, row] of dead) {
          const m = this.pool.mtr();
          for (const ix of t.indexes) ix.tree.delete(m, t.keyOf(ix, row), rid);
          t.heap.remove(m, rid); m.commit(null); n++;
        }
      }
      return n;
    }
    /** simulate power loss: everything in memory is gone; the Disk keeps only what was written */
    crash() { this.crashed = true; this.pool.drop(); this.pool.frames = new Map(); this.txm.active.clear(); return this.disk; }

    // ------------------------------------------------------------------ recovery
    recover(trace) {
      const emit = (e) => { if (trace) trace(e); };
      const disk = this.disk, wal = this.wal, pool = this.pool;
      const t0 = Date.now();
      // catalog first (table objects are built after redo so page chains can be walked)
      const cat = disk.catalog ? JSON.parse(disk.catalog) : { tables: [] }; this.catalog = cat;
      const info = { analysisFrom: 0, redoFrom: 0, records: wal.tail, redone: 0, skipped: 0, undone: 0, losers: [], winners: [] };
      // ---- analysis
      const ckptLSN = disk.master.ckpt || 0; info.analysisFrom = ckptLSN;
      const att = new Map(), dpt = new Map(); const commits = new Map([[BOOTSTRAP, 0]]); let nextTxn = 2; const ended = new Set();
      if (ckptLSN) { const c = wal.get(ckptLSN); for (const a of c.att) att.set(a.txn, a.lastLSN); for (const [p, l] of Object.entries(c.dpt)) dpt.set(+p, l); for (const [t, l] of c.commits) commits.set(t, l); nextTxn = c.nextTxn; }
      emit({ phase: 'analysis', step: 'start', lsn: ckptLSN, msg: ckptLSN ? `start from checkpoint at LSN ${ckptLSN}` : 'no checkpoint: scan the whole log', att: Array.from(att.keys()), dpt: Array.from(dpt.entries()) });
      for (let lsn = ckptLSN + 1; lsn <= wal.tail; lsn++) {
        const r = wal.get(lsn);
        if (r.txn && r.txn >= nextTxn) nextTxn = r.txn + 1;
        if (r.type === 'page') { if (!dpt.has(r.page)) dpt.set(r.page, lsn); }
        else if (r.type === 'commit') { commits.set(r.txn, lsn); att.set(r.txn, lsn); }
        else if (r.type === 'end') { att.delete(r.txn); ended.add(r.txn); }
        else if (r.txn) { att.set(r.txn, lsn); }
        emit({ phase: 'analysis', step: 'rec', lsn, rec: r, att: Array.from(att.entries()), dpt: dpt.size });
      }
      // a transaction with a commit record is a winner (its 'end' may be missing); the rest are losers
      const losers = [];
      for (const [t, last] of att) { if (commits.has(t)) { info.winners.push(t); } else losers.push([t, last]); }
      info.losers = losers.map((l) => l[0]);
      emit({ phase: 'analysis', step: 'done', msg: `${losers.length} loser transaction(s), ${dpt.size} page(s) possibly dirty`, losers: info.losers, winners: info.winners, dpt: Array.from(dpt.entries()) });
      // ---- redo
      let redoFrom = Infinity; for (const l of dpt.values()) redoFrom = Math.min(redoFrom, l); if (redoFrom === Infinity) redoFrom = wal.tail + 1; info.redoFrom = redoFrom;
      emit({ phase: 'redo', step: 'start', lsn: redoFrom, msg: redoFrom <= wal.tail ? `repeat history from LSN ${redoFrom}` : 'nothing to redo' });
      for (let lsn = redoFrom; lsn <= wal.tail; lsn++) {
        const r = wal.get(lsn); if (r.type !== 'page') continue;
        const rl = dpt.get(r.page);
        if (rl === undefined || lsn < rl) { info.skipped++; emit({ phase: 'redo', step: 'skip', lsn, rec: r, why: 'page not dirty at crash' }); continue; }
        const f = pool.fetch(r.page); const pl = f.dv.getUint32(S.O_LSN, true);
        if (pl >= lsn) { info.skipped++; emit({ phase: 'redo', step: 'skip', lsn, rec: r, why: `pageLSN ${pl} >= ${lsn}` }); continue; }
        f.data.set(r.after, r.off); f.dv.setUint32(S.O_LSN, lsn, true); f.ver++; f.node = null; f.nodeVer = -1;
        if (!f.dirty) { f.dirty = true; f.recLSN = lsn; } info.redone++;
        emit({ phase: 'redo', step: 'apply', lsn, rec: r, why: `pageLSN ${pl} < ${lsn}` });
      }
      // ---- rebuild runtime structures over the repaired pages
      this.txm.commits = commits; this.txm.next = nextTxn; this.txm.active.clear();
      for (const d of cat.tables) this.tables.set(d.name, new Table(this, d));
      // ---- undo
      const losersTxn = new Map();
      for (const [id, last] of losers) { const t = new Txn(this, id, 'snapshot'); t.lastLSN = last; t.began = true; t.wrote = true; losersTxn.set(id, t); }
      emit({ phase: 'undo', step: 'start', msg: losers.length ? `roll back ${losers.length} transaction(s): ${info.losers.join(', ')}` : 'no loser transactions', losers: info.losers });
      for (const t of losersTxn.values()) {
        let lsn = t.lastLSN;
        while (lsn > 0) {
          const rec = wal.get(lsn);
          if (rec.type === 'clr') { emit({ phase: 'undo', step: 'skipclr', lsn, rec, txn: t.id }); lsn = rec.undoNext; continue; }
          if (UNDOABLE[rec.type]) { this.undoRecord(t, rec); info.undone++; emit({ phase: 'undo', step: 'undo', lsn, rec, txn: t.id, clr: t.lastLSN }); }
          lsn = rec.prev || 0;
        }
        wal.appendGroup([{ type: 'end', txn: t.id, prev: t.lastLSN }]);
        emit({ phase: 'undo', step: 'end', txn: t.id, msg: `transaction ${t.id} rolled back` });
      }
      for (const w of info.winners) if (!ended.has(w)) { wal.appendGroup([{ type: 'end', txn: w, prev: commits.get(w) }]); }
      // new checkpoint: the database is consistent and everything is on disk
      pool.flushAll(); wal.flushAll(); this.checkpoint();
      info.ms = Date.now() - t0; this.recoveryInfo = info; emit({ phase: 'done', info });
      this.nextPageHint = null;
      return info;
    }

    // ------------------------------------------------------------------ integrity and introspection
    /** verify B+tree invariants and heap <-> index agreement; returns [] when sound. Run it with no active transactions. */
    integrity() {
      const errs = [];
      for (const t of this.tables.values()) {
        const live = new Map(); // rid -> row for tuples with no deleter
        const all = new Map();
        t.heap.forEach((f, slot, h, pid) => { const rid = H.ridOf(pid, slot); const row = t.rowOf(f, h); all.set(rid, row); if (h.xmax === 0) live.set(rid, row); });
        for (const ix of t.indexes) {
          const st = ix.tree.check(); for (const e of st.errors) errs.push(`${t.name}.${ix.name}: ${e}`);
          const seen = new Set();
          for (const [k, rid] of ix.tree.scanAll()) {
            const row = all.get(rid);
            if (!row) { errs.push(`${t.name}.${ix.name}: entry ${JSON.stringify(k)} points to missing tuple ${rid}`); continue; }
            if (V.cmpTuple(t.keyOf(ix, row), k) !== 0) errs.push(`${t.name}.${ix.name}: entry key ${JSON.stringify(k)} differs from tuple ${JSON.stringify(t.keyOf(ix, row))}`);
            seen.add(rid);
          }
          for (const rid of live.keys()) if (!seen.has(rid)) errs.push(`${t.name}.${ix.name}: live tuple ${rid} has no index entry`);
        }
      }
      return errs;
    }
    /** committed, current rows of a table, sorted for comparison (a test helper) */
    snapshotRows(name) { const t = this.table(name); const tx = new Txn(this, 0, 'snapshot'); tx.snapTs = this.wal.tail; const out = []; for (const [, row] of t.scan(tx)) out.push(row); return out; }
    /** which table or index owns every page (for the heat map) */
    pageOwners() {
      const o = new Map(); o.set(0, { kind: 'meta', name: 'meta' });
      for (const t of this.tables.values()) { for (const p of t.heap.pages) o.set(p, { kind: 'heap', name: t.name }); for (const ix of t.indexes) for (const p of ix.tree.pages()) o.set(p, { kind: 'index', name: ix.name, table: t.name }); }
      return o;
    }
    /** a read-only look at a page (from the buffer pool if resident, else the disk) without disturbing pool statistics */
    pageInfo(pid) {
      const f = this.pool.frames.get(pid); const data = f ? f.data : (this.disk.pages.get(pid) || new Uint8Array(S.PAGE)); const dv = new DataView(data.buffer, data.byteOffset);
      const type = data[0], n = dv.getUint16(S.O_N, true), info = { id: pid, type, n, lsn: dv.getUint32(S.O_LSN, true), next: dv.getUint32(S.O_NEXT, true), resident: !!f, dirty: !!(f && f.dirty), onDisk: this.disk.pages.has(pid) };
      if (type === S.T_HEAP) { let live = 0; const slots = []; for (let i = 0; i < n; i++) { const off = dv.getUint16(S.HDR + 4 * i, true), len = dv.getUint16(S.HDR + 4 * i + 2, true); slots.push([off, len]); if (off) live += len; } info.slots = slots; info.used = S.HDR + 4 * n + live; info.free = S.PAGE - info.used; }
      else if (type === S.T_LEAF || type === S.T_INNER) { info.used = BT.nodeBytes(BT.readNode(this.pool.frames.get(pid) || { id: pid, data, dv, ver: 0, node: null, nodeVer: -1 })); info.free = S.PAGE - info.used; }
      else { info.used = S.HDR; info.free = S.PAGE - S.HDR; }
      return info;
    }
    versionsOf(tableName, pred) {
      const t = this.table(tableName), out = [];
      t.heap.forEach((f, slot, h, pid) => { const row = t.rowOf(f, h); if (pred(row)) out.push({ rid: H.ridOf(pid, slot), xmin: h.xmin, xmax: h.xmax, prev: h.prev, row, page: pid, slot }); });
      return out;
    }
  }

  return { Database, Table, Txn, TxnManager, BOOTSTRAP, UNDOABLE };
});
