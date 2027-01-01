'use strict';
// One shape for the conversation of any agent. A turn is what was sent to it and everything it did until it stopped:
//   { cursor, at, by, prompt, followups: [{at, text}], replies: [{at, text}], answer, tools: [{name, summary, done, error}],
//     state: 'open' | 'done' | 'interrupted' | 'failed', question, endedAt }
// `by`: human (typed or pasted), command (a slash or shell command), agent (another agent's message), notification (a
// background task reporting), system (a timer, an automatic continuation).
const KEEP = 100 * 1024; // characters kept of one message

const clip = (s, max = KEEP) => (s.length > max ? `${s.slice(0, max)}\n[… ${s.length - max} more characters]` : s);

function turn(cursor, at, by, prompt) {
  return { cursor, at: at || null, by, prompt: clip(prompt), followups: [], replies: [], answer: null, tools: [], state: 'open', question: null, endedAt: null };
}

function reply(t, at, text, final = false) {
  t.replies.push({ at: at || null, text: clip(text) });
  if (final) t.answer = t.replies[t.replies.length - 1].text;
}

// The answer is what the agent said last, once it has stopped.
function finish(t, state = 'done', at = null) {
  if (!t) return;
  t.state = state;
  t.endedAt = at || t.endedAt;
  if (!t.answer && t.replies.length && state !== 'open') t.answer = t.replies[t.replies.length - 1].text;
}

// A short line saying what a tool was asked to do.
function summarize(input) {
  if (input === null || input === undefined) return '';
  if (typeof input === 'string') {
    try { return summarize(JSON.parse(input)); } catch { return oneLine(input); }
  }
  if (Array.isArray(input)) return oneLine(input.join(' '));
  for (const k of ['command', 'cmd', 'file_path', 'path', 'pattern', 'query', 'url', 'description', 'prompt', 'message', 'title']) {
    if (typeof input[k] === 'string' && input[k]) return oneLine(input[k]);
    if (Array.isArray(input[k])) return oneLine(input[k].join(' '));
  }
  const first = Object.values(input).find((v) => typeof v === 'string' && v);
  return first ? oneLine(first) : '';
}

const oneLine = (s, max = 200) => {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

module.exports = { turn, reply, finish, summarize, oneLine, clip };
