/* IMPULSE - tree.js : dynamic AABB tree (fat AABBs, incremental insertion with a surface-area heuristic, AVL-style rotations)
   and the broadphase / pair manager built on it. Pure, UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./util.js'));
  else { root.Impulse = root.Impulse || {}; root.Impulse.Tree = factory(root.Impulse.Util); }
})(typeof self !== 'undefined' ? self : this, function (U) {
  'use strict';

  const NIL = -1;

  class DynamicTree {
    constructor() {
      this.cap = 0; this.count = 0; this.root = NIL; this.freeList = NIL;
      this.minX = this.minY = this.maxX = this.maxY = null; this.parent = this.child1 = this.child2 = this.height = null;
      this.data = [];
      this.stack = [];
      this._grow(32);
    }
    _grow(newCap) {
      const old = this.cap;
      const f = (a) => { const b = new Float64Array(newCap); if (a) b.set(a); return b; };
      const g = (a) => { const b = new Int32Array(newCap); if (a) b.set(a); return b; };
      this.minX = f(this.minX); this.minY = f(this.minY); this.maxX = f(this.maxX); this.maxY = f(this.maxY);
      this.parent = g(this.parent); this.child1 = g(this.child1); this.child2 = g(this.child2); this.height = g(this.height);
      for (let i = old; i < newCap; i++) { this.parent[i] = i + 1 < newCap ? i + 1 : NIL; this.height[i] = -1; this.data[i] = null; }
      this.freeList = old; this.cap = newCap;
    }
    _alloc() {
      if (this.freeList === NIL) this._grow(this.cap * 2);
      const id = this.freeList; this.freeList = this.parent[id];
      this.parent[id] = NIL; this.child1[id] = NIL; this.child2[id] = NIL; this.height[id] = 0; this.data[id] = null; this.count++;
      return id;
    }
    _free(id) { this.parent[id] = this.freeList; this.height[id] = -1; this.data[id] = null; this.freeList = id; this.count--; }
    isLeaf(i) { return this.child1[i] === NIL; }
    _perim(i) { return 2 * (this.maxX[i] - this.minX[i] + this.maxY[i] - this.minY[i]); }
    _union(dst, a, b) {
      this.minX[dst] = Math.min(this.minX[a], this.minX[b]); this.minY[dst] = Math.min(this.minY[a], this.minY[b]);
      this.maxX[dst] = Math.max(this.maxX[a], this.maxX[b]); this.maxY[dst] = Math.max(this.maxY[a], this.maxY[b]);
    }

    /** Insert a leaf with the given (already fattened) AABB. Returns the proxy id. */
    createProxy(minx, miny, maxx, maxy, data) {
      const id = this._alloc();
      this.minX[id] = minx; this.minY[id] = miny; this.maxX[id] = maxx; this.maxY[id] = maxy; this.data[id] = data; this.height[id] = 0;
      this._insertLeaf(id);
      return id;
    }
    destroyProxy(id) { this._removeLeaf(id); this._free(id); }
    moveProxy(id, minx, miny, maxx, maxy) {
      this._removeLeaf(id);
      this.minX[id] = minx; this.minY[id] = miny; this.maxX[id] = maxx; this.maxY[id] = maxy;
      this._insertLeaf(id);
    }
    fat(id, out) { out[0] = this.minX[id]; out[1] = this.minY[id]; out[2] = this.maxX[id]; out[3] = this.maxY[id]; return out; }

    _insertLeaf(leaf) {
      if (this.root === NIL) { this.root = leaf; this.parent[leaf] = NIL; return; }
      const lminx = this.minX[leaf], lminy = this.minY[leaf], lmaxx = this.maxX[leaf], lmaxy = this.maxY[leaf];
      const leafPer = 2 * (lmaxx - lminx + lmaxy - lminy);
      let index = this.root;
      const per = (a, b, c, d) => 2 * (c - a + d - b);
      while (!this.isLeaf(index)) {
        const c1 = this.child1[index], c2 = this.child2[index];
        const area = this._perim(index);
        const cminx = Math.min(this.minX[index], lminx), cminy = Math.min(this.minY[index], lminy), cmaxx = Math.max(this.maxX[index], lmaxx), cmaxy = Math.max(this.maxY[index], lmaxy);
        const combined = per(cminx, cminy, cmaxx, cmaxy);
        const cost = 2 * combined, inherit = 2 * (combined - area);
        let cost1, cost2;
        {
          const p = per(Math.min(lminx, this.minX[c1]), Math.min(lminy, this.minY[c1]), Math.max(lmaxx, this.maxX[c1]), Math.max(lmaxy, this.maxY[c1]));
          cost1 = this.isLeaf(c1) ? p + inherit : p - this._perim(c1) + inherit;
        }
        {
          const p = per(Math.min(lminx, this.minX[c2]), Math.min(lminy, this.minY[c2]), Math.max(lmaxx, this.maxX[c2]), Math.max(lmaxy, this.maxY[c2]));
          cost2 = this.isLeaf(c2) ? p + inherit : p - this._perim(c2) + inherit;
        }
        if (cost < cost1 && cost < cost2) break;
        index = cost1 < cost2 ? c1 : c2;
      }
      const sibling = index, oldParent = this.parent[sibling];
      const np = this._alloc();
      this.parent[np] = oldParent; this.data[np] = null;
      this._union(np, leaf, sibling);
      this.height[np] = this.height[sibling] + 1;
      if (oldParent !== NIL) {
        if (this.child1[oldParent] === sibling) this.child1[oldParent] = np; else this.child2[oldParent] = np;
        this.child1[np] = sibling; this.child2[np] = leaf; this.parent[sibling] = np; this.parent[leaf] = np;
      } else {
        this.child1[np] = sibling; this.child2[np] = leaf; this.parent[sibling] = np; this.parent[leaf] = np; this.root = np;
      }
      index = this.parent[leaf];
      while (index !== NIL) {
        index = this._balance(index);
        const c1 = this.child1[index], c2 = this.child2[index];
        this.height[index] = 1 + Math.max(this.height[c1], this.height[c2]);
        this._union(index, c1, c2);
        index = this.parent[index];
      }
    }
    _removeLeaf(leaf) {
      if (leaf === this.root) { this.root = NIL; return; }
      const parent = this.parent[leaf], grand = this.parent[parent];
      const sibling = this.child1[parent] === leaf ? this.child2[parent] : this.child1[parent];
      if (grand !== NIL) {
        if (this.child1[grand] === parent) this.child1[grand] = sibling; else this.child2[grand] = sibling;
        this.parent[sibling] = grand; this._free(parent);
        let index = grand;
        while (index !== NIL) {
          index = this._balance(index);
          const c1 = this.child1[index], c2 = this.child2[index];
          this._union(index, c1, c2);
          this.height[index] = 1 + Math.max(this.height[c1], this.height[c2]);
          index = this.parent[index];
        }
      } else { this.root = sibling; this.parent[sibling] = NIL; this._free(parent); }
    }
    _balance(iA) {
      const P = this.parent, C1 = this.child1, C2 = this.child2, H = this.height;
      if (this.isLeaf(iA) || H[iA] < 2) return iA;
      const iB = C1[iA], iC = C2[iA], bal = H[iC] - H[iB];
      if (bal > 1) {
        const iF = C1[iC], iG = C2[iC];
        C1[iC] = iA; P[iC] = P[iA]; P[iA] = iC;
        if (P[iC] !== NIL) { if (C1[P[iC]] === iA) C1[P[iC]] = iC; else C2[P[iC]] = iC; } else this.root = iC;
        if (H[iF] > H[iG]) {
          C2[iC] = iF; C2[iA] = iG; P[iG] = iA;
          this._union(iA, iB, iG); this._union(iC, iA, iF);
          H[iA] = 1 + Math.max(H[iB], H[iG]); H[iC] = 1 + Math.max(H[iA], H[iF]);
        } else {
          C2[iC] = iG; C2[iA] = iF; P[iF] = iA;
          this._union(iA, iB, iF); this._union(iC, iA, iG);
          H[iA] = 1 + Math.max(H[iB], H[iF]); H[iC] = 1 + Math.max(H[iA], H[iG]);
        }
        return iC;
      }
      if (bal < -1) {
        const iD = C1[iB], iE = C2[iB];
        C1[iB] = iA; P[iB] = P[iA]; P[iA] = iB;
        if (P[iB] !== NIL) { if (C1[P[iB]] === iA) C1[P[iB]] = iB; else C2[P[iB]] = iB; } else this.root = iB;
        if (H[iD] > H[iE]) {
          C2[iB] = iD; C1[iA] = iE; P[iE] = iA;
          this._union(iA, iC, iE); this._union(iB, iA, iD);
          H[iA] = 1 + Math.max(H[iC], H[iE]); H[iB] = 1 + Math.max(H[iA], H[iD]);
        } else {
          C2[iB] = iE; C1[iA] = iD; P[iD] = iA;
          this._union(iA, iC, iD); this._union(iB, iA, iE);
          H[iA] = 1 + Math.max(H[iC], H[iD]); H[iB] = 1 + Math.max(H[iA], H[iE]);
        }
        return iB;
      }
      return iA;
    }

    /** Visit every leaf whose AABB overlaps the query box; cb(proxyId) returns false to stop. */
    query(minx, miny, maxx, maxy, cb) {
      const st = this.stack; st.length = 0;
      if (this.root === NIL) return;
      st.push(this.root);
      while (st.length) {
        const n = st.pop();
        if (n === NIL) continue;
        if (this.minX[n] > maxx || this.maxX[n] < minx || this.minY[n] > maxy || this.maxY[n] < miny) continue;
        if (this.child1[n] === NIL) { if (cb(n) === false) return; }
        else { st.push(this.child1[n]); st.push(this.child2[n]); }
      }
    }
    /**
     * Ray cast over the leaves: cb(proxyId, maxFraction) returns the new max fraction (0 stops, negative ignores the leaf).
     */
    rayCast(x1, y1, x2, y2, maxFraction, cb) {
      const st = []; if (this.root === NIL) return;
      const rx = x2 - x1, ry = y2 - y1, L = Math.hypot(rx, ry); if (L === 0) return;
      const ux = rx / L, uy = ry / L, vx = -uy, vy = ux, avx = Math.abs(vx), avy = Math.abs(vy);
      let ex = x1 + maxFraction * rx, ey = y1 + maxFraction * ry;
      let sx0 = Math.min(x1, ex), sy0 = Math.min(y1, ey), sx1 = Math.max(x1, ex), sy1 = Math.max(y1, ey);
      st.push(this.root);
      while (st.length) {
        const n = st.pop(); if (n === NIL) continue;
        if (this.minX[n] > sx1 || this.maxX[n] < sx0 || this.minY[n] > sy1 || this.maxY[n] < sy0) continue;
        const cx = 0.5 * (this.minX[n] + this.maxX[n]), cy = 0.5 * (this.minY[n] + this.maxY[n]), hx = 0.5 * (this.maxX[n] - this.minX[n]), hy = 0.5 * (this.maxY[n] - this.minY[n]);
        if (Math.abs(vx * (x1 - cx) + vy * (y1 - cy)) - (avx * hx + avy * hy) > 0) continue;
        if (this.child1[n] === NIL) {
          const v = cb(n, maxFraction);
          if (v === 0) return;
          if (v > 0) { maxFraction = v; ex = x1 + maxFraction * rx; ey = y1 + maxFraction * ry; sx0 = Math.min(x1, ex); sy0 = Math.min(y1, ey); sx1 = Math.max(x1, ex); sy1 = Math.max(y1, ey); }
        } else { st.push(this.child1[n]); st.push(this.child2[n]); }
      }
    }

    getHeight() { return this.root === NIL ? 0 : this.height[this.root]; }
    /** Largest |height(child2) - height(child1)| over internal nodes. */
    getMaxBalance() { let m = 0; for (let i = 0; i < this.cap; i++) { if (this.height[i] <= 1) continue; m = Math.max(m, Math.abs(this.height[this.child2[i]] - this.height[this.child1[i]])); } return m; }
    /** Structural check used by the tests. Throws a string on the first violation. */
    validate() {
      if (this.root === NIL) return true;
      if (this.parent[this.root] !== NIL) throw 'root has a parent';
      let leaves = 0;
      const rec = (i) => {
        if (this.height[i] < 0) throw 'visited a freed node ' + i;
        if (this.isLeaf(i)) { leaves++; if (this.height[i] !== 0) throw 'leaf height'; return 0; }
        const a = this.child1[i], b = this.child2[i];
        if (this.parent[a] !== i || this.parent[b] !== i) throw 'bad parent link at ' + i;
        const h = 1 + Math.max(rec(a), rec(b));
        if (h !== this.height[i]) throw 'bad height at ' + i;
        if (Math.abs(this.height[b] - this.height[a]) > 1) throw 'unbalanced at ' + i;
        if (this.minX[i] > Math.min(this.minX[a], this.minX[b]) + 1e-12 || this.minY[i] > Math.min(this.minY[a], this.minY[b]) + 1e-12 || this.maxX[i] < Math.max(this.maxX[a], this.maxX[b]) - 1e-12 || this.maxY[i] < Math.max(this.maxY[a], this.maxY[b]) - 1e-12) throw 'AABB does not contain its children at ' + i;
        return h;
      };
      rec(this.root);
      return leaves;
    }
    /** Visit every node (for drawing): fn(minx, miny, maxx, maxy, depth, isLeaf). */
    forEachNode(fn) {
      if (this.root === NIL) return;
      const st = [this.root, 0];
      while (st.length) {
        const d = st.pop(), n = st.pop();
        fn(this.minX[n], this.minY[n], this.maxX[n], this.maxY[n], d, this.child1[n] === NIL);
        if (this.child1[n] !== NIL) { st.push(this.child1[n], d + 1, this.child2[n], d + 1); }
      }
    }
  }

  const PAIR_SHIFT = 67108864; // 2^26: pair key = lo * 2^26 + hi (proxy ids stay below 2^26)
  const pairKey = (a, b) => (a < b ? a * PAIR_SHIFT + b : b * PAIR_SHIFT + a);

  /**
   * Broadphase: owns the tree, the move buffer and the set of overlapping proxy pairs. A pair exists exactly while the two
   * fat AABBs overlap and shouldCollide(dataA, dataB) is true. updatePairs() reports the changes.
   */
  class BroadPhase {
    constructor(shouldCollide) {
      this.tree = new DynamicTree();
      this.shouldCollide = shouldCollide || (() => true);
      this.moved = new Set();
      this.partners = new Map();   // proxy -> Set(partner proxies)
      this.pairs = new Map();      // key -> [proxyA, proxyB] (proxyA < proxyB)
      this._tmp = [];
      this.margin = U.AABB_MARGIN; this.predict = U.AABB_PREDICT;
    }
    createProxy(aabb, data) {
      const m = this.margin;
      const id = this.tree.createProxy(aabb[0] - m, aabb[1] - m, aabb[2] + m, aabb[3] + m, data);
      this.partners.set(id, new Set());
      this.moved.add(id);
      return id;
    }
    /** Insert with an explicit fat AABB (used when restoring a snapshot). */
    createProxyFat(fat, data) {
      const id = this.tree.createProxy(fat[0], fat[1], fat[2], fat[3], data);
      this.partners.set(id, new Set());
      this.moved.add(id);
      return id;
    }
    destroyProxy(id, onRemove) {
      const set = this.partners.get(id);
      if (set) for (const q of set) { const k = pairKey(id, q); const pr = this.pairs.get(k); this.pairs.delete(k); this.partners.get(q).delete(id); if (onRemove && pr) onRemove(this.tree.data[pr[0]], this.tree.data[pr[1]], k); }
      this.partners.delete(id); this.moved.delete(id);
      this.tree.destroyProxy(id);
    }
    /** Update a proxy to a new tight AABB. Re-inserts (and queues pair updates) only when the fat AABB no longer contains it. */
    moveProxy(id, aabb, dx, dy) {
      const t = this.tree, m = this.margin;
      let minx = aabb[0] - m, miny = aabb[1] - m, maxx = aabb[2] + m, maxy = aabb[3] + m;
      const ex = this.predict * dx, ey = this.predict * dy;
      if (ex < 0) minx += ex; else maxx += ex;
      if (ey < 0) miny += ey; else maxy += ey;
      if (t.minX[id] <= aabb[0] && t.minY[id] <= aabb[1] && t.maxX[id] >= aabb[2] && t.maxY[id] >= aabb[3]) {
        // contained: skip unless the fat box has grown far beyond what is needed
        const h = 4 * m;
        if (aabb[0] - h <= t.minX[id] && aabb[1] - h <= t.minY[id] && aabb[2] + h >= t.maxX[id] && aabb[3] + h >= t.maxY[id]) return false;
      }
      t.moveProxy(id, minx, miny, maxx, maxy);
      this.moved.add(id);
      return true;
    }
    touchProxy(id) { this.moved.add(id); }

    /** Process the move buffer. onAdd(dataA, dataB, key) / onRemove(dataA, dataB, key) with proxyA < proxyB. */
    updatePairs(onAdd, onRemove) {
      const t = this.tree;
      const moved = this._tmp; moved.length = 0;
      for (const id of this.moved) moved.push(id);
      this.moved.clear();
      moved.sort((a, b) => a - b);
      // pairs that ended
      for (let i = 0; i < moved.length; i++) {
        const p = moved[i], set = this.partners.get(p);
        if (!set || t.height[p] < 0) continue;
        const dead = [];
        for (const q of set) if (t.minX[p] > t.maxX[q] || t.maxX[p] < t.minX[q] || t.minY[p] > t.maxY[q] || t.maxY[p] < t.minY[q]) dead.push(q);
        dead.sort((a, b) => a - b);
        for (const q of dead) {
          const k = pairKey(p, q), pr = this.pairs.get(k);
          this.pairs.delete(k); set.delete(q); this.partners.get(q).delete(p);
          if (onRemove && pr) onRemove(t.data[pr[0]], t.data[pr[1]], k);
        }
      }
      // pairs that began
      const found = [];
      for (let i = 0; i < moved.length; i++) {
        const p = moved[i]; if (!this.partners.has(p)) continue;
        found.length = 0;
        t.query(t.minX[p], t.minY[p], t.maxX[p], t.maxY[p], (q) => { if (q !== p) found.push(q); return true; });
        found.sort((a, b) => a - b);
        for (const q of found) {
          const k = pairKey(p, q);
          if (this.pairs.has(k)) continue;
          if (!this.shouldCollide(t.data[p], t.data[q])) continue;
          const a = p < q ? p : q, b = p < q ? q : p;
          this.pairs.set(k, [a, b]); this.partners.get(p).add(q); this.partners.get(q).add(p);
          if (onAdd) onAdd(t.data[a], t.data[b], k);
        }
      }
    }
    pairCount() { return this.pairs.size; }
    clear() { this.tree = new DynamicTree(); this.moved.clear(); this.partners.clear(); this.pairs.clear(); }
  }

  return { DynamicTree, BroadPhase, pairKey, NIL };
});
