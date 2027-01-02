'use strict';
// Asked by the supervisor's Antigravity before each tool: `node agy-gate.js <MCP server|-> <attachments folder|->`.
// The call comes on stdin; the decision goes out. Only the tools of that MCP server, and reading a file of that folder.
const fs = require('fs');
const path = require('path');

function decide(call, server, uploads) {
  const name = String(call?.name || '');
  const args = call?.args || {};
  // agy passes some arguments as JSON text inside the JSON.
  const plain = (v) => { try { const p = JSON.parse(v); return typeof p === 'string' ? p : v; } catch { return v; } };
  if (server !== '-') {
    if (name.startsWith(`mcp_${server}_`)) return true;
    if (name === 'call_mcp_tool' && plain(args.ServerName) === server) return true;
  }
  if (uploads !== '-' && (name === 'read_file' || name === 'view_file')) {
    const file = plain(args.Path ?? args.AbsolutePath);
    if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
    try { return path.dirname(fs.realpathSync(file)) === fs.realpathSync(uploads); } catch { return false; }
  }
  return false;
}

if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { input += d; });
  process.stdin.on('end', () => {
    let allowed = false;
    try { allowed = decide(JSON.parse(input).toolCall, process.argv[2] || '-', process.argv[3] || '-'); } catch { /* refused */ }
    process.stdout.write(JSON.stringify(allowed ? { decision: 'auto_approve' } : { decision: 'deny', reason: 'Only the Agent Warehouse tools are available here.' }));
  });
}

module.exports = { decide };
