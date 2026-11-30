/* CHRONICLE - odb.js : the object database. Loose objects live in memory as (type, bytes); packs are real packfiles (bytes + index)
 * read through pack.js. Lookups go loose -> packs; everything is addressed by its 40-hex SHA-1. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'), require('./objects.js'), require('./pack.js'), require('./deflate.js'));
  else { root.Chron = root.Chron || {}; root.Chron.odb = factory(root.Chron.bytes, root.Chron.objects, root.Chron.pack, root.Chron.deflate); }
})(typeof window !== 'undefined' ? window : globalThis, function (B, O, P, D) {
  'use strict';
  class ODB {
    constructor() { this.loose = new Map(); this.packs = []; }
    has(id) { if (this.loose.has(id)) return true; for (const p of this.packs) if (p.has(id)) return true; return false; }
    /** -> {type, data} or null */
    get(id) {
      const l = this.loose.get(id); if (l) return l;
      for (const p of this.packs) { const o = p.get(id, (x) => this.get(x)); if (o) return o; }
      return null;
    }
    put(type, data) {
      const id = O.hashObject(type, data);
      if (!this.has(id)) this.loose.set(id, { type, data });
      return id;
    }
    putWithId(id, type, data) { if (!this.has(id)) this.loose.set(id, { type, data }); }
    where(id) { if (this.loose.has(id)) return 'loose'; for (const p of this.packs) if (p.has(id)) return 'pack-' + p.name.slice(0, 7); return null; }
    allIds() { const s = new Set(this.loose.keys()); for (const p of this.packs) for (const id of p.ids()) s.add(id); return [...s]; }
    /** ids starting with a hex prefix (length >= 4) */
    prefix(pre) {
      const out = new Set();
      for (const id of this.loose.keys()) if (id.startsWith(pre)) out.add(id);
      for (const p of this.packs) for (const id of p.ids()) if (id.startsWith(pre)) out.add(id);
      return [...out];
    }
    addPack(packBytes, idxBytes) {
      const pf = idxBytes ? new P.PackFile(packBytes, idxBytes) : P.PackFile.fromPack(packBytes, (x) => this.get(x));
      if (!this.packs.some((p) => p.name === pf.name)) this.packs.push(pf);
      return pf;
    }
    /** Loose-object file bytes (zlib of "type size\0body") as git stores them. */
    looseBytes(id, level) { const o = this.loose.get(id); return D.zlibCompress(O.frame(o.type, o.data), { level: level === undefined ? 1 : level }); }
    stats() {
      let packed = 0, packBytes = 0, looseBytes = 0;
      for (const p of this.packs) { packed += p.ix.n; packBytes += p.pack.length + p.idxBytes.length; }
      for (const o of this.loose.values()) looseBytes += o.data.length;
      return { loose: this.loose.size, packed, packs: this.packs.length, looseBytes, packBytes };
    }
  }
  return { ODB };
});
