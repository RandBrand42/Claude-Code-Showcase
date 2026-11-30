// AdamW against a hand-computed reference: literal first-step numbers worked out on paper, then several steps against an independent
// scalar implementation (decoupled weight decay applied to matrices only, bias-corrected moments).
import { harness, AD } from './lib.mjs';
import { createRequire } from 'node:module';
const { check, done, info } = harness('optim');
const Optim = createRequire(import.meta.url)('../js/optim.js');

// by hand: p = 1, g = 0.5, lr = 0.1, beta1 = 0.9, beta2 = 0.95, eps = 1e-8, wd = 0.01 (a 1x1 matrix, so it is decayed)
//   m = 0.1 * 0.5 = 0.05            v = 0.05 * 0.25 = 0.0125
//   mhat = 0.05 / 0.1 = 0.5         vhat = 0.0125 / 0.05 = 0.25      mhat / (sqrt(vhat) + eps) = 0.5 / 0.50000001 = 0.99999998
//   p = 1 - 0.1 * (0.99999998 + 0.01 * 1) = 0.899000002
{
  const e = new AD.Engine({ dtype: 'f64' }), p = e.param([1, 1], 1), opt = new Optim.AdamW([p], { beta1: 0.9, beta2: 0.95, eps: 1e-8, weightDecay: 0.01 });
  p.grad[0] = 0.5; opt.step(0.1);
  check(Math.abs(p.data[0] - 0.899000002) < 1e-9, `step 1 equals the hand-computed 0.899000002 (got ${p.data[0]})`);
  check(Math.abs(opt.m[0][0] - 0.05) < 1e-15 && Math.abs(opt.v[0][0] - 0.0125) < 1e-15, 'first and second moments after step 1 are 0.05 and 0.0125');
  // a 1-D parameter (bias) is not decayed: p = 1 - 0.1 * 0.99999998
  const b = e.param([1], 1), o2 = new Optim.AdamW([b], { beta1: 0.9, beta2: 0.95, eps: 1e-8, weightDecay: 0.01 }); b.grad[0] = 0.5; o2.step(0.1);
  check(Math.abs(b.data[0] - (1 - 0.1 * 0.99999998)) < 1e-9, `a bias vector gets no weight decay (got ${b.data[0]})`);
  // zero gradient: only decay acts, p *= (1 - lr * wd)
  const z = e.param([2, 2], 2), o3 = new Optim.AdamW([z], { weightDecay: 0.1 }); o3.step(0.5);
  check(z.data.every((v) => Math.abs(v - 2 * (1 - 0.5 * 0.1)) < 1e-12), 'with a zero gradient the update is pure decoupled decay, p * (1 - lr * wd)');
}
// several steps, random gradients, matrix + vector, against an independent implementation written with plain scalars
{
  const e = new AD.Engine({ dtype: 'f64' }), W = e.param([3, 4], (i) => Math.sin(i + 1)), v = e.param([5], (i) => Math.cos(i)), opt = new Optim.AdamW([W, v], { beta1: 0.9, beta2: 0.999, eps: 1e-8, weightDecay: 0.05 });
  const ref = [Array.from(W.data), Array.from(v.data)], rm = [new Array(12).fill(0), new Array(5).fill(0)], rv = [new Array(12).fill(0), new Array(5).fill(0)];
  let worst = 0; const lrs = [0.01, 0.02, 0.015, 0.005, 0.001, 0.003, 0.01, 0.02];
  lrs.forEach((lr, s) => {
    const t = s + 1;
    [W, v].forEach((p, k) => { for (let i = 0; i < p.size; i++) p.grad[i] = Math.sin(7 * (s + 1) + 3 * i + 11 * k) * (1 + k); });
    ref.forEach((arr, k) => {
      const wd = k === 0 ? 0.05 : 0;
      for (let i = 0; i < arr.length; i++) {
        const gr = [W, v][k].grad[i]; rm[k][i] = 0.9 * rm[k][i] + 0.1 * gr; rv[k][i] = 0.999 * rv[k][i] + 0.001 * gr * gr;
        arr[i] = arr[i] - lr * ((rm[k][i] / (1 - Math.pow(0.9, t))) / (Math.sqrt(rv[k][i] / (1 - Math.pow(0.999, t))) + 1e-8)) - lr * wd * arr[i];
      }
    });
    opt.step(lr);
    [W, v].forEach((p, k) => { for (let i = 0; i < p.size; i++) worst = Math.max(worst, Math.abs(p.data[i] - ref[k][i])); });
  });
  check(worst < 1e-12, `8 AdamW steps with varying learning rate match the independent reference (max abs difference ${worst.toExponential(2)})`);
  info('AdamW: max difference to the reference over 8 steps ' + worst.toExponential(2));
}
// state round trip
{
  const e = new AD.Engine({ dtype: 'f64' }), p = e.param([2, 2], 1), o = new Optim.AdamW([p], {}); p.grad.fill(0.3); o.step(0.01); o.step(0.01);
  const s = o.state(), q = e.param([2, 2], 1), o2 = new Optim.AdamW([q], {}); o2.load(s);
  check(o2.t === 2 && o2.m[0].every((x, i) => x === o.m[0][i]) && o2.v[0].every((x, i) => x === o.v[0][i]), 'optimiser state saves and loads exactly');
}
done();
