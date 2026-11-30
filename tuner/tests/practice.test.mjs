// Hold-the-note game, session statistics, mock history, and the microphone permission / error explanations.
import { PR, MIC } from './signals.mjs';

let pass = 0, fail = 0;
const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail ? '  ' + detail : '')); } };

// 1. HoldGame
{
  const g = new PR.HoldGame(), dt = 0.01;
  for (let i = 0; i < 299; i++) g.update(dt, 3); check(!g.justCompleted && g.progress > 0.99 && g.score === 0, '2.99 s inside +-5 cents is not yet a hold');
  g.update(dt, 3); check(g.justCompleted && g.holds === 1 && g.score > 0 && g.hold === 0, 'the 3.00 s hold completes and scores');
  const first = g.lastGain; check(first >= 100 && first <= 200, 'a perfect-ish hold scores 100..200', String(first));
  let g2 = new PR.HoldGame(); for (let i = 0; i < 400; i++) g2.update(dt, 0); check(g2.lastGain === 200, 'dead-centre hold scores the 200 maximum', String(g2.lastGain));
  g2 = new PR.HoldGame(); for (let i = 0; i < 400; i++) g2.update(dt, 5); check(g2.lastGain === 100, 'holding at exactly +5 cents scores the 100 minimum');
  g2 = new PR.HoldGame(); for (let i = 0; i < 400; i++) g2.update(dt, 5.01); check(g2.holds === 0, '5.01 cents never completes');
  g2 = new PR.HoldGame(); for (let i = 0; i < 400; i++) g2.update(dt, i % 2 ? -4.9 : 4.9); check(g2.holds === 1, '+-4.9 cents wobble still completes');
  // leaving the window beyond the grace time restarts; a brief dropout does not
  g2 = new PR.HoldGame(); for (let i = 0; i < 200; i++) g2.update(dt, 1); for (let i = 0; i < 15; i++) g2.update(dt, null); check(g2.hold > 1.9, 'a 150 ms dropout keeps the hold (grace 200 ms)');
  for (let i = 0; i < 10; i++) g2.update(dt, null); check(g2.hold === 0 && g2.fails === 1 && g2.combo === 0, 'a 250 ms dropout restarts the hold and breaks the combo');
  g2 = new PR.HoldGame(); for (let i = 0; i < 200; i++) g2.update(dt, 12); check(g2.hold === 0, 'an out-of-tune note never accumulates hold time');
  // combo bonus: each consecutive hold adds 25
  g2 = new PR.HoldGame(); const gains = []; for (let h = 0; h < 4; h++) { for (let i = 0; i < 300; i++) g2.update(dt, 0); gains.push(g2.lastGain); }
  check(gains.join() === '200,225,250,275' && g2.score === 950, 'combo bonus +25 per consecutive hold', gains.join());
  g2.reset(true); check(g2.score === 0 && g2.holds === 0 && g2.combo === 0, 'reset(true) clears the score');
  const g3 = new PR.HoldGame({ tol: 10, holdSec: 1 }); for (let i = 0; i < 100; i++) g3.update(dt, 9); check(g3.holds === 1, 'tolerance and duration are configurable');
  check(Number.isFinite(new PR.HoldGame().update(0.01, NaN).hold), 'NaN cents is treated as no pitch');
}

// 2. SessionStats
{
  const s = new PR.SessionStats();
  for (let i = 0; i < 100; i++) s.add(0.1, 2); for (let i = 0; i < 50; i++) s.add(0.1, -8); for (let i = 0; i < 50; i++) s.add(0.1, null);
  const r = s.summary();
  check(Math.abs(r.duration - 20) < 1e-9 && Math.abs(r.voiced - 15) < 1e-9, 'duration and voiced time');
  check(Math.abs(r.meanAbs - (10 * 2 + 5 * 8) / 15) < 1e-9 && r.medianAbs === 2, 'mean and median |cents|', JSON.stringify(r));
  check(Math.abs(r.within5 - 10 / 15) < 1e-9 && Math.abs(r.within10 - 1) < 1e-9, 'share of voiced time within 5 / 10 cents');
  check(new PR.SessionStats().summary().meanAbs === 0, 'an empty session summarises to zeros');
}

// 3. history (mock data) bookkeeping
{
  const h = PR.sampleHistory(1.7e12);
  check(h.length === 12 && h.every((x) => x.sample === true && x.t < 1.7e12) && h.every((x, i) => i === 0 || x.t > h[i - 1].t), 'sample history: 12 flagged, chronological sessions in the past');
  const real = { t: 1.71e12, mode: 'instrument', minutes: 3, meanAbs: 5, within5: 0.6, score: 300 }, a = PR.appendSession(h, real);
  check(a.length === 1 && !a[0].sample, 'the first real session replaces the sample data');
  let l = a; for (let i = 0; i < 100; i++) l = PR.appendSession(l, Object.assign({}, real, { t: real.t + i }), 60); check(l.length === 60 && l[59].t === real.t + 99, 'history is capped at the newest 60 sessions');
}

// 4. microphone: environment checks and plain-language error mapping
{
  const ok = { isSecureContext: true, hasMediaDevices: true, hasGetUserMedia: true, hasAudioContext: true, protocol: 'https:' };
  check(MIC.checkEnvironment(ok).ok, 'a normal secure browser can use the microphone');
  check(MIC.checkEnvironment(Object.assign({}, ok, { isSecureContext: false, hasMediaDevices: false, protocol: 'http:' })).code === 'insecure', 'http page => insecure-context message');
  check(MIC.checkEnvironment(Object.assign({}, ok, { hasMediaDevices: false, protocol: 'http:' })).code === 'insecure', 'missing mediaDevices on http => insecure');
  check(MIC.checkEnvironment(Object.assign({}, ok, { hasGetUserMedia: false })).code === 'unsupported', 'no getUserMedia => unsupported');
  check(MIC.checkEnvironment(Object.assign({}, ok, { hasAudioContext: false })).code === 'unsupported', 'no Web Audio => unsupported');
  const cases = [['NotAllowedError', 'Permission denied', 'denied'], ['PermissionDeniedError', '', 'denied'], ['NotAllowedError', 'Permission dismissed', 'dismissed'], ['NotAllowedError', 'Permission denied by system', 'denied'],
    ['NotFoundError', '', 'nodevice'], ['DevicesNotFoundError', '', 'nodevice'], ['NotReadableError', '', 'busy'], ['AbortError', '', 'busy'], ['OverconstrainedError', '', 'constraint'], ['SecurityError', '', 'insecure'], ['TypeError', '', 'unsupported'], ['WeirdError', 'x', 'unknown']];
  for (const [name, message, code] of cases) {
    const e = MIC.classifyError({ name, message });
    check(e.code === code, `${name} (${message || 'no message'}) => ${code}`, e.code);
    check(e.title.length > 8 && e.message.length > 30 && Array.isArray(e.tips) && e.tips.length >= 1, `${name}: plain-language title, message and tips`);
    check(!/\bDOMException\b|undefined|\[object/.test(e.title + e.message + e.tips.join(' ')), `${name}: message has no technical leftovers`);
    check(/nothing was captured|not available|not support|secure|settings|prompt|could not|no microphone|blocked/i.test(e.message), `${name}: message explains the situation`);
  }
  check(MIC.classifyError(null).code === 'unknown' && MIC.classifyError(undefined).code === 'unknown', 'null/undefined errors do not throw');
  check(MIC.classifyError({ name: 'NotAllowedError', message: 'x' }).tips.some((t) => /lock|address bar/i.test(t)), 'denied: tells the user how to re-enable (address bar lock icon)');
  check(MIC.classifyError({ name: 'NotFoundError' }).tips.some((t) => /demo|audio file/i.test(t)), 'no device: points to the demo source / audio file');
}

console.log(`\n${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
