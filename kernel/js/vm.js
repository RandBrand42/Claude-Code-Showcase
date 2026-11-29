/* KERNEL - vm.js : the stack virtual machine, its heap with a mark-and-sweep garbage collector, and the time-travel history.
 *
 * Values: numbers, strings, booleans and null are JS primitives; anything allocated lives on the heap and is held as an immutable Ref(id).
 * Heap objects: array {items}, object {props: Map, cls}, closure {fn, cells, home}, cell {v}, class {name, methods, sup}, bound {recv, method}.
 * Ids are never reused, so a graph node keeps its identity for its whole life.
 *
 * Time travel: the VM is deterministic (even its PRNG is part of the state), so history is a trace of (function, pc) per executed instruction plus
 * periodic full snapshots. Going back to step n restores the nearest earlier snapshot and replays forward. User-triggered GC runs and settings changes
 * are logged as "events" at the step they happened so replays reproduce them exactly.
 *
 * "Step" = one VM instruction. A transition n -> n+1 may also contain an automatic GC (it runs just before the instruction, at an instruction boundary).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./builtins.js'), require('./compiler.js'));
  else { root.Kernel = root.Kernel || {}; root.Kernel.vm = factory(root.Kernel.builtins, root.Kernel.compiler); }
})(typeof window !== 'undefined' ? window : globalThis, function (B, C) {
  'use strict';

  const { Ref, Native, Lib, KernError } = B;
  const OP = C.OP;
  const MODE = { IN: 1, OVER: 2, OUT: 3, CONT: 4 };
  const PC_SPAN = 4194304;                      // trace encoding: fn * PC_SPAN + pc

  class KernThrow { constructor(value) { this.value = value; } }

  const DEFAULTS = { budget: 20000000, maxFrames: 1000, maxStack: 400000, maxHeap: 300000, maxOut: 400000, maxWork: 60000000, gcAuto: true, gcThreshold: 256, record: true, snapEvery: 256, maxSnaps: 1500, maxHistory: 4000000, seed: 12345 };
  const IDENT = /^[A-Za-z_$][\w$]*$/;

  /** One garbage-collection cycle, steppable: mark (breadth-first from the roots, grey -> black) then sweep (free every white object). */
  class GCCycle {
    constructor(vm) {
      this.vm = vm; this.phase = 'mark'; this.color = new Map(); this.gray = []; this.head = 0; this.sweepList = null; this.sweepAt = 0; this.freed = []; this.marked = 0;
      this.rootRefs = vm.rootRefs();
      for (const r of this.rootRefs) this.shade(r.id);
    }
    shade(id) { if (this.vm.heap.objs.has(id) && !this.color.has(id)) { this.color.set(id, 1); this.gray.push(id); } }
    /** Scan one grey object. Returns {id, shaded:[ids]} or null when marking is finished (the phase flips to 'sweep'). */
    stepMark() {
      if (this.phase !== 'mark') return null;
      if (this.head >= this.gray.length) {
        this.phase = 'sweep';
        this.sweepList = []; for (const id of this.vm.heap.objs.keys()) if (!this.color.has(id)) this.sweepList.push(id);
        return null;
      }
      const id = this.gray[this.head++], o = this.vm.heap.objs.get(id), before = this.gray.length;
      this.vm.heap.children(o, (ref) => this.shade(ref.id));
      this.color.set(id, 2); this.marked++;
      return { id, shaded: this.gray.slice(before) };
    }
    /** Free one white object. Returns {id} or null when sweeping is finished (phase 'done'). */
    stepSweep() {
      if (this.phase === 'mark') return null;
      if (this.sweepAt >= this.sweepList.length) { this.phase = 'done'; return null; }
      const id = this.sweepList[this.sweepAt++];
      this.vm.heap.objs.delete(id); this.freed.push(id);
      return { id };
    }
    finish() {
      while (this.phase === 'mark') this.stepMark();
      while (this.stepSweep() !== null);
      this.phase = 'done';
      return { freed: this.freed, marked: this.marked };
    }
  }

  class Heap {
    constructor() { this.objs = new Map(); this.nextId = 1; }
    alloc(o) { o.id = this.nextId++; this.objs.set(o.id, o); return new Ref(o.id); }
    /** Calls fn(ref) for every heap reference held directly by object o. */
    children(o, fn) {
      switch (o.t) {
        case 'array': { const it = o.items; for (let i = 0; i < it.length; i++) if (it[i] instanceof Ref) fn(it[i]); break; }
        case 'object': for (const v of o.props.values()) if (v instanceof Ref) fn(v); if (o.cls) fn(o.cls); break;
        case 'closure': for (const c of o.cells) fn(c); if (o.home) fn(o.home); break;
        case 'cell': if (o.v instanceof Ref) fn(o.v); break;
        case 'class': for (const m of o.methods.values()) fn(m); if (o.sup) fn(o.sup); break;
        case 'bound': if (o.recv instanceof Ref) fn(o.recv); if (o.method instanceof Ref) fn(o.method); break;
        default:
      }
    }
    cloneObj(o) {
      switch (o.t) {
        case 'array': return { id: o.id, t: 'array', items: o.items.slice() };
        case 'object': { const c = { id: o.id, t: 'object', props: new Map(o.props), cls: o.cls }; if (o.err) c.err = true; return c; }
        case 'closure': return { id: o.id, t: 'closure', fn: o.fn, cells: o.cells.slice(), home: o.home };
        case 'cell': return { id: o.id, t: 'cell', v: o.v };
        case 'class': return { id: o.id, t: 'class', name: o.name, methods: new Map(o.methods), sup: o.sup };
        default: return { id: o.id, t: 'bound', recv: o.recv, method: o.method };
      }
    }
    snapshot() { const list = []; for (const o of this.objs.values()) list.push(this.cloneObj(o)); return { list, nextId: this.nextId }; }
    restore(s) { this.objs = new Map(); for (const o of s.list) this.objs.set(o.id, this.cloneObj(o)); this.nextId = s.nextId; }
  }

  class VM {
    constructor(program, opts) {
      this.program = program; this.o = Object.assign({}, DEFAULTS, opts || {});
      this.builtins = this.buildBuiltins();
      this.listeners = null;
      this.reset();
    }

    buildBuiltins() {
      const p = this.program, out = new Array(p.builtinNames.length), natives = new Map(B.NATIVES.map((n) => [n.name, n]));
      p.builtinNames.forEach((name, i) => {
        if (natives.has(name)) out[i] = new Native(name, natives.get(name).fn);
        else if (Object.prototype.hasOwnProperty.call(B.CONSTS, name)) out[i] = B.CONSTS[name];
        else out[i] = new Lib(name, p.libProto[name]);
      });
      this.methodTable = { array: {}, string: {} };
      for (const kind of ['array', 'string']) for (const m in B.METHODS[kind]) this.methodTable[kind][m] = out[p.builtinNames.indexOf(B.METHODS[kind][m])];
      return out;
    }

    reset() {
      const o = this.o;
      this.heap = new Heap();
      this.stack = [null]; this.sp = 1;
      this.frames = [this.newFrame(this.program.main, 0, [], null, false)];
      this.globals = new Array(this.program.globals.length).fill(undefined);
      this.steps = 0; this.status = 'ready'; this.error = null;
      this.out = []; this.outChars = 0; this.rng = o.seed >>> 0; this.work = 0;
      this.gcAuto = o.gcAuto; this.gcThreshold = o.gcThreshold; this.gcLimit = o.gcThreshold;
      this.lastGC = null; this.gcCount = 0;
      // history
      this.recMax = 0; this.histBase = 0; this.snapEvery = o.snapEvery; this.snaps = []; this.events = [];
      this.trPc = new Float64Array(4096); this.trDepth = new Uint16Array(4096);
      this.snaps.push(this.snapshot());
    }

    newFrame(fn, base, cells, home, ctor) { return { fn, pc: 0, base, cells, tries: [], home, ctor }; }

    // ------------------------------------------------------------------ value helpers (also used by natives)
    obj(v) { return v instanceof Ref ? this.heap.objs.get(v.id) || null : null; }
    alloc(o) {
      if (this.heap.objs.size >= this.o.maxHeap) throw new KernError('Out of memory: the heap reached ' + this.o.maxHeap + ' objects', 'MemoryError', true);
      return this.heap.alloc(o);
    }
    newArray(items) { return this.alloc({ t: 'array', items }); }
    newObject(props, cls) { return this.alloc({ t: 'object', props: props || new Map(), cls: cls || null }); }
    newCell(v) { return this.alloc({ t: 'cell', v }); }
    makeError(name, message) { const r = this.alloc({ t: 'object', props: new Map([['name', name], ['message', message]]), cls: null, err: true }); return r; }
    truthy(v) { return v !== null && v !== false && v !== 0 && v !== '' && v === v; }
    equals(a, b) { return a === b || (a instanceof Ref && b instanceof Ref && a.id === b.id); }
    rand() { let a = (this.rng = (this.rng + 0x6D2B79F5) >>> 0); let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
    /** Natives report the size of the work they did so a hostile program cannot hide an endless loop inside one. */
    charge(n) { this.work += n; if (this.work > this.o.maxWork) throw new KernError('Work budget exceeded: too much data was processed by built-in functions', 'BudgetError', true); }
    print(text) {
      this.outChars += text.length + 1;
      if (this.outChars > this.o.maxOut) throw new KernError('Output limit exceeded (' + this.o.maxOut + ' characters)', 'OutputError', true);
      this.out.push(text);
    }
    typeName(v) {
      switch (typeof v) { case 'number': return 'number'; case 'string': return 'string'; case 'boolean': return 'boolean'; case 'undefined': return 'undefined'; default: }
      if (v === null) return 'null';
      if (v instanceof Native || v instanceof Lib) return 'function';
      const o = this.heap.objs.get(v.id);
      if (!o) return 'object';
      switch (o.t) { case 'array': return 'array'; case 'closure': case 'bound': return 'function'; case 'class': return 'class'; default: return 'object'; }
    }
    className(o) { const c = o.cls && this.heap.objs.get(o.cls.id); return c ? c.name : ''; }
    fmt(v, depth, limit, quote) {
      switch (typeof v) {
        case 'number': return Object.is(v, -0) ? '0' : String(v);
        case 'string': return quote ? JSON.stringify(v) : v;
        case 'boolean': return v ? 'true' : 'false';
        case 'undefined': return '(unset)';
        default:
      }
      if (v === null) return 'null';
      if (v instanceof Native) return '<native ' + v.name + '>';
      if (v instanceof Lib) return '<fn ' + v.name + '>';
      const o = this.heap.objs.get(v.id);
      if (!o) return '<freed #' + v.id + '>';
      switch (o.t) {
        case 'array': {
          if (depth <= 0) return '[…]';
          const parts = []; const n = Math.min(o.items.length, limit);
          for (let i = 0; i < n; i++) parts.push(this.fmt(o.items[i], depth - 1, limit, true));
          if (o.items.length > n) parts.push('… +' + (o.items.length - n));
          return '[' + parts.join(', ') + ']';
        }
        case 'object': {
          if (o.err) return o.props.get('name') + ': ' + o.props.get('message');
          const cn = this.className(o), prefix = cn ? cn + ' ' : '';
          if (depth <= 0) return prefix + '{…}';
          const parts = []; let i = 0;
          for (const [k, val] of o.props) { if (i++ >= limit) { parts.push('… +' + (o.props.size - limit)); break; } parts.push((IDENT.test(k) ? k : JSON.stringify(k)) + ': ' + this.fmt(val, depth - 1, limit, true)); }
          return prefix + '{' + parts.join(', ') + '}';
        }
        case 'closure': return '<fn ' + (this.program.protos[o.fn].name || 'anonymous') + '>';
        case 'class': return '<class ' + o.name + '>';
        case 'bound': return '<bound method>';
        default: return '<cell>';
      }
    }
    /** Display text of a value as `print` shows it. */
    str(v) { return typeof v === 'string' ? v : this.fmt(v, 4, 100, true); }
    /** Short text for panels. */
    show(v, depth, limit) { return this.fmt(v, depth == null ? 2 : depth, limit == null ? 8 : limit, true); }

    findMethod(clsRef, name) {
      let c = clsRef && this.heap.objs.get(clsRef.id);
      while (c) { const m = c.methods.get(name); if (m) return m; c = c.sup ? this.heap.objs.get(c.sup.id) : null; }
      return null;
    }

    // ------------------------------------------------------------------ roots, GC
    /** Every Ref held directly by the machine (stack, globals, frames). */
    rootRefs() {
      const out = [], st = this.stack, sp = this.sp;
      for (let i = 0; i < sp; i++) if (st[i] instanceof Ref) out.push(st[i]);
      for (const g of this.globals) if (g instanceof Ref) out.push(g);
      for (const f of this.frames) { for (const c of f.cells) out.push(c); if (f.home) out.push(f.home); }
      return out;
    }
    gcBegin() { return new GCCycle(this); }
    _afterGC(info) {
      this.gcCount++;
      this.gcLimit = Math.max(this.gcThreshold, this.heap.objs.size * 2);
      this.lastGC = { step: this.steps, freed: info.freed, marked: info.marked, count: this.gcCount };
    }
    /** Run (or finish) a collection as a recorded user action. */
    userGC(cycle) {
      this._branch();
      const info = (cycle || new GCCycle(this)).finish();
      this._afterGC(info);
      this.events.push({ step: this.steps, type: 'gc' });
      this._refreshSnap();
      return info;
    }
    setGC(auto, threshold) {
      this._branch();
      this._applyCfg(auto, threshold);
      this.events.push({ step: this.steps, type: 'cfg', auto, threshold });
      this._refreshSnap();
    }
    _applyCfg(auto, threshold) { this.gcAuto = !!auto; this.gcThreshold = Math.max(8, threshold | 0); this.gcLimit = Math.max(this.gcThreshold, this.heap.objs.size * 2); if (this.heap.objs.size < this.gcThreshold) this.gcLimit = this.gcThreshold; }

    // ------------------------------------------------------------------ errors
    frameLine(f, isTop) { const p = this.program.protos[f.fn], pc = isTop ? f.pc : Math.max(0, f.pc - 1); return { line: p.lines[pc], col: p.cols[pc], name: p.name, lib: p.lib }; }
    _unwind(value) {
      const fr = this.frames;
      for (let i = fr.length - 1; i >= 0; i--) {
        const f = fr[i];
        if (f.tries.length) {
          const h = f.tries.pop();
          fr.length = i + 1; this.sp = h.sp; this.stack[this.sp++] = value; f.pc = h.pc;
          return true;
        }
      }
      return false;
    }
    _fail(name, message) {
      const top = this.frames[this.frames.length - 1];
      const trace = this.frames.map((f, i) => this.frameLine(f, i === this.frames.length - 1)).reverse();
      let pos = null; for (const t of trace) if (!t.lib) { pos = t; break; }
      this.error = { name, message, line: pos ? pos.line : (top ? this.program.protos[top.fn].lines[top.pc] : 1), col: pos ? pos.col : 1, trace };
      this.status = 'error';
      return 'error';
    }

    // ------------------------------------------------------------------ calls
    /** Pushes a frame (closure / lib) or runs a native. Stack layout at base: [slot0, arg1..argN]. Returns nothing; state is left in this.sp/this.frames. */
    _call(callee, argc, thisVal, base) {
      const st = this.stack;
      let fn, cells = [], home = null;
      if (callee instanceof Ref) {
        const o = this.heap.objs.get(callee.id);
        if (o.t === 'closure') { fn = o.fn; cells = o.cells; home = o.home; }
        else if (o.t === 'bound') return this._call(o.method, argc, o.recv, base);
        else if (o.t === 'class') throw new KernError("Class '" + o.name + "' must be called with 'new'");
        else throw new KernError('Cannot call a value of type ' + this.typeName(callee));
      } else if (callee instanceof Lib) fn = callee.proto;
      else if (callee instanceof Native) {
        const args = st.slice(base + 1, base + 1 + argc);
        const r = callee.fn(this, args);
        this.sp = base; st[this.sp++] = r === undefined ? null : r;
        return;
      } else throw new KernError('Cannot call a value of type ' + this.typeName(callee));
      if (this.frames.length >= this.o.maxFrames) throw new KernError('Stack overflow: call depth exceeded ' + this.o.maxFrames, 'RangeError');
      if (base > this.o.maxStack) throw new KernError('Stack overflow: out of stack space', 'RangeError');
      const arity = this.program.protos[fn].arity;
      if (argc < arity) { for (let i = argc; i < arity; i++) st[base + 1 + i] = null; }
      st[base] = thisVal;
      this.sp = base + 1 + arity;
      this.frames.push(this.newFrame(fn, base, cells, home, false));
    }

    // ------------------------------------------------------------------ the interpreter loop
    /**
     * Run until `max` instructions executed, a debugger stop condition, a breakpoint, or termination.
     * ctl (optional): {mode: MODE.IN|OVER|OUT|CONT, depth0, bps:Set<line>, allowStart}
     * Returns 'max' | 'stop' | 'break' | 'done' | 'error'.
     */
    run(max, ctl) {
      if (this.status !== 'ready') return this.status;
      if (max === undefined) max = Infinity;
      const P = this.program.protos, K = this.program.consts, heap = this.heap, o = this.o;
      let executed = 0, depth0 = 0, mode = 0, bps = null;
      if (ctl) { mode = ctl.mode; depth0 = ctl.depth0; bps = ctl.bps || null; }
      const rec = o.record;
      outer: for (;;) {
        const frames = this.frames;
        if (!frames.length) { this.status = 'done'; return 'done'; }
        const fr = frames[frames.length - 1], proto = P[fr.fn], ops = proto.ops, A = proto.a, Bb = proto.b, base = fr.base, stack = this.stack;
        let pc = fr.pc, sp = this.sp, ip = pc;
        try {
          for (;;) {
            ip = pc;
            // ---- stop conditions, evaluated at the boundary before instruction `pc`
            if (mode !== 0 && (executed > 0 || ctl.allowStart)) {
              if (mode === MODE.CONT) { if (bps !== null && proto.stmt[pc] && !proto.lib && bps.has(proto.lines[pc])) { fr.pc = pc; this.sp = sp; return 'break'; } }
              else {
                const d = frames.length;
                if (d < depth0 && !proto.lib) { fr.pc = pc; this.sp = sp; return 'stop'; }
                if (mode !== MODE.OUT && proto.stmt[pc] && !proto.lib && (mode === MODE.IN || d <= depth0)) { fr.pc = pc; this.sp = sp; return 'stop'; }
              }
            }
            if (executed >= max) { fr.pc = pc; this.sp = sp; return 'max'; }
            if (this.steps === this.recMax && rec) { fr.pc = pc; this.sp = sp; this._record(fr.fn, pc, frames.length); }
            if (this.gcAuto && heap.objs.size >= this.gcLimit) { this.sp = sp; const cyc = new GCCycle(this); this._afterGC(cyc.finish()); }
            executed++; this.steps++;
            if (this.steps > o.budget) throw new KernError('Instruction budget exceeded (' + o.budget.toLocaleString('en-US') + ' instructions): is there an infinite loop?', 'BudgetError', true);
            const op = ops[pc++];
            switch (op) {
              case OP.CONST: stack[sp++] = K[A[ip]]; break;
              case OP.NULL: stack[sp++] = null; break;
              case OP.TRUE: stack[sp++] = true; break;
              case OP.FALSE: stack[sp++] = false; break;
              case OP.POP: sp--; break;
              case OP.POPN: sp -= A[ip]; break;
              case OP.DUP: stack[sp] = stack[sp - 1]; sp++; break;
              case OP.DUP2: stack[sp] = stack[sp - 2]; stack[sp + 1] = stack[sp - 1]; sp += 2; break;
              case OP.GET_LOCAL: stack[sp++] = stack[base + A[ip]]; break;
              case OP.SET_LOCAL: stack[base + A[ip]] = stack[sp - 1]; break;
              case OP.GET_CELL: stack[sp++] = heap.objs.get(stack[base + A[ip]].id).v; break;
              case OP.SET_CELL: heap.objs.get(stack[base + A[ip]].id).v = stack[sp - 1]; break;
              case OP.NEW_CELL: this.sp = sp; stack[sp++] = this.newCell(null); break;
              case OP.BOX: this.sp = sp; stack[base + A[ip]] = this.newCell(stack[base + A[ip]]); break;
              case OP.BOX_TOP: this.sp = sp; stack[sp - 1] = this.newCell(stack[sp - 1]); break;
              case OP.REBOX: this.sp = sp; stack[base + A[ip]] = this.newCell(heap.objs.get(stack[base + A[ip]].id).v); break;
              case OP.GET_UPVAL: stack[sp++] = heap.objs.get(fr.cells[A[ip]].id).v; break;
              case OP.SET_UPVAL: heap.objs.get(fr.cells[A[ip]].id).v = stack[sp - 1]; break;
              case OP.GET_GLOBAL: {
                const v = this.globals[A[ip]];
                if (v === undefined) throw new KernError("Cannot access '" + this.program.globals[A[ip]].name + "' before it is defined", 'ReferenceError');
                stack[sp++] = v; break;
              }
              case OP.SET_GLOBAL:
                if (this.globals[A[ip]] === undefined) throw new KernError("Cannot assign to '" + this.program.globals[A[ip]].name + "' before it is defined", 'ReferenceError');
                this.globals[A[ip]] = stack[sp - 1]; break;
              case OP.DEF_GLOBAL: this.globals[A[ip]] = stack[--sp]; break;
              case OP.GET_BUILTIN: stack[sp++] = this.builtins[A[ip]]; break;

              case OP.ADD: {
                const b = stack[--sp], a = stack[sp - 1];
                if (typeof a === 'number' && typeof b === 'number') stack[sp - 1] = a + b;
                else if (typeof a === 'string' || typeof b === 'string') {
                  const s = (typeof a === 'string' ? a : this.str(a)) + (typeof b === 'string' ? b : this.str(b));
                  if (s.length > B.MAX_STR) throw new KernError('String too long (limit ' + B.MAX_STR + ' characters)');
                  stack[sp - 1] = s;
                } else throw new KernError('Cannot add ' + this.typeName(a) + ' and ' + this.typeName(b) + ": '+' needs two numbers or at least one string", 'TypeError');
                break;
              }
              case OP.SUB: case OP.MUL: case OP.DIV: case OP.MOD: case OP.POW: {
                const b = stack[--sp], a = stack[sp - 1];
                if (typeof a !== 'number' || typeof b !== 'number') {
                  const sym = op === OP.SUB ? '-' : op === OP.MUL ? '*' : op === OP.DIV ? '/' : op === OP.MOD ? '%' : '**';
                  throw new KernError("Operator '" + sym + "' needs two numbers, got " + this.typeName(a) + ' and ' + this.typeName(b), 'TypeError');
                }
                if (op === OP.SUB) stack[sp - 1] = a - b;
                else if (op === OP.MUL) stack[sp - 1] = a * b;
                else if (op === OP.POW) stack[sp - 1] = Math.pow(a, b);
                else { if (b === 0) throw new KernError(op === OP.DIV ? 'Division by zero' : 'Modulo by zero', 'ZeroDivisionError'); stack[sp - 1] = op === OP.DIV ? a / b : a % b; }
                break;
              }
              case OP.NEG: { const a = stack[sp - 1]; if (typeof a !== 'number') throw new KernError("Unary '-' needs a number, got " + this.typeName(a), 'TypeError'); stack[sp - 1] = -a; break; }
              case OP.TONUM: { const a = stack[sp - 1]; if (typeof a !== 'number') throw new KernError("Unary '+' needs a number, got " + this.typeName(a), 'TypeError'); break; }
              case OP.NOT: stack[sp - 1] = !this.truthy(stack[sp - 1]); break;
              case OP.EQ: { const b = stack[--sp]; stack[sp - 1] = this.equals(stack[sp - 1], b); break; }
              case OP.NE: { const b = stack[--sp]; stack[sp - 1] = !this.equals(stack[sp - 1], b); break; }
              case OP.LT: case OP.LE: case OP.GT: case OP.GE: {
                const b = stack[--sp], a = stack[sp - 1];
                if (!((typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string')))
                  throw new KernError('Cannot compare ' + this.typeName(a) + ' with ' + this.typeName(b) + ': both sides must be numbers or both strings', 'TypeError');
                stack[sp - 1] = op === OP.LT ? a < b : op === OP.LE ? a <= b : op === OP.GT ? a > b : a >= b;
                break;
              }
              case OP.TYPEOF: stack[sp - 1] = this.typeName(stack[sp - 1]); break;

              case OP.JMP: pc = A[ip]; break;
              case OP.JMPF: if (!this.truthy(stack[--sp])) pc = A[ip]; break;
              case OP.JMPF_KEEP: if (!this.truthy(stack[sp - 1])) pc = A[ip]; else sp--; break;
              case OP.JMPT_KEEP: if (this.truthy(stack[sp - 1])) pc = A[ip]; else sp--; break;
              case OP.JMPNN_KEEP: if (stack[sp - 1] !== null) pc = A[ip]; else sp--; break;

              case OP.CALL: {
                const argc = A[ip], b = sp - argc - 1;
                fr.pc = pc; this.sp = sp;
                this._call(stack[b], argc, null, b);
                continue outer;
              }
              case OP.CALL_METHOD: {
                const argc = A[ip], name = K[Bb[ip]], b = sp - argc - 1, recv = stack[b];
                fr.pc = pc; this.sp = sp;
                const ro = this.obj(recv);
                if (ro && (ro.t === 'object')) {
                  let m = ro.props.get(name);
                  if (m === undefined) m = this.findMethod(ro.cls, name);
                  if (m === undefined || m === null) throw new KernError("Object has no method '" + name + "'", 'TypeError');
                  this._call(m, argc, recv, b);
                } else if ((ro && ro.t === 'array') || typeof recv === 'string') {
                  const m = this.methodTable[typeof recv === 'string' ? 'string' : 'array'][name];
                  if (!m) throw new KernError((typeof recv === 'string' ? 'String' : 'Array') + " has no method '" + name + "'", 'TypeError');
                  if (m instanceof Lib) { stack.splice(b, 0, null); this.sp = sp + 1; this._call(m, argc + 1, null, b); }
                  else { const r = m.fn(this, stack.slice(b, sp)); this.sp = b; stack[this.sp++] = r === undefined ? null : r; }
                } else if (ro && ro.t === 'class') {
                  throw new KernError("Class '" + ro.name + "' has no static method '" + name + "' (call methods on instances)", 'TypeError');
                } else throw new KernError("Cannot call method '" + name + "' on " + this.typeName(recv), 'TypeError');
                continue outer;
              }
              case OP.NEW: {
                const argc = A[ip], b = sp - argc - 1, c = stack[b];
                fr.pc = pc; this.sp = sp;
                const co = this.obj(c);
                if (co && co.t === 'class') {
                  const inst = this.newObject(new Map(), c), ctor = this.findMethod(c, 'constructor');
                  if (ctor) {
                    this._call(ctor, argc, inst, b);
                    this.frames[this.frames.length - 1].ctor = true;
                  } else { this.sp = b; stack[this.sp++] = inst; }
                } else if (c instanceof Native) this._call(c, argc, null, b);
                else throw new KernError("'new' needs a class, got " + this.typeName(c), 'TypeError');
                continue outer;
              }
              case OP.RET: {
                let v = stack[--sp];
                if (fr.ctor) { v = stack[fr.base]; const bo = v instanceof Ref ? heap.objs.get(v.id) : null; if (bo && bo.t === 'cell') v = bo.v; }
                frames.pop();
                sp = fr.base;
                if (!frames.length) { this.sp = sp; this.status = 'done'; fr.pc = pc; this.result = v; return 'done'; }
                stack[sp++] = v; this.sp = sp;
                continue outer;
              }
              case OP.CLOSURE: {
                const pr = P[A[ip]], cells = new Array(pr.upvals.length);
                for (let i = 0; i < cells.length; i++) { const u = pr.upvals[i]; cells[i] = u.local ? stack[base + u.idx] : fr.cells[u.idx]; }
                this.sp = sp;
                stack[sp++] = this.alloc({ t: 'closure', fn: A[ip], cells, home: fr.home });
                break;
              }
              case OP.CLASS: {
                const name = K[A[ip]]; let sup = null;
                if (Bb[ip]) {
                  sup = stack[--sp]; const so = this.obj(sup);
                  if (!so || so.t !== 'class') throw new KernError("A class can only extend another class, got " + this.typeName(sup), 'TypeError');
                }
                this.sp = sp; stack[sp++] = this.alloc({ t: 'class', name, methods: new Map(), sup }); break;
              }
              case OP.METHOD: {
                const m = stack[--sp], cls = stack[sp - 1];
                heap.objs.get(m.id).home = cls; heap.objs.get(cls.id).methods.set(K[A[ip]], m); break;
              }
              case OP.ARRAY: { const n = A[ip]; this.sp = sp; const items = stack.slice(sp - n, sp); sp -= n; this.sp = sp; stack[sp++] = this.newArray(items); break; }
              case OP.OBJECT: {
                const n = A[ip], props = new Map();
                for (let i = sp - 2 * n; i < sp; i += 2) props.set(stack[i], stack[i + 1]);
                sp -= 2 * n; this.sp = sp; stack[sp++] = this.newObject(props); break;
              }
              case OP.TEMPLATE: {
                const n = A[ip]; let s = '';
                for (let i = sp - n; i < sp; i++) s += typeof stack[i] === 'string' ? stack[i] : this.str(stack[i]);
                if (s.length > B.MAX_STR) throw new KernError('String too long (limit ' + B.MAX_STR + ' characters)');
                sp -= n; stack[sp++] = s; break;
              }
              case OP.GET_PROP: {
                const name = K[A[ip]], v = stack[sp - 1];
                if (typeof v === 'string') { if (name === 'length') { stack[sp - 1] = v.length; break; } throw new KernError("Strings have no property '" + name + "' (did you mean to call it as a method?)", 'TypeError'); }
                const ob = this.obj(v);
                if (!ob) throw new KernError("Cannot read property '" + name + "' of " + this.typeName(v), 'TypeError');
                if (ob.t === 'object') {
                  const own = ob.props.get(name);
                  if (own !== undefined) stack[sp - 1] = own;
                  else {
                    const m = this.findMethod(ob.cls, name);
                    if (m) { this.sp = sp; stack[sp - 1] = this.alloc({ t: 'bound', recv: v, method: m }); } else stack[sp - 1] = null;
                  }
                } else if (ob.t === 'array' && name === 'length') stack[sp - 1] = ob.items.length;
                else if (ob.t === 'class' && name === 'name') stack[sp - 1] = ob.name;
                else throw new KernError("Cannot read property '" + name + "' of " + this.typeName(v), 'TypeError');
                break;
              }
              case OP.SET_PROP: {
                const val = stack[--sp], target = stack[sp - 1], ob = this.obj(target);
                if (!ob || ob.t !== 'object') throw new KernError("Cannot set property '" + K[A[ip]] + "' on " + this.typeName(target), 'TypeError');
                ob.props.set(K[A[ip]], val); stack[sp - 1] = val; break;
              }
              case OP.GET_INDEX: {
                const i = stack[--sp], v = stack[sp - 1];
                if (typeof v === 'string') { stack[sp - 1] = typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < v.length ? v[i] : null; break; }
                const ob = this.obj(v);
                if (!ob) throw new KernError('Cannot index into ' + this.typeName(v), 'TypeError');
                if (ob.t === 'array') {
                  if (typeof i !== 'number') throw new KernError('Array index must be a number, got ' + this.typeName(i), 'TypeError');
                  const r = ob.items[i]; stack[sp - 1] = r === undefined ? null : r;
                } else if (ob.t === 'object') {
                  if (typeof i !== 'string' && typeof i !== 'number') throw new KernError('Object key must be a string or number, got ' + this.typeName(i), 'TypeError');
                  const r = ob.props.get(String(i)); stack[sp - 1] = r === undefined ? null : r;
                } else throw new KernError('Cannot index into ' + this.typeName(v), 'TypeError');
                break;
              }
              case OP.SET_INDEX: {
                const val = stack[--sp], i = stack[--sp], target = stack[sp - 1], ob = this.obj(target);
                if (!ob) throw new KernError('Cannot assign into ' + this.typeName(target), 'TypeError');
                if (ob.t === 'array') {
                  if (typeof i !== 'number' || !Number.isInteger(i)) throw new KernError('Array index must be a whole number, got ' + this.fmt(i, 1, 1, true), 'TypeError');
                  if (i < 0 || i > ob.items.length) throw new KernError('Index ' + i + ' is out of range for an array of length ' + ob.items.length + ' (arrays grow with push or by assigning at the end)', 'RangeError');
                  if (i === ob.items.length && i >= B.MAX_ARR) throw new KernError('Array too large (limit ' + B.MAX_ARR + ' items)');
                  ob.items[i] = val;
                } else if (ob.t === 'object') {
                  if (typeof i !== 'string' && typeof i !== 'number') throw new KernError('Object key must be a string or number, got ' + this.typeName(i), 'TypeError');
                  ob.props.set(String(i), val);
                } else throw new KernError('Cannot assign into ' + this.typeName(target), 'TypeError');
                stack[sp - 1] = val; break;
              }
              case OP.SUPER_INVOKE: {
                const argc = Bb[ip], name = K[A[ip]], b = sp - argc - 1, home = this.obj(fr.home);
                fr.pc = pc; this.sp = sp;
                const m = home && home.sup ? this.findMethod(home.sup, name) : null;
                if (!m) {
                  if (name === 'constructor') { this.sp = b; stack[this.sp++] = null; continue outer; }
                  throw new KernError("The parent class has no method '" + name + "'", 'TypeError');
                }
                this._call(m, argc, stack[b], b);
                continue outer;
              }
              case OP.ITER_KEYS: {
                const v = stack[sp - 1], ob = this.obj(v);
                this.sp = sp;
                if (ob && ob.t === 'object') stack[sp - 1] = this.newArray([...ob.props.keys()]);
                else if (ob && ob.t === 'array') stack[sp - 1] = this.newArray(ob.items.map((_, i) => i));
                else throw new KernError("'for ... in' needs an object or array, got " + this.typeName(v), 'TypeError');
                break;
              }
              case OP.FOR_NEXT: {
                const it = stack[sp - 2], i = stack[sp - 1];
                if (typeof it === 'string') { if (i < it.length) { stack[sp++] = it[i]; stack[sp - 2] = i + 1; } else pc = A[ip]; break; }
                const ob = this.obj(it);
                if (!ob || ob.t !== 'array') throw new KernError("'for ... of' needs an array or string, got " + this.typeName(it) + (ob && ob.t === 'object' ? " (use 'for ... in' for object keys)" : ''), 'TypeError');
                if (i < ob.items.length) { const x = ob.items[i]; stack[sp - 1] = i + 1; stack[sp++] = x; } else pc = A[ip];
                break;
              }
              case OP.TRY: fr.tries.push({ pc: A[ip], sp }); break;
              case OP.ENDTRY: fr.tries.pop(); break;
              case OP.THROW: throw new KernThrow(stack[--sp]);
              default: throw new KernError('Internal error: bad opcode ' + op, 'InternalError', true);
            }
          }
        } catch (e) {
          fr.pc = ip; this.sp = Math.min(sp, stack.length);
          let value, name, message;
          if (e instanceof KernThrow) { value = e.value; name = 'Error'; }
          else if (e instanceof KernError) { name = e.kname; message = e.message; if (e.fatal) return this._fail(name, message); }
          else if (e instanceof RangeError) return this._fail('InternalError', 'The VM ran out of host stack: ' + e.message);
          else return this._fail('InternalError', 'Internal VM error: ' + (e && e.message));
          const frameCountAtThrow = this.frames.length, topSnapshot = this.frames.map((f, i) => this.frameLine(f, i === frameCountAtThrow - 1));
          if (e instanceof KernError) { try { value = this.makeError(name, message); } catch (e2) { return this._fail(name, message); } }
          if (!this._unwind(value)) {
            const trace = topSnapshot.slice().reverse(); let pos = null; for (const t of trace) if (!t.lib) { pos = t; break; }
            const text = e instanceof KernError ? message : 'Uncaught ' + this.show(value, 3, 6);
            const nm = e instanceof KernError ? name : (this.obj(value) && this.obj(value).err ? this.obj(value).props.get('name') : 'Error');
            const msg = e instanceof KernError ? text : (this.obj(value) && this.obj(value).err ? this.obj(value).props.get('message') : this.str(value));
            this.error = { name: nm, message: msg, line: pos ? pos.line : 1, col: pos ? pos.col : 1, trace };
            this.status = 'error';
            return 'error';
          }
        }
      }
    }

    // ------------------------------------------------------------------ history: record, snapshot, seek
    _record(fn, pc, depth) {
      const i = this.recMax - this.histBase;
      if (i >= this.o.maxHistory) this._dropOldHistory();
      const j = this.recMax - this.histBase;
      if (j >= this.trPc.length) {
        const n = this.trPc.length * 2, a = new Float64Array(n), b = new Uint16Array(n); a.set(this.trPc); b.set(this.trDepth); this.trPc = a; this.trDepth = b;
      }
      if (this.steps % this.snapEvery === 0 && this.steps !== 0) this._pushSnap();
      this.trPc[j] = fn * PC_SPAN + pc; this.trDepth[j] = depth; this.recMax++;
    }
    _dropOldHistory() {
      const half = this.recMax - this.histBase >> 1, want = this.histBase + half;
      let k = this.snaps.findIndex((s) => s.step >= want);
      if (k < 0) return;
      const keep = this.snaps[k].step, shift = keep - this.histBase;
      this.trPc.copyWithin(0, shift, this.recMax - this.histBase); this.trDepth.copyWithin(0, shift, this.recMax - this.histBase);
      this.histBase = keep; this.snaps = this.snaps.slice(k); this.events = this.events.filter((ev) => ev.step > keep);
    }
    _pushSnap() {
      this.snaps.push(this.snapshot());
      if (this.snaps.length > this.o.maxSnaps) {
        this.snapEvery *= 2;
        this.snaps = this.snaps.filter((s, i) => i === 0 || s.step % this.snapEvery === 0);
      }
    }
    _refreshSnap() { const i = this.snaps.findIndex((s) => s.step === this.steps); if (i >= 0) this.snaps[i] = this.snapshot(); }
    /** Make the current position the head of history: anything recorded beyond it is discarded (a new action was taken in the past). */
    _branch() {
      if (this.steps >= this.recMax) return;
      this.recMax = this.steps;
      this.events = this.events.filter((e) => e.step <= this.steps);
      this.snaps = this.snaps.filter((s) => s.step <= this.steps);
    }

    snapshot() {
      return {
        step: this.steps, status: this.status, error: this.error, sp: this.sp, stack: this.stack.slice(0, this.sp),
        frames: this.frames.map((f) => ({ fn: f.fn, pc: f.pc, base: f.base, cells: f.cells.slice(), tries: f.tries.map((t) => ({ pc: t.pc, sp: t.sp })), home: f.home, ctor: f.ctor })),
        globals: this.globals.slice(), heap: this.heap.snapshot(), outLen: this.out.length, outChars: this.outChars, rng: this.rng, work: this.work,
        gcAuto: this.gcAuto, gcThreshold: this.gcThreshold, gcLimit: this.gcLimit, gcCount: this.gcCount, result: this.result,
      };
    }
    restore(s) {
      this.steps = s.step; this.status = s.status; this.error = s.error; this.sp = s.sp; this.stack = s.stack.slice();
      this.frames = s.frames.map((f) => ({ fn: f.fn, pc: f.pc, base: f.base, cells: f.cells.slice(), tries: f.tries.map((t) => ({ pc: t.pc, sp: t.sp })), home: f.home, ctor: f.ctor }));
      this.globals = s.globals.slice(); this.heap.restore(s.heap);
      this.out.length = s.outLen; this.outChars = s.outChars; this.rng = s.rng; this.work = s.work;
      this.gcAuto = s.gcAuto; this.gcThreshold = s.gcThreshold; this.gcLimit = s.gcLimit; this.gcCount = s.gcCount; this.result = s.result;
      this.lastGC = null;
    }

    get maxStep() { return this.recMax; }
    get minStep() { return this.histBase; }

    /** Jump to exactly `target` steps from the start of history. Deterministic replay from the nearest snapshot. */
    seek(target) {
      target = Math.max(this.histBase, Math.min(this.recMax, Math.floor(target)));
      if (target === this.steps) return;
      if (target > this.steps && this.steps >= this.histBase) { this._replayTo(target); return; }
      let lo = 0, hi = this.snaps.length - 1, best = 0;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (this.snaps[mid].step <= target) { best = mid; lo = mid + 1; } else hi = mid - 1; }
      this.restore(this.snaps[best]);
      this._replayTo(target);
    }
    _replayTo(target) {
      const o = this.o, saved = o.record; o.record = false;
      try {
        for (const ev of this.events) {
          if (ev.step <= this.steps) continue; if (ev.step > target) break;
          this.run(ev.step - this.steps); this._applyEvent(ev);
        }
        if (this.steps < target) this.run(target - this.steps);
      } finally { o.record = saved; }
    }
    _applyEvent(ev) {
      if (ev.type === 'gc') this._afterGC(new GCCycle(this).finish());
      else this._applyCfg(ev.auto, ev.threshold);
    }

    /** Decode the instruction executed in the transition from history state m: {fn, pc, depth}. */
    traceAt(m) { const i = m - this.histBase, v = this.trPc[i]; return { fn: Math.floor(v / PC_SPAN), pc: v % PC_SPAN, depth: this.trDepth[i] }; }
    /** Step back to the previous statement start. over=true skips statements inside deeper calls. Returns the new step. */
    stepBack(over) {
      const here = this.steps;
      let depthNow = here < this.recMax ? this.trDepth[here - this.histBase] : this.frames.length;
      if (this.status !== 'ready' && here >= this.recMax) depthNow = this.trDepth[Math.max(0, here - 1 - this.histBase)] || 1;
      for (let m = here - 1; m >= this.histBase; m--) {
        const t = this.traceAt(m), p = this.program.protos[t.fn];
        if (p.stmt[t.pc] && !p.lib && (!over || t.depth <= depthNow)) { this.seek(m); return m; }
      }
      this.seek(this.histBase); return this.histBase;
    }

    // ------------------------------------------------------------------ debugger-facing helpers
    /** One instruction (or none if finished). */
    stepInstr() { return this.run(1); }
    /** Debugger line step: mode IN / OVER / OUT. */
    stepLine(mode, allowStart) { return this.run(Infinity, { mode, depth0: this.frames.length, allowStart: !!allowStart }); }
    runToBreak(bps) { return this.run(Infinity, { mode: MODE.CONT, depth0: 0, bps }); }

    callStack() {
      const out = [], n = this.frames.length;
      for (let i = 0; i < n; i++) {
        const f = this.frames[i], p = this.program.protos[f.fn], top = i === n - 1;
        const pcRef = top ? f.pc : Math.max(0, f.pc - 1);
        out.push({ index: i, name: p.name, fn: f.fn, pc: f.pc, line: p.lines[pcRef], col: p.cols[pcRef], lib: p.lib, base: f.base, args: this.activeLocals(i).slice(0, p.arity) });
      }
      return out;
    }
    activeLocals(i) {
      const f = this.frames[i], p = this.program.protos[f.fn], out = [];
      for (const d of p.locals) {
        if (d.hidden || !(d.from <= f.pc && f.pc < d.to)) continue;
        let v = this.stack[f.base + d.slot];
        if (d.cell && v instanceof Ref) { const c = this.heap.objs.get(v.id); v = c ? c.v : null; }
        out.push({ name: d.name, slot: d.slot, value: v, cell: d.cell, text: this.show(v, 2, 6) });
      }
      if (p.name !== '<main>' && !p.lib) {
        let t = this.stack[f.base]; if (t instanceof Ref) { const c = this.heap.objs.get(t.id); if (c && c.t === 'cell') t = c.v; }
        if (t !== null && t !== undefined) out.unshift({ name: 'this', slot: 0, value: t, cell: false, text: this.show(t, 2, 6), isThis: true });
      }
      return out;
    }
    /** Operand-stack temporaries of frame i (values above the declared locals). */
    temps(i) {
      const f = this.frames[i], p = this.program.protos[f.fn], top = i === this.frames.length - 1;
      let nl = 1; for (const d of p.locals) if (d.from <= f.pc && f.pc < d.to && d.slot + 1 > nl) nl = d.slot + 1;
      const end = top ? this.sp : this.frames[i + 1].base + 1;
      const out = [];
      for (let k = f.base + nl; k < end; k++) out.push({ slot: k - f.base, value: this.stack[k], text: this.show(this.stack[k], 2, 6) });
      return out;
    }
    globalsView() { return this.program.globals.map((g, i) => ({ name: g.name, kind: g.kind, value: this.globals[i], text: this.globals[i] === undefined ? '(not yet defined)' : this.show(this.globals[i], 2, 6) })); }
    /** The instruction the VM will execute next: {fn, pc, line, col} or null when finished. */
    current() {
      if (!this.frames.length) return null;
      const f = this.frames[this.frames.length - 1], p = this.program.protos[f.fn];
      return { fn: f.fn, pc: f.pc, line: p.lines[f.pc], col: p.cols[f.pc], lib: p.lib };
    }

    /** Heap as a graph: nodes with preview rows, labelled edges, labelled roots. */
    heapGraph() {
      const nodes = [], edges = [], rows = (o) => {
        const r = [];
        if (o.t === 'array') { const n = Math.min(o.items.length, 5); for (let i = 0; i < n; i++) r.push({ k: String(i), v: this.show(o.items[i], 0, 0), ref: o.items[i] instanceof Ref ? o.items[i].id : 0 }); if (o.items.length > n) r.push({ k: '…', v: '+' + (o.items.length - n) + ' more', ref: 0 }); }
        else if (o.t === 'object') { let i = 0; for (const [k, v] of o.props) { if (i++ >= 5) { r.push({ k: '…', v: '+' + (o.props.size - 5) + ' more', ref: 0 }); break; } r.push({ k, v: this.show(v, 0, 0), ref: v instanceof Ref ? v.id : 0 }); } }
        else if (o.t === 'cell') r.push({ k: 'value', v: this.show(o.v, 0, 0), ref: o.v instanceof Ref ? o.v.id : 0 });
        else if (o.t === 'class') { let i = 0; for (const k of o.methods.keys()) { if (i++ >= 4) { r.push({ k: '…', v: '', ref: 0 }); break; } r.push({ k: k + '()', v: '', ref: 0 }); } }
        return r;
      };
      for (const o of this.heap.objs.values()) {
        const label = o.t === 'array' ? 'array' : o.t === 'object' ? (o.err ? 'error' : this.className(o) || 'object') : o.t === 'closure' ? this.program.protos[o.fn].name : o.t === 'class' ? 'class ' + o.name : o.t;
        nodes.push({ id: o.id, type: o.t, label, size: o.t === 'array' ? o.items.length : o.t === 'object' ? o.props.size : 0, rows: rows(o) });
        const add = (ref, label2, kind) => edges.push({ from: o.id, to: ref.id, label: label2, kind: kind || '' });
        switch (o.t) {
          case 'array': o.items.forEach((v, i) => { if (v instanceof Ref) add(v, String(i)); }); break;
          case 'object': for (const [k, v] of o.props) if (v instanceof Ref) add(v, k); if (o.cls) add(o.cls, 'class', 'meta'); break;
          case 'closure': o.cells.forEach((c, i) => add(c, '^' + i, 'cell')); if (o.home) add(o.home, 'home', 'meta'); break;
          case 'cell': if (o.v instanceof Ref) add(o.v, 'value'); break;
          case 'class': for (const [k, v] of o.methods) add(v, k, 'meta'); if (o.sup) add(o.sup, 'extends', 'meta'); break;
          case 'bound': if (o.recv instanceof Ref) add(o.recv, 'this'); if (o.method instanceof Ref) add(o.method, 'method', 'meta'); break;
          default:
        }
      }
      const roots = [], seen = new Set(), addRoot = (label, ref, kind) => { const key = label + '>' + ref.id; if (!seen.has(key) && this.heap.objs.has(ref.id)) { seen.add(key); roots.push({ label, id: ref.id, kind }); } };
      this.globals.forEach((g, i) => { if (g instanceof Ref) addRoot(this.program.globals[i].name, g, 'global'); });
      this.frames.forEach((f, fi) => {
        const p = this.program.protos[f.fn];
        for (const d of p.locals) {
          if (d.hidden || !(d.from <= f.pc && f.pc < d.to)) continue;
          let v = this.stack[f.base + d.slot];
          if (d.cell && v instanceof Ref) { addRoot(p.name + ':' + d.name + ' (cell)', v, 'local'); const c = this.heap.objs.get(v.id); v = c ? c.v : null; }
          if (v instanceof Ref) addRoot((p.name === '<main>' ? '' : p.name + ':') + d.name, v, 'local');
        }
        if (fi === this.frames.length - 1) for (const t of this.temps(fi)) if (t.value instanceof Ref) addRoot('stack', t.value, 'temp');
      });
      return { nodes, edges, roots };
    }

    /** Stable string of the complete machine state, for equality tests. */
    fingerprint() {
      const enc = (v) => (v instanceof Ref ? '@' + v.id : v instanceof Native ? '<n:' + v.name + '>' : v instanceof Lib ? '<l:' + v.name + '>' : typeof v === 'string' ? JSON.stringify(v) : v === undefined ? 'U' : Object.is(v, -0) ? '-0' : String(v));
      const heap = []; for (const o of [...this.heap.objs.values()].sort((a, b) => a.id - b.id)) {
        switch (o.t) {
          case 'array': heap.push(o.id + 'A[' + o.items.map(enc).join(',') + ']'); break;
          case 'object': heap.push(o.id + 'O' + (o.err ? '!' : '') + (o.cls ? enc(o.cls) : '') + '{' + [...o.props].map(([k, v]) => JSON.stringify(k) + ':' + enc(v)).join(',') + '}'); break;
          case 'closure': heap.push(o.id + 'F' + o.fn + '[' + o.cells.map(enc).join(',') + ']' + (o.home ? enc(o.home) : '')); break;
          case 'cell': heap.push(o.id + 'C' + enc(o.v)); break;
          case 'class': heap.push(o.id + 'K' + o.name + (o.sup ? enc(o.sup) : '') + '{' + [...o.methods].map(([k, v]) => k + ':' + enc(v)).join(',') + '}'); break;
          default: heap.push(o.id + 'B' + enc(o.recv) + enc(o.method));
        }
      }
      return [this.steps, this.status, this.sp, this.stack.slice(0, this.sp).map(enc).join(','), this.frames.map((f) => [f.fn, f.pc, f.base, f.cells.map(enc).join(','), f.tries.map((t) => t.pc + '/' + t.sp).join(','), f.home ? enc(f.home) : '', f.ctor].join(':')).join('|'),
        this.globals.map(enc).join(','), heap.join(';'), this.out.join('\n'), this.rng, this.heap.nextId, this.gcLimit, this.error ? this.error.message : ''].join('#');
    }
  }

  /** compile + create in one go for convenience. */
  function create(src, opts) {
    const r = C.compile(src);
    if (!r.ok) return { ok: false, errors: r.errors, vm: null };
    return { ok: true, errors: [], vm: new VM(r.program, opts), program: r.program };
  }

  return { VM, GCCycle, Heap, MODE, create, DEFAULTS };
});
