// (8a) Checkpoints: serialise / deserialise gives identical logits (float32 and float64 models); resuming from a checkpoint continues the
//      run bit-for-bit (weights, AdamW moments, step counter and the data/dropout random streams are all restored); corrupted input is rejected.
import { harness, R, AD, GPTm, Ckpt, Train, Tok } from './lib.mjs';
const { check, done, info } = harness('checkpoint');

for (const dtype of ['f32', 'f64']) {
  const cfg = { vocab: 17, ctx: 9, dim: 12, heads: 3, layers: 2, tie: dtype === 'f32' }, eng = new AD.Engine({ dtype }), m = new GPTm.GPT(eng, cfg, 21);
  const rn = R.normal(R.mulberry32(1)); for (const p of m.params) for (let i = 0; i < p.size; i++) p.data[i] += 0.1 * rn();
  const tok = Tok.CharTokenizer.train('abcdefghijklmnop'), bytes = Ckpt.serialize({ cfg: m.cfg, tokenizer: tok.toJSON(), params: m.params, extra: { note: 'x' } });
  const ck = Ckpt.deserialize(bytes), eng2 = new AD.Engine({ dtype }), m2 = new GPTm.GPT(eng2, ck.cfg, 999); Ckpt.applyWeights(m2, ck);
  const idx = Int32Array.from({ length: 18 }, (_, i) => (i * 7 + 2) % 17), logits = (e, mm) => e.noGrad(() => { e.reset(); const l = Float64Array.from(mm.forward(idx, 2, 9, {}).data); e.reset(); return l; });
  const a = logits(eng, m), b = logits(eng2, m2);
  check(a.every((v, i) => Object.is(v, b[i])), `${dtype}: logits after save and load are bit-identical (${a.length} values, ${bytes.length} bytes)`);
  check(ck.extra.note === 'x' && JSON.stringify(ck.cfg) === JSON.stringify(m.cfg) && Tok.fromJSON(ck.tokenizer).decode(Tok.fromJSON(ck.tokenizer).encode('cafe')) === 'cafe', `${dtype}: config, tokenizer and extra metadata survive`);
  // wrong-size model refuses
  const m3 = new GPTm.GPT(new AD.Engine({ dtype }), Object.assign({}, cfg, { dim: 15 }), 1); let threw = false; try { Ckpt.applyWeights(m3, ck); } catch (e) { threw = true; }
  check(threw, `${dtype}: loading into a model of a different size is refused`);
}
{ let t1 = false, t2 = false; try { Ckpt.deserialize(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])); } catch (e) { t1 = true; } try { const b = Ckpt.serialize({ cfg: {}, tokenizer: {}, params: [] }); b[4] = 9; Ckpt.deserialize(b); } catch (e) { t2 = true; }
  check(t1 && t2, 'bytes that are not a checkpoint, or a future version, are rejected'); }

// resume: train 40 steps straight vs 20 steps, checkpoint, restore into a brand-new Trainer, 20 more steps
const hash = (m) => { let h = 2166136261; for (const p of m.params) { const u = new Uint32Array(p.data.buffer, p.data.byteOffset, p.data.length); for (let i = 0; i < u.length; i++) { h ^= u[i]; h = Math.imul(h, 16777619) >>> 0; } } return h >>> 0; };
for (const dropout of [0, 0.15]) {
  const spec = { corpus: { id: 'brackets', chars: 6000 }, model: { layers: 2, heads: 2, dim: 16, ctx: 16, dropout }, train: { seed: 4, lr: 0.01, batch: 8, warmup: 5, total: 100 } };
  const A = new Train.Trainer(spec); A.setup(); const la = []; for (let s = 0; s < 40; s++) la.push(A.stepOnce().loss);
  const B = new Train.Trainer(spec); B.setup(); const lb = []; for (let s = 0; s < 20; s++) lb.push(B.stepOnce().loss);
  const bytes = B.checkpoint(true), C = Train.Trainer.fromCheckpoint(bytes); for (let s = 0; s < 20; s++) lb.push(C.stepOnce().loss);
  check(la.every((x, i) => Object.is(x, lb[i])), `dropout ${dropout}: 40 steps straight equal 20 + checkpoint + restore + 20 (every loss bit-identical)`);
  check(hash(A.model) === hash(C.model) && C.step === 40, `dropout ${dropout}: final weights identical (hash ${hash(A.model).toString(16)}) and the step counter is restored`);
  info(`dropout ${dropout}: checkpoint with optimiser state is ${bytes.length} bytes for ${A.model.nParams} parameters`);
}
// weights-only checkpoint still loads (optimiser starts fresh)
{
  const spec = { corpus: { id: 'brackets', chars: 6000 }, model: { layers: 1, heads: 2, dim: 16, ctx: 16 }, train: { seed: 4, batch: 8, total: 50 } };
  const A = new Train.Trainer(spec); A.setup(); for (let s = 0; s < 10; s++) A.stepOnce();
  const bytes = A.checkpoint(false), C = Train.Trainer.fromCheckpoint(bytes);
  check(hash(A.model) === hash(C.model) && C.opt.t === 0, `weights-only checkpoint (${bytes.length} bytes) restores the weights and starts a fresh optimiser`);
}
done();
