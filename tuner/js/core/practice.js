/**
 * practice.js - the "hold the note" game, session statistics and the (mock) session history. UMD (window.TunerPractice / require).
 *
 *   HoldGame      stay within +/- tol cents (default 5) of the target for holdSec seconds (default 3). Update with the elapsed time
 *                 and the current cents error (null = no pitch). Leaving the window for longer than `grace` seconds restarts the hold.
 *                 Score per completed hold = 100 + up to 100 for steadiness (mean |cents| over the hold) + 25 per consecutive combo (max 10).
 *   SessionStats  running accuracy numbers for one practice session (histogram, so no unbounded array).
 *   sampleHistory deterministic MOCK sessions for the first-run history chart; real sessions replace them (appendSession).
 */
(function (root, make) {
  var api = make();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.TunerPractice = api;
})(typeof self !== 'undefined' ? self : this, function make() {
  'use strict';

  function HoldGame(o) {
    o = o || {};
    this.tol = o.tol || 5; this.holdSec = o.holdSec || 3; this.grace = o.grace === undefined ? 0.2 : o.grace;
    this.reset(true);
  }
  HoldGame.prototype.reset = function (full) {
    this.hold = 0; this.out = 0; this.sumAbs = 0; this.justCompleted = false; this.lastGain = 0; this.lastStability = 0;
    if (full) { this.score = 0; this.holds = 0; this.combo = 0; this.bestGain = 0; this.fails = 0; }
  };
  Object.defineProperty(HoldGame.prototype, 'progress', { get: function () { return Math.min(1, this.hold / this.holdSec); } });
  HoldGame.prototype.update = function (dt, cents) {
    this.justCompleted = false;
    var ok = cents !== null && cents !== undefined && cents === cents && Math.abs(cents) <= this.tol;
    if (ok) {
      this.out = 0; this.hold += dt; this.sumAbs += Math.abs(cents) * dt;
      if (this.hold >= this.holdSec - 1e-9) {
        var mean = this.sumAbs / this.hold, steadiness = Math.max(0, 1 - mean / this.tol);
        var gain = 100 + Math.round(100 * steadiness) + Math.min(10, this.combo) * 25;
        this.score += gain; this.lastGain = gain; this.lastStability = mean; this.bestGain = Math.max(this.bestGain, gain);
        this.holds++; this.combo++; this.justCompleted = true; this.hold = 0; this.sumAbs = 0;
      }
    } else {
      this.out += dt;
      if (this.out > this.grace && this.hold > 0) { if (this.hold >= 1) { this.combo = 0; this.fails++; } this.hold = 0; this.sumAbs = 0; }
    }
    return this;
  };

  function SessionStats() { this.reset(); }
  SessionStats.prototype.reset = function () { this.total = 0; this.voiced = 0; this.hist = new Float64Array(51); this.w5 = 0; this.w10 = 0; this.sum = 0; };
  SessionStats.prototype.add = function (dt, cents) {
    this.total += dt;
    if (cents === null || cents === undefined || cents !== cents) return;
    var a = Math.abs(cents); this.voiced += dt; this.sum += a * dt;
    this.hist[a >= 50 ? 50 : Math.round(a)] += dt;
    if (a <= 5) this.w5 += dt;
    if (a <= 10) this.w10 += dt;
  };
  SessionStats.prototype.summary = function () {
    var v = this.voiced, med = 0, acc = 0, half = v / 2, i;
    for (i = 0; i < 51; i++) { acc += this.hist[i]; if (acc >= half) { med = i; break; } }
    return { duration: this.total, voiced: v, meanAbs: v ? this.sum / v : 0, medianAbs: med, within5: v ? this.w5 / v : 0, within10: v ? this.w10 / v : 0 };
  };

  /** Mock history: 12 sessions over the previous weeks with gently improving accuracy. Marked sample:true. */
  function sampleHistory(now) {
    now = now || Date.now();
    var out = [], day = 86400000, scores = [0, 110, 0, 240, 190, 350, 0, 420, 380, 560, 610, 540], acc = [17, 15, 16, 13, 12, 11, 12, 9, 9, 7.5, 6.5, 7];
    for (var i = 0; i < 12; i++) {
      out.push({ t: now - (12 - i) * day * 1.4, mode: i % 3 === 2 ? 'voice' : 'instrument', minutes: 4 + (i * 7 % 9), meanAbs: acc[i], within5: Math.max(0.12, 0.8 - acc[i] / 26), score: scores[i], sample: true });
    }
    return out;
  }
  function appendSession(list, s, max) {
    var out = list.filter(function (x) { return !x.sample; });
    out.push(s);
    return out.slice(-(max || 60));
  }

  return { HoldGame: HoldGame, SessionStats: SessionStats, sampleHistory: sampleHistory, appendSession: appendSession };
});
