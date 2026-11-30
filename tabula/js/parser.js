/* TABULA - parser.js : recursive-descent SQL parser producing a plain-object AST. Syntax errors are SqlError with line/col.
 *
 * parseScript(sql) -> [stmt]      parse(sql) -> stmt (exactly one)      parseExpr(sql) -> expression
 * Statement kinds: select, insert, update, delete, create_table, create_index, drop_table, drop_index, alter_add, begin, commit, rollback,
 *   savepoint, release, explain, analyze, vacuum, checkpoint, set.
 * Expression kinds: num, str, null, bool, col{table,name}, un{op,e}, bin{op,l,r}, isnull, is, like, between, in, exists, subq, case, fn, cast, param.
 * Every node carries line/col of its first token (or operator) so the binder can point at it.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./lexer.js'));
  else { root.Tabula = root.Tabula || {}; root.Tabula.parser = factory(root.Tabula.lexer); }
})(typeof window !== 'undefined' ? window : globalThis, function (Lexer) {
  'use strict';
  const { tokenize, SqlError } = Lexer;

  const TYPE_MAP = { int: 'int', integer: 'int', bigint: 'int', smallint: 'int', tinyint: 'int', real: 'real', float: 'real', double: 'real', numeric: 'real', decimal: 'real',
    text: 'text', varchar: 'text', char: 'text', string: 'text', boolean: 'bool', bool: 'bool' };

  class Parser {
    constructor(src) { this.src = src; this.toks = tokenize(src); this.i = 0; }
    get tok() { return this.toks[this.i]; }
    peek(k) { return this.toks[Math.min(this.i + (k || 0), this.toks.length - 1)]; }
    next() { const t = this.toks[this.i]; if (t.t !== 'eof') this.i++; return t; }
    isKw(v, k) { const t = this.peek(k); return t.t === 'kw' && t.v === v; }
    isOp(v, k) { const t = this.peek(k); return t.t === 'op' && t.v === v; }
    acceptKw(v) { if (this.isKw(v)) { this.next(); return true; } return false; }
    acceptOp(v) { if (this.isOp(v)) { this.next(); return true; } return false; }
    describe(t) { return t.t === 'eof' ? 'end of input' : `'${t.raw}'`; }
    fail(msg, t) { t = t || this.tok; throw new SqlError(msg, t.line, t.col, 'syntax'); }
    unexpected(expected) { const t = this.tok; this.fail(`syntax error near ${this.describe(t)}` + (expected ? `, expected ${expected}` : ''), t); }
    expectKw(v) { if (!this.acceptKw(v)) this.unexpected(v.toUpperCase()); }
    expectOp(v) { if (!this.acceptOp(v)) this.unexpected(`'${v}'`); }
    /** identifier; many non-reserved-looking keywords are allowed as names after a dot or in column positions */
    ident(what) {
      const t = this.tok;
      if (t.t === 'id') { this.next(); return t.v; }
      if (t.t === 'kw' && SOFT.has(t.v)) { this.next(); return t.v; }
      this.unexpected(what || 'an identifier');
    }
    mk(kind, tok, props) { return Object.assign({ k: kind, line: tok.line, col: tok.col }, props); }

    // ------------------------------------------------------------------ statements
    script() {
      const out = [];
      for (;;) {
        while (this.acceptOp(';'));
        if (this.tok.t === 'eof') break;
        const start = this.tok;
        const s = this.statement(); s.line = start.line; s.col = start.col; s.pos = start.pos;
        if (!this.acceptOp(';') && this.tok.t !== 'eof') this.unexpected("';' or end of statement");
        s.end = this.toks[this.i - 1].end; s.sql = this.src.slice(s.pos, s.end);
        out.push(s);
      }
      return out;
    }
    statement() {
      const t = this.tok;
      if (t.t !== 'kw') this.unexpected('a statement (SELECT, INSERT, UPDATE, DELETE, CREATE, ...)');
      switch (t.v) {
        case 'select': case 'with': case 'values': return this.query();
        case 'insert': return this.insert();
        case 'update': return this.update();
        case 'delete': return this.delete();
        case 'create': return this.create();
        case 'drop': return this.drop();
        case 'alter': return this.alter();
        case 'begin': { this.next(); this.acceptKw('transaction'); this.acceptKw('work'); let iso = null;
          if (this.acceptKw('isolation')) { this.expectKw('level'); iso = this.isolation(); } else if (this.isKw('read') || (this.tok.t === 'id' && (this.tok.v === 'read' || this.tok.v === 'snapshot'))) iso = this.isolation();
          return { k: 'begin', iso }; }
        case 'commit': case 'end': this.next(); this.acceptKw('transaction'); this.acceptKw('work'); return { k: 'commit' };
        case 'rollback': { this.next(); this.acceptKw('transaction'); this.acceptKw('work'); let to = null; if (this.acceptKw('to')) { this.acceptKw('savepoint'); to = this.ident('a savepoint name'); } return { k: 'rollback', to }; }
        case 'savepoint': this.next(); return { k: 'savepoint', name: this.ident('a savepoint name') };
        case 'release': this.next(); this.acceptKw('savepoint'); return { k: 'release', name: this.ident('a savepoint name') };
        case 'explain': { this.next(); const an = this.acceptKw('analyze'); const inner = this.statement(); return { k: 'explain', analyze: an, stmt: inner }; }
        case 'analyze': { this.next(); let table = null; if (this.tok.t === 'id') table = this.next().v; return { k: 'analyze', table }; }
        case 'set': { this.next(); const name = this.ident('a setting name'); if (!this.acceptOp('=') && !this.acceptKw('to')) this.unexpected("'=' or TO"); const v = this.tok; if (v.t === 'eof' || v.t === 'op') this.unexpected('a value'); this.next(); return { k: 'set', name, value: v.t === 'num' ? String(v.v) : String(v.v).toLowerCase(), line: v.line, col: v.col }; }
        case 'vacuum': this.next(); return { k: 'vacuum' };
        case 'checkpoint': this.next(); return { k: 'checkpoint' };
        default: this.unexpected('a statement (SELECT, INSERT, UPDATE, DELETE, CREATE, ...)');
      }
    }
    isolation() {
      const t = this.next();
      if (t.v === 'read') { const w = this.next(); if (w.v !== 'committed') this.fail("expected COMMITTED after READ", w); return 'read committed'; }
      if (t.v === 'snapshot') return 'snapshot';
      this.fail('unknown isolation level (use READ COMMITTED or SNAPSHOT)', t);
    }

    // ------------------------------------------------------------------ queries
    query() {
      const q = { k: 'select', line: this.tok.line, col: this.tok.col, with: null, body: null, orderBy: null, limit: null, offset: null };
      if (this.isKw('with')) q.with = this.withClause();
      q.body = this.setExpr();
      if (this.acceptKw('order')) { this.expectKw('by'); q.orderBy = this.orderList(); }
      if (this.acceptKw('limit')) {
        q.limit = this.expr();
        if (this.acceptKw('offset')) q.offset = this.expr();
        else if (this.acceptOp(',')) { q.offset = q.limit; q.limit = this.expr(); }
      } else if (this.acceptKw('offset')) q.offset = this.expr();
      return q;
    }
    withClause() {
      this.expectKw('with'); const recursive = this.acceptKw('recursive'); const ctes = [];
      do {
        const nameTok = this.tok, name = this.ident('a CTE name'); let cols = null;
        if (this.acceptOp('(')) { cols = []; do cols.push(this.ident('a column name')); while (this.acceptOp(',')); this.expectOp(')'); }
        this.expectKw('as'); this.expectOp('(');
        const query = this.query(); this.expectOp(')');
        ctes.push({ name, cols, query, line: nameTok.line, col: nameTok.col });
      } while (this.acceptOp(','));
      return { recursive, ctes };
    }
    setExpr() {
      let l = this.setOperand();
      for (;;) {
        const t = this.tok;
        if (t.t === 'kw' && (t.v === 'union' || t.v === 'intersect' || t.v === 'except')) {
          this.next(); const all = t.v === 'union' && this.acceptKw('all');
          const r = this.setOperand();
          l = { k: 'setop', op: t.v, all, l, r, line: t.line, col: t.col };
        } else return l;
      }
    }
    setOperand() {
      if (this.isOp('(')) { const t = this.next(); const q = this.query(); this.expectOp(')'); return { k: 'paren', query: q, line: t.line, col: t.col }; }
      if (this.isKw('values')) return this.valuesBody();
      return this.selectCore();
    }
    valuesBody() {
      const t = this.next(); const rows = [];
      do { this.expectOp('('); const row = []; do row.push(this.expr()); while (this.acceptOp(',')); this.expectOp(')'); rows.push(row); } while (this.acceptOp(','));
      return { k: 'values', rows, line: t.line, col: t.col };
    }
    selectCore() {
      const t = this.tok; if (!this.isKw('select')) this.unexpected('SELECT');
      this.next();
      const c = { k: 'core', distinct: false, items: [], from: null, where: null, groupBy: null, having: null, line: t.line, col: t.col };
      if (this.acceptKw('distinct')) c.distinct = true; else this.acceptKw('all');
      do c.items.push(this.selectItem()); while (this.acceptOp(','));
      if (this.acceptKw('from')) c.from = this.fromClause();
      if (this.acceptKw('where')) c.where = this.expr();
      if (this.acceptKw('group')) { this.expectKw('by'); c.groupBy = []; do c.groupBy.push(this.expr()); while (this.acceptOp(',')); }
      if (this.acceptKw('having')) c.having = this.expr();
      return c;
    }
    selectItem() {
      const t = this.tok;
      if (this.isOp('*')) { this.next(); return { star: true, table: null, line: t.line, col: t.col }; }
      if ((t.t === 'id') && this.isOp('.', 1) && this.isOp('*', 2)) { this.next(); this.next(); this.next(); return { star: true, table: t.v, line: t.line, col: t.col }; }
      const e = this.expr(); let alias = null;
      if (this.acceptKw('as')) alias = this.aliasName();
      else if (this.tok.t === 'id') alias = this.next().v;
      return { expr: e, alias, line: t.line, col: t.col, text: this.src.slice(t.pos, this.toks[this.i - 1].end) };
    }
    aliasName() { const t = this.tok; if (t.t === 'str') { this.next(); return t.v; } return this.ident('an alias'); }
    fromClause() {
      let l = this.tableRef();
      for (;;) {
        const t = this.tok; let type = null;
        if (this.acceptOp(',')) type = 'cross';
        else if (this.acceptKw('cross')) { this.expectKw('join'); type = 'cross'; }
        else if (this.acceptKw('inner')) { this.expectKw('join'); type = 'inner'; }
        else if (this.acceptKw('left')) { this.acceptKw('outer'); this.expectKw('join'); type = 'left'; }
        else if (this.acceptKw('right')) { this.acceptKw('outer'); this.expectKw('join'); type = 'right'; }
        else if (this.acceptKw('join')) type = 'inner';
        else return l;
        const r = this.tableRef(); let on = null, using = null;
        if (type !== 'cross') {
          if (this.acceptKw('on')) on = this.expr();
          else if (this.acceptKw('using')) { this.expectOp('('); using = []; do using.push(this.ident('a column name')); while (this.acceptOp(',')); this.expectOp(')'); }
          else this.unexpected(`ON or USING after ${type.toUpperCase()} JOIN`);
        }
        l = { k: 'join', type, l, r, on, using, line: t.line, col: t.col };
      }
    }
    tableRef() {
      const t = this.tok;
      if (this.isOp('(')) {
        this.next();
        if (this.isKw('select') || this.isKw('with') || this.isKw('values')) {
          const q = this.query(); this.expectOp(')');
          let alias = null; if (this.acceptKw('as')) alias = this.ident('an alias'); else if (this.tok.t === 'id') alias = this.next().v;
          if (!alias) this.fail('a subquery in FROM needs an alias', this.tok);
          return { k: 'subq', query: q, alias, line: t.line, col: t.col };
        }
        const inner = this.fromClause(); this.expectOp(')'); return inner;
      }
      const name = this.ident('a table name'); let alias = null;
      if (this.acceptKw('as')) alias = this.ident('an alias'); else if (this.tok.t === 'id') alias = this.next().v;
      return { k: 'table', name, alias, line: t.line, col: t.col };
    }
    orderList() {
      const out = [];
      do {
        const t = this.tok, e = this.expr(); let desc = false, nulls = null;
        if (this.acceptKw('desc')) desc = true; else this.acceptKw('asc');
        if (this.acceptKw('nulls')) { if (this.acceptKw('first')) nulls = 'first'; else if (this.acceptKw('last')) nulls = 'last'; else this.unexpected('FIRST or LAST'); }
        out.push({ e, desc, nulls, line: t.line, col: t.col });
      } while (this.acceptOp(','));
      return out;
    }

    // ------------------------------------------------------------------ DML
    insert() {
      const t = this.next(); this.expectKw('into'); const table = this.ident('a table name'); let cols = null;
      if (this.isOp('(') && !(this.isKw('select', 1) || this.isKw('with', 1))) { this.next(); cols = []; do cols.push(this.ident('a column name')); while (this.acceptOp(',')); this.expectOp(')'); }
      let source;
      if (this.isKw('default') && this.isKw('values', 1)) { this.next(); this.next(); source = { k: 'defaults' }; }
      else if (this.isKw('values')) { source = this.valuesBody(); if (this.isKw('union')) this.unexpected('end of VALUES'); }
      else if (this.isKw('select') || this.isKw('with') || this.isOp('(')) source = this.query();
      else this.unexpected('VALUES or SELECT');
      return { k: 'insert', table, cols, source, line: t.line, col: t.col };
    }
    update() {
      const t = this.next(); const table = this.ident('a table name'); let alias = null; if (this.tok.t === 'id') alias = this.next().v;
      this.expectKw('set'); const sets = [];
      do { const ct = this.tok, col = this.ident('a column name'); this.expectOp('='); sets.push({ col, e: this.expr(), line: ct.line, col2: ct.col }); } while (this.acceptOp(','));
      const where = this.acceptKw('where') ? this.expr() : null;
      return { k: 'update', table, alias, sets, where, line: t.line, col: t.col };
    }
    delete() {
      const t = this.next(); this.expectKw('from'); const table = this.ident('a table name'); let alias = null; if (this.tok.t === 'id') alias = this.next().v;
      const where = this.acceptKw('where') ? this.expr() : null;
      return { k: 'delete', table, alias, where, line: t.line, col: t.col };
    }

    // ------------------------------------------------------------------ DDL
    create() {
      const t = this.next();
      if (this.acceptKw('table')) return this.createTable(t);
      let unique = false; if (this.acceptKw('unique')) unique = true;
      if (this.acceptKw('index')) {
        const ine = this.ifNotExists(); const name = this.ident('an index name'); this.expectKw('on'); const table = this.ident('a table name');
        this.expectOp('('); const cols = [];
        do { const ct = this.tok; const col = this.ident('a column name'); let desc = false; if (this.acceptKw('desc')) desc = true; else this.acceptKw('asc'); cols.push({ col, desc, line: ct.line, c: ct.col }); } while (this.acceptOp(','));
        this.expectOp(')');
        return { k: 'create_index', name, table, cols, unique, ifNotExists: ine, line: t.line, col: t.col };
      }
      this.unexpected('TABLE or INDEX');
    }
    ifNotExists() { if (this.isKw('if') && this.isKw('not', 1)) { this.next(); this.next(); this.expectKw('exists'); return true; } return false; }
    ifExists() { if (this.isKw('if') && this.isKw('exists', 1)) { this.next(); this.next(); return true; } return false; }
    createTable(t) {
      const ine = this.ifNotExists(); const name = this.ident('a table name'); this.expectOp('(');
      const cols = [], cons = [];
      do {
        if (this.isKw('primary') || this.isKw('unique') || this.isKw('check') || this.isKw('foreign') || this.isKw('constraint')) cons.push(this.tableConstraint());
        else cols.push(this.columnDef());
      } while (this.acceptOp(','));
      this.expectOp(')');
      return { k: 'create_table', name, cols, constraints: cons, ifNotExists: ine, line: t.line, col: t.col };
    }
    typeName() {
      const t = this.tok;
      if (t.t !== 'id' && !(t.t === 'kw' && SOFT.has(t.v))) this.unexpected('a column type (INTEGER, REAL, TEXT, BOOLEAN)');
      this.next(); const ty = TYPE_MAP[t.v];
      if (!ty) this.fail(`unknown column type '${t.raw}' (use INTEGER, REAL, TEXT or BOOLEAN)`, t);
      if (this.acceptOp('(')) { while (!this.isOp(')') && this.tok.t !== 'eof') this.next(); this.expectOp(')'); }
      return ty;
    }
    columnDef() {
      const t = this.tok, name = this.ident('a column name');
      const c = { name, type: null, notNull: false, pk: false, unique: false, def: null, check: null, ref: null, line: t.line, col: t.col };
      if (this.tok.t === 'id' || (this.tok.t === 'kw' && SOFT.has(this.tok.v))) c.type = this.typeName();
      for (;;) {
        if (this.acceptKw('constraint')) this.ident('a constraint name');
        if (this.acceptKw('primary')) { this.expectKw('key'); c.pk = true; this.acceptKw('asc'); }
        else if (this.isKw('not') && this.isKw('null', 1)) { this.next(); this.next(); c.notNull = true; }
        else if (this.acceptKw('null')) { /* explicitly nullable */ }
        else if (this.acceptKw('unique')) c.unique = true;
        else if (this.acceptKw('default')) { c.def = this.unaryOnly(); }
        else if (this.acceptKw('check')) { this.expectOp('('); const s = this.tok.pos; c.check = this.expr(); c.checkText = this.src.slice(s, this.toks[this.i - 1].end); this.expectOp(')'); }
        else if (this.acceptKw('references')) c.ref = this.refTail();
        else break;
      }
      if (!c.type) this.fail(`column '${name}' needs a type (INTEGER, REAL, TEXT or BOOLEAN)`, t);
      return c;
    }
    unaryOnly() { if (this.acceptOp('(')) { const e = this.expr(); this.expectOp(')'); return e; } return this.unary(); }
    refTail() {
      const table = this.ident('a table name'); let cols = null;
      if (this.acceptOp('(')) { cols = []; do cols.push(this.ident('a column name')); while (this.acceptOp(',')); this.expectOp(')'); }
      let onDelete = 'restrict';
      while (this.acceptKw('on')) {
        const w = this.next(); if (w.v !== 'delete' && w.v !== 'update') this.fail('expected DELETE or UPDATE after ON', w);
        let act;
        if (this.acceptKw('cascade')) act = 'cascade'; else if (this.acceptKw('restrict')) act = 'restrict';
        else if (this.acceptKw('no')) { this.expectKw('action'); act = 'restrict'; } else if (this.acceptKw('set')) { if (this.acceptKw('null')) act = 'setnull'; else this.unexpected('NULL'); }
        else this.unexpected('CASCADE, RESTRICT, NO ACTION or SET NULL');
        if (w.v === 'delete') onDelete = act;
      }
      return { table, cols, onDelete };
    }
    tableConstraint() {
      const t = this.tok;
      if (this.acceptKw('constraint')) this.ident('a constraint name');
      const colList = () => { this.expectOp('('); const cols = []; do cols.push(this.ident('a column name')); while (this.acceptOp(',')); this.expectOp(')'); return cols; };
      if (this.acceptKw('primary')) { this.expectKw('key'); return { k: 'pk', cols: colList(), line: t.line, col: t.col }; }
      if (this.acceptKw('unique')) return { k: 'unique', cols: colList(), line: t.line, col: t.col };
      if (this.acceptKw('check')) { this.expectOp('('); const s = this.tok.pos; const e = this.expr(); const text = this.src.slice(s, this.toks[this.i - 1].end); this.expectOp(')'); return { k: 'check', e, text, line: t.line, col: t.col }; }
      if (this.acceptKw('foreign')) { this.expectKw('key'); const cols = colList(); this.expectKw('references'); return { k: 'fk', cols, ref: this.refTail(), line: t.line, col: t.col }; }
      this.unexpected('a table constraint');
    }
    drop() {
      const t = this.next();
      if (this.acceptKw('table')) { const ie = this.ifExists(); return { k: 'drop_table', name: this.ident('a table name'), ifExists: ie, line: t.line, col: t.col }; }
      if (this.acceptKw('index')) { const ie = this.ifExists(); return { k: 'drop_index', name: this.ident('an index name'), ifExists: ie, line: t.line, col: t.col }; }
      this.unexpected('TABLE or INDEX');
    }
    alter() {
      const t = this.next(); this.expectKw('table'); const table = this.ident('a table name'); this.expectKw('add'); this.acceptKw('column');
      return { k: 'alter_add', table, col: this.columnDef(), line: t.line, col: t.col };
    }

    // ------------------------------------------------------------------ expressions
    expr() { return this.or(); }
    or() { let l = this.and(); while (this.isKw('or')) { const t = this.next(); l = this.mk('bin', t, { op: 'or', l, r: this.and() }); } return l; }
    and() { let l = this.not(); while (this.isKw('and')) { const t = this.next(); l = this.mk('bin', t, { op: 'and', l, r: this.not() }); } return l; }
    not() { if (this.isKw('not') && !this.isKw('exists', 1)) { const t = this.next(); return this.mk('un', t, { op: 'not', e: this.not() }); } return this.equality(); }
    equality() {
      let l = this.comparison();
      for (;;) {
        const t = this.tok;
        if (t.t === 'op' && (t.v === '=' || t.v === '<>')) { this.next(); l = this.mk('bin', t, { op: t.v, l, r: this.comparison() }); continue; }
        if (t.t === 'kw' && t.v === 'is') {
          this.next(); const neg = this.acceptKw('not');
          if (this.isKw('null')) { this.next(); l = this.mk('isnull', t, { e: l, neg }); continue; }
          if (this.acceptKw('distinct')) { this.expectKw('from'); l = this.mk('is', t, { l, r: this.comparison(), neg: !neg }); continue; }
          if (this.isKw('true') || this.isKw('false')) { const b = this.next(); l = this.mk('istrue', t, { e: l, val: b.v === 'true', neg }); continue; }
          l = this.mk('is', t, { l, r: this.comparison(), neg }); continue;
        }
        let neg = false, save = this.i;
        if (this.isKw('not') && (this.isKw('in', 1) || this.isKw('like', 1) || this.isKw('between', 1) || this.isKw('glob', 1))) { this.next(); neg = true; }
        const u = this.tok;
        if (u.t === 'kw' && u.v === 'in') {
          this.next(); this.expectOp('(');
          if (this.isKw('select') || this.isKw('with') || this.isKw('values')) { const q = this.query(); this.expectOp(')'); l = this.mk('in', u, { e: l, query: q, neg }); }
          else { const list = []; if (!this.isOp(')')) do list.push(this.expr()); while (this.acceptOp(',')); this.expectOp(')'); l = this.mk('in', u, { e: l, list, neg }); }
          continue;
        }
        if (u.t === 'kw' && (u.v === 'like' || u.v === 'glob')) { this.next(); const pat = this.comparison(); let esc = null; if (this.acceptKw('escape')) esc = this.comparison(); l = this.mk('like', u, { e: l, pat, esc, neg, glob: u.v === 'glob' }); continue; }
        if (u.t === 'kw' && u.v === 'between') { this.next(); const lo = this.comparison(); this.expectKw('and'); const hi = this.comparison(); l = this.mk('between', u, { e: l, lo, hi, neg }); continue; }
        this.i = save; return l;
      }
    }
    comparison() { let l = this.additive(); while (this.tok.t === 'op' && (this.tok.v === '<' || this.tok.v === '<=' || this.tok.v === '>' || this.tok.v === '>=')) { const t = this.next(); l = this.mk('bin', t, { op: t.v, l, r: this.additive() }); } return l; }
    additive() { let l = this.mult(); while (this.tok.t === 'op' && (this.tok.v === '+' || this.tok.v === '-')) { const t = this.next(); l = this.mk('bin', t, { op: t.v, l, r: this.mult() }); } return l; }
    mult() { let l = this.concat(); while (this.tok.t === 'op' && (this.tok.v === '*' || this.tok.v === '/' || this.tok.v === '%')) { const t = this.next(); l = this.mk('bin', t, { op: t.v, l, r: this.concat() }); } return l; }
    concat() { let l = this.unary(); while (this.isOp('||')) { const t = this.next(); l = this.mk('bin', t, { op: '||', l, r: this.unary() }); } return l; }
    unary() {
      const t = this.tok;
      if (t.t === 'op' && (t.v === '-' || t.v === '+')) { this.next(); const e = this.unary(); if (t.v === '+') return e; if (e.k === 'num') return Object.assign({}, e, { v: -e.v, line: t.line, col: t.col }); return this.mk('un', t, { op: 'neg', e }); }
      return this.primary();
    }
    primary() {
      const t = this.tok;
      switch (t.t) {
        case 'num': this.next(); return this.mk('num', t, { v: t.v, isInt: t.isInt });
        case 'str': this.next(); return this.mk('str', t, { v: t.v });
        case 'op':
          if (t.v === '(') {
            this.next();
            if (this.isKw('select') || this.isKw('with') || this.isKw('values')) { const q = this.query(); this.expectOp(')'); return this.mk('subq', t, { query: q }); }
            const e = this.expr(); this.expectOp(')'); return e;
          }
          break;
        case 'kw':
          switch (t.v) {
            case 'null': this.next(); return this.mk('null', t, {});
            case 'true': case 'false': this.next(); return this.mk('bool', t, { v: t.v === 'true' });
            case 'exists': { this.next(); this.expectOp('('); const q = this.query(); this.expectOp(')'); return this.mk('exists', t, { query: q, neg: false }); }
            case 'not': if (this.isKw('exists', 1)) { this.next(); this.next(); this.expectOp('('); const q = this.query(); this.expectOp(')'); return this.mk('exists', t, { query: q, neg: true }); } break;
            case 'case': return this.caseExpr();
            case 'cast': { this.next(); this.expectOp('('); const e = this.expr(); this.expectKw('as'); const type = this.typeName(); this.expectOp(')'); return this.mk('cast', t, { e, type }); }
            default:
              if (SOFT.has(t.v) && this.isOp('(', 1)) return this.funcCall();
              if (SOFT.has(t.v)) { this.next(); return this.colRef(t); }
          }
          break;
        case 'id':
          if (this.isOp('(', 1)) return this.funcCall();
          this.next(); return this.colRef(t);
      }
      this.unexpected('an expression');
    }
    colRef(t) {
      if (this.isOp('.') && (this.peek(1).t === 'id' || (this.peek(1).t === 'kw' && SOFT.has(this.peek(1).v)))) { this.next(); const c = this.next(); return this.mk('col', t, { table: t.v, name: c.v }); }
      return this.mk('col', t, { table: null, name: t.v });
    }
    funcCall() {
      const t = this.next(); this.expectOp('('); const f = this.mk('fn', t, { name: t.v, args: [], distinct: false, star: false, over: null });
      if (this.acceptOp('*')) f.star = true;
      else if (!this.isOp(')')) { if (this.acceptKw('distinct')) f.distinct = true; do f.args.push(this.expr()); while (this.acceptOp(',')); }
      this.expectOp(')');
      if (this.acceptKw('over')) f.over = this.windowSpec();
      return f;
    }
    windowSpec() {
      this.expectOp('('); const w = { partition: [], order: [], frame: null };
      if (this.acceptKw('partition')) { this.expectKw('by'); do w.partition.push(this.expr()); while (this.acceptOp(',')); }
      if (this.acceptKw('order')) { this.expectKw('by'); w.order = this.orderList(); }
      if (this.isKw('rows') || this.isKw('range')) {
        const unit = this.next().v; let a, b;
        if (this.acceptKw('between')) { a = this.frameBound(); this.expectKw('and'); b = this.frameBound(); } else { a = this.frameBound(); b = { t: 'current' }; }
        w.frame = { unit, a, b };
      }
      this.expectOp(')'); return w;
    }
    frameBound() {
      if (this.acceptKw('unbounded')) { if (this.acceptKw('preceding')) return { t: 'unbounded_pre' }; this.expectKw('following'); return { t: 'unbounded_fol' }; }
      if (this.acceptKw('current')) { this.expectKw('row'); return { t: 'current' }; }
      const t = this.tok; if (t.t !== 'num' || !t.isInt) this.unexpected('UNBOUNDED, CURRENT ROW or an integer');
      this.next(); if (this.acceptKw('preceding')) return { t: 'pre', n: t.v }; this.expectKw('following'); return { t: 'fol', n: t.v };
    }
    caseExpr() {
      const t = this.next(); const c = this.mk('case', t, { operand: null, whens: [], else: null });
      if (!this.isKw('when')) c.operand = this.expr();
      while (this.acceptKw('when')) { const w = this.expr(); this.expectKw('then'); c.whens.push({ w, t: this.expr() }); }
      if (!c.whens.length) this.unexpected('WHEN');
      if (this.acceptKw('else')) c.else = this.expr();
      this.expectKw('end'); return c;
    }
  }
  // keywords that may still be used as ordinary names (columns, functions, aliases)
  const SOFT = new Set(['first', 'last', 'action', 'no', 'key', 'row', 'rows', 'range', 'level', 'work', 'column', 'index', 'recursive', 'cascade', 'restrict', 'isolation', 'if', 'preceding', 'following', 'unbounded', 'current', 'end', 'add', 'to', 'values', 'replace', 'default', 'table']);
  SOFT.delete('end'); SOFT.delete('values'); SOFT.delete('default'); SOFT.delete('table'); SOFT.delete('if');

  function parseScript(sql) { return new Parser(sql).script(); }
  function parse(sql) {
    const s = parseScript(sql);
    if (s.length !== 1) throw new SqlError(s.length ? 'expected a single statement' : 'empty statement', 1, 1, 'syntax');
    return s[0];
  }
  function parseExpr(sql) { const p = new Parser(sql); const e = p.expr(); if (p.tok.t !== 'eof') p.unexpected('end of expression'); return e; }

  return { parse, parseScript, parseExpr, TYPE_MAP, SOFT };
});
