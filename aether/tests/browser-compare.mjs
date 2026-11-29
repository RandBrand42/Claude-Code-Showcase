// Browser scenario: cross-check the GLSL kernel against the CPU reference tracer (same scene, same camera, same maths).
//   node tools/browse.mjs aether/index.html --wait=1000 --script=aether/tests/browser-compare.mjs --out=_scratch/aether-compare.png
// Renders each preset tiny (48x30) on the GPU with many samples, renders the same compiled scene with Aether.CPU in the page,
// and compares the image mean and the 8x5-block means. They are different samplers with different noise, so the thresholds
// are statistical, not exact. Disagreement beyond them means a bug in one of the two implementations.
export default async (page) => {
  const rows = []; let bad = 0;
  await page.eval('Aether.setFixedResolution(48, 30)');
  for (const k of ['cornell', 'garden', 'studio', 'courtyard']) {
    await page.eval(`Aether.setPreset('${k}')`);
    const out = await page.eval(`(async () => {
      const gpuRun = await Aether.renderSamples(768);
      const lin = await Aether.readLinear();
      const c = Aether.app.compiled, W = lin.width, H = lin.height;
      const t0 = performance.now();
      const cpu = Aether.CPU.render(c, W, H, 160, { nee: true, fake: c.fakeCaustics, maxDepth: c.maxDepth, clamp: 40 }, 0, H, 7);
      const cpuMs = performance.now() - t0;
      const lum = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const bw = 8, bh = 5, nb = (W / bw) * (H / bh), G = new Float64Array(nb), Cc = new Float64Array(nb);
      let gm = 0, cm = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const gi = ((H - 1 - y) * W + x) * 4, ci = (y * W + x) * 3; // GL rows run bottom-up
        const lg = lum(lin.data[gi], lin.data[gi + 1], lin.data[gi + 2]), lc = lum(cpu[ci], cpu[ci + 1], cpu[ci + 2]);
        const b = Math.floor(y / bh) * (W / bw) + Math.floor(x / bw);
        G[b] += lg / (bw * bh); Cc[b] += lc / (bw * bh); gm += lg; cm += lc;
      }
      let se = 0, worst = 0;
      for (let b = 0; b < nb; b++) { const rel = (G[b] - Cc[b]) / Math.max(0.5 * (G[b] + Cc[b]), 0.02); se += rel * rel; worst = Math.max(worst, Math.abs(rel)); }
      return JSON.stringify({ gpuSpp: gpuRun.samples, gpuMs: Math.round(gpuRun.ms), cpuMs: Math.round(cpuMs), gpuMean: gm / (W * H), cpuMean: cm / (W * H), blockRms: Math.sqrt(se / nb), worstBlock: worst });
    })()`);
    const r = JSON.parse(out), ratio = r.gpuMean / r.cpuMean, ok = Math.abs(ratio - 1) < 0.06 && r.blockRms < 0.12;
    if (!ok) bad++;
    rows.push({ preset: k, 'GPU mean': +r.gpuMean.toFixed(4), 'CPU mean': +r.cpuMean.toFixed(4), 'GPU/CPU': +ratio.toFixed(3), 'block RMS rel': +r.blockRms.toFixed(3), 'worst block': +r.worstBlock.toFixed(2), 'gpu s': (r.gpuMs / 1000).toFixed(1), 'cpu s': (r.cpuMs / 1000).toFixed(1), ok });
  }
  console.table(rows);
  console.log(JSON.stringify({ presetsCompared: rows.length, failures: bad }));
  if (bad) throw new Error(bad + ' preset(s) disagree between GPU and CPU renderers');
};
