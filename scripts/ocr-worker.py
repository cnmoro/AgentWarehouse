#!/usr/bin/env python3
"""OCR worker for images pasted into the page (lib/image.js).

Reads one JSON object per line on stdin ({"id": 1, "image": "<base64>"}) and
answers one per line on stdout ({"id": 1, "text": "..."} or {"id": 1, "error":
"..."}). The engine is faster-paddle; argv[1] is the model size (tiny, small,
medium). It is loaded once, at start, and the first line out is {"ready": true}.
With "format": "markdown" in the request the image is read by faster-indra
instead (headings, lists, tables), loaded on the first such request.
Everything else goes to stderr, never to stdout.
"""
import html
import json
import re
import sys

size = sys.argv[1] if len(sys.argv) > 1 else "small"
out = sys.stdout
sys.stdout = sys.stderr  # a stray print from a library must not break the protocol


def reply(obj):
    out.write(json.dumps(obj, ensure_ascii=False) + "\n")
    out.flush()


def cell_text(cell):
    cell = html.unescape(re.sub(r"<br\s*/?>", " ", cell))
    return " ".join(cell.split()).replace("|", "\\|")


def span(attrs, name):
    found = re.search(name + r'="(\d+)"', attrs)
    return min(int(found.group(1)), 200) if found else 1


def pipe_table(match):
    """One of faster-indra's HTML tables as a pipe table. Those have no merged
    cells: the text goes in the first cell of a span and the others stay empty."""
    grid = {}
    for r, row in enumerate(re.findall(r"<tr>(.*?)</tr>", match.group(1), re.S)):
        c = 0
        for attrs, text in re.findall(r"<t[hd]([^>]*)>(.*?)</t[hd]>", row, re.S):
            while (r, c) in grid:  # taken by a rowspan from above
                c += 1
            cols = span(attrs, "colspan")
            for y in range(span(attrs, "rowspan")):
                for x in range(cols):
                    grid[r + y, c + x] = "" if x or y else cell_text(text)
            c += cols
    if not grid:
        return ""
    height, width = (max(k[i] for k in grid) + 1 for i in (0, 1))
    lines = ["| " + " | ".join(grid.get((r, c), "") for c in range(width)) + " |" for r in range(height)]
    lines.insert(1, "| " + " | ".join(["---"] * width) + " |")
    return "\n".join(lines)


indra = None


def markdown(image):
    global indra
    if indra is None:
        import faster_indra

        indra = faster_indra.OcrEngine()
    text = str(indra.ocr_base64(image).get("markdown") or "")
    return re.sub(r"<table>(.*?)</table>", pipe_table, text, flags=re.S)


try:
    from faster_paddle import OcrEngine

    engine = OcrEngine(model_size=size)
except Exception as e:  # noqa: BLE001
    reply({"fatal": f"{type(e).__name__}: {e}"})
    sys.exit(1)

reply({"ready": True})
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
    except ValueError:
        continue
    try:
        if req.get("format") == "markdown":
            text = markdown(req["image"])
        else:
            text = str(engine.ocr_base64(req["image"]).get("text") or "")
        reply({"id": req.get("id"), "text": text})
    except Exception as e:  # noqa: BLE001
        reply({"id": req.get("id"), "error": f"{type(e).__name__}: {e}"})
