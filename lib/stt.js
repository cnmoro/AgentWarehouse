'use strict';
// Dictation: the page records the microphone while a button is held, posts the
// recording here, and types the answer into the terminal. Recognition is done
// by faster-tinyasr (English or Portuguese, on the CPU) in a Python helper
// (scripts/stt-worker.py) that is started on first use, keeps the model in
// memory while it is being used, and exits after 5 minutes without work.
//
// The Python environment is .venv-stt in this folder (see README), or the
// interpreter in STT_PYTHON. Nothing leaves the machine.
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { PyWorker } = require('./pyworker');
const express = require('express');

const ROOT = path.join(__dirname, '..');
const WORKER = path.join(ROOT, 'scripts', 'stt-worker.py');
const PYTHON = process.env.STT_PYTHON || path.join(ROOT, '.venv-stt', 'bin', 'python');
const LOCALE = /^[a-z]{2,3}-[A-Z]{2}$/.test(process.env.STT_LOCALE || '') ? process.env.STT_LOCALE : 'pt-BR';
const MAX_BYTES = 8 * 1024 * 1024; // about 10 minutes of opus; the page stops long before

function router({ sessionFrom, sameOrigin }) {
  const r = express.Router();
  const worker = new PyWorker({ python: PYTHON, script: WORKER, args: [LOCALE], name: 'speech engine' });
  process.on('exit', () => worker.stop());

  r.use((req, res, next) => {
    req.session = sessionFrom(req);
    if (!req.session) return res.status(401).json({ error: 'Signed out. Reload the page.' });
    if (req.method !== 'GET' && !sameOrigin(req)) return res.status(403).json({ error: 'Bad origin' });
    next();
  });

  r.get('/status', (req, res) => res.json({ available: worker.available(), locale: LOCALE }));

  r.post('/transcribe', express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res) => {
    if (!worker.available()) return res.status(501).json({ error: 'Dictation is not installed on this server (see the README).' });
    if (!Buffer.isBuffer(req.body) || req.body.length < 200) return res.status(400).json({ error: 'No audio received.' });
    let dir;
    try {
      dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'wt-stt-'));
      const file = path.join(dir, 'in.audio');
      await fsp.writeFile(file, req.body, { mode: 0o600 });
      const text = await worker.run({ path: file }, 'Transcription took too long.');
      res.json({ text });
    } catch (e) {
      console.error('stt:', e.message);
      res.status(500).json({ error: String(e.message || e).slice(0, 300) });
    } finally {
      if (dir) fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
  return r;
}

module.exports = { router };
