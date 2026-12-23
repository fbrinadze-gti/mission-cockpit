'use strict';
// scripts/cli.js summary: prints a saved mission as Markdown, read straight from disk (no server).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const freePort = require('./fixtures/port.js');
const { spawnSync } = require('child_process');
const CLI = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'cli.js');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-cli-'));
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-proj-'));
const EMPTY = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-empty-'));
const env = { ...process.env, COCKPIT_DIR: DIR, COCKPIT_PORT: String(freePort()), COCKPIT_NO_BROWSER: '1' };
// One hook, in order: stop the server wait and status started on this test's port, then remove its folders
// (Windows refuses to empty a folder a live server is still writing to).
test.after(() => { cli(['stop']); for (const d of [DIR, PROJ, EMPTY]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const task = (id, subject) => ({ kind: 'task_create', id, subject });
const status = (id, s) => ({ kind: 'task_update', id, status: s });

function cli(args, opts = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...env, ...opts.env }, cwd: opts.cwd, encoding: 'utf8', timeout: 15000 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
function saveSession(id, events, mtimeMs) {
  const dir = path.join(DIR, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, id + '.json');
  let t = 1000;
  fs.writeFileSync(f, JSON.stringify({ id, events: events.map(ev => Object.assign({ sid: id, t: (t += 1000) }, ev)) }));
  if (mtimeMs) fs.utimesSync(f, mtimeMs / 1000, mtimeMs / 1000);
}
const prompt = text => ({ kind: 'prompt', text });
const start = cwd => ({ kind: 'session_start', cwd });

test('cli url carries the page key from the token file, never the token (#50)', () => {
  const token = 'c'.repeat(64);
  assert.doesNotMatch(cli(['url', 'abc']).out, /#k=/, 'no token file, no key');
  fs.writeFileSync(path.join(DIR, 'token'), token);
  try {
    const out = cli(['url', 'abc']).out.trim();
    assert.equal(out, 'http://127.0.0.1:' + env.COCKPIT_PORT + '/s/abc#k=' + require('../mission-cockpit/scripts/config').proof(token, 'page'));
    assert.ok(!out.includes(token));
  } finally { fs.rmSync(path.join(DIR, 'token')); }
});

test('cli summary prints the mission for a session id', () => {
  saveSession('one', [start('/elsewhere'), prompt('Ship CSV export'), task('1', 'Build it')]);
  const r = cli(['summary', 'one']);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.startsWith('## Mission 1: Ship CSV export\n'), r.out);
  assert.match(r.out, /Tracked with/);
  const off = cli(['summary', 'one'], { env: { COCKPIT_SUMMARY_FOOTER: '0' } });
  assert.equal(off.out, r.out.replace(/\n<sub>Tracked with.*\n$/, '')); // same report, footer dropped
});

test('cli summary --mission picks that mission', () => {
  saveSession('two', [prompt('First'), task('1', 'A'), status('1', 'completed'), prompt('Second'), task('2', 'B')]);
  const r = cli(['summary', 'two', '--mission', '2']);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.startsWith('## Mission 2: Second\n'), r.out);
});

test('cli summary defaults to the newest session in this folder', () => {
  const cwd = process.platform === 'win32' ? PROJ.toUpperCase() : PROJ;
  saveSession('here', [start(cwd), prompt('Work in this folder'), task('1', 'X')], Date.now() - 60000);
  saveSession('newer', [start(os.tmpdir()), prompt('Work somewhere else'), task('1', 'Y')], Date.now());
  const r = cli(['summary'], { cwd: PROJ });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Work in this folder/);
});

test('cli summary explains what is missing', () => {
  saveSession('empty', [prompt('just a question')]);
  const cases = [
    [cli(['summary', 'nope']), /No session nope/],
    [cli(['summary', 'empty']), /No mission in this session/],
    [cli(['summary', 'one', '--mission', '9']), /No mission 9 in this session/],
    [cli(['summary', 'one', '--mission']), /--mission needs a mission number/],
    [cli(['summary', 'one', '--mission', 'two']), /--mission needs a mission number/],
    [cli(['summary'], { env: { COCKPIT_DIR: EMPTY } }), /No saved sessions/]
  ];
  for (const [r, re] of cases) {
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, re);
    assert.doesNotMatch(r.out, /    at /);
  }
});


test('cli summary --json prints the state view for a saved session', () => {
  saveSession('j1', [prompt('Ship it'), task('1', 'A'), status('1', 'completed')]);
  const r = cli(['summary', 'j1', '--json']);
  assert.equal(r.code, 0, r.out);
  const v = JSON.parse(r.out);
  assert.equal(v.api, 1);
  assert.equal(v.id, 'j1');
  assert.equal(v.mission, 1);
  assert.equal(v.missions[0].state, 'done');
  assert.equal(v.tasks[0].status, 'completed');
});

test('cli summary --json --mission 9 exits 1 with one line', () => {
  const r = cli(['summary', 'j1', '--json', '--mission', '9']);
  assert.equal(r.code, 1);
  assert.match(r.out, /^No mission 9 in this session/);
  assert.equal(r.out.trim().split('\n').length, 1);
});

test('cli wait --until done exits 0 at once on a finished mission', () => {
  const t0 = Date.now();
  const r = cli(['wait', 'j1', '--until', 'done']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Mission 1 is done \(1\/1 tasks\)\./);
  assert.ok(Date.now() - t0 < 10000);
});

test('cli wait --until done --timeout 2s exits 124 on an open mission', () => {
  saveSession('j2', [prompt('Open'), task('1', 'A')]);
  const r = cli(['wait', 'j2', '--until', 'done', '--timeout', '2s'], { env: { COCKPIT_WAIT_MS: '300' } });
  assert.equal(r.code, 124, r.out);
  assert.match(r.out, /Timed out/);
});

test('cli wait keeps waiting for a mission that does not exist yet', () => {
  const r = cli(['wait', 'j1', '--mission', '5', '--until', 'done', '--timeout', '1s'], { env: { COCKPIT_WAIT_MS: '300' } });
  assert.equal(r.code, 124, r.out);
});

test('cli wait rejects bad arguments with exit 2 and an unknown session with exit 1', () => {
  assert.equal(cli(['wait', 'j1', '--until', 'sideways']).code, 2);
  assert.equal(cli(['wait', 'j1']).code, 2);
  assert.equal(cli(['wait', 'j1', '--until', 'done', '--timeout', 'soon']).code, 2);
  assert.equal(cli(['wait', 'nope', '--until', 'done']).code, 1);
});

test('cli status --json parses and has api 1', () => {
  const r = cli(['status', '--json']);
  assert.equal(r.code, 0, r.out);
  const v = JSON.parse(r.out);
  assert.equal(v.api, 1);
  assert.ok(v.version && v.url.includes('#k='));
  assert.ok(Array.isArray(v.sessions));
});
