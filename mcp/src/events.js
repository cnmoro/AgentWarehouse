'use strict';
// What happens to the agents while nobody is looking: finished a turn, asks something, started, left. Watched every few
// seconds from /proc and the agents' own files; the screen is read only when an agent seems stuck.
const fs = require('fs');
const path = require('path');
const { sleep } = require('./agents');
const { line } = require('./tools/common');

const EVERY = 5000;
const STUCK_MS = 10_000; // "working" with nothing written for this long: perhaps a question is on the screen
const KEEP = 500;

class Events {
  constructor({ procs, agents, dataDir }) {
    Object.assign(this, { procs, agents });
    this.tabsFile = path.join(dataDir, 'tabs.json');
    this.list = [];
    this.seq = Math.floor(Date.now() / 1000) * 1000; // cursors from before a restart stay in the past
    this.last = new Map(); // tab -> { status, agent, changed, looked, screen }
    this.waiters = new Set();
    this.listeners = new Set();
    this.primed = false;
    this.timer = null;
  }

  names() {
    try {
      return new Map(JSON.parse(fs.readFileSync(this.tabsFile, 'utf8')).filter((t) => t.id).map((t) => [t.id, { session: t.groupName, tab: t.name }]));
    } catch {
      return new Map();
    }
  }

  add(type, tabId, names, more) {
    const n = names.get(tabId) || {};
    this.list.push({ seq: ++this.seq, at: new Date().toISOString(), type, session: n.session, tab: n.tab, tabId, ...more });
    if (this.list.length > KEEP) this.list.splice(0, this.list.length - KEEP);
    for (const wake of this.waiters) wake();
    for (const fn of this.listeners) fn(this.list[this.list.length - 1]);
  }

  // A prompt just went to this tab: even if it answers before the next look, its finishing is noticed.
  expect(tabId) {
    const was = this.last.get(tabId) || { agent: this.procs.inspect(tabId).agent?.kind, looked: 0 };
    if (was.status !== 'working') this.last.set(tabId, { ...was, status: 'working', screen: false, changed: Date.now() });
  }

  start() {
    const round = async () => {
      try { await this.check(); } catch (err) { console.error('watcher:', err.message); }
      this.timer = setTimeout(round, EVERY);
    };
    round();
  }

  stop() {
    clearTimeout(this.timer);
    this.primed = false;
  }

  async check() {
    const tabs = this.procs.tabs();
    const names = this.names();
    const seen = new Set();
    for (const id of tabs.keys()) {
      const info = this.procs.inspect(id);
      if (!info.agent) continue;
      seen.add(id);
      const was = this.last.get(id);
      let state = await this.agents.state(id, { info, quiet: true });
      const now = Date.now();
      const asks = (st) => /^needs_/.test(st);
      const fromFiles = state.status;
      const changes = was?.status !== fromFiles;
      // The screen tells what is asked, and for some agents it is the only sign that something is.
      const stuck = fromFiles === 'working' && was && now - was.changed > STUCK_MS && now - was.looked > STUCK_MS && await this.quiet(id, info);
      const waiting = was?.screen && asks(was.status) && !asks(fromFiles); // asked on screen only: still there?
      let looked = was?.looked || 0;
      let onlyScreen = false;
      if (stuck || waiting || (asks(fromFiles) && changes)) {
        looked = now;
        state = await this.agents.state(id, { info, look: true });
        onlyScreen = asks(state.status) && !asks(fromFiles);
      }
      const changed = was?.status === state.status ? was.changed : now;
      this.last.set(id, { status: state.status, agent: state.agent, changed, looked, screen: onlyScreen || (was?.status === state.status && was.screen) });

      if (!this.primed) continue;
      if (!was) this.add('agent_started', id, names, { agent: state.agent, status: state.status });
      else if (was.status !== state.status) {
        if (/^needs_/.test(state.status)) this.add(state.status, id, names, { agent: state.agent, asks: state.question && line(state.question, 600) });
        else if (state.status === 'idle' && (was.status === 'working' || /^needs_/.test(was.status))) {
          let answer;
          try {
            const last = (await this.agents.turns(id, { limit: 1 })).turns[0];
            answer = last && line(last.answer || last.replies[last.replies.length - 1]?.text || '', 600);
          } catch { /* without it */ }
          this.add('finished', id, names, { agent: state.agent, answer });
        }
      }
    }
    for (const [id, was] of this.last) {
      if (seen.has(id)) continue;
      this.last.delete(id);
      if (this.primed) this.add('agent_exited', id, names, { agent: was.agent, terminalClosed: !tabs.has(id) });
    }
    this.primed = true;
  }

  // Nothing added to its conversation for a while.
  async quiet(id, info) {
    const found = await this.agents.resolve(id, info.agent, { quiet: true });
    if (!found?.ref) return true;
    try { return Date.now() - fs.statSync(found.ref.file).mtimeMs > STUCK_MS; } catch { return true; }
  }

  async read(since, waitMs, signal) {
    const after = () => (since === undefined ? this.list.slice(-30) : this.list.filter((e) => e.seq > since));
    const deadline = Date.now() + waitMs;
    let events = after();
    while (!events.length && Date.now() < deadline && !signal?.aborted) {
      let wake;
      const woken = new Promise((resolve) => { wake = resolve; });
      this.waiters.add(wake);
      await Promise.race([woken, sleep(deadline - Date.now(), signal)]);
      this.waiters.delete(wake);
      events = after();
    }
    return { cursor: this.list.length ? this.list[this.list.length - 1].seq : this.seq, events };
  }
}

module.exports = { Events };
