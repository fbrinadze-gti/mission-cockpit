#!/usr/bin/env node
// Claude Cockpit local server. Zero dependencies. Listens on 127.0.0.1 only.
//   POST /api/event              event from hook.js (needs header x-cockpit: <token>)
//   GET  /api/sessions           session list
//   GET  /api/stream             live session list (SSE)
//   GET  /api/s/:id/stream       live events for one session (SSE)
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

const VERSION = cfg.version; // from plugin.json, so it can't drift again
// Written to cfg.tokenFile only once this process owns the port, so a losing racer never overwrites it.
const TOKEN = crypto.randomBytes(32).toString('hex');
const WEB = path.join(__dirname, '..', 'web');
fs.mkdirSync(cfg.sessionsDir, { recursive: true });

const sessions = new Map(); // id -> {id, events, state, clients:Set, openedAt}
const hangarClients = new Set();
let lastActivity = Date.now();
// Loop thresholds and the budget heads-up ratio from the settings; sent to pages in `init` too.
const CORE_OPTS = { loop: cfg.loop, warnAt: cfg.budget.warnAt };

function getSession(id) {
  let s = sessions.get(id);
  if (!s) {
    s = { id, events: [], state: Core.createState(CORE_OPTS), clients: new Set(), openedAt: 0, saveTimer: null };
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
    fs.writeFile(cfg.sessionFile(s.id), JSON.stringify({ id: s.id, events: s.events }), () => {});
  }, 1000);
}

function load() {
  const cutoff = Date.now() - cfg.retentionDays * 864e5;
  for (const f of fs.readdirSync(cfg.sessionsDir)) {
    if (!f.endsWith('.json')) continue;
    const p = path.join(cfg.sessionsDir, f);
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

// Open the page for this session unless someone is already watching it. If cockpit pages are
// open on other sessions, reuse one instead of piling up windows (#24): a page left on an ended
// session switches over, and every other page is offered a link.
function maybeOpen(s) {
  if (s.clients.size > 0 || Date.now() - s.openedAt < 20e3) return {};
  s.openedAt = Date.now();
  const others = [...sessions.values()].filter(o => o !== s && o.clients.size);
  if (!others.length && !hangarClients.size) return { opened: openBrowser(pageUrl(s.id)) };
  const ended = others.filter(o => o.state.meta.status === 'ended').sort((a, b) => (b.state.meta.last || 0) - (a.state.meta.last || 0))[0];
  const target = ended && ended.clients.values().next().value;
  const info = sessionInfo(s), next = { id: s.id, label: info.label, project: info.project };
  for (const o of others) for (const c of o.clients) send(c, 'next', { ...next, auto: c === target });
  for (const c of hangarClients) send(c, 'next', { ...next, auto: false });
  // A frozen background tab can take the event and never move: open a window after all.
  if (target) setTimeout(() => { if (!s.clients.size) openBrowser(pageUrl(s.id)); }, 5000).unref();
  return { reused: target ? 'switched' : 'offered' };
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

// The event kinds hook.js and the demo send. Anything else is refused, so the stored log
// that every page replays only ever holds shapes core.js knows.
const KINDS = new Set(['session_start', 'prompt', 'agent_launch', 'task_create', 'task_update', 'todo_write',
  'agent_result', 'agent_start', 'agent_stop', 'tool', 'stop', 'session_end', 'waiting', 'compact', 'usage', 'tool_start', 'budget']);
const LISTS = new Set(['todos', 'addBlockedBy', 'addBlocks', 'agents']);

// Keep scalar fields; keep arrays only where an event carries a list (items are flat objects of strings/numbers).
function clean(ev) {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return null;
  if (typeof ev.sid !== 'string' || !KINDS.has(ev.kind)) return null;
  const out = {};
  for (const [k, v] of Object.entries(ev)) {
    if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) out[k] = v;
    else if (LISTS.has(k) && Array.isArray(v)) {
      out[k] = v.filter(x => typeof x === 'string' || (x && typeof x === 'object' && !Array.isArray(x)))
        .map(x => typeof x === 'string' ? x : Object.fromEntries(Object.entries(x).filter(([, y]) => y === null || typeof y === 'string' || (typeof y === 'number' && isFinite(y)))));
    }
  }
  return out;
}

// Store an event, apply it, stream it to the session's pages and save the log.
function record(s, ev) {
  ev.t = ev.t || Date.now();
  s.events.push(ev);
  Core.apply(s.state, ev);
  if (s.events.length > 20000) {
    // Keep every task/agent event; thin out the oldest tool events.
    let drop = 5000;
    s.events = s.events.filter(e => !((e.kind === 'tool' || e.kind === 'tool_start') && drop-- > 0));
  }
  for (const c of s.clients) send(c, 'ev', ev);
  save(s);
}

const RANK = { ok: 0, warn: 1, over: 2 };

function handleEvent(raw) {
  const ev = clean(raw);
  if (!ev) return { ok: false };
  lastActivity = Date.now();
  const s = getSession(ev.sid);
  const before = s.state.mission;
  const cur = s.state.missions[before - 1], levelBefore = cur && cur.budgetLevel;
  record(s, ev);
  // A new mission starts with the default budget from the settings, if there is one (#16).
  const { missionCost, missionTokens } = cfg.budget;
  if (s.state.mission > before && (missionCost || missionTokens)) {
    record(s, { sid: s.id, kind: 'budget', mission: s.state.mission, cost: missionCost, tokens: missionTokens, source: 'default', t: ev.t });
  }
  // A turn's usage that pushes the mission past the heads-up or the limit: the Stop hook prints
  // this in Claude Code, so it says so once per crossing. A budget lowered from the page doesn't.
  let budget;
  if (ev.kind === 'usage' && cur && (RANK[cur.budgetLevel] || 0) > (RANK[levelBefore] || 0)) {
    budget = { mission: cur.n, level: cur.budgetLevel, text: 'Cockpit: ' + Core.budgetNote(s.state, cur.n) + '.' };
  }
  let open = {};
  if (cfg.open === 'first-task' && s.state.mission > before && Core.isActive(s.state, Date.now())) {
    open = maybeOpen(s);
    if (!open.opened) for (const c of s.clients) send(c, 'focus', { mission: s.state.mission });
  }
  if (cfg.open === 'session' && ev.kind === 'session_start') open = maybeOpen(s);
  broadcastHangar();
  return { ok: true, opened: !!open.opened, reused: open.reused, url: pageUrl(s.id), mission: s.state.mission, budget };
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
  const s = sessions.get(id);
  const okCost = b && (b.cost === null || (typeof b.cost === 'number' && b.cost > 0 && b.cost <= 100000));
  const okTokens = b && (b.tokens === null || (Number.isInteger(b.tokens) && b.tokens > 0 && b.tokens <= 1e10));
  if (!s || !okCost || !okTokens || !Number.isInteger(b.mission) || !s.state.missions[b.mission - 1]) {
    return [400, { ok: false, error: 'no such mission, or the limit is not a positive number' }];
  }
  const cur = s.state.missions[b.mission - 1].budget || { cost: null, tokens: null };
  if (cur.cost === b.cost && cur.tokens === b.tokens) return [200, { ok: true }]; // a double-click adds nothing
  record(s, { sid: s.id, kind: 'budget', mission: b.mission, cost: b.cost, tokens: b.tokens, source: 'page', t: Date.now() });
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

const ALLOWED_HOSTS = cfg.allowedHosts(cfg.port);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  // DNS rebinding guard: a hostile site whose domain now resolves to 127.0.0.1 is same-origin
  // and could send x-cockpit or read the streams, but its requests still carry its own Host.
  if (!ALLOWED_HOSTS.has(String(req.headers.host || '').toLowerCase())) { res.writeHead(421); return res.end('wrong host'); }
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
        const s = id && sessions.get(id);
        const idle = !s || !Core.isActive(s.state, Date.now());
        const go = url.searchParams.get('force') === '1' || !idle;
        return json(res, 200, { opened: go ? openBrowser(pageUrl(id)) : false, idle, known: !!s, url: pageUrl(id) });
      }
      if (p === '/api/shutdown') { json(res, 200, { ok: true }); return setTimeout(() => process.exit(0), 100); }
      return json(res, 404, {});
    }
    if (p === '/api/health') {
      // proof = HMAC(token, nonce): shows the caller this server holds the token without revealing it.
      const nonce = url.searchParams.get('nonce');
      return json(res, 200, { app: 'mission-cockpit', version: VERSION, pid: process.pid, sessions: sessions.size, open: cfg.open,
        proof: nonce && nonce.length <= 128 ? cfg.proof(TOKEN, nonce) : undefined });
    }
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
      send(res, 'init', { id: s.id, events: s.events, summaryFooter: cfg.summaryFooter, open: cfg.open, loop: cfg.loop, warnAt: cfg.budget.warnAt });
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
server.on('error', e => {
  // Usually another cockpit won the race to start; say so in server.log in case it's a different program.
  if (e.code === 'EADDRINUSE') { console.error(new Date().toISOString(), `port ${cfg.port} in use; exiting (set COCKPIT_PORT if it isn't the cockpit)`); process.exit(0); }
  throw e;
});
load();
server.listen(cfg.port, cfg.host, writeToken);

function writeToken() {
  fs.writeFileSync(cfg.tokenFile, TOKEN, { mode: 0o600 });
  fs.chmodSync(cfg.tokenFile, 0o600); // mode only applies when the file is created; on Windows the profile ACL protects it
}
// If the token file is deleted or replaced, hooks can't verify us and would drop every event; put it back.
setInterval(() => { if (server.listening && cfg.readToken() !== TOKEN) writeToken(); }, 60e3).unref();

// Shut down after a long quiet spell with no one watching.
setInterval(() => {
  const watching = hangarClients.size + [...sessions.values()].reduce((n, s) => n + s.clients.size, 0);
  if (!watching && Date.now() - lastActivity > cfg.idleShutdownHours * 3600e3) process.exit(0);
}, 60e3).unref();
