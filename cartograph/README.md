# Cartograph

### Routing and live traffic on a city that does not exist: contraction hierarchies, a four-thousand-car simulation, incidents and isochrones.

![Cartograph at rush hour: a closed street, the route re-planned around it, and the Dijkstra search flooding the network next to the engine comparison](screenshots/hero.png)

## Purpose

Cartograph is a small navigation system built from scratch on an invented city. A seed becomes a coastline with a harbour, a river
with bridges, twelve districts, a grid-and-organic street network, two expressways with ramps, parks and about nine thousand building
footprints. On top of it run real routing algorithms and a live traffic simulation whose congestion feeds back into the routes.

It is for anyone who wants to see what happens inside a maps app: why a contraction hierarchy answers in microseconds, how a route
changes when a street closes, what "reachable in 15 minutes" looks like, and how traffic lights and car following make jams appear.
Everything (generator, routing, simulation, renderer) is plain JavaScript with **zero dependencies, no build step and no network**;
all data is generated mock data.

## Feature tour

**Routing.** Click a start and a destination (or press **Try a route**). Three routes appear (fastest plus two alternatives found by
the penalty method), with distance, drive time, arrival time, the delay caused by traffic, and turn-by-turn directions generated from
the geometry ("Turn left onto Harbour Rd, 340 m"; expressway ramps and bridges are announced). Click a step to fly to it. Drag the A and B
markers to re-route live.

![Street level, rush hour: signals, queues of cars, congestion colours and street labels](screenshots/streets.png)

**Engines tab.** The same query runs through Dijkstra, A* (haversine or Euclidean heuristic) and a contraction hierarchy on the same live
weights; the table shows nodes settled and milliseconds. Click a row to animate that search over the map: dots in settle order, a ring on
the frontier (for CH, the forward and backward upward searches in two colours). The chip above the map says which engine answered and how
fresh its weights are.

**Live traffic.** About 3,500 cars drive trips between homes and workplaces (a gravity model), following routes planned on live travel
times. They obey the Intelligent Driver Model, fixed-time two-phase signals (green, amber, red), turn-speed limits and entry gating at
junctions. Demand follows a time-of-day curve with morning and evening peaks. Edges are coloured green to red by measured speed. Speed
control from 1x to 240x, jump-to-time chips, and stats (mean speed, slow cars, congested arterials, trips per hour, re-routes).

**Incidents.** Pick the Incident tool, click a street, and it closes (or slows to 25%). The weights change, the hierarchy is re-customised
(a few milliseconds), cars whose route crosses the street re-plan, and your route is recalculated. Click the marker again to clear it.

**Reach (isochrones).** Click anywhere for 5, 10, 15 and 20 minute bands, by car on live traffic or free flow, by bike (15 km/h) or on foot
(5 km/h). Bands are smooth contours of a travel-time raster.

![Isochrones: cycling from the west side, 5, 10, 15 and 20 minute bands](screenshots/isochrone.png)

**Map.** One canvas, crisp at any devicePixelRatio. Wheel, drag, double-click and pinch. Level of detail by zoom: district names, then major
roads, then minor streets, building footprints, extruded buildings, street names, signals and individual cars. Dark and light themes
(follows `prefers-color-scheme`, toggle with **D**).

![Light theme at a mid zoom](screenshots/light.png)

**Phone layout.** Under 760 px the panel becomes a bottom sheet (drag the handle, or tap it to cycle) over the map.

![Phone layout at 390px](screenshots/mobile.png)

## Run it

Double-click `index.html`, or serve the repo root (`npm run serve`) and open `/cartograph/`. The city is built in a Web Worker; where
workers are unavailable (some `file://` setups) it falls back to the main thread, visibly (`?noworker` forces that path).
Tests: `node cartograph/tests/routing.test.mjs` (and the other `*.test.mjs`), or `npm test -- cartograph` from the repo root.

## Controls

| Action | Keys / gesture |
|---|---|
| Tools: route / reach / incident | `R` / `I` / `X` |
| Clear, swap A and B, replay search, next alternative | `C`, `S`, `A`, `N` |
| Pause / speed | `Space`, `[` and `]` |
| Panels | `1` Route, `2` Engines, `3` Traffic, `4` Reach |
| Layers: traffic, buildings, labels | `T`, `B`, `L` |
| Theme, help | `D`, `?` |
| Pan, zoom, fit | drag or arrows, wheel / pinch / `+` `-`, `0` |

## How it works

| File | Role |
|---|---|
| `js/util.js` | Seeded RNG, value noise, typed binary heap, haversine, bearings |
| `js/citygen.js` | Terrain, districts, warped street lattice thinned by density, one-way streets, bridges, expressways and ramps, signals, buildings; SCC pruning |
| `js/graph.js` | CSR routing graph, Dijkstra, A*, single-source tree |
| `js/ch.js` | Classic CH (edge-difference ordering, witness searches, bidirectional upward query, shortcut unpacking) and the customisable hierarchy |
| `js/routes.js` | Alternative routes by the penalty method |
| `js/directions.js` | Turn classification and turn-by-turn text |
| `js/sim.js` | IDM car following, signals, demand, trips, re-routing, incidents |
| `js/isochrone.js` | Travel-time raster and marching squares |
| `js/build.js`, `js/worker.js` | The preprocessing pipeline and its Web Worker wrapper |
| `js/render.js`, `js/app.js`, `css/` | Canvas renderer, camera, UI, panels, input |

Every core module is a UMD file (`window.Cg.*` in the browser, `require` in node), so the tests run the same code the page does.

**City.** Terrain is analytic (a coast function with a bay and headland, a meandering river), so "is this point water" is exact and
cheap. Streets start as a lattice with a slight global rotation, displaced by low-frequency noise; each line has a tier (every 8th
line an arterial, every 4th a collector, ...) and the local density decides which tiers exist, giving a full grid downtown and sparse
organic streets outside, with random cul-de-sacs. Crossings of water are dropped except for a handful of chosen bridges. Expressways
are splines on a separate layer joined to the street grid by ramps every ~700 m. The generator then keeps the giant strongly
connected component, so every node can reach every other.

**Contraction hierarchies.** Nodes are contracted in order of an edge-difference priority (shortcuts added minus edges removed, plus
contracted-neighbour and level terms) with lazy re-evaluation. A bounded witness search decides whether a shortcut is needed. A query
runs Dijkstra upward from both ends and unpacks shortcuts recursively. That structure is fixed to the free-flow weights, so live traffic
uses a second, *customisable* hierarchy: a nested-dissection node order gives a weight-independent shortcut skeleton (all lower
triangles), and a bottom-up pass over the triangles re-weights it in 2 to 5 ms. When the preprocessing is not ready yet the app says
so and uses A*.

**Traffic.** Each directed edge lane keeps its cars in order. Acceleration comes from the IDM using the leader on the same lane, or
across the junction on the route's next edges, or a stopped "obstacle" at a red light or closed street. Integration then applies hard
no-overlap clamps, so a gap below 0.3 m cannot occur. Cars enter an edge only when there is room. Measured edge speeds are smoothed
into live weights (`length / speed + signal delay`), which both the router and the colours use.

**Isochrones.** Dijkstra gives node times. A cell's time is the best, over streets within 120 m, of "time to the nearest point on that street
along its direction of travel plus walking to the cell at 1.4 m/s"; water cells are unreachable. Marching squares extracts the
contour at each level and Chaikin smoothing rounds it. Even-odd filling handles islands and holes.

## Mock data

There is no external data. The city, its names, its signal plans and its cars are generated from seed `11`; change `SEED` in
`js/app.js` for another city (the tests run seeds 11, 2024 and 77).

## Verification

All of it was actually run (`node cartograph/tests/*.test.mjs`, 230 checks across 7 files):

| Check | Result |
|---|---|
| CH, customised CH, A* (haversine and Euclidean) vs Dijkstra, random pairs | **2,400 pairs over 3 seeds, identical costs** (1e-7 relative); every path valid, costs summing to the reported cost; Dijkstra also matches an independent simple implementation on 480 pairs |
| Shortcut integrity | every shortcut is exactly its two children |
| City connectivity | giant SCC = **98.6 %, 98.2 %, 98.4 %** of generated nodes before pruning (46 to 59 nodes pruned), and the routable graph is one SCC (independent Kosaraju); no zero, negative or NaN weights |
| Determinism | same seed gives an identical digest; different seeds differ |
| Congestion | with arterials slowed up to 4x and ~3 % of streets closed, 78 % to 85 % of routes change; customised CH and A* equal Dijkstra on the new weights (1,200 pairs); no route uses a closed edge; re-customising with free-flow weights restores the originals |
| Alternatives | 95 % to 96 % of queries have one; overlap <= 75 %, stretch <= 1.5, none cheaper than the optimum |
| Simulation, 2 runs of 4,800 steps (40 sim min, 3,000 cars) | no NaN; **no overlap** (minimum measured gap 0.30 m); cars conserved every 5 steps; **0 red-light crossings** over ~400,000 junction crossings per run, checked against an independent signal oracle; 0 gridlock breaks; 12,200 to 13,400 trips/h; deceleration capped at 9 m/s^2; after a closure no new car entered the closed street |
| Isochrone | 5,000 sampled points per origin against an exact brute-force oracle, 9 origins: **no violations**; worst overshoot of the 10 min band +4.6 s and worst undershoot of the 20 min band 3.6 s against a documented tolerance of 21 s (one 24 m cell of walking plus smoothing) |
| Directions | turn classes tested on 15 constructed angles; a hand-built street layout gives the exact expected sentences; step distances sum to the route length and step times to the route cost on about 600 real routes |
| Browser (headless Edge, real mouse and key events) | 0 console errors; wheel zoom, drag pan, two-click routing, dragging a marker, incident placing and clearing, isochrone, theme toggle, layers, help overlay, 375 px layout without horizontal scroll |

### Measured speed-ups

Mean over the 2,400 random queries (city of ~3,300 nodes and ~7,900 directed edges, Node 22, one machine, noisy because other work was
running):

| Algorithm | Nodes settled | ms per query | vs Dijkstra |
|---|---|---|---|
| Dijkstra | 1,668 | 0.129 | 1x |
| A* (haversine) | 1,020 | 0.143 | 1.6x fewer nodes, **no faster** in time |
| Contraction hierarchy (static) | 76.6 | 0.014 | **21.8x fewer nodes, 9.5x faster** |
| Customised CH (live weights) | 132.5 | 0.044 | 12.6x fewer nodes, 2.9x faster |

A* does little here because its straight-line bound has to assume expressway speed (25 m/s) everywhere. The classic CH took about 250
to 400 ms to build in the worker and adds 7,300 to 7,900 shortcuts. The customisable skeleton has 26,000 to 29,000 edges and re-weights in
about 2 to 5 ms. Building the whole city takes ~0.4 s.

Frame cost measured in headless Edge with software rendering: the map redraws in 10 ms (whole city, ~3,000 cars, traffic colours,
labels), 4 ms at street level; one simulation step (3,000 cars) costs about 1.7 ms. At 15x that is about 30 steps a second, well inside a frame.

## Design notes

Dark theme: ink `#0e1520`, sea and parks as deep blue and green, expressways amber, accent sky blue `#4cc2ff`, congestion
green/yellow/orange/red. Light theme: warm paper `#f1efe9` with white roads and a deeper blue accent. System font stacks only. The panel is
a floating glass card on desktop and a draggable bottom sheet on phones. Motion has a job: the camera flies, search dots appear in settle
order and fade, the clock LED stops when paused. `prefers-reduced-motion` removes the CSS animation.

## What was NOT verified

- **Real 60 fps on real hardware.** Frame costs above are from headless software rendering. No GPU or phone was measured; the map avoids
  per-frame allocation and culls by viewport, but that is an expectation, not a measurement.
- **Touch gestures.** Pinch and bottom-sheet dragging use pointer events; the harness only produced mouse events, so two-finger pinch
  was never exercised. Phone layout was checked at 375 and 390 px with a touch-emulated device and mouse clicks.
- **Browsers other than Edge/Chromium**, screen readers and forced-colours mode. Controls have labels, roles and visible focus, but
  the map itself is not usable without a pointer beyond pan, zoom and the keyboard shortcuts.
- **Realism.** The simulation is single-lane per lane index with no lane changing or overtaking, no right-of-way at unsignalised
  junctions (cars only wait for room), no pedestrians, and no green waves. One of the speed checks allows up to 3 samples above 1.5x
  the limit: a re-route onto a short ramp can come too late to brake in time (1 sample in each test run).
- **Isochrone approximations.** Bike and walking modes use the car network (one-way rules still apply). At the walking-distance cap
  (120 m) and the shoreline the contour is only accurate to about one cell; the tests bracket that with a generous and a strict oracle.
  For central origins at free flow the whole city lies within 10 minutes, so the "outside the 20 minute band" check is only meaningful
  for the slowed-weights runs (which is why those exist).
- **Larger cities.** Only the ~3,300 node city was built and tested; the customisable hierarchy has about 8x as many edges as the
  road graph and was not tried on much bigger networks.
- **Long runs.** The longest simulation test is 40 simulated minutes; behaviour over many simulated days (drift, rare gridlocks) is unchecked.

## Post-Creation Summary

**Plan.** Core first as pure, testable modules (generator, graph and routing, contraction hierarchy, simulation, isochrone, directions), prove them with node tests, then build the canvas renderer and interface around them.
**Decisions.** Two hierarchies: a classic witness-search CH for the static free-flow metric (the one with the lowest query cost and the showcase numbers) and a nested-dissection customisable one for live weights, because an edge-difference order gives huge cliques and slow customisation. Expressways live on their own node layer with ramps so grade separation is real. The simulation keeps ordered queues per lane and clamps positions, so overlaps are impossible by construction and the tests check that rather than assume it.
**Problems and fixes.** A lattice that cut off a tenth of the nodes (random extra streets hanging off nothing, and bridges only between adjacent cells); the single biggest canvas slowdown was one `fill()` over 8,000 building sub-paths (300 ms), fixed by filling in chunks of 120 (15 ms); cars carried expressway speed onto ramps until the approach speed looked two edges ahead; the first customisable hierarchy used the CH order and was as slow as Dijkstra.
**Size.** About 3,100 lines excluding this file: 2,400 JavaScript (core 1,700, renderer and UI 700), 420 test, 280 HTML and CSS.
