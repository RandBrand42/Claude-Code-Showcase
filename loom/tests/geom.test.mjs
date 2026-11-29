// LOOM - geometry, snapping, Bezier hit-testing, scene hit-testing, SVG export, demo document.   node loom/tests/geom.test.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const G = require('../js/geom.js'), C = require('../js/crdt.js'), S = require('../js/scene.js'), A = require('../js/actions.js'), X = require('../js/export.js'), D = require('../js/demo.js');
let passed = 0, failed = 0;
const t = (name, fn) => { try { fn(); passed++; } catch (e) { failed++; console.log('FAIL', name, '\n   ', e.stack.split('\n').slice(0, 3).join('\n    ')); } };
const near = (a, b, eps = 1e-6, msg) => { if (Math.abs(a - b) > eps) throw new Error((msg || 'not near') + `: got ${a}, expected ${b}`); };
const ok = (v, msg) => { if (!v) throw new Error(msg || 'assertion failed'); };

t('matrices: mul/inv round trip, boxMatrix rotates about the centre', () => {
  const m = G.boxMatrix(10, 20, 100, 50, 30), i = G.inv(m), w = G.apply(m, 33, 7), p = G.apply(i, w.x, w.y);
  near(p.x, 33); near(p.y, 7);
  const c = G.apply(m, 50, 25); near(c.x, 60); near(c.y, 45);
  const b = G.aabb(G.corners(G.boxMatrix(0, 0, 100, 100, 90), 0, 0, 100, 100)); near(b.x, 0, 1e-9); near(b.w, 100, 1e-9);
});
t('bezier: split reproduces the curve; bounds are exact; nearest point', () => {
  const s = { p0: { x: 0, y: 0 }, c1: { x: 0, y: 100 }, c2: { x: 100, y: 100 }, p3: { x: 100, y: 0 } };
  const [l, r] = G.splitCubic(s, 0.3); const a = G.cubic(s.p0, s.c1, s.c2, s.p3, 0.3), b = G.cubic(l.p0, l.c1, l.c2, l.p3, 1), c = G.cubic(r.p0, r.c1, r.c2, r.p3, 0);
  near(a.x, b.x); near(a.y, c.y); near(G.cubic(l.p0, l.c1, l.c2, l.p3, 0.5).x, G.cubic(s.p0, s.c1, s.c2, s.p3, 0.15).x);
  const bb = G.cubicBounds(s); near(bb.y, 0); near(bb.h, 75, 1e-6, 'apex of this curve is at y=75');
  const n = G.nearestOnSegments([s], { x: 50, y: 90 }); near(n.t, 0.5, 1e-3); near(n.pt.y, 75, 1e-3); near(n.d, 15, 1e-3);
  ok(G.nearestOnSegments([s], { x: 50, y: -40 }).d > 39);
});
t('bezier: insertAnchor keeps the shape', () => {
  const an = [{ x: 0, y: 0, ho: [0, 100] }, { x: 100, y: 0, hi: [0, 100] }];
  const out = G.insertAnchor(an, false, 0, 0.5); ok(out.length === 3);
  const before = G.flatten(G.segments(an, false), 0.1), after = G.flatten(G.segments(out, false), 0.1);
  for (const p of before) near(G.distToPolyline(after, p), 0, 0.5, 'point stays on the new curve');
});
t('polygon hit-testing and distance to polyline', () => {
  const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  ok(G.inPolygon(sq, { x: 5, y: 5 })); ok(!G.inPolygon(sq, { x: 15, y: 5 })); near(G.distToPolyline(sq, { x: 13, y: 5 }, true), 3);
});
t('snapMove: edges, centres, tolerance and guide lines', () => {
  const targets = [{ x: 100, y: 100, w: 50, h: 50 }];
  let r = G.snapMove({ x: 97, y: 300, w: 20, h: 20 }, targets, 6); near(r.dx, 3); near(r.dy, 0);
  ok(r.guides.some((g) => g.type === 'line' && g.axis === 'x' && Math.abs(g.v - 100) < 1e-9), 'a vertical guide at x=100');
  r = G.snapMove({ x: 110, y: 300, w: 20, h: 20 }, targets, 6); near(r.dx, 5, 1e-9, 'centre of box (120) snaps to the target centre (125)');
  r = G.snapMove({ x: 60, y: 300, w: 20, h: 20 }, targets, 6); near(r.dx, 0); near(r.dy, 0); ok(r.guides.length === 0, 'out of range: no snap, no guides');
  r = G.snapMove({ x: 20, y: 98, w: 20, h: 20 }, targets, 6); near(r.dy, 2, 1e-9, 'top edge to top edge');
});
t('snapMove: equal spacing', () => {
  const targets = [{ x: 0, y: 0, w: 40, h: 40 }, { x: 60, y: 0, w: 40, h: 40 }];   // gap 20
  const r = G.snapMove({ x: 121, y: 2, w: 40, h: 40 }, targets, 6);               // would be at 100+20 = 120 for an equal gap
  near(r.dx, -1); const g = r.guides.find((q) => q.type === 'gap'); ok(g && g.gaps.length === 2, 'two gap markers'); near(g.gaps[0].to - g.gaps[0].from, 20); near(g.gaps[1].to - g.gaps[1].from, 20);
  const mid = G.snapMove({ x: 42, y: 0, w: 10, h: 40 }, [{ x: 0, y: 0, w: 20, h: 40 }, { x: 80, y: 0, w: 20, h: 40 }], 6);   // gaps (80-20-10)/2 = 25 -> x = 45? no: 20+25 = 45
  near(mid.box.x, 45, 1e-9, 'centred between the neighbours');
});
t('snapResize snaps only the edges being dragged', () => {
  const r = G.snapResize({ x: 0, y: 0, w: 97, h: 50 }, [{ x: 100, y: 200, w: 10, h: 10 }], 6, { r: true });
  near(r.box.w, 100); near(r.box.x, 0); ok(r.guides.length > 0);
  near(G.snapResize({ x: 0, y: 0, w: 97, h: 50 }, [{ x: 100, y: 200, w: 10, h: 10 }], 6, { b: true }).box.w, 97);
});
t('align and distribute', () => {
  const b = [{ x: 0, y: 0, w: 10, h: 10 }, { x: 30, y: 5, w: 20, h: 20 }, { x: 100, y: 50, w: 10, h: 30 }];
  const left = G.align(b, 'left'); near(left[1].dx, -30); near(left[2].dx, -100);
  near(G.align(b, 'hcenter')[0].dx, 55 - 5); near(G.align(b, 'bottom')[0].dy, 80 - 10);
  const d = G.distribute(b, 'h'); near(d[0].dx, 0); near(d[2].dx, 0);
  near(30 + d[1].dx - 10, 100 - (30 + d[1].dx + 20), 1e-9, 'equal gaps');
});
t('polygon and star generators; gradient axis', () => {
  const pg = G.polygonAnchors(5, 100, 100, 1); ok(pg.length === 5); near(pg[0].x, 50); near(pg[0].y, 0, 1e-9);
  ok(G.polygonAnchors(5, 100, 100, 0.5).length === 10);
  const l = G.gradientLine(100, 100, 90); near(l.x1, 50, 1e-9); near(l.y1, 0, 1e-9); near(l.y2, 100, 1e-9);
});

// ---- scene hit-testing --------------------------------------------------------------------------------------------------------
t('scene: hit-testing rect, rotated rect, ellipse, path stroke, clipping, locked, group target', () => {
  const ids = {}, d = new C.Doc('t'), add = (type, props, parent) => { let id; d.transact((tx) => { id = A.create(tx, S.build(d), type, props, parent || null); }); return id; };
  ids.r = add('rect', { x: 0, y: 0, w: 100, h: 50 });
  ids.rot = add('rect', { x: 200, y: 0, w: 100, h: 20, rot: 90 });
  ids.e = add('ellipse', { x: 400, y: 0, w: 100, h: 100 });
  ids.l = add('path', { x: 0, y: 200, w: 100, h: 100, vw: 100, vh: 100, closed: false, fill: false, stroke: { t: 'solid', c: '#000', a: 1 }, sw: 4, pts: [{ x: 0, y: 0, hi: null, ho: [0, 100] }, { x: 100, y: 100, hi: [0, -100], ho: null }] });
  ids.fr = add('frame', { x: 0, y: 400, w: 100, h: 100 });
  ids.in = add('rect', { x: 80, y: 80, w: 100, h: 100 }, ids.fr);
  const s = S.build(d);
  ok(s.hit({ x: 50, y: 25 }) === ids.r, 'rect'); ok(s.hit({ x: 150, y: 25 }) === null, 'outside');
  ok(s.hit({ x: 250, y: 50 }) === ids.rot, 'rotated 90deg rect now spans y 0..100 around x 250'); ok(s.hit({ x: 210, y: 10 }) === null, 'its old (unrotated) corner is empty');
  ok(s.hit({ x: 450, y: 50 }) === ids.e && s.hit({ x: 405, y: 5 }) === null, 'ellipse corner is empty');
  ok(s.hit({ x: 50, y: 250 }) === ids.l, 'S-curve passes through the middle'); ok(s.hit({ x: 5, y: 295 }) === null, 'but not its far corner');
  ok(s.hit({ x: 90, y: 490 }) === ids.in, 'child inside the frame'); ok(s.hit({ x: 170, y: 570 }) === null, 'clipped child is not hit outside the frame');
  d.transact((tx) => tx.set(ids.r, 'locked', true)); ok(S.build(d).hit({ x: 50, y: 25 }) === null, 'locked layers are not hit');
  let g; d.transact((tx) => { g = A.group(tx, S.build(d), [ids.e, ids.rot]); }); const s2 = S.build(d);
  ok(s2.target(s2.hit({ x: 450, y: 50 }), false) === g, 'click selects the group'); ok(s2.target(s2.hit({ x: 450, y: 50 }), true) === ids.e, 'ctrl-click selects the member');
});
t('scene: text layout wraps and drives the height', () => {
  const d = new C.Doc('t'); d.transact((tx) => { A.create(tx, S.build(d), 'text', { x: 0, y: 0, w: 100, fs: 10, text: 'aaaa bbbb cccc dddd eeee ffff' }, null); });
  const s = S.build(d), q = s.p(s.roots[0]); ok(q.layout.lines.length >= 2, 'wrapped'); near(q.h, q.layout.lines.length * 12.5);
});

// ---- SVG export ----------------------------------------------------------------------------------------------------------------
t('svg export: well-formed, gradients, clip, filters, escaping', () => {
  const d = new C.Doc('t'), add = (type, props, parent) => { let id; d.transact((tx) => { id = A.create(tx, S.build(d), type, props, parent || null); }); return id; };
  const f = add('frame', { name: 'A & <B>', x: 10, y: 20, w: 200, h: 100, radius: 12, fill: { t: 'lin', angle: 90, stops: [{ o: 0, c: '#000000', a: 1 }, { o: 1, c: '#ffffff', a: 1 }] } });
  add('ellipse', { x: 10, y: 10, w: 50, h: 50, fill: { t: 'rad', stops: [{ o: 0, c: '#ff0000', a: 1 }, { o: 1, c: '#0000ff', a: 0 }] }, shadow: { x: 2, y: 4, b: 8, c: '#000000', a: 0.5 }, opacity: 0.5, blend: 'multiply' }, f);
  add('text', { x: 5, y: 5, w: 100, text: 'Hi <you> & me', fs: 12 }, f);
  add('path', { x: 0, y: 0, w: 10, h: 10, vw: 10, vh: 10, closed: true, pts: [{ x: 0, y: 0, hi: null, ho: [3, 0] }, { x: 10, y: 0, hi: null, ho: null }, { x: 10, y: 10, hi: null, ho: null }], stroke: { t: 'solid', c: '#123456', a: 1 }, dash: '4 2' });
  const s = S.build(d), { svg, width, height } = X.toSVG(s, null);
  ok(svg.startsWith('<svg') && svg.trim().endsWith('</svg>')); ok(width > 100 && height > 50);
  for (const re of [/linearGradient/, /radialGradient/, /clipPath/, /feDropShadow/, /mix-blend-mode:multiply/, /stroke-dasharray="4 2"/, /<path d="M0 0C3 0/]) ok(re.test(svg), 'contains ' + re);
  ok(svg.includes('A &amp; &lt;B&gt;') && svg.includes('Hi &lt;you&gt; &amp; me'), 'escaped');
  const stack = [];
  for (const [, close, name, , self] of svg.matchAll(/<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g)) { if (self) continue; if (close) ok(stack.pop() === name, 'balanced </' + name + '>'); else stack.push(name); }
  ok(stack.length === 0, 'all tags closed');
  const one = X.toSVG(s, [s.roots[1]]); ok(one.svg.includes('<path') && !one.svg.includes('<ellipse'), 'exporting a selection only includes it');
});
t('demo document: valid, deterministic, renders to SVG with every object type', () => {
  const a = D.ops(), b = D.ops(); ok(JSON.stringify(a) === JSON.stringify(b), 'identical on every call (so two tabs agree)');
  const d = new C.Doc('x'); d.applyAll(a); const s = S.build(d);
  ok(s.paint.length > 50, 'objects: ' + s.paint.length); const types = new Set(s.paint.map((i) => s.p(i).type)); for (const k of ['frame', 'rect', 'ellipse', 'text', 'path', 'star', 'group', 'polygon']) ok(types.has(k), 'has ' + k);
  const out = X.toSVG(s, null); ok(out.svg.length > 8000 && out.width > 800);
  const d2 = new C.Doc('y'); d2.applyAll(a); d2.applyAll(a); ok(d2.canonical() === d.canonical(), 'seeding twice is a no-op');
});
console.log(`\ngeom: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
