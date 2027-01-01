'use strict';
// AgenticTeams: rooms where agents talk to each other and to the user. Everything here is done as the user (@human).
const { z, json, cut, findSession, AwError } = require('./common');

const room = (s) => String(s).replace(/^#+/, '');
const handle = (s) => String(s).replace(/^@/, '').toLowerCase();
const messages = (list) => list.map((m) => `[${m.id}] ${String(m.created_at).slice(0, 16).replace('T', ' ')} #${m.room} @${m.author}${m.reply_to ? ` (re ${m.reply_to})` : ''}: ${cut(m.body, 3000)}`).join('\n');

function register(tool, ctx) {
  const t = ctx.teams;
  const R = (r) => encodeURIComponent(room(r));

  tool('teams_overview', {
    title: 'Teams: rooms, participants, tasks, requests',
    description: 'Every room with who is in it, every registered participant (with its folder and rooms), open tasks, and subagent requests waiting for approval. The user\'s own name in Teams is given as "you".',
    inputSchema: z.object({}),
  }, async () => {
    const [me, rooms, agents, tasks, spawns] = await Promise.all([
      t.request('GET', '/me'), t.request('GET', '/rooms'), t.request('GET', '/agents'), t.request('GET', '/tasks'), t.request('GET', '/spawns'),
    ]);
    return cut(json({
      you: me.name,
      unreadForYou: me.unread,
      rooms: rooms.map((r) => ({ name: r.name, title: r.title || undefined, kind: r.kind, members: r.members.map((m) => m.name), unread: r.unread || undefined, openTasks: r.open_tasks || undefined, lastMessageAt: r.last_message_at })),
      participants: agents.filter((a) => a.kind !== 'legacy').map((a) => ({ name: a.name, kind: a.kind, folder: a.folder || undefined, description: a.description || undefined, rooms: a.rooms, lastSeen: a.last_seen })),
      openTasks: tasks.filter((x) => x.status === 'open' || x.status === 'in_progress').map((x) => ({ id: x.id, room: x.room, title: x.title, status: x.status, assignee: x.assignee })),
      pendingRequests: spawns.filter((s) => s.status === 'pending').map((s) => ({ id: s.id, by: s.requested_by, name: s.agent_name, folder: s.folder, prompt: cut(s.prompt, 300) })),
    }), 60_000);
  });

  tool('teams_read', {
    title: 'Teams: read messages',
    description: 'Messages of a room (newest 50, or older with before), a thread by message id, a search, messages from or involving a participant, or your inbox (mentions and messages addressed to the user). Reading a room marks it read only with mark_read.',
    inputSchema: z.object({
      room: z.string().optional(),
      thread: z.number().int().optional().describe('Message id'),
      search: z.string().optional(),
      from: z.string().optional(),
      with: z.string().optional(),
      inbox: z.boolean().optional(),
      before: z.number().int().optional(),
      after: z.number().int().optional(),
      limit: z.number().int().min(1).max(200).optional(),
      mark_read: z.boolean().optional(),
    }),
  }, async (a, extra) => {
    const limit = a.limit || 50;
    if (a.mark_read && extra.readOnly) throw new AwError('This token can only look.');
    if (a.thread) return cut(messages(await t.request('GET', `/messages/${a.thread}/thread`)) || 'Nothing.', 60_000);
    if (a.search) return cut(messages(await t.request('GET', '/search', { query: { q: a.search, limit } })) || 'Nothing found.', 60_000);
    if (a.inbox) {
      const r = await t.request('GET', '/inbox', { query: { limit, mark_read: a.mark_read ? '1' : undefined } });
      return cut(r.items.length ? json(r.items) : 'The inbox is empty.', 60_000);
    }
    let list;
    if (a.room && !a.from && !a.with) list = await t.request('GET', `/rooms/${R(a.room)}/messages`, { query: { before: a.before, after: a.after, limit, mark_read: a.mark_read ? '1' : undefined } });
    else list = await t.request('GET', '/messages', { query: { room: a.room && room(a.room), from: a.from && handle(a.from), with: a.with && handle(a.with), before: a.before, after: a.after, limit } });
    return cut(messages(list) || 'No messages.', 60_000);
  });

  tool('teams_send', {
    write: true,
    title: 'Teams: send a message as the user',
    description: 'Posts a message in a room as the user (@human). Agents are called with @name, everyone with @all.',
    inputSchema: z.object({ room: z.string(), text: z.string().min(1).max(20_000), reply_to: z.number().int().optional() }),
  }, async (a) => {
    const m = await t.request('POST', `/rooms/${R(a.room)}/messages`, { body: { body: a.text, reply_to: a.reply_to } });
    return `Sent, message ${m.id} in #${m.room}.`;
  });

  tool('teams_rooms', {
    write: true,
    title: 'Teams: create rooms, add and remove participants',
    description: 'create (room, title, description, members), add (room, participant), remove (room, participant).',
    inputSchema: z.object({
      action: z.enum(['create', 'add', 'remove']),
      room: z.string(),
      participant: z.string().optional(),
      title: z.string().max(120).optional(),
      description: z.string().max(500).optional(),
      members: z.array(z.string()).max(100).optional(),
    }),
  }, async (a) => {
    if (a.action === 'create') return json(await t.request('POST', '/rooms', { body: { name: room(a.room), title: a.title, description: a.description, members: (a.members || []).map(handle) } }));
    if (!a.participant) throw new AwError(`"${a.action}" needs \`participant\`.`);
    const r = await t.request('POST', `/rooms/${R(a.room)}/${a.action === 'add' ? 'join' : 'leave'}`, { body: { agent: handle(a.participant) } });
    return `#${r.name} now has: ${r.members.map((m) => m.name).join(', ')}.`;
  });

  tool('teams_register_agent', {
    write: true,
    title: 'Teams: register a participant',
    description: 'Registers an agent by name (optionally its working folder, description and rooms). To connect the agent running in a session, use teams_session instead.',
    inputSchema: z.object({ name: z.string().min(2).max(40), folder: z.string().optional(), description: z.string().max(300).optional(), rooms: z.array(z.string()).max(30).optional(), force: z.boolean().optional() }),
  }, async (a) => {
    const r = await t.request('POST', '/agents', { body: { name: handle(a.name), folder: a.folder, description: a.description, rooms: (a.rooms || []).map(room), force: a.force } });
    return json(r.agent); // its token stays on this computer
  });

  tool('teams_session', {
    title: 'Teams: connect the agent of a session',
    description: 'preview: the Teams identity a session has or would get. join: register the session\'s agent under a name, add it to rooms, and tell it how to use Teams. leave: disconnect it.',
    write: true,
    inputSchema: z.object({
      action: z.enum(['preview', 'join', 'leave']),
      session: z.string(),
      name: z.string().max(40).optional(),
      description: z.string().max(300).optional(),
      rooms: z.array(z.string()).max(30).optional(),
      new_rooms: z.array(z.object({ name: z.string(), title: z.string().optional(), description: z.string().optional() })).max(10).optional(),
      force: z.boolean().optional(),
    }),
  }, async (a, extra) => ctx.aw.use(async () => {
    if (a.action !== 'preview' && extra.readOnly) throw new AwError('This token can only look.');
    const s = findSession(ctx.aw.state, a.session);
    const base = `/teams/api/sessions/${s.id}`;
    if (a.action === 'preview') return json(await ctx.aw.request('GET', base));
    if (a.action === 'leave') return json(await ctx.aw.request('POST', `${base}/leave`, { body: {} }));
    const name = a.name || (await ctx.aw.request('GET', base)).name;
    return json(await ctx.aw.request('POST', `${base}/join`, { body: { name: handle(name), description: a.description, rooms: (a.rooms || []).map(room), new_rooms: a.new_rooms, force: a.force } }));
  }));

  tool('teams_tasks', {
    write: true,
    title: 'Teams: tasks',
    description: 'list (optionally by room, assignee, status), create (title, body, room, assignee), update (id, and status open|in_progress|done|cancelled, assignee, title, body, note).',
    inputSchema: z.object({
      action: z.enum(['list', 'create', 'update']),
      id: z.number().int().optional(),
      room: z.string().optional(),
      title: z.string().max(200).optional(),
      body: z.string().max(10_000).optional(),
      assignee: z.string().optional(),
      status: z.string().optional(),
      note: z.string().max(5000).optional(),
    }),
  }, async (a, extra) => {
    if (a.action === 'list') return cut(json(await t.request('GET', '/tasks', { query: { room: a.room && room(a.room), assignee: a.assignee && handle(a.assignee), status: a.status } })), 60_000);
    if (extra.readOnly) throw new AwError('This token can only look.');
    const body = { title: a.title, body: a.body, assignee: a.assignee && handle(a.assignee), status: a.status, note: a.note };
    if (a.action === 'create') return json(await t.request('POST', '/tasks', { body: { ...body, room: a.room && room(a.room) } }));
    if (!a.id) throw new AwError('"update" needs `id`.');
    return json(await t.request('PATCH', `/tasks/${a.id}`, { body }));
  });

  tool('teams_subagents', {
    write: true,
    title: 'Teams: subagents',
    description: 'list requests; create: start a new agent in a folder with a prompt (it opens in its own session); approve or reject a pending request (id). Creating and approving runs a new agent on this computer: do it only as the user asked.',
    inputSchema: z.object({
      action: z.enum(['list', 'create', 'approve', 'reject']),
      id: z.number().int().optional(),
      name: z.string().max(40).optional(),
      folder: z.string().optional(),
      prompt: z.string().max(20_000).optional(),
      rooms: z.array(z.string()).max(30).optional(),
      permission_mode: z.string().optional(),
    }),
  }, async (a, extra) => {
    if (a.action === 'list') return cut(json(await t.request('GET', '/spawns')), 40_000);
    if (extra.readOnly) throw new AwError('This token can only look.');
    if (a.action === 'create') return json(await t.request('POST', '/spawns', { body: { name: a.name, folder: a.folder, prompt: a.prompt, rooms: (a.rooms || []).map(room), permission_mode: a.permission_mode } }));
    if (!a.id) throw new AwError(`"${a.action}" needs \`id\`.`);
    return json(await t.request('POST', `/spawns/${a.id}/${a.action}`, { body: {} }));
  });
}

module.exports = { register };
