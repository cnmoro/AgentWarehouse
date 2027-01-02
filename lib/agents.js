'use strict';
// The conversation of the coding agent running in a terminal (Claude Code, Codex, OpenCode or Antigravity), read from the files
// the agent itself writes, so its answers can be copied whole and clean, without the borders, wrapping and redraws
// of the terminal. Only reads; the user is the one the server runs as.
//  - Claude Code: ~/.claude/sessions/<pid>.json names the session of each running claude; its transcript is
//    ~/.claude/projects/<folder with every non-alphanumeric character as "-">/<session>.jsonl.
//  - Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl; the newest one started in the agent's folder.
//  - OpenCode: its database; the newest top-level session in the agent's folder.
//  - Antigravity: the conversation whose database the program holds open; its steps are in a file beside it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const procs = require('./processes');
const antigravity = require('../mcp/src/transcripts/antigravity');

const home = os.homedir();
const CLAUDE = path.join(home, '.claude');
const CODEX = path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'sessions');
const OPENCODE_DB = path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode', 'opencode.db');

const PAGE = 100;                // messages sent at a time (the reader asks for older ones as it is scrolled)
const MAX_PAGE = 500;
const MAX_TEXT = 200 * 1024;     // characters per message
const TAIL_BYTES = 8 * 1024 * 1024; // of a transcript, read from its end first (more only when more is wanted)

const clip = (s) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}\n…` : s);

// The agent among the processes of a terminal (its shell's session), preferring the foreground job.
function findAgent(shellPid) {
  const shell = procs.stat(shellPid);
  if (!shell) return null;
  let best = null;
  for (const pid of procs.sessionMembers(shellPid)) {
    if (pid === shellPid) continue;
    const line = procs.commandLine(pid);
    const name = line && path.basename(line.split(' ')[0].replace(/^'|'$/g, ''));
    const kind = ['claude', 'codex', 'opencode', 'agy'].includes(name) ? name : null;
    if (!kind) continue;
    const s = procs.stat(pid);
    const fg = s && s.pgrp === shell.tpgid;
    let cwd = null;
    try { cwd = procs.cwd(pid); } catch { /* gone */ }
    const cand = { kind, pid, cwd, fg };
    // The foreground one wins; among several, the first (the parent of a wrapper's child).
    if (!best || (fg && !best.fg)) best = cand;
  }
  return best;
}

// The last `bytes` of a file as complete lines, and whether that is the whole file.
function tailLines(file, bytes = TAIL_BYTES) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift(); // cut in the middle
    return { lines, whole: start === 0 };
  } finally {
    fs.closeSync(fd);
  }
}

// Messages from the end of a JSONL transcript: at least `want` of them, reading further back only as needed.
// `parse(record, out)` adds a record's message to `out`, if it is one.
function jsonlMessages(file, want, parse) {
  for (let bytes = TAIL_BYTES; ; bytes *= 4) {
    const { lines, whole } = tailLines(file, bytes);
    const out = [];
    for (const line of lines) {
      let d;
      try { d = JSON.parse(line); } catch { continue; }
      parse(d, out);
    }
    if (whole || out.length >= want) return { messages: out, complete: whole };
  }
}

function firstLine(file, bytes = 512 * 1024) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    const s = buf.subarray(0, n).toString('utf8');
    const i = s.indexOf('\n');
    return i < 0 ? s : s.slice(0, i);
  } finally {
    fs.closeSync(fd);
  }
}

// Text the user typed, not what tools put in the user's turn (command output, reminders, injected files).
const typed = (s) => typeof s === 'string' && s.trim() && !/^\s*</.test(s) && !/^# AGENTS\.md instructions/.test(s);

function claude(agent, want) {
  let sessionId = null;
  let cwd = agent.cwd;
  try {
    const info = JSON.parse(fs.readFileSync(path.join(CLAUDE, 'sessions', `${agent.pid}.json`), 'utf8'));
    sessionId = info.sessionId || null;
    cwd = info.cwd || cwd;
  } catch { /* an older claude: the newest transcript of the folder */ }
  if (!cwd) return null;
  const dir = path.join(CLAUDE, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  let file = sessionId ? path.join(dir, `${sessionId}.jsonl`) : null;
  if (!file || !fs.existsSync(file)) {
    try {
      file = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
        .map((f) => ({ f: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs }))
        .sort((a, b) => b.t - a.t)[0]?.f || null;
    } catch { file = null; }
  }
  if (!file) return null;
  let title = '';
  const { messages, complete } = jsonlMessages(file, want, (d, out) => {
    if (d.type === 'ai-title' && typeof d.title === 'string') title = d.title;
    if (d.isSidechain || d.isMeta || d.isCompactSummary) return;
    const m = d.message;
    if (!m) return;
    if (d.type === 'user') {
      const text = typeof m.content === 'string' ? m.content
        : Array.isArray(m.content) && m.content.every((b) => b.type === 'text') ? m.content.map((b) => b.text).join('\n') : null;
      if (typed(text)) out.push({ role: 'user', text: clip(text.trim()), at: d.timestamp || null });
    } else if (d.type === 'assistant' && Array.isArray(m.content)) {
      const text = m.content.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n\n');
      if (text.trim()) out.push({ role: 'assistant', text: clip(text.trim()), at: d.timestamp || null });
    }
  });
  return { agent: 'claude', name: 'Claude', title, messages, complete };
}

// Newest rollout files first (the dated folders), at most `limit`.
function codexFiles(limit = 300) {
  const out = [];
  const down = (dir, depth) => {
    let names;
    try { names = fs.readdirSync(dir).sort().reverse(); } catch { return; }
    for (const n of names) {
      if (out.length >= limit) return;
      const p = path.join(dir, n);
      if (depth < 3) down(p, depth + 1);
      else if (n.startsWith('rollout-') && n.endsWith('.jsonl')) out.push(p);
    }
  };
  down(CODEX, 0);
  return out.map((f) => { try { return { f, t: fs.statSync(f).mtimeMs }; } catch { return null; } })
    .filter(Boolean).sort((a, b) => b.t - a.t);
}

function codex(agent, want) {
  if (!agent.cwd) return null;
  let file = null;
  for (const { f } of codexFiles()) {
    try {
      const meta = JSON.parse(firstLine(f));
      if (meta.type === 'session_meta' && meta.payload && meta.payload.cwd === agent.cwd) { file = f; break; }
    } catch { /* not a rollout */ }
  }
  if (!file) return null;
  const { messages, complete } = jsonlMessages(file, want, (d, out) => {
    const p = d.payload;
    if (d.type !== 'response_item' || !p || p.type !== 'message' || !Array.isArray(p.content)) return;
    const text = p.content.filter((b) => (b.type === 'output_text' || b.type === 'input_text') && b.text).map((b) => b.text).join('\n\n');
    if (p.role === 'assistant' && text.trim()) out.push({ role: 'assistant', text: clip(text.trim()), at: d.timestamp || null });
    else if (p.role === 'user' && typed(text)) out.push({ role: 'user', text: clip(text.trim()), at: d.timestamp || null });
  });
  return { agent: 'codex', name: 'Codex', title: '', messages, complete };
}

function opencode(agent, want) {
  if (!agent.cwd || !fs.existsSync(OPENCODE_DB)) return null;
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(OPENCODE_DB, { readOnly: true });
    const v2 = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'session_v2'").get();
    const messages = [];
    let title = '';
    if (v2) {
      const s = db.prepare('SELECT id, title FROM session_v2 WHERE directory = ? AND parent_id IS NULL ORDER BY time_updated DESC LIMIT 1').get(agent.cwd);
      if (!s) return null;
      title = s.title || '';
      const rows = db.prepare("SELECT type, time_created, data FROM session_message WHERE session_id = ? AND type IN ('user', 'assistant') ORDER BY seq DESC LIMIT ?").all(s.id, want * 3);
      for (const r of rows.reverse()) {
        let d;
        try { d = JSON.parse(r.data); } catch { continue; }
        const at = new Date(r.time_created).toISOString();
        if (r.type === 'user' && typed(d.text)) messages.push({ role: 'user', text: clip(d.text.trim()), at });
        if (r.type === 'assistant' && Array.isArray(d.content)) {
          const text = d.content.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n\n');
          if (text.trim()) messages.push({ role: 'assistant', text: clip(text.trim()), at });
        }
      }
    } else {
      // OpenCode before its v2 tables: messages, with their text in parts.
      const s = db.prepare('SELECT id, title FROM session WHERE directory = ? AND parent_id IS NULL ORDER BY time_updated DESC LIMIT 1').get(agent.cwd);
      if (!s) return null;
      title = s.title || '';
      const rows = db.prepare(`SELECT m.id, m.time_created, json_extract(m.data, '$.role') AS role,
        (SELECT group_concat(json_extract(p.data, '$.text'), char(10) || char(10)) FROM part p
          WHERE p.message_id = m.id AND json_extract(p.data, '$.type') = 'text' AND coalesce(json_extract(p.data, '$.synthetic'), 0) = 0) AS text
        FROM message m WHERE m.session_id = ? ORDER BY m.time_created DESC LIMIT ?`).all(s.id, want * 3);
      for (const r of rows.reverse()) {
        const at = new Date(r.time_created).toISOString();
        if (r.role === 'user' && typed(r.text)) messages.push({ role: 'user', text: clip(r.text.trim()), at });
        if (r.role === 'assistant' && r.text && r.text.trim()) messages.push({ role: 'assistant', text: clip(r.text.trim()), at });
      }
    }
    return { agent: 'opencode', name: 'OpenCode', title, messages, complete: messages.length < want };
  } catch {
    return null;
  } finally {
    try { if (db) db.close(); } catch { /* closed */ }
  }
}

function agy(agent, want) {
  const openFiles = [];
  try {
    for (const fd of fs.readdirSync(`/proc/${agent.pid}/fd`)) {
      try { openFiles.push(fs.readlinkSync(`/proc/${agent.pid}/fd/${fd}`)); } catch { /* closed */ }
    }
  } catch { /* gone */ }
  const c = antigravity.find({ openFiles, cwd: agent.cwd });
  if (!c || !fs.existsSync(c.file)) return null;
  const { messages, complete } = jsonlMessages(c.file, want, antigravity.message);
  return { agent: 'agy', name: 'Antigravity', title: '', messages, complete };
}

// The conversation of the agent running in the terminal whose shell has this pid, or null: `limit` messages,
// skipping the `before` newest (to page back through a long conversation). `start` is the index of the first
// message sent, counted from the end; `more` says whether older ones exist.
function conversation(shellPid, { before = 0, limit = PAGE } = {}) {
  const agent = findAgent(shellPid);
  if (!agent) return null;
  before = Math.max(0, Math.floor(before) || 0);
  limit = Math.max(1, Math.min(MAX_PAGE, Math.floor(limit) || PAGE));
  try {
    const read = { claude, codex, opencode, agy }[agent.kind];
    const c = read(agent, before + limit + 1);
    if (!c) return { agent: agent.kind, name: { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', agy: 'Antigravity' }[agent.kind], title: '', messages: [], note: 'Its conversation was not found.' };
    const end = Math.max(0, c.messages.length - before);
    const start = Math.max(0, end - limit);
    const { complete, ...rest } = c;
    return { ...rest, messages: c.messages.slice(start, end), before, more: start > 0 || !complete };
  } catch {
    return null;
  }
}

module.exports = { conversation, findAgent, readers: { claude, codex, opencode, agy } };
