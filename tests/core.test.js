'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../mission-cockpit/web/core.js');

function run(events) {
  const st = Core.createState();
  let t = 1000;
  for (const ev of events) Core.apply(st, Object.assign({ t: (t += 1000) }, ev));
  return st;
}
const task = (id, subject) => ({ kind: 'task_create', id, subject });

test('tasks, dependencies and status timeline', () => {
  const st = run([
    { kind: 'prompt', text: 'Build export' },
    task('1', 'Read code'), task('2', 'Endpoint'), task('3', 'Tests'),
    { kind: 'task_update', id: '2', addBlockedBy: ['1'] },
    { kind: 'task_update', id: '3', addBlockedBy: ['2'] },
    { kind: 'task_update', id: '1', status: 'in_progress' },
    { kind: 'task_update', id: '1', status: 'completed' }
  ]);
  assert.equal(st.mission, 1);
  assert.equal(st.missions[0].label, 'Build export');
  const t1 = st.tasks['1:1'], t2 = st.tasks['1:2'], t3 = st.tasks['1:3'];
  assert.deepEqual(t2.blockedBy, ['1:1']);
  assert.deepEqual(t1.blocks, ['1:2']);
  assert.ok(t1.started && t1.done && t1.done >= t1.started);
  assert.equal(Core.isBlocked(st, t2), false, 'blocker is done');
  assert.equal(Core.isBlocked(st, t3), true, 'task 2 not done yet');
  assert.deepEqual(
    (({ total, done, running, blocked, queued }) => ({ total, done, running, blocked, queued }))(Core.summary(st)),
    { total: 3, done: 1, running: 0, blocked: 1, queued: 1 });
});

test('a new feature starts a new mission once every task is complete', () => {
  const st = run([
    task('1', 'A'), { kind: 'task_update', id: '1', status: 'completed' },
    { kind: 'prompt', text: 'Next feature' },
    task('2', 'B')
  ]);
  assert.equal(st.mission, 2);
  assert.equal(st.missions[1].label, 'Next feature');
  assert.equal(st.tasks['2:2'].mission, 2);
});

test('no new mission while work is still open', () => {
  const st = run([task('1', 'A'), task('2', 'B'), { kind: 'task_update', id: '1', status: 'completed' }, task('3', 'C')]);
  assert.equal(st.mission, 1);
});

test('agents link to tasks by "task #N" and by their own updates', () => {
  const st = run([
    task('1', 'A'), task('2', 'B'),
    { kind: 'agent_launch', type: 'Explore', desc: 'Look around (task #1)' },
    { kind: 'agent_launch', type: 'general-purpose', desc: 'Backend work' },
    { kind: 'agent_start', agent_id: 'x1', agent_type: 'Explore' },
    { kind: 'agent_start', agent_id: 'x2', agent_type: 'general-purpose' },
    { kind: 'task_update', id: '2', status: 'in_progress', agent: 'x2' },
    { kind: 'tool', name: 'Edit', summary: 'a.ts', file: 'a.ts', agent: 'x2' },
    { kind: 'agent_stop', agent_id: 'x1' }
  ]);
  const [a1, a2] = st.agentOrder.map(k => st.agents[k]);
  assert.equal(a1.realId, 'x1');
  assert.deepEqual(a1.tasks, ['1:1']);
  assert.equal(a1.status, 'done');
  assert.equal(st.tasks['1:2'].agentKey, a2.key);
  assert.equal(a2.tools, 1);
  assert.equal(Core.summary(st).files, 1);
});

test('TodoWrite lists work without the Task tools', () => {
  const st = run([
    { kind: 'todo_write', todos: [{ content: 'Lint', status: 'in_progress' }, { content: 'Ship', status: 'pending' }] },
    { kind: 'todo_write', todos: [{ content: 'Lint', status: 'completed' }, { content: 'Ship', status: 'in_progress' }] }
  ]);
  const s = Core.summary(st);
  assert.equal(s.total, 2);
  assert.equal(s.done, 1);
  assert.equal(s.running, 1);
});

test('updates for unknown tasks create a stub instead of failing', () => {
  const st = run([{ kind: 'task_update', id: '9', status: 'in_progress', addBlockedBy: ['8'] }]);
  assert.ok(st.tasks['1:9']);
  assert.ok(st.tasks['1:8']);
});

test('log is capped', () => {
  const st = Core.createState();
  for (let i = 0; i < 2000; i++) Core.apply(st, { kind: 'tool', name: 'Read', summary: String(i), t: i });
  assert.ok(st.log.length <= 600);
  assert.equal(st.tools, 2000);
});

test('the demo script replays cleanly and finishes every task', () => {
  const st = Core.createState();
  for (const [, ev] of Core.demoScript()) Core.apply(st, Object.assign({ t: Date.now() }, ev));
  const s = Core.summary(st);
  assert.equal(s.total, 7);
  assert.equal(s.done, 7);
  assert.equal(s.agentsActive, 0);
  assert.equal(st.meta.status, 'idle');
});
