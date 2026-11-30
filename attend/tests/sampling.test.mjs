// Sampling strategies: the distribution a sampler draws from is exactly what temperature, top-k, top-p, greedy and the repetition
// penalty say it is, and empirical draw frequencies match it.
import { harness, R, Sample } from './lib.mjs';
const { check, done, info } = harness('sampling');
const logits = Float64Array.from([2.0, 1.0, 0.5, 0.0, -1.0, -3.0]);
const soft = (l, T) => { const e = Array.from(l, (x) => Math.exp(x / T)), s = e.reduce((a, b) => a + b, 0); return e.map((x) => x / s); };
const near = (a, b, tol) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < tol);

check(near(Array.from(Sample.adjustedProbs(logits, { temperature: 1 })), soft(logits, 1), 1e-12), 'temperature 1 is plain softmax');
check(near(Array.from(Sample.adjustedProbs(logits, { temperature: 0.5 })), soft(logits, 0.5), 1e-12), 'temperature 0.5 equals softmax(logits / 0.5)');
{ const p = Sample.adjustedProbs(logits, { temperature: 0.1 }), q = Sample.adjustedProbs(logits, { temperature: 3 }); check(p[0] > 0.99 && Math.max(...q) - Math.min(...q) < 0.3, 'low temperature sharpens towards the top token, high temperature flattens'); }
{ const p = Sample.adjustedProbs(logits, { greedy: true }); check(p[0] === 1 && p.reduce((a, b) => a + b, 0) === 1, 'greedy puts all mass on the argmax'); const z = Sample.adjustedProbs(logits, { temperature: 0 }); check(z[0] === 1, 'temperature 0 means greedy'); }
{
  const p = Sample.adjustedProbs(logits, { temperature: 1, topK: 3 }), base = soft(logits, 1), z = base[0] + base[1] + base[2];
  check(near(Array.from(p), [base[0] / z, base[1] / z, base[2] / z, 0, 0, 0], 1e-12), 'top-k 3 keeps exactly the three largest and renormalises');
}
{
  const base = soft(logits, 1); // 0.6 cumulative reached with the first two tokens (0.57+0.21 = 0.78 >= 0.7)
  const p = Sample.adjustedProbs(logits, { temperature: 1, topP: 0.7 }), kept = Array.from(p).filter((x) => x > 0).length;
  let cum = 0, need = 0; for (const x of base) { cum += x; need++; if (cum >= 0.7) break; }
  check(kept === need && Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 1e-12, `top-p 0.7 keeps the smallest set whose mass reaches 0.7 (${kept} tokens) and renormalises`);
  check(Sample.adjustedProbs(logits, { topP: 0.01 }).filter((x) => x > 0).length === 1, 'a tiny top-p still keeps the single best token');
}
{
  const p = Sample.adjustedProbs(logits, { temperature: 1, repetitionPenalty: 2 }, [0, 4]), base = soft(logits, 1);
  // token 0 (positive logit) is divided by 2, token 4 (negative logit) multiplied by 2: both become less likely relative to the others
  const l2 = Array.from(logits); l2[0] = 1.0; l2[4] = -2.0;
  check(near(Array.from(p), soft(l2, 1), 1e-12) && p[0] < base[0] && p[4] < base[4], 'repetition penalty divides positive and multiplies negative logits of recently seen tokens');
  const none = Sample.adjustedProbs(logits, { temperature: 1, repetitionPenalty: 2, repetitionWindow: 1 }, [0, 4]); check(Math.abs(none[4] - soft((() => { const l = Array.from(logits); l[4] = -2.0; return l; })(), 1)[4]) < 1e-12, 'the penalty only looks at the last repetitionWindow tokens');
}
// empirical frequencies match the adjusted distribution
{
  const rng = R.mulberry32(5), opts = { temperature: 0.8, topK: 4 }, p = Sample.adjustedProbs(logits, opts), N = 60000, c = new Array(6).fill(0);
  for (let i = 0; i < N; i++) c[Sample.pickToken(logits, opts, rng, [], 3).id]++;
  let worst = 0; for (let i = 0; i < 6; i++) worst = Math.max(worst, Math.abs(c[i] / N - p[i]));
  check(worst < 0.01 && c[4] === 0 && c[5] === 0, `${N} draws match the top-k / temperature distribution (max frequency error ${worst.toFixed(4)}), excluded tokens are never drawn`);
}
// the reported model probability is the raw softmax, independent of the sampler settings; alternatives are sorted
{
  const st = Sample.pickToken(logits, { temperature: 0.3, topK: 2 }, R.mulberry32(1), [], 4), base = soft(logits, 1);
  check(Math.abs(st.p - base[st.id]) < 1e-12 && st.alts.length === 4 && st.alts.every((a, i) => i === 0 || st.alts[i - 1].p >= a.p) && Math.abs(st.alts[0].p - base[0]) < 1e-12, 'the shaded probability is the model\'s own softmax; alternatives come sorted by it');
}
// determinism
{ const a = [], b = []; const r1 = R.mulberry32(9), r2 = R.mulberry32(9); for (let i = 0; i < 50; i++) { a.push(Sample.pickToken(logits, { temperature: 1 }, r1, [], 3).id); b.push(Sample.pickToken(logits, { temperature: 1 }, r2, [], 3).id); } check(a.join() === b.join(), 'same seed, same draws'); }
info('sampling checks done');
done();
