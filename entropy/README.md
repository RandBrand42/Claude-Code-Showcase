# Entropy

### A compression-and-cryptography laboratory where every algorithm is written from scratch and you can watch the bits.

![Entropy's Squeeze tab: thirteen codecs on the same input, each against the order-0 and order-2 entropy bounds and the browser's own deflate](screenshots/hero.png)

## Purpose

Entropy implements DEFLATE (compressor and a streaming decoder), arithmetic coding, rANS, a bzip-style Burrows-Wheeler pipeline, LZW, an LZ4-style
coder, CRC-32 and Adler-32, the SHA-2 and SHA-3 families, BLAKE2b, MD5, HMAC, HKDF, PBKDF2, AES (ECB, CBC, CTR, GCM), ChaCha20-Poly1305, X25519 and
Ed25519, all in plain JavaScript with **zero dependencies, no build step and no network**, and then makes them visible: bits labelled by meaning,
round-by-round state, avalanche heat maps, an encrypted penguin, a tampered ciphertext that gets refused.

It is for anyone who wants to see what is inside `gzip` or `https`: why a Huffman code is prefix-free, what a `(length, distance)` pair looks like in the
bit stream, why ECB leaks, why GCM refuses a flipped bit. The test suite is the other half of the point: every primitive is compared with Node's `zlib` and
`crypto` on thousands of random inputs (about 236,000 checks, see Verification). All data is generated mock data; every key shown is a throwaway
demo key from `crypto.getRandomValues`.

> **The cryptography is educational.** It is not constant-time, it branches on secrets, and it has had no side-channel review. Use WebCrypto for anything real.

## Feature tour

**1 Squeeze.** Paste text or load a generated sample (prose, repeats, noise, a bitmap, JSON, logs) and run thirteen codecs. Every row shows size, ratio,
bits per byte and timings, and a bar against the input size with marks for the **order-0 and order-2 Shannon bounds** and for the **browser's
`CompressionStream('deflate')`**, which runs alongside as the native reference. Below that, two animations on a study text of your choice: an **LZ77
sliding window** (literals and `(length, distance)` arcs; set the window from 8 to 64 bytes and watch matches fall out of reach) and a **Huffman tree
builder** (merge the two lightest nodes, then read 0 and 1 off the branches; pick a maximum code length and package-merge shows what the limit costs).
One click opens the DEFLATE stream you just made in the Bit explorer.

![Light theme](screenshots/light.png)

**2 Bit explorer.** Decodes a DEFLATE, zlib or gzip stream with our streaming INFLATE and attributes **every bit to exactly one field**: container header,
BFINAL, BTYPE, HLIT/HDIST/HCLEN, code-length codes, the code lengths, each literal, length and distance symbol with its extra bits, end of block, stored
LEN/NLEN and bytes, padding, checksum trailer. Bits are drawn in stream order on a canvas; hovering a bit, a row of the field list or a decoded character
links all three, with an inspector showing the raw bits, the Huffman codeword and the bytes produced. Sources: a fixed block, a dynamic block, a stored block,
a stream mixing all three, your text compressed here, your text compressed by the browser, or pasted hex.

![Bit explorer on a stream mixing stored, fixed and dynamic blocks, hovering a match length](screenshots/bits.png)

**3 Ciphers.** SHA-256 round by round (padded block, the 64-word schedule, the eight registers, every intermediate of the round); AES as a 4 x 4 state matrix
stepping SubBytes, ShiftRows, MixColumns and AddRoundKey with the round key beside it (128, 192 or 256-bit keys); an **avalanche heat map** (flip each input
bit, see which output bits change: SHA-256 gives 49.8 %; CRC-32 also flips half the bits but is flagged **linear**, because the same flip changes the output identically for any message, which a hash must never do; a byte sum barely diffuses at all); **ECB vs CBC vs CTR vs GCM on a
generated penguin bitmap**; and a **GCM tamper demo** next to unauthenticated CTR.

![SHA-256 at round 22 and AES after MixColumns](screenshots/ciphers.png)

![The avalanche heat map for SHA-256: every row is one flipped input bit, every column one output bit](screenshots/avalanche.png)

![The penguin under four modes, and the tamper demo](screenshots/modes.png)

**4 Keys.** An X25519 handshake between two simulated parties, step by step: key pairs, public keys on the wire, shared secrets (equal on both sides),
HKDF-SHA256 session key, then a ChaCha20-Poly1305 message. Attack options: Mallory swaps both public keys (each side gets a different secret, and she can read
the message) and a low-order point (the secret is all zeros and Alice aborts). Beside it, Ed25519 sign and verify with buttons that flip a bit in the message, in
R or in S, swap the public key, or add the group order L to S: each is rejected.

![The X25519 handshake and Ed25519 signatures](screenshots/keys.png)

**5 Race.** Our JavaScript against `crypto.subtle` and `CompressionStream` on the same data: SHA-1/256/512, AES-CBC and GCM, DEFLATE and INFLATE head to
head, then every primitive without a native counterpart (CRC-32, MD5, SHA-3, BLAKE2b, ChaCha20-Poly1305, LZ4, LZW, rANS, arithmetic, BWT) and the public-key
operations per second.

![Race](screenshots/race.png)

**Phone layout.** Under 860 px the tab bar scrolls, panels stack, the results table becomes one card per codec and the bit grid reflows to fewer bytes per row.

![Phone layout at 375 px](screenshots/mobile.png)

## Run it

Double-click `index.html`, or serve the repo root (`npm run serve`) and open `/entropy/`. Everything runs on the main thread: a 256 KiB input takes about a
second to push through all thirteen codecs. Tests: `node entropy/tests/inflate.test.mjs` (and the other `*.test.mjs`), or `npm test -- entropy` from the
repo root. `node entropy/tests/bench.mjs` prints the throughput table below. `entropy/tests/ui.scenario.mjs` drives every tab with real input events and writes
these screenshots through `tools/browse.mjs`.

## Controls

| Action | Keys / gesture |
|---|---|
| Switch tab | `1` Squeeze, `2` Bit explorer, `3` Ciphers, `4` Keys, `5` Race (or the tab bar, arrow keys on it) |
| Theme, help | `D`, `?` |
| Animations | Play / Pause, step, reset, scrub; each has a speed menu |
| Bit explorer | hover a bit, a list row or an output character; click to pin; `Left` / `Right` step through fields while the grid has focus |

## How it works

| File | Role |
|---|---|
| `js/util.js`, `js/checksum.js` | Byte and hex helpers, secure random (only `crypto.getRandomValues`), CRC-32 (slicing-by-8), Adler-32 |
| `js/huffman.js` | Package-merge length-limited codes, plain Huffman as a reference, canonical codes, the merge sequence for the animation |
| `js/lz77.js` | Hash-chain match finder with zlib's nine effort levels, lazy matching, `rle` and `huffman` strategies, a brute-force teaching matcher |
| `js/deflate.js` | Block splitting by cost, stored / fixed / dynamic block choice, dynamic header with RLE'd code lengths, zlib and gzip containers |
| `js/inflate.js` | Streaming INFLATE (atomic symbol decoding with rollback), strict validation, output cap, optional sink, **bit-exact annotation trace** |
| `js/arith.js` | Binary range coder, adaptive order-0 model, order-2 context mixing (integer logistic mixer), rANS |
| `js/bwt.js`, `js/lzcodecs.js` | BWT by prefix doubling, MTF, zero-run RLE with RUNA/RUNB, LZW, LZ4 block format |
| `js/entropy.js`, `js/codecs.js` | Shannon entropy order 0 / 1 / 2, one registry over all thirteen codecs |
| `js/hash.js` | MD5, SHA-1, SHA-224/256/384/512, SHA3 and Keccak, BLAKE2b, HMAC, HKDF, PBKDF2, SHA-256 round trace |
| `js/aes.js`, `js/chacha.js`, `js/curves.js` | AES (T-table and byte-level), ECB / CBC / CTR / GCM, ChaCha20, Poly1305, X25519, Ed25519 |
| `js/samples.js` | Seeded mock data: prose, JSON, logs, noise, a penguin bitmap |
| `js/ui.js`, `js/app.js`, `js/tab-*.js`, `css/` | DOM helpers, player, theme, router, the five tabs |

Every core module is a UMD file (`window.En.*` in the browser, `require` in node), so the tests run the same code the page does.

**DEFLATE compressor.** The match finder is zlib's: three-byte hash chains over a 32 KiB window (distance limit 32,506 as in zlib), the same table of
`good`, `lazy`, `nice` and `chain` values per level, greedy matching for levels 1 to 3 and lazy matching above, and the "length-3 match farther than
4 KiB is not worth it" rule. Block boundaries are *not* zlib's fixed symbol-count flush: the token stream is cut into 1,024-token segments and neighbours
are merged whenever one block costs no more bits than two, using exact costs. Per block the cheapest of stored, fixed and dynamic is written. Dynamic
codes come from package-merge (optimal under the 15-bit limit, and 7 bits for the code-length alphabet), and the HLIT/HDIST/code-length sequence is run-length
coded across the literal/distance boundary. Code sets with fewer than two used symbols are padded to two, because some decoders reject one-symbol trees.

**INFLATE.** Decoding is table driven (entry = code length and symbol, indexed by the next bits). Every unit (a block header including the whole
dynamic table, one symbol with its extra bits, a container header) is decoded atomically: if its last bit has not arrived yet the position rolls back and
the decoder waits for more input, so any chunking, down to one byte, gives the same output. The decoder is strict like zlib: over-subscribed and incomplete
codes (except a single code of length 1), reserved block types, bad stored lengths, distances beyond the output, checksum and size mismatches all raise a
clean `InflateError`. `maxOutput` stops decompression bombs. With `trace` on, each decoded field is recorded with its bit range and the output bytes it produced.

**Arithmetic coding.** A carry-less binary range coder (32-bit interval, 12-bit probabilities) driven by adaptive counters whose learning rate is
`1/(n+1.6)`. The order-2 model mixes order-0, order-1 and hashed order-2 predictions with a logistic mixer chosen by the partial byte; everything is
integer arithmetic so encoder and decoder agree on every engine. **rANS** is static order-0 with 14-bit frequencies and byte-wise renormalisation.

**Burrows-Wheeler.** Rotations are sorted by prefix doubling with counting sorts (O(n log n), cyclic so no sentinel), the last column goes through
move-to-front, zero runs become RUNA/RUNB (bijective base 2), and an adaptive binary-tree coder with four contexts codes the 258-symbol alphabet. Blocks are 256 KiB.

**AES.** The S-box and tables are computed, not typed in. GCM multiplies with a per-key table of 16 x 256 entries (one lookup per byte of the hash input).
Poly1305 uses ten 13-bit limbs in doubles and a BigInt for the final reduction. X25519 is the RFC 7748 ladder and Ed25519 uses extended coordinates over BigInt.

## Mock data

There is no external data. Prose, JSON and log samples come from a seeded generator (`js/samples.js`), noise is a seeded PRNG (not secure random), and the
bitmap is a penguin drawn from ellipses. The ratio table below uses text files of this repository plus two generated 200 KB documents.

## Verification

All of it was actually run (`npm test -- entropy`: 10 test files, about 236,000 checks, about 70 s; the page opens in headless Edge with 0 console errors).
Node's `zlib` and `crypto` are the oracle.

| Requirement | Result |
|---|---|
| INFLATE vs zlib | **5,000 streams** (random bytes, prose, runs, JSON records, repeats with mutations, tiny alphabets, sparse, counters; 0 to 250 KB) compressed by node at **every level 0-9, every strategy (default, filtered, Huffman-only, RLE, fixed), raw / zlib / gzip, random windowBits 9-15 and memLevel 1-9**: all 150 combinations seen, byte-exact; 1,000 of them re-decoded in chunks of 1 to 4,096 bytes; 290 annotated |
| DEFLATE vs zlib | **5,000 inputs** at every level and strategy (default, RLE, Huffman-only, fixed), raw / zlib / gzip, plus forced block types and tiny forced blocks: node's `inflateRaw`/`inflate`/`gunzip` reproduce every one (and our own INFLATE on every fourth); 260 adversarial inputs (empty, 1 byte, all-same, all 256 values, noise, a single 1 in 300 KB of zeros) at all ten levels |
| Compression ratio | see the table below: **level 6 and 9 within -0.05 % and -0.14 % of zlib** (geometric mean over nine files), level 1 **+2.3 %** |
| CRC-32, Adler-32 | 2,000 random buffers, incremental and one-shot: CRC-32 equals `zlib.crc32`; Adler-32 equals the definition and the trailer of 200 zlib streams |
| Hashes | MD5, SHA-1, SHA-224/256/384/512, SHA3-224/256/384/512, BLAKE2b-512 vs `crypto.createHash`: lengths 0-300 explicitly plus 2,000 random messages each (25,311 messages), incremental updates in random pieces, the **million-'a' vectors**, published vectors, Keccak-256 and BLAKE2b-256 vectors |
| HMAC, HKDF, PBKDF2 | 1,050 HMACs (7 hashes, keys 0-300 bytes), 360 HKDF derivations vs `hkdfSync`, 120 PBKDF2 vs `pbkdf2Sync`, plus the RFC 4231, 5869 and 6070 vectors |
| AES, ChaCha20-Poly1305 | AES-128/192/256 x ECB, CBC, CTR (including counter carry), GCM (IV lengths 1 to 60) and ChaCha20-Poly1305 on random keys, nonces and AAD: our output equals node's, **our open of node's output and node's open of ours** (8,920 operations); one-bit flips in ciphertext, tag, AAD and IV are rejected by both; FIPS-197 and RFC 8439 vectors |
| X25519, Ed25519 | RFC 7748 vectors including the 1,000-iteration chain, RFC 8032 tests 1-3; 300 random X25519 agreements and 120 random Ed25519 keys against node (**byte-identical signatures**, verified in both directions); tampered message, signature, key, `S + L` and wrong lengths rejected |
| Codec round trips | all **13 codecs x 1,000 random inputs** (8 kinds, to 100 KB) and 28 adversarial inputs each (empty, 1 byte, all-same, all 256 values, noise, 1 MiB runs): identical bytes (13,364 round trips) |
| Brute force | BWT last column equals a naive sort of all rotations for **every binary string to length 13, every ternary string to 7** and 2,000 random strings; rANS, both arithmetic coders, BWT, LZW and LZ4 round-trip **all 8,191 binary strings to length 12 and all 3,279 ternary to 7**; the range coder's output is within 5.6 bytes of the ideal length on 300 random streams, rANS within 6 bytes of `sum(-log2 f/M)` and within 0.33 % of Shannon order 0 |
| Huffman | on 4,000 random histograms: Kraft equality, length limit, zero-frequency symbols unused, cost never below the unlimited optimum and **equal to it whenever the limit does not bind** (1,874 cases); package-merge equals **exhaustive search over all complete codes** for 564 small alphabets; a skewed 286-symbol histogram needs 47 bits unlimited and costs +0.012 % at 15 |
| Bit explorer coverage | 290 node-made and 15 self-made streams: events tile every bit **exactly once** (no gap, no overlap, checked from bit 0 to the last), including gzip header fields, stored blocks and padding; output ranges of literal, match and stored events tile every decoded byte; truncated streams annotate up to the break |
| Corrupt-stream fuzz | **5,000 mutated streams** (bit flips, truncation, insertion, deletion, splices, random garbage): never a hang (slowest 5 ms) or a foreign exception; whenever both decoders succeed the output is identical (580 cases) and **we accept or reject exactly when zlib does** (4,420 rejected by both, 0 disagreements); a 64 MiB zero bomb (65,232 bytes, 1,029x) stops at the 1 MiB cap; 2,400 corrupted streams for the other six decoders end in clean errors or garbage within the declared size |
| Browser (headless Edge, real mouse and key events) | 0 console errors over every tab; every sample, every bit-explorer source, hover / click / arrow keys, the Huffman limit menu, all attacks and tampers on Keys, a full Race at 256 KiB and 4 MiB, theme toggle, help overlay, 375 px layout with no horizontal overflow |

### Ratio against zlib

Size of the zlib-wrapped output, ours / node's, on text:

| File | Bytes | Level 1 | Level 6 | Level 9 |
|---|---|---|---|---|
| kernel/README.md | 11,385 | +2.7 % | +0.5 % | +0.5 % |
| cartograph/README.md | 15,432 | +3.3 % | +0.5 % | +0.5 % |
| kernel/js/compiler.js | 32,036 | +0.8 % | -1.2 % | -1.3 % |
| cartograph/js/citygen.js | 32,850 | +0.5 % | -0.8 % | -0.8 % |
| tools/browse.mjs | 10,778 | +2.1 % | -0.1 % | -0.1 % |
| tools/smoke.mjs | 2,973 | +0.6 % | +0.1 % | +0.1 % |
| assets/showcase-nav.js | 4,171 | +0.8 % | +0.3 % | +0.3 % |
| generated prose | 200,000 | +2.1 % | -0.2 % | -0.7 % |
| generated JSON | 200,000 | +7.9 % | +0.5 % | +0.2 % |
| **geometric mean** | | **+2.3 %** | **-0.05 %** | **-0.14 %** |

The gap is largest at level 1. Node's zlib is Chromium's fork, which hashes four bytes with SIMD instructions at the fast levels and so finds different
(here, better) matches than zlib's classic three-byte hash that this code follows; on very regular JSON that is worth 8 %. At levels 6 and 9 the
cost-driven block splitting more than pays for the occasional weaker match.

### Measured speed

Node 22 on one machine (laptop-class CPU, other work running), 4.2 MB of generated prose (256 KiB for the slowest codecs), best of repeated runs; numbers
move by about 30 % between runs. Node's own native implementation in brackets for scale.

| Primitive | MB/s | | Primitive | MB/s |
|---|---|---|---|---|
| CRC-32 | 880 (3,885) | | DEFLATE level 1 compress | 42 (130) |
| Adler-32 | 926 | | DEFLATE level 6 compress | 5.6 (19.7) |
| MD5 | 290 (728) | | DEFLATE level 9 compress | 4.2 (10.9) |
| SHA-1 | 183 (2,291) | | INFLATE | 88 (302) |
| SHA-256 | 156 (2,168) | | INFLATE, fed 1 KiB at a time | 133 |
| SHA-512 | 79 (1,001) | | LZ4-style compress / decompress | 175 / 72 |
| SHA3-256 | 26 (686) | | LZW compress / decompress | 79 / 141 |
| BLAKE2b-512 | 58 (1,141) | | rANS compress / decompress | 64 / 153 |
| AES-128-ECB | 175 (2,613) | | Arithmetic order-0 compress / decompress | 11 / 10 |
| AES-256-CBC | 127 (1,082) | | Arithmetic order-2 mixing | 3.8 / 2.9 |
| AES-256-CTR | 116 (2,190) | | BWT pipeline compress / decompress | 6.2 / 11 |
| AES-256-GCM | 90 (2,103) | | X25519 | 570 ops/s |
| ChaCha20-Poly1305 | 47 (1,503) | | Ed25519 sign / verify | 147 / 126 ops/s |

In the browser the Race tab shows the same shape against WebCrypto (SHA-256 about 12x, AES-GCM about 40x slower than native) and against
`CompressionStream` (DEFLATE level 6 about 3x slower; our INFLATE is only about 1.4x slower than `DecompressionStream`).

Size results on the 48 KB prose sample (Squeeze tab): DEFLATE 6 gives 33.1 % of the input, the order-0 bound is 53.5 %, rANS 53.7 %, adaptive arithmetic
order-0 53.7 %, order-2 mixing **28.4 %**, BWT pipeline **24.2 %**, LZ4-style 55.2 %. Browser deflate: 33.4 %.

## Design notes

Warm graphite and one gold accent (`#f5c542`, a deeper `#c88a00` in the light theme), monospace for every bit, hash and key, system font stacks only. Bits in the
explorer use one colour per field kind (block header pink, tables violet, code-length codes blue, code lengths teal, literals gold, lengths green, distances orange,
end of block red); the extra bits of a length, distance or repeat count are the same colour a little paler. The cryptography tabs carry a persistent
banner. Animation has a job (the window slides, the tree grows, registers that changed light up) and `prefers-reduced-motion` removes CSS motion.

## What was NOT verified

- **Constant-time behaviour and side channels.** None, by design. T-table AES, BigInt field arithmetic and early-exit parsing all leak through timing. The `ctEq`
  helper compares every byte but JavaScript promises no timing guarantees.
- **Keyed BLAKE2b** is implemented (`new Blake2b(len, key)`) but node offers no oracle for it and no published vector is embedded; the unkeyed 512-bit
  output is checked against node and the 256-bit output against a published vector. **SHAKE** is not implemented. ChaCha20 with a block counter that wraps
  past 2^32 is not tested (OpenSSL carries into the nonce there; RFC 8439 forbids it).
- **Other browsers.** Only headless Edge (Chromium) was driven. `CompressionStream` / `DecompressionStream` / `crypto.subtle` are feature-detected (the rows say
  "n/a" without them) but Firefox and Safari were not run, and `crypto.subtle` needs a secure context (localhost, https or file).
- **Touch.** The bit grid is driven by mouse move and click; tap-to-pin uses the same click handler but real touch input was not exercised (the phone layout was
  checked with device emulation and mouse events). Screen readers were not tried: controls have labels and roles, the canvas has a summary label and arrow-key
  stepping, but the bit grid itself is visual.
- **Main thread.** Everything runs on the UI thread. A 256 KiB input blocks it for about a second while the thirteen codecs run (the table fills row by row so
  the page stays alive between codecs, but not during one); there is no worker.
- **Memory limits.** INFLATE caps output (default 256 MiB, adjustable) and has a sink mode, but without a sink the whole output is kept. The other five
  decoders allocate their declared output size up front (capped at 256 MiB by default, `maxOut` lowers it), so a hostile five-byte header can still ask for a lot
  of memory; the fuzz test passes a 4 MiB cap.
- **Compression ratio at level 1** is up to 8 % behind Chromium's zlib on very regular data (see above); the 5 % target is met at levels 6 and 9 on text, not at level 1.
- **The carry-less range coder** can lose a few bytes when its interval straddles a byte boundary (5.6 bytes worst case in the test); a coder with carry
  propagation would not. The order-2 model hashes contexts into a table with no collision detection.
- **Race numbers** are one machine, one browser, single runs of at least 80 ms each: treat the ratios as shape, not as a benchmark.
- **Cofactorless Ed25519 verification** matches node and RFC 8032's first equation; batch verification and ZIP-215 rules were not implemented or tested.

## Post-Creation Summary

**Plan.** Core first as pure, testable UMD modules (checksums, Huffman, LZ77, DEFLATE, INFLATE with a trace, entropy coders, hashes, ciphers, curves), prove each against node
with large randomised tests, then build the five tabs on top, reading every screenshot critically.
**Decisions.** The INFLATE trace is part of the real decoder (one code path, one source of truth), so the Bit explorer cannot drift from what the decoder does. Package-merge instead of
heap-with-limiting gives provably optimal limited codes, which the tests check against exhaustive search. Constants (SHA-2 round constants, Keccak, AES S-box, MD5 sines)
are computed rather than typed in, so a typo cannot hide. Block splitting by exact cost rather than zlib's fixed flush is why levels 6 and 9 come out slightly smaller than zlib.
**Problems and fixes.** The fixed distance table needs 32 five-bit codes (30 and 31 invalid) or strict "incomplete code" checks reject zlib's own fixed blocks; an
over-eager trailing-byte count doubled itself between `write` and `end`; BigInt-free Poly1305 needed 13-bit limbs to stay inside 53 bits; the timing loop in Race first
measured the 0.1 ms timer resolution of `performance.now` on native calls (fixed by timing batches); `replaceChildren(null)` writes the word "null".
**Size.** About 3,000 lines of JavaScript (core 2,000, UI 900), 780 lines of tests, 450 of HTML and CSS.
