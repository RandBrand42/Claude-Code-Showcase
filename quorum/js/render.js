/* QUORUM - render.js : canvas drawing for the cluster ring, the per-server log strips and the term timeline. Pure drawing + hit tests;
 * all state is passed in. Colours come from CSS custom properties (see palette()), so both themes use the same code. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Qm = root.Qm || {}; root.Qm.Render = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const FONT = '"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,sans-serif', MONO = '"Cascadia Code","Cascadia Mono","JetBrains Mono",Consolas,monospace';

  function palette(el) {
    const cs = getComputedStyle(el), g = (n) => cs.getPropertyValue(n).trim();
    return { bg: g('--bg'), panel: g('--panel'), panel2: g('--panel2'), line: g('--line'), line2: g('--line2'), text: g('--text'), dim: g('--dim'), faint: g('--faint'),
      accent: g('--accent'), vote: g('--c-vote'), ae: g('--c-ae'), snap: g('--c-snap'), client: g('--c-client'), bad: g('--bad'), ok: g('--ok'), follower: g('--role-follower'), dark: g('--mode') === 'dark' };
  }
  const termColor = (t, dark) => (t <= 0 ? (dark ? '#3a3552' : '#c9c3dc') : `hsl(${(t * 57 + 190) % 360} ${dark ? 58 : 62}% ${dark ? 56 : 52}%)`);

  // ---------------------------------------------------------------------------------------------- cluster ring
  function ringLayout(W, H, ids, cap) {
    const n = ids.length, cx = W / 2;
    const R = clamp(Math.min(W, H - 100) * 0.07, 17, 31);
    const T = R + 38, B = R + 34 + (cap ? 50 : 8);                                           // room for the labels above and below the ring, and for the story caption
    const rad = Math.max(34, Math.min(W / 2 - R - 40, (H - T - B) / 2)), cy = (T + H - B) / 2;
    const pos = {};
    ids.forEach((id, k) => { const a = -Math.PI / 2 + (k / n) * TAU; pos[id] = { x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad, a }; });
    return { cx, cy, R, rad, pos };
  }
  const roleName = { follower: 'follower', precandidate: 'pre-vote', candidate: 'candidate', leader: 'leader' };
  const msgColor = (pal, m) => {
    const t = m.body.type;
    if (t === 'RV' || t === 'RVR') return pal.vote;
    if (t === 'PV' || t === 'PVR') return pal.vote;
    if (t === 'IS') return pal.snap;
    if (t === 'CReq' || t === 'CRep') return pal.client;
    return pal.ae;
  };
  function drawArrow(ctx, x, y, ang, s, col) { ctx.save(); ctx.translate(x, y); ctx.rotate(ang); ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(s, 0); ctx.lineTo(-s * 0.7, s * 0.7); ctx.lineTo(-s * 0.7, -s * 0.7); ctx.closePath(); ctx.fill(); ctx.restore(); }

  /** v: { sim, T, pal, ids, sel, hover, cut:{x1,y1,x2,y2}|null, linkHover, pending (client ops), reduced } */
  function drawRing(ctx, W, H, v) {
    const { sim, T, pal } = v, L = ringLayout(W, H, v.ids, v.cap), pos = L.pos, R = L.R;
    ctx.clearRect(0, 0, W, H);
    const g = ctx.createRadialGradient(L.cx, L.cy, 10, L.cx, L.cy, Math.max(W, H) * 0.6);
    g.addColorStop(0, pal.dark ? 'rgba(190,90,255,0.07)' : 'rgba(170,80,230,0.07)'); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.lineWidth = 1; ctx.strokeStyle = pal.line; ctx.setLineDash([2, 6]); ctx.beginPath(); ctx.arc(L.cx, L.cy, L.rad, 0, TAU); ctx.stroke(); ctx.setLineDash([]);

    // ---- links
    const net = sim.net, ids = v.ids;
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i], b = ids[j], p = pos[a], q = pos[b];
      const ab = net.cut.has(a + '>' + b), ba = net.cut.has(b + '>' + a), slow = net.slow.get(a + '>' + b) || net.slow.get(b + '>' + a), ll = net.linkLoss.get(a + '>' + b) || net.linkLoss.get(b + '>' + a);
      const hov = v.linkHover && ((v.linkHover.a === a && v.linkHover.b === b));
      ctx.lineWidth = hov ? 2 : 1;
      if (ab || ba) {
        ctx.strokeStyle = pal.bad; ctx.globalAlpha = 0.85; ctx.setLineDash([5, 5]); ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
        const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2, ang = Math.atan2(q.y - p.y, q.x - p.x);
        if (ab && ba) { ctx.strokeStyle = pal.bad; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(mx - 6, my - 6); ctx.lineTo(mx + 6, my + 6); ctx.moveTo(mx - 6, my + 6); ctx.lineTo(mx + 6, my - 6); ctx.stroke(); }
        else drawArrow(ctx, mx, my, ab ? ang + Math.PI : ang, 6, pal.ok);          // one-way: the arrow shows the direction that still works
      } else {
        ctx.strokeStyle = slow ? pal.vote : ll ? pal.bad : pal.line2; ctx.globalAlpha = slow || ll ? 0.9 : hov ? 0.9 : 0.55;
        if (slow || ll) ctx.setLineDash([2, 4]);
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
        if (slow) { ctx.fillStyle = pal.vote; ctx.font = '600 10px ' + MONO; ctx.textAlign = 'center'; ctx.fillText('x' + slow, (p.x + q.x) / 2, (p.y + q.y) / 2 - 5); }
        if (ll && !slow) { ctx.fillStyle = pal.bad; ctx.font = '600 10px ' + MONO; ctx.textAlign = 'center'; ctx.fillText(Math.round(ll * 100) + '%', (p.x + q.x) / 2, (p.y + q.y) / 2 - 5); }
      }
    }
    // ---- client hub
    ctx.save(); ctx.translate(L.cx, L.cy);
    ctx.strokeStyle = pal.client; ctx.globalAlpha = 0.55; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.arc(0, 0, 17, 0, TAU); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillStyle = pal.client; ctx.font = '700 10px ' + FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('clients', 0, -1);
    const pend = v.pending || 0; ctx.font = '600 9px ' + MONO; ctx.fillStyle = pal.dim; ctx.fillText(pend ? pend + ' open' : 'idle', 0, 30);
    ctx.restore();
    const spot = (id) => (typeof id === 'string' ? { x: L.cx, y: L.cy } : pos[id]);

    // ---- messages in flight
    ctx.textBaseline = 'alphabetic';
    for (const m of net.inflight.values()) {
      const a = spot(m.from), b = spot(m.to); if (!a || !b) continue;
      const span = Math.max(1, m.t1 - m.t0), p = clamp((T - m.t0) / span, 0, 1);
      let x = a.x + (b.x - a.x) * p, y = a.y + (b.y - a.y) * p;
      const t = m.body.type, col = msgColor(pal, m), reply = t === 'AER' || t === 'RVR' || t === 'PVR' || t === 'CRep';
      const hb = t === 'AE' && m.body.entries.length === 0, big = t === 'IS' ? 7 : t === 'AE' && !hb ? 5.5 : 4;
      const tp = Math.max(0, p - 0.12), tx = a.x + (b.x - a.x) * tp, ty = a.y + (b.y - a.y) * tp;
      ctx.strokeStyle = col; ctx.globalAlpha = 0.45; ctx.lineWidth = hb ? 1.5 : 2.5; ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(x, y); ctx.stroke(); ctx.globalAlpha = 1;
      if (reply) { ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.fillStyle = pal.bg; ctx.beginPath(); ctx.arc(x, y, big, 0, TAU); ctx.fill(); ctx.stroke(); }
      else { ctx.fillStyle = col; ctx.globalAlpha = hb ? 0.75 : 1; ctx.beginPath(); if (t === 'PV') ctx.rect(x - big, y - big, big * 2, big * 2); else ctx.arc(x, y, big, 0, TAU); ctx.fill(); ctx.globalAlpha = 1; }
      if (t === 'IS') { ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(x, y, big + 3, 0, TAU); ctx.stroke(); }
    }
    // ---- dropped messages
    for (const d of net.drops) {
      const age = T - d.t; if (age < 0 || age > 700) continue;
      const a = spot(d.from), b = spot(d.to); if (!a || !b) continue;
      const q = d.reason === 'loss' ? 0.5 : 0.82, x = a.x + (b.x - a.x) * q, y = a.y + (b.y - a.y) * q, al = 1 - age / 700;
      ctx.strokeStyle = pal.bad; ctx.globalAlpha = al; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x - 5, y - 5); ctx.lineTo(x + 5, y + 5); ctx.moveTo(x - 5, y + 5); ctx.lineTo(x + 5, y - 5); ctx.stroke(); ctx.globalAlpha = 1;
    }

    // ---- nodes
    const dark = pal.dark;
    for (const id of ids) {
      const n = sim.nodes[id], r = n.raft, p = pos[id], alive = n.alive, member = r.isMember();
      const role = alive ? r.role : 'down';
      const rc = role === 'leader' ? pal.accent : role === 'candidate' || role === 'precandidate' ? pal.vote : role === 'down' ? pal.faint : pal.follower;
      // heartbeat pulses
      if (role === 'leader' && !v.reduced) {
        for (let k = 0; k < 2; k++) { const ph = ((T / 50) + k * 0.5) % 1; ctx.strokeStyle = pal.accent; ctx.globalAlpha = (1 - ph) * 0.45; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p.x, p.y, R + 3 + ph * 22, 0, TAU); ctx.stroke(); }
        ctx.globalAlpha = 1;
      }
      // election timer arc
      if (alive && role !== 'leader' && r.electionDeadline !== Infinity) {
        const dl = (r.electionDeadline - n.offset) / n.rate, rem = clamp((dl - T) / r.o.electionMax, 0, 1);
        ctx.strokeStyle = role === 'follower' ? pal.dim : pal.vote; ctx.globalAlpha = role === 'follower' ? 0.55 : 0.95; ctx.lineWidth = 2.5; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.arc(p.x, p.y, R + 6, -Math.PI / 2, -Math.PI / 2 + rem * TAU); ctx.stroke(); ctx.globalAlpha = 1; ctx.lineCap = 'butt';
      }
      const sel = v.sel === id, hov = v.hover === id;
      ctx.beginPath(); ctx.arc(p.x, p.y, R, 0, TAU);
      const gr = ctx.createRadialGradient(p.x - R * 0.3, p.y - R * 0.35, R * 0.1, p.x, p.y, R);
      if (!alive) { gr.addColorStop(0, dark ? '#201c2c' : '#e2dfe9'); gr.addColorStop(1, dark ? '#16131f' : '#d3cfdd'); }
      else if (role === 'leader') { gr.addColorStop(0, dark ? '#4a2564' : '#f3d8ff'); gr.addColorStop(1, dark ? '#2b1640' : '#e4b8fb'); }
      else if (role === 'candidate' || role === 'precandidate') { gr.addColorStop(0, dark ? '#4a3a1c' : '#fff0cf'); gr.addColorStop(1, dark ? '#2d2410' : '#ffe3a8'); }
      else { gr.addColorStop(0, dark ? '#262040' : '#ffffff'); gr.addColorStop(1, dark ? '#171329' : '#ece8f6'); }
      ctx.fillStyle = gr; ctx.fill();
      ctx.lineWidth = role === 'leader' ? 3 : 2; ctx.strokeStyle = rc; if (!member && alive) ctx.setLineDash([4, 4]); if (role === 'precandidate') ctx.setLineDash([3, 3]);
      ctx.globalAlpha = alive ? 1 : 0.7; ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
      if (sel || hov) { ctx.strokeStyle = pal.text; ctx.globalAlpha = sel ? 0.9 : 0.4; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(p.x, p.y, R + 11, 0, TAU); ctx.stroke(); ctx.globalAlpha = 1; }
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = alive ? pal.text : pal.faint; ctx.font = '700 ' + Math.round(R * 0.62) + 'px ' + FONT; ctx.fillText('S' + id, p.x, p.y + 1);
      if (!alive) { ctx.strokeStyle = pal.bad; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(p.x - R * 0.5, p.y - R * 0.5); ctx.lineTo(p.x + R * 0.5, p.y + R * 0.5); ctx.moveTo(p.x - R * 0.5, p.y + R * 0.5); ctx.lineTo(p.x + R * 0.5, p.y - R * 0.5); ctx.stroke(); }
      // term badge
      if (member || r.term > 0) {
        ctx.font = '700 ' + Math.max(9, Math.round(R * 0.33)) + 'px ' + MONO; const tx = 'T' + r.term, tw = ctx.measureText(tx).width + 9, bx = p.x + R * 0.62, by = p.y - R * 0.95;
        ctx.fillStyle = dark ? '#0c0a14' : '#ffffff'; ctx.strokeStyle = rc; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.roundRect(bx - tw / 2 + 4, by - 8, tw, 16, 8); ctx.fill(); ctx.stroke();
        ctx.fillStyle = alive ? pal.text : pal.faint; ctx.fillText(tx, bx + 4, by + 0.5);
      }
      // caption under the node
      const below = p.y > L.cy ? 1 : -1, ty = p.y + below * (R + 17);
      ctx.font = '700 9.5px ' + FONT; ctx.fillStyle = rc; ctx.letterSpacing = '1.2px';
      const label = !alive ? 'DOWN' : !member ? 'SPARE' : roleName[role].toUpperCase(); ctx.fillText(label, p.x, ty); ctx.letterSpacing = '0px';
      if (alive && member) {
        ctx.font = '500 10.5px ' + MONO; ctx.fillStyle = pal.dim;
        let sub = '';
        if (role === 'candidate') { sub = 'votes ' + (r.votes ? r.votes.size : 0) + '/' + r.quorum(); }
        else if (role === 'precandidate') sub = 'pre ' + (r.prevotes ? r.prevotes.size : 0) + '/' + r.quorum();
        else sub = r.votedFor ? 'voted S' + r.votedFor : '';
        if (sub) ctx.fillText(sub, p.x, ty + below * 13);
      }
      // disk activity
      if (alive && n.disk.pending.length) { ctx.fillStyle = pal.vote; ctx.strokeStyle = pal.bg; ctx.lineWidth = 1; const dx = p.x - R * 0.9, dy = p.y + R * 0.75; ctx.beginPath(); ctx.roundRect(dx - 5, dy - 5, 10, 10, 2); ctx.fill(); ctx.stroke(); ctx.fillStyle = pal.bg; ctx.fillRect(dx - 2.5, dy - 4, 5, 3); }
      if (alive && n.rate !== 1) { ctx.fillStyle = pal.snap; ctx.font = '700 9px ' + MONO; ctx.textAlign = 'center'; ctx.fillText(n.rate.toFixed(1) + 'x', p.x - R - 8, p.y - R * 0.7); }
    }
    // ---- cut-line preview
    if (v.cut) {
      const c = v.cut; ctx.strokeStyle = pal.bad; ctx.lineWidth = 2.5; ctx.setLineDash([8, 6]); ctx.beginPath(); ctx.moveTo(c.x1, c.y1); ctx.lineTo(c.x2, c.y2); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = pal.bad; ctx.font = '700 11px ' + FONT; ctx.textAlign = 'left'; ctx.fillText('release to partition', c.x2 + 10, c.y2 - 8);
    }
    return L;
  }

  function hitNode(L, ids, x, y, pad) { let best = null, bd = (L.R + (pad || 8)); for (const id of ids) { const p = L.pos[id], d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = id; } } return best; }
  function hitLink(L, ids, x, y) {
    let best = null, bd = 7;
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const p = L.pos[ids[i]], q = L.pos[ids[j]], dx = q.x - p.x, dy = q.y - p.y, t = clamp(((x - p.x) * dx + (y - p.y) * dy) / (dx * dx + dy * dy), 0.16, 0.84);
      if (Math.hypot(p.x + dx * t - x, p.y + dy * t - y) < bd) { bd = Math.hypot(p.x + dx * t - x, p.y + dy * t - y); best = { a: ids[i], b: ids[j] }; }
    }
    return best;
  }
  /** Which side of the user's cut line each server is on. */
  function sidesOf(L, ids, c) { const dx = c.x2 - c.x1, dy = c.y2 - c.y1, A = [], B = []; for (const id of ids) { const p = L.pos[id]; ((p.x - c.x1) * dy - (p.y - c.y1) * dx > 0 ? A : B).push(id); } return [A, B]; }

  // ---------------------------------------------------------------------------------------------- log strips
  function logLayout(W, H, n) { return { top: 24, rowH: clamp((H - 28) / Math.max(1, n), 15, 27), x0: 52, x1: W - 10 }; }
  /** v: { sim, pal, ids, hover:{id,idx}|null } returns { hit(x,y) } */
  function drawLogs(ctx, W, H, v) {
    const { sim, pal } = v, ids = v.ids, dark = pal.dark, LY = logLayout(W, H, ids.length);
    ctx.clearRect(0, 0, W, H); ctx.textBaseline = 'middle';
    let maxLast = 0, minSnap = Infinity;
    for (const id of ids) { const r = sim.nodes[id].raft; if (r.lastIndex() > maxLast) maxLast = r.lastIndex(); }
    const areaW = LY.x1 - LY.x0, cap = Math.max(8, Math.floor(areaW / 6)), hi = Math.max(maxLast, 1), lo = Math.max(1, hi - cap + 1), count = hi - lo + 1;
    const cw = clamp(areaW / count, 5, 24), xi = (i) => LY.x0 + (i - lo) * cw;
    // axis
    ctx.font = '500 9.5px ' + MONO; ctx.fillStyle = pal.faint; ctx.textAlign = 'center';
    const step = cw >= 20 ? 1 : cw >= 10 ? 5 : cw >= 6 ? 10 : 20;
    for (let i = Math.ceil(lo / step) * step; i <= hi; i += step) { const x = xi(i) + cw / 2; ctx.fillText(String(i), x, 11); ctx.strokeStyle = pal.line; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, 18); ctx.lineTo(x, 22); ctx.stroke(); }
    ctx.textAlign = 'left'; ctx.fillText('index', 6, 11);
    const cells = [];
    ids.forEach((id, k) => {
      const n = sim.nodes[id], r = n.raft, y = LY.top + k * LY.rowH, h = LY.rowH - 3, alive = n.alive;
      ctx.fillStyle = pal.panel2; ctx.globalAlpha = dark ? 0.55 : 0.8; ctx.beginPath(); ctx.roundRect(LY.x0 - 4, y, areaW + 8, h, 4); ctx.fill(); ctx.globalAlpha = 1;
      // label
      const role = alive ? r.role : 'down', rc = role === 'leader' ? pal.accent : role === 'candidate' || role === 'precandidate' ? pal.vote : role === 'down' ? pal.faint : pal.follower;
      ctx.fillStyle = rc; ctx.beginPath(); ctx.arc(10, y + h / 2, 3.5, 0, TAU); ctx.fill();
      ctx.font = '700 11px ' + FONT; ctx.fillStyle = alive ? pal.text : pal.faint; ctx.textAlign = 'left'; ctx.fillText('S' + id, 19, y + h / 2 + 0.5);
      if (!alive) return;
      const snapEnd = Math.min(r.snap.index, hi);
      if (r.snap.index >= lo) {                                   // compacted prefix
        const w = xi(snapEnd + 1) - LY.x0; ctx.fillStyle = pal.snap; ctx.globalAlpha = 0.28; ctx.fillRect(LY.x0, y + 2, w, h - 4); ctx.globalAlpha = 1;
        ctx.strokeStyle = pal.snap; ctx.lineWidth = 1; ctx.strokeRect(LY.x0 + 0.5, y + 2.5, w - 1, h - 5);
        if (w > 44) { ctx.font = '600 9.5px ' + MONO; ctx.fillStyle = pal.snap; ctx.fillText('snap ≤' + r.snap.index, LY.x0 + 5, y + h / 2 + 0.5); }
      }
      for (let i = Math.max(lo, r.snap.index + 1); i <= r.lastIndex(); i++) {
        const e = r.entry(i); if (!e) continue; const x = xi(i), col = termColor(e.term, dark), hov = v.hover && v.hover.id === id && v.hover.idx === i;
        ctx.fillStyle = col;
        if (e.type === 'noop') { ctx.globalAlpha = 0.9; ctx.beginPath(); ctx.arc(x + (cw - 1) / 2, y + h / 2, Math.min(3, (cw - 1) / 2), 0, TAU); ctx.fill(); ctx.globalAlpha = 1; }
        else if (e.type === 'config') { ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.fillStyle = pal.bg; ctx.fillRect(x, y + 1, cw - 1, h - 2); ctx.strokeRect(x + 1, y + 2, cw - 3, h - 4); if (cw >= 12) { ctx.fillStyle = col; ctx.font = '700 9px ' + MONO; ctx.textAlign = 'center'; ctx.fillText('C', x + (cw - 1) / 2, y + h / 2 + 0.5); ctx.textAlign = 'left'; } }
        else { ctx.globalAlpha = i <= r.commitIndex ? 1 : 0.62; ctx.fillRect(x, y + 2, cw - 1, h - 4); ctx.globalAlpha = 1; }
        if (hov) { ctx.strokeStyle = pal.text; ctx.lineWidth = 1.5; ctx.strokeRect(x - 0.5, y + 1.5, cw, h - 3); }
        cells.push({ x, y, w: cw, h, id, idx: i });
      }
      // commit and applied markers
      const mc = Math.min(r.commitIndex, hi);
      if (mc >= lo - 1 && r.commitIndex > 0) { const x = xi(mc + 1); ctx.strokeStyle = pal.ok; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x - 0.5, y); ctx.lineTo(x - 0.5, y + h); ctx.stroke(); }
      const ma = Math.min(r.lastApplied, hi);
      if (ma >= lo - 1 && r.lastApplied > 0) { const x = xi(ma + 1); ctx.fillStyle = pal.ok; ctx.beginPath(); ctx.moveTo(x - 4.5, y + h + 1.5); ctx.lineTo(x + 3.5, y + h + 1.5); ctx.lineTo(x - 0.5, y + h - 4.5); ctx.closePath(); ctx.fill(); }
    });
    // legend
    return { layout: LY, cells, hit(x, y) { for (let i = cells.length - 1; i >= 0; i--) { const c = cells[i]; if (x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h) return c; } return null; } };
  }

  // ---------------------------------------------------------------------------------------------- term timeline
  /** v: { pal, ids, segs: {id: [{t0,t1,role,term,alive}]}, now, cursorT, tMax, marks:[{t,kind}], viol } */
  function drawTimeline(ctx, W, H, v) {
    const { pal, ids } = v, dark = pal.dark; ctx.clearRect(0, 0, W, H);
    const x0 = 52, x1 = W - 12, top = 22, laneH = clamp((H - top - 8) / Math.max(1, ids.length), 8, 18);
    const tMax = Math.max(v.tMax, 3000), X = (t) => x0 + (t / tMax) * (x1 - x0);
    ctx.font = '500 9.5px ' + MONO; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    const stepS = tMax > 60000 ? 10 : tMax > 24000 ? 5 : tMax > 10000 ? 2 : 1;
    for (let s = 0; s * 1000 <= tMax; s += stepS) { const x = X(s * 1000); ctx.fillStyle = pal.faint; ctx.fillText(s + 's', x, 9); ctx.strokeStyle = pal.line; ctx.lineWidth = 1; ctx.globalAlpha = 0.6; ctx.beginPath(); ctx.moveTo(x, 15); ctx.lineTo(x, top + ids.length * laneH); ctx.stroke(); ctx.globalAlpha = 1; }
    ids.forEach((id, k) => {
      const y = top + k * laneH, h = laneH - 2;
      ctx.fillStyle = pal.panel2; ctx.globalAlpha = dark ? 0.5 : 0.8; ctx.fillRect(x0, y, x1 - x0, h); ctx.globalAlpha = 1;
      ctx.textAlign = 'left'; ctx.fillStyle = pal.dim; ctx.font = '700 10px ' + FONT; ctx.fillText('S' + id, 20, y + h / 2 + 0.5);
      for (const s of v.segs[id] || []) {
        const a = X(s.t0), b = X(s.t1 === null || s.t1 === undefined ? v.now : s.t1); if (b < x0 || a > x1) continue; const w = Math.max(1.5, b - a);
        if (!s.alive) { ctx.fillStyle = pal.faint; ctx.globalAlpha = 0.35; ctx.fillRect(a, y + h * 0.4, w, h * 0.2); ctx.globalAlpha = 1; continue; }
        if (s.role === 'leader') { ctx.fillStyle = pal.accent; ctx.fillRect(a, y, w, h); if (w > 20) { ctx.fillStyle = dark ? '#16081f' : '#ffffff'; ctx.font = '700 9.5px ' + MONO; ctx.textAlign = 'left'; ctx.fillText('T' + s.term, a + 3, y + h / 2 + 0.5); } }
        else if (s.role === 'candidate' || s.role === 'precandidate') { ctx.fillStyle = pal.vote; ctx.globalAlpha = s.role === 'candidate' ? 0.95 : 0.5; ctx.fillRect(a, y + 1, w, h - 2); ctx.globalAlpha = 1; }
        else { ctx.fillStyle = pal.follower; ctx.globalAlpha = 0.55; ctx.fillRect(a, y + h * 0.3, w, h * 0.4); ctx.globalAlpha = 1; }
      }
    });
    const yB = top + ids.length * laneH;
    for (const m of v.marks || []) {                              // chaos markers along the bottom
      const x = X(m.t); if (x < x0 || x > x1) continue; const col = m.kind === 'kill' ? pal.bad : m.kind === 'heal' ? pal.ok : m.kind === 'mutation' ? pal.accent : m.kind === 'part' ? pal.vote : pal.dim;
      ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(x, yB + 1); ctx.lineTo(x - 3.5, yB + 7); ctx.lineTo(x + 3.5, yB + 7); ctx.closePath(); ctx.fill();
    }
    if (v.viol !== null && v.viol !== undefined) { const x = X(v.viol); ctx.strokeStyle = pal.bad; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x, 14); ctx.lineTo(x, yB + 8); ctx.stroke(); }
    const cx = X(Math.min(v.cursorT, tMax)); ctx.strokeStyle = pal.text; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(cx, 12); ctx.lineTo(cx, yB + 2); ctx.stroke();
    ctx.fillStyle = pal.text; ctx.beginPath(); ctx.moveTo(cx - 4, 12); ctx.lineTo(cx + 4, 12); ctx.lineTo(cx, 18); ctx.closePath(); ctx.fill();
    return { x0, x1, tMax, timeAt: (x) => clamp((x - x0) / (x1 - x0), 0, 1) * tMax };
  }

  return { palette, drawRing, ringLayout, hitNode, hitLink, sidesOf, drawLogs, drawTimeline, termColor, MONO, FONT };
});
