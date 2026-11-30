/* RESONANCE - consonance.js
 * Pure music-theory helpers, written so the same file runs in the browser (after core.js, as R.Consonance)
 * and in Node (require / import, used by tests/consonance.test.mjs). It has no DOM and no Web Audio.
 *
 * WHY IT EXISTS. Nobody can listen to this app during a build, and the owner once heard dissonance after
 * switching genre. This module makes "does it clash?" a measurable question:
 *
 *   1. chordOffsets()  builds the chord stack that is added above every melody note. Voices are chosen so that
 *                      NONE of them forms a minor 2nd / minor 9th (interval class 1), tritone (6) or major 7th
 *                      (11) with the melody note, in any octave. (Before this, a "5TH" stack on the flat-five of
 *                      the blues scale was a tritone, a "7TH" stack on a major key was a major 7th, and "SUS2"
 *                      in Phrygian was a minor 2nd.)
 *   2. analyse()       lists every clash that is left, for every step of a song, so a test can fail on it.
 *   3. trimOverlaps()  shortens a held note just before the next onset when letting it ring over the new notes
 *                      would clash (long-gate styles like Ambient and Strings overlap notes on purpose).
 *
 * THE RULE (what "clash" means here)
 *   At every sequencer step, take everything that is sounding: the melody note, its chord stack, the sub
 *   oscillator, any oscillator layer that is not a pure octave, and every earlier note whose gate has not ended.
 *   For each MELODY note (and non-octave layer) against every OTHER sounding note, look at the pitch distance
 *   modulo 12. A pair clashes when that is 1 (minor 2nd, minor 9th, ...), 11 (major 7th, ...) or 6 (tritone).
 *   Major 2nds, minor 7ths and everything else are allowed.
 *   - STRONG steps: beat 1 and beat 3 of each bar, and every "chord change". A chord change is a note onset
 *     whose pitch class differs from the previous onset AND that lasts at least one beat (a note that carries
 *     harmony, as opposed to an ornamental run of short notes).
 *   - WEAK steps: everything else. They are reported, but the exemption is only that they do not fail the
 *     test: a short note on an off-beat is treated as a passing tone. The fix code aims for zero there too.
 *   Not covered, by design: release tails after a gate ends, detune and unison spread, drums, the arpeggiator,
 *   and anything about taste. This proves interval rules, not that the music sounds good.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.R) root.R.Consonance = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /** interval classes (semitones mod 12) that count as a clash */
  const BAD_IC = { 1: 'minor 2nd / minor 9th', 6: 'tritone', 11: 'major 7th' };
  const isBad = (semis) => Object.prototype.hasOwnProperty.call(BAD_IC, ((Math.abs(semis) % 12) + 12) % 12);
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = (m) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

  /** nearest in-scale offset (ties resolve downward). iv = scale intervals. */
  function snapToScale(n, iv) {
    const oct = Math.floor(n / 12), pc = n - oct * 12;
    let best = 0, bd = 99;
    for (const s of iv.concat([12])) { const d = Math.abs(s - pc); if (d < bd) { bd = d; best = s; } }
    return oct * 12 + best;
  }

  /**
   * Semitone offsets stacked above a melody note (offset 0 is the note itself).
   * n = the note's offset from the key's root, iv = scale intervals, mode = R.CHORDS index (0 OFF, 1 5TH, 2 TRIAD,
   * 3 7TH, 4 SUS2, 5 SUS4, 6 OCT). Each voice takes the first candidate that is in the scale and safe; if none
   * is in the scale it takes the first safe one anyway; the last resort is the octave (always consonant).
   */
  function chordOffsets(n, iv, mode) {
    if (!mode) return [0];
    const rel = ((n % 12) + 12) % 12;
    const inScale = (d) => iv.indexOf((rel + d) % 12) >= 0;
    const used = [0];
    const pick = (list) => {
      let d = list.find((x) => inScale(x) && !isBad(x) && used.indexOf(x) < 0);
      if (d == null) d = list.find((x) => !isBad(x) && used.indexOf(x) < 0);
      if (d == null) d = used.indexOf(12) < 0 ? 12 : 24;
      used.push(d); return d;
    };
    switch (mode) {
      case 1: pick([7, 8]); break;
      case 2: pick([3, 4]); pick([7, 8]); break;
      case 3: pick([3, 4]); pick([7, 8]); pick([10, 9, 8]); break;
      case 4: pick([2, 3]); pick([7, 8]); break;
      case 5: pick([5, 4]); pick([7, 8]); break;
      default: return [0, 12];
    }
    return used;
  }

  /* ------------------------------------------------------------------------------------------------
   * Turning a snapshot ({ params, song: { pats } }) into a list of notes on one continuous timeline.
   * ctx = { steps, order:[pattern indices played in turn], barSteps, beatSteps,
   *         snapNote(n) -> n   (scale lock), chordOffsets(pitch) -> [offsets] }
   * ------------------------------------------------------------------------------------------------ */
  function buildNotes(snap, ctx) {
    const p = snap.params, S = ctx.steps, order = ctx.order, total = S * order.length;
    const base = 48 + p.root + 12 * p.seqOct;
    const layers = [];
    for (const n of [1, 2]) {
      const off = 12 * (p['o' + n + 'oct'] | 0) + (p['o' + n + 'semi'] | 0);
      if (p['o' + n + 'level'] > 0.001 && ((off % 12) + 12) % 12 !== 0) layers.push(off);
    }
    const at = (t) => { const k = Math.floor(t / S) % order.length, s = ((t % S) + S) % S; return snap.song.pats[order[k]].m[s]; };
    const notes = [];
    for (let t = 0; t < total; t++) {
      const m = at(t);
      if (!m[0]) continue;
      const pitch = p.lock ? ctx.snapNote(m[1]) : m[1];
      const midi = base + pitch, offs = ctx.chordOffsets(pitch);
      const voices = [{ midi, role: 'melody' }];
      for (const off of offs) if (off !== 0) voices.push({ midi: midi + off, role: 'chord' });
      for (const off of layers) voices.push({ midi: midi + off, role: 'layer' });
      if (p.subLevel > 0.001) voices.push({ midi: midi - (p.subOct ? 24 : 12), role: 'bass' });
      const ratchet = m[7] || 1, gate = Math.max(0.03, m[3]);
      let end = ratchet > 1 ? t + (ratchet - 1) / ratchet + (gate / ratchet) * 0.85 : t + gate;
      const single = offs.length === 1 && ratchet < 2, nx = at(t + 1);
      if (single && nx[0] && nx[4] && (nx[7] || 1) < 2 && total > 1) end = t + 1;     // slide: the same voice glides on, no overlap
      notes.push({ t0: t, end, pat: order[Math.floor(t / S) % order.length], step: t % S, voices, pc: ((midi % 12) + 12) % 12 });
    }
    return notes;
  }

  /** the set of steps that are "strong" in this timeline */
  function strongSteps(notes, ctx, total) {
    const strong = new Array(total).fill(false);
    for (let t = 0; t < total; t++) {
      const bp = (t % ctx.steps) % ctx.barSteps;
      if (bp === 0 || bp === 2 * ctx.beatSteps) strong[t] = true;
    }
    for (let i = 0; i < notes.length; i++) {
      const prev = notes[(i + notes.length - 1) % notes.length], nxt = notes[(i + 1) % notes.length];
      const gap = notes.length === 1 ? total : (nxt.t0 - notes[i].t0 + total) % total || total;
      if (notes.length > 1 && prev.pc !== notes[i].pc && gap >= ctx.beatSteps) strong[notes[i].t0] = true;     // chord change
    }
    return strong;
  }

  /**
   * Find every clash in a snapshot. Returns
   *   { clashes:[{ t, pattern, step, strong, kind, a, b, aNote, bNote, text }], strong, weak,
   *     melodyNotes, voices, steps }
   * where `strong` and `weak` are counts of clashing PAIR-STEPS.
   */
  function analyse(snap, ctx) {
    const total = ctx.steps * ctx.order.length;
    const notes = buildNotes(snap, ctx);
    const strongAt = strongSteps(notes, ctx, total);
    const sounding = Array.from({ length: total }, () => []);
    for (const n of notes) {
      for (let k = 0; n.t0 + k < n.end - 1e-6 && k < total; k++) sounding[(n.t0 + k) % total].push(n);
    }
    const clashes = [];
    let strong = 0, weak = 0;
    for (let t = 0; t < total; t++) {
      const list = sounding[t];
      for (let i = 0; i < list.length; i++) {
        for (const a of list[i].voices) {
          if (a.role !== 'melody' && a.role !== 'layer') continue;
          for (let j = 0; j < list.length; j++) {
            for (const b of list[j].voices) {
              if (a === b) continue;
              const bothLead = b.role === 'melody' || b.role === 'layer';
              if (bothLead && (j < i || (j === i && list[j].voices.indexOf(b) < list[i].voices.indexOf(a)))) continue;   // count a lead/lead pair once
              if (!isBad(a.midi - b.midi)) continue;
              const ic = Math.abs(a.midi - b.midi) % 12, isStrong = strongAt[t];
              if (isStrong) strong++; else weak++;
              clashes.push({
                t, pattern: list[i].pat, step: t % ctx.steps, strong: isStrong, kind: BAD_IC[ic],
                a: a.midi, b: b.midi, aRole: a.role, bRole: b.role, aNote: list[i], bNote: list[j],
                text: 'pattern ' + 'ABCD'[list[i].pat] + ' step ' + ((t % ctx.steps) + 1) + (isStrong ? ' (strong)' : ' (weak)') + ': ' +
                  noteName(a.midi) + ' ' + a.role + ' vs ' + noteName(b.midi) + ' ' + b.role + ' = ' + BAD_IC[ic],
              });
            }
          }
        }
      }
    }
    return { clashes, strong, weak, melodyNotes: notes.length, voices: notes.reduce((s, n) => s + n.voices.length, 0), steps: total };
  }

  /**
   * Shorten held notes so they stop just before an onset they would clash with. Edits snap.song.pats[..].m[..][3]
   * (the gate, in steps) in place and returns how many gates it changed. Clashes between two notes that START on the
   * same step cannot be fixed by timing, so they are left for chordOffsets() to prevent.
   */
  function trimOverlaps(snap, ctx) {
    let changed = 0;
    for (let round = 0; round < 24; round++) {
      const res = analyse(snap, ctx);
      let did = false;
      for (const c of res.clashes) {
        // distance from each note's start to this step, wrapping round the end of the chain
        const dist = (n) => (c.t - n.t0 + res.steps) % res.steps;
        const pair = [c.aNote, c.bNote];
        const held = pair.filter((n) => dist(n) > 0 && n.end - n.t0 > dist(n) + 1e-6);
        const fresh = pair.some((n) => dist(n) === 0);
        if (!fresh || !held.length) continue;
        for (const n of held) {
          const m = snap.song.pats[n.pat].m[n.step];
          const g = Math.round(Math.max(0.3, dist(n) - 0.1) * 100) / 100;
          if (g < m[3]) { m[3] = g; did = true; changed++; }
        }
      }
      if (!did) break;
    }
    return changed;
  }

  return { BAD_IC, isBad, noteName, snapToScale, chordOffsets, buildNotes, analyse, trimOverlaps };
});
