/* ATTEND - train.js : the training loop (Trainer) and the message host that runs it inside a Web Worker or, as a fallback, on the main
 * thread (Host). The same code runs in both places and in node, and every random choice (init, batches, dropout, sampling) comes from a
 * seeded generator, so a seed fixes the whole run. Pure UMD: window.Attend.train / require('./train.js'). */
(function (g) {
  'use strict';
  const isNode = typeof module === 'object' && module.exports;
  const A = isNode ? null : g.Attend;
  const R = isNode ? require('./rand.js') : A.rand, AD = isNode ? require('./ad.js') : A.ad, GPTm = isNode ? require('./gpt.js') : A.gpt;
  const Optim = isNode ? require('./optim.js') : A.optim, Tok = isNode ? require('./tokenizer.js') : A.tokenizer, Corpus = isNode ? require('./corpus.js') : A.corpus;
  const Sample = isNode ? require('./sample.js') : A.sample, Ckpt = isNode ? require('./ckpt.js') : A.ckpt, An = isNode ? require('./analysis.js') : A.analysis;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  const DEFAULT_SPEC = {
    corpus: { id: 'arithmetic', maxOperand: 9, subtraction: false, chars: 40000, text: '' },
    tok: { kind: 'char', vocab: 300 },
    model: { layers: 2, heads: 2, dim: 32, ctx: 24, dropout: 0, tie: true },
    train: { seed: 1, lr: 0.006, batch: 32, warmup: 30, total: 1200, wd: 0.01, clip: 1, schedule: 'cosine', dtype: 'f32', evalEvery: 25 },
  };
  const merge = (a, b) => { const o = {}; for (const k of Object.keys(a)) o[k] = typeof a[k] === 'object' && a[k] && !Array.isArray(a[k]) ? Object.assign({}, a[k], (b && b[k]) || {}) : (b && b[k] !== undefined ? b[k] : a[k]); return o; };
  const fullSpec = (s) => merge(DEFAULT_SPEC, s || {});

  class Trainer {
    constructor(spec) { this.spec = fullSpec(spec); this.step = 0; this.ready = false; }
    /** Build corpus, tokenizer, data, baselines, model and optimiser. */
    setup() {
      const sp = this.spec, cs = sp.corpus, ts = sp.train, seed = ts.seed;
      const t0 = now(), corpus = Corpus.build(cs.id, { seed, chars: cs.chars, maxOperand: cs.maxOperand, subtraction: cs.subtraction, text: cs.text });
      this.corpus = corpus; this.tok = Tok.train(corpus.train + corpus.val, { kind: sp.tok.kind, vocabSize: sp.tok.vocab, byteFallback: false });
      this.trainIds = this.tok.encode(corpus.train); this.valIds = this.tok.encode(corpus.val);
      const ctx = sp.model.ctx;
      if (this.trainIds.length < ctx + 2) throw new Error('The training text is too short for a context of ' + ctx + ' tokens (' + this.trainIds.length + ' tokens). Paste more text or shorten the context.');
      this.cfg = GPTm.normCfg(Object.assign({}, sp.model, { vocab: this.tok.vocabSize }));
      this.eng = new AD.Engine({ dtype: ts.dtype, seed: R.derive(seed, 'dropout') });
      this.model = new GPTm.GPT(this.eng, this.cfg, seed);
      this.opt = new Optim.AdamW(this.model.params, { beta2: 0.95, weightDecay: ts.wd });
      this.dataRng = R.mulberry32(R.derive(seed, 'data')); this.genRng = R.mulberry32(R.derive(seed, 'sample'));
      this.base = An.baselines(this.trainIds, this.valIds, this.tok.vocabSize);
      this.step = 0; this.total = ts.total; this.lr = ts.lr; this.batch = ts.batch; this.setupMs = now() - t0; this.ready = true;
      this.mon = { every: 10 }; this.dec = null;
      return this.info();
    }
    tokStrings() { const out = []; for (let i = 0; i < this.tok.vocabSize; i++) out.push(this.tok.tokenText(i)); return out; }
    info() {
      const m = this.model, c = this.cfg, strs = this.tokStrings();
      const counts = new Float64Array(c.vocab); for (let i = 0; i < this.trainIds.length; i++) counts[this.trainIds[i]]++;
      return {
        params: m.nParams, flops: GPTm.flopsPerStep(c, this.batch), cfg: c, vocab: c.vocab, nTrain: this.trainIds.length, nVal: this.valIds.length, baselines: this.base,
        tokStrings: strs, tokClasses: strs.map(Corpus.classify), tokCounts: Array.from(counts), prompts: this.corpus.prompts, corpusId: this.corpus.id, corpusName: this.corpus.name,
        sample: this.corpus.train.slice(0, 400), tokenizer: this.tok.kind, setupMs: this.setupMs, groups: Array.from(new Set(m.params.map((p) => m.groupOf(p.name)))),
        // a few tokenised text samples so the UI can show how the text is split
        tokSample: Array.from(this.trainIds.subarray(0, 60)),
      };
    }
    nextBatch(B) {
      const T = this.cfg.ctx, N = this.trainIds.length, idx = new Int32Array(B * T), tg = new Int32Array(B * T), ids = this.trainIds;
      for (let b = 0; b < B; b++) { const s = Math.floor(this.dataRng() * (N - T - 1)); for (let t = 0; t < T; t++) { idx[b * T + t] = ids[s + t]; tg[b * T + t] = ids[s + t + 1]; } }
      return { idx, tg, B, T };
    }
    /** One optimisation step. Returns { step, loss, lr, gradNorm, mon? } (mon: per-stage residual RMS and per-group gradient norms, every few steps). */
    stepOnce() {
      const ts = this.spec.train, e = this.eng, m = this.model; e.reset(); e.zeroGrad(m.params);
      const { idx, tg, B, T } = this.nextBatch(this.batch), wantMon = this.step % this.mon.every === 0;
      const loss = m.loss(idx, tg, B, T, { train: true, stats: wantMon }), lossVal = loss.data[0]; e.backward(loss);
      let mon = null;
      if (wantMon) {
        const gs = {}; for (const p of m.params) { const k = m.groupOf(p.name); let s = 0; for (let i = 0; i < p.grad.length; i++) s += p.grad[i] * p.grad[i]; gs[k] = (gs[k] || 0) + s; }
        for (const k of Object.keys(gs)) gs[k] = Math.sqrt(gs[k]); mon = { act: m.lastActs, grad: gs };
      }
      const gn = Optim.clipGradNorm(m.params, ts.clip);
      const lr = Optim.lrAt(this.step, { lr: this.lr, warmup: ts.warmup, total: this.total, schedule: ts.schedule, minRatio: 0.1 });
      const ok = this.opt.step(lr); e.reset();
      this.step++;
      return { step: this.step, loss: lossVal, lr, gradNorm: gn, skipped: !ok, mon };
    }
    /** Validation loss over evenly spaced windows (dropout off). */
    evalVal(maxWin) {
      const T0 = this.cfg.ctx, ids = this.valIds, T = Math.min(T0, ids.length - 1); if (T < 2) return NaN;
      const stride = Math.max(1, Math.floor(T / 2)), nAll = Math.floor((ids.length - T - 1) / stride) + 1, nWin = Math.min(maxWin || 32, nAll), idx = new Int32Array(nWin * T), tg = new Int32Array(nWin * T);
      for (let b = 0; b < nWin; b++) { const s = nWin === 1 ? 0 : Math.floor(b * (ids.length - T - 1) / (nWin - 1)); for (let t = 0; t < T; t++) { idx[b * T + t] = ids[s + t]; tg[b * T + t] = ids[s + t + 1]; } }
      const e = this.eng; let v; e.noGrad(() => { e.reset(); v = this.model.loss(idx, tg, nWin, T, { train: false }).data[0]; e.reset(); }); return v;
    }
    /** Mean loss of the current weights on a training batch drawn from a throwaway generator (does not disturb the data stream). */
    // ---- generation, attention, embeddings, checks
    /** The KV cache holds keys and values computed with the weights of one particular step, so a new decoder is made whenever the weights have moved. */
    decoder() { if (!this.dec || this.decStep !== this.step) { this.dec = new Sample.KVDecoder(this.model); this.decStep = this.step; } return this.dec; }
    generateIds(promptIds, n, opts) { return Sample.generate(this.model, promptIds, n, opts, this.genRng, null, this.decoder()); }
    encode(s) { return this.tok.encode(s); }
    attention(prompt) {
      const ids = Array.from(this.tok.encode(prompt)), c = this.cfg; if (!ids.length) ids.push(0);
      const win = ids.slice(Math.max(0, ids.length - c.ctx)), T = win.length, e = this.eng, m = this.model; let probs;
      e.noGrad(() => { e.reset(); m.forward(Int32Array.from(win), 1, T, { collect: true }); probs = m.lastAttn.map((a) => Float32Array.from(a)); e.reset(); });
      return { ids: win, tokens: win.map((i) => this.tok.tokenText(i)), probs, T, H: c.heads, L: c.layers };
    }
    heads() { const used = []; const c = new Uint8Array(this.cfg.vocab); for (let i = 0; i < this.trainIds.length; i++) c[this.trainIds[i]] = 1; for (let i = 0; i < c.length; i++) if (c[i]) used.push(i); return An.analyseHeads(this.model, this.valIds.length > this.cfg.ctx ? this.valIds : this.trainIds, used); }
    embeddings() {
      const wte = this.model.byName.wte, V = this.cfg.vocab, C = this.cfg.dim, p = An.pca2(wte.data, V, C);
      return { xy: Float32Array.from(p.xy), explained: p.explained };
    }
    /** Score the model on the corpus's own task: held-out sums for arithmetic, otherwise rule-compliance of generated samples. */
    taskEval() {
      const id = this.corpus.id, tok = this.tok, rng = R.mulberry32(R.derive(this.spec.train.seed, 'task'));
      const greedy = { greedy: true }; const nl = tok.encode('\n');
      if (id === 'arithmetic') {
        const held = this.corpus.meta.heldOut.slice(0, 200); let ok = 0; const wrong = [];
        for (const p of held) {
          const prompt = tok.encode(p.a + p.op + p.b + '='), out = Sample.generate(this.model, prompt, 5, greedy, rng, null, this.decoder()), txt = tok.decode(out.map((o) => o.id)), ans = txt.split('\n')[0];
          if (ans === String(p.ans)) ok++; else if (wrong.length < 6) wrong.push(p.a + p.op + p.b + '=' + ans + '  (should be ' + p.ans + ')');
        }
        return { label: 'held-out sums correct', ok, total: held.length, wrong };
      }
      if (id === 'custom') return null;
      const out = Sample.generate(this.model, nl.length ? nl : [0], id === 'gazette' || id === 'recipes' ? 1200 : 600, { temperature: 0.8 }, rng, null, this.decoder()), txt = tok.decode(out.map((o) => o.id)), lines = txt.split('\n').slice(1, -1);
      const r = Corpus.check(id, lines.join('\n'), this.spec.train.seed); return r ? Object.assign({ wrong: [] }, r) : null;
    }
    checkpoint(withOpt) {
      const sp = this.spec; const extra = { step: this.step, total: this.total, rng: { data: this.dataRng.getState(), drop: this.eng.rng.getState(), gen: this.genRng.getState() }, lr: this.lr, batch: this.batch, spec: Object.assign({}, sp, { corpus: Object.assign({}, sp.corpus, { text: (sp.corpus.text || '').slice(0, 2000000) }) }) };
      return Ckpt.serialize({ cfg: this.cfg, tokenizer: this.tok.toJSON(), params: this.model.params, optimizer: withOpt === false ? null : this.opt.state(), extra });
    }
    /** Replace this trainer's weights (and, if present, optimiser state and step) from checkpoint bytes. The spec inside the checkpoint rebuilds the data. */
    static fromCheckpoint(bytes) {
      const ck = Ckpt.deserialize(bytes), t = new Trainer(ck.extra && ck.extra.spec ? ck.extra.spec : {}); t.setup();
      if (JSON.stringify(t.cfg) !== JSON.stringify(ck.cfg)) throw new Error('checkpoint model does not match the rebuilt data');
      Ckpt.applyWeights(t.model, ck); if (Ckpt.applyOptimizer(t.opt, t.model, ck)) { /* resumed */ }
      const ex = ck.extra || {}; t.step = ex.step || 0; t.total = ex.total || t.total; if (ex.lr) t.lr = ex.lr; if (ex.batch) t.batch = ex.batch;
      if (ex.rng) { t.dataRng.setState(ex.rng.data); t.eng.rng.setState(ex.rng.drop); t.genRng.setState(ex.rng.gen); }
      t.dec = null; return t;
    }
  }

  // ------------------------------------------------------------------------------------------------ message host
  /**
   * Host(post, opts) owns one Trainer and answers commands: handle({ id, cmd, args }) -> post({ id, ok, result } | { id, ok:false, error }).
   * Unsolicited events: { evt:'progress', ... }, { evt:'gen', gid, items, done }, { evt:'state', running }.
   */
  class Host {
    constructor(post, opts) {
      opts = opts || {}; this.post = post; this.sliceMs = opts.sliceMs || 45; this.tr = null; this.running = false; this.timer = null;
      this.maxSps = 0; this.lastEval = -1; this.spsEma = 0; this.gid = 0; this.genState = null; this.t0 = 0; this.stepsSince = 0;
    }
    _reply(id, ok, result, transfer) { this.post(ok ? { id, ok: true, result } : { id, ok: false, error: String(result && result.message || result) }, transfer); }
    handle(msg) {
      const { id, cmd, args } = msg;
      try {
        const fn = this['cmd_' + cmd]; if (!fn) throw new Error('unknown command ' + cmd);
        const r = fn.call(this, args || {}); if (r && r.__transfer) this._reply(id, true, r.value, r.__transfer); else this._reply(id, true, r);
      } catch (err) { this._reply(id, false, err); }
    }
    cmd_build(spec) { this.cmd_pause(); this.genState = null; this.tr = new Trainer(spec); const info = this.tr.setup(); this.lastEval = -1; this.spsEma = 0; return Object.assign(info, { step: 0, total: this.tr.total, lr: this.tr.lr, batch: this.tr.batch }); }
    cmd_loadCheckpoint(a) { this.cmd_pause(); this.genState = null; this.tr = Trainer.fromCheckpoint(a.bytes); this.lastEval = -1; return Object.assign(this.tr.info(), { step: this.tr.step, total: this.tr.total, lr: this.tr.lr, batch: this.tr.batch, spec: this.tr.spec }); }
    cmd_start() {
      const tr = this._need(); if (this.running) return { running: true };
      if (tr.step >= tr.total) tr.total = tr.step + 1000;
      this.running = true; this.t0 = now(); this.stepsSince = 0; this.post({ evt: 'state', running: true, total: tr.total }); this._schedule(0); return { running: true, total: tr.total };
    }
    cmd_pause() { this.running = false; if (this.timer) { clearTimeout(this.timer); this.timer = null; } if (this.tr) this.post({ evt: 'state', running: false }); return { running: false }; }
    cmd_set(a) {
      const tr = this._need();
      if (a.lr !== undefined) tr.lr = +a.lr; if (a.batch !== undefined) { tr.batch = Math.max(1, a.batch | 0); } if (a.total !== undefined) tr.total = Math.max(tr.step + 1, a.total | 0);
      if (a.maxSps !== undefined) this.maxSps = +a.maxSps || 0; if (a.evalEvery !== undefined) tr.spec.train.evalEvery = Math.max(1, a.evalEvery | 0);
      return { lr: tr.lr, batch: tr.batch, total: tr.total, flops: GPTm.flopsPerStep(tr.cfg, tr.batch) };
    }
    _need() { if (!this.tr || !this.tr.ready) throw new Error('no model built yet'); return this.tr; }
    _schedule(ms) { if (this.timer) clearTimeout(this.timer); this.timer = setTimeout(() => { this.timer = null; try { this._slice(); } catch (err) { this.running = false; this.post({ evt: 'error', message: String(err && err.message || err) }); this.post({ evt: 'state', running: false }); } }, ms); }
    _slice() {
      if (!this.running) return; const tr = this.tr, t0 = now(); const losses = [], lrs = []; let mon = null, vals = [], steps = 0, gn = 0;
      const every = tr.spec.train.evalEvery, minGap = this.maxSps > 0 ? 1000 / this.maxSps : 0; let wait = 0;
      if (this.lastEval < 0) { vals.push({ step: 0, loss: tr.evalVal() }); this.lastEval = 0; }
      while (this.running && now() - t0 < this.sliceMs && tr.step < tr.total) {
        const s0 = now(), r = tr.stepOnce(); losses.push(r.loss); lrs.push(r.lr); steps++; gn = r.gradNorm; if (r.mon) mon = { step: r.step, act: r.mon.act, grad: r.mon.grad };
        if (r.step % every === 0 || r.step >= tr.total) { vals.push({ step: r.step, loss: tr.evalVal() }); this.lastEval = r.step; }
        if (minGap) { const spent = now() - s0; if (spent < minGap) { wait = minGap - spent; break; } }
      }
      const dt = now() - t0, sps = steps && dt > 0 ? steps / ((dt - 0) / 1000) : 0; if (steps) this.spsEma = this.spsEma ? 0.7 * this.spsEma + 0.3 * sps : sps;
      const done = tr.step >= tr.total; if (done) this.running = false;
      this.post({ evt: 'progress', step: tr.step, total: tr.total, losses: Float32Array.from(losses), firstStep: tr.step - steps + 1, lr: lrs.length ? lrs[lrs.length - 1] : tr.lr, gradNorm: gn, vals, mon,
        sps: this.spsEma, tps: this.spsEma * tr.batch * tr.cfg.ctx, done });
      if (done) this.post({ evt: 'state', running: false, done: true });
      else if (this.running) this._schedule(wait);
    }
    // ---- analysis commands (run between training slices)
    cmd_generate(a) {
      const tr = this._need(); const gid = ++this.gid, ids = Array.from(tr.encode(a.prompt || '')), opts = a.opts || {}, n = Math.max(1, Math.min(a.n || 120, 600));
      const toks = ids.length ? ids : [0]; this.genState = { gid, toks, left: n, opts, step0: tr.step, promptLen: ids.length, rng: a.seed !== undefined ? R.mulberry32(a.seed >>> 0) : tr.genRng };
      this._genChunk(); return { gid, promptIds: ids, promptTokens: ids.map((i) => tr.tok.tokenText(i)) };
    }
    cmd_stopGenerate() { this.genState = null; return {}; }
    _genChunk() {
      const st = this.genState, tr = this.tr; if (!st) return; const items = []; try {
      if (st.step0 !== tr.step) { tr.dec = null; st.step0 = tr.step; } // weights moved: rebuild the cache so shading matches the weights in use
      const dec = tr.decoder(), k = Math.min(st.left, 6);
      for (let i = 0; i < k; i++) {
        const lg = dec.logitsFor(st.toks, 'half'), stp = Sample.pickToken(lg, st.opts, st.rng, st.toks, 8); st.toks.push(stp.id); st.left--;
        items.push({ id: stp.id, t: tr.tok.tokenText(stp.id), p: stp.p, alts: stp.alts.map((x) => ({ id: x.id, t: tr.tok.tokenText(x.id), p: x.p, adj: x.adj })) });
      }
      const done = st.left <= 0; this.post({ evt: 'gen', gid: st.gid, items, done }); if (done) this.genState = null; else setTimeout(() => { if (this.genState && this.genState.gid === st.gid) this._genChunk(); }, 0);
      } catch (err) { this.genState = null; this.post({ evt: 'gen', gid: st.gid, items: [], done: true, error: String(err && err.message || err) }); }
    }
    cmd_attention(a) { return this._need().attention(a.prompt || ''); }
    cmd_heads() { return this._need().heads(); }
    cmd_embeddings() { return this._need().embeddings(); }
    cmd_taskEval() { return this._need().taskEval(); }
    cmd_val() { return { loss: this._need().evalVal() }; }
    cmd_checkpoint(a) { const bytes = this._need().checkpoint(a.withOptimizer !== false); return { __transfer: [bytes.buffer], value: { bytes } }; }
    cmd_ping() { return { pong: true, t: now() }; }
  }

  const api = { Trainer, Host, DEFAULT_SPEC, fullSpec };
  if (isNode) module.exports = api; else { g.Attend = g.Attend || {}; g.Attend.train = api; }
})(typeof self !== 'undefined' ? self : this);
