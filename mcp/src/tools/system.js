'use strict';
// The machine and the plans: load, memory, disks, GPU, the limits left of Claude, Codex and OpenCode; the Notes pad.
const fs = require('fs');
const path = require('path');
const { z, json, cut } = require('./common');

// The page's charts keep long series; the latest values are what is wanted.
const trim = (v) => {
  if (Array.isArray(v)) return v.length > 12 && v.every((x) => typeof x !== 'object') ? undefined : v.slice(0, 20).map(trim);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => k !== 't' && k !== 'history' && k !== 'hist').map(([k, x]) => [k, trim(x)]));
  return typeof v === 'number' ? Math.round(v * 100) / 100 : v;
};

function register(tool, ctx) {
  tool('system_status', {
    title: 'Machine load and plan usage',
    description: 'CPU, memory, disks, GPU and busiest processes of the computer, and how much of the usage limits of the agent plans (Claude, Codex, OpenCode, Antigravity) is used. Check the limits before giving agents a lot of work.',
    inputSchema: z.object({}),
  }, async () => ctx.aw.use(async () => {
    const next = (type, ms) => ctx.aw.wait((m) => m.t === type, ms).catch(() => null);
    const sys = next('sys', 6000);
    const usage = ctx.aw.extra.usage ? Promise.resolve(ctx.aw.extra.usage) : next('usage', 9000);
    ctx.aw.send({ t: 'sysWant', want: 'full' });
    const [s, u] = await Promise.all([sys, usage]);
    ctx.aw.send({ t: 'sysWant', want: 'none' });
    return cut(json({ machine: s ? trim(s) : 'not available', usage: u ? trim(u) : 'not available' }), 30_000);
  }));

  tool('read_notes', {
    title: 'The user\'s Notes pad',
    description: 'The text of the user\'s Notes pad in Agent Warehouse (read only).',
    inputSchema: z.object({}),
  }, async () => {
    try {
      const all = JSON.parse(fs.readFileSync(path.join(ctx.cfg.dataDir, 'notes.json'), 'utf8'));
      return cut(all[ctx.cfg.owner]?.text || 'The Notes pad is empty.', 60_000);
    } catch {
      return 'The Notes pad is empty.';
    }
  });
}

module.exports = { register };
