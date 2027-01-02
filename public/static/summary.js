'use strict';
// Right-click on a session in the sidebar: a small menu to see what the session is about, in the
// paragraph the server keeps on it (lib/summaries.js).
(() => {
  const menu = document.createElement('div');
  menu.className = 'desk-menu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  document.body.append(menu);

  let open = null; // { id, dialog, body, last, timer }

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const button = (text, cls, fn) => {
    const b = el('button', cls, text);
    b.type = 'button';
    b.onclick = fn;
    return b;
  };
  const hideMenu = () => { menu.hidden = true; };
  const ask = (action) => { if (open) send({ t: 'summary', id: open.id, action }); };

  tabsEl.addEventListener('contextmenu', (e) => {
    const li = e.target.closest('li.tab');
    if (!li || !state.features?.includes('summaries')) return;
    e.preventDefault();
    const item = button('View summary', 'dm-item', () => { hideMenu(); show(li.dataset.id, li.querySelector('.name')?.textContent || 'Session'); });
    item.setAttribute('role', 'menuitem');
    menu.replaceChildren(item);
    menu.hidden = false;
    // The keyboard's menu key gives no position: beside the row.
    const box = li.getBoundingClientRect();
    const x = e.clientX || box.left + 24;
    const y = e.clientY || box.bottom;
    menu.style.left = `${Math.max(6, Math.min(x, window.innerWidth - menu.offsetWidth - 6))}px`;
    menu.style.top = `${Math.max(6, Math.min(y, window.innerHeight - menu.offsetHeight - 6))}px`;
    item.focus({ preventScroll: true });
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target)) hideMenu(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenu(); });
  window.addEventListener('blur', hideMenu);
  window.addEventListener('resize', hideMenu);

  function show(id, name) {
    open?.dialog.close();
    const dialog = el('dialog', 'tm-dialog sum-dialog');
    const form = el('div', 'tm-form');
    const body = el('div', 'tm-form');
    body.style.padding = '0';
    const head = el('div', 'sum-row');
    head.append(el('h3', '', name), el('span', 'spacer'), button('Close', 'tool-btn', () => dialog.close()));
    form.append(head, body);
    dialog.append(form);
    dialog.addEventListener('close', () => { clearInterval(open?.timer); dialog.remove(); if (open?.dialog === dialog) open = null; });
    // A click outside closes it.
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
    document.body.append(dialog);
    open = { id, dialog, body, last: null, timer: null };
    body.append(el('p', 'sum-text muted', 'Loading…'));
    dialog.showModal();
    ask('get');
  }

  // The text comes from a model that read terminals: shown as text only.
  function render(s) {
    const parts = [];
    const note = (text, cls = '') => parts.push(el('p', `sum-note ${cls}`.trim(), text));
    if (!s.available) {
      note('Summaries need an OpenRouter key: set OPENROUTER_API_KEY in the server’s .env and restart it.');
    } else if (!s.enabled) {
      note('A paragraph on each session, kept up to date for you and for agents that manage them through MCP.');
      note('Each session’s latest text is censored on this computer for personal data and secrets, then sent to a free model of OpenRouter, or to a cheap paid one (charged to the server’s key) while the free ones are at their limit. The censor is not perfect, and the providers of free models may keep what they receive.');
      const row = el('div', 'sum-row');
      row.append(button('Turn on summaries', 'tool-btn primary-btn', () => ask('enable')));
      parts.push(row);
    } else {
      if (s.skipped) note('This session is never sent, so it has no summary.');
      else if (s.text) parts.push(el('p', 'sum-text', s.text));
      else if (s.pending) parts.push(el('p', 'sum-text muted', s.installing ? 'Installing the censor (the first time only)…' : 'Writing the summary…'));
      else parts.push(el('p', 'sum-text muted', 'No summary yet.'));
      if (!s.skipped && s.at) note(`${s.pending ? 'Updating… · ' : ''}Updated ${ago(s.at)}${s.model ? ` · ${s.model}` : ''}`);
      if (s.pausedUntil) note(`Waiting for the free models’ limit: next try at ${new Date(s.pausedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`, 'err');
      else if (s.error && !s.pending) note(s.error, 'err');
      const row = el('div', 'sum-row');
      if (!s.skipped) {
        const again = button('Update now', 'tool-btn', () => ask('refresh'));
        again.disabled = s.pending || !!s.pausedUntil;
        row.append(again);
      }
      const label = el('label', 'sum-check');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = s.skipped;
      box.onchange = () => ask(box.checked ? 'skip' : 'unskip');
      label.append(box, el('span', '', 'Never send this session'));
      row.append(label, el('span', 'spacer'), button('Turn off summaries', 'link-btn', () => ask('disable')));
      parts.push(row);
    }
    open.body.replaceChildren(...parts);
  }

  window.SessionSummary = {
    onMessage(msg) {
      if (!open || msg.id !== open.id) return;
      open.last = msg;
      render(msg);
    },
  };
})();
