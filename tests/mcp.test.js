'use strict';
// scripts/cli.js mcp: the read-only MCP server on stdio (#87).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const CLI = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'cli.js');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-mcp-'));
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-mcpproj-'));
const kids = [];
test.after(async () => {
  await Promise.all(kids.map(k => new Promise(res => { k.once('exit', res); k.kill(); }))); // Windows keeps a child's cwd locked until it exits
  for (const d of [DIR, PROJ]) fs.rmSync(d, { recursive: true, force: true });
});

// t is recent so the open task is not stalled; "b" waits on "a" (blocked), "c" is done.
const now = Date.now();
const events = [
  { kind: 'session_start', cwd: PROJ },
  { kind: 'prompt', text: 'build the thing' },
  { kind: 'task_create', id: 'a', subject: 'First step' },
  { kind: 'task_create', id: 'b', subject: 'Second step' },
  { kind: 'task_update', id: 'b', addBlockedBy: ['a'] },
  { kind: 'task_create', id: 'c', subject: 'Third step' },
  { kind: 'task_update', id: 'c', status: 'completed' }
].map((e, i) => Object.assign({ t: now - 10000 + i * 100 }, e));
fs.mkdirSync(path.join(DIR, 'sessions'), { recursive: true });
fs.writeFileSync(path.join(DIR, 'sessions', 'sess1.json'), JSON.stringify({ id: 'sess1', events }));

function server() {
  const p = spawn(process.execPath, [CLI, 'mcp'], { cwd: PROJ, env: { ...process.env, COCKPIT_DIR: DIR }, stdio: ['pipe', 'pipe', 'pipe'] });
  kids.push(p);
  const lines = [], waiters = [];
  readline.createInterface({ input: p.stdout }).on('line', l => { const w = waiters.shift(); if (w) w(l); else lines.push(l); });
  const next = () => new Promise((res, rej) => {
    if (lines.length) return res(lines.shift());
    const t = setTimeout(() => rej(new Error('no reply')), 5000);
    waiters.push(l => { clearTimeout(t); res(l); });
  });
  let id = 0;
  return {
    raw: s => p.stdin.write(s + '\n'),
    next: async () => JSON.parse(await next()),
    async rpc(method, params) { p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n'); return JSON.parse(await next()); },
    notify: (method, params) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'),
  };
}
const call = (s, name, args) => s.rpc('tools/call', { name, arguments: args || {} });

test('initialize echoes a supported protocolVersion and names the server', async () => {
  const s = server();
  const r = await s.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(r.result.protocolVersion, '2025-06-18');
  assert.deepEqual(r.result.capabilities, { tools: {} });
  assert.equal(r.result.serverInfo.name, 'mission-cockpit');
  const r2 = await s.rpc('initialize', { protocolVersion: '1999-01-01' });
  assert.match(r2.result.protocolVersion, /^20\d\d-\d\d-\d\d$/);
  assert.notEqual(r2.result.protocolVersion, '1999-01-01');
});

test('tools/list names the three read-only tools', async () => {
  const s = server();
  const r = await s.rpc('tools/list');
  assert.deepEqual(r.result.tools.map(t => t.name).sort(), ['cockpit_blocked_tasks', 'cockpit_mission_summary', 'cockpit_status']);
  for (const t of r.result.tools) {
    assert.equal(t.inputSchema.type, 'object');
    assert.equal(t.inputSchema.properties.sessionId.type, 'string');
    assert.equal(t.annotations.readOnlyHint, true);
  }
});

test('cockpit_status reports the current mission', async () => {
  const s = server();
  const r = await call(s, 'cockpit_status');
  assert.notEqual(r.result.isError, true);
  const text = r.result.content[0].text;
  assert.equal(r.result.content[0].type, 'text');
  assert.match(text, /1\/3|1 of 3/);
  assert.match(text, /build the thing|Mission 1/);
  assert.doesNotMatch(text, new RegExp(PROJ.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')));
});

test('cockpit_blocked_tasks lists blocked tasks with their recovery prompt', async () => {
  const s = server();
  const text = (await call(s, 'cockpit_blocked_tasks', { sessionId: 'sess1' })).result.content[0].text;
  assert.match(text, /Second step/);
  assert.match(text, /Task #b is blocked by #a/);
  assert.doesNotMatch(text, /Third step/);
});

test('cockpit_mission_summary returns the Markdown report; a bad mission is an error result', async () => {
  const s = server();
  const ok = await call(s, 'cockpit_mission_summary');
  assert.match(ok.result.content[0].text, /First step/);
  assert.match(ok.result.content[0].text, /\|/);
  const bad = await call(s, 'cockpit_mission_summary', { mission: 9 });
  assert.equal(bad.result.isError, true);
  assert.equal(bad.result.content[0].text.split('\n').length, 1);
  const gone = await call(s, 'cockpit_status', { sessionId: 'nope' });
  assert.equal(gone.result.isError, true);
});

test('unknown tool is -32602, unknown method is -32601, ping answers', async () => {
  const s = server();
  assert.equal((await call(s, 'rm_rf')).error.code, -32602);
  assert.equal((await s.rpc('resources/list')).error.code, -32601);
  assert.deepEqual((await s.rpc('ping')).result, {});
});

test('a notification gets no reply; a malformed line gets -32700 and the server keeps going', async () => {
  const s = server();
  s.notify('notifications/initialized');
  s.raw('{not json');
  const bad = await s.next(); // the first reply is the parse error, so the notification was silent
  assert.equal(bad.error.code, -32700);
  assert.equal(bad.id, null);
  assert.deepEqual((await s.rpc('ping')).result, {});
});
