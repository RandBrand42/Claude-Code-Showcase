// (6) Training really learns, reproducibly.
//   a. gazette (character level): validation loss must fall below the bigram baseline AND below a documented absolute threshold within N steps
//   b. arithmetic: validation loss below the bigram baseline; accuracy on HELD-OUT sums is measured and reported (whatever it is)
//   c. a seed fixes the run: two runs give bit-identical loss histories and weights (with dropout on); another seed differs
// Also reports steps/s and tokens/s of the float32 training loop on this machine.
import { harness, Train } from './lib.mjs';
const { check, done, info } = harness('learning');
const now = () => Number(process.hrtime.bigint()) / 1e6;
const hash = (m) => { let h = 2166136261; for (const p of m.params) { const u = new Uint32Array(p.data.buffer, p.data.byteOffset, p.data.length); for (let i = 0; i < u.length; i++) { h ^= u[i]; h = Math.imul(h, 16777619) >>> 0; } } return h >>> 0; };

// ---- a. gazette
const GAZ_STEPS = 300, GAZ_THRESH = 1.3;
{
  const tr = new Train.Trainer({ corpus: { id: 'gazette', chars: 40000 }, tok: { kind: 'char' }, model: { layers: 2, heads: 2, dim: 32, ctx: 32, dropout: 0 }, train: { seed: 1, lr: 0.008, batch: 16, warmup: 30, total: GAZ_STEPS } });
  const inf = tr.setup(); let trainMs = 0; const losses = [];
  const v0 = tr.evalVal();
  for (let s = 0; s < GAZ_STEPS; s++) { const t0 = now(); const r = tr.stepOnce(); trainMs += now() - t0; losses.push(r.loss); }
  const v = tr.evalVal(), first = losses.slice(0, 10).reduce((a, b) => a + b) / 10, last = losses.slice(-10).reduce((a, b) => a + b) / 10;
  info(`gazette: ${inf.params} parameters, vocab ${inf.vocab}; baselines unigram ${inf.baselines.unigram.toFixed(3)}, bigram ${inf.baselines.bigram.toFixed(3)}`);
  info(`gazette: validation loss ${v0.toFixed(3)} -> ${v.toFixed(3)} after ${GAZ_STEPS} steps; train loss ${first.toFixed(3)} -> ${last.toFixed(3)}`);
  const sps = GAZ_STEPS / (trainMs / 1000); info(`speed (this machine, float32, one thread): ${sps.toFixed(1)} steps/s, ${(sps * 16 * 32).toFixed(0)} tokens/s (batch 16 x ctx 32, ${(inf.flops / 1e6).toFixed(0)} MFLOP per step => ${(inf.flops * sps / 1e9).toFixed(2)} GFLOP/s)`);
  check(v < inf.baselines.bigram, `gazette: validation loss ${v.toFixed(3)} is below the bigram baseline ${inf.baselines.bigram.toFixed(3)} after ${GAZ_STEPS} steps`);
  check(v < GAZ_THRESH, `gazette: validation loss ${v.toFixed(3)} is below the documented threshold ${GAZ_THRESH}`);
  check(last < first * 0.5, 'gazette: training loss more than halves');
  const gen = tr.generateIds(Array.from(tr.encode('The ')), 40, { temperature: 0.7 }); info('gazette sample after training: ' + JSON.stringify('The ' + tr.tok.decode(gen.map((g) => g.id))));
}
// ---- b. arithmetic
const ARITH_STEPS = 600, ARITH_THRESH = 1.15;
{
  const tr = new Train.Trainer({ corpus: { id: 'arithmetic', maxOperand: 9 }, tok: { kind: 'char' }, model: { layers: 2, heads: 2, dim: 32, ctx: 24 }, train: { seed: 1, lr: 0.006, batch: 32, warmup: 30, total: ARITH_STEPS } });
  const inf = tr.setup(); for (let s = 0; s < ARITH_STEPS; s++) tr.stepOnce();
  const v = tr.evalVal(), task = tr.taskEval();
  info(`arithmetic (operands 0-9, ${tr.corpus.meta.trainProblems} training problems, ${tr.corpus.meta.heldOut.length} held out): baselines unigram ${inf.baselines.unigram.toFixed(3)}, bigram ${inf.baselines.bigram.toFixed(3)}; validation loss ${v.toFixed(3)} after ${ARITH_STEPS} steps`);
  info(`HELD-OUT accuracy (greedy decoding, answer must match exactly): ${task.ok} / ${task.total} = ${(100 * task.ok / task.total).toFixed(0)}%` + (task.wrong.length ? '   e.g. ' + task.wrong.slice(0, 3).join('; ') : ''));
  check(v < inf.baselines.bigram, `arithmetic: validation loss ${v.toFixed(3)} is below the bigram baseline ${inf.baselines.bigram.toFixed(3)}`);
  check(v < ARITH_THRESH, `arithmetic: validation loss ${v.toFixed(3)} is below the documented threshold ${ARITH_THRESH} within ${ARITH_STEPS} steps`);
  check(task.total === tr.corpus.meta.heldOut.length && task.ok / task.total > 0.25, `arithmetic: held-out accuracy ${(100 * task.ok / task.total).toFixed(0)}% is well above the ~10% chance level of a single digit guess (reported, not tuned)`);
}
// ---- c. reproducibility
{
  const spec = (seed) => ({ corpus: { id: 'arithmetic', maxOperand: 9, chars: 8000 }, model: { layers: 2, heads: 2, dim: 16, ctx: 16, dropout: 0.1 }, train: { seed, lr: 0.006, batch: 8, warmup: 5, total: 60 } });
  const run = (seed) => { const tr = new Train.Trainer(spec(seed)); tr.setup(); const L = []; for (let s = 0; s < 60; s++) L.push(tr.stepOnce().loss); return { L, h: hash(tr.model), val: tr.evalVal() }; };
  const a = run(1), b = run(1), c = run(2);
  check(a.L.length === 60 && a.L.every((x, i) => Object.is(x, b.L[i])), 'same seed: all 60 training losses are bit-identical across two runs (dropout enabled)');
  check(a.h === b.h && Object.is(a.val, b.val), `same seed: final weights hash identically (${a.h.toString(16)}) and validation loss is identical`);
  check(a.h !== c.h && a.L.some((x, i) => x !== c.L[i]), 'a different seed gives a different run');
}
done();
