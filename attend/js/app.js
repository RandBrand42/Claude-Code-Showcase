/* ATTEND - app.js : the interface. Builds the model in the training worker (main-thread fallback), then wires the model builder,
 * training controls, loss chart, text generation with per-token probabilities, the attention visualiser, head labels, embeddings,
 * monitors and the maths panel. All data is generated; nothing leaves the page. */
(function () {
  'use strict';
  const A = window.Attend, GPT = A.gpt, Corpus = A.corpus, Ch = A.charts, Vz = A.attnviz, Maths = A.maths, An = A.analysis;
  const $ = (id) => document.getElementById(id);
  const esc = Vz.esc, glyph = Vz.glyph;
  const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } } };
  const params = new URLSearchParams(location.search);

  // ------------------------------------------------------------------------------------------------ presets
  const SAMPLE_TEXT = (function () { const a = Corpus.build('gazette', { seed: 3, chars: 4200 }).train, b = Corpus.build('recipes', { seed: 3, chars: 2600 }).train; return (a + '\n' + b).trim() + '\n'; })();
  const PRESETS = [
    { id: 'quick', name: 'Tiny arithmetic - fast (~1 min)', blurb: 'Sums of two digits 0-9. The quickest way to watch a transformer learn a rule.', corpus: { id: 'arithmetic', maxOperand: 9, subtraction: false }, tok: { kind: 'char' }, model: { layers: 2, heads: 2, dim: 32, ctx: 24, dropout: 0, tie: true }, train: { lr: 0.006, batch: 32, total: 500, warmup: 25, evalEvery: 20 }, tab: 'gen' },
    { id: 'arith2', name: 'Arithmetic to 49 (~4 min)', blurb: 'Larger sums. Held-out accuracy stays low for a long time: memorising is easier than carrying.', corpus: { id: 'arithmetic', maxOperand: 49, subtraction: false }, tok: { kind: 'char' }, model: { layers: 2, heads: 4, dim: 48, ctx: 24, dropout: 0, tie: true }, train: { lr: 0.004, batch: 24, total: 1500, warmup: 60, evalEvery: 50 } },
    { id: 'gazette', name: 'Town gazette (~2 min)', blurb: 'Invented news sentences from a small grammar. Watch it go from noise to names, towns and plausible clauses.', corpus: { id: 'gazette' }, tok: { kind: 'char' }, model: { layers: 2, heads: 4, dim: 48, ctx: 48, dropout: 0, tie: true }, train: { lr: 0.006, batch: 12, total: 500, warmup: 30, evalEvery: 20 } },
    { id: 'brackets', name: 'Brackets (~1 min)', blurb: 'Balanced ()[]{} strings. A closing bracket must match its opener, so attention has to find it.', corpus: { id: 'brackets' }, tok: { kind: 'char' }, model: { layers: 2, heads: 2, dim: 32, ctx: 24, dropout: 0, tie: true }, train: { lr: 0.007, batch: 24, total: 600, warmup: 30, evalEvery: 20 } },
    { id: 'palindromes', name: 'Palindromes (~1 min)', blurb: 'Lines like abc|cba. After the bar each letter copies a mirrored position: look for the anti-diagonal.', corpus: { id: 'palindromes' }, tok: { kind: 'char' }, model: { layers: 2, heads: 4, dim: 32, ctx: 16, dropout: 0, tie: true }, train: { lr: 0.01, batch: 32, total: 500, warmup: 25, evalEvery: 20 } },
    { id: 'recipes', name: 'Recipe cards (~2 min)', blurb: 'Titles, serving lines, ingredient lists and numbered steps: structure over several lines.', corpus: { id: 'recipes' }, tok: { kind: 'char' }, model: { layers: 2, heads: 4, dim: 48, ctx: 64, dropout: 0, tie: true }, train: { lr: 0.005, batch: 8, total: 800, warmup: 40, evalEvery: 25 } },
    { id: 'chess', name: 'Chess moves (~2 min)', blurb: 'Random games in coordinate notation. It learns the geometry of the board, not strategy.', corpus: { id: 'chess' }, tok: { kind: 'char' }, model: { layers: 2, heads: 4, dim: 48, ctx: 64, dropout: 0, tie: true }, train: { lr: 0.005, batch: 8, total: 800, warmup: 40, evalEvery: 25 } },
    { id: 'custom', name: 'Your own text, BPE (~2 min)', blurb: 'Paste any text. A byte-pair tokenizer is trained on it first.', corpus: { id: 'custom', text: SAMPLE_TEXT }, tok: { kind: 'bpe', vocab: 280 }, model: { layers: 2, heads: 4, dim: 48, ctx: 48, dropout: 0.1, tie: true }, train: { lr: 0.004, batch: 12, total: 800, warmup: 40, evalEvery: 25 } },
  ];

  // ------------------------------------------------------------------------------------------------ state
  const S = {
    backend: null, info: null, built: null, builtKey: '', running: false, step: 0, total: 0, sps: 0, tps: 0, lastLr: 0, lastGn: 0, tab: 'gen', block: 'attn', preset: 'quick',
    mon: { act: [], grad: {} }, gen: null, genBusy: false, attn: null, heads: null, emb: null, task: null, busy: { attn: false, heads: false, emb: false }, last: { attn: 0, heads: 0, emb: 0, maths: 0 },
    theme: 'dark', building: false, bestVal: Infinity, lastVal: null, shownDone: false,
  };

  // ------------------------------------------------------------------------------------------------ small UI helpers
  let toastTimer = 0;
  function toast(msg, bad, ms) { const t = $('toast'); t.textContent = msg; t.classList.toggle('bad', !!bad); t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), ms || 3600); }
  const fmtN = (v) => Maths.n(v), fmtI = (v) => Math.round(v).toLocaleString('en-US');
  const bytesFmt = (b) => (b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : b >= 1e3 ? (b / 1e3).toFixed(0) + ' kB' : b + ' B');
  function fill(input) { const mn = +input.min, mx = +input.max; input.style.setProperty('--fill', ((+input.value - mn) / ((mx - mn) || 1) * 100) + '%'); }

  function mkSlider(host, o) {
    const w = document.createElement('div'); w.className = 'ctl';
    w.innerHTML = '<div class="cl"><label for="' + o.id + '">' + o.label + '</label><output id="' + o.id + 'Out" for="' + o.id + '"></output></div><input type="range" id="' + o.id + '">' + (o.sub ? '<div class="sub">' + o.sub + '</div>' : '');
    host.appendChild(w);
    const inp = w.querySelector('input'), out = w.querySelector('output'), list = o.list;
    inp.min = list ? 0 : o.min; inp.max = list ? list.length - 1 : o.max; inp.step = list ? 1 : (o.step || 1);
    const fmtv = o.fmt || ((v) => String(v));
    const api = {
      el: inp, wrap: w,
      get() { if (o.toVal) return o.toVal(+inp.value); return list ? list[+inp.value] : +inp.value; },
      set(v, silent) { const l = o.list || list; if (o.fromVal) inp.value = o.fromVal(v); else if (l) { let b = 0, bd = Infinity; l.forEach((x, i) => { const d = Math.abs(x - v); if (d < bd) { bd = d; b = i; } }); inp.value = b; } else inp.value = v; fill(inp); out.textContent = fmtv(api.get()); if (!silent && o.onChange) o.onChange(api.get(), false); },
      setList(l) { /* replace allowed values, keep nearest */ const cur = api.get(); o.list = l; inp.max = l.length - 1; api.list = l; let b = 0, bd = Infinity; l.forEach((x, i) => { const d = Math.abs(x - cur); if (d < bd) { bd = d; b = i; } }); inp.value = b; fill(inp); out.textContent = fmtv(l[b]); },
    };
    api.get = function () { const l = o.list || list; if (o.toVal) return o.toVal(+inp.value); return l ? l[+inp.value] : +inp.value; };
    inp.addEventListener('input', () => { fill(inp); out.textContent = fmtv(api.get()); if (o.onChange) o.onChange(api.get(), true); });
    return api;
  }
  function mkCheck(host, id, label, value, onChange) {
    const l = document.createElement('label'); l.className = 'check'; l.innerHTML = '<input type="checkbox" id="' + id + '"><span>' + label + '</span>'; host.appendChild(l);
    const i = l.querySelector('input'); i.checked = !!value; i.addEventListener('change', () => onChange && onChange(i.checked)); return { el: i, get: () => i.checked, set: (v) => { i.checked = !!v; } };
  }

  // ------------------------------------------------------------------------------------------------ theme
  function setTheme(t, save) {
    S.theme = t; document.documentElement.dataset.theme = t; if (save !== false) store.set('attend-theme', t);
    const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = t === 'light' ? '#eceff6' : '#0c0f18';
    if (S.ready) { redrawAll(true); }
  }
  (function () { const saved = store.get('attend-theme'); S.theme = saved === 'light' || saved === 'dark' ? saved : (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'); document.documentElement.dataset.theme = S.theme; const mq = window.matchMedia && matchMedia('(prefers-color-scheme: light)'); if (mq && mq.addEventListener) mq.addEventListener('change', (e) => { if (!store.get('attend-theme')) setTheme(e.matches ? 'light' : 'dark', false); }); })();

  // ------------------------------------------------------------------------------------------------ controls
  const K = {}; // control registry
  function buildControls() {
    // presets and corpus
    const ps = $('presetSel'); PRESETS.forEach((p) => { const o = document.createElement('option'); o.value = p.id; o.textContent = p.name; ps.appendChild(o); }); const oc = document.createElement('option'); oc.value = '_custom'; oc.textContent = 'Custom settings'; oc.hidden = true; ps.appendChild(oc);
    const cs = $('corpusSel'); Corpus.LIST.forEach((c) => { const o = document.createElement('option'); o.value = c.id; o.textContent = c.name; cs.appendChild(o); });
    // model
    const mh = $('modelCtl');
    K.layers = mkSlider(mh, { id: 'cLayers', label: 'Layers', min: 1, max: 6, step: 1, value: 2, onChange: modelChanged });
    K.dim = mkSlider(mh, { id: 'cDim', label: 'Width (embedding size)', list: [16, 24, 32, 48, 64, 96, 128], onChange: () => { syncHeadChoices(); modelChanged(); } });
    K.heads = mkSlider(mh, { id: 'cHeads', label: 'Attention heads', list: [1, 2, 4], onChange: modelChanged });
    K.ctx = mkSlider(mh, { id: 'cCtx', label: 'Context length (tokens)', list: [8, 12, 16, 24, 32, 48, 64, 96, 128], onChange: modelChanged });
    K.dropout = mkSlider(mh, { id: 'cDrop', label: 'Dropout', min: 0, max: 0.3, step: 0.05, fmt: (v) => v.toFixed(2), onChange: modelChanged });
    K.tie = mkCheck(mh, 'cTie', 'Tie the output head to the token embedding', true, modelChanged);
    // training
    const th = $('trainCtl');
    K.lr = mkSlider(th, { id: 'cLr', label: 'Learning rate', min: 0, max: 1000, step: 1, fmt: (v) => v.toExponential(1).replace('e-', 'e-'), toVal: (p) => Math.pow(10, -4 + (p / 1000) * (Math.log10(0.03) + 4)), fromVal: (v) => Math.round((Math.log10(v) + 4) / (Math.log10(0.03) + 4) * 1000), onChange: (v, live) => { if (S.info) S.backend.call('set', { lr: v }).catch(() => {}); } });
    K.batch = mkSlider(th, { id: 'cBatch', label: 'Batch size (sequences)', list: [1, 2, 4, 8, 12, 16, 24, 32, 48, 64], onChange: (v) => { if (S.info) S.backend.call('set', { batch: v }).then((r) => { S.info.flops = r.flops; updateCounts(); renderMaths(true); }).catch(() => {}); updateCounts(); } });
    K.total = mkSlider(th, { id: 'cTotal', label: 'Training steps', list: [200, 300, 400, 500, 600, 800, 1000, 1500, 2000, 3000, 5000, 10000], fmt: fmtI, onChange: (v) => { if (S.info) S.backend.call('set', { total: v }).then((r) => { S.total = r.total; setStatus(); }).catch(() => {}); } });
    K.sps = mkSlider(th, { id: 'cSps', label: 'Speed limit (steps per second)', list: [0, 20, 10, 5, 2, 1], fmt: (v) => (v ? v + ' / s' : 'unlimited'), sub: 'slow it down to watch individual updates', onChange: (v) => { if (S.info) S.backend.call('set', { maxSps: v }).catch(() => {}); } });
    const sd = document.createElement('div'); sd.className = 'f'; sd.innerHTML = '<label for="cSeed">Seed <b>fixes the whole run</b></label><input type="number" id="cSeed" min="0" max="999999" value="1">'; th.appendChild(sd); K.seed = $('cSeed'); K.seed.addEventListener('input', modelChanged);
    // generation
    const gh = $('genCtl');
    K.temp = mkSlider(gh, { id: 'gTemp', label: 'Temperature', min: 0, max: 2, step: 0.05, fmt: (v) => (v === 0 ? 'greedy' : v.toFixed(2)) });
    K.topk = mkSlider(gh, { id: 'gTopk', label: 'Top-k', min: 0, max: 40, step: 1, fmt: (v) => (v ? String(v) : 'off') });
    K.topp = mkSlider(gh, { id: 'gTopp', label: 'Top-p (nucleus)', min: 0.1, max: 1, step: 0.05, fmt: (v) => (v >= 1 ? 'off' : v.toFixed(2)) });
    K.rep = mkSlider(gh, { id: 'gRep', label: 'Repetition penalty', min: 1, max: 2, step: 0.05, fmt: (v) => (v <= 1 ? 'off' : v.toFixed(2)) });
    K.len = mkSlider(gh, { id: 'gLen', label: 'Length (tokens)', min: 10, max: 400, step: 10 });
    K.temp.set(0.8, true); K.topk.set(0, true); K.topp.set(1, true); K.rep.set(1, true); K.len.set(80, true); for (const k of ['temp', 'topk', 'topp', 'rep', 'len']) { const a = K[k]; a.set(a.get(), true); }
  }
  function syncHeadChoices() {
    const dim = K.dim.get(), all = [1, 2, 3, 4, 6, 8], ok = all.filter((h) => dim % h === 0 && dim / h >= 4); K.heads.setList(ok);
  }
  function setCorpusOpts() {
    const id = $('corpusSel').value, host = $('corpusOpts'), o = (S.preset_corpus || {}); host.innerHTML = '';
    $('corpusBlurb').textContent = (Corpus.LIST.find((c) => c.id === id) || {}).blurb || '';
    if (id === 'arithmetic') {
      const f = document.createElement('div'); f.className = 'f'; f.innerHTML = '<label for="cOp">Largest operand</label><select id="cOp">' + [9, 19, 29, 49, 99].map((v) => '<option value="' + v + '">' + v + '</option>').join('') + '</select>'; host.appendChild(f);
      K.op = $('cOp'); K.op.value = String(o.maxOperand || 9); K.op.addEventListener('change', modelChanged);
      K.sub = mkCheck(host, 'cSub', 'Include subtraction', !!o.subtraction, modelChanged);
    } else if (id === 'custom') {
      const f = document.createElement('div'); f.className = 'f'; f.innerHTML = '<label for="cText">Your text <b id="cTextLen"></b></label><textarea id="cText" spellcheck="false" placeholder="Paste text here (a few kilobytes or more)"></textarea>'; host.appendChild(f);
      K.text = $('cText'); K.text.value = o.text !== undefined ? o.text : (S.customText || SAMPLE_TEXT); const upd = () => { $('cTextLen').textContent = fmtI(K.text.value.length) + ' chars'; S.customText = K.text.value; }; upd(); K.text.addEventListener('input', () => { upd(); modelChanged(); });
    }
  }
  function updateVocabField() { const bpe = $('tokSel').value === 'bpe'; $('vocabField').style.display = bpe ? '' : 'none'; $('vocabVal').textContent = $('vocabIn').value; fill($('vocabIn')); }

  /** Read every control into a build spec. */
  function readSpec() {
    const cid = $('corpusSel').value, corpus = { id: cid, chars: 40000 };
    if (cid === 'arithmetic') { corpus.maxOperand = +(K.op ? K.op.value : 9); corpus.subtraction = K.sub ? K.sub.get() : false; }
    if (cid === 'custom') corpus.text = K.text ? K.text.value : '';
    return {
      corpus, tok: { kind: $('tokSel').value, vocab: +$('vocabIn').value },
      model: { layers: K.layers.get(), heads: K.heads.get(), dim: K.dim.get(), ctx: K.ctx.get(), dropout: K.dropout.get(), tie: K.tie.get() },
      train: { seed: Math.max(0, Math.floor(+K.seed.value || 0)), lr: K.lr.get(), batch: K.batch.get(), total: K.total.get(), warmup: Math.min(60, Math.round(K.total.get() / 15)), wd: 0.01, clip: 1, schedule: 'cosine', dtype: 'f32', evalEvery: (PRESETS.find((p) => p.id === S.preset) || {}).train ? PRESETS.find((p) => p.id === S.preset).train.evalEvery || 25 : 25 },
    };
  }
  const specKey = (s) => JSON.stringify({ c: s.corpus, t: s.tok, m: s.model, s: s.train.seed });
  function loadSpec(sp) {
    $('corpusSel').value = sp.corpus.id; S.preset_corpus = sp.corpus; setCorpusOpts();
    $('tokSel').value = sp.tok.kind; if (sp.tok.vocab) $('vocabIn').value = sp.tok.vocab; updateVocabField();
    K.dim.set(sp.model.dim, true); syncHeadChoices(); K.layers.set(sp.model.layers, true); K.heads.set(sp.model.heads, true); K.ctx.set(sp.model.ctx, true); K.dropout.set(sp.model.dropout || 0, true); K.tie.set(sp.model.tie !== false);
    K.lr.set(sp.train.lr, true); K.batch.set(sp.train.batch, true); K.total.set(sp.train.total, true); K.sps.set(0, true); K.seed.value = sp.train.seed === undefined ? 1 : sp.train.seed;
    updateCounts();
  }
  function modelChanged() {
    updateCounts();
    const d = S.builtKey && specKey(readSpec()) !== S.builtKey; $('dirtyPill').hidden = !d; $('applyBtn').disabled = !d;
    if (d && $('presetSel').value !== '_custom') { $('presetSel').value = '_custom'; }
  }
  function updateCounts() {
    const m = readSpec(), V = S.info ? S.info.vocab : (m.tok.kind === 'bpe' ? m.tok.vocab : 40), cfg = Object.assign({}, m.model, { vocab: V });
    const np = GPT.countParams(cfg), fl = GPT.flopsPerStep(cfg, m.train.batch);
    $('paramCount').textContent = fmtN(np); $('flopCount').textContent = fmtN(fl); $('memCount').textContent = bytesFmt(np * 24);
    $('paramCount').title = fmtI(np) + ' parameters'; $('flopCount').title = fmtI(fl) + ' floating point operations per training step';
  }

  // ------------------------------------------------------------------------------------------------ build / reset
  async function build(opts) {
    if (S.building) return; S.building = true; const spec = readSpec(); $('applyBtn').disabled = true; setLed(false);
    try {
      document.body.classList.add('building');
      const info = await S.backend.call('build', spec);
      S.info = info; S.built = spec; S.builtKey = specKey(spec); S.step = 0; S.total = info.total; S.running = false; S.bestVal = Infinity; S.lastVal = null; S.shownDone = false; S.task = null; S.heads = null; S.attn = null; S.gen = null;
      S.mon = { act: [], grad: {} }; lossChart.reset(info.baselines, info.vocab); S.lastLr = info.lr; S.lastGn = 0;
      $('dirtyPill').hidden = true; $('applyBtn').disabled = true; afterBuild(); if (opts && opts.toast) toast(opts.toast);
    } catch (e) { toast('Could not build the model: ' + e.message, true, 6000); $('applyBtn').disabled = false; }
    finally { S.building = false; document.body.classList.remove('building'); }
  }
  function afterBuild() {
    const i = S.info, sp = S.built; updateCounts(); setStatus(); setRunUi();
    const bl = i.baselines;
    $('dataKv').innerHTML = '<dt>tokens (train / val)</dt><dd>' + fmtI(i.nTrain) + ' / ' + fmtI(i.nVal) + '</dd><dt>vocabulary</dt><dd>' + i.vocab + (i.tokenizer === 'bpe' ? ' (BPE)' : ' (chars)') + '</dd><dt>uniform guess</dt><dd>' + Math.log(i.vocab).toFixed(2) + ' nats</dd><dt>unigram / bigram</dt><dd>' + bl.unigram.toFixed(2) + ' / ' + bl.bigram.toFixed(2) + '</dd>';
    const chips = $('promptChips'); chips.innerHTML = ''; (i.prompts || []).forEach((p) => { if (!p) return; const b = document.createElement('button'); b.type = 'button'; b.textContent = glyph(p).replace(/·/g, ' ').replace(/↵/g, '\\n'); b.title = 'Use as the prompt'; b.addEventListener('click', () => { $('genPrompt').value = p; generate(); }); chips.appendChild(b); });
    $('genPrompt').value = (i.prompts && i.prompts[0]) || ''; $('genOut').innerHTML = '<span class="ph">Generated text appears here, one token at a time. Shading shows how sure the model was: bright is confident, dim was a gamble. Click any token to see what else it considered.</span>'; $('genPop').hidden = true; $('taskLine').innerHTML = taskPlaceholder();
    $('attnPrompt').value = escNl(defaultAttnPrompt()); $('lossEmpty').classList.remove('gone'); $('lossHint').textContent = (PRESETS.find((p) => p.id === S.preset) || {}).blurb || 'Press Train to start learning.';
    renderArch(); renderMaths(true); renderChips(); drawMonitors(); refreshAttention(true); setBlurbs();
    $('sEngine').textContent = S.backend.mode === 'worker' ? 'worker thread' : 'main thread';
    if (S.tab === 'heads') refreshHeads(true); if (S.tab === 'emb') refreshEmb(true);
  }
  function setBlurbs() { const p = PRESETS.find((x) => x.id === S.preset); $('lossSub').textContent = 'cross-entropy, nats per token' + (S.info ? '  -  ' + S.info.corpusName : ''); }
  const BS_N = String.fromCharCode(92) + 'n', LF = String.fromCharCode(10);
  const escNl = (s) => s.split(LF).join(BS_N), unescNl = (s) => s.split(BS_N).join(LF);
  function defaultAttnPrompt() {
    const i = S.info, n = Math.min(i.cfg.ctx, 32); let s = '', k = 0; const strs = i.tokStrings;
    for (const id of i.tokSample) { if (k >= n) break; s += strs[id]; k++; }
    return s;
  }
  function taskPlaceholder() { const id = S.info && S.info.corpusId; return id === 'custom' ? '<span>Your own text has no checker: read the samples.</span>' : '<span>Score the model on this corpus\'s own rules after some training.</span> <button class="btn ghost" id="taskBtn" type="button" style="height:26px;padding:0 10px">Evaluate</button>'; }

  // ------------------------------------------------------------------------------------------------ run / pause
  function setLed(on) { $('led').classList.toggle('on', on); }
  function setRunUi() { $('runBtn').classList.toggle('on', S.running); $('runTxt').textContent = S.running ? 'Pause' : (S.step > 0 && S.step < S.total ? 'Resume' : (S.step >= S.total && S.step > 0 ? 'Train more' : 'Train')); setLed(S.running); }
  async function toggleRun() {
    if (S.building) return;
    try {
      if (S.running) { await S.backend.call('pause'); return; }
      if (!S.info || !$('applyBtn').disabled) await build();
      if (!S.info) return;
      const r = await S.backend.call('start'); if (r && r.total) S.total = r.total; S.running = true; $('lossEmpty').classList.add('gone'); setRunUi(); setStatus();
      if (S.step >= S.total || S.shownDone) S.shownDone = false;
    } catch (e) { toast(e.message, true); }
  }
  function setStatus() { $('sStep').textContent = fmtI(S.step); $('sTotal').textContent = '/ ' + fmtI(S.total); $('sSps').textContent = S.sps >= 10 ? S.sps.toFixed(0) : S.sps.toFixed(1); $('sTps').textContent = S.tps >= 1000 ? (S.tps / 1000).toFixed(1) + 'k' : Math.round(S.tps); $('progBar').style.width = S.total ? Math.min(100, S.step / S.total * 100) + '%' : '0'; }

  // ------------------------------------------------------------------------------------------------ progress events
  function onProgress(m) {
    S.step = m.step; S.total = m.total; S.sps = m.sps; S.tps = m.tps; S.lastLr = m.lr; if (m.gradNorm) S.lastGn = m.gradNorm;
    if (m.losses.length) { lossChart.add(m.firstStep, m.losses); $('lossEmpty').classList.add('gone'); }
    for (const v of m.vals) { lossChart.addVal(v); if (v.step > 0) { S.lastVal = v.loss; S.bestVal = Math.min(S.bestVal, v.loss); } }
    if (m.mon) { const t = m.mon.step; (m.mon.act || []).forEach((v, i) => { (S.mon.act[i] = S.mon.act[i] || []).push([t, v]); }); for (const k of Object.keys(m.mon.grad)) (S.mon.grad[k] = S.mon.grad[k] || []).push([t, m.mon.grad[k]]); }
    setStatus(); renderChips(); lossChart.draw();
    const now = performance.now();
    if (S.tab === 'attn' && now - S.last.attn > 1100) refreshAttention(); if (S.tab === 'heads' && now - S.last.heads > 2500) refreshHeads(); if (S.tab === 'emb' && now - S.last.emb > 2200) refreshEmb(); if (S.tab === 'mon') drawMonitors();
    if ((S.block === 'opt' || S.block === 'loss') && now - S.last.maths > 800) { S.last.maths = now; renderMaths(true); }
    if (m.done) onDone();
  }
  async function onDone() {
    S.running = false; setRunUi(); S.shownDone = true; renderMaths(true);
    toast('Training finished at step ' + fmtI(S.step) + ': validation loss ' + (S.lastVal !== null ? S.lastVal.toFixed(3) : '-') + (S.info ? ' vs bigram baseline ' + S.info.baselines.bigram.toFixed(3) : ''), false, 5200);
    await evalTask(); if (S.tab === 'attn') refreshAttention(true); refreshHeads(true); refreshEmb(true); generate(true);
  }

  // ------------------------------------------------------------------------------------------------ loss chips
  function renderChips() {
    const i = S.info; if (!i) { $('lossChips').innerHTML = ''; return; }
    const tr = lossChart.last() ? lossChart.emaAt(lossChart.last() - 1) : null, bg = i.baselines, c = [];
    c.push('<span class="chip">train <b>' + (tr !== null ? tr.toFixed(3) : '-') + '</b></span>');
    c.push('<span class="chip">validation <b>' + (S.lastVal !== null ? S.lastVal.toFixed(3) : '-') + '</b></span>');
    if (S.lastVal !== null) { const d = bg.bigram - S.lastVal; c.push('<span class="chip ' + (d > 0 ? 'good' : 'warn') + '">' + (d > 0 ? 'beats' : 'behind') + ' bigram by <b>' + Math.abs(d).toFixed(2) + '</b></span>'); c.push('<span class="chip">perplexity <b>' + Math.exp(S.lastVal).toFixed(2) + '</b></span>'); }
    c.push('<span class="chip">learning rate <b>' + (S.lastLr ? S.lastLr.toExponential(1) : '-') + '</b></span>'); c.push('<span class="chip">grad norm <b>' + (S.lastGn ? S.lastGn.toFixed(2) : '-') + '</b></span>');
    $('lossChips').innerHTML = c.join('');
  }

  // ------------------------------------------------------------------------------------------------ generation
  function genOpts() { const t = K.temp.get(); return { temperature: t, greedy: t === 0, topK: K.topk.get(), topP: K.topp.get(), repetitionPenalty: K.rep.get(), repetitionWindow: 64 }; }
  async function generate(auto) {
    if (!S.info) return; if (S.genBusy && !auto) { await stopGen(); }
    const prompt = $('genPrompt').value.split('\\n').join('\n'); $('genPop').hidden = true;
    try {
      S.genBusy = true; $('genBtn').hidden = true; $('genStop').hidden = false;
      const r = await S.backend.call('generate', { prompt, n: K.len.get(), opts: genOpts() });
      S.gen = { gid: r.gid, items: [], prompt: r.promptTokens, shown: 0 };
      const out = $('genOut'); out.innerHTML = ''; r.promptTokens.forEach((t) => { out.appendChild(tokSpan(t, null, true)); });
      if (!r.promptTokens.length) out.appendChild(document.createTextNode(''));
    } catch (e) { toast(e.message, true); endGen(); }
  }
  function tokSpan(t, p, prompt, idx) {
    const s = document.createElement('span'); s.className = 'tk' + (prompt ? ' prompt' : '') + (t === '\n' ? ' nl' : ''); s.textContent = t; if (!prompt) { s.style.setProperty('--p', Math.max(0, Math.min(1, p)).toFixed(3)); s.dataset.i = idx; s.title = 'p = ' + p.toFixed(3); } return s;
  }
  function onGen(m) {
    if (!S.gen || m.gid !== S.gen.gid) return; const out = $('genOut'); if (m.error) toast('Generation failed: ' + m.error, true);
    for (const it of m.items) { S.gen.items.push(it); out.appendChild(tokSpan(it.t, it.p, false, S.gen.items.length - 1)); }
    out.scrollTop = out.scrollHeight; if (m.done) endGen();
  }
  function endGen() { S.genBusy = false; $('genBtn').hidden = false; $('genStop').hidden = true; }
  async function stopGen() { try { await S.backend.call('stopGenerate'); } catch (e) { /* ignore */ } endGen(); }
  function showPop(span) {
    const i = +span.dataset.i, it = S.gen && S.gen.items[i]; if (!it) return; const pop = $('genPop'), pane = $('pane-gen');
    document.querySelectorAll('.tk.sel').forEach((x) => x.classList.remove('sel')); span.classList.add('sel');
    const maxp = Math.max(...it.alts.map((a) => a.p), 1e-9); let rows = '', seen = false;
    it.alts.forEach((a) => { const me = a.id === it.id; if (me) seen = true; rows += '<div class="row' + (me ? ' me' : '') + '"><code>' + esc(glyph(a.t)) + '</code><div class="bar"><i style="width:' + (a.p / maxp * 100).toFixed(1) + '%"></i></div><span>' + (a.p >= 0.1 ? (a.p * 100).toFixed(0) : (a.p * 100).toFixed(1)) + '%</span></div>'; });
    if (!seen) rows += '<div class="row me"><code>' + esc(glyph(it.t)) + '</code><div class="bar"><i style="width:' + Math.max(1, it.p / maxp * 100).toFixed(1) + '%"></i></div><span>' + (it.p * 100).toFixed(1) + '%</span></div>';
    pop.innerHTML = '<h4><span>Chosen <code>' + esc(glyph(it.t)) + '</code></span><span>position ' + (S.gen.prompt.length + i) + '</span></h4>' + rows + '<div class="foot">Model probabilities (before temperature, top-k and top-p). The green row is the token that was drawn.</div>';
    pop.hidden = false; const pr = pane.getBoundingClientRect(), sr = span.getBoundingClientRect();
    let x = sr.left - pr.left; x = Math.max(8, Math.min(pr.width - pop.offsetWidth - 8, x)); let y = sr.bottom - pr.top + 6; if (y + pop.offsetHeight > pr.height - 4) y = Math.max(8, sr.top - pr.top - pop.offsetHeight - 6);
    pop.style.left = x + 'px'; pop.style.top = y + 'px';
  }
  async function evalTask() {
    if (!S.info || S.info.corpusId === 'custom') return; const line = $('taskLine'); line.innerHTML = '<span>Scoring...</span>';
    try {
      const r = await S.backend.call('taskEval'); S.task = r; if (!r) { line.innerHTML = taskPlaceholder(); return; }
      const pct = r.total ? Math.round(r.ok / r.total * 100) : 0; line.innerHTML = '<span class="' + (pct >= 70 ? 'good' : '') + '"><b>' + r.ok + ' / ' + r.total + '</b> ' + esc(r.label) + ' (' + pct + '%)</span>' + (r.wrong && r.wrong.length ? ' <span title="' + esc(r.wrong.join('\n')) + '">e.g. ' + esc(r.wrong[0]) + '</span>' : '') + ' <button class="btn ghost" id="taskBtn" type="button" style="height:26px;padding:0 10px">Re-score</button>';
    } catch (e) { line.innerHTML = '<span>' + esc(e.message) + '</span>'; }
  }

  // ------------------------------------------------------------------------------------------------ attention / heads / embeddings
  async function refreshAttention(force) {
    if (!S.info || (S.busy.attn && !force)) return; S.busy.attn = true; S.last.attn = performance.now();
    try { const d = await S.backend.call('attention', { prompt: unescNl($('attnPrompt').value) || defaultAttnPrompt() }); S.attn = d; attnView.setData(d, S.heads); updateBig(); } catch (e) { /* model rebuilt meanwhile */ } finally { S.busy.attn = false; }
  }
  function renderHeadScores() {
    const el = $('headScores'), s = attnView.sel, h = S.heads && S.heads[s.l] && S.heads[s.l][s.h]; if (!h) { el.innerHTML = ''; return; }
    const T = An.THRESH, rows = [['previous', 'prev', T.prev], ['induction', 'induction', T.induction], ['self', 'self', T.self], ['first token', 'first', T.first], ['local 3', 'local', T.local], ['same token', 'same', T.same], ['spread', 'entropy', T.broad]];
    el.innerHTML = '<div class="hh">Measured for L' + s.l + '·H' + s.h + '</div>' + rows.map((r) => { const v = h.scores[r[1]]; return '<div class="hr"><span>' + r[0] + '</span><span class="sbar' + (v >= r[2] ? ' hi' : '') + '"><i style="width:' + Math.min(100, v * 100).toFixed(0) + '%"></i></span><b>' + v.toFixed(2) + '</b></div>'; }).join('');
  }
  function updateBig() { renderHeadScores(); const s = attnView.sel, h = S.heads && S.heads[s.l] && S.heads[s.l][s.h]; $('bigTitle').innerHTML = 'Layer ' + (s.l + 1) + ', head ' + (s.h + 1) + (h ? ' <span class="lab">' + esc(h.label) + ' ' + Number(h.value).toFixed(2) + '</span>' : ''); $('gridHint').textContent = 'click one'; }
  async function refreshHeads(force) {
    if (!S.info || (S.busy.heads && !force)) return; S.busy.heads = true; S.last.heads = performance.now();
    try { const h = await S.backend.call('heads'); S.heads = h; renderHeads(); attnView.setLabels(h); updateBig(); } catch (e) { /* ignore */ } finally { S.busy.heads = false; }
  }
  function renderHeads() {
    const h = S.heads; if (!h) return; const T = An.THRESH, cols = [['prev', 'previous', T.prev], ['induction', 'induction', T.induction], ['self', 'self', T.self], ['first', 'first', T.first], ['local', 'local 3', T.local], ['same', 'same tok', T.same], ['entropy', 'spread', T.broad]];
    let html = '<table class="heads"><thead><tr><th>Head</th><th>Label</th>' + cols.map((c) => '<th class="sc">' + c[1] + '</th>').join('') + '</tr></thead><tbody>';
    h.forEach((row, l) => row.forEach((x, k) => { html += '<tr class="cl' + (attnView.sel.l === l && attnView.sel.h === k ? ' sel' : '') + '" data-l="' + l + '" data-h="' + k + '"><td class="hn">L' + l + '&middot;H' + k + '</td><td><span class="lab big" title="' + esc(x.note) + '">' + esc(x.label) + '</span></td>' + cols.map((c) => { const v = x.scores[c[0]]; return '<td class="sc"><span class="sn">' + v.toFixed(2) + '</span><span class="sbar' + (v >= c[2] ? ' hi' : '') + '"><i style="width:' + Math.min(100, v * 100).toFixed(0) + '%"></i></span></td>'; }).join('') + '</tr>'; }));
    $('headsOut').innerHTML = html + '</tbody></table>';
  }
  async function refreshEmb(force) {
    if (!S.info || (S.busy.emb && !force)) return; S.busy.emb = true; S.last.emb = performance.now();
    try { const e = await S.backend.call('embeddings'); const i = S.info; S.emb = e; scatter.setData({ xy: e.xy, explained: e.explained, tokens: i.tokStrings, classes: i.tokClasses, counts: i.tokCounts }); renderEmbLegend(); } catch (er) { /* ignore */ } finally { S.busy.emb = false; }
  }
  function renderEmbLegend() {
    const i = S.info, seen = {}; i.tokClasses.forEach((c, k) => { if (i.tokCounts[k] > 0) seen[c] = (seen[c] || 0) + 1; });
    const map = { digit: '--c0', letter: '--c1', upper: '--c2', space: '--c3', open: '--c4', close: '--c5', operator: '--c6', punct: '--c7', word: '--c8', other: '--c9' };
    $('embLegend').innerHTML = Object.keys(seen).map((c) => '<button type="button" data-c="' + c + '" class="' + (scatter.off[c] ? 'off' : '') + '" style="--c:var(' + map[c] + ')"><i></i>' + c + ' (' + seen[c] + ')</button>').join('') + '<span style="margin-left:auto">dot size = how often the token occurs</span>';
  }
  function drawMonitors() {
    const i = S.info, cfg = i && i.cfg; if (!i) return; const cols = ['--s0', '--s1', '--s2', '--s3', '--s4', '--s5', '--s6', '--s7'], css = Ch.css;
    const names = ['embed']; for (let l = 0; l < cfg.layers; l++) names.push('block ' + (l + 1));
    const act = names.map((n, k) => ({ name: n, color: css(cols[k % 8]), pts: S.mon.act[k] || [] }));
    const gk = ['emb']; for (let l = 0; l < cfg.layers; l++) gk.push('h' + l); gk.push('head'); const gn = { emb: 'embeddings', head: 'final norm / head' };
    const grad = gk.map((k, n) => ({ name: gn[k] || ('block ' + (+k.slice(1) + 1)), color: css(cols[n % 8]), pts: S.mon.grad[k] || [] }));
    monAct.setSeries(act); monGrad.setSeries(grad);
    $('monLegend').innerHTML = '<span style="color:var(--faint)">activations:</span>' + act.map((s) => '<span><i style="--c:' + s.color + '"></i>' + s.name + '</span>').join('') + '<span style="color:var(--faint);margin-left:10px">gradients:</span>' + grad.map((s) => '<span><i style="--c:' + s.color + '"></i>' + s.name + '</span>').join('');
  }

  // ------------------------------------------------------------------------------------------------ architecture and maths
  function renderArch() {
    const i = S.info; if (!i) return; const B = S.built ? S.built.train.batch : 16, bl = Maths.blocks({ cfg: i.cfg, B, tokenizer: i.tokenizer }); let html = '', open = false;
    bl.forEach((b) => {
      if (b.group === 'start') { html += '<div class="grp"><span class="gl">' + b.label + '</span>'; open = true; return; }
      if (b.group === 'end') { html += '</div>'; open = false; return; }
      html += '<button type="button" class="blk' + (b.small ? ' small' : '') + (S.blockKey === b.key || (!S.blockKey && S.block === b.id && b.key === 'attn') ? ' on' : '') + '" data-id="' + b.id + '" data-key="' + b.key + '" role="option"><b>' + b.title + '</b><span>' + esc(b.sub || '') + '</span><code>' + b.shape + '</code></button>';
    });
    $('arch').innerHTML = html; $('archSub').textContent = fmtN(i.params) + ' parameters';
  }
  function selectBlock(id, key) { S.block = id; S.blockKey = key; document.querySelectorAll('#arch .blk').forEach((b) => b.classList.toggle('on', b.dataset.key === key)); renderMaths(true); }
  function renderMaths(force) {
    const i = S.info; if (!i) return; const st = { cfg: i.cfg, B: S.built ? S.built.train.batch : K.batch.get(), tokenizer: i.tokenizer, base: i.baselines, params: i.params, lr: S.lastLr, gradNorm: S.lastGn, step: S.step };
    $('secMaths').innerHTML = Maths.explain(S.block, st);
  }

  // ------------------------------------------------------------------------------------------------ tabs, help, checkpoints
  function setTab(t) {
    S.tab = t; document.querySelectorAll('#tabs button').forEach((b) => { const on = b.dataset.tab === t; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); }); document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === t)); $('genPop').hidden = true;
    requestAnimationFrame(() => { if (t === 'attn') { refreshAttention(true); attnView.draw(); } if (t === 'heads') refreshHeads(true); if (t === 'emb') { refreshEmb(true); scatter.draw(); } if (t === 'mon') { drawMonitors(); } });
  }
  function redrawAll(theme) { lossChart.draw(); monAct.draw(); monGrad.draw(); scatter.draw(); if (theme) attnView.refreshTheme(); else attnView.draw(); if (S.info) drawMonitors(); }
  function openHelp(on) { $('help').hidden = !on; if (on) $('helpClose').focus(); }
  async function ckptAction(act) {
    $('ckptMenu').hidden = true; $('ckptBtn').setAttribute('aria-expanded', 'false');
    try {
      if (act === 'upload') { $('ckptFile').click(); return; }
      if (act === 'idb-load') { const rec = await A.ckpt.idbLoad('latest'); if (!rec) { toast('Nothing saved in this browser yet.'); return; } await loadBytes(rec.bytes, 'Loaded the checkpoint saved in this browser'); return; }
      if (!S.info) return; const wasRunning = S.running; if (wasRunning) await S.backend.call('pause');
      const r = await S.backend.call('checkpoint', { withOptimizer: true }), bytes = r.bytes;
      if (act === 'download') { const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' })), a = document.createElement('a'); a.href = url; a.download = 'attend-' + S.info.corpusId + '-step' + S.step + '.attend'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000); toast('Downloaded a ' + bytesFmt(bytes.length) + ' checkpoint (weights, optimiser state, tokenizer, config)'); }
      if (act === 'idb-save') { await A.ckpt.idbSave('latest', bytes); toast('Saved ' + bytesFmt(bytes.length) + ' in this browser (IndexedDB)'); }
      if (wasRunning) await S.backend.call('start');
    } catch (e) { toast('Checkpoint failed: ' + e.message, true); }
  }
  async function loadBytes(bytes, msg) {
    try {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), info = await S.backend.call('loadCheckpoint', { bytes: u8 });
      S.info = info; S.built = info.spec; S.preset = '_custom'; loadSpec(info.spec); S.builtKey = specKey(readSpec()); S.step = info.step; S.total = info.total; S.running = false; S.bestVal = Infinity; S.lastVal = null; S.mon = { act: [], grad: {} };
      lossChart.reset(info.baselines, info.vocab); const v = await S.backend.call('val'); lossChart.addVal({ step: info.step, loss: v.loss }); S.lastVal = v.loss; lossChart.draw();
      $('presetSel').value = '_custom'; $('dirtyPill').hidden = true; $('applyBtn').disabled = true; afterBuild(); $('lossEmpty').classList.add('gone'); toast(msg + ' (step ' + fmtI(info.step) + ', validation loss ' + v.loss.toFixed(3) + ')');
      if (info.step > 0) { await evalTask(); refreshHeads(true); refreshEmb(true); }
    } catch (e) { toast('Could not load the checkpoint: ' + e.message, true, 6000); }
  }

  // ------------------------------------------------------------------------------------------------ wiring
  let lossChart, monAct, monGrad, attnView, scatter;
  function applyPreset(id) {
    const p = PRESETS.find((x) => x.id === id); if (!p) return; S.preset = id; $('presetSel').value = id;
    const sp = { corpus: Object.assign({}, p.corpus), tok: Object.assign({ vocab: 300 }, p.tok), model: p.model, train: Object.assign({ seed: 1 }, p.train) };
    if (p.corpus.id === 'custom' && S.customText) sp.corpus.text = S.customText; loadSpec(sp); if (p.tab) setTab(p.tab); return build();
  }
  async function wire() {
    lossChart = new Ch.LossChart($('lossCanvas'), $('lossTip')); monAct = new Ch.MultiLine($('monAct'), {}); monGrad = new Ch.MultiLine($('monGrad'), { log: true });
    attnView = new Vz.AttnView({ grid: $('headGrid'), big: $('bigMap'), arcs: $('arcs'), tip: $('attnTip'), onSelect: () => { updateBig(); renderHeads(); } }); scatter = new Vz.Scatter($('embCanvas'), $('embTip'));
    buildControls(); S.ready = true; updateVocabField();
    $('presetSel').addEventListener('change', (e) => { if (e.target.value !== '_custom') applyPreset(e.target.value); });
    $('corpusSel').addEventListener('change', () => { S.preset_corpus = {}; setCorpusOpts(); const c = Corpus.LIST.find((x) => x.id === $('corpusSel').value); if (c && c.tok === 'bpe') { $('tokSel').value = 'bpe'; } else if ($('corpusSel').value !== 'custom') $('tokSel').value = 'char'; updateVocabField(); modelChanged(); });
    $('tokSel').addEventListener('change', () => { updateVocabField(); modelChanged(); }); $('vocabIn').addEventListener('input', () => { updateVocabField(); modelChanged(); });
    $('applyBtn').addEventListener('click', () => build({ toast: 'Re-initialised with the new settings' }));
    $('resetBtn').addEventListener('click', () => { if (S.running) S.backend.call('pause'); build({ toast: 'Weights re-initialised' }); });
    $('runBtn').addEventListener('click', toggleRun); $('emptyRun').addEventListener('click', toggleRun);
    $('genBtn').addEventListener('click', () => generate()); $('genStop').addEventListener('click', stopGen); $('genPrompt').addEventListener('keydown', (e) => { if (e.key === 'Enter') generate(); });
    $('genOut').addEventListener('click', (e) => { const t = e.target.closest('.tk'); if (t && !t.classList.contains('prompt')) { e.stopPropagation(); showPop(t); } });
    document.addEventListener('click', (e) => { if (!e.target.closest('#genPop') && !e.target.closest('.tk')) { $('genPop').hidden = true; document.querySelectorAll('.tk.sel').forEach((x) => x.classList.remove('sel')); } if (!e.target.closest('.menuwrap')) { $('ckptMenu').hidden = true; $('ckptBtn').setAttribute('aria-expanded', 'false'); } const tb = e.target.closest('#taskBtn'); if (tb) evalTask(); });
    $('tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTab(b.dataset.tab); });
    $('attnPrompt').addEventListener('input', () => { clearTimeout(S.attnT); S.attnT = setTimeout(() => refreshAttention(true), 250); });
    $('attnUseGen').addEventListener('click', () => { if (S.gen) { $('attnPrompt').value = escNl((S.gen.prompt.join('') + S.gen.items.map((x) => x.t).join('')).slice(0, 400)); refreshAttention(true); } else toast('Generate some text first.'); });
    $('headsBtn').addEventListener('click', () => refreshHeads(true)); $('headsOut').addEventListener('click', (e) => { const tr = e.target.closest('tr.cl'); if (tr) { attnView.select(+tr.dataset.l, +tr.dataset.h, true); } });
    $('embSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; document.querySelectorAll('#embSeg button').forEach((x) => x.classList.toggle('on', x === b)); scatter.setMode(b.dataset.m); });
    $('embLegend').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { scatter.toggleClass(b.dataset.c); renderEmbLegend(); } });
    $('arch').addEventListener('click', (e) => { const b = e.target.closest('.blk'); if (b) selectBlock(b.dataset.id, b.dataset.key); });
    $('themeBtn').addEventListener('click', () => setTheme(S.theme === 'dark' ? 'light' : 'dark')); $('helpBtn').addEventListener('click', () => openHelp(true)); $('helpClose').addEventListener('click', () => openHelp(false)); $('help').addEventListener('click', (e) => { if (e.target === $('help')) openHelp(false); });
    $('ckptBtn').addEventListener('click', (e) => { e.stopPropagation(); const m = $('ckptMenu'); m.hidden = !m.hidden; $('ckptBtn').setAttribute('aria-expanded', String(!m.hidden)); });
    $('ckptMenu').addEventListener('click', (e) => { const b = e.target.closest('button[data-act]'); if (b) ckptAction(b.dataset.act); });
    $('ckptFile').addEventListener('change', async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) await loadBytes(new Uint8Array(await f.arrayBuffer()), 'Loaded ' + f.name); });
    $('brand').addEventListener('click', (e) => e.preventDefault());
    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase(), typing = tag === 'input' && e.target.type !== 'range' && e.target.type !== 'checkbox' || tag === 'textarea' || tag === 'select';
      if (e.key === 'Escape') { openHelp(false); $('genPop').hidden = true; $('ckptMenu').hidden = true; return; }
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '?') { openHelp(true); e.preventDefault(); } else if (e.key === ' ' && tag !== 'button' && tag !== 'input') { e.preventDefault(); toggleRun(); }
      else if (e.key === 'd' || e.key === 'D') setTheme(S.theme === 'dark' ? 'light' : 'dark'); else if (e.key === 'r' || e.key === 'R') { if (S.running) S.backend.call('pause'); build({ toast: 'Weights re-initialised' }); } else if (e.key === 'g' || e.key === 'G') { setTab('gen'); generate(); }
      else if (/^[1-5]$/.test(e.key)) setTab(['gen', 'attn', 'heads', 'emb', 'mon'][+e.key - 1]);
      else if (S.tab === 'attn' && tag !== 'input') { if (e.key === 'ArrowLeft') { attnView.move(0, -1); e.preventDefault(); } else if (e.key === 'ArrowRight') { attnView.move(0, 1); e.preventDefault(); } else if (e.key === 'ArrowUp') { attnView.move(-1, 0); e.preventDefault(); } else if (e.key === 'ArrowDown') { attnView.move(1, 0); e.preventDefault(); } }
    });
    window.addEventListener('resize', () => redrawAll(false));
    window.addEventListener('scroll', () => { const y = window.scrollY, b = document.body; if (y > 130) b.classList.add('scrolled'); else if (y < 50) b.classList.remove('scrolled'); }, { passive: true });
    renderArch0(); renderHow();
    S.backend = await A.backend.create({ forceMain: params.has('noworker') });
    S.backend.on('progress', onProgress); S.backend.on('gen', onGen); S.backend.on('error', (m) => { toast('Training stopped: ' + m.message, true, 7000); S.running = false; setRunUi(); }); S.backend.on('state', (m) => { if (m.running !== undefined) { S.running = m.running; if (m.total) S.total = m.total; setRunUi(); setStatus(); } });
    window.__attend = { S, K, call: (c, a) => S.backend.call(c, a), applyPreset, build, setTab, generate, toggleRun, attnView, lossChart, loadBytes, readSpec };
    const saved = store.get('attend-preset'); const start = params.get('preset') || 'quick';
    await applyPreset(PRESETS.some((p) => p.id === start) ? start : 'quick');
    if (S.backend.mode !== 'worker') toast('Running on the main thread (' + (S.backend.note || 'no worker') + '): the page may feel less smooth while training.', false, 6000);
  }
  function renderHow() {
    const T = An.THRESH;
    $('howLabels').innerHTML = '<dl>' +
      '<dt>previous-token</dt><dd>mean weight a token puts on the one just before it is at least ' + T.prev + '.</dd>' +
      '<dt>induction-like</dt><dd>on a random block of tokens repeated twice, the weight on the token that followed the earlier copy is at least ' + T.induction + ' (chance is about 0.05). Checked first, because an induction head also looks "previous-token-ish".</dd>' +
      '<dt>first-token sink</dt><dd>at least ' + T.first + ' of the weight sits on position 0.</dd>' +
      '<dt>self</dt><dd>at least ' + T.self + ' on the token itself.</dd>' +
      '<dt>local window</dt><dd>at least ' + T.local + ' within the previous three tokens.</dd>' +
      '<dt>same-token</dt><dd>at least ' + T.same + ' on earlier copies of the current token (rows that have one).</dd>' +
      '<dt>broad / averaging</dt><dd>normalised entropy of the attention rows is at least ' + T.broad + ' (1 = uniform).</dd>' +
      '<dt>mixed</dt><dd>none of the above. The thresholds are heuristics, so treat a label as a measurement summary, not a proof of mechanism.</dd></dl>';
  }
  function renderArch0() { /* placeholder shown until the first build completes */ $('arch').innerHTML = '<p class="blurb">Building the model...</p>'; }
  wire();
})();
