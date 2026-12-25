'use strict';
// The session store split out of server.js (v1.7.0): the publisher subscribes to it with onChange.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Core = require('../mission-cockpit/web/core.js');
const History = require('../mission-cockpit/scripts/history.js');
const Sessions = require('../mission-cockpit/scripts/sessions.js');

const B = 1e6;
function store() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-sess-'));
  const cfg = { sessionsDir: dir, sessionFile: id => path.join(dir, id + '.json'), coreOpts: {}, retentionDays: 14,
    history: false, historyFile: path.join(dir, 'history.json'), historyDays: 90 };
  return Sessions.create({ cfg, Core, History });
}

test('onChange fires once per recorded event, with the session', () => {
  const S = store(), seen = [];
  S.onChange((s, ev) => seen.push([s.id, ev.kind]));
  S.handle({ sid: 'a', kind: 'session_start', cwd: '/w/p', t: B });
  S.handle({ sid: 'a', kind: 'prompt', text: 'hi', t: B + 1 });
  assert.equal(S.handle({ sid: 'a', kind: 'nope' }), null);
  assert.deepEqual(seen, [['a', 'session_start'], ['a', 'prompt']]);
  assert.equal(S.get('a').events.length, 2);
});

test('question and plan text in a log saved by an older version is dropped on reload, as it is live', () => {
  const S = store(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-old-'));
  const tool = (name, o) => ({ sid: 'old', kind: 'tool', name, id: name, agent: null, t: Date.now(), summary: 'zebra text', ...o });
  const events = [tool('ExitPlanMode'), tool('AskUserQuestion', { ok: false, error: 'zebra error' }), tool('Bash', { summary: 'npm test' })];
  const f = path.join(dir, 'old.json');
  fs.writeFileSync(f, JSON.stringify({ id: 'old', events }));
  const cfg = { sessionsDir: dir, sessionFile: () => f, coreOpts: {}, retentionDays: 14, history: false };
  const old = Sessions.create({ cfg, Core, History }).find('old');
  for (const ev of events) S.handle(ev);
  for (const s of [old, S.get('old')]) {
    assert.equal(s.events.length, 3);
    assert.doesNotMatch(JSON.stringify([s.events, s.state]), /zebra/);
    assert.equal(s.events[2].summary, 'npm test');
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a long log is thinned, but keeps every question and plan the user answered', () => {
  const S = store();
  S.handle({ sid: 'l', kind: 'tool', name: 'AskUserQuestion', t: B });
  S.handle({ sid: 'l', kind: 'tool', name: 'ExitPlanMode', t: B + 1 });
  const s = S.get('l');
  for (let i = s.events.length; i < 20000; i++) s.events.push({ kind: 'tool', name: 'Bash', t: B + i });
  S.handle({ sid: 'l', kind: 'tool', name: 'Bash', t: B + 20001 });
  assert.equal(s.events.length, 15001);
  assert.equal(Core.replay(s.events, {}).answers.length, 2);
});

test('which app a session runs in survives intake and the saved log', () => {
  const S = store();
  S.handle({ sid: 'c', kind: 'session_start', app: 'codex', t: B });
  assert.equal(S.get('c').events[0].app, 'codex');
  assert.equal(S.get('c').state.meta.app, 'codex');
});

test('planned is set only by the event that files a mission\'s first task (#57)', () => {
  const S = store(), h = ev => S.handle(Object.assign({ sid: 'p', t: B }, ev)).planned;
  assert.equal(h({ kind: 'session_start' }), false);
  assert.equal(h({ kind: 'agent_launch', type: 'Explore', desc: 'look around' }), false, 'a subagent alone is no plan');
  assert.equal(h({ kind: 'task_create', id: '1', subject: 'a' }), true);
  assert.equal(h({ kind: 'task_create', id: '2', subject: 'b' }), false);
  h({ kind: 'task_update', id: '1', status: 'completed' });
  h({ kind: 'task_update', id: '2', status: 'completed' });
  assert.equal(h({ kind: 'task_create', id: '1', subject: 'next feature' }), true, 'a new mission opens again');
});

test('all() lists sessions from the last 24 h', () => {
  const S = store(), now = Date.now();
  S.handle({ sid: 'old', kind: 'session_start', t: now - 25 * 3600e3 });
  S.handle({ sid: 'new', kind: 'session_start', t: now - 3600e3 });
  assert.deepEqual(S.all(now).map(s => s.id), ['new']);
  assert.deepEqual(S.list().map(x => x.id).sort(), ['new', 'old']);
});

function storeWithFile(name, data) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-sess-'));
  fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(data));
  const cfg = { sessionsDir: dir, sessionFile: id => path.join(dir, id + '.json'), coreOpts: {}, retentionDays: 14,
    history: false, historyFile: path.join(dir, 'history.json'), historyDays: 90 };
  return Sessions.create({ cfg, Core, History });
}

test('a saved session is keyed by its file name, not the id inside it (#45)', () => {
  const S = storeWithFile('abc', { id: 'other', events: [{ sid: 'other', kind: 'session_start', t: B }] });
  const s = S.find('abc');
  assert.equal(s.id, 'abc');
  assert.equal(S.find('other'), undefined);
  assert.equal(S.size(), 1);
});

test('saved events replay through the same filter as live ones (#45)', () => {
  const S = storeWithFile('abc', { id: 'abc', events: [
    { sid: 'abc', kind: 'session_start', t: B, evil: { x: 1 }, ok: 1 },
    { sid: 'abc', kind: 'bogus', t: B + 1 },
    { sid: 'abc', kind: 'prompt', text: 'hi', t: B + 2 }] });
  const s = S.find('abc');
  assert.deepEqual(s.events.map(e => e.kind), ['session_start', 'prompt']);
  assert.equal(s.events[0].evil, undefined);
  assert.equal(s.events[0].ok, 1);
});

test('a saved prior event survives a reload; a hook cannot post one (#45)', () => {
  const S = storeWithFile('abc', { id: 'abc', events: [
    { sid: 'abc', kind: 'prior', t: B, durations: { '*': 5000, general: 7000, bad: 'x' } },
    { sid: 'abc', kind: 'session_start', t: B + 1 }] });
  const s = S.find('abc');
  assert.deepEqual(s.state.prior, { '*': 5000, general: 7000 });
  assert.equal(S.handle({ sid: 'zzz', kind: 'prior', durations: { '*': 1 } }), null);
});

test('an expired session file takes its usage cache with it (#65)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-sess-'));
  const uf = id => path.join(dir, 'usage', id + '.json');
  fs.mkdirSync(path.join(dir, 'usage'));
  fs.writeFileSync(path.join(dir, 'old.json'), JSON.stringify({ events: [] }));
  fs.writeFileSync(uf('old'), '{}');
  const old = new Date(Date.now() - 30 * 864e5);
  fs.utimesSync(path.join(dir, 'old.json'), old, old);
  const cfg = { sessionsDir: dir, sessionFile: id => path.join(dir, id + '.json'), usageFile: uf, coreOpts: {}, retentionDays: 14,
    history: false, historyFile: path.join(dir, 'history.json'), historyDays: 90 };
  const S = Sessions.create({ cfg, Core, History });
  assert.equal(S.find('old'), undefined);
  assert.equal(fs.existsSync(path.join(dir, 'old.json')), false);
  assert.equal(fs.existsSync(uf('old')), false);
});

test('list() entries carry lane, laneSince and waiting (#75)', () => {
  const S = store();
  S.handle({ sid: 'a', kind: 'session_start', cwd: '/w/p', t: B });
  S.handle({ sid: 'a', kind: 'waiting', text: 'ok?', t: B + 5 });
  S.handle({ sid: 'b', kind: 'session_start', cwd: '/w/q', t: B });
  S.handle({ sid: 'b', kind: 'stop', t: B + 1 });
  const by = Object.fromEntries(S.list().map(e => [e.id, e]));
  assert.equal(by.a.lane, 'needs');
  assert.equal(by.a.laneSince, B + 5);
  assert.deepEqual(by.a.waiting, { t: B + 5, text: 'ok?', agent: null });
  assert.equal(by.b.lane, 'idle');
  assert.equal(by.b.waiting, null);
  assert.equal(typeof by.b.laneSince, 'number');
});

test('a failed rename keeps the old file and saves again on the next event', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-sess-'));
  const file = path.join(dir, 'a.json');
  const cfg = { sessionsDir: dir, sessionFile: id => path.join(dir, id + '.json'), coreOpts: {}, retentionDays: 14,
    history: false, historyFile: path.join(dir, 'history.json'), historyDays: 90 };
  const S = Sessions.create({ cfg, Core, History });
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).events.length;
  S.handle({ sid: 'a', kind: 'session_start', t: B });
  S.flush();
  assert.equal(saved(), 1);

  const log = t.mock.method(console, 'error', () => {});
  const rename = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' }); });
  S.handle({ sid: 'a', kind: 'prompt', text: 'one', t: B + 1 });
  S.flush();
  assert.equal(saved(), 1, 'the old file is whole');
  S.flush();
  assert.equal(rename.mock.callCount(), 2, 'the save stays pending');
  assert.equal(log.mock.callCount(), 1, 'logged once, not on every retry');
  rename.mock.restore();

  S.handle({ sid: 'a', kind: 'prompt', text: 'two', t: B + 2 });
  S.flush();
  assert.equal(saved(), 3);
  S.flush(); // nothing pending: nothing written
  // A temp file left by a crash is never loaded.
  fs.writeFileSync(path.join(dir, 'b.json.tmp'), '{"events":[');
  const R = Sessions.create({ cfg, Core, History });
  await new Promise(r => R.loadAll(r));
  assert.equal(R.size(), 1);
});

test('list() entries carry view, built with the open card', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-view-'));
  const cfg = { sessionsDir: dir, sessionFile: id => path.join(dir, id + '.json'), coreOpts: {}, retentionDays: 14, history: false };
  const S = Sessions.create({ cfg, Core, History, cardOf: sid => sid === 'a' ? { tool: 'ExitPlanMode', agent: null, t: B } : null });
  S.handle({ sid: 'a', kind: 'prompt', text: 'Plan it', t: B });
  S.handle({ sid: 'b', kind: 'prompt', text: 'Old', t: B });
  const by = Object.fromEntries(S.list().map(e => [e.id, e.view]));
  assert.equal(by.a.state, 'plan');
  assert.equal(by.b.state, 'turn');
  S.flush();
});
