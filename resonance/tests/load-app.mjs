/* Loads the app's own classic <script> files into a Node vm context with a minimal window stub, so tests exercise
 * the real song / style / sequencer code (no copies). No audio is created: the engine only needs an AudioContext
 * when init() is called, which these tests never do. */
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const jsDir = path.join(here, '..', 'js');

export function loadApp(files = ['core', 'consonance', 'engine', 'seq', 'presets', 'styles', 'songs']) {
  const store = {};
  const win = {
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    document: { hidden: false },
    console, setTimeout, clearTimeout, Math, JSON, Date,
  };
  win.window = win; win.globalThis = win;
  const ctx = vm.createContext(win);
  for (const f of files) {
    const file = path.join(jsDir, f + '.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }
  return win;   // win.R is the app namespace
}
