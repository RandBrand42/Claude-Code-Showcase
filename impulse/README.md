# Impulse

### A 2D rigid-body physics engine written from scratch, with a sandbox that shows you what the engine is thinking.

![Impulse: a 20-row pyramid with contact points and impulse arrows coloured by magnitude, the energy and momentum strips, the rewind timeline and the warm-start versus cold-start convergence chart](screenshots/hero.png)

## Purpose

Impulse is a physics engine, not a wrapper around one. Circles, convex polygons, capsules and edges collide through a dynamic AABB
tree, SAT with Sutherland-Hodgman clipping (or GJK and EPA), and a sequential-impulse solver with warm starting, a 2x2 block solver for
two-point manifolds, friction, restitution, split-impulse or Baumgarte position correction, nine joint types, islands, sleeping and
continuous collision detection. Around it is a canvas sandbox: draw shapes, pin, hinge, spring and weld them, throw them around with a
mouse joint, rewind the last ten seconds exactly, and turn on overlays that draw the broadphase, the contacts and their impulses, the
islands, the joint reaction forces, and the solver's convergence.

It is for anyone who wants to see why a box stack stands, what warm starting is worth, how a bullet is stopped by a 10 cm wall, or
what an island is. Everything is plain JavaScript with **zero dependencies, no build step and no network**. All scenes are mock
scenes built by code; the physics is deterministic (same inputs, bit-identical hash), which is also what makes rewind exact.

## Feature tour

![The debug overlays on three ragdolls: the AABB tree, contact points with impulse labels, joint anchors and reaction forces](screenshots/overlays.png)

**The engine** (`js/`, pure UMD, runs in node as well as the page; units are metres and seconds, step 1/60 s)

- **Shapes**: circle, convex polygon with radius rounding, capsule, edge and chain, compound bodies, and automatic convex decomposition of any
  drawn simple polygon (ear clipping, then Hertel-Mehlhorn merging into pieces of at most 8 vertices).
- **Broadphase**: a dynamic AABB tree with fat AABBs (0.1 m margin plus a predictive extension along the motion), a surface-area insertion
  heuristic and AVL-style rotations; a pair manager that reports begun and ended pairs.
- **Narrowphase**: circle-circle, polygon-circle and capsule-circle by Voronoi regions; polygon / capsule / edge pairs by SAT on face normals
  and clipping, with a closest-feature path for rounded corners; or GJK distance plus EPA penetration for the normal, then the same
  clipping. Manifolds have up to two points, **feature ids** (so impulses persist across frames) and speculative points up to 2 cm of
  separation.
- **Solver**: sequential impulses, warm starting, accumulated-impulse clamping, Coulomb friction, restitution with a 1 m/s threshold
  (applied after the iterations from the pre-solve velocity, by a block solve for two points), and a 2x2 block LCP for two-point
  manifolds. Optional substeps.
- **Position correction (a choice, documented)**: the default is **split impulse**. Penetration is removed with separate pseudo-velocities
  that move the bodies but never enter the real velocity, so resolving an overlap cannot add kinetic energy. **Baumgarte** (a bias velocity)
  is a toggle; it is simpler but injects energy (the fuzz test measures it). Joints always use non-linear Gauss-Seidel position
  iterations.
- **Joints**: revolute (limits, motor), distance / spring (frequency and damping), rope (maximum length), prismatic (limits, motor), weld, wheel
  (suspension spring and motor), pulley, gear and mouse joints, all with warm starting and reaction forces.
- **Islands and sleeping**: union-find islands over contacts and joints; an island sleeps after 0.5 s below 1 cm/s and 2 deg/s; touching it
  with an awake body, or a joint, wakes it.
- **Continuous collision**: bodies that move more than half their size per step are swept against static geometry by conservative advancement
  (GJK distance with a rotation-aware speed bound); bodies flagged *bullet* are also swept against moving bodies.
- **Queries and filtering**: ray casts, shape casts (time of impact), AABB and point queries; categories, masks and groups; sensors with begin
  and end events; an optional buoyancy region.
- **Determinism and rewind**: contacts are processed in shape-id order, bodies in id order, nothing in a step uses a clock or a random number.
  `saveState` / `loadState` capture bodies, fat AABBs, contact impulses and joint impulses, so restoring a snapshot and stepping on reproduces
  the original run bit for bit, including across bodies added or deleted in between.

**The sandbox**

![Rewinding the last ten seconds of Newton's cradle: the timeline shows -2.90 s and the Live button](screenshots/rewind.png)

- **Draw**: boxes, circles, capsules, click-by-click polygons, and free sketches (simplified with Ramer-Douglas-Peucker, then decomposed;
  self-intersecting outlines fall back to the convex hull and say so). **Static** makes the next shapes static.
- **Joint tools**: Pin (revolute to the world), Hinge (two bodies), Spring, Motor, Weld, Rope, Delete. The Drag tool grabs bodies with a
  mouse joint; a click selects and opens the **inspector**, where mass, inertia, restitution, friction and damping are editable live.
- **16 scenes**: sandbox, a 20-high pyramid (210 boxes), a domino run, Newton's cradle, ragdolls on a staircase, a car with wheel-joint
  suspension on hills, a Rube Goldberg machine, a bridge of revolute joints, a catapult, a tower of thin cards, a pendulum wave, an elastic
  collision lab, gears and pulleys, a buoyancy harbour, a bullet against a thin wall, and a 600-body stress test.
- **Time**: pause, single step, slow motion down to 1/30, **hold R or drag the timeline to rewind** the last 10 s (up to about 110 MB of
  snapshots, so large scenes keep a shorter window), then play on from there.
- **Debug overlays**: contacts (normal arrows scaled and coloured by impulse, labels in newtons when zoomed in), the AABB tree by depth, fat
  and tight AABBs, islands in colour, sleeping bodies dimmed, joint anchors / limits / springs, joint reaction forces, velocity vectors,
  centres of mass, and where CCD stopped a body.
- **Solver lab** (Debug tab): iteration and substep sliders, split impulse / Baumgarte / none, SAT versus GJK+EPA, switches for warm
  starting, block solver, CCD and sleeping, gravity, and a **convergence experiment** that restores the current state, wakes everything and
  runs short rollouts for 1 to 32 iterations, cold-started and warm-started, to plot penetration against iterations.
- **Live graph**: kinetic, potential and total energy, linear momentum and angular momentum for the last 15 s.

![The stress test with islands coloured: the pile is one island while falling bodies are their own](screenshots/islands.png)

**Phone layout.** Under 760 px the tool palette becomes a scrolling bar and the panel a bottom sheet (tap or drag the handle); the
conservation graph moves into a Graph tab. Pointer events carry mouse, pen and touch; two fingers pan and pinch.

![Phone layout at 375 px](screenshots/mobile.png)

![Light theme: the bridge under load with contacts and reaction forces](screenshots/light.png)

## Run it

Double-click `index.html`, or serve the repo root (`npm run serve`) and open `/impulse/`. Add `#car` (any scene id) to the URL to open a
scene directly. Tests: `node impulse/tests/analytic.test.mjs` (and the other `*.test.mjs` files), or `npm test -- impulse` from the repo
root (it also opens the page in headless Edge and requires zero console errors).

## Controls

| Action | Keys / gesture |
|---|---|
| Tools: drag, box, circle, capsule, polygon, sketch | `V`, `B`, `C`, `K`, `P`, `F` |
| Joint tools: pin, hinge, spring, motor, weld, rope, delete | `1` to `7` |
| Static toggle, delete selection, close polygon, cancel | `S`, `Del`, `Enter`, `Esc` |
| Pause / step / rewind (hold) / reset | `Space`, `.`, `R`, `Backspace` |
| Scene previous / next | `[`, `]` |
| Overlays: contacts, islands, AABB tree, all on / off | `T`, `I`, `H`, `G` |
| Pan, zoom, fit | right-drag or two fingers, wheel or pinch, `0` |
| Drive the car | arrow keys or `A` / `D` |
| Theme, help | `L`, `?` |

## How it works

| File | Role |
|---|---|
| `js/util.js` | Tolerances, seeded RNG (tests and scenes only), the bit-exact state hasher |
| `js/geometry.js` | Convex hull, ear clipping, Hertel-Mehlhorn, polygon cleaning and simplification |
| `js/shapes.js` | Circle / polygon / capsule / edge as "core plus radius", mass data, AABB, ray cast |
| `js/tree.js` | Dynamic AABB tree and the broadphase pair manager |
| `js/gjk.js` | GJK distance, EPA penetration, conservative-advancement time of impact |
| `js/collide.js` | SAT and clipping, circle and capsule cases, the GJK-based manifold, feature ids |
| `js/joints.js` | The nine joint types |
| `js/world.js` | Bodies, contacts, the step, islands, sleeping, CCD, queries, snapshots, fluids |
| `js/scenes.js` | The 16 scenes (state that scripts keep is plain numbers so rewind can restore it) |
| `js/render.js`, `js/graphs.js`, `js/app.js`, `css/` | Canvas renderer and overlays, charts, tools, time control, UI |

**One shape model.** Every shape is the Minkowski sum of a *core* (one point, a segment, or a convex polygon) and a disc of radius `r`.
A circle is a point plus a radius, a capsule a segment plus a radius, an edge a segment with zero radius. GJK, EPA, SAT and time of
impact therefore handle every pair, and rotation bounds for CCD use only the core points (the radius does not rotate).

**The step.** Narrowphase for every contact with an awake body; wake sleepers that are touched; islands; integrate velocities; initialise
joints and contacts and warm start; iterate (joints first, then per contact friction before normal); restitution; split-impulse pseudo
velocities; integrate positions; Gauss-Seidel position iterations for joints; CCD; sleep timers; broadphase update and new pairs. With
`substeps = n` this runs n times with `dt / n`.

**Why the clipped manifold can be exact.** SAT finds the face with the largest (least negative) separation on either polygon and keeps the
first polygon's face unless the other is better by 0.1 of the linear slop, so the reference face (and the feature ids) do not flip-flop
between frames. The incident edge is clipped to the reference edge's side planes. Separated polygons whose closest features are two
vertices produce a single vertex-vertex contact, which is what makes rounded corners behave. The GJK path obtains the normal from EPA
(always a face normal of one of the polygons) and goes through the same clipping, with the same hysteresis.

**Position correction.** Baumgarte feeds `beta * penetration / dt` into the velocity constraint, so the correction becomes kinetic energy.
Split impulse solves the same constraint a second time on pseudo-velocities that are integrated into the positions and then thrown away,
so the real velocities stay clean. The cost is that joints, which use position projection instead, are corrected separately.

**Speculative contacts.** Manifold points exist up to 2 cm of positive separation with the bias `-separation / dt`, so a body may close
the gap but not pass through it in one step. Beyond that, CCD takes over.

## Mock data

There is no external data. Scenes are built by code from fixed seeds; the random-scene generator used by the tests is seeded too.

## Verification

All of it was actually run: **4,510 checks in 12 test files** under `impulse/tests/` (`node impulse/tests/<name>.test.mjs`; the whole set
takes about 35 s), plus the browser. Numbers are from this machine (Node 22, Windows 11, headless Edge).

| Check | Result |
|---|---|
| Analytic: projectile | Matches the semi-implicit Euler solution to 1e-9, and the closed form to within the integrator's documented error g t dt / 2 (worst 0.204 m at 2.5 s, dt 1/60; half that at 1/120) |
| Analytic: pendulum period (revolute joint, exact elliptic-integral value, first two periods) | dt 1/60: error 0.006 % at 0.05 rad, 0.046 % at 0.5 rad, 0.65 % at 1.0 rad, 3.1 % at 1.5 rad. dt 1/240: 0.000 %, 0.011 %, 0.18 %, 0.97 %. Error ratio 1/240 : 1/60 is 0.25 to 0.3 (first order). The cause is documented below |
| Analytic: Coulomb friction | Flat slide stops at v0^2 / (2 mu g) minus the integrator's v0 dt / 2 (within 0.5 % of the exact discrete answer); a block on a 25 degree incline slides 6.695 m vs 6.640 m (0.83 %) and 3.953 m vs 3.921 m; with mu = tan(theta) + 0.1 it creeps 0.01 mm in 4 s |
| Analytic: springs | Soft distance joint period 1.0036 s at 1 Hz (dt 1/60), 1.0002 s at dt 1/240; hanging mass sits at the static deflection g / omega^2 (2.1126 m both); damping ratios 0.1 and 0.3 give peak ratios within 12 % of theory (implicit Euler damps slightly more) |
| Analytic: collisions | Circles, 5 restitutions x 4 mass pairs: momentum conserved to 1e-9; kinetic energy lost equals (1 - e^2) mu v_rel^2 / 2 to 1e-6 relative; e = 1 loses nothing; oblique e = 1 conserves both momentum components and energy; face-on boxes with two contact points give exact velocities (1e-6) |
| Analytic: rolling disc on 20 degrees | a = 2.2991 m/s^2 vs (2/3) g sin = 2.2801 (the same 0.8 % integrator offset), rolling without slipping to 1 %; a free asymmetric body keeps angular momentum to 1.4e-13 and its COM moves on a straight line |
| Stacking, 60 s | **Pyramid of 20 rows (210 boxes)**: max drift 0.0255 m, rotation 3.9e-3 rad, max penetration 3.8 mm, asleep at 1.65 s; with sleeping off, still velocities below 1e-3 for the full 60 s. **Column of 10**: drift 0.0113 m, asleep at 0.92 s. The same pyramid also stands with Baumgarte (0.0251 m) and with the GJK/EPA narrowphase (0.0255 m); a column of rounded boxes stands |
| Warm starting is real | A 10-row pyramid, max sag after 10 s: warm 4 iterations 0.0150 m, warm 10 0.0052 m; cold 4 iterations 3.66 m (it collapses), cold 10 0.266 m, cold 80 0.0371 m |
| Tunnelling | 100, 500 and 2,000 m/s against a 0.1 m thick wall and a zero-thickness edge, for a circle, a box and a capsule at random heights and angles, 20 trials each: **CCD on: 0 of 360 tunnelled; CCD off: 351 of 360 did** (every case 16 to 20 of 20). Also: 80 rad/s spinning bullets 0 of 20; a 500 m/s bullet rebounds with e = 0.6; a bullet never crosses a thin dynamic plank (0 of 20) while a non-bullet does (at least 16 of 20); slow bodies are never swept |
| Broadphase equivalence | Tree pair set equals the brute-force O(n^2) set of overlapping fat AABBs on **500 random scenes x 8 steps with creation, movement and destruction (4,000 comparisons)** and on **500 random worlds x 24 steps (12,000 comparisons)**, plus 40 long runs with sleeping (420 steps); every pair of overlapping tight AABBs has a contact; fat contains tight every step; tree valid and balanced to 1 at every step (height <= 1.37 log2 n) |
| Narrowphase | **5,000 random convex pairs (polygons, rounded polygons, capsules)**: the deepest manifold point equals the GJK/EPA separation (to 2e-6 m on 2,671 overlapping manifolds; the 3 others used the other polygon's face inside the documented 0.1-slop hysteresis); normals agree with EPA or give an equally valid resolution; normals unit length and pointing from A to B; separated pairs within the margin agree to 3e-16 m; existence agrees with GJK distance away from the margin; 2,000 more pairs with circles |
| Robustness fuzz | **2,000 random scenes, 640,000 steps**: random shapes (including compounds, rounded and chains), stacks, up to 6 joints of 7 types, mass ratios up to 1000:1, speeds up to 30 m/s, bullets, both position-correction modes, both narrowphases: **no NaN or Infinity** (bodies, joint and contact impulses, points); penetration is bounded by one step of closing motion (max / (2 v dt + 0.1 m) = 1.19, median 0.18); passive scenes with split impulse gain at most 0.95 % (p99) of |E0| + m g (the test bound is 5 %); 97.8 % of 1,868 joints never exceed 1 m of constraint error (worst 36.7 m, a pulley between 0.05 kg and 22 kg) |
| Determinism | 12 random scenes x 5 checkpoints: identical hashes run twice in one process and in two fresh `node` processes; a 1e-12 m/s perturbation changes the hash. **Rewind**: `loadState(k)` gives exactly the hash recorded at step k (102 of 102), replaying 270 to 293 steps from two rewind points in 6 scenes reproduces the hash at every step (12 of 12), and snapshots restore across bodies and joints created and deleted in between (10 of 10) |
| Joints | A 10-link revolute chain with a 100x heavier end ball: worst anchor error 107 mm; limits overshoot 2.7 mrad; motor accelerates at T / I (within 0.2 %), saturates exactly at its torque limit and cannot hold a heavier load; reaction force of a hanging body equals m g to 1 %; rigid distance joint under 2,000 kg stretches under 10 mm; prismatic limits, motor and perpendicular lock; wheel suspension compression scales as 1 / omega^2 (within 25 %); motorised wheels drive the car at the rolling speed; Atwood and 1:2 pulleys within 4 % of theory; gears keep omega ratios exactly; rope slack and tension; mouse joint force limit |
| Queries | **4,063 random rays** equal the brute-force closest hit and agree with an independent sphere-tracing oracle on the exact GJK distance field (within the 1e-5 m bound); hit points lie on the surface to 1e-6 m; **shape casts** equal brute force on 200 scenes, touch at the reported time (gap under 1.25 mm) and are clear before it; AABB and point queries equal brute force; sleeping bodies wake on contact and joints carry the wake-up; filters (mask, negative and positive groups) and sensors behave |
| Convex decomposition | **500 random simple polygons** (star-shaped, zigzag, spiral band, staircase, noisy blob; either winding): every piece convex, counter-clockwise and within the vertex limit, **sum of piece areas equals the polygon area to 1e-9**, every sampled interior point is covered, nothing sticks out, nothing overlaps; 14.5 pieces on average; the stroke simplifier keeps every sample within epsilon |
| Scenes | All 16 build and run 10 s without NaN; each does what it says (pyramid sleeps, 34 of 36 dominoes fall, the cradle's fifth ball swings to x = 3.5, ragdoll limbs stay attached within 150 mm, the car drives 30 m without rolling, the Rube Goldberg bucket lowers and lifts the counterweight, the bridge carries 26 loads, the catapult knocks the tower over, the card tower stands for 5 s and falls when hit, pendulum periods within 1 % of 60/(20+i), the lab conserves kinetic energy to 0.2 %, gear ratios, Atwood acceleration, buoyancy, bullets stopped with CCD and through the wall without it, 600 bodies poured) |
| Browser (headless Edge, real mouse and key events) | 0 console errors; every scene loaded; box, circle, capsule, concave polygon and sketch tools; pin, hinge, spring, motor, weld, rope and delete tools; mouse-joint drag; selection and inspector; every overlay; hold-to-rewind and the timeline scrub; slow motion; the convergence experiment; light and dark themes; 375 px and 390 px layouts without horizontal scroll |

### Measured speed

Node 22, one machine (other work was running, so these are noisy; the test bounds are loose):

| Scene | ms per step (average, 95th percentile) |
|---|---|
| 500 bodies (discs, boxes, triangles) filling a bin, 1,700 contacts | 1.6, 2.5 |
| the same 500 bodies piled up and awake | 1.0, 1.1 |
| 1,000 bodies filling a bin, 3,600 contacts | 3.5, 4.6 |
| the same 1,000 bodies piled up and awake | 3.6, 4.1 |
| pyramid of 20 rows, awake | 0.5 to 0.6, 0.6 to 1.0 |
| pyramid of 20 rows, asleep | 0.05 to 0.09 |

Rendering is separate: in headless Edge with software rendering the whole frame (grid, 416 bodies, islands overlay) takes about 1 ms of
script, and the page ran at 13 to 40 fps while other agents were using the same machine.

### Known limits, measured rather than hidden

- **Velocity-level joints dissipate energy.** The pendulum table above is the evidence: the error grows with amplitude and is first order in
  dt. A welded dumbbell loses `(omega dt)^2 / 2` of its spin per step (5.3 % in 2 s at 1/60, 1.4 % at 1/240). Substeps help: a welded 5 m
  cantilever with a heavy tip sags 2.6 m at 10 iterations, 0.83 m at 40, 0.33 m at 100 and 0.09 m at 10 iterations with 4 substeps.
- **Clip points can sit just outside the reference polygon.** For deep overlaps of sharp polygons, 967 of the 4,638 manifold points in the
  narrowphase test were outside the other polygon laterally (by at most their own penetration depth); every point was on one shape's surface
  and inside the other whenever the overlap was shallow.
- **Over-constrained joint systems** (two joints between the same pair of bodies, a loop of rigid joints) can fight each other; the fuzz
  generator avoids them. Soft-constraint frequency is warped by implicit Euler when `omega dt` approaches 1.
- **Baumgarte injects energy by construction** (worst 363 % of |E0| + m g in the fuzz, median 0 %); it is offered as a comparison.

## Design notes

Dark theme: ink `#0b1015`, panels and chips in two raised steps, accent lime `#b6f04e` (hue 90 on the gallery card), cool blue, amber and
red for the engine's own colours (kinetic energy, potential energy and fat AABBs, reaction forces). Light theme: pale slate with a deeper
green accent. Bodies take a small palette (teal, amber, green, pink, violet, yellow, lime, red) or a hue set by the scene; contact
arrows run from blue (light load) to red (heavy load) on a log scale. System font stacks only. Canvas drawing is culled to the viewport,
sizes itself to `devicePixelRatio`, and shapes are one path per fixture.

## What was NOT verified

- **Real 60 fps on real hardware.** Frame costs above are from node and from headless Edge with software rendering. No GPU, phone or
  battery was measured; the per-frame cost is a few milliseconds of script for 400 bodies, but that is an expectation for devices, not a
  measurement.
- **Touch gestures.** Two-finger pan and pinch use pointer events; the harness only produces mouse events (with touch emulation on), so
  actual multi-touch, touch drawing and the bottom-sheet drag were never exercised with fingers.
- **Other engines and platforms.** Determinism was checked across processes of one Node build on one machine. Bit-identical results on
  another CPU, another browser or another JavaScript engine depend on `Math.sin`, `Math.cos` and `Math.atan2` agreeing, which was not tested.
- **Browsers other than Edge/Chromium**, screen readers and forced-colours mode. Controls have labels and visible focus; the canvas itself
  is not usable without a pointer beyond the keyboard shortcuts.
- **Chain shapes have no ghost vertices.** A box sliding along a chain can catch on a seam between two edges; circles (the car's wheels) are
  smooth over seams. Wheel joints have no travel limits, and the pulley is a rigid two-sided constraint rather than a rope that can go slack.
- **Rewind and edits.** Snapshots restore bodies, joints and impulses exactly. Inspector edits (mass, friction) and solver settings are not
  part of the history: rewinding keeps the edited values, so a replay after an edit is a different run (as it should be). Scene scripts are
  rewound only if their state is in `scene.state`; custom user code is not.
- **Memory in the browser.** The 110 MB snapshot budget is enforced in code, and the 600-frame window was observed for the 210-body pyramid,
  but the real heap size on a phone was not measured.
- **Buoyancy** is a simple clipped-polygon model (displaced area times density, a linear drag). The harbour test only checks that lighter
  bodies float and denser ones sink; it is not validated against a quantitative reference.
- **The 1000:1 mass ratio claim** is for the fuzz scenes (0.05 kg to 50 kg); tall stacks of such ratios were not stability-tested, and joint
  chains with large ratios do stretch (see the fuzz line above).
