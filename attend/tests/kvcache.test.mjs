// (4) KV-cache incremental decoding equals a full re-forward: logits at every position of 50 random prompts agree to 1e-5
//     (float64 models agree to ~1e-12; float32 models to the float32 rounding of the full pass).
import { harness, R, AD, GPTm, Sample } from './lib.mjs';
const { check, done, info } = harness('kvcache');
const rng = R.mulberry32(77), ri = (a, b) => a + Math.floor(rng() * (b - a + 1));
let worst32 = 0, worst64 = 0, positions = 0;
for (let k = 0; k < 50; k++) {
  const heads = ri(1, 4), cfg = { vocab: ri(6, 40), ctx: ri(4, 24), dim: heads * ri(3, 10), heads, layers: ri(1, 3), tie: rng() < 0.5, dropout: 0 };
  const dtype = k % 2 ? 'f64' : 'f32', eng = new AD.Engine({ dtype }), m = new GPTm.GPT(eng, cfg, 300 + k), rn = R.normal(R.mulberry32(k));
  for (const p of m.params) if (/\.(b|g)$/.test(p.name)) for (let i = 0; i < p.size; i++) p.data[i] += 0.3 * rn();
  const T = ri(2, cfg.ctx), toks = Int32Array.from({ length: T }, () => Math.floor(rng() * cfg.vocab)), dec = new Sample.KVDecoder(m);
  const full = eng.noGrad(() => { eng.reset(); const l = Float64Array.from(m.forward(toks, 1, T, {}).data); eng.reset(); return l; });
  let d = 0; for (let t = 0; t < T; t++) { const lg = dec.step(toks[t]); for (let v = 0; v < cfg.vocab; v++) d = Math.max(d, Math.abs(lg[v] - full[t * cfg.vocab + v])); positions++; }
  if (dtype === 'f64') worst64 = Math.max(worst64, d); else worst32 = Math.max(worst32, d);
  check(d < 1e-5, `prompt ${k} (${dtype}, ${cfg.layers}L ${cfg.heads}H dim ${cfg.dim}, T=${T}): KV-cache logits equal the full forward`, `max diff ${d}`);
}
info(`50 random prompts, ${positions} positions: max |KV - full| = ${worst64.toExponential(2)} (float64 models), ${worst32.toExponential(2)} (float32 models)`);
check(worst64 < 1e-10, 'float64 models agree to 1e-10', worst64);

// windowing past the context: 'exact' mode equals a full forward over the last ctx tokens; 'half' mode equals a full forward over the window it actually used
{
  const cfg = { vocab: 12, ctx: 8, dim: 12, heads: 2, layers: 2, tie: true }, eng = new AD.Engine({ dtype: 'f64' }), m = new GPTm.GPT(eng, cfg, 5), seq = [];
  const last = (toks) => eng.noGrad(() => { eng.reset(); const T = toks.length, l = m.forward(Int32Array.from(toks), 1, T, {}).data, o = Float64Array.from(l.subarray((T - 1) * 12, T * 12)); eng.reset(); return o; });
  const dE = new Sample.KVDecoder(m), dH = new Sample.KVDecoder(m); let w1 = 0, w2 = 0, rebuilds = 0, prevStart = -1;
  for (let i = 0; i < 40; i++) {
    seq.push(Math.floor(rng() * 12));
    const a = dE.logitsFor(seq, 'exact'), ref = last(seq.slice(Math.max(0, seq.length - 8)));
    for (let v = 0; v < 12; v++) w1 = Math.max(w1, Math.abs(a[v] - ref[v]));
    const b = dH.logitsFor(seq, 'half'), win = seq.slice(dH.startAt), ref2 = last(win); if (dH.startAt !== prevStart) { rebuilds++; prevStart = dH.startAt; }
    if (win.length > 8) check(false, 'half-window exceeded ctx');
    for (let v = 0; v < 12; v++) w2 = Math.max(w2, Math.abs(b[v] - ref2[v]));
  }
  check(w1 < 1e-10, `sliding window (exact, 40 tokens through ctx 8): equals full forward of the last 8 tokens (max diff ${w1.toExponential(2)})`);
  check(w2 < 1e-10, `sliding window (half): equals full forward over the window actually used (max diff ${w2.toExponential(2)}), ${rebuilds} cache rebuilds in 40 steps`);
}
// the generate() helper: greedy generation through the cache equals greedy generation by repeated full forwards
{
  const cfg = { vocab: 10, ctx: 12, dim: 12, heads: 2, layers: 2, tie: false }, eng = new AD.Engine({ dtype: 'f64' }), m = new GPTm.GPT(eng, cfg, 6), prompt = [1, 2, 3];
  const out = Sample.generate(m, prompt, 9, { greedy: true, slide: 'exact' }, R.mulberry32(1)).map((s) => s.id), toks = prompt.slice();
  for (let i = 0; i < 9; i++) {
    const w = toks.slice(Math.max(0, toks.length - 12)), l = eng.noGrad(() => { eng.reset(); const T = w.length, d = m.forward(Int32Array.from(w), 1, T, {}).data, o = Array.from(d.subarray((T - 1) * 10, T * 10)); eng.reset(); return o; });
    let b = 0; for (let v = 1; v < 10; v++) if (l[v] > l[b]) b = v; toks.push(b);
  }
  check(JSON.stringify(out) === JSON.stringify(toks.slice(3)), 'greedy generation with the KV cache yields the same tokens as re-running the full forward each step', `${out} vs ${toks.slice(3)}`);
}
done();
