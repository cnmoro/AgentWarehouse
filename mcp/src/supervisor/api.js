'use strict';
// What the page asks of the supervisor, through the web terminal: served on the loopback only, with a key the two share.
const crypto = require('crypto');

const MAX = 1024 * 1024;

const readJson = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  req.on('data', (d) => {
    size += d.length;
    if (size > MAX) { reject(new Error('Too large.')); req.destroy(); } else chunks.push(d);
  });
  req.on('end', () => {
    try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}); } catch { reject(new Error('Not JSON.')); }
  });
  req.on('error', reject);
});

const sameKey = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

function handler(engine, key) {
  const streams = new Set();
  engine.listeners.add((event) => {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of streams) res.write(data);
  });
  const beat = setInterval(() => { for (const res of streams) res.write(': alive\n\n'); }, 25_000);
  beat.unref();

  const routes = {
    'GET /state': () => engine.publicState(),
    'GET /messages': (q) => engine.messages({ before: Number(q.get('before')) || Infinity, limit: Number(q.get('limit')) || 60, query: q.get('q') || '' }),
    'GET /memory': () => ({
      knowledge: engine.memory.knowledge(),
      notes: engine.memory.notes(),
      digests: engine.memory.digestNames().slice(-20).reverse().map((name) => ({ name, text: engine.memory.digest(name) })),
    }),
    'PUT /memory': (q, body) => {
      if (typeof body.knowledge === 'string') engine.memory.setKnowledge(body.knowledge.slice(0, 60_000));
      return { ok: true };
    },
    'POST /send': (q, body) => engine.send(body),
    'POST /hello': (q, body) => { engine.hello(body.lang); return { ok: true }; },
    'POST /stop': () => { engine.stop(); return { ok: true }; },
    'POST /read': (q, body) => { engine.markRead(body.seq); return { ok: true }; },
    'POST /settings': (q, body) => { engine.settings(body); return engine.publicState(); },
    'POST /reset': () => { engine.reset(); return { ok: true }; },
    'POST /consolidate': async () => { await engine.consolidate(); return engine.publicState(); },
    'POST /followup/cancel': (q, body) => ({ ok: engine.cancelFollowup(String(body.id)) }),
  };

  return async function supervisorRequest(req, res, url) {
    const reply = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    if (!local || !sameKey(req.headers['x-supervisor-key'], key)) return reply(404, { error: 'Not found.' });
    const name = url.pathname.slice('/supervisor'.length);
    if (req.method === 'GET' && name === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`data: ${JSON.stringify({ type: 'state', state: engine.publicState() })}\n\n`);
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return null;
    }
    const route = routes[`${req.method} ${name}`];
    if (!route) return reply(404, { error: 'Not found.' });
    try {
      const body = req.method === 'GET' ? {} : await readJson(req);
      return reply(200, await route(url.searchParams, body));
    } catch (err) {
      return reply(400, { error: err.message });
    }
  };
}

module.exports = { handler };
