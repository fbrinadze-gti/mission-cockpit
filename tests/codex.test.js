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
