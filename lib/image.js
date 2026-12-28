'use strict';
// Images pasted into the page (Ctrl+V with an image on the clipboard). Two ways
// to turn one into text:
//   POST /ocr   the image as the body: its text, read by faster-paddle in a
//               Python helper (scripts/ocr-worker.py), on this machine.
//               ?format=markdown: read by faster-indra, as Markdown.
//   POST /ask   {image: base64, prompt}: the answer of a multimodal model on
//               OpenRouter, given the image and the prompt.
//   POST /save  the image as the body: saved in a folder of this user under
//               /tmp, and its path, to give to an agent that reads images.
// The OpenRouter key stays here (OPENROUTER_API_KEY); the page only learns
// whether there is one.
const fsp = require('fs/promises');
const os = require('os');
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const { execFile } = require('child_process');
const { PyWorker } = require('./pyworker');

const ROOT = path.join(__dirname, '..');
const OCR_PYTHON = process.env.OCR_PYTHON || path.join(ROOT, '.venv-ocr', 'bin', 'python');
const OCR_WORKER = path.join(ROOT, 'scripts', 'ocr-worker.py');
const OCR_MODEL = ['tiny', 'small', 'medium'].includes(process.env.OCR_MODEL) ? process.env.OCR_MODEL : 'small';
const KEY = String(process.env.OPENROUTER_API_KEY || '').trim();
const MODEL = String(process.env.IMAGE_MODEL || '').trim() || 'openai/gpt-6-luna';
const PROMPT = String(process.env.IMAGE_PROMPT || '').trim() || 'Converter para markdown preservando a estrutura';
const API = 'https://openrouter.ai/api/v1/chat/completions';
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PROMPT = 4000;
const ASK_MS = 180_000;
const MAX_ASKS = 2; // at once, on this server: a stuck page must not run up the bill
const ASKS_PER_MIN = 20; // per login
const MAX_TOKENS = 8192; // of the answer
const MAX_OCR_WAITING = 3; // images in the OCR queue (each holds its bytes until its turn)

// The image's type, from its first bytes (the page's word for it is not trusted).
function sniff(b) {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.toString('latin1', 0, 2) === 'BM') return 'image/bmp';
  return null;
}
const ASKABLE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' };

// Saved images: /tmp/aw-images-<uid>, only this user's (0700), files older than KEEP_MS removed.
const SAVE_DIR = path.join(os.tmpdir(), `aw-images-${process.getuid ? process.getuid() : 'user'}`);
const KEEP_MS = 7 * 24 * 3600_000;
async function saveDir() {
  try { await fsp.mkdir(SAVE_DIR, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  // /tmp is shared: the folder must be a real one of ours, not a link or someone else's.
  const st = await fsp.lstat(SAVE_DIR);
  if (!st.isDirectory() || (process.getuid && st.uid !== process.getuid())) throw new Error(`${SAVE_DIR} is not this user's folder.`);
  if ((st.mode & 0o077) !== 0) await fsp.chmod(SAVE_DIR, 0o700);
  return SAVE_DIR;
}
async function pruneSaved(dir) {
  const now = Date.now();
  for (const name of await fsp.readdir(dir).catch(() => [])) {
    const f = path.join(dir, name);
    const st = await fsp.lstat(f).catch(() => null);
    if (st && st.isFile() && now - st.mtimeMs > KEEP_MS) await fsp.unlink(f).catch(() => {});
  }
}

// The model's answer as text (content is a string, or a list of parts).
function answerOf(data) {
  const c = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
  return '';
}

function router({ sessionFrom, sameOrigin }) {
  const r = express.Router();
  const ocr = new PyWorker({ python: OCR_PYTHON, script: OCR_WORKER, args: [OCR_MODEL], name: 'OCR engine', jobMs: 120_000 });
  process.on('exit', () => ocr.stop());
  // Markdown needs faster-indra next to faster-paddle. Looked for until found, so installing it needs no restart.
  let hasMarkdown = false;
  const markdownAvailable = () => new Promise((resolve) => {
    if (hasMarkdown || !ocr.available()) return resolve(hasMarkdown);
    const look = 'import importlib.util, sys; sys.exit(0 if importlib.util.find_spec("faster_indra") else 1)';
    execFile(OCR_PYTHON, ['-I', '-c', look], { timeout: 10_000 }, (err) => resolve((hasMarkdown = !err)));
  });
  let asking = 0;
  let ocrWaiting = 0;
  const recent = new Map(); // login -> times of its last requests to the model
  const allowAsk = (who) => {
    const now = Date.now();
    const list = (recent.get(who) || []).filter((t) => now - t < 60_000);
    if (list.length >= ASKS_PER_MIN) { recent.set(who, list); return false; }
    list.push(now);
    recent.set(who, list);
    return true;
  };

  r.use((req, res, next) => {
    req.session = sessionFrom(req);
    if (!req.session) return res.status(401).json({ error: 'Signed out. Reload the page.' });
    if (req.method !== 'GET' && !sameOrigin(req)) return res.status(403).json({ error: 'Bad origin' });
    next();
  });

  r.get('/status', async (req, res) => res.json({ save: true, ocr: ocr.available(), markdown: await markdownAvailable(), ocrModel: OCR_MODEL, ask: !!KEY, model: MODEL, prompt: PROMPT }));

  r.post('/save', express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res) => {
    const type = Buffer.isBuffer(req.body) ? sniff(req.body) : null;
    if (!type) return res.status(400).json({ error: 'That is not an image (PNG, JPEG, GIF, WebP or BMP).' });
    try {
      const dir = await saveDir();
      const d = new Date(), two = (n) => String(n).padStart(2, '0'); // local time, as the user reads it
      const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
      const file = path.join(dir, `image-${stamp}-${crypto.randomBytes(3).toString('hex')}.${EXT[type]}`);
      await fsp.writeFile(file, req.body, { mode: 0o600, flag: 'wx' });
      pruneSaved(dir).catch(() => {});
      res.json({ text: file });
    } catch (e) {
      console.error('image save:', e.message);
      res.status(500).json({ error: String(e.message || e).slice(0, 300) });
    }
  });

  r.post('/ocr', express.raw({ type: () => true, limit: MAX_BYTES }), async (req, res) => {
    if (!ocr.available()) return res.status(501).json({ error: 'OCR is not installed on this server (see the README).' });
    if (!Buffer.isBuffer(req.body) || !sniff(req.body)) return res.status(400).json({ error: 'That is not an image (PNG, JPEG, GIF, WebP or BMP).' });
    if (ocrWaiting >= MAX_OCR_WAITING) return res.status(429).json({ error: 'Other images are being read. Try again in a moment.' });
    const format = req.query.format === 'markdown' ? 'markdown' : 'text';
    ocrWaiting++;
    let gone = false;
    res.on('close', () => { if (!res.writableEnded) gone = true; }); // the page gave up: skip it when its turn comes
    try {
      const text = await ocr.run({ image: req.body.toString('base64'), format }, 'OCR took too long.', () => gone);
      res.json({ text });
    } catch (e) {
      if (gone) return;
      console.error('ocr:', e.message);
      res.status(500).json({ error: String(e.message || e).slice(0, 300) });
    } finally {
      ocrWaiting--;
    }
  });

  r.post('/ask', express.json({ limit: Math.ceil(MAX_BYTES * 1.4) + MAX_PROMPT * 4 }), async (req, res) => {
    if (!KEY) return res.status(501).json({ error: 'No OpenRouter key on this server (OPENROUTER_API_KEY, see the README).' });
    const body = req.body || {};
    const prompt = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt.trim() : PROMPT;
    if (prompt.length > MAX_PROMPT) return res.status(400).json({ error: `The prompt is too long (at most ${MAX_PROMPT} characters).` });
    const img = typeof body.image === 'string' ? Buffer.from(body.image, 'base64') : null;
    if (!img || img.length > MAX_BYTES) return res.status(400).json({ error: 'No image received, or it is larger than 20 MB.' });
    const type = sniff(img);
    if (!ASKABLE.has(type)) return res.status(400).json({ error: 'The model takes PNG, JPEG, GIF or WebP images.' });
    if (asking >= MAX_ASKS) return res.status(429).json({ error: 'Another image is being answered. Try again in a moment.' });
    if (!allowAsk(String(req.session.email || ''))) return res.status(429).json({ error: `At most ${ASKS_PER_MIN} images a minute. Try again in a moment.` });

    asking++;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ASK_MS);
    res.on('close', () => { if (!res.writableEnded) ctl.abort(); }); // the page gave up: stop paying for it
    try {
      const reply = await fetch(API, {
        method: 'POST',
        signal: ctl.signal,
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', 'X-Title': 'Agent Warehouse' },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: MAX_TOKENS,
          messages: [{ role: 'user', content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: `data:${type};base64,${img.toString('base64')}` } },
          ] }],
        }),
      });
      let data = null;
      try { data = await reply.json(); } catch { /* not JSON */ }
      if (!reply.ok || !data || data.error) {
        const why = (data && data.error && (data.error.message || data.error.code)) || `HTTP ${reply.status}`;
        console.error('image ask:', reply.status, String(why).slice(0, 300));
        return res.status(502).json({ error: `OpenRouter: ${String(why).slice(0, 300)}` });
      }
      const text = answerOf(data);
      if (!text.trim()) return res.status(502).json({ error: 'The model gave an empty answer.' });
      res.json({ text, model: data.model || MODEL });
    } catch (e) {
      const why = ctl.signal.aborted ? 'The model took too long to answer.' : String(e.message || e).slice(0, 300);
      if (!res.headersSent && !res.destroyed) res.status(504).json({ error: why });
    } finally {
      clearTimeout(timer);
      asking--;
    }
  });
  return r;
}

module.exports = { router, sniff };
