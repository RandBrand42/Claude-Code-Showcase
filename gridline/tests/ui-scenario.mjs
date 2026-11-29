// Gridline: scripted browser scenario (real mouse and key events through the DevTools protocol).
//   node tools/browse.mjs gridline/index.html --out=_scratch/gridline-ui.png --light --wait=1200 --script=gridline/tests/ui-scenario.mjs
// Prints PASS/FAIL per interaction and fails the run (non-zero exit) if any check failed; browse.mjs also fails on any console error.
// (Not picked up by `npm test`: the file name does not end in .test.mjs. The pure-engine tests next to it are.)
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) pass++; else fail++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' ' + extra)); };

export default async (page) => {
  const ev = (js) => page.eval(js);
  /** viewport centre of a cell, scrolled into view first */
  const xy = async (r, c) => {
    await ev(`Gridline.app.grid.reveal(${r},${c})`); await page.wait(120);
    return ev(`(()=>{const g=Gridline.app.grid; const rc=g.cellRect(${r},${c}); const b=document.getElementById('gridCanvas').getBoundingClientRect(); return {x:b.left+rc.x+rc.w/2, y:b.top+rc.y+rc.h/2}})()`);
  };
  await page.wait(1500);

  // ---- navigation
  check('starts unscrolled', (await ev('Gridline.app.grid.sc.scrollLeft')) === 0);
  let p = await xy(1, 5); await page.clickAt(p.x, p.y); await page.wait(100);
  await page.key('Control+ArrowDown'); await page.wait(100);
  check('Ctrl+Down jumps to the end of the data block (row 41)', (await ev('Gridline.app.sel.ar')) === 40, await ev('Gridline.app.sel.ar'));
  await page.key('ArrowRight'); await page.key('ArrowRight'); await page.key('Shift+ArrowUp'); await page.key('Shift+ArrowUp');
  check('shift-arrows extend the selection', (await ev('JSON.stringify(Gridline.app.selectionRect())')).includes('"r1":38'));

  // ---- formula with mouse pointing, F4
  p = await xy(44, 8); await page.clickAt(p.x, p.y); await page.key('='); await page.type('SUM(');
  let a = await xy(1, 5), b = await xy(4, 5); await page.clickAt(a.x, a.y); await page.wait(100);
  check('click points at a cell', (await ev('Gridline.app.editor.text')) === '=SUM(F2', await ev('Gridline.app.editor.text'));
  await page.drag(a.x, a.y, b.x, b.y, { steps: 8 }); await page.wait(150);
  check('drag points at a range (replacing the previous pointer)', (await ev('Gridline.app.editor.text')) === '=SUM(F2:F5', await ev('Gridline.app.editor.text'));
  await page.key('F4'); check('F4 cycles anchors', (await ev('Gridline.app.editor.text')) === '=SUM($F$2:$F$5', await ev('Gridline.app.editor.text'));
  await page.type(')'); await page.key('Enter'); await page.wait(200);
  check('range sum committed', (await ev('Gridline.app.wb.raw(0,44,8)')) === '=SUM($F$2:$F$5)' && typeof (await ev('Gridline.app.wb.value(0,44,8)')) === 'number', await ev('Gridline.app.wb.raw(0,44,8)'));

  // ---- arrow-key pointing, escape, enter mode, undo/redo
  p = await xy(46, 8); await page.clickAt(p.x, p.y); await page.key('='); await page.key('ArrowUp'); await page.key('ArrowUp'); await page.wait(100);
  check('arrow keys point at cells after "="', (await ev('Gridline.app.editor.text')) === '=I45', await ev('Gridline.app.editor.text'));
  await page.key('Escape'); check('Escape cancels the edit', !(await ev('Gridline.app.isEditing()')) && (await ev('Gridline.app.wb.raw(0,46,8)')) === null);
  p = await xy(48, 8); await page.clickAt(p.x, p.y); await page.key('7'); await page.key('ArrowDown'); await page.wait(100);
  check('enter-mode arrow commits and moves', (await ev('Gridline.app.wb.value(0,48,8)')) === 7 && (await ev('Gridline.app.sel.ar')) === 49);
  await page.key('Control+z'); check('Ctrl+Z undoes', (await ev('Gridline.app.wb.raw(0,48,8)')) === null);
  await page.key('Control+y'); check('Ctrl+Y redoes', (await ev('Gridline.app.wb.value(0,48,8)')) === 7);

  // ---- validation, auto-close, typed formats, delete
  p = await xy(50, 8); await page.clickAt(p.x, p.y); await page.key('='); await page.type('1+*2'); await page.key('Enter'); await page.wait(100);
  check('syntax error keeps the editor open', await ev('Gridline.app.isEditing()')); await page.key('Escape');
  p = await xy(50, 8); await page.clickAt(p.x, p.y); await page.key('='); await page.type('SUM(1,2'); await page.key('Enter'); await page.wait(100);
  check('missing ) is auto-closed', (await ev('Gridline.app.wb.raw(0,50,8)')) === '=SUM(1,2)' && (await ev('Gridline.app.wb.value(0,50,8)')) === 3);
  p = await xy(51, 8); await page.clickAt(p.x, p.y); await page.key('1'); await page.key('2'); await page.type('%'); await page.key('Enter'); await page.wait(100);
  check('typing 12% stores 0.12 with a percent format', Math.abs((await ev('Gridline.app.wb.value(0,51,8)')) - 0.12) < 1e-9 && (await ev('Gridline.app.sheet.style(51,8).nf')) === '0%');
  p = await xy(51, 8); await page.clickAt(p.x, p.y); await page.key('Delete'); check('Delete clears', (await ev('Gridline.app.wb.raw(0,51,8)')) === null);

  // ---- column resize, copy / paste
  const hdr = await ev(`(()=>{const g=Gridline.app.grid; const b=document.getElementById('gridCanvas').getBoundingClientRect(); const c=4; return {x:b.left+g.RHW+g.colX[c+1]-(c<g.Fc?0:g.sc.scrollLeft), y:b.top+14, w0:g.colW(c)}})()`);
  await page.drag(hdr.x, hdr.y, hdr.x + 50, hdr.y, { steps: 6 }); await page.wait(100);
  check('dragging a header edge resizes the column', Math.abs((await ev('Gridline.app.grid.colW(4)')) - (hdr.w0 + 50)) < 3, await ev('Gridline.app.grid.colW(4)'));
  await ev('Gridline.app.select(1,8)'); check('copy produces TSV', typeof (await ev('Gridline.app.copy()')) === 'string');
  await ev('Gridline.app.select(54,8)'); await ev('Gridline.app.paste()');
  check('paste shifts relative references', (await ev('Gridline.app.wb.raw(0,54,8)')) === '=F55-H55', await ev('Gridline.app.wb.raw(0,54,8)'));

  // ---- toolbar: conditional format, sparklines, CSV import, theme, help
  const n0 = await ev('Gridline.app.sheet.meta.cf.length'); await ev('Gridline.app.selectRange(1,6,40,6)');
  await page.click('#tCf'); await page.wait(250); await page.click('[data-cf="bar"]'); await page.wait(200);
  check('conditional format rule added', (await ev('Gridline.app.sheet.meta.cf.length')) === n0 + 1);
  await ev('Gridline.app.selectRange(1,16,5,21)'); await page.click('#tSpark'); await page.wait(200);
  check('sparkline formulas written to the right of the selection', (await ev('Gridline.app.wb.raw(0,1,22)')) === '=SPARKLINE(Q2:V2)' && (await ev('Gridline.app.wb.value(0,5,22).data.length')) === 6);
  await ev(`(()=>{const dt=new DataTransfer(); dt.items.add(new File(['Name,Score\\nAda,91\\nGrace,"8,5"'],'x.csv',{type:'text/csv'})); const i=document.getElementById('fileCsv'); i.files=dt.files; Gridline.app.select(60,0); i.dispatchEvent(new Event('change')); return 1})()`); await page.wait(400);
  check('CSV import writes cells at the selection', (await ev('Gridline.app.wb.value(0,61,1)')) === 91 && (await ev('Gridline.app.wb.value(0,62,1)')) === '8,5');
  const t0 = await ev('document.documentElement.dataset.theme'); await page.click('#btnTheme'); await page.wait(300);
  check('theme toggles', (await ev('document.documentElement.dataset.theme')) !== t0); await page.click('#btnTheme'); await page.wait(200);
  await ev('Gridline.app.select(2,2)'); await page.click('#scroller'); await page.key('?'); await page.wait(300);
  check('? opens the help overlay', !(await ev("document.getElementById('help').hidden"))); await page.key('Escape');
  check('Esc closes help', await ev("document.getElementById('help').hidden"));

  // ---- cross-sheet pointing: start a formula on Summary, switch tabs, drag over Portfolio cells
  await page.click('.tab[data-n="Summary"]'); await page.wait(600);
  p = await xy(30, 1); await page.clickAt(p.x, p.y); await page.key('='); await page.type('SUM(');
  await page.click('.tab[data-n="Portfolio"]'); await page.wait(500);
  check('still editing after switching tabs while pointing', await ev('Gridline.app.isEditing()'));
  a = await xy(1, 5); b = await xy(5, 5); await page.drag(a.x, a.y, b.x, b.y, { steps: 6 }); await page.wait(200);
  check('cross-sheet pointing inserts Sheet!range', (await ev('Gridline.app.editor.text')) === '=SUM(Portfolio!F2:F6', await ev('Gridline.app.editor.text'));
  await page.type(')'); await page.key('Enter'); await page.wait(500);
  check('commit lands on the original sheet', (await ev('Gridline.app.sheet.name')) === 'Summary' && (await ev('Gridline.app.wb.raw(1,30,1)')) === '=SUM(Portfolio!F2:F6)');
  check('and evaluates', (await ev('Gridline.app.wb.value(1,30,1)')) > 1e6);

  // ---- live propagation into the KPI strip, cycle display
  const before = await ev('Gridline.app.wb.value(1,4,1)');
  await ev("Gridline.app.wb.enter(0,1,5,'20000000')"); await page.wait(900);
  check('editing a budget flows into Summary and the KPI strip', (await ev('Gridline.app.wb.value(1,4,1)')) !== before && (await ev("document.querySelector('.kpi b').textContent")).startsWith('$'));
  await ev("Gridline.app.openSheet('Portfolio')"); await page.wait(300);
  p = await xy(44, 12); await page.clickAt(p.x, p.y); await page.key('='); await page.type('M46+1'); await page.key('Enter'); await page.wait(100);
  p = await xy(45, 12); await page.clickAt(p.x, p.y); await page.key('='); await page.type('M45+1'); await page.key('Enter'); await page.wait(200);
  check('a cycle shows #CIRC!', (await ev('Gridline.app.wb.value(0,44,12).code')) === '#CIRC!' && (await ev('Gridline.app.wb.value(0,45,12).code')) === '#CIRC!');

  console.log(`\nscenario: ${pass} passed, ${fail} failed`);
  if (fail) throw new Error(fail + ' UI check(s) failed');
};
