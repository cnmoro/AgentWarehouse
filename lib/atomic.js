'use strict';
// Replace a data file so that a crash or power cut leaves either the old
// content or the new one, never an empty file: write a temporary file, flush
// it to disk, rename it over the old one, then flush the folder so the rename
// itself is on disk. (Without the flushes, ext4 can lose the new content after
// a power cut and leave a zero-length file behind.)
const fs = require('fs');
const path = require('path');

let serial = 0;
const tmpName = (file) => `${file}.${process.pid}.${++serial}.tmp`;

function writeFileAtomic(file, text, mode = 0o600) {
  const tmp = tmpName(file);
  const fd = fs.openSync(tmp, 'w', mode);
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  try {
    const dir = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  } catch { /* some file systems cannot flush a folder; the file itself is flushed */ }
}

// The same without holding up the server: the flushes can take seconds when the disk is busy, and the
// server answers nothing while it waits on a synchronous one. `stillWanted()`, asked just before the
// rename, can call the write off (a newer one was started meanwhile); the temporary file is removed then.
async function writeFileAtomicAsync(file, text, mode = 0o600, stillWanted = () => true) {
  const fsp = fs.promises;
  const tmp = tmpName(file);
  const fh = await fsp.open(tmp, 'w', mode);
  try {
    await fh.writeFile(text);
    await fh.sync();
  } finally {
    await fh.close();
  }
  if (!stillWanted()) { await fsp.unlink(tmp).catch(() => {}); return false; }
  await fsp.rename(tmp, file);
  try {
    const dir = await fsp.open(path.dirname(file), 'r');
    try { await dir.sync(); } finally { await dir.close(); }
  } catch { /* some file systems cannot flush a folder; the file itself is flushed */ }
  return true;
}

module.exports = { writeFileAtomic, writeFileAtomicAsync };
