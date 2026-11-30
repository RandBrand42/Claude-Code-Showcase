// YIN and NSDF/McLeod on pure sines: every note A0..C8, detuned -49..+49 cents, at 44.1 kHz and 48 kHz.
// Reports the frequency error in cents per band and asserts the accuracy targets in the guitar/voice range (70-1200 Hz).
import { P, N, S, TAU, cents, median, sine } from './signals.mjs';

let pass = 0, fail = 0;
const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail ? '  ' + detail : '')); } };

const DETUNES = [-49, -37, -25, -12, 0, 12, 25, 37, 49];
const BANDS = [['<70 Hz', 0, 70], ['70-1200 Hz', 70, 1200], ['1200-2500 Hz', 1200, 2500], ['>2500 Hz', 2500, 5000]];
const CONFIGS = [['wide (fmin 25 Hz, 4096-sample frame at 44.1/48k)', { fmin: 25, fmax: 4500 }], ['default (fmin 50 Hz, 2048-sample frame)', { fmin: 50, fmax: 4500 }]];
const r = S.rng(2024);
const table = [];

for (const [cname, cfg] of CONFIGS) {
  for (const sr of [44100, 48000]) {
    const yin = new P.YIN(Object.assign({ sampleRate: sr }, cfg)), mpm = new P.MPM(Object.assign({ sampleRate: sr }, cfg));
    const L = yin.L, rec = { yin: [], mpm: [] };
    for (let midi = 21; midi <= 108; midi++) for (const dc of DETUNES) {
      const f = 440 * Math.pow(2, (midi - 69 + dc / 100) / 12);
      if (f >= 4500) continue;
      const x = sine(f, sr, L, r() * TAU, 0.1 + 0.8 * r());
      const a = yin.detect(x), b = mpm.detect(x);
      rec.yin.push([f, a.freq ? cents(a.freq, f) : NaN, a.conf]); rec.mpm.push([f, b.freq ? cents(b.freq, f) : NaN, b.conf]);
    }
    for (const [dname, list] of Object.entries(rec)) for (const [bname, lo, hi] of BANDS) {
      const rows = list.filter(([f]) => f >= lo && f < hi), found = rows.filter(([, e]) => e === e), errs = found.map(([, e]) => Math.abs(e));
      const row = { cfg: cname.split(' ')[0], sr, det: dname, band: bname, n: rows.length, found: found.length, med: median(errs), max: Math.max(...errs, 0), minConf: Math.min(...found.map(([, , c]) => c), 1) };
      table.push(row);
      if (bname === '70-1200 Hz') {
        check(row.found === row.n, `${row.cfg} ${sr} ${dname} ${bname}: every sine detected`, `${row.found}/${row.n}`);
        check(row.med < 1, `${row.cfg} ${sr} ${dname} ${bname}: median error < 1 cent`, row.med.toFixed(3));
        check(row.max < 5, `${row.cfg} ${sr} ${dname} ${bname}: max error < 5 cents`, row.max.toFixed(3));
        check(row.minConf > 0.9, `${row.cfg} ${sr} ${dname} ${bname}: confidence > 0.9 on clean sines`, row.minConf.toFixed(3));
      }
      if (row.cfg === 'wide' && bname === '<70 Hz') { // A0 (27.5 Hz) .. C#2: needs the long frame
        check(row.found === row.n, `wide ${sr} ${dname} A0-C#2: every sine detected`, `${row.found}/${row.n}`);
        check(row.max < 5, `wide ${sr} ${dname} A0-C#2: max error < 5 cents`, row.max.toFixed(3));
      }
      if (bname === '1200-2500 Hz') check(row.found === row.n && row.med < 1 && row.max < 5, `${row.cfg} ${sr} ${dname} ${bname}: found, median < 1, max < 5 cents`, `${row.found}/${row.n} med ${row.med.toFixed(3)} max ${row.max.toFixed(3)}`);
      if (bname === '>2500 Hz') check(row.found === row.n && row.max < 5, `${row.cfg} ${sr} ${dname} ${bname} (to C8 = 4186 Hz): found, max < 5 cents`, `${row.found}/${row.n} max ${row.max.toFixed(3)}`);
    }
  }
}

// The default config (fmin 50 Hz) cannot see periods longer than ~1/50 s: document where detection stops. Below fmin the detectors
// either report nothing or a wrong value (the YIN max error in the '<70 Hz' rows is such a case), which is why Tracker is
// configured with a lower fmin for bass and 5-string bass.
for (const sr of [44100, 48000]) {
  const yin = new P.YIN({ sampleRate: sr, fmin: 50 });
  let lowest = Infinity;
  for (let midi = 108; midi >= 21; midi--) {
    const f = 440 * Math.pow(2, (midi - 69) / 12), x = sine(f, sr, yin.L, 0.3, 0.5), a = yin.detect(x);
    if (a.freq && Math.abs(cents(a.freq, f)) < 5) lowest = f; else if (f < 100) break;
  }
  check(lowest < 55, `default config ${sr}: lowest note detected within 5 cents is below 55 Hz (A1), just above its fmin of 50 Hz`, lowest.toFixed(2));
  table.push({ cfg: 'default', sr, det: 'yin', band: 'lowest reliable (Hz)', n: 0, found: 0, med: lowest, max: lowest });
}

console.log('config   sr     det  band                 n   found  median(c)  max(c)');
for (const t of table) if (t.band.startsWith('lowest')) console.log(`${t.cfg.padEnd(8)} ${String(t.sr).padEnd(6)} ${t.det.padEnd(4)} ${t.band.padEnd(20)} lowest note detected within 5 cents: ${t.med.toFixed(2)} Hz`);
  else console.log(`${t.cfg.padEnd(8)} ${String(t.sr).padEnd(6)} ${t.det.padEnd(4)} ${t.band.padEnd(20)} ${String(t.n).padStart(3)} ${String(t.found).padStart(6)}  ${t.med.toFixed(4).padStart(9)}  ${t.max.toFixed(4).padStart(7)}`);
console.log(`\n${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
