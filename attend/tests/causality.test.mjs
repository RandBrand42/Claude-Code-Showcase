// (3) Causality and masking. Changing any token at position p or later must leave logits at positions < p bit-for-bit unchanged, over
//     random model configurations; padding must not leak into real positions; the key mask must hide masked keys completely.
import { harness, R, AD, GPTm } from './lib.mjs';
const { check, done, info } = harness('causality');
const rng = R.mulberry32(2024);
const ri = (a, b) => a + Math.floor(rng() * (b - a + 1));

let configs = 0, perturbations = 0, worst = 0;
for (let k = 0; k < 40; k++) {
  const heads = ri(1, 4), cfg = { vocab: ri(5, 20), ctx: ri(3, 12), dim: heads * ri(2, 6), heads, layers: ri(1, 3), tie: rng() < 0.5, dropout: 0 };
  const dtype = k % 2 ? 'f64' : 'f32', eng = new AD.Engine({ dtype }), m = new GPTm.GPT(eng, cfg, 100 + k), T = cfg.ctx, B = 2;
  // give the layer norms and biases non-trivial values so nothing is accidentally symmetric
  const rn = R.normal(R.mulberry32(k)); for (const p of m.params) if (/\.(b|g)$/.test(p.name)) for (let i = 0; i < p.size; i++) p.data[i] += 0.3 * rn();
  const idx = Int32Array.from({ length: B * T }, () => Math.floor(rng() * cfg.vocab));
  const logits = () => eng.noGrad(() => { eng.reset(); const l = Float64Array.from(m.forward(idx, B, T, {}).data); eng.reset(); return l; });
  const base = logits(); configs++;
  for (let p = 1; p < T; p++) {
    const saved = Int32Array.from(idx);
    for (let b = 0; b < B; b++) for (let t = p; t < T; t++) idx[b * T + t] = (idx[b * T + t] + 1 + Math.floor(rng() * (cfg.vocab - 1))) % cfg.vocab;
    const l2 = logits(); idx.set(saved); perturbations++;
    let d = 0; for (let b = 0; b < B; b++) for (let t = 0; t < p; t++) for (let v = 0; v < cfg.vocab; v++) d = Math.max(d, Math.abs(l2[(b * T + t) * cfg.vocab + v] - base[(b * T + t) * cfg.vocab + v]));
    worst = Math.max(worst, d);
    if (d !== 0) check(false, `config ${k} (${dtype}): perturbing positions >= ${p} changed an earlier logit`, `max diff ${d}`);
    // and the perturbed positions themselves must react (the test would be vacuous if nothing changed anywhere)
    if (p === T - 1) { let moved = 0; for (let v = 0; v < cfg.vocab; v++) moved = Math.max(moved, Math.abs(l2[(T - 1) * cfg.vocab + v] - base[(T - 1) * cfg.vocab + v])); check(moved > 0, `config ${k}: the perturbed position itself does change`); }
  }
}
check(worst === 0, `no logit before the perturbed position ever changed (${configs} random configs, ${perturbations} perturbations, max diff ${worst})`);
info(`${configs} random configs, ${perturbations} future-token perturbations, max difference ${worst}`);

// gradient-level causality: the loss at position i has zero gradient into the embedding of any later token
{
  const cfg = { vocab: 9, ctx: 6, dim: 8, heads: 2, layers: 2, tie: false }, eng = new AD.Engine({ dtype: 'f64' }), m = new GPTm.GPT(eng, cfg, 4), T = 6;
  const idx = Int32Array.from([1, 2, 3, 4, 5, 6]), tg = new Int32Array(T).fill(-1); tg[2] = 7; // only position 2 has a target
  eng.reset(); eng.zeroGrad(m.params); eng.backward(m.loss(idx, tg, 1, T, {}));
  const g = m.byName.wte.grad; let later = 0, earlier = 0; for (const t of [4, 5, 6]) for (let j = 0; j < 8; j++) later = Math.max(later, Math.abs(g[t * 8 + j]));
  for (const t of [1, 2, 3]) for (let j = 0; j < 8; j++) earlier = Math.max(earlier, Math.abs(g[t * 8 + j]));
  check(later === 0 && earlier > 0, 'gradient of the loss at position 2 reaches the embeddings of tokens 1..3 and not of tokens at positions 3..5', `later ${later} earlier ${earlier}`);
}

// padding: a target of -1 is ignored, so the loss of a right-padded batch equals the loss of the unpadded one
{
  const cfg = { vocab: 11, ctx: 8, dim: 12, heads: 3, layers: 2, tie: true }, eng = new AD.Engine({ dtype: 'f64' }), m = new GPTm.GPT(eng, cfg, 9), real = 5;
  const toks = Int32Array.from([3, 1, 4, 1, 5, 9]), r5 = toks.subarray(0, real), t5 = toks.subarray(1, real + 1);
  eng.reset(); const lossShort = m.loss(Int32Array.from(r5), Int32Array.from(t5), 1, real, {}).data[0];
  const idxP = new Int32Array(8).fill(0), tgP = new Int32Array(8).fill(-1); idxP.set(r5); tgP.set(t5);
  eng.reset(); const lossPad = m.loss(idxP, tgP, 1, 8, {}).data[0];
  check(Math.abs(lossShort - lossPad) < 1e-12, 'loss of a right-padded sequence with ignored pad targets equals the unpadded loss', `${lossShort} vs ${lossPad}`);
  // changing the content of the pad tokens cannot change real positions (causal) nor the padded loss (ignored targets)
  idxP.fill(10, real); tgP.fill(-1, real); eng.reset(); const loss2 = m.loss(idxP, tgP, 1, 8, {}).data[0];
  check(Math.abs(loss2 - lossPad) < 1e-12, 'the content of padding tokens does not change the loss');
  // all targets ignored: loss 0, finite zero gradient
  eng.reset(); eng.zeroGrad(m.params); const allIgnored = m.loss(idxP, new Int32Array(8).fill(-1), 1, 8, {}); eng.backward(allIgnored);
  let gmax = 0; for (const p of m.params) for (const v of p.grad) gmax = Math.max(gmax, Math.abs(v));
  check(allIgnored.data[0] === 0 && gmax === 0, 'a batch with every target ignored has loss 0 and exactly zero gradients');
}
// key mask: with the first 3 positions masked (left padding), outputs at the real positions do not depend on what the masked tokens are
{
  const cfg = { vocab: 13, ctx: 9, dim: 12, heads: 2, layers: 2, tie: true }, eng = new AD.Engine({ dtype: 'f64' }), m = new GPTm.GPT(eng, cfg, 2), T = 9, pad = 3;
  const km = new Uint8Array(T); km.fill(1, pad); const base = Int32Array.from({ length: T }, (_, i) => (i * 5 + 3) % 13);
  const run = (fill) => { const a = Int32Array.from(base); for (let i = 0; i < pad; i++) a[i] = fill[i]; return eng.noGrad(() => { eng.reset(); const l = Float64Array.from(m.forward(a, 1, T, { kmask: km }).data); eng.reset(); return l; }); };
  const a = run([0, 0, 0]), b = run([12, 7, 5]); let d = 0, finite = true;
  for (let t = pad; t < T; t++) for (let v = 0; v < 13; v++) d = Math.max(d, Math.abs(a[t * 13 + v] - b[t * 13 + v]));
  for (const v of a) if (!Number.isFinite(v)) finite = false;
  check(d === 0, 'masked (padded) keys are invisible: changing masked tokens leaves real-position logits identical', `max diff ${d}`);
  check(finite, 'fully masked query rows (the padded positions) produce finite output, not NaN');
}
done();
