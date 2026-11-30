# Tabula

### A relational database written from scratch, with a window into every layer: SQL, query plans, pages, B+trees, the log, crash recovery and snapshot isolation.

![Tabula: a query over the invented bookshop, its results beside the EXPLAIN ANALYZE plan; the red node is an estimate that is off by 25x](screenshots/hero.png)

## Purpose

Tabula is a small but complete database engine and the interface to look inside it. Type SQL at the top; the parser, binder, optimiser and
executor turn it into a plan you can read; the plan runs over 4 KB slotted pages, a buffer pool and B+tree indexes; every change goes through a
write-ahead log that survives a simulated crash; concurrent transactions see consistent snapshots. The engine is not a toy interpreter over
arrays: rows live in byte-level pages, indexes are real B+trees on those pages, and the same code paths you watch are the ones that answer the queries.

It is for anyone who has used a database for years without seeing what is under it: why an index is ignored, what a "hash join" builds, what
a checkpoint is for, what "first committer wins" looks like, why `EXPLAIN` says `rows=3` when 63 rows come back. Everything (lexer, parser,
binder, optimiser, executor, storage, log, recovery, transaction manager, seed data, interface) is plain JavaScript with **zero dependencies,
no build step and no network**. All data is invented: a bookshop with about 52,000 rows generated from a seed at every start.

## Feature tour

**The query view.** A SQL editor with syntax highlighting (the engine's own lexer), line numbers, error underline at the exact line and column,
history and saved snippets (Ctrl+S). Results appear in a windowed grid (50,000 rows scroll smoothly) next to the plan; **Explain** shows the plan,
**Explain Analyze** runs it and adds actual rows, loops and time per operator. The plan is an interactive tree: each card shows estimated vs actual rows
(amber when the estimate is off by 3x, red from 10x), cost, a bar for its share of the time, the filter or index condition, and rows read vs
removed. Click a card for startup cost, per-loop rows and output columns. SELECT, INSERT, UPDATE, DELETE, CREATE/DROP TABLE and INDEX,
ALTER TABLE ADD COLUMN, `BEGIN` / `COMMIT` / `ROLLBACK` / `SAVEPOINT`, `VACUUM`, `CHECKPOINT` and `SET join_method = ...` all work.

**Guided tour.** Twelve queries in the side panel, each with a note on what to look at: a primary-key lookup, the moment an index stops paying,
a three-table join that is reordered by the optimiser, window functions, a correlated subquery, CTEs, a recursive CTE, set operations, and one
where the optimiser is deliberately wrong.

![Light theme, tour query 6: a running total with window functions](screenshots/light.png)

**B+tree.** A real `BTree` limited to four keys per node so structure changes are visible. Insert, delete or search a key: the search path lights up,
then splits flash (a node overflowed and divided, a separator moved up), merges and rebalances show, and the tree grows or shrinks at the root.
A log explains each step. Below it, any index of the bookshop is drawn level by level with the pages a lookup touches.

![The B+tree view, caught during ten ascending inserts](screenshots/btree.png)

**Pages.** One square per 4 KB page of the database, coloured by table (pale for that table's indexes), with the buffer pool overlaid: bright frame =
cached, amber dot = dirty, brightness = access heat. Run a scan, 500 lookups or a join workload and watch the hit ratio; resize the pool or switch
LRU and Clock; compare the two policies on the same access pattern; click a page for its slot map and fill.

![The page map after a scan and 500 key lookups](screenshots/pages.png)

**Recovery.** The log, with flushed records marked. **Run demo transactions** commits two transactions and leaves a third open while a background
writer pushes some dirty pages to disk (including uncommitted ones). **Crash now** discards the buffer pool, the unflushed log tail and every open
transaction. **Recover** runs real ARIES recovery and replays it: the analysis pass rebuilds the transaction table and dirty page table from the last
checkpoint, redo repeats history, undo rolls the unfinished transaction back newest change first, writing compensation records. A result table compares
the data before the crash with the recovered data and runs the integrity check.

![Recovery in progress: records replayed, with the phase counters beside the log](screenshots/recovery.png)

**Sessions.** Two connections side by side with scripted scenarios (dirty read prevented, snapshot reads, read committed for contrast, lost update
prevented, a write conflict without waiting, phantoms, **write skew** as the documented snapshot-isolation anomaly) or free play. In the middle, the
row versions with `xmin` / `xmax` and which session can see which.

![Lost update prevented: B's write fails because A committed first](screenshots/sessions.png)

**Phone layout.** Under 760 px the side panel becomes a drawer and the panes stack; it was checked at 375 and 390 px without horizontal scroll.

![Phone layout at 390px](screenshots/mobile.png)

## Run it

Double-click `index.html`, or serve the repo root (`npm run serve`) and open `/tabula/`. Start-up (generating and loading ~52,000 rows, building
fifteen indexes, collecting statistics) takes about 0.65 s in headless Edge. Tests: `node tabula/tests/differential.test.mjs` (and the other `*.test.mjs`), or
`npm test -- tabula` from the repo root. The tests need Node 22 (the differential test uses the built-in `node:sqlite`).

## Controls

| Action | Keys |
|---|---|
| Run (the selection, if any) | `Ctrl+Enter` |
| Explain / Explain Analyze | `Ctrl+E` / `Ctrl+Shift+Enter` |
| Save snippet | `Ctrl+S` |
| Views: Query, B+tree, Pages, Recovery, Sessions | `Alt+1` to `Alt+5` |
| Theme / help / close | `Alt+T` / `?` / `Esc` |

Useful SQL: `SET join_method = hash | nl | merge | inl | auto`, `SET optimizer = off`, `SET index_scan = off`, `EXPLAIN ANALYZE ...`.

## How it works

| File | Role |
|---|---|
| `js/lexer.js`, `js/parser.js` | Tokens with line/column; a recursive-descent parser for the whole dialect (`SqlError` carries the position) |
| `js/values.js` | The value model (NULL three-valued logic, ordering, LIKE, functions) and the binary row codec |
| `js/storage.js` | Simulated disk with crash injection, the write-ahead log, the buffer pool (LRU or Clock), mini-transactions that diff pages into log records |
| `js/heap.js` | Slotted pages and tuples (`xmin`, `xmax`, `prev`, values) |
| `js/btree.js` | B+tree: splits, merges, rebalancing, range scans both ways, bulk loading, invariant checker |
| `js/db.js` | Catalog, tables, MVCC visibility, transaction manager, savepoints, logical undo, checkpoints, vacuum, ARIES recovery, integrity check |
| `js/binder.js` | Names, types, `*`, aggregates and windows, CTEs, subqueries, constant folding; produces a logical plan |
| `js/stats.js`, `js/optimizer.js` | Histograms and most-common values; predicate pushdown, join ordering by dynamic programming, hash / nested-loop / index nested-loop / merge joins, index selection, sort elimination |
| `js/executor.js` | Volcano-style generators for every operator, expression compiler, per-operator row counts and timings |
| `js/engine.js`, `js/explain.js` | Sessions, DML with constraints, DDL, transactions, EXPLAIN |
| `js/seed.js`, `js/tour.js` | The invented bookshop and the 12-query tour |
| `js/ui-*.js`, `js/app.js`, `css/` | The editor, grid, plan tree, B+tree view, page map, recovery view, sessions view and the shell |

Every core module is a UMD file (`window.Tabula.*` in the browser, `require` in node), so the tests run the same code the page does.

**Storage.** A page is 4,096 bytes: a 24-byte header, a slot array growing up and records growing down from the end. A tuple is
`xmin | xmax | prev | ncols | values`. B+tree nodes are pages too (entries are key and row id, ordered by both, so duplicates are fine). The buffer pool holds a
fixed number of frames; a dirty frame is written only after the log is flushed to its page LSN, and pinned frames are never evicted.

**Logging.** Every page change is a redo-only byte-range record produced by diffing the page before and after a mini-transaction; the logical record
that can undo it (`hins`, `hxmax`, `iins`) is appended in the same all-or-nothing group, so a split or an insert is never half in the log. Redo repeats
history physically; undo is logical (remove the tuple, restore `xmax`, delete the index entry) and writes compensation records (CLRs), so it can itself be interrupted.

**MVCC.** Rows are versioned in place. A snapshot is a log position: a version is visible when its creator committed at or before it and its deleter did not.
Writers never wait: a write to a row someone else has changed fails at once ("first committer wins"), so no lock cycle, hence no deadlock, can exist.
Vacuum removes versions no open snapshot can see.

**Optimiser.** Predicates sink as far down as their columns allow, a left join becomes an inner join when the WHERE rejects NULL-extended rows,
inner-join clusters are ordered by dynamic programming over relation subsets using estimated cardinalities (greedy above 10 relations), and each join picks its
algorithm by cost. Costs are in units of one sequential page read, with a work-memory limit that makes a spilling hash join more expensive than a merge join
for two large inputs.

## Mock data

There is no external data. "Quill & Compass Books" is generated from seed `20261129` in `js/seed.js`: 300 authors, 3,000 customers, 2,000 books, 14,000
orders, about 30,000 order items and 3,000 reviews (52,373 rows). Names come from word lists, e-mail addresses use the reserved `example.test` domain.
Distributions are skewed and correlated on purpose (a few customers order a lot, country and city go together, gold customers buy more), so the optimiser's
independence assumptions fail visibly in places.

## Verification

All of it was actually run (`node tabula/tests/*.test.mjs`; about 142,000 checks in 8 test files):

| Check | Result |
|---|---|
| **Differential test against SQLite 3.51** (`node:sqlite`) | **5,400 random queries over 150 random schemas** (2-4 tables, up to 60 rows, ~18 % NULLs, 0-3 random indexes): inner, left and cross joins (4,335), aggregates incl. DISTINCT (1,971), correlated and scalar subqueries (2,453), EXISTS / IN, CASE (1,023), LIKE (520), window functions (660), UNION / INTERSECT / EXCEPT (625), CTEs (370) and recursive CTEs (129). Each query ran under a random optimiser setting: forced hash / nested-loop / merge / index-nested-loop join (used in 380 / 457 / 343 / 154 of the join queries), optimiser off (12 %), index scans off (6 %). **0 mismatches** and no error on either side; 3,153 queries returned rows (960,324 rows compared) |
| DML sequences against SQLite | 150 sequences, **9,000 statements** (INSERT, UPDATE, DELETE, INSERT..SELECT, multi-row statements that fail half way) with NOT NULL, CHECK, UNIQUE, PRIMARY KEY, DEFAULT, FOREIGN KEY restrict and cascade, 133 commits, 90 rollbacks and rollbacks to savepoints: after every statement both engines agree on success or failure, on the kind of constraint (2,472 failures: 1,016 unique, 958 foreign key, 310 check, 188 not null) and on the full contents of all three tables; integrity checked after every sequence. **0 mismatches** |
| B+tree property tests | 200 random sequences (small orders 3-16 and byte-sized nodes, integer, text and composite keys with NULLs, duplicates, bulk-loaded starts) = **54,493 operations** against a sorted-array oracle (insert, delete, 5,487 ascending and descending range scans); structural invariants (ordering, separators, leaf links both ways, equal depth, node size, occupancy) after **every** operation: 4,496 splits, 397 root splits, 2,551 merges, 828 rebalances, 97 root collapses, height up to 7. 0 failures |
| Crash recovery | 6 transactional workloads (transfers with rollbacks and a failed statement, bulk insert/update/delete, checkpoints and CREATE INDEX, savepoints, vacuum, two interleaved sessions) with a 4-frame buffer pool and a background writer: a crash injected at **every** page write and log flush = **787 crash points**; each recovered database equals the state after exactly the committed transactions (atomicity), includes every transaction whose COMMIT had returned (durability), passes the B+tree and index-vs-heap integrity check and accepts new transactions. **1,722 further crashes in the middle of recovery itself**, then recovered again: 0 violations (21,781 page changes redone, 86,248 logical records undone, 710 unfinished transactions rolled back) |
| MVCC | Scripted two-session schedules: no dirty read, repeatable snapshot reads, read committed contrast, lost update prevented, no waiting on a held row, unique-key races, delete vs update, version chains and vacuum, own writes and savepoints, **write skew shown as the documented SI anomaly**. Plus **400 random concurrent histories** (2-4 sessions) checked against a model: 3,684 snapshot reads must match exactly (including each transaction's own uncommitted writes) and 3,740 writes must conflict exactly when first-committer-wins says so (620 did). 0 failures |
| Optimiser | On the 52,373-row dataset: 33 single-predicate estimates within 3x of the true count (median factor 1.00, worst 1.77), 7 two-predicate estimates within 6x (worst 1.06), the correlated-column case reported as a known miss (25x). Index chosen for selective predicates and ignored for unselective ones (12 cases), ORDER BY on an index needs no Sort. Each join algorithm chosen somewhere and forced-algorithm results equal. **500 random 2-5 table join queries** with shuffled textual order: optimised plan = textual join order = SQLite on the same data (all equal), the plan differs from the textual order in 341 of them, and the 175 small enough to run also equal a fully naive plan (cross products, filter on top) |
| Parser fuzz | **5,200 mutations** of valid SQL (deleted, duplicated, swapped, inserted tokens and characters, truncation, damaged quotes and parentheses) plus 1,000 random garbage strings: 4,728 syntax errors, **all with line, column and a message**; the 472 mutants that still parsed were executed (207 ran, 265 clean SQL errors); 0 crashes |
| Tour | All 12 queries run, return rows and show the plan feature their note describes; tour 12 shows an estimate off by at least 10x |
| Browser (headless Edge, real mouse and key events) | 0 console errors; typed SQL with Ctrl+Enter, Ctrl+E, Ctrl+Shift+Enter, Ctrl+S; syntax and bind errors underlined at the right column; tour; optimiser toggle; B+tree insert / delete / search / 10 ascending / 5 random deletes; page-map workloads, pool resize, policy comparison; crash, step and play recovery with the before/after table; every session scenario and free play with a conflict; light and dark; help overlay; Alt+1..5; 375 and 390 px with no horizontal scroll |

### Intentional differences from SQLite (the generator avoids them, the tests document them)

- **Strict static typing.** Comparing or adding TEXT and INTEGER is a bind error; storing 'abc' in an INTEGER column is an error (SQLite stores it).
  `INTEGER`, `REAL`, `TEXT` and `BOOLEAN` are the types; a BOOLEAN prints `true` / `false` where SQLite shows 1 / 0.
- PRIMARY KEY implies NOT NULL. A scalar subquery returning more than one row is an error (SQLite takes the first). Bare columns in aggregate queries are an error.
- Integer `/` and `%` by zero give NULL, as in SQLite; integers are JavaScript doubles, exact to 2^53 (no overflow to REAL).
- Compound queries evaluate left to right with equal precedence (as SQLite does, unlike the SQL standard). `INTERSECT ALL` / `EXCEPT ALL` are not supported.
- LIKE is case-insensitive for ASCII letters only (as in SQLite); text compares by UTF-16 code unit, which equals SQLite's BINARY order for ASCII.
- Foreign keys are checked at the end of each statement (NO ACTION, ON DELETE RESTRICT / CASCADE / SET NULL); ON UPDATE actions are not implemented. `DESC` on an index column is accepted and ignored.
- DDL is not transactional (it needs a quiet database and checkpoints). `FULL JOIN`, `RANGE` frames with offsets, `NATURAL JOIN` and `INSERT OR ...` are not supported; `RIGHT JOIN` is rewritten as `LEFT JOIN`.
- Real numbers print with 15 significant digits.

### Measured speed

Node 22 on one machine that was running other work (so noisy), seed data of 52,373 rows:

| Operation | Result |
|---|---|
| Sequential scan with a filter (30,073 order items) | 3.7 ms = **8 M rows/s** |
| Primary-key lookup, end to end (parse, bind, optimise, execute) | **35,000 per second** |
| Raw B+tree point lookup (3-level tree, 3,000 keys) | 2.3 M per second |
| B+tree range scan | 4.1 M entries per second |
| B+tree bulk load of 50,000 entries (90 % fill, height 2) | 65 ms |
| Hash join + group by (14,000 orders x 3,000 customers) | 20 ms = 0.7 M join rows/s |
| Index nested loop (200 customers' orders to their items) | 17 ms |
| Sort of 30,073 rows / hash aggregate over them (2,000 groups) / window function over 14,000 rows | 28 ms / 18 ms / 23 ms |
| Differential test throughput (query on both engines + comparison) | ~220 queries per second |
| Generating and loading the whole dataset | ~0.35 s in node, ~0.65 s to an interactive page in headless Edge |

## Design notes

Dark theme: ink `#0b100e` with deep green panels, mint accent `#45dc93`, violet keywords, amber for strings and estimate warnings, red for bad
estimates and crashes. Light theme: pale green-grey paper with a deeper green accent. System font stacks only; Cascadia Mono / Consolas for code. Motion has a job:
the tree animates only the nodes that changed and flashes the cause (split, merge, rebalance), the page map redraws on pool events, and `prefers-reduced-motion`
removes the transitions. Results and plan sit side by side from 1,280 px and become tabs below that.

## What was NOT verified

- **Other browsers, real touch and assistive technology.** Everything was exercised in headless Edge/Chromium with mouse and keyboard events. Controls have labels and
  visible focus, but the plan tree, B+tree drawing and page map are not usable with a screen reader, and no touch gesture was tested (phone layout only through emulation).
- **Real parallelism.** Sessions interleave at statement granularity on one JavaScript thread. "Deadlock-free" is true by construction (nothing ever waits) and the
  conflict rules were checked against a model, but there are no latches, no parallel execution and no timing races to test.
- **Crash model limits.** A write either happens or does not: there are no torn pages, no media failures and no corrupted log. The log is never truncated, the
  commit table is kept whole in checkpoint records, and a crash in the middle of DDL leaves unreachable pages (the catalog stays consistent and integrity holds, the space is leaked).
  The "disk" is a `Map` of pages in memory.
- **Optimiser quality.** Estimates were checked on this one synthetic dataset; the cost constants are plausible, not calibrated against measured times, and there is no cost
  feedback loop. Cardinalities above ten joined tables fall back to a greedy order that was not compared with the exhaustive one.
- **What the differential test cannot see.** The generator only produces SQL whose meaning the two engines share, so "0 mismatches" is not SQL compliance. It does not cover
  BLOBs, non-ASCII text, integers beyond 2^53, ROUND with digits, GLOB, RIGHT/FULL joins, ties inside LIMIT without a total order, or very large tables (up to 60 rows per table;
  the 52,000-row dataset was checked through the optimiser test and the tour instead, against SQLite only for the small-scale join queries).
- **Isolation level.** Snapshot isolation only (plus a read-committed mode). Serializable is not implemented; write skew is demonstrated, not prevented. First-committer-wins
  is eager: a writer is refused even if the transaction holding the row later aborts.
- **The B+tree view** draws a separate small tree (four keys per node) built from the same `BTree` class the table indexes use; inserting rows into a real table does not animate its index.
  The real-index panel is a static picture of the tree at the moment you press Look up.
- **Long runs and scale.** The longest MVCC history has about 60 operations; vacuum and version chains were exercised in small tables, not under a sustained update workload.
  Timing figures are from a loaded machine; the 8 M rows/s scan is a filter over 30,000 rows, not a large-table benchmark.

## Post-Creation Summary

**Plan.** Storage and B+tree first with property tests, then the transaction and logging layer with crash injection, then the SQL front end and executor, then the optimiser, then differential testing against SQLite to find what was wrong, and only then the interface.
**Decisions.** Every page change is a diff-based redo record, undo is logical, so the same small set of record types serves the buffer pool, recovery, rollback and savepoints. Snapshots are log positions rather than active-transaction lists, so recovery rebuilds visibility from the log alone. Columns are identified by unique ids rather than positions so the optimiser can reorder joins freely. Writers fail instead of waiting, which removes deadlock by design.
**Problems and fixes.** The differential test found, among others: index range scans returning NULL keys (NULLs sort first in the tree), plan operators keeping a stale column order after join reordering, window functions bound to the wrong columns after a reorder, and unique violations reported before write conflicts. The crash tests found a test-harness bookkeeping bug (a commit acknowledged just before a crash) rather than an engine bug, and the MVCC tests forced the write-conflict check to run before constraint checks.
**Size.** About 6,300 lines in total (many are long): core engine about 4,000, interface about 1,300, tests about 1,000.
