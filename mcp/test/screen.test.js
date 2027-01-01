'use strict';
// What is read off a screen: questions waiting for an answer, signs of work, text typed and not sent.
const test = require('node:test');
const assert = require('node:assert');
const screen = require('../src/screen');

async function shows(lines, cols = 140) {
  const term = screen.terminal(cols, 40);
  await new Promise((resolve) => term.write(lines.join('\r\n'), resolve));
  return term;
}
const rule = '─'.repeat(60);

test('a numbered approval question is recognised with what it asks about', async () => {
  const term = await shows([rule, ' Bash command', '', '', ' touch x', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' esc to cancel']);
  const d = screen.dialog(term);
  assert.strictEqual(d.kind, 'approval');
  assert.match(d.text, /touch x/);
});

test('a menu without numbers is recognised by the keys it offers', async () => {
  const term = await shows([rule, ' Trust this folder?', '', ' /some/where', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' enter to confirm · esc to cancel']);
  assert.match(screen.dialog(term).text, /Trust this folder/);
});

test('an OpenCode permission question, without its side panel', async () => {
  const pad = (s) => s.padEnd(100);
  const term = await shows([`  ┃  △ Permission required${' '.repeat(40)}side panel`, `${pad('  ┃  $ rm x')}other text`, '  ┃', '  ┃   Allow once   Always allow   Reject']);
  const d = screen.dialog(term);
  assert.strictEqual(d.kind, 'approval');
  assert.ok(d.text.includes('$ rm x') && !d.text.includes('side panel'));
});

test('an ordinary screen with a numbered list asks nothing', async () => {
  const term = await shows(['Here is the plan:', '  1. read', '  2. write', '', rule, '❯ ', rule, '  ? for shortcuts']);
  assert.strictEqual(screen.dialog(term), null);
  assert.strictEqual(screen.draft(term), null);
  assert.strictEqual(screen.working(term), false);
});

test('text typed and not sent, but not the dim placeholder', async () => {
  assert.strictEqual(screen.draft(await shows([rule, '❯ half a thought', rule])), 'half a thought');
  assert.strictEqual(screen.draft(await shows([rule, '› \x1b[2mAsk Codex to do anything\x1b[22m', ''])), null);
});

test('OpenCode: the draft is inside its box', async () => {
  const box = (text) => ['  ┃', `  ┃  ${text}${' '.repeat(30)}side panel`, '  ┃', '  ┃  Build · Model', `  ╹${'▀'.repeat(40)}`];
  assert.strictEqual(screen.draft(await shows(box('fix the bug'))), 'fix the bug');
  assert.strictEqual(screen.draft(await shows(box('Ask anything… "What is this?"'))), null);
});

test('work in progress, and the last lines of a screen not yet full', async () => {
  const term = await shows(['one', 'two', '✳ Thinking… (esc to interrupt)']);
  assert.strictEqual(screen.working(term), true);
  assert.strictEqual(screen.lastLines(term, 2), 'two\n✳ Thinking… (esc to interrupt)');
});
