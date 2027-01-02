'use strict';
// The Supervisor button's side of the web terminal: sets it up in one go, keeps the MCP server (which runs it) alive,
// and passes the page's requests and the supervisor's events through. The work itself is in mcp/.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const express = require('express');
const setup = require('../mcp/src/setup');
const harnesses = require('../mcp/src/supervisor/harnesses');
const { supervisorKey } = require('../mcp/src/supervisor/key');

const ROOT = path.resolve(__dirname, '..');
const MCP = path.join(ROOT, 'mcp');
const MAX_UPLOAD = 25 * 1024 * 1024;
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const PASS = new Set(['GET /state', 'GET /messages', 'GET /memory', 'PUT /memory', 'POST /send', 'POST /hello', 'POST /stop', 'POST /read',
  'POST /settings', 'POST /reset', 'POST /consolidate', 'POST /followup/cancel']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// `connection()` says how this instance is reached; `publish(owner, msg)` sends to the owner's open pages.
function create({ dataDir, connection, publish }) {
  const dir = path.join(dataDir, 'mcp');
  const uploads = path.join(dataDir, 'supervisor', 'uploads');
  let child = null;
  let said = '';
  let starting = null;
  let stream = null;
  let backoff = 2000;
  let closed = false;

  const config = () => setup.current(dataDir);
  const enabled = () => {
    try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'supervisor', 'state.json'), 'utf8')).settings.enabled === true; } catch { return false; }
  };
  const installed = () => fs.existsSync(path.join(MCP, 'node_modules', '@modelcontextprotocol', 'server'));

  // A request to the MCP server; resolves to { status, body }.
  function ask(method, route, body) {
    const cfg = config();
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const req = http.request({
        host: '127.0.0.1', port: cfg.port, method, path: `/supervisor${route}`, timeout: route === '/consolidate' ? 6 * 60_000 : 30_000,
        headers: { 'x-supervisor-key': supervisorKey(dir), ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) },
      }, (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          try { resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks)) }); } catch { resolve({ status: 502, body: { error: 'Not an answer from the supervisor.' } }); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('The supervisor did not answer in time.')));
      req.on('error', reject);
      req.end(data);
    });
  }

  const healthy = async () => {
    try { return (await ask('GET', '/state')).status === 200; } catch { return false; }
  };

  function listen() {
    if (stream || closed || !config()) return;
    const req = http.get({ host: '127.0.0.1', port: config().port, path: '/supervisor/events', headers: { 'x-supervisor-key': supervisorKey(dir) } }, (res) => {
      if (res.statusCode !== 200) return req.destroy();
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (!block.startsWith('data: ')) continue;
          try { publish(config().owner, { t: 'sup', ev: JSON.parse(block.slice(6)) }); } catch (err) { console.error('supervisor event:', err.message); }
        }
      });
    });
    stream = req;
    const gone = () => {
      if (stream !== req) return;
      stream = null;
      if (!closed && enabled()) setTimeout(() => ensure().catch((err) => console.error('supervisor:', err.message)), 3000).unref();
    };
    req.on('error', gone);
    req.on('close', gone);
  }

  function install() {
    return new Promise((resolve, reject) => {
      const npm = path.join(path.dirname(process.execPath), 'npm');
      const p = spawn(fs.existsSync(npm) ? npm : 'npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: MCP, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out = (out + d).slice(-1500); });
      p.on('error', (err) => reject(new Error(`Could not run npm: ${err.message}`)));
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`npm could not install the MCP server's packages: ${out.trim().split('\n').slice(-3).join(' ')}`))));
    });
  }

  function start() {
    const env = { ...process.env, DATA_DIR: dataDir };
    said = '';
    const p = spawn(process.execPath, [path.join(MCP, 'bin', 'aw-mcp.js'), 'serve', '--data-dir', dataDir, '--default-listen', 'loopback', '--with-parent'],
      { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'pipe'] });
    child = p;
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { said = (said + d).slice(-2000); process.stdout.write(`[mcp] ${d}`); });
    p.on('error', (err) => console.error('supervisor:', err.message));
    p.on('exit', () => {
      if (child !== p) return;
      child = null;
      if (closed || !enabled()) return;
      setTimeout(() => ensure().catch((err) => console.error('supervisor:', err.message)), backoff).unref();
      backoff = Math.min(backoff * 2, 5 * 60_000);
    });
  }

  // Runs the MCP server, unless one already answers (set up to run on its own).
  function ensure() {
    if (starting) return starting;
    starting = (async () => {
      if (!(await healthy())) {
        if (!installed()) await install();
        if (!child) start();
        for (let i = 0; i < 100 && !(await healthy()); i++) {
          if (!child) break;
          await sleep(300);
        }
        if (!(await healthy())) {
          const why = said.trim().split('\n').slice(-3).join(' ');
          throw new Error(`The MCP server did not start on port ${config().port}. ${why || 'Another program, or an older MCP server, may be using that port.'}`);
        }
      }
      backoff = 2000;
      listen();
    })().finally(() => { starting = null; });
    return starting;
  }

  function stop() {
    if (child) child.kill('SIGTERM');
    child = null;
    if (stream) { const s = stream; stream = null; s.destroy(); }
  }

  // Only the login whose sessions the supervisor works with.
  const owns = (email) => {
    const cfg = config();
    return !cfg || cfg.owner === email;
  };

  async function status(email, fresh) {
    const cfg = config();
    const on = enabled();
    return {
      allowed: owns(email),
      owner: owns(email) ? undefined : cfg.owner,
      enabled: on,
      running: on && await healthy(),
      harnesses: await harnesses.detect({ fresh }),
    };
  }

  async function enable(email, { harness, model, lang }) {
    if (!harnesses.HARNESSES[harness]) throw new Error('Choose Claude Code, Codex, OpenCode or Antigravity.');
    const found = (await harnesses.detect({ fresh: true }))[harness];
    if (!found.installed) throw new Error(`${found.name} is not installed on this computer.`);
    if (!found.signedIn) throw new Error(`${found.name} is not signed in. Use its sign-in button first.`);
    // A server already running for this instance keeps its login: writing a new one would lock it out until restarted.
    if (!config() || !(await healthy())) await setup.prepare(dataDir, connection(), { owner: email });
    await ensure();
    const first = !fs.existsSync(path.join(dataDir, 'supervisor', 'chat.jsonl'));
    const r = await ask('POST', '/settings', { enabled: true, harness, ...(model === undefined ? {} : { model }) });
    if (r.status !== 200) throw new Error(r.body.error);
    if (first) await ask('POST', '/hello', { lang });
    return { ok: true };
  }

  async function disable() {
    if (await healthy()) await ask('POST', '/settings', { enabled: false });
    stop();
  }

  function router({ sessionFrom, sameOrigin }) {
    const r = express.Router();
    const fail = (res, err) => {
      console.error('supervisor:', err.message);
      res.status(500).json({ error: String(err.message).slice(0, 600) });
    };
    r.use((req, res, next) => {
      const session = sessionFrom(req);
      if (!session) return res.status(401).json({ error: 'Signed out. Reload the page.' });
      if (req.method !== 'GET' && !sameOrigin(req)) return res.status(403).json({ error: 'Bad origin' });
      res.set('Cache-Control', 'no-store');
      req.email = session.email;
      if (req.path !== '/status' && !owns(session.email)) return res.status(403).json({ error: 'The supervisor of this computer belongs to another login.' });
      return next();
    });

    r.get('/status', async (req, res) => {
      try {
        const out = await status(req.email, req.query.fresh === '1');
        if (out.enabled && out.allowed) ensure().catch((err) => console.error('supervisor:', err.message));
        res.json(out);
      } catch (err) { fail(res, err); }
    });
    r.post('/enable', express.json({ limit: '4kb' }), async (req, res) => {
      try { res.json(await enable(req.email, req.body || {})); } catch (err) { fail(res, err); }
    });
    r.post('/disable', async (req, res) => {
      try { await disable(); res.json({ ok: true }); } catch (err) { fail(res, err); }
    });

    // Files pasted, dropped or attached in the chat: the supervisor (and the agents) read them from disk.
    r.post('/upload', express.raw({ type: () => true, limit: MAX_UPLOAD }), (req, res) => {
      if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'No file received.' });
      const name = String(req.query.name || 'file').normalize('NFC').replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '').slice(-80) || 'file';
      try {
        fs.mkdirSync(uploads, { recursive: true, mode: 0o700 });
        const file = path.join(uploads, `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}-${name}`);
        fs.writeFileSync(file, req.body, { mode: 0o600, flag: 'wx' });
        const type = IMAGE_TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream';
        return res.json({ path: file, name, type });
      } catch (err) { return fail(res, err); }
    });
    r.get('/file/:name', (req, res) => {
      const name = path.basename(req.params.name);
      const type = IMAGE_TYPES[path.extname(name).toLowerCase()];
      res.set({ 'X-Content-Type-Options': 'nosniff', 'Content-Type': type || 'application/octet-stream', 'Cache-Control': 'private, max-age=3600' });
      if (!type) res.attachment(name);
      res.sendFile(name, { root: uploads, dotfiles: 'deny' }, (err) => { if (err && !res.headersSent) res.sendStatus(404); });
    });

    r.use(express.json({ limit: '1mb' }), async (req, res) => {
      if (!PASS.has(`${req.method} ${req.path}`)) return res.sendStatus(404);
      try {
        if (!config() || !enabled()) return res.status(409).json({ error: 'The supervisor is not set up.' });
        await ensure();
        const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
        const out = await ask(req.method, `${req.path}${query}`, req.method === 'GET' ? undefined : req.body || {});
        return res.status(out.status).json(out.body);
      } catch (err) { return fail(res, err); }
    });
    return r;
  }

  return {
    router,
    // Once the web terminal listens: the MCP server signs in to it.
    start() { if (config() && enabled()) ensure().catch((err) => console.error('supervisor:', err.message)); },
    close() { closed = true; stop(); },
  };
}

module.exports = { create };
