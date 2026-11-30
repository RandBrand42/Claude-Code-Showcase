/* ATTEND - gpt.js : a decoder-only transformer (GPT) built from the ops in ad.js.
 * token + learned positional embeddings -> N pre-LayerNorm blocks (causal multi-head attention, GELU MLP, residual adds)
 * -> final LayerNorm -> output head (untied, or tied to the token embedding). Pure UMD: window.Attend.gpt. */
(function (g) {
  'use strict';
  const isNode = typeof module === 'object' && module.exports;
  const R = isNode ? require('./rand.js') : g.Attend.rand;

  const DEFAULTS = { vocab: 32, ctx: 32, dim: 48, heads: 4, layers: 2, tie: true, dropout: 0, mlp: 4 };
  const normCfg = (c) => Object.assign({}, DEFAULTS, c);

  /** Number of trainable scalars for a config (matches the built model exactly; the tests check this). */
  function countParams(cfg) {
    const c = normCfg(cfg), C = c.dim, F = c.mlp * C;
    const block = 2 * C + C * 3 * C + 3 * C + C * C + C + 2 * C + C * F + F + F * C + C;
    return c.vocab * C + c.ctx * C + c.layers * block + 2 * C + (c.tie ? 0 : C * c.vocab);
  }
  /** Approximate matmul FLOPs for one forward pass over `tokens` tokens: 2 per multiply-add. */
  function flopsForward(cfg, B) {
    const c = normCfg(cfg), C = c.dim, T = c.ctx, F = c.mlp * C;
    const perTok = c.layers * (2 * (C * 3 * C + C * C + C * F + F * C) + 2 * C * (T + 1)) + 2 * C * c.vocab;
    return perTok * B * T;
  }
  /** A training step is one forward plus a backward that costs about twice a forward. */
  const flopsPerStep = (cfg, B) => 3 * flopsForward(cfg, B);

  class GPT {
    constructor(eng, cfg, seed) {
      this.eng = eng; this.cfg = normCfg(cfg); const c = this.cfg;
      if (c.dim % c.heads) throw new Error('dim must be divisible by heads');
      const rn = R.normal(R.mulberry32(R.derive(seed === undefined ? 1 : seed, 'init')));
      this.params = []; this.byName = {};
      const add = (name, shape, init) => { const p = eng.param(shape, init, name); this.params.push(p); this.byName[name] = p; return p; };
      const nrm = (std) => () => rn() * std, C = c.dim, F = c.mlp * C, resid = 1 / Math.sqrt(2 * c.layers);
      add('wte', [c.vocab, C], nrm(0.1)); add('wpe', [c.ctx, C], nrm(0.1));
      for (let l = 0; l < c.layers; l++) {
        const p = 'h' + l + '.';
        add(p + 'ln1.g', [C], 1); add(p + 'ln1.b', [C], 0);
        add(p + 'qkv.w', [C, 3 * C], nrm(0.6 / Math.sqrt(C))); add(p + 'qkv.b', [3 * C], 0);
        add(p + 'proj.w', [C, C], nrm(0.6 * resid / Math.sqrt(C))); add(p + 'proj.b', [C], 0);
        add(p + 'ln2.g', [C], 1); add(p + 'ln2.b', [C], 0);
        add(p + 'fc.w', [C, F], nrm(0.6 / Math.sqrt(C))); add(p + 'fc.b', [F], 0);
        add(p + 'out.w', [F, C], nrm(0.6 * resid / Math.sqrt(F))); add(p + 'out.b', [C], 0);
      }
      add('lnf.g', [C], 1); add('lnf.b', [C], 0);
      if (!c.tie) add('head.w', [C, c.vocab], nrm(0.6 / Math.sqrt(C)));
      this.lastActs = null; this.lastAttn = null; this.posIdx = new Int32Array(c.ctx).map((_, i) => i);
    }
    get nParams() { let n = 0; for (const p of this.params) n += p.size; return n; }
    /** Parameter names grouped for the monitors: 'emb', 'h0'..'hN-1', 'head'. */
    groupOf(name) { if (name === 'wte' || name === 'wpe') return 'emb'; const m = /^h(\d+)\./.exec(name); return m ? 'h' + m[1] : 'head'; }
    /**
     * Forward pass. idx: Int32Array [B*T] of token ids. Returns logits [B,T,V].
     * opts: train (enable dropout), collect (copy attention probabilities into this.lastAttn), stats (record residual-stream RMS per
     * stage in this.lastActs), kmask (Uint8Array [B*T], 1 = real token).
     */
    forward(idx, B, T, opts) {
      opts = opts || {}; const e = this.eng, c = this.cfg, P = this.byName, train = !!opts.train, p = c.dropout;
      if (T > c.ctx) throw new Error('sequence longer than the context window');
      const collect = !!opts.collect, acts = opts.stats ? [] : null, attn = collect ? [] : null;
      const rms = (t) => { let s = 0; const d = t.data; for (let i = 0; i < d.length; i++) s += d[i] * d[i]; return Math.sqrt(s / d.length); };
      let x = e.add(e.embedding(P.wte, idx, [B, T]), e.embedding(P.wpe, this.posIdx.subarray(0, T), [T]));
      x = e.dropout(x, p, train); if (acts) acts.push(rms(x));
      for (let l = 0; l < c.layers; l++) {
        const q = 'h' + l + '.';
        let h = e.layerNorm(x, P[q + 'ln1.g'], P[q + 'ln1.b']);
        h = e.linear(h, P[q + 'qkv.w'], P[q + 'qkv.b']);
        h = e.attention(h, c.heads, { kmask: opts.kmask, keepProbs: collect });
        if (collect) attn.push(Float32Array.from(h.aux.probs));
        h = e.linear(h, P[q + 'proj.w'], P[q + 'proj.b']); h = e.dropout(h, p, train);
        x = e.add(x, h);
        h = e.layerNorm(x, P[q + 'ln2.g'], P[q + 'ln2.b']);
        h = e.gelu(e.linear(h, P[q + 'fc.w'], P[q + 'fc.b']));
        h = e.linear(h, P[q + 'out.w'], P[q + 'out.b']); h = e.dropout(h, p, train);
        x = e.add(x, h); if (acts) acts.push(rms(x));
      }
      x = e.layerNorm(x, P['lnf.g'], P['lnf.b']);
      const logits = c.tie ? e.linear(x, P.wte, null, { transposeW: true }) : e.linear(x, P['head.w'], null);
      this.lastActs = acts; this.lastAttn = attn;
      return logits;
    }
    /** Mean cross-entropy of targets (Int32Array [B*T], -1 = ignore) given idx. */
    loss(idx, targets, B, T, opts) { return this.eng.crossEntropy(this.forward(idx, B, T, opts), targets, -1); }
    /** Copy of all weights as Float64 arrays keyed by name (for tests and checkpoints). */
    snapshot() { const o = {}; for (const p of this.params) o[p.name] = Float64Array.from(p.data); return o; }
  }

  const api = { GPT, countParams, flopsForward, flopsPerStep, DEFAULTS, normCfg };
  if (isNode) module.exports = api; else { g.Attend = g.Attend || {}; g.Attend.gpt = api; }
})(typeof self !== 'undefined' ? self : this);
