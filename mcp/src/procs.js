'use strict';
// Which processes run in which terminal (Linux). Every shell of Agent Warehouse gets WT_RUNNING_FILE=<data>/shells/<tab>.running,
// so a process says by itself which tab it belongs to, without asking the server.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const AGENTS = ['claude', 'codex', 'opencode', 'agy'];

function stat(pid) {
  try {
    const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
    return { pid: +pid, state: f[0], ppid: +f[1], pgrp: +f[2], session: +f[3], tty: +f[4], tpgid: +f[5], started: +f[19] };
  } catch {
    return null;
  }
}

function argv(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0$/, '').split('\0');
  } catch {
    return [];
  }
}

function environment(pid) {
  const env = {};
  try {
    for (const part of fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')) {
      const i = part.indexOf('=');
      if (i > 0) env[part.slice(0, i)] = part.slice(i + 1);
    }
  } catch { /* another user's, or gone */ }
  return env;
}

function cwd(pid) {
  try { return fs.readlinkSync(`/proc/${pid}/cwd`).replace(/ \(deleted\)$/, ''); } catch { return null; }
}

// The program a command line runs: "claude", also when it is "node /path/codex.js".
function programName(args) {
  if (!args.length || !args[0]) return '';
  let name = path.basename(args[0].split(' ')[0]);
  if (/^(node|nodejs|bun|deno|python[0-9.]*)$/.test(name)) {
    const script = args.slice(1).find((a) => !a.startsWith('-'));
    if (script) name = path.basename(script).replace(/\.(c|m)?js$|\.py$/, '');
  }
  return name.replace(/^-/, '');
}

const tabOf = (env, shells) => {
  const file = env.WT_RUNNING_FILE || '';
  if (!file.startsWith(shells) || !file.endsWith('.running')) return null;
  const id = file.slice(shells.length, -'.running'.length);
  return /^[0-9a-f]{1,32}$/.test(id) ? id : null;
};

function readAll() {
  const out = new Map();
  let entries = [];
  try { entries = fs.readdirSync('/proc'); } catch { return out; }
  for (const e of entries) {
    if (!/^\d+$/.test(e)) continue;
    const s = stat(e);
    if (s) out.set(s.pid, s);
  }
  return out;
}

class Processes {
  constructor(dataDir) {
    this.shells = path.join(path.resolve(dataDir), 'shells') + path.sep;
    this.cache = null;
    this.at = 0;
  }

  // Map: tab id -> { shell, members } (the shell of the tab and every process of its terminal session).
  tabs({ maxAge = 800 } = {}) {
    if (this.cache && Date.now() - this.at < maxAge) return this.cache;
    const all = readAll();
    const shells = new Map();
    for (const s of all.values()) {
      if (s.session !== s.pid || !s.tty) continue; // a terminal's shell leads its session
      const tab = tabOf(environment(s.pid), this.shells);
      // Not a terminal that a program of the tab opened itself (tmux, script): its parent is in the tab too.
      if (!tab || tabOf(environment(s.ppid), this.shells) === tab) continue;
      const other = shells.get(tab);
      if (!other || other.started < s.started) shells.set(tab, s);
    }
    const bySession = new Map();
    for (const s of all.values()) {
      if (!bySession.has(s.session)) bySession.set(s.session, []);
      bySession.get(s.session).push(s);
    }
    this.cache = new Map([...shells].map(([tab, shell]) => [tab, { shell, members: bySession.get(shell.pid) || [] }]));
    this.at = Date.now();
    return this.cache;
  }

  // What is in one tab: the agent running there (if any), what is in the foreground, and where.
  inspect(tabId, options) {
    const t = this.tabs(options).get(tabId);
    if (!t) return { running: false, agent: null, foreground: null, cwd: null };
    const { shell, members } = t;
    const now = stat(shell.pid) || shell;
    let agent = null;
    let front = null;
    for (const m of [...members].sort((a, b) => a.pid - b.pid)) {
      if (m.pid === shell.pid || m.state === 'Z') continue;
      const args = argv(m.pid);
      const kind = programName(args);
      const foreground = m.pgrp === now.tpgid;
      if (foreground && (!front || m.pid === now.tpgid)) front = { pid: m.pid, name: kind, args };
      // The one in the foreground wins; among several, the first (a wrapper rather than its child).
      if (AGENTS.includes(kind) && (!agent || (foreground && !agent.foreground))) agent = { kind, pid: m.pid, args, foreground, started: m.started };
    }
    if (agent) {
      agent.env = environment(agent.pid);
      agent.cwd = cwd(agent.pid);
    }
    return {
      running: true, shellPid: shell.pid, agent,
      // null: the shell is at its prompt (or running a builtin of its own).
      foreground: now.tpgid === shell.pid ? null : front || { pid: now.tpgid, name: programName(argv(now.tpgid)), args: argv(now.tpgid) },
      cwd: (agent && agent.cwd) || cwd(shell.pid),
    };
  }

  // Files a process (or a child of it) holds open whose path matches.
  // Whether the terminal of a process takes keys one by one, as a full-screen program or a line editor does. While it
  // does not (the program is still starting, or has died), what is typed stays as text for the shell to run.
  rawMode(pid) {
    try {
      const fd = fs.openSync(`/proc/${pid}/fd/0`, fs.constants.O_RDONLY | fs.constants.O_NOCTTY | fs.constants.O_NONBLOCK);
      try {
        return /(^|\s)-icanon(\s|$)/.test(execFileSync('stty', ['-a'], { encoding: 'utf8', stdio: [fd, 'pipe', 'ignore'], timeout: 2000 }));
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return false;
    }
  }

  // The agent of a terminal is the one at its front, reading keys: the only state in which it is safe to type to it.
  listening(tabId, pid) {
    const a = this.inspect(tabId, { maxAge: 0 }).agent;
    return !!a && a.foreground && (pid === undefined || a.pid === pid) && this.rawMode(a.pid);
  }

  openFiles(pid, pattern) {
    const out = [];
    const t = [...this.tabs().values()].find((x) => x.members.some((m) => m.pid === pid));
    const pids = [pid, ...(t ? t.members.filter((m) => m.ppid === pid).map((m) => m.pid) : [])];
    for (const p of pids) {
      let fds = [];
      try { fds = fs.readdirSync(`/proc/${p}/fd`); } catch { continue; }
      for (const fd of fds) {
        try {
          const target = fs.readlinkSync(`/proc/${p}/fd/${fd}`);
          if (pattern.test(target)) out.push(target);
        } catch { /* closed meanwhile */ }
      }
    }
    return out;
  }
}

module.exports = { Processes, programName, environment, AGENTS };
