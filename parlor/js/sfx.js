/* PARLOR - sfx.js : every sound in the app is synthesized live with the Web Audio API (no audio files).
 *
 * Primitives: tone() (oscillator with an envelope and optional pitch glide), noise() (filtered noise burst) and a small shared reverb send.
 * Named sounds are built from them: wood and felt for chess and checkers, paper and chips for the card games, bells, gongs and coins for the slot.
 * The context is created on the first user gesture (browsers require that). Volume and mute are remembered per device.
 */
(function () {
  'use strict';
  const P = (window.Parlor = window.Parlor || {});
  const KEY = 'parlor.v1.sound';
  let ctx = null, master = null, dry = null, wet = null, noiseBuf = null, comp = null, tc = null;
  /* Sound packs: each pack re-voices every named sound by remapping waveforms, pitch, decay, reverb, noise colour and the bell timbre. */
  const PACKS = {
    classic: { name: 'Classic', note: 'Brass, felt and bells: the original mix', pitch: 1, dec: 1, gain: 1, rev: 0, wave: {}, nf: 1, lp: 0, bell: 'bell' },
    arcade: { name: 'Arcade', note: 'Square-wave chiptune bleeps', pitch: 1, dec: 0.75, gain: 0.7, rev: -1, wave: { sine: 'square', triangle: 'square' }, nf: 1.3, lp: 0, bell: 'chip' },
    crystal: { name: 'Crystal', note: 'Glassy, bright and airy', pitch: 1.5, dec: 1.4, gain: 0.95, rev: 0.35, wave: { square: 'sine', sawtooth: 'triangle' }, nf: 1.6, lp: 0, bell: 'glass' },
    wood: { name: 'Wood & Felt', note: 'Warm, low and soft', pitch: 0.75, dec: 0.9, gain: 1.25, rev: -0.15, wave: { square: 'triangle', sawtooth: 'triangle' }, nf: 0.6, lp: 2400, bell: 'marimba' },
    vegas: { name: 'Vegas', note: 'Bright, chorused, big bells', pitch: 1.12, dec: 1.25, gain: 1, rev: 0.25, wave: {}, nf: 1.15, lp: 0, bell: 'bell', chorus: 9 },
    zen: { name: 'Zen', note: 'Pure sine tones and singing bowls', pitch: 0.82, dec: 2, gain: 0.95, rev: 0.5, wave: { square: 'sine', sawtooth: 'sine', triangle: 'sine' }, nf: 0.5, lp: 1900, bell: 'bowl' },
  };
  const BELLS = { bell: [[1, 1], [2.76, 0.5], [5.4, 0.28], [8.9, 0.14]], glass: [[1, 1], [2.32, 0.45], [4.25, 0.3], [6.63, 0.16]], marimba: [[1, 1], [3.9, 0.35], [9.2, 0.1]], chip: [[1, 1], [2, 0.3]], bowl: [[1, 1], [2.02, 0.35], [3.1, 0.18]] };
  let PK = PACKS.classic, packId = 'classic';
  const S = { on: true, vol: 0.8, ready: false };
  try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s) { S.on = s.on !== false; S.vol = typeof s.vol === 'number' ? Math.min(1, Math.max(0, s.vol)) : 0.8; } } catch (e) { /* storage unavailable */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ on: S.on, vol: S.vol })); } catch (e) { /* ignore */ } };

  function init(inject) {
    if (ctx && !inject) { if (ctx.state === 'suspended') ctx.resume(); return true; }
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC && !inject) return false;
    ctx = inject || new AC();
    master = ctx.createGain(); master.gain.value = S.on ? S.vol : 0;
    comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
    dry = ctx.createGain(); wet = ctx.createGain(); wet.gain.value = 0.22;
    tc = ctx.createBiquadFilter(); tc.type = 'lowpass'; tc.frequency.value = PK.lp || 22000; tc.Q.value = 0.4;     // tone colour: the pack's low-pass
    // a cheap reverb: two feedback delays through a low-pass
    const d1 = ctx.createDelay(1), d2 = ctx.createDelay(1), fb = ctx.createGain(), lp = ctx.createBiquadFilter();
    d1.delayTime.value = 0.071; d2.delayTime.value = 0.113; fb.gain.value = 0.38; lp.type = 'lowpass'; lp.frequency.value = 2800;
    wet.connect(d1); wet.connect(d2); d1.connect(lp); d2.connect(lp); lp.connect(fb); fb.connect(d1); fb.connect(d2);
    // compressor -> make-up gain -> brick-wall limiter, so effects are satisfying but can never clip
    const mk = ctx.createGain(); mk.gain.value = 3.2; const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.08;
    dry.connect(tc); tc.connect(comp); lp.connect(comp); comp.connect(mk); mk.connect(lim); lim.connect(master); master.connect(ctx.destination);
    const n = ctx.sampleRate * 1.5; noiseBuf = ctx.createBuffer(1, n, ctx.sampleRate); const ch = noiseBuf.getChannelData(0); for (let i = 0; i < n; i++) ch[i] = Math.random() * 2 - 1;
    S.ready = true; return true;
  }
  const T = () => ctx.currentTime;
  function out(g, rev) { g.connect(dry); if (rev) { const s = ctx.createGain(); s.gain.value = rev; g.connect(s); s.connect(wet); } }

  /** oscillator note: f Hz (glides to f2), duration d s, peak gain v, start offset w s, optional reverb send */
  function tone(f, d, type, v, w, f2, rev, attack) {
    if (!ctx || !S.on) return; const t = T() + (w || 0), a = attack || 0.004;
    f *= PK.pitch; if (f2) f2 *= PK.pitch; type = PK.wave[type || 'sine'] || type || 'sine'; d = Math.min(d * PK.dec, Math.max(d, 3.5)); v *= PK.gain; if (rev !== undefined || PK.rev) rev = Math.max(0, (rev || 0) + PK.rev);
    const voices = PK.chorus ? [0, PK.chorus] : [0];
    voices.forEach((cents) => {
      const o = ctx.createOscillator(), g = ctx.createGain(); o.type = type; o.frequency.setValueAtTime(f, t); if (f2) o.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t + d); if (cents) o.detune.value = cents;
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(cents ? v * 0.6 : v * (voices.length > 1 ? 0.7 : 1), t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g); out(g, rev); o.start(t); o.stop(t + d + 0.05);
    });
  }
  /** filtered noise burst */
  function noise(d, ftype, f, q, v, w, f2, rev) {
    if (!ctx || !S.on) return; const t = T() + (w || 0), s = ctx.createBufferSource(), fl = ctx.createBiquadFilter(), g = ctx.createGain();
    f *= PK.nf; if (f2) f2 *= PK.nf; v *= PK.gain; if (PK.rev) rev = Math.max(0, (rev || 0) + PK.rev * 0.5);
    s.buffer = noiseBuf; s.loop = true; fl.type = ftype; fl.frequency.setValueAtTime(f, t); if (f2) fl.frequency.exponentialRampToValueAtTime(Math.max(40, f2), t + d); fl.Q.value = q;
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(v, t + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    s.connect(fl); fl.connect(g); out(g, rev); s.start(t, Math.random() * 0.5); s.stop(t + d + 0.05);
  }
  const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);
  /** a bell: inharmonic partials with long decay */
  function bell(f, v, w, d) { const dd = (d || 1.4) * (PK.bell === 'marimba' ? 0.35 : PK.bell === 'chip' ? 0.3 : PK.bell === 'bowl' ? 1.3 : 1) / PK.dec; (BELLS[PK.bell] || BELLS.bell).forEach(([r, a], i) => tone(f * r, dd / (1 + i * 0.6), 'sine', v * a, w, null, 0.5)); }

  const X = {
    state: S, init, tone, noise, midi, bell,
    get ctx() { return ctx; },
    /** test hook: build the audio graph on an OfflineAudioContext so every sound can be rendered and measured without speakers */
    initWith(c) { return init(c); },
    setOn(on) { S.on = !!on; if (master) master.gain.setTargetAtTime(S.on ? S.vol : 0, ctx.currentTime, 0.02); save(); },
    get pack() { return packId; }, packs: PACKS,
    setPack(id) { if (!PACKS[id]) id = 'classic'; packId = id; PK = PACKS[id]; if (tc) tc.frequency.value = PK.lp || 22000; },
    /** a short audition of the current pack */
    preview() { this.init(); this.click(); this.chip(); this.move(0.12); this.win(1); },
    setVol(v) { S.vol = Math.min(1, Math.max(0, v)); if (master && S.on) master.gain.setTargetAtTime(S.vol, ctx.currentTime, 0.02); save(); },

    /* ---------------- interface ---------------- */
    click() { tone(1500, 0.04, 'square', 0.07); tone(900, 0.05, 'sine', 0.11); },
    tick(p) { tone(1800 * (p || 1), 0.04, 'triangle', 0.09); tone(900 * (p || 1), 0.03, 'sine', 0.05); },
    deny() { tone(180, 0.16, 'sawtooth', 0.07, 0, 120); },
    /* ---------------- cards ---------------- */
    deal() { noise(0.09, 'bandpass', 2600, 0.8, 0.2, 0, 1400); noise(0.03, 'highpass', 5000, 0.5, 0.08, 0.02); },
    flip() { noise(0.07, 'highpass', 3500, 0.6, 0.11, 0, 6500); tone(220, 0.04, 'sine', 0.04); },
    place() { noise(0.06, 'lowpass', 900, 0.7, 0.3); tone(140, 0.07, 'sine', 0.2, 0, 90); },
    shuffle(n) { for (let i = 0; i < (n || 10); i++) noise(0.07, 'bandpass', 2000 + Math.random() * 1800, 0.7, 0.07 + Math.random() * 0.05, i * 0.055 + Math.random() * 0.02, 1200); },
    chip() { [2400, 3100, 4300].forEach((f, i) => tone(f, 0.09 - i * 0.015, 'sine', 0.07, i * 0.008)); noise(0.02, 'highpass', 6000, 0.5, 0.07); },
    chips(n) { for (let i = 0; i < (n || 3); i++) { const w = i * 0.055 + Math.random() * 0.015; [2300 + i * 120, 3000, 4100].forEach((f, k) => tone(f, 0.08, 'sine', 0.05, w + k * 0.006)); noise(0.02, 'highpass', 6000, 0.5, 0.05, w); } },
    /* ---------------- outcomes ---------------- */
    win(level) {
      const base = 60, seq = level > 1 ? [0, 4, 7, 12, 16, 19, 24] : [0, 4, 7, 12];
      seq.forEach((n, i) => { tone(midi(base + n), 0.45, 'triangle', 0.09, i * 0.075, null, 0.4); tone(midi(base + n + 12), 0.3, 'sine', 0.04, i * 0.075); });
      if (level > 1) bell(midi(base + 31), 0.07, seq.length * 0.075);
    },
    lose() { tone(midi(55), 0.32, 'triangle', 0.1, 0, midi(50)); tone(midi(50), 0.5, 'triangle', 0.1, 0.22, midi(43), 0.3); },
    push() { tone(midi(62), 0.18, 'triangle', 0.08); tone(midi(62), 0.18, 'triangle', 0.08, 0.2); },
    bust() { tone(110, 0.4, 'sawtooth', 0.09, 0, 55); noise(0.3, 'lowpass', 600, 1, 0.12, 0, 120); },
    blackjack() { [0, 4, 7, 12, 7, 12, 16].forEach((n, i) => { tone(midi(64 + n), 0.3, 'square', 0.05, i * 0.08, null, 0.3); tone(midi(52 + n), 0.3, 'triangle', 0.08, i * 0.08); }); bell(midi(88), 0.08, 0.6); },
    /* ---------------- chess ---------------- */
    move(w) { tone(190, 0.1, 'sine', 0.36, w || 0, 95); noise(0.05, 'bandpass', 1600, 1.2, 0.2, w || 0); },
    capture() { tone(150, 0.15, 'sine', 0.3, 0, 70); noise(0.09, 'bandpass', 1200, 1, 0.22); tone(1100, 0.05, 'triangle', 0.05, 0.01); },
    castle() { this.move(0); this.move(0.13); },
    check() { tone(880, 0.18, 'square', 0.05); tone(1320, 0.25, 'square', 0.05, 0.1, null, 0.3); },
    mate() { [0, -5, -9, -12].forEach((n, i) => { tone(midi(72 + n), 0.7, 'triangle', 0.12, i * 0.18, null, 0.5); tone(midi(48 + n), 0.8, 'sine', 0.12, i * 0.18); }); },
    promote() { [0, 4, 7, 12, 16].forEach((n, i) => tone(midi(72 + n), 0.25, 'triangle', 0.06, i * 0.05, null, 0.4)); },
    draw() { tone(midi(60), 0.4, 'triangle', 0.08); tone(midi(67), 0.5, 'triangle', 0.08, 0.2); },
    /* ---------------- checkers ---------------- */
    slide() { tone(260, 0.07, 'sine', 0.26, 0, 150); noise(0.05, 'lowpass', 1400, 0.8, 0.16); },
    jump(n) { for (let i = 0; i < (n || 1); i++) { tone(300 + i * 70, 0.1, 'sine', 0.2, i * 0.13, 140); noise(0.08, 'bandpass', 1500, 1, 0.16, i * 0.13); tone(1700 + i * 200, 0.07, 'triangle', 0.05, i * 0.13 + 0.02); } },
    crown() { [0, 7, 12].forEach((n, i) => bell(midi(76 + n), 0.06, i * 0.09, 0.9)); },
    /* ---------------- poker ---------------- */
    bet() { this.chips(2 + Math.floor(Math.random() * 3)); },
    fold() { noise(0.18, 'bandpass', 2500, 0.6, 0.18, 0, 800); },
    allin() { this.chips(10); tone(midi(48), 0.6, 'sawtooth', 0.05, 0, midi(60), 0.2); },
    check_() { tone(240, 0.05, 'sine', 0.2, 0, 160); tone(240, 0.05, 'sine', 0.16, 0.09, 160); },
    /* ---------------- solitaire ---------------- */
    foundation(i) { bell(midi(72 + (i || 0) * 2), 0.07, 0, 0.9); noise(0.04, 'highpass', 4000, 0.5, 0.05); },
    cascade() { tone(midi(84 + Math.floor(Math.random() * 8)), 0.16, 'sine', 0.07, 0, null, 0.4); },
    /* ---------------- slots ---------------- */
    reelStop(i) { tone(120, 0.12, 'sine', 0.4, 0, 70); noise(0.05, 'lowpass', 700, 1, 0.24); tone(900 + i * 60, 0.05, 'triangle', 0.05); },
    scatter(n) { bell(midi(79 + (n || 1) * 2), 0.1, 0, 1.2); tone(midi(55), 0.3, 'sawtooth', 0.03, 0, midi(67)); },
    orb(n) { bell(midi(67 + Math.min(18, (n || 0))), 0.1, 0, 1); tone(midi(79 + Math.min(12, n || 0)), 0.2, 'sine', 0.05, 0.02, null, 0.4); },
    wild() { [0, 7, 12, 19].forEach((n, i) => tone(midi(72 + n), 0.18, 'triangle', 0.07, i * 0.05, null, 0.4)); },
    gong() { [55, 82.4, 110, 165].forEach((f, i) => tone(f * (1 + i * 0.01), 2.8, 'sine', 0.12 / (1 + i * 0.4), 0, f * 0.985, 0.7)); noise(0.6, 'lowpass', 900, 0.7, 0.07, 0, 200, 0.5); },
    coin() { tone(2500, 0.05, 'square', 0.025); tone(3400, 0.18, 'sine', 0.05, 0.04, null, 0.3); },
    coins(n, span) { const k = n || 20, sp = span || 1.2; for (let i = 0; i < k; i++) { const w = Math.random() * sp; tone(2400 + Math.random() * 1500, 0.2, 'sine', 0.035, w, null, 0.3); noise(0.025, 'highpass', 6500, 0.5, 0.04, w); } },
    jackpot(tier) {
      const mult = { mini: 1, minor: 1.5, major: 2, grand: 3 }[tier] || 1;
      [0, 4, 7, 12, 16, 19, 24, 28, 31, 36].forEach((n, i) => { tone(midi(52 + n), 0.5, 'sawtooth', 0.04, i * 0.09, null, 0.5); tone(midi(64 + n), 0.5, 'triangle', 0.06, i * 0.09); });
      this.gong(); this.coins(Math.round(60 * mult), 2.5 * mult);
    },
    spin() { noise(0.55, 'bandpass', 500, 0.9, 0.16, 0, 2600); tone(110, 0.5, 'triangle', 0.08, 0, 260); },
    riser(d) { const dd = d || 1; tone(200, dd, 'sawtooth', 0.035, 0, 1400, 0.3, dd * 0.8); tone(400, dd, 'sine', 0.05, 0, 2000); noise(dd, 'highpass', 1500, 0.5, 0.03, 0, 6000); },
    swoosh() { noise(0.35, 'bandpass', 3000, 0.8, 0.1, 0, 600); },
    thud() { tone(70, 0.4, 'sine', 0.35, 0, 38); noise(0.2, 'lowpass', 300, 1, 0.2); },
    /** looping sounds return a stop() function */
    reelLoop() { if (!ctx || !S.on) return () => {}; let alive = true, i = 0; const id = setInterval(() => { if (!alive) return; tone(260 + (i++ % 5) * 14, 0.04, 'square', 0.02); noise(0.03, 'bandpass', 900, 1, 0.03); }, 55); return () => { alive = false; clearInterval(id); }; },
    holdLoop() {
      if (!ctx || !S.on) return () => {}; const t = T(), o1 = ctx.createOscillator(), o2 = ctx.createOscillator(), g = ctx.createGain(), l = ctx.createOscillator(), lg = ctx.createGain();
      o1.type = 'sawtooth'; o2.type = 'sine'; o1.frequency.value = 55; o2.frequency.value = 82.5; l.frequency.value = 5.5; lg.gain.value = 0.012; l.connect(lg); lg.connect(g.gain);
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.035, t + 1); o1.connect(g); o2.connect(g); out(g, 0.2); o1.start(t); o2.start(t); l.start(t);
      return () => { const e = T(); g.gain.cancelScheduledValues(e); g.gain.setTargetAtTime(0.0001, e, 0.15); setTimeout(() => { try { o1.stop(); o2.stop(); l.stop(); } catch (er) { /* stopped */ } }, 700); };
    },
    /** a rolling counter: n ticks rising in pitch over d seconds */
    countUp(d) { const n = Math.min(40, Math.max(6, Math.round(d * 18))); for (let i = 0; i < n; i++) tone(1200 + (i / n) * 1400, 0.03, 'triangle', 0.035, (i / n) * d); },
  };
  P.sfx = X;
  // the browser only lets audio start after a gesture; the first press anywhere wakes it
  ['pointerdown', 'keydown'].forEach((ev) => addEventListener(ev, () => init(), { once: false, passive: true }));
})();
