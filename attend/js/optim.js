/* ATTEND - optim.js : AdamW (decoupled weight decay), global-norm gradient clipping, warmup + cosine learning-rate schedule.
 * Pure UMD: window.Attend.optim / require('./optim.js'). */
(function (g) {
  'use strict';
  const isNode = typeof module === 'object' && module.exports;

  /** Global L2 norm of all gradients. Returns Infinity/NaN if any gradient is non-finite. */
  function gradNorm(params) {
    let s = 0;
    for (let k = 0; k < params.length; k++) { const gr = params[k].grad; if (!gr) continue; for (let i = 0; i < gr.length; i++) s += gr[i] * gr[i]; }
    return Math.sqrt(s);
  }
  /** Scale every gradient so the global norm is at most maxNorm. Returns the norm BEFORE clipping. */
  function clipGradNorm(params, maxNorm) {
    const n = gradNorm(params);
    if (Number.isFinite(n) && n > maxNorm) {
      const k = maxNorm / (n + 1e-6);
      for (let p = 0; p < params.length; p++) { const gr = params[p].grad; if (gr) for (let i = 0; i < gr.length; i++) gr[i] *= k; }
    }
    return n;
  }
  /** Linear warmup to `lr`, then cosine decay to lr*minRatio at `total` steps. step is 0-based; the lr returned is the one to use for that step. */
  function lrAt(step, o) {
    const lr = o.lr, warm = o.warmup || 0, total = Math.max(1, o.total || 1), minR = o.minRatio === undefined ? 0.1 : o.minRatio;
    if (o.schedule === 'constant') return step < warm ? lr * (step + 1) / (warm + 1) : lr;
    if (step < warm) return lr * (step + 1) / (warm + 1);
    const prog = Math.min(1, Math.max(0, (step - warm) / Math.max(1, total - warm)));
    return lr * (minR + (1 - minR) * 0.5 * (1 + Math.cos(Math.PI * prog)));
  }

  class AdamW {
    /** opts: { beta1, beta2, eps, weightDecay }. Matrices (ndim >= 2) are decayed; biases, norm gains and 1-D tensors are not. */
    constructor(params, opts) {
      opts = opts || {};
      this.params = params; this.b1 = opts.beta1 === undefined ? 0.9 : opts.beta1; this.b2 = opts.beta2 === undefined ? 0.95 : opts.beta2;
      this.eps = opts.eps === undefined ? 1e-8 : opts.eps; this.wd = opts.weightDecay === undefined ? 0.01 : opts.weightDecay; this.t = 0;
      this.m = params.map((p) => new Float64Array(p.size)); this.v = params.map((p) => new Float64Array(p.size));
    }
    /** One update with learning rate lr. Skips (returns false) if any gradient is non-finite, so one bad batch cannot poison the weights. */
    step(lr) {
      const ps = this.params;
      for (let k = 0; k < ps.length; k++) { const gr = ps[k].grad; for (let i = 0; i < gr.length; i++) if (!Number.isFinite(gr[i])) return false; }
      this.t++;
      const b1 = this.b1, b2 = this.b2, c1 = 1 - Math.pow(b1, this.t), c2 = 1 - Math.pow(b2, this.t), eps = this.eps;
      for (let k = 0; k < ps.length; k++) {
        const p = ps[k], d = p.data, gr = p.grad, m = this.m[k], v = this.v[k], wd = p.shape.length >= 2 ? this.wd : 0;
        for (let i = 0; i < d.length; i++) {
          const gi = gr[i]; m[i] = b1 * m[i] + (1 - b1) * gi; v[i] = b2 * v[i] + (1 - b2) * gi * gi;
          d[i] -= lr * ((m[i] / c1) / (Math.sqrt(v[i] / c2) + eps) + wd * d[i]);
        }
      }
      return true;
    }
    state() { return { t: this.t, m: this.m.map((a) => Float64Array.from(a)), v: this.v.map((a) => Float64Array.from(a)) }; }
    load(s) { this.t = s.t; s.m.forEach((a, i) => this.m[i].set(a)); s.v.forEach((a, i) => this.v[i].set(a)); }
  }

  const api = { AdamW, clipGradNorm, gradNorm, lrAt };
  if (isNode) module.exports = api; else { g.Attend = g.Attend || {}; g.Attend.optim = api; }
})(typeof self !== 'undefined' ? self : this);
