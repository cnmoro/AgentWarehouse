'use strict';
// Codex: each conversation ("thread") is a rollout file under <home>/sessions/; <home>/state_N.sqlite lists them.
const fs = require('fs');
const path = require('path');
const jsonl = require('./jsonl');
const { turn, reply, finish, summarize, clip } = require('./turns');

const WANT = (line) => line.includes('"task_started"') || line.includes('"task_complete"') || line.includes('"turn_aborted"')
  || line.includes('"response_item"') && !line.includes('"type":"reasoning"') && !line.includes('_output"');

const blocks = (content) => (Array.isArray(content) ? content : [])
  .filter((b) => (b.type === 'input_text' || b.type === 'output_text' || b.type === 'text') && b.text).map((b) => b.text).join('\n\n').trim();

// What the user typed: not the instructions and surroundings the program sends in the user's name.
const INJECTED = /^\s*(<(environment_context|user_instructions|permissions|collaboration_mode|skills_instructions|recommended_plugins|app-context|turn_aborted|subagent_notification|user_shell_command)|# AGENTS\.md instructions|<[a-z_]+_instructions>)/;

function prompt(d) {
  const p = d.payload;
  if (d.type !== 'response_item' || !p || p.type !== 'message' || p.role !== 'user') return null;
  const text = blocks(p.content);
  return text && !INJECTED.test(text) ? text : null;
}

function build(records) {
  const turns = [];
  let t = null;
  let running = false; // inside a task: another user message steers it rather than starting a turn
  let fresh = false; // a task has started and its prompt is still to come
  for (const { d, offset } of records) {
    const p = d.payload;
    if (!p) continue;
    if (d.type === 'event_msg') {
      if (p.type === 'task_started') { running = true; fresh = true; }
      else if (p.type === 'task_complete') {
        if (t) {
          if (p.last_agent_message) t.answer = clip(String(p.last_agent_message));
          finish(t, 'done', d.timestamp);
        }
        running = false;
      } else if (p.type === 'turn_aborted') {
        finish(t, 'interrupted', d.timestamp);
        running = false;
      }
      continue;
    }
    if (d.type !== 'response_item') continue;
    const text = prompt(d);
    if (text !== null) {
      if (t && running && !fresh) { t.followups.push({ at: d.timestamp || null, text: clip(text) }); continue; }
      if (t && t.state === 'open') finish(t, 'done');
      t = turn(offset, d.timestamp, 'human', text);
      turns.push(t);
      fresh = false;
      continue;
    }
    if (!t) continue;
    if (p.type === 'message' && p.role === 'assistant') {
      const said = blocks(p.content);
      if (said) reply(t, d.timestamp, said, p.phase === 'final_answer');
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
      const name = p.name || 'shell';
      const tool = { name, summary: summarize(p.arguments ?? p.input ?? p.action), done: true, error: false };
      t.tools.push(tool);
      if (name === 'request_user_input') {
        let args = p.arguments;
        try { args = JSON.parse(args); } catch { /* as it is */ }
        if (args && Array.isArray(args.questions)) {
          t.question = { id: p.call_id, questions: args.questions.map((q) => ({ question: q.question, options: (q.options || []).map((o) => o.label) })) };
        }
      }
    }
  }
  return { turns, title: '' };
}

function turns(ref, { limit = 5, before = Infinity } = {}) {
  const records = [];
  let found = 0;
  const r = jsonl.backwards(ref.file, (d, offset) => {
    records.push({ d, offset });
    if (prompt(d) !== null) found++;
    return found <= limit; // one further back, so the first turn wanted has its task_started
  }, { end: before, want: WANT });
  const list = build(records.reverse()).turns.slice(-limit);
  return { turns: list, older: (!r.start || found > limit) && list.length ? list[0].cursor : null, title: ref.title || '' };
}

function delivered(ref, mark, matches) {
  for (const d of jsonl.since(ref.file, mark, { want: WANT })) {
    const text = prompt(d);
    if (text !== null && matches(text)) return 'received';
  }
  return null;
}

// Whether the thread is in the middle of a task, from the last task event of its file.
function working(file) {
  let state = null;
  jsonl.backwards(file, (d) => {
    const type = d.payload && d.payload.type;
    if (d.type !== 'event_msg' || !['task_started', 'task_complete', 'turn_aborted'].includes(type)) return true;
    state = type === 'task_started';
    return false;
  }, { want: (l) => l.includes('"task_started"') || l.includes('"task_complete"') || l.includes('"turn_aborted"') });
  return state;
}

function meta(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const buf = Buffer.alloc(512 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const s = buf.toString('utf8', 0, n);
    const i = s.indexOf('\n');
    const d = JSON.parse(i < 0 ? s : s.slice(0, i));
    return d.type === 'session_meta' ? d.payload : null;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

// The threads a person can be talking to (not the ones an agent opened for its helpers), newest first.
function threads(home, { limit = 200 } = {}) {
  let db;
  try {
    const name = fs.readdirSync(home).filter((f) => /^state_\d+\.sqlite$/.test(f)).sort((a, b) => parseInt(b.slice(6), 10) - parseInt(a.slice(6), 10))[0];
    if (name) {
      const { DatabaseSync } = require('node:sqlite');
      db = new DatabaseSync(path.join(home, name), { readOnly: true });
      return db.prepare(`SELECT id, rollout_path AS file, cwd, title, created_at AS created, updated_at AS updated FROM threads
        WHERE archived = 0 AND coalesce(thread_source, 'user') = 'user' ORDER BY updated_at DESC LIMIT ?`).all(limit)
        .filter((r) => r.file && fs.existsSync(r.file));
    }
  } catch { /* an older or newer layout: the files themselves */ } finally {
    try { if (db) db.close(); } catch { /* closed */ }
  }
  const out = [];
  const down = (dir, depth) => {
    let names;
    try { names = fs.readdirSync(dir).sort().reverse(); } catch { return; }
    for (const n of names) {
      if (out.length >= limit) return;
      const p = path.join(dir, n);
      if (depth < 3) down(p, depth + 1);
      else if (n.startsWith('rollout-') && n.endsWith('.jsonl')) {
        const m = meta(p);
        if (!m || typeof m.source === 'object') continue;
        let updated = 0;
        try { updated = Math.floor(fs.statSync(p).mtimeMs / 1000); } catch { continue; }
        out.push({ id: m.id || m.session_id, file: p, cwd: m.cwd, title: '', created: Math.floor(Date.parse(m.timestamp || 0) / 1000), updated });
      }
    }
  };
  down(path.join(home, 'sessions'), 0);
  return out.sort((a, b) => b.updated - a.updated);
}

module.exports = { turns, delivered, working, threads, meta, prompt, build };
