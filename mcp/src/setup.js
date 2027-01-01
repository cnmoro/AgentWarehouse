'use strict';
// Prepares <data>/mcp/ of an instance: how to reach it, and a login of the MCP server's own, so the user's password is
// never stored. Used by the command line and by the Supervisor button of the web terminal. No packages needed.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { writeFileAtomic } = require('../../lib/atomic');

const ACCOUNT = 'mcp@agent-warehouse.local';

function current(dataDir) {
  try { return JSON.parse(fs.readFileSync(path.join(config.mcpDir(dataDir), 'config.json'), 'utf8')); } catch { return null; }
}

async function serviceAccount(dataDir, owner) {
  process.env.DATA_DIR = dataDir;
  const auth = require('../../lib/auth');
  let users;
  try {
    users = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'), 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read ${path.join(dataDir, 'users.json')}: ${err.message}`);
  }
  const people = Object.keys(users).filter((e) => e !== ACCOUNT);
  const chosen = owner ? auth.normalizeEmail(owner) : people.length === 1 ? people[0] : null;
  if (!chosen || !users[chosen]) throw new Error(`Whose sessions is this? Pass --owner with one of the logins: ${people.join(', ') || '(none)'}`);
  const kept = current(dataDir)?.account;
  if (kept && users[ACCOUNT] && await auth.verifyPassword(kept.password, users[ACCOUNT].hash)) return { owner: chosen, account: kept };
  const password = crypto.randomBytes(32).toString('base64url');
  users[ACCOUNT] = { hash: await auth.hashPassword(password) };
  auth.saveUsers(users);
  return { owner: chosen, account: { email: ACCOUNT, password } };
}

// `connection`: { url, caFile, teams, port } of the running instance. `more` is merged over what is already set up.
async function prepare(dataDir, connection, { owner, port, ...more } = {}) {
  const old = current(dataDir) || {};
  const login = await serviceAccount(dataDir, owner || old.owner);
  const cfg = {
    tls: true, ...old, ...more,
    url: connection.url, caFile: connection.caFile, teams: connection.teams, ...login,
    port: port || old.port || connection.port + 2000,
  };
  if (cfg.listen) config.resolveListen(cfg.listen); // refuses what it does not understand
  const dir = config.mcpDir(dataDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileAtomic(path.join(dir, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  fs.chmodSync(path.join(dir, 'config.json'), 0o600);
  return cfg;
}

module.exports = { ACCOUNT, current, prepare };
