/* TABULA - heap.js : table storage on slotted 4 KB pages.
 *
 * Page:  [header 24 bytes][slot array grows up ->  ...free space...  <- records grow down from the end of the page]
 *   header: type u8 | n slots u16 @2 | pageLSN u32 @4 | next page u32 @8 | free-space end u16 @12
 *   slot i (4 bytes at 24+4i): record offset u16, record length u16;  offset 0 = free slot (slots are reused)
 * Tuple: xmin u32 | xmax u32 | prev (page u32, slot u16) | ncols u8 | values (tag-length-value)
 *   xmin / xmax are transaction ids (MVCC); xmax 0 = not deleted; prev links an updated row to its older version (the version chain).
 * A rid is the number page*4096+slot.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./storage.js'), require('./values.js'));
  else { root.Tabula = root.Tabula || {}; root.Tabula.heap = factory(root.Tabula.storage, root.Tabula.values); }
})(typeof window !== 'undefined' ? window : globalThis, function (S, V) {
  'use strict';
  const { PAGE, HDR, T_HEAP, O_N, O_NEXT, O_FREEEND } = S;
  const TUP = 15; // tuple header bytes
  const MAX_TUPLE = PAGE - HDR - 4;
  const ridOf = (page, slot) => page * 4096 + slot;
  const ridPage = (rid) => Math.floor(rid / 4096), ridSlot = (rid) => rid % 4096;

  function initPage(f, next) { f.data.fill(0); f.data[0] = T_HEAP; f.dv.setUint16(O_N, 0, true); f.dv.setUint32(O_NEXT, next || 0, true); f.dv.setUint16(O_FREEEND, PAGE, true); }
  const nSlots = (f) => f.dv.getUint16(O_N, true);
  const slotOff = (f, i) => f.dv.getUint16(HDR + 4 * i, true), slotLen = (f, i) => f.dv.getUint16(HDR + 4 * i + 2, true);
  function liveBytes(f) { let s = 0; const n = nSlots(f); for (let i = 0; i < n; i++) if (slotOff(f, i)) s += slotLen(f, i); return s; }
  const contiguous = (f) => f.dv.getUint16(O_FREEEND, true) - (HDR + 4 * nSlots(f));
  const totalFree = (f) => PAGE - HDR - 4 * nSlots(f) - liveBytes(f);
  function compact(f) {
    const n = nSlots(f), recs = [];
    for (let i = 0; i < n; i++) { const o = slotOff(f, i); if (o) recs.push([i, f.data.slice(o, o + slotLen(f, i))]); }
    let end = PAGE;
    for (const [i, b] of recs) { end -= b.length; f.data.set(b, end); f.dv.setUint16(HDR + 4 * i, end, true); }
    f.data.fill(0, HDR + 4 * n, end); f.dv.setUint16(O_FREEEND, end, true);
  }
  /** place bytes in the page; returns the slot or -1 if it does not fit */
  function insertBytes(f, bytes) {
    const n = nSlots(f); let slot = -1;
    for (let i = 0; i < n; i++) if (!slotOff(f, i)) { slot = i; break; }
    const need = bytes.length + (slot < 0 ? 4 : 0);
    if (contiguous(f) < need) { if (totalFree(f) < need) return -1; compact(f); if (contiguous(f) < need) return -1; }
    if (slot < 0) { slot = n; f.dv.setUint16(O_N, n + 1, true); }
    const end = f.dv.getUint16(O_FREEEND, true) - bytes.length;
    f.data.set(bytes, end); f.dv.setUint16(O_FREEEND, end, true);
    f.dv.setUint16(HDR + 4 * slot, end, true); f.dv.setUint16(HDR + 4 * slot + 2, bytes.length, true);
    return slot;
  }
  function removeSlot(f, slot) {
    f.dv.setUint16(HDR + 4 * slot, 0, true); f.dv.setUint16(HDR + 4 * slot + 2, 0, true);
    let n = nSlots(f); while (n > 0 && !slotOff(f, n - 1)) n--;
    f.dv.setUint16(O_N, n, true);
    if (n === 0) f.dv.setUint16(O_FREEEND, PAGE, true);
  }
  /** build tuple bytes */
  function makeTuple(xmin, prevRid, vals) {
    const size = TUP + V.sizeOfRow(vals); const b = new Uint8Array(size); const dv = new DataView(b.buffer);
    dv.setUint32(0, xmin, true); dv.setUint32(4, 0, true);
    if (prevRid) { dv.setUint32(8, ridPage(prevRid), true); dv.setUint16(12, ridSlot(prevRid) + 1, true); }
    b[14] = vals.length; V.encodeInto(b, TUP, vals); return b;
  }
  /** header of the tuple in slot (null if the slot is free) */
  function header(f, slot) {
    if (slot >= nSlots(f)) return null; const o = slotOff(f, slot); if (!o) return null;
    const pg = f.dv.getUint32(o + 8, true), ps = f.dv.getUint16(o + 12, true);
    return { xmin: f.dv.getUint32(o, true), xmax: f.dv.getUint32(o + 4, true), prev: ps ? ridOf(pg, ps - 1) : 0, ncols: f.data[o + 14], off: o, len: slotLen(f, slot) };
  }
  function row(f, h) { const out = new Array(h.ncols); V.decodeFrom(f.data, h.off + TUP, h.ncols, out); return out; }
  const xmaxOffset = (f, slot) => slotOff(f, slot) + 4;

  class HeapFile {
    constructor(pool, first) { this.pool = pool; this.first = first; this.pages = []; this.free = []; this.hole = false; if (first) this.load(); }
    static create(pool, m) { const f = pool.alloc(m); initPage(f, 0); return f.id; }
    load() {
      this.pages = []; this.free = []; let id = this.first; const seen = new Set();
      while (id && !seen.has(id)) { seen.add(id); const f = this.pool.fetch(id); this.pages.push(id); this.free.push(totalFree(f)); id = f.dv.getUint32(O_NEXT, true); }
    }
    /** insert tuple bytes inside mtr m; returns the rid */
    insert(m, bytes) {
      if (bytes.length > MAX_TUPLE) throw new V.SqlError(`row too large (${bytes.length} bytes; a page holds ${MAX_TUPLE})`, 0, 0, 'constraint');
      const need = bytes.length + 4;
      let idx = -1;
      const last = this.pages.length - 1;
      if (this.free[last] >= need) idx = last;
      else if (this.hole) { for (let i = 0; i < last; i++) if (this.free[i] >= need) { idx = i; break; } if (idx < 0) this.hole = false; }
      if (idx >= 0) {
        const f = m.page(this.pages[idx]); const slot = insertBytes(f, bytes);
        if (slot >= 0) { this.free[idx] = totalFree(f); return ridOf(f.id, slot); }
        this.free[idx] = totalFree(f);
      }
      const prev = m.page(this.pages[last]); const nf = this.pool.alloc(m); initPage(nf, 0);
      prev.dv.setUint32(O_NEXT, nf.id, true);
      this.pages.push(nf.id); this.free.push(0);
      const slot = insertBytes(nf, bytes); this.free[this.pages.length - 1] = totalFree(nf);
      return ridOf(nf.id, slot);
    }
    setXmax(m, rid, xmax) { const f = m.page(ridPage(rid)); f.dv.setUint32(xmaxOffset(f, ridSlot(rid)), xmax, true); }
    remove(m, rid) {
      const f = m.page(ridPage(rid)); removeSlot(f, ridSlot(rid));
      const i = this.pages.indexOf(f.id); if (i >= 0) { this.free[i] = totalFree(f); this.hole = true; }
    }
    /** frame for read-only access (no mtr) */
    frame(pageId) { return this.pool.fetch(pageId); }
    /** every tuple slot: callback(frame, slot, header) */
    forEach(cb) { for (const pid of this.pages) { const f = this.pool.fetch(pid); const n = nSlots(f); for (let s = 0; s < n; s++) { const h = header(f, s); if (h) cb(f, s, h, pid); } } }
    /** release every page (DROP TABLE) */
    dropAll(m) { for (const pid of this.pages) this.pool.free(m, pid); this.pages = []; this.free = []; }
  }

  return { TUP, MAX_TUPLE, ridOf, ridPage, ridSlot, initPage, nSlots, slotOff, slotLen, liveBytes, contiguous, totalFree, compact, insertBytes, removeSlot, makeTuple, header, row, HeapFile };
});
