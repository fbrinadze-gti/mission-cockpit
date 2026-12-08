'use strict';
// 1.2.0: critical path + ETA, tokens and cost per agent, files per task.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Core = require('../mission-cockpit/web/core.js');
const { normalize, readUsage } = require('../mission-cockpit/scripts/hook.js');

function run(events) {
  const st = Core.createState(); let t = 0;
  for (const ev of events) Core.apply(st, Object.assign({ t: (t += 1000) }, ev));
  return st;
}
const task = (id, subject) => ({ kind: 'task_create', id, subject });
const key = (st, id) => Object.keys(st.tasks).find(k => st.tasks[k].id === id);

test('forecast: a chain is all critical and the ETA is the end of its last task', () => {
  const st = run([{ kind: 'prompt', text: 'go' }, task('1', 'A'), task('2', 'B'), task('3', 'C'),
    { kind: 'task_update', id: '2', addBlockedBy: ['1'] }, { kind: 'task_update', id: '3', addBlockedBy: ['2'] }]);
  const fc = Core.forecast(st, null, 10000);
  assert.deepEqual(Object.keys(fc.critical).map(k => st.tasks[k].id).sort(), ['1', '2', '3']);
  assert.equal(fc.eta, fc.sch[key(st, '3')].e);
  assert.ok(fc.eta > 10000);
});

test('forecast: on a diamond only the longer branch is critical', () => {
  // 1 -> {2 (done fast), 3 (still running, long)} -> 4
  const st = run([{ kind: 'prompt', text: 'go' }, task('1', 'A'), task('2', 'B'), task('3', 'C'), task('4', 'D'),
    { kind: 'task_update', id: '2', addBlockedBy: ['1'] }, { kind: 'task_update', id: '3', addBlockedBy: ['1'] },
    { kind: 'task_update', id: '4', addBlockedBy: ['2', '3'] },
    { kind: 'task_update', id: '1', status: 'in_progress' }, { kind: 'task_update', id: '1', status: 'completed' },
    { kind: 'task_update', id: '2', status: 'in_progress' }, { kind: 'task_update', id: '2', status: 'completed' },
    { kind: 'task_update', id: '3', status: 'in_progress' }]);
  const fc = Core.forecast(st, null, 60000);
  const crit = Object.keys(fc.critical).map(k => st.tasks[k].id).sort();
  assert.deepEqual(crit, ['3', '4'], 'finished tasks and the short branch are off the path');
  assert.equal(fc.eta, fc.sch[key(st, '4')].e);
});

test('forecast: all done gives no ETA and no critical path', () => {
  const st = run([task('1', 'A'), { kind: 'task_update', id: '1', status: 'in_progress' }, { kind: 'task_update', id: '1', status: 'completed' }]);
  const fc = Core.forecast(st, null, 9000);
  assert.equal(fc.eta, null);
  assert.deepEqual(fc.critical, {});
});

test('usage per agent: id match, description fallback, main gets the rest', () => {
  const st = run([
    { kind: 'agent_launch', type: 'Explore', desc: 'Look around' },
    { kind: 'agent_launch', type: 'general-purpose', desc: 'Backend work' },
    { kind: 'agent_start', agent_id: 'x1', agent_type: 'Explore' },
    { kind: 'usage', input: 100, output: 100, cacheRead: 700, cacheWrite: 100, cost: 1,
      agents: [{ id: 'x1', desc: 'Look around', tokens: 300, cost: 0.25 }, { id: 'zz', desc: 'Backend work', tokens: 200, cost: 0.25 }] }]);
  const [a1, a2] = st.agentOrder.map(k => st.agents[k]);
  assert.deepEqual(a1.usage, { tokens: 300, cost: 0.25 });
  assert.deepEqual(a2.usage, { tokens: 200, cost: 0.25 }, 'matched by description');
  assert.deepEqual(st.mainUsage, { tokens: 500, cost: 0.5 });
  // An unpriced agent makes the main remainder unknown, not wrong.
  Core.apply(st, { t: 99000, kind: 'usage', input: 1000, output: 0, cacheRead: 0, cacheWrite: 0, cost: null, agents: [{ id: 'x1', tokens: 10, cost: null }] });
  assert.deepEqual(st.mainUsage, { tokens: 990, cost: null });
});

test('readUsage splits sub-agent totals by transcript and reads the description', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-agents-'));
  try {
    const line = (id, u) => JSON.stringify({ type: 'assistant', message: { id, model: 'claude-haiku-5-5', usage: u } });
    const main = path.join(dir, 'sess.jsonl'), sub = path.join(dir, 'sess', 'subagents');
    fs.writeFileSync(main, line('m1', { input_tokens: 10, output_tokens: 10 }));
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'agent-abc.jsonl'), [line('m2', { input_tokens: 1000000, output_tokens: 0 }), line('m3', { input_tokens: 0, output_tokens: 5 })].join('\n'));
    fs.writeFileSync(path.join(sub, 'agent-abc.meta.json'), JSON.stringify({ description: 'Backend (task #3)', agentType: 'general-purpose' }));
    fs.writeFileSync(path.join(sub, 'agent-def.jsonl'), line('m4', { input_tokens: 7, output_tokens: 0 }));
    const tot = readUsage(main);
    const byId = Object.fromEntries(tot.agents.map(a => [a.id, a]));
    assert.equal(byId.abc.desc, 'Backend (task #3)');
    assert.equal(byId.abc.tokens, 1000005);
    assert.equal(byId.def.desc, '', 'no meta file');
    assert.equal(byId.def.tokens, 7);
    assert.equal(tot.agents.length, 2, 'main is not an agent');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('reads send a path, edits send a file', () => {
  const base = { session_id: 's', cwd: '/repo' };
  const r = normalize({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: '/repo/src/a.ts' } }, 'activity');
  assert.deepEqual([r.file, r.path], [null, 'src/a.ts']);
  const e = normalize({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: '/repo/src/a.ts' } }, 'activity');
  assert.deepEqual([e.file, e.path], ['src/a.ts', undefined]);
});

test('files are credited to the tasks their owner has in progress', () => {
  const st = run([
    task('1', 'A'), task('2', 'B'), task('3', 'C'),
    { kind: 'tool', name: 'Read', path: 'early.ts' }, // nothing in progress: not credited
    { kind: 'agent_launch', type: 'general-purpose', desc: 'Backend (task #3)' },
    { kind: 'agent_start', agent_id: 'x1', agent_type: 'general-purpose' },
    { kind: 'task_update', id: '3', status: 'in_progress', agent: 'x1' },
    { kind: 'task_update', id: '1', status: 'in_progress' },
    { kind: 'task_update', id: '2', status: 'in_progress' },
    { kind: 'tool', name: 'Read', path: 'm.ts' },
    { kind: 'tool', name: 'Edit', file: 'm.ts' },
    { kind: 'tool', name: 'Edit', file: 'x.ts', ok: false }, // failed edit: not credited
    { kind: 'tool', name: 'Write', file: 'api.ts', agent: 'x1' }]);
  const T = id => st.tasks[key(st, id)].touched || {};
  assert.deepEqual(Object.keys(T('1')), ['m.ts'], 'main runs #1 and #2: both get it');
  assert.deepEqual(Object.keys(T('2')), ['m.ts']);
  assert.deepEqual([T('1')['m.ts'].reads, T('1')['m.ts'].edits], [1, 1]);
  assert.deepEqual(Object.keys(T('3')), ['api.ts'], 'the agent task gets only the agent\'s files');
});
