// Browser scenario for the 390x844 phone layout:
//   node tools/browse.mjs aether/index.html --mobile --wait=1500 --script=aether/tests/browser-mobile.mjs --out=_scratch/aether-mobile.png
// The controls start in a bottom drawer (closed); checks there is no horizontal overflow, the drawer opens, orbit by finger
// drag works and the canvas keeps filling the viewport.
export default async (page) => {
  let pass = 0, fail = 0;
  const ok = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + ' ' + (cond ? '' : info)); if (cond) pass++; else fail++; };
  const J = async (js) => JSON.parse(await page.eval(`JSON.stringify(${js})`));
  await page.eval(`Aether.setScale(0.5)`);
  await page.eval(`Aether.renderSamples(24).then(() => 1)`);
  ok('controls start closed on a phone', await page.eval(`document.body.classList.contains('panel-closed')`));
  ok('no horizontal page overflow', await page.eval(`document.documentElement.scrollWidth <= window.innerWidth`));
  const r = await J(`(() => { const b = document.getElementById('gl').getBoundingClientRect(); return { w: b.width, h: b.height }; })()`);
  ok('canvas fills the 390px viewport', Math.abs(r.w - 390) < 1 && r.h > 800, JSON.stringify(r));
  await page.shot('m1-closed.png');
  const y0 = (await J('Aether.state()')).camera.yaw;
  await page.drag(60, 90, 230, 110); await page.wait(300);
  ok('finger drag orbits', Math.abs((await J('Aether.state()')).camera.yaw - y0) > 0.3);
  await page.click('#btnPanel'); await page.wait(600);
  ok('the drawer opens', !(await page.eval(`document.body.classList.contains('panel-closed')`)));
  const pb = await J(`(() => { const b = document.getElementById('panel').getBoundingClientRect(); return { top: b.top, w: b.width, left: b.left }; })()`);
  ok('drawer spans the full width and sits in the lower half', pb.w >= 389 && pb.left === 0 && pb.top > 300, JSON.stringify(pb));
  await page.shot('m2-drawer.png');
  await page.eval(`document.getElementById('panel').scrollTop = 520`); await page.wait(300);
  await page.shot('m3-drawer-scrolled.png');
  ok('still no horizontal overflow with the drawer open', await page.eval(`document.documentElement.scrollWidth <= window.innerWidth`));
  // two-finger pinch + pan with synthetic touch pointer events (the emulated-touch harness only sends mouse events)
  await page.click('#btnPanel'); await page.wait(500);                 // close the drawer again
  const d0 = (await J('Aether.state()')).camera.dist, t0 = JSON.stringify((await J('Aether.state()')).camera.target);
  await page.eval(`(() => {
    const gl = document.getElementById('gl'), fire = (type, id, x, y) => gl.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, button: 0, buttons: 1, bubbles: true, isPrimary: id === 1 }));
    fire('pointerdown', 1, 150, 400); fire('pointerdown', 2, 240, 400);
    for (let i = 1; i <= 8; i++) { fire('pointermove', 1, 150 - i * 8, 400 + i * 6); fire('pointermove', 2, 240 + i * 8, 400 + i * 6); }   // spread apart and drift down
    fire('pointerup', 1, 90, 450); fire('pointerup', 2, 300, 450);
  })()`);
  await page.wait(300);
  const d1 = (await J('Aether.state()')).camera.dist, t1 = JSON.stringify((await J('Aether.state()')).camera.target);
  ok('two-finger pinch zooms in (' + d0.toFixed(2) + ' -> ' + d1.toFixed(2) + ')', d1 < d0 - 0.5);
  ok('two-finger drag pans', t1 !== t0);
  console.log(`browser-mobile: ${pass} passed, ${fail} failed`);
  if (fail) throw new Error(fail + ' mobile check(s) failed');
};
