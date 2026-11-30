// Packfiles: delta encode/apply round trips, writePack/readPack on random object sets, and real git accepting our packs
// (git index-pack must regenerate our .idx byte for byte; git verify-pack and git unpack-objects must succeed and yield our objects).
import fs from 'node:fs';
import path from 'node:path';
import { js, counter, rng, tmpdir, rmrf, git, requireGit } from './lib.mjs';
requireGit();
const B = js('bytes'), O = js('objects'), P = js('pack');
const t = counter('packs');
const r = rng(808);

// 1. deltas
let dOk = 0, totalDst = 0, totalDelta = 0;
for (let i = 0; i < 600; i++) {
  const n = r.int(i % 20 === 0 ? 100000 : 4000), src = new Uint8Array(n).map((_, k) => (r.bool(0.7) ? (k * 7 + (k >> 5)) & 255 : r.int(256)));
  const dst = Array.from(src); for (let e = 0; e < 1 + r.int(8); e++) { const at = r.int(dst.length + 1), op = r.int(3); if (op === 0) dst.splice(at, 0, ...Array.from({ length: r.int(40) }, () => r.int(256))); else if (op === 1) dst.splice(at, r.int(60)); else if (dst.length) dst[Math.min(at, dst.length - 1)] ^= 255; }
  const d = new Uint8Array(dst), delta = P.makeDelta(src, d); let ok = false; try { ok = B.eq(P.applyDelta(src, delta), d); } catch (e) { ok = false; }
  t.check(ok, `delta round trip ${i}`); if (ok) dOk++; totalDst += d.length; totalDelta += delta.length;
}
t.note(`deltas: ${dOk} of 600 round trips exact; target bytes ${totalDst} became ${totalDelta} delta bytes (${(100 * totalDelta / totalDst).toFixed(1)}%)`);

// 2. packs against real git
const dir = tmpdir('chron-pk'); let accepted = 0, deltaObjs = 0, idxSame = 0, unpackSame = 0, nObjs = 0;
for (let p = 0; p < 24; p++) {
  const objs = []; const base = Array.from({ length: 60 + r.int(200) }, (_, i) => `row ${i} ${'q'.repeat(i % 9)} value ${r.int(99)}`);
  for (let v = 0; v < 8 + r.int(25); v++) { base[r.int(base.length)] = 'edit ' + v + ' ' + r.int(1e6); if (r.bool(0.3)) base.splice(r.int(base.length), 0, 'added ' + v); const data = B.utf8(base.join('\n') + '\n'); objs.push({ id: O.hashObject('blob', data), type: 'blob', data, name: 'file' + (v % 3) + '.txt' }); }
  objs.push({ id: O.hashObject('blob', new Uint8Array(0)), type: 'blob', data: new Uint8Array(0) });
  const seen = new Set(); const uniq = objs.filter((o) => (seen.has(o.id) ? false : seen.add(o.id)));
  const refDelta = p % 2 === 1, res = P.writePack(uniq, { refDelta, window: 3 + (p % 8), depth: p % 5 === 0 ? 3 : 50 }); nObjs += uniq.length;
  const back = P.readPack(res.pack); let same = back.objects.size === uniq.length; for (const o of uniq) { const g = back.objects.get(o.id); if (!g || !B.eq(g.data, o.data)) same = false; } t.check(same, `pack ${p} reads back identically`);
  const d = path.join(dir, 'p' + p); fs.mkdirSync(d); git(d, ['init', '-q', '--bare']);
  fs.writeFileSync(path.join(d, 'x.pack'), res.pack); fs.writeFileSync(path.join(d, 'x.idx'), res.idx);
  const vp = git(d, ['verify-pack', '-v', 'x.idx']); t.check(vp.code === 0, `pack ${p} (${refDelta ? 'REF' : 'OFS'}_DELTA) verify-pack`, vp.etext + vp.text.slice(-200)); if (vp.code === 0) accepted++;
  deltaObjs += (vp.text.match(/^\w{40} \w+\s+\d+ \d+ \d+ \d+ \w{40}$/gm) || []).length + (vp.text.match(/^\w{40} \w+\s+\d+ \d+ \d+ \d+ \d+ \w{40}$/gm) || []).length;
  const ip = git(d, ['index-pack', '-o', 'regen.idx', 'x.pack']); t.check(ip.code === 0 && fs.existsSync(path.join(d, 'regen.idx')) && Buffer.compare(fs.readFileSync(path.join(d, 'regen.idx')), Buffer.from(res.idx)) === 0, `pack ${p}: git index-pack gives our .idx byte for byte`, ip.etext); if (ip.code === 0 && fs.existsSync(path.join(d, 'regen.idx')) && Buffer.compare(fs.readFileSync(path.join(d, 'regen.idx')), Buffer.from(res.idx)) === 0) idxSame++;
  const up = git(d, ['unpack-objects'], { input: res.pack }); const ids = uniq.map((o) => o.id); const ok2 = up.code === 0 && ids.every((id) => git(d, ['cat-file', '-e', id]).code === 0 && Buffer.compare(git(d, ['cat-file', 'blob', id]).out, Buffer.from(uniq.find((o) => o.id === id).data)) === 0);
  t.check(ok2, `pack ${p}: git unpack-objects reproduces every object`, up.etext); if (ok2) unpackSame++;
}
t.note(`packs: ${accepted} of 24 accepted by git verify-pack, ${idxSame} idx files byte-identical to git index-pack, ${unpackSame} unpacked to identical objects (${nObjs} objects, ${deltaObjs} stored as deltas)`);
// 3. a reader for a pack that real git made with a bigger window
{
  const d = path.join(dir, 'real'); fs.mkdirSync(d); git(d, ['init', '-q']); const lines = Array.from({ length: 400 }, (_, i) => 'line ' + i);
  for (let v = 0; v < 25; v++) { lines[r.int(400)] = 'v' + v + ' ' + r.int(1e6); fs.writeFileSync(path.join(d, 'f.txt'), lines.join('\n') + '\n'); git(d, ['add', '.']); git(d, ['commit', '-qm', 'v' + v]); }
  git(d, ['repack', '-adfq', '--window=50', '--depth=40']);
  const pk = fs.readdirSync(path.join(d, '.git/objects/pack')).filter((f) => f.endsWith('.pack'))[0]; const bytes = new Uint8Array(fs.readFileSync(path.join(d, '.git/objects/pack', pk)));
  const rd = P.readPack(bytes); const ids = [...rd.objects.keys()]; const out = git(d, ['cat-file', '--batch'], { input: ids.join('\n') + '\n' }).out; let pos = 0, good = 0;
  for (const id of ids) { const nl = out.indexOf(10, pos), len = +out.subarray(pos, nl).toString().split(' ')[2]; if (Buffer.compare(out.subarray(nl + 1, nl + 1 + len), Buffer.from(rd.objects.get(id).data)) === 0) good++; pos = nl + 1 + len + 1; }
  t.check(good === ids.length, 'every object of a git-made pack (window 50, depth 40) decodes identically'); t.note(`git-made pack: ${good} of ${ids.length} objects decoded identically, deepest delta chain ${Math.max(...rd.entries.map((e) => e.depth))}`);
}
rmrf(dir);
t.done();
