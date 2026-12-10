'use strict';
// Office view: the sessions as people in an isometric office, drawn here pixel by pixel (no image files).
//  - Every session is a person at a desk; every sidebar folder is a room with its name on the door, the sessions
//    outside folders work in cubicles on the open floor, and there is always a kitchen. Rooms are sized to the people
//    in them and laid out on their own, corridors between them; the plan is redrawn when sessions or folders change.
//  - Someone whose terminal is printing types at the keyboard (code rises from the screen); idle people lean back,
//    now and then walk to the water cooler, the printer or the kitchen and come back; after a long quiet they doze
//    off at the desk. A session that has ended leaves an empty chair.
//  - Windows and lights follow the clock (day, sunset, night).
//  - Drag to look around, wheel or pinch to zoom, click someone for a speech balloon with their screen (live) and a
//    line to type into it; double-click, or "Open", goes to that session.
// Reads the page's own state (state.groups, state.tabs, state.folders from app.js) and asks the server for a
// terminal's screen as text ({t:'screen'}) only while a balloon is open.
(() => {
  // ---------------------------------------------------------------- geometry and palette
  const TW = 32;
  const TH = 16;
  const HW = TW / 2;
  const HH = TH / 2;
  const LEVELS = [[0.5, 1], [1, 1], [2, 1], [3, 1], [2, 2], [3, 2], [4, 2]]; // [screen pixels per art pixel, zoom]
  const WALL_H = 34;
  const DESK_H = 16;
  const WORK_MS = 5000;
  const SLEEP_MS = 20 * 60 * 1000;
  const SPEED = 2.2; // tiles per second
  const GAP = 2;     // corridor width

  const SKIN = ['#f6d3b3', '#eab48c', '#d49a6a', '#b07548', '#84522f', '#5e3a22'];
  const HAIR = ['#2b1d14', '#4d3020', '#7a4a24', '#b98a4a', '#e2cf9a', '#151515', '#9c3a1e', '#8a8a8a', '#3b3b46'];
  const SHIRT = ['#f2f1ec', '#cfe0f2', '#9fc0e2', '#f1cfd8', '#dccfa8', '#b9c8b0', '#8fa0b4', '#e9dfc6', '#c9b6d8', '#5f7a9a'];
  const TIES = ['#8a1c2b', '#1f3a6b', '#2d5a3a', '#5a2d6b', '#333344', '#b0862a'];
  const PANTS = ['#2e2f3a', '#3a3328', '#45484f', '#24303f', '#4a3f35'];
  const CARPETS = ['#8b929e', '#9d947f', '#7e8e86', '#928799', '#8a98a5', '#a19e88', '#86909a'];
  const WALL = '#ddd5c2';
  const TRIM = '#b9ae96';
  const HALL = ['#cbc8bf', '#c1beb4'];

  // ---------------------------------------------------------------- small helpers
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
  const tones = new Map();
  function tone(hex, f) {
    const k = hex + f;
    let v = tones.get(k);
    if (v) return v;
    const n = parseInt(hex.slice(1), 16);
    const t = f < 0 ? 0 : 255;
    const p = Math.abs(f);
    const ch = (c) => Math.round((t - c) * p + c);
    v = `rgb(${ch(n >> 16)},${ch((n >> 8) & 255)},${ch(n & 255)})`;
    tones.set(k, v);
    return v;
  }
  function mix(a, b, t) {
    const x = parseInt(a.slice(1), 16);
    const y = parseInt(b.slice(1), 16);
    const ch = (s) => Math.round(((x >> s) & 255) * (1 - t) + ((y >> s) & 255) * t);
    return `#${((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1)}`;
  }
  const iso = (x, y, z = 0) => ({ X: (x - y) * HW, Y: (x + y) * HH - z });

  // ---------------------------------------------------------------- state
  let root = null;
  let cv = null;    // the world, in art pixels (scaled up by CSS, pixelated)
  let ctx = null;
  let ov = null;    // names, signs and code, at full resolution
  let octx = null;
  let open = false;
  let raf = 0;
  let level = 2;
  const cam = { x: 0, y: 0 };
  let world = null;
  let sig = '';
  let sigAt = 0;
  const people = new Map(); // session id -> person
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

  const P = () => LEVELS[level][0];
  const Z = () => LEVELS[level][1];

  // ---------------------------------------------------------------- sessions from the page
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
    const alive = s.tabs.some((t) => t.alive !== false);
    if (!alive) return 'gone';
    const last = Math.max(0, ...s.tabs.map((t) => t.changedAt || 0));
    if (last && now - last < WORK_MS) return 'working';
    if (last && now - last > SLEEP_MS) return 'asleep';
    return 'idle';
  }

  // ---------------------------------------------------------------- the floor plan
  // A room: desks in a grid of 3x3 cells (walkway column, then a two-tile desk; chair row, desk row, aisle row),
  // a strip along the back wall, a strip in front for the cooler and plants, a door in the front wall.
  function planRoom(spec) {
    const n = spec.members.length;
    let cols;
    let rows;
    if (spec.kind === 'kitchen') { cols = 2; rows = 1; } else {
      cols = Math.max(1, Math.min(spec.kind === 'open' ? 6 : 4, Math.ceil(Math.sqrt(n * 1.4))));
      rows = Math.max(1, Math.ceil(n / cols));
    }
    const w = Math.max(spec.kind === 'kitchen' ? 8 : 7, cols * 3 + 1);
    const d = spec.kind === 'kitchen' ? 7 : Math.max(6, 1 + rows * 3 + 2);
    return { ...spec, cols, rows, w, d };
  }

  function layout(list) {
    const folders = Array.isArray(state.folders) ? state.folders : [];
    const specs = [];
    const loose = list.filter((s) => !s.folder || !folders.some((f) => f.id === s.folder));
    if (loose.length) specs.push({ id: 'open', name: 'Open floor', kind: 'open', members: loose });
    for (const f of folders) {
      const members = list.filter((s) => s.folder === f.id);
      if (members.length) specs.push({ id: f.id, name: f.name || 'Room', kind: 'room', members });
    }
    specs.push({ id: 'kitchen', name: 'Kitchen', kind: 'kitchen', members: [] });
    const rooms = specs.map(planRoom);

    // Shelves, left to right then down, about as wide as they are deep on screen.
    const area = rooms.reduce((a, r) => a + (r.w + GAP) * (r.d + GAP), 0);
    const maxW = Math.max(...rooms.map((r) => r.w), Math.ceil(Math.sqrt(area * 1.3)));
    let x = 0;
    let y = 0;
    let shelfH = 0;
    let shelf = [];
    const shelves = [];
    for (const r of rooms) {
      if (x > 0 && x + r.w > maxW) {
        shelves.push({ y, h: shelfH, rooms: shelf });
        y += shelfH + GAP;
        x = 0;
        shelfH = 0;
        shelf = [];
      }
      r.x = x + 1; // a corridor down the left side
      r.y = y + 1;
      x += r.w + GAP;
      shelfH = Math.max(shelfH, r.d);
      shelf.push(r);
    }
    shelves.push({ y, h: shelfH, rooms: shelf });
    for (const sh of shelves) for (const r of sh.rooms) r.corridorY = sh.y + 1 + sh.h + GAP / 2;
    const W = Math.max(...rooms.map((r) => r.x + r.w)) + 1;
    const D = Math.max(...rooms.map((r) => r.y + r.d)) + GAP + 1;

    const items = [];
    const seats = new Map();
    for (const r of rooms) furnish(r, items, seats);
    return { rooms, items, seats, W, D, kitchen: rooms.find((r) => r.kind === 'kitchen') };
  }

  // Everything in a room as drawables: { depth, draw(t) }.
  function furnish(r, items, seats) {
    const R = rng(hash(r.id));
    r.carpet = r.kind === 'kitchen' ? '#d9d3c4' : CARPETS[hash(r.id + r.name) % CARPETS.length];
    r.spots = [];
    r.door = { x: r.x + 1.5, y: r.y + r.d };
    const add = (depth, draw) => items.push({ depth, draw });
    const boxItem = (x, y, z, w, d, h, col, extra) => add(x + w / 2 + y + d / 2, (t) => { box(x, y, z, w, d, h, col); if (extra) extra(t); });

    // Back walls (north and west), tall, with windows and things on them; front walls low, glass above.
    for (let i = 0; i < r.w; i++) {
      const wx = r.x + i;
      add(wx + 0.5 + r.y - 0.1 - 0.4, () => {
        box(wx, r.y - 0.2, 0, 1, 0.2, WALL_H, WALL);
        box(wx, r.y - 0.2, WALL_H, 1, 0.2, 2, TRIM);
        if (i % 3 === 1 && i < r.w - 1) windowOn(wx, r.y);
      });
    }
    for (let j = 0; j < r.d; j++) {
      const wy = r.y + j;
      add(r.x - 0.1 + wy + 0.5 - 0.4, () => {
        box(r.x - 0.2, wy, 0, 0.2, 1, WALL_H, WALL);
        box(r.x - 0.2, wy, WALL_H, 0.2, 1, 2, TRIM);
      });
    }
    add(r.x - 0.2 + r.y - 0.2, () => box(r.x - 0.2, r.y - 0.2, 0, 0.2, 0.2, WALL_H + 2, TRIM));
    // On the west wall: a whiteboard in rooms, a corkboard on the open floor.
    if (r.d >= 4) {
      const y0 = r.y + 1.2;
      add(r.x + y0 + 0.9, () => boardOn(r.x, y0, 1.8, r.kind === 'open' ? 'cork' : r.kind === 'kitchen' ? 'menu' : 'white', hash(r.id)));
    }
    // A clock on the north wall.
    add(r.x + r.w - 1.5 + r.y, () => clockOn(r.x + r.w - 1.5, r.y));

    for (let i = 0; i < r.w; i++) {
      const wx = r.x + i;
      if (wx >= r.x + 1 && wx < r.x + 2) {
        add(wx + 0.5 + r.y + r.d + 0.1, () => doorFrame(wx, r.y + r.d));
        continue;
      }
      add(wx + 0.5 + r.y + r.d + 0.1 + 0.6, () => glassWall(wx, r.y + r.d, 1, 0.12, 'x'));
    }
    for (let j = 0; j < r.d; j++) {
      const wy = r.y + j;
      add(r.x + r.w + 0.06 + wy + 0.5 + 0.6, () => glassWall(r.x + r.w, wy, 0.12, 1, 'y'));
    }

    if (r.kind === 'kitchen') {
      // Counter along the back wall with a coffee machine and a microwave; a fridge, a vending machine,
      // a round table with chairs, a couch along the west wall.
      for (let i = 0; i < 4; i++) boxItem(r.x + 0.2 + i, r.y + 0.05, 0, 1, 0.8, 15, '#d8d2c2', i === 0 ? () => {
        box(r.x + 0.4, r.y + 0.2, 15, 0.45, 0.45, 9, '#2f3136');
        pxRect(iso(r.x + 0.6, r.y + 0.65, 21), 1, 1, '#ff5a4a');
      } : i === 2 ? () => box(r.x + 2.3, r.y + 0.15, 15, 0.7, 0.55, 6, '#eceae4') : null);
      boxItem(r.x + 4.3, r.y + 0.05, 0, 0.9, 0.85, 30, '#eef0f2', () => {
        line(iso(r.x + 4.3, r.y + 0.9, 18), iso(r.x + 5.2, r.y + 0.9, 18), '#b8bcc2');
      });
      boxItem(r.x + 5.5, r.y + 0.05, 0, 1, 0.85, 30, '#3d4f7a', () => {
        const a = iso(r.x + 5.62, r.y + 0.9, 27);
        quad(iso(r.x + 5.62, r.y + 0.9, 27), iso(r.x + 6.3, r.y + 0.9, 27), iso(r.x + 6.3, r.y + 0.9, 9), iso(r.x + 5.62, r.y + 0.9, 9), 'rgba(170,220,255,0.55)');
        pxRect(a, 1, 1, '#ffffff');
      });
      const tx = r.x + 4.5;
      const ty = r.y + 3.6;
      boxItem(tx - 0.5, ty - 0.5, 0, 0.18, 0.18, 12, '#6b5b4b');
      add(tx + ty + 0.2, () => { box(tx - 1, ty - 1, 12, 1.1, 1.1, 2, '#c8a97e'); });
      boxItem(tx - 1.7, ty - 0.7, 0, 0.55, 0.55, 8, '#7f8fa3', () => box(tx - 1.75, ty - 0.75, 8, 0.12, 0.6, 10, '#6f7f93'));
      boxItem(tx + 0.3, ty - 0.7, 0, 0.55, 0.55, 8, '#7f8fa3');
      // Couch.
      boxItem(r.x + 0.15, r.y + 3, 0, 1, 2.6, 8, '#8a5a44', () => {
        box(r.x + 0.15, r.y + 3, 8, 0.3, 2.6, 8, '#7a4c38');
        box(r.x + 0.15, r.y + 2.85, 8, 1, 0.3, 5, '#7a4c38');
      });
      plant(r.x + r.w - 0.8, r.y + r.d - 0.8, R, add);
      r.spots.push({ x: r.x + 1.5, y: r.y + 1.4, face: 'up', what: 'coffee' }, { x: r.x + 4.7, y: r.y + 1.4, face: 'up', what: 'fridge' },
        { x: r.x + 6, y: r.y + 1.5, face: 'up', what: 'snack' }, { x: r.x + 3.3, y: r.y + 3.6, face: 'right', what: 'chat' });
      return;
    }

    // Desks.
    r.members.forEach((s, i) => {
      const c = i % r.cols;
      const row = Math.floor(i / r.cols);
      const ox = r.x + c * 3;
      const oy = r.y + 1 + row * 3;
      const seat = { x: ox + 2, y: oy + 0.55, walkX: ox + 0.5, room: r, monitor: iso(ox + 2.05, oy + 1.55, DESK_H + 12) };
      seats.set(s.id, seat);
      const rs = rng(hash(s.id));
      const deskCol = r.kind === 'open' ? '#d9d8d2' : pick(rs, ['#c8ad84', '#b89a6e', '#d7d4cc']);
      // Chair: back behind the person, seat under them.
      add(ox + 2 + oy + 0.15, () => {
        box(ox + 1.68, oy + 0.08, 0, 0.1, 0.1, 6, '#3a3d44');
        box(ox + 1.65, oy + 0.08, 8, 0.7, 0.14, 14, '#3b4252');
      });
      add(ox + 2 + oy + 0.5, () => box(ox + 1.65, oy + 0.22, 8, 0.7, 0.62, 3, '#465066'));
      // Desk with monitor, keyboard, mug and papers.
      add(ox + 2 + oy + 1.45, (t) => {
        box(ox + 1, oy + 1.02, 0, 2, 0.9, DESK_H, deskCol);
        box(ox + 1.45, oy + 1.15, DESK_H, 1.1, 0.28, 1, '#2b2e34'); // keyboard
        box(ox + 1.12, oy + 1.25, DESK_H, 0.22, 0.22, 3, pick(rng(hash(s.id) + 7), ['#f2f2f2', '#d64545', '#3a6fb0', '#f0c040']));
        box(ox + 2.6, oy + 1.2, DESK_H, 0.3, 0.4, 1, '#f4f4ee');
      });
      add(ox + 2.05 + oy + 1.6, (t) => monitor(ox + 1.55, oy + 1.5, s, t));
      if (r.kind === 'open') {
        // Cubicle panels: behind the chair row and beside the desk.
        add(ox + 1.5 + oy - 0.3, () => box(ox + 0.9, oy - 0.05, 0, 2.1, 0.1, 22, '#7d8ea3'));
        add(ox + 0.95 + oy + 1.5, () => box(ox + 0.9, oy + 0.95, 0, 0.1, 1.1, 22, '#7d8ea3'));
      }
    });

    // The back strip: cabinets and a bookshelf between the desks' walkways; the front strip: a cooler, a printer, plants.
    const front = r.y + r.d - 1.1;
    plant(r.x + 0.45, r.y + r.d - 0.55, R, add);
    if (r.w >= 7) plant(r.x + r.w - 0.5, r.y + 0.45, R, add);
    const cx = r.x + r.w - 1.2;
    boxItem(cx - 0.3, front - 0.1, 0, 0.6, 0.6, 12, '#e8e8e6', () => {
      box(cx - 0.22, front - 0.02, 12, 0.44, 0.44, 9, '#8fc4ee');
      box(cx - 0.12, front + 0.08, 21, 0.24, 0.24, 2, '#6aa8dc');
    });
    r.spots.push({ x: cx - 0.6, y: front + 0.3, face: 'right', what: 'water' });
    if (r.members.length >= 4 || r.kind === 'open') {
      const px = r.x + Math.floor(r.w / 2);
      boxItem(px, front - 0.1, 0, 1.1, 0.75, 14, '#d4d6d8', () => {
        box(px + 0.1, front, 14, 0.9, 0.55, 3, '#4a4d55');
        pxRect(iso(px + 1.05, front + 0.3, 11), 1, 1, '#5fd07a');
      });
      r.spots.push({ x: px + 0.5, y: front + 1.05, face: 'up', what: 'print' });
    }
    if (r.w >= 7) {
      boxItem(r.x + 1.25, r.y + 0.02, 0, 0.6, 0.5, 18, '#9aa0a8', () => {
        for (let k = 1; k < 3; k++) line(iso(r.x + 1.25, r.y + 0.52, k * 6), iso(r.x + 1.85, r.y + 0.52, k * 6), '#80868e');
      });
    }
    r.spots.push({ x: r.x + 0.6, y: front + 0.2, face: 'left', what: 'window' });
  }

  function plant(x, y, R, add) {
    const tall = R() > 0.5;
    const leaf = pick(R, ['#3f8a4a', '#4f9a52', '#2f7a46']);
    add(x + y + 0.3, () => {
      box(x - 0.2, y - 0.2, 0, 0.4, 0.4, 6, '#a0613c');
      const h = tall ? 22 : 12;
      box(x - 0.08, y - 0.08, 6, 0.16, 0.16, h - 8, '#5a4128');
      box(x - 0.32, y - 0.32, h - 6, 0.64, 0.64, 7, leaf);
      box(x - 0.22, y - 0.22, h + 1, 0.44, 0.44, 5, tone(leaf, 0.12));
      if (tall) box(x - 0.36, y - 0.1, h - 12, 0.3, 0.3, 4, tone(leaf, -0.1));
    });
  }

  // ---------------------------------------------------------------- drawing primitives (in art pixels at zoom 1)
  function poly(pts, col) {
    ctx.beginPath();
    ctx.moveTo(pts[0].X, pts[0].Y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].X, pts[i].Y);
    ctx.closePath();
    ctx.fillStyle = col;
    ctx.fill();
  }
  const quad = (a, b, c, d, col) => poly([a, b, c, d], col);
  function line(a, b, col) {
    ctx.beginPath();
    ctx.moveTo(a.X, a.Y);
    ctx.lineTo(b.X, b.Y);
    ctx.strokeStyle = col;
    ctx.lineWidth = 1 / Z();
    ctx.stroke();
  }
  function pxRect(p, w, h, col) {
    ctx.fillStyle = col;
    ctx.fillRect(Math.round(p.X), Math.round(p.Y), w, h);
  }
  // A prism over [x, x+w] x [y, y+d] from height z to z+h: its top, south face and east face.
  function box(x, y, z, w, d, h, col) {
    const top = z + h;
    const a = iso(x, y, top);
    const b = iso(x + w, y, top);
    const c = iso(x + w, y + d, top);
    const e = iso(x, y + d, top);
    const c0 = iso(x + w, y + d, z);
    const e0 = iso(x, y + d, z);
    const b0 = iso(x + w, y, z);
    poly([e, c, c0, e0], tone(col, -0.1));
    poly([b, c, c0, b0], tone(col, -0.26));
    poly([a, b, c, e], col);
  }

  function windowOn(x, y) {
    const s = skyColors();
    const p = (u, z) => iso(x + u, y, z);
    quad(p(0.1, 30), p(0.9, 30), p(0.9, 10), p(0.1, 10), TRIM);
    quad(p(0.15, 29), p(0.85, 29), p(0.85, 11), p(0.15, 11), s.top);
    quad(p(0.15, 18), p(0.85, 18), p(0.85, 11), p(0.15, 11), s.bottom);
    if (s.stars) for (let k = 0; k < 3; k++) pxRect(p(0.25 + k * 0.22, 26 - ((x * 7 + k * 5) % 6)), 1, 1, '#e8ecff');
    if (!s.stars) quad(p(0.2, 15), p(0.32, 15), p(0.32, 11), p(0.2, 11), s.city);
    if (!s.stars) quad(p(0.55, 17), p(0.7, 17), p(0.7, 11), p(0.55, 11), s.city);
    line(p(0.5, 29), p(0.5, 11), TRIM);
    line(p(0.15, 20), p(0.85, 20), TRIM);
  }

  function boardOn(x, y0, len, kind, seed) {
    const p = (v, z) => iso(x, y0 + v, z);
    if (kind === 'white') {
      quad(p(0, 28), p(len, 28), p(len, 12), p(0, 12), '#9aa0a6');
      quad(p(0.05, 27), p(len - 0.05, 27), p(len - 0.05, 13), p(0.05, 13), '#f7f8f6');
      const R = rng(seed);
      for (let k = 0; k < 4; k++) {
        const v = 0.15 + R() * (len - 0.6);
        const z = 15 + R() * 10;
        line(p(v, z), p(v + 0.2 + R() * 0.4, z + (R() - 0.5) * 3), pick(R, ['#d33', '#2a62c9', '#1d8a4a', '#333']));
      }
    } else if (kind === 'cork') {
      quad(p(0, 27), p(len, 27), p(len, 13), p(0, 13), '#b98c5a');
      const R = rng(seed);
      for (let k = 0; k < 5; k++) {
        const v = 0.1 + R() * (len - 0.4);
        const z = 15 + R() * 9;
        quad(p(v, z + 3), p(v + 0.25, z + 3), p(v + 0.25, z), p(v, z), pick(R, ['#fff7a8', '#ffffff', '#ffd1dc', '#c9f2ff']));
      }
    } else {
      quad(p(0, 28), p(len, 28), p(len, 14), p(0, 14), '#2e3a2e');
      for (let k = 0; k < 4; k++) line(p(0.2, 25 - k * 3), p(0.9 + (k % 2) * 0.4, 25 - k * 3), '#e6e6d8');
    }
  }

  function clockOn(x, y) {
    const c = iso(x, y, 30);
    ctx.fillStyle = '#5a5f66';
    ctx.beginPath(); ctx.ellipse(c.X, c.Y, 4.5, 4.5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fbfbf6';
    ctx.beginPath(); ctx.ellipse(c.X, c.Y, 3.7, 3.7, 0, 0, Math.PI * 2); ctx.fill();
    const d = new Date();
    const hand = (a, len, col) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.moveTo(c.X, c.Y); ctx.lineTo(c.X + Math.sin(a) * len, c.Y - Math.cos(a) * len); ctx.stroke();
    };
    hand(((d.getHours() % 12) + d.getMinutes() / 60) / 12 * Math.PI * 2, 2.2, '#222');
    hand(d.getMinutes() / 60 * Math.PI * 2, 3.2, '#222');
    hand(d.getSeconds() / 60 * Math.PI * 2, 3.3, '#c33');
  }

  function glassWall(x, y, w, d, along) {
    box(x, y, 0, w, d, 6, TRIM);
    const top = 26;
    const a = along === 'x' ? [iso(x, y + d, top), iso(x + w, y + d, top), iso(x + w, y + d, 6), iso(x, y + d, 6)]
      : [iso(x + w, y, top), iso(x + w, y + d, top), iso(x + w, y + d, 6), iso(x + w, y, 6)];
    poly(a, 'rgba(190,225,240,0.16)');
    line(a[0], a[1], 'rgba(120,130,140,0.9)');
    line(a[1], a[2], 'rgba(120,130,140,0.5)');
  }

  function doorFrame(x, y) {
    box(x, y, 0, 0.08, 0.12, 26, TRIM);
    box(x + 0.92, y, 0, 0.08, 0.12, 26, TRIM);
    box(x, y, 26, 1, 0.12, 2, TRIM);
  }

  function monitor(x, y, s, t) {
    const st = statusOf(s);
    box(x + 0.4, y + 0.02, DESK_H, 0.2, 0.15, 3, '#2b2e34');
    box(x, y - 0.05, DESK_H + 3, 1, 0.12, 10, '#3a3f49');
    box(x + 0.3, y + 0.07, DESK_H + 6, 0.4, 0.04, 4, '#454b56'); // the back's bulge
    // The back of the screen glows at its edge in the screen's colour; a LED says whether it is on.
    const glow = st === 'working' ? 'rgba(120,255,170,0.55)' : st === 'gone' ? null : 'rgba(110,170,255,0.35)';
    if (glow) line(iso(x, y - 0.05, DESK_H + 13), iso(x + 1, y - 0.05, DESK_H + 13), glow);
    const led = iso(x + 0.9, y + 0.07, DESK_H + 4);
    pxRect(led, 1, 1, st === 'working' ? '#5dff8f' : st === 'gone' ? '#55585e' : '#6aa8ff');
  }

  // ---------------------------------------------------------------- people
  function lookOf(id) {
    const R = rng(hash(id) ^ 0x9e3779b9);
    return {
      skin: pick(R, SKIN), hair: pick(R, HAIR), shirt: pick(R, SHIRT), pants: pick(R, PANTS),
      tie: R() < 0.45 ? pick(R, TIES) : null, style: pick(R, ['short', 'short', 'long', 'bald', 'bun', 'curly', 'side']),
      glasses: R() < 0.3, beard: R() < 0.2,
    };
  }

  function personFor(s) {
    let p = people.get(s.id);
    const seat = world.seats.get(s.id);
    if (!p) {
      p = { id: s.id, look: lookOf(s.id), x: seat.x, y: seat.y, mode: 'sit', path: [], nextTrip: Date.now() + 20000 + Math.random() * 60000, wait: 0, cup: false, phase: Math.random() * 10 };
      people.set(s.id, p);
    }
    p.s = s;
    if (p.seat !== seat) {
      // Moved to another room (a new plan): back at the new desk.
      p.seat = seat;
      p.x = seat.x;
      p.y = seat.y;
      p.mode = 'sit';
      p.path = [];
    }
    return p;
  }

  // From one point to another: down the walkway to the room's front strip, out of the door, along the corridors.
  function route(from, to) {
    const out = [];
    const a = from.room;
    const b = to.room;
    if (from.seat) out.push({ x: from.walkX, y: from.y }, { x: from.walkX, y: a.y + a.d - 0.6 });
    if (a === b) {
      out.push({ x: to.x, y: a.y + a.d - 0.6 });
    } else {
      out.push({ x: a.door.x, y: a.y + a.d - 0.6 }, { x: a.door.x, y: a.corridorY });
      if (Math.abs(a.corridorY - b.corridorY) > 0.01) out.push({ x: 0.2, y: a.corridorY }, { x: 0.2, y: b.corridorY });
      out.push({ x: b.door.x, y: b.corridorY }, { x: b.door.x, y: b.y + b.d - 0.6 });
      if (!to.seat) out.push({ x: to.x, y: b.y + b.d - 0.6 });
    }
    if (to.seat) out.push({ x: to.walkX, y: b.y + b.d - 0.6 }, { x: to.walkX, y: to.y }, { x: to.x, y: to.y });
    else out.push({ x: to.x, y: to.y });
    return out;
  }

  function think(p, now) {
    const st = statusOf(p.s, now);
    p.status = st;
    const seat = p.seat;
    if (st === 'gone') { p.mode = 'gone'; p.path = []; p.x = seat.x; p.y = seat.y; return; }
    if (p.mode === 'gone') { p.mode = 'sit'; p.x = seat.x; p.y = seat.y; }
    if (st === 'working' && p.mode !== 'sit' && p.mode !== 'return') {
      // Back to work: straight to the desk.
      const here = { x: p.x, y: p.y, room: p.at || seat.room };
      p.path = route(here, { ...seat, seat: true });
      p.mode = 'return';
    }
    if (p.mode === 'sit' && st === 'idle' && now > p.nextTrip && p.id !== (selected && selected.id)) {
      const room = seat.room;
      const kitchen = world.kitchen;
      const far = kitchen && Math.random() < 0.4;
      const spots = far ? kitchen.spots : room.spots;
      if (spots.length) {
        const spot = spots[Math.floor(Math.random() * spots.length)];
        const to = { ...spot, room: far ? kitchen : room };
        p.path = route({ ...seat, seat: true }, to);
        p.mode = 'trip';
        p.goal = to;
        p.at = to.room;
      }
      p.nextTrip = now + 45000 + Math.random() * 120000;
    }
    if (p.mode === 'stay' && now > p.wait) {
      p.path = route({ x: p.x, y: p.y, room: p.at }, { ...seat, seat: true });
      p.mode = 'return';
      p.cup = p.goal && /coffee|water|fridge|snack/.test(p.goal.what);
    }
  }

  function walk(p, dt) {
    if (!p.path.length) return;
    let left = SPEED * dt;
    while (left > 0 && p.path.length) {
      const t = p.path[0];
      const dx = t.x - p.x;
      const dy = t.y - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= left) {
        p.x = t.x; p.y = t.y; left -= dist; p.path.shift();
      } else {
        p.x += (dx / dist) * left; p.y += (dy / dist) * left; left = 0;
        p.dir = { dx, dy };
      }
    }
    if (!p.path.length) {
      if (p.mode === 'trip') { p.mode = 'stay'; p.wait = Date.now() + 3000 + Math.random() * 6000; p.dir = faceDir(p.goal.face); } else if (p.mode === 'return') { p.mode = 'sit'; p.cup = p.cup && Math.random() < 0.9; p.at = null; }
    }
  }
  const faceDir = (f) => ({ up: { dx: 0, dy: -1 }, left: { dx: -1, dy: 0 }, right: { dx: 1, dy: 0 } }[f] || { dx: 0, dy: 1 });

  function drawPerson(p, t) {
    const L = p.look;
    const A = iso(p.x, p.y, 0);
    const r = (x, z, w, h, col) => { ctx.fillStyle = col; ctx.fillRect(Math.round(A.X + x), Math.round(A.Y - z - h), w, h); };
    const shirtD = tone(L.shirt, -0.18);
    const skinD = tone(L.skin, -0.15);
    if (p.mode === 'sit') {
      const st = p.status;
      if (st === 'asleep') {
        r(-6, 13, 12, 4, shirtD);            // arms folded on the desk
        r(-5, 11, 10, 9, L.shirt);
        r(-4, 16, 8, 6, L.hair);              // head down, hair up
        r(-3, 15, 6, 2, L.skin);
        return;
      }
      const typing = st === 'working';
      const lean = st === 'idle' ? 1 : 0;
      const k = Math.floor(t / 110 + p.phase);
      r(-5, 11 + lean, 10, 13, L.shirt);
      r(3, 11 + lean, 2, 13, shirtD);
      r(-2, 22 + lean, 4, 2, tone(L.shirt, 0.25));
      if (L.tie) r(-1, 13 + lean, 2, 9, L.tie);
      // Arms: forward to the keyboard when typing, by the sides otherwise (a mug in hand after the kitchen).
      if (typing) {
        r(-7, 14, 2, 8, shirtD); r(5, 14, 2, 8, shirtD);
        r(-6, 13 + (k % 2), 3, 2, L.skin); r(3, 13 + ((k + 1) % 2), 3, 2, L.skin);
      } else {
        r(-7, 13 + lean, 2, 10, shirtD); r(5, 13 + lean, 2, 10, shirtD);
        if (p.cup) { r(5, 14, 3, 4, '#f4f4f4'); r(8, 15, 1, 2, '#f4f4f4'); }
      }
      head(r, L, 24 + lean, skinD, true, typing);
      return;
    }
    // Standing or walking.
    const moving = p.path.length > 0;
    const step = moving ? Math.floor((Date.now() / 140) + p.phase) % 4 : 0;
    const dir = p.dir || { dx: 0, dy: 1 };
    const away = dir.dy < -0.3 || (dir.dx < -0.3 && dir.dy <= 0.3); // moving up the screen: seen from behind
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.beginPath(); ctx.ellipse(A.X, A.Y, 6, 2.6, 0, 0, Math.PI * 2); ctx.fill();
    const lift = [0, 2, 0, -2][step];
    r(-4, Math.max(0, lift), 3, 19 - Math.max(0, lift), L.pants);
    r(1, Math.max(0, -lift), 3, 19 - Math.max(0, -lift), tone(L.pants, -0.1));
    r(-4, Math.max(0, lift), 3, 2, '#1d1d1f');
    r(1, Math.max(0, -lift), 3, 2, '#1d1d1f');
    r(-5, 19, 10, 13, L.shirt);
    r(3, 19, 2, 13, shirtD);
    if (L.tie && !away) r(-1, 21, 2, 9, L.tie);
    const swing = moving ? [1, 0, -1, 0][step] : 0;
    r(-7, 20 + swing, 2, 11, shirtD);
    r(5, 20 - swing, 2, 11, shirtD);
    r(-7, 19 + swing, 2, 2, L.skin);
    r(5, 19 - swing, 2, 2, L.skin);
    if (p.cup && p.mode === 'return') { r(6, 20, 3, 4, '#f4f4f4'); r(9, 21, 1, 2, '#f4f4f4'); }
    head(r, L, 32, skinD, !away, false);
  }

  function head(r, L, z, skinD, front, lit) {
    r(-4, z, 8, 9, L.skin);
    if (front) {
      r(-2, z + 4, 1, 2, '#2a2420');
      r(1, z + 4, 1, 2, '#2a2420');
      r(-1, z + 1, 2, 1, skinD);
      if (L.glasses) { r(-3, z + 5, 3, 1, '#2a2a2a'); r(0, z + 5, 3, 1, '#2a2a2a'); }
      if (L.beard) r(-4, z, 8, 2, L.hair);
    }
    if (lit) r(-4, z, 8, 9, 'rgba(120,255,180,0.18)'); // the screen's light on the face
    const H = L.hair;
    switch (L.style) {
      case 'bald': r(-4, z + 8, 8, 1, skinD); if (!front) r(-4, z + 2, 8, 3, skinD); break;
      case 'long': r(-4, z + 7, 8, 3, H); r(-5, z - 3, 1, 11, H); r(4, z - 3, 1, 11, H); if (!front) r(-4, z - 3, 8, 10, H); break;
      case 'bun': r(-4, z + 7, 8, 3, H); r(-5, z + 4, 1, 5, H); r(4, z + 4, 1, 5, H); r(-2, z + 10, 4, 3, H); if (!front) r(-4, z + 2, 8, 6, H); break;
      case 'curly': r(-5, z + 6, 10, 5, H); r(-5, z + 3, 1, 4, H); r(4, z + 3, 1, 4, H); if (!front) r(-5, z + 1, 10, 6, H); break;
      case 'side': r(-4, z + 7, 8, 3, H); r(-5, z + 5, 3, 3, H); r(4, z + 5, 1, 3, H); if (!front) r(-4, z + 2, 8, 6, H); break;
      default: r(-4, z + 7, 8, 2, H); r(-5, z + 5, 1, 4, H); r(4, z + 5, 1, 4, H); if (!front) r(-4, z + 3, 8, 5, H);
    }
  }

  // ---------------------------------------------------------------- sky and light
  function skyColors() {
    const h = sky === 'day' ? 13 : sky === 'night' ? 23 : new Date().getHours() + new Date().getMinutes() / 60;
    const keys = [
      [0, '#0b1430', '#141c3a', 0.55], [5, '#1a2245', '#3a3560', 0.5], [6.5, '#f0a07a', '#f6cf9a', 0.18],
      [8, '#8ec5ff', '#cfe6ff', 0], [17, '#8ec5ff', '#cfe6ff', 0], [18.5, '#f08a5d', '#f8c27a', 0.15],
      [19.5, '#3a2f5c', '#5a4070', 0.38], [21, '#0b1430', '#141c3a', 0.55], [24, '#0b1430', '#141c3a', 0.55],
    ];
    let i = 0;
    while (i < keys.length - 2 && h >= keys[i + 1][0]) i++;
    const [h0, t0, b0, d0] = keys[i];
    const [h1, t1, b1, d1] = keys[i + 1];
    const f = Math.max(0, Math.min(1, (h - h0) / (h1 - h0 || 1)));
    const dark = d0 + (d1 - d0) * f;
    return { top: mix(t0, t1, f), bottom: mix(b0, b1, f), dark, stars: dark > 0.4, city: dark > 0.3 ? '#2a3050' : '#9fb2c8' };
  }

  // ---------------------------------------------------------------- frame
  function resize() {
    const w = root.clientWidth;
    const h = root.clientHeight;
    const p = P();
    const lw = Math.ceil(w / p);
    const lh = Math.ceil(h / p);
    if (cv.width !== lw || cv.height !== lh) { cv.width = lw; cv.height = lh; }
    cv.style.width = `${lw * p}px`;
    cv.style.height = `${lh * p}px`;
    const dpr = window.devicePixelRatio || 1;
    if (ov.width !== Math.round(w * dpr) || ov.height !== Math.round(h * dpr)) {
      ov.width = Math.round(w * dpr);
      ov.height = Math.round(h * dpr);
      ov.style.width = `${w}px`;
      ov.style.height = `${h}px`;
    }
  }

  // Art pixels at zoom 1 -> CSS pixels on screen.
  function toCss(X, Y) {
    const z = Z();
    const p = P();
    return { x: ((X - cam.x) * z + cv.width / 2) * p, y: ((Y - cam.y) * z + cv.height / 2) * p };
  }
  function fromCss(x, y) {
    const z = Z();
    const p = P();
    return { X: (x / p - cv.width / 2) / z + cam.x, Y: (y / p - cv.height / 2) / z + cam.y };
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
    const a = iso(0, world.D);
    const b = iso(world.W, 0);
    const c = iso(world.W, world.D);
    const minX = a.X;
    const maxX = b.X;
    const minY = -WALL_H - 10;
    const maxY = c.Y;
    cam.x = (minX + maxX) / 2;
    cam.y = (minY + maxY) / 2;
    const w = root.clientWidth;
    const h = root.clientHeight - 60;
    let best = 0;
    for (let i = 0; i < LEVELS.length; i++) {
      const s = LEVELS[i][0] * LEVELS[i][1];
      if ((maxX - minX) * s <= w * 0.96 && (maxY - minY) * s <= h * 0.96) best = i;
    }
    level = best;
    resize();
  }

  // The floors (hall and carpets) once per plan and zoom, as one image.
  function floors() {
    const z = Z();
    if (floorCache && floorCache.z === z) return floorCache;
    const a = iso(0, world.D + 1);
    const b = iso(world.W + 1, 0);
    const c = iso(world.W + 1, world.D + 1);
    const top = iso(0, 0);
    const pad = 2;
    const W = Math.ceil((b.X - a.X) * z) + pad * 2;
    const H = Math.ceil((c.Y - top.Y + 8) * z) + pad * 2;
    const can = document.createElement('canvas');
    can.width = W;
    can.height = H;
    const g = can.getContext('2d');
    const save = ctx;
    ctx = g;
    g.setTransform(z, 0, 0, z, -a.X * z + pad, -top.Y * z + pad + 0);
    box(0, 0, -8, world.W + 1, world.D + 1, 8, '#6d6a64'); // the slab the floor sits on
    for (let x = 0; x <= world.W; x++) {
      for (let y = 0; y <= world.D; y++) {
        poly([iso(x, y), iso(x + 1, y), iso(x + 1, y + 1), iso(x, y + 1)], HALL[(x + y) & 1]);
      }
    }
    for (const r of world.rooms) {
      for (let x = 0; x < r.w; x++) {
        for (let y = 0; y < r.d; y++) {
          const n = hash(`${r.id}:${x}:${y}`) % 3;
          poly([iso(r.x + x, r.y + y), iso(r.x + x + 1, r.y + y), iso(r.x + x + 1, r.y + y + 1), iso(r.x + x, r.y + y + 1)],
            r.kind === 'kitchen' ? ((x + y) & 1 ? '#e4dfd2' : '#cfc8b8') : tone(r.carpet, n === 0 ? 0 : n === 1 ? -0.03 : 0.03));
        }
      }
      // A rug under the kitchen table, a mat at each door.
      if (r.kind === 'kitchen') poly([iso(r.x + 2.6, r.y + 2), iso(r.x + 6.4, r.y + 2), iso(r.x + 6.4, r.y + 5.2), iso(r.x + 2.6, r.y + 5.2)], 'rgba(150,60,50,0.35)');
      poly([iso(r.x + 1.1, r.y + r.d + 0.15), iso(r.x + 1.9, r.y + r.d + 0.15), iso(r.x + 1.9, r.y + r.d + 0.75), iso(r.x + 1.1, r.y + r.d + 0.75)], '#5d5a54');
    }
    ctx = save;
    floorCache = { z, can, X: a.X - pad / z, Y: top.Y - pad / z };
    return floorCache;
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (now - lastFrame < 30) return; // about 30 frames a second
    const dt = Math.min(0.1, (now - (lastFrame || now)) / 1000);
    lastFrame = now;
    if (now - sigAt > 500) { sigAt = now; rebuild(); }
    if (!world) return;
    resize();
    const t = Date.now();
    for (const p of people.values()) { think(p, t); walk(p, dt); }

    const z = Z();
    const W = cv.width;
    const H = cv.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#1c2029';
    ctx.fillRect(0, 0, W, H);
    ctx.setTransform(z, 0, 0, z, Math.round(W / 2 - cam.x * z), Math.round(H / 2 - cam.y * z));
    const f = floors();
    ctx.drawImage(f.can, f.X, f.Y, f.can.width / z, f.can.height / z);

    const list = world.items.slice();
    for (const p of people.values()) {
      if (p.mode === 'gone') continue;
      list.push({ depth: p.x + p.y + (p.mode === 'sit' ? 0 : 0.05), draw: () => drawPerson(p, t) });
    }
    if (selected) {
      const p = people.get(selected.id);
      if (p) list.push({ depth: p.x + p.y - 0.01, draw: () => ring(p, '#ffd84a') });
    }
    if (hover && (!selected || hover.id !== selected.id)) {
      const p = people.get(hover.id);
      if (p) list.push({ depth: p.x + p.y - 0.01, draw: () => ring(p, 'rgba(255,255,255,0.7)') });
    }
    list.sort((a, b) => a.depth - b.depth);
    for (const it of list) it.draw(t);

    // Night: darker, with the screens and the ceiling lights glowing.
    const s = skyColors();
    if (s.dark > 0.02) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = `rgba(12,16,42,${s.dark})`;
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      ctx.setTransform(z, 0, 0, z, Math.round(W / 2 - cam.x * z), Math.round(H / 2 - cam.y * z));
      for (const r of world.rooms) {
        for (let i = 0; i < Math.max(1, Math.round(r.w / 4)); i++) {
          const c = iso(r.x + (i + 0.5) * (r.w / Math.max(1, Math.round(r.w / 4))), r.y + r.d / 2, 0);
          glowAt(c.X, c.Y, 70, `rgba(255,214,150,${0.16 * s.dark})`);
        }
      }
      for (const p of people.values()) {
        if (p.status === 'gone') continue;
        const m = p.seat.monitor;
        glowAt(m.X, m.Y + 6, 26, p.status === 'working' ? `rgba(90,255,160,${0.4 * s.dark})` : `rgba(90,150,255,${0.25 * s.dark})`);
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    overlay(t);
    placeBalloon();
  }

  function glowAt(x, y, r, col) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, col);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  function ring(p, col) {
    const A = iso(p.x, p.y, 0);
    ctx.strokeStyle = col;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(A.X, A.Y, 9, 4.5, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Names over heads, room signs, code rising from busy screens, Zs over sleepers: sharp, on the top canvas.
  function overlay(t) {
    const dpr = window.devicePixelRatio || 1;
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, ov.width, ov.height);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const E = P() * Z();
    const vw = root.clientWidth;
    const vh = root.clientHeight;
    const onScreen = (q) => q.x > -200 && q.y > -100 && q.x < vw + 200 && q.y < vh + 100;

    // Room signs above the back corner.
    octx.textBaseline = 'middle';
    for (const r of world.rooms) {
      const q = toCss(iso(r.x, r.y, WALL_H + 10).X, iso(r.x, r.y, WALL_H + 10).Y);
      if (!onScreen(q)) continue;
      const working = r.members.filter((s) => people.get(s.id)?.status === 'working').length;
      const title = r.name;
      const sub = r.kind === 'kitchen' ? '' : `${r.members.length} ${r.members.length === 1 ? 'person' : 'people'}${working ? ` · ${working} working` : ''}`;
      octx.font = `600 ${E >= 3 ? 13 : 12}px system-ui, sans-serif`;
      const w1 = octx.measureText(title).width;
      octx.font = '11px system-ui, sans-serif';
      const w2 = sub ? octx.measureText(sub).width : 0;
      const bw = Math.max(w1, w2) + 18;
      const bh = sub ? 34 : 22;
      const x = q.x - 4;
      const y = q.y - bh;
      octx.fillStyle = 'rgba(28,32,41,0.86)';
      roundRect(octx, x, y, bw, bh, 6);
      octx.fill();
      octx.fillStyle = r.kind === 'kitchen' ? '#f2c46b' : r.kind === 'open' ? '#9fc6ff' : '#e9e4d6';
      octx.fillRect(x, y + 6, 3, bh - 12);
      octx.font = `600 ${E >= 3 ? 13 : 12}px system-ui, sans-serif`;
      octx.fillStyle = '#f3f1ea';
      octx.fillText(title, x + 10, y + (sub ? 11 : bh / 2));
      if (sub) {
        octx.font = '11px system-ui, sans-serif';
        octx.fillStyle = working ? '#7ee2a4' : '#a7b0bd';
        octx.fillText(sub, x + 10, y + 25);
      }
      r.sign = { x, y, w: bw, h: bh };
    }

    // Code from busy screens.
    for (const p of people.values()) {
      if (E >= 1.5 && p.status === 'working' && p.mode === 'sit' && Math.random() < 0.35) {
        const m = p.seat.monitor;
        particles.push({ X: m.X + (Math.random() - 0.5) * 12, Y: m.Y - 2, born: t, g: pick(Math.random, ['{', '}', '<', '>', '/', ';', '=', '(', ')', '0', '1', '$', '#', '*', '[', ']', '=>', '&&']), c: Math.random() < 0.7 ? '#7dffae' : '#9fd0ff' });
      }
    }
    particles = particles.filter((q) => t - q.born < 1400);
    octx.textAlign = 'center';
    for (const q of particles) {
      const age = (t - q.born) / 1400;
      const c = toCss(q.X, q.Y - age * 22);
      if (!onScreen(c)) continue;
      octx.globalAlpha = Math.max(0, 1 - age) * 0.9;
      octx.font = `600 ${Math.max(8, 4 * E)}px ui-monospace, monospace`;
      octx.fillStyle = q.c;
      octx.fillText(q.g, c.x, c.y);
    }
    octx.globalAlpha = 1;

    // Names (with a status bar) and Zs.
    const showNames = E >= 2;
    for (const p of people.values()) {
      const sitting = p.mode === 'sit' || p.mode === 'gone';
      const A = iso(p.x, p.y, sitting ? 38 : 46);
      const c = toCss(A.X, A.Y);
      if (!onScreen(c)) continue;
      const focus = (hover && hover.id === p.id) || (selected && selected.id === p.id);
      if (p.status === 'asleep') {
        octx.font = `700 ${Math.max(9, 4 * E)}px system-ui, sans-serif`;
        for (let k = 0; k < 3; k++) {
          const ph = ((t / 1600) + k / 3) % 1;
          octx.globalAlpha = 1 - ph;
          octx.fillStyle = '#cfd8ff';
          octx.fillText('z', c.x + 6 + ph * 10 + k * 2, c.y + 14 - ph * 18);
        }
        octx.globalAlpha = 1;
      }
      if (!showNames && !focus) continue;
      const name = p.s.name.length > 22 ? `${p.s.name.slice(0, 21)}…` : p.s.name;
      const col = { working: '#5fe08f', idle: '#e8e8e8', asleep: '#a9b3c4', gone: '#f0807a' }[p.status] || '#e8e8e8';
      octx.font = `600 ${focus ? 12 : 11}px system-ui, sans-serif`;
      octx.lineWidth = 3;
      octx.strokeStyle = 'rgba(0,0,0,0.85)';
      const y = c.y - (p.mode === 'gone' ? -18 : 0);
      octx.strokeText(name, c.x, y);
      octx.fillStyle = col;
      octx.fillText(name, c.x, y);
      const fill = { working: 1, idle: 0.55, asleep: 0.2, gone: 0.06 }[p.status] ?? 0.5;
      octx.fillStyle = 'rgba(0,0,0,0.8)';
      octx.fillRect(c.x - 14, y + 8, 28, 4);
      octx.fillStyle = col;
      octx.fillRect(c.x - 13, y + 9, Math.round(26 * fill), 2);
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

  // ---------------------------------------------------------------- picking
  function personAt(cx, cy) {
    let best = null;
    for (const p of people.values()) {
      const sitting = p.mode === 'sit' || p.mode === 'gone';
      const base = iso(p.x, p.y, sitting ? 10 : 0);
      const topP = iso(p.x, p.y, sitting ? 34 : 42);
      const a = toCss(base.X, base.Y);
      const b = toCss(topP.X, topP.Y);
      const half = 8 * P() * Z();
      if (cx >= a.x - half && cx <= a.x + half && cy >= b.y && cy <= a.y + 4) {
        if (!best || p.x + p.y > best.x + best.y) best = p;
      }
    }
    return best;
  }
  function roomSignAt(cx, cy) {
    return world.rooms.find((r) => r.sign && cx >= r.sign.x && cx <= r.sign.x + r.sign.w && cy >= r.sign.y && cy <= r.sign.y + r.sign.h) || null;
  }

  function zoomTo(i, cx, cy) {
    const n = Math.max(0, Math.min(LEVELS.length - 1, i));
    if (n === level) return;
    const before = fromCss(cx, cy);
    level = n;
    resize();
    floorCache = null;
    const after = fromCss(cx, cy);
    cam.x += before.X - after.X;
    cam.y += before.Y - after.Y;
    userMoved = true;
  }

  function focusRoom(r) {
    const c = iso(r.x + r.w / 2, r.y + r.d / 2, 10);
    cam.x = c.X;
    cam.y = c.Y;
    userMoved = true;
    const vw = root.clientWidth;
    for (let i = LEVELS.length - 1; i >= 0; i--) {
      const s = LEVELS[i][0] * LEVELS[i][1];
      if ((r.w + r.d) * HW * s <= vw * 0.8) { if (i !== level) { level = i; resize(); floorCache = null; } break; }
    }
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
    balloon.querySelector('.ob-screen').textContent = p.status === 'gone' ? 'This session has ended.' : '…';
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
    if (typeof send === 'function') send({ t: 'screen', id: screenTab, rows: 22 });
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
    const sitting = p.mode === 'sit' || p.mode === 'gone';
    const A = iso(p.x, p.y, sitting ? 44 : 52);
    const c = toCss(A.X, A.Y);
    const w = balloon.offsetWidth;
    const h = balloon.offsetHeight;
    const vw = root.clientWidth;
    let x = c.x - w / 2;
    x = Math.max(8, Math.min(vw - w - 8, x));
    let y = c.y - h - 14;
    let below = false;
    if (y < 52) { y = c.y + (sitting ? 60 : 70) * (P() * Z()) / 2; below = true; }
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
      const sitting = p.mode === 'sit' || p.mode === 'gone';
      const a = iso(p.x, p.y, sitting ? 24 : 26);
      return { ...toCss(a.X, a.Y), status: p.status, mode: p.mode };
    },
    zoom(i) { zoomTo(i, root.clientWidth / 2, root.clientHeight / 2); },
    center(id) {
      const p = people.get(id);
      if (!p) return;
      const a = iso(p.x, p.y, 20);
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
