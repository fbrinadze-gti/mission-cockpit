'use strict';
// scripts/cli.js doctor: checks the setup, prints a fix for each problem, and with --fix repairs the safe ones.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const freePort = require('./fixtures/port.js');
const { execFile } = require('child_process');
const CLI = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'cli.js');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-doctor-'));
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-doctor-proj-'));
const PORT = String(freePort());
let n = 0;
// A fresh, not-yet-created cockpit folder per test, so tests never see each other's files.
const freshDir = () => path.join(ROOT, 'd' + ++n);
const baseEnv = () => { const e = { ...process.env }; for (const k of Object.keys(e)) if (k.startsWith('COCKPIT_')) delete e[k]; return e; };

function doctor(args, opts = {}) {
  const env = { ...baseEnv(), COCKPIT_DIR: opts.dir, COCKPIT_PORT: PORT, COCKPIT_NO_BROWSER: '1', ...opts.env };
  return new Promise(resolve => execFile(process.execPath, [CLI, 'doctor', ...args], { env, cwd: opts.cwd || PROJ, encoding: 'utf8', timeout: 20000 },
    (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out: stdout + stderr, stdout })));
}
function makeDir(files = {}) {
  const dir = freshDir();
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  for (const [f, body] of Object.entries(files)) {
    const p = path.join(dir, f);
    fs.writeFileSync(p, body);
    // Saved sessions look settled (a minute old); doctor leaves files written in the last few seconds alone.
    if (f.startsWith('sessions/')) { const t = (Date.now() - 60000) / 1000; fs.utimesSync(p, t, t); }
  }
  return dir;
}
const line = (out, id) => (out.split('\n').find(l => new RegExp('^\\S+ ' + id + '\\b').test(l)) || '');

// Stop any server a test started (doctor --fix), using each test folder's token, before removing the
// folders: Windows refuses to delete a folder a live server is using.
test.after(() => {
  const { spawnSync } = require('child_process');
  for (let i = 1; i <= n; i++) {
    const dir = path.join(ROOT, 'd' + i);
    if (fs.existsSync(path.join(dir, 'token'))) spawnSync(process.execPath, [CLI, 'stop'], { env: { ...baseEnv(), COCKPIT_DIR: dir, COCKPIT_PORT: PORT }, timeout: 10000 });
  }
  for (const d of [ROOT, PROJ]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('read-only run writes nothing, even when the folder does not exist', async () => {
  const dir = freshDir();
  const r = await doctor([], { dir });
  assert.ok(!fs.existsSync(dir), 'doctor created ' + dir);
  assert.match(line(r.out, 'folder'), /^⚠/, r.out);
  assert.match(r.out, /^Mission Cockpit doctor \(plugin v\d+\.\d+\.\d+\)/);
});

test('config with BOM fails and says why', async () => {
  const r = await doctor([], { dir: makeDir({ 'config.json': '\uFEFF{"open":"never"}' }) });
  assert.equal(r.code, 1, r.out);
  assert.match(line(r.out, 'config'), /^✗.*byte-order mark/, r.out);
});

test('broken config fails', async () => {
  const r = await doctor([], { dir: makeDir({ 'config.json': '{open:' }) });
  assert.equal(r.code, 1, r.out);
  assert.match(line(r.out, 'config'), /^✗/, r.out);
});

test('unknown config key warns with a suggestion', async () => {
  const r = await doctor([], { dir: makeDir({ 'config.json': '{"retention":7}' }) });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /unknown key "retention" \(did you mean "retentionDays"\?\)/);
});

test('invalid open value warns', async () => {
  const r = await doctor([], { dir: makeDir({ 'config.json': '{"open":"always"}' }) });
  assert.match(line(r.out, 'config'), /^⚠.*open/, r.out);
});

test('COCKPIT_DISABLE warns', async () => {
  const r = await doctor([], { dir: makeDir(), env: { COCKPIT_DISABLE: '1' } });
  assert.equal(r.code, 0, r.out);
  assert.match(line(r.out, 'env'), /^⚠.*COCKPIT_DISABLE/, r.out);
});

test('broken session warns', async () => {
  const dir = makeDir({ 'sessions/bad.json': '{', 'sessions/good.json': JSON.stringify({ id: 'good', events: [] }) });
  const r = await doctor([], { dir });
  assert.match(line(r.out, 'sessions'), /^⚠.*1 of 2/, r.out);
});

test('hooks: a recent event from this folder passes, another folder warns', async () => {
  const now = Date.now();
  const dir = makeDir({ 'sessions/s1.json': JSON.stringify({ id: 's1', events: [{ kind: 'session_start', cwd: PROJ, t: now - 60000 }, { kind: 'prompt', text: 'x', t: now }] }) });
  assert.match(line((await doctor([], { dir, cwd: PROJ })).out, 'hooks'), /^✓/);
  assert.match(line((await doctor([], { dir, cwd: ROOT })).out, 'hooks'), /^⚠/);
});

test('--json shape', async () => {
  const r = await doctor(['--json'], { dir: makeDir() });
  const j = JSON.parse(r.stdout);
  assert.equal(j.api, 1);
  assert.match(j.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(j.checks.map(c => c.id), ['node', 'folder', 'config', 'env', 'server', 'token', 'alerts', 'sessions', 'hooks']);
  for (const c of j.checks) {
    assert.ok(['ok', 'warn', 'fail'].includes(c.status), JSON.stringify(c));
    assert.equal(typeof c.detail, 'string');
    assert.ok(!('repair' in c));
  }
});

test('the token and page key are never printed', async () => {
  const token = 'd'.repeat(64);
  const dir = makeDir({ token });
  const key = require('../mission-cockpit/scripts/config').proof(token, 'page');
  for (const args of [[], ['--json']]) {
    const r = await doctor(args, { dir });
    assert.ok(!r.out.includes(token) && !r.out.includes(key), r.out);
  }
});

// --- server and token (Task 2) ---
const http = require('http');
const net = require('net');
const VERSION = require('../mission-cockpit/.claude-plugin/plugin.json').version;
const { proof } = require('../mission-cockpit/scripts/config');
const TOKEN = 'e'.repeat(64);

// A stand-in for whatever holds the port. health(nonce) is the /api/health reply; shutdowns counts POST /api/shutdown.
async function fakeServer(health, opts = {}) {
  const fake = { shutdowns: 0 };
  fake.server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api/shutdown') {
      fake.shutdowns++;
      res.end('{"ok":true}');
      if (opts.closeOnShutdown) { fake.server.close(); fake.server.closeAllConnections(); }
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(u.pathname === '/api/health' ? health(u.searchParams.get('nonce')) : {}));
  });
  await new Promise(r => fake.server.listen(Number(PORT), '127.0.0.1', r));
  fake.close = () => new Promise(r => { fake.server.closeAllConnections(); fake.server.close(() => r()); });
  return fake;
}
const cockpit = (version, key = TOKEN) => nonce => ({ app: 'mission-cockpit', version, pid: 4242, sessions: 0, open: 'first-task', proof: proof(key, nonce) });

test('no server: warns, token ok', async () => {
  const r = await doctor([], { dir: makeDir() });
  assert.match(line(r.out, 'server'), /^⚠.*isn't running/, r.out);
  assert.match(line(r.out, 'token'), /^✓/, r.out);
});

test('current server passes', async () => {
  const fake = await fakeServer(cockpit(VERSION));
  try {
    const r = await doctor([], { dir: makeDir({ token: TOKEN }) });
    assert.match(line(r.out, 'server'), new RegExp('^✓.*v' + VERSION.replace(/\./g, '\\.')), r.out);
    assert.match(line(r.out, 'token'), /^✓/, r.out);
  } finally { await fake.close(); }
});

test('older server fails', async () => {
  const fake = await fakeServer(cockpit('1.0.5'));
  try {
    const r = await doctor([], { dir: makeDir({ token: TOKEN }) });
    assert.equal(r.code, 1, r.out);
    assert.match(line(r.out, 'server'), /^✗.*older than this plugin/, r.out);
    assert.equal(fake.shutdowns, 0, 'a plain run must not stop the server');
  } finally { await fake.close(); }
});

test('pre-1.0.2 cockpit fails', async () => {
  const fake = await fakeServer(() => ({ app: 'mission-cockpit', version: '1.0.0' }));
  try {
    const r = await doctor([], { dir: makeDir() });
    assert.match(line(r.out, 'server'), /^✗.*before v1\.0\.2/, r.out);
    assert.doesNotMatch(line(r.out, 'token'), /^✗/, 'one problem, one ✗: the token check must not add conflicting advice');
  }
  finally { await fake.close(); }
});

test('foreign port fails', async () => {
  const fake = await fakeServer(() => ({}));
  try { assert.match(line((await doctor([], { dir: makeDir() })).out, 'server'), /^✗.*another program/); }
  finally { await fake.close(); }
});

test('silent port fails without hanging', async () => {
  const sockets = new Set();
  const srv = net.createServer(s => sockets.add(s));
  await new Promise(r => srv.listen(Number(PORT), '127.0.0.1', r));
  try {
    const t = Date.now();
    const r = await doctor([], { dir: makeDir() });
    assert.match(line(r.out, 'server'), /^✗.*another program/, r.out);
    assert.ok(Date.now() - t < 10000);
  } finally { for (const s of sockets) s.destroy(); await new Promise(r => srv.close(r)); }
});

test('cockpit that does not match the token file fails and names its pid', async () => {
  const fake = await fakeServer(cockpit(VERSION, 'f'.repeat(64)));
  try {
    const r = await doctor([], { dir: makeDir({ token: TOKEN }) });
    assert.match(line(r.out, 'server'), /^✗.*doesn't match the token file/, r.out);
    assert.match(r.out, /4242/);
  } finally { await fake.close(); }
});

test('running server with no token file fails the token check', async () => {
  const fake = await fakeServer(cockpit(VERSION));
  try { assert.match(line((await doctor([], { dir: makeDir() })).out, 'token'), /^✗.*missing/); }
  finally { await fake.close(); }
});

// --- --fix (Task 3) ---
// Stop a real server a --fix run started, so the next test has the port to itself.
// `stop` returns before the server exits, so wait until the port refuses connections.
async function stopServer(dir) {
  require('child_process').spawnSync(process.execPath, [CLI, 'stop'], { env: { ...baseEnv(), COCKPIT_DIR: dir, COCKPIT_PORT: PORT }, timeout: 10000 });
  const free = () => new Promise(r => { const s = net.connect(Number(PORT), '127.0.0.1'); s.on('connect', () => { s.destroy(); r(false); }); s.on('error', () => r(true)); });
  for (let i = 0; i < 40 && !(await free()); i++) await new Promise(r => setTimeout(r, 100));
}

test('--fix starts the server', async () => {
  const dir = makeDir();
  try {
    const r = await doctor(['--fix'], { dir });
    assert.equal(r.code, 0, r.out);
    assert.match(line(r.out, 'server'), /^✓/, r.out);
    assert.match(r.out, /fixed: started cockpit v/);
  } finally { await stopServer(dir); }
});

test('--fix replaces an older server', async () => {
  const dir = makeDir({ token: TOKEN });
  const fake = await fakeServer(cockpit('1.0.5'), { closeOnShutdown: true });
  try {
    const r = await doctor(['--fix'], { dir });
    assert.equal(fake.shutdowns, 1, r.out);
    assert.match(line(r.out, 'server'), new RegExp('^✓.*v' + VERSION.replace(/\./g, '\\.')), r.out);
    assert.match(r.out, /fixed: replaced v1\.0\.5 with v/);
  } finally { await fake.close().catch(() => {}); await stopServer(dir); }
});

test('--fix leaves a foreign port alone', async () => {
  const fake = await fakeServer(() => ({}));
  try {
    const r = await doctor(['--fix'], { dir: makeDir() });
    assert.equal(r.code, 1, r.out);
    assert.match(line(r.out, 'server'), /^✗.*another program/, r.out);
    assert.equal(fake.shutdowns, 0);
  } finally { await fake.close(); }
});

test('--fix creates the folder', async () => {
  const dir = freshDir();
  try {
    const r = await doctor(['--fix'], { dir });
    assert.ok(fs.existsSync(path.join(dir, 'sessions')), r.out);
    assert.match(line(r.out, 'folder'), /^✓/, r.out);
  } finally { await stopServer(dir); }
});

test('--fix quarantines broken sessions', async () => {
  const dir = makeDir({ 'sessions/bad.json': '{' });
  try {
    const r = await doctor(['--fix'], { dir });
    assert.ok(fs.existsSync(path.join(dir, 'sessions', 'broken', 'bad.json')), r.out);
    assert.ok(!fs.existsSync(path.join(dir, 'sessions', 'bad.json')));
    assert.match(line(r.out, 'sessions'), /^✓/, r.out);
  } finally { await stopServer(dir); }
});

test('quarantine never overwrites', async () => {
  const dir = makeDir({ 'sessions/bad.json': '{' });
  fs.mkdirSync(path.join(dir, 'sessions', 'broken'));
  fs.writeFileSync(path.join(dir, 'sessions', 'broken', 'bad.json'), 'old');
  try {
    await doctor(['--fix'], { dir });
    assert.equal(fs.readFileSync(path.join(dir, 'sessions', 'broken', 'bad.json'), 'utf8'), 'old');
    assert.ok(fs.readdirSync(path.join(dir, 'sessions', 'broken')).some(f => /^bad-\d+\.json$/.test(f)));
  } finally { await stopServer(dir); }
});

test('--fix never touches config.json or the token', async () => {
  const dir = makeDir({ 'config.json': '{open:', token: TOKEN });
  const fake = await fakeServer(cockpit(VERSION));
  const snap = f => { const p = path.join(dir, f); return fs.readFileSync(p, 'utf8') + '|' + fs.statSync(p).mtimeMs; };
  const before = [snap('config.json'), snap('token')];
  try {
    const r = await doctor(['--fix'], { dir });
    assert.equal(r.code, 1, r.out);
    assert.deepEqual([snap('config.json'), snap('token')], before);
  } finally { await fake.close(); }
});

test('hooks: a subfolder of the session folder counts as this folder', async () => {
  const sub = path.join(PROJ, 'src', 'deep');
  fs.mkdirSync(sub, { recursive: true });
  const now = Date.now();
  const dir = makeDir({ 'sessions/s2.json': JSON.stringify({ id: 's2', events: [{ kind: 'session_start', cwd: PROJ, t: now }] }) });
  assert.match(line((await doctor([], { dir, cwd: sub })).out, 'hooks'), /^✓/);
  // A sibling whose name only starts with the session folder's name is not inside it.
  const sibling = PROJ + '-other';
  fs.mkdirSync(sibling, { recursive: true });
  try { assert.match(line((await doctor([], { dir, cwd: sibling })).out, 'hooks'), /^⚠/); }
  finally { fs.rmSync(sibling, { recursive: true, force: true }); }
});

// --- final review fixes ---
test('a failed repair is reported as fixError, never as fixed', async () => {
  const blocker = path.join(ROOT, 'a-file');
  fs.writeFileSync(blocker, 'x');
  const r = await doctor(['--fix', '--json'], { dir: path.join(blocker, 'cockpit') }); // mkdir under a file fails
  const folder = JSON.parse(r.stdout).checks.find(c => c.id === 'folder');
  assert.equal(folder.fixed, undefined, r.stdout);
  assert.match(folder.fixError, /\S/, r.stdout);
  const text = await doctor(['--fix'], { dir: path.join(blocker, 'cockpit') });
  assert.match(text.out, /fix failed: /);
  assert.doesNotMatch(text.out, /fixed: fix failed/);
});

test('a session file deleted mid-check is gone, not broken', async () => {
  const dir = makeDir({ 'sessions/old.json': JSON.stringify({ id: 'old', events: [] }), 'sessions/keep.json': JSON.stringify({ id: 'keep', events: [] }) });
  // Simulate the server pruning old.json between readdir and stat/read.
  const preload = path.join(ROOT, 'vanish.js');
  fs.writeFileSync(preload, `const fs = require('fs'); const gone = p => String(p).endsWith('old.json');
const enoent = () => Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
for (const k of ['statSync', 'readFileSync']) { const o = fs[k]; fs[k] = function (p, ...a) { if (gone(p)) throw enoent(); return o.call(this, p, ...a); }; }`);
  const r = await new Promise(resolve => execFile(process.execPath, ['-r', preload, CLI, 'doctor'], {
    env: { ...baseEnv(), COCKPIT_DIR: dir, COCKPIT_PORT: PORT }, cwd: PROJ, encoding: 'utf8', timeout: 20000 },
  (err, stdout, stderr) => resolve({ out: stdout + stderr })));
  assert.match(line(r.out, 'sessions'), /^✓ sessions +1 saved/, r.out);
  assert.doesNotMatch(line(r.out, 'hooks'), /^✗/, r.out);
});

test('a session file written in the last few seconds is left alone', async () => {
  const dir = makeDir();
  const live = path.join(dir, 'sessions', 'live.json');
  fs.writeFileSync(live, '{"id":"live","ev'); // mid-write: truncated, but fresh
  try {
    const r = await doctor(['--fix'], { dir });
    assert.ok(fs.existsSync(live), 'a live session file was moved');
    assert.ok(!fs.existsSync(path.join(dir, 'sessions', 'broken')), r.out);
    assert.match(line(r.out, 'sessions'), /^✓/, r.out);
  } finally { await stopServer(dir); }
});

// --- v1.11.1 ---
test('config.json containing null is reported, not a crash', async () => {
  const r = await doctor([], { dir: makeDir({ 'config.json': 'null' }) });
  assert.doesNotMatch(r.out, /TypeError|at Object\./, r.out);
  assert.match(line(r.out, 'config'), /^✗.*not a JSON object/, r.out);
});

test('a non-numeric port fails with a clear fix and --fix starts nothing', async () => {
  const r = await doctor(['--fix'], { dir: makeDir(), env: { COCKPIT_PORT: 'abc' } });
  assert.equal(r.code, 1, r.out);
  assert.match(line(r.out, 'server'), /^✗.*"abc" is not a valid port/, r.out);
  assert.match(r.out, /fix: set COCKPIT_PORT/);
  assert.doesNotMatch(r.out, /NaN|fix failed/, r.out);
});

/* ---------- phone alerts (v1.14.0) ---------- */
const pushFile = (devices, extra = {}) => JSON.stringify({ sendKeyHash: 'h'.repeat(64), devices, sent: [], ...extra });
function device(name, more) {
  const ecdh = require('crypto').createECDH('prime256v1');
  return { endpoint: 'https://fcm.googleapis.com/fcm/send/SECRET-' + name, p256dh: ecdh.generateKeys().toString('base64url'),
    auth: require('crypto').randomBytes(16).toString('base64url'), ...more };
}
const senderKey = () => { const e = require('crypto').createECDH('prime256v1'); e.generateKeys(); return e.getPrivateKey().toString('base64url').padStart(43, 'A'); };

test('alerts: off with no push.json, and says the remote address is not set', async () => {
  const dir = makeDir();
  const r = await doctor([], { dir });
  assert.match(line(r.out, 'alerts'), /^✓.*off.*remote address \(remoteHost\) not set/, r.out);
  assert.ok(!fs.existsSync(path.join(dir, 'push.json')), r.out);
});

test('alerts: on, with the number of devices and the remote address', async () => {
  const dir = makeDir({ 'config.json': '{"remoteHost":"box.tail1234.ts.net"}', 'push.json': pushFile([device('a'), device('b')]) });
  const r = await doctor([], { dir });
  assert.match(line(r.out, 'alerts'), /^✓.*on for 2 devices.*remote address \(remoteHost\) set/, r.out);
});

test('alerts: a device whose key no longer fits warns', async () => {
  const r = await doctor([], { dir: makeDir({ 'push.json': pushFile([device('a', { wrongKey: true }), device('b')]) }) });
  assert.match(line(r.out, 'alerts'), /^⚠.*1 has a key that no longer fits/, r.out);
  assert.match(r.out, /Turn on again/, r.out);
});

test('alerts: turned off in config.json, which is a known key', async () => {
  const r = await doctor([], { dir: makeDir({ 'config.json': '{"push":false}', 'push.json': pushFile([device('a')]) }) });
  assert.match(line(r.out, 'config'), /^✓/, r.out);
  assert.match(line(r.out, 'alerts'), /^✓.*turned off in config\.json/, r.out);
});

test('alerts: a damaged push.json warns and is left as it is', async () => {
  for (const body of ['SECRET-{', 'null', '{"devices":[]}', pushFile([], { key: 'SECRET-bad' })]) {
    const dir = makeDir({ 'push.json': body });
    const r = await doctor([], { dir });
    assert.match(line(r.out, 'alerts'), /^⚠.*damaged/, r.out);
    assert.ok(!r.out.includes('SECRET'), r.out);
    assert.equal(fs.readFileSync(path.join(dir, 'push.json'), 'utf8'), body);
  }
});

test('alerts: no key, address or device secret is ever printed', async () => {
  const d = device('a', { wrongKey: true }), key = senderKey();
  const dir = makeDir({ 'push.json': pushFile([d], { key }) });
  for (const args of [[], ['--json']]) {
    const r = await doctor(args, { dir });
    assert.match(r.out, /no longer fits/, r.out);
    for (const secret of [key, d.endpoint, 'SECRET-a', 'fcm.googleapis', d.p256dh, d.auth, 'h'.repeat(64)]) assert.ok(!r.out.includes(secret), r.out);
  }
});
