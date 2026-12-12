'use strict';
// Test server for teams/tests: the Teams part of the warehouse alone, on 127.0.0.1:TEAMS_PORT, with a stand-in for
// the terminals (a "session" started by a subagent runs its command in bash and records it). CONTROL_PORT takes
// the test-only calls (import an agents.txt).
const http = require('http');
const { spawnSync } = require('child_process');
const EventEmitter = require('events');
const { Teams } = require('../../lib/teams');
const legacy = require('../../lib/teams/legacy');

class FakeTerminals extends EventEmitter {
  constructor() { super(); this.groups = new Map(); this.created = []; }
  tabsOf() { return []; }
  setAgent(gid, name) { const g = this.groups.get(gid); if (g) g.agent = name; }
  create(name, cwd, { start } = {}) {
    if (process.env.FAKE_TERMINAL_LIMIT === '1') return null;
    const id = String(this.created.length + 1).padStart(4, '0');
    this.groups.set(id, { id, name, agent: null });
    this.created.push({ name, cwd, start });
    spawnSync('bash', ['-c', start], { cwd, stdio: 'ignore', timeout: 20000 });
    return { id, group: id };
  }
}

const teams = new Teams({ dataDir: process.env.TEAMS_HOME, terminals: new FakeTerminals(), localPort: Number(process.env.TEAMS_PORT) });
teams.listenLocal();
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    try {
      const d = JSON.parse(body || '{}');
      if (req.url === '/legacy') return res.end(JSON.stringify(legacy.importFile(teams.store, d.file, teams.settings.language)));
      res.statusCode = 404; res.end('{}');
    } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: err.message })); }
  });
}).listen(Number(process.env.CONTROL_PORT), '127.0.0.1');
process.on('SIGTERM', () => { teams.close(); process.exit(0); });
