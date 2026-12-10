'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalize, redact, extractId } = require('../mission-cockpit/scripts/hook.js');

const base = { session_id: 's', cwd: '/repo' };
delete process.env.CLAUDE_PROJECT_DIR; // tests run inside Claude Code may inherit it

test('file paths stay relative to the project after Claude cds into a subfolder', () => {
  process.env.CLAUDE_PROJECT_DIR = '/repo';
  try {
    const ev = normalize({ ...base, cwd: '/repo/web', hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: '/repo/web/core.js' } }, 'activity');
    assert.equal(ev.file, 'web/core.js');
  } finally { delete process.env.CLAUDE_PROJECT_DIR; }
});

test('TaskCreate takes its id from the tool response', () => {
  const ev = normalize({ ...base, hook_event_name: 'PostToolUse', tool_name: 'TaskCreate', tool_input: { subject: 'Do it' }, tool_response: 'Task #12 created successfully: Do it' }, 'tasks');
  assert.equal(ev.kind, 'task_create');
  assert.equal(ev.id, '12');
  assert.equal(extractId({ task: { id: 7 } }), '7');
  assert.equal(extractId([{ type: 'text', text: 'Task #3 created' }]), '3');
});

test('TaskUpdate keeps dependencies and the calling agent', () => {
  const ev = normalize({ ...base, agent_id: 'ag', hook_event_name: 'PostToolUse', tool_name: 'TaskUpdate', tool_input: { taskId: 4, status: 'in_progress', addBlockedBy: [1, 2] } }, 'tasks');
  assert.deepEqual(ev.addBlockedBy, ['1', '2']);
  assert.equal(ev.id, '4');
  assert.equal(ev.agent, 'ag');
});

test('agent launches come from PreToolUse on Agent or Task', () => {
  for (const tool_name of ['Agent', 'Task']) {
    const ev = normalize({ ...base, hook_event_name: 'PreToolUse', tool_name, tool_input: { description: 'Backend (task #3)', subagent_type: 'general-purpose', run_in_background: true } }, 'tasks');
    assert.equal(ev.kind, 'agent_launch');
    assert.equal(ev.bg, true);
  }
});

test('activity mode records tools but skips task tools (no double counting)', () => {
  const edit = normalize({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: '/repo/src/a.ts' } }, 'activity');
  assert.equal(edit.kind, 'tool');
  assert.equal(edit.file, 'src/a.ts');
  assert.equal(normalize({ ...base, hook_event_name: 'PostToolUse', tool_name: 'TaskUpdate', tool_input: {} }, 'activity'), null);
  assert.equal(normalize({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: {} }, 'tasks'), null);
});

test('MCP tool names are shortened', () => {
  const ev = normalize({ ...base, hook_event_name: 'PostToolUse', tool_name: 'mcp__github__create_issue', tool_input: { title: 'Bug' } }, 'activity');
  assert.equal(ev.name, 'github:create_issue');
});

test('secrets are masked', () => {
  assert.equal(redact('curl -H "Authorization: Bearer abc.def"'), 'curl -H "Authorization: *** ***"');
  assert.equal(redact('API_KEY=supersecret npm start'), 'API_KEY=*** npm start');
  assert.equal(redact('use ghp_aaaaaaaaaaaaaaaaaaaa now'), 'use *** now');
  assert.equal(redact('npm test'), 'npm test');
});
