// Throughput report (not a pass/fail test, so the smoke runner skips it):   node entropy/tests/bench.mjs
// Everything runs in Node on generated text; node's own zlib and crypto are listed next to ours for scale.
import { U, D, I, CK, zlib, nodeCrypto as nc, load, buf } from './lib.mjs';
const S = load('samples.js'), Hs = load('hash.js'), AES = load('aes.js'), CC = load('chacha.js'), CV = load('curves.js'), A = load('arith.js'), B = load('bwt.js'), Z = load('lzcodecs.js');
const data = S.prose(1, 4 << 20), small = data.subarray(0, 1 << 18), key = U.randomBytes(32), key16 = key.subarray(0, 16), iv = U.randomBytes(16), iv12 = iv.subarray(0, 12), none = new Uint8Array(0);
const now = () => Number(process.hrtime.bigint()) / 1e6;
function rate(fn, bytes, minMs = 400) { fn(); let n = 1, t; for (;;) { const a = now(); for (let k = 0; k < n; k++) fn(); t = now() - a; if (t >= minMs || n > 4096) break; n = Math.max(n * 2, Math.ceil(n * minMs * 1.2 / Math.max(t, 0.05))); } return bytes * n / (t / 1000) / 1e6; }
const rows = []; const add = (group, name, v, ref) => { rows.push([group, name, v, ref]); console.log(`${group.padEnd(12)}${name.padEnd(34)}${v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2).padStart(9)} MB/s${ref ? `   (node: ${ref.toFixed(ref >= 100 ? 0 : 1)} MB/s)` : ''}`); };
const nodeRate = (fn, bytes) => rate(fn, bytes, 300);
console.log(`input: ${(data.length / 1e6).toFixed(1)} MB generated prose (${(small.length / 1024) | 0} KiB for the slow codecs); Node ${process.version}\n`);
add('checksum', 'CRC-32', rate(() => CK.crc32(data), data.length), nodeRate(() => zlib.crc32(buf(data)), data.length));
add('checksum', 'Adler-32', rate(() => CK.adler32(data), data.length));
for (const [n, nn] of [['md5', 'md5'], ['sha1', 'sha1'], ['sha256', 'sha256'], ['sha512', 'sha512'], ['sha3-256', 'sha3-256'], ['blake2b512', 'blake2b512']]) add('hash', n.toUpperCase(), rate(() => Hs.hash(n, data), data.length), nodeRate(() => nc.createHash(nn).update(buf(data)).digest(), data.length));
add('mac', 'HMAC-SHA256 (4 MB)', rate(() => Hs.hmac('sha256', key, data), data.length));
add('cipher', 'AES-128-ECB', rate(() => AES.ecbEncrypt(key16, data, false), data.length), nodeRate(() => { const c = nc.createCipheriv('aes-128-ecb', buf(key16), null); c.setAutoPadding(false); c.update(buf(data)); c.final(); }, data.length));
add('cipher', 'AES-256-CBC', rate(() => AES.cbcEncrypt(key, iv, data, false), data.length), nodeRate(() => { const c = nc.createCipheriv('aes-256-cbc', buf(key), buf(iv)); c.update(buf(data)); c.final(); }, data.length));
add('cipher', 'AES-256-CTR', rate(() => AES.ctr(key, iv, data), data.length), nodeRate(() => { const c = nc.createCipheriv('aes-256-ctr', buf(key), buf(iv)); c.update(buf(data)); c.final(); }, data.length));
add('cipher', 'AES-256-GCM', rate(() => AES.gcmEncrypt(key, iv12, data, none), data.length), nodeRate(() => { const c = nc.createCipheriv('aes-256-gcm', buf(key), buf(iv12)); c.update(buf(data)); c.final(); c.getAuthTag(); }, data.length));
add('cipher', 'ChaCha20-Poly1305', rate(() => CC.seal(key, iv12, data, none), data.length), nodeRate(() => { const c = nc.createCipheriv('chacha20-poly1305', buf(key), buf(iv12), { authTagLength: 16 }); c.setAAD(buf(none), { plaintextLength: data.length }); c.update(buf(data)); c.final(); c.getAuthTag(); }, data.length));
for (const lv of [1, 6, 9]) add('deflate', `compress level ${lv}`, rate(() => D.zlibCompress(data, { level: lv }), data.length, 600), nodeRate(() => zlib.deflateSync(buf(data), { level: lv }), data.length));
const z6 = D.zlibCompress(data, { level: 6 }); add('deflate', 'inflate (level 6 stream)', rate(() => I.inflateZlib(z6), data.length), nodeRate(() => zlib.inflateSync(buf(z6)), data.length));
add('deflate', 'inflate, streamed in 1 KiB chunks', rate(() => { const f = new I.Inflater({ format: 'zlib' }); for (let p = 0; p < z6.length; p += 1024) f.write(z6.subarray(p, p + 1024)); f.end(); }, data.length));
for (const [name, comp, dec, d] of [['LZ4-style', Z.lz4Compress, Z.lz4Decompress, data], ['LZW', Z.lzwCompress, Z.lzwDecompress, data], ['rANS order-0', A.ransCompress, A.ransDecompress, data], ['Arithmetic order-0', A.compressO0, A.decompressO0, small], ['Arithmetic order-2 mixing', A.compressO2, A.decompressO2, small], ['BWT pipeline', B.compress, B.decompress, small]]) {
  const s = comp(d); add('codec', name + ' compress', rate(() => comp(d), d.length, 500)); add('codec', name + ' decompress', rate(() => dec(s), d.length, 500));
}
const ops = (fn, ms = 1200) => { fn(); let n = 0; const a = now(); while (now() - a < ms) { fn(); n++; } return n / ((now() - a) / 1000); };
const kp = CV.ed25519Keypair(), msg = U.utf8('bench'), sig = CV.ed25519Sign(kp.seed, msg), xn = nc.generateKeyPairSync('x25519');
console.log(`\nX25519 scalar mult          ${ops(() => CV.x25519(key, key)).toFixed(0).padStart(7)} ops/s`);
console.log(`Ed25519 sign                ${ops(() => CV.ed25519Sign(kp.seed, msg)).toFixed(0).padStart(7)} ops/s`);
console.log(`Ed25519 verify              ${ops(() => CV.ed25519Verify(kp.pub, msg, sig)).toFixed(0).padStart(7)} ops/s`);
console.log(`(node crypto.sign Ed25519   ${ops(() => nc.sign(null, buf(msg), nc.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), buf(kp.seed)]), format: 'der', type: 'pkcs8' }))).toFixed(0).padStart(7)} ops/s, includes key parsing)`);
