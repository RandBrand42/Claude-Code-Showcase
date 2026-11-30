// LZ77 match finder: every token stream reproduces its input at all nine levels and every strategy; matches obey the window and length limits;
// the teaching matcher (brute force, any window) is checked for greediness against an exhaustive search.
import { harness, LZ, makeInput, sizeFor, rngFor, same } from './lib.mjs';
const T = harness('lz77');
const rng = rngFor(606);
let n = 0, tokTotals = new Array(10).fill(0);
for (let i = 0; i < 3000; i++) {
  const data = makeInput(rng, i % 9, Math.min(sizeFor(rng, i), 40000)), level = 1 + (i % 9), strategy = ['default', 'default', 'default', 'rle', 'huffman'][i % 5];
  const r = LZ.tokenize(data, level, strategy); let pos = 0, ok = true, why = '';
  for (let k = 0; k < r.n; k++) {
    const t = r.tok[k];
    if (LZ.isMatch(t)) { const l = LZ.tokLen(t), d = LZ.tokDist(t); if (l < 3 || l > 258 || d < 1 || d > 32768 || d > pos || (strategy === 'rle' && d !== 1)) { ok = false; why = `bad match len=${l} dist=${d} at ${pos}`; break; } pos += l; }
    else { if (t > 255 || t !== data[pos]) { ok = false; why = 'bad literal at ' + pos; break; } pos++; }
  }
  T.check(ok && pos === data.length, `tokens are well formed #${i} level=${level} ${strategy}`, why);
  T.check(same(LZ.detokenize(r.tok, r.n), data), `detokenize equals input #${i} level=${level} ${strategy} size=${data.length}`); n++;
  if (strategy === 'default' && i % 9 === 1) tokTotals[level] += r.n;
}
console.log(`  ${n} inputs, all levels and strategies: tokens well formed (length 3..258, distance within the window, never beyond what is already written) and reproduce the input`);
// effort: on prose, higher levels never make more tokens in total
{ const data = makeInput(rngFor(3), 1, 120000), tk = [0]; for (let lv = 1; lv <= 9; lv++) tk.push(LZ.tokenize(data, lv, 'default').n);
  console.log('  tokens for 120 KB of prose by level: ' + tk.slice(1).join(', '));
  T.check(tk[9] <= tk[6] && tk[6] <= tk[3] && tk[3] <= tk[1], 'more effort, no more tokens (levels 9 <= 6 <= 3 <= 1)', tk.join()); }

// teaching matcher: greedy longest match in a window, checked against exhaustive search
let checks = 0;
for (let i = 0; i < 400; i++) {
  const data = makeInput(rng, [1, 2, 4, 5][i % 4], 20 + Math.floor(rng() * 200)), win = 4 + Math.floor(rng() * 120), r = LZ.tokenizeNaive(data, win, 3); let pos = 0;
  T.check(same(LZ.detokenize(r.tok, r.n), data), `naive tokens reproduce the input (window ${win})`);
  for (let k = 0; k < r.n; k++) {
    const t = r.tok[k]; let best = 0;
    for (let j = Math.max(0, pos - win); j < pos; j++) { let l = 0; while (l < 258 && pos + l < data.length && data[j + l] === data[pos + l]) l++; if (l > best) best = l; }
    if (LZ.isMatch(t)) { const l = LZ.tokLen(t), d = LZ.tokDist(t); T.check(l === best && d <= win, `match is the longest available (len ${l}, best ${best}, dist ${d}, window ${win})`); pos += l; }
    else { T.check(best < 3, `literal only when no match of 3 exists (best ${best})`); pos++; }
    checks++;
  }
}
console.log(`  teaching matcher: ${checks} tokens each equal to the longest match found by exhaustive search within the window`);
T.done();
