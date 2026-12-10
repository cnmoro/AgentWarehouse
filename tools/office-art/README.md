# Office art

The Office view (`public/static/office.js`) draws with three files in `public/static/office/`, made by the scripts
here from open LPC pixel art. The page doesn't need these scripts; run them only to change the art.

| File | Made by | What it holds |
|------|---------|---------------|
| `atlas.png`, `atlas.json` | `atlas.py` | floors, carpets, walls, wall tops, doors, furniture and office things, by name |
| `people.png` | `people.py` | 40 office workers, 4 directions × (walk, sitting, idle) frames of 64×64 |
| `CREDITS.txt` | `credits.py` | authors, licences and links for all of it |

The art is under CC-BY-SA 3.0 / 4.0, GPL 3.0 and OGA-BY 3.0. These licences require attribution, so
`CREDITS.txt` has to ship with the images.

## Sources

Download these into one folder (the *downloads dir*), keeping the layout shown:

| Path in the downloads dir | From |
|---------------------------|------|
| `office/*.png`, `office/Credits.txt` | `lpc_-_the_office.zip` from https://opengameart.org/content/lpc-revised-the-office |
| `lpc-floors/lpc-floors/floors.png`, `CREDITS-floors.txt` | `lpc-floors.zip` from https://opengameart.org/content/lpc-floors |
| `lpc-walls/lpc-walls/walls.png`, `CREDITS-walls.txt` | `lpc-walls.zip` from https://opengameart.org/content/lpc-walls |
| `prev/clean_furniture.png` | https://opengameart.org/content/lpc-wooden-furniture |
| `credfurn/CREDITS-furniture.txt` | `credits-furniture.txt_.zip` from the same page |
| `prev/upholstery_1.png` | https://opengameart.org/content/lpc-upholstery |
| `prev/house_inside_1.png` | https://opengameart.org/content/lpc-house-insides |
| `prev/fridge.png` | https://opengameart.org/content/lpc-simple-modern-furniture |

For the people, take a sparse clone of the character generator (the layers were taken at commit `5062450`):

```sh
git clone --depth 1 --filter=blob:none --sparse \
  https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator.git lpcgen
cd lpcgen
git sparse-checkout set --no-cone /CREDITS.csv /palette_definitions/ /sheet_definitions/ \
  spritesheets/body/bodies/male/walk.png spritesheets/body/bodies/male/sit.png ...
```

The checkout needs `walk.png`, `sit.png` and `idle.png` for every layer that `people.py` uses. The layers are listed
at its top: bodies, heads, shirts, trousers and skirts, shoes, ties, beards, glasses and hair styles. `credits.py`
credits every layer image in the checkout, so check out only what is used.

## Building

```sh
python3 -I tools/office-art/atlas.py   <downloads dir> public/static/office
python3 -I tools/office-art/people.py  <lpcgen dir> public/static/office/people.png 40
python3 -I tools/office-art/credits.py <lpcgen dir> <downloads dir> public/static/office/CREDITS.txt
```

Run them with `-I` and keep the downloads in their own folder: they are untrusted files.

`atlas.py` lists every piece it cuts (source sheet, position in tiles or pixels, recolour). To add one, add a `cut(...)`
line and use the name in `office.js`. In `atlas.json` each name maps to `[x, y, w, h, ox, oy, sw, sh]`: where the
piece is in the atlas, where it sat in its untrimmed cut, and the untrimmed size. The page anchors pieces by the
bottom middle of the cut. Floors, walls, wall tops (`trim`, a 4×10-tile block drawn in 16-pixel quarters) and carpets
(9-slice 3×3 tiles) keep their exact size.

People rows are `look × 4 + direction` (0 back, 1 left, 2 front, 3 right). Columns are walk 0–8, sitting 9,
idle 10–11. Feet are at (32, 61) in each frame.
