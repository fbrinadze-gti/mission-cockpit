'use strict';
// 1.1.0 signals: waiting on the operator, stalls, failures, compaction, token usage.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Core = require('../mission-cockpit/web/core.js');
const { normalize, readUsage, priceFor } = require('../mission-cockpit/scripts/hook.js');

function apply(st, t, ev) { Core.apply(st, Object.assign({ t }, ev)); return st; }
const base = { session_id: 's', cwd: '/repo' };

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

test('Stop clears waiting, and usage arriving after Stop leaves the session idle', () => {
  const st = Core.createState();
  apply(st, 1000, { kind: 'waiting', text: 'x' });
  apply(st, 2000, { kind: 'stop' });
  apply(st, 2100, { kind: 'usage', input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 });
  assert.equal(st.meta.status, 'idle');
  assert.equal(st.waiting, null);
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

test('the hook turns the new Claude Code events into cockpit events', () => {
  const perm = normalize({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }, 'tasks');
  assert.deepEqual(perm, { kind: 'waiting', text: 'Claude needs your permission to use Bash' });
  assert.equal(normalize({ ...base, hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'idle' }, 'tasks'), null);
  assert.deepEqual(normalize({ ...base, hook_event_name: 'PreCompact', trigger: 'auto' }, 'tasks'), { kind: 'compact', trigger: 'auto' });

  const fail = normalize({ ...base, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1 TOKEN=abc123' }, 'activity');
  assert.equal(fail.kind, 'tool');
  assert.equal(fail.ok, false);
  assert.equal(fail.error, 'Exit code 1 TOKEN=***');
  const agentFail = normalize({ ...base, hook_event_name: 'PostToolUseFailure', tool_name: 'Agent', tool_input: { description: 'Backend' }, error: 'boom' }, 'activity');
  assert.deepEqual([agentFail.kind, agentFail.ok], ['agent_result', false]);
  assert.equal(normalize({ ...base, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: {}, error: 'x', is_interrupt: true }, 'activity'), null);

  assert.deepEqual(normalize({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'tu9', tool_input: {} }, 'activity'), { kind: 'tool_start', id: 'tu9', agent: null });
  assert.equal(normalize({ ...base, hook_event_name: 'PreToolUse', tool_name: 'TaskUpdate', tool_use_id: 'tu8', tool_input: {} }, 'activity'), null);
  assert.equal(normalize({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} }, 'activity'), null, 'no id, nothing to match');
  assert.equal(normalize({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'tu9', tool_input: {} }, 'activity').id, 'tu9');
});

test('transcript usage counts each message once, includes sub-agents, and prices known models', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-usage-'));
  try {
    const line = (id, model, u) => JSON.stringify({ type: 'assistant', message: { id, model, usage: u } });
    const u = { input_tokens: 1000, output_tokens: 2000, cache_read_input_tokens: 10000, cache_creation_input_tokens: 4000, cache_creation: { ephemeral_1h_input_tokens: 1000 } };
    const main = path.join(dir, 'sess.jsonl');
    // Same message written twice (one line per content block), plus a half-written line.
    fs.writeFileSync(main, [line('m1', 'claude-opus-5-5', u), line('m1', 'claude-opus-5-5', u), '{"type":"assistant","message":{"usage"'].join('\n'));
    fs.mkdirSync(path.join(dir, 'sess', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sess', 'subagents', 'agent-a.jsonl'), line('m2', 'claude-haiku-5-5', { input_tokens: 1000000, output_tokens: 0 }));
    const tot = readUsage(main);
    assert.deepEqual([tot.input, tot.output, tot.cacheRead, tot.cacheWrite], [1001000, 2000, 10000, 4000]);
    // Opus 5.5: 1000*4 + 2000*20 + 10000*0.2 + 3000*4*1.25 + 1000*4*2 = 69000 per 1e6; Haiku 5.5: 1e6 * 0.1
    assert.equal(tot.cost, Math.round((0.069 + 0.1) * 10000) / 10000);
    // An unpriced model still counts tokens but gives no cost.
    fs.appendFileSync(main, '\n' + line('m3', 'some-other-model', { input_tokens: 5, output_tokens: 5 }));
    assert.equal(readUsage(main).cost, null);
    assert.equal(readUsage(path.join(dir, 'missing.jsonl')), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('model ids from Bedrock, dated snapshots and context suffixes map to the same price', () => {
  assert.deepEqual(priceFor('us.anthropic.claude-opus-5-5'), priceFor('claude-opus-5-5'));
  assert.deepEqual(priceFor('claude-opus-5-5[1m]'), priceFor('claude-opus-5-5'));
  assert.deepEqual(priceFor('claude-haiku-4-5-20251001'), priceFor('claude-haiku-4-5'));
});

test('the demo script exercises every new signal', () => {
  const kinds = new Set(Core.demoScript().map(s => s[1].kind));
  for (const k of ['waiting', 'compact', 'usage']) assert.ok(kinds.has(k), k);
  assert.ok(Core.demoScript().some(s => s[1].ok === false));
});
