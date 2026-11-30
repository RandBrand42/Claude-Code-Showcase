/* ENTROPY - checksum.js : CRC-32 (slicing-by-8) and Adler-32, both incremental. UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.En = root.En || {}; root.En.checksum = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const T = new Int32Array(8 * 256);
  for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; T[i] = c; }
  for (let i = 0; i < 256; i++) for (let t = 1; t < 8; t++) { const p = T[(t - 1) * 256 + i]; T[t * 256 + i] = (p >>> 8) ^ T[p & 255]; }
  /** crc32(data, previous = 0) -> unsigned 32-bit; pass the previous result to continue a running checksum. */
  function crc32(d, prev) {
    let c = ~(prev || 0), i = 0; const n = d.length;
    for (; i + 8 <= n; i += 8) {
      c ^= d[i] | d[i + 1] << 8 | d[i + 2] << 16 | d[i + 3] << 24;
      c = T[1792 + (c & 255)] ^ T[1536 + ((c >>> 8) & 255)] ^ T[1280 + ((c >>> 16) & 255)] ^ T[1024 + (c >>> 24)] ^
          T[768 + d[i + 4]] ^ T[512 + d[i + 5]] ^ T[256 + d[i + 6]] ^ T[d[i + 7]];
    }
    for (; i < n; i++) c = (c >>> 8) ^ T[(c ^ d[i]) & 255];
    return ~c >>> 0;
  }
  /** adler32(data, previous = 1) -> unsigned 32-bit. */
  function adler32(d, prev) {
    let a = (prev === undefined ? 1 : prev) & 0xFFFF, b = ((prev === undefined ? 1 : prev) >>> 16) & 0xFFFF, i = 0; const n = d.length;
    while (i < n) {
      const e = Math.min(n, i + 5552);
      for (; i < e; i++) { a += d[i]; b += a; }
      a %= 65521; b %= 65521;
    }
    return ((b << 16) | a) >>> 0;
  }
  return { crc32, adler32 };
});
