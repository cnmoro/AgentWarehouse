'use strict';
/* global Theme */

// The theme chooser (bottom left): the built-in themes, stepped through or picked from a grid and shown at once, and a
// custom theme whose colours are chosen one by one. The choice is kept in the browser and in a file on the server, so
// that another browser starts with it.
window.ThemeUI = (() => {
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const button = (cls, text, title, onClick) => {
    const b = el('button', cls, text);
    b.type = 'button';
    if (title) { b.title = title; b.setAttribute('aria-label', title); }
    b.addEventListener('click', onClick);
    return b;
  };
  const byId = (id) => Theme.presets.find((p) => p.id === id);
  const nameOf = (s) => (s.id === 'custom' ? `Custom (${byId(s.custom.base).name})` : byId(s.id).name);
  const dark = (p) => Theme.contrast(p.bg, '#ffffff') > Theme.contrast(p.bg, '#000000');

  let panel = null, body, nameEl, tabs, opener = null, before = null;
  let filter = 'all';
  const cards = new Map();

  // ---------------------------------------------------------------- the grid
  const shown = () => Theme.presets.filter((p) => filter === 'all' || (filter === 'dark') === dark(p));

  function card(p) {
    const b = button('th-card', undefined, p.name, () => choose(p.id));
    b.dataset.id = p.id;
    const face = el('span', 'th-face');
    face.style.background = p.bg;
    face.style.color = p.fg;
    const top = el('span', 'th-sample');
    const aa = el('b', '', 'Aa');
    const bar = el('i');
    bar.style.background = p.accent;
    top.append(aa, bar);
    const dots = el('span', 'th-dots');
    for (const i of [1, 3, 2, 6, 4, 5]) {
      const d = el('i');
      d.style.background = p.ansi[i];
      dots.append(d);
    }
    face.append(top, dots);
    b.append(face, el('span', 'th-name', p.name));
    cards.set(p.id, b);
    return b;
  }

  function grid() {
    cards.clear();
    const g = el('div', 'th-grid');
    g.setAttribute('role', 'listbox');
    g.addEventListener('keydown', (e) => {
      const list = shown().map((p) => p.id);
      const at = list.indexOf(e.target.closest('.th-card')?.dataset.id);
      const cols = getComputedStyle(g).gridTemplateColumns.split(' ').length;
      const by = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
      if (!by || at < 0) return;
      e.preventDefault();
      const id = list[Math.max(0, Math.min(list.length - 1, at + by))];
      choose(id);
      cards.get(id).focus();
    });
    g.append(...shown().map(card));
    return g;
  }

  function choose(id) { Theme.set({ id }); }
  function step(by) {
    const list = shown().map((p) => p.id);
    const at = list.indexOf(Theme.settings().id);
    choose(list[at < 0 ? (by > 0 ? 0 : list.length - 1) : (at + by + list.length) % list.length]);
  }

  // ---------------------------------------------------------------- the custom theme
  const rows = new Map(); // 'ui.bg' -> what shows it
  let pending = null, pendingFrame = 0;

  function change(group, key, value) {
    const s = Theme.settings();
    const custom = s.id === 'custom' && s.custom ? s.custom : { base: s.id };
    // Several changes before the next frame (a colour being dragged) are applied once.
    pending = pending || { base: custom.base, ui: { ...custom.ui }, term: { ...custom.term } };
    pending[group][key] = value;
    if (!pendingFrame) pendingFrame = requestAnimationFrame(() => {
      pendingFrame = 0;
      const next = pending;
      pending = null;
      Theme.set({ id: 'custom', custom: next });
    });
  }

  // Against what each colour is read.
  const behind = (t, group, key) => {
    if (group === 'ui') return ['text', 'muted', 'accent', 'ok', 'warn', 'err'].includes(key) ? t.panel : null;
    return ['background', 'selectionBackground'].includes(key) ? null : t.term.background;
  };
  const valueOf = (t, group, key) => (group === 'ui' ? t[key] : t.term[key]);

  function row(group, key, label) {
    const r = el('div', 'th-row');
    const pick = el('input');
    pick.type = 'color';
    pick.setAttribute('aria-label', `${group === 'ui' ? 'Interface' : 'Terminal'}: ${label}`);
    const text = el('input', 'th-hex');
    text.type = 'text';
    text.spellcheck = false;
    text.maxLength = 7;
    text.setAttribute('aria-label', `${label}, hexadecimal`);
    const note = el('span', 'th-note');
    pick.addEventListener('input', () => { text.value = pick.value; change(group, key, pick.value); });
    text.addEventListener('change', () => {
      const v = text.value.trim().replace(/^#?/, '#').toLowerCase();
      if (/^#[0-9a-f]{6}$/.test(v)) change(group, key, v);
      else sync();
    });
    r.append(pick, el('span', 'th-label', label), note, text);
    rows.set(`${group}.${key}`, { group, key, pick, text, note });
    return r;
  }

  // The fields show the colour chosen; beside it, what is shown instead when that one would be hard to see.
  function sync() {
    const s = Theme.settings();
    if (s.id !== 'custom') return;
    const chosen = Theme.resolve(byId(s.custom.base), s.custom, false);
    const t = Theme.current();
    for (const { group, key, pick, text, note } of rows.values()) {
      const value = valueOf(chosen, group, key), real = valueOf(t, group, key);
      if (document.activeElement !== pick) pick.value = value;
      if (document.activeElement !== text) text.value = value;
      note.textContent = '';
      const back = behind(t, group, key);
      if (back) {
        const c = Theme.contrast(real, back);
        const badge = el('span', `th-ratio${c < 3 ? ' low' : ''}`, `${c.toFixed(1)}:1`);
        badge.title = 'Contrast against its background (4.5:1 reads comfortably)';
        note.append(badge);
      }
      if (real !== value) {
        const sw = el('i', 'th-adjusted');
        sw.style.background = real;
        sw.title = `Shown as ${real} so that it stays readable`;
        note.prepend(sw);
      }
    }
  }

  function editor() {
    rows.clear();
    const s = Theme.settings();
    const wrap = el('div', 'th-editor');
    if (s.id !== 'custom') {
      wrap.append(el('p', 'th-hint', 'A custom theme starts as a copy of a built-in one; then every colour can be changed.'));
      wrap.append(button('th-action primary', `Customise ${byId(s.id).name}`, '', () => {
        Theme.set({ id: 'custom', custom: { base: s.id } });
        render();
      }));
      if (s.custom && (s.custom.ui || s.custom.term)) {
        wrap.append(button('th-action', `Back to my custom theme (${byId(s.custom.base).name})`, '', () => { Theme.set({ id: 'custom' }); render(); }));
      }
      return wrap;
    }
    const tools = el('div', 'th-tools');
    tools.append(
      button('th-action', 'Start over', `Back to ${byId(s.custom.base).name} as it is`, () => { Theme.set({ custom: { base: s.custom.base } }); render(); }),
      button('th-action', 'Copy', 'Copy this theme as text', async () => {
        const text = JSON.stringify(Theme.settings().custom);
        try { await navigator.clipboard.writeText(text); say('Theme copied'); }
        catch { box.hidden = false; area.value = text; area.select(); }
      }),
      button('th-action', 'Paste', 'Use a theme copied as text', () => { box.hidden = !box.hidden; area.value = ''; if (!box.hidden) area.focus(); }),
    );
    const box = el('div', 'th-paste');
    box.hidden = true;
    const area = el('textarea');
    area.rows = 3;
    area.placeholder = 'Paste a copied theme here';
    area.setAttribute('aria-label', 'Theme as text');
    box.append(area, button('th-action primary', 'Apply', '', () => {
      let custom = null;
      try { custom = JSON.parse(area.value); } catch { /* said below */ }
      if (!custom || typeof custom !== 'object' || !byId(custom.base)) { say('That is not a copied theme'); return; }
      Theme.set({ id: 'custom', custom });
      render();
    }));
    const keep = check('Keep text readable', 'Colours too faint to read are made lighter or darker when shown', s.keep, (on) => Theme.set({ keep: on }));
    wrap.append(tools, box, keep, el('h3', '', 'Interface'), ...Theme.UI_KEYS.map(([k, l]) => row('ui', k, l)),
      el('h3', '', 'Terminal'), ...Theme.TERM_KEYS.map(([k, l]) => row('term', k, l)));
    return wrap;
  }

  // ---------------------------------------------------------------- the panel
  function check(label, title, on, onChange) {
    const l = el('label', 'th-check');
    l.title = title;
    const i = el('input');
    i.type = 'checkbox';
    i.checked = on;
    i.addEventListener('change', () => onChange(i.checked));
    l.append(i, el('span', '', label));
    return l;
  }

  function say(text) { if (typeof toast === 'function') toast(text, 2500); }

  function build() {
    panel = el('div', 'theme-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Theme and colours');
    const head = el('div', 'th-head');
    nameEl = el('span', 'th-current');
    nameEl.setAttribute('aria-live', 'polite');
    head.append(button('th-step', '‹', 'Previous theme', () => step(-1)), nameEl, button('th-step', '›', 'Next theme', () => step(1)),
      button('th-close', '✕', 'Close', () => close()));
    tabs = el('div', 'th-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const [id, label] of [['all', 'All'], ['dark', 'Dark'], ['light', 'Light'], ['custom', 'Custom']]) {
      const b = button('', label, '', () => { filter = id; render(); });
      b.removeAttribute('aria-label');
      b.setAttribute('role', 'tab');
      b.dataset.tab = id;
      tabs.append(b);
    }
    body = el('div', 'th-body');
    const foot = el('div', 'th-foot');
    foot.append(check('Adapt the colours programs paint', 'On a light theme, the dark boxes drawn by claude, codex, opencode and others become light ones',
      Theme.settings().adapt, (on) => Theme.set({ adapt: on })));
    panel.append(head, tabs, body, foot);
    panel.addEventListener('keydown', (e) => {
      // Nothing typed here is for the terminal behind.
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); if (before) Theme.set(before); close(); }
      else if (e.key === 'Enter' && e.target.closest('.th-card')) { e.preventDefault(); close(); }
    });
    document.body.append(panel);
  }

  function mark() {
    const s = Theme.settings();
    nameEl.textContent = nameOf(s);
    for (const [id, c] of cards) {
      const on = id === s.id;
      c.classList.toggle('on', on);
      c.setAttribute('aria-selected', String(on));
    }
  }

  function render() {
    for (const b of tabs.children) b.setAttribute('aria-selected', String(b.dataset.tab === filter));
    body.textContent = '';
    cards.clear();
    body.append(filter === 'custom' ? editor() : grid());
    mark();
    if (filter === 'custom') sync();
    else cards.get(Theme.settings().id)?.scrollIntoView({ block: 'nearest' });
  }

  function open(from) {
    if (!panel) build();
    opener = from;
    const s = Theme.settings();
    before = { id: s.id, custom: s.custom };
    if (filter === 'custom' && s.id !== 'custom') filter = 'all';
    panel.hidden = false;
    render();
    (cards.get(s.id) || tabs.querySelector('[aria-selected="true"]')).focus({ preventScroll: true });
  }
  function close() {
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    if (opener && opener.isConnected && opener.offsetParent) opener.focus();
  }

  Theme.onChange(() => {
    if (!panel || panel.hidden) return;
    // The editor keeps its fields (a colour picker may be open over one); the grid only moves the mark.
    mark();
    if (filter === 'custom') sync();
  });
  for (const b of document.querySelectorAll('.theme-btn')) {
    b.addEventListener('click', () => (panel && !panel.hidden ? close() : open(b)));
  }
  document.addEventListener('pointerdown', (e) => {
    if (panel && !panel.hidden && !e.target.closest('.theme-panel, .theme-btn')) close();
  }, true);

  // ---------------------------------------------------------------- the copy on the server
  const DIR = '~/.agent-warehouse';
  const FILE = `theme-${location.port || 443}.json`;
  let ready = false, saveTimer = null;
  async function files(method, url, payload) {
    const res = await fetch(`/api/files${url}`, { method, cache: 'no-store', headers: payload ? { 'Content-Type': 'application/json' } : {}, body: payload && JSON.stringify(payload) });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return res.json();
  }
  async function write() {
    const put = { path: `${DIR}/${FILE}`, content: JSON.stringify(Theme.settings()), force: true };
    try { await files('PUT', '/write', put); return; }
    catch (err) { if (err.status !== 404) return; }
    await files('POST', '/mkdir', { dir: '~', name: DIR.slice(2) }).catch(() => {});
    await files('POST', '/mkfile', { dir: DIR, name: FILE }).catch(() => {});
    await files('PUT', '/write', put).catch(() => {});
  }
  Theme.onSave(() => {
    if (!ready) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(write, 800);
  });
  async function connected(features) {
    if (!features.includes('files')) return;
    try {
      const r = await files('GET', `/read?path=${encodeURIComponent(`${DIR}/${FILE}`)}`);
      Theme.merge(JSON.parse(r.text));
      ready = true;
    } catch (err) {
      ready = true;
      // Nothing there yet: what this browser chose is the first.
      if (err.status === 404 && Theme.settings().at) write();
    }
  }

  return { open, close, connected };
})();
