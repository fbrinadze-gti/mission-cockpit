'use strict';
// The VS Code extension's logic (#20): settings, session matching, the status bar text and the connection.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { setTimeout: sleep } = require('timers/promises');
const L = require('../vscode/lib.js');

test('settings: COCKPIT_DIR and COCKPIT_PORT win, then config.json, then defaults', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vsx-home-'));
  try {
    assert.deepEqual(L.settings({}, home), { dir: path.join(home, '.claude', 'cockpit'), port: 47777 });
    fs.mkdirSync(path.join(home, '.claude', 'cockpit'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'cockpit', 'config.json'), '{"port": 48000}');
    assert.equal(L.settings({}, home).port, 48000);
    assert.deepEqual(L.settings({ COCKPIT_DIR: '/x', COCKPIT_PORT: '49000' }, home), { dir: '/x', port: 49000 });
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('pageKey is HMAC(token, "page"), the same key the server derives', () => {
  const cfg = require('../mission-cockpit/scripts/config');
  const t = 'a'.repeat(64);
  assert.equal(L.pageKey(t), cfg.proof(t, 'page'));
});

test('inFolders: the folder, a subfolder or worktree; Windows ignores case', () => {
  assert.ok(L.inFolders('/w/proj', ['/w/proj'], 'linux'));
  assert.ok(L.inFolders('/w/proj/.claude/worktrees/x', ['/w/other', '/w/proj'], 'linux'));
  assert.ok(!L.inFolders('/w/project2', ['/w/proj'], 'linux'));
  assert.ok(!L.inFolders('/W/Proj', ['/w/proj'], 'linux'));
  assert.ok(L.inFolders('c:\\Users\\me\\Proj\\sub', ['C:\\users\\me\\proj'], 'win32'));
  assert.ok(!L.inFolders(null, ['/w'], 'linux') && !L.inFolders('/w', [], 'linux'));
  assert.ok(L.inFolders('/w/proj/..foo', ['/w/proj'], 'linux'), 'a child named ..foo');
  assert.ok(!L.inFolders('/w', ['/w/proj'], 'linux'), 'the parent');
});

test('inFolders: a symlinked workspace matches the real path the session reports', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vsx-link-'));
  const realDir = path.join(base, 'real'), link = path.join(base, 'link');
  fs.mkdirSync(realDir);
  try { fs.symlinkSync(realDir, link, 'junction'); } catch (e) { fs.rmSync(base, { recursive: true, force: true }); return t.skip('no symlinks here: ' + e.code); }
  try { assert.ok(L.inFolders(fs.realpathSync(realDir), [link])); }
  finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('pick: the newest session in the workspace, a live one before an ended one', () => {
  const ss = [
    { id: 'a', cwd: '/w/p', last: 3, status: 'ended' },
    { id: 'b', cwd: '/w/p/sub', last: 2, status: 'active' },
    { id: 'c', cwd: '/elsewhere', last: 9, status: 'active' },
    { id: 'd', cwd: '/w/p', last: 1, status: 'idle' }
  ];
  assert.equal(L.pick(ss, ['/w/p'], 'linux').id, 'b');
  assert.equal(L.pick(ss.filter(s => s.id !== 'b' && s.id !== 'd'), ['/w/p'], 'linux').id, 'a');
  assert.equal(L.pick(ss, ['/none'], 'linux'), null);
  assert.equal(L.pick([], ['/w/p'], 'linux'), null);
});

test('statusText: agents, else tasks, else idle; ETA in minutes, rounded up', () => {
  const now = 1e12;
  assert.equal(L.statusText({ agentsActive: 3, running: 1, eta: now + 3.2 * 60e3 }, now), '🛰 3 running · ETA 4m');
  assert.equal(L.statusText({ agentsActive: 0, running: 2, eta: now + 65 * 60e3 }, now), '🛰 2 tasks running · ETA 1h 5m');
  assert.equal(L.statusText({ agentsActive: 0, running: 1, eta: null }, now), '🛰 1 task running');
  assert.equal(L.statusText({ agentsActive: 1, running: 0, eta: now - 1000 }, now), '🛰 1 running');
  assert.equal(L.statusText({ agentsActive: 0, running: 0, eta: null }, now), '🛰 idle');
});

test('connect: nothing on the port rejects', async () => {
  const s = http.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r));
  const port = s.address().port; await new Promise(r => s.close(r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsx-'));
  fs.writeFileSync(path.join(dir, 'token'), 'b'.repeat(64));
  try { await assert.rejects(L.connect({ port, dir, folders: ['/w'] }, () => {})); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('connect: a program that cannot prove the token gets no key', async () => {
  const seen = [];
  const s = http.createServer((q, r) => { seen.push(q.url); r.end(JSON.stringify({ app: 'mission-cockpit', proof: 'nope' })); });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsx-'));
  fs.writeFileSync(path.join(dir, 'token'), 'c'.repeat(64));
  try {
    await assert.rejects(L.connect({ port: s.address().port, dir, folders: ['/w'] }, () => {}));
    assert.ok(seen.every(u => u.startsWith('/api/health?nonce=')), 'only the health check was sent');
  } finally { s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('connect: the live server sends the list, then reveal for a session in the workspace', async () => {
  const port = 47000 + Math.floor(Math.random() * 900) + 1000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsx-'));
  const ws = path.join(dir, 'proj');
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'server.js')],
    { env: { ...process.env, COCKPIT_PORT: String(port), COCKPIT_DIR: dir, COCKPIT_NO_BROWSER: '1' }, stdio: 'ignore' });
  let conn;
  try {
    for (let i = 0; i < 40 && !fs.existsSync(path.join(dir, 'token')); i++) await sleep(100);
    const got = [];
    for (let i = 0; i < 20 && !conn; i++) {
      try { conn = await L.connect({ port, dir, folders: [ws] }, (type, data) => got.push([type, data])); } catch (_) { await sleep(100); }
    }
    assert.ok(conn, 'connected');
    const token = fs.readFileSync(path.join(dir, 'token'), 'utf8');
    const post = ev => new Promise((resolve, reject) => {
      const body = JSON.stringify({ sid: 'vs1', ...ev });
      const r = http.request({ host: '127.0.0.1', port, path: '/api/event', method: 'POST', headers: { 'x-cockpit': token, 'content-type': 'application/json' } },
        res => { res.resume(); res.on('end', resolve); });
      r.on('error', reject); r.end(body);
    });
    await post({ kind: 'session_start', cwd: path.join(ws, 'sub') });
    await post({ kind: 'prompt', text: 'Build it' });
    await post({ kind: 'task_create', id: '1', subject: 'One' });
    for (let i = 0; i < 40 && !got.some(([t]) => t === 'reveal'); i++) await sleep(50);
    assert.ok(got.some(([t, d]) => t === 'sessions' && Array.isArray(d)), 'the session list arrives');
    assert.deepEqual(got.filter(([t]) => t === 'reveal').map(([, d]) => d.id), ['vs1']);
    const closed = new Promise(r => { const t = setInterval(() => { if (got.some(([k]) => k === 'closed')) { clearInterval(t); r(); } }, 20); });
    server.kill();
    await closed;
  } finally {
    conn && conn.close(); server.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the extension has no dependencies and runs on the workspace side', () => {
  const pkg = require('../vscode/package.json');
  assert.equal(pkg.dependencies, undefined);
  assert.deepEqual(pkg.extensionKind, ['workspace']);
  assert.equal(require('../package.json').dependencies, undefined, 'the plugin stays zero-dependency');
});

test('the token never goes in a URL', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'vscode', 'lib.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '..', 'vscode', 'extension.js'), 'utf8');
  assert.ok(!/k=['"]?\s*\+\s*token\b/.test(src), 'links carry the page key only');
  assert.ok(!/x-cockpit/.test(src), 'the extension never sends the token as a header either');
});
