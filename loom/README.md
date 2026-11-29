# LOOM

**A Figma-style vector canvas whose document is a CRDT: open it in two browser tabs and edit the same file live, with no server. Bezier pen, snapping guides, layers, gradients, offline-then-merge, per-user undo. Plain HTML, CSS and JavaScript, zero dependencies.**

![Loom, dark theme, with the demo poster and app screen](screenshots/hero.png)

## Purpose

Loom is a proof of concept for a collaborative design tool that runs entirely in the browser. It exists to show two things at once: a *serious editor* (an infinite zoomable canvas, a real vector pen with editable curves, snapping with equal-spacing guides, a layers tree, an inspector, SVG and PNG export) and a *real collaboration engine* that is small enough to read in one sitting and is tested like a distributed system rather than demoed like a toy.

The collaboration is honest about its reach: **it syncs between tabs and windows of the same browser on the same machine** (BroadcastChannel, with a `storage`-event fallback). There is no server and no network traffic of any kind. The engine itself is transport-agnostic - the same code is exercised in the tests over a simulated lossy network with partitions - so putting a WebSocket under it would be a transport swap, but that part is not built or claimed here.

## Feature tour

### Canvas and tools
- **Infinite canvas.** Wheel zooms smoothly to the cursor (eased), pinch zooms, `Space`-drag / middle mouse / the Hand tool pan, trackpad scroll pans, `Shift+1` fits everything, `Shift+2` fits the selection. Dotted grid that re-spaces itself with zoom, rulers with a selection range and cursor tick, a minimap you can click or drag.
- **Tools:** Move (`V`), Frame (`F`), Rectangle (`R`), Ellipse (`O`), Line (`L`), Polygon (`Y`), Star (`S`), Pen (`P`), Text (`T`), Hand (`H`). Shift constrains (square, 45 degrees), Alt draws from the centre.
- **Selection:** click, Shift-click, marquee, double-click to step into a group, Ctrl-click for deep select. Move, resize (8 handles, Shift = keep ratio, Alt = from centre) and rotate (outside the corners, Shift = 15 degree steps). Alt-drag leaves a copy. Dragging into or out of a frame re-parents without moving the pixels.
- **Structure:** group / ungroup, frames that clip, z-order (`[` `]`, `Ctrl+[` `]`), align (6 ways, to the selection or to the parent frame) and distribute, lock and hide, duplicate, copy/paste (works *across tabs*).
- **Inline text:** click to type directly on the canvas (a transparent textarea laid over the object with the exact world-to-screen matrix), wrapping in a fixed-width box, font family, size, weight, alignment and line height.

### The pen and vector editing
- Click for corner points, click-drag for smooth points with mirrored handles, click the first point to close, `Enter`/`Esc` to finish an open path, `Backspace` to take the last point back.
- **Edit points** (double-click a path, or `Enter`): drag anchors and handles, `Alt` breaks the mirror, double-click a segment to insert a point *without changing the curve* (de Casteljau split), double-click a point to switch smooth/corner, `Delete` removes points. Rectangles, ellipses, polygons and stars convert to editable paths.

![Pen tool in edit mode: anchors, mirrored handles](screenshots/pen-edit.png)

### Snapping guides
Pink guides for edges, centres and **equal spacing** (with measured gap markers), shown live while you move, resize or draw; hold `Ctrl` to switch snapping off.

![Snapping: alignment guides and equal gaps](screenshots/snapping.png)

### Styling and inspector
Solid, linear and radial gradient fills with a stop editor (click the bar to add a stop, drag to move), strokes (width, dash, cap, join), corner radius, opacity, blend modes, drop shadow, layer blur, polygon/star point counts. A custom colour picker (saturation/value, hue, alpha, hex, swatches taken from the document). Number fields scrub: drag the label.

![Inspector with a radial gradient editor and the colour picker](screenshots/inspector-gradient.png)

### Layers
A nested tree, top layer first: rename (double-click), hide, lock, collapse, **drag to reorder** (drop above, below, or inside a frame/group), and a coloured dot on any layer another collaborator has selected.

### Collaboration
- Open **Second window** in the top bar (or any other tab). Both show the same document; each has a name (Fox, Heron, Otter...) and a colour.
- **Presence:** the other person's named cursor, their selection outline (with a name tag), and a *live preview of whatever they are dragging*, before they let go. A collaborator avatar stack and a live/offline pill in the top bar.
- **Offline switch.** While offline, operations queue locally (the pill counts them) and nothing arrives. Switch back on and both sides trade what the other lacks; conflicts resolve identically on both.
- **Per-user undo/redo.** `Ctrl+Z` undoes *your* last change only; if someone else has since changed the same property, theirs is left alone.
- The document is saved in IndexedDB (localStorage if that is unavailable) and survives a reload.

| Tab A (Otter) | Tab B (Heron) |
|---|---|
| ![Tab A](screenshots/collab-a.png) | ![Tab B](screenshots/collab-b.png) |

*Captured by the real two-tab test: A (right) is dragging a new rectangle; B shows A's cursor, its selection and the rectangle moving live.*

### Export
SVG (gradients, clipping, shadows, blur, blend modes, text - one self-contained file) and PNG at 1x/2x/3x, for the whole page or the selection, from the Export menu or the inspector.

### Phones
At phone width the panels become bottom sheets (Layers / Design), the tool belt scrolls, and the canvas takes one-finger pan on empty space plus two-finger pinch and pan.

![Phone layout with the Design sheet open](screenshots/mobile.png)

## Run it

Double-click `index.html` (no install, no server). Everything works from `file://`, including cross-tab sync.

Optionally serve it: `python -m http.server` in the repository root and open `/loom/`, or `npm run serve`.

To see collaboration, click **Second window** (top right) and arrange the two windows side by side. Draw in one, watch the other.

URL parameters (mostly for testing): `?room=name` separate documents, `?transport=ls` force the `storage`-event transport, `?storage=ls` force localStorage persistence.

## Controls and keyboard shortcuts

Press `?` in the app for the full sheet.

| Action | Keys |
|---|---|
| Tools | `V` `F` `R` `O` `L` `Y` `S` `P` `T` `H` |
| Undo / redo (own edits) | `Ctrl+Z` / `Ctrl+Shift+Z` or `Ctrl+Y` |
| Duplicate, copy, cut, paste | `Ctrl+D`, `Ctrl+C`, `Ctrl+X`, `Ctrl+V` |
| Group / ungroup | `Ctrl+G` / `Ctrl+Shift+G` |
| Forward / backward, to front / back | `]` `[`, `Ctrl+]` `Ctrl+[` |
| Nudge | arrow keys (`Shift` = 10 px) |
| Delete | `Delete`, `Backspace` |
| Select all | `Ctrl+A` |
| Hide / lock | `Ctrl+Shift+H`, `Ctrl+Shift+L` |
| Edit points / enter group | `Enter` |
| Zoom | wheel or pinch (to cursor), `+` `-`, `Shift+1` fit, `Shift+2` selection, `Shift+0` 100% |
| Pan | `Space`-drag, middle mouse, Hand tool, `Shift+wheel` |
| Rulers | `Shift+R` |
| Constrain / from centre / no snap | `Shift` / `Alt` / `Ctrl` while dragging |
| Cancel a drag, leave a tool | `Esc` |

## How it works

### File map

```
loom/
  index.html            shell: top bar, layers, stage, inspector, bottom-sheet tabs
  css/loom.css          design tokens, light/dark themes, components, phone layout
  js/
    crdt.js             PURE  the replicated document: LWW registers, Lamport clocks, fractional index, undo
    peer.js             PURE  the sync protocol (hello / ops / state vectors)
    geom.js             PURE  matrices, Bezier math, hit-testing helpers, snapping, align/distribute
    scene.js            PURE  registers -> drawable scene: tree rules, matrices, bounds, hit-testing, text layout
    actions.js          PURE  edits as property writes: group, reparent, reorder, scale/rotate, paths
    export.js           PURE  scene -> SVG
    demo.js             PURE  the first-load document, as a fixed list of operations
    persist.js          IndexedDB / localStorage / memory op log
    store.js            the session: replica, BroadcastChannel transport, presence, selection, clipboard, scene cache
    view.js             camera and eased zoom
    render.js           canvas 2D renderer (+ PNG export)
    overlay.js          SVG overlay: handles, guides, pen preview, vector anchors, remote cursors
    tools.js            pointer state machine for every tool
    inspector.js layers.js picker.js icons.js app.js   UI
  tests/
    crdt.test.mjs       convergence fuzz + unit tests of the engine
    geom.test.mjs       geometry, snapping, Bezier hit-testing, scene hit-testing, SVG export, demo doc
    twotab.test.mjs     real two-tab run in a headless browser
```

The seven modules marked PURE are UMD files: the page loads them with plain `<script>` tags and Node `require`s the same files in the tests.

### The CRDT

A document is a set of **objects**; an object is a bag of **properties**; every property is a **last-writer-wins register**. A write is an operation `{r, n, c, o, k, v}`: replica id, per-replica sequence number, Lamport clock, object, key, value. A register keeps the operation that wrote it and compares `(c, r)`: higher Lamport clock wins, ties go to the larger replica id. Applying an operation is therefore commutative, associative and idempotent, so replicas that have seen the same *set* of operations agree regardless of order, duplication or delay.

Structure is expressed in the same registers, which is what makes concurrent structural edits safe:

| Concern | How it is a property |
|---|---|
| Layer order | `pos`, a **fractional index** (base-62 string). Siblings sort by `(pos, id)`; moving a layer writes one `pos`. Concurrent inserts into the same slot tie-break by id. Appends and prepends stay short (a step, not a halving). |
| Grouping, frames | `parent` (id or `null`) |
| Delete | `deleted`, a **tombstone**; objects are never removed, so a concurrent edit to a deleted object still merges, and undo is just another write |
| Hide, lock, name, colours... | one register each |

Rules that make the *derived* tree identical everywhere (all computed from state alone, in `scene.js`): a missing or non-container parent means "the page"; if two users drag A into B and B into A at once, the parents form a cycle and the member with the smallest id goes back to the page; an object is alive only while it and every ancestor are not deleted.

**Sync.** Every replica keeps the full operation log. `vector()` is the contiguous prefix received per replica; `missing(vector)` is what a peer lacks (it may include a few duplicates, which `apply` ignores). A tab that opens or reconnects broadcasts `hello {vector}`; every peer answers with the operations it lacks plus its own vector, and asks for a return delivery if it is ahead. A periodic `hello` repairs anything a lossy transport dropped. "Offline" simply stops sending and receiving: the log *is* the queue.

**Presence is not in the document.** Cursors, selections and in-progress drags travel as ephemeral messages (throttled to about 30 per second). A drag is previewed on other screens through transient *overrides* and committed as ordinary operations on release; that keeps the operation log small (one transaction per gesture, not one per mouse move).

**Per-user undo.** A transaction records, for every property it wrote, the value it replaced. Undo writes those old values back as *new* operations (so they win and sync like anything else) but only where my write is still the visible one; a property someone else has changed since is skipped. Redo is symmetrical. Creating an object is undone by tombstoning it.

**Seeding without duplicates.** The demo document is a fixed list of operations from a pseudo replica with fixed ids and clocks. Two tabs that both open on an empty database generate *identical* operations, which merge to nothing, so there is never a doubled poster.

### Rendering
Canvas 2D draws fills, gradients, strokes, shadows, layer blur and blend modes; frames clip, groups and frames with effects render to an off-screen layer first. Culling skips what is off-screen. All handles, guides, labels and cursors are an SVG overlay regenerated per frame. Gestures are previewed through the override map, so the canvas never has to be told about "in-progress" objects. Frame cost on the demo (63 objects) is about 1 ms for the canvas and 0.1 ms for the overlay in headless software rendering.

### Notable decisions
- **Property-level LWW, not text-style CRDTs.** A design document is mostly independent scalar properties; registers give the right merge semantics (two people colouring the same shape: one wins, deterministically) with very little code.
- **Groups have no size or rotation of their own.** A group is a translation plus its children; its box is computed, and rotating or scaling a group writes to its members. That removes a whole class of "stale group bounds" conflicts.
- **`false` means "none", `null` means "unset".** A null register is an absent value, so "no fill" is stored as `false`.
- **Paths are stored in a viewbox** (`pts` + `vw`, `vh`), so resizing a path is just two registers.

## Mock data

Everything is invented: the festival poster ("Aurora Festival 2027", Reykjavik harbour), the "Tidepool" habit tracker and its user "Mara" do not exist. There is no network, no analytics and no real data; the only things that leave the page are messages to your own other tabs.

## Design notes

- **Palette.** A neutral shell (warm greys in light, near-black in dark) so artwork is the colour on screen; one accent, emerald (`#079a72` light / `#34e0a8` dark) for selection, focus and primary actions; and a hot pink reserved for the *guides*, so a snap line can never be confused with UI chrome. Collaborators get their own hues (orange, blue, violet, amber, red, cyan, magenta, lime).
- **Type.** Segoe UI Variable / system UI stacks, tabular numerals in every numeric field, mono for hex and rulers.
- **Motion.** Eased wheel zoom with a fixed point under the cursor, an eased zoom-to-fit on load, spring on tool and button presses, panels that slide in once, pulsing sync dot, collaborator avatars that pop in. `prefers-reduced-motion` shortens everything to near zero.
- **Details.** Scrub-on-label number fields, custom range sliders and scrollbars, focus rings everywhere, no emoji (a hand-drawn SVG icon set), size tag under the selection, angle tag while rotating, rotate/resize cursors.

## Limitations and ideas

- **Same browser, same machine only.** No server, no WebRTC, so no collaboration across devices. The engine is transport-agnostic; a relay is the obvious next step.
- **The operation log is never compacted.** Drags are previewed, not logged, which keeps it small, but a very long-lived document would want snapshots (the registers already *are* a snapshot) and tombstone collection.
- **Last writer wins per property.** Two people editing the same property at once keep one value; two people editing *different* properties (position vs colour) both survive. Gradients are one register, so concurrent edits to different stops of one gradient do not merge.
- **Approximations.** Resizing a multi-selection scales members in world axes (rotated members are approximate); an object dropped into a *rotated* frame keeps its rotation but not exact shear-free placement for groups; the text editor is plain text (no rich runs); no boolean operations, auto-layout, constraints, components, or images.
- **Browsers.** Built and checked in Chromium (Edge). Firefox and Safari are untested; layer blur uses `ctx.filter`, which Safari lacks (the blur is skipped there).
- **Not built, but wanted:** rulers you can drag guides from, a context menu, snapping to the grid, nested undo grouping for text typing, a history/time-travel view over the operation log.
- The page exposes `window.__loom` (store, view, modules) purely so the browser tests can drive it.

## Verification

```powershell
node loom/tests/crdt.test.mjs     # engine: unit tests + convergence fuzz       (~5 s)
node loom/tests/geom.test.mjs     # geometry, snapping, hit-testing, export     (<1 s)
node loom/tests/twotab.test.mjs   # two real tabs in headless Edge/Chrome       (~20 s)
npm test -- loom                  # all of the above plus a console-error check of the page
```

- **Convergence fuzz** (`crdt.test.mjs`): 60 randomized runs (seeds 1-10 with 2,000 operations each, seeds 100-149 with 300 each) of 2 to 4 replicas performing random create / move / resize / style / reorder / delete / group / ungroup / re-parent (cycle-prone on purpose) / duplicate / undo / redo, with random message delay and reordering, 15-30% duplicated messages, partitions that split and heal, replicas going offline and back, and (on every fourth seed) 8% message loss repaired by the anti-entropy hello. At the end all replicas must have an identical canonical state *and* identical tree order, and a fresh replica that merges every logged operation in a shuffled order must match too. It also checks, 2,400 times, that undo/redo never overwrites a value another user wrote. About 145,000 operations in total.
- **Unit tests:** fractional-index ordering (5,000 random insertions stay sorted and never end in the zero digit), LWW tie-breaks in every arrival order, tombstones, state-vector gaps, undo of own operations only, late-joiner handshake, parent cycles, group/ungroup/reorder/align/distribute/rotate/scale/reparent, Bezier splitting, bounds and nearest-point hit-testing, snapping (edges, centres, equal spacing, resize), scene hit-testing (rotated, clipped, locked, groups), SVG export well-formedness, and the demo document.
- **Two real tabs** (`twotab.test.mjs`): launches one headless browser, opens two tabs on one profile and drives tab A with real mouse events. Checks (19 per run, run three times: BroadcastChannel over `http://`, the `storage`-event transport with localStorage persistence, and BroadcastChannel over `file://`): each tab sees the other; both show the same seeded document; A's cursor reaches B in world coordinates and is rendered; a rectangle drawn in A appears in B (a few milliseconds after mouse-up); B sees A's rectangle move before A releases the mouse and knows A's selection; offline edits on both sides diverge, queue, then converge to an identical state after reconnecting, with the conflicting colour edit resolved the same way; B's undo removes only B's change; the document survives a reload; no console errors.

## Post-Creation Summary

**Plan.** Build the engine first and prove it, then the editor on top of it, then verify as a system. Order: CRDT + sync protocol + fuzz test; geometry and scene; export; first render; tools; panels; collaboration UI; two-tab harness; polish and documentation.

**What got built.** About 2,800 lines of JavaScript in 18 modules, a 236-line stylesheet and one page, plus 500 lines of tests. Seven modules are pure and shared between the page and Node. No dependencies, no build step, no network.

**Key decisions and trade-offs.** Registers instead of a text CRDT; fractional indexing for layer order; tombstones; previews as transient overrides instead of operations (keeps the log small and makes remote drags cheap); groups without their own box; the demo seeded as deterministic operations so tabs never double it. Rendering is canvas 2D plus an SVG overlay (as specified) with the overlay regenerated per frame rather than diffed - simple and fast enough at this size.

**Problems hit and how they were solved**
- *Fractional keys grew by one character every ~5 appends* with the textbook midpoint algorithm; appends and prepends now step to the next digit (2,000 appends stay under about 70 characters).
- *"No fill" turned grey:* a `null` register means "unset", so a shape saved with `fill: null` got the default fill back. Explicit "none" is now `false`.
- *The page jumped on phones:* scrolling the selected layer row into view also scrolled the document when the bottom sheet was off-screen. Now the list scrolls itself.
- *The two-tab test crawled for a minute:* CDP input to a background tab blocks until it is visible; the harness now activates the tab it drives. Another flake came from asserting a world position while the opening zoom animation was still running.
- *Test harness quirks:* a `Page.captureScreenshot` taken with the help overlay open made the next CDP key event hang (a synthetic key event is fine, so it is the harness, not the page); a couple of screenshots came back with the page tiled twice at the bottom - re-running produced clean ones.

**Verified.** Everything listed under *Verification*, plus: 0 console errors and 0 warnings on load and through the scripted interaction runs in light, dark and phone-size viewports (the `npm test` page check, and the scenarios below); real mouse scenarios for selecting, drawing every shape tool, the pen (including closing, edit mode, dragging a handle), snapping guides and equal-spacing markers, resize and rotate handles (checked numerically), undo/redo, marquee + group, layer drag-reorder and rename, wheel zoom (the world point under the cursor moves by 0.00), space-drag pan, text creation and inline editing, gradient editor and colour picker, the keyboard commands, copy/paste/duplicate/lock/hide, SVG and PNG export (non-empty, well-formed, pixel sampled), the help sheet and theme switch; two random "monkey" runs in the page (160 and 240 actions: random tools, drags, clicks, double-clicks, keys, wheel, offline toggles, typing) ended with no console errors, a scene that renders, a valid SVG export, and a log that replays to the identical state; and dragging a layer into a frame (re-parents, keeps its place on the page), Alt-drag duplicate and double-click into a group with real mouse events (dragging a layer *out* of a frame goes through the same code path but was not separately exercised). Four visual review rounds with the screenshots read back and fixed (first render; interaction states; collaboration and phone layouts; final light/dark passes). Frame cost measured in headless software rendering.

**Not verified.** Firefox and Safari; a real touch device (pinch and one-finger pan were exercised with synthetic pointer events and Chromium's phone emulation); screen readers (roles and labels are in place but it was not tried); a formal contrast audit; documents far larger than the demo (the scene is rebuilt from the registers on change, which is fine for hundreds of objects but not measured at tens of thousands); collaboration beyond two live tabs in the browser (the fuzz covers four replicas, the browser test covers two); long-running memory behaviour.

**Size.** See the file counts in the repository; at the time of writing: 18 JS modules in `js/` (2,811 lines), `css/loom.css` (236 dense lines), `index.html` (89), 3 test files (500), 7 screenshots.
