'use strict';
// Saved SSH connections, and the files and git repositories of the computer (the server's Files panel).
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../../../lib/ssh');
const { z, json, cut, AwError } = require('./common');
const { shellReady } = require('./sessions');

const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9._:-]*[A-Za-z0-9])?$/;
const USER_RE = /^[A-Za-z0-9_][A-Za-z0-9._@\\-]*$/;
const GIT_ACTIONS = ['status', 'diff', 'branches', 'stage', 'unstage', 'discard', 'commit', 'push', 'pull', 'fetch', 'sync', 'checkout', 'createBranch', 'stash', 'stashPop', 'undoCommit'];

const visible = (p) => ({
  id: p.id, name: p.name, host: p.host, port: p.port, username: p.username,
  hasPassword: !!p.password, keyName: p.keyName || null, hasPassphrase: !!p.passphrase, lastUsed: p.lastUsed ? new Date(p.lastUsed).toISOString() : null,
});

function register(tool, ctx) {
  // The connections are each user's own; these are the owner's, the ones the page shows them.
  const store = new Store(ctx.cfg.dataDir);
  const mine = () => store.all().filter((p) => p.owner === ctx.cfg.owner);
  const find = (wanted) => {
    const list = mine();
    const w = wanted.toLowerCase();
    const hit = list.find((p) => p.id === wanted) || list.find((p) => p.name.toLowerCase() === w);
    if (!hit) throw new AwError(`No saved SSH connection "${wanted}". There is: ${list.map((p) => p.name).join(', ') || 'none'}.`);
    return hit;
  };

  tool('ssh_list', {
    title: 'Saved SSH connections',
    description: 'The saved SSH connections. Passwords and keys are never shown.',
    inputSchema: z.object({}),
  }, async () => json(mine().map(visible)));

  tool('ssh_save', {
    write: true,
    title: 'Save an SSH connection',
    description: 'Creates a saved SSH connection, or changes one (pass `id`). The password is stored encrypted and cannot be read back.',
    inputSchema: z.object({
      id: z.string().optional().describe('Id or name of the connection to change'),
      name: z.string().max(60).optional(),
      host: z.string().max(253).optional(),
      port: z.number().int().min(1).max(65535).optional(),
      username: z.string().max(128).optional(),
      password: z.string().max(1000).optional().describe('Empty string removes it'),
      key_file: z.string().optional().describe('Path of a private key file on this computer to use (unencrypted OpenSSH or PEM)'),
    }),
  }, async (a) => {
    if (a.host !== undefined && !HOST_RE.test(a.host)) throw new AwError('That host name or address is not valid.');
    if (a.username !== undefined && !USER_RE.test(a.username)) throw new AwError('That user name is not valid.');
    const old = a.id ? find(a.id) : null;
    if (!old && (!a.host || !a.username)) throw new AwError('A new connection needs `host` and `username`.');
    let key = null;
    if (a.key_file) {
      const file = a.key_file.replace(/^~(?=\/)/, os.homedir());
      key = fs.readFileSync(file, 'utf8');
      if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(key) || key.length > 64 * 1024) throw new AwError(`${file} is not a private key (PuTTY keys can be added on the page).`);
      if (!key.endsWith('\n')) key += '\n';
    }
    const now = Date.now();
    const apply = (p) => {
      for (const k of ['name', 'host', 'port', 'username']) if (a[k] !== undefined) p[k] = a[k];
      p.port ||= 22;
      p.name ||= `${p.username}@${p.host}`;
      if (a.password === '') delete p.password;
      else if (a.password !== undefined) p.password = store.seal(a.password);
      if (key) {
        fs.mkdirSync(store.keysDir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(store.keyPath(p.id), key, { mode: 0o600 });
        p.keyName = path.basename(a.key_file).slice(0, 120);
        p.keyEncrypted = false;
        delete p.passphrase;
        delete p.keyFingerprint;
      }
      p.updated = now;
      return p;
    };
    if (old) return json(visible(store.update(old.id, apply)));
    const all = store.all();
    const p = apply({ id: crypto.randomBytes(8).toString('hex'), owner: ctx.cfg.owner, created: now });
    store.save([...all, p]);
    return json(visible(p));
  });

  tool('ssh_delete', {
    write: true,
    destructive: true,
    title: 'Delete a saved SSH connection',
    description: 'Removes a saved connection and its stored password and key.',
    inputSchema: z.object({ id: z.string(), confirm: z.literal(true) }),
  }, async ({ id }) => {
    const p = find(id);
    store.save(store.all().filter((x) => x.id !== p.id));
    fs.rmSync(store.keyPath(p.id), { force: true });
    return `Deleted "${p.name}".`;
  });

  tool('ssh_connect', {
    write: true,
    title: 'Open a saved SSH connection',
    description: 'Opens a new session connected to a saved SSH host. Work in it with run_command, read_screen and send_keys.',
    inputSchema: z.object({ id: z.string().describe('Id or name of the saved connection') }),
  }, async ({ id }) => ctx.aw.use(async () => {
    const p = find(id);
    const tab = await ctx.aw.create({ name: p.name });
    await ctx.aw.change({ t: 'resize', id: tab, cols: 140, rows: 40 });
    await shellReady(ctx, tab);
    ctx.aw.send({ t: 'in', id: tab, d: `wt-ssh ${p.id}\r` });
    store.update(p.id, (x) => { x.lastUsed = Date.now(); return x; });
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const shown = await ctx.aw.withScreen(tab, (term) => ctx.screen.lastLines(term, 20));
    return `Session "${p.name}" (tab ${tab}):\n---\n${shown}`;
  }));

  tool('list_directory', {
    title: 'List a folder',
    description: 'Files and folders of a directory of the computer.',
    inputSchema: z.object({ path: z.string().describe('Absolute, or starting with ~') }),
  }, async ({ path: dir }) => {
    const r = await ctx.aw.request('GET', '/api/files/list', { query: { path: dir } });
    const entries = r.entries.sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || a.name.localeCompare(b.name))
      .map((e) => `${e.type === 'dir' ? `${e.name}/` : e.name}${e.type === 'file' ? `  ${e.size} B` : ''}  ${e.mtime ? new Date(e.mtime).toISOString().slice(0, 16) : ''}`);
    return cut(`${r.path} (${entries.length} entries${r.truncated ? ', truncated' : ''})\n${entries.join('\n')}`, 40_000);
  });

  tool('read_file', {
    title: 'Read a text file',
    description: 'The content of a text file of the computer (up to the first 2 MB), optionally only some lines.',
    inputSchema: z.object({
      path: z.string(),
      from_line: z.number().int().min(1).optional(),
      lines: z.number().int().min(1).max(5000).optional(),
    }),
  }, async ({ path: file, from_line: from = 1, lines }) => {
    const r = await ctx.aw.request('GET', '/api/files/read', { query: { path: file } });
    if (r.binary) return `${r.path || file} is a binary file (${r.size} bytes).`;
    const all = String(r.text).split('\n');
    const part = all.slice(from - 1, lines ? from - 1 + lines : undefined).join('\n');
    return `${file} · lines ${from}-${lines ? Math.min(all.length, from - 1 + lines) : all.length} of ${all.length}${r.truncated ? ' (file cut at the preview limit)' : ''}\n---\n${cut(part, 60_000)}`;
  });

  tool('write_file', {
    write: true,
    destructive: true,
    title: 'Write a text file',
    description: 'Creates a text file, or replaces one (overwrite must be true then). The parent folder must exist.',
    inputSchema: z.object({ path: z.string(), content: z.string().max(4_000_000), overwrite: z.boolean().optional() }),
  }, async ({ path: file, content, overwrite }) => {
    const full = file.replace(/^~(?=\/)/, os.homedir());
    if (!path.isAbsolute(full)) throw new AwError('Use an absolute path, or one starting with ~.');
    const exists = fs.existsSync(full);
    if (exists && !overwrite) throw new AwError(`${full} exists. Pass overwrite: true to replace it.`);
    if (!exists) await ctx.aw.request('POST', '/api/files/mkfile', { body: { dir: path.dirname(full), name: path.basename(full) } });
    await ctx.aw.request('PUT', '/api/files/write', { body: { path: full, content, force: true } });
    return `${exists ? 'Replaced' : 'Created'} ${full}.`;
  });

  tool('manage_files', {
    write: true,
    destructive: true,
    title: 'Make folders, move, copy, rename, delete',
    description: 'mkdir (path), rename (path, new_name), move or copy (paths, to), delete (paths; goes to the trash where the system has one).',
    inputSchema: z.object({
      action: z.enum(['mkdir', 'rename', 'move', 'copy', 'delete']),
      path: z.string().optional(),
      paths: z.array(z.string()).max(200).optional(),
      to: z.string().optional(),
      new_name: z.string().optional(),
      confirm: z.boolean().optional().describe('Required (true) for delete'),
    }),
  }, async (a) => {
    const need = (cond, what) => { if (!cond) throw new AwError(`"${a.action}" needs ${what}.`); };
    let r;
    if (a.action === 'mkdir') {
      need(a.path, '`path`');
      const full = a.path.replace(/^~(?=\/)/, os.homedir());
      r = await ctx.aw.request('POST', '/api/files/mkdir', { body: { dir: path.dirname(full), name: path.basename(full) } });
    } else if (a.action === 'rename') {
      need(a.path && a.new_name, '`path` and `new_name`');
      r = await ctx.aw.request('POST', '/api/files/rename', { body: { path: a.path, name: a.new_name } });
    } else if (a.action === 'delete') {
      need(a.paths?.length && a.confirm === true, '`paths` and confirm: true');
      r = await ctx.aw.request('POST', '/api/files/delete', { body: { paths: a.paths } });
    } else {
      need(a.paths?.length && a.to, '`paths` and `to`');
      r = await ctx.aw.request('POST', '/api/files/transfer', { body: { op: a.action, paths: a.paths, to: a.to } });
    }
    return json(r);
  });

  tool('git', {
    write: true,
    title: 'Git in a repository',
    description: 'status, diff (of one file) and branches to look; stage, unstage, discard, commit, push, pull, fetch, sync, checkout, createBranch, stash, stashPop, undoCommit to change. Ask the user before discarding or pushing.',
    inputSchema: z.object({
      path: z.string().describe('A folder of the repository'),
      action: z.enum(GIT_ACTIONS),
      file: z.string().optional().describe('diff: the file, relative to the repository'),
      staged: z.boolean().optional(),
      paths: z.array(z.string()).max(500).optional(),
      all: z.boolean().optional(),
      message: z.string().max(10_000).optional(),
      branch: z.string().max(200).optional(),
    }),
  }, async (a) => {
    const st = await ctx.aw.request('GET', '/api/files/git/status', { query: { path: a.path } });
    if (st.repo === null) throw new AwError(`${a.path} is not in a git repository.`);
    if (a.action === 'status') return cut(json(st), 40_000);
    const { repo } = st;
    if (a.action === 'branches') return json(await ctx.aw.request('GET', '/api/files/git/branches', { query: { repo } }));
    if (a.action === 'diff') {
      if (!a.file) throw new AwError('diff needs `file` (see status).');
      return cut(json(await ctx.aw.request('GET', '/api/files/git/diff', { query: { repo, path: a.file, side: a.staged ? 'staged' : 'worktree' } })), 60_000);
    }
    const r = await ctx.aw.request('POST', '/api/files/git/action', { body: { repo, action: a.action, paths: a.paths, all: a.all, message: a.message, branch: a.branch } });
    return cut(json(r), 20_000);
  });
}

module.exports = { register };
