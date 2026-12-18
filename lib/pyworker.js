'use strict';
// A Python helper that answers jobs over its stdin and stdout, one JSON object
// per line. It is started on first use, keeps its model in memory while it is
// being used, and exits after `idleMs` without work. Jobs run one at a time.
//
// The protocol (scripts/stt-worker.py, scripts/ocr-worker.py): the first line
// out is {"ready": true} (or {"fatal": "..."}); each job {"id": 1, ...} is
// answered by {"id": 1, "text": "..."} or {"id": 1, "error": "..."}.
const fs = require('fs');
const { spawn } = require('child_process');

class PyWorker {
  // name: what the page calls it in errors ('speech engine', 'OCR engine').
  constructor({ python, script, args = [], name, idleMs = 5 * 60_000, startMs = 60_000, jobMs = 90_000 }) {
    Object.assign(this, { python, script, args, name, idleMs, startMs, jobMs });
    this.proc = null; this.ready = null; this.jobs = new Map(); this.seq = 0; this.idle = null; this.tail = Promise.resolve();
  }

  available() { return fs.existsSync(this.python) && fs.existsSync(this.script); }

  start() {
    if (this.ready) return this.ready;
    const proc = spawn(this.python, ['-I', this.script, ...this.args], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;
    let buf = '';
    let errTail = '';
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error(`The ${this.name} took too long to start.`)); proc.kill(); }, this.startMs);
      const fail = (msg) => { clearTimeout(timer); reject(new Error(msg)); };
      proc.on('error', (e) => fail(`Cannot start ${this.python}: ${e.code || e.message}`));
      proc.stdin.on('error', () => { /* the exit handler reports it */ });
      // Whole characters only: a UTF-8 character split between two chunks must not turn into U+FFFD.
      proc.stdout.setEncoding('utf8');
      proc.stderr.setEncoding('utf8');
      proc.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let m; try { m = JSON.parse(line); } catch { continue; }
          if (m.ready) { clearTimeout(timer); resolve(); } else if (m.fatal) fail(m.fatal);
          else if (m.id && this.jobs.has(m.id)) {
            const j = this.jobs.get(m.id); this.jobs.delete(m.id); clearTimeout(j.timer);
            if (m.error) j.reject(new Error(m.error)); else j.resolve(m.text || '');
          }
        }
      });
      proc.stderr.on('data', (d) => { errTail = (errTail + d).slice(-2000); });
      proc.on('exit', (code) => {
        fail(`The ${this.name} exited (${code}). ${errTail.split('\n').filter(Boolean).pop() || ''}`.trim());
        // Only this process's jobs: after a timeout the next job may already be on a new one.
        for (const [id, j] of this.jobs) {
          if (j.proc !== proc) continue;
          clearTimeout(j.timer); j.reject(new Error(`The ${this.name} stopped.`)); this.jobs.delete(id);
        }
        if (this.proc === proc) { this.proc = null; this.ready = null; }
      });
    });
    this.ready.catch(() => { if (this.proc === proc) { this.proc = null; this.ready = null; } });
    return this.ready;
  }

  // Forgets the process at once (the next job starts a new one) and kills it.
  stop() {
    clearTimeout(this.idle);
    const proc = this.proc;
    this.proc = null; this.ready = null;
    if (proc) proc.kill();
  }
  touch() { clearTimeout(this.idle); this.idle = setTimeout(() => this.stop(), this.idleMs); this.idle.unref(); }

  // Runs one job (`payload` is merged into the line sent); resolves to its text.
  // `cancelled()`, checked when its turn comes: true skips it (the page went away).
  run(payload, tooLong = 'The job took too long.', cancelled = () => false) {
    const go = async () => {
      if (cancelled()) throw new Error('Cancelled.');
      await this.start();
      this.touch();
      const id = ++this.seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { this.jobs.delete(id); reject(new Error(tooLong)); this.stop(); }, this.jobMs);
        this.jobs.set(id, { resolve, reject, timer, proc: this.proc });
        this.proc.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
      }).finally(() => this.touch());
    };
    const p = this.tail.then(go, go);
    this.tail = p.catch(() => {});
    return p;
  }
}

module.exports = { PyWorker };
