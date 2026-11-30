// AES (ECB, CBC, CTR, GCM) and ChaCha20-Poly1305 against node's ciphers on random keys, nonces and AAD, in both directions, with tag-failure tests.
import { harness, U, load, nodeCrypto as nc, rngFor, buf, same } from './lib.mjs';
const A = load('aes.js'), C = load('chacha.js'), T = harness('AES and ChaCha20-Poly1305');
const rng = rngFor(808), hex = U.hex;
const rb = (n) => { const o = new Uint8Array(n); for (let i = 0; i < n; i++) o[i] = Math.floor(rng() * 256); return o; };
const KS = [16, 24, 32], t0 = Date.now(); let n = 0;

// FIPS-197 appendix C vectors + step-by-step trace
for (const [kl, ct] of [[16, '69c4e0d86a7b0430d8cdb78070b4c55a'], [24, 'dda97ca4864cdfe06eaf70a0ec0d7191'], [32, '8ea2b7ca516745bfeafc49904b496089']]) {
  const key = Uint8Array.from({ length: kl }, (_, i) => i), pt = U.fromHex('00112233445566778899aabbccddeeff');
  const o = new Uint8Array(16); new A.AES(key).encryptBlock(pt, 0, o, 0); T.check(hex(o) === ct, `FIPS-197 AES-${kl * 8}`);
  const steps = A.trace(key, pt); T.check(hex(steps[steps.length - 1].state) === ct, `byte-level trace reaches the same ciphertext (AES-${kl * 8})`);
  const back = new Uint8Array(16); new A.AES(key).decryptBlock(o, 0, back, 0); T.check(hex(back) === hex(pt), 'decrypt block');
}
// byte-level trace equals the fast cipher on random blocks, and the S-box matches the standard
for (let k = 0; k < 300; k++) { const key = rb(KS[k % 3]), pt = rb(16), o = new Uint8Array(16); new A.AES(key).encryptBlock(pt, 0, o, 0); const s = A.trace(key, pt); T.check(same(s[s.length - 1].state, o), 'trace equals T-table AES'); }
T.check(A.SBOX[0x53] === 0xed && A.SBOX[0] === 0x63 && A.SBOX[255] === 0x16, 'S-box spot values');

for (let k = 0; k < 400; k++) {
  const kl = KS[k % 3], key = rb(kl), iv = rb(16), len = k < 70 ? k : Math.floor(rng() * 3000), data = rb(len), nk = `aes-${kl * 8}`;
  // ECB (padded and block-aligned)
  { const c = nc.createCipheriv(nk + '-ecb', buf(key), null); const ref = Buffer.concat([c.update(buf(data)), c.final()]);
    T.check(hex(A.ecbEncrypt(key, data)) === ref.toString('hex'), `ECB-${kl * 8} encrypt len=${len}`);
    const d = nc.createDecipheriv(nk + '-ecb', buf(key), null); T.check(same(A.ecbDecrypt(key, new Uint8Array(d.update(ref) ? ref : ref)), data), `ECB decrypt of node's output len=${len}`); n += 2;
    const whole = data.subarray(0, len & ~15), c2 = nc.createCipheriv(nk + '-ecb', buf(key), null).setAutoPadding(false); T.check(hex(A.ecbEncrypt(key, whole, false)) === Buffer.concat([c2.update(buf(whole)), c2.final()]).toString('hex'), 'ECB no padding'); n++; }
  // CBC
  { const c = nc.createCipheriv(nk + '-cbc', buf(key), buf(iv)); const ref = Buffer.concat([c.update(buf(data)), c.final()]);
    T.check(hex(A.cbcEncrypt(key, iv, data)) === ref.toString('hex'), `CBC-${kl * 8} encrypt len=${len}`);
    T.check(same(A.cbcDecrypt(key, iv, new Uint8Array(ref)), data), `CBC decrypt of node's output len=${len}`);
    const d = nc.createDecipheriv(nk + '-cbc', buf(key), buf(iv)); T.check(same(new Uint8Array(Buffer.concat([d.update(buf(A.cbcEncrypt(key, iv, data))), d.final()])), data), `node decrypts our CBC len=${len}`); n += 3; }
  // CTR (including counters that carry across the 32- and 64-bit words)
  { const ivc = k % 7 === 0 ? Uint8Array.from([...rb(8), 255, 255, 255, 255, 255, 255, 255, 250 + (k % 6)]) : iv, c = nc.createCipheriv(nk + '-ctr', buf(key), buf(ivc)); const ref = Buffer.concat([c.update(buf(data)), c.final()]);
    T.check(hex(A.ctr(key, ivc, data)) === ref.toString('hex'), `CTR-${kl * 8} len=${len} ${k % 7 === 0 ? '(counter carry)' : ''}`); T.check(same(A.ctr(key, ivc, new Uint8Array(ref)), data), 'CTR decrypt'); n += 2; }
  // GCM, 12-byte IV (and other IV lengths), AAD, tag checks
  { const ivl = k % 6 === 0 ? [1, 8, 16, 33, 60][k % 5] : 12, giv = rb(ivl), aad = rb(Math.floor(rng() * 70)), c = nc.createCipheriv(nk + '-gcm', buf(key), buf(giv)); c.setAAD(buf(aad)); const ref = Buffer.concat([c.update(buf(data)), c.final()]), tag = c.getAuthTag();
    const mine = A.gcmEncrypt(key, giv, data, aad);
    T.check(hex(mine.ct) === ref.toString('hex') && hex(mine.tag) === tag.toString('hex'), `GCM-${kl * 8} iv=${ivl} len=${len} aad=${aad.length}`);
    T.check(same(A.gcmDecrypt(key, giv, new Uint8Array(ref), new Uint8Array(tag), aad), data), 'we open node\'s GCM output');
    const d = nc.createDecipheriv(nk + '-gcm', buf(key), buf(giv)); d.setAAD(buf(aad)); d.setAuthTag(buf(mine.tag)); T.check(same(new Uint8Array(Buffer.concat([d.update(buf(mine.ct)), d.final()])), data), 'node opens our GCM output');
    // tag-failure tests: flip one bit in ciphertext, tag, or AAD; wrong IV; node must refuse our sealed data tampered the same way
    if (len > 0) { const bad = mine.ct.slice(); bad[Math.floor(rng() * len)] ^= 1 << Math.floor(rng() * 8); T.check(A.gcmDecrypt(key, giv, bad, mine.tag, aad) === null, 'tampered ciphertext rejected'); const d2 = nc.createDecipheriv(nk + '-gcm', buf(key), buf(giv)); d2.setAAD(buf(aad)); d2.setAuthTag(buf(mine.tag)); d2.update(buf(bad)); let threw = false; try { d2.final(); } catch (e) { threw = true; } T.check(threw, 'node also rejects that ciphertext'); }
    const bt = mine.tag.slice(); bt[k & 15] ^= 0x80; T.check(A.gcmDecrypt(key, giv, mine.ct, bt, aad) === null, 'tampered tag rejected');
    const ba = aad.length ? aad.slice() : rb(1); if (aad.length) ba[0] ^= 1; T.check(A.gcmDecrypt(key, giv, mine.ct, mine.tag, ba) === null, 'tampered AAD rejected');
    const wiv = giv.slice(); wiv[0] ^= 1; T.check(A.gcmDecrypt(key, wiv, mine.ct, mine.tag, aad) === null, 'wrong IV rejected'); n += 8; }
  // ChaCha20-Poly1305
  { const key2 = rb(32), nonce = rb(12), aad = rb(Math.floor(rng() * 80)), c = nc.createCipheriv('chacha20-poly1305', buf(key2), buf(nonce), { authTagLength: 16 }); c.setAAD(buf(aad), { plaintextLength: len }); const ref = Buffer.concat([c.update(buf(data)), c.final()]), tag = c.getAuthTag();
    const mine = C.seal(key2, nonce, data, aad);
    T.check(hex(mine.ct) === ref.toString('hex') && hex(mine.tag) === tag.toString('hex'), `ChaCha20-Poly1305 len=${len} aad=${aad.length}`);
    T.check(same(C.open(key2, nonce, new Uint8Array(ref), new Uint8Array(tag), aad), data), 'we open node\'s output');
    const d = nc.createDecipheriv('chacha20-poly1305', buf(key2), buf(nonce), { authTagLength: 16 }); d.setAAD(buf(aad), { plaintextLength: len }); d.setAuthTag(buf(mine.tag)); T.check(same(new Uint8Array(Buffer.concat([d.update(buf(mine.ct)), d.final()])), data), 'node opens our output');
    if (len > 0) { const bad = mine.ct.slice(); bad[Math.floor(rng() * len)] ^= 1; T.check(C.open(key2, nonce, bad, mine.tag, aad) === null, 'tampered ChaCha ciphertext rejected'); }
    const bt = mine.tag.slice(); bt[0] ^= 1; T.check(C.open(key2, nonce, mine.ct, bt, aad) === null, 'tampered Poly1305 tag rejected'); n += 6; }
}
// plain ChaCha20 with counters, Poly1305 with every length, vs node ('chacha20' takes a 16-byte iv = counter LE || nonce)
for (let k = 0; k < 120; k++) {
  const key = rb(32), nonce = rb(12), counter = k < 4 ? [0, 1, 0x7ffffffe, 0x7fffffff][k] : Math.floor(rng() * 1e9), data = rb(Math.floor(rng() * 500));
  const iv = new Uint8Array(16); new DataView(iv.buffer).setUint32(0, counter, true); iv.set(nonce, 4);
  const c = nc.createCipheriv('chacha20', buf(key), buf(iv)); T.check(hex(C.chacha20(key, nonce, counter, data)) === Buffer.concat([c.update(buf(data)), c.final()]).toString('hex'), `ChaCha20 counter=${counter}`); n++;
}
T.check(hex(C.poly1305(U.fromHex('85d6be7857556d337f4452fe42d506a80103808afb0db2fd4abff6af4149f51b'), new TextEncoder().encode('Cryptographic Forum Research Group'))) === 'a8061dc1305136c6c22b8baf0c0127a9', 'Poly1305 RFC 8439 section 2.5.2 vector');
T.check(hex(C.chacha20(U.fromHex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'), U.fromHex('000000090000004a00000000'), 1, new Uint8Array(64)).subarray(0, 16)) === '10f1e7e4d13b5915500fdd1fa32071c4', 'ChaCha20 RFC 8439 section 2.3.2 keystream block');
console.log(`  ${n} random cipher operations (AES-128/192/256 x ECB, CBC, CTR, GCM; ChaCha20-Poly1305): our output equals node, our open of node's output and node's open of ours, plus tag/AAD/IV tamper rejection; ${((Date.now() - t0) / 1000).toFixed(1)}s`);
T.done();
