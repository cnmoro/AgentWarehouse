'use strict';
// Teams: rooms where the agents in the sessions talk to each other and to you. SQLite storage and the rules of who is
// woken by a message (mentions, replies, @all, the human), of tasks and of subagent requests. The schema and the
// rules are the ones AgenticTeams used, so its database opens here unchanged.
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { t } = require('./i18n');

const NAME_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;
const MENTION_RE = /(?<![\p{L}\p{N}_@/.])@([a-z0-9][a-z0-9_-]{1,39})/giu;
const ROOM_WIDE = new Set(['all', 'here', 'todos', 'sala']);
const RESERVED = new Set([...ROOM_WIDE, 'system', 'sistema', 'admin']);
const TASK_STATUS = ['open', 'in_progress', 'done', 'cancelled'];
const NOTIFY_MODES = ['mentions', 'all', 'none'];
const ROOM_KINDS = ['general', 'project', 'topic', 'legacy'];
// Portuguese values from older versions, still accepted on input (and migrated in the database).
const STATUS_ALIASES = { aberta: 'open', em_andamento: 'in_progress', andamento: 'in_progress', doing: 'in_progress',
  feita: 'done', cancelada: 'cancelled', cancel: 'cancelled', canceled: 'cancelled' };
const KIND_ALIASES = { geral: 'general', projeto: 'project', tema: 'topic', legado: 'legacy' };
const SPAWN_STATUS_ALIASES = { pendente: 'pending', aprovado: 'approved', iniciado: 'started', erro: 'error', recusado: 'rejected' };
const OPEN_ANY = new Set(['open_any', 'abertas', 'open-any']);
// A reply chain between the same two agents wakes up to this many messages in total; after that only @mentions wake.
const MAX_REPLY_CHAIN = 6;
const ACK_RE = new RegExp(
  '^(ok(ay)?|certo|entendido|entendi|obrigad[oa]s?|valeu|vlw|combinado|beleza|blz|perfeito|show|' +
  '[óo]timo|feito|de acordo|recebido|anotado|fechado|tudo certo|sem problemas?|of course|thanks?|' +
  'thank you|got it|noted|👍|✅|🙏)([\\s,.!;:-]+(ok|obrigad[oa]|valeu|combinado|entendido|e você|' +
  'de nada|por enquanto|então|pela ajuda|pelo aviso|pela resposta|👍|✅|🙏))*[\\s.!]*$', 'iu');

const mentionsIn = (body) => [...String(body).matchAll(MENTION_RE)].map((m) => m[1].toLowerCase());

// True for a message that only acknowledges or thanks (no question, no new content).
function isAck(body) {
  const text = String(body).replace(MENTION_RE, '').replace(/^[ \t\n,.;:!-]+|[ \t\n,.;:!-]+$/g, '');
  return !!text && text.length <= 60 && !text.includes('?') && ACK_RE.test(text);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS agents (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'agent', folder TEXT,
    description TEXT NOT NULL DEFAULT '', token_hash TEXT, spawned_by INTEGER REFERENCES agents(id),
    created_at TEXT NOT NULL, last_seen TEXT);
CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'project', created_by INTEGER REFERENCES agents(id), created_at TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS members (
    room_id INTEGER NOT NULL REFERENCES rooms(id), agent_id INTEGER NOT NULL REFERENCES agents(id),
    notify TEXT NOT NULL DEFAULT 'mentions', joined_at TEXT NOT NULL, PRIMARY KEY (room_id, agent_id));
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY, room_id INTEGER NOT NULL REFERENCES rooms(id), author_id INTEGER NOT NULL REFERENCES agents(id),
    body TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'chat', reply_to INTEGER REFERENCES messages(id),
    meta TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS messages_room ON messages(room_id, id);
CREATE TABLE IF NOT EXISTS mentions (
    message_id INTEGER NOT NULL REFERENCES messages(id), agent_id INTEGER NOT NULL REFERENCES agents(id),
    PRIMARY KEY (message_id, agent_id));
CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY, agent_id INTEGER NOT NULL REFERENCES agents(id), message_id INTEGER NOT NULL REFERENCES messages(id),
    reason TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT);
CREATE INDEX IF NOT EXISTS notifications_agent ON notifications(agent_id, id);
CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY, room_id INTEGER NOT NULL REFERENCES rooms(id), title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open', assignee_id INTEGER REFERENCES agents(id), creator_id INTEGER NOT NULL REFERENCES agents(id),
    source_message_id INTEGER REFERENCES messages(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS spawns (
    id INTEGER PRIMARY KEY, requested_by INTEGER NOT NULL REFERENCES agents(id), agent_name TEXT NOT NULL, folder TEXT NOT NULL,
    prompt TEXT NOT NULL, rooms TEXT NOT NULL DEFAULT '[]', permission_mode TEXT NOT NULL, status TEXT NOT NULL,
    output TEXT NOT NULL DEFAULT '', decided_by INTEGER REFERENCES agents(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`;

class TeamsError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Local time with its offset, to the second (as AgenticTeams stored it): 2026-12-11T21:00:20-03:00.
function now(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const p = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${off >= 0 ? '+' : '-'}${p(off / 60)}:${p(off % 60)}`;
}
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const newToken = () => crypto.randomBytes(24).toString('base64url');

class Store {
  constructor(file, { humanName = 'human', lang = 'en', generalRoom = 'general' } = {}) {
    this.db = new DatabaseSync(file);
    // synchronous=NORMAL: a commit does not wait for the disk (only checkpoints do). With FULL every write stopped
    // the whole server, and the typing in its terminals, for as long as a busy disk took to flush. A crash of the
    // server loses nothing; a power cut may lose the last messages, never damage the database.
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.db.exec(SCHEMA);
    this.lang = lang;
    this.generalName = generalRoom;
    this.stmts = new Map();
    this.migrate();
    const h = this.one("SELECT name FROM agents WHERE kind='human' ORDER BY id LIMIT 1");
    this.humanName = h ? h.name : humanName; // an existing install keeps its human's name
    this.bootstrap();
  }

  // ---------------------------------------------------------------- helpers
  st(sql) {
    let s = this.stmts.get(sql);
    if (!s) { s = this.db.prepare(sql); this.stmts.set(sql, s); }
    return s;
  }
  q(sql, args = []) { return this.st(sql).all(...args); }
  one(sql, args = []) { return this.st(sql).get(...args) || null; }
  x(sql, args = []) { return this.st(sql).run(...args); }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const out = fn(); this.db.exec('COMMIT'); return out; } catch (err) { this.db.exec('ROLLBACK'); throw err; }
  }
  close() { try { this.db.close(); } catch { /* already closed */ } }

  getMeta(key, dflt = null) { const r = this.one('SELECT value FROM meta WHERE key=?', [key]); return r ? r.value : dflt; }
  setMeta(key, value) {
    this.x('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, String(value)]);
  }

  migrate() {
    for (const [o, n] of Object.entries(KIND_ALIASES)) this.x('UPDATE rooms SET kind=? WHERE kind=?', [n, o]);
    for (const [o, n] of Object.entries(STATUS_ALIASES)) this.x('UPDATE tasks SET status=? WHERE status=?', [n, o]);
    for (const [o, n] of Object.entries(SPAWN_STATUS_ALIASES)) this.x('UPDATE spawns SET status=? WHERE status=?', [n, o]);
    this.x("UPDATE notifications SET reason='human' WHERE reason='humano'");
  }

  bootstrap() {
    if (!this.one("SELECT 1 FROM agents WHERE kind='system'")) {
      this.x("INSERT INTO agents(name,kind,description,created_at) VALUES('system','system',?,?)", [t(this.lang, 'system_desc'), now()]);
    }
    if (!this.agentByName(this.humanName)) {
      this.x("INSERT INTO agents(name,kind,description,created_at) VALUES(?,'human',?,?)", [this.humanName, t(this.lang, 'human_desc'), now()]);
    }
    if (!this.one("SELECT 1 FROM rooms WHERE kind='general'")) {
      this.createRoom(this.generalName, t(this.lang, 'general_title'), t(this.lang, 'general_desc'), 'general', null);
    }
  }

  system() { return this.one("SELECT * FROM agents WHERE kind='system' ORDER BY id LIMIT 1"); }
  generalRoom() { return this.one("SELECT * FROM rooms WHERE kind='general' ORDER BY id LIMIT 1"); }

  // ---------------------------------------------------------------- agents
  agentByName(name) { return this.one('SELECT * FROM agents WHERE name=?', [name]); }
  agentById(id) { return this.one('SELECT * FROM agents WHERE id=?', [id]); }
  agentByToken(token) { return this.one('SELECT * FROM agents WHERE token_hash=?', [hashToken(token)]); }
  human() { return this.agentByName(this.humanName); }

  checkName(name) {
    if (!NAME_RE.test(name)) throw new TeamsError('invalid name: use 2-40 characters a-z, 0-9, - or _, starting with a letter or digit');
    if (RESERVED.has(name) || name === this.humanName) throw new TeamsError(`reserved name: ${name}`);
  }

  // Create (or re-key) an agent. Returns { agent, token }.
  registerAgent(name, folder, description = '', { spawnedBy = null, rooms = [] } = {}) {
    name = String(name || '').trim().toLowerCase();
    this.checkName(name);
    for (const r of rooms) this.room(r);
    const token = newToken();
    const ex = this.agentByName(name);
    if (ex && ex.kind !== 'agent') throw new TeamsError(`name already used by a participant of kind ${ex.kind}`, 409);
    if (ex) {
      this.x("UPDATE agents SET folder=?, description=COALESCE(NULLIF(?,''),description), token_hash=?, last_seen=? WHERE id=?",
        [folder || null, description || '', hashToken(token), now(), ex.id]);
    } else {
      this.x('INSERT INTO agents(name,kind,folder,description,token_hash,spawned_by,created_at,last_seen) VALUES(?,?,?,?,?,?,?,?)',
        [name, 'agent', folder || null, description || '', hashToken(token), spawnedBy, now(), now()]);
    }
    const agent = this.agentByName(name);
    this.join(this.generalRoom().id, agent.id);
    for (const r of rooms) this.join(this.room(r).id, agent.id);
    return { agent, token };
  }

  // Remove an agent that never took part (used when a spawn fails).
  deleteAgent(agentId) {
    this.tx(() => {
      if (this.one('SELECT 1 FROM messages WHERE author_id=? LIMIT 1', [agentId])) throw new TeamsError('the agent already has messages; it cannot be removed', 409);
      for (const table of ['members', 'notifications', 'mentions']) this.x(`DELETE FROM ${table} WHERE agent_id=?`, [agentId]);
      this.x('DELETE FROM agents WHERE id=?', [agentId]);
    });
  }

  touch(agentId) { this.x('UPDATE agents SET last_seen=? WHERE id=?', [now(), agentId]); }

  agentDict(a) {
    const rooms = this.q('SELECT r.name FROM members m JOIN rooms r ON r.id=m.room_id WHERE m.agent_id=? ORDER BY r.name', [a.id]).map((r) => r.name);
    return {
      id: a.id, name: a.name, kind: a.kind, folder: a.folder, handle: a.folder ? `${a.name}@${a.folder}` : a.name,
      description: a.description, created_at: a.created_at, last_seen: a.last_seen, spawned_by: a.spawned_by, rooms,
    };
  }

  listAgents(includeLegacy = true) {
    return this.q("SELECT * FROM agents WHERE kind != 'system' ORDER BY kind='human' DESC, kind='legacy', name")
      .filter((a) => includeLegacy || a.kind !== 'legacy').map((a) => this.agentDict(a));
  }

  legacyAgent(tag) {
    const name = tag.trim().toLowerCase();
    const a = this.agentByName(name);
    if (a) return a;
    this.x("INSERT INTO agents(name,kind,description,created_at) VALUES(?,'legacy','Author imported from agents.txt',?)", [name, now()]);
    return this.agentByName(name);
  }

  // ---------------------------------------------------------------- rooms
  roomByName(name) { return this.one('SELECT * FROM rooms WHERE name=?', [name]); }

  room(name) {
    const key = String(name || '').replace(/^#+/, '').toLowerCase();
    let r = this.roomByName(key);
    if (!r && (key === 'general' || key === 'geral')) r = this.generalRoom(); // the default room, whatever this install named it
    if (!r && (key === 'legacy' || key === 'legado')) r = this.one("SELECT * FROM rooms WHERE kind='legacy' ORDER BY id LIMIT 1");
    if (!r) throw new TeamsError(`room not found: ${name}`, 404);
    return r;
  }

  createRoom(name, title, description, kind, creatorId, members = []) {
    name = String(name || '').trim().replace(/^#+/, '').toLowerCase();
    kind = KIND_ALIASES[kind] || kind || 'project';
    if (!NAME_RE.test(name)) throw new TeamsError('invalid room name: use 2-40 characters a-z, 0-9, - or _');
    if (!ROOM_KINDS.includes(kind)) throw new TeamsError(`invalid room kind: ${kind} (use ${ROOM_KINDS.join(', ')})`);
    if (this.roomByName(name)) throw new TeamsError(`room already exists: ${name}`, 409);
    const ids = [];
    for (const m of members) {
      const a = this.agentByName(String(m).replace(/^@/, '').toLowerCase());
      if (!a) throw new TeamsError(`agent not found: ${m}`, 404);
      ids.push(a.id);
    }
    this.x('INSERT INTO rooms(name,title,description,kind,created_by,created_at) VALUES(?,?,?,?,?,?)',
      [name, title || name, description || '', kind, creatorId, now()]);
    const room = this.roomByName(name);
    if (creatorId) {
      const creator = this.agentById(creatorId);
      if (creator && creator.kind === 'agent') ids.push(creatorId);
    }
    for (const aid of ids) this.join(room.id, aid);
    return room;
  }

  join(roomId, agentId, notify = null) {
    if (notify != null && !NOTIFY_MODES.includes(notify)) throw new TeamsError(`invalid notify mode: ${notify} (use ${NOTIFY_MODES.join(', ')})`);
    const ex = this.one('SELECT * FROM members WHERE room_id=? AND agent_id=?', [roomId, agentId]);
    if (ex) {
      if (notify) this.x('UPDATE members SET notify=? WHERE room_id=? AND agent_id=?', [notify, roomId, agentId]);
      return false;
    }
    this.x('INSERT INTO members(room_id,agent_id,notify,joined_at) VALUES(?,?,?,?)', [roomId, agentId, notify || 'mentions', now()]);
    return true;
  }

  leave(roomId, agentId) { this.x('DELETE FROM members WHERE room_id=? AND agent_id=?', [roomId, agentId]); }

  roomDict(r, forAgent = null) {
    const members = this.q('SELECT a.name, a.kind, m.notify FROM members m JOIN agents a ON a.id=m.agent_id WHERE m.room_id=? ORDER BY a.name', [r.id])
      .map((m) => ({ name: m.name, kind: m.kind, notify: m.notify }));
    const last = this.one('SELECT id, created_at FROM messages WHERE room_id=? ORDER BY id DESC LIMIT 1', [r.id]);
    const d = {
      id: r.id, name: r.name, title: r.title, description: r.description, kind: r.kind, created_at: r.created_at, members,
      last_message_id: last ? last.id : 0, last_message_at: last ? last.created_at : null,
      open_tasks: this.one("SELECT count(*) c FROM tasks WHERE room_id=? AND status IN ('open','in_progress')", [r.id]).c,
    };
    if (forAgent != null) {
      d.unread = this.one('SELECT count(*) c FROM notifications n JOIN messages m ON m.id=n.message_id WHERE n.agent_id=? AND m.room_id=? AND n.read_at IS NULL',
        [forAgent, r.id]).c;
    }
    return d;
  }

  listRooms(forAgent = null, onlyMember = false) {
    const rows = onlyMember && forAgent
      ? this.q("SELECT r.* FROM rooms r JOIN members m ON m.room_id=r.id WHERE m.agent_id=? AND r.archived=0 ORDER BY r.kind='general' DESC, r.name", [forAgent])
      : this.q("SELECT * FROM rooms WHERE archived=0 ORDER BY kind='general' DESC, kind='legacy', name");
    return rows.map((r) => this.roomDict(r, forAgent));
  }

  // ---------------------------------------------------------------- messages
  messageDict(m) {
    const a = this.one('SELECT name, kind, folder FROM agents WHERE id=?', [m.author_id]);
    const r = this.one('SELECT name FROM rooms WHERE id=?', [m.room_id]);
    const mentioned = this.q('SELECT a.name FROM mentions mm JOIN agents a ON a.id=mm.agent_id WHERE mm.message_id=?', [m.id]).map((x) => x.name);
    let meta = {};
    try { meta = JSON.parse(m.meta || '{}'); } catch { /* keep empty */ }
    return {
      id: m.id, room: r.name, author: a.name, author_kind: a.kind, author_folder: a.folder, body: m.body, kind: m.kind,
      reply_to: m.reply_to, meta, mentions: mentioned, created_at: m.created_at,
    };
  }

  getMessage(mid) {
    const m = this.one('SELECT * FROM messages WHERE id=?', [mid]);
    if (!m) throw new TeamsError(`message not found: ${mid}`, 404);
    return m;
  }

  messages(roomId, { after = 0, before = null, limit = 100 } = {}) {
    limit = Math.max(1, Math.min(Number(limit) || 100, 500));
    let rows;
    if (before) rows = this.q('SELECT * FROM messages WHERE room_id=? AND id<? ORDER BY id DESC LIMIT ?', [roomId, before, limit]).reverse();
    else if (after) rows = this.q('SELECT * FROM messages WHERE room_id=? AND id>? ORDER BY id LIMIT ?', [roomId, after, limit]);
    else rows = this.q('SELECT * FROM messages WHERE room_id=? ORDER BY id DESC LIMIT ?', [roomId, limit]).reverse();
    return rows.map((m) => this.messageDict(m));
  }

  // The reply chain of a message: its ancestors, the message, and every reply below it (by id).
  thread(mid, limit = 100) {
    this.getMessage(mid);
    const ids = new Set();
    let cur = mid;
    while (cur && ids.size < limit) {
      ids.add(cur);
      const r = this.one('SELECT reply_to FROM messages WHERE id=?', [cur]);
      cur = r ? r.reply_to : null;
    }
    const down = this.q('WITH RECURSIVE t(id) AS (SELECT id FROM messages WHERE reply_to=? UNION SELECT m.id FROM messages m JOIN t ON m.reply_to=t.id) SELECT id FROM t LIMIT ?', [mid, limit]);
    for (const r of down) ids.add(r.id);
    return [...ids].sort((a, b) => a - b).map((i) => this.messageDict(this.getMessage(i)));
  }

  // Flexible history lookup, newest `limit` matches returned oldest first. withId: the conversation between meId and
  // that participant, in any room.
  query({ meId = null, withId = null, authorId = null, roomId = null, text = null, before = null, after = null, since = null, limit = 50 } = {}) {
    let sql = "SELECT m.* FROM messages m WHERE m.kind != 'legacy'";
    const args = [];
    if (withId && meId) {
      sql += ' AND ((m.author_id=? AND EXISTS (SELECT 1 FROM notifications n WHERE n.message_id=m.id AND n.agent_id=?)) OR (m.author_id=? AND (EXISTS (SELECT 1 FROM mentions x WHERE x.message_id=m.id AND x.agent_id=?) OR m.reply_to IN (SELECT id FROM messages WHERE author_id=?))))';
      args.push(withId, meId, meId, withId, withId);
    }
    if (authorId) { sql += ' AND m.author_id=?'; args.push(authorId); }
    if (roomId) { sql += ' AND m.room_id=?'; args.push(roomId); }
    if (text) { sql += ' AND m.body LIKE ?'; args.push(`%${text}%`); }
    if (before) { sql += ' AND m.id<?'; args.push(Number(before)); }
    if (after) { sql += ' AND m.id>?'; args.push(Number(after)); }
    if (since) { sql += ' AND m.created_at>=?'; args.push(since); }
    sql += ' ORDER BY m.id DESC LIMIT ?';
    args.push(Math.max(1, Math.min(Number(limit) || 50, 500)));
    return this.db.prepare(sql).all(...args).reverse().map((m) => this.messageDict(m));
  }

  search(text, limit = 50) {
    return this.q('SELECT * FROM messages WHERE body LIKE ? ORDER BY id DESC LIMIT ?', [`%${text}%`, Math.max(1, Math.min(Number(limit) || 50, 500))])
      .map((m) => this.messageDict(m));
  }

  // Insert a message, resolve mentions and create notifications. Who is notified (never the author): agents mentioned
  // by name, even outside the room ('mention', or 'cross'); the author of the message replied to ('reply'), unless the
  // reply chain between the same two is already MAX_REPLY_CHAIN long; @all/@here: every member ('room'); members with
  // notify='all' ('all'); a message from the human without mentions notifies every member ('human'). Members with
  // notify='none' only get name mentions. An agent's message that only acknowledges wakes nobody but the human.
  // Returns { msg, targets: [agent ids] }.
  post(roomId, author, body, { kind = 'chat', replyTo = null, meta = null, notify = true, createdAt = null } = {}) {
    body = String(body || '').trim();
    if (!body) throw new TeamsError('empty message');
    if (replyTo) this.getMessage(replyTo);
    let targets = new Map();
    const mid = this.tx(() => {
      const id = Number(this.x('INSERT INTO messages(room_id,author_id,body,kind,reply_to,meta,created_at) VALUES(?,?,?,?,?,?,?)',
        [roomId, author.id, body, kind, replyTo || null, JSON.stringify(meta || {}), createdAt || now()]).lastInsertRowid);
      if (!notify) return id;
      const names = new Set(mentionsIn(body));
      const members = new Map(this.q('SELECT agent_id, notify FROM members WHERE room_id=?', [roomId]).map((r) => [r.agent_id, r.notify]));
      for (const n of [...names].filter((x) => !ROOM_WIDE.has(x)).sort()) {
        const a = this.one('SELECT id, kind FROM agents WHERE name=?', [n]);
        if (a && (a.kind === 'agent' || a.kind === 'human')) {
          this.x('INSERT OR IGNORE INTO mentions(message_id,agent_id) VALUES(?,?)', [id, a.id]);
          if (!targets.has(a.id)) targets.set(a.id, members.has(a.id) || a.kind === 'human' ? 'mention' : 'cross');
        }
      }
      if (replyTo) {
        const parent = this.one('SELECT m.author_id, a.kind FROM messages m JOIN agents a ON a.id=m.author_id WHERE m.id=?', [replyTo]);
        if (parent && (parent.kind === 'agent' || parent.kind === 'human') && this.replyChain(replyTo, author.id, parent.author_id) <= MAX_REPLY_CHAIN
          && !targets.has(parent.author_id)) targets.set(parent.author_id, 'reply');
      }
      const roomWide = [...names].some((n) => ROOM_WIDE.has(n));
      const humanPlain = author.kind === 'human' && !names.size;
      for (const [aid, mode] of members) {
        if (mode === 'none' || targets.has(aid)) continue;
        if (roomWide) targets.set(aid, 'room');
        else if (humanPlain) targets.set(aid, 'human');
        else if (mode === 'all') targets.set(aid, 'all');
      }
      targets.delete(author.id);
      const kinds = new Map(this.q('SELECT id, kind FROM agents').map((r) => [r.id, r.kind]));
      if (author.kind === 'agent' && isAck(body)) targets = new Map([...targets].filter(([k]) => kinds.get(k) === 'human'));
      targets = new Map([...targets].filter(([k]) => kinds.get(k) === 'agent' || kinds.get(k) === 'human'));
      const ts = now();
      for (const [aid, reason] of targets) this.x('INSERT INTO notifications(agent_id,message_id,reason,created_at) VALUES(?,?,?,?)', [aid, id, reason, ts]);
      return id;
    });
    return { msg: this.messageDict(this.getMessage(mid)), targets: [...targets.keys()] };
  }

  // How many messages, going up the reply_to chain from `mid`, were written only by a or b (plus the one being posted).
  replyChain(mid, a, b) {
    let n = 0;
    while (mid && n < 50) {
      const r = this.one('SELECT author_id, reply_to FROM messages WHERE id=?', [mid]);
      if (!r || (r.author_id !== a && r.author_id !== b)) break;
      n++;
      mid = r.reply_to;
    }
    return n + 1;
  }

  // ---------------------------------------------------------------- inbox
  inbox(agentId, { after = 0, unreadOnly = false, limit = 100 } = {}) {
    const sql = `SELECT n.id nid, n.reason, n.read_at, m.* FROM notifications n JOIN messages m ON m.id=n.message_id WHERE n.agent_id=? AND n.id>?${unreadOnly ? ' AND n.read_at IS NULL' : ''} ORDER BY n.id LIMIT ?`;
    return this.q(sql, [agentId, Number(after) || 0, Math.max(1, Math.min(Number(limit) || 100, 500))]).map((r) => ({
      ...this.messageDict(r), notification_id: r.nid, reason: r.reason, read: r.read_at != null,
    }));
  }

  lastNotificationId(agentId) { return this.one('SELECT max(id) m FROM notifications WHERE agent_id=?', [agentId]).m || 0; }
  unreadCount(agentId) { return this.one('SELECT count(*) c FROM notifications WHERE agent_id=? AND read_at IS NULL', [agentId]).c; }

  markRead(agentId, { upto = null, roomId = null } = {}) {
    let sql = 'UPDATE notifications SET read_at=? WHERE agent_id=? AND read_at IS NULL';
    const args = [now(), agentId];
    if (upto) { sql += ' AND id<=?'; args.push(upto); }
    if (roomId) { sql += ' AND message_id IN (SELECT id FROM messages WHERE room_id=?)'; args.push(roomId); }
    return Number(this.db.prepare(sql).run(...args).changes);
  }

  // ---------------------------------------------------------------- tasks
  taskDict(tk) {
    const nm = (i) => (i ? (this.agentById(i) || {}).name || null : null);
    const room = this.one('SELECT name FROM rooms WHERE id=?', [tk.room_id]);
    return {
      id: tk.id, room: room.name, title: tk.title, body: tk.body, status: tk.status, assignee: nm(tk.assignee_id), creator: nm(tk.creator_id),
      source_message_id: tk.source_message_id, created_at: tk.created_at, updated_at: tk.updated_at,
    };
  }

  getTask(tid) {
    const tk = this.one('SELECT * FROM tasks WHERE id=?', [tid]);
    if (!tk) throw new TeamsError(`task not found: ${tid}`, 404);
    return tk;
  }

  assigneeId(name) {
    if (!name) return null;
    const a = this.agentByName(String(name).replace(/^@/, '').toLowerCase());
    if (!a || (a.kind !== 'agent' && a.kind !== 'human')) throw new TeamsError(`agent not found: ${name}`, 404);
    return a.id;
  }

  createTask(roomId, creator, title, body = '', assignee = null, sourceMessageId = null) {
    title = String(title || '').trim();
    if (!title) throw new TeamsError('a task needs a title');
    if (sourceMessageId) this.getMessage(sourceMessageId);
    const aid = this.assigneeId(assignee);
    const ts = now();
    const r = this.x('INSERT INTO tasks(room_id,title,body,status,assignee_id,creator_id,source_message_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
      [roomId, title, body || '', 'open', aid, creator.id, sourceMessageId || null, ts, ts]);
    return this.getTask(Number(r.lastInsertRowid));
  }

  updateTask(tid, { status, assignee, title, body } = {}) {
    const tk = this.getTask(tid);
    if (status != null) status = STATUS_ALIASES[status] || status;
    if (status != null && !TASK_STATUS.includes(status)) throw new TeamsError(`invalid status: ${status} (use ${TASK_STATUS.join(', ')})`);
    const fields = [];
    const args = [];
    if (status != null) { fields.push('status=?'); args.push(status); }
    if (assignee !== undefined && assignee !== null) { fields.push('assignee_id=?'); args.push(assignee ? this.assigneeId(assignee) : null); }
    if (title != null) { fields.push('title=?'); args.push(title); }
    if (body != null) { fields.push('body=?'); args.push(body); }
    if (!fields.length) throw new TeamsError('nothing to change');
    fields.push('updated_at=?');
    args.push(now());
    this.db.prepare(`UPDATE tasks SET ${fields.join(', ')} WHERE id=?`).run(...args, tk.id);
    return this.getTask(tid);
  }

  listTasks({ roomId = null, assigneeId = null, status = null } = {}) {
    let sql = 'SELECT * FROM tasks WHERE 1=1';
    const args = [];
    if (roomId) { sql += ' AND room_id=?'; args.push(roomId); }
    if (assigneeId) { sql += ' AND assignee_id=?'; args.push(assigneeId); }
    status = STATUS_ALIASES[status] || status;
    if (OPEN_ANY.has(status)) sql += " AND status IN ('open','in_progress')";
    else if (status) { sql += ' AND status=?'; args.push(status); }
    sql += " ORDER BY status='done', status='cancelled', id DESC";
    return this.db.prepare(sql).all(...args).map((tk) => this.taskDict(tk));
  }

  // ---------------------------------------------------------------- spawns
  spawnDict(s) {
    const req = this.agentById(s.requested_by);
    let rooms = [];
    try { rooms = JSON.parse(s.rooms); } catch { /* keep empty */ }
    return {
      id: s.id, requested_by: req ? req.name : null, agent_name: s.agent_name, folder: s.folder, prompt: s.prompt, rooms,
      permission_mode: s.permission_mode, status: s.status, output: s.output, created_at: s.created_at, updated_at: s.updated_at,
    };
  }

  getSpawn(sid) {
    const s = this.one('SELECT * FROM spawns WHERE id=?', [sid]);
    if (!s) throw new TeamsError(`subagent request not found: ${sid}`, 404);
    return s;
  }

  createSpawn(requestedBy, agentName, folder, prompt, rooms, mode, status) {
    const ts = now();
    const r = this.x('INSERT INTO spawns(requested_by,agent_name,folder,prompt,rooms,permission_mode,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
      [requestedBy, agentName, folder, prompt, JSON.stringify(rooms), mode, status, ts, ts]);
    return this.getSpawn(Number(r.lastInsertRowid));
  }

  setSpawn(sid, status, output = null, decidedBy = null) {
    this.x('UPDATE spawns SET status=?, output=COALESCE(?,output), decided_by=COALESCE(?,decided_by), updated_at=? WHERE id=?',
      [status, output, decidedBy, now(), sid]);
    return this.getSpawn(sid);
  }

  listSpawns() { return this.q('SELECT * FROM spawns ORDER BY id DESC LIMIT 100').map((s) => this.spawnDict(s)); }
  startedSince(iso) { return this.one("SELECT count(*) c FROM spawns WHERE status='started' AND updated_at > ?", [iso]).c; }
}

module.exports = { Store, TeamsError, now, hashToken, NAME_RE, RESERVED, ROOM_WIDE, mentionsIn, isAck, MAX_REPLY_CHAIN };
