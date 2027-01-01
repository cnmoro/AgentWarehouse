'use strict';
// Claude Code: <config>/sessions/<pid>.json says which conversation each running claude is in, and what it is doing;
// the conversation is <config>/projects/<folder>/<session id>.jsonl.
const fs = require('fs');
const path = require('path');
const jsonl = require('./jsonl');
const { turn, reply, finish, summarize, clip } = require('./turns');

// Only these lines can matter: most of a transcript is bookkeeping that need not be parsed.
const WANT = (line) => line.includes('"type":"user"') || line.includes('"type":"assistant"') || line.includes('"queued_command"')
  || line.includes('"turn_duration"') || line.includes('"ai-title"');

const textOf = (content) => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[image]' : b.type === 'document' ? '[document]' : '')).filter(Boolean).join('\n');
};

// What the user typed, without what the program wraps around it.
const unwrap = (s) => s
  .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
  .replace(/<\/?pasted_content[^>]*>/g, '')
  .trim();

const INTERRUPTED = /^\[Request interrupted by user/;

// What a record is to the conversation: the start of a turn ({by, text}), the end of one by interruption, or neither.
function prompt(d) {
  if (d.type !== 'user' || d.isSidechain || d.isCompactSummary || d.isVisibleInTranscriptOnly || !d.message) return null;
  const c = d.message.content;
  if (Array.isArray(c) && c.some((b) => b.type === 'tool_result')) return null;
  const raw = textOf(c);
  if (INTERRUPTED.test(raw)) return { interrupted: true };
  const origin = d.origin && typeof d.origin === 'object' ? d.origin.kind : null;
  // Notes the program puts in the user's turn (caveats, image sizes, usage notices) start nothing; what it sends to set the
  // agent working (a timer, an automatic continuation, another session) does.
  if (d.isMeta && d.promptSource !== 'system') return null;
  if (/^\s*<(local-command-|bash-stdout|bash-stderr|system-reminder>[\s\S]*<\/system-reminder>\s*$)/.test(raw)) return null;
  const command = /^\s*<command-(?:name|message)>/.test(raw) && raw.match(/<command-name>([^<]*)<\/command-name>/);
  if (command) {
    const args = raw.match(/<command-args>([\s\S]*?)<\/command-args>/);
    return { by: 'command', text: `${command[1]} ${args ? args[1] : ''}`.trim() };
  }
  const shell = raw.match(/^\s*<bash-input>([\s\S]*?)<\/bash-input>/);
  if (shell) return { by: 'command', text: `!${shell[1]}` };
  const text = unwrap(raw);
  if (!text) return null;
  const by = origin === 'human' ? 'human'
    : origin === 'task-notification' || /^<task-notification/.test(text) ? 'notification'
      : origin === 'peer' ? 'agent'
        : origin || d.isMeta || d.promptSource === 'system' ? 'system' : 'human';
  return { by, text };
}

// The records of one window, oldest first, into turns. Those before the first prompt belong to an earlier turn.
function build(records) {
  const turns = [];
  const pending = new Map(); // tool_use id -> the tool entry and its turn
  let t = null;
  let title = '';
  for (const { d, offset } of records) {
    if (d.type === 'ai-title') { title = d.aiTitle || d.title || title; continue; }
    if (d.isSidechain) continue;
    if (d.type === 'attachment') {
      // Typed while the agent was working, and handed to it without ending the turn.
      const a = d.attachment;
      if (t && a && a.type === 'queued_command' && a.commandMode === 'prompt' && (!a.origin || a.origin.kind === 'human')) {
        const text = unwrap(textOf(a.prompt));
        if (text) t.followups.push({ at: d.timestamp || null, text: clip(text) });
      }
      continue;
    }
    if (d.type === 'system') {
      if (d.subtype === 'turn_duration') finish(t, t && t.state === 'interrupted' ? 'interrupted' : 'done', d.timestamp);
      continue;
    }
    if (d.type === 'user') {
      const content = d.message && d.message.content;
      if (Array.isArray(content)) {
        for (const b of content) {
          if (b.type !== 'tool_result') continue;
          const p = pending.get(b.tool_use_id);
          if (!p) continue;
          p.tool.done = true;
          if (b.is_error) p.tool.error = true;
          if (p.turn.question && p.turn.question.id === b.tool_use_id) p.turn.question = null;
          pending.delete(b.tool_use_id);
        }
      }
      const p = prompt(d);
      if (!p) continue;
      if (p.interrupted) { finish(t, 'interrupted', d.timestamp); continue; }
      if (t && t.state === 'open') finish(t, 'done');
      t = turn(offset, d.timestamp, p.by, p.text);
      turns.push(t);
      continue;
    }
    if (d.type !== 'assistant' || !t || !d.message || !Array.isArray(d.message.content)) continue;
    // An agent that goes on after a turn ended (a hook, a background task) is working again.
    if (t.state === 'done') { t.state = 'open'; t.answer = null; }
    for (const b of d.message.content) {
      if (b.type === 'text' && b.text && b.text.trim()) reply(t, d.timestamp, b.text.trim());
      else if (b.type === 'tool_use') {
        const tool = { name: b.name, summary: summarize(b.input), done: false, error: false };
        t.tools.push(tool);
        pending.set(b.id, { tool, turn: t });
        if (b.name === 'AskUserQuestion' && b.input && Array.isArray(b.input.questions)) {
          t.question = { id: b.id, questions: b.input.questions.map((q) => ({ question: q.question, multiSelect: !!q.multiSelect, options: (q.options || []).map((o) => o.label) })) };
        } else if (b.name === 'ExitPlanMode' && b.input) {
          t.question = { id: b.id, plan: clip(String(b.input.plan || ''), 20000) };
        }
      }
    }
    if (d.isApiErrorMessage) finish(t, 'failed', d.timestamp);
    else if (d.message.stop_reason === 'end_turn' || d.message.stop_reason === 'stop_sequence') finish(t, 'done', d.timestamp);
  }
  return { turns, title };
}

// The last `limit` turns that begin before byte `before`.
function turns(ref, { limit = 5, before = Infinity } = {}) {
  const records = [];
  let found = 0;
  let title = '';
  const r = jsonl.backwards(ref.file, (d, offset) => {
    if (d.type === 'ai-title') { title = title || d.aiTitle || d.title || ''; return true; }
    records.push({ d, offset });
    const p = prompt(d);
    if (p && !p.interrupted) found++;
    return found < limit;
  }, { end: before, want: WANT });
  const built = build(records.reverse());
  const list = built.turns.slice(-limit);
  return { turns: list, older: !r.start && list.length ? list[0].cursor : null, title: built.title || title };
}

// Whether `text`, sent at byte `mark`, has reached the agent: 'received', 'queued' (it is busy and will read it next) or null.
function delivered(ref, mark, matches) {
  let queued = null;
  for (const d of jsonl.since(ref.file, mark, { want: (l) => WANT(l) || l.includes('"queue-operation"') })) {
    if (d.type === 'user') {
      const p = prompt(d);
      if (p && !p.interrupted && matches(p.text)) return 'received';
    } else if (d.type === 'attachment' && d.attachment && d.attachment.type === 'queued_command' && matches(textOf(d.attachment.prompt))) return 'received';
    else if (d.type === 'queue-operation' && d.operation === 'enqueue' && matches(String(d.content || ''))) queued = 'queued';
  }
  return queued;
}

// The running claude's own account of itself: its conversation and what it is doing.
function sessionOf(configDir, pid) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(configDir, 'sessions', `${pid}.json`), 'utf8'));
    return s && typeof s.sessionId === 'string' && /^[\w-]{1,80}$/.test(s.sessionId) ? s : null;
  } catch {
    return null;
  }
}

const found = new Map(); // session id -> its transcript

function transcript(configDir, sessionId, cwd) {
  const projects = path.join(configDir, 'projects');
  const known = found.get(sessionId);
  if (known && fs.existsSync(known)) return known;
  const name = `${sessionId}.jsonl`;
  if (cwd) {
    const file = path.join(projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'), name);
    if (fs.existsSync(file)) { found.set(sessionId, file); return file; }
  }
  // The folder it was started in is not the one it is in now (or its name was shortened): the id is enough.
  try {
    for (const dir of fs.readdirSync(projects)) {
      const file = path.join(projects, dir, name);
      if (fs.existsSync(file)) { found.set(sessionId, file); return file; }
    }
  } catch { /* none yet */ }
  return null;
}

module.exports = { turns, delivered, sessionOf, transcript, prompt, build };
