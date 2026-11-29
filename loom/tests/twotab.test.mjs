// LOOM - real two-tab test. Opens TWO tabs of one headless Edge/Chrome profile (a real BroadcastChannel / IndexedDB / localStorage
// shared between them), drives tab A with real mouse events and checks what tab B sees.   node loom/tests/twotab.test.mjs   (SHOTS=1 also saves the collab screenshots)
// Covers: join handshake + presence cursors, live edit propagation latency, selection outlines, offline queue + deterministic merge,
// per-user undo across tabs, persistence across reload, and the localStorage-events transport fallback.
// It talks to the browser through the DevTools protocol using Node's built-in WebSocket (no dependencies). Skips (exit 0) if no browser is found.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const shotDir = path.join(root, 'loom', 'screenshots');
const candidates = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
const exe = candidates.find((p) => fs.existsSync(p));
if (!exe) { console.log('twotab: SKIPPED (no Edge/Chrome found)'); process.exit(0); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0, failed = 0;
const T0 = Date.now();
const check = (name, ok, detail) => { if (process.env.TIMING) console.log('   [' + ((Date.now() - T0) / 1000).toFixed(1) + 's]'); if (ok) { passed++; console.log('  ok   ' + name + (detail ? '  (' + detail + ')' : '')); } else { failed++; console.log('  FAIL ' + name + (detail ? '  (' + detail + ')' : '')); } };

// ---- a tiny static server so both tabs share one real origin (http://127.0.0.1) -------------------------------------------------
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end('nope'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;

// ---- browser ---------------------------------------------------------------------------------------------------------------------------
const port = 9800 + Math.floor(Math.random() * 150), profile = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-twotab-'));
const proc = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--allow-file-access-from-files', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
async function cleanup() { try { if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); else proc.kill(); } catch { /* already gone */ } server.close(); await sleep(700); try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ } }
process.on('exit', () => { try { proc.kill(); } catch { /* */ } });
const getJson = async (p, init) => (await fetch(`http://127.0.0.1:${port}${p}`, init)).json();
let version; for (let i = 0; i < 200 && !version; i++) { try { version = await getJson('/json/version'); } catch { await sleep(250); } }
if (!version) { console.log('twotab: could not attach to the browser'); await cleanup(); process.exit(1); }
const browser = new WebSocket(version.webSocketDebuggerUrl); await new Promise((r, j) => { browser.onopen = r; browser.onerror = j; });
let bid = 0; const bpend = new Map(); browser.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && bpend.has(m.id)) { const { r, j } = bpend.get(m.id); bpend.delete(m.id); m.error ? j(new Error(m.error.message)) : r(m.result); } };
const bsend = (method, params = {}) => new Promise((r, j) => { const i = ++bid; bpend.set(i, { r, j }); browser.send(JSON.stringify({ id: i, method, params })); });

class Tab {
  constructor(name) { this.name = name; this.logs = []; this.id = 0; this.pend = new Map(); }
  async open(url) {
    const { targetId } = await bsend('Target.createTarget', { url: 'about:blank' }); this.targetId = targetId;
    let wsUrl; for (let i = 0; i < 80 && !wsUrl; i++) { const t = (await getJson('/json')).find((x) => x.id === targetId); wsUrl = t && t.webSocketDebuggerUrl; if (!wsUrl) await sleep(100); }
    this.ws = new WebSocket(wsUrl); await new Promise((r, j) => { this.ws.onopen = r; this.ws.onerror = j; });
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pend.has(m.id)) { const { r, j } = this.pend.get(m.id); this.pend.delete(m.id); m.error ? j(new Error(m.error.message)) : r(m.result); return; }
      if (m.method === 'Runtime.exceptionThrown') this.logs.push({ type: 'exception', text: m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text });
      else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) this.logs.push({ type: m.params.type, text: m.params.args.map((a) => a.value ?? a.description).join(' ') });
    };
    await this.send('Runtime.enable'); await this.send('Page.enable');
    await this.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await this.send('Page.navigate', { url });
    for (let i = 0; i < 100; i++) { await sleep(100); try { if (await this.eval('!!(window.__loom && document.querySelector("#layers .lrow"))')) return; } catch { /* still loading */ } }
    throw new Error(this.name + ': page did not become ready');
  }
  send(method, params = {}) { return new Promise((r, j) => { const i = ++this.id; this.pend.set(i, { r, j }); this.ws.send(JSON.stringify({ id: i, method, params })); }); }
  async eval(expr) { const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; }
  front() { return bsend('Target.activateTarget', { targetId: this.targetId }); }
  mouse(type, x, y, extra = {}) { return this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' || type === 'mouseMoved' ? 0 : 1, clickCount: 1, ...extra }); }
  async drag(x1, y1, x2, y2, steps = 10) { await this.mouse('mouseMoved', x1, y1); await this.mouse('mousePressed', x1, y1); for (let i = 1; i <= steps; i++) { await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + ((x2 - x1) * i) / steps, y: y1 + ((y2 - y1) * i) / steps, button: 'left', buttons: 1 }); await sleep(12); } await this.mouse('mouseReleased', x2, y2); }
  async key(key, mods = 0, code) { const kc = code || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0); const base = { key, windowsVirtualKeyCode: kc, nativeVirtualKeyCode: kc, modifiers: mods }; await this.send('Input.dispatchKeyEvent', { type: key.length === 1 && !(mods & 6) ? 'keyDown' : 'rawKeyDown', ...base, text: key.length === 1 && !(mods & 6) ? key : undefined }); await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }); }
  async shot(name) { await this.front(); await sleep(250); const r = await this.send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(shotDir, { recursive: true }); fs.writeFileSync(path.join(shotDir, name), Buffer.from(r.data, 'base64')); }
  async until(expr, ms = 4000, every = 25) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await this.eval(expr)) return Date.now() - t0; } catch { /* page busy */ } await sleep(every); } return -1; }
}
const layers = (t) => t.eval('__loom.store.scene().paint.length');
const canon = (t) => t.eval('(()=>{const s=__loom.store.doc.canonical();let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))|0;return h+":"+s.length})()');

async function scenario(label, query, base) {
  base = base || `${origin}/loom/index.html`;
  console.log(`\n[${label}]`);
  const A = new Tab('A'), B = new Tab('B');
  await A.open(`${base}?${query}`); await B.open(`${base}?${query}`);
  const kinds = await A.eval('JSON.stringify(__loom.store.status())'); console.log('  transport/storage:', kinds);
  // 1. handshake + presence
  const seeA = await A.until('__loom.store.peers.size === 1', 5000), seeB = await B.until('__loom.store.peers.size === 1', 5000);
  check('each tab sees the other as a collaborator', seeA >= 0 && seeB >= 0, `A in ${seeA} ms, B in ${seeB} ms`);
  check('both tabs show the same seeded document (no duplicate demo)', (await layers(A)) === (await layers(B)) && (await layers(A)) > 50, `${await layers(A)} layers`);
  const names = await A.eval('[...__loom.store.peers.values()].map(p=>p.name).join()'), meB = await B.eval('__loom.store.me.name');
  check('collaborators have distinct names', names === meB && names !== (await A.eval('__loom.store.me.name')), `A=${await A.eval('__loom.store.me.name')}, B=${meB}`);
  // 2. cursor
  await A.front(); await sleep(0); const stage = await A.eval('(()=>{const r=document.getElementById("stage").getBoundingClientRect();return [r.left,r.top]})()');
  await sleep(700);   // let the opening zoom-to-fit animation finish
  await A.mouse('mouseMoved', stage[0] + 421, stage[1] + 301); await A.mouse('mouseMoved', stage[0] + 420, stage[1] + 300); await sleep(60);
  const wx = await A.eval('__loom.store.me.cursor.x'), cur = await B.until(`[...__loom.store.peers.values()].some(p => p.cursor && Math.abs(p.cursor.x - ${wx}) < 0.01)`, 3000);
  check("A's mouse cursor arrives in B in world coordinates", cur >= 0, cur >= 0 ? cur + ' ms' : 'A world ' + (await A.eval('JSON.stringify(__loom.view.toWorld(420,300))')) + ' / B sees ' + (await B.eval('JSON.stringify([...__loom.store.peers.values()].map(p=>p.cursor))')) + ' B world ' + (await B.eval('JSON.stringify(__loom.view.toWorld(420,300))')));
  await B.front(); await sleep(350);
  check("B renders A's named cursor in its overlay", await B.eval('document.querySelectorAll("#ov .cursor-tag").length === 1 && document.querySelector("#ov .cursor-tag text").textContent === [...__loom.store.peers.values()][0].name'));
  // 3. draw in A with real mouse events, see it in B
  await A.front(); const before = await layers(B);
  await A.key('r'); const t0 = Date.now();
  await A.drag(stage[0] + 40, stage[1] + 560, stage[0] + 160, stage[1] + 640); const tDone = Date.now();
  const lat = await B.until(`__loom.store.scene().paint.length === ${before + 1}`, 4000, 10);
  check('rectangle drawn in A appears in B', lat >= 0, `${Date.now() - tDone} ms after mouse-up`);
  const idA = await A.eval('__loom.store.selection[0]'); check('B holds the same object, with the same properties', JSON.stringify(await B.eval(`__loom.store.doc.props(${JSON.stringify(idA)})`)) === JSON.stringify(await A.eval(`__loom.store.doc.props(${JSON.stringify(idA)})`)));
  // 4. live drag preview: while A drags the new rect, B sees it move before mouse-up
  await A.key('v'); await A.mouse('mouseMoved', stage[0] + 100, stage[1] + 600); await A.mouse('mousePressed', stage[0] + 100, stage[1] + 600);
  for (let i = 1; i <= 6; i++) { await A.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: stage[0] + 100 + i * 25, y: stage[1] + 600 - i * 10, button: 'left', buttons: 1 }); await sleep(30); }
  const liveSeen = await B.until(`(()=>{const o=__loom.store.remoteOver[${JSON.stringify(idA)}];return !!o && o.x !== __loom.store.doc.get(${JSON.stringify(idA)},'x')})()`, 2000, 15);
  check("B sees A's rectangle move live, before A releases the mouse", liveSeen >= 0, liveSeen + ' ms');
  const peerSel = await B.eval(`[...__loom.store.peers.values()][0].sel.includes(${JSON.stringify(idA)})`); check("B knows what A has selected (outline)", peerSel);
  if (process.env.SHOTS && label === 'BroadcastChannel') { await A.shot('collab-a.png'); await B.shot('collab-b.png'); }   // SHOTS=1 refreshes the README screenshots
  await A.mouse('mouseReleased', stage[0] + 250, stage[1] + 540);
  const settled = await B.until(`__loom.store.doc.get(${JSON.stringify(idA)},'x') === __loom.store.doc.get(${JSON.stringify(idA)},'x') && Object.keys(__loom.store.remoteOver).length === 0`, 2000);
  check('after release the preview is replaced by committed operations', settled >= 0 && (await canon(A)) === (await canon(B)), 'states equal: ' + (await canon(A)));

  // 5. offline: both edit, then reconnect and merge
  await A.eval('document.getElementById("btnOffline").click()');
  check('offline switch parks A (no peers, status shows offline)', (await A.eval('document.getElementById("syncText").textContent')).startsWith('Offline'));
  await A.front(); await A.key('o'); await A.drag(stage[0] + 300, stage[1] + 560, stage[0] + 400, stage[1] + 640);          // A: new ellipse
  await A.eval(`__loom.store.txn((tx)=>tx.set(${JSON.stringify(idA)},'fill',{t:'solid',c:'#ff0000',a:1}))`);       // A: colour the rect red
  await B.eval(`__loom.store.txn((tx)=>tx.set(${JSON.stringify(idA)},'fill',{t:'solid',c:'#0000ff',a:1}))`);      // B: colour the same rect blue (conflict)
  await B.front(); await B.key('r'); await B.drag(stage[0] + 500, stage[1] + 560, stage[0] + 600, stage[1] + 640);            // B: new rectangle
  await sleep(400);
  check("while offline neither side sees the other's edits (the tabs have diverged)", (await canon(A)) !== (await canon(B)));
  check('A queued its operations locally', (await A.eval('__loom.store.status().pending')) > 3, (await A.eval('__loom.store.status().pending')) + ' queued');
  await A.eval('document.getElementById("btnOffline").click()');
  let ok = false; for (let i = 0; i < 100 && !ok; i++) { await sleep(40); ok = (await canon(A)) === (await canon(B)); }
  check('after reconnecting both tabs converge to an identical state', ok, 'hash ' + (await canon(A)));
  const winner = await A.eval(`JSON.stringify(__loom.store.doc.get(${JSON.stringify(idA)},'fill'))`); check('the conflicting colour edits resolved the same way on both tabs', winner === await B.eval(`JSON.stringify(__loom.store.doc.get(${JSON.stringify(idA)},'fill'))`), winner);
  check('both offline additions survived the merge', (await layers(A)) === (await layers(B)) && (await layers(A)) === before + 3, `${await layers(A)} layers`);

  // 6. per-user undo: B undoes only B's last transaction
  const nBefore = await layers(A);
  await B.eval('__loom.store.undo()');   // B's rectangle
  const undone = await A.until(`__loom.store.scene().paint.length === ${nBefore - 1}`, 3000);
  check("B's undo removes B's own rectangle in both tabs and leaves A's ellipse alone", undone >= 0 && (await A.eval('__loom.store.scene().paint.some(i=>__loom.store.scene().p(i).type==="ellipse" && __loom.store.scene().name(i)==="Ellipse")')));
  // 7. persistence
  const have = await canon(A); await sleep(500);
  await A.send('Page.reload'); for (let i = 0; i < 100; i++) { await sleep(100); try { if (await A.eval('!!(window.__loom && document.querySelector("#layers .lrow"))')) break; } catch { /* */ } }
  await A.until('__loom.store.peers.size === 1', 5000);
  check('document survives a reload (restored from storage, then re-synced)', (await canon(A)) === have && (await layers(A)) === nBefore - 1, `${await layers(A)} layers`);
  const errs = [...A.logs, ...B.logs].filter((l) => l.type !== 'warning');
  check('no console errors in either tab', errs.length === 0, errs.map((e) => e.text).join(' | ').slice(0, 200));
  for (const t of [A, B]) { try { t.ws.close(); await bsend('Target.closeTarget', { targetId: t.targetId }); } catch { /* */ } }
}

try {
  if (!process.env.ONLY || process.env.ONLY === 'bc') await scenario('BroadcastChannel', 'room=bc');
  if (!process.env.ONLY || process.env.ONLY === 'ls') await scenario('storage events (fallback)', 'room=ls&transport=ls&storage=ls');
  if (!process.env.ONLY || process.env.ONLY === 'file') await scenario('file:// origin', 'room=fl', pathToFileURL(path.join(root, 'loom', 'index.html')).href);
} catch (e) { failed++; console.log('  FAIL harness error:', e.stack); }
await cleanup();
console.log(`\ntwotab: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
