/* CHRONICLE - repo.js : the repository data layer. Object store, refs, HEAD, reflogs, the index (staging area), the working tree,
 * configuration, ignore rules and the in-progress operation state. No commands here; commands.js builds on this. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'), require('./objects.js'), require('./odb.js'));
  else { root.Chron = root.Chron || {}; root.Chron.repo = factory(root.Chron.bytes, root.Chron.objects, root.Chron.odb); }
})(typeof window !== 'undefined' ? window : globalThis, function (B, O, ODBM) {
  'use strict';
  const { MODE } = O;
  const same = (a, b) => (!a && !b) || (!!a && !!b && a.mode === b.mode && a.id === b.id);

  // ---------------------------------------------------------------- the index
  class Index {
    constructor() { this.map = new Map(); this.unmerged = new Map(); this._paths = null; }
    clone() { const x = new Index(); for (const [k, v] of this.map) x.map.set(k, { ...v }); for (const [k, v] of this.unmerged) x.unmerged.set(k, { 1: v[1] && { ...v[1] }, 2: v[2] && { ...v[2] }, 3: v[3] && { ...v[3] } }); return x; }
    get(p) { return this.map.get(p); }
    has(p) { return this.map.has(p) || this.unmerged.has(p); }
    set(p, mode, id) { this.map.set(p, { mode, id }); this.unmerged.delete(p); this._paths = null; }
    remove(p) { this.map.delete(p); this.unmerged.delete(p); this._paths = null; }
    setUnmerged(p, stages) { this.map.delete(p); this.unmerged.set(p, stages); this._paths = null; }
    isUnmerged(p) { return this.unmerged.has(p); }
    clear() { this.map.clear(); this.unmerged.clear(); this._paths = null; }
    /** every path (stage 0 and unmerged) in git's order (byte order of the full path) */
    paths() { if (!this._paths) this._paths = [...this.map.keys(), ...this.unmerged.keys()].sort(B.cmpStr); return this._paths; }
    flat() { return new Map(this.map); }
    static fromFlat(m) { const x = new Index(); for (const [p, e] of m) x.map.set(p, { mode: e.mode, id: e.id }); return x; }
    get size() { return this.map.size + this.unmerged.size; }
    /** ls-files -s style rows */
    rows() {
      const out = [];
      for (const p of this.paths()) {
        if (this.map.has(p)) { const e = this.map.get(p); out.push({ mode: e.mode, id: e.id, stage: 0, path: p }); }
        else { const u = this.unmerged.get(p); for (const s of [1, 2, 3]) if (u[s]) out.push({ mode: u[s].mode, id: u[s].id, stage: s, path: p }); }
      }
      return out;
    }
  }

  // ---------------------------------------------------------------- gitignore (the common subset)
  function globToRe(pat) {
    let re = '';
    for (let i = 0; i < pat.length; i++) {
      const c = pat[i];
      if (c === '*') { if (pat[i + 1] === '*') { if (pat[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i++; } } else re += '[^/]*'; }
      else if (c === '?') re += '[^/]';
      else if (c === '[') { const j = pat.indexOf(']', i + 2); if (j < 0) re += '\\['; else { let cls = pat.slice(i + 1, j); if (cls[0] === '!') cls = '^' + cls.slice(1); re += '[' + cls.replace(/\\/g, '\\\\') + ']'; i = j; } }
      else if (c === '\\' && i + 1 < pat.length) { re += pat[++i].replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&'); }
      else re += c.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
    }
    return new RegExp('^' + re + '$');
  }
  function parseIgnore(text, base) {
    const rules = [];
    for (let line of text.split('\n')) {
      line = line.replace(/\r$/, ''); if (!line || line[0] === '#') continue;
      line = line.replace(/(?<!\\)\s+$/, '');
      let neg = false; if (line[0] === '!') { neg = true; line = line.slice(1); }
      let dirOnly = false; if (line.endsWith('/')) { dirOnly = true; line = line.slice(0, -1); }
      const anchored = line.includes('/'); if (line[0] === '/') line = line.slice(1);
      rules.push({ neg, dirOnly, anchored, re: globToRe(line), base });
    }
    return rules;
  }
  /** pathspec wildcard match as in `git add '*.js'`: * and ? also match "/" */
  function pathspecMatch(spec, path) {
    if (spec === '.' || spec === '') return true;
    spec = spec.replace(/^\.\//, '').replace(/\/+$/, '');
    if (spec === path || path.startsWith(spec + '/')) return true;
    if (/[*?[]/.test(spec)) { const re = new RegExp('^' + spec.replace(/[.+^${}()|\\\/]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$'); if (re.test(path)) return true; const parts = path.split('/'); for (let i = 1; i < parts.length; i++) if (re.test(parts.slice(0, i).join('/'))) return true; }
    return false;
  }

  // ---------------------------------------------------------------- the repository
  class Repo {
    constructor(opts) {
      opts = opts || {};
      this.odb = new ODBM.ODB();
      this.refs = new Map();
      this.head = { ref: 'refs/heads/' + (opts.defaultBranch || 'main') };
      this.reflogs = new Map();
      this.index = new Index();
      this.work = new Map();
      this.config = new Map([['user.name', opts.name || 'Ada Lovelace'], ['user.email', opts.email || 'ada@example.invalid'], ['core.filemode', 'true'], ['init.defaultbranch', opts.defaultBranch || 'main']]);
      this.state = {};
      this.virtualCommits = new Map();
      this.env = opts.env || {};
      this.clock = opts.clock || null; // () => seconds ; default is a simulated clock that advances
      this._simTs = opts.startTime || 1795000000; // 2026-11-18T10:26:40Z
      this.treeCache = new Map(); this.commitCache = new Map(); this.flatCache = new Map(); this.hashCache = new WeakMap();
      this.listeners = [];
      this.created = true;
    }
    on(fn) { this.listeners.push(fn); return () => { this.listeners = this.listeners.filter((x) => x !== fn); }; }
    emit(ev) { for (const fn of this.listeners) { try { fn(ev); } catch (e) { /* UI listener errors must not break a command */ } } }

    // ---- time and identity
    now() {
      if (this.env.GIT_COMMITTER_DATE) { const m = /^(\d+) ([+-]\d{4})$/.exec(this.env.GIT_COMMITTER_DATE); if (m) return { ts: +m[1], tz: m[2] }; }
      if (this._frozen) return this._frozen;
      let t;
      if (this.clock) t = { ts: Math.floor(this.clock()), tz: '+0000' };
      else { this._simTs += 1800 + ((this._simTs * 7919) % 2400); t = { ts: this._simTs, tz: '+0000' }; } // 30 to 70 simulated minutes per command, deterministic
      if (this.freezeTime) this._frozen = t; // one command, one instant (author and committer dates agree)
      return t;
    }
    ident(kind, override) {
      const t = this.now(); let ts = t.ts, tz = t.tz;
      const e = this.env, key = kind === 'author' ? 'GIT_AUTHOR_DATE' : 'GIT_COMMITTER_DATE';
      if (e[key]) { const m = /^(\d+) ([+-]\d{4})$/.exec(e[key]); if (m) { ts = +m[1]; tz = m[2]; } }
      const who = { name: (kind === 'author' && e.GIT_AUTHOR_NAME) || (kind === 'committer' && e.GIT_COMMITTER_NAME) || this.config.get('user.name'), email: (kind === 'author' && e.GIT_AUTHOR_EMAIL) || (kind === 'committer' && e.GIT_COMMITTER_EMAIL) || this.config.get('user.email'), ts, tz };
      return Object.assign(who, override || {});
    }

    // ---- objects
    obj(id) { const o = this.odb.get(id); if (!o) throw new Error('object ' + id + ' not found'); return o; }
    hasObj(id) { return this.odb.has(id); }
    typeOf(id) { return this.obj(id).type; }
    writeBlob(data) { if (typeof data === 'string') data = B.utf8(data); return this.odb.put('blob', data); }
    blob(id) { const o = this.obj(id); if (o.type !== 'blob') throw new Error(id + ' is a ' + o.type + ', not a blob'); return o.data; }
    readTree(id) { let t = this.treeCache.get(id); if (!t) { const o = this.obj(id); if (o.type !== 'tree') throw new Error('not a tree object: ' + id); t = O.parseTree(o.data); if (this.treeCache.size > 3000) this.treeCache.clear(); this.treeCache.set(id, t); } return t; }
    readCommit(id) {
      const v = this.virtualCommits.get(id); if (v) return v;
      let c = this.commitCache.get(id);
      if (!c) { const o = this.obj(id); if (o.type !== 'commit') throw new Error('not a commit: ' + id); c = O.parseCommit(o.data); c.id = id; if (this.commitCache.size > 5000) this.commitCache.clear(); this.commitCache.set(id, c); }
      return c;
    }
    isCommit(id) { return this.virtualCommits.has(id) || (this.odb.has(id) && this.typeOf(id) === 'commit'); }
    readTag(id) { return O.parseTag(this.obj(id).data); }
    writeTree(entries) { return this.odb.put('tree', O.serializeTree(entries)); }
    commitTree(c) { const id = this.odb.put('commit', O.serializeCommit(c)); return id; }
    /** flat map path -> {mode, id} of every blob/gitlink under a tree */
    flatten(treeId) {
      let f = this.flatCache.get(treeId); if (f) return f;
      f = new Map();
      const walk = (id, prefix) => { for (const e of this.readTree(id)) { const p = prefix + e.name; if (O.isTreeMode(e.mode)) walk(e.id, p + '/'); else f.set(p, { mode: e.mode, id: e.id }); } };
      if (treeId !== O.EMPTY_TREE || this.odb.has(treeId)) walk(treeId, '');
      if (this.flatCache.size > 500) this.flatCache.clear();
      this.flatCache.set(treeId, f); return f;
    }
    /** write the tree objects for a flat map and return the root tree id */
    treeFromFlat(flat) {
      const root = { files: [], dirs: new Map() };
      for (const [path, e] of flat) {
        const parts = path.split('/'); let n = root;
        for (let i = 0; i < parts.length - 1; i++) { let d = n.dirs.get(parts[i]); if (!d) n.dirs.set(parts[i], d = { files: [], dirs: new Map() }); n = d; }
        n.files.push({ mode: e.mode, name: parts[parts.length - 1], id: e.id });
      }
      const write = (n) => { const entries = n.files.slice(); for (const [name, d] of n.dirs) entries.push({ mode: MODE.TREE, name, id: write(d) }); return this.writeTree(entries); };
      return write(root);
    }
    treeOfCommit(id) { return this.readCommit(id).tree; }

    // ---- refs, HEAD, reflogs
    getRef(name) { return this.refs.get(name) || null; }
    headTarget() { return this.head.ref || null; }
    headId() { return this.head.ref ? this.refs.get(this.head.ref) || null : this.head.id; }
    currentBranch() { return this.head.ref ? this.head.ref.replace(/^refs\/heads\//, '') : null; }
    listRefs(prefix) { return [...this.refs.entries()].filter(([k]) => !prefix || k.startsWith(prefix)).sort((a, b) => B.cmpStr(a[0], b[0])); }
    reflog(name) { return this.reflogs.get(name) || []; }
    logTo(name, oldId, newId, msg) {
      const w = this.ident('committer'); let l = this.reflogs.get(name); if (!l) this.reflogs.set(name, l = []);
      l.push({ old: oldId || '0'.repeat(40), new: newId, name: w.name, email: w.email, ts: w.ts, tz: w.tz, msg });
    }
    /** move a ref (and log it). If HEAD points at it, HEAD's log gets the entry as well. */
    updateRef(name, newId, msg, opts) {
      const old = this.refs.get(name) || null;
      this.refs.set(name, newId);
      if (!(opts && opts.noLog) && old !== newId) { this.logTo(name, old, newId, msg || ''); if (this.head.ref === name) this.logTo('HEAD', old, newId, msg || ''); }
      return old;
    }
    deleteRef(name) { this.refs.delete(name); this.reflogs.delete(name); }
    /** point HEAD at a branch (attached) */
    setHeadRef(ref, msg, opts) {
      const oldId = this.headId(); this.head = { ref };
      const newId = this.refs.get(ref) || null;
      if (!(opts && opts.noLog) && newId) this.logTo('HEAD', oldId, newId, msg || '');
    }
    detach(id, msg) { const oldId = this.headId(); this.head = { id }; if (oldId !== id || msg) this.logTo('HEAD', oldId, id, msg || ''); }
    /** advance whatever HEAD is on (branch or detached) */
    moveHead(id, msg) { if (this.head.ref) this.updateRef(this.head.ref, id, msg); else this.detach(id, msg); }

    // ---- the working tree
    fileData(p) { const f = this.work.get(p); return f ? f.data : null; }
    workIdOf(f) { let id = this.hashCache.get(f.data); if (!id) { id = O.hashObject('blob', f.data); this.hashCache.set(f.data, id); } return id; }
    workDirExists(d) { const pre = d + '/'; for (const k of this.work.keys()) if (k.startsWith(pre)) return true; return false; }
    /** write a file (user level: fails when a directory or file is in the way) */
    writeFile(p, data, mode) {
      if (typeof data === 'string') data = B.utf8(data);
      const parts = p.split('/'); for (let i = 1; i < parts.length; i++) if (this.work.has(parts.slice(0, i).join('/'))) throw new Error(`cannot create '${p}': '${parts.slice(0, i).join('/')}' is a file`);
      if (this.workDirExists(p)) throw new Error(`cannot write '${p}': it is a directory`);
      const old = this.work.get(p); this.work.set(p, { data, mode: mode || (old && old.mode) || MODE.FILE });
    }
    /** checkout-level write: replaces whatever is in the way */
    forceWrite(p, data, mode) {
      const parts = p.split('/'); for (let i = 1; i < parts.length; i++) this.work.delete(parts.slice(0, i).join('/'));
      const pre = p + '/'; for (const k of [...this.work.keys()]) if (k.startsWith(pre)) this.work.delete(k);
      this.work.set(p, { data, mode });
    }
    removeFile(p) { this.work.delete(p); }
    workPaths() { return [...this.work.keys()].sort(B.cmpStr); }
    /** snapshot of the working tree as flat {mode, id} (hashing as needed) */
    workFlat(onlyPaths) {
      const m = new Map(); for (const [p, f] of this.work) { if (onlyPaths && !onlyPaths.has(p)) continue; m.set(p, { mode: f.mode, id: this.workIdOf(f) }); } return m;
    }

    // ---- config
    getConfig(k) { return this.config.get(k.toLowerCase()) ?? (k.toLowerCase().startsWith('user.') ? this.config.get(k.toLowerCase()) : undefined); }
    setConfig(k, v) { this.config.set(k.toLowerCase(), v); }

    // ---- ignore
    ignoreRules() {
      const rules = []; for (const p of this.work.keys()) { if (p === '.gitignore' || p.endsWith('/.gitignore')) rules.push(...parseIgnore(B.text(this.work.get(p).data), p === '.gitignore' ? '' : p.slice(0, -10))); }
      const ex = this.work.get('.git/info/exclude'); if (ex) rules.unshift(...parseIgnore(B.text(ex.data), ''));
      return rules;
    }
    makeIgnorer() {
      const rules = this.ignoreRules(); if (!rules.length) return () => false;
      const test = (path, isDir) => {
        let res = false;
        for (const r of rules) {
          if (r.base && !path.startsWith(r.base + '/')) continue;
          const rel = r.base ? path.slice(r.base.length + 1) : path;
          if (r.dirOnly && !isDir) continue;
          const hit = r.anchored ? r.re.test(rel) : r.re.test(rel.split('/').pop());
          if (hit) res = !r.neg;
        }
        return res;
      };
      return (path) => { // a path is ignored when it or any parent directory is
        const parts = path.split('/'); for (let i = 1; i < parts.length; i++) if (test(parts.slice(0, i).join('/'), true)) return true;
        return test(path, false);
      };
    }

    // ---- snapshots (used by the UI to animate operations)
    snapshotRefs() { return { refs: new Map(this.refs), head: { ...this.head } }; }
  }

  // ---------------------------------------------------------------- index file (DIRC v2) read/write
  function writeIndexFile(index, workStat) {
    const rows = index.rows(), parts = [], hdr = new Uint8Array(12);
    hdr.set(B.utf8('DIRC')); hdr.set(B.be32(2), 4); hdr.set(B.be32(rows.length), 8); parts.push(hdr);
    for (const r of rows) {
      const nameB = B.utf8(r.path), len = 62 + nameB.length, padn = 8 - (len % 8), e = new Uint8Array(len + padn), dv = new DataView(e.buffer);
      const st = (workStat && workStat(r.path)) || { size: 0, mtime: 0 };
      dv.setUint32(8, st.mtime >>> 0); dv.setUint32(24, parseInt(r.mode, 8)); dv.setUint32(36, st.size >>> 0);
      e.set(B.fromHex(r.id), 40); dv.setUint16(60, (r.stage << 12) | Math.min(nameB.length, 0xFFF)); e.set(nameB, 62);
      parts.push(e);
    }
    const body = B.concat(parts); return B.concat([body, B.fromHex(B.sha1(body))]);
  }
  function readIndexFile(u8) {
    if (B.text(u8.subarray(0, 4)) !== 'DIRC') throw new Error('bad index signature');
    const ver = B.rd32(u8, 4), n = B.rd32(u8, 8); if (ver !== 2 && ver !== 3) throw new Error('unsupported index version ' + ver);
    if (B.hex(u8.subarray(u8.length - 20)) !== B.sha1(u8.subarray(0, u8.length - 20))) throw new Error('index checksum mismatch');
    const idx = new Index(); let p = 12; const dv = new DataView(u8.buffer, u8.byteOffset, u8.length); const stages = new Map();
    for (let i = 0; i < n; i++) {
      const start = p, mode = dv.getUint32(p + 24).toString(8), id = B.hex(u8.subarray(p + 40, p + 60)), flags = dv.getUint16(p + 60); p += 62;
      if (ver === 3 && (flags & 0x4000)) p += 2;
      let nl = p; while (u8[nl] !== 0) nl++; const path = B.text(u8.subarray(p, nl)); p = nl; const used = p - start; p = start + ((used + 8) & ~7);
      const stage = (flags >> 12) & 3, m = O.normMode(mode);
      if (stage === 0) idx.set(path, m, id); else { let u = stages.get(path); if (!u) stages.set(path, u = {}); u[stage] = { mode: m, id }; }
    }
    for (const [path, u] of stages) idx.setUnmerged(path, u);
    return idx;
  }

  return { Repo, Index, same, parseIgnore, pathspecMatch, writeIndexFile, readIndexFile };
});
