'use strict';
// The supervisor: one conversation with the user, carried by turns of Claude Code, Codex, OpenCode or Antigravity. It queues what the
// user writes, wakes on what happens to the agents, starts its program's conversation afresh when it grows large (the
// memory carries over), and has the memory consolidated in the background.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const drivers = require('./drivers');
const harnesses = require('./harnesses');
const { Memory, redact } = require('./memory');
const { SYSTEM, CONSOLIDATE } = require('./prompt');
const { writeFileAtomic } = require('../../../lib/atomic');

const CONTEXT_LIMIT = 120_000; // tokens: past this the program's conversation is started again
const TURN_LIMIT = 80;
const CONSOLIDATE_EVERY = 30; // messages
const CONSOLIDATE_AFTER_MS = 4 * 3600_000;
const EVENT_SETTLE_MS = 15_000; // wait for more of the same before waking
const EVENT_GAP_MS = 60_000;
const IMAGES = { 'image/png': 1, 'image/jpeg': 1, 'image/gif': 1, 'image/webp': 1 };

const DEFAULTS = { enabled: false, harness: 'claude', model: '', notifyAsks: true, notifyDelegated: true, notifyAll: false, actOnEvents: false };

const short = (s, n = 60) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const ACTIVITY = {
  overview: () => 'looking at the sessions',
  get_updates: () => 'checking what happened',
  read_conversation: (a) => `reading ${a.target || 'a conversation'}`,
  search_conversations: () => 'searching the conversations',
  send_prompt: (a) => `writing to ${a.target || 'an agent'}`,
  wait_for_agents: () => 'waiting for the agents',
  read_screen: (a) => `looking at ${a.target || 'a terminal'}`,
  send_keys: (a) => `pressing keys in ${a.target || 'a terminal'}`,
  run_command: () => 'running a command',
  create_session: (a) => `opening ${a.name || 'a session'}`,
  start_agent: (a) => `starting an agent in ${a.target || 'a terminal'}`,
  memory_search: () => 'remembering',
  memory_context: () => 'remembering',
  memory_save: () => 'taking a note',
  system_status: () => 'checking the machine',
};
const activity = (tool, args) => (ACTIVITY[tool] ? ACTIVITY[tool](args || {}) : `using ${String(tool).replace(/_/g, ' ')}`);

class Engine {
  constructor({ dataDir, workspace, mcpUrl, token, port }) {
    this.dataDir = dataDir;
    this.dir = path.join(dataDir, 'supervisor');
    this.uploads = path.join(this.dir, 'uploads');
    this.workspace = workspace || path.join(os.homedir(), '.local', 'share', 'agent-warehouse', `supervisor-${port}`);
    fs.mkdirSync(this.uploads, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(this.workspace, 'consolidate'), { recursive: true, mode: 0o700 });
    this.mcp = { url: mcpUrl, token };
    this.stateFile = path.join(this.dir, 'state.json');
    this.chatFile = path.join(this.dir, 'chat.jsonl');
    this.state = { settings: { ...DEFAULTS }, session: null, answeredSeq: 0, consolidatedSeq: 0, lastConsolidation: Date.now(), readSeq: 0, followups: [], delegated: {} };
    try { Object.assign(this.state, JSON.parse(fs.readFileSync(this.stateFile, 'utf8'))); } catch { /* new */ }
    this.state.settings = { ...DEFAULTS, ...this.state.settings };
    this.chat = [];
    try {
      for (const line of fs.readFileSync(this.chatFile, 'utf8').split('\n')) if (line) { try { this.chat.push(JSON.parse(line)); } catch { /* a cut line */ } }
    } catch { /* none yet */ }
    this.memory = new Memory(this.dir, () => this.chat);
    this.listeners = new Set();
    this.events = [];
    this.eventsDue = false;
    this.lastEventTurn = 0;
    this.running = false;
    this.busy = null; // { since, activity: [] , abort }
    this.mode = 'read';
    this.consolidating = null;
    this.closed = false;
    // Messages a restart left unanswered are not run on their own: whatever they asked may be half done.
    const pending = this.chat.filter((m) => m.role === 'user' && m.seq > this.state.answeredSeq);
    if (pending.length) {
      this.state.answeredSeq = pending[pending.length - 1].seq;
      this.post('system', 'The supervisor was restarted before it could answer. Send it again if it still matters.');
      this.save();
    }
    this.timer = setInterval(() => this.tick(), 20_000);
    this.timer.unref();
  }

  save() {
    writeFileAtomic(this.stateFile, `${JSON.stringify(this.state, null, 1)}\n`);
  }

  emit(event) {
    for (const fn of this.listeners) {
      try { fn(event); } catch (err) { console.error('supervisor listener:', err.message); }
    }
  }

  post(role, text, more = {}) {
    const m = { seq: (this.chat[this.chat.length - 1]?.seq || 0) + 1, at: new Date().toISOString(), role, text, ...more };
    this.chat.push(m);
    fs.appendFileSync(this.chatFile, `${JSON.stringify(m)}\n`, { mode: 0o600 });
    this.emit({ type: 'message', message: m });
    return m;
  }

  // ---------------------------------------------------------------- what the page asks

  publicState() {
    const s = this.state.settings;
    return {
      ...s,
      busy: this.busy ? { since: this.busy.since, activity: this.busy.activity.slice(-6), notice: this.busy.notice } : null,
      lastSeq: this.chat[this.chat.length - 1]?.seq || 0,
      readSeq: this.state.readSeq,
      answeredSeq: this.state.answeredSeq,
      unread: this.chat.filter((m) => m.role === 'supervisor' && m.seq > this.state.readSeq).length,
      preview: short([...this.chat].reverse().find((m) => m.role !== 'system')?.text, 80),
      contextTokens: this.state.session?.contextTokens || 0,
      lastConsolidation: this.state.lastConsolidation || null,
      consolidating: !!this.consolidating,
      followups: this.state.followups,
    };
  }

  changed() {
    this.emit({ type: 'state', state: this.publicState() });
  }

  messages({ before = Infinity, limit = 60, query = '' } = {}) {
    let list = this.chat.filter((m) => m.seq < before);
    if (query) {
      const q = query.toLowerCase();
      list = list.filter((m) => m.text.toLowerCase().includes(q));
    }
    const page = list.slice(-Math.min(200, Math.max(1, limit)));
    return { messages: page, more: list.length > page.length };
  }

  attachment(a) {
    const file = path.resolve(String(a?.path || ''));
    if (path.dirname(file) !== this.uploads || !fs.existsSync(file)) return null;
    return { path: file, name: short(a.name || path.basename(file), 120), type: String(a.type || 'application/octet-stream').slice(0, 100) };
  }

  send({ text, attachments = [] }) {
    const clean = String(text || '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
    const files = (Array.isArray(attachments) ? attachments : []).slice(0, 10).map((a) => this.attachment(a)).filter(Boolean);
    if (!clean && !files.length) throw new Error('The message is empty.');
    const m = this.post('user', clean.slice(0, 100_000), files.length ? { attachments: files } : {});
    this.state.readSeq = m.seq;
    this.save();
    this.changed();
    this.kick();
    return m;
  }

  markRead(seq) {
    const n = Math.min(Number(seq) || 0, this.chat[this.chat.length - 1]?.seq || 0);
    if (n <= this.state.readSeq) return;
    this.state.readSeq = n;
    this.save();
    this.changed();
  }

  stop() {
    this.busy?.abort.abort();
  }

  settings(patch) {
    const s = this.state.settings;
    if (patch.harness !== undefined) {
      if (!harnesses.HARNESSES[patch.harness]) throw new Error('Unknown program.');
      if (patch.harness !== s.harness) s.model = '';
      s.harness = patch.harness;
    }
    if (patch.model !== undefined) {
      if (!/^[\w./:#-]{0,120}$/.test(patch.model)) throw new Error('That is not a model name.');
      s.model = patch.model;
    }
    for (const k of ['enabled', 'notifyAsks', 'notifyDelegated', 'notifyAll', 'actOnEvents']) if (typeof patch[k] === 'boolean') s[k] = patch[k];
    if (!s.enabled) this.stop();
    this.save();
    this.changed();
  }

  // The first words, which also show that the chosen program answers.
  hello(lang) {
    this.intro = /^[a-zA-Z-]{2,12}$/.test(lang || '') ? lang : 'pt-BR';
    this.kick();
  }

  // Forgets the program's conversation (not the chat, nor the memory): the next message starts one from the memory.
  reset() {
    this.stop();
    this.generation = (this.generation || 0) + 1;
    this.state.session = null;
    this.save();
    this.post('system', 'Context restarted: the next answer starts from the memory.');
    this.consolidate().catch((err) => console.error('consolidation:', err.message));
  }

  scope() {
    return this.mode;
  }

  // ---------------------------------------------------------------- what happens to the agents

  // The supervisor gave an agent work and did not see it finish: tell it when it does.
  delegated(tabId, done) {
    if (done) delete this.state.delegated[tabId];
    else this.state.delegated[tabId] = Date.now();
    this.save();
  }

  event(e) {
    const s = this.state.settings;
    if (!s.enabled) return;
    const mine = !!this.state.delegated[e.tabId];
    let take = false;
    if (e.type === 'needs_approval' || e.type === 'needs_input') take = s.notifyAsks;
    else if (e.type === 'finished') take = s.notifyAll || (mine && s.notifyDelegated);
    else if (e.type === 'agent_exited') take = mine && s.notifyDelegated;
    if (!take) return;
    if (e.type === 'finished' || e.type === 'agent_exited') { delete this.state.delegated[e.tabId]; this.save(); }
    this.events = this.events.filter((x) => !(x.tabId === e.tabId && x.type === e.type)).concat(e).slice(-20);
    if (!this.eventTimer) {
      const wait = Math.max(EVENT_SETTLE_MS, this.lastEventTurn + EVENT_GAP_MS - Date.now());
      this.eventTimer = setTimeout(() => { this.eventTimer = null; this.eventsDue = true; this.kick(); }, wait);
      this.eventTimer.unref();
    }
  }

  followup(minutes, note) {
    if (this.state.followups.length >= 20) throw new Error('There are already 20 follow-ups; cancel some.');
    const f = { id: crypto.randomBytes(3).toString('hex'), at: new Date(Date.now() + minutes * 60_000).toISOString(), note: redact(note).slice(0, 500) };
    this.state.followups.push(f);
    this.save();
    this.changed();
    return f;
  }

  cancelFollowup(id) {
    const before = this.state.followups.length;
    this.state.followups = this.state.followups.filter((f) => f.id !== id);
    this.save();
    this.changed();
    return before !== this.state.followups.length;
  }

  tick() {
    if (this.closed || !this.state.settings.enabled) return;
    if (this.state.followups.some((f) => Date.parse(f.at) <= Date.now())) this.kick();
    this.consolidateIfDue();
  }

  // ---------------------------------------------------------------- turns

  nextJob() {
    if (this.intro) {
      const lang = this.intro;
      this.intro = null;
      return { kind: 'notice', intro: lang, events: [], followups: [] };
    }
    const messages = this.chat.filter((m) => m.role === 'user' && m.seq > this.state.answeredSeq);
    if (messages.length) return { kind: 'user', messages };
    const due = this.state.followups.filter((f) => Date.parse(f.at) <= Date.now());
    if (due.length || this.eventsDue) {
      const events = this.eventsDue ? this.events.splice(0) : [];
      this.eventsDue = false;
      this.state.followups = this.state.followups.filter((f) => !due.includes(f));
      this.save();
      if (due.length || events.length) return { kind: 'notice', events, followups: due };
    }
    return null;
  }

  async kick() {
    if (this.running || this.closed) return;
    this.running = true;
    try {
      let job;
      while (!this.closed && (job = this.nextJob())) await this.turn(job);
    } catch (err) {
      console.error('supervisor:', err);
    } finally {
      this.running = false;
    }
    this.consolidateIfDue();
  }

  notice(job) {
    if (job.intro) {
      return `[Automatic notice, not from the user]\nThe user has just set you up and opened the chat. In the language "${job.intro}" (unless your memory says otherwise): look with overview, then greet them in a few short lines saying who is working, who is waiting for them, and that they can ask you things or hand you work.`;
    }
    const lines = job.events.map((e) => {
      const where = `session "${e.session}"${e.tab ? `, tab "${e.tab}" (id ${e.tabId})` : ''}`;
      if (e.type === 'finished') return `- ${where}: ${e.agent} finished its turn. Its answer starts: ${e.answer || '(none)'}`;
      if (e.type === 'agent_exited') return `- ${where}: ${e.agent} exited${e.terminalClosed ? ' (the terminal was closed)' : ''}.`;
      return `- ${where}: ${e.agent} is ${e.type === 'needs_approval' ? 'asking for approval' : 'asking a question'}: ${e.asks || '(see read_screen)'}`;
    });
    for (const f of job.followups) lines.push(`- A follow-up you scheduled is due: ${f.note}`);
    const may = this.state.settings.actOnEvents
      ? 'You may act where a standing rule of the user covers it.'
      : 'In this turn you can only look: report to the user, and act when they answer.';
    return `[Automatic notice, not from the user]\n${lines.join('\n')}\n${may} If nothing here is worth telling them, reply exactly SILENT.`;
  }

  // A session or tab as the user knows it, when a tool was given its id.
  nameOf(target) {
    if (!/^[0-9a-f]{16}$/.test(target)) return target;
    try {
      const tab = JSON.parse(fs.readFileSync(path.join(this.dataDir, 'tabs.json'), 'utf8')).find((t) => t.id === target || t.group === target);
      return tab ? tab.groupName || tab.name : target;
    } catch {
      return target;
    }
  }

  ask(job) {
    if (job.kind === 'notice') return { prompt: this.notice(job), images: [] };
    const images = [];
    const text = job.messages.map((m) => {
      const files = (m.attachments || []).map((a) => {
        if (IMAGES[a.type] && images.length < 8 && fs.existsSync(a.path)) images.push(a);
        return `[attached ${IMAGES[a.type] ? 'image' : 'file'} "${a.name}", saved at ${a.path}]`;
      });
      return [m.text, ...files].filter(Boolean).join('\n');
    }).join('\n\n');
    return { prompt: text, images };
  }

  async turn(job) {
    const s = this.state.settings;
    const abort = new AbortController();
    this.busy = { since: new Date().toISOString(), activity: [], notice: job.kind === 'notice', abort };
    this.mode = job.kind === 'user' || s.actOnEvents ? 'full' : 'read';
    if (job.kind === 'notice' && !job.intro) this.lastEventTurn = Date.now();
    this.changed();
    const used = [];
    const generation = this.generation;
    const done = () => {
      if (job.kind === 'user') this.state.answeredSeq = job.messages[job.messages.length - 1].seq;
    };
    try {
      const info = (await harnesses.detect())[s.harness];
      if (!info.installed) throw new Error(`${info.name} is not installed on this computer.`);
      const PATH = await harnesses.userPath();
      let session = this.state.session?.harness === s.harness ? this.state.session : null;
      if (session && (session.contextTokens > CONTEXT_LIMIT || session.turns >= TURN_LIMIT)) {
        await this.consolidate().catch((err) => console.error('consolidation:', err.message));
        session = null;
      }
      const { prompt, images } = this.ask(job);
      const now = new Date();
      const stamp = `(Now: ${now.toLocaleDateString('en-CA')} ${now.toTimeString().slice(0, 5)}, ${now.toLocaleDateString('en-US', { weekday: 'long' })})`;
      const upTo = job.kind === 'user' ? job.messages[0].seq - 1 : Infinity;
      const run = (resume) => drivers[s.harness].run({
        bin: info.path,
        env: this.env(PATH),
        workspace: this.workspace,
        system: SYSTEM,
        prompt: [resume ? '' : this.memory.recap({ upTo }), stamp, resume ? '' : '# New message', prompt].filter(Boolean).join('\n\n'),
        images,
        sessionId: resume?.id,
        model: s.model,
        mcp: this.mcp,
        uploads: this.uploads,
        tools: this.toolNames?.(),
        signal: abort.signal,
        onTool: (tool, args) => {
          const label = activity(tool, args?.target ? { ...args, target: this.nameOf(args.target) } : args);
          used.push(label);
          this.busy.activity.push(label);
          this.changed();
        },
      });
      let result = await run(session);
      // A conversation that cannot be resumed (cleaned up, or from another version) is started again, unless it had
      // already done something: that must not be done twice.
      if (result.error && session && !used.length && !abort.signal.aborted) {
        session = null;
        result = await run(null);
      }
      done();
      if (result.sessionId && generation === this.generation) this.state.session = { harness: s.harness, id: result.sessionId, turns: (session?.turns || 0) + 1, contextTokens: result.contextTokens };
      const text = (result.text || '').trim();
      const silent = job.kind === 'notice' && !job.intro && /^SILENT\b\.?$/i.test(text);
      if (abort.signal.aborted) this.post('system', 'Stopped.');
      else if (result.error) this.post('system', `The supervisor could not answer: ${redact(result.error).slice(0, 600)}`, { error: true });
      else if (text && !silent) this.post('supervisor', text, { tools: used.length ? used.slice(-30) : undefined, notice: (job.kind === 'notice' && !job.intro) || undefined });
    } catch (err) {
      done();
      this.post('system', `The supervisor could not answer: ${redact(err.message).slice(0, 600)}`, { error: true });
    } finally {
      this.busy = null;
      this.mode = 'read';
      this.save();
      this.changed();
    }
  }

  env(PATH) {
    const env = { ...process.env, ...this.harnessEnv, PATH };
    // Nothing of the server's own settings, and no sign of running inside another agent.
    for (const k of Object.keys(env)) if (/^(WT_|AT_|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|DATA_DIR|TEAMS_|LISTEN_ALSO)/.test(k)) delete env[k];
    return env;
  }

  // ---------------------------------------------------------------- consolidation

  fresh() {
    return this.chat.filter((m) => m.seq > this.state.consolidatedSeq && (m.role === 'user' || m.role === 'supervisor'));
  }

  consolidateIfDue() {
    const n = this.fresh().length;
    if (this.consolidating || this.closed || !this.state.settings.enabled) return;
    if (n >= CONSOLIDATE_EVERY || (n >= 4 && Date.now() - this.state.lastConsolidation > CONSOLIDATE_AFTER_MS)) {
      this.consolidate().catch((err) => {
        console.error('consolidation:', err.message);
        this.state.lastConsolidation = Date.now(); // not again at once
        this.save();
      });
    }
  }

  consolidate() {
    if (!this.consolidating) {
      this.consolidating = this.digestNext().finally(() => { this.consolidating = null; this.changed(); });
      this.changed();
    }
    return this.consolidating;
  }

  // A small model (Haiku, when Claude Code is there) folds what is new into the long-term memory.
  async digestNext() {
    const fresh = this.fresh();
    const notes = this.memory.notes();
    if (!fresh.length && !notes.trim()) return;
    const part = [];
    for (let size = 0; part.length < fresh.length && size < 80_000; ) {
      const m = fresh[part.length];
      const line = `[${m.at.slice(0, 16)}] ${m.role === 'user' ? 'user' : 'supervisor'}: ${m.text.slice(0, 6000)}`;
      part.push(line);
      size += line.length;
    }
    const input = redact(`# Current knowledge\n${this.memory.knowledge() || '(empty)'}\n\n# Notes taken on the spot\n${notes || '(none)'}\n\n# Conversation not yet digested\n${part.join('\n\n') || '(none)'}\n`);
    const out = await this.think(CONSOLIDATE, input);
    const digest = /<digest>([\s\S]*?)<\/digest>/.exec(out)?.[1]?.trim();
    const knowledge = /<knowledge>([\s\S]*?)<\/knowledge>/.exec(out)?.[1]?.trim();
    if (!knowledge || knowledge.length < 20 || knowledge.length > 60_000) throw new Error('the model did not return a usable memory');
    this.memory.setKnowledge(knowledge);
    if (digest) this.memory.addDigest(digest);
    this.memory.dropNotes(notes);
    if (part.length) this.state.consolidatedSeq = fresh[part.length - 1].seq;
    this.state.lastConsolidation = Date.now();
    this.save();
  }

  // One answer with no tools and nothing kept.
  async think(system, input) {
    const all = await harnesses.detect();
    const PATH = await harnesses.userPath();
    const workspace = path.join(this.workspace, 'consolidate');
    if (all.claude.installed && all.claude.signedIn) {
      const file = path.join(workspace, 'system.md');
      drivers.secretFile(file, system);
      let text = '';
      const r = await drivers.stream(all.claude.path, ['-p', '--model', 'haiku', '--tools', '', '--setting-sources', '', '--strict-mcp-config',
        '--disable-slash-commands', '--no-session-persistence', '--system-prompt-file', file, '--output-format', 'stream-json', '--verbose'], {
        cwd: workspace, env: { ...this.env(PATH), CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }, input, timeout: 5 * 60_000,
        onLine: (m) => { if (m.type === 'result' && !m.is_error) text = String(m.result || ''); },
      });
      if (!text) throw new Error(r.err || 'haiku gave no answer');
      return text;
    }
    const s = this.state.settings;
    const driver = { ...drivers[s.harness], server: null };
    let result;
    try {
      result = await driver.run({ bin: all[s.harness].path, env: this.env(PATH), workspace, system, prompt: input, model: s.model, mcp: null, onTool: () => {} });
    } finally {
      driver.close();
    }
    if (result.error || !result.text) throw new Error(result.error || 'no answer');
    return result.text;
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.eventTimer);
    this.stop();
    for (const d of Object.values(drivers)) d.close?.();
  }
}

module.exports = { Engine, DEFAULTS };
