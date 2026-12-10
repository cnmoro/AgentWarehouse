"""Reads the OpenTibia Sprite Pack's client files (otsp.dat + otsp.spr, protocol 10.41).

  from otsp import Pack
  pack = Pack('path/to/otsp.dat', 'path/to/otsp.spr')
  pack.items[id], pack.outfits[id]  -> Thing (flags, size, layers, patterns, frames, sprite ids)
  pack.sprite(n)                     -> 32x32 RGBA image
  pack.render(thing, x=0, y=0, z=0, frame=0, layer=0) -> RGBA image of the whole thing (w*32 x h*32);
      the bottom right 32x32 is the tile the thing stands on, the rest reaches up and left.

Run directly to write a numbered catalogue of every item:  python3 -I otsp.py <dat> <spr> <out dir>
"""
import struct
import sys

from PIL import Image, ImageDraw

# Attribute codes from version 10.10 on (OTClient's ThingAttr); the value is how many bytes follow.
SIZES = {0x00: 2, 0x08: 2, 0x09: 2, 0x16: 4, 0x19: 4, 0x1A: 2, 0x1D: 2, 0x1E: 2, 0x21: 2, 0x23: 2}
NAMES = {0x00: 'ground', 0x01: 'border', 0x02: 'bottom', 0x03: 'top', 0x04: 'container', 0x05: 'stackable',
         0x0C: 'unwalkable', 0x0D: 'unmovable', 0x0E: 'blockMissile', 0x0F: 'unpathable', 0x11: 'pickup',
         0x12: 'hangable', 0x13: 'hookSouth', 0x14: 'hookEast', 0x15: 'rotatable', 0x16: 'light', 0x19: 'offset',
         0x1A: 'elevation', 0x1B: 'lying', 0x1C: 'animateAlways', 0x1F: 'fullGround', 0x20: 'ignoreLook'}


class Thing:
    def __init__(self, tid):
        self.id = tid
        self.flags = {}


class Pack:
    def __init__(self, dat, spr):
        self.spr = open(spr, 'rb').read()
        _, self.count = struct.unpack_from('<II', self.spr, 0)
        d = open(dat, 'rb').read()
        _, ni, no, ne, nm = struct.unpack_from('<IHHHH', d, 0)
        p = 12
        self.items, self.outfits, self.effects = {}, {}, {}
        for kind, first, last in (('items', 100, ni), ('outfits', 1, no), ('effects', 1, ne), ('missiles', 1, nm)):
            store = getattr(self, kind, {})
            for tid in range(first, last + 1):
                t, p = self._thing(d, p, tid)
                store[tid] = t
            setattr(self, kind, store)
        self._cache = {}

    def _thing(self, d, p, tid):
        t = Thing(tid)
        while True:
            a = d[p]
            p += 1
            if a == 0xFF:
                break
            if a == 0x22:  # market: category, trade as, show as, name, profession, level
                p += 6
                n = struct.unpack_from('<H', d, p)[0]
                t.flags['market'] = d[p + 2:p + 2 + n].decode('latin-1')
                p += 2 + n + 4
                continue
            n = SIZES.get(a, 0)
            v = d[p:p + n]
            p += n
            name = NAMES.get(a, hex(a))
            if a == 0x00:
                v = struct.unpack('<H', v)[0]
            elif a == 0x16:
                v = struct.unpack('<HH', v)
            elif a == 0x19:
                v = struct.unpack('<hh', v)
            elif a == 0x1A:
                v = struct.unpack('<H', v)[0]
            else:
                v = True if not n else v
            t.flags[name] = v
        t.w, t.h = d[p], d[p + 1]
        p += 2
        if t.w > 1 or t.h > 1:
            p += 1  # exact size
        t.layers, t.px, t.py, t.pz, t.frames = d[p:p + 5]
        p += 5
        n = t.w * t.h * t.layers * t.px * t.py * t.pz * t.frames
        t.sprites = list(struct.unpack_from(f'<{n}I', d, p))
        p += 4 * n
        return t, p

    def sprite(self, n):
        if n in self._cache:
            return self._cache[n]
        img = Image.new('RGBA', (32, 32))
        if 0 < n <= self.count:
            off = struct.unpack_from('<I', self.spr, 8 + (n - 1) * 4)[0]
            if off:
                size = struct.unpack_from('<H', self.spr, off + 3)[0]
                p = off + 5
                end = p + size
                px = img.load()
                i = 0
                while p < end and i < 1024:
                    skip, run = struct.unpack_from('<HH', self.spr, p)
                    p += 4
                    i += skip
                    for _ in range(run):
                        if i < 1024:
                            px[i % 32, i // 32] = (self.spr[p], self.spr[p + 1], self.spr[p + 2], 255)
                        p += 3
                        i += 1
        self._cache[n] = img
        return img

    def index(self, t, wx, wy, layer, x, y, z, frame):
        return ((((((frame * t.pz + z) * t.py + y) * t.px + x) * t.layers + layer) * t.h + wy) * t.w + wx)

    def render(self, t, x=0, y=0, z=0, frame=0, layer=0):
        img = Image.new('RGBA', (t.w * 32, t.h * 32))
        for wy in range(t.h):
            for wx in range(t.w):
                s = t.sprites[self.index(t, wx, wy, layer, x % t.px, y % t.py, z % t.pz, frame % t.frames)]
                img.alpha_composite(self.sprite(s), ((t.w - 1 - wx) * 32, (t.h - 1 - wy) * 32))
        return img


if __name__ == '__main__':
    pack = Pack(sys.argv[1], sys.argv[2])
    out = sys.argv[3]
    ids = sorted(pack.items)
    per = 400
    for page in range(0, len(ids), per):
        chunk = ids[page:page + per]
        cols = 20
        sheet = Image.new('RGBA', (cols * 72, ((len(chunk) + cols - 1) // cols) * 84), (40, 40, 48, 255))
        dr = ImageDraw.Draw(sheet)
        for k, tid in enumerate(chunk):
            t = pack.items[tid]
            im = pack.render(t)
            if im.width > 64 or im.height > 64:
                im.thumbnail((64, 64))
            cx, cy = (k % cols) * 72, (k // cols) * 84
            sheet.alpha_composite(im, (cx + 64 - im.width, cy + 76 - im.height))
            dr.text((cx + 2, cy + 1), str(tid), fill=(255, 255, 0, 255))
        sheet.save(f'{out}/items-{page // per:02d}.png')
    print(len(pack.items), 'items', len(pack.outfits), 'outfits', pack.count, 'sprites')
