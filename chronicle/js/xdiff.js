/* CHRONICLE - xdiff.js : line diff and three-way merge, a from-scratch re-implementation of the algorithms in Git's xdiff library.
 *  - Myers O(ND) diff with the same divide-and-conquer split, the same "too costly" heuristics, the same pre-pass that discards
 *    lines which cannot match, and the same group-sliding clean-up (with Git's indent heuristic) as Git, so the output is
 *    byte for byte what `git diff --diff-algorithm=myers` prints.
 *  - Patience and histogram diff.
 *  - Unified output with Git's hunk-merging rule, @@ headers, function-name context and "\ No newline at end of file".
 *  - xdl_merge: three-way merge with conflict hunks, "zealous" refinement and Git's conflict marker format.
 *
 * All text here is a "binary string" (one char per byte; see bytes.js bin/unbin) so that lines compare and hash quickly and
 * invalid UTF-8 survives untouched. Records are lines INCLUDING their "\n"; "foo" and "foo\n" are different records, like in Git. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Chron = root.Chron || {}; root.Chron.xdiff = factory(); }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const MAX_COST_MIN = 256, HEUR_MIN_COST = 256, SNAKE_CNT = 20, K_HEUR = 4, MAX_EQLIMIT = 1024, SIMSCAN_WINDOW = 100, KPDIS_RUN = 4;
  const LINE_MAX = 2147483647;

  function splitLines(s) {
    const out = []; let p = 0; const n = s.length;
    while (p < n) { let q = s.indexOf('\n', p); if (q < 0) q = n - 1; out.push(s.slice(p, q + 1)); p = q + 1; }
    return out;
  }
  const bogosqrt = (n) => { let i = 1; for (; n > 0; n >>= 2) i <<= 1; return i; };

  // ---------------------------------------------------------------- preparation (xprepare.c)
  /** Classify records of both files into equivalence classes; returns the two file descriptors used by every algorithm. */
  function prepare(recs1, recs2, optimize) { // optimize: true = trim + cleanup, 'trim' = only trim the common head and tail
    const cls = new Map(), len1 = [], len2 = [];
    const side = (recs, lens) => {
      const ha = new Int32Array(recs.length);
      for (let i = 0; i < recs.length; i++) { let id = cls.get(recs[i]); if (id === undefined) { id = len1.length; cls.set(recs[i], id); len1.push(0); len2.push(0); } lens[id]++; ha[i] = id; }
      return ha;
    };
    const mk = (recs, ha) => ({ recs, ha, nrec: recs.length, rchg: new Uint8Array(recs.length + 2), rindex: null, rha: null, nreff: 0, dstart: 0, dend: recs.length - 1 });
    const f1 = mk(recs1, side(recs1, len1)), f2 = mk(recs2, side(recs2, len2));
    f1.cls = f2.cls = null;
    if (optimize) { trimEnds(f1, f2); if (optimize !== 'trim') cleanupRecords(f1, f2, len1, len2); }
    return { xdf1: f1, xdf2: f2 };
  }
  function trimEnds(f1, f2) {
    const lim0 = Math.min(f1.nrec, f2.nrec); let i = 0;
    while (i < lim0 && f1.ha[i] === f2.ha[i]) i++;
    f1.dstart = f2.dstart = i;
    let lim = lim0 - i, j = 0;
    while (j < lim && f1.ha[f1.nrec - 1 - j] === f2.ha[f2.nrec - 1 - j]) j++;
    f1.dend = f1.nrec - j - 1; f2.dend = f2.nrec - j - 1;
  }
  function cleanMmatch(dis, i, s, e) {
    if (i - s > SIMSCAN_WINDOW) s = i - SIMSCAN_WINDOW;
    if (e - i > SIMSCAN_WINDOW) e = i + SIMSCAN_WINDOW;
    let r, rdis0 = 0, rpdis0 = 1, rdis1 = 0, rpdis1 = 1;
    for (r = 1; i - r >= s; r++) { if (!dis[i - r]) rdis0++; else if (dis[i - r] === 2) rpdis0++; else break; }
    if (rdis0 === 0) return false;
    for (r = 1; i + r <= e; r++) { if (!dis[i + r]) rdis1++; else if (dis[i + r] === 2) rpdis1++; else break; }
    if (rdis1 === 0) return false;
    rdis1 += rdis0; rpdis1 += rpdis0;
    return rpdis1 * KPDIS_RUN < rpdis1 + rdis1;
  }
  function cleanupRecords(f1, f2, len1, len2) {
    const dis1 = new Uint8Array(f1.nrec + 1), dis2 = new Uint8Array(f2.nrec + 1);
    let mlim = Math.min(bogosqrt(f1.nrec), MAX_EQLIMIT);
    for (let i = f1.dstart; i <= f1.dend; i++) { const nm = len2[f1.ha[i]]; dis1[i] = nm === 0 ? 0 : nm >= mlim ? 2 : 1; }
    mlim = Math.min(bogosqrt(f2.nrec), MAX_EQLIMIT);
    for (let i = f2.dstart; i <= f2.dend; i++) { const nm = len1[f2.ha[i]]; dis2[i] = nm === 0 ? 0 : nm >= mlim ? 2 : 1; }
    for (const [f, dis] of [[f1, dis1], [f2, dis2]]) {
      const rindex = [], rha = [];
      for (let i = f.dstart; i <= f.dend; i++) {
        if (dis[i] === 1 || (dis[i] === 2 && !cleanMmatch(dis, i, f.dstart, f.dend))) { rindex.push(i); rha.push(f.ha[i]); } else f.rchg[i + 1] = 1;
      }
      f.rindex = Int32Array.from(rindex); f.rha = Int32Array.from(rha); f.nreff = rindex.length;
    }
  }

  // ---------------------------------------------------------------- Myers (xdiffi.c)
  function split(ha1, off1, lim1, ha2, off2, lim2, kv, fb, bb, needMin, spl, env) {
    const dmin = off1 - lim2, dmax = lim1 - off2, fmid = off1 - off2, bmid = lim1 - lim2, odd = (fmid - bmid) & 1;
    let fmin = fmid, fmax = fmid, bmin = bmid, bmax = bmid;
    kv[fb + fmid] = off1; kv[bb + bmid] = lim1;
    for (let ec = 1; ; ec++) {
      let gotSnake = false;
      if (fmin > dmin) kv[fb + --fmin - 1] = -1; else ++fmin;
      if (fmax < dmax) kv[fb + ++fmax + 1] = -1; else --fmax;
      for (let d = fmax; d >= fmin; d -= 2) {
        let i1 = kv[fb + d - 1] >= kv[fb + d + 1] ? kv[fb + d - 1] + 1 : kv[fb + d + 1];
        const prev1 = i1; let i2 = i1 - d;
        while (i1 < lim1 && i2 < lim2 && ha1[i1] === ha2[i2]) { i1++; i2++; }
        if (i1 - prev1 > env.snake) gotSnake = true;
        kv[fb + d] = i1;
        if (odd && bmin <= d && d <= bmax && kv[bb + d] <= i1) { spl.i1 = i1; spl.i2 = i2; spl.minLo = spl.minHi = true; return ec; }
      }
      if (bmin > dmin) kv[bb + --bmin - 1] = LINE_MAX; else ++bmin;
      if (bmax < dmax) kv[bb + ++bmax + 1] = LINE_MAX; else --bmax;
      for (let d = bmax; d >= bmin; d -= 2) {
        let i1 = kv[bb + d - 1] < kv[bb + d + 1] ? kv[bb + d - 1] : kv[bb + d + 1] - 1;
        const prev1 = i1; let i2 = i1 - d;
        while (i1 > off1 && i2 > off2 && ha1[i1 - 1] === ha2[i2 - 1]) { i1--; i2--; }
        if (prev1 - i1 > env.snake) gotSnake = true;
        kv[bb + d] = i1;
        if (!odd && fmin <= d && d <= fmax && i1 <= kv[fb + d]) { spl.i1 = i1; spl.i2 = i2; spl.minLo = spl.minHi = true; return ec; }
      }
      if (needMin) continue;
      if (gotSnake && ec > env.heurMin) {
        let best = 0;
        for (let d = fmax; d >= fmin; d -= 2) {
          const dd = d > fmid ? d - fmid : fmid - d, i1 = kv[fb + d], i2 = i1 - d, v = (i1 - off1) + (i2 - off2) - dd;
          if (v > K_HEUR * ec && v > best && off1 + env.snake <= i1 && i1 < lim1 && off2 + env.snake <= i2 && i2 < lim2) {
            for (let k = 1; ha1[i1 - k] === ha2[i2 - k]; k++) if (k === env.snake) { best = v; spl.i1 = i1; spl.i2 = i2; break; }
          }
        }
        if (best > 0) { spl.minLo = true; spl.minHi = false; return ec; }
        best = 0;
        for (let d = bmax; d >= bmin; d -= 2) {
          const dd = d > bmid ? d - bmid : bmid - d, i1 = kv[bb + d], i2 = i1 - d, v = (lim1 - i1) + (lim2 - i2) - dd;
          if (v > K_HEUR * ec && v > best && off1 < i1 && i1 <= lim1 - env.snake && off2 < i2 && i2 <= lim2 - env.snake) {
            for (let k = 0; ha1[i1 + k] === ha2[i2 + k]; k++) if (k === env.snake - 1) { best = v; spl.i1 = i1; spl.i2 = i2; break; }
          }
        }
        if (best > 0) { spl.minLo = false; spl.minHi = true; return ec; }
      }
      if (ec >= env.mxcost) {
        let fbest = -1, fbest1 = -1;
        for (let d = fmax; d >= fmin; d -= 2) {
          let i1 = Math.min(kv[fb + d], lim1), i2 = i1 - d;
          if (lim2 < i2) { i1 = lim2 + d; i2 = lim2; }
          if (fbest < i1 + i2) { fbest = i1 + i2; fbest1 = i1; }
        }
        let bbest = LINE_MAX, bbest1 = LINE_MAX;
        for (let d = bmax; d >= bmin; d -= 2) {
          let i1 = Math.max(off1, kv[bb + d]), i2 = i1 - d;
          if (i2 < off2) { i1 = off2 + d; i2 = off2; }
          if (i1 + i2 < bbest) { bbest = i1 + i2; bbest1 = i1; }
        }
        if ((lim1 + lim2) - bbest < fbest - (off1 + off2)) { spl.i1 = fbest1; spl.i2 = fbest - fbest1; spl.minLo = true; spl.minHi = false; }
        else { spl.i1 = bbest1; spl.i2 = bbest - bbest1; spl.minLo = false; spl.minHi = true; }
        return ec;
      }
    }
  }
  function recsCmp(f1, off1, lim1, f2, off2, lim2, kv, fb, bb, needMin, env) {
    const ha1 = f1.rha, ha2 = f2.rha;
    while (off1 < lim1 && off2 < lim2 && ha1[off1] === ha2[off2]) { off1++; off2++; }
    while (off1 < lim1 && off2 < lim2 && ha1[lim1 - 1] === ha2[lim2 - 1]) { lim1--; lim2--; }
    if (off1 === lim1) { for (; off2 < lim2; off2++) f2.rchg[f2.rindex[off2] + 1] = 1; }
    else if (off2 === lim2) { for (; off1 < lim1; off1++) f1.rchg[f1.rindex[off1] + 1] = 1; }
    else {
      const spl = { i1: 0, i2: 0, minLo: false, minHi: false };
      split(ha1, off1, lim1, ha2, off2, lim2, kv, fb, bb, needMin, spl, env);
      recsCmp(f1, off1, spl.i1, f2, off2, spl.i2, kv, fb, bb, spl.minLo, env);
      recsCmp(f1, spl.i1, lim1, f2, spl.i2, lim2, kv, fb, bb, spl.minHi, env);
    }
  }
  function myers(env, needMin) {
    const f1 = env.xdf1, f2 = env.xdf2, ndiags = f1.nreff + f2.nreff + 3;
    const kv = new Int32Array(2 * ndiags + 2), fb = f2.nreff + 1, bb = ndiags + f2.nreff + 1;
    const e = { mxcost: Math.max(bogosqrt(ndiags), MAX_COST_MIN), snake: SNAKE_CNT, heurMin: HEUR_MIN_COST };
    recsCmp(f1, 0, f1.nreff, f2, 0, f2.nreff, kv, fb, bb, !!needMin, e);
  }

  // ---------------------------------------------------------------- patience (xpatience.c)
  function patience(env, line1, count1, line2, count2) {
    const f1 = env.xdf1, f2 = env.xdf2;
    if (!count1) { while (count2--) f2.rchg[line2++] = 1; return; } // rchg is stored offset by one: line L (1-based) is rchg[L]
    if (!count2) { while (count1--) f1.rchg[line1++] = 1; return; }
    // entries in order of first occurrence in file 1
    const map = new Map(); let hasMatches = false;
    for (let l = line1; l < line1 + count1; l++) { const k = f1.ha[l - 1]; let e = map.get(k); if (!e) { e = { l1: l, c1: 0, c2: 0, l2: 0 }; map.set(k, e); } e.c1++; }
    for (let l = line2; l < line2 + count2; l++) { const e = map.get(f2.ha[l - 1]); if (!e) continue; hasMatches = true; e.c2++; e.l2 = l; }
    if (!hasMatches) { while (count1--) f1.rchg[line1++] = 1; while (count2--) f2.rchg[line2++] = 1; return; }
    const seq = []; let longest = 0;
    for (const e of map.values()) {
      if (e.c1 !== 1 || e.c2 !== 1) continue;
      let left = -1, right = longest;
      while (left + 1 < right) { const mid = left + ((right - left) >> 1); if (seq[mid].l2 > e.l2) right = mid; else left = mid; }
      e.prev = left < 0 ? null : seq[left];
      const i = left + 1; seq[i] = e; if (i === longest) longest++;
    }
    if (!longest) { classic(env, line1, count1, line2, count2, 0); return; }
    let entry = seq[longest - 1]; entry.next = null;
    while (entry.prev) { entry.prev.next = entry; entry = entry.prev; }
    let first = entry;
    const end1 = line1 + count1, end2 = line2 + count2, match = (a, b) => f1.ha[a - 1] === f2.ha[b - 1];
    for (;;) {
      let next1, next2;
      if (first) { next1 = first.l1; next2 = first.l2; while (next1 > line1 && next2 > line2 && match(next1 - 1, next2 - 1)) { next1--; next2--; } }
      else { next1 = end1; next2 = end2; }
      while (line1 < next1 && line2 < next2 && match(line1, line2)) { line1++; line2++; }
      if (next1 > line1 || next2 > line2) patience(env, line1, next1 - line1, line2, next2 - line2);
      if (!first) return;
      while (first.next && first.next.l1 === first.l1 + 1 && first.next.l2 === first.l2 + 1) first = first.next;
      line1 = first.l1 + 1; line2 = first.l2 + 1; first = first.next;
    }
  }
  /** Run plain Myers on a sub-range and copy its change flags back (xdl_fall_back_diff). Lines are 1-based. */
  function classic(env, line1, count1, line2, count2, level) {
    const sub = prepare(env.xdf1.recs.slice(line1 - 1, line1 - 1 + count1), env.xdf2.recs.slice(line2 - 1, line2 - 1 + count2), true);
    myers(sub, false);
    env.xdf1.rchg.set(sub.xdf1.rchg.subarray(1, 1 + count1), line1);
    env.xdf2.rchg.set(sub.xdf2.rchg.subarray(1, 1 + count2), line2);
  }

  // ---------------------------------------------------------------- histogram (xhistogram.c)
  const hashbits = (n) => { let bits = 0, val = 1; while (val < n && bits < 32) { val <<= 1; bits++; } return bits || 1; };
  function histogram(env, line1, count1, line2, count2) {
    const f1 = env.xdf1, f2 = env.xdf2;
    for (;;) {
      if (count1 <= 0 && count2 <= 0) return;
      if (!count1) { while (count2--) f2.rchg[line2++] = 1; return; }
      if (!count2) { while (count1--) f1.rchg[line1++] = 1; return; }
      const lcs = findLcs(env, line1, count1, line2, count2);
      if (lcs === 'classic') { classic(env, line1, count1, line2, count2, 0); return; }
      if (lcs.begin1 === 0 && lcs.begin2 === 0) { while (count1--) f1.rchg[line1++] = 1; while (count2--) f2.rchg[line2++] = 1; return; }
      histogram(env, line1, lcs.begin1 - line1, line2, lcs.begin2 - line2);
      const e1 = line1 + count1 - 1, e2 = line2 + count2 - 1;
      count1 = e1 - lcs.end1; line1 = lcs.end1 + 1; count2 = e2 - lcs.end2; line2 = lcs.end2 + 1;
    }
  }
  function findLcs(env, line1, count1, line2, count2) {
    const ha1 = env.xdf1.ha, ha2 = env.xdf2.ha, bits = hashbits(count1), size = 1 << bits, maxChain = 64;
    const records = new Array(size).fill(null), lineMap = new Array(count1), nextPtrs = new Int32Array(count1 + 1), shift = line1;
    const H = (ha) => (Math.imul(ha, 0x9e370001) >>> (32 - bits));
    const end1 = line1 + count1 - 1, end2 = line2 + count2 - 1;
    const eq = (a, b) => ha1[a - 1] === ha2[b - 1], eq11 = (a, b) => ha1[a - 1] === ha1[b - 1];
    for (let ptr = end1; line1 <= ptr; ptr--) {
      const tbl = H(ha1[ptr - 1]); let rec = records[tbl], chain = 0, found = false;
      while (rec) {
        if (eq11(rec.ptr, ptr)) { nextPtrs[ptr - shift] = rec.ptr; rec.ptr = ptr; rec.cnt++; lineMap[ptr - shift] = rec; found = true; break; }
        rec = rec.next; chain++;
      }
      if (found) continue;
      if (chain === maxChain) return 'classic';
      rec = { ptr, cnt: 1, next: records[tbl] }; records[tbl] = rec; lineMap[ptr - shift] = rec;
    }
    const lcs = { begin1: 0, begin2: 0, end1: 0, end2: 0 };
    let cnt = maxChain + 1, hasCommon = false;
    const CNT = (p) => lineMap[p - shift].cnt;
    for (let b = line2; b <= end2;) {
      let bNext = b + 1;
      for (let rec = records[H(ha2[b - 1])]; rec; rec = rec.next) {
        if (rec.cnt > cnt) { if (!hasCommon) hasCommon = eq(rec.ptr, b); continue; }
        let as = rec.ptr;
        if (!eq(as, b)) continue;
        hasCommon = true;
        for (;;) {
          let shouldBreak = false, np = nextPtrs[as - shift], bs = b, ae = as, be = bs, rc = rec.cnt;
          while (line1 < as && line2 < bs && eq(as - 1, bs - 1)) { as--; bs--; if (1 < rc) rc = Math.min(rc, CNT(as)); }
          while (ae < end1 && be < end2 && eq(ae + 1, be + 1)) { ae++; be++; if (1 < rc) rc = Math.min(rc, CNT(ae)); }
          if (bNext <= be) bNext = be + 1;
          if (lcs.end1 - lcs.begin1 < ae - as || rc < cnt) { lcs.begin1 = as; lcs.begin2 = bs; lcs.end1 = ae; lcs.end2 = be; cnt = rc; }
          if (np === 0) break;
          while (np <= ae) { np = nextPtrs[np - shift]; if (np === 0) { shouldBreak = true; break; } }
          if (shouldBreak) break;
          as = np;
        }
      }
      b = bNext;
    }
    if (hasCommon && maxChain < cnt) return 'classic';
    return lcs;
  }

  // ---------------------------------------------------------------- group sliding and the indent heuristic (xdl_change_compact)
  const INDENT_MAX_SLIDING = 100;
  function getIndent(rec) {
    let ret = 0;
    for (let i = 0; i < rec.length; i++) {
      const c = rec.charCodeAt(i);
      if (!(c === 32 || (c >= 9 && c <= 13))) return ret;
      if (c === 32) ret += 1; else if (c === 9) ret += 8 - ret % 8;
      if (ret >= 200) return 200;
    }
    return -1;
  }
  function measureSplit(f, split) {
    const m = {};
    if (split >= f.nrec) { m.eof = 1; m.indent = -1; } else { m.eof = 0; m.indent = getIndent(f.recs[split]); }
    m.preBlank = 0; m.preIndent = -1;
    for (let i = split - 1; i >= 0; i--) { m.preIndent = getIndent(f.recs[i]); if (m.preIndent !== -1) break; m.preBlank++; if (m.preBlank === 20) { m.preIndent = 0; break; } }
    m.postBlank = 0; m.postIndent = -1;
    for (let i = split + 1; i < f.nrec; i++) { m.postIndent = getIndent(f.recs[i]); if (m.postIndent !== -1) break; m.postBlank++; if (m.postBlank === 20) { m.postIndent = 0; break; } }
    return m;
  }
  function scoreAdd(m, s) {
    if (m.preIndent === -1 && m.preBlank === 0) s.penalty += 1;
    if (m.eof) s.penalty += 21;
    const postBlank = m.indent === -1 ? 1 + m.postBlank : 0, totalBlank = m.preBlank + postBlank;
    s.penalty += -30 * totalBlank; s.penalty += 6 * postBlank;
    const indent = m.indent !== -1 ? m.indent : m.postIndent, anyBlanks = totalBlank !== 0;
    s.indent += indent;
    if (indent === -1) { /* end of file */ }
    else if (m.preIndent === -1) { /* no predecessor */ }
    else if (indent > m.preIndent) s.penalty += anyBlanks ? 10 : -4;
    else if (indent === m.preIndent) { /* same level */ }
    else if (m.postIndent !== -1 && m.postIndent > indent) s.penalty += anyBlanks ? 17 : 24;
    else s.penalty += anyBlanks ? 17 : 23;
  }
  const scoreCmp = (a, b) => 60 * ((a.indent > b.indent) - (a.indent < b.indent)) + (a.penalty - b.penalty);

  function changeCompact(f, fo, useIndent) {
    const R = f.rchg, RO = fo.rchg, ha = f.ha; // rchg index x is at R[x + 1]
    const chg = (a, x) => a[x + 1];
    const g = { start: 0, end: 0 }, go = { start: 0, end: 0 };
    const init = (ff, gg) => { gg.start = gg.end = 0; while (chg(ff.rchg, gg.end)) gg.end++; };
    init(f, g); init(fo, go);
    const next = (ff, gg) => { if (gg.end === ff.nrec) return -1; gg.start = gg.end + 1; for (gg.end = gg.start; chg(ff.rchg, gg.end); gg.end++); return 0; };
    const prevG = (ff, gg) => { if (gg.start === 0) return -1; gg.end = gg.start - 1; for (gg.start = gg.end; chg(ff.rchg, gg.start - 1); gg.start--); return 0; };
    const slideDown = () => { if (g.end < f.nrec && ha[g.start] === ha[g.end]) { R[g.start++ + 1] = 0; R[g.end++ + 1] = 1; while (chg(R, g.end)) g.end++; return 0; } return -1; };
    const slideUp = () => { if (g.start > 0 && ha[g.start - 1] === ha[g.end - 1]) { R[--g.start + 1] = 1; R[--g.end + 1] = 0; while (chg(R, g.start - 1)) g.start--; return 0; } return -1; };
    for (;;) {
      if (g.end !== g.start) {
        let groupsize, earliestEnd, endMatchingOther;
        do {
          groupsize = g.end - g.start; endMatchingOther = -1;
          while (!slideUp()) prevG(fo, go);
          earliestEnd = g.end;
          if (go.end > go.start) endMatchingOther = g.end;
          for (;;) {
            if (slideDown()) break;
            next(fo, go);
            if (go.end > go.start) endMatchingOther = g.end;
          }
        } while (groupsize !== g.end - g.start);
        if (g.end === earliestEnd) { /* no shifting possible */ }
        else if (endMatchingOther !== -1) {
          while (go.end === go.start) { slideUp(); prevG(fo, go); }
        } else if (useIndent) {
          let shift = earliestEnd, best = null, bestShift = -1;
          if (g.end - groupsize - 1 > shift) shift = g.end - groupsize - 1;
          if (g.end - INDENT_MAX_SLIDING > shift) shift = g.end - INDENT_MAX_SLIDING;
          for (; shift <= g.end; shift++) {
            const sc = { indent: 0, penalty: 0 };
            scoreAdd(measureSplit(f, shift), sc); scoreAdd(measureSplit(f, shift - groupsize), sc);
            if (bestShift === -1 || scoreCmp(sc, best) <= 0) { best = sc; bestShift = shift; }
          }
          while (g.end > bestShift) { slideUp(); prevG(fo, go); }
        }
      }
      if (next(f, g)) break;
      next(fo, go);
    }
  }

  function buildScript(env) {
    const f1 = env.xdf1, f2 = env.xdf2, cs = [];
    let i1 = f1.nrec, i2 = f2.nrec;
    for (; i1 >= 0 || i2 >= 0; i1--, i2--) {
      if (f1.rchg[i1] || f2.rchg[i2]) { // rchg[x - 1] in C = [x] here
        let l1 = i1, l2 = i2;
        while (f1.rchg[i1]) i1--;
        while (f2.rchg[i2]) i2--;
        cs.push({ i1, i2, chg1: l1 - i1, chg2: l2 - i2 });
      }
    }
    return cs.reverse();
  }

  /** Diff two arrays of records. opts: {algorithm: 'myers'|'patience'|'histogram'|'minimal', indent: bool (Git's diff default is true)}.
   *  Returns {script:[{i1,i2,chg1,chg2}], env}. */
  function diffRecords(recs1, recs2, opts) {
    opts = opts || {};
    const algo = opts.algorithm || 'myers';
    const env = prepare(recs1, recs2, algo === 'myers' || algo === 'minimal');
    if (algo === 'myers' || algo === 'minimal') myers(env, algo === 'minimal');
    else if (algo === 'patience') patience(env, 1, env.xdf1.nrec, 1, env.xdf2.nrec);
    else if (algo === 'histogram') histogram(env, 1, env.xdf1.nrec, 1, env.xdf2.nrec);
    else throw new Error('unknown diff algorithm ' + algo);
    changeCompact(env.xdf1, env.xdf2, !!opts.indent);
    changeCompact(env.xdf2, env.xdf1, !!opts.indent);
    return { script: buildScript(env), env };
  }

  // ---------------------------------------------------------------- unified output (xemit.c)
  const isAlpha = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  /** Git's default "function name" rule: a line that starts with a letter, "_" or "$". */
  function defaultFunc(rec) {
    if (rec.length > 0) {
      const c = rec.charCodeAt(0);
      if (isAlpha(c) || c === 95 || c === 36) {
        let len = Math.min(rec.length, 80);
        while (len > 0 && ' \t\n\r'.indexOf(rec[len - 1]) >= 0) len--;
        return rec.slice(0, len);
      }
    }
    return null;
  }
  /** Unified diff hunks (no file headers) between two binary strings. opts: {context: 3, algorithm, indent (default true), funcname (default true)} */
  function unified(a, b, opts) {
    opts = opts || {};
    const r1 = splitLines(a), r2 = splitLines(b);
    const d = diffRecords(r1, r2, { algorithm: opts.algorithm, indent: opts.indent !== false });
    return emit(r1, r2, d.script, opts);
  }
  function emit(r1, r2, script, opts) {
    const ctx = opts.context === undefined ? 3 : opts.context, maxCommon = 2 * ctx + (opts.interhunk || 0), out = [];
    let funcText = '', funcPrev = -1;
    const putLine = (prefix, rec) => { out.push(prefix + rec); if (rec.length && rec[rec.length - 1] !== '\n') out.push('\n\\ No newline at end of file\n'); };
    for (let ci = 0; ci < script.length;) {
      let ce = ci;
      while (ce + 1 < script.length && script[ce + 1].i1 - (script[ce].i1 + script[ce].chg1) <= maxCommon) ce++;
      const x = script[ci], xe = script[ce];
      const s1 = Math.max(x.i1 - ctx, 0), s2 = Math.max(x.i2 - ctx, 0);
      const e1 = Math.min(xe.i1 + xe.chg1 + ctx, r1.length), e2 = Math.min(xe.i2 + xe.chg2 + ctx, r2.length);
      if (opts.funcname !== false) {
        const start = s1 - 1; const step = start > funcPrev ? -1 : 1;
        for (let l = start; l !== funcPrev && l >= 0 && l < r1.length; l += step) { const f = defaultFunc(r1[l]); if (f !== null) { funcText = f; break; } }
        funcPrev = s1 - 1;
      }
      const c1 = e1 - s1, c2 = e2 - s2;
      out.push('@@ -' + (c1 ? s1 + 1 : s1) + (c1 !== 1 ? ',' + c1 : '') + ' +' + (c2 ? s2 + 1 : s2) + (c2 !== 1 ? ',' + c2 : '') + ' @@' + (funcText && opts.funcname !== false ? ' ' + funcText : '') + '\n');
      let p1 = s1;
      for (let k = ci; k <= ce; k++) {
        const c = script[k];
        for (; p1 < c.i1; p1++) putLine(' ', r1[p1]);
        for (let i = 0; i < c.chg1; i++) putLine('-', r1[c.i1 + i]);
        for (let i = 0; i < c.chg2; i++) putLine('+', r2[c.i2 + i]);
        p1 = c.i1 + c.chg1;
      }
      for (; p1 < e1; p1++) putLine(' ', r1[p1]);
      ci = ce + 1;
    }
    return out.join('');
  }
  /** Apply the hunks of a unified diff (the text after the ---/+++ lines) to src; returns the new text, or null if a hunk does not apply exactly. */
  function applyHunks(src, patch) {
    const lines = splitLines(src), pl = splitLines(patch), out = []; let pos = 0, i = 0;
    while (i < pl.length) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(pl[i]);
      if (!m) { i++; continue; }
      let start = +m[1]; if ((m[2] === undefined ? 1 : +m[2]) === 0) start++;
      start--; while (pos < start) { if (pos >= lines.length) return null; out.push(lines[pos++]); }
      i++;
      while (i < pl.length && !pl[i].startsWith('@@ ')) {
        const t = pl[i][0]; let body = pl[i].slice(1);
        if (t === '\\') { i++; continue; }
        if (pl[i + 1] && pl[i + 1][0] === '\\' && body.endsWith('\n')) body = body.slice(0, -1);
        if (t === ' ') { if (lines[pos] !== body) return null; out.push(lines[pos++]); }
        else if (t === '-') { if (lines[pos] !== body) return null; pos++; }
        else if (t === '+') out.push(body);
        i++;
      }
    }
    while (pos < lines.length) out.push(lines[pos++]);
    return out.join('');
  }

  // ---------------------------------------------------------------- three-way merge (xmerge.c)
  const LEVEL = { minimal: 0, eager: 1, zealous: 2, zealousAlnum: 3 };
  const isAlnum = (c) => (c >= 48 && c <= 57) || isAlpha(c);
  function isEolCrlf(recs, i) {
    const n = recs.length;
    if (i < n - 1) { const s = recs[i]; return s.length > 1 && s[s.length - 2] === '\r' ? 1 : 0; }
    if (!n) return -1;
    const s = recs[i];
    if (s.length && s[s.length - 1] === '\n') return s.length > 1 && s[s.length - 2] === '\r' ? 1 : 0;
    if (!i) return -1;
    const p = recs[i - 1]; return p.length > 1 && p[p.length - 2] === '\r' ? 1 : 0;
  }
  function isCrNeeded(e1, e2, m) {
    let needs = isEolCrlf(e1.xdf2.recs, m.i1 ? m.i1 - 1 : 0);
    if (needs) needs = isEolCrlf(e2.xdf2.recs, m.i2 ? m.i2 - 1 : 0);
    if (needs) needs = isEolCrlf(e1.xdf1.recs, m.i0 ? m.i0 - 1 : 0);
    return needs < 0 ? 0 : needs;
  }
  function recsCopy(recs, i, count, needsCr, addNl) {
    if (count < 1) return '';
    let s = recs.slice(i, i + count).join('');
    if (addNl) { const last = recs[i + count - 1]; if (last.length === 0 || last[last.length - 1] !== '\n') s += needsCr ? '\r\n' : '\n'; }
    return s;
  }
  function appendMerge(list, mode, i0, chg0, i1, chg1, i2, chg2) {
    const m = list[list.length - 1];
    if (m && (i1 <= m.i1 + m.chg1 || i2 <= m.i2 + m.chg2)) {
      if (mode !== m.mode) m.mode = 0;
      m.chg0 = i0 + chg0 - m.i0; m.chg1 = i1 + chg1 - m.i1; m.chg2 = i2 + chg2 - m.i2;
    } else list.push({ mode, i0, chg0, i1, chg1, i2, chg2 });
  }
  function mergeCmpLines(e1, i1, e2, i2, n) { for (let i = 0; i < n; i++) if (e1.xdf2.recs[i1 + i] !== e2.xdf2.recs[i2 + i]) return -1; return 0; }

  function doMerge(e1, s1, e2, s2, o) {
    let level = o.level; const style = o.style;
    if (style === 'diff3' && level > LEVEL.eager) level = LEVEL.eager;
    const list = []; let a = 0, b = 0;
    while (a < s1.length && b < s2.length) {
      const x1 = s1[a], x2 = s2[b];
      if (x1.i1 + x1.chg1 < x2.i1) {
        appendMerge(list, 1, x1.i1, x1.chg1, x1.i2, x1.chg2, x2.i2 - x2.i1 + x1.i1, x1.chg1); a++; continue;
      }
      if (x2.i1 + x2.chg1 < x1.i1) {
        appendMerge(list, 2, x2.i1, x2.chg1, x1.i2 - x1.i1 + x2.i1, x2.chg1, x2.i2, x2.chg2); b++; continue;
      }
      if (level === LEVEL.minimal || x1.i1 !== x2.i1 || x1.chg1 !== x2.chg1 || x1.chg2 !== x2.chg2 || mergeCmpLines(e1, x1.i2, e2, x2.i2, x1.chg2)) {
        const off = x1.i1 - x2.i1, ffo = off + x1.chg1 - x2.chg1;
        let i0 = x1.i1, i1 = x1.i2, i2 = x2.i2;
        if (off > 0) { i0 -= off; i1 -= off; } else i2 += off;
        let chg0 = x1.i1 + x1.chg1 - i0, chg1 = x1.i2 + x1.chg2 - i1, chg2 = x2.i2 + x2.chg2 - i2;
        if (ffo < 0) { chg0 -= ffo; chg1 -= ffo; } else chg2 += ffo;
        appendMerge(list, 0, i0, chg0, i1, chg1, i2, chg2);
      }
      const end1 = x1.i1 + x1.chg1, end2 = x2.i1 + x2.chg1;
      if (end1 >= end2) b++;
      if (end2 >= end1) a++;
    }
    for (; a < s1.length; a++) { const x = s1[a]; appendMerge(list, 1, x.i1, x.chg1, x.i2, x.chg2, x.i1 + e2.xdf2.nrec - e2.xdf1.nrec, x.chg1); }
    for (; b < s2.length; b++) { const x = s2[b]; appendMerge(list, 2, x.i1, x.chg1, x.i1 + e1.xdf2.nrec - e1.xdf1.nrec, x.chg1, x.i2, x.chg2); }
    let changes = list;
    if (level >= LEVEL.zealous) {
      changes = refineConflicts(e1, e2, changes, o);
      changes = simplifyNonConflicts(e1, changes, level > LEVEL.zealous);
    }
    return fillMerge(e1, e2, changes, o);
  }
  function refineConflicts(e1, e2, list, o) {
    const out = [];
    for (const m of list) {
      if (m.mode || m.chg1 === 0 || m.chg2 === 0) { out.push(m); continue; }
      const b1 = m.i1, b2 = m.i2;
      const t1 = e1.xdf2.recs.slice(b1, b1 + m.chg1), t2 = e2.xdf2.recs.slice(b2, b2 + m.chg2);
      const d = diffRecords(t1, t2, { algorithm: o.algorithm, indent: false });
      if (!d.script.length) { out.push(m); continue; }
      d.script.forEach((x, k) => {
        if (k === 0) { m.i1 = x.i1 + b1; m.chg1 = x.chg1; m.i2 = x.i2 + b2; m.chg2 = x.chg2; out.push(m); }
        else out.push({ mode: 0, i0: 0, chg0: 0, i1: x.i1 + b1, chg1: x.chg1, i2: x.i2 + b2, chg2: x.chg2 });
      });
    }
    return out;
  }
  function simplifyNonConflicts(e1, list, ifNoAlnum) {
    const recs = e1.xdf2.recs, out = [];
    const hasAlnum = (i, n) => { for (; n > 0; n--, i++) { const s = recs[i]; for (let k = 0; k < s.length; k++) if (isAlnum(s.charCodeAt(k))) return true; } return false; };
    let m = list[0]; if (!m) return list;
    out.push(m);
    for (let k = 1; k < list.length;) {
      const nx = list[k], begin = m.i1 + m.chg1, end = nx.i1;
      if (m.mode !== 0 || nx.mode !== 0 || (end - begin > 3 && (!ifNoAlnum || hasAlnum(begin, end - begin)))) { m = nx; out.push(m); k++; }
      else { m.chg1 = nx.i1 + nx.chg1 - m.i1; m.chg2 = nx.i2 + nx.chg2 - m.i2; k++; }
    }
    return out;
  }
  function fillMerge(e1, e2, changes, o) {
    const r1 = e1.xdf2.recs, r2 = e2.xdf2.recs, rb = e1.xdf1.recs, size = o.markerSize > 0 ? o.markerSize : 7;
    const mk = (ch, name) => ch.repeat(size) + (name ? ' ' + name : '');
    let out = '', i = 0, conflicts = 0;
    for (const m of changes) {
      if (o.favor && !m.mode) m.mode = o.favor === 'ours' ? 1 : o.favor === 'theirs' ? 2 : 3;
      if (m.mode === 0) {
        conflicts++;
        const cr = isCrNeeded(e1, e2, m), eol = cr ? '\r\n' : '\n';
        out += recsCopy(r1, i, m.i1 - i, 0, 0);
        out += mk('<', o.label1) + eol + recsCopy(r1, m.i1, m.chg1, cr, true);
        if (o.style === 'diff3') out += mk('|', o.labelBase) + eol + recsCopy(rb, m.i0, m.chg0, cr, true);
        out += mk('=', '') + eol + recsCopy(r2, m.i2, m.chg2, cr, true) + mk('>', o.label2) + eol;
      } else if (m.mode & 3) {
        out += recsCopy(r1, i, m.i1 - i, 0, 0);
        if (m.mode & 1) out += recsCopy(r1, m.i1, m.chg1, isCrNeeded(e1, e2, m), m.mode & 2);
        if (m.mode & 2) out += recsCopy(r2, m.i2, m.chg2, 0, 0);
      } else continue;
      i = m.i1 + m.chg1;
    }
    return { text: out + recsCopy(r1, i, r1.length - i, 0, 0), conflicts };
  }

  /** Three-way merge of binary strings, like `git merge-file -p ours base theirs`.
   *  opts: {label1, label2, labelBase, level: 'zealousAlnum' (merge-file's default) | 'zealous' (what `git merge` uses) | 'eager' | 'minimal', style: 'merge'|'diff3',
   *  markerSize: 7, favor: 'ours'|'theirs'|'union', algorithm}.  Returns {text, conflicts, clean}. */
  function merge3(ours, base, theirs, opts) {
    const o = Object.assign({ level: 'zealousAlnum', style: 'merge', markerSize: 7, algorithm: 'myers' }, opts || {});
    o.level = typeof o.level === 'string' ? LEVEL[o.level] : o.level;
    const e1d = diffRecords(splitLines(base), splitLines(ours), { algorithm: o.algorithm }), e2d = diffRecords(splitLines(base), splitLines(theirs), { algorithm: o.algorithm });
    if (!e1d.script.length) return { text: theirs, conflicts: 0, clean: true };
    if (!e2d.script.length) return { text: ours, conflicts: 0, clean: true };
    const r = doMerge(e1d.env, e1d.script, e2d.env, e2d.script, o);
    return { text: r.text, conflicts: r.conflicts, clean: r.conflicts === 0 };
  }

  return { splitLines, diffRecords, unified, emit, applyHunks, merge3, LEVEL, defaultFunc };
});
