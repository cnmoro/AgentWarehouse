#!/usr/bin/env python3
"""Builds public/static/office/tibia.png + tibia.json, the art of the Office view, from the OpenTibia Sprite Pack
(https://github.com/peonso/opentibia_sprite_pack, CC BY 4.0; authors in its AUTHORS.md, copied to CREDITS.txt).

  python3 -I tools/office-art/tibia.py <otsp.dat> <otsp.spr> public/static/office

Every piece is rendered whole from the pack's client files (see otsp.py) and packed into one sheet. The JSON maps a
name to {w, h, e, n, v, f}: size in tiles, elevation (pixels things on top of it are lifted), animation frames,
pattern variants [px, py] (floors repeat in blocks) and the atlas position of each image, in the order
(frame, pattern y, pattern x). An image is w*32 x h*32; its bottom right 32x32 is the tile it stands on.
Outfits (people) are named o<id> and hold, for each direction (N, E, S, W) and step (stand, step, step), the grey
figure and its colour mask (yellow hair, red shirt, green trousers, blue shoes), 64x64 each.
"""
import json
import os
import sys

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from otsp import Pack  # noqa: E402

DAT, SPR, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
pack = Pack(DAT, SPR)

ITEMS = {
    # floors
    'f_wood': 171, 'f_dark': 172, 'f_carpet': 176, 'f_slate': 165, 'f_sand': 166, 'f_white': 175, 'f_marble': 191,
    'f_stone': 174, 'f_grey': 170, 'f_cobble': 160, 'f_grass': 106, 'f_grass2': 104, 'f_tiles': 2297, 'f_brown': 2296,
    # outer walls (white): vertical, horizontal, end post, corner, windows, doors closed / open
    'o_v': 806, 'o_h': 807, 'o_p': 808, 'o_c': 809, 'o_wv': 810, 'o_wh': 811,
    'o_dv': 1040, 'o_dvo': 1042, 'o_dh': 1043, 'o_dho': 1045,
    # inner walls (cream)
    'i_v': 778, 'i_h': 779, 'i_p': 780, 'i_c': 781, 'i_wv': 782, 'i_wh': 784,
    'i_dv': 1052, 'i_dvo': 1054, 'i_dh': 1055, 'i_dho': 1057,
    # furniture
    'table': 1189, 'table_end': 1190, 'counter_l': 1193, 'counter': 1194, 'counter_r': 1195,
    'chair_N': 1094, 'chair_E': 1095, 'chair_S': 1096, 'chair_W': 1097,
    'wicker_N': 1098, 'wicker_E': 1099, 'wicker_S': 1100, 'wicker_W': 1101,
    'stool_N': 1090, 'stool_E': 1091, 'stool_S': 1092, 'stool_W': 1093,
    'bookcase_h': 1209, 'bookcase_v': 1210, 'cabinet_h': 1211, 'cabinet_v': 1212, 'stove_h': 1207, 'stove_v': 1208,
    'barrel': 1110, 'drawers': 1104, 'drawers2': 1105, 'crate': 1109, 'chest': 1113,
    'palm': 2584, 'fern': 1498, 'fern2': 1499, 'bush': 1507, 'tree': 1509, 'pot': 1088, 'pot2': 1089, 'cactus': 2585,
    'lamppost': 1169, 'candle': 2107, 'candle_lit': 2108, 'candlestick': 1177, 'candlestick_lit': 1178,
    'jug': 2700, 'watch': 2118, 'bag': 2101, 'fountain': 1151, 'well': 1153,
    # on walls: hookSouth (on a horizontal wall, seen from the south), hookEast (vertical wall, seen from the east)
    'painting_h': 1225, 'painting_v': 1227, 'mirror_h': 1221, 'mirror_v': 1223, 'board_h': 1229, 'board_v': 1231,
    'notice_h': 1251, 'notice_v': 1252, 'lamp_h': 1243, 'lamp_h_lit': 1244, 'lamp_v': 1241, 'lamp_v_lit': 1242,
    'banner_h': 1233, 'banner_v': 1234, 'banner2_h': 1237, 'banner2_v': 1238,
}
OUTFITS = [17, 18, 44, 45]

images = []  # (name, image list, meta)


# The pack has no computers: a monitor (off, and on with code scrolling) and a keyboard, drawn here in the same
# projection (a face looking south is a parallelogram leaning up-left), to stand on a table.
def poly(d, pts, fill):
    d.polygon(pts, fill=fill)


def monitor(on, frame=0):
    from PIL import ImageDraw
    im = Image.new('RGBA', (32, 32))
    d = ImageDraw.Draw(im)
    poly(d, [(17, 25), (25, 25), (24, 23), (16, 23)], (52, 56, 64, 255))  # foot
    d.rectangle([20, 20, 21, 23], fill=(40, 43, 50, 255))  # neck
    H = 11
    bl, br = (13, 21), (29, 21)
    tl, tr = (bl[0] - H, bl[1] - H), (br[0] - H, br[1] - H)
    poly(d, [(tl[0], tl[1] - 2), (tr[0], tr[1] - 2), tr, tl], (70, 75, 86, 255))  # top edge
    poly(d, [bl, br, tr, tl], (30, 33, 40, 255))  # frame
    poly(d, [(bl[0] + 1, bl[1] - 1), (br[0] - 2, br[1] - 1), (tr[0] - 1 + 2, tr[1] + 2 - 1), (tl[0] + 3, tl[1] + 2)], (12, 18, 28, 255) if not on else (16, 30, 44, 255))
    if on:
        import random
        R = random.Random(7 + frame)
        for row in range(4):
            y = bl[1] - 3 - row * 2
            x0 = bl[0] - (bl[1] - y) + 2 + R.randint(0, 2)
            n = R.randint(3, 9)
            col = R.choice([(110, 240, 150, 255), (140, 200, 255, 255), (240, 210, 120, 255)])
            d.line([(x0, y), (min(x0 + n, br[0] - (bl[1] - y) - 3), y)], fill=col)
    d.point((br[0] - 2, br[1] - 1), fill=(120, 255, 140, 255) if on else (60, 70, 60, 255))
    return im


def keyboard():
    from PIL import ImageDraw
    im = Image.new('RGBA', (32, 32))
    d = ImageDraw.Draw(im)
    d.rectangle([8, 26, 22, 29], fill=(205, 208, 214, 255))
    d.line([(8, 30), (22, 30)], fill=(120, 124, 132, 255))
    d.line([(23, 26), (23, 30)], fill=(150, 154, 162, 255))
    for y in (27, 28):
        for x in range(9, 22, 2):
            d.point((x, y), fill=(140, 144, 152, 255))
    d.rectangle([25, 27, 27, 29], fill=(190, 192, 198, 255))  # mouse
    return im


images.append(('monitor', [monitor(False)], {'w': 1, 'h': 1, 'e': 0, 'n': 1, 'v': [1, 1]}))
images.append(('monitor_on', [monitor(True, k) for k in range(4)], {'w': 1, 'h': 1, 'e': 0, 'n': 4, 'v': [1, 1]}))
images.append(('keyboard', [keyboard()], {'w': 1, 'h': 1, 'e': 0, 'n': 1, 'v': [1, 1]}))
for name, tid in ITEMS.items():
    t = pack.items[tid]
    imgs = []
    for fr in range(t.frames):
        for y in range(t.py):
            for x in range(t.px):
                imgs.append(pack.render(t, x=x, y=y, frame=fr))
    meta = {'w': t.w, 'h': t.h, 'e': t.flags.get('elevation', 0), 'n': t.frames, 'v': [t.px, t.py]}
    images.append((name, imgs, meta))
for oid in OUTFITS:
    t = pack.outfits[oid]
    imgs = []
    for d in range(4):
        for fr in range(3):
            for layer in range(2):
                imgs.append(pack.render(t, x=d, frame=fr, layer=min(layer, t.layers - 1)) if layer < t.layers else Image.new('RGBA', (t.w * 32, t.h * 32)))
    off = t.flags.get('offset', (0, 0))
    images.append((f'o{oid}', imgs, {'w': t.w, 'h': t.h, 'off': list(off)}))

# shelf packing, tallest first
flat = [(name, k, im) for name, imgs, _ in images for k, im in enumerate(imgs)]
flat.sort(key=lambda e: (-e[2].height, -e[2].width))
WIDTH = 1024
x = y = rowh = 0
pos = {}
for name, k, im in flat:
    if x + im.width > WIDTH:
        x, y, rowh = 0, y + rowh, 0
    pos[(name, k)] = (x, y)
    x += im.width
    rowh = max(rowh, im.height)
sheet = Image.new('RGBA', (WIDTH, y + rowh))
for name, k, im in flat:
    sheet.alpha_composite(im, pos[(name, k)])
meta = {}
for name, imgs, m in images:
    m['f'] = [list(pos[(name, k)]) for k in range(len(imgs))]
    meta[name] = m
os.makedirs(OUT, exist_ok=True)
sheet.save(os.path.join(OUT, 'tibia.png'), optimize=True)
with open(os.path.join(OUT, 'tibia.json'), 'w') as f:
    json.dump(meta, f, separators=(',', ':'))
print(len(meta), 'pieces', sheet.size, os.path.getsize(os.path.join(OUT, 'tibia.png')), 'bytes')
