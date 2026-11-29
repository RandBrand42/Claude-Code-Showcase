/* LOOM - demo.js : the first-load document (a festival poster and a habit-tracker screen). Pure.
 * The seed is a fixed list of operations from the pseudo replica "seed" with fixed ids and clocks. Two tabs that both open on an
 * empty database therefore create *identical* operations, which merge to nothing - no duplicated poster. */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('./geom.js') : root.Loom.geom, isNode ? require('./crdt.js') : root.Loom.crdt);
  if (isNode) module.exports = api; else { root.Loom = root.Loom || {}; root.Loom.demo = api; }
})(typeof window !== 'undefined' ? window : globalThis, function (G, C) {
  'use strict';
  const lin = (angle, stops) => ({ t: 'lin', angle, stops: stops.map(([o, c, a]) => ({ o, c, a: a === undefined ? 1 : a })) });
  const rad = (stops) => ({ t: 'rad', stops: stops.map(([o, c, a]) => ({ o, c, a: a === undefined ? 1 : a })) });
  const solid = (c, a) => ({ t: 'solid', c, a: a === undefined ? 1 : a });

  /** anchors of a circular arc (<= 90 degrees per segment) */
  function arc(cx, cy, r, a0, a1) {
    const n = Math.ceil(Math.abs(a1 - a0) / 90), out = [], d = (a1 - a0) / n, k = (4 / 3) * Math.tan((d * G.RAD) / 4) * r;
    for (let i = 0; i <= n; i++) {
      const a = (a0 + d * i) * G.RAD, c = Math.cos(a), s = Math.sin(a);
      out.push({ x: cx + c * r, y: cy + s * r, hi: i ? [s * k, -c * k] : null, ho: i < n ? [-s * k, c * k] : null });
    }
    return out;
  }
  /** a path object's props from anchors in some coordinate space: box = bounds, points normalised into the box */
  function pathProps(anchors, closed) {
    const b = G.pathBounds(anchors, closed);
    return { x: b.x, y: b.y, w: b.w, h: b.h, vw: b.w, vh: b.h, closed, pts: anchors.map((a) => ({ x: a.x - b.x, y: a.y - b.y, hi: a.hi || null, ho: a.ho || null, m: a.hi || a.ho ? 'mirror' : 'free' })) };
  }

  function ops() {
    const doc = new C.Doc('seed'), posn = new Map(); let seq = 0;
    doc.transact((tx) => {
      const add = (type, props, parent) => {
        const id = 'd' + (++seq), prev = posn.get(parent || '') || '', pos = C.between(prev, null); posn.set(parent || '', pos);
        tx.create(id, { type, parent: parent || null, pos, ...props }); return id;
      };
      const text = (s, x, y, w, fs, fw, color, parent, extra) => add('text', { text: s, x, y, w, fs, fw, fill: solid(color), name: s.split('\n')[0].slice(0, 24), ...extra }, parent);

      // ---- poster ---------------------------------------------------------------------------------------------------------
      const poster = add('frame', { name: 'Poster - Aurora Festival', x: 0, y: 0, w: 520, h: 700, fill: lin(90, [[0, '#120d3a'], [0.5, '#4b2a8a'], [1, '#f2766b']]), shadow: { x: 0, y: 24, b: 56, c: '#0b0630', a: 0.38 } });
      add('ellipse', { name: 'Sun glow', x: 60, y: 110, w: 400, h: 400, fill: rad([[0, '#ffe7a8', 0.55], [0.55, '#ff9d73', 0.18], [1, '#ff6f91', 0]]) }, poster);
      add('ellipse', { name: 'Sun', x: 120, y: 170, w: 280, h: 280, fill: rad([[0, '#fff6cf'], [0.62, '#ffbf70'], [1, '#ff7f6b']]), shadow: { x: 0, y: 0, b: 60, c: '#ffb56b', a: 0.55 } }, poster);
      [[52, 64, 14], [420, 90, 20], [88, 250, 10], [455, 300, 12], [250, 70, 9], [372, 190, 8], [36, 380, 12]].forEach(([x, y, s], i) => add('star', { name: 'Spark ' + (i + 1), x, y, w: s * 2, h: s * 2, sides: 4, inner: 0.32, fill: solid('#fff6e0'), opacity: 0.55 + (i % 3) * 0.2 }, poster));
      const ridge = (name, y0, color, a, amp) => add('path', { name, ...pathProps([
        { x: 0, y: y0, ho: [70, -amp] }, { x: 150, y: y0 - amp * 1.1, hi: [-60, 4], ho: [60, -4] }, { x: 300, y: y0 + amp * 0.5, hi: [-70, -amp * 0.6], ho: [70, amp * 0.6] },
        { x: 430, y: y0 - amp * 0.8, hi: [-50, 8], ho: [50, -8] }, { x: 520, y: y0 - amp * 0.2, hi: [-40, -10] }, { x: 520, y: 700 }, { x: 0, y: 700 }], true), fill: lin(90, [[0, color], [1, '#0a0624']]), opacity: a }, poster);
      ridge('Ridge - far', 470, '#6a3a9c', 0.8, 46); ridge('Ridge - mid', 540, '#3b2278', 0.92, 38); ridge('Ridge - near', 610, '#1c1052', 1, 30);
      text('AURORA', 36, 392, 450, 96, 800, '#ffffff', poster, { name: 'Title' });
      text('FESTIVAL 2027', 40, 330, 400, 22, 600, '#ffd9a8', poster, { name: 'Overline' });
      text('Three nights of light, sound and slow tides on Reykjavik harbour.', 40, 498, 330, 17, 400, '#e8defa', poster, { name: 'Tagline', lh: 1.4 });
      add('rect', { name: 'Date pill', x: 40, y: 592, w: 196, h: 44, radius: 22, fill: solid('#ffffff') }, poster);
      text('14 - 16 JUN', 40, 604, 196, 18, 700, '#2a1457', poster, { name: 'Date', ta: 'center' });
      add('rect', { name: 'Tickets pill', x: 250, y: 592, w: 140, h: 44, radius: 22, fill: false, stroke: solid('#ffffff', 0.8), sw: 1.5 }, poster);
      text('Tickets', 250, 604, 140, 17, 600, '#ffffff', poster, { name: 'Tickets', ta: 'center' });

      // ---- app screen -----------------------------------------------------------------------------------------------------
      const app = add('frame', { name: 'App - Tidepool', x: 600, y: 40, w: 300, h: 620, radius: 38, fill: solid('#f4f6fb'), stroke: solid('#d9deea'), sw: 1, shadow: { x: 0, y: 22, b: 48, c: '#1b2440', a: 0.22 } });
      text('Good morning', 24, 46, 200, 14, 500, '#6b7488', app, { name: 'Greeting' });
      text('Mara', 24, 62, 200, 30, 800, '#16203a', app, { name: 'Name' });
      text('3 of 5 habits done today', 24, 98, 210, 13, 400, '#6b7488', app, { name: 'Subgreeting' });
      add('ellipse', { name: 'Avatar', x: 232, y: 48, w: 44, h: 44, fill: lin(45, [[0, '#ff9a8b'], [1, '#ff6a88']]) }, app);
      const card = add('group', { name: 'Progress card' }, app);
      add('rect', { name: 'Card', x: 20, y: 124, w: 260, h: 158, radius: 26, fill: lin(60, [[0, '#46e0b8'], [1, '#14937f']]), shadow: { x: 0, y: 14, b: 28, c: '#14937f', a: 0.4 } }, card);
      text('Today', 42, 146, 120, 14, 600, '#d6fff3', card, { name: 'Today' });
      text('72%', 40, 174, 130, 56, 800, '#ffffff', card, { name: 'Percent' });
      text('+9% vs. last week', 42, 240, 130, 12, 500, '#d6fff3', card, { name: 'Delta' });
      add('ellipse', { name: 'Ring track', x: 170, y: 148, w: 90, h: 90, fill: false, stroke: solid('#ffffff', 0.28), sw: 10 }, card);
      add('path', { name: 'Ring progress', ...pathProps(arc(215, 193, 45, -90, 169), false), fill: false, stroke: solid('#ffffff'), sw: 10, cap: 'round' }, card);
      [['Morning stretch', '7:30 - 10 min', '#ffb454'], ['Read 20 pages', 'Streak: 12 days', '#7c9cff'], ['Water, 6 glasses', '4 of 6 logged', '#4ed1ff']].forEach(([t, s, c], i) => {
        const y = 304 + i * 78, row = add('group', { name: 'Habit - ' + t }, app);
        add('rect', { name: 'Row', x: 20, y, w: 260, h: 66, radius: 20, fill: solid('#ffffff'), shadow: { x: 0, y: 6, b: 18, c: '#1b2440', a: 0.08 } }, row);
        add('ellipse', { name: 'Icon', x: 34, y: y + 13, w: 40, h: 40, fill: solid(c, 0.22) }, row);
        add(i === 1 ? 'star' : i === 2 ? 'polygon' : 'ellipse', { name: 'Glyph', x: 45, y: y + 24, w: 18, h: 18, sides: i === 2 ? 3 : 5, inner: 0.45, fill: solid(c) }, row);
        text(t, 86, y + 14, 150, 16, 600, '#16203a', row, { name: 'Habit title' });
        text(s, 86, y + 36, 150, 12, 400, '#6b7488', row, { name: 'Habit meta' });
        add('ellipse', { name: 'Check', x: 244, y: y + 22, w: 22, h: 22, fill: i === 0 ? solid('#2bbf99') : false, stroke: i === 0 ? false : solid('#c7cddb'), sw: 2 }, row);
      });
      add('rect', { name: 'Tab bar', x: 18, y: 548, w: 264, h: 54, radius: 27, fill: solid('#16203a'), shadow: { x: 0, y: 10, b: 22, c: '#16203a', a: 0.3 } }, app);
      [0, 1, 2].forEach((i) => add(i === 0 ? 'star' : 'ellipse', { name: 'Tab ' + (i + 1), x: 56 + i * 80, y: 565, w: 20, h: 20, sides: 6, inner: 0.55, fill: solid(i === 0 ? '#46e0b8' : '#7b86a3') }, app));

      // ---- loose notes ----------------------------------------------------------------------------------------------------
      const note = add('group', { name: 'Welcome note' });
      add('rect', { name: 'Note card', x: 600, y: 700, w: 300, h: 150, radius: 14, fill: solid('#fff3b0'), shadow: { x: 0, y: 10, b: 24, c: '#5b4a00', a: 0.22 }, rot: -2 }, note);
      text('Two tabs, one document', 622, 722, 256, 17, 700, '#3b3000', note, { name: 'Note title', rot: -2 });
      text('Open Loom in a second tab or window. Drag anything: your cursor and every edit show up there live. Go offline, change things on both sides, reconnect and they merge.', 622, 752, 256, 13, 400, '#5b4a00', note, { name: 'Note body', lh: 1.45, rot: -2 });
      add('path', { name: 'Squiggle', ...pathProps([{ x: 540, y: 690, ho: [30, -40] }, { x: 590, y: 640, hi: [-20, -10], ho: [20, 10] }, { x: 560, y: 600, hi: [20, 10], ho: [-10, -30] }, { x: 590, y: 570, hi: [-10, 20] }], false), fill: false, stroke: solid('#12b886'), sw: 3, cap: 'round', dash: '2 8' });
      add('star', { name: 'Burst', x: 520, y: 690, w: 44, h: 44, sides: 8, inner: 0.55, fill: solid('#ff4d94'), rot: 12 });
    });
    return doc.allOps();
  }
  return { ops, arc, pathProps };
});
