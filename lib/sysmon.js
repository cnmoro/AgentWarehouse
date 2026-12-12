'use strict';
// What the machine that hosts the web terminal is doing: CPU (with time waiting on disks), memory and swap,
// each disk's space and traffic, network traffic, temperatures, the GPU and the processes using the most.
// Read from /proc and /sys (and nvidia-smi when there is one) every few seconds, only while a page is open.
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');

const SAMPLE_MS = 2000;
const PROC_EVERY = 2;   // the process table every 2nd sample (it is the costly part)
const GPU_EVERY = 3;
const TEMP_MS = 30 * 1000; // temperatures change slowly
const SLOW_MS = 10 * 1000; // when the pages only show the small pill (or the panel folded)
const HISTORY = 60;     // samples kept for the small graphs (2 minutes)
const SECTOR = 512;

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const round1 = (n) => Math.round(n * 10) / 10;

function cpuTimes() {
  const line = read('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  const [user, nice, system, idle, iowait = 0, irq = 0, softirq = 0, steal = 0] = line;
  return { busy: user + nice + system + irq + softirq + steal, iowait, total: user + nice + system + idle + iowait + irq + softirq + steal };
}

function memory() {
  const m = {};
  for (const l of read('/proc/meminfo').split('\n')) {
    const [k, v] = l.split(':');
    if (v) m[k] = parseInt(v, 10) * 1024;
  }
  return {
    total: m.MemTotal || 0, available: m.MemAvailable || 0, cached: (m.Cached || 0) + (m.Buffers || 0),
    swapTotal: m.SwapTotal || 0, swapUsed: (m.SwapTotal || 0) - (m.SwapFree || 0),
  };
}

// Mounted block devices, once per sample (mounts come and go), with their space.
function mounts() {
  const out = [];
  const seen = new Set();
  for (const l of read('/proc/mounts').split('\n')) {
    const [dev, mnt, type] = l.split(' ');
    if (!/^\/dev\/(sd|nvme|vd|hd|md|mapper|mmcblk)/.test(dev || '') || seen.has(dev)) continue;
    if (mnt === '/boot/efi' || mnt.startsWith('/boot') || mnt.startsWith('/snap')) continue;
    seen.add(dev);
    const m = mnt.replace(/\\040/g, ' ');
    try {
      const s = fs.statfsSync(m);
      out.push({ dev: dev.replace('/dev/', '').replace('mapper/', ''), mount: m, type, total: s.blocks * s.bsize, free: s.bavail * s.bsize });
    } catch { /* gone */ }
  }
  return out;
}

function diskStats() {
  const out = {};
  for (const l of read('/proc/diskstats').split('\n')) {
    const f = l.trim().split(/\s+/);
    if (f.length < 14) continue;
    out[f[2]] = { rd: Number(f[5]) * SECTOR, wr: Number(f[9]) * SECTOR, busy: Number(f[12]) };
  }
  return out;
}

// The real network cards plus VPNs; not Docker's bridges and pairs.
function netStats() {
  const out = {};
  for (const l of read('/proc/net/dev').split('\n').slice(2)) {
    const [name, rest] = l.split(':');
    if (!rest) continue;
    const n = name.trim();
    const physical = fs.existsSync(`/sys/class/net/${n}/device`);
    if (!physical && !/^(tailscale|wg|tun|ppp|tap)/.test(n)) continue;
    const f = rest.trim().split(/\s+/).map(Number);
    out[n] = { rx: f[0], tx: f[8], vpn: !physical };
  }
  return out;
}

// Asynchronous: some sensors (an NVMe's) take hundreds of milliseconds to answer, and the server must not wait.
async function temps() {
  const out = {};
  const rd = (f) => fs.promises.readFile(f, 'utf8').catch(() => '');
  let dirs = [];
  try { dirs = await fs.promises.readdir('/sys/class/hwmon'); } catch { return out; }
  for (const d of dirs) {
    const base = `/sys/class/hwmon/${d}`;
    const name = (await rd(`${base}/name`)).trim();
    if (!/^(k10temp|coretemp|zenpower|cpu_thermal|nvme)$/.test(name)) continue;
    const t = parseInt(await rd(`${base}/temp1_input`), 10);
    if (!Number.isFinite(t)) continue;
    if (/^(k10temp|coretemp|zenpower|cpu_thermal)$/.test(name)) out.cpu = Math.round(t / 1000);
    else if (name === 'nvme' && out.nvme === undefined) out.nvme = Math.round(t / 1000);
  }
  return out;
}

const users = new Map();
function userName(uid) {
  if (!users.size) {
    for (const l of read('/etc/passwd').split('\n')) {
      const f = l.split(':');
      if (f.length > 2) users.set(Number(f[2]), f[0]);
    }
  }
  return users.get(uid) || String(uid);
}

const CLK = 100; // clock ticks per second on Linux
const PAGE = 4096;
// Read without holding up the server: a thousand small reads take tens of milliseconds.
async function processes() {
  const fsp = fs.promises;
  const out = new Map();
  let names = [];
  try { names = (await fsp.readdir('/proc')).filter((p) => /^\d+$/.test(p)); } catch { return out; }
  const one = async (p) => {
    try {
      const [s, st] = await Promise.all([fsp.readFile(`/proc/${p}/stat`, 'utf8'), fsp.stat(`/proc/${p}`)]);
      const i = s.lastIndexOf(')');
      if (i < 0) return;
      const f = s.slice(i + 2).split(' ');
      out.set(Number(p), { comm: s.slice(s.indexOf('(') + 1, i), cpu: Number(f[11]) + Number(f[12]), rss: Number(f[21]) * PAGE, state: f[0], uid: st.uid });
    } catch { /* exited */ }
  };
  for (let i = 0; i < names.length; i += 64) await Promise.all(names.slice(i, i + 64).map(one));
  return out;
}

class SysMon {
  constructor(onData) {
    this.onData = onData;
    this.timer = null;
    this.prev = null;
    this.n = 0;
    this.hist = { cpu: [], io: [], rx: [], tx: [] };
    this.gpu = undefined; // undefined: not asked yet; null: none
    this.top = null;
    this.data = null;
  }

  // How often to sample: 'full' (someone looks at the machine panel) every 2 s, 'slim' (only its pill or its folded
  // title) every 10 s, false not at all (no page, or every page in the background).
  watch(on) {
    const ms = on === 'slim' ? SLOW_MS : on ? SAMPLE_MS : 0;
    if (ms === this.ms) return;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.ms = ms;
    if (!ms) { this.prev = null; return; }
    // A faster rate starts with a sample now (whoever asked for it sees it at once); a slower one waits its turn.
    if (!this.data || ms === SAMPLE_MS) this.sample();
    this.timer = setInterval(() => this.sample(), ms);
    this.timer.unref();
  }

  readTemps() {
    if (this.tempsBusy || Date.now() - (this.tempsAt || 0) < TEMP_MS) return;
    this.tempsBusy = true;
    temps().then((t) => { this.temps = t; this.tempsAt = Date.now(); }, () => {}).finally(() => { this.tempsBusy = false; });
  }

  readGpu() {
    if (this.gpu === null || this.gpuBusy) return;
    this.gpuBusy = true;
    execFile('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw', '--format=csv,noheader,nounits'], { timeout: 4000 }, (err, out) => {
      this.gpuBusy = false;
      if (err) { if (err.code === 'ENOENT') this.gpu = null; return; }
      this.gpu = out.trim().split('\n').filter(Boolean).map((l) => {
        const [name, util, used, total, temp, power] = l.split(',').map((s) => s.trim());
        return { name: name.replace(/^NVIDIA (GeForce )?/, ''), util: Number(util), memUsed: Number(used) * 1048576, memTotal: Number(total) * 1048576, temp: Number(temp), power: Number(power) || null };
      });
    });
  }

  // The busiest processes, kept for the next samples to send.
  async readProcesses() {
    if (this.procsBusy) return;
    this.procsBusy = true;
    try {
      const now = Date.now();
      const procs = await processes();
      if (this.procs) {
        const dt = (now - this.procsAt) / 1000;
        const list = [];
        for (const [pid, p] of procs) {
          const q = this.procs.get(pid);
          const c = q ? ((p.cpu - q.cpu) / CLK / dt) * 100 : 0;
          list.push({ pid, name: p.comm, user: userName(p.uid), cpu: round1(Math.max(0, c)), rss: p.rss, disk: p.state === 'D' });
        }
        const byCpu = [...list].sort((a, b) => b.cpu - a.cpu).slice(0, 5).filter((p) => p.cpu >= 1);
        const byMem = [...list].sort((a, b) => b.rss - a.rss).slice(0, 5);
        this.top = { cpu: byCpu, mem: byMem, waiting: list.filter((p) => p.disk).length, count: list.length };
      }
      this.procs = procs;
      this.procsAt = now;
    } finally {
      this.procsBusy = false;
    }
  }

  sample() {
    const now = Date.now();
    const cur = { at: now, cpu: cpuTimes(), disks: diskStats(), net: netStats() };
    const prev = this.prev;
    const secs = prev ? (now - prev.at) / 1000 : 0;
    const per = (a, b) => (secs > 0 && b !== undefined ? Math.max(0, (a - b) / secs) : 0);

    let cpu = 0;
    let iowait = 0;
    if (prev) {
      const dt = cur.cpu.total - prev.cpu.total || 1;
      cpu = round1(((cur.cpu.busy - prev.cpu.busy) / dt) * 100);
      iowait = round1(((cur.cpu.iowait - prev.cpu.iowait) / dt) * 100);
    }

    const disks = mounts().map((m) => {
      const a = cur.disks[m.dev];
      const b = prev && prev.disks[m.dev];
      return {
        ...m,
        read: a && b ? per(a.rd, b.rd) : 0,
        write: a && b ? per(a.wr, b.wr) : 0,
        busy: a && b && secs > 0 ? Math.min(100, Math.round(((a.busy - b.busy) / (secs * 1000)) * 100)) : 0,
      };
    });

    const net = Object.entries(cur.net).map(([name, a]) => {
      const b = prev && prev.net[name];
      return { name, vpn: a.vpn, rx: b ? per(a.rx, b.rx) : 0, tx: b ? per(a.tx, b.tx) : 0 };
    });

    if (this.n % PROC_EVERY === 0) this.readProcesses();
    if (this.n % GPU_EVERY === 0) this.readGpu();
    this.readTemps();
    this.n++;
    this.prev = cur;
    if (!prev) return; // rates need two samples

    const push = (k, v) => { const h = this.hist[k]; h.push(Math.round(v * 10) / 10); if (h.length > HISTORY) h.shift(); };
    push('cpu', cpu);
    push('io', iowait);
    push('rx', net.reduce((s, n) => s + (n.vpn ? 0 : n.rx), 0));
    push('tx', net.reduce((s, n) => s + (n.vpn ? 0 : n.tx), 0));

    const [l1, l5, l15] = os.loadavg();
    this.data = {
      at: now,
      host: os.hostname(),
      uptime: os.uptime(),
      cores: os.cpus().length,
      cpu, iowait,
      load: [round1(l1), round1(l5), round1(l15)],
      mem: memory(),
      disks, net,
      temps: this.temps || {},
      gpu: this.gpu || [],
      top: this.top,
      hist: this.hist,
    };
    this.onData(this.data, slim(this.data));
  }
}

// What the pill and the folded panel show: no history, disks, network or processes.
const slim = (d) => ({ at: d.at, host: d.host, uptime: d.uptime, cores: d.cores, cpu: d.cpu, iowait: d.iowait, load: d.load, mem: d.mem, temps: d.temps, slim: true });

module.exports = { SysMon, slim };
