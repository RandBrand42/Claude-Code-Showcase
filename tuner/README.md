# Tuner

### A microphone tuner that shows its working: two pitch detectors, a live spectrogram, instrument and voice modes, and a demo that needs no microphone.

![Tuner tuning a plucked guitar string: note, cents needle, both detectors, string list, spectrogram with harmonic markers](screenshots/hero.png)

## Purpose

Tuner listens to a sound, finds its pitch, and shows how far it is from the target note. It is also a small lab for the
algorithms behind that: two independent pitch estimators (YIN and the McLeod pitch method) run side by side and are fused, the
audio is shown as a log-frequency spectrogram with the detected pitch and its harmonics drawn on top, and everything (FFT, window
functions, detectors, smoothing, synthesized instruments) is hand-written JavaScript with **zero dependencies, no build step and no network**.

It is built so it is fully usable and testable **without a microphone**: a built-in synthesized instrument (plucked guitar string with
inharmonicity, sung voice with vibrato, flute, and a noisy guitar) and an audio-file input exercise every feature.

## Privacy and the microphone

The microphone is never touched until you have read an explainer and pressed *Continue*:

- **What is captured:** sound from the microphone, only while Tuner is listening (the browser shows its own recording indicator).
- **Where it goes:** nowhere. It is analysed in the tab in real time and discarded within a fraction of a second. Nothing is recorded, saved or uploaded; the app contains no network code at all (no `fetch`, `XMLHttpRequest`, WebSocket or beacon).
- **How to stop or revoke:** *Stop* (or `Esc`) stops the tracks and releases the device immediately. To withdraw permission, use the lock icon in the address bar.
- Audio files are decoded in the page with `decodeAudioData` and never uploaded. Settings and session history are the only things stored (in `localStorage`, in this browser).

Plain-language messages cover every failure: permission **denied** (with how to re-enable), prompt **dismissed**, **no microphone**, microphone **busy**,
**insecure** page (needs https or localhost), and **unsupported** browser. Each one offers the demo and the file option, which always work.

## Using it

| Do this | To get this |
|---|---|
| **Microphone**, **Demo** or **Audio file** (header, or the chooser in the middle) | Pick an input. The microphone explains first. Drop an audio file anywhere on the page too. |
| **Chromatic** | Nearest note, octave, frequency in Hz, cents sharp/flat, confidence meter, and both detectors' raw readings (YIN, McLeod). |
| **Instrument** | Guitar (standard, drop D, DADGAD, open G, 7-string), bass (4 and 5 string), ukulele and violin, with per-string targets and **automatic string detection** (click a string to lock it; Shift+click plays its tone). Strings that held within 5 cents get a tick. |
| **Voice** | Note, vibrato **rate and extent**, and a **pitch-over-time trace** over a scale lane (major, minor, pentatonics, blues, chromatic; any root). Segments are green within 10 cents of a scale tone. |
| Needle / strobe | Classic needle, or a three-row strobe whose bands freeze when you are in tune. |
| **Tuning settings** | A4 reference 415-466 Hz, temperament (equal, just, Pythagorean; keyed to a tonic with A4 pinned), transposition (B-flat, E-flat, F, octaves), sharps or flats, noise-gate sensitivity. |
| **Spectrogram** | Scrolling log-frequency spectrogram (Hann window, dBFS, inferno or viridis, 60/80/100 dB range, four frequency ranges) with the pitch trace and harmonic markers. |
| **Pitch trace / Spectrum / Waveform** | The trace over scale lanes; the frequency-domain view with harmonic levels; a triggered waveform with one-period guides. |
| **Reference tone** | Sine, triangle or sawtooth for any note (in the chosen temperament), plus a root-fifth-octave drone. Level is capped. |
| **Hold the note** | Stay within +-5 cents for 3 seconds. Scoring: 100 + up to 100 for steadiness + 25 per consecutive hold. |
| **Session history** | Score and time-within-5-cents per session. First run shows clearly labelled *sample data*; your own sessions replace it. |
| Help (`?`) | Shortcuts, a description of the method, and an **audio self-test** (see below). |

Keyboard: `Space` freeze/resume, `M` microphone, `D` demo, `O` open file, `Esc` stop, `1 2 3` modes, `V` next view, `N` needle/strobe, `[ ]` A4, `T` theme, `P` tone, `G` reset game, `Left/Right` previous/next string, `?` help.

## Screenshots

![Voice mode: pitch over time on scale lanes, vibrato readout 5.6 Hz +-27 cents](screenshots/voice.png)

![The explainer shown before the browser is asked for the microphone](screenshots/permission-explainer.png)

![Spectrum view with harmonic markers](screenshots/spectrum.png)

![Light theme, Instrument mode](screenshots/light.png)

![Phone layout at 375 px](screenshots/mobile.png)

## How it is built

| File | Role |
|---|---|
| `js/core/fft.js` | Radix-2 FFT (iterative, own twiddles, inverse via swap), window functions (Hann, Hamming, Blackman, Blackman-Harris, flat-top) |
| `js/core/pitch.js` | **YIN** (FFT-based difference function, CMND, absolute threshold with a relaxed fallback, parabolic interpolation, confidence = 1 - CMND), **NSDF / McLeod** (FFT autocorrelation, key maxima, first peak >= 0.93 x highest, clarity as confidence), fusion, median + octave-jump-rejecting **Smoother**, the streaming `Tracker`, `vibrato()` |
| `js/core/notes.js` | Note/cents math, temperament offset tables, instrument tunings, string detection, scales, transposition |
| `js/core/synth.js` | Demo instruments (additive synthesis, stateless per sample so blocks render in any order), `DemoSource`, WAV encoder, seeded RNG |
| `js/core/spectro.js` | Spectrogram analysis (Hann + FFT -> dBFS -> log-frequency rows), colour maps (inferno, viridis) |
| `js/core/practice.js`, `mic.js` | Hold-the-note game and session stats, mock history; microphone environment checks and error explanations |
| `js/audio.js` | Microphone / demo / file sources, the **AudioWorklet** (inline Blob module assembled from the pure core modules with `Function.prototype.toString`), ScriptProcessor and AnalyserNode fallbacks, tone generator, offline self-test |
| `js/views.js` | Canvas renderers: gauge, strobe, spectrogram (ImageData ring buffer), spectrum, waveform, trace, history chart |
| `js/app.js`, `css/tuner.css`, `index.html` | State, UI, dialogs, keyboard, render loop; light and dark themes (system default, `T` to cycle) |

All core modules are UMD: the same file runs as a classic `<script>`, under `node` (`require`), and inside the worklet. **Analysis architecture:**
the microphone feeds an `AudioWorklet` whose processor runs a `Tracker` (hop = 10 ms, frame sized from the sample rate and the lowest pitch wanted),
and posts the result plus the hop's audio to the page; the page runs the spectrogram FFT on that audio. If `AudioWorklet` is missing or fails,
a `ScriptProcessorNode` runs the same `Tracker` on the main thread; if that is missing too, an `AnalyserNode` is polled. The demo and file sources feed
the same `Tracker` from a timer in real time, which is why they work in any browser and in headless tests. Frame lengths and lag limits derive from
`sampleRate`, so 8 kHz to 96 kHz all work.

Smoothing: the fused estimate goes through a median-of-5 in the log-frequency domain, a small adaptive filter, and **octave-jump rejection**: an estimate that jumps by an
octave or a twelfth from the current pitch must persist for 10 hops (100 ms) before it is accepted, so a one-frame detector octave error never reaches the display.
Mid-confidence estimates must also agree with the two previous hops (the *consistency gate*), which removes random flicker from noise.

Rendering: the spectrogram is an `ImageData` ring buffer (600 columns x 360 rows) drawn in two `drawImage` calls so it scrolls without copying pixels. Typed arrays are
allocated once; the per-frame draw code only touches numbers. Reduced motion is respected (strobe disabled, needle snaps, draw rate capped, transitions off).

## Verification

Run with `node tuner/tests/<name>.test.mjs` (or `npm test -- tuner` from the repo root). Numbers below are from actual runs.

| Test file | Checks | What it proves |
|---|---|---|
| `pitch-sines.test.mjs` | 58 | YIN and NSDF on pure sines at **every note A0-C8 x 9 detunes (-49..+49 cents) x 44.1 and 48 kHz x two configurations** (3,000+ detections per detector). **70-1200 Hz: 100% detected, median error 0.001 cent, max 0.03 cent** (target: median < 1, max < 5). Below 70 Hz with the wide configuration (A0 27.5 Hz): max 0.001 cent. 1200-2500 Hz: median 0.03, max 0.23 cent. 2500-4186 Hz (to C8): median 0.3, max 1.04 cents. |
| `pitch-robust.test.mjs` | 27 | 8-harmonic tones, 30% with a nearly missing fundamental, 400 frames per row. **Within 50 cents of the true f0** (YIN / NSDF): clean 100 / 100%; 20 dB SNR 99.5 / 100%; **10 dB 98.8 / 100%; 0 dB 95.8 / 94.5%** (and only 54% / 84% within 10 cents at 0 dB). Vibrato +-40 cents 99.7%; pluck decay 6 /s 100%. **Octave errors over 1,000 random mixed signals: YIN 6 (0.6%), NSDF 0**; threshold asserted < 1%. Tracker output (fused + smoothed): 0 of 4,200 voiced hops off by 50 cents. **False positives (Tracker, voiced fraction): silence, tiny noise, white and pink noise at -30 and -10 dBFS, brown noise at -30 and -10 dBFS: 0.0%** (raw detectors alone, before the gate and consistency check, report brown noise at -10 dBFS as periodic on 8.9% of hops; the gate removes them). |
| `fft.test.mjs` | 177 | FFT equals a naive DFT to < 1e-9 (n = 2..1024, complex inputs), inverse round trip < 1e-12, Parseval, linearity, shift theorem, conjugate symmetry, impulse/DC/pure-tone bins; windows (sums, endpoints, COLA); spectrogram dB scale (amplitude 1 -> 0 dBFS, 0.1 -> -20), rows on the log axis, block-size independence, no per-column allocation, colour-map ordering. |
| `notes.test.mjs` | 196 | Note/cents round trips for six A4 references and every note, all nine tunings (Hz values), temperament tables (just third 5:4 exactly, Pythagorean fifth 3:2, A4 pinned in every key), hysteresis, transposition, string detection and stickiness, scales. |
| `synth.test.mjs` | 153 | **Demo instruments measured by the detector have the fundamental they claim**: guitar worst median error 1.44 cents, voice 1.40, flute 0.18, noisy guitar 7.4 (44.1 and 48 kHz, 29 notes each, E1 to E6, three detunes); partials sit at k f0 sqrt(1 + B k^2); voice vibrato readout 5.56 Hz +-30.7 cents for a claimed 5.6 Hz +-35; stream determinism, gaps, WAV round trip. |
| `tracker.test.mjs` | 31 | Same 220 Hz tone at nine sample rates (8-96 kHz): median error <= 0.12 cent; identical output for block sizes 1 / 128 / 441 / 5000; octave-spike rejection (1-hop and 8-hop bursts), a real octave leap accepted after ~10 hops, onset 30 ms, step response 70 ms, vibrato readout. |
| `practice.test.mjs` | 77 | Hold game (exact 3 s boundary, grace period, combo scoring), session stats, mock history, and all 12 microphone error classes plus the insecure / unsupported environment checks. |
| `browser.scenario.mjs` | see below | Headless Edge via `tools/browse.mjs`. |

**Limits at the extremes (documented, measured).** The default frame (2048 samples at 44.1/48 kHz) sees periods up to ~1/50 s, so notes below ~50 Hz need the long-frame
configuration (the app switches to it for bass tunings: E1 41.2 Hz and B0 30.9 Hz); below its limit the detectors report nothing or a wrong value. Above ~2.5 kHz a period is
only 10-17 samples, so parabolic interpolation is less exact (still ~1 cent). Both detectors degrade when noise is at or above the signal (0 dB SNR): YIN gets the octave right
in most frames but its precision falls to about 10 cents; the app shows this through the confidence meter and the two readouts diverging. Vibrato extent is under-read by 10-30% at
larger extents because the 43 ms analysis window averages it. The noisy demo variant reads about 5-10 cents off in the pluck tail by design.

**Browser (headless Edge, no microphone, real mouse and key events):** demo guitar, voice, flute and noisy guitar each played at a known note and detune, with the app's
reading compared to the source's claim (guitar A2 claimed -12 cents, mean reading -10.5 over 55 samples; flute A5 claimed -6, read -5.9; sung C4 with +-35 cent vibrato claimed +8, mean readings +12.6 / +6.1; noisy guitar claimed +14, read about +19); automatic string detection; all tunings; voice-mode vibrato
(5.6 Hz); A4 clamping (415 / 466), 432 Hz reference (+31.9 cents), transposition, flat spelling; the **permission explainer appears before any `getUserMedia` call** (call count 0 until
*Continue*), the **denied** path (stubbed `NotAllowedError`), the real **no-device** path, insecure/unsupported/no-device mapping; the hold-the-note game completing a hold; keyboard shortcuts and help;
a WAV synthesized in the page and opened through the file path (G3 +15 cents read as +15.3); an undecodable file; light/dark themes; 375 px width without horizontal scroll; **0 console errors**. The full scenario (`tests/browser.scenario.mjs`, 54 checks) passed 53; the one miss was the vibrato voice mean when readings were sampled sparsely through the harness (the pitch swings +-35 cents, so a handful of samples gives a biased mean). After switching to a 20 ms in-page sampler the voice check was re-run on its own (means -3.6, +12.6, +6.1, +7.9 cents against claims of 0, +8, +8, +8) and the scenario file was updated; the complete 54-check scenario was not re-run end to end after that edit (a full run takes about 25 minutes on this loaded machine).
The in-app **self-test** renders offline (no device, no sound): the real worklet module reads a 220 Hz sawtooth as 220.02 Hz (0.19 cent), the tone generator's 440 Hz triangle measures 440.00 Hz,
and a decoded WAV string measures within 1.6 cents. Per-frame update + draw cost is about 1-2 ms of main-thread time (budget 16.7 ms).

## What was NOT verified

- **A real microphone, real instruments and real voices.** Headless Edge has no audio input. Everything the microphone path adds beyond the worklet (room noise, mic frequency response,
  handling noise, polyphonic bleed from other strings, automatic gain) is untested. The worklet itself was verified offline (OfflineAudioContext), not with live capture. The synthesized
  instruments are idealised: real strings have pitch glides during the pluck, real voices have formant shifts, real rooms have reverberation.
- **Real-time 60 fps.** The headless browser delivers only 5-6 animation frames per second here (software rendering on a loaded machine), so the 60 fps claim rests on measured per-frame cost
  (1-2 ms) and the allocation-free design, not on a measured frame rate. Garbage-collection pauses were not profiled.
- Audible output (tone generator, drone, "hear it" for the demo and files): the graphs are built and measured offline, but no one listened; no output device was available. Level is capped at about -8 dBFS.
- Other browsers (Firefox, Safari), phones and touch input (375 px was emulated), screen readers (the live region and ARIA roles exist but were not tried with NVDA/VoiceOver), and forced-colours mode.
- AudioWorklet blocked by a strict Content-Security-Policy, and the ScriptProcessor / AnalyserNode fallback paths on a live microphone (they share the tested `Tracker`, but their audio plumbing was only read, not run).
- Very long files (the 80 MB limit is enforced but not stress-tested) and long-session memory behaviour.
- Tempered tunings other than the three tables, and instruments with strong inharmonicity (bells, piano bass) or genuinely polyphonic input: monophonic detection only.
- The vibrato analysis on real singers (rate 5-7 Hz, extent 30-100 cents) was checked on synthesized vibrato only.

## Mock data

There is no recorded or real data. The demo instruments are synthesized from formulas; the first-run session history is 12 generated sessions marked *sample data* (they are replaced by your own first real session);
test signals come from seeded generators.
