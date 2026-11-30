/**
 * notes.js - note / cents math, temperaments, instrument tunings and scales. UMD (window.TunerNotes / require).
 *
 * Conventions: MIDI 69 = A4. A frequency is "sounding" pitch; transposition only changes the displayed note name
 * (written pitch = sounding + transpose semitones, e.g. +2 for a B-flat clarinet). Cents are always measured against the
 * temperament's target for the nearest note. Non-equal temperaments are tables of cent offsets per scale degree relative
 * to a tonic (the "key"), re-anchored so that A4 keeps exactly the reference frequency you set.
 */
(function (root, make) {
  var api = make();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.TunerNotes = api;
})(typeof self !== 'undefined' ? self : this, function make() {
  'use strict';
  var SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  var FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
  var A4_MIN = 415, A4_MAX = 466;

  function freqToMidi(f, a4) { return 69 + 12 * Math.log(f / (a4 || 440)) / Math.LN2; }
  function midiToFreq(m, a4) { return (a4 || 440) * Math.pow(2, (m - 69) / 12); }
  function centsBetween(f, ref) { return 1200 * Math.log(f / ref) / Math.LN2; }
  function pitchClass(m) { return ((m % 12) + 12) % 12; }
  function octaveOf(m) { return Math.floor(m / 12) - 1; }
  function noteName(m, flats) { return (flats ? FLAT : SHARP)[pitchClass(m)]; }
  function fullName(m, flats) { return noteName(m, flats) + octaveOf(m); }
  function parseNote(s) {
    var m = /^([A-Ga-g])([#♯]|b|♭)?(-?\d+)$/.exec(String(s).trim());
    if (!m) return NaN;
    var base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1].toUpperCase()];
    if (m[2] === '#' || m[2] === '♯') base++; else if (m[2]) base--;
    return (parseInt(m[3], 10) + 1) * 12 + base;
  }
  function clampA4(a) { a = +a; if (!isFinite(a)) return 440; return Math.min(A4_MAX, Math.max(A4_MIN, a)); }

  // -------- temperaments: frequency ratios of the 12 chromatic degrees above the tonic
  var RATIOS = {
    just: [1, 16 / 15, 9 / 8, 6 / 5, 5 / 4, 4 / 3, 45 / 32, 3 / 2, 8 / 5, 5 / 3, 9 / 5, 15 / 8],                  // 5-limit, symmetric
    pythagorean: [1, 256 / 243, 9 / 8, 32 / 27, 81 / 64, 4 / 3, 729 / 512, 3 / 2, 128 / 81, 27 / 16, 16 / 9, 243 / 128]
  };
  var TEMPERAMENTS = {
    equal: { label: 'Equal (12-TET)', offsets: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    just: { label: 'Just intonation (5-limit)', offsets: offsetsFromRatios(RATIOS.just) },
    pythagorean: { label: 'Pythagorean', offsets: offsetsFromRatios(RATIOS.pythagorean) }
  };
  function offsetsFromRatios(r) { return r.map(function (x, i) { return 1200 * Math.log(x) / Math.LN2 - 100 * i; }); }

  /** Cents offset from equal temperament for absolute pitch class pc, tonic = pitch class of the key, A anchored to zero. */
  function temperamentOffset(name, pc, tonic) {
    var t = TEMPERAMENTS[name] || TEMPERAMENTS.equal, o = t.offsets;
    tonic = tonic || 0;
    return o[((pc - tonic) % 12 + 12) % 12] - o[((9 - tonic) % 12 + 12) % 12];
  }
  /** Target frequency (Hz) of an integer MIDI note in the given temperament. */
  function targetFreq(midi, opt) {
    opt = opt || {};
    return midiToFreq(midi, opt.a4) * Math.pow(2, temperamentOffset(opt.temperament, pitchClass(midi), opt.tonic) / 1200);
  }

  /**
   * Name a measured frequency. opt: a4, temperament, tonic, transpose (written = sounding + transpose), flats.
   * prevMidi (optional) adds hysteresis: the previous note is kept until the pitch is more than 50 + hyst cents away from it.
   * Returns { midi, shownMidi, name, octave, label, cents, target, freq }.
   */
  function analyze(freq, opt, prevMidi, hyst) {
    opt = opt || {};
    var m0 = Math.round(freqToMidi(freq, opt.a4)), best = m0, bc = Infinity, k, c;
    for (k = -1; k <= 1; k++) { c = Math.abs(centsBetween(freq, targetFreq(m0 + k, opt))); if (c < bc) { bc = c; best = m0 + k; } }
    if (prevMidi !== undefined && prevMidi !== null && prevMidi !== best && Math.abs(prevMidi - best) <= 2) {
      var cp = centsBetween(freq, targetFreq(prevMidi, opt));
      if (Math.abs(cp) <= 50 + (hyst === undefined ? 12 : hyst)) best = prevMidi;
    }
    var tgt = targetFreq(best, opt), shown = best + (opt.transpose || 0);
    return { midi: best, shownMidi: shown, name: noteName(shown, opt.flats), octave: octaveOf(shown), label: fullName(shown, opt.flats),
      cents: centsBetween(freq, tgt), target: tgt, freq: freq };
  }

  // -------- instruments and tunings (strings listed lowest to highest pitch)
  function strings(list) { return list.split(' ').map(function (n) { var m = parseNote(n); return { name: n, midi: m }; }); }
  var TUNINGS = {
    'guitar-standard': { group: 'Guitar', label: 'Standard (E A D G B E)', strings: strings('E2 A2 D3 G3 B3 E4') },
    'guitar-dropd': { group: 'Guitar', label: 'Drop D (D A D G B E)', strings: strings('D2 A2 D3 G3 B3 E4') },
    'guitar-dadgad': { group: 'Guitar', label: 'DADGAD', strings: strings('D2 A2 D3 G3 A3 D4') },
    'guitar-openg': { group: 'Guitar', label: 'Open G (D G D G B D)', strings: strings('D2 G2 D3 G3 B3 D4') },
    'guitar-7': { group: 'Guitar', label: '7-string (B E A D G B E)', strings: strings('B1 E2 A2 D3 G3 B3 E4') },
    'bass-4': { group: 'Bass', label: 'Bass, 4-string (E A D G)', strings: strings('E1 A1 D2 G2') },
    'bass-5': { group: 'Bass', label: 'Bass, 5-string (B E A D G)', strings: strings('B0 E1 A1 D2 G2') },
    'ukulele': { group: 'Ukulele', label: 'Ukulele (G C E A)', strings: strings('C4 E4 G4 A4') },
    'violin': { group: 'Violin', label: 'Violin (G D A E)', strings: strings('G3 D4 A4 E5') }
  };
  function tuningFreqs(id, opt) { return TUNINGS[id].strings.map(function (s) { return targetFreq(s.midi, opt); }); }

  /**
   * Which string is the player tuning? Nearest string in cents. cur = index of the previously chosen string (sticky: switches only
   * when another string is closer by more than stick cents). Returns { index, cents, far } where far means more than 3 semitones away.
   */
  function nearestString(freq, tuningId, opt, cur, stick) {
    var t = TUNINGS[tuningId].strings, best = -1, bc = Infinity, i, c;
    for (i = 0; i < t.length; i++) { c = centsBetween(freq, targetFreq(t[i].midi, opt)); if (Math.abs(c) < bc) { bc = Math.abs(c); best = i; } }
    if (cur !== undefined && cur !== null && cur >= 0 && cur < t.length && cur !== best) {
      var cc = Math.abs(centsBetween(freq, targetFreq(t[cur].midi, opt)));
      if (cc - bc < (stick === undefined ? 25 : stick)) best = cur;
    }
    c = centsBetween(freq, targetFreq(t[best].midi, opt));
    return { index: best, cents: c, far: Math.abs(c) > 300 };
  }

  var SCALES = {
    chromatic: { label: 'Chromatic', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    major: { label: 'Major', steps: [0, 2, 4, 5, 7, 9, 11] },
    minor: { label: 'Natural minor', steps: [0, 2, 3, 5, 7, 8, 10] },
    majpent: { label: 'Major pentatonic', steps: [0, 2, 4, 7, 9] },
    minpent: { label: 'Minor pentatonic', steps: [0, 3, 5, 7, 10] },
    blues: { label: 'Blues', steps: [0, 3, 5, 6, 7, 10] }
  };
  function inScale(midi, scaleId, root) {
    var s = SCALES[scaleId] || SCALES.chromatic, d = ((midi - root) % 12 + 12) % 12;
    return s.steps.indexOf(d) >= 0;
  }
  /** Nearest scale tone to a fractional MIDI pitch (shown/written pitch). Returns { midi, cents } with cents = pitch - target. */
  function nearestScaleTone(midiFloat, scaleId, root) {
    var base = Math.round(midiFloat), best = base, bd = Infinity, k;
    for (k = -6; k <= 6; k++) { var m = base + k; if (inScale(m, scaleId, root) && Math.abs(midiFloat - m) < bd) { bd = Math.abs(midiFloat - m); best = m; } }
    return { midi: best, cents: (midiFloat - best) * 100 };
  }

  var TRANSPOSITIONS = [
    { semis: 0, label: 'C (concert pitch)' }, { semis: 2, label: 'B♭ instruments (+2)' }, { semis: 9, label: 'E♭ instruments (+9)' },
    { semis: 7, label: 'F instruments (+7)' }, { semis: 12, label: 'Octave up (+12)' }, { semis: -12, label: 'Octave down (-12)' }
  ];

  return {
    SHARP: SHARP, FLAT: FLAT, A4_MIN: A4_MIN, A4_MAX: A4_MAX, TEMPERAMENTS: TEMPERAMENTS, RATIOS: RATIOS, TUNINGS: TUNINGS, SCALES: SCALES, TRANSPOSITIONS: TRANSPOSITIONS,
    freqToMidi: freqToMidi, midiToFreq: midiToFreq, centsBetween: centsBetween, pitchClass: pitchClass, octaveOf: octaveOf, noteName: noteName, fullName: fullName,
    parseNote: parseNote, clampA4: clampA4, temperamentOffset: temperamentOffset, targetFreq: targetFreq, analyze: analyze, tuningFreqs: tuningFreqs,
    nearestString: nearestString, inScale: inScale, nearestScaleTone: nearestScaleTone
  };
});
