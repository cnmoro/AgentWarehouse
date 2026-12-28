#!/usr/bin/env python3
"""OCR worker for images pasted into the page (lib/image.js).

Reads one JSON object per line on stdin ({"id": 1, "image": "<base64>"}) and
answers one per line on stdout ({"id": 1, "text": "..."} or {"id": 1, "error":
"..."}). The engine is faster-indra, loaded once, at start, and the first line
out is {"ready": true}. The answer is plain text, or Markdown (headings, lists,
tables) with "format": "markdown" in the request. Everything else goes to
stderr, never to stdout.
"""
import html
import json
import re
import sys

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


def pipe_tables(markdown):
    return re.sub(r"<table>(.*?)</table>", pipe_table, markdown, flags=re.S)


try:
    from faster_indra import OcrEngine

    engine = OcrEngine()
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
        result = engine.ocr_base64(req["image"])
        if req.get("format") == "markdown":
            text = pipe_tables(str(result.get("markdown") or ""))
        else:
            text = str(result.get("text") or "")
        reply({"id": req.get("id"), "text": text})
    except Exception as e:  # noqa: BLE001
        reply({"id": req.get("id"), "error": f"{type(e).__name__}: {e}"})
