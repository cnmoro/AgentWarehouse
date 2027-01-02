'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Summaries, freeModels, paragraph, retryAt, scrub } = require('../../lib/summaries');

test('only free text models, the preferred ones first', () => {
  const m = (id, extra) => ({ id, context_length: 128000, architecture: { output_modalities: ['text'] }, ...extra });
  assert.deepStrictEqual(freeModels([
    m('a/other:free'), m('paid/model'), m('~a/latest:free'), m('x/toolcall:free'), m('y/small:free', { context_length: 4000 }),
    m('google/gemma-4-31b-it:free'),
  ]), ['google/gemma-4-31b-it:free', 'a/other:free']);
});

test('the answer becomes one paragraph', () => {
  assert.strictEqual(paragraph('<think>hm</think>\n**Summary**: Fixing\n\nthe build.'), 'Fixing the build.');
});

test('when to try again', () => {
  const now = 1000_000;
  assert.strictEqual(retryAt(new Headers({ 'retry-after': '30' }), null, now), now + 30_000);
  assert.strictEqual(retryAt(new Headers(), { error: { metadata: { headers: { 'X-RateLimit-Reset': String(now + 5000) } } } }, now), now + 5000);
  assert.strictEqual(retryAt(new Headers(), null, now), null);
});

test('secrets the censor may leave are removed', () => {
  const out = scrub('MY_API_KEY=abcdef123456 Authorization: Bearer abcdefghij1234567890 postgres://me:pw@db/x');
  for (const s of ['abcdef123456', 'abcdefghij1234567890', 'me:pw']) assert.ok(!out.includes(s), out);
});

// A session with an agent, without the censor's environment or the network.
function setup(t, { fail } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-sum-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const tab = { name: 'Tab 1', alive: true, pty: { pid: 1 }, changedAt: 1, currentCwd: () => '/work' };
  const terminals = { listGroups: () => [{ id: 'g1', name: 'one' }], tabsOf: () => [tab] };
  const talk = { name: 'Claude Code', messages: [{ role: 'user', text: 'fix the build' }] };
  const s = new Summaries({ terminals, dataDir, conversation: () => talk, key: 'k' });
  const sent = [];
  s.censor = async (text) => { if (fail) throw new Error('no censor'); return `censored ${text}`; };
  s.ask = async (text) => { sent.push(text); return { text: 'A paragraph about the build.', model: 'm' }; };
  s.settings.enabled = true;
  return { s, sent, talk, tab, dataDir };
}

test('nothing is sent again while nothing changed, and only censored text goes out', async (t) => {
  const { s, sent, talk } = setup(t);
  await s.summarize('g1');
  await s.summarize('g1');
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0], /^censored Session name: one[\s\S]*> fix the build/);
  assert.strictEqual(s.state('g1').text, 'A paragraph about the build.');
  talk.messages.push({ role: 'agent', text: 'done' });
  await s.summarize('g1');
  assert.strictEqual(sent.length, 2);
});

test('when the censor fails nothing is sent, and the periodic pass waits', async (t) => {
  const { s, sent } = setup(t, { fail: true });
  t.mock.method(console, 'error', () => {});
  await s.summarize('g1');
  assert.strictEqual(sent.length, 0);
  assert.ok(s.holdUntil > Date.now());
  assert.strictEqual(s.state('g1').error, 'no censor');
});

test('a session left out is never read, and off means nothing runs', async (t) => {
  const { s, sent } = setup(t);
  await s.summarize('g1');
  s.skip('g1', true);
  assert.strictEqual(s.state('g1').text, '');
  await s.summarize('g1', { force: true });
  s.skip('g1', false);
  s.enable(false);
  await s.summarize('g1', { force: true });
  assert.strictEqual(sent.length, 1);
});

test('a summary is redone only after a change, and not while it is fresh', (t) => {
  const { s, tab } = setup(t);
  const now = Date.now();
  assert.ok(s.due('g1', now));
  s.entries.g1 = { at: now - 3600_000, checkedAt: now - 3600_000 };
  tab.changedAt = now - 2 * 3600_000;
  assert.ok(!s.due('g1', now));
  tab.changedAt = now - 120_000;
  assert.ok(s.due('g1', now));
  s.entries.g1 = { at: now - 5 * 60_000, checkedAt: now - 5 * 60_000 };
  assert.ok(!s.due('g1', now));
});

test('the paid model takes over while the free ones are at their limit, without reasoning', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-sum-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const asked = [];
  let limited = true;
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    const sent = JSON.parse(body);
    asked.push(sent);
    if (sent.model.endsWith(':free') && limited) {
      return Response.json({ error: { code: 429, message: 'busy', metadata: { provider_name: 'X' } } }, { status: 429 });
    }
    return Response.json({ choices: [{ message: { content: 'A paragraph long enough to keep.' } }] });
  });
  const s = new Summaries({ terminals: {}, dataDir, conversation: () => null, key: 'k', paid: 'p/paid' });
  s.gap = 0;
  s.models = { at: Date.now(), ids: ['a:free', 'b:free'] };
  assert.strictEqual((await s.ask('x')).model, 'p/paid');
  assert.deepStrictEqual(asked.map((a) => a.model), ['a:free', 'b:free', 'p/paid']);
  assert.deepStrictEqual(asked[2].reasoning, { enabled: false });
  assert.ok(!s.blocked());
  assert.strictEqual(s.state('g').pausedUntil, null);
  // While the limit holds the free ones are left alone; after it, they are asked again.
  asked.length = 0;
  await s.ask('x');
  assert.deepStrictEqual(asked.map((a) => a.model), ['p/paid']);
  s.pausedUntil = Date.now() - 1;
  limited = false;
  assert.strictEqual((await s.ask('x')).model, 'a:free');
});

test('with no paid model the limit is waited out', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-sum-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { code: 429, message: 'free-models-per-day' } }, { status: 429 }));
  const s = new Summaries({ terminals: {}, dataDir, conversation: () => null, key: 'k', paid: '0' });
  s.gap = 0;
  s.models = { at: Date.now(), ids: ['a:free'] };
  await assert.rejects(s.ask('x'), /Rate limit/);
  assert.ok(s.blocked());
});
