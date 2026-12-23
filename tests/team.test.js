'use strict';
// The team publisher (v1.7.0, issue #11): settings rules, transport, timing, hostile boards, secrecy.
// Ephemeral ports and temp COCKPIT_DIRs only, so it can run next to other test files.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { setTimeout: sleep } = require('timers/promises');

const ROOT = path.join(__dirname, '..', 'mission-cockpit');
const Team = require(path.join(ROOT, 'scripts', 'team.js'));
const Core = require(path.join(ROOT, 'web', 'core.js'));
const SERVER = path.join(ROOT, 'scripts', 'server.js');
const PRELOAD = path.join(__dirname, 'fixtures', 'preload-net.js');

const TOKEN = crypto.randomBytes(32).toString('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-team-'));
const sha = d => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest('hex');
const noGit = { projectFor: () => 'github.com/acme/widgets' };

// ---------- fakes ----------
function clockFake() {
  let now = 1.7e12, n = 0, q = [];
  return {
    now: () => now,
    setTimeout(fn, ms) { const h = { at: now + ms, fn, id: ++n }; q.push(h); return h; },
    clearTimeout(h) { q = q.filter(x => x !== h); },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        q.sort((a, b) => a.at - b.at || a.id - b.id);
        const h = q[0];
        if (!h || h.at > end) break;
        q.shift(); now = Math.max(now, h.at); h.fn();
        await new Promise(r => setImmediate(r));
      }
      now = end;
    }
  };
}
function session(over = {}) {
  const t = Date.now();
  const state = Core.replay([{ kind: 'session_start', cwd: '/work/secret-proj', branch: 'feat/x', t }], {});
  Object.assign(state.meta, over);
  return { id: 'secret-sid-123', state, events: [{}] };
}
function fakeSessions(list) {
  const ls = [];
  return { all: () => list, onChange: fn => ls.push(fn), fire: () => ls.forEach(f => f(list[0], {})) };
}
const cfgOf = team => ({ version: '1.7.0', team: { shareLabels: true, ...team } });
const good = { url: 'https://board.example.com', name: 'Ana', postToken: TOKEN };

// A board on a loopback ephemeral port. reply(req, res, body, n) decides the answer; every request is recorded
// with its signature checked exactly as the spec says.
async function board(reply = (q, r) => r.end('{}'), tls) {
  const seen = [];
  const handler = (req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const ts = req.headers['x-team-ts'];
      const want = hmac(TOKEN, 'cockpit-team-v1\nPOST /api/publish\n' + ts + '\n' + sha(body));
      const rec = { method: req.method, url: req.url, headers: req.headers, body, sigOk: req.headers['x-team-sig'] === want, tsOk: /^\d{13}$/.test(ts || '') };
      seen.push(rec);
      reply(rec, res, seen.length);
    });
  };
  const s = tls ? https.createServer(tls, handler) : http.createServer(handler);
  s.on('connection', c => c.on('error', () => {})); // a destroyed stalled request is expected
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  return { seen, port, url: `${tls ? 'https' : 'http'}://127.0.0.1:${port}`, close: () => { s.closeAllConnections && s.closeAllConnections(); s.close(); } };
}
async function freePort() {
  const s = net.createServer();
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const p = s.address().port; await new Promise(r => s.close(r)); return p;
}
// Generous: it only matters when a CI runner is slow (a 6 s limit flaked on Windows, PR #103).
async function until(fn, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = fn(); if (v) return v; }
  throw new Error('condition not met in ' + ms + ' ms');
}

// ---------- settings ----------
test('valid settings start a publisher; nothing is sent until a send is due', () => {
  for (const url of ['https://board.example.com', 'https://board.example.com:8443/x', 'http://localhost:9', 'http://127.0.0.1:9', 'http://127.5.5.5:9', 'http://[::1]:9']) {
    let called = 0;
    const h = Team.start({ cfg: cfgOf({ ...good, url }), sessions: fakeSessions([]), Core, gitremote: noGit, timers: clockFake(), request: () => { called++; } });
    assert.ok(h, url); assert.equal(h.status().on, true); assert.equal(called, 0); h.stop();
  }
});

test('URL rules: https or literal loopback http, no userinfo, query or fragment', () => {
  const bad = ['http://board.example.com', 'http://localhost.evil.com', 'http://127.0.0.1.evil.com', 'http://localhost@evil.com', 'https://u:p@board.example.com',
    'https://user@board.example.com', 'https://board.example.com/?a=1', 'https://board.example.com?', 'https://board.example.com/#x', 'ftp://127.0.0.1', 'javascript:1', 'board.example.com', '', 42];
  for (const url of bad) {
    let called = 0; const logs = [];
    const h = Team.start({ cfg: cfgOf({ ...good, url }), sessions: fakeSessions([session()]), Core, gitremote: noGit, timers: clockFake(), log: m => logs.push(m), request: () => { called++; } });
    assert.equal(h, null, String(url)); assert.equal(called, 0);
    assert.ok(logs.every(l => !String(url) || !l.includes(String(url)) || !url), 'the url is not logged');
  }
});

test('incomplete or invalid settings publish nothing', async () => {
  const variants = [{}, { url: good.url }, { name: good.name }, { postToken: TOKEN }, { url: good.url, name: good.name }, { url: good.url, postToken: TOKEN },
    { name: good.name, postToken: TOKEN }, { ...good, name: '' }, { ...good, name: 'x'.repeat(41) }, { ...good, name: 'bad/name' }, { ...good, name: 'a\nb' },
    { ...good, postToken: TOKEN.toUpperCase() }, { ...good, postToken: TOKEN.slice(1) }, { ...good, postToken: TOKEN + 'a' }, { ...good, postToken: 7 }];
  const clock = clockFake();
  for (const team of variants) {
    let called = 0;
    const h = Team.start({ cfg: cfgOf(team), sessions: fakeSessions([session()]), Core, gitremote: noGit, timers: clock, request: () => { called++; } });
    assert.equal(h, null, JSON.stringify(team));
    await clock.advance(10 * 60e3);
    assert.equal(called, 0);
  }
  assert.equal(Team.start({ cfg: cfgOf({ ...good, off: true }), sessions: fakeSessions([]), Core, gitremote: noGit }), null, 'COCKPIT_TEAM=off');
  assert.equal(Team.start({ cfg: { version: '1' }, sessions: fakeSessions([]), Core, gitremote: noGit }), null, 'no team block');
});

test('config.js: only the file supplies settings; the environment can only tighten', () => {
  const cfg = require(path.join(ROOT, 'scripts', 'config.js'));
  const file = { team: { url: 'https://b.example.com', name: 'Ana', postToken: TOKEN, caFile: '/x.pem' } };
  const envOnly = cfg.teamSettings({}, { COCKPIT_TEAM_URL: good.url, COCKPIT_TEAM_NAME: 'Ana', COCKPIT_TEAM_POST_TOKEN: TOKEN, COCKPIT_TEAM: 'on' });
  assert.equal(envOnly.url, undefined); assert.equal(envOnly.name, undefined); assert.equal(envOnly.postToken, undefined);
  const full = cfg.teamSettings(file, {});
  assert.deepEqual([full.url, full.name, full.postToken, full.caFile, full.shareLabels, full.off], ['https://b.example.com', 'Ana', TOKEN, '/x.pem', true, false]);
  assert.equal(cfg.teamSettings(file, { COCKPIT_TEAM_SHARE_LABELS: '0' }).shareLabels, false);
  assert.equal(cfg.teamSettings(file, { COCKPIT_TEAM_SHARE_LABELS: '1' }).shareLabels, true);
  assert.equal(cfg.teamSettings({ team: { ...file.team, shareLabels: false } }, { COCKPIT_TEAM_SHARE_LABELS: '1' }).shareLabels, false, 'env cannot loosen');
  assert.equal(cfg.teamSettings(file, { COCKPIT_TEAM: 'off' }).off, true);
  assert.equal(cfg.teamSettings({ team: { url: 5, name: {}, postToken: [] } }, {}).url, undefined);
});

test('a certificate-check override refuses to publish', async () => {
  let called = 0; const logs = [];
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // guardrail-ok: proving the publisher refuses to run when this is set
  try {
    const clock = clockFake();
    const h = Team.start({ cfg: cfgOf(good), sessions: fakeSessions([session()]), Core, gitremote: noGit, timers: clock, log: m => logs.push(m), request: () => { called++; } });
    assert.ok(h);
    assert.deepEqual([h.status().on, h.status().last], [false, 'tls']);
    await h.flush(); await clock.advance(120e3);
    assert.equal(called, 0);
    assert.equal(logs.length, 1);
  } finally { delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; }
});

test('caFile must be one small PEM', () => {
  const dir = tmp();
  try {
    const mk = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };
    const one = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n';
    const start = caFile => Team.start({ cfg: cfgOf({ ...good, caFile }), sessions: fakeSessions([]), Core, gitremote: noGit, timers: clockFake() });
    assert.ok(start(mk('ok.pem', one)));
    assert.equal(start(mk('two.pem', one + one)), null);
    assert.equal(start(mk('big.pem', one + 'x'.repeat(70000))), null);
    assert.equal(start(path.join(dir, 'missing.pem')), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- timing (fake clock, fake request) ----------
function harness(results, over = {}) {
  const clock = clockFake(), sessions = fakeSessions(over.list || [session()]), times = [], logs = [];
  let i = 0;
  const request = async () => { times.push(clock.now()); const r = typeof results === 'function' ? results(i) : results; i++; return r; };
  const h = Team.start({ cfg: cfgOf(good), sessions, Core, gitremote: noGit, timers: clock, request, log: m => logs.push(m) });
  return { clock, sessions, times, logs, h, t0: clock.now() };
}

test('a change sends within 2 s, at most one send every 5 s', async () => {
  const { clock, sessions, times, h } = harness({ status: 200 });
  await clock.advance(1999); assert.equal(times.length, 0);
  await clock.advance(1); assert.equal(times.length, 1);
  sessions.fire(); // 2 s after the first send: the 5 s floor wins
  await clock.advance(4999); assert.equal(times.length, 1);
  await clock.advance(1); assert.equal(times.length, 2);
  assert.equal(times[1] - times[0], 5000);
  for (let k = 0; k < 20; k++) { sessions.fire(); await clock.advance(100); } // a burst coalesces
  await clock.advance(10e3); assert.equal(times.length, 3);
  h.stop();
});

test('a lone change is sent 2 s later', async () => {
  const { clock, sessions, times, h } = harness({ status: 200 });
  await clock.advance(2000); await clock.advance(30e3);
  assert.equal(times.length, 1);
  sessions.fire();
  await clock.advance(1999); assert.equal(times.length, 1);
  await clock.advance(1); assert.equal(times.length, 2);
  h.stop();
});

test('failures back off 5, 10, 20 ... capped at 300 s', async () => {
  const { clock, times, h, logs } = harness({ status: 503 });
  await clock.advance(2000 + 5e3 + 10e3 + 20e3 + 40e3 + 80e3 + 160e3 + 300e3 * 3);
  const diffs = times.slice(1).map((t, k) => (t - times[k]) / 1000);
  assert.deepEqual(diffs.slice(0, 8), [5, 10, 20, 40, 80, 160, 300, 300]);
  assert.equal(h.status().last, 'retrying');
  assert.equal(logs.filter(l => /retrying/.test(l)).length, 1, 'one log line for the state, not one per failure');
  h.stop();
});

test('recovery resets the backoff', async () => {
  const { clock, times, h } = harness(i => ({ status: i < 3 ? 500 : 200 }));
  await clock.advance(2000 + 5e3 + 10e3);
  assert.equal(times.length, 3);
  await clock.advance(20e3); assert.equal(h.status().last, 'sent');
  await clock.advance(60e3 - 1); assert.equal(times.length, 4);
  await clock.advance(1); assert.equal(times.length, 5);
  h.stop();
});

test('an idle member heartbeats every 60 s; an ended session does not', async () => {
  const idle = harness({ status: 200 }, { list: [session({ status: 'idle' })] });
  await idle.clock.advance(2000); assert.equal(idle.times.length, 1);
  await idle.clock.advance(59999); assert.equal(idle.times.length, 1);
  await idle.clock.advance(1); assert.equal(idle.times.length, 2);
  await idle.clock.advance(60e3); assert.equal(idle.times.length, 3);
  idle.h.stop();
  const ended = harness({ status: 200 }, { list: [session({ status: 'ended' })] });
  await ended.clock.advance(5 * 60e3);
  assert.equal(ended.times.length, 1, 'only the change itself');
  ended.h.stop();
  const none = harness({ status: 200 }, { list: [] });
  await none.clock.advance(5 * 60e3);
  assert.equal(none.times.length, 0, 'no sessions, nothing to say');
  none.h.stop();
});

test('statuses: sent, clock, refused, retrying, tls', async () => {
  const cases = [[{ status: 200 }, 'sent'], [{ status: 401, teamError: 'clock' }, 'clock'], [{ status: 401, teamError: '' }, 'refused'],
    [{ status: 403, teamError: 'clock' }, 'refused'], [{ status: 301 }, 'retrying'], [{ status: 500 }, 'retrying'], [{ error: 'ECONNREFUSED' }, 'retrying'],
    [{ error: 'DEPTH_ZERO_SELF_SIGNED_CERT' }, 'tls']];
  for (const [res, want] of cases) {
    const { clock, h } = harness(res);
    await clock.advance(2000);
    assert.equal(h.status().last, want, JSON.stringify(res));
    assert.equal(h.status().host, 'board.example.com');
    h.stop();
  }
  const { clock, h } = harness(() => { throw new Error('boom'); });
  await clock.advance(2000);
  assert.equal(h.status().last, 'retrying', 'a throwing transport is just a failure');
  h.stop();
});

test('status changes are logged once, without the token or a path', async () => {
  const { clock, logs, h } = harness(i => ({ status: i % 2 ? 500 : 200 }));
  await clock.advance(60e3 * 6);
  assert.ok(logs.length >= 3);
  for (let k = 1; k < logs.length; k++) assert.notEqual(logs[k], logs[k - 1], 'no repeated line');
  assert.ok(logs.every(l => !l.includes(TOKEN) && !l.includes('/api/publish')));
  h.stop();
});

// ---------- transport (real http against a local board) ----------
function realStart(url, over = {}) {
  const logs = [], list = over.list || [session()];
  const h = Team.start({ cfg: cfgOf({ ...good, url, ...(over.team || {}) }), sessions: fakeSessions(list), Core, gitremote: noGit, log: m => logs.push(m), deadlineMs: over.deadlineMs });
  return { h, logs };
}

test('the post is signed exactly as specified and carries only the scrubbed snapshot', async () => {
  const b = await board();
  const { h } = realStart(b.url);
  try {
    await h.flush();
    assert.equal(b.seen.length, 1);
    const r = b.seen[0];
    assert.deepEqual([r.method, r.url, r.sigOk, r.tsOk], ['POST', '/api/publish', true, true]);
    assert.match(r.headers['content-type'], /^application\/json/);
    assert.equal(h.status().last, 'sent');
    const snap = JSON.parse(r.body);
    assert.equal(snap.v, 1); assert.equal(snap.member, 'Ana'); assert.equal(snap.version, '1.7.0');
    for (const leak of ['secret-sid-123', '/work/secret-proj', TOKEN]) assert.ok(!r.body.includes(leak), 'leaked ' + leak);
    assert.match(r.body, /r-[0-9a-f]{6}/);
    assert.ok(r.body.includes(hmac('github.com/acme/widgets', 'feat/x').slice(0, 16)), 'branch hash is HMAC(projectId, branch)');
    assert.equal(snap.sessions[0].project, 'github.com/acme/widgets');
  } finally { h.stop(); b.close(); }
});

test('no project: project and branch hash are null', async () => {
  const b = await board();
  const logs = [];
  const h = Team.start({ cfg: cfgOf({ ...good, url: b.url }), sessions: fakeSessions([session()]), Core, gitremote: { projectFor: () => null }, log: m => logs.push(m) });
  try {
    await h.flush();
    const s0 = JSON.parse(b.seen[0].body).sessions[0];
    assert.deepEqual([s0.project, s0.branchHash], [null, null]);
  } finally { h.stop(); b.close(); }
});

test('shareLabels false is passed to the snapshot', async () => {
  const b = await board();
  const { h } = realStart(b.url, { team: { shareLabels: false } });
  try {
    await h.flush(); assert.equal(b.seen.length, 1);
    assert.ok(!b.seen[0].body.includes('feat/x') && !b.seen[0].body.includes('Task #1 '), 'no branch name with labels off');
    assert.ok(b.seen[0].body.includes(hmac('github.com/acme/widgets', 'feat/x').slice(0, 16)), 'the hash is still sent');
  } finally { h.stop(); b.close(); }
});

test('a redirect is not followed and counts as a failure', async () => {
  const target = await board();
  const b = await board((q, r) => { r.writeHead(301, { location: target.url + '/api/publish' }); r.end(); });
  const { h } = realStart(b.url);
  try {
    await h.flush(); await sleep(200);
    assert.equal(target.seen.length, 0);
    assert.equal(h.status().last, 'retrying');
  } finally { h.stop(); b.close(); target.close(); }
});

test('hostile board: huge body, Retry-After, Set-Cookie, a 30x - bounded, one log line per change', async () => {
  const b = await board((q, r) => {
    r.writeHead(302, { 'retry-after': '9000000000', 'set-cookie': 'sid=evil; Path=/', location: 'http://evil.invalid/' });
    const chunk = Buffer.alloc(64 * 1024, 120);
    let n = 0; const pump = () => { while (n++ < 300) { if (!r.write(chunk)) return r.once('drain', pump); } r.end(); };
    pump();
  });
  const { h, logs } = realStart(b.url, { deadlineMs: 2000 });
  try {
    const t0 = Date.now();
    for (let k = 0; k < 3; k++) await h.flush();
    assert.ok(Date.now() - t0 < 4000);
    assert.equal(h.status().last, 'retrying');
    assert.equal(logs.filter(l => /retrying/.test(l)).length, 1);
    assert.ok(!logs.some(l => /evil|sid=/.test(l)));
  } finally { h.stop(); b.close(); }
});

test('a stalled board is cut off at the deadline and the caller never waits', async () => {
  const b = await board(() => {}); // never answers
  const { h } = realStart(b.url, { deadlineMs: 300 });
  try {
    const t0 = Date.now();
    const p = h.flush();
    assert.ok(Date.now() - t0 < 100, 'flush returns a promise at once');
    await p;
    const dt = Date.now() - t0;
    assert.ok(dt >= 250 && dt < 2000, 'cut off near the deadline: ' + dt);
    assert.equal(h.status().last, 'retrying');
  } finally { h.stop(); b.close(); }
});

// ---------- TLS ----------
let cert = null;
(function makeCert() {
  const dir = tmp();
  try {
    const key = path.join(dir, 'k.pem'), crt = path.join(dir, 'c.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '2', '-subj', '/CN=127.0.0.1',
      '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' } });
    cert = { key: fs.readFileSync(key), cert: fs.readFileSync(crt), file: path.join(os.tmpdir(), 'cockpit-team-ca-' + process.pid + '.pem') };
    fs.writeFileSync(cert.file, cert.cert);
  } catch (e) {
    console.log('# team TLS tests skipped: could not generate a test certificate with openssl (' + (e.code || e.message) + ')');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})();
test.after(() => { if (cert) fs.rmSync(cert.file, { force: true }); });

test('a self-signed board is refused, and accepted only with caFile', { skip: cert ? false : 'openssl unavailable: no test certificate' }, async () => {
  const b = await board((q, r) => r.end('{}'), { key: cert.key, cert: cert.cert });
  try {
    const a = realStart(b.url);
    await a.h.flush();
    assert.equal(b.seen.length, 0, 'the board saw no request: the handshake failed');
    assert.equal(a.h.status().last, 'tls');
    a.h.stop();
    const c = realStart(b.url, { team: { caFile: cert.file } });
    await c.h.flush();
    assert.equal(b.seen.length, 1); assert.ok(b.seen[0].sigOk);
    assert.equal(c.h.status().last, 'sent');
    c.h.stop();
  } finally { b.close(); }
});

// ---------- the real server ----------
async function spawnServer({ team, env = {}, preload } = {}) {
  const dir = tmp(), port = await freePort(), logFile = path.join(dir, 'server.log');
  if (team) fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ team }));
  const base = { ...process.env };
  for (const k of Object.keys(base)) if (/^COCKPIT_|^NODE_OPTIONS$/.test(k)) delete base[k];
  const netLog = path.join(dir, 'net.log');
  const e = { ...base, COCKPIT_PORT: String(port), COCKPIT_DIR: dir, COCKPIT_NO_BROWSER: '1', ...env };
  if (preload) { e.PRELOAD_NET_LOG = netLog; e.NODE_OPTIONS = `--require "${PRELOAD.replace(/\\/g, '/')}"`; }
  const out = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, [SERVER], { env: e, stdio: ['ignore', out, out] });
  const srv = {
    port, dir, child,
    log: () => fs.readFileSync(logFile, 'utf8'),
    net: () => (fs.existsSync(netLog) ? fs.readFileSync(netLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []),
    key: () => fs.readFileSync(path.join(dir, 'token'), 'utf8'),
    pageKey: () => require('../mission-cockpit/scripts/config').proof(srv.key(), 'page'),
    get: (p, headers = { 'x-cockpit': srv.key() }) => call(port, 'GET', p, null, headers),
    event: async ev => call(port, 'POST', '/api/event', ev, { 'x-cockpit': fs.readFileSync(path.join(dir, 'token'), 'utf8') }),
    stop() { child.kill(); fs.closeSync(out); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } // Windows: the killed server can hold files for a moment
  };
  await until(() => { try { return fs.existsSync(path.join(dir, 'token')); } catch (_) { return false; } });
  return srv;
}
function call(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const t0 = Date.now();
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), ...headers } }, res => {
      let d = ''; res.on('data', c => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d, ms: Date.now() - t0 }));
    });
    r.on('error', reject); r.end(data);
  });
}
function sse(port, p) {
  let data = '';
  const req = http.get({ host: '127.0.0.1', port, path: p }, res => res.on('data', c => (data += c)));
  req.on('error', () => {}); // closed by the test
  return { data: () => data, close: () => req.destroy() };
}
const startEv = (sid = 'secret-sid-123', cwd = os.tmpdir()) => ({ sid, kind: 'session_start', cwd, branch: 'main', t: Date.now() });
const fullTeam = url => ({ url, name: 'Ana', postToken: TOKEN });

async function noOutbound(label, make) {
  const b = await board();
  const srv = await spawnServer(await make(b));
  try {
    await srv.event(startEv());
    await sleep(3000); // past the 2 s change delay
    assert.equal(b.seen.length, 0, label + ': the board saw a request');
    // The preload sees every connect the server process makes. The server only listens, so there are none at
    // all: no allowance is needed for loopback, and the one line below is the preload's own "I loaded" mark.
    assert.deepEqual(srv.net(), [{ loaded: true }], label);
  } finally { srv.stop(); b.close(); }
}

test('no outbound request: no team settings', () => noOutbound('none', () => ({ preload: true })));
test('no outbound request: team settings only in environment variables', () => noOutbound('env', b => ({ preload: true,
  env: { COCKPIT_TEAM_URL: b.url, COCKPIT_TEAM_NAME: 'Ana', COCKPIT_TEAM_POST_TOKEN: TOKEN, COCKPIT_TEAM_POSTTOKEN: TOKEN, COCKPIT_TEAM: 'on' } })));
test('no outbound request: COCKPIT_TEAM=off with full settings', () => noOutbound('off', b => ({ preload: true, team: fullTeam(b.url), env: { COCKPIT_TEAM: 'off' } })));
test('no outbound request: incomplete settings in the file', () => noOutbound('partial', b => ({ preload: true, team: { url: b.url, name: 'Ana' } })));

test('control: with full settings the preload does record the connect, and the board gets a valid post', async () => {
  const b = await board();
  const srv = await spawnServer({ preload: true, team: fullTeam(b.url) });
  try {
    await srv.event(startEv());
    await until(() => b.seen.length >= 1);
    assert.ok(b.seen[0].sigOk && b.seen[0].tsOk);
    assert.ok(srv.net().some(r => r.port === b.port), 'the preload recorded the connect to the board');
  } finally { srv.stop(); b.close(); }
});

test('the post token never reaches /api/health, /api/sessions, init, the team event or server.log', async () => {
  const b = await board();
  const srv = await spawnServer({ team: fullTeam(b.url) });
  try {
    const watcher = sse(srv.port, '/api/s/secret-sid-123/stream?k=' + srv.pageKey());
    await srv.event(startEv());
    await until(() => b.seen.length >= 1);
    await srv.event({ sid: 'secret-sid-123', kind: 'prompt', text: 'hello', t: Date.now() });
    await until(() => /event: team/.test(watcher.data()));
    const later = sse(srv.port, '/api/s/secret-sid-123/stream?k=' + srv.pageKey());
    await sleep(300);
    const health = (await srv.get('/api/health?nonce=abc')).body, sessions = (await srv.get('/api/sessions')).body;
    const init = /event: init\ndata: (.*)\n/.exec(later.data());
    assert.ok(init, 'got an init event');
    assert.deepEqual(JSON.parse(init[1]).team, { on: true, host: '127.0.0.1:' + b.port, last: 'sent', at: JSON.parse(init[1]).team.at });
    const teamEv = /event: team\ndata: (.*)\n/.exec(watcher.data());
    assert.equal(JSON.parse(teamEv[1]).last, 'sent');
    const log = srv.log();
    for (const [what, text] of [['health', health], ['sessions', sessions], ['stream', later.data() + watcher.data()], ['log', log]]) {
      assert.ok(!text.includes(TOKEN), what + ' leaked the post token');
    }
    assert.ok(!log.includes('/api/publish'));
    assert.equal(log.split('\n').filter(l => /team: sent/.test(l)).length, 1, 'one log line for the state change');
    watcher.close(); later.close();
  } finally { srv.stop(); b.close(); }
});

test('a stalled board never slows the hook endpoint or the page', async () => {
  const b = await board(() => {}); // takes the post and never answers
  const srv = await spawnServer({ team: fullTeam(b.url) });
  try {
    await srv.event(startEv());
    await until(() => b.seen.length >= 1); // the publisher is now stuck on a 5 s deadline
    const r = await srv.event({ sid: 'secret-sid-123', kind: 'prompt', text: 'hi', t: Date.now() });
    assert.equal(r.status, 200); assert.ok(r.ms < 1000, 'hook endpoint ' + r.ms + ' ms');
    for (const p of ['/api/health', '/api/sessions', '/']) { const g = await srv.get(p); assert.equal(g.status, 200); assert.ok(g.ms < 1000, p + ' ' + g.ms + ' ms'); }
  } finally { srv.stop(); b.close(); }
});

test('a hostile 30x board leaves the server answering and logs one line', async () => {
  const b = await board((q, r) => { r.writeHead(307, { 'retry-after': '9000000000', 'set-cookie': 'a=b', location: 'http://evil.invalid/' }); r.end('x'.repeat(1e6)); });
  const srv = await spawnServer({ team: fullTeam(b.url) });
  try {
    await srv.event(startEv());
    await until(() => /team: retrying/.test(srv.log()));
    const r = await srv.event({ sid: 'secret-sid-123', kind: 'prompt', text: 'hi', t: Date.now() });
    assert.ok(r.status === 200 && r.ms < 1000);
    assert.equal(srv.log().split('\n').filter(l => /team: retrying/.test(l)).length, 1);
    assert.ok(!/evil|Cookie/i.test(srv.log()));
  } finally { srv.stop(); b.close(); }
});

// ---------- the page footer ----------
test('footer: "Sharing with <host>" and the last result, by textContent; nothing when off', () => {
  const html = ['index.html', 'page.js'].map(f => fs.readFileSync(path.join(ROOT, 'web', f), 'utf8')).join('\n');
  assert.match(html, /<footer id="foot">[\s\S]*id="team"/);
  const src = /\/\* team-footer:start \*\/([\s\S]*?)\/\* team-footer:end \*\//.exec(html)[1];
  assert.ok(!/innerHTML|insertAdjacent|outerHTML|document\.write/.test(src), 'no HTML sink in the team code');
  const el = { textContent: 'stale', innerHTML: '' };
  const ctx = { $: id => (id === 'team' ? el : null) };
  vm.createContext(ctx); vm.runInContext(src, ctx);
  ctx.showTeam({ on: true, host: 'board.example.com', last: 'sent', at: 1 });
  assert.match(el.textContent, /Sharing with board\.example\.com/); assert.match(el.textContent, /sent/);
  ctx.showTeam({ on: true, host: '<img src=x onerror=alert(1)>', last: 'refused' });
  assert.equal(el.innerHTML, ''); assert.ok(el.textContent.includes('<img src=x onerror=alert(1)>'), 'shown as text');
  ctx.showTeam({ on: true, host: 'board.example.com', last: null });
  assert.match(el.textContent, /^ · Sharing with board\.example\.com$/);
  for (const off of [{ on: false }, { on: false, last: 'tls', host: 'h' }, undefined, null]) { el.textContent = 'x'; ctx.showTeam(off); assert.equal(el.textContent, ''); }
  assert.match(html, /d\.team/); assert.match(html, /addEventListener\('team'/);
});

test('#48: shareLabels off hashes a local folder name; labels on keeps it', async () => {
  const localGit = { projectFor: () => 'local:secret-client' };
  const sendOnce = async (member, shareLabels) => {
    const sent = [], clock = clockFake();
    const h = Team.start({ cfg: cfgOf({ ...good, name: member, shareLabels }), sessions: fakeSessions([session()]), Core, gitremote: localGit, timers: clock,
      request: async (u, o) => { sent.push(o.body); return { status: 200 }; } });
    await clock.advance(10e3); h.stop();
    assert.equal(sent.length >= 1, true);
    return sent[0];
  };
  const a = await sendOnce('Ana', false), b = await sendOnce('Bob', false);
  assert.ok(!a.includes('secret-client'));
  const pa = JSON.parse(a).sessions[0].project, pb = JSON.parse(b).sessions[0].project;
  assert.match(pa, /^local:[0-9a-f]{16}$/);
  assert.equal(pa, pb);
  assert.ok(JSON.parse(await sendOnce('Ana', true)).sessions[0].project === 'local:secret-client');
});
