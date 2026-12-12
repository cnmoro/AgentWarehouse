'use strict';
// Read-only bridge from an old agents.txt into the legacy room. The file is never written. The import position (byte
// offset) is kept in the meta table, so each run only brings new lines. Lines that do not start with
// "[date] TAG:" continue the previous message.
const fs = require('fs');
const path = require('path');
const { t } = require('./i18n');

const HEADER = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)(?: ([+-]\d{2}(?::?\d{2})?))?\] ([A-Za-z0-9_-]+)(?: \([^)]*\))?: ?(.*)$/;

function parseTs(ts, tz) {
  const full = ts.split(':').length === 3 ? ts : `${ts}:00`;
  let z = (tz || '-03').replace(':', '');
  if (z.length === 3) z += '00';
  return `${full.replace(' ', 'T')}${z.slice(0, 3)}:${z.slice(3)}`;
}

function* parse(text) {
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const m = HEADER.exec(line);
    if (m) {
      if (cur) yield cur;
      cur = { tag: m[3], created_at: parseTs(m[1], m[2]), body: m[4] };
    } else if (line.trim()) {
      if (!cur) cur = { tag: 'desconhecido', created_at: null, body: line };
      else cur.body += `\n${line}`;
    }
  }
  if (cur) yield cur;
}

function importFile(store, file, lang = 'en', roomName = 'legacy') {
  let room = store.roomByName(roomName) || store.one("SELECT * FROM rooms WHERE kind='legacy' ORDER BY id LIMIT 1");
  if (!room) room = store.createRoom(roomName, t(lang, 'legacy_title'), t(lang, 'legacy_desc', { path: file }), 'legacy', null);
  let real = file;
  try { real = fs.realpathSync(file); } catch { return []; }
  const key = `legacy_offset:${real}`;
  let offset = Number(store.getMeta(key, 0)) || 0;
  let size;
  try { size = fs.statSync(file).size; } catch { return []; }
  if (size < offset) offset = 0; // truncated or recreated
  if (size === offset) return [];
  const fd = fs.openSync(file, 'r');
  const chunk = Buffer.alloc(size - offset);
  try { fs.readSync(fd, chunk, 0, chunk.length, offset); } finally { fs.closeSync(fd); }
  const cut = chunk.lastIndexOf(0x0a) + 1;
  if (!cut) return [];
  const created = [];
  let lastTag = store.getMeta(`${key}:last_tag`, 'desconhecido');
  for (const item of parse(chunk.subarray(0, cut).toString('utf8'))) {
    const tag = item.tag !== 'desconhecido' ? item.tag : lastTag;
    const author = store.legacyAgent(tag);
    const { msg } = store.post(room.id, author, item.body, { kind: 'legacy', meta: { source: path.basename(file) }, notify: false, createdAt: item.created_at });
    created.push(msg);
    lastTag = tag;
  }
  store.setMeta(key, offset + cut);
  store.setMeta(`${key}:last_tag`, lastTag);
  return created;
}

module.exports = { importFile, parse };
