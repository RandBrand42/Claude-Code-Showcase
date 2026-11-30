# Round 4 plan: polish the nine apps, then add six new flagships

Written 2026-11-29 by Claude Opus 5.5 for implementation by Claude Sonnet 5.5 (High effort). Work top to bottom.
Commit and push after each numbered item, so a stop at any point leaves a working, documented suite.

## Status (updated after implementation)

- **A1 done** (`npm test`). **A2 and A3 done** (gallery copy, New ribbon, header artefact explained). A4 to A7 done in Round 6 (see CHANGELOG); A8 resolved: the README already leads with the apps (section 2) and keeps the history in the section 5 appendix, so the Parlor entry and counts were refreshed instead of restructuring.
- **B1 expanded and done as "Parlor"**: the chess app became a six-game room (chess, checkers, blackjack, poker, solitaire, slots) at the user's request. **B2 to B6 (Gridline, Kernel, Loom, Terra, Aether) are done**, each built by its own agent and re-verified before committing; see CHANGELOG, Round 5.

## Ground rules (unchanged from earlier rounds)

- Zero dependencies, no build step, classic `<script>` tags (so `file://` works), one global namespace per app.
- Mock data only. No sign-in to any service, no API keys. Public no-key APIs only where an app already uses them (Atmos).
- Every app ships with `app.json`, a README (purpose, feature tour, how it works, **what was and was not verified**),
  screenshots, the shared `assets/showcase-nav.js` back link, and works at phone width.
- Verify with `tools/browse.mjs` (0 console errors), plus unit tests for any engine logic. Never claim something was
  checked if it was not; say what was not checked.
- After each app: `node tools/build-registry.mjs`, regenerate thumbnails (`npm run thumbs`), update `CHANGELOG.md`
  and the root README, commit, push.

## Health check (done 2026-11-29)

All nine apps load in headless Edge with **0 console errors**; the gallery renders at desktop and phone width.
The only warnings are software-GL notices in Fluxfield and Infinitum (a `readPixels` stall from Fluxfield's
test hook `readback()`, which the harness calls; real users do not hit it). Nothing is broken. What follows is polish.

## Part A: improvements to existing apps (about 20% of the budget)

| # | App | Improvement | Why | Done when |
|---|---|---|---|---|
| A1 | Suite | `tools/smoke.mjs` + `npm test`: loads every app from `registry.js`, asserts 0 console errors, runs every unit-test file, prints one table. | Every check so far was ad hoc. New apps need a one-command regression gate. | `npm test` passes and is documented in `docs/BUILD-STANDARDS.md` |
| A2 | Gallery | Hero copy is stale: "Built end-to-end in a single session" and "entirely in your browser" are no longer true (four rounds; Atmos calls live APIs). Replace with accurate wording. Add category filter chips (Visual, Audio, Games, Productivity, Data, Engines) and a "New" ribbon driven by an `added` date in `app.json`, ready for 15 apps. | Accuracy; 15 cards need navigation. | Copy reviewed; filters work by keyboard and touch |
| A3 | Gallery | A full-page screenshot showed the header and background repeated at the bottom of the hero. Confirm whether this is a harness capture artefact or a real `position`/background bug, and fix if real. | Possible visual bug, unconfirmed. | Explained in CHANGELOG either way |
| A4 | Resonance | Fix genre-switch dissonance **without needing to hear it**: add a consonance checker to `tests/verify.html` that, for every song x style x step, measures the interval between melody note and the sounding chord/bass and flags minor 2nds, minor 9ths and tritones on strong beats. Then fix the causes in `styles.js` (likely: chord stacks voiced against a melody note outside the chord, blues scale snapping, and transposed bass lines). Target: zero strong-beat clashes. | User heard dissonance. This makes it measurable. | Checker reports 0 strong-beat clashes across 12 songs x 15 styles; README explains the method |
| A5 | Resonance | Replace the deprecated `ScriptProcessorNode` recorder with an `AudioWorklet` (inline blob module), keeping the old path as fallback. | Deprecated API; can glitch on busy pages. | WAV export still byte-valid (header check) |
| A6 | Mnemo | Move note storage from `localStorage` (about 5 MB, images embedded) to IndexedDB with a one-time migration; keep `localStorage` as fallback. | Real notebooks outgrow 5 MB. | Migration tested with a seeded 8 MB notebook |
| A7 | Atmos | Phone pass on the new scenery (palms, beach, badges wrap); clamp layer cost on phones (fewer glitter points, no lens ghosts under 700 px). | Not checked last round. | Phone screenshots of beach, storm and smoke |
| A8 | Root README | Add a "Round 4" section, refresh the stats table, and trim the historical cost narrative into an appendix so the sell comes first. | It is 779 lines; first-time readers hit history before the apps. | TOC still valid |

Not planned, on purpose: pollen (no free source outside Europe), JMA live warnings (the agency's files were stale when tested; the app already says so).

## Part B: six new flagship apps (about 80% of the budget)

Chosen because each needs **real engineering depth** (a search engine, a compiler, a CRDT, a renderer, a recalculation
graph, a simulation), which earlier model generations could not deliver end to end with tests. All are zero-dependency
and verifiable with automated checks. Build in this order: the first two are the most certain to succeed, the last is the riskiest.

### B1. Gambit: chess with its own engine
- **What you see:** a sculpted board (CSS 3D tilt, soft shadows), drag or click moves, animated captures, a live
  evaluation bar, a principal-variation arrow, a move list with an evaluation graph you can scrub, an opening name
  ("Sicilian Defence: Najdorf"), puzzle mode, and engine-vs-engine at selectable strength.
- **Engine (Web Worker):** 0x88 or bitboard move generator, legal-move filter, iterative deepening alpha-beta with
  quiescence search, transposition table (Zobrist hashing), move ordering (MVV-LVA, killers, history), piece-square tables, time control.
- **Verification:** perft node counts for the standard positions (start position to depth 5 = 4,865,609; "Kiwipete" to depth 4 = 4,085,603)
  as a node test; mate-in-N puzzle suite; FEN/PGN round trip. Mock opening book is a small hand-written table (no copyrighted book files).
- **Risk:** low. **Size:** about 3,000 lines.

### B2. Gridline: a spreadsheet engine
- **What you see:** a fast, beautiful spreadsheet over a mock JPI-style project portfolio (budgets, schedules, vendors, all invented):
  formulas with live autocomplete, coloured reference highlighting, fill handle, freeze panes, conditional formatting,
  sparklines, charts that update as you type, and a pivot panel. Smooth scrolling over 100,000 rows (virtualised rendering).
- **Engine:** tokenizer and Pratt parser for formulas (A1 and range refs, absolute refs, about 60 functions such as SUM, XLOOKUP, IF, INDEX/MATCH,
  SUMIFS, dates), dependency graph with topological recalculation and cycle detection, undo/redo, CSV import/export.
- **Verification:** unit tests for parser and about 60 functions against known values; recalculation-order tests; 100k-row scroll frame timing.
- **Risk:** low to medium. **Size:** about 4,000 lines. **Relevance:** the most business-like app in the suite.

### B3. Kernel: a programming language with a visual debugger
- **What you see:** an editor (syntax highlighting, inline errors), a **step debugger** that animates the call stack, the heap
  as a live object graph, and a mark-and-sweep garbage collector colouring objects as it runs; a bytecode panel lit up
  line by line; a "time travel" slider to step backwards. Ships with tutorial programs (closures, recursion, fractal printer).
- **Engine:** a small JavaScript-like language: lexer, recursive-descent parser to AST, scope resolution, compiler to stack bytecode, VM with
  closures, arrays, objects, first-class functions, exceptions; snapshotting for reverse stepping.
- **Verification:** a test suite of about 100 programs with expected output; fuzz the parser with random programs to check it never crashes the page.
- **Risk:** medium (scope). **Size:** about 4,000 lines.

### B4. Loom: a multiplayer design canvas with no server
- **What you see:** a Figma-like canvas: frames, shapes, a pen tool with editable Bezier curves, text, snapping guides,
  layers panel, smooth zoom. Open it in **two browser tabs and both edit live**, with coloured cursors and presence.
- **Engine:** a CRDT (sequence plus last-writer-wins map, per-property Lamport clocks) synchronised over `BroadcastChannel`, persisted in
  IndexedDB. Offline edits merge on reconnect. Undo is per-user.
- **Verification:** a convergence fuzz test (two to four simulated replicas, thousands of random concurrent operations, random delivery order,
  assert identical final state); real two-tab test in the harness.
- **Risk:** medium. **Size:** about 3,500 lines. Note: "multiplayer" is same-browser only (no server); the README must say so.

### B5. Terra: a procedural planet
- **What you see:** a rotating 3D planet you can spin and zoom: plate tectonics raise mountains, hydraulic erosion carves rivers,
  a climate model sets temperature and rainfall, biomes colour the land, clouds and atmosphere scattering glow at the limb.
  Sliders for sea level, age and seed; click a point for its climate chart. Each seed is a new world.
- **Engine:** Fibonacci-sphere mesh, plate simulation and boundary uplift, droplet erosion, Whittaker-style biome table, WebGL2 shaders for
  terrain, ocean and atmosphere. Heavy generation runs in a Web Worker with a progress bar.
- **Verification:** determinism (same seed gives same hash), water-flow sanity (rivers end in oceans or lakes), frame-time budget.
- **Risk:** medium (looks are subjective; budget the shader time). **Size:** about 3,000 lines.

### B6. Aether: a real-time path tracer
- **What you see:** a photoreal scene (glass, metal, emissive lights, soft shadows, caustics hints, depth of field) that refines live
  from noise to clean; orbit the camera, drag a material slider, move a light, and watch it reconverge. Scene presets and a "render
  to PNG" button.
- **Engine:** WebGL2 fragment-shader path tracer over signed-distance-field and analytic primitives with progressive accumulation,
  next-event estimation, GGX microfacet BRDF, refraction, tone mapping; WebGPU path when available. Adaptive resolution so it stays interactive.
- **Verification:** energy tests (a white furnace scene converges to the expected value), no NaNs in accumulation, frame-time budget,
  screenshots at fixed sample counts.
- **Risk:** highest (GPU-heavy; the test browser is software-rendered). Build last; ship a lower default quality.

### Stretch (only if budget remains)
- **Cartograph:** a vector map of an invented city with A* and contraction-hierarchy routing, live traffic simulation and isochrones.
- **Tuner:** microphone pitch detection (YIN), spectrogram and a guitar/voice tuner. Needs microphone permission, so it must explain that clearly.

## Order, effort and checkpoints

1. A1 smoke test runner (first, so everything after is gated by it).
2. A2-A3 gallery, A8 README.
3. B1 Gambit, B2 Gridline.
4. A4-A5 Resonance, A6 Mnemo, A7 Atmos.
5. B3 Kernel, B4 Loom, B5 Terra, B6 Aether.

Rough budget share: A about 20%, B1-B2 about 30%, B3-B4 about 30%, B5-B6 about 20%. If usage runs low, stop after any
completed item; partial apps must not be committed to the gallery (keep them in a branch or `_scratch`).

## Honesty items to keep in every README

- Nobody has listened to the audio (Resonance) or played a full chess game against Gambit by hand unless stated.
- GPU-heavy apps (Terra, Aether) were measured in a software-rendered browser; real-hardware speed is unverified.
- Loom's multiplayer works between tabs of one browser on one machine only.
- All data is invented; Gridline's portfolio is mock data, not JPI data.
