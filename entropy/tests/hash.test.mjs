// Hash functions, HMAC, HKDF, PBKDF2 against node's crypto (the oracle) plus published vectors.
import { harness, U, load, nodeCrypto as nc, rngFor, buf } from './lib.mjs';
const Hs = load('hash.js'), T = harness('hashes, HMAC, HKDF, PBKDF2');
const rng = rngFor(555), hex = U.hex;
const nodeName = { md5: 'md5', sha1: 'sha1', sha224: 'sha224', sha256: 'sha256', sha384: 'sha384', sha512: 'sha512', 'sha3-224': 'sha3-224', 'sha3-256': 'sha3-256', 'sha3-384': 'sha3-384', 'sha3-512': 'sha3-512', blake2b512: 'blake2b512' };
const rb = (n) => { const o = new Uint8Array(n); for (let i = 0; i < n; i++) o[i] = Math.floor(rng() * 256); return o; };
const ref = (a, m) => nc.createHash(nodeName[a]).update(buf(m)).digest('hex');
const t0 = Date.now(); let msgs = 0;
for (const alg of Object.keys(nodeName)) {
  // explicit block-boundary lengths 0..300 (covers padding for 64-, 72-, 104-, 128-, 136-, 144-byte rates)
  for (let n = 0; n <= 300; n++) { const m = rb(n); T.check(hex(Hs.hash(alg, m)) === ref(alg, m), `${alg} length ${n}`); msgs++; }
  // 2,000 random messages of random length
  for (let k = 0; k < 2000; k++) { const m = rb(Math.floor(rng() * (k % 40 === 0 ? 20000 : 600))); T.check(hex(Hs.hash(alg, m)) === ref(alg, m), `${alg} random #${k} length ${m.length}`); msgs++; }
  // incremental updates in random pieces equal one-shot; digest() leaves the object usable
  for (let k = 0; k < 40; k++) {
    const m = rb(Math.floor(rng() * 2000)), h = Hs.create(alg); let p = 0; while (p < m.length) { const c = 1 + Math.floor(rng() * 200); h.update(m.subarray(p, p + c)); p += c; }
    const d1 = hex(h.digest()), d2 = hex(h.digest()); T.check(d1 === ref(alg, m) && d1 === d2, `${alg} incremental ${m.length}`);
  }
}
console.log(`  ${Object.keys(nodeName).length} algorithms, ${msgs} messages (lengths 0..300 explicitly, then 2,000 random per algorithm up to 20 KB): every digest equals node crypto; ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// million 'a' (FIPS 180 / RFC 1321 vectors) and a few published short vectors
const million = new Uint8Array(1000000).fill(97);
const MIL = { md5: '7707d6ae4e027c70eea2a935c2296f21', sha1: '34aa973cd4c4daa4f61eeb2bdbad27316534016f', sha256: 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
  sha512: 'e718483d0ce769644e2e42c7bc15b4638e1f98b13b2044285632a803afa973ebde0ff244877ea60a4cb0432ce577c31beb009c5c2c49aa2e4eadb217ad8cc09b' };
for (const [a, v] of Object.entries(MIL)) T.check(hex(Hs.hash(a, million)) === v && v === ref(a, million), `million 'a' ${a}`);
{ const h = Hs.create('sha256'); for (let i = 0; i < 1000; i++) h.update(million.subarray(0, 1000)); T.check(hex(h.digest()) === MIL.sha256, "million 'a' fed as 1,000 updates of 1,000 bytes"); }
for (const a of ['sha3-256', 'sha3-512', 'blake2b512', 'sha384', 'sha224', 'sha3-224', 'sha3-384']) T.check(hex(Hs.hash(a, million)) === ref(a, million), `million 'a' ${a} equals node`);
const te = (s) => new TextEncoder().encode(s);
T.check(hex(Hs.hash('sha256', te('abc'))) === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'SHA-256("abc") FIPS vector');
T.check(hex(Hs.hash('sha3-256', te(''))) === 'a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a', 'SHA3-256("") vector');
T.check(hex(Hs.hash('keccak256', te(''))) === 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470', 'Keccak-256("") vector (the pre-standard padding)');
T.check(hex(Hs.hash('md5', te('abc'))) === '900150983cd24fb0d6963f7d28e17f72', 'MD5("abc") RFC 1321 vector');
T.check(hex(Hs.hash('blake2b512', te('abc'))) === 'ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923', 'BLAKE2b-512("abc") RFC 7693 vector');
T.check(hex(Hs.hash('blake2b256', te('abc'))) === 'bddd813c634239723171ef3fee98579b94964e3bb1cb3e427262c8c068d52319', 'BLAKE2b-256("abc") published vector (the 32-byte output variant node does not offer)');
T.check(Hs.BROKEN.md5 && Hs.BROKEN.sha1, 'MD5 and SHA-1 carry a "broken" label');

// HMAC (random keys of every size relative to the block), RFC 4231 case 1
let hm = 0;
for (const alg of ['md5', 'sha1', 'sha256', 'sha384', 'sha512', 'sha3-256', 'blake2b512']) for (let k = 0; k < 150; k++) {
  const key = rb(k < 20 ? k * 9 : Math.floor(rng() * 300)), m = rb(Math.floor(rng() * 500));
  T.check(hex(Hs.hmac(alg, key, m)) === nc.createHmac(nodeName[alg], buf(key)).update(buf(m)).digest('hex'), `HMAC-${alg} key ${key.length} msg ${m.length}`); hm++;
}
T.check(hex(Hs.hmac('sha256', new Uint8Array(20).fill(0x0b), te('Hi There'))) === 'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7', 'HMAC-SHA256 RFC 4231 test case 1');
console.log(`  ${hm} HMAC computations (key sizes from 0 to 300 bytes, across 7 hashes) equal node`);

// HKDF: random inputs vs node.hkdfSync, RFC 5869 case 1
let hk = 0;
for (const alg of ['sha1', 'sha256', 'sha512']) for (let k = 0; k < 120; k++) {
  const ikm = rb(1 + Math.floor(rng() * 64)), salt = k % 5 === 0 ? new Uint8Array(0) : rb(Math.floor(rng() * 80)), info = rb(Math.floor(rng() * 60)), len = 1 + Math.floor(rng() * 255);
  const mine = Hs.hkdf(alg, ikm, salt, info, len), theirs = new Uint8Array(nc.hkdfSync(alg, buf(ikm), buf(salt), buf(info), len));
  T.check(hex(mine) === hex(theirs), `HKDF-${alg} L=${len}`); hk++;
}
T.check(hex(Hs.hkdf('sha256', new Uint8Array(22).fill(0x0b), U.fromHex('000102030405060708090a0b0c'), U.fromHex('f0f1f2f3f4f5f6f7f8f9'), 42)) === '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865', 'HKDF RFC 5869 test case 1');
console.log(`  ${hk} HKDF derivations equal node.hkdfSync (SHA-1/256/512, empty and long salts, up to 255-byte output)`);

// PBKDF2
let pb = 0;
for (const alg of ['sha1', 'sha256', 'sha512']) for (let k = 0; k < 40; k++) {
  const pw = rb(Math.floor(rng() * 90)), salt = rb(Math.floor(rng() * 40)), it = 1 + Math.floor(rng() * (k < 5 ? 3 : 300)), len = 1 + Math.floor(rng() * 150);
  T.check(hex(Hs.pbkdf2(alg, pw, salt, it, len)) === nc.pbkdf2Sync(buf(pw), buf(salt), it, len, alg).toString('hex'), `PBKDF2-${alg} it=${it} len=${len}`); pb++;
}
T.check(hex(Hs.pbkdf2('sha1', te('password'), te('salt'), 2, 20)) === 'ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957', 'PBKDF2-HMAC-SHA1 RFC 6070 vector (2 iterations)');
console.log(`  ${pb} PBKDF2 derivations (1 to 300 iterations, output up to 150 bytes) equal node.pbkdf2Sync`);

// the visualiser's round trace must reproduce the real digest
{ const msg = te('Entropy'), blocks = Hs.sha256Pad(msg), tr = Hs.sha256Trace(blocks); T.check(hex(Uint8Array.from(tr.out.flatMap((x) => [x >>> 24, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]))) === hex(Hs.hash('sha256', msg)) && tr.rounds.length === 64, 'SHA-256 round trace ends at the real digest'); }
T.done();
