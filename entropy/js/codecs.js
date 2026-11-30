/* ENTROPY - codecs.js : one registry over every compressor in the lab, so the UI and the tests treat them uniformly.
   Each codec: { id, name, family, note, compress(u8) -> u8, decompress(u8, maxOut) -> u8 }. UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./deflate.js'), require('./inflate.js'), require('./arith.js'), require('./bwt.js'), require('./lzcodecs.js'));
  else { root.En = root.En || {}; root.En.codecs = factory(root.En.deflate, root.En.inflate, root.En.arith, root.En.bwt, root.En.lzcodecs); }
})(typeof self !== 'undefined' ? self : this, function (D, I, A, B, Z) {
  'use strict';
  const dfl = (level, extra) => (d) => D.zlibCompress(d, Object.assign({ level }, extra));
  const inf = (s, max) => I.inflateZlib(s, { maxOutput: max || 0x10000000 });
  const LIST = [
    { id: 'store', name: 'Store (no compression)', family: 'none', note: 'The baseline: every byte copied.', compress: (d) => d.slice(), decompress: (s) => s.slice() },
    { id: 'deflate1', name: 'DEFLATE level 1', family: 'LZ77 + Huffman', note: 'Greedy matching, short hash chains (zlib container).', compress: dfl(1), decompress: inf },
    { id: 'deflate6', name: 'DEFLATE level 6', family: 'LZ77 + Huffman', note: 'Lazy matching, the zlib default effort.', compress: dfl(6), decompress: inf },
    { id: 'deflate9', name: 'DEFLATE level 9', family: 'LZ77 + Huffman', note: 'Longest hash chains, the most effort.', compress: dfl(9), decompress: inf },
    { id: 'huffman', name: 'Huffman only', family: 'Huffman', note: 'DEFLATE with matching switched off: order-0 entropy coding with a header.', compress: dfl(6, { strategy: 'huffman' }), decompress: inf },
    { id: 'fixed', name: 'DEFLATE, fixed codes', family: 'LZ77 + Huffman', note: 'LZ77 but only the built-in Huffman tables: no per-block header.', compress: dfl(6, { strategy: 'fixed' }), decompress: inf },
    { id: 'gzip', name: 'gzip level 6', family: 'LZ77 + Huffman', note: 'DEFLATE with a gzip header and CRC-32 trailer.', compress: (d) => D.gzipCompress(d, { level: 6 }), decompress: (s, m) => I.inflateGzip(s, { maxOutput: m || 0x10000000 }) },
    { id: 'lz4', name: 'LZ4-style', family: 'LZ77 (bytes)', note: 'The LZ4 block format: fast, no entropy coding, so the ratio is modest.', compress: Z.lz4Compress, decompress: Z.lz4Decompress },
    { id: 'lzw', name: 'LZW (12-bit)', family: 'dictionary', note: 'Grows a dictionary of phrases; variable-width codes up to 12 bits.', compress: Z.lzwCompress, decompress: Z.lzwDecompress },
    { id: 'rans', name: 'rANS order-0', family: 'entropy coder', note: 'Static frequencies, asymmetric numeral systems; reaches the order-0 bound plus its table.', compress: A.ransCompress, decompress: A.ransDecompress },
    { id: 'arith0', name: 'Arithmetic, adaptive order-0', family: 'entropy coder', note: 'Binary range coder with a learned order-0 model, no table to send.', compress: A.compressO0, decompress: A.decompressO0 },
    { id: 'arith2', name: 'Arithmetic, order-2 mixing', family: 'context mixing', note: 'Order-0, 1 and hashed order-2 predictions mixed by a logistic mixer.', compress: A.compressO2, decompress: A.decompressO2 },
    { id: 'bwt', name: 'BWT + MTF + RLE + arithmetic', family: 'bzip-style', note: 'Sorts rotations so equal contexts cluster, then move-to-front, zero runs and an adaptive coder.', compress: B.compress, decompress: B.decompress },
  ];
  const byId = {}; for (const c of LIST) byId[c.id] = c;
  return { LIST, byId };
});
