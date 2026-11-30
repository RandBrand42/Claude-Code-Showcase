/* QUORUM - panels.js : the DOM panels of the side column (story, chaos, client, checks, events) and the linearizability diagram.
 * Each panel is created once and updated by app.js through its refresh function; user actions go back out through the `app` object. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.Qm = root.Qm || {}; root.Qm.Panels = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const NS = 'http://www.w3.org/2000/svg';
  const fmtT = (ms) => (ms / 1000).toFixed(2) + ' s';
  const showV = (v) => (v === null || v === undefined ? 'nil' : String(v));

  const MUTANTS = [
    { key: 'commitNoMajority', name: 'Commit without a majority', recipe: 'break-commit', desc: 'The leader counts one acknowledgement too few. An isolated leader plus one follower "commit" a write that the real majority never saw.' },
    { key: 'noPersistVote', name: 'Forget votedFor on restart', recipe: 'break-vote', desc: 'The vote is not written to disk. A server that restarts can vote twice in the same term: two leaders, one term.' },
    { key: 'skipLogCheck', name: 'Skip the log-matching check', recipe: 'break-log', desc: 'Followers accept AppendEntries without checking prevLogIndex / prevLogTerm. Lost or reordered messages make logs diverge.' },
    { key: 'countOldTerm', name: 'Commit old-term entries by counting', recipe: 'break-old', desc: 'The figure-8 bug: an earlier-term entry on a majority is declared committed, then overwritten by a later leader.' },
    { key: 'staleRead', name: 'Reads without ReadIndex', recipe: 'break-stale', desc: 'A leader answers reads from local state without confirming it is still the leader. A partitioned leader serves stale data.' },
    { key: 'noDedup', name: 'No duplicate suppression', recipe: 'break-dedup', desc: 'The session table is ignored. A retried or duplicated request executes twice (exactly-once is lost).' },
  ];

  function init(app) {
    const P = { MUTANTS };
    const cmd = (c) => app.cmd(c);

    // ================================================================ story
    const pStory = $('#p-story');
    pStory.innerHTML = '<div class="story-g" id="stGroup"></div><h3 class="story-t" id="stTitle"></h3><div class="prog" aria-hidden="true"><i id="stProg"></i></div><p class="story-b" id="stBlurb"></p>' +
      '<div class="sec"><h4>Run</h4><div class="btns2"><button class="btn primary" id="stRestart" type="button">Restart scenario</button><button class="btn" id="stFree" type="button">Free play</button><button class="btn" id="stNext" type="button">Next scenario</button></div></div>' +
      '<div class="sec"><h4>Try this</h4><div class="story-b" style="margin:0" id="stTry"></div></div>';
    $('#stRestart').onclick = () => app.loadScenario(app.scenario.id);
    $('#stFree').onclick = () => app.loadScenario('free');
    $('#stNext').onclick = () => app.nextScenario();
    P.story = (sc, script) => {
      $('#stGroup').textContent = sc.group; $('#stTitle').textContent = sc.title; $('#stBlurb').textContent = sc.blurb;
      $('#stProg').style.width = (script ? Math.round(script.progress * 100) : 0) + '%';
      $('#stTry').innerHTML = sc.id === 'free' ? 'Press <kbd>K</kbd> to kill the leader, <kbd>P</kbd> to partition it away, or drag a line across the ring. Switch to <b>Client</b> to write and read. Turn on the chaos monkey with <kbd>C</kbd> and watch the invariants stay green.'
        : sc.group === 'Break it' ? 'The bug is already switched on. Watch the invariant monitor on the right; when it turns red, scrub the timeline back to see the events that led there, and switch the bug off in <b>Chaos</b> to replay the same run safely.'
          : 'Pause and use <kbd>.</kbd> to process one event at a time. Drag the timeline slider back to replay from the seed. Damage the network yourself at any moment: the story continues, and you can always branch from the past.';
    };

    // ================================================================ chaos
    const pChaos = $('#p-chaos');
    pChaos.innerHTML =
      '<div class="sec"><h4>Servers</h4><div class="btns2">' +
      '<button class="btn danger" data-a="killLeader" type="button" title="K">Kill leader</button><button class="btn danger" data-a="killRandom" type="button">Kill random</button><button class="btn" data-a="restart" type="button" title="R">Restart dead</button>' +
      '<button class="btn" data-a="timeout" type="button">Force election</button><button class="btn" data-a="snapshot" type="button">Snapshot all</button></div></div>' +
      '<div class="sec"><h4>Network</h4><div class="btns2"><button class="btn danger" data-a="partLeader" type="button" title="P">Cut leader off</button><button class="btn danger" data-a="split" type="button">Split in two</button><button class="btn" data-a="heal" type="button" title="H">Heal all</button></div>' +
      '<div style="margin-top:8px"><label class="slider"><span>Drop</span><input type="range" id="sLoss" min="0" max="60" step="5" value="0"><output id="oLoss">0%</output></label>' +
      '<label class="slider"><span>Duplicate</span><input type="range" id="sDup" min="0" max="50" step="5" value="0"><output id="oDup">0%</output></label>' +
      '<label class="slider"><span>Reorder</span><input type="range" id="sReo" min="0" max="60" step="5" value="0"><output id="oReo">0%</output></label>' +
      '<label class="slider"><span>Latency</span><input type="range" id="sLat" min="5" max="200" step="5" value="25"><output id="oLat">5-25 ms</output></label></div></div>' +
      '<div class="sec"><h4>Automation</h4><div class="btns2"><button class="btn" id="aMonkey" type="button" title="C">Chaos monkey</button><select class="btn" id="aMonkeyRate" aria-label="Chaos intensity"><option value="400">gentle</option><option value="200" selected>steady</option><option value="80">fierce</option></select>' +
      '<button class="btn" id="aLoad" type="button" title="W">Client workload</button></div></div>' +
      '<div class="sec"><h4>Break it: inject a known bug</h4><div id="mutList"></div></div>';
    const ml = $('#mutList');
    ml.innerHTML = MUTANTS.map((m) => '<div class="mut" data-m="' + m.key + '"><button class="sw" role="switch" aria-checked="false" aria-label="' + esc(m.name) + '" data-sw="' + m.key + '"></button><b>' + esc(m.name) + '</b><button class="btn" data-recipe="' + m.recipe + '" type="button" title="Load a scripted run that triggers this bug">Show me</button><small>' + esc(m.desc) + '</small></div>').join('');
    pChaos.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]'); if (b) return app.action(b.dataset.a);
      const sw = e.target.closest('[data-sw]'); if (sw) { const on = sw.getAttribute('aria-checked') !== 'true'; cmd({ t: 'mutation', name: sw.dataset.sw, on }); return P.chaos(); }
      const rc = e.target.closest('[data-recipe]'); if (rc) return app.loadScenario(rc.dataset.recipe);
    });
    const slide = (id, out, fmt, mk) => { const el = $(id), o = $(out); const upd = () => { o.textContent = fmt(+el.value); el.style.setProperty('--fill', ((el.value - el.min) / (el.max - el.min) * 100) + '%'); }; el.addEventListener('input', upd); el.addEventListener('change', () => cmd(mk(+el.value))); upd(); return upd; };
    slide('#sLoss', '#oLoss', (v) => v + '%', (v) => ({ t: 'loss', p: v / 100 }));
    slide('#sDup', '#oDup', (v) => v + '%', (v) => ({ t: 'dup', p: v / 100 }));
    slide('#sReo', '#oReo', (v) => v + '%', (v) => ({ t: 'reorder', p: v / 100 }));
    const latFmt = (v) => Math.max(1, Math.round(v / 5)) + '-' + v + ' ms'; slide('#sLat', '#oLat', latFmt, (v) => ({ t: 'delay', min: Math.max(1, Math.round(v / 5)), max: v }));
    $('#aMonkey').onclick = () => app.action('monkey'); $('#aLoad').onclick = () => app.action('workload');
    $('#aMonkeyRate').onchange = () => { if (app.sim().monkey.on) cmd({ t: 'monkey', on: true, opts: { every: +$('#aMonkeyRate').value } }); };
    P.chaos = () => {
      const sim = app.sim();
      $('#aMonkey').classList.toggle('on', sim.monkey.on); $('#aLoad').classList.toggle('on', sim.wl.on);
      for (const m of MUTANTS) { const on = !!sim.mutations[m.key]; const row = ml.querySelector('[data-m="' + m.key + '"]'); row.classList.toggle('on', on); row.querySelector('.sw').setAttribute('aria-checked', on ? 'true' : 'false'); }
      const net = sim.net, set = (id, v, o, f) => { const el = $(id); if (document.activeElement !== el) { el.value = v; $(o).textContent = f(+el.value); el.style.setProperty('--fill', ((el.value - el.min) / (el.max - el.min) * 100) + '%'); } };
      set('#sLoss', Math.round(net.loss * 100), '#oLoss', (v) => v + '%'); set('#sDup', Math.round(net.dup * 100), '#oDup', (v) => v + '%'); set('#sReo', Math.round(net.reorder * 100), '#oReo', (v) => v + '%'); set('#sLat', net.dmax, '#oLat', latFmt);
    };

    // ================================================================ client
    const pClient = $('#p-client');
    pClient.innerHTML = '<div class="sec"><h4>Send an operation</h4><div class="form">' +
      '<label class="lbl" for="cOp">op</label><select id="cOp" aria-label="Operation"><option value="put">put</option><option value="get">get (ReadIndex)</option><option value="cas">cas</option><option value="del">delete</option></select><select id="cKey" aria-label="Key"><option>x</option><option>y</option><option>z</option></select>' +
      '<label class="lbl" for="cVal" id="lVal">value</label><input type="text" id="cVal" value="hello" autocomplete="off" spellcheck="false" aria-label="Value"><input type="text" id="cExp" value="" placeholder="expect (blank = nil)" autocomplete="off" spellcheck="false" aria-label="Expected value for cas" class="v2">' +
      '<label class="lbl" for="cWho">client</label><select id="cWho" aria-label="Client"><option>c1</option><option>c2</option><option>c3</option></select><div class="full v2"><button class="btn primary" id="cSend" type="button">Send</button><button class="btn" id="cBurst" type="button" title="Five puts to random keys">Burst x5</button></div></div>' +
      '<p class="story-b" style="margin:8px 0 0;font-size:12px">Each client has one request in flight and retries on timeout with the same sequence number; the leader\'s session table makes retries exactly-once. Reads go through ReadIndex. The history below feeds the linearizability checker.</p></div>' +
      '<div class="sec"><h4>History <span class="hint" id="hCount"></span></h4><div class="hist" id="hist"></div></div>';
    const syncForm = () => { const op = $('#cOp').value; $('#cVal').hidden = op === 'get' || op === 'del'; $('#lVal').hidden = op === 'get' || op === 'del'; $('#cExp').hidden = op !== 'cas'; $('#lVal').textContent = op === 'cas' ? 'new / expect' : 'value'; };
    $('#cOp').onchange = syncForm; syncForm();
    const send = () => {
      const op = $('#cOp').value, k = $('#cKey').value, v = $('#cVal').value, e = $('#cExp').value;
      const o = op === 'put' ? { t: 'put', k, v } : op === 'get' ? { t: 'get', k } : op === 'del' ? { t: 'del', k } : { t: 'cas', k, e: e === '' ? null : e, v: v === '' ? null : v };
      cmd({ t: 'client', cid: $('#cWho').value, op: o });
    };
    $('#cSend').onclick = send; $('#cVal').onkeydown = $('#cExp').onkeydown = (e) => { if (e.key === 'Enter') send(); e.stopPropagation(); };
    $('#cBurst').onclick = () => { let n = app.sim().wl.counter; for (let i = 0; i < 5; i++) { n++; cmd({ t: 'client', cid: $('#cWho').value, op: { t: 'put', k: ['x', 'y', 'z'][(n + i) % 3], v: 'b' + n } }); } app.sim().wl.counter = n; };
    let hSig = '';
    P.client = (badIds) => {
      const h = app.sim().history, done = h.reduce((a, x) => a + (x.ret !== null ? 1 : 0), 0), sig = h.length + ':' + done + ':' + (badIds ? badIds.size : 0);
      $('#nClient').textContent = h.length ? String(h.length) : '';
      if (sig === hSig) return; hSig = sig;
      $('#hCount').textContent = h.length ? '(' + done + ' of ' + h.length + ' answered)' : '';
      const rows = []; for (let i = h.length - 1; i >= 0 && rows.length < 70; i--) {
        const x = h[i], st = x.ret === null ? (x.gaveUp ? 'gave up' : 'waiting') : fmtT(x.ret - x.invoke).replace(' s', ' s');
        const cls = (x.ret === null ? (x.gaveUp ? 'gave' : 'pend') : (x.kind === 'cas' && !x.ok ? 'fail' : '')) + (badIds && badIds.has(x.id) ? ' bad' : '');
        rows.push('<div class="h ' + cls + '"><span class="c">' + esc(x.cid) + '</span><span class="op">' + esc(app.sim().fmtOp(x)) + '</span><span class="st">' + st + '</span></div>');
      }
      $('#hist').innerHTML = rows.join('') || '<div class="story-b" style="margin:0">No operations yet. Send one above, or turn on the workload (<kbd>W</kbd>).</div>';
    };

    // ================================================================ checks
    const pChecks = $('#p-checks');
    pChecks.innerHTML = '<div class="sec"><h4>Linearizability</h4><div id="linVerdict"></div><div class="legend2" id="linLegend"></div><div class="linv" id="linv"></div></div>' +
      '<div class="sec"><h4>The five safety properties</h4><div id="invDesc"></div></div>';
    P.invDesc = (summary) => {
      $('#invDesc').innerHTML = summary.map((s) => '<div class="h' + (s.violation ? ' bad' : '') + '" style="grid-template-columns:1fr auto;margin-bottom:4px"><span><b>' + esc(s.name) + '</b><br><span style="color:var(--dim);font-size:11.5px">' + esc(s.desc) + '</span>' + (s.violation ? '<br><span style="color:var(--bad);font-size:11.5px">' + esc(s.violation.msg) + '</span>' : '') + '</span><span class="st" style="color:' + (s.violation ? 'var(--bad)' : 'var(--ok)') + '">' + s.checks.toLocaleString('en') + '</span></div>').join('');
    };
    const mk = (n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
    P.checks = (res, history, summary) => {
      const vd = $('#linVerdict');
      if (!res) { vd.innerHTML = '<div class="story-b" style="margin:0">No client operations yet. Send some from the Client tab (or turn on the workload with W) and every history is searched for a valid single-copy order.</div>'; $('#linLegend').innerHTML = ''; $('#linv').innerHTML = ''; P.invDesc(summary); return; }
      const nDone = history.filter((x) => x.ret !== null).length;
      if (res.ok === true) vd.innerHTML = '<div class="verdict"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="var(--ok)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg><div><b>Linearizable</b><span>' + history.length + ' operations (' + nDone + ' answered, ' + res.pending + ' unanswered) across ' + Object.keys(res.keys).length + ' keys: a single-copy order exists that respects real time. Diamonds mark the linearization points found.</span></div></div>';
      else if (res.ok === false) { const f = res.failure; vd.innerHTML = '<div class="verdict bad"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="var(--bad)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M18 6 6 18"/></svg><div><b>Not linearizable (key ' + esc(f.key) + ')</b><span>No order of these ' + f.ops.length + ' operations explains what clients saw. This is the minimal failing window: remove any one of them and the rest is fine.</span></div></div>'; }
      else vd.innerHTML = '<div class="verdict unk"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="var(--c-vote)" stroke-width="2.6" stroke-linecap="round"><path d="M12 7v6M12 17h.01"/></svg><div><b>Undecided</b><span>The search budget ran out (many concurrent operations). The checker reports "unknown" rather than guessing.</span></div></div>';
      $('#linLegend').innerHTML = ['put', 'get', 'cas', 'del'].map((k) => '<span class="key"><i style="background:' + KCOL[k] + '"></i>' + k + '</span>').join('') + '<span class="key"><i style="background:transparent;border:1.5px solid var(--text);transform:rotate(45deg)"></i>linearization point</span>';
      const box = $('#linv'); box.innerHTML = '';
      if (res.ok === false) { box.appendChild(diagram('key ' + res.failure.key + ': minimal failing window', res.failure.ops, null, true)); box.appendChild(failureText(res.failure)); }
      else for (const k of Object.keys(res.keys)) { const info = res.keys[k]; const ops = history.filter((x) => x.key === k); if (!ops.length) continue; box.appendChild(diagram('key ' + k + ' (' + ops.length + ' ops)', ops, info.points || null, false)); }
      P.invDesc(summary);
    };
    const KCOL = { put: 'var(--accent)', get: 'var(--c-ae)', cas: 'var(--c-vote)', del: 'var(--c-snap)' };
    function opLabel(o) { return o.kind === 'put' ? 'put ' + showV(o.value) : o.kind === 'get' ? 'get' + (o.ret !== null ? '=' + showV(o.out) : '') : o.kind === 'cas' ? 'cas ' + showV(o.exp) + '>' + showV(o.nv) + (o.ret !== null ? (o.ok ? ' ✓' : ' ✗') : '') : 'del'; }
    function failureText(f) {
      const d = document.createElement('div'); d.className = 'hist'; d.style.marginTop = '8px';
      d.innerHTML = f.ops.slice().sort((a, b) => a.invoke - b.invoke).map((o) => '<div class="h bad" style="grid-template-columns:34px 1fr auto"><span class="c">' + esc(o.cid || '') + '</span><span class="op">' + esc(opLabel(o)) + '</span><span class="st" style="color:var(--text)">' + fmtT(o.invoke) + ' → ' + (o.ret === null ? 'never' : fmtT(o.ret)) + '</span></div>').join('');
      return d;
    }
    /** One register as a Gantt chart on a compressed time axis (only the instants where some operation starts or ends get a slot, so short
     *  operations stay legible). Bars run invoke..return, dashed = never answered, diamonds = linearization points, dotted line = the order. */
    function diagram(title, ops, points, failing) {
      const wrap = document.createElement('div'); const hd = document.createElement('div'); hd.className = 'keyhd'; hd.textContent = title; wrap.appendChild(hd);
      const shown = ops.slice().sort((a, b) => a.invoke - b.invoke).slice(failing ? 0 : -12), more = ops.length - shown.length;
      const W = 380, labelW = 118, padR = 10, rowH = 18, top = 4, plotW = W - labelW - padR;
      const times = []; for (const o of shown) { times.push(o.invoke); if (o.ret !== null) times.push(o.ret); }
      if (points) for (const p of points) if (shown.some((o) => o.id === p.id)) times.push(p.t);
      const b = Array.from(new Set(times)).sort((x, y) => x - y), n = b.length, slot = plotW / Math.max(1, n + (shown.some((o) => o.ret === null) ? 1 : 0) - 1);
      const X = (t) => { let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (b[m] < t) lo = m + 1; else hi = m; } if (b[lo] === t || lo === 0) return labelW + lo * slot; return labelW + (lo - 1 + (t - b[lo - 1]) / (b[lo] - b[lo - 1])) * slot; };
      const H = top + shown.length * rowH + 4, svg = mk('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': title }); svg.style.height = 'auto';
      const pointOf = {}; if (points) for (const p of points) pointOf[p.id] = p.t;
      const chain = [];
      shown.forEach((o, i) => {
        const y = top + i * rowH, a = X(o.invoke), e = o.ret === null ? labelW + plotW : X(o.ret), w = Math.max(11, e - a), col = KCOL[o.kind];
        if (i % 2 === 0) svg.appendChild(mk('rect', { x: 0, y, width: W, height: rowH, fill: 'var(--panel2)', 'fill-opacity': 0.55, rx: 3 }));
        svg.appendChild(Object.assign(mk('text', { x: 6, y: y + 12.5, fill: failing ? 'var(--text)' : 'var(--dim)', 'font-size': 10, 'font-family': 'var(--mono)', 'pointer-events': 'none' }), { textContent: (o.cid || '') + ' ' + opLabel(o).slice(0, 17) }));
        svg.appendChild(mk('rect', { x: a, y: y + 3, width: w, height: rowH - 6, rx: 4, fill: col, 'fill-opacity': o.ret === null ? 0.16 : 0.38, stroke: failing ? 'var(--bad)' : col, 'stroke-width': failing ? 1.7 : 1.2, 'stroke-dasharray': o.ret === null ? '3 3' : '' }));
        const tp = pointOf[o.id]; if (tp !== undefined) { const px = Math.min(a + w - 3, Math.max(a + 3, X(tp))), py = y + rowH / 2; chain.push([px, py]); svg.appendChild(mk('path', { d: 'M' + px + ' ' + (py - 5) + ' l4.5 5 l-4.5 5 l-4.5 -5z', fill: 'var(--bg)', stroke: 'var(--text)', 'stroke-width': 1.4 })); }
      });
      if (chain.length > 1) { const pl = mk('polyline', { points: chain.map((c) => c.join(',')).join(' '), fill: 'none', stroke: 'var(--text)', 'stroke-opacity': 0.28, 'stroke-dasharray': '2 3', 'stroke-width': 1 }); svg.insertBefore(pl, svg.lastChild); }
      wrap.appendChild(svg);
      if (more > 0) { const m = document.createElement('div'); m.className = 'hint'; m.style.margin = '2px 0 0 6px'; m.textContent = more + ' earlier operations not drawn'; wrap.appendChild(m); }
      return wrap;
    }

    // ================================================================ events (virtual list)
    const pEv = $('#p-events');
    pEv.innerHTML = '<div class="evtools"><label class="chk"><input type="checkbox" id="evChat"> message traffic</label><span class="hint" id="evCount"></span><span class="grow"></span><span class="hint">click a row to travel there</span></div><div class="evl" id="evl"><div id="evSpace" style="position:relative"></div></div>';
    const evl = $('#evl'), evSpace = $('#evSpace'), ROW = 22; let evItems = [], follow = true, evCursor = 0;
    $('#evChat').onchange = () => app.rebuildEvents();
    evl.addEventListener('scroll', () => { follow = evl.scrollTop + evl.clientHeight >= evl.scrollHeight - 30; drawEv(); });
    evl.addEventListener('click', (e) => { const r = e.target.closest('.ev'); if (r) app.seek(+r.dataset.i); });
    function drawEv() {
      if (pEv.hidden) return;
      const total = evItems.length, h = evl.clientHeight || 300; evSpace.style.height = total * ROW + 'px';
      const a = Math.max(0, Math.floor(evl.scrollTop / ROW) - 2), b = Math.min(total, a + Math.ceil(h / ROW) + 5); let out = '';
      for (let i = a; i < b; i++) { const it = evItems[i]; out += '<div class="ev k-' + it.kind + (it.i === evCursor ? ' now' : it.i > evCursor ? ' future' : '') + '" data-i="' + it.i + '" style="top:' + i * ROW + 'px"><span class="t">' + (it.t / 1000).toFixed(3) + '</span><span class="n">' + (it.node ? 'S' + it.node : '') + '</span><span class="x" title="' + esc(it.text) + '">' + esc(it.text) + '</span></div>'; }
      evSpace.innerHTML = out;
    }
    let lastCur = -1;
    P.events = (items, cursor, live) => {
      evItems = items; evCursor = cursor; $('#evCount').textContent = items.length.toLocaleString('en') + ' shown'; $('#nEvents').textContent = ''; evSpace.style.height = items.length * ROW + 'px';
      if (live && follow) evl.scrollTop = evl.scrollHeight;
      else if (!live && cursor !== lastCur) { let lo = 0, hi = items.length; while (lo < hi) { const m = (lo + hi) >> 1; if (items[m].i < cursor) lo = m + 1; else hi = m; } const y = lo * ROW, h = evl.clientHeight; if (y < evl.scrollTop || y > evl.scrollTop + h - ROW) evl.scrollTop = Math.max(0, y - h / 2); }
      lastCur = cursor; drawEv();
    };
    P.showChat = () => $('#evChat').checked;
    P.drawEv = drawEv;
    return P;
  }
  return { init, MUTANTS };
});
