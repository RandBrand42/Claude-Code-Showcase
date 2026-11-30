// (7) Tokenizer: byte-level BPE encode/decode round-trips on 5,000 random strings (unicode, emoji, combining marks, control characters,
//     the empty string), merges are deterministic, the requested vocabulary size is honoured; plus the character tokenizer and its <unk>.
import { harness, R, Tok, Corpus } from './lib.mjs';
const { check, done, info } = harness('bpe');
const rng = R.mulberry32(31337), ri = (n) => Math.floor(rng() * n);

// ---- random strings from several scripts (valid code points only: UTF-8 cannot represent a lone surrogate)
const RANGES = [[0x20, 0x7e], [0x20, 0x7e], [0x20, 0x7e], [0xa1, 0x17f], [0x370, 0x3ff], [0x400, 0x4ff], [0x5d0, 0x5ea], [0x4e00, 0x4e80], [0x3040, 0x309f], [0x300, 0x36f], [0x1f300, 0x1f3ff], [0x1f600, 0x1f64f], [0x0, 0x1f], [0x2028, 0x2029], [0x200b, 0x200f], [0xe000, 0xe0ff], [0x10000, 0x1007f]];
const WHITE = [' ', ' ', ' ', '\n', '\t', '\r\n', '  ', ' ', '　'];
function randString() {
  const len = rng() < 0.05 ? 0 : 1 + ri(60), parts = [];
  for (let i = 0; i < len; i++) {
    if (rng() < 0.18) parts.push(WHITE[ri(WHITE.length)]);
    else if (rng() < 0.3) parts.push(String(ri(1000)));
    else { const [a, b] = RANGES[ri(RANGES.length)]; const cp = a + ri(b - a + 1); parts.push(String.fromCodePoint(cp)); }
  }
  return parts.join('');
}
const train = Corpus.build('gazette', { seed: 1, chars: 30000 }).train + Corpus.build('recipes', { seed: 1, chars: 8000 }).train + '日本語のテキスト 😀 café naïve Ελληνικά\n'.repeat(20);

const tok = Tok.BPETokenizer.train(train, 420, { byteFallback: true });
let bad = 0, firstBad = null, n = 0;
for (let i = 0; i < 5000; i++) {
  const s = i === 0 ? '' : randString(); n++;
  const ids = tok.encode(s), back = tok.decode(ids);
  let inRange = true; for (const id of ids) if (id < 0 || id >= tok.vocabSize) inRange = false;
  if (back !== s || !inRange) { bad++; if (!firstBad) firstBad = JSON.stringify(s) + ' -> ' + JSON.stringify(back); }
}
check(bad === 0, `decode(encode(s)) === s for ${n} random strings, including the empty string (failures: ${bad})`, firstBad);
check(tok.encode('').length === 0 && tok.decode(new Int32Array(0)) === '', 'the empty string encodes to no tokens and decodes back to the empty string');
// long and structured strings
for (const s of ['\u0000\u0001\u007f', 'a'.repeat(5000), '\n\n\n   \t\t', '🙂🙃😀'.repeat(100), 'é'.repeat(50), '\u{10FFFF}\u{FFFD}', train.slice(0, 20000)]) {
  check(tok.decode(tok.encode(s)) === s, `round trip of a structured string (${JSON.stringify(s.slice(0, 18))}..., ${s.length} chars)`);
}

// ---- vocabulary size honoured, merges deterministic
check(tok.vocabSize === 420, `vocabulary size honoured: requested 420, got ${tok.vocabSize}`);
for (const target of [260, 300, 512, 800]) { const t = Tok.BPETokenizer.train(train, target, { byteFallback: true }); check(t.vocabSize === target, `requested ${target} tokens, got ${t.vocabSize} (256 bytes + ${t.merges.length} merges)`); }
{
  const a = Tok.BPETokenizer.train(train, 420, { byteFallback: true }), b = Tok.BPETokenizer.train(train, 420, { byteFallback: true });
  check(JSON.stringify(a.toJSON()) === JSON.stringify(b.toJSON()), 'training twice on the same text gives identical merges');
  const c = Tok.fromJSON(JSON.parse(JSON.stringify(a.toJSON()))), s = train.slice(1000, 3000);
  check(JSON.stringify(Array.from(c.encode(s))) === JSON.stringify(Array.from(a.encode(s))), 'a tokenizer restored from JSON encodes identically');
  const tiny = Tok.BPETokenizer.train('aaab', 300, { byteFallback: true }); check(tiny.vocabSize < 300 && tiny.vocabSize >= 256, `a text too small to supply enough frequent pairs stops early (vocab ${tiny.vocabSize} < 300)`);
  // merges are real: every merged token's bytes are the concatenation of its parts, ids are unique
  const seen = new Set(); let okBytes = true; for (let i = 256; i < a.vocabSize; i++) { const [x, y] = a.merges[i - 256], bb = a.bytes[i]; if (bb.length !== a.bytes[x].length + a.bytes[y].length) okBytes = false; seen.add(Buffer.from(bb).toString('hex')); }
  check(okBytes && seen.size === a.vocabSize - 256, 'every merged token is the concatenation of its two parts, and no two merges produce the same string');
  // frequent words compress
  const sample = Corpus.build('gazette', { seed: 1, chars: 4000 }).train, ids = a.encode(sample);
  check(ids.length < sample.length * 0.5, `BPE compresses the gazette: ${sample.length} bytes -> ${ids.length} tokens (${(ids.length / sample.length).toFixed(2)} tokens per character)`);
  info(`BPE 420: ${sample.length} characters of gazette -> ${ids.length} tokens`);
}

// ---- compact alphabet (no byte fallback): only the bytes in the text, plus <unk>
{
  const t = Tok.BPETokenizer.train(train.slice(0, 20000), 100, { byteFallback: false });
  check(t.vocabSize === 100 && t.unk, `compact mode honours the vocabulary size (${t.vocabSize}) and reserves <unk> as id 0`);
  const ids = t.encode('The € market'), back = t.decode(ids);
  check(ids.includes(0) && back.includes('�') && back.startsWith('The ') && back.endsWith(' market'), 'a character outside the alphabet becomes <unk> and decodes to the replacement character');
  check(t.decode(t.encode('The council voted.')) === 'The council voted.', 'text inside the alphabet round-trips in compact mode');
}
// ---- character tokenizer
{
  const t = Tok.CharTokenizer.train('abcab cab\n'), s = 'cab abc\n';
  check(t.decode(t.encode(s)) === s && t.vocabSize === 1 + 5, `character tokenizer round-trips and has ${t.vocabSize} ids (<unk> + 5 characters)`);
  check(t.encode('z')[0] === 0 && t.decode(t.encode('z')) === '�', 'unknown characters map to id 0');
  const u = Tok.CharTokenizer.train('日本語😀'), s2 = '日本😀語'; check(u.decode(u.encode(s2)) === s2 && u.encode('😀').length === 1, 'astral characters are single tokens (code points, not UTF-16 halves)');
}
// token texts are what the UI shows
check(tok.tokenText(65) === 'A' && tok.tokenText(tok.vocabSize - 1).length > 0, 'tokenText returns the bytes of a token as text');
done();
