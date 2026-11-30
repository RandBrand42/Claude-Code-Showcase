/* CHRONICLE - pack.js : Git packfiles and pack indexes (v2), deltas (copy/insert), written from scratch.
 *
 *  readPack      walk a pack (OFS_DELTA and REF_DELTA, thin packs via a resolver), compute ids and CRC-32s  (what `git index-pack` does)
 *  PackFile      random access to a pack through its .idx: fanout table, binary search, delta chain resolution
 *  writePack     choose delta bases in a sliding window, write the pack and its index (what `git repack` / `git gc` do)
 *  makeDelta / applyDelta   the delta format itself
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'), require('./inflate.js'), require('./deflate.js'), require('./objects.js'));
  else { root.Chron = root.Chron || {}; root.Chron.pack = factory(root.Chron.bytes, root.Chron.inflate, root.Chron.deflate, root.Chron.objects); }
})(typeof window !== 'undefined' ? window : globalThis, function (B, I, D, O) {
  'use strict';
  const TYPES = { 1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag' }, TYPE_NUM = { commit: 1, tree: 2, blob: 3, tag: 4 };

  // ---------------------------------------------------------------- delta
  const varint = (n) => { const o = []; do { let b = n & 127; n = Math.floor(n / 128); if (n) b |= 128; o.push(b); } while (n); return o; };
  function applyDelta(src, delta) {
    let p = 0;
    const rd = () => { let v = 0, s = 0, c; do { c = delta[p++]; v += (c & 127) * Math.pow(2, s); s += 7; } while (c & 128); return v; };
    const ss = rd(), ds = rd();
    if (ss !== src.length) throw new Error('delta source size mismatch');
    const out = new Uint8Array(ds); let o = 0;
    while (p < delta.length) {
      const c = delta[p++];
      if (c & 128) {
        let off = 0, sz = 0;
        if (c & 1) off |= delta[p++]; if (c & 2) off |= delta[p++] << 8; if (c & 4) off |= delta[p++] << 16; if (c & 8) off |= delta[p++] << 24;
        if (c & 16) sz |= delta[p++]; if (c & 32) sz |= delta[p++] << 8; if (c & 64) sz |= delta[p++] << 16;
        off >>>= 0; if (sz === 0) sz = 0x10000;
        if (off + sz > src.length || o + sz > ds) throw new Error('delta copy out of range');
        out.set(src.subarray(off, off + sz), o); o += sz;
      } else if (c) {
        if (o + c > ds || p + c > delta.length) throw new Error('delta insert out of range');
        out.set(delta.subarray(p, p + c), o); o += c; p += c;
      } else throw new Error('delta opcode 0');
    }
    if (o !== ds) throw new Error('delta result size mismatch');
    return out;
  }
  const BLK = 16, POW = (() => { let p = 1; for (let i = 0; i < BLK - 1; i++) p = Math.imul(p, 257); return p; })();
  function blockHash(a, i) { let h = 0; for (let k = 0; k < BLK; k++) h = (Math.imul(h, 257) + a[i + k]) | 0; return h; }
  /** Index a delta source: hash of each aligned 16-byte block -> offsets (earliest first, at most 48 per bucket). */
  function indexSource(src) {
    const m = new Map();
    for (let i = 0; i + BLK <= src.length; i += BLK) { const h = blockHash(src, i); let l = m.get(h); if (!l) m.set(h, l = []); if (l.length < 48) l.push(i); }
    return m;
  }
  /** Delta that rebuilds dst from src. `idx` is an optional precomputed indexSource(src). */
  function makeDelta(src, dst, idx) {
    idx = idx || indexSource(src);
    const out = varint(src.length).concat(varint(dst.length));
    let ins = [];
    const flush = () => { for (let i = 0; i < ins.length; i += 127) { const n = Math.min(127, ins.length - i); out.push(n); for (let k = 0; k < n; k++) out.push(ins[i + k]); } ins = []; };
    const copy = (off, sz) => {
      let op = 128; const b = [];
      for (let k = 0; k < 4; k++) if ((off >>> (8 * k)) & 255) { op |= 1 << k; b.push((off >>> (8 * k)) & 255); }
      if (sz !== 0x10000) for (let k = 0; k < 3; k++) if ((sz >>> (8 * k)) & 255) { op |= 16 << k; b.push((sz >>> (8 * k)) & 255); }
      out.push(op, ...b);
    };
    let pos = 0, h = dst.length >= BLK ? blockHash(dst, 0) : 0;
    while (pos < dst.length) {
      let bestLen = 0, bestOff = 0;
      if (pos + BLK <= dst.length) {
        const cands = idx.get(h);
        if (cands) for (const c of cands) {
          let l = 0; const max = Math.min(src.length - c, dst.length - pos, 0x10000);
          while (l < max && src[c + l] === dst[pos + l]) l++;
          if (l > bestLen) { bestLen = l; bestOff = c; }
        }
      }
      if (bestLen >= BLK) {
        // extend backwards into the pending literal bytes
        while (ins.length && bestOff > 0 && bestLen < 0x10000 && src[bestOff - 1] === ins[ins.length - 1]) { ins.pop(); bestOff--; bestLen++; pos--; }
        flush(); copy(bestOff, bestLen);
        pos += bestLen; if (pos + BLK <= dst.length) h = blockHash(dst, pos);
      } else {
        ins.push(dst[pos]);
        if (pos + BLK < dst.length) h = (Math.imul((h - Math.imul(dst[pos], POW)) | 0, 257) + dst[pos + BLK]) | 0;
        pos++;
      }
    }
    flush();
    return Uint8Array.from(out);
  }

  // ---------------------------------------------------------------- reading
  function readHeader(p, o) {
    let c = p[o++], type = (c >> 4) & 7, size = c & 15, shift = 4;
    while (c & 128) { c = p[o++]; size += (c & 127) * Math.pow(2, shift); shift += 7; }
    return { type, size, next: o };
  }
  /** Walk every entry of a pack. resolveExternal(id) -> {type,data} supplies the bases of a thin pack. Returns {entries, objects(Map id->{type,data}), checksum}. */
  function readPack(pack, resolveExternal) {
    if (B.text(pack.subarray(0, 4)) !== 'PACK') throw new Error('not a pack file');
    const ver = B.rd32(pack, 4), count = B.rd32(pack, 8);
    if (ver !== 2 && ver !== 3) throw new Error('unsupported pack version ' + ver);
    if (B.hex(pack.subarray(pack.length - 20)) !== B.sha1(pack.subarray(0, pack.length - 20))) throw new Error('pack checksum mismatch');
    const entries = []; let o = 12;
    for (let i = 0; i < count; i++) {
      const start = o, h = readHeader(pack, o); o = h.next;
      const e = { offset: start, type: h.type, size: h.size };
      if (h.type === 6) { let c = pack[o++], ofs = c & 127; while (c & 128) { c = pack[o++]; ofs = ((ofs + 1) * 128) + (c & 127); } e.baseOffset = start - ofs; }
      else if (h.type === 7) { e.baseId = B.hex(pack.subarray(o, o + 20)); o += 20; }
      else if (!TYPES[h.type]) throw new Error('bad pack object type ' + h.type + ' at ' + start);
      const z = I.zlibDecompress(pack, o);
      if (z.data.length !== h.size) throw new Error('pack entry size mismatch at ' + start);
      e.raw = z.data; o = z.end; e.end = o; e.crc = B.crc32(pack, start, o); e.compressed = o - start;
      entries.push(e);
    }
    if (o !== pack.length - 20) throw new Error('garbage between the last pack entry and the checksum');
    const byOffset = new Map(entries.map((e) => [e.offset, e])), objects = new Map();
    const resolve = (e) => {
      if (e.data) return e;
      if (e.type < 5) { e.kind = TYPES[e.type]; e.data = e.raw; }
      else {
        let base;
        if (e.type === 6) { base = byOffset.get(e.baseOffset); if (!base) throw new Error('missing OFS_DELTA base'); resolve(base); e.depth = base.depth + 1; }
        else {
          base = entries.find((x) => x.id === e.baseId);
          if (base) { resolve(base); e.depth = base.depth + 1; }
          else { const ext = resolveExternal && resolveExternal(e.baseId); if (!ext) throw new Error('missing REF_DELTA base ' + e.baseId); base = { kind: ext.type, data: ext.data, depth: 0 }; e.depth = 1; }
        }
        e.kind = base.kind; e.data = applyDelta(base.data, e.raw); e.baseKind = e.type === 6 ? 'ofs' : 'ref';
      }
      if (e.depth === undefined) e.depth = 0;
      e.id = O.hashObject(e.kind, e.data);
      return e;
    };
    // REF_DELTA bases need ids first; resolve non-deltas, then deltas (possibly several rounds)
    for (const e of entries) if (e.type < 5) resolve(e);
    for (let progress = true; progress;) {
      progress = false; let lastErr = null;
      for (const e of entries) if (!e.data) { try { resolve(e); progress = true; } catch (err) { lastErr = err; } }
      if (!progress && lastErr) throw lastErr;
    }
    for (const e of entries) objects.set(e.id, { type: e.kind, data: e.data });
    return { entries, objects, checksum: B.hex(pack.subarray(pack.length - 20)), version: ver };
  }

  // ---------------------------------------------------------------- index v2
  function buildIdx(items, packChecksumHex) {
    const sorted = items.slice().sort((a, b) => (a.id < b.id ? -1 : 1)), n = sorted.length;
    const big = sorted.filter((x) => x.offset >= 0x80000000), parts = [new Uint8Array([0xff, 0x74, 0x4f, 0x63, 0, 0, 0, 2])];
    const fan = new Uint32Array(256); for (const x of sorted) fan[parseInt(x.id.slice(0, 2), 16)]++;
    for (let i = 1; i < 256; i++) fan[i] += fan[i - 1];
    const fb = new Uint8Array(1024); for (let i = 0; i < 256; i++) fb.set(B.be32(fan[i]), i * 4);
    parts.push(fb);
    parts.push(B.concat(sorted.map((x) => B.fromHex(x.id))));
    parts.push(B.concat(sorted.map((x) => B.be32(x.crc))));
    let bi = 0; const offs = new Uint8Array(n * 4), bigb = [];
    sorted.forEach((x, i) => { if (x.offset >= 0x80000000) { offs.set(B.be32(0x80000000 | bi++), i * 4); const b = new Uint8Array(8); const dv = new DataView(b.buffer); dv.setUint32(0, Math.floor(x.offset / 4294967296)); dv.setUint32(4, x.offset >>> 0); bigb.push(b); } else offs.set(B.be32(x.offset), i * 4); });
    parts.push(offs); if (bigb.length) parts.push(B.concat(bigb));
    parts.push(B.fromHex(packChecksumHex));
    const body = B.concat(parts);
    return B.concat([body, B.fromHex(B.sha1(body))]);
  }
  function parseIdx(idx) {
    if (idx[0] !== 0xff || B.text(idx.subarray(1, 4)) !== 'tOc' || B.rd32(idx, 4) !== 2) throw new Error('unsupported pack index (only v2)');
    if (B.hex(idx.subarray(idx.length - 20)) !== B.sha1(idx.subarray(0, idx.length - 20))) throw new Error('pack index checksum mismatch');
    const fan = []; for (let i = 0; i < 256; i++) fan.push(B.rd32(idx, 8 + i * 4));
    const n = fan[255], shaAt = 8 + 1024, crcAt = shaAt + n * 20, offAt = crcAt + n * 4, bigAt = offAt + n * 4;
    return { n, fan, ids: (i) => B.hex(idx.subarray(shaAt + i * 20, shaAt + i * 20 + 20)), crc: (i) => B.rd32(idx, crcAt + i * 4),
      offset: (i) => { const v = B.rd32(idx, offAt + i * 4); if (v & 0x80000000) { const k = v & 0x7fffffff; return B.rd32(idx, bigAt + k * 8) * 4294967296 + B.rd32(idx, bigAt + k * 8 + 4); } return v; },
      packChecksum: B.hex(idx.subarray(idx.length - 40, idx.length - 20)), idx };
  }
  /** Lookup structure for one pack: id -> offset via fanout + binary search over the sorted id table. */
  class PackFile {
    constructor(pack, idx) {
      this.pack = pack; this.idxBytes = idx; this.ix = parseIdx(idx); this.cache = new Map();
      this.name = this.ix.packChecksum;
      if (B.hex(pack.subarray(pack.length - 20)) !== this.ix.packChecksum) throw new Error('pack/index checksum mismatch');
    }
    static fromPack(pack, resolveExternal) { const r = readPack(pack, resolveExternal); return new PackFile(pack, buildIdx(r.entries.map((e) => ({ id: e.id, offset: e.offset, crc: e.crc })), r.checksum)); }
    find(id) {
      const f = parseInt(id.slice(0, 2), 16), lo0 = f ? this.ix.fan[f - 1] : 0;
      let lo = lo0, hi = this.ix.fan[f] - 1;
      while (lo <= hi) { const mid = (lo + hi) >> 1, v = this.ix.ids(mid); if (v === id) return mid; if (v < id) lo = mid + 1; else hi = mid - 1; }
      return -1;
    }
    has(id) { return this.find(id) >= 0; }
    ids() { const o = []; for (let i = 0; i < this.ix.n; i++) o.push(this.ix.ids(i)); return o; }
    get(id, ext) { const i = this.find(id); return i < 0 ? null : this.at(this.ix.offset(i), ext); }
    /** Decode the object at a pack offset (resolving the delta chain) -> {type, data, depth, base} */
    at(off, ext) {
      const hit = this.cache.get(off); if (hit) return hit;
      const h = readHeader(this.pack, off); let o = h.next, res;
      if (h.type === 6) { let c = this.pack[o++], ofs = c & 127; while (c & 128) { c = this.pack[o++]; ofs = ((ofs + 1) * 128) + (c & 127); } const base = this.at(off - ofs, ext); res = { type: base.type, data: applyDelta(base.data, I.zlibDecompress(this.pack, o).data), depth: base.depth + 1, base: 'ofs' }; }
      else if (h.type === 7) { const bid = B.hex(this.pack.subarray(o, o + 20)); o += 20; const base = this.get(bid, ext) || (ext && ext(bid)); if (!base) throw new Error('missing delta base ' + bid); res = { type: base.type, data: applyDelta(base.data, I.zlibDecompress(this.pack, o).data), depth: (base.depth || 0) + 1, base: 'ref' }; }
      else res = { type: TYPES[h.type], data: I.zlibDecompress(this.pack, o).data, depth: 0 };
      if (this.cache.size < 400) this.cache.set(off, res);
      return res;
    }
    /** per-object facts for the inspector / verify-pack: {id, type, size, packedSize, offset, depth, baseId} */
    describe() {
      const list = [];
      for (let i = 0; i < this.ix.n; i++) {
        const off = this.ix.offset(i), h = readHeader(this.pack, off), o = this.at(off); let baseId = null, p = h.next;
        if (h.type === 6) { let c = this.pack[p++], ofs = c & 127; while (c & 128) { c = this.pack[p++]; ofs = ((ofs + 1) * 128) + (c & 127); } baseId = off - ofs; }
        else if (h.type === 7) baseId = B.hex(this.pack.subarray(p, p + 20));
        list.push({ id: this.ix.ids(i), type: o.type, size: o.data.length, offset: off, depth: o.depth, baseOffset: h.type === 6 ? baseId : null, baseId: h.type === 7 ? baseId : null, kind: h.type === 6 ? 'OFS_DELTA' : h.type === 7 ? 'REF_DELTA' : 'whole', crc: this.ix.crc(i) });
      }
      const byOff = new Map(list.map((x) => [x.offset, x])); const sortedOff = list.map((x) => x.offset).sort((a, b) => a - b);
      for (const x of list) { const k = sortedOff.indexOf(x.offset); x.packedSize = (k + 1 < sortedOff.length ? sortedOff[k + 1] : this.pack.length - 20) - x.offset; if (x.baseOffset !== null) x.baseId = byOff.get(x.baseOffset).id; }
      return list;
    }
  }

  // ---------------------------------------------------------------- writing
  /** objects: [{id, type, data, name?}] (name = path hint used for sorting like git's name hash). opts: {delta: true, window: 10, depth: 50, refDelta: false, level}
   *  Returns {pack, idx, name, stats:{objects, deltas, ofs, ref, maxDepth, bytesBefore, bytesAfter}, entries}. */
  function writePack(objects, opts) {
    opts = opts || {};
    const window = opts.window === undefined ? 10 : opts.window, maxDepth = opts.depth === undefined ? 50 : opts.depth, useDelta = opts.delta !== false;
    const order = { commit: 0, tag: 1, tree: 2, blob: 3 };
    const nameHash = (s) => { let h = 0; for (let i = 0; i < (s || '').length; i++) { const c = s.charCodeAt(i); if (c !== 32) h = (h >>> 2) + (c << 24); h >>>= 0; } return h; };
    const list = objects.map((o, i) => ({ ...o, i, nh: nameHash(o.name) }));
    list.sort((a, b) => order[a.type] - order[b.type] || (a.type === 'commit' || a.type === 'tag' ? a.i - b.i : a.nh - b.nh || b.data.length - a.data.length || a.i - b.i));
    const parts = [], head = new Uint8Array(12); head.set(B.utf8('PACK')); head.set(B.be32(2), 4); head.set(B.be32(list.length), 8);
    parts.push(head); let pos = 12; const entries = [], placed = [];
    const stats = { objects: list.length, deltas: 0, ofs: 0, ref: 0, maxDepth: 0, bytesBefore: 0, bytesAfter: 0 };
    const hdr = (type, size) => { const o = []; let c = (type << 4) | (size & 15); size = Math.floor(size / 16); while (size) { o.push(c | 128); c = size & 127; size = Math.floor(size / 128); } o.push(c); return Uint8Array.from(o); };
    for (let k = 0; k < list.length; k++) {
      const o = list[k]; let best = null;
      if (useDelta && o.data.length >= 16) {
        const lo = Math.max(0, placed.length - window);
        for (let j = placed.length - 1; j >= lo; j--) {
          const b = placed[j]; if (b.type !== o.type || b.depth >= maxDepth) continue;
          if (b.data.length < o.data.length / 8) continue;
          if (!b.idx) b.idx = indexSource(b.data);
          const d = makeDelta(b.data, o.data, b.idx);
          const limit = best ? best.delta.length : Math.floor(o.data.length / 2) - 20;
          if (d.length < limit || (d.length === limit && best && b.depth < best.base.depth)) best = { delta: d, base: b };
        }
      }
      const start = pos; let body, h;
      if (best) {
        if (opts.refDelta) { h = B.concat([hdr(7, best.delta.length), B.fromHex(best.base.id)]); stats.ref++; }
        else { // negative offset encoding
          let ofs = start - best.base.offset; const bytes = [ofs & 127]; while ((ofs = Math.floor(ofs / 128) - 1) >= 0) bytes.unshift(128 | (ofs & 127));
          h = B.concat([hdr(6, best.delta.length), Uint8Array.from(bytes)]); stats.ofs++;
        }
        body = D.zlibCompress(best.delta, { level: opts.level }); o.depth = best.base.depth + 1; stats.deltas++;
      } else { h = hdr(TYPE_NUM[o.type], o.data.length); body = D.zlibCompress(o.data, { level: opts.level }); o.depth = 0; }
      const chunk = B.concat([h, body]); parts.push(chunk); o.offset = start; pos += chunk.length; placed.push(o);
      entries.push({ id: o.id, offset: start, crc: B.crc32(chunk), type: o.type, depth: o.depth, base: best ? best.base.id : null, size: o.data.length, packed: chunk.length });
      stats.maxDepth = Math.max(stats.maxDepth, o.depth); stats.bytesBefore += o.data.length; stats.bytesAfter += chunk.length;
      if (placed.length > window + 2) { const old = placed[placed.length - window - 3]; if (old) old.idx = null; }
    }
    const body = B.concat(parts), checksum = B.sha1(body), pack = B.concat([body, B.fromHex(checksum)]);
    return { pack, idx: buildIdx(entries, checksum), name: checksum, stats, entries };
  }
  return { readPack, PackFile, writePack, buildIdx, parseIdx, makeDelta, applyDelta, indexSource, TYPES };
});
