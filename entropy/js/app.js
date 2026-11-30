/* ENTROPY - app.js : shell. Tab router (hash and keys 1-5), theme toggle, help overlay. Each tab builds itself lazily on first view. */
(function () {
  'use strict';
  const En = window.En, { $, $$, theme } = En.ui;
  const ORDER = ['squeeze', 'bits', 'ciphers', 'keys', 'race'], built = {};
  theme.init();
  let current = null;

  function show(name, push) {
    if (!ORDER.includes(name)) name = 'squeeze';
    const el = document.getElementById('tab-' + name);
    if (!built[name]) {
      built[name] = true;
      try { En.tabs[name].build(el); } catch (e) { el.textContent = 'This panel failed to load: ' + e.message; console.error(e); }
    }
    for (const t of ORDER) { const p = document.getElementById('tab-' + t), b = document.getElementById('t-' + t), on = t === name; p.hidden = !on; b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; b.classList.toggle('on', on); }
    if (current && current !== name && En.tabs[current].hide) En.tabs[current].hide();
    current = name; if (En.tabs[name].show) En.tabs[name].show();
    if (push !== false && location.hash !== '#' + name) { try { history.replaceState(null, '', '#' + name); } catch (e) { location.hash = name; } }
    const active = document.getElementById('t-' + name); if (active && active.scrollIntoView) { try { active.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) { /* old browser */ } }
    window.scrollTo(0, 0);
  }
  $$('#tabs button').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
  $('#tabs').addEventListener('keydown', (e) => { const i = ORDER.indexOf(current); if (e.key === 'ArrowRight') { show(ORDER[(i + 1) % 5]); document.getElementById('t-' + current).focus(); e.preventDefault(); } else if (e.key === 'ArrowLeft') { show(ORDER[(i + 4) % 5]); document.getElementById('t-' + current).focus(); e.preventDefault(); } });
  window.addEventListener('hashchange', () => show(location.hash.slice(1), false));

  const help = $('#help');
  const openHelp = (on) => { help.hidden = !on; if (on) $('#helpClose').focus(); };
  $('#helpBtn').addEventListener('click', () => openHelp(help.hidden)); $('#helpClose').addEventListener('click', () => openHelp(false));
  help.addEventListener('click', (e) => { if (e.target === help) openHelp(false); });
  $('#themeBtn').addEventListener('click', () => theme.toggle());
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target, typing = t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' && !/range|checkbox|radio|button/.test(t.type) || t.tagName === 'SELECT' || t.isContentEditable);
    if (e.key === 'Escape') { openHelp(false); return; }
    if (typing) return;
    if (e.key === '?' || (e.key === '/' && e.shiftKey)) { openHelp(help.hidden); e.preventDefault(); }
    else if (e.key >= '1' && e.key <= '5') show(ORDER[+e.key - 1]);
    else if (e.key === 'd' || e.key === 'D') theme.toggle();
  });
  show((location.hash || '#squeeze').slice(1), false);
  window.__entropy = { show };
})();
