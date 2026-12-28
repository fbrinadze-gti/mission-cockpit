'use strict';
// scripts/hook.js: event normalising, secret redaction, transcript usage and pricing, plus the config version check.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalize, redact, extractId, readUsage, priceFor, notice, loopNote, nudgeNote, output, LONG_TOOLS } = require('../mission-cockpit/scripts/hook.js');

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

test('a background agent launch is known by its result, which names the agent', () => {
  const launched = { ...base, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_input: { description: 'Review', subagent_type: 'general-purpose' },
    tool_response: { isAsync: true, status: 'async_launched', agentId: 'a6fd' } }; // no run_in_background in the input
  const ev = normalize(launched, 'tasks');
  assert.deepEqual([ev.kind, ev.bg, ev.agent_id], ['agent_result', true, 'a6fd']);
  assert.equal(normalize({ ...launched, tool_response: { status: 'completed', content: [] } }, 'tasks').bg, false);
});

test('a mode passed to normalize applies to that call only', () => {
  const edit = { ...base, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: '/repo/a.ts' } };
  assert.equal(normalize(edit, 'activity').kind, 'tool');
  assert.equal(normalize(edit), null, 'the next call is back in the default (tasks) mode');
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

test('redact masks Basic auth', () => {
  const o = redact('Authorization: Basic dXNlcjpwYXNz');
  assert.ok(!o.includes('dXNlcjpwYXNz') && o.includes('***'));
});
test('redact masks curl -u and --user passwords', () => {
  for (const f of ['-u', '--user']) {
    const o = redact('curl ' + f + ' alice:s3cr3t https://x');
    assert.ok(!o.includes('s3cr3t') && o.includes('***'));
  }
});
test('redact masks URL passwords but keeps the host', () => {
  const o = redact('git clone https://bob:hunter2@example.com/r.git');
  assert.ok(!o.includes('hunter2') && o.includes('***') && o.includes('example.com'));
});
test('redact masks --password in both forms', () => {
  for (const c of ['mysql --password hunter2', 'mysql --password=hunter2']) {
    const o = redact(c);
    assert.ok(!o.includes('hunter2') && o.includes('***'));
  }
});
test('redact masks AWS access key ids', () => {
  const o = redact('AKIAIOSFODNN7EXAMPLE');
  assert.ok(!o.includes('AKIAIOSFODNN7EXAMPLE') && o.includes('***'));
});
test('redact masks JWTs', () => {
  const o = redact('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_abc-123');
  assert.ok(!o.includes('eyJ') && o.includes('***'));
});
test('redact leaves ordinary command text alone', () => {
  for (const c of ['npm test -- --grep basic', 'ls -u', 'git log -u file.txt']) assert.equal(redact(c), c);
});

test('redact stays fast on long inputs', () => {
  for (const s of ['a'.repeat(100000), 'eyJ-'.repeat(25000), 'x:'.repeat(50000), ' -u a'.repeat(20000), 'a://'.repeat(25000), 'token'.repeat(20000), 'api_key'.repeat(15000)]) {
    const t0 = Date.now();
    const o = redact(s);
    assert.ok(Date.now() - t0 < 200, 'redact too slow');
    if (s[0] === 'a' && s[1] !== ':') assert.equal(o, s);
  }
});

// ---- Claude Code events and usage ----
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
  // Esc ends the turn: its own small event, with no command, path or error in it.
  assert.deepEqual(normalize({ ...base, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'x', is_interrupt: true }, 'activity'), { kind: 'interrupt', agent: null });
  assert.ok(require('../mission-cockpit/web/core.js').KINDS.includes('interrupt'));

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

test('Bash events carry a short fingerprint of the command, never the command (#13)', () => {
  const bash = (command, hook_event_name = 'PostToolUse') => normalize({ ...base, hook_event_name, tool_name: 'Bash', tool_input: { command, description: 'Run tests' }, error: 'Exit code 1' }, 'activity');
  const a = bash('npm   test  -- core'), b = bash('npm test -- core'), c = bash('npm test -- hook');
  assert.match(a.fp, /^[0-9a-f]{8}$/);
  assert.equal(a.fp, b.fp, 'whitespace does not change it');
  assert.notEqual(a.fp, c.fp);
  assert.ok(!JSON.stringify(a).includes('npm'), 'the command is not sent');
  assert.match(bash('npm test', 'PostToolUseFailure').fp, /^[0-9a-f]{8}$/);
  assert.equal(normalize({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: '/repo/a.js' } }, 'activity').fp, undefined);
});

test('notice says only whether the page opened or was reused (#72: no budget note)', () => {
  assert.equal(notice({ opened: true, url: 'u' }), 'Cockpit opened: u');
  assert.equal(notice({ reused: 'switched', url: 'u' }), 'Cockpit: the open page switched to this session (u)');
  assert.equal(notice({ budget: { text: 'Cockpit: b.' } }), null);
  assert.equal(notice({}), null);
});

// ---- config version ----
test('config knows the plugin version and compares versions numerically', () => {
  const cfg = require('../mission-cockpit/scripts/config');
  assert.equal(cfg.version, require('../mission-cockpit/.claude-plugin/plugin.json').version);
  assert.equal(cfg.isOlder('1.0.2', '1.3.0'), true);
  assert.equal(cfg.isOlder('1.3.0', '1.3.0'), false);
  assert.equal(cfg.isOlder('1.10.0', '1.9.0'), false);
  assert.equal(cfg.isOlder('2.0.0', '1.3.0'), false);
  assert.equal(cfg.isOlder(undefined, '1.3.0'), true);
});

test('loop settings ignore junk (#13)', () => {
  const { loopSettings } = require('../mission-cockpit/scripts/config');
  assert.deepEqual(loopSettings({ loop: { edits: '6', fails: 0, repeats: 5, editMinutes: -1 } }), { repeats: 5 });
  assert.deepEqual(loopSettings({}), {});
});

test('#64: the hook starts before a tool call only for tools that can run long', () => {
  const hooks = require('../mission-cockpit/hooks/hooks.json').hooks;
  const pre = hooks.PreToolUse.find(h => h.hooks.some(x => JSON.stringify(x).includes('--activity')));
  assert.equal(typeof LONG_TOOLS, 'string');
  assert.equal(pre.matcher, LONG_TOOLS);
  const start = name => normalize({ ...base, hook_event_name: 'PreToolUse', tool_name: name, tool_use_id: 'tu', tool_input: {} }, 'activity');
  assert.equal(start('Bash').kind, 'tool_start');
  assert.equal(start('mcp__x__y').kind, 'tool_start');
  assert.equal(start('Read'), null);
});

test('#67: every hook runs node in exec form, and only ask.js may wait', () => {
  const hooks = require('../mission-cockpit/hooks/hooks.json').hooks;
  let n = 0;
  for (const [event, groups] of Object.entries(hooks)) for (const g of groups) for (const h of g.hooks) {
    n++;
    assert.equal(h.command, 'node');
    if (h.args[0] === '${CLAUDE_PLUGIN_ROOT}/scripts/ask.js') {
      // It waits for the user, so it runs beside Claude Code's own dialog or in the background, never in Claude's way.
      if (event === 'PermissionRequest') assert.deepEqual([g.matcher, h.args.length], ['AskUserQuestion|ExitPlanMode', 1]);
      else assert.deepEqual([h.asyncRewake, h.args[1]], [true, '--notes'], event);
      assert.equal(h.timeout, 86400);
      continue;
    }
    assert.notEqual(event, 'PermissionRequest');
    assert.equal(h.timeout, 10);
    assert.deepEqual(h.args.length, 2);
    assert.equal(h.args[0], '${CLAUDE_PLUGIN_ROOT}/scripts/hook.js');
    assert.ok(['--tasks', '--activity'].includes(h.args[1]), h.args[1]);
  }
  assert.equal(n, 16);
});

test('a prompt that carries an accepted plan is logged without the plan (v1.13.0)', () => {
  const text = prompt => normalize({ ...base, hook_event_name: 'UserPromptSubmit', prompt }, 'tasks').text;
  for (const p of ['Implement the following plan:\n\n# zebra', '\n implement the following plan: zebra']) assert.equal(text(p), 'Implement the approved plan');
  assert.equal(text('Please implement the following plan: x'), 'Please implement the following plan: x');
});

test('question and plan text never leaves the hook (v1.13.0)', () => {
  for (const [tool_name, tool_input] of [['ExitPlanMode', { plan: 'zebra' }], ['AskUserQuestion', { title: 'zebra', questions: [{ question: 'zebra?' }] }]]) {
    for (const more of [{ hook_event_name: 'PostToolUse' }, { hook_event_name: 'PostToolUseFailure', error: 'zebra' }]) {
      const ev = normalize({ ...base, tool_name, tool_input, tool_use_id: 'tu', ...more }, 'activity');
      assert.equal(ev.kind, 'tool');
      assert.doesNotMatch(JSON.stringify(ev), /zebra/);
      // Only an approved plan is named, by its hash, so the server can tell which version it was.
      assert.equal(/^[0-9a-f]{64}$/.test(ev.planHash), tool_name === 'ExitPlanMode' && !more.error);
    }
  }
});

// ---- incremental transcript reads (#65) ----
function usageFixture(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-inc-'));
  try {
    const line = (id, u, model) => JSON.stringify({ type: 'assistant', message: { id, model: model || 'claude-haiku-5-5', usage: u } });
    fn({ dir, line, main: path.join(dir, 'sess.jsonl'), cache: path.join(dir, 'usage', 's.json'), sub: path.join(dir, 'sess', 'subagents') });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('incremental read equals a full read, with new and repeated messages (#65)', () => {
  usageFixture(({ line, main, cache, sub }) => {
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(main, line('m1', { input_tokens: 10, output_tokens: 5 }) + '\n');
    fs.writeFileSync(path.join(sub, 'agent-a.jsonl'), line('s1', { input_tokens: 100, output_tokens: 0 }) + '\n');
    assert.deepEqual(readUsage(main, cache), readUsage(main));
    assert.ok(fs.existsSync(cache), 'cache written');
    fs.appendFileSync(main, line('m2', { input_tokens: 7, output_tokens: 1 }) + '\n' + line('m1', { input_tokens: 20, output_tokens: 5 }) + '\n');
    fs.appendFileSync(path.join(sub, 'agent-a.jsonl'), line('s2', { input_tokens: 3, output_tokens: 3 }) + '\n');
    fs.writeFileSync(path.join(sub, 'agent-b.jsonl'), line('s3', { input_tokens: 1, output_tokens: 1 }) + '\n');
    assert.deepEqual(readUsage(main, cache), readUsage(main));
  });
});

test('a half-written last line is counted once it is complete (#65)', () => {
  usageFixture(({ line, main, cache }) => {
    const l1 = line('m1', { input_tokens: 10, output_tokens: 5 }), l2 = line('m2', { input_tokens: 7, output_tokens: 1 });
    fs.writeFileSync(main, l1 + '\n' + l2.slice(0, 30));
    assert.deepEqual(readUsage(main, cache), readUsage(main));
    assert.equal(JSON.parse(fs.readFileSync(cache, 'utf8')).files[main], Buffer.byteLength(l1) + 1, 'offset stops at the last newline');
    fs.appendFileSync(main, l2.slice(30) + '\n');
    const t = readUsage(main, cache);
    assert.deepEqual(t, readUsage(main));
    assert.equal(t.input, 17);
  });
});

test('a transcript rewritten shorter forces a full reread (#65)', () => {
  usageFixture(({ line, main, cache }) => {
    fs.writeFileSync(main, [1, 2, 3].map(i => line('m' + i, { input_tokens: 1000, output_tokens: 0 })).join('\n') + '\n');
    readUsage(main, cache);
    fs.writeFileSync(main, line('n1', { input_tokens: 5, output_tokens: 0 }) + '\n');
    const t = readUsage(main, cache);
    assert.deepEqual(t, readUsage(main));
    assert.equal(t.input, 5);
  });
});

test('a corrupt or foreign cache file is ignored and rebuilt (#65)', () => {
  usageFixture(({ line, main, cache }) => {
    fs.writeFileSync(main, line('m1', { input_tokens: 10, output_tokens: 5 }) + '\n');
    fs.mkdirSync(path.dirname(cache), { recursive: true });
    for (const junk of ['garbage', '{"v":2}', '{"v":1,"files":{"x":"a"},"msgs":5}', 'null']) {
      fs.writeFileSync(cache, junk);
      assert.deepEqual(readUsage(main, cache), readUsage(main), junk);
    }
  });
});

test('readUsage names the models with no price, only when there are some (#66)', () => {
  usageFixture(({ line, main }) => {
    fs.writeFileSync(main, line('m1', { input_tokens: 5, output_tokens: 5 }) + '\n');
    assert.equal('unpriced' in readUsage(main), false);
    const odd = ['zeta-model', 'alpha-model', 'm3', 'm4', 'm5', 'm6'];
    odd.forEach((m, i) => fs.appendFileSync(main, line('x' + i, { input_tokens: 1, output_tokens: 1 }, m) + '\n'));
    fs.appendFileSync(main, line('y', { input_tokens: 1, output_tokens: 1 }, 'alpha-model') + '\n');
    assert.deepEqual(readUsage(main).unpriced, ['alpha-model', 'm3', 'm4', 'm5', 'm6']);
  });
});

test('review: tools that wait on the operator still count as busy (#64)', () => {
  for (const name of ['AskUserQuestion', 'ExitPlanMode', 'Monitor']) {
    assert.equal(normalize({ ...base, hook_event_name: 'PreToolUse', tool_name: name, tool_use_id: 'tu', tool_input: {} }, 'activity').kind, 'tool_start', name);
  }
});

test('review: a cache with the right shape but bad values is rebuilt (#65)', () => {
  usageFixture(({ line, main, cache }) => {
    fs.writeFileSync(main, line('m1', { input_tokens: 10, output_tokens: 5 }) + '\n');
    for (const junk of ['{"v":1,"files":{},"msgs":{"x":5}}', '{"v":1,"files":{},"msgs":{"x":"abc"}}',
      JSON.stringify({ v: 1, files: { [main]: -1 }, msgs: {} }), JSON.stringify({ v: 1, files: { [main]: 1.5 }, msgs: {} })]) {
      fs.mkdirSync(path.dirname(cache), { recursive: true });
      fs.writeFileSync(cache, junk);
      assert.deepEqual(readUsage(main, cache), readUsage(main), junk);
    }
  });
});

test('#61: the loop note names who is looping and tells them to change course', () => {
  assert.equal(loopNote({ loop: { agent: 'main', text: 'x failed 3 times in a row' } }),
    'Cockpit: you are looping \u2014 x failed 3 times in a row. Stop repeating it: explain what is failing and try a different approach.');
  assert.match(loopNote({ loop: { agent: 'reviewer', text: 't' } }), /^Cockpit: reviewer is looping \u2014 t\. /);
  assert.equal(loopNote({ ok: true }), null);
  assert.equal(loopNote(null), null);
});

test('review: every --activity hook runs in the background (async or asyncRewake) (#61)', () => {
  const hooks = require('../mission-cockpit/hooks/hooks.json').hooks;
  for (const groups of Object.values(hooks)) for (const g of groups) for (const h of g.hooks)
    if (h.args[1] === '--activity') assert.ok(h.async === true || h.asyncRewake === true, JSON.stringify(h));
});

test('review: the loop note is written before the hook ends, not cut off by process.exit (#61)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../mission-cockpit/scripts/hook.js'), 'utf8');
  assert.doesNotMatch(src, /stderr\.write\(note[^;]*\);\s*process\.exit\(2\)/);
  assert.match(src, /process\.exitCode = 2/);
});

test('review: the skill names the note the main agent actually gets (#61)', () => {
  const skill = fs.readFileSync(path.join(__dirname, '../mission-cockpit/skills/cockpit/SKILL.md'), 'utf8');
  assert.match(skill, /Cockpit: you are looping/);
  assert.match(skill, /Cockpit: task #/, 'and the reminder');
});

test('Opus 5.6 and Sonnet 5.6 are priced', () => {
  assert.deepEqual(priceFor('claude-opus-5-6'), [4, 20, 0.20]);
  assert.deepEqual(priceFor('claude-sonnet-5-6'), [2, 10, 0.10]);
});
test('PowerShell commands carry the same fingerprint rule as Bash', () => {
  const e = normalize({ hook_event_name: 'PostToolUse', tool_name: 'PowerShell', tool_input: { command: 'npm  test' }, tool_use_id: 'x' }, 'activity');
  assert.match(e.fp, /^[0-9a-f]{8}$/);
});

test('a permission prompt keeps the asking agent when the Notification names one', () => {
  const n = { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'May I?' };
  assert.equal(normalize({ ...n, agent_id: 'a1' }, 'tasks').agent, 'a1');
  assert.equal(normalize(n, 'tasks').agent, undefined);
});

// ---- v1.16.0: an agent's own report ----
test('a report in a TaskUpdate is read from its metadata: masked, cut to length, anything else ignored', () => {
  const up = metadata => normalize({ hook_event_name: 'PostToolUse', tool_name: 'TaskUpdate', tool_input: { taskId: '4', metadata }, agent_id: 'ag1' }, 'tasks');
  const e = up({ report: 'Found it', progress: '3 of 5', concern: 'not in Safari', other: 'x' });
  assert.deepEqual([e.report, e.progress, e.concern, e.agent, 'other' in e], ['Found it', '3/5', 'not in Safari', 'ag1', false]);
  assert.equal(up({ progress: '0/5' }).progress, '0/5');
  for (const progress of [50, '6/5', '1/0', '-1/5', 'half', '1/1000']) assert.equal('progress' in up({ progress }), false, String(progress));
  assert.equal('report' in up({ report: { a: 1 } }), false);
  assert.equal('report' in up({ report: '   ' }), false);
  assert.equal(up({ concern: null }).concern, '');
  assert.equal('concern' in up({ concern: 7 }), false);
  assert.equal(up({ report: 'x'.repeat(300) }).report.length, 200);
  assert.equal(up({ concern: 'x'.repeat(300) }).concern.length, 160);
  assert.doesNotMatch(up({ report: 'y'.repeat(190) + ' password=hunter2hunter2' }).report, /hunter/);
  assert.doesNotMatch(up({ concern: 'token=hunter2hunter2' }).concern, /hunter/);
  for (const bad of ['nonsense', null, undefined, 3, ['report']]) assert.deepEqual([up(bad).id, 'report' in up(bad)], ['4', false]);
});

test('the reminder: what it says, on the loop note\'s route, and never with a loop note', () => {
  const text = 'task #4 has had no update for 12 minutes. Use TaskUpdate to set its status, and put one sentence on where you are in metadata.report. If it is finished, mark it completed.';
  const nudge = { id: '4', agent: 'main', min: 12 }, loop = { agent: 'main', text: 'x' };
  assert.equal(nudgeNote({ nudge }), 'Cockpit: ' + text);
  assert.match(nudgeNote({ nudge: { ...nudge, agent: 'backend-dev' } }), /^Cockpit: task #4 \(backend-dev\) has had no update/);
  assert.equal(nudgeNote({ ok: true }), null);
  assert.equal(nudgeNote(null), null);
  assert.equal(output({ loop, nudge }, 'activity', 'claude').stderr, loopNote({ loop }));
  assert.deepEqual(output({ nudge }, 'activity', 'claude'), { stdout: null, stderr: nudgeNote({ nudge }), exitCode: 2 });
  assert.equal(output({ nudge }, 'tasks', 'claude').stderr, null);
});
