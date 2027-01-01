'use strict';
// AgenticTeams, as the human user: the server's local API for the agents, with the admin token.
const fs = require('fs');
const { AwError } = require('./aw');

class Teams {
  constructor(config) {
    this.config = config; // { url, tokenFile } or undefined when the instance has no Teams
  }

  async request(method, pathname, { query, body } = {}) {
    if (!this.config) throw new AwError('Teams is off in this Agent Warehouse.');
    let token;
    try { token = fs.readFileSync(this.config.tokenFile, 'utf8').trim(); } catch { throw new AwError(`Cannot read the Teams token (${this.config.tokenFile}).`); }
    const qs = query ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''))}` : '';
    let res;
    try {
      res = await fetch(`${this.config.url}/api${pathname}${qs}`, {
        method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      throw new AwError(`Cannot reach Teams at ${this.config.url}: ${err.cause?.code || err.message}`);
    }
    const out = await res.json().catch(() => null);
    if (!res.ok) throw new AwError(`Teams: ${out?.error || res.status}`);
    return out;
  }
}

module.exports = { Teams };
