/* TABULA - engine.js : the SQL front door. Sessions run statements against a Database: SELECT through bind -> optimise -> execute,
 * DML with constraint enforcement (NOT NULL, PRIMARY KEY, UNIQUE, CHECK, FOREIGN KEY), DDL, transactions and savepoints, EXPLAIN.
 *
 * Statements are atomic: if one fails, its changes are rolled back (to an implicit savepoint) and the transaction carries on, except
 * after a serialization failure (write-write conflict), which dooms the transaction until ROLLBACK. Outside BEGIN every statement is its
 * own transaction.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./lexer.js'), require('./parser.js'), require('./values.js'), require('./heap.js'), require('./db.js'), require('./binder.js'), require('./optimizer.js'), require('./executor.js'), require('./stats.js'), require('./explain.js'));
  else { const T = root.Tabula; root.Tabula.engine = factory(T.lexer, T.parser, T.values, T.heap, T.db, T.binder, T.optimizer, T.executor, T.stats, T.explain); }
})(typeof window !== 'undefined' ? window : globalThis, function (Lexer, Parser, V, H, DB, B, Opt, X, Stats, Explain) {
  'use strict';
  const { SqlError } = Lexer;
  const { Database } = DB;
  const err = (msg, n, kind) => new SqlError(msg, n && n.line || 0, n && n.col || 0, kind || 'runtime');
  const ddlKinds = new Set(['create_table', 'create_index', 'drop_table', 'drop_index', 'alter_add']);

  class Engine {
    constructor(db) {
      this.db = db; db.rowCheck = (t, row, txn, mode, rid) => this.rowCheck(t, row, txn, mode, rid); db.statsFor = (name) => this.statsFor(name);
      this.nextSession = 1; this.sessions = []; this.fkQueue = [];
    }
    static create(opts) { return new Engine(Database.create(opts)); }
    static open(disk, opts, trace) { return new Engine(Database.open(disk, opts, trace)); }
    session() { const s = new Session(this); this.sessions.push(s); return s; }
    /** autocommit convenience: run a script, return the last result */
    exec(sql) { if (!this._auto) this._auto = this.session(); const r = this._auto.execute(sql); return r[r.length - 1]; }
    query(sql) { return this.exec(sql).rows; }

    statsFor(name) {
      const t = this.db.table(name);
      if (!t.stats || (t.mods - t.statsMods) > 0.2 * t.stats.rows + 200) { t.stats = Stats.analyzeTable(this.db, t); t.statsMods = t.mods; }
      return t.stats;
    }
    // ---------------------------------------------------------------- constraint hooks
    checksOf(t) {
      if (t._checks) return t._checks;
      const b = new B.Binder(this.db), cols = t.cols.map((c) => ({ id: t.name + '.' + c.name, name: c.name, type: c.type }));
      t._checks = (t.def.checks || []).map((c) => ({ text: c.text, fn: X.compileRowExpr(b.bindTableExpr(t, Parser.parseExpr(c.text)), cols, this.db) }));
      return t._checks;
    }
    rowCheck(t, row, txn, mode, rid) {
      for (const c of this.checksOf(t)) { const v = c.fn(row, { outer: [], txn, db: this.db, subCache: new Map(), cteRows: new Map(), work: new Map() }); if (v === false || v === 0) throw new SqlError(`CHECK constraint failed: ${c.text}`, 0, 0, 'constraint'); }
      if ((t.def.fks || []).length) this.fkQueue.push(() => this.checkParents(t, row, txn));   // checked at the end of the statement (NO ACTION semantics)
      if (mode === 'update' && rid !== undefined) this.fkKeyChange(t, row, txn, rid);
    }
    checkParents(t, row, txn) {
      for (const fk of t.def.fks || []) {
        const vals = fk.cols.map((n) => row[t.colIndex(n)]); if (vals.some((v) => v === null)) continue;
        const parent = this.db.table(fk.ref.table);
        const pix = parent.indexes.find((ix) => ix.unique && ix.def.cols.length === fk.ref.cols.length && ix.def.cols.every((c, i) => c.name === fk.ref.cols[i]));
        let ok = false; const key = this.coerceKey(parent, fk.ref.cols, vals);
        for (const prid of pix.tree.lookup(key)) if (parent.fetch(txn, prid)) { ok = true; break; }
        if (!ok) throw new SqlError(`FOREIGN KEY constraint failed: ${t.name}(${fk.cols.join(', ')}) references ${fk.ref.table}(${fk.ref.cols.join(', ')})`, 0, 0, 'constraint');
      }
    }
    runFkQueue() { const q = this.fkQueue; this.fkQueue = []; for (const f of q) f(); }
    coerceKey(table, colNames, vals) { return vals.map((v, i) => { const c = table.cols[table.colIndex(colNames[i])]; const cv = V.coerceTo(c.type, v); return cv === undefined ? v : cv; }); }
    /** referencing tables */
    referencing(t) { const out = []; for (const o of this.db.tables.values()) for (const fk of o.def.fks || []) if (fk.ref.table === t.name) out.push({ table: o, fk }); return out; }
    childRids(child, fk, vals, txn) {
      const key = this.coerceKey(child, fk.cols, vals); const ix = child.indexes.find((x) => x.def.cols.length >= fk.cols.length && fk.cols.every((c, i) => x.def.cols[i].name === c));
      const out = [];
      if (ix) { for (const [, rid] of ix.tree.range(key, true, key, true)) { const row = child.fetch(txn, rid); if (row) out.push([rid, row]); } return out; }
      const idx = fk.cols.map((c) => child.colIndex(c)); for (const [rid, row] of child.scan(txn)) if (idx.every((ci, i) => row[ci] !== null && V.cmp(row[ci], key[i]) === 0)) out.push([rid, row]);
      return out;
    }
    /** a row of t is being deleted: enforce / cascade foreign keys that reference it */
    fkOnDelete(t, row, txn) {
      for (const { table: child, fk } of this.referencing(t)) {
        const vals = fk.ref.cols.map((c) => row[t.colIndex(c)]); if (vals.some((v) => v === null)) continue;
        const kids = this.childRids(child, fk, vals, txn).filter(([rid]) => !(child === t && false));
        if (!kids.length) continue;
        if (fk.onDelete === 'cascade') { for (const [rid, krow] of kids) { this.fkOnDelete(child, krow, txn); child.delete(txn, rid); } }
        else if (fk.onDelete === 'setnull') { for (const [rid, krow] of kids) { const nv = krow.slice(); for (const c of fk.cols) nv[child.colIndex(c)] = null; child.update(txn, rid, nv); } }
        else throw new SqlError(`FOREIGN KEY constraint failed: ${child.name}(${fk.cols.join(', ')}) still references ${t.name}`, 0, 0, 'constraint');
      }
    }
    fkKeyChange(t, newRow, txn, rid) {
      const refs = this.referencing(t); if (!refs.length) return;
      const old = t.fetch(txn, rid); if (!old) return;
      this.fkQueue.push(() => this.fkKeyChangeNow(t, newRow, txn, rid, old, refs));
    }
    fkKeyChangeNow(t, newRow, txn, rid, old, refs) {
      for (const { table: child, fk } of refs) {
        const oi = fk.ref.cols.map((c) => t.colIndex(c)); if (oi.every((i) => V.cmp(old[i], newRow[i]) === 0)) continue;
        const vals = oi.map((i) => old[i]); if (vals.some((v) => v === null)) continue;
        if (this.childRids(child, fk, vals, txn).some(([r2]) => !(child === t && r2 === rid))) throw new SqlError(`FOREIGN KEY constraint failed: ${child.name}(${fk.cols.join(', ')}) still references ${t.name}`, 0, 0, 'constraint');
      }
    }

    // ---------------------------------------------------------------- catalog for the UI
    schema() {
      const out = [];
      for (const t of this.db.tables.values()) {
        const st = t.stats;
        out.push({ name: t.name, rows: st ? st.rows : null, pages: t.heap.pages.length,
          cols: t.cols.map((c) => ({ name: c.name, type: c.type, notNull: !!c.notNull, pk: (t.def.pk || []).includes(c.name), def: c.defSql || null })),
          indexes: t.indexes.map((ix) => ({ name: ix.name, cols: ix.def.cols.map((c) => c.name), unique: ix.unique, kind: ix.def.kind, root: ix.def.root })),
          fks: (t.def.fks || []).map((f) => ({ cols: f.cols, table: f.ref.table, refCols: f.ref.cols, onDelete: f.onDelete })), checks: (t.def.checks || []).map((c) => c.text) });
      }
      return out;
    }
  }

  const BOOL_OPTS = { optimizer: 'enabled', join_reorder: 'reorder', index_scan: 'indexes' };

  class Session {
    constructor(engine) {
      this.engine = engine; this.db = engine.db; this.id = engine.nextSession++; this.txn = null;
      this.opts = { enabled: true, reorder: true, indexes: true, join: 'auto', fold: true };
      this.last = null; this.analyze = false; // when true, SELECTs collect per-operator actual rows and timings
    }
    get inTxn() { return !!this.txn; }
    get status() { return !this.txn ? 'idle' : this.txn.doomed ? 'failed' : 'active'; }

    /** run every statement in the script; returns one result per statement (throws on the first error, results so far on err.results) */
    execute(sql) {
      const stmts = Parser.parseScript(sql), results = [];
      for (const s of stmts) {
        try { results.push(this.run(s)); } catch (e) { if (e instanceof SqlError || (e && e.name === 'CrashError')) { e.results = results; e.stmt = s; } throw e; }
      }
      return results;
    }
    run(s) {
      const t0 = now(); let r;
      switch (s.k) {
        case 'begin': r = this.doBegin(s); break;
        case 'commit': r = this.doCommit(); break;
        case 'rollback': r = this.doRollback(s); break;
        case 'savepoint': this.needTxn('SAVEPOINT'); this.db.savepoint(this.txn, s.name); r = this.msg('txn', 'SAVEPOINT ' + s.name); break;
        case 'release': this.needTxn('RELEASE'); this.db.release(this.txn, s.name); r = this.msg('txn', 'RELEASE ' + s.name); break;
        case 'set': r = this.doSet(s); break;
        case 'analyze': r = this.doAnalyze(s); break;
        case 'vacuum': this.ddlGuard('VACUUM'); r = this.msg('other', `VACUUM removed ${this.db.vacuum()} dead row version(s)`); break;
        case 'checkpoint': r = this.msg('other', `CHECKPOINT at LSN ${this.db.checkpoint({ flushPages: true })}`); break;
        case 'explain': r = this.doExplain(s); break;
        default:
          if (ddlKinds.has(s.k)) { this.ddlGuard(s.k.replace('_', ' ').toUpperCase()); r = this.doDDL(s); }
          else r = this.withTxn((txn) => this.doStatement(s, txn));
      }
      r.ms = now() - t0; r.sql = s.sql; this.last = r; return r;
    }
    msg(kind, message, extra) { return Object.assign({ kind, cols: [], rows: [], rowCount: 0, message }, extra || {}); }
    needTxn(w) { if (!this.txn) throw new SqlError(`${w} needs a transaction (use BEGIN first)`, 0, 0, 'txn'); }
    ddlGuard(w) { if (this.txn) throw new SqlError(`${w} cannot run inside a transaction`, 0, 0, 'txn'); }

    doBegin(s) {
      if (this.txn) throw new SqlError('there is already a transaction in progress', s.line, s.col, 'txn');
      this.txn = this.db.begin(s.iso === 'read committed' ? 'rc' : 'snapshot');
      return this.msg('txn', `BEGIN (${this.txn.mode === 'rc' ? 'read committed' : 'snapshot isolation'}, transaction ${this.txn.id}, snapshot at LSN ${this.txn.snapTs})`, { txn: this.txn.id });
    }
    doCommit() {
      this.needTxn('COMMIT'); const t = this.txn;
      if (t.doomed) { this.db.rollback(t); this.txn = null; return this.msg('txn', 'ROLLBACK (the transaction had failed with a write conflict, so COMMIT rolled it back)'); }
      this.db.commit(t); this.txn = null; return this.msg('txn', `COMMIT (transaction ${t.id}${t.wrote ? ', commit record flushed to the log' : ', read-only'})`);
    }
    doRollback(s) {
      this.needTxn('ROLLBACK');
      if (s.to) { this.txn.doomed = false; this.db.rollbackTo(this.txn, s.to); return this.msg('txn', 'ROLLBACK TO ' + s.to); }
      this.db.rollback(this.txn); const id = this.txn.id; this.txn = null; return this.msg('txn', `ROLLBACK (transaction ${id})`);
    }
    doSet(s) {
      const on = (v) => ['on', 'true', '1', 'yes'].includes(v), name = s.name;
      if (BOOL_OPTS[name]) { this.opts[BOOL_OPTS[name]] = on(s.value); return this.msg('other', `SET ${name} = ${s.value}`); }
      if (name === 'join_method') { if (!['auto', 'hash', 'nl', 'merge', 'inl'].includes(s.value)) throw new SqlError("join_method must be auto, hash, nl, merge or inl", s.line, s.col, 'bind'); this.opts.join = s.value; return this.msg('other', `SET join_method = ${s.value}`); }
      if (name === 'pool_policy') { this.db.pool.setPolicy(s.value === 'clock' ? 'clock' : 'lru'); return this.msg('other', `SET pool_policy = ${s.value}`); }
      if (name === 'pool_size') { this.db.pool.resize(+s.value); return this.msg('other', `SET pool_size = ${s.value}`); }
      throw new SqlError(`unknown setting '${name}' (try optimizer, join_reorder, index_scan, join_method)`, s.line, s.col, 'bind');
    }
    doAnalyze(s) {
      const names = s.table ? [s.table] : Array.from(this.db.tables.keys());
      for (const n of names) { const t = this.db.table(n); t.stats = Stats.analyzeTable(this.db, t); t.statsMods = t.mods; }
      return this.msg('other', `ANALYZE ${names.length} table(s)`);
    }

    /** run fn(txn) in the session's transaction, or in a fresh autocommit one */
    withTxn(fn) {
      const db = this.db;
      if (this.txn) {
        const t = this.txn;
        if (t.doomed) throw new SqlError('this transaction has failed (write conflict): commands are ignored until ROLLBACK', 0, 0, 'txn');
        const mark = db.beginStatement(t); this.engine.fkQueue = [];
        try { const r = fn(t); this.engine.runFkQueue(); return r; } catch (e) { this.engine.fkQueue = []; if (!t.doomed && e.name !== 'CrashError') db.undoTo(t, mark); throw e; }
      }
      const t = db.begin('snapshot'); t.stmtTs = db.wal.tail; this.engine.fkQueue = [];
      try { const r = fn(t); this.engine.runFkQueue(); db.commit(t); r.txn = t.id; return r; } catch (e) { if (e.name !== 'CrashError') db.rollback(t); throw e; }
    }

    // ---------------------------------------------------------------- statements
    doStatement(s, txn) {
      switch (s.k) {
        case 'select': return this.doSelect(s, txn);
        case 'insert': return this.doInsert(s, txn);
        case 'update': return this.doUpdate(s, txn);
        case 'delete': return this.doDelete(s, txn);
      }
      throw new SqlError('unsupported statement ' + s.k, s.line, s.col, 'syntax');
    }
    plan(s, txn) {
      const t0 = now(); const b = new B.Binder(this.db, { fold: this.opts.fold });
      const r = b.bindQuery(s, null, new Map());
      const o = new Opt.Optimizer(this.db, this.opts); const plan = o.run(r.plan);
      return { plan, cols: r.cols, planMs: now() - t0 };
    }
    doSelect(s, txn, analyze) {
      const { plan, cols, planMs } = this.plan(s, txn);
      const stats0 = this.poolMark();
      const t0 = now(); const rows = X.run(plan, { db: this.db, txn }, { analyze: analyze || this.analyze });
      const execMs = now() - t0;
      const res = { kind: 'select', cols: cols.map((c) => ({ name: c.name, type: c.type })), rows, rowCount: rows.length, planMs, execMs, io: this.poolDelta(stats0) };
      res.planTree = Explain.describe(plan); Explain.number(res.planTree); res.plan = plan;
      return res;
    }
    poolMark() { const s = this.db.pool.stats; return { hits: s.hits, misses: s.misses }; }
    poolDelta(m) { const s = this.db.pool.stats; return { hits: s.hits - m.hits, misses: s.misses - m.misses }; }

    // ---- INSERT
    sourceRows(s, txn, table) {
      if (s.source.k === 'defaults') return [[]];
      const b = new B.Binder(this.db, { fold: this.opts.fold });
      let r;
      if (s.source.k === 'values') {
        for (const row of s.source.rows) for (const e of row) if (b.hasAggAst(e)) throw err('aggregates are not allowed in VALUES', e, 'bind');
        const bound = b.bindBody(s.source, null, new Map()); const plan = new Opt.Optimizer(this.db, this.opts).run(bound.plan);
        return { rows: X.run(plan, { db: this.db, txn }, {}), types: bound.cols.map((c) => c.type) };
      }
      r = b.bindQuery(s.source, null, new Map()); const plan = new Opt.Optimizer(this.db, this.opts).run(r.plan);
      return { rows: X.run(plan, { db: this.db, txn }, {}), types: r.cols.map((c) => c.type) };
    }
    doInsert(s, txn) {
      if (!this.db.hasTable(s.table)) throw err(`no such table: ${s.table}`, s, 'bind');
      const t = this.db.table(s.table); const idx = s.cols ? s.cols.map((n) => { const i = t.cols.findIndex((c) => c.name === n); if (i < 0) throw err(`table ${t.name} has no column named ${n}`, s, 'bind'); return i; }) : t.cols.map((_, i) => i);
      if (new Set(idx).size !== idx.length) throw err('duplicate column in INSERT column list', s, 'bind');
      const src = this.sourceRows(s, txn, t); const rows = Array.isArray(src) ? src : src.rows;
      const pkAuto = this.autoPk(t); let n = 0, maxAuto = null;
      for (const r of rows) {
        if (!Array.isArray(src) && r.length !== idx.length) throw err(`table ${t.name} has ${idx.length} column(s) to fill but ${r.length} value(s) were supplied`, s, 'bind');
        const full = t.cols.map((c) => (c.defVal === undefined ? null : c.defVal));
        idx.forEach((ci, k) => { full[ci] = r[k]; });
        if (pkAuto >= 0 && (full[pkAuto] === null || full[pkAuto] === undefined)) { if (maxAuto === null) maxAuto = this.maxKey(t, pkAuto, txn); full[pkAuto] = ++maxAuto; } else if (pkAuto >= 0 && maxAuto !== null && full[pkAuto] > maxAuto) maxAuto = full[pkAuto];
        t.insert(txn, full); n++;
      }
      return { kind: 'insert', cols: [], rows: [], rowCount: n, message: `INSERT ${n}` };
    }
    autoPk(t) { const pk = t.def.pk; if (pk && pk.length === 1) { const i = t.colIndex(pk[0]); if (t.cols[i].type === 'int') return i; } return -1; }
    maxKey(t, ci, txn) {
      const ix = t.indexes.find((x) => x.def.kind === 'pk'); if (!ix) return 0;
      for (const [k, rid] of ix.tree.range(null, true, null, true, true)) if (t.fetch(txn, rid)) return k[0];
      return 0;
    }

    // ---- UPDATE / DELETE: plan "scan + filter" with row ids, materialise the targets, then apply
    targets(s, txn, setExprs) {
      if (!this.db.hasTable(s.table)) throw err(`no such table: ${s.table}`, s, 'bind');
      const b = new B.Binder(this.db, { fold: this.opts.fold }); const scope = new B.Scope(null);
      const scan = b.bindFrom({ k: 'table', name: s.table, alias: s.alias, line: s.line, col: s.col }, scope, new Map());
      const ridCol = { id: scan.rid + '.$rid', name: '$rid', rel: scan.rel, type: 'int', hidden: true };
      scan.cols = scan.cols.concat([ridCol]); scan.withRid = true;
      const ctx = { scope, ctes: new Map(), agg: null, win: null };
      let plan = scan;
      if (s.where) { const w = b.bindExpr(s.where, ctx); b.needBool(w, s.where); plan = { op: 'Filter', pred: w, child: scan, cols: scan.cols }; }
      const sets = (setExprs || []).map((x) => { const ci = this.db.table(s.table).cols.findIndex((c) => c.name === x.col); if (ci < 0) throw err(`no such column: ${x.col}`, { line: x.line, col: x.col2 }, 'bind'); return { ci, e: b.bindExpr(x.e, ctx) }; });
      const optimised = new Opt.Optimizer(this.db, this.opts).run(plan);
      const env = { db: this.db, txn, outer: [], cteRows: new Map(), work: new Map(), subCache: new Map() };
      const rows = X.run(optimised, env, {});
      return { rows, sets, cols: scan.cols, env, plan: optimised };
    }
    doUpdate(s, txn) {
      const t = this.db.table(s.table);
      const names = new Set(); for (const x of s.sets) { if (names.has(x.col)) throw err(`column ${x.col} is assigned twice`, { line: x.line, col: x.col2 }, 'bind'); names.add(x.col); }
      const tg = this.targets(s, txn, s.sets);
      const fns = tg.sets.map((x) => ({ ci: x.ci, f: X.compileRowExpr(x.e, tg.cols, this.db) }));
      let n = 0;
      for (const row of tg.rows) {
        const rid = row[row.length - 1], old = row.slice(0, -1), nv = old.slice();
        for (const x of fns) nv[x.ci] = x.f(row, tg.env);
        t.update(txn, rid, nv); n++;
      }
      return { kind: 'update', cols: [], rows: [], rowCount: n, message: `UPDATE ${n}` };
    }
    doDelete(s, txn) {
      const t = this.db.table(s.table); const tg = this.targets(s, txn, null); let n = 0;
      for (const row of tg.rows) {
        const rid = row[row.length - 1]; if (!t.fetch(txn, rid)) continue; // already removed by a cascade in this statement
        this.engine.fkOnDelete(t, row.slice(0, -1), txn); t.delete(txn, rid); n++;
      }
      return { kind: 'delete', cols: [], rows: [], rowCount: n, message: `DELETE ${n}` };
    }

    // ---- EXPLAIN
    doExplain(s) {
      const inner = s.stmt;
      return this.withTxn((txn) => {
        let plan, cols, planMs = 0, execMs = 0, extra = '', resultRows;
        if (inner.k === 'select') {
          const p = this.plan(inner, txn); plan = p.plan; planMs = p.planMs;
          if (s.analyze) { const t0 = now(); const rows = X.run(plan, { db: this.db, txn }, { analyze: true }); execMs = now() - t0; resultRows = rows.length; extra = `${rows.length} row(s) returned`; }
        } else if (inner.k === 'update' || inner.k === 'delete') {
          const t0 = now(); const tg = this.targets(inner, txn, inner.sets || null); plan = tg.plan; planMs = now() - t0;
          if (s.analyze) { const t1 = now(); const mark = this.db.beginStatement(txn); this.run(inner); execMs = now() - t1; this.db.undoTo(txn, mark); extra = 'the statement was executed and rolled back'; }
        } else if (inner.k === 'insert') {
          if (inner.source.k === 'select') { const p = this.plan(inner.source, txn); plan = p.plan; planMs = p.planMs; if (s.analyze) { const t0 = now(); X.run(plan, { db: this.db, txn }, { analyze: true }); execMs = now() - t0; } }
          else throw new SqlError('EXPLAIN INSERT ... VALUES has no plan to show; EXPLAIN the SELECT instead', s.line, s.col, 'bind');
        } else throw new SqlError('EXPLAIN supports SELECT, INSERT ... SELECT, UPDATE and DELETE', s.line, s.col, 'bind');
        const tree = Explain.describe(plan); Explain.number(tree);
        const lines = Explain.text(tree, !!s.analyze); lines.push(`Planning time: ${planMs.toFixed(2)} ms`); if (s.analyze) lines.push(`Execution time: ${execMs.toFixed(2)} ms` + (extra ? `  (${extra})` : ''));
        return { kind: 'explain', cols: [{ name: 'QUERY PLAN', type: 'text' }], rows: lines.map((l) => [l]), rowCount: lines.length, resultRows, planTree: tree, plan, analyze: !!s.analyze, planMs, execMs };
      });
    }

    // ---------------------------------------------------------------- DDL
    doDDL(s) {
      const db = this.db;
      switch (s.k) {
        case 'create_table': {
          if (db.hasTable(s.name)) { if (s.ifNotExists) return this.msg('ddl', `table ${s.name} already exists (skipped)`); throw err(`table ${s.name} already exists`, s, 'bind'); }
          db.createTable(this.tableDef(s)); return this.msg('ddl', `CREATE TABLE ${s.name}`);
        }
        case 'create_index': {
          if (!db.hasTable(s.table)) throw err(`no such table: ${s.table}`, s, 'bind');
          if (db.findIndex(s.name)) { if (s.ifNotExists) return this.msg('ddl', `index ${s.name} already exists (skipped)`); throw err(`index ${s.name} already exists`, s, 'bind'); }
          const t = db.table(s.table); for (const c of s.cols) if (!t.cols.some((x) => x.name === c.col)) throw err(`no such column: ${s.table}.${c.col}`, { line: c.line, col: c.c }, 'bind');
          db.createIndex({ name: s.name, table: s.table, cols: s.cols.map((c) => ({ name: c.col, desc: c.desc })), unique: s.unique, kind: 'user' }); t._checks = null;
          return this.msg('ddl', `CREATE ${s.unique ? 'UNIQUE ' : ''}INDEX ${s.name}`);
        }
        case 'drop_table': { if (!db.hasTable(s.name)) { if (s.ifExists) return this.msg('ddl', 'no such table (skipped)'); throw err(`no such table: ${s.name}`, s, 'bind'); } db.dropTable(s.name); return this.msg('ddl', `DROP TABLE ${s.name}`); }
        case 'drop_index': { if (!db.findIndex(s.name)) { if (s.ifExists) return this.msg('ddl', 'no such index (skipped)'); throw err(`no such index: ${s.name}`, s, 'bind'); } db.dropIndex(s.name); return this.msg('ddl', `DROP INDEX ${s.name}`); }
        case 'alter_add': {
          if (!db.hasTable(s.table)) throw err(`no such table: ${s.table}`, s, 'bind');
          const c = s.col; if (c.pk || c.unique) throw err('ADD COLUMN cannot add a PRIMARY KEY or UNIQUE column', c, 'bind');
          const col = this.columnDef(c, db.table(s.table).name); db.addColumn(s.table, col); db.table(s.table)._checks = null; return this.msg('ddl', `ALTER TABLE ${s.table} ADD COLUMN ${c.name}`);
        }
      }
    }
    columnDef(c, tname) {
      let defVal = undefined, defSql = null;
      if (c.def) {
        const b = new B.Binder(this.db); const e = b.bindExpr(c.def, { scope: new B.Scope(null), ctes: new Map(), agg: null, win: null });
        if (B.colIds(e).size) throw err('DEFAULT must be a constant expression', c.def, 'bind');
        const v = X.evalConst(e); const cv = v === null ? null : V.coerceTo(c.type, v); if (cv === undefined) throw err(`DEFAULT value does not fit ${V.typeName(c.type)} column ${c.name}`, c.def, 'type');
        defVal = cv; defSql = Explain.exprText(e, new Map(), true);
      }
      if (c.check) { /* column CHECK is collected by tableDef */ }
      return { name: c.name, type: c.type, notNull: !!c.notNull || !!c.pk, defVal, defSql };
    }
    tableDef(s) {
      const names = new Set(); const cols = s.cols.map((c) => { if (names.has(c.name)) throw err(`duplicate column name: ${c.name}`, c, 'bind'); names.add(c.name); return this.columnDef(c, s.name); });
      const def = { name: s.name, cols, pk: null, uniques: [], checks: [], fks: [], indexes: [], pendingIndexes: [] };
      const colOk = (n, node) => { if (!names.has(n)) throw err(`no such column: ${n}`, node, 'bind'); };
      let pk = s.cols.filter((c) => c.pk).map((c) => c.name);
      for (const k of s.constraints) {
        if (k.k === 'pk') { if (pk.length) throw err('table has more than one PRIMARY KEY', k, 'bind'); k.cols.forEach((n) => colOk(n, k)); pk = k.cols.slice(); }
      }
      if (s.cols.filter((c) => c.pk).length > 1) throw err('table has more than one PRIMARY KEY', s, 'bind');
      if (pk.length) { def.pk = pk; for (const n of pk) cols[cols.findIndex((c) => c.name === n)].notNull = true; def.pendingIndexes.push({ name: 'pk_' + s.name, cols: pk, unique: true, kind: 'pk' }); }
      for (const c of s.cols) if (c.unique) { def.uniques.push([c.name]); def.pendingIndexes.push({ name: `uq_${s.name}_${c.name}`, cols: [c.name], unique: true, kind: 'unique' }); }
      for (const k of s.constraints) {
        if (k.k === 'unique') { k.cols.forEach((n) => colOk(n, k)); def.uniques.push(k.cols); def.pendingIndexes.push({ name: `uq_${s.name}_${k.cols.join('_')}`, cols: k.cols, unique: true, kind: 'unique' }); }
        else if (k.k === 'check') def.checks.push({ text: k.text });
        else if (k.k === 'fk') { k.cols.forEach((n) => colOk(n, k)); def.fks.push(this.fkDef(s, k.cols, k.ref, k)); }
      }
      for (const c of s.cols) { if (c.check) def.checks.push({ text: c.checkText }); if (c.ref) def.fks.push(this.fkDef(s, [c.name], c.ref, c)); }
      // validate CHECK expressions now (they must bind against the table)
      const tmp = { name: s.name, cols }; const b = new B.Binder(this.db);
      for (const ck of def.checks) { const e = b.bindTableExpr(tmp, Parser.parseExpr(ck.text)); b.needBool(e, null); }
      return def;
    }
    fkDef(s, cols, ref, node) {
      const self = ref.table === s.name; const parent = self ? null : (this.db.hasTable(ref.table) ? this.db.table(ref.table) : null);
      if (!self && !parent) throw err(`foreign key references unknown table ${ref.table}`, node, 'bind');
      let refCols = ref.cols;
      if (!refCols) { const pk = self ? s.cols.filter((c) => c.pk).map((c) => c.name).concat(...s.constraints.filter((k) => k.k === 'pk').map((k) => k.cols)) : parent.def.pk; if (!pk || !pk.length) throw err(`${ref.table} has no primary key to reference`, node, 'bind'); refCols = pk; }
      if (refCols.length !== cols.length) throw err('foreign key column count does not match the referenced columns', node, 'bind');
      if (!self) { const ok = parent.indexes.some((ix) => ix.unique && ix.def.cols.length === refCols.length && ix.def.cols.every((c, i) => c.name === refCols[i])); if (!ok) throw err(`${ref.table}(${refCols.join(', ')}) is not a PRIMARY KEY or UNIQUE key`, node, 'bind'); }
      return { cols, ref: { table: ref.table, cols: refCols }, onDelete: ref.onDelete || 'restrict' };
    }
  }
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  return { Engine, Session };
});
