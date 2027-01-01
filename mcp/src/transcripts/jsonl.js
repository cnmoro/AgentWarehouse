'use strict';
// Reading an append-only JSON-lines file from its end, in blocks: a transcript can be hundreds of megabytes, and what
// is wanted is almost always the last few turns. A record keeps its byte offset, which stays valid as the file grows,
// so it serves as the cursor for going further back.
const fs = require('fs');

const BLOCK = 1024 * 1024;
const NEWLINE = 10;

// Calls `visit(record, offset)` for each record before byte `end`, newest first, until it returns false or the start
// of the file is reached. `want(line)` skips, unparsed, the lines that cannot matter (most of a transcript).
function backwards(file, visit, { end = Infinity, want = null } = {}) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return { start: true }; }
  try {
    let pos = Math.min(end, fs.fstatSync(fd).size);
    let carry = Buffer.alloc(0); // the beginning of a line that the block before it ends
    while (pos > 0) {
      const size = Math.min(BLOCK, pos);
      pos -= size;
      const block = Buffer.allocUnsafe(size);
      let got = 0;
      while (got < size) {
        const n = fs.readSync(fd, block, got, size - got, pos + got);
        if (n <= 0) break;
        got += n;
      }
      const data = carry.length ? Buffer.concat([block.subarray(0, got), carry]) : block.subarray(0, got);
      let stop = data.length;
      for (;;) {
        const nl = stop > 0 ? data.lastIndexOf(NEWLINE, stop - 1) : -1;
        if (nl < 0) break;
        if (nl + 1 < stop) {
          const record = parse(data, nl + 1, stop, want);
          if (record !== undefined && visit(record, pos + nl + 1) === false) return { start: false };
        }
        stop = nl;
      }
      carry = Buffer.from(data.subarray(0, stop));
    }
    if (carry.length) {
      const record = parse(carry, 0, carry.length, want);
      if (record !== undefined && visit(record, 0) === false) return { start: false };
    }
    return { start: true };
  } finally {
    fs.closeSync(fd);
  }
}

function parse(buf, from, to, want) {
  const text = buf.toString('utf8', from, to);
  if (want && !want(text)) return undefined;
  try { return JSON.parse(text); } catch { return undefined; } // the last line may still be being written
}

// The records from byte `from` on, oldest first.
function since(file, from, { want = null, max = 32 * BLOCK } = {}) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return []; }
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(Math.min(from, size), size - max);
    const buf = Buffer.alloc(size - start);
    let got = 0;
    while (got < buf.length) {
      const n = fs.readSync(fd, buf, got, buf.length - got, start + got);
      if (n <= 0) break;
      got += n;
    }
    const out = [];
    for (const line of buf.toString('utf8', 0, got).split('\n')) {
      if (!line || (want && !want(line))) continue;
      try { out.push(JSON.parse(line)); } catch { /* cut */ }
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

// Forward over the whole file, line by line, for searching. `visit(line, offset)` returns false to stop.
function scan(file, visit, { from = 0 } = {}) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return; }
  try {
    const block = Buffer.allocUnsafe(BLOCK);
    let pos = from;
    let carry = Buffer.alloc(0);
    for (;;) {
      const n = fs.readSync(fd, block, 0, BLOCK, pos);
      if (n <= 0) break;
      const data = carry.length ? Buffer.concat([carry, block.subarray(0, n)]) : block.subarray(0, n);
      const base = pos - carry.length;
      pos += n;
      let at = 0;
      for (;;) {
        const nl = data.indexOf(NEWLINE, at);
        if (nl < 0) break;
        if (nl > at && visit(data.toString('utf8', at, nl), base + at) === false) return;
        at = nl + 1;
      }
      carry = Buffer.from(data.subarray(at));
    }
  } finally {
    fs.closeSync(fd);
  }
}

function sizeOf(file) {
  try { return fs.statSync(file).size; } catch { return 0; }
}

module.exports = { backwards, since, scan, sizeOf };
