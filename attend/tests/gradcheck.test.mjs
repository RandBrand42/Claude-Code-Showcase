// (1) Numerical gradient checking in float64: every op of the autodiff engine, and the whole GPT, against central finite differences.
//     Metric per tensor: |autodiff - numeric| / max(|autodiff|, |numeric|, 1e-3 * max|autodiff| over that tensor, 1e-12)
//     i.e. a relative error that falls back to a scale-aware absolute error for entries far smaller than the rest of the tensor.
//     Tolerance 1e-6. Finite differences use the five-point central stencil (error O(h^4)) with h = 1e-3 per op and h = 2e-4 for the deeper whole-model check (smaller steps there because the weights are scaled up and the function is more curved); both keep truncation and round-off well below the tolerance.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const R = require('../js/rand.js'), AD = require('../js/ad.js'), GPTm = require('../js/gpt.js');
const tinyCfg = (o) => Object.assign({ vocab: 7, ctx: 5, dim: 8, heads: 2, layers: 2, tie: true, dropout: 0 }, o);
let pass = 0, fail = 0; const t0 = Date.now();
const check = (cond, label, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + label + (detail !== undefined ? '  ' + detail : '')); } };
const TOL = 1e-6, EPS = 1e-3;
// five-point stencil: f'(x) ~ (-f(x+2h) + 8 f(x+h) - 8 f(x-h) + f(x-2h)) / 12h, truncation error O(h^4)
const fd = (f, t, i, h) => { const o = t.data[i]; t.data[i] = o + 2 * h; const a = f(); t.data[i] = o + h; const b = f(); t.data[i] = o - h; const c = f(); t.data[i] = o - 2 * h; const d = f(); t.data[i] = o; return (-a + 8 * b - 8 * c + d) / (12 * h); };

const results = [];
function gradcheck(name, make, shapes, opts) {
  opts = opts || {};
  const eng = new AD.Engine({ dtype: 'f64', seed: 5 });
  const rn = R.normal(R.mulberry32(R.derive(42, name)));
  const inputs = shapes.map((s, i) => eng.param(s, opts.init ? opts.init(i, rn) : () => rn(), 'in' + i));
  let wts = null;
  const evalLoss = (backward) => {
    eng.reset(); eng.rng = R.mulberry32(99); eng.zeroGrad(inputs);
    const out = make(eng, inputs);
    if (!wts) { const wr = R.mulberry32(7); wts = Float64Array.from({ length: out.size }, () => wr() * 2 - 1); }
    const w = eng.tensor(out.shape, wts), l = eng.sum(eng.mul(out, w));
    if (backward) eng.backward(l);
    return l.data[0];
  };
  evalLoss(true);
  const analytic = inputs.map((t) => Float64Array.from(t.grad));
  let worst = 0, worstWhere = '', maxAbsOverall = 0;
  inputs.forEach((t, ti) => {
    let gmax = 0; for (const v of analytic[ti]) gmax = Math.max(gmax, Math.abs(v));
    maxAbsOverall = Math.max(maxAbsOverall, gmax);
    for (let i = 0; i < t.size; i++) {
      const num = fd(() => evalLoss(false), t, i, EPS), a = analytic[ti][i];
      const rel = Math.abs(a - num) / Math.max(Math.abs(a), Math.abs(num), 1e-3 * gmax, 1e-12);
      if (rel > worst) { worst = rel; worstWhere = `input ${ti}[${i}] analytic ${a.toExponential(4)} numeric ${num.toExponential(4)}`; }
    }
  });
  results.push([name, worst, inputs.reduce((s, t) => s + t.size, 0)]);
  check(worst < TOL && maxAbsOverall > 0, `op ${name}: max relative error ${worst.toExponential(2)} < ${TOL}`, worstWhere);
}
const pos = () => { return (i, rn) => () => 0.5 + Math.abs(rn()) * 1.5; };

gradcheck('add (same shape)', (e, [a, b]) => e.add(a, b), [[3, 4], [3, 4]]);
gradcheck('add (bias broadcast)', (e, [a, b]) => e.add(a, b), [[2, 3, 4], [4]]);
gradcheck('add (two-sided broadcast)', (e, [a, b]) => e.add(a, b), [[3, 1], [1, 4]]);
gradcheck('sub', (e, [a, b]) => e.sub(a, b), [[2, 3], [3]]);
gradcheck('mul (broadcast)', (e, [a, b]) => e.mul(a, b), [[2, 3, 4], [3, 1]]);
gradcheck('div', (e, [a, b]) => e.div(a, b), [[2, 3], [3]], { init: (i, rn) => (i ? () => 0.5 + Math.abs(rn()) * 1.5 : () => rn()) });
gradcheck('neg', (e, [a]) => e.neg(a), [[6]]);
gradcheck('scale', (e, [a]) => e.scale(a, -1.7), [[2, 5]]);
gradcheck('addScalar', (e, [a]) => e.addScalar(a, 3.3), [[2, 5]]);
gradcheck('exp', (e, [a]) => e.exp(a), [[2, 5]]);
gradcheck('log', (e, [a]) => e.log(a), [[2, 5]], { init: pos() });
gradcheck('tanh', (e, [a]) => e.tanh(a), [[3, 5]]);
gradcheck('sigmoid', (e, [a]) => e.sigmoid(a), [[3, 5]]);
gradcheck('relu', (e, [a]) => e.relu(a), [[3, 5]]);
gradcheck('gelu', (e, [a]) => e.gelu(a), [[3, 7]]);
gradcheck('sum', (e, [a]) => e.sum(e.mul(a, a)), [[3, 5]]);
gradcheck('mean', (e, [a]) => e.mean(e.mul(a, a)), [[3, 5]]);
gradcheck('reshape', (e, [a]) => e.reshape(e.mul(a, a), [4, 3]), [[2, 6]]);
gradcheck('permute', (e, [a]) => e.permute(a, [2, 0, 1]), [[2, 3, 4]]);
gradcheck('transpose', (e, [a]) => e.transpose(a, 1, 2), [[2, 3, 4]]);
gradcheck('slice (middle axis)', (e, [a]) => e.slice(a, 1, 1, 3), [[2, 4, 3]]);
gradcheck('concat (axis 1)', (e, [a, b]) => e.concat([a, b], 1), [[2, 2, 3], [2, 3, 3]]);
gradcheck('matmul (2D)', (e, [a, b]) => e.matmul(a, b), [[3, 5], [5, 4]]);
gradcheck('matmul (batched 3D)', (e, [a, b]) => e.matmul(a, b), [[2, 3, 5], [2, 5, 4]]);
gradcheck('matmul (batched 4D)', (e, [a, b]) => e.matmul(a, b), [[2, 2, 3, 5], [2, 2, 5, 3]]);
gradcheck('matmul (shared weight)', (e, [a, b]) => e.matmul(a, b), [[3, 2, 5], [5, 4]]);
gradcheck('matmul (odd sizes, kernel tails)', (e, [a, b]) => e.matmul(a, b), [[7, 9], [9, 6]]);
gradcheck('linear (bias)', (e, [x, w, b]) => e.linear(x, w, b), [[2, 3, 5], [5, 6], [6]]);
gradcheck('linear (no bias)', (e, [x, w]) => e.linear(x, w, null), [[3, 5], [5, 7]]);
gradcheck('linear (transposed weight, tied head)', (e, [x, w]) => e.linear(x, w, null, { transposeW: true }), [[2, 3, 5], [9, 5]]);
gradcheck('softmax', (e, [a]) => e.softmax(a), [[3, 6]]);
gradcheck('logSoftmax', (e, [a]) => e.logSoftmax(a), [[3, 6]]);
{ const t = new Int32Array([2, 0, -1, 5, 3, 3]); gradcheck('crossEntropy (with ignored target)', (e, [a]) => e.crossEntropy(a, t, -1), [[6, 7]]); }
gradcheck('layerNorm (x, gamma, beta)', (e, [x, g, b]) => e.layerNorm(x, g, b), [[3, 4, 8], [8], [8]]);
{ const ids = new Int32Array([3, 1, 3, 0, 5]); gradcheck('embedding (gather, scatter-add backward)', (e, [t]) => e.embedding(t, ids, [5]), [[6, 4]]); }
gradcheck('dropout (fixed mask)', (e, [a]) => e.dropout(a, 0.3, true), [[4, 6]]);
gradcheck('attention (fused, causal, 2 heads)', (e, [a]) => e.attention(a, 2), [[2, 5, 12]]);
gradcheck('attention (fused, 1 head, T=1)', (e, [a]) => e.attention(a, 1), [[3, 1, 6]]);
{ const km = new Uint8Array([1, 1, 1, 1, 1, 0, 1, 1, 1, 1]); gradcheck('attention (fused, key mask)', (e, [a]) => e.attention(a, 2, { kmask: km }), [[2, 5, 12]]); }
gradcheck('attention (composed from primitives)', (e, [a]) => e.attentionComposed(a, 2), [[2, 5, 12]]);
gradcheck('residual block (x + linear(layerNorm(x)))', (e, [x, g, b, w, bb]) => e.add(x, e.linear(e.layerNorm(x, g, b), w, bb)), [[2, 3, 6], [6], [6], [6, 6], [6]]);

// fused attention must equal the one composed from primitives: forward output and every gradient
{
  const e1 = new AD.Engine({ dtype: 'f64' }), e2 = new AD.Engine({ dtype: 'f64' }), rn = R.normal(R.mulberry32(3));
  const init = Float64Array.from({ length: 2 * 6 * 72 }, () => rn()), w = Float64Array.from({ length: 2 * 6 * 24 }, () => rn());
  const run = (e, f) => { const q = e.param([2, 6, 72], (i) => init[i]); const o = f(e, q); const l = e.sum(e.mul(o, e.tensor(o.shape, w))); e.backward(l); return { o: Float64Array.from(o.data), g: Float64Array.from(q.grad) }; };
  const a = run(e1, (e, q) => e.attention(q, 3)), b = run(e2, (e, q) => e.attentionComposed(q, 3));
  let d1 = 0, d2 = 0; for (let i = 0; i < a.o.length; i++) d1 = Math.max(d1, Math.abs(a.o[i] - b.o[i])); for (let i = 0; i < a.g.length; i++) d2 = Math.max(d2, Math.abs(a.g[i] - b.g[i]));
  check(d1 < 1e-12 && d2 < 1e-12, 'fused attention equals the primitive-composed attention (forward and gradient)', `fwd ${d1.toExponential(2)} grad ${d2.toExponential(2)}`);
  results.push(['fused vs composed attention (max abs diff, fwd / grad)', Math.max(d1, d2), 0]);
}

// the whole model
function modelCheck(label, cfg, useMask) {
  const eng = new AD.Engine({ dtype: 'f64', seed: 1 }), m = new GPTm.GPT(eng, cfg, 11), rn = R.normal(R.mulberry32(5));
  for (const p of m.params) for (let i = 0; i < p.size; i++) p.data[i] = p.name.endsWith('.g') ? 1 + 0.3 * rn() : p.name.endsWith('.b') ? 0.2 * rn() : p.data[i] * 2.5; // larger weights so no gradient is vanishingly small
  const B = 2, T = cfg.ctx, r = R.mulberry32(8), idx = Int32Array.from({ length: B * T }, () => Math.floor(r() * cfg.vocab)), tg = Int32Array.from({ length: B * T }, () => Math.floor(r() * cfg.vocab));
  if (useMask) tg[3] = -1;
  const run = (bw) => { eng.reset(); eng.zeroGrad(m.params); eng.rng = R.mulberry32(1); const l = m.loss(idx, tg, B, T, { train: cfg.dropout > 0 }); if (bw) eng.backward(l); return l.data[0]; };
  run(true);
  const an = m.params.map((p) => Float64Array.from(p.grad));
  let worst = 0, where = '', n = 0;
  m.params.forEach((p, pi) => {
    let gmax = 0; for (const v of an[pi]) gmax = Math.max(gmax, Math.abs(v));
    for (let i = 0; i < p.size; i++) {
      n++;
      const num = fd(() => run(false), p, i, 2e-4), a = an[pi][i], rel = Math.abs(a - num) / Math.max(Math.abs(a), Math.abs(num), 1e-3 * gmax, 1e-12);
      if (rel > worst) { worst = rel; where = `${p.name}[${i}] analytic ${a.toExponential(4)} numeric ${num.toExponential(4)}`; }
    }
  });
  results.push([`whole GPT: ${label} (${n} parameters, every one checked)`, worst, n]);
  check(worst < TOL, `whole model ${label}: max relative error ${worst.toExponential(2)} over all ${n} parameters`, where);
  check(n === GPTm.countParams(cfg), `parameter count formula matches the built model (${label})`, `${n} vs ${GPTm.countParams(cfg)}`);
}
modelCheck('tied head, 2 layers, 2 heads', tinyCfg({ tie: true }));
modelCheck('untied head, 1 layer, 1 head', tinyCfg({ tie: false, layers: 1, heads: 1 }));
modelCheck('3 layers, 4 heads, dropout 0.2 (fixed mask), ignored target', tinyCfg({ layers: 3, heads: 4, dim: 8, dropout: 0.2, ctx: 6 }), true);

console.log('\n  max relative error per op (float64, tolerance ' + TOL + '):');
for (const [n, w, sz] of results) console.log('    ' + n.padEnd(66) + w.toExponential(2) + (sz ? '   (' + sz + ' inputs checked)' : ''));
console.log(`gradcheck: ${pass} checks passed, ${fail} failed (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
process.exit(fail ? 1 : 0);
