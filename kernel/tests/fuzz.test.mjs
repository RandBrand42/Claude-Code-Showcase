// Robustness fuzzing: whatever text is thrown at the lexer, parser, compiler and VM, the only acceptable outcomes are a program result or a clean
// Kern error object. Nothing may throw to the host, hang, or return a malformed diagnostic.
import { createRequire } from 'node:module';
import { groups } from './programs.data.mjs';
const require = createRequire(import.meta.url);
const K = require('../js/kern.js');

let pass = 0, fail = 0, cases = 0, runs = 0, compileErrors = 0;
const check = (cond, label, detail) => { if (cond) pass++; else { fail++; if (fail < 25) console.log('FAIL ' + label + (detail ? '  ' + detail : '')); } };
const rng = ((a) => () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; })(2024);
const pick = (a) => a[Math.floor(rng() * a.length)];
const int = (n) => Math.floor(rng() * n);
const SMALL = { budget: 40000, maxOut: 20000, maxHeap: 5000, maxWork: 500000 };

/** Compile (and when it compiles, run) `src`; verify the result shape. Returns {ok, errors, error}. */
function exercise(src, label, opts) {
  cases++;
  const t0 = Date.now();
  let r;
  try { r = K.run(src, Object.assign({}, SMALL, opts)); }
  catch (e) { check(false, label + ': uncaught exception ' + (e && e.stack || e).toString().split('\n').slice(0, 3).join(' | '), JSON.stringify(src.slice(0, 120))); return null; }
  const ms = Date.now() - t0;
  check(ms < 3000, label + ': took ' + ms + 'ms', JSON.stringify(src.slice(0, 80)));
  const lines = src.split('\n').length;
  for (const e of r.errors) {
    check(typeof e.message === 'string' && e.message.length > 0 && Number.isInteger(e.line) && Number.isInteger(e.col) && e.line >= 1 && e.col >= 1 && e.line <= lines + 1,
      label + ': malformed diagnostic ' + JSON.stringify(e), JSON.stringify(src.slice(0, 80)));
  }
  if (r.errors.length) compileErrors++;
  else {
    runs++;
    check(r.ok || (r.error && typeof r.error.message === 'string' && typeof r.error.name === 'string' && Number.isInteger(r.error.line)), label + ': run ended without result or error object', JSON.stringify(r.error));
    check(['done', 'error'].includes(r.vm.status), label + ': VM did not terminate cleanly (' + r.vm.status + ')');
  }
  return r;
}

// ---------------------------------------------------------------- 1. random token soup
const VOCAB = ['let', 'const', 'function', 'return', 'if', 'else', 'while', 'for', 'in', 'of', 'break', 'continue', 'try', 'catch', 'throw', 'class', 'extends', 'new', 'this', 'super', 'true', 'false', 'null', 'typeof',
  'x', 'y', 'foo', 'print', 'len', 'a1', '_z', '0', '1', '42', '3.14', '1e5', '0xff', '"str"', "'s'", '`t${x}`', '`', '"', '/*', '//', '(', ')', '[', ']', '{', '}', ';', ',', '.', ':', '?', '=>', '=', '==', '===', '!=', '<', '>=',
  '+', '-', '*', '/', '%', '**', '&&', '||', '??', '!', '++', '--', '+=', '-=', '&', '|', '#', '@', '\\', '$', '...', '\n', ' '];
for (let i = 0; i < 2500; i++) {
  const n = 1 + int(60); let s = '';
  for (let k = 0; k < n; k++) s += pick(VOCAB) + (rng() < 0.7 ? ' ' : '');
  exercise(s, 'soup#' + i);
}

// ---------------------------------------------------------------- 2. random mutations of valid programs
const valid = []; for (const list of Object.values(groups)) for (const t of list) if (t.out !== undefined) valid.push(t.src);
const mutate = (s) => {
  const kind = int(8), p = int(s.length + 1);
  switch (kind) {
    case 0: return s.slice(0, p) + s.slice(p + 1 + int(3));                       // delete
    case 1: return s.slice(0, p) + pick(VOCAB) + s.slice(p);                      // insert token
    case 2: return s.slice(0, p) + String.fromCharCode(32 + int(95)) + s.slice(p); // insert char
    case 3: { const q = int(s.length + 1); return s.slice(0, Math.min(p, q)) + s.slice(Math.max(p, q)); } // cut a range
    case 4: return s.slice(0, p);                                                 // truncate
    case 5: { const q = int(s.length); return s.slice(0, p) + s.slice(q, q + 1 + int(12)) + s.slice(p); } // duplicate a chunk
    case 6: { const a = int(s.length), b = int(s.length); const ch = s.split(''); [ch[a], ch[b]] = [ch[b], ch[a]]; return ch.join(''); } // swap chars
    default: return s.replace(/[(){}\[\]]/, () => pick(['(', ')', '{', '}', '[', ']', ''])); // flip a bracket
  }
};
for (let i = 0; i < 4000; i++) {
  let s = pick(valid); const m = 1 + int(3);
  for (let k = 0; k < m; k++) s = mutate(s);
  exercise(s, 'mutant#' + i);
}

// ---------------------------------------------------------------- 3. pathological nesting and size
const rep = (s, n) => s.repeat(n);
const deep = {
  'arrays 5000': rep('[', 5000) + rep(']', 5000),
  'parens 5000': rep('(', 5000) + '1' + rep(')', 5000),
  'unary ! 5000': rep('!', 5000) + 'true',
  'unary - 5000': rep('-', 5000) + '1',
  'blocks 5000': rep('{', 5000) + rep('}', 5000),
  'ifs 5000': rep('if (true) { ', 5000) + rep('}', 5000),
  'functions 5000': rep('function f() { ', 5000) + rep('}', 5000),
  'arrows 5000': rep('x => ', 5000) + '1',
  'objects 5000': rep('{a:', 5000) + '1' + rep('}', 5000),
  'calls 5000': 'f' + rep('(', 5000) + rep(')', 5000),
  'chain of + 5000': '1' + rep('+1', 5000),
  'chain of . 5000': 'a' + rep('.b', 5000),
  'chain of [0] 5000': 'a' + rep('[0]', 5000),
  'chain of calls 5000': 'f' + rep('()', 5000),
  'ternary 5000': rep('true ? 1 : ', 5000) + '0',
  'assignment 5000': rep('a = ', 5000) + '1',
  'power 5000': '2' + rep('**2', 5000),
  'templates 2000': rep('`${', 2000) + '1' + rep('}`', 2000),
  'classes 3000': rep('class A { f() { ', 3000) + rep('} }', 3000),
  'try 3000': rep('try { ', 3000) + rep('} catch (e) { }', 3000),
  'for loops 3000': rep('for (;;) { ', 3000) + rep('}', 3000),
  'unclosed everything': rep('([{', 3000),
  'new 5000': rep('new ', 5000) + 'A',
};
for (const [name, src] of Object.entries(deep)) {
  const r = exercise(src, 'deep ' + name);
  if (r && /^(arrays|parens|unary|blocks|ifs|functions|arrows|objects|calls|chain of \+|ternary|assignment|power|templates)/.test(name)) check(r.errors.length > 0, 'deep ' + name + ' is rejected with a diagnostic');
}
// moderately deep code that is legal still works
{
  const r = exercise(rep('[', 40) + '1' + rep(']', 40) + ';', 'legal nesting 40');
  check(r && r.errors.length === 0, 'nesting 40 compiles', r && JSON.stringify(r.errors[0]));
  const r2 = exercise('print(' + rep('(', 60) + '1' + rep(')', 60) + ');', 'legal parens 60'); check(r2 && r2.output === '1', 'parens 60 evaluate');
  const r3 = exercise('print(1' + rep('+1', 150) + ');', 'legal chain 150'); check(r3 && r3.output === '151', 'a 150-term sum evaluates', r3 && r3.output);
}

const huge = {
  'number 100k digits': 'print(' + rep('9', 100000) + ');',
  'exponent': 'print(1e999999, -1e999999);',
  'string 1MB': 'let s = "' + rep('x', 1000000) + '"; print(len(s));',
  'array literal 50k': 'let a = [' + rep('1,', 50000) + '1]; print(len(a));',
  'object literal 20k': 'let o = {' + Array.from({ length: 20000 }, (_, i) => 'k' + i + ':' + i).join(',') + '}; print(len(o));',
  '30k statements': rep('let a = 1;\n', 1).repeat(1) + Array.from({ length: 30000 }, (_, i) => 'a = a + ' + i + ';').join('\n') + 'print(a);',
  'identifier 200k': 'let ' + rep('v', 200000) + ' = 1; print(1);',
  'template 10k parts': 'print(`' + rep('${1}', 10000) + '`);',
  '10k parameters': 'function f(' + Array.from({ length: 10000 }, (_, i) => 'p' + i).join(',') + ') { return 1; } print(f());',
  '5k functions': Array.from({ length: 5000 }, (_, i) => 'function f' + i + '() { return ' + i + '; }').join('\n') + '\nprint(f4999());',
  '10k locals in a function': 'function f() { ' + Array.from({ length: 10000 }, (_, i) => 'let v' + i + ' = ' + i + ';').join(' ') + ' return v9999; } print(f());',
  'long comment': '/*' + rep('x', 500000) + '*/ print(1);',
  'many lines': rep('\n', 200000) + 'print(1);',
};
for (const [name, src] of Object.entries(huge)) exercise(src, 'huge ' + name, { maxHeap: 100000, maxWork: 20000000, budget: 2000000 });

// ---------------------------------------------------------------- 4. grammar-based random programs (mostly valid) to exercise the VM
const VARS = ['a', 'b', 'c', 'd'];
const expr = (d) => {
  if (d <= 0 || rng() < 0.2) return pick([String(int(10)), String(int(100) / 4), '"s' + int(5) + '"', 'true', 'false', 'null', pick(VARS), '[]', '{}', '[1,2,3]', '{x:1,y:[2]}']);
  switch (int(16)) {
    case 0: return '(' + expr(d - 1) + ' + ' + expr(d - 1) + ')';
    case 1: return '(' + expr(d - 1) + ' - ' + expr(d - 1) + ')';
    case 2: return '(' + expr(d - 1) + ' * ' + expr(d - 1) + ')';
    case 3: return '(' + expr(d - 1) + ' / ' + expr(d - 1) + ')';
    case 4: return '(' + expr(d - 1) + pick([' < ', ' == ', ' >= ', ' != ']) + expr(d - 1) + ')';
    case 5: return '(' + expr(d - 1) + pick([' && ', ' || ', ' ?? ']) + expr(d - 1) + ')';
    case 6: return '[' + expr(d - 1) + ', ' + expr(d - 1) + ']';
    case 7: return '{k: ' + expr(d - 1) + ', v: ' + expr(d - 1) + '}';
    case 8: return pick(VARS) + '[' + expr(d - 1) + ']';
    case 9: return pick(VARS) + '.' + pick(['x', 'k', 'length', 'push', 'v']);
    case 10: return pick(['len', 'str', 'num', 'type', 'floor', 'keys', 'copy', 'sum']) + '(' + expr(d - 1) + ')';
    case 11: return '((x) => ' + expr(d - 1) + ')(' + expr(d - 1) + ')';
    case 12: return pick(VARS) + '.' + pick(['push', 'pop', 'map', 'filter', 'slice', 'join', 'sort', 'includes']) + '(' + (rng() < 0.5 ? expr(d - 1) : 'x => x') + ')';
    case 13: return '(' + expr(d - 1) + ' ? ' + expr(d - 1) + ' : ' + expr(d - 1) + ')';
    case 14: return 'typeof ' + expr(d - 1);
    default: return '`${' + expr(d - 1) + '}!`';
  }
};
const stmt = (d) => {
  switch (int(12)) {
    case 0: return pick(VARS) + ' = ' + expr(d) + ';';
    case 1: return 'print(' + expr(d) + ');';
    case 2: return 'if (' + expr(d) + ') { ' + stmt(d - 1) + ' } else { ' + stmt(d - 1) + ' }';
    case 3: return 'for (let i = 0; i < ' + int(6) + '; i++) { ' + stmt(d - 1) + ' ' + stmt(d - 1) + ' }';
    case 4: return 'try { ' + stmt(d - 1) + ' } catch (e) { print(e); }';
    case 5: return 'while (' + expr(d) + ') { ' + stmt(d - 1) + ' break; }';
    case 6: return pick(VARS) + '[' + expr(d) + '] = ' + expr(d) + ';';
    case 7: return 'for (const q of ' + expr(d) + ') { ' + stmt(d - 1) + ' }';
    case 8: return pick(VARS) + '.' + pick(['x', 'k']) + ' = ' + expr(d) + ';';
    case 9: return 'function g' + int(3) + '(p) { return ' + expr(d) + '; }';
    case 10: return 'for (const q in ' + expr(d) + ') { ' + stmt(d - 1) + ' continue; }';
    default: return 'print(g0 ? 1 : 2);';
  }
};
let generated = 0, ranOk = 0;
for (let i = 0; i < 3000; i++) {
  let s = 'let a = 1; let b = [1,2]; let c = {x: 1, k: 2}; let d = "text"; function g0(p) { return p; }\n';
  const n = 1 + int(6);
  for (let k = 0; k < n; k++) s += stmt(3) + '\n';
  const r = exercise(s, 'program#' + i); generated++;
  if (r && r.errors.length === 0) ranOk++;
}
check(ranOk > generated * 0.5, 'most generated programs compile', ranOk + ' / ' + generated);

// ---------------------------------------------------------------- 5. the lexer and highlighter-facing API alone
for (let i = 0; i < 500; i++) {
  let s = ''; for (let k = 0; k < 80; k++) s += String.fromCharCode(int(i % 2 ? 128 : 256)) + (rng() < 0.2 ? pick(VOCAB) : '');
  let ok = true; try { const r = K.tokenize(s, { trivia: true }); ok = r.tokens.length > 0 && r.tokens[r.tokens.length - 1].t === 'eof'; } catch (e) { ok = false; }
  check(ok, 'lexer survives raw character noise #' + i);
}

console.log(`fuzz.test: ${cases} inputs (${runs} executed, ${compileErrors} rejected with diagnostics), ${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
