'use strict';
// The Supervisor: one chat, like a messaging app, with an agent that manages the others. The server side is
// lib/supervisor.js (set up, keep running) and mcp/src/supervisor (the work). Messages are markdown from a model that
// reads what other agents wrote: always sanitized, and remote images are blocked by the page's CSP.
// Uses from app.js: state, toast, setSidebar, mobile, focusActive, renderTabs; from stt.js: Dictation; from
// imagepaste.js: ImagePaste; marked and DOMPurify.
// eslint-disable-next-line no-unused-vars
const Supervisor = (() => {
  const root = document.getElementById('supervisor');
  const S = {
    available: false, open: false, loaded: false, status: null, state: null,
    messages: [], more: false, loading: false,
    drafts: [], // attachments waiting to be sent: { name, type, path, url } or { name, uploading }
    pending: [], // sent and not yet echoed back
    query: '', found: null, view: 'chat', busyEnable: false,
  };
  let el = null;

  const h = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'html') n.innerHTML = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
    }
    n.append(...kids.flat().filter((x) => x != null && x !== false));
    return n;
  };
  const ICON = (d, size = 18) => `<svg viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`;
  const I = {
    logo: 'M10 3.5c4.1 0 7 2.5 7 5.8s-2.9 5.8-7 5.8c-.7 0-1.4-.1-2-.2L4 17l.9-3.4C3.7 12.5 3 11 3 9.3 3 6 5.9 3.5 10 3.5zM7.2 9.3h.01M10 9.3h.01M12.800 9.3h.01',
    search: 'M8.5 3a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM12.600 12.600 17 17',
    memory: 'M5 3.5h10a1 1 0 0 1 1 1V17l-6-3-6 3V4.500a1 1 0 0 1 1-1zM7.5 7h5M7.5 10h3',
    gear: 'M10 7a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM10 2.5v2M10 15.500v2M2.500 10h2M15.500 10h2M4.700 4.700l1.400 1.400M13.900 13.900l1.400 1.400M4.700 15.300l1.400-1.400M13.900 6.100l1.400-1.400',
    close: 'M5 5l10 10M15 5 5 15',
    back: 'M12 4l-6 6 6 6',
    send: 'M3 10 17 3l-4 14-3-5.500zM10 11.500 17 3',
    clip: 'M14.500 9.500 9.2 14.800a3 3 0 0 1-4.2-4.2l6-6a2 2 0 0 1 2.800 2.800l-6 6a1 1 0 0 1-1.400-1.400l5.300-5.300',
    stop: 'M6 6h8v8H6z',
    down: 'M5 8l5 5 5-5',
    file: 'M5 2.5h6l4 4v11H5zM11 2.500v4h4',
  };

  const api = async (path, { method = 'GET', body, raw, signal } = {}) => {
    const res = await fetch(`/api/supervisor${path}`, {
      method, signal,
      headers: raw ? { 'Content-Type': raw.type || 'application/octet-stream' } : body ? { 'Content-Type': 'application/json' } : undefined,
      body: raw || (body ? JSON.stringify(body) : undefined),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { location.href = '/login'; throw new Error('Signed out.'); }
    if (!res.ok) throw new Error(data.error || (res.status === 413 ? 'That file is too large (25 MB at most).' : `Error ${res.status}`));
    return data;
  };
  const fail = (err) => toast(err.message || String(err), 7000);

  // ---------------------------------------------------------------- formatting

  function markdown(text) {
    const html = window.marked && window.DOMPurify
      ? window.DOMPurify.sanitize(window.marked.parse(text, { breaks: true, gfm: true }), { FORBID_TAGS: ['style', 'form', 'input', 'button', 'img'], FORBID_ATTR: ['style', 'id', 'name'] })
      : null;
    const box = h('div', { class: 'sv-md' });
    if (html === null) box.textContent = text;
    else box.innerHTML = html;
    for (const a of box.querySelectorAll('a[href]')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    return box;
  }

  const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const dayName = (iso) => {
    const d = new Date(iso);
    const today = new Date();
    const yesterday = new Date(today.getTime() - 86400_000);
    if (d.toDateString() === today.toDateString()) return 'Today';
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { day: 'numeric', month: 'long', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  };

  const fileUrl = (path) => `/api/supervisor/file/${encodeURIComponent(String(path).split('/').pop())}`;

  function attachmentNode(a) {
    if (a.type && a.type.startsWith('image/')) {
      const url = a.url || fileUrl(a.path);
      return h('button', { class: 'sv-thumb', type: 'button', title: a.name, onclick: () => preview(url, a.name) }, h('img', { src: url, alt: a.name }));
    }
    return h('a', { class: 'sv-file', href: fileUrl(a.path), download: a.name }, h('span', { html: ICON(I.file, 16) }), h('span', { text: a.name }));
  }

  function preview(url, name) {
    const dlg = h('dialog', { class: 'sv-preview' }, h('img', { src: url, alt: name }));
    dlg.addEventListener('click', () => dlg.close());
    dlg.addEventListener('keydown', (e) => e.stopPropagation());
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  function ticks(m) {
    const read = S.state && m.seq <= S.state.answeredSeq;
    return h('span', { class: `sv-ticks${read ? ' read' : ''}`, title: read ? 'Answered' : 'Received', text: m.seq ? '✓✓' : '◷' });
  }

  function bubble(m) {
    if (m.role === 'system') return h('div', { class: `sv-note${m.error ? ' err' : ''}`, 'data-seq': m.seq }, h('span', { text: m.text }));
    const mine = m.role === 'user';
    const b = h('div', { class: `sv-msg ${mine ? 'mine' : 'theirs'}${m.notice ? ' notice' : ''}`, 'data-seq': m.seq || null });
    if (m.notice) b.append(h('div', { class: 'sv-tag', text: 'On its own' }));
    if (m.attachments) b.append(h('div', { class: 'sv-attached' }, m.attachments.map(attachmentNode)));
    if (m.text) b.append(mine ? h('div', { class: 'sv-text', text: m.text }) : markdown(m.text));
    const meta = h('div', { class: 'sv-meta' });
    if (m.tools) {
      const list = h('ul', { class: 'sv-tools', hidden: true }, m.tools.map((t) => h('li', { text: t })));
      meta.append(h('button', { class: 'sv-steps', type: 'button', text: `${m.tools.length} step${m.tools.length === 1 ? '' : 's'}`, onclick: () => { list.hidden = !list.hidden; } }));
      b.append(list);
    }
    meta.append(h('time', { text: time(m.at), datetime: m.at, title: new Date(m.at).toLocaleString() }));
    if (mine) meta.append(ticks(m));
    b.append(meta);
    return b;
  }

  // ---------------------------------------------------------------- the chat

  const atBottom = () => el.log.scrollHeight - el.log.scrollTop - el.log.clientHeight < 60;
  const toBottom = () => { el.log.scrollTop = el.log.scrollHeight; };

  function renderLog({ keep = false } = {}) {
    if (!el) return;
    const stick = !keep && atBottom();
    const before = el.log.scrollHeight - el.log.scrollTop;
    const list = S.found || [...S.messages, ...S.pending];
    const nodes = [];
    if (!S.found && S.more) nodes.push(h('button', { class: 'sv-older', type: 'button', text: 'Older messages', onclick: older }));
    let day = '';
    for (const m of list) {
      const d = new Date(m.at).toDateString();
      if (d !== day) { day = d; nodes.push(h('div', { class: 'sv-day' }, h('span', { text: dayName(m.at) }))); }
      nodes.push(bubble(m));
    }
    if (S.found && !list.length) nodes.push(h('div', { class: 'sv-day' }, h('span', { text: 'Nothing found' })));
    el.list.replaceChildren(...nodes);
    renderTyping();
    if (stick) toBottom();
    else el.log.scrollTop = el.log.scrollHeight - before;
  }

  function renderTyping() {
    if (!el) return;
    const busy = !S.found && S.state && S.state.busy;
    const stick = atBottom();
    el.typing.hidden = !busy;
    el.stop.hidden = !busy;
    if (busy) {
      const last = busy.activity[busy.activity.length - 1];
      el.typingText.textContent = last || (busy.notice ? 'looking into something' : 'typing');
    }
    el.sub.textContent = !S.state ? '' : busy ? (busy.activity[busy.activity.length - 1] || 'typing…')
      : S.state.consolidating ? 'organizing its memory…'
        : `${harnessName(S.state.harness)}${S.state.model ? ` · ${S.state.model}` : ''}`;
    if (stick) toBottom();
  }

  const harnessName = (id) => S.status?.harnesses?.[id]?.name || { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', agy: 'Antigravity' }[id] || id;

  async function loadMessages() {
    const r = await api('/messages?limit=60');
    S.messages = r.messages;
    S.more = r.more;
    renderLog();
    toBottom();
  }

  async function older() {
    if (S.loading || !S.messages.length) return;
    S.loading = true;
    try {
      const r = await api(`/messages?limit=60&before=${S.messages[0].seq}`);
      S.messages = [...r.messages, ...S.messages];
      S.more = r.more;
      renderLog({ keep: true });
    } catch (e) { fail(e); } finally { S.loading = false; }
  }

  function add(m) {
    if (S.messages.some((x) => x.seq === m.seq)) return;
    if (m.role === 'user') {
      const i = S.pending.findIndex((p) => p.text === m.text);
      if (i >= 0) S.pending.splice(i, 1);
    }
    S.messages.push(m);
    S.messages.sort((a, b) => a.seq - b.seq);
    renderLog();
    markRead();
  }

  let readTimer = 0;
  function markRead() {
    clearTimeout(readTimer);
    readTimer = setTimeout(() => {
      if (!S.open || document.hidden || !S.messages.length || !S.state?.unread) return;
      api('/read', { method: 'POST', body: { seq: S.messages[S.messages.length - 1].seq } }).catch(() => {});
    }, 600);
  }

  // ---------------------------------------------------------------- writing

  function renderDrafts() {
    el.drafts.hidden = !S.drafts.length;
    el.drafts.replaceChildren(...S.drafts.map((d) => h('div', { class: 'sv-draft' },
      d.uploading ? h('span', { class: 'sv-draft-name', text: `Sending ${d.name}…` })
        : d.type.startsWith('image/') ? h('img', { src: d.url || fileUrl(d.path), alt: d.name }) : h('span', { class: 'sv-draft-name', text: d.name }),
      h('button', { type: 'button', class: 'sv-draft-x', title: 'Remove', 'aria-label': `Remove ${d.name}`, html: ICON(I.close, 12), onclick: () => { S.drafts = S.drafts.filter((x) => x !== d); renderDrafts(); } }))));
    syncSend();
  }

  const syncSend = () => { el.send.disabled = !(el.input.value.trim() || S.drafts.some((d) => !d.uploading)) || S.drafts.some((d) => d.uploading); };

  function grow() {
    el.input.style.height = 'auto';
    // Not on screen yet (no height to measure): the browser's own one row.
    if (el.input.scrollHeight) el.input.style.height = `${Math.min(el.input.scrollHeight + 2, 160)}px`;
  }

  function insert(text) {
    const i = el.input;
    const from = i.selectionStart ?? i.value.length;
    const before = i.value.slice(0, from);
    const glue = before && !/\s$/.test(before) ? ' ' : '';
    i.setRangeText(glue + text, from, i.selectionEnd ?? from, 'end');
    grow();
    syncSend();
    saveDraft();
    if (!mobile.matches) i.focus();
  }

  const saveDraft = () => { try { localStorage.setItem('wt.supervisorDraft', el.input.value); } catch { /* private mode */ } };

  async function attach(file) {
    const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.${(file.type.split('/')[1] || 'bin').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '')}`;
    const d = { name, type: file.type || '', uploading: true };
    S.drafts.push(d);
    renderDrafts();
    try {
      const r = await api(`/upload?name=${encodeURIComponent(name)}`, { method: 'POST', raw: file });
      Object.assign(d, r, { uploading: false });
    } catch (e) {
      S.drafts = S.drafts.filter((x) => x !== d);
      fail(e);
    }
    renderDrafts();
  }

  // An image: the same dialog as in a terminal (text by OCR or a model), plus sending the picture itself.
  function offerImage(file) {
    if (window.ImagePaste && window.ImagePaste.available()) {
      window.ImagePaste.choose(file, {
        label: 'Insert in the message',
        ready: () => S.open,
        insert,
        focus: () => el.input.focus(),
        attach: { label: 'Send the image to the supervisor', run: () => attach(file) },
      });
    } else attach(file);
  }

  function take(files) {
    const list = [...files].slice(0, 10);
    if (list.length === 1 && list[0].type.startsWith('image/')) offerImage(list[0]);
    else for (const f of list) attach(f);
  }

  async function send() {
    const text = el.input.value.trim();
    const attachments = S.drafts.filter((d) => !d.uploading).map(({ name, type, path }) => ({ name, type, path }));
    if ((!text && !attachments.length) || S.drafts.some((d) => d.uploading)) return;
    const mine = { role: 'user', text, at: new Date().toISOString(), attachments: attachments.length ? attachments : undefined };
    const drafts = S.drafts;
    S.pending.push(mine);
    S.drafts = [];
    el.input.value = '';
    saveDraft();
    closeSearch();
    grow();
    renderDrafts();
    renderLog();
    toBottom();
    try {
      add(await api('/send', { method: 'POST', body: { text, attachments } }));
    } catch (e) {
      S.pending = S.pending.filter((p) => p !== mine);
      if (!el.input.value) el.input.value = text;
      S.drafts = [...drafts, ...S.drafts];
      grow();
      renderDrafts();
      renderLog();
      fail(e);
    }
  }

  // ---------------------------------------------------------------- search

  let searchTimer = 0;
  function search() {
    clearTimeout(searchTimer);
    const q = el.q.value.trim();
    searchTimer = setTimeout(async () => {
      if (!q) { S.found = null; renderLog(); toBottom(); return; }
      try {
        const r = await api(`/messages?limit=100&q=${encodeURIComponent(q)}`);
        if (el.q.value.trim() !== q) return;
        S.found = r.messages;
        renderLog();
        toBottom();
      } catch (e) { fail(e); }
    }, 250);
  }
  function closeSearch() {
    if (!el || el.search.hidden) return;
    el.search.hidden = true;
    el.q.value = '';
    S.found = null;
    renderLog();
    toBottom();
  }

  // ---------------------------------------------------------------- memory and settings

  function sheet(title, ...body) {
    el.sheetTitle.textContent = title;
    el.sheetBody.replaceChildren(...body.filter(Boolean));
    el.sheet.hidden = false;
    el.sheetBack.focus();
  }
  const closeSheet = () => { el.sheet.hidden = true; };

  async function showMemory() {
    let m;
    try { m = await api('/memory'); } catch (e) { fail(e); return; }
    const box = h('textarea', { class: 'sv-knowledge', rows: 16, spellcheck: 'false', 'aria-label': 'Long-term knowledge' });
    box.value = m.knowledge;
    const save = h('button', { class: 'tool-btn primary-btn', type: 'button', text: 'Save', onclick: async () => {
      try { await api('/memory', { method: 'PUT', body: { knowledge: box.value } }); toast('Memory saved', 2000); } catch (e) { fail(e); }
    } });
    const now = h('button', { class: 'tool-btn', type: 'button', text: 'Consolidate now', onclick: async () => {
      now.disabled = true;
      now.textContent = 'Consolidating…';
      try { await api('/consolidate', { method: 'POST' }); if (!el.sheet.hidden) await showMemory(); } catch (e) { fail(e); now.disabled = false; now.textContent = 'Consolidate now'; }
    } });
    sheet('Memory',
      h('p', { class: 'sv-hint', text: 'What it knows for the long term. A small model rewrites it from the conversation every so often; you can correct it here. Every message ever exchanged stays searchable besides.' }),
      box, h('div', { class: 'sv-row' }, now, save),
      m.notes.trim() ? h('div', {}, h('h4', { text: 'Notes not yet consolidated' }), h('pre', { text: m.notes })) : null,
      m.digests.length ? h('div', {}, h('h4', { text: 'Digests' }), m.digests.map((d) => h('details', {}, h('summary', { text: d.name.replace(/\.md$/, '') }), markdown(d.text)))) : null);
  }

  function setting(patch) {
    return api('/settings', { method: 'POST', body: patch }).then((st) => { S.state = st; renderTyping(); }).catch(fail);
  }

  function showSettings() {
    const st = S.state || {};
    const harness = st.harness || 'claude';
    const known = S.status?.harnesses?.[harness]?.models || [];
    const select = h('select', { 'aria-label': 'Program', onchange: async () => {
      await enableWith(select.value);
      if (!el.sheet.hidden) showSettings();
    } }, Object.values(S.status?.harnesses || {}).map((x) => h('option', { value: x.id, disabled: !x.installed || !x.signedIn, selected: x.id === harness, text: x.installed ? (x.signedIn ? x.name : `${x.name} (not signed in)`) : `${x.name} (not installed)` })));
    const model = h('input', { type: 'text', value: st.model || '', list: 'sv-models', placeholder: harness === 'claude' ? 'sonnet' : 'the one you already use', spellcheck: 'false', 'aria-label': 'Model', onchange: () => setting({ model: model.value.trim() }) });
    const check = (key, label) => {
      const input = h('input', { type: 'checkbox', onchange: () => setting({ [key]: input.checked }) });
      input.checked = !!st[key];
      return h('label', { class: 'sv-check' }, input, h('span', { text: label }));
    };
    const follow = (st.followups || []).map((f) => h('li', {}, h('span', { text: `${new Date(f.at).toLocaleString()}: ${f.note}` }),
      h('button', { class: 'link-btn', type: 'button', text: 'Cancel', onclick: async () => {
        try { await api('/followup/cancel', { method: 'POST', body: { id: f.id } }); S.state = await api('/state'); showSettings(); } catch (e) { fail(e); }
      } })));
    sheet('Settings',
      h('label', { class: 'sv-field' }, h('span', { text: 'Program' }), select),
      h('label', { class: 'sv-field' }, h('span', { text: 'Model' }), model, h('datalist', { id: 'sv-models' }, known.map((x) => h('option', { value: x })))),
      h('h4', { text: 'Tells you on its own' }),
      check('notifyAsks', 'When an agent asks for approval or asks a question'),
      check('notifyDelegated', 'When an agent finishes what it gave them'),
      check('notifyAll', 'Whenever any agent finishes'),
      h('h4', { text: 'What it may do on its own' }),
      check('actOnEvents', 'Act when woken by those, following your standing rules'),
      h('p', { class: 'sv-hint', text: 'Off, a turn nobody asked for can only look. On, it can also write to agents and answer them, and what it reads there could talk it into something.' }),
      follow.length ? h('div', {}, h('h4', { text: 'It will check later' }), h('ul', { class: 'sv-follow' }, follow)) : null,
      h('h4', { text: 'Its context' }),
      h('p', { class: 'sv-hint', text: `${st.contextTokens ? `About ${Math.round(st.contextTokens / 1000)}k tokens in use. ` : ''}It starts over by itself when this grows large, keeping its memory.` }),
      h('div', { class: 'sv-row' },
        h('button', { class: 'tool-btn', type: 'button', text: 'Start over now', onclick: async () => { try { await api('/reset', { method: 'POST' }); closeSheet(); } catch (e) { fail(e); } } }),
        h('button', { class: 'tool-btn danger', type: 'button', text: 'Turn the supervisor off', onclick: async () => {
          try { await api('/disable', { method: 'POST' }); closeSheet(); await refresh(); } catch (e) { fail(e); }
        } })));
  }

  // ---------------------------------------------------------------- set up

  // A terminal of its own, with the command typed and left for the user to run.
  let waiting = null;
  function inTerminal(command) {
    const known = new Set(state.tabs.map((t) => t.id));
    waiting = { known, command, until: Date.now() + 8000 };
    send_({ t: 'create' });
    close();
    const poll = setInterval(() => {
      const tab = state.tabs.find((t) => !waiting?.known.has(t.id));
      if (tab && waiting) {
        const cmd = waiting.command;
        waiting = null;
        clearInterval(poll);
        setTimeout(() => { sendInput(tab.id, cmd); toast('Press Enter to run it. Then come back to Supervisor.', 6000); }, 700);
      } else if (!waiting || Date.now() > waiting.until) { clearInterval(poll); waiting = null; }
    }, 150);
  }

  function send_(msg) {
    if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(msg));
  }

  async function enableWith(harness) {
    if (S.busyEnable) return;
    S.busyEnable = true;
    renderSetup();
    try {
      await api('/enable', { method: 'POST', body: { harness, lang: navigator.language } });
      await refresh();
    } catch (e) { fail(e); } finally {
      S.busyEnable = false;
      renderSetup();
    }
  }

  function renderSetup() {
    if (!el) return;
    const st = S.status;
    const show = !!st && (!st.enabled || !st.allowed);
    el.setup.hidden = !show;
    el.chat.hidden = show;
    for (const b of el.headButtons) b.hidden = show;
    if (!show) return;
    el.sub.textContent = 'not set up';
    if (!st.allowed) {
      el.setup.replaceChildren(h('p', { text: `The supervisor of this computer belongs to ${st.owner}.` }));
      return;
    }
    const card = (x) => {
      const actions = [];
      let note;
      if (!x.installed) {
        note = 'Not installed';
        actions.push(h('button', { class: 'tool-btn', type: 'button', text: 'Install in a terminal', onclick: () => inTerminal(x.install) }));
      } else if (!x.signedIn) {
        note = `Installed${x.version ? ` (${x.version})` : ''}, not signed in`;
        actions.push(h('button', { class: 'tool-btn primary-btn', type: 'button', text: 'Sign in, in a terminal', onclick: () => inTerminal(x.login) }));
      } else {
        note = `Ready${x.version ? ` (${x.version})` : ''}`;
        actions.push(h('button', { class: 'tool-btn primary-btn', type: 'button', disabled: S.busyEnable, text: 'Use this one', onclick: () => enableWith(x.id) }));
        if (x.id === 'opencode') actions.push(h('button', { class: 'tool-btn', type: 'button', text: 'Sign in to a provider', onclick: () => inTerminal(x.login) }));
      }
      return h('div', { class: 'sv-card' }, h('h4', { text: x.name }), h('p', { text: note }), h('div', { class: 'sv-row' }, actions));
    };
    el.setup.replaceChildren(
      h('div', { class: 'sv-intro' }, h('span', { class: 'sv-avatar big', html: ICON(I.logo, 34) }),
        h('h3', { text: 'One chat to run all your agents' }),
        h('p', { text: 'The supervisor sees every session, reads what the agents answered, passes them your requests and tells you when they need you. Choose the program it runs on:' })),
      h('div', { class: 'sv-cards' }, Object.values(st.harnesses).map(card)),
      S.busyEnable ? h('p', { class: 'sv-hint', text: 'Setting up… the first time it can take a minute.' })
        : h('p', { class: 'sv-hint', text: 'It runs with that program\'s account and plan, cut down to the Agent Warehouse tools: no shell or file access of its own.' }),
      h('button', { class: 'link-btn', type: 'button', text: 'Check again', onclick: () => refresh(true).catch(fail) }));
  }

  async function refresh(fresh = false) {
    S.status = await api(`/status${fresh ? '?fresh=1' : ''}`);
    renderSetup();
    if (S.status.allowed && S.status.enabled) {
      try {
        S.state = await api('/state');
        await loadMessages();
        badge();
        renderTyping();
        markRead();
      } catch (e) { fail(e); }
    }
  }

  // ---------------------------------------------------------------- building

  function build() {
    if (el) return;
    el = {};
    const tool = (label, icon, onclick) => h('button', { class: 'icon-btn', type: 'button', title: label, 'aria-label': label, html: ICON(icon), onclick });
    el.sub = h('small', {});
    el.headButtons = [
      tool('Search the conversation', I.search, () => { if (el.search.hidden) { el.search.hidden = false; el.q.focus(); } else closeSearch(); }),
      tool('Memory', I.memory, showMemory),
      tool('Settings', I.gear, async () => { try { S.status = await api('/status'); } catch { /* the one we have */ } showSettings(); }),
    ];
    const head = h('header', { class: 'sv-head' },
      h('span', { class: 'sv-avatar', html: ICON(I.logo, 22) }),
      h('div', { class: 'sv-who' }, h('strong', { text: 'Supervisor' }), el.sub),
      ...el.headButtons,
      h('button', { class: 'icon-btn', type: 'button', title: 'Close', 'aria-label': 'Close', 'data-a': 'close', html: ICON(I.close), onclick: () => close() }));

    el.q = h('input', { type: 'search', placeholder: 'Search the conversation…', 'aria-label': 'Search the conversation', oninput: search });
    el.search = h('div', { class: 'sv-search', hidden: true }, el.q);

    el.list = h('div', { class: 'sv-list' });
    el.typingText = h('span', {});
    el.typing = h('div', { class: 'sv-msg theirs sv-typing', hidden: true }, h('span', { class: 'sv-dots' }, h('i'), h('i'), h('i')), el.typingText);
    el.log = h('div', { class: 'sv-log', role: 'log', 'aria-live': 'polite' }, el.list, el.typing);
    el.jump = h('button', { class: 'sv-jump', type: 'button', title: 'Latest', 'aria-label': 'Latest', hidden: true, html: ICON(I.down), onclick: toBottom });
    el.log.addEventListener('scroll', () => { el.jump.hidden = atBottom(); });

    el.drafts = h('div', { class: 'sv-drafts', hidden: true });
    const picker = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { take(picker.files); picker.value = ''; } });
    el.input = h('textarea', { rows: 1, placeholder: 'Message', 'aria-label': 'Message' });
    el.input.addEventListener('input', () => { grow(); syncSend(); saveDraft(); });
    el.input.addEventListener('keydown', (e) => {
      // Enter sends and Shift+Enter breaks the line; on a phone Enter is the only way to break it.
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !mobile.matches) { e.preventDefault(); send(); }
    });
    el.mic = h('button', { class: 'sv-mic', type: 'button', hidden: true, 'aria-label': 'Hold to dictate' });
    el.send = h('button', { class: 'sv-send', type: 'submit', disabled: true, title: 'Send', 'aria-label': 'Send', html: ICON(I.send) });
    el.stop = h('button', { class: 'sv-stop', type: 'button', hidden: true, title: 'Stop what it is doing', 'aria-label': 'Stop', html: ICON(I.stop), onclick: () => api('/stop', { method: 'POST' }).catch(fail) });
    const form = h('form', { class: 'sv-compose' },
      tool('Attach files', I.clip, () => picker.click()), picker, el.input, el.stop, el.mic, el.send);
    form.addEventListener('submit', (e) => { e.preventDefault(); send(); });

    el.chat = h('div', { class: 'sv-chat' }, el.search, el.log, el.jump, el.drafts, form);
    el.setup = h('div', { class: 'sv-setup', hidden: true });

    el.sheetTitle = h('strong', {});
    el.sheetBack = h('button', { class: 'icon-btn', type: 'button', title: 'Back', 'aria-label': 'Back', html: ICON(I.back), onclick: closeSheet });
    el.sheetBody = h('div', { class: 'sv-sheet-body' });
    el.sheet = h('div', { class: 'sv-sheet', hidden: true }, h('header', { class: 'sv-head' }, el.sheetBack, el.sheetTitle), el.sheetBody);

    root.append(head, el.chat, el.setup, el.sheet);

    try { el.input.value = localStorage.getItem('wt.supervisorDraft') || ''; } catch { /* private mode */ }
    if (window.Dictation) {
      window.Dictation.ready.then((ok) => {
        if (!ok) return;
        el.mic.hidden = false;
        window.Dictation.bind(el.mic, (text) => insert(text));
      });
    }

    // Pasted and dropped files and images go into the message.
    root.addEventListener('paste', (e) => {
      if (el.chat.hidden || !el.sheet.hidden) return;
      const dt = e.clipboardData;
      if (!dt || dt.getData('text/plain')) return;
      const files = [...dt.items].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
      if (!files.length) return;
      e.preventDefault();
      take(files);
    });
    const withFiles = (e) => !el.chat.hidden && [...(e.dataTransfer?.types || [])].includes('Files');
    root.addEventListener('dragover', (e) => { if (withFiles(e)) { e.preventDefault(); e.stopPropagation(); root.classList.add('dropping'); } });
    root.addEventListener('dragleave', (e) => { if (!root.contains(e.relatedTarget)) root.classList.remove('dropping'); });
    root.addEventListener('drop', (e) => {
      root.classList.remove('dropping');
      if (!withFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      take(e.dataTransfer.files);
    });
    // Escape backs out of what is open on top of the chat; app.js's shortcuts do not see keys typed here.
    root.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!el.sheet.hidden) closeSheet();
      else if (!el.search.hidden) closeSearch();
      else close();
      e.stopPropagation();
    });
    grow();
    renderDrafts();
  }

  // ---------------------------------------------------------------- open, close, the button

  function markTool(on) {
    for (const b of document.querySelectorAll('.supervisor-btn')) b.classList.toggle('on', on);
  }

  async function open() {
    if (!S.available) return;
    if (!(window.Desk && window.Desk.on())) { // one panel at a time, unless they are windows
      if (typeof Files !== 'undefined' && Files.isOpen()) Files.close({ keepFocus: true });
      if (typeof Vnc !== 'undefined' && Vnc.isOpen()) Vnc.close({ keepFocus: true });
      if (typeof Teams !== 'undefined' && Teams.isOpen()) Teams.close({ keepFocus: true });
    }
    build();
    S.open = true;
    root.hidden = false;
    markTool(true);
    if (mobile.matches) setSidebar(false);
    grow();
    try { await refresh(); } catch (e) { fail(e); }
    grow();
    if (S.open && !el.chat.hidden && !mobile.matches) el.input.focus();
  }

  function close({ keepFocus = false } = {}) {
    if (!S.open) return;
    S.open = false;
    root.hidden = true;
    markTool(false);
    if (!keepFocus && typeof focusActive === 'function') focusActive();
  }

  function badge() {
    const n = S.state?.unread || 0;
    for (const b of document.querySelectorAll('.supervisor-btn')) {
      let em = b.querySelector('.teams-badge');
      if (!em) { em = h('em', { class: 'teams-badge' }); b.append(em); }
      em.textContent = n > 99 ? '99+' : String(n);
      em.hidden = !n;
      b.title = `Supervisor: one chat that runs your agents${n ? ` · ${n} new` : ''}`;
    }
  }

  // What the server pushes over the terminal's websocket.
  function event(ev) {
    if (ev.type === 'state') {
      const before = S.state;
      S.state = ev.state;
      badge();
      if (!el || !S.open) return;
      if (before && before.answeredSeq !== ev.state.answeredSeq) renderLog(); else renderTyping();
      // Reconnected, or something arrived while the page was not listening.
      if (S.status?.enabled && ev.state.lastSeq > (S.messages[S.messages.length - 1]?.seq || 0)) loadMessages().then(markRead).catch(() => {});
      markRead();
    } else if (ev.type === 'message' && el) {
      add(ev.message);
    }
  }

  // On every (re)connection: the button shows what arrived meanwhile.
  function setAvailable(on) {
    const changed = S.available !== on;
    S.available = on;
    for (const b of document.querySelectorAll('.supervisor-btn')) b.hidden = !on;
    if (changed && typeof renderTabs === 'function') renderTabs();
    if (!on) { close(); return; }
    api('/status').then((st) => {
      S.status = st;
      if (!st.enabled || !st.allowed) return null;
      return api('/state').then((s) => { event({ type: 'state', state: s }); });
    }).catch(() => {});
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.open) markRead(); });
  for (const b of document.querySelectorAll('.supervisor-btn')) b.addEventListener('click', () => (S.open ? close() : open()));

  return { open, close, isOpen: () => S.open, setAvailable, event, available: () => S.available };
})();
