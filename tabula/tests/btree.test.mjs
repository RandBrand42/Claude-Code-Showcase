// B+tree property tests: 200 random operation sequences (inserts, deletes, point lookups, ascending and descending range scans, bulk loads)
// are applied to the tree and to a sorted-array oracle; after EVERY operation the structural invariants are checked (ordering, separators,
// leaf links in both directions, equal leaf depth, node size, minimum occupancy) and periodically the full contents are compared.
import { harness, rng, S, V, BT } from './lib.mjs';
const { check, done, info } = harness('btree');
const { BTree, cmpEntry } = BT;

function newTree(opts) {
  const disk = new S.Disk(), wal = new S.WAL(disk), pool = new S.BufferPool(disk, wal, 48, 'lru');
  const m = pool.mtr(); const tree = BTree.create(pool, m, opts); m.commit(null);
  return { tree, pool, disk, wal };
}
function oracleInsert(arr, key, rid) { let lo = 0, hi = arr.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (cmpEntry(arr[mid][0], arr[mid][1], key, rid) < 0) lo = mid + 1; else hi = mid; } if (lo < arr.length && cmpEntry(arr[lo][0], arr[lo][1], key, rid) === 0) return false; arr.splice(lo, 0, [key, rid]); return true; }
function oracleDelete(arr, key, rid) { let lo = 0, hi = arr.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (cmpEntry(arr[mid][0], arr[mid][1], key, rid) < 0) lo = mid + 1; else hi = mid; } if (lo < arr.length && cmpEntry(arr[lo][0], arr[lo][1], key, rid) === 0) { arr.splice(lo, 1); return true; } return false; }
const sameEntries = (a, b) => a.length === b.length && a.every((e, i) => cmpEntry(e[0], e[1], b[i][0], b[i][1]) === 0);
function oracleRange(arr, lo, loIncl, hi, hiIncl, desc) {
  const out = arr.filter(([k]) => { if (lo) { const c = BTree.cmpPrefix(k, lo); if (loIncl ? c < 0 : c <= 0) return false; } if (hi) { const c = BTree.cmpPrefix(k, hi); if (hiIncl ? c > 0 : c >= 0) return false; } return true; });
  return desc ? out.slice().reverse() : out;
}

let ops = 0, invChecks = 0, splits = 0, merges = 0, borrows = 0, rootSplits = 0, collapses = 0, scans = 0, maxHeight = 0;
const SEQS = 200;
for (let seq = 0; seq < SEQS; seq++) {
  const r = rng(1000 + seq);
  const maxKeys = [0, 0, 3, 4, 5, 8, 16][seq % 7], ncols = seq % 3 === 2 ? 2 : 1, textKeys = seq % 4 === 1, longText = seq % 8 === 1;
  const { tree } = newTree({ ncols, maxKeys, unique: false });
  const arr = []; let nextRid = 4096 * 7 + 1;
  const mkKey = () => {
    const a = textKeys ? (r() < 0.1 ? null : 'k' + String(Math.floor(r() * 400)).padStart(3, '0') + (longText ? 'x'.repeat(Math.floor(r() * 200)) : '')) : (r() < 0.05 ? null : Math.floor(r() * (seq % 5 === 0 ? 30 : 600)) - 100);
    return ncols === 1 ? [a] : [a, Math.floor(r() * 5)];
  };
  const opsN = 150 + Math.floor(r() * 250);
  const bulk = seq % 10 === 3;
  if (bulk) { // start from a bulk-loaded tree of random size
    const n = Math.floor(r() * 900); const es = [];
    for (let i = 0; i < n; i++) { const k = mkKey(); const rid = nextRid++; es.push([k, rid]); }
    es.sort((x, y) => cmpEntry(x[0], x[1], y[0], y[1]));
    tree.bulkLoad(es, () => tree.pool.mtr(), 0.5 + r() * 0.5); es.forEach(([k, rid]) => oracleInsert(arr, k, rid));
    const st = tree.check(); check(st.errors.length === 0 && st.entries === arr.length, `seq ${seq}: bulk load of ${n} entries is a valid tree`, st.errors[0]);
  }
  for (let o = 0; o < opsN; o++) {
    const dice = r(); const phase = o < opsN * 0.55 ? 0.72 : 0.3; // grow, then shrink
    const m = tree.pool.mtr();
    if (dice < phase) {
      let key, rid; if (arr.length && r() < 0.08) { [key, rid] = arr[Math.floor(r() * arr.length)]; } else { key = mkKey(); rid = nextRid++; }
      const a = tree.insert(m, key, rid); m.commit(null); const b = oracleInsert(arr, key, rid); check(a === b, `seq ${seq} op ${o}: insert result matches oracle`);
    } else if (dice < 0.9) {
      let key, rid; if (arr.length && r() < 0.9) { [key, rid] = arr[Math.floor(r() * arr.length)]; } else { key = mkKey(); rid = 99999; }
      const a = tree.delete(m, key, rid); m.commit(null); const b = oracleDelete(arr, key, rid); check(a === b, `seq ${seq} op ${o}: delete result matches oracle`);
    } else {
      m.commit(null);
      const mkBound = () => { if (r() < 0.25) return null; if (arr.length && r() < 0.7) { const k = arr[Math.floor(r() * arr.length)][0]; return ncols === 2 && r() < 0.5 ? [k[0]] : k.slice(); } return mkKey().slice(0, 1 + (r() < 0.3 ? 1 : 0) * (ncols - 1)); };
      const lo = mkBound(), hi = mkBound(), li = r() < 0.5, hiI = r() < 0.5, desc = r() < 0.4;
      const got = Array.from(tree.range(lo, li, hi, hiI, desc)), want = oracleRange(arr, lo, li, hi, hiI, desc); scans++;
      check(sameEntries(got, want), `seq ${seq} op ${o}: range scan (${desc ? 'desc' : 'asc'}) matches oracle`, `${got.length} vs ${want.length}`);
    }
    ops++;
    const st = tree.check(); invChecks++;
    if (st.errors.length) { check(false, `seq ${seq} op ${o}: invariants`, st.errors.slice(0, 3).join('; ')); break; }
    check(st.entries === arr.length, `seq ${seq} op ${o}: entry count ${st.entries} = ${arr.length}`);
    for (const e of tree.events) { if (e.type === 'split') splits++; else if (e.type === 'merge') merges++; else if (e.type === 'borrow') borrows++; else if (e.type === 'rootsplit') rootSplits++; else if (e.type === 'collapse') collapses++; }
    if (st.height > maxHeight) maxHeight = st.height;
    if (o % 40 === 39) { const all = Array.from(tree.scanAll()); check(sameEntries(all, arr), `seq ${seq} op ${o}: full scan equals oracle`); }
  }
  check(sameEntries(Array.from(tree.scanAll()), arr), `seq ${seq}: final full scan equals oracle`);
  // drain: delete everything and confirm the tree collapses back to an empty root leaf
  if (seq % 5 === 0) {
    for (const [k, rid] of arr.slice()) { const m = tree.pool.mtr(); tree.delete(m, k, rid); m.commit(null); oracleDelete(arr, k, rid); }
    const st = tree.check(); check(st.errors.length === 0 && st.entries === 0 && st.height === 1 && st.nodes === 1, `seq ${seq}: drained tree is a single empty leaf`, JSON.stringify({ e: st.errors[0], h: st.height, n: st.nodes }));
  }
}
info(`${SEQS} sequences, ${ops} operations, ${invChecks} full invariant checks, ${scans} range scans`);
info(`structure changes observed: ${splits} splits, ${rootSplits} root splits, ${merges} merges, ${borrows} borrows, ${collapses} root collapses; max height ${maxHeight}`);
check(splits > 500 && merges > 100 && borrows > 20 && collapses > 3 && maxHeight >= 4, 'the sequences exercised splits, merges, borrows, root collapses and height >= 4');

// bulk-load at scale and speed
{
  const { tree } = newTree({ ncols: 1, maxKeys: 0 }); const N = 50000; const es = []; for (let i = 0; i < N; i++) es.push([[i * 2], 4096 * 3 + (i % 1000)]);
  let t0 = performance.now(); tree.bulkLoad(es, () => tree.pool.mtr(false), 0.9); const bl = performance.now() - t0;
  const st = tree.check(); check(st.errors.length === 0 && st.entries === N, '50,000-entry bulk load valid', st.errors[0]);
  info(`bulk load 50,000 entries: ${bl.toFixed(0)} ms, height ${st.height}, ${st.leaves} leaves, leaf fill ${(st.fill * 100).toFixed(0)}%`);
  t0 = performance.now(); let hits = 0; for (let i = 0; i < 20000; i++) { if (tree.lookup([(i * 7 % N) * 2]).length === 1) hits++; } const lk = performance.now() - t0;
  check(hits === 20000, '20,000 point lookups all hit'); info(`point lookups: ${(20000 / (lk / 1000)).toFixed(0)}/s`);
  t0 = performance.now(); let c = 0; for (const _ of tree.range([1000], true, [60000], true)) c++; const rs = performance.now() - t0; check(c === 29501, 'range scan count', c); info(`range scan: ${(c / (rs / 1000) / 1e6).toFixed(2)} M entries/s`);
}
done(`${ops} ops over ${SEQS} sequences`);
