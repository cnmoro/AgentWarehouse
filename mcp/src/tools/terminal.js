'use strict';
// The terminals themselves: reading the screen, pressing keys, running commands in a shell.
const { z, TARGET, json, cut, line, onTab, label, AwError } = require('./common');
const { sleep } = require('../agents');

const KEYS = {
  enter: '\r', escape: '\x1b', tab: '\t', shift_tab: '\x1b[Z', backspace: '\x7f', space: ' ', delete: '\x1b[3~',
  up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', home: '\x1b[H', end: '\x1b[F', page_up: '\x1b[5~', page_down: '\x1b[6~',
  ctrl_c: '\x03', ctrl_d: '\x04', ctrl_z: '\x1a', ctrl_l: '\x0c', ctrl_u: '\x15', ctrl_r: '\x12', ctrl_a: '\x01', ctrl_e: '\x05', ctrl_w: '\x17',
};
// The mark the server's shells print at every prompt.
const PROMPT_MARK = /\x1b\]6973;[0-9a-f]+\x07/;
const OUTPUT_MAX = 60_000;

const middle = (s, max) => (s.length > max ? `${s.slice(0, max / 3)}\n[… ${s.length - max} characters left out …]\n${s.slice(-(max * 2) / 3)}` : s);

// Types a command at the prompt and collects what it prints until the prompt comes back.
async function run(ctx, tabId, command, { timeout, signal, progress }) {
  const stream = ctx.aw.stream(tabId, 300);
  try {
    const term = await stream.settle();
    const cursor = term.registerMarker(0);
    let recent = '';
    let prompted = false;
    let last = Date.now();
    const onData = (d) => {
      last = Date.now();
      recent = (recent + d).slice(-4000);
      if (PROMPT_MARK.test(recent)) prompted = true;
    };
    stream.listeners.add(onData);
    try {
      ctx.aw.send({ t: 'in', id: tabId, d: /\n/.test(command) ? `\x1b[200~${command}\x1b[201~\r` : `${command}\r` });
      const started = Date.now();
      let finished = false;
      let beat = started;
      while (Date.now() - started < timeout && !signal?.aborted) {
        await sleep(150, signal);
        const quiet = Date.now() - last;
        if (prompted && quiet > 150) { finished = true; break; }
        // A shell without the mark (not bash, or an ssh to elsewhere): quiet, with nothing running in the foreground.
        if (quiet > 1500 && Date.now() - started > 2500 && !ctx.procs.inspect(tabId, { maxAge: 0 }).foreground) { finished = true; break; }
        if (Date.now() - beat > 10_000) { beat = Date.now(); progress?.(`running for ${Math.round((beat - started) / 1000)}s`); }
      }
      await stream.settle();
      const from = cursor && !cursor.isDisposed && cursor.line >= 0 ? cursor.line : term.buffer.active.baseY;
      let output = ctx.screen.text(term, from);
      const rows = output.split('\n');
      // The first row is the prompt with the command; once it ended, the last is the prompt that followed.
      rows.shift();
      if (finished && prompted && rows.length) rows.pop();
      output = rows.join('\n');
      return { finished, output: middle(output, OUTPUT_MAX), program: finished ? null : ctx.procs.inspect(tabId, { maxAge: 0 }).foreground?.name || null };
    } finally {
      stream.listeners.delete(onData);
      cursor?.dispose();
    }
  } finally {
    stream.release();
  }
}

function register(tool, ctx) {
  tool('read_screen', {
    title: 'Read a terminal',
    description: 'What a terminal shows, as text: the screen and the lines above it. For agent conversations prefer read_conversation, which is complete and clean; use this for shells, commands, menus and questions on screen.',
    inputSchema: z.object({ target: TARGET, lines: z.number().int().min(5).max(3000).optional().describe('Last lines to return (default 60)') }),
  }, async ({ target, lines = 60 }) => onTab(ctx, target, async (found) => {
    const info = ctx.procs.inspect(found.tab.id);
    const shown = await ctx.aw.withScreen(found.tab.id, (term) => ctx.screen.lastLines(term, lines), Math.min(3000, lines + 50));
    const running = info.agent ? info.agent.kind : info.foreground?.name || (info.running ? 'shell prompt' : 'exited');
    return `${label(found)} · ${running} · ${info.cwd || ''}\n---\n${cut(shown, OUTPUT_MAX)}`;
  }));

  tool('search_terminal_history', {
    title: 'Search a terminal\'s history',
    description: 'Finds text in everything a terminal has printed, including what scrolled away long ago. Returns the newest matches with the lines around them.',
    inputSchema: z.object({ target: TARGET, query: z.string().min(1).max(200), matches: z.number().int().min(1).max(30).optional() }),
  }, async ({ target, query, matches = 5 }) => onTab(ctx, target, async (found) => {
    const id = found.tab.id;
    const ask = async (msg, type) => {
      const answer = ctx.aw.wait((m) => m.t === type && m.id === id, 30_000);
      ctx.aw.send(msg);
      return answer;
    };
    const { info } = await ask({ t: 'histInfo', id }, 'histInfo');
    // A record is a flag character and the line with its colours.
    const clean = (record) => line(String(record).slice(1).replace(/\x1b\[[0-9;]*m/g, ''), 300);
    const out = [];
    let from = info.total;
    let seq = 1;
    while (out.length < matches) {
      // The nearest match above `from`.
      const hit = await ask({ t: 'histSearch', id, q: query, from, dir: -1, seq: seq++ }, 'histFound');
      if (!(hit.line >= 0)) break;
      const around = await ask({ t: 'hist', id, from: Math.max(0, hit.line - 3), count: 7 }, 'histLines');
      out.push({ line: hit.line, around: around.lines.map(clean) });
      // Above what is already shown.
      from = Math.max(0, hit.line - 3);
      if (!from) break;
    }
    return out.length ? json(out) : `"${query}" is not in the history of ${label(found)}.`;
  }));

  tool('send_keys', {
    write: true,
    title: 'Press keys in a terminal',
    description: `Presses keys in order, then types "text" (without Enter) if given, and returns the screen. For answering menus and approval questions of an agent (e.g. keys ["down","enter"], or text "1"), or driving an interactive program. Keys: ${Object.keys(KEYS).join(', ')}.`,
    inputSchema: z.object({
      target: TARGET,
      keys: z.array(z.enum(Object.keys(KEYS))).max(100).optional(),
      text: z.string().max(5000).optional(),
    }),
  }, async ({ target, keys = [], text }) => onTab(ctx, target, async (found) => {
    if (!keys.length && !text) throw new AwError('Give `keys`, `text`, or both.');
    const id = found.tab.id;
    const stream = ctx.aw.stream(id, 300);
    try {
      await stream.settle();
      for (const k of keys) {
        ctx.aw.send({ t: 'in', id, d: KEYS[k] });
        await sleep(120);
      }
      if (text) ctx.aw.send({ t: 'in', id, d: text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '') });
      await sleep(900);
      const term = await stream.settle();
      return `${label(found)} after the keys:\n---\n${ctx.screen.lastLines(term, 30)}`;
    } finally {
      stream.release();
    }
  }));

  tool('interrupt', {
    write: true,
    title: 'Interrupt what is running',
    description: 'Stops the current work: Escape for an agent (it stays open, waiting for the next prompt), Ctrl+C for a program in a shell.',
    inputSchema: z.object({ target: TARGET }),
  }, async ({ target }) => onTab(ctx, target, async (found) => {
    const id = found.tab.id;
    const info = ctx.procs.inspect(id, { maxAge: 0 });
    if (!info.agent && !info.foreground) return `Nothing is running in ${label(found)}.`;
    if (info.agent) {
      const state = await ctx.agents.state(id, { look: true, info });
      // Escape on an idle agent clears what is typed or opens its history; only stop one that is doing something.
      if (state.status === 'idle') return `${label(found)} is idle already.`;
    }
    ctx.aw.send({ t: 'in', id, d: info.agent ? '\x1b' : '\x03' });
    await sleep(500);
    // Some ask for the key a second time before they stop.
    if (info.agent && await ctx.aw.withScreen(id, (term) => /esc again to (interrupt|stop)/i.test(ctx.screen.visible(term)))) ctx.aw.send({ t: 'in', id, d: '\x1b' });
    await sleep(1200);
    const shown = await ctx.aw.withScreen(id, (term) => ctx.screen.lastLines(term, 15));
    return `Sent ${info.agent ? 'Escape' : 'Ctrl+C'} to ${label(found)}:\n---\n${shown}`;
  }));

  tool('run_command', {
    write: true,
    title: 'Run a command in a shell',
    description: 'Runs a command line in a terminal that is at a shell prompt (no agent) and returns its output when it ends. The shell keeps its state (directory, variables), and the user can see it. Without a target, uses (or opens) the session "Supervisor shell". If it is still running when the time ends, follow it with read_screen.',
    inputSchema: z.object({
      command: z.string().min(1).max(20_000),
      target: TARGET.optional(),
      timeout_seconds: z.number().int().min(1).max(3600).optional().describe('Default 60'),
    }),
  }, async ({ command, target, timeout_seconds: timeout = 60 }, extra) => ctx.aw.use(async () => {
    let id;
    let name;
    if (target) {
      const { findTab } = require('./common');
      const found = findTab(ctx, ctx.aw.state, target);
      id = found.tab.id;
      name = label(found);
    } else {
      name = 'Supervisor shell';
      const existing = ctx.aw.state.groups.find((g) => g.name === name);
      id = existing ? ctx.aw.state.tabs.find((t) => t.group === existing.id)?.id : null;
      if (!id) {
        id = await ctx.aw.create({ name });
        await ctx.aw.change({ t: 'resize', id, cols: 160, rows: 40 });
        await require('./sessions').shellReady(ctx, id);
      }
    }
    const info = ctx.procs.inspect(id, { maxAge: 0 });
    if (!info.running) throw new AwError(`The shell of "${name}" has ended. send_keys ["enter"] starts a new one.`);
    if (info.agent) throw new AwError(`"${name}" is running ${info.agent.kind}: use send_prompt.`);
    if (info.foreground) throw new AwError(`"${info.foreground.name}" is running in "${name}". Use read_screen and send_keys, or interrupt it.`);
    const clean = command.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
    const r = await run(ctx, id, clean, { timeout: timeout * 1000, signal: extra.signal, progress: extra.progress });
    const head = r.finished ? `${name}: finished.` : `${name}: STILL RUNNING${r.program ? ` (${r.program})` : ''} after ${timeout}s.`;
    return `${head}\n---\n${r.output}`;
  }));
}

module.exports = { register, KEYS };
