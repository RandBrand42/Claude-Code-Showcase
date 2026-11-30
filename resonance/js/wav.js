/* RESONANCE - wav.js
 * Pure WAV (RIFF / WAVE, 16-bit PCM) encoder and validator. UMD: runs in the browser as R.Wav and in Node
 * (tests/wav.test.mjs). No DOM, no Web Audio, so the file format can be verified byte by byte.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.R) root.R.Wav = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /** float sample -> 16-bit integer: out-of-range values are clipped to full scale, NaN becomes silence */
  function toInt16(x) {
    if (x !== x) return 0;
    if (x >= 1) return 32767;
    if (x <= -1) return -32768;
    return Math.round(x < 0 ? x * 32768 : x * 32767);
  }

  /**
   * chunks[c] is a list of Float32Arrays holding channel c, in order (every channel must hold the same number of
   * frames). Returns an ArrayBuffer containing a complete .wav file with the channels interleaved.
   */
  function encode(chunks, sampleRate) {
    const ch = chunks.length;
    if (ch < 1) throw new Error('wav: no channels');
    const frames = chunks[0].reduce((n, a) => n + a.length, 0);
    for (let c = 1; c < ch; c++) if (chunks[c].reduce((n, a) => n + a.length, 0) !== frames) throw new Error('wav: channels differ in length');
    const blockAlign = ch * 2, dataBytes = frames * blockAlign;
    const buf = new ArrayBuffer(44 + dataBytes), v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true); v.setUint32(24, sampleRate, true);
    v.setUint32(28, sampleRate * blockAlign, true); v.setUint16(32, blockAlign, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, dataBytes, true);
    let frame = 0;
    for (let k = 0; k < chunks[0].length; k++) {
      const n = chunks[0][k].length;
      for (let c = 0; c < ch; c++) {
        const a = chunks[c][k];
        if (!a || a.length !== n) throw new Error('wav: chunk sizes differ between channels');
        for (let i = 0; i < n; i++) v.setInt16(44 + (frame + i) * blockAlign + c * 2, toInt16(a[i]), true);
      }
      frame += n;
    }
    return buf;
  }

  /** Check a .wav file this encoder (or any 16-bit PCM writer) produced. Returns { ok, errors, ...fields, peak, rms }. */
  function parse(buffer) {
    const v = new DataView(buffer), errors = [];
    const tag = (o) => (o + 4 <= buffer.byteLength ? String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3)) : '');
    const r = { ok: false, errors };
    if (buffer.byteLength < 44) { errors.push('shorter than a 44-byte header'); return r; }
    if (tag(0) !== 'RIFF') errors.push('missing RIFF tag');
    if (tag(8) !== 'WAVE') errors.push('missing WAVE tag');
    if (tag(12) !== 'fmt ') errors.push('missing "fmt " chunk');
    if (tag(36) !== 'data') errors.push('missing data chunk at byte 36');
    r.riffSize = v.getUint32(4, true); r.fmtSize = v.getUint32(16, true); r.format = v.getUint16(20, true);
    r.channels = v.getUint16(22, true); r.sampleRate = v.getUint32(24, true); r.byteRate = v.getUint32(28, true);
    r.blockAlign = v.getUint16(32, true); r.bits = v.getUint16(34, true); r.dataBytes = v.getUint32(40, true);
    if (r.riffSize !== buffer.byteLength - 8) errors.push('RIFF size ' + r.riffSize + ' but file is ' + buffer.byteLength + ' bytes');
    if (r.fmtSize !== 16) errors.push('fmt chunk size ' + r.fmtSize + ' (want 16)');
    if (r.format !== 1) errors.push('format ' + r.format + ' is not PCM (1)');
    if (r.bits !== 16) errors.push('bits per sample ' + r.bits + ' (want 16)');
    if (r.channels < 1) errors.push('no channels');
    if (r.blockAlign !== r.channels * r.bits / 8) errors.push('block align ' + r.blockAlign + ' != channels * bits / 8');
    if (r.byteRate !== r.sampleRate * r.blockAlign) errors.push('byte rate ' + r.byteRate + ' != sample rate * block align');
    if (r.dataBytes !== buffer.byteLength - 44) errors.push('data length ' + r.dataBytes + ' but ' + (buffer.byteLength - 44) + ' bytes follow the header');
    if (r.blockAlign && r.dataBytes % r.blockAlign) errors.push('data length is not a whole number of frames');
    r.frames = r.blockAlign ? Math.floor(Math.min(r.dataBytes, buffer.byteLength - 44) / r.blockAlign) : 0;
    let peak = 0, sum = 0; const n = Math.min(r.frames * r.channels, (buffer.byteLength - 44) >> 1);
    for (let i = 0; i < n; i++) { const s = v.getInt16(44 + i * 2, true) / 32768, a = Math.abs(s); if (a > peak) peak = a; sum += s * s; }
    r.peak = peak; r.rms = n ? Math.sqrt(sum / n) : 0; r.seconds = r.sampleRate ? r.frames / r.sampleRate : 0;
    r.ok = errors.length === 0;
    return r;
  }

  return { toInt16, encode, parse };
});
