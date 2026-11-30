// Drives every tab of Entropy with real mouse and key events and writes the README screenshots (not a smoke test; the runner skips it).
//   npm run serve   (or any static server on :8080), then:
//   node tools/browse.mjs http://localhost:8080/entropy/index.html --script=entropy/tests/ui.scenario.mjs --out=entropy/screenshots/hero.png
//   node tools/browse.mjs http://localhost:8080/entropy/index.html --script=entropy/tests/ui.scenario.mjs --mobile --w=375 --h=812 --out=entropy/screenshots/mobile.png
export default async (page) => {
  const phone = (await page.eval('innerWidth')) < 600;
  const range = (sel, v) => page.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}); r.value = ${v}; r.dispatchEvent(new Event('input')); })()`);
  const sel = (sel, v) => page.eval(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change')); })()`);
  await page.wait(3000);
  await page.shot(phone ? 'mobile.png' : 'hero.png');
  if (phone) { await page.eval(`window.scrollTo(0, 780)`); await page.wait(250); await page.shot('mobile-results.png'); await page.eval(`window.__entropy.show('bits')`); await page.wait(1200); await page.eval(`window.scrollTo(0, 560)`); await page.wait(250); await page.shot('mobile-bits.png'); await page.eval(`window.__entropy.show('squeeze')`); await page.wait(400); return; }
  // Squeeze, light theme
  await page.key('d'); await page.wait(500); await page.shot('light.png'); await page.key('d');
  // Bit explorer: a mixed stream, hovering a match
  await page.key('2'); await page.wait(900); await sel('#bxSrc', 'mixed'); await page.wait(900);
  const r = await page.eval(`(() => { const b = document.querySelector('.bx-cv').getBoundingClientRect(); return [b.left, b.top]; })()`);
  await page.eval(`document.querySelector('.bx-grid').scrollTop = 60`); await page.wait(200);
  await page.eval(`window.scrollTo(0, 150)`); await page.wait(200);
  const r2 = await page.eval(`(() => { const b = document.querySelector('.bx-cv').getBoundingClientRect(); return [b.left, b.top]; })()`);
  await page.move(r2[0] + 420, r2[1] + 190); await page.wait(300);
  await page.shot('bits.png');
  // Ciphers: SHA-256 mid-way, AES after the first MixColumns
  await page.key('3'); await page.wait(900); await range('.sha .pl-range', 23); await range('.aes .pl-range', 4); await page.wait(300); await page.shot('ciphers.png');
  await page.eval(`document.querySelector('.av').scrollIntoView()`); await page.eval(`window.scrollBy(0, -70)`); await page.wait(300); await page.shot('avalanche.png');
  await page.eval(`document.querySelector('.modes').scrollIntoView()`); await page.eval(`window.scrollBy(0, -70)`); await page.wait(300); await page.shot('modes.png');
  // Keys
  await page.key('4'); await page.wait(900); await page.eval(`window.scrollTo(0, 120)`); await page.wait(300); await page.shot('keys.png');
  // Race (wait for the run to finish)
  await page.key('5');
  for (let i = 0; i < 40; i++) { await page.wait(1500); if ((await page.eval(`document.querySelector('.race-status').textContent`)).startsWith('Done')) break; }
  await page.eval(`window.scrollTo(0, 0)`); await page.wait(300); await page.shot('race.png');
  await page.key('1'); await page.eval(`window.scrollTo(0, 0)`); await page.wait(400);   // the harness takes one last shot: leave the app on the Squeeze tab
  const errs = page.logs.filter((l) => l.type === 'error' || l.type === 'exception');
  console.log('console errors:', errs.length);
};
