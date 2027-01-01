'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Memory, redact } = require('../src/supervisor/memory');
const { codexConfig, opencodeServers } = require('../src/supervisor/harnesses');

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-sup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('secrets are not kept in memory', () => {
  const out = redact(`key sk-${'a'.repeat(30)} password: hunter2hunter and awmcp_${'b'.repeat(40)}`);
  assert.ok(!/aaaa|hunter2|bbbb/.test(out), out);
});

test('search finds by words without accents and by pattern, and notes come and go', async (t) => {
  const chat = [
    { seq: 1, at: '2027-01-01T10:00:00Z', role: 'user', text: 'Minha fruta favorita é jabuticaba' },
    { seq: 2, at: '2027-01-02T10:00:00Z', role: 'supervisor', text: 'Anotado. O build da sessão api terminou.' },
    { seq: 3, at: '2027-01-02T10:01:00Z', role: 'system', text: 'jabuticaba no aviso' },
  ];
  const m = new Memory(temp(t), () => chat);
  m.semanticOff = true;
  assert.match(await m.search({ query: 'sessao' }), /#2/);
  const hits = await m.search({ query: 'jabuti.aba', mode: 'regex' });
  assert.match(hits, /#1/);
  assert.doesNotMatch(hits, /#3/);
  assert.equal(await m.search({ query: 'jabuticaba', from: 'supervisor' }), 'Nothing found.');
  m.note('prefere respostas curtas');
  const merged = m.notes();
  m.note('usa pt-BR');
  m.dropNotes(merged);
  assert.match(m.notes(), /usa pt-BR/);
  assert.doesNotMatch(m.notes(), /curtas/);
  assert.equal(m.forget('usa pt-br'), 1);
  assert.match(m.recap({ upTo: 1 }), /jabuticaba/);
  assert.doesNotMatch(m.recap({ upTo: 1 }), /build/);
});

test('the MCP servers of the user are listed, to be switched off', (t) => {
  const home = temp(t);
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'model = "m"\nmodel_provider = "p"\n[mcp_servers.one]\ncommand = "x"\n[mcp_servers.one.env]\nA = "1"\n');
  assert.deepEqual(codexConfig({ HOME: home }), { model: 'm', effort: undefined, provider: 'p', servers: ['one'] });
  fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'opencode', 'opencode.jsonc'), '{\n  // mine\n  "mcp": { "two": { "type": "remote", "url": "https://x//y" }, },\n}\n');
  assert.deepEqual(opencodeServers({ HOME: home }), ['two']);
});
