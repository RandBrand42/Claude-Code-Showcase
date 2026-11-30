// Browser verification of Tuner in headless Edge (no microphone there): demo mode end to end, modes, themes, phone width,
// the permission paths, file upload, self-test, practice. Run:
//   node tools/browse.mjs http://localhost:8080/tuner/index.html --script=tuner/tests/browser.scenario.mjs --out=_scratch/tuner-check.png
// Prints one line per check and a summary; screenshots go next to --out.
let pass = 0, fail = 0;
const ok = (c, label, d) => { if (c) pass++; else fail++; console.log((c ? ' ok   ' : ' FAIL ') + label + (d !== undefined ? '   ' + d : '')); };
const E = (page, js) => page.eval(js);
const top = (page) => page.eval('window.scrollTo(0,0)');
const setSel = (id, v) => `(()=>{const e=document.getElementById('${id}'); e.value='${v}'; e.dispatchEvent(new Event('change')); return 1})()`;

export default async (page) => {
  const rd = () => E(page, 'JSON.stringify({live:TunerApp.reading.live,label:TunerApp.reading.label,midi:TunerApp.reading.midi,cents:TunerApp.reading.cents,hz:TunerApp.reading.hz,str:TunerApp.reading.stringIdx,name:TunerApp.reading.stringName,claim:TunerApp.demoClaim()})').then(JSON.parse);
  const click = (id) => E(page, `document.getElementById('${id}').click()`);
  const waitLive = async (ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const r = await rd(); if (r.live) return r; await page.wait(100); } return rd(); };
  const demo = async (kind, midi, det, auto = false) => { await E(page, setSel('demoKind', kind)); return E(page, `(()=>{const a=document.getElementById('demoAuto'); a.checked=${auto}; a.dispatchEvent(new Event('change')); const d=document.getElementById('demoDetune'); d.value=${det}; d.dispatchEvent(new Event('input')); TunerApp.source().source.playNow({midi:${midi},detune:${det},dur:TunerApp.state.demoHold?12:undefined}); return 1})()`); };

  // 0. initial state: idle, nothing asked
  ok(await E(page, 'TunerApp.source() === null && !document.getElementById("landing").hidden'), 'starts idle with the input chooser visible');
  ok(await E(page, '!document.getElementById("intro").open'), 'no permission dialog at load');
  ok((await E(page, 'document.getElementById("srcText").textContent')) === 'No input selected', 'status chip says no input');

  // 1. permission explainer BEFORE asking; denied path (stubbed) and no-device path (the real headless result)
  await E(page, `window.__gum = 0; window.__mode = 'deny'; const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getUserMedia = (c) => { window.__gum++; return window.__mode === 'deny' ? Promise.reject(new DOMException('Permission denied', 'NotAllowedError')) : real(c); }; 0`);
  await click('btnMic'); await page.wait(400);
  ok(await E(page, 'document.getElementById("intro").open'), 'Microphone button opens the explainer first');
  ok((await E(page, 'window.__gum')) === 0, 'getUserMedia has NOT been called while the explainer is open');
  const intro = await E(page, 'document.getElementById("intro").innerText');
  ok(/Nowhere/i.test(intro) && /recorded, saved or uploaded/i.test(intro) && /address bar/i.test(intro) && /Esc/.test(intro), 'explainer says: audio stays in the browser, nothing recorded/uploaded, how to revoke');
  await top(page); await page.shot('tuner-intro.png');
  await click('introAllow'); await page.wait(800);
  ok((await E(page, 'window.__gum')) === 1, 'Allow calls getUserMedia exactly once');
  const err1 = await E(page, 'document.getElementById("introErr").innerText');
  ok(/blocked/i.test(err1) && /lock/i.test(err1) && !(await E(page, 'document.getElementById("introErr").hidden')), 'denied: plain-language message with how to re-enable', err1.split('\n')[0]);
  await page.shot('tuner-denied.png');
  await E(page, 'window.__mode = "real"; 0'); await click('introAllow'); await page.wait(1500);
  const err2 = await E(page, 'document.getElementById("introErr").innerText');
  ok(!(await E(page, 'document.getElementById("introErr").hidden')) && err2.length > 40, 'real headless attempt (no device): handled with a message', err2.split('\n')[0]);
  ok(await E(page, 'TunerApp.source() === null'), 'no source is left running after a failed microphone start');
  await E(page, 'document.getElementById("intro").close("cancel"); 0');
  const env = await E(page, 'JSON.stringify([TunerMic.checkEnvironment({isSecureContext:false,hasMediaDevices:false,hasGetUserMedia:false,hasAudioContext:true,protocol:"http:"}).code, TunerMic.checkEnvironment({hasAudioContext:false}).code, TunerMic.classifyError({name:"NotFoundError"}).code])');
  ok(env === '["insecure","unsupported","nodevice"]', 'insecure / unsupported / no-device classification in the page', env);

  // 2. demo mode end to end: every kind, detected note equals the source note
  await click('lDemo'); await page.wait(500);
  ok(await E(page, 'TunerApp.source() && TunerApp.source().kind === "demo"'), 'demo starts without a microphone');
  ok((await E(page, 'document.getElementById("srcChip").dataset.s')) === 'live', 'status chip is live');
  // readings are sampled inside the page every 20 ms (independent of how slowly the harness round-trips) and averaged
  const sampleReadings = (ms) => E(page, `new Promise(res=>{const xs=[],ms=new Set();const t0=performance.now();const iv=setInterval(()=>{const r=TunerApp.reading; if(r.live){xs.push(r.cents);ms.add(r.midi)} if(performance.now()-t0>${ms}){clearInterval(iv);res(JSON.stringify({n:xs.length,mean:xs.reduce((a,b)=>a+b,0)/Math.max(1,xs.length),midis:[...ms],label:TunerApp.reading.label,hz:TunerApp.reading.hz}))}},20)})`).then(JSON.parse);
  const play = async (kind, midi, det, label, tol = 6) => {
    await demo(kind, midi, det); await page.wait(900); await waitLive();
    const q = await sampleReadings(1100), claim = (await rd()).claim;
    ok(q.n > 10 && q.midis.length === 1 && q.midis[0] === midi && Math.abs(q.mean - det) < tol, `${label}: detected ${q.label}, mean ${q.mean.toFixed(1)} cents over ${q.n} readings; source claims MIDI ${midi} ${det >= 0 ? '+' : ''}${det} cents`, `${q.hz.toFixed(2)} Hz vs claim ${claim.freq.toFixed(2)} Hz`);
    return q;
  };
  await play('guitar', 45, -12, 'guitar A2');
  await top(page); await page.shot('tuner-demo-guitar.png');
  await play('guitar', 64, 9, 'guitar E4');
  await play('voice', 60, 8, 'voice C4 (vibrato +-35 cents)', 12);
  await play('flute', 81, -6, 'flute A5');
  await play('noisy', 52, 14, 'noisy guitar E3 (about 6-12 dB SNR)', 14);
  await play('guitar', 50, 0, 'guitar D3 in tune');
  let inState = false; for (let i = 0; i < 25 && !inState; i++) { await page.wait(80); inState = (await E(page, 'document.getElementById("centsVal").dataset.s')) === 'in'; }
  ok(inState, 'an in-tune note (0 cents) shows the in-tune state (green, "in tune")');
  await top(page); await page.shot('tuner-intune.png');

  // 3. modes
  await E(page, 'TunerApp.setMode("instrument", true); 0');
  await demo('guitar', 59, -18, true);
  await page.wait(2300); let r = await waitLive();
  ok(r.live && r.str === 4 && r.name === 'B3' && Math.abs(r.cents + 18) < 8, 'instrument mode auto-detects string 5 (B3) at about -18 cents', `${r.name} idx ${r.str} ${r.cents.toFixed(1)}c`);
  ok(await E(page, 'document.querySelectorAll("#strings .str")[4].classList.contains("cur")'), 'the detected string is highlighted');
  await top(page); await page.shot('tuner-instrument.png');
  for (const [inst, tun, n, nm] of [['Guitar', 'guitar-dropd', 6, 'D2'], ['Guitar', 'guitar-dadgad', 6, 'A3'], ['Guitar', 'guitar-openg', 6, 'D4'], ['Guitar', 'guitar-7', 7, 'B1'], ['Bass', 'bass-4', 4, 'E1'], ['Ukulele', 'ukulele', 4, 'C4']]) {
    await E(page, setSel('instrument', inst)); await E(page, setSel('tuning', tun));
    const got = JSON.parse(await E(page, 'JSON.stringify([...document.querySelectorAll("#strings .str")].map(b=>b.querySelector("em").textContent.split(" ")[0]))'));
    ok(got.length === n && got.includes(nm), `${tun}: ${n} strings incl. ${nm}`, got.join(' '));
  }
  await E(page, setSel('instrument', 'Bass')); await E(page, 'TunerApp.source().source.playNow({midi:28,detune:7}); 0'); await page.wait(2600); r = await waitLive(5000);
  ok(r.live && r.name === 'E1' && Math.abs(r.cents - 7) < 8, 'bass mode: E1 (41 Hz) detected through the low-frequency tracker', `${r.name} ${r.hz.toFixed(2)} Hz ${r.cents.toFixed(1)}c`);
  await E(page, setSel('instrument', 'Guitar')); await E(page, setSel('tuning', 'guitar-standard'));

  await E(page, 'TunerApp.setMode("voice", true); 0'); await E(page, setSel('demoKind', 'voice'));
  await page.wait(5000); r = await waitLive();
  const vib = JSON.parse(await E(page, 'JSON.stringify([document.getElementById("vibRate").textContent, document.getElementById("vibExt").textContent, document.getElementById("vib").classList.contains("on"), TunerApp.state.view])'));
  ok(r.live && vib[2] && vib[3] === 'trace', 'voice mode: vibrato detected and the pitch trace is selected', vib.join(' | '));
  const vr = parseFloat(vib[0]); ok(vr > 5 && vr < 6.2, 'vibrato rate readout near the demo voice (5.6 Hz)', String(vr));
  await top(page); await page.shot('tuner-voice.png');
  await E(page, 'TunerApp.setMode("chromatic", true); 0');

  // 4. settings
  await demo('guitar', 69, 0); await page.wait(2400); await waitLive();
  const a440 = await rd(); ok(a440.label === 'A4' && Math.abs(a440.cents) < 5, 'A4 played at 440 reads A4 near 0 cents', a440.label + ' ' + a440.cents.toFixed(1));
  await E(page, 'TunerApp.setA4(432); 0'); await page.wait(700); const a432 = await rd(); ok(Math.abs(a432.cents - 31.8) < 6, 'A4 reference 432: the same tone reads about +32 cents', a432.cents.toFixed(1));
  await E(page, 'TunerApp.setA4(500); 0'); ok((await E(page, 'TunerApp.state.a4')) === 466, 'A4 is clamped to 466'); await E(page, 'TunerApp.setA4(10); 0'); ok((await E(page, 'TunerApp.state.a4')) === 415, 'A4 is clamped to 415'); await E(page, 'TunerApp.setA4(440); 0');
  await E(page, setSel('transpose', '2')); await page.wait(600); const tp = await rd(); ok(tp.label === 'B4', 'B-flat transposition: sounding A4 is written B4', tp.label);
  await E(page, setSel('transpose', '0')); await E(page, setSel('accidental', 'flat')); await demo('guitar', 70, 0); await page.wait(2400); await waitLive(); const fl = await rd(); ok(fl.label === 'B♭4', 'flat spelling: B-flat 4', fl.label);
  await E(page, setSel('accidental', 'sharp'));
  await click('gaugeStyle'); await page.wait(900); await top(page); await page.shot('tuner-strobe.png'); await click('gaugeStyle');

  // 5. hold the note
  await E(page, `(()=>{const h=document.getElementById('demoHold'); h.checked=true; h.dispatchEvent(new Event('change')); TunerApp.game.reset(true); return 1})()`);
  await demo('flute', 74, 0); await page.wait(5500); const g = JSON.parse(await E(page, 'JSON.stringify({holds:TunerApp.game.holds,score:TunerApp.game.score,gain:TunerApp.game.lastGain})'));
  ok(g.holds >= 1 && g.score >= 100, 'hold-the-note: a steady flute completes a 3 s hold within +-5 cents', JSON.stringify(g));
  await top(page); await page.shot('tuner-game.png');
  await E(page, `(()=>{const h=document.getElementById('demoHold'); h.checked=false; h.dispatchEvent(new Event('change')); return 1})()`);

  // 6. views, keyboard, help overlay
  for (let i = 0; i < 4; i++) { await page.key('v'); await page.wait(200); }
  ok((await E(page, 'TunerApp.state.view')) === 'spectrogram', 'V cycles through the four views');
  await page.key('?'); await page.wait(300); ok(await E(page, 'document.getElementById("help").open'), '? opens the help overlay'); await page.shot('tuner-help.png'); await page.key('Escape'); await page.wait(200); ok(!(await E(page, 'document.getElementById("help").open')), 'Esc closes help');
  await page.key('2'); ok((await E(page, 'TunerApp.state.mode')) === 'instrument', 'key 2 selects Instrument'); await page.key('1');
  await page.key(']'); ok((await E(page, 'TunerApp.state.a4')) === 441, 'key ] raises A4 to 441'); await page.key('[');
  await E(page, setSel('cmap', 'viridis')); await page.wait(1800); await top(page); await page.shot('tuner-viridis.png'); await E(page, setSel('cmap', 'inferno'));

  // 7. reference tone + self-test (offline: worklet, tone generator, file decoder)
  await click('tonePlay'); await page.wait(400); ok(await E(page, 'TunerApp.tone.playing'), 'reference tone starts'); await click('tonePlay'); await page.wait(200); ok(!(await E(page, 'TunerApp.tone.playing')), 'reference tone stops');
  await click('btnHelp'); await page.wait(300); await click('selfTest'); await page.wait(7000);
  const st = JSON.parse(await E(page, 'JSON.stringify(TunerApp.selfTestResults || [])'));
  console.log('   self-test: ' + st.map((x) => (x.ok ? 'PASS ' : 'FAIL ') + x.name + ' - ' + x.detail).join(' | '));
  ok(st.length === 3 && st.every((x) => x.ok), 'self-test: worklet, tone generator and file decoder all pass', st.map((x) => x.ok).join());
  await page.shot('tuner-selftest.png'); await page.key('Escape');

  // 8. audio file: a WAV synthesised in the page, passed through the same path as the file picker (decodeAudioData)
  await click('btnStop'); await page.wait(200); ok((await E(page, 'TunerApp.source()')) === null && !(await E(page, 'document.getElementById("landing").hidden')), 'Stop releases the input and shows the chooser');
  await E(page, `(()=>{const n=new TunerSynth.Note('guitar',{sampleRate:44100,freq:196*Math.pow(2,15/1200),seed:3,dur:3}); const wav=TunerSynth.encodeWav(n.renderAll(),44100); window.__file=new File([wav],'g3-sharp.wav',{type:'audio/wav'}); return 1})()`);
  await E(page, 'TunerApp.openFile(window.__file); 0'); await page.wait(3000); r = await waitLive(); const fk = await E(page, 'TunerApp.source() && TunerApp.source().kind');
  ok(fk === 'file' && r.live && r.label === 'G3' && Math.abs(r.cents - 15) < 6, 'audio file: G3 +15 cents recovered from a decoded WAV', `${r.label} ${r.cents.toFixed(1)}c`);
  ok(!(await E(page, 'document.getElementById("fileBar").hidden')) && (await E(page, 'document.getElementById("fileName").textContent')) === 'g3-sharp.wav', 'file bar shows the file name');
  await top(page); await page.shot('tuner-file.png');
  await E(page, 'TunerApp.openFile(new File([new Uint8Array(500)],"junk.mp3",{type:"audio/mpeg"})); 0'); await page.wait(1500);
  ok(!(await E(page, 'document.getElementById("banner").hidden')) && /could not/i.test(await E(page, 'document.getElementById("banner").innerText')), 'an undecodable file gives a plain-language error banner');

  // 9. themes + performance + phone width
  await click('btnDemo'); await page.wait(300);
  await E(page, 'TunerApp.state.theme = "dark"; document.getElementById("btnTheme").click(); 0'); // dark -> auto
  await E(page, 'document.getElementById("btnTheme").click(); 0');                                  // auto -> light
  ok((await E(page, 'document.documentElement.getAttribute("data-theme")')) === 'light', 'theme button reaches light');
  await E(page, 'TunerApp.setMode("instrument",true); 0'); await page.wait(4500); await top(page); await page.shot('tuner-light.png');
  const pf = JSON.parse(await E(page, `new Promise(res=>{let n=0,t0=performance.now();function f(){n++; if(performance.now()-t0>2000) res(JSON.stringify({fps:n/((performance.now()-t0)/1000),drawMs:TunerApp.R.drawMs})); else requestAnimationFrame(f);} requestAnimationFrame(f)})`));
  console.log('   rAF rate in this headless browser: ' + pf.fps.toFixed(1) + ' fps; main-thread update+draw per frame: ' + pf.drawMs.toFixed(2) + ' ms (budget 16.7 ms)');
  ok(pf.drawMs < 8, 'per-frame update + draw cost is well inside a 60 fps budget', pf.drawMs.toFixed(2) + ' ms');
  await E(page, 'document.getElementById("btnTheme").click(); 0'); // light -> dark
  ok((await E(page, 'document.documentElement.getAttribute("data-theme")')) === 'dark', 'theme button reaches dark');
  await page.resize(375, 812); await page.wait(1200); await E(page, 'window.scrollTo(0,0)'); await page.shot('tuner-mobile.png');
  const overflow = await E(page, 'document.documentElement.scrollWidth - document.documentElement.clientWidth'); ok(overflow <= 1, 'no horizontal scroll at 375 px', String(overflow));
  await E(page, 'window.scrollTo(0,700)'); await page.shot('tuner-mobile2.png'); await E(page, 'window.scrollTo(0,1600)'); await page.shot('tuner-mobile3.png');
  await E(page, 'TunerApp.stop(); 0'); await page.wait(300); await E(page, 'window.scrollTo(0,0)'); await page.shot('tuner-mobile-idle.png');
  await click('btnMic'); await page.wait(400); await page.shot('tuner-mobile-intro.png'); await E(page, 'document.getElementById("intro").close(); 0');
  await page.resize(1440, 900); await page.wait(400);
  console.log(`\nBROWSER CHECKS: ${pass} passed, ${fail} failed`);
};
