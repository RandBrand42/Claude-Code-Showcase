# Gridline

**A spreadsheet engine in a browser tab.** A canvas grid that scrolls 100,000 rows, a formula engine with 119 function names and an incremental dependency graph, live charts, pivots, sparklines and conditional formats. Zero dependencies, no build step, no network.

![Gridline](screenshots/hero.png)

## Purpose

Gridline is a finance-grade spreadsheet over an invented project portfolio (budgets, schedules, vendors, risk scores). It exists to show that the hard parts of a spreadsheet can be written from scratch in plain JavaScript:

- a formula **tokenizer and Pratt parser**, an **evaluator** with range views and array arithmetic, and a function library;
- a **dependency graph** that recalculates only what an edit touches, in topological order, with cycle detection;
- a **virtualised canvas grid** with frozen panes, a fill handle, colour-coded reference editing and conditional formats;
- **charts and pivots** written against the same data, updating as you type.

**All data is invented.** The projects, vendors, owners, budgets and transactions are generated from a seeded PRNG. It is not real company data and nothing in it refers to a real organisation.

## Feature tour

**Engine**
- Formulas: `A1`, `$A$1`, ranges, whole columns/rows (`A:A`, `2:2`), cross-sheet (`Portfolio!F2`, `'My Sheet'!A1`), strings, booleans, `%` literals, unary and binary operators with Excel precedence (`-2^2 = 4`), error values `#DIV/0! #REF! #NAME? #VALUE! #N/A #NUM! #CIRC!`.
- 119 function names: SUM/AVERAGE/MIN/MAX/COUNT/COUNTA/COUNTBLANK, COUNTIF(S), SUMIF(S), AVERAGEIF(S), MAXIFS/MINIFS, SUMPRODUCT, IF/IFS/IFERROR/IFNA/SWITCH/CHOOSE, AND/OR/XOR/NOT, XLOOKUP/VLOOKUP/HLOOKUP/INDEX/MATCH, ROUND family, MOD/POWER/SQRT/LOG..., MEDIAN/MODE/STDEV/VAR/LARGE/SMALL/RANK/PERCENTILE/CORREL, text (LEFT, MID, SUBSTITUTE, TEXT, TEXTJOIN ...), dates (DATE, DATEDIF, EDATE, EOMONTH, NETWORKDAYS, WORKDAY, TODAY on an injectable clock), finance (NPV, IRR, PMT, FV, PV), and array helpers (UNIQUE, SORT, FILTER, SEQUENCE, COUNTUNIQUE) plus `SPARKLINE`.
- Array arithmetic: `=SUMPRODUCT((C2:C41="Grid")*(F2:F41))`, `=MIN(IF(L2:L41>TODAY(),L2:L41))`.
- Incremental recalculation, cycle detection, undo/redo (one step per paste/fill/import), copy/paste with relative reference shifting, fill series (numbers, `Q1`, `P-007`, formulas), CSV import/export.

**Grid**
- Canvas rendering over a native scroller; frozen header row and columns; column resize and double-click fit; selection ranges; full row/column selection; select-all.
- Formula bar with live autocomplete, a signature hint that bolds the current argument, a live result preview, `F4` anchor cycling, colour-coded references that are outlined on the grid in matching colours, and **pointing** (click, drag or arrow keys after `=`, `+`, `(` or `,`), including across sheets.
- Fill handle (drag, or double-click to fill to the end of the neighbouring data), marching copy outline.
- Number formats (currency, %, date, scaled `$#,##0.0,"K"`, `[Red]` negatives), data bars, colour scales, threshold rules, in-cell sparklines (line, bar, win/loss).

**Panels**
- **Chart:** bars, columns, line or area over any two ranges; redraws and tweens as you edit a plotted cell; hover tooltips.
- **Pivot:** group by any field (dates group by month), optional column split (stacked chart), sum/avg/count/min/max, top-N with an "Other" bucket, over any sheet including the 100,000-row one.

**Sheets:** Portfolio (40 projects), Summary (cross-sheet KPIs, division table, top five, an NPV/IRR/PMT capital case), Vendors, Schedule, and **Stress** (100,000 generated transactions, a formula per row, eight whole-column summaries; generated on first visit).

![Formula editing with pointing](screenshots/formula.png)

![Pivot over 100,000 rows](screenshots/pivot.png)

![Dark theme](screenshots/dark.png)

## Run it

Double-click `index.html`. No install, no server. Optionally: `python -m http.server` from the repo root and open `/gridline/`.

Tests: `node gridline/tests/<name>.test.mjs` (or `npm test` from the repo root).

## Controls and keyboard

| Key / gesture | Action |
|---|---|
| Arrows, Shift+Arrows | Move, extend selection |
| Ctrl+Arrows | Jump to the edge of the data block |
| Enter / Shift+Enter, Tab / Shift+Tab | Down / up, right / left |
| Ctrl+Home / Ctrl+End, PgUp/PgDn | First / last cell, page |
| Ctrl+A | Select all |
| F2, or just type | Edit (type = "enter mode": arrows commit and move) |
| Esc | Cancel an edit |
| Delete | Clear contents |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| Ctrl+C / X / V | Copy / cut / paste (references shift) |
| Ctrl+D / Ctrl+R | Fill down / right |
| Ctrl+B | Bold |
| Ctrl+PgDn / PgUp | Next / previous sheet |
| `=` then arrows or click | Point at cells; F4 cycles `$` anchors; Tab accepts a suggestion |
| Drag column edge / double-click | Resize / fit |
| Drag fill handle / double-click | Fill series / fill to end of data |
| `?` | Help overlay (also has the scroll benchmark button) |

## How it works

```
index.html                 shell, classic <script> tags (works from file://)
css/gridline.css           design tokens, light + dark
js/engine/  (pure UMD, loadable from node)
  refs.js                  A1 helpers, numeric cell keys
  fmt.js                   serial dates, number-format codes, typed-input parsing
  values.js                errors, Range / XlArray / Spark, coercions, comparison
  formula.js               tokenizer, Pratt parser, reference shifting
  functions.js             the function library
  evaluator.js             AST walker, array lifting
  engine.js                workbook, sheets, dependency graph, recalc, undo, paste/fill, CSV
  csv.js  pivot.js  data.js
js/ui/                     theme, chart, grid (canvas), editor, panels, app
tests/                     *.test.mjs (node) and ui-scenario.mjs (browser)
```

- **Storage.** Each sheet keeps column arrays of current values; formulas live in a Map of records `{src, ast, precedents}`; styles in another Map plus per-column defaults. 100,000 rows x 10 columns is cheap.
- **Dependency graph.** `cell -> dependents` arrays for single-cell references; range references are bucketed per column (wide ranges in a side list), so a changed cell finds the formulas reading a range that contains it without scanning every formula. Whole-column refs are clamped to the used extent at evaluation time.
- **Recalculation.** An edit seeds changed keys; dependents are found breadth-first, ordered with Kahn's algorithm on that sub-graph only, and evaluated once each (a diamond evaluates its tip once). Nodes left after the sort are on or downstream of a cycle and become `#CIRC!`. `TODAY()`/`NOW()` read an injectable clock (fixed at 2026-11-29 in the demo) and re-run only when the clock moves.
- **History.** Every `apply()` records its inverse; undo and redo are more applies.
- **Grid.** The scroller holds an invisible spacer the size of the sheet; a sticky viewport-sized canvas is repainted on scroll with only visible rows and columns, in four clipped quadrants for frozen panes. Rows 100,000 deep cost the same as 40.
- **Editing.** One edit session, two inputs (cell and formula bar) kept in sync, each over a mirror element that paints the same text with coloured references.

## Mock data

Everything is generated by `js/engine/data.js` from mulberry32 seeds (2026 for the workbook, 7 for the Stress sheet), so every load is identical. Place names, vendors, owners and milestones are invented combinations. Do not read anything into the numbers.

## Design notes

- **Palette:** warm-neutral paper, hairline rules, one deep-teal accent (`#0d7a64`; `#38c9a4` in dark), a six-colour series palette, semantic tokens (good / warn / bad / info) so conditional formats look right in both themes. Reference colours are a separate six-colour set.
- **Type:** Segoe UI Variable / system stacks; tabular figures in the DOM (`font-variant-numeric`), monospace for formulas. Canvas numbers rely on the font's default figures (tabular in Segoe UI; not guaranteed on every platform).
- **Motion:** rows cascade in on load, KPI chips count up, charts tween between values, panels slide; `prefers-reduced-motion` disables all of it. The light theme is the default; the toggle is remembered.

## Limitations and ideas

- No row/column insert or delete, no sorting or filtering of the sheet itself, no merged cells, no named ranges, no multi-range selection.
- Array results do not spill: `UNIQUE`/`SORT`/`FILTER` show their first element in the cell and are meant to be nested (`SUM(FILTER(...))`).
- CSV round trip is by value: a text cell containing `123` or `TRUE` re-imports as a number or boolean.
- Cell text overflows into empty cells to the right only for left-aligned text.
- Touch: tap selects, double-tap edits, the formula bar edits; range selection by touch-drag is not implemented (the grid scrolls natively).
- Ideas: spill ranges, structured table references, a formula dependency "trace precedents" overlay, shared formulas to cut parse cost.

## Post-Creation Summary

**Plan and phases.** (1) Pure engine first: references and keys, number formats, value model, tokenizer and Pratt parser, evaluator and function library, then the workbook with dependency graph, undo, paste/fill and CSV, each against known-value tests before any UI existed. (2) Data generator and pivot engine, tested against brute-force aggregation. (3) UI: design system and shell, canvas grid, editor, charts and panels, app wiring. (4) Verification and polish loops.

**Key decisions.** Column-array storage plus per-column range buckets instead of per-cell range edges (a `SUM` over 100,000 rows registers once); recalculation orders only the dirty sub-graph; array arithmetic is done by lifting operators over `Range`/`XlArray` so `SUMPRODUCT`/`IF` array idioms need no special parser; a native scroller with a sticky canvas rather than custom scrollbars; the edit overlay is parked off-screen rather than hidden, because a hidden input loses focus and would silently commit a half-typed formula.

**Problems hit.** Header resize hit-testing picked the wrong column at an exact boundary; the first reveal-on-select ran before the canvas had a size and scrolled the sheet; a mobile layout grew past 390 px until the grid column was `minmax(0, 1fr)`; Summary formulas referencing a sheet created later bound to `#REF!` until all sheets were created up front; the first data-bar style obscured digits.

**Verified (this machine, headless Edge via `tools/browse.mjs`).**
- Node tests: `functions` 251 (every function name evaluated at least once, 119 of 119), `formula` 83, `recalc` 105, `data` 45: **484 assertions, all passing**, about 2 s total. They cover diamond dependencies (tip evaluated once), a 10,000-cell chain (head edit = exactly 9,999 recalculations, mid-chain edit = 1,000), single edits among 200 formulas and 100,000 formulas evaluating 1 cell, cycles (2-, 3-cell, self, range, downstream, recovery), cross-sheet and whole-column dependencies, volatile clock, undo/redo, paste reference shifting, fill series, CSV round trip.
- Engine timings (node): 10,000-cell chain built in about 50 ms, head edit about 7 ms; 100,000 formulas load and calculate in about 350 ms; the Stress sheet (100,000 rows, 100,000 formulas, 8 whole-column summaries) generates in 500-700 ms; one edit on it re-evaluates 7 cells in about 12 ms.
- Browser: `tests/ui-scenario.mjs` drives real mouse and key events: 31 checks pass (jump/extend, pointing by click, drag and arrow keys, F4, auto-close, validation, enter vs edit mode, undo/redo, typed percent, resize, copy/paste, conditional-format menu, sparklines, CSV import, theme, help, cross-sheet pointing, live KPI propagation, `#CIRC!`). **0 console errors and 0 warnings** on load and through that scenario, and on 2560x1300, 1440x900, 900x700 and 390x844 loads.
- Screenshot review: at least three full rounds (desktop light, dark, Summary/Vendors/Schedule/Stress, pivot, formula editing, mobile) leading to fixes for header hit-testing, initial scroll, data-bar legibility, mobile freeze width, status bar crowding, hint placement and chart panel fill.
- **Scroll performance, measured honestly.** Scrolling the 100,200-row sheet programmatically for 150 frames: canvas paint (CPU, in-page) averaged **1.9 ms, p95 2.7 ms, max 3.2 ms**. Frame cadence in this headless, software-rendered browser was about **55 ms** average between animation frames (up to roughly 95 ms in other loops), but a trivial `fillRect` canvas on the same page showed the same ~55 ms cadence, so that figure is the environment's compositor, not the grid. **No 60 fps claim is made**: it was not measured on a GPU-backed browser. The help overlay has a button that runs the same benchmark on any machine.

**Not verified.** Real clipboard events (Ctrl+C/V go through the browser's `copy`/`paste` events; the logic was tested through the app API and unit tests, not through a real clipboard); touch gestures (double-tap, native touch scrolling) beyond a 390 px layout screenshot; Firefox and Safari; screen-reader behaviour (a live region announces the active cell, untested with a reader); GPU frame rate; very large CSV imports.

**Size.** 31 files (16 JS source, 1 CSS, 1 HTML, 6 test/script files, README, app.json, 5 screenshots), about 3,640 lines of code including tests, no dependencies.
