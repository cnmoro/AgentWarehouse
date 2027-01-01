'use strict';
// What the tools share: naming a terminal, and writing answers an agent can read without drowning in them.
const { z } = require('zod');
const { AwError } = require('../aw');
const { NAMES } = require('../agents');

const TARGET = z.string().min(1).max(200).describe('A session name or id, a tab id, or "Session name/Tab name"');

const json = (value) => JSON.stringify(value, null, 1);

const cut = (s, max) => {
  const t = String(s ?? '');
  return t.length > max ? `${t.slice(0, max)}\n[… ${t.length - max} more characters]` : t;
};
const line = (s, max) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

const ago = (ms) => {
  if (!ms) return null;
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

// The sessions as the sidebar shows them.
function sessions(state) {
  const folders = new Map(state.folders.map((f) => [f.id, f]));
  const byGroup = new Map();
  for (const t of state.tabs) {
    if (!byGroup.has(t.group)) byGroup.set(t.group, []);
    byGroup.get(t.group).push(t);
  }
  const order = new Map(state.layout.map((id, i) => [id, i]));
  return [...state.groups].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    .map((g) => ({ ...g, folderName: g.folder ? folders.get(g.folder)?.name || null : null, tabs: byGroup.get(g.id) || [] }));
}

// One of the items by id, by exact name, or by a part of a name that only one has.
function pick(items, wanted, what) {
  const w = String(wanted).trim().toLowerCase();
  const byId = items.find((x) => x.id === wanted);
  if (byId) return byId;
  const exact = items.filter((x) => x.name.toLowerCase() === w);
  const found = exact.length ? exact : items.filter((x) => x.name.toLowerCase().includes(w));
  if (found.length === 1) return found[0];
  if (!found.length) throw new AwError(`No ${what} called "${wanted}". There is: ${items.map((x) => x.name).slice(0, 80).join(', ') || 'none'}.`);
  throw new AwError(`"${wanted}" matches several ${what}s: ${found.map((x) => `${x.name} (id ${x.id})`).join(', ')}. Use an id.`);
}

const findSession = (state, wanted) => pick(sessions(state), wanted, 'session');

// The tab a target means. In a session with several, the one running an agent, when only one does.
function findTab(ctx, state, target) {
  const all = sessions(state);
  const direct = state.tabs.find((t) => t.id === target);
  if (direct) return { session: all.find((s) => s.id === direct.group), tab: direct };
  let session = null;
  let tabName = null;
  const whole = all.filter((s) => s.id === target || s.name.toLowerCase() === target.trim().toLowerCase());
  if (whole.length === 1) [session] = whole;
  else {
    const slash = target.lastIndexOf('/');
    if (slash > 0) {
      session = pick(all, target.slice(0, slash), 'session');
      tabName = target.slice(slash + 1);
    } else session = pick(all, target, 'session');
  }
  if (tabName !== null) return { session, tab: pick(session.tabs, tabName, 'tab') };
  if (session.tabs.length === 1) return { session, tab: session.tabs[0] };
  const withAgent = session.tabs.filter((t) => ctx.procs.inspect(t.id).agent);
  if (withAgent.length === 1) return { session, tab: withAgent[0] };
  const names = session.tabs.map((t) => `"${session.name}/${t.name}" (id ${t.id}${ctx.procs.inspect(t.id).agent ? `, ${ctx.procs.inspect(t.id).agent.kind}` : ''})`);
  throw new AwError(`Session "${session.name}" has ${session.tabs.length} tabs; say which: ${names.join(', ')}.`);
}

// Connects, finds the tab, and hands both to `fn`.
const onTab = (ctx, target, fn) => ctx.aw.use(() => fn(findTab(ctx, ctx.aw.state, target)));

const label = ({ session, tab }) => (session.tabs.length > 1 ? `${session.name}/${tab.name}` : session.name);

// A conversation as text, newest turns kept when it does not all fit.
function conversation(head, turns, { replies = false, tools = false, maxChars = 30_000 } = {}) {
  const blocks = turns.map((t) => {
    const out = [`## ${t.at ? t.at.replace('T', ' ').slice(0, 16) : 'turn'} · from ${t.by} · ${t.state === 'open' ? 'not finished' : t.state} · cursor ${t.cursor}`];
    out.push('### Prompt', cut(t.prompt, 4000));
    for (const f of t.followups) out.push(`### Sent while it worked`, cut(f.text, 2000));
    if (tools && t.tools.length) out.push('### Tools', t.tools.slice(-60).map((x) => `- ${x.name}${x.error ? ' (failed)' : x.done ? '' : ' (running)'}: ${line(x.summary, 160)}`).join('\n'));
    else if (t.tools.length) {
      const n = {};
      for (const x of t.tools) n[x.name] = (n[x.name] || 0) + 1;
      out.push(`Tools used: ${Object.entries(n).map(([k, v]) => `${k}×${v}`).join(', ')}`);
    }
    if (replies && t.replies.length) out.push('### Replies, in order', t.replies.map((r) => cut(r.text, 8000)).join('\n\n'));
    else if (t.answer) out.push('### Answer', cut(t.answer, 12_000));
    else if (t.replies.length) out.push('### Latest reply (still working)', cut(t.replies[t.replies.length - 1].text, 6000));
    if (t.question) out.push('### Waiting for an answer to', t.question.plan ? cut(t.question.plan, 8000) : json(t.question.questions));
    return out.join('\n');
  });
  let from = blocks.length;
  for (let used = 0; from > 0; from--) {
    used += blocks[from - 1].length;
    if (used > maxChars && from < blocks.length) break;
  }
  const shown = blocks.slice(from);
  if (shown.length === 1) shown[0] = cut(shown[0], maxChars);
  return { text: [head, ...shown].join('\n\n'), dropped: from };
}

const agentName = (kind) => NAMES[kind] || kind;

module.exports = { z, TARGET, json, cut, line, ago, sessions, pick, findSession, findTab, onTab, label, conversation, agentName, AwError };
