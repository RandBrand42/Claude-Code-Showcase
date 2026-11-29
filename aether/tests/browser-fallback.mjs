// Browser scenario for the two degraded modes. Run it twice:
//   node tools/browse.mjs "file:///.../aether/index.html?nogl"   --wait=800 --script=aether/tests/browser-fallback.mjs --out=_scratch/aether-nogl.png
//   node tools/browse.mjs "file:///.../aether/index.html?rgba8"  --wait=800 --script=aether/tests/browser-fallback.mjs --out=_scratch/aether-rgba8.png
// ?nogl  : pretends WebGL2 is unavailable -> message card + CPU reference renderer at 160x100.
// ?rgba8 : forces the RGBA8 dithered accumulation path (what a GPU without float render targets would use).
export default async (page) => {
  let pass = 0, fail = 0;
  const ok = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + ' ' + (cond ? '' : info)); if (cond) pass++; else fail++; };
  const search = await page.eval('location.search');
  if (search.includes('nogl')) {
    ok('fallback card is shown', !(await page.eval(`document.getElementById('noGL').hidden`)));
    await page.click('#cpuGo'); await page.wait(9000);
    const px = JSON.parse(await page.eval(`(() => { const c = document.getElementById('cpuCanvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let lit = 0, sum = 0; for (let i = 0; i < d.length; i += 4) { const l = d[i] + d[i + 1] + d[i + 2]; sum += l; if (l > 60) lit++; } return JSON.stringify({ w: c.width, h: c.height, lit, mean: sum / (d.length / 4) / 3 }); })()`));
    ok('CPU reference renderer draws an image (' + px.w + 'x' + px.h + ', mean ' + px.mean.toFixed(0) + '/255)', px.lit > px.w * px.h * 0.3, JSON.stringify(px));
    console.log(await page.eval(`document.getElementById('cpuInfo').textContent`));
  } else {
    const s = JSON.parse(await page.eval(`JSON.stringify(Aether.state())`));
    ok('float render targets are off', s.float === false);
    await page.eval('Aether.setFixedResolution(240, 150)');
    await page.eval(`Aether.renderSamples(48).then(() => 1)`);
    const png = JSON.parse(await page.eval(`Aether.exportPNG({ download: false }).then((r) => JSON.stringify(r))`));
    ok('RGBA8 path renders and exports a PNG (' + png.bytes + ' bytes, ' + png.spp + ' spp)', png.bytes > 3000 && png.spp >= 48);
    ok('the denoise toggle is disabled (no float targets)', await page.eval(`[...document.querySelectorAll('#panel .toggle')].find((l) => l.textContent.includes('Denoise')).querySelector('input').disabled`));
  }
  console.log(`browser-fallback: ${pass} passed, ${fail} failed`);
  if (fail) throw new Error(fail + ' fallback check(s) failed');
};
