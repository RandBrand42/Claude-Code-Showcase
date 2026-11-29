// Data-driven language tests: every program in programs.data.mjs is compiled and run; output, compile errors (message + position) and
// runtime errors (name, message, line) are checked exactly.
import { createRequire } from 'node:module';
import { groups } from './programs.data.mjs';
const require = createRequire(import.meta.url);
const K = require('../js/kern.js');

let pass = 0, fail = 0;
const failures = [];
const check = (cond, label, detail) => { if (cond) pass++; else { fail++; failures.push(label + (detail ? '\n      ' + detail : '')); } };

let total = 0;
for (const [group, list] of Object.entries(groups)) {
  for (const t of list) {
    total++;
    const label = `[${group}] ${t.name}`;
    const r = K.run(t.src, t.opts);
    if (t.cerr) {
      const e = r.errors[0];
      check(!r.ok && !!e, label, 'expected a compile error, program ' + (r.ok ? 'ran' : 'failed at runtime: ' + (r.error && r.error.message)));
      if (e) {
        check(e.message.includes(t.cerr.m), label + ' (message)', `got "${e.message}", wanted to contain "${t.cerr.m}"`);
        check(e.line === t.cerr.line && e.col === t.cerr.col, label + ' (position)', `got ${e.line}:${e.col}, wanted ${t.cerr.line}:${t.cerr.col}`);
      }
    } else if (t.errCount) {
      check(r.errors.length === t.errCount, label, `expected ${t.errCount} errors, got ${r.errors.length}: ${JSON.stringify(r.errors.map((e) => e.message))}`);
    } else if (t.rerr) {
      check(r.errors.length === 0, label + ' (compiles)', JSON.stringify(r.errors));
      check(!r.ok && !!r.error, label, 'expected a runtime error but the program finished with output ' + JSON.stringify(r.output));
      if (r.error) {
        check(r.error.message.includes(t.rerr.m), label + ' (message)', `got "${r.error.message}", wanted to contain "${t.rerr.m}"`);
        check(r.error.name === t.rerr.name, label + ' (name)', `got ${r.error.name}, wanted ${t.rerr.name}`);
        check(r.error.line === t.rerr.line, label + ' (line)', `got line ${r.error.line}, wanted ${t.rerr.line}`);
      }
    } else {
      check(r.errors.length === 0 && r.ok, label, r.errors.length ? 'compile error: ' + JSON.stringify(r.errors[0]) : r.error ? 'runtime error: ' + r.error.name + ': ' + r.error.message + ' @' + r.error.line + ':' + r.error.col : 'did not finish');
      check(r.output === t.out, label + ' (output)', `got ${JSON.stringify(r.output)}\n      wanted ${JSON.stringify(t.out)}`);
    }
  }
}
check(total >= 100, 'at least 100 programs', 'only ' + total);

// the tutorial programs shipped in the picker must all run (one of them fails on purpose)
const P = require('../js/programs.js');
for (const t of P.list) {
  const r = K.run(t.src, Object.assign({}, t.opts));
  check(r.errors.length === 0, 'tutorial ' + t.id + ' compiles', JSON.stringify(r.errors[0]));
  if (t.expectError) check(!r.ok && !!r.error && r.error.line > 0, 'tutorial ' + t.id + ' ends with its intended error', JSON.stringify(r.error && r.error.message));
  else check(r.ok && r.output.length > 0, 'tutorial ' + t.id + ' runs to completion with output', r.error ? r.error.message : 'no output');
  check(typeof t.tip === 'string' && t.tip.length > 20 && typeof t.title === 'string', 'tutorial ' + t.id + ' has a title and a tip');
}
check(P.list.length >= 8, 'at least eight tutorial programs', String(P.list.length));
const expectOut = { hello: 'Hello, Kernel!', fib: 'fib(10) = 55', closures: '[0, 1, 4]', sorting: '[9, 5, 2, 1]', tree: '[20, 30, 40, 50, 60, 70]' };
for (const [id, tail] of Object.entries(expectOut)) check(K.run(P.byId(id).src).output.includes(tail), 'tutorial ' + id + ' prints ' + tail);
const mb = K.run(P.byId('mandelbrot').src).output.split(String.fromCharCode(10));
check(mb.length === 20 && mb.every((l) => l.length === 56) && /@/.test(mb.join('')), 'mandelbrot prints a 56x20 picture');

if (failures.length) { console.log(failures.join('\n')); }
console.log(`programs.test: ${total} programs + ${P.list.length} tutorials, ${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
