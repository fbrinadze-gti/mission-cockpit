'use strict';
// 1.4.0: a mission as Markdown for a pull request (#18).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Core = require('../mission-cockpit/web/core.js');

function run(events) {
  const st = Core.createState();
  let t = 1000;
  for (const ev of events) Core.apply(st, Object.assign({ t: (t += 1000) }, ev));
  return st;
}
function demoState() {
  const st = Core.createState();
  let t = Date.UTC(2026, 11, 10, 14, 0, 0);
  for (const [d, ev] of Core.demoScript()) Core.apply(st, Object.assign({ t: (t += d) }, ev));
  return st;
}
const task = (id, subject) => ({ kind: 'task_create', id, subject });
const status = (id, s) => ({ kind: 'task_update', id, status: s });
const rowOf = (md, id) => md.split('\n').find(l => l.startsWith('| ' + id + ' |'));
const FIX = path.join(__dirname, 'fixtures', 'demo-summary.md');

test('demo summary matches the fixture', () => {
  const md = Core.missionReport(demoState(), 1);
  if (process.env.UPDATE_FIXTURES) { fs.mkdirSync(path.dirname(FIX), { recursive: true }); fs.writeFileSync(FIX, md); }
  assert.equal(md, fs.readFileSync(FIX, 'utf8').replace(/\r\n/g, '\n'));
});

test('no mission gives null', () => {
  assert.equal(Core.missionReport(run([{ kind: 'prompt', text: 'just a question' }])), null);
  assert.equal(Core.missionReport(demoState(), 5), null);
});

test('pipes and newlines cannot break the table', () => {
  const md = Core.missionReport(run([task('1', 'a | b\nc')]));
  assert.ok(rowOf(md, 1).includes('| a \\| b c |'), md);
});

test('a running mission is timed to now', () => {
  const st = run([task('1', 'One'), task('2', 'Two'), task('3', 'Three'), status('1', 'in_progress'), status('1', 'completed'), status('2', 'in_progress')]);
  const md = Core.missionReport(st, 1, { now: st.tasks['1:2'].started + 65000 });
  assert.match(md, /\*\*Status\*\* in progress \(1\/3 tasks\)/);
  assert.ok(rowOf(md, 2).endsWith('| 1m 05s |'), rowOf(md, 2));
  assert.ok(rowOf(md, 3).endsWith('| — |'), rowOf(md, 3));
});

test('missing usage and unknown cost show a dash', () => {
  const st = run([task('1', 'One')]);
  assert.match(Core.missionReport(st), /\*\*Tokens\*\* — · \*\*Cost\*\* —/);
  Core.apply(st, { kind: 'usage', t: 99000, input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: null });
  const md = Core.missionReport(st);
  assert.match(md, /\*\*Tokens\*\* 15 · \*\*Cost\*\* — \(API list prices\)/);
  assert.doesNotMatch(md, /NaN|null|undefined/);
});

test('footer can be turned off', () => {
  const st = demoState();
  assert.match(Core.missionReport(st, 1), /Tracked with \[Mission Cockpit\]\(https:\/\/github\.com\/fbrinadze-gti\/mission-cockpit\)/);
  assert.doesNotMatch(Core.missionReport(st, 1, { footer: false }), /Tracked with/);
});

test('agents belong to their own mission', () => {
  const st = run([
    task('1', 'First'), status('1', 'in_progress'),
    { kind: 'agent_launch', type: 'Explore', desc: 'Alpha scan (task #1)' },
    status('1', 'completed'),
    task('2', 'Second'), status('2', 'in_progress'),
    { kind: 'agent_launch', type: 'Plan', desc: 'Beta plan (task #2)' }
  ]);
  assert.equal(st.mission, 2);
  const m1 = Core.missionReport(st, 1), m2 = Core.missionReport(st, 2);
  assert.match(m1, /Alpha scan/); assert.doesNotMatch(m1, /Beta plan/);
  assert.match(m2, /Beta plan/); assert.doesNotMatch(m2, /Alpha scan/);
});

test('an agent with no task counts toward the mission it was launched in', () => {
  const st = run([
    task('1', 'First'), status('1', 'in_progress'),
    { kind: 'agent_launch', type: 'Explore', desc: 'Untagged look-around' },
    status('1', 'completed'),
    task('2', 'Second')
  ]);
  assert.match(Core.missionReport(st, 1), /Untagged look-around/);
  assert.doesNotMatch(Core.missionReport(st, 2), /Untagged look-around/);
});

// cli.js summary: reads saved sessions straight from disk, no server needed.
const os = require('os');
const { spawnSync } = require('child_process');
const CLI = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'cli.js');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-v140-'));
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-proj-'));
const EMPTY = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-empty-'));
const env = { ...process.env, COCKPIT_DIR: DIR, COCKPIT_PORT: String(46000 + Math.floor(Math.random() * 900)), COCKPIT_NO_BROWSER: '1' };
test.after(() => { for (const d of [DIR, PROJ, EMPTY]) fs.rmSync(d, { recursive: true, force: true }); });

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

test('cli summary prints the mission for a session id', () => {
  saveSession('one', [start('/elsewhere'), prompt('Ship CSV export'), task('1', 'Build it')]);
  const r = cli(['summary', 'one']);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.startsWith('## Mission 1: Ship CSV export\n'), r.out);
  assert.match(r.out, /Tracked with/);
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
    [cli(['summary'], { env: { COCKPIT_DIR: EMPTY } }), /No saved sessions/]
  ];
  for (const [r, re] of cases) {
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, re);
    assert.doesNotMatch(r.out, /    at /);
  }
});

test('COCKPIT_SUMMARY_FOOTER=0 drops the footer', () => {
  const r = cli(['summary', 'one'], { env: { COCKPIT_SUMMARY_FOOTER: '0' } });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.startsWith('## Mission 1: Ship CSV export\n'), r.out);
  assert.doesNotMatch(r.out, /Tracked with/);
});
