// Garbage-collector tests: reachability, cycles, stability, the step-by-step collector, and a GC stress run of every language test.
import { createRequire } from 'node:module';
import { groups } from './programs.data.mjs';
const require = createRequire(import.meta.url);
const K = require('../js/kern.js');

let pass = 0, fail = 0;
const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail ? '  ' + detail : '')); } };
const make = (src, opts) => { const r = K.createVM(src, Object.assign({ record: false, gcAuto: false }, opts)); if (!r.ok) throw new Error('compile: ' + JSON.stringify(r.errors)); return r.vm; };
/** Independent reachability: depth-first from the VM roots using only the public heap structure. */
const reachable = (vm) => {
  const seen = new Set(), work = vm.rootRefs().map((r) => r.id);
  while (work.length) { const id = work.pop(); if (seen.has(id)) continue; const o = vm.heap.objs.get(id); if (!o) continue; seen.add(id); vm.heap.children(o, (r) => work.push(r.id)); }
  return seen;
};

// 1. reachable objects survive, garbage goes
{
  const vm = make('let keep = {a:[1,2], b:{c:[3]}}; function f(){ let t=[1,2,3]; let u={x:[9]}; return 5; } f(); f(); let g=[[1],[2]]; g = null; print(keep.b.c[0]);');
  vm.run();
  const before = vm.heap.objs.size, live = reachable(vm);
  check(before > live.size, 'there is garbage before GC', `${before} objs, ${live.size} reachable`);
  const info = vm.userGC();
  check(vm.heap.objs.size === live.size, 'heap equals the reachable set after GC', `${vm.heap.objs.size} vs ${live.size}`);
  check([...live].every((id) => vm.heap.objs.has(id)), 'every reachable object survived');
  check(info.freed.length === before - live.size, 'freed count matches', `${info.freed.length}`);
  check(vm.out.join('') === '3', 'program output unaffected');
  const g2 = vm.userGC(); check(g2.freed.length === 0, 'a second GC frees nothing');
}

// 2. cycles are collected
{
  const vm = make('let a = {}; let b = {peer: a}; a.peer = b; let arr = [a, b]; arr.push(arr); a = null; b = null; arr = null;');
  vm.run(); check(vm.heap.objs.size === 3, 'cyclic garbage exists', String(vm.heap.objs.size));
  vm.userGC(); check(vm.heap.objs.size === 0, 'cycles are collected', String(vm.heap.objs.size));
}
{
  const vm = make('let a = {}; let b = {peer: a}; a.peer = b; b = null;');
  vm.run(); vm.userGC(); check(vm.heap.objs.size === 2, 'a cycle reachable from one root survives', String(vm.heap.objs.size));
}

// 3. closures: cells and closures are traced
{
  const vm = make('function mk(){ let n = 0; return () => { n++; return n; }; } let c = mk(); c(); c(); let tmp = mk(); tmp = null; print(c());');
  vm.run(); const sizeBefore = vm.heap.objs.size; vm.userGC();
  check(vm.out.join('') === '3', 'closure state intact', vm.out.join(''));
  check(vm.heap.objs.size === sizeBefore - 2, 'unreferenced closure and its cell are freed', `${sizeBefore} -> ${vm.heap.objs.size}`);
  vm.userGC(); check(vm.heap.objs.size === sizeBefore - 2, 'stable');
}

// 4. stability under repeated allocation with automatic GC
{
  const vm = make('let keep = []; for (let i = 0; i < 20000; i++) { let t = [i, [i], {v: i}]; if (i % 5000 == 0) keep.push(t); } print(keep.length);', { gcAuto: true, gcThreshold: 64 });
  let peak = 0, status = 'max';
  while (status === 'max') { status = vm.run(500); peak = Math.max(peak, vm.heap.objs.size); }
  check(status === 'done' && vm.out.join('') === '4', 'allocation loop finished', status + ' ' + vm.out.join(''));
  check(peak < 300, 'heap stays bounded while allocating 80000 objects', 'peak ' + peak);
  check(vm.gcCount > 100, 'GC ran many times', 'count ' + vm.gcCount);
  vm.userGC(); check(vm.heap.objs.size <= 14, 'only the kept data remains', String(vm.heap.objs.size));
}

// 5. ids are never reused
{
  const vm = make('let x = [1]; x = null; let y = [1]; y = null; let z = [3];');
  vm.run(); vm.userGC();
  const surviving = [...vm.heap.objs.keys()];
  check(surviving.length === 1 && surviving[0] === 3, 'new objects get fresh ids after others were freed', JSON.stringify(surviving));
}

// 6. incremental collector: mark then sweep, same result as the atomic one
{
  const src = 'let keep = [[1],[2,[3]]]; let junk = {a:[1], b:{c:2}}; junk = null; let more = [4]; more = null;';
  const a = make(src), b = make(src); a.run(); b.run();
  const cyc = a.gcBegin(); const order = []; let step, guard = 0;
  check(cyc.phase === 'mark', 'cycle starts in the mark phase');
  while ((step = cyc.stepMark()) !== null && guard++ < 1000) order.push(step.id);
  check(cyc.phase === 'sweep', 'marking finishes then the phase is sweep');
  check([...cyc.color.values()].every((c) => c === 2), 'every marked object ended black');
  check(order.length === new Set(order).size, 'each object is scanned once');
  const white = [...a.heap.objs.keys()].filter((id) => !cyc.color.has(id));
  const freed = []; while ((step = cyc.stepSweep()) !== null) freed.push(step.id);
  check(JSON.stringify(freed) === JSON.stringify(white), 'sweep frees exactly the white objects', JSON.stringify(freed) + ' vs ' + JSON.stringify(white));
  a.userGC(cyc);
  b.userGC();
  check(a.fingerprint() === b.fingerprint(), 'step-by-step and atomic GC leave identical heaps');
}

// 7. temporaries on the operand stack are roots
{
  const vm = make('print([1,2,3].map(x => [x, [x*2]]).map(p => p[1][0]).join(","));', { gcAuto: true, gcThreshold: 2 });
  vm.run(); check(vm.out.join('') === '2,4,6' && vm.status === 'done', 'GC while temporaries are live', vm.out.join('') + ' ' + (vm.error && vm.error.message));
}

// 8. stress: every language test with an output, rerun with a GC after almost every allocation
{
  let n = 0, bad = 0;
  for (const list of Object.values(groups)) for (const t of list) {
    if (t.out === undefined || t.opts) continue;
    n++;
    const r = K.run(t.src, { gcThreshold: 2 });
    if (r.output !== t.out || !r.ok) { bad++; console.log('FAIL stress: ' + t.name + ' => ' + JSON.stringify(r.output) + ' ' + (r.error ? r.error.message : '')); }
  }
  check(bad === 0, `GC stress run of ${n} programs matches normal output`, bad + ' differ');
}

// 9. the graph reports edges, roots and nodes consistently
{
  const vm = make('class N { constructor(v){ this.v=v; this.next=null; } } let a = new N(1); a.next = new N(2); let arr = [a, a.next];');
  vm.run(); const g = vm.heapGraph(); const ids = new Set(g.nodes.map((n) => n.id));
  check(g.edges.every((e) => ids.has(e.from) && ids.has(e.to)), 'edges connect existing nodes');
  check(g.roots.some((r) => r.label === 'a') && g.roots.some((r) => r.label === 'arr'), 'roots are named after globals', JSON.stringify(g.roots));
  check(g.nodes.some((n) => n.type === 'class') && g.nodes.filter((n) => n.label === 'N').length === 2, 'class and instances appear');
}

console.log(`gc.test: ${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
