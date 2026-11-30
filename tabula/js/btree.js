/* TABULA - btree.js : B+tree indexes stored on 4 KB pages.
 *
 * Leaf entries are (key tuple, rid) sorted by key then rid, so every entry is unique even for non-unique indexes. Internal nodes hold
 * separator entries (key, rid) and child page ids: child j holds entries e with sep[j-1] <= e < sep[j]. Leaves are doubly linked.
 * The root page id never changes (a root split moves the old root's content into two new pages and the root becomes the parent).
 *
 * Node page: header(24) | leaf: entry* where entry = key values + rid(u32 page, u16 slot)
 *                         | internal: child0(u32) then (separator entry, child u32)*
 * Splits are by bytes; a node under 25% full is merged with a sibling when the two fit in 85% of a page, otherwise they are rebalanced.
 * maxKeys (optional) caps entries per node so a tiny order (for the visualiser and the stress tests) behaves like a textbook B+tree.
 * All page changes happen inside the caller's mini-transaction, so each operation is one atomic group in the log.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./storage.js'), require('./values.js'), require('./heap.js'));
  else { root.Tabula = root.Tabula || {}; root.Tabula.btree = factory(root.Tabula.storage, root.Tabula.values, root.Tabula.heap); }
})(typeof window !== 'undefined' ? window : globalThis, function (S, V, H) {
  'use strict';
  const { PAGE, HDR, T_LEAF, T_INNER, O_N, O_NEXT, O_PREV } = S;
  const MAX_KEY_BYTES = 900;
  const MINB = Math.floor((PAGE - HDR) / 4), FILL_MERGE = Math.floor(PAGE * 0.85);

  const cmpEntry = (k1, r1, k2, r2) => { const c = V.cmpTuple(k1, k2); return c || (r1 - r2); };

  function readNode(f) {
    if (f.node && f.nodeVer === f.ver) return f.node;
    const d = f.data, dv = f.dv, type = d[0], n = dv.getUint16(O_N, true), leaf = type === T_LEAF;
    if (type !== T_LEAF && type !== T_INNER) throw new Error(`page ${f.id} is not a B+tree node (type ${type})`);
    const node = { id: f.id, leaf, keys: new Array(n), rids: new Array(n), children: leaf ? null : new Array(n + 1), next: dv.getUint32(O_NEXT, true), prev: dv.getUint32(O_PREV, true) };
    let off = HDR; node.ncols = d[1];
    if (!leaf) { node.children[0] = dv.getUint32(off, true); off += 4; }
    for (let i = 0; i < n; i++) {
      const key = new Array(node.ncols); off = V.decodeFrom(d, off, node.ncols, key); node.keys[i] = key;
      node.rids[i] = dv.getUint32(off, true) * 4096 + dv.getUint16(off + 4, true); off += 6;
      if (!leaf) { node.children[i + 1] = dv.getUint32(off, true); off += 4; }
    }
    f.node = node; f.nodeVer = f.ver; return node;
  }
  function nodeBytes(node, ncols) {
    let s = HDR + (node.leaf ? 0 : 4);
    for (let i = 0; i < node.keys.length; i++) s += V.sizeOfRow(node.keys[i]) + 6 + (node.leaf ? 0 : 4);
    return s;
  }
  function writeNode(m, id, node, ncols) {
    const f = m.page(id), d = f.data, dv = f.dv, n = node.keys.length;
    const size = nodeBytes(node, ncols); if (size > PAGE) throw new Error('B+tree node overflow (' + size + ' bytes)');
    d.fill(0); d[0] = node.leaf ? T_LEAF : T_INNER; d[1] = ncols; dv.setUint16(O_N, n, true);
    dv.setUint32(O_NEXT, node.next || 0, true); dv.setUint32(O_PREV, node.prev || 0, true);
    let off = HDR;
    if (!node.leaf) { dv.setUint32(off, node.children[0], true); off += 4; }
    for (let i = 0; i < n; i++) {
      off = V.encodeInto(d, off, node.keys[i]);
      const r = node.rids[i]; dv.setUint32(off, Math.floor(r / 4096), true); dv.setUint16(off + 4, r % 4096, true); off += 6;
      if (!node.leaf) { dv.setUint32(off, node.children[i + 1], true); off += 4; }
    }
    // keep pageLSN (bytes 4..8): it is not part of the diff
    node.id = id; node.ncols = ncols; f.nodeNext = node; f.node = node; f.nodeVer = f.ver; return f;
  }
  const clone = (n) => ({ id: n.id, leaf: n.leaf, ncols: n.ncols, keys: n.keys.slice(), rids: n.rids.slice(), children: n.children ? n.children.slice() : null, next: n.next, prev: n.prev });

  class BTree {
    /** opts: { ncols, unique, maxKeys, name } */
    constructor(pool, rootPage, opts) {
      opts = opts || {}; this.pool = pool; this.root = rootPage; this.ncols = opts.ncols || 1; this.unique = !!opts.unique; this.maxKeys = opts.maxKeys || 0; this.name = opts.name || '';
      this.events = []; this.onEvent = null;
    }
    static create(pool, m, opts) {
      const f = pool.alloc(m), tree = new BTree(pool, f.id, opts);
      writeNode(m, f.id, { leaf: true, keys: [], rids: [], children: null, next: 0, prev: 0 }, tree.ncols);
      return tree;
    }
    ev(type, a, b) { const e = { type, page: a, other: b }; this.events.push(e); if (this.onEvent) this.onEvent(e); }
    node(id) { return readNode(this.pool.fetch(id)); }
    fits(node, loose) {
      const n = node.keys.length;
      if (this.maxKeys && n > this.maxKeys) return false;
      return nodeBytes(node, this.ncols) <= (loose ? FILL_MERGE : PAGE);
    }
    under(node) { return this.maxKeys ? node.keys.length < Math.floor(this.maxKeys / 2) || node.keys.length === 0 : nodeBytes(node, this.ncols) < MINB; }

    // ------------------------------------------------------------------ search
    /** leaf and position of the first entry for which before(key, rid) is false (before is monotone: true...true false...false) */
    seek(before, trace) {
      let node = this.node(this.root);
      while (!node.leaf) {
        if (trace) trace.push(node.id);
        let lo = 0, hi = node.keys.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (before(node.keys[mid], node.rids[mid])) lo = mid + 1; else hi = mid; }
        node = this.node(node.children[lo]);
      }
      if (trace) trace.push(node.id);
      let lo = 0, hi = node.keys.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (before(node.keys[mid], node.rids[mid])) lo = mid + 1; else hi = mid; }
      return { node, pos: lo };
    }
    /** compare a key against a bound of 0..ncols values, looking only at the bound's columns */
    static cmpPrefix(key, bound) { for (let i = 0; i < bound.length; i++) { const c = V.cmp(key[i], bound[i]); if (c) return c; } return 0; }
    /**
     * Ascending (or descending) range scan. lo / hi are arrays of leading key columns (or null for open). Yields [key, rid].
     * loIncl / hiIncl choose >= vs > and <= vs <.
     */
    *range(lo, loIncl, hi, hiIncl, desc) {
      lo = lo && lo.length ? lo : null; hi = hi && hi.length ? hi : null;
      const beforeLo = lo ? (k) => { const c = BTree.cmpPrefix(k, lo); return loIncl ? c < 0 : c <= 0; } : () => false;
      const notAfterHi = hi ? (k) => { const c = BTree.cmpPrefix(k, hi); return hiIncl ? c <= 0 : c < 0; } : () => true;
      if (!desc) {
        let { node, pos } = this.seek(beforeLo);
        for (;;) {
          while (pos < node.keys.length) { const k = node.keys[pos]; if (!notAfterHi(k)) return; yield [k, node.rids[pos]]; pos++; }
          if (!node.next) return; node = this.node(node.next); pos = 0;
        }
      } else {
        let { node, pos } = this.seek(notAfterHi); pos--;
        for (;;) {
          while (pos >= 0) { const k = node.keys[pos]; if (beforeLo(k)) return; yield [k, node.rids[pos]]; pos--; }
          if (!node.prev) return; node = this.node(node.prev); pos = node.keys.length - 1;
        }
      }
    }
    *scanAll() { yield* this.range(null, true, null, true, false); }
    lookup(key) { const out = []; for (const [, rid] of this.range(key, true, key, true)) out.push(rid); return out; }
    has(key, rid) { const { node, pos } = this.seek((k, r) => cmpEntry(k, r, key, rid) < 0); return pos < node.keys.length && cmpEntry(node.keys[pos], node.rids[pos], key, rid) === 0; }
    first() { const { node, pos } = this.seek(() => false); return pos < node.keys.length ? [node.keys[pos], node.rids[pos]] : null; }
    last() { let node = this.node(this.root); while (!node.leaf) node = this.node(node.children[node.children.length - 1]); return node.keys.length ? [node.keys[node.keys.length - 1], node.rids[node.keys.length - 1]] : null; }
    /** page ids visited when searching for key (for the visualiser) */
    path(key) { const t = []; this.seek((k) => V.cmpTuple(k, key) < 0, t); return t; }
    get height() { let h = 1, node = this.node(this.root); while (!node.leaf) { node = this.node(node.children[0]); h++; } return h; }

    // ------------------------------------------------------------------ insert
    insert(m, key, rid) {
      if (V.sizeOfRow(key) > MAX_KEY_BYTES) throw new V.SqlError(`index key too large (${V.sizeOfRow(key)} bytes, limit ${MAX_KEY_BYTES})`, 0, 0, 'constraint');
      this.events = [];
      const path = []; let id = this.root, node = this.node(id);
      while (!node.leaf) {
        let lo = 0, hi = node.keys.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (cmpEntry(node.keys[mid], node.rids[mid], key, rid) <= 0) lo = mid + 1; else hi = mid; }
        path.push({ id, node, j: lo }); id = node.children[lo]; node = this.node(id);
      }
      let lo = 0, hi = node.keys.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cmpEntry(node.keys[mid], node.rids[mid], key, rid) < 0) lo = mid + 1; else hi = mid; }
      if (lo < node.keys.length && cmpEntry(node.keys[lo], node.rids[lo], key, rid) === 0) return false;
      const n = clone(node); n.keys.splice(lo, 0, key); n.rids.splice(lo, 0, rid);
      this.ev('insert', id);
      this.settle(m, id, n, path);
      return true;
    }
    /** write node n at id, splitting upward while it overflows */
    settle(m, id, n, path) {
      if (this.fits(n)) { writeNode(m, id, n, this.ncols); return; }
      // choose the split point by bytes (or count)
      const cnt = n.keys.length; let mid = cnt >> 1;
      if (!this.maxKeys) { let tot = 0; const sz = []; for (let i = 0; i < cnt; i++) { sz.push(V.sizeOfRow(n.keys[i]) + 6 + (n.leaf ? 0 : 4)); tot += sz[i]; } let acc = 0; mid = 0; while (mid < cnt - 1 && acc + sz[mid] <= tot / 2) { acc += sz[mid]; mid++; } if (mid < 1) mid = 1; }
      let left, right, upKey, upRid;
      if (n.leaf) {
        left = { leaf: true, keys: n.keys.slice(0, mid), rids: n.rids.slice(0, mid), children: null };
        right = { leaf: true, keys: n.keys.slice(mid), rids: n.rids.slice(mid), children: null };
        upKey = right.keys[0]; upRid = right.rids[0];
      } else {
        left = { leaf: false, keys: n.keys.slice(0, mid), rids: n.rids.slice(0, mid), children: n.children.slice(0, mid + 1) };
        right = { leaf: false, keys: n.keys.slice(mid + 1), rids: n.rids.slice(mid + 1), children: n.children.slice(mid + 1) };
        upKey = n.keys[mid]; upRid = n.rids[mid];
      }
      if (!path.length) { // splitting the root: its content moves to two new pages, the root becomes their parent
        const lf = this.pool.alloc(m), rf = this.pool.alloc(m);
        if (n.leaf) { left.next = rf.id; left.prev = 0; right.next = 0; right.prev = lf.id; } else { left.next = left.prev = right.next = right.prev = 0; }
        writeNode(m, lf.id, left, this.ncols); writeNode(m, rf.id, right, this.ncols);
        writeNode(m, id, { leaf: false, keys: [upKey], rids: [upRid], children: [lf.id, rf.id], next: 0, prev: 0 }, this.ncols);
        this.ev('rootsplit', id, rf.id); this.ev('newnode', lf.id); this.ev('newnode', rf.id);
        return;
      }
      const rf = this.pool.alloc(m);
      if (n.leaf) {
        left.prev = n.prev; left.next = rf.id; right.prev = id; right.next = n.next;
        if (n.next) { const nx = clone(this.node(n.next)); nx.prev = rf.id; writeNode(m, n.next, nx, this.ncols); }
      } else { left.next = left.prev = right.next = right.prev = 0; }
      writeNode(m, id, left, this.ncols); writeNode(m, rf.id, right, this.ncols);
      this.ev('split', id, rf.id); this.ev('newnode', rf.id);
      const par = path.pop(); const p = clone(par.node);
      p.keys.splice(par.j, 0, upKey); p.rids.splice(par.j, 0, upRid); p.children.splice(par.j + 1, 0, rf.id);
      this.settle(m, par.id, p, path);
    }

    // ------------------------------------------------------------------ delete
    delete(m, key, rid) {
      this.events = [];
      const path = []; let id = this.root, node = this.node(id);
      while (!node.leaf) {
        let lo = 0, hi = node.keys.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (cmpEntry(node.keys[mid], node.rids[mid], key, rid) <= 0) lo = mid + 1; else hi = mid; }
        path.push({ id, node, j: lo }); id = node.children[lo]; node = this.node(id);
      }
      let lo = 0, hi = node.keys.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cmpEntry(node.keys[mid], node.rids[mid], key, rid) < 0) lo = mid + 1; else hi = mid; }
      if (lo >= node.keys.length || cmpEntry(node.keys[lo], node.rids[lo], key, rid) !== 0) return false;
      const n = clone(node); n.keys.splice(lo, 1); n.rids.splice(lo, 1);
      this.ev('delete', id);
      writeNode(m, id, n, this.ncols);
      this.rebalance(m, id, n, path);
      return true;
    }
    rebalance(m, id, n, path) {
      while (path.length && this.under(n)) {
        const par = path[path.length - 1], p = clone(par.node), j = par.j;
        let lid, rid_, sepIdx;
        if (j > 0) { lid = p.children[j - 1]; rid_ = id; sepIdx = j - 1; } else { lid = id; rid_ = p.children[j + 1]; sepIdx = j; }
        if (rid_ === undefined) break;
        const L = lid === id ? n : clone(this.node(lid)), R = rid_ === id ? n : clone(this.node(rid_));
        const comb = n.leaf
          ? { leaf: true, keys: L.keys.concat(R.keys), rids: L.rids.concat(R.rids), children: null }
          : { leaf: false, keys: L.keys.concat([p.keys[sepIdx]], R.keys), rids: L.rids.concat([p.rids[sepIdx]], R.rids), children: L.children.concat(R.children) };
        if (this.fits(comb, true)) { // merge R into L
          comb.next = n.leaf ? R.next : 0; comb.prev = n.leaf ? L.prev : 0;
          writeNode(m, lid, comb, this.ncols);
          if (n.leaf && R.next) { const nx = clone(this.node(R.next)); nx.prev = lid; writeNode(m, R.next, nx, this.ncols); }
          this.pool.free(m, rid_);
          p.keys.splice(sepIdx, 1); p.rids.splice(sepIdx, 1); p.children.splice(sepIdx + 1, 1);
          this.ev('merge', lid, rid_);
          path.pop(); id = par.id; n = p;
          if (!path.length) { // the root lost a key
            if (!p.keys.length) { // collapse: the only child becomes the root
              const only = this.node(p.children[0]); const c = clone(only);
              c.next = 0; c.prev = 0; writeNode(m, id, c, this.ncols); this.pool.free(m, p.children[0]); this.ev('collapse', id, p.children[0]);
            } else writeNode(m, id, p, this.ncols);
            return;
          }
          writeNode(m, id, p, this.ncols);
        } else { // rebalance by redistribution
          const cnt = comb.keys.length; let mid = cnt >> 1;
          if (!this.maxKeys) { let tot = 0; const sz = []; for (let i = 0; i < cnt; i++) { sz.push(V.sizeOfRow(comb.keys[i]) + 6 + (comb.leaf ? 0 : 4)); tot += sz[i]; } let acc = 0; mid = 0; while (mid < cnt - 1 && acc + sz[mid] <= tot / 2) { acc += sz[mid]; mid++; } if (mid < 1) mid = 1; }
          let l2, r2;
          if (comb.leaf) {
            l2 = { leaf: true, keys: comb.keys.slice(0, mid), rids: comb.rids.slice(0, mid), children: null, next: rid_, prev: L.prev };
            r2 = { leaf: true, keys: comb.keys.slice(mid), rids: comb.rids.slice(mid), children: null, next: R.next, prev: lid };
            p.keys[sepIdx] = r2.keys[0]; p.rids[sepIdx] = r2.rids[0];
          } else {
            l2 = { leaf: false, keys: comb.keys.slice(0, mid), rids: comb.rids.slice(0, mid), children: comb.children.slice(0, mid + 1), next: 0, prev: 0 };
            r2 = { leaf: false, keys: comb.keys.slice(mid + 1), rids: comb.rids.slice(mid + 1), children: comb.children.slice(mid + 1), next: 0, prev: 0 };
            p.keys[sepIdx] = comb.keys[mid]; p.rids[sepIdx] = comb.rids[mid];
          }
          writeNode(m, lid, l2, this.ncols); writeNode(m, rid_, r2, this.ncols); writeNode(m, par.id, p, this.ncols);
          this.ev('borrow', lid, rid_);
          return;
        }
      }
    }

    /** if the last group of a bulk-loaded level is under-full, merge it with the previous one (when they fit) or share them evenly */
    fixTail(groups, bytesOf, lenOf, cap) {
      if (groups.length < 2) return;
      const bad = (g) => this.maxKeys ? lenOf(g) < Math.floor(this.maxKeys / 2) : bytesOf(g) < MINB;
      const lastG = groups[groups.length - 1]; if (!bad(lastG)) return;
      const all = groups[groups.length - 2].concat(lastG);
      if (bytesOf(all) <= cap && (!this.maxKeys || lenOf(all) <= this.maxKeys)) groups.splice(groups.length - 2, 2, all);
      else { const half = all.length >> 1; groups.splice(groups.length - 2, 2, all.slice(0, half), all.slice(half)); }
    }

    // ------------------------------------------------------------------ bulk load
    /**
     * Build the tree from entries sorted by (key, rid) into an EMPTY tree. mtrFactory() returns a fresh mtr; every batch of pages is its own
     * mini-transaction. fill is the target fill factor (0.5..1).
     */
    bulkLoad(entries, mtrFactory, fill) {
      fill = fill || 0.9; const cap = Math.floor(PAGE * fill), maxK = this.maxKeys ? Math.max(2, Math.floor(this.maxKeys * fill)) : 0;
      const keys = entries.map((e) => e[0]), rids = entries.map((e) => e[1]);
      let m = mtrFactory(), batch = 0; const flush = () => { m.commit(null); m = mtrFactory(); batch = 0; };
      const alloc = () => { const f = this.pool.alloc(m); if (++batch > 48) { /* commit lazily after writing */ } return f; };
      // ---- leaves
      const chunks = []; let cur = [], bytes = HDR;
      for (let i = 0; i < keys.length; i++) {
        const sz = V.sizeOfRow(keys[i]) + 6;
        if (cur.length && (bytes + sz > cap || (maxK && cur.length >= maxK))) { chunks.push(cur); cur = []; bytes = HDR; }
        cur.push(i); bytes += sz;
      }
      if (cur.length) chunks.push(cur);
      if (!chunks.length) return;
      const leafBytes = (c) => c.reduce((t, i) => t + V.sizeOfRow(keys[i]) + 6, HDR);
      this.fixTail(chunks, leafBytes, (c) => c.length, cap);
      let level = []; // {id, firstKey, firstRid}
      const frames = chunks.map(() => null);
      for (let c = 0; c < chunks.length; c++) {
        const f = alloc(); frames[c] = f.id;
        level.push({ id: f.id, key: keys[chunks[c][0]], rid: rids[chunks[c][0]] });
        const node = { leaf: true, keys: chunks[c].map((i) => keys[i]), rids: chunks[c].map((i) => rids[i]), children: null, next: 0, prev: 0 };
        writeNode(m, f.id, node, this.ncols);
        if (batch >= 48) flush();
      }
      // second pass for sibling links (ids are known now)
      for (let c = 0; c < chunks.length; c++) {
        const nd = clone(this.node(frames[c])); nd.prev = c ? frames[c - 1] : 0; nd.next = c + 1 < chunks.length ? frames[c + 1] : 0; writeNode(m, frames[c], nd, this.ncols);
        if (++batch >= 48) flush();
      }
      // ---- internal levels
      while (level.length > 1) {
        const groups = []; let g = [], gb = HDR + 4;
        for (let i = 0; i < level.length; i++) {
          const sz = g.length ? V.sizeOfRow(level[i].key) + 6 + 4 : 0;
          if (g.length >= 2 && (gb + sz > cap || (maxK && g.length > maxK))) { groups.push(g); g = []; gb = HDR + 4; }
          if (g.length) gb += sz; g.push(level[i]);
        }
        if (g.length) groups.push(g);
        this.fixTail(groups, (g) => g.reduce((t, x, i) => t + (i ? V.sizeOfRow(x.key) + 10 : 0), HDR + 4), (g) => g.length - 1, cap);
        const next = [];
        for (const grp of groups) {
          const f = alloc();
          const node = { leaf: false, keys: grp.slice(1).map((x) => x.key), rids: grp.slice(1).map((x) => x.rid), children: grp.map((x) => x.id), next: 0, prev: 0 };
          writeNode(m, f.id, node, this.ncols); next.push({ id: f.id, key: grp[0].key, rid: grp[0].rid });
          if (++batch >= 48) flush();
        }
        level = next;
      }
      // ---- the top node becomes the root page
      const top = clone(this.node(level[0].id)); top.next = 0; top.prev = 0;
      if (level[0].id !== this.root) { writeNode(m, this.root, top, this.ncols); this.pool.free(m, level[0].id); }
      m.commit(null);
    }

    // ------------------------------------------------------------------ invariants
    /** returns { errors:[], height, nodes, leaves, entries, fill (avg leaf fill 0..1), levels:[{nodes,keys}] } */
    check() {
      const errors = [], st = { height: 0, nodes: 0, leaves: 0, entries: 0, levels: [] }; let leafDepth = -1, prevLeaf = null, leafBytes = 0;
      const rec = (id, depth, lo, hi, isRoot) => {
        const nd = this.node(id); st.nodes++; (st.levels[depth] = st.levels[depth] || { nodes: 0, keys: 0 }).nodes++; st.levels[depth].keys += nd.keys.length;
        const bytes = nodeBytes(nd, this.ncols);
        if (bytes > PAGE) errors.push(`node ${id} overflows (${bytes})`);
        if (this.maxKeys && nd.keys.length > this.maxKeys) errors.push(`node ${id} has ${nd.keys.length} > maxKeys`);
        if (!isRoot && this.under(nd) && !(this.maxKeys === 0 && nd.leaf && false)) errors.push(`node ${id} under-full (${nd.keys.length} keys, ${bytes} bytes)`);
        for (let i = 1; i < nd.keys.length; i++) if (cmpEntry(nd.keys[i - 1], nd.rids[i - 1], nd.keys[i], nd.rids[i]) >= 0) errors.push(`node ${id} entries out of order at ${i}`);
        if (nd.keys.length) {
          if (lo && cmpEntry(nd.keys[0], nd.rids[0], lo[0], lo[1]) < 0) errors.push(`node ${id} has an entry below its lower bound`);
          if (hi && cmpEntry(nd.keys[nd.keys.length - 1], nd.rids[nd.keys.length - 1], hi[0], hi[1]) >= 0) errors.push(`node ${id} has an entry at or above its upper bound`);
        }
        if (nd.leaf) {
          st.leaves++; st.entries += nd.keys.length; leafBytes += bytes;
          if (leafDepth < 0) leafDepth = depth; else if (leafDepth !== depth) errors.push(`leaf ${id} at depth ${depth}, expected ${leafDepth}`);
          if (prevLeaf !== null) { const pv = this.node(prevLeaf); if (pv.next !== id) errors.push(`leaf link ${prevLeaf}.next=${pv.next}, expected ${id}`); if (nd.prev !== prevLeaf) errors.push(`leaf ${id}.prev=${nd.prev}, expected ${prevLeaf}`); }
          else if (nd.prev) errors.push(`first leaf ${id} has prev ${nd.prev}`);
          prevLeaf = id; st.height = depth + 1;
        } else {
          if (nd.children.length !== nd.keys.length + 1) errors.push(`node ${id}: ${nd.children.length} children for ${nd.keys.length} keys`);
          if (!isRoot && nd.keys.length < 1) errors.push(`internal node ${id} has no keys`);
          for (let j = 0; j < nd.children.length; j++) rec(nd.children[j], depth + 1, j ? [nd.keys[j - 1], nd.rids[j - 1]] : lo, j < nd.keys.length ? [nd.keys[j], nd.rids[j]] : hi, false);
        }
      };
      rec(this.root, 0, null, null, true);
      if (prevLeaf !== null && this.node(prevLeaf).next) errors.push('last leaf has a next link');
      st.errors = errors; st.fill = st.leaves ? leafBytes / (st.leaves * PAGE) : 0; return st;
    }
    /** every page the tree owns (root first) */
    pages() { const out = []; const rec = (id) => { out.push(id); const nd = this.node(id); if (!nd.leaf) nd.children.forEach(rec); }; rec(this.root); return out; }
    dropAll(m) { for (const id of this.pages().reverse()) this.pool.free(m, id); }
  }

  return { BTree, readNode, nodeBytes, cmpEntry, MAX_KEY_BYTES, MINB };
});
