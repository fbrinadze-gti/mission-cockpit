#!/usr/bin/env node
// Claude Cockpit local server. Zero dependencies. Listens on 127.0.0.1 only.
//   POST /api/event              event from hook.js (needs header x-cockpit: 1)
//   GET  /api/sessions           session list
//   GET  /api/stream             live session list (SSE)
//   GET  /api/s/:id/stream       live events for one session (SSE)
//   POST /api/open[/:id]         open the page in the browser (cli.js)
//   POST /api/shutdown           stop the server
//   GET  /, /s/:id               the cockpit page
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const cfg = require('./config');
const Core = require('../web/core.js');

const VERSION = '1.0.0';
const WEB = path.join(__dirname, '..', 'web');
const SESS_DIR = path.join(cfg.dir, 'sessions');
fs.mkdirSync(SESS_DIR, { recursive: true });

const sessions = new Map(); // id -> {id, events, state, clients:Set, openedAt}
const hangarClients = new Set();
let lastActivity = Date.now();

function getSession(id) {
  let s = sessions.get(id);
  if (!s) {
    s = { id, events: [], state: Core.createState(), clients: new Set(), openedAt: 0, saveTimer: null };
    sessions.set(id, s);
  }
  return s;
}

function sessionInfo(s) {
  const st = s.state;
  const sum = Core.summary(st);
  const mission = st.missions[st.missions.length - 1];
  return { id: s.id, label: (mission && mission.label) || st.meta.label, project: st.meta.project, branch: st.meta.branch,
    started: st.meta.started, last: st.meta.last, status: st.meta.status, mission: st.mission, watching: s.clients.size, ...sum };
}

function listSessions() {
  return [...sessions.values()].filter(s => s.events.length).map(sessionInfo).sort((a, b) => (b.last || 0) - (a.last || 0));
}

function save(s) {
  clearTimeout(s.saveTimer);
  s.saveTimer = setTimeout(() => {
    const safe = s.id.replace(/[^\w.-]/g, '_');
    fs.writeFile(path.join(SESS_DIR, safe + '.json'), JSON.stringify({ id: s.id, events: s.events }), () => {});
  }, 1000);
}

function load() {
  const cutoff = Date.now() - cfg.retentionDays * 864e5;
  for (const f of fs.readdirSync(SESS_DIR)) {
    if (!f.endsWith('.json')) continue;
    const p = path.join(SESS_DIR, f);
    try {
      if (fs.statSync(p).mtimeMs < cutoff) { fs.unlinkSync(p); continue; }
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      const s = getSession(data.id);
      for (const ev of data.events) { s.events.push(ev); Core.apply(s.state, ev); }
      // A server restart means we lost track of live sessions; mark the stale ones idle.
      if (s.state.meta.status === 'active' && Date.now() - (s.state.meta.last || 0) > 30 * 60e3) s.state.meta.status = 'idle';
    } catch (_) {}
  }
}

function pageUrl(id) { return `http://${cfg.host}:${cfg.port}/` + (id ? 's/' + encodeURIComponent(id) : ''); }

function openBrowser(url) {
  if (cfg.noBrowser) return false;
  try {
    let cmd, args;
    if (process.platform === 'win32') { cmd = 'cmd'; args = ['/c', 'start', '""', url]; }
    else if (process.platform === 'darwin') { cmd = 'open'; args = [url]; }
    else if (/microsoft/i.test(os.release())) { cmd = 'cmd.exe'; args = ['/c', 'start', '""', url]; }
    else { cmd = 'xdg-open'; args = [url]; }
    const c = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: process.platform === 'win32' });
    c.on('error', () => {});
    c.unref();
    return true;
  } catch (_) { return false; }
}

// Open the page for this session unless someone is already watching it.
function maybeOpen(s) {
  if (s.clients.size > 0 || Date.now() - s.openedAt < 20e3) return false;
  s.openedAt = Date.now();
  return openBrowser(pageUrl(s.id));
}

function sse(res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.write('retry: 2000\n\n');
  const ping = setInterval(() => res.write(': ping\n\n'), 20e3);
  res.on('close', () => clearInterval(ping));
}
function send(res, type, data) { res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); }

function broadcastHangar() {
  const list = listSessions();
  for (const c of hangarClients) send(c, 'sessions', list);
}

function handleEvent(ev) {
  if (!ev || typeof ev.sid !== 'string' || typeof ev.kind !== 'string') return { ok: false };
  lastActivity = Date.now();
  const s = getSession(ev.sid);
  const before = s.state.mission;
  ev.t = ev.t || Date.now();
  s.events.push(ev);
  Core.apply(s.state, ev);
  if (s.events.length > 20000) {
    // Keep every task/agent event; thin out the oldest tool events.
    let drop = 5000;
    s.events = s.events.filter(e => !(e.kind === 'tool' && drop-- > 0));
  }
  for (const c of s.clients) send(c, 'ev', ev);
  let opened = false;
  if (cfg.open === 'first-task' && s.state.mission > before) {
    opened = maybeOpen(s);
    if (!opened) for (const c of s.clients) send(c, 'focus', { mission: s.state.mission });
  }
  if (cfg.open === 'session' && ev.kind === 'session_start') opened = maybeOpen(s);
  save(s);
  broadcastHangar();
  return { ok: true, opened, url: pageUrl(s.id), mission: s.state.mission };
}

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(d));
    req.on('error', reject);
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function serveFile(res, file, type) {
  fs.readFile(path.join(WEB, file), (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (req.method === 'POST') {
      // Only our own hook/CLI send this header; a web page can't without a CORS preflight we never answer.
      if (req.headers['x-cockpit'] !== '1') return json(res, 403, { ok: false });
      if (p === '/api/event') return json(res, 200, handleEvent(JSON.parse(await readBody(req))));
      if (p === '/api/open' || p.startsWith('/api/open/')) {
        const id = decodeURIComponent(p.slice('/api/open/'.length)) || (listSessions()[0] || {}).id;
        return json(res, 200, { opened: openBrowser(pageUrl(id)), url: pageUrl(id) });
      }
      if (p === '/api/shutdown') { json(res, 200, { ok: true }); return setTimeout(() => process.exit(0), 100); }
      return json(res, 404, {});
    }
    if (p === '/api/health') return json(res, 200, { app: 'mission-cockpit', version: VERSION, pid: process.pid, sessions: sessions.size, open: cfg.open });
    if (p === '/api/sessions') return json(res, 200, listSessions());
    if (p === '/api/stream') {
      sse(res); hangarClients.add(res); send(res, 'sessions', listSessions());
      res.on('close', () => hangarClients.delete(res));
      return;
    }
    const m = /^\/api\/s\/([^/]+)\/stream$/.exec(p);
    if (m) {
      const s = getSession(decodeURIComponent(m[1]));
      sse(res);
      send(res, 'init', { id: s.id, events: s.events });
      s.clients.add(res);
      lastActivity = Date.now();
      broadcastHangar();
      res.on('close', () => { s.clients.delete(res); broadcastHangar(); });
      return;
    }
    if (p.endsWith('/core.js')) return serveFile(res, 'core.js', 'text/javascript; charset=utf-8');
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (p === '/' || p.startsWith('/s/')) return serveFile(res, 'index.html', 'text/html; charset=utf-8');
    res.writeHead(404); res.end('not found');
  } catch (e) {
    json(res, 400, { ok: false, error: String(e.message || e) });
  }
});

process.on('uncaughtException', e => { console.error(new Date().toISOString(), 'uncaught', e && e.stack || e); });
server.on('error', e => { if (e.code === 'EADDRINUSE') process.exit(0); throw e; });
load();
server.listen(cfg.port, cfg.host, () => {
  fs.writeFileSync(path.join(cfg.dir, 'server.pid'), String(process.pid));
});

// Shut down after a long quiet spell with no one watching.
setInterval(() => {
  const watching = hangarClients.size + [...sessions.values()].reduce((n, s) => n + s.clients.size, 0);
  if (!watching && Date.now() - lastActivity > cfg.idleShutdownHours * 3600e3) process.exit(0);
}, 60e3).unref();
