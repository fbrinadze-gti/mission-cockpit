'use strict';
// Antigravity, Gemini CLI and Kiro: the translator (agents.js), cockpit_plan, and the setup command.
// The payloads follow the published docs; none was captured from a real session.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const freePort = require('./fixtures/port.js');
const PLUGIN = path.join(__dirname, '..', 'mission-cockpit');
const CLI = path.join(PLUGIN, 'scripts', 'cli.js');
const { fromAgent } = require('../mission-cockpit/scripts/agents.js');
const { normalize } = require('../mission-cockpit/scripts/hook.js');
const Core = require('../mission-cockpit/web/core.js');

const cwd = path.resolve(os.tmpdir(), 'proj');
const event = (agent, raw) => { const i = fromAgent(agent, raw); return i && (normalize(i, 'tasks') || normalize(i, 'activity')); };
const ag = (hookEventName, name, args, more) => ({ hookEventName, cwd, conversationId: 'c1', rootConversationId: 'c1', ...(name && { toolCall: { id: 't1', name, args } }), ...more });
const other = (hook_event_name, tool_name, tool_input, more) => ({ hook_event_name, session_id: 's1', cwd, tool_name, tool_input, ...more });
const STEPS = [{ step: 'Add the form', status: 'completed' }, { step: 'Use token=abc123secret', status: 'in_progress' }, { step: 'Ship', status: 'odd' }, null];

test('a shell command, an edit and a read come out the same from all three', () => {
  const rows = [
    ['antigravity', ag('PostToolUse', 'run_command', { CommandLine: 'npm test', toolSummary: 'x' }, { result: 'Command exited with code 0.' }), ag('PostToolUse', 'edit_file', { Path: path.join(cwd, 'a.js') }), ag('PostToolUse', 'read_file', { Path: path.join(cwd, 'a.js') })],
    ['gemini', other('AfterTool', 'run_shell_command', { command: 'npm test' }, { tool_response: { llmContent: 'ok' } }), other('AfterTool', 'replace', { file_path: 'a.js' }), other('AfterTool', 'read_file', { file_path: 'a.js' })],
    ['kiro', other('PostToolUse', 'execute_pwsh', { command: 'npm test' }), other('PostToolUse', 'str_replace', { path: 'a.js' }), other('PostToolUse', 'read_file', { path: 'a.js' })]
  ];
  for (const [agent, sh, edit, read] of rows) {
    const s = event(agent, sh), e = event(agent, edit), r = event(agent, read);
    assert.deepEqual([s.kind, s.name, s.summary, s.ok], ['tool', 'Bash', 'npm test', undefined], agent);
    assert.deepEqual([e.name, e.file], ['Edit', 'a.js'], agent);
    assert.deepEqual([r.name, r.path, r.file], ['Read', 'a.js', null], agent);
  }
});

test('a failed command is marked failed, wherever the tool says so', () => {
  const run = { command: 'npm test' };
  for (const [agent, raw] of [
    ['antigravity', ag('PostToolUse', 'run_command', { CommandLine: 'npm test' }, { result: 'Command exited with code 2.\n\nCommand output:\nno' })],
    ['antigravity', ag('PostToolUse', 'run_command', { CommandLine: 'npm test' }, { error: 'timed out' })],
    ['gemini', other('AfterTool', 'run_shell_command', run, { tool_response: { llmContent: 'Output: no\nExit Code: 1' } })],
    ['gemini', other('AfterTool', 'run_shell_command', run, { tool_response: { error: { message: 'boom' } } })],
    ['kiro', other('PostToolUse', 'execute_bash', run, { tool_result: { exit_status: 1 } })],
    ['kiro', other('PostToolUse', 'execute_bash', run, { tool_response: { success: false } })]
  ]) { const e = event(agent, raw); assert.equal(e.ok, false, JSON.stringify(raw)); assert.ok(e.fp && e.error); }
});

test('exit code words inside a command\'s own output are not a failure', () => {
  const out = 'Output: line\nExit Code: 2\na\nb\nc\nd';
  assert.equal(event('gemini', other('AfterTool', 'run_shell_command', { command: 'cat ci.log' }, { tool_response: { llmContent: out } })).ok, undefined);
});

test('Kiro\'s prompt is read from the payload or, without one, from USER_PROMPT', () => {
  process.env.USER_PROMPT = 'from the variable';
  try {
    assert.equal(event('kiro', other('UserPromptSubmit')).text, 'from the variable');
    assert.equal(event('kiro', other('UserPromptSubmit', undefined, undefined, { prompt: 'sent' })).text, 'sent');
  } finally { delete process.env.USER_PROMPT; }
});

test('cockpit_plan becomes the task list, under each tool\'s name for it, with secrets masked', () => {
  for (const [agent, raw] of [
    ['antigravity', ag('PostToolUse', 'call_mcp_tool', { ServerName: 'mission-cockpit', ToolName: 'cockpit_plan', Arguments: { steps: STEPS } })],
    ['antigravity', ag('PostToolUse', 'call_mcp_tool', { ServerName: 'mission-cockpit', ToolName: 'cockpit_plan', Arguments: JSON.stringify({ steps: STEPS }) })],
    ['antigravity', ag('PostToolUse', 'mcp_mission-cockpit_cockpit_plan', { steps: STEPS })],
    ['gemini', other('AfterTool', 'mcp_mission-cockpit_cockpit_plan', { steps: STEPS })],
    ['kiro', other('PostToolUse', '@mission-cockpit/cockpit_plan', { steps: STEPS })]
  ]) {
    const e = event(agent, raw);
    assert.equal(e.kind, 'todo_write', raw.tool_name);
    assert.deepEqual(e.todos.map(t => t.status), ['completed', 'in_progress', 'pending']);
    assert.doesNotMatch(JSON.stringify(e), /abc123secret/);
  }
  assert.equal(event('gemini', other('BeforeTool', 'mcp_mission-cockpit_cockpit_plan', { steps: STEPS })), null, 'counted once');
});

test('Gemini\'s own to-do list works too, without its cancelled items', () => {
  const e = event('gemini', other('AfterTool', 'write_todos', { todos: [{ description: 'A', status: 'blocked' }, { description: 'B', status: 'cancelled' }, { description: 'C', status: 'completed' }] }));
  assert.deepEqual(e.todos.map(t => [t.content, t.status]), [['A', 'pending'], ['C', 'completed']]);
});

test('prompts, turns, permission and session end', () => {
  assert.deepEqual(event('antigravity', ag('PreInvocation', null, null, { invocationNum: 0, lastUserInput: 'build it' })), { kind: 'prompt', text: 'build it' });
  assert.equal(fromAgent('antigravity', ag('PreInvocation', null, null, { invocationNum: 3, lastUserInput: 'build it' })).again, true);
  assert.equal(event('antigravity', ag('PreInvocation', null, null, { invocationNum: 0 })), null);
  assert.equal(event('gemini', other('BeforeAgent', undefined, undefined, { prompt: 'build it' })).text, 'build it');
  assert.equal(event('gemini', other('AfterAgent')).kind, 'stop');
  assert.equal(event('gemini', other('SessionEnd', undefined, undefined, { reason: 'exit' })).kind, 'session_end');
  assert.equal(event('gemini', other('Notification', undefined, undefined, { notification_type: 'ToolPermission', message: 'Run it?' })).text, 'Run it?');
  assert.equal(event('gemini', other('Notification', undefined, undefined, { notification_type: 'Other', message: 'Hi' })), null);
  assert.deepEqual(event('kiro', other('PermissionRequest', 'execute_bash', { command: 'x' })), { kind: 'waiting', text: 'Kiro wants to run Bash' });
});

test('sub-agents: launched, and finished where the tool says so', () => {
  const sub = { Subagents: [{ Role: 'Tester', Prompt: 'Test it', TypeName: 'qa' }, { Role: 'Writer', Prompt: 'Write' }] };
  const l = event('antigravity', ag('PreToolUse', 'invoke_subagent', sub));
  assert.deepEqual([l.kind, l.type, l.desc], ['agent_launch', 'qa', 'Tester (+1 more)']);
  assert.equal(event('antigravity', ag('PostToolUse', 'invoke_subagent', sub)), null);
  assert.equal(event('gemini', other('BeforeTool', 'invoke_agent', { agent_name: 'qa', prompt: 'Test it\nmore' })).desc, 'Test it');
  assert.equal(event('gemini', other('AfterTool', 'invoke_agent', { agent_name: 'qa', prompt: 'Test it\nmore' })).kind, 'agent_result');
  // a sub-agent's own conversation adds its calls to the session, but not its turns or its plan
  const child = { conversationId: 'c2' };
  assert.equal(fromAgent('antigravity', ag('PostToolUse', 'run_command', { CommandLine: 'ls' }, child)).session_id, 'c1');
  for (const raw of [ag('Stop', null, null, child), ag('SessionStart', null, null, child), ag('PreInvocation', null, null, { ...child, invocationNum: 0, lastUserInput: 'x' }),
    ag('PostToolUse', 'mcp_mission-cockpit_cockpit_plan', { steps: STEPS }, child)]) assert.equal(event('antigravity', raw), null);
});

test('a long call opens and closes under one id, even from a tool that gives none', () => {
  const a = event('gemini', other('BeforeTool', 'run_shell_command', { command: 'npm test' })), b = event('gemini', other('AfterTool', 'run_shell_command', { command: 'npm test' }));
  assert.equal(a.kind, 'tool_start');
  assert.ok(a.id && a.id === b.id);
});

test('broken input never throws, and an unknown tool still shows', () => {
  for (const agent of ['antigravity', 'gemini', 'kiro']) for (const raw of [null, 1, [], {}, { hook_event_name: 'PostToolUse', tool_name: 5 }, { hookEventName: 'PostToolUse', toolCall: 'x' }, { hook_event_name: 'PostToolUse', tool_name: 'constructor' }, { hook_event_name: 'AfterTool', tool_name: 'write_todos', tool_input: 'x' }])
    assert.doesNotThrow(() => event(agent, raw));
  assert.equal(event('kiro', other('PostToolUse', 'brand_new', { q: 'hi password=hunter2' })).summary, 'hi password=***');
  assert.equal(event('gemini', other('AfterTool', 'mcp_github_list_issues', { repo: 'x' })).name, 'github:list_issues');
});

test('the page and the story name the tool', () => {
  for (const [app, name] of Object.entries(Core.APPS)) {
    const st = Core.replay([{ kind: 'session_start', app, t: 1 }]);
    assert.equal(Core.appName(st), name);
  }
  assert.equal(Core.appName(Core.replay([{ kind: 'session_start', app: 'toString', t: 1 }])), 'Claude');
});

// ---- setup ----
// Retries: on Windows a server that is stopping still holds its files.
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit setup's-")); t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })); return d; };
const setup = (home, ...a) => spawnSync(process.execPath, [CLI, 'setup', ...a], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' });
const tree = d => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => { const f = path.join(e.parentPath || e.path, e.name); return [path.relative(d, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')]; }).sort();
const json = (...p) => JSON.parse(fs.readFileSync(path.join(...p), 'utf8'));

test('setup writes each tool\'s files, a second run changes nothing, and --remove leaves no file', t => {
  const want = {
    antigravity: ['.gemini/config/hooks.json', '.gemini/config/mcp_config.json', '.gemini/config/skills/cockpit/SKILL.md'],
    gemini: ['.gemini/settings.json', '.gemini/skills/cockpit/SKILL.md'],
    kiro: ['.kiro/hooks/mission-cockpit-more.json', '.kiro/hooks/mission-cockpit.json', '.kiro/settings/mcp.json', '.kiro/skills/cockpit/SKILL.md']
  };
  for (const [tool, files] of Object.entries(want)) {
    const home = tmp(t), r = setup(home, tool);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const first = tree(home);
    assert.deepEqual(first.map(f => f[0]).sort(), files.slice().sort());
    assert.doesNotMatch(first.find(f => f[0].endsWith('SKILL.md'))[1], /<base>\/\.\./);
    assert.equal(setup(home, tool).status, 0);
    assert.deepEqual(tree(home), first, tool + ' twice');
    assert.equal(setup(home, tool, '--remove').status, 0);
    assert.deepEqual(tree(home), [], tool + ' removed');
  }
  assert.equal(setup(tmp(t), 'cursor').status, 1);
});

test('setup keeps what the user had, backs it up, and --remove gives it back', t => {
  const home = tmp(t), f = path.join(home, '.gemini', 'settings.json');
  const mine = { theme: 'dark', trusted: ['/code/mission-cockpit'], hooks: { BeforeTool: [{ matcher: 'x', hooks: [{ name: 'mine', type: 'command', command: 'echo' }] }] }, mcpServers: { a: { command: 'a' } } };
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '\uFEFF' + JSON.stringify(mine));
  assert.equal(setup(home, 'gemini').status, 0);
  const now = json(f);
  assert.equal(now.theme, 'dark');
  assert.deepEqual(now.hooks.BeforeTool[0], mine.hooks.BeforeTool[0]);
  assert.equal(now.hooks.BeforeTool.length, 2);
  assert.deepEqual(Object.keys(now.mcpServers), ['a', 'mission-cockpit']);
  assert.equal(fs.readFileSync(f + '.before-mission-cockpit', 'utf8'), '\uFEFF' + JSON.stringify(mine));
  setup(home, 'gemini', '--remove');
  assert.deepEqual(json(f), mine);
});

test('setup leaves a file alone when it can\'t read it safely, and says what to add', t => {
  for (const text of ['{ // mine\n "a": 1 }', '[]', '{"hooks": []}', '{"hooks": {"BeforeTool": {}}}']) {
    const home = tmp(t), f = path.join(home, '.gemini', 'settings.json');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
    const r = setup(home, 'gemini');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /left alone[\s\S]*by hand[\s\S]*mcpServers/);
    assert.equal(fs.readFileSync(f, 'utf8'), text);
  }
});

const put = (home, rel, o) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof o === 'string' ? o : JSON.stringify(o)); return f; };
test('--remove without a setup touches nothing', t => {
  const home = tmp(t);
  put(home, '.kiro/settings/mcp.json', '{"mcpServers":{}}');
  put(home, '.kiro/hooks/mission-cockpit.json', '{"version":"v1","hooks":[{"name":"mission-cockpit mine"}]}');
  put(home, '.gemini/settings.json', '{"hooks":{},"mcpServers":{"mission-cockpit":{"command":"mine"}}}');
  put(home, '.gemini/config/hooks.json', '{"mission-cockpit":{"Stop":[]}}');
  const was = tree(home);
  for (const tool of ['antigravity', 'gemini', 'kiro']) assert.equal(setup(home, tool, '--remove').status, 0);
  assert.deepEqual(tree(home), was);
});

test('a hook the user put beside ours survives a second setup and --remove', t => {
  const home = tmp(t), f = path.join(home, '.gemini', 'settings.json'), mine = { name: 'mine', type: 'command', command: 'echo' };
  setup(home, 'gemini');
  const o = json(f); o.hooks.AfterTool[0].hooks.push(mine); fs.writeFileSync(f, JSON.stringify(o));
  setup(home, 'gemini');
  assert.deepEqual(json(f).hooks.AfterTool[0].hooks.map(h => h.name), ['mission-cockpit', 'mine']);
  setup(home, 'gemini', '--remove');
  assert.deepEqual(json(f), { hooks: { AfterTool: [{ hooks: [mine] }] } });
});

test('the user\'s own entry under our name is copied before it is replaced', t => {
  const home = tmp(t), text = '{"mcpServers":{"mission-cockpit":{"command":"mine"}}}', f = put(home, '.gemini/settings.json', text);
  setup(home, 'gemini');
  assert.equal(fs.readFileSync(f + '.before-mission-cockpit', 'utf8'), text);
});

test('after the folder moved, setup renews its own files without a copy, keeps what was switched off, and --remove is clean', t => {
  const home = tmp(t), k = path.join(home, '.kiro/hooks/mission-cockpit.json'), a = path.join(home, '.gemini/config/hooks.json');
  setup(home, 'kiro'); setup(home, 'antigravity');
  const old = f => { const o = JSON.parse(fs.readFileSync(f, 'utf8').replace(/require\('[^']*hook\.js'\)/g, "require('/old/hook.js')")); (o.hooks ? o.hooks[0] : o['mission-cockpit']).enabled = false; fs.writeFileSync(f, JSON.stringify(o)); };
  old(k); old(a);
  setup(home, 'kiro'); setup(home, 'antigravity');
  for (const f of [k, a]) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /\/old\//);
  assert.equal(json(k).hooks[0].enabled, false);
  assert.equal(json(a)['mission-cockpit'].enabled, false);
  setup(home, 'kiro', '--remove'); setup(home, 'antigravity', '--remove');
  assert.deepEqual(tree(home), []);
});

test('the installed skill quotes the path in its commands', t => {
  const home = tmp(t); setup(home, 'kiro');
  assert.match(fs.readFileSync(path.join(home, '.kiro/skills/cockpit/SKILL.md'), 'utf8'), /node "[^"]+\/scripts\/cli\.js" status/);
});

// Every shell a tool may use for the command it was given.
const SHELLS = process.platform === 'win32' ? [true, 'powershell.exe'] : [true];
test('the installed command draws the plan on the server, and answers as each tool expects', async t => {
  const plan = { steps: [{ step: 'Add the form', status: 'in_progress' }] };
  let env; // hooks run in the order they were added: stop the server, then delete its folder
  t.after(() => spawnSync(process.execPath, [CLI, 'stop'], { env }));
  const DIR = tmp(t);
  env = { ...process.env, COCKPIT_DIR: DIR, COCKPIT_PORT: String(freePort()), COCKPIT_NO_BROWSER: '1' };
  delete env.CLAUDE_PROJECT_DIR;
  const payloads = {
    antigravity: [ag('SessionStart'), ag('PreInvocation', null, null, { invocationNum: 0, lastUserInput: 'build it' }), ag('PreInvocation', null, null, { invocationNum: 1, lastUserInput: 'build it' }), ag('PostToolUse', 'mcp_mission-cockpit_cockpit_plan', plan)].map(p => ({ ...p, conversationId: 'antigravity', rootConversationId: 'antigravity' })),
    gemini: [other('SessionStart'), other('BeforeAgent', undefined, undefined, { prompt: 'build it' }), other('AfterTool', 'mcp_mission-cockpit_cockpit_plan', plan)].map(p => ({ ...p, session_id: 'gemini' })),
    kiro: [other('SessionStart'), other('UserPromptSubmit', undefined, undefined, { prompt: 'build it' }), other('PostToolUse', 'mcp_mission-cockpit_cockpit_plan', plan)].map(p => ({ ...p, session_id: 'kiro' }))
  };
  const { command } = require('../mission-cockpit/scripts/setup.js');
  for (const [agent, list] of Object.entries(payloads)) {
    list.forEach((p, n) => {
      const r = spawnSync(command(agent), { shell: SHELLS[n % SHELLS.length], env, input: JSON.stringify(p), encoding: 'utf8', timeout: 15000 });
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, agent === 'kiro' ? '' : '{}', ''], agent);
    });
    const f = path.join(DIR, 'sessions', agent + '.json');
    let events = [];
    for (let i = 0; i < 40 && !events.some(e => e.kind === 'todo_write'); i++) {
      try { events = JSON.parse(fs.readFileSync(f, 'utf8')).events; } catch (_) {}
      await new Promise(r => setTimeout(r, 150));
    }
    assert.equal(events.filter(e => e.kind === 'prompt').length, 1, agent + ': the prompt once');
    const st = Core.replay(events);
    assert.equal(Core.appName(st), Core.APPS[agent]);
    assert.deepEqual(Object.values(st.tasks).map(k => [k.subject, k.status]), [['Add the form', 'in_progress']]);
  }
});

test('with the folder gone the command still exits 0 and says nothing', t => {
  const dir = tmp(t); // a path with a space and a quote in it, like a real home folder can have
  fs.cpSync(PLUGIN, path.join(dir, 'plugin'), { recursive: true });
  const c = spawnSync(process.execPath, ['-p', "require(process.argv[1]).command('kiro')", path.join(dir, 'plugin', 'scripts', 'setup.js')], { encoding: 'utf8' }).stdout.trim();
  const env = { ...process.env, COCKPIT_DIR: path.join(dir, 'data'), COCKPIT_DISABLE: '1', COCKPIT_CAPTURE: '' };
  const run = shell => { const r = spawnSync(c.replace('kiro', 'gemini'), { shell, env, input: '{}', encoding: 'utf8' }); return [r.status, r.stdout, r.stderr]; };
  for (const s of SHELLS) assert.deepEqual(run(s), [0, '{}', ''], 'runs from that path');
  fs.rmSync(path.join(dir, 'plugin'), { recursive: true });
  for (const s of SHELLS) assert.deepEqual(run(s), [0, '', ''], 'folder gone');
});

test('cockpit_plan is offered only with --plan', () => {
  const ask = (...a) => {
    const input = [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'cockpit_plan', arguments: { steps: STEPS } } }].map(x => JSON.stringify(x)).join('\n') + '\n';
    return spawnSync(process.execPath, [CLI, 'mcp', ...a], { input, encoding: 'utf8' }).stdout.trim().split('\n').map(l => JSON.parse(l));
  };
  const [list, call] = ask('--plan');
  assert.ok(list.result.tools.some(t => t.name === 'cockpit_plan'));
  assert.match(call.result.content[0].text, /^Plan received: 4 steps/);
  const [plain, refused] = ask();
  assert.ok(!plain.result.tools.some(t => t.name === 'cockpit_plan'));
  assert.ok(refused.error);
});

test('the README, the skill and the changelog cover the three tools', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const r = read('README.md');
  assert.match(r, /badge\/experimental-Gemini%20CLI-/);
  assert.match(r, /cli\.js setup antigravity/);
  assert.match(r, /badge\/works%20with-[^)]*Antigravity%20%C2%B7%20Kiro-/);
  assert.match(r, /Gemini CLI has not been tested in a real session/);
  for (const [, a] of r.matchAll(/\]\(#(antigravity[^)]*)\)/g)) assert.equal(a, 'antigravity-kiro-and-gemini-cli');
  assert.match(read('mission-cockpit', 'README.md'), /cli\.js setup antigravity \| gemini \| kiro/);
  assert.match(read('mission-cockpit', 'skills', 'cockpit', 'SKILL.md'), /cockpit_plan/);
  assert.match(read('CHANGELOG.md'), /Antigravity, Gemini CLI and Kiro \(experimental\)/);
});
