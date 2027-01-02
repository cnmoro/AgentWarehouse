'use strict';
// Antigravity (agy): each conversation is conversations/<id>.db under its data folder, which a running agy keeps
// open, with a plain record beside it in brain/<id>/.system_generated/logs/: one step per line.
const fs = require('fs');
const os = require('os');
const path = require('path');
const jsonl = require('./jsonl');
const { turn, reply, finish, summarize, clip } = require('./turns');

const DB = /\/antigravity-cli\/conversations\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.db$/;
const dataDir = (home = os.homedir()) => path.join(home, '.gemini', 'antigravity-cli');

function fileOf(data, id) {
  const logs = path.join(data, 'brain', id, '.system_generated', 'logs');
  const full = path.join(logs, 'transcript_full.jsonl'); // the other one cuts long texts
  return fs.existsSync(full) ? full : path.join(logs, 'transcript.jsonl');
}

// The prompts typed in the terminal, newest last: { display, timestamp, workspace, conversationId }.
function history(data, bytes = 256 * 1024) {
  let fd;
  try { fd = fs.openSync(path.join(data, 'history.jsonl'), 'r'); } catch { return []; }
  try {
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, bytes));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    return buf.toString('utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  } finally {
    fs.closeSync(fd);
  }
}

// Which conversation a running agy is in. `openFiles`: the database files it holds (its helpers' too, when it has
// any: the one the user last typed into is theirs). Without one (attached to a shared server), by folder.
function find({ openFiles, cwd, since = 0, data = dataDir() }) {
  const open = openFiles.flatMap((f) => { const m = DB.exec(f); return m ? [{ id: m[1], data: path.dirname(path.dirname(f)) }] : []; });
  const typed = history(open[0]?.data || data).filter((h) => h.conversationId);
  if (open.length) {
    const ids = new Set(open.map((o) => o.id));
    const last = [...typed].reverse().find((h) => ids.has(h.conversationId));
    const id = last?.conversationId || open[0].id;
    return { id, file: fileOf(open[0].data, id), confidence: 'exact', title: '' };
  }
  const here = [...typed].reverse().find((h) => h.workspace === cwd && h.timestamp >= since * 1000);
  return here ? { id: here.conversationId, file: fileOf(data, here.conversationId), confidence: 'likely', title: '' } : null;
}

// What the user typed, without what agy wraps around it.
function prompt(d) {
  if (d.type !== 'USER_INPUT' || d.source !== 'USER_EXPLICIT') return null;
  const m = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(String(d.content || ''));
  const text = (m ? m[1] : String(d.content || '')).trim();
  return text || null;
}

const said = (d) => (d.source === 'MODEL' && d.type === 'PLANNER_RESPONSE' ? String(d.content || '').trim() : '');
// A tool's argument arrives as JSON text inside the JSON.
const argsOf = (a) => Object.fromEntries(Object.entries(a || {}).map(([k, v]) => { try { return [k, JSON.parse(v)]; } catch { return [k, v]; } }));

function build(records) {
  const turns = [];
  let t = null;
  for (const { d, offset } of records) {
    const text = prompt(d);
    if (text !== null) {
      if (t && t.state === 'open') finish(t, 'done');
      t = turn(offset, d.created_at, 'human', text);
      turns.push(t);
      continue;
    }
    if (!t) continue;
    if (d.status === 'CANCELED') finish(t, 'interrupted', d.created_at);
    else if (d.source === 'MODEL' && d.type === 'PLANNER_RESPONSE') {
      const calls = d.tool_calls || [];
      if (t.state !== 'open') { t.state = 'open'; t.answer = null; } // it went on by itself (a background task ended)
      if (said(d)) reply(t, d.created_at, said(d), !calls.length);
      for (const c of calls) {
        const args = argsOf(c.args);
        t.tools.push({ name: c.name, summary: summarize(args.CommandLine || args.toolSummary || args), done: true, error: false });
      }
      if (!calls.length && said(d)) finish(t, 'done', d.created_at);
    } else if (d.status === 'ERROR' && t.tools.length) t.tools[t.tools.length - 1].error = true;
  }
  return { turns, title: '' };
}

function turns(ref, { limit = 5, before = Infinity } = {}) {
  const records = [];
  let found = 0;
  const r = jsonl.backwards(ref.file, (d, offset) => {
    records.push({ d, offset });
    if (prompt(d) !== null) found++;
    return found < limit;
  }, { end: before });
  const list = build(records.reverse()).turns.slice(-limit);
  return { turns: list, older: !r.start && list.length ? list[0].cursor : null, title: ref.title || '' };
}

function delivered(ref, mark, matches) {
  for (const d of jsonl.since(ref.file, mark)) {
    const text = prompt(d);
    if (text !== null && matches(text)) return 'received';
  }
  return null;
}

// Whether it is in the middle of a turn, from the last step recorded.
function working(file) {
  let state = null;
  jsonl.backwards(file, (d) => {
    if (d.type === 'CONVERSATION_HISTORY' || d.type === 'CHECKPOINT') return true;
    if (d.status === 'CANCELED') state = false;
    else if (d.source === 'MODEL' && d.type === 'PLANNER_RESPONSE') state = !!d.tool_calls?.length;
    else state = true;
    return false;
  });
  return state;
}

// Newest last, for the page's reader: { role, text, at }.
function message(d, out) {
  const text = prompt(d);
  if (text !== null) out.push({ role: 'user', text: clip(text), at: d.created_at || null });
  else if (said(d)) out.push({ role: 'assistant', text: clip(said(d)), at: d.created_at || null });
}

module.exports = { DB, dataDir, fileOf, find, prompt, build, turns, delivered, working, message };
