'use strict';
// One turn of the supervisor in each program, without a terminal: a message in, its answer out, the conversation
// resumed by id. Each is cut down to the Agent Warehouse tools: it manages, it does not work on the machine itself.
// Nothing private goes on a command line (other users of the machine can read those): prompts go in on stdin, the
// instructions and the token in files and environment only this user can read.
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { codexConfig, opencodeServers } = require('./harnesses');
const { writeFileAtomic } = require('../../../lib/atomic');

const TOOL_TIMEOUT_S = 600;

const secretFile = (file, content) => {
  writeFileAtomic(file, content);
  fs.chmodSync(file, 0o600);
};

// Runs a program, hands it `input`, and calls `onLine` for each line of JSON it prints.
function stream(bin, args, { cwd, env, input, signal, onLine, timeout = 30 * 60_000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let buf = '';
    let err = '';
    const kill = (sig) => { try { process.kill(-child.pid, sig); } catch { /* gone */ } };
    const stop = () => { kill('SIGTERM'); setTimeout(() => kill('SIGKILL'), 3000).unref(); };
    const timer = setTimeout(stop, timeout);
    signal?.addEventListener('abort', stop, { once: true });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.startsWith('{')) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        try { onLine(msg); } catch (e) { console.error('supervisor output:', e.message); }
      }
    });
    child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve({ code, err: err.trim() });
    });
    child.stdin.on('error', () => { /* it ended before reading */ });
    child.stdin.end(input || '');
  });
}

// ------------------------------------------------------------------ Claude Code

const claude = {
  async run({ bin, env, workspace, system, prompt, images = [], sessionId, model, mcp, signal, onTool }) {
    const systemFile = path.join(workspace, 'system.md');
    const mcpFile = path.join(workspace, 'mcp.json');
    secretFile(systemFile, system);
    secretFile(mcpFile, JSON.stringify({ mcpServers: { aw: { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } } }));
    const content = [{ type: 'text', text: prompt }];
    for (const img of images) content.push({ type: 'image', source: { type: 'base64', media_type: img.type, data: fs.readFileSync(img.path).toString('base64') } });
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--system-prompt-file', systemFile, '--mcp-config', mcpFile, '--strict-mcp-config',
      '--tools', '', '--setting-sources', '', '--disable-slash-commands', '--permission-mode', 'dontAsk', '--allowedTools', 'mcp__aw',
      '--model', model || 'sonnet', ...(sessionId ? ['--resume', sessionId] : [])];
    const out = { text: '', sessionId, contextTokens: 0, error: null };
    const r = await stream(bin, args, {
      cwd: workspace, signal,
      env: { ...env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', MCP_TOOL_TIMEOUT: String(TOOL_TIMEOUT_S * 1000) },
      input: `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`,
      onLine: (m) => {
        if (m.session_id) out.sessionId = m.session_id;
        if (m.type === 'assistant' && !m.parent_tool_use_id) {
          const u = m.message.usage;
          if (u) out.contextTokens = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
          for (const b of m.message.content || []) if (b.type === 'tool_use') onTool(b.name.replace(/^mcp__aw__/, ''), b.input);
        } else if (m.type === 'result') {
          if (m.is_error || m.subtype !== 'success') out.error = m.result || m.errors?.join('; ') || m.subtype;
          else out.text = String(m.result || '');
        }
      },
    });
    if (!out.text && !out.error && !signal?.aborted) out.error = r.err || `claude ended with code ${r.code}`;
    return out;
  },
  close() {},
};

// ------------------------------------------------------------------ Codex

const codex = {
  async run({ bin, env, workspace, system, prompt, images = [], sessionId, model, mcp, signal, onTool }) {
    secretFile(path.join(workspace, 'AGENTS.md'), system);
    const chosen = codexConfig(env);
    const c = (k, v) => ['-c', `${k}=${JSON.stringify(v)}`];
    const args = ['exec', ...(sessionId ? ['resume'] : []), '--json', '--skip-git-repo-check', ...(chosen.provider ? [] : ['--ignore-user-config']), '--web-search', 'disabled',
      ...(mcp ? [...c('mcp_servers.aw.url', mcp.url), ...c('mcp_servers.aw.bearer_token_env_var', 'AW_SUPERVISOR_TOKEN'),
        ...c('mcp_servers.aw.default_tools_approval_mode', 'approve'), ...c('mcp_servers.aw.tool_timeout_sec', TOOL_TIMEOUT_S)] : []),
      // With their own settings in use, their other MCP servers are switched off.
      ...(chosen.provider ? (chosen.servers || []).filter((n) => n !== 'aw').flatMap((n) => ['-c', `mcp_servers.${n}.enabled=false`]) : []),
      ...c('approval_policy', 'never'), ...c('sandbox_mode', 'read-only'),
      ...['shell_tool', 'unified_exec', 'multi_agent', 'goals', 'apps', 'image_generation'].flatMap((f) => ['--disable', f]),
      ...(model || chosen.model ? ['-m', model || chosen.model] : []), ...(chosen.effort ? c('model_reasoning_effort', chosen.effort) : []),
      ...images.map((i) => `--image=${i.path}`), ...(sessionId ? [sessionId] : []), '-'];
    const out = { text: '', sessionId, contextTokens: 0, error: null };
    let calls = 0;
    const r = await stream(bin, args, {
      cwd: workspace, signal, input: prompt, env: { ...env, AW_SUPERVISOR_TOKEN: mcp?.token || '' },
      onLine: (m) => {
        if (m.type === 'thread.started') out.sessionId = m.thread_id;
        else if (m.type === 'item.started' && m.item.type === 'mcp_tool_call') { calls++; onTool(m.item.tool, m.item.arguments); }
        else if (m.type === 'item.completed' && m.item.type === 'agent_message') out.text = m.item.text;
        else if (m.type === 'turn.completed') out.contextTokens = Math.round((m.usage?.input_tokens || 0) / (calls + 1));
        else if (m.type === 'turn.failed') out.error = m.error?.message || 'the turn failed';
        else if (m.type === 'error') out.error = m.message;
      },
    });
    if (!out.text && !out.error && !signal?.aborted) out.error = r.err.split('\n').slice(-4).join('\n') || `codex ended with code ${r.code}`;
    if (out.text) out.error = null; // it recovered
    return out;
  },
  close() {},
};

// ------------------------------------------------------------------ OpenCode

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.unref();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// Tools of OpenCode itself that would let the supervisor work on the machine, not through Agent Warehouse.
const OPENCODE_DENIED = ['bash', 'shell', 'edit', 'write', 'read', 'glob', 'grep', 'webfetch', 'websearch', 'subagent', 'task', 'question', 'skill', 'patch'];

// A server of the supervisor's own, kept running: the user's background service is left alone, and the MCP connection
// is already up when a message arrives (a fresh one connects too late for the first turn).
const opencode = {
  server: null,

  async ensure({ bin, env, workspace, mcp }) {
    const key = JSON.stringify([bin, workspace, mcp?.url, mcp?.token]);
    if (this.server && this.server.key === key && this.server.child.exitCode === null) return this.server;
    this.close();
    const port = await freePort();
    const password = crypto.randomBytes(24).toString('hex');
    const config = {
      mcp: {
        ...Object.fromEntries(opencodeServers(env).map((n) => [n, { enabled: false }])),
        ...(mcp ? { aw: { type: 'remote', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` }, oauth: false, timeout: TOOL_TIMEOUT_S * 1000 } } : {}),
      },
      // Without MCP (consolidating the memory), not even the tool that runs code.
      permission: Object.fromEntries([...OPENCODE_DENIED, ...(mcp ? [] : ['execute'])].map((t) => [t, 'deny'])),
    };
    const serverEnv = { ...env, OPENCODE_PASSWORD: password };
    const child = spawn(bin, ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
      cwd: workspace, env: { ...serverEnv, OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    });
    let said = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { said = (said + d).slice(-2000); });
    const url = `http://127.0.0.1:${port}`;
    this.server = { key, child, url, env: serverEnv };
    const auth = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` };
    const ask = `${url}/api/mcp?${new URLSearchParams({ 'location[directory]': workspace })}`;
    for (let i = 0; i < 100; i++) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (child.exitCode !== null) break;
      try {
        const res = await fetch(ask, { headers: auth, signal: AbortSignal.timeout(5000) });
        const body = await res.json();
        if (mcp ? body.data?.some((s) => s.name === 'aw' && s.status.status === 'connected') : res.ok) return this.server;
      } catch { /* not up yet */ }
    }
    this.close();
    throw new Error(`OpenCode's server did not start${said.trim() ? `: ${said.trim().split('\n').slice(-3).join(' ')}` : ''}`);
  },

  async run(turn) {
    const { bin, workspace, system, prompt, images = [], sessionId, model, signal, onTool } = turn;
    secretFile(path.join(workspace, 'AGENTS.md'), system);
    const server = await this.ensure(turn);
    const args = ['run', '--server', server.url, '--format', 'json', ...(sessionId ? ['--session', sessionId] : []),
      ...(model ? ['--model', model] : []), ...images.flatMap((i) => ['--file', i.path])];
    const out = { text: '', sessionId, contextTokens: 0, error: null };
    // Ending the client does not end what the server is doing: stopping takes the server down too.
    const halt = () => this.close();
    signal?.addEventListener('abort', halt, { once: true });
    const r = await stream(bin, args, {
      cwd: workspace, env: server.env, input: prompt, signal,
      onLine: (m) => {
        if (m.sessionID) out.sessionId = m.sessionID;
        const p = m.part || {};
        if (m.type === 'tool_use') {
          // MCP tools are called from code given to its "execute" tool.
          const names = [...String(p.state?.input?.code || '').matchAll(/tools\.aw(?:\.|\[["'])(\w+)/g)].map((x) => x[1]);
          if (names.length) for (const n of names) onTool(n, {});
          else onTool(p.tool, p.state?.input);
        } else if (m.type === 'text') out.text = p.text;
        else if (m.type === 'step_finish' && p.tokens) out.contextTokens = (p.tokens.input || 0) + (p.tokens.cache?.read || 0) + (p.tokens.cache?.write || 0);
        else if (m.type === 'error') out.error = m.error?.data?.message || m.error?.message || JSON.stringify(m.error || m).slice(0, 300);
      },
    });
    signal?.removeEventListener('abort', halt);
    if (!out.text && !out.error && !signal?.aborted) out.error = r.err.split('\n').slice(-4).join('\n') || `opencode ended with code ${r.code}`;
    return out;
  },

  close() {
    const s = this.server;
    this.server = null;
    if (s && s.child.exitCode === null) { try { process.kill(-s.child.pid, 'SIGTERM'); } catch { /* gone */ } }
  },
};

module.exports = { claude, codex, opencode, stream, secretFile };
