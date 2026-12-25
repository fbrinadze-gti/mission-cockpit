#!/usr/bin/env node
// Claude Cockpit local server. Zero dependencies. Listens on 127.0.0.1 only.
//   POST /api/event              event from hook.js (needs header x-cockpit: <token>)
//   GET  /api/sessions           session list
//   GET  /api/s/:id/changes      changed files and their diffs, by task (sending key only)
//   GET  /api/stream             live session list (SSE)
//   GET  /api/s/:id/stream       live events for one session (SSE)
//   GET  /api/phone              { remoteHost }, '' when phone access is off
//        (every /api/ GET but /api/health needs a key: the token as header x-cockpit, the page key as ?k= or
//        header, or the sending key as header x-cockpit-send) (#50)
//        /api/reply, /api/note, /api/replies, /api/push   only the sending key, from an allowed or absent Origin
//   GET  /api/push               phone alerts: {enabled, publicKey, devices}; POST {action: add|check|test|remove|removeAll, subscription}
//   POST /api/pair/start, GET /api/pair   page key: get a code, then (once, for its ticket) the sending key
//   POST /api/pair/confirm       token: cli.js pair <code>
//   POST /api/ask, /api/notes/wait   token: ask.js waits here for an answer or a note; held open
//   GET  /api/s/:id/plans        the session's plan versions, [{version, text}]; the sending key only
//   POST /api/open[/:id][?force=1] open the page in the browser (cli.js); only with active work unless forced
//   POST /api/shutdown           stop the server
//   GET  /, /s/:id               the cockpit page
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const cfg = require('./config');
const Core = require('../web/core.js');
const History = require('./history');
const Sessions = require('./sessions');
const Plans = require('./plans');
const { planHash } = require('./hook');
const Team = require('./team');
const Replies = require('./replies');
const Gitremote = require('./gitremote');
const Changes = require('./changes');
const Push = require('./push');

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
const SEND_ROUTE = /^\/api\/(reply|note|replies|push|s\/[^/]+\/(plans|changes))(\/|$)/;
const WEB = path.join(__dirname, '..', 'web');
fs.mkdirSync(cfg.sessionsDir, { recursive: true });

// The open card a session's state is about: the one of whoever it is waiting on, else any.
function cardOf(sid, st) {
  const open = replies.pending().filter(c => c.sid === sid);
  return open.find(c => st.waiting && c.agent === st.waiting.agent) || open[0] || null;
}
// A question closed in the terminal with Esc posts no event: only the hook beside it goes away, and its card with it. So
// each card's own wait is over once the card is gone, unless the page handed the question to the terminal.
// ponytail: only in memory. After a restart the log has the question open again until its asker does something or the turn
// ends; the list stops counting it after 2 hours. An event of its own would survive a restart.
const waits = new Map(); // open card -> the session's wait it announced
function closeWaits() {
  const open = new Set(replies.pending());
  for (const [card, w] of waits) if (!open.has(card)) { waits.delete(card); Core.dropWait(getSession(card.sid).state, Date.now(), w); }
}
const store = Sessions.create({ cfg, Core, History, cardOf });
const hangarClients = new Set();
let lastActivity = Date.now();
const findSession = store.find, getSession = store.get, sessionInfo = store.info, listSessions = store.list;
// Every recorded event streams to the pages watching its session.
store.onChange((s, ev) => { for (const c of s.clients) send(c, 'ev', ev); });
store.onChange(watchWait);
// Saves wait up to a second: write the pending ones on every way out (shutdown, idle, missing files, signals).
process.on('exit', () => store.flush());
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(0));
// Pairing codes, open cards and notes. Pages are told only that something changed; they fetch /api/replies.
const replies = Replies.create({ onChange: () => { closeWaits(); broadcast('replies', {}); broadcastHangar(); watchAll(); } });

// Phone alerts. Created only once this process owns the port: one that lost it could wipe every device from push.json.
let push = null;
// Tell them what a session waits for. ev: the event that just came in, if any.
function watchWait(s, ev) {
  if (!push) return;
  const st = s.state, card = cardOf(s.id, st), v = card || st.waiting ? store.view(s) : null;
  // A permission hides a question that has no card, so it says nothing about that question: leave its alert alone, or the
  // question would alert again. It is over when its card is gone, or its call or the turn has ended.
  // ponytail: known limit: a restart while a permission covers a question that already alerted can alert it once more,
  // because the saved log only shows the newest wait. Fixing that needs the covered wait kept in core.js.
  const ended = ev && ((ev.kind === 'tool' && Replies.TOOLS.has(ev.name)) || ev.kind === 'stop' || ev.kind === 'interrupt');
  if (v && v.state === 'permission' && !s.carded && !ended) return;
  s.carded = !!card;
  push.watch(s.id, Core.visible(st.meta.project || ''), v && { t: v.since, state: v.state });
}
function watchAll() { for (const s of store.values()) watchWait(s); }

function openBrowser(url) {
  if (cfg.noBrowser) return false;
  try {
    const [cmd, args] = cfg.opener(url);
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
function broadcast(type, data) {
  for (const c of hangarClients) send(c, type, data);
  for (const s of store.values()) for (const c of s.clients) send(c, type, data);
}
const broadcastTeam = st => broadcast('team', st);

// c.list is the list a page was last sent, so an unchanged one isn't sent again.
function sendList(c, data) {
  c.list = data;
  c.write(`event: sessions\ndata: ${data}\n\n`);
}
function broadcastHangar() {
  streamList();
  if (!hangarClients.size) return;
  const data = JSON.stringify(listSessions());
  for (const c of hangarClients) if (!c.writableNeedDrain) sendList(c, data);
}
// Session pages get the list too: only when it changed, and at most once a second. A page that is not reading gets
// none until it does: the next one here is the whole list again.
const LIST_MS = 1000;
let listTimer = null, listAt = 0;
function streamList() {
  if (listTimer) return;
  listTimer = setTimeout(() => {
    listTimer = null;
    const pages = [...hangarClients, ...[...store.values()].flatMap(s => [...s.clients])];
    if (!pages.length) return;
    listAt = Date.now();
    const data = JSON.stringify(listSessions());
    for (const c of pages) if (c.list !== data && !c.writableNeedDrain) sendList(c, data);
  }, Math.max(0, listAt + LIST_MS - Date.now()));
}
// "Stuck" and "your turn" come from time passing, with no event to say so.
setInterval(streamList, Math.max(100, Number(process.env.COCKPIT_CHECK_MS) || 30e3)).unref(); // the variable is for tests

function handleEvent(raw) {
  const prev = raw && typeof raw.sid === 'string' && store.find(raw.sid);
  if (prev) watchWait(prev); // just loaded from its file, perhaps: its old wait's time, before a newer one replaces it
  const lastMark = prev && prev.state.marks[prev.state.marks.length - 1];
  const got = store.handle(raw);
  if (!got) return { ok: false };
  lastActivity = Date.now();
  replies.settle(raw);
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

// An open card's entry in the log. The question and the plan themselves never go in an event.
const ASK_TEXT = { AskUserQuestion: 'Claude asked you a question', ExitPlanMode: 'Claude wants you to review a plan' };
const names = (text, tool) => String(text).includes(tool); // Claude Code's notification says which tool is asking

// Plan versions: the log gets the version, the decision and the time; the masked text goes to its own file (plans.js).
const openPlans = new Map(); // session and agent -> {sid, version, hash, t}: the plan Claude last showed, until it is decided or the turn is over
const planKey = (sid, agent) => JSON.stringify([sid, agent || null]);
function decidePlan(sid, agent, version, decision) {
  openPlans.delete(planKey(sid, agent));
  if (version) handleEvent({ kind: 'plan', sid, version, decision, t: Date.now() });
}
function showPlan(card) {
  const { sid, agent, t } = card;
  openPlans.delete(planKey(sid, agent));
  try { card.version = Plans.save(sid, card.plan); }
  catch (e) { return console.error(new Date().toISOString(), 'plan version not saved:', e.message); } // the card still works
  openPlans.set(planKey(sid, agent), { sid, version: card.version, hash: planHash(card.plan), t });
  const last = getSession(sid).state.plan;
  if (!last || last.version !== card.version) handleEvent({ kind: 'plan', sid, version: card.version, decision: 'shown', t });
}

// An event from a hook.
function intake(raw) {
  // The notification for an open card that the session already shows as waiting. Anything else is recorded: a second entry is
  // harmless, a lost one is not.
  if (raw && raw.kind === 'waiting') {
    const card = replies.pending().find(c => c.sid === raw.sid && names(raw.text, c.tool));
    if (card && Core.openWaits(getSession(card.sid).state).some(w => w.text === ASK_TEXT[card.tool])) return { ok: true };
  }
  const hash = raw && raw.planHash;
  if (raw) delete raw.planHash; // not for the log
  const res = handleEvent(raw);
  // The turn is over: a plan nobody approved was turned down. An event from before it was shown says nothing about it.
  if (res.ok && ['prompt', 'stop', 'interrupt', 'session_end'].includes(raw.kind) && !(raw.kind === 'interrupt' && raw.agent)) {
    for (const [k, o] of openPlans) if (o.sid === raw.sid && !(raw.t < o.t)) openPlans.delete(k);
  }
  // ExitPlanMode succeeds only once the user approves. If the page did that, the plan is already decided. Any other
  // plan than the one shown (its ask never got here, or the user edited it) has no version to record.
  if (res.ok && raw.kind === 'tool' && raw.name === 'ExitPlanMode' && raw.ok !== false) {
    const open = openPlans.get(planKey(raw.sid, raw.agent));
    if (open && open.hash === hash) decidePlan(raw.sid, raw.agent, open.version, 'approved');
  }
  return res;
}

// Hold the hook's request until the page answers or the card is withdrawn.
async function askRoute(req, res) {
  const b = JSON.parse(await readBody(req));
  const { id, card, done } = replies.ask(b);
  res.on('close', () => replies.reply(id, { kind: 'released' })); // the hook is gone; does nothing once answered
  const agent = b.agent || null;
  // Skipped only when this prompt's own notification got here a moment before.
  const early = id && Core.openWaits(getSession(b.sid).state).find(w => (w.agent || null) === agent && names(w.text, b.tool) && Date.now() - w.t < 5000);
  if (id && !early) handleEvent({ kind: 'waiting', sid: b.sid, agent, text: ASK_TEXT[b.tool], t: Date.now() });
  const wait = early || (id && getSession(b.sid).state.waiting);
  if (wait) waits.set(card, wait);
  if (id && card.tool === 'ExitPlanMode') showPlan(card);
  return json(res, 200, await done);
}
async function notesRoute(req, res) {
  const { sid, t } = JSON.parse(await readBody(req)), gone = new AbortController();
  // The session ended after this hook started (t): nobody is left to wake. One that ended before is being resumed.
  const s = typeof sid === 'string' && findSession(sid);
  if (s && !live(sid) && !(s.state.meta.last < t)) return json(res, 200, { notes: [] });
  res.on('close', () => { if (!res.writableFinished) gone.abort(); });
  return json(res, 200, { notes: await replies.waitNotes(sid, gone.signal) });
}
function pairConfirm(code) {
  const ok = replies.pairConfirm(code);
  // Tells ask.js --notes that a page on this machine can send notes.
  if (ok) try { fs.writeFileSync(path.join(cfg.dir, 'answering'), ''); } catch (e) { console.error(new Date().toISOString(), 'notes stay off:', e.message); }
  return { ok };
}

// Phone alerts on this device. subscription: what the browser's PushManager gave; check, test and remove need only its endpoint.
async function pushRoute(req, res) {
  const post = req.method === 'POST', b = (post && JSON.parse(await readBody(req))) || {};
  if (!cfg.push) return post ? json(res, 409, { ok: false, enabled: false, error: 'Phone alerts are turned off in config.json.' }) : json(res, 200, { enabled: false, publicKey: '', devices: 0 });
  const fail = (code, error) => json(res, code, { ok: false, error, devices: push.count() });
  try {
    if (!post) return json(res, 200, { enabled: true, publicKey: push.publicKey(), devices: push.count() });
    const { action, subscription: sub } = b, endpoint = sub && sub.endpoint;
    if (action === 'add') {
      const r = push.add(sub);
      if (!r.ok) return fail(400, 'Alerts could not be turned on: ' + r.error + '.');
    } else if (action === 'removeAll') push.removeAll();
    else if (!['test', 'remove', 'check'].includes(action) || typeof endpoint !== 'string') return fail(400, 'That is not something the cockpit can do.');
    else if (action === 'check') return json(res, 200, { ok: true, devices: push.count(), ...push.check(endpoint) });
    else if (action === 'remove') push.remove(endpoint);
    else {
      const r = await push.test(endpoint);
      if (!r.ok) return fail(502, r.status === 404 || r.status === 410 ? 'This device is no longer signed up. Turn alerts on again.'
        : r.status ? 'The push service refused the test (' + r.status + '). Try again later.' : 'The test could not be sent. Check that alerts are on for this device and that the computer is online.');
    }
    return json(res, 200, { ok: true, devices: push.count() });
  } catch (e) { // push.json can't be read or saved
    console.error(new Date().toISOString(), 'push:', e.code || e.message);
    return json(res, 500, { ok: false, error: 'The list of devices (push.json) could not be read or saved, so nothing was changed.' });
  }
}

// The routes behind the sending key.
const REPLY_STATUS = { ok: 200, gone: 410, invalid: 400 };
async function sendRoute(req, res, p) {
  const at = req.method + ' ' + p;
  if (at === 'GET /api/push' || at === 'POST /api/push') return pushRoute(req, res);
  if (at === 'GET /api/replies') return json(res, 200, { cards: replies.pending(), notes: replies.allNotes(),
    // Whether a note can reach each open session: false until its first notes waiter (claude -p never has one).
    canNote: Object.fromEntries([...store.values()].filter(s => live(s.id)).map(s => [s.id, replies.canNote(s.id)])) });
  if (at === 'POST /api/reply') {
    const b = JSON.parse(await readBody(req)), card = replies.pending().find(c => c.id === b.id);
    const decision = { approve: 'approved', sendback: 'sentback' }[b.reply && b.reply.kind], wait = waits.get(card);
    // "Answer in the terminal": still open there. A plan sent back: its own event ends the wait, as a replay will.
    if (decision === 'sentback' || (b.reply && b.reply.kind === 'released')) waits.delete(card);
    const result = replies.reply(b.id, b.reply);
    if (result === 'ok' && decision) decidePlan(card.sid, card.agent, card.version, decision);
    if (wait && decision === 'sentback') { waits.set(card, wait); closeWaits(); } // refused, or no event was recorded
    return json(res, REPLY_STATUS[result], { ok: result === 'ok', result });
  }
  if (at === 'POST /api/note') {
    const b = JSON.parse(await readBody(req));
    if (typeof b.sid !== 'string' || !findSession(b.sid)) return json(res, 404, { ok: false, error: 'no such session' });
    if (findSession(b.sid).state.meta.status === 'ended') return json(res, 409, { ok: false, error: 'That session has ended.' });
    return json(res, 200, { ok: true, id: replies.addNote(b) });
  }
  const m = req.method === 'GET' && /^\/api\/s\/([^/]+)\/(plans|changes)$/.exec(p);
  const s = m && findSession(decodeURIComponent(m[1]));
  if (s && m[2] === 'plans') return json(res, 200, Plans.list(s.id));
  if (s && s.events.length) return changes(res, s);
  return json(res, 404, {});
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
  try {
    const u = new URL(o);
    // The remote name is only ever served over HTTPS (tailscale serve), so plain HTTP from it is foreign.
    if (cfg.remoteHost && u.hostname === cfg.remoteHost) return u.protocol === 'https:' && !u.port;
    return ALLOWED_HOSTS.has(u.host);
  } catch (_) { return false; }
}
function sendOk(req) { return originOk(req) && cfg.sameSecret(req.headers['x-cockpit-send'], SEND_KEY); }

// What changed since the session started, by task. The folder and commit come from the stored session only.
async function changes(res, s) {
  const { head, headCwd, cwd } = s.state.meta;
  let files = [], where, reason, note;
  try {
    where = await Changes.read(headCwd || cwd, head);
    files = where;
    note = where.note;
  } catch (e) {
    if (!e.plain) console.error(new Date().toISOString(), 'changes', e && e.stack || e);
    reason = e.plain ? e.message : 'The changes could not be read.';
  }
  json(res, 200, { files, reason, note, groups: Core.changesByTask(s.state, files, where) });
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

function serveFile(res, file, type, headers, edit) {
  fs.readFile(path.join(WEB, file), (err, buf) => {
    if (err) { if (err.code === 'ENOENT') filesGone(); res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', ...headers });
    res.end(edit ? edit(buf.toString()) : buf);
  });
}

// The cockpit page runs only its own script files, and nothing may frame it (v1.13.0).
const PAGE_HEADERS = { 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'" };
// Only a page this server sends can be a Home Screen app: the file itself, which the demo on GitHub Pages uses, has no such links.
const HOME_LINKS = '<link rel="manifest" href="/manifest.webmanifest">\n<link rel="apple-touch-icon" href="/icon-180.png">\n';
const withHomeLinks = html => html.replace('</head>', HOME_LINKS + '</head>');
const ALLOWED_HOSTS = cfg.allowedHosts(cfg.port, cfg.remoteHost);
// Scripts the page loads, served by basename from this fixed list so nothing else reaches the disk (v1.7.0).
const STATIC = new Map([['core.js', 'text/javascript; charset=utf-8'], ['gantt.js', 'text/javascript; charset=utf-8'], ['page.js', 'text/javascript; charset=utf-8'], ['plan.js', 'text/javascript; charset=utf-8'],
  ['sessions.js', 'text/javascript; charset=utf-8'], ['reply.js', 'text/javascript; charset=utf-8'], ['reply.css', 'text/css; charset=utf-8'],
  ['demo.js', 'text/javascript; charset=utf-8'], ['motion.js', 'text/javascript; charset=utf-8'], ['review.js', 'text/javascript; charset=utf-8'], ['review.css', 'text/css; charset=utf-8'],
  ['share.js', 'text/javascript; charset=utf-8'], ['alerts.js', 'text/javascript; charset=utf-8'], ['qr.js', 'text/javascript; charset=utf-8'], ['sw.js', 'text/javascript; charset=utf-8'], ['manifest.webmanifest', 'application/manifest+json'], ['icon-180.png', 'image/png']]);

const server = http.createServer(async (req, res) => {
  // DNS rebinding guard: a hostile site whose domain now resolves to 127.0.0.1 is same-origin
  // and could send x-cockpit or read the streams, but its requests still carry its own Host.
  if (!ALLOWED_HOSTS.has(String(req.headers.host || '').toLowerCase())) { res.writeHead(421); return res.end('wrong host'); }
  try {
    const url = new URL(req.url, 'http://x'); // throws on a target like "//"
    const p = url.pathname;
    // Before any method branch, so no other key ever reaches a sending route.
    if (SEND_ROUTE.test(p)) return sendOk(req) ? await sendRoute(req, res, p) : json(res, 403, { ok: false });
    // The page's own two calls to get the sending key: the page key, from our own page.
    const pair = req.method + ' ' + p;
    if (pair === 'POST /api/pair/start' || pair === 'GET /api/pair') {
      if (!originOk(req) || !readOk(req, url)) return json(res, 403, { ok: false });
      if (req.method === 'POST') return json(res, 200, { ...replies.pairStart(), cli: path.join(__dirname, 'cli.js') }); // cli: for the command the page shows
      const state = replies.pairPoll(req.headers['x-cockpit-ticket']);
      return json(res, 200, state === 'granted' ? { state, key: SEND_KEY } : { state });
    }
    if (req.method === 'POST') {
      // The header carries the token from cfg.tokenFile, which only this user can read. A web page
      // couldn't send a custom header anyway without a CORS preflight we never answer.
      if (!cfg.sameSecret(req.headers['x-cockpit'], TOKEN)) return json(res, 403, { ok: false });
      if (p === '/api/event') return json(res, 200, intake(JSON.parse(await readBody(req))));
      if (p === '/api/pair/confirm') return json(res, 200, pairConfirm(JSON.parse(await readBody(req)).code));
      if (p === '/api/ask') return await askRoute(req, res);
      if (p === '/api/notes/wait') return await notesRoute(req, res);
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
    if (p === '/api/phone') return json(res, 200, { remoteHost: cfg.remoteHost }); // for the page's QR code of the phone link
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
      sse(res); hangarClients.add(res); sendList(res, JSON.stringify(listSessions())); send(res, 'team', teamStatus());
      res.on('close', () => hangarClients.delete(res));
      return;
    }
    const m = /^\/api\/s\/([^/]+)\/stream$/.exec(p);
    if (m) {
      const s = getSession(decodeURIComponent(m[1]));
      sse(res);
      send(res, 'init', { id: s.id, events: s.events, summaryFooter: cfg.summaryFooter, open: cfg.open, opts: cfg.coreOpts, team: teamStatus() });
      s.clients.add(res);
      sendList(res, JSON.stringify(listSessions()));
      lastActivity = Date.now();
      broadcastHangar();
      res.on('close', () => { s.clients.delete(res); store.dropEmpty(s); if (!s.events.length) push.watch(s.id, null, null); broadcastHangar(); });
      return;
    }
    const base = p.slice(p.lastIndexOf('/') + 1);
    if (STATIC.has(base)) return serveFile(res, base, STATIC.get(base));
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (p === '/' || p.startsWith('/s/')) return serveFile(res, 'index.html', 'text/html; charset=utf-8', PAGE_HEADERS, withHomeLinks);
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
  writeToken();
  push = Push.create({ dir: cfg.dir, enabled: cfg.push, sendKeyHash: cfg.proof(SEND_KEY, 'push') });
  store.loadAll(() => { broadcastHangar(); watchAll(); });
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

// Shut down after a long quiet spell with no one watching. A request held for a live session is activity.
const live = sid => { const s = findSession(sid); return !!s && s.state.meta.status !== 'ended'; };
setInterval(() => {
  if (replies.held(live)) lastActivity = Date.now();
  const watching = hangarClients.size + [...store.values()].reduce((n, s) => n + s.clients.size, 0);
  if (!watching && Date.now() - lastActivity > cfg.idleShutdownHours * 3600e3) process.exit(0);
}, 60e3).unref();
