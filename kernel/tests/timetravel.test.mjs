// Time-travel tests: seeking to any step must reproduce exactly the state a straight run would have, in any order of moves.
import { createRequire } from 'node:module';
import { groups } from './programs.data.mjs';
const require = createRequire(import.meta.url);
const K = require('../js/kern.js');

let pass = 0, fail = 0;
const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail ? '  ' + detail : '')); } };
const rng = ((a) => () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; })(99);
const mk = (src, opts) => { const r = K.createVM(src, opts); if (!r.ok) throw new Error('compile ' + JSON.stringify(r.errors)); return r.vm; };
/** Reference state after exactly n steps: a fresh VM that never records or seeks. `events` replays user actions at their steps. */
const reference = (src, n, opts, events) => {
  const vm = mk(src, Object.assign({}, opts, { record: false }));
  let at = 0;
  for (const ev of events || []) { if (ev.step > n) break; vm.run(ev.step - at); at = ev.step; if (ev.type === 'gc') vm.userGC(); else vm.setGC(ev.auto, ev.threshold); }
  vm.run(n - at); return vm.fingerprint();
};

const programs = [];
for (const list of Object.values(groups)) for (const t of list) if (t.out !== undefined && !t.opts) programs.push(t);

// tutorial programs get a lighter pass (fewer targets) because some are hundreds of thousands of steps long
const tutorials = require('../js/programs.js').list;
for (const tut of tutorials) {
  if (tut.id === 'mandelbrot') continue;
  const opts = Object.assign({ snapEvery: 64 }, tut.opts), vm = mk(tut.src, opts); vm.run();
  const total = vm.steps; let bad = 0;
  for (let i = 0; i < 6; i++) { const target = i === 0 ? total : Math.floor(rng() * (total + 1)); vm.seek(target); if (vm.fingerprint() !== reference(tut.src, target, opts)) bad++; }
  check(bad === 0, 'tutorial ' + tut.id + ': seek matches a straight run (' + total + ' steps)', bad + ' mismatches');
}
{
  const src = require('../js/programs.js').byId('mandelbrot').src, vm = mk(src, { snapEvery: 256 }); vm.run();
  check(vm.status === 'done' && vm.maxStep === vm.steps && vm.steps > 500000, 'mandelbrot: ' + vm.steps + ' steps recorded');
  let bad = 0; for (const f of [0.5, 0.01, 0.99, 0.3]) { const t = Math.floor(vm.steps * f); vm.seek(t); if (vm.fingerprint() !== reference(src, t, { snapEvery: 256 })) bad++; }
  check(bad === 0, 'mandelbrot: seeking in a half-million-step history is exact');
}

// 1. forward then back: every program, ~10 random targets each, comparing with a straight run
let compared = 0, mismatches = 0;
for (const t of programs) {
  const vm = mk(t.src, { snapEvery: 16, gcThreshold: 16 });
  vm.run();
  const total = vm.steps;
  check(vm.maxStep === total, `${t.name}: maxStep equals total steps`);
  const targets = [0, total, Math.max(0, total - 1)];
  for (let i = 0; i < 8; i++) targets.push(Math.floor(rng() * (total + 1)));
  for (const target of targets) {
    vm.seek(target);
    const want = reference(t.src, target, { snapEvery: 16, gcThreshold: 16 });
    compared++;
    if (vm.fingerprint() !== want) { mismatches++; console.log('FAIL seek mismatch: ' + t.name + ' @' + target + '/' + total); break; }
  }
}
check(mismatches === 0, `seek reproduces a straight run (${compared} comparisons over ${programs.length} programs)`, mismatches + ' mismatches');

// 2. forward N then back N equals the original state
{
  const src = 'function fib(n){ return n<2?n:fib(n-1)+fib(n-2); } let l=[]; for (let i=0;i<8;i++) l.push({v:fib(i), t:[i]}); print(l.length);';
  const vm = mk(src, { snapEvery: 32, gcThreshold: 16 });
  vm.run(700); const fp = vm.fingerprint(), at = vm.steps;
  for (const n of [1, 2, 17, 100, 333]) {
    vm.run(n); check(vm.steps === at + n, 'forward ' + n + ' steps');
    vm.seek(at); check(vm.fingerprint() === fp, 'back ' + n + ' steps restores the state exactly');
  }
}

// 3. random walk of forward/back steps against a straight run
{
  const src = 'class Node { constructor(v){ this.v=v; this.kids=[]; } } function build(d){ const n=new Node(d); if(d>0){ n.kids.push(build(d-1)); n.kids.push(build(d-1)); } return n; } function count(n){ let c=1; for(const k of n.kids) c+=count(k); return c; } const t=build(4); print(count(t)); let s=""; try { null.x; } catch(e) { s=e.name; } print(s);';
  const opts = { snapEvery: 20, gcThreshold: 32 };
  const vm = mk(src, opts); vm.run(); const total = vm.steps;
  check(vm.status === 'done' && vm.out.join('|') === '31|TypeError', 'walk program output', vm.out.join('|'));
  vm.seek(0); let pos = 0, bad = 0;
  for (let i = 0; i < 400; i++) {
    const r = rng();
    if (r < 0.4) pos = Math.min(total, pos + 1 + Math.floor(rng() * 6));
    else if (r < 0.8) pos = Math.max(0, pos - 1 - Math.floor(rng() * 6));
    else pos = Math.floor(rng() * (total + 1));
    if (r < 0.2) { vm.run(Math.max(0, pos - vm.steps)); pos = vm.steps; } else vm.seek(pos);
    if (vm.steps !== pos) { bad++; continue; }
    if (vm.fingerprint() !== reference(src, pos, opts)) { bad++; console.log('FAIL random walk @' + pos); }
  }
  check(bad === 0, 'random walk of 400 moves matches a straight run (' + total + ' steps in program)', bad + ' bad');
}

// 4. console output follows the position
{
  const vm = mk('for (let i=1;i<=5;i++) print("line " + i);', { snapEvery: 8 }); vm.run();
  vm.seek(0); check(vm.out.length === 0, 'no output at step 0');
  let seen = [];
  for (let s = 0; s <= vm.maxStep; s++) { vm.seek(s); seen.push(vm.out.length); }
  check(seen.every((n, i) => i === 0 || n >= seen[i - 1]) && seen[seen.length - 1] === 5, 'output grows monotonically with the step');
  vm.seek(vm.maxStep); check(vm.out.join('|') === 'line 1|line 2|line 3|line 4|line 5', 'full output at the end');
}

// 5. user GC events are part of history
{
  const src = 'let keep = []; for (let i = 0; i < 40; i++) { let t = [i, [i]]; if (i % 10 == 0) keep.push(t); } print(len(keep));';
  const opts = { snapEvery: 25, gcAuto: false };
  const vm = mk(src, opts); vm.run(300); vm.userGC(); vm.run(150); const total = vm.steps;
  const events = [{ step: 300, type: 'gc' }];
  for (const target of [0, 120, 299, 300, 301, 350, total]) {
    vm.seek(target);
    check(vm.fingerprint() === reference(src, target, opts, events), 'event replay @' + target);
  }
  vm.seek(150); vm.userGC();
  check(vm.maxStep === 150, 'an action in the past discards the future', 'maxStep ' + vm.maxStep);
  vm.run(100); vm.seek(60); vm.seek(240);
  check(vm.fingerprint() === reference(src, 240, opts, [{ step: 150, type: 'gc' }]), 'history after branching is consistent');
  vm.setGC(true, 24); vm.run(120);
  const ev2 = [{ step: 150, type: 'gc' }, { step: 250, type: 'cfg', auto: true, threshold: 24 }];
  vm.seek(10); vm.seek(vm.maxStep);
  check(vm.fingerprint() === reference(src, vm.steps, opts, ev2), 'a settings change is replayed too');
}

// 6. history cap and snapshot thinning
{
  const src = 'let t = 0; for (let i = 0; i < 6000; i++) { t += i % 7; } print(t);';
  const opts = { snapEvery: 8, maxHistory: 2000, maxSnaps: 40 };
  const vm = mk(src, opts); vm.run();
  check(vm.minStep > 0 && vm.maxStep === vm.steps, 'old history is dropped past the cap', `min ${vm.minStep} max ${vm.maxStep}`);
  check(vm.maxStep - vm.minStep <= 2000, 'the window respects the cap');
  let ok = true;
  for (const f of [0, 0.3, 0.7, 1, 0.5, 0.01]) {
    const t = vm.minStep + Math.floor((vm.maxStep - vm.minStep) * f); vm.seek(t);
    if (vm.steps !== t || vm.fingerprint() !== reference(src, t, opts)) ok = false;
  }
  check(ok, 'every position inside the window is reproducible');
  check(vm.snaps.length <= 41, 'snapshots are thinned', String(vm.snaps.length));
}

// 7. errors are part of history
{
  const src = 'function f(n){ if (n == 0) { return [1][5].x; } return f(n-1); } print("start"); f(6); print("never");';
  const vm = mk(src, { snapEvery: 8 }); vm.run();
  check(vm.status === 'error' && /Cannot read property 'x' of null/.test(vm.error.message), 'error reached', JSON.stringify(vm.error && vm.error.message));
  const total = vm.steps, fp = vm.fingerprint();
  vm.seek(total - 3); check(vm.status === 'ready' && vm.error === null, 'before the error the program is running again');
  vm.seek(total); check(vm.status === 'error' && vm.fingerprint() === fp, 'forward again reproduces the error state');
  vm.seek(5); vm.run(); check(vm.fingerprint() === fp, 'running on from the past reaches the same end');
}

// 8. statement-level stepping: forward (in / over) and backward
{
  const src = 'function sq(x){\n  let r = x * x;\n  return r;\n}\nlet a = sq(2);\nlet b = sq(3);\nprint(a + b);\n';
  const walk = (mode) => {
    const vm = mk(src, { snapEvery: 16 });
    vm.stepLine(K.MODE.IN, true); const lines = [vm.current().line];
    while (vm.status === 'ready') { vm.stepLine(mode); if (vm.status === 'ready') lines.push(vm.current().line); }
    return { vm, lines };
  };
  const inn = walk(K.MODE.IN), over = walk(K.MODE.OVER);
  check(inn.lines.join() === '5,2,3,5,6,2,3,6,7', 'step in visits the callee body and the call line again after returning', inn.lines.join());
  check(over.lines.join() === '5,6,7', 'step over skips callee bodies', over.lines.join());
  const back = (vm, stepOver) => { vm.seek(vm.maxStep); const ls = []; while (vm.steps > 2) { const before = vm.steps; vm.stepBack(stepOver); if (vm.steps >= before) break; ls.push(vm.current().line); } return ls.join(); };
  check(back(inn.vm, false) === '7,3,2,6,3,2,5', 'step back (into) visits the statements in reverse', back(inn.vm, false));
  check(back(over.vm, true) === '7,6,5', 'step back (over) skips callee bodies', back(over.vm, true));
  const vm = over.vm; vm.seek(vm.maxStep);
  check(vm.status === 'done' && vm.out.join() === '13', 'the final state is still reachable after all that stepping', vm.out.join());
  vm.stepBack(true); vm.stepBack(true); vm.stepBack(true); vm.stepBack(true);
  check(vm.steps === vm.minStep && vm.out.length === 0, 'stepping back past the first statement stops at the start of history', String(vm.steps));
}

console.log(`timetravel.test: ${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
