/* LOOM - persist.js : keeps the operation log in IndexedDB (fallback: localStorage) so a document survives a reload.
 * The log is a set keyed by "replica:seq", so every tab can append without coordinating and a re-save is harmless. */
(function () {
  'use strict';
  const L = (window.Loom = window.Loom || {});

  function openIDB(name) {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('no indexedDB'));
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('ops');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('blocked'));
    });
  }
  const wrap = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  async function idbStore(room) {
    const db = await openIDB('loom-' + room);
    const store = (mode) => db.transaction('ops', mode).objectStore('ops');
    return {
      kind: 'indexeddb',
      load: () => wrap(store('readonly').getAll()),
      save: (ops) => new Promise((res, rej) => { const tx = db.transaction('ops', 'readwrite'), os = tx.objectStore('ops'); for (const op of ops) os.put(op, op.r + ':' + op.n); tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); }),
      clear: () => wrap(store('readwrite').clear()),
    };
  }
  function lsStore(room) {
    const key = 'loom:ops:' + room;
    const read = () => { try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) { return []; } };
    return {
      kind: 'localStorage',
      load: async () => read(),
      save: async (ops) => {
        const have = new Map(read().map((o) => [o.r + ':' + o.n, o]));
        for (const op of ops) have.set(op.r + ':' + op.n, op);
        try { localStorage.setItem(key, JSON.stringify([...have.values()])); } catch (e) { /* quota or disabled: the document simply will not survive a reload */ }
      },
      clear: async () => { try { localStorage.removeItem(key); } catch (e) { /* ignore */ } },
    };
  }
  const memStore = () => { const m = new Map(); return { kind: 'memory', load: async () => [...m.values()], save: async (ops) => ops.forEach((o) => m.set(o.r + ':' + o.n, o)), clear: async () => m.clear() }; };

  L.persist = {
    async open(room, forceLS) {
      if (!forceLS) { try { return await idbStore(room); } catch (e) { /* fall through */ } }
      try { localStorage.setItem('loom:probe', '1'); localStorage.removeItem('loom:probe'); return lsStore(room); } catch (e) { return memStore(); }
    },
  };
})();
