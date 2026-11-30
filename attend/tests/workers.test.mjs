// (8b) The Web-Worker path and the main-thread path must give identical results for a seed. Here the "worker" is a node worker_threads
//      Worker running the very same Host class that js/worker.js runs in the browser, driven only by messages (build, start, progress events).
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { harness, Train, here } from './lib.mjs';
const { check, done, info } = harness('workers');

const SPEC = { corpus: { id: 'arithmetic', maxOperand: 9, chars: 12000 }, model: { layers: 2, heads: 2, dim: 16, ctx: 16, dropout: 0.1 }, train: { seed: 7, lr: 0.006, batch: 8, warmup: 5, total: 80, evalEvery: 20 } };

// main-thread reference: the Trainer driven directly, with the same evaluation schedule the Host uses (step 0, then every evalEvery steps)
const direct = new Train.Trainer(SPEC); const info0 = direct.setup(); const dLoss = [], dVal = [{ step: 0, loss: direct.evalVal() }];
for (let s = 0; s < 80; s++) { const r = direct.stepOnce(); dLoss.push(r.loss); if (r.step % 20 === 0) dVal.push({ step: r.step, loss: direct.evalVal() }); }

// worker run
const w = new Worker(path.join(here, 'workerhost.cjs')); let nextId = 1; const pending = new Map(), events = [];
w.on('message', (m) => { if (m.evt) events.push(m); else if (pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.ok ? p.res(m.result) : p.rej(new Error(m.error)); } });
const call = (cmd, args) => new Promise((res, rej) => { const id = nextId++; pending.set(id, { res, rej }); w.postMessage({ id, cmd, args }); });
const built = await call('build', SPEC);
check(built.params === info0.params && built.vocab === info0.vocab && built.nTrain === info0.nTrain && built.baselines.bigram === info0.baselines.bigram, 'the worker builds the same model, vocabulary, data split and baselines as the main thread');
await call('start');
const t0 = Date.now(); while (!events.some((e) => e.evt === 'progress' && e.done) && Date.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 25));
const wLoss = [], wVal = []; for (const e of events) if (e.evt === 'progress') { for (const l of e.losses) wLoss.push(l); for (const v of e.vals) wVal.push(v); }
check(wLoss.length === 80 && dLoss.length === 80, `the worker ran all 80 steps and reported each loss (${wLoss.length} received over ${events.filter((e) => e.evt === 'progress').length} progress messages)`);
check(dLoss.every((x, i) => Object.is(Math.fround(x), wLoss[i])), 'every training loss from the worker is bit-identical to the main-thread loss (same seed, dropout on)');
check(JSON.stringify(dVal.map((v) => [v.step, Math.fround(v.loss)])) === JSON.stringify(wVal.map((v) => [v.step, Math.fround(v.loss)])), `validation losses at steps ${dVal.map((v) => v.step).join(', ')} are identical`);
// the weights too: fetch a checkpoint from the worker and compare it with the main-thread checkpoint
const ckW = (await call('checkpoint', { withOptimizer: true })).bytes, ckD = direct.checkpoint(true);
const strip = (b) => Buffer.from(b).toString('hex');
check(strip(ckW) === strip(ckD), `the worker's checkpoint (${ckW.length} bytes, weights + optimiser + RNG state) is byte-identical to the main thread's`);
// a command that works while paused: generation through the worker equals generation in the main thread with the same seed
const g1 = await call('generate', { prompt: '3+4=', n: 6, opts: { greedy: true }, seed: 1 });
const gen = []; const t1 = Date.now(); while (gen.length < 6 && Date.now() - t1 < 10000) { for (const e of events) if (e.evt === 'gen' && e.gid === g1.gid) { gen.length = 0; for (const ev of events) if (ev.evt === 'gen' && ev.gid === g1.gid) gen.push(...ev.items); } await new Promise((r) => setTimeout(r, 20)); }
const ref = direct.generateIds(Array.from(direct.encode('3+4=')), 6, { greedy: true });
check(gen.map((x) => x.id).join() === ref.map((x) => x.id).join(), `greedy generation through the worker equals the main thread (${JSON.stringify(direct.tok.decode(ref.map((x) => x.id)))})`);
await w.terminate();
info('worker and main thread agree on 80 losses, 5 validation losses, the final checkpoint and a generation');
done();
