'use strict';
// Codex packaging (v1.12.0): manifests beside the Claude ones, and the opt-in payload capture in hook.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const freePort = require('./fixtures/port.js');
const { execFileSync, spawnSync } = require('child_process');

const codexHooks = require('../mission-cockpit/hooks/codex-hooks.json').hooks;
test('codex manifest carries the Claude manifest version and points at codex-hooks.json', () => {
  const codex = require('../mission-cockpit/plugin.json');
  assert.equal(codex.version, require('../mission-cockpit/.claude-plugin/plugin.json').version);
  assert.equal(codex.version, '1.14.0');
  assert.equal(codex.name, 'mission-cockpit');
  assert.equal(codex.extensions['com.openai'].hooks, './hooks/codex-hooks.json');
  assert.equal(codex.extensions['com.openai.hooks'], undefined);
});
test('SessionEnd hooks time out within the 3 s Codex allows', () => {
  for (const g of codexHooks.SessionEnd) for (const h of g.hooks) assert.ok(h.timeout <= 3, String(h.timeout));
});
test('every codex hook has a commandWindows that needs no shell expansion', () => {
  for (const groups of Object.values(codexHooks)) for (const g of groups) for (const h of g.hooks)
    assert.equal(h.commandWindows, `node -e "require(process.env.PLUGIN_ROOT+'/scripts/hook.js').run()" -- --agent codex --` + (h.command.endsWith('--activity') ? 'activity' : 'tasks'));
});
test('the commandWindows form runs hook.js and exits 0 silently', () => {
  const h = codexHooks.Stop[0].hooks[0];
  const env = { ...process.env, PLUGIN_ROOT: path.join(__dirname, '..', 'mission-cockpit'), COCKPIT_DISABLE: '1' };
  const r = spawnSync(h.commandWindows, { shell: true, env, input: '{"session_id":"w1","hook_event_name":"Stop"}', encoding: 'utf8', timeout: 10000 });
  assert.equal(r.status, 0); assert.equal(r.stdout, ''); assert.equal(r.stderr, '');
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
test('update_plan steps are redacted and non-object entries dropped', () => {
  const secret = run('update-plan', 'tasks', i => { i.tool_input.plan = [{ step: 'use ghp_abcdefghijklmnop1234', status: 'pending' }]; }).ev;
  assert.ok(!JSON.stringify(secret).includes('ghp_abcdefghijklmnop1234'));
  const odd = run('update-plan', 'tasks', i => { i.tool_input.plan = [null, 5, { step: 'A', status: 'completed' }]; }).ev;
  assert.deepEqual(odd.todos, [{ content: 'A', status: 'completed', activeForm: 'A' }]);
});
test('PermissionRequest without a tool name says a tool', () => {
  assert.equal(run('permission-request', 'tasks', i => { delete i.tool_name; delete i.tool_input; }).ev.text, 'Codex wants to run a tool');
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

// --- Task 4: --agent codex wiring ---
const { output, loopNote } = require('../mission-cockpit/scripts/hook.js');
const HOOK = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'hook.js');
const CLI_JS = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'cli.js');
const loop = { loop: { agent: 'main', text: 'x' } };

test('claude output is unchanged', () => {
  assert.deepEqual(output(loop, 'activity', 'claude'), { stdout: null, stderr: loopNote(loop), exitCode: 2 });
  assert.equal(output({ opened: true, url: 'u' }, 'tasks', 'claude').stdout, JSON.stringify({ systemMessage: 'Cockpit opened: u' }));
});
test('codex gets the loop note as additionalContext, exit 0', () => {
  assert.deepEqual(output(loop, 'activity', 'codex'), { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: loopNote(loop) } }), stderr: null, exitCode: 0 });
});
test('codex gets the opened link as systemMessage', () => {
  assert.equal(output({ opened: true, url: 'u' }, 'tasks', 'codex').stdout, JSON.stringify({ systemMessage: 'Cockpit opened: u' }));
});
test('codex loop note carries the real event name', () => {
  assert.equal(JSON.parse(output(loop, 'activity', 'codex', 'PreToolUse').stdout).hookSpecificOutput.hookEventName, 'PreToolUse');
});
test('nothing to say gives no output', () => {
  for (const agent of ['claude', 'codex']) for (const res of [{ ok: true }, null]) for (const mode of ['tasks', 'activity'])
    assert.deepEqual(output(res, mode, agent), { stdout: null, stderr: null, exitCode: 0 });
});

test('patch paths are read in linear time and trimmed', () => {
  const { patchPaths } = require('../mission-cockpit/scripts/codex.js');
  const t = Date.now();
  assert.deepEqual(patchPaths('*** Update File: a' + ' '.repeat(40000) + 'b\n*** Add File: my file.js  \r\n*** Move to:    \n'), ['a' + ' '.repeat(40000) + 'b', 'my file.js']);
  assert.ok(Date.now() - t < 100, 'took ' + (Date.now() - t) + ' ms');
});

test('the real hook script translates a Codex payload end to end, and Stop writes no usage file', async () => {
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-codex-'));
  const env = { ...process.env, COCKPIT_DIR: DIR, COCKPIT_PORT: String(freePort()), COCKPIT_NO_BROWSER: '1' };
  const run = (args, input) => spawnSync(process.execPath, [HOOK, '--agent', 'codex', ...args], { env, input: JSON.stringify(input), encoding: 'utf8', timeout: 10000 });
  try {
    const cwd = path.join(DIR, 'proj');
    const patch = '*** Begin Patch\n*** Update File: src/a.js\n@@\n-a\n+b\n*** End Patch';
    const r = run(['--activity'], { session_id: 'cx1', cwd, hook_event_name: 'PostToolUse', tool_name: 'apply_patch', tool_use_id: 't1', tool_input: { command: patch }, tool_response: 'ok' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    const f = path.join(DIR, 'sessions', 'cx1.json');
    let tool;
    for (let i = 0; i < 40 && !tool; i++) {
      try { tool = JSON.parse(fs.readFileSync(f, 'utf8')).events.find(e => e.kind === 'tool'); } catch (_) {}
      if (!tool) await new Promise(r => setTimeout(r, 150));
    }
    assert.ok(tool, 'the server stored a tool event');
    assert.equal(tool.name, 'Edit');
    assert.match(tool.file, /^src[\\/]a\.js$/);
    // spawn_agent goes through codex.js's lazy require('./hook.js').redact: it must work when hook.js is the main module
    run(['--tasks'], { session_id: 'cx1', cwd, hook_event_name: 'PreToolUse', tool_name: 'spawn_agent', tool_use_id: 't2', tool_input: { agent_type: 'worker', message: 'Fix it with token=abc123secret\nmore' } });
    let launch;
    for (let i = 0; i < 40 && !launch; i++) {
      try { launch = JSON.parse(fs.readFileSync(f, 'utf8')).events.find(e => e.kind === 'agent_launch'); } catch (_) {}
      if (!launch) await new Promise(r => setTimeout(r, 150));
    }
    assert.ok(launch, 'the spawn_agent payload was translated');
    assert.equal(launch.type, 'worker');
    assert.doesNotMatch(JSON.stringify(launch), /abc123secret/);
    // the Windows form (node -e ... -- args) translates the same way
    const w = spawnSync(codexHooks.PostToolUse[0].hooks[0].commandWindows, { shell: true, env: { ...env, PLUGIN_ROOT: path.dirname(path.dirname(HOOK)) }, input: JSON.stringify({ session_id: 'cx1', cwd, hook_event_name: 'PostToolUse', tool_name: 'update_plan', tool_input: { plan: [{ step: 'Via cmd form', status: 'pending' }] } }), encoding: 'utf8', timeout: 10000 });
    assert.equal(w.status, 0);
    let todo;
    for (let i = 0; i < 40 && !todo; i++) {
      try { todo = JSON.parse(fs.readFileSync(f, 'utf8')).events.find(e => e.kind === 'todo_write'); } catch (_) {}
      if (!todo) await new Promise(r => setTimeout(r, 150));
    }
    assert.ok(todo, 'commandWindows form delivered the plan');
    const s = run(['--tasks'], { session_id: 'cx1', cwd, hook_event_name: 'Stop', transcript_path: path.join(DIR, 'nope.jsonl') });
    assert.equal(s.status, 0);
    assert.equal(s.stdout, '');
    assert.equal(fs.existsSync(path.join(DIR, 'usage')), false);
  } finally {
    spawnSync(process.execPath, [CLI_JS, 'stop'], { env, timeout: 15000 });
    fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
