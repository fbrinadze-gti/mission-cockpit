'use strict';
// scripts/cli.js summary: prints a saved mission as Markdown, read straight from disk (no server).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const CLI = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'cli.js');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-cli-'));
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-proj-'));
const EMPTY = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-empty-'));
const env = { ...process.env, COCKPIT_DIR: DIR, COCKPIT_PORT: String(46000 + Math.floor(Math.random() * 900)), COCKPIT_NO_BROWSER: '1' };
test.after(() => { for (const d of [DIR, PROJ, EMPTY]) fs.rmSync(d, { recursive: true, force: true }); });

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
  fs.writeFileSync(f, JSON.stringify({ id, events: events.map(ev => Object.assign({ t: (t += 1000) }, ev)) }));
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
