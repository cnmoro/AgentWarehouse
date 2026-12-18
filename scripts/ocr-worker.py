#!/usr/bin/env python3
"""OCR worker for images pasted into the page (lib/image.js).

Reads one JSON object per line on stdin ({"id": 1, "image": "<base64>"}) and
answers one per line on stdout ({"id": 1, "text": "..."} or {"id": 1, "error":
"..."}). The engine is faster-paddle; argv[1] is the model size (tiny, small,
medium). It is loaded once, at start, and the first line out is {"ready": true}.
Everything else goes to stderr, never to stdout.
"""
import json
import sys

size = sys.argv[1] if len(sys.argv) > 1 else "small"
out = sys.stdout
sys.stdout = sys.stderr  # a stray print from a library must not break the protocol


def reply(obj):
    out.write(json.dumps(obj, ensure_ascii=False) + "\n")
    out.flush()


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
        result = engine.ocr_base64(req["image"])
        reply({"id": req.get("id"), "text": str(result.get("text") or "")})
    except Exception as e:  # noqa: BLE001
        reply({"id": req.get("id"), "error": f"{type(e).__name__}: {e}"})
