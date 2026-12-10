'use strict';
// Office view: the sessions as people in an isometric pixel-art office, drawn here (no image files).
//  - A floor plan made for the sessions of the moment: a band of glass-walled rooms along the windows at the back
//    (one per sidebar folder, plus a conference room and a kitchen), an open floor of cubicle pods for the sessions
//    outside folders, a reception with the main door at the front. Rooms differ in how their desks are arranged
//    (face-to-face pods, rows, a private office for one), their floor, walls, blinds and door; all of it follows
//    the sidebar as sessions and folders change.
//  - People are pixel-art sprites (outlined and shaded, seen from the front or the back, walking in four
//    directions). Someone whose terminal prints types at the keyboard; idle people walk (around the furniture,
//    through the doors) to the cooler, the coffee machine, the printer, a meeting or a colleague's desk and come
//    back; after a long quiet they doze off on the desk; an ended session leaves an empty chair.
//  - Light follows the clock: sun through the blinds with dust in it by day, lamps and screens by night.
//  - Drag to look around, wheel or pinch to zoom; click someone for a speech balloon with their live screen and a
//    line to type into it; double-click, or "Open", goes to that session.
// Reads the page's own state (state.groups, state.tabs, state.folders from app.js) and asks the server for a
// terminal's screen as text ({t:'screen'}) only while a balloon is open.
(() => {
  // ================================================================ geometry
  const TW = 32;
  const TH = 16;
  const HW = TW / 2;
  const HH = TH / 2;
  const LEVELS = [[0.5, 0.7], [0.5, 1], [1, 1], [1.5, 1], [2, 1], [3, 1], [2, 2], [3, 2], [4, 2]]; // [screen px per art px, zoom]
  const WALL_H = 40;      // outer walls at the back
  const GLASS_H = 28;     // partitions
  const DESK_H = 14;
  const SEAT_Z = 9;
  const WORK_MS = 5000;
  const SLEEP_MS = 20 * 60 * 1000;
  const SPEED = 2.1;      // tiles per second

  // ================================================================ palette
  const SKIN = ['#f7d5b5', '#ecb98f', '#d79b6c', '#b47548', '#8a5532', '#603a22'];
  const HAIR = ['#2b1d14', '#4f3120', '#7c4a22', '#c08c48', '#e6d29c', '#161616', '#a23a1c', '#8c8c8c', '#3a3a4a', '#6b2f4a'];
  const SHIRT = ['#f4f3ee', '#cfe1f4', '#93bbe4', '#f3c9d4', '#e2d3a6', '#b6cdb0', '#8ea2b8', '#efe2c4', '#cbb5dc', '#4f6f96', '#d9685a', '#5e8f6e'];
  const TIES = ['#8a1c2b', '#1f3a6b', '#2d5a3a', '#5a2d6b', '#2f2f3d', '#b0862a', '#b8432f'];
  const PANTS = ['#2e2f3a', '#3b3428', '#4a4d55', '#24303f', '#4a3f35', '#5a4a6a'];
  const SKIRTS = ['#2e2f3a', '#6b2f3a', '#2d4a6b', '#4a4d55', '#7a5a3a'];
  const WALLS = ['#e9dfc6', '#dfe6d6', '#dde3ea', '#efe3cf', '#e6dccf'];
  const CARPETS = ['#7f93a8', '#8a8f7a', '#9a8a7a', '#7a8a96', '#8f8399', '#6f8a86'];
  const FABRIC = ['#8fa3b8', '#9c8f7c', '#8b9e8f', '#a08a9a'];
  const OUT = '#20160f';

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
  const tones = new Map();
  function tone(hex, f) {
    const k = hex + f;
    let v = tones.get(k);
    if (v) return v;
    const n = parseInt(hex.slice(1), 16);
    const t = f < 0 ? 0 : 255;
    const p = Math.abs(f);
    const ch = (c) => Math.round((t - c) * p + c);
    v = `#${((1 << 24) | (ch(n >> 16) << 16) | (ch((n >> 8) & 255) << 8) | ch(n & 255)).toString(16).slice(1)}`;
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

  // ================================================================ state
  let root = null;
  let cv = null;
  let ctx = null;
  let ov = null;
  let octx = null;
  let open = false;
  let raf = 0;
  let level = 2;
  const cam = { x: 0, y: 0 };
  let world = null;
  let sig = '';
  let sigAt = 0;
  const people = new Map();
  let particles = [];
  let motes = [];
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

  // ================================================================ drawing primitives (art pixels at zoom 1)
  function poly(pts, col) {
    ctx.beginPath();
    ctx.moveTo(pts[0].X, pts[0].Y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].X, pts[i].Y);
    ctx.closePath();
    ctx.fillStyle = col;
    ctx.fill();
  }
  const quad = (a, b, c, d, col) => poly([a, b, c, d], col);
  function line(a, b, col, w = 1) {
    ctx.beginPath();
    ctx.moveTo(a.X, a.Y);
    ctx.lineTo(b.X, b.Y);
    ctx.strokeStyle = col;
    ctx.lineWidth = w / Z();
    ctx.stroke();
  }
  function dot(p, w, h, col) {
    ctx.fillStyle = col;
    ctx.fillRect(Math.round(p.X), Math.round(p.Y), w, h);
  }
  // A prism over [x, x+w] x [y, y+d] from z to z+h: top, south face, east face, with a lit back edge on top.
  function box(x, y, z, w, d, h, col, edge = true) {
    const top = z + h;
    const a = iso(x, y, top);
    const b = iso(x + w, y, top);
    const c = iso(x + w, y + d, top);
    const e = iso(x, y + d, top);
    const c0 = iso(x + w, y + d, z);
    const e0 = iso(x, y + d, z);
    const b0 = iso(x + w, y, z);
    poly([e, c, c0, e0], tone(col, -0.12));
    poly([b, c, c0, b0], tone(col, -0.3));
    poly([a, b, c, e], col);
    if (edge && w > 0.05 && d > 0.05) {
      line(e, a, tone(col, 0.28));
      line(a, b, tone(col, 0.28));
      line(e, c, tone(col, 0.1));
    }
  }
  // A flat rectangle on a wall face: along x on the plane y=const (face 'x') or along y on x=const (face 'y').
  function onWall(face, c, u0, u1, z0, z1, col) {
    const p = face === 'x' ? (u, z) => iso(u, c, z) : (u, z) => iso(c, u, z);
    quad(p(u0, z1), p(u1, z1), p(u1, z0), p(u0, z0), col);
    return p;
  }

  // ================================================================ people sprites
  // 16 x 28 art pixels (2 more on top for a bun), outlined; letters are colour roles.
  const FRONT = [
    '................', '.....oooooo.....', '....osssssso....', '...osssssssSo...', '...osssssssSo...',
    '...osesssesSo...', '...osesssesSo...', '...ossssssSSo...', '...osssmmsSSo...', '....ossssSSo....',
    '.....oSSSSo.....', '...oonnttnnoo...', '..oLLcnttnccCo..', '.oLLccctccccCCo.', '.oLLccctccccCCo.',
    '.oLoccctcccoCCo.', '.oLoccctcccoCCo.', '.osoccccccccoSo.', '.oooCCCCCCCCooo.', '...opppppPPPo...',
    '...opppopPPPo...', '...oppo.oPPo....', '...oppo.oPPo....', '...oppo.oPPo....', '...oppo.oPPo....',
    '...obbo.obbo....', '..obbbo.obbbo...', '..ooooo.ooooo...',
  ];
  const BACK = [
    '................', '.....oooooo.....', '....ohhhhhho....', '...ohkkhhhhHo...', '...ohkhhhhhHo...',
    '...ohhhhhhhHo...', '...ohhhhhhhHo...', '...ohhhhhhHHo...', '...oHhhhhhHHo...', '....oSssssSo....',
    '.....oSSSSo.....', '...oocccccCoo...', '..oLLcccccccCo..', '.oLLccccccccCCo.', '.oLLccccccccCCo.',
    '.oLoccccccccoCo.', '.oLoccccccccoCo.', '.osoccccccccoSo.', '.oooCCCCCCCCooo.',
  ].concat(FRONT.slice(19));
  const LEGS_A = ['...opppppPPPo...', '...opppopPPPo...', '...oppo.oPPo....', '...oppo.oPPo....', '...oppo.oPPo....',
    '...oppo.obbo....', '...obbo.obbbo...', '..obbbo.ooooo...', '..ooooo.........'];
  const LEGS_B = ['...opppppPPPo...', '...opppopPPPo...', '...oppo.oPPo....', '...oppo.oPPo....', '...oppo.oPPo....',
    '...obbo.oPPo....', '..obbbo.obbo....', '..ooooo.obbbo...', '........ooooo...'];
  const SKIRT = ['.oooppppppppooo.', '..oppppppppPPo..', '..opppppppPPPo..', '.opppppppPPPPPo.', '.oooooooooooooo.',
    '....oso..oSo....', '....oso..oSo....', '...obbo.obbo....', '..obbbo.obbbo...', '..ooooo.ooooo...'];
  const TYPE_FRONT = ['.oLoccctcccoCCo.', '..oLoccccccoCo..', '...oLoccccoCo...', '....oooooooo....'];
  const TYPE_BACK = ['.oLoccccccccoCo.', '.oooccccccccooo.', '...occcccccco...', '...oCCCCCCCCo...'];
  const ARMS_FOLDED = ['.oLLLLLLCCCCCCo.', '.oLLLLLLCCCCCCo.', '.oooooooooooooo.'];
  const HAIR_FRONT = {
    short: [0, ['....oooooooo....', '...ohhhhhhhHo...', '..ohkkhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohho....ohHo..', '..oho......oHo..', '..oo.......oo...']],
    side: [0, ['....oooooooo....', '...ohhhhhhkho...', '..ohhhhhhhkkHo..', '..ohhhhhhhhhHo..', '..ohhhhho..ohHo.', '..oho......oHo..', '..oo.......oo...']],
    long: [0, ['....oooooooo....', '...ohhhhhhhHo...', '..ohkkhhhhhhHo..', '..ohhhhhhhhhHo..', '..ohho....ohHo..', '..oho......oHHo.',
      '..oho......oHHo.', '..oho......oHHo.', '..ohho....oHHHo.', '..ohhhho.oHHHHo.', '...ohhhooHHHo...', '....ooo..ooo....']],
    bun: [-2, ['......oooo......', '.....ohhkHo.....', '....oooooooo....', '...ohhhhhhhHo...', '..ohkkhhhhhhHo..', '..ohhhhhhhhhHo..',
      '..ohho....ohHo..', '..oho......oHo..', '..oo.......oo...']],
    curly: [-1, ['....oo.oo.oo....', '...ohhohhohho...', '..ohkhhhhhhhHo..', '.ohhkhhhhhhhhHo.', '.ohhhhhhhhhhhHo.', '.ohhho....ohhHo.',
      '.ohho......ohHo.', '..oo.......oho..']],
    bald: [4, ['..oh.......Ho...', '..oh.......Ho...', '..o........o....']],
    buzz: [1, ['....oHHHHHHo....', '...oHkHHHHHHo...', '...oH......Ho...']],
  };

  function lookOf(id) {
    const R = rng(hash(id) ^ 0x9e3779b9);
    const skirt = R() < 0.3;
    return {
      id, skin: pick(R, SKIN), hair: pick(R, HAIR), shirt: pick(R, SHIRT), pants: skirt ? pick(R, SKIRTS) : pick(R, PANTS),
      tie: !skirt && R() < 0.45 ? pick(R, TIES) : null, skirt,
      style: skirt ? pick(R, ['long', 'bun', 'curly', 'side', 'long']) : pick(R, ['short', 'short', 'side', 'bald', 'buzz', 'curly', 'long']),
      glasses: R() < 0.28, beard: !skirt && R() < 0.22, shoes: pick(R, ['#2a201a', '#3a2a1e', '#1e1e24', '#5a3a26']),
    };
  }

  function palette(L) {
    return {
      o: OUT, e: OUT, g: '#2b2b33', w: '#ffffff',
      s: L.skin, S: tone(L.skin, -0.18), m: tone(L.skin, -0.32),
      c: L.shirt, C: tone(L.shirt, -0.22), L: tone(L.shirt, 0.25), n: tone(L.shirt, 0.4), t: L.tie || L.shirt,
      p: L.pants, P: tone(L.pants, -0.25), b: L.shoes,
      h: L.hair, H: tone(L.hair, -0.3), k: tone(L.hair, 0.28),
    };
  }

  // Rows of the head for the back view, with the hair style's shape.
  function backHead(L) {
    const rows = BACK.slice(0, 11).map((r) => r.split(''));
    if (L.style === 'bald') {
      for (let y = 2; y <= 8; y++) rows[y] = rows[y].map((c) => (c === 'h' || c === 'k' ? 's' : c === 'H' ? 'S' : c));
      rows[7] = '...ohhhhhhHHo...'.split('');
      rows[8] = '...oHhhhhhHHo...'.split('');
    }
    if (L.style === 'long') {
      rows[9] = '...ohhhhhhHHo...'.split('');
      rows[10] = '...ohhhhhHHHo...'.split('');
    }
    return rows;
  }

  const sprites = new Map();
  // pose: 'stand' | 'walk1' | 'walk3' | 'sit' | 'type' | 'sleep'; view: 'front' | 'back'.
  function sprite(L, pose, view, flip) {
    const key = `${L.id}|${pose}|${view}|${flip ? 1 : 0}`;
    let c = sprites.get(key);
    if (c) return c;
    let g = (view === 'front' ? FRONT : BACK).map((r) => r.split(''));
    if (view === 'back') {
      const head = backHead(L);
      for (let y = 0; y < head.length; y++) g[y] = head[y];
    }
    const put = (row, lines) => { lines.forEach((l, i) => { if (row + i >= 0 && row + i < g.length) g[row + i] = l.split(''); }); };
    const over = (row, lines) => lines.forEach((l, i) => {
      const y = row + i;
      if (y < 0) return;
      for (let x = 0; x < 16; x++) if (l[x] !== '.') g[y][x] = l[x];
    });
    if (L.skirt) put(18, SKIRT);
    if (pose === 'walk1') put(19, L.skirt ? SKIRT.slice(1) : LEGS_A);
    if (pose === 'walk3') put(19, L.skirt ? SKIRT.slice(1) : LEGS_B);
    if (pose === 'type') put(15, view === 'front' ? TYPE_FRONT : TYPE_BACK);
    let extra = [];
    if (view === 'front' && pose !== 'sleep') {
      const [row, lines] = HAIR_FRONT[L.style] || HAIR_FRONT.short;
      if (row < 0) extra = lines.slice(0, -row);
      over(Math.max(0, row), row < 0 ? lines.slice(-row) : lines);
      if (L.glasses) for (let x = 4; x <= 10; x++) g[5][x] = 'gegggeg'[x - 4];
      if (L.beard) for (const y of [8, 9]) g[y] = g[y].map((ch) => (ch === 's' ? 'h' : ch === 'S' || ch === 'm' ? 'H' : ch));
      if (!L.tie) for (const y of [11, 12, 13, 14, 15, 16]) g[y] = g[y].map((ch) => (ch === 't' ? 'c' : ch));
    } else if (view === 'back' && (L.style === 'bun' || L.style === 'curly')) {
      extra = L.style === 'bun' ? ['......oooo......', '.....ohhkHo.....'] : ['................', '....oo.oo.oo....'];
    }
    if (pose === 'sleep') {
      // Slumped over folded arms: the top of the head over the arms, the back of the torso under it.
      const torso = (view === 'front' ? FRONT : BACK).slice(11, 19).map((r) => r.split(''));
      g = Array.from({ length: 28 }, () => '................'.split(''));
      for (let i = 0; i < torso.length; i++) g[11 + i] = torso[i].map((ch) => (ch === 't' && !L.tie ? 'c' : ch));
      put(14, ARMS_FOLDED);
      const head = backHead(L).slice(1, 9);
      over(8, head.map((r) => r.join('')));
    }
    const rows = [...extra.map((r) => r.split('')), ...g];
    const top = 2 - extra.length;
    const sitting = pose === 'sit' || pose === 'type' || pose === 'sleep';
    const H = sitting ? 21 : 30;
    c = document.createElement('canvas');
    c.width = 16;
    c.height = H;
    const x = c.getContext('2d');
    const pal = palette(L);
    for (let y = 0; y < rows.length; y++) {
      const yy = y + top;
      if (yy >= H) break;
      for (let i = 0; i < 16; i++) {
        const ch = rows[y][i];
        if (ch === '.' || !pal[ch]) continue;
        x.fillStyle = pal[ch];
        x.fillRect(flip ? 15 - i : i, yy, 1, 1);
      }
    }
    sprites.set(key, c);
    return c;
  }

  // ================================================================ the floor plan
  // Items: { b: box {x0,x1,y0,y1,z0,z1}, draw(t), solid } — drawn back to front by their boxes (see order()).
  function B(x, y, z, w, d, h) { return { x0: x, x1: x + w, y0: y, y1: y + d, z0: z, z1: z + h }; }

  function roomSize(r) {
    const n = r.members.length;
    if (r.kind === 'kitchen') return { w: 10, d: 7 };
    if (r.kind === 'conference') return { w: 9, d: 7 };
    if (n === 1) { r.arr = 'office'; return { w: 7, d: 6 }; }
    if (r.arr === 'rows') {
      r.cols = Math.max(1, Math.min(5, Math.ceil(Math.sqrt(n * 1.3))));
      r.rows = Math.ceil(n / r.cols);
      return { w: Math.max(7, r.cols * 3 + 2), d: Math.max(6, r.rows * 3 + 3) };
    }
    // Face-to-face pods: two people per desk pair, pairs in columns.
    r.cols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(n / 2.2))));
    r.rows = Math.ceil(n / (2 * r.cols));
    return { w: Math.max(7, r.cols * 3 + 3), d: Math.max(7, r.rows * 5 + 2) };
  }

  function layout(list) {
    const folders = Array.isArray(state.folders) ? state.folders : [];
    const rooms = [];
    for (const f of folders) {
      const members = list.filter((s) => s.folder === f.id);
      if (!members.length) continue;
      const h = hash(f.id + f.name);
      rooms.push({ id: f.id, name: f.name || 'Room', kind: 'team', members, arr: h % 3 === 0 ? 'rows' : 'pods', seed: h });
    }
    const conf = { id: 'conference', name: 'Conference room', kind: 'conference', members: [], seed: 7 };
    const kitchen = { id: 'kitchen', name: 'Kitchen', kind: 'kitchen', members: [], seed: 11 };
    rooms.splice(Math.min(1, rooms.length), 0, conf);
    rooms.push(kitchen);
    for (const r of rooms) Object.assign(r, roomSize(r));
    const loose = list.filter((s) => !s.folder || !folders.some((f) => f.id === s.folder));

    // The open floor: pods of four cubicles, and the reception on its right.
    const pods = Math.ceil(loose.length / 4);
    const podCols = Math.max(1, Math.min(6, Math.ceil(Math.sqrt(pods * 1.7))));
    const podRows = Math.max(pods ? 1 : 0, Math.ceil(pods / podCols));
    const bullW = pods ? podCols * 6.5 + 1.5 : 10;
    const bullD = pods ? podRows * 6.5 + 1 : 6;
    const recW = 10;
    let W = Math.max(Math.ceil(bullW + recW + 1), 24);
    // Rooms in bands along the back, each band filling the width.
    const total = rooms.reduce((a, r) => a + r.w, 0);
    if (total > W * 2.2) W = Math.ceil(total / Math.ceil(total / (W * 1.4)));
    W = Math.max(W, ...rooms.map((r) => r.w));
    W = Math.max(W, ...rooms.map((r) => r.w + 2));
    // Every band after the first leaves a 2-tile aisle (right, left, right…) so that each corridor between
    // bands is reachable from the open floor.
    const bands = [];
    let cur = [];
    let used = 0;
    for (const r of rooms) {
      const room = bands.length ? W - 2 : W;
      if (cur.length && used + r.w > room) { bands.push(cur); cur = []; used = 0; }
      cur.push(r);
      used += r.w;
    }
    bands.push(cur);
    const halls = [];
    let y = 0;
    bands.forEach((band, bi) => {
      const avail = bi ? W - 2 : W;
      const x0 = bi && bi % 2 === 0 ? 2 : 0;
      const sum = band.reduce((a, r) => a + r.w, 0);
      let extra = avail - sum;
      band.forEach((r, i) => { const add = i === band.length - 1 ? extra : Math.floor((avail - sum) / band.length); r.w += add; extra -= add; });
      const d = Math.max(...band.map((r) => r.d));
      let x = x0;
      for (const r of band) { r.x = x; r.y = y; r.d = d; x += r.w; r.westWall = r.x > 0 && r === band[0]; r.last = r.x + r.w >= W; r.band0 = y === 0; }
      if (bi) halls.push({ x: x0 ? 0 : W - 2, y, w: 2, d, kind: 'runner', a: '#6a7486' });
      y += d;
      if (bi < bands.length - 1) halls.push({ x: 0, y, w: W, d: 2, kind: 'runner', a: '#6a7486' });
      y += 2;
    });
    const bull = { x: 0.5, y, w: bullW, d: bullD };
    const rec = { x: W - recW, y, w: recW, d: Math.max(bullD, 8) };
    const D = y + Math.max(bullD, rec.d) + 1;

    const w = { W, D, rooms, bull, rec, items: [], seats: new Map(), spots: [], windows: [], lights: [], signs: [], floors: [...halls], shadows: [], visits: [] };
    for (const r of rooms) furnishRoom(w, r);
    furnishBullpen(w, bull, loose, podCols);
    furnishReception(w, rec);
    shell(w);
    w.items = order(w.items);
    w.grid = grid(w);
    return w;
  }

  // ---------------------------------------------------------------- building shell: outer walls, windows
  function shell(w) {
    const { W, D } = w;
    const add = (b, draw, solid = true) => w.items.push({ b, draw, solid });
    const wall = '#e4dac2';
    for (let x = 0; x < W; x++) {
      const win = x % 3 !== 0 && x > 0 && x < W - 1;
      const hasRoom = w.rooms.some((r) => r.band0 && x >= r.x && x < r.x + r.w);
      add(B(x, -0.3, 0, 1, 0.3, WALL_H + 2), (t) => {
        box(x, -0.3, 0, 1, 0.3, WALL_H, wall);
        box(x, -0.3, WALL_H, 1, 0.3, 2, '#bfb49a');
        box(x, -0.02, 0, 1, 0.02, 3, '#9a8f78', false); // skirting
        if (win) windowOn('x', 0, x + 0.12, x + 0.88, t);
        else if (x % 6 === 0 && x > 0) decorOn('x', 0, x, hash(`n${x}`));
      });
      if (win) w.windows.push({ face: 'x', u0: x + 0.12, u1: x + 0.88, room: hasRoom });
    }
    for (let y = 0; y < D; y++) {
      const win = y % 3 === 1 && y < D - 1;
      add(B(-0.3, y, 0, 0.3, 1, WALL_H + 2), (t) => {
        box(-0.3, y, 0, 0.3, 1, WALL_H, wall);
        box(-0.3, y, WALL_H, 0.3, 1, 2, '#bfb49a');
        box(-0.02, y, 0, 0.02, 1, 3, '#9a8f78', false);
        if (win) windowOn('y', 0, y + 0.12, y + 0.88, t);
        else if (y % 5 === 3) decorOn('y', 0, y, hash(`w${y}`));
      });
      if (win) w.windows.push({ face: 'y', u0: y + 0.12, u1: y + 0.88 });
    }
    add(B(-0.3, -0.3, 0, 0.3, 0.3, WALL_H + 2), () => box(-0.3, -0.3, 0, 0.3, 0.3, WALL_H + 2, '#bfb49a'));
    // Front (south) and right (east) walls: low, with glass above; the main door in the reception.
    const doorX = w.rec.x + Math.floor(w.rec.w / 2) - 1;
    w.mainDoor = { x: doorX, y: D };
    for (let x = 0; x < W; x++) {
      if (x === doorX || x === doorX + 1) continue;
      add(B(x, D, 0, 1, 0.2, 22), () => frontGlass(x, D, 'x'));
    }
    add(B(doorX, D, 0, 2, 0.2, 30), (t) => {
      box(doorX - 0.08, D, 0, 0.08, 0.2, 28, '#6a6f78');
      box(doorX + 2, D, 0, 0.08, 0.2, 28, '#6a6f78');
      box(doorX - 0.08, D, 26, 2.16, 0.2, 3, '#6a6f78');
      const p = (u, z) => iso(doorX + u, D + 0.2, z);
      quad(p(0.05, 25), p(0.95, 25), p(0.95, 0), p(0.05, 0), 'rgba(170,210,235,0.28)');
      quad(p(1.05, 25), p(1.95, 25), p(1.95, 0), p(1.05, 0), 'rgba(170,210,235,0.28)');
      line(p(0.9, 14), p(0.9, 10), '#c8ccd2');
      line(p(1.1, 14), p(1.1, 10), '#c8ccd2');
      // EXIT sign
      quad(p(0.7, 33), p(1.3, 33), p(1.3, 30), p(0.7, 30), '#2a9a4a');
    }, false);
    for (let y = 0; y < D; y++) add(B(W, y, 0, 0.2, 1, 22), () => frontGlass(W, y, 'y'));
    w.lights.push({ x: doorX + 1, y: D - 0.3, r: 22, col: [60, 220, 110], night: 0.5, day: 0.15 });
  }

  function frontGlass(c, u, face) {
    if (face === 'x') {
      box(c, u, 0, 1, 0.2, 6, '#b9ae96');
      const p = (v, z) => iso(c + v, u + 0.2, z);
      quad(p(0, 22), p(1, 22), p(1, 6), p(0, 6), 'rgba(170,210,235,0.16)');
      line(p(0, 22), p(1, 22), '#8f969e');
      line(p(0, 22), p(0, 6), 'rgba(143,150,158,0.6)');
    } else {
      box(c, u, 0, 0.2, 1, 6, '#b9ae96');
      const p = (v, z) => iso(c + 0.2, u + v, z);
      quad(p(0, 22), p(1, 22), p(1, 6), p(0, 6), 'rgba(170,210,235,0.16)');
      line(p(0, 22), p(1, 22), '#8f969e');
      line(p(0, 22), p(0, 6), 'rgba(143,150,158,0.6)');
    }
  }

  // A window with Venetian blinds half down; the sky behind follows the clock.
  function windowOn(face, c, u0, u1, t) {
    const s = skyColors();
    const p = (u, z) => (face === 'x' ? iso(u, c, z) : iso(c, u, z));
    quad(p(u0 - 0.04, 36), p(u1 + 0.04, 36), p(u1 + 0.04, 9), p(u0 - 0.04, 9), '#f4f1ea');
    quad(p(u0, 35), p(u1, 35), p(u1, 10), p(u0, 10), s.top);
    quad(p(u0, 20), p(u1, 20), p(u1, 10), p(u0, 10), s.bottom);
    if (s.stars) for (let k = 0; k < 3; k++) dot(p(u0 + 0.1 + k * 0.25, 16 + ((Math.floor(u0 * 7) + k * 5) % 14)), 1, 1, k === 1 ? '#ffd27a' : '#dfe6ff');
    else {
      quad(p(u0 + 0.05, 17), p(u0 + 0.2, 17), p(u0 + 0.2, 10), p(u0 + 0.05, 10), s.city);
      quad(p(u0 + 0.45, 19), p(u0 + 0.6, 19), p(u0 + 0.6, 10), p(u0 + 0.45, 10), s.city);
    }
    for (let z = 34; z > 22; z -= 2) line(p(u0, z), p(u1, z), 'rgba(236,230,214,0.95)');
    line(p(u0, 22), p(u1, 22), '#b8ae98', 1.5);
    line(p((u0 + u1) / 2, 35), p((u0 + u1) / 2, 10), '#f4f1ea');
    quad(p(u0 - 0.06, 10), p(u1 + 0.06, 10), p(u1 + 0.06, 8.5), p(u0 - 0.06, 8.5), '#d9d2c2');
  }

  // Posters, frames, a fire extinguisher, a thermostat: what hangs between the windows.
  function decorOn(face, c, u, seed) {
    const R = rng(seed);
    const kind = Math.floor(R() * 4);
    const p = (v, z) => (face === 'x' ? iso(u + v, c, z) : iso(c, u + v, z));
    if (kind === 0) { // motivational poster: a mountain at sunset
      quad(p(0.2, 32), p(0.8, 32), p(0.8, 16), p(0.2, 16), '#1d1d22');
      quad(p(0.24, 31), p(0.76, 31), p(0.76, 20), p(0.24, 20), '#f0a060');
      poly([p(0.26, 20), p(0.45, 28), p(0.55, 24), p(0.74, 20)], '#3b2f4a');
      quad(p(0.3, 18.5), p(0.7, 18.5), p(0.7, 17.5), p(0.3, 17.5), '#e8e2d0');
    } else if (kind === 1) { // framed photo
      quad(p(0.25, 30), p(0.75, 30), p(0.75, 20), p(0.25, 20), '#8a6a42');
      quad(p(0.3, 29), p(0.7, 29), p(0.7, 21), p(0.3, 21), pick(R, ['#7fb0d8', '#9fc68a', '#d8b07f']));
      poly([p(0.3, 21), p(0.5, 26), p(0.7, 21)], tone('#5a7a4a', R() * 0.2));
    } else if (kind === 2) { // bulletin board
      quad(p(0.1, 30), p(0.9, 30), p(0.9, 18), p(0.1, 18), '#a87a4a');
      for (let k = 0; k < 4; k++) {
        const v = 0.15 + R() * 0.55;
        const z = 20 + R() * 7;
        quad(p(v, z + 3), p(v + 0.16, z + 3), p(v + 0.16, z), p(v, z), pick(R, ['#fff7a0', '#ffffff', '#ffd0dc', '#bfefff']));
      }
    } else { // fire extinguisher and thermostat
      quad(p(0.45, 24), p(0.55, 24), p(0.55, 22), p(0.45, 22), '#f2f2ee');
      quad(p(0.4, 10), p(0.6, 10), p(0.6, 2), p(0.4, 2), '#c8302a');
      quad(p(0.45, 11.5), p(0.55, 11.5), p(0.55, 10), p(0.45, 10), '#222');
    }
  }

  // ---------------------------------------------------------------- rooms
  function furnishRoom(w, r) {
    const R = rng(r.seed || hash(r.id));
    const add = (b, draw, solid = true) => w.items.push({ b, draw, solid });
    r.wall = pick(R, WALLS);
    r.floor = r.kind === 'kitchen' ? { kind: 'checker', a: '#f1ece0', b: '#c95a4a' }
      : r.kind === 'conference' ? { kind: 'wood', a: '#b98a5a' }
        : r.arr === 'office' ? { kind: 'carpet', a: pick(R, ['#7a5a4a', '#5a6a7a', '#6a7a5a']), rug: '#a0423a' }
          : { kind: R() < 0.3 ? 'wood' : 'carpet', a: R() < 0.3 ? pick(R, ['#b98a5a', '#a87a52']) : pick(R, CARPETS) };
    w.floors.push({ x: r.x, y: r.y, w: r.w, d: r.d, ...r.floor });
    r.blinds = pick(R, [0, 0.35, 0.7, 1]);
    // The door: anywhere along the front wall, opening into the room.
    r.doorX = r.x + 1 + Math.floor(R() * Math.max(1, r.w - 3));
    const sy = r.y + r.d;
    for (let x = r.x; x < r.x + r.w; x++) {
      if (x === r.doorX) continue;
      add(B(x, sy - 0.12, 0, 1, 0.12, GLASS_H), () => partition(x, sy - 0.12, 'x', r));
    }
    const dx = r.doorX;
    add(B(dx, sy - 0.12, 0, 1, 0.12, GLASS_H + 2), () => {
      box(dx, sy - 0.12, 0, 0.08, 0.12, GLASS_H, '#8a6a48');
      box(dx + 0.92, sy - 0.12, 0, 0.08, 0.12, GLASS_H, '#8a6a48');
      box(dx, sy - 0.12, GLASS_H - 2, 1, 0.12, 2, '#8a6a48');
    }, false);
    // The door itself, open into the room against the frame.
    add(B(dx + 0.9, sy - 1.02, 0, 0.08, 0.9, 25), () => {
      box(dx + 0.9, sy - 1.02, 0, 0.08, 0.9, 25, '#a87a4e');
      dot(iso(dx + 0.98, sy - 0.9, 12), 1, 1, '#e8d27a');
    }, false);
    w.signs.push({ x: dx + 0.5, y: sy, z: GLASS_H + 3, room: r });
    if (!r.last) {
      for (let y = r.y; y < r.y + r.d; y++) add(B(r.x + r.w - 0.06, y, 0, 0.12, 1, GLASS_H), () => partition(r.x + r.w - 0.06, y, 'y', r));
    }
    if (!r.band0) {
      for (let x = r.x; x < r.x + r.w; x++) add(B(x, r.y, 0, 1, 0.12, GLASS_H), () => partition(x, r.y, 'x', r));
    }
    if (r.westWall) {
      for (let y = r.y; y < r.y + r.d; y++) add(B(r.x - 0.06, y, 0, 0.12, 1, GLASS_H), () => partition(r.x - 0.06, y, 'y', r));
    }
    w.lights.push(...[...Array(Math.max(1, Math.round(r.w / 4)))].map((_, i) => ({ x: r.x + (i + 0.5) * (r.w / Math.max(1, Math.round(r.w / 4))), y: r.y + r.d / 2, r: 56, col: [255, 214, 150], night: 0.22, day: 0 })));
    r.door = { x: dx + 0.5, y: sy - 0.6 };
    if (r.kind === 'kitchen') return kitchen(w, r, R, add);
    if (r.kind === 'conference') return conference(w, r, R, add);
    if (r.arr === 'office') return privateOffice(w, r, R, add);
    if (r.arr === 'rows') {
      r.members.forEach((s, i) => {
        const c = i % r.cols;
        const row = Math.floor(i / r.cols);
        desk(w, s, r.x + 1 + c * 3, r.y + 1.6 + row * 3, 'S', r, R, add, false);
      });
    } else {
      r.members.forEach((s, i) => {
        const pair = Math.floor(i / 2);
        const c = pair % r.cols;
        const row = Math.floor(pair / r.cols);
        const x = r.x + 1.5 + c * 3;
        const y = r.y + 1.6 + row * 5;
        desk(w, s, x, i % 2 === 0 ? y : y + 0.95, i % 2 === 0 ? 'S' : 'N', r, R, add, false);
      });
    }
    // Along the back wall: cabinets, a bookshelf; in front: a cooler, a printer, plants.
    plant(w, r.x + 0.5, r.y + 0.5, R, add, true);
    plant(w, r.x + r.w - 0.55, r.y + r.d - 0.65, R, add, false);
    const fy = r.y + r.d - 1.2;
    if (r.w >= 8) cabinet(w, r.x + r.w - 2.2, r.y + 0.08, add);
    if (R() < 0.6) bookshelf(w, r.x + 1.4, r.y + 0.08, R, add);
    cooler(w, r.x + 0.55, fy + 0.1, add);
    w.spots.push({ x: r.x + 1.2, y: fy + 0.35, face: 'left', what: 'water', zone: r.id });
    if (r.members.length >= 4) {
      printer(w, r.x + r.w - 2.6, fy, add);
      w.spots.push({ x: r.x + r.w - 2.1, y: fy + 1.05, face: 'up', what: 'print', zone: r.id });
    }
  }

  // A glass partition with a low wall and blinds (some rooms keep them down).
  function partition(x, y, face, r) {
    if (face === 'x') {
      box(x, y, 0, 1, 0.12, 7, tone(r.wall, -0.08));
      const p = (u, z) => iso(x + u, y + 0.12, z);
      quad(p(0, GLASS_H), p(1, GLASS_H), p(1, 7), p(0, 7), 'rgba(185,222,240,0.18)');
      if (r.blinds > 0) {
        const bottom = GLASS_H - (GLASS_H - 7) * r.blinds;
        quad(p(0, GLASS_H), p(1, GLASS_H), p(1, bottom), p(0, bottom), 'rgba(232,226,210,0.78)');
        for (let z = GLASS_H - 2; z > bottom; z -= 2) line(p(0, z), p(1, z), 'rgba(190,182,160,0.8)');
      }
      line(p(0, GLASS_H), p(1, GLASS_H), '#7d848c', 1.5);
      line(p(0, GLASS_H), p(0, 7), '#7d848c');
    } else {
      box(x, y, 0, 0.12, 1, 7, tone(r.wall, -0.08));
      const p = (u, z) => iso(x + 0.12, y + u, z);
      quad(p(0, GLASS_H), p(1, GLASS_H), p(1, 7), p(0, 7), 'rgba(185,222,240,0.18)');
      if (r.blinds > 0) {
        const bottom = GLASS_H - (GLASS_H - 7) * r.blinds;
        quad(p(0, GLASS_H), p(1, GLASS_H), p(1, bottom), p(0, bottom), 'rgba(232,226,210,0.78)');
        for (let z = GLASS_H - 2; z > bottom; z -= 2) line(p(0, z), p(1, z), 'rgba(190,182,160,0.8)');
      }
      line(p(0, GLASS_H), p(1, GLASS_H), '#7d848c', 1.5);
      line(p(0, GLASS_H), p(0, 7), '#7d848c');
    }
  }

  // ---------------------------------------------------------------- furniture
  // A workstation: the desk (2 x 0.9 at x, y), the chair and the person's seat on the side they face from.
  // facing 'S': the person sits north of the desk, seen from the front, the monitor's back to us;
  // facing 'N': the person sits south of it, seen from the back, the screen towards us.
  function desk(w, s, x, y, facing, zone, R, add, cubicle) {
    const rs = rng(hash(s.id));
    const top = zone.arr === 'office' ? '#6a4228' : pick(rs, ['#c9a16f', '#b88d5c', '#d8d3c8', '#cfc6b2']);
    const seat = facing === 'S'
      ? { x: x + 1, y: y - 0.5, face: 'S', zone, kb: { x: x + 0.55, y: y + 0.12 }, mon: { x: x + 0.5, y: y + 0.62 } }
      : { x: x + 1, y: y + 1.4, face: 'N', zone, kb: { x: x + 0.55, y: y + 0.58 }, mon: { x: x + 0.5, y: y + 0.12 } };
    seat.visit = facing === 'S' ? { x: x + 1.9, y: y - 0.75 } : { x: x + 1.9, y: y + 1.65 };
    seat.dual = rs() < 0.3;
    seat.seed = hash(s.id);
    w.seats.set(s.id, seat);
    add(B(x, y, 0, 2, 0.9, DESK_H), (t) => {
      box(x, y, 0, 2, 0.9, DESK_H - 1.5, tone(top, -0.15));
      box(x, y, DESK_H - 1.5, 2, 0.9, 1.5, top);
      // drawers
      const dz = facing === 'S' ? y + 0.9 : y + 0.9;
      line(iso(x + 1.4, dz, 9), iso(x + 1.95, dz, 9), tone(top, -0.35));
      line(iso(x + 1.4, dz, 5), iso(x + 1.95, dz, 5), tone(top, -0.35));
      // keyboard, mouse
      box(seat.kb.x, seat.kb.y, DESK_H, 0.9, 0.22, 0.8, '#2c2f36', false);
      box(seat.kb.x + 1.0, seat.kb.y + 0.04, DESK_H, 0.12, 0.14, 0.8, '#d8d8d8', false);
      // personal things
      const things = rng(seat.seed + 3);
      const nThings = 1 + Math.floor(things() * 3);
      const slots = facing === 'S' ? [[x + 0.08, y + 0.1], [x + 1.62, y + 0.12], [x + 1.65, y + 0.55]] : [[x + 0.08, y + 0.6], [x + 1.62, y + 0.55], [x + 1.65, y + 0.15]];
      for (let k = 0; k < nThings; k++) prop(slots[k][0], slots[k][1], Math.floor(things() * 7), things, t);
    });
    const chairCol = pick(rs, ['#2f3440', '#3b4a66', '#4a3b3b', '#2f4a44']);
    add(B(seat.x - 0.35, seat.y - (facing === 'S' ? 0.35 : 0.25), 0, 0.7, 0.6, SEAT_Z), () => chairSeat(seat.x, seat.y, chairCol), false);
    if (facing === 'S') add(B(seat.x - 0.35, seat.y - 0.45, 0, 0.7, 0.12, 22), () => box(seat.x - 0.35, seat.y - 0.45, 8, 0.7, 0.12, 14, tone(chairCol, 0.08)), false);
    else add(B(seat.x - 0.35, seat.y + 0.35, 0, 0.7, 0.12, 18), () => {
      const p = people.get(s.id);
      if (p && p.mode === 'sit') box(seat.x - 0.35, seat.y + 0.35, 8, 0.7, 0.12, 9, tone(chairCol, 0.08));
      else box(seat.x - 0.35, seat.y + 0.35, 8, 0.7, 0.12, 13, tone(chairCol, 0.08));
    }, false);
    // Monitor(s).
    const my = seat.mon.y;
    add(B(seat.mon.x - (seat.dual ? 0.25 : 0), my, DESK_H, seat.dual ? 1.5 : 1, 0.2, 13), (t) => {
      if (seat.dual) {
        monitor(seat.mon.x - 0.28, my, facing, s, seat, t, 0);
        monitor(seat.mon.x + 0.55, my, facing, s, seat, t, 1);
      } else monitor(seat.mon.x, my, facing, s, seat, t, 0);
    });
    if (cubicle) return;
    // A bin under the desk.
    if (rs() < 0.6) add(B(x - 0.35, y + 0.2, 0, 0.3, 0.3, 5), () => box(x - 0.35, y + 0.2, 0, 0.3, 0.3, 5, '#6a6f78'));
    w.visits.push({ id: s.id, ...seat.visit, zone: zone.id || 'open' });
  }

  function chairSeat(x, y, col) {
    // star base and post, then the seat
    line(iso(x - 0.3, y, 0.5), iso(x + 0.3, y, 0.5), '#222');
    line(iso(x, y - 0.3, 0.5), iso(x, y + 0.3, 0.5), '#222');
    box(x - 0.04, y - 0.04, 0.5, 0.08, 0.08, SEAT_Z - 2.5, '#3a3a3a', false);
    box(x - 0.32, y - 0.3, SEAT_Z - 2, 0.64, 0.6, 2, col);
  }

  // Small things on a desk: mug (steaming now and then), plant, photo, papers, lamp, snack, trophy.
  function prop(x, y, k, R, t) {
    const z = DESK_H;
    if (k === 0) {
      box(x, y, z, 0.18, 0.18, 3, pick(R, ['#f2f2f2', '#d64545', '#3a6fb0', '#f0c040', '#2a9a6a']));
    } else if (k === 1) {
      box(x, y, z, 0.2, 0.2, 2.5, '#c0703c');
      box(x - 0.04, y - 0.04, z + 2.5, 0.28, 0.28, 3, '#4fae5a');
    } else if (k === 2) {
      box(x, y + 0.1, z, 0.25, 0.05, 4, '#5a4632');
      dot(iso(x + 0.1, y + 0.15, z + 3), 1, 2, '#9fd0ff');
    } else if (k === 3) {
      box(x, y, z, 0.3, 0.25, 1.6, '#f6f4ec', false);
      box(x + 0.02, y, z + 1.6, 0.3, 0.25, 0.6, '#ece8dc', false);
    } else if (k === 4) {
      box(x + 0.05, y + 0.05, z, 0.16, 0.16, 0.6, '#333');
      box(x + 0.1, y + 0.1, z + 0.6, 0.05, 0.05, 6, '#444', false);
      box(x - 0.02, y, z + 6, 0.28, 0.22, 2, '#2f6f5a');
    } else if (k === 5) {
      box(x, y, z, 0.25, 0.15, 1.2, '#e8b030', false);
    } else {
      box(x + 0.04, y + 0.04, z, 0.14, 0.14, 1, '#6a5030');
      box(x + 0.06, y + 0.06, z + 1, 0.1, 0.1, 2.5, '#e8c040');
    }
  }

  // A monitor: its back when it faces away from us; its screen, alive with what the session does, when it faces us.
  function monitor(x, y, facing, s, seat, t, n) {
    const st = statusOf(s);
    const wdt = seat.dual ? 0.78 : 1;
    box(x + wdt / 2 - 0.08, y + 0.04, DESK_H, 0.16, 0.12, 3, '#2b2e34', false);
    if (facing === 'S') {
      box(x, y, DESK_H + 3, wdt, 0.12, 9, '#3a3f49');
      box(x + wdt * 0.3, y + 0.12, DESK_H + 5, wdt * 0.4, 0.04, 4, '#454b56', false);
      dot(iso(x + wdt - 0.06, y + 0.16, DESK_H + 4), 1, 1, st === 'working' ? '#5dff8f' : st === 'gone' ? '#55585e' : '#6aa8ff');
      if (st !== 'gone') line(iso(x, y, DESK_H + 12.4), iso(x + wdt, y, DESK_H + 12.4), st === 'working' ? 'rgba(120,255,170,0.7)' : 'rgba(120,170,255,0.45)');
      return;
    }
    box(x, y, DESK_H + 3, wdt, 0.12, 9, '#26292f');
    const p = (u, z) => iso(x + u, y + 0.12, z);
    const z0 = DESK_H + 4;
    const z1 = DESK_H + 11;
    const scr = st === 'working' ? '#0e1a14' : st === 'idle' ? '#132036' : st === 'asleep' ? '#0a0d16' : '#08090b';
    quad(p(0.06, z1), p(wdt - 0.06, z1), p(wdt - 0.06, z0), p(0.06, z0), scr);
    if (st === 'working') {
      const R = rng(seat.seed + n * 31 + Math.floor(t / 180));
      for (let i = 0; i < 4; i++) {
        const z = z1 - 1.2 - i * 1.6;
        const a = 0.1 + (i % 2) * 0.08;
        const len = 0.15 + R() * (wdt - 0.35);
        line(p(a, z), p(a + len, z), pick(R, ['#7dffae', '#e8f0e8', '#9fd0ff', '#ffd27a']));
      }
    } else if (st === 'idle') {
      line(p(0.1, z1 - 1.5), p(0.1 + (wdt - 0.3) * 0.6, z1 - 1.5), '#6a8ac0');
      if (Math.floor(t / 500) % 2) dot(p(0.12, z1 - 3.4), 1, 1, '#cfe0ff');
    } else if (st === 'asleep') {
      const ph = (t / 3000 + seat.seed % 7) % 1;
      dot(p(0.1 + ph * (wdt - 0.25), z0 + 2 + Math.abs(Math.sin(ph * 9)) * 3), 1, 1, '#4a6aaa');
    }
  }

  function plant(w, x, y, R, add, tall) {
    const leaf = pick(R, ['#3f9a4a', '#4faa52', '#2f8a46', '#5aa84a']);
    const pot = pick(R, ['#c0703c', '#e8e2d4', '#3a3f49', '#b85a3a']);
    const h = tall ? 26 : 13;
    add(B(x - 0.3, y - 0.3, 0, 0.6, 0.6, h + 6), () => {
      box(x - 0.2, y - 0.2, 0, 0.4, 0.4, 6, pot);
      box(x - 0.05, y - 0.05, 6, 0.1, 0.1, h - 8, '#6a4a2a', false);
      box(x - 0.32, y - 0.32, h - 8, 0.64, 0.64, 6, tone(leaf, -0.12));
      box(x - 0.28, y - 0.2, h - 3, 0.5, 0.5, 5, leaf);
      box(x - 0.16, y - 0.16, h + 1, 0.32, 0.32, 4, tone(leaf, 0.15));
      if (tall) { box(x - 0.3, y - 0.05, h - 14, 0.3, 0.3, 4, tone(leaf, -0.05)); box(x, y - 0.3, h - 11, 0.28, 0.28, 4, leaf); }
    });
  }

  function cooler(w, x, y, add) {
    add(B(x - 0.25, y - 0.25, 0, 0.5, 0.5, 24), (t) => {
      box(x - 0.22, y - 0.22, 0, 0.44, 0.44, 13, '#ecebe6');
      box(x - 0.18, y - 0.18, 13, 0.36, 0.36, 9, '#8fc8f0');
      box(x - 0.08, y - 0.08, 22, 0.16, 0.16, 2, '#5aa8dc');
      const ph = (t / 1800 + x) % 1;
      if (ph < 0.5) dot(iso(x, y + 0.18, 14 + ph * 16), 1, 1, '#e8f6ff');
      dot(iso(x + 0.05, y + 0.22, 10), 1, 1, '#3a7ac8');
      dot(iso(x - 0.05, y + 0.22, 10), 1, 1, '#c83a3a');
    });
  }

  function printer(w, x, y, add) {
    add(B(x, y, 0, 1.1, 0.75, 17), (t) => {
      box(x, y, 0, 1.1, 0.75, 13, '#dcdcd6');
      box(x + 0.08, y + 0.08, 13, 0.95, 0.55, 3, '#4a4d55');
      box(x + 0.2, y + 0.7, 9, 0.6, 0.2, 1, '#f6f6f0', false);
      const blink = Math.floor(t / 600) % 3 === 0;
      dot(iso(x + 1.1, y + 0.2, 11), 1, 1, blink ? '#5dff8f' : '#2a6a3a');
      const ph = (t / 7000 + x) % 1;
      if (ph < 0.15) box(x + 0.3, y + 0.75 + ph * 2, 10, 0.4, 0.3, 0.4, '#ffffff', false);
    });
  }

  function cabinet(w, x, y, add) {
    add(B(x, y, 0, 0.7, 0.55, 20), () => {
      box(x, y, 0, 0.7, 0.55, 20, '#9aa0a8');
      for (const z of [6, 12, 18]) line(iso(x, y + 0.55, z), iso(x + 0.7, y + 0.55, z), '#7e848c');
      for (const z of [4, 10, 16]) dot(iso(x + 0.3, y + 0.55, z), 2, 1, '#d8dce0');
    });
  }

  function bookshelf(w, x, y, R, add) {
    const books = [...Array(14)].map(() => pick(R, ['#b83a3a', '#3a6ab8', '#e8c040', '#3a8a5a', '#7a4a9a', '#e8e2d0', '#2a2a32']));
    add(B(x, y, 0, 1.4, 0.45, 26), () => {
      box(x, y, 0, 1.4, 0.45, 26, '#8a6040');
      for (let s = 0; s < 3; s++) {
        const z = 3 + s * 8;
        const p = (u, zz) => iso(x + u, y + 0.45, zz);
        quad(p(0.06, z + 6.5), p(1.34, z + 6.5), p(1.34, z), p(0.06, z), '#4a3020');
        for (let b = 0; b < 7; b++) quad(p(0.1 + b * 0.17, z + 4 + (b % 3)), p(0.22 + b * 0.17, z + 4 + (b % 3)), p(0.22 + b * 0.17, z), p(0.1 + b * 0.17, z), books[(s * 5 + b) % books.length]);
      }
    });
  }

  function privateOffice(w, r, R, add) {
    const x = r.x + Math.floor(r.w / 2) - 1;
    const y = r.y + 2.2;
    desk(w, r.members[0], x, y, 'S', r, R, add, false);
    bookshelf(w, r.x + 0.8, r.y + 0.08, R, add);
    bookshelf(w, r.x + 2.3, r.y + 0.08, R, add);
    // Guest chairs, a couch, a rug.
    for (const gx of [x + 0.2, x + 1.2]) add(B(gx, y + 1.5, 0, 0.6, 0.6, 16), () => { box(gx, y + 1.5, 0, 0.6, 0.6, 7, '#5a3a2a'); box(gx, y + 1.5, 7, 0.6, 0.12, 9, '#4a2e22'); });
    add(B(r.x + r.w - 1.3, r.y + 1.5, 0, 1, 2.4, 15), () => {
      box(r.x + r.w - 1.3, r.y + 1.5, 0, 1, 2.4, 7, '#6a3a32');
      box(r.x + r.w - 0.5, r.y + 1.5, 7, 0.2, 2.4, 8, '#5a3028');
      box(r.x + r.w - 1.3, r.y + 1.5, 7, 1, 0.2, 5, '#5a3028');
      box(r.x + r.w - 1.3, r.y + 3.7, 7, 1, 0.2, 5, '#5a3028');
    });
    w.floors.push({ x: x - 0.6, y: y - 1.2, w: 3.2, d: 3.6, kind: 'rug', a: '#a0423a' });
    plant(w, r.x + 0.5, r.y + r.d - 0.7, R, add, true);
    w.spots.push({ x: x + 0.5, y: y + 2.4, face: 'up', what: 'chat', zone: r.id });
  }

  function conference(w, r, R, add) {
    const tx = r.x + 2;
    const ty = r.y + 2.4;
    const tw = Math.min(5, r.w - 4);
    add(B(tx, ty, 0, tw, 1.4, DESK_H), () => {
      box(tx + 0.4, ty + 0.5, 0, 0.3, 0.3, DESK_H - 2, '#3a2a1e');
      box(tx + tw - 0.7, ty + 0.5, 0, 0.3, 0.3, DESK_H - 2, '#3a2a1e');
      box(tx, ty, DESK_H - 2, tw, 1.4, 2, '#6a4228');
      box(tx + tw / 2 - 0.2, ty + 0.5, DESK_H, 0.4, 0.4, 0.8, '#2a2a30');
    });
    for (let i = 0; i < tw; i++) {
      for (const [cy, sideN] of [[ty - 0.55, true], [ty + 1.55, false]]) {
        const cx = tx + 0.5 + i;
        add(B(cx - 0.3, cy - 0.3, 0, 0.6, 0.6, sideN ? 20 : 12), () => {
          box(cx - 0.28, cy - 0.28, 6, 0.56, 0.56, 2, '#2f3440');
          box(cx - 0.04, cy - 0.04, 0, 0.08, 0.08, 6, '#333', false);
          if (sideN) box(cx - 0.28, cy - 0.3, 8, 0.56, 0.1, 10, '#2f3440');
        }, false);
        w.spots.push({ x: cx, y: sideN ? cy - 0.05 : cy + 0.05, face: sideN ? 'down' : 'up', what: 'meeting', zone: r.id, sit: true });
      }
    }
    // Screen on the back wall, whiteboard on the side.
    add(B(r.x + 2, r.y, 14, Math.min(5, r.w - 4), 0.05, 20), () => {
      const p = (u, z) => iso(r.x + 2 + u, r.y + 0.05, z);
      const sw = Math.min(5, r.w - 4);
      quad(p(0, 34), p(sw, 34), p(sw, 14), p(0, 14), '#2a2d34');
      quad(p(0.1, 33), p(sw - 0.1, 33), p(sw - 0.1, 15), p(0.1, 15), '#e8eef6');
      quad(p(0.4, 30), p(1.6, 30), p(1.6, 22), p(0.4, 22), '#5a8ad8');
      quad(p(1.9, 30), p(sw - 0.5, 30), p(sw - 0.5, 28.5), p(1.9, 28.5), '#9aa8bc');
      quad(p(1.9, 26), p(sw - 0.9, 26), p(sw - 0.9, 24.5), p(1.9, 24.5), '#9aa8bc');
      poly([p(0.5, 22), p(0.9, 26), p(1.2, 24), p(1.5, 28), p(1.5, 22)], '#f0b040');
    }, false);
    plant(w, r.x + 0.55, r.y + 0.55, R, add, true);
    plant(w, r.x + r.w - 0.6, r.y + 0.55, R, add, true);
  }

  function kitchen(w, r, R, add) {
    // Counter with upper cabinets, sink, coffee machine, microwave; fridge; two vending machines;
    // a round table with chairs; a couch; a wall TV.
    const y0 = r.y + 0.05;
    for (let i = 0; i < 4; i++) {
      const cx = r.x + 0.2 + i;
      add(B(cx, y0, 0, 1, 0.8, 15), (t) => {
        box(cx, y0, 0, 1, 0.8, 13.5, '#d9d0bc');
        box(cx, y0, 13.5, 1, 0.8, 1.5, '#5a5f66');
        line(iso(cx + 0.5, y0 + 0.8, 2), iso(cx + 0.5, y0 + 0.8, 12), '#b8ae98');
        if (i === 0) { // coffee machine, steam
          box(cx + 0.15, y0 + 0.15, 15, 0.5, 0.45, 9, '#2a2c32');
          dot(iso(cx + 0.6, y0 + 0.6, 21), 1, 1, '#ff5a4a');
          box(cx + 0.3, y0 + 0.45, 15, 0.16, 0.16, 2.5, '#f2f2f2', false);
          for (let k = 0; k < 3; k++) {
            const ph = ((t / 1400) + k / 3) % 1;
            dot(iso(cx + 0.38, y0 + 0.53, 18 + ph * 10), 1, 1, `rgba(255,255,255,${0.6 * (1 - ph)})`);
          }
        } else if (i === 1) { // sink
          box(cx + 0.2, y0 + 0.15, 14.8, 0.6, 0.5, 0.4, '#a8b0b8', false);
          box(cx + 0.45, y0 + 0.08, 15, 0.08, 0.08, 4, '#c8ccd2', false);
        } else if (i === 2) {
          box(cx + 0.1, y0 + 0.12, 15, 0.8, 0.55, 5.5, '#ecebe6');
          quad(iso(cx + 0.18, y0 + 0.67, 19.5), iso(cx + 0.65, y0 + 0.67, 19.5), iso(cx + 0.65, y0 + 0.67, 16), iso(cx + 0.18, y0 + 0.67, 16), '#2a2c32');
        }
      });
    }
    add(B(r.x + 0.2, r.y, 24, 4, 0.5, 10), () => {
      box(r.x + 0.2, r.y, 26, 4, 0.5, 9, '#d9d0bc');
      for (let i = 1; i < 4; i++) line(iso(r.x + 0.2 + i, r.y + 0.5, 26), iso(r.x + 0.2 + i, r.y + 0.5, 35), '#b8ae98');
    }, false);
    const fx = r.x + 4.4;
    add(B(fx, y0, 0, 0.9, 0.85, 31), () => {
      box(fx, y0, 0, 0.9, 0.85, 31, '#eef0f2');
      line(iso(fx, y0 + 0.85, 19), iso(fx + 0.9, y0 + 0.85, 19), '#b8bcc2');
      for (const [u, z, c] of [[0.2, 25, '#e84a4a'], [0.5, 23, '#4a9ae8'], [0.35, 15, '#f0c040']]) dot(iso(fx + u, y0 + 0.85, z), 2, 2, c);
    });
    for (const [vx, col] of [[r.x + 5.5, '#2f4f8a'], [r.x + 6.6, '#a8322e']]) {
      add(B(vx, y0, 0, 1, 0.85, 31), (t) => {
        box(vx, y0, 0, 1, 0.85, 31, col);
        const p = (u, z) => iso(vx + u, y0 + 0.85, z);
        quad(p(0.1, 28), p(0.7, 28), p(0.7, 9), p(0.1, 9), 'rgba(190,230,255,0.5)');
        for (let k = 0; k < 4; k++) for (let j = 0; j < 3; j++) dot(p(0.16 + j * 0.18, 26 - k * 4.5), 2, 2, ['#f0c040', '#e84a4a', '#4ae88a', '#f08a3a'][(k + j) % 4]);
        quad(p(0.76, 24), p(0.92, 24), p(0.92, 16), p(0.76, 16), '#1a1a1e');
        quad(p(0.1, 7), p(0.7, 7), p(0.7, 4), p(0.1, 4), '#1a1a1e');
      });
      w.lights.push({ x: vx + 0.5, y: y0 + 1.1, r: 30, col: [150, 210, 255], night: 0.45, day: 0 });
    }
    w.spots.push({ x: r.x + 1.6, y: r.y + 1.5, face: 'up', what: 'coffee', zone: r.id }, { x: fx + 0.45, y: r.y + 1.5, face: 'up', what: 'fridge', zone: r.id },
      { x: r.x + 6.1, y: r.y + 1.55, face: 'up', what: 'snack', zone: r.id });
    const tx = r.x + 5.2;
    const ty = r.y + 4.2;
    add(B(tx - 0.6, ty - 0.6, 0, 1.2, 1.2, DESK_H), () => {
      box(tx - 0.08, ty - 0.08, 0, 0.16, 0.16, DESK_H - 2, '#3a3a3a');
      box(tx - 0.6, ty - 0.6, DESK_H - 2, 1.2, 1.2, 2, '#e8e2d4');
      box(tx - 0.2, ty - 0.1, DESK_H, 0.18, 0.18, 2.5, '#d64545', false);
    });
    for (const [cx, cy] of [[tx - 1.1, ty], [tx + 1.1, ty], [tx, ty - 1.1], [tx, ty + 1.1]]) {
      add(B(cx - 0.25, cy - 0.25, 0, 0.5, 0.5, 9), () => { box(cx - 0.25, cy - 0.25, 6, 0.5, 0.5, 2, '#e0a040'); box(cx - 0.03, cy - 0.03, 0, 0.06, 0.06, 6, '#555', false); }, false);
    }
    w.spots.push({ x: tx - 1.1, y: ty, face: 'right', what: 'chat', zone: r.id, sit: true }, { x: tx + 1.1, y: ty, face: 'left', what: 'chat', zone: r.id, sit: true },
      { x: tx, y: ty + 1.1, face: 'up', what: 'chat', zone: r.id, sit: true });
    add(B(r.x + 0.15, r.y + 2.6, 0, 1, 2.6, 15), () => {
      box(r.x + 0.15, r.y + 2.6, 0, 1, 2.6, 7, '#3f6a8a');
      box(r.x + 0.15, r.y + 2.6, 7, 0.28, 2.6, 8, '#355a78');
      box(r.x + 0.15, r.y + 2.45, 7, 1, 0.25, 5, '#355a78');
      box(r.x + 0.15, r.y + 5.05, 7, 1, 0.25, 5, '#355a78');
      box(r.x + 0.45, r.y + 3, 7, 0.4, 0.5, 3, '#e8c040', false);
    });
    w.spots.push({ x: r.x + 0.75, y: r.y + 3.6, face: 'right', what: 'rest', zone: r.id, sit: true });
    plant(w, r.x + r.w - 0.6, r.y + r.d - 0.7, R, add, true);
  }

  // ---------------------------------------------------------------- the open floor
  function furnishBullpen(w, bull, loose, podCols) {
    const R = rng(4242);
    const add = (b, draw, solid = true) => w.items.push({ b, draw, solid });
    w.floors.push({ x: 0, y: bull.y - 2, w: w.W, d: w.D - bull.y + 2, kind: 'tiles', a: '#8796a6' });
    // a corridor runner under the band of rooms
    w.floors.push({ x: 0, y: bull.y - 2, w: w.W, d: 2, kind: 'runner', a: '#6a7486' });
    const fabric = pick(R, FABRIC);
    for (let i = 0; i < loose.length; i += 4) {
      const pod = i / 4;
      const c = pod % podCols;
      const r = Math.floor(pod / podCols);
      const px = bull.x + 1 + c * 6.5;
      const py = bull.y + 1.2 + r * 6.5;
      const members = loose.slice(i, i + 4);
      const zone = { id: 'open', arr: 'pods' };
      members.forEach((s, k) => {
        const dx = (k % 2) * 2.3;
        const north = k < 2;
        desk(w, s, px + dx, north ? py + 1 : py + 2.02, north ? 'S' : 'N', zone, R, add, true);
        w.visits.push({ id: s.id, x: px + dx + (north ? 1.9 : 1.9), y: north ? py + 0.2 : py + 3.9, zone: 'open' });
      });
      // Fabric panels: the divider between the rows, the sides, the middle.
      add(B(px - 0.2, py + 1.93, 0, 4.7, 0.08, 24), () => { box(px - 0.2, py + 1.93, 0, 4.7, 0.08, 22, fabric); box(px - 0.2, py + 1.93, 22, 4.7, 0.08, 1.5, '#5a5f66'); pinned(px, py + 2.01, rng(hash(`p${pod}`))); });
      for (const sx of [px - 0.22, px + 2.18, px + 4.5]) {
        add(B(sx, py + 1, 0, 0.08, 1.95, 20), () => { box(sx, py + 1, 0, 0.08, 1.95, 19, fabric); box(sx, py + 1, 19, 0.08, 1.95, 1.5, '#5a5f66'); });
        add(B(sx, py + 2.05, 0, 0.08, 1.9, 20), () => { box(sx, py + 2.05, 0, 0.08, 1.9, 19, fabric); box(sx, py + 2.05, 19, 0.08, 1.9, 1.5, '#5a5f66'); });
      }
      w.lights.push({ x: px + 2.2, y: py + 2, r: 60, col: [255, 220, 170], night: 0.2, day: 0 });
    }
    // The shared corner: a printer, a cooler, plants, a column of cabinets.
    const ex = bull.x + Math.max(1, bull.w - 3.5);
    const ey = bull.y + bull.d - 1.4;
    if (loose.length) {
      printer(w, bull.x + 1, ey, add);
      w.spots.push({ x: bull.x + 1.5, y: ey + 1.05, face: 'up', what: 'print', zone: 'open' });
    }
    cooler(w, ex, ey + 0.4, add);
    w.spots.push({ x: ex - 0.75, y: ey + 0.5, face: 'right', what: 'water', zone: 'open' });
    plant(w, ex + 1.2, ey + 0.5, R, add, true);
    if (!loose.length) {
      // Nobody on the open floor: a lounge.
      add(B(bull.x + 2, bull.y + 1.5, 0, 2.6, 1, 15), () => {
        box(bull.x + 2, bull.y + 1.5, 0, 2.6, 1, 7, '#6a8a5a');
        box(bull.x + 2, bull.y + 1.5, 7, 2.6, 0.28, 8, '#5a7a4a');
      });
      w.spots.push({ x: bull.x + 3.3, y: bull.y + 2.1, face: 'down', what: 'rest', zone: 'open', sit: true });
    }
  }

  function pinned(px, y, R) {
    for (let k = 0; k < 5; k++) {
      const u = px + 0.2 + R() * 4;
      const z = 12 + R() * 7;
      quad(iso(u, y, z + 3), iso(u + 0.22, y, z + 3), iso(u + 0.22, y, z), iso(u, y, z), pick(R, ['#fff7a0', '#ffffff', '#ffd0dc', '#bfefff', '#d0ffc0']));
    }
  }

  // ---------------------------------------------------------------- the reception
  function furnishReception(w, rec) {
    const R = rng(99);
    const add = (b, draw, solid = true) => w.items.push({ b, draw, solid });
    w.floors.push({ x: rec.x, y: rec.y, w: rec.w, d: rec.d + 1, kind: 'marble', a: '#d8d2c6' });
    // The logo wall behind the desk.
    const lx = rec.x + 2;
    const ly = rec.y + 1;
    add(B(lx, ly, 0, 6, 0.3, 30), () => {
      box(lx, ly, 0, 6, 0.3, 30, '#2f4a5a');
      box(lx, ly, 30, 6, 0.3, 1.5, '#c8a24a');
    });
    w.logo = { x: lx, y: ly + 0.3, w: 6 };
    // The desk: a counter with a raised front.
    const dx = rec.x + 3;
    const dy = rec.y + 3;
    add(B(dx, dy, 0, 4, 1, 18), () => {
      box(dx, dy, 0, 4, 1, DESK_H, '#e8e2d4');
      box(dx, dy + 0.75, 0, 4, 0.25, 18, '#b8834e');
      box(dx - 0.05, dy + 0.7, 18, 4.1, 0.35, 1.2, '#ece6d8');
      box(dx + 0.6, dy + 0.15, DESK_H, 0.9, 0.15, 9, '#3a3f49');
      box(dx + 2.9, dy + 0.75, 19.2, 0.18, 0.18, 1.2, '#c8a24a', false);
      box(dx + 3.3, dy + 0.3, DESK_H, 0.4, 0.3, 4, '#3f9a4a');
    });
    // Waiting area by the window: chairs and a table with magazines.
    const wx = rec.x + rec.w - 2.2;
    for (let i = 0; i < 3; i++) {
      const cy = rec.y + 4.6 + i * 0.9;
      add(B(wx, cy, 0, 0.7, 0.7, 16), () => { box(wx, cy, 0, 0.7, 0.7, 7, '#8a3a3a'); box(wx + 0.55, cy, 7, 0.15, 0.7, 9, '#7a3030'); });
    }
    add(B(wx - 1.1, rec.y + 5, 0, 0.8, 1.2, 8), () => {
      box(wx - 1.1, rec.y + 5, 0, 0.8, 1.2, 7, '#6a4228');
      box(wx - 1, rec.y + 5.2, 7, 0.35, 0.45, 0.5, '#4a8ad8', false);
      box(wx - 0.85, rec.y + 5.75, 7, 0.35, 0.4, 0.5, '#e8b030', false);
    });
    plant(w, rec.x + 0.7, rec.y + 0.7, R, add, true);
    plant(w, rec.x + rec.w - 0.6, rec.y + 0.7, R, add, true);
    w.spots.push({ x: dx + 2, y: dy + 1.6, face: 'up', what: 'chat', zone: 'reception' }, { x: wx + 0.35, y: rec.y + 4.95, face: 'left', what: 'rest', zone: 'reception', sit: true });
    w.lights.push({ x: lx + 3, y: ly + 1.5, r: 50, col: [255, 210, 140], night: 0.3, day: 0.05 });
  }

  // ================================================================ draw order
  // Back to front by the boxes: for two items whose pictures overlap, the one that is behind along x, y or z
  // (in that order) goes first; the rest follow their depth. Kahn's sort, nearest first among the free ones.
  function prep(it) {
    const b = it.b;
    it.depth = (b.x0 + b.x1) / 2 + (b.y0 + b.y1) / 2 + (b.z0 + b.z1) * 0.001;
    it.sx0 = (b.x0 - b.y1) * HW;
    it.sx1 = (b.x1 - b.y0) * HW;
    it.sy0 = (b.x0 + b.y0) * HH - b.z1;
    it.sy1 = (b.x1 + b.y1) * HH - b.z0;
    return it;
  }
  const overlaps = (a, b) => a.sx0 < b.sx1 && b.sx0 < a.sx1 && a.sy0 < b.sy1 && b.sy0 < a.sy1;
  function behind(a, b) {
    const A = a.b;
    const C = b.b;
    const e = 1e-4;
    if (A.x1 <= C.x0 + e) return true;
    if (C.x1 <= A.x0 + e) return false;
    if (A.y1 <= C.y0 + e) return true;
    if (C.y1 <= A.y0 + e) return false;
    if (A.z1 <= C.z0 + e) return true;
    if (C.z1 <= A.z0 + e) return false;
    return a.depth < b.depth;
  }
  function order(items) {
    const n = items.length;
    items.forEach(prep);
    const next = Array.from({ length: n }, () => []);
    const indeg = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (!overlaps(items[i], items[j])) continue;
        if (behind(items[i], items[j])) { next[i].push(j); indeg[j]++; } else { next[j].push(i); indeg[i]++; }
      }
    }
    const out = [];
    const done = new Uint8Array(n);
    const heap = [];
    const push = (i) => { heap.push(i); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (items[heap[p]].depth <= items[heap[k]].depth) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; } };
    const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let k = 0; for (;;) { const l = 2 * k + 1; const r = l + 1; let m = k; if (l < heap.length && items[heap[l]].depth < items[heap[m]].depth) m = l; if (r < heap.length && items[heap[r]].depth < items[heap[m]].depth) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m; } } return top; };
    for (let i = 0; i < n; i++) if (!indeg[i]) push(i);
    while (out.length < n) {
      let i;
      if (heap.length) i = pop();
      else { // a cycle: take the nearest left
        i = -1;
        for (let k = 0; k < n; k++) if (!done[k] && (i < 0 || items[k].depth < items[i].depth)) i = k;
      }
      if (done[i]) continue;
      done[i] = 1;
      out.push(items[i]);
      for (const j of next[i]) if (--indeg[j] === 0 && !done[j]) push(j);
    }
    return out;
  }
  // A moving thing goes after everything that must be behind it and before what must be in front of it.
  function insert(list, it) {
    prep(it);
    let lo = -1;
    let hi = list.length;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!overlaps(o, it)) continue;
      if (behind(o, it)) lo = i;
      else if (hi === list.length) hi = i;
    }
    list.splice(lo + 1, 0, it);
  }

  // ================================================================ walking: a grid of quarter tiles, A*
  const G = 4; // cells per tile
  function grid(w) {
    const GW = Math.ceil(w.W * G);
    const GD = Math.ceil(w.D * G);
    const blocked = new Uint8Array(GW * GD);
    const e = 0.15;
    for (const it of w.items) {
      if (!it.solid) continue;
      const b = it.b;
      const i0 = Math.max(0, Math.floor((b.x0 - e) * G));
      const i1 = Math.min(GW - 1, Math.floor((b.x1 + e) * G));
      const j0 = Math.max(0, Math.floor((b.y0 - e) * G));
      const j1 = Math.min(GD - 1, Math.floor((b.y1 + e) * G));
      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          const cx = (i + 0.5) / G;
          const cy = (j + 0.5) / G;
          if (cx > b.x0 - e && cx < b.x1 + e && cy > b.y0 - e && cy < b.y1 + e) blocked[j * GW + i] = 1;
        }
      }
    }
    return { GW, GD, blocked };
  }
  const cellOf = (g, x, y) => [Math.max(0, Math.min(g.GW - 1, Math.floor(x * G))), Math.max(0, Math.min(g.GD - 1, Math.floor(y * G)))];
  function free(g, i, j) { return i >= 0 && j >= 0 && i < g.GW && j < g.GD && !g.blocked[j * g.GW + i]; }
  function nearestFree(g, i, j) {
    if (free(g, i, j)) return [i, j];
    for (let r = 1; r < 12; r++) {
      for (let di = -r; di <= r; di++) for (let dj = -r; dj <= r; dj++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
        if (free(g, i + di, j + dj)) return [i + di, j + dj];
      }
    }
    return [i, j];
  }
  function sightLine(g, a, b) {
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.ceil(d / 0.08);
    for (let k = 1; k < n; k++) {
      const x = a.x + ((b.x - a.x) * k) / n;
      const y = a.y + ((b.y - a.y) * k) / n;
      const [i, j] = cellOf(g, x, y);
      if (!free(g, i, j)) return false;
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
    const start = sj * g.GW + si;
    const goal = gj * g.GW + gi;
    cost[start] = 0;
    const hk = [];
    const hv = [];
    const push = (k, v) => {
      hk.push(k); hv.push(v);
      let c = hk.length - 1;
      while (c > 0) {
        const p = (c - 1) >> 1;
        if (hv[p] <= hv[c]) break;
        [hk[p], hk[c]] = [hk[c], hk[p]]; [hv[p], hv[c]] = [hv[c], hv[p]];
        c = p;
      }
    };
    const pop = () => {
      const k = hk[0];
      const lk = hk.pop();
      const lv = hv.pop();
      if (hk.length) {
        hk[0] = lk; hv[0] = lv;
        let c = 0;
        for (;;) {
          const l = 2 * c + 1;
          const r = l + 1;
          let m = c;
          if (l < hk.length && hv[l] < hv[m]) m = l;
          if (r < hk.length && hv[r] < hv[m]) m = r;
          if (m === c) break;
          [hk[m], hk[c]] = [hk[c], hk[m]]; [hv[m], hv[c]] = [hv[c], hv[m]];
          c = m;
        }
      }
      return k;
    };
    const h = (k) => Math.hypot((k % g.GW) - gi, Math.floor(k / g.GW) - gj);
    push(start, 0);
    const closed = new Uint8Array(N);
    let found = false;
    while (hk.length) {
      const k = pop();
      if (closed[k]) continue;
      closed[k] = 1;
      if (k === goal) { found = true; break; }
      const i = k % g.GW;
      const j = Math.floor(k / g.GW);
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const ni = i + di;
        const nj = j + dj;
        if (!free(g, ni, nj)) continue;
        if (di && dj && (!free(g, i + di, j) || !free(g, i, j + dj))) continue;
        const nk = nj * g.GW + ni;
        const c = cost[k] + (di && dj ? 1.414 : 1);
        if (c < cost[nk]) { cost[nk] = c; prev[nk] = k; push(nk, c + h(nk)); }
      }
    }
    if (!found) return [{ x: to.x, y: to.y }];
    const cells = [];
    for (let k = goal; k !== -1; k = prev[k]) cells.push({ x: ((k % g.GW) + 0.5) / G, y: (Math.floor(k / g.GW) + 0.5) / G });
    cells.reverse();
    // Straighten: keep a point only when the next one cannot be seen from the last kept.
    const pts = [{ x: from.x, y: from.y }, ...cells.slice(1, -1), { x: to.x, y: to.y }];
    const out = [];
    let a = pts[0];
    for (let k = 1; k < pts.length - 1; k++) {
      if (!sightLine(g, a, pts[k + 1])) { out.push(pts[k]); a = pts[k]; }
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  // ================================================================ people
  function personFor(s) {
    let p = people.get(s.id);
    const seat = world.seats.get(s.id);
    if (!p) {
      p = { id: s.id, look: lookOf(s.id), x: seat.x, y: seat.y, mode: 'sit', path: [], nextTrip: Date.now() + 15000 + Math.random() * 60000, wait: 0, cup: false, phase: Math.random() * 10 };
      people.set(s.id, p);
    }
    p.s = s;
    if (p.seat !== seat) {
      p.seat = seat;
      p.x = seat.x;
      p.y = seat.y;
      p.mode = 'sit';
      p.path = [];
    }
    return p;
  }

  function think(p, now) {
    const st = statusOf(p.s, now);
    p.status = st;
    const seat = p.seat;
    if (st === 'gone') { p.mode = 'gone'; p.path = []; p.x = seat.x; p.y = seat.y; return; }
    if (p.mode === 'gone') { p.mode = 'sit'; p.x = seat.x; p.y = seat.y; }
    if (st === 'working' && p.mode !== 'sit' && p.mode !== 'return') goBack(p);
    if (p.mode === 'sit' && st === 'idle' && now > p.nextTrip && !(selected && selected.id === p.id)) {
      const roll = Math.random();
      let spot = null;
      if (roll < 0.25 && world.visits.length > 1) {
        const v = world.visits[Math.floor(Math.random() * world.visits.length)];
        if (v.id !== p.id) spot = { x: v.x, y: v.y, face: 'down', what: 'chat' };
      }
      if (!spot) {
        const near = world.spots.filter((s) => s.zone === (seat.zone.id || 'open'));
        const pool = roll < 0.55 && near.length ? near : world.spots;
        spot = pool[Math.floor(Math.random() * pool.length)];
      }
      if (spot && !occupied(spot, p)) {
        p.path = findPath(p, spot);
        p.mode = 'trip';
        p.goal = spot;
      }
      p.nextTrip = now + 40000 + Math.random() * 110000;
    }
    if (p.mode === 'stay' && now > p.wait) {
      p.cup = /coffee|water|fridge|snack/.test(p.goal.what);
      goBack(p);
    }
  }
  function goBack(p) {
    p.path = findPath(p, p.seat);
    p.mode = 'return';
  }
  function occupied(spot, me) {
    for (const p of people.values()) if (p !== me && p.goal === spot && (p.mode === 'trip' || p.mode === 'stay')) return true;
    return false;
  }

  function walk(p, dt) {
    if (!p.path.length) return;
    let left = SPEED * dt;
    while (left > 0 && p.path.length) {
      const t = p.path[0];
      const dx = t.x - p.x;
      const dy = t.y - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 1e-6) p.dir = { dx, dy };
      if (dist <= left) { p.x = t.x; p.y = t.y; left -= dist; p.path.shift(); } else { p.x += (dx / dist) * left; p.y += (dy / dist) * left; left = 0; }
    }
    if (!p.path.length) {
      if (p.mode === 'trip') {
        p.mode = 'stay';
        const long = p.goal.what === 'meeting' || p.goal.what === 'rest';
        p.wait = Date.now() + (long ? 12000 + Math.random() * 20000 : 4000 + Math.random() * 7000);
        p.dir = faceDir(p.goal.face);
      } else if (p.mode === 'return') {
        p.mode = 'sit';
        p.x = p.seat.x;
        p.y = p.seat.y;
      }
    }
  }
  const faceDir = (f) => ({ up: { dx: -0.7, dy: -0.7 }, left: { dx: -1, dy: 0.2 }, right: { dx: 1, dy: -0.2 }, down: { dx: 0.7, dy: 0.7 } }[f] || { dx: 0.7, dy: 0.7 });

  // How a person shows: sprite, where it is anchored, and the box it takes for ordering.
  function personItems(p, t) {
    if (p.mode === 'gone') return [];
    const L = p.look;
    const out = [];
    if (p.mode === 'sit' || (p.mode === 'stay' && p.goal && p.goal.sit)) {
      const seated = p.mode === 'sit';
      const face = seated ? p.seat.face : (p.dir && p.dir.dx + p.dir.dy < 0 ? 'N' : 'S');
      const view = face === 'S' ? 'front' : 'back';
      const st = p.status;
      const pose = !seated ? 'sit' : st === 'asleep' ? 'sleep' : st === 'working' ? 'type' : 'sit';
      const k = Math.floor(t / 120 + p.phase);
      const bob = st === 'working' && view === 'back' ? (k % 2) : 0;
      out.push({ b: B(p.x - 0.2, p.y - 0.2, SEAT_Z, 0.4, 0.4, 20), draw: () => {
        drawSprite(sprite(L, pose, view, !seated && p.dir && p.dir.dx - p.dir.dy > 0), p.x, p.y, SEAT_Z - bob);
        if (seated && st === 'idle' && p.cup && view === 'front') { const a = iso(p.x, p.y, SEAT_Z + 7); dot({ X: a.X + 5, Y: a.Y }, 3, 3, '#f4f4f4'); dot({ X: a.X + 5, Y: a.Y }, 3, 1, '#c8c0b0'); }
      } });
      if (seated && st === 'working' && view === 'front') {
        // Hands on the keyboard, tapping.
        const kb = p.seat.kb;
        out.push({ b: B(kb.x, kb.y, DESK_H, 0.9, 0.22, 3), draw: () => {
          const a = iso(kb.x + 0.25, kb.y + 0.1, DESK_H + 1 + (k % 2));
          const b = iso(kb.x + 0.65, kb.y + 0.1, DESK_H + 1 + ((k + 1) % 2));
          for (const q of [a, b]) { dot({ X: q.X - 1, Y: q.Y - 1 }, 4, 3, OUT); dot(q, 2, 1, L.skin); }
        } });
      }
      return out;
    }
    const moving = p.path.length > 0;
    const dir = p.dir || { dx: 0.7, dy: 0.7 };
    const sx = dir.dx - dir.dy;
    const sy = dir.dx + dir.dy;
    const view = sy >= -0.05 ? 'front' : 'back';
    const flip = view === 'front' ? sx > 0.05 : sx > 0.05;
    const step = moving ? Math.floor(t / 130 + p.phase) % 4 : 0;
    const pose = step === 1 ? 'walk1' : step === 3 ? 'walk3' : 'stand';
    out.push({ b: B(p.x - 0.2, p.y - 0.2, 0, 0.4, 0.4, 30), draw: () => {
      const a = iso(p.x, p.y, 0);
      ctx.fillStyle = 'rgba(20,16,30,0.22)';
      ctx.beginPath(); ctx.ellipse(a.X, a.Y, 6, 2.6, 0, 0, Math.PI * 2); ctx.fill();
      drawSprite(sprite(L, pose, view, flip), p.x, p.y, (step % 2 ? 1 : 0));
      if (p.cup && p.mode === 'return') { const c = iso(p.x, p.y, 12); dot({ X: c.X + (flip ? -8 : 5), Y: c.Y }, 3, 3, '#f4f4f4'); }
    } });
    return out;
  }
  function drawSprite(c, x, y, z) {
    const a = iso(x, y, z);
    ctx.drawImage(c, Math.round(a.X - 8), Math.round(a.Y - c.height));
  }

  // ================================================================ sky and light
  function skyColors() {
    const h = sky === 'day' ? 13 : sky === 'night' ? 23 : new Date().getHours() + new Date().getMinutes() / 60;
    const keys = [
      [0, '#0b1430', '#18204a', 0.4], [5, '#1a2245', '#3a3560', 0.36], [6.5, '#f0a07a', '#f6cf9a', 0.12],
      [8, '#8ec5ff', '#d4ecff', 0], [17, '#8ec5ff', '#d4ecff', 0], [18.5, '#f08a5d', '#f8c27a', 0.1],
      [19.5, '#3a2f5c', '#6a4878', 0.28], [21, '#0b1430', '#18204a', 0.4], [24, '#0b1430', '#18204a', 0.4],
    ];
    let i = 0;
    while (i < keys.length - 2 && h >= keys[i + 1][0]) i++;
    const [h0, t0, b0, d0] = keys[i];
    const [h1, t1, b1, d1] = keys[i + 1];
    const f = Math.max(0, Math.min(1, (h - h0) / (h1 - h0 || 1)));
    const dark = d0 + (d1 - d0) * f;
    const sunny = h >= 7 && h <= 18.5 ? Math.min(1, Math.min(h - 7, 18.5 - h)) : 0;
    const warm = h < 9.5 || h > 16.5;
    return { top: mix(t0, t1, f), bottom: mix(b0, b1, f), dark, stars: dark > 0.35, city: dark > 0.3 ? '#2a3050' : '#a9bacd', sunny, warm };
  }

  // ================================================================ screen and camera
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
    motes = [];
    if (first || !userMoved) fit();
  }

  function bounds() {
    const a = iso(0, world.D + 1);
    const b = iso(world.W + 1, 0);
    const c = iso(world.W + 1, world.D + 1);
    return { minX: a.X, maxX: b.X, minY: -WALL_H - 14, maxY: c.Y + 10 };
  }
  function fit() {
    if (!world) return;
    const { minX, maxX, minY, maxY } = bounds();
    cam.x = (minX + maxX) / 2;
    cam.y = (minY + maxY) / 2;
    const w = root.clientWidth;
    const h = root.clientHeight - 70;
    let best = 0;
    for (let i = 0; i < LEVELS.length; i++) {
      const s = LEVELS[i][0] * LEVELS[i][1];
      if ((maxX - minX) * s <= w * 0.97 && (maxY - minY) * s <= h * 0.97) best = i;
    }
    level = best;
    floorCache = null;
    resize();
  }

  // ================================================================ the floor image (once per plan and zoom)
  function floors() {
    const z = Z();
    if (floorCache && floorCache.z === z) return floorCache;
    const { W, D } = world;
    const a = iso(0, D + 1);
    const b = iso(W + 1, 0);
    const c = iso(W + 1, D + 1);
    const top = iso(0, 0);
    const pad = 4;
    const cw = Math.ceil((b.X - a.X) * z) + pad * 2;
    const ch = Math.ceil((c.Y - top.Y + 12) * z) + pad * 2;
    const can = document.createElement('canvas');
    can.width = cw;
    can.height = ch;
    const g = can.getContext('2d');
    const save = ctx;
    ctx = g;
    g.setTransform(z, 0, 0, z, -a.X * z + pad, -top.Y * z + pad);
    box(-0.3, -0.3, -10, W + 0.5, D + 0.5, 10, '#5d5a54', false);
    const tile = (x, y, col) => poly([iso(x, y), iso(x + 1, y), iso(x + 1, y + 1), iso(x, y + 1)], col);
    for (const f of world.floors) {
      for (let x = Math.floor(f.x); x < f.x + f.w; x++) {
        for (let y = Math.floor(f.y); y < f.y + f.d; y++) {
          const n = hash(`${x}:${y}`);
          if (f.kind === 'rug') continue;
          if (f.kind === 'checker') tile(x, y, (x + y) & 1 ? f.a : tone(f.b, 0.55));
          else if (f.kind === 'wood') {
            tile(x, y, tone(f.a, ((n % 5) - 2) * 0.025));
            for (let k = 1; k < 4; k++) line(iso(x, y + k / 4), iso(x + 1, y + k / 4), tone(f.a, -0.12));
          } else if (f.kind === 'tiles') tile(x, y, tone(f.a, ((x >> 1) + (y >> 1)) & 1 ? 0.04 : -0.02));
          else if (f.kind === 'marble') {
            tile(x, y, (x + y) & 1 ? f.a : tone(f.a, -0.06));
            if (n % 4 === 0) line(iso(x + 0.2, y + 0.3), iso(x + 0.7, y + 0.6), tone(f.a, -0.12));
          } else if (f.kind === 'runner') tile(x, y, tone(f.a, (n % 3 === 0) ? 0.03 : 0));
          else {
            tile(x, y, tone(f.a, ((n % 5) - 2) * 0.02));
            if (n % 3 === 0) dot(iso(x + 0.5, y + 0.4), 1, 1, tone(f.a, 0.12));
            if (n % 5 === 0) dot(iso(x + 0.3, y + 0.7), 1, 1, tone(f.a, -0.14));
          }
        }
      }
      if (f.kind === 'rug') {
        poly([iso(f.x, f.y), iso(f.x + f.w, f.y), iso(f.x + f.w, f.y + f.d), iso(f.x, f.y + f.d)], f.a);
        poly([iso(f.x + 0.2, f.y + 0.2), iso(f.x + f.w - 0.2, f.y + 0.2), iso(f.x + f.w - 0.2, f.y + f.d - 0.2), iso(f.x + 0.2, f.y + f.d - 0.2)], tone(f.a, 0.15));
        poly([iso(f.x + 0.4, f.y + 0.4), iso(f.x + f.w - 0.4, f.y + 0.4), iso(f.x + f.w - 0.4, f.y + f.d - 0.4), iso(f.x + 0.4, f.y + f.d - 0.4)], f.a);
      }
    }
    // Darker where the floor meets the back walls.
    for (let x = 0; x < W; x++) poly([iso(x, 0), iso(x + 1, 0), iso(x + 1, 0.45), iso(x, 0.45)], 'rgba(30,20,10,0.12)');
    for (let y = 0; y < D; y++) poly([iso(0, y), iso(0.45, y), iso(0.45, y + 1), iso(0, y + 1)], 'rgba(30,20,10,0.12)');
    // Shadows of the furniture, cast to the front right.
    for (const it of world.items) {
      const b0 = it.b;
      if (b0.z0 > 1 || b0.z1 < 4 || b0.x1 - b0.x0 < 0.15 || b0.y1 - b0.y0 < 0.15) continue;
      const s = Math.min(0.5, (b0.z1 - b0.z0) / 40);
      poly([iso(b0.x0 + 0.05, b0.y1), iso(b0.x1 + s, b0.y1 + s * 0.4), iso(b0.x1 + s, b0.y0 + s * 0.6), iso(b0.x1, b0.y0)], 'rgba(30,20,40,0.13)');
      poly([iso(b0.x0, b0.y1), iso(b0.x0 + s * 0.6, b0.y1 + s), iso(b0.x1 + s, b0.y1 + s), iso(b0.x1, b0.y1)], 'rgba(30,20,40,0.13)');
    }
    // Door mats.
    for (const sg of world.signs) poly([iso(sg.x - 0.45, sg.y + 0.1), iso(sg.x + 0.45, sg.y + 0.1), iso(sg.x + 0.45, sg.y + 0.7), iso(sg.x - 0.45, sg.y + 0.7)], '#4a4740');
    ctx = save;
    floorCache = { z, can, X: a.X - pad / z, Y: top.Y - pad / z };
    return floorCache;
  }

  // ================================================================ frame
  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (now - lastFrame < 30) return;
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
    const s = skyColors();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, mix('#1b2030', s.top, 0.15));
    bg.addColorStop(1, '#141820');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    const T = () => ctx.setTransform(z, 0, 0, z, Math.round(W / 2 - cam.x * z), Math.round(H / 2 - cam.y * z));
    T();
    const f = floors();
    ctx.drawImage(f.can, f.X, f.Y, f.can.width / z, f.can.height / z);

    // Sun through the windows: warm patches on the floor, dust floating in them.
    if (s.sunny > 0.05) {
      ctx.globalCompositeOperation = 'lighter';
      const a = 0.1 * s.sunny;
      const col = s.warm ? `rgba(255,190,120,${a})` : `rgba(255,236,190,${a})`;
      for (const wn of world.windows) {
        if (wn.face === 'x') poly([iso(wn.u0, 0), iso(wn.u1, 0), iso(wn.u1 + 1.4, 2.6), iso(wn.u0 + 1.4, 2.6)], col);
        else poly([iso(0, wn.u0), iso(0, wn.u1), iso(2.6, wn.u1 + 1.2), iso(2.6, wn.u0 + 1.2)], col);
      }
      ctx.globalCompositeOperation = 'source-over';
      if (motes.length < 40 && world.windows.length) {
        const wn = world.windows[Math.floor(Math.random() * world.windows.length)];
        const u = wn.u0 + Math.random() * (wn.u1 - wn.u0);
        const d = Math.random() * 2;
        motes.push(wn.face === 'x' ? { x: u + d * 0.55, y: d, z: 6 + Math.random() * 20, born: t } : { x: d, y: u + d * 0.45, z: 6 + Math.random() * 20, born: t });
      }
      motes = motes.filter((m) => t - m.born < 6000);
      for (const m of motes) {
        const age = (t - m.born) / 6000;
        const q = iso(m.x + age * 0.3, m.y + Math.sin(age * 6 + m.z) * 0.1, m.z + age * 4);
        dot(q, 1, 1, `rgba(255,244,210,${0.55 * Math.sin(age * Math.PI) * s.sunny})`);
      }
    }

    const list = world.items.slice();
    const moving = [...people.values()].sort((a, b) => a.x + a.y - (b.x + b.y));
    for (const p of moving) for (const it of personItems(p, t)) insert(list, it);
    for (const p of [selected, hover]) {
      if (!p) continue;
      const q = people.get(p.id);
      if (q && q.mode !== 'gone') {
        const a = iso(q.x, q.y, 0);
        ctx.strokeStyle = p === selected ? '#ffd84a' : 'rgba(255,255,255,0.7)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.ellipse(a.X, a.Y, 9, 4.5, 0, 0, Math.PI * 2); ctx.stroke();
      }
    }
    for (const it of list) it.draw(t);

    // Night: darker, with ceiling lights, screens and machines glowing; by day a faint warmth.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (s.dark > 0.02) {
      ctx.fillStyle = `rgba(14,16,44,${s.dark})`;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.globalCompositeOperation = 'lighter';
    T();
    for (const l of world.lights) {
      const k = l.day + (l.night - l.day) * Math.min(1, s.dark * 2);
      if (k < 0.01) continue;
      const c = iso(l.x, l.y, 0);
      glowAt(c.X, c.Y, l.r, `rgba(${l.col[0]},${l.col[1]},${l.col[2]},${k})`);
    }
    for (const p of people.values()) {
      if (p.status === 'gone') continue;
      const m = p.seat.mon;
      const c = iso(m.x + 0.5, m.y + (p.seat.face === 'N' ? 0.5 : -0.3), DESK_H + 6);
      const k = 0.08 + s.dark * 0.5;
      glowAt(c.X, c.Y, 20, p.status === 'working' ? `rgba(80,255,150,${k})` : `rgba(90,140,255,${k * 0.7})`);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // Vignette.
    const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(5,6,12,0.45)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
    overlay(t, s);
    placeBalloon();
  }

  function glowAt(x, y, r, col) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, col);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r * 0.6, r * 2, r * 1.2);
  }

  // Signs, the logo, code rising from busy screens, chatter, Zs, names: sharp, on the top canvas.
  function overlay(t, s) {
    const dpr = window.devicePixelRatio || 1;
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, ov.width, ov.height);
    const E = P() * Z();
    const vw = root.clientWidth;
    const vh = root.clientHeight;
    const onScreen = (q) => q.x > -200 && q.y > -100 && q.x < vw + 200 && q.y < vh + 100;

    // The logo on the reception wall, painted along the wall.
    if (world.logo) {
      const lg = world.logo;
      const o = toCss(iso(lg.x, lg.y, 24).X, iso(lg.x, lg.y, 24).Y);
      octx.setTransform(dpr * E, dpr * E * 0.5, 0, dpr * E, o.x * dpr, o.y * dpr);
      octx.font = '700 7px system-ui, sans-serif';
      octx.textBaseline = 'top';
      octx.fillStyle = '#f2d27a';
      const label = 'AGENT WAREHOUSE';
      const tw = octx.measureText(label).width;
      octx.fillText(label, (lg.w * HW - tw) / 2, 0);
      octx.font = '500 3.6px system-ui, sans-serif';
      octx.fillStyle = 'rgba(232,236,240,0.8)';
      const sub = 'terminals · agents · coffee';
      octx.fillText(sub, (lg.w * HW - octx.measureText(sub).width) / 2, 9);
    }
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Room signs over the doors; small when far away, and never on top of each other.
    octx.textBaseline = 'middle';
    const placed = [];
    const small = E < 1.2;
    for (const sg of world.signs) {
      sg.box = null;
      const r = sg.room;
      const a = iso(sg.x, sg.y, sg.z);
      const q = toCss(a.X, a.Y);
      if (!onScreen(q)) continue;
      const working = r.members.filter((m) => people.get(m.id)?.status === 'working').length;
      const title = r.name;
      const sub = r.kind === 'kitchen' ? 'coffee · snacks' : r.kind === 'conference' ? 'meetings' : `${r.members.length} ${r.members.length === 1 ? 'person' : 'people'}${working ? ` · ${working} working` : ''}`;
      octx.font = small ? '600 10px system-ui, sans-serif' : '600 12px system-ui, sans-serif';
      const w1 = octx.measureText(title).width;
      octx.font = '11px system-ui, sans-serif';
      const w2 = small ? 0 : octx.measureText(sub).width;
      const bw = Math.max(w1, w2) + (small ? 14 : 20);
      const bh = small ? 18 : 34;
      const x = q.x - bw / 2;
      let y = q.y - bh - 4;
      for (let k = 0; k < 6; k++) {
        const hit = placed.find((o) => x < o.x + o.w + 2 && o.x < x + bw + 2 && y < o.y + o.h + 2 && o.y < y + bh + 2);
        if (!hit) break;
        y = hit.y - bh - 3;
      }
      placed.push({ x, y, w: bw, h: bh });
      octx.fillStyle = 'rgba(24,28,38,0.88)';
      roundRect(octx, x, y, bw, bh, small ? 5 : 7);
      octx.fill();
      if (y + bh <= q.y - 3) {
        octx.beginPath();
        octx.moveTo(q.x - 4, y + bh); octx.lineTo(q.x + 4, y + bh); octx.lineTo(q.x, Math.min(q.y, y + bh + 5)); octx.closePath(); octx.fill();
      }
      octx.fillStyle = r.kind === 'kitchen' ? '#f2c46b' : r.kind === 'conference' ? '#c9a6ff' : working ? '#5fe08f' : '#9fc6ff';
      octx.fillRect(x, y + (small ? 4 : 7), 3, bh - (small ? 8 : 14));
      octx.font = small ? '600 10px system-ui, sans-serif' : '600 12px system-ui, sans-serif';
      octx.fillStyle = '#f3f1ea';
      octx.fillText(title, x + (small ? 8 : 11), y + (small ? bh / 2 : 11));
      if (!small) {
        octx.font = '11px system-ui, sans-serif';
        octx.fillStyle = working ? '#7ee2a4' : '#a7b0bd';
        octx.fillText(sub, x + 11, y + 25);
      }
      sg.box = { x, y, w: bw, h: bh };
    }

    // Code from busy screens.
    for (const p of people.values()) {
      if (E >= 1.5 && p.status === 'working' && p.mode === 'sit' && Math.random() < 0.3) {
        const m = p.seat.mon;
        const c = iso(m.x + 0.5, m.y, DESK_H + 13);
        particles.push({ X: c.X + (Math.random() - 0.5) * 12, Y: c.Y, born: t, g: pick(Math.random, ['{', '}', '<', '>', '/', ';', '=', '(', ')', '0', '1', '$', '#', '*', '[', ']', '=>', '&&', 'fn', '::']), c: Math.random() < 0.7 ? '#7dffae' : '#9fd0ff' });
      }
    }
    particles = particles.filter((q) => t - q.born < 1400);
    octx.textAlign = 'center';
    for (const q of particles) {
      const age = (t - q.born) / 1400;
      const c = toCss(q.X, q.Y - age * 22);
      if (!onScreen(c)) continue;
      octx.globalAlpha = Math.max(0, 1 - age) * 0.85;
      octx.font = `600 ${Math.max(8, 3.5 * E)}px ui-monospace, monospace`;
      octx.fillStyle = q.c;
      octx.fillText(q.g, c.x, c.y);
    }
    octx.globalAlpha = 1;

    const showNames = E >= 2;
    for (const p of people.values()) {
      const sitting = p.mode === 'sit' || p.mode === 'gone' || (p.mode === 'stay' && p.goal && p.goal.sit);
      const A = iso(p.x, p.y, sitting ? SEAT_Z + 23 : 33);
      const c = toCss(A.X, A.Y);
      if (!onScreen(c)) continue;
      const focus = (hover && hover.id === p.id) || (selected && selected.id === p.id);
      if (p.status === 'asleep' && p.mode === 'sit') {
        octx.font = `700 ${Math.max(9, 3.5 * E)}px system-ui, sans-serif`;
        for (let k = 0; k < 3; k++) {
          const ph = ((t / 1600) + k / 3) % 1;
          octx.globalAlpha = 1 - ph;
          octx.fillStyle = '#cfd8ff';
          octx.fillText('z', c.x + 6 + ph * 10 + k * 2, c.y + 10 - ph * 18);
        }
        octx.globalAlpha = 1;
      }
      if (p.mode === 'stay' && E >= 1.5) {
        // A little bubble over people chatting at the cooler, in a meeting or at a desk.
        const what = p.goal.what;
        const icon = what === 'coffee' ? '☕' : what === 'print' ? '▤' : what === 'snack' || what === 'fridge' ? '◍' : '…';
        const bx = c.x + 10;
        const by = c.y - 14 - Math.sin(t / 300 + p.phase) * 1.5;
        octx.fillStyle = 'rgba(255,255,255,0.95)';
        roundRect(octx, bx - 11, by - 8, 22, 15, 6);
        octx.fill();
        octx.beginPath(); octx.moveTo(bx - 6, by + 7); octx.lineTo(bx - 9, by + 11); octx.lineTo(bx - 2, by + 7); octx.fill();
        octx.fillStyle = '#2a2f3a';
        octx.font = '700 11px system-ui, sans-serif';
        if (icon === '…') { for (let k = 0; k < 3; k++) { const on = Math.floor(t / 250 + p.phase) % 4 > k; octx.globalAlpha = on ? 1 : 0.3; octx.fillRect(bx - 6 + k * 5, by - 1, 2.5, 2.5); } octx.globalAlpha = 1; } else octx.fillText(icon, bx, by);
      }
      if (!showNames && !focus) continue;
      const name = p.s.name.length > 22 ? `${p.s.name.slice(0, 21)}…` : p.s.name;
      const col = { working: '#5fe08f', idle: '#f0f0f0', asleep: '#a9b3c4', gone: '#f0807a' }[p.status] || '#f0f0f0';
      octx.font = `700 ${focus ? 12 : 11}px system-ui, sans-serif`;
      octx.lineWidth = 3;
      octx.strokeStyle = 'rgba(0,0,0,0.85)';
      const y = c.y - (p.mode === 'gone' ? -16 : 4);
      octx.strokeText(name, c.x, y);
      octx.fillStyle = col;
      octx.fillText(name, c.x, y);
      const fill = { working: 1, idle: 0.6, asleep: 0.2, gone: 0.06 }[p.status] ?? 0.5;
      octx.fillStyle = 'rgba(0,0,0,0.85)';
      octx.fillRect(c.x - 15, y + 8, 30, 4);
      octx.fillStyle = col;
      octx.fillRect(c.x - 14, y + 9, Math.round(28 * fill), 2);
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
      const sitting = p.mode === 'sit' || p.mode === 'gone' || (p.mode === 'stay' && p.goal && p.goal.sit);
      const base = iso(p.x, p.y, sitting ? SEAT_Z : 0);
      const topP = iso(p.x, p.y, sitting ? SEAT_Z + 21 : 30);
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
    const sg = world.signs.find((s) => s.box && cx >= s.box.x && cx <= s.box.x + s.box.w && cy >= s.box.y && cy <= s.box.y + s.box.h);
    return sg ? sg.room : null;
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
    const A = iso(p.x, p.y, sitting ? SEAT_Z + 24 : 34);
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
      const sitting = p.mode === 'sit' || p.mode === 'gone' || (p.mode === 'stay' && p.goal && p.goal.sit);
      const a = iso(p.x, p.y, sitting ? SEAT_Z + 10 : 14);
      return { ...toCss(a.X, a.Y), status: p.status, mode: p.mode };
    },
    zoom(i) { zoomTo(i, root.clientWidth / 2, root.clientHeight / 2); },
    // For tests: the floor plan and the people.
    debug: () => ({ world, people, findPath, cellOf, free }),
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
