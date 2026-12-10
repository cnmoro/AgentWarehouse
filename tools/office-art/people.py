#!/usr/bin/env python3
"""Builds public/static/office/people.png: office workers composed from the Universal LPC Spritesheet
Character Generator's layers (body, head, hair, shirt, trousers or skirt, shoes, tie, glasses, beard),
recoloured with its palettes. Each person is one row of 4 direction rows x 14 frames of 64x64:
walk (9 frames), sitting on a chair (1), idle (2), spare (2).

  git clone --depth 1 --filter=blob:none --sparse \
    https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator.git lpcgen
  (then a sparse checkout of the layers named below, see README in this folder)
  python3 tools/office-art/people.py path/to/lpcgen public/static/office/people.png
"""
import json, os, random, sys
from PIL import Image

LPC = sys.argv[1]
OUT = sys.argv[2]
COUNT = int(sys.argv[3]) if len(sys.argv) > 3 else 40
F = 64

def pal(material, version='ulpc'):
    return json.load(open(f'{LPC}/palette_definitions/{material}/{material}_{version}.json'))

BODY, CLOTH, HAIR = pal('body'), pal('cloth'), pal('hair')
BASE = {'body': BODY['light'], 'cloth': CLOTH['white'], 'hair': HAIR['orange']}

def hexrgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))

def recolor(im, material, target):
    if material is None:
        return im
    src = [hexrgb(c) for c in BASE[material]]
    dst = [hexrgb(c) for c in target]
    m = {s: d for s, d in zip(src, dst)}
    px = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, a = px[x, y]
            if a and (r, g, b) in m:
                px[x, y] = m[(r, g, b)] + (a,)
    return im

def sheet(path, anim):
    f = f'{LPC}/spritesheets/{path}/{anim}.png'
    return Image.open(f).convert('RGBA') if os.path.exists(f) else None

SHIRTS = ['longsleeve/longsleeve2_buttoned', 'longsleeve/longsleeve2_polo', 'longsleeve/longsleeve2',
          'longsleeve/longsleeve2_cardigan', 'shortsleeve/tshirt', 'shortsleeve/shortsleeve_polo']
HAIR_M = ['plain', 'parted', 'messy1', 'swoop', 'buzzcut', 'balding', 'curly_short', 'afro', 'bangs', 'page']
HAIR_F = ['bob', 'bob_side_part', 'long', 'long_straight', 'bangs_bun', 'pixie', 'curly_short', 'afro', 'bangs']
SKINS = ['light', 'amber', 'olive', 'taupe', 'bronze', 'brown', 'black']
HAIRC = ['black', 'black', 'raven', 'dark_brown', 'dark_brown', 'chestnut', 'chestnut', 'light_brown', 'blonde', 'sandy', 'gold', 'ginger', 'redhead', 'gray', 'dark_gray', 'platinum']
SHIRTC = ['white', 'sky', 'blue', 'navy', 'bluegray', 'slate', 'gray', 'pink', 'rose', 'lavender', 'teal', 'forest', 'green', 'yellow', 'tan', 'maroon', 'red', 'charcoal']
PANTSC = ['charcoal', 'black', 'navy', 'gray', 'slate', 'brown', 'walnut', 'tan', 'bluegray']
TIEC = ['red', 'maroon', 'navy', 'blue', 'forest', 'black', 'purple']
SHOEC = ['black', 'brown', 'walnut', 'charcoal', 'leather']

def pick_hair_color(r):
    names = [c for c in HAIRC if c in HAIR]
    return r.choice(names)

def person(seed):
    r = random.Random(seed)
    female = r.random() < 0.45
    sex = 'female' if female else 'male'
    thin = 'thin' if female else 'male'
    skin = BODY[r.choice(SKINS)]
    hairc = HAIR[pick_hair_color(r)]
    layers = [  # (zPos, path, material, palette)
        (10, f'body/bodies/{sex}', 'body', skin),
        (15, f'feet/shoes/basic/{thin}', 'cloth', CLOTH[r.choice(SHOEC)]),
    ]
    if female and r.random() < 0.45:
        layers.append((20, 'legs/skirts/plain/thin', 'cloth', CLOTH[r.choice(PANTSC + ['maroon', 'navy', 'tan'])]))
    else:
        layers.append((20, f'legs/pants/{thin}', 'cloth', CLOTH[r.choice(PANTSC)]))
    layers.append((35, f'torso/clothes/{r.choice(SHIRTS)}/{sex}', 'cloth', CLOTH[r.choice(SHIRTC)]))
    layers.append((100, f'head/heads/human/{sex}', 'body', skin))
    if not female and r.random() < 0.35:
        layers.append((90, 'neck/tie/necktie/male', 'cloth', CLOTH[r.choice(TIEC)]))
    if not female and r.random() < 0.3:
        layers.append((110, f"beards/{r.choice(['beard/trimmed', 'beard/5oclock_shadow', 'mustache/basic'])}", 'hair', hairc))
    if r.random() < 0.25:
        layers.append((115, f"facial/glasses/{r.choice(['glasses', 'round'])}/adult", None, None))
    layers.append((120, f"hair/{r.choice(HAIR_F if female else HAIR_M)}/adult", 'hair', hairc))
    layers.sort(key=lambda l: l[0])
    out = Image.new('RGBA', (14 * F, 4 * F))
    for anim, col0, cols, srccols in (('walk', 0, 9, range(9)), ('sit', 9, 1, [2]), ('idle', 10, 2, range(2))):
        frame = Image.new('RGBA', (len(list(srccols)) * F, 4 * F))
        for _, path, mat, target in layers:
            s = sheet(path, anim)
            if s is None:
                continue
            s = recolor(s, mat, target)
            for i, c in enumerate(srccols):
                piece = s.crop((c * F, 0, (c + 1) * F, 4 * F))
                frame.alpha_composite(piece, (i * F, 0))
        out.alpha_composite(frame, (col0 * F, 0))
    return out

def main():
    atlas = Image.new('RGBA', (14 * F, 4 * F * COUNT))
    for i in range(COUNT):
        atlas.alpha_composite(person(1000 + i * 7919), (0, i * 4 * F))
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    atlas.save(OUT, optimize=True)
    print(OUT, atlas.size, os.path.getsize(OUT))

main()
