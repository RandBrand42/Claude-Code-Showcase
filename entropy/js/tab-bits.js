/* ENTROPY - tab 2: Bit explorer. Decode a DEFLATE / zlib / gzip stream with our streaming INFLATE and label every bit. */
(function () {
  'use strict';
  const En = window.En, { h, fmt } = En.ui, U = En.util, D = En.deflate, I = En.inflate, S = En.samples;
  const GROUP_COLOR = { block: '--c-blk', table: '--c-tab', cl: '--c-cl', lens: '--c-lens', lit: '--c-lit', len: '--c-len', dist: '--c-dist', eob: '--c-eob', stored: '--c-st', stdata: '--c-sd', pad: '--c-pad', hdr: '--c-hdr', tail: '--c-tail' };
  const GROUP_LABEL = { block: 'Block header', table: 'Table sizes', cl: 'Code-length codes', lens: 'Code lengths', lit: 'Literal', len: 'Match length', dist: 'Match distance', eob: 'End of block', stored: 'Stored LEN / NLEN', stdata: 'Stored bytes', pad: 'Padding', hdr: 'Container header', tail: 'Trailer' };
  const EXTRA = { lenx: 1, distx: 1, lensx: 1 };
  const SOURCES = [
    ['fixed', 'Fixed Huffman: a short repeat'], ['dynamic', 'Dynamic Huffman: a paragraph'], ['stored', 'Stored block: no compression'], ['mixed', 'Mixed: stored, fixed and dynamic blocks'],
    ['yours', 'Your text, compressed here'], ['native', 'Your text, compressed by the browser'], ['hex', 'Paste a stream as hex'],
  ];
  const MAXSTREAM = 64 * 1024;

  function build(root) {
    const st = { stream: new Uint8Array(0), ann: null, events: [], starts: [], hover: -1, pin: -1, src: 'dynamic', cont: 'zlib', info: '', outMap: [] };
    let scrollTop = 0, BPR = 8, cs = 14, labelW = 46, rowH = 17, H = 340, colors = {}, ink = '#000';

    root.append(h('div.intro', h('h1', 'Bit explorer: read a stream like the decoder does'), h('p', 'Every bit of a DEFLATE, zlib or gzip stream is attributed to exactly one field. Hover a bit, a row of the list or a decoded character and the other two light up. Bits are drawn in stream order: the first bit of each byte is its least significant one.')));
    // ---------------- controls
    const selSrc = h('select#bxSrc', { 'aria-label': 'Stream source' }, SOURCES.map(([v, t]) => h('option', { value: v, selected: v === st.src }, t)));
    const selCont = h('select#bxCont', { 'aria-label': 'Container' }, [['zlib', 'zlib container'], ['gzip', 'gzip container'], ['raw', 'raw DEFLATE']].map(([v, t]) => h('option', { value: v }, t)));
    const selLevel = h('select#bxLevel', { 'aria-label': 'Compression level' }, [0, 1, 3, 6, 9].map((l) => h('option', { value: l, selected: l === 6 }, 'level ' + l)));
    const selStrat = h('select#bxStrat', { 'aria-label': 'Strategy' }, [['default', 'LZ77 + Huffman'], ['huffman', 'Huffman only'], ['rle', 'Run lengths'], ['fixed', 'Fixed codes']].map(([v, t]) => h('option', { value: v }, t)));
    const taText = h('textarea', { rows: 3, spellcheck: 'false', 'aria-label': 'Text to compress', maxlength: 4000 }); taText.value = 'hello, hello, hello world! hello, hello, hello world!';
    const taHex = h('textarea', { rows: 3, spellcheck: 'false', 'aria-label': 'Stream as hex', placeholder: 'Paste hex bytes, for example 78 9c cb 48 cd c9 c9 07 00 06 2c 02 15' });
    const rowText = h('label.f.wide', h('span', 'Text'), taText), rowHex = h('label.f.wide', h('span', 'Hex'), taHex);
    const rowOpts = h('div.row', h('label.f', h('span', 'Container'), selCont), h('label.f.lv', h('span', 'Level'), selLevel), h('label.f.lv', h('span', 'Strategy'), selStrat));
    const sumEl = h('div.bx-sum');
    root.append(h('div.card.bx-ctl', h('div.row', h('label.f.src', h('span', 'Stream'), selSrc), rowOpts), rowText, rowHex, sumEl));

    // ---------------- grid
    const cv = h('canvas.bx-cv', { tabindex: 0, role: 'img', 'aria-label': 'Bit grid. Use the left and right arrow keys to move between fields.' }), spacer = h('div.bx-sp'), wrapG = h('div.bx-grid', cv, spacer);
    const bar = h('div.bx-bar'), legend = h('div.bx-legend', Object.keys(GROUP_LABEL).map((g) => h('span.lg', { 'data-g': g }, h('i', { style: { background: 'var(' + GROUP_COLOR[g] + ')' } }), GROUP_LABEL[g])));
    root.append(h('div.card.bx-main', h('div.hd', h('h2', 'The bits'), h('span.tag', 'stream order, 8 bits per byte')), bar, wrapG, legend));

    // ---------------- list + inspector
    const listBox = h('div.bx-list', { tabindex: 0, 'aria-label': 'Fields of the stream' }), listSp = h('div.bx-lsp'), rowsEl = h('div.bx-rows'); listBox.append(listSp, rowsEl);
    const insp = h('div.bx-insp'), outEl = h('div.bx-out.mono');
    root.append(h('div.grid.bx-low', h('div.card.bx-listc', h('div.hd', h('h2', 'Fields'), h('span.tag#bxCount')), listBox),
      h('div.card.bx-inspc', h('div.hd', h('h2', 'Inspector')), insp, h('div.hd.sub', h('h2', 'Decoded output'), h('span.tag#bxOutInfo')), outEl)));

    // ---------------- building streams
    function containerWrap(data, opts, cont) { return cont === 'raw' ? D.deflateRaw(data, opts) : cont === 'zlib' ? D.zlibCompress(data, opts) : D.gzipCompress(data, opts); }
    async function make() {
      const src = st.src, cont = selCont.value; let data, opts = {}, info = '';
      if (src === 'fixed') { data = U.utf8('abracadabra abracadabra'); opts = { force: 'fixed' }; info = 'The text "abracadabra abracadabra" under fixed Huffman codes: note the (length, distance) pair that replaces the second word.'; }
      else if (src === 'dynamic') { data = S.prose(11, 600); opts = { level: 6, force: 'dynamic' }; info = '600 bytes of generated prose under a dynamic Huffman block: first the tables (HLIT, HDIST, HCLEN, code-length codes, code lengths), then the data.'; }
      else if (src === 'stored') { data = U.utf8('Stored blocks keep the raw bytes: nothing is compressed, only framed.'); opts = { level: 0 }; info = 'A stored block: after the 3-bit header the stream skips to a byte boundary, then LEN, NLEN and the bytes.'; }
      else if (src === 'mixed') { data = S.prose(12, 520); opts = { level: 6, segment: 45, noMerge: true, force: ['stored', 'fixed', 'dynamic', 'fixed', 'dynamic'] }; info = 'One stream, several blocks of three kinds, to show that block types can change mid-stream.'; }
      else if (src === 'yours' || src === 'native') {
        data = U.utf8(taText.value).subarray(0, 8000);
        if (src === 'yours') { opts = { level: +selLevel.value, strategy: selStrat.value }; info = 'Compressed by our DEFLATE and decoded by our INFLATE.'; }
        else {
          if (typeof CompressionStream !== 'function') { st.stream = new Uint8Array(0); st.info = 'CompressionStream is not available in this browser.'; return null; }
          const buf = await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream(cont === 'gzip' ? 'gzip' : cont === 'raw' ? 'deflate-raw' : 'deflate'))).arrayBuffer();
          st.stream = new Uint8Array(buf); st.info = 'Produced by the browser\'s native compressor; decoded here by our INFLATE, which proves they speak the same format.'; return true;
        }
      }
      if (src === 'hex') { st.stream = U.fromHex(taHex.value).subarray(0, MAXSTREAM); st.info = 'Your bytes.'; return true; }
      st.stream = containerWrap(data, opts, cont); st.info = info; return true;
    }

    // ---------------- analysis
    function analyse(fmtHint) {
      const bytes = st.stream; const ann = st.ann = I.annotate(bytes, { format: fmtHint || 'auto' }); st.events = ann.events; st.starts = ann.events.map((e) => e.s);
      st.hover = st.pin = -1;
      st.outMap = []; ann.events.forEach((e, i) => { if (e.o0 !== undefined && e.k !== 'eob') st.outMap.push([e.o0, e.o1, i]); });
      const total = bytes.length * 8, covered = ann.totalBits;
      const nb = ann.blocks.length, types = ['stored', 'fixed', 'dynamic'];
      sumEl.replaceChildren(...[
        h('span.pill', (ann.container || 'raw').toUpperCase()), h('span.pill', fmt.int(bytes.length) + ' bytes, ' + fmt.int(total) + ' bits'), h('span.pill', nb + ' block' + (nb === 1 ? '' : 's') + (nb ? ' (' + ann.blocks.map((b) => types[b.type]).join(', ') + ')' : '')),
        h('span.pill', 'decodes to ' + fmt.int(ann.data.length) + ' bytes' + (ann.data.length && bytes.length ? ' (' + (bytes.length / ann.data.length * 100).toFixed(0) + '%)' : '')),
        !bytes.length ? h('span.pill', 'paste a stream above') : ann.error ? h('span.pill.bad', 'stopped: ' + ann.error.message) : h('span.pill.good', covered === total ? 'every bit accounted for' : (total - covered) + ' trailing bits not part of the stream'), ann.cut ? h('span.pill.bad', 'annotation truncated') : null,
        h('span.bx-info', st.info)].filter(Boolean));
      document.getElementById('bxCount').textContent = fmt.int(st.events.length) + ' fields';
      buildBar(); layout(); drawAll();
    }
    function buildBar() {
      bar.replaceChildren(); const total = Math.max(1, st.stream.length * 8), segs = []; const ann = st.ann;
      let first = st.events.findIndex((e) => e.k === 'bfinal'); if (first < 0) first = st.events.length;
      if (first > 0) segs.push({ s: 0, e: st.events[first - 1].e, label: 'header', c: '--c-hdr' });
      const types = ['stored', 'fixed', 'dynamic'], tcol = ['--c-st', '--c-len', '--c-tab'];
      ann.blocks.forEach((b, i) => segs.push({ s: b.s, e: b.e || ann.totalBits, label: 'block ' + (i + 1) + ' · ' + types[b.type], c: tcol[b.type] }));
      const lastB = ann.blocks.length ? (ann.blocks[ann.blocks.length - 1].e || 0) : 0;
      const tail = st.events.filter((e) => e.s >= lastB && lastB); if (tail.length) segs.push({ s: tail[0].s, e: tail[tail.length - 1].e, label: 'trailer', c: '--c-tail' });
      for (const sg of segs) { const w = Math.max(0.4, (sg.e - sg.s) / total * 100); bar.append(h('button.seg-b', { type: 'button', style: { flex: '0 0 ' + w + '%', background: 'color-mix(in srgb, var(' + sg.c + ') 70%, var(--card))' }, title: sg.label + ': bits ' + sg.s + ' to ' + sg.e, 'aria-label': sg.label, onclick: () => scrollToBit(sg.s) }, w > 7 ? sg.label : '')); }
    }

    // ---------------- grid geometry and drawing
    function readColors() { for (const g in GROUP_COLOR) colors[g] = En.ui.css(GROUP_COLOR[g]); colors.bg = En.ui.css('--sunk'); colors.text = En.ui.css('--text'); colors.dim = En.ui.css('--faint'); colors.accent = En.ui.css('--accent'); ink = En.ui.theme.get() === 'light' ? 'rgba(255,255,255,.95)' : 'rgba(10,10,14,.82)'; }
    function layout() {
      const W = wrapG.clientWidth || 600, avail = W - labelW - 10; let best = 2;
      for (const b of [2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32]) { const c = avail / (b * 8 + b * 0.45); if (c >= 11.5) best = b; }
      BPR = best; cs = Math.max(8, Math.min(18, Math.floor(avail / (BPR * 8 + BPR * 0.45))));
      H = Math.min(360, Math.max(170, Math.ceil(st.stream.length / BPR) * (cs + 3) + 6)); rowH = cs + 3;
      const total = Math.ceil(st.stream.length / BPR) * rowH + 8; wrapG.style.height = H + 'px'; cv.style.height = H + 'px'; spacer.style.height = Math.max(0, total - H) + 'px';
    }
    const evAt = (bit) => { const a = st.starts; let lo = 0, hi = a.length - 1, ans = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m] <= bit) { ans = m; lo = m + 1; } else hi = m - 1; } return ans >= 0 && bit < st.events[ans].e ? ans : -1; };
    function drawAll() {
      const { ctx, w, h: hh } = En.ui.fitCanvas(cv, H); if (!colors.lit) readColors();
      ctx.clearRect(0, 0, w, hh); const bytes = st.stream, total = bytes.length * 8; if (!total) { ctx.fillStyle = colors.dim; ctx.font = '13px sans-serif'; ctx.fillText('No stream to show.', 14, 28); return; }
      const sel = st.pin >= 0 ? st.pin : st.hover, selEv = sel >= 0 ? st.events[sel] : null, byteGap = cs * 0.45, perRow = BPR * 8;
      const r0 = Math.max(0, Math.floor(scrollTop / rowH)), r1 = Math.min(Math.ceil(total / perRow), r0 + Math.ceil(hh / rowH) + 1);
      ctx.font = '600 ' + Math.floor(cs * 0.62) + 'px Cascadia Mono, Consolas, monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (let r = r0; r < r1; r++) {
        const y = r * rowH - scrollTop + 3;
        ctx.fillStyle = colors.dim; ctx.textAlign = 'right'; ctx.font = '10px Cascadia Mono, Consolas, monospace'; ctx.fillText((r * BPR).toString(16).padStart(4, '0'), labelW - 8, y + cs / 2); ctx.textAlign = 'center'; ctx.font = '600 ' + Math.floor(cs * 0.62) + 'px Cascadia Mono, Consolas, monospace';
        let ei = evAt(r * perRow);
        for (let k = 0; k < perRow; k++) {
          const i = r * perRow + k; if (i >= total) break;
          while (ei >= 0 && ei < st.events.length - 1 && i >= st.events[ei].e) ei++;
          const ev = ei >= 0 && i >= st.events[ei].s && i < st.events[ei].e ? st.events[ei] : null, x = labelW + (k >> 3) * (8 * cs + byteGap) + (k & 7) * cs;
          const g = ev ? I.KIND_GROUP[ev.k] : null, on = selEv && ev === selEv;
          ctx.globalAlpha = on ? 1 : selEv ? 0.36 : EXTRA[ev && ev.k] ? 0.62 : 0.9;
          ctx.fillStyle = g ? colors[g] : colors.bg; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x + 0.5, y, cs - 1, cs, 3) : ctx.rect(x + 0.5, y, cs - 1, cs); ctx.fill();
          ctx.globalAlpha = on ? 1 : selEv ? 0.4 : 0.85; ctx.fillStyle = ink; ctx.fillText(String((bytes[i >> 3] >> (i & 7)) & 1), x + cs / 2, y + cs / 2 + 0.5);
          if (on) { ctx.globalAlpha = 1; ctx.strokeStyle = colors.text; ctx.lineWidth = 1.5; ctx.strokeRect(x + 1, y + 0.5, cs - 2, cs - 1); }
        }
      }
      ctx.globalAlpha = 1;
    }
    function bitFromEvent(e) {
      const rect = cv.getBoundingClientRect(), x = e.clientX - rect.left, y = e.clientY - rect.top + scrollTop, row = Math.floor(y / rowH); const byteGap = cs * 0.45, bw = 8 * cs + byteGap;
      const xx = x - labelW; if (xx < 0) return -1; const byte = Math.floor(xx / bw), within = xx - byte * bw; if (byte >= BPR || within >= 8 * cs) return -1;
      const i = row * BPR * 8 + byte * 8 + Math.floor(within / cs); return i < st.stream.length * 8 ? i : -1;
    }
    wrapG.addEventListener('scroll', () => { scrollTop = wrapG.scrollTop; drawAll(); }, { passive: true });
    cv.addEventListener('mousemove', (e) => { const b = bitFromEvent(e), i = b < 0 ? -1 : evAt(b); if (i !== st.hover) { setHover(i, 'grid'); } });
    cv.addEventListener('mouseleave', () => setHover(-1, 'grid'));
    cv.addEventListener('click', (e) => { const b = bitFromEvent(e), i = b < 0 ? -1 : evAt(b); st.pin = i === st.pin ? -1 : i; refresh(); });
    cv.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const cur = st.pin >= 0 ? st.pin : Math.max(0, st.hover); st.pin = Math.max(0, Math.min(st.events.length - 1, cur + (e.key === 'ArrowRight' ? 1 : -1))); scrollToBit(st.events[st.pin].s); refresh(); e.preventDefault(); } else if (e.key === 'Escape') { st.pin = -1; refresh(); } });
    function scrollToBit(bit) { const row = Math.floor(bit / (BPR * 8)), top = row * rowH; if (top < wrapG.scrollTop || top > wrapG.scrollTop + H - rowH * 2) wrapG.scrollTop = Math.max(0, top - rowH * 2); scrollTop = wrapG.scrollTop; drawAll(); }
    window.addEventListener('resize', En.ui.debounce(() => { if (root.hidden) return; layout(); drawAll(); renderList(); }, 120));
    window.addEventListener('entropy:theme', () => { colors = {}; if (!root.hidden) { readColors(); drawAll(); } });

    // ---------------- hover linking
    function setHover(i, from) { st.hover = i; refresh(from); }
    function refresh(from) { drawAll(); renderList(); renderInspector(); markOutput(); if (from === 'list' && st.hover >= 0) {/* list already visible */ } }
    function renderInspector() {
      const i = st.pin >= 0 ? st.pin : st.hover; insp.replaceChildren();
      if (i < 0) { insp.append(h('p.note', 'Hover over the bits, a row of the list, or a character of the output. Click to pin a field; the arrow keys step through fields.'), h('p.note.fine', 'Huffman codes are packed most-significant bit first, but everything else is packed least-significant first. That is why code bits look reversed in the grid.')); return; }
      const ev = st.events[i], g = I.KIND_GROUP[ev.k], n = ev.e - ev.s; let bitsStr = ''; for (let b = ev.s; b < ev.e; b++) bitsStr += (st.stream[b >> 3] >> (b & 7)) & 1;
      let valLSB = 0; for (let k = 0; k < Math.min(n, 30); k++) valLSB += (bitsStr[k] === '1' ? 1 : 0) * Math.pow(2, k);
      const rows = [['Field', h('b', { style: { color: 'var(' + GROUP_COLOR[g] + ')' } }, GROUP_LABEL[g] + (ev.b >= 0 && g !== 'hdr' && g !== 'tail' ? ' · block ' + (ev.b + 1) : ''))], ['Bits', ev.s + (n > 1 ? ' to ' + (ev.e - 1) : '') + '  (' + n + (n === 1 ? ' bit)' : ' bits)')], ['As stored', h('code.bitsstr', bitsStr.length > 64 ? bitsStr.slice(0, 64) + '...' : bitsStr)]];
      if (n <= 30 && !['lit', 'len', 'dist', 'lens', 'eob'].includes(ev.k)) rows.push(['As a number', valLSB + ' (least significant bit first)']);
      if (ev.l) { const cw = bitsStr.split('').reverse().join(''); rows.push(['Huffman code', h('code', cw), h('span.fine', ' read from the stream bit by bit, first bit = top of the tree')], ['Symbol', String(ev.sym) + (ev.k === 'lit' ? '  = ' + printable(ev.v) : '')]); }
      if (ev.o0 !== undefined && ev.o1 > ev.o0) rows.push(['Output', 'bytes ' + ev.o0 + ' to ' + (ev.o1 - 1) + ': ' + printable(st.ann.data.subarray(ev.o0, Math.min(ev.o1, ev.o0 + 40))) + (ev.k === 'len' ? '' : '')]);
      insp.append(h('div.insp-t', I.describe(ev)), h('dl.insp', rows.map(([k, v, x]) => [h('dt', k), h('dd', v, x)])));
    }
    const printable = (v) => (typeof v === 'number' ? (v >= 32 && v < 127 ? "'" + String.fromCharCode(v) + "'" : '0x' + v.toString(16).padStart(2, '0')) : '"' + Array.from(v, (c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : '·')).join('') + '"');

    // list (virtual rows)
    const ROWH = 26;
    function renderList() {
      const n = st.events.length, top = listBox.scrollTop, a = Math.max(0, Math.floor(top / ROWH) - 4), b = Math.min(n, Math.ceil((top + listBox.clientHeight) / ROWH) + 4), sel = st.pin >= 0 ? st.pin : st.hover;
      listSp.style.height = n * ROWH + 'px'; rowsEl.style.transform = 'translateY(' + a * ROWH + 'px)'; const frag = [];
      for (let i = a; i < b; i++) {
        const ev = st.events[i], g = I.KIND_GROUP[ev.k];
        frag.push(h('div.lrow' + (i === sel ? '.on' : ''), { 'data-i': i }, h('i.dot', { style: { background: 'var(' + GROUP_COLOR[g] + ')', opacity: EXTRA[ev.k] ? .6 : 1 } }), h('span.rg', ev.s + (ev.e - ev.s > 1 ? '–' + (ev.e - 1) : '')), h('span.ds', I.describe(ev))));
      }
      rowsEl.replaceChildren(...frag);
    }
    listBox.addEventListener('scroll', () => renderList(), { passive: true });
    rowsEl.addEventListener('mouseover', (e) => { const r = e.target.closest('.lrow'); if (r) { const i = +r.dataset.i; if (i !== st.hover) { st.hover = i; drawAll(); renderInspector(); markOutput(); markRows(); } } });
    rowsEl.addEventListener('mouseleave', () => { st.hover = -1; drawAll(); renderInspector(); markOutput(); markRows(); });
    rowsEl.addEventListener('click', (e) => { const r = e.target.closest('.lrow'); if (r) { const i = +r.dataset.i; st.pin = st.pin === i ? -1 : i; scrollToBit(st.events[i].s); refresh(); } });
    function markRows() { const sel = st.pin >= 0 ? st.pin : st.hover; for (const r of rowsEl.children) r.classList.toggle('on', +r.dataset.i === sel); }

    // decoded output with per-character spans
    function buildOutput() {
      const data = st.ann.data, n = Math.min(data.length, 2400); outEl.replaceChildren(); document.getElementById('bxOutInfo').textContent = fmt.int(data.length) + ' bytes';
      if (!data.length) { outEl.append(h('span.fine', 'Nothing decoded.')); return; }
      const frag = document.createDocumentFragment();
      for (let i = 0; i < n; i++) { const c = data[i]; frag.append(h('span.oc', { 'data-o': i }, c === 10 ? '⏎\n' : c >= 32 && c < 127 ? String.fromCharCode(c) : c === 9 ? '→' : '·')); }
      outEl.append(frag); if (data.length > n) outEl.append(h('span.fine', '  ... ' + fmt.int(data.length - n) + ' more bytes'));
    }
    function markOutput() {
      const sel = st.pin >= 0 ? st.pin : st.hover, ev = sel >= 0 ? st.events[sel] : null;
      for (const sp of outEl.querySelectorAll('.oc.hl')) sp.classList.remove('hl');
      if (ev && ev.o0 !== undefined && ev.o1 > ev.o0) { const kids = outEl.querySelectorAll('.oc'); for (let o = ev.o0; o < Math.min(ev.o1, kids.length); o++) kids[o].classList.add('hl'); const first = kids[ev.o0]; if (first && outEl.scrollHeight > outEl.clientHeight) { const t = first.offsetTop; if (t < outEl.scrollTop || t > outEl.scrollTop + outEl.clientHeight - 20) outEl.scrollTop = Math.max(0, t - 30); } }
    }
    outEl.addEventListener('mouseover', (e) => { const sp = e.target.closest('.oc'); if (!sp) return; const o = +sp.dataset.o; let found = -1; for (const [a, b, i] of st.outMap) { if (o >= a && o < b) { found = i; break; } } if (found >= 0 && found !== st.hover) { st.hover = found; drawAll(); renderInspector(); markRows(); scrollListTo(found); } });
    outEl.addEventListener('mouseleave', () => { st.hover = -1; drawAll(); renderInspector(); markRows(); markOutput(); });
    function scrollListTo(i) { const top = i * ROWH; if (top < listBox.scrollTop || top > listBox.scrollTop + listBox.clientHeight - ROWH) listBox.scrollTop = Math.max(0, top - ROWH * 3); renderList(); }

    // ---------------- wiring
    let rid = 0;
    async function reload() {
      const my = ++rid, src = st.src = selSrc.value;
      rowText.hidden = !(src === 'yours' || src === 'native'); rowHex.hidden = src !== 'hex'; for (const l of rowOpts.querySelectorAll('.lv')) l.hidden = src !== 'yours'; rowOpts.hidden = src === 'hex';
      try { await make(); } catch (e) { st.stream = new Uint8Array(0); st.info = 'Could not build the stream: ' + e.message; }
      if (my !== rid) return;
      scrollTop = 0; wrapG.scrollTop = 0; analyse(src === 'hex' ? 'auto' : selCont.value); buildOutput(); renderList(); renderInspector();
    }
    for (const el of [selSrc, selCont, selLevel, selStrat]) el.addEventListener('change', reload);
    taText.addEventListener('input', En.ui.debounce(() => { if (st.src === 'yours' || st.src === 'native') reload(); }, 300));
    taHex.addEventListener('input', En.ui.debounce(() => { if (st.src === 'hex') reload(); }, 300));

    root.__api = { reload, load(bytes, format, label) { rid++; st.src = 'hex'; selSrc.value = 'hex'; taHex.value = fmt.hex(bytes.subarray(0, 4096)).replace(/(..)/g, '$1 ').trim(); if (bytes.length > 4096) taHex.value += ' ...'; st.stream = bytes; rowText.hidden = true; rowHex.hidden = false; rowOpts.hidden = true; st.info = 'Loaded from ' + label + '.'; scrollTop = 0; wrapG.scrollTop = 0; analyse(format); buildOutput(); renderList(); renderInspector(); }, refit() { layout(); readColors(); drawAll(); renderList(); } };
    En.tabs.bits.api = root.__api;
    reload();
  }

  En.tabs.bits = { build, show() { const root = document.getElementById('tab-bits'); if (En.shared && En.shared.bits) { const b = En.shared.bits; En.shared.bits = null; root.__api.load(b.bytes, b.format, b.label); } if (root.__api) root.__api.refit(); } };
})();
