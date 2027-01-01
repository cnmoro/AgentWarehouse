#!/usr/bin/env node
'use strict';
// Agent Warehouse MCP server: setup, run, tokens.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const config = require('../src/config');
const { Tokens } = require('../src/auth');
const { writeFileAtomic } = require('../../lib/atomic');

const USAGE = `Usage: aw-mcp <command> --data-dir <Agent Warehouse data folder>

  setup [--port N] [--owner EMAIL] [--token NAME]   prepare the MCP server of a running instance
        [--listen loopback,lan,tailscale]
  serve                                             run it
  check                                             see that it can reach the instance
  token create <name> [--read-only] [--show]        a token for one client
  token list
  token revoke <name>
`;

const ACCOUNT = 'mcp@agent-warehouse.local';

const fail = (msg) => { console.error(msg); process.exit(1); };

// The running server of a data folder, and the settings it was started with.
function findServer(dataDir) {
  for (const pid of fs.readdirSync('/proc').filter((e) => /^\d+$/.test(e))) {
    try {
      if (fs.statSync(`/proc/${pid}`).uid !== process.getuid()) continue;
      const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      if (!/node(js)?$/.test(args[0]) || !args.some((a) => a === 'server.js' || a.endsWith('/server.js'))) continue;
      const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
      const env = {};
      // The .env file first: what is in the environment wins, as with node --env-file.
      if (args.some((a) => a.startsWith('--env-file'))) {
        try {
          for (const l of fs.readFileSync(path.join(cwd, '.env'), 'utf8').split('\n')) {
            const m = /^\s*([A-Z_]+)\s*=\s*"?([^"#]*)"?\s*$/.exec(l);
            if (m) env[m[1]] = m[2].trim();
          }
        } catch { /* none */ }
      }
      for (const part of fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')) {
        const i = part.indexOf('=');
        if (i > 0) env[part.slice(0, i)] = part.slice(i + 1);
      }
      const script = args.find((a) => a.endsWith('server.js'));
      const root = path.dirname(path.resolve(cwd, script));
      if (!fs.existsSync(path.join(root, 'lib', 'terminals.js'))) continue;
      if (path.resolve(cwd, env.DATA_DIR || path.join(root, 'data')) === dataDir) return { pid, env, cwd };
    } catch { /* gone, or not ours to read */ }
  }
  return null;
}

function connection(dataDir) {
  const server = findServer(dataDir);
  if (!server) fail(`No running Agent Warehouse uses ${dataDir}. Start it, then run setup again.`);
  const { env, cwd } = server;
  const port = Number(env.PORT || 7681);
  const https = env.HTTPS === '1';
  const extra = String(env.LISTEN_ALSO || '').split(',').map((a) => a.trim()).filter(Boolean);
  const host = env.HOST || (env.TRUST_PROXY === '1' ? '127.0.0.1' : config.tailscaleIp() || '127.0.0.1');
  const all = [host, ...extra];
  const address = all.find(config.isLoopback) || extra.find((a) => a !== '0.0.0.0') || (host === '0.0.0.0' ? '127.0.0.1' : host);
  const url = `${https ? 'https' : 'http'}://${address.includes(':') ? `[${address}]` : address}:${port}`;
  const caFile = https ? path.resolve(cwd, env.HTTPS_CERT || path.join(dataDir, 'tls', 'cert.pem')) : undefined;
  let teams;
  if (env.TEAMS !== '0') {
    const home = path.resolve(cwd, env.TEAMS_HOME || path.join(dataDir, 'teams'));
    teams = { url: `http://127.0.0.1:${Number(env.TEAMS_PORT || port + 1000)}`, tokenFile: path.join(home, 'admin.token') };
  }
  return { url, caFile, teams, port };
}

// The MCP server's own login on the instance: a separate account, so the user's password is never stored.
async function serviceAccount(dataDir, owner) {
  process.env.DATA_DIR = dataDir;
  const auth = require('../../lib/auth');
  let users;
  try {
    users = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'), 'utf8'));
  } catch (err) {
    fail(`Cannot read ${path.join(dataDir, 'users.json')}: ${err.message}`);
  }
  const people = Object.keys(users).filter((e) => e !== ACCOUNT);
  const chosen = owner ? auth.normalizeEmail(owner) : people.length === 1 ? people[0] : null;
  if (!chosen || !users[chosen]) fail(`Whose sessions is this? Pass --owner with one of the logins: ${people.join(', ') || '(none)'}`);
  const password = crypto.randomBytes(32).toString('base64url');
  users[ACCOUNT] = { hash: await auth.hashPassword(password) };
  auth.saveUsers(users);
  return { owner: chosen, account: { email: ACCOUNT, password } };
}

function newToken(cfgDir, name, { readOnly, show }) {
  const token = new Tokens(cfgDir).create(name, { readOnly });
  if (show) return { token, shown: token };
  const file = path.join(cfgDir, `${name}.token`);
  writeFileAtomic(file, `${token}\n`);
  fs.chmodSync(file, 0o600);
  return { token, file };
}

function howToConnect(cfg, made) {
  const listen = config.resolveListen(cfg.listen);
  const secret = made.file ? `$(cat ${made.file})` : made.shown;
  const out = ['', made.file ? `The token is in ${made.file} (readable only by you).` : 'The token is shown once, here.', '',
    'Claude Code, on this computer:',
    `  claude mcp add --scope user --transport http agent-warehouse http://127.0.0.1:${cfg.port}/mcp --header "Authorization: Bearer ${secret}"`];
  const remote = listen.filter((a) => !config.isLoopback(a));
  if (remote.length && cfg.tls !== false) {
    out.push('', 'From another computer, over HTTPS:', ...remote.map((a) => `  https://${a}:${cfg.port}/mcp`),
      `  Copy ${path.join(config.mcpDir(cfg.dataDir), 'tls', 'cert.pem')} there (it exists once the server has run) and start the client with`,
      '  NODE_EXTRA_CA_CERTS=/path/to/cert.pem');
  }
  return out.join('\n');
}

async function main() {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'data-dir': { type: 'string' }, port: { type: 'string' }, listen: { type: 'string' }, owner: { type: 'string' }, token: { type: 'string' },
      'read-only': { type: 'boolean' }, show: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, sub, name] = positionals;
  if (o.help || !command) return console.log(USAGE);
  const given = o['data-dir'] || process.env.DATA_DIR;
  if (!given) fail('Say which instance: --data-dir <its data folder>');
  const dataDir = path.resolve(given);
  const dir = config.mcpDir(dataDir);

  if (command === 'setup') {
    const found = connection(dataDir);
    const port = Number(o.port) || found.port + 2000;
    if (!(port > 0 && port < 65536)) fail('--port must be a port number.');
    let old = {};
    try { old = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); } catch { /* the first time */ }
    const login = await serviceAccount(dataDir, o.owner || old.owner);
    const cfg = {
      listen: ['loopback', 'lan', 'tailscale'], tls: true, ...old,
      url: found.url, caFile: found.caFile, teams: found.teams, ...login, port: o.port ? port : old.port || port,
    };
    if (o.listen) cfg.listen = o.listen.split(',').map((a) => a.trim()).filter(Boolean);
    config.resolveListen(cfg.listen); // refuses what it does not understand
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileAtomic(path.join(dir, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
    fs.chmodSync(path.join(dir, 'config.json'), 0o600);
    console.log(`Set up for ${cfg.url} (sessions of ${cfg.owner}). MCP port ${cfg.port}, on ${config.resolveListen(cfg.listen).join(', ')}.`);
    const tokenName = o.token || 'supervisor';
    const tokens = new Tokens(dir);
    if (!tokens.all().some((t) => t.name === tokenName)) console.log(howToConnect({ ...cfg, dataDir }, newToken(dir, tokenName, { readOnly: o['read-only'], show: o.show })));
    else console.log(`The token "${tokenName}" already exists and stays valid.`);
    return;
  }

  if (command === 'token') {
    const tokens = new Tokens(dir);
    if (sub === 'list') {
      for (const t of tokens.all()) console.log(`${t.name}\t${t.scope}\tcreated ${t.created}`);
      return;
    }
    if (!name) fail(USAGE);
    if (sub === 'create') {
      const cfg = config.load(dataDir);
      return console.log(howToConnect(cfg, newToken(dir, name, { readOnly: o['read-only'], show: o.show })));
    }
    if (sub === 'revoke') {
      if (!tokens.revoke(name)) fail(`There is no token called "${name}".`);
      fs.rmSync(path.join(dir, `${name}.token`), { force: true });
      return console.log(`Revoked "${name}".`);
    }
    fail(USAGE);
  }

  const cfg = config.load(dataDir);
  if (command === 'check') {
    const { context } = require('../src/server');
    const ctx = context(cfg);
    await ctx.aw.use(async () => console.log(`Agent Warehouse: ${ctx.aw.state.tabs.length} terminals, ${ctx.procs.tabs().size} running.`));
    if (cfg.teams) console.log(`Teams: ${(await ctx.teams.request('GET', '/rooms')).length} rooms.`);
    ctx.aw.close();
    return;
  }
  if (command === 'serve') {
    const { start } = require('../src/server');
    const running = start(cfg);
    const stop = () => { running.close().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    process.on('uncaughtException', (err) => console.error('uncaught exception:', err));
    process.on('unhandledRejection', (err) => console.error('unhandled rejection:', err));
    await running.ready;
    return;
  }
  fail(USAGE);
}

main().catch((err) => fail(err.message));
