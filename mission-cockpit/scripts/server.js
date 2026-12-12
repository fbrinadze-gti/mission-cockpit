#!/usr/bin/env node
// Claude Cockpit local server. Zero dependencies. Listens on 127.0.0.1 only.
//   POST /api/event              event from hook.js (needs header x-cockpit: <token>)
//   GET  /api/sessions           session list
//   GET  /api/stream             live session list (SSE); with ?cwd=<folder> an editor watcher that also gets reveal (#20)
//   GET  /api/s/:id/stream       live events for one session (SSE)
//        (these three need a key: the token as header x-cockpit, or the page key as ?k= or header) (#50)
//   POST /api/s/:id/budget       set or clear a mission budget (the page's form; same-origin only, no token)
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

const VERSION = cfg.version; // from plugin.json, so it can't drift again
// Written to cfg.tokenFile only once this process owns the port, so a losing racer never overwrites it.
// The token already in that file is reused, so a restart keeps the key an open page holds (#50).
const reuseToken = t => (/^[0-9a-f]{64}$/.test(t || '') ? t : null);
const TOKEN = reuseToken(cfg.readToken()) || crypto.randomBytes(32).toString('hex');
// The page's key: read-only, derived from TOKEN, and the only key a link ever carries. A program that
// later squats the port and reads it from a tab learns nothing it could use to pass as the cockpit (#50).
const PAGE_KEY = cfg.proof(TOKEN, 'page');
const WEB = path.join(__dirname, '..', 'web');
fs.mkdirSync(cfg.sessionsDir, { recursive: true });

const store = Sessions.create({ cfg, Core, History });
const hangarClients = new Set();
// Editor watchers (#20): stream -> the workspace folders it shows. Kept apart from hangarClients, so a
// VS Code window on one project never stops the browser opening for another.
const editors = new Map();
let lastActivity = Date.now();
const findSession = store.find, getSession = store.get, sessionInfo = store.info, listSessions = store.list;
// Every recorded event streams to the pages watching its session.
store.onChange((s, ev) => { for (const c of s.clients) send(c, 'ev', ev); });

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
  // An editor (the VS Code panel, #20) watching this session's folder shows it instead of a browser.
  const eds = [...editors].filter(([, folders]) => folders.some(f => cfg.inside(s.state.meta.cwd, f)));
  if (eds.length) {
    const info = sessionInfo(s);
    for (const [c] of eds) send(c, 'reveal', { id: s.id, label: info.label, project: info.project });
    return { reused: 'editor' };
  }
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
  if (!hangarClients.size && !editors.size) return;
  const list = listSessions();
  for (const c of hangarClients) send(c, 'sessions', list);
  for (const c of editors.keys()) send(c, 'sessions', list);
}

function handleEvent(raw) {
  const got = store.handle(raw);
  if (!got) return { ok: false };
  lastActivity = Date.now();
  const { s, before, budget } = got;
  let open = {};
  if (cfg.open === 'first-task' && s.state.mission > before && Core.isActive(s.state, Date.now())) {
    open = maybeOpen(s);
    if (!open.opened) for (const c of s.clients) send(c, 'focus', { mission: s.state.mission });
  }
  if (cfg.open === 'session' && raw.kind === 'session_start') open = maybeOpen(s);
  broadcastHangar();
  return { ok: true, opened: !!open.opened, reused: open.reused, url: cfg.pageUrl(s.id, PAGE_KEY), mission: s.state.mission, budget };
}

// The page's budget form (#16). This is the one POST without the token: the page can't read the
// token file. It takes only a same-origin request from a cockpit page instead. Browsers set Origin
// and Sec-Fetch-Site themselves (a script can't forge them), and a cross-site JSON POST needs a
// CORS preflight this server never answers. Returns [status, body].
async function pageBudget(req, id) {
  const host = String(req.headers.host || '').toLowerCase();
  if (req.headers.origin !== 'http://' + host) return [403, { ok: false, error: 'only the cockpit page can set a budget' }];
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return [403, { ok: false, error: 'only the cockpit page can set a budget' }];
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return [400, { ok: false, error: 'send JSON' }];
  if (Number(req.headers['content-length']) > 1024) return [400, { ok: false, error: 'too large' }];
  const b = JSON.parse(await readBody(req, 1024));
  const s = findSession(id);
  const okCost = b && (b.cost === null || (typeof b.cost === 'number' && b.cost > 0 && b.cost <= 100000));
  const okTokens = b && (b.tokens === null || (Number.isInteger(b.tokens) && b.tokens > 0 && b.tokens <= 1e10));
  if (!s || !okCost || !okTokens || !Number.isInteger(b.mission) || !s.state.missions[b.mission - 1]) {
    return [400, { ok: false, error: 'no such mission, or the limit is not a positive number' }];
  }
  const cur = s.state.missions[b.mission - 1].budget || { cost: null, tokens: null };
  if (cur.cost === b.cost && cur.tokens === b.tokens) return [200, { ok: true }]; // a double-click adds nothing
  store.record(s, { sid: s.id, kind: 'budget', mission: b.mission, cost: b.cost, tokens: b.tokens, source: 'page', t: Date.now() });
  return [200, { ok: true }];
}

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let d = '';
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

function serveFile(res, file, type) {
  fs.readFile(path.join(WEB, file), (err, buf) => {
    if (err) { if (err.code === 'ENOENT') filesGone(); res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    res.end(buf);
  });
}

// Scripts the page loads, served by basename from this fixed list so nothing else reaches the disk (v1.7.0).
const STATIC = new Map([['core.js', 'text/javascript; charset=utf-8'], ['gantt.js', 'text/javascript; charset=utf-8']]);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  // DNS rebinding guard: a hostile site whose domain now resolves to 127.0.0.1 is same-origin
  // and could send x-cockpit or read the streams, but its requests still carry its own Host.
  if (!cfg.isLoopbackHost(req.headers.host)) { res.writeHead(421); return res.end('wrong host'); }
  try {
    const pb = req.method === 'POST' && /^\/api\/s\/([^/]+)\/budget$/.exec(p);
    if (pb) { const [code, body] = await pageBudget(req, decodeURIComponent(pb[1])); return json(res, code, body); }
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
    if (/^\/api\/(sessions|stream|s\/[^/]+\/stream)$/.test(p) && !readOk(req, url)) return json(res, 403, { ok: false });
    if (p === '/api/sessions') return json(res, 200, listSessions());
    if (p === '/api/stream') {
      // ?cwd= (repeatable) makes this an editor watcher: it gets the list and a reveal for its folders' sessions.
      const folders = url.searchParams.getAll('cwd').filter(Boolean).slice(0, 32);
      sse(res); send(res, 'sessions', listSessions());
      if (folders.length) { editors.set(res, folders); res.on('close', () => editors.delete(res)); return; }
      hangarClients.add(res); send(res, 'team', teamStatus());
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
    if (p === '/' || p.startsWith('/s/')) return serveFile(res, 'index.html', 'text/html; charset=utf-8');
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
