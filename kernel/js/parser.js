/* KERNEL - parser.js : recursive-descent statement parser with a Pratt (precedence-climbing) expression parser. Produces a plain-object AST.
 *
 * Every node carries {type, line, col}. Binary/logical/assignment nodes point at their operator token, so runtime errors underline the operator.
 * Errors are {message, line, col, len, kind:'syntax'}; the parser recovers at statement boundaries so several mistakes can be reported at once.
 * Nesting is capped (MAX_NEST for recursion, MAX_HEIGHT for tree height) so a pathological program yields a clean error instead of a JS stack overflow.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./lexer.js'));
  else { root.Kernel = root.Kernel || {}; root.Kernel.parser = factory(root.Kernel.lexer); }
})(typeof window !== 'undefined' ? window : globalThis, function (lexer) {
  'use strict';

  const MAX_NEST = 200, MAX_HEIGHT = 1000, MAX_ERRORS = 25;
  const BIN = { '??': 1, '||': 2, '&&': 3, '==': 4, '!=': 4, '<': 5, '>': 5, '<=': 5, '>=': 5, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7, '**': 8 };
  const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=']);
  const LOGICAL = new Set(['&&', '||', '??']);

  class ParseError extends Error {
    constructor(message, line, col, len) { super(message); this.line = line; this.col = col; this.len = len || 1; }
  }

  class Parser {
    constructor(src, tokens, errors, base) {
      this.src = src; this.toks = tokens; this.p = 0; this.errors = errors; this.nest = 0; this.base = base || null;
    }

    // ---------- token helpers ----------
    get tok() { return this.toks[this.p]; }
    peekAt(n) { return this.toks[Math.min(this.p + n, this.toks.length - 1)]; }
    is(t, v) { const k = this.toks[this.p]; return k.t === t && (v === undefined || k.v === v); }
    isOp(v) { const k = this.toks[this.p]; return k.t === 'op' && k.v === v; }
    isKw(v) { const k = this.toks[this.p]; return k.t === 'kw' && k.v === v; }
    next() { const k = this.toks[this.p]; if (k.t !== 'eof') this.p++; return k; }
    eatOp(v) { if (this.isOp(v)) { this.next(); return true; } return false; }
    eatKw(v) { if (this.isKw(v)) { this.next(); return true; } return false; }
    describe(k) { return k.t === 'eof' ? 'end of file' : k.t === 'str' ? 'a string' : k.t === 'num' ? 'the number ' + k.v : k.t === 'tpl' ? 'a template string' : "'" + k.v + "'"; }
    fail(tok, message, len) { throw new ParseError(message, tok.line, tok.col, len == null ? Math.max(1, tok.end - tok.pos) : len); }
    /** Error positioned just after the previous token when the next one starts a new line (typical for a forgotten ; or ) ), else at the next token. */
    failExpected(what, ctx) {
      const k = this.tok, prev = this.toks[this.p - 1];
      const msg = 'Expected ' + what + (ctx ? ' ' + ctx : '') + ', found ' + this.describe(k);
      if (prev && (k.nl || k.t === 'eof')) throw new ParseError(msg, prev.line + this.newlinesIn(prev), prev.col + (prev.end - prev.pos), 1);
      this.fail(k, msg);
    }
    newlinesIn(tok) { let n = 0; for (let i = tok.pos; i < tok.end; i++) if (this.src.charCodeAt(i) === 10) n++; return n; }
    expectOp(v, ctx) { if (this.isOp(v)) return this.next(); this.failExpected("'" + v + "'", ctx); }
    expectId(ctx) { if (this.is('id')) return this.next(); const k = this.tok; if (k.t === 'kw') this.fail(k, "'" + k.v + "' is a reserved word and cannot be used as a name"); this.failExpected('a name', ctx); }
    endStatement(ctx) {
      if (this.eatOp(';')) return;
      const k = this.tok;
      if (k.nl || k.t === 'eof' || (k.t === 'op' && k.v === '}')) return;
      this.failExpected("';'", ctx);
    }
    enter() { if (++this.nest > MAX_NEST) this.fail(this.tok, 'Code is nested too deeply (limit ' + MAX_NEST + ' levels)'); }
    leave() { this.nest--; }

    /** Build a node; tracks tree height so later recursive passes stay within the JS stack. */
    mk(type, at, props) {
      const n = { type, line: at.line, col: at.col };
      let h = 0;
      for (const k in props) {
        const v = props[k]; n[k] = v;
        if (v && typeof v === 'object') {
          if (typeof v.h === 'number') { if (v.h > h) h = v.h; }
          else if (Array.isArray(v)) for (let i = 0; i < v.length; i++) { const e = v[i]; if (e && typeof e.h === 'number' && e.h > h) h = e.h; else if (e && e.value && e.value.h > h) h = e.value.h; }
        }
      }
      n.h = h + 1;
      if (n.h > MAX_HEIGHT) throw new ParseError('Expression or block is nested too deeply (limit ' + MAX_HEIGHT + ')', at.line, at.col, 1);
      return n;
    }

    // ---------- program / statements ----------
    parseProgram() {
      const body = [];
      while (!this.is('eof')) this.statementInto(body);
      return this.mk('Program', { line: 1, col: 1 }, { body });
    }
    /** Parse one statement into list, recovering from errors by skipping to the next statement. */
    statementInto(list) {
      const start = this.p, savedNest = this.nest;
      try {
        const s = this.statement();
        if (Array.isArray(s)) for (const x of s) list.push(x); else list.push(s);
      } catch (e) {
        if (!(e instanceof ParseError)) { if (e instanceof RangeError) e = new ParseError('Code is nested too deeply', this.tok.line, this.tok.col, 1); else throw e; }
        this.errors.push({ message: e.message, line: e.line, col: e.col, len: e.len, kind: 'syntax' });
        this.nest = savedNest;
        if (this.errors.length >= MAX_ERRORS) { this.p = this.toks.length - 1; return; }
        this.synchronize(start);
      }
    }
    synchronize(start) {
      if (this.p === start) this.next();
      while (!this.is('eof')) {
        const prev = this.toks[this.p - 1];
        if (prev && prev.t === 'op' && (prev.v === ';' || prev.v === '}')) return;
        const k = this.tok;
        if (k.t === 'kw' && ['let', 'const', 'function', 'return', 'if', 'for', 'while', 'class', 'try', 'throw', 'break', 'continue'].includes(k.v)) return;
        if (k.t === 'op' && k.v === '}') return;
        this.next();
      }
    }

    block() {
      const open = this.expectOp('{', 'to start a block');
      this.enter();
      const body = [];
      while (!this.isOp('}') && !this.is('eof')) this.statementInto(body);
      if (!this.isOp('}')) this.fail(open, "Missing '}' to close the block opened here", 1);
      this.next(); this.leave();
      return this.mk('Block', open, { body });
    }
    /** A loop/if body: always a Block node, so scoping is uniform. */
    bodyBlock() {
      if (this.isOp('{')) return this.block();
      const at = this.tok; this.enter();
      const body = []; const s = this.statement();
      if (Array.isArray(s)) body.push(...s); else body.push(s);
      this.leave();
      return this.mk('Block', at, { body });
    }

    statement() {
      this.enter();
      try { return this.statementInner(); } finally { this.leave(); }
    }
    statementInner() {
      const k = this.tok;
      if (k.t === 'op') {
        if (k.v === '{') return this.block();
        if (k.v === ';') { this.next(); return this.mk('Empty', k, {}); }
      }
      if (k.t === 'kw') {
        switch (k.v) {
          case 'let': case 'const': return this.declaration();
          case 'function': if (this.peekAt(1).t === 'id') return this.funcDecl(); break;
          case 'class': return this.classDecl();
          case 'return': return this.returnStmt();
          case 'if': return this.ifStmt();
          case 'while': return this.whileStmt();
          case 'for': return this.forStmt();
          case 'break': case 'continue': {
            this.next(); this.endStatement("after '" + k.v + "'");
            return this.mk(k.v === 'break' ? 'Break' : 'Continue', k, {});
          }
          case 'try': return this.tryStmt();
          case 'throw': {
            this.next(); if (this.tok.nl) this.fail(this.tok, "Expected a value after 'throw'");
            const value = this.expression(); this.endStatement('after throw');
            return this.mk('Throw', k, { value });
          }
          default:
        }
      }
      const expr = this.expression();
      this.endStatement('after expression');
      return this.mk('ExprStmt', k, { expr });
    }

    declaration(noSemi) {
      const kw = this.next(), isConst = kw.v === 'const', out = [];
      do {
        const nameTok = this.expectId('after ' + kw.v);
        let init = null;
        if (this.eatOp('=')) init = this.expression();
        else if (isConst) this.fail(nameTok, "Missing initializer in const declaration '" + nameTok.v + "'", nameTok.v.length);
        out.push(this.mk('Let', nameTok, { name: nameTok.v, init, isConst, len: nameTok.v.length }));
      } while (this.eatOp(','));
      if (!noSemi) this.endStatement('after declaration');
      return out;
    }

    params() {
      this.expectOp('(', 'before parameters');
      const names = [];
      while (!this.isOp(')')) {
        const t = this.expectId('as a parameter name');
        names.push({ name: t.v, line: t.line, col: t.col });
        if (!this.eatOp(',')) break;
      }
      this.expectOp(')', 'after parameters');
      return names;
    }
    funcBody() {
      if (!this.isOp('{')) this.failExpected("'{'", 'before the function body');
      return this.block();
    }
    funcDecl() {
      const kw = this.next(), nameTok = this.expectId('after function');
      const params = this.params(), body = this.funcBody();
      const fn = this.mk('Func', kw, { name: nameTok.v, params, body, arrow: false, method: false });
      return this.mk('FuncDecl', nameTok, { name: nameTok.v, fn, len: nameTok.v.length });
    }
    classDecl() {
      const kw = this.next(), nameTok = this.expectId('after class');
      let sup = null;
      if (this.eatKw('extends')) sup = this.postfix();
      this.expectOp('{', 'to start the class body');
      this.enter();
      const methods = [];
      while (!this.isOp('}') && !this.is('eof')) {
        if (this.eatOp(';')) continue;
        const nt = this.tok;
        if (nt.t !== 'id' && nt.t !== 'kw' && nt.t !== 'str') this.fail(nt, 'Expected a method name inside the class body, found ' + this.describe(nt));
        this.next();
        if (!this.isOp('(')) this.fail(this.tok, 'Classes contain only methods: expected \'(\' after ' + this.describe(nt) + ' (fields belong in the constructor)');
        const params = this.params(), body = this.funcBody();
        methods.push(this.mk('Func', nt, { name: String(nt.v), params, body, arrow: false, method: true }));
      }
      if (!this.isOp('}')) this.fail(kw, "Missing '}' to close the class", 5);
      this.next(); this.leave();
      return this.mk('ClassDecl', nameTok, { name: nameTok.v, sup, methods, len: nameTok.v.length });
    }
    returnStmt() {
      const kw = this.next(); let value = null;
      if (!this.tok.nl && !this.isOp(';') && !this.isOp('}') && !this.is('eof')) value = this.expression();
      this.endStatement('after return');
      return this.mk('Return', kw, { value });
    }
    ifStmt() {
      const kw = this.next();
      this.expectOp('(', "after 'if'");
      const test = this.expression();
      this.expectOp(')', 'after the condition');
      const then = this.bodyBlock();
      let alt = null;
      if (this.eatKw('else')) alt = this.isKw('if') ? this.ifStmt() : this.bodyBlock();
      return this.mk('If', kw, { test, then, alt });
    }
    whileStmt() {
      const kw = this.next();
      this.expectOp('(', "after 'while'");
      const test = this.expression();
      this.expectOp(')', 'after the condition');
      return this.mk('While', kw, { test, body: this.bodyBlock() });
    }
    forStmt() {
      const kw = this.next();
      this.expectOp('(', "after 'for'");
      if ((this.isKw('let') || this.isKw('const')) && this.peekAt(1).t === 'id' && this.peekAt(2).t === 'kw' && (this.peekAt(2).v === 'of' || this.peekAt(2).v === 'in')) {
        const decl = this.next(), nameTok = this.next(), which = this.next();
        const iter = this.expression();
        this.expectOp(')', 'after the loop header');
        return this.mk(which.v === 'of' ? 'ForOf' : 'ForIn', kw, { name: nameTok.v, isConst: decl.v === 'const', nameLine: nameTok.line, nameCol: nameTok.col, iter, body: this.bodyBlock() });
      }
      let init = null;
      if (this.isOp(';')) this.next();
      else if (this.isKw('let') || this.isKw('const')) { init = this.declaration(true); this.expectOp(';', 'after the loop initializer'); }
      else { const at = this.tok, e = this.expression(); init = [this.mk('ExprStmt', at, { expr: e })]; this.expectOp(';', 'after the loop initializer'); }
      const test = this.isOp(';') ? null : this.expression();
      this.expectOp(';', 'after the loop condition');
      const update = this.isOp(')') ? null : this.expression();
      this.expectOp(')', 'after the loop header');
      return this.mk('For', kw, { init: init || [], test, update, body: this.bodyBlock() });
    }
    tryStmt() {
      const kw = this.next(), block = this.block();
      if (!this.isKw('catch')) {
        if (this.is('id', 'finally')) this.fail(this.tok, "Kern has no 'finally'; put the cleanup after the catch block");
        this.failExpected("'catch'", 'after the try block');
      }
      this.next();
      let param = null;
      if (this.eatOp('(')) { const t = this.expectId('as the error variable'); param = { name: t.v, line: t.line, col: t.col }; this.expectOp(')', 'after the error variable'); }
      return this.mk('Try', kw, { block, param, handler: this.block() });
    }

    // ---------- expressions ----------
    expression() { this.enter(); try { return this.assignment(); } finally { this.leave(); } }

    assignment() {
      const left = this.ternary();
      const k = this.tok;
      if (k.t === 'op' && ASSIGN.has(k.v)) {
        if (left.type !== 'Id' && left.type !== 'Member' && left.type !== 'Index') throw new ParseError('Invalid assignment target: the left side must be a variable, property or index', left.line, left.col, 1);
        this.next();
        const value = this.expression();
        return this.mk('Assign', k, { op: k.v, target: left, value });
      }
      return left;
    }
    ternary() {
      const test = this.binary(1);
      if (this.isOp('?')) {
        const q = this.next(), a = this.expression();
        this.expectOp(':', "in the '?' conditional");
        const b = this.expression();
        return this.mk('Cond', q, { test, a, b });
      }
      return test;
    }
    binary(minPrec) {
      let left = this.unary();
      for (;;) {
        const k = this.tok;
        const prec = k.t === 'op' ? BIN[k.v] : undefined;
        if (prec === undefined || prec < minPrec) return left;
        this.next();
        this.enter(); const right = k.v === '**' ? this.binary(prec) : this.binary(prec + 1); this.leave();
        left = this.mk(LOGICAL.has(k.v) ? 'Logical' : 'Binary', k, { op: k.v, l: left, r: right });
      }
    }
    unary() {
      const k = this.tok;
      if (k.t === 'op' && (k.v === '!' || k.v === '-' || k.v === '+')) {
        this.next(); this.enter(); const arg = this.unary(); this.leave();
        return this.mk('Unary', k, { op: k.v, arg });
      }
      if (k.t === 'kw' && k.v === 'typeof') { this.next(); this.enter(); const arg = this.unary(); this.leave(); return this.mk('Unary', k, { op: 'typeof', arg }); }
      if (k.t === 'op' && (k.v === '++' || k.v === '--')) {
        this.next(); this.enter(); const target = this.unary(); this.leave();
        if (target.type !== 'Id' && target.type !== 'Member' && target.type !== 'Index') throw new ParseError("Invalid target for '" + k.v + "'", target.line, target.col, 1);
        return this.mk('Update', k, { op: k.v, prefix: true, target });
      }
      return this.postfix();
    }
    postfix() {
      let e = this.primary();
      for (;;) {
        const k = this.tok;
        if (k.t !== 'op') break;
        if (k.v === '(') {
          this.next();
          const args = this.args();
          e = this.mk('Call', e, { callee: e, args, line: e.line, col: e.col });
        } else if (k.v === '.') {
          this.next();
          const nt = this.tok;
          if (nt.t !== 'id' && nt.t !== 'kw') this.failExpected('a property name', "after '.'");
          this.next();
          e = this.mk('Member', nt, { obj: e, prop: nt.v });
        } else if (k.v === '[') {
          this.next();
          const index = this.expression();
          this.expectOp(']', 'after the index');
          e = this.mk('Index', k, { obj: e, index });
        } else if ((k.v === '++' || k.v === '--') && !k.nl) {
          if (e.type !== 'Id' && e.type !== 'Member' && e.type !== 'Index') throw new ParseError("Invalid target for '" + k.v + "'", e.line, e.col, 1);
          this.next();
          e = this.mk('Update', k, { op: k.v, prefix: false, target: e });
        } else break;
      }
      return e;
    }
    args() {
      const list = [];
      while (!this.isOp(')')) {
        list.push(this.expression());
        if (!this.eatOp(',')) break;
      }
      this.expectOp(')', 'after the arguments');
      return list;
    }
    /** Is the token run at p an arrow-function parameter list `(a, b) =>` ? */
    arrowAhead() {
      let i = this.p + 1; const t = this.toks;
      if (t[i].t === 'op' && t[i].v === ')') return t[i + 1].t === 'op' && t[i + 1].v === '=>';
      for (;;) {
        if (t[i].t !== 'id') return false; i++;
        if (t[i].t === 'op' && t[i].v === ',') { i++; continue; }
        return t[i].t === 'op' && t[i].v === ')' && t[i + 1].t === 'op' && t[i + 1].v === '=>';
      }
    }
    arrowBody(at, params) {
      const arrow = this.next();                                          // =>
      const body = this.isOp('{') ? this.block() : this.assignment();
      return this.mk('Func', arrow, { name: '', params, body, arrow: true, method: false, exprBody: body.type !== 'Block', line: at.line, col: at.col });
    }

    primary() {
      const k = this.tok;
      switch (k.t) {
        case 'num': this.next(); return this.mk('Num', k, { value: k.v });
        case 'str': this.next(); return this.mk('Str', k, { value: k.v });
        case 'tpl': this.next(); return this.template(k);
        case 'id': {
          this.next();
          if (this.isOp('=>')) return this.arrowBody(k, [{ name: k.v, line: k.line, col: k.col }]);
          return this.mk('Id', k, { name: k.v, len: k.v.length });
        }
        case 'kw':
          switch (k.v) {
            case 'true': case 'false': this.next(); return this.mk('Bool', k, { value: k.v === 'true' });
            case 'null': this.next(); return this.mk('Null', k, {});
            case 'this': this.next(); return this.mk('This', k, { len: 4 });
            case 'function': {
              this.next();
              const name = this.is('id') ? this.next().v : '';
              const params = this.params(), body = this.funcBody();
              return this.mk('Func', k, { name, params, body, arrow: false, method: false });
            }
            case 'new': {
              this.next();
              let callee = this.primary();
              for (;;) {
                if (this.isOp('.')) { this.next(); const nt = this.tok; if (nt.t !== 'id' && nt.t !== 'kw') this.failExpected('a property name', "after '.'"); this.next(); callee = this.mk('Member', nt, { obj: callee, prop: nt.v }); }
                else break;
              }
              let args = [];
              if (this.isOp('(')) { this.next(); args = this.args(); }
              return this.mk('New', k, { callee, args });
            }
            case 'super': {
              this.next();
              if (this.isOp('(')) { this.next(); return this.mk('SuperCall', k, { name: 'constructor', args: this.args() }); }
              if (this.isOp('.')) {
                this.next(); const nt = this.tok;
                if (nt.t !== 'id' && nt.t !== 'kw') this.failExpected('a method name', "after 'super.'");
                this.next();
                if (!this.isOp('(')) this.fail(nt, "'super." + nt.v + "' can only be called, as in super." + nt.v + '(...)');
                this.next();
                return this.mk('SuperCall', k, { name: nt.v, args: this.args() });
              }
              this.fail(this.tok, "Expected '(' or '.' after 'super'");
              break;
            }
            default:
          }
          break;
        case 'op':
          if (k.v === '(') {
            if (this.arrowAhead()) {
              this.next(); const params = [];
              while (!this.isOp(')')) { const t = this.next(); params.push({ name: t.v, line: t.line, col: t.col }); if (!this.eatOp(',')) break; }
              this.expectOp(')', 'after parameters');
              return this.arrowBody(k, params);
            }
            this.next();
            const e = this.expression();
            this.expectOp(')', 'to close the parenthesis opened earlier');
            return e;
          }
          if (k.v === '[') {
            this.next(); this.enter();
            const items = [];
            while (!this.isOp(']') && !this.is('eof')) { items.push(this.expression()); if (!this.eatOp(',')) break; }
            this.expectOp(']', 'to close the array');
            this.leave();
            return this.mk('Array', k, { items });
          }
          if (k.v === '{') return this.objectLiteral();
          break;
        default:
      }
      this.fail(k, k.t === 'eof' ? 'Unexpected end of file: the code ends in the middle of an expression' : 'Unexpected ' + this.describe(k) + ' where a value was expected');
    }

    objectLiteral() {
      const open = this.next(); this.enter();
      const props = [];
      while (!this.isOp('}') && !this.is('eof')) {
        const kt = this.tok;
        if (kt.t !== 'id' && kt.t !== 'str' && kt.t !== 'num' && kt.t !== 'kw') this.fail(kt, 'Expected a property name, found ' + this.describe(kt));
        this.next();
        const key = kt.t === 'num' ? String(kt.v) : String(kt.v);
        let value;
        if (this.isOp(':')) { this.next(); value = this.expression(); }
        else if (this.isOp('(')) {
          const params = this.params(), body = this.funcBody();
          value = this.mk('Func', kt, { name: key, params, body, arrow: false, method: true });
        } else if (kt.t === 'id') value = this.mk('Id', kt, { name: kt.v, len: kt.v.length });
        else this.failExpected("':'", 'after the property name');
        props.push({ key, value, line: kt.line, col: kt.col });
        if (!this.eatOp(',')) break;
      }
      if (!this.isOp('}')) this.failExpected("'}'", 'to close the object (or a comma between properties)');
      this.next(); this.leave();
      return this.mk('Object', open, { props });
    }

    template(k) {
      const parts = [];
      for (const part of k.parts) {
        if (!part.e) { parts.push({ s: part.s }); continue; }
        const sub = lexer.tokenize(this.src, { from: part.start, to: part.end, line: part.line, col: part.col });
        for (const e of sub.errors) this.errors.push(e);
        const sp = new Parser(this.src, sub.tokens, this.errors, this);
        sp.nest = this.nest;
        if (sp.is('eof')) throw new ParseError('Empty ${} in template string', part.line, part.col, 1);
        const expr = sp.expression();
        if (!sp.is('eof')) sp.fail(sp.tok, 'Unexpected ' + sp.describe(sp.tok) + ' inside ${...}');
        parts.push({ value: expr });
      }
      return this.mk('Template', k, { parts });
    }
  }

  /** parse(src) -> { ast, errors, tokens }. Never throws. */
  function parse(src) {
    const lx = lexer.tokenize(src);
    const errors = lx.errors.slice();
    let ast = null;
    try {
      const p = new Parser(src, lx.tokens, errors);
      ast = p.parseProgram();
    } catch (e) {
      if (e instanceof ParseError) errors.push({ message: e.message, line: e.line, col: e.col, len: e.len, kind: 'syntax' });
      else if (e instanceof RangeError) errors.push({ message: 'Code is nested too deeply to parse', line: 1, col: 1, len: 1, kind: 'syntax' });
      else errors.push({ message: 'Internal parser error: ' + (e && e.message), line: 1, col: 1, len: 1, kind: 'syntax' });
    }
    errors.sort((a, b) => a.line - b.line || a.col - b.col);
    return { ast, errors, tokens: lx.tokens };
  }

  return { parse };
});
