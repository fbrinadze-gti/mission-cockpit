'use strict';
// web/core.js: the reducer, forecast, activity/idle, signals, usage per mission, files per task and the mission report.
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
const task = (id, subject) => ({ kind: 'task_create', id, subject });

// ---- reducer ----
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

test('parallel background agents of one type pair with their own launch, whatever the order', () => {
  const launch = desc => ({ kind: 'agent_launch', type: 'general-purpose', desc });
  const launched = (desc, id) => ({ kind: 'agent_result', desc, bg: true, agent_id: id }); // the Agent tool returns at once
  const start = id => ({ kind: 'agent_start', agent_id: id, agent_type: 'general-purpose' });
  // Beta's "launched" result beats its start; Gamma's start comes first and grabs Alpha's row.
  const st = run([launch('Alpha'), launch('Beta'), launch('Gamma'),
    launched('Beta', 'idB'), start('idC'), start('idA'), start('idB'), launched('Gamma', 'idC'), launched('Alpha', 'idA'),
    { kind: 'tool', name: 'Read', summary: 'x', agent: 'idB' }]);
  const rows = st.agentOrder.map(k => st.agents[k]);
  assert.deepEqual(rows.map(a => a.desc), ['Alpha', 'Beta', 'Gamma'], 'no extra row');
  assert.deepEqual(rows.map(a => a.realId), ['idA', 'idB', 'idC']);
  assert.deepEqual(rows.map(a => a.status), ['running', 'running', 'running'], 'a launch result is not the end of the agent');
  assert.equal(rows[1].tools, 1);
});

test('a session ending closes the agents that never reported back (#28)', () => {
  const st = run([{ kind: 'agent_launch', type: 'general-purpose', desc: 'Never stops' }, { kind: 'agent_start', agent_id: 'x', agent_type: 'general-purpose' },
    { kind: 'agent_launch', type: 'Explore', desc: 'Finished' }, { kind: 'agent_start', agent_id: 'y', agent_type: 'Explore' }, { kind: 'agent_stop', agent_id: 'y' },
    { kind: 'session_end', reason: 'clear' }]);
  const [open, finished] = st.agentOrder.map(k => st.agents[k]);
  assert.deepEqual([open.status, finished.status], ['done', 'done']);
  assert.equal(open.stopped, 7000, 'closed when the session ended');
  assert.equal(finished.stopped, 6000, 'an agent that stopped keeps its own time');
  assert.equal(Core.summary(st).agentsActive, 0);
});

test('mission tabs know which mission is done and which is in flight', () => {
  const evs = [{ kind: 'prompt', text: 'One' }, { kind: 'task_create', id: '1', subject: 'a' }, { kind: 'task_update', id: '1', status: 'completed' },
    { kind: 'prompt', text: 'Two' }, { kind: 'task_create', id: '2', subject: 'b' }];
  let st = run(evs);
  assert.deepEqual([1, 2].map(n => Core.missionState(st, n)), ['done', 'live']);
  st = run(evs.concat({ kind: 'task_update', id: '2', status: 'completed' }));
  assert.deepEqual([1, 2].map(n => Core.missionState(st, n)), ['done', 'done'], 'the last mission finished');
  st = run(evs.concat({ kind: 'session_end' }));
  assert.equal(Core.missionState(st, 2), '', 'nothing is in flight once the session ends');
});

test('a session in a worktree is named after its repository (#29)', () => {
  const project = cwd => run([{ kind: 'session_start', cwd }]).meta.project;
  assert.equal(project('/home/u/shop'), 'shop');
  assert.equal(project('/home/u/shop/.claude/worktrees/agent-a4c41'), 'shop', "a sub-agent's worktree");
  assert.equal(project('C:\\Users\\u\\shop\\.claude\\worktrees\\feature-x'), 'shop', 'Windows path');
  assert.equal(project('/home/u/shop/.claude/worktrees/feature-x/web'), 'shop', 'a folder inside the worktree');
  assert.equal(project('/home/u/worktrees/shop'), 'shop', "a folder that's merely called worktrees");
});

// ---- signals: waiting, stalls, failures, compaction, usage per mission ----
function apply(st, t, ev) { Core.apply(st, Object.assign({ t }, ev)); return st; }

test('waiting on the operator is set by a blocking prompt and cleared by the next activity', () => {
  const st = Core.createState();
  apply(st, 1000, { kind: 'prompt', text: 'go' });
  apply(st, 2000, { kind: 'waiting', text: 'Claude needs your permission to use Bash' });
  assert.equal(st.meta.status, 'waiting');
  assert.equal(st.waiting.text, 'Claude needs your permission to use Bash');
  apply(st, 3000, { kind: 'tool', name: 'Bash', summary: 'ls' });
  assert.equal(st.meta.status, 'active');
  assert.equal(st.waiting, null);
});

test('the bare notice Claude Code sends after a question keeps the question and its wait time', () => {
  const st = Core.createState();
  apply(st, 1000, { kind: 'waiting', agent: null, text: 'Claude asked you a question' });
  apply(st, 7000, { kind: 'waiting', text: 'Claude needs your permission' }); // as seen live on 2.1.357
  assert.equal(st.waiting.text, 'Claude asked you a question');
  assert.equal(st.waiting.t, 1000);
  assert.equal(st.log.filter(l => /WAITING ON YOU/.test(l.text || l.msg || '')).length, 1);
  apply(st, 9000, { kind: 'waiting', text: 'Claude needs your permission to use Bash' });
  assert.equal(st.waiting.text, 'Claude needs your permission to use Bash', 'a notice that names something new still shows');
});

test('Stop clears waiting, and usage arriving after Stop leaves the session idle', () => {
  const st = Core.createState();
  apply(st, 1000, { kind: 'waiting', text: 'x' });
  apply(st, 2000, { kind: 'stop' });
  apply(st, 2100, { kind: 'usage', input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 });
  assert.equal(st.meta.status, 'idle');
  assert.equal(st.waiting, null);
});

test('a session that ends at a prompt is no longer waiting on you (#37)', () => {
  const st = Core.createState();
  apply(st, 1000, { kind: 'waiting', text: 'Claude needs your permission to use Bash' });
  apply(st, 2000, { kind: 'session_end', reason: 'prompt_input_exit' });
  assert.equal(st.meta.status, 'ended');
  assert.equal(st.waiting, null);
});

test('statusAt: a turn silent past HUNG_MS reads idle, and the next event makes it active again (#35)', () => {
  const T = 1000, H = Core.HUNG_MS; // t: 0 would read as "now" in apply
  const st = Core.createState();
  apply(st, T, { kind: 'prompt', text: 'Build' }); // a turn that never got its Stop
  assert.equal(Core.statusAt(st, T + 60e3), 'active');
  assert.equal(Core.statusAt(st, T + H + 1), 'idle');
  assert.equal(st.meta.status, 'active', 'derived, not stored');
  apply(st, T + H + 2, { kind: 'task_create', id: '1', subject: 'Next' });
  assert.equal(Core.statusAt(st, T + H + 3), 'active');
  const w = apply(Core.createState(), T, { kind: 'waiting', text: 'permission' });
  assert.equal(Core.statusAt(w, T + 5 * H), 'waiting', 'a prompt can wait for hours');
  const e = apply(apply(Core.createState(), T, { kind: 'prompt', text: 'x' }), T + 1, { kind: 'session_end' });
  assert.equal(Core.statusAt(e, T + 5 * H), 'ended');
});

test('a task is stalled only while Claude is working and nothing has happened for STALL_MS', () => {
  const st = Core.createState();
  apply(st, 0, { kind: 'task_create', id: '1', subject: 'Build' });
  apply(st, 1000, { kind: 'task_update', id: '1', status: 'in_progress' });
  apply(st, 2000, { kind: 'tool', name: 'Edit', summary: 'a.js' });
  const tk = st.tasks['1:1'];
  assert.equal(Core.isStalled(st, tk, 2000 + Core.STALL_MS - 1), false);
  assert.equal(Core.isStalled(st, tk, 2000 + Core.STALL_MS + 1), true);
  assert.equal(Core.summary(st, null, 2000 + Core.STALL_MS + 1).stalled, 1);
  // Waiting on the operator, or Claude stopped: not Claude's stall.
  apply(st, 2500, { kind: 'waiting', text: 'permission' });
  assert.equal(Core.isStalled(st, tk, 2500 + Core.STALL_MS * 2), false);
  apply(st, 2600, { kind: 'stop' });
  assert.equal(Core.isStalled(st, tk, 2600 + Core.STALL_MS * 2), false);
});

test("a task owned by a running sub-agent goes by that agent's activity", () => {
  const st = Core.createState();
  apply(st, 0, { kind: 'task_create', id: '1', subject: 'Backend' });
  apply(st, 100, { kind: 'agent_launch', type: 'general-purpose', desc: 'Backend (task #1)' });
  apply(st, 200, { kind: 'agent_start', agent_id: 'ag', agent_type: 'general-purpose' });
  apply(st, 300, { kind: 'task_update', id: '1', status: 'in_progress', agent: 'ag' });
  const later = 300 + Core.STALL_MS + 1000;
  apply(st, later - 10, { kind: 'tool', name: 'Read', summary: 'x', agent: 'ag' });
  assert.equal(Core.isStalled(st, st.tasks['1:1'], later), false);
  assert.equal(Core.isStalled(st, st.tasks['1:1'], later - 10 + Core.STALL_MS + 1), true);
});

test('a call still running keeps the task busy, until it looks hung', () => {
  const st = Core.createState();
  apply(st, 0, { kind: 'task_create', id: '1', subject: 'Build' });
  apply(st, 1000, { kind: 'task_update', id: '1', status: 'in_progress' });
  apply(st, 2000, { kind: 'tool_start', id: 'tu1' }); // a 10-minute build starts
  const tk = st.tasks['1:1'];
  assert.equal(Core.isStalled(st, tk, 2000 + Core.STALL_MS * 2), false);
  assert.equal(Core.isStalled(st, tk, 2000 + Core.HUNG_MS + 1), true);
  apply(st, 3000, { kind: 'tool', name: 'Bash', summary: 'npm run build', id: 'tu1' });
  assert.equal(Core.busySince(st, tk), null);
  assert.equal(Core.isStalled(st, tk, 3000 + Core.STALL_MS + 1), true);
});

test('a call that finishes before its start arrives is not left open', () => {
  const st = Core.createState();
  apply(st, 1000, { kind: 'tool', name: 'Read', summary: 'a', id: 'tu2' });
  apply(st, 1001, { kind: 'tool_start', id: 'tu2' });
  assert.deepEqual(st.openTools, {});
  assert.deepEqual(st.doneTools, {});
});

test("a sub-agent's running call doesn't keep the main agent's task busy", () => {
  const st = Core.createState();
  apply(st, 0, { kind: 'task_create', id: '1', subject: 'Docs' });
  apply(st, 100, { kind: 'task_update', id: '1', status: 'in_progress' });
  apply(st, 200, { kind: 'agent_launch', type: 'Explore', desc: 'Look around' });
  apply(st, 300, { kind: 'agent_start', agent_id: 'ag', agent_type: 'Explore' });
  apply(st, 400, { kind: 'tool_start', id: 'tu3', agent: 'ag' });
  assert.equal(Core.isStalled(st, st.tasks['1:1'], 400 + Core.STALL_MS + 1), true);
  apply(st, 500, { kind: 'agent_stop', agent_id: 'ag', agent_type: 'Explore' });
  assert.deepEqual(st.openTools, {});
});

test('Stop clears calls that never reported back, and a late tool_start keeps "waiting"', () => {
  const st = Core.createState();
  apply(st, 1000, { kind: 'tool_start', id: 'denied' });
  apply(st, 1100, { kind: 'waiting', text: 'permission' });
  apply(st, 1101, { kind: 'tool_start', id: 'late' }); // async hooks can arrive out of order
  assert.equal(st.meta.status, 'waiting');
  apply(st, 2000, { kind: 'stop' });
  assert.deepEqual(st.openTools, {});
});

test('failed tools and agents are marked on the timeline; failed edits do not count as changed files', () => {
  const st = Core.createState();
  apply(st, 1000, { kind: 'agent_launch', type: 'Explore', desc: 'Map code' });
  apply(st, 2000, { kind: 'tool', name: 'Edit', summary: 'a.js', file: 'a.js', ok: false, error: 'old_string not found' });
  apply(st, 3000, { kind: 'agent_result', desc: 'Map code', ok: false, error: 'API error' });
  assert.equal(st.marks.length, 2);
  assert.ok(st.marks.every(m => m.kind === 'err'));
  assert.equal(Object.keys(st.files).length, 0);
  assert.equal(st.agents.A1.status, 'failed');
  assert.ok(st.log.some(l => l.kind === 'err' && /old_string not found/.test(l.text)));
});

test('compaction leaves a mark and a log line', () => {
  const st = apply(Core.createState(), 1000, { kind: 'compact', trigger: 'manual' });
  assert.deepEqual(st.marks.map(m => m.kind), ['compact']);
  assert.ok(/COMPACTED \(manual\)/.test(st.log[0].text));
});

test('token usage is split per mission', () => {
  const st = Core.createState();
  apply(st, 1000, { kind: 'task_create', id: '1', subject: 'A' });
  apply(st, 2000, { kind: 'usage', input: 100, output: 50, cacheRead: 800, cacheWrite: 50, cost: 1 });
  apply(st, 3000, { kind: 'task_update', id: '1', status: 'completed' });
  apply(st, 4000, { kind: 'task_create', id: '2', subject: 'B' }); // mission 2 begins
  apply(st, 5000, { kind: 'usage', input: 200, output: 100, cacheRead: 1600, cacheWrite: 100, cost: 2.5 });
  assert.deepEqual(Core.missionUsage(st, 1), { tokens: 1000, cost: 1 });
  assert.deepEqual(Core.missionUsage(st, 2), { tokens: 1000, cost: 1.5 });
});

test('the demo script exercises every new signal', () => {
  const kinds = new Set(Core.demoScript().map(s => s[1].kind));
  for (const k of ['waiting', 'compact', 'usage']) assert.ok(kinds.has(k), k);
  assert.ok(Core.demoScript().some(s => s[1].ok === false));
});

// ---- forecast, usage per agent, files per task ----
// Like run(), but the clock starts at 0.
function runFrom0(events) {
  const st = Core.createState(); let t = 0;
  for (const ev of events) Core.apply(st, Object.assign({ t: (t += 1000) }, ev));
  return st;
}
const key = (st, id) => Object.keys(st.tasks).find(k => st.tasks[k].id === id);

test('forecast: a chain is all critical and the ETA is the end of its last task', () => {
  const st = runFrom0([{ kind: 'prompt', text: 'go' }, task('1', 'A'), task('2', 'B'), task('3', 'C'),
    { kind: 'task_update', id: '2', addBlockedBy: ['1'] }, { kind: 'task_update', id: '3', addBlockedBy: ['2'] }]);
  const fc = Core.forecast(st, null, 10000);
  assert.deepEqual(Object.keys(fc.critical).map(k => st.tasks[k].id).sort(), ['1', '2', '3']);
  assert.equal(fc.eta, fc.sch[key(st, '3')].e);
  assert.ok(fc.eta > 10000);
});

test('forecast: on a diamond only the longer branch is critical', () => {
  // 1 -> {2 (done fast), 3 (still running, long)} -> 4
  const st = runFrom0([{ kind: 'prompt', text: 'go' }, task('1', 'A'), task('2', 'B'), task('3', 'C'), task('4', 'D'),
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
  const st = runFrom0([task('1', 'A'), { kind: 'task_update', id: '1', status: 'in_progress' }, { kind: 'task_update', id: '1', status: 'completed' }]);
  const fc = Core.forecast(st, null, 9000);
  assert.equal(fc.eta, null);
  assert.deepEqual(fc.critical, {});
});

test('usage per agent: id match, description fallback, main gets the rest', () => {
  const st = runFrom0([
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

test('files are credited to the tasks their owner has in progress', () => {
  const st = runFrom0([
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

// ---- activity and idle detection ----
// Events at t = 1000, 2000, ...; returns the state and the time of the last event.
function runTimed(events) {
  const st = Core.createState(); let t = 0;
  for (const ev of events) Core.apply(st, Object.assign({ t: (t += 1000) }, ev));
  return { st, last: t };
}
const startEv = { kind: 'session_start', cwd: '/p' };
const promptEv = { kind: 'prompt', text: 'go' };
const taskEv = id => ({ kind: 'task_create', id, subject: 'T' + id });
const agentEvs = [{ kind: 'agent_launch', type: 'Explore', desc: 'look around' }, { kind: 'agent_start', agent_id: 'a1', agent_type: 'Explore' }];

test('ACTIVE_MS is 10 minutes', () => assert.equal(Core.ACTIVE_MS, 600000));

test('fresh session with only a prompt is idle', () => {
  const { st, last } = runTimed([startEv, promptEv]);
  assert.equal(Core.isActive(st, last + 1000), false);
});

test('pending task is active', () => {
  const { st, last } = runTimed([startEv, promptEv, taskEv('1')]);
  assert.equal(Core.isActive(st, last + 1000), true);
});

test('in-progress task is active', () => {
  const { st, last } = runTimed([startEv, taskEv('1'), { kind: 'task_update', id: '1', status: 'in_progress' }]);
  assert.equal(Core.isActive(st, last + 1000), true);
});

test('all tasks completed is idle', () => {
  const { st, last } = runTimed([startEv, taskEv('1'), { kind: 'task_update', id: '1', status: 'completed' }]);
  assert.equal(Core.isActive(st, last + 1000), false);
});

test('deleted task does not count', () => {
  const { st, last } = runTimed([startEv, taskEv('1'), { kind: 'task_update', id: '1', status: 'deleted' }]);
  assert.equal(Core.isActive(st, last + 1000), false);
});

test('running agent alone is active', () => {
  const { st, last } = runTimed([startEv, promptEv].concat(agentEvs));
  assert.equal(Core.isActive(st, last + 1000), true);
});

test('stale running agent is idle', () => {
  const { st, last } = runTimed([startEv, promptEv].concat(agentEvs));
  assert.equal(Core.isActive(st, last + Core.ACTIVE_MS + 1), false);
});

test('pending task with no event for 10 minutes is idle', () => {
  const { st, last } = runTimed([startEv, taskEv('1')]);
  assert.equal(Core.isActive(st, last + Core.ACTIVE_MS), true);
  assert.equal(Core.isActive(st, last + Core.ACTIVE_MS + 1), false);
});

test('ended session is idle', () => {
  const { st, last } = runTimed([startEv, taskEv('1'), { kind: 'session_end', reason: 'exit' }]);
  assert.equal(Core.isActive(st, last + 1000), false);
});

// Final-review fixes.
test('a new session_start clears an ended status', () => {
  const { st, last } = runTimed([startEv, { kind: 'session_end', reason: 'exit' }, { kind: 'session_start', cwd: '/p', source: 'resume' }, taskEv('1')]);
  assert.equal(st.meta.status, 'active');
  assert.equal(Core.isActive(st, last + 1000), true);
});

test('a TodoWrite with every item completed starts a mission but is not active work', () => {
  const { st, last } = runTimed([startEv, { kind: 'todo_write', todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'completed' }] }]);
  assert.equal(st.mission, 1);
  assert.equal(Core.isActive(st, last + 1000), false);
});

// ---- mission report (Markdown summary) ----
function demoState() {
  const st = Core.createState();
  let t = Date.UTC(2026, 11, 10, 14, 0, 0);
  for (const [d, ev] of Core.demoScript()) Core.apply(st, Object.assign({ t: (t += d) }, ev));
  return st;
}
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

test('the summary names files as a PR reader sees them and only counts the ones outside the project (#31)', () => {
  const edit = file => ({ kind: 'tool', name: 'Edit', file });
  const md = Core.missionReport(run([task('1', 'One'), status('1', 'in_progress'),
    edit('src/a.js'), edit('.claude/worktrees/fix-x/src/b.js'), edit('.claude/worktrees/fix-y/src/a.js'),
    edit('C:\\Users\\someone\\AppData\\Local\\Temp\\note.md'), edit('/home/someone/plan.md'), edit('\\\\fileserver\\share\\x.md')]));
  const files = md.split('### Files edited\n\n')[1].split('\n\n')[0].split('\n');
  assert.deepEqual(files, ['- `src/a.js`', '- `src/b.js`', '- plus 3 files outside the project']);
  assert.doesNotMatch(md, /someone|fileserver/);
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
  assert.doesNotMatch(Core.missionReport(demoState(), 1, { footer: false }), /Tracked with/); // the fixture pins the footer itself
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

// ---- loops (#13) ----
const bash = (fp, ok = true, summary = 'Run tests') => ({ kind: 'tool', name: 'Bash', summary, fp, ok });
const edit = f => ({ kind: 'tool', name: 'Edit', summary: f, file: f });
const loopMarks = st => st.marks.filter(m => m.kind === 'loop').length;
const looping = st => st.log.filter(l => /^LOOPING — /.test(l.text));
const threeFails = [bash('f1', false), bash('f1', false), bash('f1', false)];

test('the same command failing three runs in a row is a loop, edits in between or not (#13)', () => {
  const st = run([edit('a.js'), bash('f1', false), edit('a.js'), bash('f1', false), edit('a.js'), bash('f1', false)]);
  assert.equal(st.loops.main.kind, 'fails');
  assert.match(st.loops.main.text, /Run tests.*failed 3 times in a row/);
  assert.equal(loopMarks(st), 1);
  assert.equal(looping(st).length, 1);
  assert.equal(run(threeFails).loops.main.kind, 'fails');
});

test('a normal fix cycle is not a loop', () => {
  const st = run([edit('a.js'), bash('f1', false), edit('a.js'), bash('f1', true)]);
  assert.equal(st.loops.main, undefined);
  assert.equal(loopMarks(st), 0);
});

test('a passing run of that command clears the loop', () => {
  const st = run(threeFails.concat([bash('f1', true)]));
  assert.equal(st.loops.main, undefined);
  assert.ok(st.log.some(l => /LOOP CLEARED/.test(l.text)));
});

test('a different command passing between failures keeps one steady loop', () => {
  const cycle = [bash('f1', false), bash('d1', true, 'git diff')];
  const st = run([].concat(cycle, cycle, cycle, cycle, cycle));
  assert.equal(looping(st).length, 1);
  assert.equal(loopMarks(st), 1);
  assert.match(st.loops.main.text, /failed 5 times in a row/);
});

test("the end of main's turn clears its loop", () => {
  const st = run(threeFails.concat([{ kind: 'stop' }]));
  assert.equal(st.loops.main, undefined);
  assert.ok(st.log.some(l => /LOOP CLEARED/.test(l.text)));
});

test('six edits to one file are a loop; a passing run resets the count', () => {
  const six = Array.from({ length: 6 }, () => edit('a.js'));
  assert.equal(run(six).loops.main.kind, 'edits');
  assert.equal(run(Array.from({ length: 6 }, () => edit('constructor'))).loops.main.kind, 'edits');
  assert.match(run(six).loops.main.text, /edited a\.js 6 times in 10 min/);
  assert.equal(run([edit('a.js'), edit('a.js'), edit('a.js'), bash('f1', true), edit('a.js'), edit('a.js'), edit('a.js')]).loops.main, undefined);
  assert.equal(run(six.map((e, i) => ({ ...e, t: 1000 + i * 132000 }))).loops.main, undefined, 'spread over 11 minutes');
  assert.equal(run(six.map((e, i) => ({ ...e, t0: 1000 + i * 132000 }))).loops.main, undefined, 'a replay keeps the recorded times');
});

test('four identical calls in a row are a loop; a different call clears it', () => {
  const read = { kind: 'tool', name: 'Read', summary: 'a.js', path: 'a.js' };
  const four = [read, read, read, read];
  assert.equal(run(four).loops.main.kind, 'repeats');
  assert.equal(run(four.concat([edit('b.js')])).loops.main, undefined);
});

test('a task status change by the agent clears its loop', () => {
  const st = run([task('1', 'a'), status('1', 'in_progress')].concat(threeFails, [status('1', 'completed')]));
  assert.equal(st.loops.main, undefined);
});

test('older sessions without fingerprints still match on the summary', () => {
  const old = { kind: 'tool', name: 'Bash', summary: 'npm test', ok: false };
  assert.equal(run([old, old, old]).loops.main.kind, 'fails');
});

test("two sub-agents failing the same command don't add up", () => {
  const start = [
    { kind: 'agent_launch', type: 'general-purpose', desc: 'X' }, { kind: 'agent_start', agent_id: 'x', agent_type: 'general-purpose' },
    { kind: 'agent_launch', type: 'general-purpose', desc: 'Y' }, { kind: 'agent_start', agent_id: 'y', agent_type: 'general-purpose' }];
  const fail = agent => ({ ...bash('f1', false), agent });
  const st = run(start.concat([fail('x'), fail('y'), fail('x'), fail('y')]));
  assert.deepEqual(st.loops, {});
  Core.apply(st, { t: 99000, ...fail('x') });
  assert.deepEqual(Object.keys(st.loops), [st.realIds.x]);
});

test('calls from an unpaired sub-agent are left out', () => {
  const st = run(threeFails.map(e => ({ ...e, agent: 'ghost' })));
  assert.equal(Object.keys(st.loops).length, 0);
});

test('thresholds come from the options', () => {
  assert.equal(Core.replay(threeFails, { loop: { fails: 4 } }).loops.main, undefined);
  assert.equal(Core.replay(threeFails).loops.main.kind, 'fails');
  assert.deepEqual(Core.LOOP_DEFAULTS, { edits: 6, editMinutes: 10, fails: 3, repeats: 4 });
});

test('the demo shows a loop that later clears', () => {
  const st = demoState();
  assert.ok(looping(st).length >= 1);
  assert.ok(st.log.some(l => /LOOP CLEARED/.test(l.text)));
  assert.deepEqual(st.loops, {});
});

// ---- budgets were removed (#72) ----
const usage = (tokens, cost) => ({ kind: 'usage', input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, cost });
const budget = (cost, tokens, mission = 1) => ({ kind: 'budget', mission, cost, tokens, source: 'page' });

test('#72: a budget event in an old log changes nothing', () => {
  const at = (ev, t) => Object.assign({ t: t }, ev);
  const plain = [at(task('1', 'a'), 1000), at(usage(1000, 4), 3000)];
  const withB = [at(task('1', 'a'), 1000), at(budget(1, null), 2000), at(usage(1000, 4), 3000)];
  const a = Core.replay(plain), b = Core.replay(withB);
  assert.deepEqual(Core.summary(b, 1), Core.summary(a, 1));
  assert.deepEqual(b.marks, a.marks);
  assert.equal(b.meta.last, a.meta.last);
  assert.ok(!Core.KINDS.includes('budget'));
  assert.equal(Core.budgetStatus, undefined);
});

test('#72: the demo has no budget', () => {
  assert.ok(!Core.demoScript().some(e => e.kind === 'budget'));
});

// ---- busy intervals (#14) ----
const B = 1e6; // apply() treats t=0 as "now", so times start here
function callAt(st, s, id, agent) {
  Core.apply(st, { kind: 'tool_start', id, agent, t: B + s * 1000 });
  Core.apply(st, { kind: 'tool', id, name: 'Read', agent, t: B + s * 1000 + 2000 });
}
test('busy intervals merge gaps under idleMs and report busy %', () => {
  const st = Core.createState();
  [0, 10, 20, 200, 210].forEach((s, i) => callAt(st, s, 'c' + i));
  assert.deepEqual(st.busy.main.iv, [[B, B + 22000], [B + 200000, B + 212000]]);
  const b = Core.busyStats(st, 'main', B, B + 300000);
  assert.equal(b.busyMs, 34000);
  assert.equal(b.pct, Math.round(34000 / 300000 * 100));
  assert.deepEqual(b.idle, [[B + 22000, B + 200000], [B + 212000, B + 300000]]);
});
test('10,000 tool events leave at most BUSY_CAP intervals, busy time kept', () => {
  const st = Core.createState();
  for (let i = 0; i < 10000; i++) Core.apply(st, { kind: 'tool', name: 'Bash', t: B + i * 120000 });
  assert.ok(st.busy.main.iv.length <= Core.BUSY_CAP);
});
test('a long call that started first stretches its interval back to its start', () => {
  const st = Core.createState();
  Core.apply(st, { kind: 'tool_start', id: 'long', t: B });
  callAt(st, 10, 'short');
  Core.apply(st, { kind: 'tool', id: 'long', name: 'Bash', t: B + 100000 });
  assert.deepEqual(st.busy.main.iv, [[B, B + 100000]]);
});
test('idleMs option sets the merge gap', () => {
  const st = Core.createState({ idleMs: 3000 });
  callAt(st, 0, 'a'); callAt(st, 10, 'b');
  assert.equal(st.busy.main.iv.length, 2);
});
test('busy at once: peak count and time', () => {
  const st = Core.createState();
  Core.apply(st, { kind: 'agent_launch', type: 'Explore', desc: 'x', t: B });
  Core.apply(st, { kind: 'agent_start', agent_id: 'x', agent_type: 'Explore', t: B });
  Core.apply(st, { kind: 'agent_launch', type: 'Plan', desc: 'y', t: B });
  Core.apply(st, { kind: 'agent_start', agent_id: 'y', agent_type: 'Plan', t: B });
  const span = (id, agent, s, e) => { Core.apply(st, { kind: 'tool_start', id, agent, t: B + s }); Core.apply(st, { kind: 'tool', id, name: 'Bash', agent, t: B + e }); };
  span('m', undefined, 1000, 50000); span('a', 'x', 20000, 60000); span('b', 'y', 30000, 40000);
  const r = Core.busyAtOnce(st, ['main', 'A1', 'A2'], B, B + 60000);
  assert.deepEqual(r.peak, { n: 3, t: B + 30000 });
  assert.equal(r.steps[r.steps.length - 1][1], 0);
});
test("an unpaired sub-agent's calls are not main's busy time", () => {
  const st = Core.createState();
  callAt(st, 0, 'g', 'ghost');
  assert.equal(st.busy.main, undefined);
});

// ---- marks know their agent (#14) ----
function crewRun() {
  return run([
    task('1', 'Map'), task('2', 'Build'),
    { kind: 'task_update', id: '1', status: 'in_progress' },
    { kind: 'agent_launch', type: 'Explore', desc: 'Build it (task #2)' },
    { kind: 'agent_start', agent_id: 'ag', agent_type: 'Explore' },
    { kind: 'task_update', id: '2', status: 'in_progress', agent: 'ag' },
    { kind: 'tool', name: 'Bash', summary: 'npm test', ok: false, error: 'boom', agent: 'ag' },
    { kind: 'compact', trigger: 'auto' }
  ]);
}
test('marks carry the agent that caused them', () => {
  const st = crewRun();
  assert.equal(st.marks.find(m => m.kind === 'err').agent, 'A1');
  assert.equal(st.marks.find(m => m.kind === 'compact').agent, 'main');
});
test('markRow finds the task that agent was running', () => {
  const st = crewRun();
  assert.equal(Core.markRow(st, st.marks.find(m => m.kind === 'err')), '1:2');
  assert.equal(Core.markRow(st, st.marks.find(m => m.kind === 'compact')), '1:1');
  assert.equal(Core.markRow(st, { t: 5000, kind: 'err', text: 'old' }), null);
});

// ---- plan vs. actual (#15) ----
const v152 = require('./fixtures/v152-demo.json');
test('old log replays unchanged', () => {
  for (const p of v152.pins) {
    const st = Core.replay(v152.events.slice(0, p.cut));
    const f = Core.forecast(st, 1, p.now);
    assert.deepEqual({ eta: f.eta, sch: f.sch, critical: f.critical }, { eta: p.eta, sch: p.sch, critical: p.critical }, 'cut ' + p.cut);
  }
});
test('forecast is frozen when a task starts; mission ETA when the first starts', () => {
  const st = run([task('1', 'A'), task('2', 'B'), { kind: 'task_update', id: '2', addBlockedBy: ['1'] }]);
  Core.apply(st, { kind: 'task_update', id: '1', status: 'in_progress', t: 20000 });
  const tk = st.tasks['1:1'], ms = st.missions[0];
  assert.equal(tk.basis, 'elapsed');
  assert.equal(tk.predicted, Core.estimate(st, 1, 20000, tk));
  assert.equal(ms.firstStart, 20000);
  const eta = ms.etaAtStart, pred = tk.predicted;
  assert.ok(eta > 20000);
  Core.apply(st, { kind: 'tool', name: 'Read', t: 900000 });
  Core.apply(st, { kind: 'task_update', id: '2', status: 'in_progress', t: 950000 });
  assert.equal(tk.predicted, pred);
  assert.equal(ms.etaAtStart, eta);
});
test('with a prior and no finished task, the first ETA uses the prior', () => {
  const st = run([{ kind: 'prior', durations: { main: 120000, '*': 90000 } }, task('1', 'A'), task('2', 'B')]);
  Core.apply(st, { kind: 'task_update', id: '1', status: 'in_progress', t: 20000 });
  assert.equal(st.tasks['1:1'].predicted, 120000);
  assert.equal(st.tasks['1:1'].basis, 'prior');
  const f = Core.forecast(st, 1, 20000);
  assert.equal(f.sch['1:2'].e - f.sch['1:2'].s, 90000); // pending, no agent yet: '*'
  Core.apply(st, { kind: 'task_update', id: '1', status: 'completed', t: 50000 });
  assert.equal(Core.estimateInfo(st, 1, 60000, st.tasks['1:2']).basis, 'median');
});
test('a prior that is not an object is ignored', () => {
  const st = run([{ kind: 'prior', durations: 'x' }, task('1', 'A'), { kind: 'task_update', id: '1', status: 'in_progress' }]);
  assert.equal(st.tasks['1:1'].basis, 'elapsed');
});
test('reopened task keeps its forecast and finishes once', () => {
  const st = run([task('1', 'A'), { kind: 'task_update', id: '1', status: 'in_progress' }]);
  const pred = st.tasks['1:1'].predicted;
  Core.apply(st, { kind: 'task_update', id: '1', status: 'completed', t: 90000 });
  assert.deepEqual(st.finished, [{ agent: 'main', ms: 90000 - st.tasks['1:1'].started }]);
  Core.apply(st, { kind: 'task_update', id: '1', status: 'pending', t: 91000 });
  Core.apply(st, { kind: 'task_update', id: '1', status: 'in_progress', t: 92000 });
  Core.apply(st, { kind: 'task_update', id: '1', status: 'completed', t: 99000 });
  assert.deepEqual(st.finished, []);
  assert.equal(st.tasks['1:1'].predicted, pred);
});
test('finished records name the agent type', () => {
  const st = crewRun();
  Core.apply(st, { kind: 'task_update', id: '2', status: 'completed', agent: 'ag', t: 99000 });
  assert.equal(st.finished[0].agent, 'Explore');
});
test('straight-to-done task has no ghost', () => {
  const st = run([{ kind: 'todo_write', todos: [{ content: 'A', status: 'in_progress' }, { content: 'B', status: 'completed' }] }]);
  const b = Core.missionTasks(st, 1).find(x => x.subject === 'B');
  assert.equal(b.predicted, undefined);
  assert.deepEqual(st.finished, []);
  Core.apply(st, { kind: 'todo_write', todos: [{ content: 'A', status: 'completed' }, { content: 'B', status: 'completed' }], t: 80000 });
  const pva = Core.planVsActual(st, 1);
  assert.ok(pva);
  assert.equal(pva.tasks[b.key], undefined);
});
test('planVsActual: null while live, verdict once done', () => {
  const st = run([task('1', 'A'), task('2', 'B')]);
  Core.apply(st, { kind: 'task_update', id: '1', status: 'in_progress', t: 10000 });
  const ms = st.missions[0];
  assert.equal(Core.planVsActual(st, 1), null);
  Core.apply(st, { kind: 'task_update', id: '1', status: 'completed', t: 40000 });
  Core.apply(st, { kind: 'task_update', id: '2', status: 'in_progress', t: 41000 });
  assert.equal(Core.planVsActual(st, 1), null);
  const end = ms.etaAtStart + 30000;
  Core.apply(st, { kind: 'task_update', id: '2', status: 'completed', t: end });
  const p = Core.planVsActual(st, 1), planned = ms.etaAtStart - 10000;
  assert.equal(p.planned, planned);
  assert.equal(p.actual, end - 10000);
  assert.equal(p.diff, 30000);
  assert.equal(p.pct, Math.round(30000 / planned * 100));
  assert.deepEqual(Object.keys(p.tasks).sort(), ['1:1', '1:2']);
  assert.equal(p.tasks['1:1'].actual, 30000);
  assert.equal(p.tasks['1:1'].ratio, 30000 / p.tasks['1:1'].predicted);
});
test('an agent type named like an Object property falls back to the prior for all types', () => {
  const st = run([{ kind: 'prior', durations: { '*': 90000 } }, task('1', 'A')]);
  const tk = st.tasks['1:1'];
  st.agents.z = { type: 'constructor' }; tk.agentKey = 'z'; tk.status = 'in_progress';
  const e = Core.estimateInfo(st, tk.mission, Date.now(), tk);
  assert.equal(e.basis, 'prior');
  assert.equal(e.ms, 90000);
});
test('a prior event is passive: it leaves a waiting session waiting', () => {
  const st = run([task('1', 'A'), { kind: 'waiting', text: 'needs approval' }, { kind: 'prior', durations: { '*': 1000 } }]);
  assert.ok(st.waiting);
});
test('busy time dropped past BUSY_CAP only counts in windows that cover it', () => {
  const st = Core.createState();
  const n = Core.BUSY_CAP + 50;
  for (let i = 0; i < n; i++) callAt(st, i * 200, 'd' + i); // 2 s busy every 200 s, never merged
  const from = B + 100 * 200000, to = B + n * 200000;
  const late = Core.busyStats(st, 'main', from, to);
  assert.equal(late.busyMs, (n - 100) * 2000);
  const all = Core.busyStats(st, 'main', B, to);
  assert.equal(all.busyMs, n * 2000);
  const tiny = Core.busyStats(st, 'main', from, from + 1000);
  assert.ok(tiny.pct <= 100);
});

test('task ids and file paths are escaped in the PR summary (#46)', () => {
  const md = Core.missionReport(run([task('1`|x', 'One'), status('1`|x', 'in_progress'), { kind: 'tool', name: 'Edit', file: 'a`b|c.js' }]));
  const row = md.split('\n').find(l => l.startsWith('| 1'));
  assert.equal(row.split(/(?<!\\)\|/).length, 7, row); // leading + 5 cells + trailing
  assert.ok(row.startsWith('| 1`\\|x |'), row);
  assert.ok(md.includes('- `a\'b\\|c.js`'), md);
});

test('versionLink builds a release link only for plain semver (#42)', () => {
  assert.deepEqual(Core.versionLink('1.7.1'), { text: 'v1.7.1', href: 'https://github.com/fbrinadze-gti/mission-cockpit/releases/tag/v1.7.1' });
  for (const bad of ['1.7', '1.7.1"><x', null, 'demo', undefined, 171]) assert.equal(Core.versionLink(bad), null);
});

// ---- status favicon (#62) ----
test('iconState: waiting beats done, else null (#62, #72)', () => {
  const done = [task('1', 'a'), { kind: 'task_update', id: '1', status: 'completed' }];
  assert.equal(Core.iconState(run([task('1', 'a')])), null);
  assert.equal(Core.iconState(run(done)), 'done');
  assert.equal(Core.iconState(run([task('1', 'a'), budget(5, null), usage(1, 6)])), null, 'no over-budget state');
  assert.equal(Core.iconState(run(done.concat({ kind: 'waiting', text: 'permission' }))), 'waiting');
});

test('a usage event keeps the names of models with no price (#66)', () => {
  const st = Core.createState();
  Core.apply(st, { t: 1000, kind: 'usage', input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: null, unpriced: ['x'] });
  assert.deepEqual(st.usage.unpriced, ['x']);
  Core.apply(st, { t: 2000, kind: 'usage', input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 1 });
  assert.equal(st.usage.unpriced, null);
});

// ---- desktop notifications (#60) ----
test('alertsFor: nothing for an empty or quiet state (#60)', () => {
  assert.deepEqual(Core.alertsFor(Core.createState()), []);
  assert.deepEqual(Core.alertsFor(run([task('1', 'a')])), []);
});

test('alertsFor: one entry while waiting, keyed by when it started (#60)', () => {
  const st = run([task('1', 'a'), { kind: 'waiting', text: 'permission to run rm' }]);
  assert.deepEqual(Core.alertsFor(st), [{ key: 'w:' + st.waiting.t, title: 'Claude needs you', body: 'permission to run rm' }]);
});

test('alertsFor: one entry per loop mark (#60)', () => {
  const st = run(threeFails);
  const m = st.marks.filter(k => k.kind === 'loop');
  assert.equal(m.length, 1);
  assert.deepEqual(Core.alertsFor(st), [{ key: 'l:' + m[0].t, title: 'Agent looping', body: m[0].text }]);
});

test('alertsFor: one entry per finished mission, bodied by its label (#60)', () => {
  const fin = id => ({ kind: 'task_update', id, status: 'completed' });
  const st = run([{ kind: 'prompt', text: 'Build export' }, task('1', 'a'), fin('1'), task('2', 'b')]);
  assert.equal(st.mission, 2);
  assert.deepEqual(Core.alertsFor(st), [{ key: 'd:1', title: 'Mission done', body: 'Build export' }]);
});

test('since() lists what finished, failed, looped and waits after t, capped at 5', () => {
  const st = Core.createState();
  Core.apply(st, { t: 1000, kind: 'session_start' });
  for (let i = 1; i <= 7; i++) Core.apply(st, { t: 2000 + i, kind: 'task_create', id: String(i), subject: 'Task ' + i });
  Core.apply(st, { t: 5000, kind: 'task_update', id: '1', status: 'completed' }); // before the user left
  for (let i = 2; i <= 7; i++) Core.apply(st, { t: 10000 + i, kind: 'task_update', id: String(i), status: 'completed' });
  st.marks.push({ t: 11000, kind: 'err', text: 'boom' }, { t: 12000, kind: 'loop', text: 'same call x5' }, { t: 500, kind: 'err', text: 'old' });
  Core.apply(st, { t: 13000, kind: 'waiting', text: 'needs <you>' });
  const s = Core.since(st, 9000);
  assert.equal(s.doneCount, 6);
  assert.equal(s.done.length, 5);
  assert.deepEqual(s.done[0], { id: '2', subject: 'Task 2' });
  assert.equal(s.failed, 1);
  assert.deepEqual(s.loops, ['same call x5']);
  assert.equal(s.waiting, 'needs <you>');
  assert.deepEqual(s.missions, []);
  const none = Core.since(Core.createState(), 0);
  assert.deepEqual(none, { done: [], doneCount: 0, failed: 0, loops: [], loopCount: 0, waiting: null, missions: [], missionCount: 0 });
});

// ---- recovery prompts (#90) ----
test('recoveryPrompt: looping, blocked and stalled texts, with that precedence; null when healthy', () => {
  const st = Core.createState();
  apply(st, 0, { kind: 'task_create', id: '1', subject: 'Dep' });
  apply(st, 0, { kind: 'task_create', id: '2', subject: 'Build' });
  apply(st, 0, { kind: 'task_update', id: '2', addBlockedBy: ['1'] });
  const dep = st.tasks['1:1'], tk = st.tasks['1:2'];
  assert.equal(Core.recoveryPrompt(st, tk, 1000),
    'Task #2 is blocked by #1 (pending). Start #1 or explain why it can\'t go first.');
  assert.equal(Core.recoveryPrompt(st, dep, 1000), null);
  // Stalled: 12 whole minutes quiet.
  apply(st, 1000, { kind: 'task_update', id: '1', status: 'in_progress' });
  apply(st, 2000, { kind: 'tool', name: 'Edit', summary: 'a.js' });
  assert.equal(Core.recoveryPrompt(st, dep, 2000 + 12 * 60e3 + 5),
    'Task #1 has had no activity for 12 minutes. Report its status, and either finish it, mark it blocked with the reason, or hand it back.');
  assert.equal(Core.recoveryPrompt(st, dep, 2000 + 60e3), null);
  // Looping beats stalled, and uses the task's agent (main when none).
  st.loops.main = { kind: 'fails', text: '‘npm test’ failed 3 times in a row', since: 2000 };
  assert.equal(Core.recoveryPrompt(st, dep, 2000 + 12 * 60e3),
    'Task #1 is looping: ‘npm test’ failed 3 times in a row. Stop retrying, explain the failure and propose a different fix.');
  // Completed: nothing to recover.
  apply(st, 3000, { kind: 'task_update', id: '1', status: 'completed' });
  assert.equal(Core.recoveryPrompt(st, dep, 2000 + 12 * 60e3), null);
});

test('recoveryPrompt: a sub-agent loop belongs to that agent\'s task only; text is verbatim', () => {
  const st = Core.createState();
  apply(st, 0, { kind: 'task_create', id: '1', subject: '<b>"x"` y' });
  apply(st, 1000, { kind: 'task_update', id: '1', status: 'in_progress' });
  const tk = st.tasks['1:1'];
  st.loops.a1 = { kind: 'repeats', text: 'Bash <b>"x"`', since: 1 };
  assert.equal(Core.recoveryPrompt(st, tk, 1500), null); // main is fine
  tk.agentKey = 'a1'; st.agents.a1 = { key: 'a1', status: 'running' }; // owned while it runs, as the badge shows
  assert.equal(Core.recoveryPrompt(st, tk, 1500),
    'Task #1 is looping: Bash <b>"x"`. Stop retrying, explain the failure and propose a different fix.');
});

// ---- session lanes (#75) ----
test('lane: needs-you, working, idle and done, one each', () => {
  const now = 100000;
  const base = [{ kind: 'prompt', text: 'go' }, task('1', 'A'), { kind: 'task_update', id: '1', status: 'in_progress' }];
  const w = run(base.concat({ kind: 'waiting', text: 'ok?' }));
  assert.deepEqual(Core.lane(w, w.meta.last), { lane: 'needs', since: w.waiting.t });
  const a = run(base);
  assert.equal(Core.lane(a, a.meta.last + 1000).lane, 'working');
  assert.equal(Core.lane(a, a.meta.last + 1000).since <= a.meta.last, true);
  const i = run(base.concat({ kind: 'stop' }));
  assert.deepEqual(Core.lane(i, now), { lane: 'idle', since: i.meta.last });
  const d = run([{ kind: 'prompt', text: 'go' }, task('1', 'A'), { kind: 'task_update', id: '1', status: 'completed' }, { kind: 'stop' }]);
  assert.deepEqual(Core.lane(d, now), { lane: 'done', since: d.tasks[d.order[0]].done });
});
test('lane: a hung turn reads idle', () => {
  const a = run([{ kind: 'prompt', text: 'go' }, task('1', 'A'), { kind: 'task_update', id: '1', status: 'in_progress' }]);
  assert.equal(Core.lane(a, a.meta.last + Core.HUNG_MS + 1).lane, 'idle');
});
test('lane: waiting beats done', () => {
  const st = run([{ kind: 'prompt', text: 'go' }, task('1', 'A'), { kind: 'task_update', id: '1', status: 'completed' }, { kind: 'waiting', text: 'q' }]);
  assert.equal(Core.lane(st, st.meta.last).lane, 'needs');
});
test('lane: no tasks is idle', () => {
  const st = run([{ kind: 'prompt', text: 'hi' }, { kind: 'stop' }]);
  assert.deepEqual(Core.lane(st, 1e6), { lane: 'idle', since: st.meta.last });
});
test('lane: ended with open tasks is done', () => {
  const st = run([{ kind: 'prompt', text: 'go' }, task('1', 'A'), { kind: 'session_end' }]);
  assert.deepEqual(Core.lane(st, 1e6), { lane: 'done', since: st.meta.last });
});

test('review: a pending task blocked by another reads blocked, not looping, while main loops (#90)', () => {
  const st = Core.createState(); let t = 1000;
  const ap = ev => Core.apply(st, Object.assign({ t: (t += 1000) }, ev));
  ap({ kind: 'session_start' });
  ap({ kind: 'task_create', id: '3', subject: 'first' });
  ap({ kind: 'task_create', id: '5', subject: 'second' });
  ap({ kind: 'task_update', id: '5', addBlockedBy: ['3'] });
  ap({ kind: 'task_update', id: '3', status: 'in_progress' });
  for (let i = 0; i < 3; i++) ap({ kind: 'tool', name: 'Bash', summary: 'npm test', fp: 'npm test', ok: false });
  assert.ok(st.loops.main, 'main is looping');
  const p5 = Core.recoveryPrompt(st, st.tasks[Object.keys(st.tasks).find(k => st.tasks[k].id === '5')], t);
  assert.match(p5, /^Task #5 is blocked by #3/);
  const p3 = Core.recoveryPrompt(st, st.tasks[Object.keys(st.tasks).find(k => st.tasks[k].id === '3')], t);
  assert.match(p3, /^Task #3 is looping/);
});

test('review: since() counts every loop and new mission, not only the 5 it lists (#63)', () => {
  const st = Core.createState();
  for (let i = 0; i < 9; i++) st.marks.push({ t: 5000 + i, kind: 'loop', text: 'loop ' + i });
  for (let i = 0; i < 7; i++) st.missions.push({ n: i + 1, started: 5000 + i, label: 'M' + i });
  const s = Core.since(st, 1000);
  assert.equal(s.loops.length, 5); assert.equal(s.loopCount, 9);
  assert.equal(s.missions.length, 5); assert.equal(s.missionCount, 7);
});

// ---- #96: long sessions ----
test('#96: "task #N" pairs an agent only with the current mission\'s task #N', () => {
  const st = run([
    task('5', 'Old five'), status('5', 'in_progress'), status('5', 'completed'),
    task('24', 'New work'), status('24', 'in_progress'),
    { kind: 'agent_launch', type: 'general-purpose', desc: 'Recovery prompts (task #5)' }
  ]);
  assert.equal(st.mission, 2);
  const ag = st.agents[st.agentOrder[st.agentOrder.length - 1]];
  assert.deepEqual(ag.tasks, []);
  assert.equal(st.tasks['1:5'].agentKey || null, null);
});

test('#96: missionTabs keeps up to 3 missions inline, then shelves finished ones newest first', () => {
  const few = run([task('1', 'a'), status('1', 'completed'), task('2', 'b'), status('2', 'completed'), task('3', 'c')]);
  assert.deepEqual(Core.missionTabs(few), { inline: [1, 2, 3], shelf: [] });
  const ev = [];
  for (let i = 1; i <= 6; i++) { ev.push(task(String(i), 'm' + i)); if (i < 6) ev.push(status(String(i), 'completed')); }
  const many = run(ev);
  assert.equal(many.missions.length, 6);
  assert.deepEqual(Core.missionTabs(many), { inline: [6], shelf: [5, 4, 3, 2, 1] });
});

// ---- #87: the public state view ----
test('#87 stateView: one mission, a blocked and a looping task', () => {
  const st = Core.createState(); let t = 1000;
  const ap = ev => Core.apply(st, Object.assign({ t: (t += 1000) }, ev));
  ap({ kind: 'session_start', cwd: '/code/acme-web', branch: 'feat/x' });
  ap({ kind: 'prompt', text: 'Add CSV export' });
  ap({ kind: 'task_create', id: '1', subject: 'Write parser' });
  ap({ kind: 'task_create', id: '2', subject: 'Wire button' });
  ap({ kind: 'task_update', id: '2', addBlockedBy: ['1'] });
  ap({ kind: 'task_update', id: '1', status: 'in_progress' });
  for (let i = 0; i < 3; i++) ap({ kind: 'tool', name: 'Bash', summary: 'npm test', fp: 'npm test', ok: false });
  ap({ kind: 'waiting', text: 'Allow Bash?' });
  const v = Core.stateView(st, t);
  assert.equal(v.api, 1);
  assert.equal(v.project, 'acme-web'); assert.equal(v.branch, 'feat/x');
  assert.deepEqual(v.waiting, { text: 'Allow Bash?', since: t });
  assert.equal(v.mission, 1);
  assert.deepEqual(v.missions, [{ n: 1, label: 'Add CSV export', state: 'live', done: 0, total: 2 }]);
  assert.deepEqual(v.tasks.map(x => [x.id, x.subject, x.status, x.blocked, x.blockedBy, x.looping, x.agent]), [
    ['1', 'Write parser', 'in_progress', false, [], true, null],
    ['2', 'Wire button', 'pending', true, ['1'], false, null]]);
  assert.equal(typeof v.tasks[0].stalled, 'boolean');
  assert.ok(v.tasks[0].started > 0); assert.equal(v.tasks[0].done, null);
});

test('#87 stateView: no missions gives mission null and empty lists; an unknown mission is null', () => {
  const st = Core.createState();
  const v = Core.stateView(st, 5000);
  assert.equal(v.mission, null); assert.deepEqual(v.missions, []); assert.deepEqual(v.tasks, []); assert.equal(v.waiting, null);
  assert.equal(Core.stateView(run([task('1', 'a')]), 5000, 9), null);
});

test('#87 stateView carries no cwd, file or command', () => {
  const st = run([
    { kind: 'session_start', cwd: '/home/alex/secret-proj' }, task('1', 'a'), status('1', 'in_progress'),
    { kind: 'tool', name: 'Edit', summary: '/home/alex/secret-proj/key.js', file: '/home/alex/secret-proj/key.js', ok: true },
    { kind: 'tool', name: 'Bash', summary: 'curl -H token123 x', fp: 'curl', ok: true },
    { kind: 'agent_launch', type: 'Explore', desc: 'look (task #1)', prompt: 'read /home/alex/secret-proj' }
  ]);
  const s = JSON.stringify(Core.stateView(st, Date.now()));
  assert.doesNotMatch(s, /\/home\/alex/); assert.doesNotMatch(s, /token123/); assert.doesNotMatch(s, /curl/);
  assert.match(s, /"agent":"Explore"/);
});

test('#87: a real stateView has every field docs/api-v1.schema.json requires, and no others', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../docs/api-v1.schema.json'), 'utf8'));
  const st = run([{ kind: 'session_start', cwd: '/x/p' }, task('1', 'a'), task('2', 'b'), { kind: 'task_update', id: '2', addBlockedBy: ['1'] }, status('1', 'in_progress')]);
  const v = Object.assign({ id: 's1' }, Core.stateView(st, Date.now()));
  const keys = (obj, sch) => { assert.deepEqual(Object.keys(obj).sort(), [...sch.required].sort()); assert.deepEqual(Object.keys(sch.properties).sort(), [...sch.required].sort()); };
  keys(v, schema);
  keys(v.missions[0], schema.properties.missions.items);
  keys(v.tasks[0], schema.properties.tasks.items);
  assert.equal(schema.properties.api.const, 1);
});

test('#87 review: blockedBy leaves out deleted blockers, as blocked does', () => {
  const st = run([task('3', 'gone'), task('4', 'next'), { kind: 'task_update', id: '4', addBlockedBy: ['3'] }, status('3', 'deleted')]);
  const t4 = Core.stateView(st, Date.now()).tasks.find(x => x.id === '4');
  assert.equal(t4.blocked, false); assert.deepEqual(t4.blockedBy, []);
});

test('#87 review: the schema lists every status statusAt can return, waiting included', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../docs/api-v1.schema.json'), 'utf8'));
  const st = run([task('1', 'a'), status('1', 'in_progress'), { kind: 'waiting', text: 'ok?' }]);
  assert.ok(schema.properties.status.enum.includes(Core.stateView(st, Date.now()).status));
  assert.ok(schema.properties.status.enum.includes('waiting'));
});

test('three PowerShell failures with edits between them are a loop', () => {
  const st = Core.createState(); let t = 1000;
  for (let i = 0; i < 3; i++) {
    Core.apply(st, { kind: 'tool', t: t += 1000, name: 'PowerShell', fp: 'aa', summary: 'npm test', ok: false });
    Core.apply(st, { kind: 'tool', t: t += 1000, name: 'Edit', file: 'f' + i, summary: 'f' + i });
  }
  assert.equal(st.loops.main.kind, 'fails');
});
test('edits with a passing PowerShell run between them are not a loop', () => {
  const st = Core.createState(); let t = 1000;
  for (let i = 0; i < 6; i++) {
    Core.apply(st, { kind: 'tool', t: t += 1000, name: 'Edit', file: 'a.js', summary: 'a.js' });
    Core.apply(st, { kind: 'tool', t: t += 1000, name: 'PowerShell', fp: 'p' + i, summary: 'npm test' });
  }
  assert.equal(st.loops.main, undefined);
});
test('a sub-agent tool call leaves the main prompt waiting; main moving on clears it', () => {
  const st = Core.createState();
  Core.apply(st, { kind: 'agent_launch', t: 1, type: 'Explore', desc: 'x' });
  Core.apply(st, { kind: 'agent_start', t: 2, agent_id: 'a1', agent_type: 'Explore' });
  Core.apply(st, { kind: 'waiting', t: 3, text: 'q' });
  assert.equal(st.waiting.agent, null);
  Core.apply(st, { kind: 'tool', t: 4, name: 'Read', path: 'x', agent: 'a1' });
  assert.ok(st.waiting);
  assert.equal(st.meta.status, 'waiting');
  Core.apply(st, { kind: 'tool', t: 5, name: 'Bash', summary: 'ls' });
  assert.equal(st.waiting, null);
  assert.equal(st.meta.status, 'active');
});
for (const kind of ['agent_start', 'agent_stop']) {
  test('a sub-agent\'s ' + kind + ' leaves the main prompt waiting', () => {
    const st = run([{ kind: 'waiting', text: 'q' }, { kind, agent_id: 'a1', agent_type: 'Explore' }]);
    assert.ok(st.waiting);
    assert.equal(st.meta.status, 'waiting');
  });
}
test('a waiting agent\'s own stop clears its waiting', () => {
  const st = run([{ kind: 'agent_start', agent_id: 'a1', agent_type: 'Explore' }, { kind: 'waiting', text: 'q', agent: 'a1' },
    { kind: 'agent_stop', agent_id: 'a1', agent_type: 'Explore' }]);
  assert.equal(st.waiting, null);
  assert.equal(st.meta.status, 'active');
});

test('the recap holds only title, tasks, agents, time and accuracy', () => {
  const st = run([
    { kind: 'prompt', text: 'Fix the bug in src/secret.js' }, task('1', 'Edit src/secret.js'),
    status('1', 'in_progress'),
    { kind: 'agent_launch', type: 'Explore', desc: 'Scan (task #1)' },
    { kind: 'tool', name: 'Edit', file: 'src/secret.js' },
    { kind: 'usage', input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 1.5 },
    status('1', 'completed')
  ]);
  // Forecast 2 minutes, took 4: accuracy is the shorter over the longer.
  const ms = st.missions[0], tk = st.tasks['1:1'];
  ms.started = ms.asked = 0; ms.firstStart = 0; ms.etaAtStart = 120000; tk.created = tk.started = 0; tk.basis = 'prior'; tk.done = 240000;
  assert.deepStrictEqual(Core.recap(st, 1), { title: 'Mission 1', tasks: 1, agents: 1, ms: 240000, accuracy: 50 });
  assert.equal(Core.recap(st).title, 'Mission 1', 'defaults to the current mission');
  assert.equal(Core.recap(st, 2), null);
  Core.apply(st, Object.assign({ t: 300000 }, status('1', 'in_progress')));
  assert.equal(Core.recap(st, 1).accuracy, null, 'no verdict until every task is done');
});

// ---- who a permission prompt belongs to: the Notification names no agent ----
const launch = id => [{ kind: 'agent_launch', type: 'Explore', desc: id }, { kind: 'agent_start', agent_id: id, agent_type: 'Explore' }];
const begin = (id, agent) => ({ kind: 'tool_start', id, agent });
const done = (id, agent) => ({ kind: 'tool', name: 'Bash', summary: 'ls', id, agent });
const ask = { kind: 'waiting', text: 'q' };

test('main getting an agent result back clears its waiting', () => {
  const st = run([...launch('a1'), ask, { kind: 'agent_result', desc: 'a1', agent_id: 'a1' }]);
  assert.equal(st.waiting, null);
});
test('a sub-agent\'s Bash prompt is owned by it and clears on its next tool event', () => {
  const st = run([...launch('a1'), begin('s1', 'a1'), ask]);
  assert.equal(st.waiting.agent, 'a1');
  Core.apply(st, Object.assign({ t: 9000 }, done('s1', 'a1')));
  assert.equal(st.waiting, null);
});
test('main\'s Bash prompt with a background agent working stays until main moves', () => {
  const st = run([...launch('a1'), begin('s1', 'a1'), begin('m1'), ask, done('s1', 'a1')]);
  assert.equal(st.waiting.agent, null);
  Core.apply(st, Object.assign({ t: 9000 }, done('m1')));
  assert.equal(st.waiting, null);
});
test('a new user prompt clears a sub-agent\'s waiting too', () => {
  const st = run([...launch('a1'), begin('s1', 'a1'), ask, { kind: 'prompt', text: 'go on' }]);
  assert.equal(st.waiting, null);
});
test('with two agents, the one that asked clears the prompt', () => {
  const st = run([...launch('a1'), ...launch('a2'), begin('s1', 'a1'), begin('s2', 'a2'), ask, done('s1', 'a1')]);
  assert.equal(st.waiting.agent, 'a2');
  Core.apply(st, Object.assign({ t: 9000 }, done('s2', 'a2')));
  assert.equal(st.waiting, null);
});
test('a stopped agent\'s unfinished call does not claim a later prompt', () => {
  const st = run([begin('s1', 'unpaired'), { kind: 'agent_stop', agent_id: 'unpaired' }, ask]);
  assert.equal(st.waiting.agent, null);
});

test('the recap of an earlier unfinished mission ends at its own last task event', () => {
  const st = Core.createState(), at = (min, ev) => Core.apply(st, Object.assign({ t: 1000 + min * 60000 }, ev));
  at(0, task('1', 'One')); at(0, task('2', 'Two'));
  at(1, status('1', 'completed')); at(2, status('2', 'completed'));
  at(60, task('3', 'Next'));
  at(61, status('2', 'pending'));
  assert.equal(st.mission, 2);
  assert.equal(Core.recap(st, 1).ms, 2 * 60000, 'not the hour until the next mission began');
});

// ---- one state per session (v1.14.0) ----
const MIN = 60e3;
const view = (st, after = 1000, card = null) => Core.sessionView(st, st.meta.last + after, card);
const waits = text => run([{ kind: 'prompt', text: 'Ship it' }, { kind: 'waiting', text }]);
const running = [{ kind: 'prompt', text: 'Ship it' }, task('1', 'Build endpoint'), { kind: 'task_update', id: '1', status: 'in_progress' }];
const fail = { kind: 'tool', name: 'Bash', summary: 'npm test', fp: 'x', ok: false };

test('sessionView: a question, a plan and a permission are told apart', () => {
  assert.equal(view(waits('Claude asked you a question')).state, 'question');
  assert.equal(view(waits('Claude needs your permission to use AskUserQuestion')).state, 'question');
  assert.equal(view(waits('Claude wants you to review a plan')).state, 'plan');
  for (const text of ['Claude needs your permission to use Bash', 'Codex wants to run Bash: rm -rf /tmp/zebra', 'MCP server zebra needs your input']) {
    const v = view(waits(text));
    assert.equal(v.state, 'permission', text);
    assert.equal(v.line, 'Claude asked for your permission');
  }
  assert.equal(view(waits('Claude asked you a question')).line, 'Claude asked you a question');
});

test('sessionView: a finished turn is "turn", never something that needs you', () => {
  const st = run([...running, { kind: 'stop' }]);
  assert.equal(view(st).state, 'turn');
  assert.equal(view(st, 20 * MIN).state, 'turn');
});

test('sessionView: a silent session is not "working"', () => {
  const st = run(running);
  assert.equal(view(st).state, 'working');
  assert.equal(view(st, 31 * MIN).state, 'turn');
});

test('sessionView: a session that was only opened is "turn", not working or stuck', () => {
  const st = run([...running, { kind: 'session_end' }, { kind: 'session_start', source: 'resume' }]);
  assert.equal(view(st).state, 'turn');
  assert.equal(view(st, 6 * MIN).state, 'turn');
  Core.apply(st, { t: st.meta.last + 1, kind: 'prompt', text: 'go on' });
  assert.equal(view(st).state, 'working');
  Core.apply(st, { t: st.meta.last + 1, kind: 'session_start', source: 'compact' });
  assert.equal(view(st).state, 'working', 'a compaction is mid-turn');
});

test('sessionView: a wait of 2 hours is "turn", unless a card is still open for it', () => {
  const st = waits('Claude asked you a question');
  assert.equal(view(st, 119 * MIN).state, 'question');
  assert.equal(view(st, 120 * MIN).state, 'turn');
  const card = { tool: 'AskUserQuestion', agent: null, t: st.waiting.t };
  assert.equal(view(st, 600 * MIN, card).state, 'question');
  assert.equal(view(st, 600 * MIN, { ...card, tool: 'ExitPlanMode' }).state, 'plan');
});

test('sessionView: only a loop is "stuck"; a running task gone quiet for 5 minutes is your turn', () => {
  const loop = run([...running, fail, fail, fail]);
  assert.deepEqual([view(loop).state, view(loop).line], ['stuck', 'The same command has failed 3 times']);
  const quiet = run(running);
  assert.equal(view(loop, 6 * MIN).state, 'stuck', 'a loop, however quiet');
  assert.equal(view(quiet, 5 * MIN - 1000).state, 'working');
  const v = view(quiet, 5 * MIN);
  assert.deepEqual([v.state, v.line, v.since], ['turn', 'Nothing has happened for 5 minutes', quiet.meta.last]);
  assert.equal(Core.lane(quiet, quiet.meta.last + 5 * MIN).lane, 'working', 'lane keeps its value');
  const behind = run([...running, lookAgent(true), started, launched]);
  assert.equal(view(behind, 10 * MIN).state, 'working', 'a background agent is running');
  Core.apply(quiet, { t: quiet.meta.last + 20 * MIN, kind: 'tool', name: 'Read', summary: 'a.js' });
  assert.equal(view(quiet).state, 'working', 'something happened again');
  const think = run([{ kind: 'prompt', text: 'Think' }]);
  assert.deepEqual([view(think, 4 * MIN).state, view(think, 6 * MIN).state, view(think, 6 * MIN).line], ['working', 'turn', 'Nothing has happened for 5 minutes'], 'no task running either');
  const fin = run([...running, { kind: 'task_update', id: '1', status: 'completed' }]); // and no Stop
  assert.deepEqual([view(fin, 4 * MIN).state, view(fin, 6 * MIN).state, view(fin, 6 * MIN).line], ['working', 'done', 'Mission finished']);
  const busy = run([...running, { kind: 'tool_start', id: 'u1' }]);
  assert.equal(view(busy, 10 * MIN).state, 'working', 'a call is still running');
});

test('sessionView: Claude waiting on a working sub-agent is not "stuck"; a loop from an ended turn is not either', () => {
  const st = run([...running, { kind: 'agent_launch', type: 'Explore', desc: 'look' }, { kind: 'agent_start', agent_id: 'ag1', agent_type: 'Explore' },
    { kind: 'tool', name: 'Read', summary: 'a.js', agent: 'ag1', t: 10 * MIN }]);
  assert.equal(view(st).state, 'working');
  const sub = run([...running, { kind: 'agent_launch', type: 'Explore', desc: 'look', bg: true }, { kind: 'agent_start', agent_id: 'ag1', agent_type: 'Explore' },
    { ...fail, agent: 'ag1' }, { ...fail, agent: 'ag1' }, { ...fail, agent: 'ag1' }, { kind: 'stop' }]);
  assert.ok(Object.keys(sub.loops).length, 'the loop is still recorded');
  assert.equal(view(sub).state, 'working', 'the background agent is still at it');
  assert.equal(view(sub, 31 * MIN).state, 'turn');
});

test('sessionView: ended or finished is "done"', () => {
  assert.equal(view(run([...running, { kind: 'task_update', id: '1', status: 'completed' }, { kind: 'stop' }])).state, 'done');
  const ended = view(run([...running, { kind: 'session_end' }]));
  assert.deepEqual([ended.state, ended.finish], ['done', null]);
});

test('sessionView: holds counts every task behind the waiting one', () => {
  const st = run([...running, task('2', 'Tests'), task('3', 'Docs'),
    { kind: 'task_update', id: '2', addBlockedBy: ['1'] }, { kind: 'task_update', id: '3', addBlockedBy: ['2'] },
    { kind: 'waiting', text: 'Claude asked you a question' }]);
  assert.equal(view(st).holds, 2);
  assert.equal(view(st, 1000, { tool: 'AskUserQuestion', agent: 'stranger', t: 1 }).holds, 0, "the card's agent is used");
  assert.equal(view(run(running)).holds, 0);
});

test('sessionView: finish is the forecast end, null with no open tasks', () => {
  const st = run(running), now = st.meta.last + 1000;
  const v = Core.sessionView(st, now, null);
  assert.equal(v.finish, Core.forecast(st, st.mission, now).eta);
  assert.ok(v.finish > 0);
  assert.equal(v.start, st.meta.started);
  assert.equal(v.since, st.meta.last);
  assert.equal(view(run([{ kind: 'prompt', text: 'hi' }])).finish, null);
});

test('sessionView: line is one line, hidden characters spelled out, 140 at most', () => {
  const st = run([...running, { kind: 'task_update', id: '1', subject: 'Fix\nthe \u202Eexport ' + 'x'.repeat(300) }]);
  const line = view(st).line;
  assert.ok(line.startsWith('Fix the U+202Eexport xxx'), line);
  assert.equal(line.length, 140);
});

// ---- review fixes: states that can be trusted ----
const prompt = { kind: 'prompt', text: 'Ship it' }, stop = { kind: 'stop' }, esc = { kind: 'interrupt' };
const lookAgent = bg => ({ kind: 'agent_launch', type: 'Explore', desc: 'look', bg });
const started = { kind: 'agent_start', agent_id: 'ag1', agent_type: 'Explore' };
const launched = { kind: 'agent_result', desc: 'look', bg: true, agent_id: 'ag1' };
const ran = agent => ({ kind: 'tool', name: 'Read', summary: 'a.js', agent });
const state = (events, after) => view(run(events), after).state;

test('1: an interrupted loop does not mark the next turn "stuck"', () => {
  assert.equal(state([...running, fail, fail, fail, esc, prompt]), 'working');
  assert.equal(state([...running, fail, fail, fail, prompt]), 'working', 'even with no interrupt event');
  const st = run([...running, lookAgent(false), started, { ...fail, agent: 'ag1' }, { ...fail, agent: 'ag1' }, { ...fail, agent: 'ag1' }]);
  assert.equal(view(st).state, 'stuck');
  Core.apply(st, { t: st.meta.last + 40 * MIN, kind: 'tool', name: 'Read', summary: 'a.js' });
  assert.equal(view(st).state, 'working', 'an agent silent for 40 minutes is not looping any more');
});

test('2: a finished turn is not "working" because of agents that are not running', () => {
  assert.equal(state([prompt, lookAgent(false), started, ran('ag1'), esc]), 'turn', 'foreground agent aborted by Esc');
  assert.equal(state([prompt, lookAgent(false), started, ran('ag1'), stop]), 'turn', 'foreground agent left over at Stop');
  assert.equal(state([prompt, lookAgent(true), stop]), 'turn', 'denied background launch');
  assert.equal(state([prompt, lookAgent(true), started, stop, { kind: 'session_start', source: 'resume' }]), 'turn', 'leftover after a resume');
  assert.equal(state([prompt, lookAgent(false), started, launched, stop]), 'working', 'sent to the background by its result');
  assert.equal(state([prompt, lookAgent(true), started, launched, esc]), 'working', 'Esc leaves background agents running');
  const st = run([prompt, lookAgent(false), started, ran('ag1'), stop]);
  assert.equal(st.agents.A1.status, 'done');
  assert.ok(!st.story.some(it => it.kind === 'done'), 'no "finished" line for an agent that was cut off');
  assert.ok(!st.story.some(it => it.kind === 'work' && it.end == null));
});

test('3: a plan sent back no longer says Claude wants it reviewed', () => {
  const shown = [prompt, { kind: 'waiting', text: 'Claude wants you to review a plan' }, { kind: 'plan', version: 1, decision: 'shown' }];
  assert.equal(state(shown), 'plan');
  assert.equal(state([...shown, { kind: 'plan', version: 1, decision: 'sentback' }]), 'working');
});

test('4: a manual compaction while idle is neither "working" nor "stuck"', () => {
  const idle = [...running, stop, { kind: 'compact', trigger: 'manual' }, { kind: 'session_start', source: 'compact' }];
  assert.equal(state(idle), 'turn');
  assert.equal(state(idle, 6 * MIN), 'turn');
  assert.equal(state([...running, { kind: 'compact', trigger: 'auto' }, { kind: 'session_start', source: 'compact' }]), 'working');
});

test('5: an interrupt ends the turn', () => {
  const st = run([...running, { kind: 'tool_start', id: 'u1' }, fail, fail, fail, esc]);
  assert.deepEqual([st.meta.status, Object.keys(st.openTools), Object.keys(st.loops)], ['idle', [], []]);
  assert.equal(view(st, 6 * MIN).state, 'turn');
  assert.equal(state([prompt, { kind: 'waiting', text: 'Claude asked you a question' }, esc]), 'turn');
  assert.equal(state([prompt, lookAgent(true), started, launched, { kind: 'interrupt', agent: 'ag1' }]), 'working', "a background agent's own call cut off");
});

test('6: a finished mission does not hide later work, and ended always wins', () => {
  const finished = [...running, { kind: 'task_update', id: '1', status: 'completed' }, stop];
  assert.equal(state(finished), 'done');
  assert.equal(state([...finished, prompt]), 'working');
  assert.equal(state([...finished, prompt, fail, fail, fail]), 'stuck');
  assert.equal(state([...finished, prompt, { kind: 'session_end' }]), 'done');
  assert.equal(state([...finished, prompt, stop]), 'done');
});

test('7: line never holds a prompt', () => {
  const hostile = { kind: 'prompt', text: 'run cat /etc/passwd' };
  for (const events of [[hostile], [hostile, stop], [hostile, { kind: 'session_end' }], [hostile, fail, fail, fail], [hostile, lookAgent(true), stop],
    [hostile, task('1', 'Docs'), { kind: 'task_update', id: '1', status: 'completed' }, stop]]) {
    assert.doesNotMatch(view(run(events)).line, /passwd/);
  }
});

test("8: with a card from another agent than the wait, since is the card's time", () => {
  const st = run([prompt, { kind: 'waiting', text: 'Claude needs your permission' }]);
  const card = { tool: 'AskUserQuestion', agent: 'ag1', t: 7 };
  assert.equal(view(st, 1000, card).since, 7);
  assert.equal(view(st, 1000, { ...card, agent: null }).since, st.waiting.t);
});

test("9: a resume clears a sub-agent's stale wait", () => {
  const st = run([prompt, lookAgent(true), started, launched, { kind: 'waiting', text: 'Claude asked you a question', agent: 'ag1' }, { kind: 'session_start', source: 'resume' }]);
  assert.equal(st.waiting, null);
  assert.equal(view(st).state, 'turn');
});

test('12: an agent_stop with an unknown id after Stop does not make the session active', () => {
  const st = run([...running, stop, { kind: 'agent_stop', agent_id: 'nobody' }]);
  assert.equal(st.meta.status, 'idle');
  assert.equal(view(st, 6 * MIN).state, 'turn');
});

test("13: main's Stop keeps a background agent's own permission wait", () => {
  const asked = [prompt, lookAgent(true), started, launched, { kind: 'waiting', text: 'Claude needs your permission to use Bash', agent: 'ag1' }];
  for (const end of [stop, esc]) {
    const st = run([...asked, end]);
    assert.deepEqual([st.meta.status, view(st).state], ['waiting', 'permission']);
    Core.apply(st, { t: st.meta.last + 1, kind: 'agent_stop', agent_id: 'ag1' });
    assert.equal(st.waiting, null);
  }
});

// ---- review fixes, round 2: Esc ends only the turn it interrupted ----
const at = (st, t, ev) => { Core.apply(st, { t, ...ev }); return st; };
const agentDid = { ...ran('ag1'), id: 'r1' };
const fg = [prompt, lookAgent(false), started, ran('ag1')];

test('B: nothing that was already over revives an interrupted turn', () => {
  const st = run([...fg, esc, { kind: 'agent_stop', agent_id: 'ag1' }]);
  assert.deepEqual([st.meta.status, view(st).state], ['idle', 'turn']);
  const cut = run([...running, esc]);
  at(cut, cut.meta.last - 500, { kind: 'tool', name: 'Read', summary: 'a.js' });
  assert.deepEqual([cut.meta.status, view(cut).state], ['idle', 'turn']);
  assert.notEqual(Core.turns(cut)[0].end, null, 'the turn stays ended');
});

test('C: an interrupt reported after the next prompt does not end the new turn', () => {
  for (const lag of [-200, 200]) { // Esc then a prompt; Esc with a queued message
    const st = run([...running, { kind: 'tool_start', id: 'old' }, lookAgent(false), started]);
    const t = st.meta.last + 5000;
    at(st, t, prompt);
    at(st, t + 100, { kind: 'tool_start', id: 'new' });
    at(st, t + lag, esc);
    assert.deepEqual([st.meta.status, Object.keys(st.openTools), st.agents.A1.status], ['active', ['new'], 'done'], 'lag ' + lag);
    assert.equal(view(st).state, 'working');
    assert.ok(!st.story.some(it => it.kind === 'standby'), 'lag ' + lag);
  }
  const asked = run([prompt]);
  at(asked, asked.meta.last + 100, { kind: 'waiting', text: 'Claude asked you a question' });
  at(asked, asked.meta.last, esc);
  assert.ok(asked.waiting, "the new turn's wait stays");
});

test('D: a message sent mid-work leaves running agents alone, and clears every loop', () => {
  const loop = [{ ...fail, agent: 'ag1' }, { ...fail, agent: 'ag1' }, { ...fail, agent: 'ag1' }];
  const st = run([...running, lookAgent(false), started, ...loop, prompt]);
  assert.deepEqual([st.agents.A1.status, Object.keys(st.loops), view(st).state], ['running', [], 'working']);
  assert.equal(state([prompt, lookAgent(false), started, prompt, launched, stop]), 'working', 'sent to the background after the message');
});

test("E: a background agent's interrupt while Claude waits on you adds no standby line", () => {
  const st = run([prompt, lookAgent(true), started, launched, { kind: 'waiting', text: 'Claude asked you a question' }, { kind: 'interrupt', agent: 'ag1' }]);
  assert.ok(st.waiting);
  assert.ok(!st.story.some(it => it.kind === 'standby'));
});

test('F: a background agent stays one, whatever order its start and launch result come in', () => {
  for (const order of [[lookAgent(false), started, launched], [lookAgent(false), launched, started], [launched, started], [launched, lookAgent(false), started]]) {
    const st = run([prompt, ...order, stop]);
    assert.equal(view(st).state, 'working', order.map(e => e.kind).join(' '));
  }
});

test("G: Stop keeps a background agent's open calls, so its permission is not blamed on Claude", () => {
  const st = run([prompt, lookAgent(true), started, launched, { kind: 'tool_start', id: 'mine' }, { kind: 'tool_start', id: 'theirs', agent: 'ag1' }, stop,
    { kind: 'waiting', text: 'Claude needs your permission to use Bash' }]);
  assert.deepEqual([Object.keys(st.openTools), st.waiting.agent], [['theirs'], 'ag1']);
});

test('sessionView: waiting on a quiet sub-agent is work, one cut off or never started is not', () => {
  const sub = [...running, lookAgent(false), started];
  assert.equal(view(run(sub), 6 * MIN).state, 'working', 'a silent foreground sub-agent');
  assert.equal(view(run([...sub, esc]), 6 * MIN).state, 'turn', 'cut off by Esc');
  assert.equal(view(run([...running, lookAgent(false)]), 6 * MIN).state, 'turn', 'a denied launch');
  assert.equal(view(run(sub), 31 * MIN).state, 'turn', 'the 30 minute limit stays');
});

// ---- a wait hidden by a newer one comes back ----
const PERM = 'Claude needs your permission to use Bash', QUESTION = 'Claude asked you a question', PLAN = 'Claude wants you to review a plan';
const waitsFor = (agent, text) => ({ kind: 'waiting', agent, text });
const bgAgent = id => [{ kind: 'agent_launch', type: 'Explore', desc: id, bg: true }, { kind: 'agent_start', agent_id: id, agent_type: 'Explore' }, { kind: 'agent_result', desc: id, bg: true, agent_id: id }];
const under = [prompt, ...bgAgent('a1'), { kind: 'tool_start', id: 's1', agent: 'a1' }, waitsFor('a1', PERM)];
const shows = st => [st.meta.status, st.waiting && st.waiting.agent, view(st).state];
const HELD = ['waiting', 'a1', 'permission'];

test("a sub-agent's permission under Claude's question comes back once the question is closed or answered", () => {
  const asked = [...under, waitsFor(null, QUESTION)], first = run(under).waiting;
  assert.deepEqual(shows(run(asked)), ['waiting', null, 'question'], 'the newest shows');
  const closed = run(asked); Core.dropWait(closed, closed.meta.last);
  for (const st of [closed, run([...asked, { kind: 'tool', name: 'AskUserQuestion' }]), run([...asked, stop]), run([...asked, esc])]) {
    assert.deepEqual(shows(st), HELD); assert.deepEqual(st.waiting, first);
    assert.deepEqual(st.story.filter(i => i.kind === 'waiting' && i.end == null).map(i => i.who), ['A1']);
    Core.apply(st, { t: st.meta.last + 1, kind: 'tool', name: 'Bash', summary: 'ls', id: 's1', agent: 'a1' });
    assert.equal(st.waiting, null);
    assert.ok(!st.story.some(i => i.kind === 'waiting' && i.end == null));
  }
});

test('and after a plan is sent back; a plan under a newer permission is the one that ends', () => {
  const shown = { kind: 'plan', version: 1, decision: 'shown' }, back = { kind: 'plan', version: 1, decision: 'sentback' };
  assert.deepEqual(shows(run([...under, waitsFor(null, PLAN), shown, back])), HELD);
  const st = run([prompt, ...bgAgent('a1'), waitsFor(null, PLAN), shown, waitsFor('a1', PERM), back]);
  assert.deepEqual(shows(st), HELD);
  Core.apply(st, { t: st.meta.last + 1, ...ran('a1') });
  assert.equal(st.waiting, null, 'the plan is not back');
});

test('with two sub-agents, each keeps its own wait, whichever is answered first', () => {
  const two = [prompt, ...bgAgent('a1'), ...bgAgent('a2'), waitsFor('a1', PERM), waitsFor('a2', PERM), waitsFor(null, QUESTION)];
  const seen = who => { const st = run(two); return who.map(a => { Core.apply(st, { t: st.meta.last + 1, ...ran(a) }); return st.waiting && st.waiting.agent; }); };
  assert.deepEqual(seen([undefined, 'a2', 'a1']), ['a2', 'a1', null]);
  assert.deepEqual(seen(['a1', undefined, 'a2']), [null, 'a2', null]);
});

test('a covered wait is gone when its agent ends or was answered, and at a prompt, a resume or the end', () => {
  const asked = [...under, waitsFor(null, QUESTION)], answer = { kind: 'tool', name: 'AskUserQuestion' };
  for (const end of [{ kind: 'agent_stop', agent_id: 'a1' }, { kind: 'agent_result', desc: 'a1', ok: false }, ran('a1')]) {
    const st = run([...asked, end, answer]);
    assert.deepEqual([st.meta.status, st.waiting], ['active', null], end.kind);
  }
  assert.equal(run([...asked, { kind: 'agent_stop', agent_id: 'a1' }]).waiting.text, QUESTION, 'the question itself stays');
  for (const end of [prompt, { kind: 'session_start', source: 'resume' }, { kind: 'session_end' }]) {
    const st = run([...asked, end]);
    assert.deepEqual([st.waiting, st.covered], [null, []], end.kind);
  }
});

test("a covering agent that ends gives way to Claude's question", () => {
  const st = run([prompt, ...bgAgent('a1'), waitsFor(null, QUESTION), waitsFor('a1', PERM), { kind: 'agent_stop', agent_id: 'a1' }]);
  assert.deepEqual(shows(st), ['waiting', null, 'question']);
});

test('at most one wait for each agent, and none for an agent nobody knows', () => {
  const st = run(under);
  for (let i = 0; i < 50; i++) for (const a of [null, 'a1', 'ghost' + i]) Core.apply(st, { t: st.meta.last + 1, ...waitsFor(a, PERM + i) });
  assert.ok(st.covered.length <= 2, String(st.covered.length));
});

test("Claude's question is not taken for the call a waiting sub-agent has open, and the log replays the same", () => {
  const events = [...under, waitsFor(null, QUESTION), waitsFor('a1', 'Claude needs your permission'), { kind: 'tool', name: 'AskUserQuestion' }].map((e, i) => ({ t: 1000 * (i + 1), ...e }));
  const st = Core.createState();
  events.forEach((e, i) => {
    Core.apply(st, e);
    assert.deepEqual(st, Core.replay(JSON.parse(JSON.stringify(events.slice(0, i + 1)))), 'after event ' + i);
  });
  assert.deepEqual(shows(st), HELD);
});

test('a covered wait goes when its agent has ended, however that was told', () => {
  // The result ended a1 while its own wait was the only one; the next wait must not keep it.
  const st = run([...under, { kind: 'agent_result', desc: 'a1', ok: false }, waitsFor(null, QUESTION)]);
  assert.deepEqual(st.covered, []);
  Core.apply(st, { t: st.meta.last + 1, kind: 'tool', name: 'AskUserQuestion' });
  assert.deepEqual([st.meta.status, st.waiting], ['active', null]);
});

test('sessionView: a wait past the 2 hour limit hides neither work nor a younger wait', () => {
  const later = (st, min, ev) => at(st, st.meta.last + min * MIN, ev), work = { kind: 'tool', name: 'Read', summary: 'a.js' };
  const st = run([...running, ...bgAgent('a1'), waitsFor('a1', PERM)]);
  assert.equal(view(later(st, 119, work)).state, 'permission');
  assert.deepEqual([view(later(st, 2, work)).state, view(st).line], ['working', 'Build endpoint']);
  assert.equal(view(st, 31 * MIN).state, 'turn', 'and silence is still not work');
  // The newest in the log is the older one: its time is its hook's, not when it got here.
  const two = run([prompt, ...bgAgent('a1'), waitsFor('a1', PERM)]), t = two.meta.last;
  at(two, t - 90 * MIN, waitsFor(null, QUESTION));
  assert.equal(Core.sessionView(two, t + 60 * MIN, null).state, 'permission');
});

// ---- words and times on the page ----
test("sessionView: stuck says what goes round, never the command, the file or the task's title", () => {
  const n = (k, ev) => view(run([...running, ...Array(k).fill(ev)]));
  assert.equal(n(5, fail).line, 'The same command has failed 5 times');
  assert.equal(n(7, { kind: 'tool', name: 'Edit', file: 'src/2 times in 9 min' }).line, 'The same file was edited 7 times in 10 minutes');
  assert.equal(n(4, { kind: 'tool', name: 'Read', summary: 'secret.js', path: 'secret.js' }).line, 'The same call was made 4 times in a row');
});

test('missionTime: from the request that began the mission to its last finished task', () => {
  const M = (min, e) => ({ t: 1e9 + min * MIN, ...e }), go = id => status(id, 'in_progress'), fin = id => status(id, 'completed');
  const st = Core.replay([M(0, { kind: 'prompt', text: 'Look around' }), M(60, { kind: 'prompt', text: 'Build it' }), M(63, task('1', 'A')), M(64, go('1')), M(70, fin('1')),
    M(71, task('2', 'B')), M(72, fin('2')), M(80, { kind: 'prompt', text: 'Now this' }), M(82, task('3', 'C')), M(83, fin('3')), M(200, { kind: 'stop' })]);
  const mins = m => { const x = Core.missionTime(st, m); return [x.start, x.end].map(v => (v - 1e9) / MIN); };
  assert.deepEqual([1, 2, 3].map(mins), [[60, 70], [71, 72], [80, 83]], 'no request of its own: from its first task');
  assert.match(Core.missionReport(st, 1), /\*\*Duration\*\* 10 min /); assert.equal(Core.recap(st, 1).ms, 10 * MIN);
  assert.equal(st.missions[0].started, 1e9 + 63 * MIN, 'what the team board gets is as before');
  assert.equal(Core.missionTime(run(running), 1).end, null);
});

test('missionTime: planned only when the tasks were filed first and the forecast had something to go on', () => {
  const M = (min, e) => ({ t: 1e9 + min * MIN, ...e }), prior = M(0, { kind: 'prior', durations: { '*': 10 * MIN } }), ask = M(0, prompt);
  const work = [M(3, status('1', 'in_progress')), M(9, status('1', 'completed')), M(9, status('2', 'in_progress')), M(20, status('2', 'completed'))];
  const planned = evs => Core.missionTime(Core.replay(evs), 1).planned;
  const filed = [M(2, task('1', 'A')), M(2, task('2', 'B')), M(2, { kind: 'task_update', id: '2', addBlockedBy: ['1'] })];
  assert.equal(planned([prior, ask, ...filed, ...work]), 23 * MIN, 'counted from the request, like the time it took');
  assert.equal(planned([ask, ...filed, ...work]), null, 'a guess from the time gone by');
  const later = [3, 4, 5].flatMap(id => [M(10, task(String(id), 'L')), M(12, status(String(id), 'completed'))]);
  assert.equal(planned([prior, ask, ...filed, ...later, ...work].sort((a, b) => a.t - b.t)), null, 'most tasks came later');
});

test('sessionView: the count of a loop is its own, not a number in the command', () => {
  const v = view(run([...running, ...Array(5).fill({ ...fail, summary: 'curl secret 9 times in x' })]));
  assert.equal(v.line, 'The same command has failed 5 times');
});

test('an agent whose start was never seen asks and then stops: the session is not left waiting for nobody', () => {
  const st = run([prompt, { kind: 'waiting', agent: 'ghost', text: 'Claude needs your permission to use Bash' }, { kind: 'agent_stop', agent_id: 'ghost' }]);
  assert.deepEqual([st.waiting, st.meta.status], [null, 'active']);
});

test('a permission notice that lands after the session ended is ignored, until it is resumed', () => {
  const late = { kind: 'waiting', text: 'Claude needs your permission to use Bash' }, st = run([...running, { kind: 'session_end' }, late]);
  assert.deepEqual([st.meta.status, st.waiting, view(st).state], ['ended', null, 'done']);
  assert.ok(!st.story.some(i => i.kind === 'waiting'));
  const again = run([...running, { kind: 'session_end' }, late, { kind: 'session_start', source: 'resume' }, prompt, late]);
  assert.equal(view(again).state, 'permission');
});

// ---- v1.16.0: an agent's own report ----
const said = (id, more) => ({ kind: 'task_update', id, ...more });
test('a report is kept on its task with its time and agent; a new one replaces all of it', () => {
  const evs = [task('1', 'Build'), { kind: 'agent_start', agent_id: 'ag1', agent_type: 'backend-dev' },
    said('1', { status: 'in_progress', agent: 'ag1', report: 'Found it', progress: '3/5', concern: 'not in Safari' })];
  let st = run(evs);
  assert.deepEqual(st.tasks['1:1'].report, { text: 'Found it', progress: [3, 5], concern: 'not in Safari', t: 4000, who: 'A1' });
  st = run([...evs, said('1', { concern: '' })]);
  assert.deepEqual(st.tasks['1:1'].report, { text: 'Found it', progress: [3, 5], concern: null, t: 4000, who: 'A1' });
  st = run([...evs, said('1', { progress: '4/5' })]);
  assert.deepEqual([st.tasks['1:1'].report.progress, st.tasks['1:1'].report.concern], [[4, 5], 'not in Safari']);
  st = run([...evs, said('1', { report: 'Now testing' })]);
  assert.deepEqual(st.tasks['1:1'].report, { text: 'Now testing', progress: null, concern: null, t: 5000, who: 'main' });
});

test('progress or a concern without a report so far is ignored, and so is a value that is not text', () => {
  assert.equal(run([task('1', 'Build'), said('1', { progress: '1/2', concern: 'x' })]).tasks['1:1'].report, null);
  assert.equal(run([task('1', 'Build'), said('1', { report: 5 })]).tasks['1:1'].report, null);
});

test('a reopened task does not bring its old report back, but keeps one sent with the reopening', () => {
  const done = [task('1', 'Build'), said('1', { status: 'in_progress', report: 'Old' }), said('1', { status: 'completed' })];
  assert.equal(run([...done, said('1', { status: 'in_progress' })]).tasks['1:1'].report, null);
  assert.equal(run([...done, said('1', { status: 'in_progress', report: 'Again' })]).tasks['1:1'].report.text, 'Again');
});

test('a report stays on this machine: not in the public state or the PR summary', () => {
  const st = run([{ kind: 'prompt', text: 'go' }, task('1', 'Build'), said('1', { status: 'in_progress', report: 'MKREPORT', progress: '1/2', concern: 'MKCONCERN' })]);
  assert.equal(st.tasks['1:1'].report.text, 'MKREPORT');
  for (const out of [Core.stateView(st, 9000), Core.missionReport(st, 1)]) assert.doesNotMatch(JSON.stringify(out), /MKREPORT|MKCONCERN/);
});

// ---- v1.16.0: the reminder ----
const M = 60e3;
// Each entry is [ms, event]. Returns the reminders, one per event that called for one, with that event's index.
function nudges(list) {
  const st = Core.createState(), out = [];
  list.forEach(([t, ev], i) => { Core.apply(st, { t: 1e9 + t, ...ev }); if (st.nudge) out.push({ i, ...st.nudge }); });
  return out;
}
const call = (t, agent, more) => [t, { kind: 'tool', name: 'Bash', summary: 'cmd ' + t, fp: 'fp' + t, agent, ...more }];
const calls = (n, t, agent) => Array.from({ length: n }, (_, i) => call(t + i, agent));
const begun = [[0, task('1', 'Build')], [0, said('1', { status: 'in_progress' })]];

test('an agent is reminded once: 10 minutes and 5 calls after its task was last updated', () => {
  assert.deepEqual(nudges([...begun, ...calls(4, M), call(10 * M), ...calls(9, 30 * M)]), [{ i: 6, id: '1', agent: 'main', min: 10 }]);
  assert.deepEqual(nudges([...begun, ...calls(4, M), call(10 * M - 1000)]), [], 'one second early');
  assert.deepEqual(nudges([...begun, ...calls(3, M), call(12 * M)]), [], 'four calls: one long build is not neglect');
});

test('an update of any sort starts the count again', () => {
  const first = [...begun, ...calls(5, 11 * M)];
  assert.deepEqual(nudges([...first, [12 * M, said('1', { report: 'Testing' })], ...calls(5, 13 * M)]).map(n => n.i), [6]);
  assert.deepEqual(nudges([...first, [12 * M, said('1', { report: 'Testing' })], ...calls(5, 23 * M)]).map(n => [n.i, n.min]), [[6, 11], [12, 11]]);
});

test('only the calls of the task\'s own agent count, and the reminder names it', () => {
  const evs = [[0, task('1', 'Build')], [0, { kind: 'agent_start', agent_id: 'ag1', agent_type: 'backend-dev' }], [0, said('1', { status: 'in_progress', agent: 'ag1' })]];
  assert.deepEqual(nudges([...evs, ...calls(9, 11 * M)]), []);
  assert.deepEqual(nudges([...evs, ...calls(9, 11 * M, 'unknown')]), []);
  assert.deepEqual(nudges([...evs, ...calls(9, 11 * M, 'ag1')]).map(n => [n.id, n.agent]), [['1', 'backend-dev']]);
  assert.deepEqual(nudges([...begun, ...calls(9, 11 * M, 'unknown')]), [], 'an unpaired sub-agent\'s calls are not main\'s');
});

test('with two tasks going, the reminder is about the one started last', () => {
  assert.deepEqual(nudges([...begun, [1, task('2', 'Test')], [1, said('2', { status: 'in_progress' })], ...calls(5, 11 * M)]).map(n => n.id), ['2']);
});

test('no reminder for a todo list, a finished task or a call from before the update', () => {
  assert.deepEqual(nudges([[0, { kind: 'todo_write', todos: [{ content: 'Build', status: 'in_progress' }] }], ...calls(9, 11 * M)]), []);
  assert.deepEqual(nudges([...begun, [1, said('1', { status: 'completed' })], ...calls(9, 11 * M)]), []);
});

test('a call that starts a loop warning keeps the reminder for the next one', () => {
  const fail = t => call(t, undefined, { fp: 'same', summary: 'npm test', ok: false, error: 'boom' });
  const got = nudges([...begun, ...calls(2, M), fail(11 * M), fail(11 * M + 1), fail(11 * M + 2), call(12 * M)]);
  assert.deepEqual(got.map(n => n.i), [7], 'call 6 is the fifth, and the one that loops');
});

test('an agent that only names the task in its launch text is not reminded, and does not use up its owner\'s reminder', () => {
  const beside = [[1, { kind: 'agent_launch', type: 'code-reviewer', desc: 'Review task #1', bg: true }], [1, { kind: 'agent_start', agent_id: 'rv', agent_type: 'code-reviewer' }]];
  const coder = [[0, task('1', 'Build')], [0, { kind: 'agent_launch', type: 'backend-dev', desc: 'Build (task #1)', bg: true }], [0, { kind: 'agent_start', agent_id: 'ag1', agent_type: 'backend-dev' }], [0, said('1', { status: 'in_progress', agent: 'ag1' })]];
  assert.deepEqual(nudges([...coder, ...beside, ...calls(9, 11 * M, 'rv'), ...calls(5, 12 * M, 'ag1')]).map(n => n.agent), ['backend-dev']);
  // Launched for a task no other agent has: the page shows it as the one on it, so the reminder is its own.
  assert.deepEqual(nudges([...begun, ...beside, ...calls(9, 11 * M, 'rv')]).map(n => n.agent), ['code-reviewer']);
});

test('time nobody was working is not neglect: overnight, or while a question waited for the user', () => {
  const some = [...begun, ...calls(6, M)];
  assert.deepEqual(nudges([...some, [2 * M, { kind: 'stop' }], [840 * M, { kind: 'prompt', text: 'go on' }], ...calls(3, 841 * M)]), []);
  assert.deepEqual(nudges([...some, [2 * M, { kind: 'stop' }], [840 * M, { kind: 'prompt', text: 'go on' }], call(851 * M)]).map(n => n.min), [11]);
  assert.deepEqual(nudges([...some, [2 * M, { kind: 'waiting', text: 'Claude asked you a question' }], call(22 * M)]), []);
});

test('a call reported after the turn ended brings no reminder', () => {
  assert.deepEqual(nudges([...begun, ...calls(4, M), [11 * M + 500, { kind: 'stop' }], call(11 * M)]), []);
});

test('Details keeps an agent\'s words in quotation marks too', () => {
  const st = run([task('1', 'Build'), said('1', { report: 'Found it' })]);
  assert.ok(st.log.some(l => l.text === 'TASK #1 REPORT  “Found it”'));
});
