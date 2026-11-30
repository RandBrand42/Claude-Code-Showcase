/* ENTROPY - tab 5: Race. Throughput of our from-scratch code against WebCrypto and CompressionStream, plus every other primitive on its own. */
(function () {
  'use strict';
  const En = window.En, { h, fmt } = En.ui, U = En.util, HS = En.hash, AES = En.aes, D = En.deflate, I = En.inflate, CC = En.chacha, CV = En.curves, A = En.arith, B = En.bwt, Z = En.lzcodecs, CK = En.checksum, S = En.samples;
  const SIZES = [[262144, '256 KiB'], [1048576, '1 MiB'], [4194304, '4 MiB']];
  const subtle = typeof crypto !== 'undefined' && crypto.subtle ? crypto.subtle : null;

  function build(root) {
    const st = { running: false, token: 0, data: null, size: 262144 };
    const sel = h('select', { 'aria-label': 'Data size' }, SIZES.map(([v, t]) => h('option', { value: v, selected: v === st.size }, t))), go = h('button.btn', { type: 'button' }, 'Run the race'), stat = h('div.race-status', { role: 'status' });
    const prog = h('div.prog', h('i'));
    const pairsEl = h('div.pairs'), soloEl = h('div.solo-grid'), pkEl = h('div.solo-grid');
    root.append(h('div.intro', h('h1', 'Race: our JavaScript against the browser\'s native code'), h('p', 'The same data, the same algorithms. WebCrypto and CompressionStream run native code (with hardware instructions where the CPU has them); ours is plain JavaScript written for clarity first. The gap is the point.')),
      h('div.card.race', h('div.race-ctl', h('label.f', h('span', 'Data size'), sel), go, h('div.grow', stat, prog)),
        h('div.grp-t', 'Head to head, throughput (longer bar is faster)'), pairsEl, h('div.grp-t', 'No native counterpart in the browser'), soloEl, h('div.grp-t', 'Public-key operations (per second)'), pkEl,
        h('p.note', 'Method: each task repeats until at least 80 ms have passed and reports the best run, so JIT warm-up is excluded. WebCrypto calls are asynchronous and include their promise overhead; CompressionStream includes stream plumbing. The slowest codecs (order-2 mixing, BWT) use the first 256 KiB. One machine, one browser: treat the ratios as shape, not as a benchmark.')));
    // skeleton rows so the layout is stable before the run
    const pairDefs = [['sha1', 'SHA-1', 'digest'], ['sha256', 'SHA-256', 'digest'], ['sha512', 'SHA-512', 'digest'], ['cbc', 'AES-256-CBC', 'encrypt'], ['gcm', 'AES-256-GCM', 'encrypt + tag'], ['deflate', 'DEFLATE level 6', 'compress'], ['inflate', 'INFLATE', 'decompress']];
    const soloDefs = [['crc', 'CRC-32'], ['adler', 'Adler-32'], ['md5', 'MD5 (broken)'], ['sha3', 'SHA3-256'], ['blake', 'BLAKE2b-512'], ['chacha', 'ChaCha20-Poly1305'], ['lz4', 'LZ4-style compress'], ['lzw', 'LZW compress'], ['rans', 'rANS compress'], ['ac0', 'Arithmetic order-0'], ['ac2', 'Arithmetic order-2 mixing (256 KiB)'], ['bwt', 'BWT pipeline (256 KiB)']];
    const pkDefs = [['x25519', 'X25519 scalar multiplication'], ['edsign', 'Ed25519 sign'], ['edver', 'Ed25519 verify']];
    const rowRefs = {};
    function pairRow([id, name, sub]) {
      const m = h('div.rb.mine', h('span.lab', 'ours'), h('div.tr', h('i')), h('span.v', '—')), n = h('div.rb.native', h('span.lab', 'native'), h('div.tr', h('i')), h('span.v', '—')), ratio = h('div.ratio');
      rowRefs[id] = { m, n, ratio }; return h('div.pair', h('div.pn2', h('b', name), h('small', sub)), h('div.bars', m, n), ratio);
    }
    function soloRow([id, name]) { const r = h('div.rb.solo', h('span.lab', name), h('div.tr', h('i')), h('span.v', '—')); rowRefs[id] = { r }; return r; }
    pairsEl.append(...pairDefs.map(pairRow)); soloEl.append(...soloDefs.map(soloRow)); pkEl.append(...pkDefs.map(soloRow));
    const setBar = (row, v, max, txt) => { row.querySelector('i').style.width = Math.max(1.5, v / max * 100) + '%'; row.querySelector('.v').textContent = txt; };

    // ---- measurement
    const now = () => performance.now();
    // batch timing: grow the repeat count until a window lasts at least minMs, then report the per-call mean of the best of two windows
    function benchSync(fn, minMs) { fn(); let best = Infinity; for (let w = 0; w < 2; w++) { let n = 1, t; for (;;) { const a0 = now(); for (let k = 0; k < n; k++) fn(); t = now() - a0; if (t >= minMs || n >= 4096) break; n = Math.max(n * 2, Math.ceil(n * minMs * 1.15 / Math.max(t, 0.05))); } best = Math.min(best, t / n); if (t > minMs * 1.5) break; } return best; }
    async function benchAsync(fn, minMs) { await fn(); let best = Infinity; for (let w = 0; w < 2; w++) { let n = 1, t; for (;;) { const a0 = now(); for (let k = 0; k < n; k++) await fn(); t = now() - a0; if (t >= minMs || n >= 4096) break; n = Math.max(n * 2, Math.ceil(n * minMs * 1.15 / Math.max(t, 0.05))); } best = Math.min(best, t / n); if (t > minMs * 1.5) break; } return best; }
    async function streamed(kind, ctor, data) { const r = new Response(new Blob([data]).stream().pipeThrough(new ctor(kind))); return new Uint8Array(await r.arrayBuffer()); }

    async function run() {
      if (st.running) return; st.running = true; go.disabled = true; sel.disabled = true; const token = ++st.token;
      const N = +sel.value, data = S.prose(21, N), small = data.subarray(0, Math.min(N, 262144)), minMs = 80, key = U.randomBytes(32), iv16 = U.randomBytes(16), iv12 = U.randomBytes(12);
      const comp = D.zlibCompress(data, { level: 6 });
      const total = pairDefs.length * 2 + soloDefs.length + pkDefs.length; let done = 0;
      const tick = (msg) => { stat.textContent = msg; prog.firstChild.style.width = (done / total * 100) + '%'; };
      let cKey = null, cbcKey = null;
      if (subtle) { cKey = await subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']); cbcKey = await subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt']); }
      const pairs = {
        sha1: [() => HS.hash('sha1', data), () => subtle.digest('SHA-1', data), N], sha256: [() => HS.hash('sha256', data), () => subtle.digest('SHA-256', data), N], sha512: [() => HS.hash('sha512', data), () => subtle.digest('SHA-512', data), N],
        cbc: [() => AES.cbcEncrypt(key, iv16, data), () => subtle.encrypt({ name: 'AES-CBC', iv: iv16 }, cbcKey, data), N], gcm: [() => AES.gcmEncrypt(key, iv12, data, new Uint8Array(0)), () => subtle.encrypt({ name: 'AES-GCM', iv: iv12 }, cKey, data), N],
        deflate: [() => D.zlibCompress(data, { level: 6 }), typeof CompressionStream === 'function' ? () => streamed('deflate', CompressionStream, data) : null, N],
        inflate: [() => I.inflateZlib(comp), typeof DecompressionStream === 'function' ? () => streamed('deflate', DecompressionStream, comp) : null, N],
      };
      const results = {};
      for (const [id, name] of pairDefs) {
        if (token !== st.token) return; const [mine, nat, bytes] = pairs[id]; const R = rowRefs[id];
        tick('Running ' + name + ' (ours)...'); await En.ui.idle(); const tm = benchSync(mine, minMs); done++; const rm = bytes / (tm / 1000);
        setBar(R.m, rm, rm, fmt.rate(rm)); let rn = 0;
        if (nat && (id.startsWith('sha') || id === 'cbc' || id === 'gcm' ? subtle : true)) { tick('Running ' + name + ' (native)...'); await En.ui.idle(); try { const tn = await benchAsync(nat, minMs); rn = bytes / (tn / 1000); } catch (e) { rn = 0; } }
        done++; results[id] = { rm, rn };
        const mx = Math.max(rm, rn); setBar(R.m, rm, mx, fmt.rate(rm)); if (rn) { setBar(R.n, rn, mx, fmt.rate(rn)); const r = rn / rm; R.ratio.replaceChildren(h('b', r >= 1 ? r.toFixed(r < 10 ? 1 : 0) + '×' : (1 / r).toFixed(1) + '×'), r >= 1 ? 'native is faster' : 'ours is faster'); } else { setBar(R.n, 0, 1, 'n/a'); R.n.querySelector('i').style.width = '0%'; R.ratio.textContent = 'not available in this browser'; }
      }
      const solos = {
        crc: [() => CK.crc32(data), N], adler: [() => CK.adler32(data), N], md5: [() => HS.hash('md5', data), N], sha3: [() => HS.hash('sha3-256', data), N], blake: [() => HS.hash('blake2b512', data), N], chacha: [() => CC.seal(key, iv12, data, new Uint8Array(0)), N],
        lz4: [() => Z.lz4Compress(data), N], lzw: [() => Z.lzwCompress(data), N], rans: [() => A.ransCompress(data), N], ac0: [() => A.compressO0(small), small.length], ac2: [() => A.compressO2(small), small.length], bwt: [() => B.compress(small), small.length],
      };
      const sv = []; for (const [id, name] of soloDefs) { if (token !== st.token) return; tick('Running ' + name + '...'); await En.ui.idle(); const [fn, bytes] = solos[id], t = benchSync(fn, minMs); sv.push([id, bytes / (t / 1000)]); done++; const mx = Math.max(...sv.map((x) => x[1])); for (const [i2, v] of sv) setBar(rowRefs[i2].r, v, mx, fmt.rate(v)); }
      const kp = CV.ed25519Keypair(), msg = U.utf8('benchmark message'), sig = CV.ed25519Sign(kp.seed, msg), pk = [];
      const pks = { x25519: () => CV.x25519(key, key), edsign: () => CV.ed25519Sign(kp.seed, msg), edver: () => CV.ed25519Verify(kp.pub, msg, sig) };
      for (const [id, name] of pkDefs) { if (token !== st.token) return; tick('Running ' + name + '...'); await En.ui.idle(); const t = benchSync(pks[id], 150); pk.push([id, 1000 / t]); done++; const mx = Math.max(...pk.map((x) => x[1])); for (const [i2, v] of pk) setBar(rowRefs[i2].r, v, mx, (v >= 100 ? Math.round(v) : v.toFixed(1)) + ' /s'); }
      tick('Done: ' + (N / 1024 | 0) + ' KiB of generated text per task.'); prog.firstChild.style.width = '100%';
      st.running = false; go.disabled = false; sel.disabled = false; st.results = results; go.textContent = 'Run again';
    }
    go.onclick = run; sel.onchange = () => { };
    root.__run = run;
  }

  En.tabs.race = { build, show() { const root = document.getElementById('tab-race'); if (!root.__started && root.__run) { root.__started = true; setTimeout(() => root.__run(), 250); } } };
})();
