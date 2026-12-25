'use strict';
// HTTP server: auth, host checks, event intake, the hook's port safety, version replacement and the open endpoint.
const test = require('node:test');
const Core = require('../mission-cockpit/web/core.js');
const assert = require('node:assert/strict');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const freePort = require('./fixtures/port.js');
const { spawn } = require('child_process');

const PORT = freePort();
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-test-'));
const env = { ...process.env, COCKPIT_PORT: String(PORT), COCKPIT_DIR: DIR, COCKPIT_NO_BROWSER: '1' };
const SERVER = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'server.js');
const HOOK = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'hook.js');

function req(method, p, body, headers = {}, port = PORT) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), ...headers } }, res => {
      let d = ''; res.on('data', c => (d += c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: d }));
    });
    r.on('error', reject); r.end(data);
  });
}
function hook(payload, mode = '--tasks') {
  return new Promise(resolve => {
    const c = spawn(process.execPath, [HOOK, mode], { env });
    let out = ''; c.stdout.on('data', d => (out += d));
    c.on('close', code => resolve({ code, out }));
    c.stdin.end(JSON.stringify(payload));
  });
}
const { setTimeout: sleep } = require('timers/promises');

let server, TOKEN;
// The page's read-only key: HMAC(token, 'page'), never the token itself (#50).
const pageKey = t => require('../mission-cockpit/scripts/config').proof(t, 'page');
const PK = () => pageKey(TOKEN);
test.before(async () => {
  server = spawn(process.execPath, [SERVER], { env, stdio: 'ignore' });
  for (let i = 0; i < 40; i++) {
    try { await req('GET', '/api/health'); TOKEN = fs.readFileSync(path.join(DIR, 'token'), 'utf8'); return; }
    catch (_) { await sleep(100); }
  }
  throw new Error('server did not start on port ' + PORT + ', exit code ' + server.exitCode);
});

// A stand-in for whatever else might hold the port. Records every request it gets.
async function impostor(reply) {
  const seen = [];
  const s = http.createServer((q, r) => { seen.push(q.method + ' ' + q.url.split('?')[0]); r.end(JSON.stringify(typeof reply === 'function' ? reply(q) : reply)); });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  return { seen, port: s.address().port, close: () => s.close() };
}
function hookAt(port, payload) {
  const c = spawn(process.execPath, [HOOK, '--tasks'], { env: { ...env, COCKPIT_PORT: String(port) } });
  return new Promise(r => { c.on('close', r); c.stdin.end(JSON.stringify(payload)); });
}
const PROMPT = { session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: 'secret plan' };
const end = require('./fixtures/end.js');
test.after(() => server && end(server, DIR));

// The server saves a session up to a second after its last change; under a loaded test run that
// second can stretch, so wait for the file (up to 5 s) instead of sleeping a fixed time.
async function until(fn, ms = 5000) {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    try { const v = fn(); if (v) return v; last = new Error('condition not met'); } catch (e) { last = e; }
  }
  throw last;
}

test('health and page are served', async () => {
  const h = JSON.parse((await req('GET', '/api/health')).body);
  assert.equal(h.app, 'mission-cockpit');
  const page = (await req('GET', '/s/abc')).body;
  assert.match(page, /<title>Mission Cockpit<\/title>/);
  assert.match(page, /<footer id="foot">[\s\S]*href="https:\/\/github\.com\/fbrinadze-gti\/mission-cockpit" target="_blank" rel="noopener"/);
  assert.match((await req('GET', '/s/core.js')).body, /CockpitCore/);
  // v1.7.0: static files by basename from a fixed list; nothing else reaches the disk.
  assert.match((await req('GET', '/s/abc/gantt.js')).body, /^\/\*\r?\n \* Mission Cockpit — the Flight Plan renderer/);
  assert.match((await req('GET', '/gantt.js')).body, /Pure: state in, SVG string out/);
  for (const bad of ['/nope.js', '/constructor', '/__proto__', '/server.js', '/..%2fscripts%2fserver.js']) assert.equal((await req('GET', bad)).status, 404, bad);
  assert.equal((await req('GET', '/gantt.js', null, { host: 'evil.example:' + PORT })).status, 421);
  assert.match(page, /\.loopbadge\{/, 'LOOPING badge (#13)');
  assert.doesNotMatch(page, /k-budget/, 'no budget meter (#72)');
});

test('the page carries a content policy that allows only its own scripts', async () => {
  for (const p of ['/', '/s/abc']) {
    const r = await req('GET', p);
    assert.equal(r.headers['content-security-policy'], "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'", p);
    // the policy blocks inline script, so the page must have none
    assert.doesNotMatch(r.body, /<script(?![^>]*\bsrc=)|<[^>]*\son[a-z]+=/i, p);
  }
  assert.match((await req('GET', '/s/page.js')).body, /CockpitCore/);
});

test('the server adds the Home Screen links to the page it sends, and changes nothing else in it', async () => {
  const LINKS = '<link rel="manifest" href="/manifest.webmanifest">\n<link rel="apple-touch-icon" href="/icon-180.png">\n';
  const disk = fs.readFileSync(path.join(__dirname, '..', 'mission-cockpit', 'web', 'index.html'), 'utf8');
  assert.doesNotMatch(disk, /webmanifest|apple-touch-icon/, 'the demo on GitHub Pages has none');
  for (const p of ['/', '/s/abc']) {
    const r = await req('GET', p);
    assert.ok(r.body === disk.replace('</head>', () => LINKS + '</head>'), p + ' is the file with the two links in it');
    assert.ok(r.body.indexOf(LINKS) < r.body.indexOf('<body'));
    if (r.headers['content-length']) assert.equal(+r.headers['content-length'], Buffer.byteLength(r.body), p);
    assert.doesNotMatch(r.headers['content-security-policy'], /sha\d|nonce/, 'no hash that the added lines could break');
  }
});

test('events without the x-cockpit header are refused', async () => {
  const r = await req('POST', '/api/event', { sid: 'x', kind: 'prompt', text: 'hi' });
  assert.equal(r.status, 403);
  // The old fixed header value no longer works; only the token does.
  assert.equal((await req('POST', '/api/event', { sid: 'x', kind: 'prompt', text: 'hi' }, { 'x-cockpit': '1' })).status, 403);
  assert.equal((await req('POST', '/api/event', { sid: 'x', kind: 'prompt', text: 'hi' }, { 'x-cockpit': TOKEN })).status, 200);
});

test('health answers a nonce with HMAC(token, nonce)', async () => {
  const cfg = require('../mission-cockpit/scripts/config');
  const h = JSON.parse((await req('GET', '/api/health?nonce=abc')).body);
  assert.equal(h.proof, cfg.proof(TOKEN, 'abc'));
  assert.equal(JSON.parse((await req('GET', '/api/health')).body).proof, undefined);
  // Only hex nonces get a proof, so health can never hand out the page key, HMAC(token, 'page') (#50).
  assert.equal(JSON.parse((await req('GET', '/api/health?nonce=page')).body).proof, undefined);
});

// ---- the read routes need the token (#50) ----
// The status of a GET, without waiting for the body (the streams never end).
function statusOf(p, headers = {}, port = PORT) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers }, res => { resolve(res.statusCode); res.destroy(); }).on('error', reject);
  });
}
// Starts a server on dir, waits for its token file, and returns { port, token, stop }.
async function serverOn(dir, { args = [], stdio = 'ignore', extra = {} } = {}) {
  // Only our own process counts as up: another cockpit on the port would answer with its own token.
  const port = freePort();
  const srv = spawn(process.execPath, [...args, SERVER], { env: { ...env, ...extra, COCKPIT_PORT: String(port), COCKPIT_DIR: dir }, stdio });
  const stop = async () => { srv.kill(); await new Promise(r => srv.exitCode !== null ? r() : srv.on('exit', r)); };
  try {
    let pid;
    for (let i = 0; i < 60 && !pid; i++) {
      try { pid = JSON.parse((await req('GET', '/api/health', null, {}, port)).body).pid; } catch (_) { await sleep(100); }
    }
    assert.equal(pid, srv.pid, 'the server on port ' + port + ' is the one started here');
    return { port, srv, stop, token: fs.readFileSync(path.join(dir, 'token'), 'utf8') };
  } catch (e) { await stop(); throw e; } // never leave one behind
}

test('the read routes refuse a request without the token (#50)', async () => {
  for (const p of ['/api/sessions', '/api/stream', '/api/s/k/stream']) {
    const r = await req('GET', p);
    assert.equal(r.status, 403, p);
    assert.deepEqual(JSON.parse(r.body), { ok: false }, p);
    assert.equal(await statusOf(p + '?k=' + 'f'.repeat(64)), 403, p + ' with a wrong key');
    assert.equal(await statusOf(p, { 'x-cockpit': '1' }), 403, p + ' with a wrong header');
    assert.equal(await statusOf(p + '?k=' + PK()), 200, p + ' with ?k=<page key>');
    assert.equal(await statusOf(p, { 'x-cockpit': PK() }), 200, p + ' with the page key as header');
    assert.equal(await statusOf(p, { 'x-cockpit': TOKEN }), 200, p + ' with the token as header');
    assert.equal(await statusOf(p + '?k=' + TOKEN), 403, p + ' never takes the token in the URL');
  }
  assert.equal(await statusOf('/api/health'), 200, 'health stays open');
  assert.equal(await statusOf('/'), 200, 'the page stays open');
});

test('the page link a hook gets carries the page key, never the token (#50)', async () => {
  const r = await req('POST', '/api/event', { sid: 'kurl', kind: 'prompt', text: 'hi' }, { 'x-cockpit': TOKEN });
  assert.ok(JSON.parse(r.body).url.endsWith('/s/kurl#k=' + PK()), r.body);
  assert.ok(!r.body.includes(TOKEN));
  assert.notEqual(PK(), TOKEN);
});

test('the page key cannot post (#50)', async () => {
  for (const p of ['/api/event', '/api/open/kurl', '/api/shutdown']) assert.equal((await req('POST', p, { sid: 'x', kind: 'prompt', text: 'hi' }, { 'x-cockpit': PK() })).status, 403, p);
});

test('a restarted server keeps its token, so an open page reconnects (#50)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-tok-'));
  try {
    const a = await serverOn(dir);
    assert.match(a.token, /^[0-9a-f]{64}$/);
    await a.stop();
    const b = await serverOn(dir);
    try {
      assert.equal(b.token, a.token, 'same token after a restart');
      assert.equal(await statusOf('/api/sessions?k=' + pageKey(a.token), {}, b.port), 200, 'the old page key still works');
    } finally { await b.stop(); }
    // A token file that is not a 64-hex token is never reused.
    fs.writeFileSync(path.join(dir, 'token'), 'short');
    const c = await serverOn(dir);
    try {
      assert.match(c.token, /^[0-9a-f]{64}$/);
      assert.equal(await statusOf('/api/sessions?k=short', {}, c.port), 403);
    } finally { await c.stop(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the browser is opened by the full path of cmd.exe, so one lying in the project folder never runs', () => {
  const { opener } = require('../mission-cockpit/scripts/config');
  const url = 'http://127.0.0.1:1/', win = ['/c', 'start', '""', url];
  assert.deepEqual(opener(url, 'win32', '10', { SystemRoot: 'D:\\Win' }), ['D:\\Win\\System32\\cmd.exe', win]);
  assert.deepEqual(opener(url, 'win32', '10', {}), ['C:\\Windows\\System32\\cmd.exe', win]);
  // Elsewhere a bare name is looked up in PATH only, never in the current folder.
  assert.deepEqual(opener(url, 'darwin', '24', {}), ['open', [url]]);
  assert.deepEqual(opener(url, 'linux', '5.15-Microsoft-standard', {}), ['cmd.exe', win]);
  assert.deepEqual(opener(url, 'linux', '6.1', {}), ['xdg-open', [url]]);
  if (process.platform === 'win32') assert.ok(fs.existsSync(opener(url)[0]));
  assert.doesNotMatch(fs.readFileSync(SERVER, 'utf8'), /'cmd(\.exe)?'/, 'server.js asks opener()');
});

test('a session that never had an event is dropped when its last page closes', async () => {
  const count = async () => JSON.parse((await req('GET', '/api/health')).body).sessions, before = await count();
  const open = p => new Promise(r => { const c = http.get({ host: '127.0.0.1', port: PORT, path: p + '?k=' + PK(), agent: false }, res => { res.on('error', () => {}); res.resume(); r(c); }); c.on('error', () => {}); });
  const [a, b] = [await open('/api/s/ghost/stream'), await open('/api/s/ghost/stream')];
  assert.equal(await count(), before + 1);
  a.destroy(); await sleep(200);
  assert.equal(await count(), before + 1, 'one page is still open');
  await req('POST', '/api/event', { sid: 'real-one', kind: 'prompt', text: 'hi' }, { 'x-cockpit': TOKEN });
  const c = await open('/api/s/real-one/stream');
  b.destroy(); c.destroy(); await sleep(200);
  assert.equal(await count(), before + 1, 'only the one with an event stays');
});

test('port 80 accepts a Host without a port', () => {
  const { allowedHosts } = require('../mission-cockpit/scripts/config');
  assert.ok(allowedHosts(80).has('127.0.0.1') && allowedHosts(80).has('localhost:80'));
  assert.ok(!allowedHosts(47777).has('localhost') && allowedHosts(47777).has('localhost:47777'));
});

test('requests for another Host are refused (DNS rebinding)', async () => {
  assert.equal((await req('GET', '/api/sessions', null, { host: 'evil.example:' + PORT })).status, 421);
  assert.equal((await req('POST', '/api/event', { sid: 'x', kind: 'prompt', text: 'hi' }, { host: 'evil.example', 'x-cockpit': '1' })).status, 421);
  assert.equal((await req('GET', '/api/health', null, { host: 'localhost:' + PORT })).status, 200);
});

test('unknown event kinds are refused and nested fields dropped', async () => {
  const h = { 'x-cockpit': TOKEN };
  assert.equal(JSON.parse((await req('POST', '/api/event', { sid: 'k', kind: 'evil', text: 'x' }, h)).body).ok, false);
  assert.equal(JSON.parse((await req('POST', '/api/event', { sid: 'k', kind: 'prompt', text: 'ok', extra: { a: 1 } }, h)).body).ok, true);
  const s = await new Promise(resolve => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/api/s/k/stream?k=' + PK() }, res => {
      let d = ''; res.on('data', c => { d += c; const m = /event: init\ndata: (.*)\n/.exec(d); if (m) { res.destroy(); resolve(JSON.parse(m[1])); } });
    });
  });
  assert.equal(s.events.length, 1);
  assert.equal(s.events[0].extra, undefined);
});

test('the 1.1.0 event kinds are accepted', async () => {
  const h = { 'x-cockpit': TOKEN };
  for (const ev of [{ kind: 'waiting', text: 'permission' }, { kind: 'compact', trigger: 'auto' }, { kind: 'usage', input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 0.01 }]) {
    assert.equal(JSON.parse((await req('POST', '/api/event', Object.assign({ sid: 'k110' }, ev), h)).body).ok, true, ev.kind);
  }
});

test('per-agent usage keeps numbers and nulls in list items, still flat', async () => {
  const h = { 'x-cockpit': TOKEN };
  const agents = [{ id: 'a1', desc: 'Backend', tokens: 5000, cost: 0.12 }, { id: 'a2', desc: '', tokens: 7, cost: null, nested: { x: 1 } }];
  assert.equal(JSON.parse((await req('POST', '/api/event', { sid: 'k120', kind: 'usage', input: 1, output: 1, cost: 0.2, agents }, h)).body).ok, true);
  const s = await new Promise(resolve => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/api/s/k120/stream?k=' + PK() }, res => {
      let d = ''; res.on('data', c => { d += c; const m = /event: init\ndata: (.*)\n/.exec(d); if (m) { res.destroy(); resolve(JSON.parse(m[1])); } });
    });
  });
  assert.deepEqual(s.events[0].agents, [{ id: 'a1', desc: 'Backend', tokens: 5000, cost: 0.12 }, { id: 'a2', desc: '', tokens: 7, cost: null }]);
});

test('the hook sends nothing to a port held by another program', async () => {
  const o = await impostor({ app: 'something-else' });
  assert.equal(await hookAt(o.port, PROMPT), 0);
  o.close();
  assert.deepEqual(o.seen, ['GET /api/health']);
});

test('the hook sends nothing to an impostor claiming to be the cockpit', async () => {
  const o = await impostor({ app: 'mission-cockpit', proof: 'f'.repeat(64) });
  assert.equal(await hookAt(o.port, PROMPT), 0);
  o.close();
  assert.deepEqual(o.seen, ['GET /api/health']);
});

test('a pre-1.0.2 cockpit (no proof) is asked to stop, and gets no event', async () => {
  const o = await impostor({ app: 'mission-cockpit' });
  assert.equal(await hookAt(o.port, PROMPT), 0);
  o.close();
  assert.deepEqual(o.seen, ['GET /api/health', 'POST /api/shutdown']);
});

test('hooks feed a session end to end and report the page opening once', async () => {
  const sid = 'e2e-' + Date.now();
  assert.equal((await hook({ session_id: sid, cwd: '/tmp/proj', hook_event_name: 'SessionStart' })).code, 0);
  await hook({ session_id: sid, cwd: '/tmp/proj', hook_event_name: 'UserPromptSubmit', prompt: 'Add CSV export' });
  const first = await hook({ session_id: sid, cwd: '/tmp/proj', hook_event_name: 'PostToolUse', tool_name: 'TaskCreate', tool_input: { subject: 'One' }, tool_response: 'Task #1 created' });
  const second = await hook({ session_id: sid, cwd: '/tmp/proj', hook_event_name: 'PostToolUse', tool_name: 'TaskCreate', tool_input: { subject: 'Two' }, tool_response: 'Task #2 created' });
  // COCKPIT_NO_BROWSER means "opened" stays false; the hook must still exit cleanly and quietly.
  assert.equal(first.code, 0); assert.equal(second.out, '');
  await hook({ session_id: sid, cwd: '/tmp/proj', hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: '/tmp/proj/a.js' } }, '--activity');
  const list = JSON.parse((await req('GET', '/api/sessions', null, { 'x-cockpit': TOKEN })).body);
  const s = list.find(x => x.id === sid);
  assert.ok(s, 'session listed');
  assert.equal(s.total, 2);
  assert.equal(s.tools, 1);
  assert.equal(s.label, 'Add CSV export');
  assert.equal(s.project, 'proj');
});

test('a hook with bad input never fails Claude', async () => {
  const c = spawn(process.execPath, [HOOK, '--tasks'], { env });
  const code = await new Promise(r => { c.on('close', r); c.stdin.end('not json'); });
  assert.equal(code, 0);
});

test('sessions are saved to disk', async () => {
  assert.ok(await until(() => fs.readdirSync(path.join(DIR, 'sessions')).some(f => f.startsWith('e2e-'))));
});

// ---- open ----
const openRes = async p => JSON.parse((await req('POST', p, null, { 'x-cockpit': TOKEN })).body);

test('open refuses an idle session', async () => {
  await req('POST', '/api/event', { sid: 'idle1', kind: 'prompt', text: 'just a question' }, { 'x-cockpit': TOKEN });
  const r = await openRes('/api/open/idle1');
  assert.equal(r.idle, true);
  assert.equal(r.opened, false);
  assert.equal(r.url, 'http://127.0.0.1:' + PORT + '/s/idle1#k=' + PK());
});

test('open accepts a session with work', async () => {
  await req('POST', '/api/event', { sid: 'busy1', kind: 'task_create', id: '1', subject: 'Build it' }, { 'x-cockpit': TOKEN });
  assert.equal((await openRes('/api/open/busy1')).idle, false);
});

test('open with an unknown id is idle', async () => {
  const r = await req('POST', '/api/open/nope', null, { 'x-cockpit': TOKEN });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).idle, true);
});

// ---- reusing an open page (#24) ----
// Holds a stream open the way a page does and collects its events by name.
function watch(p, port = PORT, key = PK()) {
  let raw = '', res;
  const ready = new Promise(resolve => http.get({ host: '127.0.0.1', port, path: p + '?k=' + key }, r => {
    res = r; r.setEncoding('utf8');
    r.on('data', c => { raw += c; if (/event: (init|sessions)\n/.test(raw)) resolve(); });
  }));
  const events = kind => [...raw.matchAll(/event: (\w+)\ndata: (.*)\n/g)].filter(m => m[1] === kind).map(m => JSON.parse(m[2]));
  const until = async kind => { for (let i = 0; i < 40 && !events(kind).length; i++) await sleep(50); return events(kind); };
  return { ready, events, until, close: () => res.destroy() };
}
async function nobodyWatching() {
  for (let i = 0; i < 40; i++) {
    if (!JSON.parse((await req('GET', '/api/sessions', null, { 'x-cockpit': TOKEN })).body).some(s => s.watching)) return;
    await sleep(50);
  }
}

test('a new feature switches a page left on an ended session, and offers the other pages a link', async () => {
  const post = ev => req('POST', '/api/event', ev, { 'x-cockpit': TOKEN });
  const t = Date.now(), sid = 'next' + t;
  await post({ sid: 'done' + t, kind: 'prompt', text: 'Finished work' });
  await post({ sid: 'done' + t, kind: 'session_end', reason: 'clear' });
  await post({ sid: 'live' + t, kind: 'task_create', id: '1', subject: 'Still going' });
  const ended = watch('/api/s/done' + t + '/stream'), live = watch('/api/s/live' + t + '/stream'), all = watch('/api/stream');
  try {
    await Promise.all([ended.ready, live.ready, all.ready]);
    assert.ok(['first-task', 'session', 'never'].includes(ended.events('init')[0].open), 'the page knows the open mode');
    for (const ev of [{ hook_event_name: 'SessionStart' }, { hook_event_name: 'UserPromptSubmit', prompt: 'Next feature' }]) await hook({ session_id: sid, cwd: '/tmp/proj', ...ev });
    const r = await hook({ session_id: sid, cwd: '/tmp/proj', hook_event_name: 'PostToolUse', tool_name: 'TaskCreate', tool_input: { subject: 'One' }, tool_response: 'Task #1 created' });
    assert.match(r.out, /switched to this session/);
    assert.deepEqual((await ended.until('next')).map(n => [n.id, n.auto]), [[sid, true]], 'only the ended page switches');
    assert.deepEqual((await live.until('next')).map(n => [n.id, n.auto, n.label, n.project]), [[sid, false, 'Next feature', 'proj']]);
    assert.deepEqual((await all.until('next')).map(n => n.auto), [false], 'the hangar is offered a link');
  } finally {
    for (const w of [ended, live, all]) w.close();
    await nobodyWatching();
  }
});

test('with only live pages open, a new feature opens no window: the pages get a link', async () => {
  const post = async ev => JSON.parse((await req('POST', '/api/event', ev, { 'x-cockpit': TOKEN })).body);
  const t = Date.now();
  await post({ sid: 'busy' + t, kind: 'task_create', id: '1', subject: 'Working' });
  const page = watch('/api/s/busy' + t + '/stream');
  try {
    await page.ready;
    await post({ sid: 'side' + t, kind: 'prompt', text: 'Side quest' });
    const r = await post({ sid: 'side' + t, kind: 'task_create', id: '1', subject: 'Side' });
    assert.deepEqual([r.opened, r.reused], [false, 'offered']);
    assert.deepEqual((await page.until('next')).map(n => [n.id, n.auto]), [['side' + t, false]]);
  } finally {
    page.close();
    await nobodyWatching();
  }
});

// A cockpit that proves the token but reports the given version.
function provenAt(version) {
  const cfg = require('../mission-cockpit/scripts/config');
  return q => {
    const nonce = new URL(q.url, 'http://x').searchParams.get('nonce');
    return nonce ? { app: 'mission-cockpit', version, proof: cfg.proof(TOKEN, nonce) } : { ok: true };
  };
}

test('an older cockpit that proves the token is replaced, and gets no event', async () => {
  const o = await impostor(provenAt('1.0.2'));
  assert.equal(await hookAt(o.port, PROMPT), 0);
  o.close();
  assert.ok(o.seen.includes('POST /api/shutdown'), o.seen.join());
  assert.ok(!o.seen.includes('POST /api/event'), o.seen.join());
});

test('a cockpit of this version is kept and gets the event', async () => {
  const o = await impostor(provenAt(require('../mission-cockpit/scripts/config').version));
  assert.equal(await hookAt(o.port, PROMPT), 0);
  o.close();
  assert.deepEqual(o.seen, ['GET /api/health', 'POST /api/event']);
});

test('a newer cockpit is left alone', async () => {
  const o = await impostor(provenAt('99.0.0'));
  assert.equal(await hookAt(o.port, PROMPT), 0);
  o.close();
  assert.ok(!o.seen.includes('POST /api/shutdown'), o.seen.join());
});

test('open reports whether the session exists', async () => {
  await req('POST', '/api/event', { sid: 'known1', kind: 'prompt', text: 'hi' }, { 'x-cockpit': TOKEN });
  assert.equal((await openRes('/api/open/known1')).known, true);
  assert.equal((await openRes('/api/open/no-such-session')).known, false);
});

// ---- cli.js against this server ----
const CLI = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'cli.js');
function cliAsync(args, extraEnv) {
  return new Promise(resolve => {
    const c = spawn(process.execPath, [CLI, ...args], { env: { ...env, ...extraEnv } });
    let out = ''; c.stdout.on('data', d => (out += d)); c.stderr.on('data', d => (out += d));
    c.on('close', code => resolve({ code, out }));
  });
}

test('cli open explains an idle session', async () => {
  const { code, out } = await cliAsync(['open', 'idle1']);
  assert.equal(code, 0);
  assert.match(out, /No active work/);
  assert.match(out, /--force/);
});

test('the cli replaces an older cockpit', async () => {
  const o = await impostor(provenAt('1.0.2'));
  await new Promise(resolve => {
    const c = spawn(process.execPath, [CLI, 'status'], { env: { ...env, COCKPIT_PORT: String(o.port) } });
    c.on('close', resolve);
  });
  o.close();
  assert.ok(o.seen.includes('POST /api/shutdown'), o.seen.join());
});

test('cli status lists links with the page key, never the token (#50)', async () => {
  const { code, out } = await cliAsync(['status']);
  assert.equal(code, 0, out);
  assert.ok(out.includes('#k=' + PK()), out);
  assert.ok(!out.includes(TOKEN), 'the token is printed');
});

test('cli open names an unknown session instead of calling it idle', async () => {
  const { code, out } = await cliAsync(['open', 'typo-id']);
  assert.equal(code, 0);
  assert.match(out, /No session typo-id/);
  assert.doesNotMatch(out, /No active work/);
});

test('cli idle hint is a runnable command', async () => {
  await req('POST', '/api/event', { sid: 'idle2', kind: 'prompt', text: 'q' }, { 'x-cockpit': TOKEN });
  const { out } = await cliAsync(['open', 'idle2']);
  assert.ok(out.includes('node ' + CLI + ' open idle2 --force'), out);
  assert.doesNotMatch(out, /  --force/);
});

// ---- budgets were removed (#72) ----
const ORIGIN = 'http://127.0.0.1:' + PORT;
const post = ev => req('POST', '/api/event', ev, { 'x-cockpit': TOKEN });
async function initOf(sid) {
  const w = watch('/api/s/' + encodeURIComponent(sid) + '/stream');
  await w.ready;
  const init = (await w.until('init'))[0];
  w.close();
  return init;
}

test('#72: an old page posting a budget is refused and records nothing', async () => {
  await post({ sid: 'b1', kind: 'task_create', id: '1', subject: 'a' });
  const r = await req('POST', '/api/s/b1/budget', { mission: 1, cost: 5, tokens: null }, { origin: ORIGIN });
  assert.equal(r.status, 403, r.body); // every POST without the token is refused before routing
  const init = await initOf('b1');
  assert.equal(init.events.filter(e => e.kind === 'budget').length, 0);
  assert.equal(init.opts.warnAt, undefined);
});

test('#72: a turn with usage prints nothing in Claude Code', async () => {
  await post({ sid: 'b5', kind: 'task_create', id: '1', subject: 'a' });
  const transcript_path = path.join(DIR, 'b5.jsonl');
  fs.writeFileSync(transcript_path, JSON.stringify({ type: 'assistant', message: { id: 'm1', model: 'claude-sonnet-4-6', usage: { input_tokens: 10000, output_tokens: 0 } } }) + '\n');
  assert.equal((await hook({ session_id: 'b5', hook_event_name: 'Stop', transcript_path })).out, '');
});

test('#72: old budget settings are ignored: the server starts and stamps no budget', async () => {
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-test-'));
  fs.writeFileSync(path.join(dir2, 'config.json'), JSON.stringify({ budget: { missionCost: 5, missionTokens: 1000, warnAt: 0.5 } }));
  const port2 = freePort();
  const s2 = spawn(process.execPath, [SERVER], { env: { ...env, COCKPIT_PORT: String(port2), COCKPIT_DIR: dir2, COCKPIT_BUDGET_COST: '5', COCKPIT_BUDGET_TOKENS: '1000' }, stdio: 'ignore' });
  try {
    let token2;
    for (let i = 0; i < 40 && !token2; i++) {
      try { await req('GET', '/api/health', null, {}, port2); token2 = fs.readFileSync(path.join(dir2, 'token'), 'utf8'); }
      catch (_) { await sleep(100); }
    }
    assert.ok(token2, 'server started');
    await req('POST', '/api/event', { sid: 'd1', kind: 'task_create', id: '1', subject: 'a' }, { 'x-cockpit': token2 }, port2);
    const saved = await until(() => JSON.parse(fs.readFileSync(path.join(dir2, 'sessions', 'd1.json'), 'utf8')));
    assert.equal(saved.events.filter(e => e.kind === 'budget').length, 0);
  } finally { await end(s2, dir2); }
});

// ---- restart with saved history (#35, #36) ----
test('the server listens before it loads history; an early event keeps its saved session in order; a stale turn lists idle', async () => {
  const port = freePort(), N = 30;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-load-'));
  fs.mkdirSync(path.join(dir, 'sessions'));
  for (let i = 0; i < N; i++) {
    // Each session stopped mid-turn an hour ago: a prompt, a task in progress, then 3,000 tool calls.
    const id = i ? 'h' + i : 'x';
    let t = Date.now() - 3600e3 - 5000;
    const events = [{ sid: id, kind: 'prompt', text: 'Build', t: t++ }, { sid: id, kind: 'task_create', id: '1', subject: 'Saved', t: t++ },
      { sid: id, kind: 'task_update', id: '1', status: 'in_progress', t: t++ }];
    for (let k = 0; k < 3000; k++) events.push({ sid: id, kind: 'tool', name: 'Read', summary: 'f' + k, t: t++ });
    fs.writeFileSync(path.join(dir, 'sessions', id + '.json'), JSON.stringify({ id, events }));
  }
  const srv = spawn(process.execPath, [SERVER], { env: { ...env, COCKPIT_PORT: String(port), COCKPIT_DIR: dir }, stdio: 'ignore' });
  try {
    let first;
    for (let i = 0; i < 500 && !first; i++) {
      try { first = JSON.parse((await req('GET', '/api/health', null, {}, port)).body); } catch (_) { await sleep(10); }
    }
    assert.ok(first, 'server answered');
    assert.ok(first.sessions < N, `answered only after loading all ${first.sessions} saved sessions`);
    // The event that started the server arrives while history is still loading.
    const token = fs.readFileSync(path.join(dir, 'token'), 'utf8');
    const r = await req('POST', '/api/event', { sid: 'x', kind: 'task_create', id: '2', subject: 'New' }, { 'x-cockpit': token }, port);
    assert.equal(r.status, 200);
    const w = watch('/api/s/x/stream', port, pageKey(token));
    const init = (await w.until('init'))[0];
    w.close();
    assert.equal(init.events.length, 3004, 'saved history kept');
    assert.equal(init.events[0].kind, 'prompt', 'saved events first');
    assert.equal(init.events[3003].subject, 'New', 'the new event last');
    let list = [];
    for (let i = 0; i < 100 && list.length < N; i++) { list = JSON.parse((await req('GET', '/api/sessions', null, { 'x-cockpit': token }, port)).body); if (list.length < N) await sleep(50); }
    assert.equal(list.length, N, 'every saved session loads in the background');
    assert.equal(list.find(s => s.id === 'h1').status, 'idle', 'a turn silent for an hour lists idle (#35)');
    assert.equal(list.find(s => s.id === 'x').status, 'active', 'the new event makes x active');
  } finally {
    srv.kill();
    await new Promise(r => srv.exitCode !== null ? r() : srv.on('exit', r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- duration history and the prior (#15) ----
function initOf(sid, port = PORT) {
  return new Promise(resolve => {
    http.get({ host: '127.0.0.1', port, path: '/api/s/' + sid + '/stream?k=' + PK() }, res => {
      let d = ''; res.on('data', c => { d += c; const m = /event: init\ndata: (.*)\n/.exec(d); if (m) { res.destroy(); resolve(JSON.parse(m[1])); } });
    });
  });
}
async function finishOne(sid, cwd, port = PORT, token = TOKEN) {
  const h = { 'x-cockpit': token };
  for (const ev of [{ kind: 'session_start', cwd }, { kind: 'task_create', id: '1', subject: 'secret subject' },
    { kind: 'task_update', id: '1', status: 'in_progress' }]) await req('POST', '/api/event', { sid, ...ev }, h, port);
  await sleep(50);
  await req('POST', '/api/event', { sid, kind: 'task_update', id: '1', status: 'completed' }, h, port);
}
test('a completed task appends one history record, durations only', async () => {
  await finishOne('hist1', '/work/histproj');
  await sleep(100);
  const list = JSON.parse(fs.readFileSync(path.join(DIR, 'history.json'), 'utf8')).filter(r => r.project.startsWith('histproj#'));
  assert.equal(list.length, 1);
  assert.deepEqual(Object.keys(list[0]).sort(), ['agent', 'day', 'ms', 'project']);
  assert.equal(list[0].agent, 'main');
  assert.ok(!fs.readFileSync(path.join(DIR, 'history.json'), 'utf8').includes('secret'));
  assert.ok(!fs.readFileSync(path.join(DIR, 'history.json'), 'utf8').includes('/work/')); // the path is hashed, never stored
});
test('a new session gets the prior from its project history', async () => {
  for (const s of ['p1', 'p2']) await finishOne(s, '/work/priorproj');
  const h = { 'x-cockpit': TOKEN };
  await req('POST', '/api/event', { sid: 'p3', kind: 'session_start', cwd: '/work/priorproj' }, h);
  await req('POST', '/api/event', { sid: 'p3', kind: 'task_create', id: '1', subject: 'x' }, h);
  assert.equal((await initOf('p3')).events.some(e => e.kind === 'prior'), false); // 2 runs: too thin
  await finishOne('p4', '/work/priorproj');
  await req('POST', '/api/event', { sid: 'p5', kind: 'session_start', cwd: '/work/priorproj' }, h);
  await req('POST', '/api/event', { sid: 'p5', kind: 'task_create', id: '1', subject: 'x' }, h);
  const pr = (await initOf('p5')).events.find(e => e.kind === 'prior');
  assert.ok(pr && pr.durations.main > 0 && pr.durations['*'] > 0);
});
test('a todo list that starts its first task at once still forecasts from the prior', async () => {
  for (const s of ['tw1', 'tw2', 'tw3']) await finishOne(s, '/work/todoproj');
  const h = { 'x-cockpit': TOKEN };
  await req('POST', '/api/event', { sid: 'tw4', kind: 'session_start', cwd: '/work/todoproj' }, h);
  await req('POST', '/api/event', { sid: 'tw4', kind: 'todo_write', todos: [{ content: 'A', status: 'in_progress' }, { content: 'B', status: 'pending' }] }, h);
  const evs = (await initOf('tw4')).events;
  const tk = Core.replay(evs).tasks;
  const first = Object.values(tk).find(x => x.subject === 'A');
  assert.equal(first.basis, 'prior');
});
test('two repos with the same folder name keep separate histories', async () => {
  for (const s of ['sn1', 'sn2', 'sn3']) await finishOne(s, '/a/samename');
  const h = { 'x-cockpit': TOKEN };
  await req('POST', '/api/event', { sid: 'sn4', kind: 'session_start', cwd: '/b/samename' }, h);
  await req('POST', '/api/event', { sid: 'sn4', kind: 'task_create', id: '1', subject: 'x' }, h);
  assert.equal((await initOf('sn4')).events.some(e => e.kind === 'prior'), false);
  await req('POST', '/api/event', { sid: 'sn5', kind: 'session_start', cwd: '/a/samename' }, h);
  await req('POST', '/api/event', { sid: 'sn5', kind: 'task_create', id: '1', subject: 'x' }, h);
  assert.equal((await initOf('sn5')).events.some(e => e.kind === 'prior'), true);
});
test('the hook cannot post a prior', async () => {
  const r = await req('POST', '/api/event', { sid: 'k2', kind: 'prior', durations: { main: 1 } }, { 'x-cockpit': TOKEN });
  assert.equal(JSON.parse(r.body).ok, false);
});
test('history: false writes no file', async () => {
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-nohist-'));
  fs.writeFileSync(path.join(dir2, 'config.json'), '{"history": false}');
  const port2 = freePort();
  const s2 = spawn(process.execPath, [SERVER], { env: { ...env, COCKPIT_PORT: String(port2), COCKPIT_DIR: dir2 }, stdio: 'ignore' });
  try {
    let tok;
    for (let i = 0; i < 40 && !tok; i++) { try { await req('GET', '/api/health', null, {}, port2); tok = fs.readFileSync(path.join(dir2, 'token'), 'utf8'); } catch (_) { await sleep(100); } }
    await finishOne('nh', '/work/nohist', port2, tok);
    await sleep(100);
    assert.equal(fs.existsSync(path.join(dir2, 'history.json')), false);
  } finally { await end(s2, dir2); }
});

test('a server whose web files are deleted exits cleanly (#11)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-gone-'));
  const home = path.join(root, 'home'); fs.mkdirSync(home);
  fs.cpSync(path.join(__dirname, '..', 'mission-cockpit'), path.join(root, 'mission-cockpit'), { recursive: true });
  const port = freePort();
  const child = spawn(process.execPath, [path.join(root, 'mission-cockpit', 'scripts', 'server.js')], {
    env: { ...process.env, HOME: home, USERPROFILE: home, COCKPIT_DIR: path.join(home, 'c'), COCKPIT_PORT: String(port), COCKPIT_NO_BROWSER: '1' }, stdio: 'ignore' });
  try {
    const exited = new Promise(r => child.on('exit', r));
    let up = false;
    for (let i = 0; i < 40 && !up; i++) { try { await req('GET', '/api/health', null, {}, port); up = true; } catch (_) { await sleep(100); } }
    assert.ok(up, 'copied server did not start');
    fs.rmSync(path.join(root, 'mission-cockpit', 'web'), { recursive: true, force: true });
    req('GET', '/', null, {}, port).catch(() => {});
    const code = await Promise.race([exited, sleep(5000).then(() => 'timeout')]);
    assert.equal(code, 0);
  } finally { await end(child, root); }
});

// #61: the event that starts a loop gets the note; the page's LOOPING badge stays, Claude is told once.
const failBash = (sid, cmd, extra = {}) => ({ sid, kind: 'tool', name: 'Bash', summary: cmd, fp: 'fp' + cmd.length, ok: false, error: 'boom', t: Date.now(), ...extra });

test('#61: the event that starts a loop gets the note, later ones don\'t', async () => {
  const post = async ev => JSON.parse((await req('POST', '/api/event', ev, { 'x-cockpit': TOKEN })).body);
  const sid = 'loop1' + Date.now();
  await post({ sid, kind: 'prompt', text: 'go' });
  assert.equal((await post(failBash(sid, 'npm test'))).loop, undefined);
  assert.equal((await post(failBash(sid, 'npm test'))).loop, undefined);
  const third = await post(failBash(sid, 'npm test'));
  assert.equal(third.loop.agent, 'main');
  assert.match(third.loop.text, /failed 3 times/);
  assert.equal((await post(failBash(sid, 'npm test'))).loop, undefined, 'a loop still active is not repeated');
  for (let i = 0; i < 5; i++) assert.equal((await post(failBash(sid, 'npm test'))).loop, undefined);
});

test('#61: a loop that cleared and returns is reported again', async () => {
  const post = async ev => JSON.parse((await req('POST', '/api/event', ev, { 'x-cockpit': TOKEN })).body);
  const sid = 'loop2' + Date.now();
  await post({ sid, kind: 'prompt', text: 'go' });
  for (let i = 0; i < 2; i++) await post(failBash(sid, 'make'));
  assert.match((await post(failBash(sid, 'make'))).loop.text, /failed 3 times/);
  await post({ sid, kind: 'tool', name: 'Bash', summary: 'make', fp: failBash(sid, 'make').fp, t: Date.now() }); // it passes: the loop clears
  for (let i = 0; i < 2; i++) assert.equal((await post(failBash(sid, 'make'))).loop, undefined);
  assert.match((await post(failBash(sid, 'make'))).loop.text, /failed 3 times/);
});

test('#61: a looping sub-agent\'s note names the sub-agent, not main', async () => {
  const post = async ev => JSON.parse((await req('POST', '/api/event', ev, { 'x-cockpit': TOKEN })).body);
  const sid = 'loop3' + Date.now();
  await post({ sid, kind: 'prompt', text: 'go' });
  await post({ sid, kind: 'agent_start', agent_id: 'ag1', agent_type: 'reviewer' });
  let r;
  for (let i = 0; i < 3; i++) r = await post(failBash(sid, 'lint', { agent: 'ag1' }));
  assert.equal(r.loop.agent, 'reviewer');
  assert.doesNotMatch(r.loop.text, /^reviewer/);
});

test('#61: the activity hook prints the note and exits 2 when told of a loop, else exits 0 silently', async () => {
  const sid = 'loop4' + Date.now();
  const run = payload => new Promise(resolve => {
    const c = spawn(process.execPath, [HOOK, '--activity'], { env });
    let out = '', err = ''; c.stdout.on('data', d => (out += d)); c.stderr.on('data', d => (err += d));
    c.on('close', code => resolve({ code, out, err }));
    c.stdin.end(JSON.stringify(payload));
  });
  const fail = n => run({ session_id: sid, cwd: '/tmp/proj', hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 't' + n, tool_input: { command: 'npm run build' }, error: 'boom' });
  for (let i = 1; i <= 2; i++) assert.deepEqual(Object.assign({}, await fail(i), { err: '' }), { code: 0, out: '', err: '' });
  const third = await fail(3);
  assert.equal(third.code, 2);
  assert.match(third.err, /^Cockpit: you are looping — .*failed 3 times in a row\. Stop repeating it: explain what is failing and try a different approach\./);
  assert.deepEqual([(await fail(4)).code, (await fail(4)).err], [0, '']);
});

test('#87: the v1 read routes need the key, list sessions and serve one state', async () => {
  const sid = 'v1-' + Date.now();
  const post = ev => req('POST', '/api/event', Object.assign({ sid, t: Date.now() }, ev), { 'x-cockpit': TOKEN });
  await post({ kind: 'session_start', cwd: '/tmp/v1proj' });
  await post({ kind: 'task_create', id: '1', subject: 'One' });
  for (const p of ['/api/v1/sessions', '/api/v1/s/' + sid + '/state']) {
    assert.equal(await statusOf(p), 403, p + ' without a key');
    assert.equal(await statusOf(p, { 'x-cockpit': '1' }), 403, p + ' with a wrong key');
    assert.equal(await statusOf(p, { 'x-cockpit': PK() }), 200, p + ' with the page key');
  }
  const list = JSON.parse((await req('GET', '/api/v1/sessions', null, { 'x-cockpit': PK() })).body);
  assert.equal(list.api, 1); assert.ok(list.sessions.find(s => s.id === sid));
  const v = JSON.parse((await req('GET', '/api/v1/s/' + sid + '/state', null, { 'x-cockpit': PK() })).body);
  assert.equal(v.id, sid); assert.equal(v.api, 1); assert.equal(v.tasks[0].subject, 'One');
  assert.equal(await statusOf('/api/v1/s/nope-' + sid + '/state', { 'x-cockpit': PK() }), 404);
  assert.equal(await statusOf('/api/v1/s/' + sid + '/state?mission=99', { 'x-cockpit': PK() }), 404);
  assert.equal(await statusOf('/api/v1/s/' + sid + '/state?mission=abc', { 'x-cockpit': PK() }), 404);
  assert.equal((await req('GET', '/api/v1/sessions', null, { 'x-cockpit': PK(), host: 'evil.example:' + PORT })).status, 421);
});

// ---- the API is closed by default, and the sending key (v1.13.0) ----
const cfg = require('../mission-cockpit/scripts/config');
const SEND = () => cfg.proof(TOKEN, 'send');

test('an unknown /api GET is refused without a key', async () => {
  for (const p of ['/api/not-a-route', '/api/', '/api/health/x', '/api/x/core.js']) assert.equal((await req('GET', p)).status, 403, p);
  assert.equal((await req('GET', '/api/health')).status, 200);
  assert.equal((await req('GET', '/api/not-a-route', null, { 'x-cockpit': PK() })).status, 404);
});

test('the page key and a foreign Origin cannot use a sending route', async () => {
  const send = SEND();
  assert.equal((await req('POST', '/api/reply', {}, { 'x-cockpit-send': PK() })).status, 403);
  assert.equal((await req('POST', '/api/reply', {}, { 'x-cockpit-send': send, origin: 'https://evil.example' })).status, 403);
  assert.equal((await req('GET', '/api/replies?k=' + send)).status, 403); // never accepted in a URL
  for (const [method, p] of [['POST', '/api/reply'], ['POST', '/api/note'], ['GET', '/api/replies'],
    ['GET', '/api/replies/1'], ['GET', '/api/s/nobody/plans'], ['GET', '/api/s/none/changes'], ['HEAD', '/api/replies'], ['OPTIONS', '/api/reply'],
    ['GET', '/api/push'], ['POST', '/api/push'], ['GET', '/api/push/x']]) {
    const status = async h => (await req(method, p, method === 'POST' ? {} : null, h)).status;
    const what = method + ' ' + p;
    // Neither of the other keys, in either header, sends.
    for (const h of [{}, { 'x-cockpit': PK() }, { 'x-cockpit': TOKEN }, { 'x-cockpit': send }, { 'x-cockpit-send': PK() },
      { 'x-cockpit-send': TOKEN }, { 'x-cockpit-send': 'f'.repeat(64) }]) assert.equal(await status(h), 403, what + ' ' + Object.keys(h));
    for (const origin of ['https://evil.example', 'null', '', 'not a url', 'http://127.0.0.1:1', 'http://127.0.0.1.evil.example:' + PORT]) {
      assert.equal(await status({ 'x-cockpit-send': send, origin }), 403, what + ' from ' + origin);
    }
    // The right key, from no Origin or our own: past the guard. These bodies name no card and no session.
    const past = { 'POST /api/reply': 410, 'POST /api/note': 404, 'GET /api/replies': 200, 'GET /api/push': 200, 'POST /api/push': 400 }[what] || 404;
    assert.equal(await status({ 'x-cockpit-send': send }), past, what);
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) assert.equal(await status({ 'x-cockpit-send': send, origin: `http://${host}:${PORT}` }), past, what + ' from ' + host);
  }
});

test('the sending key also reads, but only as a header from an allowed origin, and posts no events', async () => {
  const send = SEND();
  for (const p of ['/api/sessions', '/api/stream', '/api/s/k/stream', '/api/v1/sessions']) {
    assert.equal(await statusOf(p, { 'x-cockpit-send': send }), 200, p);
    assert.equal(await statusOf(p, { 'x-cockpit-send': send, origin: 'https://evil.example' }), 403, p);
    assert.equal(await statusOf(p, { 'x-cockpit': send }), 403, p);
    assert.equal(await statusOf(p + '?k=' + send), 403, p);
  }
  assert.equal((await req('POST', '/api/event', { sid: 'x', kind: 'prompt', text: 'hi' }, { 'x-cockpit-send': send })).status, 403);
  // health proves only hex nonces, so it can't hand out HMAC(token, 'send') either.
  assert.equal(JSON.parse((await req('GET', '/api/health?nonce=send')).body).proof, undefined);
});

test('allowedHosts adds one remote host, lowercased, only when given', () => {
  assert.equal(cfg.allowedHosts(5000).size, 3);
  const set = cfg.allowedHosts(5000, 'Box.Tail1.ts.net');
  assert.ok(set.has('box.tail1.ts.net') && set.has('localhost:5000') && set.size === 4);
});

// A second server with its own config.json, for phone access.
async function withServer(config, extraEnv, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-remote-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  const port = freePort();
  const child = spawn(process.execPath, [SERVER], { env: { ...env, ...extraEnv, COCKPIT_DIR: dir, COCKPIT_PORT: String(port) }, stdio: 'ignore' });
  try {
    const token = await until(() => fs.readFileSync(path.join(dir, 'token'), 'utf8'));
    await fn({ port, dir, token, get: (p, headers, method = 'GET') => req(method, p, null, headers, port) });
  } finally {
    const gone = new Promise(r => child.once('close', r));
    child.kill(); await gone;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const REMOTE = 'box.tail1.ts.net';

test('a remote Host is refused unless config.json names it', async () => {
  assert.equal((await req('GET', '/api/health', null, { host: REMOTE })).status, 421);
  const origin = async (get, token, o) => (await get('/api/reply', { host: REMOTE, origin: o, 'x-cockpit-send': cfg.proof(token, 'send') }, 'POST')).status;
  await withServer({ remoteHost: 'Box.Tail1.ts.net' }, {}, async ({ get, token }) => {
    assert.equal((await get('/api/health', { host: REMOTE })).status, 200);
    assert.equal((await get('/api/sessions', { host: REMOTE })).status, 403, 'no key, no sessions');
    for (const host of [REMOTE + '.evil.example', 'evil' + REMOTE, REMOTE + ':8443']) assert.equal((await get('/api/health', { host })).status, 421, host);
    assert.equal(await origin(get, token, 'https://' + REMOTE), 400, 'past the guard: the route refuses the empty body');
    for (const o of ['http://' + REMOTE, 'https://' + REMOTE + ':8443', 'https://' + REMOTE + '.evil.example', 'https://evil' + REMOTE, 'ftp://' + REMOTE]) {
      assert.equal(await origin(get, token, o), 403, o);
    }
  });
  assert.equal((await req('POST', '/api/reply', {}, { 'x-cockpit-send': SEND(), origin: 'https://' + REMOTE })).status, 403);
});

test('remoteHost is read only from the user\'s config.json, not the environment', async () => {
  await withServer({}, { COCKPIT_REMOTE_HOST: REMOTE, COCKPIT_REMOTEHOST: REMOTE, REMOTE_HOST: REMOTE }, async ({ get }) => {
    assert.equal((await get('/api/health', { host: REMOTE })).status, 421);
  });
});

test('a value with a port, a path, a wildcard or spaces is ignored and doctor reports it', async () => {
  assert.equal(cfg.hostName('Box.Tail1.ts.net'), REMOTE);
  const bad = [REMOTE + ':443', 'https://' + REMOTE, REMOTE + '/x', '*.ts.net', '*', ' ' + REMOTE, REMOTE + ' ', 'a b', REMOTE + '.', '', 5, [REMOTE], null,
    'localhost', 'LocalHost', 'app.localhost', 'a.b.localhost', '127.0.0.1', '192.168.1.10', '100.64.0.1', '127.1', '2130706433', '0x7f.0.0.1'];
  for (const v of bad) assert.equal(cfg.hostName(v), '', JSON.stringify(v));
  await withServer({ remoteHost: REMOTE + ':443' }, {}, async ({ get, dir, port }) => {
    assert.equal((await get('/api/health', { host: REMOTE })).status, 421);
    assert.equal((await get('/api/health', { host: REMOTE + ':443' })).status, 421);
    const out = (await cliAsync(['doctor'], { COCKPIT_DIR: dir, COCKPIT_PORT: String(port) })).out;
    assert.match(out, /"remoteHost" is ignored/);
    assert.doesNotMatch(out, /unknown key/);
  });
});

test('doctor reports localhost and IP addresses as remoteHost', async () => {
  for (const remoteHost of ['localhost', 'box.localhost', '192.168.1.10']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-doctor-'));
    try {
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ remoteHost }));
      assert.match((await cliAsync(['doctor'], { COCKPIT_DIR: dir })).out, /"remoteHost" is ignored/, remoteHost);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('cli phone prints the steps and the page-key link, and changes nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-phone-'));
  const at = { COCKPIT_DIR: dir };
  try {
    assert.match((await cliAsync(['phone'], at)).out, /Phone access is off[\s\S]*"remoteHost"/);
    assert.deepEqual(fs.readdirSync(dir), []);
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ remoteHost: REMOTE }));
    fs.writeFileSync(path.join(dir, 'token'), TOKEN);
    const out = (await cliAsync(['phone'], at)).out;
    assert.ok(out.includes('tailscale serve --bg http://127.0.0.1:' + PORT));
    assert.ok(out.includes('https://' + REMOTE + '/#k=' + PK()));
    assert.ok(!out.includes(TOKEN) && !out.includes(SEND()));
    assert.deepEqual(fs.readdirSync(dir).sort(), ['config.json', 'token']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('GET /api/phone names the remote host, to a key holder only', async () => {
  assert.equal((await req('GET', '/api/phone', null, {})).status, 403);
  assert.equal((await req('GET', '/api/phone?k=' + PK())).body, '{"remoteHost":""}');
  await withServer({ remoteHost: 'Box.Tail1.ts.net' }, {}, async ({ get, token }) => {
    const r = await get('/api/phone', { 'x-cockpit': token });
    assert.equal(r.body, JSON.stringify({ remoteHost: REMOTE }));
    assert.equal((await get('/qr.js')).status, 200);
  });
});

test('the server still listens only on 127.0.0.1', async () => {
  assert.equal(cfg.host, '127.0.0.1');
  const others = Object.values(os.networkInterfaces()).flat().filter(a => !a.internal && a.family === 'IPv4').map(a => a.address);
  await withServer({ remoteHost: REMOTE }, {}, async ({ port }) => {
    for (const address of others) {
      const reached = await new Promise(resolve => {
        const s = require('net').connect({ host: address, port, timeout: 500 });
        const end = v => { s.destroy(); resolve(v); };
        s.on('connect', () => end(true)); s.on('error', () => end(false)); s.on('timeout', () => end(false));
      });
      assert.equal(reached, false, address);
    }
  });
});

// An é is two bytes; a chunk boundary between them must not turn it into two replacement characters.
const E_ACUTE = '\u00e9';
function splitInside(json) {
  const buf = Buffer.from(json), at = buf.indexOf(Buffer.from(E_ACUTE)) + 1;
  return [buf.subarray(0, at), buf.subarray(at)];
}

test('a posted prompt split inside a multi-byte character arrives whole', async () => {
  const [a, b] = splitInside(JSON.stringify({ sid: 'utf8', kind: 'prompt', text: 'caf' + E_ACUTE }));
  await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, path: '/api/event', method: 'POST',
      headers: { 'x-cockpit': TOKEN, 'content-type': 'application/json', 'content-length': a.length + b.length } }, res => { res.resume(); res.on('end', resolve); });
    r.on('error', reject);
    r.write(a); setTimeout(() => r.end(b), 100);
  });
  const init = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/api/s/utf8/stream?k=' + PK() }, res => {
      let d = ''; res.setEncoding('utf8');
      res.on('data', c => { d += c; const m = /event: init\ndata: (.*)\n\n/.exec(d); if (m) { resolve(JSON.parse(m[1])); res.destroy(); } });
    }).on('error', reject);
  });
  assert.equal(init.events.find(e => e.kind === 'prompt').text, 'caf' + E_ACUTE);
});

test('a reply split inside a multi-byte character is read whole by cfg.call', async () => {
  const [a, b] = splitInside(JSON.stringify({ text: 'caf' + E_ACUTE }));
  const s = http.createServer((q, r) => { r.write(a); setTimeout(() => r.end(b), 100); });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  // A child, because config.js takes the port from the environment when it loads.
  const c = spawn(process.execPath, ['-e', 'require(process.argv[1]).call("GET", "/").then(r => process.stdout.write(r.text))',
    path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'config.js')], { env: { ...env, COCKPIT_PORT: String(s.address().port) } });
  let out = ''; c.stdout.setEncoding('utf8'); c.stdout.on('data', d => (out += d));
  await new Promise(r => c.on('close', r));
  s.close();
  assert.equal(out, 'caf' + E_ACUTE);
});

// A save waits up to a second; every way out of the server writes it first.
async function savedAfter(leave, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-flush-'));
  try {
    const s = await serverOn(dir, opts);
    try {
      await req('POST', '/api/event', { sid: 'last', kind: 'prompt', text: 'bye' }, { 'x-cockpit': s.token }, s.port);
      await leave(s);
      await until(() => s.srv.exitCode !== null);
      return JSON.parse(fs.readFileSync(path.join(dir, 'sessions', 'last.json'), 'utf8')).events.map(e => e.text);
    } finally { await s.stop(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('an event posted just before /api/shutdown is in the saved file', async () => {
  assert.deepEqual(await savedAfter(s => req('POST', '/api/shutdown', null, { 'x-cockpit': s.token }, s.port)), ['bye']);
});

test('a signal saves what is pending before the server exits', async () => {
  // Windows can't deliver SIGTERM to a child, so the child raises it on itself when told to.
  const pre = path.join(DIR, 'raise.js');
  fs.writeFileSync(pre, "process.on('message', s => process.emit(s, s)); process.channel.unref();");
  assert.deepEqual(await savedAfter(s => s.srv.send('SIGTERM'), { args: ['-r', pre], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }), ['bye']);
});

test('a session stream also carries the session list, unchanged lists are not sent, 100 events in a second send at most 2', async () => {
  await withServer({}, {}, async ({ port, token }) => {
    const post = ev => req('POST', '/api/event', ev, { 'x-cockpit': token }, port);
    await post({ sid: 'list', kind: 'prompt', text: 'hi' });
    const page = watch('/api/s/list/stream', port, pageKey(token));
    try {
      await page.ready;
      await sleep(1500);
      assert.equal(page.events('sessions').length, 1, 'once, with init');
      assert.equal(page.events('sessions')[0][0].view.state, 'working');
      const from = Date.now();
      await Promise.all(Array.from({ length: 100 }, (_, i) => post({ sid: 'list', kind: 'prompt', text: 'n' + i })));
      const spent = Date.now() - from;
      await sleep(1500);
      const more = page.events('sessions').length - 1;
      assert.ok(more >= 1 && more <= 1 + Math.ceil(spent / 1000), more + ' lists in ' + spent + ' ms');
    } finally { page.close(); }
  });
});

test('/api/v1/sessions holds no prompt, question, path or command from a session that has all four', async () => {
  const sid = 'quiet-' + Date.now(), post = ev => req('POST', '/api/event', { sid, ...ev }, { 'x-cockpit': TOKEN });
  await post({ kind: 'prompt', text: 'Ship the export' });
  await post({ kind: 'prompt', text: 'zebraprompt' });
  await post({ kind: 'tool', name: 'Bash', summary: 'zebracommand' });
  await post({ kind: 'tool', name: 'Edit', summary: 'src/zebrapath.js', file: 'src/zebrapath.js' });
  const asking = req('POST', '/api/ask', { sid, tool: 'AskUserQuestion', input: { questions: [{ question: 'zebraquestion?', options: [{ label: 'yes' }] }] } }, { 'x-cockpit': TOKEN });
  try {
    const mine = () => req('GET', '/api/v1/sessions', null, { 'x-cockpit': PK() });
    let body;
    for (let i = 0; i < 40 && !/asked you a question/.test(body || ''); i++) { await sleep(50); body = (await mine()).body; }
    assert.equal(JSON.parse(body).sessions.find(s => s.id === sid).view.state, 'question');
    assert.doesNotMatch(body, /zebra/);
    await post({ kind: 'waiting', text: 'Codex wants to run Bash: cat /etc/zebrasecret' });
    const views = JSON.parse((await mine()).body).sessions.map(s => s.view);
    assert.doesNotMatch(JSON.stringify(views), /zebra/);
  } finally {
    await post({ kind: 'session_end' });
    await asking;
  }
});

const mineOf = async sid => JSON.parse((await req('GET', '/api/v1/sessions', null, { 'x-cockpit': PK() })).body).sessions.find(s => s.id === sid);

test('/api/v1/sessions view never holds the first prompt', async () => {
  const sid = 'hostile-' + Date.now(), post = ev => req('POST', '/api/event', { sid, ...ev }, { 'x-cockpit': TOKEN });
  await post({ kind: 'prompt', text: 'run cat /etc/zebrapasswd && rm zebra.js' });
  for (const ev of [null, { kind: 'stop' }, { kind: 'session_end' }]) {
    if (ev) await post(ev);
    assert.doesNotMatch(JSON.stringify((await mineOf(sid)).view), /zebra/);
  }
});

test('a plan sent back from the page, and an interrupt, stop asking for you', async () => {
  const sid = 'sent-' + Date.now(), post = ev => req('POST', '/api/event', { sid, ...ev }, { 'x-cockpit': TOKEN });
  const send = { 'x-cockpit-send': require('../mission-cockpit/scripts/config').proof(TOKEN, 'send') };
  await post({ kind: 'prompt', text: 'plan it' });
  const asking = req('POST', '/api/ask', { sid, tool: 'ExitPlanMode', input: { plan: '# P' } }, { 'x-cockpit': TOKEN });
  let card;
  for (let i = 0; i < 40 && !card; i++) { await sleep(50); card = JSON.parse((await req('GET', '/api/replies', null, send)).body).cards.find(c => c.sid === sid); }
  assert.equal((await mineOf(sid)).view.state, 'plan');
  await req('POST', '/api/reply', { id: card.id, reply: { kind: 'sendback', text: 'smaller' } }, send);
  await asking;
  assert.equal((await mineOf(sid)).view.state, 'working');
  await post({ kind: 'interrupt', t: Date.now() + 2000 }); // well after the prompt
  assert.equal((await mineOf(sid)).view.state, 'turn');
});

test('10: /api/stream sends an unchanged list once', async () => {
  await withServer({}, {}, async ({ port, token }) => {
    await req('POST', '/api/event', { sid: 'once', kind: 'prompt', text: 'hi' }, { 'x-cockpit': token }, port);
    const all = watch('/api/stream', port, pageKey(token));
    try {
      await all.ready;
      await sleep(1500);
      const page = watch('/api/s/once/stream', port, pageKey(token));
      try { await page.ready; await sleep(1500); } finally { page.close(); }
      // one with connect, one when the session page joined (it changes "watching")
      assert.deepEqual(all.events('sessions').map(l => l[0].watching).slice(0, 2), [0, 1]);
      assert.equal(all.events('sessions').filter(l => l[0].watching === 0).length, 1);
    } finally { all.close(); }
  });
});

test('11: the timed check delivers a state that time alone changed', async () => {
  await withServer({}, { COCKPIT_CHECK_MS: '200' }, async ({ port, token }) => {
    // Silent for 5 minutes less 3 s, with no task: "working" now, "turn" 3 s on with no event at all.
    await req('POST', '/api/event', { sid: 'tick', kind: 'prompt', text: 'hi', t: Date.now() - Core.STALL_MS + 3000 }, { 'x-cockpit': token }, port);
    const page = watch('/api/s/tick/stream', port, pageKey(token));
    try {
      await page.ready;
      assert.equal((await page.until('sessions'))[0][0].view.state, 'working');
      await until(() => page.events('sessions').at(-1)[0].view.state === 'turn', 8000);
    } finally { page.close(); }
  });
});

test("A: after a background agent's interrupt, a plan approved in the terminal is still recorded", async () => {
  const sid = 'kept-' + Date.now(), post = ev => req('POST', '/api/event', { sid, ...ev }, { 'x-cockpit': TOKEN });
  const { planHash } = require('../mission-cockpit/scripts/hook');
  const send = { 'x-cockpit-send': require('../mission-cockpit/scripts/config').proof(TOKEN, 'send') };
  await post({ kind: 'prompt', text: 'plan it' });
  const asking = req('POST', '/api/ask', { sid, tool: 'ExitPlanMode', input: { plan: '# P' } }, { 'x-cockpit': TOKEN });
  const cards = async () => JSON.parse((await req('GET', '/api/replies', null, send)).body).cards.filter(c => c.sid === sid);
  for (let i = 0; i < 40 && !(await cards()).length; i++) await sleep(50);
  await post({ kind: 'interrupt', agent: 'bg1', t: Date.now() + 10 });
  assert.equal((await cards()).length, 1, 'the card is still open');
  await post({ kind: 'tool', name: 'ExitPlanMode', planHash: planHash('# P'), t: Date.now() + 20 });
  await asking;
  const page = watch('/api/s/' + sid + '/stream');
  try {
    await page.ready;
    assert.ok((await page.until('init'))[0].events.some(e => e.kind === 'plan' && e.decision === 'approved'));
  } finally { page.close(); }
});

test('a running task gone quiet reaches an open page by the timed check, and the next event brings it back', async () => {
  await withServer({}, { COCKPIT_CHECK_MS: '200' }, async ({ port, token }) => {
    const post = ev => req('POST', '/api/event', { sid: 'hush', ...ev }, { 'x-cockpit': token }, port);
    const t = Date.now() - Core.STALL_MS + 3000; // five minutes of silence, 3 s from now
    await post({ kind: 'prompt', text: 'hi', t });
    await post({ kind: 'task_create', id: '1', subject: 'Build', t });
    await post({ kind: 'task_update', id: '1', status: 'in_progress', t });
    const page = watch('/api/s/hush/stream', port, pageKey(token));
    try {
      await page.ready;
      const last = () => page.events('sessions').at(-1)[0].view;
      assert.equal((await page.until('sessions'))[0][0].view.state, 'working');
      await until(() => last().state === 'turn', 8000);
      assert.equal(last().line, 'Nothing has happened for 5 minutes');
      await post({ kind: 'tool', name: 'Read', summary: 'a.js' });
      await until(() => last().state === 'working');
    } finally { page.close(); }
  });
});

/* ---------- a question that is over with no event to say so (v1.14.0) ---------- */
test('a question closed with Esc, or answered on the page, stops needing you at once; one handed to the terminal does not', async () => {
  const send = { 'x-cockpit-send': require('../mission-cockpit/scripts/config').proof(TOKEN, 'send') }, key = { 'x-cockpit': TOKEN };
  const cards = async sid => JSON.parse((await req('GET', '/api/replies', null, send)).body).cards.filter(c => c.sid === sid);
  const state = async sid => JSON.parse((await req('GET', '/api/sessions', null, key)).body).find(s => s.id === sid).view.state;
  const reply = (id, r) => req('POST', '/api/reply', { id, reply: r }, send);
  const start = sid => req('POST', '/api/event', { sid, kind: 'prompt', text: 'hi' }, key);
  // Claude asks: the hook's request stays open until it is answered; esc() drops it, as Claude Code does.
  const ask = async sid => {
    const body = JSON.stringify({ sid, tool: 'AskUserQuestion', input: { questions: [{ question: 'Which?', options: [{ label: 'yes' }] }] } });
    const hook = http.request({ host: '127.0.0.1', port: PORT, path: '/api/ask', method: 'POST', headers: { ...key, 'content-length': Buffer.byteLength(body) } }, r => r.resume().on('error', () => {}));
    hook.on('error', () => {}); hook.end(body); // dropped on purpose
    for (let i = 0; i < 40; i++, await sleep(50)) {
      const c = (await cards(sid))[0];
      if (c) return { id: c.id, esc: async () => { hook.destroy(); while ((await cards(sid)).length) await sleep(20); } };
    }
    throw new Error('no card for ' + sid);
  };
  await start('esc'); const q = await ask('esc');
  assert.equal(await state('esc'), 'question');
  await q.esc(); assert.equal(await state('esc'), 'turn');
  await ask('esc'); assert.equal(await state('esc'), 'question', 'the next one counts again');

  await start('page');
  assert.equal((await reply((await ask('page')).id, { kind: 'answer', picks: [{ options: [0] }] })).status, 200);
  assert.equal(await state('page'), 'turn', "the tool's own event is late");

  await start('term');
  assert.equal((await reply((await ask('term')).id, { kind: 'released' })).status, 200);
  assert.equal(await state('term'), 'question', 'still open in the terminal');

  await start('perm'); const p = await ask('perm');
  await req('POST', '/api/event', { sid: 'perm', kind: 'waiting', text: 'Claude needs your permission to use Bash' }, key);
  await p.esc(); assert.equal(await state('perm'), 'permission', 'a permission that came after it stays');
});

test("a sub-agent's permission comes back when the question over it is closed, answered or sent back; so does its own question", async () => {
  const send = { 'x-cockpit-send': require('../mission-cockpit/scripts/config').proof(TOKEN, 'send') }, key = { 'x-cockpit': TOKEN };
  const cards = async sid => JSON.parse((await req('GET', '/api/replies', null, send)).body).cards.filter(c => c.sid === sid);
  const seen = async sid => { const s = JSON.parse((await req('GET', '/api/sessions', null, key)).body).find(x => x.id === sid); return [s.view.state, s.waiting && s.waiting.agent]; };
  const reply = (c, r) => req('POST', '/api/reply', { id: c.id, reply: r }, send), event = e => req('POST', '/api/event', e, key);
  const ask = async (sid, agent = null, tool = 'AskUserQuestion') => {
    const input = tool === 'ExitPlanMode' ? { plan: '# Plan\n\nDo it' } : { questions: [{ question: 'Which?', options: [{ label: 'yes' }] }] };
    const body = JSON.stringify({ sid, agent, tool, input });
    const hook = http.request({ host: '127.0.0.1', port: PORT, path: '/api/ask', method: 'POST', headers: { ...key, 'content-length': Buffer.byteLength(body) } }, r => r.resume().on('error', () => {}));
    hook.on('error', () => {}); hook.end(body); // dropped on purpose
    for (let i = 0; i < 40; i++, await sleep(50)) {
      const c = (await cards(sid)).find(x => x.agent === agent);
      if (c) return { ...c, esc: async () => { hook.destroy(); while ((await cards(sid)).some(x => x.id === c.id)) await sleep(20); } };
    }
    throw new Error('no card for ' + sid);
  };
  const begin = async (sid, perm = true) => {
    for (const e of [{ kind: 'prompt', text: 'hi' }, { kind: 'agent_launch', type: 'Explore', desc: 'look', bg: true }, { kind: 'agent_start', agent_id: 'a1', agent_type: 'Explore' },
      { kind: 'tool_start', id: 's1', agent: 'a1' }, ...(perm ? [{ kind: 'waiting', text: 'Claude needs your permission to use Bash' }] : [])]) await event({ sid, ...e });
  };
  const HELD = ['permission', 'a1'];

  await begin('under-esc'); const q = await ask('under-esc');
  assert.deepEqual(await seen('under-esc'), ['question', null]);
  await event({ sid: 'under-esc', kind: 'waiting', text: 'Claude needs your permission to use AskUserQuestion' }); // the question's own notification
  await q.esc(); assert.deepEqual(await seen('under-esc'), HELD);
  await event({ sid: 'under-esc', kind: 'tool', name: 'Bash', id: 's1', agent: 'a1' });
  assert.deepEqual(await seen('under-esc'), ['working', null], 'nothing is left');

  // What came after a dismissed question is over too: nothing says the question again.
  await event({ sid: 'over-esc', kind: 'prompt', text: 'hi' }); const gone = await ask('over-esc'); await gone.esc();
  await begin('over-esc-a', false); const first = await ask('over-esc-a'); await first.esc();
  await event({ sid: 'over-esc-a', kind: 'waiting', agent: 'a1', text: 'Claude needs your permission to use Bash' });
  assert.deepEqual(await seen('over-esc-a'), HELD);
  await event({ sid: 'over-esc-a', kind: 'tool', name: 'Bash', id: 's1', agent: 'a1' });
  for (const sid of ['over-esc', 'over-esc-a']) {
    const s = JSON.parse((await req('GET', '/api/sessions', null, key)).body).find(x => x.id === sid);
    assert.notEqual(s.lane, 'needs', sid); assert.notEqual(s.status, 'waiting', sid);
    assert.equal(JSON.parse((await req('GET', '/api/v1/s/' + sid + '/state', null, key)).body).waiting, null, sid);
  }

  await begin('under-answer'); await reply(await ask('under-answer'), { kind: 'answer', picks: [{ options: [0] }] });
  assert.deepEqual(await seen('under-answer'), HELD);

  await begin('under-plan'); const plan = await ask('under-plan', null, 'ExitPlanMode');
  assert.equal((await reply(plan, { kind: 'sendback', text: 'No' })).status, 200);
  assert.deepEqual(await seen('under-plan'), HELD);

  // Sent back with nothing under it: Claude works on, as a replay of the log says too.
  await event({ sid: 'plan-back', kind: 'prompt', text: 'hi' });
  assert.equal((await reply(await ask('plan-back', null, 'ExitPlanMode'), { kind: 'sendback', text: 'No' })).status, 200);
  assert.deepEqual(await seen('plan-back'), ['working', null]);

  await begin('under-term', false); await reply(await ask('under-term', 'a1'), { kind: 'released' });
  await (await ask('under-term')).esc();
  assert.deepEqual(await seen('under-term'), ['question', 'a1'], 'handed to the terminal, so still open there');
});

test('a page that stops reading is not sent every list, and catches up when it reads again', async () => {
  await withServer({}, { COCKPIT_CHECK_MS: '200' }, async ({ port, token }) => {
    const post = ev => req('POST', '/api/event', ev, { 'x-cockpit': token }, port), text = 'x'.repeat(200), N = 250;
    for (let i = 0; i < 100; i++) await post({ sid: 's' + i, kind: 'prompt', text });
    let raw = '';
    const res = await new Promise(r => http.get({ host: '127.0.0.1', port, path: '/api/stream?k=' + pageKey(token) }, r));
    res.pause();
    for (let i = 0; i < N; i++) await post({ sid: 's0', kind: 'prompt', text: text + i });
    await post({ sid: 's0', kind: 'task_create', id: '1', subject: 'the last one' });
    res.setEncoding('utf8'); res.on('data', c => { raw += c; }); res.resume();
    const lists = () => raw.split('event: sessions\n').slice(1);
    try {
      await until(() => /"total":1/.test(lists().at(-1) || ''), 8000);
      assert.ok(lists().length < N / 2, lists().length + ' lists for ' + N + ' events');
    } finally { res.destroy(); }
  });
});

/* ---------- phone alerts (v1.14.0): the stub takes every alert, so nothing here reaches a push service ---------- */
const STUB = path.join(__dirname, 'fixtures', 'push-stub.js');
const { device } = require(STUB);
// A server whose alerts come here, on a clock moved with after(ms).
async function alertServer(dir, more = []) {
  const s = await serverOn(dir, { args: ['-r', STUB, ...more], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], extra: { PUSH_STUB: '1' } });
  const sent = [], send = { 'x-cockpit-send': cfg.proof(s.token, 'send') };
  s.srv.on('message', m => { if (m.to) sent.push(m); });
  const tell = m => new Promise(r => { const on = x => { if (x.done) { s.srv.off('message', on); r(); } }; s.srv.on('message', on); s.srv.send(m); });
  const api = async (method, body) => { const r = await req(method, '/api/push', body, send, s.port); return { status: r.status, ...JSON.parse(r.body) }; };
  const post = ev => req('POST', '/api/event', ev, { 'x-cockpit': s.token }, s.port);
  // Claude asks: resolves once the card is open. The hook's own request stays open until it is answered.
  const ask = async (sid, tool = 'AskUserQuestion') => {
    const input = tool === 'ExitPlanMode' ? { plan: '# zebraplan' } : { questions: [{ question: 'zebraquestion?', options: [{ label: 'yes' }] }] };
    const body = JSON.stringify({ sid, tool, input });
    const hook = http.request({ host: '127.0.0.1', port: s.port, path: '/api/ask', method: 'POST', headers: { 'x-cockpit': s.token, 'content-length': Buffer.byteLength(body) } }, r => r.resume().on('error', () => {}));
    hook.on('error', () => {}); // the server may stop first, and Esc drops it
    hook.end(body);
    for (let i = 0; i < 40; i++) {
      const card = (await cards()).find(c => c.sid === sid);
      if (card) return { id: card.id, esc: async () => { hook.destroy(); while ((await cards()).some(c => c.id === card.id)) await sleep(20); } };
      await sleep(50);
    }
    throw new Error('no card for ' + sid);
  };
  const cards = async () => JSON.parse((await req('GET', '/api/replies', null, send, s.port)).body).cards;
  const reply = (id, r) => req('POST', '/api/reply', { id, reply: r }, send, s.port);
  const state = async sid => JSON.parse((await req('GET', '/api/v1/sessions', null, send, s.port)).body).sessions.find(x => x.id === sid).view.state;
  return { ...s, reply, state, sent, tell, after: ms => tell({ advance: ms }), api, post, ask };
}
const rmDir = dir => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
async function withAlerts(fn, before = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-alerts-'));
  try {
    before(dir);
    const s = await alertServer(dir);
    try { await fn(s, dir); } finally { await s.stop(); }
  } finally { rmDir(dir); }
}
const start = (s, sid) => s.post({ sid, kind: 'session_start', cwd: '/home/me/zebradir/portal' });
const answered = (s, sid) => s.post({ sid, kind: 'tool', name: 'AskUserQuestion' });
const permission = (s, sid) => s.post({ sid, kind: 'waiting', agent: 'a9', text: 'Claude needs your permission to use Bash' });

test('phone alerts: a question that waits 30 seconds reaches the phone once, and says no more than it should', () => withAlerts(async s => {
  const phone = device();
  assert.deepEqual(await s.api('POST', { action: 'add', subscription: phone.subscription }), { status: 200, ok: true, devices: 1 });
  await start(s, 'q1');
  await s.ask('q1');
  await s.after(25e3);
  assert.equal(s.sent.length, 0);
  await s.after(6e3);
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].to, phone.subscription.endpoint);
  assert.deepEqual(phone.read(s.sent[0].body), { title: 'Claude needs you', project: 'portal', kind: 'question', url: '/s/q1' });
  // A sub-agent's permission on top of it, and its end, are not a new question.
  await permission(s, 'q1');
  await s.after(60e3);
  await s.post({ sid: 'q1', kind: 'tool', name: 'Bash', agent: 'a9' });
  await s.after(60e3);
  assert.equal(s.sent.length, 1);
  await answered(s, 'q1');
  await start(s, 'p1');
  await s.ask('p1', 'ExitPlanMode');
  await s.after(31e3);
  assert.equal(s.sent.length, 2);
  assert.equal(phone.read(s.sent[1].body).kind, 'plan');
}));

test('phone alerts: nothing goes out for an answered question or a permission', () => withAlerts(async s => {
  await s.api('POST', { action: 'add', subscription: device().subscription });
  await start(s, 'fast');
  await s.ask('fast');
  await answered(s, 'fast');
  await start(s, 'perm');
  await permission(s, 'perm');
  // Answered while a sub-agent's permission is still open: the permission stays, the question is over.
  await start(s, 'under');
  await s.ask('under');
  await permission(s, 'under');
  await answered(s, 'under');
  // The same with a question the server only heard about, with no card.
  await start(s, 'bare');
  await s.post({ sid: 'bare', kind: 'waiting', text: 'Claude needs your permission to use AskUserQuestion' });
  await permission(s, 'bare');
  await answered(s, 'bare');
  await start(s, 'ended');
  await s.ask('ended');
  await s.post({ sid: 'ended', kind: 'session_end' });
  await s.after(31e3);
  await s.after(60e3);
  assert.equal(s.sent.length, 0);
}));

test('phone alerts: a question closed with Esc, or answered on the page, is over at once; the next one alerts', () => withAlerts(async s => {
  await s.api('POST', { action: 'add', subscription: device().subscription });
  await start(s, 'esc');
  const q = await s.ask('esc');
  assert.equal(await s.state('esc'), 'question');
  await q.esc();
  assert.equal(await s.state('esc'), 'turn');
  await start(s, 'page');
  assert.equal((await s.reply((await s.ask('page')).id, { kind: 'answer', picks: [{ options: [0] }] })).status, 200);
  assert.equal(await s.state('page'), 'turn'); // the tool's own event is late
  await s.after(31e3);
  assert.equal(s.sent.length, 0);
  await s.ask('esc');
  assert.equal(await s.state('esc'), 'question');
  await s.after(31e3);
  assert.equal(s.sent.length, 1);
}));

test('phone alerts: a question handed to the terminal, and a permission left when a question closes, still need you', () => withAlerts(async s => {
  await s.api('POST', { action: 'add', subscription: device().subscription });
  await start(s, 'term');
  assert.equal((await s.reply((await s.ask('term')).id, { kind: 'released' })).status, 200);
  assert.equal(await s.state('term'), 'question');
  await start(s, 'perm');
  const q = await s.ask('perm');
  await permission(s, 'perm');
  await q.esc();
  assert.equal(await s.state('perm'), 'permission');
  await s.after(31e3);
  assert.equal(s.sent.length, 1, 'only the one in the terminal');
}));

test('phone alerts: a project name cannot hide characters', () => withAlerts(async s => {
  const phone = device();
  await s.api('POST', { action: 'add', subscription: phone.subscription });
  await s.post({ sid: 'bidi', kind: 'session_start', cwd: '/home/me/por\u202etal' });
  await s.ask('bidi');
  await s.after(31e3);
  assert.equal(phone.read(s.sent[0].body).project, Core.visible('por\u202etal'));
}));

test('phone alerts: a hook that asks again before the saved sessions are loaded does not alert twice', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-alerts-')), slow = path.join(dir, 'slow.js');
  // Loading reaches no session: only the hook's own request brings it in.
  fs.writeFileSync(slow, `const S = require(${JSON.stringify(path.join(path.dirname(SERVER), 'sessions.js'))}), c = S.create; S.create = o => Object.assign(c(o), { loadAll() {} });`);
  try {
    const one = await alertServer(dir);
    try {
      await one.api('POST', { action: 'add', subscription: device().subscription });
      await start(one, 'again');
      await one.ask('again');
      await one.after(31e3);
      assert.equal(one.sent.length, 1);
      await until(() => /asked you a question/.test(fs.readFileSync(path.join(dir, 'sessions', 'again.json'), 'utf8')));
    } finally { await one.stop(); }
    const two = await alertServer(dir, ['-r', slow]);
    try {
      await two.ask('again');
      await two.after(31e3);
      assert.equal(two.sent.length, 0);
    } finally { await two.stop(); }
  } finally { rmDir(dir); }
});

test('phone alerts: a permission on top of a question without a card leaves its one alert alone', () => withAlerts(async s => {
  const phone = device(), asks = { sid: 'bare', kind: 'waiting', text: 'Claude needs your permission to use AskUserQuestion' };
  await s.api('POST', { action: 'add', subscription: phone.subscription });
  await start(s, 'bare');
  await s.post(asks);
  await permission(s, 'bare');
  await s.after(31e3);
  assert.deepEqual(s.sent.map(m => phone.read(m.body).kind), ['question']);
  await s.post(asks); // announced again, with a newer time
  await s.after(31e3);
  assert.equal(s.sent.length, 1);
}));

test('phone alerts: a restarted server announces a wait that is still open, and never twice', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-alerts-')), phone = device();
  const once = async fn => { const s = await alertServer(dir); try { await fn(s); } finally { await s.stop(); } };
  try {
    await once(async s => {
      await s.api('POST', { action: 'add', subscription: phone.subscription });
      await start(s, 'open');
      await s.post({ sid: 'open', kind: 'waiting', text: 'Claude wants you to review a plan' });
      await until(() => /review a plan/.test(fs.readFileSync(path.join(dir, 'sessions', 'open.json'), 'utf8')));
      assert.equal(s.sent.length, 0);
    });
    await once(async s => { // no event reaches this one
      for (let i = 0; i < 100 && !s.sent.length; i++) await s.after(1e3);
      assert.deepEqual(s.sent.map(m => phone.read(m.body).kind), ['plan']);
    });
    await once(async s => { await sleep(300); await s.after(60e3); assert.equal(s.sent.length, 0); });
  } finally { rmDir(dir); }
});

test('phone alerts: a permission over a question that alerted: a restart does not alert again, and the question over is over', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-alerts-')), asks = { sid: 'bare', kind: 'waiting', text: 'Claude needs your permission to use AskUserQuestion' };
  try {
    const one = await alertServer(dir);
    try {
      await one.api('POST', { action: 'add', subscription: device().subscription });
      await start(one, 'bare'); await one.post(asks); await one.after(31e3);
      assert.equal(one.sent.length, 1);
      await permission(one, 'bare');
      await until(() => /to use Bash/.test(fs.readFileSync(path.join(dir, 'sessions', 'bare.json'), 'utf8')));
    } finally { await one.stop(); }
    const two = await alertServer(dir);
    try {
      await sleep(300); await two.after(60e3);
      await two.post({ sid: 'bare', kind: 'tool', name: 'Bash', agent: 'a9' }); // the question shows again
      await two.after(31e3);
      assert.equal(two.sent.length, 0);
      // Claude itself asks for a permission: its question was answered before that.
      await start(two, 'next'); await two.post({ ...asks, sid: 'next' });
      await two.post({ sid: 'next', kind: 'waiting', text: 'Claude needs your permission to use Bash' });
      await two.after(31e3);
      assert.equal(two.sent.length, 0);
    } finally { await two.stop(); }
  } finally { rmDir(dir); }
});

test('phone alerts: a question that comes back from under a newer one alerts once; silence alone never does', () => withAlerts(async s => {
  await s.api('POST', { action: 'add', subscription: device().subscription });
  await start(s, 'two');
  await s.post({ sid: 'two', kind: 'waiting', text: 'Claude asked you a question' });
  await s.after(31e3);
  assert.equal(s.sent.length, 1);
  const newer = await s.ask('two', 'ExitPlanMode');
  await s.after(31e3); await newer.esc(); await s.after(31e3);
  assert.equal(s.sent.length, 1);
  await start(s, 'quiet'); await s.post({ sid: 'quiet', kind: 'prompt', text: 'hi' });
  await s.after(3600e3);
  assert.equal(s.sent.length, 1);
}));

test('phone alerts: a page can add, test and remove a device, and is told what went wrong in plain words', () => withAlerts(async s => {
  const a = device(), b = device(), first = await s.api('GET');
  assert.deepEqual([first.status, first.enabled, first.devices, Buffer.from(first.publicKey, 'base64url').length], [200, true, 0, 65]);
  await s.api('POST', { action: 'add', subscription: a.subscription });
  assert.equal((await s.api('POST', { action: 'add', subscription: b.subscription })).devices, 2);
  assert.deepEqual(await s.api('POST', { action: 'test', subscription: a.subscription }), { status: 200, ok: true, devices: 2 });
  assert.equal(a.read(s.sent[0].body).kind, 'test');
  assert.deepEqual(await s.api('POST', { action: 'check', subscription: a.subscription }), { status: 200, ok: true, devices: 2, on: true, wrongKey: false });
  assert.equal((await s.api('POST', { action: 'check', subscription: device().subscription })).on, false);
  assert.deepEqual(await s.api('POST', { action: 'remove', subscription: a.subscription }), { status: 200, ok: true, devices: 1 });
  assert.deepEqual(await s.api('POST', { action: 'removeAll' }), { status: 200, ok: true, devices: 0 });
  assert.equal((await s.api('GET')).publicKey, first.publicKey);
  for (const body of [{ action: 'test', subscription: a.subscription }, { action: 'check' }, { action: 'add' }, { action: 'add', subscription: { endpoint: 'https://evil.example/x', keys: a.subscription.keys } },
    { action: 'remove' }, { action: 'test', subscription: { endpoint: 5 } }, { action: 'constructor' }, {}, [], 5]) {
    const r = await s.api('POST', body);
    assert.deepEqual([r.ok, typeof r.error], [false, 'string'], JSON.stringify(body));
    assert.ok(r.status >= 400, JSON.stringify(body));
    assert.doesNotMatch(r.error, /undefined|null|function/, r.error);
  }
  await s.api('POST', { action: 'add', subscription: a.subscription });
  await s.tell({ answer: 410 });
  const gone = await s.api('POST', { action: 'test', subscription: a.subscription });
  assert.deepEqual([gone.status, gone.ok, gone.devices], [502, false, 0]);
}));

test('phone alerts: a push.json that cannot be read is an answer, not a crash', () => withAlerts(async s => {
  for (const [method, body] of [['GET'], ['POST', { action: 'remove', subscription: device().subscription }], ['POST', { action: 'removeAll' }], ['POST', { action: 'add', subscription: device().subscription }]]) {
    const r = await s.api(method, body);
    assert.ok(r.status >= 400 && r.ok === false, method);
    assert.doesNotMatch(r.error, /E[A-Z]{4,}|[\\/]/, 'no code and no path');
  }
  await start(s, 'on');
  await s.ask('on');
  await s.after(31e3);
  assert.equal(JSON.parse((await answered(s, 'on')).body).ok, true);
}, dir => fs.mkdirSync(path.join(dir, 'push.json'))));

test('phone alerts: a push that never answers, or fails, delays no hook and no page', () => withAlerts(async s => {
  await s.api('POST', { action: 'add', subscription: device().subscription });
  for (const answer of ['hang', 'fail', 500]) {
    const before = s.sent.length, sid = 'w' + answer;
    await s.tell({ answer });
    await start(s, sid);
    await s.ask(sid);
    await s.after(31e3);
    assert.ok(s.sent.length > before, 'an alert is on its way');
    const from = Date.now();
    assert.equal(JSON.parse((await answered(s, sid)).body).ok, true);
    assert.equal((await req('GET', '/', null, {}, s.port)).status, 200);
    assert.ok(Date.now() - from < 2000, answer + ' took ' + (Date.now() - from) + ' ms');
  }
}));

test('phone alerts: "push": false says so, watches nothing and makes no file', () => withAlerts(async (s, dir) => {
  assert.deepEqual(await s.api('GET'), { status: 200, enabled: false, publicKey: '', devices: 0 });
  for (const action of ['add', 'test', 'remove', 'removeAll']) {
    const r = await s.api('POST', { action, subscription: device().subscription });
    assert.deepEqual([r.status, r.ok, r.enabled], [409, false, false], action);
  }
  await start(s, 'off');
  await s.ask('off');
  await s.after(31e3);
  assert.equal(s.sent.length, 0);
  assert.equal(fs.existsSync(path.join(dir, 'push.json')), false);
}, dir => fs.writeFileSync(path.join(dir, 'config.json'), '{"push":false}')));

test('phone alerts: a second server that loses the port leaves push.json alone', () => withAlerts(async (s, dir) => {
  await s.api('POST', { action: 'add', subscription: device().subscription });
  const file = path.join(dir, 'push.json'), before = fs.readFileSync(file, 'utf8');
  fs.unlinkSync(path.join(dir, 'token')); // so the second one makes up its own token, which would drop every device
  const late = spawn(process.execPath, [SERVER], { env: { ...env, COCKPIT_PORT: String(s.port), COCKPIT_DIR: dir }, stdio: 'ignore' });
  assert.equal(await new Promise(r => late.on('exit', r)), 0);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
}));

test('the worker, the manifest and the icon are served', async () => {
  const sw = await req('GET', '/sw.js');
  assert.equal(sw.status, 200);
  assert.match(sw.headers['content-type'], /^text\/javascript/);
  assert.equal(sw.headers['cache-control'], 'no-cache');
  const m = await req('GET', '/manifest.webmanifest'), j = JSON.parse(m.body);
  assert.equal(m.headers['content-type'], 'application/manifest+json');
  assert.deepEqual([j.id, j.start_url, j.scope, j.display], ['/', '/', '/', 'standalone']);
  assert.deepEqual(j.icons.map(i => [i.src, i.sizes, i.type]), [['/icon-180.png', '180x180', 'image/png']]);
  assert.equal((await req('GET', '/icon-180.png')).headers['content-type'], 'image/png');
  const png = fs.readFileSync(path.join(__dirname, '..', 'mission-cockpit', 'web', 'icon-180.png'));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [180, 180, 2]); // colour type 2: no alpha
});
