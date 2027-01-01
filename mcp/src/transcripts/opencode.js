'use strict';
// OpenCode: one SQLite database holds every conversation. Read only.
const fs = require('fs');
const path = require('path');
const { turn, reply, finish, summarize, clip } = require('./turns');

const databaseIn = (dataHome) => path.join(dataHome, 'opencode', 'opencode.db');

function query(file, fn, fallback) {
  if (!fs.existsSync(file)) return fallback;
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 2000');
    return fn(db);
  } catch {
    return fallback;
  } finally {
    try { if (db) db.close(); } catch { /* closed */ }
  }
}

// The conversations of the current layout (not helpers' ones), newest first.
function sessions(file, { directory = null, limit = 100 } = {}) {
  return query(file, (db) => db.prepare(`SELECT id, title, directory AS cwd, time_created AS created, time_updated AS updated FROM session_v2
    WHERE parent_id IS NULL ${directory ? 'AND directory = ?' : ''} ORDER BY time_updated DESC LIMIT ?`)
    .all(...(directory ? [directory, limit] : [limit]))
    .map((r) => ({ ...r, created: Math.floor(r.created / 1000), updated: Math.floor(r.updated / 1000) })), []);
}

function build(rows) {
  const turns = [];
  let t = null;
  for (const r of rows) {
    let d;
    try { d = JSON.parse(r.data); } catch { continue; }
    const at = new Date(r.time_created).toISOString();
    if (r.type === 'user' && typeof d.text === 'string' && d.text.trim()) {
      if (t && t.state === 'open') finish(t, 'done');
      t = turn(r.seq, at, 'human', d.text.trim());
      turns.push(t);
    } else if (!t) continue;
    else if (r.type === 'assistant' && Array.isArray(d.content)) {
      for (const b of d.content) {
        if (b.type === 'text' && b.text && b.text.trim()) reply(t, at, b.text.trim());
        else if (b.type === 'tool') {
          const state = b.state || {};
          t.tools.push({ name: b.name || 'tool', summary: summarize(state.input), done: state.status === 'completed' || state.status === 'error', error: state.status === 'error' });
        }
      }
    } else if (r.type === 'idle') finish(t, d.outcome === 'failed' ? 'failed' : d.outcome === 'interrupted' ? 'interrupted' : 'done', at);
  }
  return turns;
}

// The last `limit` turns that begin before message number `before`.
function turns(ref, { limit = 5, before = Infinity } = {}) {
  return query(ref.file, (db) => {
    const end = Number.isFinite(before) ? before : Number.MAX_SAFE_INTEGER;
    const starts = db.prepare("SELECT seq FROM session_message WHERE session_id = ? AND type = 'user' AND seq < ? ORDER BY seq DESC LIMIT ?").all(ref.id, end, limit + 1);
    if (!starts.length) return { turns: [], older: null, title: ref.title || '' };
    const from = starts[Math.min(limit, starts.length) - 1].seq;
    const rows = db.prepare("SELECT seq, type, time_created, data FROM session_message WHERE session_id = ? AND seq >= ? AND seq < ? AND type IN ('user', 'assistant', 'idle') ORDER BY seq").all(ref.id, from, end);
    return { turns: build(rows), older: starts.length > limit ? from : null, title: ref.title || '' };
  }, { turns: [], older: null, title: '' });
}

const lastSeq = (ref) => query(ref.file, (db) => db.prepare('SELECT coalesce(max(seq), 0) AS n FROM session_message WHERE session_id = ?').get(ref.id).n, 0);

function delivered(ref, mark, matches) {
  return query(ref.file, (db) => {
    const rows = db.prepare("SELECT data FROM session_message WHERE session_id = ? AND seq > ? AND type = 'user'").all(ref.id, mark);
    if (rows.some((r) => { try { return matches(String(JSON.parse(r.data).text || '')); } catch { return false; } })) return 'received';
    // Sent while it works: waiting its turn.
    const waiting = db.prepare('SELECT * FROM session_inbox WHERE session_id = ?').all(ref.id);
    return waiting.some((r) => matches(String(r.payload || ''))) ? 'queued' : null;
  }, null);
}

// Whether it is at work: its newest message is not the mark of having stopped.
function working(ref) {
  return query(ref.file, (db) => {
    const r = db.prepare("SELECT type FROM session_message WHERE session_id = ? AND type IN ('user', 'assistant', 'idle') ORDER BY seq DESC LIMIT 1").get(ref.id);
    return r ? r.type !== 'idle' : false;
  }, null);
}

module.exports = { databaseIn, sessions, turns, delivered, working, lastSeq, build, clip };
