/* ATTEND - analysis.js : things you measure about a model and its data: unigram / bigram baseline losses, PCA of embeddings, and the
 * automatic head labeller (previous-token, induction-like, first-token sink, self, local, same-token, broad), each backed by a number.
 * Pure UMD: window.Attend.analysis / require('./analysis.js'). */
(function (g) {
  'use strict';
  const isNode = typeof module === 'object' && module.exports;
  const R = isNode ? require('./rand.js') : g.Attend.rand;

  // ------------------------------------------------------------------------------------------------ baselines
  /**
   * Cross-entropy (nats per token) on validation tokens of two count-based models fitted on the training tokens:
   * unigram (add-0.5 smoothing) and bigram (add-0.1 smoothing, P(token | previous token)). A transformer that cannot beat the bigram
   * has learned nothing beyond which token tends to follow which.
   */
  function baselines(train, val, V) {
    const uni = new Float64Array(V); for (let i = 0; i < train.length; i++) uni[train[i]]++;
    const au = 0.5, nu = train.length; let lu = 0; for (let i = 0; i < val.length; i++) lu -= Math.log((uni[val[i]] + au) / (nu + au * V));
    const big = new Map(), row = new Float64Array(V), ab = 0.1;
    for (let i = 1; i < train.length; i++) { const k = train[i - 1] * V + train[i]; big.set(k, (big.get(k) || 0) + 1); row[train[i - 1]]++; }
    let lb = 0, nb = 0; for (let i = 1; i < val.length; i++) { const c = big.get(val[i - 1] * V + val[i]) || 0; lb -= Math.log((c + ab) / (row[val[i - 1]] + ab * V)); nb++; }
    return { unigram: val.length ? lu / val.length : NaN, bigram: nb ? lb / nb : NaN, uniform: Math.log(V) };
  }

  // ------------------------------------------------------------------------------------------------ PCA by power iteration
  /** Project N points (rows of `rows`, each of length C) to 2-D. Returns { xy: Float64Array(2N), explained: [r1, r2] } (shares of total variance). */
  function pca2(rows, N, C) {
    const mean = new Float64Array(C); for (let i = 0; i < N; i++) for (let j = 0; j < C; j++) mean[j] += rows[i * C + j] / N;
    const X = new Float64Array(N * C); for (let i = 0; i < N; i++) for (let j = 0; j < C; j++) X[i * C + j] = rows[i * C + j] - mean[j];
    const cov = new Float64Array(C * C);
    for (let i = 0; i < N; i++) for (let a = 0; a < C; a++) { const xa = X[i * C + a]; for (let b = 0; b < C; b++) cov[a * C + b] += xa * X[i * C + b] / N; }
    let trace = 0; for (let a = 0; a < C; a++) trace += cov[a * C + a];
    const comps = [], vals = [], rng = R.mulberry32(12345);
    for (let k = 0; k < 2; k++) {
      let v = new Float64Array(C); for (let j = 0; j < C; j++) v[j] = rng() - 0.5; let lam = 0;
      for (let it = 0; it < 200; it++) {
        const w = new Float64Array(C); for (let a = 0; a < C; a++) { let s = 0; for (let b = 0; b < C; b++) s += cov[a * C + b] * v[b]; w[a] = s; }
        let nrm = 0; for (let a = 0; a < C; a++) nrm += w[a] * w[a]; nrm = Math.sqrt(nrm); if (nrm < 1e-300) { lam = 0; break; }
        for (let a = 0; a < C; a++) w[a] /= nrm; let d = 0; for (let a = 0; a < C; a++) d += Math.abs(w[a] - v[a]); v = w; lam = nrm; if (d < 1e-10) break;
      }
      comps.push(v); vals.push(lam); for (let a = 0; a < C; a++) for (let b = 0; b < C; b++) cov[a * C + b] -= lam * v[a] * v[b];
    }
    const xy = new Float64Array(2 * N); for (let i = 0; i < N; i++) for (let k = 0; k < 2; k++) { let s = 0; for (let j = 0; j < C; j++) s += X[i * C + j] * comps[k][j]; xy[2 * i + k] = s; }
    return { xy, explained: [trace > 0 ? vals[0] / trace : 0, trace > 0 ? vals[1] / trace : 0] };
  }

  // ------------------------------------------------------------------------------------------------ head scores
  /** A is one head's attention for one sequence: row-major T x T, row i holds the weights of query i over keys 0..i. */
  const prevTokenScore = (A, T) => { let s = 0; for (let i = 1; i < T; i++) s += A[i * T + i - 1]; return T > 1 ? s / (T - 1) : 0; };
  const selfScore = (A, T) => { let s = 0; for (let i = 1; i < T; i++) s += A[i * T + i]; return T > 1 ? s / (T - 1) : 0; };
  const firstScore = (A, T) => { let s = 0; for (let i = 1; i < T; i++) s += A[i * T]; return T > 1 ? s / (T - 1) : 0; };
  const localScore = (A, T, w) => { w = w || 3; let s = 0; for (let i = 1; i < T; i++) for (let j = Math.max(0, i - w); j < i; j++) s += A[i * T + j]; return T > 1 ? s / (T - 1) : 0; };
  /** Normalised entropy: 0 = one-hot, 1 = uniform over the visible keys (rows with at least 4 keys). */
  const entropyScore = (A, T) => { let s = 0, n = 0; for (let i = 3; i < T; i++) { let h = 0; for (let j = 0; j <= i; j++) { const p = A[i * T + j]; if (p > 1e-12) h -= p * Math.log(p); } s += h / Math.log(i + 1); n++; } return n ? s / n : 0; };
  /** Mass a query puts on EARLIER positions holding the same token (rows that have at least one such position). */
  function sameTokenScore(A, T, ids) {
    let s = 0, n = 0; for (let i = 1; i < T; i++) { let any = false, m = 0; for (let j = 0; j < i; j++) if (ids[j] === ids[i]) { any = true; m += A[i * T + j]; } if (any) { s += m; n++; } }
    return n ? s / n : 0;
  }
  /**
   * Induction score on a sequence made of a random block of n tokens repeated twice (length 2n): at second-copy position i the token has
   * occurred before at i-n, and an induction head attends to the token that FOLLOWED that occurrence, position i-n+1.
   */
  function inductionScore(A, T, n) { let s = 0, c = 0; for (let i = n; i <= 2 * n - 2 && i < T; i++) { s += A[i * T + i - n + 1]; c++; } return c ? s / c : 0; }

  const THRESH = { induction: 0.25, prev: 0.45, first: 0.6, self: 0.5, local: 0.65, same: 0.45, broad: 0.85 };
  /** Turn the measured scores into a name. The order encodes priority; thresholds are heuristics (documented in the README). */
  function labelHead(s) {
    if (s.induction >= THRESH.induction) return { label: 'induction-like', value: s.induction, note: 'attends to the token after the previous occurrence of the current token' };
    if (s.prev >= THRESH.prev) return { label: 'previous-token', value: s.prev, note: 'attends to the token just before' };
    if (s.first >= THRESH.first) return { label: 'first-token sink', value: s.first, note: 'parks most weight on the first position' };
    if (s.self >= THRESH.self) return { label: 'self', value: s.self, note: 'attends to itself (diagonal)' };
    if (s.local >= THRESH.local) return { label: 'local window', value: s.local, note: 'attends to the last three tokens' };
    if (s.same >= THRESH.same) return { label: 'same-token', value: s.same, note: 'attends to earlier copies of the current token' };
    if (s.entropy >= THRESH.broad) return { label: 'broad / averaging', value: s.entropy, note: 'spreads weight almost evenly over the context' };
    return { label: 'mixed', value: Math.max(s.prev, s.first, s.self, s.local, s.same), note: 'no single simple pattern stands out' };
  }

  /**
   * Measure every head of a model. natural: Int32Array of validation token ids (windows are cut from it); usable: ids to sample for the
   * induction probe. Returns heads[layer][head] = { scores, label, value, note }.
   */
  function analyseHeads(model, natural, usable, opts) {
    opts = opts || {}; const c = model.cfg, e = model.eng, L = c.layers, H = c.heads, T = Math.min(c.ctx, opts.T || c.ctx), nWin = Math.min(opts.windows || 6, Math.max(1, Math.floor(natural.length / T)));
    const acc = []; for (let l = 0; l < L; l++) { acc.push([]); for (let h = 0; h < H; h++) acc[l].push({ prev: 0, self: 0, first: 0, local: 0, same: 0, entropy: 0, induction: 0 }); }
    const keys = ['prev', 'self', 'first', 'local', 'same', 'entropy'], fns = [prevTokenScore, selfScore, firstScore, localScore, sameTokenScore, entropyScore];
    e.noGrad(() => {
      const idx = new Int32Array(nWin * T), stride = Math.max(T, Math.floor((natural.length - T) / Math.max(1, nWin)));
      for (let b = 0; b < nWin; b++) for (let t = 0; t < T; t++) idx[b * T + t] = natural[Math.min(natural.length - 1, b * stride + t)];
      model.forward(idx, nWin, T, { collect: true });
      for (let l = 0; l < L; l++) for (let h = 0; h < H; h++) for (let b = 0; b < nWin; b++) {
        const A = model.lastAttn[l].subarray(((b * H + h) * T) * T, ((b * H + h) * T + T) * T), ids = idx.subarray(b * T, b * T + T);
        keys.forEach((k, ki) => { acc[l][h][k] += (ki === 4 ? sameTokenScore(A, T, ids) : fns[ki](A, T)) / nWin; });
      }
      e.reset();
      const n = Math.max(2, Math.floor(c.ctx / 2)), nb = 8, T2 = 2 * n, rng = R.mulberry32(777), idx2 = new Int32Array(nb * T2);
      for (let b = 0; b < nb; b++) { for (let t = 0; t < n; t++) { const id = usable[Math.floor(rng() * usable.length)]; idx2[b * T2 + t] = id; idx2[b * T2 + n + t] = id; } }
      model.forward(idx2, nb, T2, { collect: true });
      for (let l = 0; l < L; l++) for (let h = 0; h < H; h++) for (let b = 0; b < nb; b++) {
        const A = model.lastAttn[l].subarray(((b * H + h) * T2) * T2, ((b * H + h) * T2 + T2) * T2); acc[l][h].induction += inductionScore(A, T2, n) / nb;
      }
      e.reset();
    });
    return acc.map((row) => row.map((s) => Object.assign({ scores: s }, labelHead(s))));
  }

  const api = { baselines, pca2, prevTokenScore, selfScore, firstScore, localScore, entropyScore, sameTokenScore, inductionScore, labelHead, analyseHeads, THRESH };
  if (isNode) module.exports = api; else { g.Attend = g.Attend || {}; g.Attend.analysis = api; }
})(typeof self !== 'undefined' ? self : this);
