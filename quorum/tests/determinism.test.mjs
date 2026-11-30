// Determinism and time travel: same seed + same command script = bit-identical run (trace hash and full-state digest), across two runs and
// across processes; replaying from the seed to event k gives exactly the state the live run had at k; branching the past is itself deterministic.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { harness, chaosRun, chaosConfig, Sim, U } from './lib.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Timeline } = require('../js/timeline.js');
const Scn = require('../js/scenarios.js');
const { check, done, info } = harness('determinism');

// 1. two runs of the same seed/config are identical; different seeds differ
{
  let same = 0, diffHash = new Set(), n = 300, seeds = [];
  for (let s = 1; s <= n; s++) {
    const a = chaosRun(s, {}, { noLiveness: true }), b = chaosRun(s, {}, { noLiveness: true });
    if (a.sim.traceHash === b.sim.traceHash && a.sim.digest() === b.sim.digest() && a.sim.nEvents === b.sim.nEvents) same++;
    diffHash.add(a.sim.traceHash);
  }
  check(same === n, `${n} chaos runs (3-7 servers) reproduce: identical trace hash, full-state digest and event count on a second run`, same + '/' + n);
  check(diffHash.size === n, 'different seeds give different trace hashes', diffHash.size + ' distinct of ' + n);
}
// 2. a fresh process produces the same hashes
{
  const seeds = [3, 17, 101, 999, 2024, 4242]; const here = seeds.map((seed) => { const r = chaosRun(seed, {}, { noLiveness: true }); return seed + ':' + r.sim.traceHash + ':' + r.sim.digest(); });
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./determinism-child.mjs', import.meta.url)), ...seeds.map(String)], { encoding: 'utf8' });
  const there = (r.stdout || '').trim().split('\n');
  check(r.status === 0 && JSON.stringify(there) === JSON.stringify(here), 'a fresh node process reproduces the trace hash and state digest of 6 chaos runs', (r.stderr || '').slice(0, 200));
  info('example: seed 17 -> trace ' + here[1].split(':')[1] + ', ' + chaosRun(17, {}, { noLiveness: true }).sim.nEvents + ' events');
}
// 3. any difference in the script changes the hash
{
  const mk = (extra) => { const s = new Sim({ seed: 5, n: 5 }); s.apply({ t: 'workload', on: true, opts: { every: 40 } }); s.run(1000); if (extra) s.apply(extra); s.run(2500); return s.traceHash; };
  const base = mk(null);
  check(mk(null) === base, 'scripted run repeats');
  check(mk({ t: 'kill', id: 'leader', disk: 'keep' }) !== base && mk({ t: 'loss', p: 0.2 }) !== base && mk({ t: 'skew', id: 2, rate: 1.1 }) !== base, 'killing the leader, adding loss or skewing a clock each change the trace');
}
// 4. time travel: replay to event k equals the live state at k
{
  let checked = 0, bad = 0, runs = 0, maxK = 0, maxMs = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const cfg = chaosConfig(seed); const tl = new Timeline({ seed, n: cfg.n, pool: cfg.pool, raft: cfg.raft, net: cfg.net, disk: cfg.disk });
    tl.issue({ t: 'workload', on: true, opts: { every: 35, nClients: 3 } }); tl.issue({ t: 'monkey', on: true, opts: { every: cfg.every, membership: cfg.membership } });
    const live = new Map(); let guard = 0;
    while (tl.cursor < 4000 && guard++ < 6000) {
      if (!tl.step()) break;
      if (tl.cursor % 211 === 0) live.set(tl.cursor, tl.digest());
      if (tl.cursor === 1500) tl.issue({ t: 'kill', id: 'leader', disk: 'tear' });          // a user command in the middle of the run
      if (tl.cursor === 2500) tl.issue({ t: 'partition', groups: [[1, 2], [3, 4, 5, 6, 7].filter((i) => i <= 7)] });
      if (tl.cursor === 2500 && !live.has(2500)) live.set(2500, tl.digest());
      if (tl.cursor === 1500) live.set(1500, tl.digest());
    }
    runs++; maxK = Math.max(maxK, tl.total);
    const ks = [...live.keys()].sort(() => (U.mulberry32(seed)() < 0.5 ? 1 : -1));
    const order = ks.concat(ks.slice().reverse());                                        // forwards and backwards, with rebuilds in between
    for (const k of order) { const t0 = Date.now(); tl.seek(k); maxMs = Math.max(maxMs, Date.now() - t0); checked++; if (tl.cursor !== k || tl.digest() !== live.get(k)) bad++; }
  }
  info(`time travel: ${checked} seeks over ${runs} runs (longest ${maxK} events)`);
  check(bad === 0, `replay from the seed to event k reproduces the live full-state digest: ${checked} seeks over ${runs} chaos runs (up to ${maxK} events, with user commands in the middle)`, bad + ' mismatches');
  info(`slowest seek: ${maxMs} ms`);
}
// 5. time travel through a scripted scenario, scrubbed event by event
{
  const sc = Scn.byId('figure-8'); const tl = new Timeline(sc.cfg), script = sc.script(); const live = [];
  for (;;) { for (const c of script.poll(tl.sim)) tl.issue(c); live[tl.cursor] = tl.digest(); if (script.done || tl.cursor >= 20000 || !tl.step()) break; }
  let bad = 0; for (let k = 0; k <= tl.total; k += 1) { tl.seek(k); if (tl.digest() !== live[k]) bad++; }
  check(bad === 0 && tl.total > 100, `figure-8 scenario: all ${tl.total + 1} positions, scrubbed one event at a time, match the live run`, bad + ' mismatches');
  tl.seek(tl.total); check(tl.digest() === live[tl.total], 'seeking back to the end restores the final state');
}
// 6. branching the past is deterministic and discards the recorded future
{
  const sc = Scn.byId('leader-failure'); const tl = new Timeline(sc.cfg), script = sc.script();
  while (!script.done && tl.cursor < 20000) { for (const c of script.poll(tl.sim)) tl.issue(c); if (!tl.step()) break; }
  const total = tl.total, k = Math.floor(total / 2);
  tl.seek(k); let branched = false; tl.onBranch = () => { branched = true; };
  tl.issue({ t: 'loss', p: 0.25 }); for (let i = 0; i < 600; i++) tl.step();
  check(branched && tl.total === k + 600 && tl.cmds.every((c) => c.at <= tl.total), 'issuing a command in the past branches: the future is discarded');
  const d1 = tl.digest(); const fresh = new Timeline(sc.cfg); fresh.cmds = tl.cmds.map((c) => ({ at: c.at, cmd: c.cmd })); fresh.total = tl.total; fresh._due();
  fresh.seek(tl.total); check(fresh.digest() === d1, 'a fresh timeline built only from (config, recorded commands) reaches the identical branched state');
}
done();
