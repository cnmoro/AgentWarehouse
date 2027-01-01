#!/usr/bin/env python3
"""Ranks texts by how close they are in meaning to a query, with a static embedding model already on this machine
(the one the session-recall skill uses). Reads {"query", "texts"} and prints the indexes, best first. Exits 3 when
there is no model, so the caller stops asking."""
import glob
import json
import os
import sys

HOME = os.path.expanduser("~")
MODELS = [os.environ.get("SESSION_RECALL_MODEL", "")] + [
    os.path.join(HOME, ".cache/huggingface/hub", name, "snapshots/*")
    for name in ("models--cnmoro--static-nomic-384-pten-v2", "models--cnmoro--static-nomic-384-pten",
                 "models--minishlab--potion-base-2M")
]


def load():
    try:
        from model2vec import StaticModel
        for pattern in MODELS:
            for path in sorted(glob.glob(pattern)) if pattern else []:
                return StaticModel.from_pretrained(path)
    except Exception:  # not installed, or a model that does not load
        pass
    sys.exit(3)


def main():
    model = load()
    import numpy as np
    ask = json.load(sys.stdin)
    vectors = model.encode(ask["texts"]).astype("float32")
    query = model.encode([ask["query"]])[0].astype("float32")
    vectors /= np.linalg.norm(vectors, axis=1, keepdims=True) + 1e-9
    query /= np.linalg.norm(query) + 1e-9
    scores = vectors @ query
    print(json.dumps([int(i) for i in np.argsort(-scores)[:60] if scores[i] > 0.2]))


if __name__ == "__main__":
    main()
