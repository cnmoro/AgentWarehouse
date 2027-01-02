'use strict';
// The programs that can be the supervisor: where they are, and whether they are signed in. No dependencies, so
// the web terminal can ask before the MCP server's packages are installed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const HARNESSES = {
  claude: {
    name: 'Claude Code',
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    login: 'claude auth login',
    models: ['sonnet', 'opus', 'haiku'],
  },
  codex: {
    name: 'Codex',
    install: 'npm install -g @openai/codex',
    login: 'codex login',
    models: [],
  },
  opencode: {
    name: 'OpenCode',
    install: 'curl -fsSL https://opencode.ai/install | bash',
    login: 'opencode auth login',
    models: [],
  },
  agy: {
    name: 'Antigravity',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    login: 'agy login',
    models: ['gemini-4-carbon-medium', 'gemini-4-hydrogen-low', 'gemini-4-neon-medium', 'claude-sonnet-5-5-medium'],
  },
};

const sh = (file, args, opts = {}) => new Promise((resolve) => {
  execFile(file, args, { timeout: 20_000, maxBuffer: 1024 * 1024, ...opts }, (err, stdout, stderr) => resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr) }));
});

// A service does not have the PATH the user's shell builds (~/.local/bin, ~/.opencode/bin, nvm...): ask the shell.
let shellPath = null;
async function userPath(env = process.env) {
  if (shellPath) return shellPath;
  const r = await sh('/bin/bash', ['-ilc', 'printf "\\nAWPATH=%s\\n" "$PATH"'], { env: { ...env, HISTFILE: '/dev/null' } });
  const found = /\nAWPATH=(.*)\n/.exec(r.stdout)?.[1];
  const extra = ['.local/bin', '.opencode/bin', '.npm-global/bin', '.npm/bin', '.bun/bin', '.cargo/bin'].map((d) => path.join(os.homedir(), d));
  shellPath = [...new Set([...(found || env.PATH || '').split(':'), path.dirname(process.execPath), ...extra, '/usr/local/bin', '/usr/bin', '/bin'])].filter(Boolean).join(':');
  return shellPath;
}

function find(name, PATH) {
  for (const dir of PATH.split(':')) {
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch { /* not there */ }
  }
  return null;
}

// What the user chose for Codex: the model and effort, and whether it talks to a provider of their own (then their
// settings are needed, and there is no sign-in to check).
function codexConfig(env = process.env) {
  const home = env.CODEX_HOME || path.join(env.HOME || os.homedir(), '.codex');
  try {
    const top = fs.readFileSync(path.join(home, 'config.toml'), 'utf8').split(/^\s*\[/m)[0];
    const get = (key) => new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, 'm').exec(top)?.[1];
    const servers = [...new Set([...fs.readFileSync(path.join(home, 'config.toml'), 'utf8').matchAll(/^\s*\[mcp_servers\.([\w-]+)/gm)].map((m) => m[1]))];
    return { model: get('model'), effort: get('model_reasoning_effort'), provider: get('model_provider'), servers };
  } catch {
    return {};
  }
}

// The MCP servers of the user's own OpenCode settings, which the supervisor's does without.
function opencodeServers(env = process.env) {
  const dir = path.join(env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config'), 'opencode');
  const names = [];
  for (const file of ['config.json', 'opencode.json', 'opencode.jsonc']) {
    try {
      // Comments and trailing commas are allowed there; strings are left as they are.
      const text = fs.readFileSync(path.join(dir, file), 'utf8')
        .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, s) => s || '').replace(/,(\s*[}\]])/g, '$1');
      names.push(...Object.keys(JSON.parse(text).mcp || {}));
    } catch { /* none */ }
  }
  return [...new Set(names)];
}

async function signedIn(id, bin, env) {
  if (id === 'claude') {
    const r = await sh(bin, ['auth', 'status'], { env });
    try { return JSON.parse(r.stdout).loggedIn === true; } catch { return r.ok; }
  }
  if (id === 'codex') return (codexConfig(env).provider || 'openai') !== 'openai' || (await sh(bin, ['login', 'status'], { env })).ok;
  if (id === 'agy') return (await sh(bin, ['--no-server', '--log-file', '/dev/null', 'login', '--status'], { env })).ok;
  return true; // OpenCode comes with models that need no account
}

let cache = null;
// { id: { name, installed, path, version, signedIn, install, login, models } }
async function detect({ fresh = false } = {}) {
  if (cache && !fresh && Date.now() - cache.at < 60_000) return cache.list;
  if (fresh) shellPath = null;
  const PATH = await userPath();
  const env = { ...process.env, PATH };
  const list = {};
  await Promise.all(Object.entries(HARNESSES).map(async ([id, h]) => {
    const bin = find(id, PATH);
    list[id] = { id, ...h, installed: !!bin, path: bin, version: null, signedIn: false };
    if (!bin) return;
    const [v, ok] = await Promise.all([sh(bin, ['--version'], { env }), signedIn(id, bin, env)]);
    list[id].version = /\d+\.\d+(\.\d+)?/.exec(v.stdout)?.[0] || null;
    list[id].signedIn = ok;
  }));
  const ordered = Object.fromEntries(Object.keys(HARNESSES).map((id) => [id, list[id]]));
  cache = { at: Date.now(), list: ordered };
  return ordered;
}

module.exports = { HARNESSES, detect, userPath, find, codexConfig, opencodeServers };
