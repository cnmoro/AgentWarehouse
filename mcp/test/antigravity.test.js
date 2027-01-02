'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const agy = require('../src/transcripts/antigravity');
const screen = require('../src/screen');
const { decide } = require('../src/supervisor/agy-gate');
const { agyMeters } = require('../../lib/usage');

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-agy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const ID = '11111111-2222-3333-4444-555555555555';
const user = (text, at) => ({ source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: at, content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nx\n</ADDITIONAL_METADATA>` });
const model = (content, tool_calls) => ({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content, tool_calls });
const call = { name: 'run_command', args: { CommandLine: '"ls -l"' } };

test('the supervisor may only use its MCP tools and read what was attached', (t) => {
  const dir = temp(t);
  const uploads = path.join(dir, 'uploads');
  fs.mkdirSync(uploads);
  fs.writeFileSync(path.join(uploads, 'a.png'), 'x');
  fs.writeFileSync(path.join(dir, 'secret'), 'x');
  fs.symlinkSync(path.join(dir, 'secret'), path.join(uploads, 'link'));
  const ok = (name, args) => decide({ name, args }, 'aw', uploads);
  assert.ok(ok('mcp_aw_overview', {}));
  assert.ok(ok('call_mcp_tool', { ServerName: '"aw"', ToolName: '"overview"' }));
  assert.ok(ok('read_file', { Path: path.join(uploads, 'a.png') }));
  assert.ok(!ok('read_file', { Path: path.join(dir, 'secret') }));
  assert.ok(!ok('read_file', { Path: path.join(uploads, '..', 'secret') }));
  assert.ok(!ok('read_file', { Path: path.join(uploads, 'link') }));
  assert.ok(!ok('run_command', { CommandLine: 'id', ServerName: 'aw' }));
  assert.ok(!ok('call_mcp_tool', { ServerName: 'other' }));
  assert.ok(!ok('invoke_subagent', {}));
  assert.ok(!decide({ name: 'mcp_aw_overview' }, '-', '-'), 'no tools at all when none were given');
});

test('a conversation is read in turns, and found by the database the program holds open', (t) => {
  const data = path.join(temp(t), 'antigravity-cli');
  const logs = path.join(data, 'brain', ID, '.system_generated', 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const file = path.join(logs, 'transcript_full.jsonl');
  const write = (records) => fs.writeFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  write([user('first', 'a'), model('done it'), user('second', 'b'), model('looking', [call])]);
  fs.writeFileSync(path.join(data, 'history.jsonl'), `${JSON.stringify({ display: 'first', timestamp: 5000, workspace: '/w', conversationId: ID })}\n`);

  const found = agy.find({ openFiles: [path.join(data, 'conversations', `${ID}.db`)], cwd: '/elsewhere', data });
  assert.deepStrictEqual([found.id, found.file, found.confidence], [ID, file, 'exact']);
  assert.strictEqual(agy.find({ openFiles: [], cwd: '/w', data }).confidence, 'likely');
  assert.strictEqual(agy.find({ openFiles: [], cwd: '/w', since: 100, data }), null, 'typed before this program started');

  let r = agy.turns({ file }, { limit: 5 }).turns;
  assert.deepStrictEqual(r.map((x) => [x.prompt, x.state, x.answer]), [['first', 'done', 'done it'], ['second', 'open', null]]);
  assert.strictEqual(r[1].tools[0].summary, 'ls -l');
  assert.strictEqual(agy.working(file), true);
  assert.strictEqual(agy.turns({ file }, { limit: 1 }).turns[0].prompt, 'second');

  write([user('second', 'b'), model('', [call]), { source: 'MODEL', type: 'GENERIC', status: 'CANCELED', content: 'Step was canceled' }]);
  assert.strictEqual(agy.turns({ file }).turns[0].state, 'interrupted');
  assert.strictEqual(agy.working(file), false);
});

async function shown(lines) {
  const term = screen.terminal(100, 30);
  await new Promise((done) => term.write(lines.join('\r\n'), done));
  return term;
}
const RULE = '─'.repeat(90);
const FOOT = '                                        auto · Gemini Hydrogen · low';

test('an Antigravity screen: idle, working, typing, asking', async () => {
  const idle = await shown([RULE, '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)', RULE, `? for shortcuts${FOOT}`]);
  assert.deepStrictEqual([screen.working(idle), screen.draft(idle), screen.dialog(idle)], [false, null, null]);
  const busy = await shown(['> an earlier prompt', '⢿ Generating...', RULE, '>', RULE, `esc to cancel${FOOT}`]);
  assert.deepStrictEqual([screen.working(busy), screen.draft(busy)], [true, null]);
  const typed = await shown(['> an earlier prompt', RULE, '> half a sentence', RULE, `? for shortcuts${FOOT}`]);
  assert.strictEqual(screen.draft(typed), 'half a sentence');
  const asks = await shown([RULE, 'Requesting permission for:', '   touch hello.txt', '', 'Run this command?', '> 1. Yes, run command', '  2. No, cancel', '', '  ↑/↓ navigate · tab amend', `esc to cancel${FOOT}`]);
  assert.strictEqual(screen.dialog(asks).kind, 'approval');
  const trust = await shown(['Do you trust the contents of this project?', '', '> Yes, I trust this folder', '  No, exit', '', '  ↑/↓ navigate · enter confirm']);
  assert.match(screen.dialog(trust).text, /trust this folder/i);
});

test('plan limits are turned from what is left into what is used', () => {
  const meters = agyMeters({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [
    { window: 'weekly', remaining_fraction: 0.25, reset_time: '2027-01-05T00:00:00Z' }, { window: '5h', remaining_fraction: 0 }] }] } } });
  assert.deepStrictEqual(meters.map((m) => [m.group, m.label, m.percent, m.severity]), [['Gemini', '5h', 100, 'critical'], ['Gemini', 'Week', 75, null]]);
});
