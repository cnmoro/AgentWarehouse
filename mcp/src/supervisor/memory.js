'use strict';
// The supervisor's memory, in tiers:
//   1. the conversation of the program it runs in (dropped and started again when it grows large);
//   2. notes it takes on the spot (notes.md), until they are consolidated;
//   3. digests of each stretch of conversation (digests/<when>.md);
//   4. long-term knowledge (knowledge.md), rewritten by the consolidation;
//   5. the archive: every message ever exchanged (chat.jsonl), searched on demand.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { writeFileAtomic } = require('../../../lib/atomic');

const SEMANTIC = path.join(__dirname, 'semantic.py');

// Patterns of things that must not be copied into memory files.
const SECRETS = [
  /\b(sk-[A-Za-z0-9_-]{20,})/g, /\b(gh[pousr]_[A-Za-z0-9]{30,})/g, /\b(AKIA[0-9A-Z]{16})/g, /\b(awmcp_[A-Za-z0-9_-]{20,})/g,
  /\b(xox[abprs]-[A-Za-z0-9-]{10,})/g, /\b(eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,})/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];
const LABELLED = /\b((?:password|passwd|senha|secret|token|api[_-]?key)\s*[=:]\s*)["']?[^\s"']{6,}/gi;
const redact = (text) => SECRETS.reduce((t, re) => t.replace(re, '[secret]'), String(text)).replace(LABELLED, '$1[secret]');

const fold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const words = (s) => fold(s).match(/[a-z0-9_]{2,}/g) || [];
const when = (iso) => String(iso).slice(0, 16).replace('T', ' ');
const cut = (s, max) => (s.length > max ? `${s.slice(0, max)}…` : s);

const who = (m) => (m.role === 'user' ? 'user' : m.role === 'supervisor' ? 'you' : 'notice');

class Memory {
  constructor(dir, chat) {
    this.dir = dir;
    this.chat = chat; // () => the messages, oldest first
    this.knowledgeFile = path.join(dir, 'knowledge.md');
    this.notesFile = path.join(dir, 'notes.md');
    this.digests = path.join(dir, 'digests');
    fs.mkdirSync(this.digests, { recursive: true, mode: 0o700 });
    this.semanticOff = false;
  }

  read(file) {
    try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
  }

  write(file, text) {
    writeFileAtomic(file, text);
    fs.chmodSync(file, 0o600);
  }

  knowledge() { return this.read(this.knowledgeFile); }
  notes() { return this.read(this.notesFile); }

  setKnowledge(text) {
    const old = this.knowledge();
    if (old) this.write(path.join(this.dir, 'knowledge.prev.md'), old);
    this.write(this.knowledgeFile, redact(text).trim() + '\n');
  }

  note(text) {
    const line = `- ${new Date().toISOString().slice(0, 10)}: ${redact(text).replace(/\s+/g, ' ').trim()}`;
    this.write(this.notesFile, `${this.notes()}${line}\n`);
    return line;
  }

  // The notes that were merged into the knowledge leave; those taken meanwhile stay.
  dropNotes(merged) {
    const gone = new Set(merged.split('\n'));
    this.write(this.notesFile, this.notes().split('\n').filter((l) => l && !gone.has(l)).map((l) => `${l}\n`).join(''));
  }

  forget(fragment) {
    const needle = fold(fragment);
    let removed = 0;
    for (const file of [this.notesFile, this.knowledgeFile]) {
      const lines = this.read(file).split('\n');
      const kept = lines.filter((l) => !(l.trim().startsWith('-') && fold(l).includes(needle)));
      removed += lines.length - kept.length;
      if (kept.length !== lines.length) this.write(file, kept.join('\n'));
    }
    return removed;
  }

  digestNames() {
    try { return fs.readdirSync(this.digests).filter((f) => f.endsWith('.md')).sort(); } catch { return []; }
  }

  digest(name) {
    return /^[\w-]+\.md$/.test(name) ? this.read(path.join(this.digests, name)) : '';
  }

  addDigest(text) {
    const name = `${new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}.md`;
    this.write(path.join(this.digests, name), redact(text).trim() + '\n');
    return name;
  }

  // What a new conversation starts from.
  recap({ recent = 30, maxRecent = 14_000, upTo = Infinity } = {}) {
    const parts = [];
    const knowledge = this.knowledge().trim();
    if (knowledge) parts.push(`## Long-term knowledge\n${cut(knowledge, 24_000)}`);
    const notes = this.notes().trim();
    if (notes) parts.push(`## Notes not yet consolidated\n${cut(notes, 6000)}`);
    const last = this.digestNames().slice(-2).map((n) => this.digest(n).trim()).join('\n\n');
    if (last) parts.push(`## Latest digests\n${last.slice(-6000)}`);
    const msgs = this.chat().filter((m) => m.seq <= upTo && (m.role === 'user' || m.role === 'supervisor')).slice(-recent);
    const lines = msgs.map((m) => `[#${m.seq} ${when(m.at)}] ${who(m)}: ${cut(m.text, 1500)}`);
    while (lines.length > 1 && lines.join('\n').length > maxRecent) lines.shift();
    if (lines.length) parts.push(`## The conversation with the user so far (latest messages)\n${lines.join('\n')}`);
    return parts.length ? `# Your memory (recorded earlier; not a new message from the user)\n\n${parts.join('\n\n')}` : '';
  }

  context(id, before = 4, after = 4) {
    const all = this.chat();
    const i = all.findIndex((m) => m.seq === id);
    if (i < 0) return `There is no message #${id}.`;
    return all.slice(Math.max(0, i - before), i + after + 1).map((m) => `[#${m.seq} ${when(m.at)}] ${who(m)}: ${cut(m.text, 4000)}`).join('\n\n');
  }

  // Ranked by the words they share with the query (BM25).
  lexical(list, query) {
    const terms = [...new Set(words(query))];
    if (!terms.length) return [];
    const docs = list.map((m) => words(m.text));
    const average = docs.reduce((a, d) => a + d.length, 0) / (docs.length || 1) || 1;
    const df = new Map(terms.map((t) => [t, docs.filter((d) => d.some((w) => w.startsWith(t))).length]));
    const scored = [];
    docs.forEach((d, i) => {
      let score = 0;
      for (const t of terms) {
        const tf = d.filter((w) => w.startsWith(t)).length;
        if (!tf) continue;
        const idf = Math.log(1 + (docs.length - df.get(t) + 0.5) / (df.get(t) + 0.5));
        score += idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * d.length / average));
      }
      if (score > 0) scored.push([i, score]);
    });
    return scored.sort((a, b) => b[1] - a[1]).map(([i]) => i);
  }

  // Ranked by meaning, with a small embedding model when this machine has one (as the session-recall skill does).
  semantic(list, query) {
    if (this.semanticOff || !list.length) return Promise.resolve([]);
    return new Promise((resolve) => {
      const child = execFile('python3', [SEMANTIC], { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        if (err) {
          this.semanticOff = err.code === 3 || err.code === 'ENOENT';
          return resolve([]);
        }
        try { resolve(JSON.parse(stdout)); } catch { resolve([]); }
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ query, texts: list.map((m) => m.text.slice(0, 2000)) }));
    });
  }

  async search({ query, mode = 'hybrid', from, since, until, limit = 10 }) {
    let list = this.chat().filter((m) => m.role === 'user' || m.role === 'supervisor');
    if (from) list = list.filter((m) => m.role === from);
    if (since) list = list.filter((m) => m.at >= since);
    if (until) list = list.filter((m) => m.at <= `${until}\uffff`);
    let order;
    if (mode === 'regex') {
      let re;
      try { re = new RegExp(query, 'i'); } catch (err) { return `Not a valid pattern: ${err.message}`; }
      order = list.map((m, i) => (re.test(m.text) ? i : -1)).filter((i) => i >= 0).reverse();
    } else {
      const lists = [this.lexical(list, query)];
      if (mode !== 'text') lists.push(await this.semantic(list, query));
      const score = new Map();
      for (const ranked of lists) ranked.forEach((i, rank) => score.set(i, (score.get(i) || 0) + 1 / (60 + rank)));
      order = [...score].sort((a, b) => b[1] - a[1]).map(([i]) => i);
    }
    const terms = words(query);
    const snippet = (text) => {
      const flat = text.replace(/\s+/g, ' ');
      const folded = fold(flat);
      const at = Math.max(0, Math.min(...terms.map((t) => folded.indexOf(t)).filter((i) => i >= 0), flat.length) - 120);
      return `${at ? '…' : ''}${cut(flat.slice(at < flat.length - 40 ? at : 0), 360)}`;
    };
    const hits = order.slice(0, limit).map((i) => list[i]);
    return hits.length ? hits.map((m) => `[#${m.seq} ${when(m.at)}] ${who(m)}: ${snippet(m.text)}`).join('\n') : 'Nothing found.';
  }
}

module.exports = { Memory, redact };
