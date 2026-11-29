# PARLOR

**Six games in one room: chess against a from-scratch engine, checkers, blackjack, Texas hold'em, Klondike solitaire and a Hold & Spin slot machine. Every card, piece, reel symbol and sound is drawn or synthesized in code. No images, no audio files, no libraries, no network.**

![Parlor lobby](screenshots/hero.png)

## Purpose

Parlor is the fourth-round showcase and a proof of concept for a standalone game-room product. It shows what one folder of plain HTML, CSS and JavaScript can carry when each game has a *real* engine behind it rather than a mock-up: a chess engine verified against published move-count tables, a checkers engine, a basic-strategy blackjack table whose simulated house edge matches the textbook, a hold'em engine with side pots and computer opponents, solitaire with scoring and undo, and a slot machine whose payout maths was tuned by simulating millions of spins.

**Everything uses play credits only.** There is no real money, no purchase, no prize and no way to add any. See [the slot machine and the rules of the road](#the-slot-machine-lantern-link) below.

## The six games

| Game | What is in it |
|---|---|
| **Chess** | 0x88 move generator and a search engine (alpha-beta, transposition table, quiescence, null-move, late-move reductions) that runs in a Web Worker. Seven levels, evaluation bar and graph, opening names, hint arrows, review mode (click any move or use the arrow keys), drag or click to move, promotion chooser, castling and en passant, 3D tilt, engine-versus-engine, PGN and FEN export, ten mate puzzles found and verified by the engine itself. |
| **Checkers** | American checkers: compulsory captures, multi-jumps completed step by step, crowning, draw rules, six engine levels, hints, undo, animated jumps. |
| **Blackjack** | Six decks, dealer stands on all 17s, blackjack 3:2, double, split up to four hands, insurance, animated dealing, chip betting, session statistics and a hint button that shows the basic-strategy play. |
| **Poker** | No-limit Texas hold'em freeze-out against three computer opponents with different styles (tight, sharp, wild). Side pots, rising blinds, hand log, an optional odds helper (live win chance), keyboard shortcuts. |
| **Solitaire** | Klondike, draw one or draw three, standard scoring, drag and drop, click-to-move, double-click auto-move, 300-step undo, hints, auto-complete, numbered deals you can replay, the game saves itself, and the classic bouncing-card victory cascade. |
| **Slots** | *Lantern Link: Joy & Fortune*, an original 5x3, 243-ways slot with **Hold & Spin**, **Free Games** with doubled wilds and retriggers, four **progressive jackpots** and random mystery jackpots. Details below. |

Blackjack and Slots share one play-credit bank (10,000 to start, reset any time from the credit chip). Poker uses its own tournament chips.

## Sound

Every sound is synthesized live with the Web Audio API: wood and felt for chess and checkers, paper and chips for the card games, bells, gongs and coin showers for the slot, a looping drone during Hold & Spin and a rising tension riser when a feature is close. One mixer (compressor, make-up gain, brick-wall limiter) sits under everything; volume and mute are remembered. **45 distinct sounds** are measured, not just assumed: `tests/sfx-scenario.mjs` renders each one offline and fails if it is silent, clips, contains NaN, or never fades. **Nobody has listened to these on speakers.** The levels are verified; whether they are pleasant is a matter of taste.

## The slot machine: Lantern Link

![Lantern Link](screenshots/slots.png)

A 5-reel, 3-row, 243-ways game (symbols pay left to right from reel 1).

- **Hold & Spin.** Six or more glowing orbs anywhere lock in place. You get three respins on the empty positions; every new orb locks and resets the respins to three. Orbs carry a multiple of your bet or a **MINI / MINOR / MAJOR** jackpot. Fill all fifteen positions to win the **GRAND** jackpot.
- **Free Games.** Three to five Bonus symbols award six free spins; three or more Bonus during the feature add six more. Wins that include a Wild are doubled.
- **Progressive jackpots.** Four meters (shown as multiples of your bet, so they scale with the stake) grow a little on every spin. MAJOR and GRAND can also drop at random after a spin ("mystery jackpot").
- Reels slow down with a glowing frame and a rising tone when a feature is one reel away.

![Hold & Spin](screenshots/slots-hold-and-spin.png) ![Free Games](screenshots/slots-free-games.png)
![Mega win](screenshots/slots-mega-win.png) ![Grand jackpot](screenshots/slots-grand-jackpot.png)

**The honest numbers.** `tools/slots-sim.mjs` plays millions of rounds. For the shipped settings: return to player about **91 to 92 percent** (about 93 to 94 percent counting the growth of the progressive meters), about **31 percent** of spins win something, Free Games arrive about once in **119** spins, Hold & Spin about once in **160**, the GRAND fills about once in **40,000** rounds. A round is decided completely *before* it is animated, exactly as on a real machine. The randomness comes from the browser's cryptographic generator. The shipped Paytable button states these numbers too. Real slot machines are built so that the house wins over time; this one is for play credits.

**Names and trademarks.** The mechanics (hold-and-spin orbs, free games, progressive meters) are common to the whole "link" family of machines. The title, symbols, artwork, numbers and sounds are original; no commercial game's name, art or audio is used. "Dragon Link" and "Happy and Prosperous" are trademarks of their owner and appear nowhere in the product. **If this proof of concept ever became a real standalone product, it would need legal and regulatory review** (gambling regulation in each market, certified RNG and maths, responsible-gaming tools, age verification) that this showcase deliberately does not attempt.

## Controls

| Where | Keys and gestures |
|---|---|
| Everywhere | The speaker button mutes; the slider sets volume |
| Chess | Click or drag a piece; `Left` / `Right` step through the game, `End` returns to live |
| Poker | `F` fold, `C` call or check, `Enter` confirm the highlighted button |
| Solitaire | Drag, or click a card then its destination; double-click auto-moves; `Ctrl+Z` undo; `H` hint; `N` new game |
| Slots | `Space` spins; Auto, Turbo, Info buttons |

## How it works

```
index.html            lobby, router, shared bank and sound controls
js/app.js             game registry, hash router (#chess ...), play-credit bank, toasts
js/sfx.js             every sound, synthesized (tones, filtered noise, bells, reverb send, limiter)
js/cards.js           decks, seeded shuffles, hand-drawn SVG playing cards
js/chess-engine.js    move generation, search, evaluation: one self-contained function
js/chess.js           the chess table; the engine runs in a Web Worker built from its own source text
js/checkers-core.js   rules + minimax;  js/checkers.js  the table
js/blackjack-core.js  hand maths, settlement, basic-strategy chart;  js/blackjack.js  the table
js/poker-core.js      7-card evaluator, equity, betting engine with side pots, AI;  js/poker.js  the table
js/solitaire-core.js  Klondike rules, scoring, hints;  js/solitaire.js  the table and the cascade
js/slots-core.js      the maths (weights, pays, features);  js/slots-art.js  vector symbols;  js/slots.js  the machine
tests/                node tests for every engine, plus a browser scenario that measures all the audio
tools/                slots-sim.mjs (return to player), harvest-puzzles.mjs (chess puzzle generator)
```

Each game is split into a **pure core** (no DOM, runs under node, fully unit-tested) and a **table** that animates it, so the rules can be trusted independently of the graphics. Classic `<script>` tags and one `Parlor` global keep it working from a double-clicked `index.html`.

## What was verified (and how)

| Area | Evidence |
|---|---|
| Chess rules | Perft node counts match the published tables for six standard positions (start position to depth 5 = 4,865,609; the "Kiwipete" position to depth 4 = 4,085,603), plus SAN notation, mate, stalemate, repetition, fifty-move and insufficient-material tests. About 600 thousand nodes per second in node. |
| Chess search | Solves back-rank, scholar's, fool's and a mate-in-2 puzzle; takes a free queen; the ten bundled puzzles were generated by self-play and each has a unique forced mate checked by the engine. |
| Checkers | Perft 7, 49, 302, 1,469, 7,361, 36,768 (the published counts), forced-capture, multi-jump and crowning rules, a 185-ply engine self-play game. |
| Blackjack | Hand values, settlement, the strategy chart, and a 600,000-round simulation giving a **0.45 percent house edge** (textbook for these rules: about 0.4 to 0.6). |
| Poker | Category frequencies over 400,000 seven-card deals match the published odds to two decimals; aces against a random hand 85.9 percent; chips are conserved across 1,092 simulated tournament hands (side pots, all-ins, ties); heads-up and blind rules. |
| Solitaire | Deal integrity, move legality, scoring, and 300 hint-driven games that never reach an illegal state (the greedy hint bot wins 6 percent of deals, in line with simple strategies). |
| Slots | Ways maths, wild doubling, the three features, determinism, and a 3-million-round return-to-player regression (11 tests). |
| Interfaces | Each game was driven in headless Edge with real mouse events (click, drag, double-click) and screenshotted at desktop and phone width: 0 console errors, no sideways scrolling. Credit accounting was checked to the credit over played blackjack rounds and forced slot features. |
| Sound | 45 of 45 sounds measured offline: audible, finite, below 0 dBFS, fade out. |

## What was NOT verified

- **Nobody has listened** to any sound; only measured levels were checked.
- Chess strength was not rated against other engines or humans. The levels are depth and time limits; "Maximum" thinks for about five seconds.
- Touch input on a real phone, Safari, and Firefox were not tested (the layouts were checked with an emulated phone viewport).
- The Web Worker for chess is built from a Blob; on a locked-down browser policy it falls back to running the search on the main thread (the page then freezes briefly while the engine thinks).
- Poker computer opponents are heuristic (Monte-Carlo equity plus style); they are not tuned to be exploit-proof.
- No accessibility audit beyond labels and focus states; the slot machine is not screen-reader friendly.

## Run it

Double-click `index.html`, or `node tools/serve.mjs` from the repository root and open `/parlor/`. Tests: `npm test` (runs every app's page check and unit tests), or individually `node parlor/tests/chess.test.mjs` (add `--full` for the 4.8-million-node perft), `checkers`, `blackjack`, `poker`, `solitaire`, `slots`. The audio check: `node tools/browse.mjs parlor/index.html --script=parlor/tests/sfx-scenario.mjs`.

## Post-creation summary

Built in a single session on Claude Sonnet 5.5 from a plan written by Claude Opus 5.5. Order of work: a shared sound engine and card artwork, the shell and lobby, then each game as *core, tests, table, browser check*: chess (engine, perft, puzzle harvester), checkers, blackjack, poker, solitaire, and finally the slot (maths, simulator, tuning, tests, machine). Things that went wrong and were fixed along the way: the blackjack action buttons were drawn before the "waiting for input" flag was set (found by driving the real buttons); a CSS class name (`.top`) on the poker seats collided with the site header's style; the first slot maths had 53 percent of its return in jackpots and was re-tuned with the simulator; the audio mix was too quiet and two sounds were near-silent until the offline measurement caught it; a card-size variable declared on the card itself overrode the sizes set by each table. About 3,100 lines (225 KB of JavaScript: the lines are long) in 35 files.
