/**
 * app.js - state, UI wiring, the render loop, dialogs and keyboard handling. All audio and drawing code lives in audio.js / views.js,
 * all maths in js/core. Nothing here makes a network request or stores audio.
 */
(function () {
  'use strict';
  var N = window.TunerNotes, P = window.TunerPitch, S = window.TunerSynth, SP = window.TunerSpectro, MIC = window.TunerMic, PR = window.TunerPractice, V = window.TunerViews, IO = window.AudioIO;
  var $ = function (id) { return document.getElementById(id); };
  var COLS = 60, SECS = 10, ROWS = 360;
  var RANGES = { guitar: [60, 2000], voice: [80, 4000], bass: [30, 1000], wide: [30, 8000] };
  var VIEW_LABEL = { spectrogram: 'Spectrogram: frequency on a logarithmic axis against time, with the detected pitch overlaid', trace: 'Pitch over time with scale lanes', spectrum: 'Spectrum: level against frequency with harmonic markers', wave: 'Waveform of the most recent samples' };
  var MQ_REDUCED = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  // ------------------------------------------------------------------------------------------------ state
  var DEFAULTS = { mode: 'chromatic', view: 'spectrogram', gauge: 'needle', a4: 440, temperament: 'equal', tonic: 0, transpose: 0, flats: false, instrument: 'Guitar', tuning: 'guitar-standard', autoString: true, lockedString: -1, scale: 'major', scaleRoot: 0, cmap: 'inferno', range: 'guitar', dbspan: 80, harmonics: true, gateDb: -50, theme: 'auto', toneMidi: 69, toneWave: 'sine', toneLevel: 0.4, demoKind: 'guitar', demoAuto: true, demoDetune: 0, demoHold: false, demoHear: false };
  var St = Object.assign({}, DEFAULTS), KEEP = Object.keys(DEFAULTS);
  St.frozen = false;
  try { var saved = JSON.parse(localStorage.getItem('tuner.v1') || 'null'); if (saved) KEEP.forEach(function (k) { if (saved[k] !== undefined && typeof saved[k] === typeof DEFAULTS[k]) St[k] = saved[k]; }); } catch (e) {}
  function persist() { try { var o = {}; KEEP.forEach(function (k) { o[k] = St[k]; }); localStorage.setItem('tuner.v1', JSON.stringify(o)); } catch (e) {} }
  if (!N.TUNINGS[St.tuning]) St.tuning = DEFAULTS.tuning; if (!N.TEMPERAMENTS[St.temperament]) St.temperament = 'equal'; St.a4 = N.clampA4(St.a4); if (!RANGES[St.range]) St.range = 'guitar';

  var R = { raw: { t: 0, rms: 0, level: 0, db: -120, yinF: 0, yinC: 0, mpmF: 0, mpmC: 0, f: 0, conf: 0, voiced: 0, sf: 0, agree: 0, gated: 0 }, colF: 0, lastFrameAt: 0, frames: 0, stringIdx: -1, prevMidi: null, tuned: [], tunedSince: [], fps: 0, drawMs: 0, demoNow: null, error: null,
    read: { live: false, held: false, name: '', octave: '', label: '', cents: 0, hz: 0, midi: 0, target: 0, stringIdx: -1, stringName: '' } };
  var src = null, sg = null, specView = new V.SpectrogramView(COLS * SECS, ROWS), spectrumView = new V.SpectrumView(), waveView = new V.WaveView(), traceView = new V.TraceView(), gauge = new V.Gauge(), hist = new V.HistoryChart();
  var game = new PR.HoldGame(), stats = new PR.SessionStats(), tone = new IO.ToneOut(), history = [];
  var vib = { buf: new Float64Array(256), tmp: new Float64Array(256), n: 0, head: 0, out: { present: false, rate: 0, extent: 0 }, last: 0, seen: 0 };

  function opts() { return { a4: St.a4, temperament: St.temperament, tonic: St.tonic, transpose: St.transpose, flats: St.flats }; }
  function reduced() { return !!MQ_REDUCED.matches; }

  // ------------------------------------------------------------------------------------------------ populate controls
  function fill(sel, items, value) { sel.innerHTML = ''; items.forEach(function (it) { var o = document.createElement('option'); o.value = it[0]; o.textContent = it[1]; sel.appendChild(o); }); if (value !== undefined) sel.value = String(value); }
  var NOTE_PC = N.SHARP.map(function (n, i) { return [i, n]; });
  function populate() {
    fill($('demoKind'), S.KINDS.map(function (k) { return [k, S.KIND_LABEL[k]]; }), St.demoKind);
    var notes = []; for (var m = 38; m <= 88; m++) notes.push([m, N.fullName(m)]); fill($('demoNote'), notes, 52);
    var groups = []; Object.keys(N.TUNINGS).forEach(function (id) { var g = N.TUNINGS[id].group; if (groups.indexOf(g) < 0) groups.push(g); });
    fill($('instrument'), groups.map(function (g) { return [g, g]; }), St.instrument); fillTunings();
    fill($('scale'), Object.keys(N.SCALES).map(function (k) { return [k, N.SCALES[k].label]; }), St.scale); fill($('scaleRoot'), NOTE_PC, St.scaleRoot);
    fill($('temperament'), Object.keys(N.TEMPERAMENTS).map(function (k) { return [k, N.TEMPERAMENTS[k].label]; }), St.temperament); fill($('tonic'), NOTE_PC, St.tonic);
    fill($('transpose'), N.TRANSPOSITIONS.map(function (t) { return [t.semis, t.label]; }), St.transpose);
    $('accidental').value = St.flats ? 'flat' : 'sharp'; $('range').value = St.range; $('cmap').value = St.cmap; $('dbspan').value = String(St.dbspan); $('harm').checked = St.harmonics;
    $('gate').value = St.gateDb; $('gateOut').textContent = St.gateDb + ' dB'; $('toneWave').value = St.toneWave; $('toneLevel').value = St.toneLevel;
    $('demoAuto').checked = St.demoAuto; $('demoDetune').value = St.demoDetune; $('demoHold').checked = St.demoHold; $('demoHear').checked = St.demoHear; $('autoString').checked = St.autoString;
    setA4(St.a4, true); updateDetuneOut();
  }
  function fillTunings() {
    var ids = Object.keys(N.TUNINGS).filter(function (id) { return N.TUNINGS[id].group === St.instrument; });
    if (ids.indexOf(St.tuning) < 0) St.tuning = ids[0];
    fill($('tuning'), ids.map(function (id) { return [id, N.TUNINGS[id].label]; }), St.tuning);
  }

  // ------------------------------------------------------------------------------------------------ theme + palette
  function applyTheme() {
    var root = document.documentElement; if (St.theme === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', St.theme);
    var label = { auto: 'automatic', light: 'light', dark: 'dark' }[St.theme]; $('btnTheme').setAttribute('aria-label', 'Theme: ' + label + ' (press to change)'); $('btnTheme').title = 'Theme: ' + label + ' (T)';
    var mc = document.querySelector('meta[name="theme-color"]'); if (mc) mc.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg').trim() || '#0e0f12');
    V.readPalette(); paintColorBar(); drawHistory();
  }
  function paintColorBar() { var st = SP.STOPS[St.cmap]; $('cbar').style.background = 'linear-gradient(90deg,' + st.join(',') + ')'; }
  if (window.matchMedia) { try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () { setTimeout(applyTheme, 30); }); } catch (e) {} }

  // ------------------------------------------------------------------------------------------------ analysis plumbing
  function attach(sr) {
    if (sg && sg.sampleRate === sr) return;
    var rg = RANGES[St.range]; sg = new SP.Spectrogram({ sampleRate: sr, rows: ROWS, colsPerSec: COLS, fmin: rg[0], fmax: rg[1] });
    specView.clear();
  }
  function onColumn(rows) { specView.addColumn(rows, R.colF); }
  function onFrame(r, pcm) {
    if (St.frozen || !sg) return;
    var raw = R.raw; for (var k in r) raw[k] = r[k];
    R.colF = r.sf > 0 ? r.sf : 0; R.lastFrameAt = performance.now(); R.frames++;
    sg.push(pcm, pcm.length, onColumn);
    var v = vib; v.buf[v.head] = r.sf > 0 && r.voiced ? 1200 * Math.log(r.sf / 55) / Math.LN2 : NaN; v.head = (v.head + 1) & 255; if (v.n < 256) v.n++;
  }
  function wantedFmin() { return St.mode === 'instrument' ? IO.fminFor(St.tuning) : 50; }

  // ------------------------------------------------------------------------------------------------ sources
  function srcLabel() { return !src ? 'No input selected' : src.kind === 'mic' ? 'Microphone (' + src.backend + ')' : src.kind === 'demo' ? 'Demo: ' + S.KIND_LABEL[src.source.kind] : 'File: ' + src.name; }
  function setChip(state, text) { $('srcChip').dataset.s = state; $('srcText').textContent = text; }
  function afterStart() {
    attach(src.sampleRate); R.stringIdx = -1; R.prevMidi = null; R.tuned = []; R.tunedSince = []; R.raw.sf = 0; R.raw.voiced = 0; R.error = null; St.frozen = false; vib.n = 0; stats.reset(); game.reset(false);
    $('landing').hidden = true; $('banner').hidden = true; $('btnStop').hidden = false;
    $('demoBar').hidden = src.kind !== 'demo'; $('fileBar').hidden = src.kind !== 'file';
    ['btnMic', 'btnDemo', 'btnFile'].forEach(function (id) { var on = (id === 'btnMic' && src.kind === 'mic') || (id === 'btnDemo' && src.kind === 'demo') || (id === 'btnFile' && src.kind === 'file'); $(id).classList.toggle('on', on); });
    setChip('live', srcLabel()); renderStrings();
  }
  function saveSession() {
    var s = stats.summary();
    if (s.voiced >= 3) { history = PR.appendSession(history, { t: Date.now(), mode: St.mode, minutes: Math.max(1, Math.round(s.duration / 60)), meanAbs: s.meanAbs, within5: s.within5, score: game.score }, 60); try { localStorage.setItem('tuner.history.v1', JSON.stringify(history)); } catch (e) {} drawHistory(); }
    stats.reset();
  }
  function stopSource(silent) {
    if (src) { try { src.stop(); } catch (e) {} saveSession(); }
    src = null; R.raw.sf = 0; R.raw.voiced = 0; R.colF = 0; R.read.live = false;
    $('btnStop').hidden = true; $('demoBar').hidden = true; $('fileBar').hidden = true; ['btnMic', 'btnDemo', 'btnFile'].forEach(function (id) { $(id).classList.remove('on'); });
    if (!silent) { $('landing').hidden = false; setChip('idle', 'No input selected'); specView.clear(); St.frozen = false; }
  }
  function showBanner(err, extra) {
    var b = $('banner'); b.innerHTML = ''; var t = document.createElement('b'); t.textContent = err.title; b.appendChild(t);
    var p = document.createElement('span'); p.textContent = err.message; b.appendChild(p);
    if (err.tips && err.tips.length) { var ul = document.createElement('ul'); err.tips.forEach(function (x) { var li = document.createElement('li'); li.textContent = x; ul.appendChild(li); }); b.appendChild(ul); }
    var d = document.createElement('button'); d.className = 'btn sm primary'; d.type = 'button'; d.textContent = 'Use the demo'; d.onclick = startDemo; b.appendChild(d);
    var m = document.createElement('button'); m.className = 'btn sm'; m.type = 'button'; m.textContent = 'Open an audio file'; m.onclick = function () { $('fileIn').click(); }; b.appendChild(m);
    b.hidden = false; $('landing').hidden = true; setChip('error', err.title);
  }

  function demoPlan() {
    var kind = St.demoKind, notes;
    if (kind === 'guitar' || kind === 'noisy') notes = St.mode === 'instrument' ? N.TUNINGS[St.tuning].strings.map(function (s) { return s.midi; }) : undefined;
    else if (kind === 'voice' && St.mode === 'voice') {
      var steps = N.SCALES[St.scale].steps, base = 60 + St.scaleRoot - (St.scaleRoot > 6 ? 12 : 0), pat = [0, 2, 4, 2, 1, 3, 5, 3, 0, 4, 6, 4];
      notes = pat.map(function (i) { return base + steps[i % steps.length] + 12 * Math.floor(i / steps.length); });
    }
    var basePlan = S.defaultPlan(kind, { notes: notes, detunes: St.demoAuto ? undefined : [St.demoDetune] }), held = null;
    return function () {
      if (St.demoHold) { if (!held) held = basePlan(); return { midi: held.midi, detune: St.demoAuto ? held.detune : St.demoDetune, dur: 12 }; }
      held = basePlan(); return held;
    };
  }
  function startDemo() {
    stopSource(true);
    var d = new IO.DemoInput({ onFrame: onFrame, next: demoPlan(), demoKind: St.demoKind, fmin: wantedFmin(), gateDb: St.gateDb, onNote: function (info) { R.demoNow = info; updateDemoNow(); } });
    d.hear = St.demoHear; src = d; closeDialogs(); return d.start().then(function () { afterStart(); });
  }
  function startMic() {
    stopSource(true); var m = new IO.MicInput({ onFrame: onFrame, fmin: wantedFmin(), gateDb: St.gateDb, onState: function (s) { if (s === 'ended' && src === m) { stopSource(); showBanner({ title: 'The microphone stopped', message: 'The browser or the system ended the microphone stream. Nothing was recorded.', tips: ['Press "Use the microphone" to start again, or try the demo.'] }); } } });
    return m.start().then(function () { src = m; afterStart(); }, function (e) { R.error = MIC.classifyError(e && e.envError ? e.envError : e); if (e && e.message && (e.name === 'TypeError' || e.name === 'SecurityError') && !/getUserMedia/.test(e.message)) R.error.message = e.message; throw R.error; });
  }
  function openFile(file) {
    if (!file) return Promise.resolve();
    return IO.decodeFile(file).then(function (dec) {
      stopSource(true); var f = new IO.FileInput({ onFrame: onFrame, fmin: wantedFmin(), gateDb: St.gateDb }, dec);
      f.loop = $('fileLoop').checked; f.hear = $('fileHear').checked; src = f; $('fileName').textContent = dec.name; return f.start().then(function () { afterStart(); updateFileBar(); });
    }).catch(function (e) { stopSource(true); showBanner({ title: 'That file could not be opened', message: e.message || String(e), tips: ['Try a WAV, MP3, M4A, OGG or FLAC file.', 'Files are decoded inside this page and are never uploaded.'] }); });
  }

  // ------------------------------------------------------------------------------------------------ strings + readout
  function renderStrings() {
    var box = $('strings'); box.innerHTML = ''; var strs = N.TUNINGS[St.tuning].strings, o = opts();
    strs.forEach(function (s, i) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'str'; b.dataset.i = i; b.setAttribute('aria-pressed', 'false');
      var shown = s.midi + St.transpose; b.innerHTML = '<b>' + N.noteName(shown, St.flats) + '</b><em>' + N.fullName(shown, St.flats) + ' · ' + N.targetFreq(s.midi, o).toFixed(1) + '</em>';
      b.title = 'String ' + (i + 1) + ': ' + N.fullName(s.midi, St.flats) + '. Click to lock this string as the target; Shift+click plays its reference tone.';
      b.onclick = function (ev) { if (ev.shiftKey) { St.toneMidi = s.midi; updateTone(true, false); return; } lockString(St.lockedString === i ? -1 : i); };
      box.appendChild(b);
    });
    R.tuned = []; R.tunedSince = []; markStrings();
  }
  function lockString(i) { St.lockedString = i; St.autoString = i < 0; $('autoString').checked = St.autoString; markStrings(); persist(); }
  function markStrings() {
    var kids = $('strings').children;
    for (var i = 0; i < kids.length; i++) { kids[i].setAttribute('aria-pressed', St.lockedString === i ? 'true' : 'false'); kids[i].classList.toggle('cur', R.read.live && R.stringIdx === i && St.lockedString < 0); kids[i].classList.toggle('tuned', !!R.tuned[i]); }
  }

  var shown = {};
  function setText(id, v) { if (shown[id] !== v) { shown[id] = v; $(id).textContent = v; } }
  function setData(id, k, v) { var key = id + '.' + k; if (shown[key] !== v) { shown[key] = v; $(id).dataset[k] = v; } }
  var lastText = 0, lastLive = 0, lastAnnounce = '', lastTuned = 0;

  function computeReading(now) {
    if (St.frozen) return;
    var r = R.raw, rd = R.read, live = !!src && r.sf > 0 && now - R.lastFrameAt < 500;
    rd.live = !!src && r.voiced === 1 && r.sf > 0 && now - R.lastFrameAt < 500; rd.held = live && !rd.live;
    if (!live) { rd.hz = 0; return; }
    var f = r.sf, o = opts(), an;
    if (St.mode === 'instrument') {
      var ns = N.nearestString(f, St.tuning, o, R.stringIdx, 25), idx = St.lockedString >= 0 ? St.lockedString : ns.index, st = N.TUNINGS[St.tuning].strings[idx], tf = N.targetFreq(st.midi, o);
      R.stringIdx = idx; rd.stringIdx = idx; rd.stringName = N.fullName(st.midi + St.transpose, St.flats); rd.far = St.lockedString < 0 && ns.far;
      rd.midi = st.midi; rd.target = tf; rd.cents = N.centsBetween(f, tf); rd.name = N.noteName(st.midi + St.transpose, St.flats); rd.octave = String(N.octaveOf(st.midi + St.transpose)); rd.label = rd.name + rd.octave;
    } else {
      an = N.analyze(f, o, R.prevMidi); R.prevMidi = an.midi; rd.midi = an.midi; rd.target = an.target; rd.cents = an.cents; rd.name = an.name; rd.octave = String(an.octave); rd.label = an.label; rd.stringIdx = -1; rd.far = false;
    }
    rd.hz = f;
  }
  function centsText(c) { var a = Math.abs(c); return a < 0.5 ? '0 ¢' : (c > 0 ? '+' : '−') + Math.round(a) + ' ¢'; }
  function updateReadout(now, dt) {
    var rd = R.read, r = R.raw, active = rd.live || rd.held, inTune = rd.live && Math.abs(rd.cents) <= 5;
    if (now - lastText > 55) {
      lastText = now;
      if (active && rd.hz > 0) {
        setText('noteName', rd.name); setText('noteOct', rd.octave); setText('hzVal', rd.hz.toFixed(1));
        setText('tgtVal', St.mode === 'instrument' ? (rd.far ? 'off every string' : 'string ' + (rd.stringIdx + 1) + ' · ' + rd.target.toFixed(2) + ' Hz') : 'target ' + rd.target.toFixed(2) + ' Hz');
        var s = inTune ? 'in' : rd.cents < 0 ? 'flat' : 'sharp'; setText('centsVal', inTune ? 'in tune · ' + centsText(rd.cents) : Math.abs(rd.cents) > 300 ? 'far ' + (rd.cents < 0 ? 'flat' : 'sharp') : centsText(rd.cents) + (rd.cents < 0 ? ' flat' : ' sharp')); setData('centsVal', 's', s);
        setData('readout', 's', rd.held ? 'held' : inTune ? 'in' : 'live');
      } else {
        setText('noteName', '–'); setText('noteOct', ''); setText('hzVal', '—'); setText('centsVal', '—'); setData('centsVal', 's', 'none'); setData('readout', 's', 'idle');
        setText('tgtVal', !src ? 'choose an input to begin' : St.frozen ? 'display frozen' : src.kind === 'file' && src.paused ? 'paused' : 'listening…');
      }
      var run = !!src && !St.frozen;
      setText('yinF', run && r.yinF > 0 ? r.yinF.toFixed(2) + ' Hz' : '—'); setText('yinC', run && r.yinF > 0 ? (r.yinC * 100).toFixed(0) + '%' : '');
      setText('mpmF', run && r.mpmF > 0 ? r.mpmF.toFixed(2) + ' Hz' : '—'); setText('mpmC', run && r.mpmF > 0 ? (r.mpmC * 100).toFixed(0) + '%' : '');
      $('detYin').classList.toggle('off', !(run && r.yinF > 0 && r.yinC >= 0.45)); $('detMpm').classList.toggle('off', !(run && r.mpmF > 0 && r.mpmC >= 0.55));
      var cf = run ? r.conf : 0; $('confFill').style.width = (cf * 100).toFixed(0) + '%'; setText('confVal', (cf * 100).toFixed(0) + '%'); $('conf').setAttribute('aria-valuenow', (cf * 100).toFixed(0)); $('confMark').style.left = '50%';
      // strings: track "tuned" (within 5 cents for 0.6 s)
      if (St.mode === 'instrument') {
        var i = rd.stringIdx, changed = false;
        if (rd.live && i >= 0) { if (Math.abs(rd.cents) <= 5) { if (!R.tunedSince[i]) R.tunedSince[i] = now; else if (now - R.tunedSince[i] > 600 && !R.tuned[i]) { R.tuned[i] = true; changed = true; } } else R.tunedSince[i] = 0; }
        if (changed || R.stringIdx !== lastTuned) { lastTuned = R.stringIdx; markStrings(); }
      }
      // announcements for screen readers: only when the note or the in-tune state changes, at most every 1.5 s
      if (active && rd.live) { var msg = rd.label + ', ' + (inTune ? 'in tune' : Math.round(Math.abs(rd.cents)) + ' cents ' + (rd.cents < 0 ? 'flat' : 'sharp')), key = rd.label + (inTune ? 'in' : rd.cents < 0 ? 'f' : 's'); if (key !== lastAnnounce && now - lastLive > 1500) { lastAnnounce = key; lastLive = now; $('live').textContent = msg; } }
    }
  }

  // ------------------------------------------------------------------------------------------------ voice: vibrato
  function updateVibrato(now) {
    if (St.mode !== 'voice' || now - vib.last < 200) return; vib.last = now;
    var fs = src ? src.sampleRate / src.hop : 100, maxN = Math.min(vib.n, Math.round(fs * 2.2)), n = 0, i;
    while (n < maxN && vib.buf[(vib.head - 1 - n + 512) & 255] === vib.buf[(vib.head - 1 - n + 512) & 255]) n++;     // newest unbroken voiced run (NaN = no pitch)
    var o = vib.out;
    if (n >= Math.round(fs * 0.9) && R.read.live) { for (i = 0; i < n; i++) vib.tmp[i] = vib.buf[(vib.head - n + i + 512) & 255]; P.vibrato(vib.tmp, n, fs, o); vib.seen = o.present ? now : vib.seen; }
    var show = o.present && (R.read.live || now - vib.seen < 600);
    $('vib').classList.toggle('on', !!show);
    setText('vibRate', show ? o.rate.toFixed(1) + ' Hz' : '—'); setText('vibExt', show ? '±' + Math.round(o.extent) + ' ¢' : '');
    setText('vibNote', show ? (o.rate < 4.5 ? 'slow vibrato' : o.rate > 7 ? 'fast vibrato' : 'natural vibrato range (5 to 7 Hz)') : R.read.live ? (n < Math.round(fs * 0.9) ? 'measuring… hold the note' : 'steady, no vibrato') : 'sing a held note');
  }

  // ------------------------------------------------------------------------------------------------ practice: game, tone, history
  var lastGameUi = 0;
  function updateGame(now, dt) {
    var c = R.read.live ? R.read.cents : null;
    if (src && !St.frozen) { game.update(dt, c); stats.add(dt, c); }
    if (game.justCompleted) {
      $('ppGame').classList.remove('flash'); void $('ppGame').offsetWidth; $('ppGame').classList.add('flash');
      setText('gameLast', '+' + game.lastGain + ' points (steadiness ±' + game.lastStability.toFixed(1) + ' ¢)'); $('live').textContent = 'Held for 3 seconds, plus ' + game.lastGain + ' points';
    }
    if (now - lastGameUi < 50) return; lastGameUi = now;
    $('ringFg').style.strokeDashoffset = (169.6 * (1 - game.progress)).toFixed(1);
    $('ringFg').parentNode.parentNode.classList.toggle('ok', game.hold > 0);
    setText('holdTime', game.hold.toFixed(1)); setText('gScore', String(game.score)); setText('gHolds', String(game.holds)); setText('gCombo', String(game.combo));
    setText('gameMsg', !src ? 'Stay within ±5 cents of the note for 3 seconds. Needs a pitch: start the demo, a microphone or a file.' : game.hold > 0 ? 'Hold it… ' + (game.holdSec - game.hold).toFixed(1) + ' s to go' : R.read.live ? (Math.abs(R.read.cents) <= 5 ? 'In the zone: keep steady' : 'Get within ±5 cents (now ' + centsText(R.read.cents) + ')') : 'Play or sing a steady note');
  }
  function toneFreq() { return N.targetFreq(St.toneMidi, opts()); }
  function updateTone(forcePlay, drone) {
    var f = toneFreq(); setText('toneName', N.fullName(St.toneMidi, St.flats)); setText('toneHz', f.toFixed(2) + ' Hz');
    if (forcePlay) { tone.start(f, St.toneWave, St.toneLevel, !!drone).then(syncToneButtons); } else tone.update(f, St.toneWave, St.toneLevel);
    syncToneButtons();
  }
  function syncToneButtons() { $('tonePlay').textContent = tone.playing && tone.mode === 'tone' ? 'Stop tone' : 'Play tone'; $('toneDrone').textContent = tone.playing && tone.mode === 'drone' ? 'Stop drone' : 'Drone'; $('toneDrone').classList.toggle('on', tone.playing && tone.mode === 'drone'); $('tonePlay').classList.toggle('primary', !(tone.playing && tone.mode === 'drone')); }
  function toggleTone(drone) { if (tone.playing && tone.mode === (drone ? 'drone' : 'tone')) { tone.stop(); syncToneButtons(); } else updateTone(true, drone); }

  function loadHistory() { try { var h = JSON.parse(localStorage.getItem('tuner.history.v1') || 'null'); if (Array.isArray(h) && h.length) { history = h; return; } } catch (e) {} history = PR.sampleHistory(); }
  function drawHistory() {
    hist.draw($('histCanvas'), history); var sample = history.length > 0 && history.every(function (h) { return h.sample; });
    $('histSample').hidden = !sample; setText('histNote', sample ? 'Mock sessions: your own replace them' : history.length + ' session' + (history.length === 1 ? '' : 's') + ' saved in this browser');
    var tb = $('histTable').tBodies[0]; tb.innerHTML = ''; history.slice(-12).forEach(function (h) { var tr = tb.insertRow(); [new Date(h.t).toLocaleDateString(), h.mode, String(h.score), Math.round(h.within5 * 100) + '%'].forEach(function (v) { tr.insertCell().textContent = v; }); });
  }

  // ------------------------------------------------------------------------------------------------ demo + file bars
  function updateDemoNow() {
    var c = R.demoNow; if (!c) return; var d = c.detune, nm = c.midi !== undefined ? N.fullName(c.midi) : '?';
    $('demoNow').textContent = 'Playing ' + nm + ' · ' + c.freq.toFixed(2) + ' Hz · detuned ' + (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(Math.round(d)) + ' ¢ (tuned to A4 = 440)';
  }
  function updateDetuneOut() { $('demoDetuneOut').textContent = St.demoAuto ? 'auto' : (St.demoDetune > 0 ? '+' : St.demoDetune < 0 ? '−' : '') + Math.abs(St.demoDetune) + ' ¢'; $('demoDetune').disabled = St.demoAuto; }
  function fmtTime(t) { var m = Math.floor(t / 60), s = Math.floor(t % 60); return m + ':' + (s < 10 ? '0' : '') + s; }
  var lastFileUi = 0;
  function updateFileBar(now) { if (!src || src.kind !== 'file') return; if (now && now - lastFileUi < 250) return; lastFileUi = now || 0; var t = src.time(); if (document.activeElement !== $('fileSeek')) $('fileSeek').value = Math.round(t / src.duration * 1000); setText('fileTime', fmtTime(t) + ' / ' + fmtTime(src.duration)); $('filePlay').textContent = src.paused ? 'Play' : 'Pause'; }

  // ------------------------------------------------------------------------------------------------ view + mode switching
  function setMode(m, fromUser) {
    St.mode = m; document.querySelectorAll('.modes [role=tab]').forEach(function (b) { var on = b.dataset.mode === m; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
    $('panelInstr').hidden = m !== 'instrument'; $('panelVoice').hidden = m !== 'voice';
    if (m === 'voice' && St.view === 'spectrogram' && fromUser) setView('trace', true); else if (m !== 'voice' && St.view === 'trace' && fromUser) setView('spectrogram', true);
    R.prevMidi = null; R.stringIdx = -1; if (m === 'instrument') renderStrings(); persist(); refreshSource();
  }
  function refreshSource() {
    if (!src) return; if (src.configure) src.configure({ fmin: wantedFmin(), gateDb: St.gateDb });
    if (src.kind === 'demo') { src.source.next = demoPlan(); src.source.note = null; }
  }
  function setView(v, quiet) {
    St.view = v; document.querySelectorAll('.vtabs [role=tab]').forEach(function (b) { var on = b.dataset.view === v; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
    $('vizCanvas').setAttribute('aria-label', VIEW_LABEL[v]); var sp = v === 'spectrogram'; $('cmap').parentNode.hidden = !sp; $('dbspan').parentNode.hidden = !sp; $('cbar').hidden = !sp; $('harm').parentNode.hidden = v === 'wave' || v === 'trace'; $('range').parentNode.hidden = v === 'wave' || v === 'trace';
    persist();
  }
  function setA4(v, quiet) {
    St.a4 = N.clampA4(Math.round(v * 2) / 2); $('a4').value = St.a4; $('a4r').value = Math.round(St.a4);
    if (!quiet) { renderStrings(); updateTone(false); persist(); R.prevMidi = null; } else { }
  }
  function setRange() { var rg = RANGES[St.range]; if (sg) sg.setRange(rg[0], rg[1]); specView.clear(); persist(); }
  function setSpecScale() { specView.ceil = -10; specView.floor = -10 - St.dbspan; specView.setMap(St.cmap); specView.clear(); spectrumView.key = ''; paintColorBar(); }

  // ------------------------------------------------------------------------------------------------ dialogs
  function anyDialogOpen() { return $('intro').open || $('help').open; }
  function closeDialogs() { if ($('intro').open) $('intro').close('closed'); if ($('help').open) $('help').close('closed'); }
  function openIntro() {
    var dlg = $('intro'), env = MIC.checkEnvironment(IO.envForMic()), e = $('introEnv'); $('introErr').hidden = true;
    e.className = 'envline'; e.textContent = env.ok ? 'Checking the permission state…' : env.message; if (!env.ok) e.classList.add('bad');
    $('introAllow').disabled = !env.ok; $('introAllow').textContent = env.ok ? 'Continue: the browser will ask' : 'Microphone unavailable here';
    if (env.ok && navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: 'microphone' }).then(function (p) { var t = { granted: 'The browser has already allowed this site to use the microphone; it will start right away.', denied: 'The browser is currently blocking the microphone for this site. See the steps above to unblock it, or use the demo.', prompt: 'The browser has not been asked yet; it will show its own prompt next.' }[p.state]; if (t) { e.textContent = t; if (p.state === 'denied') e.classList.add('bad'); } }, function () { e.textContent = 'The browser will show its own permission prompt next.'; });
    } else if (env.ok) e.textContent = 'The browser will show its own permission prompt next.';
    if (!dlg.open) dlg.showModal();
  }
  function showIntroError(err) {
    var box = $('introErr'); box.innerHTML = ''; var t = document.createElement('b'); t.textContent = err.title; box.appendChild(t); var p = document.createElement('span'); p.textContent = err.message; box.appendChild(p);
    var ul = document.createElement('ul'); (err.tips || []).forEach(function (x) { var li = document.createElement('li'); li.textContent = x; ul.appendChild(li); }); box.appendChild(ul); box.hidden = false; setChip('error', err.title);
    $('introAllow').textContent = 'Try the microphone again';
  }
  function wireDialogs() {
    $('introAllow').addEventListener('click', function (ev) {
      ev.preventDefault(); var btn = $('introAllow'); btn.disabled = true; btn.textContent = 'Waiting for the browser…';
      startMic().then(function () { $('intro').close('mic'); }, function (err) { btn.disabled = false; showIntroError(err); });
    });
    $('intro').addEventListener('close', function () { var v = $('intro').returnValue; if (v === 'demo') startDemo(); else if (v === 'file') $('fileIn').click(); });
    $('btnHelp').onclick = function () { fillSupport(); $('help').showModal(); };
    $('selfTest').onclick = function () {
      var out = $('stOut'), b = $('selfTest'); b.disabled = true; out.innerHTML = '<li>Running…</li>';
      IO.selfTest().then(function (res) { out.innerHTML = ''; res.forEach(function (r) { var li = document.createElement('li'); li.className = r.ok ? 'ok' : 'no'; var bb = document.createElement('b'); bb.className = r.ok ? 'ok' : 'no'; bb.textContent = r.ok ? 'PASS ' : 'FAIL '; li.appendChild(bb); li.appendChild(document.createTextNode(r.name + ': ' + r.detail)); out.appendChild(li); }); window.TunerApp.selfTestResults = res; }).then(function () { b.disabled = false; });
    };
  }
  function fillSupport() { var s = IO.support(); $('stBackend').textContent = 'AudioWorklet ' + (s.worklet ? 'yes' : 'no') + ' · getUserMedia ' + (s.getUserMedia ? 'yes' : 'no') + ' · secure context ' + (s.secure ? 'yes' : 'no'); }

  // ------------------------------------------------------------------------------------------------ events
  function tabKeys(list) {
    list.addEventListener('keydown', function (ev) {
      if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return; var tabs = Array.prototype.slice.call(list.querySelectorAll('[role=tab]')), i = tabs.indexOf(document.activeElement); if (i < 0) return;
      var j = (i + (ev.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length; tabs[j].focus(); tabs[j].click(); ev.preventDefault(); ev.stopPropagation();
    });
  }
  function bind() {
    document.querySelectorAll('.modes [role=tab]').forEach(function (b) { b.onclick = function () { setMode(b.dataset.mode, true); }; });
    document.querySelectorAll('.vtabs [role=tab]').forEach(function (b) { b.onclick = function () { setView(b.dataset.view); }; });
    tabKeys(document.querySelector('.modes')); tabKeys(document.querySelector('.vtabs'));
    $('btnMic').onclick = $('lMic').onclick = openIntro; $('btnDemo').onclick = $('lDemo').onclick = function () { if (src && src.kind === 'demo') stopSource(); else startDemo(); };
    $('btnFile').onclick = $('lFile').onclick = function () { $('fileIn').click(); }; $('btnStop').onclick = function () { stopSource(); };
    $('fileIn').onchange = function () { var f = $('fileIn').files[0]; $('fileIn').value = ''; openFile(f); };
    $('btnTheme').onclick = function () { St.theme = { auto: 'light', light: 'dark', dark: 'auto' }[St.theme]; applyTheme(); persist(); };
    $('gaugeStyle').onclick = toggleGauge;
    $('a4').onchange = function () { setA4(parseFloat($('a4').value) || 440); }; $('a4r').oninput = function () { setA4(parseFloat($('a4r').value)); };
    $('a4dn').onclick = function () { setA4(St.a4 - 1); }; $('a4up').onclick = function () { setA4(St.a4 + 1); };
    $('temperament').onchange = function () { St.temperament = $('temperament').value; renderStrings(); updateTone(false); persist(); }; $('tonic').onchange = function () { St.tonic = +$('tonic').value; renderStrings(); updateTone(false); persist(); };
    $('transpose').onchange = function () { St.transpose = +$('transpose').value; renderStrings(); persist(); R.prevMidi = null; }; $('accidental').onchange = function () { St.flats = $('accidental').value === 'flat'; renderStrings(); updateTone(false); persist(); };
    $('gate').oninput = function () { St.gateDb = +$('gate').value; $('gateOut').textContent = St.gateDb + ' dB'; if (src && src.configure) src.configure({ gateDb: St.gateDb }); persist(); };
    $('instrument').onchange = function () { St.instrument = $('instrument').value; fillTunings(); St.lockedString = -1; St.autoString = true; $('autoString').checked = true; renderStrings(); refreshSource(); persist(); };
    $('tuning').onchange = function () { St.tuning = $('tuning').value; St.lockedString = -1; St.autoString = true; $('autoString').checked = true; renderStrings(); refreshSource(); persist(); };
    $('autoString').onchange = function () { St.autoString = $('autoString').checked; if (St.autoString) lockString(-1); else if (R.stringIdx >= 0) lockString(R.stringIdx); else { St.autoString = true; $('autoString').checked = true; } };
    $('scale').onchange = function () { St.scale = $('scale').value; refreshSource(); persist(); }; $('scaleRoot').onchange = function () { St.scaleRoot = +$('scaleRoot').value; refreshSource(); persist(); };
    $('range').onchange = function () { St.range = $('range').value; setRange(); }; $('cmap').onchange = function () { St.cmap = $('cmap').value; setSpecScale(); persist(); }; $('dbspan').onchange = function () { St.dbspan = +$('dbspan').value; setSpecScale(); persist(); }; $('harm').onchange = function () { St.harmonics = $('harm').checked; persist(); };
    // demo bar
    $('demoKind').onchange = function () { St.demoKind = $('demoKind').value; if (src && src.kind === 'demo') { src.source.kind = St.demoKind; src.source.next = demoPlan(); src.source.note = null; setChip('live', srcLabel()); } persist(); };
    $('demoAuto').onchange = function () { St.demoAuto = $('demoAuto').checked; updateDetuneOut(); refreshSource(); persist(); };
    $('demoDetune').oninput = function () { St.demoDetune = +$('demoDetune').value; updateDetuneOut(); };
    $('demoDetune').onchange = function () { if (src && src.kind === 'demo' && R.demoNow) { src.source.next = demoPlan(); src.source.playNow({ midi: R.demoNow.midi, detune: St.demoDetune, dur: St.demoHold ? 12 : undefined }); } persist(); };
    $('demoHold').onchange = function () { St.demoHold = $('demoHold').checked; refreshSource(); persist(); };
    $('demoPlay').onclick = function () { if (src && src.kind === 'demo') src.source.playNow({ midi: +$('demoNote').value, detune: St.demoAuto ? 0 : St.demoDetune, dur: St.demoHold ? 12 : undefined }); };
    $('demoNext').onclick = function () { if (src && src.kind === 'demo') src.source.note = null; };
    $('demoHear').onchange = function () { St.demoHear = $('demoHear').checked; if (src && src.kind === 'demo') src.setHear(St.demoHear); persist(); };
    // file bar
    $('filePlay').onclick = function () { if (src && src.kind === 'file') { src.setPaused(!src.paused); updateFileBar(); } };
    $('fileSeek').oninput = function () { if (src && src.kind === 'file') src.seek($('fileSeek').value / 1000 * src.duration); };
    $('fileLoop').onchange = function () { if (src && src.kind === 'file') src.loop = $('fileLoop').checked; }; $('fileHear').onchange = function () { if (src && src.kind === 'file') src.setHear($('fileHear').checked); };
    // practice
    $('toneDn').onclick = function () { St.toneMidi = Math.max(24, St.toneMidi - 1); updateTone(false); persist(); }; $('toneUp').onclick = function () { St.toneMidi = Math.min(108, St.toneMidi + 1); updateTone(false); persist(); };
    $('toneWave').onchange = function () { St.toneWave = $('toneWave').value; updateTone(false); persist(); }; $('toneLevel').oninput = function () { St.toneLevel = +$('toneLevel').value; updateTone(false); persist(); };
    $('tonePlay').onclick = function () { toggleTone(false); }; $('toneDrone').onclick = function () { toggleTone(true); };
    $('gameReset').onclick = function () { game.reset(true); setText('gameLast', ''); };
    // drag and drop
    var depth = 0;
    window.addEventListener('dragenter', function (e) { if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0) { depth++; $('dropVeil').hidden = false; e.preventDefault(); } });
    window.addEventListener('dragover', function (e) { if (!$('dropVeil').hidden) e.preventDefault(); });
    window.addEventListener('dragleave', function () { depth = Math.max(0, depth - 1); if (!depth) $('dropVeil').hidden = true; });
    window.addEventListener('drop', function (e) { depth = 0; $('dropVeil').hidden = true; if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) { e.preventDefault(); openFile(e.dataTransfer.files[0]); } });
    window.addEventListener('pagehide', function () { if (src && src.kind === 'mic') src.stop(); tone.stop(); });
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', function () { drawHistory(); });
  }
  function toggleGauge() { if (reduced()) return; St.gauge = St.gauge === 'needle' ? 'strobe' : 'needle'; $('gaugeStyle').textContent = St.gauge === 'needle' ? 'Needle' : 'Strobe'; persist(); }
  function onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return; var t = e.target, tag = t && t.tagName;
    if (anyDialogOpen()) return;
    if (tag === 'INPUT' && (t.type === 'number' || t.type === 'text')) return; if (tag === 'SELECT' || tag === 'TEXTAREA') return;
    var k = e.key;
    if (k === '?' || (k === '/' && e.shiftKey)) { fillSupport(); $('help').showModal(); }
    else if (k === ' ' && tag !== 'BUTTON') { e.preventDefault(); if (!src) { openIntro(); return; } St.frozen = !St.frozen; if (src.kind === 'file') { src.setPaused(St.frozen); updateFileBar(); } setChip(St.frozen ? 'paused' : 'live', St.frozen ? 'Display frozen' + (src.kind === 'mic' ? ' (microphone still on)' : '') : srcLabel()); }
    else if (k === 'm' || k === 'M') openIntro();
    else if (k === 'd' || k === 'D') $('btnDemo').click();
    else if (k === 'o' || k === 'O') $('fileIn').click();
    else if (k === 'Escape') { if (src) stopSource(); }
    else if (k === '1') setMode('chromatic', true); else if (k === '2') setMode('instrument', true); else if (k === '3') setMode('voice', true);
    else if (k === 'v' || k === 'V') { var vs = ['spectrogram', 'trace', 'spectrum', 'wave']; setView(vs[(vs.indexOf(St.view) + 1) % 4]); }
    else if (k === 'n' || k === 'N') toggleGauge();
    else if (k === '[') setA4(St.a4 - 1); else if (k === ']') setA4(St.a4 + 1);
    else if (k === 't' || k === 'T') $('btnTheme').click();
    else if (k === 'p' || k === 'P') toggleTone(false);
    else if (k === 'g' || k === 'G') $('gameReset').click();
    else if ((k === 'ArrowLeft' || k === 'ArrowRight') && St.mode === 'instrument' && tag !== 'BUTTON') { var n = N.TUNINGS[St.tuning].strings.length, cur = St.lockedString >= 0 ? St.lockedString : Math.max(0, R.stringIdx); lockString((cur + (k === 'ArrowRight' ? 1 : n - 1)) % n); }
  }

  // ------------------------------------------------------------------------------------------------ render loop
  var lastT = performance.now(), lastDraw = 0, fpsT = performance.now(), fpsN = 0;
  function frame(now) {
    var dt = Math.min(0.25, (now - lastT) / 1000); lastT = now; fpsN++; if (now - fpsT >= 1000) { R.fps = fpsN * 1000 / (now - fpsT); fpsN = 0; fpsT = now; }
    var t0 = performance.now();
    computeReading(now); updateReadout(now, dt); updateVibrato(now); updateGame(now, dt); updateFileBar(now);
    if (!reduced() || now - lastDraw > 66) {
      lastDraw = now;
      var live = R.read.live || R.read.held, f0 = live ? R.raw.sf : 0, rd = R.read;
      gauge.draw($('gauge'), { cents: rd.cents, active: rd.live, style: St.gauge, dt: dt, reduced: reduced() });
      if (sg) {
        var vs = { sg: sg, a4: St.a4, f0: f0, harmonics: St.harmonics, trace: true, dt: dt, reduced: reduced(), colsPerSec: COLS, floor: specView.floor, ceil: specView.ceil };
        var cv = $('vizCanvas');
        if (St.view === 'spectrogram') specView.draw(cv, vs);
        else if (St.view === 'spectrum') spectrumView.draw(cv, vs);
        else if (St.view === 'wave') waveView.draw(cv, vs);
        else { vs.traceF = specView.traceF; vs.head = specView.head; vs.scale = St.mode === 'voice' ? St.scale : 'chromatic'; vs.root = St.scaleRoot; vs.transpose = St.transpose; vs.flats = St.flats; traceView.draw(cv, vs); }
      }
    }
    R.drawMs += ((performance.now() - t0) - R.drawMs) * 0.1;
    requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------------------------------------------ boot
  function init() {
    populate(); loadHistory(); setSpecScale(); applyTheme(); attach(48000); bind(); wireDialogs();
    setMode(St.mode, false); setView(St.view); $('gaugeStyle').textContent = St.gauge === 'needle' ? 'Needle' : 'Strobe'; updateTone(false); syncToneButtons(); drawHistory();
    if (reduced()) { St.gauge = 'needle'; $('gaugeStyle').textContent = 'Needle'; $('gaugeStyle').title = 'Strobe is disabled because your system asks for reduced motion'; }
    requestAnimationFrame(frame);
  }
  window.TunerApp = {
    state: St, reading: R.read, raw: R.raw, R: R, game: game, stats: stats, startDemo: startDemo, startMic: startMic, openFile: openFile, stop: function () { stopSource(); }, setMode: setMode, setView: setView, setA4: setA4, openIntro: openIntro,
    source: function () { return src; }, demoClaim: function () { return src && src.kind === 'demo' ? src.source.current : null; }, selfTestResults: null, history: function () { return history; }, tone: tone, spectro: function () { return sg; }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
