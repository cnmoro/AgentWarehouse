'use strict';
/* global winStorage, toast */

// Drawing on the desktop of window mode (desk.js): a pencil and shapes with a hand-drawn look, kept with the desktop.
// A shape is a small record that is never changed in place (undo keeps the lists):
//   k  pen | line | arrow | rect | round | ellipse | diamond
//   p  points in the desktop's pixels, [x, y, x, y …] (two of them for everything but the pencil)
//   c  one of the theme's inks (a number) or '#rrggbb'      w  line width
//   f  fill: 0 none, 1 hatched, 2 solid                     o  1: over the windows, else under them
//   s  seed of its wobble, so it is drawn the same every time     u  the wobble's size (it follows the zoom it was drawn at)

window.DeskInk = (host) => {
  const KINDS = ['pen', 'line', 'arrow', 'rect', 'round', 'ellipse', 'diamond'];
  const MAX_SHAPES = 3000, MAX_POINTS = 150000;
  const WIDTHS = [['Thin', 2], ['Medium', 4], ['Thick', 8]];
  const SVG = 'http://www.w3.org/2000/svg';

  // ------------------------------------------------------------------ the hand-drawn look
  const random = (seed) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), a | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const n1 = (v) => Math.round(v * 10) / 10;
  const at = (x, y) => `${n1(x)} ${n1(y)}`;

  // One stroke of a hand from (ax, ay) to (bx, by): a little bowed, its ends a little off.
  function stroke(r, ax, ay, bx, by, amp) {
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const off = Math.min(amp, len / 12);
    const j = (k = 1) => (r() * 2 - 1) * off * k;
    const bow = (r() * 2 - 1) * Math.min(off * 1.4, len / 60);
    const nx = -(by - ay) / len, ny = (bx - ax) / len;
    const mid = (t) => at(ax + (bx - ax) * t + nx * bow + j(), ay + (by - ay) * t + ny * bow + j());
    return `M${at(ax + j(0.7), ay + j(0.7))}C${mid(0.3)} ${mid(0.72)} ${at(bx + j(0.7), by + j(0.7))}`;
  }
  // Drawn twice, as one does.
  const sketch = (r, ax, ay, bx, by, amp) => stroke(r, ax, ay, bx, by, amp) + stroke(r, ax, ay, bx, by, amp * 0.8);

  const boxOf = (p) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
      y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]);
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };
  const radiusOf = (b, u) => Math.min(b.w / 4, b.h / 4, 36 * u);

  // The line of a shape as points: what it is picked by and hatched within.
  function outline(d) {
    if (d.k === 'pen' || d.k === 'line' || d.k === 'arrow') {
      const out = [];
      for (let i = 0; i < d.p.length; i += 2) out.push([d.p[i], d.p[i + 1]]);
      return out;
    }
    const b = boxOf(d.p), cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    if (d.k === 'rect') return [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h], [b.x, b.y]];
    if (d.k === 'diamond') return [[cx, b.y], [b.x + b.w, cy], [cx, b.y + b.h], [b.x, cy], [cx, b.y]];
    if (d.k === 'ellipse') return Array.from({ length: 41 }, (_, i) => [cx + (b.w / 2) * Math.cos(i * Math.PI / 20), cy + (b.h / 2) * Math.sin(i * Math.PI / 20)]);
    const R = radiusOf(b, d.u), out = [];
    for (const [ox, oy, from] of [[b.x + b.w - R, b.y + R, -90], [b.x + b.w - R, b.y + b.h - R, 0], [b.x + R, b.y + b.h - R, 90], [b.x + R, b.y + R, 180]]) {
      for (let i = 0; i <= 6; i++) { const t = (from + i * 15) * Math.PI / 180; out.push([ox + R * Math.cos(t), oy + R * Math.sin(t)]); }
    }
    out.push(out[0]);
    return out;
  }

  function roundedPass(r, b, R, amp) {
    const j = () => (r() * 2 - 1) * amp;
    const { x, y, w, h } = b;
    const side = (ax, ay, bx, by) => `C${at(ax + (bx - ax) * 0.3 + j(), ay + (by - ay) * 0.3 + j())} ${at(ax + (bx - ax) * 0.72 + j(), ay + (by - ay) * 0.72 + j())} ${at(bx + j() * 0.5, by + j() * 0.5)}`;
    const corner = (cx, cy, ex, ey) => `Q${at(cx + j() * 0.6, cy + j() * 0.6)} ${at(ex + j() * 0.5, ey + j() * 0.5)}`;
    return `M${at(x + R + j(), y + j())}`
      + side(x + R, y, x + w - R, y) + corner(x + w, y, x + w, y + R)
      + side(x + w, y + R, x + w, y + h - R) + corner(x + w, y + h, x + w - R, y + h)
      + side(x + w - R, y + h, x + R, y + h) + corner(x, y + h, x, y + h - R)
      + side(x, y + h - R, x, y + R) + corner(x, y, x + R, y);
  }

  function ellipsePass(r, b, amp) {
    const rx = b.w / 2, ry = b.h / 2, cx = b.x + rx, cy = b.y + ry;
    const off = Math.min(amp, Math.min(rx, ry) / 8);
    const steps = 11, start = r() * Math.PI * 2, step = Math.PI * 2 / steps;
    const pts = [];
    for (let i = -1; i <= steps + 2; i++) {
      const t = start + i * step + (r() - 0.5) * step * 0.15, j = (r() * 2 - 1) * off;
      pts.push([cx + (rx + j) * Math.cos(t), cy + (ry + j) * Math.sin(t)]);
    }
    // A smooth curve through the points (Catmull-Rom), a little past where it started.
    let out = `M${at(...pts[1])}`;
    for (let i = 1; i < pts.length - 2; i++) {
      const [a, p, q, z] = [pts[i - 1], pts[i], pts[i + 1], pts[i + 2]];
      out += `C${at(p[0] + (q[0] - a[0]) / 6, p[1] + (q[1] - a[1]) / 6)} ${at(q[0] - (z[0] - p[0]) / 6, q[1] - (z[1] - p[1]) / 6)} ${at(...q)}`;
    }
    return out;
  }

  // Parallel strokes at a slant inside the outline.
  function hatch(r, pts, gap, amp) {
    const cos = Math.cos(41 * Math.PI / 180), sin = Math.sin(41 * Math.PI / 180);
    const turned = pts.map(([x, y]) => [x * cos - y * sin, x * sin + y * cos]);
    const back = (x, y) => [x * cos + y * sin, -x * sin + y * cos];
    let y0 = Infinity, y1 = -Infinity;
    for (const [, y] of turned) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const step = Math.max(gap, (y1 - y0) / 160);
    let out = '';
    for (let y = y0 + step / 2; y < y1; y += step) {
      const xs = [];
      for (let i = 0; i < turned.length - 1; i++) {
        const [ax, ay] = turned[i], [bx, by] = turned[i + 1];
        if ((ay <= y && by > y) || (by <= y && ay > y)) xs.push(ax + (y - ay) / (by - ay) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) out += stroke(r, ...back(xs[i], y), ...back(xs[i + 1], y), amp);
    }
    return out;
  }

  function freehand(p) {
    if (p.length === 2) return `M${at(p[0], p[1])}l0.1 0`;
    let out = `M${at(p[0], p[1])}`;
    for (let i = 2; i < p.length - 2; i += 2) out += `Q${at(p[i], p[i + 1])} ${at((p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2)}`;
    return `${out}L${at(p[p.length - 2], p[p.length - 1])}`;
  }

  // The paths of a shape: [class, data].
  function paths(d) {
    const r = random(d.s), amp = 2.2 * d.u, out = [];
    if (d.k === 'pen') return [['line', freehand(d.p)]];
    const [ax, ay, bx, by] = d.p, b = boxOf(d.p);
    if (d.k === 'line' || d.k === 'arrow') {
      let line = sketch(r, ax, ay, bx, by, amp);
      if (d.k === 'arrow') {
        const len = Math.hypot(bx - ax, by - ay), head = Math.min(14 * d.u + d.w * 2.5, len * 0.45);
        const back = Math.atan2(ay - by, ax - bx);
        for (const side of [-0.45, 0.45]) line += sketch(r, bx + head * Math.cos(back + side), by + head * Math.sin(back + side), bx, by, amp * 0.6);
      }
      return [['line', line]];
    }
    const pts = outline(d);
    if (d.f === 2) out.push(['fill', `M${pts.map((q) => at(...q)).join('L')}Z`]);
    if (d.f === 1) out.push(['hatch', hatch(r, pts, Math.max(9 * d.u, d.w * 2.4), amp * 0.7)]);
    let line = '';
    if (d.k === 'rect') {
      const c = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
      for (let i = 0; i < 4; i++) line += sketch(r, ...c[i], ...c[(i + 1) % 4], amp);
    } else if (d.k === 'diamond') {
      for (let i = 0; i < 4; i++) line += sketch(r, ...pts[i], ...pts[i + 1], amp);
    } else if (d.k === 'round') {
      const off = Math.min(amp, Math.min(b.w, b.h) / 16);
      line = roundedPass(r, b, radiusOf(b, d.u), off) + roundedPass(r, b, radiusOf(b, d.u), off * 0.8);
    } else line = ellipsePass(r, b, amp * 1.2) + ellipsePass(r, b, amp);
    out.push(['line', line]);
    return out;
  }

  // ------------------------------------------------------------------ the shapes on the desktop
  const layer = (cls) => {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', `desk-ink ${cls}`);
    svg.setAttribute('width', '1');
    svg.setAttribute('height', '1');
    svg.setAttribute('aria-hidden', 'true');
    const g = document.createElementNS(SVG, 'g');
    svg.append(g);
    return { svg, g };
  };
  const under = layer('under'), over = layer('over');
  host.world.prepend(under.svg);
  host.world.append(over.svg);

  let shapes = []; // { ink: true, d, el, box, pts }
  let selected = new Set();

  const colourOf = (c) => (typeof c === 'number' ? host.inks[c % host.inks.length] : c);
  function render(s) {
    const d = s.d;
    s.pts = outline(d);
    s.box = boxOf(d.p);
    s.x = s.box.x;
    s.y = s.box.y;
    s.el.textContent = '';
    s.el.style.color = colourOf(d.c);
    s.el.style.setProperty('--sw', d.w);
    for (const [cls, data] of paths(d)) {
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('class', cls);
      path.setAttribute('d', data);
      s.el.append(path);
    }
    const home = d.o ? over.g : under.g;
    if (s.el.parentNode !== home) home.append(s.el);
  }
  function make(d) {
    const s = { ink: true, d, el: document.createElementNS(SVG, 'g') };
    render(s);
    return s;
  }
  const records = () => shapes.map((s) => s.d);
  // The shapes become these records; the ones that are still there are not drawn again.
  function show(list) {
    const have = new Map(shapes.map((s) => [s.d, s]));
    const next = list.map((d) => have.get(d) || make(d));
    const keep = new Set(next);
    for (const s of shapes) if (!keep.has(s)) s.el.remove();
    shapes = next;
    for (const s of shapes) (s.d.o ? over.g : under.g).append(s.el); // in the order of the list
    selected = new Set([...selected].filter((s) => keep.has(s)));
  }
  const set = (s, d) => { s.d = d; render(s); };

  let past = [], future = [], thinAt = 0;
  function checkpoint(list = records()) {
    past.push(list);
    if (past.length > 100) past.shift();
    future = [];
  }
  function step(from, to) {
    if (!from.length) return;
    to.push(records());
    const had = new Set([...selected].map((s) => s.d.s)); // what was selected stays so
    show(from.pop());
    selected = new Set(shapes.filter((s) => had.has(s.d.s)));
    changed();
  }
  const undo = () => step(past, future);
  const redo = () => step(future, past);
  function changed() {
    drawSelection();
    refreshBar();
    host.changed();
  }

  // ---- kept as: the first point, then the steps from each to the next
  const packed = new WeakMap();
  function pack(d) {
    let out = packed.get(d);
    if (out) return out;
    const p = [];
    for (let i = 0; i < d.p.length; i++) p.push(i < 2 ? d.p[i] : d.p[i] - d.p[i - 2]);
    out = { k: d.k, p, c: d.c, w: d.w, s: d.s, u: d.u, ...(d.f ? { f: d.f } : {}), ...(d.o ? { o: 1 } : {}) };
    packed.set(d, out);
    return out;
  }
  function unpack(q) {
    if (!q || !KINDS.includes(q.k) || !Array.isArray(q.p) || q.p.length < 2 || q.p.length % 2 || !q.p.every(Number.isFinite)) return null;
    if (q.k !== 'pen' && q.p.length !== 4) return null;
    const p = [];
    for (let i = 0; i < q.p.length; i++) p.push(Math.round(i < 2 ? q.p[i] : p[i - 2] + q.p[i]));
    const c = Number.isInteger(q.c) && q.c >= 0 ? q.c : /^#[0-9a-f]{6}$/i.test(q.c) ? q.c : 0;
    const num = (v, or, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : or);
    return { k: q.k, p, c, w: num(q.w, 4, 0.5, 200), f: q.f === 1 || q.f === 2 ? q.f : 0, o: q.o ? 1 : 0, s: num(q.s, 1, 0, 2 ** 31) | 0, u: num(q.u, 1, 0.2, 20) };
  }

  // ------------------------------------------------------------------ finding shapes
  function toSegment(px, py, [ax, ay], [bx, by]) {
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  }
  function inside(pts, x, y) {
    let in_ = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[j];
      if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) in_ = !in_;
    }
    return in_;
  }
  function touches(s, x, y, tol) {
    const reach = tol + s.d.w / 2, b = s.box;
    if (x < b.x - reach || y < b.y - reach || x > b.x + b.w + reach || y > b.y + b.h + reach) return false;
    if (s.d.f && inside(s.pts, x, y)) return true;
    if (s.pts.length === 1) return Math.hypot(x - s.pts[0][0], y - s.pts[0][1]) <= reach;
    for (let i = 0; i < s.pts.length - 1; i++) if (toSegment(x, y, s.pts[i], s.pts[i + 1]) <= reach) return true;
    return false;
  }
  // The topmost one at a point of the desktop: those over the windows first.
  function hit(p) {
    const tol = 8 / host.cam.z;
    for (const top of [1, 0]) {
      for (let i = shapes.length - 1; i >= 0; i--) if (shapes[i].d.o === top && touches(shapes[i], p.x, p.y, tol)) return shapes[i];
    }
    return null;
  }
  // Does its line go over a window? Then it is drawn over the windows, so that what was drawn is what is seen.
  function crossesWindow(d) {
    const pts = outline(d), gap = 16 / host.cam.z;
    if (pts.length === 1) return host.overWindow({ x: pts[0][0], y: pts[0][1] });
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1], n = Math.min(200, Math.ceil(Math.hypot(bx - ax, by - ay) / gap) || 1);
      for (let k = 0; k <= n; k++) if (host.overWindow({ x: ax + (bx - ax) * k / n, y: ay + (by - ay) * k / n })) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ settings and the toolbar
  const pref = { c: 0, w: 1, f: 0 };
  try { Object.assign(pref, JSON.parse(winStorage('wt.draw') || '{}')); } catch { /* none */ }
  const keepPref = () => winStorage('wt.draw', JSON.stringify(pref));

  let on = false, tool = 'pen', dragging = false;
  let sheet, box, bar, custom;
  const buttons = { tool: new Map(), ink: [], width: [], fill: [], act: {} };

  const icon = (d, w = 1.6, extra = '') => `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>${extra}</svg>`;
  const TOOLS = [
    ['select', 'V', '1', 'Select, move and resize', icon('M5 3l10.5 7-4.8 1 2.6 5.2-2 1-2.600-5.200L5 15.500z', 1.4)],
    ['pen', 'P', '7', 'Pencil', icon('M4 16l1-4L13.500 3.500l3 3L8 15zM12 5l3 3', 1.4)],
    ['line', 'L', '6', 'Line', icon('M4 16L16 4')],
    ['arrow', 'A', '5', 'Arrow', icon('M4 16L15.500 4.500M8 4h8v8')],
    ['rect', 'R', '2', 'Rectangle', icon('M3.500 4.500h13v11h-13z')],
    ['round', 'Shift+R', '', 'Rounded rectangle', icon('M7.500 4.500h5a4 4 0 0 1 4 4v3a4 4 0 0 1-4 4h-5a4 4 0 0 1-4-4v-3a4 4 0 0 1 4-4z')],
    ['ellipse', 'O', '4', 'Circle and ellipse', icon('M10 3.500a6.500 6.500 0 1 0 0.010 0z')],
    ['diamond', 'D', '3', 'Diamond', icon('M10 2.500 17.500 10 10 17.500 2.500 10z')],
    ['text', 'T', '8', 'Text', icon('M5 6V4.500h10V6M10 4.500v11M8 15.500h4')],
    ['eraser', 'E', '0', 'Eraser', icon('M8 16 3.500 11.500 11.500 3.500 16.500 8.500 9 16zM7 8l5 5M9 16h7.500', 1.4)],
  ];

  function element(tag, cls, parent) {
    const n = document.createElement(tag);
    n.className = cls;
    if (parent) parent.append(n);
    return n;
  }
  function button(parent, cls, html, title, onclick) {
    const b = element('button', cls, parent);
    b.type = 'button';
    b.innerHTML = html;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', onclick);
    return b;
  }

  // What is chosen applies to what is selected too.
  function choose(key, value) {
    pref[key] = value;
    keepPref();
    if (selected.size) {
      checkpoint();
      for (const s of selected) set(s, { ...s.d, [key]: key === 'w' ? n1(WIDTHS[value][1] * s.d.u) : value });
      changed();
    } else refreshBar();
  }

  function build() {
    sheet = element('div', 'desk-draw', host.area);
    sheet.hidden = true;
    box = element('div', 'dd-box', sheet);
    box.hidden = true;
    bar = element('div', 'desk-tools', host.area);
    bar.hidden = true;
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Drawing tools');
    const group = () => element('div', 'dt-group', bar);
    const tools = group();
    for (const [name, key, num, title, svg] of TOOLS) {
      buttons.tool.set(name, button(tools, 'dt-btn', svg, `${title} (${num ? `${key} or ${num}` : key})`, () => setTool(name)));
    }
    const colours = group();
    host.inks.forEach((c, i) => {
      const b = button(colours, 'dt-ink', '', `Colour ${i + 1}`, () => choose('c', i));
      b.style.background = c;
      buttons.ink.push(b);
    });
    custom = element('input', 'dt-ink dt-custom', colours);
    custom.type = 'color';
    custom.title = 'Any colour';
    custom.setAttribute('aria-label', 'Any colour');
    custom.value = typeof pref.c === 'string' ? pref.c : '#ff6b6b';
    custom.addEventListener('change', () => choose('c', custom.value));
    custom.addEventListener('click', () => { if (typeof pref.c !== 'string') choose('c', custom.value); });
    const widths = group();
    WIDTHS.forEach(([name], i) => buttons.width.push(button(widths, 'dt-btn', icon('M4 10h12', [1.4, 3, 5][i]), `${name} line`, () => choose('w', i))));
    const fills = group();
    [['No fill', icon('M4 4h12v12H4z', 1.4)],
      ['Hatched fill', icon('M4 4h12v12H4zM4 10l6-6M4 16 16 4M10 16l6-6', 1.3)],
      ['Solid fill', icon('M4 4h12v12H4z', 1.4, '<path d="M4 4h12v12H4z" fill="currentColor" opacity=".55"/>')]]
      .forEach(([name, svg], i) => buttons.fill.push(button(fills, 'dt-btn', svg, name, () => choose('f', i))));
    const acts = group();
    buttons.act.undo = button(acts, 'dt-btn', icon('M7 5 3.500 8.500 7 12M3.500 8.500H12a4 4 0 0 1 0 8H9'), 'Undo (Ctrl+Z)', undo);
    buttons.act.redo = button(acts, 'dt-btn', icon('M13 5l3.500 3.500L13 12M16.500 8.500H8a4 4 0 0 0 0 8h3'), 'Redo (Ctrl+Shift+Z)', redo);
    buttons.act.over = button(acts, 'dt-btn', icon('M3 3h9v9H3z', 1.3, '<path d="M8 8h9v9H8z" fill="currentColor"/>'), 'Bring over the windows ( ] )', () => layerTo(1));
    buttons.act.under = button(acts, 'dt-btn', icon('M8 8h9v9H8z', 1.3, '<path d="M3 3h9v9H3z" fill="currentColor"/>'), 'Send behind the windows ( [ )', () => layerTo(0));
    buttons.act.trash = button(acts, 'dt-btn', icon('M4.500 6h11M8 6V4h4v2M6 6l.7 10h6.600L14 6', 1.4), 'Delete the selection (Delete)', () => remove([...selected]));
    button(acts, 'dt-btn dt-done', icon('M4 10.500l4 4 8-9', 2), 'Finish drawing (Esc)', () => exit());

    // The bar's presses take neither the keyboard nor the canvas.
    bar.addEventListener('pointerdown', (e) => { e.stopPropagation(); if (e.target !== custom) e.preventDefault(); });
    sheet.addEventListener('pointerdown', press);
    sheet.addEventListener('contextmenu', (e) => { e.preventDefault(); context(e); });
    sheet.addEventListener('dblclick', (e) => { if (tool === 'select' && !hit(worldOf(e))) host.addNote(worldOf(e), inkIndex()); });
  }

  const inkIndex = () => (typeof pref.c === 'number' ? pref.c : 0);

  function refreshBar() {
    if (!on) return;
    for (const [name, b] of buttons.tool) b.setAttribute('aria-pressed', String(name === tool));
    // With a selection, the bar shows what that is.
    const [one] = selected;
    const c = one ? one.d.c : pref.c;
    const w = one ? WIDTHS.findIndex(([, v]) => Math.abs(v - one.d.w / one.d.u) < 0.3) : pref.w;
    const f = one ? one.d.f : pref.f;
    buttons.ink.forEach((b, i) => b.setAttribute('aria-pressed', String(c === i)));
    custom.classList.toggle('chosen', typeof c === 'string');
    buttons.width.forEach((b, i) => b.setAttribute('aria-pressed', String(w === i)));
    buttons.fill.forEach((b, i) => b.setAttribute('aria-pressed', String(f === i)));
    buttons.act.undo.disabled = !past.length;
    buttons.act.redo.disabled = !future.length;
    for (const k of ['over', 'under', 'trash']) buttons.act[k].hidden = !selected.size;
  }

  function setTool(name) {
    tool = name;
    if (name !== 'select') selected.clear();
    sheet.dataset.tool = name;
    drawSelection();
    refreshBar();
  }

  // ------------------------------------------------------------------ the selection
  const union = (list) => boxOf(list.flatMap((s) => [s.box.x, s.box.y, s.box.x + s.box.w, s.box.y + s.box.h]));
  const lineLike = () => { const [s] = selected; return selected.size === 1 && (s.d.k === 'line' || s.d.k === 'arrow') ? s : null; };
  function drawSelection() {
    if (!box) return;
    box.hidden = !on || !selected.size;
    if (box.hidden) return;
    const line = lineLike();
    const r = host.toScreen(union([...selected]));
    const pad = line ? 0 : 6;
    Object.assign(box.style, { left: `${r.x - pad}px`, top: `${r.y - pad}px`, width: `${r.w + 2 * pad}px`, height: `${r.h + 2 * pad}px` });
    box.classList.toggle('ends', !!line);
    const want = line ? ['a', 'b'] : ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
    if (box.dataset.handles !== want.join()) {
      box.dataset.handles = want.join();
      box.textContent = '';
      for (const h of want) element('i', `dd-h ${h}`, box).dataset.h = h;
    }
    if (line) {
      // The two ends of a line are dragged, not the corners of its box.
      const [ax, ay, bx, by] = line.d.p;
      [[ax, ay], [bx, by]].forEach(([x, y], i) => {
        const e = host.toScreen({ x, y, w: 0, h: 0 });
        Object.assign(box.children[i].style, { left: `${e.x - r.x}px`, top: `${e.y - r.y}px` });
      });
    }
  }

  const moved = (d, dx, dy) => ({ ...d, p: d.p.map((v, i) => Math.round(v + (i % 2 ? dy : dx))) });
  // For a block moved in the desktop: the shape at `dx, dy` from where the record `from` has it.
  const place = (s, from, dx, dy) => set(s, moved(from, dx, dy));

  function remove(list) {
    if (!list.length) return;
    checkpoint();
    const gone = new Set(list);
    show(shapes.filter((s) => !gone.has(s)).map((s) => s.d));
    changed();
  }
  function layerTo(top) {
    if (!selected.size) return;
    checkpoint();
    for (const s of selected) set(s, { ...s.d, o: top });
    changed();
  }
  function add(list) {
    const points = shapes.reduce((n, s) => n + s.d.p.length / 2, 0) + list.reduce((n, d) => n + d.p.length / 2, 0);
    if (shapes.length + list.length > MAX_SHAPES || points > MAX_POINTS) { toast('The desktop is full of drawings: erase some first.'); return []; }
    checkpoint();
    const made = list.map(make);
    shapes.push(...made);
    changed();
    return made;
  }
  function duplicate() {
    if (!selected.size) return;
    const by = 24 / host.cam.z;
    const made = add([...selected].map((s) => ({ ...moved(s.d, by, by), s: (s.d.s + 1) | 0 })));
    selected = new Set(made);
    drawSelection();
    refreshBar();
  }

  // ------------------------------------------------------------------ the pointer
  const worldOf = (e) => { const { px, py } = host.pointer(e); return host.toWorld(px, py); };

  // Follows a drag: every point the pointer gave since the last frame goes to `move`; Escape gives it up.
  function drag(e, cursor, move, end) {
    let waiting = [], frame = 0;
    try { sheet.setPointerCapture(e.pointerId); } catch { /* the pointer is already up */ }
    dragging = true;
    document.body.classList.add('desk-busy');
    document.body.style.cursor = cursor;
    const run = () => { frame = 0; const list = waiting; waiting = []; if (list.length) move(list, list[list.length - 1]); };
    const onMove = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      const all = ev.getCoalescedEvents?.() || [];
      for (const c of all.length ? all : [ev]) waiting.push({ ...worldOf(c), shift: ev.shiftKey, alt: ev.altKey });
      if (!frame) frame = requestAnimationFrame(run);
    };
    const finish = (cancelled) => {
      sheet.removeEventListener('pointermove', onMove);
      sheet.removeEventListener('pointerup', onUp);
      sheet.removeEventListener('pointercancel', onCancel);
      sheet.removeEventListener('lostpointercapture', onLost);
      document.removeEventListener('keydown', onKey, true);
      cancelAnimationFrame(frame);
      if (!cancelled) run();
      dragging = false;
      document.body.classList.remove('desk-busy');
      document.body.style.cursor = '';
      end(cancelled);
    };
    const onUp = (ev) => { if (ev.pointerId === e.pointerId) finish(false); };
    const onCancel = () => finish(true);
    const onLost = () => finish(false);
    const onKey = (ev) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      finish(true);
    };
    sheet.addEventListener('pointermove', onMove);
    sheet.addEventListener('pointerup', onUp);
    sheet.addEventListener('pointercancel', onCancel);
    sheet.addEventListener('lostpointercapture', onLost);
    document.addEventListener('keydown', onKey, true);
  }

  const seed = () => (Math.random() * 2 ** 31) | 0;
  const fresh = (k, p) => {
    const u = Math.min(20, Math.max(0.2, Math.round(100 / host.cam.z) / 100));
    return { k, p: p.map(Math.round), c: pref.c, w: n1(WIDTHS[pref.w]?.[1] * u || 4 * u), f: ['rect', 'round', 'ellipse', 'diamond'].includes(k) ? pref.f : 0, o: 0, s: seed(), u };
  };
  const finished = (d) => ({ ...d, o: crossesWindow(d) ? 1 : 0 });

  // Ramer-Douglas-Peucker: the pencil's points that add nothing are left out.
  function simplify(pts, tol) {
    if (pts.length < 3) return pts;
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const todo = [[0, pts.length - 1]];
    while (todo.length) {
      const [a, b] = todo.pop();
      let far = 0, at_ = 0;
      for (let i = a + 1; i < b; i++) { const d = toSegment(pts[i][0], pts[i][1], pts[a], pts[b]); if (d > far) { far = d; at_ = i; } }
      if (far > tol) { keep[at_] = 1; todo.push([a, at_], [at_, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }

  function pencil(e) {
    const from = worldOf(e);
    const pts = [[from.x, from.y]];
    const d = fresh('pen', [from.x, from.y]);
    d.o = host.overWindow(from) ? 1 : 0;
    const s = make(d);
    const path = s.el.firstChild;
    drag(e, 'crosshair', (list) => {
      for (const q of list) {
        const last = pts[pts.length - 1];
        if (Math.hypot(q.x - last[0], q.y - last[1]) >= 1 / host.cam.z) pts.push([q.x, q.y]);
      }
      path.setAttribute('d', freehand(pts.flat()));
    }, (cancelled) => {
      s.el.remove();
      if (cancelled) return;
      add([finished({ ...d, p: simplify(pts, 0.7 / host.cam.z).flat().map(Math.round) })]);
    });
  }

  function shape(e, kind) {
    const from = worldOf(e);
    const d = fresh(kind, [from.x, from.y, from.x, from.y]);
    let now = null, s = null;
    drag(e, 'crosshair', (_, q) => {
      let dx = q.x - from.x, dy = q.y - from.y;
      let ax = from.x, ay = from.y;
      const line = kind === 'line' || kind === 'arrow';
      if (q.shift && line) {
        const step_ = Math.PI / 12, t = Math.round(Math.atan2(dy, dx) / step_) * step_, len = Math.hypot(dx, dy);
        dx = len * Math.cos(t);
        dy = len * Math.sin(t);
      } else if (q.shift) {
        const side = Math.max(Math.abs(dx), Math.abs(dy));
        dx = side * Math.sign(dx || 1);
        dy = side * Math.sign(dy || 1);
      }
      if (q.alt) { ax = from.x - dx; ay = from.y - dy; } // from the middle
      if (Math.hypot(dx, dy) * host.cam.z < 6) { if (s) s.el.remove(); s = now = null; return; }
      now = { ...d, p: [ax, ay, from.x + dx, from.y + dy].map(Math.round) };
      now.o = crossesWindow(now) ? 1 : 0;
      if (s) set(s, now); else s = make(now);
    }, (cancelled) => {
      if (s) s.el.remove();
      if (!cancelled && now) add([now]);
    });
  }

  function eraser(e) {
    const before = records();
    let last = worldOf(e), any = false;
    const rub = (q) => {
      const n = Math.ceil(Math.hypot(q.x - last.x, q.y - last.y) * host.cam.z / 6) || 1;
      const gone = new Set();
      for (let i = 0; i <= n; i++) {
        const p = { x: last.x + (q.x - last.x) * i / n, y: last.y + (q.y - last.y) * i / n };
        for (const s of shapes) if (!gone.has(s) && touches(s, p.x, p.y, 8 / host.cam.z)) gone.add(s);
      }
      last = q;
      if (!gone.size) return;
      any = true;
      for (const s of gone) s.el.remove();
      shapes = shapes.filter((s) => !gone.has(s));
    };
    rub(last);
    drag(e, 'cell', (list) => { for (const q of list) rub(q); }, (cancelled) => {
      if (!any) return;
      if (cancelled) { show(before); return; }
      checkpoint(before);
      changed();
    });
  }

  function moveSelection(e, from) {
    const items = [...selected].map((s) => ({ s, d: s.d }));
    const before = records();
    let any = false;
    drag(e, 'move', (_, q) => {
      const dx = q.x - from.x, dy = q.y - from.y;
      if (!any && Math.hypot(dx, dy) * host.cam.z < 3) return;
      any = true;
      for (const it of items) set(it.s, moved(it.d, dx, dy));
      drawSelection();
    }, (cancelled) => {
      if (!any) return;
      if (cancelled) for (const it of items) set(it.s, it.d);
      else checkpoint(before);
      changed();
    });
  }

  function resize(e, h) {
    const items = [...selected].map((s) => ({ s, d: s.d }));
    const before = records();
    const b = union([...selected]);
    const from = worldOf(e);
    let any = false;
    drag(e, getComputedStyle(e.target).cursor, (_, q) => {
      const dx = q.x - from.x, dy = q.y - from.y;
      if (!any && Math.hypot(dx, dy) * host.cam.z < 2) return;
      any = true;
      if (h === 'a' || h === 'b') {
        const [{ s, d }] = items;
        const p = d.p.slice(), i = h === 'a' ? 0 : 2;
        p[i] = Math.round(p[i] + dx);
        p[i + 1] = Math.round(p[i + 1] + dy);
        set(s, { ...d, p });
      } else {
        // The side opposite the handle stays; dragged past it, the shapes turn over.
        let sx = !b.w ? 1 : h.includes('e') ? (b.w + dx) / b.w : h.includes('w') ? (b.w - dx) / b.w : 1;
        let sy = !b.h ? 1 : h.includes('s') ? (b.h + dy) / b.h : h.includes('n') ? (b.h - dy) / b.h : 1;
        if (q.shift && h.length === 2) sx = sy = Math.abs(sx) > Math.abs(sy) ? sx : sy;
        const ox = h.includes('w') ? b.x + b.w : b.x, oy = h.includes('n') ? b.y + b.h : b.y;
        for (const it of items) set(it.s, { ...it.d, p: it.d.p.map((v, i) => Math.round(i % 2 ? oy + (v - oy) * sy : ox + (v - ox) * sx)) });
      }
      drawSelection();
    }, (cancelled) => {
      if (!any) return;
      if (cancelled) for (const it of items) set(it.s, it.d);
      else checkpoint(before);
      changed();
    });
  }

  function select(e) {
    const handle = e.target.dataset.h;
    if (handle) { resize(e, handle); return; }
    const from = worldOf(e);
    const s = hit(from);
    // Inside the box of the selection, what is selected is dragged.
    const b = selected.size > 1 ? union([...selected]) : null;
    if (!s && b && !e.shiftKey && from.x >= b.x && from.x <= b.x + b.w && from.y >= b.y && from.y <= b.y + b.h) { moveSelection(e, from); return; }
    if (s) {
      if (e.shiftKey) { if (selected.has(s)) selected.delete(s); else selected.add(s); }
      else if (!selected.has(s)) selected = new Set([s]);
      drawSelection();
      refreshBar();
      if (selected.has(s)) moveSelection(e, from);
      return;
    }
    // A box drawn over empty desktop takes what it touches.
    const had = e.shiftKey ? new Set(selected) : new Set();
    selected = new Set(had);
    const lasso = element('div', 'dd-lasso', sheet);
    drag(e, 'crosshair', (_, q) => {
      const x = Math.min(from.x, q.x), y = Math.min(from.y, q.y), w = Math.abs(q.x - from.x), h = Math.abs(q.y - from.y);
      const r = host.toScreen({ x, y, w, h });
      Object.assign(lasso.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
      selected = new Set(had);
      for (const one of shapes) if (one.pts.some(([px, py]) => px >= x && px <= x + w && py >= y && py <= y + h)) selected.add(one);
      drawSelection();
    }, () => { lasso.remove(); drawSelection(); refreshBar(); });
    drawSelection();
    refreshBar();
  }

  function press(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const writing = document.activeElement?.isContentEditable;
    document.activeElement?.blur?.(); // the keys are the drawing's; a text being written is done
    if (writing) { host.textDone(); return; } // a press that only ends a text
    if (tool === 'select') select(e);
    else if (tool === 'pen') pencil(e);
    else if (tool === 'eraser') eraser(e);
    else if (tool === 'text') host.addNote(worldOf(e), inkIndex());
    else shape(e, tool);
  }

  function selectAll() {
    setTool('select');
    selected = new Set(shapes);
    drawSelection();
    refreshBar();
  }
  // What goes all at once is also kept with the earlier layouts.
  const eraseAll = () => { host.keep(); remove(shapes.slice()); };

  function context(e) {
    const s = hit(worldOf(e));
    if (s && !selected.has(s)) { setTool('select'); selected = new Set([s]); drawSelection(); refreshBar(); }
    host.menu([
      ...(selected.size ? [['Bring over the windows  ( ] )', () => layerTo(1)], ['Send behind the windows  ( [ )', () => layerTo(0)], ['Duplicate  (Ctrl+D)', duplicate], ['Delete  (Del)', () => remove([...selected])], null] : []),
      ...(shapes.length ? [['Select all drawings  (Ctrl+A)', selectAll], ['Erase all drawings', eraseAll], null] : []),
      ['Finish drawing  (Esc)', exit],
    ], e.clientX, e.clientY);
  }

  // ------------------------------------------------------------------ keys
  const BY_KEY = new Map(TOOLS.flatMap(([name, key, num]) => [...(key.length === 1 ? [[key.toLowerCase(), name]] : []), ...(num ? [[num, name]] : [])]));
  const elsewhere = (t) => !!t?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .term, .dw, #sidebar');

  window.addEventListener('keydown', (e) => {
    if (!on || dragging || e.defaultPrevented || elsewhere(e.target)) return; // during a drag, Escape is the drag's
    const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
    let act = null;
    if (e.code === 'Space') act = () => host.holdPan(true);
    else if (mod && !e.altKey && key === 'z') act = e.shiftKey ? redo : undo;
    else if (mod && !e.altKey && key === 'y') act = redo;
    else if (mod && !e.altKey && key === 'a') act = selectAll;
    else if (mod && !e.altKey && key === 'd') act = duplicate;
    else if (mod || e.altKey) return;
    else if (key === 'escape') act = () => { if (selected.size) { selected.clear(); drawSelection(); refreshBar(); } else exit(); };
    else if (key === 'delete' || key === 'backspace') act = () => remove([...selected]);
    else if (key === ']') act = () => layerTo(1);
    else if (key === '[') act = () => layerTo(0);
    else if (key.startsWith('arrow') && selected.size) {
      const by = (e.shiftKey ? 10 : 1) / host.cam.z;
      act = () => {
        checkpoint();
        const [dx, dy] = { arrowleft: [-by, 0], arrowright: [by, 0], arrowup: [0, -by], arrowdown: [0, by] }[key];
        for (const s of selected) set(s, moved(s.d, dx, dy));
        changed();
      };
    } else if (key === 'r' && e.shiftKey) act = () => setTool('round');
    else if (BY_KEY.has(key) && !e.shiftKey) act = () => setTool(BY_KEY.get(key));
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    act();
  }, true);
  window.addEventListener('keyup', (e) => { if (on && e.code === 'Space') { e.preventDefault(); host.holdPan(false); } }, true);
  // A session, a window of the taskbar or a panel chosen: the drawing is done.
  document.addEventListener('pointerdown', (e) => {
    if (on && e.button === 0 && e.target.closest?.('#tabs li.tab, .taskbar .tb-items button, .new-tab, .files-btn, .teams-btn, .vnc-btn, .ssh-btn')) exit();
  }, true);

  // ------------------------------------------------------------------ on and off
  function enter({ tool: name, pick } = {}) {
    if (!sheet) build();
    on = true;
    sheet.hidden = false;
    bar.hidden = false;
    document.activeElement?.blur?.();
    selected = new Set(pick ? [pick] : []);
    setTool(pick ? 'select' : name || (tool === 'eraser' ? 'pen' : tool));
    host.mode(true);
  }
  function exit() {
    if (!on) return;
    on = false;
    selected.clear();
    sheet.hidden = true;
    bar.hidden = true;
    box.hidden = true;
    host.holdPan(false);
    host.mode(false);
  }

  return {
    enter, exit, hit, place, checkpoint, remove,
    toggle: () => (on ? exit() : enter()),
    active: () => on,
    owns: (t) => !!sheet && sheet.contains(t),
    shapes: () => shapes,
    count: () => shapes.length,
    records,
    rects: () => shapes.map((s) => s.box),
    // Saved and read back.
    data: () => shapes.map((s) => pack(s.d)),
    load(list) {
      past = [];
      future = [];
      selected.clear();
      let points = 0;
      const out = [];
      for (const q of list.slice(0, MAX_SHAPES)) {
        const d = unpack(q);
        if (d && (points += d.p.length / 2) <= MAX_POINTS) out.push(d);
      }
      show(out);
      drawSelection();
      refreshBar();
    },
    // The view: where the layers start, and how thin a line may get seen from far.
    paint(origin) {
      const move = `translate(${-origin.x} ${-origin.y})`;
      under.g.setAttribute('transform', move);
      over.g.setAttribute('transform', move);
    },
    camera() {
      if (host.cam.z !== thinAt) {
        thinAt = host.cam.z;
        for (const { svg } of [under, over]) svg.style.setProperty('--thin', n1(1.1 / thinAt));
      }
      drawSelection();
    },
    // What is out of view is not rendered; says whether anything is in it.
    cull() {
      let seen = false;
      for (const s of shapes) {
        const off = !host.inView({ x: s.box.x - s.d.w, y: s.box.y - s.d.w, w: s.box.w + 2 * s.d.w, h: s.box.h + 2 * s.d.w });
        if (!off) seen = true;
        if (off !== !!s.culled) { s.culled = off; s.el.style.display = off ? 'none' : ''; }
      }
      return seen;
    },
  };
};
