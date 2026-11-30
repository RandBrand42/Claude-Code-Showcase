/* CHRONICLE - graph.js : the ASCII commit graph for `git log --graph`, and the lane layout used by the SVG graph.
 * Columns hold "the commit this lane is heading for"; a commit takes the lane that was waiting for it, its parents take over
 * (extra parents of a merge open lanes to the right), and lanes that now lead to the same commit fold together with "/" lines. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./commands.js'));
  else { root.Chron = root.Chron || {}; root.Chron.graph = factory(root.Chron.commands); }
})(typeof window !== 'undefined' ? window : globalThis, function (C) {
  'use strict';
  const { Git } = C;

  /** Lay out commits (newest first) into lanes. Returns rows [{id, lane, parents:[{id, lane, toRow}], lanes(active lane ids before/after), width}] used by both renderers. */
  function layout(repo, ids) {
    const rows = [], cols = []; // cols[j] = commit id the lane is waiting for (null = empty lane slot)
    const index = new Map(ids.map((id, i) => [id, i]));
    for (const id of ids) {
      const c = repo.readCommit(id), ps = c.parents;
      let lane = cols.indexOf(id); const before = cols.slice();
      if (lane < 0) { const free = cols.indexOf(null); if (free >= 0 && false) { lane = free; cols[free] = id; } else { cols.push(id); lane = cols.length - 1; } before.push(id); }
      const dups = []; cols.forEach((x, j) => { if (x === id && j !== lane) dups.push(j); });
      const row = { id, lane, before: before.slice(), dups, edges: [], parentsIn: [] };
      // parents take over: first parent on this lane, others open lanes to the right
      const next = cols.slice();
      for (const d of dups) next[d] = null;
      next[lane] = ps.length ? ps[0] : null;
      let insertAt = lane + 1;
      for (let k = 1; k < ps.length; k++) { next.splice(insertAt, 0, ps[k]); insertAt++; }
      row.inserted = ps.length > 1 ? ps.length - 1 : 0; row.after = next.slice();
      row.edges = ps.map((p, k) => ({ id: p, lane: k === 0 ? lane : lane + k }));
      // compact: drop trailing nulls, fold duplicates (keep the leftmost lane of each commit)
      const seen = new Set(); const folded = next.map((x, j) => { if (x !== null && seen.has(x)) return { id: null, dupOf: next.indexOf(x), j }; if (x !== null) seen.add(x); return x === null ? null : x; });
      row.folds = []; row.final = [];
      folded.forEach((x, j) => { if (x && x.dupOf !== undefined) row.folds.push({ from: j, into: x.dupOf }); else row.final.push(x); });
      rows.push(row);
      // the lanes for the next commit: holes closed, order preserved
      cols.length = 0; for (const x of row.final) if (x !== null) cols.push(x);
      // remember lane positions after compaction for the SVG (lane index of each surviving commit)
      row.afterCols = cols.slice();
    }
    void index; return rows;
  }

  function renderAscii(git, repo, ids, o) {
    const rows = layout(repo, ids), lines = [];
    const colr = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan'];
    const cell = (ch, col) => (git.color ? git.c(colr[col % 6], ch) : ch);
    const out = [];
    // we draw from the raw column arrays again so that line text can be interleaved
    const cols = [];
    for (const row of rows) {
      const id = row.id, c = repo.readCommit(id), ps = c.parents;
      let lane = cols.indexOf(id); if (lane < 0) { cols.push(id); lane = cols.length - 1; }
      const merged = ps.length > 1;
      const newCols = cols.slice();
      const oldLen = cols.length;
      for (let j = 0; j < newCols.length; j++) if (newCols[j] === id && j !== lane) newCols[j] = '\0dup:' + j;
      newCols[lane] = ps.length ? ps[0] : null;
      let ins = lane + 1; for (let k = 1; k < ps.length; k++) { newCols.splice(ins, 0, ps[k]); ins++; }
      const width = Math.max(oldLen, newCols.length);
      // 1. commit line
      let line = '';
      for (let j = 0; j < width; j++) {
        if (j === lane) line += cell('*', j) + ' ';
        else if (j < oldLen && cols[j] !== null) line += cell('|', j) + ' ';
        else line += '  ';
      }
      out.push({ g: line.replace(/ +$/, (m) => (merged ? m : m)), id, commit: true, w: width });
      // 2. post-merge line for merges
      if (merged) {
        const ch = []; for (let j = 0; j < newCols.length; j++) { if (j <= lane) { if (j === lane || newCols[j] !== null) ch[2 * j] = '|'; } else if (newCols[j] !== null) ch[2 * j - 1] = '\\'; }
        let l = ''; for (let k = 0; k < ch.length; k++) l += ch[k] === undefined ? ' ' : cell(ch[k], Math.floor(k / 2));
        out.push({ g: l, w: newCols.length });
      }
      // 3. fold duplicate lanes and close holes, one line per step
      let cur = newCols.map((x) => (typeof x === 'string' && x.startsWith('\0dup:') ? { dup: true } : x));
      const idSeen = new Set(); cur = cur.map((x) => { if (x && x.dup) return x; if (x === null) return x; if (idSeen.has(x)) return { dup: true }; idSeen.add(x); return x; });
      while (cur.length && cur[cur.length - 1] === null) cur.pop(); // lanes that simply end need no line of their own
      while (cur.some((x) => x === null || (x && x.dup)) || false) {
        // positions: each surviving lane keeps or shifts left by the number of holes before it; holes are dup (draw '/') or null (vanished, nothing drawn)
        let l = '', pos = 0, holes = 0; const chars = [];
        const surv = [];
        cur.forEach((x, j) => { if (x === null) { holes++; return; } if (x.dup) { holes++; chars[2 * j - 1] = '/'; return; } surv.push({ x, j, to: j - holes }); });
        for (const s of surv) { if (s.to === s.j) chars[2 * s.j] = '|'; else chars[2 * s.j - 1] = '/'; }
        const len = Math.max(chars.length, 0); for (let k = 0; k < len; k++) l += chars[k] === undefined ? ' ' : cell(chars[k], Math.floor(k / 2));
        out.push({ g: l, w: cur.length });
        cur = surv.map((s) => s.x); void pos;
        if (!cur.some((x) => x === null)) break;
      }
      cols.length = 0; for (const x of cur) if (x !== null && !(x && x.dup)) cols.push(x);
    }
    // attach commit text
    let n = 0; const res = []; const pad = (row) => row.g.padEnd(row.w * 2);
    for (const row of out) {
      if (row.commit) {
        const text = o.oneline ? `${git.c('yellow', git.shortId(row.id))}${o.base.deco ? git.wrapDeco(o.base.deco.get(row.id)) : ''} ${C.subjectOf(repo.readCommit(row.id).message)}` : null;
        if (o.oneline) res.push(pad(row) + text);
        else if (o.fmt && !['medium', 'full', 'fuller', 'short'].includes(o.fmt)) res.push(pad(row) + git.formatCommit(row.id, o.fmt, o.base));
        else {
          const hl = git.commitHeaderLines(row.id, o.base), msg = repo.readCommit(row.id).message.replace(/\n$/, '').split('\n').map((l) => (l ? '    ' + l : ''));
          res.push(pad(row) + hl[0]);
          const sub = [...hl.slice(1), '', ...msg]; const cont = ' '.repeat(0);
          void cont; for (const s of sub) res.push(padLane(row, out, n).padEnd(row.w * 2) + s);
          if (o.showDiff) { const d = o.showDiff(row.id); if (d) res.push(...d.replace(/\n$/, '').split('\n').map((s) => padLane(row, out, n).padEnd(row.w * 2) + s)); }
        }
      } else res.push(pad(row));
      n++;
    }
    return res.join('\n') + (res.length ? '\n' : '');
  }
  /** continuation lines of a commit use the lane drawing of the line that follows it (vertical bars only) */
  function padLane(row, out, idx) {
    let k = idx + 1; while (k < out.length && out[k].commit === undefined && false) k++;
    const next = out[idx + 1]; const src = next ? next.g : ''; return src.replace(/[*\\/]/g, ' ').replace(/ +$/, '') || '';
  }

  Git.graph = { render: renderAscii, layout };
  return { layout, renderAscii };
});
