// Worker / main-thread parity: the page builds its Web Worker from createEngine.toString(). Here the same source text runs in a Node worker thread
// and must return exactly the world the main thread computes, through the same export path (copied typed arrays) the page uses.
import { Worker } from 'node:worker_threads';
import { E, t, ok, eq, log, finish } from './_harness.mjs';
console.log('worker parity');

const source = 'const { parentPort } = require("node:worker_threads");\n' +
  'const create = ' + E.createEngine.toString() + ';\nconst Eng = create(); const sess = Eng.createSession();\n' +
  'parentPort.on("message", (d) => { try { const r = sess.run(d.params, (f, l) => parentPort.postMessage({ type: "progress", f, label: l })); const x = Eng.exportResult(r); parentPort.postMessage({ type: "done", result: x.result, river: x.river, hash: Eng.hashResult(x.result) }, x.transfer); } catch (e) { parentPort.postMessage({ type: "error", message: String(e && e.stack || e) }); } });';
const worker = new Worker(source, { eval: true });
const ask = (params) => new Promise((res, rej) => { const prog = []; const h = (m) => { if (m.type === 'progress') prog.push(m); else { worker.off('message', h); m.type === 'done' ? res({ ...m, prog }) : rej(new Error(m.message)); } }; worker.on('message', h); worker.postMessage({ params }); });

const cases = [{ seed: 'aurelia', quality: 0 }, { seed: 'cobalt-reach-418', quality: 1, plates: 9, sea: 0.62 }, { seed: 'nova-crown-902', quality: 0, tilt: 38, temp: 2, moist: 0.3, age: 0.8 }];
const results = [];
for (const p of cases) results.push(await ask(p).catch((e) => ({ error: e })));
t('every case ran in the worker', () => results.forEach((r) => ok(!r.error, r.error && r.error.message)));
cases.forEach((p, i) => t('worker hash == main-thread hash: ' + JSON.stringify(p), () => { const main = E.generate(p), mainHash = E.hashResult(main); eq(results[i].hash, mainHash, 'worker and main thread disagree'); eq(E.hashResult(results[i].result), mainHash); log('hash ' + mainHash); }));
const cached = await ask({ seed: 'aurelia', quality: 0, moist: 0.5, temp: -3 }).catch((e) => ({ error: e }));
t('worker staged re-run (moisture + temperature changed) == fresh main-thread run', () => { ok(!cached.error, cached.error && cached.error.message); eq(cached.hash, E.hashResult(E.generate({ seed: 'aurelia', quality: 0, moist: 0.5, temp: -3 }))); });
t('river geometry and the home direction match too, and progress is reported in order from 0 to 1', () => {
  const p = cases[0], main = E.exportResult(E.generate(p)), w = results[0];
  eq(w.river.verts.length, main.river.verts.length); eq(w.river.idx.length, main.river.idx.length); ok(w.river.verts.every((v, i) => v === main.river.verts[i]), 'ribbon vertices differ'); eq(w.result.home, main.result.home);
  const f = w.prog.map((m) => m.f); ok(f.length > 8 && f[0] <= 0.05 && f[f.length - 1] === 1 && f.every((v, i) => i === 0 || v >= f[i - 1] - 1e-9), 'progress should be monotonic: ' + f.slice(0, 5)); ok(new Set(w.prog.map((m) => m.label)).size >= 6, 'phase labels missing'); log(f.length + ' progress messages, ' + new Set(w.prog.map((m) => m.label)).size + ' phases');
});
await worker.terminate();
finish('parity');
