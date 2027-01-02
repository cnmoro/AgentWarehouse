'use strict';
// The agent in a tab: which conversation it is in, what it is doing, and talking to it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const claude = require('./transcripts/claude');
const codex = require('./transcripts/codex');
const opencode = require('./transcripts/opencode');
const agy = require('./transcripts/antigravity');
const jsonl = require('./transcripts/jsonl');
const screen = require('./screen');
const { AwError } = require('./aw');

const NAMES = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', agy: 'Antigravity' };
const UUID = /^(ses_[\w-]{6,80}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const REBIND_MS = 15_000;
const HZ = 100; // clock ticks of /proc start times

const sleep = (ms, signal) => new Promise((resolve) => {
  const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', done);
});

let bootTime = null;
function startedAt(ticks) {
  if (bootTime === null) {
    try { bootTime = Number(/^btime (\d+)/m.exec(fs.readFileSync('/proc/stat', 'utf8'))[1]); } catch { bootTime = 0; }
  }
  return bootTime + ticks / HZ;
}

// Text as it may appear in a terminal: wrapping, boxes and Markdown marks aside.
const plain = (s) => String(s).toLowerCase().replace(/[\s│┃╭╮╰╯├┤┌┐└┘─━═*_`#>|•·⏺●○◦▌❯›✻✽✶✳✢↳⎿-]+/g, '');

// How much of a conversation's recent text is on the screen.
function score(screenText, turns) {
  let hits = 0;
  let tried = 0;
  for (let i = turns.length - 1; i >= 0 && tried < 40; i--) {
    const t = turns[i];
    for (const text of [t.prompt, ...t.replies.map((r) => r.text)]) {
      for (const line of String(text).split('\n')) {
        const p = plain(line);
        if (p.length < 24 || tried >= 40) continue;
        tried++;
        if (screenText.includes(p.slice(0, 40))) hits++;
      }
    }
  }
  return hits;
}

const reader = { claude, codex, opencode, agy };

class Agents {
  constructor({ procs, aw }) {
    this.procs = procs;
    this.aw = aw;
    this.bound = new Map(); // "pid:start" -> { ref, confidence, at }
  }

  key(a) {
    return `${a.pid}:${a.started}`;
  }

  // The conversation the agent of this tab is in: { ref, sessionId, confidence, title, status } (ref null if unknown).
  // `quiet`: without reading the screen (for the watcher, which must not hold a connection to the server).
  async resolve(tabId, agent, { quiet = false } = {}) {
    const a = agent || this.procs.inspect(tabId).agent;
    if (!a) return null;
    const env = a.env || {};
    const home = env.HOME || os.homedir();
    if (a.kind === 'claude') return this.resolveClaude(a, env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'));
    if (a.kind === 'agy') return this.resolveAgy(a, agy.dataDir(home));

    const known = this.bound.get(this.key(a));
    if (known && (quiet || known.confidence === 'exact' || Date.now() - known.at < REBIND_MS) && fs.existsSync(known.ref.file)) return known;

    let found = null;
    if (a.kind === 'codex') found = await this.resolveCodex(tabId, a, env.CODEX_HOME || path.join(home, '.codex'), quiet);
    else found = await this.resolveOpencode(tabId, a, opencode.databaseIn(env.XDG_DATA_HOME || path.join(home, '.local', 'share')), quiet);
    // A guess made without looking is not remembered.
    if (quiet) return found || { ref: null, sessionId: null, confidence: null, title: '' };
    // A guess never replaces what was known for a better reason.
    if (known && found && found.confidence === 'likely' && known.confidence !== 'likely') found = { ...known, at: Date.now() };
    if (found) this.bound.set(this.key(a), found);
    return found || { ref: null, sessionId: null, confidence: null, title: '' };
  }

  resolveClaude(a, configDir) {
    const s = claude.sessionOf(configDir, a.pid);
    // The file of an earlier process that had the same number is not this one's.
    if (s && (!s.procStart || String(s.procStart) === String(a.started))) {
      const file = claude.transcript(configDir, s.sessionId, s.cwd || a.cwd);
      return {
        ref: { file: file || path.join(configDir, 'projects', String(s.cwd || a.cwd).replace(/[^a-zA-Z0-9]/g, '-'), `${s.sessionId}.jsonl`) },
        sessionId: s.sessionId, confidence: 'exact', title: s.name || '', status: s.status || null, waitingFor: s.waitingFor || '', statusAt: s.statusUpdatedAt || null,
      };
    }
    // A claude that says nothing of itself: the newest transcript of its folder.
    try {
      const dir = path.join(configDir, 'projects', String(a.cwd).replace(/[^a-zA-Z0-9]/g, '-'));
      const file = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f))
        .sort((x, y) => fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs)[0];
      if (file) return { ref: { file }, sessionId: path.basename(file, '.jsonl'), confidence: 'likely', title: '' };
    } catch { /* none */ }
    return { ref: null, sessionId: null, confidence: null, title: '' };
  }

  // Looked up every time: the program says which it has open, and that changes within a run (/clear, /resume).
  resolveAgy(a, data) {
    const c = agy.find({ openFiles: this.procs.openFiles(a.pid, agy.DB), cwd: a.cwd, since: startedAt(a.started) - 5, data });
    return c ? { ref: { file: c.file }, sessionId: c.id, confidence: c.confidence, title: c.title } : { ref: null, sessionId: null, confidence: null, title: '' };
  }

  // Among the conversations that could be it, the one whose text is on the screen; failing that, the one its folder and
  // age point to.
  async choose(tabId, a, candidates, turnsOf, quiet) {
    if (!candidates.length) return null;
    const pick = (c, confidence) => ({ ref: c.ref, sessionId: c.id, confidence, title: c.title || '', at: Date.now() });
    let shown = '';
    if (!quiet) try {
      shown = await this.aw.use(() => this.aw.withScreen(tabId, (term) => plain(screen.text(term)), 1500));
    } catch { /* without the screen, by folder and time */ }
    if (shown) {
      const ranked = candidates.slice(0, 16).map((c) => ({ c, n: score(shown, turnsOf(c.ref)) })).sort((x, y) => y.n - x.n);
      if (ranked[0] && ranked[0].n >= 2 && ranked[0].n > (ranked[1]?.n || 0)) return pick(ranked[0].c, 'matched');
    }
    const born = startedAt(a.started) - 5;
    const sharing = [...this.procs.tabs().keys()].filter((id) => {
      const other = this.procs.inspect(id).agent;
      return other && other.kind === a.kind && other.cwd === a.cwd;
    }).length;
    // A conversation known to be another terminal's is not this one's.
    const taken = new Set([...this.bound].filter(([key, b]) => key !== this.key(a) && b.confidence !== 'likely' && fs.existsSync(`/proc/${key.split(':')[0]}`)).map(([, b]) => b.sessionId));
    const here = candidates.filter((c) => c.cwd === a.cwd && !taken.has(c.id));
    const fresh = here.filter((c) => c.created >= born);
    // Alone in its folder, the newest is the one in use; with others there, the first born after it started is its own.
    const best = (sharing > 1 ? [...fresh].sort((x, y) => x.created - y.created)[0] : fresh[0]) || here.find((c) => c.updated >= born) || here[0];
    if (!best) return null;
    // Only one conversation was born in this folder since the program started, and no other terminal runs the same there.
    return pick(best, fresh.length === 1 && sharing === 1 ? 'matched' : 'likely');
  }

  async resolveCodex(tabId, a, home, quiet) {
    const ref = (t) => ({ file: t.file, title: t.title });
    const all = codex.threads(home);
    const wanted = a.args.find((x) => UUID.test(x));
    const named = wanted && all.find((t) => t.id === wanted);
    if (named) return { ref: ref(named), sessionId: named.id, confidence: 'exact', title: named.title, at: Date.now() };
    const open = this.procs.openFiles(a.pid, /\/rollout-[^/]*\.jsonl$/);
    if (open.length === 1) {
      const t = all.find((x) => x.file === open[0]) || { file: open[0], id: codex.meta(open[0])?.id, title: '' };
      return { ref: ref(t), sessionId: t.id, confidence: 'exact', title: t.title || '', at: Date.now() };
    }
    const born = startedAt(a.started) - 5;
    const candidates = all.filter((t) => t.cwd === a.cwd || t.updated >= born).map((t) => ({ ...t, ref: ref(t) }));
    return this.choose(tabId, a, candidates, (r) => codex.turns(r, { limit: 4 }).turns, quiet);
  }

  async resolveOpencode(tabId, a, db, quiet) {
    const ref = (s) => ({ file: db, id: s.id, title: s.title });
    const flag = a.args.findIndex((x) => x === '-s' || x === '--session');
    const wanted = flag >= 0 ? a.args[flag + 1] : a.args.find((x) => x.startsWith('--session='))?.slice(10);
    const all = opencode.sessions(db, { limit: 200 });
    const named = wanted && all.find((s) => s.id === wanted);
    if (named) return { ref: ref(named), sessionId: named.id, confidence: 'exact', title: named.title, at: Date.now() };
    const born = startedAt(a.started) - 5;
    const candidates = all.filter((s) => s.cwd === a.cwd || s.updated >= born).map((s) => ({ ...s, ref: ref(s) }));
    return this.choose(tabId, a, candidates, (r) => opencode.turns(r, { limit: 4 }).turns, quiet);
  }

  // The last turns of the conversation in a tab.
  async turns(tabId, options) {
    const found = await this.resolve(tabId);
    if (!found?.ref) return { turns: [], older: null, title: found?.title || '', confidence: null };
    const agent = this.procs.inspect(tabId).agent;
    const r = reader[agent.kind].turns(found.ref, options);
    return { ...r, title: found.title || r.title, confidence: found.confidence, sessionId: found.sessionId };
  }

  // What the tab is doing: { status, detail?, question?, agent, since? }.
  //   working | idle | needs_approval | needs_input | unknown (an agent) · shell | running_command | exited (none)
  // `look` reads the screen too, which is what tells a question waiting for an answer.
  async state(tabId, { look = false, info, quiet = false } = {}) {
    const i = info || this.procs.inspect(tabId);
    if (!i.running) return { agent: null, status: 'exited' };
    if (!i.agent) return { agent: null, status: i.foreground ? 'running_command' : 'shell', detail: i.foreground?.name };
    const a = i.agent;
    const found = await this.resolve(tabId, a, { quiet });
    let status = 'unknown';
    if (a.kind === 'claude') {
      // "shell": the turn is over and a background command is still running.
      if (found?.status === 'waiting') status = /permission|approv/i.test(found.waitingFor) ? 'needs_approval' : 'needs_input';
      else status = found?.status === 'busy' ? 'working' : found?.status ? 'idle' : 'unknown';
    } else if (found?.ref) {
      const w = a.kind === 'opencode' ? opencode.working(found.ref) : reader[a.kind].working(found.ref.file);
      status = w === null ? 'unknown' : w ? 'working' : 'idle';
    }
    const out = { agent: a.kind, status, confidence: found?.confidence || null, sessionId: found?.sessionId || null, title: found?.title || '' };
    if (found?.statusAt) out.since = new Date(found.statusAt).toISOString();
    if (look) {
      try {
        await this.aw.use(() => this.aw.withScreen(tabId, (term) => {
          const d = screen.dialog(term);
          if (d) {
            out.status = d.kind === 'approval' ? 'needs_approval' : 'needs_input';
            out.question = d.text;
          } else if (screen.working(term)) out.status = 'working';
          else if (out.status === 'unknown') out.status = 'idle';
          const typed = screen.draft(term);
          if (typed && out.status === 'idle') out.draft = typed;
        }, 200));
      } catch (err) {
        out.screenError = err.message;
      }
    }
    return out;
  }

  // Where the conversation stands now, to tell later what came after.
  async mark(tabId) {
    const found = await this.resolve(tabId);
    const kind = this.procs.inspect(tabId).agent?.kind;
    if (!found?.ref) return { kind, ref: null, at: 0 };
    return { kind, ref: found.ref, at: kind === 'opencode' ? opencode.lastSeq(found.ref) : jsonl.sizeOf(found.ref.file) };
  }

  // Types a prompt into the agent of a tab and makes sure it arrived.
  async send(tabId, text, { force = false, signal } = {}) {
    const info = this.procs.inspect(tabId, { maxAge: 0 });
    if (!info.agent) throw new AwError('No agent is running in this terminal. Use run_command for a shell, or start an agent first.');
    if (!info.agent.foreground) throw new AwError(`The agent is not in the foreground of this terminal (${info.foreground?.name || 'the shell'} is).`);
    const clean = String(text).replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
    if (!clean) throw new AwError('The prompt is empty.');

    return this.aw.use(async () => {
      const stream = this.aw.stream(tabId, 300);
      try {
        const term = await stream.settle();
        const dialog = screen.dialog(term);
        if (dialog && !force) {
          throw new AwError(`It is waiting for an answer to a question; a prompt typed now would answer it. Answer with send_keys, or interrupt it. On its screen:\n${dialog.text}`);
        }
        // The agent may say it is waiting even when its question does not look like any known one.
        if (!force && /^needs_/.test((await this.state(tabId, { info })).status)) {
          throw new AwError(`It is waiting for an answer; a prompt typed now would answer it. See read_screen, answer with send_keys, or interrupt it.`);
        }
        const typed = screen.draft(term);
        if (typed && !force) throw new AwError(`There is text already typed and not sent in its input ("${typed.slice(0, 200)}"), maybe the user's. Nothing was sent. Use force: true to send anyway (the two are joined).`);

        const { pid } = info.agent;
        if (!this.procs.listening(tabId, pid)) throw new AwError('The agent is not ready for input (still starting, or failing). Nothing was sent; look with read_screen.');

        const before = await this.mark(tabId);
        const want = plain(clean).slice(0, 120);
        const matches = (s) => plain(s).includes(want.slice(0, 80)) || want.length > 20 && want.startsWith(plain(s).slice(0, 80)) && plain(s).length > 20;

        this.aw.send({ t: 'in', id: tabId, d: `\x1b[200~${clean}\x1b[201~` });
        await sleep(Math.min(2000, 350 + clean.length / 20), signal);
        if (!this.procs.listening(tabId, pid)) {
          this.aw.send({ t: 'in', id: tabId, d: '\x03' }); // it left: drop the line before a shell runs it
          throw new AwError('The agent stopped while the prompt was being typed. Nothing was submitted; look with read_screen.');
        }
        this.aw.send({ t: 'in', id: tabId, d: '\r' });

        const started = Date.now();
        let again = false;
        let delivery = null;
        let ref = before.ref;
        while (!delivery && Date.now() - started < 20_000 && !signal?.aborted) {
          await sleep(400, signal);
          if (!ref) {
            // The first prompt of a new conversation: its file appears with it.
            this.bound.delete(this.key(info.agent));
            ref = (await this.resolve(tabId))?.ref || null;
          }
          if (ref) delivery = reader[info.agent.kind].delivered(ref, ref === before.ref ? before.at : 0, matches);
          // Still sitting in the input box (the program took the Enter as part of the paste): once more.
          if (!delivery && !again && Date.now() - started > 3000) {
            const now = await stream.settle();
            const left = screen.draft(now);
            if (left && (matches(left) || /\[Pasted /i.test(left)) && this.procs.listening(tabId, pid)) {
              again = true;
              this.aw.send({ t: 'in', id: tabId, d: '\r' });
            }
          }
          // A slash command is often not written to the conversation.
          if (!delivery && clean.startsWith('/') && Date.now() - started > 3000) break;
        }
        return { delivery: delivery || 'unconfirmed', mark: { ...before, ref, at: ref === before.ref ? before.at : 0 } };
      } finally {
        stream.release();
      }
    });
  }

  // Waits until the agents of these tabs stop working (finished, or asking something). `after`: a mark per tab, for a
  // prompt just sent: its turn must have ended too, since the status takes a moment to change.
  async wait(tabIds, { mode = 'all', timeout = 600_000, signal, after = new Map(), onProgress } = {}) {
    const deadline = Date.now() + timeout;
    const states = new Map();
    let round = 0;
    return this.aw.use(async () => {
      const held = tabIds.filter((id) => this.procs.inspect(id).running).map((id) => this.aw.stream(id, 200));
      try {
        for (;;) {
          for (const id of tabIds) {
            // The screen is read every other round: it is what shows a question being asked.
            const s = await this.state(id, { look: round % 2 === 1 });
            const mark = after.get(id);
            if (mark && s.status === 'idle') {
              const turns = mark.ref ? reader[mark.kind].turns(mark.ref, { limit: 2 }).turns : [];
              const last = turns[turns.length - 1];
              // Not finished yet, unless it has had time to and is still idle (a local command writes no turn).
              if ((!last || last.state === 'open') && Date.now() - mark.since < 20_000) s.status = 'working';
            }
            if (round % 2 === 1 || !states.has(id) || s.status !== 'working') states.set(id, s);
          }
          const done = [...states].filter(([, s]) => s.status !== 'working').map(([id]) => id);
          const ready = mode === 'any' ? done.length > 0 : done.length === tabIds.length;
          // A first answer without looking at the screen can miss a question: look once before saying "done".
          if (ready && round % 2 === 1) return { states, timedOut: false };
          if (Date.now() >= deadline || signal?.aborted) return { states, timedOut: !signal?.aborted };
          if (!ready) await sleep(700, signal);
          round++;
          if (round % 8 === 0) onProgress?.(`${done.length}/${tabIds.length} finished`);
        }
      } finally {
        for (const s of held) s.release();
      }
    });
  }
}

module.exports = { Agents, NAMES, sleep, plain, score };
