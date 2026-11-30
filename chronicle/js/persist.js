/* CHRONICLE - persist.js : keeps the repository (as a .tar of a real .git directory) in IndexedDB, with a localStorage fallback. */
(function (root, factory) { root.Chron = root.Chron || {}; root.Chron.persist = factory(); })(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const DB = 'chronicle-v1', STORE = 'kv', KEY = 'repo', LS = 'chronicle.repo.b64';
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return btoa(s); };
  const unb64 = (s) => { const bin = atob(s), o = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i); return o; };
  function open() {
    return new Promise((resolve, reject) => {
      try { const rq = indexedDB.open(DB, 1); rq.onupgradeneeded = () => rq.result.createObjectStore(STORE); rq.onsuccess = () => resolve(rq.result); rq.onerror = () => reject(rq.error); rq.onblocked = () => reject(new Error('blocked')); }
      catch (e) { reject(e); }
    });
  }
  const tx = (db, mode, fn) => new Promise((resolve, reject) => { const t = db.transaction(STORE, mode), st = t.objectStore(STORE), rq = fn(st); t.oncomplete = () => resolve(rq && rq.result); t.onerror = () => reject(t.error); t.onabort = () => reject(t.error); });
  async function load() {
    try { const db = await open(); const v = await tx(db, 'readonly', (s) => s.get(KEY)); db.close(); if (v) return { bytes: new Uint8Array(v), via: 'indexeddb' }; } catch (e) { /* fall through to localStorage */ }
    try { const s = localStorage.getItem(LS); if (s) return { bytes: unb64(s), via: 'localstorage' }; } catch (e) { /* storage unavailable */ }
    return null;
  }
  async function save(bytes) {
    try { const db = await open(); await tx(db, 'readwrite', (s) => s.put(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), KEY)); db.close(); try { localStorage.removeItem(LS); } catch (e) { /* ignore */ } return 'indexeddb'; }
    catch (e) { try { if (bytes.length < 3.2e6) { localStorage.setItem(LS, b64(bytes)); return 'localstorage'; } } catch (e2) { /* quota */ } }
    return null;
  }
  async function clear() { try { const db = await open(); await tx(db, 'readwrite', (s) => s.delete(KEY)); db.close(); } catch (e) { /* ignore */ } try { localStorage.removeItem(LS); } catch (e) { /* ignore */ } }
  return { load, save, clear };
});
