'use strict';
// scripts/ask.js (v1.13.0): what the hook hands Claude Code, then the real hook against a real server on a free port.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { setTimeout: sleep } = require('timers/promises');
const cfg = require('../mission-cockpit/scripts/config');
const { build, noteText, parentGone } = require('../mission-cockpit/scripts/ask.js');

const q = { tool_name: 'AskUserQuestion', tool_input: { questions: [
  { question: 'Drink?', options: [{ label: 'Tea' }, { label: 'Coffee' }], multiSelect: false },
  { question: 'Snacks?', options: [{ label: 'Nuts' }, { label: 'Fruit' }], multiSelect: true }] } };
const plan = text => ({ tool_name: 'ExitPlanMode', tool_input: { plan: text, planFilePath: '/x.md' } });

test('an answer becomes an allow with the original input plus answers', () => {
  const d = build(q, { kind: 'answer', picks: [{ options: [1] }, { options: [0, 1] }] }).hookSpecificOutput;
  assert.equal(d.hookEventName, 'PermissionRequest');
  assert.equal(d.decision.behavior, 'allow');
  assert.deepEqual(d.decision.updatedInput, { ...q.tool_input, answers: { 'Drink?': 'Coffee', 'Snacks?': 'Nuts, Fruit' } });
  const own = build(q, { kind: 'answer', picks: [{ options: [], text: 'Water' }, { options: [1], text: 'Figs' }] });
  assert.deepEqual(own.hookSpecificOutput.decision.updatedInput.answers, { 'Drink?': 'Water', 'Snacks?': 'Fruit, Figs' });
});

test('approve returns the plan input unchanged; send back denies with the comment', () => {
  const p = plan('# A');
  assert.deepEqual(build(p, { kind: 'approve' }).hookSpecificOutput.decision, { behavior: 'allow', updatedInput: p.tool_input });
  const d = build(p, { kind: 'sendback', text: 'Use B' }).hookSpecificOutput.decision;
  assert.deepEqual(d, { behavior: 'deny', message: 'The user reviewed this plan in Mission Cockpit and sent it back:\nUse B' });
});

test('released, an unknown reply, or an approve for a question prints nothing', () => {
  for (const r of [{ kind: 'released' }, { kind: 'approve' }, { kind: 'sendback', text: 'x' }, { kind: 'later' }, { ok: false, error: 'x' }, {}, null,
    { kind: 'answer' }, { kind: 'answer', picks: [{ options: [0] }] }, { kind: 'answer', picks: [{ options: [9] }, { options: [0] }] },
    { kind: 'answer', picks: [{ options: [] }, { options: [0] }] }]) assert.equal(build(q, r), null, JSON.stringify(r));
  assert.equal(build(plan('# A'), { kind: 'answer', picks: [] }), null);
  assert.equal(build(plan('# A'), { kind: 'sendback' }), null);
  assert.equal(build({ tool_name: 'Bash', tool_input: { command: 'ls' } }, { kind: 'approve' }), null, 'never a shell permission');
});

test('a note says who sent it, and about which task when there is one', () => {
  assert.equal(noteText([{ text: 'Use B', task: '3' }, { text: 'Hurry', task: null }]),
    'Note from the user, sent from Mission Cockpit about task #3:\nUse B\n\nNote from the user, sent from Mission Cockpit:\nHurry');
  for (const none of [[], undefined]) assert.equal(noteText(none), '');
});

test('the hook can tell that the Claude Code it belongs to has gone', () => {
  assert.equal(parentGone(process.ppid), false);
  assert.equal(parentGone(spawnSync(process.execPath, ['-e', '']).pid), true);
});

/* ---------- the real hook ---------- */
const PORT = 43000 + Math.floor(Math.random() * 900);
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-ask-'));
const env = { ...process.env, COCKPIT_PORT: String(PORT), COCKPIT_DIR: DIR, COCKPIT_NO_BROWSER: '1' };
delete env.COCKPIT_DISABLE;
const SCRIPTS = path.join(__dirname, '..', 'mission-cockpit', 'scripts');
let T, S; // the token and sending key headers
const hooks = new Set();

function req(method, p, body, headers = {}, port = PORT) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const r = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: { 'content-length': Buffer.byteLength(data), ...headers } }, res => {
      let d = ''; res.setEncoding('utf8'); res.on('data', c => (d += c)); res.on('end', () => resolve(d.startsWith('{') ? JSON.parse(d) : d));
    });
    r.on('error', reject); r.end(data);
  });
}
async function until(fn, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) { const v = await fn(); if (v) return v; }
  throw new Error('condition not met');
}
const up = () => until(() => req('GET', '/api/health').then(h => h.pid, () => null));
async function start() {
  spawn(process.execPath, [path.join(SCRIPTS, 'server.js')], { env, stdio: 'ignore' });
  await up();
  const token = fs.readFileSync(path.join(DIR, 'token'), 'utf8');
  T = { 'x-cockpit': token }; S = { 'x-cockpit-send': cfg.proof(token, 'send') };
}
async function stop() {
  await req('POST', '/api/shutdown', null, T);
  await until(() => req('GET', '/api/health').then(() => false, () => true));
}
// Runs a hook; the promise gives its exit code and everything it printed.
function hook(input, { args = [], script = 'ask.js', more = {} } = {}) {
  const c = spawn(process.execPath, [path.join(SCRIPTS, script), ...args], { env: { ...env, ...more } });
  hooks.add(c);
  let out = '', err = '';
  c.stdout.on('data', d => (out += d)); c.stderr.on('data', d => (err += d));
  c.stdin.end(typeof input === 'string' ? input : JSON.stringify({ cwd: DIR, ...input }));
  return new Promise(resolve => c.on('close', code => { hooks.delete(c); resolve({ code, out, err }); }));
}
const QUIET = { code: 0, out: '', err: '' };
const event = ev => req('POST', '/api/event', { t: Date.now(), ...ev }, T);
const cardOf = (sid, not) => until(async () => (await req('GET', '/api/replies', null, S)).cards.find(c => c.sid === sid && c.id !== not));
const reply = (id, r) => req('POST', '/api/reply', { id, reply: r }, S);
const decision = r => JSON.parse(r.out).hookSpecificOutput.decision;
const settled = (sid, tool, more) => hook({ session_id: sid, hook_event_name: 'PostToolUse', tool_name: tool, tool_use_id: 'u', ...more }, { script: 'hook.js', args: ['--activity'] });
// The session's saved plan events, once there are n of them.
const planLog = (sid, n) => until(() => {
  try {
    const e = JSON.parse(fs.readFileSync(path.join(DIR, 'sessions', sid + '.json'), 'utf8')).events.filter(x => x.kind === 'plan');
    return e.length >= n && e.map(x => { assert.deepEqual(Object.keys(x).sort(), ['decision', 'kind', 'sid', 't', 'version']); return x.version + ' ' + x.decision; });
  } catch (e) { if (e.code === 'ERR_ASSERTION') throw e; return null; }
});

test.before(start);
test.after(async () => {
  for (const c of hooks) c.kill();
  await stop();
  fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('a page answer comes out of the hook as Claude Code expects it', async () => {
  const run = hook({ session_id: 'a', ...q });
  const card = await cardOf('a');
  await reply(card.id, { kind: 'answer', picks: [{ options: [0] }, { options: [1] }] });
  const r = await run;
  assert.deepEqual([r.code, r.err], [0, '']);
  assert.deepEqual(decision(r).updatedInput, { ...q.tool_input, answers: { 'Drink?': 'Tea', 'Snacks?': 'Fruit' } });
});

test('the hook exits when the terminal answers first', async () => {
  const run = hook({ session_id: 'b', ...q });
  await cardOf('b');
  await settled('b', 'AskUserQuestion', { tool_input: q.tool_input });
  assert.deepEqual(await run, QUIET);
});

test('a wrong token, bad input or COCKPIT_DISABLE=1 exits 0 with no output', async () => {
  const ask = { session_id: 'c', ...q };
  assert.deepEqual(await hook(ask, { more: { COCKPIT_DISABLE: '1' } }), QUIET);
  for (const bad of ['', 'nope', 'null', '{}', JSON.stringify({ session_id: 'c', tool_name: 'Bash', tool_input: { command: 'ls' } }),
    JSON.stringify({ session_id: 'c', tool_name: 'AskUserQuestion', tool_input: { questions: 5 } })]) assert.deepEqual(await hook(bad), QUIET, bad);
  const other = fs.mkdtempSync(path.join(DIR, 'other-'));
  fs.writeFileSync(path.join(other, 'token'), 'f'.repeat(64));
  assert.deepEqual(await hook(ask, { more: { COCKPIT_DIR: other } }), QUIET);
  assert.ok(!(await req('GET', '/api/replies', null, S)).cards.some(c => c.sid === 'c'));
});

test('no server: one is started for the question; if it cannot start, the hook exits 0 with no output', async () => {
  const port = PORT + 1000, dir = path.join(DIR, 'fresh'), file = path.join(DIR, 'a-file');
  fs.writeFileSync(file, '');
  assert.deepEqual(await hook({ session_id: 'd', ...q }, { more: { COCKPIT_PORT: String(port), COCKPIT_DIR: file } }), QUIET);
  const run = hook({ session_id: 'd', ...q }, { more: { COCKPIT_PORT: String(port), COCKPIT_DIR: dir } });
  const token = await until(() => { try { return fs.readFileSync(path.join(dir, 'token'), 'utf8'); } catch (_) { return null; } });
  try {
    const { cards: [card] } = await until(async () => { const r = await req('GET', '/api/replies', null, { 'x-cockpit-send': cfg.proof(token, 'send') }, port); return r.cards.length && r; });
    assert.equal(card.sid, 'd');
    await req('POST', '/api/event', { sid: 'd', kind: 'session_end', t: Date.now() }, { 'x-cockpit': token }, port);
    assert.deepEqual(await run, QUIET);
  } finally { await req('POST', '/api/shutdown', null, { 'x-cockpit': token }, port); }
});

test('a server restart during a question brings the card back', async () => {
  const run = hook({ session_id: 'e', ...plan('# Restart') });
  const first = await cardOf('e');
  assert.equal(first.version, 1);
  await stop(); await start();
  const again = await cardOf('e', first.id);
  assert.equal(again.version, 1);
  await reply(again.id, { kind: 'approve' });
  assert.deepEqual(decision(await run), { behavior: 'allow', updatedInput: plan('# Restart').tool_input });
  assert.deepEqual(await planLog('e', 2), ['1 shown', '1 approved'], 'shown once');
});

test('stopping the cockpit during a question does not start it again', async () => {
  const run = hook({ session_id: 'f', ...q });
  await cardOf('f');
  await stop();
  try {
    assert.deepEqual(await run, QUIET);
    await sleep(500);
    await assert.rejects(req('GET', '/api/health'), { code: 'ECONNREFUSED' });
  } finally { await start(); }
});

test('plan versions: sent back, revised, approved in the terminal; no text in the log', async () => {
  let run = hook({ session_id: 'g', ...plan('# zebra one') });
  let card = await cardOf('g');
  await reply(card.id, { kind: 'sendback', text: 'Use B' });
  assert.match(decision(await run).message, /Use B/);
  // The same text again is still version 1, and is not shown twice.
  run = hook({ session_id: 'g', ...plan('# zebra one') });
  card = await cardOf('g', card.id);
  assert.equal(card.version, 1);
  await reply(card.id, { kind: 'sendback', text: 'Really' }); await run;
  run = hook({ session_id: 'g', ...plan('# zebra two') });
  card = await cardOf('g', card.id);
  assert.equal(card.version, 2);
  await settled('g', 'ExitPlanMode', plan('# zebra two'));
  assert.deepEqual(await run, QUIET);
  // Another success with no plan shown since says nothing more.
  await settled('g', 'ExitPlanMode', plan('# zebra two'));
  await sleep(1200); // past the save delay
  assert.deepEqual(await planLog('g', 5), ['1 shown', '1 sentback', '1 sentback', '2 shown', '2 approved']);
  assert.doesNotMatch(fs.readFileSync(path.join(DIR, 'sessions', 'g.json'), 'utf8'), /zebra/);
  assert.deepEqual(await req('GET', '/api/s/g/plans', null, S), JSON.stringify([{ version: 1, text: '# zebra one' }, { version: 2, text: '# zebra two' }]));
});

test('a plan answered in the terminal: released then approved counts, a failed call does not', async () => {
  for (const [sid, ok, want] of [['h', true, ['1 shown', '1 approved']], ['i', false, ['1 shown']]]) {
    const run = hook({ session_id: sid, ...plan('# P') });
    await reply((await cardOf(sid)).id, { kind: 'released' });
    assert.deepEqual(await run, QUIET);
    await settled(sid, 'ExitPlanMode', { ...plan('# P'), ...(!ok && { hook_event_name: 'PostToolUseFailure', error: 'no' }) });
    await sleep(1200); // past the save delay
    assert.deepEqual(await planLog(sid, want.length), want);
  }
});

test('--notes exits at once with no output when cfg.dir/answering is missing', async () => {
  // Nothing listens on this port and no server gets started, so nothing went over the network.
  const dir = path.join(DIR, 'unpaired');
  assert.deepEqual(await hook({ session_id: 'n', hook_event_name: 'Stop' }, { args: ['--notes'], more: { COCKPIT_PORT: String(PORT + 1500), COCKPIT_DIR: dir } }), QUIET);
  assert.ok(!fs.existsSync(dir));
});

test('--notes prints the note on stderr and exits 2; the end of the session lets it go', async () => {
  fs.writeFileSync(path.join(DIR, 'answering'), '');
  await event({ sid: 'n', kind: 'session_start' });
  let run = hook({ session_id: 'n', hook_event_name: 'Stop' }, { args: ['--notes'] });
  await req('POST', '/api/note', { sid: 'n', task: '3', text: 'Use B' }, S);
  assert.deepEqual(await run, { code: 2, out: '', err: 'Note from the user, sent from Mission Cockpit about task #3:\nUse B\n' });
  run = hook({ session_id: 'n', hook_event_name: 'Stop' }, { args: ['--notes'] });
  await sleep(1000);
  assert.equal(hooks.size, 1, 'still waiting');
  await event({ sid: 'n', kind: 'session_end' });
  assert.deepEqual(await run, QUIET);
});
