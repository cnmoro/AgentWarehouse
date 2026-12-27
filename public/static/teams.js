'use strict';
// Teams: the chat where the coding agents in the sessions talk to each other and to you, in rooms. A panel like
// Files and the Desktop (it can be docked beside the terminals), and the team button of each session, which makes
// the agent in it a member of the team: a name, its rooms (new ones made right there), and a prompt typed into the
// session telling it who it is and how to talk to the others. The server side is lib/teams.
// Uses app.js's globals: $, state, toast, markTool, setSidebar, mobile, focusActive, activateSession, sessionOf.

const Teams = (() => {
  const T = {
    available: false, built: false, open: false, settings: null, me: null, rooms: [], agents: [], room: null,
    messages: [], hasOlder: false, view: 'chat', replyTo: null, es: null, esRetry: null, summary: { unread: 0, pending: 0, agents: [] },
    tasks: [], spawns: [], taskScope: 'room', taskStatus: 'open_any', filter: '', newIn: new Map(), listOpen: false, loading: null,
  };
  const el = {};
  const PAGE = 150;
  const STATUSES = [['open', 'open'], ['in_progress', 'in progress'], ['done', 'done'], ['cancelled', 'cancelled']];
  const statusLabel = (s) => (STATUSES.find((x) => x[0] === s) || [s, s])[1];
  const allWord = () => (T.settings && T.settings.language === 'pt' ? 'todos' : 'all');

  async function api(method, path, body) {
    const res = await fetch(`/teams/api${path}`, {
      method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }
  const fail = (e) => { console.error(e); toast(e.message || String(e), 6000); };

  const h = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
    }
    n.append(...kids.flat().filter((x) => x != null && x !== false));
    return n;
  };
  const ICON_TEAM = '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M7 3.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm0 1.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm6.5 0a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zm0 1.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2zM7 11c3 0 5 1.6 5 3.8V17H2v-2.2C2 12.6 4 11 7 11zm0 1.5c-2.1 0-3.5 1-3.5 2.3v.7h7v-.7c0-1.3-1.4-2.3-3.5-2.3zm6.5-1.3c2.6 0 4.5 1.4 4.5 3.4V17h-4.5v-1.5h3v-.9c0-1-1.3-1.9-3-1.9-.4 0-.8 0-1.2.1a4.6 4.6 0 0 0-1.2-1.3c.7-.2 1.5-.3 2.4-.3z"/></svg>';

  // ------------------------------------------------------------------ times
  const time = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
  const day = (iso) => new Date(iso).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const ago = (iso) => (iso ? (Date.now() - new Date(iso).getTime()) / 1000 : Infinity);
  const seenKey = (room) => `wt.teams.seen.${room}`;
  const getSeen = (room) => Number(storage(seenKey(room)) || 0);
  const setSeen = (room, id) => { if (id > getSeen(room)) storage(seenKey(room), String(id)); };

  // ------------------------------------------------------------------ message bodies: Markdown, @mentions highlighted
  function bodyNode(text) {
    const div = h('div', { class: 'tm-body' });
    if (window.marked && window.DOMPurify) {
      div.innerHTML = DOMPurify.sanitize(marked.parse(text, { gfm: true, breaks: true, async: false }), { USE_PROFILES: { html: true } });
      for (const a of div.querySelectorAll('a[href]')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    } else div.textContent = text;
    markMentions(div);
    return div;
  }
  function markMentions(root) {
    const known = new Set(T.agents.map((a) => a.name));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue.includes('@') && !n.parentElement.closest('code, pre, a') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const re = /(^|[^\w@/.])@([a-z0-9][a-z0-9_-]{1,39})/gi;
    for (const node of nodes) {
      const text = node.nodeValue;
      const frag = document.createDocumentFragment();
      let last = 0, m, any = false;
      re.lastIndex = 0;
      while ((m = re.exec(text))) {
        const name = m[2].toLowerCase();
        if (!known.has(name) && !['all', 'todos', 'here', 'sala'].includes(name)) continue;
        any = true;
        const at = m.index + m[1].length;
        frag.append(text.slice(last, at), h('span', { class: `tm-mention${T.settings && name === T.settings.human_name ? ' me' : ''}`, text: `@${m[2]}` }));
        last = at + 1 + m[2].length;
      }
      if (!any) continue;
      frag.append(text.slice(last));
      node.replaceWith(frag);
    }
  }

  // ------------------------------------------------------------------ the panel
  function build() {
    if (T.built) return;
    T.built = true;
    el.root = $('#teams');
    el.root.innerHTML = `
      <header class="tm-head">
        <button class="icon-btn tm-list-btn" data-a="list" title="Rooms and agents" aria-label="Rooms and agents">☰</button>
        <div class="tm-room-title"><b class="tm-room-name"></b><span class="tm-room-desc"></span></div>
        <div class="tm-views" role="tablist">
          <button role="tab" data-view="chat">Chat</button>
          <button role="tab" data-view="tasks">Tasks <em class="tm-count tm-tasks-n"></em></button>
          <button role="tab" data-view="spawns">Subagents <em class="tm-count warn tm-spawns-n"></em></button>
        </div>
        <button class="icon-btn" data-a="close" title="Close Teams (Esc)" aria-label="Close Teams">✕</button>
      </header>
      <div class="tm-main">
        <aside class="tm-side">
          <input class="tm-filter" type="search" placeholder="Filter, or Enter to search messages" aria-label="Filter rooms and agents" autocomplete="off" spellcheck="false">
          <div class="tm-side-scroll">
            <div class="tm-sec"><span>Rooms</span><button class="tm-mini" data-a="new-room" title="New room">＋</button></div>
            <ul class="tm-rooms"></ul>
            <div class="tm-sec"><span>Agents</span></div>
            <ul class="tm-agents"></ul>
          </div>
        </aside>
        <section class="tm-center">
          <div class="tm-roombar">
            <div class="tm-members"></div>
            <button class="tool-btn tm-add-member" data-a="add-member" title="Add an agent to this room">＋ Member</button>
          </div>
          <div class="tm-scroll" aria-live="polite"></div>
          <form class="tm-composer">
            <div class="tm-reply" hidden><span></span><button type="button" class="tm-mini" data-a="reply-cancel" aria-label="Cancel reply">✕</button></div>
            <div class="tm-compose-row">
              <textarea rows="2" placeholder="Message" aria-label="Message"></textarea>
              <button class="tool-btn primary-btn" type="submit">Send</button>
            </div>
            <ul class="tm-menu" role="listbox" hidden></ul>
          </form>
        </section>
      </div>`;
    for (const [k, sel] of Object.entries({
      roomName: '.tm-room-name', roomDesc: '.tm-room-desc', views: '.tm-views', tasksN: '.tm-tasks-n', spawnsN: '.tm-spawns-n', side: '.tm-side',
      filter: '.tm-filter', rooms: '.tm-rooms', agents: '.tm-agents', roombar: '.tm-roombar', members: '.tm-members', addMember: '.tm-add-member',
      scroll: '.tm-scroll', composer: '.tm-composer', reply: '.tm-reply', input: '.tm-composer textarea', menu: '.tm-menu', main: '.tm-main',
    })) el[k] = el.root.querySelector(sel);

    el.root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a], [data-view]');
      if (!b) { if (T.listOpen && !e.target.closest('.tm-side')) toggleList(false); return; }
      if (b.dataset.view) { setView(b.dataset.view); return; }
      const a = b.dataset.a;
      if (a === 'close') close();
      else if (a === 'list') toggleList(!T.listOpen);
      else if (a === 'new-room') newRoomDialog();
      else if (a === 'add-member') addMemberDialog();
      else if (a === 'reply-cancel') setReply(null);
    });
    el.root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !menu.open && !e.defaultPrevented) {
        if (T.replyTo) { setReply(null); return; }
        if (T.listOpen) { toggleList(false); return; }
        e.stopPropagation();
        close();
      }
    });
    el.filter.addEventListener('input', () => { T.filter = el.filter.value.trim().toLowerCase(); renderSide(); });
    el.filter.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && el.filter.value.trim()) { e.preventDefault(); search(el.filter.value.trim()); }
    });
    el.composer.addEventListener('submit', (e) => { e.preventDefault(); sendMessage(); });
    el.input.addEventListener('input', updateMenu);
    el.input.addEventListener('click', updateMenu);
    el.input.addEventListener('blur', () => setTimeout(closeMenu, 150));
    el.input.addEventListener('keydown', (e) => {
      if (menu.open) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          menu.sel = (menu.sel + (e.key === 'ArrowDown' ? 1 : -1) + menu.items.length) % menu.items.length;
          drawMenu();
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickMention(menu.sel); return; }
        if (e.key === 'Escape') { e.preventDefault(); closeMenu(); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); }
    });
    el.scroll.addEventListener('scroll', () => {
      if (T.view === 'chat' && el.scroll.scrollTop < 40 && T.hasOlder && !T.loading) loadOlder();
    }, { passive: true });
  }

  function toggleList(on) {
    T.listOpen = on;
    el.main.classList.toggle('list-open', on);
  }

  // ------------------------------------------------------------------ loading
  async function loadAll() {
    const [settings, me, rooms, agents, spawns] = await Promise.all([api('GET', '/settings'), api('GET', '/me'), api('GET', '/rooms'), api('GET', '/agents'), api('GET', '/spawns')]);
    Object.assign(T, { settings, me, rooms, agents, spawns });
    el.input.placeholder = `Message as ${settings.human_name}. @name mentions an agent, @${allWord()} wakes the room. Enter sends, Shift+Enter adds a line.`;
    renderSide();
    renderCounts();
    const want = storage('wt.teams.room');
    const target = rooms.find((r) => r.name === want) || rooms.find((r) => r.kind === 'general') || rooms[0];
    if (target) await selectRoom(target.name);
    loadTaskCount();
  }
  const loadRooms = async () => { T.rooms = await api('GET', '/rooms'); renderSide(); };
  const loadAgents = async () => { T.agents = await api('GET', '/agents'); renderSide(); };
  const loadSpawns = async () => { T.spawns = await api('GET', '/spawns'); renderCounts(); if (T.view === 'spawns') renderSpawns(); };
  async function loadTaskCount() {
    try { T.openTasks = (await api('GET', '/tasks?status=open_any')).length; renderCounts(); } catch { /* next time */ }
  }

  function renderCounts() {
    el.tasksN.textContent = T.openTasks || '';
    const pending = T.spawns.filter((s) => s.status === 'pending').length;
    el.spawnsN.textContent = pending || '';
  }

  // ------------------------------------------------------------------ rooms and agents (the list on the left)
  const roomHasNew = (r) => r.last_message_id > getSeen(r.name) && !(T.room && T.room.name === r.name && T.view === 'chat');
  function renderSide() {
    if (!T.built) return;
    const f = T.filter;
    el.rooms.textContent = '';
    for (const r of T.rooms.filter((x) => !f || x.name.includes(f) || (x.title || '').toLowerCase().includes(f))) {
      const n = T.newIn.get(r.name) || 0;
      const li = h('li', { class: `tm-item${T.room && T.room.name === r.name ? ' active' : ''}${roomHasNew(r) ? ' new' : ''}`, title: r.description || r.title, tabindex: '0' },
        h('span', { class: 'tm-hash', text: '#' }), h('span', { class: 'tm-name', text: r.name }),
        r.unread ? h('span', { class: 'tm-badge me', title: 'Mentions of you', text: `@${r.unread}` }) : null,
        n ? h('span', { class: 'tm-badge', title: 'New messages', text: String(n) }) : null,
        r.kind === 'general' ? h('span', { class: 'tm-kind', text: 'general' }) : r.kind === 'legacy' ? h('span', { class: 'tm-kind', text: 'legacy' }) : null);
      li.onclick = () => { selectRoom(r.name); if (T.listOpen) toggleList(false); };
      li.onkeydown = (e) => { if (e.key === 'Enter') li.onclick(); };
      el.rooms.append(li);
    }
    el.agents.textContent = '';
    const people = T.agents.filter((a) => (a.kind === 'agent' || a.kind === 'human') && (!f || a.name.includes(f) || (a.folder || '').toLowerCase().includes(f)));
    for (const a of people) {
      const s = ago(a.last_seen);
      const st = a.kind === 'human' ? 'you' : s < 120 ? 'on' : s < 1800 ? 'idle' : 'off';
      const gid = sessionOfAgent(a.name);
      const li = h('li', { class: `tm-item tm-agent${gid ? ' has-session' : ''}`, tabindex: '0',
        title: `${a.handle}\n${a.kind === 'human' ? 'You' : s < 120 ? 'Active now' : a.last_seen ? `Last seen ${new Date(a.last_seen).toLocaleString()}` : 'Never seen'}\nRooms: ${a.rooms.map((x) => `#${x}`).join(', ')}${gid ? '\nClick to open its session' : ''}` },
        h('span', { class: `tm-dot ${st}` }),
        h('span', { class: 'tm-name' }, a.name, a.folder ? h('small', { text: a.folder }) : null),
        gid ? h('span', { class: 'tm-go', text: '↗' }) : null);
      li.onclick = () => openAgentSession(a.name);
      li.onkeydown = (e) => { if (e.key === 'Enter') li.onclick(); };
      el.agents.append(li);
    }
    if (!people.some((a) => a.kind === 'agent') && !f) {
      el.agents.append(h('li', { class: 'tm-note', text: 'No agents yet. Use the team button (people icon) of a session in the sidebar to add the agent running in it.' }));
    }
  }

  // The session of this server an agent is in (set by the team button, or when it was started as a subagent).
  function sessionOfAgent(name) {
    const g = (state.groups || []).find((x) => x.agent === name);
    return g ? g.id : null;
  }
  function openAgentSession(name) {
    const gid = sessionOfAgent(name);
    if (!gid) {
      const a = T.agents.find((x) => x.name === name);
      toast(a && a.kind === 'agent' ? `No session here is ${name}${a.folder ? ` (its folder: ${a.folder})` : ''}.` : `${name} has no session.`);
      return;
    }
    if (!el.root.classList.contains('docked')) close();
    activateSession(gid);
  }

  // ------------------------------------------------------------------ a room
  async function selectRoom(name) {
    try {
      const [room, msgs] = await Promise.all([api('GET', `/rooms/${encodeURIComponent(name)}`), api('GET', `/rooms/${encodeURIComponent(name)}/messages?limit=${PAGE}&mark_read=1`)]);
      T.room = room;
      T.messages = msgs;
      T.hasOlder = msgs.length >= PAGE;
      T.newIn.delete(name);
      storage('wt.teams.room', name);
      const r = T.rooms.find((x) => x.name === name);
      if (r) r.unread = 0;
      if (msgs.length) setSeen(name, msgs[msgs.length - 1].id);
      setReply(null);
      if (T.view !== 'tasks') T.view = 'chat';
      renderHead();
      renderView(true);
      renderSide();
    } catch (e) { fail(e); }
  }

  function renderHead() {
    const r = T.room;
    if (!r) return;
    el.roomName.textContent = `#${r.name}`;
    el.roomDesc.textContent = r.title && r.title !== r.name ? `${r.title}${r.description ? ` · ${r.description}` : ''}` : r.description || '';
    el.roomDesc.title = el.roomDesc.textContent;
    el.members.textContent = '';
    for (const m of r.members) {
      const chip = h('span', { class: `tm-member${m.kind === 'human' ? ' human' : ''}${m.notify === 'all' ? ' all' : ''}`, text: m.name,
        title: m.notify === 'all' ? 'Woken by every message in the room' : m.notify === 'none' ? 'Woken only when mentioned by name' : 'Woken when mentioned, answered, or by you' });
      if (m.kind === 'agent' && r.kind !== 'general') {
        chip.append(h('button', { class: 'tm-x', type: 'button', title: `Remove ${m.name} from #${r.name}`, 'aria-label': `Remove ${m.name}`,
          onclick: (e) => { e.stopPropagation(); removeMember(m.name); } }, '✕'));
      }
      el.members.append(chip);
    }
    const legacy = r.kind === 'legacy';
    el.addMember.hidden = legacy;
    el.input.disabled = legacy;
  }

  async function removeMember(name) {
    if (!confirm(`Remove ${name} from #${T.room.name}?`)) return;
    try { T.room = { ...T.room, ...(await api('POST', `/rooms/${encodeURIComponent(T.room.name)}/leave`, { agent: name })) }; renderHead(); } catch (e) { fail(e); }
  }

  function setView(v) {
    T.view = v;
    if (v === 'tasks' && T.taskScope === 'room' && !T.room) T.taskScope = 'all';
    renderView(true);
    renderSide();
  }

  function renderView(scroll) {
    for (const b of el.views.querySelectorAll('[data-view]')) b.setAttribute('aria-selected', String(b.dataset.view === T.view));
    el.roombar.hidden = T.view !== 'chat';
    el.composer.hidden = T.view !== 'chat';
    if (T.view === 'chat') renderMessages(scroll);
    else if (T.view === 'tasks') loadTasks();
    else if (T.view === 'spawns') renderSpawns();
  }

  // ------------------------------------------------------------------ messages
  function msgNode(m, { actions = true } = {}) {
    const cls = ['tm-msg'];
    if (m.author_kind === 'human') cls.push('human');
    if (m.kind === 'system' || m.author_kind === 'system') cls.push('system');
    if (m.kind === 'task') cls.push('task');
    if (T.settings && m.mentions.includes(T.settings.human_name)) cls.push('to-me');
    const gid = m.author_kind === 'agent' ? sessionOfAgent(m.author) : null;
    const author = h(gid ? 'button' : 'span', { class: 'tm-author', type: gid ? 'button' : null, title: gid ? `Open the session of ${m.author}` : (m.author_folder || m.author), text: m.author });
    if (gid) author.onclick = () => openAgentSession(m.author);
    const node = h('div', { class: cls.join(' '), id: `tm-m${m.id}` },
      m.reply_to ? h('button', { class: 'tm-replyto', type: 'button', text: `↳ reply to #${m.reply_to}`, onclick: () => flash(m.reply_to) }) : null,
      h('div', { class: 'tm-meta' }, author,
        m.meta && m.meta.cross ? h('span', { class: 'tm-tag', title: 'Not a member of this room', text: 'from outside' }) : null,
        m.kind === 'legacy' ? h('span', { class: 'tm-tag', text: 'agents.txt' }) : null,
        h('span', { class: 'tm-time', title: m.created_at, text: time(m.created_at) }), h('span', { class: 'tm-id', text: `#${m.id}` })),
      bodyNode(m.body));
    if (actions && m.kind !== 'legacy') {
      node.append(h('div', { class: 'tm-actions' },
        h('button', { type: 'button', text: 'Reply', onclick: () => setReply(m) }),
        h('button', { type: 'button', text: 'Task', title: 'Make a task from this message', onclick: () => taskDialog({ from: m }) })));
    }
    return node;
  }

  function renderMessages(scroll) {
    const box = el.scroll;
    box.textContent = '';
    if (T.hasOlder) box.append(h('div', { class: 'tm-older', text: 'Scroll up for older messages' }));
    if (!T.messages.length) { box.append(h('div', { class: 'tm-empty', text: 'No messages yet.' })); return; }
    let d = '';
    const frag = document.createDocumentFragment();
    for (const m of T.messages) {
      const k = (m.created_at || '').slice(0, 10);
      if (k !== d) { d = k; frag.append(h('div', { class: 'tm-day', text: day(m.created_at) })); }
      frag.append(msgNode(m));
    }
    box.append(frag);
    if (scroll) box.scrollTop = box.scrollHeight;
  }

  async function loadOlder() {
    if (!T.room || !T.messages.length) return;
    T.loading = true;
    try {
      const older = await api('GET', `/rooms/${encodeURIComponent(T.room.name)}/messages?limit=${PAGE}&before=${T.messages[0].id}`);
      T.hasOlder = older.length >= PAGE;
      const before = el.scroll.scrollHeight - el.scroll.scrollTop;
      T.messages = [...older, ...T.messages];
      renderMessages(false);
      el.scroll.scrollTop = el.scroll.scrollHeight - before;
    } catch (e) { fail(e); } finally { T.loading = false; }
  }

  function appendMessage(m) {
    const box = el.scroll;
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    if (!T.messages.length) box.textContent = '';
    const last = T.messages[T.messages.length - 1];
    if (!last || (last.created_at || '').slice(0, 10) !== (m.created_at || '').slice(0, 10)) box.append(h('div', { class: 'tm-day', text: day(m.created_at) }));
    T.messages.push(m);
    box.append(msgNode(m));
    setSeen(m.room, m.id);
    if (atBottom || m.author_kind === 'human') box.scrollTop = box.scrollHeight;
  }

  function flash(id) {
    const n = document.getElementById(`tm-m${id}`);
    if (!n) { toast(`Message #${id} is not loaded here (scroll up, or search for it).`); return; }
    n.scrollIntoView({ block: 'center', behavior: 'smooth' });
    n.classList.remove('flash');
    void n.offsetWidth;
    n.classList.add('flash');
  }

  function setReply(m) {
    T.replyTo = m ? m.id : null;
    el.reply.hidden = !m;
    if (!m) return;
    el.reply.querySelector('span').textContent = `Replying to #${m.id} ${m.author}: ${m.body.replace(/\s+/g, ' ').slice(0, 90)}`;
    if (m.author_kind === 'agent' && !el.input.value.includes(`@${m.author}`)) el.input.value = `@${m.author} ${el.input.value}`;
    el.input.focus();
  }

  async function sendMessage() {
    const body = el.input.value.trim();
    if (!body || !T.room) return;
    try {
      await api('POST', `/rooms/${encodeURIComponent(T.room.name)}/messages`, { body, reply_to: T.replyTo });
      el.input.value = '';
      setReply(null);
      closeMenu();
    } catch (e) { fail(e); }
  }

  // ------------------------------------------------------------------ @ autocomplete
  const menu = { open: false, items: [], sel: 0, start: 0 };
  function updateMenu() {
    const upto = el.input.value.slice(0, el.input.selectionStart);
    const m = upto.match(/(?:^|[\s(])@([a-z0-9_-]*)$/i);
    if (!m) { closeMenu(); return; }
    menu.start = el.input.selectionStart - m[1].length;
    const p = m[1].toLowerCase();
    const inRoom = new Set((T.room ? T.room.members : []).map((x) => x.name));
    menu.items = [{ name: allWord(), info: 'everyone in the room', all: true },
      ...T.agents.filter((a) => a.kind === 'agent').map((a) => ({ name: a.name, info: a.folder || '', room: inRoom.has(a.name), on: ago(a.last_seen) < 120 }))]
      .filter((x) => x.name.startsWith(p) || (p.length > 1 && x.name.includes(p)))
      .sort((a, b) => (b.room ? 1 : 0) - (a.room ? 1 : 0)).slice(0, 10);
    if (!menu.items.length) { closeMenu(); return; }
    menu.sel = Math.min(menu.sel, menu.items.length - 1);
    drawMenu();
  }
  function drawMenu() {
    el.menu.textContent = '';
    menu.items.forEach((it, i) => {
      const li = h('li', { class: i === menu.sel ? 'sel' : '', role: 'option' },
        it.all ? null : h('span', { class: `tm-dot ${it.on ? 'on' : 'off'}` }), h('b', { text: `@${it.name}` }),
        it.room === false ? h('span', { class: 'tm-tag', title: 'Not in this room: it is still told', text: 'outside' }) : null, h('small', { text: it.info }));
      li.onmousedown = (e) => { e.preventDefault(); pickMention(i); };
      el.menu.append(li);
    });
    el.menu.hidden = false;
    menu.open = true;
  }
  function closeMenu() { el.menu.hidden = true; menu.open = false; menu.sel = 0; }
  function pickMention(i) {
    const it = menu.items[i];
    if (!it) return;
    const before = el.input.value.slice(0, menu.start), after = el.input.value.slice(el.input.selectionStart);
    el.input.value = `${before}${it.name} ${after}`;
    const pos = before.length + it.name.length + 1;
    el.input.setSelectionRange(pos, pos);
    closeMenu();
    el.input.focus();
  }

  // ------------------------------------------------------------------ search
  async function search(text) {
    try {
      const res = await api('GET', `/search?q=${encodeURIComponent(text)}&limit=100`);
      T.view = 'search';
      for (const b of el.views.querySelectorAll('[data-view]')) b.setAttribute('aria-selected', 'false');
      el.roombar.hidden = true;
      el.composer.hidden = true;
      el.scroll.textContent = '';
      el.scroll.append(h('div', { class: 'tm-day', text: `${res.length} message${res.length === 1 ? '' : 's'} with “${text}”` }));
      if (!res.length) el.scroll.append(h('div', { class: 'tm-empty', text: 'Nothing found.' }));
      for (const m of res) {
        const n = msgNode(m, { actions: false });
        n.querySelector('.tm-meta').prepend(h('span', { class: 'tm-member', text: `#${m.room}` }));
        n.classList.add('link');
        n.onclick = async (e) => {
          if (e.target.closest('a, button')) return;
          T.view = 'chat';
          await selectRoom(m.room);
          flash(m.id);
        };
        el.scroll.append(n);
      }
      el.scroll.scrollTop = 0;
      if (T.listOpen) toggleList(false);
    } catch (e) { fail(e); }
  }

  // ------------------------------------------------------------------ tasks
  async function loadTasks() {
    const q = [];
    if (T.taskScope === 'room' && T.room) q.push(`room=${encodeURIComponent(T.room.name)}`);
    if (T.taskStatus) q.push(`status=${T.taskStatus}`);
    try { T.tasks = await api('GET', `/tasks${q.length ? `?${q.join('&')}` : ''}`); } catch (e) { fail(e); return; }
    if (T.view === 'tasks') renderTasks();
  }

  function renderTasks() {
    const box = el.scroll;
    box.textContent = '';
    const scope = h('select', { 'aria-label': 'Which tasks' },
      h('option', { value: 'room', text: T.room ? `#${T.room.name}` : 'this room' }), h('option', { value: 'all', text: 'every room' }));
    scope.value = T.taskScope;
    scope.onchange = () => { T.taskScope = scope.value; loadTasks(); };
    const status = h('select', { 'aria-label': 'Status' }, h('option', { value: 'open_any', text: 'open' }), h('option', { value: '', text: 'all' }),
      h('option', { value: 'done', text: 'done' }), h('option', { value: 'cancelled', text: 'cancelled' }));
    status.value = T.taskStatus;
    status.onchange = () => { T.taskStatus = status.value; loadTasks(); };
    box.append(h('div', { class: 'tm-tasks-bar' }, h('span', { text: 'Tasks of' }), scope, status, h('span', { class: 'tm-spacer' }),
      h('button', { class: 'tool-btn primary-btn', type: 'button', text: '＋ New task', onclick: () => taskDialog({}) })));
    if (!T.tasks.length) { box.append(h('div', { class: 'tm-empty', text: 'No tasks here.' })); return; }
    const people = T.agents.filter((a) => a.kind === 'agent' || a.kind === 'human');
    const list = h('ul', { class: 'tm-tasks' });
    for (const t of T.tasks) {
      const st = h('select', { 'aria-label': 'Status' }, STATUSES.map(([v, l]) => h('option', { value: v, text: l })));
      st.value = t.status;
      st.onchange = () => patchTask(t.id, { status: st.value });
      const who = h('select', { 'aria-label': 'Assignee' }, h('option', { value: '', text: 'no assignee' }), people.map((a) => h('option', { value: a.name, text: a.name })));
      who.value = t.assignee || '';
      who.onchange = () => patchTask(t.id, { assignee: who.value });
      list.append(h('li', { class: `tm-task ${t.status}` },
        h('div', { class: 'tm-task-title' }, h('span', { class: 'tm-id', text: `#${t.id}` }), ` ${t.title}`),
        t.body ? h('div', { class: 'tm-task-body', text: t.body }) : null,
        h('div', { class: 'tm-task-info' },
          h('span', { class: `tm-st ${t.status}`, text: statusLabel(t.status) }),
          T.taskScope === 'all' ? h('button', { class: 'tm-link', type: 'button', text: `#${t.room}`, onclick: () => { T.view = 'chat'; selectRoom(t.room); } }) : null,
          h('span', { text: `by ${t.creator}` }),
          t.source_message_id ? h('button', { class: 'tm-link', type: 'button', text: `from message #${t.source_message_id}`,
            onclick: async () => { T.view = 'chat'; await selectRoom(t.room); flash(t.source_message_id); } }) : null,
          h('span', { class: 'tm-spacer' }), st, who)));
    }
    box.append(list);
  }

  async function patchTask(id, body) {
    try { await api('PATCH', `/tasks/${id}`, body); } catch (e) { fail(e); }
  }

  // ------------------------------------------------------------------ subagents
  function renderSpawns() {
    const box = el.scroll;
    box.textContent = '';
    const s = T.settings || {};
    const roots = s.spawn_roots || [];
    box.append(h('div', { class: 'tm-spawn-intro' },
      h('p', {}, 'A subagent is a new session of this server running Claude Code in a folder, with a task. It joins the team under its name, and shows in the sidebar like any other session. Agents can ask for one; you approve it here.'),
      roots.length ? h('p', { class: 'tm-muted' }, 'Allowed folders: ', h('code', { text: roots.join(', ') }))
        : h('p', { class: 'tm-warn' }, 'Starting subagents is off: list the folders they may use in "spawn_roots" of ', h('code', { text: `${s.cli ? s.cli.replace(/\/teams\/bin\/at$/, '') : ''}` }), ' the teams config.json (in the Teams data folder), then restart the server.'),
      h('button', { class: 'tool-btn primary-btn', type: 'button', text: '＋ New subagent', disabled: !roots.length, onclick: () => spawnDialog() })));
    if (!T.spawns.length) { box.append(h('div', { class: 'tm-empty', text: 'No subagent requests yet.' })); return; }
    const list = h('ul', { class: 'tm-spawns' });
    for (const sp of T.spawns) {
      list.append(h('li', { class: `tm-spawn ${sp.status}` },
        h('div', {}, h('b', { text: `#${sp.id} ${sp.agent_name}` }), ' in ', h('code', { text: sp.folder })),
        h('div', { class: 'tm-muted' }, `${sp.status} · asked by ${sp.requested_by} · mode ${sp.permission_mode} · ${new Date(sp.created_at).toLocaleString()}`),
        h('div', { class: 'tm-prompt', text: sp.prompt }),
        sp.output ? h('pre', { class: 'tm-out', text: sp.output }) : null,
        sp.status === 'pending' ? h('div', { class: 'tm-row' },
          h('button', { class: 'tool-btn primary-btn', type: 'button', text: 'Approve and start', onclick: () => decideSpawn(sp.id, 'approve') }),
          h('button', { class: 'tool-btn', type: 'button', text: 'Reject', onclick: () => decideSpawn(sp.id, 'reject') })) : null,
        sp.status === 'started' && sessionOfAgent(sp.agent_name) ? h('button', { class: 'tm-link', type: 'button', text: 'Open its session ↗', onclick: () => openAgentSession(sp.agent_name) }) : null));
    }
    box.append(list);
  }

  async function decideSpawn(id, action) {
    try {
      const sp = await api('POST', `/spawns/${id}/${action}`);
      toast(`Subagent request #${id}: ${sp.status}`);
      await loadSpawns();
    } catch (e) { fail(e); }
  }

  // ------------------------------------------------------------------ dialogs
  // A modal form: `fields` builds the content; `submit(form)` returns a promise; errors show inside.
  function dialog(title, fields, submit, { ok = 'Save', extra = null, wide = false } = {}) {
    const err = h('div', { class: 'tm-error', hidden: true });
    const okBtn = h('button', { class: 'tool-btn primary-btn', type: 'submit', text: ok });
    const form = h('form', { class: 'tm-form', method: 'dialog' }, h('h3', { text: title }), fields, err,
      h('div', { class: 'tm-row tm-buttons' }, extra, h('span', { class: 'tm-spacer' }),
        h('button', { class: 'tool-btn', type: 'button', text: 'Cancel', onclick: () => dlg.close() }), okBtn));
    const dlg = h('dialog', { class: `tm-dialog${wide ? ' wide' : ''}` }, form);
    form.onsubmit = async (e) => {
      e.preventDefault();
      okBtn.disabled = true;
      err.hidden = true;
      try { await submit(form); dlg.close(); } catch (x) { err.textContent = x.message || String(x); err.hidden = false; } finally { okBtn.disabled = false; }
    };
    dlg.addEventListener('close', () => dlg.remove());
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
    document.body.append(dlg);
    dlg.showModal();
    const first = form.querySelector('input:not([type=checkbox]):not([disabled]), textarea, select');
    if (first) first.focus();
    return { dlg, form, err };
  }
  const field = (label, input, hint) => h('label', { class: 'tm-field' }, h('span', { class: 'tm-label', text: label }), input, hint ? h('small', { class: 'tm-muted', text: hint }) : null);
  const NAME_PATTERN = '[a-z0-9][a-z0-9_\\-]{1,39}';

  function newRoomDialog(onCreated) {
    const agents = T.agents.filter((a) => a.kind === 'agent');
    const checks = h('div', { class: 'tm-checks' }, agents.length ? agents.map((a) => h('label', { class: 'tm-check' }, h('input', { type: 'checkbox', value: a.name }), a.name))
      : h('small', { class: 'tm-muted', text: 'No agents yet.' }));
    dialog('New room', [
      field('Name', h('input', { name: 'name', required: true, pattern: NAME_PATTERN, placeholder: 'project-x', autocomplete: 'off', spellcheck: 'false' }), 'a-z, 0-9, - or _'),
      field('Title', h('input', { name: 'title', placeholder: 'optional' })),
      field('What it is for', h('input', { name: 'description', placeholder: 'optional' })),
      h('fieldset', { class: 'tm-fieldset' }, h('legend', { text: 'Members' }), checks),
    ], async (f) => {
      const r = await api('POST', '/rooms', { name: f.name.value.trim().toLowerCase(), title: f.title.value.trim(), description: f.description.value.trim(),
        members: [...checks.querySelectorAll('input:checked')].map((i) => i.value) });
      await loadRooms();
      if (onCreated) onCreated(r); else { T.view = 'chat'; await selectRoom(r.name); }
    }, { ok: 'Create' });
  }

  function addMemberDialog() {
    if (!T.room) return;
    const inRoom = new Set(T.room.members.map((m) => m.name));
    const candidates = T.agents.filter((a) => a.kind === 'agent' && !inRoom.has(a.name));
    if (!candidates.length) { toast('Every agent is in this room already.'); return; }
    const sel = h('select', { name: 'agent' }, candidates.map((a) => h('option', { value: a.name, text: a.name })));
    const notify = h('select', { name: 'notify' }, h('option', { value: 'mentions', text: 'when mentioned, answered, or by you (default)' }),
      h('option', { value: 'all', text: 'by every message in the room' }), h('option', { value: 'none', text: 'only when mentioned by name' }));
    dialog(`Add an agent to #${T.room.name}`, [field('Agent', sel), field('Wakes up', notify)], async () => {
      T.room = { ...T.room, ...(await api('POST', `/rooms/${encodeURIComponent(T.room.name)}/join`, { agent: sel.value, notify: notify.value })) };
      renderHead();
    }, { ok: 'Add' });
  }

  function taskDialog({ from = null }) {
    const people = T.agents.filter((a) => a.kind === 'agent' || a.kind === 'human');
    const rooms = T.rooms.filter((r) => r.kind !== 'legacy');
    const room = h('select', { name: 'room' }, rooms.map((r) => h('option', { value: r.name, text: `#${r.name}` })));
    room.value = from ? from.room : T.room && T.room.kind !== 'legacy' ? T.room.name : (rooms[0] || {}).name;
    const who = h('select', { name: 'assignee' }, h('option', { value: '', text: 'no assignee' }), people.map((a) => h('option', { value: a.name, text: a.name })));
    if (from && from.author_kind === 'agent') who.value = from.author;
    const title = h('input', { name: 'title', required: true, value: from ? from.body.replace(/\s+/g, ' ').slice(0, 100) : '' });
    dialog(from ? `Task from message #${from.id}` : 'New task', [
      field('Title', title), field('Details', h('textarea', { name: 'body', rows: '3', placeholder: 'optional' })),
      h('div', { class: 'tm-row' }, field('Room', room), field('Assignee', who)),
    ], async (f) => {
      await api('POST', '/tasks', { room: room.value, title: title.value, body: f.body.value, assignee: who.value || null, source_message_id: from ? from.id : null });
      loadTaskCount();
      if (T.view === 'tasks') loadTasks();
    }, { ok: 'Create' });
    title.select();
  }

  function spawnDialog() {
    const s = T.settings;
    const modes = h('select', { name: 'mode' }, (s.spawn_permission_modes || []).map((m) => h('option', { value: m, text: m })));
    const rooms = roomChecks(T.room && T.room.kind !== 'legacy' && T.room.kind !== 'general' ? [T.room.name] : []);
    dialog('New subagent', [
      h('div', { class: 'tm-row' },
        field('Folder', h('input', { name: 'folder', required: true, placeholder: (s.spawn_roots || [])[0] || '/path/to/project', spellcheck: 'false' })),
        field('Name', h('input', { name: 'name', required: true, pattern: NAME_PATTERN, placeholder: 'reviewer', spellcheck: 'false' }))),
      h('fieldset', { class: 'tm-fieldset' }, h('legend', { text: 'Rooms' }), rooms.box),
      field('Permission mode', modes),
      field('Task', h('textarea', { name: 'prompt', rows: '5', required: true, placeholder: 'What it should do' })),
    ], async (f) => {
      const sp = await api('POST', '/spawns', { folder: f.folder.value.trim(), name: f.name.value.trim().toLowerCase(), prompt: f.prompt.value,
        rooms: rooms.value(), permission_mode: modes.value });
      if (sp.status === 'error') throw new Error(sp.output || 'It could not start.');
      toast(`Subagent ${sp.agent_name}: ${sp.status}`);
      await Promise.all([loadSpawns(), loadAgents()]);
    }, { ok: 'Start', wide: true });
  }

  // Checkboxes for the rooms (the general room is always on), plus "＋ New room" that adds one to be created.
  function roomChecks(checked, { general = true } = {}) {
    const box = h('div', { class: 'tm-checks' });
    const fresh = [];
    const gen = T.rooms.find((r) => r.kind === 'general');
    for (const r of T.rooms.filter((x) => x.kind !== 'legacy')) {
      const isGen = r.kind === 'general';
      if (isGen && !general) continue;
      box.append(h('label', { class: 'tm-check', title: r.description || r.title },
        h('input', { type: 'checkbox', value: r.name, checked: isGen || checked.includes(r.name), disabled: isGen }), `#${r.name}`,
        isGen ? h('small', { class: 'tm-muted', text: ' (everyone)' }) : null));
    }
    const name = h('input', { placeholder: 'new-room', pattern: NAME_PATTERN, spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Name of the new room' });
    const desc = h('input', { placeholder: 'what it is for (optional)', 'aria-label': 'What the new room is for' });
    const add = h('button', { class: 'tool-btn', type: 'button', text: 'Add' });
    const adder = h('div', { class: 'tm-newroom', hidden: true }, name, desc, add);
    const open = h('button', { class: 'tm-link', type: 'button', text: '＋ New room' });
    open.onclick = () => { adder.hidden = false; open.hidden = true; name.focus(); };
    const addIt = () => {
      const n = name.value.trim().replace(/^#+/, '').toLowerCase();
      if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(n)) { name.setCustomValidity('2-40 characters: a-z, 0-9, - or _'); name.reportValidity(); return; }
      if (T.rooms.some((r) => r.name === n) || fresh.some((r) => r.name === n)) {
        const cb = box.querySelector(`input[value="${n}"]`);
        if (cb) cb.checked = true;
      } else {
        fresh.push({ name: n, description: desc.value.trim() });
        box.insertBefore(h('label', { class: 'tm-check new', title: desc.value.trim() || 'Created when you confirm' },
          h('input', { type: 'checkbox', value: n, checked: true, 'data-new': '1' }), `#${n}`, h('small', { class: 'tm-muted', text: ' (new)' })), adder);
      }
      name.value = desc.value = '';
      name.setCustomValidity('');
      name.focus();
    };
    add.onclick = addIt;
    name.oninput = () => name.setCustomValidity('');
    for (const i of [name, desc]) i.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addIt(); } };
    box.append(adder, open);
    void gen;
    return {
      box,
      value: () => [...box.querySelectorAll('input[type=checkbox]:checked:not([data-new])')].map((i) => i.value),
      fresh: () => fresh.filter((r) => box.querySelector(`input[data-new][value="${r.name}"]`).checked),
      pending: () => name.value.trim(),
    };
  }

  // The team button of a session: who the agent in it is on the team, and in which rooms.
  async function joinDialog(gid) {
    let info;
    try {
      if (!T.settings) T.settings = await api('GET', '/settings');
      [info, T.rooms, T.agents] = await Promise.all([api('GET', `/sessions/${encodeURIComponent(gid)}`), api('GET', '/rooms'), api('GET', '/agents')]);
    } catch (e) { fail(e); return; }
    const a = info.agent;
    const program = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' }[info.program] || null;
    const name = h('input', { name: 'name', required: true, pattern: NAME_PATTERN, value: info.name, spellcheck: 'false', autocomplete: 'off' });
    const desc = h('input', { name: 'description', value: a ? a.description || '' : '', placeholder: 'what this agent does (optional)' });
    const rooms = roomChecks(a ? a.rooms : []);
    const dispatch = h('input', { type: 'checkbox', checked: true });
    let leave = null;
    if (a && info.agent && sessionOfAgent(a.name) === gid) {
      leave = h('button', { class: 'tool-btn danger', type: 'button', text: 'Leave the team' });
    }
    const notes = [];
    if (!program) notes.push('No coding agent is running in this session now. Start Claude Code (or Codex) in it first, or the prompt goes to the shell.');
    else if (program !== 'Claude Code') notes.push(`${program} has no hook to wake it: it will check its inbox when it finishes a task.`);
    const d = dialog(a ? `Team: ${info.session}` : `Add “${info.session}” to the team`, [
      h('p', { class: 'tm-muted tm-where' }, program ? `${program} in ` : 'Folder ', h('code', { text: info.folder })),
      h('div', { class: 'tm-row' }, field('Agent name', name, 'how the others call it: @name'), field('Description', desc)),
      h('fieldset', { class: 'tm-fieldset' }, h('legend', { text: 'Rooms' }), rooms.box),
      h('label', { class: 'tm-check' }, dispatch, a ? 'Send the welcome prompt again' : 'Tell the agent (type a prompt into the session)'),
      notes.length ? h('p', { class: 'tm-warn', text: notes.join(' ') }) : null,
    ], async () => {
      if (rooms.pending()) throw new Error('Click Add to add the new room, or clear its name.');
      const res = await api('POST', `/sessions/${encodeURIComponent(gid)}/join`, {
        name: name.value.trim().toLowerCase(), description: desc.value.trim(), rooms: rooms.value(), new_rooms: rooms.fresh(), dispatch: dispatch.checked,
      });
      toast(`${res.agent.name} is on the team${res.dispatched ? '; the prompt was sent to the session' : ''}.`, 5000);
      if (T.built) { loadRooms(); loadAgents(); }
    }, { ok: a ? 'Save' : 'Join the team', extra: leave, wide: true });
    dispatch.checked = !!program; // with no agent running, the text would go to the shell
    if (leave) {
      leave.onclick = async () => {
        if (!confirm(`Take ${a.name} off this session? Its hook leaves the project; its messages and rooms stay.`)) return;
        try { await api('POST', `/sessions/${encodeURIComponent(gid)}/leave`, {}); d.dlg.close(); toast(`${a.name} left this session.`); } catch (e) { fail(e); }
      };
    }
  }

  // ------------------------------------------------------------------ live updates (only while the panel is open)
  function connect() {
    if (T.es) return;
    const es = new EventSource('/teams/api/stream');
    T.es = es;
    es.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      const r = T.rooms.find((x) => x.name === m.room);
      if (r) r.last_message_id = m.id;
      const mine = T.settings && m.mentions.includes(T.settings.human_name);
      if (T.room && T.room.name === m.room && T.view === 'chat') {
        appendMessage(m);
        if (mine) api('POST', '/inbox/read', { room: m.room }).catch(() => {});
      } else {
        T.newIn.set(m.room, (T.newIn.get(m.room) || 0) + 1);
        if (r && mine) { r.unread = (r.unread || 0) + 1; toast(`${m.author} mentioned you in #${m.room}`); }
        renderSide();
      }
    });
    es.addEventListener('task', () => { loadTaskCount(); if (T.view === 'tasks') loadTasks(); });
    es.addEventListener('room', (ev) => {
      const d = JSON.parse(ev.data);
      loadRooms().catch(() => {});
      if (T.room && T.room.name === d.name) { T.room = { ...T.room, ...d }; renderHead(); }
    });
    es.addEventListener('agent', () => loadAgents().catch(() => {}));
    es.addEventListener('spawn', () => loadSpawns().catch(() => {}));
    es.onerror = () => {
      // EventSource retries by itself; when the server went away for good (signed out), it closes.
      if (es.readyState === EventSource.CLOSED) { T.es = null; if (T.open) T.esRetry = setTimeout(connect, 5000); }
    };
  }
  function disconnect() {
    clearTimeout(T.esRetry);
    if (T.es) { T.es.close(); T.es = null; }
  }

  // ------------------------------------------------------------------ open, close, the button
  async function open() {
    if (!T.available) return;
    if (!(window.Desk && window.Desk.on())) { // one panel at a time, unless they are windows
      if (typeof Files !== 'undefined' && Files.isOpen()) Files.close({ keepFocus: true });
      if (typeof Vnc !== 'undefined' && Vnc.isOpen()) Vnc.close({ keepFocus: true });
    }
    build();
    T.open = true;
    el.root.hidden = false;
    markTool('.teams-btn', true);
    if (mobile.matches) setSidebar(false);
    connect();
    try {
      if (!T.loaded) { await loadAll(); T.loaded = true; } else {
        await Promise.all([loadRooms(), loadAgents(), loadSpawns()]);
        if (T.room) await selectRoom(T.room.name);
      }
    } catch (e) { fail(e); }
    if (T.view === 'chat' && !mobile.matches) el.input.focus();
  }

  function close({ keepFocus = false } = {}) {
    if (!T.open) return;
    T.open = false;
    disconnect();
    el.root.hidden = true;
    markTool('.teams-btn', false);
    if (!keepFocus && typeof focusActive === 'function') focusActive();
  }

  function setAvailable(on) {
    const changed = T.available !== on;
    T.available = on;
    if (changed && typeof renderTabs === 'function') renderTabs();
    for (const b of document.querySelectorAll('.teams-btn')) b.hidden = !on;
    if (!on) close();
  }

  // From the server's websocket: mentions of you not read, subagent requests waiting, who is on the team.
  function summary(msg) {
    T.summary = msg;
    const n = (msg.unread || 0) + (msg.pending || 0);
    for (const b of document.querySelectorAll('.teams-btn')) {
      let badge = b.querySelector('.teams-badge');
      if (!badge) { badge = h('em', { class: 'teams-badge' }); b.append(badge); }
      badge.textContent = n ? String(n > 99 ? '99+' : n) : '';
      badge.hidden = !n;
      badge.classList.toggle('warn', !!msg.pending);
      b.title = `Teams: rooms where the agents talk${msg.unread ? ` · ${msg.unread} mention${msg.unread === 1 ? '' : 's'} of you` : ''}${msg.pending ? ` · ${msg.pending} subagent request${msg.pending === 1 ? '' : 's'}` : ''}`;
    }
  }

  for (const b of document.querySelectorAll('.teams-btn')) {
    b.addEventListener('click', () => (T.open ? close() : open()));
  }

  return { open, close, isOpen: () => T.open, setAvailable, summary, joinDialog, ICON_TEAM, available: () => T.available };
})();
