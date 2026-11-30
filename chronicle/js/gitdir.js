/* CHRONICLE - gitdir.js : a repository as files. exportEntries() lays a work tree and a real `.git` directory (loose objects, packs with
 * .idx, refs, packed-refs on import, HEAD, index, reflogs, config) so that real git can open it; importEntries() reads such a layout
 * (written by us or by real git) back. exportTar / importTar wrap that with tar.js. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'), require('./objects.js'), require('./inflate.js'), require('./repo.js'), require('./tar.js'), require('./pack.js'));
  else { root.Chron = root.Chron || {}; root.Chron.gitdir = factory(root.Chron.bytes, root.Chron.objects, root.Chron.inflate, root.Chron.repo, root.Chron.tar, root.Chron.pack); }
})(typeof window !== 'undefined' ? window : globalThis, function (B, O, I, R, T, P) {
  'use strict';
  const ZERO = '0'.repeat(40);

  function configText(repo) {
    let s = '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n';
    const sections = new Map();
    for (const [k, v] of repo.config) { if (k.startsWith('core.')) continue; const i = k.indexOf('.'), sec = k.slice(0, i), key = k.slice(i + 1); if (!sections.has(sec)) sections.set(sec, []); sections.get(sec).push([key, v]); }
    for (const [sec, kv] of sections) { const m = /^([^.]+)\.(.+)$/.exec(sec); s += m ? `[${m[1]} "${m[2]}"]\n` : `[${sec}]\n`; for (const [k, v] of kv) s += `\t${k} = ${v}\n`; }
    return s;
  }
  const reflogText = (log) => log.map((e) => `${e.old} ${e.new} ${e.name} <${e.email}> ${e.ts} ${e.tz}\t${e.msg}\n`).join('');

  /** -> [{path, data, mode, type, link}] ; `level` is the zlib level for loose objects */
  function exportEntries(repo, opts) {
    opts = opts || {}; const E = []; const f = (path, data, mode) => E.push({ path, data: typeof data === 'string' ? B.utf8(data) : data, mode: mode || 0o644, type: 'file' });
    const g = '.git/', mt = opts.mtime || 0;
    for (const d of ['objects/info', 'objects/pack', 'refs/heads', 'refs/tags', 'info', 'hooks', 'branches']) E.push({ path: g + d, type: 'dir', mode: 0o755 });
    f(g + 'HEAD', repo.head.ref ? `ref: ${repo.head.ref}\n` : (repo.head.id || ZERO) + '\n');
    f(g + 'config', configText(repo)); f(g + 'description', 'Unnamed repository; edit this file to name the repository.\n');
    f(g + 'info/exclude', '# Chronicle export\n');
    for (const [name, id] of repo.refs) f(g + name, id + '\n');
    for (const [id, ob] of repo.odb.loose) f(g + `objects/${id.slice(0, 2)}/${id.slice(2)}`, repo.odb.looseBytes(id, opts.level), 0o444);
    for (const p of repo.odb.packs) { f(g + `objects/pack/pack-${p.name}.pack`, p.pack, 0o444); f(g + `objects/pack/pack-${p.name}.idx`, p.idxBytes, 0o444); }
    for (const [name, log] of repo.reflogs) if (log.length) f(g + 'logs/' + name, reflogText(log));
    const st = repo.state;
    if (st.origHead) f(g + 'ORIG_HEAD', st.origHead + '\n');
    if (st.merge) { f(g + 'MERGE_HEAD', st.merge.heads.join('\n') + '\n'); f(g + 'MERGE_MSG', st.merge.msg); f(g + 'MERGE_MODE', ''); }
    if (st.cherryPick) f(g + 'CHERRY_PICK_HEAD', st.cherryPick.commit + '\n');
    if (st.revert) f(g + 'REVERT_HEAD', st.revert.commit + '\n');
    f(g + 'chronicle-state.json', JSON.stringify({ state: st, version: 1 }));
    f(g + 'index', R.writeIndexFile(repo.index, (p) => { const w = repo.work.get(p); return w ? { size: w.data.length, mtime: 0 } : null; }));
    for (const [p, w] of repo.work) {
      if (w.mode === O.MODE.LINK) E.push({ path: p, type: 'symlink', link: B.text(w.data), mode: 0o777 });
      else f(p, w.data, w.mode === O.MODE.EXEC ? 0o755 : 0o644);
    }
    return E;
  }
  const exportTar = (repo, opts) => T.writeTar(exportEntries(repo, opts));

  const parseConfig = (text) => {
    const out = new Map(); let sec = '';
    for (let line of text.split('\n')) {
      line = line.trim(); if (!line || line[0] === '#' || line[0] === ';') continue;
      const m = /^\[([^\s\]"]+)(?:\s+"(.*)")?\]$/.exec(line); if (m) { sec = m[1].toLowerCase() + (m[2] ? '.' + m[2] : ''); continue; }
      const kv = /^([A-Za-z][\w-]*)\s*=\s*(.*)$/.exec(line); if (kv) out.set((sec + '.' + kv[1]).toLowerCase(), kv[2].replace(/^"(.*)"$/, '$1'));
    }
    return out;
  };

  /** entries: [{path, data, type, link, mode}] -> Repo. Works for repositories written by real git as well. */
  function importEntries(entries, opts) {
    opts = opts || {}; const repo = new R.Repo(opts), files = new Map();
    for (const e of entries) if (e.type === 'file' || e.type === 'symlink') files.set(e.path, e);
    const read = (p) => { const e = files.get('.git/' + p); return e ? e.data : null; };
    const readText = (p) => { const d = read(p); return d ? B.text(d).replace(/\s+$/, '') : null; };
    const gitFiles = [...files.keys()].filter((p) => p.startsWith('.git/'));
    // objects
    const packs = new Map();
    for (const p of gitFiles) {
      let m;
      if ((m = /^\.git\/objects\/([0-9a-f]{2})\/([0-9a-f]{38})$/.exec(p))) {
        const raw = I.zlibDecompress(files.get(p).data).data; let nul = raw.indexOf(0); const hdr = B.text(raw.subarray(0, nul)).split(' ');
        if (+hdr[1] !== raw.length - nul - 1) throw new Error('loose object size mismatch: ' + m[1] + m[2]);
        repo.odb.loose.set(m[1] + m[2], { type: hdr[0], data: raw.slice(nul + 1) });
      } else if ((m = /^\.git\/objects\/pack\/(pack-[0-9a-f]+)\.(pack|idx)$/.exec(p))) { if (!packs.has(m[1])) packs.set(m[1], {}); packs.get(m[1])[m[2]] = files.get(p).data; }
    }
    for (const [, pk] of packs) if (pk.pack) repo.odb.addPack(pk.pack, pk.idx);
    // refs
    const headTxt = readText('HEAD');
    for (const p of gitFiles) { const m = /^\.git\/(refs\/.+)$/.exec(p); if (m) { const v = readText(m[1]); if (v && /^[0-9a-f]{40}$/.test(v)) repo.refs.set(m[1], v); } }
    const packed = readText('packed-refs');
    if (packed) for (const line of packed.split('\n')) { if (!line || line[0] === '#' || line[0] === '^') continue; const [id, name] = line.split(' '); if (/^[0-9a-f]{40}$/.test(id) && !repo.refs.has(name)) repo.refs.set(name, id); }
    repo.head = headTxt && headTxt.startsWith('ref: ') ? { ref: headTxt.slice(5).trim() } : { id: headTxt };
    // reflogs
    for (const p of gitFiles) {
      const m = /^\.git\/logs\/(.+)$/.exec(p); if (!m) continue; const log = [];
      for (const line of B.text(files.get(p).data).split('\n')) { const mm = /^([0-9a-f]{40}) ([0-9a-f]{40}) (.*?) <([^>]*)> (\d+) ([+-]\d{4})(?:\t(.*))?$/.exec(line); if (mm) log.push({ old: mm[1], new: mm[2], name: mm[3], email: mm[4], ts: +mm[5], tz: mm[6], msg: mm[7] || '' }); }
      repo.reflogs.set(m[1], log);
    }
    // config
    const cfgText = readText('config'); if (cfgText) for (const [k, v] of parseConfig(cfgText)) repo.config.set(k, v);
    // state
    for (const [file, key] of [['ORIG_HEAD', 'origHead']]) { const v = readText(file); if (v) repo.state[key] = v.split('\n')[0]; }
    const sj = read('chronicle-state.json'); if (sj) { try { Object.assign(repo.state, JSON.parse(B.text(sj)).state || {}); } catch (e) { /* ignore a damaged state file */ } }
    else { const mh = readText('MERGE_HEAD'); if (mh) repo.state.merge = { heads: mh.split('\n'), msg: readText('MERGE_MSG') || 'Merge\n' + '' }; }
    // index and work tree
    const ix = read('index'); if (ix) repo.index = R.readIndexFile(ix);
    for (const [p, e] of files) { if (p.startsWith('.git/')) continue; if (e.type === 'symlink') repo.work.set(p, { data: B.utf8(e.link), mode: O.MODE.LINK }); else repo.work.set(p, { data: e.data, mode: (e.mode & 0o111) ? O.MODE.EXEC : O.MODE.FILE }); }
    return repo;
  }
  const importTar = (u8, opts) => importEntries(T.readTar(u8), opts);

  return { exportEntries, exportTar, importEntries, importTar, parseConfig, configText };
});
