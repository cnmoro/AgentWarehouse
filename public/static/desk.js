'use strict';
/* global createFiles, setWebgl, gpuCell, state, $, termsEl, mainEl, mobile, winStorage, relayout, barKey:writable, createView, attachView, showView, rememberSeen, fitActive, focusActive, activate, renderTabs, sessionOf, tabsOf, sessions, sessionLabel, closeTab, inlineRename, toast, send, layout, leavesOf, removeLeaf, applyLayout, placeTab, panelAvailable, histOpen */

// Window mode: the middle of the page as a desktop that goes on for ever. Every session, Files, the
// remote Desktop, Teams and SSH open as floating windows that can be moved,
// resized, stacked, rolled up, minimised and snapped the way Windows 11 does it
// (edges and corners, the snap layouts at the top and on the maximise button,
// snap assist, shared borders), with a taskbar below. The terminals and panels
// are the same elements the split view uses, moved into the windows; turning
// the mode off puts them back. The view moves over the desktop and zooms out of
// it, texts can be written on it to name blocks of windows, and it can be drawn on (draw.js).
//
// The windows belong to the browser window (winStorage), like the split panes.

window.Desk = (() => {
  const HEAD = 34;     // a window's title bar
  const EDGE = 14;     // how close to an edge of the area a dragged window snaps
  const CORNER = 100;  // and how close to a corner along that edge it takes a quarter
  const MIN_Z = 0.1;   // how far out the view zooms
  const GAP = 8;       // between windows that align with each other, zoomed out
  const GL_MAX = 12;
  const FAR = 0.6; // below this zoom the text is too small to read: terminals are pictures   // terminals drawn by the GPU at once (browsers lose contexts past ~16)
  const MIN = { term: [260, 130], files: [420, 260], vnc: [320, 220], teams: [420, 300], ssh: [340, 260], supervisor: [320, 380] };
  const SIZE = { term: [0.56, 0.66], files: [0.68, 0.76], vnc: [0.74, 0.8], teams: [0.68, 0.78], ssh: [0.5, 0.68], supervisor: [0.34, 0.86] };
  const PANEL_NAMES = { files: 'Files', vnc: 'Desktop', teams: 'Teams', ssh: 'SSH', supervisor: 'Supervisor' };
  const PANELS = Object.keys(PANEL_NAMES);
  // Files can have several windows: 'files' is the page's own panel; 'files2' and up are made when asked for.
  const extras = new Map(); // kind -> its explorer
  const baseKind = (kind) => kind.replace(/\d+$/, '');
  const panelApi = (kind) => {
    if (extras.has(kind)) return extras.get(kind);
    if (kind === 'files') return typeof Files === 'undefined' ? null : Files; // eslint-disable-line no-undef
    if (kind === 'vnc') return typeof Vnc === 'undefined' ? null : Vnc; // eslint-disable-line no-undef
    if (kind === 'teams') return typeof Teams === 'undefined' ? null : Teams; // eslint-disable-line no-undef
    if (kind === 'supervisor') return typeof Supervisor === 'undefined' ? null : Supervisor; // eslint-disable-line no-undef
    return typeof Ssh === 'undefined' ? null : Ssh; // eslint-disable-line no-undef
  };
  const panelEl = (kind) => document.getElementById(kind);

  // The snap layouts, as zones in fractions of the area.
  const T = 1 / 3;
  const zone = (x, y, w, h) => ({ x, y, w, h });
  const LAYOUTS = [
    [zone(0, 0, 0.5, 1), zone(0.5, 0, 0.5, 1)],
    [zone(0, 0, 1, 0.5), zone(0, 0.5, 1, 0.5)],
    [zone(0, 0, 2 * T, 1), zone(2 * T, 0, T, 1)],
    [zone(0, 0, T, 1), zone(T, 0, T, 1), zone(2 * T, 0, T, 1)],
    [zone(0, 0, 0.5, 1), zone(0.5, 0, 0.5, 0.5), zone(0.5, 0.5, 0.5, 0.5)],
    [zone(0, 0, 0.5, 0.5), zone(0.5, 0, 0.5, 0.5), zone(0, 0.5, 0.5, 0.5), zone(0.5, 0.5, 0.5, 0.5)],
    [zone(0, 0, 0.25, 1), zone(0.25, 0, 0.5, 1), zone(0.75, 0, 0.25, 1)],
    [zone(0, 0, T, 0.5), zone(T, 0, T, 0.5), zone(2 * T, 0, T, 0.5), zone(0, 0.5, T, 0.5), zone(T, 0.5, T, 0.5), zone(2 * T, 0.5, T, 0.5)],
  ];
  // A narrow area has no room for columns of thirds.
  const layoutsNow = () => (area.clientWidth < 900 ? [0, 1, 4, 5] : LAYOUTS.map((_, i) => i));
  const near = (a, b) => Math.abs(a - b) < 0.004;
  const sameZone = (a, b) => near(a.x, b.x) && near(a.y, b.y) && near(a.w, b.w) && near(a.h, b.h);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ------------------------------------------------------------------ icons
  const svg = (body, color) => `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" style="color:${color}">${body}</svg>`;
  const line = (d, w = 1.8) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const fill = (d) => `<path d="${d}" fill="currentColor"/>`;
  const APPS = {
    claude: ['Claude Code', svg(line('M10 2.2v15.6M2.2 10h15.6M4.6 4.6l10.8 10.8M15.4 4.6 4.6 15.4M7 2.8l6 14.4M17.2 7 2.8 13', 1.5), 'var(--app-claude)')],
    codex: ['Codex', svg(line('M10 1.8 17 5.9v8.2L10 18.2 3 14.1V5.9z', 1.5) + line('M7 7.6 9.4 10 7 12.4M10.8 12.6h2.6', 1.5), 'var(--app-codex)')],
    opencode: ['OpenCode', svg(line('M4.5 2.8h11v14.4h-11z', 1.8) + fill('M7 9h6v5.5H7z'), 'var(--app-opencode)')],
    agy: ['Antigravity', svg(line('M3 17c1.6-1.2 2.6-7 4-10.500C7.8 4.400 8.7 3 10 3s2.200 1.400 3 3.500c1.4 3.500 2.4 9.300 4 10.500M6.500 12.500c2.2-1.6 4.800-1.6 7 0', 1.7), 'var(--app-agy)')],
    gemini: ['Gemini', svg(fill('M10 1.5c.6 4.8 3.7 7.9 8.5 8.5-4.8.6-7.9 3.7-8.5 8.5-.6-4.8-3.7-7.9-8.5-8.5 4.8-.6 7.9-3.7 8.5-8.5z'), 'var(--app-gemini)')],
    aider: ['Aider', svg(line('M3 16 8 4h1.5l5 12M5.3 11.5h6.8M16.5 8v8', 1.7), 'var(--app-aider)')],
    vim: ['Vim', svg(line('M3 4h4M11 4h6M5 4l4.2 12L16 4', 2), 'var(--app-vim)')],
    ssh: ['SSH', svg(line('M2.5 3.5h15v13h-15zM6 8l2.5 2L6 12M10.5 13h3.5', 1.5), 'var(--app-ssh)')],
    python: ['Python', svg(fill('M7 2.5h4.5A2.5 2.5 0 0 1 14 5v3.5H8A2.5 2.5 0 0 0 5.5 11v1.5H4A2 2 0 0 1 2 10.5V9a2 2 0 0 1 2-2h6V6H7z') + '<path style="fill:var(--app-python2)" d="M13 17.500H8.500A2.500 2.500 0 0 1 6 15v-3.500h6A2.500 2.500 0 0 0 14.500 9V7.500H16a2 2 0 0 1 2 2V11a2 2 0 0 1-2 2h-6v1h3z"/>', 'var(--app-python)')],
    node: ['Node.js', svg(line('M10 1.8 17 5.9v8.2L10 18.2 3 14.1V5.9z', 1.6) + line('M7.5 13V7.5l5 5V7', 1.4), 'var(--app-node)')],
    git: ['Git', svg(line('M10 2 18 10l-8 8-8-8z', 1.5) + line('M7.5 7.500l5 5M10 10v4', 1.4), 'var(--app-git)')],
    docker: ['Docker', svg(fill('M3 9h3v3H3zM7 9h3v3H7zM11 9h3v3h-3zM7 5h3v3H7zM11 5h3v3h-3z') + line('M2 13.5c2 3.5 11 4 14.500-2 1 .2 2-.2 2.500-1', 1.5), 'var(--app-docker)')],
    top: ['Monitor', svg(line('M4 16v-5M8 16V5M12 16V9M16 16V7', 2.2), 'var(--app-top)')],
    tmux: ['tmux', svg(line('M2.5 3.5h15v13h-15zM10 3.5v13M10 10h7.5', 1.5), 'var(--app-tmux)')],
    shell: ['Terminal', svg(line('M4 5.5 9 10l-5 4.500M10.5 15H16', 2), 'var(--app-shell)')],
    files: ['Files', svg(fill('M2 5.5A1.5 1.5 0 0 1 3.500 4h4l1.6 1.8h7.4A1.5 1.5 0 0 1 18 7.3v7.2a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 2 14.500z'), 'var(--app-files)')],
    vnc: ['Desktop', svg(line('M2.5 3.5h15v10h-15zM7 17h6M10 14v3', 1.6), 'var(--app-vnc)')],
    teams: ['Teams', svg(line('M7.5 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2.5 17v-1.500c0-2 2-3.500 5-3.500s5 1.500 5 3.500V17M14 9.5a2.3 2.3 0 1 0 0-4.6M14.5 12.3c2 .3 3.500 1.6 3.500 3.4V17', 1.5), 'var(--app-teams)')],
    supervisor: ['Supervisor', svg(line('M10 3.5c4.100 0 7 2.500 7 5.800s-2.900 5.800-7 5.800c-.7 0-1.400-.1-2-.2L4 17l.9-3.400C3.700 12.500 3 11 3 9.300 3 6 5.900 3.500 10 3.500zM7.200 9.300h.01M10 9.300h.01M12.800 9.300h.01', 1.6), 'var(--app-supervisor)')],
  };
  const ALIAS = { nvim: 'vim', vi: 'vim', htop: 'top', btop: 'top', mosh: 'ssh', python3: 'python', npm: 'node', pnpm: 'node', yarn: 'node' };
  const appKey = (name) => { const k = ALIAS[name] || name; return APPS[k] ? k : null; };
  const BUTTON = {
    roll: line('M4 4.500h12M6.500 12.500 10 9l3.500 3.500', 1.5),
    unroll: line('M4 4.500h12M6.500 9l3.500 3.500L13.500 9', 1.5),
    min: line('M5 10h10', 1.4),
    max: line('M5.500 5.500h9v9h-9z', 1.3),
    restore: line('M5 7.500h7.500V15H5zM7.500 7.500V5H15v7.500h-2.500', 1.3),
    close: line('M5.500 5.500l9 9M14.500 5.500l-9 9', 1.4),
    arrange: line('M3 3.500h6v13H3zM11.500 3.500H17v5.500h-5.500zM11.500 11.500H17v5h-5.500z', 1.5),
    gauge: line('M3.500 14.500a6.500 6.500 0 1 1 13 0M10 14.500 13 9.500', 1.5),
    out: line('M5 10h10', 1.6),
    in: line('M5 10h10M10 5v10', 1.6),
    fit: line('M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4M7 8h6v4H7z', 1.5),
    text: line('M5 6V4.500h10V6M10 4.500v11M8 15.500h4', 1.6),
    edit: line('M4 16l1-4L13.500 3.500l3 3L8 15zM12 5l3 3', 1.4),
    draw: line('M3 16.500c2.500-3 4 1 6.500-1M7.500 12.500l.7-2.800L15 3l2 2-6.800 6.700z', 1.4),
    trash: line('M4.500 6h11M8 6V4h4v2M6 6l.7 10h6.600L14 6', 1.4),
  };
  const icon = (name) => svg(BUTTON[name], 'currentColor');
  const SIZES = [['S', 24], ['M', 40], ['L', 72], ['XL', 128]]; // a text's height, in the desktop's own pixels
  const INKS = [0, 1, 2, 3, 4, 5].map((i) => `var(--ink-${i})`); // the theme's (theme.js)

  // ------------------------------------------------------------------ state
  const S = { on: false, wins: [], notes: [], picked: new Set(), geo: {}, z: 1, focus: null, apps: {}, seq: 0 };
  let usageBtn, desk, area, bar, barItems, preview, flyout, peek, assistEl, popup, menu, hint, ink, drawBtn;
  const pendingPanels = new Map(); // kind -> saved window, for panels reopened after a reload
  const restoring = new Set();     // panels being reopened in their old place
  const restoredPath = new Map();  // and, for Files, the folder each was showing
  let listed = false;

  const termWins = () => S.wins.filter((w) => w.kind === 'term');
  const winOfTab = (id) => S.wins.find((w) => w.kind === 'term' && w.tabId === id) || null;
  const winOfKind = (kind) => S.wins.find((w) => w.kind === kind) || null;
  const exists = (w) => w.kind !== 'term' || state.tabs.some((t) => t.id === w.tabId);
  const byTop = (list) => list.slice().sort((a, b) => b.z - a.z);
  const topWin = (filter = () => true) => byTop(S.wins.filter((w) => !w.min && filter(w)))[0] || null;
  const geoKey = (w) => (w.kind === 'term' ? w.gid : w.kind);

  function el(tag, cls, html) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html !== undefined) n.innerHTML = html;
    return n;
  }
  function button(cls, html, title, onclick) {
    const b = el('button', cls, html);
    b.type = 'button';
    if (title) { b.title = title; b.setAttribute('aria-label', title); }
    if (onclick) b.addEventListener('click', onclick);
    return b;
  }

  function appOf(w) {
    if (w.kind !== 'term') return baseKind(w.kind);
    return appKey(S.apps[w.tabId]) || 'shell';
  }
  function titleOf(w) {
    if (w.kind !== 'term') {
      // A Files window says which folder it shows.
      const folder = w.path && (w.path.split('/').pop() || '/');
      return folder ? `${PANEL_NAMES[w.kind]} · ${folder}` : PANEL_NAMES[w.kind];
    }
    return sessionLabel(w.tabId) || 'Terminal';
  }

  // ------------------------------------------------------------------ geometry
  const size = () => ({ W: area.clientWidth, H: area.clientHeight });

  // In the desktop's coordinates. A maximised or snapped window belongs to the "screen" whose top left is w.at: the
  // part of the desktop that was in view when it was put there.
  function rectOf(w, W = area.clientWidth, H = area.clientHeight) {
    let r;
    if (w.max) r = { x: w.at.x, y: w.at.y, w: W, h: H };
    else if (w.snap) {
      const s = w.snap;
      const x = Math.round(s.x * W), y = Math.round(s.y * H);
      r = { x: w.at.x + x, y: w.at.y + y, w: Math.round((s.x + s.w) * W) - x, h: Math.round((s.y + s.h) * H) - y };
    } else r = { x: w.x, y: w.y, w: Math.max(MIN[w.kind][0], w.w), h: Math.max(MIN[w.kind][1], w.h) };
    if (w.rolled) r = { ...r, h: HEAD };
    return r;
  }

  function paint(w, W, H) {
    const r = rectOf(w, W, H);
    Object.assign(w.el.style, { left: `${r.x - origin.x}px`, top: `${r.y - origin.y}px`, width: `${r.w}px`, height: `${r.h}px`, zIndex: w.z });
    w.el.hidden = w.min;
    w.el.classList.toggle('max', w.max);
    w.el.classList.toggle('snapped', !!w.snap);
    w.el.classList.toggle('rolled', w.rolled);
    w.body.classList.toggle('narrow', r.w < 640);
    const label = w.max ? 'restore' : 'max';
    if (w.maxBtn.dataset.icon !== label) {
      w.maxBtn.dataset.icon = label;
      w.maxBtn.innerHTML = icon(label);
      w.maxBtn.title = w.max ? 'Restore' : 'Maximise';
    }
    const roll = w.rolled ? 'unroll' : 'roll';
    if (w.rollBtn.dataset.icon !== roll) {
      w.rollBtn.dataset.icon = roll;
      w.rollBtn.innerHTML = icon(roll);
      w.rollBtn.title = w.rolled ? 'Unroll' : 'Roll up (or scroll up on the title bar)';
    }
  }

  function markFocus() {
    for (const w of S.wins) w.el.classList.toggle('focus', w === S.focus);
  }

  function raise(w) {
    if (w.still) setStill(w, false); // about to get the keyboard: its terminal must be there
    if (S.focus === w && w.z === S.z) return;
    if (w.z !== S.z) w.z = ++S.z;
    S.focus = w;
    if (w.culled) { w.culled = false; w.el.classList.remove('culled'); }
    renderers();
    if (S.z > 5000) { // z-indexes are kept small
      S.z = 0;
      for (const x of byTop(S.wins).reverse()) { x.z = ++S.z; x.el.style.zIndex = x.z; }
    }
    w.el.style.zIndex = w.z;
    markFocus();
    renderBar();
    save();
    if (w.kind === 'term') probe(w);
  }

  // Forward, and its terminal in use (the keyboard goes there).
  function front(w) {
    raise(w);
    if (w.kind === 'term' && !w.rolled && !w.min && exists(w)) use(w.tabId);
  }

  // A terminal taken by the desktop itself (a click in its window): the view stays where it is. One chosen outside
  // (sidebar) is brought into view.
  let quiet = false;
  function use(id) {
    quiet = true;
    try { activate(id); } finally { quiet = false; }
  }

  // A short slide into the new place (not while dragging).
  function animate(w) {
    w.el.classList.add('anim');
    clearTimeout(w.animTimer);
    w.animTimer = setTimeout(() => w.el.classList.remove('anim'), 220);
  }

  // ------------------------------------------------------------------ the canvas
  // The desktop goes on for ever in every direction and the area is a lens on it. Windows and texts live in the
  // desktop's own coordinates; `cam` is the point at the area's top left, and the zoom. At 100% and at rest the layer
  // that holds them has no transform at all, so terminals and panels behave as anywhere else; zoomed out, or while the
  // view moves, the layer is moved and scaled as one piece, with nothing laid out again. What is out of view is not
  // rendered.
  const cam = { x: 0, y: 0, z: 1 };
  let origin = { x: 0, y: 0 }; // the desktop point at the layer's own 0,0
  let goal = null;             // where a flight of the view is going
  let world, grid, guides, marquee, panSheet, labelBar, zoomBtn, lostBtn, capsPill;
  let flight = 0, settleTimer = null, panHeld = false;

  const view = () => goal || cam;
  const viewAt = () => ({ x: Math.round(view().x), y: Math.round(view().y) });
  const sameScreen = (a, b) => Math.abs(a.x - b.x) < 2 && Math.abs(a.y - b.y) < 2;
  const toWorld = (px, py) => ({ x: cam.x + px / cam.z, y: cam.y + py / cam.z });
  const toScreen = (r) => ({ x: (r.x - cam.x) * cam.z, y: (r.y - cam.y) * cam.z, w: r.w * cam.z, h: r.h * cam.z });
  const pointer = (e) => { const b = area.getBoundingClientRect(); return { px: e.clientX - b.left, py: e.clientY - b.top }; };
  const isBackground = (t) => t === area || t === world || t === grid || t === hint || hint.contains(t);
  const mod = (v, m) => ((v % m) + m) % m;

  function inView(r, margin = 80) {
    const { W, H } = size();
    const s = toScreen(r);
    return s.x < W + margin && s.x + s.w > -margin && s.y < H + margin && s.y + s.h > -margin;
  }
  // How much of it can be seen, of what could be.
  function seenShare(r) {
    const { W, H } = size();
    const s = toScreen(r);
    const ix = Math.max(0, Math.min(s.x + s.w, W) - Math.max(s.x, 0)), iy = Math.max(0, Math.min(s.y + s.h, H) - Math.max(s.y, 0));
    return (ix * iy) / Math.max(1, Math.min(s.w, W) * Math.min(s.h, H));
  }

  // Windows out of view are skipped by the browser (and their terminals are not drawn); the one with the keyboard stays.
  function cull() {
    if (!S.on) return;
    let changed = false, seen = false, any = false;
    for (const w of S.wins) {
      if (w.min) continue;
      any = true;
      const inside = inView(rectOf(w));
      if (inside) seen = true;
      const off = !inside && w !== S.focus;
      if (off !== w.culled) { w.culled = off; w.old = true; w.el.classList.toggle('culled', off); changed = true; } // its picture is of another time
    }
    for (const n of S.notes) {
      any = true;
      const off = !inView({ x: n.x, y: n.y, w: n.el.offsetWidth || 400, h: n.el.offsetHeight || 80 }, 300);
      if (!off) seen = true;
      if (off !== n.el.classList.contains('culled')) n.el.classList.toggle('culled', off);
    }
    if (ink.count()) {
      any = true;
      if (ink.cull()) seen = true;
    }
    lostBtn.hidden = !any || seen;
    return changed;
  }

  function paintBadge(w) {
    if (cam.z >= FAR || w.culled || w.min) return;
    const r = rectOf(w);
    // The same size on screen however far, but never wider than its window.
    w.badge.style.transform = `translate(-50%, -50%) scale(${Math.min(1 / cam.z, r.w / Math.max(1, w.badge.offsetWidth + 24))})`;
  }

  let paintedZ = 0;
  function showCamera(moving = false) {
    if (!S.on) return;
    const rest = !moving && cam.z === 1;
    // The view moves and stops on whole pixels of the screen, not of the page: at a browser zoom or display scale
    // other than 100% they differ, and text and borders would jump by a pixel as the layer's transform gives way to
    // positions.
    const dpr = window.devicePixelRatio || 1;
    const device = (v) => Math.round(v * dpr) / dpr;
    if (cam.z === 1) {
      cam.x = device(cam.x);
      cam.y = device(cam.y);
    }
    if (rest) {
      if (origin.x !== cam.x || origin.y !== cam.y) {
        origin = { x: cam.x, y: cam.y };
        for (const w of S.wins) { w.el.classList.remove('anim'); paint(w); }
        for (const n of S.notes) paintNote(n);
        ink.paint(origin);
      }
    }
    world.style.transform = rest ? '' : `translate3d(${device((origin.x - cam.x) * cam.z)}px, ${device((origin.y - cam.y) * cam.z)}px, 0) scale(${cam.z})`;
    world.classList.toggle('moving', moving);
    world.classList.toggle('far', cam.z < 1);
    world.classList.toggle('tiny', cam.z < FAR);
    let step = 28;
    while (step * cam.z < 18) step *= 2;
    const g = step * cam.z;
    grid.style.backgroundSize = `${g}px ${g}px`;
    grid.style.transform = `translate3d(${mod(120 - cam.x * cam.z, g)}px, ${mod(120 - cam.y * cam.z, g)}px, 0)`;
    if (moving) { closeAssist(); hideFlyout(); hidePopup(); }
    // Dragging moves the view only: what depends on the zoom is left alone.
    if (cull() || cam.z !== paintedZ || !moving) {
      paintedZ = cam.z;
      for (const w of S.wins) paintBadge(w);
      for (const n of S.notes) scaleNote(n);
      renderers();
    }
    placeLabelBar();
    ink.camera();
    zoomBtn.textContent = `${Math.round(cam.z * 100)}%`;
  }

  function settle(ms = 160) {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { showCamera(false); save(); }, ms);
  }

  function stopFlight() {
    cancelAnimationFrame(flight);
    goal = null;
  }

  function flyCamera(to, ms = 260) {
    stopFlight();
    to = { x: Math.round(to.x), y: Math.round(to.y), z: clamp(to.z, MIN_Z, 1) };
    const from = { ...cam };
    const arrive = () => { goal = null; Object.assign(cam, to); showCamera(false); save(); };
    if (!ms || matchMedia('(prefers-reduced-motion: reduce)').matches) { arrive(); return; }
    goal = to;
    const { W, H } = size();
    const t0 = performance.now();
    const step = (t) => {
      const k = clamp((t - t0) / ms, 0, 1), e = 1 - (1 - k) ** 3;
      if (k >= 1) { arrive(); return; }
      // The zoom by its ratio, the middle of the view in a straight line.
      const z = from.z * (to.z / from.z) ** e;
      const cx = from.x + W / 2 / from.z + (to.x + W / 2 / to.z - from.x - W / 2 / from.z) * e;
      const cy = from.y + H / 2 / from.z + (to.y + H / 2 / to.z - from.y - H / 2 / from.z) * e;
      Object.assign(cam, { x: cx - W / 2 / z, y: cy - H / 2 / z, z });
      showCamera(true);
      flight = requestAnimationFrame(step);
    };
    flight = requestAnimationFrame(step);
  }

  // Zoom around a point of the area (its middle unless given).
  function zoomAt(z, px, py) {
    z = clamp(z, MIN_Z, 1);
    if (z > 0.97) z = 1;
    const p = toWorld(px, py);
    Object.assign(cam, { x: p.x - px / z, y: p.y - py / z, z });
  }
  function zoomTo(z) {
    const { W, H } = size();
    const v = view();
    z = clamp(z, MIN_Z, 1);
    if (z > 0.97) z = 1;
    flyCamera({ x: v.x + W / v.z / 2 - W / z / 2, y: v.y + H / v.z / 2 - H / z / 2, z }, 180);
  }

  function frameOf(rects, pad = 60, max = 1) {
    const { W, H } = size();
    const x0 = Math.min(...rects.map((r) => r.x)), y0 = Math.min(...rects.map((r) => r.y));
    const x1 = Math.max(...rects.map((r) => r.x + r.w)), y1 = Math.max(...rects.map((r) => r.y + r.h));
    const z = clamp(Math.min(W / (x1 - x0 + 2 * pad), H / (y1 - y0 + 2 * pad)), MIN_Z, max);
    return { x: (x0 + x1) / 2 - W / z / 2, y: (y0 + y1) / 2 - H / z / 2, z };
  }
  const noteRect = (n) => ({ x: n.x, y: n.y, w: n.el.offsetWidth || n.size * 6, h: n.el.offsetHeight || n.size * 1.4 });
  const everything = () => [...S.wins.filter((w) => !w.min).map((w) => rectOf(w)), ...S.notes.map(noteRect), ...ink.rects()];
  function fitAll() {
    const rects = everything();
    if (rects.length) flyCamera(frameOf(rects), 320);
  }

  // A text and the windows that stand together with it: whatever is within reach of it, or of one already taken.
  function goToBlock(n) {
    const REACH = 140;
    const close = (a, b) => a.x < b.x + b.w + REACH && b.x < a.x + a.w + REACH && a.y < b.y + b.h + REACH && b.y < a.y + a.h + REACH;
    const block = [noteRect(n)];
    let rest = [...S.wins.filter((w) => !w.min).map((w) => rectOf(w)), ...ink.rects()];
    for (let grew = true; grew;) {
      const joined = rest.filter((r) => block.some((b) => close(r, b)));
      grew = joined.length > 0;
      block.push(...joined);
      rest = rest.filter((r) => !joined.includes(r));
    }
    flyCamera(frameOf(block, 40), 320);
  }

  // The window at 100%: the screen it is arranged on, or in the middle of the view.
  function workView(w) {
    const { W, H } = size();
    if (w.max || w.snap) return { x: w.at.x, y: w.at.y, z: 1 };
    const r = rectOf(w);
    return { x: r.w > W ? r.x - 16 : r.x + r.w / 2 - W / 2, y: r.h > H ? r.y - 16 : r.y + r.h / 2 - H / 2, z: 1 };
  }
  function flyTo(w) {
    raise(w);
    flyCamera(workView(w));
  }
  const workAt = (w) => flyCamera(workView(w), 0);

  // Bring a chosen window into view; one that is already there stays put.
  function reveal(w) {
    if (!S.on || w.min) return;
    const { W, H } = size();
    if (!W || !H) return;
    const v = view();
    if (v.z < 1) { flyCamera(workView(w)); return; }
    const r = rectOf(w);
    const x = r.x - v.x, y = r.y - v.y;
    const ix = Math.max(0, Math.min(x + r.w, W) - Math.max(x, 0)), iy = Math.max(0, Math.min(y + r.h, H) - Math.max(y, 0));
    if (y > -8 && y < H - HEAD && ix * iy > 0.6 * Math.min(r.w, W) * Math.min(r.h, H)) return;
    flyCamera(workView(w));
  }

  // ---- aligning with other windows, zoomed out
  const others = (skip) => S.wins.filter((w) => !w.min && !w.culled && !skip.includes(w)).map((w) => rectOf(w));
  function showGuides(x = null, y = null) {
    guides[0].hidden = x === null;
    guides[1].hidden = y === null;
    if (x !== null) guides[0].style.left = `${(x - cam.x) * cam.z}px`;
    if (y !== null) guides[1].style.top = `${(y - cam.y) * cam.z}px`;
  }
  // The nearest of the offsets that would put an edge on another's edge (or a gap away from it).
  function nearest(edges, lines) {
    let best = null;
    for (const mine of edges) {
      for (const [mineSide, line] of lines) {
        if (mine.side !== mineSide) continue;
        const d = line - mine.v;
        if (Math.abs(d) <= 9 / cam.z && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, line };
      }
    }
    return best;
  }
  const linesX = (rects) => rects.flatMap((o) => [['a', o.x], ['a', o.x + o.w + GAP], ['b', o.x + o.w], ['b', o.x - GAP]]);
  const linesY = (rects) => rects.flatMap((o) => [['a', o.y], ['a', o.y + o.h + GAP], ['b', o.y + o.h], ['b', o.y - GAP]]);
  function magnet(r, skip) {
    const near = others(skip);
    const bx = nearest([{ side: 'a', v: r.x }, { side: 'b', v: r.x + r.w }], linesX(near));
    const by = nearest([{ side: 'a', v: r.y }, { side: 'b', v: r.y + r.h }], linesY(near));
    showGuides(bx ? bx.line : null, by ? by.line : null);
    return { x: r.x + (bx ? bx.d : 0), y: r.y + (by ? by.d : 0) };
  }
  // The edges being resized: x left, r right, y top, b bottom (null: not being dragged).
  function magnetEdges(w, e) {
    const near = others([w]);
    const one = (v, side, lines) => (v === null ? null : nearest([{ side, v }], lines));
    const x = one(e.x, 'a', linesX(near)), r = one(e.r, 'b', linesX(near)), y = one(e.y, 'a', linesY(near)), b = one(e.b, 'b', linesY(near));
    showGuides(x ? x.line : r ? r.line : null, y ? y.line : b ? b.line : null);
    const out = (v, hit) => (v === null ? null : v + (hit ? hit.d : 0));
    return { x: out(e.x, x), r: out(e.r, r), y: out(e.y, y), b: out(e.b, b) };
  }

  // ---- moving the view, picking several, the wheel
  function startPan(e, onClick) {
    e.preventDefault();
    stopFlight();
    closeAssist();
    hideMenu();
    const sx = e.clientX, sy = e.clientY;
    const from = { x: cam.x, y: cam.y };
    let moved = false;
    gesture(area, e, 'grabbing', (ev) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
      moved = true;
      cam.x = from.x - (ev.clientX - sx) / cam.z;
      cam.y = from.y - (ev.clientY - sy) / cam.z;
      showCamera(true);
    }, () => {
      showCamera(false); // it may have stopped a flight half way
      if (moved) save();
      else if (onClick) onClick();
    });
  }

  function pick(items) {
    if (!items.length && !S.picked.size) return;
    S.picked = new Set(items);
    for (const x of [...S.wins, ...S.notes, ...ink.shapes()]) x.el.classList.toggle('picked', S.picked.has(x));
    placeLabelBar();
  }

  // Shift and drag on the background: a box; what it touches is picked and then moves as one.
  function startMarquee(e) {
    e.preventDefault();
    const from = pointer(e);
    gesture(area, e, 'crosshair', (ev) => {
      const to = pointer(ev);
      const box = { x: Math.min(from.px, to.px), y: Math.min(from.py, to.py), w: Math.abs(to.px - from.px), h: Math.abs(to.py - from.py) };
      marquee.hidden = false;
      Object.assign(marquee.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` });
      const touches = (r) => { const s = toScreen(r); return s.x < box.x + box.w && s.x + s.w > box.x && s.y < box.y + box.h && s.y + s.h > box.y; };
      // A drawing only when the box holds the whole of it: one that frames a block is not picked from inside.
      const holds = (r) => { const s = toScreen(r); return s.x >= box.x && s.x + s.w <= box.x + box.w && s.y >= box.y && s.y + s.h <= box.y + box.h; };
      pick([...S.wins.filter((w) => !w.min && touches(rectOf(w))), ...S.notes.filter((n) => touches(noteRect(n))), ...ink.shapes().filter((s) => holds(s.box))]);
    }, () => { marquee.hidden = true; });
  }

  // What is picked keeps its arrangement: screens move along, so snapped windows stay snapped.
  function startGroupMove(e, onClick) {
    const sx = e.clientX, sy = e.clientY;
    const items = [...S.picked].map((x) => ({ x, at: x.at ? { ...x.at } : null, px: x.x, py: x.y, d: x.ink ? x.d : null }));
    const drawn = ink.records();
    let moved = false;
    closeAssist();
    hidePopup();
    gesture(e.target, e, 'move', (ev) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
      moved = true;
      const dx = Math.round((ev.clientX - sx) / cam.z), dy = Math.round((ev.clientY - sy) / cam.z);
      for (const it of items) {
        if (it.d) { ink.place(it.x, it.d, dx, dy); continue; }
        it.x.x = it.px + dx;
        it.x.y = it.py + dy;
        if (it.at) { it.x.at = { x: it.at.x + dx, y: it.at.y + dy }; it.x.el.classList.remove('anim'); paint(it.x); }
        else paintNote(it.x);
      }
      placeLabelBar();
    }, (ev, cancelled) => {
      if (cancelled) for (const it of items) {
        if (it.d) { ink.place(it.x, it.d, 0, 0); continue; }
        it.x.x = it.px; it.x.y = it.py; if (it.at) it.x.at = it.at; else paintNote(it.x);
      }
      if (!moved) { if (onClick) onClick(); return; }
      if (!cancelled && items.some((it) => it.d)) ink.checkpoint(drawn);
      commit({ focus: true });
      showCamera(false);
    });
  }

  function holdPan(on) {
    if (panHeld === on) return;
    panHeld = on;
    panSheet.hidden = !on;
  }
  function showCaps(e) {
    if (capsPill && e.getModifierState) capsPill.hidden = !e.getModifierState('CapsLock');
  }

  function bindCanvas() {
    // Caps Lock held: a sheet over everything, and dragging moves the view.
    panSheet.addEventListener('pointerdown', (e) => { if (e.button === 0) startPan(e); });
    window.addEventListener('keyup', (e) => {
      if (S.on) showCaps(e);
      if (e.code === 'CapsLock') holdPan(false);
    }, true);
    window.addEventListener('blur', () => holdPan(false));
    bindMiddle();
    // The background drags the view (Shift: picks).
    area.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !isBackground(e.target)) return;
      if (e.shiftKey) { startMarquee(e); return; }
      // The keyboard leaves a text being written.
      if (document.activeElement?.closest?.('.desk-label')) document.activeElement.blur();
      startPan(e, () => pick([]));
    });
    area.addEventListener('dblclick', (e) => {
      if (!isBackground(e.target)) return;
      const { px, py } = pointer(e);
      const p = toWorld(px, py), s = ink.hit(p);
      if (s) ink.enter({ pick: s });
      else addNote(p);
    });
    // Ctrl+wheel (and pinching) zooms; over the background, or zoomed out, the wheel moves the view.
    area.addEventListener('wheel', (e) => {
      const zooming = e.ctrlKey || e.metaKey || panHeld;
      if (!zooming && !(cam.z < 1 || isBackground(e.target) || ink.owns(e.target))) return;
      if (!zooming && e.target.closest('.snapfly, .assist, .usage')) return;
      e.preventDefault();
      e.stopPropagation();
      stopFlight();
      const unit = e.deltaMode === 1 ? 32 : 1;
      if (zooming) {
        const { px, py } = pointer(e);
        zoomAt(cam.z * Math.exp(-clamp((e.deltaY || e.deltaX) * unit, -120, 120) * 0.0022), px, py);
      } else {
        cam.x += (e.shiftKey ? e.deltaY : e.deltaX) * unit / cam.z;
        cam.y += (e.shiftKey ? 0 : e.deltaY) * unit / cam.z;
      }
      showCamera(true);
      settle();
    }, { passive: false, capture: true });
  }

  // The middle button drags the view from anywhere in the page: over a terminal (and what runs in it), a panel, a
  // title bar, the taskbar or the sidebar. Pressed and let go without dragging, it does what it did there (paste in a
  // terminal, close a tab).
  function bindMiddle() {
    let drag = null;    // the press being followed; `from` once it has moved
    let dragged = false; // the events that follow a drag's release are swallowed
    const move = () => {
      if (!drag || !drag.from) return;
      drag.frame = 0;
      cam.x = drag.from.x - (drag.x - drag.sx) / cam.z;
      cam.y = drag.from.y - (drag.y - drag.sy) / cam.z;
      showCamera(true);
    };
    const stop = () => {
      if (!drag) return;
      cancelAnimationFrame(drag.frame);
      if (drag.from) {
        move();
        document.body.classList.remove('desk-busy');
        document.body.style.cursor = '';
        showCamera(false);
        save();
        setTimeout(() => { dragged = false; }, 0);
      }
      drag = null;
    };
    const eat = (e) => { e.preventDefault(); e.stopPropagation(); };
    const on = (type, fn) => window.addEventListener(type, fn, true);
    on('pointerdown', (e) => {
      if (!S.on || e.button !== 1 || e.pointerType !== 'mouse' || document.body.classList.contains('desk-busy')) return;
      e.stopPropagation();
      dragged = false;
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, from: null, frame: 0 };
    });
    on('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!(e.buttons & 4)) { stop(); return; }
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (!drag.from) {
        if (Math.hypot(drag.x - drag.sx, drag.y - drag.sy) < 4) return;
        stopFlight();
        closeAssist();
        hidePopup();
        hideMenu();
        drag.from = { x: cam.x, y: cam.y };
        dragged = true;
        try { area.setPointerCapture(e.pointerId); } catch { /* the pointer is already up */ }
        document.body.classList.add('desk-busy');
        document.body.style.cursor = 'grabbing';
      }
      e.stopPropagation();
      if (!drag.frame) drag.frame = requestAnimationFrame(move);
    });
    on('pointerup', (e) => { if (drag && e.pointerId === drag.id && e.button === 1) stop(); });
    on('pointercancel', (e) => { if (drag && e.pointerId === drag.id) stop(); });
    window.addEventListener('blur', stop);
    // No autoscroll, no change of focus, nothing sent to a program that follows the mouse.
    on('mousedown', (e) => { if (S.on && e.button === 1) eat(e); });
    on('mouseup', (e) => { if (e.button === 1 && dragged) eat(e); }); // or the browser pastes the selection
    on('auxclick', (e) => { if (e.button === 1 && dragged) eat(e); });
  }

  // ------------------------------------------------------------------ texts on the desktop
  function paintNote(n) {
    n.el.style.left = `${n.x - origin.x}px`;
    n.el.style.top = `${n.y - origin.y}px`;
    n.el.style.fontSize = `${n.size}px`;
    n.el.style.color = INKS[n.ink % INKS.length];
    scaleNote(n);
  }
  // Far away, a text keeps a readable size (it grows upwards, away from what it names).
  function scaleNote(n) {
    const k = 14 / (n.size * cam.z);
    n.el.style.transform = k > 1 ? `scale(${k})` : '';
  }

  function createNote(x, y, text = '', size = 40, ink = 0) {
    const n = { x, y, text, size, ink, el: el('div', 'desk-label') };
    n.el.tabIndex = 0;
    n.body = el('div', 'dl-text');
    n.body.textContent = text;
    n.el.append(n.body);
    n.el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || n.body.isContentEditable) return;
      e.preventDefault();
      e.stopPropagation();
      if (!S.picked.has(n)) pick([n]);
      n.el.focus({ preventScroll: true });
      startGroupMove(e);
    });
    n.el.addEventListener('dblclick', (e) => { e.stopPropagation(); editNote(n); });
    n.el.addEventListener('keydown', (e) => {
      if (n.body.isContentEditable) {
        // Writing: nothing of this reaches the shortcuts of the page.
        e.stopPropagation();
        if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); n.body.blur(); }
      } else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeNote(n); }
      else if (e.key === 'Enter') { e.preventDefault(); editNote(n); }
    });
    n.body.addEventListener('blur', () => {
      if (!n.body.isContentEditable) return;
      n.body.contentEditable = 'false';
      n.text = n.body.innerText.replace(/\n+$/, '').trim().slice(0, 500);
      if (!n.text) removeNote(n);
      else { n.body.textContent = n.text; save(); cull(); renderBar(); placeLabelBar(); }
    });
    S.notes.push(n);
    world.append(n.el);
    paintNote(n);
    return n;
  }

  function editNote(n) {
    pick([n]);
    n.body.contentEditable = 'plaintext-only';
    n.body.focus({ preventScroll: true });
    getSelection().selectAllChildren(n.body);
  }

  // At the given point of the desktop, or near the top of the view; sized to read well from where the view is.
  function addNote(at = null, colour = 0) {
    if (!S.on) return;
    const { W } = size();
    const want = 30 / cam.z;
    const px = SIZES.reduce((a, [, v]) => (Math.abs(v - want) < Math.abs(a - want) ? v : a), SIZES[0][1]);
    const p = at || toWorld(W / 2 - 100, 28);
    const n = createNote(Math.round(p.x), Math.round(at ? p.y - px * 0.6 : p.y), '', px, colour);
    hint.hidden = true;
    editNote(n);
  }

  function removeNote(n) {
    const i = S.notes.indexOf(n);
    if (i < 0) return;
    S.notes.splice(i, 1);
    S.picked.delete(n);
    n.el.remove();
    placeLabelBar();
    save();
    cull();
    barKey = null;
    renderBar();
  }

  // The bar over the one picked text: size, ink, the block around it, edit, delete.
  const oneNote = () => { const [n] = S.picked; return S.picked.size === 1 && n && n.body ? n : null; };
  function buildLabelBar() {
    labelBar = el('div', 'desk-labelbar');
    labelBar.hidden = true;
    const change = (f) => () => { const n = oneNote(); if (n) { f(n); paintNote(n); placeLabelBar(); save(); } };
    for (const [name, px] of SIZES) labelBar.append(button('lb-size', name, `Text size ${name}`, change((n) => { n.size = px; })));
    INKS.forEach((c, i) => {
      const b = button('lb-ink', '', `Colour ${i + 1}`, change((n) => { n.ink = i; }));
      b.style.background = c;
      labelBar.append(b);
    });
    labelBar.append(
      button('lb-act', icon('fit'), 'Show this block (the text and the windows around it)', () => { const n = oneNote(); if (n) goToBlock(n); }),
      button('lb-act', icon('edit'), 'Edit the text (double-click)', () => { const n = oneNote(); if (n) editNote(n); }),
      button('lb-act', icon('trash'), 'Delete the text (Delete)', () => { const n = oneNote(); if (n) removeNote(n); }),
    );
    // Pressing it must not take the keyboard from the text being written.
    labelBar.addEventListener('pointerdown', (e) => e.preventDefault());
  }
  function placeLabelBar() {
    const n = oneNote();
    labelBar.hidden = !n || !S.on;
    if (labelBar.hidden) return;
    const { W, H } = size();
    const r = n.el.getBoundingClientRect(), box = area.getBoundingClientRect();
    const top = r.top - box.top - labelBar.offsetHeight - 8;
    labelBar.style.left = `${clamp(r.left - box.left, 6, Math.max(6, W - labelBar.offsetWidth - 6))}px`;
    labelBar.style.top = `${clamp(top < 6 ? r.bottom - box.top + 8 : top, 6, Math.max(6, H - labelBar.offsetHeight - 6))}px`;
  }

  // ------------------------------------------------------------------ keeping the desktop
  // Each window keeps its own desktop in the browser (winStorage). The server keeps a copy too, in a file in the
  // account's home (through the Files API), so it is there from another browser or address and after the browser's
  // data is cleared. Earlier arrangements are kept beside it and can be brought back.
  const STORE_DIR = '~/.agent-warehouse';
  const STORE = `desktop-${location.port || 443}.json`;
  const PAST = `desktop-${location.port || 443}.history.json`;
  const KEEP_PAST = 100, PAST_EVERY = 10 * 60 * 1000, PAST_AFTER_LOSS = 60 * 1000;

  let savedAt = 0;      // when the user last changed the desktop this window holds
  let lastData = '';    // what this window last kept: unchanged, it is not written again, so a window left open does
                        // not put an old desktop back over a newer one
  let touched = 0;      // the last thing the user did in this window
  let synced = false;   // nothing is sent before the server's copy has been read
  let unsent = null, sendTimer = null, sending = Promise.resolve();
  let keepNext = false; // before Tile and the like: keep what there is, however recent the last copy
  let inStore = null;   // the arrangement this window last saw in the server's copy

  function deskData() {
    const wins = S.wins.map(savedWin);
    for (const w of pendingPanels.values()) wins.push(w);
    const v = view();
    const notes = S.notes.filter((n) => n.text).map((n) => ({ x: Math.round(n.x), y: Math.round(n.y), t: n.text, s: n.size, c: n.ink }));
    return { on: S.on || S.wanted === true, wins, geo: S.geo, notes, draw: ink.data(), cam: [v.x, v.y, v.z] };
  }
  // What is where, leaving out the view and the order in front: what "a different arrangement" means.
  const arrangement = (d) => JSON.stringify([(d.wins || []).map((w) => [w.k, w.t, w.r, w.a, w.s, w.m, w.n, w.u]).sort((a, b) => String(a).localeCompare(String(b))), d.notes || [], ...(d.draw?.length ? [d.draw] : [])]);
  const howMany = (d) => (d.wins?.length || 0) + (d.notes?.length || 0) + (d.draw?.length || 0);

  let saveTimer = null;
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const data = deskData();
    const text = JSON.stringify(data);
    if (text === lastData) return;
    lastData = text;
    // Changes the user did not make here (a terminal closed elsewhere) stay with this window.
    if (Date.now() - touched > 30000) {
      try { sessionStorage.setItem('wt.desk', JSON.stringify({ ...data, at: savedAt })); } catch { /* private mode */ }
      return;
    }
    savedAt = Date.now();
    winStorage('wt.desk', JSON.stringify({ ...data, at: savedAt }));
    unsent = { at: savedAt, desk: data };
    sendSoon();
  }

  async function files(method, url, body, keepalive = false) {
    const res = await fetch(`/api/files${url}`, { method, cache: 'no-store', keepalive, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return res.json();
  }
  // What a file of the store holds; null if there is none. Fails if the server cannot be asked.
  async function readStore(name) {
    let r;
    try { r = await files('GET', `/read?path=${encodeURIComponent(`${STORE_DIR}/${name}`)}`); }
    catch (err) { if (err.status === 404) return null; throw err; }
    try { return JSON.parse(r.text); } catch { return null; }
  }
  const putBody = (name, value) => ({ path: `${STORE_DIR}/${name}`, content: JSON.stringify(value), force: true });
  async function writeStore(name, value) {
    try { await files('PUT', '/write', putBody(name, value)); return; }
    catch (err) { if (err.status !== 404) throw err; }
    await files('POST', '/mkdir', { dir: '~', name: STORE_DIR.slice(2) }).catch(() => {});
    await files('POST', '/mkfile', { dir: STORE_DIR, name }).catch(() => {});
    await files('PUT', '/write', putBody(name, value));
  }

  async function readPast() {
    const list = await readStore(PAST);
    return Array.isArray(list) ? list.filter((p) => p && p.desk) : [];
  }
  // `every`: how long ago the newest copy must be for another one to be worth keeping (0: always).
  async function keepPast(entry, every) {
    const past = await readPast();
    const same = arrangement(entry.desk);
    if (!howMany(entry.desk) || past.some((p) => arrangement(p.desk) === same)) return;
    if (every && past.length && Date.now() - past[0].kept < every) return;
    past.unshift({ at: entry.at || Date.now(), kept: Date.now(), desk: { ...entry.desk, geo: {} } });
    past.length = Math.min(past.length, KEEP_PAST);
    while (past.length > 1 && JSON.stringify(past).length > 700000) {
      // Drawings are the bulk of it: older copies give theirs up before whole arrangements are dropped. (One without
      // drawings, brought back, leaves those on screen as they are.)
      const old = past.slice(5).reverse().find((p) => p.desk.draw);
      if (old) delete old.desk.draw;
      else past.pop();
    }
    await writeStore(PAST, past);
  }

  function sendSoon(ms = 1500) {
    clearTimeout(sendTimer);
    sendTimer = setTimeout(flush, ms);
  }
  function flush() {
    clearTimeout(sendTimer);
    if (!synced || !unsent) return sending;
    const next = unsent, keep = keepNext;
    unsent = null;
    keepNext = false;
    sending = sending.then(async () => {
      const old = await readStore(STORE);
      if (old?.desk && arrangement(old.desk) !== arrangement(next.desk)) {
        // What another window left there is always kept; this window's own steps only now and then.
        const theirs = arrangement(old.desk) !== inStore;
        await keepPast(old, keep || theirs ? 0 : howMany(next.desk) < howMany(old.desk) ? PAST_AFTER_LOSS : PAST_EVERY);
      }
      await writeStore(STORE, next);
      inStore = arrangement(next.desk);
    }).catch(() => {
      unsent ||= next;
      keepNext ||= keep;
      sendSoon(15000);
    });
    return sending;
  }

  // At start: a window with no desktop of its own takes the server's if that is newer than the browser's; one with its
  // own keeps it, and it is added to the earlier arrangements if the server's is another.
  async function syncStore(own, local) {
    let remote;
    try { remote = await readStore(STORE); }
    catch (err) {
      if (err.status !== 401 && err.status !== 403) setTimeout(() => syncStore(own, local), 15000);
      return;
    }
    try {
      const mine = deskData();
      if (remote?.desk) {
        inStore = arrangement(remote.desk);
        if (!own && !unsent && (remote.at || 0) > (local?.at || 0)) replaceDesk(remote.desk, remote.at);
        else if (howMany(mine) && arrangement(mine) !== arrangement(remote.desk)) await keepPast({ at: savedAt, desk: mine }, 0);
      } else if (howMany(mine)) unsent ||= { at: savedAt || Date.now(), desk: mine };
    } catch { /* the next change tries again */ }
    synced = true;
    flush();
  }

  // Puts another desktop in the place of the one this window holds.
  function replaceDesk(data, at = Date.now()) {
    pick([]);
    closeAssist();
    hidePopup();
    for (const n of S.notes) n.el.remove();
    S.notes = [];
    for (const w of [...termWins()]) remove(w);
    const open = S.wins.slice(); // the panels
    pendingPanels.clear();
    const on = readDesk({ ...data, geo: { ...S.geo, ...data.geo } });
    for (const w of open) {
      const d = pendingPanels.get(w.kind);
      if (!d) { close(w); continue; }
      pendingPanels.delete(w.kind);
      if (d.p && d.p !== w.path) panelApi(w.kind).open(null, { at: d.p, quiet: true });
      Object.assign(w, { x: d.r[0], y: d.r[1], w: d.r[2], h: d.r[3], at: atOf(d), snap: d.s, max: !!d.m, min: !!d.n, rolled: !!d.u });
    }
    savedAt = at;
    if (!S.on) S.wanted = on;
    if (!S.on && on && !mobile.matches) enable({ fromSplit: false });
    if (S.on) {
      if (listed) { reopenPanels(); onList(); }
      showCamera(false);
      commit({ focus: true, delay: 30 });
    }
    lastData = JSON.stringify(deskData());
    winStorage('wt.desk', JSON.stringify({ ...deskData(), at }));
  }

  async function showPast(x, y) {
    let past;
    try { await flush(); past = await readPast(); }
    catch { toast('The earlier layouts could not be read.'); return; }
    const two = (n) => String(n).padStart(2, '0');
    const now = arrangement(deskData());
    const items = past.filter((p) => arrangement(p.desk) !== now).slice(0, 24).map((p) => {
      const d = new Date(p.at);
      const wins = p.desk.wins?.length || 0, texts = p.desk.notes || [], drawn = p.desk.draw?.length || 0;
      const names = texts.map((n) => String(n.t).split('\n')[0]).join(', ').slice(0, 40);
      const label = `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())} · ${wins} window${wins === 1 ? '' : 's'}${drawn ? ` · ${drawn} drawn` : ''}${names ? ` · ${names}` : ''}`;
      return [label, () => bringBack(p)];
    });
    if (!items.length) { toast('No earlier layout yet: they are kept as you change the desktop.'); return; }
    openMenu(items, x, y);
  }
  function bringBack(p) {
    touched = Date.now();
    const keep = deskData(); // what is on screen now stays available
    sending = sending.then(() => keepPast({ at: Date.now(), desk: keep }, 0)).catch(() => {});
    replaceDesk({ ...p.desk, on: true });
    lastData = '';
    saveNow();
  }
  const savedWin = (w) => ({ k: w.kind, t: w.tabId, g: w.gid, p: w.path, r: [w.x, w.y, w.w, w.h].map(Math.round), a: [w.at.x, w.at.y], s: w.snap, m: w.max, n: w.min, u: w.rolled, z: w.z });
  function save() { if (!saveTimer) saveTimer = setTimeout(saveNow, 200); }

  let fitTimer = null;
  function fitSoon(ms = 0) {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(fitActive, ms);
  }

  // After a window changed: place everything, the terminals, the taskbar; then size the terminals.
  function commit({ focus = false, delay = 200 } = {}) {
    applyLayout(); // calls apply()
    renderTabs();  // calls sync()
    save();
    fitSoon(delay);
    if (focus && S.focus && S.focus.kind === 'term' && !S.focus.min && !S.focus.rolled) focusActive();
  }

  // The terminals into the windows that show them (app.js's applyLayout).
  function apply() {
    if (!S.on) return;
    const { W, H } = size();
    if (!W || !H) return;
    const shown = new Map();
    for (const w of S.wins) {
      paint(w, W, H);
      if (w.kind === 'term' && !w.min && !w.rolled && exists(w)) shown.set(w.tabId, w);
    }
    for (const [id, v] of state.views) {
      if (shown.has(id)) continue;
      if (v.el.classList.contains('visible')) { rememberSeen(id); v.el.classList.remove('visible'); }
      const parent = v.el.parentElement;
      if (parent !== termsEl && !S.wins.some((w) => w.tabId === id && w.body === parent)) termsEl.append(v.el);
    }
    for (const [id, w] of shown) {
      let v = state.views.get(id);
      if (!v) v = createView(id);
      if (!v.attached) attachView(v);
      if (v.el.parentElement !== w.body) { v.el.style.cssText = ''; w.body.append(v.el); }
      if (!v.el.classList.contains('visible')) { v.el.classList.add('visible'); state.activity.delete(id); probe(w); }
    }
    cull();
    renderers();
  }

  // ------------------------------------------------------------------ how each terminal is drawn
  // Live (with a GPU renderer) only where that is worth it: in view, near enough to read, at most GL_MAX of them. The
  // others show a picture of their screen, drawn again when they print. A renderer is made only while the view is at
  // rest (making one takes long enough to freeze a drag) and kept until another needs its place: browsers allow about
  // 16 and drop the oldest past that.
  let glTimer = null, useSeq = 0;
  const viewOf = (w) => state.views.get(w.tabId);
  const needsRenderer = (w) => { const v = viewOf(w); return !!v && !v.webgl && !v.plainRenderer && !v.noGl; };
  const busy = () => !!goal || world.classList.contains('moving') || document.body.classList.contains('desk-busy');

  function liveWins() {
    const seen = byTop(termWins().filter((w) => !w.min && !w.rolled && !w.culled && exists(w)));
    const front = seen.includes(S.focus) ? S.focus : null;
    if (cam.z < FAR) return new Set(front ? [front] : []);
    return new Set((front ? [front, ...seen.filter((w) => w !== front)] : seen).slice(0, GL_MAX));
  }

  function renderers() {
    if (!S.on) return;
    clearTimeout(glTimer);
    const live = liveWins();
    for (const w of termWins()) {
      const v = viewOf(w);
      if (live.has(w) && v) v.usedAt = ++useSeq;
      // The front one has the keyboard: it is live even while its renderer is still to be made.
      setStill(w, !(live.has(w) && (w === S.focus || !needsRenderer(w))));
    }
    // The one with the keyboard gets its renderer at once: drawn without it, its letters sit a little apart.
    const front = S.focus && live.has(S.focus) && needsRenderer(S.focus) && !busy();
    if (front) makeRenderer(S.focus, live);
    if ([...live].some(needsRenderer)) glTimer = setTimeout(makeRenderers, 120);
  }

  // A renderer for this window, taking the place of the one unused for longest if there is no room.
  function makeRenderer(w, live) {
    const v = viewOf(w);
    const loaded = [...state.views.values()].filter((x) => x.webgl);
    if (loaded.length >= GL_MAX) {
      const keep = new Set([...live].map(viewOf));
      const old = loaded.filter((x) => !keep.has(x)).sort((a, b) => (a.usedAt || 0) - (b.usedAt || 0));
      for (const x of old.slice(0, loaded.length - GL_MAX + 1)) setWebgl(x, false);
    }
    setWebgl(v, true);
    if (!v.webgl && !v.plainRenderer) v.noGl = true; // no GPU to be had: the plain renderer draws it
    setStill(w, false);
  }

  // One at a time, so the page keeps answering.
  function makeRenderers() {
    if (!S.on) return;
    if (busy()) { glTimer = setTimeout(makeRenderers, 200); return; }
    const live = liveWins();
    const w = [...live].find(needsRenderer);
    if (!w) return;
    makeRenderer(w, live);
    glTimer = setTimeout(makeRenderers, 30);
  }

  // No frame may show neither: a terminal is hidden once its picture is there, and the picture leaves once the
  // terminal has drawn (a terminal that was hidden takes a frame or two, or it blinks empty).
  const stale = (w) => !w.pic || w.old || w.picOf !== viewOf(w) || w.picK !== picScale();
  function setStill(w, still) {
    const shown = !w.culled && !w.min && !w.rolled;
    if (still) {
      // Drawn now when it is about to be looked at; otherwise (another resolution) there is no hurry.
      if (shown && (!w.pic || w.old || (!w.still && stale(w)))) draw(w);
      else if (shown && stale(w)) drawSoon(w);
      if (!w.still) {
        w.still = true;
        stopWaking(w);
        w.el.classList.add('still');
      }
      return;
    }
    const wasStill = w.still;
    w.still = false;
    if (!wasStill) return;
    if (shown) {
      if (stale(w) || viewOf(w)?.printed) draw(w);
      wake(w);
    }
    w.el.classList.remove('still');
  }

  function wake(w) {
    const v = viewOf(w);
    if (!v || !w.pic) return;
    stopWaking(w);
    w.el.classList.add('waking');
    const mine = (w.wake = {});
    const done = () => { if (w.wake === mine) stopWaking(w); };
    mine.sub = v.term.onRender(() => {
      mine.sub.dispose();
      requestAnimationFrame(() => requestAnimationFrame(done)); // it is on the screen by then
    });
    mine.timer = setTimeout(done, 600);
    v.term.refresh(0, v.term.rows - 1);
  }
  function stopWaking(w) {
    if (!w.wake) return;
    w.wake.sub.dispose();
    clearTimeout(w.wake.timer);
    w.wake = null;
    w.el.classList.remove('waking');
  }

  const toDraw = new Set();
  let drawFrame = 0;
  function drawSoon(w) {
    toDraw.add(w);
    if (!drawFrame) drawFrame = requestAnimationFrame(drawSome);
  }
  function drawSome() {
    drawFrame = 0;
    let done = 0;
    for (const w of toDraw) {
      toDraw.delete(w);
      if (!S.wins.includes(w) || !w.still || w.culled || w.min) continue;
      draw(w);
      if (++done >= 3) break;
    }
    if (toDraw.size) drawFrame = requestAnimationFrame(drawSome);
  }

  const ANSI = ['#2e3436', '#cc0000', '#4e9a06', '#c4a000', '#3465a4', '#75507b', '#06989a', '#d3d7cf', '#555753', '#ef2929', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#eeeeec'];
  const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
  const hex = (n) => `#${n.toString(16).padStart(6, '0')}`;
  function indexed(i, theme) {
    if (i < 16) return theme[ANSI_NAMES[i]] || ANSI[i];
    if (i >= 232) return hex((8 + 10 * (i - 232)) * 0x10101);
    const step = [0, 95, 135, 175, 215, 255], n = i - 16;
    return hex(step[Math.floor(n / 36)] * 65536 + step[Math.floor(n / 6) % 6] * 256 + step[n % 6]);
  }

  // The picture: what the screen holds, in its colours. It costs a few milliseconds and nothing while the view moves.
  // It is drawn on the GPU renderer's own grid and at the screen's resolution, so that a terminal turning live once the
  // view stops does not move. Far out, where none turns live but the front one, half the pixels will do.
  const picScale = () => (cam.z >= FAR ? window.devicePixelRatio || 1 : 1);
  // Lines and blocks the renderer draws itself, to fill their cells: [x, y, width, height] in cells.
  const BLOCKS = { '█': [0, 0, 1, 1], '▀': [0, 0, 1, .5], '▄': [0, .5, 1, .5], '▌': [0, 0, .5, 1], '▐': [.5, 0, .5, 1] };

  function draw(w) {
    const v = viewOf(w);
    const W = w.body.clientWidth, H = w.body.clientHeight;
    if (!v || !W || !H) return;
    const term = v.term, theme = term.options.theme || {};
    const cell = gpuCell(term);
    if (!cell) return;
    if (!w.pic) { w.pic = el('canvas', 'dw-still'); w.body.append(w.pic); }
    const k = (w.picK = picScale());
    const width = Math.round(W * k), height = Math.round(H * k);
    if (w.pic.width !== width || w.pic.height !== height) {
      w.pic.width = width;
      w.pic.height = height;
      Object.assign(w.pic.style, { width: `${W}px`, height: `${H}px` });
    }
    w.picOf = v;
    w.old = false;
    v.printed = false;
    v.printHook ||= term.onWriteParsed(() => { v.printed = true; });
    const { dpr, w: cw, h: ch } = cell;
    const bg = theme.background || '#000000', fg = theme.foreground || '#ffffff';
    const c = w.pic.getContext('2d', { alpha: false });
    c.setTransform(k / dpr, 0, 0, k / dpr, 0, 0); // from here on, in the screen's own pixels
    c.fillStyle = bg;
    c.fillRect(0, 0, W * dpr, H * dpr);
    c.textBaseline = 'ideographic';
    c.textRendering = 'optimizeSpeed'; // no ligatures: each character stays on its column, as in the terminal
    const spaced = 'letterSpacing' in c; // or every character is placed on its own
    // Rounded down, as the renderer's canvas lands when the offset falls between two pixels.
    const x0 = Math.floor(v.el.offsetLeft * dpr), y0 = Math.floor(v.el.offsetTop * dpr);
    const line1 = Math.max(1, Math.round(dpr));
    const { fontSize, fontFamily, fontWeight, fontWeightBold } = term.options;
    const advance = new Map(); // font -> how far its own letters move the pen
    const useFont = (bold, italic, run) => {
      const font = `${italic ? 'italic ' : ''}${bold ? fontWeightBold : fontWeight} ${fontSize * dpr}px ${fontFamily}`;
      c.font = font;
      if (!spaced) return;
      c.letterSpacing = '0px';
      if (!run) return;
      if (!advance.has(font)) advance.set(font, c.measureText('WWWWWWWWWW').width / 10);
      c.letterSpacing = `${cw - advance.get(font)}px`; // so that a word lands on its columns
    };
    const buf = term.buffer.active, at = buf.getNullCell();
    const inks = new Map(); // the contrast rule, once per pair of colours
    for (let y = 0; y < term.rows; y++) {
      const line = buf.getLine(buf.viewportY + y);
      if (!line) continue;
      const top = y0 + y * ch, base = top + cell.top + cell.charH;
      let text = '', from = 0, ink = fg, bold = false, italic = false, dim = false;
      const put = () => {
        if (!text) return;
        useFont(bold, italic, spaced);
        c.fillStyle = ink;
        c.globalAlpha = dim ? 0.5 : 1;
        c.fillText(text, x0 + from * cw + cell.left, base);
        c.globalAlpha = 1;
        text = '';
      };
      for (let x = 0; x < term.cols; x++) {
        if (!line.getCell(x, at)) break;
        const wide = at.getWidth();
        if (!wide) continue;
        let front = at.isFgDefault() ? fg : at.isFgRGB() ? hex(at.getFgColor()) : indexed(at.getFgColor() + (at.isBold() && at.getFgColor() < 8 ? 8 : 0), theme);
        let back = at.isBgDefault() ? null : at.isBgRGB() ? hex(at.getBgColor()) : indexed(at.getBgColor(), theme);
        if (at.isInverse()) [front, back] = [back || bg, front];
        const code = at.getCode();
        // Not for the lines and blocks, which are shapes more than text (as xterm has it).
        if (code && !(code >= 0x2500 && code <= 0x259f) && !(code >= 0xe0a4 && code <= 0xe0d6)) {
          const want = at.isDim() ? 2.25 : 4.5, on = back || bg, key = `${front}${on}${want}`;
          let seen = inks.get(key);
          if (!seen) inks.set(key, (seen = Theme.ensureContrast(front, on, want)));
          front = seen;
        }
        const left = x0 + x * cw;
        if (back) { c.fillStyle = back; c.fillRect(left, top, cw * wide, ch); }
        const faint = !!at.isDim();
        if (at.isUnderline()) { c.fillStyle = front; c.fillRect(left, top + ch - line1, cw * wide, line1); }
        const char = at.isInvisible() ? '' : at.getChars();
        // A run is one word in one ink, so that it starts exactly on its column.
        if (!char || char === ' ') { put(); continue; }
        const block = BLOCKS[char];
        if (block || char === '─' || char === '│') {
          put();
          c.fillStyle = front;
          c.globalAlpha = faint ? 0.5 : 1;
          if (block) c.fillRect(left + block[0] * cw, top + block[1] * ch, block[2] * cw, block[3] * ch);
          else if (char === '─') c.fillRect(left, top + (ch >> 1), cw, line1);
          else c.fillRect(left + (cw >> 1), top, line1, ch);
          c.globalAlpha = 1;
          continue;
        }
        const heavy = !!at.isBold(), slant = !!at.isItalic();
        const plain = spaced && wide === 1 && char.length === 1 && char > ' ' && char <= '~';
        if (text && (!plain || front !== ink || heavy !== bold || slant !== italic || faint !== dim)) put();
        if (!text) { from = x; ink = front; bold = heavy; italic = slant; dim = faint; }
        text += char;
        if (!plain) put();
      }
      put();
    }
    // The cursor, as a terminal without the keyboard shows it.
    const row = buf.baseY + buf.cursorY - buf.viewportY;
    if (!term._core?.coreService?.isCursorHidden && row >= 0 && row < term.rows) {
      c.strokeStyle = theme.cursor || fg;
      c.lineWidth = line1;
      c.strokeRect(x0 + buf.cursorX * cw + line1 / 2, y0 + row * ch + line1 / 2, cw - line1, ch - line1);
    }
  }
  // Pictures follow what is printed, at an easy pace.
  setInterval(() => {
    if (!S.on || document.hidden || busy()) return;
    for (const w of termWins()) if (w.still && !w.culled && !w.min && viewOf(w)?.printed) drawSoon(w);
  }, 1500);

  // The renderers were dropped (after a sleep): pictures and renderers are made again.
  function redraw() {
    for (const w of termWins()) w.picOf = null;
    renderers();
  }

  // Another theme: the pictures are of the old one. (The terminals have theirs already: app.js heard of it first.)
  Theme.onChange(() => { if (S.on) redraw(); });

  const shownTabs = () => S.wins.filter((w) => w.kind === 'term' && !w.min && !w.rolled && exists(w)).map((w) => w.tabId);
  const hostFor = (id) => { const w = S.on && winOfTab(id); return w ? w.body : null; };

  // The state.active of the app without bringing anything forward.
  function setActive(id) {
    if (state.active === id) return;
    state.active = id;
    if (id) winStorage('wt.active', id);
  }

  // After the window in front went away: the next one takes its place.
  function adopt({ keyboard = true } = {}) {
    const next = topWin((w) => inView(rectOf(w), 0));
    S.focus = next;
    markFocus();
    const term = topWin((w) => w.kind === 'term' && !w.rolled && exists(w));
    if (next && next.kind === 'term' && !next.rolled && exists(next)) {
      if (keyboard) use(next.tabId); else setActive(next.tabId);
    } else setActive(term ? term.tabId : null);
  }

  // ------------------------------------------------------------------ windows
  // Where a window opens: in the view, or where it was if that is in view too.
  function defaultRect(kind, key) {
    const { W, H } = size();
    const v = view();
    const old = S.geo[key];
    const known = Array.isArray(old) ? { x: old[0], y: old[1], w: old[2], h: old[3] } : null;
    if (known && known.x < v.x + W / v.z - 80 && known.x + known.w > v.x + 80 && known.y < v.y + H / v.z - HEAD && known.y > v.y - 8) return known;
    const w = known ? known.w : Math.round(clamp(W * SIZE[kind][0], Math.min(MIN[kind][0], W), W));
    const h = known ? known.h : Math.round(clamp(H * SIZE[kind][1], Math.min(MIN[kind][1], H), H));
    // Cascade: the first in the middle, the next ones a step down and right.
    const step = 30 * (S.wins.filter((x) => !x.min && !x.snap && !x.max && inView(rectOf(x), 0)).length % 7);
    const cx = v.x + W / v.z / 2, cy = v.y + H / v.z / 2;
    return { x: Math.round(Math.max(cx - w / 2 - 90 + step, v.x)), y: Math.round(Math.max(cy - h / 2 - 60 + step, v.y)), w, h };
  }

  function create(kind, { tabId = null, gid = null, rect = null, at = null, snap = null, max = false, min = false, rolled = false, z = null } = {}) {
    const w = { id: ++S.seq, kind, tabId, gid, snap, max, min, rolled, headKey: '', culled: false, at: at || viewAt() };
    Object.assign(w, rect || defaultRect(kind, kind === 'term' ? gid : kind));
    w.z = z || ++S.z;
    S.z = Math.max(S.z, w.z);

    const root = el('div', 'dw');
    root.dataset.kind = baseKind(kind);
    root.setAttribute('role', 'group');
    const head = el('div', 'dw-head');
    w.iconEl = el('span', 'dw-icon');
    w.mid = el('div', 'dw-mid');
    const btns = el('div', 'dw-btns');
    w.rollBtn = button('dw-btn', '', 'Roll up', () => toggleRoll(w));
    const minBtn = button('dw-btn', icon('min'), 'Minimise', () => minimise(w));
    w.maxBtn = button('dw-btn', '', 'Maximise', () => { hideFlyout(); toggleMax(w); });
    const closeBtn = button('dw-btn close', icon('close'), kind === 'term' ? 'Close the window (the terminal keeps running)' : 'Close', () => close(w));
    btns.append(w.rollBtn, minBtn, w.maxBtn, closeBtn);
    if (baseKind(kind) === 'files') btns.prepend(button('dw-btn', icon('in'), 'New Files window', () => newFiles(w.path, w)));
    head.append(w.iconEl, w.mid, btns);
    w.body = el('div', 'dw-body');
    w.badge = el('div', 'dw-badge'); // names the window when the view is far
    root.append(head, w.body, w.badge);
    for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
      const grip = el('i', `dw-rz ${dir}`);
      grip.addEventListener('pointerdown', (e) => startResize(w, e, dir));
      root.append(grip);
    }
    w.el = root;
    w.head = head;

    // Any press inside brings it forward and gives it the keyboard.
    root.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.dw-btns')) return;
      if (!S.picked.has(w)) pick([]);
      raise(w);
      if (w.kind === 'term' && !w.rolled && exists(w) && state.active !== w.tabId && !e.target.closest('.dw-chip')) use(w.tabId);
    }, true);
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, input, .dw-chip')) return;
      startMove(w, e);
    });
    head.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, input, .dw-chip')) return;
      if (cam.z < 1) flyTo(w); else toggleMax(w);
    });
    // Zoomed out, a sheet over the contents (CSS) takes the pointer: drag moves the window, double-click goes to it.
    w.body.addEventListener('pointerdown', (e) => { if (cam.z < 1 && e.target === w.body) startMove(w, e); });
    w.body.addEventListener('dblclick', (e) => { if (cam.z < 1 && e.target === w.body) flyTo(w); });
    head.addEventListener('wheel', (e) => {
      if (!e.deltaY || e.ctrlKey) return;
      e.preventDefault();
      if ((e.deltaY < 0) !== w.rolled) toggleRoll(w);
    }, { passive: false });
    head.addEventListener('contextmenu', (e) => { e.preventDefault(); showMenu(w, e.clientX, e.clientY); });
    w.maxBtn.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') armFlyout(w); });
    w.maxBtn.addEventListener('pointerleave', () => leaveFlyout());

    S.wins.push(w);
    world.append(root);
    root.classList.add('open');
    setTimeout(() => root.classList.remove('open'), 200);
    return w;
  }

  function remember(w) {
    if (geoKey(w)) S.geo[geoKey(w)] = [w.x, w.y, w.w, w.h].map(Math.round);
    const keys = Object.keys(S.geo);
    if (keys.length > 200) delete S.geo[keys[0]];
  }

  // Takes a window off the screen (its terminal or panel is not closed).
  function remove(w) {
    const i = S.wins.indexOf(w);
    if (i < 0) return;
    remember(w);
    S.wins.splice(i, 1);
    S.picked.delete(w);
    if (w.kind === 'term') {
      stopWaking(w);
      w.pic?.remove();
      for (const child of [...w.body.children]) { child.classList.remove('visible'); termsEl.append(child); }
    }
    w.el.remove();
    if (S.focus === w) S.focus = null;
  }

  // The close button.
  function close(w) {
    if (w.kind !== 'term') {
      // The panel says when it is closed (Files may ask about unsaved changes first).
      const api = panelApi(w.kind);
      if (api && api.isOpen()) api.close({ keepFocus: true });
      else dropPanel(w.kind);
      return;
    }
    if (w.tabId) rememberSeen(w.tabId);
    const wasFront = S.focus === w || state.active === w.tabId;
    remove(w);
    if (wasFront) adopt();
    commit();
  }

  function minimise(w) {
    w.min = true;
    const wasFront = S.focus === w || state.active === w.tabId;
    if (w.kind === 'term' && w.tabId) rememberSeen(w.tabId);
    if (wasFront) adopt();
    commit();
  }

  function restore(w) {
    w.min = false;
    w.rolled = false;
    front(w);
    commit({ focus: true });
    reveal(w);
  }

  // The screen in view: one already arranged if the view is about on it (so a window snapped from a little to the side
  // joins the others, not a second screen half over them), else the view as it is.
  function screenHere() {
    const { W, H } = size();
    const v = viewAt();
    let best = null;
    for (const w of S.wins) {
      if (w.min || !(w.snap || w.max)) continue;
      const dx = Math.abs(w.at.x - v.x) / W, dy = Math.abs(w.at.y - v.y) / H;
      if (dx < 0.2 && dy < 0.2 && (!best || dx + dy < best.d)) best = { at: w.at, d: dx + dy };
    }
    return best ? { ...best.at } : v;
  }
  // The same, with the view brought onto it.
  function useScreen() {
    const at = screenHere();
    if (!sameScreen(at, viewAt())) flyCamera({ ...at, z: 1 });
    return at;
  }
  // For a window about to be maximised or snapped.
  function takeScreen(w) {
    if (cam.z < 1 || goal) workAt(w);
    w.at = useScreen();
  }

  // The place to float back to must be on that screen, or leaving the zone would throw the window far away.
  function keepNear(w) {
    const { W, H } = size();
    const s = w.at;
    if (w.x < s.x + W - 80 && w.x + w.w > s.x + 80 && w.y >= s.y - 8 && w.y < s.y + H - HEAD) return;
    w.x = Math.round(s.x + Math.max(0, (W - w.w) / 2));
    w.y = Math.round(s.y + Math.max(0, (H - w.h) / 2));
  }

  function toggleMax(w) {
    animate(w);
    if (!w.max) takeScreen(w);
    w.max = !w.max;
    w.min = false;
    w.rolled = false;
    if (!w.max && !w.snap) keepNear(w);
    front(w);
    commit({ focus: true });
  }

  function toggleRoll(w) {
    animate(w);
    w.rolled = !w.rolled;
    w.min = false;
    front(w);
    commit({ focus: !w.rolled });
    // Rolled up, its terminal must not keep the keyboard.
    if (w.rolled && w.el.contains(document.activeElement)) document.activeElement.blur();
  }

  // Into a zone, or maximised.
  function snapTo(w, target, { assist = true, at = null } = {}) {
    animate(w);
    if (at) w.at = { ...at }; else takeScreen(w);
    keepNear(w);
    w.min = false;
    w.rolled = false;
    if (target.max) { w.max = true; w.snap = null; }
    else { w.max = false; w.snap = { ...target.zone }; }
    front(w);
    commit({ focus: true });
    if (assist && !target.max && target.layout !== undefined) showAssist(w, target.layout, target.index);
  }

  function unsnap(w) {
    animate(w);
    keepNear(w);
    w.max = false;
    w.snap = null;
    w.rolled = false;
    commit({ focus: true });
  }

  // ------------------------------------------------------------------ app.js: a terminal chosen
  // Sidebar, "+", a new terminal: its window comes forward (opened if there is none).
  function place(tabId) {
    const gid = sessionOf(tabId);
    let w = winOfTab(tabId);
    if (!w) {
      w = byTop(termWins().filter((x) => x.gid === gid))[0] || null;
      if (w) w.tabId = tabId;
    }
    if (!w) w = create('term', { tabId, gid });
    w.gid = gid;
    w.min = false;
    w.rolled = false;
    raise(w);
    closeAssist();
    if (!quiet) reveal(w);
  }

  // The server's list changed: windows of closed terminals go (or show another tab of their session).
  function onList() {
    let changed = false;
    for (const w of [...termWins()]) {
      const t = state.tabs.find((x) => x.id === w.tabId);
      if (t) { w.gid = sessionOf(t.id); continue; }
      const sibling = tabsOf(w.gid).find((x) => !winOfTab(x.id));
      if (sibling) w.tabId = sibling.id;
      else { remove(w); delete S.geo[w.gid]; }
      changed = true;
    }
    if (!listed) { listed = true; reopenPanels(); }
    if (!S.on) return;
    if ((state.active && !state.tabs.some((t) => t.id === state.active)) || (changed && !S.focus)) adopt();
    save();
  }

  // ------------------------------------------------------------------ panels (Files, Desktop, Teams, SSH)
  function adoptPanel(kind) {
    const node = panelEl(kind);
    let w = winOfKind(kind);
    const inPlace = restoring.delete(kind);
    if (!w) {
      const old = pendingPanels.get(kind);
      pendingPanels.delete(kind);
      // Where it was when last on the desktop; opened again by hand, it comes forward and shows.
      w = old
        ? create(kind, { rect: { x: old.r[0], y: old.r[1], w: old.r[2], h: old.r[3] }, at: atOf(old), snap: old.s, max: old.m, min: inPlace && old.n, rolled: inPlace && old.u, z: inPlace ? old.z : null })
        : create(kind);
    }
    if (baseKind(kind) === 'files') {
      if (inPlace && !w.path) w.path = restoredPath.get(kind);
      panelApi(kind).onPath((p) => showPath(kind, p));
    }
    if (node.parentElement !== w.body) {
      node.style.cssText = '';
      node.classList.add('docked'); // a window like the others: Teams does not close itself to show a session
      w.body.append(node);
    }
    if (!inPlace) {
      w.min = false;
      w.rolled = false;
      raise(w);
      reveal(w);
    }
    commit();
  }

  function releasePanel(kind) {
    const node = panelEl(kind);
    node.classList.remove('docked');
    node.style.cssText = '';
    mainEl.append(node);
  }

  function dropPanel(kind) {
    const w = winOfKind(kind);
    if (!w) return;
    const wasFront = S.focus === w;
    releasePanel(kind);
    remove(w);
    if (wasFront) adopt();
    commit();
  }

  function watchPanel(kind) {
    new MutationObserver(() => {
      if (!S.on) return;
      if (!panelEl(kind).hidden) adoptPanel(kind);
      else dropPanel(kind);
    }).observe(panelEl(kind), { attributes: true, attributeFilter: ['hidden'] });
  }
  for (const kind of PANELS) watchPanel(kind);

  // The folder a Files window shows names it, and is saved with it.
  function showPath(kind, path) {
    const w = winOfKind(kind);
    if (!w || w.path === path) return;
    w.path = path;
    renderHead(w);
    renderBar();
    save();
  }

  function addFilesKind(kind) {
    if (PANELS.includes(kind)) return;
    const node = el('section', 'files');
    node.id = kind;
    node.hidden = true;
    node.setAttribute('aria-label', 'Files');
    mainEl.append(node);
    extras.set(kind, createFiles(node)); // eslint-disable-line no-undef
    MIN[kind] = MIN.files;
    SIZE[kind] = SIZE.files;
    PANEL_NAMES[kind] = PANEL_NAMES.files;
    PANELS.push(kind);
    watchPanel(kind);
  }

  // Another Files window, on `path`, a step down and right of the one it was asked from.
  function newFiles(path = null, from = null) {
    if (!S.on || !panelAvailable('files')) return;
    from ||= byTop(S.wins.filter((w) => baseKind(w.kind) === 'files'))[0] || null;
    const taken = (k) => !!winOfKind(k) || !!(PANELS.includes(k) && panelApi(k).isOpen());
    let kind = 'files';
    for (let n = 2; taken(kind); n++) kind = `files${n}`;
    addFilesKind(kind);
    pendingPanels.delete(kind);
    if (from && !from.max && !from.snap) S.geo[kind] = [from.x + 36, from.y + 36, from.w, from.h];
    else delete S.geo[kind];
    restoring.delete(kind);
    panelApi(kind).open(null, { at: path || from?.path || null });
    return kind;
  }

  function openPanel(kind) {
    restoring.delete(kind);
    const w = winOfKind(kind);
    if (w) { restore(w); return; }
    const api = panelApi(kind);
    if (!api) return;
    if (api.isOpen()) adoptPanel(kind);
    else api.open();
  }

  // Their buttons (sidebar, rail) bring the window forward instead of closing it.
  // With Files, Shift or Ctrl (or a middle click) asks for one more window.
  document.addEventListener('click', (e) => {
    if (!S.on || !e.target.closest) return;
    const b = e.target.closest('.files-btn, .vnc-btn, .teams-btn, .ssh-btn, .supervisor-btn');
    if (!b) return;
    let kind = ['files', 'vnc', 'teams', 'ssh', 'supervisor'].find((k) => b.classList.contains(`${k}-btn`));
    if (kind === 'files') {
      const front = byTop(S.wins.filter((w) => baseKind(w.kind) === 'files'))[0];
      if (front && (e.shiftKey || e.ctrlKey || e.metaKey)) {
        e.stopPropagation();
        e.preventDefault();
        newFiles();
        return;
      }
      if (front) kind = front.kind;
    }
    if (!winOfKind(kind)) return; // the panel's own button opens it
    e.stopPropagation();
    e.preventDefault();
    openPanel(kind);
  }, true);
  document.addEventListener('auxclick', (e) => {
    if (!S.on || e.button !== 1 || !e.target.closest?.('.files-btn')) return;
    e.preventDefault();
    newFiles();
  });

  // Files, Teams and the Desktop that were open before a reload, once the server says what it offers.
  function reopenPanels() {
    if (!S.on) return;
    for (const [kind, old] of [...pendingPanels].sort((a, b) => a[1].z - b[1].z)) {
      const offered = [...document.querySelectorAll(`.${baseKind(kind)}-btn`)].some((b) => !b.hidden);
      const api = panelApi(kind);
      if (!offered || !api) { pendingPanels.delete(kind); continue; }
      restoring.add(kind);
      if (old.p) restoredPath.set(kind, old.p);
      if (api.isOpen()) adoptPanel(kind);
      else if (baseKind(kind) === 'files') api.open(null, { at: old.p || null, quiet: true });
      else api.open();
    }
  }

  // ------------------------------------------------------------------ dragging a window
  // Where a drag at (px, py), in the area's coordinates, would put a window.
  function snapAt(px, py) {
    if (cam.z < 1) return null; // zoomed out, windows align with each other instead
    const { W, H } = size();
    const hit = flyoutHit(px, py);
    if (hit !== undefined) return hit;
    if (py > H + 6) return null; // over the taskbar
    const left = px <= EDGE, right = px >= W - EDGE, top = py <= EDGE, bottom = py >= H - EDGE;
    const q = (i) => ({ zone: LAYOUTS[5][i], layout: 5, index: i });
    const half = (i) => ({ zone: LAYOUTS[0][i], layout: 0, index: i });
    if (((left || right) && py < CORNER) || (top && (px < CORNER || px > W - CORNER))) return q(px < W / 2 ? 0 : 1);
    if (((left || right) && py > H - CORNER) || (bottom && (px < CORNER || px > W - CORNER))) return q(px < W / 2 ? 2 : 3);
    if (left) return half(0);
    if (right) return half(1);
    if (top) return { max: true, zone: zone(0, 0, 1, 1) };
    return null;
  }

  // `at`: the screen the zone is of, when it may not be exactly the one in view.
  function showPreview(target, from, at = null) {
    if (!target) { preview.classList.remove('on'); return; }
    const { W, H } = size();
    const dx = at ? at.x - cam.x : 0, dy = at ? at.y - cam.y : 0;
    const z = target.zone;
    if (!preview.classList.contains('on') && from) {
      // It grows out of the window being dragged.
      preview.classList.add('still');
      Object.assign(preview.style, { left: `${from.x}px`, top: `${from.y}px`, width: `${from.w}px`, height: `${from.h}px` });
      void preview.offsetWidth;
      preview.classList.remove('still');
    }
    Object.assign(preview.style, { left: `${z.x * W + 6 + dx}px`, top: `${z.y * H + 6 + dy}px`, width: `${z.w * W - 12}px`, height: `${z.h * H - 12}px` });
    preview.classList.add('on');
  }

  // One pointer gesture: `move(e)` once per frame, then `end(e, cancelled)`.
  function gesture(target, e, cursor, move, end) {
    let frame = 0, last = e;
    try { target.setPointerCapture(e.pointerId); } catch { /* the pointer is already up */ }
    document.body.classList.add('desk-busy');
    document.body.style.cursor = cursor;
    const onMove = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      last = ev;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; move(last); });
    };
    const finish = (ev, cancelled) => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onCancel);
      target.removeEventListener('lostpointercapture', onLost);
      document.removeEventListener('keydown', onKey, true);
      cancelAnimationFrame(frame);
      document.body.classList.remove('desk-busy');
      document.body.style.cursor = '';
      end(ev, cancelled);
    };
    const onUp = (ev) => { if (ev.pointerId === e.pointerId) { move(ev); finish(ev, false); } };
    const onCancel = (ev) => finish(ev, true);
    const onLost = () => finish(last, false);
    const onKey = (ev) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(last, true);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onCancel);
    target.addEventListener('lostpointercapture', onLost);
    document.addEventListener('keydown', onKey, true);
  }

  function startMove(w, e, { grab = null } = {}) {
    if (e.button !== 0) return;
    e.preventDefault();
    if (S.picked.has(w) && S.picked.size > 1) { startGroupMove(e, () => { if (w.kind === 'term' && !w.rolled) focusActive(); }); return; }
    closeAssist();
    hideFlyout();
    hidePopup();
    const start = pointer(e);
    const from = toWorld(start.px, start.py);
    let base = null, target = null, offset = grab, origin0 = null, last = null, pan = 0;
    const before = { x: w.x, y: w.y, snap: w.snap, max: w.max, at: w.at };

    const move = (ev) => {
      last = ev;
      const { px, py } = pointer(ev);
      const { W, H } = size();
      const p = toWorld(px, py);
      if (!base) {
        if (!grab && Math.hypot(px - start.px, py - start.py) < 4) return;
        // Dragged out of a zone or out of maximised: back to its own size, under the pointer.
        const cur = rectOf(w);
        const relX = clamp((from.x - cur.x) / cur.w, 0, 1);
        const relY = clamp(from.y - cur.y, 4, HEAD - 4);
        if (w.max || w.snap) {
          w.max = false;
          w.snap = null;
          offset = offset || { x: relX * rectOf(w).w, y: relY };
          w.x = p.x - offset.x;
          w.y = p.y - offset.y;
          paint(w, W, H);
        }
        const now = rectOf(w);
        offset = offset || { x: from.x - now.x, y: from.y - now.y };
        base = now;
        w.el.classList.add('moving');
        w.el.classList.remove('anim');
        raise(w);
        if (cam.z === 1) peek.classList.add('on');
      }
      origin0 = { x: p.x - offset.x, y: p.y - offset.y };
      if (cam.z === 1) origin0.y = clamp(origin0.y, cam.y, cam.y + Math.max(0, H - HEAD)); // the title bar stays in reach
      else origin0 = magnet({ ...base, ...origin0 }, [w]);
      w.el.style.transform = `translate3d(${origin0.x - base.x}px, ${origin0.y - base.y}px, 0)`;
      if (cam.z === 1) dragFlyout(px, py);
      target = snapAt(px, py);
      const s = toScreen({ ...base, ...origin0 });
      showPreview(target, s, target ? screenHere() : null);
    };
    // Zoomed out, a window taken to an edge of the view carries the view along.
    const autopan = () => {
      pan = requestAnimationFrame(autopan);
      if (!base || !last || cam.z === 1) return;
      const { px, py } = pointer(last);
      const { W, H } = size();
      const push = (v, max) => (v < 36 ? v - 36 : v > max - 36 ? v - (max - 36) : 0);
      const dx = clamp(push(px, W), -40, 40), dy = clamp(push(py, H), -40, 40);
      if (!dx && !dy) return;
      cam.x += dx / 2 / cam.z;
      cam.y += dy / 2 / cam.z;
      showCamera(true);
      move(last);
    };
    pan = requestAnimationFrame(autopan);

    gesture(e.currentTarget && e.currentTarget.setPointerCapture ? e.currentTarget : w.head, e, 'default', move, (ev, cancelled) => {
      cancelAnimationFrame(pan);
      w.el.classList.remove('moving');
      w.el.style.transform = '';
      peek.classList.remove('on');
      showPreview(null);
      showGuides();
      hideFlyout();
      showCamera(false);
      if (!base) { // a click on the title bar
        if (w.kind === 'term' && !w.rolled) focusActive();
        return;
      }
      if (cancelled) {
        Object.assign(w, before);
        commit();
        return;
      }
      if (target) {
        // The floating place it had stays, to go back to when dragged out.
        if (before.snap || before.max) { w.x = before.x; w.y = before.y; }
        else { w.x = base.x; w.y = base.y; }
        snapTo(w, target);
        return;
      }
      w.x = origin0.x;
      w.y = origin0.y;
      commit({ focus: true });
    });
  }

  // ------------------------------------------------------------------ resizing
  function startResize(w, e, dir) {
    if (e.button !== 0 || w.max) return;
    e.preventDefault();
    e.stopPropagation();
    closeAssist();
    raise(w);
    const { W, H } = size();
    const start = rectOf(w);
    const sx = e.clientX, sy = e.clientY;
    const west = dir.includes('w'), east = dir.includes('e'), north = dir.includes('n'), south = dir.includes('s');
    const snapped = w.snap ? { ...w.snap } : null;
    // Windows snapped along the same border of the same screen move it together (Windows 11's snap groups).
    const group = (axis, at) => {
      const pos = axis === 'x' ? ['x', 'w'] : ['y', 'h'];
      return S.wins.filter((x) => x.snap && !x.min && sameScreen(x.at, w.at) && (near(x.snap[pos[0]], at) || near(x.snap[pos[0]] + x.snap[pos[1]], at)))
        .map((x) => ({ w: x, s: { ...x.snap }, after: near(x.snap[pos[0]], at) }));
    };
    const vline = snapped && (west || east) ? (east ? snapped.x + snapped.w : snapped.x) : null;
    const hline = snapped && (north || south) ? (south ? snapped.y + snapped.h : snapped.y) : null;
    const inner = (v) => v !== null && v > 0.001 && v < 0.999;
    // A border inside the screen moves with the zone (and its neighbours); one along the screen's edge leaves the zone
    // and the window floats.
    const floats = snapped && ((vline !== null && !inner(vline)) || (hline !== null && !inner(hline)));
    const vgroup = !floats && inner(vline) ? group('x', vline) : [];
    const hgroup = !floats && inner(hline) ? group('y', hline) : [];
    if (floats) {
      w.snap = null;
      Object.assign(w, { x: start.x, y: start.y, w: start.w, h: start.h });
    }
    const joint = !!w.snap;
    let last = null;

    const moveLine = (members, at, axis) => {
      const [p, len, total, minOf] = axis === 'x' ? ['x', 'w', W, 0] : ['y', 'h', H, 1];
      let lo = 0, hi = 1;
      for (const m of members) {
        const min = MIN[m.w.kind][minOf] / total;
        if (m.after) hi = Math.min(hi, m.s[p] + m.s[len] - min);
        else lo = Math.max(lo, m.s[p] + min);
      }
      const v = clamp(at, Math.min(lo, hi), Math.max(lo, hi));
      for (const m of members) {
        const s = m.w.snap;
        if (m.after) { s[len] = m.s[p] + m.s[len] - v; s[p] = v; }
        else s[len] = v - m.s[p];
        paint(m.w, W, H);
      }
    };

    gesture(e.target, e, getComputedStyle(e.target).cursor, (ev) => {
      last = ev;
      const dx = (ev.clientX - sx) / cam.z, dy = (ev.clientY - sy) / cam.z;
      if (joint) {
        for (const m of [...vgroup, ...hgroup]) if (!m.copied) { m.w.snap = { ...m.s }; m.copied = true; }
        if (vgroup.length) moveLine(vgroup, vline + dx / W, 'x');
        if (hgroup.length) moveLine(hgroup, hline + dy / H, 'y');
        return;
      }
      const [minW, minH] = MIN[w.kind];
      let { x, y } = start;
      let width = start.w, height = w.rolled ? w.h : start.h;
      // The edges being dragged, aligned with other windows when the view is far.
      const edge = cam.z < 1 ? magnetEdges(w, { x: west ? start.x + dx : null, r: east ? start.x + start.w + dx : null, y: north ? start.y + dy : null, b: south ? start.y + start.h + dy : null }) : null;
      const mx = edge && edge.x !== null ? edge.x - start.x : edge && edge.r !== null ? edge.r - start.x - start.w : dx;
      const my = edge && edge.y !== null ? edge.y - start.y : edge && edge.b !== null ? edge.b - start.y - start.h : dy;
      if (east) width = Math.max(minW, start.w + mx);
      if (west) { width = Math.max(minW, start.w - mx); x = start.x + start.w - width; }
      if (south && !w.rolled) height = Math.max(minH, start.h + my);
      if (north && !w.rolled) { height = Math.max(minH, start.h - my); y = start.y + start.h - height; }
      Object.assign(w, { x, y, w: width, h: height });
      paint(w, W, H);
      // Dragged up to the top or down to the bottom of the view (at 100%): the full height on release.
      const { py } = pointer(ev);
      const full = cam.z === 1 && !w.rolled && ((north && py <= 4) || (south && py >= H - 4));
      const s = toScreen({ x, y, w: width, h: height });
      showPreview(full ? { zone: zone(s.x / W, 0, s.w / W, 1) } : null, s);
    }, () => {
      const full = preview.classList.contains('on');
      showPreview(null);
      showGuides();
      if (full && last) {
        animate(w);
        w.at = viewAt();
        w.snap = zone((w.x - w.at.x) / W, 0, w.w / W, 1);
      }
      commit({ focus: true, delay: 30 });
    });
  }

  // ------------------------------------------------------------------ snap layouts
  let flyTimer = null, flyOwner = null, flyZones = [], flyDrag = false;

  function fillFlyout(onPick) {
    flyout.textContent = '';
    flyZones = [];
    for (const li of layoutsNow()) {
      const box = el('div', 'sf-layout');
      LAYOUTS[li].forEach((z, zi) => {
        const b = button('sf-zone', '<i></i>', '', onPick ? () => onPick({ zone: z, layout: li, index: zi }) : null);
        Object.assign(b.style, { left: `${z.x * 100}%`, top: `${z.y * 100}%`, width: `${z.w * 100}%`, height: `${z.h * 100}%` });
        b.setAttribute('aria-label', `Snap to zone ${zi + 1} of layout ${li + 1}`);
        box.append(b);
        flyZones.push({ b, target: { zone: z, layout: li, index: zi } });
      });
      flyout.append(box);
    }
  }

  // At (x, y) in the area: fixed under a button, or centred at the top.
  function openFlyout(x, y) {
    flyout.classList.add('on');
    const { W, H } = size();
    const w = flyout.offsetWidth, h = flyout.offsetHeight;
    flyout.style.left = `${clamp(x - w / 2, 6, Math.max(6, W - w - 6))}px`;
    flyout.style.top = `${clamp(y, 6, Math.max(6, H - h - 6))}px`;
  }

  function hideFlyout() {
    clearTimeout(flyTimer);
    flyOwner = null;
    flyDrag = false;
    flyout.classList.remove('on');
    for (const z of flyZones) z.b.classList.remove('hot');
  }

  // While dragging: the layouts drop down when the window is taken to the top.
  function dragFlyout(px, py) {
    const { W } = size();
    const wide = (flyout.offsetWidth || 440) / 2 + 40;
    if (!flyDrag && py < 90 && Math.abs(px - W / 2) < Math.min(wide, 220)) {
      flyDrag = true;
      fillFlyout(null);
      openFlyout(W / 2, 12);
    } else if (flyDrag && (py > flyout.offsetTop + flyout.offsetHeight + 36 || Math.abs(px - W / 2) > wide)) {
      hideFlyout();
    }
    peek.classList.toggle('near', flyDrag);
  }

  // The zone of the layouts under the pointer: undefined when it is not over them at all.
  function flyoutHit(px, py) {
    if (!flyDrag) return undefined;
    const box = area.getBoundingClientRect();
    const x = px + box.left, y = py + box.top;
    const f = flyout.getBoundingClientRect();
    let found = null;
    for (const z of flyZones) {
      const r = z.b.getBoundingClientRect();
      const hot = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      z.b.classList.toggle('hot', hot);
      if (hot) found = z.target;
    }
    if (found) return found;
    return x >= f.left && x <= f.right && y >= f.top && y <= f.bottom && py > 8 ? null : undefined;
  }

  // Hovering the maximise button.
  function armFlyout(w) {
    clearTimeout(flyTimer);
    if (flyOwner === w || cam.z < 1) return;
    flyTimer = setTimeout(() => {
      if (document.body.classList.contains('desk-busy')) return;
      flyOwner = w;
      fillFlyout((t) => { hideFlyout(); snapTo(w, t); });
      const r = w.maxBtn.getBoundingClientRect(), box = area.getBoundingClientRect();
      openFlyout(r.left - box.left + r.width / 2, r.bottom - box.top + 4);
    }, 420);
  }
  function leaveFlyout() {
    clearTimeout(flyTimer);
    if (flyOwner) flyTimer = setTimeout(hideFlyout, 280);
  }

  // ------------------------------------------------------------------ snap assist
  // After a window takes a zone: the other windows are offered for the zones left free.
  function showAssist(w, li, zi) {
    closeAssist();
    const zones = LAYOUTS[li];
    const screen = { ...w.at };
    const here = (x) => x.snap && !x.min && sameScreen(x.at, screen);
    const free = zones.map((z, i) => i).filter((i) => i !== zi && !S.wins.some((x) => x !== w && here(x) && sameZone(x.snap, zones[i])));
    // Offered: loose windows and ones minimised; those arranged on another screen stay where they are.
    let others = byTop(S.wins.filter((x) => x !== w && (x.min || !(x.snap || x.max) || (here(x) && !zones.some((z) => sameZone(x.snap, z))))));
    const next = () => {
      assistEl.textContent = '';
      if (!free.length || !others.length) { closeAssist(); return; }
      const { W, H } = size();
      free.forEach((i, k) => {
        const z = zones[i];
        const box = el('div', k ? 'as-zone' : 'as-zone as-pick');
        Object.assign(box.style, { left: `${z.x * W + 6}px`, top: `${z.y * H + 6}px`, width: `${z.w * W - 12}px`, height: `${z.h * H - 12}px` });
        if (!k) {
          const grid = el('div', 'as-grid');
          for (const other of others) {
            grid.append(card(other, () => {
              others = others.filter((x) => x !== other);
              free.shift();
              snapTo(other, { zone: z }, { assist: false, at: screen });
              next(); // the zones still free stay on offer
            }));
          }
          box.append(grid);
        }
        assistEl.append(box);
      });
      assistEl.hidden = false;
      document.body.classList.add('desk-assisting');
      assistEl.querySelector('.as-card')?.focus({ preventScroll: true });
    };
    next();
  }
  function closeAssist() {
    if (!assistEl || assistEl.hidden) return;
    assistEl.hidden = true;
    assistEl.textContent = '';
    document.body.classList.remove('desk-assisting');
    if (S.focus && S.focus.kind === 'term') focusActive();
  }

  // The last lines on a terminal's screen, as a small picture of it.
  function screenText(id, rows = 9, cols = 60) {
    const v = state.views.get(id);
    if (!v) return '';
    const b = v.term.buffer.active;
    const out = [];
    for (let i = b.viewportY + v.term.rows - 1; i >= b.viewportY && out.length < rows; i--) {
      const l = b.getLine(i);
      const s = l ? l.translateToString(true) : '';
      if (s.trim() || out.length) out.unshift(s.slice(0, cols));
    }
    return out.join('\n');
  }

  function card(w, onclick) {
    const b = button('as-card', '', '', onclick);
    const head = el('span', 'as-title');
    head.append(el('span', 'dw-icon', APPS[appOf(w)][1]), Object.assign(el('span'), { textContent: titleOf(w) }));
    const shot = el('span', 'as-shot');
    const text = w.kind === 'term' ? screenText(w.tabId) : '';
    if (text) shot.textContent = text;
    else { shot.classList.add('empty-shot'); shot.innerHTML = APPS[appOf(w)][1]; }
    b.append(head, shot);
    return b;
  }

  // ------------------------------------------------------------------ taskbar
  const showHint = () => { hint.hidden = ink.active() || S.wins.some((w) => !w.min) || S.notes.length > 0 || ink.count() > 0; };
  let barKey = '';
  function renderBar() {
    if (!S.on) return;
    seatUsage(); // it may have appeared since
    const list = S.wins.filter(exists).slice().sort((a, b) => a.id - b.id);
    const dead = (w) => w.kind === 'term' && state.tabs.some((t) => t.id === w.tabId && !t.alive);
    const busy = (w) => w.kind === 'term' && tabsOf(w.gid).some((t) => state.activity.has(t.id));
    const key = list.map((w) => [w.id, titleOf(w), appOf(w), w.min, w === S.focus, busy(w), dead(w)].join(':')).join('|');
    showHint();
    if (key === barKey) return;
    barKey = key;
    hidePopup();
    barItems.textContent = '';
    for (const w of list) {
      const b = button('tb-item', '', '');
      b.removeAttribute('title');
      b.classList.toggle('active', w === S.focus && !w.min);
      b.classList.toggle('min', w.min);
      b.classList.toggle('busy', busy(w));
      b.classList.toggle('dead', dead(w));
      b.setAttribute('aria-label', `${titleOf(w)}, ${APPS[appOf(w)][0]}${w.min ? ', minimised' : ''}`);
      b.append(el('span', 'dw-icon', APPS[appOf(w)][1]), Object.assign(el('span', 'tb-name'), { textContent: titleOf(w) }));
      b.addEventListener('click', () => { hidePopup(); if (w === S.focus && !w.min && seenShare(rectOf(w)) > 0.3) minimise(w); else restore(w); });
      b.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
      b.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); close(w); } });
      b.addEventListener('contextmenu', (e) => { e.preventDefault(); showMenu(w, e.clientX, e.clientY); });
      b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') armPopup(w, b); });
      b.addEventListener('pointerleave', () => leavePopup());
      barItems.append(b);
    }
  }

  let popTimer = null;
  function armPopup(w, anchor) {
    clearTimeout(popTimer);
    popTimer = setTimeout(() => {
      popup.textContent = '';
      const c = card(w, () => { hidePopup(); restore(w); });
      const x = button('as-close', icon('close'), 'Close the window', () => { hidePopup(); close(w); });
      popup.append(c, x);
      popup.hidden = false;
      const r = anchor.getBoundingClientRect(), box = desk.getBoundingClientRect();
      popup.style.left = `${clamp(r.left - box.left + r.width / 2 - popup.offsetWidth / 2, 6, Math.max(6, box.width - popup.offsetWidth - 6))}px`;
    }, popup.hidden ? 450 : 60);
  }
  function leavePopup() {
    clearTimeout(popTimer);
    popTimer = setTimeout(hidePopup, 220);
  }
  function hidePopup() {
    clearTimeout(popTimer);
    popup.hidden = true;
  }

  // ------------------------------------------------------------------ menus
  function openMenu(items, x, y) {
    menu.textContent = '';
    for (const it of items) {
      if (!it) { menu.append(el('hr')); continue; }
      const b = button('dm-item', '', '', () => { hideMenu(); it[1](); });
      b.textContent = it[0];
      b.setAttribute('role', 'menuitem');
      menu.append(b);
    }
    menu.hidden = false;
    menu.style.left = `${clamp(x, 6, window.innerWidth - menu.offsetWidth - 6)}px`;
    menu.style.top = `${clamp(y, 6, window.innerHeight - menu.offsetHeight - 6)}px`;
    menu.querySelector('button')?.focus({ preventScroll: true });
  }
  function hideMenu() { menu.hidden = true; }

  function showMenu(w, x, y) {
    hidePopup();
    raise(w);
    const half = (i) => () => snapTo(w, { zone: LAYOUTS[0][i], layout: 0, index: i });
    openMenu([
      w.min ? ['Restore', () => restore(w)] : ['Minimise', () => minimise(w)],
      [w.max ? 'Restore size' : 'Maximise', () => { w.min = false; toggleMax(w); }],
      [w.rolled ? 'Unroll' : 'Roll up', () => { w.min = false; toggleRoll(w); }],
      null,
      ['Snap left', half(0)],
      ['Snap right', half(1)],
      ...(w.snap ? [['Float', () => unsnap(w)]] : []),
      null,
      ...(w.kind === 'term' && exists(w) ? [['History', () => { use(w.tabId); histOpen(); }]] : []),
      ...(baseKind(w.kind) === 'files' ? [['New Files window', () => newFiles(w.path, w)]] : []),
      ['Close window', () => close(w)],
    ], x, y);
  }

  // The windows in view (all of them if none is) into a grid on this screen, front ones first.
  function arranging() {
    const open = S.wins.filter((w) => !w.min && exists(w));
    const seen = open.filter((w) => inView(rectOf(w), 0));
    const list = byTop(seen.length ? seen : open);
    if (cam.z < 1 || goal) {
      const v = view(), { W, H } = size();
      flyCamera({ x: v.x + W / v.z / 2 - W / 2, y: v.y + H / v.z / 2 - H / 2, z: 1 }, 0);
    }
    return list;
  }

  function tile() {
    const list = arranging();
    if (!list.length) return;
    keepNext = true;
    const { W, H } = size();
    const cols = Math.ceil(Math.sqrt(list.length * (W / Math.max(1, H)) / 1.6)) || 1;
    const rows = Math.ceil(list.length / cols);
    const at = useScreen();
    list.forEach((w, i) => {
      const row = Math.floor(i / cols);
      const inRow = row === rows - 1 ? list.length - row * cols : cols;
      animate(w);
      w.max = false;
      w.rolled = false;
      w.at = { ...at };
      w.snap = zone((i - row * cols) / inRow, row / rows, 1 / inRow, 1 / rows);
      keepNear(w);
    });
    commit({ focus: true });
  }

  function cascade() {
    const list = arranging().reverse();
    keepNext = list.length > 0;
    const { W, H } = size();
    const at = useScreen();
    list.forEach((w, i) => {
      animate(w);
      Object.assign(w, { max: false, rolled: false, snap: null, at: { ...at }, x: at.x + 24 + 32 * (i % 8), y: at.y + 16 + 32 * (i % 8), w: Math.round(W * 0.6), h: Math.round(H * 0.66) });
    });
    commit({ focus: true });
  }

  let hidden = [];
  function showDesktop() {
    const shown = S.wins.filter((w) => !w.min);
    if (shown.length) {
      hidden = shown;
      for (const w of shown) { if (w.kind === 'term' && w.tabId) rememberSeen(w.tabId); w.min = true; }
      S.focus = null;
      markFocus();
    } else {
      for (const w of hidden) if (S.wins.includes(w)) w.min = false;
      hidden = [];
      adopt();
    }
    commit();
  }

  // ------------------------------------------------------------------ dragging from the sidebar
  // A session, a tab or a panel's button dropped on the desktop opens there (or snaps).
  let external = null;
  function dragStart(d) {
    if (!S.on) return;
    external = d;
    desk.classList.add('dropping');
    peek.classList.add('on');
  }
  function dragEnd() {
    if (!external) return;
    external = null;
    desk.classList.remove('dropping');
    peek.classList.remove('on');
    showPreview(null);
    hideFlyout();
  }

  function dropExternal(d, px, py, target) {
    let w = null, kind = d.kind;
    if (kind === 'tab') {
      use(d.id);
      w = winOfTab(d.id);
    } else if (kind === 'files' && S.wins.some((x) => baseKind(x.kind) === 'files')) {
      kind = newFiles(); // dragged out with one already there: one more, where it is let go
    } else {
      openPanel(kind);
    }
    // A panel opening shows itself a moment later.
    setTimeout(() => {
      w = w || winOfKind(kind);
      if (!w) return;
      if (target) { snapTo(w, target); return; }
      w.max = false;
      w.snap = null;
      const r = rectOf(w);
      const p = toWorld(px, py);
      animate(w);
      w.x = p.x - r.w / 2;
      w.y = p.y - HEAD / 2;
      commit({ focus: true });
    }, 0);
  }

  // ------------------------------------------------------------------ window title bars
  function renderHead(w) {
    const tabs = w.kind === 'term' ? tabsOf(w.gid) : [];
    const app = appOf(w);
    const key = [w.tabId, app, titleOf(w), ...tabs.map((t) => `${t.id}:${t.name}:${t.alive}:${state.activity.has(t.id)}`)].join('|');
    if (key === w.headKey) return;
    w.headKey = key;
    w.iconEl.innerHTML = APPS[app][1];
    w.iconEl.title = APPS[app][0];
    w.el.setAttribute('aria-label', titleOf(w));
    w.badge.replaceChildren(el('span', 'dw-icon', APPS[app][1]), Object.assign(el('span'), { textContent: titleOf(w) }));
    w.mid.textContent = '';
    const session = w.kind === 'term' ? sessions().find((g) => g.id === w.gid) : null;
    const title = el('span', 'dw-title');
    title.textContent = session && tabs.length > 1 ? session.name : titleOf(w);
    w.mid.append(title);
    if (w.kind !== 'term' || !state.groups) return;
    if (tabs.length > 1) for (const t of tabs) w.mid.append(chip(w, t));
    w.mid.append(button('dw-add', '+', 'New tab in this session', () => { raise(w); setActive(w.tabId); send({ t: 'create', group: w.gid }); }));
  }

  function chip(w, t) {
    const c = el('div', 'dw-chip');
    c.dataset.id = t.id;
    c.tabIndex = 0;
    c.classList.toggle('active', t.id === w.tabId);
    c.classList.toggle('busy', t.id !== w.tabId && state.activity.has(t.id));
    c.classList.toggle('dead', !t.alive);
    c.title = `${t.name}\nDouble-click to rename · drag down to give it its own window`;
    const name = Object.assign(el('span', 'name'), { textContent: t.name });
    const x = button('dw-chip-x', '✕', `Close tab ${t.name} (ends its shell)`, (e) => { e.stopPropagation(); closeTab(t.id); });
    c.append(name, x);
    const choose = () => {
      const other = winOfTab(t.id);
      if (other && other !== w) { restore(other); return; }
      w.tabId = t.id;
      use(t.id);
      commit({ focus: true });
    };
    let dragged = false;
    c.addEventListener('click', () => { if (!dragged) choose(); });
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); choose(); } });
    c.addEventListener('dblclick', (e) => { e.stopPropagation(); inlineRename(c, t.name, (nm) => { t.name = nm; send({ t: 'rename', id: t.id, name: nm }); }); });
    c.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.id); } });
    c.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    c.addEventListener('pointerdown', (e) => {
      dragged = false;
      if (e.button !== 0 || e.target.closest('button, input')) return;
      const sy = e.clientY;
      const move = (ev) => {
        if (Math.abs(ev.clientY - sy) < 18 || winOfTab(t.id) && winOfTab(t.id) !== w) return;
        done();
        dragged = true;
        tearOut(w, t.id, ev);
      };
      const done = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', done); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', done);
    });
    return c;
  }

  // A tab dragged out of its window gets one of its own.
  function tearOut(from, tabId, e) {
    const rest = tabsOf(from.gid).filter((t) => t.id !== tabId && !winOfTab(t.id));
    if (from.tabId === tabId) {
      if (!rest.length) return;
      from.tabId = rest[0].id;
    }
    const r = rectOf(from);
    const { px, py } = pointer(e);
    const p = toWorld(px, py);
    const rect = { x: p.x - r.w / 4, y: p.y - HEAD / 2, w: from.snap || from.max ? from.w : r.w, h: from.snap || from.max ? from.h : r.h };
    const w = create('term', { tabId, gid: from.gid, rect });
    raise(w);
    use(tabId);
    commit();
    const at = { button: 0, pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY, preventDefault() {} };
    startMove(w, at, { grab: { x: rect.w / 4, y: HEAD / 2 } });
  }

  // From renderTabs: titles, icons, the taskbar.
  function sync() {
    if (!S.on) return;
    if (!state.renaming) for (const w of S.wins) if (exists(w)) renderHead(w);
    renderBar();
    markFocus();
    for (const w of S.wins) paintBadge(w);
  }

  // ------------------------------------------------------------------ what runs in each terminal (icons)
  // The server says (feature 'apps'). One started before it had that is asked about a window's agent through the
  // reader's request instead, now and then.
  const probed = new Map(); // tab -> when
  let probing = null, probeTimer = null;
  const probeQueue = [];
  function probe(w) {
    const f = state.features;
    if (!f || f.includes('apps') || !f.includes('agent-log') || !w.tabId) return;
    if (Date.now() - (probed.get(w.tabId) || 0) < 30000 || probeQueue.includes(w.tabId)) return;
    probeQueue.push(w.tabId);
    nextProbe();
  }
  function nextProbe() {
    if (probing || !probeQueue.length) return;
    const reader = document.getElementById('reader');
    if (reader && !reader.hidden) { probeQueue.length = 0; return; } // its own requests must not be confused with these
    probing = probeQueue.shift();
    probed.set(probing, Date.now());
    if (!send({ t: 'agentLog', id: probing, limit: 1 })) { probing = null; return; }
    probeTimer = setTimeout(() => { probing = null; nextProbe(); }, 5000);
  }
  function probeReply(msg) {
    if (!probing || msg.id !== probing) return false;
    clearTimeout(probeTimer);
    probing = null;
    S.apps[msg.id] = msg.agent || '';
    sync();
    setTimeout(nextProbe, 60);
    return true;
  }
  setInterval(() => {
    if (!S.on || document.hidden) return;
    for (const w of termWins()) if (!w.min) probe(w);
  }, 30000);

  function apps(map) {
    S.apps = map && typeof map === 'object' ? map : {};
    sync();
  }

  // ------------------------------------------------------------------ a saved layout (sidebar)
  function openSaved(item) {
    const used = new Set();
    const leaves = [];
    (function walk(p, z) {
      if (p.k) { leaves.push({ p, z }); return; }
      const f = clamp(Number(p.f) || 0.5, 0.1, 0.9);
      if (p.d === 'v') { walk(p.a, zone(z.x, z.y, z.w, z.h * f)); walk(p.b, zone(z.x, z.y + z.h * f, z.w, z.h * (1 - f))); }
      else { walk(p.a, zone(z.x, z.y, z.w * f, z.h)); walk(p.b, zone(z.x + z.w * f, z.y, z.w * (1 - f), z.h)); }
    })(item.tree, zone(0, 0, 1, 1));
    const chosen = [];
    for (const { p, z } of leaves) {
      if (p.k === 'tab') {
        let id = !used.has(p.t) && state.tabs.some((t) => t.id === p.t) ? p.t : null;
        if (!id && p.g) { const other = tabsOf(p.g).find((t) => !used.has(t.id)); id = other ? other.id : null; }
        if (!id) continue;
        used.add(id);
        const w = winOfTab(id) || create('term', { tabId: id, gid: sessionOf(id) });
        chosen.push({ w, z });
      } else if (PANELS.includes(p.k) && panelAvailable(p.k)) {
        openPanel(p.k);
        chosen.push({ kind: p.k, z });
      }
    }
    if (!chosen.length) { toast(`The terminals of "${item.name}" are no longer open.`); return; }
    setTimeout(() => {
      for (const c of chosen) c.w = c.w || winOfKind(c.kind);
      const keep = chosen.map((c) => c.w).filter(Boolean);
      if (cam.z < 1 || goal) arranging();
      const at = useScreen();
      for (const w of S.wins) if (!keep.includes(w) && inView(rectOf(w), 0)) w.min = true;
      for (const { w, z } of chosen) {
        if (!w) continue;
        animate(w);
        Object.assign(w, { min: false, max: false, rolled: false, snap: z, at: { ...at } });
        keepNear(w);
        raise(w);
      }
      const first = keep.find((w) => w.kind === 'term');
      if (first) use(first.tabId);
      commit({ focus: true });
    }, 0);
  }

  // ------------------------------------------------------------------ keys
  // Alt+Shift+arrows do what Win+arrows do in Windows (the Windows key never reaches a page).
  function keySnap(w, key) {
    const s = w.max ? null : w.snap;
    const is = (z) => !!s && sameZone(s, z);
    const [L, R] = LAYOUTS[0];
    const [TL, TR, BL, BR] = LAYOUTS[5];
    const go = (z) => snapTo(w, { zone: z }, { assist: false });
    if (key === 'ArrowLeft') { if (is(R)) unsnap(w); else if (is(TR)) go(TL); else if (is(BR)) go(BL); else if (!is(L)) snapTo(w, { zone: L, layout: 0, index: 0 }); }
    else if (key === 'ArrowRight') { if (is(L)) unsnap(w); else if (is(TL)) go(TR); else if (is(BL)) go(BR); else if (!is(R)) snapTo(w, { zone: R, layout: 0, index: 1 }); }
    else if (key === 'ArrowUp') {
      if (is(L)) go(TL); else if (is(R)) go(TR); else if (is(BL)) go(L); else if (is(BR)) go(R);
      else if (!w.max) snapTo(w, { max: true });
    } else if (w.max) { toggleMax(w); }
    else if (is(L)) go(BL);
    else if (is(R)) go(BR);
    else if (is(TL)) go(L);
    else if (is(TR)) go(R);
    else if (s) unsnap(w);
    else minimise(w);
  }

  window.addEventListener('keydown', (e) => {
    const chord = e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
    if (chord && e.code === 'KeyD' && !mobile.matches) {
      e.preventDefault();
      e.stopPropagation();
      toggle();
      return;
    }
    if (!S.on) return;
    if (e.code === 'CapsLock') { showCaps(e); holdPan(true); return; }
    if (e.key === 'Escape') {
      if (panHeld) holdPan(false);
      if (S.picked.size && !e.target.closest?.('.dw, .desk-label')) pick([]);
      if (!menu.hidden) { e.preventDefault(); e.stopPropagation(); hideMenu(); return; }
      if (!assistEl.hidden) { e.preventDefault(); e.stopPropagation(); closeAssist(); return; }
      if (flyOwner) { hideFlyout(); }
    }
    const zoomKey = chord && { Digit0: () => zoomTo(1), Digit9: fitAll, Equal: () => zoomTo(cam.z * 1.25), Minus: () => zoomTo(cam.z / 1.25), KeyT: () => addNote(), KeyP: () => ink.toggle() }[e.code];
    if (zoomKey) {
      e.preventDefault();
      e.stopPropagation();
      zoomKey();
      return;
    }
    if (chord && e.key.startsWith('Arrow') && S.focus && !S.focus.min) {
      e.preventDefault();
      e.stopPropagation();
      closeAssist();
      keySnap(S.focus, e.key);
    }
  }, true);

  // ------------------------------------------------------------------ on and off
  function build() {
    desk = el('div', 'desk');
    desk.hidden = true;
    area = el('div', 'desk-area');
    hint = el('div', 'desk-hint', '<p>Click a session in the sidebar to open it in a window.</p><p class="desk-keys">Drag a window to an edge, a corner or the top to snap it · Alt+Shift+arrows · Alt+Shift+D leaves window mode</p><p class="desk-keys">Drag the background (or hold Caps Lock and drag) to move around · Ctrl+wheel zooms · double-click to write a text</p>');
    preview = el('div', 'desk-preview');
    flyout = el('div', 'snapfly');
    peek = el('div', 'desk-peek');
    assistEl = el('div', 'assist');
    assistEl.hidden = true;
    grid = el('div', 'desk-grid');
    world = el('div', 'desk-world');
    guides = [el('div', 'desk-guide v'), el('div', 'desk-guide h')];
    marquee = el('div', 'desk-marquee');
    panSheet = el('div', 'desk-pan');
    lostBtn = button('desk-lost', `${icon('fit')}<span>Back to your windows</span>`, 'Show everything (Alt+Shift+9)', () => fitAll());
    lostBtn.hidden = true;
    for (const x of [marquee, panSheet, ...guides]) x.hidden = true;
    buildLabelBar();
    ink = window.DeskInk({
      area, world, cam, inks: INKS, pointer, toWorld, toScreen, inView, holdPan, addNote,
      menu: openMenu,
      textDone: () => pick([]),
      keep: () => { keepNext = true; },
      overWindow: (p) => S.wins.some((w) => {
        if (w.min) return false;
        const r = rectOf(w);
        return p.x > r.x + 2 && p.x < r.x + r.w - 2 && p.y > r.y + 2 && p.y < r.y + r.h - 2;
      }),
      changed() {
        for (const x of S.picked) if (x.ink && !ink.shapes().includes(x)) S.picked.delete(x); // deleted
        touched = Date.now();
        save();
        cull();
        showHint();
      },
      mode(active) {
        if (active) { hideMenu(); closeAssist(); hidePopup(); pick([]); }
        drawBtn.classList.toggle('on', active);
        drawBtn.setAttribute('aria-pressed', String(active));
        showHint();
      },
    });
    area.append(grid, hint, world, preview, peek, ...guides, marquee, labelBar, lostBtn, flyout, assistEl, panSheet);
    bar = el('div', 'taskbar');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Taskbar');
    const arrange = button('tb-btn', icon('arrange'), 'Arrange windows', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      openMenu([['Tile windows', tile], ['Cascade', cascade], ['Show desktop', showDesktop], null, ['Earlier layouts…', () => showPast(r.left, r.top - 420)], null, ['Leave window mode', toggle]], r.left, r.top - 210);
    });
    const zooming = el('div', 'tb-zoom');
    drawBtn = button('tb-btn tb-draw', icon('draw'), 'Draw on the desktop (Alt+Shift+P)', () => ink.toggle());
    zoomBtn = button('tb-pct', '100%', 'Zoom, and the places with a text', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      const places = S.notes.filter((n) => n.text).slice(0, 14).map((n) => [`Go to: ${n.text.split('\n')[0].slice(0, 32)}`, () => goToBlock(n)]);
      const items = [['100%  (Alt+Shift+0)', () => zoomTo(1)], ['50%', () => zoomTo(0.5)], ['25%', () => zoomTo(0.25)], ['Show everything  (Alt+Shift+9)', fitAll], ...(places.length ? [null, ...places] : [])];
      openMenu(items, r.left, r.top - 30 * items.length - 20);
    });
    capsPill = el('span', 'tb-caps', 'CAPS');
    capsPill.title = 'Caps Lock is on';
    capsPill.hidden = true;
    zooming.append(
      button('tb-btn', icon('out'), 'Zoom out (Alt+Shift+-, Ctrl+wheel)', () => zoomTo(cam.z / 1.25)),
      zoomBtn,
      button('tb-btn', icon('in'), 'Zoom in (Alt+Shift+=)', () => zoomTo(cam.z * 1.25)),
      button('tb-btn', icon('fit'), 'Show everything (Alt+Shift+9)', () => fitAll()),
      button('tb-btn', icon('text'), 'Write a text on the desktop (Alt+Shift+T, or double-click the background)', () => addNote()),
      drawBtn,
      capsPill,
    );
    barItems = el('div', 'tb-items');
    const show = button('tb-show', '', 'Show desktop (minimise all, or bring them back)', showDesktop);
    usageBtn = button('tb-btn tb-usage', icon('gauge'), 'Keep the usage panel above the windows', () => {
      winStorage('wt.desk.usage', usageOnTop() ? '0' : '1');
      seatUsage();
    });
    bar.append(arrange, zooming, barItems, usageBtn, show);
    popup = el('div', 'tb-popup');
    popup.hidden = true;
    popup.addEventListener('pointerenter', () => clearTimeout(popTimer));
    popup.addEventListener('pointerleave', leavePopup);
    menu = el('div', 'desk-menu');
    menu.hidden = true;
    menu.setAttribute('role', 'menu');
    document.body.append(menu);
    desk.append(area, bar, popup);
    termsEl.append(desk);

    flyout.addEventListener('pointerenter', () => clearTimeout(flyTimer));
    flyout.addEventListener('pointerleave', leaveFlyout);
    assistEl.addEventListener('pointerdown', (e) => { if (!e.target.closest('.as-card')) closeAssist(); });
    document.addEventListener('pointerdown', (e) => {
      if (!menu.hidden && !menu.contains(e.target)) hideMenu();
      if (!assistEl.hidden && !assistEl.contains(e.target)) closeAssist();
    }, true);
    area.addEventListener('contextmenu', (e) => {
      if (!isBackground(e.target)) return;
      e.preventDefault();
      const { px, py } = pointer(e);
      const p = toWorld(px, py), s = ink.hit(p);
      openMenu([...(s ? [['Edit this drawing', () => ink.enter({ pick: s })], ['Delete this drawing', () => ink.remove([s])], null] : []),
        ['Draw on the canvas  (Alt+Shift+P)', () => ink.enter()], ['Write a text here', () => addNote(p)], ...(panelAvailable('files') ? [['New Files window', () => newFiles()]] : []), ['Show everything', fitAll], null, ['Tile windows', tile], ['Cascade', cascade], ['Show desktop', showDesktop], null, ['Earlier layouts…', () => showPast(e.clientX, e.clientY)], null, ['Leave window mode', toggle]], e.clientX, e.clientY);
    });
    bindCanvas();

    // The sidebar's drags land here.
    const at = (e) => { const b = area.getBoundingClientRect(); return { px: e.clientX - b.left, py: e.clientY - b.top }; };
    desk.addEventListener('dragover', (e) => {
      if (!external) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const { px, py } = at(e);
      if (cam.z === 1) dragFlyout(px, py);
      const t = snapAt(px, py);
      const k = cam.z;
      showPreview(t || { zone: zone((px - 160 * k) / area.clientWidth, (py - 17 * k) / area.clientHeight, 320 * k / area.clientWidth, 200 * k / area.clientHeight) }, null, t ? screenHere() : null);
    });
    desk.addEventListener('dragleave', (e) => { if (external && !desk.contains(e.relatedTarget)) { showPreview(null); hideFlyout(); } });
    desk.addEventListener('drop', (e) => {
      if (!external) return;
      e.preventDefault();
      e.stopPropagation();
      const d = external;
      const { px, py } = at(e);
      const t = snapAt(px, py);
      dragEnd();
      dropExternal(d, px, py, t);
    });
    document.addEventListener('dragend', dragEnd);
    document.addEventListener('drop', () => setTimeout(dragEnd, 0), true);

    // The usage panel is made when its first numbers arrive, which can be after the desktop is up.
    new MutationObserver(() => { if (S.on) seatUsage(); }).observe(document.body, { childList: true });

    let resizeFrame = 0;
    new ResizeObserver(() => {
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        if (!S.on) return;
        closeAssist();
        const { W, H } = size();
        if (W && H) for (const w of S.wins) paint(w, W, H);
        showCamera(false);
        fitSoon(120);
      });
    }).observe(area);
  }

  // The floating usage panel is a widget of the desktop: under the windows, so it never covers their buttons, until
  // the taskbar button lifts it.
  const usageOnTop = () => winStorage('wt.desk.usage') === '1';
  let watchedUsage = null;
  function seatUsage() {
    const u = document.getElementById('usage');
    usageBtn.hidden = !u || u.hidden;
    usageBtn.classList.toggle('on', usageOnTop());
    usageBtn.setAttribute('aria-pressed', String(usageOnTop()));
    if (!u) return;
    if (u !== watchedUsage) { watchedUsage = u; new MutationObserver(seatUsage).observe(u, { attributes: true, attributeFilter: ['hidden'] }); }
    u.classList.toggle('ontop', S.on && usageOnTop());
    const home = S.on ? area : document.body;
    // Under the layer of the windows (it comes before it).
    if (u.parentElement !== home) { if (S.on) area.insertBefore(u, world); else home.append(u); }
  }

  function markButtons() {
    for (const b of document.querySelectorAll('.desk-btn')) {
      b.hidden = mobile.matches;
      b.classList.toggle('on', S.on);
      b.setAttribute('aria-pressed', String(S.on));
    }
  }

  // The first time, the panes of the split view become the windows.
  function seed() {
    const leaves = leavesOf().filter((l) => l.kind === 'tab' && l.tabId && l._r && state.tabs.some((t) => t.id === l.tabId));
    if (leaves.length < 2) return;
    // The fractions of the area the panes had (the desktop's is another size).
    const all = leavesOf().filter((l) => l._r);
    const W = Math.max(...all.map((l) => l._r.x + l._r.w)), H = Math.max(...all.map((l) => l._r.y + l._r.h));
    for (const l of leaves) {
      const w = create('term', { tabId: l.tabId, gid: sessionOf(l.tabId) });
      w.snap = zone(l._r.x / W, l._r.y / H, l._r.w / W, l._r.h / H);
    }
  }

  function enable({ fromSplit = true } = {}) {
    if (S.on || mobile.matches) return;
    const seeded = fromSplit && !S.wins.length;
    S.on = true;
    S.wanted = true;
    desk.hidden = false;
    mainEl.classList.add('deskmode');
    $('#splitters').hidden = true;
    $('#panebars').hidden = true;
    if (seeded && listed) seed();
    for (const kind of PANELS) if (!panelEl(kind).hidden) adoptPanel(kind);
    if (fromSplit && state.active && state.tabs.some((t) => t.id === state.active)) place(state.active);
    else if (!S.focus) { S.focus = topWin(); markFocus(); }
    markButtons();
    seatUsage();
    for (const w of S.wins) w.headKey = '';
    barKey = '';
    showCamera(false);
    commit({ focus: true, delay: 30 });
  }

  function disable({ keepWanted = false } = {}) {
    if (!S.on) return;
    const front = byTop(S.wins.filter((w) => !w.min && w.kind !== 'term'))[0];
    const panelInFront = front && front === S.focus ? front.kind : null;
    closeAssist();
    hideFlyout();
    hidePopup();
    hideMenu();
    dragEnd();
    holdPan(false);
    ink.exit();
    pick([]);
    for (const w of S.wins.filter((x) => x.kind !== 'term' && x.kind !== 'ssh')) {
      // Kept for when the mode comes back.
      pendingPanels.set(w.kind, savedWin(w));
    }
    S.on = false;
    S.wanted = keepWanted;
    // The split view shows one panel: the one in front stays open, the others close.
    for (const w of [...S.wins]) {
      if (w.kind === 'term') continue;
      const api = panelApi(w.kind);
      releasePanel(w.kind);
      remove(w);
      if ((w.kind !== panelInFront || extras.has(w.kind)) && api && api.isOpen()) api.close({ keepFocus: true });
    }
    for (const v of state.views.values()) { v.el.style.cssText = ''; if (v.el.parentElement !== termsEl) termsEl.append(v.el); }
    desk.hidden = true;
    mainEl.classList.remove('deskmode');
    seatUsage();
    // Panes of panels that are no longer open go.
    for (const l of leavesOf()) {
      if (l.kind !== 'tab' && panelEl(l.kind).hidden && leavesOf().length > 1) removeLeaf(l, { closePanelToo: false });
    }
    // Split panes come back as they were; a single pane shows the terminal last used.
    const panes = leavesOf().filter((l) => l.kind === 'tab' && state.tabs.some((t) => t.id === l.tabId));
    const using = state.tabs.some((t) => t.id === state.active) ? state.active : null;
    if (using && (leavesOf().length < 2 || panes.some((l) => l.tabId === using))) placeTab(using);
    else if (panes.length) { layout.focus = panes[0]; state.active = panes[0].tabId; winStorage('wt.active', state.active); }
    else if (using) placeTab(using);
    else if (state.tabs.length) setTimeout(() => activate(state.tabs[0].id), 0);
    markButtons();
    barKey = null;
    relayout();
    // The split view draws what it shows; the others give their renderers back.
    clearTimeout(glTimer);
    for (const w of S.wins) { stopWaking(w); w.still = false; w.el.classList.remove('still'); }
    for (const v of state.views.values()) if (!v.el.classList.contains('visible')) setWebgl(v, false);
    for (const v of state.views.values()) if (v.el.classList.contains('visible')) setWebgl(v, true);
    saveNow();
  }

  function toggle() {
    if (mobile.matches) return;
    if (S.on) disable();
    else {
      enable();
      // The panels that were windows before come back.
      if (listed) reopenPanels();
    }
    saveNow();
  }

  const atOf = (d) => (Array.isArray(d.a) && d.a.every(Number.isFinite) ? { x: d.a[0], y: d.a[1] } : { x: 0, y: 0 });

  function load() {
    let saved = null;
    try { saved = JSON.parse(winStorage('wt.desk') || 'null'); } catch { /* none */ }
    return saved && typeof saved === 'object' ? saved : null;
  }

  // Makes the windows and texts of a saved desktop; says whether window mode was on.
  function readDesk(saved) {
    if (Array.isArray(saved.draw)) ink.load(saved.draw);
    S.geo = saved.geo && typeof saved.geo === 'object' ? saved.geo : {};
    if (Array.isArray(saved.cam) && saved.cam.every(Number.isFinite)) Object.assign(cam, { x: saved.cam[0], y: saved.cam[1], z: clamp(saved.cam[2], MIN_Z, 1) });
    for (const n of Array.isArray(saved.notes) ? saved.notes.slice(0, 200) : []) {
      if (n && Number.isFinite(n.x) && Number.isFinite(n.y) && typeof n.t === 'string' && n.t) createNote(n.x, n.y, n.t.slice(0, 500), Number(n.s) || 40, Number(n.c) || 0);
    }
    for (const d of Array.isArray(saved.wins) ? saved.wins.slice(0, 60) : []) {
      if (!d || !Array.isArray(d.r) || !d.r.every(Number.isFinite)) continue;
      const snap = d.s && [d.s.x, d.s.y, d.s.w, d.s.h].every(Number.isFinite) ? zone(d.s.x, d.s.y, d.s.w, d.s.h) : null;
      if (d.k === 'term' && typeof d.t === 'string') {
        create('term', { tabId: d.t, gid: typeof d.g === 'string' ? d.g : d.t, rect: { x: d.r[0], y: d.r[1], w: d.r[2], h: d.r[3] }, at: atOf(d), snap, max: !!d.m, min: !!d.n, rolled: !!d.u, z: Number(d.z) || null });
      } else if (/^files\d+$/.test(d.k) || (PANELS.includes(d.k) && d.k !== 'ssh')) {
        if (/^files\d+$/.test(d.k)) addFilesKind(d.k);
        pendingPanels.set(d.k, { ...d, s: snap });
      }
    }
    S.focus = topWin();
    markFocus();
    return !!saved.on;
  }

  build();
  let own = false; // this window has a desktop of its own (it was reloaded), not just the browser's latest
  try { own = sessionStorage.getItem('wt.desk') !== null; } catch { /* private mode */ }
  const loaded = load();
  S.wanted = loaded ? readDesk(loaded) : false;
  savedAt = loaded?.at || 0;
  lastData = JSON.stringify(deskData());
  for (const type of ['pointerdown', 'pointerup', 'keydown', 'wheel']) window.addEventListener(type, () => { touched = Date.now(); }, { capture: true, passive: true });
  for (const b of document.querySelectorAll('.desk-btn')) b.addEventListener('click', toggle);
  window.addEventListener('pagehide', () => {
    saveNow();
    // The page is going: one request that outlives it.
    if (synced && unsent) files('PUT', '/write', putBody(STORE, unsent), true).catch(() => {});
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { saveNow(); flush(); } });
  mobile.addEventListener('change', () => {
    if (mobile.matches) disable({ keepWanted: S.on || S.wanted });
    else if (S.wanted) { enable({ fromSplit: false }); reopenPanels(); }
    markButtons();
  });
  markButtons();

  const api = {
    on: () => S.on,
    apply, shownTabs, hostFor, place, sync, onList, dragStart, dragEnd, openSaved, apps, probeReply, toggle, renderers, redraw, newFiles,
    start() {
      if (S.wanted && !mobile.matches) enable({ fromSplit: false });
      syncStore(own, loaded);
    },
  };
  return api;
})();
window.Desk.start();
