#!/usr/bin/env node
/**
 * smoke.mjs - one-command regression gate for the whole suite.   npm test   (or: node tools/smoke.mjs [--quick] [app ...])
 *
 *   1. every app folder (index.html + app.json) is opened in headless Edge through tools/browse.mjs and must log 0 console errors
 *   2. every unit-test file (*.test.mjs, test-*.mjs, tests/selftest-*.mjs) is run with node and must exit 0
 *
 * --quick skips step 1. Naming an app limits both steps to that folder. Exit code is non-zero if anything failed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), quick = args.includes('--quick'), only = args.filter((a) => !a.startsWith('--'));
const apps = fs.readdirSync(root, { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, d.name, 'index.html')) && fs.existsSync(path.join(root, d.name, 'app.json')) && (!only.length || only.includes(d.name)))
  .map((d) => d.name).sort();

const rows = []; let failed = 0;
const row = (kind, name, ok, note) => { rows.push({ kind, name, ok, note }); if (!ok) failed++; console.log((ok ? ' ok   ' : ' FAIL ') + kind.padEnd(6) + name.padEnd(44) + note); };

if (!quick) {
  for (const a of apps) {
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [path.join(root, 'tools', 'browse.mjs'), path.join(a, 'index.html'), '--out=' + path.join(root, '_scratch', 'smoke_' + a + '.png'), '--wait=2500'], { cwd: root, encoding: 'utf8', timeout: 120000 });
    const m = /(\d+) error\(s\), (\d+) warning\(s\)/.exec((r.stdout || '') + (r.stderr || ''));
    row('page', a, !!m && m[1] === '0' && r.status === 0, m ? m[1] + ' errors, ' + m[2] + ' warnings, ' + ((Date.now() - t0) / 1000).toFixed(1) + 's' : 'no console summary (browser did not start?)');
  }
}

const TEST = /(\.test\.mjs|\/test-[^/]*\.mjs)$/;
const files = [];
const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (['node_modules', '.git', '_scratch', 'screenshots'].includes(e.name)) continue; const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (TEST.test(p.replace(/\\/g, '/'))) files.push(p); } };
walk(root);
for (const f of files.sort()) {
  const rel = path.relative(root, f).replace(/\\/g, '/'), top = rel.split('/')[0];
  if (only.length && !only.includes(top)) continue;
  const t0 = Date.now(), r = spawnSync(process.execPath, [f], { cwd: root, encoding: 'utf8', timeout: 300000 });
  const tail = ((r.stdout || '').trim().split('\n').filter(Boolean).pop() || '').slice(0, 60);
  row('test', rel, r.status === 0, tail + '  ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
}

console.log('\n' + (rows.length - failed) + ' of ' + rows.length + ' checks passed' + (failed ? ', ' + failed + ' FAILED' : '.'));
process.exit(failed ? 1 : 0);
