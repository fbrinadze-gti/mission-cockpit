'use strict';
// Pairing, open cards and notes (v1.13.0): the store on a fake clock, then the routes on a real server.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const freePort = require('./fixtures/port.js');
const { spawn } = require('child_process');
const { setTimeout: sleep } = require('timers/promises');
const Replies = require('../mission-cockpit/scripts/replies.js');
const cfg = require('../mission-cockpit/scripts/config');

const QUESTION = { questions: [
  { question: 'Drink zebra-one?', header: 'Drink', options: [{ label: 'Tea zebra-two', description: 'hot' }, { label: 'Coffee' }], multiSelect: false },
  { question: 'Snacks?', options: [{ label: 'Nuts' }, { label: 'Fruit' }], multiSelect: true }] };
const PLAN = { plan: '# Plan zebra-three', planFilePath: '/zebra-four.md' };
const TEA = { kind: 'answer', picks: [{ options: [0] }, { options: [0, 1] }] };

function setup() {
  const clock = { t: 1e6 };
  let changes = 0;
  const r = Replies.create({ now: () => clock.t, onChange: () => { changes++; } });
  return { r, clock, changes: () => changes, ask: (o = {}) => r.ask({ sid: 's', tool: 'AskUserQuestion', input: QUESTION, ...o }) };
}
const other = code => String((Number(code) + 1) % 1e6).padStart(6, '0');
// The value of a promise that should be settled by now, else 'open'.
const nowOr = p => Promise.race([p, sleep(20, 'open')]);

test('a code works once, expires after 2 minutes, and a wrong code grants nothing', () => {
  const { r, clock } = setup();
  const a = r.pairStart();
  assert.match(a.code, /^\d{6}$/);
  assert.match(a.ticket, /^[0-9a-f]{64}$/);
  for (const bad of [other(a.code), '', undefined, a.ticket]) assert.equal(r.pairConfirm(bad), false);
  assert.equal(r.pairPoll(a.ticket), 'waiting');
  const b = r.pairStart();
  assert.equal(r.pairConfirm(b.code), true);
  assert.equal(r.pairConfirm(b.code), false, 'used');
  const c = r.pairStart();
  clock.t += 2 * 60e3 - 1;
  assert.equal(r.pairPoll(c.ticket), 'waiting');
  clock.t += 1;
  assert.equal(r.pairPoll(c.ticket), 'expired');
  assert.equal(r.pairConfirm(c.code), false);
});

test('five wrong codes drop every open code, and at most 5 are open', () => {
  const { r } = setup();
  const open = Array.from({ length: 5 }, () => r.pairStart());
  const wrong = () => { let c = '000000'; while (open.some(o => o.code === c)) c = other(c); return c; };
  for (let i = 0; i < 4; i++) r.pairConfirm(wrong());
  assert.ok(open.every(o => r.pairPoll(o.ticket) === 'waiting'));
  r.pairConfirm(wrong());
  assert.ok(open.every(o => r.pairPoll(o.ticket) === 'expired'));
  const six = Array.from({ length: 6 }, () => r.pairStart());
  assert.deepEqual(six.map(o => r.pairPoll(o.ticket)), ['expired', ...Array(5).fill('waiting')]);
});

test('the sending key is returned once per ticket', () => {
  const { r } = setup();
  const a = r.pairStart(), b = r.pairStart();
  r.pairConfirm(a.code);
  assert.equal(r.pairPoll(a.ticket), 'granted');
  assert.equal(r.pairPoll(a.ticket), 'expired');
  assert.equal(r.pairPoll(b.ticket), 'waiting');
  assert.equal(r.pairPoll(undefined), 'expired');
});

test('two sessions asking at once each get their own answer', async () => {
  const { r, ask } = setup();
  const a = ask({ sid: 'one' }), b = ask({ sid: 'two' });
  assert.equal(r.reply(b.id, { kind: 'answer', picks: [{ options: [], text: 'Water' }, { options: [1] }] }), 'ok');
  assert.deepEqual(r.pending().map(c => c.sid), ['one']);
  assert.equal(r.reply(a.id, TEA), 'ok');
  assert.deepEqual(await a.done, { kind: 'answer', picks: [{ options: [0], text: '' }, { options: [0, 1], text: '' }] });
  assert.deepEqual(await b.done, { kind: 'answer', picks: [{ options: [], text: 'Water' }, { options: [1], text: '' }] });
});

test('an agent and its parent asking at once each get their own answer', async () => {
  const { r, ask } = setup();
  const main = ask(), child = ask({ agent: 'a1', tool: 'ExitPlanMode', input: PLAN });
  assert.equal(r.reply(child.id, { kind: 'sendback', text: 'Use B', extra: 1 }), 'ok');
  assert.deepEqual(await child.done, { kind: 'sendback', text: 'Use B' });
  assert.equal(await nowOr(main.done), 'open');
  const again = ask({ agent: 'a1' });
  r.settle({ sid: 's', kind: 'tool', name: 'AskUserQuestion', agent: 'a1' });
  assert.deepEqual(await again.done, { kind: 'released' });
  assert.equal(await nowOr(main.done), 'open');
  assert.equal(r.reply(main.id, TEA), 'ok');
});

test('a card is withdrawn when its tool settles, on a prompt, on stop and on session end; a Read by the same agent does not withdraw it', async () => {
  const { r, clock, ask } = setup();
  for (const ev of [{ kind: 'tool', name: 'AskUserQuestion', agent: null }, { kind: 'prompt' }, { kind: 'stop' }, { kind: 'session_end' }]) {
    const c = ask();
    for (const no of [{ kind: 'tool', name: 'Read', agent: null }, { kind: 'tool', name: 'ExitPlanMode' }, { kind: 'tool', name: 'AskUserQuestion', agent: 'a1' },
      { kind: 'waiting' }, { kind: 'usage' }, { kind: 'stop', t: clock.t - 1 }]) r.settle({ sid: 's', ...no });
    r.settle({ ...ev, sid: 'someone-else' });
    assert.equal(r.pending().length, 1, ev.kind);
    r.settle({ ...ev, sid: 's' });
    assert.deepEqual(await nowOr(c.done), { kind: 'released' }, ev.kind);
    assert.equal(r.pending().length, 0);
  }
  const child = ask({ agent: 'a1' });
  r.settle({ sid: 's', kind: 'agent_stop', agent_id: 'a1' });
  assert.deepEqual(await nowOr(child.done), { kind: 'released' });
});

test('a newer prompt from the same agent and tool releases the older card', async () => {
  const { r, ask } = setup();
  const a = ask(), plan = ask({ tool: 'ExitPlanMode', input: PLAN }), child = ask({ agent: 'a1' }), b = ask();
  assert.deepEqual(await nowOr(a.done), { kind: 'released' });
  assert.deepEqual(r.pending().map(c => c.id), [plan.id, child.id, b.id]);
});

test('questions that share their text never become a card: the answer could not tell them apart', () => {
  const { ask } = setup();
  assert.throws(() => ask({ input: { questions: [QUESTION.questions[0], QUESTION.questions[0]] } }), /not a question/);
});

test('what the user types reaches Claude without control characters', async () => {
  const { r, ask } = setup();
  const typed = 'a\u001b[31mb\u0000\u0007\u007f\u009bc\r\nd\re\tf\u2028g\u2029h', clean = 'a[31mbc\nd\ne\tf\ng\nh';
  r.addNote({ sid: 's', text: typed });
  assert.equal(r.notes('s')[0].text, clean);
  const plan = ask({ tool: 'ExitPlanMode', input: PLAN }), q = ask();
  r.reply(plan.id, { kind: 'sendback', text: typed });
  assert.deepEqual(await plan.done, { kind: 'sendback', text: clean });
  r.reply(q.id, { kind: 'answer', picks: [{ options: [], text: typed }, { options: [0] }] });
  assert.equal((await q.done).picks[0].text, clean);
  assert.throws(() => r.addNote({ sid: 's', text: '\u001b\u0000' }), /a note needs/);
  assert.equal(r.reply(ask({ tool: 'ExitPlanMode', input: PLAN }).id, { kind: 'sendback', text: '\u0007' }), 'invalid');
});

test('a reply to a withdrawn card is "gone"', () => {
  const { r, ask } = setup();
  const c = ask();
  r.settle({ sid: 's', kind: 'stop' });
  assert.equal(r.reply(c.id, TEA), 'gone');
  assert.equal(r.reply(undefined, undefined), 'gone');
});

test('an option index out of range, two picks on a single-choice question, or text over 4,000 characters is "invalid"', () => {
  const { r, ask } = setup();
  const q = ask(), p = ask({ tool: 'ExitPlanMode', input: PLAN });
  const picks = (a, b = { options: [0] }) => ({ kind: 'answer', picks: [a, b] });
  for (const bad of [picks({ options: [2] }), picks({ options: [-1] }), picks({ options: [0.5] }), picks({ options: ['0'] }), picks({ options: [0, 1] }),
    picks({ options: [0], text: 'and more' }), picks({ options: [], text: 'x'.repeat(4001) }), picks({ options: [] }), picks({ options: [], text: '  ' }),
    picks({ options: [0] }, { options: [1, 1] }), picks({ options: [0] }, null), picks({ options: 0 }), picks({ options: [], text: 7 }),
    { kind: 'answer', picks: [{ options: [0] }] }, { kind: 'answer' }, { kind: 'approve' }, { kind: 'sendback', text: 'x' }, { kind: 'allow' }, null, 'answer']) {
    assert.equal(r.reply(q.id, bad), 'invalid', JSON.stringify(bad).slice(0, 80));
  }
  for (const bad of [TEA, { kind: 'sendback' }, { kind: 'sendback', text: ' ' }, { kind: 'sendback', text: 'x'.repeat(4001) }]) assert.equal(r.reply(p.id, bad), 'invalid');
  assert.equal(r.pending().length, 2, 'an invalid reply leaves the card open');
  assert.equal(r.reply(q.id, picks({ options: [], text: 'x'.repeat(4000) })), 'ok');
  assert.equal(r.reply(p.id, { kind: 'approve' }), 'ok');
});

test('only a question or a plan can become a card, 20 per session', () => {
  const { r, ask } = setup();
  for (const bad of [{ tool: 'Bash', input: { command: 'rm' } }, { tool: 'Bash' }, { tool: 'constructor' }, { tool: undefined }, { input: null }, { input: { questions: [] } },
    { input: { questions: [{ question: 'x' }] } }, { input: { questions: [{ question: 'x', options: [{}] }] } }, { tool: 'ExitPlanMode' }, { sid: '' }, { sid: 5 }, { agent: 5 }]) {
    assert.throws(() => ask(bad), /not a question or a plan/, JSON.stringify(bad));
  }
  assert.equal(r.pending().length, 0);
  for (let i = 0; i < 20; i++) ask({ agent: 'a' + i });
  assert.throws(() => ask(), /too many/);
  ask({ agent: 'a0' }); // takes the place of its own older card
  ask({ sid: 'other' });
});

test('a newer notes waiter for the same session releases the older one with no notes', async () => {
  const { r } = setup();
  const a = r.waitNotes('s'), b = r.waitNotes('s'), c = r.waitNotes('t');
  assert.deepEqual(await a, []);
  r.addNote({ sid: 's', text: 'hi' });
  assert.deepEqual((await b).map(n => n.text), ['hi']);
  assert.equal(await nowOr(c), 'open');
  r.settle({ sid: 't', kind: 'session_end' });
  assert.deepEqual(await nowOr(c), [], 'a session that ends lets its waiter go');
});

test("a note is queued, then sent when a waiter takes it, then picked at the session's next event", async () => {
  const { r, clock } = setup();
  const state = () => r.notes('s').map(n => n.state).join();
  const id = r.addNote({ sid: 's', task: 3, text: 'Use the old API' });
  r.settle({ sid: 's', kind: 'tool', name: 'Read' });
  assert.equal(state(), 'queued');
  assert.deepEqual(await r.waitNotes('s'), [{ id, text: 'Use the old API', task: '3' }]);
  assert.equal(state(), 'sent');
  // The turn that just ended still reports: none of this shows Claude read the note.
  clock.t += 100;
  for (const ev of [{ kind: 'stop' }, { kind: 'usage' }, { kind: 'waiting' }, { kind: 'session_start' }, { kind: 'tool', name: 'Read', agent: 'a1' }, { kind: 'agent_stop', agent_id: 'a1' },
    { kind: 'tool', name: 'Read', t: clock.t - 200 }]) r.settle({ sid: 's', ...ev });
  r.settle({ sid: 'other', kind: 'tool', name: 'Read' });
  assert.equal(state(), 'sent');
  // A call that was already running at the hand-over: only its end is seen, so it proves nothing.
  for (const ev of [{ kind: 'tool', name: 'Bash', id: 'old' }, { kind: 'agent_result' }]) r.settle({ sid: 's', ...ev });
  assert.equal(state(), 'sent');
  r.settle({ sid: 's', kind: 'tool_start', id: 'new', agent: null });
  assert.equal(state(), 'picked');
  r.addNote({ sid: 's', text: 'two' }); await r.waitNotes('s');
  clock.t += 5000;
  r.settle({ sid: 's', kind: 'stop' }); // a later turn that only talked
  assert.equal(state(), 'picked,picked');
});

test('a card does not open when its tool settled just before the ask arrived', async () => {
  const { r, clock, ask } = setup();
  const settled = (o = {}) => r.settle({ sid: 's', kind: 'tool', name: 'AskUserQuestion', agent: null, ...o });
  settled();
  const late = ask();
  assert.deepEqual(await nowOr(late.done), { kind: 'released' });
  assert.equal(r.pending().length, 0);
  assert.equal(await nowOr(ask().done), 'open', 'that settle is spent');
  settled({ t: clock.t - 5 }); // the ask was handled first, but the answer is older
  assert.equal(r.pending().length, 0);
  // The end of a prompt that had its card says nothing about the next prompt.
  const a = ask();
  r.reply(a.id, TEA);
  settled();
  const b = ask();
  assert.equal(await nowOr(b.done), 'open');
  settled({ t: clock.t - 5 });
  settled({ sid: 'x' }); settled({ sid: 'y', agent: 'a1' });
  assert.equal(await nowOr(ask({ sid: 'y' }).done), 'open', 'another agent');
  assert.equal(await nowOr(ask({ sid: 'x', tool: 'ExitPlanMode', input: PLAN }).done), 'open', 'another tool');
  clock.t += 10e3;
  assert.equal(await nowOr(ask({ sid: 'x' }).done), 'open', 'long ago');
});

test('a session that ends takes its notes with it', () => {
  const { r } = setup();
  r.addNote({ sid: 's', text: 'a' }); r.addNote({ sid: 't', text: 'b' });
  r.settle({ sid: 's', kind: 'session_end' });
  assert.deepEqual(Object.keys(r.allNotes()), ['t']);
});

test('a note whose waiter dropped before delivery stays queued', async () => {
  const { r } = setup();
  const a = new AbortController(), b = new AbortController();
  const first = r.waitNotes('s', a.signal);
  a.abort();
  assert.deepEqual(await nowOr(first), []);
  r.addNote({ sid: 's', text: 'hi' });
  assert.equal(r.notes('s')[0].state, 'queued');
  await r.waitNotes('s', b.signal); // taken, but the connection drops while it is written
  b.abort();
  assert.equal(r.notes('s')[0].state, 'queued');
  assert.equal((await nowOr(r.waitNotes('s'))).length, 1);
});

test('a note is at most 2,000 characters, and 20 may be queued', () => {
  const { r } = setup();
  for (const bad of ['', ' ', 5, undefined, 'x'.repeat(2001)]) assert.throws(() => r.addNote({ sid: 's', text: bad }), /2000/);
  assert.throws(() => r.addNote({ sid: 's', text: 'x', task: '3\nrun this' }), /bad task/);
  for (let i = 0; i < 20; i++) r.addNote({ sid: 's', text: 'x'.repeat(2000) });
  assert.throws(() => r.addNote({ sid: 's', text: 'x' }), /too many/);
});

test('a held request keeps the server up only for a live session, and for a day at most', () => {
  const { r, clock, ask } = setup();
  assert.equal(r.held(() => true), false);
  r.waitNotes('s');
  assert.equal(r.held(() => true), true);
  assert.equal(r.held(() => false), false);
  clock.t += 25 * 3600e3;
  assert.equal(r.held(() => true), false);
  ask();
  assert.equal(r.held(sid => sid === 's'), true);
});

/* ---------- the routes ---------- */
const PORT = freePort();
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-replies-'));
const env = { ...process.env, COCKPIT_PORT: String(PORT), COCKPIT_DIR: DIR, COCKPIT_NO_BROWSER: '1' };
const SCRIPTS = path.join(__dirname, '..', 'mission-cockpit', 'scripts');
let server, T, P, S; // the token, page and sending key headers

function req(method, p, body, headers = {}) {
  let r;
  const done = new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: { 'content-length': Buffer.byteLength(data), ...headers } }, res => {
      let d = ''; res.setEncoding('utf8'); res.on('data', c => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, text: d, body: d.startsWith('{') ? JSON.parse(d) : d }));
    });
    r.on('error', reject); r.end(data);
  });
  done.drop = () => { done.catch(() => {}); r.destroy(); };
  return done;
}
async function until(fn, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) { const v = await fn(); if (v) return v; }
  throw new Error('condition not met');
}
const event = ev => req('POST', '/api/event', ev, T);
const list = async () => (await req('GET', '/api/replies', null, S)).body;
const cardOf = sid => until(async () => (await list()).cards.find(c => c.sid === sid));
function run(script, args, input) {
  return new Promise(resolve => {
    const c = spawn(process.execPath, [path.join(SCRIPTS, script), ...args], { env });
    let out = ''; c.stdout.on('data', d => (out += d)); c.stderr.on('data', d => (out += d));
    c.on('close', code => resolve({ code, out }));
    c.stdin.end(input || '');
  });
}
function stream(p) {
  const s = { text: '' };
  const r = http.get({ host: '127.0.0.1', port: PORT, path: p, headers: P }, res => { res.setEncoding('utf8'); res.on('data', d => (s.text += d)); res.on('error', () => {}); });
  r.on('error', () => {});
  s.close = () => r.destroy();
  return s;
}

test.before(async () => {
  server = spawn(process.execPath, [path.join(SCRIPTS, 'server.js')], { env, stdio: 'ignore' });
  const token = await until(async () => { try { await req('GET', '/api/health'); return fs.readFileSync(path.join(DIR, 'token'), 'utf8'); } catch (_) { return null; } });
  T = { 'x-cockpit': token }; P = { 'x-cockpit': cfg.proof(token, 'page') }; S = { 'x-cockpit-send': cfg.proof(token, 'send') };
});
test.after(async () => {
  const gone = new Promise(r => server.on('close', r));
  server.kill(); await gone;
  fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('pairing over HTTP: page key and own Origin to ask, cli.js pair to confirm, the key once', async () => {
  const evil = { origin: 'https://evil.example' };
  for (const h of [{}, { ...P, ...evil }, S]) {
    assert.equal((await req('POST', '/api/pair/start', null, h)).status, 403);
    assert.equal((await req('GET', '/api/pair', null, h)).status, 403);
  }
  const { code, ticket, cli } = (await req('POST', '/api/pair/start', null, { ...P, origin: 'http://127.0.0.1:' + PORT })).body;
  const poll = () => req('GET', '/api/pair', null, { ...P, 'x-cockpit-ticket': ticket });
  assert.equal(cli, path.join(SCRIPTS, 'cli.js'), 'the path for the command the page shows');
  assert.deepEqual((await poll()).body, { state: 'waiting' });
  for (const h of [P, S]) assert.equal((await req('POST', '/api/pair/confirm', { code }, h)).status, 403, 'the page cannot confirm itself');
  const bad = await run('cli.js', ['pair', other(code)]);
  assert.deepEqual([bad.code, bad.out.trim()], [1, 'That code is wrong or has expired. Get a new one on the page.']);
  assert.ok(!fs.existsSync(path.join(DIR, 'answering')));
  const good = await run('cli.js', ['pair', code]);
  assert.deepEqual([good.code, good.out.trim()], [0, 'This page can now answer Claude.']);
  assert.equal(fs.readFileSync(path.join(DIR, 'answering'), 'utf8'), '');
  assert.deepEqual((await req('GET', '/api/pair', null, P)).body, { state: 'expired' }, 'no ticket, no key');
  assert.deepEqual((await poll()).body, { state: 'granted', key: S['x-cockpit-send'] });
  assert.deepEqual((await poll()).body, { state: 'expired' });
});

test('question text is in no event, no saved file, no /api/v1 response and no page stream', async () => {
  const sid = 'quiet', pages = [stream('/api/stream'), stream('/api/s/' + sid + '/stream')];
  await until(() => pages.every(p => p.text));
  const hook = (payload, mode) => run('hook.js', [mode], JSON.stringify({ session_id: sid, cwd: DIR, ...payload }));
  for (const [tool, input, reply, text] of [['AskUserQuestion', QUESTION, TEA, 'Claude asked you a question'], ['ExitPlanMode', PLAN, { kind: 'approve' }, 'Claude wants you to review a plan']]) {
    const asked = req('POST', '/api/ask', { sid, agent: null, tool, input }, T);
    const card = await cardOf(sid);
    assert.match(JSON.stringify(card), /zebra/);
    // Claude Code's own notification for the same prompt adds no second entry; one for a shell command does count.
    await hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use ' + tool }, '--tasks');
    const v1 = await req('GET', '/api/v1/s/' + sid + '/state', null, P);
    assert.equal(v1.body.waiting.text, text);
    assert.equal((await req('POST', '/api/reply', { id: card.id, reply }, S)).status, 200);
    assert.equal((await asked).body.kind, reply.kind);
    await hook({ hook_event_name: 'PostToolUse', tool_name: tool, tool_use_id: 'u-' + tool, tool_input: input, tool_response: { plan: PLAN.plan } }, '--activity');
    await event({ sid, kind: 'tool', name: tool, ok: false, error: 'zebra-five', summary: 'zebra-six' });
    assert.doesNotMatch(v1.text + (await req('GET', '/api/v1/s/' + sid + '/state', null, P)).text + (await req('GET', '/api/v1/sessions', null, P)).text, /zebra/);
  }
  await until(() => (pages[1].text.match(/"name":"ExitPlanMode"/g) || []).length === 2);
  const saved = await until(() => { try { const e = JSON.parse(fs.readFileSync(path.join(DIR, 'sessions', sid + '.json'), 'utf8')).events; return e.filter(x => x.name === 'ExitPlanMode').length === 2 && e; } catch (_) { return null; } });
  assert.deepEqual(saved.filter(e => e.kind === 'waiting').map(e => e.text), ['Claude asked you a question', 'Claude wants you to review a plan']);
  for (const p of pages) { assert.match(p.text, /event: replies\ndata: \{\}\n/); assert.doesNotMatch(p.text, /zebra/); p.close(); }
  for (const f of fs.readdirSync(DIR, { recursive: true })) {
    const full = path.join(DIR, f);
    if (f.startsWith('plans' + path.sep)) continue; // the plan versions, their one place on disk
    if (fs.statSync(full).isFile()) assert.doesNotMatch(fs.readFileSync(full, 'utf8'), /zebra/, f);
  }
});

test('a notification about a shell command is still recorded beside an open card', async () => {
  const asked = req('POST', '/api/ask', { sid: 'both', tool: 'ExitPlanMode', input: PLAN }, T);
  await cardOf('both');
  await event({ sid: 'both', kind: 'waiting', text: 'Claude needs your permission to use Bash' });
  assert.equal((await req('GET', '/api/v1/s/both/state', null, P)).body.waiting.text, 'Claude needs your permission to use Bash');
  await event({ sid: 'both', kind: 'session_end' });
  assert.deepEqual((await asked).body, { kind: 'released' });
});

test('only the notification for an open card is dropped: every other prompt shows', async () => {
  const sid = 'notices', MCP = 'MCP server github needs your input';
  const waiting = async () => (await req('GET', '/api/v1/s/' + sid + '/state', null, P)).body.waiting.text;
  const notice = (text, agent) => event({ sid, kind: 'waiting', text, agent });
  const ask = async (tool, input) => { const a = req('POST', '/api/ask', { sid, tool, input }, T); return { a, card: await cardOf(sid) }; };
  await event({ sid, kind: 'session_start' });
  await notice(MCP); // an earlier notice does not hide the question
  const q = await ask('AskUserQuestion', QUESTION);
  assert.equal(await waiting(), 'Claude asked you a question');
  await notice('Claude needs your permission to use AskUserQuestion');
  assert.equal(await waiting(), 'Claude asked you a question', 'the same prompt');
  await notice(MCP, 'a1');
  assert.equal(await waiting(), MCP, 'another agent, with the card open');
  await event({ sid, kind: 'tool', name: 'Read', agent: 'a1' }); // clears that notice: the question under it shows again
  await notice('Claude needs your permission to use AskUserQuestion');
  assert.equal(await waiting(), 'Claude asked you a question', 'the question under it is back, and this is its own notification');
  q.a.drop();
  await until(async () => !(await list()).cards.some(c => c.sid === sid));
  await event({ sid, kind: 'tool', name: 'Read' });
  const again = await ask('AskUserQuestion', QUESTION);
  assert.equal(await waiting(), 'Claude asked you a question');
  again.a.drop();
  await until(async () => !(await list()).cards.some(c => c.sid === sid));
  await notice(MCP, 'a1');
  assert.equal(await waiting(), MCP, 'with no card open');
  await event({ sid, kind: 'tool', name: 'Read', agent: 'a1' });
  await notice('Claude needs your permission to use AskUserQuestion');
  const plan = await ask('ExitPlanMode', PLAN);
  assert.equal(await waiting(), 'Claude wants you to review a plan', 'a plan after a question');
  // Sent back and revised without a tool call in between: version 2 is a new prompt with the same words.
  const since = async () => (await req('GET', '/api/v1/s/' + sid + '/state', null, P)).body.waiting.since;
  const first = await since();
  await req('POST', '/api/reply', { id: plan.card.id, reply: { kind: 'sendback', text: 'Use B' } }, S);
  await plan.a; await sleep(20);
  const v2 = await ask('ExitPlanMode', PLAN);
  assert.ok(await since() > first);
  v2.a.drop();
});

test('a card is open but no wait is recorded: its notification still shows', async () => {
  const sid = 'unrecorded', waiting = async () => (await req('GET', '/api/v1/s/' + sid + '/state', null, P)).body.waiting;
  await event({ sid, kind: 'session_start' });
  const a = req('POST', '/api/ask', { sid, tool: 'AskUserQuestion', input: QUESTION }, T);
  await cardOf(sid); await until(waiting);
  await event({ sid, kind: 'tool', name: 'Read' }); // a call of Claude's own that was reported late
  assert.equal(await waiting(), null); assert.ok((await list()).cards.some(c => c.sid === sid), 'the card is still open');
  await event({ sid, kind: 'waiting', text: 'Claude needs your permission to use AskUserQuestion' });
  assert.match((await waiting()).text, /AskUserQuestion/);
  a.drop();
});

test('a question whose notification came first is one entry', async () => {
  await event({ sid: 'first', kind: 'waiting', text: 'Claude needs your permission to use ExitPlanMode' });
  const a = req('POST', '/api/ask', { sid: 'first', tool: 'ExitPlanMode', input: PLAN }, T);
  await cardOf('first');
  assert.equal((await req('GET', '/api/v1/s/first/state', null, P)).body.waiting.text, 'Claude needs your permission to use ExitPlanMode');
  a.drop();
});

test('a shell permission never becomes a card, and only the token may ask', async () => {
  const bash = await req('POST', '/api/ask', { sid: 'sh', tool: 'Bash', input: { command: 'ls', questions: QUESTION.questions } }, T);
  assert.equal(bash.status, 400);
  for (const h of [{}, P, S]) for (const p of ['/api/ask', '/api/notes/wait']) assert.equal((await req('POST', p, { sid: 'sh', tool: 'ExitPlanMode', input: PLAN }, h)).status, 403);
  assert.ok(!(await list()).cards.some(c => c.sid === 'sh'));
});

test('a card goes when its hook hangs up, and a reply to it is gone', async () => {
  const asked = req('POST', '/api/ask', { sid: 'drop', tool: 'AskUserQuestion', input: QUESTION }, T);
  const { id } = await cardOf('drop');
  const bad = await req('POST', '/api/reply', { id, reply: { kind: 'approve' } }, S);
  assert.deepEqual([bad.status, bad.body], [400, { ok: false, result: 'invalid' }]);
  asked.drop();
  await until(async () => !(await list()).cards.some(c => c.id === id));
  const late = await req('POST', '/api/reply', { id, reply: TEA }, S);
  assert.deepEqual([late.status, late.body], [410, { ok: false, result: 'gone' }]);
});

test('a note reaches a waiting hook, and one whose hook hung up waits for the next', async () => {
  assert.equal((await req('POST', '/api/note', { sid: 'never-seen', text: 'hi' }, S)).status, 404);
  await event({ sid: 'n', kind: 'session_start' });
  const dead = req('POST', '/api/notes/wait', { sid: 'n' }, T);
  await sleep(200); dead.drop(); await sleep(200);
  const sent = await req('POST', '/api/note', { sid: 'n', task: '3', text: 'Use B' }, S);
  assert.equal((await list()).notes.n[0].state, 'queued');
  const got = await req('POST', '/api/notes/wait', { sid: 'n' }, T);
  assert.deepEqual(got.body, { notes: [{ id: sent.body.id, text: 'Use B', task: '3' }] });
  await event({ sid: 'n', kind: 'tool_start', id: 'u1', t: Date.now() + 5 });
  assert.equal((await list()).notes.n[0].state, 'picked');
  assert.equal((await req('POST', '/api/note', { sid: 'n', text: 'x'.repeat(2001) }, S)).status, 400);
  const held = req('POST', '/api/notes/wait', { sid: 'n' }, T);
  await sleep(200);
  await event({ sid: 'n', kind: 'session_end' });
  assert.deepEqual((await held).body, { notes: [] });
  const ended = await req('POST', '/api/note', { sid: 'n', text: 'hi' }, S);
  assert.deepEqual([ended.status, ended.body], [409, { ok: false, error: 'That session has ended.' }]);
  assert.equal((await list()).notes.n, undefined);
});

test('a request target that is no URL is answered 400', async () => {
  const text = await new Promise((resolve, reject) => {
    const c = net.connect(PORT, '127.0.0.1', () => c.write(`GET // HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nConnection: close\r\n\r\n`));
    let d = ''; c.on('data', x => (d += x)); c.on('end', () => resolve(d)); c.on('error', reject);
    c.setTimeout(3000, () => c.destroy(new Error('no response')));
  });
  assert.match(text, /^HTTP\/1\.1 400 /);
});

test("13: main's stop or interrupt leaves a sub-agent's card open", () => {
  const R = require('../mission-cockpit/scripts/replies.js').create();
  const input = { questions: [{ question: 'q?', options: [{ label: 'y' }] }] };
  R.ask({ sid: 's', agent: 'bg1', tool: 'AskUserQuestion', input });
  R.ask({ sid: 's', tool: 'AskUserQuestion', input });
  for (const kind of ['stop', 'interrupt']) R.settle({ sid: 's', kind, t: Date.now() + 10 });
  assert.deepEqual(R.pending().map(c => c.agent), ['bg1']);
  R.settle({ sid: 's', kind: 'session_end' });
  assert.deepEqual(R.pending(), []);
});

test("A: a background agent's interrupt leaves Claude's own question open", () => {
  const R = require('../mission-cockpit/scripts/replies.js').create();
  R.ask({ sid: 's', tool: 'AskUserQuestion', input: { questions: [{ question: 'q?', options: [{ label: 'y' }] }] } });
  R.settle({ sid: 's', kind: 'interrupt', agent: 'bg1', t: Date.now() + 10 });
  assert.equal(R.pending().length, 1);
  R.settle({ sid: 's', kind: 'interrupt', t: Date.now() + 10 });
  assert.equal(R.pending().length, 0);
});
