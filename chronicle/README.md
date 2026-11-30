# Chronicle

### Git, written again from scratch: a terminal, a commit graph that animates every operation, and every byte of every object open to inspection.

![Chronicle: the commit graph of the seeded project, the terminal, and the object inspector taking a commit apart: its SHA-1 rounds and the digest that is its name](screenshots/hero.png)

## Purpose

Chronicle is a working re-implementation of Git that runs entirely in the browser. It is not a wrapper and it does not call `git`:
SHA-1, DEFLATE (both directions), the four object types, loose objects, delta-compressed packfiles with version 2 indexes, the index file,
refs and reflogs, Myers/patience/histogram diff, three-way merge with conflict markers, recursive merge bases, rebase, cherry-pick,
revert, stash, blame, bisect, `gc`, `fsck` and a tar writer are all plain JavaScript in this folder. **Zero dependencies, no build step,
no network**; all data is generated mock data (an invented library called Tally).

It is for anyone who has used Git without ever seeing what is inside it: why a commit id is what it is, what a branch really is, why a
rebase changes hashes, what `git gc` does to the object database. The interface lets you do the thing and watch it happen: the terminal
runs real Git semantics, the SVG graph moves when history moves, and every hash on screen opens an inspector that shows the object's
bytes, the zlib wrapper around them and the SHA-1 computation that produced its name.

The engine is checked against **real Git 2.55 as an oracle** (see [Verification](#verification)): object ids, diffs, merges, packs,
revision syntax, bisect and a randomised workflow fuzz all agree with it, and a repository exported from here passes `git fsck --full`.

## Feature tour

**Terminal.** Command history, tab completion (commands, subcommands, branches, tags, paths, options), coloured output, `help`, and clickable
object ids. Runs `init add rm mv status commit log show diff branch switch checkout restore reset merge rebase cherry-pick revert stash tag
blame bisect reflog gc repack fsck verify-pack count-objects config` and the plumbing (`cat-file hash-object ls-tree ls-files write-tree
commit-tree update-ref symbolic-ref rev-parse rev-list merge-base show-ref for-each-ref describe clean grep shortlog`), plus a small shell
(`ls cat echo touch rm mv cp mkdir chmod ln grep sed seq wc head tail sort`, `>` `>>` `|` `&&`) so you can edit files from the prompt.

**Commit graph.** Lanes are branches, rows are commits, labels are refs. Every operation is diffed against the previous graph so things
move instead of jumping: a commit pops in, a merge draws its second edge, **rebased commits are replayed one after another** while the
originals fade into dashed "reflog ghosts", a reset slides the branch label back, a cherry-pick draws an arrow from the original to its copy.

![Rebase: the three feature commits have been replayed on main; the originals are dimmed ghosts with dotted arrows to their copies](screenshots/rebase.png)

**Work tree and staging.** A file tree with status badges and a checkbox per file: ticking it runs `git add` (and shows the command in the
terminal), unticking runs `git restore --staged`. Click a file to edit it in the editor panel. The **Staging** tab shows the selected file
in its three places side by side (work tree, index, HEAD) with the lines that differ from the next stage highlighted.

![Three-pane staging view: the same file in the work tree, the index and HEAD](screenshots/staging.png)

**Object inspector.** Click any hash (graph, terminal, tree entries, parents). *Content*: commit fields, tree entries (each a link), blob text
or a hex preview. *Raw bytes*: the framed object `type size\0 content` with the header highlighted, then the same bytes deflated with the
zlib header, block and Adler-32 explained. *SHA-1*: padding to 64-byte blocks, the state after each block, the digest, and a verified
tick when it equals the object's name. It also says where the object lives: loose, or in a pack, stored whole or as an OFS/REF delta.

![The object inspector on a commit: framed bytes with the header highlighted, then the zlib stream](screenshots/inspector.png)

**Merge conflicts.** When a merge, rebase, cherry-pick, revert or stash pop stops on overlapping edits, the **Conflicts** tab lists each file
with every hunk side by side (ours / theirs); pick a side, keep both, or edit by hand, then mark it resolved and conclude the operation.

**Guided tutorial and scripted history.** Ten scenarios, each with its own seeded repository: first commit, branching, fast-forward vs merge,
resolving a conflict, rebase vs merge, detached HEAD, reset soft/mixed/hard, stash, bisecting a bug, recovering a lost commit with the
reflog. A step ticks itself when the repository reaches the state it describes, and each command in the text is a button that types
itself into the terminal. **Play history** builds a project from an empty directory in about a minute, narrating as it goes.

**Persistence and interchange.** The repository lives in memory and is saved to IndexedDB (localStorage as a fallback) as a `.tar` of a real
`.git` directory. **Export** downloads that tar (a work tree plus `.git` with loose objects, a packfile and its index, refs, HEAD, index,
reflogs, config): `tar -xf chronicle-repo.tar` and real git opens it. **Import** reads a tar made here or by real git.

**Themes, help, phones.** Light and dark (follows `prefers-color-scheme`, toggle with **D**), a **?** help overlay, and a layout that works
down to 375 px with a bottom navigation (graph, terminal, files, panel).

![Phone layout at 390 px](screenshots/mobile.png)

![Light theme with the conflict resolver open](screenshots/light.png)

## Run it

Double-click `index.html`, or serve the repo root (`npm run serve`) and open `/chronicle/`. Tests: `node chronicle/tests/codec.test.mjs`
(and the other `*.test.mjs`), or `npm test -- chronicle` from the repo root. The differential tests need real `git` on the PATH (they say
so and succeed if it is missing); `node chronicle/tests/fuzz.test.mjs 150 24 7` runs a larger fuzz.

## Controls

| Action | Keys / gesture |
|---|---|
| Focus the terminal | `` ` `` or `/` |
| Tutorial, editor, staging, object, conflicts | `T`, then `1` to `5` |
| Theme, help, close | `D`, `?`, `Esc` |
| Terminal | `Tab` complete, `Up` `Down` history, `Ctrl+L` clear, `Ctrl+C` abandon the line, `Ctrl+U` clear to start |
| Graph | click a row or a hash, hover for details, the target button scrolls to HEAD, "reflog ghosts" toggles unreachable commits |
| Work tree | tick = `git add`, untick = `git restore --staged`, click to open in the editor, `+` for a new file |

## How it works

Every core module is a UMD file (`window.Chron.*` in the browser, `require` in node), so the tests run exactly the code the page runs.

| File | Role |
|---|---|
| `js/bytes.js` | Byte helpers, **SHA-1** (with a per-block trace for the inspector), CRC-32, Adler-32, UTF-8 path ordering |
| `js/inflate.js`, `js/deflate.js` | **DEFLATE** decoder; encoder with hash-chain LZ77, lazy matching and a choice of stored / fixed / dynamic Huffman blocks per block (length-limited canonical codes, RLE-coded lengths); zlib wrapper |
| `js/objects.js` | Blob, tree, commit and annotated tag: byte-exact serialisation and parsing, git's tree sort order |
| `js/xdiff.js` | A re-implementation of Git's xdiff: Myers with the same split heuristics, line pre-filtering and the indent-heuristic group sliding; patience; histogram; unified output with hunk headers and function context; `xdl_merge` with zealous refinement and conflict markers |
| `js/pack.js` | Pack reader (OFS/REF deltas, thin packs), idx v2 reader and writer (fanout, CRC-32, 64-bit offsets), delta encoder and applier, `writePack` with a sliding delta window |
| `js/tar.js`, `js/gitdir.js` | Tar writer/reader (ustar, PAX, GNU long names) and the on-disk `.git` layout (export and import, index file DIRC v2) |
| `js/odb.js`, `js/repo.js` | Object database (loose + packs), refs, HEAD, reflogs, index with conflict stages, work tree, config, ignore rules |
| `js/revs.js` | `rev-parse` syntax (`HEAD~2`, `HEAD^2`, `branch@{1}`, `@{-1}`, `tag^{}`, `^{/re}`, `rev:path`, `:/text`, abbreviated ids), ranges `A..B` `A...B` `^A`, history walking in date/topo order, merge bases |
| `js/diffgen.js`, `js/treeops.js` | `diff --git` output, `--stat`, name-status; the three-way tree merge (ort-style, recursive bases), git's two-way checkout rules |
| `js/commands.js`, `js/ops.js` | The porcelain and plumbing; merge, rebase, cherry-pick, revert, stash, bisect, blame, gc, fsck |
| `js/graph.js`, `js/shell.js` | ASCII `log --graph`; the mini shell and tab completion |
| `js/seed.js`, `js/tutorial.js` | The invented project, the seeded history, the scripted history, ten tutorial scenarios |
| `js/dagview.js`, `js/terminal.js`, `js/panels.js`, `js/persist.js`, `js/app.js`, `css/` | SVG graph with animation, terminal widget, work tree / editor / staging / inspector / resolver, IndexedDB, wiring |

**Hashing.** An object id is the SHA-1 of `"<type> <length>\0"` followed by the content. Trees sort a directory as if its name ended in `/`
(so `a.b` sorts before `a/`), which is the classic way to get a tree id wrong.

**Diff.** The code follows xdiff closely enough that output is identical: lines are classified into equivalence classes, lines that cannot
match are discarded (with the "multi-match in a run of non-matches" rule), the divide-and-conquer split uses the same cost heuristics, and
the result is slid up and down over identical lines, using Git's indentation heuristic to choose where a block of added lines sits.

**Merge.** Per path: unchanged on one side takes the other; both sides changed runs a three-way line merge (`xdl_merge`: conflicts are
found from two diffs against the base, refined by re-diffing each conflict, adjacent conflicts closer than four lines are fused); modes merge
separately; modify/delete, add/add, binary and directory/file conflicts are recorded as index stages 1-3. With several merge bases (a
criss-cross history) the bases are merged first into a virtual base, oldest first, with longer markers (`<<<<<<<<<`) exactly as Git does,
so the markers cannot be mistaken for conflicts in the final merge.

**Rebase** is the non-interactive linear form: commits `upstream..HEAD` (merges dropped, commits whose patch already exists upstream dropped
by patch id) are replayed with three-way merges onto `--onto`; commits that become empty are dropped; a conflict stops with the usual
`--continue`, `--skip`, `--abort`.

**Packs.** `git gc` walks everything reachable (refs, HEAD, reflogs, index), orders objects by type and path, tries a window of earlier
objects of the same type as delta bases (block-hash index, copy and insert instructions), writes OFS_DELTA (or REF_DELTA with
`git repack --ref-delta`) entries, and writes the version 2 index. Loose objects that are now packed are deleted; unreachable ones stay
loose until `git gc --prune=now`.

## Mock data

There is no external data. The project (Tally, "a tiny statistics library"), its files, its author ("You") and its history are invented in `js/seed.js` and `js/tutorial.js`. Seeded commits use a fixed clock so the playground has the same
hashes on every load; commits you make use a simulated clock that advances roughly an hour per command (set `GIT_AUTHOR_DATE` through the
engine's `env` for exact times, as the tests do).

## Verification

All of it was run on this machine against **git 2.55.0 (Windows)**, Node 22. Counts are from the actual runs
(`node chronicle/tests/<name>.test.mjs`); "identical" means byte for byte.

| # | Check | Result |
|---|---|---|
| 1 | **Object ids** vs `git hash-object` / `mktree` / `commit-tree` / `mktag` | **1,000 blobs** (0 B to 2.4 MB, empty, binary, CRLF, unicode), **1,000 trees** (modes 100644 / 100755 / 120000 / 040000 / 160000; names such as `a.b`, `a-b`, `a b`, astral and private-use code points; the `a.b` vs `a/b` ordering), **1,000 commits** (0 to 2 parents, unicode idents and messages, time zones +1400 to -1130) and **120 annotated tags**: ids identical, and the stored bytes of 300 commits and 200 trees round-trip exactly. SHA-1 itself against Node's crypto on 400 inputs |
| 2 | **Diff** vs `git diff --no-index --diff-algorithm=myers` | **1,000 random file pairs** (insert, delete, move and duplicate lines; with and without a final newline; CRLF; some of 800 to 3,300 lines and some with almost nothing in common so the cost heuristics fire): hunk text **identical in 1,000 of 1,000**. Our patch applied by `git apply` reproduces the target in **331 of 331** tries (and by our own applier in 1,000 of 1,000). Patience: **500 of 500** identical to git. Histogram: **498 of 500** identical (the other two choose a different longest common run when two are tied) |
| 3a | **Three-way merge** vs `git merge-file -p` | **1,000 random cases** (560 with conflicts, 440 clean, CRLF, missing final newline, empty files): output including conflict markers **identical in 1,000 of 1,000**, and the conflict count equals the exit status; `--diff3` style identical in 250 of 250. Labels: we pass the same `-L ours -L base -L theirs`; `git merge` itself labels with `HEAD` and the branch name, which the branch-merge test checks |
| 3b | **Branch merges** vs real `git merge` (ort) | **120 random branchy histories** (51 with criss-cross merge bases, i.e. several merge bases folded into a virtual base), each merged both ways: **186 clean merges** give the identical result tree and even the identical commit id, **54 conflicted merges** give the identical set of unmerged paths, identical index stages 1-3, identical status and identical work-tree files **including conflict markers** (git merge uses the zealous level and labels `HEAD` / the branch name); aborting restores the identical state. 294 state comparisons, **0 mismatches** (a 150-history run before the final tidy-ups: also 0) |
| 4a | **Our packs, read by git** | 24 random packs (OFS_DELTA and REF_DELTA, windows 3 to 10, depth 3 and 50, 351 objects, 301 stored as deltas): `git verify-pack` accepts **24 of 24**, `git index-pack` regenerates our `.idx` **byte for byte in 24 of 24**, `git unpack-objects` yields identical objects in 24 of 24; a repository exported by `gc` + the tar writer (system `tar` extracts it) passes **`git fsck --full --strict`** with no errors, in both pack flavours (51 objects, delta chains up to depth 10) |
| 4b | **Real git's repositories, read by us** | A repository built by real git (loose objects, a `gc`, a `repack -adf --window=30 --depth=20`, merges, light and annotated tags, a stash, dirty work tree): **all 166 objects decoded byte-identical** (41 stored as deltas, depth up to 18), our `.idx` computed from git's pack equals git's byte for byte, and `log --format=%H`, `rev-list --count`, `ls-tree -r` on 11 commits, `diff` between commits, `status --porcelain` and `diff` of the dirty tree, tag peeling and the stash list all equal git's. A pack made with window 50 / depth 40 decodes in full (75 of 75 objects) |
| 5 | **rev-parse syntax** vs `git rev-parse` | **327 expressions** over a generated history with branches, merges, light and annotated tags and resets (`HEAD~N`, `HEAD^N`, `^{}`, `^{tree}`, `^{commit}`, `^{/re}`, `@{N}`, `branch@{N}`, `@{-N}`, `rev:path`, `:path`, `:/text`, abbreviated ids): the 275 valid ones resolve to the same object and the 52 invalid ones fail in both; **129 range / set queries** (`A..B`, `A...B`, `^A B`, `--not`, `--all`, `--first-parent`, `--no-merges`, `--reverse`) return the identical commit sequence (or fail in both); `merge-base --all` and `--is-ancestor` on 30 pairs; `log --format` placeholders and `--decorate` order |
| 6 | **DEFLATE** | `inflate` decodes **5,000 zlib streams from Node's zlib** (levels 0-9, all strategies, window and memory levels) plus 5,000 raw streams, with exact end offsets, and rejects at least 97 % of 300 bit-flipped streams; `deflate` output (stored, fixed, dynamic, auto, all 10 levels, 3,000 inputs incl. empty, 65,535 and 200,000 bytes) is read back by **Node's zlib in 3,000 of 3,000** cases; ratio 1.007 vs zlib at level 6 on 2 MB |
| 7 | **Workflow fuzz** vs real git | Chronicle and real git run the same command line, with identical identities and dates (so even commit ids must agree). Random sequences over 7 files in 3 directories: add (paths, globs, `-A`, `-u`), commit (`-a`, `--amend`, `--allow-empty`), branch / switch / checkout (incl. `-b`, `--detach`, `-`), merge (`--no-ff`), rebase, cherry-pick, revert, reset soft/mixed/hard (also on paths), stash (push, pop, apply, drop, `-u`), tag, rm, mv, restore, with half of all conflicts resolved (`checkout --ours .`, add, `--continue`) and half aborted. After **every** step: success vs failure, HEAD commit id, HEAD tree id, `status --porcelain`, every branch and tag, and every file of the work tree are compared. The shipped default (60 sequences, 1,440 steps, seed 1) has **0 mismatches**. Larger runs (`node chronicle/tests/fuzz.test.mjs 150 24 <seed>`) found a dozen real bugs on the way (all fixed: e.g. amend of an empty commit, `checkout --ours .` with nothing unmerged, unrelated histories, state left behind by a stopped pick, `switch` refusing during a merge); the last full-length run (seed 8, 150 sequences, 3,584 steps) still stopped on **2 mismatches** (one `cherry-pick --continue` after a resolved conflict in detached HEAD creates a commit with a different id, one `cherry-pick --abort` after `checkout` has leftover state), so the engine is **not** claimed to be identical to git in every sequence |
| 8 | **blame** and **bisect** vs git | blame: **524 of 524** lines (12 random histories with merges) attributed to the same commit as `git blame --porcelain`. bisect: **14 of 14** histories (7 linear, 7 with merges) end on the same first-bad commit, and the **sequence of commits tested is identical** in all 14 |
| 9 | Browser (headless Edge, real mouse and key events through `tools/browse.mjs`) | 0 console errors on `file://` and `http://`; all **10 tutorial scenarios** driven to completion by clicking their command buttons (every step ticks); merge with conflict resolved through the Conflicts tab; rebase animation frames; object inspector (3 tabs); staging view; the scripted history runs to the end (39 objects, 5 refs); light/dark; 390 px and 375 px phone layout with no horizontal page scroll; reload restores the repository from IndexedDB |

### Deliberate divergences

These are real differences from Git, none of them reached by the fuzz or the branch-merge generators:

- **Renames.** `status`, `diff`, `show` and the commit summary detect only **exact** renames (identical content); there is no similarity
  detection, and **merges do not follow renames** (Git's ort would apply an edit on one side to a file renamed on the other).
- **`log --graph`** uses Chronicle's own lane layout (it is not a port of Git's graph state machine). On 48 random branchy histories (34 with merges, `--all` and a single branch) the text was **byte-identical in 48 of 48**; a hand-made history in which two merges interleave still differs: Git draws one extra collapsing line (`|/|`) that this layout does not.
- **Histogram diff** matches git in 99.6 % of random cases, not 100 % (tie-breaking between equally long common runs).
- **No editor.** `git commit` without `-m`, `tag -a` without `-m` and `rebase -i` need an editor and say so. Octopus merges (several heads) are not implemented.
- **Merge commits in `show`/`log -p`** print no combined diff (Git prints `--cc`).
- **`.gitignore`** supports the common subset (globs, `**`, directory patterns, negation, nested files), not every corner of the spec.
- **Stash** supports `push [-u] [-m]`, `list`, `show`, `apply`, `pop`, `drop`, `clear`, `branch`; `--index` is accepted but does not restore the staged state separately.
- **Blame** has no `-C` / `-M` move detection and no `--follow`.
- **No remotes.** `fetch pull push clone remote` explain that Chronicle is offline; there is no upstream tracking.
- **Packs.** Only index version 2; no `.rev`, bitmaps, multi-pack-index, commit-graph or cruft packs. The delta search is simpler than Git's, so packs come out larger (2.5 MB of text became 26 KB of deltas in the pack tests; real git makes smaller packs).
- **SHA-1 only** (no sha256 object format, no collision detection). Index extensions are skipped on read; index v4 is not read.
- **Text.** Messages and hints are close to Git's but abbreviated in places; the tests compare state (ids, trees, status, files), not message text. Empty directories cannot exist in the work tree model.
- **File modes and symlinks** are supported by the engine, the tar and the object model (and the object tests), but the fuzz ran on Windows where Git does not track the executable bit, so mode changes were not fuzzed.

## What was NOT verified

- **Real hardware, other browsers.** Only headless Edge was driven. Touch gestures, screen readers and forced-colours mode were not tested; controls have labels, roles and visible focus, but the graph is a pointer-first view.
- **Persistence across a browser restart.** A page reload restores from IndexedDB; the localStorage fallback path was written but not exercised, and quota errors are caught silently.
- **Big repositories.** Measured in node on a 1,500-commit, 7,500-object repository: create 1,500 commits in 0.5 s, `log --all` in 90 ms, `gc` (delta search over 7,500 objects) in 1.5 s, tar export in a few ms. The SVG graph redraws every row on each update and was only used with a few dozen commits.
- **Git features not listed above** (submodules, worktrees, hooks, filters, `.gitattributes`, `core.autocrlf`, sparse checkout, signed commits and tags, notes, replace refs, partial clones) are absent, not approximated.
- **The animation timing** was judged from screenshots at several instants, not measured frame by frame; `prefers-reduced-motion` shortens it to nothing.
- **Exact output text of every command** against Git. The fuzz compares repository state after each command, not what is printed.

## Post-Creation Summary

**Plan.** Core first, as pure modules proven against real Git (codec, objects, diff, merge, packs, tar, repository, revisions, commands), then the interface around them. Real git was the oracle from the first hour, which is why the mismatch reports below are specific.
**Decisions.** The diff and merge are ports of xdiff's algorithms, not a "good enough" LCS, because byte equality with `git diff` and `git merge-file` is a much sharper test than plausibility. Text is handled as binary strings in the diff layer so invalid UTF-8 survives. The graph is diffed between updates and animated by CSS transitions on keyed SVG elements.
**Problems and fixes.** The histogram diff differs from Git in rare ties; the bisect midpoint needed Git's exact walk order (roots unchecked, merges before single-parent commits, oldest first) to test the same commits; criss-cross merges only agreed with Git once the virtual base was folded oldest-first with 9-character markers; `commit --no-edit` after a conflict keeps the `# Conflicts:` block, so the fuzz found that ids diverged until the engine kept it too; a deleted file in the work tree counts as clean for checkout-style overwrites but not for `rebase`; `git checkout --ours .` with nothing unmerged restores every file from the index.
**Size.** About 6,100 lines excluding this file: engine 4,100 (JavaScript), interface 1,200 (JavaScript, CSS, HTML), tests 950.
