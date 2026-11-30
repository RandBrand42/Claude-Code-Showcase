/**
 * audio.js - everything that touches Web Audio: input sources (microphone, demo instrument, audio file), the analysis worklet
 * (an inline Blob module built from the pure core modules), tone output and an offline self-test. Audio never leaves the device:
 * there is no network code anywhere in this app, nothing is recorded and no audio buffer is kept beyond a few hundred milliseconds.
 *
 * Every source delivers hops through  onFrame(result, pcm)  where result is a TunerPitch.Tracker result (plain fields) and pcm the
 * audio of that hop (reused buffer: copy it if you keep it).
 */
(function () {
  'use strict';
  var F = window.TunerFFT, P = window.TunerPitch, S = window.TunerSynth, MIC = window.TunerMic;
  var AC = window.AudioContext || window.webkitAudioContext;
  var shared = null, master = null;

  function support() {
    return { audioContext: !!AC, worklet: !!(AC && window.AudioWorkletNode), getUserMedia: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia), secure: window.isSecureContext !== false, scriptProcessor: !!(AC && AC.prototype.createScriptProcessor) };
  }
  function envForMic() {
    return { isSecureContext: window.isSecureContext, hasMediaDevices: !!navigator.mediaDevices, hasGetUserMedia: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia), hasAudioContext: !!AC, protocol: location.protocol };
  }
  function ctx() { if (!AC) throw new Error('Web Audio is not available'); if (!shared || shared.state === 'closed') { shared = new AC({ latencyHint: 'interactive' }); master = null; } return shared; }
  function resume() { var c = ctx(); return c.state === 'suspended' ? c.resume().catch(function () {}) : Promise.resolve(); }
  function out() {
    var c = ctx();
    if (!master) { var g = c.createGain(); g.gain.value = 1; var comp = c.createDynamicsCompressor(); g.connect(comp); comp.connect(c.destination); master = g; }
    return master;
  }
  function fminFor(tuningId) { var t = window.TunerNotes.TUNINGS[tuningId]; return t && t.strings[0].midi < 36 ? 25 : 50; }

  // ---------------------------------------------------------------------------------------------------- the worklet
  function workletSource() {
    return 'var TunerFFT=(' + F.__make.toString() + ')();var TunerPitch=(' + P.__make.toString() + ')(TunerFFT);\n' +
      'class TunerAnalyser extends AudioWorkletProcessor{constructor(o){super();var op=o.processorOptions||{};this.op=op;this.make();var me=this;' +
      'this.cb=function(r,hb){var m={};for(var k in r)m[k]=r[k];var pcm=hb.slice();me.port.postMessage({r:m,pcm:pcm},[pcm.buffer]);};' +
      'this.port.onmessage=function(e){var d=e.data;if(d.cfg){me.op=Object.assign({},me.op,d.cfg);me.make();}if(d.gateDb!==undefined)me.t.setGateDb(d.gateDb);};}' +
      'make(){this.t=new TunerPitch.Tracker({sampleRate:sampleRate,fmin:this.op.fmin||50,fmax:this.op.fmax||4500,gateDb:this.op.gateDb===undefined?-50:this.op.gateDb});}' +
      'process(inputs){var i=inputs[0];if(i&&i[0])this.t.push(i[0],i[0].length,this.cb);return true;}}\n' +
      'registerProcessor("tuner-analyser",TunerAnalyser);';
  }
  function loadWorklet(c) {
    if (c.__tunerWorklet) return c.__tunerWorklet;
    var url = URL.createObjectURL(new Blob([workletSource()], { type: 'text/javascript' }));
    c.__tunerWorklet = c.audioWorklet.addModule(url).then(function () { URL.revokeObjectURL(url); });
    return c.__tunerWorklet;
  }

  // ---------------------------------------------------------------------------------------------------- sources
  function Base(o) { this.onFrame = o.onFrame; this.onState = o.onState || function () {}; this.cfg = { fmin: o.fmin || 50, fmax: 4500, gateDb: o.gateDb === undefined ? -50 : o.gateDb }; this.sampleRate = 0; this.hop = 0; this.running = false; }

  /** Microphone: AudioWorklet analysis, falling back to ScriptProcessor, then to polling an AnalyserNode. */
  function MicInput(o) { Base.call(this, o); this.kind = 'mic'; this.backend = ''; }
  MicInput.prototype.start = function () {
    var self = this, env = MIC.checkEnvironment(envForMic());
    if (!env.ok) return Promise.reject({ name: env.code === 'insecure' ? 'SecurityError' : 'TypeError', message: env.message });
    var gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    return gum({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } })
      .catch(function (e) { if (e && (e.name === 'OverconstrainedError' || e.name === 'ConstraintNotSatisfiedError')) return gum({ audio: true }); throw e; })
      .then(function (stream) {
        self.stream = stream;
        var c = ctx(); self.ctx = c; self.sampleRate = c.sampleRate;
        return resume().then(function () {
          self.src = c.createMediaStreamSource(stream);
          self.sink = c.createGain(); self.sink.gain.value = 0; self.sink.connect(c.destination);   // keeps the graph pulled, outputs silence
          return (support().worklet ? loadWorklet(c).then(function () { return self.useWorklet(c); }) : Promise.reject(new Error('no worklet'))).catch(function () { return self.useFallback(c); });
        });
      }).then(function () {
        self.running = true;
        var tr = self.stream.getAudioTracks()[0]; if (tr) tr.onended = function () { self.stop(); self.onState('ended'); };
        self.onState('running');
      }).catch(function (e) { self.stop(); throw e; });
  };
  MicInput.prototype.useWorklet = function (c) {
    var self = this, node = new AudioWorkletNode(c, 'tuner-analyser', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: this.cfg });
    node.port.onmessage = function (e) { if (self.running) self.onFrame(e.data.r, e.data.pcm); };
    this.src.connect(node); node.connect(this.sink); this.node = node; this.backend = 'AudioWorklet'; this.hop = Math.max(64, Math.round(c.sampleRate / 100));
  };
  MicInput.prototype.useFallback = function (c) {
    var self = this;
    this.tracker = new P.Tracker({ sampleRate: c.sampleRate, fmin: this.cfg.fmin, fmax: this.cfg.fmax, gateDb: this.cfg.gateDb }); this.hop = this.tracker.hop;
    var cb = function (r, hb) { self.onFrame(r, hb); };
    if (support().scriptProcessor) {
      var sp = c.createScriptProcessor(2048, 1, 1);
      sp.onaudioprocess = function (e) { if (self.running) self.tracker.push(e.inputBuffer.getChannelData(0), e.inputBuffer.length, cb); };
      this.src.connect(sp); sp.connect(this.sink); this.node = sp; this.backend = 'ScriptProcessor (fallback)';
    } else {                                                                      // last resort: poll an AnalyserNode and feed the newest samples
      var an = c.createAnalyser(); an.fftSize = 8192; this.src.connect(an); this.node = an; this.backend = 'AnalyserNode polling (fallback)';
      var buf = new Float32Array(8192), last = c.currentTime;
      this.poll = setInterval(function () {
        var n = Math.min(8192, Math.round((c.currentTime - last) * c.sampleRate)); if (n < 64) return; last += n / c.sampleRate;
        an.getFloatTimeDomainData(buf); self.tracker.push(buf.subarray(8192 - n), n, cb);
      }, 40);
    }
  };
  MicInput.prototype.configure = function (cfg) {
    Object.assign(this.cfg, cfg);
    if (this.node && this.node.port) this.node.port.postMessage({ cfg: this.cfg }); else if (this.tracker) { this.tracker.setGateDb(this.cfg.gateDb); if (cfg.fmin) this.tracker = new P.Tracker({ sampleRate: this.sampleRate, fmin: this.cfg.fmin, fmax: this.cfg.fmax, gateDb: this.cfg.gateDb }); }
  };
  MicInput.prototype.stop = function () {
    this.running = false;
    if (this.poll) { clearInterval(this.poll); this.poll = null; }
    try { if (this.node) { this.node.disconnect(); if (this.node.port) this.node.port.onmessage = null; if (this.node.onaudioprocess) this.node.onaudioprocess = null; } } catch (e) {}
    try { if (this.src) this.src.disconnect(); if (this.sink) this.sink.disconnect(); } catch (e) {}
    if (this.stream) { this.stream.getTracks().forEach(function (t) { t.onended = null; t.stop(); }); this.stream = null; }   // releases the device: the browser's recording indicator goes off
    this.node = this.src = this.sink = null;
  };

  /** A source whose samples are produced in JavaScript and fed to the tracker in real time (demo instrument, decoded file). */
  function Clocked(o, sampleRate) {
    Base.call(this, o); this.sampleRate = sampleRate; this.paused = false; this.credit = 0;
    this.tracker = new P.Tracker({ sampleRate: sampleRate, fmin: this.cfg.fmin, fmax: this.cfg.fmax, gateDb: this.cfg.gateDb }); this.hop = this.tracker.hop;
    this.buf = new Float32Array(4096); this.backend = 'main thread';
  }
  Clocked.prototype.start = function () {
    var self = this; this.running = true; this.last = performance.now();
    var cb = function (r, hb) { self.onFrame(r, hb); };
    this.timer = setInterval(function () {
      var now = performance.now(), dt = now - self.last; self.last = now;
      if (self.paused) return;
      self.credit += Math.min(dt, 500) * self.sampleRate / 1000;
      var n = Math.floor(self.credit); self.credit -= n;
      while (n > 0) { var k = Math.min(n, 4096); self.produce(self.buf, k); self.tracker.push(self.buf, k, cb); n -= k; }
    }, 8);
    this.onState('running'); return Promise.resolve();
  };
  Clocked.prototype.configure = function (cfg) {
    Object.assign(this.cfg, cfg);
    if (cfg.fmin) { this.tracker = new P.Tracker({ sampleRate: this.sampleRate, fmin: this.cfg.fmin, fmax: this.cfg.fmax, gateDb: this.cfg.gateDb }); } else this.tracker.setGateDb(this.cfg.gateDb);
  };
  Clocked.prototype.stop = function () { this.running = false; clearInterval(this.timer); this.timer = null; };

  function DemoInput(o) {
    Clocked.call(this, o, 48000); this.kind = 'demo';
    this.hear = false; this.playing = null; var self = this;
    this.source = new S.DemoSource({ sampleRate: 48000, kind: o.demoKind || 'guitar', seed: 11, next: o.next, options: {}, onNote: function (info, note) { self.noteStarted(info, note); } });
    this.onNote = o.onNote || function () {};
  }
  DemoInput.prototype = Object.create(Clocked.prototype);
  DemoInput.prototype.produce = function (out, n) { this.source.read(out, n); };
  DemoInput.prototype.noteStarted = function (info, note) {
    this.onNote(info);
    this.stopSound();
    if (!this.hear || !AC) return;
    try {
      var c = ctx(), data = note.renderAll(), b = c.createBuffer(1, data.length, note.sr); b.copyToChannel(data, 0);
      var src = c.createBufferSource(), g = c.createGain(); g.gain.value = 0.7; src.buffer = b; src.connect(g); g.connect(out()); src.start(); this.playing = src;
    } catch (e) {}
  };
  DemoInput.prototype.stopSound = function () { if (this.playing) { try { this.playing.stop(); } catch (e) {} this.playing = null; } };
  DemoInput.prototype.setHear = function (on) { this.hear = on; if (on) resume(); else this.stopSound(); };
  DemoInput.prototype.stop = function () { Clocked.prototype.stop.call(this); this.stopSound(); };

  function FileInput(o, decoded) {
    Clocked.call(this, o, decoded.sampleRate); this.kind = 'file'; this.name = decoded.name; this.duration = decoded.duration; this.mono = decoded.mono; this.audioBuffer = decoded.audioBuffer;
    this.pos = 0; this.loop = true; this.hear = true; this.node = null;
  }
  FileInput.prototype = Object.create(Clocked.prototype);
  FileInput.prototype.produce = function (out, n) {
    var m = this.mono, len = m.length;
    for (var i = 0; i < n; i++) { if (this.pos >= len) { if (this.loop) { this.pos = 0; this.tracker.reset(); } else { out[i] = 0; continue; } } out[i] = m[this.pos++]; }
  };
  FileInput.prototype.time = function () { return this.pos / this.sampleRate; };
  FileInput.prototype.sound = function () {
    this.silence(); if (!this.hear || this.paused || !AC) return;
    try { var c = ctx(), src = c.createBufferSource(), g = c.createGain(); g.gain.value = 0.8; src.buffer = this.audioBuffer; src.loop = this.loop; src.connect(g); g.connect(out()); src.start(0, this.time() % this.duration); this.node = src; } catch (e) {}
  };
  FileInput.prototype.silence = function () { if (this.node) { try { this.node.stop(); } catch (e) {} this.node = null; } };
  FileInput.prototype.setPaused = function (p) { this.paused = p; this.last = performance.now(); if (p) this.silence(); else this.sound(); };
  FileInput.prototype.seek = function (t) { this.pos = Math.max(0, Math.min(this.mono.length - 1, Math.round(t * this.sampleRate))); this.tracker.reset(); this.sound(); };
  FileInput.prototype.setHear = function (on) { this.hear = on; if (on) resume().then(this.sound.bind(this)); else this.silence(); };
  FileInput.prototype.start = function () { var p = Clocked.prototype.start.call(this); if (this.hear) resume().then(this.sound.bind(this)); return p; };
  FileInput.prototype.stop = function () { Clocked.prototype.stop.call(this); this.silence(); };

  /** Decode a user-chosen file entirely in the browser (decodeAudioData) and mix it to mono. */
  function decodeFile(file) {
    if (file.size > 80 * 1024 * 1024) return Promise.reject(new Error('That file is larger than 80 MB. Choose a shorter clip.'));
    return file.arrayBuffer().then(function (buf) {
      var c = ctx();
      return new Promise(function (res, rej) { var p = c.decodeAudioData(buf, res, rej); if (p && p.catch) p.catch(rej); });
    }).then(function (ab) {
      var n = ab.length, ch = ab.numberOfChannels, mono = new Float32Array(n), k, i;
      for (k = 0; k < ch; k++) { var d = ab.getChannelData(k); for (i = 0; i < n; i++) mono[i] += d[i] / ch; }
      return { name: file.name, mono: mono, sampleRate: ab.sampleRate, duration: ab.duration, audioBuffer: ab };
    }, function () { throw new Error('This file could not be decoded as audio. Try a WAV, MP3, M4A, OGG or FLAC file.'); });
  }

  // ---------------------------------------------------------------------------------------------------- tone output
  function buildTone(c, dest, freq, type, gain) {
    var o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.value = freq; g.gain.value = gain; o.connect(g); g.connect(dest); o.start();
    return { osc: o, gain: g };
  }
  function ToneOut() { this.voices = []; this.playing = false; this.mode = ''; }
  ToneOut.prototype._stopVoices = function () {
    var c = ctx(), t = c.currentTime;
    this.voices.forEach(function (v) { try { v.gain.gain.setTargetAtTime(0, t, 0.04); v.osc.stop(t + 0.3); } catch (e) {} });
    this.voices = [];
  };
  ToneOut.prototype.gainFor = function (level) { return Math.min(0.4, level * level * 0.4); };
  ToneOut.prototype.start = function (freq, type, level, drone) {
    var self = this; return resume().then(function () {
      self._stopVoices(); var c = ctx(), t = c.currentTime, g = self.gainFor(level);
      var parts = drone ? [[1, 1], [1.5, 0.5], [2, 0.6]] : [[1, 1]];
      parts.forEach(function (p) { var v = buildTone(c, out(), freq * p[0], type, 0); v.gain.gain.setTargetAtTime(g * p[1], t, 0.03); v.ratio = p[0]; v.w = p[1]; self.voices.push(v); });
      self.playing = true; self.mode = drone ? 'drone' : 'tone';
    });
  };
  ToneOut.prototype.update = function (freq, type, level) {
    if (!this.playing) return; var c = ctx(), t = c.currentTime, g = this.gainFor(level);
    this.voices.forEach(function (v) { v.osc.type = type; v.osc.frequency.setTargetAtTime(freq * v.ratio, t, 0.02); v.gain.gain.setTargetAtTime(g * v.w, t, 0.02); });
  };
  ToneOut.prototype.stop = function () { if (this.playing) this._stopVoices(); this.playing = false; this.mode = ''; };

  // ---------------------------------------------------------------------------------------------------- self-test (offline, no device, no sound)
  function selfTest() {
    var results = [], OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    function med(a) { a = a.slice().sort(function (x, y) { return x - y; }); return a.length ? a[a.length >> 1] : 0; }
    function add(name, ok, detail) { results.push({ name: name, ok: ok, detail: detail }); }
    if (!OAC) { add('Offline rendering', false, 'OfflineAudioContext is not available in this browser'); return Promise.resolve(results); }
    var sr = 48000, tests = [];
    tests.push(function () {                                       // 1. the real worklet module, fed by a 220 Hz sawtooth
      if (!window.AudioWorkletNode) { add('AudioWorklet analysis', false, 'AudioWorklet is not supported (the ScriptProcessor fallback would be used)'); return Promise.resolve(); }
      var oc = new OAC(1, sr, sr), got = [];
      return loadWorklet(oc).then(function () {
        var node = new AudioWorkletNode(oc, 'tuner-analyser', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { fmin: 50 } });
        node.port.onmessage = function (e) { got.push(e.data.r); };
        var o = oc.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 220; var g = oc.createGain(); g.gain.value = 0.3; o.connect(g); g.connect(node); node.connect(oc.destination); o.start();
        return oc.startRendering();
      }).then(function () { return new Promise(function (r) { setTimeout(r, 150); }); }).then(function () {
        var v = got.filter(function (r) { return r.t > 0.4 && r.voiced; }), m = med(v.map(function (r) { return r.sf; }));
        var err = m ? 1200 * Math.log2(m / 220) : NaN;
        add('AudioWorklet analysis (inline Blob module)', v.length > 20 && Math.abs(err) < 3, got.length + ' hops, 220 Hz sawtooth read as ' + m.toFixed(2) + ' Hz (' + err.toFixed(2) + ' cents)');
      }).catch(function (e) { add('AudioWorklet analysis (inline Blob module)', false, String(e && e.message || e)); });
    });
    tests.push(function () {                                       // 2. the tone generator graph, measured by the tracker
      var oc = new OAC(1, sr, sr); buildTone(oc, oc.destination, 440, 'triangle', 0.3);
      return oc.startRendering().then(function (b) {
        var tr = new P.Tracker({ sampleRate: sr }), r = [], x = b.getChannelData(0);
        tr.push(x, x.length, function (res) { if (res.t > 0.4 && res.voiced) r.push(res.sf); });
        var m = med(r), err = m ? 1200 * Math.log2(m / 440) : NaN;
        add('Reference-tone generator', r.length > 20 && Math.abs(err) < 2, 'triangle at 440 Hz measured ' + m.toFixed(2) + ' Hz (' + err.toFixed(2) + ' cents)');
      }).catch(function (e) { add('Reference-tone generator', false, String(e && e.message || e)); });
    });
    tests.push(function () {                                       // 3. WAV -> decodeAudioData -> tracker (the file-upload path)
      var wav = S.encodeWav(new S.Note('guitar', { sampleRate: 44100, freq: 196, seed: 2, dur: 1.5 }).renderAll(), 44100), oc = new OAC(1, 44100, 44100);
      return new Promise(function (res, rej) { var p = oc.decodeAudioData(wav.buffer.slice(0), res, rej); if (p && p.catch) p.catch(rej); }).then(function (ab) {
        var x = ab.getChannelData(0), tr = new P.Tracker({ sampleRate: ab.sampleRate }), r = [];
        tr.push(x, x.length, function (res) { if (res.t > 0.4 && res.t < 1.2 && res.voiced) r.push(res.sf); });
        var m = med(r), err = m ? 1200 * Math.log2(m / 196) : NaN;
        add('Audio file decoding', r.length > 20 && Math.abs(err) < 3, 'WAV decoded (' + ab.length + ' samples), 196 Hz string measured ' + m.toFixed(2) + ' Hz (' + err.toFixed(2) + ' cents)');
      }).catch(function (e) { add('Audio file decoding', false, String(e && e.message || e)); });
    });
    return tests.reduce(function (p, t) { return p.then(t); }, Promise.resolve()).then(function () { return results; });
  }

  window.AudioIO = { support: support, envForMic: envForMic, ctx: ctx, resume: resume, fminFor: fminFor, MicInput: MicInput, DemoInput: DemoInput, FileInput: FileInput, ToneOut: ToneOut, decodeFile: decodeFile, selfTest: selfTest, workletSource: workletSource, buildTone: buildTone };
})();
