/* ATTEND - ad.js : a reverse-mode automatic-differentiation engine over typed arrays, written from scratch.
 *
 * A Tensor is { data, shape, grad }. Every op computes its output eagerly and, if any input needs a gradient, pushes a closure
 * onto the engine's tape; backward(loss) replays the tape in reverse, so each closure sees a complete gradient for its output
 * before it runs. Intermediate buffers come from a size-keyed pool (reset() returns them), so a training step allocates almost
 * nothing after the first one. dtype is per engine: Float64Array for the gradient checks, Float32Array for training.
 *
 * Ops: add sub mul div (numpy broadcasting), neg scale addScalar exp log tanh sigmoid relu gelu, sum mean,
 *      reshape permute transpose slice concat, matmul (batched) linear (fused x.W + b, optionally W transposed),
 *      softmax logSoftmax crossEntropy layerNorm embedding dropout attention (causal multi-head, fused).
 * Pure UMD: window.Attend.ad / require('./ad.js').
 */
(function (g) {
  'use strict';
  const isNode = typeof module === 'object' && module.exports;
  const R = isNode ? require('./rand.js') : g.Attend.rand;

  const prod = (s) => { let p = 1; for (let i = 0; i < s.length; i++) p *= s[i]; return p; };
  const sameShape = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

  // ------------------------------------------------------------------------------------------------ matmul kernels (all accumulate into C)
  /** C[M,N] += A[M,K] . B[K,N]   (row-major, with offsets so batched calls need no subarray allocation) */
  function mmNN(A, ao, B, bo, C, co, M, K, N) {
    let i = 0;
    for (; i + 1 < M; i += 2) {
      const c0 = co + i * N, c1 = c0 + N, r0 = ao + i * K, r1 = r0 + K;
      let p = 0;
      for (; p + 3 < K; p += 4) {
        const x0 = A[r0 + p], x1 = A[r0 + p + 1], x2 = A[r0 + p + 2], x3 = A[r0 + p + 3];
        const y0 = A[r1 + p], y1 = A[r1 + p + 1], y2 = A[r1 + p + 2], y3 = A[r1 + p + 3];
        const b0 = bo + p * N, b1 = b0 + N, b2 = b1 + N, b3 = b2 + N;
        for (let j = 0; j < N; j++) {
          const u0 = B[b0 + j], u1 = B[b1 + j], u2 = B[b2 + j], u3 = B[b3 + j];
          C[c0 + j] += x0 * u0 + x1 * u1 + x2 * u2 + x3 * u3;
          C[c1 + j] += y0 * u0 + y1 * u1 + y2 * u2 + y3 * u3;
        }
      }
      for (; p < K; p++) {
        const x = A[r0 + p], y = A[r1 + p], b0 = bo + p * N;
        for (let j = 0; j < N; j++) { const u = B[b0 + j]; C[c0 + j] += x * u; C[c1 + j] += y * u; }
      }
    }
    if (i < M) {
      const c0 = co + i * N, r0 = ao + i * K;
      for (let p = 0; p < K; p++) { const x = A[r0 + p], b0 = bo + p * N; for (let j = 0; j < N; j++) C[c0 + j] += x * B[b0 + j]; }
    }
  }
  /** C[M,N] += A[M,K] . B[N,K]^T   (B stored as N rows of length K: dot products of contiguous rows) */
  function mmNT(A, ao, B, bo, C, co, M, K, N) {
    for (let i = 0; i < M; i++) {
      const r = ao + i * K, c = co + i * N;
      let j = 0;
      for (; j + 3 < N; j += 4) {
        const b0 = bo + j * K, b1 = b0 + K, b2 = b1 + K, b3 = b2 + K;
        let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
        for (let p = 0; p < K; p++) { const x = A[r + p]; s0 += x * B[b0 + p]; s1 += x * B[b1 + p]; s2 += x * B[b2 + p]; s3 += x * B[b3 + p]; }
        C[c + j] += s0; C[c + j + 1] += s1; C[c + j + 2] += s2; C[c + j + 3] += s3;
      }
      for (; j < N; j++) { const b0 = bo + j * K; let s = 0; for (let p = 0; p < K; p++) s += A[r + p] * B[b0 + p]; C[c + j] += s; }
    }
  }
  /** C[M,N] += A[K,M]^T . B[K,N]   (A stored as K rows of length M) */
  function mmTN(A, ao, B, bo, C, co, M, K, N) {
    let k = 0;
    for (; k + 3 < K; k += 4) {
      const a0 = ao + k * M, a1 = a0 + M, a2 = a1 + M, a3 = a2 + M, b0 = bo + k * N, b1 = b0 + N, b2 = b1 + N, b3 = b2 + N;
      for (let i = 0; i < M; i++) {
        const x0 = A[a0 + i], x1 = A[a1 + i], x2 = A[a2 + i], x3 = A[a3 + i], c = co + i * N;
        for (let j = 0; j < N; j++) C[c + j] += x0 * B[b0 + j] + x1 * B[b1 + j] + x2 * B[b2 + j] + x3 * B[b3 + j];
      }
    }
    for (; k < K; k++) {
      const a0 = ao + k * M, b0 = bo + k * N;
      for (let i = 0; i < M; i++) { const x = A[a0 + i], c = co + i * N; for (let j = 0; j < N; j++) C[c + j] += x * B[b0 + j]; }
    }
  }

  // ------------------------------------------------------------------------------------------------ tensor and engine
  class Tensor {
    constructor(eng, data, shape) { this.eng = eng; this.data = data; this.shape = shape; this.size = data.length; this.grad = null; this.rg = false; this.persist = false; this.name = ''; this.aux = null; }
    get ndim() { return this.shape.length; }
    toArray() { return Array.from(this.data); }
  }

  class Engine {
    /** opts: { dtype: 'f32' | 'f64', seed } */
    constructor(opts) {
      opts = opts || {};
      this.dtype = opts.dtype === 'f64' ? 'f64' : 'f32';
      this.DT = this.dtype === 'f64' ? Float64Array : Float32Array;
      this.tape = []; this.pool = new Map(); this.poolElems = 0; this.live = []; this.recording = true;
      this.rng = R.mulberry32(opts.seed === undefined ? 1 : opts.seed);
      this.maps = new Map();
      this.maxPool = 48e6;
    }
    // ---- memory
    alloc(n, zero) {
      const b = this.pool.get(n); let a;
      if (b && b.length) { a = b.pop(); this.poolElems -= n; if (zero !== false) a.fill(0); } else a = new this.DT(n);
      this.live.push(a); return a;
    }
    /** End of a step: tape cleared, every pooled buffer handed out since the last reset goes back to the pool. */
    reset() {
      this.tape.length = 0;
      for (let i = 0; i < this.live.length; i++) {
        const a = this.live[i];
        if (this.poolElems + a.length > this.maxPool) continue;
        let b = this.pool.get(a.length); if (!b) { b = []; this.pool.set(a.length, b); }
        b.push(a); this.poolElems += a.length;
      }
      this.live.length = 0;
    }
    noGrad(fn) { const prev = this.recording; this.recording = false; try { return fn(); } finally { this.recording = prev; } }
    // ---- creation
    tensor(shape, data) { const n = prod(shape); const t = new Tensor(this, this.alloc(n, !data), shape.slice()); if (data) { for (let i = 0; i < n; i++) t.data[i] = data[i]; } return t; }
    /** A trainable parameter: persistent (not pooled), with its own gradient buffer. */
    param(shape, init, name) {
      const n = prod(shape), t = new Tensor(this, new this.DT(n), shape.slice());
      if (typeof init === 'function') for (let i = 0; i < n; i++) t.data[i] = init(i); else if (init !== undefined) t.data.fill(init);
      t.rg = true; t.persist = true; t.grad = new this.DT(n); t.name = name || '';
      return t;
    }
    zeroGrad(params) { for (let i = 0; i < params.length; i++) if (params[i].grad) params[i].grad.fill(0); }
    _mk(shape, zero, a, b) {
      const t = new Tensor(this, this.alloc(prod(shape), zero), shape);
      t.rg = this.recording && ((a && a.rg) || (b && b.rg) || false); return t;
    }
    G(t) { if (!t.grad) t.grad = t.persist ? new this.DT(t.size) : this.alloc(t.size, true); return t.grad; }
    /** Reverse sweep from a scalar loss. */
    backward(loss) {
      if (loss.size !== 1) throw new Error('backward needs a scalar');
      this.G(loss).fill(1);
      for (let i = this.tape.length - 1; i >= 0; i--) this.tape[i]();
    }

    // ---- broadcasting helpers
    _bshape(a, b) {
      const n = Math.max(a.length, b.length), out = new Array(n);
      for (let i = 0; i < n; i++) {
        const x = i - (n - a.length) >= 0 ? a[i - (n - a.length)] : 1, y = i - (n - b.length) >= 0 ? b[i - (n - b.length)] : 1;
        if (x !== y && x !== 1 && y !== 1) throw new Error('cannot broadcast [' + a + '] with [' + b + ']');
        out[i] = Math.max(x, y);
      }
      return out;
    }
    /** For each flat output index, the flat index into an input of shape inS broadcast to outS (null when the shapes are equal). */
    _bmap(outS, inS) {
      if (sameShape(outS, inS)) return null;
      const key = 'b' + outS.join(',') + '|' + inS.join(','), hit = this.maps.get(key); if (hit) return hit;
      const n = outS.length, off = n - inS.length, strides = new Array(n).fill(0); let st = 1;
      for (let d = inS.length - 1; d >= 0; d--) { strides[d + off] = inS[d] === 1 ? 0 : st; st *= inS[d]; }
      const total = prod(outS), m = new Int32Array(total), idx = new Array(n).fill(0); let cur = 0;
      for (let i = 0; i < total; i++) {
        m[i] = cur;
        for (let d = n - 1; d >= 0; d--) { idx[d]++; cur += strides[d]; if (idx[d] < outS[d]) break; cur -= strides[d] * outS[d]; idx[d] = 0; }
      }
      if (this.maps.size > 64) this.maps.clear();
      this.maps.set(key, m); return m;
    }
    _bin(a, b, kind) {
      const oS = this._bshape(a.shape, b.shape), out = this._mk(oS, false, a, b), n = out.size, o = out.data, A = a.data, B = b.data;
      const ma = this._bmap(oS, a.shape), mb = this._bmap(oS, b.shape);
      if (!ma && !mb) {
        if (kind === 0) for (let i = 0; i < n; i++) o[i] = A[i] + B[i];
        else if (kind === 1) for (let i = 0; i < n; i++) o[i] = A[i] - B[i];
        else if (kind === 2) for (let i = 0; i < n; i++) o[i] = A[i] * B[i];
        else for (let i = 0; i < n; i++) o[i] = A[i] / B[i];
      } else {
        for (let i = 0; i < n; i++) {
          const x = A[ma ? ma[i] : i], y = B[mb ? mb[i] : i];
          o[i] = kind === 0 ? x + y : kind === 1 ? x - y : kind === 2 ? x * y : x / y;
        }
      }
      if (out.rg) this.tape.push(() => {
        const go = out.grad; if (!go) return;
        const ga = a.rg ? this.G(a) : null, gb = b.rg ? this.G(b) : null;
        if (!ma && !mb) {
          if (kind === 0) { if (ga) for (let i = 0; i < n; i++) ga[i] += go[i]; if (gb) for (let i = 0; i < n; i++) gb[i] += go[i]; }
          else if (kind === 1) { if (ga) for (let i = 0; i < n; i++) ga[i] += go[i]; if (gb) for (let i = 0; i < n; i++) gb[i] -= go[i]; }
          else if (kind === 2) { if (ga) for (let i = 0; i < n; i++) ga[i] += go[i] * B[i]; if (gb) for (let i = 0; i < n; i++) gb[i] += go[i] * A[i]; }
          else { if (ga) for (let i = 0; i < n; i++) ga[i] += go[i] / B[i]; if (gb) for (let i = 0; i < n; i++) gb[i] -= go[i] * A[i] / (B[i] * B[i]); }
          return;
        }
        for (let i = 0; i < n; i++) {
          const ia = ma ? ma[i] : i, ib = mb ? mb[i] : i, d = go[i];
          if (kind === 0) { if (ga) ga[ia] += d; if (gb) gb[ib] += d; }
          else if (kind === 1) { if (ga) ga[ia] += d; if (gb) gb[ib] -= d; }
          else if (kind === 2) { if (ga) ga[ia] += d * B[ib]; if (gb) gb[ib] += d * A[ia]; }
          else { if (ga) ga[ia] += d / B[ib]; if (gb) gb[ib] -= d * A[ia] / (B[ib] * B[ib]); }
        }
      });
      return out;
    }
    add(a, b) { return this._bin(a, b, 0); }
    sub(a, b) { return this._bin(a, b, 1); }
    mul(a, b) { return this._bin(a, b, 2); }
    div(a, b) { return this._bin(a, b, 3); }

    // ---- elementwise unary
    _un(a, fwd, bwd) {
      const out = this._mk(a.shape, false, a), n = a.size, A = a.data, o = out.data;
      fwd(A, o, n);
      if (out.rg) this.tape.push(() => { const go = out.grad; if (!go) return; bwd(A, o, go, this.G(a), n); });
      return out;
    }
    neg(a) { return this._un(a, (A, o, n) => { for (let i = 0; i < n; i++) o[i] = -A[i]; }, (A, o, go, ga, n) => { for (let i = 0; i < n; i++) ga[i] -= go[i]; }); }
    scale(a, s) { return this._un(a, (A, o, n) => { for (let i = 0; i < n; i++) o[i] = A[i] * s; }, (A, o, go, ga, n) => { for (let i = 0; i < n; i++) ga[i] += go[i] * s; }); }
    addScalar(a, s) { return this._un(a, (A, o, n) => { for (let i = 0; i < n; i++) o[i] = A[i] + s; }, (A, o, go, ga, n) => { for (let i = 0; i < n; i++) ga[i] += go[i]; }); }
    exp(a) { return this._un(a, (A, o, n) => { for (let i = 0; i < n; i++) o[i] = Math.exp(A[i]); }, (A, o, go, ga, n) => { for (let i = 0; i < n; i++) ga[i] += go[i] * o[i]; }); }
    log(a) { return this._un(a, (A, o, n) => { for (let i = 0; i < n; i++) o[i] = Math.log(A[i]); }, (A, o, go, ga, n) => { for (let i = 0; i < n; i++) ga[i] += go[i] / A[i]; }); }
    tanh(a) { return this._un(a, (A, o, n) => { for (let i = 0; i < n; i++) o[i] = Math.tanh(A[i]); }, (A, o, go, ga, n) => { for (let i = 0; i < n; i++) ga[i] += go[i] * (1 - o[i] * o[i]); }); }
    sigmoid(a) { return this._un(a, (A, o, n) => { for (let i = 0; i < n; i++) o[i] = A[i] >= 0 ? 1 / (1 + Math.exp(-A[i])) : Math.exp(A[i]) / (1 + Math.exp(A[i])); }, (A, o, go, ga, n) => { for (let i = 0; i < n; i++) ga[i] += go[i] * o[i] * (1 - o[i]); }); }
    relu(a) { return this._un(a, (A, o, n) => { for (let i = 0; i < n; i++) o[i] = A[i] > 0 ? A[i] : 0; }, (A, o, go, ga, n) => { for (let i = 0; i < n; i++) if (A[i] > 0) ga[i] += go[i]; }); }
    /** GELU, tanh approximation: 0.5 x (1 + tanh(sqrt(2/pi) (x + 0.044715 x^3))). */
    gelu(a) {
      const K = 0.7978845608028654, C = 0.044715;
      return this._un(a,
        (A, o, n) => { for (let i = 0; i < n; i++) { const x = A[i]; o[i] = 0.5 * x * (1 + Math.tanh(K * (x + C * x * x * x))); } },
        (A, o, go, ga, n) => { for (let i = 0; i < n; i++) { const x = A[i], u = K * (x + C * x * x * x), t = Math.tanh(u); ga[i] += go[i] * (0.5 * (1 + t) + 0.5 * x * (1 - t * t) * K * (1 + 3 * C * x * x)); } });
    }
    sum(a) {
      const out = this._mk([1], false, a); let s = 0; const A = a.data, n = a.size; for (let i = 0; i < n; i++) s += A[i]; out.data[0] = s;
      if (out.rg) this.tape.push(() => { if (!out.grad) return; const ga = this.G(a), d = out.grad[0]; for (let i = 0; i < n; i++) ga[i] += d; });
      return out;
    }
    mean(a) { return this.scale(this.sum(a), 1 / a.size); }

    // ---- shape ops
    reshape(a, shape) {
      shape = shape.slice(); const neg = shape.indexOf(-1); if (neg >= 0) { shape[neg] = 1; shape[neg] = a.size / prod(shape); }
      if (prod(shape) !== a.size) throw new Error('reshape size mismatch');
      const out = new Tensor(this, a.data, shape); out.rg = this.recording && a.rg;
      if (out.rg) this.tape.push(() => { if (!out.grad) return; const ga = this.G(a), go = out.grad, n = a.size; for (let i = 0; i < n; i++) ga[i] += go[i]; });
      return out;
    }
    permute(a, perm) {
      const nd = a.shape.length, oS = perm.map((p) => a.shape[p]), key = 'p' + a.shape.join(',') + '|' + perm.join(',');
      let m = this.maps.get(key);
      if (!m) {
        const inSt = new Array(nd); let st = 1; for (let d = nd - 1; d >= 0; d--) { inSt[d] = st; st *= a.shape[d]; }
        const total = a.size, idx = new Array(nd).fill(0), ost = perm.map((p) => inSt[p]); m = new Int32Array(total); let cur = 0;
        for (let i = 0; i < total; i++) {
          m[i] = cur;
          for (let d = nd - 1; d >= 0; d--) { idx[d]++; cur += ost[d]; if (idx[d] < oS[d]) break; cur -= ost[d] * oS[d]; idx[d] = 0; }
        }
        if (this.maps.size > 64) this.maps.clear(); this.maps.set(key, m);
      }
      const out = this._mk(oS, false, a), A = a.data, o = out.data, n = a.size;
      for (let i = 0; i < n; i++) o[i] = A[m[i]];
      if (out.rg) this.tape.push(() => { if (!out.grad) return; const ga = this.G(a), go = out.grad; for (let i = 0; i < n; i++) ga[m[i]] += go[i]; });
      return out;
    }
    transpose(a, d1, d2) { const nd = a.shape.length, perm = []; for (let i = 0; i < nd; i++) perm.push(i); d1 = (d1 + nd) % nd; d2 = (d2 + nd) % nd; perm[d1] = d2; perm[d2] = d1; return this.permute(a, perm); }
    slice(a, axis, start, end) {
      const nd = a.shape.length; axis = (axis + nd) % nd;
      const outer = prod(a.shape.slice(0, axis)), len = a.shape[axis], inner = prod(a.shape.slice(axis + 1)), L = end - start;
      const oS = a.shape.slice(); oS[axis] = L; const out = this._mk(oS, false, a), A = a.data, o = out.data;
      for (let q = 0; q < outer; q++) for (let k = 0; k < L; k++) { const s = (q * len + start + k) * inner, d = (q * L + k) * inner; for (let r = 0; r < inner; r++) o[d + r] = A[s + r]; }
      if (out.rg) this.tape.push(() => {
        if (!out.grad) return; const ga = this.G(a), go = out.grad;
        for (let q = 0; q < outer; q++) for (let k = 0; k < L; k++) { const s = (q * len + start + k) * inner, d = (q * L + k) * inner; for (let r = 0; r < inner; r++) ga[s + r] += go[d + r]; }
      });
      return out;
    }
    concat(list, axis) {
      const nd = list[0].shape.length; axis = (axis + nd) % nd;
      const outer = prod(list[0].shape.slice(0, axis)), inner = prod(list[0].shape.slice(axis + 1)); let tot = 0; for (const t of list) tot += t.shape[axis];
      const oS = list[0].shape.slice(); oS[axis] = tot; const out = this._mk(oS, false); out.rg = this.recording && list.some((t) => t.rg); const o = out.data;
      let off = 0; const offs = [];
      for (const t of list) { const L = t.shape[axis]; offs.push(off); for (let q = 0; q < outer; q++) for (let k = 0; k < L; k++) { const s = (q * L + k) * inner, d = (q * tot + off + k) * inner; for (let r = 0; r < inner; r++) o[d + r] = t.data[s + r]; } off += L; }
      if (out.rg) this.tape.push(() => {
        if (!out.grad) return; const go = out.grad;
        list.forEach((t, ti) => { if (!t.rg) return; const ga = this.G(t), L = t.shape[axis], of = offs[ti]; for (let q = 0; q < outer; q++) for (let k = 0; k < L; k++) { const s = (q * L + k) * inner, d = (q * tot + of + k) * inner; for (let r = 0; r < inner; r++) ga[s + r] += go[d + r]; } });
      });
      return out;
    }

    // ---- linear algebra
    /** Batched matmul: a [...,M,K] . b [...,K,N] (same leading dims) or b [K,N] shared across the batch. */
    matmul(a, b) {
      const na = a.shape.length, nb = b.shape.length, M = a.shape[na - 2], K = a.shape[na - 1], N = b.shape[nb - 1];
      if (b.shape[nb - 2] !== K) throw new Error('matmul inner dims differ: [' + a.shape + '] . [' + b.shape + ']');
      const lead = a.shape.slice(0, na - 2), batch = prod(lead), shared = nb === 2;
      if (!shared && !sameShape(b.shape.slice(0, nb - 2), lead)) throw new Error('matmul batch dims differ');
      const out = this._mk(lead.concat([M, N]), true, a, b), A = a.data, B = b.data, C = out.data;
      for (let q = 0; q < batch; q++) mmNN(A, q * M * K, B, shared ? 0 : q * K * N, C, q * M * N, M, K, N);
      if (out.rg) this.tape.push(() => {
        const go = out.grad; if (!go) return;
        if (a.rg) { const ga = this.G(a); for (let q = 0; q < batch; q++) mmNT(go, q * M * N, B, shared ? 0 : q * K * N, ga, q * M * K, M, N, K); }
        if (b.rg) { const gb = this.G(b); for (let q = 0; q < batch; q++) mmTN(A, q * M * K, go, q * M * N, gb, shared ? 0 : q * K * N, K, M, N); }
      });
      return out;
    }
    /** Fused y = x . W + b over the last axis. W is [K,N], or [N,K] when opts.transposeW (used by the tied output head). b may be null. */
    linear(x, W, b, opts) {
      const tw = !!(opts && opts.transposeW), K = x.shape[x.shape.length - 1], N = tw ? W.shape[0] : W.shape[1];
      if ((tw ? W.shape[1] : W.shape[0]) !== K) throw new Error('linear: width mismatch [' + x.shape + '] . [' + W.shape + ']');
      const M = x.size / K, out = this._mk(x.shape.slice(0, -1).concat([N]), true, x, W); if (b && b.rg && this.recording) out.rg = true;
      const X = x.data, Wd = W.data, Y = out.data;
      if (tw) mmNT(X, 0, Wd, 0, Y, 0, M, K, N); else mmNN(X, 0, Wd, 0, Y, 0, M, K, N);
      if (b) { const Bd = b.data; for (let i = 0; i < M; i++) { const r = i * N; for (let j = 0; j < N; j++) Y[r + j] += Bd[j]; } }
      if (out.rg) this.tape.push(() => {
        const go = out.grad; if (!go) return;
        if (x.rg) { const gx = this.G(x); if (tw) mmNN(go, 0, Wd, 0, gx, 0, M, N, K); else mmNT(go, 0, Wd, 0, gx, 0, M, N, K); }
        if (W.rg) { const gw = this.G(W); if (tw) mmTN(go, 0, X, 0, gw, 0, N, M, K); else mmTN(X, 0, go, 0, gw, 0, K, M, N); }
        if (b && b.rg) { const gb = this.G(b); for (let i = 0; i < M; i++) { const r = i * N; for (let j = 0; j < N; j++) gb[j] += go[r + j]; } }
      });
      return out;
    }

    // ---- softmax family (always subtract the row max first, so huge logits cannot overflow)
    softmax(a) {
      const V = a.shape[a.shape.length - 1], rows = a.size / V, out = this._mk(a.shape, false, a), A = a.data, o = out.data;
      for (let r = 0; r < rows; r++) {
        const s = r * V; let mx = -Infinity; for (let j = 0; j < V; j++) if (A[s + j] > mx) mx = A[s + j];
        let sum = 0; for (let j = 0; j < V; j++) { const e = Math.exp(A[s + j] - mx); o[s + j] = e; sum += e; }
        const inv = 1 / sum; for (let j = 0; j < V; j++) o[s + j] *= inv;
      }
      if (out.rg) this.tape.push(() => {
        const go = out.grad; if (!go) return; const ga = this.G(a);
        for (let r = 0; r < rows; r++) { const s = r * V; let dot = 0; for (let j = 0; j < V; j++) dot += go[s + j] * o[s + j]; for (let j = 0; j < V; j++) ga[s + j] += o[s + j] * (go[s + j] - dot); }
      });
      return out;
    }
    logSoftmax(a) {
      const V = a.shape[a.shape.length - 1], rows = a.size / V, out = this._mk(a.shape, false, a), A = a.data, o = out.data;
      for (let r = 0; r < rows; r++) {
        const s = r * V; let mx = -Infinity; for (let j = 0; j < V; j++) if (A[s + j] > mx) mx = A[s + j];
        let sum = 0; for (let j = 0; j < V; j++) sum += Math.exp(A[s + j] - mx);
        const lse = mx + Math.log(sum); for (let j = 0; j < V; j++) o[s + j] = A[s + j] - lse;
      }
      if (out.rg) this.tape.push(() => {
        const go = out.grad; if (!go) return; const ga = this.G(a);
        for (let r = 0; r < rows; r++) { const s = r * V; let sg = 0; for (let j = 0; j < V; j++) sg += go[s + j]; for (let j = 0; j < V; j++) ga[s + j] += go[s + j] - Math.exp(o[s + j]) * sg; }
      });
      return out;
    }
    /** Mean negative log-likelihood of integer targets under softmax(logits). Targets equal to `ignore` (padding) are skipped. */
    crossEntropy(logits, targets, ignore) {
      if (ignore === undefined) ignore = -1;
      const V = logits.shape[logits.shape.length - 1], rows = logits.size / V, out = this._mk([1], false, logits), L = logits.data;
      let loss = 0, count = 0;
      for (let r = 0; r < rows; r++) {
        const t = targets[r]; if (t === ignore) continue;
        const s = r * V; let mx = -Infinity; for (let j = 0; j < V; j++) if (L[s + j] > mx) mx = L[s + j];
        let sum = 0; for (let j = 0; j < V; j++) sum += Math.exp(L[s + j] - mx);
        loss += mx + Math.log(sum) - L[s + t]; count++;
      }
      out.data[0] = count ? loss / count : 0;
      if (out.rg) this.tape.push(() => {
        if (!out.grad || !count) return; const gl = this.G(logits), k = out.grad[0] / count;
        for (let r = 0; r < rows; r++) {
          const t = targets[r]; if (t === ignore) continue;
          const s = r * V; let mx = -Infinity; for (let j = 0; j < V; j++) if (L[s + j] > mx) mx = L[s + j];
          let sum = 0; for (let j = 0; j < V; j++) sum += Math.exp(L[s + j] - mx);
          const inv = k / sum; for (let j = 0; j < V; j++) gl[s + j] += Math.exp(L[s + j] - mx) * inv;
          gl[s + t] -= k;
        }
      });
      out.aux = { count };
      return out;
    }
    layerNorm(x, gamma, beta, eps) {
      eps = eps === undefined ? 1e-5 : eps;
      const C = x.shape[x.shape.length - 1], rows = x.size / C, out = this._mk(x.shape, false, x, gamma);
      if (beta && beta.rg && this.recording) out.rg = true;
      const X = x.data, o = out.data, gm = gamma.data, bt = beta ? beta.data : null, means = this.alloc(rows, false), rstds = this.alloc(rows, false);
      for (let r = 0; r < rows; r++) {
        const s = r * C; let m = 0; for (let j = 0; j < C; j++) m += X[s + j]; m /= C;
        let v = 0; for (let j = 0; j < C; j++) { const d = X[s + j] - m; v += d * d; } v /= C;
        const rs = 1 / Math.sqrt(v + eps); means[r] = m; rstds[r] = rs;
        for (let j = 0; j < C; j++) o[s + j] = (X[s + j] - m) * rs * gm[j] + (bt ? bt[j] : 0);
      }
      if (out.rg) this.tape.push(() => {
        const go = out.grad; if (!go) return;
        const gx = x.rg ? this.G(x) : null, gg = gamma.rg ? this.G(gamma) : null, gb = beta && beta.rg ? this.G(beta) : null;
        for (let r = 0; r < rows; r++) {
          const s = r * C, m = means[r], rs = rstds[r]; let s1 = 0, s2 = 0;
          for (let j = 0; j < C; j++) { const xh = (X[s + j] - m) * rs, dxh = go[s + j] * gm[j]; s1 += dxh; s2 += dxh * xh; if (gg) gg[j] += go[s + j] * xh; if (gb) gb[j] += go[s + j]; }
          if (gx) { s1 /= C; s2 /= C; for (let j = 0; j < C; j++) { const xh = (X[s + j] - m) * rs; gx[s + j] += rs * (go[s + j] * gm[j] - s1 - xh * s2); } }
        }
      });
      return out;
    }
    /** Row gather: table [V,C], ids (integers) -> [...,C]. Backward scatter-adds into the table gradient. */
    embedding(table, ids, lead) {
      const C = table.shape[1], n = ids.length, out = this._mk((lead || [n]).concat([C]), false, table), T = table.data, o = out.data;
      for (let i = 0; i < n; i++) { const s = ids[i] * C, d = i * C; for (let j = 0; j < C; j++) o[d + j] = T[s + j]; }
      if (out.rg) this.tape.push(() => {
        if (!out.grad) return; const gt = this.G(table), go = out.grad;
        for (let i = 0; i < n; i++) { const s = ids[i] * C, d = i * C; for (let j = 0; j < C; j++) gt[s + j] += go[d + j]; }
      });
      return out;
    }
    /** Inverted dropout (scaled by 1/(1-p) in training). Uses the engine's seeded generator, so runs are reproducible. */
    dropout(a, p, training) {
      if (!training || !(p > 0)) return a;
      const n = a.size, out = this._mk(a.shape, false, a), mask = this.alloc(n, false), keep = 1 / (1 - p), rng = this.rng, A = a.data, o = out.data;
      for (let i = 0; i < n; i++) { const m = rng() < p ? 0 : keep; mask[i] = m; o[i] = A[i] * m; }
      if (out.rg) this.tape.push(() => { if (!out.grad) return; const ga = this.G(a), go = out.grad; for (let i = 0; i < n; i++) ga[i] += go[i] * mask[i]; });
      return out;
    }
    /**
     * Causal multi-head scaled dot-product attention, fused. qkv is [B,T,3C]: columns [0,C) queries, [C,2C) keys, [2C,3C) values,
     * head h owning columns h*hs..(h+1)*hs of each. Output [B,T,C]. opts.kmask (Uint8Array [B*T], 1 = real token) additionally hides
     * padded keys; opts.keepProbs stores the probabilities [B,H,T,T] in out.aux.probs (they are valid until the next reset()).
     */
    attention(qkv, H, opts) {
      const B = qkv.shape[0], T = qkv.shape[1], C3 = qkv.shape[2], C = C3 / 3, hs = C / H;
      if (C !== Math.floor(C) || hs !== Math.floor(hs)) throw new Error('attention: width must split into heads');
      const kmask = opts && opts.kmask, keep = !!(opts && opts.keepProbs), out = this._mk([B, T, C], true, qkv);
      const need = out.rg || keep, P = need ? this.alloc(B * H * T * T, true) : null, row = need ? null : new this.DT(T), scale = 1 / Math.sqrt(hs);
      const X = qkv.data, O = out.data;
      for (let b = 0; b < B; b++) for (let h = 0; h < H; h++) {
        const pb = (b * H + h) * T * T;
        for (let i = 0; i < T; i++) {
          const qo = (b * T + i) * C3 + h * hs, pr = need ? pb + i * T : 0, S = need ? P : row; let mx = -Infinity;
          for (let j = 0; j <= i; j++) {
            if (kmask && !kmask[b * T + j]) { S[pr + j] = -Infinity; continue; }
            const ko = (b * T + j) * C3 + C + h * hs; let s = 0; for (let d = 0; d < hs; d++) s += X[qo + d] * X[ko + d];
            s *= scale; S[pr + j] = s; if (s > mx) mx = s;
          }
          const oo = (b * T + i) * C + h * hs;
          if (mx === -Infinity) { for (let j = 0; j <= i; j++) S[pr + j] = 0; continue; }
          let sum = 0; for (let j = 0; j <= i; j++) { let e = S[pr + j] === -Infinity ? 0 : Math.exp(S[pr + j] - mx); if (e < 1e-30) e = 0; /* flush: keeps float32 probabilities out of the slow denormal range */ S[pr + j] = e; sum += e; }
          const inv = 1 / sum;
          for (let j = 0; j <= i; j++) {
            const p = S[pr + j] * inv; S[pr + j] = p; if (p === 0) continue;
            const vo = (b * T + j) * C3 + 2 * C + h * hs; for (let d = 0; d < hs; d++) O[oo + d] += p * X[vo + d];
          }
        }
      }
      if (keep) out.aux = { probs: P, B, H, T };
      if (out.rg) this.tape.push(() => {
        const go = out.grad; if (!go) return; const gq = this.G(qkv), dp = new this.DT(T);
        for (let b = 0; b < B; b++) for (let h = 0; h < H; h++) {
          const pb = (b * H + h) * T * T;
          for (let i = 0; i < T; i++) {
            const qo = (b * T + i) * C3 + h * hs, oo = (b * T + i) * C + h * hs, pr = pb + i * T; let dot = 0;
            for (let j = 0; j <= i; j++) {
              const vo = (b * T + j) * C3 + 2 * C + h * hs; let s = 0; for (let d = 0; d < hs; d++) s += go[oo + d] * X[vo + d];
              dp[j] = s; const p = P[pr + j]; dot += p * s;
              if (p !== 0) for (let d = 0; d < hs; d++) gq[vo + d] += p * go[oo + d];
            }
            for (let j = 0; j <= i; j++) {
              const p = P[pr + j]; if (p === 0) continue;
              const ds = p * (dp[j] - dot) * scale, ko = (b * T + j) * C3 + C + h * hs;
              for (let d = 0; d < hs; d++) { gq[qo + d] += ds * X[ko + d]; gq[ko + d] += ds * X[qo + d]; }
            }
          }
        }
      });
      return out;
    }
    /** Attention built from primitives (slice, reshape, permute, matmul, add, softmax); used to cross-check the fused op in the tests. */
    attentionComposed(qkv, H) {
      const B = qkv.shape[0], T = qkv.shape[1], C = qkv.shape[2] / 3, hs = C / H;
      const heads = (t) => this.permute(this.reshape(t, [B, T, H, hs]), [0, 2, 1, 3]);
      const q = heads(this.slice(qkv, 2, 0, C)), k = heads(this.slice(qkv, 2, C, 2 * C)), v = heads(this.slice(qkv, 2, 2 * C, 3 * C));
      let s = this.scale(this.matmul(q, this.transpose(k, 2, 3)), 1 / Math.sqrt(hs));
      const m = this.tensor([T, T]); for (let i = 0; i < T; i++) for (let j = i + 1; j < T; j++) m.data[i * T + j] = -1e9;
      s = this.add(s, m);
      const o = this.matmul(this.softmax(s), v);
      return this.reshape(this.permute(o, [0, 2, 1, 3]), [B, T, C]);
    }
  }

  const api = { Engine, Tensor, prod, kernels: { mmNN, mmNT, mmTN } };
  if (isNode) module.exports = api; else { g.Attend = g.Attend || {}; g.Attend.ad = api; }
})(typeof self !== 'undefined' ? self : this);
