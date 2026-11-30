/* Consonance test: every song x every style, step by step. Fails (exit 1) if any STRONG-beat clash exists.
 *   node resonance/tests/consonance.test.mjs            run and print the table
 *   node resonance/tests/consonance.test.mjs --verbose  also list each clash
 * The rule is documented at the top of resonance/js/consonance.js. */
import { loadApp } from './load-app.mjs';

const verbose = process.argv.includes('--verbose');
const win = loadApp();
const R = win.R, C = R.Consonance;
let failures = 0;
const fail = (msg) => { failures++; console.log('FAIL  ' + msg); };

const METER = { '4/4': [16, 4], '3/4': [12, 4], '3/8': [6, 2] };

/** analyse whatever is currently loaded in the app (the app's own live seq helpers supply snapping and chord stacks) */
function analyseLive(song) {
  const snap = R.Presets.snapshot();
  const [barSteps, beatSteps] = METER[song.meter] || [16, 4];
  const seq = R.CHAINS[snap.params.chain].seq;
  const ctx = {
    steps: R.STEPS[snap.params.steps], order: seq || [snap.song.cur], barSteps, beatSteps,
    snapNote: (n) => R.Seq.snap(n),
    chordOffsets: (pitch) => R.Seq.chordOffsets(pitch),
  };
  return C.analyse(snap, ctx);
}

const styleIds = ['original'].concat(R.Style.list.map((s) => s.id));
const tally = Object.fromEntries(styleIds.map((id) => [id, { strong: 0, weak: 0, melody: 0, voices: 0, songs: 0 }]));
const examples = [];

for (const song of R.Songs.list) {
  for (const id of styleIds) {
    R.Songs.load(song.id);
    if (id !== 'original') R.Style.apply(id);
    const res = analyseLive(song), t = tally[id];
    t.strong += res.strong; t.weak += res.weak; t.melody += res.melodyNotes; t.voices += res.voices; t.songs++;
    for (const c of res.clashes) if (c.strong || verbose) examples.push(song.id + ' / ' + id + ': ' + c.text);
  }
}

/* ---- negative controls: the checker must be able to fail ---- */
{
  const mk = (offsetsFn) => {
    R.Songs.load('ode'); R.Style.apply('original');
    const snap = R.Presets.snapshot();
    const ctx = { steps: 32, order: [0], barSteps: 16, beatSteps: 4, snapNote: (n) => n, chordOffsets: offsetsFn };
    return C.analyse(snap, ctx);
  };
  if (mk((p) => [0, 1]).strong === 0) fail('negative control: a minor-2nd stack on every note was NOT flagged');
  if (mk((p) => [0, 6]).strong === 0) fail('negative control: a tritone stack on every note was NOT flagged');
  if (mk((p) => [0, 11]).strong === 0) fail('negative control: a major-7th stack on every note was NOT flagged');
  if (mk((p) => [0, 13]).strong === 0) fail('negative control: a minor-9th stack on every note was NOT flagged');
  const clean = mk((p) => [0, 7, 12]);
  if (clean.strong !== 0 || clean.weak !== 0) fail('negative control: a perfect-fifth + octave stack was flagged (' + clean.strong + '/' + clean.weak + ')');
  // pure stacks never produce a bad interval for any root in any scale and mode
  let bad = 0, n = 0;
  for (const sc of R.SCALES) for (let rel = 0; rel < 12; rel++) for (let mode = 1; mode <= 6; mode++) {
    for (const off of C.chordOffsets(rel, sc.iv, mode)) { n++; if (C.isBad(off)) bad++; }
  }
  if (bad) fail('chordOffsets produced ' + bad + ' unsafe voices of ' + n + ' across all scales / modes');
  else console.log('chordOffsets: ' + n + ' voices over 12 scales x 12 roots x 6 modes, 0 unsafe intervals against the melody note');
}

/* ---- report ---- */
console.log('\nstyle'.padEnd(12) + 'songs'.padStart(6) + 'melody'.padStart(8) + 'voices'.padStart(8) + 'strong'.padStart(8) + 'weak'.padStart(7));
let totStrong = 0, totWeak = 0;
for (const id of styleIds) {
  const t = tally[id]; totStrong += t.strong; totWeak += t.weak;
  console.log(id.padEnd(11) + String(t.songs).padStart(6) + String(t.melody).padStart(8) + String(t.voices).padStart(8) + String(t.strong).padStart(8) + String(t.weak).padStart(7));
}
console.log('TOTAL'.padEnd(11) + ''.padStart(22) + String(totStrong).padStart(8) + String(totWeak).padStart(7));
if (examples.length) { console.log('\nclashes' + (verbose ? '' : ' (strong beats)') + ':'); examples.slice(0, verbose ? 400 : 40).forEach((e) => console.log('  ' + e)); if (examples.length > 40 && !verbose) console.log('  ... ' + (examples.length - 40) + ' more (use --verbose)'); }
if (totStrong > 0) fail(totStrong + ' strong-beat clash(es) across ' + R.Songs.list.length + ' songs x ' + styleIds.length + ' styles');
console.log(failures ? '\nFAILED (' + failures + ')' : '\nOK: 0 strong-beat clashes across ' + R.Songs.list.length + ' songs x ' + styleIds.length + ' styles (' + totWeak + ' weak-beat)');
process.exit(failures ? 1 : 0);
