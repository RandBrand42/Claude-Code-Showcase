/* ENTROPY - curves.js : X25519 (RFC 7748) and Ed25519 (RFC 8032) over BigInt field arithmetic.
   !! EDUCATIONAL ONLY. BigInt arithmetic is NOT constant-time, the code branches on secret data and has had no side-channel review.
   !! Never protect real secrets with this. Keys and nonces come only from crypto.getRandomValues. UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'), require('./hash.js'));
  else { root.En = root.En || {}; root.En.curves = factory(root.En.util, root.En.hash); }
})(typeof self !== 'undefined' ? self : this, function (U, Hs) {
  'use strict';
  const P = (1n << 255n) - 19n, L = (1n << 252n) + 27742317777372353535851937790883648493n;
  const mod = (a) => { const r = a % P; return r >= 0n ? r : r + P; };
  function pow(b, e, m) { m = m || P; let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; }
  const inv = (a) => pow(a, P - 2n);

  // ---------------- X25519
  const A24 = 121665n;
  function clampScalar(k) { const c = Uint8Array.from(k); c[0] &= 248; c[31] &= 127; c[31] |= 64; return c; }
  /** x25519(scalar32, u32) -> 32 bytes. The Montgomery ladder of RFC 7748 section 5. */
  function x25519(scalar, uBytes) {
    if (scalar.length !== 32 || uBytes.length !== 32) throw new Error('X25519 takes 32-byte inputs');
    const k = U.bytesToBigLE(clampScalar(scalar)), ub = Uint8Array.from(uBytes); ub[31] &= 127;
    const x1 = mod(U.bytesToBigLE(ub)); let x2 = 1n, z2 = 0n, x3 = x1, z3 = 1n, swap = 0n;
    for (let t = 254; t >= 0; t--) {
      const kt = (k >> BigInt(t)) & 1n; swap ^= kt;
      if (swap) { [x2, x3] = [x3, x2]; [z2, z3] = [z3, z2]; }
      swap = kt;
      const A = mod(x2 + z2), AA = mod(A * A), B = mod(x2 - z2), BB = mod(B * B), E = mod(AA - BB), C = mod(x3 + z3), D = mod(x3 - z3), DA = mod(D * A), CB = mod(C * B);
      x3 = mod((DA + CB) ** 2n); z3 = mod(x1 * mod((DA - CB) ** 2n)); x2 = mod(AA * BB); z2 = mod(E * mod(AA + A24 * E));
    }
    if (swap) { [x2, x3] = [x3, x2]; [z2, z3] = [z3, z2]; }
    return U.bigToBytesLE(mod(x2 * inv(z2)), 32);
  }
  const X_BASE = (() => { const b = new Uint8Array(32); b[0] = 9; return b; })();
  const x25519Public = (priv) => x25519(priv, X_BASE);
  /** True when the shared secret is all zeros (the peer sent a low-order point): callers must abort the handshake. */
  const isZero = (b) => { let o = 0; for (const x of b) o |= x; return o === 0; };
  function x25519Keypair() { const priv = U.randomBytes(32); return { priv, pub: x25519Public(priv) }; }

  // ---------------- Ed25519
  const D = mod(-121665n * inv(121666n)), D2 = mod(2n * D), SQRTM1 = pow(2n, (P - 1n) / 4n);
  function recoverX(y, sign) {
    if (y >= P) return null;
    const y2 = mod(y * y), x2 = mod((y2 - 1n) * inv(mod(D * y2 + 1n)));
    if (x2 === 0n) return sign ? null : 0n;
    let x = pow(x2, (P + 3n) / 8n);
    if (mod(x * x - x2) !== 0n) x = mod(x * SQRTM1);
    if (mod(x * x - x2) !== 0n) return null;
    if ((x & 1n) !== BigInt(sign)) x = P - x;
    return x;
  }
  const BY = mod(4n * inv(5n)), BX = recoverX(BY, 0), BASE = [BX, BY, 1n, mod(BX * BY)];     // extended coordinates (X, Y, Z, T), T = XY/Z
  const IDENT = [0n, 1n, 1n, 0n];
  function add(p, q) {
    const A = mod((p[1] - p[0]) * (q[1] - q[0])), B = mod((p[1] + p[0]) * (q[1] + q[0])), C = mod(p[3] * D2 * q[3]), Dd = mod(2n * p[2] * q[2]);
    const E = B - A, F = Dd - C, G = Dd + C, H = B + A;
    return [mod(E * F), mod(G * H), mod(F * G), mod(E * H)];
  }
  function dbl(p) {
    const A = mod(p[0] * p[0]), B = mod(p[1] * p[1]), C = mod(2n * p[2] * p[2]), H = A + B, E = H - mod((p[0] + p[1]) ** 2n), G = A - B, F = C + G;
    return [mod(E * F), mod(G * H), mod(F * G), mod(E * H)];
  }
  function mul(s, p) { let q = IDENT; for (let i = s.toString(2).length - 1; i >= 0; i--) { q = dbl(q); if ((s >> BigInt(i)) & 1n) q = add(q, p); } return q; }
  function encode(p) { const zi = inv(p[2]), x = mod(p[0] * zi), y = mod(p[1] * zi); const b = U.bigToBytesLE(y, 32); b[31] |= Number(x & 1n) << 7; return b; }
  function decode(b) {
    if (b.length !== 32) return null;
    const c = Uint8Array.from(b), sign = c[31] >> 7; c[31] &= 127; const y = U.bytesToBigLE(c), x = recoverX(y, sign);
    return x === null ? null : [x, y, 1n, mod(x * y)];
  }
  const eqPoint = (p, q) => mod(p[0] * q[2] - q[0] * p[2]) === 0n && mod(p[1] * q[2] - q[1] * p[2]) === 0n;
  const sha512 = (...parts) => Hs.hash('sha512', U.concat(...parts));

  function expandSeed(seed) { const h = sha512(seed), a = Uint8Array.from(h.subarray(0, 32)); a[0] &= 248; a[31] &= 127; a[31] |= 64; return { a: U.bytesToBigLE(a), prefix: h.subarray(32) }; }
  function ed25519Public(seed) { return encode(mul(expandSeed(seed).a, BASE)); }
  function ed25519Keypair() { const seed = U.randomBytes(32); return { seed, pub: ed25519Public(seed) }; }
  /** RFC 8032 section 5.1.6. Deterministic: no randomness is needed to sign. */
  function ed25519Sign(seed, msg) {
    const { a, prefix } = expandSeed(seed), A = encode(mul(a, BASE));
    const r = U.bytesToBigLE(sha512(prefix, msg)) % L, R = encode(mul(r, BASE));
    const k = U.bytesToBigLE(sha512(R, A, msg)) % L, S = (r + k * a) % L;
    return U.concat(R, U.bigToBytesLE(S, 32));
  }
  /** Cofactorless verification: S < L, A and R decode, and [S]B - [k]A re-encodes to exactly R. */
  function ed25519Verify(pub, msg, sig) {
    if (sig.length !== 64 || pub.length !== 32) return false;
    const A = decode(pub); if (!A) return false;
    const R = decode(sig.subarray(0, 32)); if (!R) return false;
    const S = U.bytesToBigLE(sig.subarray(32)); if (S >= L) return false;
    const k = U.bytesToBigLE(sha512(sig.subarray(0, 32), pub, msg)) % L;
    const lhs = mul(S, BASE), rhs = add(R, mul(k, A));
    return eqPoint(lhs, rhs);
  }
  return { x25519, x25519Public, x25519Keypair, isZero, clampScalar, ed25519Public, ed25519Keypair, ed25519Sign, ed25519Verify, P, L,
    BANNER: 'Educational implementation: BigInt arithmetic is not constant-time and has no side-channel protection. Do not use it to protect real secrets.' };
});
