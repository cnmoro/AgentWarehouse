'use strict';
// Where things are. Everything the MCP server needs lives in <DATA_DIR>/mcp/ of the Agent Warehouse instance it serves:
// config.json (how to reach that instance), tokens.json (who may call), tls/ and audit.log.
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..'); // the Agent Warehouse repository

function mcpDir(dataDir) {
  return path.join(path.resolve(dataDir), 'mcp');
}

function load(dataDir) {
  const file = path.join(mcpDir(dataDir), 'config.json');
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`Not set up yet: ${file} is missing. Run: node mcp/bin/aw-mcp.js setup --data-dir ${dataDir}`);
    throw new Error(`Cannot read ${file}: ${err.message}`);
  }
  for (const k of ['url', 'account', 'owner', 'port']) if (!cfg[k]) throw new Error(`${file} has no "${k}".`);
  return { ...cfg, dataDir: path.resolve(dataDir), dir: mcpDir(dataDir) };
}

const isPrivate = (a) => /^10\./.test(a) || /^192\.168\./.test(a) || /^172\.(1[6-9]|2\d|3[01])\./.test(a);
// Interfaces that only lead to containers and virtual machines on this computer.
// Bridges of containers and virtual machines, and tunnels of VPNs: not the local network.
const VIRTUAL = /^(docker|br-|veth|virbr|vmnet|vboxnet|cni|flannel|podman|lxc|lxd|zt|tun|tap|wg|ppp|utun|ipsec|nordlynx|proton|forti|vpn|tailscale)/;

function tailscaleIp() {
  try {
    return execFileSync('tailscale', ['ip', '-4'], { encoding: 'utf8', timeout: 5000 }).trim().split('\n')[0] || null;
  } catch {
    return null;
  }
}

function lanIps() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (VIRTUAL.test(name)) continue;
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal && isPrivate(i.address)) out.push(i.address);
  }
  return out;
}

// "loopback", "lan" and "tailscale" stand for whatever those addresses are now; anything else is an address as written.
function resolveListen(list) {
  const out = [];
  for (const item of list) {
    if (item === 'loopback') out.push('127.0.0.1');
    else if (item === 'lan') out.push(...lanIps());
    else if (item === 'tailscale') out.push(...[tailscaleIp()].filter(Boolean));
    else if (net.isIP(item)) out.push(item);
    else throw new Error(`"listen" has "${item}": use loopback, lan, tailscale or an IP address.`);
  }
  return [...new Set(out)];
}

const isLoopback = (a) => /^127\./.test(a) || a === '::1';

module.exports = { ROOT, mcpDir, load, resolveListen, lanIps, tailscaleIp, isLoopback };
