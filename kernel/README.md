# Kernel

### A programming language you can watch run: compiler, bytecode VM, garbage collector and a debugger that goes backwards.

![Kernel mid-recursion: editor, call stack, variables, bytecode, operand stack and the live heap graph](screenshots/hero.png)

## Purpose

Kernel is a complete small language implementation, **Kern**, with a front end that makes every layer of it visible. You write
JavaScript-flavoured code; Kernel lexes, parses, resolves scopes and compiles it to stack bytecode; a virtual machine runs it
on a heap with a real mark-and-sweep garbage collector; and a time-travel debugger lets you step forwards **and backwards** through
the execution while the call stack, locals, bytecode, operand stack and heap graph animate.

It is for anyone who has wondered what a call stack, a closure's upvalue or a garbage collector actually *is*, and for people who like
seeing a whole toolchain written by hand. Everything (lexer, Pratt parser, compiler, VM, GC, history, syntax highlighter, editor,
force-directed graph layout) is plain JavaScript with **zero dependencies, no build step and no network**.

## Feature tour

**The language.** Numbers, strings (with `${}` templates), booleans, `null`, arrays, objects, `let`/`const`, functions, arrow functions,
closures, recursion, `if`/`else`, `while`, `for`, `for...of`, `for...in`, `break`/`continue`, `try`/`catch`/`throw`, classes with
`extends` and `super`, `this`, and a standard library (`print`, `len`, `push`, `keys`, math, string methods, `map`/`filter`/`reduce`/`sort`...).
The higher-order helpers are written *in Kern* (a prelude), so the debugger steps through them like any other bytecode.
Errors carry precise `line:col` positions and suggestions ("Undefined variable 'tot'. Did you mean 'total'?").

**The debugger.**

![The call stack growing during Fibonacci recursion, with the bytecode and operand stack beside it](screenshots/call-stack.png)

- Run, pause, step into / over / out, **step back**, single-instruction forward/back, run to breakpoint, and a speed slider from 1 instruction/s to full speed.
- A **timeline** you can scrub: any state in the run is reproduced exactly (snapshots plus deterministic replay).
- An **animated call stack** (frames push and pop), **locals and globals** (changed values flash), a **bytecode panel** lit up instruction by instruction with the **operand stack** beside it, and a console that un-prints when you go back.
- Click the gutter (or press `F9`) for breakpoints; runtime errors stop at the failing instruction with a squiggle, a tooltip and the call trace.

**The heap and the garbage collector.**

![The collector mid-sweep: reachable objects teal, unreached ones dashed and dim](screenshots/garbage-collector.png)

Every array, object, closure, class and captured-variable "cell" lives on a VM heap and appears as a card in a force-directed graph. New objects pulse in;
freed objects fall away as red ghosts. **Collect** runs the collector step by step: roots are shaded, the mark phase turns objects amber then teal as they are scanned,
and the sweep frees the white ones one at a time. The collector also runs automatically when the heap reaches a threshold you can change.
The collection is recorded in history, so it replays when you scrub across it.

**Editor and errors.**

![Live squiggles and a message bar while typing; the machine panels dim until the program compiles again](screenshots/editor-errors.png)

A native `<textarea>` over a token-driven highlighter (the same lexer the compiler uses), live diagnostics, auto-indent, `Ctrl+/` comments, per-program saved edits.

![A runtime error stops at the instruction, with the thrown error object on the heap](screenshots/runtime-error.png)

**Nine tutorial programs** (picker, top left): hello, linked list and tree, Fibonacci recursion, closures and upvalues, a garbage factory,
an ASCII Mandelbrot (700,000 instructions), exceptions, sorting and class inheritance. The first visit starts one running by itself.

**Phone layout.** Under 900 px the panels become tabs (Code, Output, Stack, Bytecode, Heap) with a compact transport bar.

![Phone layout at 390px](screenshots/mobile.png)

## Run it

Double-click `index.html`. No install, no server. (Optional: `python -m http.server` in the repo root.)
Tests: `node kernel/tests/programs.test.mjs` (and the other `*.test.mjs`), or `npm test -- kernel` from the repo root.

## Controls and keyboard shortcuts

| Action | Keys |
|---|---|
| Run / pause | `F5`, `Space`, `Ctrl+Enter` |
| Step into / over / out | `F11` or `S` / `F10` or `N` / `Shift+F11` or `O` |
| Step back one statement | `Alt+Left` or `B` |
| Back / forward one instruction | `Alt+Shift+Left` or `,` / `Alt+Shift+Right` or `.` |
| Restart at the first statement | `Alt+R` or `R` (`Home`); `End` jumps to the last step |
| Breakpoint on the caret line | `F9` (or click the gutter) |
| Collect garbage (animated) | `G` or `Alt+G` |
| Slower / faster | `[` / `]` |
| Panels on a phone | `1`-`5` |
| Help / leave the editor | `?` / `Esc` |
| Heap graph | drag = pan, drag a card = pin it, wheel = zoom, double-click = fit, hover = value |

## How it works

| File | Role |
|---|---|
| `js/lexer.js` | Tokens with line/col, never throws; handles `${}` templates by recording expression ranges |
| `js/parser.js` | Recursive descent + Pratt expressions, statement-level error recovery, nesting and height limits |
| `js/compiler.js` | Resolver (scopes, captured-variable analysis, compile errors) and bytecode generator; `disasm` |
| `js/builtins.js` | Value classes, native functions, method tables, and the Kern prelude (`map`, `sort`...) |
| `js/vm.js` | The VM loop, heap, `GCCycle` (steppable mark and sweep), snapshots, event log and seek |
| `js/kern.js` | `Kernel.run(src)` facade used by the tests |
| `js/highlight.js`, `editor.js`, `graph.js`, `app.js`, `programs.js` | Highlighter, editor, heap graph, debugger UI, tutorials |

**Closures.** The resolver finds variables captured by inner functions. Those live in heap *cells* created when their scope is entered; a closure holds the cells,
so loops get a fresh cell per iteration and the graph shows `closure -> cell -> value`. Un-captured locals stay on the stack.
**Calling convention.** Slot 0 of every frame is `this`; arguments, locals and operand temporaries follow. Natives never call back into the VM (that would break stepping), which is why higher-order helpers are Kern code.
**Time travel.** The VM is deterministic, even its PRNG. History is a per-instruction trace of `(function, pc)` plus periodic copy-on-snapshot of stack, frames, globals and heap. Seeking restores the nearest snapshot and replays.
User actions that change state (a manual collection, GC settings) are logged as events at their step and replayed. Acting in the past discards the future. History is capped (4M steps, snapshots thinned) and old history is dropped from the front.
**Limits so nothing hangs:** 20M instructions, 1000 call frames, 300k heap objects, 400k output characters, 1M-character strings and arrays, and a work budget for natives. They produce ordinary Kern errors (budget errors cannot be caught).
**Stepping.** A "step" is a statement; `stmt` flags in the bytecode mark statement starts; built-in (prelude) frames are skipped by line stepping.

## Mock data

There is no data beyond the tutorial programs, which are written for the app. The only randomness is `random()`, a seeded PRNG that is part of the VM state.

## Design notes

Instrument-panel look: ink `#05080c`, phosphor teal `#35f2c2` for live state, amber `#ffb547` for the execution pointer and keywords, violet for the collector and bytecode,
rose for errors. Panels have corner reticles, uppercase micro-labels and LED status. System font stacks only (Cascadia/Consolas mono, Segoe UI). Motion has a job:
frames push in, values flash when they change, bytecode rows afterglow, objects pulse on allocation, the GC colours spread. `prefers-reduced-motion` removes it.

## Limitations and ideas

- No `finally`, `switch`, destructuring, spread/rest, default parameters, getters/setters, static members or class fields; `x.y++` returns the new value (postfix on properties behaves like prefix).
- Strings are immutable primitives, not heap objects, so they are not in the graph. Objects have string keys only.
- Named function expressions cannot refer to themselves by name.
- History beyond 4M steps drops the oldest part; very large heaps (thousands of objects) make the graph slow.
- Ideas: watch expressions, a heap diff between two steps, source maps for the prelude, a generational collector view.

## Post-Creation Summary

**Plan.** Build the engine first as pure, testable modules (lexer, parser, resolver and compiler, VM with heap, GC and history), prove it with tests, then wrap the front end around it.
**Phases.** (1) Lexer/parser/compiler/VM and a 240-program language test. (2) Heap, steppable GC, snapshots and seek, with GC and time-travel tests. (3) Fuzzing. (4) UI: editor, panels, graph layout, GC animation, mobile. (5) Visual rounds and docs.
**Decisions.** Captured variables live in cells (simple closures, snapshot-friendly and visible in the graph); history is deterministic replay from snapshots rather than copy-on-write structures; helpers like `map` and `sort` are bytecode, not natives, so the debugger and replay stay uniform;
ids are never reused so graph nodes keep identity; GC runs atomically inside the VM but the UI can drive the same collector one step at a time.
**Problems and fixes.** The `.top` class collided between the page header and stack frames (inflated frames); fixed by renaming. Deep stacks hid the newest frame, so frames switch to a dense layout. Operand-stack chips stretched their column until it was clipped.
**Verified (actually run).** `node kernel/tests/*.test.mjs`: 244 language programs (output, compile-error message and position, runtime-error name/message/line) plus 9 tutorials; 28 GC checks (reachability, cycles, stability over 80,000 allocations, step-by-step equals atomic, a stress rerun of every program with a collection after almost every allocation);
219 time-travel checks (seek equals a straight run on every program, forward-N-back-N, a 400-move random walk, events, history cap, error states, half-million-step history); a fuzz test of 9,539 inputs (token soup, 4,000 mutations, 5,000-level nesting, huge literals, generated programs) with no host exception or hang.
Browser: headless Edge via `tools/browse.mjs`, scripted with real mouse clicks and key presses (load tutorials, step in/over/out/back, scrub the timeline, breakpoints, run, collect, type code with errors, F-keys, Alt-combos, help overlay), 0 console errors in every run, at 1440 px (reviewed visually also at 1024, 2560 and 390 px mobile; 1920 px only checked for console errors). Six visual review rounds.
**Not verified.** Real touch gestures (mobile was emulated with mouse clicks), screen readers, browsers other than Edge/Chromium, heap graphs beyond a few hundred objects, and behaviour with the system forced-colors mode.
In this environment the harness's first screenshot of any page (also Parlor) comes out wrapped; the curated screenshots were taken after a warm-up capture.
**Size.** Files: see the list above; about 4,900 lines (engine 2,650 lines across 7 files, UI 1,500, tests 800).
