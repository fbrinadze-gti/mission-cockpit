'use strict';
// scripts/cli.js doctor: checks the setup, prints a fix for each problem, and with --fix repairs the safe ones.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const CLI = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'cli.js');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-doctor-'));
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-doctor-proj-'));
const PORT = String(45000 + Math.floor(Math.random() * 900));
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
  for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), body);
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
  assert.deepEqual(j.checks.map(c => c.id), ['node', 'folder', 'config', 'env', 'server', 'token', 'sessions', 'hooks']);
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
