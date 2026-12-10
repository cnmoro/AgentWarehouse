"""Writes public/static/office/CREDITS.txt: who made the art in atlas.png and people.png, under which licences.

usage: python3 tools/office-art/credits.py <lpcgen dir> <downloads dir> <out file>

The people part comes from the character generator's CREDITS.csv, for every layer image present in <lpcgen dir>
(the sparse checkout made for people.py holds exactly the layers it uses). The rest comes from the CREDITS files
shipped with each pack, copied in whole as those packs ask.
"""
import csv
import os
import sys

LPC, SRC, OUT = sys.argv[1], sys.argv[2], sys.argv[3]

HEAD = """Art in this folder (atlas.png, people.png) is open pixel art from the Liberated Pixel Cup (LPC) family, cut,
recoloured and packed by tools/office-art/ in the Agent Warehouse repository. It keeps the licences of its sources:
CC-BY-SA 3.0 / 4.0, GPL 3.0 and OGA-BY 3.0 (the packs below list which apply to what). Modified files are shared
under the same terms. Thanks to every artist named here.

Licences:
  CC-BY-SA 3.0  https://creativecommons.org/licenses/by-sa/3.0/
  CC-BY-SA 4.0  https://creativecommons.org/licenses/by-sa/4.0/
  GPL 3.0       https://www.gnu.org/licenses/gpl-3.0.html
  OGA-BY 3.0    https://opengameart.org/content/oga-by-30-faq
"""

PACKS = [
    ('Furniture, office things: "LPC Revised - The Office"', 'Eliza Wyatt (ElizaWy), Lanea Zimmerman (Sharm); submitted by Death\'s Darling',
     'OGA-BY 3.0', 'https://opengameart.org/content/lpc-revised-the-office', 'office/Credits.txt'),
    ('Floors: "[LPC] Floors"', 'bluecarrot16 and others (see below)', 'CC-BY-SA 4.0', 'https://opengameart.org/content/lpc-floors',
     'lpc-floors/lpc-floors/CREDITS-floors.txt'),
    ('Walls: "[LPC] Walls"', 'bluecarrot16 and others (see below)', 'CC-BY-SA 3.0', 'https://opengameart.org/content/lpc-walls',
     'lpc-walls/lpc-walls/CREDITS-walls.txt'),
    ('Desks, shelves, tables, chairs, counters: "LPC Wooden Furniture" (clean_furniture.png)', 'bluecarrot16 and others (see below)',
     'CC-BY-SA 3.0 / GPL 3.0', 'https://opengameart.org/content/lpc-wooden-furniture', 'credfurn/CREDITS-furniture.txt'),
    ('Sofas, armchairs, ottoman: "LPC Upholstery" (upholstery_1.png)', 'bluecarrot16, based on works by Lanea Zimmerman (Sharm) and others',
     'CC-BY 3.0 / CC-BY-SA 3.0 / GPL 3.0 / OGA-BY 3.0', 'https://opengameart.org/content/lpc-upholstery', None),
    ('Plants, clock, rugs, kitchen pieces: "LPC House Insides" (house_inside_1.png)', 'Lanea Zimmerman (Sharm), submitted by William.Thompsonj',
     'CC-BY-SA 3.0 / GPL 3.0', 'https://opengameart.org/content/lpc-house-insides', None),
    ('Fridge: "LPC simple modern furniture" (fridge.png)', 'o10001771, with Lanea Zimmerman (Sharm)',
     'CC-BY-SA 3.0 / GPL 3.0', 'https://opengameart.org/content/lpc-simple-modern-furniture', None),
]

out = [HEAD, '\n=== Office, furniture, floors and walls (atlas.png)\n']
for title, who, lic, url, credits in PACKS:
    out.append(f'\n{title}\n  by {who}\n  {lic}\n  {url}\n')
for title, who, lic, url, credits in PACKS:
    if credits:
        with open(os.path.join(SRC, credits), encoding='utf-8', errors='replace') as f:
            text = f.read().strip()
        out.append(f'\n--- {os.path.basename(credits)} (from {url}) ---\n\n{text}\n')

out.append('\n\n=== People (people.png)\n\nComposed from layers of the Universal LPC Spritesheet Character Generator\n'
           '(https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator). Each layer, by its authors:\n')
used = set()
for root, _, files in os.walk(os.path.join(LPC, 'spritesheets')):
    for name in files:
        if name.endswith('.png'):
            used.add(os.path.relpath(os.path.join(root, name), os.path.join(LPC, 'spritesheets')))
groups = {}
with open(os.path.join(LPC, 'CREDITS.csv'), encoding='utf-8') as f:
    for row in csv.DictReader(f):
        fn = row['filename'].strip()
        if fn in used:
            key = (row['authors'].strip(), row['licenses'].strip(), row['urls'].strip())
            groups.setdefault(key, []).append(fn)
for (authors, lic, urls), files in sorted(groups.items(), key=lambda kv: sorted(kv[1])[0]):
    out.append('\n' + '\n'.join(f'  {x}' for x in sorted(files)))
    out.append(f'\n    by {authors}\n    {lic}\n')
    for u in urls.split(','):
        if u.strip():
            out.append(f'    {u.strip()}\n')
missing = sorted(used - {f for fs in groups.values() for f in fs})
if missing:
    raise SystemExit(f'no credits for: {missing}')

with open(OUT, 'w', encoding='utf-8') as f:
    f.write(''.join(out))
print(OUT, len(groups), 'groups of layers', sum(len(v) for v in groups.values()), 'files')
