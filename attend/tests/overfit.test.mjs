// (2) The model must be able to memorise a tiny fixed batch: loss < 0.01 within a bounded number of AdamW steps (float64 and float32).
import { harness, R, AD, GPTm, Optim } from './lib.mjs';
const { check, done, info } = harness('overfit');

function run(dtype, cfg, seedBatch, maxSteps, lr) {
  const eng = new AD.Engine({ dtype, seed: 3 }), m = new GPTm.GPT(eng, cfg, 7), opt = new Optim.AdamW(m.params, { beta2: 0.95, weightDecay: 0 });
  const B = 4, T = cfg.ctx, r = R.mulberry32(seedBatch), idx = Int32Array.from({ length: B * T }, () => Math.floor(r() * cfg.vocab)), tg = Int32Array.from({ length: B * T }, () => Math.floor(r() * cfg.vocab));
  let loss = Infinity, steps = 0, first = null;
  for (; steps < maxSteps; steps++) {
    eng.reset(); eng.zeroGrad(m.params); const l = m.loss(idx, tg, B, T, { train: false }); loss = l.data[0]; if (first === null) first = loss;
    if (loss < 0.01) break; eng.backward(l); Optim.clipGradNorm(m.params, 1); opt.step(lr);
  }
  return { loss, steps, first };
}
const MAX = 600;
for (const dtype of ['f64', 'f32']) {
  for (const [label, cfg] of [['2 layers, 2 heads, dim 32, tied', { vocab: 12, ctx: 10, dim: 32, heads: 2, layers: 2, tie: true }], ['1 layer, 4 heads, dim 32, untied', { vocab: 12, ctx: 10, dim: 32, heads: 4, layers: 1, tie: false }]]) {
    const r = run(dtype, cfg, 5, MAX, 0.01);
    info(`${dtype} ${label}: loss ${r.first.toFixed(3)} -> ${r.loss.toFixed(4)} in ${r.steps} steps`);
    check(r.loss < 0.01 && r.steps < MAX, `${dtype} ${label}: overfits a fixed batch of 4 random sequences to loss < 0.01 within ${MAX} steps`, `loss ${r.loss}`);
  }
}
done();
