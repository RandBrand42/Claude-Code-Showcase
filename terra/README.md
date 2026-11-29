# TERRA

**Every seed is a new world. A procedural planet generator with plate tectonics, erosion, river networks, a monthly climate model and biomes, computed in a Web Worker and drawn with hand-written WebGL2 shaders. Spin it, zoom down to the ground, click anywhere for a twelve-month climate chart. No libraries, no images, no network.**

![Terra: a generated world with clouds, atmosphere and a moon](screenshots/hero.png)

## Purpose

Terra is a showcase of how far one folder of plain HTML, CSS and JavaScript can go on a hard simulation problem *and* a hard rendering problem at once. The generator is a real, if simplified, physical pipeline rather than a noise-texture trick: plates move on Euler poles and build ranges where they collide, rivers are carved by stream-power erosion on the same mesh, rain is carried along Hadley-cell winds and wrung out by mountains, and the biome of every cell is read from its simulated temperature and rainfall. The result is then lit, scattered and clouded by shaders written for this app.

It is aimed at anyone who likes maps, worldbuilding, geography teaching or procedural generation, and it doubles as a readable reference for how those pieces fit together. Every seed is deterministic: the same seed and settings give a byte-identical planet (tested), and the address bar always holds a link that reproduces the world you are looking at.

## Feature tour

### The world
- **Seed, dice, shareable link.** Type any text or press `R`. Each seed also gets its own invented planet name. The URL hash (`#s=aurelia&p=12&sea=0.7...`) always reflects the current world, view mode and month, so copying the address is sharing.
- **Six sliders that mean something.** Sea level (ocean cover), tectonic plates (4 to 40), planet age (0 to 16 erosion steps), temperature bias, moisture bias and axial tilt. The generator is staged and cached, so a slider only re-runs what it affects: moisture takes about 90 ms, sea level and age redo erosion and climate, plates redo everything.
- **Three mesh tiers.** Draft (10,242 cells), Standard (40,962, the default) and Fine (163,842).
- **Gallery of ten curated seeds** with their own settings. The thumbnails are generated live at Draft quality in a second worker when you open it.

![Gallery of curated worlds](screenshots/gallery.png)

### Seven ways to look at it
Natural, Elevation (hypsometric tint with 500 m contours), Temperature, Rainfall, Biomes, Plates and Rivers (keys `1` to `7`). Temperature and Rainfall, and the seasonal snow line in Natural, follow the **month stepper**: pick Annual or any month and watch the ice and the rain belts move. Tilt the planet to 38 degrees from the gallery ("Leaning World") to see why seasons matter.

| Elevation | Biomes |
|---|---|
| ![Elevation](screenshots/elev.png) | ![Biomes](screenshots/biomes.png) |

The **Plates** view is there to teach: plates are coloured (lighter ones carry continental crust), boundaries are red where plates converge (ranges, trenches, island arcs), blue where they diverge (rifts, ridges) and yellow where they slide past; arrows show each plate's drift.

![Plates](screenshots/plates.png)

### Click anywhere
A click drops a marker and opens the **location card**: coordinates, elevation, mean temperature and seasonal range, annual rainfall, wettest month, plate and boundary type, river discharge or lake depth, a **12-month climate chart** (rainfall bars, temperature line, drawn on canvas) and a **mini Whittaker diagram** that shows where that climate sits in the biome table.

![Location card](screenshots/card.png)

### Rendering
- **Terrain** is one indexed mesh with per-vertex elevation, climate and wetness. Colour comes from a Whittaker lookup texture sampled per pixel with noise-jittered temperature and rainfall, so biome edges are organic at any zoom; coastlines are jittered by the local depth gradient for the same reason. Hillshading uses vertex normals plus derivative bump mapping from fractal noise whose octaves fade out below one pixel.
- **Ocean** has depth colour, shore turquoise, animated wave normals, Fresnel sky reflection, a sun glint, foam along the shore and sea ice.
- **Rivers** are Hermite-curve ribbons with a wandering offset, widened to a minimum pixel width so they stay visible from orbit.
- **Atmosphere** is single-scattering (Rayleigh and Mie) with an orange sunset rim and a soft planet shadow; **clouds** are an animated noise shell whose coverage follows the simulated rainfall; optional cloud shadows; a **moon** with maria; a procedural **star field**.
- **Camera** orbits with inertia, zooms smoothly from 100,000 km down to a couple of kilometres, and tilts toward the horizon as you descend. Auto-rotate spins the planet under a fixed sun, so you can watch the terminator sweep the map.

![A close-up of a coast on the Fine mesh](screenshots/closeup.png)

### Phone
The layout switches to a bottom-sheet design at 760 px: settings and the location card slide up as sheets, the view modes scroll horizontally, one finger orbits and two fingers pinch and twist. Shown at 390 px wide:

| Planet | Location card |
|---|---|
| ![Phone](screenshots/mobile.png) | ![Phone card](screenshots/mobile-card.png) |

## Run it

Double-click `index.html`. There is nothing to install and it makes no network requests. (The worker is built from a Blob, which works from `file://`; if a browser refuses it, generation falls back to the main thread.) Optional: `python -m http.server` from the repository root.

Tests: `node terra/tests/determinism.test.mjs` (and the other `*.test.mjs` files), or `npm test` from the repository root.

## Controls and keyboard shortcuts

| Input | Action |
|---|---|
| Drag / one finger | Orbit (with inertia) |
| Scroll / pinch | Zoom, down to the ground |
| Click / tap | Open the location card |
| Double-click | Fly to that point and zoom in |
| Shift + drag | Move the sun |
| `1` to `7` | Natural, Elevation, Temperature, Rainfall, Biomes, Plates, Rivers |
| `[` `]` or `,` `.` | Previous / next month; `A` for the annual mean |
| `Space` | Auto-rotate on or off |
| `R` | A new random world |
| `G` / `?` | Gallery / help |
| `F` | Fly to the largest continent |
| `C` | Clouds on or off |
| `H` | Hide the interface (hover the top-right corner to bring it back) |
| `S` | Copy a link to this world |
| Arrows, `+` `-`, `Q` `E` | Orbit, zoom, rotate the view |
| `Esc` | Close the card or an overlay |

## How it works

### Files

| File | Lines | What it holds |
|---|---|---|
| `js/engine.js` | 621 | The planet generator. A pure UMD module: works in Node, on the page and inside a worker built from `createEngine.toString()` |
| `js/shaders.js` | 310 | GLSL ES 3.00: terrain, river ribbons, stars, and the atmosphere, cloud and moon pass |
| `js/renderer.js` | 293 | WebGL2 scene, buffers, palettes, camera, picking, adaptive resolution |
| `js/app.js` | 370 | UI, worker management, URL hash, gallery, location card, keyboard |
| `js/charts.js` | 56 | The climate chart and the Whittaker diagram |
| `css/style.css`, `index.html` | 218, 110 | Design system and markup |
| `tests/*.test.mjs` | 7 files, 51 checks | See below |

### The pipeline

Each stage caches its output; the session re-runs only the stages after the setting that changed.

1. **Sphere.** An icosphere (5 or 6 neighbours per cell, symmetric tables, area per cell) built once per tier.
2. **Tectonics** (seed, plates, quality). Plate seeds are chosen by best-candidate sampling and grown by a multi-source Dijkstra whose edge costs are modulated by noise and a per-plate weight, which gives irregular borders and unequal plates. Continental plates are drawn at random until they cover about 42% of the sphere, passing over neighbours of existing continents so land comes in separate masses. Each plate gets an Euler pole and angular speed. Relative velocity across every plate edge is projected on the edge normal and smoothed along the boundary to classify it convergent, divergent or transform. Elevation is built from isostatic crust (oceanic floor, continental slope, shelf and plain), then boundary features by crust pairing: continent-continent collision ranges, Andean arcs, trenches, island arcs, rift valleys and mid-ocean ridges, plus hotspot island chains and domain-warped fractal noise. Distances from boundaries are warped by noise so features are not parallel stripes.
3. **Surface** (+ sea, age). Sea level is the quantile of elevation that gives the requested ocean cover (so land fraction responds monotonically by construction; the test also checks it lands near the target). Erosion is an implicit stream-power scheme (`K A^0.5 S`, unconditionally stable) on steepest-descent receivers taken from a priority-flood-filled surface, with hillslope diffusion, for 0 to 16 steps. Small depressions are filled; the deepest become lakes.
4. **Climate** (+ tilt, temperature bias). Sea-level temperature comes from latitude plus the monthly insolation integral for the chosen tilt, a seasonal amplitude that grows with distance from the sea, a lag, a 6.5 C per km lapse rate and a west-coast warm-current term driven by a "maritime influence" field. Moisture is advected by a semi-Lagrangian scheme: each cell looks upwind along a Hadley-cell wind field (trades, westerlies, polar easterlies, with the convergence zone following the sun), picks up water over the sea and rains it out by convergence zone, with extra loss when air is lifted over terrain and less when it descends. Six anchor months are simulated and interpolated to twelve.
5. **World** (+ moisture bias). Runoff is rainfall minus a temperature-dependent evaporation term, accumulated down the receiver graph in a single pass. Lakes in basins whose inflow cannot cover their evaporation become terminal (the river ends there); others overflow. Biomes come from a Whittaker-style table over temperature and rainfall plus altitude (alpine, glacier) and wetness (wetland). River ribbons are built last.

The page sends the parameters to a worker and gets back transferable typed arrays, a progress stream with a phase label, and the ribbon geometry. If the worker cannot start, the same engine runs on the main thread.

### Notable decisions
- **One factory function.** `engine.js` keeps everything inside `createTerraEngine()` with no outer references, so `toString()` gives a complete worker script (the same trick as Parlor's chess engine) and the test suite can run that exact source in a Node worker thread.
- **Classification at the pixel, not the vertex.** Biome IDs cannot be interpolated across a triangle, so the shader gets smooth temperature and rainfall and looks the biome up per pixel in a texture the engine generated from the same function the CPU uses.
- **Physical longitude.** East is to the right when you look at the planet from outside with north up; the engine's longitude, the wind directions and the HUD agree. (An early version had longitude mirrored, which a rain-shadow test caught.)
- **Adaptive resolution.** The renderer lowers its render scale when frames are slow and recovers it when they are fast; "Crisp" pins it at 1.

### Tests (`tests/`, 51 checks, each file under about 15 seconds)

| File | Checks |
|---|---|
| `determinism` | Same seed and settings give an identical hash and identical arrays; different seeds and every single setting change the world; the staged cache reproduces a fresh run exactly in any slider order; cached re-runs are cheaper (moisture only: 2 to 5 ms vs 400 to 650 ms for a full Standard run, depending on machine load) |
| `tectonics` | Sound mesh (12 pentagons, symmetric neighbours, areas sum to 4 pi); land fraction falls monotonically with sea level and tracks the requested cover within 4.5 points; plate count and sizes; both crust types; all three boundary types exist only on plate edges; 100% of cells above 3,000 m lie within 0.3 rad of a convergent boundary; elevation range; older worlds are lower |
| `hydrology` | Every river cell in five worlds ends at the sea or a terminal lake, never flows uphill and never loses discharge downstream; every land cell drains; dry worlds have more terminal lakes and inland drainage than wet ones; lakes are level and above the sea; more rain gives more river water; ribbon geometry is well formed |
| `climate` | Equator warmer than the poles in every band; mountains colder; ITCZ wetter than the subtropics; **rain shadow on a synthetic ridge** (windward 494 mm vs lee 109 mm, flat control 326 vs 324) and statistically on generated worlds (windward wetter at 78% of 567 ridge cells, geometric-mean ratio 6.4); seasons absent at zero tilt, opposed between hemispheres, bigger inland; no NaN, infinity or negative rain over eight extreme worlds |
| `biomes` | The table classifies every point of the climate plane and reaches all 12 climate biomes; monotone in the tropics; altitude and wetness modifiers; texture agrees with classifier; all 18 biome classes appear across eight worlds; warming reduces ice and tundra |
| `parity` | The worker source text running in a Node worker thread returns exactly the main-thread hash (three cases and a staged re-run), the same river geometry, and monotonic progress with 12 phase labels |
| `quality` | Cell counts of the three tiers, a coherent world at each, generation time bounds, tiers agree on where the continents are (95.7%), 12-seed sweep |

Generation time in Node on the development machine (other builds were running on the same CPU, so runs varied by up to 50%; this is one representative run):

| Tier | Cells | Total | Tectonics | Surface | Climate | World |
|---|---|---|---|---|---|---|
| Draft | 10,242 | 330 ms | 123 | 54 | 141 | 12 |
| Standard | 40,962 | 1.1 s | 319 | 125 | 575 | 47 |
| Fine | 163,842 | 4.1 s | 794 | 339 | 2,879 | 137 |

Measured in the page (worker, same machine, headless Edge): 383 ms, 1.6 s and 6.8 s. The climate stage dominates at Fine because the moisture passes scale with resolution.

## Mock data

There is no mock data. Nothing is fetched, stored or invented by hand: every number on screen is computed from the seed. The only fixed content is the list of curated gallery seeds and the biome colour table. The one stored setting is a handful of interface toggles in `localStorage`, guarded by `try/catch`.

## Design notes

- **Observatory at night.** Near-black space with a faint cool vignette, a single amber accent (`#e8b46a`), thin serif for names (`Iowan Old Style` stack), mono for instrument readouts (`Cascadia Code` stack) and sans for controls. Panels are dark glass; the planet is the only bright thing on the screen.
- **Quiet motion.** The interface fades in after the planet appears; the camera flies in from far away on first load; chart bars rise on selection. `prefers-reduced-motion` disables auto-rotate, the fly-in, inertia, chart animation and CSS transitions, and slows the clouds and waves.
- **Colour as information.** Palettes are shared between the shader and the legend (they are generated from the same stop lists). Temperature runs deep violet to dark red through pale yellow at zero; rainfall runs sand to green to teal to indigo.
- **Instruments, not chrome.** The HUD shows the camera's latitude, longitude and altitude, the cell under the cursor, generation time and frame time.

## Limitations and ideas

- **Close-up coastlines are polygonal on Standard.** Land and water are decided per pixel from interpolated depth, jittered by noise, but the underlying mesh has 40,962 cells (about 100 km apart). Fine (164k) is noticeably better at low altitude. A real fix is adaptive subdivision near the camera.
- **A single-layer atmosphere.** Moisture is one field with no vertical structure, no convective re-evaporation (land rainfall is multiplied by a calibration constant, `LAND_RAIN`, which is a fudge) and no monsoons beyond what the moving convergence zone gives. Ocean currents are only a west-coast warmth term.
- **Plates do not move through time.** Boundaries are classified from instantaneous velocities; there is no tectonic history, so no old sutures or rifted margins. Mountain belts are placed where plates meet, not built up by integrated motion.
- **Erosion has no sediment.** Material is removed but not deposited, so there are no real deltas or floodplains; wetlands are inferred from slope and discharge.
- **Few lakes.** Lake depth thresholds are conservative (a lake needs at least 9 m of depression and several cells), so most worlds have between one and a dozen.
- **Ideas:** a time slider for continental drift, labelled place names, a flat-map projection export, tidal range, glaciation and river deltas, a proper sea-ice season.

## Post-Creation Summary

**Plan.** Build the engine first as a pure, tested module, look at it as flat debug maps, and only then write the renderer. The brief asked for a lot (tectonics, erosion, climate, biomes, a WebGL2 renderer with atmosphere and clouds, a card with charts, a gallery, a phone layout, tests), so the order mattered: engine and its tests, then terrain shading, then atmosphere and clouds, then UI.

**Phases.**
1. *Engine and debug maps.* Wrote the icosphere, plates, boundary classification, uplift, priority-flood, erosion, climate and biomes in one file, then wrote a throw-away script that painted four equirectangular panels (biome, plates, rain, elevation) to a PNG so I could judge the world without a renderer. The first maps looked artificial: straight-line features and one supercontinent. Fixes: noise-warped boundary distances, smoothed convergence along each boundary, a rule that passes over neighbours of continental plates, stronger edge wiggle in the plate growth.
2. *Calibrating the climate.* Zonal rainfall tables per 15 degrees of latitude showed oceans far too dry and land at half of Earth's mean. I reworked the rain-out rates and added the calibration constant `LAND_RAIN` (disclosed above) rather than pretend the model hit the numbers unaided.
3. *Renderer.* Terrain, rivers, stars and one analytic pass for atmosphere, clouds and moon. The first frame was a white-out (clouds covered nearly everything and the haze washed the planet). Several rounds of tuning followed: cloud thresholds, scattering coefficients, a lower haze factor for rays that hit the ground, a different ocean depth scale, coastline jitter proportional to the local depth gradient.
4. *UI, then tests.* The panel, dock, card, gallery, help overlay and phone layout, then the seven test files.

**Problems and how they were solved.**
- *A float32 distance array silently broke the boundary distance field* (130 cells stayed at infinity because popped heap keys looked stale next to their rounded-down stored values). The "no NaN or infinities" test found it. Distances are now doubles during the search.
- *Longitude was mirrored.* `atan2(z, x)` makes longitude grow to the left when viewed from outside. The wind code used the physically correct east, so the first rain-shadow test showed the lee side wetter than the windward side. I fixed longitude to be east-positive everywhere and the synthetic-ridge test then gave a windward side four to five times wetter than the lee.
- *Rivers looked like combs.* Wet coasts pushed every cell over the discharge threshold. Rivers now also require a minimum drainage area, are drawn as Hermite curves with smooth meanders, and have anti-aliased edges.
- *A shared scratch folder.* Another agent building a different app overwrote one of my scenario scripts (it printed "Gridline is not defined"); I moved to uniquely named scripts.

**What was verified (and how).**
- 51 Node checks, all passing (determinism, tectonics, hydrology, climate, biomes, worker parity, quality tiers); `node tools/smoke.mjs terra` passes the page load with 0 console errors plus all seven test files.
- Four visual rounds with the Read tool on screenshots from `tools/browse.mjs`: default view, every view mode, close-up at Fine quality, 390 px phone with the card open, gallery, help overlay.
- Scripted interaction: drag orbit (the camera longitude changed by 0.46 rad for a 200 px drag; I did not check that against the formula), click to open the card, number keys, month keys, a moisture slider change (regenerated in 90 ms from cache and updated the URL hash), a hash round trip (`#s=dune-basin-551&m=-0.8&v=biomes` loaded the right world, mode and bias), `R` for a new seed, and a run with `--reduced` (no auto-rotate, no errors).
- Frame time in the software renderer (headless Edge with SwiftShader, 1440x900): about 370 to 670 ms per frame at full resolution and 150 to 195 ms at half resolution, measured with a GPU sync after each frame while other builds were running on the same CPU.

**What was not verified.**
- **Real GPU speed.** Everything above is software rendering; I have no idea how fast it is on a GPU. Auto resolution exists because of this.
- Multi-touch pinch and twist (the harness emulates taps, not two-finger gestures), Firefox and Safari, 2560 px monitors and high-DPI scaling, screen-reader behaviour, and the cloud-shadow toggle (I never viewed it).
- The WebGL2-unavailable message: I checked that the renderer constructor throws and that the markup exists, but not in a browser that really lacks WebGL2.
- The console shows four "GPU stall due to ReadPixels" driver warnings in the headless harness; Infinitum shows the same four in the same harness, so I treat them as environmental, but I did not find their source.
- The worker's behaviour on a browser that blocks Blob workers on `file://`: the fallback is written but not exercised.

**Size.** 5 scripts, 1 stylesheet, 1 page, 8 test files (one is a shared harness), `app.json`, this README and 10 screenshots: 2,303 lines of code, markup, styles and tests (engine 621, shaders 310, renderer 293, app 370, charts 56, CSS 218, HTML 110, tests 325), plus the README. It took longer than the 90-minute target; I did not keep a precise clock.
