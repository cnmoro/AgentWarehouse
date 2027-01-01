'use strict';
// The key the web terminal and the MCP server share for the supervisor's requests: whoever starts first makes it.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function supervisorKey(dir) {
  const file = path.join(dir, 'supervisor.key');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(file, `${crypto.randomBytes(32).toString('base64url')}\n`, { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  return fs.readFileSync(file, 'utf8').trim();
}

module.exports = { supervisorKey };
