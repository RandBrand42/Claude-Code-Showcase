// The mock corpora and their checkers, the baselines, PCA and the head labeller (including a hand-wired previous-token head that the
// measurement must find through the real forward pass).
import { harness, R, AD, GPTm, Corpus, Heads, Tok } from './lib.mjs';
const { check, done, info } = harness('corpus');

// ---- every corpus: deterministic, non-empty, its own checker accepts the generator's output
for (const c of Corpus.LIST.filter((x) => x.id !== 'custom')) {
  const a = Corpus.build(c.id, { seed: 5, chars: 6000 }), b = Corpus.build(c.id, { seed: 5, chars: 6000 }), d = Corpus.build(c.id, { seed: 6, chars: 6000 });
  check(a.train === b.train && a.val === b.val, `${c.id}: same seed gives identical text`);
  check(a.train !== d.train, `${c.id}: a different seed gives different text`);
  check(a.train.length >= 6000 && a.val.length >= 1000, `${c.id}: train ${a.train.length} and validation ${a.val.length} characters`);
  const r = Corpus.check(c.id, a.train.split('\n').slice(1, -2).join('\n'), 5);
  check(r && r.ok === r.total && r.total > 10, `${c.id}: the checker accepts the generator's own text (${r && r.ok}/${r && r.total} ${r && r.label})`, JSON.stringify(r));
  const noise = Corpus.check(c.id, 'qzx\n!!!\n1+1=3\n)(\nabc|abd\nzzzz zzzz', 5);
  check(r && noise && noise.ok < noise.total, `${c.id}: the checker rejects corrupted text`);
  info(`${c.id.padEnd(12)} ${a.train.length} chars, sample: ${JSON.stringify(a.train.slice(0, 48))}`);
}
// arithmetic specifics: correct sums, held-out problems never appear in training
{
  const c = Corpus.build('arithmetic', { seed: 3, chars: 20000, maxOperand: 19, subtraction: true }), lines = c.train.split('\n').filter(Boolean);
  let allOk = true; for (const l of lines) { const m = /^(\d+)([+-])(\d+)=(\d+)$/.exec(l); if (!m || (m[2] === '+' ? +m[1] + +m[3] : +m[1] - +m[3]) !== +m[4]) allOk = false; }
  check(allOk, `all ${lines.length} training lines are correct arithmetic (operands up to 19, with subtraction)`);
  const trainSet = new Set(lines), leak = c.meta.heldOut.filter((p) => trainSet.has(p.a + p.op + p.b + '=' + p.ans)); check(leak.length === 0 && c.meta.heldOut.length > 20, `${c.meta.heldOut.length} held-out problems, none of them in the training text`);
  const vallines = new Set(c.val.split('\n').filter(Boolean)); check(vallines.size === c.meta.heldOut.length, 'the validation text is exactly the held-out problems');
}
// formal languages
check(Corpus.balanced('([]{})') && !Corpus.balanced('([)]') && !Corpus.balanced('((') && !Corpus.balanced('') && Corpus.isPal('abc|cba') && !Corpus.isPal('abc|cbb') && !Corpus.isPal('abc'), 'bracket and mirror validators accept and reject correctly');
{
  const rng = R.mulberry32(1); let ok = true; for (let i = 0; i < 500; i++) { if (!Corpus.balanced(Corpus.genBracketLine(rng)) || !Corpus.isPal(Corpus.genPalLine(rng))) ok = false; }
  check(ok, '500 generated bracket lines are balanced and 500 mirror lines are valid');
}
{ const c = Corpus.build('chess', { seed: 2, chars: 3000 }), lines = c.train.split('\n').filter(Boolean); let ok = 0, tot = 0; for (const l of lines) { const r = Corpus.chessLegalPrefix(l); ok += r.ok; tot += r.total; }
  check(ok === tot && tot > 100, `chess transcripts: all ${tot} moves replay as pseudo-legal`); const bad = Corpus.chessLegalPrefix('e2e5 e7e5'); check(bad.ok === 0, 'an impossible pawn move (e2e5) is rejected'); }

// ---- baselines against a hand calculation: train "abab", val "abab", V=2 -> unigram p(a)=p(b)=(2+.5)/(4+1)=.5 -> ln 2
{
  const b = Heads.baselines(Int32Array.from([0, 1, 0, 1]), Int32Array.from([0, 1, 0, 1]), 2);
  check(Math.abs(b.unigram - Math.log(2)) < 1e-12, `unigram baseline equals ln 2 for a balanced two-token text (${b.unigram})`);
  // bigram: counts (0->1)=2, (1->0)=1, rows 2 and 1; val bigrams 0->1, 1->0, 0->1: p(1|0) = (2+.1)/(2+.2), p(0|1) = (1+.1)/(1+.2)
  const exp = -(2 * Math.log(2.1 / 2.2) + Math.log(1.1 / 1.2)) / 3; check(Math.abs(b.bigram - exp) < 1e-12, `bigram baseline equals the hand-computed ${exp.toFixed(6)} (${b.bigram.toFixed(6)})`);
  const c = Corpus.build('gazette', { seed: 1, chars: 30000 }), t = Tok.CharTokenizer.train(c.train + c.val), bb = Heads.baselines(t.encode(c.train), t.encode(c.val), t.vocabSize);
  check(bb.bigram < bb.unigram && bb.unigram < bb.uniform, `on the gazette: uniform ${bb.uniform.toFixed(2)} > unigram ${bb.unigram.toFixed(2)} > bigram ${bb.bigram.toFixed(2)}`);
}
// ---- PCA on points spread along a known direction
{
  const N = 200, C = 6, rng = R.normal(R.mulberry32(1)), rows = new Float64Array(N * C), dir = [3, 4, 0, 0, 0, 0].map((v) => v / 5);
  for (let i = 0; i < N; i++) { const t = rng() * 10, u = rng() * 2; for (let j = 0; j < C; j++) rows[i * C + j] = t * dir[j] + u * (j === 2 ? 1 : 0) + 0.01 * rng(); }
  const p = Heads.pca2(rows, N, C); let corr = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < N; i++) { const t = rows[i * C] * dir[0] + rows[i * C + 1] * dir[1], x = p.xy[2 * i]; sx += t; sy += x; sxx += t * t; syy += x * x; sxy += t * x; }
  corr = Math.abs((sxy / N - (sx / N) * (sy / N)) / Math.sqrt((sxx / N - (sx / N) ** 2) * (syy / N - (sy / N) ** 2)));
  check(corr > 0.9999 && p.explained[0] > 0.9 && p.explained[0] + p.explained[1] > 0.99, `PCA finds the planted axis (correlation ${corr.toFixed(5)}, explains ${(p.explained[0] * 100).toFixed(1)}% + ${(p.explained[1] * 100).toFixed(1)}%)`);
}
// ---- head score functions on constructed attention matrices
{
  const T = 8, M = (f) => { const A = new Float64Array(T * T); for (let i = 0; i < T; i++) { const w = f(i); let s = 0; for (const [j, v] of w) { A[i * T + j] += v; s += v; } for (let j = 0; j <= i; j++) A[i * T + j] /= s; } return A; };
  const prev = M((i) => (i ? [[i - 1, 1]] : [[0, 1]])), self = M((i) => [[i, 1]]), first = M((i) => [[0, 1]]), uni = M((i) => Array.from({ length: i + 1 }, (_, j) => [j, 1]));
  check(Math.abs(Heads.prevTokenScore(prev, T) - 1) < 1e-12 && Heads.prevTokenScore(self, T) === 0, 'previous-token score is 1 for a shifted-diagonal pattern and 0 for the diagonal');
  check(Heads.selfScore(self, T) === 1 && Heads.firstScore(first, T) === 1 && Heads.localScore(prev, T, 3) === 1, 'self, first-token and local scores are exact on their constructed patterns');
  check(Heads.entropyScore(uni, T) > 0.999 && Heads.entropyScore(first, T) < 1e-9, 'normalised entropy is 1 for uniform attention and 0 for one-hot');
  const n = 4, T2 = 2 * n, ind = new Float64Array(T2 * T2); for (let i = 0; i < T2; i++) ind[i * T2 + (i >= n && i <= 2 * n - 2 ? i - n + 1 : 0)] = 1;
  check(Math.abs(Heads.inductionScore(ind, T2, n) - 1) < 1e-12 && Heads.inductionScore(prev, T, 4) < 0.5, 'induction score is 1 for the induction pattern (attend to the token after the earlier copy) and low otherwise');
  const ids = [1, 2, 1, 2, 1, 3, 1, 2], same = M((i) => { const js = []; for (let j = 0; j < i; j++) if (ids[j] === ids[i]) js.push([j, 1]); return js.length ? js : [[i, 1]]; });
  check(Math.abs(Heads.sameTokenScore(same, T, ids) - 1) < 1e-12, 'same-token score is 1 when all mass sits on earlier copies of the current token');
  check(Heads.labelHead({ prev: 0.9, self: 0, first: 0, local: 0.9, same: 0, entropy: 0.2, induction: 0.01 }).label === 'previous-token' && Heads.labelHead({ prev: 0.9, self: 0, first: 0, local: 0.9, same: 0, entropy: 0.2, induction: 0.8 }).label === 'induction-like' && Heads.labelHead({ prev: 0.1, self: 0.1, first: 0.1, local: 0.2, same: 0.1, entropy: 0.95, induction: 0 }).label === 'broad / averaging' && Heads.labelHead({ prev: 0.1, self: 0.1, first: 0.1, local: 0.2, same: 0.1, entropy: 0.4, induction: 0 }).label === 'mixed', 'the labeller names previous-token, induction-like, broad and mixed heads from their scores');
}
// ---- a hand-wired model: one head whose query/key weights make position i attend to position i-1. The labeller, running the real forward
//      pass and the real attention code, must call it a previous-token head.
{
  const T = 8, C = 8, cfg = { vocab: 8, ctx: T, dim: C, heads: 1, layers: 1, tie: true }, eng = new AD.Engine({ dtype: 'f64' }), m = new GPTm.GPT(eng, cfg, 1), P = m.byName;
  for (const p of m.params) if (p.name !== 'h0.ln1.g' && p.name !== 'lnf.g' && p.name !== 'h0.ln2.g') p.data.fill(0); // zero everything, then wire
  P['h0.ln1.g'].data.fill(1); P['h0.ln2.g'].data.fill(1); P['lnf.g'].data.fill(1);
  for (let i = 0; i < T; i++) P.wpe.data[i * C + i] = 1;                       // position i is the one-hot e_i
  const W = P['h0.qkv.w'].data, S = 3 * C, sharp = 40;                          // q = x Wq, k = x Wk, v = x Wv (qkv columns [0,C) [C,2C) [2C,3C))
  for (let i = 1; i < T; i++) W[i * S + (i - 1)] = sharp;                       // q_i is large on coordinate i-1 ...
  for (let j = 0; j < C; j++) W[j * S + C + j] = 1;                             // ... and k_j is x_j itself, so q_i . k_j peaks at j = i-1
  const heads = Heads.analyseHeads(m, Int32Array.from({ length: 200 }, (_, i) => (i * 3) % 8), [0, 1, 2, 3, 4, 5, 6, 7]);
  const s = heads[0][0].scores;
  check(s.prev > 0.8 && heads[0][0].label === 'previous-token', `hand-wired previous-token head is measured as one: prev score ${s.prev.toFixed(3)}, label "${heads[0][0].label}"`, JSON.stringify(s));
  // an untouched random model should not claim strong structure
  const eng2 = new AD.Engine({ dtype: 'f64' }), m2 = new GPTm.GPT(eng2, { vocab: 8, ctx: 8, dim: 8, heads: 2, layers: 2 }, 4), h2 = Heads.analyseHeads(m2, Int32Array.from({ length: 200 }, (_, i) => (i * 3) % 8), [0, 1, 2, 3, 4, 5, 6, 7]);
  const maxInd = Math.max(...h2.flat().map((x) => x.scores.induction)); check(maxInd < Heads.THRESH.induction, `a randomly initialised model has no induction heads (max induction score ${maxInd.toFixed(3)} < ${Heads.THRESH.induction})`);
  info('random-init labels: ' + h2.flat().map((x) => x.label).join(', '));
}
done();
