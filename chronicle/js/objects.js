/* CHRONICLE - objects.js : the Git object model with byte-exact serialisation: blob, tree, commit, annotated tag.
 * id = SHA-1 of  "<type> <length>\0" + body.  Trees are sorted the way git sorts them (a directory name compares as if it ended in "/"). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bytes.js'));
  else { root.Chron = root.Chron || {}; root.Chron.objects = factory(root.Chron.bytes); }
})(typeof window !== 'undefined' ? window : globalThis, function (B) {
  'use strict';
  const MODE = { FILE: '100644', EXEC: '100755', LINK: '120000', TREE: '040000', GITLINK: '160000' };
  const isTreeMode = (m) => m === '040000' || m === '40000';
  const normMode = (m) => { m = String(m); if (m.length === 5) m = '0' + m; return m; };
  /** The canonical mode git would record for a file mode (anything with an exec bit is 100755; symlink and gitlink kept). */
  const canonMode = (m) => { const n = typeof m === 'number' ? m : parseInt(m, 8); if ((n & 0o170000) === 0o120000) return MODE.LINK; if ((n & 0o170000) === 0o160000) return MODE.GITLINK; if ((n & 0o170000) === 0o040000) return MODE.TREE; return n & 0o100 ? MODE.EXEC : MODE.FILE; };
  const typeOfMode = (m) => (isTreeMode(m) ? 'tree' : m === MODE.GITLINK ? 'commit' : 'blob');

  function header(type, len) { return B.utf8(type + ' ' + len + '\0'); }
  /** The exact byte string that is hashed (and stored, after compression). */
  function frame(type, body) { return B.concat([header(type, body.length), body]); }
  const hashObject = (type, body) => B.sha1(frame(type, body));
  const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

  // ---- trees ----
  function sortEntries(entries) {
    return entries.slice().sort((a, b) => B.cmpStr(a.name + (isTreeMode(a.mode) ? '/' : ''), b.name + (isTreeMode(b.mode) ? '/' : '')));
  }
  function serializeTree(entries) {
    const parts = [];
    for (const e of sortEntries(entries)) {
      let m = String(e.mode); if (isTreeMode(m)) m = '40000'; else if (m.length === 6 && m[0] === '0') m = m.slice(1);
      parts.push(B.utf8(m + ' ' + e.name + '\0'), B.fromHex(e.id));
    }
    return B.concat(parts);
  }
  function parseTree(body) {
    const entries = []; let p = 0;
    while (p < body.length) {
      let sp = p; while (body[sp] !== 32) { if (sp >= body.length) throw new Error('corrupt tree'); sp++; }
      let nul = sp + 1; while (body[nul] !== 0) { if (nul >= body.length) throw new Error('corrupt tree'); nul++; }
      if (nul + 21 > body.length) throw new Error('corrupt tree: truncated entry');
      entries.push({ mode: normMode(B.text(body.subarray(p, sp))), name: B.text(body.subarray(sp + 1, nul)), id: B.hex(body.subarray(nul + 1, nul + 21)) });
      p = nul + 21;
    }
    return entries;
  }

  // ---- identities, commits, tags ----
  const fmtTz = (tz) => (typeof tz === 'string' ? tz : (tz < 0 ? '-' : '+') + String(Math.floor(Math.abs(tz) / 60)).padStart(2, '0') + String(Math.abs(tz) % 60).padStart(2, '0'));
  const fmtIdent = (p) => `${p.name} <${p.email}> ${p.ts} ${fmtTz(p.tz === undefined ? '+0000' : p.tz)}`;
  function parseIdent(s) {
    const m = /^(.*?) ?<([^>]*)> (-?\d+) ([+-]\d{4})$/.exec(s);
    if (!m) { const m2 = /^(.*?) ?<([^>]*)>/.exec(s); return m2 ? { name: m2[1], email: m2[2], ts: 0, tz: '+0000', raw: s } : { name: s, email: '', ts: 0, tz: '+0000', raw: s }; }
    return { name: m[1], email: m[2], ts: +m[3], tz: m[4], raw: s };
  }
  /** c: {tree, parents[], author, committer, message, extra:[[key, value]...]}  (author/committer: {name,email,ts,tz}) */
  function serializeCommit(c) {
    let s = 'tree ' + c.tree + '\n';
    for (const p of c.parents || []) s += 'parent ' + p + '\n';
    s += 'author ' + fmtIdent(c.author) + '\ncommitter ' + fmtIdent(c.committer || c.author) + '\n';
    for (const [k, v] of c.extra || []) s += k + ' ' + String(v).replace(/\n/g, '\n ') + '\n';
    s += '\n' + c.message;
    return B.utf8(s);
  }
  function parseCommit(body) {
    const txt = B.text(body), cut = txt.indexOf('\n\n');
    const head = cut < 0 ? txt : txt.slice(0, cut), message = cut < 0 ? '' : txt.slice(cut + 2);
    const c = { tree: null, parents: [], author: null, committer: null, extra: [], message };
    const lines = head.split('\n'); let cur = null;
    for (const ln of lines) {
      if (ln[0] === ' ' && cur) { cur[1] += '\n' + ln.slice(1); continue; }
      const sp = ln.indexOf(' '); const k = sp < 0 ? ln : ln.slice(0, sp), v = sp < 0 ? '' : ln.slice(sp + 1);
      if (k === 'tree' && !c.tree) c.tree = v; else if (k === 'parent') c.parents.push(v);
      else if (k === 'author' && !c.author) c.author = parseIdent(v); else if (k === 'committer' && !c.committer) c.committer = parseIdent(v);
      else { cur = [k, v]; c.extra.push(cur); }
    }
    if (!c.tree) throw new Error('corrupt commit: no tree');
    c.subject = message.split('\n')[0];
    return c;
  }
  function serializeTag(t) {
    return B.utf8(`object ${t.object}\ntype ${t.type}\ntag ${t.tag}\n` + (t.tagger ? 'tagger ' + fmtIdent(t.tagger) + '\n' : '') + '\n' + t.message);
  }
  function parseTag(body) {
    const txt = B.text(body), cut = txt.indexOf('\n\n'), head = cut < 0 ? txt : txt.slice(0, cut), t = { message: cut < 0 ? '' : txt.slice(cut + 2) };
    for (const ln of head.split('\n')) { const sp = ln.indexOf(' '); const k = ln.slice(0, sp), v = ln.slice(sp + 1); if (k === 'object') t.object = v; else if (k === 'type') t.type = v; else if (k === 'tag') t.tag = v; else if (k === 'tagger') t.tagger = parseIdent(v); }
    return t;
  }
  return { MODE, isTreeMode, normMode, canonMode, typeOfMode, frame, header, hashObject, EMPTY_TREE, sortEntries, serializeTree, parseTree, fmtIdent, parseIdent, fmtTz, serializeCommit, parseCommit, serializeTag, parseTag };
});
