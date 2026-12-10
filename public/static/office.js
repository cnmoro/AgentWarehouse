'use strict';
// Office view: the sessions as people in a top-down pixel-art office, in the style of old online RPGs.
// The art is open LPC art (see /static/office/CREDITS.txt): floors, walls, furniture and office things packed into
// /static/office/atlas.png (+ atlas.json), and people composed from the LPC character generator's layers into
// /static/office/people.png (tools/office-art/ builds both).
//  - The plan is made from the sidebar: a band of rooms along the windows at the back (one per folder, plus a
//    conference room and a kitchen), the sessions outside folders at desks on the open floor, a reception at the
//    main door. Each room has its own floor, wallpaper, desks and door.
//  - Someone whose terminal prints types at their laptop; idle people walk (around the furniture, through the
//    doors) to the cooler, the coffee machine, the copier, the conference room, the couch or a colleague and come
//    back; after a long quiet they doze off; an ended session leaves an empty chair. Light follows the clock.
//  - Drag to look around, wheel or pinch to zoom; click someone for a speech balloon with their live screen and a
//    line to type into it; double-click, or "Open", goes to that session.
(() => {
  const T = 32;
  const LEVELS = [0.3, 0.4, 0.5, 0.75, 1, 1.5, 2, 3, 4];
  const WORK_MS = 5000;
  const SLEEP_MS = 20 * 60 * 1000;
  const SPEED = 2.6; // tiles per second
  const FACE = 2; // rows of wall face under an inner wall
  const OUTER = 3; // rows of the outer north wall (with the windows)

  // ================================================================ helpers
  function hash(s) {
    let h = 2166136261;
    for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function rng(seed) {
    let a = (seed >>> 0) || 1;
    return () => { a ^= a << 13; a >>>= 0; a ^= a >> 17; a ^= a << 5; a >>>= 0; return a / 4294967296; };
  }
  const pick = (r, arr) => arr[Math.floor(r() * arr.length) % arr.length];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ================================================================ state
  let root = null;
  let cv = null;
  let ctx = null;
  let ov = null;
  let octx = null;
  let open = false;
  let raf = 0;
  let level = 4;
  const cam = { x: 0, y: 0 };
  let world = null;
  let sig = '';
  let sigAt = 0;
  const people = new Map();
  let particles = [];
  let hover = null;
  let selected = null;
  let sky = 'auto';
  let lastFrame = 0;
  let floorCache = null;
  let balloon = null;
  let screenTimer = 0;
  let screenTab = null;
  let userMoved = false;
  let frozen = false; // tests: keep a made-up office on screen
  const P = () => 1;
  const Z = () => LEVELS[level];

  // ================================================================ art
  const art = { atlas: null, people: null, map: null, ready: false, failed: false, loading: null };
  function loadArt() {
    if (art.loading) return art.loading;
    const img = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
    art.loading = Promise.all([img('/static/office/atlas.png'), img('/static/office/people.png'), fetch('/static/office/atlas.json').then((r) => r.json())])
      .then(([a, p, m]) => { art.atlas = a; art.people = p; art.map = m; art.ready = true; floorCache = null; })
      .catch(() => { art.failed = true; });
    return art.loading;
  }
  // Draws a piece with the top left of its untrimmed cut at x, y.
  function spr(g, name, x, y) {
    const m = art.map[name];
    if (!m) return;
    const [ax, ay, w, h, ox, oy] = m;
    g.drawImage(art.atlas, ax, ay, w, h, Math.round(x + ox), Math.round(y + oy), w, h);
  }
  // Anchored by the bottom middle of the cut.
  function sprAt(g, name, cx, by) {
    const m = art.map[name];
    if (!m) return;
    spr(g, name, cx - m[6] / 2, by - m[7]);
  }

  // ================================================================ sessions from the page
  function sessions() {
    const tabs = Array.isArray(state.tabs) ? state.tabs : [];
    const groups = Array.isArray(state.groups) ? state.groups : tabs.map((t) => ({ id: t.id, name: t.name }));
    const byGroup = new Map(groups.map((g) => [g.id, []]));
    for (const t of tabs) {
      const g = state.groups ? t.group : t.id;
      if (byGroup.has(g)) byGroup.get(g).push(t);
    }
    return groups.map((g) => ({ id: g.id, name: g.name || 'Session', folder: g.folder || null, tabs: byGroup.get(g.id) || [] }));
  }
  function statusOf(s, now = Date.now()) {
    if (!s.tabs.some((t) => t.alive !== false)) return 'gone';
    const last = Math.max(0, ...s.tabs.map((t) => t.changedAt || 0));
    if (last && now - last < WORK_MS) return 'working';
    if (last && now - last > SLEEP_MS) return 'asleep';
    return 'idle';
  }

  // ================================================================ the floor plan
  // Cells: floor (a material), trim (the top of a wall, seen from above), face (the front of a wall, under a
  // trim), each with a "solid" flag for walking. Things (furniture, people) are drawn in the order of their feet.
  const WALLS = ['w_blue', 'w_panel', 'w_stripe', 'w_green', 'w_red', 'w_mustard', 'w_stripe_gold', 'w_damask', 'w_cream'];
  const ROOM_FLOORS = ['f_wood', 'f_wood_dark', 'f_wood_square', 'c_slate', 'c_green', 'c_blue', 'c_red', 'c_gold', 'c_tan', 'f_wood_gray'];
  const DESKS = ['desk_drawers', 'desk_hutch', 'desk_books'];

  function teamSize(n) {
    if (n === 1) return { iw: 8, ih: 5, kind: 'office' };
    const cols = clamp(Math.ceil(Math.sqrt(n * 1.3)), 1, 4);
    const rows = Math.ceil(n / cols);
    return { iw: Math.max(8, cols * 3 + 3), ih: rows * 3 + 2, cols, rows, kind: 'team' };
  }

  function layout(list) {
    const folders = Array.isArray(state.folders) ? state.folders : [];
    const rooms = [];
    for (const f of folders) {
      const members = list.filter((s) => s.folder === f.id);
      if (!members.length) continue;
      rooms.push({ id: f.id, name: f.name || 'Room', members, seed: hash(f.id + f.name), ...teamSize(members.length) });
    }
    rooms.sort((a, b) => b.ih - a.ih); // rooms of a height share a band
    rooms.splice(Math.min(1, rooms.length), 0, { id: 'conference', name: 'Conference room', kind: 'conference', members: [], seed: 7, iw: 10, ih: 6 });
    rooms.push({ id: 'kitchen', name: 'Kitchen', kind: 'kitchen', members: [], seed: 11, iw: 11, ih: 6 });
    const loose = list.filter((s) => !s.folder || !folders.some((f) => f.id === s.folder));

    // Open floor: desks in rows on the left, the reception on the right.
    const bcols = clamp(Math.ceil(Math.sqrt(loose.length * 1.6)), 1, 10);
    const brows = Math.max(1, Math.ceil(loose.length / bcols));
    const bullW = Math.max(10, bcols * 3 + 3);
    const bullH = brows * 3 + 3;
    const recW = 12;
    const sumW = rooms.reduce((a, r) => a + r.iw + 1, 0);
    let inner = Math.max(bullW + recW, 30, Math.min(sumW - 1, 56));
    if (sumW > inner * 2) inner = Math.ceil(sumW / Math.ceil(sumW / (inner * 1.5)));
    inner = Math.max(inner, ...rooms.map((r) => r.iw + 4));
    // x = 0 is the left wall, rooms from x = 1, each followed by its right wall; x = inner + 1 is the right wall.

    // Bands of rooms; every band after the first leaves a 3-tile aisle on alternate sides.
    const bands = [];
    let cur = [];
    let used = 0;
    const nb = Math.ceil(sumW / (inner + 1));
    const target = sumW / nb;
    for (const r of rooms) {
      const room = bands.length ? inner - 3 : inner + 1;
      if (cur.length && (used + r.iw + 1 > room || (used + (r.iw + 1) / 2 > target && bands.length < nb - 1))) { bands.push(cur); cur = []; used = 0; }
      cur.push(r);
      used += r.iw + 1;
    }
    bands.push(cur);
    const halls = [];
    let y = 1 + OUTER; // row 0 is the top of the outer wall, then its face
    bands.forEach((band, bi) => {
      const aisleLeft = bi && bi % 2 === 0;
      const avail = !bi ? inner + 1 : aisleLeft ? inner - 2 : inner - 3; // up to the right wall
      const sum = band.reduce((a, r) => a + r.iw + 1, 0);
      let extra = avail - sum;
      band.forEach((r, i) => { const add = i === band.length - 1 ? extra : Math.floor((avail - sum) / band.length); r.iw += add; extra -= add; });
      const ih = Math.max(...band.map((r) => r.ih));
      let x = aisleLeft ? 4 : 1;
      if (bi) y += 1; // the trim row above this band
      for (const r of band) {
        r.x = x; r.y = y + (bi ? FACE : 0); r.ih = ih; r.band = bi;
        x += r.iw + 1;
      }
      if (bi) halls.push({ x: aisleLeft ? 1 : inner - 2, y: y - 1, w: 3, h: ih + FACE + 2 });
      y += (bi ? FACE : 0) + ih; // the band's south wall is at y
      y += 1 + FACE; // trim and the faces under it
      if (bi < bands.length - 1) { halls.push({ x: 1, y: y - FACE, w: inner, h: FACE + 2 }); y += 2; }
    });
    const openY = y; // first walkable row of the open floor
    const openH = Math.max(bullH, 9);
    const H = openY + openH + 1; // the last row is the bottom wall
    const w = {
      W: inner + 2, H, rooms, inner, openY, openH, bullW, recW, loose, bcols,
      cells: [], things: [], seats: new Map(), spots: [], visits: [], lights: [], windows: [], signs: [], doors: [], rugs: [], screens: [],
    };
    for (let i = 0; i < w.W * w.H; i++) w.cells.push({ floor: null, trim: false, face: null, solid: false });
    buildShell(w, halls);
    for (const r of rooms) furnishRoom(w, r);
    furnishOpen(w);
    settle(w);
    w.grid = grid(w);
    return w;
  }

  const cell = (w, x, y) => (x >= 0 && y >= 0 && x < w.W && y < w.H ? w.cells[y * w.W + x] : null);
  function setFloor(w, x0, y0, wd, ht, mat) {
    for (let y = y0; y < y0 + ht; y++) for (let x = x0; x < x0 + wd; x++) {
      const c = cell(w, x, y);
      if (c) c.floor = { mat, x0, y0, wd, ht };
    }
  }
  function setTrim(w, x, y) { const c = cell(w, x, y); if (c) { c.trim = true; c.solid = true; c.face = null; } }
  function hTrim(w, x0, x1, y) { for (let x = x0; x <= x1; x++) setTrim(w, x, y); }
  function vTrim(w, x, y0, y1) { for (let y = y0; y <= y1; y++) setTrim(w, x, y); }
  // A wall face, x0..x1 inclusive, rows y..y+rows-1 (cells that are wall tops stay so).
  function setFace(w, x0, x1, y, rows, style) {
    for (let x = x0; x <= x1; x++) for (let k = 0; k < rows; k++) {
      const c = cell(w, x, y + k);
      if (!c || c.trim) continue;
      c.face = { style, k, rows, run: [x0, x1] };
      c.solid = true;
    }
  }

  function buildShell(w, halls) {
    const { W, H, inner } = w;
    hTrim(w, 0, W - 1, 0);
    hTrim(w, 0, W - 1, H - 1);
    vTrim(w, 0, 0, H - 1);
    vTrim(w, W - 1, 0, H - 1);
    setFace(w, 1, W - 2, 1, OUTER, 'w_window');
    for (let x = 1; x < W - 1; x++) w.windows.push({ x, y: 1 + OUTER });
    for (const h of halls) setFloor(w, h.x, h.y, h.w, h.h, 'f_wood_gray');
    setFloor(w, 1, w.openY - FACE, inner - w.recW, w.openH + FACE, 'c_slate');
    setFloor(w, W - 1 - w.recW, w.openY - FACE, w.recW, w.openH + FACE, 'f_marble');
    for (const r of w.rooms) {
      const R = rng(r.seed);
      r.wall = r.kind === 'kitchen' ? 'w_cream' : r.kind === 'conference' ? 'w_damask' : pick(R, WALLS);
      r.mat = r.kind === 'kitchen' ? 'f_kitchen' : r.kind === 'conference' ? 'f_wood' : r.kind === 'office' ? 'c_red' : pick(R, ROOM_FLOORS);
      const top = r.y - (r.band ? FACE : 0);
      setFloor(w, r.x, top, r.iw, r.ih + (r.band ? FACE : 0), r.mat);
      const south = r.y + r.ih;
      hTrim(w, r.x - 1, r.x + r.iw, south);
      if (r.band) { hTrim(w, r.x - 1, r.x + r.iw, top - 1); setFace(w, r.x, r.x + r.iw - 1, top, FACE, r.wall); }
      vTrim(w, r.x - 1, r.band ? top - 1 : 0, south);
      vTrim(w, r.x + r.iw, r.band ? top - 1 : 0, south);
      setFace(w, r.x - 1, r.x + r.iw, south + 1, FACE, 'w_stone');
      // the door: somewhere along the south wall, opening onto whatever is south of it
      r.doorX = r.x + 1 + Math.floor(R() * Math.max(1, r.iw - 2));
      const dc = cell(w, r.doorX, south);
      dc.trim = false; dc.solid = false; dc.floor = { mat: r.mat, x0: r.x, y0: top, wd: r.iw, ht: r.ih + (r.band ? FACE : 0) + 1 };
      for (let k = 1; k <= FACE; k++) { const c = cell(w, r.doorX, south + k); c.solid = false; c.face = null; c.door = k === FACE ? 'door' : 'frame'; c.floor = c.floor || { mat: 'f_wood_gray', x0: 0, y0: 0, wd: 1, ht: 1 }; }
      w.doors.push({ x: r.doorX, y: south + FACE, room: r });
      w.signs.push({ x: r.doorX + 0.5, y: south + 0.5, room: r });
    }
    // the main entrance: a gap in the bottom wall, in the reception
    w.mainDoor = { x: W - 1 - Math.ceil(w.recW / 2) - 1, y: H - 1 };
    for (const dx of [0, 1]) { const c = cell(w, w.mainDoor.x + dx, H - 1); c.trim = false; c.solid = false; c.floor = { mat: 'f_marble', x0: 0, y0: 0, wd: 1, ht: 1 }; c.entrance = true; }
  }

  // A thing to draw: sprite name, bottom middle (in world px), and the cells it blocks.
  function thing(w, name, cx, by, block = [], extra = {}) {
    const t = { name, x: cx, y: by, block, ...extra };
    w.things.push(t);
    return t;
  }
  // Nothing may stand in a doorway's way in or out: such things go; then the rest block their cells.
  function settle(w) {
    const keep = new Set();
    for (const d of w.doors) { keep.add(`${d.x},${d.y + 1}`); keep.add(`${d.x},${d.y - FACE - 1}`); }
    for (const dx of [0, 1]) keep.add(`${w.mainDoor.x + dx},${w.H - 2}`);
    const gone = [];
    w.things = w.things.filter((t) => {
      if (!t.block.some(([x, y]) => keep.has(`${x},${y}`))) return true;
      gone.push(t);
      return false;
    });
    w.spots = w.spots.filter((s) => !gone.some((t) => Math.hypot(t.x / T - s.x, t.y / T - s.y) < 2.2));
    for (const t of w.things) for (const [x, y] of t.block) { const c = cell(w, x, y); if (c) c.solid = true; }
  }
  // A thing standing on cell (x, y), blocking it.
  const on = (w, name, x, y, extra) => thing(w, name, (x + 0.5) * T, (y + 1) * T, [[x, y]], extra);

  // A desk with a laptop and a chair; the person sits behind it, facing us.
  function desk(w, s, x, y, zone, R, style) {
    const deskName = style || pick(R, DESKS);
    const rs = rng(hash(s.id));
    const laptop = pick(rs, ['black', 'white']);
    const chair = pick(rs, ['chair_S', 'chair14', 'chair16', 'armchair_S', 'armchair_S_blue', 'armchair_S_green']);
    const seat = { x: x + 1, y: y + 0.7, zone, laptop, chair, desk: deskName };
    w.seats.set(s.id, seat);
    thing(w, chair, (x + 1) * T, (y + 1) * T - 2, [], { chairOf: s.id, under: true });
    thing(w, deskName, (x + 1) * T, (y + 2) * T, [[x, y + 1], [x + 1, y + 1]], { deskOf: s.id });
    w.visits.push({ id: s.id, x: x + 2.5, y: y + 0.6, zone: zone.id, face: 'W' });
    return seat;
  }

  function furnishRoom(w, r) {
    const R = rng(r.seed ^ 0x5bd1e995);
    const x0 = r.x;
    const y0 = r.y;
    const lamp = (x, y) => w.lights.push({ x, y, r: 3.2, col: [255, 210, 140] });
    if (r.kind === 'kitchen') {
      ['counter', 'counter', 'sink', 'counter_board', 'stove', 'counter_drawers', 'counter2'].forEach((n, i) => on(w, n, x0 + i, y0));
      thing(w, 'coffee', (x0 + 0.5) * T, y0 * T + 6, [], { over: true });
      thing(w, 'coffee_cup', (x0 + 1.4) * T, y0 * T + 4, [], { over: true });
      on(w, 'fridge', x0 + 7, y0);
      on(w, 'cooler', x0 + 8, y0);
      on(w, 'bin_tall_green', x0 + 9, y0);
      w.spots.push({ x: x0 + 0.5, y: y0 + 1.7, face: 'N', what: 'coffee', zone: r.id }, { x: x0 + 7.5, y: y0 + 1.7, face: 'N', what: 'fridge', zone: r.id },
        { x: x0 + 8.5, y: y0 + 1.7, face: 'N', what: 'water', zone: r.id });
      const wide = r.iw >= 18;
      const ty = y0 + 3;
      // round tables with a chair at each side, as many as fit (leaving the lounge in a wide kitchen)
      for (let tx = x0 + 3; tx + 3 <= x0 + r.iw - (wide ? 8 : 3); tx += 6) {
        thing(w, 'table_round', (tx + 1) * T, (ty + 2) * T - 4, [[tx, ty + 1], [tx + 1, ty + 1]]);
        thing(w, 'chair_E', (tx - 0.3) * T, (ty + 1.75) * T, [], { under: true });
        thing(w, 'chair_W', (tx + 2.3) * T, (ty + 1.75) * T, [], { under: true });
        w.spots.push({ x: tx - 0.3, y: ty + 1.6, face: 'E', what: 'chat', zone: r.id, sit: true }, { x: tx + 2.3, y: ty + 1.6, face: 'W', what: 'chat', zone: r.id, sit: true });
        lamp(tx + 1, ty + 1);
      }
      if (wide) {
        // a lounge: a couch and armchairs around a rug, a reading lamp, plants
        const lx = x0 + r.iw - 6;
        const ly = y0 + 1;
        w.rugs.push({ mat: 'r_green', x: lx, y: ly, wd: 5, ht: Math.min(4, r.ih - 1) });
        on(w, 'bookshelf2', lx - 1, y0);
        thing(w, 'sofa_S_red', (lx + 2.5) * T, (ly + 1) * T, [[lx + 1, ly], [lx + 2, ly], [lx + 3, ly]]);
        thing(w, 'armchair_E_red', (lx + 0.5) * T, (ly + 2) * T, [[lx, ly + 1]]);
        thing(w, 'armchair_W_red', (lx + 4.5) * T, (ly + 2) * T, [[lx + 4, ly + 1]]);
        thing(w, 'ottoman', (lx + 2.5) * T, (ly + 2) * T + 4, [[lx + 2, ly + 1]]);
        on(w, 'lamp', lx + 5, y0);
        on(w, 'plant', x0 + r.iw - 1, y0 + r.ih - 1);
        w.spots.push({ x: lx + 2, y: ly + 0.95, face: 'S', what: 'rest', zone: r.id, sit: true }, { x: lx + 3, y: ly + 0.95, face: 'S', what: 'rest', zone: r.id, sit: true });
        lamp(lx + 2.5, ly + 1.5);
      } else if (r.iw >= 10) {
        const sofa = pick(R, ['sofa_S_red', 'sofa_S_blue', 'sofa_S_green', 'sofa_S']);
        const sx = x0 + r.iw - 3;
        const sy = y0 + r.ih - 2;
        thing(w, sofa, (sx + 1) * T, (sy + 1) * T, [[sx, sy], [sx + 1, sy]]);
        w.spots.push({ x: sx + 0.55, y: sy + 0.95, face: 'S', what: 'rest', zone: r.id, sit: true }, { x: sx + 1.45, y: sy + 0.95, face: 'S', what: 'rest', zone: r.id, sit: true });
      }
      on(w, 'plant', x0, y0 + r.ih - 1);
      lamp(x0 + r.iw / 2, y0 + 2);
      return;
    }
    if (r.kind === 'conference') {
      const tw = r.iw >= 10 ? 6 : 3;
      const tx = x0 + Math.floor((r.iw - tw) / 2);
      const ty = y0 + 2;
      w.rugs.push({ mat: 'r_red', x: tx - 1, y: ty - 1, wd: tw + 2, ht: 5 });
      for (let i = 0; i < tw; i++) {
        thing(w, 'chair_S', (tx + i + 0.5) * T, (ty + 1) * T + 2, [], { under: true });
        thing(w, 'chair_N', (tx + i + 0.5) * T, (ty + 2) * T + 20, []);
        w.spots.push({ x: tx + i + 0.5, y: ty + 0.85, face: 'S', what: 'meeting', zone: r.id, sit: true });
        w.spots.push({ x: tx + i + 0.5, y: ty + 2.6, face: 'N', what: 'meeting', zone: r.id, sit: true });
      }
      for (let i = 0; i < tw; i += 3) thing(w, 'desk_ornate', (tx + i + 1.5) * T, (ty + 2) * T, [[tx + i, ty + 1], [tx + i + 1, ty + 1], [tx + i + 2, ty + 1]]);
      w.screens.push({ x: x0 + r.iw / 2, y: r.band ? y0 : y0 });
      on(w, 'plant', x0, y0);
      on(w, 'plant', x0 + r.iw - 1, y0);
      on(w, 'bin_gray', x0 + r.iw - 1, y0 + r.ih - 1);
      lamp(x0 + r.iw / 2, y0 + 3);
      return;
    }
    if (r.kind === 'office') {
      const x = x0 + Math.floor(r.iw / 2) - 1;
      w.rugs.push({ mat: 'r_gold', x: x - 1, y: y0 + 1, wd: 4, ht: 4 });
      desk(w, r.members[0], x, y0 + 1, r, R, 'desk_books');
      on(w, 'bookshelf', x0, y0);
      on(w, 'bookshelf2', x0 + 1, y0);
      on(w, 'clock_tall', x0 + r.iw - 1, y0);
      on(w, 'plant', x0 + r.iw - 1, y0 + r.ih - 1);
      thing(w, 'armchair_N_red', (x + 0.5) * T, (y0 + 4) * T, [[x, y0 + 3]]);
      thing(w, 'armchair_N_red', (x + 1.5) * T, (y0 + 4) * T, [[x + 1, y0 + 3]]);
      w.spots.push({ x: x + 0.5, y: y0 + 4.6, face: 'N', what: 'chat', zone: r.id });
      lamp(x + 1, y0 + 2);
      return;
    }
    const style = pick(R, DESKS);
    const dx = Math.max(2, Math.floor((r.iw - r.cols * 3 + 1) / 2));
    r.members.forEach((s, i) => {
      const c = i % r.cols;
      const row = Math.floor(i / r.cols);
      desk(w, s, x0 + dx + c * 3, y0 + 1 + row * 3, r, R, style);
    });
    on(w, pick(R, ['bookshelf', 'bookshelf2', 'drawers_tall']), x0, y0);
    on(w, 'cooler2', x0, y0 + r.ih - 1);
    w.spots.push({ x: x0 + 1.4, y: y0 + r.ih - 0.5, face: 'W', what: 'water', zone: r.id });
    on(w, 'plant', x0 + r.iw - 1, y0);
    if (r.members.length >= 3) {
      thing(w, 'copier', (x0 + r.iw - 1) * T, (y0 + r.ih) * T, [[x0 + r.iw - 2, y0 + r.ih - 1], [x0 + r.iw - 1, y0 + r.ih - 1]]);
      w.spots.push({ x: x0 + r.iw - 1.5, y: y0 + r.ih - 1.3, face: 'S', what: 'print', zone: r.id });
    } else on(w, 'bin_blue', x0 + r.iw - 1, y0 + r.ih - 1);
    const n = Math.max(1, Math.round(r.iw / 5));
    for (let i = 0; i < n; i++) lamp(x0 + (i + 0.5) * (r.iw / n), y0 + r.ih / 2);
  }

  function furnishOpen(w) {
    const R = rng(4242);
    const y0 = w.openY;
    const x0 = 1;
    const room = w.inner - w.recW;
    const dx = Math.max(2, Math.floor((room - w.bcols * 3 + 1) / 2));
    w.loose.forEach((s, i) => {
      const c = i % w.bcols;
      const row = Math.floor(i / w.bcols);
      desk(w, s, x0 + dx + c * 3, y0 + 1 + row * 3, { id: 'open' }, R, pick(R, DESKS));
    });
    // cabinets and shelves along the wall at the top, plants along the bottom
    const wall = ['drawers_tall', 'bookshelf2', 'plant', 'drawers_tall', 'bookshelf', 'cooler2'];
    for (let x = x0 + 3, k = 0; x < x0 + room - 2; x += 4, k++) on(w, wall[k % wall.length], x, y0);
    for (let x = x0 + 4; x < x0 + room - 2; x += 6) if (x < x0 + dx - 1 || x > x0 + dx + w.bcols * 3) on(w, 'plant', x, y0 + w.openH - 1);
    on(w, 'cooler', x0, y0);
    w.spots.push({ x: x0 + 1.4, y: y0 + 0.6, face: 'W', what: 'water', zone: 'open' });
    on(w, 'plant', x0 + w.inner - w.recW - 1, y0);
    if (w.loose.length) {
      thing(w, 'copier', (x0 + 1) * T, (y0 + w.openH) * T, [[x0, y0 + w.openH - 1], [x0 + 1, y0 + w.openH - 1]]);
      w.spots.push({ x: x0 + 1, y: y0 + w.openH - 1.3, face: 'S', what: 'print', zone: 'open' });
    }
    const n = Math.max(1, Math.round(room / 6));
    for (let i = 0; i < n; i++) w.lights.push({ x: x0 + (i + 0.5) * (room / n), y: y0 + w.openH / 2, r: 4, col: [255, 214, 160] });
    // the reception: a counter, a clock, a waiting couch
    const rx = w.W - 1 - w.recW;
    const ry = y0;
    // the receptionist (not a session) behind the counter
    thing(w, 'chair_S', (rx + 6.5) * T, (ry + 3) * T - 2, [], { under: true });
    thing(w, null, (rx + 6.5) * T, (ry + 2.7) * T, [], { npc: 7 });
    thing(w, 'desk_ornate', (rx + 6.5) * T, (ry + 4) * T, [[rx + 5, ry + 3], [rx + 6, ry + 3], [rx + 7, ry + 3]]);
    thing(w, 'phone1', (rx + 5.6) * T, (ry + 3) * T + 8, [], { over: true });
    thing(w, 'laptop_N_white_on', (rx + 7.2) * T, (ry + 3) * T + 10, [], { over: true });
    thing(w, 'clock_tall', (rx + 1.5) * T, (ry + 1) * T, [[rx + 1, ry]]);
    on(w, 'mailboxes', rx + 9, ry);
    on(w, 'plant', rx + w.recW - 1, ry);
    on(w, 'plant', rx, ry + w.openH - 1);
    on(w, 'plant', rx + w.recW - 1, ry + w.openH - 1);
    // waiting area: a couch and two armchairs on a rug
    w.rugs.push({ mat: 'r_blue', x: rx + 1, y: ry + 5, wd: 4, ht: 3 });
    thing(w, 'sofa_S_blue', (rx + 3) * T, (ry + 6) * T, [[rx + 2, ry + 5], [rx + 3, ry + 5]]);
    thing(w, 'armchair_E_blue', (rx + 1.5) * T, (ry + 7) * T, [[rx + 1, ry + 6]]);
    thing(w, 'armchair_W_blue', (rx + 4.5) * T, (ry + 7) * T, [[rx + 4, ry + 6]]);
    thing(w, 'ottoman', (rx + 3) * T, (ry + 7) * T + 2, [[rx + 2, ry + 6]]);
    w.spots.push({ x: rx + 2.55, y: ry + 5.95, face: 'S', what: 'rest', zone: 'reception', sit: true }, { x: rx + 3.45, y: ry + 5.95, face: 'S', what: 'rest', zone: 'reception', sit: true });
    thing(w, 'armchair_W_red', (rx + w.recW - 0.5) * T, (ry + 6) * T, [[rx + w.recW - 1, ry + 5]]);
    thing(w, 'armchair_W_red', (rx + w.recW - 0.5) * T, (ry + 7) * T + 4, [[rx + w.recW - 1, ry + 6]]);
    w.spots.push({ x: rx + w.recW - 0.5, y: ry + 5.85, face: 'W', what: 'rest', zone: 'reception', sit: true });
    w.spots.push({ x: rx + 6.5, y: ry + 4.7, face: 'N', what: 'chat', zone: 'reception' });
    w.logo = { x: rx + 6.5, y: ry - 1 };
    w.lights.push({ x: rx + 6, y: ry + 3, r: 4, col: [255, 210, 140] });
    w.lights.push({ x: w.mainDoor.x + 1, y: w.H - 1.2, r: 2, col: [80, 230, 120] });
  }

  // ================================================================ walking: A* on the cells
  function grid(w) {
    const blocked = new Uint8Array(w.W * w.H);
    for (let i = 0; i < w.cells.length; i++) blocked[i] = w.cells[i].solid ? 1 : 0;
    return { GW: w.W, GD: w.H, blocked };
  }
  const cellOf = (g, x, y) => [clamp(Math.floor(x), 0, g.GW - 1), clamp(Math.floor(y), 0, g.GD - 1)];
  function free(g, i, j) { return i >= 0 && j >= 0 && i < g.GW && j < g.GD && !g.blocked[j * g.GW + i]; }
  function nearestFree(g, i, j) {
    if (free(g, i, j)) return [i, j];
    for (let r = 1; r < 6; r++) {
      for (let di = -r; di <= r; di++) for (let dj = -r; dj <= r; dj++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
        if (free(g, i + di, j + dj)) return [i + di, j + dj];
      }
    }
    return [i, j];
  }
  // Clear when a body (0.3 tiles to each side) can go straight from a to b.
  function sightLine(g, a, b) {
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.ceil(d / 0.1);
    const nx = d ? (-(b.y - a.y) / d) * 0.3 : 0;
    const ny = d ? ((b.x - a.x) / d) * 0.3 : 0;
    for (let k = 1; k < n; k++) {
      const x = a.x + ((b.x - a.x) * k) / n;
      const y = a.y + ((b.y - a.y) * k) / n;
      for (const s of [0, 1, -1]) {
        const [i, j] = cellOf(g, x + nx * s, y + ny * s);
        if (!free(g, i, j)) return false;
      }
    }
    return true;
  }
  function findPath(from, to) {
    const g = world.grid;
    const [si, sj] = nearestFree(g, ...cellOf(g, from.x, from.y));
    const [gi, gj] = nearestFree(g, ...cellOf(g, to.x, to.y));
    const N = g.GW * g.GD;
    const cost = new Float32Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const closed = new Uint8Array(N);
    const start = sj * g.GW + si;
    const goal = gj * g.GW + gi;
    cost[start] = 0;
    const hk = [start];
    const hv = [0];
    const push = (k, v) => {
      hk.push(k); hv.push(v);
      let c = hk.length - 1;
      while (c > 0) { const p = (c - 1) >> 1; if (hv[p] <= hv[c]) break; [hk[p], hk[c]] = [hk[c], hk[p]]; [hv[p], hv[c]] = [hv[c], hv[p]]; c = p; }
    };
    const pop = () => {
      const k = hk[0];
      const lk = hk.pop();
      const lv = hv.pop();
      if (hk.length) {
        hk[0] = lk; hv[0] = lv;
        let c = 0;
        for (;;) {
          const l = 2 * c + 1; const r = l + 1; let m = c;
          if (l < hk.length && hv[l] < hv[m]) m = l;
          if (r < hk.length && hv[r] < hv[m]) m = r;
          if (m === c) break;
          [hk[m], hk[c]] = [hk[c], hk[m]]; [hv[m], hv[c]] = [hv[c], hv[m]]; c = m;
        }
      }
      return k;
    };
    const h = (k) => Math.hypot((k % g.GW) - gi, Math.floor(k / g.GW) - gj);
    let found = false;
    while (hk.length) {
      const k = pop();
      if (closed[k]) continue;
      closed[k] = 1;
      if (k === goal) { found = true; break; }
      const i = k % g.GW;
      const j = Math.floor(k / g.GW);
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const ni = i + di; const nj = j + dj;
        if (!free(g, ni, nj)) continue;
        if (di && dj && (!free(g, i + di, j) || !free(g, i, j + dj))) continue;
        const nk = nj * g.GW + ni;
        const c = cost[k] + (di && dj ? 1.414 : 1);
        if (c < cost[nk]) { cost[nk] = c; prev[nk] = k; push(nk, c + h(nk)); }
      }
    }
    if (!found) return [{ x: to.x, y: to.y }];
    const cells = [];
    for (let k = goal; k !== -1; k = prev[k]) cells.push({ x: (k % g.GW) + 0.5, y: Math.floor(k / g.GW) + 0.5 });
    cells.reverse();
    const pts = [{ x: from.x, y: from.y }, ...cells, { x: to.x, y: to.y }];
    const out = [];
    let a = pts[0];
    for (let k = 1; k < pts.length - 1; k++) if (!sightLine(g, a, pts[k + 1])) { out.push(pts[k]); a = pts[k]; }
    out.push(pts[pts.length - 1]);
    return out;
  }

  // ================================================================ people
  const LOOKS = 40; // people in people.png
  function personFor(s) {
    let p = people.get(s.id);
    const seat = world.seats.get(s.id);
    if (!p) {
      p = { id: s.id, look: hash(s.id) % LOOKS, x: seat.x, y: seat.y, mode: 'sit', path: [], dir: 2, nextTrip: Date.now() + 15000 + Math.random() * 60000, wait: 0, phase: Math.random() * 10, cup: false, walked: 0 };
      people.set(s.id, p);
    }
    p.s = s;
    if (p.seat !== seat) { p.seat = seat; p.x = seat.x; p.y = seat.y; p.mode = 'sit'; p.path = []; p.dir = 2; }
    return p;
  }
  function occupied(spot, me) {
    for (const p of people.values()) if (p !== me && p.goal === spot && (p.mode === 'trip' || p.mode === 'stay')) return true;
    return false;
  }
  function think(p, now) {
    const st = statusOf(p.s, now);
    p.status = st;
    if (st === 'gone') { p.mode = 'gone'; p.path = []; p.x = p.seat.x; p.y = p.seat.y; p.dir = 2; return; }
    if (p.mode === 'gone') { p.mode = 'sit'; p.x = p.seat.x; p.y = p.seat.y; }
    if (st === 'working' && (p.mode === 'trip' || p.mode === 'stay')) goBack(p);
    if (p.mode === 'sit' && st === 'idle' && now > p.nextTrip && !(selected && selected.id === p.id)) {
      const roll = Math.random();
      let spot = null;
      if (roll < 0.25 && world.visits.length > 1) {
        const v = world.visits[Math.floor(Math.random() * world.visits.length)];
        if (v.id !== p.id) spot = { x: v.x, y: v.y, face: v.face, what: 'chat' };
      }
      if (!spot) {
        const near = world.spots.filter((s) => s.zone === p.seat.zone.id);
        const pool = roll < 0.55 && near.length ? near : world.spots;
        spot = pool[Math.floor(Math.random() * pool.length)];
      }
      if (spot && !occupied(spot, p)) { p.path = findPath(p, spot); p.mode = 'trip'; p.goal = spot; }
      p.nextTrip = now + 40000 + Math.random() * 110000;
    }
    if (p.mode === 'stay' && now > p.wait) { p.cup = /coffee|water|fridge/.test(p.goal.what); goBack(p); }
  }
  function goBack(p) { p.path = findPath(p, p.seat); p.mode = 'return'; }
  const DIRS = { N: 0, W: 1, S: 2, E: 3 };
  function walk(p, dt) {
    if (!p.path.length) return;
    let left = SPEED * dt;
    while (left > 0 && p.path.length) {
      const t = p.path[0];
      const dx = t.x - p.x;
      const dy = t.y - p.y;
      const d = Math.hypot(dx, dy);
      if (d > 1e-6) p.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 3 : 1) : (dy > 0 ? 2 : 0);
      const step = Math.min(d, left);
      p.walked += step;
      if (d <= left) { p.x = t.x; p.y = t.y; p.path.shift(); } else { p.x += (dx / d) * left; p.y += (dy / d) * left; }
      left -= step;
    }
    if (!p.path.length) {
      if (p.mode === 'trip') {
        p.mode = 'stay';
        const long = p.goal.what === 'meeting' || p.goal.what === 'rest';
        p.wait = Date.now() + (long ? 12000 + Math.random() * 20000 : 4000 + Math.random() * 7000);
        p.dir = DIRS[p.goal.face] ?? 2;
      } else if (p.mode === 'return') { p.mode = 'sit'; p.x = p.seat.x; p.y = p.seat.y; p.dir = 2; }
    }
  }
  const sitting = (p) => p.mode === 'sit' || p.mode === 'gone' || (p.mode === 'stay' && p.goal && p.goal.sit);

  // One frame of a person (64x64 frames, feet at 32, 61).
  function drawPerson(g, p, t) {
    if (p.mode === 'gone') return;
    const F = 64;
    const sy = (p.look * 4 + p.dir) * F;
    const fx = p.x * T;
    const fy = p.y * T;
    const sit = sitting(p);
    let col = 0;
    if (sit) col = 9;
    else if (p.path.length) col = 1 + (Math.floor(p.walked * 4.5) % 8);
    else col = 10 + (Math.floor(t / 700 + p.phase) % 2);
    const sx = col * F;
    const x = Math.round(fx - 32);
    const y = Math.round(fy - 61 + (sit ? 4 : 0));
    if (!sit) {
      g.fillStyle = 'rgba(20,12,28,0.3)';
      g.beginPath(); g.ellipse(fx, fy - 1, 9, 3.5, 0, 0, Math.PI * 2); g.fill();
    }
    if (p.mode === 'sit' && p.status === 'asleep') {
      // dozing: head and shoulders slumped forward
      g.drawImage(art.people, sx, sy + 32, F, F - 32, x, y + 32, F, F - 32);
      g.drawImage(art.people, sx, sy, F, 32, x, y + 4, F, 32);
      return;
    }
    if (p.mode === 'sit' && p.status === 'working' && Math.floor(t / 150 + p.phase) % 2) {
      // typing: the shoulders bob
      g.drawImage(art.people, sx, sy, F, 36, x, y + 1, F, 36);
      g.drawImage(art.people, sx, sy + 36, F, F - 36, x, y + 36, F, F - 36);
      return;
    }
    g.drawImage(art.people, sx, sy, F, F, x, y, F, F);
  }

  // ================================================================ background: floors, walls (cached)
  // A wall top is drawn in 16px quarters from the trim block (4x10 tiles): bars, caps and a ring for inner corners.
  function trimQuarters(N, E, S, Wt, NE, SE, SW, NW) {
    return [
      !N && !Wt ? [0, 4, 0, 0] : !N ? [1, 4, 0, 0] : !Wt ? [3, 5, 0, 0] : !NW ? [2, 9, 0, 0] : null,
      !N && !E ? [2, 4, 1, 0] : !N ? [1, 4, 1, 0] : !E ? [3, 5, 1, 0] : !NE ? [0, 9, 1, 0] : null,
      !S && !Wt ? [0, 4, 0, 1] : !S ? [1, 4, 0, 1] : !Wt ? [3, 5, 0, 1] : !SW ? [2, 7, 0, 1] : null,
      !S && !E ? [2, 4, 1, 1] : !S ? [1, 4, 1, 1] : !E ? [3, 5, 1, 1] : !SE ? [0, 7, 1, 1] : null,
    ];
  }
  function background() {
    if (floorCache && floorCache.world === world) return floorCache.can;
    const w = world;
    const can = document.createElement('canvas');
    can.width = w.W * T;
    can.height = w.H * T;
    const g = can.getContext('2d');
    g.imageSmoothingEnabled = false;
    for (let y = 0; y < w.H; y++) for (let x = 0; x < w.W; x++) {
      const c = cell(w, x, y);
      if (c.floor && !c.trim) drawFloor(g, c.floor, x, y);
    }
    for (const r of w.rugs) for (let y = r.y; y < r.y + r.ht; y++) for (let x = r.x; x < r.x + r.wd; x++) drawFloor(g, { mat: r.mat, x0: r.x, y0: r.y, wd: r.wd, ht: r.ht }, x, y);
    g.fillStyle = '#3b3530';
    for (const d of w.doors) g.fillRect(d.x * T + 4, (d.y + 1) * T + 2, T - 8, 9);
    g.fillRect(w.mainDoor.x * T + 4, (w.mainDoor.y - 1) * T + 8, 2 * T - 8, T - 14);
    for (let y = 0; y < w.H; y++) for (let x = 0; x < w.W; x++) {
      const c = cell(w, x, y);
      if (c.face) drawFace(g, c.face, x, y);
    }
    for (const d of w.doors) sprAt(g, 'door', (d.x + 0.5) * T, (d.y + 1) * T);
    // shadows: under wall faces, right of side walls
    g.fillStyle = 'rgba(20,10,30,0.25)';
    for (let y = 0; y < w.H; y++) for (let x = 0; x < w.W; x++) {
      const c = cell(w, x, y);
      const below = cell(w, x, y + 1);
      if ((c.face || c.trim) && below && !below.face && !below.trim && !below.door) g.fillRect(x * T, (y + 1) * T, T, 6);
      const right = cell(w, x + 1, y);
      if (c.trim && right && !right.trim && !right.face) g.fillRect((x + 1) * T, y * T, 5, T);
    }
    // wall tops
    const isTrim = (x, y) => { const c = cell(w, x, y); return !!(c && c.trim); };
    const [tx, ty] = art.map.trim;
    for (let y = 0; y < w.H; y++) for (let x = 0; x < w.W; x++) {
      if (!isTrim(x, y)) continue;
      const qs = trimQuarters(isTrim(x, y - 1), isTrim(x + 1, y), isTrim(x, y + 1), isTrim(x - 1, y), isTrim(x + 1, y - 1), isTrim(x + 1, y + 1), isTrim(x - 1, y + 1), isTrim(x - 1, y - 1));
      qs.forEach((q, i) => {
        const dx = x * T + (i % 2) * 16;
        const dy = y * T + (i >> 1) * 16;
        if (!q) g.drawImage(art.atlas, tx + T + 16, ty + 4 * T + 16, 1, 1, dx, dy, 16, 16);
        else g.drawImage(art.atlas, tx + q[0] * T + q[2] * 16, ty + q[1] * T + q[3] * 16, 16, 16, dx, dy, 16, 16);
      });
    }
    // on the walls: the conference screen, pictures in the rooms
    for (const s of w.screens) sprAt(g, 'tv_bars', s.x * T, s.y * T - 4);
    for (const r of w.rooms) {
      if (r.kind !== 'team' && r.kind !== 'office') continue;
      const R = rng(r.seed + 99);
      const fx = r.x + 2 + Math.floor(R() * Math.max(1, r.iw - 4));
      if (cell(w, fx, r.y - 1)?.face?.style === r.wall) sprAt(g, pick(R, ['portrait1', 'portrait3']), (fx + 0.5) * T, (r.y - 1) * T + 26);
    }
    floorCache = { world: w, can };
    return can;
  }
  function drawFloor(g, f, x, y) {
    const m = art.map[f.mat];
    if (!m) return;
    const [ax, ay, w, h] = m;
    if (f.mat.startsWith('c_') || f.mat.startsWith('r_')) {
      const cx = x === f.x0 ? 0 : x === f.x0 + f.wd - 1 ? 2 : 1;
      const cy = y === f.y0 ? 0 : y === f.y0 + f.ht - 1 ? 2 : 1;
      g.drawImage(art.atlas, ax + cx * T, ay + cy * T, T, T, x * T, y * T, T, T);
      return;
    }
    g.drawImage(art.atlas, ax + ((x * T) % w), ay + ((y * T) % h), T, T, x * T, y * T, T, T);
  }
  function drawFace(g, f, x, y) {
    const m = art.map[f.style];
    if (!m) return;
    const col = x === f.run[0] ? 0 : x === f.run[1] ? 3 : 1 + ((x - f.run[0] + 1) % 2);
    const row = f.rows === 3 ? f.k : f.k === 0 ? 0 : 2;
    g.drawImage(art.atlas, m[0] + col * T, m[1] + row * T, T, T, x * T, y * T, T, T);
  }

  // ================================================================ light
  function skyNow() {
    const h = sky === 'day' ? 13 : sky === 'night' ? 23 : new Date().getHours() + new Date().getMinutes() / 60;
    const keys = [[0, 0.5], [5, 0.45], [6.5, 0.2], [8, 0], [17, 0], [18.5, 0.15], [19.5, 0.35], [21, 0.5], [24, 0.5]];
    let i = 0;
    while (i < keys.length - 2 && h >= keys[i + 1][0]) i++;
    const f = clamp((h - keys[i][0]) / (keys[i + 1][0] - keys[i][0] || 1), 0, 1);
    const dark = keys[i][1] + (keys[i + 1][1] - keys[i][1]) * f;
    const sunny = h >= 7 && h <= 18.5 ? Math.min(1, Math.min(h - 7, 18.5 - h)) : 0;
    return { dark, sunny, warm: h < 9.5 || h > 16.5 };
  }

  // ================================================================ screen and camera
  function resize() {
    const w = root.clientWidth;
    const h = root.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    for (const c of [cv, ov]) {
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
        c.style.width = `${w}px`;
        c.style.height = `${h}px`;
      }
    }
  }
  function toCss(X, Y) {
    const s = Z();
    return { x: (X - cam.x) * s + root.clientWidth / 2, y: (Y - cam.y) * s + root.clientHeight / 2 };
  }
  function fromCss(x, y) {
    const s = Z();
    return { X: (x - root.clientWidth / 2) / s + cam.x, Y: (y - root.clientHeight / 2) / s + cam.y };
  }
  function rebuild() {
    const list = sessions();
    const folders = Array.isArray(state.folders) ? state.folders : [];
    const s = JSON.stringify([list.map((x) => [x.id, x.folder]), folders.map((f) => [f.id, f.name])]);
    if (s === sig && world) {
      for (const x of list) { const p = people.get(x.id); if (p) p.s = x; }
      return;
    }
    const first = !world;
    sig = s;
    world = layout(list);
    floorCache = null;
    for (const x of list) personFor(x);
    for (const id of [...people.keys()]) if (!list.some((x) => x.id === id)) people.delete(id);
    if (selected && !people.has(selected.id)) closeBalloon();
    if (first || !userMoved) fit();
  }
  function fit() {
    if (!world) return;
    cam.x = (world.W * T) / 2;
    cam.y = (world.H * T) / 2;
    const w = root.clientWidth;
    const h = root.clientHeight - 70;
    let best = 0;
    for (let i = 0; i < LEVELS.length; i++) if (world.W * T * LEVELS[i] <= w * 0.98 && world.H * T * LEVELS[i] <= h * 0.98) best = i;
    level = best;
    resize();
  }

  // ================================================================ frame
  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (now - lastFrame < 30) return;
    const dt = Math.min(0.1, (now - (lastFrame || now)) / 1000);
    lastFrame = now;
    resize();
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#16131a';
    ctx.fillRect(0, 0, cv.width, cv.height);
    if (!art.ready) {
      octx.setTransform(dpr, 0, 0, dpr, 0, 0);
      octx.clearRect(0, 0, ov.width, ov.height);
      octx.fillStyle = '#a7b0bd';
      octx.font = '13px system-ui, sans-serif';
      octx.textAlign = 'center';
      octx.fillText(art.failed ? 'The office art could not be loaded.' : 'Opening the office…', root.clientWidth / 2, root.clientHeight / 2);
      octx.textAlign = 'left';
      loadArt();
      return;
    }
    if (!frozen && (now - sigAt > 500 || !world)) { sigAt = now; rebuild(); }
    if (!world) return;
    const t = Date.now();
    for (const p of people.values()) { think(p, t); walk(p, dt); }
    const s = Z() * dpr;
    const ox = Math.round(cv.width / 2 - cam.x * s);
    const oy = Math.round(cv.height / 2 - cam.y * s);
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(s, 0, 0, s, ox, oy);
    ctx.drawImage(background(), 0, 0);
    const sk = skyNow();
    if (sk.sunny > 0.05) {
      // sun through the windows, slanting onto the floor
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = sk.warm ? `rgba(255,190,120,${0.07 * sk.sunny})` : `rgba(255,236,190,${0.06 * sk.sunny})`;
      for (const r of world.rooms) {
        if (r.band) continue;
        const y = r.y * T;
        const gr = ctx.createLinearGradient(0, y, 0, y + 3.5 * T);
        const a = 0.13 * sk.sunny;
        gr.addColorStop(0, sk.warm ? `rgba(255,190,120,${a})` : `rgba(255,240,200,${a})`);
        gr.addColorStop(1, 'rgba(255,240,200,0)');
        ctx.fillStyle = gr;
        ctx.save();
        ctx.beginPath();
        ctx.rect(r.x * T, y, r.iw * T, r.ih * T);
        ctx.clip();
        for (let x = r.x - 1; x < r.x + r.iw; x++) {
          if (x % 2) continue;
          ctx.beginPath();
          ctx.moveTo(x * T + 8, y); ctx.lineTo(x * T + 48, y); ctx.lineTo(x * T + 72, y + 3.5 * T); ctx.lineTo(x * T + 32, y + 3.5 * T); ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    // things and people in the order of their feet
    const list = world.things.map((th) => ({ y: th.under ? th.y - 28 : th.over ? th.y + 40 : th.y, th }));
    for (const p of people.values()) list.push({ y: p.y * T + (p.mode === 'stay' && p.goal.what === 'rest' ? 24 : 0), p });
    for (const p of [selected, hover]) {
      if (!p) continue;
      const q = people.get(p.id);
      if (q && q.mode !== 'gone') list.push({ y: q.y * T - 0.5, ring: q, sel: p === selected });
    }
    list.sort((a, b) => a.y - b.y);
    for (const it of list) {
      if (it.p) drawPerson(ctx, it.p, t);
      else if (it.ring) {
        ctx.strokeStyle = it.sel ? '#ffd84a' : 'rgba(255,255,255,0.75)';
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.ellipse(it.ring.x * T, it.ring.y * T, 13, 5.5, 0, 0, Math.PI * 2); ctx.stroke();
      } else drawThing(ctx, it.th, t);
    }
    if (sk.dark > 0.02) {
      // night: darker, with lamps and laptop screens glowing
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = `rgba(16,14,48,${sk.dark})`;
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.setTransform(s, 0, 0, s, ox, oy);
      ctx.globalCompositeOperation = 'lighter';
      for (const l of world.lights) glow(ctx, l.x * T, l.y * T, l.r * T, `rgba(${l.col[0]},${l.col[1]},${l.col[2]},${0.3 * Math.min(1, sk.dark * 2.2)})`);
      for (const p of people.values()) {
        if (p.status === 'gone' || p.status === 'asleep') continue;
        glow(ctx, p.seat.x * T, (p.seat.y + 0.8) * T, 34, p.status === 'working' ? `rgba(110,200,255,${0.45 * sk.dark})` : `rgba(90,140,255,${0.28 * sk.dark})`);
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    overlay(t, s / dpr, ox / dpr, oy / dpr);
    placeBalloon();
  }
  function glow(g, x, y, r, col) {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, col);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  function drawThing(g, th, t) {
    if (th.npc !== undefined) {
      drawPerson(g, { look: th.npc, dir: 2, mode: 'sit', status: 'idle', x: th.x / T, y: th.y / T, path: [], phase: 0 }, t);
      return;
    }
    sprAt(g, th.name, th.x, th.y);
    if (th.deskOf) {
      const p = people.get(th.deskOf);
      const st = p ? p.status : 'gone';
      const seat = world.seats.get(th.deskOf);
      const m = art.map[th.name];
      const top = th.y - m[7] + m[5];
      const on = st === 'working' || st === 'idle';
      sprAt(g, `laptop_N_${seat ? seat.laptop : 'black'}_${on ? 'on' : 'off'}`, th.x - 7, top + 20);
      if (st === 'working' && Math.floor(t / 300) % 2) {
        g.fillStyle = 'rgba(150,230,255,0.9)';
        g.fillRect(Math.round(th.x - 8), Math.round(top + 9), 2, 1);
      }
    } else if (th.name === 'copier') {
      const k = Math.floor(t / 180) % 20;
      if (k < 8) sprAt(g, `copy_light${k}`, th.x - 9, th.y - 26);
    } else if (th.name === 'coffee') {
      for (let k = 0; k < 3; k++) {
        const ph = ((t / 1400) + k / 3) % 1;
        g.fillStyle = `rgba(255,255,255,${0.6 * (1 - ph)})`;
        g.fillRect(Math.round(th.x + 1 + Math.sin(ph * 6 + k) * 2), Math.round(th.y - 30 - ph * 12), 1, 1);
      }
    }
  }

  // Plaques, the logo, code from busy laptops, chatter, Zs, names: on the top canvas.
  function overlay(t, s, ox, oy) {
    const dpr = window.devicePixelRatio || 1;
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, ov.width, ov.height);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W2C = (X, Y) => ({ x: X * s + ox, y: Y * s + oy });
    const vw = root.clientWidth;
    const vh = root.clientHeight;
    const onScreen = (q) => q.x > -200 && q.y > -100 && q.x < vw + 200 && q.y < vh + 100;
    if (world.logo) {
      const q = W2C(world.logo.x * T, (world.logo.y + 0.35) * T);
      const fs = Math.max(7, 14 * s);
      octx.textAlign = 'center';
      octx.textBaseline = 'middle';
      octx.font = `800 ${fs}px Georgia, serif`;
      octx.lineWidth = Math.max(2, 3 * s);
      octx.strokeStyle = 'rgba(30,20,10,0.9)';
      octx.strokeText('AGENT WAREHOUSE', q.x, q.y);
      octx.fillStyle = '#f2d27a';
      octx.fillText('AGENT WAREHOUSE', q.x, q.y);
    }
    const small = s < 1.1;
    const placed = [];
    for (const sg of world.signs) {
      sg.box = null;
      const r = sg.room;
      const q = W2C(sg.x * T, sg.y * T);
      if (!onScreen(q)) continue;
      const working = r.members.filter((m) => people.get(m.id)?.status === 'working').length;
      const title = r.name;
      const sub = r.kind === 'kitchen' ? 'coffee · snacks' : r.kind === 'conference' ? 'meetings' : `${r.members.length} ${r.members.length === 1 ? 'person' : 'people'}${working ? ` · ${working} working` : ''}`;
      octx.textAlign = 'left';
      octx.font = small ? '600 10px system-ui, sans-serif' : '600 12px system-ui, sans-serif';
      const w1 = octx.measureText(title).width;
      octx.font = '11px system-ui, sans-serif';
      const w2 = small ? 0 : octx.measureText(sub).width;
      const bw = Math.max(w1, w2) + (small ? 14 : 20);
      const bh = small ? 18 : 34;
      const x = q.x - bw / 2;
      let y = q.y - bh / 2;
      for (let k = 0; k < 6; k++) {
        const hit = placed.find((o) => x < o.x + o.w + 2 && o.x < x + bw + 2 && y < o.y + o.h + 2 && o.y < y + bh + 2);
        if (!hit) break;
        y = hit.y - bh - 3;
      }
      placed.push({ x, y, w: bw, h: bh });
      octx.fillStyle = 'rgba(46,32,22,0.94)';
      roundRect(octx, x, y, bw, bh, 4);
      octx.fill();
      octx.strokeStyle = '#c9a25a';
      octx.lineWidth = 1.5;
      octx.stroke();
      octx.textBaseline = 'middle';
      octx.font = small ? '600 10px system-ui, sans-serif' : '600 12px system-ui, sans-serif';
      octx.fillStyle = '#f6e7c4';
      octx.fillText(title, x + (small ? 7 : 10), y + (small ? bh / 2 : 11));
      if (!small) {
        octx.font = '11px system-ui, sans-serif';
        octx.fillStyle = working ? '#8fe6a8' : '#cdb996';
        octx.fillText(sub, x + 10, y + 25);
      }
      sg.box = { x, y, w: bw, h: bh };
    }
    for (const p of people.values()) {
      if (s >= 1 && p.status === 'working' && p.mode === 'sit' && Math.random() < 0.22) {
        particles.push({ X: p.seat.x * T + (Math.random() - 0.5) * 18, Y: (p.seat.y + 0.4) * T, born: t, g: pick(Math.random, ['{', '}', '<', '>', '/', ';', '=', '(', ')', '0', '1', '$', '#', '*', '[', ']', '=>', '&&', 'fn', '::']), c: Math.random() < 0.7 ? '#7dffae' : '#9fd0ff' });
      }
    }
    particles = particles.filter((q) => t - q.born < 1400);
    octx.textAlign = 'center';
    octx.textBaseline = 'alphabetic';
    for (const q of particles) {
      const age = (t - q.born) / 1400;
      const c = W2C(q.X, q.Y - age * 26);
      if (!onScreen(c)) continue;
      octx.globalAlpha = Math.max(0, 1 - age) * 0.9;
      octx.font = `700 ${Math.max(8, 4.5 * s)}px ui-monospace, monospace`;
      octx.lineWidth = 2.5;
      octx.strokeStyle = 'rgba(0,0,0,0.6)';
      octx.strokeText(q.g, c.x, c.y);
      octx.fillStyle = q.c;
      octx.fillText(q.g, c.x, c.y);
    }
    octx.globalAlpha = 1;
    const showNames = s >= 1;
    for (const p of people.values()) {
      const head = W2C(p.x * T, p.y * T - (sitting(p) ? 46 : 50));
      if (!onScreen(head)) continue;
      const focus = (hover && hover.id === p.id) || (selected && selected.id === p.id);
      if (p.status === 'asleep' && p.mode === 'sit') {
        octx.font = `700 ${Math.max(9, 5 * s)}px system-ui, sans-serif`;
        for (let k = 0; k < 3; k++) {
          const ph = ((t / 1600) + k / 3) % 1;
          octx.globalAlpha = 1 - ph;
          octx.fillStyle = '#dfe6ff';
          octx.strokeStyle = 'rgba(0,0,0,0.6)';
          octx.lineWidth = 2;
          octx.strokeText('z', head.x + 8 + ph * 12 + k * 2, head.y + 14 - ph * 20);
          octx.fillText('z', head.x + 8 + ph * 12 + k * 2, head.y + 14 - ph * 20);
        }
        octx.globalAlpha = 1;
      }
      if (p.mode === 'stay' && s >= 1) {
        const what = p.goal.what;
        const icon = what === 'coffee' ? '☕' : what === 'print' ? '▤' : what === 'fridge' ? '◍' : '…';
        const bx = head.x + 16;
        const by = head.y - 4 - Math.sin(t / 300 + p.phase) * 1.5;
        octx.fillStyle = 'rgba(255,255,255,0.95)';
        roundRect(octx, bx - 11, by - 8, 22, 15, 6);
        octx.fill();
        octx.beginPath(); octx.moveTo(bx - 6, by + 7); octx.lineTo(bx - 9, by + 11); octx.lineTo(bx - 2, by + 7); octx.fill();
        octx.fillStyle = '#2a2f3a';
        octx.font = '700 11px system-ui, sans-serif';
        octx.textBaseline = 'middle';
        if (icon === '…') { for (let k = 0; k < 3; k++) { const lit = Math.floor(t / 250 + p.phase) % 4 > k; octx.globalAlpha = lit ? 1 : 0.3; octx.fillRect(bx - 6 + k * 5, by - 1, 2.5, 2.5); } octx.globalAlpha = 1; } else octx.fillText(icon, bx, by);
        octx.textBaseline = 'alphabetic';
      }
      if (!(showNames || focus) || (p.mode === 'gone' && !focus)) continue;
      const name = p.s.name.length > 22 ? `${p.s.name.slice(0, 21)}…` : p.s.name;
      const col = { working: '#5fe08f', idle: '#f0f0f0', asleep: '#a9b3c4', gone: '#f0807a' }[p.status] || '#f0f0f0';
      octx.font = `700 ${focus ? 12 : 11}px Verdana, system-ui, sans-serif`;
      octx.lineWidth = 3;
      octx.strokeStyle = 'rgba(0,0,0,0.9)';
      const y = head.y - 8;
      octx.strokeText(name, head.x, y);
      octx.fillStyle = col;
      octx.fillText(name, head.x, y);
      const fill = { working: 1, idle: 0.6, asleep: 0.2, gone: 0.05 }[p.status] ?? 0.5;
      octx.fillStyle = 'rgba(0,0,0,0.9)';
      octx.fillRect(head.x - 14, y + 3, 28, 4);
      octx.fillStyle = col;
      octx.fillRect(head.x - 13, y + 4, Math.round(26 * fill), 2);
    }
    octx.textAlign = 'left';
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  // ================================================================ picking and zoom
  function personAt(cx, cy) {
    let best = null;
    for (const p of people.values()) {
      const foot = toCss(p.x * T, p.y * T);
      const s = Z();
      const top = foot.y - (sitting(p) ? 46 : 52) * s;
      if (cx >= foot.x - 13 * s && cx <= foot.x + 13 * s && cy >= top && cy <= foot.y + 3 * s) {
        if (!best || p.y > best.y) best = p;
      }
    }
    return best;
  }
  function roomSignAt(cx, cy) {
    const sg = world.signs.find((s) => s.box && cx >= s.box.x && cx <= s.box.x + s.box.w && cy >= s.box.y && cy <= s.box.y + s.box.h);
    return sg ? sg.room : null;
  }
  function zoomTo(i, cx, cy) {
    const n = clamp(i, 0, LEVELS.length - 1);
    if (n === level) return;
    const before = fromCss(cx, cy);
    level = n;
    const after = fromCss(cx, cy);
    cam.x += before.X - after.X;
    cam.y += before.Y - after.Y;
    userMoved = true;
  }
  function focusRoom(r) {
    cam.x = (r.x + r.iw / 2) * T;
    cam.y = (r.y + r.ih / 2) * T;
    userMoved = true;
    const vw = root.clientWidth;
    const vh = root.clientHeight;
    for (let i = LEVELS.length - 1; i >= 0; i--) if ((r.iw + 2) * T * LEVELS[i] <= vw * 0.9 && (r.ih + 4) * T * LEVELS[i] <= vh * 0.8) { level = i; break; }
  }

  // ---------------------------------------------------------------- the speech balloon
  function openBalloon(p) {
    selected = { id: p.id };
    const tabs = p.s.tabs;
    const last = typeof lastTab !== 'undefined' ? lastTab.get(p.id) : null;
    screenTab = (tabs.find((t) => t.id === last) || tabs[0] || {}).id || null;
    balloon.hidden = false;
    balloon.querySelector('.ob-name').textContent = p.s.name;
    renderBalloonTabs(p);
    const canRead = Array.isArray(state.features) && state.features.includes('screen');
    balloon.querySelector('.ob-screen').textContent = p.status === 'gone' ? 'This session has ended.'
      : canRead ? '…' : 'The server running now is older than this page and cannot send a terminal\'s screen here.\nRestart the server to see it; typing below and Open session work already.';
    balloon.querySelector('.ob-run').textContent = '';
    updateBalloonStatus(p);
    askScreen();
    clearInterval(screenTimer);
    screenTimer = setInterval(askScreen, 1000);
    placeBalloon();
  }
  function renderBalloonTabs(p) {
    const box = balloon.querySelector('.ob-tabs');
    box.textContent = '';
    box.hidden = p.s.tabs.length < 2;
    for (const t of p.s.tabs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = t.name || 'Terminal';
      b.className = t.id === screenTab ? 'on' : '';
      b.onclick = () => { screenTab = t.id; renderBalloonTabs(p); askScreen(); };
      box.append(b);
    }
  }
  function updateBalloonStatus(p) {
    const el = balloon.querySelector('.ob-status');
    const st = p.status || statusOf(p.s);
    el.textContent = { working: 'working', idle: 'idle', asleep: 'asleep', gone: 'gone home' }[st] || st;
    el.className = `ob-status ${st}`;
  }
  function askScreen() {
    if (!selected || !screenTab) return;
    if (typeof send === 'function' && Array.isArray(state.features) && state.features.includes('screen')) send({ t: 'screen', id: screenTab, rows: 22 });
    const p = people.get(selected.id);
    if (p) updateBalloonStatus(p);
  }
  function closeBalloon() {
    selected = null;
    screenTab = null;
    clearInterval(screenTimer);
    if (balloon) balloon.hidden = true;
  }
  function placeBalloon() {
    if (!selected || balloon.hidden) return;
    const p = people.get(selected.id);
    if (!p) return;
    const sitting = p.mode === 'sit' || p.mode === 'gone' || (p.mode === 'stay' && p.goal && p.goal.sit);
    const A = { X: p.x * T, Y: p.y * T - (sitting ? 52 : 58) };
    const c = toCss(A.X, A.Y);
    const w = balloon.offsetWidth;
    const h = balloon.offsetHeight;
    const vw = root.clientWidth;
    let x = c.x - w / 2;
    x = Math.max(8, Math.min(vw - w - 8, x));
    let y = c.y - h - 14;
    let below = false;
    if (y < 52) { y = c.y + (sitting ? 60 : 66) * Z(); below = true; }
    balloon.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    balloon.classList.toggle('below', below);
    balloon.style.setProperty('--tail', `${Math.round(Math.max(16, Math.min(w - 16, c.x - x)))}px`);
  }

  function openSession(id) {
    close();
    if (typeof activateSession === 'function') activateSession(id);
    if (typeof focusActive === 'function') requestAnimationFrame(() => focusActive());
  }

  // ---------------------------------------------------------------- building the view
  function build() {
    root = document.createElement('div');
    root.id = 'office';
    root.hidden = true;
    root.tabIndex = -1;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Office view');
    root.innerHTML = `
      <canvas class="office-world" aria-hidden="true"></canvas>
      <canvas class="office-over" aria-hidden="true"></canvas>
      <div class="office-hud">
        <div class="office-title"><span class="office-logo" aria-hidden="true"></span><b>Office</b><span class="office-stats"></span></div>
        <div class="office-tools">
          <button type="button" data-act="out" title="Zoom out (-)" aria-label="Zoom out">−</button>
          <button type="button" data-act="fit" title="See everyone (0)" aria-label="See everyone">⤢</button>
          <button type="button" data-act="in" title="Zoom in (+)" aria-label="Zoom in">+</button>
          <button type="button" data-act="sky" title="Time of day: follows the clock" aria-label="Time of day">◐</button>
          <button type="button" data-act="close" title="Back to the terminals (Esc)" aria-label="Close">✕</button>
        </div>
      </div>
      <div class="office-hint">Drag to look around · wheel to zoom · click someone to see their screen · double-click to open their session</div>
      <div class="office-balloon" hidden>
        <div class="ob-head"><span class="ob-name"></span><span class="ob-status"></span><span class="ob-run"></span><button type="button" class="ob-close" aria-label="Close">✕</button></div>
        <div class="ob-tabs" hidden></div>
        <pre class="ob-screen"></pre>
        <form class="ob-form"><input class="ob-input" type="text" placeholder="Type here and press Enter to send it" autocomplete="off" spellcheck="false" aria-label="Send to this terminal"><button type="submit" class="ob-send" title="Send (Enter)">↵</button><button type="button" class="ob-open">Open session</button></form>
      </div>`;
    document.body.append(root);
    cv = root.querySelector('.office-world');
    ctx = cv.getContext('2d');
    ov = root.querySelector('.office-over');
    octx = ov.getContext('2d');
    balloon = root.querySelector('.office-balloon');

    root.querySelector('.office-tools').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const act = b.dataset.act;
      const cx = root.clientWidth / 2;
      const cy = root.clientHeight / 2;
      if (act === 'in') zoomTo(level + 1, cx, cy);
      else if (act === 'out') zoomTo(level - 1, cx, cy);
      else if (act === 'fit') { userMoved = false; fit(); floorCache = null; }
      else if (act === 'close') close();
      else if (act === 'sky') {
        sky = { auto: 'day', day: 'night', night: 'auto' }[sky];
        b.title = `Time of day: ${{ auto: 'follows the clock', day: 'day', night: 'night' }[sky]}`;
        b.textContent = { auto: '◐', day: '☀', night: '☾' }[sky];
      }
    });

    // Drag to pan (one finger or the mouse), pinch to zoom, click to pick.
    const pts = new Map();
    let drag = null;
    let pinch = null;
    cvEvents(ov);
    function cvEvents(el) {
      el.addEventListener('pointerdown', (e) => {
        el.setPointerCapture(e.pointerId);
        pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pts.size === 1) drag = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y, moved: false };
        if (pts.size === 2) {
          const [a, b] = [...pts.values()];
          pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), level };
          drag = null;
        }
      });
      el.addEventListener('pointermove', (e) => {
        const r = root.getBoundingClientRect();
        if (pts.has(e.pointerId)) pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pinch && pts.size === 2) {
          const [a, b] = [...pts.values()];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          const steps = Math.round(Math.log(d / pinch.d) / Math.log(1.45));
          zoomTo(pinch.level + steps, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
          return;
        }
        if (drag) {
          const dx = e.clientX - drag.x;
          const dy = e.clientY - drag.y;
          if (!drag.moved && Math.hypot(dx, dy) > 4) drag.moved = true;
          if (drag.moved) {
            const s = P() * Z();
            cam.x = drag.cx - dx / s;
            cam.y = drag.cy - dy / s;
            userMoved = true;
            el.style.cursor = 'grabbing';
          }
          return;
        }
        const p = personAt(e.clientX - r.left, e.clientY - r.top);
        hover = p ? { id: p.id } : null;
        el.style.cursor = p || roomSignAt(e.clientX - r.left, e.clientY - r.top) ? 'pointer' : 'grab';
      });
      const up = (e) => {
        pts.delete(e.pointerId);
        if (pts.size < 2) pinch = null;
        if (drag && !drag.moved && e.type === 'pointerup') {
          const r = root.getBoundingClientRect();
          const x = e.clientX - r.left;
          const y = e.clientY - r.top;
          const p = personAt(x, y);
          const sign = !p && roomSignAt(x, y);
          if (p) openBalloon(p);
          else if (sign) focusRoom(sign);
          else closeBalloon();
        }
        drag = null;
        el.style.cursor = 'grab';
      };
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('dblclick', (e) => {
        const r = root.getBoundingClientRect();
        const p = personAt(e.clientX - r.left, e.clientY - r.top);
        if (p) openSession(p.id);
      });
      el.addEventListener('wheel', (e) => {
        e.preventDefault();
        const r = root.getBoundingClientRect();
        if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
          wheelAcc += e.deltaY;
          if (Math.abs(wheelAcc) >= 60) { zoomTo(level + (wheelAcc < 0 ? 1 : -1), e.clientX - r.left, e.clientY - r.top); wheelAcc = 0; }
        } else {
          cam.x += e.deltaX / (P() * Z());
          userMoved = true;
        }
      }, { passive: false });
    }
    let wheelAcc = 0;

    root.addEventListener('keydown', (e) => {
      const inInput = e.target.closest('.office-balloon input');
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (selected) closeBalloon(); else close();
        root.focus();
        return;
      }
      e.stopPropagation(); // the page's own shortcuts stay out while the office is open
      if (inInput) return;
      const s = 40 / (P() * Z());
      const k = e.key;
      if (k === '+' || k === '=') zoomTo(level + 1, root.clientWidth / 2, root.clientHeight / 2);
      else if (k === '-') zoomTo(level - 1, root.clientWidth / 2, root.clientHeight / 2);
      else if (k === '0') { userMoved = false; fit(); floorCache = null; }
      else if (k === 'ArrowLeft' || k === 'a') { cam.x -= s; userMoved = true; }
      else if (k === 'ArrowRight' || k === 'd') { cam.x += s; userMoved = true; }
      else if (k === 'ArrowUp' || k === 'w') { cam.y -= s; userMoved = true; }
      else if (k === 'ArrowDown' || k === 's') { cam.y += s; userMoved = true; }
      else return;
      e.preventDefault();
    });

    balloon.querySelector('.ob-close').onclick = () => { closeBalloon(); root.focus(); };
    balloon.querySelector('.ob-open').onclick = () => selected && openSession(selected.id);
    balloon.querySelector('.ob-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = balloon.querySelector('.ob-input');
      if (!screenTab || typeof sendInput !== 'function') return;
      sendInput(screenTab, `${input.value}\r`);
      input.value = '';
      setTimeout(askScreen, 250);
      setTimeout(askScreen, 900);
    });
    balloon.addEventListener('pointerdown', (e) => e.stopPropagation());
    balloon.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    window.addEventListener('resize', () => { if (open) { resize(); if (!userMoved) fit(); } });
  }

  function stats() {
    const el = root.querySelector('.office-stats');
    const c = { working: 0, idle: 0, asleep: 0, gone: 0 };
    for (const p of people.values()) c[p.status || 'idle']++;
    const parts = [];
    if (c.working) parts.push(`<i class="w"></i>${c.working} working`);
    if (c.idle) parts.push(`<i class="i"></i>${c.idle} idle`);
    if (c.asleep) parts.push(`<i class="s"></i>${c.asleep} asleep`);
    if (c.gone) parts.push(`<i class="g"></i>${c.gone} gone`);
    el.innerHTML = parts.join('') || 'Nobody here yet';
  }
  let statsTimer = 0;

  function show() {
    if (!root) build();
    open = true;
    root.hidden = false;
    document.body.classList.add('office-open');
    world = null;
    sig = '';
    userMoved = false;
    resize();
    rebuild();
    lastFrame = 0;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(frame);
    stats();
    statsTimer = setInterval(stats, 1000);
    root.focus();
    document.querySelector('.office-btn')?.setAttribute('aria-expanded', 'true');
  }

  function close() {
    if (!open) return;
    open = false;
    closeBalloon();
    root.hidden = true;
    document.body.classList.remove('office-open');
    cancelAnimationFrame(raf);
    clearInterval(statsTimer);
    particles = [];
    document.querySelector('.office-btn')?.setAttribute('aria-expanded', 'false');
    if (typeof focusActive === 'function') focusActive();
  }

  window.Office = {
    open: show,
    close,
    toggle: () => (open ? close() : show()),
    isOpen: () => open,
    // Where a session's person is on screen (CSS pixels in the view), or null: for tests and tools.
    locate(id) {
      const p = people.get(id);
      if (!p || !open) return null;
      const sitting = p.mode === 'sit' || p.mode === 'gone' || (p.mode === 'stay' && p.goal && p.goal.sit);
      const a = { X: p.x * T, Y: p.y * T - (sitting ? 22 : 26) };
      return { ...toCss(a.X, a.Y), status: p.status, mode: p.mode };
    },
    zoom(i) { zoomTo(i, root.clientWidth / 2, root.clientHeight / 2); },
    // For tests: the floor plan and the people.
    debug: () => ({ world, people, findPath, cellOf, free, cam, layout, show: (list, folders) => { frozen = true; const f = state.folders; state.folders = folders; world = layout(list); state.folders = f; floorCache = null; people.clear(); for (const x of list) personFor(x); fit(); }, setSky: (v) => { sky = v; }, look: (x, y, i) => { cam.x = x * T; cam.y = y * T; level = i; userMoved = true; } }),
    center(id) {
      const p = people.get(id);
      if (!p) return;
      const a = { X: p.x * T, Y: p.y * T - 20 };
      cam.x = a.X;
      cam.y = a.Y;
      userMoved = true;
    },
    onScreen(msg) {
      if (!open || !selected || msg.id !== screenTab) return;
      const pre = balloon.querySelector('.ob-screen');
      const atEnd = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 8;
      pre.textContent = Array.isArray(msg.lines) && msg.lines.length ? msg.lines.join('\n') : ' ';
      if (atEnd) pre.scrollTop = pre.scrollHeight;
      const run = msg.running ? String(msg.running) : '';
      const el = balloon.querySelector('.ob-run');
      el.textContent = run.length > 60 ? `${run.slice(0, 59)}…` : run;
      el.title = run;
    },
  };

  document.addEventListener('click', (e) => {
    if (e.target.closest('.office-btn')) window.Office.toggle();
  });
})();
