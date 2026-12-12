// The team board (v1.7.0, #11): a small HTTP(S) server holding the latest snapshot of each member in memory.
// Run it with `node cli.js team-board serve`. Pure store first (createStore), then the server, then the CLI.
// Rules: every remote-keyed lookup is a Map; input is never echoed or logged; a token never leaves this file
// except through init/add/show on stdout.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const net = require('net');
const crypto = require('crypto');

const NAME = /^[A-Za-z0-9._ -]{1,40}$/;
const TOKEN = /^[0-9a-f]{64}$/;
const MAX_BODY = 256 * 1024, MAX_MEMBERS = 50, REPLAY_MAX = 10000, REPLAY_MS = 240e3, CLOCK_MS = 120e3, STALE_MS = 120e3, GONE_MS = 864e5, TICK_MS = 5000;
const DEFAULT_FILE = path.join(process.env.COCKPIT_DIR || path.join(os.homedir(), '.claude', 'cockpit'), 'board.json');

const sha = s => crypto.createHash('sha256').update(s).digest();
const hmacHex = (k, s) => crypto.createHmac('sha256', k).update(s).digest('hex');
// Constant time over digests, so a length difference leaks nothing.
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const rand = () => crypto.randomBytes(32).toString('hex');

/* ---------- validation: every snapshot is rebuilt field by field; anything unexpected is a 400 ---------- */
const SCHEMA = new Error('schema');
const fail = () => { throw SCHEMA; };
const isObj = o => o !== null && typeof o === 'object' && !Array.isArray(o);
// Control, bidi, zero-width and other invisible format characters: C0, C1, soft hyphen, joiners, Hangul
// fillers, word joiner and invisible operators, BOM, specials. The same list as Core.scrub.
const STRIP = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff0-\ufff8]/g;
function obj(o, req, opt) {
  if (!isObj(o)) fail();
  for (const k of Object.keys(o)) if (!req.includes(k) && !(opt && opt.includes(k))) fail();
  for (const k of req) if (!Object.prototype.hasOwnProperty.call(o, k)) fail();
  return o;
}
function num(v, max, nul) {
  if (v === null && nul) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max) fail();
  return v;
}
function str(v, max, nul) {
  if (v === null && nul) return null;
  if (typeof v !== 'string') fail();
  return v.replace(STRIP, '').slice(0, max);
}
function pat(v, re, nul) {
  if (v === null && nul) return null;
  if (typeof v !== 'string' || !re.test(v)) fail();
  return v;
}
function oneOf(v, list) { if (!list.includes(v)) fail(); return v; }
function arr(a, max) { if (!Array.isArray(a) || a.length > max) fail(); return a; }

const SID = /^r-[a-z0-9]{1,30}$/, TID = /^[A-Za-z0-9_.-]{1,20}$/, AID = /^a[0-9]{1,4}$/, BHASH = /^[0-9a-f]{16}$/;
const BIG = 1e15;

function vMission(m) {
  obj(m, ['n', 'label', 'started', 'done', 'eta', 'counts', 'tokens', 'cost', 'tasks', 'agents']);
  const c = obj(m.counts, ['tasks', 'done', 'run', 'blocked', 'stalled']);
  return {
    n: num(m.n, 1e6), label: str(m.label, 200),
    started: num(m.started, BIG, true), done: num(m.done, BIG, true), eta: num(m.eta, BIG, true),
    counts: { tasks: num(c.tasks, 1e6), done: num(c.done, 1e6), run: num(c.run, 1e6), blocked: num(c.blocked, 1e6), stalled: num(c.stalled, 1e6) },
    tokens: num(m.tokens, BIG, true), cost: num(m.cost, 1e9, true),
    tasks: arr(m.tasks, 200).map(tk => {
      obj(tk, ['n', 'subject', 'status', 'started', 'done', 'deps', 'agent', 'stalled']);
      if (typeof tk.stalled !== 'boolean') fail();
      return { n: pat(tk.n, TID), subject: str(tk.subject, 200), status: oneOf(tk.status, ['pending', 'in_progress', 'completed']),
        started: num(tk.started, BIG, true), done: num(tk.done, BIG, true),
        deps: arr(tk.deps, 50).map(d => pat(d, TID)), agent: pat(tk.agent, AID, true), stalled: tk.stalled };
    }),
    agents: arr(m.agents, 100).map(a => {
      obj(a, ['id', 'type', 'status']);
      return { id: pat(a.id, AID), type: str(a.type, 80), status: oneOf(a.status, ['running', 'done', 'failed']) };
    })
  };
}
function vSession(s) {
  obj(s, ['id', 'project', 'projectName', 'branchHash', 'status', 'last', 'missions'], ['branch']);
  const o = { id: pat(s.id, SID), project: str(s.project, 200, true), projectName: str(s.projectName, 80, true) };
  if (s.branch !== undefined) o.branch = str(s.branch, 200);
  o.branchHash = pat(s.branchHash, BHASH, true);
  o.status = oneOf(s.status, ['active', 'waiting', 'idle', 'ended']);
  o.last = num(s.last, BIG, true);
  o.missions = arr(s.missions, 10).map(vMission);
  return o;
}
function validate(b, now) {
  obj(b, ['v', 'member', 'version', 't', 'sessions']);
  if (b.v !== 1) fail();
  const t = num(b.t, now + 300e3);
  if (t < 1) fail();
  return { v: 1, member: pat(b.member, NAME), version: str(b.version, 32), t, sessions: arr(b.sessions, 20).map(vSession) };
}
// What GET /api/board shows: no tasks, no agents.
function summarize(snap) {
  return JSON.stringify(snap.sessions.map(s => {
    const o = { id: s.id, project: s.project, projectName: s.projectName };
    if (s.branch !== undefined) o.branch = s.branch;
    o.branchHash = s.branchHash; o.status = s.status; o.last = s.last;
    o.missions = s.missions.map(m => ({ n: m.n, label: m.label, started: m.started, done: m.done, eta: m.eta, counts: m.counts, tokens: m.tokens, cost: m.cost }));
    return o;
  }));
}

/* ---------- the store: signatures, replay cache, members, cached responses ---------- */
function createStore({ secrets, now }) {
  now = now || Date.now;
  let sec, viewD, rev = 0, cache = null;
  const members = new Map(), replay = new Map(), buckets = new Map();
  const R = (code, reason, headers) => ({ code, reason, headers: headers || {} });

  function reload(s) {
    sec = { master: s.master, view: s.view, members: new Set(s.members) };
    viewD = sha(sec.view);
    replay.clear(); buckets.clear();
    for (const n of Array.from(members.keys())) if (!sec.members.has(n)) members.delete(n);
    rev++; cache = null;
  }
  const memberKey = name => hmacHex(sec.master, 'member\n' + name);
  function purge(n) {
    for (const [k, m] of members) if (n - m.recv > GONE_MS) { members.delete(k); rev++; cache = null; }
  }
  // Per-member bucket, after a valid signature: 60 posts, refilled at one a second.
  function take(name, n) {
    const b = buckets.get(name) || { tok: 60, last: n };
    b.tok = Math.min(60, b.tok + (n - b.last) / 1000); b.last = n;
    buckets.set(name, b);
    if (b.tok < 1) return false;
    b.tok -= 1; return true;
  }

  function publish(method, p, h, raw) {
    try { return doPublish(method, p, h, raw); }
    catch (e) { if (e === SCHEMA) return R(400, 'schema'); throw e; }
  }
  function doPublish(method, p, h, raw) {
    const ts = h['x-team-ts'], sig = h['x-team-sig'];
    if (typeof ts !== 'string' || !/^\d{13}$/.test(ts) || typeof sig !== 'string' || !/^[0-9a-f]{64}$/.test(sig)) return R(401, 'format');
    if (Buffer.byteLength(raw) > MAX_BODY) return R(413, 'size');
    let body, parsed = true;
    try { body = JSON.parse(raw.toString()); } catch (_) { parsed = false; } // answered with 400 once the signature has checked out
    const claimed = parsed && isObj(body) && typeof body.member === 'string' && sec.members.has(body.member) ? body.member : null;
    const msg = 'cockpit-team-v1\n' + method + ' ' + p + '\n' + ts + '\n' + crypto.createHash('sha256').update(raw).digest('hex');
    let who = null;
    for (const c of claimed !== null ? [claimed] : sec.members) if (same(hmacHex(memberKey(c), msg), sig)) who = c;
    if (who === null) return R(401, 'sig');
    const n = now();
    if (Math.abs(n - Number(ts)) > CLOCK_MS) return { ...R(401, 'clock', { 'x-team-error': 'clock' }), member: who };
    if (!take(who, n)) return { ...R(429, 'rate'), member: who };
    for (const [k, exp] of replay) { if (exp > n) break; replay.delete(k); } // insertion order is expiry order
    if (replay.has(sig)) return { ...R(401, 'replay'), member: who };
    if (replay.size >= REPLAY_MAX) return { ...R(429, 'replay-full'), member: who };
    replay.set(sig, n + REPLAY_MS);
    if (!parsed) return { ...R(400, 'json'), member: who };
    const snap = validate(body, n);
    if (snap.member !== who) return { ...R(400, 'schema'), member: who };
    purge(n);
    const old = members.get(who);
    if (old && snap.t <= old.snap.t) return { ...R(409, 'old'), member: who };
    if (!old && members.size >= MAX_MEMBERS) return { ...R(503, 'full'), member: who };
    members.set(who, { snap, recv: n, sessions: summarize(snap), full: JSON.stringify(snap) });
    rev++; cache = null;
    return { ...R(204, 'ok'), member: who, bytes: Buffer.byteLength(raw) };
  }

  const viewOk = h => typeof h['x-team-view'] === 'string' && crypto.timingSafeEqual(sha(h['x-team-view']), viewD);
  const NO = { code: 401, reason: 'view', headers: {}, body: '' };
  const JSONH = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

  function board(h) {
    if (!viewOk(h)) return NO;
    const n = now();
    purge(n);
    const key = rev + '-' + Math.floor(n / TICK_MS);
    if (!cache || cache.key !== key) {
      const parts = [];
      for (const [name, m] of members) {
        const age = n - m.recv;
        parts.push('{"member":' + JSON.stringify(name) + ',"version":' + JSON.stringify(m.snap.version) + ',"last":' + m.recv + ',"age":' + age + ',"stale":' + (age > STALE_MS) + ',"sessions":' + m.sessions + '}');
      }
      cache = { key, etag: '"' + key + '"', body: '{"t":' + n + ',"rev":' + rev + ',"members":[' + parts.join(',') + ']}' };
    }
    const headers = { ...JSONH, etag: cache.etag };
    if (h['if-none-match'] === cache.etag) return { code: 304, reason: 'ok', headers, body: '' };
    return { code: 200, reason: 'ok', headers, body: cache.body };
  }
  function member(h, name) {
    if (!viewOk(h)) return NO;
    const n = now();
    purge(n);
    const m = typeof name === 'string' ? members.get(name) : undefined;
    if (!m) return { code: 404, reason: 'unknown', headers: JSONH, body: '' };
    return { code: 200, reason: 'ok', headers: JSONH, body: m.full.slice(0, -1) + ',"age":' + (n - m.recv) + '}' };
  }

  reload(secrets);
  return { publish, board, member, memberKey, reload, __now: () => now(), __fillReplay: k => { for (let i = 0; i < k; i++) replay.set('fill' + i, now() + REPLAY_MS); } };
}

/* ---------- board.json ---------- */
function loadSecrets(file) {
  let st;
  try { st = fs.statSync(file); } catch (e) { throw new Error('cannot read ' + file + ' (' + e.code + '). Create it with: node cli.js team-board init'); }
  if (process.platform !== 'win32' && (st.mode & 0o077)) throw new Error(file + ' can be read by other users. Run: chmod 600 "' + file + '"');
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { throw new Error(file + ' is not valid JSON (truncated?). Fix it, or run team-board init on a new --file'); }
  if (!isObj(j) || !TOKEN.test(j.master) || !TOKEN.test(j.view) || !Array.isArray(j.members) || !j.members.every(m => typeof m === 'string' && NAME.test(m)))
    throw new Error(file + ' is not a board file: it needs "master" and "view" (64 hex characters) and a "members" list of names');
  return { master: j.master, view: j.view, members: new Set(j.members) };
}
function writeSecrets(file, s) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify({ master: s.master, view: s.view, members: Array.from(s.members) }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; }
}

/* ---------- the server ---------- */
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";
function baseHeaders(tls) {
  const h = { 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin', 'cache-control': 'no-store' };
  if (tls) h['strict-transport-security'] = 'max-age=31536000';
  return h;
}
const WEB = path.join(__dirname, '..', 'web');
const STATIC = new Map([['/', ['board.html', 'text/html; charset=utf-8']], ['/board.css', ['board.css', 'text/css; charset=utf-8']],
  ['/board-page.js', ['board-page.js', 'text/javascript; charset=utf-8']], ['/core.js', ['core.js', 'text/javascript; charset=utf-8']], ['/gantt.js', ['gantt.js', 'text/javascript; charset=utf-8']]]);

// The Nth X-Forwarded-For entry from the right, if it is an IP address; otherwise the socket's address.
function clientIp(xff, remote, n) {
  if (n > 0 && typeof xff === 'string') {
    const c = xff.split(',').map(s => s.trim())[xff.split(',').length - n];
    if (c && net.isIP(c)) return c;
  }
  return String(remote || 'unknown').replace(/^::ffff:/, '');
}
const isLoopback = h => h === 'localhost' || h === '::1' || /^127\./.test(h);
const clean = s => String(s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').slice(0, 64);
const hostName = h => typeof h === 'string' ? h.toLowerCase().replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1') : '';

function serve(o) {
  const tls = !!(o.cert && o.key);
  const host = o.host || '127.0.0.1';
  if (!isLoopback(host) && !tls) throw new Error('refusing to listen on ' + host + ' without TLS: pass --cert and --key, or bind to 127.0.0.1 behind a TLS proxy');
  const file = o.file || DEFAULT_FILE;
  const store = createStore({ secrets: loadSecrets(file) });
  const T = Object.assign({ ms: 10000, maxConnections: 256 }, o.limits);
  const trust = Number(o.trustProxy) > 0 ? Number(o.trustProxy) : 0;
  const publicHost = o.publicHost ? String(o.publicHost).toLowerCase() : null;
  const out = o.log || (l => process.stdout.write(l + '\n'));
  const log = (ev, f) => out('board ' + new Date().toISOString() + ' ' + ev + Object.keys(f || {}).map(k => ' ' + k + '=' + clean(f[k])).join(''));
  const hdr = baseHeaders(tls);

  const ips = new Map(); // failed-request buckets per IP, bounded
  function failed(ip) {
    let b = ips.get(ip);
    if (!b) { if (ips.size >= 10000) ips.delete(ips.keys().next().value); b = { tok: 30, last: Date.now() }; ips.set(ip, b); }
    const n = Date.now();
    b.tok = Math.min(30, b.tok + (n - b.last) / 2000); b.last = n;
    if (b.tok < 1) return true;
    b.tok -= 1; return false;
  }
  const send = (res, code, h, body) => { res.writeHead(code, { ...hdr, ...h }); res.end(body); };
  // A failed request costs its IP a token. An empty bucket only changes the answer and silences the log; a request
  // that verifies is never refused for the IP's earlier failures (so a flood can't lock a member out).
  function answer(res, r, ip, ev, extra) {
    if (r.code === 401 || r.code === 400) {
      if (failed(ip)) return send(res, 429, { connection: 'close' });
      log('reject', { ev, reason: r.reason, ip, member: r.member || '-' });
    } else if (extra) log(ev, { ip, member: r.member || '-', code: r.code, bytes: r.bytes || 0, reason: r.reason });
    send(res, r.code, r.headers, r.body || '');
  }

  function readBody(req, res, ip) {
    const cl = req.headers['content-length'];
    const tooBig = () => { send(res, 413, { connection: 'close' }); res.once('finish', () => req.socket.destroy()); };
    if (cl !== undefined && (!/^\d+$/.test(cl) || Number(cl) > MAX_BODY)) return tooBig();
    const chunks = []; let total = 0, done = false;
    const timer = setTimeout(() => { if (!done) { done = true; send(res, 408, { connection: 'close' }); res.once('finish', () => req.socket.destroy()); } }, T.ms);
    req.on('data', c => {
      if (done) return;
      total += c.length;
      if (total > MAX_BODY) { done = true; clearTimeout(timer); tooBig(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      clearTimeout(timer);
      if (done) return;
      done = true;
      const r = store.publish('POST', '/api/publish', req.headers, Buffer.concat(chunks));
      answer(res, r, ip, 'publish', true);
    });
    req.on('error', () => { clearTimeout(timer); done = true; }); // the client went away; nothing to answer
  }

  function route(req, res) {
    if (publicHost && hostName(req.headers.host) !== publicHost) return send(res, 421, {});
    if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { allow: 'GET, POST' });
    if (req.headers['content-length'] !== undefined && req.headers['transfer-encoding'] !== undefined) return send(res, 400, { connection: 'close' });
    const ip = clientIp(req.headers['x-forwarded-for'], req.socket.remoteAddress, trust);
    const url = req.url;
    if (req.method === 'POST') {
      if (url === '/api/publish') return readBody(req, res, ip);
      return send(res, 404, {});
    }
    const st = STATIC.get(url);
    if (st) {
      fs.readFile(path.join(WEB, st[0]), (err, data) => {
        if (err) return send(res, 404, {});
        send(res, 200, { 'content-type': st[1], 'cache-control': 'no-cache' }, data);
      });
      return;
    }
    if (url === '/api/board') return answer(res, store.board(req.headers), ip, 'board');
    if (url.startsWith('/api/member/')) {
      let name;
      try { name = decodeURIComponent(url.slice(12)); } catch (_) { return send(res, 404, {}); }
      return answer(res, store.member(req.headers, name), ip, 'member');
    }
    send(res, 404, {});
  }
  const handler = (req, res) => {
    try { route(req, res); }
    catch (e) {
      log('error', { reason: 'handler' });
      if (!res.headersSent) send(res, 500, {}); else res.destroy();
    }
  };

  const opts = { connectionsCheckingInterval: Math.min(1000, Math.max(100, T.ms / 2)), maxHeaderSize: 16384 };
  const srv = tls
    ? https.createServer({ ...opts, cert: fs.readFileSync(o.cert), key: fs.readFileSync(o.key), minVersion: 'TLSv1.2' }, handler)
    : http.createServer(opts, handler);
  srv.headersTimeout = T.ms; srv.requestTimeout = T.ms; srv.keepAliveTimeout = T.ms; srv.maxHeadersCount = 50; srv.maxConnections = T.maxConnections;
  // Our own header deadline per connection: a client that never finishes its request line and headers is cut at T.ms,
  // whatever the Node version's own timeout checks do. Re-armed after each response for keep-alive.
  const hdrTimers = new Map();
  const arm = sock => { clearTimeout(hdrTimers.get(sock)); hdrTimers.set(sock, setTimeout(() => sock.destroy(), T.ms)); };
  srv.on('connection', sock => { arm(sock); sock.once('close', () => { clearTimeout(hdrTimers.get(sock)); hdrTimers.delete(sock); }); });
  srv.on('request', (req, res) => {
    const sock = req.socket._parent || req.socket; // the TLS socket wraps the raw one
    clearTimeout(hdrTimers.get(sock));
    res.once('finish', () => { if (hdrTimers.has(sock)) arm(sock); });
  });
  srv.on('clientError', (err, socket) => {
    if (socket.writable && !socket.destroyed) socket.end('HTTP/1.1 400 Bad Request\r\n' + Object.keys(hdr).map(k => k + ': ' + hdr[k] + '\r\n').join('') + 'connection: close\r\ncontent-length: 0\r\n\r\n');
    else socket.destroy();
  });

  // board.json changes (rotate, add, remove) apply within about 2 s. A file that went bad fails closed: no tokens
  // are valid until it is fixed.
  const fsig = () => { try { const s = fs.statSync(file); return s.mtimeMs + ':' + s.size + ':' + s.ino; } catch (e) { return 'err:' + e.code; } };
  let last = fsig();
  const watch = setInterval(() => {
    const s = fsig();
    if (s === last) return;
    last = s;
    try { store.reload(loadSecrets(file)); log('reload', {}); }
    catch (_) { store.reload({ master: rand(), view: rand(), members: [] }); log('reload-failed', { reason: 'board-file' }); }
  }, 2000);
  watch.unref();
  srv.on('close', () => clearInterval(watch));
  srv.store = store;
  srv.listen(o.port === undefined ? 47780 : o.port, host, () => log('listening', { host, port: srv.address().port, tls }));
  return srv;
}

/* ---------- CLI: node cli.js team-board <init | add | remove | rotate | show | serve> ---------- */
function cli(argv) {
  const f = {}, pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq > 0) f[a.slice(2, eq)] = a.slice(eq + 1); else f[a.slice(2)] = argv[++i];
  }
  const file = f.file || DEFAULT_FILE, [cmd, arg] = pos;
  let url = f['public-host'] ? 'https://' + f['public-host'] : (f.cert ? 'https' : 'http') + '://' + (f.host || '127.0.0.1') + ':' + (f.port || 47780);
  if (f.url !== undefined) {
    // The address members post to and viewers open: same rules as the publisher, and the board at the root.
    const u = require('./team.js').parseUrl(f.url);
    if (!u || u.pathname !== '/') throw new Error('--url must be https://host[:port] (or http to a loopback address), with no path, query or credentials');
    url = u.origin;
  }
  const key = (s, n) => hmacHex(s.master, 'member\n' + n);
  const link = s => 'Share link (give it to viewers): ' + url + '/#k=' + s.view;
  const snippet = (s, n) => 'Put this in ~/.claude/cockpit/config.json on ' + n + "'s machine:\n" + JSON.stringify({ team: { url, name: n, postToken: key(s, n) } }, null, 2);
  const usage = 'Usage: node cli.js team-board <init | add <name> | remove <name> | rotate view|master | show | serve [--port 47780] [--host 127.0.0.1] [--cert f --key f] [--trust-proxy N] [--public-host name] [--url https://host[:port]] [--file path]>';
  const say = console.log;
  if (cmd === 'serve') {
    const srv = serve({ port: f.port === undefined ? 47780 : Number(f.port), host: f.host, cert: f.cert, key: f.key, trustProxy: f['trust-proxy'], publicHost: f['public-host'], file });
    srv.on('error', e => { console.error('Team board: ' + e.message); process.exit(1); });
    return;
  }
  if (cmd === 'init') {
    if (fs.existsSync(file)) throw new Error(file + ' already exists; use rotate, or pass another --file');
    const s = { master: rand(), view: rand(), members: new Set() };
    writeSecrets(file, s);
    say('Created ' + file + '\nView token: ' + s.view + '\n' + link(s) + '\nNext: node cli.js team-board add <name>');
    return;
  }
  const s = loadSecrets(file);
  const save = () => writeSecrets(file, s);
  if (cmd === 'add') {
    if (typeof arg !== 'string' || !NAME.test(arg)) throw new Error('a member name is 1 to 40 letters, digits, spaces, dots, dashes or underscores');
    s.members.add(arg); save();
    say(snippet(s, arg) + '\n' + link(s));
  } else if (cmd === 'remove') {
    if (!s.members.delete(arg)) throw new Error('no member ' + clean(arg));
    save(); say('Removed ' + arg + ': their key stops working within about 2 seconds.');
  } else if (cmd === 'rotate' && arg === 'view') {
    s.view = rand(); save(); say('New view token: ' + s.view + '\n' + link(s) + '\nOld share links stop working within about 2 seconds.');
  } else if (cmd === 'rotate' && arg === 'master') {
    s.master = rand(); save();
    say('Every member key changed. Send each member their new settings:');
    for (const n of s.members) say('\n' + snippet(s, n));
  } else if (cmd === 'show') {
    say('Board file: ' + file + '\nView token: ' + s.view + '\n' + link(s) + '\nMembers: ' + (s.members.size ? '' : '(none)'));
    for (const n of s.members) say('\n' + snippet(s, n));
  } else say(usage);
}

// `node cli.js demo --team`: a throwaway board on 127.0.0.1 with two simulated members (alex and sam) on
// the same project and branch, so the red "same branch" callout shows. Snapshots go through the real
// signed /api/publish path every 20 s. Secrets live in a temp folder that stop() removes.
async function demoTeam(o = {}) {
  const Core = require('../web/core.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-team-demo-'));
  const file = path.join(dir, 'board.json');
  const sec = { master: crypto.randomBytes(32).toString('hex'), view: crypto.randomBytes(32).toString('hex'), members: new Set(['alex', 'sam']) };
  writeSecrets(file, sec);
  const srv = serve({ port: o.port === undefined ? 47780 : o.port, host: '127.0.0.1', file, log: o.log || (() => {}) });
  await new Promise((resolve, reject) => { if (srv.listening) resolve(); else { srv.once('listening', resolve); srv.once('error', reject); } });
  const port = srv.address().port;
  const project = 'github.com/acme/portal', branchHash = hmacHex(project, 'feat/passkeys').slice(0, 16);
  const script = Core.demoScript();
  function stateFor(share) {
    const st = Core.createState({}), evs = script.slice(0, Math.max(1, Math.floor(script.length * share)));
    let t = Date.now() - evs.reduce((n, e) => n + e[0], 0);
    for (const [delay, ev] of evs) { t += delay; Core.apply(st, Object.assign({ sid: 'demo', t }, ev)); }
    return st;
  }
  const members = [['alex', stateFor(1)], ['sam', stateFor(0.6)]];
  function post(name, st) {
    const body = JSON.stringify(Core.teamSnapshot([{ state: st, projectId: project, branchHash, runId: 'r-' + name }], { member: name, version: 'demo', shareLabels: true, now: Date.now() }));
    const ts = String(Date.now());
    const sig = hmacHex(hmacHex(sec.master, 'member\n' + name), 'cockpit-team-v1\nPOST /api/publish\n' + ts + '\n' + sha(body).toString('hex'));
    return new Promise(resolve => {
      const r = http.request({ host: '127.0.0.1', port, path: '/api/publish', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-team-ts': ts, 'x-team-sig': sig } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      r.on('error', () => resolve(0)); r.end(body);
    });
  }
  const tick = () => Promise.all(members.map(([n, st]) => post(n, st)));
  const codes = await tick();
  if (codes.some(c => c !== 204)) throw new Error('the demo board refused a snapshot (' + codes.join(', ') + ')');
  const timer = setInterval(tick, 20e3); if (timer.unref && o.unref !== false) timer.unref();
  return {
    link: 'http://127.0.0.1:' + port + '/#k=' + sec.view,
    stop: () => new Promise(r => { clearInterval(timer); if (srv.closeAllConnections) srv.closeAllConnections(); srv.close(() => { fs.rmSync(dir, { recursive: true, force: true }); r(); }); })
  };
}

module.exports = { demoTeam, createStore, serve, cli, loadSecrets, writeSecrets, clientIp, baseHeaders, DEFAULT_FILE };
