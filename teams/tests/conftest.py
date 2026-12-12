"""Test fixtures: the warehouse's teams server on a random port, in a child process, with an isolated AT_HOME."""
import json
import os
import socket
import stat
import sys
import sqlite3
import subprocess
import time
import urllib.request
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))

FAKE_CLAUDE = """#!/bin/sh
# Fake 'claude' for tests: records its argv (one per line) and pretends to start a session.
for a in "$@"; do printf '%s\\n----\\n' "$a"; done > "$(dirname "$0")/argv.txt"
pwd > "$(dirname "$0")/cwd.txt"
echo "bg-session-1234"
"""


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class Server:
    """The teams server of the warehouse (lib/teams, through tests/serve.js) in a child process."""

    def __init__(self, home, settings):
        self.home = home
        self.port = free_port()
        self.control = free_port()
        self.url = f"http://127.0.0.1:{self.port}"
        self.settings = settings

    def start(self):
        (self.home / "config.json").write_text(json.dumps(self.settings))
        env = dict(os.environ, TEAMS_HOME=str(self.home), TEAMS_PORT=str(self.port), CONTROL_PORT=str(self.control),
                   NODE_NO_WARNINGS="1")
        self.proc = subprocess.Popen(["node", str(REPO / "tests" / "serve.js")], env=env,
                                     stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        for _ in range(100):
            try:
                with urllib.request.urlopen(self.url + "/api/health", timeout=2):
                    break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError(self.proc.stderr.read().decode() if self.proc.poll() is not None else "server did not start")
        self.admin = (self.home / "admin.token").read_text().strip()
        self.store = StoreView(self.home / "teams.db")

    def stop(self):
        self.proc.terminate()
        self.proc.wait(10)

    def import_legacy(self, path):
        r = urllib.request.Request(f"http://127.0.0.1:{self.control}/legacy", data=json.dumps({"file": str(path)}).encode(),
                                   method="POST")
        with urllib.request.urlopen(r, timeout=30) as resp:
            return json.loads(resp.read())


    def req(self, method, path, body=None, token=None, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(self.url + path, data=data, method=method)
        r.add_header("Content-Type", "application/json")
        if token:
            r.add_header("Authorization", f"Bearer {token}")
        for k, v in (headers or {}).items():
            r.add_header(k, v)
        try:
            with urllib.request.urlopen(r, timeout=30) as resp:
                return resp.status, json.loads(resp.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null")

    def register(self, name, folder="/tmp", rooms=()):
        st, d = self.req("POST", "/api/agents", {"name": name, "folder": folder, "rooms": list(rooms)}, self.admin)
        assert st == 200, d
        return d["token"]


class StoreView:
    """Read-only look at the server's database, for assertions."""

    def __init__(self, path):
        self.path = path

    def one(self, sql, args=()):
        db = sqlite3.connect(self.path)
        db.row_factory = sqlite3.Row
        try:
            return db.execute(sql, args).fetchone()
        finally:
            db.close()

    def agent_by_name(self, name):
        return self.one("SELECT * FROM agents WHERE name=?", (name,))


@pytest.fixture
def env(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    roots = tmp_path / "projects"
    roots.mkdir()
    bindir = tmp_path / "fakebin"
    bindir.mkdir()
    fake = bindir / "claude"
    fake.write_text(FAKE_CLAUDE)
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("AT_HOME", str(home))
    monkeypatch.delenv("AT_AGENT", raising=False)
    monkeypatch.delenv("AT_TOKEN", raising=False)
    srv = Server(home, {"spawn_roots": [str(roots)], "claude_bin": str(fake), "legacy_file": None})
    monkeypatch.setenv("AT_URL", srv.url)
    srv.start()
    srv.tmp = tmp_path
    srv.roots = roots
    srv.fakebin = bindir
    yield srv
    srv.stop()
