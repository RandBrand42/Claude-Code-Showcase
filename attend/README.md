# Attend

### A small GPT trained live in your browser, with every layer written from scratch and visible.

![Attend after training the palindromes preset: loss against the baselines, the attention matrix of a previous-token head and the arcs of one token](screenshots/hero.png)

## Purpose

Attend is a complete, tiny language-model workbench. You pick a mock corpus (sums, invented town news, brackets, mirrored strings, recipe cards,
chess moves, or your own text), shape a transformer (layers, heads, width, context, tokenizer), press **Train**, and watch it learn: the loss
falls against two reference lines (a model that only counts tokens, and one that counts token pairs), the generated text turns from noise
into the language, and the attention maps, head labels and embeddings reorganise while you look.

It is for anyone who wants to see what is inside a GPT without a framework in the way. Everything is plain JavaScript with **zero
dependencies, no build step and no network**: the automatic-differentiation engine, the matrix kernels, AdamW, the byte-pair tokenizer,
the KV-cache sampler, the analysis, the charts. All data is generated mock data; nothing leaves the page.

## Feature tour

**Model builder.** Layers, attention heads, width, context length, dropout, tied or untied output head and (for your own text) the BPE
vocabulary size. The live counters show parameters, FLOPs per training step and memory, and they update as you drag a slider. Changing the
architecture marks the settings "changed"; **Apply** re-initialises the weights.

**Training.** Start, pause, reset; learning rate, batch size, number of steps, a steps-per-second limiter (slow it down to watch single
updates) and a seed that fixes the whole run. Training runs in a Web Worker so the page stays smooth; if workers are unavailable it falls
back to the main thread and says so. The header shows steps, steps per second and tokens per second as measured on your machine.

**Loss.** Raw and smoothed training loss, validation loss, and the unigram and bigram baselines as dashed lines. Chips show "beats bigram by",
perplexity, the learning rate and the gradient norm. Hover for the exact values.

**Generate.** Streams tokens from a KV-cache decoder with temperature, top-k, top-p, greedy and a repetition penalty. Every token is shaded by the
probability the model gave it; **click a token** to see the alternatives it considered. Each corpus also has a scorer (held-out sums
correct, balanced lines, valid mirror lines, legal chess moves, lines that fit the grammar), so you can see what it can and cannot learn.

**Attention.** A grid of every layer and head (with an automatic label on each), one large matrix for the selected head with hover and a
tooltip, and arcs from the highlighted token to the tokens it attends to. Type any prompt. Arrow keys move between heads.

**Heads.** The automatic labeller. Each head gets a name (previous-token, induction-like, first-token sink, self, local window, same-token,
broad, mixed) backed by a measured score, with the scores shown as bars so you can disagree with the label.

**Embeddings.** The token embedding table projected to 2-D by PCA, coloured by token class or by frequency; hover a dot to identify it.

**Monitors.** Residual-stream activation RMS after every stage and the gradient norm per layer group over time.

**Maths panel.** The right-hand column shows the architecture; click any block and the panel explains its maths (embedding, LayerNorm,
causal attention, residual, MLP with GELU, output head, softmax and cross-entropy, AdamW) with the shapes and counts of the model that is
built right now.

**Checkpoints.** Download a checkpoint file (weights, AdamW state, tokenizer, config and random-stream state, so a resumed run continues
bit for bit), or save and load one in this browser's IndexedDB.

**Light and dark themes, help overlay (`?`), and a layout that works at 375 px.**

## Run it

Double-click `index.html`, or serve the repo root (`npm run serve`) and open `/attend/`. The model is built in a Web Worker; where workers
are unavailable (some `file://` setups) it falls back to the main thread (`?noworker` forces that path, `?preset=palindromes` opens a
preset). Tests: `node attend/tests/gradcheck.test.mjs` (and the other `*.test.mjs`), or `npm test -- attend` from the repo root.

## Controls

| Action | Keys / gesture |
|---|---|
| Train / pause | `Space` |
| Reset the weights | `R` |
| Generate | `G` |
| Views: Generate, Attention, Heads, Embeddings, Monitors | `1` to `5` |
| Attention: previous / next head, layer | `Left` `Right`, `Up` `Down` |
| Light / dark, help | `D`, `?` |
| Click | a token (alternatives), a small attention map (select a head), a matrix row (pin its arcs), an architecture block (its maths) |

## How it works

| File | Role |
|---|---|
| `js/rand.js` | Seeded generator (mulberry32, restorable state), normal samples, stream derivation |
| `js/ad.js` | The autodiff engine: tensors, a tape, a buffer pool, blocked matmul kernels, every op and its backward pass |
| `js/gpt.js` | The transformer, parameter and FLOP counts |
| `js/optim.js` | AdamW, global-norm clipping, warm-up and cosine schedule |
| `js/tokenizer.js` | Byte-level BPE trainer, encoder and decoder; character tokenizer |
| `js/corpus.js` | The mock corpora, their scorers and the token classes |
| `js/sample.js` | KV-cache decoder, temperature, top-k, top-p, repetition penalty |
| `js/ckpt.js` | Checkpoint format and IndexedDB helpers |
| `js/analysis.js` | Baselines, PCA, head scores and the labeller |
| `js/train.js` | The training loop and the message host that runs in the worker or on the main thread |
| `js/worker.js`, `js/backend.js` | The Web Worker and the promise interface with its main-thread fallback |
| `js/charts.js`, `js/attnviz.js`, `js/maths.js`, `js/app.js`, `css/attend.css` | Canvas charts, attention visualiser, maths panel, interface |

Every core module is a UMD file (`window.Attend.*` in the browser, `require` in node), so the tests run the same code the page does.

**Autodiff.** Each op computes its output eagerly and pushes a closure onto a tape; `backward` replays the tape in reverse, so a closure sees
the complete gradient of its output before it runs and accumulates into its inputs. Broadcasting ops reduce gradients through cached index
maps. Intermediate buffers come from a pool keyed by size and are handed back at the end of each step, so after the first step a training
step allocates almost nothing. The engine is generic over `Float64Array` (gradient checks) and `Float32Array` (training).

**Kernels.** Three matmul kernels (`A.B`, `A.B^T`, `A^T.B`) cover the forward product and both backward products without ever
materialising a transpose; they unroll the reduction by four and two output rows, accumulate in place and take offsets so batched calls need
no sub-array objects. Attention is a single fused op (scores, causal mask, softmax, weighted values, hand-written backward); an unfused version
built from `slice`, `reshape`, `permute`, `matmul` and `softmax` exists only to cross-check it in the tests.

**Numerical care.** Softmax and cross-entropy subtract the row maximum first; layer norm uses the biased variance plus epsilon; attention flushes
probabilities below 1e-30 to exactly zero (float32 denormals made training visibly slower once attention sharpened); AdamW refuses to apply a
step if any gradient is not finite; the global gradient norm is clipped to 1.

**Decoding.** The KV-cache decoder is a second, hand-written implementation of the forward pass that handles one token at a time and keeps
every layer's keys and values, which is why a test that compares it with the autodiff forward pass means something. When the window is full,
generation restarts from the last half of the context so that most steps stay incremental; the exact sliding-window mode is what the tests
compare against a full re-forward.

**Byte-pair encoding.** Pieces are split by a Unicode regular expression (a word with its leading space, a single digit, a run of symbols,
whitespace) and encoded as UTF-8 bytes; the trainer counts adjacent pairs over the distinct pieces, merges the most frequent (ties go to the
smaller pair of ids, so the merges are deterministic) and repeats until the requested vocabulary size. "Compact" mode keeps only the bytes
present in the text plus `<unk>`.

**Head labels.** Scores are averages of the real attention weights over validation text: previous-token (weight on position i-1), self, first
position, last three positions, earlier copies of the same token, and normalised entropy. The induction score is measured on a random block
of tokens repeated twice and asks for the weight on the token that followed the earlier copy. The thresholds are in `js/analysis.js` and listed
under "How the labels are decided" in the Heads tab.

**Reproducibility.** One seed derives independent random streams for initialisation, batches, dropout and sampling. A checkpoint stores those
streams' states and the AdamW moments in float64, so resuming gives the same run as never stopping.

## Mock data

There is no external data. Every corpus is generated from a seed by code in `js/corpus.js`:

| Corpus | What it is | Scorer |
|---|---|---|
| Arithmetic | `17+25=42`, optional subtraction, operands up to 9, 19, 29, 49 or 99; a fifth of the problems are held out and never appear in training | held-out sums answered exactly |
| Town gazette | invented news sentences from 8 templates over invented towns and names | lines that fit the grammar |
| Recipe cards | title, serving line, ingredient lines, numbered steps | well-formed lines |
| Chess moves | random pseudo-legal games in coordinate notation (no check, castling or en passant rules) | moves that replay as legal |
| Brackets | balanced `()[]{}` strings | balanced lines |
| Palindromes | `abc|cba` over four letters | valid mirror lines |
| Copy | `abc|abc` over six letters | valid copy lines |
| Your own text | anything you paste (a short generated sample is pre-filled) | none |

## Verification

All of it was actually run (`node attend/tests/*.test.mjs`, 12 files, 312 checks; `npm test -- attend` also opens the page and requires 0 console errors):

| Check | Result |
|---|---|
| Gradient check, float64, every op | 41 op configurations (add, sub, mul, div with broadcasting, neg, scale, exp, log, tanh, sigmoid, relu, GELU, sum, mean, reshape, permute, transpose, slice, concat, matmul 2-D / 3-D / 4-D / shared weight / odd sizes, fused linear incl. transposed weight, softmax, log-softmax, cross-entropy with ignored targets, layer norm, embedding scatter-add, dropout with fixed mask, fused attention incl. key mask, residual block) against a five-point central difference: **max relative error per op 4e-13 to 4.2e-10** (worst: fused attention), tolerance 1e-6. The metric is `\|a-n\| / max(\|a\|, \|n\|, 1e-3 * max\|grad\| of that tensor)`, i.e. relative error with a scale-aware floor for entries far smaller than the rest of the tensor |
| Whole model gradient | every parameter of three tiny GPTs (tied/untied head, 1 to 3 layers, 1 to 4 heads, dropout with fixed mask, ignored target): 1,856 + 1,040 + 2,736 parameters, **max relative error 2.7e-8, 1.1e-8, 3.9e-8** (tolerance 1e-6); fused attention equals the primitive-composed attention to 4.4e-16 in output and gradient; the parameter-count formula matches the built model |
| Overfits a fixed batch | 4 random sequences reach loss < 0.01 in **21 to 26 steps** (float64 and float32, tied and untied; bound 600) |
| Causality and masking | 40 random configs (1 to 3 layers, 1 to 4 heads, context 3 to 12, tied/untied, float32/float64), 236 future-token perturbations: **earlier logits never changed (max difference exactly 0)**; the loss at position 2 sends exactly zero gradient to the embeddings of later tokens; a right-padded sequence with ignored pad targets has the unpadded loss to 1e-12; masked keys are invisible and fully masked rows stay finite |
| KV cache | 50 random prompts, 423 positions: max difference to the full forward **1.7e-15 (float64), 3.3e-7 (float32)** against the 1e-5 requirement; sliding windows past the context (exact and half modes) equal a full re-forward of the window used; greedy generation through the cache produces the same tokens as re-running the whole model every step |
| Numerical stability | softmax, log-softmax and cross-entropy finite (values and gradients) for logits up to 1e18 (float32) and 1e30 (float64), cross-entropy of logits [1000, 0] is exactly 1000; layer norm finite on zero-variance and 1e12 rows; GELU / tanh finite at 1e12; a model with weights scaled 300x has finite loss and gradients; AdamW skips a step containing NaN or Inf; clipping returns the pre-clip norm, preserves direction, leaves small gradients bit-identical |
| Training learns | gazette (character level, 28.5k parameters): validation loss **4.35 to 1.03 in 300 steps**, bigram baseline 2.13, documented threshold 1.3; arithmetic (operands 0-9): validation loss **0.977 after 600 steps** vs bigram 1.82 (threshold 1.15). Held-out sums, answered by greedy decoding and matched exactly: **16 of 20 correct (80%)**; the 4 misses are things like `3+1=3` and `0+9=10`. With only 20 held-out problems this is a small sample |
| Reproducibility | the same seed gives **bit-identical** loss histories (60 losses, dropout on), weights hash and validation loss in two runs; another seed differs. In the browser, two separate palindromes runs gave the same final validation loss (0.98526072...) and the same 44 / 58 score |
| BPE | `decode(encode(s)) === s` for **5,000 random strings** (ASCII, Greek, Cyrillic, Hebrew, CJK, kana, emoji, combining marks, control characters, line separators, the empty string; no lone surrogates, which UTF-8 cannot represent) with 0 failures, plus structured strings up to 20,000 characters; merges identical across two trainings; requested sizes 260, 300, 420, 512, 800 are honoured exactly, and a text too small for the requested size stops early rather than inventing merges; compact mode reserves `<unk>` |
| Checkpoints | save then load gives bit-identical logits (float32 and float64); resuming 20 + 20 steps equals 40 straight steps bit for bit, with dropout off and on; a model of another size, a non-checkpoint and a future version are rejected; in headless Edge the IndexedDB save then load round-tripped a 1.48 MB checkpoint |
| AdamW | step 1 matches the hand-computed 0.899000002 (decay on matrices only); 8 steps with varying learning rate match an independent scalar implementation to **2.2e-16**; state save and load is exact |
| Worker vs main thread | a node `worker_threads` Worker running the same `Host` the browser worker runs: 80 training losses, 5 validation losses, the final checkpoint (byte for byte) and a greedy generation are **identical** to the main-thread path |
| Sampling | temperature, top-k, top-p, greedy and the repetition penalty equal their definitions; 60,000 draws match the top-k / temperature distribution to 0.01 and excluded tokens are never drawn |
| Heads | the scorers are exact on constructed attention matrices; a hand-wired model whose query/key weights make position i attend to i-1 is measured by the real forward pass as a previous-token head (score above 0.8); a randomly initialised model has no induction head (max score below the threshold). On trained models: the trained palindromes preset has previous-token heads in its first layer (best score 0.81), and the head table matches the diagonal bands in their attention maps |
| Speed (float32, one thread) | node: **14.7 to 27.9 steps/s** (7.5k to 14k tokens/s, 1.3 to 2.5 GFLOP/s) for the 28.5k-parameter gazette model, batch 16 x context 32, the spread being other programs running on the machine. In the browser worker the 26k-parameter palindromes model (batch 32 x 16) trained at **15 to 19 steps/s, 7.8k to 9.6k tokens/s** |
| Browser (headless Edge, real mouse and key events) | 0 console errors. Fast preset trained in the worker: validation loss falls from 2.3 (step 20) to 0.97 in 500 steps (about 55 s, bigram baseline 1.82), 16 / 20 held-out sums correct; every preset builds and trains; Generate (streaming, click-for-alternatives popover), Attention (grid, matrix hover, arcs, arrow keys), Heads, Embeddings, Monitors, checkpoint menu, `?noworker` main-thread path, light and dark themes, help overlay, keyboard shortcuts; 375 px phone layout with no horizontal scroll; 1024 px layout |

## Design notes

Dark theme: ink `#0a0d15`, panels `#121623`, indigo accent `#8c98ff` (hue 250), validation teal, baseline lines in rose and amber. Light theme:
cool paper `#eceff6` with a deeper indigo. System font stacks only. Colour does a job: the heat-map ramp runs dark to cream (light theme:
cream to deep indigo) with a gamma so faint attention is visible, token shading is the model's own probability, and class colours in the
embedding plot repeat in the legend. Motion is limited to the live LED and a progress bar; `prefers-reduced-motion` removes it.

## What was NOT verified

- **Real hardware.** All speeds are from one Windows machine (node, and headless Edge with software rendering) while other programs were
  running, so the numbers moved by a factor of two between runs. No GPU, laptop on battery, phone or tablet was measured. Plain single-thread
  JavaScript does about 1 to 2.5 GFLOP/s here, so a model much beyond a few hundred thousand parameters is slow; 1M parameters was not tried.
- **Induction heads on a trained model.** The induction score is exact on constructed attention matrices and the labeller finds a hand-wired
  previous-token head, but no trained preset developed a head that crosses the induction threshold: a 1,200-step run on the copy task (81% of
  generated lines valid) scored at most 0.09. The probe repeats random tokens without a separator, which is outside what that model saw, so
  this says the detector is unproven on real models, not that those models have no induction mechanism.
- **Head labels are heuristics.** The thresholds were chosen by hand. A label is a summary of a measurement, not evidence of a mechanism,
  and a head can fit several descriptions; the priority order (induction first) is a judgement.
- **Arithmetic generalisation.** The 80% held-out figure is 16 of 20 problems after 500 to 600 steps, one seed, operands 0 to 9 (100
  problems in all, 80 in training). A model that had only memorised the 80 training problems would be near chance on the rest, so 80% suggests
  part of the rule was learned, but 20 problems is a small sample and no other seeds were run. The two-digit preset (operands to 49) was built and
  trained for a few steps in the browser, not to completion, and not scored.
- **Other presets.** Palindromes and the fast preset were run to completion in the browser; brackets (600 steps, 50 of 57 generated lines
  balanced) was run to completion in node, and palindromes (500 steps) scored 44 of 58 valid mirror lines in the browser and 49 of 62 in node (the
  browser derives a slightly longer warm-up), each on one seed. The shipped gazette
  preset (500 steps, batch 12) was not run to the end: a longer run (800 steps, batch 16) reached validation loss 0.33 with 10 of 17 generated lines
  fitting the grammar. The recipe, chess and custom-text presets (the latter a 2,800-character generated sample unless you paste more) were only
  checked to build and train for a few seconds in the browser.
- **Gradient checks are at tiny sizes** (up to 2,736 parameters, contexts up to 6). The blocked kernels run at larger sizes in the
  training tests, where correctness shows up as learning and as KV-cache agreement, but they were not finite-difference checked at those sizes.
- **The FLOP count** is an estimate: matmul FLOPs only, a backward pass counted as twice a forward pass, causal attention counted at
  half the full square.
- **Browsers and input.** Only Chromium (Edge) was driven. Safari and Firefox, touch gestures (the harness sends mouse events), screen
  readers and forced-colours mode were not. The checkpoint download button was not clicked in a headless browser (the bytes it would write were
  produced and reloaded). IndexedDB was tested within one headless session, not across sessions, private windows or quota limits.
- **Main-thread fallback** was exercised for build, training for a few seconds, generation and pause; it is slower (about 4 steps/s on the
  custom preset) and was not run for long.
- **Long runs.** The longest browser run was 500 steps; training for tens of thousands of steps, drift, and memory growth over hours are unchecked.
  "Train more" after a finished run restarts the cosine schedule (a warm restart), which was not studied.
- **Lone surrogates** cannot be represented by byte-level BPE (UTF-8 has no encoding for them), so the 5,000-string round trip covers valid
  Unicode only.

## Post-Creation Summary

**Plan.** Core first as pure, testable modules (autodiff, model, optimiser, tokenizer, corpora, sampler, checkpoints, analysis), prove them with node
tests that compare against independent references (finite differences, a scalar AdamW, a second forward pass for the KV cache), then build the worker,
the charts and the interface around them.
**Decisions.** One fused attention op written by hand, with an unfused twin kept only for tests; a second, independent decoder for the KV cache so the
agreement test is meaningful; a message `Host` shared by the worker, the main-thread fallback and the node tests, which is what makes "identical in
worker and main thread" a checkable statement; every random stream derived from one seed and restorable from a checkpoint; shipping presets sized by
measurement (steps to a clearly good result) rather than by guess.
**Problems and fixes.** An infinite loop in the arc drawing froze the page when the canvas was still 10 px wide (a negative label stride); float32
denormals in sharp attention rows slowed training until tiny probabilities were flushed to zero; the first palindromes corpus (six letters, long lines)
trained to only 25% valid lines, so it became four letters and a shorter context; a stale KV cache after weight updates was found by reading the code and
fixed by keying decoders to the training step; the induction detector never fired on the copy task, which is reported above rather than tuned away.
**Size.** About 3,500 lines excluding this file: 2,370 JavaScript (core 1,530, interface 835), 750 test, 370 HTML and CSS.
