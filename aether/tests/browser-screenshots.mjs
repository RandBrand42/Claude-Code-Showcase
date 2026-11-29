// Browser scenario that writes the curated README screenshots itself (the --out file is only the harness's own last frame) (software GL is slow, so each shot waits for a fixed sample count):
//   node tools/browse.mjs aether/index.html --wait=800 --script=aether/tests/browser-screenshots.mjs --out=_scratch/aether-last.png
// Env: AETHER_SHOT=hero,garden,studio,progress (comma list; default all). Add --mobile and AETHER_SHOT=mobile for the phone shot.  Needs ~6-8 minutes on SwiftShader.
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('aether/screenshots');
const want = (process.env.AETHER_SHOT || 'hero,garden,studio,progress').split(',');

export default async (page) => {
  fs.mkdirSync(OUT, { recursive: true });
  const spp = async (n) => JSON.parse(await page.eval(`Aether.renderSamples(${n}, { hold: true }).then((r) => JSON.stringify(r))`));
  const ui = async (name, preset, scale, n, select, tweak) => {
    await page.eval(`Aether.setPreset('${preset}'); Aether.setScale(${scale})`);
    if (tweak) await page.eval(tweak);
    if (select != null) await page.eval(`Aether.select(${select})`);
    const r = await spp(n);
    console.log(name, preset, r.width + 'x' + r.height, r.samples + ' spp', Math.round(r.ms / 1000) + ' s');
    await page.shot(path.join(OUT, name));
  };
  if (want.includes('hero')) await ui('hero.png', 'courtyard', 0.7, 64, 5);
  if (want.includes('garden')) await ui('glass-garden.png', 'garden', 0.5, 64, 1);
  if (want.includes('studio')) await ui('studio-metal.png', 'studio', 0.5, 64, 6);
  if (want.includes('mobile')) { // run with --mobile (390x844)
    await page.eval("Aether.setPreset('garden'); Aether.setScale(0.8)");
    await page.click('#btnPanel'); await page.wait(600);
    await page.eval('Aether.select(1)');
    const r = await spp(48);
    console.log('mobile.png', r.width + 'x' + r.height, r.samples + ' spp', Math.round(r.ms / 1000) + ' s');
    await page.shot(path.join(OUT, 'mobile.png'));
  }
  if (want.includes('progress')) {
    // the same Cornell view at 4, 64 and 512 samples with the denoiser OFF, exported with the real Render-PNG path
    await page.eval(`Aether.setPreset('cornell'); Aether.setFixedResolution(360, 225); Aether.setSetting('denoise', false); Aether.setSetting('bloom', 0)`);
    for (const n of [4, 64, 512]) {
      const r = await spp(n);
      const png = JSON.parse(await page.eval(`Aether.exportPNG({ download: false, dataUrl: true }).then((r) => JSON.stringify(r))`));
      fs.writeFileSync(path.join(OUT, `progress-${String(n).padStart(3, '0')}spp.png`), Buffer.from(png.dataUrl.split(',')[1], 'base64'));
      console.log('progress', n, 'spp', png.width + 'x' + png.height, png.bytes + ' bytes', Math.round(r.ms / 1000) + ' s');
    }
  }
};
