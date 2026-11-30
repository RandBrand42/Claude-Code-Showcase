/* RESONANCE - recorder.js
 * Record the master bus to a 16-bit stereo WAV (encoded by wav.js). Two capture paths, both lossless:
 *   1. AudioWorklet (preferred): a small processor module built from an inline Blob URL, so no extra file is needed.
 *      It runs on the audio thread and hands 4096-frame blocks to the page, so a busy main thread cannot glitch the take.
 *   2. ScriptProcessorNode (fallback, deprecated but universal): used when AudioWorklet is missing or addModule fails
 *      (for example some file:// setups or older browsers).
 * Either node exists only while recording. Rec.backend tells which path is in use: 'worklet', 'script' or 'unknown'.
 */
(function () {
  'use strict';
  const R = window.R;
  const Rec = { active: false, chunks: [[], []], len: 0, node: null, sink: null, t0: 0, backend: 'unknown', mode: null, disableWorklet: false, lastBlob: null, lastInfo: null };

  const WORKLET_SRC = [
    'class ResonanceRecorder extends AudioWorkletProcessor {',
    '  constructor() {',
    '    super(); this.size = 4096; this.n = 0; this.run = true;',
    '    this.l = new Float32Array(this.size); this.r = new Float32Array(this.size);',
    '    this.port.onmessage = (e) => { if (e.data === "stop") { this.flush(); this.run = false; this.port.postMessage({ done: true }); } };',
    '  }',
    '  flush() {',
    '    if (!this.n) return;',
    '    const l = this.l.slice(0, this.n), r = this.r.slice(0, this.n);',
    '    this.port.postMessage({ l, r }, [l.buffer, r.buffer]); this.n = 0;',
    '  }',
    '  process(inputs) {',
    '    if (!this.run) return false;',
    '    const inp = inputs[0] || [], a = inp[0], b = inp[1] || a, len = a ? a.length : 128;',
    '    for (let i = 0; i < len; i++) {',
    '      this.l[this.n] = a ? a[i] : 0; this.r[this.n] = b ? b[i] : 0;',
    '      if (++this.n === this.size) {',
    '        const l = this.l, r = this.r; this.port.postMessage({ l, r }, [l.buffer, r.buffer]);',
    '        this.l = new Float32Array(this.size); this.r = new Float32Array(this.size); this.n = 0;',
    '      }',
    '    }',
    '    return true;',
    '  }',
    '}',
    'registerProcessor("resonance-recorder", ResonanceRecorder);',
  ].join('\n');

  let preparing = null, preparedCtx = null;
  /** Try to load the worklet module once per AudioContext. Resolves to 'worklet' or 'script'; never rejects. */
  Rec.prepare = function () {
    const ctx = R.Engine.ctx;
    if (!ctx) return Promise.resolve('script');
    if (preparing && preparedCtx === ctx) return preparing;
    preparedCtx = ctx;
    if (Rec.disableWorklet || !ctx.audioWorklet || typeof AudioWorkletNode === 'undefined' || typeof Blob === 'undefined') {
      Rec.backend = 'script'; return (preparing = Promise.resolve('script'));
    }
    const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'text/javascript' }));
    preparing = ctx.audioWorklet.addModule(url).then(() => (Rec.backend = 'worklet'), () => (Rec.backend = 'script'))
      .then((b) => { URL.revokeObjectURL(url); return b; });
    return preparing;
  };

  /** connect whichever backend is ready to the master bus */
  function begin(ctx) {
    const E = R.Engine;
    Rec.sink = ctx.createGain(); Rec.sink.gain.value = 0;
    if (Rec.backend === 'worklet' && !Rec.disableWorklet) {
      try {
        const node = new AudioWorkletNode(ctx, 'resonance-recorder', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
        node.port.onmessage = (e) => {
          const d = e.data;
          if (d && d.l) {
            Rec.chunks[0].push(d.l); Rec.chunks[1].push(d.r); Rec.len += d.l.length;
            if (Rec.active && Rec.len > ctx.sampleRate * 900) Rec.stop();
          }
        };
        E.nodes.out.connect(node); node.connect(Rec.sink).connect(ctx.destination);
        Rec.node = node; Rec.mode = 'worklet';
        return;
      } catch (e) { Rec.backend = 'script'; /* fall through to the old path */ }
    }
    const proc = ctx.createScriptProcessor(4096, 2, 2);
    proc.onaudioprocess = (e) => {
      if (!Rec.active) return;
      for (let c = 0; c < 2; c++) Rec.chunks[c].push(new Float32Array(e.inputBuffer.getChannelData(c)));
      Rec.len += e.inputBuffer.length;
      if (Rec.len > ctx.sampleRate * 900) Rec.stop();
    };
    E.nodes.out.connect(proc); proc.connect(Rec.sink).connect(ctx.destination);
    Rec.node = proc; Rec.mode = 'script';
  }

  Rec.start = function () {
    const E = R.Engine, ctx = E.ctx;
    if (!ctx || Rec.active) return false;
    Rec.chunks = [[], []]; Rec.len = 0; Rec.node = null; Rec.mode = null;
    Rec.active = true; Rec.t0 = ctx.currentTime;
    if (Rec.backend === 'unknown') {
      // the module is still loading (REC pressed right after power-on): capture begins the moment it is ready
      Rec.prepare().then(() => { if (Rec.active && !Rec.node) begin(ctx); });
    } else begin(ctx);
    R.emit('rec', true);
    return true;
  };

  function finish() {
    const sr = R.Engine.ctx.sampleRate;
    const buf = R.Wav.encode(Rec.chunks, sr), blob = new Blob([buf], { type: 'audio/wav' });
    const secs = Rec.len / sr;
    Rec.chunks = [[], []];
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    const name = 'resonance-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.wav';
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    Rec.lastBlob = blob;
    Rec.lastInfo = { name, secs, bytes: blob.size, mode: Rec.mode };
    R.emit('rec', false);
    return Rec.lastInfo;
  }

  /** Stop and download. Returns a Promise of { name, secs, bytes, mode } (null if nothing was recording). */
  Rec.stop = function () {
    if (!Rec.active) return Promise.resolve(null);
    Rec.active = false;
    const E = R.Engine, node = Rec.node, sink = Rec.sink;
    const cleanup = () => { try { if (node) { E.nodes.out.disconnect(node); node.disconnect(); } if (sink) sink.disconnect(); } catch (e) { /* ok */ } };
    if (Rec.mode === 'worklet' && node) {
      // ask the processor for its last partial block; "done" arrives after it, in order
      return new Promise((resolve) => {
        let settled = false;
        const go = () => { if (settled) return; settled = true; cleanup(); node.port.onmessage = null; resolve(finish()); };
        const prev = node.port.onmessage;
        node.port.onmessage = (e) => { prev(e); if (e.data && e.data.done) go(); };
        node.port.postMessage('stop');
        setTimeout(go, 1500);
      });
    }
    if (node) node.onaudioprocess = null;
    cleanup();
    return Promise.resolve(finish());
  };
  Rec.elapsed = () => (Rec.active ? R.Engine.ctx.currentTime - Rec.t0 : 0);
  R.Rec = Rec;
})();
