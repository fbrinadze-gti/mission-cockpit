'use strict';
// Codex packaging (v1.12.0): manifests beside the Claude ones, and the opt-in payload capture in hook.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const codexHooks = require('../mission-cockpit/hooks/codex-hooks.json').hooks;
test('codex manifest carries the Claude manifest version and points at codex-hooks.json', () => {
  const codex = require('../mission-cockpit/plugin.json');
  assert.equal(codex.version, require('../mission-cockpit/.claude-plugin/plugin.json').version);
  assert.equal(codex.version, '1.12.0');
  assert.equal(codex.name, 'mission-cockpit');
  assert.equal(codex.extensions['com.openai.hooks'], './hooks/codex-hooks.json');
});
test('every codex hook runs hook.js --agent codex as one command string', () => {
  let n = 0;
  for (const groups of Object.values(codexHooks)) for (const g of groups) for (const h of g.hooks) {
    n++;
    assert.equal(h.type, 'command');
    assert.equal(h.args, undefined);
    assert.match(h.command, /^node "\$\{PLUGIN_ROOT\}\/scripts\/hook\.js" --agent codex --(tasks|activity)$/);
    if (h.command.endsWith('--activity')) assert.equal(h.async, true);
  }
  assert.ok(n >= 10);
});
test('codex hooks cover the events and tools the adapter maps', () => {
  for (const ev of ['SessionStart','UserPromptSubmit','PreToolUse','PostToolUse','PermissionRequest','SubagentStart','SubagentStop','Stop','SessionEnd','PreCompact'])
    assert.ok(codexHooks[ev], ev);
  const pre = codexHooks.PreToolUse.map(g => g.matcher);
  assert.ok(pre.includes('spawn_agent'));
  assert.ok(pre.includes('Bash|mcp__.*'));
});
test('mcp.json registers the read-only cockpit server', () => {
  const s = require('../mission-cockpit/mcp.json').mcpServers.cockpit;
  assert.equal(s.type, 'stdio');
  assert.equal(s.command, 'node');
  assert.deepEqual(s.args, ['${PLUGIN_ROOT}/scripts/cli.js', 'mcp']);
});
test('codex marketplace points at the plugin folder', () => {
  const m = require('../.agents/plugins/marketplace.json');
  assert.deepEqual(m.plugins[0].source, { source: 'local', path: './mission-cockpit' });
  assert.equal(m.plugins[0].name, 'mission-cockpit');
});
test('capture writes a redacted payload only when COCKPIT_CAPTURE=1', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-capture-'));
  const hook = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'hook.js');
  const run = extra => {
    const env = { ...process.env, COCKPIT_DIR: dir };
    delete env.COCKPIT_CAPTURE;
    execFileSync(process.execPath, ['-e', `require(${JSON.stringify(hook)}).capture('{"x":"token=abc123"}','codex')`], { env: { ...env, ...extra } });
  };
  try {
    const file = path.join(dir, 'capture', 'codex.jsonl');
    run({});
    assert.equal(fs.existsSync(file), false);
    run({ COCKPIT_CAPTURE: '1' });
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.equal(lines.length, 1);
    assert.ok(lines[0].includes('token=***'), lines[0]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Adapter (Task 3). Fixtures are doc-shaped; Task 2's real capture pins the spawn_agent and update_plan field names.
const { fromCodex, patchPaths } = require('../mission-cockpit/scripts/codex.js');
const { normalize } = require('../mission-cockpit/scripts/hook.js');
const fx = n => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'codex', n + '.json'), 'utf8'));
const run = (n, mode, tweak) => { const i = fx(n); if (tweak) tweak(i); const r = fromCodex(i); return { r, ev: normalize(r.input, mode) }; };

test('apply_patch updating two files gives an Edit of the first, more 1', () => {
  const { r, ev } = run('apply-patch-two-files', 'activity');
  assert.equal(r.more, 1);
  assert.equal(ev.kind, 'tool'); assert.equal(ev.name, 'Edit'); assert.equal(ev.file, 'src/a.js');
});
test('patchPaths handles add, delete, move, spaces and CRLF', () => {
  assert.deepEqual(patchPaths('*** Begin Patch\r\n*** Update File: a b.js\r\n*** Move to: c.js\r\n*** Delete File: d.js\r\n*** End Patch'), ['a b.js', 'c.js', 'd.js']);
  assert.deepEqual(patchPaths('*** Add File: e.js'), ['e.js']);
  assert.deepEqual(patchPaths('garbage'), []);
  const { r } = run('apply-patch-two-files', 'activity', i => { i.tool_input.command = 'garbage'; });
  assert.equal(r.input.tool_input.file_path, undefined);
  assert.equal(r.more, 0);
});
test('update_plan becomes a todo_write with mapped statuses', () => {
  const { ev } = run('update-plan', 'tasks');
  assert.equal(ev.kind, 'todo_write');
  assert.deepEqual(ev.todos, [{ content: 'Write tests', status: 'completed', activeForm: 'Write tests' }, { content: 'Ship', status: 'pending', activeForm: 'Ship' }]);
});
test('an empty update_plan gives an empty todo_write, not an error', () => {
  for (const tweak of [i => { i.tool_input.plan = []; }, i => { i.tool_input = {}; }]) {
    const { ev } = run('update-plan', 'tasks', tweak);
    assert.equal(ev.kind, 'todo_write'); assert.deepEqual(ev.todos, []);
  }
});
test('spawn_agent launches and returns an agent', () => {
  const pre = run('spawn-agent', 'tasks').ev;
  assert.equal(pre.kind, 'agent_launch'); assert.equal(pre.type, 'worker'); assert.equal(pre.desc, 'Fix the bug');
  assert.equal(run('spawn-agent', 'tasks', i => { i.hook_event_name = 'PostToolUse'; }).ev.kind, 'agent_result');
});
test('PermissionRequest becomes waiting', () => {
  assert.deepEqual(run('permission-request', 'tasks').ev, { kind: 'waiting', text: 'Codex wants to run Bash: list files' });
  assert.equal(run('permission-request', 'tasks', i => { i.tool_input.description = null; }).ev.text, 'Codex wants to run Bash');
  assert.equal(run('permission-request', 'tasks', i => { delete i.tool_input; }).ev.text, 'Codex wants to run Bash');
});
test('a secret in a Bash command or a patch never reaches the event', () => {
  for (const n of ['bash-secret', 'patch-secret']) for (const mode of ['tasks', 'activity'])
    assert.ok(!JSON.stringify(run(n, mode).ev).includes('ghp_abcdefghijklmnop1234'), n + mode);
});
test('an unknown Codex tool passes through as a generic tool event', () => {
  const { r, ev } = run('view-image', 'activity');
  assert.equal(r.more, 0); assert.equal(ev.kind, 'tool'); assert.equal(ev.name, 'view_image');
});
test('fromCodex never throws and never mutates its input', () => {
  for (const bad of [null, undefined, 5, 'x', [], {}]) assert.doesNotThrow(() => fromCodex(bad));
  const i = fx('apply-patch-two-files'); const copy = JSON.stringify(i);
  fromCodex(i); assert.equal(JSON.stringify(i), copy);
});
test('a secret on the first line of a spawn_agent message never reaches the launch event', () => {
  const { ev } = run('spawn-agent', 'tasks', i => { i.tool_input = { message: 'use ghp_abcdefghijklmnop1234 now\nmore' }; });
  assert.equal(ev.kind, 'agent_launch');
  assert.ok(!JSON.stringify(ev).includes('ghp_abcdefghijklmnop1234'));
});
