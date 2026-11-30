// The linearizability checker (Wing & Gong search, Lowe-style memoisation) against hand-written histories,
// a brute-force permutation checker on 2,000 random small histories, minimal-window extraction, and a size/speed check.
import { harness, Lin, U } from './lib.mjs';
const { check, done, info } = harness('lin');

const put = (id, k, v, a, b) => ({ id, kind: 'put', key: k, value: v, invoke: a, ret: b === undefined ? null : b });
const get = (id, k, out, a, b) => ({ id, kind: 'get', key: k, out, invoke: a, ret: b === undefined ? null : b });
const cas = (id, k, exp, nv, ok, a, b) => ({ id, kind: 'cas', key: k, exp, nv, ok, invoke: a, ret: b === undefined ? null : b });
const del = (id, k, a, b) => ({ id, kind: 'del', key: k, invoke: a, ret: b === undefined ? null : b });
const lin = (h) => Lin.check(h).ok;

// ---------------------------------------------------------------- hand-written cases: [label, history, linearizable?]
const cases = [
  ['empty history', [], true],
  ['put then get sees it', [put(1, 'x', 1, 0, 1), get(2, 'x', 1, 2, 3)], true],
  ['stale read after a completed put', [put(1, 'x', 1, 0, 1), get(2, 'x', null, 2, 3)], false],
  ['read of a never-written key is nil', [get(1, 'x', null, 0, 1)], true],
  ['read of a value nobody wrote', [get(1, 'x', 7, 0, 1)], false],
  ['get overlapping a put may see old value', [put(1, 'x', 1, 0, 10), get(2, 'x', null, 2, 3)], true],
  ['get overlapping a put may see new value', [put(1, 'x', 1, 0, 10), get(2, 'x', 1, 2, 3)], true],
  ['new value then old value while the put is open (flip-flop)', [put(1, 'x', 1, 0, 10), get(2, 'x', 1, 2, 3), get(3, 'x', null, 4, 5)], false],
  ['old value then new value while the put is open', [put(1, 'x', 1, 0, 10), get(2, 'x', null, 1, 2), get(3, 'x', 1, 3, 4)], true],
  ['two concurrent puts observed in opposite orders', [put(1, 'x', 'a', 0, 5), put(2, 'x', 'b', 1, 6), get(3, 'x', 'a', 7, 8), get(4, 'x', 'b', 9, 10)], false],
  ['two concurrent puts, reads interleave consistently', [put(1, 'x', 'a', 0, 5), put(2, 'x', 'b', 1, 6), get(3, 'x', 'a', 2, 3), get(4, 'x', 'b', 4, 5.5)], true],
  ['two readers disagree on the final value', [put(1, 'x', 'a', 0, 5), put(2, 'x', 'b', 1, 6), get(3, 'x', 'a', 7, 8), get(4, 'x', 'b', 7, 8)], false],
  ['sequentially consistent but not linearizable (read ignores a finished write)', [put(1, 'x', 1, 0, 1), get(2, 'x', null, 2, 3), get(3, 'x', 1, 4, 5)], false],
  ['order that greedy invoke-order search would miss', [put(1, 'x', 'a', 0, 10), put(2, 'x', 'b', 1, 2), get(3, 'x', 'a', 3, 4)], true],
  ['value must come from a put that was open at that time', [put(1, 'x', 'a', 0, 10), put(2, 'x', 'b', 1, 2), get(3, 'x', 'a', 3, 4), get(4, 'x', 'b', 5, 6)], false],
  ['touching intervals count as concurrent', [put(1, 'x', 1, 0, 5), get(2, 'x', null, 5, 6)], true],
  ['strictly after is not concurrent', [put(1, 'x', 1, 0, 5), get(2, 'x', null, 5.01, 6)], false],
  ['cas succeeds once', [put(1, 'x', 1, 0, 1), cas(2, 'x', 1, 2, true, 2, 3), get(3, 'x', 2, 4, 5)], true],
  ['two cas from the same value cannot both succeed', [put(1, 'x', 1, 0, 1), cas(2, 'x', 1, 2, true, 2, 3), cas(3, 'x', 1, 3, true, 4, 5)], false],
  ['a duplicated cas (executed twice) is caught', [put(1, 'x', 1, 0, 1), cas(2, 'x', 1, 2, true, 2, 3), cas(3, 'x', 2, 2, true, 4, 5), cas(4, 'x', 1, 2, true, 6, 7)], false],
  ['cas that should succeed reports failure', [put(1, 'x', 1, 0, 1), cas(2, 'x', 1, 2, false, 2, 3)], false],
  ['cas failure explained by a concurrent put', [put(1, 'x', 1, 0, 1), put(2, 'x', 5, 2.5, 4), cas(3, 'x', 1, 2, false, 2, 3)], true],
  ['cas from nil on an absent key', [cas(1, 'x', null, 'a', true, 0, 1), get(2, 'x', 'a', 2, 3)], true],
  ['delete then read', [put(1, 'x', 1, 0, 1), del(2, 'x', 2, 3), get(3, 'x', null, 4, 5)], true],
  ['read after delete sees the old value', [put(1, 'x', 1, 0, 1), del(2, 'x', 2, 3), get(3, 'x', 1, 4, 5)], false],
  ['unanswered put that did take effect', [put(1, 'x', 1, 0), get(2, 'x', 1, 5, 6)], true],
  ['unanswered put that did not take effect', [put(1, 'x', 1, 0), get(2, 'x', null, 5, 6)], true],
  ['unanswered put cannot be undone', [put(1, 'x', 1, 0), get(2, 'x', 1, 5, 6), get(3, 'x', null, 7, 8)], false],
  ['unanswered put cannot take effect before it was invoked', [get(1, 'x', 1, 0, 1), put(2, 'x', 1, 2)], false],
  ['unanswered cas may or may not apply', [put(1, 'x', 1, 0, 1), cas(2, 'x', 1, 9, true, 2), get(3, 'x', 9, 5, 6), get(4, 'x', 9, 7, 8)], true],
  ['an unanswered read constrains nothing', [put(1, 'x', 1, 0, 1), get(2, 'x', 99, 2)], true],
  ['keys are independent registers', [put(1, 'x', 1, 0, 1), put(2, 'y', 2, 0, 1), get(3, 'x', 1, 2, 3), get(4, 'y', 2, 2, 3)], true],
  ['a violation on one key fails the whole history', [put(1, 'x', 1, 0, 1), put(2, 'y', 2, 0, 1), get(3, 'x', 1, 2, 3), get(4, 'y', null, 2, 3)], false],
  ['classic stale-leader read', [put(1, 'x', 'old', 0, 1), put(2, 'x', 'new', 5, 6), get(3, 'x', 'old', 7, 8)], false],
  ['concurrent writers and a reader in the middle', [put(1, 'x', 1, 0, 4), put(2, 'x', 2, 1, 5), put(3, 'x', 3, 2, 6), get(4, 'x', 2, 3, 3.5), get(5, 'x', 3, 7, 8)], true],
];
let wrong = 0;
for (const [label, h, want] of cases) { const got = lin(h); const ok = got === want; if (!ok) wrong++; check(ok, 'case: ' + label, 'got ' + got + ' want ' + want); }
info(cases.length + ' hand-written histories');
check(wrong === 0, 'all ' + cases.length + ' hand-written histories classified correctly');
let bfWrong = 0;
for (const [label, h, want] of cases) { if (!h.every((o) => o.key === h[0].key)) continue; const got = Lin.bruteForce(h); if (got !== want) { bfWrong++; check(false, 'brute force: ' + label); } }
check(bfWrong === 0, 'the independent brute-force checker agrees on every single-key hand-written case');

// ---------------------------------------------------------------- random cross-check
const rng = U.mulberry32(20261129);
function randomHistory() {
  const n = 2 + Math.floor(rng() * 6), ops = []; let state = null;
  // simulate a real register with random linearization points, then maybe corrupt one result
  const pts = Array.from({ length: n }, () => rng() * 20).sort((a, b) => a - b);
  for (let i = 0; i < n; i++) {
    const t = pts[i], a = Math.max(0, t - rng() * 6), pend = rng() < 0.12, b = pend ? null : t + rng() * 6 + 0.01, r = rng(), v = 'v' + Math.floor(rng() * 3);
    let o;
    if (r < 0.34) { o = put(i, 'x', v, a, b); state = v; }
    else if (r < 0.72) o = get(i, 'x', state, a, b);
    else if (r < 0.92) { const e = rng() < 0.6 ? state : 'v' + Math.floor(rng() * 3), hit = e === state; o = cas(i, 'x', e, v, hit, a, b); if (hit) state = v; }
    else { o = del(i, 'x', a, b); state = null; }
    ops.push(o);
  }
  for (let c = rng() < 0.75 ? 1 + (rng() < 0.3 ? 1 : 0) : 0; c > 0; c--) { const o = ops[Math.floor(rng() * n)]; if (o.ret !== null) { if (o.kind === 'get') o.out = rng() < 0.5 ? null : 'v' + Math.floor(rng() * 3); else if (o.kind === 'cas') o.ok = !o.ok; } }
  return ops;
}
let agree = 0, nLin = 0, nBad = 0, nPend = 0; const disagreements = [];
for (let i = 0; i < 2000; i++) {
  const h = randomHistory(), a = Lin.checkOps(h, 1e7).ok, b = Lin.bruteForce(h);
  if (a === b) agree++; else disagreements.push(JSON.stringify(h));
  if (b) nLin++; else nBad++;
  if (h.some((o) => o.ret === null)) nPend++;
}
info(`random cross-check: ${agree}/2000 agree with the brute-force permutation checker (${nLin} linearizable, ${nBad} not, ${nPend} with unanswered operations)`);
check(agree === 2000, 'search checker equals brute force on 2,000 random histories', disagreements.slice(0, 2).join(' || '));
check(nLin > 400 && nBad > 400, 'random histories cover both outcomes (' + nLin + ' / ' + nBad + ')');

// every successful search yields an order that replays correctly through an independent re-implementation of the register
let replayBad = 0, replayN = 0;
for (let i = 0; i < 1500; i++) {
  const h = randomHistory(), r = Lin.check(h); if (r.ok !== true) continue; replayN++;
  const k = r.keys.x; let state = null, okk = true, lastT = -Infinity; const byId = new Map(h.map((o) => [o.id, o]));
  for (const p of k.points) {
    const o = byId.get(p.id);
    if (o.kind === 'put') state = o.value; else if (o.kind === 'del') state = null;
    else if (o.kind === 'get') { if (o.ret !== null && o.out !== state) okk = false; }
    else if (o.kind === 'cas') { const hit = state === o.exp; if (o.ret !== null && o.ok !== hit) okk = false; if (hit) state = o.nv; }
    if (p.t < o.invoke || (o.ret !== null && p.t > o.ret) || p.t < lastT) okk = false;
    lastT = p.t;
  }
  if (!okk) replayBad++;
}
check(replayBad === 0, `linearization points are valid: ${replayN} accepted histories replay to their observed results, in order, inside each [invoke, return]`);

// ---------------------------------------------------------------- minimal failing window
{
  const h = []; let t = 0, id = 0;
  for (let i = 0; i < 20; i++) { const k = 'k' + (i % 3), v = 'a' + i; h.push(put(id++, k, v, t, t + 1)); t += 2; h.push(get(id++, k, v, t, t + 1)); t += 2; }
  h.push(put(id++, 'x', 'old', t, t + 1)); t += 2; h.push(put(id++, 'x', 'new', t, t + 1)); t += 2;
  check(lin(h) === true, 'padding history (42 operations) is linearizable');
  const bad = h.concat([get(id++, 'x', 'old', t, t + 1)]);
  const r = Lin.check(bad);
  check(r.ok === false && r.failure && r.failure.key === 'x', 'a stale read hidden in a 43-operation history is found, on key x');
  info('minimal window of the 43-operation history: ' + (r.failure && r.failure.ops.length) + ' operations');
  check(r.failure && r.failure.ops.length === 3 && r.failure.ops.map((o) => o.kind + (o.value || o.out || '')).sort().join() === 'getold,putnew,putold', 'the minimal window is exactly the three operations that explain the failure: put old, put new, get old', r.failure && r.failure.ops.map((o) => o.kind + (o.value || o.out)).join());
  const win = r.failure.ops; check(Lin.checkOps(win, 1e6).ok === false, 'the window is itself non-linearizable');
  let oneMin = true; for (let i = 0; i < win.length; i++) { const sub = win.filter((_, j) => j !== i); if (Lin.checkOps(sub, 1e6).ok === false && Lin.unexplained(sub).length === 0) oneMin = false; }
  check(oneMin, 'the window is 1-minimal: dropping any single operation makes it linearizable (or leaves a read of a value nobody wrote)');
}
{
  let n = 0, bad = 0;
  for (let i = 0; i < 600 && n < 150; i++) {
    const h = randomHistory(), r = Lin.check(h); if (r.ok !== false) continue; n++;
    const win = r.failure.ops; let good = Lin.checkOps(win, 1e6).ok === false;
    for (let j = 0; j < win.length && good; j++) { const sub = win.filter((_, q) => q !== j); if (Lin.checkOps(sub, 1e6).ok === false && Lin.unexplained(sub).length <= Lin.unexplained(win).length) good = false; }
    if (!good) bad++;
  }
  info('minimal windows verified on ' + n + ' random failures');
  check(n >= 100 && bad === 0, `minimal failing window is non-linearizable and 1-minimal (up to unexplained reads) on ${n} random failures`, bad + ' bad');
}

// ---------------------------------------------------------------- scale
{
  const h = []; let id = 0;
  for (let i = 0; i < 400; i++) { const t = i * 3; h.push(i % 2 ? get(id++, 'x', 'v' + (i - 1), t, t + 2) : put(id++, 'x', 'v' + i, t, t + 2)); }   // a long chain of overlapping operations
  const t0 = Date.now(), r = Lin.check(h);
  check(r.ok === true, '400 overlapping operations on one key are accepted'); info('400 chained operations: ' + (Date.now() - t0) + ' ms, ' + r.keys.x.steps + ' search steps');
  const w = []; for (let i = 0; i < 14; i++) w.push(put(i, 'x', 'w' + i, 0, 100));        // 14 fully concurrent writes
  w.push(get(100, 'x', 'w7', 101, 102), get(101, 'x', 'w9', 103, 104));
  const t1 = Date.now(), r2 = Lin.check(w);
  check(r2.ok === false, 'two reads of different values after 14 concurrent writes have all finished are rejected'); info('14 concurrent writes then two disagreeing reads: ' + (Date.now() - t1) + ' ms, ' + r2.keys.x.steps + ' steps');
  const w2 = []; for (let i = 0; i < 40; i++) w2.push(put(i, 'x', 'w' + i, 0, 100));
  w2.push(get(100, 'x', 'w7', 101, 102), get(101, 'x', 'w9', 103, 104));
  const r3 = Lin.check(w2, { budget: 200000 });
  check(r3.ok === null, 'with 40 concurrent writes the search is exponential: it gives up honestly (unknown) instead of guessing'); info('budget exhausted at ' + r3.keys.x.steps + ' steps -> unknown');
}
done();
