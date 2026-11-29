'use strict';
// The reader: the terminal with the keyboard, as plain page text over the panes, so the browser's own selection
// works on it (handles, magnifier, scrolling while selecting on a phone; double and triple click on a desktop).
//  - Screen: what the terminal holds (its loaded history and screen; a full-screen program's current screen), with
//    the lines the terminal wrapped joined, so the text reflows to the width of the page. It is a snapshot: the
//    agent drawing meanwhile does not move it (⟳ takes a new one). "Clean" drops the agents' borders and margins.
//  - Agent: when Claude Code, Codex or OpenCode runs in the terminal, its messages as it saved them (lib/agents.js):
//    whole answers, without the terminal's wrapping, each with Copy and → Notes.
// Opened with the button by the microphone or Ctrl+Shift+X; Esc closes it.
(() => {
  const KEY_FONT = 'wt.reader.font';
  const KEY_CLEAN = 'wt.reader.clean';
  const KEY_TAB = 'wt.reader.tab';
  const MAX_LINES = 5000;
  const POLL_MS = 5000;

  let el = null;
  let btn = null;
  let tabId = null;     // the terminal shown
  let view = 'screen';  // 'screen' | 'agent'
  let conv = null;      // the last conversation received for tabId
  let convKey = '';
  let poll = 0;
  let font = Number(storage(KEY_FONT)) || 0;
  let clean = storage(KEY_CLEAN) !== '0';

  const h = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const button = (cls, text, title, onclick) => {
    const b = h('button', cls, text);
    b.type = 'button';
    if (title) { b.title = title; b.setAttribute('aria-label', title); }
    b.onclick = onclick;
    return b;
  };

  // ---- the terminal's text, wrapped lines joined
  function screenText(term) {
    const b = term.buffer.active;
    const from = b.type === 'normal' ? Math.max(0, b.length - MAX_LINES) : b.baseY;
    const out = [];
    for (let y = from; y < b.length; y++) {
      const line = b.getLine(y);
      if (!line) continue;
      const text = line.translateToString(false);
      if (line.isWrapped && out.length) out[out.length - 1] += text;
      else out.push(text);
    }
    const lines = out.map((l) => l.replace(/\s+$/, ''));
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    while (lines.length && !lines[0]) lines.shift();
    return lines.join('\n');
  }

  function build() {
    el = h('section', 'reader');
    el.id = 'reader';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Reader');
    el.innerHTML = '<div class="reader-head"><div class="reader-tabs" role="tablist"></div><div class="reader-tools"></div></div><div class="reader-body" tabindex="0"></div>';
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      // Copy shortcuts work on the page's own selection; nothing here goes to the terminal.
      e.stopPropagation();
    });
    $('#main').append(el);
    // Esc closes it wherever the focus is (a button that was redrawn leaves it on the page).
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !el.hidden && !e.defaultPrevented) { e.preventDefault(); close(); }
    });

    btn = button('', '', 'Read and select: the screen as text, and the agent\'s messages (Ctrl+Shift+X)', () => (el.hidden ? open() : close()));
    btn.id = 'read-btn';
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 10h16M4 14h10M4 18h7"/><path d="M17 14v7M15.5 14h3M15.5 21h3"/></svg>';
    $('#main').append(btn);
    document.addEventListener('wt:view', onView);
    onView();
  }

  // Shown while terminals are on screen (as the Notes button).
  function terminalsOnScreen() {
    if (!state.active || !state.tabs.some((t) => t.id === state.active)) return false;
    const empty = $('#empty');
    if (empty && !empty.hidden) return false;
    return !['#files', '#vnc', '#ssh'].some((sel) => {
      const p = $(sel);
      return p && !p.hidden && !p.classList.contains('docked');
    });
  }
  function onView() {
    const on = terminalsOnScreen();
    btn.hidden = !on;
    // Another terminal took the keyboard, or the terminals left the screen: the reader was about the old one.
    if (!el.hidden && (!on || state.active !== tabId)) close(false);
  }

  function setFont(px) {
    font = Math.max(10, Math.min(28, px));
    storage(KEY_FONT, String(font));
    el.style.setProperty('--reader-font', `${font}px`);
  }

  function renderHead() {
    const tabs = el.querySelector('.reader-tabs');
    const tools = el.querySelector('.reader-tools');
    tabs.textContent = '';
    tools.textContent = '';
    const tab = (id, label) => {
      const b = button(`reader-tab${view === id ? ' on' : ''}`, label, undefined, () => setView(id));
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(view === id));
      tabs.append(b);
    };
    tab('screen', 'Screen');
    if (conv && conv.agent) tab('agent', conv.name || 'Agent');
    if (view === 'screen') {
      const c = button(`reader-tool${clean ? ' on' : ''}`, 'Clean', 'Leave out the agents\' borders, markers and margins', () => {
        clean = !clean;
        storage(KEY_CLEAN, clean ? '1' : '0');
        render();
      });
      c.setAttribute('aria-pressed', String(clean));
      tools.append(c,
        button('reader-tool', 'Copy all', 'Copy all of this text', () => copyAndTell(el.querySelector('.reader-text')?.textContent || '')),
        button('reader-tool', '⟳', 'Take the screen again', () => render()));
    } else {
      tools.append(button('reader-tool', 'Copy last answer', 'Copy the agent\'s last answer', copyLast),
        button('reader-tool', '⟳', 'Read the conversation again', () => ask()));
    }
    if (!mobile.matches && window.setSelectMode) {
      tools.append(button('reader-tool', 'Select mode', 'Close this and drag to select in the terminal itself, even where a program takes the mouse (Ctrl+Shift+S)', () => { close(); window.setSelectMode(true); }));
    }
    tools.append(button('reader-tool', 'A−', 'Smaller text', () => setFont(font - 1)),
      button('reader-tool', 'A+', 'Larger text', () => setFont(font + 1)),
      button('reader-tool reader-close', '✕', 'Close (Esc)', () => close()));
  }

  function renderScreen(body) {
    const v = state.views.get(tabId);
    if (!v) { body.append(h('div', 'reader-empty', 'This terminal is not loaded.')); return; }
    const raw = screenText(v.term);
    const pre = h('pre', 'reader-text', clean ? window.cleanText(raw) : raw);
    pre.tabIndex = 0;
    if (v.term.buffer.active.type !== 'normal') body.append(h('div', 'reader-note', 'A full-screen program is running: this is its current screen.'));
    else if (v.more || v.term.buffer.active.length >= MAX_LINES) {
      const note = h('div', 'reader-note', 'Older lines are in the full history. ');
      note.append(button('reader-link', 'Open it (Ctrl+Shift+H)', undefined, () => { close(); histOpen(); }));
      body.append(note);
    }
    body.append(pre);
  }

  const time = (iso) => {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '';
    const today = new Date().toDateString() === d.toDateString();
    return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  };

  function toNotes(text) {
    if (!window.Notes) return;
    close();
    window.Notes.open();
    window.Notes.insert(text);
  }

  function renderAgent(body) {
    if (!conv) { body.append(h('div', 'reader-empty', 'Reading the conversation…')); return; }
    if (conv.title) body.append(h('div', 'reader-title', conv.title));
    if (!conv.messages || !conv.messages.length) {
      body.append(h('div', 'reader-empty', conv.note || 'No messages yet.'));
      return;
    }
    for (const m of conv.messages) {
      const card = h('article', `reader-msg ${m.role}`);
      const head = h('div', 'reader-msg-head');
      head.append(h('span', 'reader-who', m.role === 'user' ? 'You' : conv.name), h('span', 'reader-when', time(m.at)),
        button('reader-mini', 'Copy', 'Copy this message', () => copyAndTell(m.text)),
        button('reader-mini', '→ Notes', 'Put it in the Notes pad', () => toNotes(m.text)));
      card.append(head, h('div', 'reader-msg-text', m.text));
      body.append(card);
    }
  }

  function render() {
    renderHead();
    const body = el.querySelector('.reader-body');
    body.textContent = '';
    if (view === 'agent' && conv && conv.agent) renderAgent(body); else renderScreen(body);
    body.scrollTop = body.scrollHeight; // the newest at the bottom, as in the terminal
  }

  function setView(v) {
    view = v;
    storage(KEY_TAB, v);
    render();
    if (v === 'agent') ask();
  }

  function copyLast() {
    const last = conv && [...(conv.messages || [])].reverse().find((m) => m.role === 'assistant');
    if (last) copyAndTell(last.text); else toast('No answer yet.');
  }

  // The server can read agents' conversations (its hello may have come before this script ran).
  const agentOn = () => Array.isArray(state.features) && state.features.includes('agent-log');

  function ask() {
    if (agentOn() && tabId) send({ t: 'agentLog', id: tabId });
  }

  function onAgentLog(msg) {
    if (!el || el.hidden || msg.id !== tabId) return;
    const next = msg.agent ? msg : null;
    const key = next ? `${next.agent}|${next.messages.length}|${next.messages.at(-1)?.text.length || 0}|${next.note || ''}` : '';
    const first = conv === null;
    if (key === convKey && !first) return;
    // A new message arrived: redraw, unless the reader is in the middle of a selection.
    const sel = window.getSelection();
    if (!first && view === 'agent' && sel && !sel.isCollapsed && el.contains(sel.anchorNode)) return;
    conv = next || { agent: null };
    convKey = key;
    if (!next && view === 'agent') view = 'screen';
    if (first && next && storage(KEY_TAB) === 'agent') view = 'agent';
    render();
  }

  function open() {
    if (!el) return;
    if (!state.active || !terminalsOnScreen()) return;
    tabId = state.active;
    conv = null;
    convKey = '';
    view = 'screen';
    setFont(font || (mobile.matches ? 14 : state.fontSize || 14));
    el.hidden = false;
    btn.classList.add('on');
    render();
    ask();
    clearInterval(poll);
    // While it is open the agent's new messages come in by themselves.
    poll = setInterval(() => { if (view === 'agent') ask(); }, POLL_MS);
    if (!mobile.matches) el.querySelector('.reader-body').focus();
  }

  function close(refocus = true) {
    if (!el || el.hidden) return;
    el.hidden = true;
    btn.classList.remove('on');
    clearInterval(poll);
    el.querySelector('.reader-body').textContent = '';
    conv = null;
    if (refocus) focusActive();
  }

  window.Reader = {
    open: () => (el && el.hidden ? open() : close()),
    close,
    setAgentLog() { /* read from state.features when needed */ },
    onAgentLog,
  };
  build();
})();
