/* ATTEND - ckpt.js : checkpoints. A small self-describing binary format (magic, version, JSON header, aligned raw tensors) that holds
 * the config, tokenizer, weights and optionally AdamW state; plus IndexedDB helpers. Pure UMD: window.Attend.ckpt / require('./ckpt.js'). */
(function (g) {
  'use strict';
  const isNode = typeof module === 'object' && module.exports;
  const MAGIC = [0x41, 0x54, 0x4e, 0x44]; // "ATND"
  const te = new TextEncoder(), td = new TextDecoder('utf-8');

  /**
   * data: { cfg, tokenizer (json), params: [Tensor-like {name,shape,data}], optimizer?: {t, m:[Float32Array], v:[Float32Array]}, extra? }.
   * Weights are stored in the dtype they have in memory (Float32 for training, Float64 for tests), so a round trip is bit-exact.
   */
  function serialize(data) {
    const tensors = []; let off = 0; const blobs = [];
    const add = (name, shape, arr) => { off = (off + 7) & ~7; const dtype = arr instanceof Float64Array ? 'f64' : 'f32'; tensors.push({ name, shape, dtype, offset: off, length: arr.length }); blobs.push([off, arr]); off += arr.byteLength; };
    for (const p of data.params) add(p.name, p.shape, p.data);
    if (data.optimizer) data.params.forEach((p, i) => { add('opt.m.' + p.name, p.shape, data.optimizer.m[i]); add('opt.v.' + p.name, p.shape, data.optimizer.v[i]); });
    const header = JSON.stringify({ format: 'attend-checkpoint', version: 1, cfg: data.cfg, tokenizer: data.tokenizer, optT: data.optimizer ? data.optimizer.t : null, extra: data.extra || null, tensors });
    let hb = te.encode(header); const hlen = (hb.length + 7) & ~7, start = 12 + hlen, out = new Uint8Array(start + off);
    out.set(MAGIC, 0); const dv = new DataView(out.buffer); dv.setUint32(4, 1, true); dv.setUint32(8, hlen, true); out.set(hb, 12); for (let i = hb.length; i < hlen; i++) out[12 + i] = 0x20;
    for (const [o, arr] of blobs) out.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), start + o);
    return out;
  }
  function deserialize(bytes) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    for (let i = 0; i < 4; i++) if (bytes[i] !== MAGIC[i]) throw new Error('not an Attend checkpoint');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), ver = dv.getUint32(4, true), hlen = dv.getUint32(8, true);
    if (ver !== 1) throw new Error('unsupported checkpoint version ' + ver);
    const h = JSON.parse(td.decode(bytes.subarray(12, 12 + hlen))), start = 12 + hlen, tensors = {};
    for (const t of h.tensors) {
      const nbytes = t.length * (t.dtype === 'f64' ? 8 : 4), copy = new Uint8Array(nbytes); copy.set(bytes.subarray(start + t.offset, start + t.offset + nbytes));
      tensors[t.name] = t.dtype === 'f64' ? new Float64Array(copy.buffer) : new Float32Array(copy.buffer);
    }
    return { cfg: h.cfg, tokenizer: h.tokenizer, tensors, optT: h.optT, extra: h.extra, shapes: Object.fromEntries(h.tensors.map((t) => [t.name, t.shape])) };
  }
  /** Copy checkpoint weights into a model with the same config (any dtype). Throws if a tensor is missing or the wrong size. */
  function applyWeights(model, ck) {
    for (const p of model.params) { const a = ck.tensors[p.name]; if (!a || a.length !== p.size) throw new Error('checkpoint does not match the model at ' + p.name); p.data.set(a); }
  }
  function applyOptimizer(opt, model, ck) {
    if (ck.optT === null || ck.optT === undefined) return false;
    opt.t = ck.optT; model.params.forEach((p, i) => { opt.m[i].set(ck.tensors['opt.m.' + p.name]); opt.v[i].set(ck.tensors['opt.v.' + p.name]); }); return true;
  }

  // ------------------------------------------------------------------------------------------------ IndexedDB (browser only)
  const DB = 'attend', STORE = 'checkpoints';
  function open() {
    return new Promise((res, rej) => {
      if (typeof indexedDB === 'undefined') return rej(new Error('IndexedDB is not available'));
      const rq = indexedDB.open(DB, 1);
      rq.onupgradeneeded = () => { rq.result.createObjectStore(STORE); };
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error || new Error('IndexedDB open failed'));
    });
  }
  function tx(mode, fn) {
    return open().then((db) => new Promise((res, rej) => {
      const t = db.transaction(STORE, mode), st = t.objectStore(STORE), rq = fn(st);
      t.oncomplete = () => { db.close(); res(rq ? rq.result : undefined); }; t.onerror = () => { db.close(); rej(t.error); }; t.onabort = () => { db.close(); rej(t.error || new Error('aborted')); };
    }));
  }
  const idbSave = (key, bytes) => tx('readwrite', (st) => st.put({ bytes, saved: Date.now(), size: bytes.length }, key));
  const idbLoad = (key) => tx('readonly', (st) => st.get(key));
  const idbDelete = (key) => tx('readwrite', (st) => st.delete(key));
  const idbKeys = () => tx('readonly', (st) => st.getAllKeys());

  const api = { serialize, deserialize, applyWeights, applyOptimizer, idbSave, idbLoad, idbDelete, idbKeys };
  if (isNode) module.exports = api; else { g.Attend = g.Attend || {}; g.Attend.ckpt = api; }
})(typeof self !== 'undefined' ? self : this);
