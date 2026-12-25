'use strict';
// web/sessions.js and the moves between sessions in web/page.js (v1.14.0): the list, search, Later, the keys, and
// that nothing of one session, neither what is shown nor what was typed, ends up in another.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openPage } = require('./fixtures/dom.js');
const Sessions = require('../mission-cockpit/web/sessions.js');

const KEY = 'b'.repeat(64), T = Date.now();
const S = (id, state = 'turn', o = {}) => ({ id, label: 'Session ' + id, project: 'acme', branch: 'main', last: T, ...o,
  view: { state, line: 'Line ' + id, since: T - 60e3, holds: 0, start: T, finish: null, ...o.view } });
const ids = l => l.map(s => s.id);

/* ---------- pure ---------- */
test('group: the question holding up most tasks is first, then the oldest', () => {
  const g = Sessions.group([S('new', 'question', { view: { since: 9 } }), S('old', 'permission', { view: { since: 1 } }), S('holds', 'plan', { view: { since: 20, holds: 3 } }),
    S('w1', 'working', { last: 5 }), S('w2', 'stuck', { last: 8 }), S('e1', 'done', { last: 1 }), S('e2', 'turn', { last: 2 })], {});
  assert.deepEqual([g.needs, g.later, g.working, g.earlier].map(ids), [['holds', 'old', 'new'], [], ['w2', 'w1'], ['e2', 'e1']]);
});
test('group: "your turn" is in earlier, never in needs', () => {
  const g = Sessions.group([S('a', 'turn', { view: { holds: 9 } }), { id: 'no-view' }], {});
  assert.deepEqual(g.needs, []); assert.deepEqual(ids(g.earlier).sort(), ['a', 'no-view']);
});
test('group: a session set aside comes back when Claude asks something new', () => {
  const at = since => Sessions.group([S('a', 'question', { view: { since } })], { a: 100 });
  assert.deepEqual([ids(at(100).later), ids(at(100).needs)], [['a'], []]);
  assert.deepEqual([ids(at(101).later), ids(at(101).needs)], [[], ['a']]);
  assert.deepEqual(ids(Sessions.group([S('constructor', 'question')], {}).needs), ['constructor']);
});
test('match: all words, any order, any case, across name, project, branch and line', () => {
  const l = [S('a', 'turn', { label: 'Fix the Cart', project: 'shop', branch: 'feat/pay', view: { line: 'Running tests' } }), S('b', 'turn', { project: null, branch: undefined })];
  for (const q of ['cart', 'TESTS shop', 'pay  fix', 'running cart feat']) assert.deepEqual(ids(Sessions.match(l, q)), ['a'], q);
  assert.deepEqual(ids(Sessions.match(l, 'cart nope')), []); assert.equal(Sessions.match(l, '  ').length, 2);
});

/* ---------- on the page ---------- */
const events = (name, more = []) => [{ kind: 'session_start', cwd: '/code/' + name, source: 'startup' }, { kind: 'prompt', text: 'Prompt ' + name },
  { kind: 'task_create', id: '1', subject: 'Task of ' + name }, { kind: 'task_create', id: '2', subject: 'Second of ' + name }, { kind: 'task_update', id: '2', status: 'in_progress' }, ...more]
  .map((e, i, l) => ({ t: Date.now() - (l.length - i) * 1000, ...e }));
const Q = (sid, o = {}) => ({ id: 'q-' + sid, sid, agent: null, tool: 'AskUserQuestion', t: T, questions: [{ question: 'Where in ' + sid + '?', header: 'Place', multiSelect: false, options: [{ label: 'Here' }, { label: 'There' }] }], ...o });
const LIST = [S('a', 'question', { view: { holds: 1 } }), S('b', 'question'), S('c', 'working'), S('d', 'done')];
const settle = async p => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); p.tick(); };
const now = p => p.streams[p.streams.length - 1];
const live = p => p.streams.filter(s => s.readyState !== 2).length;
const button = (el, text) => el.querySelectorAll('button').find(b => b.textContent === text);
const link = (p, id) => p.$('session-list').querySelector(`[data-id="${id}"] a`);
const shown = p => p.$('session-list').querySelectorAll('.ses').map(e => e.getAttribute('data-id'));
const inGroup = (p, g) => p.$('session-list').querySelectorAll(`[data-group="${g}"] .ses`).map(e => e.getAttribute('data-id'));
const click = (p, a, ev) => { let held = false; p.doc.on.click.forEach(f => f({ target: a, button: 0, preventDefault() { held = true; }, ...ev })); return held; };
const press = (p, key, ev) => p.doc.on.keydown.forEach(f => f({ key, target: p.doc.body, preventDefault() {}, ...ev }));
const where = p => p.win.location.pathname;
// Everything a person could read, but for the list, which shows every session.
const said = p => ['mission-name', 'project', 'missions', 'gantt-wrap', 'agents', 'crew-btn', 'log', 'changes', 'waiting-text', 'reply-slot', 'tip', 'since', 'notice', 'live'].map(i => p.$(i).textContent).join('\n');
async function arrive(p) {
  const m = /\/api\/s\/([^/]+)\/stream/.exec(now(p).url);
  if (m) now(p).init({ events: events(decodeURIComponent(m[1])) }); else now(p).onopen();
  now(p).emit('sessions', p.list); await settle(p);
}
async function open({ path = '/s/a', list = LIST, cards = [], server = {}, ...o } = {}) {
  const s = { cards, notes: {}, reply: [200, { ok: true }], ...server };
  const api = (url, opt) => {
    if ((opt.headers || {})['x-cockpit-send'] !== KEY) return [403, null];
    const c = /^\/api\/s\/([^/]+)\/changes/.exec(url);
    if (c) return s.changes ? s.changes(c[1]) : [200, diff(c[1])];
    return url === '/api/replies' ? [200, { cards: s.cards, notes: s.notes }] : url === '/api/reply' ? s.reply : url === '/api/note' ? [200, { ok: true, id: 'n' }] : [200, []];
  };
  const p = openPage({ path, api, store: { 'cockpit-send': KEY }, ...o });
  p.server = s; p.list = list; await arrive(p);
  return p;
}
const diff = sid => ({ files: [{ file: 'src/' + sid + '.ts', status: 'modified', hunks: [{ header: '@@ -1,1 +1,1 @@', oldStart: 1, newStart: 1, lines: ['-old', '+new'] }] }],
  groups: [{ task: { key: '1:2', id: '2', mission: 1, subject: 'Second of ' + sid }, files: [{ file: 'src/' + sid + '.ts', shared: false }] }] });
const type = (box, text) => { box.value = text; box.emit('input'); };
const answerBox = p => p.$('reply-slot').querySelector('textarea');
const ASK = /You have an unsent answer\. Leave anyway\?/;

test('a click on a session with an unsent answer asks first', async () => {
  const p = await open({ cards: [Q('a')] }); type(answerBox(p), 'mine');
  assert.equal(click(p, link(p, 'c'), { ctrlKey: true }), false, 'a new tab still works');
  assert.equal(click(p, link(p, 'c')), true);
  assert.match(p.$('notice').textContent, ASK); assert.equal(where(p), '/s/a'); assert.equal(p.streams.length, 1);
  button(p.$('notice'), 'Stay here').click(); assert.equal(answerBox(p).value, 'mine');
  click(p, link(p, 'c')); button(p.$('notice'), 'Leave').click(); await arrive(p);
  assert.equal(where(p), '/s/c'); assert.equal(p.emitWin('beforeunload'), false);
  assert.doesNotMatch(p.$('reply-slot').textContent, /Where in a/);
  click(p, link(p, 'd')); await arrive(p); assert.equal(where(p), '/s/d', 'nothing of its own is unsent, so it does not ask');
  click(p, link(p, 'a')); await arrive(p);
  assert.equal(answerBox(p).value, 'mine', 'the answer waited for its session');
});

test('an unsent note and comment wait for their own session, and are never sent to another', async () => {
  const p = await open(), row = () => p.$('rows').querySelector('[data-key="1:1"]');
  row().querySelector('button').click(); p.tick();
  button(row(), 'Write a note to Claude').click(); type(row().querySelector('textarea'), 'half a note');
  p.doc.querySelector('[data-feed="changes"]').click(); await settle(p);
  const c = p.$('changes'); c.querySelector('.rv-head').click(); c.querySelector('.rv-add').click(); type(c.querySelector('textarea'), 'why?'); button(c, 'Add comment').click();
  const leave = async id => { click(p, link(p, id)); const yes = button(p.$('notice'), 'Leave'); if (yes) yes.click(); await arrive(p); };
  await leave('b');
  assert.ok(p.$('rows').querySelectorAll('textarea').every(t => !t.value));
  p.doc.querySelector('[data-feed="changes"]').click();
  await settle(p);
  assert.match(c.textContent, /src\/b\.ts/); assert.doesNotMatch(c.textContent, /why\?|src\/a/);
  await leave('a');
  assert.equal(row().querySelector('textarea').value, 'half a note', 'its row is open, so it is in sight');
  p.doc.querySelector('[data-feed="changes"]').click(); await settle(p);
  assert.match(c.textContent, /why\?/);
  assert.ok(!p.calls.some(x => x.url === '/api/note'));
});

test('changes that were asked for in one session never show in the next', async () => {
  const p = await open(); let answer; const late = new Promise(r => { answer = r; });
  p.win.CockpitReply.getChanges = sid => (sid === 'a' ? late : Promise.resolve({ status: 200, json: () => Promise.resolve(diff(sid)) }));
  p.doc.querySelector('[data-feed="changes"]').click(); p.tick();
  click(p, link(p, 'b')); await arrive(p);
  p.doc.querySelector('[data-feed="changes"]').click(); await settle(p); assert.match(p.$('changes').textContent, /src\/b\.ts/);
  answer({ status: 200, json: () => Promise.resolve(diff('a')) }); await settle(p);
  assert.match(p.$('changes').textContent, /src\/b\.ts/); assert.doesNotMatch(p.$('changes').textContent, /src\/a\.ts/);
});

test('an answer that fails after you moved on says so when you are back, not elsewhere', async () => {
  const p = await open({ cards: [Q('a'), Q('b')] }); let answer;
  p.server.reply = null; const fetch = p.win.fetch; p.win.fetch = (u, o) => (u === '/api/reply' ? new Promise(r => { answer = r; }) : fetch(u, o));
  p.advance(1100); const pick = p.$('reply-slot').querySelectorAll('input')[0]; pick.checked = true; pick.emit('change');
  button(p.$('reply-slot'), 'Send answer').click();
  click(p, link(p, 'b')); button(p.$('notice'), 'Leave').click(); await arrive(p);
  answer({ status: 500, json: () => Promise.resolve(null) }); await settle(p);
  assert.doesNotMatch(p.$('reply-slot').textContent, /Not sent|Where in a/); assert.match(p.$('reply-slot').textContent, /Where in b/);
  click(p, link(p, 'a')); await arrive(p);
  assert.match(p.$('reply-slot').textContent, /Where in a/); assert.match(p.$('reply-slot').textContent, /Not sent/);
});

test('J and K open the next and previous session, N the next that needs you, A all sessions, / searches, ? lists the keys', async () => {
  const p = await open(), go = async k => { press(p, k); if (now(p).readyState !== 2) await arrive(p); return where(p); };
  assert.equal(await go('j'), '/s/b'); assert.equal(await go('J'), '/s/c'); assert.equal(await go('k'), '/s/b');
  assert.equal(await go('n'), '/s/a', 'round to the first'); assert.equal(await go('n'), '/s/b');
  assert.equal(await go('a'), '/'); assert.equal(p.$('hangar').style.display, 'block');
  assert.equal(await go('j'), '/s/a'); assert.equal(await go('k'), '/s/a', 'the top of the list');
  assert.equal(p.$('cockpit').style.display, ''); assert.match(said(p), /Task of a/);
  press(p, '/'); assert.equal(p.doc.activeElement, p.$('session-list').querySelector('input'));
  press(p, '?'); assert.equal(p.$('keys').getAttribute('open'), ''); assert.match(p.$('keys').textContent, /Next session that needs you/);
  press(p, 'j'); assert.equal(where(p), '/s/a', 'not under a dialog');
  assert.ok(!p.calls.some(c => c.method === 'POST'), 'no key sends anything');
});

test('switching sessions 20 times leaves one open stream and shows nothing from an earlier session', async () => {
  const p = await open({ cards: [Q('a')] });
  p.$('gantt').querySelector('.row').emit('click'); p.$('crew-btn').click(); p.tick(); assert.notEqual(p.$('tip').style.display, 'none');
  for (let i = 0; i < 20; i++) {
    const to = 'abcd'[(i + 1) % 4], from = 'abcd'[i % 4];
    click(p, link(p, to)); assert.equal(live(p), 1); p.tick();
    assert.doesNotMatch(said(p), new RegExp(`(of|in|Prompt) ${from}\\b`), 'before the new one has answered');
    await arrive(p);
    assert.match(said(p), new RegExp('Task of ' + to)); assert.doesNotMatch(said(p), new RegExp(`(of|in|Prompt) [^${to}]\\b`));
    assert.equal(p.$('tip').style.display, 'none'); assert.equal(p.$('live').textContent, '');
    assert.equal(link(p, to).getAttribute('aria-current'), 'page'); assert.equal(link(p, from).getAttribute('aria-current'), null);
  }
  assert.equal(p.streams.length, 21);
});

test('opened rows and the picked mission do not carry over', async () => {
  const p = await open(), head = () => p.$('rows').querySelector('[data-key="1:1"]').querySelector('button');
  head().click(); p.tick(); assert.equal(head().getAttribute('aria-expanded'), 'true');
  press(p, 'j'); await arrive(p);
  assert.equal(head().getAttribute('aria-expanded'), 'false');
});

test('an event that arrives late from the old stream is ignored', async () => {
  const p = await open(), old = p.stream;
  click(p, link(p, 'b')); await arrive(p); const before = said(p);
  old.emit('ev', { kind: 'task_create', id: '9', subject: 'Task of a, late', t: Date.now() });
  old.emit('init', { events: events('a'), opts: {} }); old.emit('next', { id: 'x', auto: true }); old.onerror(); await settle(p);
  assert.equal(said(p).replace(/\d+s/g, ''), before.replace(/\d+s/g, '')); assert.equal(where(p), '/s/b'); assert.equal(live(p), 1);
  assert.doesNotMatch(p.$('link').title, /Reconnecting/);
});

test('Back returns to the last session; with an unsent answer it asks first and the address stays right', async () => {
  const p = await open({ cards: [Q('c')] }), h = p.win.history;
  click(p, link(p, 'b')); await arrive(p); click(p, link(p, 'c')); await arrive(p);
  h.back(); await arrive(p); assert.equal(where(p), '/s/b'); assert.match(said(p), /Task of b/);
  h.forward(); await arrive(p); assert.equal(where(p), '/s/c');
  type(answerBox(p), 'mine'); const n = p.streams.length;
  h.go(-2); assert.equal(where(p), '/s/c'); assert.match(p.$('notice').textContent, ASK); assert.equal(p.streams.length, n);
  button(p.$('notice'), 'Stay here').click(); assert.equal(answerBox(p).value, 'mine');
  h.back(); button(p.$('notice'), 'Leave').click(); await arrive(p);
  assert.equal(where(p), '/s/b'); assert.match(said(p), /Task of b/);
  h.forward(); await arrive(p); assert.equal(where(p), '/s/c'); assert.equal(answerBox(p).value, 'mine');
});

test('Back to live leaves a replay without a reload, and an unsent answer survives it', async () => {
  const p = await open({ cards: [Q('a')] }); type(answerBox(p), 'mine');
  p.$('replay-btn').click(); button(p.$('notice'), 'Leave').click(); p.tick();
  assert.doesNotMatch(p.$('reply-slot').textContent, /Where in a/); assert.equal(live(p), 1, 'the list goes on');
  assert.equal(click(p, p.$('demo').querySelector('a')), true); await arrive(p); p.advance(60e3);
  assert.equal(p.$('demo').style.display, 'none'); assert.equal(answerBox(p).value, 'mine'); assert.match(said(p), /Task of a/);
});

test('keys do nothing while typing, or with Ctrl, Alt or Cmd held', async () => {
  const p = await open();
  for (const tag of ['input', 'textarea', 'select']) press(p, 'j', { target: p.doc.createElement(tag) });
  press(p, 'j', { target: { isContentEditable: true } });
  for (const k of ['ctrlKey', 'altKey', 'metaKey']) press(p, 'j', { [k]: true });
  assert.equal(where(p), '/s/a'); assert.equal(p.streams.length, 1);
});

test('Later sets a session aside until a new question, from its row and from its card', async () => {
  const p = await open({ cards: [Q('a')] }), aside = () => JSON.parse(p.store['cockpit-later']);
  assert.match(link(p, 'a').textContent, /Where in a\?/, 'a paired page shows the question itself');
  p.advance(1100); button(p.$('reply-slot'), 'Later').click();
  assert.deepEqual([inGroup(p, 'later'), inGroup(p, 'needs')], [['a'], ['b']]); assert.deepEqual(aside(), { a: LIST[0].view.since });
  assert.match(p.$('reply-slot').textContent, /Where in a/, 'the card stays'); assert.ok(!p.calls.some(c => c.method === 'POST'));
  p.$('session-list').querySelector('[data-id="b"] .ses-later').click();
  assert.deepEqual(inGroup(p, 'later'), ['a', 'b']); assert.equal(p.doc.activeElement, link(p, 'b'));
  now(p).emit('sessions', [S('a', 'question', { view: { since: T } }), LIST[1]]);
  assert.deepEqual([inGroup(p, 'needs'), inGroup(p, 'later')], [['a'], ['b']]);
});

test('65 sessions: 30 earlier ones show, then Show all; search finds the 65th', async () => {
  const list = Array.from({ length: 65 }, (_, i) => S('s' + (i + 1), 'turn', { last: T - i * 60e3 }));
  const p = await open({ list, path: '/s/s1' }), el = p.$('session-list'), find = el.querySelector('input');
  assert.equal(shown(p).length, 30); assert.match(el.textContent, /Earlier 65/);
  type(find, 'line s65'); assert.deepEqual(shown(p), ['s65']);
  type(find, 'zzz'); assert.match(el.textContent, /No session matches/);
  type(find, ''); button(el, 'Show all, 35 more').click();
  assert.equal(shown(p).length, 65); assert.equal(p.doc.activeElement, link(p, 's31'));
});

test('a session with no project and a 300-character name draws, escaped', async () => {
  const bad = '<img src=x onerror=alert(1)>\u202e' + 'x'.repeat(300);
  const p = await open({ list: [S('a', 'turn', { label: bad, project: null, branch: null, view: { line: bad } }), { id: 'bare' }] });
  assert.equal(p.doc.querySelectorAll('img').length, 0);
  assert.match(link(p, 'a').textContent, /<img src=x onerror=alert\(1\)>U\+202Ex{300}/); assert.match(link(p, 'bare').textContent, /Untitled session/);
});

test('a redraw keeps focus on the same session and the text in the search field', async () => {
  const p = await open(), a = link(p, 'd'), find = p.$('session-list').querySelector('input');
  a.focus(); now(p).emit('sessions', [S('new', 'question'), S('d', 'question', { view: { holds: 5 } }), ...LIST.slice(0, 3)]);
  assert.equal(p.doc.activeElement, a); assert.equal(inGroup(p, 'needs')[0], 'd');
  type(find, 'session'); find.focus(); now(p).emit('sessions', LIST); p.tick();
  assert.equal(p.doc.activeElement, find); assert.equal(find.value, 'session');
});
