// Runs a batch of seeded chaos runs across worker threads (not itself a test). Each worker calls lib.chaosRun and returns a compact record per seed.
import { Worker } from 'node:worker_threads';
import os from 'node:os';

export function runSeeds(job, seeds, params) {
  const W = Math.max(1, Math.min(12, (os.availableParallelism ? os.availableParallelism() : 4) - 1, Math.ceil(seeds.length / 40)));
  const slices = Array.from({ length: W }, () => []);
  seeds.forEach((s, i) => slices[i % W].push(s));
  return Promise.all(slices.filter((s) => s.length).map((sl) => new Promise((res, rej) => {
    const w = new Worker(new URL('./chaos-worker.mjs', import.meta.url), { workerData: { job, seeds: sl, params: params || {} } });
    w.on('message', res); w.on('error', rej); w.on('exit', (c) => { if (c) rej(new Error('worker exit ' + c)); });
  }))).then((parts) => [].concat(...parts).sort((a, b) => a.seed - b.seed));
}
