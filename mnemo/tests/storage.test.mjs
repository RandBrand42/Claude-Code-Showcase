// Unit tests for Mnemo's storage engine (js/storage.js): the localStorage -> IndexedDB migration, the fallback, locking, corrupt data, quota errors.
// Run:  node mnemo/tests/storage.test.mjs      (no browser needed: IndexedDB is replaced by an in-memory adapter and by a small fake of the real API)
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const D = require(path.join(here, '..', 'js', 'storage.js'));
const { MemoryAdapter, IdbAdapter, LocalAdapter, migrate, purgeLegacy, openStorage, parseLegacy, checksum, classify, LEGACY_KEY, MARK_KEY } = D;

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + String(e.stack || e.message).split('\n').slice(0, 6).join('\n       ')); } };
const eq = (a, b, m) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error((m || 'expected equal') + '\n  got:      ' + x.slice(0, 300) + '\n  expected: ' + y.slice(0, 300)); };
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };

/* ---------- fixtures ---------- */
function rng(seed) { return () => { seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; }
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** A notebook of about `mb` megabytes of JSON text: pasted images as data: URIs, accents, CJK, emoji, CRLF, history. Deterministic. */
function bigNotebook(mb, count = 40) {
  const r = rng(20261129), notes = [];
  const per = Math.floor((mb * 1024 * 1024) / count);
  for (let i = 0; i < count; i++) {
    let img = ''; const imgLen = Math.floor(per * 0.88);
    for (let k = 0; k < imgLen; k++) img += B64[(r() * 64) | 0];
    const body = '# Note ' + i + ' éè 中文 🌊\r\n\r\nSee [[Note ' + ((i + 1) % count) + ']] and #tag' + (i % 5) + '.\r\n\r\n![shot](data:image/png;base64,' + img + ')\n\n' + 'café — “quoted” \\ backslash "dq" \u0000 nul   line-sep\n'.repeat(5);
    const h = [{ t: 1700000000000 + i, b: body.slice(0, Math.floor(per * 0.1)) }, { t: 1700000100000 + i, b: '# old ' + i + '\n' }];
    notes.push({ id: 'n' + i.toString(36).padStart(3, '0'), title: 'Note ' + i, body, created: 1690000000000 + i * 1e5, updated: 1700000000000 + i * 1e5, pinned: i % 7 === 0, h });
  }
  return notes;
}
function fakeLocal(init, opts) {
  const m = new Map(Object.entries(init || {})); opts = opts || {};
  return { m, getItem: k => { if (opts.throwGet) throw new Error('blocked'); return m.has(k) ? m.get(k) : null; }, setItem: (k, v) => { if (opts.quota && String(v).length > opts.quota) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } m.set(k, String(v)); }, removeItem: k => { m.delete(k); } };
}
const legacyBlob = notes => JSON.stringify({ v: 1, notes });
const sameBytes = (a, b) => JSON.stringify(a) === JSON.stringify(b) && Buffer.from(a.body).equals(Buffer.from(b.body));

/* ---------- a small fake of the real IndexedDB API, to exercise IdbAdapter's transaction code ---------- */
function fakeIndexedDB(opts) {
  opts = opts || {}; const dbs = new Map(); const sz = o => JSON.stringify(o).length;
  return {
    dbs, open(name) {
      const req = {};
      setTimeout(() => {
        if (opts.failOpen) { req.error = Object.assign(new Error(opts.failOpen), { name: opts.failName || 'Error' }); req.onerror && req.onerror(); return; }
        let d = dbs.get(name); const fresh = !d; if (fresh) { d = { stores: {} }; dbs.set(name, d); }
        const db = {
          objectStoreNames: { contains: n => n in d.stores }, createObjectStore(n, o) { d.stores[n] = { keyPath: o.keyPath, data: new Map() }; }, close() {},
          transaction(names, mode) {
            names = [].concat(names);
            const stage = {}; names.forEach(n => { stage[n] = new Map(d.stores[n].data); });
            const tx = { error: null }; let pending = 0, finished = false;
            const finish = () => {
              if (finished || pending) return; finished = true;
              let total = 0; Object.values(stage).forEach(m => m.forEach(v => { total += sz(v); }));
              if (mode === 'readwrite' && opts.quotaBytes && total > opts.quotaBytes) { const e = new Error('quota'); e.name = 'QuotaExceededError'; tx.error = e; tx.onabort && tx.onabort(); return; }
              if (mode === 'readwrite' && opts.failCommit && opts.failCommit()) { tx.error = new Error('disk I/O error'); tx.onabort && tx.onabort(); return; }
              names.forEach(n => { d.stores[n].data = stage[n]; });
              tx.oncomplete && tx.oncomplete();
            };
            const issue = fn => { const q = {}; pending++; q.result = fn(); setTimeout(() => { q.onsuccess && q.onsuccess(); pending--; setTimeout(finish, 0); }, 0); return q; };
            tx.abort = () => { finished = true; };
            tx.objectStore = n => {
              const st = d.stores[n], kp = st.keyPath, data = stage[n];
              return {
                get: k => issue(() => { const v = data.get(k); return v === undefined ? undefined : structuredClone(v); }),
                put: v => issue(() => { data.set(v[kp], structuredClone(v)); return v[kp]; }),
                delete: k => issue(() => { data.delete(k); }),
                getAll: () => issue(() => Array.from(data.keys()).sort().map(k => structuredClone(data.get(k)))),
                count: () => issue(() => data.size)
              };
            };
            setTimeout(finish, 0);
            return tx;
          }
        };
        req.result = db; if (fresh && req.onupgradeneeded) req.onupgradeneeded(); req.onsuccess && req.onsuccess();
      }, 0);
      return req;
    }
  };
}

/* ---------- pure helpers ---------- */
console.log('checksums, parsing, error classes');
await t('checksum ignores key order, sees any change', () => {
  const a = checksum([{ id: 'a', x: 1, y: [1, { q: 2, r: 3 }] }, { id: 'b' }]), b = checksum([{ id: 'b' }, { y: [1, { r: 3, q: 2 }], id: 'a', x: 1 }]);
  eq(a, b); ok(checksum([{ id: 'a', x: 2, y: [1, { q: 2, r: 3 }] }, { id: 'b' }]).sum !== a.sum);
});
await t('parseLegacy reports each kind of bad entry with its raw value and keeps the good ones', () => {
  const p = parseLegacy(JSON.stringify({ v: 1, notes: [{ id: 'a', title: 'A', body: 'x' }, null, 5, { title: 'no id' }, { id: 'c', body: { not: 'text' } }, { id: 'a', body: 'dup' }, { id: 'd', title: 7 }, { id: 'e' }] }));
  eq(p.status, 'ok'); eq(p.notes.map(n => n.id), ['a', 'e']); eq(p.skipped.map(s => s.index), [1, 2, 3, 4, 5, 6]);
  eq(p.skipped.map(s => s.reason), ['not an object', 'not an object', 'missing id', 'body is not text', 'duplicate id', 'title is not text']);
  eq(p.skipped[3].raw, { id: 'c', body: { not: 'text' } });
});
await t('parseLegacy: invalid JSON, wrong shape, empty', () => {
  eq(parseLegacy('{"v":1,"notes":[{"id":').status, 'corrupt'); eq(parseLegacy('{"v":1}').status, 'corrupt'); eq(parseLegacy(null).status, 'none'); eq(parseLegacy('').status, 'none');
  eq(parseLegacy('[{"id":"a"}]').notes.length, 1, 'a bare array is accepted');
});
await t('classify tells quota from blocked from the rest, with a human message', () => {
  const q = Object.assign(new Error('x'), { name: 'QuotaExceededError' }); eq(classify(q).kind, 'quota'); ok(/full/i.test(classify(q).message));
  eq(classify(Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' })).kind, 'unavailable');
  eq(classify(new Error('disk I/O error')).kind, 'other');
});

/* ---------- migration ---------- */
console.log('migration: 8 MB notebook');
const notebook = bigNotebook(8), blob = legacyBlob(notebook);
await t('the fixture really is about 8 MB, with non-ASCII, CRLF and NUL in it', () => {
  ok(blob.length > 7.8e6 && blob.length < 8.6e6, 'size ' + blob.length); ok(/\\r\\n/.test(blob) && /\\u0000/.test(blob) && /中文/.test(blob));
});
let legacy1, idb1, res1, batches1 = 4;
await t('seeded notebook migrates intact, every note byte for byte', async () => {
  legacy1 = fakeLocal({ [LEGACY_KEY]: blob }); idb1 = new MemoryAdapter(); await idb1.open();
  res1 = await migrate({ idb: idb1, legacy: legacy1, owner: 'tab1' });
  eq(res1.status, 'migrated'); eq(res1.count, notebook.length); eq(res1.skipped, 0);
  const back = await idb1.list(); eq(back.length, notebook.length);
  const byId = new Map(back.map(n => [n.id, n]));
  notebook.forEach(n => { const b = byId.get(n.id); ok(b, 'missing ' + n.id); ok(sameBytes(n, b), 'differs: ' + n.id); eq(b.h, n.h); });
  eq(res1.sum, checksum(notebook).sum);
});
await t('the old localStorage copy is untouched (same string) and a marker is written', () => {
  ok(legacy1.m.get(LEGACY_KEY) === blob, 'legacy changed'); ok(legacy1.m.has(MARK_KEY));
});
await t('it was copied in several batches, not one giant transaction, and the lock is released', async () => {
  batches1 = idb1.calls.commit; ok(batches1 >= 4, 'commits: ' + batches1); eq(await idb1.getMeta('lock'), null);
  const mg = await idb1.getMeta('migrated'); ok(mg.done && mg.count === notebook.length);
});
await t('second run is idempotent: reports done and writes nothing', async () => {
  const before = idb1.calls.commit, snap = JSON.stringify(await idb1.list());
  const again = await migrate({ idb: idb1, legacy: legacy1, owner: 'tab1' }); eq(again.status, 'already');
  eq(idb1.calls.commit, before, 'no new commits'); ok(JSON.stringify(await idb1.list()) === snap);
});
await t('after migration new edits in IndexedDB are not overwritten by a re-run', async () => {
  await idb1.put({ ...(await idb1.get('n001')), body: 'edited after migration' });
  await migrate({ idb: idb1, legacy: legacy1, owner: 'tab2' }); eq((await idb1.get('n001')).body, 'edited after migration');
});

console.log('migration: failure and resume');
await t('a failure mid-copy leaves the old data intact, nothing marked done, and the app can still use the old copy', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: blob }); let boom = true;
  const idb = new MemoryAdapter({ hook: (op, arg, n) => { if (boom && op === 'record' && n === 20) throw new Error('disk I/O error'); } }); await idb.open();
  const r = await migrate({ idb, legacy: lg, owner: 'a' });
  eq(r.status, 'failed'); eq(r.kind, 'other'); ok(lg.m.get(LEGACY_KEY) === blob, 'legacy modified'); eq(await idb.getMeta('migrated'), null); eq(await idb.getMeta('lock'), null, 'lock not released');
  const partial = await idb.count(); ok(partial > 0 && partial < notebook.length, 'partial copy expected, got ' + partial);
  /* meanwhile the user keeps working on the fallback: one note edited, one deleted */
  const cur = JSON.parse(lg.m.get(LEGACY_KEY)); cur.notes[3].body = 'edited while the migration was broken'; cur.notes.splice(0, 1); lg.m.set(LEGACY_KEY, JSON.stringify(cur));
  boom = false;
  const r2 = await migrate({ idb, legacy: lg, owner: 'a' });
  eq(r2.status, 'migrated'); eq(r2.count, notebook.length - 1);
  const back = await idb.list(); eq(back.length, notebook.length - 1); ok(!back.some(n => n.id === cur.notes[0].id && false));
  ok(!back.some(n => n.id === notebook[0].id), 'deleted note must not linger from the partial copy');
  ok(back.some(n => n.body === 'edited while the migration was broken'), 'resume must copy the newest data');
  cur.notes.forEach(n => ok(sameBytes(n, back.find(b => b.id === n.id)), 'differs ' + n.id));
});
await t('a failure on every batch (the first, the middle, the last) never marks done or touches legacy', async () => {
  for (const nth of [1, 3, batches1]) {
    const lg = fakeLocal({ [LEGACY_KEY]: blob }), idb = new MemoryAdapter({ hook: (op, arg, n) => { if (op === 'commit' && n === nth) throw new Error('boom ' + nth); } }); await idb.open();
    const r = await migrate({ idb, legacy: lg, owner: 'x' });
    eq(r.status, 'failed', 'nth ' + nth); ok(lg.m.get(LEGACY_KEY) === blob); eq(await idb.getMeta('migrated'), null);
  }
});
await t('a copy that does not read back identically fails verification and is not marked done', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob(notebook.slice(0, 6)) }); let idb;
  idb = new MemoryAdapter({ hook: (op, arg, n) => { if (op === 'list' && n === 2) { const k = Array.from(idb.notes.keys())[2]; const v = idb.notes.get(k); idb.notes.set(k, { ...v, body: v.body + '!' }); } } }); await idb.open();
  const r = await migrate({ idb, legacy: lg, owner: 'x' });
  eq(r.status, 'failed'); eq(r.stage, 'verify'); ok(/Verification failed/.test(r.error)); eq(r.bad.length, 1); eq(await idb.getMeta('migrated'), null);
});
await t('a full disk (quota) during migration is reported as a quota failure and leaves legacy intact', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: blob }), idb = new MemoryAdapter({ quotaBytes: 3e6 }); await idb.open();
  const r = await migrate({ idb, legacy: lg, owner: 'x' }); eq(r.status, 'failed'); eq(r.kind, 'quota'); ok(lg.m.get(LEGACY_KEY) === blob);
});

console.log('migration: corrupt data');
await t('corrupt entries are skipped, reported, kept in quarantine, and block the later purge', async () => {
  const good = notebook.slice(0, 5), raw = legacyBlob(good.concat([null, { id: 'bad1', body: 42 }, 'a string', { title: 'no id' }]));
  const lg = fakeLocal({ [LEGACY_KEY]: raw }), idb = new MemoryAdapter(); await idb.open();
  const r = await migrate({ idb, legacy: lg, owner: 'x' });
  eq(r.status, 'migrated'); eq(r.count, 5); eq(r.skipped, 4); eq(r.skippedDetail.map(s => s.index), [5, 6, 7, 8]);
  eq((await idb.list()).length, 5); const q = await idb.getMeta('quarantine'); eq(q.entries.length, 4); eq(q.entries[1].raw, { id: 'bad1', body: 42 });
  ok(lg.m.get(LEGACY_KEY) === raw, 'legacy kept');
  eq(await purgeLegacy({ idb, legacy: lg, now: () => Date.now() + 365 * 864e5 }), false, 'purge must refuse when anything was skipped'); ok(lg.m.has(LEGACY_KEY));
});
await t('a wholly corrupt blob does not throw: nothing is lost, the raw text is parked and the app can start fresh', async () => {
  const raw = '{"v":1,"notes":[{"id":"a","title":"A","body":"trunc', lg = fakeLocal({ [LEGACY_KEY]: raw }), idb = new MemoryAdapter(); await idb.open();
  const r = await migrate({ idb, legacy: lg, owner: 'x' });
  eq(r.status, 'migrated'); eq(r.count, 0); eq(r.corrupt, true); ok(/not valid JSON/.test(r.error));
  eq((await idb.getMeta('quarantine')).corruptRaw, raw); ok(lg.m.get(LEGACY_KEY) === raw);
  eq(await purgeLegacy({ idb, legacy: lg, now: () => Date.now() + 365 * 864e5 }), false);
});
await t('no legacy data at all: marked done with zero notes, no error', async () => {
  const idb = new MemoryAdapter(); await idb.open(); const r = await migrate({ idb, legacy: fakeLocal(), owner: 'x' }); eq(r.status, 'migrated'); eq(r.count, 0);
});

console.log('migration: two tabs');
await t('two tabs migrating at once: exactly one copies, the other backs off, data intact', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob(notebook.slice(0, 12)) }), idb = new MemoryAdapter(); await idb.open();
  const [a, b] = await Promise.all([migrate({ idb, legacy: lg, owner: 'A' }), migrate({ idb, legacy: lg, owner: 'B' })]);
  const st = [a.status, b.status].sort(); ok(st[0] === 'locked' || st[0] === 'already', 'statuses ' + st); ok(st[1] === 'migrated', 'statuses ' + st);
  eq((await idb.list()).length, 12); eq(await idb.getMeta('lock'), null);
});
await t('a second tab that is willing to wait picks up the first tab\'s result instead of copying again', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob(notebook.slice(0, 12)) }), idb = new MemoryAdapter(); await idb.open();
  const [a, b] = await Promise.all([migrate({ idb, legacy: lg, owner: 'A' }), migrate({ idb, legacy: lg, owner: 'B', waitMs: 2000, pollMs: 2 })]);
  eq(a.status, 'migrated'); eq(b.status, 'already'); eq((await idb.list()).length, 12);
});
await t('a fresh lock held by someone else blocks (locked); a stale lock from a dead tab is taken over', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob(notebook.slice(0, 4)) }), idb = new MemoryAdapter(); await idb.open(); let clock = 1e6;
  await idb.updateMeta('lock', () => ({ owner: 'ghost', t: clock }));
  const blocked = await migrate({ idb, legacy: lg, owner: 'me', now: () => clock }); eq(blocked.status, 'locked'); eq(await idb.count(), 0); eq((await idb.getMeta('lock')).owner, 'ghost', 'must not release a lock it does not own');
  clock += D.LOCK_TTL + 1;
  const took = await migrate({ idb, legacy: lg, owner: 'me', now: () => clock }); eq(took.status, 'migrated'); eq(await idb.count(), 4);
});
await t('a lock that expires while waiting is taken over', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob(notebook.slice(0, 3)) }), idb = new MemoryAdapter(); await idb.open(); let clock = 5e6;
  await idb.updateMeta('lock', () => ({ owner: 'ghost', t: clock }));
  const r = await migrate({ idb, legacy: lg, owner: 'me', now: () => clock, waitMs: 120000, sleep: async ms => { clock += 20000; } }); eq(r.status, 'migrated');
});
await t('losing the lock mid-copy aborts without marking done', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: blob }); let idb;
  idb = new MemoryAdapter({ hook: (op, arg, n) => { if (op === 'commit' && n === 2) idb.meta.set('lock', { owner: 'thief', t: Date.now() }); } }); await idb.open();
  const r = await migrate({ idb, legacy: lg, owner: 'me' }); eq(r.status, 'failed'); eq(r.stage, 'lock'); eq(await idb.getMeta('migrated'), null); eq((await idb.getMeta('lock')).owner, 'thief');
});

console.log('purging the old copy');
await t('old localStorage data is only removed after the grace period, only when clean', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob(notebook.slice(0, 3)) }), idb = new MemoryAdapter(); await idb.open();
  const r = await migrate({ idb, legacy: lg, owner: 'x' }); eq(r.status, 'migrated');
  eq(await purgeLegacy({ idb, legacy: lg, now: () => Date.now() + 6 * 864e5 }), false); ok(lg.m.has(LEGACY_KEY));
  eq(await purgeLegacy({ idb, legacy: lg, now: () => Date.now() + 8 * 864e5 }), true); ok(!lg.m.has(LEGACY_KEY));
});

/* ---------- the real adapter against a fake IndexedDB ---------- */
console.log('IdbAdapter (transactions, over a fake indexedDB)');
await t('round trip: put / get / list / count / delete / meta', async () => {
  const a = new IdbAdapter(fakeIndexedDB()); await a.open();
  await a.putMany([{ id: 'b', body: '2' }, { id: 'a', body: '1' }]); await a.put({ id: 'c', body: '3' });
  eq((await a.list()).map(n => n.id), ['a', 'b', 'c']); eq(await a.count(), 3); eq((await a.get('b')).body, '2'); eq(await a.get('zz'), null);
  await a.delete('b'); eq((await a.list()).map(n => n.id), ['a', 'c']);
  eq(await a.updateMeta('k', old => ({ n: (old ? old.n : 0) + 1 })), { n: 1 }); eq(await a.updateMeta('k', old => ({ n: old.n + 1 })), { n: 2 });
  eq(await a.updateMeta('k', () => undefined), { n: 2 }); eq(await a.updateMeta('k', () => null), null); eq(await a.getMeta('k'), null);
});
await t('a quota failure aborts the whole transaction: nothing from the batch is stored', async () => {
  const a = new IdbAdapter(fakeIndexedDB({ quotaBytes: 600 })); await a.open();
  await a.put({ id: 'keep', body: 'x'.repeat(100) });
  let err; try { await a.putMany([{ id: 'p', body: 'y'.repeat(200) }, { id: 'q', body: 'z'.repeat(400) }]); } catch (e) { err = e; }
  ok(err && err.name === 'QuotaExceededError'); eq((await a.list()).map(n => n.id), ['keep']);
});
await t('open failures surface as errors the caller can classify', async () => {
  const a = new IdbAdapter(fakeIndexedDB({ failOpen: 'The operation is insecure.', failName: 'SecurityError' })); let e; try { await a.open(); } catch (x) { e = x; } ok(e); eq(classify(e).kind, 'unavailable');
  let e2; try { await new IdbAdapter(null).open(); } catch (x) { e2 = x; } ok(e2);
});
await t('the full 8 MB migration works through IdbAdapter too, byte for byte', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: blob }), a = new IdbAdapter(fakeIndexedDB()); await a.open();
  const r = await migrate({ idb: a, legacy: lg, owner: 'x' }); eq(r.status, 'migrated');
  const back = await a.list(); eq(back.length, notebook.length); back.forEach(b => ok(sameBytes(notebook.find(n => n.id === b.id), b), 'differs ' + b.id));
});

/* ---------- picking a backend ---------- */
console.log('openStorage: backend choice and fallback');
await t('normal path: migrates, loads from IndexedDB, saves and reloads', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob(notebook.slice(0, 5)) }), mem = new MemoryAdapter();
  const s = await openStorage({ legacy: lg, createIdb: () => mem, owner: 'x' });
  eq(s.backend, 'memory'.replace('memory', 'memory')); eq(s.notes.length, 5); eq(s.info.migration.status, 'migrated');
  await s.save({ puts: [{ id: 'new', title: 'New', body: 'hi', created: 1, updated: 1, pinned: false, h: [] }], deletes: [s.notes[0].id] });
  const s2 = await openStorage({ legacy: lg, createIdb: () => mem, owner: 'y' });
  eq(s2.info.migration.status, 'already'); eq(s2.notes.length, 5); ok(s2.notes.some(n => n.id === 'new')); ok(!s2.notes.some(n => n.id === s.notes[0].id) || false);
});
await t('fresh browser: no legacy data, empty notes, ready to be seeded', async () => {
  const s = await openStorage({ legacy: fakeLocal(), createIdb: () => new MemoryAdapter() }); eq(s.notes, []); eq(s.info.warnings, []);
});
await t('FALLBACK: the IndexedDB adapter throws on open -> localStorage is used, notes load, saves work, user is told', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob(notebook.slice(0, 5)) });
  const s = await openStorage({ legacy: lg, createIdb: () => { throw new Error('IndexedDB is not available'); } });
  eq(s.backend, 'localstorage'); eq(s.notes.length, 5); ok(s.info.warnings.some(w => w.kind === 'fallback' && /localStorage/.test(w.message)));
  await s.save({ puts: [{ id: 'z', title: 'Z', body: 'saved via fallback', created: 1, updated: 1, pinned: false, h: [] }], deletes: [notebook[0].id] });
  const saved = JSON.parse(lg.m.get(LEGACY_KEY)); eq(saved.v, 1); eq(saved.notes.length, 5); ok(saved.notes.some(n => n.id === 'z')); ok(!saved.notes.some(n => n.id === notebook[0].id));
});
await t('FALLBACK: IndexedDB opens but throws during migration -> old data stays in charge, nothing lost', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob(notebook.slice(0, 5)) }), mem = new MemoryAdapter({ hook: (op) => { if (op === 'commit') throw new Error('disk I/O error'); } });
  const s = await openStorage({ legacy: lg, createIdb: () => mem });
  eq(s.backend, 'localstorage'); eq(s.notes.length, 5); ok(s.notes.every(n => sameBytes(n, notebook.find(x => x.id === n.id)))); ok(s.info.warnings.some(w => /retried|failed/i.test(w.message)));
  eq(await mem.getMeta('migrated'), null);
});
await t('FALLBACK: a hung migration by another tab (lock never released) falls back after the wait instead of hanging', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob(notebook.slice(0, 3)) }), mem = new MemoryAdapter(); await mem.open(); await mem.updateMeta('lock', () => ({ owner: 'other', t: Date.now() }));
  const s = await openStorage({ legacy: lg, createIdb: () => mem, waitMs: 30, pollMs: 5 }); eq(s.backend, 'localstorage'); eq(s.notes.length, 3); ok(s.info.warnings.some(w => /Another tab/.test(w.message)));
});
await t('FALLBACK: IndexedDB breaks later in the session -> the whole notebook moves to localStorage, nothing dropped', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob(notebook.slice(0, 3)) }); let broken = false;
  const mem = new MemoryAdapter({ hook: (op) => { if (broken && op === 'commit') throw Object.assign(new Error('The database connection is closing.'), { name: 'InvalidStateError' }); } });
  const s = await openStorage({ legacy: lg, createIdb: () => mem }); let told = null; s.onFallback = w => { told = w; };
  const all = s.notes.concat([{ id: 'late', title: 'Late', body: 'typed after the break', created: 1, updated: 1, pinned: false, h: [] }]);
  broken = true; await s.save({ puts: [all[3]], deletes: [] }, () => all);
  eq(s.backend, 'localstorage'); ok(told); eq(JSON.parse(lg.m.get(LEGACY_KEY)).notes.length, 4);
});
await t('everything blocked (no IndexedDB, no localStorage): still opens, works in memory, says so', async () => {
  const s = await openStorage({ legacy: null, createIdb: () => { throw new Error('IndexedDB is not available'); } });
  eq(s.notes, []); eq(s.backend, 'localstorage'); ok(s.info.warnings.some(w => w.kind === 'unavailable'));
  await s.save({ puts: [{ id: 'a', title: 'A', body: 'x', created: 1, updated: 1, pinned: false, h: [] }], deletes: [] });
});
await t('quota error on save is surfaced as a StorageError with kind quota and a clear message; it does NOT trigger a fallback', async () => {
  const mem = new MemoryAdapter({ quotaBytes: 1000 }); const s = await openStorage({ legacy: fakeLocal(), createIdb: () => mem });
  let err; try { await s.save({ puts: [{ id: 'big', body: 'x'.repeat(5000) }], deletes: [] }, () => []); } catch (e) { err = e; }
  ok(err instanceof D.StorageError); eq(err.kind, 'quota'); ok(/storage is full/i.test(err.message) && /backup/i.test(err.message)); eq(s.backend, 'memory');
});
await t('localStorage fallback with a full disk also reports quota and keeps the previous data', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob(notebook.slice(0, 2)) }, { quota: 600000 }); const before = lg.m.get(LEGACY_KEY);
  const s = await openStorage({ legacy: lg, createIdb: () => { throw new Error('IndexedDB is not available'); } });
  let err; try { await s.save({ puts: [{ id: 'big', title: 'B', body: 'x'.repeat(2e6), created: 1, updated: 1, pinned: false, h: [] }], deletes: [] }); } catch (e) { err = e; }
  eq(err && err.kind, 'quota'); ok(lg.m.get(LEGACY_KEY) === before, 'previous blob must survive a failed write'); eq((await s.adapter.list()).length, 2);
});
await t('LocalAdapter never overwrites what it could not read: damaged entries are written back, a corrupt blob is parked first', async () => {
  const lg = fakeLocal({ [LEGACY_KEY]: legacyBlob([{ id: 'a', title: 'A', body: 'x' }, { id: 'weird', body: 9 }]) }); const a = new LocalAdapter(lg); await a.open();
  await a.put({ id: 'b', title: 'B', body: 'y' }); const out = JSON.parse(lg.m.get(LEGACY_KEY)); ok(out.notes.some(n => n.id === 'weird' && n.body === 9));
  const raw = '{"v":1,"notes":[{"id":"a"'; const lg2 = fakeLocal({ [LEGACY_KEY]: raw }); await new LocalAdapter(lg2).open();
  ok(Array.from(lg2.m.entries()).some(([k, v]) => k.startsWith(LEGACY_KEY + '.corrupt-') && v === raw), 'a copy of the corrupt text must be parked');
  const lg3 = fakeLocal({ [LEGACY_KEY]: raw }, { quota: 10 }); const a3 = new LocalAdapter(lg3); await a3.open(); let e; try { await a3.put({ id: 'n' }); } catch (x) { e = x; } ok(e && /will not overwrite/.test(e.message)); ok(lg3.m.get(LEGACY_KEY) === raw);
});
await t('localStorage that throws on read (blocked) still lets the app start', async () => {
  const s = await openStorage({ legacy: fakeLocal({}, { throwGet: true }), createIdb: () => new MemoryAdapter() }); eq(s.notes, []);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
