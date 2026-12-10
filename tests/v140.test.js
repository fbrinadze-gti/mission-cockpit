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
