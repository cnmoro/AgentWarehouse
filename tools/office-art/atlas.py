#!/usr/bin/env python3
"""Builds public/static/office/atlas.png and atlas.json from open LPC art (see README.md here for the sources
and CREDITS.txt next to the output for authors and licences).

  python3 tools/office-art/atlas.py <downloads dir> public/static/office

Each piece is cut from a source sheet (in 32px tiles unless noted), trimmed to its pixels unless it is a tile
(floors, walls, trims, carpets keep their exact size), optionally recoloured, and packed into one sheet. The JSON
maps a name to [x, y, w, h, ox, oy, sw, sh]: the rectangle in the atlas, where it was in the untrimmed cut and the
untrimmed size, so the page can anchor a trimmed piece to the bottom middle of its cut.
"""
import colorsys, json, os, sys
from PIL import Image

SRC = sys.argv[1]
OUT = sys.argv[2]
T = 32

FILES = {
    'floors': 'lpc-floors/lpc-floors/floors.png',
    'walls': 'lpc-walls/lpc-walls/walls.png',
    'furn': 'prev/clean_furniture.png',
    'uph': 'prev/upholstery_1.png',
    'house': 'prev/house_inside_1.png',
    'fridge': 'prev/fridge.png',
    'office': 'office/{}.png',
}
cache = {}

def sheet(name):
    if name not in cache:
        if name.startswith('office:'):
            path = FILES['office'].format(name[7:])
        else:
            path = FILES[name]
        cache[name] = Image.open(os.path.join(SRC, path)).convert('RGBA')
    return cache[name]

pieces = {}

def hue(im, shift=0.0, sat=1.0, val=1.0):
    px = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, a = px[x, y]
            if not a:
                continue
            h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
            h = (h + shift) % 1
            r2, g2, b2 = colorsys.hsv_to_rgb(h, min(1, s * sat), min(1, v * val))
            px[x, y] = (round(r2 * 255), round(g2 * 255), round(b2 * 255), a)
    return im

def largest(im):
    """Keeps only the biggest group of touching pixels (a cut that catches part of a neighbour)."""
    W, H = im.size
    a = im.load()
    seen = set()
    best = None
    for y0 in range(H):
        for x0 in range(W):
            if a[x0, y0][3] and (x0, y0) not in seen:
                group = []
                stack = [(x0, y0)]
                seen.add((x0, y0))
                while stack:
                    x, y = stack.pop()
                    group.append((x, y))
                    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        n = (x + dx, y + dy)
                        if 0 <= n[0] < W and 0 <= n[1] < H and n not in seen and a[n][3]:
                            seen.add(n)
                            stack.append(n)
                if not best or len(group) > len(best):
                    best = group
    out = Image.new('RGBA', im.size)
    o = out.load()
    for p in best or []:
        o[p] = a[p]
    return out

def cut(name, src, x, y, w, h, px=False, trim=True, color=None, one=False):
    """x, y, w, h in tiles (or pixels with px=True)."""
    if not px:
        x, y, w, h = x * T, y * T, w * T, h * T
    im = sheet(src).crop((x, y, x + w, y + h))
    if one:
        im = largest(im)
    if color:
        im = hue(im, *color)
    ox = oy = 0
    if trim:
        bb = im.getbbox()
        if bb:
            ox, oy = bb[0], bb[1]
            im = im.crop(bb)
    pieces[name] = (im, ox, oy, w, h)

# ---------------------------------------------------------------- floors (tiles; 2x2 patterns are cut whole)
for n, (x, y, w, h) in {
    'f_wood': (2, 37, 2, 2), 'f_planks': (6, 37, 2, 2), 'f_wood_dark': (2, 39, 2, 2), 'f_wood_square': (14, 37, 2, 2),
    'f_wood_gray': (2, 35, 2, 2), 'f_wood_deep': (2, 43, 2, 2),
    'f_tile_blue': (0, 56, 1, 1), 'f_tile_slate': (0, 51, 1, 1), 'f_tile_cream': (2, 50, 1, 1),
    'f_kitchen': (4, 55, 1, 1), 'f_kitchen2': (2, 55, 1, 1), 'f_marble': (4, 52, 1, 1), 'f_stone': (12, 51, 2, 2),
}.items():
    cut(n, 'floors', x, y, w, h, trim=False)
# carpets with borders: 3x3, the middle repeats
for n, (x, y) in {'c_slate': (0, 7), 'c_red': (3, 2), 'c_green': (3, 12), 'c_gold': (0, 17), 'c_blue': (0, 2),
                  'c_green2': (0, 12), 'c_brightblue': (3, 7), 'c_tan': (3, 17), 'r_red': (9, 2), 'r_green': (9, 12),
                  'r_blue': (9, 7), 'r_gold': (9, 17)}.items():
    cut(n, 'floors', x, y, 3, 3, trim=False)

# ---------------------------------------------------------------- walls: faces (4x3: end, middle, middle, end) and trims
for n, (x, y) in {'w_blue': (0, 32), 'w_panel': (4, 32), 'w_stripe': (8, 32), 'w_green': (0, 35), 'w_red': (0, 38),
                  'w_mustard': (0, 41), 'w_stripe_gold': (8, 41), 'w_damask': (16, 44), 'w_stone': (8, 20),
                  'w_cream': (8, 23), 'w_window': (28, 44), 'w_window2': (20, 44), 'w_arch': (16, 32)}.items():
    cut(n, 'walls', x, y, 4, 3, trim=False)
cut('trim', 'walls', 4, 10, 4, 10, trim=False)   # white trim with a rail: bars, caps and a ring
cut('trim_wood', 'walls', 0, 0, 4, 10, trim=False)

# ---------------------------------------------------------------- furniture
cut('counter', 'furn', 3, 0, 1, 2)
cut('counter2', 'furn', 4, 0, 1, 2)
cut('sink', 'furn', 6, 0, 1, 2)
cut('stove', 'furn', 7, 0, 1, 2)
cut('counter_board', 'furn', 8, 0, 1, 2)
cut('counter_drawers', 'furn', 9, 0, 1, 2)
cut('cabinet', 'furn', 7, 2, 1, 2)
cut('cabinet2', 'furn', 8, 2, 1, 2)
cut('drawers_tall', 'furn', 9, 4, 1, 3, one=True)
cut('shelf_empty', 'furn', 10, 4, 1, 3, one=True)
cut('bookshelf', 'furn', 11, 4, 1, 3, one=True)
cut('bookshelf2', 'furn', 12, 4, 1, 3, one=True)
cut('dishes', 'furn', 13, 4, 1, 3, one=True)
cut('table_round', 'furn', 7, 7, 2, 2)
cut('desk_books', 'furn', 4, 22, 2, 2)
cut('desk_hutch', 'furn', 2, 22, 2, 2)
cut('desk_drawers', 'furn', 6, 22, 2, 2)
cut('desk_low', 'furn', 2, 24, 2, 1)
cut('clock_tall', 'furn', 8, 23, 1, 3)
cut('bench', 'furn', 6, 25, 3, 1)
cut('dresser', 'furn', 14, 9, 2, 2)
cut('stool', 'furn', 15, 7, 1, 1)
cut('chair_S', 'furn', 12, 17, 1, 1)
cut('chair_N', 'furn', 13, 17, 1, 1)
cut('chair_E', 'furn', 14, 17, 1, 1)
cut('chair_W', 'furn', 15, 17, 1, 1)
for i, (x, y) in enumerate([(12, 16), (13, 16), (14, 16), (15, 16), (12, 18), (13, 18), (14, 18), (15, 18), (12, 19), (13, 19), (12, 20), (13, 20), (14, 20), (15, 20), (12, 21), (13, 21), (14, 21), (15, 21), (12, 22), (13, 22), (14, 22), (15, 22)]):
    cut(f'chair{i}', 'furn', x, y, 1, 1)

# upholstery: armchairs and sofas, gold and recoloured
for tag, col in {'': None, '_blue': (0.5, 0.9, 0.85), '_green': (0.25, 0.8, 0.85), '_red': (-0.1, 1.1, 0.8)}.items():
    cut('armchair_S' + tag, 'uph', 0, 4, 1, 1, color=col)
    cut('armchair_N' + tag, 'uph', 0, 5, 1, 1, color=col)
    cut('armchair_E' + tag, 'uph', 2, 4, 1, 1, color=col)
    cut('armchair_W' + tag, 'uph', 3, 4, 1, 1, color=col)
    cut('sofa_S' + tag, 'uph', 6, 4, 2, 1, color=col)
    cut('sofa_N' + tag, 'uph', 6, 5, 2, 1, color=col)
    cut('sofa_long' + tag, 'uph', 4, 7, 2, 1, color=col)
    cut('sofa_E' + tag, 'uph', 6, 6, 1, 3, color=col)
    cut('sofa_W' + tag, 'uph', 7, 6, 1, 3, color=col)
cut('lamp', 'uph', 0, 2, 1, 1)
cut('lamp_small', 'uph', 2, 2, 1, 1)
cut('screen_fold', 'uph', 4, 2, 1, 2)
cut('ottoman', 'uph', 4, 9, 1, 1)

cut('plant', 'house', 7, 7, 1, 2)
cut('vase', 'house', 5, 4, 1, 1)
cut('door', 'house', 10, 12, 1, 2)
cut('door_glass', 'house', 11, 12, 1, 2)
cut('fridge', 'fridge', 0, 0, 30, 69, px=True)

# office pack (pixel rects from the sheets)
cut('cooler', 'office:Water Cooler', 0, 0, 32, 64, px=True)
cut('cooler2', 'office:Water Cooler', 32, 0, 32, 64, px=True)
cut('coffee', 'office:Coffee Maker', 0, 0, 32, 32, px=True)
cut('coffee_cup', 'office:Coffee Cup', 0, 0, 32, 32, px=True)
cut('copier', 'office:Copy Machine', 0, 0, 64, 64, px=True)
for i in range(8):
    cut(f'copy_light{i}', 'office:Copy Machine - Copy Light', i * 32, 0, 32, 32, px=True)
for i, c in enumerate(['blue', 'green', 'black', 'gray', 'white']):
    cut(f'bin_{c}', 'office:Bins', i * 32, 64, 32, 32, px=True)
    cut(f'bin_tall_{c}', 'office:Bins', i * 32, 0, 32, 32, px=True)
cut('tv_off', 'office:TV, Widescreen', 0, 0, 96, 64, px=True)
cut('tv_bars', 'office:TV, Widescreen', 96, 0, 96, 64, px=True)
for i in range(3):
    cut(f'tv_static{i}', 'office:TV, Widescreen', i * 96, 64, 96, 64, px=True)
for r, d in enumerate(['S', 'W', 'E', 'N']):
    for c, v in enumerate(['black_off', 'black_on', 'white_off', 'white_on']):
        cut(f'laptop_{d}_{v}', 'office:Laptop', c * 32, r * 32, 32, 32, px=True)
for r, c in enumerate(['red', 'blue', 'green']):
    pass
for i in range(4):
    cut(f'phone{i}', 'office:Rotary Phones', i * 32, 0, 32, 32, px=True)
for i, (x, y) in enumerate([(0, 0), (32, 0), (0, 32), (32, 32), (0, 64)]):
    cut(f'portrait{i}', 'office:Office Portraits', x, y, 32, 32, px=True)
cut('mailboxes', 'office:Mailboxes', 0, 0, 96, 96, px=True)
for i, c in enumerate(['dark', 'gray', 'tan']):
    cut(f'table_{c}', 'office:Card Table', 0, i * 64, 96, 64, px=True)
    cut(f'table_{c}_l', 'office:Card Table', 0, i * 64, 32, 64, px=True, trim=False)
    cut(f'table_{c}_m', 'office:Card Table', 32, i * 64, 32, 64, px=True, trim=False)
    cut(f'table_{c}_r', 'office:Card Table', 64, i * 64, 32, 64, px=True, trim=False)
    cut(f'table_{c}_v', 'office:Card Table', 96, i * 64, 32, 64, px=True)
cut('desk_ornate', 'office:Desk, Ornate', 0, 0, 96, 64, px=True)
cut('desk_ornate_back', 'office:Desk, Ornate', 0, 64, 96, 64, px=True)
cut('desk_ornate_side', 'office:Desk, Ornate', 96, 0, 64, 96, px=True)
cut('sink_wall', 'office:Sink', 0, 0, 64, 64, px=True)

# ---------------------------------------------------------------- pack
order = sorted(pieces.items(), key=lambda kv: -kv[1][0].height)
WIDTH = 1024
x = y = rowh = 0
placed = {}
for name, (im, ox, oy, sw, sh) in order:
    if x + im.width > WIDTH:
        x = 0
        y += rowh + 1
        rowh = 0
    placed[name] = (x, y)
    x += im.width + 1
    rowh = max(rowh, im.height)
H = y + rowh
atlas = Image.new('RGBA', (WIDTH, H))
meta = {}
for name, (im, ox, oy, sw, sh) in pieces.items():
    px, py = placed[name]
    atlas.alpha_composite(im, (px, py))
    meta[name] = [px, py, im.width, im.height, ox, oy, sw, sh]
os.makedirs(OUT, exist_ok=True)
atlas.save(os.path.join(OUT, 'atlas.png'), optimize=True)
with open(os.path.join(OUT, 'atlas.json'), 'w') as f:
    json.dump(meta, f, separators=(',', ':'))
print(len(meta), atlas.size, os.path.getsize(os.path.join(OUT, 'atlas.png')))
