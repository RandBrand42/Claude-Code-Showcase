/* KERNEL - builtins.js : value classes shared by the VM, the native functions (print, len, push, math, strings, ...), the method tables that let
 * `arr.push(x)` and `"abc".toUpperCase()` resolve to those natives, and a small prelude written in Kern itself (map, filter, reduce, sort, ...).
 *
 * Natives receive (vm, args[]) and return a Kern value. Higher-order helpers live in the prelude instead of in JavaScript, because a native cannot call
 * back into the bytecode VM without breaking single-stepping and time travel: the prelude functions are ordinary bytecode the debugger can step through.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Kernel = root.Kernel || {}; root.Kernel.builtins = factory(); }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /** A reference to a heap object (array, object, closure, cell, class, bound method). Immutable; identity is the id. */
  class Ref { constructor(id) { this.id = id; } }
  class Native { constructor(name, fn) { this.name = name; this.fn = fn; } }
  /** A prelude function: bytecode, but not allocated on the heap (it has no captured variables). */
  class Lib { constructor(name, proto) { this.name = name; this.proto = proto; } }
  /** A runtime error raised by the VM or a native. `fatal` errors (budgets, limits) cannot be caught by try/catch. */
  class KernError extends Error {
    constructor(message, name, fatal) { super(message); this.kname = name || 'RuntimeError'; this.fatal = !!fatal; }
  }

  const MAX_STR = 1000000, MAX_ARR = 1000000;
  const N = [];
  const def = (name, fn) => { N.push({ name, fn }); };
  const err = (m, name) => new KernError(m, name);
  const argNum = (vm, a, i, f) => { if (typeof a[i] !== 'number') throw err(f + '() expects a number for argument ' + (i + 1) + ', got ' + vm.typeName(a[i])); return a[i]; };
  const argStr = (vm, a, i, f) => { if (typeof a[i] !== 'string') throw err(f + '() expects a string for argument ' + (i + 1) + ', got ' + vm.typeName(a[i])); return a[i]; };
  const argArr = (vm, a, i, f) => { const o = vm.obj(a[i]); if (!o || o.t !== 'array') throw err(f + '() expects an array for argument ' + (i + 1) + ', got ' + vm.typeName(a[i])); return o; };
  const checkLen = (n) => { if (n > MAX_ARR) throw err('Array too large (limit ' + MAX_ARR + ' items)'); };
  const checkStr = (s) => { if (s.length > MAX_STR) throw err('String too long (limit ' + MAX_STR + ' characters)'); return s; };
  const idx = (n, len) => { n = Math.trunc(n); if (n < 0) n = Math.max(0, len + n); return Math.min(n, len); };

  // ---- output / types / conversion
  def('print', (vm, a) => { vm.print(a.map((x) => vm.str(x)).join(' ')); return null; });
  def('len', (vm, a) => {
    const v = a[0]; if (typeof v === 'string') return v.length;
    const o = vm.obj(v); if (o && o.t === 'array') return o.items.length; if (o && o.t === 'object') return o.props.size;
    throw err('len() needs a string, array or object, got ' + vm.typeName(v));
  });
  def('type', (vm, a) => vm.typeName(a[0]));
  def('str', (vm, a) => vm.str(a[0]));
  def('num', (vm, a) => { const v = a[0]; if (typeof v === 'number') return v; if (typeof v === 'string') { const t = v.trim(); return t === '' ? NaN : Number(t); } if (typeof v === 'boolean') return v ? 1 : 0; return NaN; });
  def('int', (vm, a) => { const v = typeof a[0] === 'string' ? Number(a[0].trim() || NaN) : a[0]; if (typeof v !== 'number') throw err('int() expects a number or numeric string, got ' + vm.typeName(a[0])); return Math.trunc(v); });
  def('Error', (vm, a) => vm.makeError('Error', a.length ? vm.str(a[0]) : ''));
  def('assert', (vm, a) => { if (!vm.truthy(a[0])) throw err(a.length > 1 ? vm.str(a[1]) : 'Assertion failed', 'AssertionError'); return null; });

  // ---- math
  for (const f of ['floor', 'ceil', 'round', 'abs', 'sqrt', 'sin', 'cos', 'tan', 'atan', 'exp', 'log', 'sign']) def(f, (vm, a) => Math[f](argNum(vm, a, 0, f)));
  def('pow', (vm, a) => Math.pow(argNum(vm, a, 0, 'pow'), argNum(vm, a, 1, 'pow')));
  def('atan2', (vm, a) => Math.atan2(argNum(vm, a, 0, 'atan2'), argNum(vm, a, 1, 'atan2')));
  for (const f of ['min', 'max']) def(f, (vm, a) => {
    let list = a; const o = a.length === 1 ? vm.obj(a[0]) : null;
    if (o && o.t === 'array') list = o.items;
    if (!list.length) throw err(f + '() needs at least one number');
    let r = list[0];
    for (const x of list) { if (typeof x !== 'number') throw err(f + '() expects numbers, got ' + vm.typeName(x)); if (f === 'min' ? x < r : x > r) r = x; }
    return typeof r === 'number' ? r : null;
  });
  def('random', (vm) => vm.rand());
  def('randint', (vm, a) => { const lo = Math.ceil(argNum(vm, a, 0, 'randint')), hi = Math.floor(argNum(vm, a, 1, 'randint')); if (hi < lo) throw err('randint(a, b) needs a <= b'); return lo + Math.floor(vm.rand() * (hi - lo + 1)); });
  def('seed', (vm, a) => { vm.rng = Math.trunc(argNum(vm, a, 0, 'seed')) >>> 0; return null; });

  // ---- arrays
  def('push', (vm, a) => { const o = argArr(vm, a, 0, 'push'); checkLen(o.items.length + a.length - 1); for (let i = 1; i < a.length; i++) o.items.push(a[i]); return o.items.length; });
  def('pop', (vm, a) => { const o = argArr(vm, a, 0, 'pop'); return o.items.length ? o.items.pop() : null; });
  def('shift', (vm, a) => { const o = argArr(vm, a, 0, 'shift'); return o.items.length ? o.items.shift() : null; });
  def('unshift', (vm, a) => { const o = argArr(vm, a, 0, 'unshift'); checkLen(o.items.length + a.length - 1); o.items.unshift(...a.slice(1)); return o.items.length; });
  def('reverse', (vm, a) => { argArr(vm, a, 0, 'reverse').items.reverse(); return a[0]; });
  def('concat', (vm, a) => {
    if (typeof a[0] === 'string') { let s = a[0]; for (let i = 1; i < a.length; i++) s += vm.str(a[i]); return checkStr(s); }
    const items = argArr(vm, a, 0, 'concat').items.slice();
    for (let i = 1; i < a.length; i++) { const o = vm.obj(a[i]); if (o && o.t === 'array') items.push(...o.items); else items.push(a[i]); }
    checkLen(items.length); vm.charge(items.length); return vm.newArray(items);
  });
  def('slice', (vm, a) => {
    const v = a[0];
    if (typeof v === 'string') { const s = idx(a[1] == null ? 0 : argNum(vm, a, 1, 'slice'), v.length), e = idx(a[2] == null ? v.length : argNum(vm, a, 2, 'slice'), v.length); return v.slice(s, Math.max(s, e)); }
    const o = argArr(vm, a, 0, 'slice'), s = idx(a[1] == null ? 0 : argNum(vm, a, 1, 'slice'), o.items.length), e = idx(a[2] == null ? o.items.length : argNum(vm, a, 2, 'slice'), o.items.length);
    vm.charge(e - s); return vm.newArray(o.items.slice(s, Math.max(s, e)));
  });
  def('indexOf', (vm, a) => {
    if (typeof a[0] === 'string') return a[0].indexOf(argStr(vm, a, 1, 'indexOf'));
    const o = argArr(vm, a, 0, 'indexOf'); vm.charge(o.items.length); for (let i = 0; i < o.items.length; i++) if (vm.equals(o.items[i], a[1])) return i; return -1;
  });
  def('includes', (vm, a) => {
    if (typeof a[0] === 'string') return a[0].includes(argStr(vm, a, 1, 'includes'));
    const o = argArr(vm, a, 0, 'includes'); vm.charge(o.items.length); for (const x of o.items) if (vm.equals(x, a[1])) return true; return false;
  });
  def('join', (vm, a) => { const o = argArr(vm, a, 0, 'join'); vm.charge(o.items.length); const sep = a[1] == null ? ',' : argStr(vm, a, 1, 'join'); return checkStr(o.items.map((x) => vm.str(x)).join(sep)); });
  def('range', (vm, a) => {
    let lo = 0, hi, step = 1;
    if (a.length === 1) hi = argNum(vm, a, 0, 'range'); else { lo = argNum(vm, a, 0, 'range'); hi = argNum(vm, a, 1, 'range'); if (a.length > 2) step = argNum(vm, a, 2, 'range'); }
    if (step === 0) throw err('range() step cannot be 0');
    checkLen(Math.ceil((hi - lo) / step)); vm.charge(Math.ceil((hi - lo) / step));
    const out = []; for (let x = lo; step > 0 ? x < hi : x > hi; x += step) out.push(x);
    return vm.newArray(out);
  });
  def('fill', (vm, a) => { const n = argNum(vm, a, 0, 'fill'); checkLen(n); vm.charge(n); return vm.newArray(new Array(Math.max(0, Math.trunc(n))).fill(a.length > 1 ? a[1] : null)); });
  def('copy', (vm, a) => {
    const o = vm.obj(a[0]);
    if (o && o.t === 'array') { vm.charge(o.items.length); return vm.newArray(o.items.slice()); }
    if (o && o.t === 'object') { vm.charge(o.props.size); return vm.newObject(new Map(o.props), o.cls); }
    throw err('copy() needs an array or object, got ' + vm.typeName(a[0]));
  });

  // ---- objects
  const objArg = (vm, a, f) => { const o = vm.obj(a[0]); if (!o || o.t !== 'object') throw err(f + '() expects an object, got ' + vm.typeName(a[0])); return o; };
  def('keys', (vm, a) => {
    const o = vm.obj(a[0]);
    if (o && o.t === 'array') return vm.newArray(o.items.map((_, i) => i));
    return vm.newArray([...objArg(vm, a, 'keys').props.keys()]);
  });
  def('values', (vm, a) => vm.newArray([...objArg(vm, a, 'values').props.values()]));
  def('has', (vm, a) => objArg(vm, a, 'has').props.has(vm.str(a[1])));
  def('remove', (vm, a) => objArg(vm, a, 'remove').props.delete(vm.str(a[1])));

  // ---- strings
  def('upper', (vm, a) => argStr(vm, a, 0, 'toUpperCase').toUpperCase());
  def('lower', (vm, a) => argStr(vm, a, 0, 'toLowerCase').toLowerCase());
  def('trim', (vm, a) => argStr(vm, a, 0, 'trim').trim());
  def('split', (vm, a) => { const s = argStr(vm, a, 0, 'split'); const parts = a.length > 1 ? s.split(argStr(vm, a, 1, 'split')) : [s]; checkLen(parts.length); return vm.newArray(parts); });
  def('startsWith', (vm, a) => argStr(vm, a, 0, 'startsWith').startsWith(argStr(vm, a, 1, 'startsWith')));
  def('endsWith', (vm, a) => argStr(vm, a, 0, 'endsWith').endsWith(argStr(vm, a, 1, 'endsWith')));
  def('replace', (vm, a) => checkStr(argStr(vm, a, 0, 'replace').split(argStr(vm, a, 1, 'replace')).join(argStr(vm, a, 2, 'replace'))));
  def('repeat', (vm, a) => { const s = argStr(vm, a, 0, 'repeat'), n = Math.trunc(argNum(vm, a, 1, 'repeat')); if (n < 0) throw err('repeat() count cannot be negative'); if (s.length * n > MAX_STR) checkStr('x'.repeat(MAX_STR + 1)); vm.charge(s.length * n); return s.repeat(n); });
  def('charAt', (vm, a) => { const s = argStr(vm, a, 0, 'charAt'), i = Math.trunc(argNum(vm, a, 1, 'charAt')); return i >= 0 && i < s.length ? s[i] : ''; });
  def('charCode', (vm, a) => { const s = argStr(vm, a, 0, 'charCodeAt'), i = Math.trunc(argNum(vm, a, 1, 'charCodeAt')); return i >= 0 && i < s.length ? s.charCodeAt(i) : NaN; });
  def('ord', (vm, a) => { const s = argStr(vm, a, 0, 'ord'); return s.length ? s.codePointAt(0) : NaN; });
  def('chr', (vm, a) => { const n = Math.trunc(argNum(vm, a, 0, 'chr')); if (!(n >= 0 && n <= 0x10FFFF)) throw err('chr() needs a code point between 0 and 1114111'); return String.fromCodePoint(n); });
  for (const f of ['padStart', 'padEnd']) def(f, (vm, a) => { const s = argStr(vm, a, 0, f), n = Math.trunc(argNum(vm, a, 1, f)); if (n > MAX_STR) checkStr('x'.repeat(MAX_STR + 1)); const fill = a[2] == null ? ' ' : argStr(vm, a, 2, f); return f === 'padStart' ? s.padStart(n, fill) : s.padEnd(n, fill); });

  const CONSTS = { PI: Math.PI, E: Math.E, INF: Infinity, NAN: NaN };

  /** `value.name(...)` on arrays and strings resolves through these tables to a builtin of the given name. */
  const METHODS = {
    array: { push: 'push', pop: 'pop', shift: 'shift', unshift: 'unshift', slice: 'slice', indexOf: 'indexOf', includes: 'includes', join: 'join', reverse: 'reverse', concat: 'concat',
      map: 'map', filter: 'filter', reduce: 'reduce', forEach: 'forEach', find: 'find', findIndex: 'findIndex', some: 'some', every: 'every', sort: 'sort', copy: 'copy' },
    string: { toUpperCase: 'upper', toLowerCase: 'lower', trim: 'trim', split: 'split', includes: 'includes', indexOf: 'indexOf', startsWith: 'startsWith', endsWith: 'endsWith',
      replace: 'replace', repeat: 'repeat', charAt: 'charAt', charCodeAt: 'charCode', padStart: 'padStart', padEnd: 'padEnd', slice: 'slice', substring: 'slice' },
  };

  /** The prelude. Plain Kern; compiled once, never on the heap, skipped over by the debugger's line stepping. */
  const LIB_SOURCE = `
function map(arr, f) {
  const out = [];
  for (let i = 0; i < len(arr); i++) push(out, f(arr[i], i));
  return out;
}
function filter(arr, f) {
  const out = [];
  for (let i = 0; i < len(arr); i++) { if (f(arr[i], i)) push(out, arr[i]); }
  return out;
}
function reduce(arr, f, init) {
  let acc = init;
  for (let i = 0; i < len(arr); i++) acc = f(acc, arr[i], i);
  return acc;
}
function forEach(arr, f) {
  for (let i = 0; i < len(arr); i++) f(arr[i], i);
  return null;
}
function find(arr, f) {
  for (let i = 0; i < len(arr); i++) { if (f(arr[i], i)) return arr[i]; }
  return null;
}
function findIndex(arr, f) {
  for (let i = 0; i < len(arr); i++) { if (f(arr[i], i)) return i; }
  return -1;
}
function some(arr, f) {
  for (let i = 0; i < len(arr); i++) { if (f(arr[i], i)) return true; }
  return false;
}
function every(arr, f) {
  for (let i = 0; i < len(arr); i++) { if (!f(arr[i], i)) return false; }
  return true;
}
function sum(arr) {
  let total = 0;
  for (const x of arr) total += x;
  return total;
}
function sort(arr, cmp) {
  const n = len(arr);
  if (n < 2) return arr;
  let src = copy(arr);
  let dst = fill(n, null);
  for (let w = 1; w < n; w = w * 2) {
    for (let lo = 0; lo < n; lo = lo + 2 * w) {
      const mid = min(lo + w, n);
      const hi = min(lo + 2 * w, n);
      let i = lo;
      let j = mid;
      let k = lo;
      while (i < mid && j < hi) {
        const right = cmp != null ? cmp(src[i], src[j]) > 0 : src[j] < src[i];
        if (right) { dst[k] = src[j]; j++; } else { dst[k] = src[i]; i++; }
        k++;
      }
      while (i < mid) { dst[k] = src[i]; i++; k++; }
      while (j < hi) { dst[k] = src[j]; j++; k++; }
    }
    const t = src; src = dst; dst = t;
  }
  for (let i = 0; i < n; i++) arr[i] = src[i];
  return arr;
}
`;

  return {
    Ref, Native, Lib, KernError, METHODS, CONSTS, LIB_SOURCE, MAX_STR, MAX_ARR,
    NATIVES: N,
    NATIVE_NAMES: N.map((n) => n.name),
    CONST_NAMES: Object.keys(CONSTS),
  };
});
