# Changelog

## Round 7 - six engines, each checked against real software

| App | What it is | Evidence |
|---|---|---|
| **Quorum** | Deterministic Raft laboratory: chaos, time travel, live invariants, linearizability checker, six injectable bugs. | 5,000 seeded runs, 16M events, 0 violations; all 6 mutants caught; checker vs brute force on 2,000 histories |
| **Tabula** | SQL engine: parser, cost-based planner, B+trees, WAL/ARIES, MVCC, EXPLAIN ANALYZE. | 5,400 queries and 9,000 DML statements vs real SQLite, 0 mismatches; 787 crash points; ~142,000 checks |
| **Chronicle** | Git from scratch: objects, packs, diff, merge, rebase, terminal, graph, object inspector. | vs real git 2.55: ids, diffs, merge-file, packs, fsck; 12 test files. A 150-sequence workflow fuzz stopped on 2 mismatches (see its README) |
| **Entropy** | DEFLATE, 13 codecs, hashes, AES-GCM, ChaCha20-Poly1305, X25519, Ed25519, bit explorer. | ~236,000 checks vs node zlib and crypto; RFC vectors |
| **Attend** | A GPT with its own autodiff, trained live; attention visualiser. | gradient checks to 4e-8, causality, KV cache, 16/20 held-out sums |
| **Impulse** | 2D rigid-body engine with debug overlays, CCD, joints, rewind. | 4,510 checks; tunnelling 0/360 with CCD vs 351/360 without |
| **Suite** | 23 apps; `npm test` now takes about 10 minutes because several suites run thousands of differential cases. | |

**Not verified:** real-GPU/60 fps figures (software rendering only), touch input, browsers other than Edge, a real microphone for Tuner; the physics, Raft and database engines are simulations, not production systems. Chronicle detects exact renames only; Tabula is snapshot isolation only; Entropy's cryptography is not constant-time.

## Round 6 - Parlor casino, cash-out vouchers, polish, and two more apps

| Area | Change | Evidence |
|---|---|---|
| **Parlor** | Slots gets a toggleable **casino-lobby background**: eight depth rows of six machine builds with spinning reels, patrons, chandeliers, haze, bokeh and continuous depth-of-field blur. A **premium fire dragon** (lit scales, depth-sorted coils, veined membrane, verlet whiskers and mane, five palettes) with curl-noise fire ribbons, breath cone, bloom and shockwaves; multi-stage fireworks, coins, flutter confetti. **Cash out** in all six games prints a thermal-paper **voucher** (Code 128 barcode, rarity foil) into a collectible **Voucher box** (filter, sort, PNG and JSON export); credit vouchers redeem once. | casino 2,381 checks, dragon 286, voucher 57; each game's cash out driven in a browser; cash out then redeem returns the exact balance; second redeem refused |
| **Resonance** | A4: a consonance checker over 12 songs x 15 styles; strong-beat clashes **361 to 0** with identical note counts; voicing and gate fixes. A5: AudioWorklet recorder with ScriptProcessor fallback and a pure WAV validator. | consonance test with negative controls, 63 WAV checks, worklet and fallback recordings parsed and non-silent |
| **Mnemo** | A6: IndexedDB storage with a verified, resumable one-time migration (copy, read back, checksum; old data kept 7 days) and a localStorage fallback. | 38 storage checks incl. 8 MB notebook byte for byte, failure injection; real-browser reload |
| **Atmos** | A7: phone pass. Fixed a 78 px horizontal overflow, beach scenery hidden under the first card, tap targets; phone quality tiers (no lens ghosts, fewer specks and particles, lower canvas resolution). | 11 tier tests; 14 scenes at 375 px; drawing ops per frame down 27 to 44% |
| **Cartograph (new)** | Procedural city, Dijkstra / A* / contraction hierarchies / customisable CH, 4,000-car IDM traffic, incidents, isochrones, directions. | 230 checks; CH settles 22x fewer nodes, 9x faster |
| **Tuner (new)** | YIN + McLeod pitch detection, spectrogram, instrument and voice modes, demo instruments, permission explainer. | about 720 node checks; demo sources driven in a browser |
| **Docs** | Root README: 17 apps, new sections. | |

**Not verified:** how the casino, dragon and sounds look and sound in motion on real hardware; barcodes with a real scanner; a real microphone for Tuner; real GPU, touch and non-Edge browsers throughout. One intermittent result: the Parlor audio scenario once reported `zen jackpot: does not fade` while other agents loaded the machine, and passed 270 of 270 on a clean re-run.

## Round 5 - Parlor 3D, and five flagship apps

| Area | Change | Evidence |
|---|---|---|
| **Parlor** | A **3D look** (default) with a 2D switch; per-game themes; **eight card backs** (including Fire Dragon); **six sound packs**; chess pieces rendered as true 3D shapes (ray-marched signed distance fields, four materials); a **procedural fire-breathing dragon** on slot features, wins and jackpots; shared fireworks, confetti and sparkles; phone fix: the chess board stays pinned and stepping through moves no longer scrolls the page; first / previous / next / live review buttons. | look.test.mjs 657 checks; 270 of 270 sound renders (45 sounds x 6 packs) measured; every game and theme driven at desktop and phone width, 0 console errors |
| **Gallery** | Hero and footer copy made accurate (not "single session", not "no network"); "New" ribbon from an `added` date in app.json; registry passes `added` through. | |
| **Gridline (new)** | Spreadsheet engine: 119 functions, dependency graph, 100,000-row canvas grid, charts, pivots. | 484 assertions |
| **Kernel (new)** | A language with bytecode VM, stepping GC and time-travel debugger. | 244 programs + 9 tutorials, GC and time-travel tests, 9,539-input fuzz |
| **Loom (new)** | Vector canvas with CRDT sync between tabs. | 60 convergence-fuzz runs (~145k ops), real two-tab test |
| **Terra (new)** | Procedural planet. | determinism, rivers end in water, worker parity, 51 checks |
| **Aether (new)** | Progressive path tracer. | furnace and BRDF energy tests, GPU matches CPU within 0.7%, no NaN pixels |
| **Suite** | `npm test`: 15 pages with 0 console errors and 49 of 49 checks. | |

**Investigated: the repeated header in full-page screenshots (plan item A3).** It reappeared in Parlor, Kernel and Loom captures and disappeared when a warm-up capture was taken first, and the page has a single header element, so it is a capture artefact of the test harness, not a layout bug.

**Not verified:** how any sound *sounds*; how the dragon and effects animate on real hardware; real-GPU speed for Terra and Aether (software rendering only); Firefox, Safari and real touch devices for all new apps; Loom between two machines (by design it only works within one browser).

## Round 4 - Parlor and a regression gate

| Area | Change | Evidence |
|---|---|---|
| **Suite** | New **`npm test`** (`tools/smoke.mjs`): opens every app in headless Edge (must log 0 console errors) and runs every unit-test file; `--quick` skips the browser step. | First run caught a brittle Orbital assertion (random debris count compared with a fixed threshold); fixed |
| **Parlor (new app)** | Six games in one room: **Chess** (own engine in a Web Worker, 7 levels, eval bar and graph, openings, hints, review, 10 engine-verified mate puzzles, 3D tilt), **Checkers**, **Blackjack** (basic-strategy hint), **Texas hold'em** (side pots, 3 AI styles, odds helper), **Klondike solitaire** (drag and drop, undo, cascade) and **Lantern Link**, an original Hold & Spin / Free Games / progressive-jackpot slot. Play credits only; 45 synthesized sounds. | Perft matches published tables (chess to depth 5, checkers to depth 6); blackjack simulated edge 0.45%; poker frequencies match published odds; slot RTP about 92% over 3M simulated rounds; 7 test files, 45/45 sounds measured offline; every game driven with real mouse events at desktop and phone width |
| **Parlor** | Bugs found and fixed while building it: blackjack action buttons drawn before the input flag was set; seat class `.top` colliding with the header; card-size variable on the card overriding table sizes; slot maths first had 53% of its return in jackpots; audio first too quiet (two sounds near-silent) until measured. | See Parlor README |

**Not verified:** how any sound *sounds*; Safari / Firefox / real touch devices; chess strength against other engines; the slot was not reviewed for any real-money regulation (it must not be used as one).

## Batch A - performance, polish and navigation

Reported after testing the hosted build.

| Area | Change | Evidence |
|---|---|---|
| **Gallery** | Idle GPU use reduced. Removed the full-screen blur layer and its animation, the full-screen blend-mode grain, the animated headline gradient and all `backdrop-filter` badges (each had to re-blur behind an always-animating canvas). The star canvas now runs at 30 fps, drops to 12 fps after 8 s without input, uses fewer points and renders at 1x. | Code change only. **GPU load was not measured**; please re-check on the RTX 4000 |
| **Infinitum** | New **Frame rate** control in Render quality (Smooth 60 / Balanced 30 / Eco 20), default Balanced 30. Adaptive resolution thresholds now follow the cap, and dives and the auto-tour render at up to 60% resolution unless the cap is 60. | Syntax-checked; loads clean. **GPU load not measured** |
| **Prism** | The low drone ("hum") is now optional ambience, off by default, with an **Ambience hum** toggle in the pause menu. Choice is remembered. | Syntax-checked; loads clean. Audio not listened to |
| **Meridian** | **Bug fixed:** "big order" rows and toasts reused the CSS class `big`, which is the huge tightly-tracked KPI numeral style, so their text was crushed together. Renamed to `bigorder`. | Reproduced in a screenshot before the fix; computed letter-spacing is `normal` and the toast reads correctly after |
| **Meridian** | Live feed **speed toggle**: Real-time (the day's actual arrival rate, Poisson-style gaps), Relaxed (one order per 5-10 s, the new default) and Fast (1-3 s, the old behaviour). Choice is remembered. | Toggle present and switching verified in a scripted run |
| **Meridian** | **Density** now clearly different: compact tightens spacing and the whole type scale, not just five padding variables. Feed row height follows density. | `data-density` toggles; visual comparison screenshots captured but not side-by-side reviewed |
| **Meridian** | The "+amount" badge no longer lands on the "Orders per minute" label during its pop animation. | CSS change; not re-captured |
| **All apps** | **"Showcase" link** back to the gallery (`assets/showcase-nav.js`), placed per app to avoid each app's own controls. Phone placements checked for overlaps; Meridian and Mnemo hide it on phones because they have no free spot. | Geometric overlap test on all nine apps at desktop and phone size; click test returns to the gallery |

Also: Orbital and Mnemo gained inline favicons (they logged a 404 for `/favicon.ico` when served over http).

## Batch B1 - Neuron Forge simple mode

| Area | Change | Evidence |
|---|---|---|
| **Neuron Forge** | New **Simple mode** (top-bar switch, `E` key, or `index.html#simple`): plain-language labels, expert controls hidden, a Coach that narrates what the network is doing, kid-friendly tooltips / guided tour / experiments, five Missions on the existing scoring engine, and a 12-word glossary. The normal app is unchanged: switching off restores the original text. | Scripted run: no jargon left in visible text, Coach changes state (including correct "memorizing" detection on the Swirl), 5 missions load, glossary has 12 entries, two on/off round trips restore every text label, 0 console errors, phone layout has no horizontal overflow, diagram labels measured as unclipped |
| **Neuron Forge** | Only change to existing code: `main.js` now exposes `renderLearn` on `NFApp`. | |

**Not verified:** reading level with real children, screen readers, Firefox / Safari, and the Coach wording in every edge case.

## Batch B2 (part 1) - Resonance: restyle any song into another genre

| Area | Change | Evidence |
|---|---|---|
| **Resonance** | New **STYLE** picker (header, under the LCD): 14 genres (Piano, Orchestral Strings, Harpsichord, Jazz, Blues, Rock, Reggae, Funk, Lo-fi Hip-Hop, Trap, House, Techno, Synthwave, Ambient) plus **Original**. A style keeps the notes, key, pattern structure and chain, and changes tempo, swing, the whole patch and effects, chord stacking, how the notes are played (gate / velocity / slides, with repeatable humanising) and writes a genre drum arrangement (groove, variation, breakdown and fill assigned to patterns A-D by how busy each was). Styles always derive from a saved copy of the song, so **Original** is an exact undo and styles never stack. Blues also switches the scale (and scale lock) to the blues scale. | **3,472** logic checks pass (melody identity, tempo / swing / chord, no drum hits beyond the pattern length, no stacking, exact restore; across 4 source songs and 5 pattern lengths) and a negative control proves the checker can fail. **45 offline audio renders** (15 variants x 3 songs): 0 NaN, 0 clipped samples, no silent renders, peaks <= -4 dB. Driven through the real UI in headless Edge: modal, apply, LCD, restore, live playback; 0 console errors |
| **Resonance** | Pattern lengths **12 and 24 steps** added (appended to the step list, so saved patches keep their step-count index) for waltz and 6/8 material. | Covered by the logic checks above |
| **Resonance** | New hidden **TRIM** parameter (-12..+18 dB, default 0, not on the panel) in the master chain ahead of the compressor, used to even out loudness between styles. | See below |

**Provisional:** the per-style loudness trims are first estimates. The first render matrix showed a 21 dB loudness spread between styles (Rock about -16 dB RMS, Strings on a sparse source about -35 dB), so trims were added but **have not yet been re-measured**; they will be calibrated against the song library.
**Not verified:** how any of it sounds. Nobody has listened. Everything above is numerical (levels, timing, structure), not musical judgement.

## Batch B2 (part 2) - Resonance: song library, panel looks and loudness calibration

| Area | Change | Evidence |
|---|---|---|
| **Resonance** | New **SONGS** library: 12 public-domain tunes, each a loop of up to 8 bars, with a badge saying whether it was checked against a published score. Compositions only; no recordings or modern arrangements. | Nine of twelve compared note-by-note against public-domain scores with a small LilyPond reader (`verifySongs`), 0 failures |
| **Resonance** | New **LOOK** picker: 7 panel skins (Studio Graphite, Grand Piano, Concert Hall, Jazz Club, Tube Amp, Drum Kit, Neon Synthwave). Remembered per device. A style can suggest its own look (optional). | Each skin screenshotted at 1440 wide; Concert Hall on a phone viewport; no console errors |
| **Resonance** | Per-style **loudness trims** calibrated from 75 offline renders, then re-checked with 45 more. | Mean RMS within about 1 dB of -20.5 dBFS for all styles except Reggae (-23, peak-limited); peaks at or below -3.3 dBFS; 0 NaN, 0 clipped |
| **Resonance** | Active STYLE button now shows the genre tag (`JAZZ`, `80s`) with readable colours. | Screenshot |

**Not verified:** how any of it sounds; touch input; Minuet in G, Greensleeves and Jingle Bells (from memory, flagged in the UI); reading of the skins by users with colour-vision differences. During testing the first synthetic click after power-on was occasionally swallowed by the headless harness; a scripted click and later real clicks behave correctly, and it was not reproduced as an app bug.

**Left out on purpose:** Moonlight Sonata, The Planets, The Four Seasons, ragtime and early-jazz titles, and anything that is a recording. Reasons are in the Resonance README. A score or MIDI file for any further tune would let it be added and checked.

## Batch B3 - Prism: Dark Side look

| Area | Change | Evidence |
|---|---|---|
| **Prism** | New optional **Dark Side look** (title screen button and pause menu, remembered): pure black board, hard thin beams, a six-band spectrum title scene, white accents. An original homage to the white-light-into-a-prism image: no band name, album title, logo or artwork. | Toggled from both places; title and levels 1, 13, 21 screenshotted; 0 console errors; 41 tracer tests pass |

**Not verified:** contrast ratios of the white accents, other browsers, touch. **Brand note:** the imagery is deliberately generic; legal / brand review is advised if it leaves internal demo use.

## Batch B4 - Mnemo: folder sync for OneDrive, Claude and Copilot

| Area | Change | Evidence |
|---|---|---|
| **Mnemo** | New **Sync to a folder** (Chrome / Edge): one `.md` file per note with front matter, a generated `_Mnemo index.md`, push after edits, pull of outside edits, newer-wins with the old body kept in History, **never deletes a file**. `.md` / `.txt` switch. | 17 unit tests; end-to-end run against an origin-private folder (first sync, idle re-sync, outside edit, new plain file, rename, stale duplicate, `.txt`, disconnect); 0 console errors |
| **Mnemo** | New **Import Markdown files** (any browser, including Firefox) to pair with the existing Markdown ZIP export. | Run in the same scenario |
| **Mnemo** | `Mnemo.store.applyExternal` (external edits keep history). | Covered by the scenario |

**Not verified:** the real folder picker, a real OneDrive folder, Copilot indexing of `.md`, Firefox, concurrent editors. **Caution:** real notes in a synced folder follow OneDrive's sharing rules.

## Batch B5 - Atmos: live weather, alerts, news and video

| Area | Change | Evidence |
|---|---|---|
| **Atmos** | 18 **LIVE** cities (Dallas, Fort Worth, San Diego, Oceanside, Washington D.C., Seattle, Miami, Orlando, Tampa, Jacksonville, Charlotte, Raleigh, Wilmington, Tokyo, Osaka, Sapporo, Fukuoka, Naha) read real hourly data from Open-Meteo; the 7 other cities stay clearly marked **DEMO**. Real sunrise/sunset, daylight-saving-correct clocks, sky effects driven by real conditions. | 22 unit tests; live run for all 18 cities; page driven over http and file: |
| **Atmos** | **Alerts and hazards** card and badge: NWS alerts, JMA warnings (stale reports ignored), USGS earthquakes near the city. Disclaimer that it is not an official warning service. | Real Dallas Flood Watch displayed; JMA stale-report path observed live; parsing unit-tested |
| **Atmos** | **Local news and video**: new serverless function `api/feeds.js` (+ `lib/feeds-core.js`) reads a fixed allowlist of station RSS feeds and YouTube channel feeds; text sanitised, links restricted to each source's own domain; click-to-play sandboxed embeds, nothing from YouTube loads before play. `tools/serve.mjs` now runs `/api/*` locally. | 18 unit tests; live run of every city's sources; video tile turned into a sandboxed player frame |
| **Repo** | `vercel.json`: function duration and `/api` headers. New top-level `api/` and `lib/` folders. | |

**Not verified:** the Vercel deployment of the function, embeddability and live-stream status of each YouTube channel, JMA with a real active warning, Firefox / Safari. **Licence note:** Open-Meteo's free tier is non-commercial and needs attribution (included).

## Batch B6 - Atmos: weather-driven scenery and video thumbnails

| Area | Change | Evidence |
|---|---|---|
| **Atmos** | New `js/scene.js`: weather moods with a hero badge (perfect beach day, very high / extreme UV, smoky air, thunderstorm, very windy, extreme heat) and new layers: beach (sea, waves, glitter, surf, sand, palms, gulls), UV glare and lens flare, smoke veil and motes, storm deck with inner lightning, stratus for overcast, blown leaves and dust, ground mist, rainbow. | Nine scenes screenshotted, correct badges, 0 console errors |
| **Atmos** | Scenes added: Beach day, Extreme UV, Smoky haze, Gale, Rainbow. A scene now applies only to the viewed live city; other live cities keep real data. | Chips checked while a scene was active |
| **Atmos** | Video thumbnails restored as lazy `<img>` tags (no referrer); player still loads only on press. | 12 of 12 loaded |
| **Atmos** | No pollen layer: the free source has no pollen outside Europe (Dallas and Tokyo returned nothing). | Probed |

**Not verified:** smoothness on a real GPU, the rainbow in motion, phone layout of the beach.

### Not yet done (from the same feedback list)
Resonance genre dissonance (deferred by request; cannot be judged without hearing it). Nothing else outstanding. Remaining ideas: a marked-up Vercel preview check, an NWS forecast-discussion panel, more cities on request.
