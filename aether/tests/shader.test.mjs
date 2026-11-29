// Aether - static checks on the GLSL sources: they must stay in lock-step with the JS reference maths.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const M = require('../js/math.js'), C = require('../js/cpu.js'), S = require('../js/scene.js'), SH = require('../js/shader.js');
let pass = 0, fail = 0;
const check = (name, ok, info = '') => { if (ok) pass++; else { fail++; console.log('  FAIL ' + name + ' ' + info); } };

// 1. numeric constants shared by the CPU tracer and the kernel
const def = (src, name) => { const m = new RegExp('#define ' + name + ' +([0-9.eE+-]+)').exec(src); return m ? parseFloat(m[1]) : NaN; };
const T = SH.TRACE;
const pairs = { MIN_ALPHA: M.MIN_ALPHA, COAT_ALPHA: M.COAT_ALPHA, FAVG: M.FAVG, TMIN: C.CONST.TMIN, EPS: C.CONST.EPS, PLANE_MAX: C.CONST.PLANE_MAX, GLASS_MAX: C.CONST.GLASS_MAX, FOG: C.CONST.FOG, MAXOBJ: S.MAX_OBJ };
for (const [k, v] of Object.entries(pairs)) check('GLSL #define ' + k + ' = JS value ' + v, def(T, k) === v, 'glsl ' + def(T, k));

// 2. every shader balances its braces/parentheses and starts with #version 300 es
for (const [name, src] of Object.entries(SH)) {
  const code = src.replace(/\/\/.*$/gm, '');
  const bal = (a, b) => (code.split(a).length - 1) === (code.split(b).length - 1);
  check(name + ': balanced {} () []', bal('{', '}') && bal('(', ')') && bal('[', ']'));
  check(name + ': #version 300 es', src.startsWith('#version 300 es'));
}

// 3. every uniform the renderer touches is declared by some shader (a renamed uniform would silently become a no-op)
const declared = new Set();
for (const src of Object.values(SH)) for (const m of src.matchAll(/uniform\s+[\w\d]+\s+([^;]+);/g)) for (const n of m[1].split(',')) declared.add(n.trim().replace(/\[.*\]/, ''));
const used = new Set([...fs.readFileSync(new URL('../js/renderer.js', import.meta.url), 'utf8').matchAll(/\bu\.(u[A-Z]\w*)/g)].map((m) => m[1]));
for (const n of used) check('uniform ' + n + ' is declared in GLSL', declared.has(n));
check('renderer sets ' + used.size + ' uniforms', used.size > 30);

// 4. object-type ids agree between scene.js and the kernel's dispatch (0 sphere,1 box,2 plane,3 roundbox,4 torus,5 blob,6 quad)
const ids = [S.TYPE.sphere, S.TYPE.box, S.TYPE.plane, S.TYPE.roundbox, S.TYPE.torus, S.TYPE.blob, S.TYPE.quad].join('');
check('type ids are 0..6 in the documented order', ids === '0123456');
check('kernel dispatches on ty == 0,1,2,3,4,6', /ty == 0/.test(T) && /ty == 1/.test(T) && /ty == 2/.test(T) && /ty == 3/.test(T) && /ty == 4/.test(T) && /ty == 6/.test(T));

console.log(`shader.test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
