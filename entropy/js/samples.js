/* ENTROPY - samples.js : generated mock data for the lab (prose, JSON, log lines, noise, repeated patterns, a bitmap with a penguin).
   Everything is produced from a seeded generator; nothing here is real data. Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.En = root.En || {}; root.En.samples = factory(root.En.util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';
  const COMMON = 'the of and a to in is you that it he was for on are as with his they at be this from I have or by one had not but what all were when we there can an your which their said if do will each about how up out them then she many some so these would other into has more her two like him see time could no make than first been its who now people my made over did down only way find use may water long little very after words called just where most know'.split(' ');
  const RARE = 'entropy symbol alphabet codeword prefix tree window literal distance length block table stream decoder encoder checksum buffer lattice kernel harbour river bridge signal packet cipher nonce round matrix polynomial field curve scalar digest avalanche mixing counter vector prime remainder quotient carry shift rotate permute substitute compress expand redundancy probability interval arithmetic dictionary phrase sliding greedy lazy optimal canonical'.split(' ');
  /** English-ish prose: Zipf-weighted common words, occasional technical ones, sentences and paragraphs. */
  function prose(seed, n) {
    const r = U.mulberry32(seed || 1); let s = '', cap = true, sent = 0;
    while (s.length < n) {
      const x = r(); let w = x < 0.72 ? COMMON[Math.floor(Math.pow(r(), 2.2) * COMMON.length)] : RARE[Math.floor(r() * RARE.length)];
      if (cap) { w = w[0].toUpperCase() + w.slice(1); cap = false; }
      s += w; sent++;
      if (sent > 6 && r() < 0.12) { s += '. '; cap = true; sent = 0; if (r() < 0.12) s += '\n\n'; } else s += r() < 0.07 ? ', ' : ' ';
    }
    return U.utf8(s.slice(0, n));
  }
  const NAMES = ['Ada', 'Grace', 'Alan', 'Edsger', 'Barbara', 'Donald', 'Radia', 'Claude', 'Margaret', 'Dennis', 'Ken', 'Leslie', 'Shafi', 'Whit', 'Ron', 'Adi'];
  function json(seed, n) {
    const r = U.mulberry32(seed || 2); let s = '[\n', id = 1000; const cities = ['Lisbon', 'Osaka', 'Quito', 'Tromso', 'Perth', 'Nairobi', 'Hanoi'];
    while (s.length < n) { s += `  {"id": ${id++}, "name": "${NAMES[Math.floor(r() * NAMES.length)]}", "city": "${cities[Math.floor(r() * cities.length)]}", "score": ${(r() * 100).toFixed(2)}, "active": ${r() < 0.7}, "tags": ["${r() < 0.5 ? 'alpha' : 'beta'}", "${r() < 0.3 ? 'gamma' : 'delta'}"]},\n`; }
    return U.utf8(s.slice(0, n));
  }
  function logs(seed, n) {
    const r = U.mulberry32(seed || 3); let s = '', t = 1700000000; const lv = ['INFO', 'INFO', 'INFO', 'WARN', 'DEBUG', 'ERROR'], msg = ['request served', 'cache miss', 'cache hit', 'connection reset', 'retrying upstream', 'slow query'];
    while (s.length < n) { t += Math.floor(r() * 4); s += `${t} ${lv[Math.floor(r() * lv.length)]} svc-${Math.floor(r() * 4)} ${msg[Math.floor(r() * msg.length)]} id=${Math.floor(r() * 9000 + 1000)} ms=${Math.floor(r() * 300)}\n`; }
    return U.utf8(s.slice(0, n));
  }
  /** Pseudo-random bytes from the seeded generator (mock noise, incompressible by design; NOT secure random). */
  function noise(seed, n) { const r = U.mulberry32(seed || 4), o = new Uint8Array(n); for (let i = 0; i < n; i++) o[i] = Math.floor(r() * 256); return o; }
  function repeats(n) { const p = 'ABCDEFGH-12345678 '; let s = ''; for (let i = 0; s.length < n; i++) s += p + (i % 7 === 3 ? 'xyz' : ''); return U.utf8(s.slice(0, n)); }

  /** A 1-pixel-hard-edged penguin on sky and ice. Returns RGBA bytes, size x size. Big flat areas are exactly what makes ECB visible. */
  function penguin(size) {
    const out = new Uint8Array(size * size * 4), ell = (u, v, cx, cy, rx, ry) => ((u - cx) / rx) ** 2 + ((v - cy) / ry) ** 2 <= 1;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, v = (y + 0.5) / size; let c = v < 0.74 ? [110, 170, 225] : [232, 240, 248];
      if (v >= 0.74 && v < 0.76) c = [190, 210, 230];
      if (ell(u, v, 0.5, 0.57, 0.25, 0.34) || ell(u, v, 0.5, 0.25, 0.155, 0.155)) c = [28, 32, 44];
      if (ell(u, v, 0.26, 0.6, 0.065, 0.2) || ell(u, v, 0.74, 0.6, 0.065, 0.2)) c = [28, 32, 44];
      if (ell(u, v, 0.5, 0.64, 0.155, 0.255)) c = [246, 246, 244];
      if (ell(u, v, 0.5, 0.3, 0.08, 0.075)) c = [246, 246, 244];
      if (ell(u, v, 0.455, 0.22, 0.035, 0.035) || ell(u, v, 0.545, 0.22, 0.035, 0.035)) c = [255, 255, 255];
      if (ell(u, v, 0.46, 0.225, 0.016, 0.016) || ell(u, v, 0.54, 0.225, 0.016, 0.016)) c = [10, 10, 14];
      if (ell(u, v, 0.5, 0.275, 0.055, 0.028)) c = [244, 160, 40];
      if (ell(u, v, 0.4, 0.915, 0.085, 0.03) || ell(u, v, 0.6, 0.915, 0.085, 0.03)) c = [244, 160, 40];
      const o = (y * size + x) * 4; out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = 255;
    }
    return out;
  }
  /** The RGB bytes of the penguin (3 per pixel): a typical raw bitmap for the compressors. */
  function bitmapRGB(size) { const p = penguin(size), o = new Uint8Array(size * size * 3); for (let i = 0, j = 0; i < p.length; i += 4) { o[j++] = p[i]; o[j++] = p[i + 1]; o[j++] = p[i + 2]; } return o; }
  /** Tiny hand-made streams for the bit explorer; built from the Entropy compressor so they are real DEFLATE. */
  return { prose, json, logs, noise, repeats, penguin, bitmapRGB };
});
