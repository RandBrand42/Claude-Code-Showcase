/* KERNEL - compiler.js : scope resolution + bytecode generation.
 *
 * Pass 1 (Resolver) walks the AST, builds scopes, binds every identifier to a Binding, marks bindings that are captured by inner functions,
 * and reports compile-time errors (undefined names, const assignment, break outside a loop, ...).
 * Pass 2 (Compiler) turns each function into a "proto": parallel arrays of opcodes/operands plus source positions and local-variable debug ranges.
 *
 * Closure model: a variable captured by an inner function lives in a heap CELL created when its scope is entered; the closure stores the cell
 * (an "upvalue"), so loops get a fresh cell per iteration and the heap graph shows closure -> cell -> value. Un-captured locals stay on the stack.
 * Calling convention: every frame's slot 0 is `this` (null for plain calls); parameters follow; then locals; then operand temporaries.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./parser.js'), require('./builtins.js'));
  else { root.Kernel = root.Kernel || {}; root.Kernel.compiler = factory(root.Kernel.parser, root.Kernel.builtins); }
})(typeof window !== 'undefined' ? window : globalThis, function (parser, builtins) {
  'use strict';

  const OPS = ['CONST', 'NULL', 'TRUE', 'FALSE', 'POP', 'POPN', 'DUP', 'DUP2',
    'GET_LOCAL', 'SET_LOCAL', 'GET_CELL', 'SET_CELL', 'NEW_CELL', 'BOX', 'BOX_TOP', 'REBOX',
    'GET_UPVAL', 'SET_UPVAL', 'GET_GLOBAL', 'SET_GLOBAL', 'DEF_GLOBAL', 'GET_BUILTIN',
    'ADD', 'SUB', 'MUL', 'DIV', 'MOD', 'POW', 'NEG', 'TONUM', 'NOT', 'EQ', 'NE', 'LT', 'LE', 'GT', 'GE', 'TYPEOF',
    'JMP', 'JMPF', 'JMPF_KEEP', 'JMPT_KEEP', 'JMPNN_KEEP',
    'CALL', 'CALL_METHOD', 'NEW', 'RET', 'CLOSURE', 'CLASS', 'METHOD',
    'ARRAY', 'OBJECT', 'TEMPLATE', 'GET_PROP', 'SET_PROP', 'GET_INDEX', 'SET_INDEX', 'SUPER_INVOKE',
    'ITER_KEYS', 'FOR_NEXT', 'TRY', 'ENDTRY', 'THROW'];
  const OP = {}; OPS.forEach((n, i) => { OP[n] = i; });
  const BINOPS = { '+': OP.ADD, '-': OP.SUB, '*': OP.MUL, '/': OP.DIV, '%': OP.MOD, '**': OP.POW, '==': OP.EQ, '!=': OP.NE, '<': OP.LT, '<=': OP.LE, '>': OP.GT, '>=': OP.GE };

  // ---------------------------------------------------------------- scope structures
  class FuncInfo {
    constructor(parent, node, kind) { this.parent = parent; this.node = node; this.kind = kind; this.captures = []; this.capIndex = new Map(); this.thisB = null; this.loops = 0; this.hasSuper = false; }
    addCapture(b) { if (!this.capIndex.has(b)) { this.capIndex.set(b, this.captures.length); this.captures.push(b); } }
  }
  class Scope { constructor(parent, func, kind) { this.parent = parent; this.func = func; this.kind = kind; this.vars = new Map(); this.decls = []; } }
  const newBinding = (name, kind, func, node) => ({ name, kind, func, node, global: false, captured: false, init: false, slot: -1, gslot: -1, fn: null });

  class CompileError extends Error { constructor(message, node, len) { super(message); this.node = node; this.len = len; } }

  function editDistance(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 9;
    const prev = []; for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      let diag = prev[0]; prev[0] = i;
      for (let j = 1; j <= b.length; j++) { const t = prev[j]; prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1)); diag = t; }
    }
    return prev[b.length];
  }

  /** An anonymous function assigned to a name takes that name (for the call stack and heap graph). */
  const nameFunc = (fn, name) => { if (fn && fn.type === 'Func' && !fn.name && typeof name === 'string') fn.name = name; };

  // ---------------------------------------------------------------- pass 1: resolver
  class Resolver {
    constructor(ctx) { this.ctx = ctx; this.cur = null; }
    err(node, message, len) { throw new CompileError(message, node, len); }

    declare(scope, name, kind, node) {
      if (scope.vars.has(name)) this.err(node, "'" + name + "' is already declared in this scope", name.length);
      const b = newBinding(name, kind, this.cur, node);
      scope.vars.set(name, b); scope.decls.push(b);
      if (scope.kind === 'global') { b.global = true; b.gslot = this.ctx.globals.length; this.ctx.globals.push({ name, kind }); }
      return b;
    }
    hoist(scope, body) {
      for (const s of body) {
        if (s.type === 'Let') s.b = this.declare(scope, s.name, s.isConst ? 'const' : 'let', s);
        else if (s.type === 'FuncDecl') { s.b = this.declare(scope, s.name, 'fn', s); s.b.init = true; s.b.fn = s.fn; }
        else if (s.type === 'ClassDecl') s.b = this.declare(scope, s.name, 'class', s);
      }
    }

    program(ast) {
      const fi = new FuncInfo(null, ast, 'script'); this.cur = fi; ast.info = fi;
      const sc = new Scope(null, fi, 'global'); ast.scope = sc;
      this.hoist(sc, ast.body);
      for (const s of ast.body) this.stmt(s, sc);
    }
    /** Library functions: each top-level function of the prelude is resolved on its own; the other library names resolve as builtins. */
    library(ast) {
      const fi = new FuncInfo(null, ast, 'script'); this.cur = fi; ast.info = fi;
      const sc = new Scope(null, fi, 'global'); ast.scope = sc;
      for (const s of ast.body) { this.func(s.fn, sc); }
    }

    block(b, scope) {
      const sc = new Scope(scope, this.cur, 'block'); b.scope = sc;
      this.hoist(sc, b.body);
      for (const s of b.body) this.stmt(s, sc);
    }

    stmt(s, scope) {
      switch (s.type) {
        case 'Let': if (s.init) { nameFunc(s.init, s.name); this.expr(s.init, scope); } s.b.init = true; break;
        case 'FuncDecl': this.func(s.fn, scope); break;
        case 'ClassDecl':
          if (s.sup) this.expr(s.sup, scope);
          for (const m of s.methods) this.func(m, scope, !!s.sup);
          s.b.init = true; break;
        case 'Return':
          if (this.cur.kind === 'script') this.err(s, "'return' can only be used inside a function", 6);
          if (s.value) this.expr(s.value, scope); break;
        case 'If': this.expr(s.test, scope); this.block(s.then, scope); if (s.alt) { if (s.alt.type === 'If') this.stmt(s.alt, scope); else this.block(s.alt, scope); } break;
        case 'While': this.expr(s.test, scope); this.cur.loops++; this.block(s.body, scope); this.cur.loops--; break;
        case 'For': {
          const sc = new Scope(scope, this.cur, 'for'); s.scope = sc;
          this.hoist(sc, s.init);
          for (const i of s.init) this.stmt(i, sc);
          if (s.test) this.expr(s.test, sc);
          if (s.update) this.expr(s.update, sc);
          this.cur.loops++; this.block(s.body, sc); this.cur.loops--; break;
        }
        case 'ForOf': case 'ForIn': {
          this.expr(s.iter, scope);
          const sc = new Scope(scope, this.cur, 'for'); s.scope = sc;
          s.b = this.declare(sc, s.name, s.isConst ? 'const' : 'let', { line: s.nameLine, col: s.nameCol }); s.b.init = true; s.b.late = true;
          this.cur.loops++; this.block(s.body, sc); this.cur.loops--; break;
        }
        case 'Break': case 'Continue': if (this.cur.loops === 0) this.err(s, "'" + s.type.toLowerCase() + "' can only be used inside a loop", s.type.length); break;
        case 'Try': {
          this.block(s.block, scope);
          const sc = new Scope(scope, this.cur, 'catch'); s.scope = sc;
          if (s.param) { s.b = this.declare(sc, s.param.name, 'let', s.param); s.b.init = true; s.b.late = true; }
          this.block(s.handler, sc); break;
        }
        case 'Throw': this.expr(s.value, scope); break;
        case 'ExprStmt': this.expr(s.expr, scope); break;
        case 'Block': this.block(s, scope); break;
        case 'Empty': break;
        default: this.err(s, 'Internal error: unknown statement ' + s.type);
      }
    }

    func(fn, scope, hasSuper) {
      const kind = fn.arrow ? 'arrow' : fn.method ? 'method' : 'fn';
      const fi = new FuncInfo(this.cur, fn, kind); fi.hasSuper = !!hasSuper; fn.info = fi;
      const saved = this.cur; this.cur = fi;
      const sc = new Scope(scope, fi, 'function'); fn.scope = sc;
      if (kind !== 'arrow') { fi.thisB = newBinding('this', 'this', fi, fn); fi.thisB.init = true; fi.thisB.slot = 0; }
      fn.paramB = fn.params.map((p) => { const b = this.declare(sc, p.name, 'param', p); b.init = true; b.late = true; return b; });
      if (fn.body.type === 'Block') { this.hoist(sc, fn.body.body); for (const s of fn.body.body) this.stmt(s, sc); }
      else this.expr(fn.body, sc);
      this.cur = saved;
    }

    capture(b) {
      if (b.global || b.func === this.cur) return;
      b.captured = true;
      for (let f = this.cur; f !== b.func; f = f.parent) f.addCapture(b);
    }
    lookup(name, scope) { for (let s = scope; s; s = s.parent) { const b = s.vars.get(name); if (b) return b; } return null; }
    suggest(name, scope) {
      let best = null, bd = name.length <= 3 ? 1 : 2;
      const consider = (n) => { const d = editDistance(name, n); if (d < bd || (d === bd && best === null)) { best = n; bd = d; } };
      for (let s = scope; s; s = s.parent) for (const n of s.vars.keys()) consider(n);
      for (const n of this.ctx.builtins.keys()) consider(n);
      return best;
    }
    ident(e, scope) {
      const b = this.lookup(e.name, scope);
      if (b) {
        if (!b.init && b.func === this.cur) this.err(e, "Cannot access '" + e.name + "' before its declaration", e.name.length);
        this.capture(b); e.b = b; return;
      }
      const bi = this.ctx.builtins.get(e.name);
      if (bi !== undefined) { e.builtin = bi; return; }
      const hint = this.suggest(e.name, scope);
      this.err(e, "Undefined variable '" + e.name + "'" + (hint ? ". Did you mean '" + hint + "'?" : ''), e.name.length);
    }
    thisRef(e) {
      let f = this.cur; while (f.kind === 'arrow') f = f.parent;
      if (f.kind === 'script' || !f.thisB) this.err(e, "'this' can only be used inside a function or method", 4);
      const b = f.thisB;
      if (f !== this.cur) { b.captured = true; for (let g = this.cur; g !== f; g = g.parent) g.addCapture(b); }
      return b;
    }
    assignTarget(t, scope, what) {
      this.expr(t, scope);
      if (t.type === 'Id') {
        if (t.builtin !== undefined) this.err(t, "'" + t.name + "' is built in and cannot be changed", t.name.length);
        if (t.b.kind === 'const') this.err(t, "Cannot " + what + " constant '" + t.name + "'", t.name.length);
      }
    }

    expr(e, scope) {
      switch (e.type) {
        case 'Num': case 'Str': case 'Bool': case 'Null': break;
        case 'Id': this.ident(e, scope); break;
        case 'This': e.b = this.thisRef(e); break;
        case 'Template': for (const p of e.parts) if (p.value) this.expr(p.value, scope); break;
        case 'Array': for (const i of e.items) this.expr(i, scope); break;
        case 'Object': for (const p of e.props) { nameFunc(p.value, p.key); this.expr(p.value, scope); } break;
        case 'Func': this.func(e, scope); break;
        case 'Unary': this.expr(e.arg, scope); break;
        case 'Binary': case 'Logical': this.expr(e.l, scope); this.expr(e.r, scope); break;
        case 'Assign': this.assignTarget(e.target, scope, 'assign to'); nameFunc(e.value, e.target.name || e.target.prop); this.expr(e.value, scope); break;
        case 'Update': this.assignTarget(e.target, scope, 'modify'); break;
        case 'Cond': this.expr(e.test, scope); this.expr(e.a, scope); this.expr(e.b, scope); break;
        case 'Call': case 'New': this.expr(e.callee, scope); for (const a of e.args) this.expr(a, scope); break;
        case 'Member': this.expr(e.obj, scope); break;
        case 'Index': this.expr(e.obj, scope); this.expr(e.index, scope); break;
        case 'SuperCall': {
          let f = this.cur; while (f.kind === 'arrow') f = f.parent;
          if (f.kind !== 'method' || !f.hasSuper) this.err(e, "'super' can only be used inside a method of a class that extends another class", 5);
          e.thisB = this.thisRef(e);
          for (const a of e.args) this.expr(a, scope); break;
        }
        default: this.err(e, 'Internal error: unknown expression ' + e.type);
      }
    }
  }

  // ---------------------------------------------------------------- pass 2: code generation
  class FuncState {
    constructor(info) { this.info = info; this.ops = []; this.a = []; this.b = []; this.line = []; this.col = []; this.stmt = []; this.nlocals = 1; this.dbg = []; this.loops = []; this.tries = 0; }
  }

  class Compiler {
    constructor(ctx, protos, consts) { this.ctx = ctx; this.protos = protos; this.consts = consts; this.kmap = new Map(); this.fs = null; this.pos = { line: 1, col: 1 }; this.mark = false; this.lib = false; for (let i = 0; i < consts.length; i++) this.kmap.set(typeof consts[i] + ':' + consts[i], i); }

    k(v) { const key = typeof v + ':' + v; let i = this.kmap.get(key); if (i === undefined) { i = this.consts.length; this.consts.push(v); this.kmap.set(key, i); } return i; }
    at(node) { this.pos = node; }
    emit(op, a, b) {
      const fs = this.fs, i = fs.ops.length;
      fs.ops.push(op); fs.a.push(a || 0); fs.b.push(b || 0); fs.line.push(this.pos.line); fs.col.push(this.pos.col); fs.stmt.push(this.mark ? 1 : 0);
      this.mark = false; return i;
    }
    here() { return this.fs.ops.length; }
    patch(i, target) { this.fs.a[i] = target == null ? this.fs.ops.length : target; }
    addLocal(b, name, hidden) { b.slot = this.fs.nlocals++; this.fs.dbg.push({ name: name || b.name, slot: b.slot, from: this.here(), to: -1, hidden: !!hidden, cell: !!(b && b.captured) }); }
    addHidden(name) { const slot = this.fs.nlocals++; this.fs.dbg.push({ name, slot, from: this.here(), to: -1, hidden: true, cell: false }); }

    // ----- scopes: captured variables get their cells (and hoisted functions their closures) when the scope is entered
    enterScope(sc) {
      const fs = this.fs, m = { start: fs.nlocals, dbg: fs.dbg.length };
      for (const b of sc.decls) if (b.captured && !b.late && b.kind !== 'param') { b.slot = fs.nlocals++; this.emit(OP.NEW_CELL); fs.dbg.push({ name: b.name, slot: b.slot, from: this.here(), to: -1, hidden: false, cell: true }); }
      for (const b of sc.decls) {
        if (b.kind !== 'fn') continue;
        this.at(b.node); this.emit(OP.CLOSURE, this.func(b.fn));
        if (b.captured) { this.emit(OP.SET_CELL, b.slot); this.emit(OP.POP); } else this.addLocal(b);
      }
      return m;
    }
    exitScope(m) {
      const fs = this.fs, n = fs.nlocals - m.start;
      for (let i = m.dbg; i < fs.dbg.length; i++) if (fs.dbg[i].to < 0) fs.dbg[i].to = this.here() + (n > 0 ? 1 : 0);
      if (n > 0) this.emit(OP.POPN, n);
      fs.nlocals = m.start;
    }

    // ----- variable access
    load(e) {
      this.at(e);
      if (e.builtin !== undefined) return this.emit(OP.GET_BUILTIN, e.builtin);
      const b = e.b, fs = this.fs;
      if (b.global) this.emit(OP.GET_GLOBAL, b.gslot);
      else if (b.func === fs.info) this.emit(b.captured ? OP.GET_CELL : OP.GET_LOCAL, b.slot);
      else this.emit(OP.GET_UPVAL, fs.info.capIndex.get(b));
    }
    store(e) {
      this.at(e);
      const b = e.b, fs = this.fs;
      if (b.global) this.emit(OP.SET_GLOBAL, b.gslot);
      else if (b.func === fs.info) this.emit(b.captured ? OP.SET_CELL : OP.SET_LOCAL, b.slot);
      else this.emit(OP.SET_UPVAL, fs.info.capIndex.get(b));
    }

    // ----- functions
    func(fn) {
      const info = fn.info, parentFs = this.fs, idx = this.protos.length; this.protos.push(null);
      const fs = new FuncState(info); this.fs = fs;
      const savedMark = this.mark; this.mark = false;
      this.at(fn);
      for (const b of fn.paramB) this.addLocal(b);
      if (info.thisB && info.thisB.captured) { this.emit(OP.BOX, 0); }
      for (const b of fn.paramB) if (b.captured) this.emit(OP.BOX, b.slot);
      this.enterScope(fn.scope);
      if (fn.body.type === 'Block') {
        this.stmts(fn.body.body);
        this.at({ line: fn.body.line, col: fn.body.col }); this.emit(OP.NULL); this.emit(OP.RET);
      } else {
        this.mark = true; this.expr(fn.body); this.emit(OP.RET);
      }
      const upvals = info.captures.map((b) => (b.func === parentFs.info ? { local: true, idx: b.slot } : { local: false, idx: parentFs.info.capIndex.get(b) }));
      this.protos[idx] = this.finishProto(fs, fn.name || '(anonymous)', fn.params.length, fn, upvals);
      this.fs = parentFs; this.mark = savedMark;
      return idx;
    }
    finishProto(fs, name, arity, node, upvals) {
      for (const d of fs.dbg) if (d.to < 0) d.to = fs.ops.length;
      return { name, arity, line: node.line, col: node.col, lib: this.lib, upvals, ops: fs.ops, a: fs.a, b: fs.b, lines: fs.line, cols: fs.col, stmt: fs.stmt, locals: fs.dbg, params: fs.dbg.slice(0, arity).map((d) => d.name) };
    }

    // ----- statements
    stmts(list) { for (const s of list) this.stmt(s); }
    block(b) { const m = this.enterScope(b.scope); this.stmts(b.body); this.exitScope(m); }

    stmt(s) {
      this.mark = true; this.at(s);
      const fs = this.fs;
      switch (s.type) {
        case 'Empty': this.mark = false; break;
        case 'Let': {
          const b = s.b;
          if (s.init) this.expr(s.init); else this.emit(OP.NULL);
          if (b.global) { this.at(s); this.emit(OP.DEF_GLOBAL, b.gslot); }
          else if (b.captured) { this.emit(OP.SET_CELL, b.slot); this.emit(OP.POP); }
          else this.addLocal(b);
          break;
        }
        case 'FuncDecl': this.mark = false;
          if (s.b.global) { /* hoisted in program() */ }
          break;
        case 'ClassDecl': this.classDecl(s); break;
        case 'ExprStmt': {
          const e = s.expr;
          if (e.type === 'Update' && !e.prefix) this.expr({ ...e, prefix: true }); else this.expr(e);
          this.emit(OP.POP); break;
        }
        case 'Return': if (s.value) this.expr(s.value); else this.emit(OP.NULL); this.at(s); this.emit(OP.RET); break;
        case 'Throw': this.expr(s.value); this.at(s); this.emit(OP.THROW); break;
        case 'Block': { this.mark = false; this.block(s); break; }
        case 'If': {
          this.expr(s.test); const jf = this.emit(OP.JMPF);
          this.block(s.then);
          if (s.alt) { const j = this.emit(OP.JMP); this.patch(jf); if (s.alt.type === 'If') this.stmt(s.alt); else this.block(s.alt); this.patch(j); } else this.patch(jf);
          break;
        }
        case 'While': {
          const top = this.here(); this.expr(s.test); const jf = this.emit(OP.JMPF);
          const loop = this.pushLoop(); this.block(s.body);
          this.at(s); this.emit(OP.JMP, top); this.patch(jf); this.popLoop(loop, top, this.here()); break;
        }
        case 'For': this.forStmt(s); break;
        case 'ForOf': case 'ForIn': this.forEach(s); break;
        case 'Break': case 'Continue': {
          const loop = fs.loops[fs.loops.length - 1];
          this.unwindTo(loop);
          const j = this.emit(OP.JMP);
          (s.type === 'Break' ? loop.breaks : loop.continues).push(j); break;
        }
        case 'Try': this.tryStmt(s); break;
        default: throw new CompileError('Internal error: cannot compile ' + s.type, s);
      }
    }

    pushLoop() { const fs = this.fs, l = { nlocals: fs.nlocals, tries: fs.tries, breaks: [], continues: [] }; fs.loops.push(l); return l; }
    popLoop(l, contTarget, breakTarget) { this.fs.loops.pop(); for (const j of l.continues) this.patch(j, contTarget); for (const j of l.breaks) this.patch(j, breakTarget); }
    unwindTo(l) {
      const fs = this.fs;
      for (let i = fs.tries; i > l.tries; i--) this.emit(OP.ENDTRY);
      if (fs.nlocals > l.nlocals) this.emit(OP.POPN, fs.nlocals - l.nlocals);
    }

    forStmt(s) {
      const m = this.enterScope(s.scope);
      for (const i of s.init) this.stmt(i);
      const top = this.here(); let jf = -1;
      if (s.test) { this.mark = false; this.expr(s.test); jf = this.emit(OP.JMPF); }
      const loop = this.pushLoop(); this.block(s.body);
      const cont = this.here();
      for (const b of s.scope.decls) if (b.captured) { this.at(s); this.emit(OP.REBOX, b.slot); }
      if (s.update) { this.mark = true; this.expr(s.update); this.emit(OP.POP); }
      this.at(s); this.emit(OP.JMP, top);
      if (jf >= 0) this.patch(jf);
      this.popLoop(loop, cont, this.here());
      this.exitScope(m);
    }

    forEach(s) {
      const fs = this.fs, start = fs.nlocals;
      this.expr(s.iter);
      if (s.type === 'ForIn') { this.at(s); this.emit(OP.ITER_KEYS); }
      this.addHidden('(iterable)');
      this.at(s); this.emit(OP.CONST, this.k(0)); this.addHidden('(index)');
      const top = this.here(); this.mark = true; this.at(s);
      const next = this.emit(OP.FOR_NEXT);
      const loop = this.pushLoop();
      this.addLocal(s.b);
      if (s.b.captured) this.emit(OP.BOX_TOP);
      this.block(s.body);
      this.at(s); this.emit(OP.POPN, 1); fs.nlocals--; this.closeDbg(s.b.slot);
      this.emit(OP.JMP, top);
      this.patch(next);
      this.popLoop(loop, top, this.here());
      // the continue/break jumps popped the loop variable already; the hidden pair goes here
      this.emit(OP.POPN, 2); fs.nlocals = start;
      this.closeDbg(start); this.closeDbg(start + 1);
    }
    closeDbg(slot) { const d = this.fs.dbg; for (let i = d.length - 1; i >= 0; i--) if (d[i].slot === slot && d[i].to < 0) { d[i].to = this.here(); break; } }

    tryStmt(s) {
      const fs = this.fs, t = this.emit(OP.TRY);
      fs.tries++; this.block(s.block); this.emit(OP.ENDTRY); fs.tries--;
      const jend = this.emit(OP.JMP);
      this.patch(t);
      const m = { start: fs.nlocals, dbg: fs.dbg.length };
      this.at(s.handler);
      if (s.b) { this.addLocal(s.b); if (s.b.captured) this.emit(OP.BOX_TOP); } else { fs.nlocals++; this.emit(OP.POP); fs.nlocals--; }
      this.block(s.handler);
      if (s.b) this.exitScope(m);
      this.patch(jend);
    }

    classDecl(s) {
      const b = s.b;
      if (s.sup) this.expr(s.sup);
      this.at(s); this.emit(OP.CLASS, this.k(s.name), s.sup ? 1 : 0);
      for (const m of s.methods) { this.at(m); this.emit(OP.CLOSURE, this.func(m)); this.emit(OP.METHOD, this.k(m.name)); }
      this.at(s);
      if (b.global) this.emit(OP.DEF_GLOBAL, b.gslot);
      else if (b.captured) { this.emit(OP.SET_CELL, b.slot); this.emit(OP.POP); }
      else this.addLocal(b);
    }

    // ----- expressions (each leaves exactly one value on the stack)
    expr(e) {
      switch (e.type) {
        case 'Num': this.at(e); this.emit(OP.CONST, this.k(e.value)); break;
        case 'Str': this.at(e); this.emit(OP.CONST, this.k(e.value)); break;
        case 'Bool': this.at(e); this.emit(e.value ? OP.TRUE : OP.FALSE); break;
        case 'Null': this.at(e); this.emit(OP.NULL); break;
        case 'Id': case 'This': this.load(e); break;
        case 'Template': {
          for (const p of e.parts) { if (p.value) this.expr(p.value); else { this.at(e); this.emit(OP.CONST, this.k(p.s)); } }
          this.at(e); this.emit(OP.TEMPLATE, e.parts.length); break;
        }
        case 'Array': for (const i of e.items) this.expr(i); this.at(e); this.emit(OP.ARRAY, e.items.length); break;
        case 'Object':
          for (const p of e.props) { this.at(p); this.emit(OP.CONST, this.k(p.key)); this.expr(p.value); }
          this.at(e); this.emit(OP.OBJECT, e.props.length); break;
        case 'Func': this.at(e); this.emit(OP.CLOSURE, this.func(e)); break;
        case 'Unary':
          this.expr(e.arg); this.at(e);
          this.emit(e.op === '-' ? OP.NEG : e.op === '+' ? OP.TONUM : e.op === '!' ? OP.NOT : OP.TYPEOF); break;
        case 'Binary': this.expr(e.l); this.expr(e.r); this.at(e); this.emit(BINOPS[e.op]); break;
        case 'Logical': {
          this.expr(e.l); this.at(e);
          const j = this.emit(e.op === '&&' ? OP.JMPF_KEEP : e.op === '||' ? OP.JMPT_KEEP : OP.JMPNN_KEEP);
          this.expr(e.r); this.patch(j); break;
        }
        case 'Cond': {
          this.expr(e.test); this.at(e); const jf = this.emit(OP.JMPF);
          this.expr(e.a); const j = this.emit(OP.JMP); this.patch(jf); this.expr(e.b); this.patch(j); break;
        }
        case 'Assign': this.assign(e); break;
        case 'Update': this.update(e); break;
        case 'Call': {
          const c = e.callee;
          if (c.type === 'Member') {
            this.expr(c.obj); for (const a of e.args) this.expr(a);
            this.at(c); this.emit(OP.CALL_METHOD, e.args.length, this.k(c.prop));
          } else {
            this.expr(c); for (const a of e.args) this.expr(a);
            this.at(e); this.emit(OP.CALL, e.args.length);
          }
          break;
        }
        case 'New': this.expr(e.callee); for (const a of e.args) this.expr(a); this.at(e); this.emit(OP.NEW, e.args.length); break;
        case 'SuperCall': this.load(e.thisB && { ...e, b: e.thisB }); for (const a of e.args) this.expr(a); this.at(e); this.emit(OP.SUPER_INVOKE, this.k(e.name), e.args.length); break;
        case 'Member': this.expr(e.obj); this.at(e); this.emit(OP.GET_PROP, this.k(e.prop)); break;
        case 'Index': this.expr(e.obj); this.expr(e.index); this.at(e); this.emit(OP.GET_INDEX); break;
        default: throw new CompileError('Internal error: cannot compile ' + e.type, e);
      }
    }

    assign(e) {
      const t = e.target, op = e.op === '=' ? null : BINOPS[e.op.slice(0, -1)];
      if (t.type === 'Id') {
        if (op !== null) { this.load(t); this.expr(e.value); this.at(e); this.emit(op); } else this.expr(e.value);
        this.store(t);
      } else if (t.type === 'Member') {
        this.expr(t.obj);
        if (op !== null) { this.at(t); this.emit(OP.DUP); this.emit(OP.GET_PROP, this.k(t.prop)); this.expr(e.value); this.at(e); this.emit(op); } else this.expr(e.value);
        this.at(t); this.emit(OP.SET_PROP, this.k(t.prop));
      } else {
        this.expr(t.obj); this.expr(t.index);
        if (op !== null) { this.at(t); this.emit(OP.DUP2); this.emit(OP.GET_INDEX); this.expr(e.value); this.at(e); this.emit(op); } else this.expr(e.value);
        this.at(t); this.emit(OP.SET_INDEX);
      }
    }
    update(e) {
      const t = e.target, one = this.k(1), arith = e.op === '++' ? OP.ADD : OP.SUB;
      if (t.type === 'Id') {
        this.load(t);
        if (!e.prefix) this.emit(OP.DUP);
        this.at(e); this.emit(OP.CONST, one); this.emit(arith); this.store(t);
        if (!e.prefix) this.emit(OP.POP);
      } else if (t.type === 'Member') {
        this.expr(t.obj); this.at(t); this.emit(OP.DUP); this.emit(OP.GET_PROP, this.k(t.prop)); this.emit(OP.CONST, one); this.emit(arith); this.emit(OP.SET_PROP, this.k(t.prop));
      } else {
        this.expr(t.obj); this.expr(t.index); this.at(t); this.emit(OP.DUP2); this.emit(OP.GET_INDEX); this.emit(OP.CONST, one); this.emit(arith); this.emit(OP.SET_INDEX);
      }
    }
  }

  // ---------------------------------------------------------------- driver
  let libCache = null;
  function buildLibrary() {
    if (libCache) return libCache;
    const lx = parser.parse(builtins.LIB_SOURCE);
    if (lx.errors.length) throw new Error('Kern prelude failed to parse: ' + lx.errors[0].message + ' @' + lx.errors[0].line + ':' + lx.errors[0].col);
    const names = builtins.NATIVE_NAMES.concat(builtins.CONST_NAMES);
    const libNames = lx.ast.body.map((s) => s.name);
    const index = new Map(); names.concat(libNames).forEach((n, i) => index.set(n, i));
    const ctx = { globals: [], builtins: index };
    new Resolver(ctx).library(lx.ast);
    const protos = [], consts = [];
    const comp = new Compiler(ctx, protos, consts); comp.lib = true;
    const libProto = {};
    const fs0 = new FuncState(lx.ast.info); comp.fs = fs0;
    for (const s of lx.ast.body) libProto[s.name] = comp.func(s.fn);
    libCache = { protos, consts, builtinNames: names.concat(libNames), libNames, libProto, index };
    return libCache;
  }

  function toDiag(e) {
    if (e.node) return { message: e.message, line: e.node.line, col: e.node.col, len: e.len || e.node.len || 1, kind: 'compile' };
    return { message: e.message, line: 1, col: 1, len: 1, kind: 'compile' };
  }

  /** compile(src) -> { ok, errors, program }. Never throws. */
  function compile(src) {
    try {
      const lib = buildLibrary();
      const parsed = parser.parse(src);
      if (parsed.errors.length || !parsed.ast) return { ok: false, errors: parsed.errors, program: null, tokens: parsed.tokens };
      const ctx = { globals: [], builtins: lib.index };
      try { new Resolver(ctx).program(parsed.ast); } catch (e) { if (e instanceof CompileError) return { ok: false, errors: [toDiag(e)], program: null, tokens: parsed.tokens }; throw e; }
      const protos = lib.protos.slice(), consts = lib.consts.slice();
      const comp = new Compiler(ctx, protos, consts);
      const ast = parsed.ast, idx = protos.length; protos.push(null);
      const fs = new FuncState(ast.info); comp.fs = fs; comp.at({ line: 1, col: 1 });
      for (const s of ast.body) if (s.type === 'FuncDecl') { comp.at(s); comp.emit(OP.CLOSURE, comp.func(s.fn)); comp.emit(OP.DEF_GLOBAL, s.b.gslot); }
      comp.stmts(ast.body);
      comp.at({ line: 1, col: 1 }); comp.emit(OP.NULL); comp.emit(OP.RET);
      protos[idx] = comp.finishProto(fs, '<main>', 0, { line: 1, col: 1 }, []);
      const program = { protos, consts, main: idx, globals: ctx.globals, builtinNames: lib.builtinNames, libProto: lib.libProto, nlib: lib.protos.length, src };
      return { ok: true, errors: [], program, tokens: parsed.tokens };
    } catch (e) {
      if (e instanceof CompileError) return { ok: false, errors: [toDiag(e)], program: null };
      const msg = e instanceof RangeError ? 'Program is too deeply nested to compile' : 'Internal compiler error: ' + (e && e.message);
      return { ok: false, errors: [{ message: msg, line: 1, col: 1, len: 1, kind: 'compile' }], program: null };
    }
  }

  /** Human-readable listing of one proto: [{pc, op, text, line, stmt}] */
  function disasm(program, protoIdx) {
    const p = program.protos[protoIdx], K = program.consts, out = [];
    const kstr = (i) => { const v = K[i]; return typeof v === 'string' ? JSON.stringify(v.length > 18 ? v.slice(0, 17) + '…' : v) : String(v); };
    for (let pc = 0; pc < p.ops.length; pc++) {
      const op = p.ops[pc], a = p.a[pc], b = p.b[pc], name = OPS[op];
      let arg = '';
      switch (name) {
        case 'CONST': case 'GET_PROP': case 'SET_PROP': arg = kstr(a); break;
        case 'CALL_METHOD': case 'SUPER_INVOKE': arg = kstr(name === 'CALL_METHOD' ? b : a) + ' /' + (name === 'CALL_METHOD' ? a : b); break;
        case 'CLASS': arg = kstr(a) + (b ? ' extends' : ''); break;
        case 'METHOD': arg = kstr(a); break;
        case 'GET_GLOBAL': case 'SET_GLOBAL': case 'DEF_GLOBAL': arg = (program.globals[a] ? program.globals[a].name : '#' + a); break;
        case 'GET_BUILTIN': arg = program.builtinNames[a]; break;
        case 'GET_LOCAL': case 'SET_LOCAL': case 'GET_CELL': case 'SET_CELL': case 'BOX': case 'REBOX': {
          const d = p.locals.find((l) => l.slot === a && l.from <= pc + 1 && pc <= l.to);
          arg = '$' + a + (d ? ' ' + d.name : (a === 0 ? ' this' : '')); break;
        }
        case 'GET_UPVAL': case 'SET_UPVAL': arg = '^' + a; break;
        case 'JMP': case 'JMPF': case 'JMPF_KEEP': case 'JMPT_KEEP': case 'JMPNN_KEEP': case 'FOR_NEXT': case 'TRY': arg = '→ ' + a; break;
        case 'CLOSURE': arg = program.protos[a].name + ' #' + a; break;
        case 'CALL': case 'NEW': arg = '/' + a; break;
        case 'POPN': case 'ARRAY': case 'OBJECT': case 'TEMPLATE': arg = String(a); break;
        default:
      }
      out.push({ pc, op: name, arg, text: name + (arg ? ' ' + arg : ''), line: p.lines[pc], stmt: !!p.stmt[pc] });
    }
    return out;
  }

  return { compile, disasm, OP, OPS, buildLibrary };
});
