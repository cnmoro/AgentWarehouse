# Office art

The Office view (`public/static/office.js`) draws everything from `public/static/office/tibia.png`, using the map of
its pieces in `tibia.json`. `tibia.py` makes both from the OpenTibia Sprite Pack. The page doesn't need these
scripts; run them only to change the art.

| File | What it is |
|------|------------|
| `otsp.py` | reads the pack's client files (`.dat` 10.41 and `.spr`) and renders any item or outfit whole |
| `tibia.py` | renders the pieces the office uses (floors, walls, doors, furniture, plants, lamps, four outfits with their colour masks), draws the monitor and keyboard the pack doesn't have, and packs them all into one sheet |

The pack is CC BY 4.0, so `public/static/office/CREDITS.txt` (the licence notice and the pack's `AUTHORS.md`) has to
ship with the image.

## Rebuilding

```sh
curl -LO https://github.com/peonso/opentibia_sprite_pack/raw/master/client_files/otsp.dat
curl -LO https://github.com/peonso/opentibia_sprite_pack/raw/master/client_files/otsp.spr
python3 -I tools/office-art/tibia.py otsp.dat otsp.spr public/static/office
```

The pieces are listed by name at the top of `tibia.py` (`ITEMS`, `OUTFITS`), with the pack's item ids. To look for
other pieces, `python3 -I tools/office-art/otsp.py otsp.dat otsp.spr <out dir>` writes catalogue pages with every
item and its id.

## How the projection works

Tibia-style maps are square tiles seen from above and from the south-east. Anything with height is drawn shifted up
and to the left, so walls show their top and one face and run in two directions. A piece's image is `w*32 × h*32`
pixels; its bottom-right 32×32 is the tile it stands on, and the rest reaches up-left over the tiles behind it. Tiles
are drawn row by row from the top, and each tile's things are drawn in order. Each thing lifts the ones above it by
its *elevation* (a table lifts what stands on it by 8 px). People are drawn after the things on their tile, shifted
8 px up-left, or 0 px when seated.
