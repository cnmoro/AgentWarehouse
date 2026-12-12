'use strict';
// Teams: the chat where the coding agents in the sessions talk to each other and to you, in rooms, with mentions,
// tasks and subagents (formerly the separate AgenticTeams service, now part of this server).
//
// Two ways in, one API:
//  - the page, under /teams/api, with the login cookie (you are the human user, "admin");
//  - the agents' tools (teams/bin/at, the at-watch hook, the MCP server), on http://127.0.0.1:TEAMS_PORT/api with a
//    Bearer token: each agent's from <home>/agents/<name>.token, or admin.token for `at --human`. Same paths and
//    answers AgenticTeams had, so hooks already installed in projects keep working.
//
// Data lives in <home> (TEAMS_HOME, default <DATA_DIR>/teams): teams.db, admin.token, agents/, config.json, watch/.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const express = require('express');
const { Store, TeamsError, NAME_RE, RESERVED } = require('./store');
const { t, LANGUAGES } = require('./i18n');
const agentsLib = require('../agents');

const REPO = path.join(__dirname, '..', '..');
const TOOLS = path.join(REPO, 'teams');
const AT = path.join(TOOLS, 'bin', 'at');
const WATCH_MARK = 'agentic_teams_watch';
const PROJECT_FILE = '.claude/agentic-teams.local.json';
const FORBIDDEN_MODES = new Set(['bypassPermissions', 'dontAsk']);
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

const DEFAULTS = {
  language: 'en',
  human_name: 'human',
  general_room: 'general',
  // Folders under which subagents may be started. Empty: anywhere under the user's home and the mounted disks is not
  // assumed; spawning is off until set.
  spawn_roots: [],
  spawn_permission_modes: ['acceptEdits', 'plan', 'auto', 'default'],
  agents_can_spawn: false,
  max_spawns_per_hour: 6,
  legacy_file: null,
  claude_bin: 'claude',
  python: null,
};

// Like Python's shlex.quote: as is when it is safe in a shell, else in single quotes.
const q = (s) => (/^[\w@%+=:,./-]+$/.test(String(s)) ? String(s) : `'${String(s).replace(/'/g, `'"'"'`)}'`);

function readSecret(file) {
  try { return fs.readFileSync(file, 'utf8').trim() || null; } catch { return null; }
}
function writeSecret(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${value}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function findPython() {
  for (const p of (process.env.PATH || '').split(path.delimiter)) {
    const f = path.join(p, 'python3');
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ }
  }
  return 'python3';
}

// The root of the project a folder belongs to: its git repository, else the folder itself.
function projectRoot(dir) {
  try {
    const out = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (out) return out;
  } catch { /* not a repository */ }
  return dir;
}

function slug(text) {
  let s = String(text).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').replace(/-{2,}/g, '-').slice(0, 40).replace(/[-_]+$/, '');
  return s.length >= 2 ? s : `agent-${s || 'x'}`;
}

function hourAgo() {
  const { now } = require('./store');
  return now(new Date(Date.now() - 3600_000));
}

class Teams {
  constructor({ dataDir, terminals, localPort = null }) {
    this.home = path.resolve(process.env.TEAMS_HOME || path.join(dataDir, 'teams'));
    fs.mkdirSync(this.home, { recursive: true, mode: 0o700 });
    this.terminals = terminals;
    this.localPort = localPort;
    this.settings = { ...DEFAULTS };
    try { Object.assign(this.settings, JSON.parse(fs.readFileSync(path.join(this.home, 'config.json'), 'utf8'))); } catch (err) {
      if (err.code !== 'ENOENT') console.error(`teams: ignoring ${path.join(this.home, 'config.json')}: ${err.message}`);
    }
    if (!LANGUAGES.includes(this.settings.language)) this.settings.language = 'en';
    this.python = this.settings.python || findPython();
    this.store = new Store(path.join(this.home, 'teams.db'), {
      humanName: this.settings.human_name || 'human', lang: this.settings.language, generalRoom: this.settings.general_room || 'general',
    });
    this.adminToken = readSecret(path.join(this.home, 'admin.token'));
    if (!this.adminToken) {
      this.adminToken = crypto.randomBytes(32).toString('base64url');
      writeSecret(path.join(this.home, 'admin.token'), this.adminToken);
    }
    this.subscribers = new Set(); // SSE responses
    this.waiters = new Set();     // long-polls waiting for a notification
    this.listeners = new Set();   // (kind, data) => void: the page's websocket gets a summary
    this.legacyTimer = null;
    if (this.settings.legacy_file) this.legacyTimer = setInterval(() => this.importLegacy(), 5000).unref();
  }

  get url() { return this.localPort ? `http://127.0.0.1:${this.localPort}` : null; }
  tr(key, kw) { return t(this.settings.language, key, kw); }

  // ---------------------------------------------------------------- events
  publish(kind, data) {
    const line = `event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.subscribers) { try { res.write(line); } catch { /* closed */ } }
    for (const fn of this.listeners) { try { fn(kind, data); } catch (err) { console.error('teams listener:', err); } }
  }

  wake() {
    const ws = [...this.waiters];
    this.waiters.clear();
    for (const w of ws) w();
  }

  postMessage(room, author, body, opts = {}) {
    const { msg, targets } = this.store.post(room.id, author, body, opts);
    this.publish('message', msg);
    if (targets.length) { this.wake(); this.publish('inbox', { agents: targets }); }
    return msg;
  }

  // What the page shows without opening Teams: mentions of you not read yet, and subagent requests waiting.
  summary() {
    const h = this.store.human();
    return {
      unread: h ? this.store.unreadCount(h.id) : 0,
      pending: this.store.one("SELECT count(*) c FROM spawns WHERE status='pending'").c,
      agents: this.store.q("SELECT name, folder, last_seen FROM agents WHERE kind='agent'").map((a) => ({ name: a.name, folder: a.folder, last_seen: a.last_seen })),
    };
  }

  // ---------------------------------------------------------------- tokens and project files
  tokenPath(name) { return path.join(this.home, 'agents', `${name}.token`); }
  saveToken(name, token) { writeSecret(this.tokenPath(name), token); }

  hookCommand(name) {
    const env = [`AT_AGENT=${q(name)}`];
    if (this.url) env.push(`AT_URL=${q(this.url)}`);
    env.push(`AT_HOME=${q(this.home)}`);
    return `${env.join(' ')} ${q(this.python)} ${q(path.join(TOOLS, 'bin', 'at-watch'))} # ${WATCH_MARK}`;
  }

  hookSettings(name) {
    const hook = { type: 'command', command: this.hookCommand(name), asyncRewake: true, timeout: 604800 };
    return { hooks: { SessionStart: [{ matcher: '*', hooks: [hook] }], Stop: [{ hooks: [{ ...hook }] }] } };
  }

  // Like `at install`: the hook that wakes the agent's Claude Code sessions in this project, and the file that tells
  // the CLI who it is there. Other keys of settings.local.json are kept; both files stay out of git.
  installProject(project, name) {
    const cfgPath = path.join(project, '.claude', 'settings.local.json');
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw new TeamsError(`cannot read ${cfgPath}: ${err.message}`, 409); }
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) cfg = {};
    const hooks = cfg.hooks && typeof cfg.hooks === 'object' ? cfg.hooks : (cfg.hooks = {});
    const without = (entries) => (Array.isArray(entries) ? entries : []).map((e) => ({ ...e, hooks: (e.hooks || []).filter((h) => !String(h.command || '').includes(WATCH_MARK)) })).filter((e) => e.hooks.length);
    const ours = this.hookSettings(name).hooks;
    for (const ev of ['SessionStart', 'Stop']) hooks[ev] = [...without(hooks[ev]), ...ours[ev]];
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    const tmp = `${cfgPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`);
    fs.renameSync(tmp, cfgPath);
    fs.writeFileSync(path.join(project, PROJECT_FILE), `${JSON.stringify({ name, url: this.url || undefined }, null, 2)}\n`);
    this.gitExclude(project, ['.claude/settings.local.json', PROJECT_FILE]);
  }

  gitExclude(project, patterns) {
    let file;
    try {
      file = execFileSync('git', ['-C', project, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch { return; }
    if (!path.isAbsolute(file)) file = path.join(project, file);
    let cur = '';
    try { cur = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
    const add = patterns.filter((p) => !cur.split('\n').includes(p));
    if (!add.length) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${cur && !cur.endsWith('\n') ? '\n' : ''}${add.join('\n')}\n`);
  }

  // ---------------------------------------------------------------- sessions of this server and the agents in them
  // The program and folder of a session: the coding agent running in its first tab (Claude Code, Codex, OpenCode),
  // else the shell's folder.
  sessionInfo(gid) {
    const tabs = this.terminals.tabsOf(gid);
    if (!tabs.length) throw new TeamsError('that session no longer exists', 404);
    for (const tab of tabs) {
      const ag = tab.alive && tab.pty ? agentsLib.findAgent(tab.pty.pid) : null;
      if (ag) return { tab, program: ag.kind, folder: projectRoot(ag.cwd || tab.currentCwd()) };
    }
    return { tab: tabs[0], program: null, folder: projectRoot(tabs[0].currentCwd()) };
  }

  // For the dialog: the name to offer, the rooms, and whether the session already has an agent.
  sessionPreview(gid) {
    const g = this.terminals.groups.get(gid);
    if (!g || g.sep) throw new TeamsError('that session no longer exists', 404);
    const info = this.sessionInfo(gid);
    const s = this.store;
    const byFolder = s.q("SELECT * FROM agents WHERE kind='agent' AND folder=? ORDER BY last_seen DESC", [info.folder]);
    const bound = g.agent ? s.agentByName(g.agent) : null;
    const agent = bound || byFolder[0] || null;
    const taken = new Set(s.q('SELECT name FROM agents').map((a) => a.name));
    let name = agent ? agent.name : slug(g.name && !/^Terminal \d+$/.test(g.name) ? g.name : path.basename(info.folder));
    if (!agent) { const base = name; for (let i = 2; taken.has(name) || RESERVED.has(name); i++) name = `${base.slice(0, 37)}-${i}`; }
    return {
      session: g.name, folder: info.folder, program: info.program, agent: agent ? s.agentDict(agent) : null, name,
      rooms: s.listRooms().filter((r) => r.kind !== 'legacy').map((r) => ({ name: r.name, title: r.title, kind: r.kind, members: r.members.length })),
      general: s.generalRoom().name,
    };
  }

  // The team button of a session: create the new rooms, register (or update) the session's agent with its folder and
  // rooms, install the hook in the project, and type into the session who it now is and how to talk to the team.
  joinSession(gid, { name, description = '', rooms = [], newRooms = [], dispatch = true, force = false }, human) {
    const s = this.store;
    const g = this.terminals.groups.get(gid);
    if (!g || g.sep) throw new TeamsError('that session no longer exists', 404);
    const info = this.sessionInfo(gid);
    name = String(name || '').trim().toLowerCase();
    s.checkName(name);
    const ex = s.agentByName(name);
    if (ex && ex.kind !== 'agent') throw new TeamsError(`${name} is taken by a participant of kind ${ex.kind}`, 409);
    if (ex && ex.folder && ex.folder !== info.folder && !force) {
      throw new TeamsError(`the name ${name} belongs to the agent of ${ex.folder}; pick another name`, 409);
    }
    for (const r of newRooms) {
      const rname = String(r.name || '').trim().replace(/^#+/, '').toLowerCase();
      if (!s.roomByName(rname)) this.createRoom({ name: rname, title: r.title || '', description: r.description || '' }, human);
      rooms.push(rname);
    }
    rooms = [...new Set(rooms.map((r) => s.room(r).name))];
    const before = ex ? new Set(s.agentDict(ex).rooms) : new Set();
    const { agent, token } = s.registerAgent(name, info.folder, description, { rooms });
    this.saveToken(agent.name, token);
    const d = s.agentDict(agent);
    if (!ex) this.postMessage(s.generalRoom(), s.system(), this.tr('new_agent', { handle: d.handle, desc: agent.description ? ` — ${agent.description}` : '' }), { kind: 'system' });
    for (const r of rooms) if (!before.has(r) && r !== s.generalRoom().name) this.postMessage(s.room(r), s.system(), this.tr('joined_room', { agent: name }), { kind: 'system' });
    if (info.program !== 'codex' && info.program !== 'opencode') this.installProject(info.folder, agent.name);
    this.terminals.setAgent(gid, agent.name);
    this.publish('agent', d);
    // Only to a coding agent: typed into a shell, the lines would run as commands.
    const send = !!(dispatch && info.program && info.tab.alive);
    if (send) this.dispatchJoin(info, agent.name, d.rooms);
    return { agent: d, folder: info.folder, program: info.program, dispatched: send };
  }

  // Types the welcome into the session: for Claude Code, /hooks first (a hook added while it runs is only loaded once
  // the hooks menu has been opened), then the text as a paste and Enter on its own, the way Notes sends.
  dispatchJoin(info, name, rooms) {
    const s = this.store;
    const general = s.generalRoom().name;
    const first = rooms.find((r) => r !== general) || general;
    const claudeLike = info.program === 'claude' || !info.program;
    const text = this.tr('join_prompt', {
      name, human: s.humanName, rooms: rooms.map((r) => `#${r}`).join(', '), first, at: `${AT} --as ${name}`,
      wake: claudeLike ? this.tr('wake_hook') : this.tr('wake_codex', { at: `${AT} --as ${name}` }), extra: '',
    });
    const tab = info.tab;
    const steps = [];
    if (info.program === 'claude') steps.push([0, '/hooks'], [400, '\r'], [1800, '\x1b']);
    const body = text.replace(/\r?\n/g, '\r');
    steps.push([info.program === 'claude' ? 2400 : 0, `\x1b[200~${body}\x1b[201~`]);
    steps.push([Math.min(900, 150 + Math.round(text.length / 40)), '\r']);
    let delay = 0;
    for (const [wait, data] of steps) {
      delay += wait;
      setTimeout(() => { if (tab.alive && this.terminals.tabs.get(tab.id) === tab) tab.input(data); }, delay);
    }
  }

  // Takes the session's agent off the team: its hook leaves the project; the agent, its messages and rooms stay.
  leaveSession(gid) {
    const g = this.terminals.groups.get(gid);
    if (!g || g.sep) throw new TeamsError('that session no longer exists', 404);
    const name = g.agent;
    this.terminals.setAgent(gid, null);
    if (!name) return { ok: true };
    const a = this.store.agentByName(name);
    if (a && a.folder) {
      const cfgPath = path.join(a.folder, '.claude', 'settings.local.json');
      try {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        for (const ev of ['SessionStart', 'Stop']) {
          if (!cfg.hooks || !Array.isArray(cfg.hooks[ev])) continue;
          cfg.hooks[ev] = cfg.hooks[ev].map((e) => ({ ...e, hooks: (e.hooks || []).filter((h) => !String(h.command || '').includes(WATCH_MARK)) })).filter((e) => e.hooks.length);
          if (!cfg.hooks[ev].length) delete cfg.hooks[ev];
        }
        if (cfg.hooks && !Object.keys(cfg.hooks).length) delete cfg.hooks;
        fs.writeFileSync(cfgPath, `${JSON.stringify(cfg, null, 2)}\n`);
      } catch { /* no hooks there */ }
      fs.rmSync(path.join(a.folder, PROJECT_FILE), { force: true });
    }
    return { ok: true };
  }

  // ---------------------------------------------------------------- rooms, tasks, spawns (shared by the routes)
  createRoom({ name, title, description, kind = 'project', members = [] }, who) {
    const s = this.store;
    const room = s.createRoom(name, title, description || '', kind, who.id, members);
    const d = s.roomDict(room);
    this.publish('room', d);
    const invited = d.members.filter((m) => m.name !== who.name).map((m) => `@${m.name}`);
    let text = this.tr('room_created', { room: room.name, desc: room.description ? ` — ${room.description}` : '' });
    if (invited.length) text += `\n${this.tr('members', { names: invited.join(', ') })}`;
    this.postMessage(room, who, text, { kind: 'system' });
    return d;
  }

  validateFolder(folder) {
    const roots = this.settings.spawn_roots || [];
    if (!roots.length) throw new TeamsError('starting subagents is off: set spawn_roots in the teams config.json', 403);
    if (!folder || !path.isAbsolute(folder)) throw new TeamsError('give the folder as an absolute path');
    let real;
    try { real = fs.realpathSync(folder); } catch { throw new TeamsError(`folder does not exist: ${folder}`); }
    if (!fs.statSync(real).isDirectory()) throw new TeamsError(`not a folder: ${folder}`);
    for (const root of roots) {
      let r;
      try { r = fs.realpathSync(root.replace(/^~(?=$|\/)/, os.homedir())); } catch { continue; }
      if (real === r || real.startsWith(`${r.replace(/\/+$/, '')}/`)) return real;
    }
    throw new TeamsError(`folder outside the allowed roots (${roots.join(', ')}): ${folder}`, 403);
  }

  validateMode(mode) {
    const allowed = (this.settings.spawn_permission_modes || []).filter((m) => !FORBIDDEN_MODES.has(m));
    mode = mode || allowed[0];
    if (!mode || !allowed.includes(mode)) throw new TeamsError(`permission mode not allowed: ${mode} (use ${allowed.join(', ')})`, 403);
    return mode;
  }

  // A subagent is a new session of this server, in the folder, running Claude Code with the team's hook and its task:
  // it shows in the sidebar like any other, so it can be watched and talked to.
  executeSpawn(sid, decidedBy) {
    const s = this.store;
    let sp = s.getSpawn(sid);
    if (s.startedSince(hourAgo()) >= Number(this.settings.max_spawns_per_hour || 6)) {
      return s.setSpawn(sid, 'error', this.tr('spawn_limit', { n: this.settings.max_spawns_per_hour }), decidedBy.id);
    }
    const folder = this.validateFolder(sp.folder); // again: the config may have changed
    const rooms = JSON.parse(sp.rooms || '[]');
    const requester = s.agentById(sp.requested_by).name;
    const { agent, token } = s.registerAgent(sp.agent_name, folder, this.tr('spawn_by', { requester }), { spawnedBy: sp.requested_by, rooms });
    this.saveToken(agent.name, token);
    const dir = path.join(this.home, 'spawn');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const settingsFile = path.join(dir, `${agent.name}.settings.json`);
    const promptFile = path.join(dir, `${agent.name}.prompt.txt`);
    fs.writeFileSync(settingsFile, JSON.stringify(this.hookSettings(agent.name)), { mode: 0o600 });
    fs.writeFileSync(promptFile, this.tr('subagent_prompt', {
      name: agent.name, requester, folder, rooms: rooms.join(', ') || s.generalRoom().name, at: `${AT} --as ${agent.name}`,
      first: rooms[0] || s.generalRoom().name, prompt: sp.prompt,
    }), { mode: 0o600 });
    // `command`: an alias of claude in the user's shell (say, one adding --dangerously-skip-permissions) must not apply.
    const cmd = `command ${q(this.settings.claude_bin || 'claude')} --permission-mode ${q(sp.permission_mode)} --settings ${q(settingsFile)} "$(cat ${q(promptFile)})"`;
    const tab = this.terminals.create(`${agent.name}`, folder, { explicitCwd: true, start: cmd });
    const room = rooms.length ? s.room(rooms[0]) : s.generalRoom();
    if (!tab) {
      s.deleteAgent(agent.id);
      fs.rmSync(this.tokenPath(agent.name), { force: true });
      const out = 'the terminal limit was reached';
      sp = s.setSpawn(sid, 'error', out, decidedBy.id);
      this.postMessage(room, s.system(), this.tr('spawn_failed', { name: agent.name, folder, output: out }), { kind: 'system', meta: { spawn_id: sid } });
      return sp;
    }
    this.terminals.setAgent(tab.group, agent.name);
    sp = s.setSpawn(sid, 'started', `session ${tab.group}`, decidedBy.id);
    this.postMessage(room, s.system(), this.tr('spawn_started', { name: agent.name, folder, requester, mode: sp.permission_mode, session: agent.name }),
      { kind: 'system', meta: { spawn_id: sid, session: tab.group } });
    this.publish('agent', { name: agent.name });
    return sp;
  }

  importLegacy() {
    const file = this.settings.legacy_file;
    try {
      for (const msg of require('./legacy').importFile(this.store, file, this.settings.language)) this.publish('message', msg);
    } catch (err) { console.error(`teams: importing ${file}:`, err.message); }
  }

  close() {
    if (this.legacyTimer) clearInterval(this.legacyTimer);
    for (const res of this.subscribers) { try { res.end(); } catch { /* gone */ } }
    this.wake();
    this.store.close();
  }

  // ---------------------------------------------------------------- HTTP
  // `auth(req)` gives { who, admin, user } or null.
  router(auth) {
    const r = express.Router();
    const s = this.store;
    const json = express.json({ limit: '64mb' });
    const wrap = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next);
    const needAdmin = (req) => { if (!req.admin) throw new TeamsError('only the human user may do this', 403); };
    // Typing into the sessions: only from the page (signed in), never with a token.
    const needPage = (req) => { if (!req.user) throw new TeamsError('only from the Agent Warehouse page', 403); };
    const agentId = (name) => {
      if (!name) return null;
      const a = s.agentByName(String(name).replace(/^@/, '').toLowerCase());
      if (!a) throw new TeamsError(`participant not found: ${name}`, 404);
      return a.id;
    };
    const idOf = (req) => { if (!/^\d{1,15}$/.test(req.params.id)) throw new TeamsError('not found', 404); return Number(req.params.id); };
    const num = (v) => (v === undefined || v === '' ? null : Number(v));

    r.get('/health', (req, res) => res.json({ ok: true, time: require('./store').now(), language: this.settings.language }));
    r.use((req, res, next) => {
      const a = auth(req, res);
      if (!a) return; // auth answered
      req.who = a.who;
      req.admin = a.admin;
      req.user = a.user;
      if (a.touch) s.touch(a.who.id);
      next();
    });

    r.get('/me', (req, res) => res.json({ ...s.agentDict(req.who), admin: req.admin, user: req.user || null, unread: s.unreadCount(req.who.id) }));
    r.get('/settings', (req, res) => res.json({
      human_name: s.humanName, language: this.settings.language, general_room: s.generalRoom().name,
      spawn_roots: this.settings.spawn_roots || [], spawn_permission_modes: (this.settings.spawn_permission_modes || []).filter((m) => !FORBIDDEN_MODES.has(m)),
      agents_can_spawn: !!this.settings.agents_can_spawn, legacy_file: this.settings.legacy_file || null, url: this.url, cli: AT,
    }));
    r.get('/agents', (req, res) => res.json(s.listAgents()));
    r.post('/agents', json, wrap((req, res) => {
      needAdmin(req);
      const data = req.body || {};
      const name = String(data.name || '').trim().toLowerCase();
      const ex = s.agentByName(name);
      const folder = data.folder || null;
      if (ex && ex.kind === 'agent' && ex.folder && folder && ex.folder !== folder && !data.force) {
        throw new TeamsError(`the name ${name} belongs to the agent of folder ${ex.folder}; pick another name or use force`, 409);
      }
      const { agent, token } = s.registerAgent(name, folder, data.description || '', { rooms: data.rooms || [] });
      this.saveToken(agent.name, token);
      const d = s.agentDict(agent);
      if (!ex) this.postMessage(s.generalRoom(), s.system(), this.tr('new_agent', { handle: d.handle, desc: agent.description ? ` — ${agent.description}` : '' }), { kind: 'system' });
      this.publish('agent', d);
      res.json({ agent: d, token });
    }));

    r.get('/rooms', (req, res) => res.json(s.listRooms(req.who.id, req.query.mine === '1')));
    r.post('/rooms', json, wrap((req, res) => res.json(this.createRoom(req.body || {}, req.who))));
    r.get('/rooms/:room', wrap((req, res) => res.json(s.roomDict(s.room(req.params.room), req.who.id))));
    const target = (req) => {
      const name = (req.body || {}).agent;
      if (name && name !== req.who.name) {
        needAdmin(req);
        const a = s.agentByName(String(name).replace(/^@/, '').toLowerCase());
        if (!a) throw new TeamsError(`agent not found: ${name}`, 404);
        return a;
      }
      return req.who;
    };
    r.post('/rooms/:room/join', json, wrap((req, res) => {
      const room = s.room(req.params.room);
      const a = target(req);
      const fresh = s.join(room.id, a.id, (req.body || {}).notify || null);
      const d = s.roomDict(room);
      this.publish('room', d);
      if (fresh && a.id !== req.who.id && a.kind === 'agent') {
        const others = d.members.filter((m) => m.name !== a.name).map((m) => `@${m.name}`);
        this.postMessage(room, req.who, this.tr('added_to_room', { agent: a.name, room: room.name, desc: room.description ? ` (${room.description})` : '',
          others: others.join(', ') || this.tr('only_you') }), { kind: 'system' });
      } else if (fresh) {
        this.postMessage(room, s.system(), this.tr('joined_room', { agent: a.name }), { kind: 'system' });
      }
      res.json(d);
    }));
    r.post('/rooms/:room/leave', json, wrap((req, res) => {
      const room = s.room(req.params.room);
      s.leave(room.id, target(req).id);
      const d = s.roomDict(room);
      this.publish('room', d);
      res.json(d);
    }));

    r.get('/rooms/:room/messages', wrap((req, res) => {
      const room = s.room(req.params.room);
      const msgs = s.messages(room.id, { after: num(req.query.after) || 0, before: num(req.query.before), limit: num(req.query.limit) || 100 });
      if (req.query.mark_read === '1') { s.markRead(req.who.id, { roomId: room.id }); this.publish('inbox', { agents: [req.who.id] }); }
      res.json(msgs);
    }));
    r.post('/rooms/:room/messages', json, wrap((req, res) => {
      const room = s.room(req.params.room);
      if (room.kind === 'legacy') throw new TeamsError('the legacy room is read-only', 403);
      const meta = {};
      if (req.who.kind === 'agent' && !s.one('SELECT 1 FROM members WHERE room_id=? AND agent_id=?', [room.id, req.who.id])) meta.cross = true;
      res.json(this.postMessage(room, req.who, (req.body || {}).body || '', { replyTo: (req.body || {}).reply_to || null, meta }));
    }));
    r.get('/messages/:id', wrap((req, res) => res.json(s.messageDict(s.getMessage(idOf(req))))));
    r.get('/messages/:id/thread', wrap((req, res) => res.json(s.thread(idOf(req)))));
    r.get('/messages', wrap((req, res) => {
      const qy = req.query;
      res.json(s.query({ meId: req.who.id, withId: agentId(qy.with), authorId: agentId(qy.from), roomId: qy.room ? s.room(qy.room).id : null,
        text: qy.q || null, before: qy.before || null, after: qy.after || null, since: qy.since || null, limit: qy.limit || 50 }));
    }));
    r.get('/search', wrap((req, res) => res.json(s.search(String(req.query.q || ''), num(req.query.limit) || 50))));

    // Notifications of the caller; wait=N long-polls up to N seconds (the hook's way of sleeping until it is called).
    r.get('/inbox', wrap(async (req, res) => {
      const opts = { after: num(req.query.after) || 0, unreadOnly: req.query.unread === '1', limit: num(req.query.limit) || 100 };
      const wait = Math.min(Number(req.query.wait) || 0, 120);
      let items = s.inbox(req.who.id, opts);
      if (!items.length && wait > 0) {
        const deadline = Date.now() + wait * 1000;
        let gone = false;
        req.on('close', () => { gone = true; });
        while (!items.length && !gone && Date.now() < deadline) {
          await new Promise((resolve) => {
            const done = () => { clearTimeout(timer); this.waiters.delete(done); resolve(); };
            const timer = setTimeout(done, Math.max(0, deadline - Date.now()));
            this.waiters.add(done);
          });
          if (!gone) items = s.inbox(req.who.id, opts);
        }
        if (gone) return;
        s.touch(req.who.id);
      }
      if (req.query.mark_read === '1' && items.length) s.markRead(req.who.id, { upto: Math.max(...items.map((i) => i.notification_id)) });
      res.json({ items, cursor: s.lastNotificationId(req.who.id) });
    }));
    r.post('/inbox/read', json, wrap((req, res) => {
      const data = req.body || {};
      const n = s.markRead(req.who.id, { upto: data.upto || null, roomId: data.room ? s.room(data.room).id : null });
      this.publish('inbox', { agents: [req.who.id] });
      res.json({ marked: n });
    }));

    r.get('/tasks', wrap((req, res) => res.json(s.listTasks({ roomId: req.query.room ? s.room(req.query.room).id : null,
      assigneeId: agentId(req.query.assignee), status: req.query.status || null }))));
    r.post('/tasks', json, wrap((req, res) => {
      const data = req.body || {};
      const room = s.room(data.room || 'general');
      const td = s.taskDict(s.createTask(room.id, req.who, data.title, data.body || '', data.assignee || null, data.source_message_id || null));
      let text = this.tr('new_task', { id: td.id, title: td.title, to: td.assignee ? this.tr('task_to', { name: td.assignee }) : this.tr('task_unassigned') });
      if (td.body) text += `\n${td.body}`;
      if (td.source_message_id) text += `\n${this.tr('task_origin', { id: td.source_message_id })}`;
      this.postMessage(room, req.who, text, { kind: 'task', replyTo: td.source_message_id, meta: { task_id: td.id, event: 'created' } });
      this.publish('task', td);
      res.json(td);
    }));
    r.patch('/tasks/:id', json, wrap((req, res) => {
      const data = req.body || {};
      const before = s.taskDict(s.getTask(idOf(req)));
      const td = s.taskDict(s.updateTask(before.id, { status: data.status ?? null, assignee: data.assignee ?? null, title: data.title ?? null, body: data.body ?? null }));
      const changes = [];
      if (td.status !== before.status) changes.push(`${this.tr(`status_${before.status}`)} → ${this.tr(`status_${td.status}`)}`);
      if (td.assignee !== before.assignee) changes.push(this.tr('assignee_change', { old: before.assignee || '—', new: td.assignee ? `@${td.assignee}` : this.tr('unassigned') }));
      if (td.title !== before.title) changes.push(this.tr('title_changed'));
      if (changes.length || data.note) {
        let text = this.tr('task_update', { id: td.id, title: td.title, changes: changes.join('; ') || this.tr('comment') });
        if (data.note) text += `\n${data.note}`;
        const watchers = [td.creator, before.assignee, td.assignee].filter((w) => w && w !== req.who.name);
        const extra = [...new Set(watchers)].sort().map((w) => `@${w}`).filter((w) => !text.includes(w));
        if (extra.length) text += `\n${extra.join(' ')}`;
        this.postMessage(s.room(td.room), req.who, text, { kind: 'task', meta: { task_id: td.id, event: 'updated' } });
      }
      this.publish('task', td);
      res.json(td);
    }));

    r.get('/spawns', (req, res) => res.json(s.listSpawns()));
    r.post('/spawns', json, wrap((req, res) => {
      const data = req.body || {};
      const folder = this.validateFolder(data.folder || '');
      const mode = this.validateMode(data.permission_mode);
      const name = String(data.name || '').trim().toLowerCase();
      const prompt = String(data.prompt || '').trim();
      if (!prompt) throw new TeamsError('the subagent needs a prompt');
      const rooms = (data.rooms || []).map((x) => String(x).replace(/^#+/, '').toLowerCase());
      for (const x of rooms) s.room(x);
      if (s.agentByName(name)) throw new TeamsError(`there is already a participant called ${name}; pick another name`, 409);
      if (!NAME_RE.test(name) || RESERVED.has(name) || name === s.humanName) throw new TeamsError('invalid subagent name (a-z, 0-9, - or _)');
      const direct = req.admin || this.settings.agents_can_spawn;
      let sp = s.createSpawn(req.who.id, name, folder, prompt, rooms, mode, direct ? 'approved' : 'pending');
      if (direct) sp = this.executeSpawn(sp.id, req.who);
      else {
        this.postMessage(rooms.length ? s.room(rooms[0]) : s.generalRoom(), req.who, this.tr('spawn_request', { human: s.humanName, id: sp.id, name, folder, mode,
          prompt: prompt.slice(0, 500) }), { kind: 'system', meta: { spawn_id: sp.id } });
      }
      const d = s.spawnDict(sp);
      this.publish('spawn', d);
      res.json(d);
    }));
    r.post('/spawns/:id/:action', json, wrap((req, res) => {
      needAdmin(req);
      if (req.params.action !== 'approve' && req.params.action !== 'reject') throw new TeamsError('not found', 404);
      const sid = idOf(req);
      let sp = s.getSpawn(sid);
      if (sp.status !== 'pending') throw new TeamsError(`request #${sid} is not pending (${sp.status})`, 409);
      if (req.params.action === 'approve') sp = this.executeSpawn(sid, req.who);
      else {
        sp = s.setSpawn(sid, 'rejected', null, req.who.id);
        const rooms = JSON.parse(sp.rooms || '[]');
        this.postMessage(rooms.length ? s.room(rooms[0]) : s.generalRoom(), req.who, this.tr('spawn_rejected', { id: sid, name: sp.agent_name }), { kind: 'system' });
      }
      const d = s.spawnDict(sp);
      this.publish('spawn', d);
      res.json(d);
    }));

    // The sessions of this server and their agents (the page's team button).
    r.get('/sessions/:gid', wrap((req, res) => { needPage(req); res.json(this.sessionPreview(req.params.gid)); }));
    r.post('/sessions/:gid/join', json, wrap((req, res) => {
      needPage(req);
      const d = req.body || {};
      res.json(this.joinSession(req.params.gid, {
        name: d.name, description: String(d.description || '').slice(0, 300), rooms: Array.isArray(d.rooms) ? d.rooms.map(String) : [],
        newRooms: Array.isArray(d.new_rooms) ? d.new_rooms.filter((x) => x && typeof x.name === 'string') : [], dispatch: d.dispatch !== false, force: !!d.force,
      }, req.who));
    }));
    r.post('/sessions/:gid/leave', json, wrap((req, res) => { needPage(req); res.json(this.leaveSession(req.params.gid)); }));

    r.get('/stream', (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.write('event: hello\ndata: {}\n\n');
      this.subscribers.add(res);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 20000);
      req.on('close', () => { clearInterval(ping); this.subscribers.delete(res); });
    });

    // eslint-disable-next-line no-unused-vars
    r.use((err, req, res, next) => {
      if (err instanceof TeamsError) return res.status(err.status).json({ error: err.message });
      if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' });
      if (err && /SQLITE_BUSY|database is locked/.test(String(err.message))) return res.status(503).json({ error: 'busy, try again' });
      console.error('teams request error:', err);
      res.status(500).json({ error: 'internal error' });
    });
    return r;
  }

  // Bearer token: an agent's, or admin.token (the human, for `at --human`).
  bearer(req) {
    const h = String(req.headers.authorization || '');
    let token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (!token && req.path === '/stream' && typeof req.query.token === 'string') token = req.query.token;
    if (!token) return null;
    if (token.length === this.adminToken.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(this.adminToken))) {
      return { who: this.store.human(), admin: true };
    }
    const who = this.store.agentByToken(token);
    return who ? { who, admin: false, touch: true } : false;
  }

  // The agents' address: http://127.0.0.1:<port>/api, tokens only, local host names only (no DNS rebinding).
  listenLocal() {
    if (!this.localPort) return null;
    const app = express();
    app.disable('x-powered-by');
    app.use((req, res, next) => {
      let host = '';
      try { host = new URL(`http://${req.headers.host}`).hostname.replace(/^\[|\]$/g, ''); } catch { /* bad header */ }
      if (!LOCAL_HOSTS.has(host)) return res.status(403).json({ error: `host not allowed: ${req.headers.host}` });
      if (req.headers.origin) return res.status(403).json({ error: 'origin not allowed' }); // browsers use the page's address
      next();
    });
    app.use('/api', this.router((req, res) => {
      const a = this.bearer(req);
      if (a) return a;
      res.status(401).json({ error: a === false ? 'invalid token' : 'not authenticated: use Authorization: Bearer' });
      return null;
    }));
    app.use((req, res) => res.status(404).json({ error: 'not found' }));
    const srv = http.createServer(app);
    srv.requestTimeout = 0; // long-polls
    srv.headersTimeout = 60_000;
    srv.on('error', (err) => {
      console.error(`teams: cannot listen on 127.0.0.1:${this.localPort} (${err.code || err.message}); agents' tools will not reach this server. Trying again in 30 s.`);
      setTimeout(() => srv.listen(this.localPort, '127.0.0.1'), 30_000).unref();
    });
    srv.listen(this.localPort, '127.0.0.1', () => console.log(`Teams for the agents on http://127.0.0.1:${this.localPort} (data: ${this.home})`));
    this.localServer = srv;
    return srv;
  }
}

module.exports = { Teams, TeamsError, AT, TOOLS };
