#!/usr/bin/env node
// Claude Cockpit local server. Zero dependencies. Listens on 127.0.0.1 only.
//   POST /api/event              event from hook.js (needs header x-cockpit: <token>)
//   GET  /api/sessions           session list
//   GET  /api/s/:id/changes      changed files and their diffs, by task (sending key only)
//   GET  /api/stream             live session list (SSE)
//   GET  /api/s/:id/stream       live events for one session (SSE)
//        (every /api/ GET but /api/health needs a key: the token as header x-cockpit, the page key as ?k= or
//        header, or the sending key as header x-cockpit-send) (#50)
//        /api/reply, /api/note, /api/replies   only the sending key, from an allowed or absent Origin
//   POST /api/open[/:id][?force=1] open the page in the browser (cli.js); only with active work unless forced
//   POST /api/shutdown           stop the server
//   GET  /, /s/:id               the cockpit page
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const cfg = require('./config');
const Core = require('../web/core.js');
const History = require('./history');
const Sessions = require('./sessions');
const Team = require('./team');
const Gitremote = require('./gitremote');
const Changes = require('./changes');

const VERSION = cfg.version; // from plugin.json, so it can't drift again
// Written to cfg.tokenFile only once this process owns the port, so a losing racer never overwrites it.
// The token already in that file is reused, so a restart keeps the key an open page holds (#50).
const reuseToken = t => (/^[0-9a-f]{64}$/.test(t || '') ? t : null);
const TOKEN = reuseToken(cfg.readToken()) || crypto.randomBytes(32).toString('hex');
// The page's key: read-only, derived from TOKEN, and the only key a link ever carries. A program that
// later squats the port and reads it from a tab learns nothing it could use to pass as the cockpit (#50).
const PAGE_KEY = cfg.proof(TOKEN, 'page');
// The key that may send to Claude. Header x-cockpit-send only: never in a URL, a log, output or an event.
const SEND_KEY = cfg.proof(TOKEN, 'send');
// Everything that sends, or that carries question, plan or diff text. By prefix, so a subpath is closed too.
const SEND_ROUTE = /^\/api\/(reply|note|replies|s\/[^/]+\/(plans|changes))(\/|$)/;
const WEB = path.join(__dirname, '..', 'web');
fs.mkdirSync(cfg.sessionsDir, { recursive: true });

const store = Sessions.create({ cfg, Core, History });
const hangarClients = new Set();
let lastActivity = Date.now();
const findSession = store.find, getSession = store.get, sessionInfo = store.info, listSessions = store.list;
// Every recorded event streams to the pages watching its session.
store.onChange((s, ev) => { for (const c of s.clients) send(c, 'ev', ev); });
// Saves wait up to a second: write the pending ones on every way out (shutdown, idle, missing files, signals).
process.on('exit', () => store.flush());
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(0));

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

// Open the page for this session unless someone is already watching it. If cockpit pages are
// open on other sessions, reuse one instead of piling up windows (#24): a page left on an ended
// session switches over, and every other page is offered a link.
function maybeOpen(s) {
  if (s.clients.size > 0 || Date.now() - s.openedAt < 20e3) return {};
  s.openedAt = Date.now();
  const others = [...store.values()].filter(o => o !== s && o.clients.size);
  if (!others.length && !hangarClients.size) return { opened: openBrowser(cfg.pageUrl(s.id, PAGE_KEY)) };
  const ended = others.filter(o => o.state.meta.status === 'ended').sort((a, b) => (b.state.meta.last || 0) - (a.state.meta.last || 0))[0];
  const target = ended && ended.clients.values().next().value;
  const info = sessionInfo(s), next = { id: s.id, label: info.label, project: info.project };
  for (const o of others) for (const c of o.clients) send(c, 'next', { ...next, auto: c === target });
  for (const c of hangarClients) send(c, 'next', { ...next, auto: false });
  // A frozen background tab can take the event and never move: open a window after all.
  if (target) setTimeout(() => { if (!s.clients.size) openBrowser(cfg.pageUrl(s.id, PAGE_KEY)); }, 5000).unref();
  return { reused: target ? 'switched' : 'offered' };
}

function sse(res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.write('retry: 2000\n\n');
  const ping = setInterval(() => res.write(': ping\n\n'), 20e3);
  res.on('close', () => clearInterval(ping));
}
function send(res, type, data) { res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); }

// The team publisher (opt-in, null unless the user-level config enables it). Its status, never its token,
// reaches the page: in init, and in a team event whenever it changes.
let team = null;
const teamStatus = () => (team ? team.status() : { on: false });
function broadcastTeam(st) {
  for (const c of hangarClients) send(c, 'team', st);
  for (const s of store.values()) for (const c of s.clients) send(c, 'team', st);
}

function broadcastHangar() {
  if (!hangarClients.size) return;
  const list = listSessions();
  for (const c of hangarClients) send(c, 'sessions', list);
}

function handleEvent(raw) {
  const prev = raw && typeof raw.sid === 'string' && store.find(raw.sid);
  const lastMark = prev && prev.state.marks[prev.state.marks.length - 1];
  const got = store.handle(raw);
  if (!got) return { ok: false };
  lastActivity = Date.now();
  const { s, planned } = got;
  let open = {};
  // Only once a mission has a task: a subagent or prompt with no plan never opens the page (#57).
  if (cfg.open === 'first-task' && planned && Core.isActive(s.state, Date.now())) {
    open = maybeOpen(s);
    if (!open.opened) for (const c of s.clients) send(c, 'focus', { mission: s.state.mission });
  }
  if (cfg.open === 'session' && raw.kind === 'session_start') open = maybeOpen(s);
  broadcastHangar();
  // #61: a loop this event started (marks are capped, so compare the newest mark, not the count).
  const m = got.s.state.marks[got.s.state.marks.length - 1];
  let loop;
  if (m && m !== lastMark && m.kind === 'loop') {
    const ag = got.s.state.agents[m.agent];
    loop = { agent: !m.agent || m.agent === 'main' ? 'main' : (ag && ag.type) || 'a sub-agent', text: (got.s.state.loops[m.agent || 'main'] || {}).text || m.text };
  }
  return { loop, ok: true, opened: !!open.opened, reused: open.reused, url: cfg.pageUrl(s.id, PAGE_KEY), mission: s.state.mission };
}

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.setEncoding('utf8'); // a chunk can end inside a multi-byte character
    req.on('data', c => { d += c; if (d.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(d));
    req.on('error', reject);
  });
}

// The read routes take the page key as ?k= (the page's fetch and EventSource) or as the header, and the
// token only as the header (cli.js, scripts): a URL never carries the token (#50).
function readOk(req, url) {
  const h = req.headers['x-cockpit'];
  return cfg.sameSecret(h, TOKEN) || cfg.sameSecret(h || url.searchParams.get('k'), PAGE_KEY);
}

// A browser names the page it posts from; a foreign one (or "null") is refused. Scripts send no Origin.
function originOk(req) {
  const o = req.headers.origin;
  if (o === undefined) return true;
  try { return ALLOWED_HOSTS.has(new URL(o).host); } catch (_) { return false; }
}
function sendOk(req) { return originOk(req) && cfg.sameSecret(req.headers['x-cockpit-send'], SEND_KEY); }

// What changed since the session started, by task. The folder and commit come from the stored session only.
async function changes(res, s) {
  const { head, headCwd, cwd } = s.state.meta;
  let files = [], where, reason;
  try {
    where = await Changes.read(headCwd || cwd, head);
    files = where;
  } catch (e) {
    if (!e.plain) console.error(new Date().toISOString(), 'changes', e && e.stack || e);
    reason = e.plain ? e.message : 'The changes could not be read.';
  }
  json(res, 200, { files, reason, groups: Core.changesByTask(s.state, files, where) });
}

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

// A server whose own files are deleted (say, started from a removed worktree) can only 404; exit so the next hook event starts a fresh one.
function filesGone() {
  if (fs.existsSync(path.join(WEB, 'index.html'))) return false;
  console.error(new Date().toISOString(), `web files are gone (${WEB}); shutting down so the next event starts a fresh server`);
  server.close();
  process.exit(0);
}

function serveFile(res, file, type, headers) {
  fs.readFile(path.join(WEB, file), (err, buf) => {
    if (err) { if (err.code === 'ENOENT') filesGone(); res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', ...headers });
    res.end(buf);
  });
}

// The cockpit page runs only its own script files, and nothing may frame it (v1.13.0).
const PAGE_HEADERS = { 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'" };
const ALLOWED_HOSTS = cfg.allowedHosts(cfg.port);
// Scripts the page loads, served by basename from this fixed list so nothing else reaches the disk (v1.7.0).
const STATIC = new Map([['core.js', 'text/javascript; charset=utf-8'], ['gantt.js', 'text/javascript; charset=utf-8'], ['page.js', 'text/javascript; charset=utf-8']]);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  // DNS rebinding guard: a hostile site whose domain now resolves to 127.0.0.1 is same-origin
  // and could send x-cockpit or read the streams, but its requests still carry its own Host.
  if (!ALLOWED_HOSTS.has(String(req.headers.host || '').toLowerCase())) { res.writeHead(421); return res.end('wrong host'); }
  try {
    // Before any method branch, so no other key ever reaches a sending route.
    if (SEND_ROUTE.test(p)) {
      if (!sendOk(req)) return json(res, 403, { ok: false });
      const c = req.method === 'GET' && /^\/api\/s\/([^/]+)\/changes$/.exec(p);
      const s = c && findSession(decodeURIComponent(c[1]));
      return s && s.events.length ? await changes(res, s) : json(res, 404, {});
    }
    if (req.method === 'POST') {
      // The header carries the token from cfg.tokenFile, which only this user can read. A web page
      // couldn't send a custom header anyway without a CORS preflight we never answer.
      if (!cfg.sameSecret(req.headers['x-cockpit'], TOKEN)) return json(res, 403, { ok: false });
      if (p === '/api/event') return json(res, 200, handleEvent(JSON.parse(await readBody(req))));
      if (p === '/api/open' || p.startsWith('/api/open/')) {
        const id = decodeURIComponent(p.slice('/api/open/'.length)) || (listSessions()[0] || {}).id;
        // Every manual open (cli.js, /cockpit, the skill) lands here: no browser for a session
        // with no active work unless the caller insists with ?force=1.
        const s = id && findSession(id);
        const idle = !s || !Core.isActive(s.state, Date.now());
        const go = url.searchParams.get('force') === '1' || !idle;
        return json(res, 200, { opened: go ? openBrowser(cfg.pageUrl(id, PAGE_KEY)) : false, idle, known: !!s, url: cfg.pageUrl(id, PAGE_KEY) });
      }
      if (p === '/api/shutdown') { json(res, 200, { ok: true }); return setTimeout(() => process.exit(0), 100); }
      return json(res, 404, {});
    }
    if (p === '/api/health') {
      // proof = HMAC(token, nonce): shows the caller this server holds the token without revealing it.
      const nonce = url.searchParams.get('nonce');
      return json(res, 200, { app: 'mission-cockpit', version: VERSION, pid: process.pid, sessions: store.size(), open: cfg.open,
        // Hex nonces only, so a proof can never be the page key, HMAC(token, 'page') (#50).
        proof: nonce && /^[0-9a-f]{1,128}$/.test(nonce) ? cfg.proof(TOKEN, nonce) : undefined });
    }
    // Closed by default: a new /api/ route needs a key without being listed anywhere.
    if (p.startsWith('/api/') && !readOk(req, url) && !sendOk(req)) return json(res, 403, { ok: false });
    if (p === '/api/sessions') return json(res, 200, listSessions());
    // The documented read API (#87, docs/api.md).
    if (p === '/api/v1/sessions') return json(res, 200, { api: 1, sessions: listSessions() });
    const v1 = /^\/api\/v1\/s\/([^/]+)\/state$/.exec(p);
    if (v1) {
      const s = findSession(decodeURIComponent(v1[1])), mq = url.searchParams.get('mission');
      const n = mq == null ? undefined : Number(mq);
      const view = s && s.events.length && (n === undefined || (Number.isInteger(n) && n > 0)) && Core.stateView(s.state, Date.now(), n);
      return view ? json(res, 200, Object.assign({ id: s.id }, view)) : json(res, 404, { ok: false });
    }
    if (p === '/api/stream') {
      sse(res); hangarClients.add(res); send(res, 'sessions', listSessions()); send(res, 'team', teamStatus());
      res.on('close', () => hangarClients.delete(res));
      return;
    }
    const m = /^\/api\/s\/([^/]+)\/stream$/.exec(p);
    if (m) {
      const s = getSession(decodeURIComponent(m[1]));
      sse(res);
      send(res, 'init', { id: s.id, events: s.events, summaryFooter: cfg.summaryFooter, open: cfg.open, opts: cfg.coreOpts, team: teamStatus() });
      s.clients.add(res);
      lastActivity = Date.now();
      broadcastHangar();
      res.on('close', () => { s.clients.delete(res); broadcastHangar(); });
      return;
    }
    const base = p.slice(p.lastIndexOf('/') + 1);
    if (STATIC.has(base)) return serveFile(res, base, STATIC.get(base));
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (p === '/' || p.startsWith('/s/')) return serveFile(res, 'index.html', 'text/html; charset=utf-8', PAGE_HEADERS);
    res.writeHead(404); res.end('not found');
  } catch (e) {
    json(res, 400, { ok: false, error: String(e.message || e) });
  }
});

process.on('uncaughtException', e => { console.error(new Date().toISOString(), 'uncaught', e && e.stack || e); });
server.on('error', e => {
  // Usually another cockpit won the race to start; say so in server.log in case it's a different program.
  if (e.code === 'EADDRINUSE') { console.error(new Date().toISOString(), `port ${cfg.port} in use; exiting (set COCKPIT_PORT if it isn't the cockpit)`); process.exit(0); }
  throw e;
});
server.listen(cfg.port, cfg.host, () => {
  writeToken(); store.loadAll(broadcastHangar);
  try {
    team = Team.start({ cfg, sessions: store, Core, gitremote: Gitremote, onStatus: broadcastTeam,
      log: m => console.error(new Date().toISOString(), m) });
  } catch (e) { console.error(new Date().toISOString(), 'team: not started: ' + e.message); }
});

function writeToken() {
  fs.writeFileSync(cfg.tokenFile, TOKEN, { mode: 0o600 });
  fs.chmodSync(cfg.tokenFile, 0o600); // mode only applies when the file is created; on Windows the profile ACL protects it
}
// If the token file is deleted or replaced, hooks can't verify us and would drop every event; put it back.
setInterval(() => { filesGone(); if (server.listening && cfg.readToken() !== TOKEN) writeToken(); }, 60e3).unref();

// Shut down after a long quiet spell with no one watching.
setInterval(() => {
  const watching = hangarClients.size + [...store.values()].reduce((n, s) => n + s.clients.size, 0);
  if (!watching && Date.now() - lastActivity > cfg.idleShutdownHours * 3600e3) process.exit(0);
}, 60e3).unref();
