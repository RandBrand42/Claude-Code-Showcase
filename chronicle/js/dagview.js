/* CHRONICLE - dagview.js : the commit graph as SVG. Rows are commits (newest on top), lanes are branches. Every update is diffed against the
 * previous one so that things MOVE instead of jumping: a commit pops in, a merge draws its second edge, rebased commits are replayed one
 * after another, a branch label slides when a branch is reset, a cherry-pick draws an arrow from the original to its copy. */
(function (root, factory) { root.Chron = root.Chron || {}; root.Chron.dagview = factory(root.Chron); })(typeof window !== 'undefined' ? window : globalThis, function (Ch) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg', ROW = 30, LANE = 18, PADX = 20, PADY = 22;
  const el = (name, attrs, parent) => { const e = document.createElementNS(NS, name); if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };
  const colorVar = (i) => `var(--l${((i % 8) + 8) % 8})`;
  const textW = (s, mono) => s.length * (mono ? 6.7 : 6.2);

  class DagView {
    constructor(svg, wrap, opts) {
      this.svg = svg; this.wrap = wrap; this.opts = opts; this.rows = new Map(); this.edges = new Map(); this.pills = new Map(); this.selected = null; this.ghosts = true; this.first = true;
      this.gSel = el('rect', { class: 'row-sel', x: 0, y: 0, height: ROW, width: 10, opacity: 0 }, svg);
      this.gEdges = el('g', { class: 'edges' }, svg); this.gRows = el('g', { class: 'rows' }, svg); this.gPills = el('g', { class: 'pills' }, svg); this.gFx = el('g', { class: 'fx' }, svg);
      this.tip = opts.tip;
    }
    /** gather commit ids to draw: everything reachable from a ref or HEAD, plus (optionally) commits only the reflog still knows */
    collect() {
      const { repo, V } = this.opts, tips = new Set(); const reach = new Set();
      for (const [name, v] of repo.refs) { if (name === 'refs/stash') continue; try { tips.add(V.peel(repo, v, 'commit')); } catch (e) { /* not a commit */ } }
      if (repo.headId()) tips.add(repo.headId());
      for (const id of V.walk(repo, { include: [...tips] })) reach.add(id);
      const ghost = new Set();
      if (this.ghosts) {
        const extra = new Set(); for (const [name, log] of repo.reflogs) { if (name === 'refs/stash') continue; for (const e of log) for (const id of [e.new, e.old]) if (id && !/^0+$/.test(id) && !reach.has(id) && repo.odb.has(id) && repo.typeOf(id) === 'commit') extra.add(id); }
        // keep only the newest tip of each ghost chain
        const all = new Set(); for (const id of extra) { let c = id, n = 0; while (c && n++ < 40 && !reach.has(c)) { all.add(c); c = repo.readCommit(c).parents[0]; } }
        for (const id of all) { ghost.add(id); }
      }
      const include = [...tips, ...[...ghost]]; if (!include.length) return { ids: [], ghost };
      const ids = V.walk(repo, { include, order: 'topo' });
      return { ids, ghost };
    }
    layout(ids) {
      const { repo } = this.opts; const lanes = [], laneColor = [], rows = new Map(); let color = 0, maxLane = 0; const order = ids.slice();
      order.forEach((id, row) => {
        const c = repo.readCommit(id); let lane = lanes.indexOf(id);
        if (lane < 0) { lane = lanes.indexOf(null); if (lane < 0) { lane = lanes.length; lanes.push(null); laneColor.push(0); } laneColor[lane] = color++; }
        const dup = []; lanes.forEach((x, j) => { if (x === id && j !== lane) dup.push(j); });
        const r = { id, row, lane, color: laneColor[lane], parents: [], c };
        for (const j of dup) lanes[j] = null;
        lanes[lane] = null;
        c.parents.forEach((p, k) => {
          let pl = lanes.indexOf(p);
          if (pl < 0) { if (k === 0) pl = lane; else { pl = lanes.indexOf(null); if (pl < 0) { pl = lanes.length; lanes.push(null); laneColor.push(0); } laneColor[pl] = color++; } lanes[pl] = p; }
          r.parents.push({ id: p, lane: pl, color: laneColor[pl] });
        });
        // the first parent inherits the lane colour so a branch keeps its colour down the page
        if (c.parents.length && r.parents[0].lane === lane) r.parents[0].color = laneColor[lane];
        maxLane = Math.max(maxLane, lane, ...r.parents.map((p) => p.lane));
        rows.set(id, r);
      });
      // parent lanes are known only when the parent's own row is placed: fix up edge geometry afterwards
      for (const r of rows.values()) for (const p of r.parents) { const pr = rows.get(p.id); if (pr) { p.row = pr.row; p.lane = pr.lane; } else { p.row = order.length; } }
      return { rows, order, maxLane };
    }
    refLabels() {
      const { repo, V } = this.opts, m = new Map(); const add = (id, o) => { if (!m.has(id)) m.set(id, []); m.get(id).push(o); };
      for (const [name, v] of repo.listRefs()) {
        if (name.startsWith('refs/heads/')) add(v, { key: name, text: name.slice(11), kind: 'branch', head: repo.head.ref === name });
        else if (name.startsWith('refs/tags/')) { let t = v; try { t = V.peel(repo, v, 'commit'); } catch (e) { /* ignore */ } add(t, { key: name, text: name.slice(10), kind: 'tag' }); }
      }
      if (!repo.head.ref && repo.head.id) add(repo.head.id, { key: 'HEAD', text: 'HEAD', kind: 'branch', head: true });
      for (const l of m.values()) l.sort((a, b) => (b.head ? 1 : 0) - (a.head ? 1 : 0) || (a.kind === b.kind ? 0 : a.kind === 'branch' ? -1 : 1));
      return m;
    }
    edgePath(x1, y1, x2, y2) {
      if (x1 === x2) return `M${x1} ${y1} L${x2} ${y2}`;
      const my = Math.min(y2, y1 + ROW * 1.1), r = Math.min(ROW * 0.55, Math.abs(y2 - y1) / 2);
      if (x2 > x1 || x2 < x1) return `M${x1} ${y1} C${x1} ${y1 + r + 8}, ${x2} ${my - r - 4}, ${x2} ${my} L${x2} ${y2}`;
      return `M${x1} ${y1} L${x2} ${y2}`;
    }
    /** re-layout and animate. op: what just happened ('commit', 'merge', 'rebase', 'reset', 'cherry-pick', ...); detail: engine detail */
    update(op, detail) {
      const { repo } = this.opts; const { ids, ghost } = this.collect(); const empty = this.opts.empty;
      if (empty) empty.hidden = ids.length > 0;
      const { rows, order, maxLane } = this.layout(ids); const labels = this.refLabels();
      const headId = repo.headId(), textX = PADX + maxLane * LANE + 30;
      const prevRows = this.rows; const now = new Set(order);
      const isFirst = this.first; this.first = false;
      // new rows get a staggered entrance: replayed (rebased) commits one by one, everything else together
      const fresh = order.filter((id) => !prevRows.has(id)); let k = 0;
      const replay = op === 'rebase' && detail && detail.map ? new Set(Object.values(detail.map)) : null;
      const stagger = (id) => (isFirst ? Math.min(order.indexOf(id) * 18, 500) : replay && replay.has(id) ? 120 + (k++) * 260 : (k++) * 90);
      let totalW = 0;
      order.forEach((id) => {
        const r = rows.get(id), y = PADY + r.row * ROW; let g = prevRows.get(id);
        const isGhost = ghost.has(id);
        if (!g) {
          const grp = el('g', { class: 'row' }, this.gRows); const hit = el('rect', { class: 'row-hit', x: 0, y: -ROW / 2, height: ROW, width: 4000 }, grp);
          const node = el('g', { class: 'node' }, grp); const circle = el('circle', { r: 6.5 }, node); const ring = el('circle', { class: 'ring', r: 10, opacity: 0 }, node);
          const hash = el('text', { class: 'hash', y: 4 }, grp), subj = el('text', { class: 'subj', y: 4 }, grp), meta = el('text', { class: 'meta', y: 4, 'text-anchor': 'end' }, grp);
          g = { id, grp, hit, node, circle, ring, hash, subj, meta, y, delay: stagger(id) };
          grp.style.transform = `translate(0px, ${y}px)`; grp.style.opacity = 0; grp.style.transition = 'transform .55s cubic-bezier(.2,.8,.2,1), opacity .35s';
          if (!isFirst) { circle.style.transformBox = 'fill-box'; circle.style.transformOrigin = 'center'; circle.style.animation = `pop .5s ${g.delay}ms cubic-bezier(.2,.9,.3,1.4) both`; grp.style.transitionDelay = g.delay + 'ms'; }
          requestAnimationFrame(() => { grp.style.opacity = 1; });
          hit.addEventListener('click', () => this.opts.onSelect(id)); hit.addEventListener('mousemove', (e) => this.showTip(e, id)); hit.addEventListener('mouseleave', () => this.hideTip());
          hash.addEventListener('click', (e) => { e.stopPropagation(); this.opts.onHash(id); }); circle.addEventListener('click', () => this.opts.onSelect(id));
          prevRows.set(id, g);
        }
        g.y = y; g.grp.style.transform = `translate(0px, ${y}px)`; g.dead = false;
        g.grp.classList.toggle('ghost', isGhost); g.node.classList.toggle('merge', r.c.parents.length > 1); g.grp.classList.toggle('sel', id === this.selected);
        g.circle.setAttribute('cx', PADX + r.lane * LANE); g.circle.style.fill = colorVar(r.color); g.ring.setAttribute('cx', PADX + r.lane * LANE); g.ring.style.opacity = id === headId ? 1 : 0;
        g.hash.textContent = id.slice(0, 7); g.hash.setAttribute('x', textX);
        // text after the pills of this row
        const pl = labels.get(id) || []; let px = textX + 58; for (const p of pl) px += textW(p.text) + 22;
        g.subj.textContent = r.c.subject; g.subj.style.transition = 'transform .5s cubic-bezier(.2,.8,.2,1)'; g.subj.setAttribute('x', 0); g.subj.style.transform = `translateX(${px}px)`;
        const a = r.c.author; g.meta.textContent = a.name.split(' ')[0] + ' · ' + shortDate(a.ts);
        totalW = Math.max(totalW, px + textW(r.c.subject) + 150);
        g.rowInfo = r;
      });
      for (const [id, g] of [...prevRows]) if (!now.has(id)) { g.grp.style.opacity = 0; g.grp.style.transition = 'opacity .3s'; prevRows.delete(id); setTimeout(() => g.grp.remove(), 350); }
      const W = Math.max(this.wrap.clientWidth || 600, totalW), H = PADY * 2 + order.length * ROW;
      this.svg.setAttribute('width', W); this.svg.setAttribute('height', Math.max(H, 80)); this.svg.setAttribute('viewBox', `0 0 ${W} ${Math.max(H, 80)}`);
      for (const g of prevRows.values()) { g.meta.setAttribute('x', W - 14); g.hit.setAttribute('width', W); }
      // meta column only when there is room
      for (const g of prevRows.values()) g.meta.style.display = (this.wrap.clientWidth || 600) > 560 ? '' : 'none';
      // edges
      const wantEdges = new Map();
      for (const id of order) { const r = rows.get(id); r.parents.forEach((p, i) => { if (p.row === undefined || p.row >= order.length) return; const key = id + '>' + p.id; const x1 = PADX + r.lane * LANE, y1 = PADY + r.row * ROW, x2 = PADX + p.lane * LANE, y2 = PADY + p.row * ROW; wantEdges.set(key, { d: this.edgePath(x1, y1, x2, y2), color: i === 0 ? r.color : p.color, ghost: ghost.has(id), merge: i > 0 }); }); }
      for (const [key, e] of this.edges) if (!wantEdges.has(key)) { e.path.style.opacity = 0; this.edges.delete(key); setTimeout(() => e.path.remove(), 350); }
      for (const [key, w] of wantEdges) {
        let e = this.edges.get(key);
        if (!e) { const path = el('path', { class: 'edge' }, this.gEdges); e = { path }; this.edges.set(key, e); path.style.transition = 'opacity .35s, d .55s cubic-bezier(.2,.8,.2,1)'; if (!isFirst) { path.setAttribute('pathLength', '1'); path.style.strokeDasharray = '1'; path.style.strokeDashoffset = '1'; path.style.animation = `draw .7s ${w.merge ? 200 : 80}ms ease-out forwards`; } }
        e.path.setAttribute('d', w.d); e.path.style.d = `path("${w.d}")`; e.path.style.stroke = colorVar(w.color); e.path.style.opacity = w.ghost ? 0.35 : 1; e.path.style.strokeDasharray = w.ghost ? '3 4' : e.path.style.strokeDasharray;
      }
      // labels slide between rows
      const wantPills = new Map();
      for (const [id, list] of labels) { const r = rows.get(id); if (!r) continue; let x = textX + 58; for (const p of list) { const w = textW(p.text) + 16; wantPills.set(p.key, { x, y: PADY + r.row * ROW, w, p, color: r.color }); x += w + 6; } }
      for (const [key, pill] of [...this.pills]) if (!wantPills.has(key)) { pill.g.style.opacity = 0; this.pills.delete(key); setTimeout(() => pill.g.remove(), 350); }
      for (const [key, w] of wantPills) {
        let pill = this.pills.get(key);
        if (!pill) { const g = el('g', { class: 'pill ' + (w.p.head ? 'head ' : '') + w.p.kind }, this.gPills); const rect = el('rect', { height: 18, rx: 9, y: -9 }, g); const t = el('text', { y: 4, class: w.p.head ? '' : 't' }, g); pill = { g, rect, t }; this.pills.set(key, pill); g.style.transform = `translate(${w.x}px, ${w.y}px)`; g.style.transition = 'transform .6s cubic-bezier(.2,.8,.2,1), opacity .3s'; g.style.opacity = 0; requestAnimationFrame(() => { g.style.opacity = 1; }); }
        pill.g.setAttribute('class', 'pill ' + (w.p.head ? 'head ' : '') + w.p.kind); pill.rect.setAttribute('width', w.w); pill.rect.style.stroke = w.p.head ? 'var(--accent)' : colorVar(w.color); pill.t.setAttribute('x', 8); pill.t.textContent = (w.p.head && !w.p.key.startsWith('HEAD') ? '' : '') + w.p.text;
        pill.g.style.transform = `translate(${w.x}px, ${w.y}px)`;
      }
      // selection band
      const sel = this.selected && rows.get(this.selected); if (sel) { this.gSel.setAttribute('y', PADY + sel.row * ROW - ROW / 2); this.gSel.setAttribute('width', W); this.gSel.setAttribute('opacity', 1); } else this.gSel.setAttribute('opacity', 0);
      this.lastRows = rows; this.order = order; this.lastHead = headId;
      // special effects
      if (op === 'cherry-pick' && detail && detail.from && detail.id) this.arrow(detail.from, detail.id);
      if (op === 'rebase' && detail && detail.map && !detail.conflict) for (const [oldId, newId] of Object.entries(detail.map)) this.arrow(oldId, newId, true);
      if (!isFirst && op && ['commit', 'amend', 'merge-commit', 'reset', 'merge-ff', 'checkout'].includes(op)) this.scrollToId(headId, true);
    }
    arrow(from, to, soft) {
      const a = this.lastRows && this.lastRows.get(from), b = this.lastRows && this.lastRows.get(to); if (!a || !b) return;
      const x1 = PADX + a.lane * LANE, y1 = PADY + a.row * ROW, x2 = PADX + b.lane * LANE, y2 = PADY + b.row * ROW, mx = Math.max(x1, x2) + 22;
      const p = el('path', { d: `M${x1} ${y1} C${mx} ${y1}, ${mx} ${y2}, ${x2 + 8} ${y2}`, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2, 'stroke-dasharray': '4 4', opacity: soft ? 0.55 : 0.9, 'marker-end': '' }, this.gFx);
      p.style.animation = 'fadeout 2.4s ease-in forwards'; setTimeout(() => p.remove(), 2500);
    }
    select(id) { this.selected = id; for (const [rid, g] of this.rows) g.grp.classList.toggle('sel', rid === id); const r = this.lastRows && this.lastRows.get(id); if (r) { this.gSel.setAttribute('y', PADY + r.row * ROW - ROW / 2); this.gSel.setAttribute('width', this.svg.getAttribute('width')); this.gSel.setAttribute('opacity', 1); } else this.gSel.setAttribute('opacity', 0); }
    scrollToId(id, onlyIfHidden) { const r = this.lastRows && this.lastRows.get(id); if (!r) return; const y = PADY + r.row * ROW, w = this.wrap, top = w.scrollTop, h = w.clientHeight; if (!onlyIfHidden || y < top + 20 || y > top + h - 20) w.scrollTo({ top: Math.max(0, y - h / 2), behavior: 'smooth' }); }
    showTip(e, id) {
      const { repo } = this.opts, c = repo.readCommit(id), t = this.tip; if (!t) return;
      t.innerHTML = `<b></b><div class="m"></div>`; t.firstChild.textContent = c.subject; t.lastChild.textContent = `${id.slice(0, 10)}  ${c.author.name}  ${new Date(c.author.ts * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` + (c.parents.length > 1 ? '  merge' : '');
      t.hidden = false; const wr = this.wrap.getBoundingClientRect(); let x = e.clientX - wr.left + this.wrap.scrollLeft + 14, y = e.clientY - wr.top + this.wrap.scrollTop + 16; t.style.left = Math.min(x, this.wrap.scrollLeft + wr.width - 350) + 'px'; t.style.top = y + 'px';
    }
    hideTip() { if (this.tip) this.tip.hidden = true; }
  }
  const shortDate = (ts) => { const d = new Date(ts * 1000); return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()] + ' ' + d.getUTCDate(); };
  return { DagView };
});
