'use strict';
// Sessions, tabs and folders: seeing them all, opening, naming, arranging and closing them.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { z, TARGET, json, line, ago, sessions, pick, findSession, findTab, onTab, label, AwError } = require('./common');
const { sleep } = require('../agents');

const AGENT = z.enum(['claude', 'codex', 'opencode', 'agy']);
const COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'gray', 'none'];

const newId = () => crypto.randomBytes(8).toString('hex');

// The paragraphs the web terminal keeps on each session (lib/summaries.js), by session id; none while they are off.
function readSummaries(dataDir) {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(dataDir, 'summaries', name), 'utf8'));
  try { return read('settings.json').enabled ? read('summaries.json') : {}; } catch { return {}; }
}

// The shell is ready to be typed at once it is drawn and quiet.
async function shellReady(ctx, tabId) {
  const stream = ctx.aw.stream(tabId, 200);
  try {
    let last = '';
    let same = 0;
    for (let i = 0; i < 60; i++) {
      await sleep(200);
      const term = await stream.settle();
      const now = ctx.screen.text(term);
      same = now && now === last ? same + 1 : 0;
      last = now;
      if (same >= 3 && !ctx.procs.inspect(tabId, { maxAge: 0 }).foreground) return true;
    }
    return false;
  } finally {
    stream.release();
  }
}

// Types the command that starts an agent and waits until it can be talked to (or asks something).
async function startAgent(ctx, tabId, { agent, args, command, prompt }) {
  const start = command || [ctx.cfg.commands?.[agent] || agent, args].filter(Boolean).join(' ');
  if (/[\x00-\x1f\x7f]/.test(start)) throw new AwError('The command must be a single line.');
  await shellReady(ctx, tabId);
  ctx.aw.send({ t: 'in', id: tabId, d: `${start}\r` });
  // Ready: the program stays up, reads keys one by one, and what it draws has settled.
  let state = null;
  let steady = 0;
  let seen = null;
  let last = '';
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    const info = ctx.procs.inspect(tabId, { maxAge: 0 });
    if (!info.agent) {
      state = null;
      if (seen !== null || (i > 20 && !info.foreground)) break; // it ended, or never started
      continue;
    }
    seen = info.agent.pid;
    state = await ctx.agents.state(tabId, { look: true, info });
    if (state.status === 'needs_approval' || state.status === 'needs_input') break;
    const { drawn, whole, alternate } = await ctx.aw.withScreen(tabId, (term) => {
      const shown = ctx.screen.visible(term);
      return { drawn: shown.split('\n').filter((l) => l.trim()).length, whole: shown, alternate: term.buffer.active.type === 'alternate' };
    });
    const settled = drawn > 3 && whole === last && state.status === 'idle' && ctx.procs.rawMode(info.agent.pid)
      && (info.agent.kind !== 'opencode' || alternate); // its interface takes the whole screen
    last = whole;
    steady = settled ? steady + 1 : 0;
    if (steady >= 4) break;
  }
  if (!state) {
    if (!agent && !prompt && seen === null) return { typed: start }; // a command that is not an agent
    const shown = await ctx.aw.withScreen(tabId, (term) => ctx.screen.lastLines(term, 25));
    throw new AwError(`"${start}" ${seen === null ? 'did not start an agent' : 'started and then ended'}. On the screen:\n${shown}`);
  }
  const ready = state.question || steady >= 4;
  const out = { typed: start, agent: state.agent, status: ready ? state.status : 'starting' };
  if (state.question) out.asks = state.question;
  if (prompt) {
    if (state.question) out.prompt = 'NOT sent: it is asking a question first. Answer it with send_keys, then use send_prompt.';
    else if (!ready) out.prompt = 'NOT sent: it did not become ready in time. Check read_screen, then use send_prompt.';
    else {
      const sent = await ctx.agents.send(tabId, prompt);
      out.prompt = sent.delivery;
    }
  }
  return out;
}

function register(tool, ctx) {
  tool('overview', {
    title: 'Overview of every session',
    description: 'Every session in Agent Warehouse, in sidebar order: folder, tabs, which agent runs in each (claude, codex, opencode, agy) and its status (working, idle, needs_approval, needs_input, shell, running_command, exited), with the start of its last prompt and answer. When the user has session summaries on, each session also has a paragraph on what it is about and when it was made: use it to tell sessions apart. Start here.',
    inputSchema: z.object({
      folder: z.string().optional().describe('Only the sessions of this folder'),
      status: z.array(z.string()).optional().describe('Only tabs with one of these statuses'),
      previews: z.boolean().optional().describe('Include last prompt and answer (default true)'),
    }),
  }, async ({ folder, status, previews = true }) => ctx.aw.use(async () => {
    const state = ctx.aw.state;
    let list = sessions(state);
    if (folder) list = list.filter((s) => (s.folderName || '').toLowerCase() === folder.toLowerCase() || s.folder === folder);
    // Looking at every screen and conversation one after another would take seconds with many agents: a few at a time.
    const rowOf = async (t) => {
      const info = ctx.procs.inspect(t.id);
      const st = await ctx.agents.state(t.id, { look: !!info.agent, info });
      if (status && !status.includes(st.status)) return null;
      const row = { tab: t.name, id: t.id, agent: st.agent, status: st.status, cwd: info.cwd, lastOutput: ago(t.changedAt) };
      if (!info.agent && st.detail) row.running = st.detail;
      if (st.title) row.title = line(st.title, 80);
      if (st.question) row.asks = line(st.question, 300);
      if (st.draft) row.unsentDraft = line(st.draft, 120);
      if (previews && info.agent) {
        try {
          const { turns, confidence } = await ctx.agents.turns(t.id, { limit: 1 });
          const last = turns[0];
          if (last) {
            row.lastPrompt = line(last.prompt, 160);
            const said = last.answer || last.replies[last.replies.length - 1]?.text;
            if (said) row[last.answer ? 'lastAnswer' : 'latestReply'] = line(said, 240);
          }
          if (confidence === 'likely') row.conversationMatch = 'uncertain';
        } catch (err) {
          row.conversationError = err.message;
        }
      }
      return row;
    };
    const all = list.flatMap((s) => s.tabs);
    const rows = new Map();
    for (let i = 0; i < all.length; i += 8) await Promise.all(all.slice(i, i + 8).map(async (t) => rows.set(t.id, await rowOf(t))));
    const summaries = readSummaries(ctx.cfg.dataDir);
    const out = [];
    for (const s of list) {
      const tabs = s.tabs.map((t) => rows.get(t.id)).filter(Boolean);
      if (status && !tabs.length) continue;
      const known = summaries[s.id];
      out.push({ session: s.name, id: s.id, folder: s.folderName, color: s.color || undefined, teamsAgent: s.agent || undefined,
        summary: known?.text, summarized: known ? ago(known.at) : undefined, tabs });
    }
    return json({ sessions: out, folders: state.folders.map((f) => ({ name: f.name, id: f.id, color: f.color || undefined })) });
  }));

  tool('create_session', {
    write: true,
    title: 'Open a new session',
    description: 'Opens a new session (a terminal) in a folder of the computer, optionally starting an agent in it and giving it a first prompt.',
    inputSchema: z.object({
      name: z.string().min(1).max(60),
      cwd: z.string().optional().describe('Working directory, absolute or starting with ~ (default: home)'),
      folder: z.string().optional().describe('Sidebar folder to put it in (created if new)'),
      agent: AGENT.optional().describe('Start this agent'),
      args: z.string().max(500).optional().describe('Arguments for the agent command, e.g. "--continue" or "resume --last"'),
      command: z.string().max(1000).optional().describe('Instead of `agent`: any command line to type in the new shell'),
      prompt: z.string().max(100_000).optional().describe('First prompt for the agent'),
    }),
  }, async ({ name, cwd, folder, agent, args, command, prompt }) => ctx.aw.use(async () => {
    if (prompt && !agent && !command) throw new AwError('A prompt needs an agent to receive it.');
    if (cwd) await ctx.aw.request('GET', '/api/files/list', { query: { path: cwd } });
    const id = await ctx.aw.create({ name, cwd });
    const tab = ctx.aw.state.tabs.find((t) => t.id === id);
    if (folder) {
      const f = ctx.aw.state.folders.find((x) => x.name.toLowerCase() === folder.toLowerCase() || x.id === folder);
      await ctx.aw.change({ t: 'setFolder', ids: [tab.group], folder: f ? f.id : newId(), name: f ? undefined : folder });
    }
    await ctx.aw.change({ t: 'resize', id, cols: 140, rows: 40 }); // no browser has sized it yet
    const out = { session: name, sessionId: tab.group, tabId: id };
    if (agent || command) Object.assign(out, await startAgent(ctx, id, { agent, args, command, prompt }));
    return json(out);
  }));

  tool('add_tab', {
    write: true,
    title: 'Open another tab in a session',
    description: 'A new tab (terminal) in an existing session, in the same folder, optionally starting an agent.',
    inputSchema: z.object({
      session: z.string().describe('Session name or id'),
      name: z.string().max(60).optional(),
      agent: AGENT.optional(),
      args: z.string().max(500).optional(),
      command: z.string().max(1000).optional(),
      prompt: z.string().max(100_000).optional(),
    }),
  }, async ({ session, name, agent, args, command, prompt }) => ctx.aw.use(async () => {
    const s = findSession(ctx.aw.state, session);
    const id = await ctx.aw.create({ name, group: s.id });
    await ctx.aw.change({ t: 'resize', id, cols: 140, rows: 40 });
    const out = { session: s.name, tabId: id };
    if (agent || command) Object.assign(out, await startAgent(ctx, id, { agent, args, command, prompt }));
    return json(out);
  }));

  tool('start_agent', {
    write: true,
    title: 'Start an agent in a shell tab',
    description: 'Starts claude, codex, opencode or agy (Google Antigravity) in a tab that is at a shell prompt, and waits until it is ready. Use args to continue an earlier conversation (claude: "--continue" or "--resume <id>"; codex: "resume --last"; opencode: "--continue"; agy: "--continue" or "--conversation <id>").',
    inputSchema: z.object({ target: TARGET, agent: AGENT, args: z.string().max(500).optional(), prompt: z.string().max(100_000).optional() }),
  }, async ({ target, agent, args, prompt }) => onTab(ctx, target, async (found) => {
    const info = ctx.procs.inspect(found.tab.id, { maxAge: 0 });
    if (info.agent) throw new AwError(`${info.agent.kind} is already running there.`);
    if (info.foreground) throw new AwError(`"${info.foreground.name}" is running there, not a shell prompt.`);
    return json({ tab: label(found), tabId: found.tab.id, ...await startAgent(ctx, found.tab.id, { agent, args, prompt }) });
  }));

  tool('rename', {
    write: true,
    title: 'Rename a session, tab or folder',
    description: 'Renames a session, one of its tabs, or a sidebar folder.',
    inputSchema: z.object({ kind: z.enum(['session', 'tab', 'folder']), target: TARGET, name: z.string().min(1).max(60) }),
  }, async ({ kind, target, name }) => ctx.aw.use(async () => {
    const state = ctx.aw.state;
    if (kind === 'session') await ctx.aw.change({ t: 'renameGroup', id: findSession(state, target).id, name });
    else if (kind === 'folder') await ctx.aw.change({ t: 'renameFolder', id: pick(state.folders, target, 'folder').id, name });
    else await ctx.aw.change({ t: 'rename', id: findTab(ctx, state, target).tab.id, name });
    return `Renamed to "${name}".`;
  }));

  tool('close', {
    write: true,
    destructive: true,
    title: 'Close a tab or a whole session',
    description: 'Ends the terminal(s): whatever runs there is killed, including an agent at work, and its terminal history is deleted. The agent\'s own conversation files remain, so it can be resumed later. Ask the user before closing anything you did not open.',
    inputSchema: z.object({ what: z.enum(['tab', 'session']), target: TARGET, confirm: z.literal(true).describe('Must be true') }),
  }, async ({ what, target }) => ctx.aw.use(async () => {
    const state = ctx.aw.state;
    if (what === 'session') {
      const s = findSession(state, target);
      await ctx.aw.change({ t: 'closeGroup', id: s.id });
      return `Closed the session "${s.name}" (${s.tabs.length} tab(s)).`;
    }
    const found = findTab(ctx, state, target);
    await ctx.aw.change({ t: 'close', id: found.tab.id });
    return `Closed the tab "${label(found)}".`;
  }));

  tool('organize', {
    write: true,
    title: 'Arrange the sidebar',
    description: 'move_to_folder: put sessions in a folder (new folders are created; folder null takes them out). color: colour sessions and/or folders. reorder: put sessions in the given order. add_separator: a dividing line after a session. remove_separator: by its id (see list_separators). list_separators.',
    inputSchema: z.object({
      action: z.enum(['move_to_folder', 'color', 'reorder', 'add_separator', 'remove_separator', 'list_separators']),
      sessions: z.array(z.string()).max(200).optional().describe('Session names or ids'),
      folders: z.array(z.string()).max(50).optional().describe('Folder names or ids (for color)'),
      folder: z.string().nullable().optional(),
      color: z.enum(COLORS).optional(),
      after: z.string().optional().describe('Session the separator goes after'),
      separator: z.string().optional(),
    }),
  }, async (a) => ctx.aw.use(async () => {
    const state = ctx.aw.state;
    const ids = (a.sessions || []).map((s) => findSession(state, s).id);
    const need = (cond, what) => { if (!cond) throw new AwError(`"${a.action}" needs ${what}.`); };
    if (a.action === 'list_separators') {
      const names = new Map(state.groups.map((g) => [g.id, g.name]));
      return json(state.separators.map((sep) => {
        const i = state.layout.indexOf(sep.id);
        return { id: sep.id, after: names.get(state.layout[i - 1]) || null, before: names.get(state.layout[i + 1]) || null };
      }));
    }
    if (a.action === 'move_to_folder') {
      need(ids.length && a.folder !== undefined, '`sessions` and `folder`');
      let folder = null;
      let name;
      if (a.folder !== null) {
        const f = state.folders.find((x) => x.name.toLowerCase() === a.folder.toLowerCase() || x.id === a.folder);
        folder = f ? f.id : newId();
        name = f ? undefined : a.folder;
      }
      await ctx.aw.change({ t: 'setFolder', ids, folder, name });
    } else if (a.action === 'color') {
      need(a.color && (ids.length || a.folders?.length), '`color` and `sessions` or `folders`');
      await ctx.aw.change({ t: 'setColor', ids, folders: (a.folders || []).map((f) => pick(state.folders, f, 'folder').id), color: a.color === 'none' ? null : a.color });
    } else if (a.action === 'reorder') {
      need(ids.length > 1, 'two or more `sessions`, in their new order');
      await ctx.aw.change({ t: 'reorderGroups', ids });
    } else if (a.action === 'add_separator') {
      need(a.after, '`after`');
      const after = findSession(state, a.after).id;
      const id = newId();
      const order = [...state.layout];
      order.splice(order.indexOf(after) + 1, 0, id);
      await ctx.aw.change({ t: 'addSeparator', id, order });
      return `Added separator ${id}.`;
    } else {
      need(a.separator, '`separator`');
      await ctx.aw.change({ t: 'removeSeparator', id: a.separator });
    }
    return 'Done.';
  }));
}

module.exports = { register, startAgent, shellReady };
