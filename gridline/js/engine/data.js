/* GRIDLINE - data.js : the invented demo workbook. Every project, vendor, person and number is generated from a seeded PRNG (mulberry32) so the
 * same book appears on every load. NOT real company data. Pure; runs in the page and under node.
 *
 *   build(wb)                -> Portfolio, Summary, Vendors, Schedule sheets (about 40 rows each, with formulas, formats, conditional formats)
 *   buildStress(wb, n)       -> "Stress": n generated transactions (default 100,000) with a formula column and a block of whole-column summaries
 */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('./fmt.js') : root.Gridline.fmt);
  if (isNode) module.exports = api; else { root.Gridline = root.Gridline || {}; root.Gridline.data = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (fmt) {
  'use strict';
  const NF = fmt.NF;
  const D = (y, m, d) => fmt.ymdToSerial(y, m, d);
  const TODAY = D(2026, 11, 29);

  function rng(seed) { let a = seed >>> 0; const f = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; return f; }
  const pick = (r, a) => a[Math.floor(r() * a.length)];
  const range = (r, lo, hi) => lo + r() * (hi - lo);
  const weighted = (r, items, w) => { let x = r() * w.reduce((a, b) => a + b, 0); for (let i = 0; i < items.length; i++) { x -= w[i]; if (x < 0) return items[i]; } return items[items.length - 1]; };

  const DIVISIONS = ['Grid', 'Water', 'Transit', 'Facilities', 'Digital', 'Fleet'];
  const PLACES = ['Harbour Point', 'Northgate', 'Millbrook', 'Eastfield', 'Cedar Ridge', 'Riverbend', 'Westgate', 'Stonebridge', 'Lakeshore', 'Foxhollow', 'Ashford', 'Brookside', 'Highmoor', 'Kingsway', 'Linden Park', 'Marsh Lane', 'Oldtown', 'Pennant Hill', 'Quayside', 'Rosemont'];
  const WORKS = { Grid: ['Substation Upgrade', 'Feeder Rebuild', 'Smart Meter Rollout'], Water: ['Pump Station Refit', 'Main Replacement', 'Treatment Expansion'], Transit: ['Depot Modernisation', 'Signal Renewal', 'Station Accessibility'], Facilities: ['Campus Retrofit', 'HVAC Replacement', 'Roof & Envelope'], Digital: ['Data Platform', 'Field Mobility App', 'Network Refresh'], Fleet: ['EV Charging Hub', 'Fleet Electrification', 'Yard Automation'] };
  const OWNERS = ['M. Okafor', 'L. Brandt', 'S. Iyer', 'T. Marchetti', 'A. Lindqvist', 'R. Delacroix', 'J. Nakamura', 'P. Adeyemi', 'C. Holloway', 'N. Varga', 'E. Santoro', 'D. Whitlock', 'K. Mbeki', 'H. Petrov'];
  const PHASES = ['Initiate', 'Plan', 'Build', 'Test', 'Close'];
  const PHASE_PCT = { Initiate: [0, 0.08], Plan: [0.05, 0.25], Build: [0.25, 0.85], Test: [0.8, 0.97], Close: [0.95, 1] };
  const VENDOR_NAMES = ['Brightwell', 'Kestrel', 'Halcyon', 'Ironbark', 'Larkspur', 'Northfold', 'Oakhaven', 'Pinecrest', 'Quillon', 'Redwater', 'Stonegate', 'Tidewater', 'Umber', 'Verdant', 'Westmark', 'Yarrow', 'Zephyr', 'Alder', 'Birchfield', 'Cobalt', 'Driftwood', 'Ember', 'Fairhaven', 'Granite', 'Harrow', 'Indigo', 'Juniper', 'Kingsley', 'Lumen', 'Marlow', 'Nimbus', 'Orchard', 'Plover', 'Quarry', 'Rowan', 'Sable', 'Thistle', 'Upland', 'Vantage', 'Wrenfield'];
  const CATEGORIES = { Civil: ['Civil', 'Construction'], Electrical: ['Electric', 'Power Systems'], Software: ['Systems', 'Labs'], Logistics: ['Freight', 'Logistics'], Consulting: ['Advisory', 'Partners'], Equipment: ['Equipment', 'Plant Hire'] };
  const REGIONS = ['North', 'South', 'East', 'West', 'Central'];
  const MILESTONES = ['Design freeze', 'Permits issued', 'Procurement award', 'Site mobilisation', 'Foundations complete', 'Main works', 'Commissioning', 'User acceptance', 'Handover', 'Post-install review', 'Safety case sign-off', 'Cutover'];

  /* ---------- styles (colours are semantic tokens the renderer maps per theme) ---------- */
  const S = {
    head: { b: true, bg: 'head', fg: 'ink2', bb: true }, headR: { b: true, bg: 'head', fg: 'ink2', al: 'r', bb: true }, headC: { b: true, bg: 'head', fg: 'ink2', al: 'c', bb: true },
    usd: { nf: NF.usd }, pct1: { nf: '0.0%;[Red]-0.0%' }, pct: { nf: NF.pct }, date: { nf: NF.date }, int: { nf: NF.int }, one: { nf: '0.0' }, c: { al: 'c' },
    total: { b: true, bt: true }, totalUsd: { b: true, bt: true, nf: NF.usd }, totalPct: { b: true, bt: true, nf: '0.0%;[Red]-0.0%' },
    input: { fg: 'info', nf: NF.usd }, inputPct: { fg: 'info', nf: NF.pct1 }, title: { b: true, fg: 'accent' }, note: { i: true, fg: 'muted' },
  };
  const merge = (...x) => Object.assign({}, ...x);

  /** helper that collects edits for one sheet, then applies them in a single batch */
  function sheetWriter(wb, sh) {
    const ch = [];
    const w = {
      sh,
      put(r, c, raw, style) { const o = { sid: sh.sid, r, c, raw }; if (style) o.style = style; ch.push(o); },
      style(r, c, style) { ch.push({ sid: sh.sid, r, c, style }); },
      col(c, style, width) { sh.colStyle[c] = style; if (width) sh.colW[c] = width; },
      header(names, widths = []) { names.forEach((n, c) => { w.put(0, c, n, S.head); if (widths[c]) sh.colW[c] = widths[c]; }); },
      flush() { wb.apply(ch, { history: false }); ch.length = 0; },
    };
    return w;
  }

  function projectNames(r) {
    const used = new Set(), out = [];
    for (let i = 0; i < 40; i++) {
      const div = DIVISIONS[i % 6]; let name;
      do name = pick(r, PLACES) + ' ' + pick(r, WORKS[div]); while (used.has(name));
      used.add(name); out.push({ name, div });
    }
    return out;
  }

  function buildPortfolio(wb, r) {
    const sh = wb.sheet('Portfolio'), w = sheetWriter(wb, sh), N = 40, last = N + 1;
    sh.meta.freeze = { rows: 1, cols: 2 }; sh.meta.note = 'Forty invented projects across six divisions.';
    const names = projectNames(r), ids = [];
    w.header(['ID', 'Project', 'Division', 'Owner', 'Phase', 'Budget', 'Spent to date', 'Forecast (EAC)', 'Variance', 'Var %', 'Start', 'Finish', '% done', 'Risk', 'Health', 'Spend trend', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'],
      [74, 232, 96, 104, 84, 112, 116, 128, 112, 78, 112, 112, 78, 62, 78, 104, 78, 78, 78, 78, 78, 78]);
    sh.colStyle[5] = S.usd; sh.colStyle[6] = S.usd; sh.colStyle[7] = S.usd; sh.colStyle[8] = S.usd; sh.colStyle[9] = S.pct1; sh.colStyle[10] = S.date; sh.colStyle[11] = S.date; sh.colStyle[12] = S.pct; sh.colStyle[13] = S.int; sh.colStyle[14] = S.c;
    for (let c = 16; c <= 21; c++) sh.colStyle[c] = S.usd;
    for (let i = 0; i < N; i++) {
      const row = i + 1, { name, div } = names[i], id = 'P-' + (1001 + i); ids.push(id);
      const phase = weighted(r, PHASES, [1, 2, 6, 2, 2]), [plo, phi] = PHASE_PCT[phase];
      const budget = Math.round(Math.exp(range(r, Math.log(250000), Math.log(18000000))) / 5000) * 5000;
      const pct = Math.round(range(r, plo, phi) * 100) / 100, risk = Math.round(Math.min(97, Math.max(4, 10 + r() * 55 + (phase === 'Build' ? 12 : 0) + (r() < 0.2 ? 36 : 0))));
      const factor = 1 + (risk - 48) / 360 + range(r, -0.045, 0.06), eac = Math.round(budget * factor / 1000) * 1000;
      const spent = Math.round(budget * pct * range(r, 0.88, 1.18) / 1000) * 1000;
      const dur = Math.floor(range(r, 250, 800)), off = { Initiate: [420, 900], Plan: [220, 700], Build: [70, 520], Test: [25, 160], Close: [-70, 40] }[phase];
      const finish = TODAY + Math.floor(range(r, off[0], off[1])), start = phase === 'Initiate' ? TODAY + Math.floor(range(r, 10, 120)) : Math.min(finish - dur, TODAY - 60);
      const monthly = []; const base = Math.max(8000, spent / Math.max(8, (TODAY - start) / 30)); for (let m = 0; m < 6; m++) monthly.push(Math.round(base * range(r, 0.55, 1.45) * (1 + m * range(r, -0.04, 0.09)) / 100) * 100);
      const R = row + 1;
      w.put(row, 0, id); w.put(row, 1, name); w.put(row, 2, div); w.put(row, 3, pick(r, OWNERS)); w.put(row, 4, phase);
      w.put(row, 5, budget); w.put(row, 6, spent); w.put(row, 7, eac);
      w.put(row, 8, `=F${R}-H${R}`); w.put(row, 9, `=IFERROR(I${R}/F${R},0)`);
      w.put(row, 10, start); w.put(row, 11, finish); w.put(row, 12, pct); w.put(row, 13, risk);
      w.put(row, 14, `=IF(OR(N${R}>=70,J${R}<-0.1),"Red",IF(OR(N${R}>=45,J${R}<-0.03),"Amber","Green"))`);
      w.put(row, 15, `=SPARKLINE(Q${R}:V${R})`); monthly.forEach((x, m) => w.put(row, 16 + m, x));
    }
    const T = last + 2; // totals row (1-based)
    w.put(T - 1, 1, 'Portfolio total', S.total); w.put(T - 1, 0, null, S.total);
    for (const c of [2, 3, 4, 10, 11, 14, 15]) w.put(T - 1, c, null, S.total);
    for (const [c, L] of [[5, 'F'], [6, 'G'], [7, 'H'], [8, 'I']]) w.put(T - 1, c, `=SUM(${L}2:${L}${last})`, S.totalUsd);
    w.put(T - 1, 9, `=IFERROR(I${T}/F${T},0)`, S.totalPct); w.put(T - 1, 12, `=SUMPRODUCT(M2:M${last},F2:F${last})/F${T}`, merge(S.total, { nf: NF.pct }));
    w.put(T - 1, 13, `=ROUND(AVERAGE(N2:N${last}),1)`, merge(S.total, { nf: '0.0' }));
    for (let c = 16; c <= 21; c++) { const L = String.fromCharCode(65 + c); w.put(T - 1, c, `=SUM(${L}2:${L}${last})`, S.totalUsd); }
    w.flush();
    const cf = sh.meta.cf, rg = (c1, c2) => ({ r1: 1, c1, r2: last - 1, c2 });
    cf.push({ type: 'bar', range: rg(5, 5), color: 'info' }, { type: 'bar', range: rg(12, 12), color: 'good' }, { type: 'scale', range: rg(13, 13), stops: ['good', 'warn', 'bad'] }, { type: 'scale', range: rg(9, 9), stops: ['bad', 'none', 'good'], mid: 0 });
    cf.push({ type: 'rule', range: rg(14, 14), op: '=', value: 'Red', bg: 'bad', fg: 'bad' }, { type: 'rule', range: rg(14, 14), op: '=', value: 'Amber', bg: 'warn', fg: 'warn' }, { type: 'rule', range: rg(14, 14), op: '=', value: 'Green', bg: 'good', fg: 'good' });
    return { ids, N, last };
  }

  function buildVendors(wb, r) {
    const sh = wb.sheet('Vendors'), w = sheetWriter(wb, sh), N = 40, last = N + 1;
    sh.meta.freeze = { rows: 1, cols: 1 };
    w.header(['Vendor', 'Category', 'Region', 'Contract value', 'Paid to date', 'Remaining', 'Rating', 'On-time', 'Risk tier', 'Renewal', 'Days left', 'Status', 'Spend trend', 'Q1', 'Q2', 'Q3', 'Q4'], [200, 104, 84, 120, 116, 116, 66, 76, 86, 112, 82, 104, 104, 92, 92, 92, 92]);
    sh.colStyle[3] = S.usd; sh.colStyle[4] = S.usd; sh.colStyle[5] = S.usd; sh.colStyle[6] = S.one; sh.colStyle[7] = S.pct; sh.colStyle[9] = S.date; sh.colStyle[10] = S.int; for (let c = 13; c <= 16; c++) sh.colStyle[c] = S.usd; sh.colStyle[8] = S.c; sh.colStyle[11] = S.c;
    const cats = Object.keys(CATEGORIES);
    for (let i = 0; i < N; i++) {
      const row = i + 1, R = row + 1, cat = cats[i % 6], nm = VENDOR_NAMES[i] + ' ' + pick(r, CATEGORIES[cat]);
      const contract = Math.round(Math.exp(range(r, Math.log(120000), Math.log(9000000))) / 5000) * 5000, paid = Math.round(contract * range(r, 0.08, 1.0) / 1000) * 1000;
      const rating = Math.round(range(r, 2.3, 4.9) * 10) / 10, ontime = Math.round(Math.min(0.995, 0.62 + (rating - 2.3) * 0.15 + range(r, -0.06, 0.08)) * 100) / 100;
      const renewal = TODAY + Math.floor(range(r, -40, 520)), q = []; const base = paid / 4; for (let k = 0; k < 4; k++) q.push(Math.round(base * range(r, 0.6, 1.4) / 100) * 100);
      w.put(row, 0, nm); w.put(row, 1, cat); w.put(row, 2, pick(r, REGIONS)); w.put(row, 3, contract); w.put(row, 4, paid);
      w.put(row, 5, `=D${R}-E${R}`); w.put(row, 6, rating); w.put(row, 7, ontime);
      w.put(row, 8, `=IF(OR(G${R}<3,H${R}<0.8),"High",IF(OR(G${R}<4,H${R}<0.9),"Medium","Low"))`);
      w.put(row, 9, renewal); w.put(row, 10, `=J${R}-TODAY()`); w.put(row, 11, `=IF(K${R}<0,"Lapsed",IF(K${R}<=90,"Renew soon","Active"))`);
      w.put(row, 12, `=SPARKLINE(N${R}:Q${R},"bar")`); q.forEach((x, k) => w.put(row, 13 + k, x));
    }
    const T = last + 2;
    w.put(T - 1, 0, 'Vendor total', S.total); for (const c of [1, 2, 6, 7, 8, 9, 10, 11, 12]) w.put(T - 1, c, null, S.total);
    for (const [c, L] of [[3, 'D'], [4, 'E'], [5, 'F'], [13, 'N'], [14, 'O'], [15, 'P'], [16, 'Q']]) w.put(T - 1, c, `=SUM(${L}2:${L}${last})`, S.totalUsd);
    w.flush();
    const rg = (c) => ({ r1: 1, c1: c, r2: last - 1, c2: c });
    sh.meta.cf.push({ type: 'bar', range: rg(3), color: 'info' }, { type: 'scale', range: rg(6), stops: ['bad', 'warn', 'good'] }, { type: 'scale', range: rg(7), stops: ['bad', 'warn', 'good'] },
      { type: 'rule', range: rg(8), op: '=', value: 'High', bg: 'bad', fg: 'bad' }, { type: 'rule', range: rg(8), op: '=', value: 'Medium', bg: 'warn', fg: 'warn' }, { type: 'rule', range: rg(8), op: '=', value: 'Low', bg: 'good', fg: 'good' },
      { type: 'rule', range: rg(10), op: '<', value: 0, bg: 'bad', fg: 'bad' }, { type: 'rule', range: rg(10), op: '<=', value: 90, bg: 'warn', fg: 'warn' },
      { type: 'rule', range: rg(11), op: '=', value: 'Lapsed', bg: 'bad', fg: 'bad' }, { type: 'rule', range: rg(11), op: '=', value: 'Renew soon', bg: 'warn', fg: 'warn' });
    return { N, last };
  }

  function buildSchedule(wb, r, ids) {
    const sh = wb.sheet('Schedule'), w = sheetWriter(wb, sh), N = 40, last = N + 1;
    sh.meta.freeze = { rows: 1, cols: 2 };
    w.header(['Task', 'Milestone', 'Project', 'Project name', 'Start', 'End', 'Work days', 'Calendar days', '% done', 'Status', 'Days to finish', 'Owner'], [66, 190, 76, 244, 112, 112, 92, 104, 76, 104, 108, 104]);
    sh.colStyle[4] = S.date; sh.colStyle[5] = S.date; sh.colStyle[6] = S.int; sh.colStyle[7] = S.int; sh.colStyle[8] = S.pct; sh.colStyle[9] = S.c; sh.colStyle[10] = S.int;
    for (let i = 0; i < N; i++) {
      const row = i + 1, R = row + 1, start = TODAY + Math.floor(range(r, -300, 160)), dur = Math.floor(range(r, 9, 190)), end = start + dur;
      const pct = end < TODAY - 5 ? 1 : start > TODAY ? 0 : Math.min(0.95, Math.max(0.05, Math.round(((TODAY - start) / dur) * 20 * range(r, 0.55, 1.1)) / 20));
      w.put(row, 0, 'T-' + String(i + 1).padStart(3, '0')); w.put(row, 1, MILESTONES[i % MILESTONES.length]); w.put(row, 2, pick(r, ids));
      w.put(row, 3, `=XLOOKUP(C${R},Portfolio!$A$2:$A$41,Portfolio!$B$2:$B$41,"Unknown project")`); w.put(row, 4, start); w.put(row, 5, end);
      w.put(row, 6, `=NETWORKDAYS(E${R},F${R})`); w.put(row, 7, `=F${R}-E${R}`); w.put(row, 8, pct);
      w.put(row, 9, `=IF(I${R}>=1,"Complete",IF(F${R}<TODAY(),"Late",IF(E${R}<=TODAY(),"In progress","Not started")))`);
      w.put(row, 10, `=IF(I${R}>=1,0,MAX(0,F${R}-TODAY()))`); w.put(row, 11, pick(r, OWNERS));
    }
    w.flush();
    const rg = (c) => ({ r1: 1, c1: c, r2: last - 1, c2: c });
    sh.meta.cf.push({ type: 'bar', range: rg(6), color: 'accent' }, { type: 'bar', range: rg(8), color: 'good' },
      { type: 'rule', range: rg(9), op: '=', value: 'Late', bg: 'bad', fg: 'bad' }, { type: 'rule', range: rg(9), op: '=', value: 'In progress', bg: 'info', fg: 'info' }, { type: 'rule', range: rg(9), op: '=', value: 'Complete', bg: 'good', fg: 'good' });
    return { N, last };
  }

  function buildSummary(wb) {
    const sh = wb.sheet('Summary'), w = sheetWriter(wb, sh), P = 'Portfolio!';
    sh.meta.freeze = { rows: 0, cols: 0 }; sh.colW[0] = 178; sh.colW[1] = 214; sh.colW[2] = 142; sh.colW[3] = 118; sh.colW[4] = 108; sh.colW[5] = 232; sh.colW[6] = 132; sh.colW[7] = 132; sh.colW[8] = 28; sh.colW[9] = 190; sh.colW[10] = 176;
    w.put(0, 0, 'Portfolio summary', merge(S.title, {})); w.put(1, 0, 'Every figure here is a live formula over the Portfolio and Vendors sheets (cross-sheet references). Invented data.', S.note);
    w.put(3, 0, 'Key figures', S.head); w.put(3, 1, 'Value', S.headR); w.put(3, 2, 'Basis', S.head);
    const kf = [
      ['Total budget', `=SUM(${P}F2:F41)`, NF.usd, 'Approved budgets'], ['Forecast at completion', `=SUM(${P}H2:H41)`, NF.usd, 'Sum of EACs'], ['Variance to budget', '=B5-B6', NF.usd, 'Budget minus forecast'],
      ['Variance %', '=IFERROR(B7/B5,0)', '0.0%;[Red]-0.0%', 'Of total budget'], ['Spent to date', `=SUM(${P}G2:G41)`, NF.usd, 'Actuals booked'], ['Burn vs budget', '=B9/B5', NF.pct, 'Spent / budget'],
      ['Projects', `=COUNTA(${P}A2:A41)`, NF.int, 'In the portfolio'], ['Red / Amber / Green', `=COUNTIF(${P}O2:O41,"Red")&" / "&COUNTIF(${P}O2:O41,"Amber")&" / "&COUNTIF(${P}O2:O41,"Green")`, null, 'Health flags'],
      ['Average risk score', `=AVERAGE(${P}N2:N41)`, '0.0', '1 low, 100 high'], ['High-risk projects', `=COUNTIF(${P}N2:N41,">=70")`, NF.int, 'Risk 70 or more'],
      ['Largest project', `=INDEX(${P}B2:B41,MATCH(MAX(${P}F2:F41),${P}F2:F41,0))`, null, 'By budget'], ['Next finish', `=TEXT(MIN(IF(${P}L2:L41>TODAY(),${P}L2:L41)),"mmm d, yyyy")`, null, 'Array IF inside MIN'],
      ['Vendor contracts', '=SUM(Vendors!D2:D41)', NF.usd, 'Total contract value'], ['Renewals due in 90 days', '=COUNTIFS(Vendors!K2:K41,">=0",Vendors!K2:K41,"<=90")', NF.int, 'Uses the TODAY clock'],
    ];
    kf.forEach(([label, f, nf, note], i) => { w.put(4 + i, 0, label); w.put(4 + i, 1, f, merge({ al: 'r', b: true }, nf ? { nf } : {})); w.put(4 + i, 2, note, S.note); });
    // division table
    w.put(19, 0, 'By division', S.head); ['Projects', 'Budget', 'Forecast', 'Variance', 'Avg risk', 'Share of budget'].forEach((h, i) => w.put(19, 1 + i, h, S.headR));
    DIVISIONS.forEach((d, i) => {
      const R = 21 + i;
      w.put(19 + 1 + i, 0, d); w.put(19 + 1 + i, 1, `=COUNTIF(${P}$C$2:$C$41,$A${R})`, { nf: NF.int }); w.put(19 + 1 + i, 2, `=SUMIF(${P}$C$2:$C$41,$A${R},${P}$F$2:$F$41)`, S.usd);
      w.put(19 + 1 + i, 3, `=SUMIF(${P}$C$2:$C$41,$A${R},${P}$H$2:$H$41)`, S.usd); w.put(19 + 1 + i, 4, `=C${R}-D${R}`, S.usd); w.put(19 + 1 + i, 5, `=AVERAGEIF(${P}$C$2:$C$41,$A${R},${P}$N$2:$N$41)`, { nf: '0.0' }); w.put(19 + 1 + i, 6, `=C${R}/SUM(C$21:C$26)`, { nf: NF.pct1 });
    });
    w.put(26, 0, 'Total', S.total); w.put(26, 1, '=SUM(B21:B26)', merge(S.total, { nf: NF.int })); for (const [c, L] of [[2, 'C'], [3, 'D'], [4, 'E']]) w.put(26, c, `=SUM(${L}21:${L}26)`, S.totalUsd); w.put(26, 5, null, S.total); w.put(26, 6, '=SUM(G21:G26)', merge(S.total, { nf: NF.pct1 }));
    // top five (cols F..I)
    w.put(3, 4, 'Top 5 by budget', S.head); w.put(3, 5, 'Project', S.head); w.put(3, 6, 'Budget', S.headR); w.put(3, 7, 'Forecast', S.headR);
    for (let k = 1; k <= 5; k++) { const R = 4 + k; w.put(3 + k, 4, k, { al: 'c', fg: 'muted' }); w.put(3 + k, 6, `=LARGE(${P}$F$2:$F$41,E${R})`, S.usd); w.put(3 + k, 5, `=XLOOKUP(G${R},${P}$F$2:$F$41,${P}$B$2:$B$41,"-")`); w.put(3 + k, 7, `=XLOOKUP(G${R},${P}$F$2:$F$41,${P}$H$2:$H$41,0)`, S.usd); }
    // capital case (cols J..K): inputs in the input colour, outputs are NPV / IRR / PMT formulas
    w.put(3, 9, 'Capital case', S.head); w.put(3, 10, 'Depot Modernisation (illustrative)', S.headR);
    const inp = [['Discount rate', 0.08, S.inputPct], ['Financing rate', 0.065, S.inputPct], ['Loan term (years)', 20, merge(S.input, { nf: NF.int })], ['Year 0 investment', -4200000, S.input], ['Year 1 saving', 650000, S.input], ['Year 2 saving', 900000, S.input], ['Year 3 saving', 1100000, S.input], ['Year 4 saving', 1250000, S.input], ['Year 5 saving', 1300000, S.input], ['Year 6 saving', 1300000, S.input]];
    inp.forEach(([l, v, st], i) => { w.put(4 + i, 9, l); w.put(4 + i, 10, v, st); });
    w.put(14, 9, 'NPV', { b: true }); w.put(14, 10, '=K8+NPV(K5,K9:K14)', { b: true, nf: NF.usd }); w.put(15, 9, 'IRR', { b: true }); w.put(15, 10, '=IRR(K8:K14)', { b: true, nf: NF.pct1 });
    w.put(16, 9, 'Annual loan payment', { b: true }); w.put(16, 10, '=PMT(K6,K7,K8)', { b: true, nf: NF.usd }); w.put(17, 9, 'Verdict', { b: true }); w.put(17, 10, '=IF(K16>K5,"IRR clears hurdle","Below hurdle")', { b: true, al: 'r' });
    w.flush();
    sh.meta.cf.push({ type: 'bar', range: { r1: 20, c1: 6, r2: 25, c2: 6 }, color: 'accent' }, { type: 'scale', range: { r1: 20, c1: 5, r2: 25, c2: 5 }, stops: ['good', 'warn', 'bad'] });
  }

  function build(wb, seed = 2026) {
    wb.addSheet('Portfolio', { rows: 1000, cols: 26 }); wb.addSheet('Summary', { rows: 200, cols: 12 }); wb.addSheet('Vendors', { rows: 1000, cols: 26 }); wb.addSheet('Schedule', { rows: 1000, cols: 26 });   // all exist before any cross-sheet formula is bound
    const r = rng(seed), p = buildPortfolio(wb, r); buildSummary(wb); buildVendors(wb, r); buildSchedule(wb, r, p.ids);
    wb.fullRecalc();
    return wb;
  }

  /** the big one: n transactions. Constants are written straight into the column arrays; Amount is a formula per row. */
  function buildStress(wb, n = 100000, seed = 7) {
    const r = rng(seed), sh = wb.addSheet('Stress', { rows: n + 200, cols: 16 }), w = sheetWriter(wb, sh);
    sh.meta.freeze = { rows: 1, cols: 1 }; sh.meta.note = n.toLocaleString('en-US') + ' generated transactions';
    const cats = Object.keys(CATEGORIES), vendors = VENDOR_NAMES.map((v, i) => v + ' ' + CATEGORIES[cats[i % 6]][0]), statuses = ['Posted', 'Posted', 'Posted', 'Posted', 'Pending', 'Disputed'];
    const cols = Array.from({ length: 10 }, () => new Array(n + 1));
    const hdr = ['Txn', 'Date', 'Project', 'Vendor', 'Category', 'Region', 'Qty', 'Unit price', 'Amount', 'Status'];
        const d0 = D(2025, 1, 1), span = D(2026, 11, 28) - d0;
    for (let i = 1; i <= n; i++) {
      const v = Math.floor(r() * 40);
      cols[0][i] = 'TX-' + String(i).padStart(7, '0'); cols[1][i] = d0 + Math.floor(r() * span); cols[2][i] = 'P-' + (1001 + Math.floor(r() * 40)); cols[3][i] = vendors[v]; cols[4][i] = cats[v % 6];
      cols[5][i] = REGIONS[Math.floor(r() * 5)]; cols[6][i] = 1 + Math.floor(r() * r() * 400); cols[7][i] = Math.round(Math.exp(range(r, Math.log(4), Math.log(2600))) * 100) / 100; cols[9][i] = statuses[Math.floor(r() * 6)];
    }
    for (let c = 0; c < 10; c++) if (c !== 8) sh.v[c] = cols[c];
    sh.v[8] = new Array(n + 1); sh.maxRow = n; sh.maxCol = 12;
    sh.colStyle[1] = S.date; sh.colStyle[6] = S.int; sh.colStyle[7] = { nf: NF.num }; sh.colStyle[8] = { nf: NF.usd2 };
    [74, 62, 76, 176, 104, 80, 66, 100, 120, 92].forEach((x, c) => { sh.colW[c] = x; }); sh.colW[0] = 92; sh.colW[1] = 112; sh.colW[10] = 24; sh.colW[11] = 156; sh.colW[12] = 140;
    hdr.forEach((h, c) => w.put(0, c, h, c >= 6 && c <= 8 ? S.headR : S.head));
    for (let i = 1; i <= n; i++) w.put(i, 8, `=G${i + 1}*H${i + 1}`);
    const L = n + 1;
    const summ = [['Total spend', `=SUM(I2:I${L})`, NF.usd], ['Transactions', `=COUNTA(A2:A${L})`, NF.int], ['Average ticket', `=AVERAGE(I2:I${L})`, NF.usd2], ['Largest ticket', `=MAX(I2:I${L})`, NF.usd2],
      ['Disputed value', `=SUMIF(J2:J${L},"Disputed",I2:I${L})`, NF.usd], ['Pending count', `=COUNTIF(J2:J${L},"Pending")`, NF.int], ['Civil spend', `=SUMIFS(I2:I${L},E2:E${L},"Civil",J2:J${L},"Posted")`, NF.usd], ['Share disputed', '=M6/M2', NF.pct1]];
    w.put(0, 11, 'Whole-column summary', S.head); w.put(0, 12, null, S.head);
    summ.forEach(([l, f, nf], i) => { w.put(1 + i, 11, l); w.put(1 + i, 12, f, { nf, b: true }); });
    w.put(10, 11, 'Edit any Qty or Unit price: Amount and these eight summaries recalculate incrementally.', S.note);
    w.flush();
    sh.meta.cf.push({ type: 'bar', range: { r1: 1, c1: 6, r2: n, c2: 6 }, color: 'info' }, { type: 'rule', range: { r1: 1, c1: 9, r2: n, c2: 9 }, op: '=', value: 'Disputed', bg: 'bad', fg: 'bad' });
    return sh;
  }

  return { build, buildStress, TODAY, S, DIVISIONS, rng };
});
