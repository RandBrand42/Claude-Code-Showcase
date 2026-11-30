/* ENTROPY - tab 1: Squeeze. Run every codec, compare with the entropy bound and the browser's deflate; LZ77 window and Huffman tree animations. */
(function () {
  'use strict';
  const En = window.En, { h, s, fmt, player } = En.ui, U = En.util, S = En.samples, CD = En.codecs, E = En.entropy;
  const MAXIN = 256 * 1024;
  const FAMILY_COLOR = { none: '--faint', 'LZ77 + Huffman': '--c-lit', Huffman: '--c-tab', 'LZ77 (bytes)': '--c-dist', dictionary: '--c-cl', 'entropy coder': '--c-len', 'context mixing': '--c-lens', 'bzip-style': '--c-blk' };
  const PHRASE = 'she sells sea shells by the sea shore, the shells she sells are sea shells I am sure';

  function build(root) {
    const st = { input: new Uint8Array(0), label: '', binary: false, runId: 0, results: {}, measure: null };
    root.append(
      h('div.intro', h('h1', 'Squeeze: how small can it get?'), h('p', 'Compress anything with thirteen codecs written from scratch. Each row shows its size against what information theory allows (the dashed and dotted marks) and against the browser\'s built-in deflate.'))
    );
    // ---------------- input card
    const ta = h('textarea#sqText', { rows: 7, spellcheck: 'false', 'aria-label': 'Input text', placeholder: 'Type or paste text, or load a sample.' });
    const info = h('div.sq-info.mono');
    const samples = [
      ['prose', 'Prose', () => S.prose(7, 48000)], ['repeats', 'Repeats', () => S.repeats(32000)], ['noise', 'Noise', () => S.noise(9, 32000)],
      ['bitmap', 'Bitmap', () => S.bitmapRGB(96)], ['json', 'JSON', () => S.json(3, 48000)], ['logs', 'Logs', () => S.logs(5, 48000)],
    ];
    const chips = h('div.chips', samples.map(([id, label, gen]) => h('button.chip', { type: 'button', 'data-id': id, onclick: () => load(id, label, gen()) }, label)));
    const entBox = h('div.ent');
    root.append(h('div.grid.sq-top',
      h('div.card.sq-in', h('div.hd', h('h2', 'Input'), h('span.tag', 'sample or yours')), chips, h('div.sq-ta', ta), info, entBox),
      h('div.card.sq-res', h('div.hd', h('h2', 'Results'), h('div.legend', h('span.lg-i.d0', 'order-0 bound'), h('span.lg-i.d2', 'order-2 bound'), h('span.lg-i.dn', 'browser deflate'))), h('div.table-wrap', h('div#sqTable.rtable', { role: 'table', 'aria-label': 'Compression results' })), h('div#sqBlocks.blocks'))
    ));
    const table = root.querySelector('#sqTable');

    function printable(b) { let bad = 0; const n = Math.min(b.length, 2000); for (let i = 0; i < n; i++) { const c = b[i]; if (c < 9 || (c > 13 && c < 32) || c === 127) bad++; } return bad / Math.max(1, n) < 0.02; }
    function setBytes(bytes, label, binary) {
      st.input = bytes; st.label = label; st.binary = binary;
      if (binary) { ta.value = '[binary sample: ' + fmt.int(bytes.length) + ' bytes, shown as hex]\n' + fmt.hex(bytes, 96); ta.readOnly = true; } else { ta.value = U.fromUtf8(bytes.subarray(0, 20000)) + (bytes.length > 20000 ? '\n[... ' + fmt.int(bytes.length - 20000) + ' more bytes not shown]' : ''); ta.readOnly = false; }
      ta.classList.toggle('bin', binary);
      info.textContent = fmt.int(bytes.length) + ' bytes' + (label ? ' - ' + label : '');
      const m = st.measure = E.measure(bytes);
      entBox.replaceChildren(
        h('div.ent-row', h('span.k', 'Order-0'), h('b', m.h0.toFixed(3)), h('span.u', 'bits/byte'), h('span.v', '= ' + fmt.bytes(m.bound0))),
        h('div.ent-row', h('span.k', 'Order-1'), h('b', m.h1.toFixed(3)), h('span.u', 'bits/byte'), h('span.v', '= ' + fmt.bytes(m.bound1))),
        h('div.ent-row', h('span.k', 'Order-2'), h('b', m.h2.toFixed(3)), h('span.u', 'bits/byte'), h('span.v', '= ' + fmt.bytes(m.bound2))),
        h('p.note', 'Shannon entropy given the previous 0, 1 or 2 bytes. A coder using a fixed model of that order cannot beat it, but higher orders "overfit" small inputs: they count the model for free.'));
      for (const c of chips.children) c.classList.toggle('on', c.dataset.id === (label && samples.find((x) => x[1] === label.split(' ')[0]) ? samples.find((x) => x[1] === label.split(' ')[0])[0] : ''));
    }
    function load(id, label, bytes) { const bin = !printable(bytes); setBytes(bytes, label, bin); for (const c of chips.children) c.classList.toggle('on', c.dataset.id === id); run(); }
    ta.addEventListener('input', En.ui.debounce(() => {
      if (ta.readOnly) return; let b = U.utf8(ta.value); if (b.length > MAXIN) { b = b.subarray(0, MAXIN); En.ui.toast('Input limited to 256 KiB'); }
      setBytes(b, 'your text', false); for (const c of chips.children) c.classList.remove('on'); run();
    }, 350));

    // ---------------- results table
    const headRow = h('div.rrow.rhead', { role: 'row' }, h('span', 'Codec'), h('span.r', 'Size'), h('span.r', 'Ratio'), h('span.r', 'bits/B'), h('span.bar', 'Size against the input'), h('span.r.t', 'Compress'), h('span.r.t', 'Decompress'), h('span.ok', ''));
    function rowFor(c) {
      const fill = h('i.fill', { style: { background: 'var(' + (FAMILY_COLOR[c.family] || '--accent') + ')' } });
      const track = h('div.track', fill, h('b.mk.d0'), h('b.mk.d2'), h('b.mk.dn'));
      const r = h('div.rrow', { role: 'row', title: c.note }, h('span.nm', h('b', c.name), h('small', c.family)), h('span.r.sz', '...'), h('span.r.ra'), h('span.r.bp'), h('span.bar', track), h('span.tm', h('span.r.t.tc'), h('span.r.t.td')), h('span.ok'));
      return { el: r, fill, track };
    }
    const rows = {}, nativeRow = (() => { const r = rowFor({ id: 'native', name: 'Browser deflate', family: 'none', note: 'CompressionStream("deflate"): the browser\'s own native zlib.' }); r.el.classList.add('native'); r.el.querySelector('.nm').replaceChildren(h('b', 'Browser deflate'), h('small', 'CompressionStream, native')); r.fill.style.background = 'var(--info)'; return r; })();
    table.append(headRow); for (const c of CD.LIST) { rows[c.id] = rowFor(c); table.append(rows[c.id].el); } table.append(nativeRow.el);
    const place = (el, cls, bytes, n) => { const m = el.querySelector(cls); if (m) m.style.left = Math.min(100, (bytes / Math.max(1, n)) * 100) + '%'; };
    function updateMarks(n, nativeSize) {
      const m = st.measure;
      for (const id in rows) { const t = rows[id].track; place(t, '.d0', m.bound0, n); place(t, '.d2', m.bound2, n); const dn = t.querySelector('.dn'); dn.style.display = nativeSize ? '' : 'none'; if (nativeSize) place(t, '.dn', nativeSize, n); }
    }
    function fillRow(r, c, res, n) {
      const q = r.el, size = res.size;
      q.querySelector('.sz').textContent = fmt.int(size);
      q.querySelector('.ra').textContent = n ? fmt.pct(size / n, size / n < 0.1 ? 2 : 1) : '-';
      q.querySelector('.bp').textContent = n ? (size * 8 / n).toFixed(2) : '-';
      r.fill.style.width = Math.min(100, (size / Math.max(1, n)) * 100) + '%'; r.fill.classList.toggle('over', size > n);
      q.querySelector('.tc').textContent = res.tc === undefined ? '' : fmt.ms(res.tc); q.querySelector('.td').textContent = res.td === undefined ? '' : fmt.ms(res.td);
      const ok = q.querySelector('.ok'); ok.textContent = res.ok === undefined ? '' : res.ok ? '✓' : '✗'; ok.className = 'ok ' + (res.ok ? 'good' : res.ok === false ? 'bad' : ''); ok.title = res.ok ? 'Decompressed to identical bytes' : res.ok === false ? 'Round trip FAILED' : '';
    }
    const best = (fn, minMs) => { let t = Infinity, out, tot = 0; for (let k = 0; k < 6 && (k === 0 || tot < minMs); k++) { const a = performance.now(); out = fn(); const d = performance.now() - a; tot += d; if (d < t) t = d; } return { t, out }; };

    async function run() {
      const id = ++st.runId, data = st.input, n = data.length; const results = st.results = {};
      for (const c of CD.LIST) { const r = rows[c.id]; r.el.classList.add('busy'); r.el.querySelector('.sz').textContent = '...'; r.fill.style.width = '0%'; for (const k of ['.ra', '.bp', '.tc', '.td', '.ok']) r.el.querySelector(k).textContent = ''; }
      nativeRow.el.querySelector('.sz').textContent = '...'; updateMarks(n, 0);
      await En.ui.idle();
      for (const c of CD.LIST) {
        if (id !== st.runId) return;
        let res;
        try {
          const a = best(() => c.compress(data), 15), b = best(() => c.decompress(a.out), 15);
          res = { size: a.out.length, tc: a.t, td: b.t, ok: b.out.length === n && same(b.out, data), out: a.out };
        } catch (e) { res = { size: 0, ok: false, err: e.message }; }
        results[c.id] = res; fillRow(rows[c.id], c, res, n); rows[c.id].el.classList.remove('busy');
        await En.ui.idle();
      }
      if (id !== st.runId) return;
      // native
      let nsize = 0;
      if (typeof CompressionStream === 'function' && n) {
        try {
          const t0 = performance.now(), buf = await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer(), t1 = performance.now();
          nsize = buf.byteLength; fillRow(nativeRow, null, { size: nsize, tc: t1 - t0 }, n); nativeRow.el.querySelector('.ok').textContent = '';
          const mine = results.deflate6 ? results.deflate6.size : 0; results.native = { size: nsize };
          if (mine) nativeRow.el.querySelector('.nm small').textContent = 'native; ours at level 6 is ' + (mine >= nsize ? '+' : '') + ((mine / nsize - 1) * 100).toFixed(1) + '%';
        } catch (e) { nativeRow.el.querySelector('.sz').textContent = 'n/a'; }
      } else { nativeRow.el.querySelector('.sz').textContent = n ? 'n/a' : '-'; nativeRow.el.querySelector('.nm small').textContent = 'CompressionStream is not available in this browser'; }
      updateMarks(n, nsize); blocksInfo(data);
    }
    const same = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
    function blocksInfo(data) {
      const box = root.querySelector('#sqBlocks'); if (!data.length || data.length > 200000) { box.replaceChildren(); return; }
      const stats = []; En.deflate.deflateRaw(data, { level: 6, stats }); const cnt = { stored: 0, fixed: 0, dynamic: 0 }; for (const b of stats) cnt[b.type]++;
      box.replaceChildren(h('span.bl-t', 'DEFLATE level 6 wrote ' + stats.length + ' block' + (stats.length === 1 ? '' : 's') + ': '), ...['dynamic', 'fixed', 'stored'].filter((k) => cnt[k]).map((k) => h('span.pill', cnt[k] + ' ' + k)), h('span.sp'),
        h('button.btn.sm.ghost', { type: 'button', onclick: () => { En.shared = En.shared || {}; En.shared.bits = { bytes: En.deflate.zlibCompress(data, { level: 6 }), format: 'zlib', label: 'your Squeeze input, DEFLATE level 6' }; window.__entropy.show('bits'); } }, 'Open this stream in the Bit explorer'));
    }

    // ---------------- animations
    const study = h('textarea#sqStudy', { rows: 2, spellcheck: 'false', 'aria-label': 'Study text for the animations', maxlength: 240 }); study.value = PHRASE;
    root.append(h('div.card.study', h('div.hd', h('h2', 'Study text'), h('span.tag', 'drives both animations below')), study, h('div.row', h('button.btn.sm.ghost', { type: 'button', onclick: () => { study.value = new TextDecoder().decode(st.input.subarray(0, 200)).replace(/[^\x20-\x7e\n]/g, '.'); study.dispatchEvent(new Event('input')); } }, 'Use the first 200 bytes of the input'), h('button.btn.sm.ghost', { type: 'button', onclick: () => { study.value = PHRASE; study.dispatchEvent(new Event('input')); } }, 'Reset'))));
    const lz = lzCard(study), hf = huffCard(study);
    root.append(h('div.grid.g2.anim', lz.el, hf.el));
    study.addEventListener('input', En.ui.debounce(() => { lz.update(); hf.update(); }, 200));

    load('prose', 'Prose', S.prose(7, 48000)); lz.update(); hf.update();
  }

  // ======================================================================== LZ77 sliding window
  function lzCard(study) {
    let tokens = [], starts = [], win = 32, text = new Uint8Array(0);
    const strip = h('div.strip'), arcs = s('svg.arcs'), wrap = h('div.strip-wrap', arcs, strip), chipsEl = h('div.tokchips'), out = h('div.decoded.mono'), stat = h('div.lzstat.mono');
    const selWin = h('select', { 'aria-label': 'Window size' }, [8, 16, 32, 64].map((w) => h('option', { value: w, selected: w === 32 }, 'window ' + w + ' bytes')));
    const pl = player({ steps: 1, delay: 900, label: 'LZ77 step', onChange: render });
    const zl = h('div.zl'), legend = h('div.legend', h('span.lg-i.win', 'window'), h('span.lg-i.src', 'match source'), h('span.lg-i.dst', 'being coded'), h('span.lg-i.cur', 'next byte'));
    const el = h('div.card.lz', h('div.hd', h('h2', 'LZ77: a sliding window'), h('span.tag', 'literals and (length, distance)')),
      h('p.note', 'The encoder looks back over the last bytes it has seen (the window) for the longest repeat of what comes next. A repeat becomes a (length, distance) pair; anything else stays a literal.'),
      h('div.row', selWin, h('span.sp'), legend), wrap, pl.el, chipsEl, out, stat, zl);
    const ch = (c) => (c === 32 ? '·' : c === 10 ? '⏎' : c < 32 || c > 126 ? '□' : String.fromCharCode(c));
    function update() {
      text = U.utf8(study.value.slice(0, 240)); win = +selWin.value; const T = En.lz77.tokenizeNaive(text, win, 3); tokens = []; starts = []; let p = 0;
      for (let i = 0; i < T.n; i++) { const t = T.tok[i]; starts.push(p); if (En.lz77.isMatch(t)) { const l = En.lz77.tokLen(t), d = En.lz77.tokDist(t); tokens.push({ m: true, l, d }); p += l; } else { tokens.push({ m: false, c: t }); p++; } }
      starts.push(p); pl.setSteps(tokens.length + 1);
      const rowsZ = [1, 6, 9].map((lv) => { const T2 = En.lz77.tokenize(text, lv); let m = 0, cov = 0; for (let i = 0; i < T2.n; i++) if (En.lz77.isMatch(T2.tok[i])) { m++; cov += En.lz77.tokLen(T2.tok[i]); } return h('tr', h('td', 'level ' + lv), h('td', T2.n + ' tokens'), h('td', m + ' matches'), h('td', cov + ' bytes matched')); });
      zl.replaceChildren(h('b', 'The real matcher'), ' (hash chains over a 32 KiB window, as in zlib) on the same text:', h('table', h('tr', h('th', 'effort'), h('th', 'tokens'), h('th', 'matches'), h('th', 'covered')), ...rowsZ), h('div.fine', 'Higher levels search longer chains and use lazy matching, trading time for slightly better matches.'));
    }
    selWin.onchange = () => { pl.stop(); update(); };
    function render(i) {
      const n = text.length, pos = starts[i] === undefined ? n : starts[i], tk = tokens[i];
      const LA = 20, a = Math.max(0, pos - win), b = Math.min(n, pos + LA), count = b - a, avail = wrap.clientWidth || 600, cw = Math.max(11, Math.min(24, Math.floor((avail - 4) / Math.max(1, count))));
      strip.replaceChildren(); strip.style.setProperty('--cw', cw + 'px'); strip.style.width = count * cw + 'px';
      for (let k = a; k < b; k++) {
        let cls = k < pos ? 'win' : 'look';
        if (tk && k >= pos && k < pos + (tk.m ? tk.l : 1)) cls = 'dst';
        if (tk && tk.m && k >= pos - tk.d && k < pos - tk.d + tk.l) cls = (cls === 'dst' ? 'dst src2' : 'src');
        if (k === pos && i < tokens.length) cls += ' cur';
        strip.append(h('span.cell.' + cls.split(' ').join('.'), ch(text[k])));
      }
      // arc
      arcs.replaceChildren(); const H = 44; arcs.setAttribute('width', count * cw + 4); arcs.setAttribute('height', H); arcs.style.width = count * cw + 4 + 'px'; arcs.setAttribute('viewBox', `0 0 ${count * cw + 4} ${H}`);
      if (tk && tk.m) {
        const x1 = (pos - tk.d - a) * cw + cw / 2, x2 = (pos - a) * cw + cw / 2, mid = (x1 + x2) / 2, top = Math.max(4, H - 8 - Math.min(H - 14, 8 + Math.sqrt(tk.d) * 4));
        arcs.append(s('path.arc', { d: `M${x1} ${H - 2} C ${x1} ${top}, ${x2} ${top}, ${x2} ${H - 2}` }), s('path.arrow', { d: `M${x2 - 4} ${H - 9} L${x2} ${H - 1} L${x2 + 4} ${H - 9}` }), s('text.arclab', { x: mid, y: Math.max(11, top + 9), 'text-anchor': 'middle' }, `length ${tk.l}, distance ${tk.d}`));
      }
      // chips
      chipsEl.replaceChildren(...tokens.map((t, k) => h('span.tok.' + (t.m ? 'm' : 'l') + (k < i ? '.done' : k === i ? '.now' : ''), t.m ? `(${t.l},${t.d})` : ch(t.c))));
      let s2 = ''; for (let k = 0; k < pos; k++) s2 += ch(text[k]);
      out.replaceChildren(h('span.k', 'decoded so far '), s2 || '—', h('span.caret'));
      const bytesDone = pos, tokDone = Math.min(i, tokens.length), bits = tokens.slice(0, tokDone).reduce((a2, t) => a2 + (t.m ? 20 : 9), 0);
      stat.textContent = `${tokDone} of ${tokens.length} tokens, ${bytesDone} of ${n} bytes covered` + (i >= tokens.length ? ` - ${tokens.filter((t) => t.m).length} matches replaced ${tokens.reduce((a2, t) => a2 + (t.m ? t.l : 0), 0)} bytes` : '');
    }
    window.addEventListener('resize', En.ui.debounce(() => render(pl.get()), 150));
    return { el, update };
  }

  // ======================================================================== Huffman tree builder
  function huffCard(study) {
    let model = null; const H = En.huffman;
    const svg = s('svg.htree', { role: 'img', 'aria-label': 'Huffman tree' }), queue = h('div.hqueue'), table = h('div.hcodes'), stats = h('div.hstat.mono'), note = h('div.note');
    const selLim = h('select', { 'aria-label': 'Maximum code length' });
    const pl = player({ steps: 1, delay: 900, label: 'Huffman step', onChange: render });
    const el = h('div.card.hf', h('div.hd', h('h2', 'Huffman: build the tree'), h('span.tag', 'merge the two lightest')),
      h('p.note', 'Count the symbols, then repeatedly merge the two lightest nodes into one until a single tree is left. Reading 0 or 1 down the branches gives each symbol a prefix code: frequent symbols get short ones.'),
      h('div.row', h('label.f', h('span', 'Longest allowed code'), selLim)), queue, h('div.htree-wrap', svg), pl.el, stats, table, note);
    const name = (c) => (c === 32 ? '␣' : c === 10 ? '⏎' : c < 32 || c > 126 ? '0x' + c.toString(16) : String.fromCharCode(c));
    function update() {
      const t = U.utf8(study.value.slice(0, 240)), freq = new Array(256).fill(0); for (const c of t) freq[c]++;
      const used = freq.filter((x) => x).length; if (used < 2) { model = null; svg.replaceChildren(); table.replaceChildren(); queue.replaceChildren(); stats.textContent = 'Type at least two different characters.'; pl.setSteps(1); return; }
      const hs = H.huffmanSteps(freq), n = hs.leaves.length, nodes = hs.leaves.map((l) => ({ leaf: true, sym: l.sym, w: l.freq })); for (const st2 of hs.steps) nodes.push({ a: st2.a, b: st2.b, w: st2.w });
      const root = nodes.length - 1; let x = 0; const depth = new Int32Array(nodes.length);
      (function walk(i, d) { const nd = nodes[i]; depth[i] = d; if (nd.leaf) { nd.x = x++; return; } walk(nd.a, d + 1); walk(nd.b, d + 1); nd.x = (nodes[nd.a].x + nodes[nd.b].x) / 2; })(root, 0);
      const parent = new Int32Array(nodes.length).fill(-1); for (let i = n; i < nodes.length; i++) { parent[nodes[i].a] = i; parent[nodes[i].b] = i; }
      const code = new Array(nodes.length).fill(''); (function g(i, c) { code[i] = c; if (!nodes[i].leaf) { g(nodes[i].a, c + '0'); g(nodes[i].b, c + '1'); } })(root, '');
      const height = new Int32Array(nodes.length); for (let i = n; i < nodes.length; i++) height[i] = 1 + Math.max(height[nodes[i].a], height[nodes[i].b]); const maxH = height[root], maxD = Math.max(...Array.from(depth)); const minLim = Math.ceil(Math.log2(n)), opts = [['0', 'no limit (' + maxD + ' here)']]; for (const L of [15, 12, 8, 6, 5, 4, 3]) if (L >= minLim && L < maxD) opts.push([String(L), L + ' bits']);
      const prev = selLim.value; selLim.replaceChildren(...opts.map(([v, tx]) => h('option', { value: v, selected: v === prev }, tx))); if (!opts.some((o) => o[0] === prev)) selLim.value = '0';
      model = { nodes, n, root, depth, parent, maxD, height, maxH, code, freq, total: t.length, lengths: hs.lengths }; pl.setSteps(hs.steps.length + 1);
    }
    selLim.onchange = () => render(pl.get());
    function render(i) {
      if (!model) return; const { nodes, n, root, depth, parent, maxD, height, maxH, code, total } = model;
      const merged = i, shown = (id) => id < n || id - n < merged, SPX = 34, VPX = 40, W = Math.max(n * SPX, 220), Ht = maxH * VPX + 62;
      svg.setAttribute('viewBox', `0 0 ${W} ${Ht}`); svg.style.aspectRatio = `${W} / ${Ht}`; svg.replaceChildren();
      const px = (nd) => 17 + nd.x * ((W - 34) / Math.max(1, n - 1)), py = (id) => 20 + (maxH - height[id]) * VPX, done = i === nodes.length - n;
      // roots at this step
      const isRoot = (id) => shown(id) && !(parent[id] >= 0 && shown(parent[id]));
      const last = i > 0 ? n + i - 1 : -1;
      for (let id = n; id < nodes.length; id++) if (shown(id)) for (const c of [nodes[id].a, nodes[id].b]) {
        const a = nodes[id], b = nodes[c], x1 = px(a), y1 = py(id), x2 = px(b), y2 = py(c), isLeft = c === nodes[id].a;
        svg.append(s('path.edge' + (id === last ? '.hot' : ''), { d: `M${x1} ${y1} L${x2} ${y2}` }));
        if (done) svg.append(s('text.bit', { x: (x1 + x2) / 2 + (isLeft ? -7 : 7), y: (y1 + y2) / 2 + 3, 'text-anchor': 'middle' }, isLeft ? '0' : '1'));
      }
      for (let id = 0; id < nodes.length; id++) if (shown(id)) {
        const nd = nodes[id], x = px(nd), y = py(id), hot = id === last || (last >= 0 && (id === nodes[last].a || id === nodes[last].b));
        const g = s('g.nd' + (nd.leaf ? '.leaf' : '.int') + (isRoot(id) ? '.root' : '') + (hot ? '.hot' : ''));
        g.append(s('circle', { cx: x, cy: y, r: nd.leaf ? 13 : 11 }), s('text.w', { x, y: y + 4, 'text-anchor': 'middle' }, String(nd.w)));
        if (nd.leaf) g.append(s('text.sym', { x, y: y + 27, 'text-anchor': 'middle' }, name(nd.sym)));
        svg.append(g);
      }
      // queue of current roots
      const roots = []; for (let id = 0; id < nodes.length; id++) if (isRoot(id)) roots.push(id); roots.sort((p, q) => nodes[p].w - nodes[q].w || p - q);
      queue.replaceChildren(h('span.k', i === 0 ? 'every symbol is a tree of its own' : done ? 'one tree left: the code is read off its branches' : `step ${i}: merged the two lightest (${nodes[last].w})`), h('div.qchips', roots.slice(0, 14).map((id, k) => h('span.qc' + (k < 2 && !done ? '.next' : ''), (nodes[id].leaf ? name(nodes[id].sym) + ' ' : '') + nodes[id].w)), roots.length > 14 ? '...' : ''));
      // table
      if (done) {
        const lim = +selLim.value, leaves = []; for (let id = 0; id < n; id++) leaves.push(id);
        let lens = null; if (lim) lens = H.limitedLengths(model.freq, lim);
        const rowsT = leaves.slice().sort((p, q) => nodes[q].w - nodes[p].w || nodes[p].sym - nodes[q].sym);
        table.replaceChildren(h('div.hc.hd', h('span', 'symbol'), h('span.r', 'count'), h('span', 'code'), h('span.r', 'bits'), lim ? h('span.r', 'limit ' + lim) : null),
          ...rowsT.map((id) => h('div.hc', h('b', name(nodes[id].sym)), h('span.r', String(nodes[id].w)), h('code', code[id]), h('span.r', String(depth[id])), lim ? h('span.r', String(lens[nodes[id].sym])) : null)));
        const fixed = total * 8, huff = rowsT.reduce((a, id) => a + nodes[id].w * depth[id], 0), ent = En.entropy.h0(U.utf8(study.value.slice(0, 240))) * total, limBits = lim ? H.cost(model.freq, lens) : 0;
        stats.textContent = `8 bits each: ${fixed} bits.  Huffman: ${huff} bits (${(huff / fixed * 100).toFixed(0)}%).  Shannon bound: ${ent.toFixed(1)} bits.` + (lim ? `  Limited to ${lim} bits: ${limBits} bits (+${((limBits / huff - 1) * 100).toFixed(2)}%).` : '');
        note.textContent = lim ? 'Package-merge finds the cheapest code whose longest codeword is at most ' + lim + ' bits; DEFLATE needs this (15 bits for literals, 7 for the code-length alphabet).' : '';
      } else { table.replaceChildren(); stats.textContent = ''; note.textContent = ''; }
    }
    return { el, update };
  }

  En.tabs.squeeze = { build };
})();
