'use strict';
// Office view: the sessions as people in a pixel-art office seen like the old online RPGs, Tibia above all: square
// tiles, with height drawn up and to the left, so walls run in two directions and show their top and their face.
// The art is the OpenTibia Sprite Pack (CC BY 4.0, original sprites by its community, authors in
// /static/office/CREDITS.txt), packed into /static/office/tibia.png + tibia.json by tools/office-art/tibia.py.
//  - The plan is made from the sidebar: a building on a lawn, with rooms along the back (one per folder, plus a
//    conference room and a kitchen), desks on the open floor for the sessions outside folders and a reception at
//    the main door. Each room has its own floor, furniture and door.
//  - Everyone sits at a desk with a monitor (the pack has none: tools/office-art/tibia.py draws it), seen over their
//    shoulder. Someone whose terminal prints works (the screen lights up, code rises); idle people walk, tile by tile
//    and through the doors, to the water barrel, the kitchen, the conference room, a colleague or the lounge and come
//    back; after a long quiet they doze off; an ended session leaves an empty chair. Night falls with the clock, lit
//    by lamps and screens.
//  - Drag to look around, wheel or pinch to zoom; click someone for a speech balloon with their live screen and a
//    line to type into it; double-click, or "Open", goes to that session.
(() => {
  const T = 32;
  const LEVELS = [0.2, 0.25, 0.3, 0.4, 0.5, 0.75, 1, 1.5, 2, 3, 4];
  const WORK_MS = 5000;
  const SLEEP_MS = 20 * 60 * 1000;
  const SPEED = 3.2; // tiles per second
  const M = 3; // lawn around the building, in tiles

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
  let level = 6;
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
  let darkCan = null;
  const Z = () => LEVELS[level];

  // ================================================================ art
  const art = { sheet: null, map: null, pixels: null, ready: false, failed: false, loading: null, looks: new Map() };
  function loadArt() {
    if (art.loading) return art.loading;
    const img = new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = '/static/office/tibia.png'; });
    art.loading = Promise.all([img, fetch('/static/office/tibia.json').then((r) => r.json())])
      .then(([i, m]) => {
        art.sheet = i;
        art.map = m;
        const c = document.createElement('canvas');
        c.width = i.width;
        c.height = i.height;
        const g = c.getContext('2d');
        g.drawImage(i, 0, 0);
        art.pixels = g.getImageData(0, 0, i.width, i.height);
        art.ready = true;
        floorCache = null;
      })
      .catch(() => { art.failed = true; });
    return art.loading;
  }
  // Draws a piece standing on tile (x, y): its bottom right on the tile's bottom right, lifted by `lift` pixels.
  // `k` picks the image: a pattern variant (floors) or an animation frame.
  function piece(g, name, x, y, lift = 0, k = 0) {
    const m = art.map[name];
    if (!m) return;
    const f = m.f[k % m.f.length];
    const w = m.w * T;
    const h = m.h * T;
    g.drawImage(art.sheet, f[0], f[1], w, h, (x + 1) * T - w - lift, (y + 1) * T - h - lift, w, h);
  }
  // The image of a pattern piece (floor) for a tile, or of an animated one at time t.
  function variant(name, x, y, t) {
    const m = art.map[name];
    if (!m) return 0;
    const [px, py] = m.v;
    const frame = m.n > 1 ? Math.floor(t / 300) % m.n : 0;
    return (frame * py + (((y % py) + py) % py)) * px + (((x % px) + px) % px);
  }

  // People: an outfit's grey figure tinted through its mask (yellow hair, red shirt, green trousers, blue shoes),
  // made once per look into a strip of 12 frames (4 directions x 3 steps).
  const OUTFITS = ['o17', 'o18', 'o44', 'o45'];
  const HAIR = [[60, 40, 25], [25, 20, 18], [110, 70, 35], [200, 160, 80], [150, 60, 30], [170, 170, 170], [90, 55, 30], [230, 200, 130]];
  const SHIRTS = [[50, 90, 170], [180, 50, 50], [60, 140, 80], [230, 230, 230], [120, 80, 160], [220, 170, 60], [60, 160, 170], [90, 90, 100], [200, 110, 150], [240, 140, 60]];
  const LEGS = [[50, 50, 60], [40, 50, 90], [90, 70, 50], [130, 130, 140], [30, 30, 35], [70, 90, 70]];
  const SHOES = [[40, 25, 15], [20, 20, 20], [90, 60, 40], [60, 60, 70]];
  function lookOf(id) {
    const r = rng(hash(id) ^ 0x9e3779b9);
    return { o: pick(r, OUTFITS), c: [pick(r, HAIR), pick(r, SHIRTS), pick(r, LEGS), pick(r, SHOES)] };
  }
  function strip(look) {
    const key = `${look.o}:${look.c.join('|')}`;
    let s = art.looks.get(key);
    if (s) return s;
    const m = art.map[look.o];
    const can = document.createElement('canvas');
    can.width = 64 * 12;
    can.height = 64;
    const g = can.getContext('2d');
    const out = g.createImageData(64 * 12, 64);
    const src = art.pixels;
    for (let k = 0; k < 12; k++) {
      const [bx, by] = m.f[k * 2];
      const [mx, my] = m.f[k * 2 + 1];
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const bi = ((by + y) * src.width + bx + x) * 4;
          const a = src.data[bi + 3];
          if (!a) continue;
          const mi = ((my + y) * src.width + mx + x) * 4;
          let c = null;
          if (src.data[mi + 3]) {
            const [r, gg, b] = [src.data[mi], src.data[mi + 1], src.data[mi + 2]];
            c = r > 200 && gg > 200 && b < 60 ? look.c[0] : r > 200 && gg < 60 && b < 60 ? look.c[1] : r < 60 && gg > 200 && b < 60 ? look.c[2] : r < 60 && gg < 60 && b > 200 ? look.c[3] : null;
          }
          const oi = (y * 64 * 12 + k * 64 + x) * 4;
          for (let ch = 0; ch < 3; ch++) out.data[oi + ch] = c ? (src.data[bi + ch] * c[ch]) / 255 : src.data[bi + ch];
          out.data[oi + 3] = a;
        }
      }
    }
    g.putImageData(out, 0, 0);
    s = { can, off: m.off || [0, 0] };
    art.looks.set(key, s);
    return s;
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
  // A grid of tiles. Each has a floor, a list of things standing on it (drawn in order, each lifted by the
  // elevation of those under it), maybe a wall ('o' outer, 'i' inner), and whether it can be walked.
  const ROOM_FLOORS = ['f_wood', 'f_dark', 'f_carpet', 'f_slate', 'f_sand', 'f_marble', 'f_tiles'];

  function teamSize(n) {
    if (n === 1) return { iw: 6, ih: 4, kind: 'office' };
    const cols = clamp(Math.ceil(Math.sqrt(n * 1.3)), 1, 4);
    const rows = Math.ceil(n / cols);
    return { iw: Math.max(7, cols * 3 + 2), ih: rows * 3 + 1, cols, rows, kind: 'team' };
  }

  function layout(list) {
    const folders = Array.isArray(state.folders) ? state.folders : [];
    const rooms = [];
    for (const f of folders) {
      const members = list.filter((s) => s.folder === f.id);
      if (!members.length) continue;
      rooms.push({ id: f.id, name: f.name || 'Room', members, seed: hash(f.id + f.name), ...teamSize(members.length) });
    }
    rooms.sort((a, b) => b.ih - a.ih);
    rooms.splice(Math.min(1, rooms.length), 0, { id: 'conference', name: 'Conference room', kind: 'conference', members: [], seed: 7, iw: 9, ih: 5 });
    rooms.push({ id: 'kitchen', name: 'Kitchen', kind: 'kitchen', members: [], seed: 11, iw: 10, ih: 5 });
    const loose = list.filter((s) => !s.folder || !folders.some((f) => f.id === s.folder));

    const bcols = clamp(Math.ceil(Math.sqrt(loose.length * 1.6)), 1, 10);
    const brows = Math.max(1, Math.ceil(loose.length / bcols));
    const bullW = Math.max(8, bcols * 3 + 3);
    const recW = 11;
    const sumW = rooms.reduce((a, r) => a + r.iw + 1, 0);
    let inner = Math.max(bullW + recW, 22, Math.min(sumW - 1, 48));
    if (sumW > inner * 2) inner = Math.ceil(sumW / Math.ceil(sumW / (inner * 1.5)));
    inner = Math.max(inner, ...rooms.map((r) => r.iw + 4));

    // Bands of rooms; every band after the first leaves a 3-tile aisle, on alternate sides, to the corridor above.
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
    // Building coordinates: x 0 and inner + 1 are the side walls, y 0 the back wall.
    const halls = [];
    let y = 0;
    bands.forEach((band, bi) => {
      const aisleLeft = bi && bi % 2 === 0;
      const avail = bi ? inner - 3 : inner + 1;
      const sum = band.reduce((a, r) => a + r.iw + 1, 0);
      let extra = avail - sum;
      band.forEach((r, i) => { const add = i === band.length - 1 ? extra : Math.floor((avail - sum) / band.length); r.iw += add; extra -= add; });
      const ih = Math.max(...band.map((r) => r.ih));
      if (bi) {
        halls.push({ x: 1, y: y + 1, w: inner, h: 2 }); // corridor
        y += 3; // the band's back wall
        halls.push({ x: aisleLeft ? 1 : inner - 2, y: y, w: 3, h: ih + 2 });
      }
      let x = aisleLeft ? 5 : 1;
      for (const r of band) { r.x = x; r.y = y + 1; r.ih = ih; r.band = bi; r.aisleLeft = aisleLeft; x += r.iw + 1; }
      y += ih + 1; // the band's front wall
    });
    const openY = y + 1;
    const openH = Math.max(brows * 3 + 3, 9);
    const BH = openY + openH + 1; // building height, the last row is the front wall
    const BW = inner + 2;
    const w = {
      W: BW + 2 * M, H: BH + 2 * M, BW, BH, rooms, inner, openY, openH, bullW, recW, loose, bcols,
      tiles: [], seats: new Map(), spots: [], visits: [], lights: [], signs: [], doors: [], halls,
    };
    for (let i = 0; i < w.W * w.H; i++) w.tiles.push({ g: null, items: [], wall: null, block: 0 });
    buildShell(w);
    for (const r of rooms) furnishRoom(w, r);
    furnishOpen(w);
    placeDoors(w);
    outside(w);
    finish(w);
    w.grid = grid(w);
    return w;
  }

  // Building coordinates to tiles.
  const tile = (w, x, y) => { const X = x + M; const Y = y + M; return X >= 0 && Y >= 0 && X < w.W && Y < w.H ? w.tiles[Y * w.W + X] : null; };
  function floor(w, x0, y0, wd, ht, g) { for (let y = y0; y < y0 + ht; y++) for (let x = x0; x < x0 + wd; x++) { const t = tile(w, x, y); if (t) t.g = g; } }
  function wall(w, x, y, kind) { const t = tile(w, x, y); if (t && !t.wall) { t.wall = kind; t.block = 1; } }
  function put(w, x, y, name, block = true, extra = {}) {
    const t = tile(w, x, y);
    if (!t) return null;
    const it = { n: name, ...extra };
    t.items.push(it);
    if (block) t.block = Math.max(t.block, 1);
    return it;
  }

  function buildShell(w) {
    const { BW, BH, inner } = w;
    floor(w, 1, 1, inner, BH - 2, 'f_wood');
    for (const h of w.halls) floor(w, h.x, h.y, h.w, h.h, 'f_tiles');
    floor(w, 1, w.openY, inner - w.recW, w.openH, 'f_brown');
    floor(w, BW - 1 - w.recW, w.openY, w.recW, w.openH, 'f_marble');
    for (let x = 0; x < BW; x++) { wall(w, x, 0, 'o'); wall(w, x, BH - 1, 'o'); }
    for (let y = 0; y < BH; y++) { wall(w, 0, y, 'o'); wall(w, BW - 1, y, 'o'); }
    for (const r of w.rooms) {
      const R = rng(r.seed);
      r.mat = r.kind === 'kitchen' ? 'f_white' : r.kind === 'conference' ? 'f_carpet' : r.kind === 'office' ? 'f_dark' : pick(R, ROOM_FLOORS);
      floor(w, r.x, r.y, r.iw, r.ih, r.mat);
      const south = r.y + r.ih;
      for (let x = r.x - 1; x <= r.x + r.iw; x++) { wall(w, x, r.y - 1, 'i'); wall(w, x, south, 'i'); }
      for (let y = r.y - 1; y <= south; y++) { wall(w, r.x - 1, y, 'i'); wall(w, r.x + r.iw, y, 'i'); }
    }
    // the aisles cut through the walls of the corridors they join
    for (const h of w.halls) for (let y = h.y; y < h.y + h.h; y++) for (let x = h.x; x < h.x + h.w; x++) {
      const t = tile(w, x, y);
      if (t && t.wall === 'i') { t.wall = null; t.block = 0; t.g = 'f_tiles'; }
    }
    w.mainDoor = { x: BW - 1 - Math.ceil(w.recW / 2), y: BH - 1 };
  }

  // Doors, once the furniture is in: where the tiles on both sides of the wall are free (if none is, the middle
  // one, cleared).
  function placeDoors(w) {
    const freeAt = (x, y) => { const t = tile(w, x, y); return !!(t && !t.wall && !t.block); };
    const clear = (x, y) => { const t = tile(w, x, y); if (t && !t.wall && t.block !== 2) { t.items = t.items.filter((it) => it.wallPiece); t.block = 0; } };
    for (const r of w.rooms) {
      const R = rng(r.seed ^ 0x2545f491);
      const south = r.y + r.ih;
      const ok = [];
      for (let x = r.x; x < r.x + r.iw; x++) if (freeAt(x, south - 1) && freeAt(x, south + 1)) ok.push(x);
      r.doorX = ok.length ? ok[Math.floor(R() * ok.length)] : r.x + Math.floor(r.iw / 2);
      if (!ok.length) { clear(r.doorX, south - 1); clear(r.doorX, south + 1); }
      w.doors.push({ x: r.doorX, y: south, room: r });
      w.signs.push({ x: r.doorX + 0.5, y: south + 1.15, room: r });
    }
    clear(w.mainDoor.x, w.mainDoor.y - 1);
    w.doors.push({ x: w.mainDoor.x, y: w.mainDoor.y, main: true });
    for (const d of w.doors) { const t = tile(w, d.x, d.y); t.door = d; t.block = 0; }
  }

  // Walls, once all are placed: each wall tile gets the piece its neighbours call for, windows go into the
  // straight runs of the outer walls, and the floor under a wall is the floor next to it.
  function finish(w) {
    const isWall = (x, y) => { const t = tile(w, x, y); return !!(t && t.wall); };
    for (let y = 0; y < w.BH; y++) {
      for (let x = 0; x < w.BW; x++) {
        const t = tile(w, x, y);
        if (!t.wall) continue;
        const N = isWall(x, y - 1); const S = isWall(x, y + 1); const E = isWall(x + 1, y); const Wt = isWall(x - 1, y);
        let p = E && S ? 'c' : E ? 'h' : S ? 'v' : Wt && N ? 'p' : Wt ? 'h' : N ? 'v' : 'p';
        if (t.door) {
          t.door.dir = p === 'v' ? 'v' : 'h';
          t.door.kind = t.wall;
          p = null;
        } else if (t.wall === 'o' && ((p === 'h' && x % 3 === 1 && y === 0) || (p === 'h' && y === w.BH - 1 && x % 4 === 2 && Math.abs(x - w.mainDoor.x) > 2) || (p === 'v' && y % 3 === 1))) {
          p = `w${p}`;
        }
        t.piece = p ? `${t.wall}_${p}` : null;
        const below = tile(w, x, y + 1);
        if (!t.g) t.g = (below && below.g) || 'f_wood';
      }
    }
    // things put on walls (pictures, lamps) go after the wall itself
    for (const t of w.tiles) if (t.piece) t.items.unshift({ n: t.piece, wallPiece: true });
  }

  // Something hung on the wall tile (x, y), if that is a plain straight piece: dir 'h' (seen from the south) or 'v'.
  function hang(w, x, y, base, extra = {}) {
    const t = tile(w, x, y);
    if (!t || !t.wall || t.door) return null;
    const isWall = (a, b) => { const u = tile(w, a, b); return !!(u && u.wall); };
    const N = isWall(x, y - 1); const S = isWall(x, y + 1); const E = isWall(x + 1, y); const Wt = isWall(x - 1, y);
    const dir = E && Wt && !S && !N ? 'h' : N && S && !E && !Wt ? 'v' : null;
    if (!dir) return null;
    if (t.wall === 'o' && ((dir === 'h' && x % 3 === 1 && y === 0) || (dir === 'v' && y % 3 === 1))) return null; // a window
    return put(w, x, y, `${base}_${dir}`, false, extra);
  }

  // A desk: two tables with a keyboard and a monitor (lit while the terminal prints), and in front of them, on the
  // south side, a chair facing north: we see the screen over the person's shoulder.
  function desk(w, s, x, y, zone) {
    put(w, x, y, 'table');
    put(w, x + 1, y, 'table_end');
    put(w, x, y, 'keyboard', false);
    put(w, x, y, 'monitor', false, { screen: s.id });
    const deco = pick(rng(hash(s.id)), [null, 'pot2', 'bag', null, 'pot2']);
    if (deco) put(w, x + 1, y, deco, false);
    put(w, x, y + 1, 'chair_N', false);
    tile(w, x, y + 1).block = 2; // a seat: only its owner walks onto it
    const seat = { x: x + 0.5, y: y + 1.5, zone };
    w.seats.set(s.id, seat);
    w.visits.push({ id: s.id, x: x + 1.5, y: y + 1.5, face: 'W', zone: zone.id });
    w.lights.push({ x: x + 0.3, y: y + 0.3, r: 2.2, screen: s.id });
    return seat;
  }

  function furnishRoom(w, r) {
    const R = rng(r.seed ^ 0x5bd1e995);
    const x0 = r.x;
    const y0 = r.y;
    const x1 = r.x + r.iw - 1;
    const y1 = r.y + r.ih - 1;
    const spot = (x, y, face, what, sit = false) => w.spots.push({ x: x + 0.5, y: y + 0.5, face, what, zone: r.id, sit });
    const wallLamp = (x) => { if (hang(w, x, y0 - 1, 'lamp', { lamp: true })) w.lights.push({ x: x + 0.5, y: y0 + 0.3, r: 4 }); };
    if (r.kind === 'kitchen') {
      put(w, x0 + 1, y0, 'stove_h');
      put(w, x0, y0, null);
      put(w, x0 + 3, y0, 'cabinet_h');
      put(w, x0 + 2, y0, null);
      put(w, x0 + 4, y0, 'table');
      put(w, x0 + 5, y0, 'table');
      put(w, x0 + 6, y0, 'table_end');
      put(w, x0 + 5, y0, 'jug', false);
      put(w, x0 + 6, y0, 'pot2', false);
      put(w, x0 + 8, y0, 'barrel');
      spot(x0 + 5, y0 + 1, 'N', 'coffee');
      spot(x0 + 2, y0 + 1, 'N', 'fridge');
      spot(x0 + 8, y0 + 1, 'N', 'water');
      const ty = y0 + 3;
      for (let tx = x0 + 2; tx + 3 <= x1 - (r.iw >= 18 ? 6 : 1); tx += 5) {
        put(w, tx, ty, 'table');
        put(w, tx + 1, ty, 'table_end');
        put(w, tx + 1, ty, pick(R, ['pot2', 'bag']), false);
        put(w, tx - 1, ty, 'wicker_E', false);
        put(w, tx + 2, ty, 'wicker_W', false);
        spot(tx - 1, ty, 'E', 'chat', true);
        spot(tx + 2, ty, 'W', 'chat', true);
      }
      if (r.iw >= 18) {
        const lx = x1 - 4;
        floor(w, lx, y0 + 1, 5, r.ih - 1, 'f_carpet');
        put(w, lx + 1, y0 + 1, 'wicker_S', false);
        put(w, lx + 3, y0 + 1, 'wicker_S', false);
        put(w, lx + 2, y0 + 2, 'table_end');
        put(w, lx + 2, y0 + 2, 'jug', false);
        spot(lx + 1, y0 + 1, 'S', 'rest', true);
        spot(lx + 3, y0 + 1, 'S', 'rest', true);
        put(w, x1, y0, 'bookcase_h');
        put(w, x1 - 1, y0, null);
      }
      put(w, x1, y1, 'palm');
      put(w, x0, y1, 'fern');
      hang(w, x0 + 9, y0 - 1, 'notice');
      wallLamp(x0 + Math.floor(r.iw / 2));
      return;
    }
    if (r.kind === 'conference') {
      const tw = r.iw >= 10 ? 6 : 3;
      const tx = x0 + Math.floor((r.iw - tw) / 2);
      const ty = y0 + 2;
      for (let i = 0; i < tw; i++) {
        put(w, tx + i, ty, i === tw - 1 ? 'table_end' : 'table');
        put(w, tx + i, ty - 1, 'chair_S', false);
        put(w, tx + i, ty + 1, 'chair_N', false);
        spot(tx + i, ty - 1, 'S', 'meeting', true);
        spot(tx + i, ty + 1, 'N', 'meeting', true);
      }
      put(w, tx + 1, ty, 'jug', false);
      put(w, tx + tw - 2, ty, 'pot2', false);
      w.lights.push({ x: tx + tw / 2, y: ty + 0.5, r: 4 });
      const bx = x0 + Math.floor(r.iw / 2);
      hang(w, bx, y0 - 1, 'board');
      put(w, x0, y0, 'pot', true);
      put(w, x1, y0, 'pot', true);
      put(w, x1, y1, 'fern2');
      hang(w, x0 - 1, y0 + 2, 'painting');
      return;
    }
    if (r.kind === 'office') {
      const x = x0 + Math.floor(r.iw / 2) - 1;
      desk(w, r.members[0], x, y0 + 1, r);
      put(w, x0 + 1, y0, 'bookcase_h');
      put(w, x0, y0, null);
      put(w, x1, y0, 'drawers');
      put(w, x1, y1, 'palm');
      put(w, x + 3, y0 + 2, 'wicker_W', false);
      spot(x + 3, y0 + 2, 'W', 'chat', true);
      hang(w, x0 - 1, y0 + 2, 'painting');
      hang(w, x1 + 1, y0 + 1, 'mirror');
      wallLamp(x + 1);
      return;
    }
    // team room
    const dx = Math.max(2, Math.floor((r.iw - r.cols * 3 + 1) / 2));
    r.members.forEach((s, i) => {
      const c = i % r.cols;
      const row = Math.floor(i / r.cols);
      desk(w, s, x0 + dx - 1 + c * 3, y0 + 1 + row * 3, r);
    });
    put(w, x0 + 1, y0, 'bookcase_h');
    put(w, x0, y0, null);
    put(w, x1, y0, 'barrel');
    spot(x1, y0 + 1, 'N', 'water');
    put(w, x0, y1, pick(R, ['fern', 'palm', 'fern2']));
    put(w, x1, y1, pick(R, ['pot', 'drawers', 'pot2']));
    hang(w, x0 + 3 + Math.floor(R() * Math.max(1, r.iw - 6)), y0 - 1, pick(R, ['painting', 'banner', 'banner2', 'notice']));
    const n = Math.max(1, Math.round(r.iw / 6));
    for (let i = 0; i < n; i++) wallLamp(x0 + Math.floor((i + 0.5) * (r.iw / n)));
  }

  function furnishOpen(w) {
    const R = rng(4242);
    const y0 = w.openY;
    const x0 = 1;
    const room = w.inner - w.recW;
    const spot = (x, y, face, what, zone, sit = false) => w.spots.push({ x: x + 0.5, y: y + 0.5, face, what, zone, sit });
    const dx = Math.max(2, Math.floor((room - w.bcols * 3 + 1) / 2));
    w.loose.forEach((s, i) => {
      const c = i % w.bcols;
      const row = Math.floor(i / w.bcols);
      desk(w, s, x0 + dx - 1 + c * 3, y0 + 2 + row * 3, { id: 'open' });
    });
    put(w, x0, y0, 'barrel');
    spot(x0 + 1, y0, 'W', 'water', 'open');
    for (let x = x0 + 3, k = 0; x < x0 + room - 2; x += 4, k++) put(w, x, y0, ['drawers', 'pot', 'drawers2', 'fern'][k % 4]);
    put(w, x0, y0 + w.openH - 1, 'palm');
    put(w, x0 + room - 1, y0 + w.openH - 1, 'fern2');
    for (let x = x0 + 4; x < x0 + room - 2; x += 7) {
      const t = tile(w, x, w.BH - 1);
      if (t && t.wall && !t.door) w.lights.push({ x: x + 0.5, y: y0 + w.openH - 1, r: 3 });
    }
    // the reception: a counter with the receptionist (not a session), a fountain, a waiting corner
    const rx = w.BW - 1 - w.recW;
    const ry = y0;
    const cx = rx + Math.floor(w.recW / 2) - 2;
    put(w, cx, ry + 3, 'table');
    put(w, cx + 1, ry + 3, 'table');
    put(w, cx + 2, ry + 3, 'table');
    put(w, cx + 3, ry + 3, 'table_end');
    put(w, cx + 2, ry + 3, 'keyboard', false);
    put(w, cx + 2, ry + 3, 'monitor_on', false);
    put(w, cx, ry + 3, 'pot', false);
    put(w, cx + 2, ry + 2, 'chair_S', false);
    w.npc = { x: cx + 2.5, y: ry + 2.5, look: { o: 'o44', c: [[150, 60, 30], [180, 50, 50], [40, 40, 50], [30, 20, 20]] } };
    tile(w, cx + 2, ry + 2).block = 1;
    w.lights.push({ x: cx + 2, y: ry + 3, r: 4 });
    spot(cx + 1, ry + 4, 'N', 'chat', 'reception');
    put(w, rx + 2, ry + 1, 'fountain');
    put(w, rx + 1, ry + 1, null);
    put(w, rx + 1, ry, null);
    put(w, rx + 2, ry, null);
    put(w, w.BW - 2, ry, 'palm');
    put(w, w.BW - 2, ry + w.openH - 1, 'palm');
    put(w, rx, ry + w.openH - 1, 'fern');
    const wy = ry + 6;
    put(w, rx + 1, wy, 'wicker_E', false);
    put(w, rx + 1, wy + 1, 'wicker_E', false);
    put(w, rx + 2, wy + 1, 'table_end');
    put(w, rx + 2, wy + 1, 'jug', false);
    spot(rx + 1, wy, 'E', 'rest', 'reception', true);
    spot(rx + 1, wy + 1, 'E', 'rest', 'reception', true);
    put(w, w.BW - 2, wy, 'wicker_W', false);
    put(w, w.BW - 2, wy + 1, 'wicker_W', false);
    spot(w.BW - 2, wy, 'W', 'rest', 'reception', true);
    w.logo = { x: rx + w.recW / 2 + 0.5, y: ry - 0.6 };
    hang(w, cx - 2, ry - 1, 'lamp', { lamp: true });
    hang(w, cx + 5, ry - 1, 'lamp', { lamp: true });
  }

  // Lawn around the building, a paved path to the main door, trees, lamp posts.
  function outside(w) {
    const R = rng(99);
    for (let Y = 0; Y < w.H; Y++) for (let X = 0; X < w.W; X++) { const t = w.tiles[Y * w.W + X]; if (!t.g && !t.wall) t.g = 'f_grass'; }
    const px = w.mainDoor.x;
    for (let y = w.BH; y < w.BH + M; y++) { const a = tile(w, px, y); const b = tile(w, px + 1, y); if (a) a.g = 'f_cobble'; if (b) b.g = 'f_cobble'; }
    const lp = (x, y) => { put(w, x, y, 'lamppost'); w.lights.push({ x: x - 0.2, y: y - 0.8, r: 3.5, post: true }); };
    lp(px - 1, w.BH + 1);
    lp(px + 2, w.BH + 1);
    const trees = [[-2, -1], [w.BW + 1, -1], [-2, Math.floor(w.BH / 2)], [w.BW + 1, Math.floor(w.BH / 2)], [-2, w.BH + 1], [w.BW + 1, w.BH + 1]];
    for (const [x, y] of trees) put(w, x, y, pick(R, ['tree', 'bush']));
    for (let x = 2; x < w.BW - 2; x += 7) if (Math.abs(x - px) > 3) put(w, x, w.BH + 1, pick(R, ['bush', 'fern']));
  }

  // ================================================================ walking: A* on the tiles
  function grid(w) {
    const blocked = new Uint8Array(w.W * w.H);
    for (let i = 0; i < w.tiles.length; i++) blocked[i] = w.tiles[i].block;
    return { GW: w.W, GD: w.H, blocked };
  }
  // positions are in building tiles (centre of a tile at +0.5); the grid is in map tiles
  const cellOf = (g, x, y) => [clamp(Math.floor(x) + M, 0, g.GW - 1), clamp(Math.floor(y) + M, 0, g.GD - 1)];
  function free(g, i, j) { return i >= 0 && j >= 0 && i < g.GW && j < g.GD && !g.blocked[j * g.GW + i]; }
  function findPath(from, to) {
    const g = world.grid;
    const [si, sj] = cellOf(g, from.x, from.y);
    const [gi, gj] = cellOf(g, to.x, to.y);
    const ok = (i, j) => free(g, i, j) || (i === gi && j === gj) || (i === si && j === sj);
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
        if (!ok(ni, nj)) continue;
        if (di && dj && (!free(g, i + di, j) || !free(g, i, j + dj))) continue;
        const nk = nj * g.GW + ni;
        const c = cost[k] + (di && dj ? 1.45 : 1);
        if (c < cost[nk]) { cost[nk] = c; prev[nk] = k; push(nk, c + h(nk)); }
      }
    }
    if (!found) return [];
    const cells = [];
    for (let k = goal; k !== start && k !== -1; k = prev[k]) cells.push({ x: (k % g.GW) - M + 0.5, y: Math.floor(k / g.GW) - M + 0.5 });
    cells.reverse();
    if (cells.length) cells[cells.length - 1] = { x: to.x, y: to.y };
    return cells;
  }

  // ================================================================ people
  function personFor(s) {
    let p = people.get(s.id);
    const seat = world.seats.get(s.id);
    if (!p) {
      p = { id: s.id, look: lookOf(s.id), x: seat.x, y: seat.y, mode: 'sit', path: [], dir: 0, nextTrip: Date.now() + 15000 + Math.random() * 60000, wait: 0, phase: Math.random() * 10, walked: 0 };
      people.set(s.id, p);
    }
    p.s = s;
    if (p.seat !== seat) { p.seat = seat; p.x = seat.x; p.y = seat.y; p.mode = 'sit'; p.path = []; p.dir = 0; }
    return p;
  }
  function occupied(spot, me) {
    for (const p of people.values()) if (p !== me && p.goal === spot && (p.mode === 'trip' || p.mode === 'stay')) return true;
    return false;
  }
  function think(p, now) {
    const st = statusOf(p.s, now);
    p.status = st;
    if (st === 'gone') { p.mode = 'gone'; p.path = []; p.x = p.seat.x; p.y = p.seat.y; p.dir = 0; return; }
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
      if (spot && !occupied(spot, p)) {
        const path = findPath(p, spot);
        if (path.length) { p.path = path; p.mode = 'trip'; p.goal = spot; }
      }
      p.nextTrip = now + 40000 + Math.random() * 110000;
    }
    if (p.mode === 'stay' && now > p.wait) goBack(p);
  }
  function goBack(p) {
    p.path = findPath(p, p.seat);
    p.mode = 'return';
    if (!p.path.length) { p.x = p.seat.x; p.y = p.seat.y; p.mode = 'sit'; p.dir = 0; }
  }
  const DIRS = { N: 0, E: 1, S: 2, W: 3 };
  function walk(p, dt) {
    if (!p.path.length) return;
    let left = SPEED * dt;
    while (left > 0 && p.path.length) {
      const t = p.path[0];
      const dx = t.x - p.x;
      const dy = t.y - p.y;
      const d = Math.hypot(dx, dy);
      if (d > 1e-6) p.dir = Math.abs(dx) > Math.abs(dy) + 0.01 ? (dx > 0 ? 1 : 3) : (dy > 0 ? 2 : 0);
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
      } else if (p.mode === 'return') { p.mode = 'sit'; p.x = p.seat.x; p.y = p.seat.y; p.dir = 0; }
    }
  }
  const sitting = (p) => p.mode === 'sit' || p.mode === 'gone' || (p.mode === 'stay' && p.goal && p.goal.sit);
  // How much the things on a person's tile lift them (a chair lifts them by 8 pixels).
  function liftAt(x, y) {
    const t = tile(world, Math.floor(x), Math.floor(y));
    if (!t) return 0;
    let e = 0;
    for (const it of t.items) if (it.n && !it.wallPiece) e += (art.map[it.n] && art.map[it.n].e) || 0;
    return e;
  }
  // The bottom right corner of a person's 64x64 image, in world pixels (map tiles).
  function corner(p) {
    const lift = liftAt(p.x, p.y);
    const off = sitting(p) ? 0 : 8; // seated, a person sinks into the chair
    return { X: (p.x + M + 0.5) * T - off - lift, Y: (p.y + M + 0.5) * T - off - lift };
  }
  // A point over a person's head (dy moves it down), in world pixels.
  function headPx(p, dy = 0) {
    const c = corner(p);
    return { X: c.X - 22, Y: c.Y - 50 + dy };
  }
  function drawPerson(g, p, t) {
    if (p.mode === 'gone') return;
    const s = strip(p.look);
    let step = 0;
    if (p.path.length) step = 1 + (Math.floor(p.walked * 2) % 2);
    const c = corner(p);
    let x = Math.round(c.X - 64);
    let y = Math.round(c.Y - 64);
    if (p.mode === 'sit' && p.status === 'working' && Math.floor(t / 160 + p.phase) % 2) y += 1;
    if (p.mode === 'sit' && p.status === 'asleep') { x += 2; y += 3; }
    g.drawImage(s.can, (p.dir * 3 + step) * 64, 0, 64, 64, x, y, 64, 64);
  }

  // ================================================================ drawing the map
  // Floors never change: they are drawn once. Walls and things are drawn tile by tile, row by row, each tile's
  // people right after its things, so whatever stands further down or right covers what is behind it.
  function background() {
    if (floorCache && floorCache.world === world) return floorCache.can;
    const w = world;
    const can = document.createElement('canvas');
    can.width = w.W * T;
    can.height = w.H * T;
    const g = can.getContext('2d');
    g.imageSmoothingEnabled = false;
    for (let Y = 0; Y < w.H; Y++) for (let X = 0; X < w.W; X++) {
      const t = w.tiles[Y * w.W + X];
      if (t.g) piece(g, t.g, X, Y, 0, variant(t.g, X, Y, 0));
    }
    floorCache = { world: w, can };
    return can;
  }
  function doorPiece(d) {
    const near = [...people.values()].some((p) => p.mode !== 'gone' && Math.abs(p.x - (d.x + 0.5)) < 1.3 && Math.abs(p.y - (d.y + 0.5)) < 1.3);
    return `${d.kind}_d${d.dir}${near ? 'o' : ''}`;
  }
  function drawMap(g, t, view) {
    const w = world;
    const byTile = new Map();
    for (const p of people.values()) {
      if (p.mode === 'gone') continue;
      const k = (Math.floor(p.y) + M) * w.W + Math.floor(p.x) + M;
      if (!byTile.has(k)) byTile.set(k, []);
      byTile.get(k).push(p);
    }
    const [x0, y0, x1, y1] = view;
    for (let Y = Math.max(0, y0); Y < Math.min(w.H, y1 + 3); Y++) {
      for (let X = Math.max(0, x0); X < Math.min(w.W, x1 + 3); X++) {
        const k = Y * w.W + X;
        const tl = w.tiles[k];
        let lift = 0;
        for (const it of tl.items) {
          if (!it.n) continue;
          let name = it.n;
          if (it.screen) { const p = people.get(it.screen); name = p && p.status === 'working' ? 'monitor_on' : 'monitor'; }
          if (it.lamp && sky !== 'day' && skyNow().dark > 0.05) name = name.replace(/_(h|v)$/, '_$1_lit');
          piece(g, name, X, Y, lift, variant(name, X, Y, t));
          if (!it.wallPiece) lift += (art.map[name] && art.map[name].e) || 0;
        }
        if (tl.door) piece(g, doorPiece(tl.door), X, Y);
        if (w.npc && X === Math.floor(w.npc.x) + M && Y === Math.floor(w.npc.y) + M) {
          drawPerson(g, { look: w.npc.look, x: w.npc.x, y: w.npc.y, dir: 2, path: [], mode: 'stay', status: 'idle', phase: 0, walked: 0 }, t);
        }
        const ps = byTile.get(k);
        if (ps) {
          for (const p of ps) {
            for (const q of [selected, hover]) {
              if (q && q.id === p.id) {
                const c = corner(p);
                g.strokeStyle = q === selected ? '#ffd84a' : 'rgba(255,255,255,0.8)';
                g.lineWidth = 1.5;
                g.strokeRect(c.X - 38, c.Y - 30, 30, 30);
              }
            }
            drawPerson(g, p, t);
          }
        }
      }
    }
  }

  // ================================================================ light
  function skyNow() {
    const h = sky === 'day' ? 13 : sky === 'night' ? 23 : new Date().getHours() + new Date().getMinutes() / 60;
    const keys = [[0, 0.62], [5, 0.58], [6.5, 0.3], [8, 0], [17, 0], [18.5, 0.2], [19.5, 0.45], [21, 0.62], [24, 0.62]];
    let i = 0;
    while (i < keys.length - 2 && h >= keys[i + 1][0]) i++;
    const f = clamp((h - keys[i][0]) / (keys[i + 1][0] - keys[i][0] || 1), 0, 1);
    return { dark: keys[i][1] + (keys[i + 1][1] - keys[i][1]) * f };
  }
  // Night: the whole map darkened, with round pools of light cut out around lamps, lit candles and the people.
  function darkness(g, s, ox, oy, dark, t) {
    if (!darkCan) darkCan = document.createElement('canvas');
    if (darkCan.width !== cv.width || darkCan.height !== cv.height) { darkCan.width = cv.width; darkCan.height = cv.height; }
    const d = darkCan.getContext('2d');
    d.setTransform(1, 0, 0, 1, 0, 0);
    d.globalCompositeOperation = 'source-over';
    d.clearRect(0, 0, darkCan.width, darkCan.height);
    d.fillStyle = `rgba(8,6,22,${dark})`;
    d.fillRect(0, 0, darkCan.width, darkCan.height);
    d.globalCompositeOperation = 'destination-out';
    const flick = 1 + Math.sin(t / 130) * 0.03;
    const hole = (x, y, r, a) => {
      const X = (x + M) * T * s + ox;
      const Y = (y + M) * T * s + oy;
      const R = r * T * s * flick;
      const gr = d.createRadialGradient(X, Y, 0, X, Y, R);
      gr.addColorStop(0, `rgba(0,0,0,${a})`);
      gr.addColorStop(0.6, `rgba(0,0,0,${a * 0.6})`);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      d.fillStyle = gr;
      d.fillRect(X - R, Y - R, R * 2, R * 2);
    };
    for (const l of world.lights) {
      if (l.screen) { const p = people.get(l.screen); if (!p || p.status !== 'working') continue; hole(l.x, l.y, l.r, 0.7); continue; }
      hole(l.x, l.y, l.r, 0.95);
    }
    for (const p of people.values()) if (p.mode !== 'gone') hole(p.x, p.y, 1.6, 0.55);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(darkCan, 0, 0);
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
    // the building, with a little lawn
    const W = (world.BW + 2) * T;
    const H = (world.BH + 2) * T;
    cam.x = (M + world.BW / 2) * T;
    cam.y = (M + world.BH / 2) * T;
    const w = root.clientWidth;
    const h = root.clientHeight - 70;
    let best = 0;
    for (let i = 0; i < LEVELS.length; i++) if (W * LEVELS[i] <= w && H * LEVELS[i] <= h) best = i;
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
    ctx.fillStyle = '#10140e';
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
    const view = [Math.floor(-ox / s / T) - 1, Math.floor(-oy / s / T) - 1, Math.ceil((cv.width - ox) / s / T) + 1, Math.ceil((cv.height - oy) / s / T) + 1];
    drawMap(ctx, t, view);
    const sk = skyNow();
    if (sk.dark > 0.02) darkness(ctx, s, ox, oy, sk.dark, t);
    overlay(t, s / dpr, ox / dpr, oy / dpr);
    placeBalloon();
  }

  // Plaques, the logo, code from busy desks, chatter, Zs, names (Tibia style): on the top canvas.
  function overlay(t, s, ox, oy) {
    const dpr = window.devicePixelRatio || 1;
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, ov.width, ov.height);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W2C = (X, Y) => ({ x: X * s + ox, y: Y * s + oy });
    const B2C = (x, y) => W2C((x + M) * T, (y + M) * T);
    const vw = root.clientWidth;
    const vh = root.clientHeight;
    const onScreen = (q) => q.x > -200 && q.y > -100 && q.x < vw + 200 && q.y < vh + 100;
    if (world.logo) {
      const q = B2C(world.logo.x, world.logo.y);
      const fs = Math.max(7, 13 * s);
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
      const q = B2C(sg.x, sg.y);
      if (!onScreen(q)) continue;
      const working = r.members.filter((m) => people.get(m.id)?.status === 'working').length;
      const title = r.name;
      const sub = r.kind === 'kitchen' ? 'food · drinks' : r.kind === 'conference' ? 'meetings' : `${r.members.length} ${r.members.length === 1 ? 'person' : 'people'}${working ? ` · ${working} working` : ''}`;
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
        y = hit.y + hit.h + 3;
      }
      placed.push({ x, y, w: bw, h: bh });
      octx.fillStyle = 'rgba(46,32,22,0.92)';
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
      if (s >= 1 && p.status === 'working' && p.mode === 'sit' && Math.random() < 0.2) {
        const c = corner(p);
        particles.push({ X: c.X - 18 + (Math.random() - 0.5) * 16, Y: c.Y - 14, born: t, g: pick(Math.random, ['{', '}', '<', '>', '/', ';', '=', '(', ')', '0', '1', '$', '#', '*', '[', ']', '=>', '&&', 'fn', '::']), c: Math.random() < 0.7 ? '#7dffae' : '#9fd0ff' });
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
    const showNames = s >= 0.75;
    for (const p of people.values()) {
      const hp = headPx(p);
      const head = W2C(hp.X, hp.Y);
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
          octx.strokeText('z', head.x + 10 + ph * 12 + k * 2, head.y + 16 - ph * 20);
          octx.fillText('z', head.x + 10 + ph * 12 + k * 2, head.y + 16 - ph * 20);
        }
        octx.globalAlpha = 1;
      }
      if (p.mode === 'stay' && s >= 0.75) {
        const what = p.goal.what;
        const icon = what === 'coffee' ? '☕' : what === 'fridge' ? '◍' : what === 'water' ? '💧' : '…';
        const bx = head.x + 18;
        const by = head.y - 2 - Math.sin(t / 300 + p.phase) * 1.5;
        octx.fillStyle = 'rgba(255,255,255,0.95)';
        roundRect(octx, bx - 11, by - 8, 22, 15, 6);
        octx.fill();
        octx.beginPath(); octx.moveTo(bx - 6, by + 7); octx.lineTo(bx - 9, by + 11); octx.lineTo(bx - 2, by + 7); octx.fill();
        octx.fillStyle = '#2a2f3a';
        octx.font = '700 10px system-ui, sans-serif';
        octx.textBaseline = 'middle';
        if (icon === '…') { for (let k = 0; k < 3; k++) { const lit = Math.floor(t / 250 + p.phase) % 4 > k; octx.globalAlpha = lit ? 1 : 0.3; octx.fillRect(bx - 6 + k * 5, by - 1, 2.5, 2.5); } octx.globalAlpha = 1; } else octx.fillText(icon, bx, by);
        octx.textBaseline = 'alphabetic';
      }
      if (!(showNames || focus) || (p.mode === 'gone' && !focus)) continue;
      const name = p.s.name.length > 22 ? `${p.s.name.slice(0, 21)}…` : p.s.name;
      const col = { working: '#3fe060', idle: '#e8e8e8', asleep: '#a9b3c4', gone: '#f0807a' }[p.status] || '#e8e8e8';
      octx.font = `700 ${focus ? 12 : 11}px Verdana, Tahoma, sans-serif`;
      octx.lineWidth = 3;
      octx.strokeStyle = 'rgba(0,0,0,0.95)';
      const y = head.y - 9;
      octx.strokeText(name, head.x, y);
      octx.fillStyle = col;
      octx.fillText(name, head.x, y);
      const fill = { working: 1, idle: 0.65, asleep: 0.25, gone: 0.05 }[p.status] ?? 0.5;
      octx.fillStyle = 'rgba(0,0,0,0.95)';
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
      const c = corner(p);
      const a = toCss(c.X - 42, c.Y - 56);
      const b = toCss(c.X - 4, c.Y - 2);
      if (cx >= a.x && cx <= b.x && cy >= a.y && cy <= b.y) {
        if (!best || p.y + p.x > best.y + best.x) best = p;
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
    cam.x = (M + r.x + r.iw / 2) * T;
    cam.y = (M + r.y + r.ih / 2) * T;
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
    const A = headPx(p, 10);
    const c = toCss(A.X, A.Y);
    const w = balloon.offsetWidth;
    const h = balloon.offsetHeight;
    const vw = root.clientWidth;
    let x = c.x - w / 2;
    x = Math.max(8, Math.min(vw - w - 8, x));
    let y = c.y - h - 14;
    let below = false;
    if (y < 52) {
      // no room above: below, if it fits there, or else the view moves down so that it fits above
      if (c.y + 64 * Z() + h <= root.clientHeight - 8) { y = c.y + 64 * Z(); below = true; } else { cam.y -= (52 - y) / Z(); userMoved = true; y = 52; }
    }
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
      const a = headPx(p, 26);
      return { ...toCss(a.X, a.Y), status: p.status, mode: p.mode };
    },
    zoom(i) { zoomTo(i, root.clientWidth / 2, root.clientHeight / 2); },
    // For tests: the floor plan and the people.
    debug: () => ({ world, people, findPath, cellOf, free, cam, layout, show: (list, folders) => { frozen = true; const f = state.folders; state.folders = folders; world = layout(list); state.folders = f; floorCache = null; people.clear(); for (const x of list) personFor(x); fit(); }, setSky: (v) => { sky = v; }, look: (x, y, i) => { cam.x = x * T; cam.y = y * T; level = i; userMoved = true; }, art }),
    center(id) {
      const p = people.get(id);
      if (!p) return;
      const a = headPx(p, 20);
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
