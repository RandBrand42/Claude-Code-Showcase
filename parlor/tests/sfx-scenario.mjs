// Renders every sound effect offline in the browser, under every sound pack, and measures it. Run (from the repo root):
//   node tools/browse.mjs parlor/index.html --script=parlor/tests/sfx-scenario.mjs --out=_scratch/sfx.png
// A sound passes if it is audible (peak above -40 dBFS), finite, not clipping (peak below 0 dBFS) and fades to near silence.
// Add --quick-packs=classic to a copy of this file to test one pack only.
export default async (page) => {
  const res = JSON.parse(await page.eval(`(async () => {
    const X = Parlor.sfx, out = [];
    const calls = { click: [], tick: [1.3], deny: [], deal: [], flip: [], place: [], shuffle: [10], chip: [], chips: [6], win: [1], win2: [2], lose: [], push: [], bust: [], blackjack: [], move: [], capture: [], castle: [], check: [], mate: [], promote: [], draw: [], slide: [], jump: [3], crown: [], bet: [], fold: [], allin: [], check_: [], foundation: [5], cascade: [], reelStop: [2], scatter: [3], orb: [6], wild: [], gong: [], coin: [], coins: [30, 1.2], jackpot: ['grand'], jackpot2: ['mini'], countUp: [1.2], spin: [], riser: [1.5], swoosh: [], thud: [] };
    for (const pack of Object.keys(X.packs)) for (const key of Object.keys(calls)) {
      const fn = key.replace(/2$/, ''); const oc = new OfflineAudioContext(2, 44100 * 12, 44100); X.initWith(oc); X.setPack(pack);
      try { X[fn](...calls[key]); } catch (e) { out.push({ pack, key, error: String(e) }); continue; }
      const buf = await oc.startRendering(), a = buf.getChannelData(0), b = buf.getChannelData(1); let peak = 0, sq = 0, bad = 0, lastLoud = 0;
      for (let i = 0; i < a.length; i++) { const v = Math.max(Math.abs(a[i]), Math.abs(b[i])); if (!isFinite(v)) bad++; if (v > peak) peak = v; sq += a[i] * a[i]; if (v > 0.003) lastLoud = i; }
      out.push({ pack, key, peakDb: +(20 * Math.log10(peak || 1e-9)).toFixed(1), rmsDb: +(10 * Math.log10(sq / a.length || 1e-12)).toFixed(1), bad, endsAt: +(lastLoud / 44100).toFixed(2) });
    }
    X.setPack('classic');
    return JSON.stringify(out);
  })()`));
  let fails = 0; const per = {};
  for (const r of res) {
    const problems = []; if (r.error) problems.push(r.error); else { if (r.bad) problems.push('NaN'); if (r.peakDb < -40) problems.push('silent'); if (r.peakDb >= 0) problems.push('clips'); if (r.endsAt > 11.4) problems.push('does not fade'); }
    const p = (per[r.pack] = per[r.pack] || { n: 0, ok: 0, min: 99, max: -99 }); p.n++; if (!problems.length) { p.ok++; p.min = Math.min(p.min, r.peakDb); p.max = Math.max(p.max, r.peakDb); }
    if (problems.length) { fails++; console.log(' FAIL ' + r.pack.padEnd(8) + String(r.key).padEnd(12) + (r.error || 'peak ' + r.peakDb + ' dB') + '   <- ' + problems.join(', ')); }
  }
  for (const [k, p] of Object.entries(per)) console.log(' pack ' + k.padEnd(8) + p.ok + ' of ' + p.n + ' sounds pass   peaks ' + p.min + ' to ' + p.max + ' dBFS');
  console.log('\n' + (res.length - fails) + ' of ' + res.length + ' renders pass');
  if (fails) throw new Error(fails + ' sounds failed');
};
