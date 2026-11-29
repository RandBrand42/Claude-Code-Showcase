// Browser scenario: drives the real UI with synthetic mouse / keyboard input and asserts the results.
//   node tools/browse.mjs aether/index.html --wait=1500 --script=aether/tests/browser-interact.mjs --out=_scratch/aether-interact.png
// Covers: click-to-select, material slider, object drag, orbit, wheel zoom, focus pick, keyboard shortcuts + help overlay,
// preset switching, dragging a lamp, PNG export hook. Screenshots land next to --out.
export default async (page) => {
  let pass = 0, fail = 0;
  const ok = (name, cond, info = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + ' ' + (cond ? '' : info)); if (cond) pass++; else fail++; };
  const J = async (js) => JSON.parse(await page.eval(`JSON.stringify(${js})`));
  const setSlider = (label, v) => page.eval(`(() => { const r = [...document.querySelectorAll('#panel .row')].find((x) => x.querySelector('label') && x.querySelector('label').textContent === ${JSON.stringify(label)}); const i = r.querySelector('input'); i.value = ${v}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);

  await page.eval(`Aether.setPreset('garden'); Aether.setScale(0.3)`);
  await page.wait(1200);

  // 1. click selects (the clear glass sphere is object 1)
  let p = await J('Aether.project(1)');
  await page.clickAt(p.x, p.y); await page.wait(300);
  let s = await J('Aether.state()');
  ok('click selects the glass sphere', s.selected === 1, JSON.stringify(s.selected));
  ok('selection panel shows its name', (await page.eval(`document.querySelector('#panel .sel-head .nm').textContent`)) === 'Clear glass');
  await page.shot('i1-selected.png');

  // 2. material slider changes the scene
  await setSlider('IOR', 1.9); await page.wait(200);
  ok('IOR slider writes the material', Math.abs((await J('Aether.app.scene.objects[1].mat.ior')) - 1.9) < 1e-6);
  await setSlider('Roughness', 0.25); await page.wait(100);
  ok('roughness slider writes the material', Math.abs((await J('Aether.app.scene.objects[1].mat.rough')) - 0.25) < 1e-6);

  // 3. drag the object across the floor
  const before = (await J('Aether.state()')).objects[1].pos.slice();
  p = await J('Aether.project(1)');
  await page.drag(p.x, p.y, p.x + 110, p.y + 40); await page.wait(250);
  const after = (await J('Aether.state()')).objects[1].pos;
  ok('dragging moves the object on the ground plane', Math.hypot(after[0] - before[0], after[2] - before[2]) > 0.3 && Math.abs(after[1] - before[1]) < 1e-9, JSON.stringify([before, after]));
  ok('camera did not orbit while dragging an object', Math.abs((await J('Aether.state()')).camera.yaw - (-0.35)) < 1e-9);

  // 4. orbit on empty space, 5. wheel zoom
  const cam0 = (await J('Aether.state()')).camera;
  await page.drag(160, 130, 330, 110); await page.wait(250);
  const cam1 = (await J('Aether.state()')).camera;
  ok('dragging empty space orbits the camera', Math.abs(cam1.yaw - cam0.yaw) > 0.3, cam0.yaw + ' -> ' + cam1.yaw);
  await page.scroll(-500, 500, 400); await page.wait(250);
  const cam2 = (await J('Aether.state()')).camera;
  ok('mouse wheel zooms', cam2.dist < cam1.dist - 0.5, cam1.dist + ' -> ' + cam2.dist);
  await page.drag(700, 600, 640, 560); await page.wait(100); // keep orbiting a little, then the shot below

  // 6. focus pick: F then click a surface
  const f0 = (await J('Aether.state()')).camera.focus;
  await page.key('f'); await page.wait(100);
  ok('F arms focus pick', await page.eval(`document.getElementById('gl').classList.contains('focus-pick')`));
  p = await J('Aether.project(7)'); await page.clickAt(p.x, p.y); await page.wait(300);
  const f1 = (await J('Aether.state()')).camera.focus;
  ok('clicking a surface sets the focus distance', Math.abs(f1 - f0) > 0.05 && f1 > 1, f0 + ' -> ' + f1);

  // 7. keyboard: help overlay, bounces, denoise, preset keys
  await page.key('?'); await page.wait(250);
  ok('? opens the shortcut overlay', !(await page.eval(`document.getElementById('help').hidden`)));
  await page.shot('i2-help.png');
  await page.key('Escape'); await page.wait(150);
  ok('Escape closes it', await page.eval(`document.getElementById('help').hidden`));
  const d0 = (await J('Aether.state()')).depth; await page.key(']'); await page.wait(100);
  ok('] raises the bounce depth', (await J('Aether.state()')).depth === d0 + 1);
  const dn0 = await page.eval('Aether.R.settings.denoise'); await page.key('d'); await page.wait(100);
  ok('D toggles denoise', (await page.eval('Aether.R.settings.denoise')) === !dn0);
  await page.key('d');
  await page.key('3'); await page.wait(800);
  s = await J('Aether.state()');
  ok('key 3 switches to Studio Metal', s.preset === 'studio');

  // 8. move a lamp: the left softbox is object 6 in the studio preset
  p = await J('Aether.project(6)');
  const lamp0 = s.objects[6].pos.slice();
  await page.drag(p.x, p.y, p.x + 70, p.y + 30); await page.wait(250);
  const lamp1 = (await J('Aether.state()')).objects[6].pos;
  ok('the softbox is inside the frame (pickable)', p.x > 0 && p.x < 1100 && p.y > 0 && p.y < 880, JSON.stringify(p));
  ok('a lamp can be dragged', Math.hypot(lamp1[0] - lamp0[0], lamp1[2] - lamp0[2]) > 0.2, JSON.stringify([lamp0, lamp1]));
  ok('selecting a lamp shows light controls', (await page.eval(`[...document.querySelectorAll('#panel .row label')].some((l) => l.textContent === 'Emission')`)));
  await page.shot('i3-studio-lamp.png');

  // 9. render-to-PNG hook (download suppressed)
  await J("Aether.renderSamples(2).then(() => 1)");
  const png = await page.eval(`Aether.exportPNG({ download: false }).then((r) => JSON.stringify(r))`);
  const pr = JSON.parse(png);
  ok('Render PNG produces a non-empty image at the render resolution', pr && pr.bytes > 2000 && pr.width > 100 && pr.spp >= 2, png);

  // 10. state is sane after all of the above
  const corrupt = JSON.parse(await page.eval("Aether.renderSamples(2).then(() => Aether.debugReadback()).then((r) => JSON.stringify(r))"));
  ok('accumulation buffer clean after the interaction run', corrupt.nan === 0 && corrupt.inf === 0 && corrupt.negative === 0, JSON.stringify(corrupt));
  console.log(`browser-interact: ${pass} passed, ${fail} failed`);
  if (fail) throw new Error(fail + ' interaction check(s) failed');
};
