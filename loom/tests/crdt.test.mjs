// LOOM - CRDT convergence fuzz + unit tests.   node loom/tests/crdt.test.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const C = require('../js/crdt.js'), { Peer } = require('../js/peer.js'), S = require('../js/scene.js'), A = require('../js/actions.js');

let passed = 0, failed = 0;
const t = (name, fn) => { try { fn(); passed++; } catch (e) { failed++; console.log('FAIL', name, '\n   ', e.stack.split('\n').slice(0, 3).join('\n    ')); } };
const eq = (a, b, msg) => { if (a !== b) throw new Error((msg || 'not equal') + `\n  got      ${String(a).slice(0, 300)}\n  expected ${String(b).slice(0, 300)}`); };
const ok = (v, msg) => { if (!v) throw new Error(msg || 'assertion failed'); };
const mulberry = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let x = Math.imul(a ^ (a >>> 15), 1 | a); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };

// ---------------------------------------------------------------------------------------------------- fractional indexing
t('between: always strictly inside, even after 5000 random insertions', () => {
  const rng = mulberry(7), keys = [];
  for (let i = 0; i < 5000; i++) {
    const at = Math.floor(rng() * (keys.length + 1)), a = keys[at - 1] || '', b = keys[at] || null;
    const k = C.between(a, b);
    ok(k > a && (b === null || k < b), `key ${k} not between ${a} and ${b}`);
    ok(!k.endsWith('0'), 'keys never end in the zero digit');
    keys.splice(at, 0, k);
  }
  for (let i = 1; i < keys.length; i++) ok(keys[i - 1] < keys[i], 'list stays sorted');
});
t('between: appending and prepending stays short', () => {
  let k = '', first = null; const app = [];
  for (let i = 0; i < 2000; i++) { k = C.between(k, null); app.push(k); }
  ok(app[1999].length <= 70, 'appending 2000 keys: ' + app[1999].length + ' chars');
  for (let i = 0; i < 500; i++) first = C.between('', first);
  ok(first.length < 40, 'prepend length ' + first.length);
});
t('between: equal keys (concurrent insert at the same slot) resolve to "after"', () => { const k = C.between('V', 'V'); ok(k > 'V'); });

// ---------------------------------------------------------------------------------------------------- registers
t('LWW: higher Lamport clock wins; tie goes to the larger replica id, in either arrival order', () => {
  const ops = [{ r: 'a', n: 1, c: 5, o: 'x', k: 'fill', v: 'A' }, { r: 'b', n: 1, c: 5, o: 'x', k: 'fill', v: 'B' }, { r: 'c', n: 1, c: 4, o: 'x', k: 'fill', v: 'C' }];
  for (const order of [[0, 1, 2], [2, 1, 0], [1, 0, 2], [1, 2, 0]]) {
    const d = new C.Doc('z'); order.forEach((i) => d.apply(ops[i]));
    eq(d.get('x', 'fill'), 'B', 'order ' + order);
  }
});
t('apply is idempotent and the clock is a Lamport clock', () => {
  const d = new C.Doc('a'); const op = { r: 'b', n: 1, c: 40, o: 'x', k: 'x', v: 1 };
  ok(d.apply(op)); ok(!d.apply(op)); eq(d.clock, 40); const mine = d.local('x', 'y', 2); eq(mine.c, 41);
});
t('tombstones: delete + concurrent edit both survive; undelete wins when newer', () => {
  const a = new C.Doc('a'), b = new C.Doc('b');
  const make = a.transact((tx) => tx.create('o1', { type: 'rect', x: 1 })); b.applyAll(make);
  const del = a.transact((tx) => tx.remove('o1')), edit = b.transact((tx) => tx.set('o1', 'x', 99));
  a.applyAll(edit); b.applyAll(del);
  eq(a.canonical(), b.canonical()); eq(a.get('o1', 'deleted'), true); eq(a.get('o1', 'x'), 99);
  const back = b.transact((tx) => tx.set('o1', 'deleted', false)); a.applyAll(back);
  eq(a.get('o1', 'deleted'), false); eq(a.canonical(), b.canonical());
});
t('state vector: missing() returns exactly what a peer lacks; gaps are tolerated', () => {
  const a = new C.Doc('a'); for (let i = 0; i < 10; i++) a.local('o', 'k' + i, i);
  const b = new C.Doc('b'); const all = a.allOps(); b.apply(all[0]); b.apply(all[2]); b.apply(all[3]);   // hole at n=2
  eq(JSON.stringify(b.vector()), '{"a":1}');
  b.applyAll(a.missing(b.vector())); eq(b.canonical(), a.canonical()); eq(b.vector().a, 10);
});

// ---------------------------------------------------------------------------------------------------- undo
t('undo/redo only touches my own writes', () => {
  const a = new C.Doc('a'), b = new C.Doc('b');
  b.applyAll(a.transact((tx) => tx.create('o', { type: 'rect', x: 0, fill: 'red' })));
  b.applyAll(a.transact((tx) => { tx.set('o', 'x', 10); tx.set('o', 'fill', 'blue'); }));
  a.applyAll(b.transact((tx) => tx.set('o', 'fill', 'green')));    // b overwrites a's fill afterwards
  b.applyAll(a.undo());
  eq(a.get('o', 'x'), 0, 'x undone'); eq(a.get('o', 'fill'), 'green', "b's colour untouched");
  b.applyAll(a.redo()); eq(a.get('o', 'x'), 10); eq(a.get('o', 'fill'), 'green');
  const bUndo = b.undo(); a.applyAll(bUndo);
  eq(a.get('o', 'fill'), 'blue', "b's undo restores the value b replaced"); eq(a.canonical(), b.canonical());
});
t('undo of a creation tombstones it; other users edits survive; redo brings it back', () => {
  const a = new C.Doc('a'), b = new C.Doc('b');
  b.applyAll(a.transact((tx) => tx.create('o', { type: 'rect', x: 0 })));
  a.applyAll(b.transact((tx) => tx.set('o', 'x', 5)));
  b.applyAll(a.undo()); eq(b.get('o', 'deleted'), true); eq(b.get('o', 'x'), 5);
  b.applyAll(a.redo()); eq(b.get('o', 'deleted'), false); eq(a.canonical(), b.canonical());
});
t('a new edit clears the redo stack; undo skips fully-overwritten transactions', () => {
  const a = new C.Doc('a'), b = new C.Doc('b');
  a.transact((tx) => tx.create('o', { type: 'rect', x: 0 })); a.transact((tx) => tx.set('o', 'x', 1)); a.transact((tx) => tx.set('o', 'y', 1)); b.applyAll(a.allOps());
  a.undo(); ok(a.canRedo()); a.transact((tx) => tx.set('o', 'y', 2)); ok(!a.canRedo());
  b.applyAll(a.allOps()); a.applyAll(b.transact((tx) => tx.set('o', 'y', 9)));   // b (who has seen everything) overwrites y; a's last txn has nothing left to undo
  a.undo(); eq(a.get('o', 'x'), 0, 'fell through to the earlier transaction');
});

// ---------------------------------------------------------------------------------------------------- tree rules
t('parent cycles from concurrent grouping resolve identically on both replicas', () => {
  const a = new C.Doc('a'), b = new C.Doc('b');
  const seed = a.transact((tx) => { tx.create('X', { type: 'group', parent: null, pos: 'V', x: 0, y: 0 }); tx.create('Y', { type: 'group', parent: null, pos: 'W', x: 0, y: 0 }); tx.create('R', { type: 'rect', parent: 'X', pos: 'V' }); });
  b.applyAll(seed);
  a.applyAll(b.transact((tx) => tx.set('X', 'parent', 'Y')));
  b.applyAll(a.transact((tx) => tx.set('Y', 'parent', 'X')));
  // a and b made their writes concurrently: re-deliver cross-wise
  const A2 = new C.Doc('a2'), B2 = new C.Doc('b2'); A2.applyAll(seed); B2.applyAll(seed);
  const o1 = A2.transact((tx) => tx.set('X', 'parent', 'Y')), o2 = B2.transact((tx) => tx.set('Y', 'parent', 'X'));
  A2.applyAll(o2); B2.applyAll(o1);
  eq(A2.canonical(), B2.canonical());
  const sa = S.build(A2), sb = S.build(B2);
  eq(sa.signature(), sb.signature()); eq(sa.parent('X'), null, 'smaller id goes back to the page'); eq(sa.parent('Y'), 'X'); eq(sa.paint.length, 3);
});
t('deleting a group hides its children; undo restores them; order is by (pos,id)', () => {
  const d = new C.Doc('a');
  d.transact((tx) => { A.create(tx, S.build(d), 'rect', { x: 0 }, null); });
  const ids = [];
  d.transact((tx) => { for (let i = 0; i < 3; i++) ids.push(A.create(tx, S.build(d), 'rect', { x: i }, null)); });
  const sc0 = S.build(d); eq(sc0.roots.length, 4);
  d.transact((tx) => { const sc = S.build(d); A.group(tx, sc, ids.slice(0, 2)); });
  const sc1 = S.build(d); eq(sc1.roots.length, 3, 'two rects moved into one group');
  const gid = sc1.roots.find((id) => sc1.p(id).type === 'group'); eq(sc1.kids(gid).length, 2);
  d.transact((tx) => tx.remove(gid)); eq(S.build(d).paint.length, 2);
  d.undo(); eq(S.build(d).paint.length, 5);
});
t('actions: group / ungroup preserve world position; reorder; align; distribute', () => {
  const d = new C.Doc('a'); const ids = [];
  d.transact((tx) => { ids.push(A.create(tx, S.build(d), 'rect', { x: 0, y: 0, w: 10, h: 10 }, null), A.create(tx, S.build(d), 'rect', { x: 40, y: 5, w: 10, h: 10 }, null), A.create(tx, S.build(d), 'rect', { x: 100, y: 20, w: 20, h: 10 }, null)); });
  let sc = S.build(d); const before = ids.map((i) => sc.aabb(i));
  d.transact((tx) => A.moveBy(tx, S.build(d), [ids[0]], 3, 4));
  const g = (() => { let gid; d.transact((tx) => { gid = A.group(tx, S.build(d), ids); }); return gid; })();
  d.transact((tx) => A.moveBy(tx, S.build(d), [g], 10, 10));
  sc = S.build(d); eq(sc.p(g).x, 10);
  eq(Math.round(sc.aabb(ids[1]).x), 50, 'child moved with group');
  d.transact((tx) => A.ungroup(tx, S.build(d), g));
  sc = S.build(d); eq(sc.roots.length, 3); eq(sc.aabb(ids[1]).x, 50); eq(sc.aabb(ids[0]).x, 13); void before;
  d.transact((tx) => A.reorder(tx, S.build(d), [ids[0]], 'front')); eq(S.build(d).roots[2], ids[0]);
  d.transact((tx) => A.reorder(tx, S.build(d), [ids[0]], 'back')); eq(S.build(d).roots[0], ids[0]);
  d.transact((tx) => A.reorder(tx, S.build(d), [ids[0]], 'forward')); eq(S.build(d).roots[1], ids[0]);
  d.transact((tx) => A.reorder(tx, S.build(d), [ids[0]], 'backward')); eq(S.build(d).roots[0], ids[0]);
  d.transact((tx) => A.alignSel(tx, S.build(d), ids, 'top')); sc = S.build(d); eq(new Set(ids.map((i) => sc.aabb(i).y)).size, 1);
  d.transact((tx) => A.distributeSel(tx, S.build(d), ids, 'h')); sc = S.build(d);
  const bx = ids.map((i) => sc.aabb(i)).sort((p, q) => p.x - q.x); eq(Math.round((bx[1].x - bx[0].x - bx[0].w) * 100), Math.round((bx[2].x - bx[1].x - bx[1].w) * 100), 'equal gaps');
});
t('actions: rotate and scale a selection about a pivot; duplicate; reparent keeps place', () => {
  const d = new C.Doc('a'); let a, b, fr;
  d.transact((tx) => { fr = A.create(tx, S.build(d), 'frame', { x: 100, y: 100, w: 300, h: 300 }, null); a = A.create(tx, S.build(d), 'rect', { x: 10, y: 10, w: 20, h: 20 }, null); });
  d.transact((tx) => A.reparent(tx, S.build(d), a, fr)); let sc = S.build(d);
  eq(sc.p(a).x, -90); eq(sc.parent(a), fr); eq(sc.aabb(a).x, 10);
  d.transact((tx) => A.rotateAbout(tx, S.build(d), [a], { x: 20, y: 20 }, 90)); sc = S.build(d);
  eq(sc.p(a).rot, 90); ok(Math.abs(sc.aabb(a).x - 10) < 1e-6 && Math.abs(sc.aabb(a).y - 10) < 1e-6, 'rotating about its own centre keeps the box');
  d.transact((tx) => A.scaleAbout(tx, S.build(d), [a], 0, 0, 2, 3)); sc = S.build(d); eq(sc.p(a).w, 40); eq(sc.p(a).h, 60);
  let dup; d.transact((tx) => { [dup] = A.duplicate(tx, S.build(d), [fr], 5); }); sc = S.build(d);
  eq(sc.roots.length, 2); eq(sc.kids(dup).length, 1, 'duplicate copies children'); void b;
});

t('late joiner: a brand-new replica catches up from any peer through the hello handshake', () => {
  const a = new C.Doc('a'), b = new C.Doc('b'), c = new C.Doc('c'); const net = [];
  const pa = new Peer(a, (m) => net.push([['b', 'c'], m])), pb = new Peer(b, (m) => net.push([['a', 'c'], m])), pc = new Peer(c, (m) => net.push([['a', 'b'], m]));
  const peers = { a: pa, b: pb, c: pc };
  for (let i = 0; i < 40; i++) a.transact((tx) => tx.create('o' + i, { type: 'rect', x: i }));
  b.applyAll(a.allOps()); for (let i = 0; i < 10; i++) b.transact((tx) => tx.set('o' + i, 'x', 100 + i));
  pc.hello();
  for (let guard = 0; net.length && guard < 50; guard++) { const [to, m] = net.shift(); for (const id of to) if (id !== m.from) peers[id].receive(m); }
  eq(c.canonical(), b.canonical(), 'c caught up with everything b knew'); ok(c.ids().length === 40);
});

// ---------------------------------------------------------------------------------------------------- the fuzz
const TYPES = ['rect', 'ellipse', 'frame', 'group', 'star', 'text', 'path'];
function makeNet(rng, n, cfg) {
  const net = { now: 0, q: [], reps: [], group: new Array(n).fill(0), cfg, sent: 0, dropped: 0, dup: 0 };
  net.send = (from, msg) => {
    for (let j = 0; j < n; j++) {
      if (j === from) continue; net.sent++;
      if (net.group[from] !== net.group[j] || rng() < cfg.loss) { net.dropped++; continue; }
      const copies = rng() < cfg.dup ? 2 : 1; if (copies === 2) net.dup++;
      for (let c = 0; c < copies; c++) net.q.push({ at: net.now + 1 + rng() * cfg.delay, to: j, msg: JSON.parse(JSON.stringify(msg)), tie: rng() });
    }
  };
  net.deliver = (until) => {
    for (;;) {
      let best = -1;
      for (let i = 0; i < net.q.length; i++) if (net.q[i].at <= until && (best < 0 || net.q[i].at < net.q[best].at || (net.q[i].at === net.q[best].at && net.q[i].tie < net.q[best].tie))) best = i;
      if (best < 0) return; const m = net.q.splice(best, 1)[0]; net.now = Math.max(net.now, m.at); net.reps[m.to].peer.receive(m.msg);
    }
  };
  return net;
}
let undoChecks = 0;
function scenario(seed, nRep, nOps, cfg) {
  const rng = mulberry(seed), net = makeNet(rng, nRep, cfg), reps = [];
  for (let i = 0; i < nRep; i++) { const doc = new C.Doc('r' + i + 'abcdef'.slice(0, 1 + (seed + i) % 5)); const peer = new Peer(doc, (m) => net.send(i, m)); reps.push({ doc, peer, sc: null, ver: -1 }); }
  net.reps = reps;
  const scene = (r) => { if (r.sc === null || r.doc.version - r.ver > 25) { r.sc = S.build(r.doc); r.ver = r.doc.version; } return r.sc; };
  const pick = (a) => a[Math.floor(rng() * a.length)];
  for (let step = 0; step < nOps; step++) {
    net.now += rng() * 2; net.deliver(net.now);
    if (rng() < 0.02) { for (let i = 0; i < nRep; i++) net.group[i] = rng() < 0.5 ? 0 : 1; }                // random partition
    if (rng() < 0.03) { const r = pick(reps); r.peer.setOnline(!r.peer.online); }                          // random offline / reconnect
    if (rng() < 0.01) reps.forEach((r) => r.peer.tick());
    const r = pick(reps), sc = scene(r), live = sc.paint, roll = rng();
    const ops = r.doc.transact((tx) => {
      const ids = live.length ? [pick(live)] : [];
      if (roll < 0.22 || !live.length) A.create(tx, sc, pick(TYPES), { x: Math.round(rng() * 500), y: Math.round(rng() * 500), w: 10 + Math.round(rng() * 90), h: 10 + Math.round(rng() * 90), fill: { t: 'solid', c: '#' + Math.floor(rng() * 0xffffff).toString(16).padStart(6, '0'), a: 1 } }, rng() < 0.3 ? pick([null, ...live.filter((i) => sc.p(i).type === 'frame' || sc.p(i).type === 'group')]) : null);
      else if (roll < 0.40) A.moveBy(tx, sc, ids, Math.round(rng() * 40 - 20), Math.round(rng() * 40 - 20));
      else if (roll < 0.50) { tx.set(ids[0], 'w', 5 + Math.round(rng() * 200)); tx.set(ids[0], 'h', 5 + Math.round(rng() * 200)); }
      else if (roll < 0.60) { tx.set(ids[0], 'fill', { t: 'solid', c: pick(['#ff0000', '#00ff00', '#0000ff']), a: 1 }); tx.set(ids[0], 'opacity', Math.round(rng() * 10) / 10); }
      else if (roll < 0.68) A.reorder(tx, sc, ids, pick(['front', 'back', 'forward', 'backward']));
      else if (roll < 0.74) A.remove(tx, sc, ids);
      else if (roll < 0.78) tx.set(ids[0], 'name', pick(['Hero', 'Card', 'Icon', 'Title']));
      else if (roll < 0.83) A.group(tx, sc, [ids[0], pick(live)]);
      else if (roll < 0.86) { const g = live.find((i) => sc.p(i).type === 'group'); if (g) A.ungroup(tx, sc, g); }
      else if (roll < 0.90) { const tgt = pick(live); if (sc.p(tgt).type === 'group' || sc.p(tgt).type === 'frame') tx.set(ids[0], 'parent', tgt); }   // may create parent cycles on purpose
      else if (roll < 0.93) A.duplicate(tx, sc, ids, 8);
    });
    if (roll >= 0.93) {
      // invariant: undo/redo never changes a register whose visible value was written by somebody else
      const theirs = new Map(); for (const [o, m] of r.doc.regs) for (const [k, g] of m) if (g.r !== r.doc.rid) theirs.set(o + '|' + k, g);
      const u = roll < 0.97 ? r.doc.undo() : r.doc.redo(); r.peer.publish(u);
      for (const op of u) { const prev = theirs.get(op.o + '|' + op.k); ok(!prev || (prev.c < op.c), 'undo only writes new, higher-clock operations'); }
      for (const [key, g] of theirs) { const [o, k] = key.split('|'); const now = r.doc.reg(o, k); ok(now && now.r === g.r && now.c === g.c, 'undo/redo overwrote a value written by another user'); }
      undoChecks++;
    } else r.peer.publish(ops);
  }
  // heal: everybody online and connected, then anti-entropy rounds until quiet
  for (let i = 0; i < nRep; i++) { net.group[i] = 0; reps[i].peer.setOnline(true); }
  cfg.loss = 0;
  for (let round = 0; round < 3; round++) { net.deliver(Infinity); reps.forEach((r) => r.peer.tick()); net.deliver(Infinity); }
  const canon = reps.map((r) => r.doc.canonical());
  for (let i = 1; i < nRep; i++) eq(canon[i], canon[0], `seed ${seed}: replica ${i} diverged`);
  const sig = reps.map((r) => S.build(r.doc).signature()); for (let i = 1; i < nRep; i++) eq(sig[i], sig[0], `seed ${seed}: tree order diverged`);
  // a replica that merges every logged op in a random order must land on the same state
  const ref = new C.Doc('ref'), all = reps[0].doc.allOps(); for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
  ref.applyAll(all); ref.applyAll(all); eq(ref.canonical(), canon[0], `seed ${seed}: reference merge differs`);
  return { ops: reps.reduce((s, r) => s + r.doc.seq, 0), objs: reps[0].doc.ids().length, net };
}

let fuzzOps = 0, fuzzRuns = 0, dupMsgs = 0, droppedMsgs = 0, seedsOk = [];
for (let seed = 1; seed <= 10; seed++) t('fuzz seed ' + seed, () => { const n = 2 + (seed % 3); const r = scenario(seed, n, 2000, { delay: 25, dup: 0.15, loss: seed % 4 === 0 ? 0.08 : 0 }); fuzzOps += r.ops; fuzzRuns++; dupMsgs += r.net.dup; droppedMsgs += r.net.dropped; seedsOk.push(seed); });
for (let seed = 100; seed < 150; seed++) t('fuzz small seed ' + seed, () => { const r = scenario(seed, 2 + (seed % 3), 300, { delay: 6, dup: 0.3, loss: 0 }); fuzzOps += r.ops; fuzzRuns++; dupMsgs += r.net.dup; });

console.log(`\ncrdt: ${passed} passed, ${failed} failed | fuzz: ${fuzzRuns} runs, ${undoChecks} undo/redo ownership checks, ${fuzzOps} operations authored, ${dupMsgs} duplicated + ${droppedMsgs} dropped/partitioned messages, all replicas identical`);
process.exit(failed ? 1 : 0);
