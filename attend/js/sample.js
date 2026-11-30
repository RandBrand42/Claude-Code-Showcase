/* ATTEND - sample.js : incremental decoding with a KV cache, and the sampling strategies (greedy, temperature, top-k, top-p,
 * repetition penalty). The decoder is a separate, hand-written forward pass over the model's weights (no autodiff tape): it feeds one
 * token at a time and keeps every layer's keys and values, so a new token costs O(layers * T * C) instead of a full re-forward.
 * The tests prove its logits equal the full forward pass. Pure UMD: window.Attend.sample / require('./sample.js'). */
(function (g) {
  'use strict';
  const isNode = typeof module === 'object' && module.exports;

  class KVDecoder {
    constructor(model) {
      this.m = model; const c = model.cfg, C = c.dim; this.cfg = c; this.C = C; this.pos = 0; this.fed = [];
      this.K = []; this.V = []; for (let l = 0; l < c.layers; l++) { this.K.push(new Float64Array(c.ctx * C)); this.V.push(new Float64Array(c.ctx * C)); }
      this.x = new Float64Array(C); this.h = new Float64Array(C); this.qkv = new Float64Array(3 * C); this.att = new Float64Array(C);
      this.f = new Float64Array(c.mlp * C); this.sc = new Float64Array(c.ctx); this.logits = new Float64Array(c.vocab);
    }
    reset() { this.pos = 0; this.fed.length = 0; }
    _ln(src, dst, gm, bt) {
      const C = this.C; let m = 0; for (let i = 0; i < C; i++) m += src[i]; m /= C;
      let v = 0; for (let i = 0; i < C; i++) { const d = src[i] - m; v += d * d; } const rs = 1 / Math.sqrt(v / C + 1e-5);
      for (let i = 0; i < C; i++) dst[i] = (src[i] - m) * rs * gm[i] + bt[i];
    }
    /** y[0..n) = bias + x[0..k) . W[k,n]  (W row-major) */
    _lin(x, k, W, n, bias, y) { for (let j = 0; j < n; j++) y[j] = bias ? bias[j] : 0; for (let i = 0; i < k; i++) { const xi = x[i], r = i * n; for (let j = 0; j < n; j++) y[j] += xi * W[r + j]; } }
    /** Feed one token at the next position; returns the logits for the token after it (a reused buffer: copy it if you keep it). */
    step(tok) {
      const c = this.cfg, C = this.C, H = c.heads, hs = C / H, P = this.m.byName, pos = this.pos;
      if (pos >= c.ctx) throw new Error('KV cache is full');
      const wte = P.wte.data, wpe = P.wpe.data, x = this.x, h = this.h, qkv = this.qkv, att = this.att, f = this.f, sc = this.sc, sq = 1 / Math.sqrt(hs);
      for (let i = 0; i < C; i++) x[i] = wte[tok * C + i] + wpe[pos * C + i];
      for (let l = 0; l < c.layers; l++) {
        const q = 'h' + l + '.';
        this._ln(x, h, P[q + 'ln1.g'].data, P[q + 'ln1.b'].data);
        this._lin(h, C, P[q + 'qkv.w'].data, 3 * C, P[q + 'qkv.b'].data, qkv);
        const K = this.K[l], V = this.V[l]; for (let i = 0; i < C; i++) { K[pos * C + i] = qkv[C + i]; V[pos * C + i] = qkv[2 * C + i]; }
        att.fill(0);
        for (let hd = 0; hd < H; hd++) {
          const o = hd * hs; let mx = -Infinity;
          for (let j = 0; j <= pos; j++) { let s = 0; for (let d = 0; d < hs; d++) s += qkv[o + d] * K[j * C + o + d]; s *= sq; sc[j] = s; if (s > mx) mx = s; }
          let sum = 0; for (let j = 0; j <= pos; j++) { const e = Math.exp(sc[j] - mx); sc[j] = e; sum += e; }
          for (let j = 0; j <= pos; j++) { const p = sc[j] / sum; for (let d = 0; d < hs; d++) att[o + d] += p * V[j * C + o + d]; }
        }
        this._lin(att, C, P[q + 'proj.w'].data, C, P[q + 'proj.b'].data, h); for (let i = 0; i < C; i++) x[i] += h[i];
        this._ln(x, h, P[q + 'ln2.g'].data, P[q + 'ln2.b'].data);
        this._lin(h, C, P[q + 'fc.w'].data, c.mlp * C, P[q + 'fc.b'].data, f);
        for (let i = 0; i < f.length; i++) { const v = f[i]; f[i] = 0.5 * v * (1 + Math.tanh(0.7978845608028654 * (v + 0.044715 * v * v * v))); }
        this._lin(f, c.mlp * C, P[q + 'out.w'].data, C, P[q + 'out.b'].data, h); for (let i = 0; i < C; i++) x[i] += h[i];
      }
      this._ln(x, h, P['lnf.g'].data, P['lnf.b'].data);
      const lg = this.logits, V = c.vocab;
      if (c.tie) { for (let v = 0; v < V; v++) { let s = 0; const r = v * C; for (let i = 0; i < C; i++) s += h[i] * wte[r + i]; lg[v] = s; } }
      else this._lin(h, C, P['head.w'].data, V, null, lg);
      this.pos++; this.fed.push(tok);
      return lg;
    }
    /**
     * Logits for the token after `tokens`. The model sees at most ctx tokens, so a long history is windowed:
     *  mode 'exact' (default): the last ctx tokens, which is what a full re-forward of that window sees (the cache is rebuilt every step once full);
     *  mode 'half': when the window overflows, restart from the last ctx/2 tokens, so the next ctx/2 steps are incremental (used for generation).
     * Incremental whenever the cache already holds a prefix of the window.
     */
    logitsFor(tokens, mode) {
      const ctx = this.cfg.ctx, n = tokens.length;
      const prefixOk = (s) => { if (this.startAt !== s || this.fed.length > n - s) return false; for (let i = 0; i < this.fed.length; i++) if (this.fed[i] !== tokens[s + i]) return false; return true; };
      let start;
      if (mode === 'half') start = (this.startAt !== undefined && n - this.startAt <= ctx && prefixOk(this.startAt)) ? this.startAt : (n > ctx ? n - (ctx >> 1) : 0);
      else start = Math.max(0, n - ctx);
      if (!prefixOk(start)) { this.reset(); this.startAt = start; }
      let last = null; for (let i = this.fed.length; i < n - start; i++) last = this.step(tokens[start + i]);
      if (last === null && n > start) { this.reset(); this.startAt = start; for (let i = 0; i < n - start; i++) last = this.step(tokens[start + i]); }
      return last;
    }
  }

  // ------------------------------------------------------------------------------------------------ sampling
  /** Numerically stable softmax of a logit array into a new Float64Array. */
  function softmax(logits) {
    const n = logits.length, p = new Float64Array(n); let mx = -Infinity; for (let i = 0; i < n; i++) if (logits[i] > mx) mx = logits[i];
    let s = 0; for (let i = 0; i < n; i++) { const e = Math.exp(logits[i] - mx); p[i] = e; s += e; } for (let i = 0; i < n; i++) p[i] /= s; return p;
  }
  /**
   * The distribution a sampler actually draws from. opts: { temperature (default 1; <= 0 means greedy), topK (0 = off), topP (1 = off),
   * greedy, repetitionPenalty (1 = off), repetitionWindow }. recent: token ids seen so far (the penalty looks at the last repetitionWindow).
   */
  function adjustedProbs(logits, opts, recent) {
    opts = opts || {}; const n = logits.length, l = Float64Array.from(logits), pen = opts.repetitionPenalty || 1;
    if (pen !== 1 && recent && recent.length) {
      const seen = new Set(), w = opts.repetitionWindow || 64; for (let i = Math.max(0, recent.length - w); i < recent.length; i++) seen.add(recent[i]);
      for (const t of seen) if (t < n) l[t] = l[t] > 0 ? l[t] / pen : l[t] * pen;
    }
    const greedy = opts.greedy || !(opts.temperature > 0);
    if (greedy) { let b = 0; for (let i = 1; i < n; i++) if (l[i] > l[b]) b = i; const p = new Float64Array(n); p[b] = 1; return p; }
    const T = opts.temperature === undefined ? 1 : opts.temperature; for (let i = 0; i < n; i++) l[i] /= T;
    let p = softmax(l);
    const k = opts.topK | 0, tp = opts.topP === undefined ? 1 : opts.topP;
    if ((k > 0 && k < n) || tp < 1) {
      const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => p[b] - p[a] || a - b), keep = new Uint8Array(n); let cum = 0, cnt = 0;
      for (const i of order) {
        if (k > 0 && cnt >= k) break; if (tp < 1 && cnt > 0 && cum >= tp) break;
        keep[i] = 1; cum += p[i]; cnt++;
      }
      let s = 0; for (let i = 0; i < n; i++) { if (!keep[i]) p[i] = 0; s += p[i]; } for (let i = 0; i < n; i++) p[i] /= s;
    }
    return p;
  }
  function drawIndex(p, rng) { let u = rng(), c = 0, last = 0; for (let i = 0; i < p.length; i++) { if (p[i] > 0) { last = i; c += p[i]; if (u < c) return i; } } return last; }
  /** One decoding step: returns { id, p (the model's own probability of the chosen token), alts: top-n by model probability }. */
  function pickToken(logits, opts, rng, recent, nAlts) {
    const adj = adjustedProbs(logits, opts, recent), id = drawIndex(adj, rng), raw = softmax(logits), n = nAlts || 8;
    const order = Array.from({ length: raw.length }, (_, i) => i).sort((a, b) => raw[b] - raw[a] || a - b).slice(0, Math.min(n, raw.length));
    return { id, p: raw[id], alts: order.map((i) => ({ id: i, p: raw[i], adj: adj[i] })) };
  }
  /** Generate n tokens after promptIds with the KV-cache decoder. Returns [{ id, p, alts }]; onToken(step) is called for each. */
  function generate(model, promptIds, n, opts, rng, onToken, dec) {
    dec = dec || new KVDecoder(model); const toks = Array.from(promptIds), out = [];
    if (!toks.length) toks.push(0);
    for (let i = 0; i < n; i++) {
      const lg = dec.logitsFor(toks, (opts && opts.slide) || 'half'), st = pickToken(lg, opts, rng, toks, opts && opts.alts); toks.push(st.id); out.push(st); if (onToken) onToken(st, i);
    }
    return out;
  }

  const api = { KVDecoder, softmax, adjustedProbs, drawIndex, pickToken, generate };
  if (isNode) module.exports = api; else { g.Attend = g.Attend || {}; g.Attend.sample = api; }
})(typeof self !== 'undefined' ? self : this);
