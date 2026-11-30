/* ENTROPY - tab 3: Ciphers. SHA-256 round visualiser, AES state matrix, avalanche heat map, block-cipher modes on an image, GCM tamper detection. */
(function () {
  'use strict';
  const En = window.En, { h, s, fmt, player } = En.ui, U = En.util, HS = En.hash, AES = En.aes, SM = En.samples;
  const bannerEl = (title, text) => h('div.banner', s('svg', { viewBox: '0 0 24 24' }, s('path', { d: 'M12 3 22 20H2z' }), s('path', { d: 'M12 10v4.5M12 17.2v.1' })), h('div', h('b', title || 'Educational cryptography. '), text || "These implementations match Node's crypto on thousands of random inputs, but they are not constant-time and have had no side-channel review. Never use them to protect real secrets: use WebCrypto."));
  const hexw = (w) => (w >>> 0).toString(16).padStart(8, '0');
  const rand = (n) => U.randomBytes(n);

  function build(root) {
    root.append(h('div.intro', h('h1', 'Ciphers: watch the machinery turn'), h('p', 'Step a hash and a block cipher round by round, flip one input bit and watch half the output change, see why ECB leaks, and see why authenticated encryption refuses tampered data.')), bannerEl());
    const sha = shaCard(), aes = aesCard();
    root.append(h('div.grid.g2.cipher-top', sha, aes), avalancheCard(), modesCard(), tamperCard());
  }

  // ======================================================================== SHA-256 rounds
  function shaCard() {
    let traces = [], blk = 0, msg = new Uint8Array(0);
    const inp = h('input', { type: 'text', value: 'Entropy', maxlength: 119, 'aria-label': 'Message to hash', spellcheck: 'false' });
    const blkSel = h('select', { 'aria-label': 'Block' }), padEl = h('div.sha-pad.mono'), wEl = h('div.wgrid'), regs = h('div.regs'), detail = h('div.sha-detail.mono'), digest = h('div.sha-digest.mono');
    const pl = player({ steps: 65, delay: 160, label: 'SHA-256 round', onChange: render });
    const el = h('div.card.sha', h('div.hd', h('h2', 'SHA-256, round by round'), h('span.tag', '64 rounds per 512-bit block')),
      h('div.row', h('label.f.grow', h('span', 'Message'), inp), h('label.f', h('span', 'Block'), blkSel)),
      h('p.note', 'The message is padded (a 1 bit, zeros, then its length), cut into 512-bit blocks, and each block is stretched into 64 words (the schedule) that feed 64 rounds scrambling eight 32-bit registers.'),
      padEl, h('div.sub-t', 'Message schedule W'), wEl, pl.el, h('div.sub-t', 'Working registers'), regs, detail, digest);
    function compute() {
      msg = U.utf8(inp.value).subarray(0, 119); const padded = HS.sha256Pad(msg), nb = padded.length / 64; traces = []; let hin = null;
      for (let k = 0; k < nb; k++) { const t = HS.sha256Trace(padded.subarray(k * 64, k * 64 + 64), hin); traces.push(t); hin = t.out; }
      blkSel.replaceChildren(...traces.map((_, k) => h('option', { value: k }, (k + 1) + ' of ' + nb))); blk = 0; blkSel.value = '0'; blkSel.disabled = nb < 2;
      const words = []; for (let i = 0; i < 16; i++) words.push(h('span.pw' + (i * 4 < msg.length ? '.m' : '') + (blk === 0 && i === 15 || (nb > 1 && blk === nb - 1 && i >= 14) ? '.len' : ''), hexw(traces[blk].w[i])));
      padEl.replaceChildren(h('span.k', 'padded block as 16 words'), h('div.pwords', words));
      pl.setSteps(65); pl.set(0);
    }
    function render(t) {
      const tr = traces[blk]; if (!tr) return;
      const prev = t === 0 ? null : t === 1 ? tr.h0 : null, cur = t === 0 ? tr.h0 : Array.from('abcdefgh', (c) => tr.rounds[t - 1][c]), before = t <= 1 ? tr.h0 : Array.from('abcdefgh', (c) => tr.rounds[t - 2][c]);
      wEl.replaceChildren(...tr.w.map((w, i) => h('span.wc' + (i < 16 ? '.m' : '') + (t > 0 && i === t - 1 ? '.now' : i < t ? '.used' : ''), { title: 'W[' + i + '] = ' + hexw(w) }, hexw(w).slice(0, 4))));
      regs.replaceChildren(...'abcdefgh'.split('').map((c, i) => h('div.reg' + (t > 0 && cur[i] !== before[i] ? '.chg' : ''), h('span.rn', c), h('span.rv', hexw(cur[i])))));
      if (t === 0) { detail.textContent = 'Round 0: the eight registers start as the first 32 bits of the fractional parts of the square roots of the first eight primes' + (blk ? ' (or, for later blocks, the previous block\'s result)' : '') + '. Press play, or drag the slider.'; digest.textContent = ''; return; }
      const r = tr.rounds[t - 1], p = (v) => hexw(v);
      detail.replaceChildren(h('div', h('b', 'round ' + (t - 1)), '  (registers shown above are the result; formulas use the values before the round)'),
        h('div', 'S1 = rotr6(e) ^ rotr11(e) ^ rotr25(e)         = ' + p(r.S1)), h('div', 'Ch = (e & f) ^ (~e & g)                         = ' + p(r.ch)),
        h('div', 'T1 = h + S1 + Ch + K[' + (t - 1) + '] + W[' + (t - 1) + ']'.padEnd(Math.max(0, 6 - String(t - 1).length)) + ' = ' + p(r.t1) + '   (K = ' + p(r.k) + ', W = ' + p(r.w) + ')'),
        h('div', 'S0 = rotr2(a) ^ rotr13(a) ^ rotr22(a)         = ' + p(r.S0)), h('div', 'Maj = (a&b) ^ (a&c) ^ (b&c)                    = ' + p(r.maj)), h('div', 'T2 = S0 + Maj                                  = ' + p(r.t2)),
        h('div', 'new a = T1 + T2 = ' + p(r.a) + '     new e = d + T1 = ' + p(r.e) + '     the others shift down one place'));
      if (t === 64) { const real = HS.hash('sha256', msg); const out = tr.out; const hx = out.map(hexw).join(''); const ok = blk === traces.length - 1 && hx === U.hex(real); digest.replaceChildren(h('span.k', 'registers + starting values = '), h('b', hx), ' ', blk === traces.length - 1 ? h('span.pill' + (ok ? '.good' : '.bad'), ok ? 'equals the real SHA-256 digest' : 'MISMATCH') : h('span.pill', 'chains into block ' + (blk + 2))); } else digest.textContent = '';
    }
    inp.addEventListener('input', En.ui.debounce(compute, 150)); blkSel.addEventListener('change', () => { blk = +blkSel.value; const words = []; for (let i = 0; i < 16; i++) words.push(h('span.pw', hexw(traces[blk].w[i]))); padEl.replaceChildren(h('span.k', 'padded block ' + (blk + 1) + ' as 16 words'), h('div.pwords', words)); pl.set(0); });
    compute(); pl.set(64 > 0 ? 0 : 0);
    return el;
  }

  // ======================================================================== AES state matrix
  function aesCard() {
    const keyIn = h('input', { type: 'text', value: '000102030405060708090a0b0c0d0e0f', 'aria-label': 'Key in hex', spellcheck: 'false' }), ptIn = h('input', { type: 'text', value: '00112233445566778899aabbccddeeff', 'aria-label': 'Plaintext block in hex', spellcheck: 'false' });
    const sz = h('select', { 'aria-label': 'Key size' }, [['16', 'AES-128'], ['24', 'AES-192'], ['32', 'AES-256']].map(([v, t]) => h('option', { value: v }, t)));
    const opEl = h('div.sub-t'), timeline = h('div.aes-tl'), grid = h('div.aes-grid'), kgrid = h('div.aes-grid.key'), expl = h('div.aes-ex'), out = h('div.aes-out.mono');
    let steps = [];
    const pl = player({ steps: 1, delay: 650, label: 'AES step', onChange: render });
    const el = h('div.card.aes', h('div.hd', h('h2', 'AES, step by step'), h('span.tag', 'state matrix, 4 x 4 bytes')),
      h('div.row', h('label.f', h('span', 'Key size'), sz), h('label.f.grow', h('span', 'Key (hex)'), keyIn), h('label.f.grow', h('span', 'Block (hex)'), ptIn), h('button.btn.sm.ghost', { type: 'button', onclick: () => { keyIn.value = U.hex(rand(+sz.value)); ptIn.value = U.hex(rand(16)); compute(); } }, 'Random')),
      timeline, h('div.aes-mid', h('div', opEl, grid), h('div.aes-key', h('div.sub-t', 'Round key'), kgrid)), expl, pl.el, out);
    const names = { input: 'input', AddRoundKey: 'AddRoundKey', SubBytes: 'SubBytes', ShiftRows: 'ShiftRows', MixColumns: 'MixColumns' };
    const EXPL = { input: 'The 16 input bytes fill the 4 x 4 state column by column.', AddRoundKey: 'XOR each state byte with the matching byte of the round key (derived from the cipher key by the key schedule).', SubBytes: 'Each byte goes through the S-box: its multiplicative inverse in GF(2^8), then an affine map. This is the only non-linear step.', ShiftRows: 'Row r rotates left by r places, so every column ends up holding bytes from four different columns.', MixColumns: 'Each column is multiplied by a fixed matrix over GF(2^8) ([2 3 1 1], [1 2 3 1], [1 1 2 3], [3 1 1 2]), spreading each byte over its whole column.' };
    function compute() {
      let key = U.fromHex(keyIn.value), pt = U.fromHex(ptIn.value);
      const want = +sz.value; if (key.length !== want) { const k2 = new Uint8Array(want); k2.set(key.subarray(0, want)); key = k2; } if (pt.length !== 16) { const p2 = new Uint8Array(16); p2.set(pt.subarray(0, 16)); pt = p2; }
      steps = AES.trace(key, pt); const fast = new Uint8Array(16); new AES.AES(key).encryptBlock(pt, 0, fast, 0);
      out.replaceChildren(h('span.k', 'ciphertext '), h('b', U.hex(steps[steps.length - 1].state)), ' ', h('span.pill' + (U.eq(fast, steps[steps.length - 1].state) ? '.good' : '.bad'), U.eq(fast, steps[steps.length - 1].state) ? 'equals the table-driven AES and Node' : 'MISMATCH'));
      timeline.replaceChildren(...steps.map((st2, i) => h('button.tlc.' + st2.op, { type: 'button', title: st2.op + (st2.op === 'input' ? '' : ' (round ' + st2.round + ')'), 'data-i': i, onclick: () => pl.set(i) }, st2.op === 'input' ? 'in' : st2.op === 'AddRoundKey' ? '⊕' : st2.op === 'SubBytes' ? 'S' : st2.op === 'ShiftRows' ? '⇄' : 'M')));
      pl.setSteps(steps.length); pl.set(0);
    }
    function render(i) {
      const st2 = steps[i]; if (!st2) return; const prev = i > 0 ? steps[i - 1].state : st2.state;
      for (const b of timeline.children) b.classList.toggle('now', +b.dataset.i === i);
      opEl.textContent = st2.op === 'input' ? 'Input' : 'Round ' + st2.round + ' · ' + st2.op;
      const cell = (v, ch) => h('span.ac' + (ch ? '.chg' : ''), v.toString(16).padStart(2, '0'));
      const g = []; for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) g.push(cell(st2.state[r + 4 * c], i > 0 && st2.state[r + 4 * c] !== prev[r + 4 * c]));
      grid.replaceChildren(...g);
      const kk = st2.key; const kg = []; for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) kg.push(h('span.ac.k' + (kk ? '' : '.off'), kk ? kk[r + 4 * c].toString(16).padStart(2, '0') : '·'));
      kgrid.replaceChildren(...kg); expl.textContent = EXPL[st2.op];
    }
    for (const x of [keyIn, ptIn]) x.addEventListener('input', En.ui.debounce(compute, 150)); sz.addEventListener('change', () => { keyIn.value = U.hex(Uint8Array.from({ length: +sz.value }, (_, i) => i)); compute(); });
    compute();
    return el;
  }

  // ======================================================================== avalanche
  function avalancheCard() {
    const MSG = 'The quick brown fox jumps over!';
    const crc = (b) => { const v = En.checksum.crc32(b), o = new Uint8Array(4); new DataView(o.buffer).setUint32(0, v); return o; };
    const fns = {
      sha256: ['SHA-256', 32, (b) => HS.hash('sha256', b)], sha1: ['SHA-1 (broken)', 32, (b) => HS.hash('sha1', b)], md5: ['MD5 (broken)', 32, (b) => HS.hash('md5', b)], sha512: ['SHA-512', 32, (b) => HS.hash('sha512', b)],
      sha3: ['SHA3-256', 32, (b) => HS.hash('sha3-256', b)], blake2b: ['BLAKE2b-256', 32, (b) => HS.hash('blake2b256', b)],
      aes: ['AES-128 (one block)', 16, null], crc32: ['CRC-32 (not a hash)', 32, crc], sum: ['Byte sum (toy)', 32, (b) => { let v = 0; for (const x of b) v = (v + x) & 255; return Uint8Array.of(v); }],
    };
    const sel = h('select', { 'aria-label': 'Function' }, Object.entries(fns).map(([k, v]) => h('option', { value: k }, v[0])));
    const inp = h('input', { type: 'text', value: MSG, maxlength: 32, 'aria-label': 'Message', spellcheck: 'false' });
    const cv = h('canvas.heat', { 'aria-label': 'Avalanche heat map: one row per flipped input bit, one column per output bit' }), hist = h('canvas.hist'), stats = h('div.av-stats'), detail = h('div.av-detail.mono');
    const aesKey = rand(16);
    const el = h('div.card.av', h('div.hd', h('h2', 'Avalanche: flip one bit'), h('span.tag', 'every row is one flipped input bit')),
      h('p.note', 'A good hash or cipher changes about half of its output bits when any single input bit changes. Gold cells are output bits that flipped. A broken or linear function shows structure instead of noise.'),
      h('div.row', h('label.f.fn', h('span', 'Function'), sel), h('label.f.grow', h('span', 'Message (32 bytes max)'), inp)),
      h('div.av-grid', h('div.av-hm', cv, h('div.axis', h('span', 'output bits →'))), h('div.av-side', stats, hist)), detail);
    let flips = null, nIn = 0, nOut = 0, base = null, inputBytes = null, fn = null;
    function compute() {
      const key = sel.value, spec = fns[key]; const size = spec[1]; inputBytes = new Uint8Array(size); const t = U.utf8(inp.value); inputBytes.set(t.subarray(0, size));
      fn = key === 'aes' ? ((b) => { const o = new Uint8Array(16); new AES.AES(aesKey).encryptBlock(b, 0, o, 0); return o; }) : spec[2];
      base = fn(inputBytes); nIn = size * 8; nOut = base.length * 8; flips = new Uint8Array(nIn * nOut); const rowCount = new Int32Array(nIn); let total = 0;
      for (let i = 0; i < nIn; i++) { const m = inputBytes.slice(); m[i >> 3] ^= 1 << (i & 7); const o = fn(m); for (let j = 0; j < nOut; j++) { const f = ((o[j >> 3] ^ base[j >> 3]) >> (j & 7)) & 1; flips[i * nOut + j] = f; rowCount[i] += f; total += f; } }
      // is the output difference caused by a flip independent of the message? (true for linear functions such as CRC, never for a hash)
      const m2 = inputBytes.map((b, i) => b ^ ((i * 37 + 11) & 255)), base2 = fn(m2); let same = 0;
      for (let i = 0; i < nIn; i++) { const m = m2.slice(); m[i >> 3] ^= 1 << (i & 7); const o = fn(m); let eq = true; for (let j = 0; j < nOut; j++) if ((((o[j >> 3] ^ base2[j >> 3]) >> (j & 7)) & 1) !== flips[i * nOut + j]) { eq = false; break; } if (eq) same++; }
      const linear = same / nIn;
      draw(); const mean = total / (nIn * nOut), mn = Math.min(...rowCount) / nOut, mx = Math.max(...rowCount) / nOut;
      let sd = 0; for (let i = 0; i < nIn; i++) sd += (rowCount[i] / nOut - mean) ** 2; sd = Math.sqrt(sd / nIn);
      stats.replaceChildren(h('div.big', (mean * 100).toFixed(1) + '%'), h('div.note', 'of output bits flip on average (ideal: 50%)'), h('div.kv', h('span', 'per flip, fewest'), h('b', (mn * 100).toFixed(1) + '%')), h('div.kv', h('span', 'per flip, most'), h('b', (mx * 100).toFixed(1) + '%')), h('div.kv', h('span', 'spread (std. dev.)'), h('b', (sd * 100).toFixed(1) + ' pts')),
        h('div.kv', h('span', 'same flip, other message: identical change'), h('b', (linear * 100).toFixed(0) + '% of rows')),
        linear > 0.9 ? h('span.pill.bad', 'linear: the change never depends on the message') : h('span.pill' + (Math.abs(mean - 0.5) < 0.02 && sd < 0.12 ? '.good' : '.bad'), Math.abs(mean - 0.5) < 0.02 && sd < 0.12 ? 'good diffusion' : 'poor diffusion'));
      drawHist(rowCount); detail.textContent = 'Click a row of the map to compare one flipped input with the original.';
    }
    function draw() {
      cv.width = nOut; cv.height = nIn; const ctx = cv.getContext('2d'), img = ctx.createImageData(nOut, nIn), a = En.ui.css('--accent'), bg = En.ui.css('--sunk');
      const parse = (c) => { const m = /#([0-9a-f]{6})/i.exec(c); if (m) { const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; } return [245, 197, 66]; }, A = parse(a), B = parse(bg);
      for (let i = 0; i < nIn; i++) for (let j = 0; j < nOut; j++) { const o = (i * nOut + j) * 4, f = flips[i * nOut + j]; img.data[o] = f ? A[0] : B[0]; img.data[o + 1] = f ? A[1] : B[1]; img.data[o + 2] = f ? A[2] : B[2]; img.data[o + 3] = 255; }
      ctx.putImageData(img, 0, 0);
    }
    function drawHist(rows) {
      const { ctx, w, h: hh } = En.ui.fitCanvas(hist, 96); ctx.clearRect(0, 0, w, hh); const NB = 20, lo = 0.3, hi = 0.7, bins = new Int32Array(NB);
      for (const c of rows) { const x = (c / nOut - lo) / (hi - lo); bins[Math.max(0, Math.min(NB - 1, Math.floor(x * NB)))]++; }
      const mx = Math.max(1, ...bins), bw = (w - 8) / NB; ctx.fillStyle = En.ui.css('--c-lens');
      for (let k = 0; k < NB; k++) { const bh = (bins[k] / mx) * (hh - 26); ctx.globalAlpha = 0.9; ctx.fillRect(4 + k * bw + 1, hh - 16 - bh, bw - 2, bh); }
      ctx.globalAlpha = 1; ctx.fillStyle = En.ui.css('--faint'); ctx.font = '10px sans-serif'; ctx.textAlign = 'left'; ctx.fillText('30%', 4, hh - 3); ctx.textAlign = 'center'; ctx.fillText('flipped output bits per input flip', w / 2, hh - 3); ctx.textAlign = 'right'; ctx.fillText('70%', w - 4, hh - 3);
      ctx.strokeStyle = En.ui.css('--accent'); ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(4 + NB / 2 * bw, 4); ctx.lineTo(4 + NB / 2 * bw, hh - 18); ctx.stroke(); ctx.setLineDash([]);
    }
    cv.addEventListener('click', (e) => {
      const r = cv.getBoundingClientRect(), i = Math.max(0, Math.min(nIn - 1, Math.floor((e.clientY - r.top) / r.height * nIn))); const m = inputBytes.slice(); m[i >> 3] ^= 1 << (i & 7); const o = fn(m); let d = 0; for (let j = 0; j < nOut; j++) d += flips[i * nOut + j];
      const hx = (u) => U.hex(u).replace(/(.{8})/g, '$1 ').trim();
      detail.replaceChildren(h('div', h('b', 'input bit ' + i), ' (byte ' + (i >> 3) + ', bit ' + (i & 7) + ') flipped: ', h('b', d + ' of ' + nOut), ' output bits changed (' + (d / nOut * 100).toFixed(1) + '%)'), h('div', h('span.k', 'before '), hx(base)), h('div', h('span.k', 'after  '), hx(o)));
    });
    sel.addEventListener('change', compute); inp.addEventListener('input', En.ui.debounce(compute, 200)); window.addEventListener('entropy:theme', () => { if (flips) { draw(); } });
    setTimeout(compute, 0);
    return el;
  }

  // ======================================================================== modes on an image
  function modesCard() {
    const N = 96, plain = SM.penguin(N), key = { v: rand(16) };
    const figs = [['plain', 'Plaintext'], ['ecb', 'AES-ECB'], ['cbc', 'AES-CBC'], ['ctr', 'AES-CTR'], ['gcm', 'AES-GCM']];
    const els = {}; const wrap = h('div.figs', figs.map(([id, t]) => { const cv = h('canvas.fig', { width: N, height: N, role: 'img', 'aria-label': t + ' of the penguin bitmap' }), cap = h('div.fcap'), st = h('div.fst.mono'); els[id] = { cv, cap, st }; return h('figure', cv, h('figcaption', h('b', t), cap), st); }));
    const draw = (cv, bytes) => { const ctx = cv.getContext('2d'), img = ctx.createImageData(N, N); for (let i = 0; i < N * N; i++) { img.data[4 * i] = bytes[4 * i]; img.data[4 * i + 1] = bytes[4 * i + 1]; img.data[4 * i + 2] = bytes[4 * i + 2]; img.data[4 * i + 3] = 255; } ctx.putImageData(img, 0, 0); };
    const distinct = (b) => { const seen = new Set(); for (let i = 0; i + 16 <= b.length; i += 16) { let k = ''; for (let j = 0; j < 16; j++) k += String.fromCharCode(b[i + j]); seen.add(k); } return seen.size; };
    const total = plain.length / 16, deflated = (b) => En.deflate.zlibCompress(b, { level: 6 }).length;
    const CAP = { plain: 'the original, 96 x 96 pixels', ecb: 'each 16-byte block encrypted on its own', cbc: 'each block mixed with the previous ciphertext', ctr: 'a keystream XORed on', gcm: 'CTR plus an authentication tag' };
    function run() {
      const k = key.v, iv = rand(16), nonce = rand(12);
      const out = { plain, ecb: AES.ecbEncrypt(k, plain, false), cbc: AES.cbcEncrypt(k, iv, plain, false), ctr: AES.ctr(k, iv, plain), gcm: AES.gcmEncrypt(k, nonce, plain, new Uint8Array(0)).ct };
      for (const [id] of figs) { draw(els[id].cv, out[id]); els[id].cap.textContent = ' ' + CAP[id]; const d = distinct(out[id]); els[id].st.replaceChildren(h('div', h('b', fmt.int(d)), ' distinct of ' + fmt.int(total) + ' blocks'), h('div', 'DEFLATE: ', h('b', fmt.int(deflated(out[id])) + ' B'))); els[id].st.classList.toggle('leak', id === 'ecb' || id === 'plain'); }
      note.textContent = 'ECB maps equal plaintext blocks to equal ciphertext blocks, so the picture survives and the data still compresses. CBC, CTR and GCM hide it completely (noise does not compress).';
    }
    const note = h('p.note');
    const el = h('div.card.modes', h('div.hd', h('h2', 'Modes of operation: the penguin test'), h('span.tag', 'AES-128, random key')),
      wrap, note, h('div.row', h('button.btn.sm', { type: 'button', onclick: () => { key.v = rand(16); run(); } }, 'New random key'), h('span.fine', 'Key and IVs come from crypto.getRandomValues and are not shown or stored.')));
    run();
    return el;
  }

  // ======================================================================== GCM tamper
  function tamperCard() {
    const ptIn = h('input', { type: 'text', value: 'Pay Alice $0100 on 2026-12-01', maxlength: 60, 'aria-label': 'Plaintext', spellcheck: 'false' }), aadIn = h('input', { type: 'text', value: 'invoice-4711', maxlength: 40, 'aria-label': 'Associated data', spellcheck: 'false' });
    let key = rand(32), nonce = rand(12), sealed = null, ct = null, tag = null, aadRecv = '', flipped = new Set(), tagFlip = new Set();
    const ctBox = h('div.bytes'), tagBox = h('div.bytes.tag'), aadRecvIn = h('input', { type: 'text', 'aria-label': 'Associated data as received', spellcheck: 'false' }), resG = h('div.res'), resC = h('div.res');
    const el = h('div.card.tamper', h('div.hd', h('h2', 'Tamper with it'), h('span.tag', 'AES-256-GCM vs unauthenticated CTR')),
      h('p.note', 'Encryption hides the message; it does not stop someone changing it. CTR decrypts a modified ciphertext into a modified message with no complaint. GCM adds a tag, and refuses.'),
      h('div.row', h('label.f.grow', h('span', 'Message'), ptIn), h('label.f.grow', h('span', 'Associated data (sent in the clear, authenticated)'), aadIn), h('button.btn.sm.ghost', { type: 'button', onclick: () => { key = rand(32); nonce = rand(12); seal(); } }, 'New key and nonce')),
      h('div.t-cols', h('div', h('div.sub-t', 'Ciphertext as it crosses the wire (click a byte to flip one of its bits)'), ctBox, h('div.sub-t', 'Authentication tag (click to flip)'), tagBox, h('div.sub-t', 'Associated data as received'), aadRecvIn,
        h('div.row.btns', h('button.btn.sm.danger', { type: 'button', onclick: flipAmount }, 'Change the amount'), h('button.btn.sm.ghost', { type: 'button', onclick: () => { aadRecvIn.value = aadRecvIn.value.slice(0, -1) + (aadRecvIn.value.slice(-1) === '2' ? '3' : '2'); decrypt(); } }, 'Tamper with AAD'), h('button.btn.sm.ghost', { type: 'button', onclick: () => { tagFlip.add(0); decrypt(); } }, 'Flip a tag bit'), h('button.btn.sm.ghost', { type: 'button', onclick: reset }, 'Undo'))),
        h('div.t-res', h('div.rtitle', h('b', 'AES-256-GCM'), h('span.pill.good', 'authenticated')), resG, h('div.rtitle', h('b', 'AES-256-CTR'), h('span.pill.bad', 'no authentication')), resC)));
    function seal() {
      const pt = U.utf8(ptIn.value), aad = U.utf8(aadIn.value); sealed = AES.gcmEncrypt(key, nonce, pt, aad); ct = sealed.ct; tag = sealed.tag; flipped = new Set(); tagFlip = new Set(); aadRecvIn.value = aadIn.value; decrypt(true);
    }
    function currentCt() { const c = ct.slice(); for (const i of flipped) c[i] ^= 1; return c; }
    function currentTag() { const t = tag.slice(); for (const i of tagFlip) t[i] ^= 1; return t; }
    function decrypt() {
      const c = currentCt(), t = currentTag(), aad = U.utf8(aadRecvIn.value), orig = U.utf8(ptIn.value);
      ctBox.replaceChildren(...Array.from(c, (b, i) => h('button.by' + (flipped.has(i) ? '.bad' : ''), { type: 'button', 'aria-label': 'byte ' + i, onclick: () => { if (flipped.has(i)) flipped.delete(i); else flipped.add(i); decrypt(); } }, b.toString(16).padStart(2, '0'))));
      tagBox.replaceChildren(...Array.from(t, (b, i) => h('button.by' + (tagFlip.has(i) ? '.bad' : ''), { type: 'button', 'aria-label': 'tag byte ' + i, onclick: () => { if (tagFlip.has(i)) tagFlip.delete(i); else tagFlip.add(i); decrypt(); } }, b.toString(16).padStart(2, '0'))));
      const pt = AES.gcmDecrypt(key, nonce, c, t, aad);
      if (pt) resG.replaceChildren(h('div.ok', '✓ tag verified'), h('div.msg', U.fromUtf8(pt)), h('div.fine', 'Nothing was changed, so the message is released.'));
      else resG.replaceChildren(h('div.badx', '✗ authentication failed'), h('div.msg.none', 'no plaintext released'), h('div.fine', 'The tag does not match the ciphertext, associated data and key. Decryption is refused.'));
      // CTR: same keystream as GCM (counter block = nonce || 2), no check at all
      const ctr = new Uint8Array(16); ctr.set(nonce); ctr[15] = 2; const dec = AES.ctr(key, ctr, c), spans = Array.from(dec, (b, i) => h('span' + (b !== orig[i] ? '.diff' : ''), b >= 32 && b < 127 ? String.fromCharCode(b) : '·'));
      const changed = Array.from(dec).some((b, i) => b !== orig[i]);
      resC.replaceChildren(h('div.' + (changed ? 'warnx' : 'ok'), changed ? '! decrypted without any error, and the message is different' : '✓ decrypted'), h('div.msg', spans), h('div.fine', changed ? 'Flipping a ciphertext bit flips exactly that plaintext bit. An attacker who knows the format can edit the message.' : 'Identical, as expected when nothing was touched.'));
    }
    function flipAmount() { const pt = ptIn.value, i = pt.indexOf('$0100'); const idx = i >= 0 ? i + 4 : 0; flipped.add(idx); decrypt(); }
    function reset() { flipped = new Set(); tagFlip = new Set(); aadRecvIn.value = aadIn.value; decrypt(); }
    ptIn.addEventListener('input', En.ui.debounce(seal, 200)); aadIn.addEventListener('input', En.ui.debounce(seal, 200)); aadRecvIn.addEventListener('input', () => decrypt());
    seal();
    return el;
  }

  En.tabs.ciphers = { build };
})();
