// The Bit explorer's data model: sample streams built the way the UI builds them are annotated with every bit attributed exactly once,
// output ranges tile the decoded bytes (so hover linking has no holes), partial/corrupt streams still annotate, and the mock data is deterministic.
import { harness, U, D, I, load, makeInput, rngFor, same, buf, zlib } from './lib.mjs';
const S = load('samples.js'), AES = load('aes.js'), T = harness('bit explorer model');
const samples = {
  fixed: [U.utf8('abracadabra abracadabra'), { force: 'fixed' }], dynamic: [S.prose(11, 600), { level: 6, force: 'dynamic' }], stored: [U.utf8('Stored blocks keep the raw bytes: nothing is compressed, only framed.'), { level: 0 }],
  mixed: [S.prose(12, 520), { level: 6, segment: 45, noMerge: true, force: ['stored', 'fixed', 'dynamic', 'fixed', 'dynamic'] }], yours: [U.utf8('hello, hello, hello world! hello, hello, hello world!'), { level: 6 }],
};
const KNOWN = new Set(Object.keys(I.KIND_GROUP));
let streams = 0;
for (const [name, [data, opts]] of Object.entries(samples)) for (const cont of ['raw', 'zlib', 'gzip']) {
  const s = cont === 'raw' ? D.deflateRaw(data, opts) : cont === 'zlib' ? D.zlibCompress(data, opts) : D.gzipCompress(data, opts); streams++;
  const a = I.annotate(s, { format: cont });
  T.check(!a.error && same(a.data, data), `${name}/${cont}: decodes to the input`, a.error && a.error.message);
  let p = 0, gap = null; for (const e of a.events) { if (e.s !== p || e.e <= e.s) { gap = `gap at bit ${p}: ${e.k} ${e.s}-${e.e}`; break; } p = e.e; }
  T.check(!gap && p === s.length * 8 && a.totalBits === s.length * 8, `${name}/${cont}: ${a.events.length} fields tile all ${s.length * 8} bits exactly once`, gap);
  T.check(a.events.every((e) => KNOWN.has(e.k) && I.describe(e).length > 3), `${name}/${cont}: every field has a known kind and a description`);
  // output ranges of the data-producing events tile [0, output length) in order
  let o = 0, okOut = true; for (const e of a.events) if (e.o0 !== undefined && e.k !== 'eob' && e.k !== 'lenx' && e.k !== 'dist' && e.k !== 'distx') { if (e.o0 !== o) { okOut = false; break; } o = e.o1; }
  T.check(okOut && o === data.length, `${name}/${cont}: literal, match and stored events cover every output byte once`, `ended at ${o} of ${data.length}`);
  const types = a.blocks.map((b) => b.type);
  if (name === 'fixed') T.check(types.length === 1 && types[0] === 1, 'fixed sample is one fixed block');
  if (name === 'dynamic') T.check(types.length === 1 && types[0] === 2, 'dynamic sample is one dynamic block');
  if (name === 'stored') T.check(types.length === 1 && types[0] === 0, 'stored sample is one stored block');
  if (name === 'mixed') T.check(types.includes(0) && types.includes(1) && types.includes(2) && types.length >= 5, 'mixed sample really mixes all three block types', types.join());
  T.check(a.blocks.every((b) => b.e > b.s) && a.blocks[a.blocks.length - 1].final, `${name}/${cont}: blocks have extents and the last one is BFINAL`);
}
console.log(`  ${streams} sample streams (5 samples x raw/zlib/gzip): bit coverage, output coverage and block structure verified`);

// every match's length and distance events point at bytes identical to what it produced
{ const data = U.utf8('abracadabra abracadabra abracadabra'), a = I.annotate(D.deflateRaw(data, { force: 'fixed' }), { format: 'raw' }); let m = 0, bad = 0;
  for (let i = 0; i < a.events.length; i++) { const e = a.events[i]; if (e.k !== 'len') continue; const d = a.events.slice(i + 1, i + 4).find((x) => x.k === 'dist'); m++; for (let k = 0; k < e.v; k++) if (data[e.o0 + k] !== data[e.o0 + k - d.v]) bad++; if (d.o0 !== e.o0 || d.o1 !== e.o1 || e.o1 - e.o0 !== e.v) bad++; }
  T.check(m >= 2 && bad === 0, 'match fields: length and distance agree with the bytes they copy', m + ' matches, ' + bad + ' mismatches'); }
// containers produce their own header and trailer fields
{ const a = I.annotate(D.gzipCompress(U.utf8('x'.repeat(50)), {}), { format: 'gzip' }); const names = a.events.filter((e) => e.k === 'hdr' || e.k === 'tail').map((e) => e.name);
  T.check(['ID1 ID2', 'CM', 'FLG', 'MTIME', 'XFL', 'OS', 'CRC32', 'ISIZE'].every((n) => names.includes(n)), 'gzip header and trailer fields are annotated', names.join()); }
// truncated and corrupt streams still annotate without throwing, and report where they stopped
{ const s = zlib.deflateSync(buf(makeInput(rngFor(2), 1, 3000))); for (const cut of [1, 2, 5, 50, s.length >> 1, s.length - 5]) { const a = I.annotate(new Uint8Array(s.subarray(0, cut)), { format: 'zlib' }); T.check(a.error && a.events.length >= 0 && a.events.every((e, i, arr) => i === 0 || e.s === arr[i - 1].e), `truncated at ${cut} bytes: error reported, fields so far are contiguous`, a.error && a.error.message); } }

// mock data: deterministic, and the penguin has the large flat areas the ECB demonstration relies on
T.check(same(S.prose(7, 5000), S.prose(7, 5000)) && !same(S.prose(7, 5000), S.prose(8, 5000)), 'prose is seeded and deterministic');
T.check(same(S.json(3, 3000), S.json(3, 3000)) && same(S.noise(9, 999), S.noise(9, 999)), 'json and noise are seeded');
{ const N = 96, img = S.penguin(N), key = new Uint8Array(16).map((_, i) => i * 17 + 3), iv = new Uint8Array(16).fill(9);
  const distinct = (b) => { const set = new Set(); for (let i = 0; i < b.length; i += 16) set.add(Buffer.from(b.subarray(i, i + 16)).toString('hex')); return set.size; }, total = img.length / 16;
  const ecb = AES.ecbEncrypt(key, img, false), cbc = AES.cbcEncrypt(key, iv, img, false), ctr = AES.ctr(key, iv, img), gcm = AES.gcmEncrypt(key, iv.subarray(0, 12), img, new Uint8Array(0)).ct;
  T.check(distinct(img) < total / 20, 'the penguin bitmap has few distinct 16-byte blocks', distinct(img) + ' of ' + total);
  T.check(distinct(ecb) === distinct(img), 'ECB keeps exactly as many distinct blocks as the plaintext (the penguin shows through)');
  T.check(distinct(cbc) === total && distinct(ctr) === total && distinct(gcm) === total, 'CBC, CTR and GCM leave no repeated blocks');
  const dz = (b) => D.zlibCompress(b, { level: 6 }).length; T.check(dz(ecb) < dz(cbc) / 5 && dz(img) < dz(ecb), 'ECB output still compresses; CBC output does not', `${dz(img)} < ${dz(ecb)} < ${dz(cbc)}`);
  console.log(`  penguin ${N}x${N}: ${total} blocks, ${distinct(img)} distinct; ECB ${distinct(ecb)}, CBC ${distinct(cbc)}; DEFLATE sizes plain ${dz(img)}, ECB ${dz(ecb)}, CBC ${dz(cbc)} bytes`); }
T.done();
