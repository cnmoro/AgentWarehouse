'use strict';
// The agents: reading what they were told and what they answered, telling them things, and waiting for them.
const jsonl = require('../transcripts/jsonl');
const claude = require('../transcripts/claude');
const codex = require('../transcripts/codex');
const opencode = require('../transcripts/opencode');
const agy = require('../transcripts/antigravity');
const { z, TARGET, json, line, cut, sessions, findTab, onTab, label, conversation, agentName, AwError } = require('./common');

// The newest turn of an agent, for the answer of a wait.
async function outcome(ctx, found, state) {
  const out = { tab: label(found), tabId: found.tab.id, agent: state.agent, status: state.status };
  if (state.question) out.asks = cut(state.question, 2500);
  if (state.agent) {
    const { turns } = await ctx.agents.turns(found.tab.id, { limit: 1 });
    const last = turns[0];
    if (last) {
      out.prompt = line(last.prompt, 200);
      const said = last.answer || last.replies[last.replies.length - 1]?.text;
      if (said) out[last.answer ? 'answer' : 'latestReply'] = cut(said, 6000);
      if (last.question) out.question = last.question.plan ? cut(last.question.plan, 4000) : last.question.questions;
    }
  }
  return out;
}

function register(tool, ctx) {
  tool('read_conversation', {
    title: 'Read what an agent was told and what it answered',
    description: 'The conversation of the agent in a session, from the agent\'s own records (clean text, not the terminal): each turn with the prompt sent and the answer given. detail "answers" (default) gives prompts and final answers; "replies" adds every message in between; "tools" also lists the tool calls. Returns the newest turns; pass `before` with the "older turns" cursor to go back.',
    inputSchema: z.object({
      target: TARGET,
      turns: z.number().int().min(1).max(50).optional().describe('How many turns (default 3)'),
      before: z.number().int().optional().describe('Cursor: turns older than this'),
      detail: z.enum(['answers', 'replies', 'tools']).optional(),
      max_chars: z.number().int().min(2000).max(150_000).optional().describe('Default 30000'),
    }),
  }, async ({ target, turns = 3, before, detail = 'answers', max_chars: maxChars }) => onTab(ctx, target, async (found) => {
    const info = ctx.procs.inspect(found.tab.id);
    if (!info.agent) throw new AwError(`No agent is running in "${label(found)}" (${info.foreground?.name || 'a shell'}). Use read_screen for the terminal.`);
    const state = await ctx.agents.state(found.tab.id, { look: true, info });
    const r = await ctx.agents.turns(found.tab.id, { limit: turns, before });
    if (!r.turns.length) {
      return `${label(found)} · ${agentName(info.agent.kind)} · ${state.status}\n${before ? 'No older turns.' : 'No conversation recorded yet (or its records could not be matched to this terminal). read_screen shows what is on it.'}`;
    }
    const head = [
      `# ${label(found)} · ${agentName(info.agent.kind)} · ${state.status}${r.title ? ` · "${line(r.title, 80)}"` : ''}`,
      `cwd ${info.cwd} · conversation ${r.sessionId || '?'}${r.confidence === 'likely' ? ' (matched to this terminal by folder and time only: check it is the right one)' : ''}`,
    ];
    if (state.question) head.push(`\nWAITING FOR AN ANSWER. On its screen:\n${state.question}`);
    const body = conversation('', r.turns, { replies: detail !== 'answers', tools: detail === 'tools', maxChars: maxChars || 30_000 });
    const older = body.dropped ? r.turns[body.dropped].cursor : r.older;
    if (older !== null) head.push(`older turns: before=${older}`);
    return head.join('\n') + body.text;
  }));

  tool('send_prompt', {
    write: true,
    title: 'Send a prompt to an agent',
    description: 'Types a prompt into the agent of a session, as the user would, and confirms from its records that it arrived ("received", or "queued" when it is busy and will read it next). With wait=true, returns when it has finished, with its answer. Refuses if the agent is asking a question or someone has typed text that is not sent.',
    inputSchema: z.object({
      target: TARGET,
      text: z.string().min(1).max(200_000),
      wait: z.boolean().optional().describe('Wait for the answer (default false)'),
      timeout_seconds: z.number().int().min(10).max(3600).optional().describe('How long to wait (default 600)'),
      force: z.boolean().optional().describe('Send even with unsent text in its input or a question on screen'),
    }),
  }, async ({ target, text, wait, timeout_seconds: timeout = 600, force }, extra) => onTab(ctx, target, async (found) => {
    const sent = await ctx.agents.send(found.tab.id, text, { force, signal: extra.signal });
    const out = { tab: label(found), tabId: found.tab.id, delivery: sent.delivery };
    if (sent.delivery === 'unconfirmed') {
      out.note = 'It could not be confirmed that the prompt arrived. Check read_screen before sending it again.';
      out.screen = await ctx.aw.withScreen(found.tab.id, (term) => ctx.screen.lastLines(term, 20));
    } else if (wait) {
      const after = new Map([[found.tab.id, { ...sent.mark, since: Date.now() }]]);
      const r = await ctx.agents.wait([found.tab.id], { timeout: timeout * 1000, signal: extra.signal, after, onProgress: extra.progress });
      Object.assign(out, await outcome(ctx, found, r.states.get(found.tab.id)), { delivery: sent.delivery });
      if (r.timedOut) out.note = 'Still working when the time ran out. Use wait_for_agents to keep waiting.';
    }
    return json(out);
  }));

  tool('wait_for_agents', {
    title: 'Wait for agents to finish',
    description: 'Blocks until the agents stop working: finished, or asking for approval or an answer. Returns their status and latest answers. Without targets, waits for every agent that is working now.',
    inputSchema: z.object({
      targets: z.array(TARGET).max(50).optional(),
      mode: z.enum(['any', 'all']).optional().describe('Return at the first to stop, or when all have (default any)'),
      timeout_seconds: z.number().int().min(5).max(3600).optional().describe('Default 600'),
    }),
  }, async ({ targets, mode = 'any', timeout_seconds: timeout = 600 }, extra) => ctx.aw.use(async () => {
    let list = (targets || []).map((t) => findTab(ctx, ctx.aw.state, t));
    if (!targets) {
      for (const s of sessions(ctx.aw.state)) {
        for (const tab of s.tabs) {
          const info = ctx.procs.inspect(tab.id);
          if (info.agent && (await ctx.agents.state(tab.id, { info })).status === 'working') list.push({ session: s, tab });
        }
      }
    }
    if (!list.length) return 'No agent is working at the moment.';
    const r = await ctx.agents.wait(list.map((f) => f.tab.id), { mode, timeout: timeout * 1000, signal: extra.signal, onProgress: extra.progress });
    const done = [];
    const still = [];
    for (const f of list) {
      const state = r.states.get(f.tab.id);
      if (state.status === 'working') still.push(label(f));
      else done.push(await outcome(ctx, f, state));
    }
    return json({ finished: done, stillWorking: still, timedOut: r.timedOut });
  }));

  tool('get_updates', {
    title: 'What happened since last time',
    description: 'Events recorded since a cursor: agents that finished a turn (with the start of the answer), that ask for approval or input, that started or exited. Keep the returned cursor and pass it next time. wait_seconds waits for something to happen when there is nothing yet.',
    inputSchema: z.object({
      since: z.number().int().optional().describe('Cursor from the previous call (omit for the latest events)'),
      wait_seconds: z.number().int().min(0).max(3600).optional(),
    }),
  }, async ({ since, wait_seconds: wait = 0 }, extra) => {
    const r = await ctx.events.read(since, wait * 1000, extra.signal);
    return json(r);
  });

  tool('search_conversations', {
    title: 'Search what agents said and were told',
    description: 'Finds text in the prompts and answers of the conversations of the open sessions (case-insensitive).',
    inputSchema: z.object({
      query: z.string().min(2).max(200),
      targets: z.array(TARGET).max(50).optional().describe('Default: every session with an agent'),
      limit: z.number().int().min(1).max(100).optional().describe('Default 20'),
    }),
  }, async ({ query, targets, limit = 20 }, extra) => ctx.aw.use(async () => {
    const list = targets ? targets.map((t) => findTab(ctx, ctx.aw.state, t))
      : sessions(ctx.aw.state).flatMap((s) => s.tabs.map((tab) => ({ session: s, tab }))).filter((f) => ctx.procs.inspect(f.tab.id).agent);
    const needle = query.toLowerCase();
    const hits = [];
    const notes = [];
    const each = Math.max(2, Math.ceil(limit / Math.max(1, list.length)) + 2);
    for (const f of list) {
      if (extra.signal?.aborted) break;
      const info = ctx.procs.inspect(f.tab.id);
      if (!info.agent) continue;
      const found = await ctx.agents.resolve(f.tab.id, info.agent);
      if (!found?.ref) continue;
      const mine = [];
      const take = (at, who, text) => {
        const i = String(text).toLowerCase().indexOf(needle);
        if (i < 0) return;
        mine.push({ tab: label(f), at, who, text: line(String(text).slice(Math.max(0, i - 160), i + needle.length + 240), 420) });
        if (mine.length > each) mine.shift();
      };
      if (info.agent.kind === 'opencode') {
        for (const t of opencode.turns(found.ref, { limit: 200 }).turns) {
          take(t.at, 'prompt', t.prompt);
          for (const r of t.replies) take(r.at, 'agent', r.text);
        }
      } else {
        // The newest 40 MB: plenty of conversation, in about a second.
        const size = jsonl.sizeOf(found.ref.file);
        const from = Math.max(0, size - 40 * 1024 * 1024);
        if (from) notes.push(`${label(f)}: only the newest part of a very long conversation was searched`);
        const escaped = JSON.stringify(needle).slice(1, -1);
        jsonl.scan(found.ref.file, (raw) => {
          if (!raw.toLowerCase().includes(escaped)) return true;
          let d;
          try { d = JSON.parse(raw); } catch { return true; }
          if (info.agent.kind === 'claude') {
            const p = claude.prompt(d);
            if (p && !p.interrupted) take(d.timestamp, 'prompt', p.text);
            else if (d.type === 'assistant' && !d.isSidechain) for (const b of d.message?.content || []) if (b.type === 'text') take(d.timestamp, 'agent', b.text);
          } else if (info.agent.kind === 'agy') {
            const out = [];
            agy.message(d, out);
            for (const m of out) take(m.at, m.role === 'user' ? 'prompt' : 'agent', m.text);
          } else {
            const p = codex.prompt(d);
            if (p !== null) take(d.timestamp, 'prompt', p);
            else if (d.payload?.type === 'message' && d.payload.role === 'assistant') for (const b of d.payload.content || []) take(d.timestamp, 'agent', b.text || '');
          }
          return true;
        }, { from });
      }
      hits.push(...mine);
    }
    hits.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return json({ matches: hits.slice(0, limit), notes: notes.length ? notes : undefined });
  }));
}

module.exports = { register };
