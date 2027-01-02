"""Censors personal data and secrets: {"text": ...} on stdin, {"text": ...} on stdout.

Organisations, places and dates are kept: they are what tells one piece of work from another.
"""
import json
import sys

from tinyzpii import PIIDetector
from tinyzpii.labels import LABELS

KEEP = {"ORG", "LOCATION", "DATE", "AGE"}

detector = PIIDetector(labels=[name for name in LABELS if name not in KEEP])
text = json.load(sys.stdin)["text"]
json.dump({"text": detector.redact(text)}, sys.stdout)
