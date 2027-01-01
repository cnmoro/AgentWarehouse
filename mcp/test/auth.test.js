'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Tokens, Throttle } = require('../src/auth');
const config = require('../src/config');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awmcp-a-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('tokens are stored hashed, checked, scoped and revoked', () => {
  const tokens = new Tokens(dir);
  const full = tokens.create('boss');
  const look = tokens.create('viewer', { readOnly: true });
  assert.ok(!fs.readFileSync(path.join(dir, 'tokens.json'), 'utf8').includes(full.slice(6)));
  assert.strictEqual(fs.statSync(path.join(dir, 'tokens.json')).mode & 0o777, 0o600);
  assert.strictEqual(tokens.check(full).scope, 'full');
  assert.strictEqual(new Tokens(dir).check(look).scope, 'read');
  assert.ok(!tokens.check(`${full}x`) && !tokens.check(''));
  assert.throws(() => tokens.create('boss'));
  assert.ok(tokens.revoke('boss'));
  assert.ok(!tokens.check(full));
});

test('an address that keeps guessing is shut out for a while', () => {
  const throttle = new Throttle({ max: 3, windowMs: 60_000 });
  for (let i = 0; i < 3; i++) throttle.fail('a');
  assert.ok(throttle.blocked('a') > 0);
  assert.ok(!throttle.blocked('b'));
});

test('listening addresses: names and literal addresses, nothing else', () => {
  assert.deepStrictEqual(config.resolveListen(['loopback', '10.0.0.5', 'loopback']), ['127.0.0.1', '10.0.0.5']);
  assert.throws(() => config.resolveListen(['everywhere']));
});
