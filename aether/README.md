# Aether

**A path tracer that refines as you watch.** One hand-written WebGL2 fragment shader traces light through a Cornell box, a glass garden, a metal studio and a sunset courtyard, and the image resolves from grainy noise into something that looks like a photograph.

![Aether rendering the Sunset Courtyard preset at 64 samples per pixel](screenshots/hero.png)

*The Sunset Courtyard preset after 64 samples per pixel, captured in a software-rendered (SwiftShader) headless browser at 0.55 resolution scale, so it is softer than it will be on a real GPU.*

## Purpose

Aether is a showcase of **Monte Carlo light transport written from scratch for the browser**: no libraries, no build step, no network, no models or textures. Everything you see (the soft shadows, the colour bleeding off the Cornell walls, the tinted caustic-ish pools under glass, the stretched highlights on brushed gold) falls out of simulating light paths, one random bounce at a time.

It exists to demonstrate three things together:

1. **Real rendering maths in a real-time UI.** GGX microfacet BRDFs with visible-normal sampling, dielectric Fresnel with total internal reflection and Beer-Lambert absorption, next-event estimation with multiple importance sampling, Russian roulette, a thin-lens camera, an analytic sky and sun, and signed-distance-field shapes, all in one GLSL kernel.
2. **A way of working you can trust.** A small **CPU reference path tracer** shares the scene description and BRDF maths with the shader. The maths is unit-tested in Node (white furnace, energy conservation, pdf normalisation, NEE+MIS against brute force) and the finished shader is cross-checked against the CPU tracer inside the browser.
3. **An interface that gets out of the way.** A darkroom: matte black, a viewfinder frame with tiny mono readouts, one amber accent. The render is the hero.

## Feature tour

### Progressive rendering you can watch

![The same Cornell Box view at 4, 64 and 512 samples per pixel with the denoiser off](screenshots/progress-004spp.png)
![64 samples per pixel](screenshots/progress-064spp.png)
![512 samples per pixel](screenshots/progress-512spp.png)

*Left to right: 4, 64 and 512 samples per pixel of the same view, denoiser **off**, exported with the app's own "Render PNG" button path. At 360 x 225.*

- Samples accumulate forever (up to a limit you choose: 256, 1k, 4k or unlimited) into float ping-pong framebuffers; a progress ring and a `SPP / MS / RES / NOISE / DEPTH` readout in the viewfinder frame show where you are.
- **Interactive while you move, full quality when you stop.** Any change restarts accumulation. While you orbit or drag, Aether renders a small preview target (sized from the measured speed so a pass stays under about 12 ms of GPU time) and returns to full resolution a fraction of a second after you let go. The preview is also shown instantly after every change, so the picture never blanks.
- **Auto resolution** keeps one full sample pass near a third of a second by nudging the resolution scale up or down; or pick Draft / Balanced / High.
- **Noise estimate**: a 32 x 32 GPU reduction of the per-pixel standard error of the mean (accumulated E[L] and E[L^2]) is read back asynchronously and shown as a percentage.
- **Denoise (a-trous)**: an edge-avoiding wavelet filter guided by first-hit normal, depth and luminance, tuned by the live noise estimate so it fades out as the image converges. Toggle it (`D`) to see the raw samples.
- **Bloom**, ACES filmic tone mapping with exposure in EV, sRGB output, gentle vignette and dithering.

### Scenes and materials

![Glass Garden with the clear glass sphere selected and its material controls open](screenshots/glass-garden.png)

| Preset | What it shows |
|---|---|
| **Cornell Box** | Colour bleeding from red and green walls, a soft rectangular ceiling light, a glass sphere, a gold rounded cube. |
| **Glass Garden** | Clear, emerald and amber glass spheres, a sapphire torus and a rose SDF blob on a checker lawn under a daylight sky. Depth of field. |
| **Studio Metal** | A chrome sphere, a gold torus, a copper blob and a satin block on a coated floor, lit by two softboxes, a rim strip and a glowing ember. |
| **Sunset Courtyard** | A low sun, long shadows, a lacquered cube, a gold orb, a glass orb, a copper ring and a jade blob against a plaster wall. |

- **Shapes**: spheres, boxes, planes, rectangular emitters (analytic); a rounded box, a torus and a CSG / smooth-blended blob (signed distance fields, sphere-traced inside a bounding sphere).
- **Materials**: Lambert diffuse, GGX metal / dielectric with metallic blend, optional clearcoat, emissive lights, and glass with IOR, tint, absorption density and optional roughness. Any movable object can be switched between Surface, Glass and Light.
- **Lights and sky**: a procedural sky with time of day (sun elevation, warm low sun, twilight, night), sun power and angular size, sky glow, lamp power and size multipliers, plus per-object emission and size.
- **Camera**: field of view, aperture (thin-lens depth of field), focus distance, and a **focus picker** (`F`, then click a surface; double-click any surface also works).

![Studio Metal with a softbox selected](screenshots/studio-metal.png)

### Interaction

- Drag empty space to orbit, right-drag or Shift-drag to pan, scroll to zoom. Drag any movable object or lamp across its floor plane; click to select it and edit its material with sliders and a colour picker. A viewfinder-style reticle marks the selection.
- **Render PNG** saves the current accumulation at its render resolution.
- Keyboard shortcuts for everything, with a `?` overlay (table below).
- **Phone layout**: controls move into a bottom sheet, the picture shrinks above it when it is open, and touch drag / pinch / two-finger pan work. In portrait the vertical field of view widens so the scene is not cropped.

![The phone layout with the controls drawer open](screenshots/mobile.png)

### Degraded modes

- **No WebGL2**: a message card appears with a button that renders the Cornell box with the **CPU reference tracer** at 160 x 100, one pass at a time. (`?nogl` forces it.)
- **No float render targets**: Aether falls back to RGBA8 accumulation with a sqrt encoding and dithered updates; denoise and bloom are disabled. (`?rgba8` forces it.)

## Run it

Double-click `index.html`: no install, no server, works from `file://`. For a local server: `python -m http.server` from the repository root and open `/aether/`.

URL parameters (handy for demos and tests): `?preset=garden|cornell|studio|courtyard`, `?res=640x400` (fixed render resolution), `?scale=0.5`, `?depth=8`, `?spp=256` (render to a sample count then hold), `?denoise=0`, `?panel=0`, `?nogl`, `?rgba8`.

## Controls and keyboard shortcuts

| Input | Action |
|---|---|
| Drag (empty space) | Orbit the camera |
| Drag (object / lamp) | Move it across its floor plane |
| Right-drag, Shift-drag, two-finger drag | Pan |
| Wheel, pinch | Zoom |
| Click | Select an object (edit its material in the panel) |
| `F`, then click | Pick the focus distance from a surface. `Alt`+click or double-click also works |
| `1` `2` `3` `4` | Cornell Box, Glass Garden, Studio Metal, Sunset Courtyard |
| `D` | Denoise on / off |
| `B` | Bloom on / off |
| `[` `]` | Fewer / more light bounces |
| `-` `+` | Exposure down / up (quarter stop) |
| `Space` | Pause / resume accumulation |
| `R` | Restart accumulation |
| `P` | Render PNG |
| `Home` | Reset the camera |
| `H` | Hide / show the controls |
| `?` | Shortcut overlay |
| `Esc` | Deselect, cancel focus pick, close the overlay |

## How it works

### File map

```
aether/
  index.html            shell: stage, viewfinder, ring, panel, help, no-WebGL card
  app.json              gallery metadata
  css/style.css         design system (tokens, viewfinder, panel, sliders, drawer)
  js/math.js            UMD. vec3, PCG hash + RNG, R2 sequence, sampling, Fresnel / refraction,
                        GGX + Smith + VNDF sampling, layered BSDF, glass scatter, ACES tone map
  js/scene.js           UMD. scene description, 4 presets, procedural sky + sun, camera and thin-lens
                        rays, compile() (rotations, bounds, light-selection probabilities), pack() (uniform arrays)
  js/cpu.js             UMD. the CPU reference path tracer (same estimator as the shader)
  js/shader.js          UMD. GLSL ES 3.00 sources as strings: trace, denoise, bloom, noise reducer, display
  js/renderer.js        WebGL2 engine: targets, ping-pong accumulation, banded scheduling, present, async readback
  js/ui.js              DOM helpers (sliders, toggles, segmented controls), icons, preset glyphs
  js/app.js             state, panel, pointer / keyboard interaction, render loop, export, test hooks, CPU fallback
  tests/*.test.mjs      Node tests (run by `npm test`)
  tests/browser-*.mjs   scenarios for tools/browse.mjs (headless-browser verification, screenshots)
  screenshots/          README images
```

The four `UMD` files load as classic `<script>` tags in the browser (one global, `window.Aether`) and as `require()` modules in Node, which is what lets the tests exercise exactly the code the page runs.

### The estimator

For each pixel and each pass the kernel builds a **thin-lens camera ray** (jittered with an R2 low-discrepancy sequence plus a per-pixel Cranley-Patterson shift, a blue-noise-ish stratification) and follows a path of up to 12 diffuse / glossy bounces:

- **Surface BSDF**: Lambert + GGX specular (`F0 = mix(0.04, albedo, metallic)`, height-correlated Smith G2, visible-normal sampling) + optional clearcoat lobe. One lobe is chosen per bounce in proportion to its Fresnel-weighted albedo, but the *pdf* is the full mixture so the estimator is consistent. The diffuse and base-specular terms are attenuated by `(1 - F(wi))(1 - F(wo))` (energy-conserving layering) so reflectance never exceeds 1.
- **Glass**: Schlick Fresnel (exact TIR from Snell), refraction, optional microfacet roughness, and Beer-Lambert absorption `T = tint^(density * distance)` along the path inside. Crossings do not use up the bounce budget (otherwise glass interiors turn black).
- **Next-event estimation with MIS**: at every surface vertex one light is chosen from a CDF built from a power estimate (sphere lights by cone sampling, rectangular lights by area sampling, the sun by cone sampling) and combined with BSDF sampling using the power heuristic. Rays that escape or hit an emitter after a surface bounce get the matching MIS weight.
- **Shadows**: opaque blockers, plus an optional **fast caustics** mode where shadow rays pass through glass (tinted by its absorption) and light seen through glass after a diffuse bounce is not double counted. With it off the estimator is the plain unbiased one and glass shadows are black with noisy caustics.
- **Russian roulette** from the fourth bounce on, a firefly clamp on indirect radiance (default 40) and a NaN / Inf guard before accumulation.
- **Aerial perspective**: for outdoor skies, camera-visible surfaces fade into the horizon haze (`exp(-(0.0105 t)^2)`, so the near field stays crisp), which also hides the far edge of the ground plane.

### Accumulation and scheduling

Each target holds two ping-pong pairs: `RGBA32F` (running mean, running E[L^2]) and `RGBA16F` (first-hit normal, depth) written as multiple render targets. A *round* is one new sample per pixel; rounds are cut into scissored horizontal bands so a slow GPU never blocks the page. The slice size per animation frame is tuned by **AIMD feedback from a GPU fence** polled at the start of the next frame: no `readPixels` stalls, no `finish()`. Noise and test read-backs go through pixel pack buffers and fence polling for the same reason. The display pass is rate-limited the same way.

### Notable decisions

- **One kernel, two implementations.** `cpu.js` is the specification; `shader.js` is a port. Constants shared by both (`MIN_ALPHA`, `FAVG`, `EPS`, `PLANE_MAX`...) are checked for equality by `tests/shader.test.mjs`, and `tests/browser-compare.mjs` renders every preset on both and compares them (agreement within 1% on image means).
- **Planes fade out at 150 units** and walls are thin boxes: float32 cannot place a surface point 1e5 units away precisely enough for shadow-ray offsets.
- **Object count is fixed at 16** (uniform arrays), with a per-object material. No BVH is needed at that size; SDF shapes are skipped by a bounding-sphere test.
- **Resolution is decoupled from the layout**: the canvas back-buffer is the render resolution and CSS scales it, so a slow GPU degrades sharpness, not responsiveness.

## Mock data

There is none. Every scene is authored procedurally in `js/scene.js`: no images, models or measured data. Colours are written as sRGB hex and stored linear. All random numbers come from a PCG hash seeded per pixel and sample, so renders are reproducible for a given scene, resolution and sample count.

## Design notes

- **Palette**: `#08070a` ink, a slightly warmer `#0e0c10` panel, hairlines at 11 to 34 percent warm white, one accent amber `#e8a64a` (`#f6c77c` for highlights). Success is a muted green used only for "converged".
- **Type**: system stacks only. A display / text sans for the interface, an italic serif for the wordmark's subtitle, and a mono stack with tabular numerals for every number and for all viewfinder readouts; section headings are small caps-style mono with wide tracking.
- **Viewfinder**: corner ticks, a faint centre cross, a record-style dot that pulses amber while rendering and turns green when converged, soft top and bottom scrims so labels stay readable on a pale sky.
- **Motion**: a staggered entrance, a ring that eases toward the sample target, slider thumbs that grow on hover and press, and nothing else; `prefers-reduced-motion` removes the transitions.
- **Accessibility**: every control is a labelled native input or button with a visible focus ring, the canvas is keyboard-focusable with a description, shortcuts are listed in a dialog, and the layout works at 360 px.

## Limitations and ideas

- **Software GL was the only GPU tested.** Every timing in this document comes from SwiftShader on a shared CPU; real-GPU frame rates, the quality of the Auto tier on an actual card, thermal behaviour and mobile GPU precision were **not measured**.
- **Single-scatter GGX loses energy at high roughness** (a white metal at roughness 0.8 returns about 55 percent of the light at normal incidence); there is no multiple-scattering compensation. The tests document the loss instead of hiding it.
- **Fast caustics is an approximation**: it lets light pass straight through glass without refraction. Turn it off for the unbiased estimator (and wait).
- No nested glass (a ray inside glass only sees that object), no volumetrics, no textures or image-based lighting, no meshes or BVH, no importance sampling of the sky, and a 16-object limit.
- Rough dielectric transmission uses a visible-normal perturbation without a full microfacet BTDF; it is plausible rather than exact.
- Possible next steps: a WebGPU compute path (the structure of `trace()` maps directly) so BVH and larger scenes fit; a light BVH or alias table for many lights; spatiotemporal denoising with real variance; image-based lighting; multiple-scattering GGX.
- Only Chromium (headless Edge) was driven. Firefox and Safari were not tested; the code asks only for WebGL2 and `EXT_color_buffer_float`.

## Post-Creation Summary

**Plan.** Build the maths first and trust it before drawing anything: `math.js` (BRDF, sampling, Fresnel), `scene.js` (description, sky, camera), `cpu.js` (reference tracer), then a Node test suite, then the GLSL port, the renderer, the interface, and finally browser verification and documentation. The spec's verification list (furnace, energy, pdfs, MIS vs brute force, NaN checks) drove the order.

**What the tests caught.** The Node suite found three real bugs before the shader existed:

1. *NEE returned about 20 percent of the right answer.* The shadow ray started 2 mm above the surface but ended 2 mm short of the light's distance measured from the *unshifted* point, so the light itself occluded the ray. The "NEE+MIS vs brute force" test failed with z = 30; the fix is the `dist * 0.999 - 2 eps` margin (in both implementations).
2. *The layered BSDF gained energy* (directional albedo 1.48 at 80 degrees for a clear-coated white surface), because the diffuse term was attenuated by Fresnel at the half vector instead of at the view and light directions. Replaced with Fresnel-coupled layering.
3. *Enclosure furnace tests failed*, which revealed (rather than a bug) the single-scatter GGX energy loss at high roughness. It is documented, and the enclosure test uses glossy metal walls for the exact-equilibrium check.

**Problems in the browser.** Timing with `finish()` or a 1-pixel `readPixels` was either meaningless or raised driver stall warnings, and my first frame controller collapsed to tiny slices on SwiftShader (per-draw overhead dominates, so shrinking the slice never helps). The final scheduler uses fences, AIMD with a minimum slice of half a frame's pixels, and asynchronous pixel-pack-buffer read-backs. Glass interiors rendered black until glass crossings stopped consuming the bounce budget. A white band at the horizon was float precision on the far ground plane (fixed with a distance cutoff and haze). The Studio lamps were first placed off-screen, which made them impossible to drag, so the preset was re-composed with the softboxes in frame. A read-back issued across a resize freed a framebuffer under itself, producing a WebGL warning; both reads are now queued before the first `await`.

**Verification that was run.**

| Check | Result |
|---|---|
| `tests/brdf.test.mjs` (Snell, TIR, Schlick vs exact, GGX normalisation, VNDF density, directional albedo over 270 material / angle combinations, pdf integrals, E[cos/pdf] = pi, RNG uniformity, tone map, camera) | 43 / 43 |
| `tests/furnace.test.mjs` (white furnace, albedo sweep, glass = 1, Beer-Lambert, GGX metal, clearcoat, interreflecting enclosures, NEE+MIS vs brute force for sphere / rect / sun / mixed lights, light CDFs, fast-caustics bound, all presets finite) | 32 / 32 |
| `tests/shader.test.mjs` (constants shared with the CPU tracer, balanced GLSL, every renderer uniform declared) | 77 / 77 |
| `tests/browser-corruption.mjs`: float accumulation buffers read back after presets, orbit resets, a resize, 12 bounces, lamps x4, sun at 0.3 degrees, night, IOR 2.6 + absorption 8, and the preview target | 16 read-backs, **0 NaN, 0 Inf, 0 negative** |
| `tests/browser-compare.mjs`: GPU kernel vs CPU reference, 4 presets | image means agree to within 0.7 percent, 8x5-block RMS difference 1 to 4 percent |
| `tests/browser-interact.mjs`: click-select, sliders, object drag, orbit, wheel, focus pick, shortcuts, help, preset keys, lamp drag, PNG export, buffer check | 20 / 20 |
| `tests/browser-mobile.mjs` (390 x 844): closed start, no overflow, finger drag, drawer, synthetic two-finger pinch and pan | 9 / 9 |
| `tests/browser-fallback.mjs`: `?nogl` CPU renderer (2 checks) and `?rgba8` accumulation path (3 checks) | 5 / 5, and the `?nogl` page logs 0 warnings |
| Console | 0 errors on load and through every scenario. The harness reports up to four `GL Driver Message ... GPU stall due to ReadPixels` warnings from SwiftShader: they come from the screenshot capture itself (the existing WebGL app `infinitum` produces the same four) and from the deliberate asynchronous read-backs. |

Visual review, four rounds with the screenshots opened and critiqued (all at software-GL resolutions). Round 1 (the four presets at 560 x 350) exposed blocky bloom, a white band at the horizon, black speckled glass interiors and a hidden gold cube. Round 2 (presets plus the scripted-interaction shots) exposed the stale selection reticle after a preset switch, the off-screen Studio lamps and pale-sky label contrast. Round 3 (the real 1440 x 900 layout) exposed over-large, over-bloomed softboxes, a flat sunset floor and a milky aerial-perspective haze that was lifting every shadow (the haze became quadratic so the near field stays crisp). Round 4 re-shot the hero, garden, studio and phone layout after those fixes; the phone shot found the cropped portrait field of view.

**Speed (software only).** SwiftShader on a shared, loaded CPU sustained roughly 0.3 to 0.5 million path-traced pixels per second at 6 bounces: about 550 to 770 ms per sample at 556 x 450, about 990 ms at 778 x 630, and 80 to 330 ms at 192 x 120 depending on the scene. Reaching 512 samples at 360 x 225 took a couple of minutes. The Auto tier therefore settles around a 0.3 to 0.4 resolution scale in the test browser. **Real-GPU speed was not measured.**

**Not verified.** Real GPUs and drivers (including Safari and Firefox, mobile GPUs and float-render-target behaviour on them), devices with `devicePixelRatio` above 1, real touch hardware (pinch and two-finger pan are exercised with synthetic touch PointerEvents only), WebGL context loss and restore, very large windows (the pixel cap is 2.2 MP), and long unattended runs.

**Size.** 19 files outside `screenshots/` and 7 PNGs (2.5 MB). About 3,370 lines in total:

| Part | Lines |
|---|---|
| `js/` (math 213, scene 268, cpu 273, shader 602, renderer 330, ui 79, app 511) | 2,276 |
| `css/style.css`, `index.html`, `app.json` | 251 |
| `tests/` (3 Node test files: 368, 6 browser scenarios: 281) | 649 |
| `README.md` | ~200 |
