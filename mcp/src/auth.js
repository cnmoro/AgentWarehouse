'use strict';
// Who may call. Each client has its own token; only its SHA-256 is kept, so the file gives nobody access. A token is
// either "full" or "read" (looks, never changes anything). The file is read again when it changes: revoking a token
// takes effect at once, without a restart.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('../../lib/atomic');

const PREFIX = 'awmcp_';
const digest = (token) => crypto.createHash('sha256').update(token).digest('hex');

class Tokens {
  constructor(dir) {
    this.file = path.join(dir, 'tokens.json');
    this.stamp = '';
    this.list = [];
  }

  all() {
    let st;
    try { st = fs.statSync(this.file); } catch { this.list = []; this.stamp = ''; return this.list; }
    const stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
    if (stamp !== this.stamp) {
      try {
        const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        this.list = Array.isArray(data.tokens) ? data.tokens : [];
      } catch (err) {
        console.error(`Cannot read ${this.file}: ${err.message}. No token is accepted until it is fixed.`);
        this.list = [];
      }
      this.stamp = stamp;
    }
    return this.list;
  }

  save(list) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileAtomic(this.file, JSON.stringify({ tokens: list }, null, 2));
    fs.chmodSync(this.file, 0o600);
    this.stamp = '';
  }

  create(name, { readOnly = false } = {}) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/.test(name)) throw new Error('A token name is up to 40 letters, digits, ".", "_" or "-".');
    const list = this.all();
    if (list.some((t) => t.name === name)) throw new Error(`There is already a token called "${name}". Revoke it first.`);
    const token = PREFIX + crypto.randomBytes(32).toString('base64url');
    this.save([...list, { name, sha256: digest(token), scope: readOnly ? 'read' : 'full', created: new Date().toISOString() }]);
    return token;
  }

  revoke(name) {
    const list = this.all();
    const left = list.filter((t) => t.name !== name);
    if (left.length === list.length) return false;
    this.save(left);
    return true;
  }

  // The token's { name, scope }, or null.
  check(token) {
    if (typeof token !== 'string' || !token.startsWith(PREFIX) || token.length > 200) return null;
    const got = Buffer.from(digest(token), 'hex');
    let found = null;
    for (const t of this.all()) { // every entry is compared, so the time taken says nothing about which matched
      const want = Buffer.from(String(t.sha256), 'hex');
      if (want.length === got.length && crypto.timingSafeEqual(want, got)) found = { name: t.name, scope: t.scope === 'full' ? 'full' : 'read' };
    }
    return found;
  }
}

// Wrong tokens from one address: after `max` within `windowMs`, it is turned away for the rest of the window.
class Throttle {
  constructor({ max = 20, windowMs = 10 * 60_000 } = {}) {
    Object.assign(this, { max, windowMs, byIp: new Map() });
  }

  recent(ip) {
    const now = Date.now();
    const list = (this.byIp.get(ip) || []).filter((t) => now - t < this.windowMs);
    if (list.length) this.byIp.set(ip, list);
    else this.byIp.delete(ip);
    return list;
  }

  blocked(ip) {
    const list = this.recent(ip);
    return list.length >= this.max ? Math.ceil((this.windowMs - (Date.now() - list[0])) / 1000) : 0;
  }

  fail(ip) {
    this.byIp.set(ip, [...this.recent(ip), Date.now()].slice(-this.max));
  }

  ok(ip) {
    this.byIp.delete(ip);
  }
}

module.exports = { Tokens, Throttle, PREFIX };
