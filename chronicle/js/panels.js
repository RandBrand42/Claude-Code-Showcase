/* CHRONICLE - panels.js : the work tree, the editor, the three-pane staging view, the object inspector and the merge-conflict resolver. */
(function (root, factory) { root.Chron = root.Chron || {}; root.Chron.panels = factory(root.Chron); })(typeof window !== 'undefined' ? window : globalThis, function (Ch) {
  'use strict';
  const B = Ch.bytes, O = Ch.objects, V = Ch.revs, X = Ch.xdiff, D = Ch.deflate;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const h = (id, n) => `<button type="button" class="hash" data-hash="${id}">${id.slice(0, n || 7)}</button>`;
  const ICON_FILE = '<svg class="ico" viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6zM14 3v4h4"/></svg>', ICON_DIR = '<svg class="ico" viewBox="0 0 24 24"><path d="M3 6.5h6l2 2.5h10v9.5H3z"/></svg>';

  // ================================================================ work tree
  class FileTree {
    constructor(app, root) { this.app = app; this.root = root; this.closed = new Set(); this.selected = null; root.addEventListener('click', (e) => this.click(e)); root.addEventListener('change', (e) => this.change(e)); }
    entries() {
      const r = this.app.repo, g = this.app.git, st = g.statusData(), info = new Map();
      for (const e of st.entries) info.set(e.path, e);
      for (const u of st.untracked) { if (u.endsWith('/')) { for (const p of r.workPaths()) if (p.startsWith(u) && !r.index.has(p)) info.set(p, { path: p, x: '?', y: '?' }); } else info.set(u, { path: u, x: '?', y: '?' }); }
      const paths = new Set([...r.workPaths().filter((p) => !p.startsWith('.git/')), ...r.index.paths(), ...(r.headId() ? r.flatten(r.readCommit(r.headId()).tree).keys() : [])]);
      return { paths: [...paths].sort(B.cmpStr), info };
    }
    render() {
      const { paths, info } = this.entries(); const r = this.app.repo; let html = ''; const dirsDone = new Set();
      for (const p of paths) {
        const parts = p.split('/'); let hidden = false;
        for (let i = 1; i < parts.length; i++) { const d = parts.slice(0, i).join('/'); if (this.closed.has(d)) { hidden = true; break; } }
        for (let i = 1; i < parts.length; i++) { const d = parts.slice(0, i).join('/'); if (!dirsDone.has(d)) { dirsDone.add(d); const hid = [...Array(i - 1).keys()].some((k) => this.closed.has(parts.slice(0, k + 1).join('/'))); if (!hid) html += `<div class="tr dir" role="treeitem" data-dir="${esc(d)}" style="padding-left:${4 + (i - 1) * 14}px"><span class="ck ph"></span>${ICON_DIR}<span class="nm">${esc(parts[i - 1])}/</span></div>`; } }
        if (hidden) continue;
        const e = info.get(p), exists = r.work.has(p); let code = '', cls = '', ck = '<span class="ck ph"></span>', title = '';
        if (e) {
          if (e.unmerged) { code = 'U'; cls = 'U'; title = 'unresolved conflict: open the Conflicts tab'; }
          else if (e.x === '?') { code = '?'; cls = 'Q'; ck = `<input class="ck" type="checkbox" data-path="${esc(p)}" data-act="add" aria-label="Stage ${esc(p)}" title="Check = git add">`; }
          else {
            const staged = e.x !== ' ', unstaged = e.y !== ' ';
            code = staged ? (e.x === 'R' ? 'R' : e.x) : e.y; cls = (staged ? e.x : e.y) === 'A' ? 'A' : code === 'D' ? 'D' : 'M';
            ck = `<input class="ck" type="checkbox" data-path="${esc(p)}" data-act="${staged && !unstaged ? 'unstage' : 'add'}" ${staged && !unstaged ? 'checked' : ''} aria-label="${staged && !unstaged ? 'Unstage' : 'Stage'} ${esc(p)}" title="${staged && !unstaged ? 'Checked: staged. Uncheck = git restore --staged' : staged ? 'Staged, with more changes: check = git add' : 'Check = git add'}">`;
            if (staged && unstaged) ck = ck.replace('type="checkbox"', 'type="checkbox" data-partial="1"');
          }
        }
        const sel = this.selected === p ? ' sel' : '';
        html += `<div class="tr file${sel}" role="treeitem" data-path="${esc(p)}" style="padding-left:${4 + (parts.length - 1) * 14}px">${ck}${ICON_FILE}<span class="nm" ${exists ? '' : 'style="text-decoration:line-through;opacity:.6"'}>${esc(parts[parts.length - 1])}</span>${code ? `<span class="st ${cls}" title="${esc(title)}">${code}</span>` : ''}</div>`;
      }
      this.root.innerHTML = html || '<div class="hint" style="padding:12px">The work tree is empty. Try <code>echo hello > hello.txt</code> in the terminal.</div>';
      for (const c of this.root.querySelectorAll('input[data-partial]')) c.indeterminate = true;
    }
    click(e) {
      const d = e.target.closest('[data-dir]'); if (d) { const k = d.dataset.dir; if (this.closed.has(k)) this.closed.delete(k); else this.closed.add(k); this.render(); return; }
      if (e.target.closest('.ck')) return;
      const f = e.target.closest('[data-path]'); if (!f) return; this.select(f.dataset.path);
      if (this.app.repo.index.isUnmerged(f.dataset.path)) this.app.openPanel('conflict'); else this.app.openFile(f.dataset.path);
    }
    select(p) { this.selected = p; this.render(); }
    change(e) {
      const c = e.target.closest('input.ck'); if (!c || !c.dataset.path) return; const p = c.dataset.path, q = /[^\w./-]/.test(p) ? `"${p}"` : p;
      const act = c.dataset.act; this.app.term.typeAndRun(act === 'add' ? `git add -- ${q}` : this.app.repo.headId() ? `git restore --staged -- ${q}` : `git rm --cached -- ${q}`, 0);
    }
  }

  // ================================================================ editor
  class Editor {
    constructor(app, root) { this.app = app; this.root = root; this.path = null; this.dirty = false; this.build(); }
    build() {
      this.root.innerHTML = `<div class="editor"><div class="bar"><b id="edName">No file open</b><span class="chip" id="edState" hidden></span><span class="grow" style="flex:1"></span><button class="btn sm" id="edSave" type="button" disabled>Save</button><button class="btn sm ghost" id="edStage" type="button" disabled title="Save and run git add">Stage</button><button class="btn sm ghost" id="edRevert" type="button" disabled title="git restore: throw the changes away">Discard</button></div>
      <div class="edwrap"><div class="gut" id="edGut">1</div><textarea id="edText" spellcheck="false" aria-label="File contents" disabled placeholder="Click a file in the work tree, or run: edit README.md"></textarea></div><div class="status" id="edStatus">Edit a file, then stage it with the checkbox in the work tree (that is git add) and commit in the terminal.</div></div>`;
      const q = (id) => this.root.querySelector('#' + id); this.nameEl = q('edName'); this.text = q('edText'); this.gut = q('edGut'); this.statusEl = q('edStatus'); this.stateEl = q('edState');
      this.saveBtn = q('edSave'); this.stageBtn = q('edStage'); this.revBtn = q('edRevert');
      this.text.addEventListener('input', () => { this.dirty = true; this.saveBtn.disabled = false; this.lines(); this.statusEl.textContent = 'unsaved changes (Ctrl+S saves)'; });
      this.text.addEventListener('scroll', () => { this.gut.scrollTop = this.text.scrollTop; });
      this.text.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); this.save(); } else if (e.key === 'Escape') { this.text.blur(); this.app.term.input.focus(); } else if (e.key === 'Tab') { e.preventDefault(); document.execCommand && document.execCommand('insertText', false, '  '); } });
      this.text.addEventListener('blur', () => { if (this.dirty) this.save(true); });
      this.saveBtn.addEventListener('click', () => this.save()); this.stageBtn.addEventListener('click', () => { this.save(true); this.app.term.typeAndRun(`git add -- ${this.path}`, 0); });
      this.revBtn.addEventListener('click', () => { if (this.path) this.app.term.typeAndRun(`git restore -- ${this.path}`, 0); });
    }
    lines() { const n = this.text.value.split('\n').length; this.gut.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n'); }
    open(path) {
      const f = this.app.repo.work.get(path); this.path = path; this.nameEl.textContent = path; this.dirty = false;
      if (!f) { this.text.value = ''; this.text.disabled = true; this.statusEl.textContent = 'This file is deleted in the work tree. git restore ' + path + ' brings it back.'; this.revBtn.disabled = false; this.saveBtn.disabled = true; this.stageBtn.disabled = false; this.lines(); return; }
      const bin = Ch.diffgen.isBinary(f.data); this.text.disabled = bin; this.text.value = bin ? `(binary file, ${f.data.length} bytes)` : B.text(f.data); this.lines();
      this.saveBtn.disabled = true; this.stageBtn.disabled = bin; this.revBtn.disabled = false; this.stateEl.hidden = f.mode === O.MODE.FILE; this.stateEl.textContent = f.mode === O.MODE.EXEC ? 'executable' : f.mode === O.MODE.LINK ? 'symlink' : '';
      this.statusEl.textContent = `${f.data.length} bytes, blob ${this.app.repo.workIdOf(f).slice(0, 7)} if staged`;
    }
    save(quiet) {
      if (!this.path || this.text.disabled) return; try { this.app.repo.writeFile(this.path, this.text.value); } catch (e) { this.statusEl.textContent = e.message; return; }
      this.dirty = false; this.saveBtn.disabled = true; this.statusEl.textContent = 'saved'; this.app.afterWrite(this.path, !quiet);
    }
  }

  // ================================================================ three-pane staging view
  class StagingView {
    constructor(app, root) { this.app = app; this.root = root; this.path = null; root.addEventListener('click', (e) => { const b = e.target.closest('[data-cmd]'); if (b) this.app.term.typeAndRun(b.dataset.cmd, 0); const s = e.target.closest('select'); void s; }); root.addEventListener('change', (e) => { if (e.target.id === 'stPick') { this.path = e.target.value; this.render(); } }); }
    changed() { const st = this.app.git.statusData(); const set = new Set([...st.entries.map((e) => e.path), ...st.untracked.filter((u) => !u.endsWith('/'))]); return [...set].sort(B.cmpStr); }
    show(path) { this.path = path; }
    render() {
      const r = this.app.repo, list = this.changed(); if (!this.path || (!list.includes(this.path) && !r.work.has(this.path) && !r.index.has(this.path))) this.path = list[0] || null;
      const p = this.path;
      let html = `<h3>Three places a file lives</h3><p>The <b>work tree</b> is what you edit, the <b>index</b> is what the next commit will contain, <b>HEAD</b> is the last commit. <code>git add</code> copies left to middle, <code>git commit</code> copies middle to right.</p>`;
      html += `<div class="row" style="margin-bottom:8px"><select id="stPick" aria-label="File" style="flex:1;min-width:0;background:var(--raise);border:1px solid var(--line2);border-radius:8px;padding:5px 8px">${(list.length ? list : [p || '']).map((x) => `<option ${x === p ? 'selected' : ''}>${esc(x || '(no changes)')}</option>`).join('')}</select></div>`;
      if (!p) { this.root.innerHTML = html + '<p class="hint">No file differs between the three places. Edit something and come back.</p>'; return; }
      const head = r.headId() ? r.flatten(r.readCommit(r.headId()).tree).get(p) : null, idx = r.index.get(p), wf = r.work.get(p);
      const text = (e) => (e ? B.bin(r.blob(e.id)) : null), wt = wf ? B.bin(wf.data) : null, it = text(idx), ht = text(head);
      const lines = (s) => (s === null ? null : X.splitLines(s));
      const mark = (a, b) => { // lines of a that are new or changed relative to b
        const A = lines(a), Bl = lines(b); if (A === null) return null; if (Bl === null) return A.map(() => 'a');
        const d = X.diffRecords(Bl, A, { algorithm: 'myers' }); const m = A.map(() => ''); for (const s of d.script) for (let i = 0; i < s.chg2; i++) m[s.i2 + i] = 'a'; return m;
      };
      const pane = (title, ent, content, marks, ids) => {
        const ls = lines(content); const body = ls === null ? '(absent)' : ls.map((l, i) => `<i class="${marks ? marks[i] || '' : ''}">${esc(l.replace(/\n$/, '')) || ' '}</i>`).join('');
        return `<div class="tp ${ls === null ? 'empty' : ''}"><header><b>${title}</b>${ent ? `<span data-hash="${ent}">blob ${ent.slice(0, 7)}</span>` : '<span style="color:var(--faint);cursor:default">no blob</span>'}</header><pre>${ls === null ? body : body}</pre></div>`;
      };
      const wid = wf ? r.workIdOf(wf) : null;
      html += `<div class="three">${pane('Work tree', wid, wt, mark(wt, it), 0)}${pane('Index', idx && idx.id, it, mark(it, ht), 1)}${pane('HEAD', head && head.id, ht, null, 2)}</div>`;
      html += `<div class="arrows"><span>green = differs from the pane to its right</span></div><div class="row" style="margin-top:6px"><button class="btn sm" data-cmd="git add -- ${esc(p)}">git add</button><button class="btn sm ghost" data-cmd="git restore --staged -- ${esc(p)}">git restore --staged</button><button class="btn sm ghost" data-cmd="git restore -- ${esc(p)}">git restore</button></div>`;
      const same = (a, b) => (a && b ? a.id === b.id : !a && !b), wEnt = wf ? { id: wid } : null;
      const state = same(wEnt, idx) ? (same(idx, head) ? 'all three are identical: nothing to do' : 'staged: the next commit will contain this version') : same(idx, head) ? 'modified in the work tree, nothing staged' : 'staged, and changed again after staging (git add again to include the newest edit)';
      this.root.innerHTML = html + `<p class="hint" style="margin-top:10px">${state}</p>`;
    }
  }

  // ================================================================ object inspector
  class Inspector {
    constructor(app, root) { this.app = app; this.root = root; this.id = null; this.tab = 'content'; root.addEventListener('click', (e) => { const hh = e.target.closest('[data-hash]'); if (hh) { this.open(hh.dataset.hash); return; } const t = e.target.closest('[data-tab]'); if (t) { this.tab = t.dataset.tab; this.render(); return; } if (e.target.closest('#shaPlay')) this.play(); if (e.target.closest('#objGo')) this.go(); });
      root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'objIn') this.go(); }); }
    go() { const v = this.root.querySelector('#objIn').value.trim(); if (v) this.open(v); }
    open(any) {
      let id; try { id = V.resolve(this.app.repo, any); } catch (e) { this.app.toast(`No object matches "${any}"`); return false; }
      this.id = id; this.tab = 'content'; this.app.openPanel('object'); this.render(); return true;
    }
    where(id) { const r = this.app.repo; if (r.odb.loose.has(id)) return 'loose object'; for (const p of r.odb.packs) { const i = p.find(id); if (i >= 0) { const o = p.at(p.ix.offset(i)); return `pack-${p.name.slice(0, 7)}` + (o.depth ? `, delta depth ${o.depth} (${o.base === 'ofs' ? 'OFS_DELTA' : 'REF_DELTA'})` : ', stored whole'); } } return 'virtual (not stored)'; }
    hexdump(u8, max, hdLen) {
      let o = ''; const n = Math.min(u8.length, max);
      for (let i = 0; i < n; i += 8) { const row = u8.subarray(i, Math.min(i + 8, n)); let hx = '', tx = ''; row.forEach((b, k) => { const cls = i + k < hdLen ? ' class="hd"' : ''; hx += `<span${cls}>${b.toString(16).padStart(2, '0')}</span> `; tx += b >= 32 && b < 127 ? esc(String.fromCharCode(b)) : '.'; }); o += `<span class="o">${i.toString(16).padStart(4, '0')}</span><span class="b2">${hx}</span><span class="t">${tx}</span>`; }
      return `<div class="hex">${o}</div>` + (u8.length > max ? `<p class="fine">... ${u8.length - max} more bytes</p>` : '');
    }
    render() {
      const r = this.app.repo; const bar = `<div class="row" style="margin-bottom:10px"><input id="objIn" placeholder="paste a hash or a name like HEAD~2" value="" style="flex:1;min-width:0;height:30px;padding:0 10px;border-radius:8px;border:1px solid var(--line2);background:var(--raise);font:12px var(--mono)"><button class="btn sm" id="objGo" type="button">Inspect</button></div>`;
      if (!this.id || !r.odb.has(this.id)) { this.root.innerHTML = bar + `<h3>Object inspector</h3><p>Every hash in the app is clickable: in the graph, in the terminal output, in a tree. Click one to take that object apart: its raw bytes, the zlib wrapper around them, and the SHA-1 computation that produced its name.</p><p class="hint">Try <code>git log</code>, then click a hash.</p>`; return; }
      const ob = r.obj(this.id), type = ob.type, data = ob.data, framed = O.frame(type, data), hdLen = O.header(type, data.length).length;
      let html = bar + `<div class="obj-head"><span class="tag ${type}">${type}</span><b class="mono" style="font-size:12px;word-break:break-all">${this.id}</b></div><div class="fine" style="margin:-4px 0 8px">${data.length} bytes, ${this.where(this.id)}</div>`;
      html += `<div class="sub" role="tablist">${['content', 'raw', 'sha'].map((t) => `<button type="button" data-tab="${t}" class="${this.tab === t ? 'on' : ''}">${{ content: type === 'tree' ? 'Entries' : 'Content', raw: 'Raw bytes', sha: 'SHA-1' }[t]}</button>`).join('')}</div>`;
      if (this.tab === 'content') {
        if (type === 'blob') { const bin = Ch.diffgen.isBinary(data); html += bin ? `<p class="hint">binary content, first 256 bytes:</p>` + this.hexdump(data, 256, 0) : `<pre class="raw">${esc(B.text(data.subarray(0, 8000)))}${data.length > 8000 ? '\n...' : ''}</pre>`; }
        else if (type === 'tree') { html += r.readTree(this.id).map((e) => `<div class="entry"><span class="md">${e.mode}</span><span class="mono">${esc(e.name)}${O.isTreeMode(e.mode) ? '/' : ''}</span>${h(e.id)}</div>`).join('') + `<p class="fine" style="margin-top:8px">A tree is a sorted list of (mode, name, id). A directory name sorts as if it ended in "/".</p>`; }
        else if (type === 'commit') {
          const c = r.readCommit(this.id);
          html += `<dl class="kv"><dt>tree</dt><dd>${h(c.tree)}</dd>${c.parents.map((p, i) => `<dt>parent${c.parents.length > 1 ? ' ' + (i + 1) : ''}</dt><dd>${h(p)}</dd>`).join('')}<dt>author</dt><dd>${esc(c.author.name)} &lt;${esc(c.author.email)}&gt;<br><span class="fine">${new Date(c.author.ts * 1000).toISOString().replace('T', ' ').slice(0, 19)} UTC (${c.author.ts} ${c.author.tz})</span></dd><dt>committer</dt><dd>${esc(c.committer.name)}</dd></dl><div class="card" style="margin-top:10px"><pre class="raw">${esc(c.message)}</pre></div>`;
          const kids = []; for (const id of this.app.dag.order || []) { const cc = r.readCommit(id); if (cc.parents.includes(this.id)) kids.push(id); } if (kids.length) html += `<p class="fine">children: ${kids.map((k) => h(k)).join(' ')}</p>`;
        } else if (type === 'tag') { const t = r.readTag(this.id); html += `<dl class="kv"><dt>object</dt><dd>${h(t.object)}</dd><dt>type</dt><dd>${esc(t.type)}</dd><dt>tag</dt><dd>${esc(t.tag)}</dd><dt>tagger</dt><dd>${esc(t.tagger ? t.tagger.name : '')}</dd></dl><div class="card" style="margin-top:10px"><pre class="raw">${esc(t.message)}</pre></div>`; }
      } else if (this.tab === 'raw') {
        const z = D.zlibCompress(framed, { level: 1 }); const cmf = z[0], flg = z[1];
        html += `<div class="step-card"><b>1. What is hashed: a header, then the content</b><span class="fine">"${type} ${data.length}" + a NUL byte, then the ${data.length} content bytes. The header bytes are orange.</span></div>${this.hexdump(framed, 384, hdLen)}`;
        html += `<div class="step-card" style="margin-top:12px"><b>2. What is stored: the same bytes, deflated (zlib)</b><span class="fine">Loose objects live at <code>.git/objects/${this.id.slice(0, 2)}/${this.id.slice(2, 12)}...</code>. zlib header <code>${cmf.toString(16)} ${flg.toString(16)}</code> = deflate, 32 KiB window (CMF 0x${cmf.toString(16)}), check bits 0x${flg.toString(16)}; then ${z.length - 6} bytes of DEFLATE data; then the Adler-32 of the framed bytes <code>${Array.from(z.subarray(z.length - 4)).map((b) => b.toString(16).padStart(2, '0')).join('')}</code>. ${framed.length} bytes became ${z.length}.</span></div>${this.hexdump(z, 160, 2).replace('class="hd"', 'class="hd z"')}`;
      } else {
        const tr = B.sha1Trace(framed);
        html += `<div class="step-card"><b>1. Frame the object</b><span class="fine"><code>${esc(type)} ${data.length}\\0</code> + content = ${framed.length} bytes</span></div>`;
        html += `<div class="step-card"><b>2. Pad to a multiple of 64 bytes</b><span class="fine">append <code>0x80</code>, then zeros, then the length in bits (${framed.length * 8}) as a 64-bit big-endian number: ${tr.padBytes} bytes added, ${tr.blocks.length} block${tr.blocks.length === 1 ? '' : 's'}</span></div>`;
        html += `<div class="step-card"><b>3. Run 80 rounds on each block</b><span class="fine">start state <code>${tr.init.join(' ')}</code></span><table class="tbl" id="shaTbl" style="margin-top:6px"><tr><th>#</th><th>h0</th><th>h1</th><th>h2</th><th>h3</th><th>h4</th></tr>${tr.blocks.slice(0, 12).map((b) => `<tr class="shaRow" style="opacity:1"><td>${b.index + 1}</td>${b.state.map((s) => `<td>${s}</td>`).join('')}</tr>`).join('')}</table>${tr.blocks.length > 12 ? `<span class="fine">... ${tr.blocks.length - 12} more blocks</span>` : ''}</div>`;
        html += `<div class="step-card"><b>4. The digest is the name</b><span class="fine">h0..h4 after the last block, joined: <code>${tr.digest}</code> <span class="${tr.digest === this.id ? 'ok' : 'bad'}">${tr.digest === this.id ? '= this object\'s id: verified' : 'does not match the id!'}</span></span><div class="row" style="margin-top:8px"><button class="btn sm ghost" id="shaPlay" type="button">Replay the rounds</button></div></div>`;
      }
      this.root.innerHTML = html;
    }
    async play() {
      const rows = [...this.root.querySelectorAll('.shaRow')]; for (const r of rows) r.style.opacity = 0.12;
      for (const r of rows) { await new Promise((res) => setTimeout(res, 420)); r.style.transition = 'opacity .3s'; r.style.opacity = 1; r.style.background = 'var(--accent-soft)'; setTimeout(() => { r.style.background = ''; }, 500); }
    }
  }

  // ================================================================ merge-conflict resolver
  class Resolver {
    constructor(app, root) { this.app = app; this.root = root; this.root.addEventListener('click', (e) => this.click(e)); }
    parse(text) {
      const lines = text.split('\n'), parts = []; let i = 0, cur = [];
      while (i < lines.length) {
        const m = /^(<{7,}) ?(.*)$/.exec(lines[i]);
        if (m) {
          const sz = m[1].length, a = [], b = [], base = []; let j = i + 1, mode = 'a', ours = m[2], theirs = '';
          while (j < lines.length) { const l = lines[j]; if (new RegExp('^={' + sz + '}$').test(l)) mode = 'b'; else if (new RegExp('^\\|{' + sz + '}').test(l)) mode = 'base'; else if (new RegExp('^>{' + sz + '}( |$)').test(l)) { theirs = l.slice(sz + 1); break; } else (mode === 'a' ? a : mode === 'b' ? b : base).push(l); j++; }
          if (j >= lines.length) { cur.push(lines[i]); i++; continue; }
          parts.push({ lines: cur }); cur = []; parts.push({ conflict: true, a, b, base, ours, theirs }); i = j + 1; continue;
        }
        cur.push(lines[i]); i++;
      }
      parts.push({ lines: cur }); return parts;
    }
    render() {
      const r = this.app.repo, st = r.state, paths = [...r.index.unmerged.keys()].sort(B.cmpStr);
      const op = st.rebase ? ['rebase', 'git rebase --continue'] : st.merge ? ['merge', 'git commit'] : st.cherryPick ? ['cherry-pick', 'git cherry-pick --continue'] : st.revert ? ['revert', 'git revert --continue'] : st.stashConflict ? ['stash', ''] : null;
      let html = `<h3>Merge conflicts</h3>`;
      if (!paths.length) { html += op ? `<p>All conflicts are resolved. Conclude the ${op[0]}:</p><div class="row"><button class="btn sm" data-cmd="${op[1]}">${op[1]}</button><button class="btn sm ghost" data-cmd="git ${op[0]} --abort">abort</button></div>` : `<p>No conflicts. When a merge, rebase or cherry-pick stops on overlapping edits, they show up here with an ours/theirs picker.</p><p class="hint">Try the tutorial "Resolve a conflict".</p>`; this.root.innerHTML = html; return; }
      html += `<p>${paths.length} file${paths.length === 1 ? '' : 's'} need${paths.length === 1 ? 's' : ''} a decision. Pick a side for each conflicting hunk (or edit the file by hand), then mark it resolved.</p>`;
      for (const p of paths) {
        const f = r.work.get(p), u = r.index.unmerged.get(p), txt = f ? B.text(f.data) : ''; const parts = this.parse(txt), nconf = parts.filter((x) => x.conflict).length;
        html += `<div class="cf ${nconf ? '' : 'resolved'}"><header><span class="mono">${esc(p)}</span><span class="chip">${nconf ? nconf + ' hunk' + (nconf === 1 ? '' : 's') : u[2] && u[3] ? 'resolved by hand' : 'needs a decision'}</span></header>`;
        let ci = 0;
        for (const part of parts) if (part.conflict) { html += `<div class="sides"><div class="side-a"><b>ours (${esc(part.ours || 'HEAD')})</b><pre>${esc(part.a.join('\n')) || '(nothing)'}</pre></div><div class="side-b"><b>theirs (${esc(part.theirs || 'other')})</b><pre>${esc(part.b.join('\n')) || '(nothing)'}</pre></div></div><div class="acts"><button class="btn sm ghost" data-pick="ours" data-path="${esc(p)}" data-i="${ci}">Accept ours</button><button class="btn sm ghost" data-pick="theirs" data-path="${esc(p)}" data-i="${ci}">Accept theirs</button><button class="btn sm ghost" data-pick="both" data-path="${esc(p)}" data-i="${ci}">Keep both</button></div>`; ci++; }
        if (!nconf) { if (!u[2] || !u[3]) html += `<div class="acts"><span class="fine" style="flex:1">${u[2] ? 'deleted by them' : 'deleted by us'}: keep the file or accept the deletion.</span><button class="btn sm ghost" data-cmd="git add -- ${esc(p)}">Keep (git add)</button><button class="btn sm ghost" data-cmd="git rm -- ${esc(p)}">Delete (git rm)</button></div>`; else html += `<div class="acts"><button class="btn sm" data-cmd="git add -- ${esc(p)}">Mark resolved: git add</button><button class="btn sm ghost" data-edit="${esc(p)}">Edit</button></div>`; }
        else html += `<div class="acts"><button class="btn sm ghost" data-edit="${esc(p)}">Edit by hand</button></div>`;
        html += '</div>';
      }
      this.root.innerHTML = html;
    }
    click(e) {
      const c = e.target.closest('[data-cmd]'); if (c) { this.app.term.typeAndRun(c.dataset.cmd, 0); return; }
      const ed = e.target.closest('[data-edit]'); if (ed) { this.app.openFile(ed.dataset.edit); return; }
      const b = e.target.closest('[data-pick]'); if (!b) return; const p = b.dataset.path, idx = +b.dataset.i, f = this.app.repo.work.get(p); if (!f) return;
      const parts = this.parse(B.text(f.data)); let n = 0; const lines = [];
      for (const part of parts) { if (!part.conflict) { lines.push(...part.lines); continue; } if (n++ === idx) { const pick = b.dataset.pick; lines.push(...(pick === 'ours' ? part.a : pick === 'theirs' ? part.b : part.a.concat(part.b))); } else lines.push('<<<<<<< ' + part.ours, ...part.a, '=======', ...part.b, '>>>>>>> ' + part.theirs); }
      const text = lines.join('\n'); this.app.repo.writeFile(p, text); this.app.afterWrite(p, false); this.render();
    }
  }
  return { FileTree, Editor, StagingView, Inspector, Resolver };
});
