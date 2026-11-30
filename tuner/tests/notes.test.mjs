// Note / cents math round trips, A4 reference, all instrument tuning tables, temperament offsets, transposition, string detection, scales.
import { N } from './signals.mjs';

let pass = 0, fail = 0;
const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail ? '  ' + detail : '')); } };
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;

// 1. MIDI <-> frequency <-> cents
check(near(N.midiToFreq(69), 440) && near(N.midiToFreq(81), 880) && near(N.midiToFreq(57), 220), 'A4 = 440, octaves double');
check(near(N.midiToFreq(60), 261.6255653005986, 1e-9), 'C4 = 261.6256 Hz');
check(near(N.midiToFreq(21), 27.5, 1e-9) && near(N.midiToFreq(108), 4186.009044809578, 1e-8), 'A0 = 27.5 Hz, C8 = 4186.009 Hz');
let worst = 0, worstC = 0;
for (const a4 of [415, 432, 440, 442, 444, 466]) for (let m = 12; m <= 120; m++) {
  const f = N.midiToFreq(m, a4); worst = Math.max(worst, Math.abs(N.freqToMidi(f, a4) - m));
  for (const dc of [-49.5, -10, 0, 33.3, 49.9]) { const g = f * Math.pow(2, dc / 1200); worstC = Math.max(worstC, Math.abs(N.centsBetween(g, f) - dc)); }
}
check(worst < 1e-9, 'midi -> Hz -> midi round trip, every note, six A4 references', worst.toExponential(2));
check(worstC < 1e-9, 'cents offset round trip', worstC.toExponential(2));
check(near(N.centsBetween(880, 440), 1200) && near(N.centsBetween(440 * Math.pow(2, 1 / 12), 440), 100), 'an octave is 1200 cents, a semitone 100');
check(N.clampA4(400) === 415 && N.clampA4(500) === 466 && N.clampA4(432) === 432 && N.clampA4('x') === 440, 'A4 is clamped to 415-466 Hz');

// 2. names
check(N.fullName(69) === 'A4' && N.fullName(60) === 'C4' && N.fullName(21) === 'A0' && N.fullName(108) === 'C8' && N.fullName(61) === 'C♯4' && N.fullName(61, true) === 'D♭4', 'note names and octaves (sharps / flats)');
check(N.fullName(11) === 'B-1' && N.octaveOf(0) === -1, 'MIDI 0..11 are octave -1');
let parseOk = true;
for (let m = 12; m <= 120; m++) { if (N.parseNote(N.fullName(m)) !== m || N.parseNote(N.fullName(m, true)) !== m) parseOk = false; }
check(parseOk && N.parseNote('Bb3') === 58 && N.parseNote('c#5') === 73 && Number.isNaN(N.parseNote('H4')), 'parseNote inverts fullName (sharps and flats, lower case, junk rejected)');

// 3. instrument tuning tables
const expect = {
  'guitar-standard': ['E2 82.4069', 'A2 110', 'D3 146.8324', 'G3 195.9977', 'B3 246.9417', 'E4 329.6276'],
  'guitar-dropd': ['D2 73.4162', 'A2 110', 'D3 146.8324', 'G3 195.9977', 'B3 246.9417', 'E4 329.6276'],
  'guitar-dadgad': ['D2 73.4162', 'A2 110', 'D3 146.8324', 'G3 195.9977', 'A3 220', 'D4 293.6648'],
  'guitar-openg': ['D2 73.4162', 'G2 97.9989', 'D3 146.8324', 'G3 195.9977', 'B3 246.9417', 'D4 293.6648'],
  'guitar-7': ['B1 61.7354', 'E2 82.4069', 'A2 110', 'D3 146.8324', 'G3 195.9977', 'B3 246.9417', 'E4 329.6276'],
  'bass-4': ['E1 41.2034', 'A1 55', 'D2 73.4162', 'G2 97.9989'],
  'bass-5': ['B0 30.8677', 'E1 41.2034', 'A1 55', 'D2 73.4162', 'G2 97.9989'],
  'ukulele': ['C4 261.6256', 'E4 329.6276', 'G4 391.9954', 'A4 440'],
  'violin': ['G3 195.9977', 'D4 293.6648', 'A4 440', 'E5 659.2551']
};
check(Object.keys(N.TUNINGS).sort().join() === Object.keys(expect).sort().join(), 'all required tunings exist (standard, drop D, DADGAD, open G, 7-string, bass, ukulele, violin)');
for (const [id, list] of Object.entries(expect)) {
  const t = N.TUNINGS[id], f = N.tuningFreqs(id, { a4: 440 });
  check(t.strings.length === list.length, `${id}: ${list.length} strings`);
  list.forEach((s, i) => { const [name, hz] = s.split(' '); check(t.strings[i].name === name && N.fullName(t.strings[i].midi) === name, `${id} string ${i + 1} is ${name}`); check(Math.abs(f[i] - +hz) < 6e-5 * +hz, `${id} ${name} = ${hz} Hz`, f[i].toFixed(4)); });
  check(t.strings.every((s, i) => i === 0 || s.midi > t.strings[i - 1].midi), `${id}: strings listed low to high`);
}
check(N.tuningFreqs('guitar-standard', { a4: 432 })[1] < 110 && near(N.tuningFreqs('guitar-standard', { a4: 432 })[1], 108, 1e-9), 'A4 = 432 moves the A string to 108 Hz');

// 4. temperaments
const T = N.TEMPERAMENTS;
check(Object.keys(T).join() === 'equal,just,pythagorean', 'equal, just and Pythagorean temperaments');
check(T.equal.offsets.every((v) => v === 0), 'equal temperament has zero offsets');
check(near(T.just.offsets[4], 1200 * Math.log2(5 / 4) - 400, 1e-9) && near(T.just.offsets[4], -13.686, 1e-3), 'just major third (5/4) is 13.69 cents flat of equal');
check(near(T.just.offsets[7], 1.955, 1e-3) && near(T.just.offsets[3], 15.641, 1e-3), 'just fifth +1.96, just minor third +15.64 cents');
check(near(T.pythagorean.offsets[4], 7.8, 0.1) && near(T.pythagorean.offsets[7], 1.955, 1e-3) && near(T.pythagorean.offsets[1], -9.775, 1e-3), 'Pythagorean major third +7.8, fifth +1.96, minor second -9.78 cents');
for (const id of ['just', 'pythagorean']) {
  check(T[id].offsets[0] === 0, `${id}: the tonic has zero offset`);
  const a4 = N.temperamentOffset(id, 9, 0); check(near(a4, 0), `${id}: A stays exactly at the reference (anchor) in key of C`);
  for (let tonic = 0; tonic < 12; tonic++) { check(near(N.temperamentOffset(id, 9, tonic), 0, 1e-9), `${id}: A anchored in every key (tonic ${tonic})`); }
  // relative intervals are preserved: major third above the tonic is the table value minus the anchor
  check(near(N.temperamentOffset(id, 4, 0) - N.temperamentOffset(id, 0, 0), T[id].offsets[4], 1e-9), `${id}: tonic to major third = table value`);
}
check(near(N.targetFreq(69, { a4: 440, temperament: 'just', tonic: 0 }), 440), 'just: A4 stays at the reference');
check(near(N.centsBetween(N.targetFreq(64, { a4: 440, temperament: 'just', tonic: 0 }), N.midiToFreq(64)), 1.955, 1e-3), 'just in C with A pinned to the reference: E4 sits +1.96 cents from its equal-tempered pitch');
{ // frequency ratio of the just major third above C
  const o = { a4: 440, temperament: 'just', tonic: 0 }, ratio = N.targetFreq(64, o) / N.targetFreq(60, o);
  check(near(ratio, 5 / 4, 1e-12), 'just C4 -> E4 is exactly 5:4', String(ratio));
  const p = { a4: 440, temperament: 'pythagorean', tonic: 0 }; check(near(N.targetFreq(67, p) / N.targetFreq(60, p), 3 / 2, 1e-12), 'Pythagorean C4 -> G4 is exactly 3:2');
  check(near(N.targetFreq(64, p) / N.targetFreq(60, p), 81 / 64, 1e-12), 'Pythagorean C4 -> E4 is 81:64');
}

// 5. analyze(): nearest note, cents, hysteresis, transposition, temperament
{
  const o = { a4: 440 };
  let a = N.analyze(440, o); check(a.label === 'A4' && near(a.cents, 0, 1e-9) && near(a.target, 440), 'analyze(440) = A4, 0 cents');
  a = N.analyze(440 * Math.pow(2, 23 / 1200), o); check(a.label === 'A4' && near(a.cents, 23, 1e-9), '+23 cents above A4');
  a = N.analyze(440 * Math.pow(2, -49 / 1200), o); check(a.label === 'A4' && near(a.cents, -49, 1e-9), '-49 cents is still A4');
  a = N.analyze(440 * Math.pow(2, 51 / 1200), o); check(a.label === 'A♯4' && near(a.cents, -49, 1e-9), '+51 cents is A#4 at -49');
  a = N.analyze(440, { a4: 432 }); check(a.label === 'A4' && near(a.cents, 1200 * Math.log2(440 / 432), 1e-9), 'with A4 = 432 a 440 Hz tone reads +31.8 cents');
  a = N.analyze(466.16, { a4: 440, flats: true }); check(a.label === 'B♭4', 'flat spelling');
  // hysteresis: stays on the previous note until clearly past the boundary
  const f = (c) => 440 * Math.pow(2, c / 1200);
  check(N.analyze(f(55), o, 69).label === 'A4' && N.analyze(f(55), o).label === 'A♯4', 'hysteresis keeps A4 at +55 cents but a fresh reading says A#4');
  check(N.analyze(f(70), o, 69).label === 'A♯4', 'hysteresis releases at +70 cents');
  // transposition: written pitch = sounding + semitones; cents unaffected
  a = N.analyze(466.1638, { a4: 440, transpose: 2 }); check(a.label === 'C5' && near(a.cents, 0, 1e-3), 'B-flat instrument: sounding B-flat4 is written C5');
  a = N.analyze(440, { a4: 440, transpose: 9 }); check(a.label === 'F♯5', 'E-flat instrument: sounding A4 is written F#5');
  a = N.analyze(440, { a4: 440, transpose: -12 }); check(a.label === 'A3', 'octave-down transposition');
  // temperament: cents are measured against the temperament's target
  const just = { a4: 440, temperament: 'just', tonic: 0 };
  a = N.analyze(N.targetFreq(64, just), just); check(a.label === 'E4' && near(a.cents, 0, 1e-9), 'a just E4 reads 0 cents in just intonation');
  a = N.analyze(N.targetFreq(64, just), o); check(a.label === 'E4' && near(a.cents, 1.955, 1e-3), 'the same pitch reads +1.96 cents in equal temperament (A is pinned to the reference)');
  // every MIDI note, every temperament, every key: analyze(target) = itself with 0 cents
  let bad = 0;
  for (const temperament of ['equal', 'just', 'pythagorean']) for (let tonic = 0; tonic < 12; tonic++) for (let m = 24; m <= 100; m++) { const ob = { a4: 440, temperament, tonic }, q = N.analyze(N.targetFreq(m, ob), ob); if (q.midi !== m || Math.abs(q.cents) > 1e-6) bad++; }
  check(bad === 0, 'analyze(targetFreq(m)) == m with 0 cents for every note, temperament and key', String(bad));
}

// 6. string detection
{
  const o = { a4: 440 }, id = 'guitar-standard';
  for (let i = 0; i < 6; i++) { const f = N.tuningFreqs(id, o)[i], s = N.nearestString(f * Math.pow(2, 17 / 1200), id, o); check(s.index === i && near(s.cents, 17, 1e-6) && !s.far, `string ${i + 1} detected, +17 cents`); }
  let s = N.nearestString(N.midiToFreq(52), id, o); check(s.index === 2 && !s.far, 'E3 (52) is nearest to D3 (2 semitones) of the open strings');
  s = N.nearestString(110 * 1.06, id, o, 0, 25); check(s.index === 1 || s.index === 0, 'sticky choice returns a valid string');
  s = N.nearestString(1500, id, o); check(s.far === true, 'a pitch far from every string is flagged');
  // stickiness: near the midpoint between D3 and G3 the previous string is kept
  const mid = Math.sqrt(N.midiToFreq(50) * N.midiToFreq(55)); s = N.nearestString(mid * 1.003, id, o, 2, 25); check(s.index === 2, 'sticky: keeps the previous string near a boundary');
  s = N.nearestString(N.midiToFreq(55), id, o, 2, 25); check(s.index === 3, 'sticky: still switches when the other string is clearly closer');
  const uk = N.nearestString(N.midiToFreq(67), 'ukulele', o); check(uk.index === 2, 'ukulele: G4 is the third string (re-entrant tuning sorted by pitch)');
}

// 7. scales
{
  check(N.inScale(60, 'major', 0) && !N.inScale(61, 'major', 0) && N.inScale(69, 'minor', 9) && N.inScale(72, 'chromatic', 0), 'scale membership');
  check(N.SCALES.major.steps.join() === '0,2,4,5,7,9,11' && N.SCALES.minpent.steps.length === 5 && N.SCALES.blues.steps.length === 6, 'scale step tables');
  const n = N.nearestScaleTone(61.2, 'major', 0); check(n.midi === 60 && near(n.cents, 120, 1e-9) || n.midi === 62, 'nearest C-major tone to C#4+20c is C4 or D4', JSON.stringify(n));
  const m = N.nearestScaleTone(64.1, 'major', 0); check(m.midi === 64 && near(m.cents, 10, 1e-9), 'nearest tone and cents offset');
}

console.log(`\n${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
