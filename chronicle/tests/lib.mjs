// Shared helpers for the Chronicle tests: module loading, a tiny assertion counter, seeded randomness, git oracle helpers.
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const here = path.dirname(fileURLToPath(import.meta.url));
export const js = (n) => require(path.join(here, '..', 'js', n + '.js'));

export function counter(name) {
  const c = { pass: 0, fail: 0, name, notes: [] };
  c.check = (cond, label, detail) => { if (cond) c.pass++; else { c.fail++; if (c.fail <= 12) console.log('FAIL ' + label + (detail ? '  ' + String(detail).slice(0, 400) : '')); } };
  c.note = (s) => { c.notes.push(s); console.log(s); };
  c.done = () => { console.log(`${name}: ${c.pass} checks passed, ${c.fail} failed`); if (c.fail) process.exit(1); };
  return c;
}

/** mulberry32 */
export function rng(seed) {
  let a = seed >>> 0;
  const r = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  r.int = (n) => Math.floor(r() * n);
  r.pick = (arr) => arr[Math.floor(r() * arr.length)];
  r.bool = (p = 0.5) => r() < p;
  return r;
}

export const tmpdir = (prefix = 'chron') => fs.mkdtempSync(path.join(os.tmpdir(), prefix + '-'));
export const rmrf = (d) => { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch {} };
const EMPTY_CFG = path.join(os.tmpdir(), 'chron-empty-gitconfig'); try { fs.writeFileSync(EMPTY_CFG, ''); } catch {}
const GIT_ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: EMPTY_CFG, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', GIT_PAGER: 'cat' };
export const GIT_CFG = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'init.defaultBranch=main', '-c', 'core.quotepath=off', '-c', 'advice.detachedHead=false', '-c', 'commit.gpgsign=false', '-c', 'gc.auto=0'];
export function git(cwd, args, opts = {}) {
  const r = spawnSync('git', [...GIT_CFG, ...args], { cwd, input: opts.input, env: { ...GIT_ENV, ...(opts.env || {}) }, maxBuffer: 1 << 28 });
  return { code: r.status, out: r.stdout, err: r.stderr, text: r.stdout ? r.stdout.toString('utf8') : '', etext: r.stderr ? r.stderr.toString('utf8') : '' };
}
export function gitAsync(cwd, args, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn('git', [...GIT_CFG, ...args], { cwd, env: { ...GIT_ENV, ...(opts.env || {}) } });
    const o = [], e = []; p.stdout.on('data', (d) => o.push(d)); p.stderr.on('data', (d) => e.push(d));
    p.on('close', (code) => { const out = Buffer.concat(o), err = Buffer.concat(e); resolve({ code, out, err, text: out.toString('utf8'), etext: err.toString('utf8') }); });
    p.on('error', (er) => resolve({ code: -1, out: Buffer.alloc(0), err: Buffer.from(String(er)), text: '', etext: String(er) }));
    if (opts.input !== undefined) p.stdin.end(opts.input); else p.stdin.end();
  });
}
/** run async tasks with limited concurrency */
export async function pool(items, limit, fn) {
  let i = 0; const results = new Array(items.length);
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (i < items.length) { const k = i++; results[k] = await fn(items[k], k); } }));
  return results;
}
export const CONC = Math.max(2, Math.min(8, os.cpus().length));
/** The differential tests use real git as the oracle; without it they report so and succeed (nothing can be compared). */
export function requireGit() {
  const r = spawnSync('git', ['--version'], { encoding: 'utf8' });
  if (r.status !== 0) { console.log('git was not found on PATH: the differential tests against real git are skipped here'); process.exit(0); }
  return r.stdout.trim();
}
