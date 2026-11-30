/* CHRONICLE - tar.js : a tar writer and reader (POSIX ustar with PAX extended headers for long names; GNU long names on read).
 * Used to export / import a whole repository: a work tree plus a real .git directory. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'));
  else { root.Chron = root.Chron || {}; root.Chron.tar = factory(root.Chron.bytes); }
})(typeof window !== 'undefined' ? window : globalThis, function (B) {
  'use strict';
  const oct = (n, len) => { const s = Math.floor(n).toString(8).padStart(len - 1, '0'); if (s.length > len - 1) throw new Error('number too large for tar field'); return s + '\0'; };
  function put(buf, off, str, max) { const b = B.utf8(str); if (b.length > max) throw new Error('tar field too long'); buf.set(b, off); }
  function header(o) {
    const h = new Uint8Array(512);
    const nameB = B.utf8(o.name);
    h.set(nameB.subarray(0, 100), 0); h.set(B.utf8(oct(o.mode, 8)), 100); h.set(B.utf8(oct(0, 8)), 108); h.set(B.utf8(oct(0, 8)), 116);
    h.set(B.utf8(oct(o.size, 12)), 124); h.set(B.utf8(oct(o.mtime, 12)), 136);
    h.fill(32, 148, 156); h[156] = o.type.charCodeAt(0);
    if (o.link) h.set(B.utf8(o.link).subarray(0, 100), 157);
    h.set(B.utf8('ustar\0' + '00'), 257);
    h.set(B.utf8('chronicle'), 265); h.set(B.utf8('chronicle'), 297);
    if (o.prefix) h.set(B.utf8(o.prefix), 345);
    let sum = 0; for (let i = 0; i < 512; i++) sum += h[i];
    h.set(B.utf8(oct(sum, 7)), 148); h[155] = 32;
    return h;
  }
  const pad = (n) => new Uint8Array((512 - (n % 512)) % 512);
  function paxRecord(k, v) { const body = ' ' + k + '=' + v + '\n'; let len = B.utf8(body).length; let s = String(len + String(len).length); if (B.utf8(s + body).length !== +s) s = String(+s + 1); return s + body; }
  /** entries: [{path, data?, mode?, mtime?, type?: 'file'|'dir'|'symlink', link?}] -> Uint8Array */
  function writeTar(entries) {
    const out = [];
    for (const e of entries) {
      let path = e.path, type = e.type === 'dir' ? '5' : e.type === 'symlink' ? '2' : '0';
      if (e.type === 'dir' && !path.endsWith('/')) path += '/';
      const data = type === '0' ? (e.data || new Uint8Array(0)) : new Uint8Array(0), mode = e.mode === undefined ? (type === '5' ? 0o755 : 0o644) : e.mode & 0o7777, mtime = e.mtime || 0;
      const nb = B.utf8(path); let name = path, prefix = '';
      const pax = [];
      if (nb.length > 100) {
        // try the ustar prefix/name split at a "/" boundary
        let ok = false;
        for (let i = path.length - 1; i > 0; i--) if (path[i] === '/') { const p = path.slice(0, i), n = path.slice(i + 1); if (B.utf8(p).length <= 155 && B.utf8(n).length <= 100 && n.length) { prefix = p; name = n; ok = true; break; } }
        if (!ok) { pax.push(paxRecord('path', path)); name = path.slice(0, 50); }
      }
      let link = e.link || '';
      if (B.utf8(link).length > 100) { pax.push(paxRecord('linkpath', link)); link = link.slice(0, 50); }
      if (pax.length) { const pd = B.utf8(pax.join('')); out.push(header({ name: 'PaxHeaders/' + name.slice(0, 80), mode: 0o644, size: pd.length, mtime, type: 'x' }), pd, pad(pd.length)); }
      out.push(header({ name, prefix, mode, size: data.length, mtime, type, link }), data, pad(data.length));
    }
    out.push(new Uint8Array(1024));
    return B.concat(out);
  }
  function readTar(u8) {
    const entries = []; let p = 0, pax = {}, longName = null, longLink = null;
    const str = (o, n) => { let e = o; while (e < o + n && u8[e]) e++; return B.text(u8.subarray(o, e)); };
    const num = (o, n) => { if (u8[o] & 0x80) { let v = 0; for (let i = 1; i < n; i++) v = v * 256 + u8[o + i]; return v; } const s = str(o, n).trim(); return s ? parseInt(s, 8) : 0; };
    while (p + 512 <= u8.length) {
      if (u8.subarray(p, p + 512).every((b) => b === 0)) break;
      const hp = p;
      let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : u8[hp + i];
      if (sum !== num(hp + 148, 8)) throw new Error('tar header checksum mismatch at ' + hp);
      const type = String.fromCharCode(u8[hp + 156] || 48), size = num(hp + 124, 12), data = u8.subarray(hp + 512, hp + 512 + size);
      let name = str(hp, 100); const prefix = /^ustar/.test(str(hp + 257, 6)) ? str(hp + 345, 155) : ''; if (prefix) name = prefix + '/' + name;
      p = hp + 512 + Math.ceil(size / 512) * 512;
      if (type === 'x' || type === 'g') {
        const kv = {}; let i = 0;
        while (i < data.length) {
          let sp = i; while (sp < data.length && data[sp] !== 32) sp++;
          const len = parseInt(B.text(data.subarray(i, sp)), 10); if (!len) break;
          const rec = B.text(data.subarray(sp + 1, i + len)).replace(/\n$/, ''), eq = rec.indexOf('=');
          kv[rec.slice(0, eq)] = rec.slice(eq + 1); i += len;
        }
        if (type === 'x') pax = kv;
        continue;
      }
      if (type === 'L') { longName = B.text(data).replace(/\0.*$/, ''); continue; }
      if (type === 'K') { longLink = B.text(data).replace(/\0.*$/, ''); continue; }
      if (pax.path) name = pax.path; if (longName) name = longName;
      if (type === '0' || type === '5' || type === '2' || type === '7') {
        const e = { path: name.replace(/\/$/, ''), mode: num(hp + 100, 8), mtime: num(hp + 136, 12), type: type === '5' ? 'dir' : type === '2' ? 'symlink' : 'file' };
        if (e.type === 'file') e.data = data.slice();
        if (e.type === 'symlink') e.link = pax.linkpath || longLink || str(hp + 157, 100);
        entries.push(e);
      }
      pax = {}; longName = null; longLink = null;
    }
    return entries;
  }
  return { writeTar, readTar };
});
