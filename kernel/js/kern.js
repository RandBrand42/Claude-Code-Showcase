/* KERNEL - kern.js : the language facade. Kernel.run(src) compiles and executes a program to completion and reports what happened;
 * Kernel.compile / Kernel.VM give the pieces separately (the debugger drives the VM itself). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./lexer.js'), require('./parser.js'), require('./compiler.js'), require('./vm.js'));
  else { root.Kernel = root.Kernel || {}; Object.assign(root.Kernel, factory(root.Kernel.lexer, root.Kernel.parser, root.Kernel.compiler, root.Kernel.vm)); }
})(typeof window !== 'undefined' ? window : globalThis, function (lexer, parser, compiler, vmmod) {
  'use strict';
  /** run(src, opts) -> { ok, errors, output, error, steps, vm }. `error` is a runtime error {name, message, line, col}; `errors` are compile diagnostics. Never throws. */
  function run(src, opts) {
    const r = vmmod.create(src, Object.assign({ record: false }, opts));
    if (!r.ok) return { ok: false, errors: r.errors, output: '', error: null, steps: 0, vm: null };
    let status;
    try { status = r.vm.run(); } catch (e) { return { ok: false, errors: [], output: r.vm.out.join('\n'), error: { name: 'InternalError', message: String(e && e.stack || e), line: 1, col: 1 }, steps: r.vm.steps, vm: r.vm }; }
    return { ok: status === 'done', errors: [], output: r.vm.out.join('\n'), error: r.vm.error, steps: r.vm.steps, vm: r.vm };
  }
  return { run, compile: compiler.compile, disasm: compiler.disasm, tokenize: lexer.tokenize, parse: parser.parse, VM: vmmod.VM, MODE: vmmod.MODE, createVM: vmmod.create, OPS: compiler.OPS };
});
