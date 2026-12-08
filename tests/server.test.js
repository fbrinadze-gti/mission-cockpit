'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 47000 + Math.floor(Math.random() * 900);
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-test-'));
const env = { ...process.env, COCKPIT_PORT: String(PORT), COCKPIT_DIR: DIR, COCKPIT_NO_BROWSER: '1' };
const SERVER = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'server.js');
const HOOK = path.join(__dirname, '..', 'mission-cockpit', 'scripts', 'hook.js');

function req(method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), ...headers } }, res => {
      let d = ''; res.on('data', c => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject); r.end(data);
  });
}
function hook(payload, mode = '--tasks') {
  return new Promise(resolve => {
    const c = spawn(process.execPath, [HOOK, mode], { env });
    let out = ''; c.stdout.on('data', d => (out += d));
    c.on('close', code => resolve({ code, out }));
    c.stdin.end(JSON.stringify(payload));
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

let server;
test.before(async () => {
  server = spawn(process.execPath, [SERVER], { env, stdio: 'ignore' });
  for (let i = 0; i < 40; i++) { try { await req('GET', '/api/health'); return; } catch (_) { await sleep(100); } }
  throw new Error('server did not start');
});
test.after(() => { server && server.kill(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('health and page are served', async () => {
  const h = JSON.parse((await req('GET', '/api/health')).body);
  assert.equal(h.app, 'mission-cockpit');
  assert.match((await req('GET', '/s/abc')).body, /<title>Mission Cockpit<\/title>/);
  assert.match((await req('GET', '/s/core.js')).body, /CockpitCore/);
});

test('events without the x-cockpit header are refused', async () => {
  const r = await req('POST', '/api/event', { sid: 'x', kind: 'prompt', text: 'hi' });
  assert.equal(r.status, 403);
});

test('requests for another Host are refused (DNS rebinding)', async () => {
  assert.equal((await req('GET', '/api/sessions', null, { host: 'evil.example:' + PORT })).status, 421);
  assert.equal((await req('POST', '/api/event', { sid: 'x', kind: 'prompt', text: 'hi' }, { host: 'evil.example', 'x-cockpit': '1' })).status, 421);
  assert.equal((await req('GET', '/api/health', null, { host: 'localhost:' + PORT })).status, 200);
});

test('unknown event kinds are refused and nested fields dropped', async () => {
  const h = { 'x-cockpit': '1' };
  assert.equal(JSON.parse((await req('POST', '/api/event', { sid: 'k', kind: 'evil', text: 'x' }, h)).body).ok, false);
  assert.equal(JSON.parse((await req('POST', '/api/event', { sid: 'k', kind: 'prompt', text: 'ok', extra: { a: 1 } }, h)).body).ok, true);
  const s = await new Promise(resolve => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/api/s/k/stream' }, res => {
      let d = ''; res.on('data', c => { d += c; const m = /event: init\ndata: (.*)\n/.exec(d); if (m) { res.destroy(); resolve(JSON.parse(m[1])); } });
    });
  });
  assert.equal(s.events.length, 1);
  assert.equal(s.events[0].extra, undefined);
});

test('the hook sends nothing to a port held by another program', async () => {
  const seen = [];
  const other = http.createServer((q, r) => { seen.push(q.method + ' ' + q.url); r.end('{"app":"something-else"}'); });
  await new Promise(r => other.listen(0, '127.0.0.1', r));
  const c = spawn(process.execPath, [HOOK, '--tasks'], { env: { ...env, COCKPIT_PORT: String(other.address().port) } });
  const code = await new Promise(r => { c.on('close', r); c.stdin.end(JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: 'secret plan' })); });
  other.close();
  assert.equal(code, 0);
  assert.deepEqual(seen, ['GET /api/health']);
});

test('hooks feed a session end to end and report the page opening once', async () => {
  const sid = 'e2e-' + Date.now();
  assert.equal((await hook({ session_id: sid, cwd: '/tmp/proj', hook_event_name: 'SessionStart' })).code, 0);
  await hook({ session_id: sid, cwd: '/tmp/proj', hook_event_name: 'UserPromptSubmit', prompt: 'Add CSV export' });
  const first = await hook({ session_id: sid, cwd: '/tmp/proj', hook_event_name: 'PostToolUse', tool_name: 'TaskCreate', tool_input: { subject: 'One' }, tool_response: 'Task #1 created' });
  const second = await hook({ session_id: sid, cwd: '/tmp/proj', hook_event_name: 'PostToolUse', tool_name: 'TaskCreate', tool_input: { subject: 'Two' }, tool_response: 'Task #2 created' });
  // COCKPIT_NO_BROWSER means "opened" stays false; the hook must still exit cleanly and quietly.
  assert.equal(first.code, 0); assert.equal(second.out, '');
  await hook({ session_id: sid, cwd: '/tmp/proj', hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: '/tmp/proj/a.js' } }, '--activity');
  const list = JSON.parse((await req('GET', '/api/sessions')).body);
  const s = list.find(x => x.id === sid);
  assert.ok(s, 'session listed');
  assert.equal(s.total, 2);
  assert.equal(s.tools, 1);
  assert.equal(s.label, 'Add CSV export');
  assert.equal(s.project, 'proj');
});

test('a hook with bad input never fails Claude', async () => {
  const c = spawn(process.execPath, [HOOK, '--tasks'], { env });
  const code = await new Promise(r => { c.on('close', r); c.stdin.end('not json'); });
  assert.equal(code, 0);
});

test('sessions are saved to disk', async () => {
  await sleep(1300);
  assert.ok(fs.readdirSync(path.join(DIR, 'sessions')).some(f => f.startsWith('e2e-')));
});
