/* ENTROPY - tab 4: Keys. An X25519 handshake between two simulated parties (with a man in the middle) and Ed25519 sign / verify with tamper demos. */
(function () {
  'use strict';
  const En = window.En, { h, s, fmt } = En.ui, U = En.util, CV = En.curves, HS = En.hash, CC = En.chacha;
  const hex = U.hex, short = (u8) => hex(u8).replace(/(.{32})/g, '$1\n').trim();
  const t = (fn) => { const a = performance.now(), r = fn(); return [r, performance.now() - a]; };

  function build(root) {
    root.append(h('div.intro', h('h1', 'Keys: agree on a secret in public, prove who wrote it'), h('p', 'Two parties who have never met derive the same secret over an open channel (X25519), turn it into a session key (HKDF) and talk with ChaCha20-Poly1305. A signature (Ed25519) then shows how a message can be tied to its author.')),
      h('div.banner.strong', s('svg', { viewBox: '0 0 24 24' }, s('path', { d: 'M12 3 22 20H2z' }), s('path', { d: 'M12 10v4.5M12 17.2v.1' })), h('div', h('b', 'Warning. '), CV.BANNER, ' Every key shown here is a throwaway demo key drawn from crypto.getRandomValues in this page; nothing is stored or sent.')));
    root.append(h('div.grid.g2.keys-grid', handshakeCard(), signCard()));
  }

  // ======================================================================== X25519 handshake
  function handshakeCard() {
    const st = { stage: 0, a: null, b: null, m: null, attack: 'none', tScalar: 0, chat: 'Meet at the harbour at nine.' };
    const atk = h('select', { 'aria-label': 'Attacker' }, [['none', 'No attacker'], ['mitm', 'Mallory swaps both public keys'], ['low', 'Bob sends a low-order point (all zeros)']].map(([v, tx]) => h('option', { value: v }, tx)));
    const btnNext = h('button.btn', { type: 'button' }, 'Next step'), btnAll = h('button.btn.ghost', { type: 'button' }, 'Run all'), btnNew = h('button.btn.ghost', { type: 'button' }, 'New keys');
    const chat = h('input', { type: 'text', value: st.chat, maxlength: 80, 'aria-label': 'Message from Alice' });
    const stepsEl = h('ol.hs-steps');
    const colA = h('div.party.alice'), colB = h('div.party.bob'), wire = h('div.wire'), chatOut = h('div.chat-out');
    const el = h('div.card.hs', h('div.hd', h('h2', 'X25519 handshake'), h('span.tag', 'Alice and Bob, over an open wire')),
      h('p.note', 'Each side keeps a private scalar and publishes a public point. Multiplying the other side\'s public point by your own private scalar gives the same shared secret on both ends, and an eavesdropper who sees only the two public points cannot compute it.'),
      h('div.row', h('label.f.grow', h('span', 'Attack'), atk), btnNext, btnAll, btnNew), stepsEl, h('div.hs-cols', colA, wire, colB), h('div.sub-t', 'Then talk'), h('div.row', h('label.f.grow', h('span', 'Alice says'), chat)), chatOut);
    const STEPS = ['Each side picks a random private key and publishes its public key', 'The public keys cross the wire (Mallory may swap them)', 'Each side multiplies the other\'s public key by its own private key', 'HKDF-SHA256 turns the shared secret into a session key', 'Alice seals a message with ChaCha20-Poly1305, Bob opens it'];
    function newKeys() { st.stage = 0; st.a = CV.x25519Keypair(); st.b = CV.x25519Keypair(); st.m = CV.x25519Keypair(); render(); }
    const field = (label, val, cls) => h('div.fld' + (cls ? '.' + cls : ''), h('span.fl', label), val ? h('code.fv', val) : h('span.fv.none', '—'));
    function render() {
      st.attack = atk.value; const s0 = st.stage;
      stepsEl.replaceChildren(...STEPS.map((tx, i) => h('li' + (i < s0 ? '.done' : i === s0 ? '.now' : ''), tx)));
      const mitm = st.attack === 'mitm', low = st.attack === 'low';
      const aSeen = s0 >= 2 ? (mitm ? st.m.pub : st.a.pub) : null;                          // what Bob receives as "Alice's" key
      const bSeen = s0 >= 2 ? (low ? new Uint8Array(32) : mitm ? st.m.pub : st.b.pub) : null; // what Alice receives as "Bob's" key
      let secA = null, secB = null, tA = 0, tB = 0, keyA = null, keyB = null, abort = false, secM1 = null, secM2 = null;
      if (s0 >= 3) {
        [secA, tA] = t(() => CV.x25519(st.a.priv, bSeen)); [secB, tB] = t(() => CV.x25519(st.b.priv, aSeen));
        if (mitm) { secM1 = CV.x25519(st.m.priv, st.a.pub); secM2 = CV.x25519(st.m.priv, st.b.pub); }
        if (CV.isZero(secA)) abort = true;
      }
      if (s0 >= 4 && !abort) { keyA = HS.hkdf('sha256', secA, U.utf8('entropy-demo-salt'), U.utf8('session key'), 32); keyB = HS.hkdf('sha256', secB, U.utf8('entropy-demo-salt'), U.utf8('session key'), 32); }
      const match = secA && secB && U.eq(secA, secB);
      colA.replaceChildren(h('div.pn', h('b', 'Alice'), h('span.pill', 'a')), field('private key (clamped scalar)', hex(CV.clampScalar(st.a.priv)).slice(0, 32) + '…'), field('public key  a·G', short(st.a.pub)), field("Bob's public key as received", bSeen ? short(bSeen) : null, mitm && bSeen ? 'bad' : ''),
        field('shared secret', secA ? short(secA) : null, abort ? 'bad' : ''), field('session key (HKDF)', keyA ? short(keyA) : null));
      colB.replaceChildren(h('div.pn', h('b', 'Bob'), h('span.pill', 'b')), field('private key (clamped scalar)', hex(CV.clampScalar(st.b.priv)).slice(0, 32) + '…'), field('public key  b·G', short(st.b.pub)), field("Alice's public key as received", aSeen ? short(aSeen) : null, mitm && aSeen ? 'bad' : ''),
        field('shared secret', secB ? short(secB) : null), field('session key (HKDF)', keyB ? short(keyB) : null));
      wire.replaceChildren(...[h('div.w-arrow' + (s0 >= 2 ? '.on' : ''), '→'), h('div.w-arrow.back' + (s0 >= 2 ? '.on' : ''), '←'),
        s0 >= 3 ? h('div.verdict', abort ? h('span.pill.bad', 'secret is all zeros: Alice aborts') : match ? h('span.pill.good', 'secrets are equal') : h('span.pill.bad', 'secrets differ'), h('div.fine', 'scalar multiplication: ' + fmt.ms(tA) + ' and ' + fmt.ms(tB) + ' (BigInt, not tuned)')) : h('div.fine', 'wire'),
        mitm && s0 >= 2 ? h('div.mal', h('b', 'Mallory'), h('div.fine', 'holds m, and shares one secret with each side' + (s0 >= 3 ? ':' : '')), s0 >= 3 ? h('code', hex(secM1).slice(0, 16) + '… with Alice') : null, s0 >= 3 ? h('code', hex(secM2).slice(0, 16) + '… with Bob') : null) : null].filter(Boolean));
      // chat
      chatOut.replaceChildren();
      if (s0 >= 4 && !abort) {
        const pt = U.utf8(chat.value), nonce = new Uint8Array(12), aad = U.utf8('alice->bob'), sealed = CC.seal(keyA, nonce, pt, aad), opened = CC.open(keyB, nonce, sealed.ct, sealed.tag, aad);
        chatOut.append(h('div.msgrow', h('span.k', 'on the wire '), h('code', hex(sealed.ct)), h('code.tagc', ' ' + hex(sealed.tag))),
          h('div.msgrow', h('b', 'Bob: '), opened ? h('span.ok', '✓ "' + U.fromUtf8(opened) + '"') : h('span.badx', '✗ authentication failed: his key is not the one Alice used')));
        if (mitm) { const keyM1 = HS.hkdf('sha256', secM1, U.utf8('entropy-demo-salt'), U.utf8('session key'), 32), read = CC.open(keyM1, nonce, sealed.ct, sealed.tag, aad); chatOut.append(h('div.msgrow', h('b', 'Mallory: '), read ? h('span.warnx', 'reads "' + U.fromUtf8(read) + '", and could re-seal it for Bob unnoticed') : '')); chatOut.append(h('p.fine', 'Unauthenticated Diffie-Hellman only protects against eavesdroppers. To stop a man in the middle, the public keys must be signed with a key the other side already trusts: see Ed25519.')); }
      } else if (abort) chatOut.append(h('p.note', 'A low-order point makes every shared secret the same (zero) whatever the private key. Implementations must check for this and abort, as Alice does here.'));
      else chatOut.append(h('p.note', 'Run the steps above to open the channel.'));
      btnNext.disabled = s0 >= 4; btnNext.textContent = s0 >= 4 ? 'Done' : 'Next step';
    }
    btnNext.onclick = () => { if (st.stage < 4) { st.stage++; render(); } };
    btnAll.onclick = () => { st.stage = 4; render(); };
    btnNew.onclick = () => { newKeys(); };
    atk.onchange = render; chat.addEventListener('input', En.ui.debounce(() => { if (st.stage >= 4) render(); }, 200));
    newKeys(); st.stage = 4; render();
    return el;
  }

  // ======================================================================== Ed25519
  function signCard() {
    const st = { kp: CV.ed25519Keypair(), other: CV.ed25519Keypair(), sig: null, msg: null, rsig: null, rmsg: null, rpub: null, tSign: 0, tVerify: 0 };
    const msgIn = h('textarea', { rows: 2, spellcheck: 'false', 'aria-label': 'Message to sign' }); msgIn.value = 'I, Ada, approve release 1.4.2 for Friday.';
    const pubEl = h('code.big-hex'), seedEl = h('code.big-hex.dim'), sigEl = h('div.sigbytes'), res = h('div.sigres'), recvMsg = h('div.recv.mono'), eq = h('div.fine.eq');
    const el = h('div.card.sg', h('div.hd', h('h2', 'Ed25519 signatures'), h('span.tag', 'sign with a secret, verify with a public key')),
      h('p.note', 'The signer hashes the message together with a secret nonce, so no randomness is needed to sign. Anyone holding the public key can check the signature; changing a single bit of the message, the signature or the key makes verification fail.'),
      h('div.row', h('button.btn.sm.ghost', { type: 'button', onclick: () => { st.kp = CV.ed25519Keypair(); sign(); } }, 'New key pair')),
      h('div.sub-t', 'Public key (32 bytes)'), pubEl, h('div.sub-t', 'Private seed (32 bytes, demo only)'), seedEl,
      h('div.sub-t', 'Message'), msgIn, h('div.sub-t', 'Signature = R (32 bytes) | S (32 bytes)'), sigEl,
      h('div.sub-t', 'What the verifier receives'), recvMsg,
      h('div.row.btns', h('button.btn.sm.danger', { type: 'button', onclick: () => { tamper('msg'); } }, 'Flip a bit in the message'), h('button.btn.sm.danger', { type: 'button', onclick: () => tamper('R') }, 'Flip a bit in R'), h('button.btn.sm.danger', { type: 'button', onclick: () => tamper('S') }, 'Flip a bit in S'),
        h('button.btn.sm.ghost', { type: 'button', onclick: () => tamper('key') }, 'Verify with another public key'), h('button.btn.sm.ghost', { type: 'button', onclick: () => tamper('malleate') }, 'Add L to S'), h('button.btn.sm.ghost', { type: 'button', onclick: () => resetRecv() }, 'Undo')),
      res, eq);
    function sign() {
      const m = U.utf8(msgIn.value); const [sig, ts] = t(() => CV.ed25519Sign(st.kp.seed, m)); st.sig = sig; st.msg = m; st.tSign = ts; st.rsig = sig.slice(); st.rmsg = m.slice(); st.rpub = st.kp.pub; st.note = '';
      pubEl.textContent = hex(st.kp.pub); seedEl.textContent = hex(st.kp.seed); showSig(); verify();
    }
    function showSig() {
      const sg = st.rsig, changed = (i) => sg[i] !== st.sig[i];
      sigEl.replaceChildren(h('div.sigpart.r', h('span.sl', 'R'), ...Array.from(sg.subarray(0, 32), (b, i) => h('span' + (changed(i) ? '.chg' : ''), b.toString(16).padStart(2, '0')))), h('div.sigpart.sv', h('span.sl', 'S'), ...Array.from(sg.subarray(32), (b, i) => h('span' + (changed(i + 32) ? '.chg' : ''), b.toString(16).padStart(2, '0')))));
      const diff = Array.from(st.rmsg, (b, i) => h('span' + (b !== st.msg[i] ? '.chg' : ''), b >= 32 && b < 127 ? String.fromCharCode(b) : '·'));
      recvMsg.replaceChildren(...diff);
    }
    function verify() {
      const [ok, tv] = t(() => CV.ed25519Verify(st.rpub, st.rmsg, st.rsig)); st.tVerify = tv;
      res.replaceChildren(...[h('div.vline', ok ? h('span.pill.good', '✓ signature valid') : h('span.pill.bad', '✗ signature INVALID'), h('span.fine', 'sign ' + fmt.ms(st.tSign) + ', verify ' + fmt.ms(tv))), st.note ? h('div.fine', st.note) : null].filter(Boolean));
      eq.textContent = 'verifier checks:  [S]B = R + [k]A   where k = SHA-512(R | A | message) mod L';
    }
    function tamper(kind) {
      if (kind === 'msg') { const m = st.rmsg.slice(); m[Math.floor(Math.random() * m.length) % Math.max(1, m.length)] ^= 1 << Math.floor(Math.random() * 8); if (!m.length) return; st.rmsg = m; st.note = 'One bit of the message differs, so the hash k differs and the equation no longer holds.'; }
      else if (kind === 'R') { const sg = st.rsig.slice(); sg[Math.floor(Math.random() * 32)] ^= 1 << Math.floor(Math.random() * 8); st.rsig = sg; st.note = 'R is a curve point (often not even a valid one after a bit flip) and is hashed into k.'; }
      else if (kind === 'S') { const sg = st.rsig.slice(); sg[32 + Math.floor(Math.random() * 31)] ^= 1 << Math.floor(Math.random() * 8); st.rsig = sg; st.note = 'S is the scalar in [S]B; changing it moves the left side of the equation.'; }
      else if (kind === 'key') { st.rpub = st.other.pub; st.note = 'A different public key A changes both k and the right side of the equation.'; }
      else if (kind === 'malleate') { const S = U.bytesToBigLE(st.sig.subarray(32)) + CV.L; st.rsig = U.concat(st.sig.subarray(0, 32), U.bigToBytesLE(S, 32)); st.note = 'S + L is the same point multiple mathematically, but RFC 8032 requires S < L, so a verifier must reject it (otherwise signatures could be re-encoded by a third party).'; }
      showSig(); verify();
    }
    function resetRecv() { st.rsig = st.sig.slice(); st.rmsg = st.msg.slice(); st.rpub = st.kp.pub; st.note = ''; showSig(); verify(); }
    msgIn.addEventListener('input', En.ui.debounce(sign, 250));
    sign();
    return el;
  }

  En.tabs.keys = { build };
})();
