// Renders every sound effect offline in the browser and measures it. Run (from the repo root):
//   node tools/browse.mjs parlor/index.html --script=parlor/tests/sfx-scenario.mjs --out=_scratch/sfx.png
// A sound passes if it is audible (peak above -40 dBFS), finite, not clipping (peak below 0 dBFS) and fades to near silence.
export default async (page) => {
  const res = JSON.parse(await page.eval(`(async () => {
    const X = Parlor.sfx, out = [];
    const calls = { click: [], tick: [1.3], deny: [], deal: [], flip: [], place: [], shuffle: [10], chip: [], chips: [6], win: [1], win2: [2], lose: [], push: [], bust: [], blackjack: [], move: [], capture: [], castle: [], check: [], mate: [], promote: [], draw: [], slide: [], jump: [3], crown: [], bet: [], fold: [], allin: [], check_: [], foundation: [5], cascade: [], reelStop: [2], scatter: [3], orb: [6], wild: [], gong: [], coin: [], coins: [30, 1.2], jackpot: ['grand'], jackpot2: ['mini'], countUp: [1.2], spin: [], riser: [1.5], swoosh: [], thud: [] };
    for (const key of Object.keys(calls)) {
      const fn = key.replace(/2$/, ''); const oc = new OfflineAudioContext(2, 44100 * 12, 44100); X.initWith(oc);
      try { X[fn](...calls[key]); } catch (e) { out.push({ key, error: String(e) }); continue; }
      const buf = await oc.startRendering(), a = buf.getChannelData(0), b = buf.getChannelData(1); let peak = 0, sq = 0, bad = 0, lastLoud = 0;
      for (let i = 0; i < a.length; i++) { const v = Math.max(Math.abs(a[i]), Math.abs(b[i])); if (!isFinite(v)) bad++; if (v > peak) peak = v; sq += a[i] * a[i]; if (v > 0.003) lastLoud = i; }
      out.push({ key, peakDb: +(20 * Math.log10(peak || 1e-9)).toFixed(1), rmsDb: +(10 * Math.log10(sq / a.length || 1e-12)).toFixed(1), bad, endsAt: +(lastLoud / 44100).toFixed(2) });
    }
    return JSON.stringify(out);
  })()`));
  let fails = 0;
  for (const r of res) {
    const problems = []; if (r.error) problems.push(r.error); else { if (r.bad) problems.push('NaN'); if (r.peakDb < -40) problems.push('silent'); if (r.peakDb >= 0) problems.push('clips'); if (r.endsAt > 11.4) problems.push('does not fade'); }
    if (problems.length) fails++;
    console.log((problems.length ? ' FAIL ' : ' ok   ') + String(r.key).padEnd(12) + (r.error ? r.error : 'peak ' + String(r.peakDb).padStart(6) + ' dB  rms ' + String(r.rmsDb).padStart(6) + ' dB  ends ' + r.endsAt + 's') + (problems.length ? '   <- ' + problems.join(', ') : ''));
  }
  console.log('\n' + (res.length - fails) + ' of ' + res.length + ' sounds pass');
  if (fails) throw new Error(fails + ' sounds failed');
};
