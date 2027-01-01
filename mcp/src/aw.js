'use strict';
// A client of the running Agent Warehouse: it signs in like a browser (with its own account) and speaks the page's
// WebSocket and HTTP API. Nothing of the server is changed, so it can be started, stopped and updated while the
// terminals go on. Connected only while it is being used: a connected page makes the server sample usage.
const fs = require('fs');
const http = require('http');
const https = require('https');
const { EventEmitter } = require('events');
const WebSocket = require('ws');
const screen = require('./screen');

const IDLE_MS = 2 * 60_000;
const TIMEOUT = 15_000;

class AwError extends Error {}

// One tab being read: a terminal emulator kept in step with the server's.
class Stream {
  constructor(client, id, lines) {
    Object.assign(this, { client, id, lines, users: 0, seq: 0, term: screen.terminal(), pending: Promise.resolve() });
    this.listeners = new Set();
    this.timer = null;
    this.restart();
  }

  restart() {
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new AwError('The terminal did not answer. Was it closed?')), TIMEOUT);
      this.snapshot = () => { clearTimeout(timer); resolve(); };
    });
    this.ready.catch(() => {});
  }

  write(data) {
    this.pending = new Promise((resolve) => this.term.write(data, () => {
      if (this.client.ws) this.client.send({ t: 'ack', id: this.id, seq: this.seq, n: data.length });
      resolve();
    }));
  }

  message(msg) {
    if (msg.t === 'snap') {
      this.term.reset();
      this.term.resize(msg.cols, msg.rows);
      this.seq = msg.seq;
      this.write(msg.d);
      this.pending.then(() => this.snapshot());
    } else if (msg.t === 'out') {
      this.write(msg.d);
      for (const fn of this.listeners) fn(msg.d);
    } else if (msg.t === 'size') this.term.resize(msg.cols, msg.rows);
  }

  // Everything received so far is on the emulated screen.
  async settle() {
    await this.ready;
    await this.pending;
    return this.term;
  }

  release() {
    if (--this.users > 0) return;
    this.timer = setTimeout(() => this.client.drop(this.id), 5000);
    this.timer.unref?.();
  }
}

class AwClient extends EventEmitter {
  constructor({ url, ca, account }) {
    super();
    this.setMaxListeners(100);
    this.url = new URL(url);
    this.ca = ca ? fs.readFileSync(ca) : undefined;
    this.account = account;
    this.cookie = null;
    this.ws = null;
    this.connecting = null;
    this.streams = new Map();
    this.state = null;
    this.extra = {}; // the latest sys, usage, notes, teams messages
    this.busy = 0;
    this.idleTimer = null;
    this.queue = Promise.resolve();
  }

  // ---------------------------------------------------------------- http

  raw(method, pathname, { body, headers = {}, timeout = 60_000 } = {}) {
    const lib = this.url.protocol === 'https:' ? https : http;
    const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const req = lib.request({
        host: this.url.hostname, port: this.url.port, method, path: pathname, ca: this.ca, timeout,
        headers: {
          origin: this.url.origin,
          ...(this.cookie ? { cookie: this.cookie } : {}),
          ...(data ? { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json', 'content-length': data.length } : {}),
          ...headers,
        },
      }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (d) => {
          size += d.length;
          if (size > 64 * 1024 * 1024) req.destroy(new AwError('The answer is too big.'));
          chunks.push(d);
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new AwError('Agent Warehouse did not answer in time.')));
      req.on('error', (err) => reject(err instanceof AwError ? err : new AwError(`Cannot reach Agent Warehouse at ${this.url.origin}: ${err.code || err.message}`)));
      req.end(data);
    });
  }

  login() {
    this.signingIn ||= (async () => {
      this.cookie = null;
      const res = await this.raw('POST', '/api/login', { body: { email: this.account.email, password: this.account.password } });
      if (res.status !== 200) throw new AwError(`Agent Warehouse refused the MCP server's account (${res.status}). Run the setup again.`);
      this.cookie = String(res.headers['set-cookie']?.[0] || '').split(';')[0];
    })().finally(() => { this.signingIn = null; });
    return this.signingIn;
  }

  // A JSON request to the server's API, signing in when needed.
  async request(method, pathname, { query, body } = {}) {
    const qs = query ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null))}` : '';
    if (!this.cookie) await this.login();
    let res = await this.raw(method, pathname + qs, { body });
    if (res.status === 401) {
      await this.login();
      res = await this.raw(method, pathname + qs, { body });
    }
    let out = null;
    try { out = JSON.parse(res.body.toString('utf8')); } catch { /* not JSON */ }
    if (res.status >= 400) throw new AwError(out?.error || `Agent Warehouse answered ${res.status}.`);
    return out ?? res.body;
  }

  // ---------------------------------------------------------------- websocket

  // Keeps the connection open while `fn` runs.
  async use(fn) {
    this.busy++;
    clearTimeout(this.idleTimer);
    try {
      await this.connect();
      return await fn(this);
    } finally {
      if (--this.busy === 0) {
        this.idleTimer = setTimeout(() => this.close(), IDLE_MS);
        this.idleTimer.unref?.();
      }
    }
  }

  connect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.state) return Promise.resolve();
    this.connecting ||= this.open().catch(async (err) => {
      if (!err.signedOut) throw err;
      await this.login();
      await this.open();
    }).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async open() {
    if (!this.cookie) await this.login();
    const ws = new WebSocket(`${this.url.protocol === 'https:' ? 'wss' : 'ws'}://${this.url.host}/ws`, {
      headers: { cookie: this.cookie, origin: this.url.origin }, ca: this.ca, maxPayload: 64 * 1024 * 1024,
    });
    this.ws = ws;
    this.state = null;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { ws.terminate(); reject(new AwError('Agent Warehouse did not answer in time.')); }, TIMEOUT);
      ws.on('unexpected-response', (req, res) => {
        clearTimeout(timer);
        const err = new AwError(`Agent Warehouse refused the connection (${res.statusCode}).`);
        err.signedOut = res.statusCode === 401;
        reject(err);
        ws.terminate();
      });
      ws.on('error', (err) => { clearTimeout(timer); reject(new AwError(`Cannot reach Agent Warehouse: ${err.message}`)); });
      ws.on('close', (code) => {
        clearTimeout(timer);
        if (code === 4001) this.cookie = null;
        if (this.ws === ws) this.closed();
        reject(new AwError('The connection to Agent Warehouse closed.'));
      });
      ws.on('message', (data) => {
        let msg;
        try { msg = JSON.parse(data); } catch { return; }
        this.message(msg);
        if (msg.t === 'list') { clearTimeout(timer); resolve(); }
      });
    });
    this.send({ t: 'sysWant', want: 'none' });
  }

  message(msg) {
    if (msg.t === 'list') this.state = { ...this.state, tabs: msg.tabs, groups: msg.groups, folders: msg.folders, separators: msg.separators, layout: msg.layout };
    else if (msg.t === 'hello') this.state = { ...this.state, maxTabs: msg.maxTabs, features: msg.features };
    else if (msg.t === 'snap' || msg.t === 'out' || msg.t === 'size') this.streams.get(msg.id)?.message(msg);
    else if (['sys', 'usage', 'teams', 'apps', 'layouts'].includes(msg.t)) this.extra[msg.t] = msg;
    this.emit('message', msg);
  }

  closed() {
    this.ws = null;
    this.state = null;
    this.streams.clear();
    this.emit('disconnected');
  }

  close() {
    const ws = this.ws;
    this.closed();
    ws?.close();
  }

  send(msg) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new AwError('Not connected to Agent Warehouse.');
    this.ws.send(JSON.stringify(msg));
  }

  // The next message `accept` takes.
  wait(accept, timeout = TIMEOUT) {
    return new Promise((resolve, reject) => {
      const done = (fn, value) => {
        clearTimeout(timer);
        this.off('message', onMessage);
        this.off('disconnected', onGone);
        fn(value);
      };
      const onMessage = (msg) => { if (accept(msg)) done(resolve, msg); };
      const onGone = () => done(reject, new AwError('The connection to Agent Warehouse closed.'));
      const timer = setTimeout(() => done(reject, new AwError('Agent Warehouse did not answer in time.')), timeout);
      this.on('message', onMessage);
      this.on('disconnected', onGone);
    });
  }

  // Sends a change and waits for the list that follows it.
  async change(msg) {
    const listed = this.wait((m) => m.t === 'list', 3000).catch(() => null);
    this.send(msg);
    await listed;
    return this.state;
  }

  // A new terminal: one at a time, since the answer does not say which request it is for.
  create({ name, cwd, group } = {}) {
    const run = async () => {
      const answer = this.wait((m) => m.t === 'created' || m.t === 'error');
      this.send({ t: 'create', name, cwd, group });
      const msg = await answer;
      if (msg.t === 'error') throw new AwError(msg.msg);
      if (!this.state.tabs.some((t) => t.id === msg.id)) await this.wait((m) => m.t === 'list' && m.tabs.some((t) => t.id === msg.id), 3000).catch(() => {});
      return msg.id;
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  // The tab, read with at least `lines` of history. Call release() when done.
  stream(id, lines = 500) {
    let s = this.streams.get(id);
    if (!s) {
      s = new Stream(this, id, lines);
      this.streams.set(id, s);
      this.send({ t: 'attach', id, lines });
    } else if (s.lines < lines) {
      s.lines = lines;
      s.restart();
      this.send({ t: 'attach', id, lines, refresh: true });
    }
    clearTimeout(s.timer);
    s.users++;
    return s;
  }

  drop(id) {
    const s = this.streams.get(id);
    if (!s || s.users > 0) return;
    this.streams.delete(id);
    if (this.ws?.readyState === WebSocket.OPEN) this.send({ t: 'detach', id });
    s.term.dispose();
  }

  // Runs `fn` with the screen of a tab.
  async withScreen(id, fn, lines) {
    const s = this.stream(id, lines);
    try {
      await s.settle();
      return await fn(s.term, s);
    } finally {
      s.release();
    }
  }
}

module.exports = { AwClient, AwError };
