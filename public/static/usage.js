'use strict';
// Usage panel, a small see-through panel that floats over the terminals with two sections:
//  - Machine: CPU (and time spent waiting on disks), memory, GPU, disks, network and the busiest processes of the
//    machine that hosts the web terminal (lib/sysmon.js samples them every 2 s while a page is open);
//  - Plans: the plan limits of Claude Code, Codex, OpenCode and Antigravity on this machine (lib/usage.js, every
//    minute; Antigravity every five).
// Drag it by its title; a section's title folds it; "–" shrinks the panel to a pill (CPU, memory and the highest use
// of each tool), and a click on the pill opens it again. Where it is, what is folded and whether it is shrunk are
// remembered per browser.
(() => {
  const KEY_POS = 'wt.usage.pos';
  const KEY_MODE = 'wt.usage.mode';
  const KEY_FOLDED = 'wt.usage.folded';
  const SHORT = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', agy: 'Antigravity' };

  let el = null;
  let data = null;   // plans
  let sys = null;    // machine
  let plansOn = false;
  let sysOn = false;
  let folded = new Set();
  let mode = null; // 'open' | 'min'
  let tick = 0;

  const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* private mode */ } return null; };

  const level = (m) => {
    if (m.severity === 'critical' || m.percent >= 90) return 'err';
    if (m.severity === 'warning' || m.percent >= 70) return 'warn';
    return 'ok';
  };

  function until(iso) {
    const ms = Date.parse(iso) - Date.now();
    if (!Number.isFinite(ms)) return '';
    if (ms <= 0) return 'now';
    const m = Math.round(ms / 60000);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ${m % 60}m`;
    return `${Math.floor(h / 24)}d ${h % 24}h`;
  }

  function ago(t) {
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    return `${Math.round(s / 60)} min ago`;
  }

  const text = (tag, cls, s) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (s !== undefined) e.textContent = s;
    return e;
  };

  const GB = 1024 ** 3;
  function bytes(n, digits = 1) {
    if (!Number.isFinite(n)) return '—';
    const u = ['B', 'K', 'M', 'G', 'T'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(digits)}${u[i]}`;
  }
  const rate = (n) => (n < 1024 ? '0' : `${bytes(n)}/s`);
  const pctLevel = (p, warn = 70, err = 90) => (p >= err ? 'err' : p >= warn ? 'warn' : 'ok');
  function duration(s) {
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    return d ? `${d}d ${h}h` : `${h}h ${Math.floor((s % 3600) / 60)}m`;
  }

  // A bar row: label, bar, percent, and a short note on the right.
  function meter(label, pct, note, lvl, tip) {
    const r = text('div', `usage-row ${lvl || pctLevel(pct)}`);
    const bar = text('span', 'usage-bar');
    const fill = text('span', 'usage-fill');
    fill.style.width = `${Math.max(0, Math.min(100, pct || 0))}%`;
    bar.append(fill);
    r.append(text('span', 'usage-label', label), bar, text('span', 'usage-pct', pct == null ? '—' : `${Math.round(pct)}%`), text('span', 'usage-reset', note || ''));
    if (tip) r.title = tip;
    return r;
  }

  // The last two minutes as a small line graph; `series` are [values, class] drawn over each other.
  function spark(series, max) {
    const W = 240;
    const H = 26;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.classList.add('usage-spark');
    const top = max || Math.max(1, ...series.flatMap(([v]) => v));
    for (const [v, cls] of series) {
      if (v.length < 2) continue;
      const step = W / 59;
      const x0 = W - (v.length - 1) * step;
      const pts = v.map((y, i) => `${(x0 + i * step).toFixed(1)},${(H - 1 - (Math.min(y, top) / top) * (H - 2)).toFixed(1)}`);
      const area = document.createElementNS(ns, 'path');
      area.setAttribute('d', `M${x0.toFixed(1)},${H} L${pts.join(' L')} L${W},${H} Z`);
      area.setAttribute('class', `area ${cls}`);
      const line = document.createElementNS(ns, 'polyline');
      line.setAttribute('points', pts.join(' '));
      line.setAttribute('class', `line ${cls}`);
      svg.append(area, line);
    }
    return svg;
  }

  // A section with a title that folds it.
  function section(id, title, extra) {
    const sec = text('div', `usage-sec${folded.has(id) ? ' folded' : ''}`);
    const head = text('button', 'usage-sec-head');
    head.type = 'button';
    head.append(text('span', 'usage-caret', folded.has(id) ? '▸' : '▾'), text('span', 'usage-sec-title', title));
    if (extra) head.append(text('span', 'usage-sec-extra', extra));
    head.addEventListener('click', () => {
      if (folded.has(id)) folded.delete(id); else folded.add(id);
      store(KEY_FOLDED, JSON.stringify([...folded]));
      render();
    });
    const inner = text('div', 'usage-sec-body');
    sec.append(head, inner);
    return { sec, inner };
  }

  function renderMachine(body) {
    const s = sys;
    const t = s.temps || {};
    const { sec, inner } = section('machine', s.host || 'Machine', `up ${duration(s.uptime)}${t.cpu ? ` · ${t.cpu}°C` : ''}`);
    body.append(sec);
    if (folded.has('machine')) return;
    // Only the pill's numbers so far (the server sends the rest as soon as it knows the panel is open).
    if (!s.hist) { inner.append(text('div', 'usage-note', 'Loading…')); return; }

    const cpuRow = meter('CPU', s.cpu, `load ${s.load[0]}`, null, `CPU ${s.cpu}% of ${s.cores} cores · load ${s.load.join(' / ')} (1, 5, 15 min)${t.cpu ? ` · ${t.cpu}°C` : ''}`);
    inner.append(cpuRow);
    const waitLvl = pctLevel(s.iowait, 10, 30);
    inner.append(meter('Disk wait', s.iowait, s.top && s.top.waiting ? `${s.top.waiting} proc` : '', waitLvl,
      `Time the CPUs spent idle waiting on disks: ${s.iowait}%${s.top ? `\n${s.top.waiting} processes are waiting on a disk now` : ''}\nHigh values make everything slow, typing included.`));
    inner.append(spark([[s.hist.cpu, 'cpu'], [s.hist.io, 'io']], 100));

    const m = s.mem;
    const used = m.total - m.available;
    inner.append(meter('Memory', (used / m.total) * 100, `${bytes(used, 0)}/${bytes(m.total, 0)}`, null,
      `In use ${bytes(used)} of ${bytes(m.total)} · ${bytes(m.available)} available (${bytes(m.cached)} of it file cache)`));
    if (m.swapTotal) {
      const sp = (m.swapUsed / m.swapTotal) * 100;
      inner.append(meter('Swap', sp, bytes(m.swapUsed, 0), pctLevel(sp, 40, 75), `Swap in use: ${bytes(m.swapUsed)} of ${bytes(m.swapTotal)}`));
    }
    for (const g of s.gpu || []) {
      inner.append(meter('GPU', g.util, `${bytes(g.memUsed, 1)} · ${g.temp}°`, null,
        `${g.name}: ${g.util}% busy · memory ${bytes(g.memUsed)} of ${bytes(g.memTotal)} · ${g.temp}°C${g.power ? ` · ${Math.round(g.power)} W` : ''}`));
    }

    const dk = text('div', 'usage-sub', 'Disks');
    inner.append(dk);
    for (const d of s.disks) {
      const usedPct = d.total ? ((d.total - d.free) / d.total) * 100 : 0;
      const name = d.mount === '/' ? '/' : d.mount.split('/').pop();
      const r = meter(name, usedPct, `${bytes(d.free, 0)} free`, pctLevel(usedPct, 85, 95),
        `${d.mount} (${d.dev}) · ${bytes(d.total - d.free)} used of ${bytes(d.total)} · ${bytes(d.free)} free\nread ${rate(d.read)} · write ${rate(d.write)} · busy ${d.busy}%`);
      inner.append(r);
      if (d.busy >= 5 || d.read + d.write >= 1024 * 1024) {
        inner.append(text('div', `usage-io ${pctLevel(d.busy, 60, 90)}`, `read ${rate(d.read)} · write ${rate(d.write)} · busy ${d.busy}%`));
      }
    }

    const nk = text('div', 'usage-sub', 'Network');
    inner.append(nk);
    for (const n of s.net) {
      const r = text('div', 'usage-net');
      r.append(text('span', 'usage-label', n.name), text('span', 'usage-down', `↓ ${rate(n.rx)}`), text('span', 'usage-up', `↑ ${rate(n.tx)}`));
      r.title = `${n.name}${n.vpn ? ' (VPN)' : ''}: receiving ${rate(n.rx)}, sending ${rate(n.tx)}`;
      inner.append(r);
    }
    inner.append(spark([[s.hist.rx, 'rx'], [s.hist.tx, 'tx']]));

    if (s.top && s.top.cpu.length) {
      inner.append(text('div', 'usage-sub', 'Busiest processes'));
      for (const p of s.top.cpu.slice(0, 4)) {
        const r = text('div', 'usage-proc');
        r.append(text('span', 'usage-proc-name', p.name), text('span', 'usage-proc-user', p.user), text('span', 'usage-proc-cpu', `${Math.round(p.cpu)}%`), text('span', 'usage-proc-mem', bytes(p.rss, 0)));
        r.title = `${p.name} (pid ${p.pid}, ${p.user}): ${p.cpu}% of one core · ${bytes(p.rss)} memory${p.disk ? ' · waiting on a disk' : ''}`;
        inner.append(r);
      }
    }
    if (s.top && s.top.mem.length) {
      const p = s.top.mem[0];
      inner.append(text('div', 'usage-note', `Most memory: ${p.name} (${p.user}) ${bytes(p.rss)}`));
    }
  }

  function renderPlans(body) {
    if (!data.providers.length) return;
    const { sec, inner } = section('plans', 'Plans');
    body.append(sec);
    if (folded.has('plans')) return;
    for (const p of data.providers) {
      const sec = text('div', `usage-prov${p.stale ? ' stale' : ''}`);
      const head = text('div', 'usage-prov-head');
      head.append(text('span', 'usage-prov-name', p.name));
      if (p.plan) head.append(text('span', 'usage-plan', p.plan));
      sec.append(head);
      let group = null;
      for (const m of p.meters) {
        // A tool with limits per family of models names the family above its rows.
        if (m.group && m.group !== group) sec.append(text('div', 'usage-group', (group = m.group)));
        const row = text('div', `usage-row ${level(m)}`);
        row.title = `${p.name}${m.group ? ` · ${m.group}` : ''} · ${m.label}: ${m.percent ?? '?'}% used${m.resetsAt ? `\nResets ${new Date(m.resetsAt).toLocaleString()}` : ''}`;
        const bar = text('span', 'usage-bar');
        const fill = text('span', 'usage-fill');
        fill.style.width = `${m.percent ?? 0}%`;
        bar.append(fill);
        row.append(text('span', 'usage-label', m.label), bar, text('span', 'usage-pct', m.percent == null ? '—' : `${Math.round(m.percent)}%`),
          text('span', 'usage-reset', m.resetsAt ? until(m.resetsAt) : ''));
        sec.append(row);
      }
      if (p.note) sec.append(text('div', 'usage-note', p.note));
      inner.append(sec);
    }
    inner.append(text('div', 'usage-foot', `Updated ${ago(data.at)} · every minute`));
  }

  function renderOpen(body) {
    if (sys) renderMachine(body);
    if (data) renderPlans(body);
  }

  // Shrunk: each tool's highest use, coloured.
  function renderPill(body) {
    if (sys) {
      const used = ((sys.mem.total - sys.mem.available) / sys.mem.total) * 100;
      for (const [name, pct, lvl, tip] of [
        ['CPU', sys.cpu, pctLevel(Math.max(sys.cpu, sys.iowait * 3)), `CPU ${sys.cpu}% · disk wait ${sys.iowait}%`],
        ['RAM', used, pctLevel(used), `Memory ${Math.round(used)}% in use`],
      ]) {
        const item = text('span', `usage-pill-item ${lvl}`);
        item.append(text('span', 'usage-pill-name', name), text('span', 'usage-pill-pct', `${Math.round(pct)}%`));
        item.title = tip;
        body.append(item);
      }
    }
    if (!data) return;
    for (const p of data.providers) {
      const top = p.meters.reduce((a, m) => (a && a.percent >= (m.percent ?? -1) ? a : m), null);
      const item = text('span', `usage-pill-item ${top ? level(top) : 'none'}`);
      item.append(text('span', 'usage-pill-name', SHORT[p.id] || p.name), text('span', 'usage-pill-pct', top && top.percent != null ? `${Math.round(top.percent)}%` : '—'));
      item.title = top ? `${p.name}: ${top.group ? `${top.group} ` : ''}${top.label} ${Math.round(top.percent)}% used` : `${p.name}: ${p.note || 'no data'}`;
      body.append(item);
    }
  }

  // Tells the server what of the machine this page shows, so it samples no more often than needed: everything when
  // the panel is open with its machine section, the few numbers of the pill otherwise, nothing in a background tab.
  let wantSent = null;
  function sendWant(force) {
    if (!sysOn || typeof send !== 'function') return;
    const want = document.hidden ? 'none' : el && !el.hidden && mode === 'open' && !folded.has('machine') ? 'full' : 'slim';
    if (want === wantSent && !force) return;
    wantSent = want;
    send({ t: 'sysWant', want });
  }
  document.addEventListener('visibilitychange', () => { sendWant(); if (!document.hidden) render(); });

  let lastDraw = 0;
  function render() {
    if (!el || (!data && !sys)) return;
    sendWant();
    el.classList.toggle('min', mode === 'min');
    const body = el.querySelector('.usage-body');
    body.textContent = '';
    if (mode === 'min') renderPill(body); else renderOpen(body);
    el.querySelector('.usage-min').title = mode === 'min' ? 'Open' : 'Shrink';
    el.querySelector('.usage-min').textContent = mode === 'min' ? '+' : '–';
    el.hidden = !sys && !(data && data.providers.length);
    keepOnScreen();
    lastDraw = Date.now();
    sendWant();
  }

  function setMode(m) {
    mode = m;
    store(KEY_MODE, m);
    render();
  }

  // Kept inside the window (it may have been placed on a bigger screen).
  function keepOnScreen() {
    if (el.hidden) return;
    const r = el.getBoundingClientRect();
    const x = Math.max(4, Math.min(window.innerWidth - r.width - 4, r.left));
    const y = Math.max(4, Math.min(window.innerHeight - r.height - 4, r.top));
    if (x !== r.left || y !== r.top) place(x, y);
  }
  function place(x, y) {
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;
    el.style.right = 'auto';
  }

  function drag(e) {
    if (e.button > 0 || e.target.closest('.usage-min')) return;
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
      moved = true;
      el.classList.add('dragging');
      place(Math.max(4, Math.min(window.innerWidth - r.width - 4, ev.clientX - dx)), Math.max(4, Math.min(window.innerHeight - r.height - 4, ev.clientY - dy)));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      el.classList.remove('dragging');
      if (moved) {
        const b = el.getBoundingClientRect();
        store(KEY_POS, JSON.stringify({ x: b.left, y: b.top }));
      } else if (mode === 'min') {
        setMode('open'); // a click (not a drag) on the pill opens it
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  function build() {
    el = document.createElement('section');
    el.id = 'usage';
    el.className = 'usage';
    el.setAttribute('aria-label', 'Plan usage');
    el.innerHTML = '<div class="usage-head"><span class="usage-title">Usage</span><button type="button" class="usage-min" aria-label="Shrink">–</button></div><div class="usage-body"></div>';
    el.querySelector('.usage-head').addEventListener('pointerdown', drag);
    el.querySelector('.usage-body').addEventListener('pointerdown', (e) => { if (mode === 'min') drag(e); });
    el.querySelector('.usage-min').addEventListener('click', (e) => { e.stopPropagation(); setMode(mode === 'min' ? 'open' : 'min'); });
    document.body.append(el);
    let pos = null;
    try { pos = JSON.parse(store(KEY_POS) || 'null'); } catch { /* none */ }
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) place(pos.x, pos.y);
    try { folded = new Set(JSON.parse(store(KEY_FOLDED) || '[]')); } catch { folded = new Set(); }
    const saved = store(KEY_MODE);
    mode = saved === 'open' || saved === 'min' ? saved : (window.matchMedia('(max-width: 720px)').matches ? 'min' : 'open');
    window.addEventListener('resize', () => keepOnScreen());
    // The countdowns and "updated" move on between pushes.
    tick = setInterval(() => { if (!document.hidden) render(); }, 30 * 1000);
  }

  window.UsagePanel = {
    // From the server's features: 'usage' (plans) and 'sysmon' (machine).
    setAvailable(plans, machine = false) {
      plansOn = plans;
      sysOn = machine;
      if (!plansOn) data = null;
      if (!sysOn) sys = null;
      if (!plansOn && !sysOn && el) { el.remove(); el = null; clearInterval(tick); }
      else render();
      sendWant(true); // a new connection: the server starts from 'full'
    },
    update(msg) {
      data = { at: msg.at, providers: Array.isArray(msg.providers) ? msg.providers : [] };
      if (!el) build();
      render();
    },
    updateSys(msg) {
      // A slim sample (no history, disks...) while the panel shows everything: keep the rest from the last full one.
      sys = msg.slim && sys && !sys.slim ? { ...sys, ...msg } : msg;
      if (document.hidden) return;
      if (!el) build();
      // Not redrawn while the pointer is on a row, so its tooltip can be read; the next sample catches up.
      if (mode !== 'min' && el.matches(':hover') && Date.now() - (lastDraw || 0) < 10000) return;
      render();
    },
  };
})();
