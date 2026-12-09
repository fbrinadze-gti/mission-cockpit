'use strict';
// 1.3.0: the page opens only while there is active work.
const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../mission-cockpit/web/core.js');

// Events at t = 1000, 2000, ...; returns the state and the time of the last event.
function run(events) {
  const st = Core.createState(); let t = 0;
  for (const ev of events) Core.apply(st, Object.assign({ t: (t += 1000) }, ev));
  return { st, last: t };
}
const start = { kind: 'session_start', cwd: '/p' };
const prompt = { kind: 'prompt', text: 'go' };
const task = id => ({ kind: 'task_create', id, subject: 'T' + id });
const agent = [{ kind: 'agent_launch', type: 'Explore', desc: 'look around' }, { kind: 'agent_start', agent_id: 'a1', agent_type: 'Explore' }];

test('ACTIVE_MS is 10 minutes', () => assert.equal(Core.ACTIVE_MS, 600000));

test('fresh session with only a prompt is idle', () => {
  const { st, last } = run([start, prompt]);
  assert.equal(Core.isActive(st, last + 1000), false);
});

test('pending task is active', () => {
  const { st, last } = run([start, prompt, task('1')]);
  assert.equal(Core.isActive(st, last + 1000), true);
});

test('in-progress task is active', () => {
  const { st, last } = run([start, task('1'), { kind: 'task_update', id: '1', status: 'in_progress' }]);
  assert.equal(Core.isActive(st, last + 1000), true);
});

test('all tasks completed is idle', () => {
  const { st, last } = run([start, task('1'), { kind: 'task_update', id: '1', status: 'completed' }]);
  assert.equal(Core.isActive(st, last + 1000), false);
});

test('deleted task does not count', () => {
  const { st, last } = run([start, task('1'), { kind: 'task_update', id: '1', status: 'deleted' }]);
  assert.equal(Core.isActive(st, last + 1000), false);
});

test('running agent alone is active', () => {
  const { st, last } = run([start, prompt].concat(agent));
  assert.equal(Core.isActive(st, last + 1000), true);
});

test('stale running agent is idle', () => {
  const { st, last } = run([start, prompt].concat(agent));
  assert.equal(Core.isActive(st, last + Core.ACTIVE_MS + 1), false);
});

test('pending task with no event for 10 minutes is idle', () => {
  const { st, last } = run([start, task('1')]);
  assert.equal(Core.isActive(st, last + Core.ACTIVE_MS), true);
  assert.equal(Core.isActive(st, last + Core.ACTIVE_MS + 1), false);
});

test('ended session is idle', () => {
  const { st, last } = run([start, task('1'), { kind: 'session_end', reason: 'exit' }]);
  assert.equal(Core.isActive(st, last + 1000), false);
});

// Final-review fixes.
test('a new session_start clears an ended status', () => {
  const { st, last } = run([start, { kind: 'session_end', reason: 'exit' }, { kind: 'session_start', cwd: '/p', source: 'resume' }, task('1')]);
  assert.equal(st.meta.status, 'active');
  assert.equal(Core.isActive(st, last + 1000), true);
});

test('a TodoWrite with every item completed starts a mission but is not active work', () => {
  const { st, last } = run([start, { kind: 'todo_write', todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'completed' }] }]);
  assert.equal(st.mission, 1);
  assert.equal(Core.isActive(st, last + 1000), false);
});

test('config knows the plugin version and compares versions numerically', () => {
  const cfg = require('../mission-cockpit/scripts/config');
  assert.equal(cfg.version, require('../mission-cockpit/.claude-plugin/plugin.json').version);
  assert.equal(cfg.isOlder('1.0.2', '1.3.0'), true);
  assert.equal(cfg.isOlder('1.3.0', '1.3.0'), false);
  assert.equal(cfg.isOlder('1.10.0', '1.9.0'), false);
  assert.equal(cfg.isOlder('2.0.0', '1.3.0'), false);
  assert.equal(cfg.isOlder(undefined, '1.3.0'), true);
});
