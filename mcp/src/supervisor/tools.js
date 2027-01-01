'use strict';
// Tools only the supervisor has: its memory and its follow-ups.
const { z } = require('zod');

function register(tool, ctx) {
  const memory = () => ctx.engine.memory;

  tool('memory_search', {
    title: 'Search everything ever said in your conversation with the user',
    description: 'Finds messages of the user and your own answers, from any time, also from before your context was restarted. mode "hybrid" (default) ranks by words and meaning; "text" by words only; "regex" for exact identifiers. Returns message ids: read around one with memory_context.',
    inputSchema: z.object({
      query: z.string().min(1).max(300),
      mode: z.enum(['hybrid', 'text', 'regex']).optional(),
      from: z.enum(['user', 'supervisor']).optional().describe('Only what the user said, or only your answers'),
      since: z.string().max(30).optional().describe('ISO date, e.g. 2027-01-31'),
      until: z.string().max(30).optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
  }, async (a) => memory().search(a));

  tool('memory_context', {
    title: 'Read around a message',
    description: 'A message of your conversation with the messages before and after it.',
    inputSchema: z.object({ id: z.number().int(), before: z.number().int().min(0).max(20).optional(), after: z.number().int().min(0).max(20).optional() }),
  }, async ({ id, before, after }) => memory().context(id, before, after));

  tool('memory_save', {
    title: 'Keep something in memory',
    description: 'A fact, preference, standing rule, decision or promise, in one or two sentences. Never secrets.',
    inputSchema: z.object({ text: z.string().min(3).max(1000) }),
  }, async ({ text }) => `Noted: ${memory().note(text)}`);

  tool('memory_read', {
    title: 'Read your long-term memory',
    description: 'knowledge (consolidated), notes (not yet consolidated), digests (list), or one digest by name.',
    inputSchema: z.object({ what: z.enum(['knowledge', 'notes', 'digests', 'digest']), name: z.string().max(60).optional() }),
  }, async ({ what, name }) => {
    if (what === 'knowledge') return memory().knowledge() || 'Nothing consolidated yet.';
    if (what === 'notes') return memory().notes() || 'No notes.';
    if (what === 'digests') return memory().digestNames().join('\n') || 'No digests yet.';
    return memory().digest(name || '') || 'No such digest.';
  });

  tool('memory_forget', {
    title: 'Remove from memory',
    description: 'Removes the entries of the knowledge and notes that contain this text.',
    inputSchema: z.object({ contains: z.string().min(6).max(200) }),
  }, async ({ contains }) => `Removed ${memory().forget(contains)} entr(ies).`);

  tool('schedule_followup', {
    title: 'Wake up later',
    description: 'You are woken after this many minutes with your note, to check on something or remind the user.',
    inputSchema: z.object({ in_minutes: z.number().min(1).max(43_200), note: z.string().min(3).max(500) }),
  }, async ({ in_minutes: minutes, note }) => {
    const f = ctx.engine.followup(minutes, note);
    return `Follow-up ${f.id} at ${new Date(f.at).toString().slice(0, 21)}.`;
  });

  tool('list_followups', {
    title: 'Scheduled follow-ups',
    description: 'What you scheduled to check later.',
    inputSchema: z.object({}),
  }, async () => JSON.stringify(ctx.engine.state.followups));

  tool('cancel_followup', {
    title: 'Cancel a follow-up',
    description: 'Removes a scheduled follow-up.',
    inputSchema: z.object({ id: z.string() }),
  }, async ({ id }) => (ctx.engine.cancelFollowup(id) ? 'Cancelled.' : 'There is no such follow-up.'));
}

module.exports = { register };
