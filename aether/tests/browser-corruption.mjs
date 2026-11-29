// Browser scenario (not part of `npm test`; needs a headless GL browser):
//   node tools/browse.mjs aether/index.html --wait=1000 --script=aether/tests/browser-corruption.mjs --out=_scratch/aether-corrupt.png
// Reads the float accumulation buffers back (Aether.debugReadback) after presets, camera changes (resets), resizes,
// high bounce counts, lamp/sky edits and the small preview target, and asserts zero NaN / Inf / negative values.
export default async (page) => {
  const rows = []; let bad = 0;
  const probe = async (label, n, which) => {
    const t0 = Date.now();
    const r = await page.eval(`Aether.renderSamples(${n}${which === 'move' ? ", {target:'move'}" : ''}).then(async (s) => JSON.stringify({ s, d: await Aether.debugReadback('${which || 'still'}') }))`);
    const { s, d } = JSON.parse(r), ms = Date.now() - t0;
    const clean = d.available && d.nan === 0 && d.inf === 0 && d.negative === 0;
    if (!clean) bad++;
    rows.push({ label, spp: s.samples, res: s.width + 'x' + s.height, 'ms/spp': Math.round(s.msPerSample), values: d.values, nan: d.nan, inf: d.inf, neg: d.negative, maxL: +d.maxLuminance.toFixed(1), meanL: +d.meanLuminance.toFixed(3), ok: clean });
  };
  await page.eval('Aether.setFixedResolution(192, 120)');
  for (const k of ['cornell', 'garden', 'studio', 'courtyard']) {
    await page.eval(`Aether.setPreset('${k}')`);
    await probe(k + ' (fresh)', 12);
    await page.eval(`Aether.setCamera({ yaw: ${k === 'cornell' ? 0.35 : 1.1}, pitch: 0.5 })`);          // camera change = accumulation reset
    await probe(k + ' (after orbit reset)', 4);
  }
  await page.eval(`Aether.setPreset('garden')`);
  await page.eval('Aether.setFixedResolution(224, 140)');                                                 // resize
  await probe('garden (after resize 224x140)', 4);
  await page.eval('Aether.setSetting("depth", 12)');
  await probe('garden (12 bounces)', 6);
  await page.eval(`Aether.setPreset('studio'); Aether.setSetting("depth", 12); Aether.setSetting("lamp", 4)`);
  await probe('studio (12 bounces, lamps x4)', 6);
  await page.eval(`Aether.setPreset('cornell'); Aether.setSetting("sky", { on: true, sunOn: true, time: 12.5, sunIntensity: 10 }); Aether.setSetting("depth", 1)`);
  await probe('cornell (sky + sun x2.5, 1 bounce)', 6);
  await page.eval(`Aether.setPreset('courtyard'); Aether.setSetting("sky", { time: 18.4, sunSize: 0.005 }); Aether.setMaterial(5, { rough: 0, metal: 1 })`);
  await probe('courtyard (sun at 0.3 deg, mirror orb, sunset)', 8);
  await page.eval(`Aether.setSetting("sky", { time: 22 })`);
  await probe('courtyard (night: sun below horizon)', 6);
  await page.eval(`Aether.setPreset('garden'); Aether.setMaterial(1, { ior: 2.6, rough: 0.5, density: 8 })`);
  await probe('garden (IOR 2.6, rough glass, absorption 8)', 6);
  await page.eval(`Aether.setPreset('studio')`);
  await probe('studio preview (move) target', 4, 'move');
  console.table(rows);
  console.log(JSON.stringify({ corruptionChecks: rows.length, failures: bad, state: await page.eval('JSON.stringify(Aether.state().renderer)') }));
  if (bad) throw new Error(bad + ' corrupted readback(s)');
};
