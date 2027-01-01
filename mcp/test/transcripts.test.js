'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const claude = require('../src/transcripts/claude');
const codex = require('../src/transcripts/codex');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awmcp-t-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = (name, records) => {
  const f = path.join(dir, name);
  fs.writeFileSync(f, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return f;
};
const at = '2027-01-01T10:00:00.000Z';

const asked = (text, extra = {}) => ({ type: 'user', timestamp: at, origin: { kind: 'human' }, message: { role: 'user', content: text }, ...extra });
const said = (content, stop = 'end_turn') => ({ type: 'assistant', timestamp: at, message: { role: 'assistant', content, stop_reason: stop } });
const words = (text) => [{ type: 'text', text }];

test('claude: prompts, answers, tools and what is not a prompt', () => {
  const f = file('c.jsonl', [
    asked('first question'),
    said([{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }], 'tool_use'),
    { type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x' }] } },
    said(words('first answer')),
    asked('<system-reminder>note</system-reminder>', { isMeta: true }),
    asked('second <pasted_content id="1">pasted</pasted_content id="1">'),
    asked('[Request interrupted by user]'),
    asked('third'),
  ]);
  const { turns, older } = claude.turns({ file: f }, { limit: 10 });
  assert.deepStrictEqual(turns.map((t) => [t.by, t.state, t.answer || '']), [['human', 'done', 'first answer'], ['human', 'interrupted', ''], ['human', 'open', '']]);
  assert.strictEqual(turns[0].prompt, 'first question');
  assert.deepStrictEqual(turns[0].tools.map((t) => [t.name, t.done]), [['Bash', true]]);
  assert.strictEqual(turns[1].prompt, 'second pasted');
  assert.strictEqual(older, null);
});

test('claude: pages go back without gaps or repeats', () => {
  const records = [];
  for (let i = 0; i < 40; i++) records.push(asked(`q${i}`), said(words(`a${i}`)));
  const f = file('p.jsonl', records);
  const seen = [];
  let before;
  for (let i = 0; i < 10; i++) {
    const r = claude.turns({ file: f }, { limit: 7, before });
    seen.unshift(...r.turns.map((t) => t.prompt));
    if (r.older === null) break;
    before = r.older;
  }
  assert.deepStrictEqual(seen, Array.from({ length: 40 }, (_, i) => `q${i}`));
});

test('claude: a prompt is confirmed as received or queued', () => {
  const f = file('d.jsonl', [asked('old prompt'), said(words('ok'))]);
  const mark = fs.statSync(f).size;
  const is = (text) => claude.delivered({ file: f }, mark, (s) => s.includes(text));
  assert.strictEqual(is('old prompt'), null);
  fs.appendFileSync(f, `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: 'later' })}\n`);
  assert.strictEqual(is('later'), 'queued');
  fs.appendFileSync(f, `${JSON.stringify(asked('now'))}\n`);
  assert.strictEqual(is('now'), 'received');
});

const event = (type, extra) => ({ type: 'event_msg', timestamp: at, payload: { type, ...extra } });
const message = (role, text, extra) => ({ type: 'response_item', timestamp: at, payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }], ...extra } });

test('codex: turns, injected context and whether it is working', () => {
  const f = file('x.jsonl', [
    { type: 'session_meta', payload: { id: 'abc', cwd: '/w' } },
    event('task_started'),
    message('user', '<environment_context>\n<cwd>/w</cwd>\n</environment_context>'),
    message('user', 'build it'),
    message('assistant', 'looking', { phase: 'commentary' }),
    { type: 'response_item', timestamp: at, payload: { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"make"}' } },
    message('assistant', 'built', { phase: 'final_answer' }),
    event('task_complete', { last_agent_message: 'built' }),
    event('task_started'),
    message('user', 'again'),
  ]);
  const { turns } = codex.turns({ file: f }, { limit: 5 });
  assert.deepStrictEqual(turns.map((t) => [t.prompt, t.state, t.answer || '']), [['build it', 'done', 'built'], ['again', 'open', '']]);
  assert.strictEqual(turns[0].tools[0].name, 'exec_command');
  assert.strictEqual(codex.working(f), true);
  fs.appendFileSync(f, `${JSON.stringify(event('turn_aborted'))}\n`);
  assert.strictEqual(codex.working(f), false);
  assert.strictEqual(codex.meta(f).id, 'abc');
});
