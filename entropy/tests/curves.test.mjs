// X25519 and Ed25519: RFC 7748 / RFC 8032 published vectors, node interoperability in both directions, and tamper / malleability / low-order rejection.
import { harness, U, load, nodeCrypto as nc, rngFor, buf } from './lib.mjs';
const Cv = load('curves.js'), T = harness('X25519 and Ed25519');
const rng = rngFor(25519), hex = U.hex, fh = U.fromHex;
const rb = (n) => { const o = new Uint8Array(n); for (let i = 0; i < n; i++) o[i] = Math.floor(rng() * 256); return o; };
const X_PRIV = fh('302e020100300506032b656e04220420'), X_PUB = fh('302a300506032b656e032100'), E_PRIV = fh('302e020100300506032b657004220420'), E_PUB = fh('302a300506032b6570032100');
const nodeX = (priv) => nc.createPrivateKey({ key: Buffer.from(U.concat(X_PRIV, priv)), format: 'der', type: 'pkcs8' });
const nodeXPub = (pub) => nc.createPublicKey({ key: Buffer.from(U.concat(X_PUB, pub)), format: 'der', type: 'spki' });
const nodeE = (seed) => nc.createPrivateKey({ key: Buffer.from(U.concat(E_PRIV, seed)), format: 'der', type: 'pkcs8' });
const nodeEPub = (pub) => nc.createPublicKey({ key: Buffer.from(U.concat(E_PUB, pub)), format: 'der', type: 'spki' });
const t0 = Date.now();

// ---- RFC 7748 section 5.2 and 6.1
T.check(hex(Cv.x25519(fh('a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4'), fh('e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c'))) === 'c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552', 'RFC 7748 5.2 vector 1');
T.check(hex(Cv.x25519(fh('4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d'), fh('e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493'))) === '95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957', 'RFC 7748 5.2 vector 2');
{
  const a = fh('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a'), b = fh('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
  T.check(hex(Cv.x25519Public(a)) === '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a', 'RFC 7748 6.1 Alice public key');
  T.check(hex(Cv.x25519Public(b)) === 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f', 'RFC 7748 6.1 Bob public key');
  const s1 = Cv.x25519(a, Cv.x25519Public(b)), s2 = Cv.x25519(b, Cv.x25519Public(a));
  T.check(hex(s1) === '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742' && hex(s1) === hex(s2), 'RFC 7748 6.1 shared secret, both sides');
  // iterated vector (1 iteration, then 1,000 iterations)
  let k = new Uint8Array(32); k[0] = 9; let u = Uint8Array.from(k);
  for (let i = 1; i <= 1000; i++) { const o = Cv.x25519(k, u); u = k; k = o; if (i === 1) T.check(hex(k) === '422c8e7a6227d7bca1350b3e2bb7279f7897b87bb6854b783c60e80311ae3079', 'RFC 7748 iterated, 1 iteration'); }
  T.check(hex(k) === '684cf59ba83309552800ef566f2f4d3c1c3887c49360e3875f2eb94d99532c51', 'RFC 7748 iterated, 1,000 iterations');
}
// ---- vs node, 300 random pairs, both directions
for (let i = 0; i < 300; i++) {
  const a = rb(32), b = rb(32), pubB = Cv.x25519Public(b);
  const ref = nc.diffieHellman({ privateKey: nodeX(a), publicKey: nodeXPub(pubB) });
  T.check(hex(Cv.x25519(a, pubB)) === ref.toString('hex'), `X25519 shared secret equals node #${i}`);
  T.check(hex(Cv.x25519Public(a)) === nc.createPublicKey(nodeX(a)).export({ type: 'spki', format: 'der' }).subarray(12).toString('hex'), 'X25519 public key equals node');
}
// low-order point (u = 0) gives an all-zero secret that callers must reject
T.check(Cv.isZero(Cv.x25519(rb(32), new Uint8Array(32))), 'u = 0 yields the all-zero secret, which isZero() flags');
console.log(`  X25519: 4 RFC 7748 vectors incl. 1,000-iteration chain, 600 random comparisons with node; ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// ---- RFC 8032 section 7.1
const V = [
  ['9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', '', 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b'],
  ['4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb', '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c', '72', '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00'],
  ['c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7', '', 'af82', '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a'],
];
V.forEach(([sk, pk, msg, sig], i) => {
  const seed = fh(sk), m = fh(msg), pub = Cv.ed25519Public(seed);
  // node is the arbiter of the published public key: if our memory of a hex string were wrong, node would disagree with it too
  const nodePub = nc.createPublicKey(nodeE(seed)).export({ type: 'spki', format: 'der' }).subarray(12).toString('hex');
  T.check(hex(pub) === nodePub, `RFC 8032 test ${i + 1}: public key equals node's`);
  if (i < 2) T.check(hex(pub) === pk, `RFC 8032 test ${i + 1}: published public key`);
  const s = Cv.ed25519Sign(seed, m);
  T.check(hex(s) === nc.sign(null, buf(m), nodeE(seed)).toString('hex'), `RFC 8032 test ${i + 1}: signature equals node's (Ed25519 is deterministic)`);
  if (i !== 2) T.check(hex(s) === sig, `RFC 8032 test ${i + 1}: published signature`);
  T.check(Cv.ed25519Verify(pub, m, s), `RFC 8032 test ${i + 1}: verifies`);
});
T.check(hex(Cv.ed25519Sign(fh('c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7'), fh('af82'))) === '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a', 'RFC 8032 test 3 published signature');

// ---- interoperability on random keys/messages: our signatures verify in node, node's verify in ours, tampering fails in both
let ok = 0;
for (let i = 0; i < 120; i++) {
  const seed = rb(32), msg = rb(Math.floor(rng() * (i % 10 === 0 ? 3000 : 200))), pub = Cv.ed25519Public(seed), sig = Cv.ed25519Sign(seed, msg), nsig = nc.sign(null, buf(msg), nodeE(seed));
  T.check(nc.verify(null, buf(msg), nodeEPub(pub), buf(sig)), `node verifies our signature #${i}`);
  T.check(Cv.ed25519Verify(pub, msg, new Uint8Array(nsig)), `we verify node's signature #${i}`);
  T.check(hex(sig) === nsig.toString('hex'), 'identical signature bytes');
  const bm = msg.length ? msg.slice() : rb(1); if (msg.length) bm[Math.floor(rng() * msg.length)] ^= 1 << Math.floor(rng() * 8);
  T.check(!Cv.ed25519Verify(pub, bm, sig) && !nc.verify(null, buf(bm), nodeEPub(pub), buf(sig)), 'tampered message rejected by both');
  const bs = sig.slice(); bs[Math.floor(rng() * 64)] ^= 1 << Math.floor(rng() * 8); T.check(!Cv.ed25519Verify(pub, msg, bs) && !nc.verify(null, buf(msg), nodeEPub(pub), buf(bs)), 'tampered signature rejected by both');
  const other = Cv.ed25519Public(rb(32)); T.check(!Cv.ed25519Verify(other, msg, sig), 'wrong public key rejected'); ok++;
}
// malleability: S + L must be rejected (RFC 8032 requires S < L)
{ const seed = rb(32), msg = rb(30), pub = Cv.ed25519Public(seed), sig = Cv.ed25519Sign(seed, msg); const S = U.bytesToBigLE(sig.subarray(32)) + Cv.L, bad = U.concat(sig.subarray(0, 32), U.bigToBytesLE(S, 32));
  T.check(S < (1n << 256n) && !Cv.ed25519Verify(pub, msg, bad), 'non-canonical S (S + L) rejected');
  T.check(!Cv.ed25519Verify(pub, msg, sig.subarray(0, 63)) && !Cv.ed25519Verify(pub.subarray(0, 31), msg, sig), 'wrong lengths rejected'); }
console.log(`  Ed25519: RFC 8032 tests 1-3, ${ok} random keys: signatures byte-identical to node's, verified both ways, tampered message/signature/key and non-canonical S rejected; total ${((Date.now() - t0) / 1000).toFixed(1)}s`);
T.done();
