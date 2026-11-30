/* CHRONICLE - diffgen.js : turns two sets of files into Git-format output: changes (A/D/M/T/R), full patches with the `diff --git`
 * headers, --stat, --name-status. The line diff itself is xdiff.js. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'), require('./objects.js'), require('./xdiff.js'), require('./revs.js'), require('./repo.js'));
  else { root.Chron = root.Chron || {}; root.Chron.diffgen = factory(root.Chron.bytes, root.Chron.objects, root.Chron.xdiff, root.Chron.revs, root.Chron.repo); }
})(typeof window !== 'undefined' ? window : globalThis, function (B, O, X, V, R) {
  'use strict';
  const ZERO = '0'.repeat(40);
  const isBinary = (u8) => { const n = Math.min(u8.length, 8000); for (let i = 0; i < n; i++) if (u8[i] === 0) return true; return false; };
  const dataOf = (repo, e) => (e.data ? e.data : e.mode === O.MODE.GITLINK ? B.utf8('Subproject commit ' + e.id + '\n') : repo.blob(e.id));

  /** a, b: Map path -> {mode, id, data?}. opts: {paths: pathspecs, renames: true (exact renames only)} -> sorted change list */
  function computeChanges(a, b, opts) {
    opts = opts || {}; const paths = opts.paths && opts.paths.length ? opts.paths : null, out = [];
    const match = (p) => !paths || paths.some((s) => R.pathspecMatch(s, p));
    for (const [p, nb] of b) {
      if (!match(p)) continue; const na = a.get(p);
      if (!na) out.push({ path: p, status: 'A', old: null, new: nb });
      else if (na.mode !== nb.mode || na.id !== nb.id) {
        const tc = (na.mode === O.MODE.LINK) !== (nb.mode === O.MODE.LINK);
        if (tc) { out.push({ path: p, status: 'D', old: na, new: null, typeChange: true }); out.push({ path: p, status: 'A', old: null, new: nb, typeChange: true }); }
        else out.push({ path: p, status: 'M', old: na, new: nb });
      }
    }
    for (const [p, na] of a) if (!b.has(p) && match(p)) out.push({ path: p, status: 'D', old: na, new: null });
    if (opts.renames) {
      const dels = out.filter((c) => c.status === 'D' && !c.typeChange && c.old.mode !== O.MODE.GITLINK), adds = out.filter((c) => c.status === 'A' && !c.typeChange);
      const used = new Set();
      for (const ad of adds) {
        const cands = dels.filter((d) => !used.has(d) && d.old.id === ad.new.id && d.old.mode === ad.new.mode && ad.new.id !== O.hashObject('blob', new Uint8Array(0)));
        if (!cands.length) continue;
        const base = ad.path.split('/').pop(); const d = cands.find((x) => x.path.split('/').pop() === base) || cands[0];
        used.add(d); ad.status = 'R'; ad.oldPath = d.path; ad.old = d.old; ad.similarity = 100; d.drop = true;
      }
      for (let i = out.length - 1; i >= 0; i--) if (out[i].drop) out.splice(i, 1);
    }
    out.sort((x, y) => B.cmpStr(x.path, y.path) || (x.status === 'D' ? -1 : 1));
    return out;
  }

  const SGR = { bold: '1', red: '31', green: '32', yellow: '33', blue: '34', magenta: '35', cyan: '36', dim: '2', boldred: '1;31', boldgreen: '1;32', boldcyan: '1;36', boldyellow: '1;33' };
  const paint = (on, name, s) => (on && s !== '' ? '\x1b[' + SGR[name] + 'm' + s + '\x1b[m' : s);
  const quote = (p) => p; // core.quotepath=false behaviour: paths are printed as they are

  /** The text of a patch for one change (without leading/trailing separators). */
  function patchFor(repo, ch, o) {
    o = o || {}; const col = !!o.color, ab = (id) => (id === ZERO ? '0'.repeat(o.abbrev || 7) : V.abbrev(repo, id, o.abbrev || 7));
    const aPath = ch.oldPath || ch.path, bPath = ch.path;
    const pa = o.noPrefix ? aPath : 'a/' + aPath, pb = o.noPrefix ? bPath : 'b/' + bPath;
    let h = `diff --git ${quote(pa)} ${quote(pb)}\n`;
    const old = ch.old, nw = ch.new;
    let content = null;
    if (ch.status === 'A') h += `new file mode ${nw.mode}\n`;
    else if (ch.status === 'D') h += `deleted file mode ${old.mode}\n`;
    else if (ch.status === 'R') h += `similarity index ${ch.similarity}%\nrename from ${aPath}\nrename to ${bPath}\n`;
    else if (old.mode !== nw.mode) h += `old mode ${old.mode}\nnew mode ${nw.mode}\n`;
    const idLine = (ch.status === 'R' && ch.similarity === 100) ? '' : `index ${ab(old ? old.id : ZERO)}..${ab(nw ? nw.id : ZERO)}${old && nw && old.mode === nw.mode ? ' ' + nw.mode : ''}\n`;
    const same = old && nw && old.id === nw.id;
    if (same) { return paint(col, 'bold', h.replace(/\n$/, '')) + '\n'; }
    h += idLine;
    const ad = old ? dataOf(repo, old) : new Uint8Array(0), bd = nw ? dataOf(repo, nw) : new Uint8Array(0);
    if ((ch.status === 'A' && bd.length === 0) || (ch.status === 'D' && ad.length === 0)) return paint(col, 'bold', h.replace(/\n$/, '')) + '\n';
    if (isBinary(ad) || isBinary(bd)) {
      h += `Binary files ${ch.status === 'A' ? '/dev/null' : pa} and ${ch.status === 'D' ? '/dev/null' : pb} differ\n`;
      return paint(col, 'bold', h.replace(/\n$/, '')) + '\n';
    }
    const tab = (s) => (/\s/.test(s) ? '\t' : '');
    h += `--- ${ch.status === 'A' ? '/dev/null' : pa + tab(pa)}\n+++ ${ch.status === 'D' ? '/dev/null' : pb + tab(pb)}\n`;
    const body = X.unified(B.bin(ad), B.bin(bd), { context: o.context === undefined ? 3 : o.context, algorithm: o.algorithm || 'myers', indent: true });
    let text = paint(col, 'bold', h.replace(/\n$/, '')) + '\n';
    const bt = B.binToText(body);
    if (!col) return text + bt;
    return text + bt.split('\n').map((l, i, arr) => {
      if (l === '' && i === arr.length - 1) return '';
      let s;
      if (l.startsWith('@@')) { const k = l.indexOf(' @@') + 3; s = paint(true, 'cyan', l.slice(0, k)) + l.slice(k); }
      else if (l[0] === '-') s = paint(true, 'red', l); else if (l[0] === '+') s = paint(true, 'green', l); else if (l[0] === '\\') s = paint(true, 'dim', l); else s = l;
      return s + (i < arr.length - 1 ? '\n' : '');
    }).join('');
  }
  function formatPatch(repo, changes, o) { return changes.map((c) => patchFor(repo, c, o)).join(''); }

  /** insertions / deletions of one change (null for binary) */
  function countLines(repo, ch, algorithm) {
    const ad = ch.old ? dataOf(repo, ch.old) : new Uint8Array(0), bd = ch.new ? dataOf(repo, ch.new) : new Uint8Array(0);
    if (isBinary(ad) || isBinary(bd)) return { bin: true, a: ad.length, b: bd.length, add: 0, del: 0 };
    if (ch.status === 'R' && ch.similarity === 100) return { add: 0, del: 0 };
    const d = X.diffRecords(X.splitLines(B.bin(ad)), X.splitLines(B.bin(bd)), { algorithm: algorithm || 'myers', indent: true });
    let add = 0, del = 0; for (const s of d.script) { add += s.chg2; del += s.chg1; }
    return { add, del };
  }
  function formatStat(repo, changes, o) {
    o = o || {}; const col = !!o.color; if (!changes.length) return '';
    const rows = changes.map((c) => { const n = countLines(repo, c, o.algorithm); const name = c.status === 'R' ? `${c.oldPath} => ${c.path}` : c.path; return { name, n }; });
    const width = Math.max(...rows.map((r) => [...r.name].length)), maxChange = Math.max(...rows.map((r) => r.n.add + r.n.del), 1);
    const numw = String(Math.max(...rows.map((r) => (r.n.bin ? 0 : r.n.add + r.n.del)))).length;
    const total = o.width || 80; let graphw = total - width - numw - 6; if (graphw < 6) graphw = 6;
    let out = '', ins = 0, del = 0;
    for (const r of rows) {
      ins += r.n.add; del += r.n.del;
      if (r.n.bin) { out += ` ${r.name.padEnd(width)} | ${'Bin'.padStart(numw)} ${r.n.a} -> ${r.n.b} bytes\n`; continue; }
      let a = r.n.add, d = r.n.del; const tot = a + d;
      if (maxChange > graphw) { const sc = (n) => (n ? Math.max(1, Math.round((n * graphw) / maxChange)) : 0); a = sc(a); d = sc(d); }
      out += ` ${r.name.padEnd(width)} | ${String(tot).padStart(numw)} ${paint(col, 'green', '+'.repeat(a))}${paint(col, 'red', '-'.repeat(d))}\n`;
    }
    out += ` ${changes.length} file${changes.length === 1 ? '' : 's'} changed` + (ins ? `, ${ins} insertion${ins === 1 ? '' : 's'}(+)` : '') + (del ? `, ${del} deletion${del === 1 ? '' : 's'}(-)` : '') + (!ins && !del ? ', 0 insertions(+), 0 deletions(-)' : '') + '\n';
    return out;
  }
  function shortStat(repo, changes) {
    let ins = 0, del = 0; for (const c of changes) { const n = countLines(repo, c); ins += n.add; del += n.del; }
    return changes.length ? ` ${changes.length} file${changes.length === 1 ? '' : 's'} changed` + (ins ? `, ${ins} insertion${ins === 1 ? '' : 's'}(+)` : '') + (del ? `, ${del} deletion${del === 1 ? '' : 's'}(-)` : '') + '\n' : '';
  }
  function nameStatus(changes, withStatus) {
    return changes.map((c) => (withStatus ? (c.status === 'R' ? `R${String(c.similarity).padStart(3, '0')}\t${c.oldPath}\t${c.path}` : `${c.status}\t${c.path}`) : c.path) + '\n').join('');
  }
  /** "create mode" / "delete mode" / "rename" summary lines printed after a commit's --stat */
  function summaryLines(changes) {
    let out = '';
    for (const c of changes) { if (c.status === 'A') out += ` create mode ${c.new.mode} ${c.path}\n`; else if (c.status === 'D') out += ` delete mode ${c.old.mode} ${c.path}\n`; else if (c.status === 'R') out += ` rename ${c.oldPath} => ${c.path} (${c.similarity}%)\n`; else if (c.old.mode !== c.new.mode) out += ` mode change ${c.old.mode} => ${c.new.mode} ${c.path}\n`; }
    return out;
  }
  return { computeChanges, patchFor, formatPatch, formatStat, shortStat, nameStatus, summaryLines, countLines, isBinary, paint, ZERO };
});
