// (5) Numerical stability: softmax, log-softmax, cross-entropy, layer norm, GELU/tanh under huge logits and extreme inputs
//     (no NaN or Inf in values or gradients), gradient clipping behaviour, AdamW skipping non-finite gradients, LR schedule shape.
import { harness, R, AD, GPTm, Optim } from './lib.mjs';
const { check, done, info } = harness('stability');
const finite = (a) => { for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false; return true; };

for (const dtype of ['f64', 'f32']) {
  const e = new AD.Engine({ dtype }), big = dtype === 'f64' ? 1e30 : 1e18;
  for (const scale of [1e2, 1e4, big]) {
    const x = e.param([3, 5], (i) => [scale, 0, -scale, scale * 0.5, 7][i % 5] * (i < 5 ? 1 : i < 10 ? -1 : 0.001));
    e.reset(); e.zeroGrad([x]);
    const sm = e.softmax(x), ls = e.logSoftmax(x), ce = e.crossEntropy(x, Int32Array.from([0, 2, 4]), -1);
    const total = e.add(e.add(e.sum(sm), e.sum(ls)), ce); e.backward(total);
    check(finite(sm.data) && finite(ls.data) && finite(ce.data) && finite(x.grad), `${dtype}: softmax / log-softmax / cross-entropy finite for logits up to ${scale.toExponential(0)}`);
    let rows = true; for (let r = 0; r < 3; r++) { let s = 0; for (let j = 0; j < 5; j++) s += sm.data[r * 5 + j]; if (Math.abs(s - 1) > 1e-5) rows = false; }
    check(rows, `${dtype}: softmax rows still sum to 1 at ${scale.toExponential(0)}`);
  }
  // exact value: logits [1000, 0], target 1 -> loss = 1000 + log(1 + e^-1000) = 1000 (naive exp(1000) would overflow)
  e.reset(); const l = e.crossEntropy(e.tensor([1, 2], [1000, 0]), Int32Array.from([1]), -1);
  check(Math.abs(l.data[0] - 1000) < 1e-3, `${dtype}: cross-entropy of logits [1000, 0] with target 1 is 1000, not Inf`, l.data[0]);
  e.reset(); const l2 = e.crossEntropy(e.tensor([1, 2], [1000, 0]), Int32Array.from([0]), -1);
  check(l2.data[0] >= 0 && l2.data[0] < 1e-6, `${dtype}: cross-entropy of a confident correct prediction is ~0`, l2.data[0]);
  // layer norm: constant rows (zero variance) and huge rows
  const ln = e.param([2, 4], (i) => (i < 4 ? 5 : (i - 4) * 1e12 * (dtype === 'f64' ? 1e6 : 1))), gm = e.param([4], 1), bt = e.param([4], 0);
  e.reset(); e.zeroGrad([ln, gm, bt]); const y = e.layerNorm(ln, gm, bt); e.backward(e.sum(e.mul(y, y)));
  check(finite(y.data) && finite(ln.grad) && finite(gm.grad), `${dtype}: layer norm is finite for a zero-variance row and for a row of magnitude 1e12+`);
  const gx = e.param([6], (i) => [1e6, -1e6, 1e12, -1e12, 0, 50][i]); e.reset(); e.zeroGrad([gx]); const gg = e.add(e.gelu(gx), e.tanh(gx)); e.backward(e.sum(gg));
  check(finite(gg.data) && finite(gx.grad), `${dtype}: GELU and tanh finite for inputs up to 1e12`);
}

// whole model with absurd weights: loss and gradients stay finite in float64; AdamW refuses to apply a non-finite gradient
{
  const e = new AD.Engine({ dtype: 'f64' }), cfg = { vocab: 8, ctx: 6, dim: 8, heads: 2, layers: 2, tie: true }, m = new GPTm.GPT(e, cfg, 3);
  for (const p of m.params) if (p.shape.length === 2) for (let i = 0; i < p.size; i++) p.data[i] *= 300;
  const idx = Int32Array.from([1, 2, 3, 4, 5, 6]), tg = Int32Array.from([2, 3, 4, 5, 6, 7]);
  e.reset(); e.zeroGrad(m.params); const loss = m.loss(idx, tg, 1, 6, {}); e.backward(loss);
  let ok = Number.isFinite(loss.data[0]); for (const p of m.params) if (!finite(p.grad)) ok = false;
  check(ok, 'model with weights scaled 300x: loss and every gradient finite', loss.data[0]);
  const opt = new Optim.AdamW(m.params, {}), before = m.snapshot(); m.params[0].grad[0] = NaN;
  const applied = opt.step(0.1); let same = true; for (const p of m.params) for (let i = 0; i < p.size; i++) if (!Object.is(p.data[i], before[p.name][i])) same = false;
  check(applied === false && same && opt.t === 0, 'AdamW skips the whole step (weights and step counter untouched) when a gradient is NaN');
  m.params[0].grad[0] = Infinity; check(opt.step(0.1) === false, 'AdamW also skips on an infinite gradient');
}

// gradient clipping
{
  const e = new AD.Engine({ dtype: 'f64' }), a = e.param([3], 0), b = e.param([2], 0);
  const norm = () => Math.sqrt([...a.grad, ...b.grad].reduce((s, v) => s + v * v, 0));
  a.grad.set([3, 0, 0]); b.grad.set([0, 4]); // global norm 5
  const pre = Optim.clipGradNorm([a, b], 1);
  check(Math.abs(pre - 5) < 1e-12, 'clipGradNorm returns the norm before clipping (5)');
  check(Math.abs(norm() - 1) < 1e-5, `after clipping to 1 the global norm is 1 (${norm()})`);
  check(Math.abs(a.grad[0] / b.grad[1] - 0.75) < 1e-9, 'clipping preserves direction (ratio of components unchanged)');
  a.grad.set([0.1, 0.2, 0.2]); b.grad.set([0, 0]); const before = Array.from(a.grad); Optim.clipGradNorm([a, b], 1);
  check(before.every((v, i) => v === a.grad[i]), 'gradients below the threshold are left exactly unchanged');
  a.grad.fill(0); b.grad.fill(0); const z = Optim.clipGradNorm([a, b], 1); check(z === 0 && finite(a.grad), 'all-zero gradients: norm 0, no division by zero');
  a.grad.set([NaN, 0, 0]); const nn = Optim.clipGradNorm([a, b], 1); check(!Number.isFinite(nn), 'a NaN gradient is reported as a non-finite norm (so the caller can skip the step)');
}

// learning-rate schedule: linear warmup to the peak, cosine decay to 10% of it
{
  const o = { lr: 1e-3, warmup: 20, total: 200, minRatio: 0.1 }; let mono = true, prev = 0;
  for (let s = 0; s < 20; s++) { const v = Optim.lrAt(s, o); if (v < prev) mono = false; prev = v; }
  check(mono && Optim.lrAt(0, o) < o.lr * 0.1 && Math.abs(Optim.lrAt(19, o) - o.lr * 20 / 21) < 1e-12, 'warmup rises monotonically from near zero');
  check(Math.abs(Optim.lrAt(20, o) - o.lr) < 1e-12, 'the learning rate equals the peak right after warmup');
  let dec = true; prev = Infinity; for (let s = 20; s <= 200; s++) { const v = Optim.lrAt(s, o); if (v > prev + 1e-15) dec = false; prev = v; }
  check(dec && Math.abs(Optim.lrAt(200, o) - o.lr * 0.1) < 1e-12 && Math.abs(Optim.lrAt(110, o) - o.lr * (0.1 + 0.9 * 0.5)) < 1e-12, 'cosine decay is monotone, hits 10% at the end and the midpoint is the arithmetic mean');
  check(Math.abs(Optim.lrAt(5000, o) - o.lr * 0.1) < 1e-12, 'past the end the rate stays at the floor');
}
info('float32 and float64 engines checked at logits up to 1e18 / 1e30');
done();
