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
  if (m) now(p).init({ events: (p.ev || {})[m[1]] || events(decodeURIComponent(m[1])) }); else now(p).onopen();
  now(p).emit('sessions', p.list); await settle(p);
}
async function open({ path = '/s/a', list = LIST, cards = [], server = {}, ev, saved = {}, ...o } = {}) {
  const s = { cards, notes: {}, reply: [200, { ok: true }], ...server };
  const api = (url, opt) => {
    if ((opt.headers || {})['x-cockpit-send'] !== KEY) return [403, null];
    const c = /^\/api\/s\/([^/]+)\/changes/.exec(url);
    if (c) return s.changes ? s.changes(c[1]) : [200, diff(c[1])];
    return url === '/api/replies' ? [200, { cards: s.cards, notes: s.notes }] : url === '/api/reply' ? s.reply : url === '/api/note' ? [200, { ok: true, id: 'n' }] : [200, []];
  };
  const p = openPage({ path, api, store: { 'cockpit-send': KEY, ...saved }, ...o });
  p.server = s; p.list = list; p.ev = ev; await arrive(p);
  return p;
}
const diff = sid => ({ files: [{ file: 'src/' + sid + '.ts', status: 'modified', hunks: [{ header: '@@ -1,1 +1,1 @@', oldStart: 1, newStart: 1, lines: ['-old', '+new'] }] }],
  groups: [{ task: { key: '1:2', id: '2', mission: 1, subject: 'Second of ' + sid }, files: [{ file: 'src/' + sid + '.ts', shared: false }] }] });
const type = (box, text) => { box.value = text; box.emit('input'); };
const answerBox = p => p.$('reply-slot').querySelector('textarea');
const ASK = /You have something you have not sent\. Leave anyway\?/;

test('a click on a session with an unsent answer asks first', async () => {
  const p = await open({ cards: [Q('a')] }); type(answerBox(p), 'mine');
  assert.equal(click(p, link(p, 'c'), { ctrlKey: true }), false, 'a new tab still works');
  assert.equal(click(p, link(p, 'c')), true);
  assert.match(p.$('notice').textContent, ASK); assert.equal(where(p), '/s/a'); assert.equal(p.streams.length, 1);
  button(p.$('notice'), 'Stay here').click(); assert.equal(answerBox(p).value, 'mine');
  click(p, link(p, 'c')); button(p.$('notice'), 'Leave').click(); await arrive(p);
  assert.equal(where(p), '/s/c'); assert.equal(p.emitWin('beforeunload'), true, 'a reload here would lose it');
  assert.doesNotMatch(p.$('reply-slot').textContent, /Where in a/);
  click(p, link(p, 'd')); await arrive(p); assert.equal(where(p), '/s/d', 'nothing of its own is unsent, so it does not ask');
  click(p, link(p, 'a')); await arrive(p);
  assert.equal(answerBox(p).value, 'mine', 'the answer waited for its session');
  type(answerBox(p), ''); const other = p.$('reply-slot').querySelectorAll('input').pop(); other.checked = false; other.emit('change');
  assert.equal(p.emitWin('beforeunload'), false, 'cleared');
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
  p.doc.querySelector('[data-feed="changes"]').click(); p.tick(); await settle(p); // drawn once while it is still reading
  assert.match(c.textContent, /why\?/);
  assert.ok(!p.calls.some(x => x.url === '/api/note'));
});

test('changes that were asked for in one session never show in the next', async () => {
  const p = await open(); let answer; const late = new Promise(r => { answer = r; });
  p.win.CockpitReply.getChanges = sid => (sid === 'a' ? late : Promise.resolve({ status: 200, json: () => Promise.resolve(diff(sid)) }));
  p.doc.querySelector('[data-feed="changes"]').click(); await settle(p); // the request is on its way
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
  assert.equal(await go('a'), '/'); assert.ok(p.doc.body.classList.contains('hangar'));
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
    assert.equal(p.$('tip').style.display, 'none'); assert.equal(p.$('live').textContent, 'Opened Session ' + to);
    assert.equal(link(p, to).getAttribute('aria-current'), 'page'); assert.equal(link(p, from).getAttribute('aria-current'), null);
  }
  assert.equal(p.streams.length, 21);
});

const fin = [{ kind: 'task_update', id: '1', status: 'completed' }, { kind: 'task_update', id: '2', status: 'completed' }];
const two = name => events(name, [...fin, { kind: 'prompt', text: 'More for ' + name }, { kind: 'task_create', id: '3', subject: 'Third of ' + name }]);
test('opened rows and the picked mission do not carry over', async () => {
  const m = await open({ ev: { a: two('a'), b: two('b') } });
  assert.match(m.$('rows').textContent, /Third of a/);
  m.$('missions').emit('change', { target: { value: '1' } }); m.tick(); assert.match(m.$('rows').textContent, /Second of a/);
  press(m, 'j'); await arrive(m);
  assert.match(m.$('rows').textContent, /Third of b/, 'the latest mission, not the first');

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

test('the keys work after a choice was picked with the mouse: a radio is not a text field', async () => {
  const p = await open({ cards: [Q('a')] }), radio = p.$('reply-slot').querySelectorAll('input')[0];
  press(p, 'j', { target: radio }); assert.equal(where(p), '/s/b');
});
test('Send says when it is ready', async () => {
  const p = await open({ cards: [Q('a')] }), wait = () => button(shownCard(p), 'Send answer').getAttribute('aria-disabled'), dim = () => !!p.$('reply-slot').querySelector('.rp-wait');
  assert.equal(wait(), 'true'); assert.equal(dim(), true); p.advance(1100); assert.equal(wait(), null); assert.equal(dim(), false);
});
test('opening the session an unsent answer belongs to does not ask', async () => {
  const p = await inSheet(); p.win.confirm = () => true; type(shownCard(p).querySelector('textarea'), 'half'); escape(p);
  click(p, link(p, 'b')); assert.equal(where(p), '/s/b'); assert.doesNotMatch(p.$('notice').textContent, ASK); await arrive(p); assert.equal(shownCard(p).querySelector('textarea').value, 'half');
  const q = await inSheet(); q.win.confirm = () => true; type(shownCard(q).querySelector('textarea'), 'half'); escape(q);
  click(q, link(q, 'a')); assert.equal(where(q), '/'); assert.match(q.$('notice').textContent, ASK, 'another one still does');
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
  assert.equal(p.doc.activeElement, a); assert.deepEqual(inGroup(p, 'needs'), ['a', 'b', 'd', 'new'], 'rows hold still under the keyboard');
  type(find, 'session'); find.focus(); now(p).emit('sessions', LIST); p.tick();
  assert.equal(p.doc.activeElement, find); assert.equal(find.value, 'session');
});

/* ---------- what finishes, or was set up, before the move ---------- */
const LEAVE = async (p, id) => { click(p, link(p, id)); const yes = button(p.$('notice'), 'Leave'); if (yes) yes.click(); await arrive(p); };
// Holds one route's answers back until the test gives them.
const holdBack = (p, url) => { const fetch = p.win.fetch, out = []; p.win.fetch = (u, o) => (u === url ? new Promise(r => { out.push((status, body = {}) => r({ status, ok: status === 200, json: () => Promise.resolve(body) })); }) : fetch(u, o)); return out; };
const status = p => p.$('reply-slot').querySelector('.rp-status').textContent;
const missionNote = p => { const r = p.$('rows').querySelector('[data-key="mission"]'); if (r.querySelector('button').getAttribute('aria-expanded') !== 'true') { r.querySelector('button').click(); p.tick(); } return r; };
const changesBtn = p => p.doc.querySelector('[data-feed="changes"]');

test('leaving again does not ask again, and closing the tab stops asking once the kept answer is sent', async () => {
  const p = await open({ cards: [Q('a')] }); type(answerBox(p), 'mine');
  await LEAVE(p, 'c'); click(p, link(p, 'd'));
  assert.doesNotMatch(p.$('notice').textContent, ASK); await arrive(p); assert.equal(where(p), '/s/d');
  await LEAVE(p, 'a'); p.advance(1100); p.server.cards = [];
  button(p.$('reply-slot'), 'Send answer').click(); await settle(p);
  assert.equal(p.emitWin('beforeunload'), false);
});

test('a move during a replay stops the recording', async () => {
  const p = await open(); p.$('replay-btn').click(); p.advance(500);
  await LEAVE(p, 'b'); p.advance(60e3);
  assert.match(said(p), /Task of b/); assert.doesNotMatch(said(p), /(of|Prompt) a\b/);
});

test('alerts: what the next session already shows is not announced, and the last one\u2019s silence nothing', async () => {
  const at = Date.now(), wait = { kind: 'waiting', text: 'Claude needs your permission to use Bash', t: at };
  const p = await open({ ev: { a: events('a', [wait]), b: events('b', fin) } }), told = [];
  p.win.Notification = class { constructor(title) { told.push(title); } }; p.win.Notification.permission = 'granted';
  p.store['cockpit-notify'] = '1'; p.doc.hidden = true;
  await LEAVE(p, 'b'); assert.deepEqual(told, [], 'its finished mission is old news');
  now(p).emit('ev', wait); p.tick(); assert.deepEqual(told, ['Claude needs you'], 'the same moment, another session');
});

test('"Since you left" does not count from when another session was hidden', async () => {
  const p = await open(), turn = hidden => { p.doc.hidden = hidden; p.doc.on.visibilitychange.forEach(f => f()); };
  turn(true); p.advance(61e3); now(p).emit('next', { id: 'b', auto: true }); await arrive(p);
  now(p).emit('ev', { kind: 'task_update', id: '2', status: 'completed', t: Date.now() + 60e3 }); p.tick(); turn(false);
  assert.equal(p.$('since').hidden, true);
});

test('an offered session is not offered again after a move', async () => {
  const p = await open(); now(p).emit('next', { id: 'x', project: 'acme', label: 'Offered', auto: false });
  assert.match(p.$('notice').textContent, /Offered/);
  await LEAVE(p, 'b'); assert.doesNotMatch(p.$('notice').textContent, /Offered/);
});

test('the row marked by a question is not marked in the next session', async () => {
  const p = await open({ cards: [Q('a')] }), marked = () => !!p.$('rows').querySelector('[data-key="1:2"]').querySelector('.wd') && /Needs you/.test(p.$('rows').querySelector('[data-key="1:2"]').textContent);
  p.tick(); assert.ok(marked());
  await LEAVE(p, 'b'); assert.ok(!marked()); assert.ok(p.$('slot-home').contains(p.$('reply-slot')));
});

for (const [name, code, words] of [['sent', 200, /queued|picked/i], ['not sent', 500, /Not sent/]]) test('a note that ends up ' + name + ' after the move says nothing in the next session', async () => {
  const p = await open(), out = holdBack(p, '/api/note'), r = missionNote(p);
  button(r, 'Write a note to Claude').click(); type(r.querySelector('textarea'), 'Use the new API'); p.advance(1100); button(r, 'Send note').click(); await settle(p);
  await LEAVE(p, 'b'); out[0](code); await settle(p);
  assert.equal(status(p), ''); assert.doesNotMatch(p.$('rows').textContent, words);
  await LEAVE(p, 'a'); if (code !== 200) assert.equal(missionNote(p).querySelector('textarea').value, 'Use the new API');
});
test('a note that is picked up after the move is not announced in the next session', async () => {
  const p = await open(), r = missionNote(p), n = state => ({ a: [{ id: 'n1', task: null, text: 'Hi', state }] });
  p.server.notes = n('queued'); now(p).emit('replies', {}); await settle(p);
  await LEAVE(p, 'b'); p.server.notes = n('picked'); now(p).emit('replies', {}); await settle(p);
  assert.equal(status(p), '');
});

test('a comment that is sent after the move goes to its own session and shows nothing in the next', async () => {
  const p = await open(), out = holdBack(p, '/api/note'), c = p.$('changes');
  changesBtn(p).click(); await settle(p); c.querySelector('.rv-head').click(); c.querySelector('.rv-add').click();
  type(c.querySelector('textarea'), 'why?'); p.tick();
  assert.match(changesBtn(p).textContent, /unsent comments/);
  button(c, 'Add comment').click(); button(c, 'Send 1 comment').click(); await settle(p);
  click(p, link(p, 'b')); button(p.$('notice'), 'Leave').click();
  assert.equal(c.textContent, '', 'gone at once'); assert.equal(changesBtn(p).textContent, 'Changes');
  await arrive(p); changesBtn(p).click(); await settle(p);
  out[0](200); await settle(p);
  assert.match(c.textContent, /src\/b\.ts/); assert.doesNotMatch(c.textContent, /Note sent|why\?/);
  await LEAVE(p, 'a'); assert.equal(changesBtn(p).textContent, 'Changes', 'nothing is left to send');
});

test('an answer that arrives after the move says nothing in the next session', async () => {
  const p = await open({ cards: [Q('a')] }), out = holdBack(p, '/api/reply');
  p.advance(1100); type(answerBox(p), 'mine'); button(p.$('reply-slot'), 'Send answer').click();
  await LEAVE(p, 'b'); p.server.cards = []; out[0](200, { ok: true }); await settle(p);
  assert.equal(status(p), ''); assert.equal(p.emitWin('beforeunload'), false);
});

test('a failed send is still told after two moves, but not once the question has closed', async () => {
  for (const closed of [false, true]) {
    const p = await open({ cards: [Q('a')] }), out = holdBack(p, '/api/reply');
    p.advance(1100); if (closed) type(answerBox(p), 'mine');
    button(p.$('reply-slot'), closed ? 'Send answer' : 'Answer in the terminal').click();
    await LEAVE(p, 'b'); out[0](500); await settle(p); await LEAVE(p, 'c');
    if (closed) { p.server.cards = []; now(p).emit('replies', {}); await settle(p); }
    await LEAVE(p, 'a');
    if (closed) { assert.doesNotMatch(status(p), /Not sent/); assert.equal(answerBox(p).value, 'mine'); assert.match(p.$('reply-slot').textContent, /Already answered/); }
    else assert.match(status(p), /Not sent/);
  }
});

for (const comment of [true, false]) test('a plan is where you left it when you come back, ' + (comment ? 'with' : 'without') + ' a comment', async () => {
  const p = await open({ cards: [{ id: 'p1', sid: 'a', agent: null, tool: 'ExitPlanMode', t: T, plan: '# Plan\n\n1. One' }] });
  const card = () => p.$('reply-slot').querySelector('.rp-scroll');
  p.advance(1100); if (comment) { button(p.$('reply-slot'), 'Add a comment').click(); type(answerBox(p), 'hm'); }
  card().scrollTop = 240; const was = card();
  await LEAVE(p, 'b'); assert.equal(card(), null); await LEAVE(p, 'c');
  await LEAVE(p, 'a'); assert.ok(card() === was); assert.ok(p.$('slot-home').contains(was)); assert.equal(was.scrollTop, 240);
});

/* ---------- one page at a time, and the sheet (the Desk) ---------- */
const pill = (p, id) => p.$('session-list').querySelector(`[data-id="${id}"] .ses-ask`);
const sheet = p => p.doc.body.children.find(e => e.className === 'sheet');
const shownCard = p => [...p.$('reply-slot').querySelectorAll('.rp-card')].find(c => !c.hidden);
const inSheet = async (o = {}) => { const p = await open({ path: '/', phone: true, cards: [Q('a'), Q('b')], ...o }); pill(p, 'b').click(); return p; };
const escape = p => p.doc.on.keydown.slice().forEach(f => f({ key: 'Escape', target: p.doc.body, preventDefault() {}, stopPropagation() {} }));

test('on a phone the open session covers the list; Back leads to it and asks about an unsent answer', async () => {
  const p = await open({ phone: true, cards: [Q('a')] });
  assert.equal(p.$('sessions').getAttribute('inert'), ''); assert.equal(p.$('page').getAttribute('data-back'), '');
  type(answerBox(p), 'mine'); p.$('back-btn').click(); assert.equal(where(p), '/s/a'); assert.match(p.$('notice').textContent, ASK);
  button(p.$('notice'), 'Leave').click();
  assert.equal(where(p), '/'); assert.equal(p.$('sessions').getAttribute('inert'), null); assert.equal(p.$('page').getAttribute('data-back'), null);
  assert.ok(p.doc.activeElement === link(p, 'a'), 'the keyboard is on the session it came from');
  const wide = await open(); assert.equal(wide.$('sessions').getAttribute('inert'), null);
});
test('the tab bar shows the list or all sessions', async () => {
  const p = await open({ path: '/', phone: true }), tab = n => p.doc.querySelector(`[data-tab="${n}"]`), on = () => p.doc.body.classList.contains('clock');
  assert.equal(on(), false); tab('clock').click(); assert.equal(on(), true); assert.equal(tab('clock').getAttribute('aria-current'), 'true'); assert.equal(where(p), '/');
  click(p, link(p, 'c')); assert.equal(on(), false, 'Back leads to the list');
});
test('Answer opens that session\'s question in a sheet; closing asks when it is half typed and puts the card back with its text', async () => {
  const p = await inSheet(); let asked = 0, yes = false; p.win.confirm = () => { asked++; return yes; };
  assert.ok(sheet(p).contains(p.$('reply-slot')));
  const box = [...p.$('reply-slot').querySelectorAll('.rp-card')].find(c => !c.hidden).querySelector('textarea');
  assert.match(sheet(p).textContent, /Where in b/);
  press(p, 'a'); press(p, 'j'); press(p, '/'); assert.equal(where(p), '/'); assert.ok(sheet(p), 'shortcuts do nothing');
  type(box, 'half a'); escape(p); assert.equal(asked, 1); assert.ok(sheet(p), 'stays');
  yes = true; escape(p);
  assert.ok(!sheet(p)); assert.ok(p.$('slot-home').contains(p.$('reply-slot'))); assert.equal(box.value, 'half a');
  assert.ok(p.doc.activeElement === link(p, 'b'));
});
test('a permission over a question: the row says the permission and still opens the question; the sheet follows the question', async () => {
  const p = await inSheet(), line = () => link(p, 'b').textContent, put = state => { now(p).emit('sessions', [S('a', 'question'), S('b', state)]); p.tick(); };
  const card = () => [...p.$('reply-slot').querySelectorAll('.rp-card')].find(c => !c.hidden), was = card();
  type(was.querySelector('textarea'), 'half');
  put('permission'); assert.doesNotMatch(line(), /Where in b/); assert.equal(pill(p, 'b').hidden, false); assert.ok(sheet(p) && card() === was);
  put('question'); assert.match(line(), /Where in b/); assert.ok(sheet(p) && card() === was);
  p.server.cards = [Q('a')]; now(p).emit('replies', {}); await settle(p); assert.match(card().textContent, /Already answered/); assert.ok(sheet(p) && card() === was);
  p.server.cards = [Q('a'), Q('b', { id: 'q-b2' })]; now(p).emit('replies', {}); await settle(p); assert.doesNotMatch(card().textContent, /Already answered/); assert.equal(card().querySelector('textarea').value, 'half');
});
test('a sent answer closes the sheet and says so; so does Later', async () => {
  const p = await inSheet(); p.advance(1100);
  const card = [...p.$('reply-slot').querySelectorAll('.rp-card')].find(c => !c.hidden), pick = card.querySelectorAll('input')[0];
  pick.checked = true; pick.emit('change'); button(card, 'Send answer').click(); await settle(p);
  assert.ok(!sheet(p)); assert.equal(p.$('toast').textContent, 'Answer sent'); assert.equal(p.$('live').textContent, 'Answer sent');
  assert.ok(p.$('slot-home').contains(p.$('reply-slot')));
  const q = await inSheet(); q.advance(1100); button([...q.$('reply-slot').querySelectorAll('.rp-card')].find(c => !c.hidden), 'Later').click();
  assert.ok(!sheet(q)); assert.deepEqual(inGroup(q, 'later'), ['b']);
});
test('the browser\'s Back over a sheet closes the sheet and stays; a half-typed answer asks there, not in the notice behind it', async () => {
  const p = await open({ path: '/s/c', phone: true, cards: [Q('a'), Q('b')] }); let yes = false, asked = 0; p.win.confirm = () => { asked++; return yes; };
  p.$('back-btn').click(); await arrive(p); assert.equal(where(p), '/'); pill(p, 'b').click(); type(shownCard(p).querySelector('textarea'), 'half');
  p.win.history.back(); assert.equal(where(p), '/'); assert.equal(asked, 1); assert.ok(sheet(p)); assert.doesNotMatch(p.$('notice').textContent, ASK);
  yes = true; p.win.history.back(); assert.equal(where(p), '/'); assert.ok(!sheet(p)); assert.ok(p.$('slot-home').contains(p.$('reply-slot')));
  p.win.history.back(); assert.match(p.$('notice').textContent, ASK, 'without a sheet the page asks as before');
});
test('an answer that arrives late does not close the sheet of another question', async () => {
  const p = await inSheet(), out = holdBack(p, '/api/reply'); p.win.confirm = () => true; p.advance(1100);
  const pick = shownCard(p).querySelectorAll('input')[0]; pick.checked = true; pick.emit('change'); button(shownCard(p), 'Send answer').click();
  escape(p); pill(p, 'a').click(); assert.match(shownCard(p).textContent, /Where in a/);
  p.server.cards = [Q('a')]; out[0](200, { ok: true }); await settle(p);
  assert.ok(sheet(p)); assert.match(shownCard(p).textContent, /Where in a/); assert.notEqual(p.$('toast').textContent, 'Answer sent');
});
test('a sheet with no card left closes', async () => {
  const p = await inSheet({ cards: [Q('b')] }); type(shownCard(p).querySelector('textarea'), 'half');
  p.server.cards = []; now(p).emit('replies', {}); await settle(p); assert.ok(sheet(p)); assert.match(shownCard(p).textContent, /Already answered/);
  p.advance(1100); button(shownCard(p), 'Dismiss').click(); assert.ok(!sheet(p)); assert.ok(p.$('slot-home').contains(p.$('reply-slot')));
});
test('a plan half read in a sheet is where it was when the sheet opens again, also where the page behind is not drawn', async () => {
  const plan = { id: 'p1', sid: 'b', agent: null, tool: 'ExitPlanMode', t: T, plan: '# Plan\n\n1. One' };
  const p = await inSheet({ cards: [plan] }), scroll = p.$('reply-slot').querySelector('.rp-scroll'); let top = 0;
  Object.defineProperty(scroll, 'scrollTop', { get: () => top, set: v => { top = sheet(p) && sheet(p).contains(scroll) ? v : 0; } }); // display: none has no scroll
  scroll.scrollTop = 240; escape(p); assert.ok(!sheet(p)); assert.equal(top, 0); p.advance(1100);
  pill(p, 'b').click(); assert.equal(top, 240);
});
test('the next question in a sheet says whose it is when that is another session', async () => {
  const p = await inSheet(), at = () => p.$('reply-slot').querySelector('.rp-where'); type(shownCard(p).querySelector('textarea'), 'half');
  assert.equal(at().classList.contains('rp-other'), false);
  p.server.cards = [Q('a')]; now(p).emit('replies', {}); await settle(p); p.advance(1100); button(shownCard(p), 'Next question').click();
  assert.match(shownCard(p).textContent, /Where in a/); assert.equal(at().classList.contains('rp-other'), true); assert.match(at().textContent, /Session a/);
});
test('/ on the Clock tab goes to the Sessions tab first', async () => {
  const p = await open({ path: '/', phone: true }); p.doc.querySelector('[data-tab="clock"]').click(); press(p, '/');
  assert.equal(p.doc.body.classList.contains('clock'), false); assert.ok(p.doc.activeElement === p.$('session-list').querySelector('input'));
});

/* ---------- the clock first on All sessions ---------- */
const css = () => ['index.html', 'reply.css'].map(f => require('fs').readFileSync(require('path').join(__dirname, '..', 'mission-cockpit', 'web', f), 'utf8')).join('\n');
const onClock = async (o = {}) => { const p = await open({ path: '/', phone: true, cards: [Q('a'), Q('b')], ...o }); p.doc.querySelector('[data-tab="clock"]').click(); p.tick(); return p; };
const send = p => { p.advance(1100); const pick = shownCard(p).querySelectorAll('input')[0]; pick.checked = true; pick.emit('change'); button(shownCard(p), 'Send answer').click(); };
test('All sessions: a long plan or question scrolls inside its card, and only there', async () => {
  assert.match(css(), /\.hangar #slot-home \.rp-scroll,\.hangar #slot-home \.rp-title\{max-height:min\(30vh,240px\)/);
  assert.match(css(), /\.listed\.hangar #slot-home\{display:none\}/, 'below 1050 px the clock is alone');
  const p = await open({ path: '/', cards: [Q('a')] }), title = shownCard(p).querySelector('.rp-title');
  assert.notEqual(title.tabIndex, 0);
  title.scrollHeight = 900; title.clientHeight = 240; p.advance(1000); assert.equal(title.tabIndex, 0, 'the keyboard can scroll it');
});
test('a question that arrives on the Clock tab shows on its lane, which leads to the card; N does too', async () => {
  for (const go of [p => click(p, p.$('shared-clock').querySelector('[data-id="c"]')), p => press(p, 'n')]) {
    const p = await onClock({ cards: [], list: [S('c', 'working')] }); assert.equal(p.$('status').textContent, '1 working');
    p.server.cards = [Q('c')]; now(p).emit('sessions', [S('c', 'question')]); now(p).emit('replies', {}); await settle(p);
    assert.equal(p.$('status').textContent, '1 needs you'); assert.equal(p.$('waiting').style.display, 'none');
    go(p); await arrive(p); assert.equal(where(p), '/s/c'); assert.match(shownCard(p).textContent, /Where in c/); assert.ok(p.$('slot-home').contains(shownCard(p)));
  }
});
test('an answer that fails after its sheet was closed is told on both tabs until it is seen to', async () => {
  const p = await inSheet(), out = holdBack(p, '/api/reply'); p.win.confirm = () => true; type(shownCard(p).querySelector('textarea'), 'mine'); send(p); escape(p);
  out[0](500); await settle(p); assert.match(p.$('notice').textContent, /Session b.*Not sent/); assert.equal(p.$('notice').style.display, 'flex');
  p.doc.querySelector('[data-tab="clock"]').click(); p.tick(); assert.match(p.$('notice').textContent, /Not sent/);
  button(p.$('notice'), 'Show it').click(); p.tick(); assert.ok(sheet(p)); assert.equal(shownCard(p).querySelector('textarea').value, 'mine'); assert.doesNotMatch(p.$('notice').textContent, /Not sent/);
  send(p); assert.equal(out.length, 2); escape(p); p.server.cards = [Q('a')]; out[1](200, { ok: true }); await settle(p);
  assert.equal(p.$('toast').textContent, 'Answer sent'); assert.equal(p.$('live').textContent, 'Answer sent'); assert.doesNotMatch(p.$('notice').textContent, /Not sent/);
});
test('text typed for a question that was answered elsewhere can still be reached from the list', async () => {
  const p = await inSheet(); p.win.confirm = () => true; type(shownCard(p).querySelector('textarea'), 'mine'); escape(p);
  p.server.cards = [Q('a')]; now(p).emit('replies', {}); await settle(p); assert.match(p.$('notice').textContent, /Already answered\. What you typed is still here/);
  button(p.$('notice'), 'Show it').click(); assert.ok(sheet(p)); assert.equal(shownCard(p).querySelector('textarea').value, 'mine');
  p.advance(1100); button(shownCard(p), 'Dismiss').click(); p.tick(); assert.doesNotMatch(p.$('notice').textContent, /What you typed/);
});
test('a plan under a permission keeps its Review button', async () => {
  const p = await open({ path: '/', phone: true, list: [S('b', 'permission')], cards: [{ id: 'p1', sid: 'b', agent: null, tool: 'ExitPlanMode', t: T, plan: '# Plan' }] });
  assert.equal(pill(p, 'b').hidden, false); assert.equal(pill(p, 'b').textContent, 'Review'); assert.match(link(p, 'b').textContent, /Line b/);
  pill(p, 'b').click(); assert.ok(sheet(p)); assert.equal(where(p), '/');
});
test('a sheet that another part of the page opened is left alone', async () => {
  const p = await open({ path: '/s/c', phone: true }); p.$('back-btn').click(); await arrive(p);
  p.win.CockpitMotion.sheet(p.doc.createElement('div'), null); p.tick(); assert.ok(sheet(p));
  p.win.history.back(); assert.equal(where(p), '/s/c');
});

/* ---------- nothing goes out by a tap that was meant for what was there before ---------- */
const PLAN = sid => ({ id: 'p-' + sid, sid, agent: null, tool: 'ExitPlanMode', t: T, plan: '# Plan\n\n1. One' });
const inPlace = p => { const d = p.doc.createElement('div'); d.textContent = 'A banner'; p.$('page').insertBefore(d, p.$('slot-home')); return d; };
const pickOne = p => { const i = shownCard(p).querySelectorAll('input')[0]; i.checked = true; i.emit('change'); };
const comment = p => { button(shownCard(p), 'Add a comment').click(); type(shownCard(p).querySelector('textarea'), 'hm'); };
const ways = { // each starts with b's card on screen, or in a sheet below 1050 px, long enough to be live
  'its session is tapped in the list while its card is the current one': [true, p => { escape(p); p.advance(1100); pill(p, 'b').click(); }],
  'the sheet is closed and opened again': [true, p => { escape(p); pill(p, 'b').click(); }],
  'Show it in the notice': [true, async p => { const out = holdBack(p, '/api/reply'); button(shownCard(p), 'Answer in the terminal').click(); escape(p); out[0](500); await settle(p); p.advance(1100); button(p.$('notice'), 'Show it').click(); }],
  'the card goes home when the sheet closes': [true, p => { escape(p); }],
  'Next and Previous': [false, p => { button(p.$('reply-slot'), 'Next').click(); p.advance(1100); button(p.$('reply-slot'), 'Previous').click(); }],
  'it takes the place of one that was answered': [false, async p => { button(p.$('reply-slot'), 'Next').click(); p.advance(1100); pickOne(p); button(shownCard(p), 'Send answer').click(); await settle(p); p.advance(1100); button(shownCard(p), p.server.cards[1].plan ? 'Next plan' : 'Next question').click(); }],
  'something appears above it': [false, p => { inPlace(p); p.frame(); }],
  'something appears above it and no frame was drawn yet': [false, p => { inPlace(p); }],
  'something above it goes': [false, p => { const d = inPlace(p); p.advance(1100); p.advance(1100); d.remove(); p.frame(); }],
  'its session is opened': [false, async p => { click(p, link(p, 'b')); await arrive(p); }],
  'all sessions are opened from its session': [false, async p => { click(p, link(p, 'b')); await arrive(p); p.advance(1100); press(p, 'a'); button(p.$('notice'), 'Leave').click(); await arrive(p); }],
  'the tab comes back into view': [false, p => { p.doc.on.visibilitychange.forEach(f => f()); }]
};
for (const [way, [phone, go]] of Object.entries(ways)) for (const kind of ['question', 'plan']) test('a card is not live for a second when ' + way + ', ' + kind, async () => {
  const p = await open({ path: '/', phone, list: [S('b', kind, { view: { holds: 1 } }), S('a', 'question')], cards: [Q('a', { t: T + 5 }), kind === 'plan' ? PLAN('b') : Q('b')] });
  p.win.confirm = () => true; if (phone) pill(p, 'b').click();
  p.advance(1100); (kind === 'plan' ? comment : pickOne)(p);
  p.advance(1100); await go(p);
  const names = kind === 'plan' ? ['Send back', 'Answer in the terminal', 'Approve plan'] : ['Send answer', 'Answer in the terminal'], replies = () => p.calls.filter(c => c.url === '/api/reply').length, was = replies();
  const live = () => [...shownCard(p).querySelectorAll('button')].filter(b => names.includes(b.textContent) && !b.disabled).map(b => b.textContent);
  assert.deepEqual(live().sort(), [...names].sort(), 'they are there to be tapped');
  p.advance(600);
  for (const n of names) button(shownCard(p), n).click();
  await settle(p); assert.equal(replies(), was); if (kind === 'plan') assert.equal(shownCard(p).querySelector('.rp-warn').hidden, true); assert.ok(p.$('reply-slot').querySelector('.rp-wait'), 'and it looks so');
  p.advance(1100); button(shownCard(p), 'Answer in the terminal').click(); await settle(p);
  if (!/Show it/.test(way)) assert.equal(replies(), was + 1);
});
test('your own typing and picking do not hold Send back', async () => {
  const p = await open({ cards: [Q('a')] }); p.advance(1100);
  const d = inPlace(p); pickOne(p); p.frame(); // the pick itself moved it
  button(shownCard(p), 'Send answer').click(); await settle(p); assert.equal(p.calls.filter(c => c.url === '/api/reply').length, 1); d.remove();
});

// What a browser sends: to the page first, then to the element. The page's clock runs between a press and its click.
const act = (p, el, type, ev) => { const e = { target: el, button: 0, isPrimary: true, detail: 1, preventDefault() {}, ...ev }; (p.doc.on[type] || []).forEach(f => f(e)); el.emit(type, e); };
const tap = (p, el, held = 60) => { act(p, el, 'pointerdown'); p.advance(held); act(p, el, 'pointerup'); act(p, el, 'click'); };
const key = (p, el, k, ev) => { act(p, el, 'keydown', { key: k, ...ev }); if (k === 'Enter') act(p, el, 'click', { detail: 0 }); };
const up = (p, el, k) => { act(p, el, 'keyup', { key: k }); if (k === ' ') act(p, el, 'click', { detail: 0 }); };
const sendBtn = p => button(shownCard(p), 'Send answer');
const picked = async () => { const p = await open({ cards: [Q('a')] }); p.advance(1100); pickOne(p); return p; };
const went = async p => { await settle(p); return p.calls.filter(c => c.url === '/api/reply').length; };
test('Stay here tapped twice sends nothing of what lies under it; a later tap does', async () => {
  const p = await picked(); click(p, link(p, 'b')); p.advance(1100);
  tap(p, button(p.$('notice'), 'Stay here')); assert.ok(p.$('reply-slot').querySelector('.rp-wait'), 'and it looks so');
  p.advance(590); tap(p, sendBtn(p)); assert.equal(await went(p), 0);
  p.advance(1100); tap(p, sendBtn(p)); assert.equal(await went(p), 1);
});
test('Enter on Stay here, pressed again or held, does not send when the focus is back on Send; Enter does later', async () => {
  for (const held of [false, true]) {
    const p = await picked(); sendBtn(p).focus(); press(p, 'n'); if (!p.$('notice').querySelector('#leave-no')) click(p, link(p, 'b')); p.advance(1100);
    key(p, p.doc.activeElement, 'Enter'); assert.equal(p.doc.activeElement, sendBtn(p));
    if (held) for (let i = 0; i < 50; i++) { p.advance(40); key(p, sendBtn(p), 'Enter', { repeat: true }); }
    else { up(p, sendBtn(p), 'Enter'); p.advance(300); key(p, sendBtn(p), 'Enter'); }
    assert.equal(await went(p), 0); up(p, sendBtn(p), 'Enter');
    p.advance(1100); key(p, sendBtn(p), 'Enter'); assert.equal(await went(p), 1);
  }
});
test('it is the press that counts, not the release, with the mouse and with Space', async () => {
  for (const how of ['mouse', 'Space']) {
    const p = await picked(), press = held => { if (how === 'mouse') return tap(p, sendBtn(p), held); key(p, sendBtn(p), ' '); for (let t = 0; t < held; t += 100) { p.advance(100); key(p, sendBtn(p), ' ', { repeat: true }); } up(p, sendBtn(p), ' '); };
    p.doc.on.visibilitychange.forEach(f => f()); p.advance(700); press(500); assert.equal(await went(p), 0, how);
    p.advance(600); press(700); assert.equal(await went(p), 1, how + ', a long press when it is live');
  }
});
test('a press that came to nothing does not hold a click that has none, as from a screen reader', async () => {
  for (const end of ['pointercancel', 'pointerup', 'keyup', 'blur']) {
    const p = await picked(); p.doc.on.visibilitychange.forEach(f => f());
    if (end === 'keyup') { act(p, answerBox(p), 'keydown', { key: 'Enter' }); act(p, answerBox(p), 'keyup', { key: 'Enter' }); }
    else { act(p, sendBtn(p), 'pointerdown'); if (end === 'blur') p.emitWin('blur'); else act(p, sendBtn(p), end); }
    p.advance(1100); act(p, sendBtn(p), 'click', { detail: 0 }); assert.equal(await went(p), 1, end);
  }
  const p = await picked(); p.doc.on.visibilitychange.forEach(f => f()); p.advance(900); // on a phone the click comes a moment after the finger is up
  act(p, sendBtn(p), 'pointerdown'); p.advance(60); act(p, sendBtn(p), 'pointerup'); p.advance(200); act(p, sendBtn(p), 'click'); assert.equal(await went(p), 0);
});
test('the click that brings the window back does not send; the next one does, and a focus that was never lost holds nothing', async () => {
  const p = await picked(); p.emitWin('blur'); p.advance(5000); p.emitWin('focus'); tap(p, sendBtn(p)); assert.equal(await went(p), 0);
  p.advance(1100); tap(p, sendBtn(p)); assert.equal(await went(p), 1);
  const q = await picked(); q.emitWin('focus'); tap(q, sendBtn(q)); assert.equal(await went(q), 1);
});
test('a click in the card or typing in it does not hold Send', async () => {
  const p = await open({ cards: [Q('a')] }); p.advance(1100);
  tap(p, shownCard(p).querySelectorAll('input')[0]); pickOne(p); tap(p, sendBtn(p)); assert.equal(await went(p), 1);
  const q = await open({ cards: [Q('a')] }); q.advance(1100); tap(q, answerBox(q)); act(q, answerBox(q), 'keydown', { key: 'Enter' }); type(answerBox(q), 'mine\n'); act(q, answerBox(q), 'keyup', { key: 'Enter' });
  tap(q, sendBtn(q)); assert.equal(await went(q), 1);
});
test('a note opens at once after a click on its row, and a second click of a double one leaves it open', async () => {
  const p = await open(), row = () => p.$('rows').querySelector('[data-key="1:2"]'); p.advance(1100);
  tap(p, row().querySelector('.txt')); p.frame(); const b = button(row(), 'Write a note to Claude'); act(p, b, 'click'); act(p, b, 'click', { detail: 2 }); assert.equal(b.getAttribute('aria-expanded'), 'true');
  act(p, b, 'click'); assert.equal(b.getAttribute('aria-expanded'), 'false');
});

/* ---------- a server that is away ---------- */
test('a session opened with the server gone says so, and does not say it has no tasks', async () => {
  const p = await open(); click(p, link(p, 'b')); now(p).onerror(); p.tick();
  assert.match(p.$('notice').textContent, /Can't reach the cockpit\. Trying again\./);
  assert.doesNotMatch(p.$('cockpit').textContent, /No tasks yet/); assert.equal(p.$('mission-name').textContent, 'Session b'); assert.ok(p.doc.body.classList.contains('blank'), 'nor whose turn it is');
  now(p).onopen(); assert.doesNotMatch(p.$('notice').textContent, /Can't reach/);
  await arrive(p); assert.match(p.$('rows').textContent, /Task of b/); assert.equal(p.doc.body.classList.contains('blank'), false);
  press(p, 'a'); now(p).onerror(); assert.match(p.$('notice').textContent, /Can't reach/); now(p).onopen(); assert.doesNotMatch(p.$('notice').textContent, /Can't reach/);
});
test('the question about leaving goes once nothing is unsent', async () => {
  const p = await open({ cards: [Q('a')] }); type(answerBox(p), 'mine'); click(p, link(p, 'b')); assert.match(p.$('notice').textContent, ASK);
  type(answerBox(p), ''); p.tick(); assert.doesNotMatch(p.$('notice').textContent, ASK); assert.equal(where(p), '/s/a');
  type(answerBox(p), 'again'); p.tick(); assert.doesNotMatch(p.$('notice').textContent, ASK, 'nobody asked to leave now');
});

/* ---------- with motion on ---------- */
const drag = (el, x0, x1) => [['pointerdown', x0, 0], ['pointermove', x1, 50], ['pointerup', x1, 100]].forEach(([k, x, t]) => el.emit(k, { type: k, clientX: x, isPrimary: true, button: 0, pointerId: 1, timeStamp: t }));
test('a swipe from the edge goes back once the page is out of sight; opening another session first calls that off', async () => {
  const p = await open({ phone: true, motion: true }), off = () => p.$('page').classList.contains('off');
  drag(p.$('page'), 10, 200); assert.equal(off(), true); assert.equal(where(p), '/s/a');
  p.advance(500); assert.equal(where(p), '/');
  const q = await open({ phone: true, motion: true }); drag(q.$('page'), 10, 200);
  press(q, 'j'); assert.equal(where(q), '/s/b'); await arrive(q); q.advance(600);
  assert.equal(where(q), '/s/b'); assert.equal(q.$('page').classList.contains('off'), false);
});
test('a swipe on a row that needs you leaves its Later button in sight; Later glides the rows', async () => {
  const p = await open({ path: '/', phone: true, motion: true }), face = p.$('session-list').querySelector('[data-id="a"] .ses-face');
  drag(face, 200, 60); assert.equal(face.style.transform, 'translateX(-88px)');
  p.doc.motion.length = 0; p.$('session-list').querySelector('[data-later="a"]').click();
  assert.deepEqual(inGroup(p, 'later'), ['a']); assert.ok(p.doc.motion.some(m => m.el.getAttribute('data-id') === 'a' && /translateY/.test(m.frames[0].transform)));
});
test('a new order from the server glides the rows', async () => {
  const p = await open({ path: '/', motion: true, list: [S('a', 'working'), S('b', 'working', { last: T - 5 })] }); p.doc.motion.length = 0;
  now(p).emit('sessions', [S('a', 'working', { last: T - 9 }), S('b', 'working')]); p.tick();
  assert.deepEqual(inGroup(p, 'working'), ['b', 'a']); assert.ok(p.doc.motion.some(m => m.el.getAttribute('data-id') === 'b'));
});
test('a session opened while a sheet still fades has its card at once', async () => {
  const p = await inSheet({ motion: true }); escape(p); assert.ok(sheet(p), 'fading');
  click(p, link(p, 'a')); assert.ok(!sheet(p)); await arrive(p);
  assert.ok(p.$('page').contains(p.$('reply-slot'))); assert.match(shownCard(p).textContent, /Where in a/);
});
test('where the page is not paired, or for a permission, the row leads to the session', async () => {
  const p = await open({ path: '/', phone: true, store: {} }); pill(p, 'a').click();
  assert.equal(where(p), '/s/a'); assert.ok(!sheet(p));
  const q = await open({ path: '/', phone: true, list: [S('a', 'permission'), S('b', 'plan')] });
  assert.equal(pill(q, 'a').hidden, true); assert.equal(pill(q, 'b').textContent, 'Review');
});
test('only a row that needs you can be swiped to Later, and Later says what it did', async () => {
  const p = await open({ path: '/', phone: true }), face = id => p.$('session-list').querySelector(`[data-id="${id}"] .ses-face`);
  assert.deepEqual(['a', 'b', 'c', 'd'].map(id => face(id).getAttribute('data-swipe')), ['a', 'b', null, null]);
  p.$('session-list').querySelector('[data-later="a"]').click();
  assert.match(p.$('live').textContent, /Set aside/); assert.equal(face('a').getAttribute('data-swipe'), null);
});

/* ---------- sessions without tasks ---------- */
test('a half-typed note on a session without tasks waits for it, also from one such session to another', async () => {
  const chat = n => [{ kind: 'session_start', cwd: '/code/' + n, source: 'startup' }, { kind: 'prompt', text: 'Ask of ' + n }, { kind: 'tool', name: 'Read', summary: n, file: n + '.js' }].map((e, i) => ({ t: T - 5000 + i, ...e }));
  const p = await open({ ev: { a: chat('a'), b: chat('b') } }), box = () => p.$('turns-note').querySelector('textarea');
  button(p.$('turns'), 'Write a note to Claude').click(); type(box(), 'half a'); const was = p.$('turns-list').querySelector('section');
  click(p, link(p, 'b')); button(p.$('notice'), 'Leave').click();
  assert.equal(p.$('turns').textContent, '', 'empty before b has answered'); p.tick();

  await arrive(p);
  assert.match(p.$('turns-list').textContent, /Ask of b/); assert.ok(p.$('turns-list').querySelector('section') !== was);
  assert.equal(box().value, '');
  p.advance(1); now(p).emit('ev', { kind: 'task_create', id: '1', subject: 'First of b', t: Date.now() }); p.tick();
  assert.equal(p.$('rows').querySelector('[data-key="mission"] .txt').getAttribute('aria-expanded'), 'false', 'nobody opened it here');
  await LEAVE(p, 'a'); assert.equal(box().value, 'half a'); assert.match(p.$('turns-list').textContent, /Ask of a/);
});

/* ---------- rows under the pointer ---------- */
const W = (id, last, state = 'working') => S(id, state, { last: T - last * 1e3 });
test('rows keep their order under the pointer; new ones go last, a change of group still moves, and leaving sorts', async () => {
  const p = await open({ list: [W('a', 1), W('b', 2), W('c', 3)] }), el = p.$('session-list'), put = l => { now(p).emit('sessions', l); p.tick(); };
  el.emit('pointerenter');
  put([W('c', 0), W('new', 0), W('b', 1, 'question'), W('a', 5)]);
  assert.deepEqual([inGroup(p, 'needs'), inGroup(p, 'working')], [['b'], ['a', 'c', 'new']]);
  el.emit('pointerleave'); assert.deepEqual(inGroup(p, 'working'), ['c', 'new', 'a']);
});
test('rows keep their order while the keyboard is on one, but not after a click with the mouse', async () => {
  const p = await open({ list: [W('a', 1), W('b', 2)] }), el = p.$('session-list'), put = l => { now(p).emit('sessions', l); p.tick(); };
  link(p, 'a').focus(); put([W('b', 0), W('a', 5)]); assert.deepEqual(inGroup(p, 'working'), ['a', 'b']);
  p.doc.activeElement = null; p.tick(); assert.deepEqual(inGroup(p, 'working'), ['b', 'a']);
  el.emit('pointerenter'); link(p, 'a').focus(); el.emit('pointerleave');
  put([W('a', 0), W('b', 5)]); assert.deepEqual(inGroup(p, 'working'), ['a', 'b'], 'the mouse has gone');
  link(p, 'a').emit('keydown', { key: 'j' }); press(p, 'j', { target: link(p, 'a') }); await arrive(p);
  put([W('b', 0), W('a', 5)]); assert.deepEqual(inGroup(p, 'working'), ['b', 'a'], 'J after a click does not hold it either');
  link(p, 'b').focus(); put([W('a', 0), W('b', 5)]); assert.deepEqual(inGroup(p, 'working'), ['b', 'a'], 'Tab to another row does');
});
for (const how of ['pointer', 'focus']) test('a session that finishes stays in sight with 30 earlier ones, held by the ' + how, async () => {
  const old = Array.from({ length: 30 }, (_, i) => W('e' + i, 100 + i, 'turn'));
  const p = await open({ list: [W('a', 1), ...old] }), a = link(p, 'a');
  if (how === 'pointer') p.$('session-list').emit('pointerenter'); else a.focus();
  now(p).emit('sessions', [W('a', 0, 'done'), ...old]); p.tick();
  assert.equal(inGroup(p, 'earlier').length, 30); assert.equal(inGroup(p, 'earlier').pop(), 'a', 'last, but not behind Show all');
  assert.ok(link(p, 'a') === a); if (how === 'focus') assert.ok(p.doc.activeElement === a);
});
test('a search sorts afresh, also with the pointer over the list', async () => {
  const p = await open({ list: [W('a', 1), W('b', 2), W('c', 3)] }), el = p.$('session-list'), find = el.querySelector('input');
  el.emit('pointerenter'); type(find, 'line c'); type(find, ''); assert.deepEqual(inGroup(p, 'working'), ['a', 'b', 'c']);
});

test('/ where the list is not on screen goes to All sessions first', async () => {
  const p = await open({ phone: true }), find = p.$('session-list').querySelector('input');
  press(p, '/'); assert.equal(where(p), '/'); assert.ok(p.doc.activeElement === find);
});

/* ---------- the shared clock (v1.14.0) ---------- */
const HOUR = 3600e3, MIN = 60e3, NOW = 1.8e12;
const C = (id, state, start, last, finish = null, o = {}) => ({ id, label: 'Name ' + id, last: NOW - last, ...o, view: { state, line: 'Line ' + id, since: NOW - last, holds: 0, start: NOW - start, finish: finish === null ? null : NOW + finish } });
const clk = (list, later) => Sessions.clock(list, NOW, later);
test('clock: a lane for what was active in the last 6 hours or needs you; the rest is earlier', () => {
  const c = clk([C('in', 'turn', 7 * HOUR, 6 * HOUR - MIN), C('out', 'done', 7 * HOUR, 6 * HOUR + MIN), C('older', 'turn', 30 * HOUR, 29 * HOUR), C('asks', 'question', 9 * HOUR, 8 * HOUR)]);
  assert.deepEqual([ids(c.lanes), ids(c.earlier)], [['asks', 'in'], ['out', 'older']]);
});
test('clock: needs you comes first, then what was set aside, then the latest activity, whatever its state', () => {
  const list = [C('done', 'done', HOUR, 2 * MIN), C('w', 'working', HOUR, 5 * MIN), C('late', 'plan', HOUR, 30 * MIN), C('first', 'question', HOUR, 40 * MIN), C('turn', 'turn', HOUR, MIN), C('aside', 'question', HOUR, HOUR)];
  assert.deepEqual(ids(clk(list, { aside: NOW - HOUR }).lanes), ['first', 'late', 'aside', 'turn', 'done', 'w']);
});
test('clock: the axis runs from the earliest start, at most 6 hours ago, to the latest forecast, at least 30 minutes on', () => {
  let c = clk([C('a', 'working', 2 * HOUR, 0, 10 * MIN), C('b', 'turn', HOUR, MIN)]);
  assert.deepEqual([NOW - c.from, c.to - NOW], [2 * HOUR, 30 * MIN]);
  c = clk([C('a', 'working', 20 * HOUR, 0, 3 * HOUR), C('b', 'stuck', HOUR, MIN, HOUR)]);
  assert.deepEqual([NOW - c.from, c.to - NOW], [6 * HOUR, 3 * HOUR]);
  c = clk([]); assert.deepEqual([c.lanes, c.earlier], [[], []]); assert.ok(c.from <= NOW && c.to > NOW);
});
test('clock: a forecast more than 6 hours ahead is cut at the right edge, and the name still says when', async () => {
  const c = clk([C('far', 'working', HOUR, 0, 50 * HOUR), C('near', 'working', HOUR, 0, 2 * HOUR)]);
  assert.equal(c.to - NOW, 6 * HOUR); assert.deepEqual(c.lanes.map(l => [l.id, l.past, l.finish - NOW]), [['far', true, 50 * HOUR], ['near', false, 2 * HOUR]]);
  const far = Date.now() + 50 * HOUR, p = await open({ path: '/', list: [L('w', 'working', MIN, { view: { finish: far } }), L('n', 'working', MIN, { view: { finish: Date.now() + HOUR } })] });
  const u = lane(p, 'w').querySelector('u').style, name = lane(p, 'w').getAttribute('aria-label');
  assert.ok(Math.abs(parseFloat(u.left) + parseFloat(u.width) - 100) < 0.05, JSON.stringify(u));
  assert.ok(lane(p, 'w').classList.contains('past')); assert.ok(!lane(p, 'n').classList.contains('past'));
  assert.ok(name.includes('expected finish about ' + Sessions.clockTime(far, Date.now())), name);
});
test('clock: a session that began yesterday is cut at the left edge', () => {
  const [a, b] = clk([C('a', 'working', 26 * HOUR, 0), C('b', 'working', HOUR, MIN)]).lanes;
  assert.deepEqual([a.cut, NOW - a.start, NOW - a.end], [true, 6 * HOUR, 0]);
  assert.deepEqual([b.cut, NOW - b.start, NOW - b.end], [false, HOUR, MIN]);
  const old = clk([C('q', 'question', 9 * HOUR, 8 * HOUR)]).lanes[0]; assert.ok(old.start <= old.end, 'no negative width');
});
test('clock: no dashed part without a forecast, with one in the past, or when it is your turn', () => {
  const c = clk([C('none', 'working', HOUR, 0), C('past', 'working', HOUR, 0, -10 * MIN), C('turn', 'turn', HOUR, 9 * MIN, 40 * HOUR), C('on', 'working', HOUR, 10 * MIN, HOUR)]);
  assert.deepEqual(c.lanes.map(l => l.finish), [null, null, null, NOW + HOUR]); assert.equal(c.to, NOW + HOUR);
});
test('clock: a session with no start, no view or a clock that runs ahead still draws', () => {
  const c = clk([{ id: 'bare', last: NOW }, { id: 'none' }, C('ahead', 'working', -5 * MIN, -9 * MIN)]);
  assert.deepEqual([ids(c.lanes).sort(), ids(c.earlier)], [['ahead', 'bare'], ['none']]);
  c.lanes.forEach(l => assert.ok(c.from <= l.start && l.start <= l.end && l.end <= NOW, l.id));
});
test('clock: on the day the clocks change bars keep their real length, and the labels show the clock on the wall', () => {
  // New York, 8 March 2026: 1:59 AM is followed by 3:00 AM.
  const out = require('child_process').execFileSync(process.execPath, ['-e', `const S = require(${JSON.stringify(require.resolve('../mission-cockpit/web/sessions.js'))});
    const now = Date.parse('2026-03-08T05:30:00-04:00'), c = S.clock([{ id: 'a', last: now, view: { state: 'working', start: now - 9 * 36e5 } }, { id: 'b', last: now, view: { state: 'working', start: now - 3 * 36e5 } }], now);
    console.log(JSON.stringify([(now - c.from) / 36e5, (now - c.lanes[1].start) / 36e5, S.clockTime(c.from, now), S.clockTime(c.lanes[1].start, now), S.clockTime(now, now)]))`], { env: { ...process.env, TZ: 'America/New_York', LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' }, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out.replace(/\u202f/g, ' ')), [6, 3, 'Sat 10:30 PM', '1:30 AM', '5:30 AM']);
});

const L = (id, state, last, o = {}) => S(id, state, { last: T - last, ...o, view: { start: T - 2 * HOUR, since: T - last, ...o.view } });
const lanes = p => p.$('shared-clock').querySelector('.clk-lanes').querySelectorAll('.clk');
const older = p => p.$('shared-clock').querySelector('.clk-old').querySelectorAll('.clk');
const names = l => l.map(e => e.getAttribute('data-id'));
const lane = (p, id) => p.$('shared-clock').querySelector(`[data-id="${id}"]`);
const CLOCK = [L('w', 'working', MIN, { view: { finish: T + 2 * HOUR } }), L('a', 'question', 5 * MIN), L('s', 'stuck', 2 * MIN), L('t', 'turn', 9 * MIN, { view: { line: 'Your turn' } }), L('old', 'done', 9 * HOUR)];
test('All sessions: every lane is a link whose name says session, state and line; needs you is first and Tab goes in that order', async () => {
  const p = await open({ path: '/', list: CLOCK });
  assert.deepEqual([names(lanes(p)), names(older(p))], [['a', 'w', 's', 't'], ['old']]);
  for (const [id, name] of [['a', 'Session a, Needs you. Line a'], ['w', 'Session w, Working. Line w'], ['s', 'Session s, Stuck. Line s'], ['t', 'Session t, Your turn'], ['old', 'Session old, Done. Line old']]) {
    const e = lane(p, id); assert.equal(e.tag, 'a'); assert.equal(e.getAttribute('href'), '/s/' + id); assert.equal(e.getAttribute('tabindex'), null);
    assert.ok(e.getAttribute('aria-label').startsWith(name + '. '), e.getAttribute('aria-label'));
  }
  assert.match(lane(p, 'w').getAttribute('aria-label'), /From .+ to .+, expected finish about /); assert.doesNotMatch(lane(p, 's').getAttribute('aria-label'), /finish/);
  assert.equal(lane(p, 't').querySelector('.clk-text').textContent, 'Session tYour turn', 'not said twice');
  click(p, lane(p, 'w')); await arrive(p); assert.equal(where(p), '/s/w'); assert.match(said(p), /Task of w/);
});
test('All sessions: a bar runs from start to last activity, with a dashed part only up to a forecast', async () => {
  // The page runs on the real clock, and this file may have loaded a while ago: a busy machine is not a moved bar.
  const late = Date.now() - T, on = v => v && v + late;
  const list = CLOCK.map(s => ({ ...s, last: on(s.last), view: { ...s.view, start: on(s.view.start), since: on(s.view.since), finish: on(s.view.finish) } }));
  const p = await open({ path: '/', list }), at = (id, q) => lane(p, id).querySelector(q), pc = v => parseFloat(v);
  assert.equal(at('w', 'i').style.left, '0%'); assert.ok(Math.abs(pc(at('w', 'i').style.width) - 119 / 240 * 100) < 0.2);
  assert.ok(Math.abs(pc(at('w', 'u').style.left) + pc(at('w', 'u').style.width) - 100) < 0.05); assert.equal(at('w', 'u').hidden, false);
  assert.equal(at('s', 'u').hidden, true); assert.ok(Math.abs(pc(at('s', 'em').style.left) - 50) < 0.1, 'now');
  assert.match(p.$('shared-clock').querySelector('.clk-axis').textContent, /Now, \d/);
});
test('All sessions: a question is answered from this page, and its words show on a paired page', async () => {
  const p = await open({ path: '/', list: CLOCK, cards: [Q('a')] });
  assert.match(lane(p, 'a').textContent, /Needs you\. Where in a\?/);
  p.advance(1100); const pick = p.$('reply-slot').querySelectorAll('input')[1]; pick.checked = true; pick.emit('change');
  button(p.$('reply-slot'), 'Send answer').click(); await settle(p);
  assert.deepEqual(p.calls.find(c => c.url === '/api/reply').body, { id: 'q-a', reply: { kind: 'answer', picks: [{ options: [1], text: '' }] } });
  assert.equal(where(p), '/');
});
test('All sessions: the tab title counts what needs you, as the list does', async () => {
  const p = await open({ path: '/', list: [...CLOCK, L('b', 'plan', MIN)] });
  assert.equal(p.doc.title, '(2) Needs you · Mission Cockpit'); assert.equal(p.$('status').textContent, '2 need you, 1 working, 1 stuck');
  p.$('session-list').querySelector('[data-id="b"] .ses-later').click(); p.tick();
  assert.equal(p.doc.title, '(1) Needs you · Mission Cockpit'); assert.deepEqual(names(lanes(p)).slice(0, 2), ['a', 'b']);
  now(p).emit('sessions', [L('w', 'working', 0)]); assert.equal(p.doc.title, 'Mission Cockpit');
});
test('All sessions: an empty list says how to start, and a quiet day says so', async () => {
  const p = await open({ path: '/', list: [] }), c = p.$('shared-clock');
  assert.match(c.textContent, /No sessions yet\. Start Claude Code in a project/); assert.equal(c.querySelector('.clk-axis').hidden, true);
  now(p).emit('sessions', [L('old', 'turn', 9 * HOUR)]);
  assert.match(c.textContent, /Nothing has happened in the last 6 hours/); assert.deepEqual(names(older(p)), ['old']);
});
test('All sessions: a 300-character hostile name is text', async () => {
  const bad = '<img src=x onerror=alert(1)>"\u202e' + 'x'.repeat(300);
  const p = await open({ path: '/', list: [L('"><b>', 'working', MIN, { label: bad, view: { line: bad } })] });
  const e = lanes(p)[0]; assert.equal(p.$('shared-clock').querySelectorAll('img').length, 0);
  assert.match(e.querySelector('.clk-name').textContent, /^<img src=x onerror=alert\(1\)>"U\+202Ex{300}$/); assert.match(e.getAttribute('aria-label'), /U\+202E/);
  assert.equal(e.getAttribute('href'), '/s/%22%3E%3Cb%3E');
});
test('All sessions: 65 sessions, 20 of them lanes; 30 earlier ones show, then Show all', async () => {
  const list = Array.from({ length: 65 }, (_, i) => L('s' + i, i < 3 ? 'question' : i < 9 ? 'working' : 'turn', i < 20 ? (i + 1) * MIN : (7 + i) * HOUR));
  const p = await open({ path: '/', list });
  assert.deepEqual([lanes(p).length, older(p).length], [20, 30]); assert.match(p.$('shared-clock').textContent, /Earlier 45/);
  button(p.$('shared-clock'), 'Show all, 15 more').click(); assert.equal(older(p).length, 45); assert.ok(p.doc.activeElement === lane(p, 's50'));
});
test('All sessions: a redraw keeps the focus on a lane and its place; new needs still come first', async () => {
  const p = await open({ path: '/', list: CLOCK }), e = lane(p, 's'), put = l => { now(p).emit('sessions', l); p.tick(); };
  e.focus();
  put([L('t', 'question', 0), L('w', 'working', 3 * MIN), L('s', 'stuck', 0), L('a', 'question', 5 * MIN)]);
  assert.ok(p.doc.activeElement === e && lane(p, 's') === e); assert.deepEqual(names(lanes(p)), ['a', 't', 'w', 's'], 'w and s hold still');
  p.doc.activeElement = null; p.tick(); assert.deepEqual(names(lanes(p)), ['a', 't', 's', 'w']);
  p.$('shared-clock').emit('pointerenter'); put([L('w', 'working', 0), L('s', 'stuck', MIN)]); assert.deepEqual(names(lanes(p)), ['s', 'w']);
  p.$('shared-clock').emit('pointerleave'); p.tick(); assert.deepEqual(names(lanes(p)), ['w', 's']);
});
test('All sessions: nothing in the clock is wider than a 390 px page', () => {
  const css = /\/\* shared clock:start([\s\S]*?)\/\* shared clock:end \*\//.exec(require('fs').readFileSync(require.resolve('../mission-cockpit/web/index.html'), 'utf8'))[1];
  assert.match(css, /\.clk-name[^{]*\{[^}]*text-overflow:ellipsis/); assert.match(css, /\.clk-text\{[^}]*min-width:0/); assert.match(css, /\.clk-lanes,\.clk-rows\{overflow:hidden/);
  assert.deepEqual([...css.matchAll(/(?:^|[;{\s])(?:min-)?width:(\d+)px/g)].filter(m => +m[1] > 358), []);
});

/* ---------- a wait that is over with no event ---------- */
test('when the list says a question is over, the banner, the title and the row say so too; one from before it does not count', async () => {
  const wait = { kind: 'waiting', text: 'Claude asked you a question' }, p = await open({ ev: { a: events('a', [wait]) }, list: [S('a', 'question', { last: Date.now() + 1000 })] });
  const banner = () => p.$('waiting').style.display;
  assert.equal(banner(), 'flex'); assert.match(p.doc.title, /Waiting/);
  now(p).emit('sessions', [S('a', 'turn', { last: T - HOUR })]); p.tick(); assert.equal(banner(), 'flex', 'an older list');
  now(p).emit('sessions', [S('a', 'turn', { last: Date.now() + 1000 })]); p.tick();
  assert.equal(banner(), 'none'); assert.equal(p.doc.title, 'Mission Cockpit'); assert.equal(p.$('status').textContent, 'Your turn');
  p.$('rows').querySelectorAll('.txt').forEach(b => assert.doesNotMatch(b.textContent, /needs you/i));
  now(p).emit('ev', { ...wait, t: Date.now() + 5000 }); p.tick(); assert.equal(banner(), 'flex', 'the next one counts');
});
test('All sessions: an unpaired page does not offer to answer a question that is over', async () => {
  const ask = { waiting: { t: T, text: 'Claude asked you a question', agent: null } };
  const q = openPage({ path: '/', api: () => [403, null] }), slot = () => q.$('reply-slot').querySelector('.rp-pair');
  q.stream.onopen(); q.stream.emit('sessions', [S('a', 'turn', ask)]); await settle(q); assert.ok(!slot() || slot().hidden);
  q.stream.emit('sessions', [S('a', 'question', ask)]); await settle(q); assert.equal(slot().hidden, false);
});

/* ---------- the demo's list and clock ---------- */
test('the demo shows itself and three samples in the list and on the clock, opens no stream and asks no server', async () => {
  for (const o of [{ search: '?demo' }, { protocol: 'https:', hostname: 'someone.github.io', path: '/mission-cockpit/', health: false, key: null }]) {
    const p = openPage({ path: '/', store: { 'cockpit-later': '{"mine":5}' }, ...o }), path = where(p); p.advance(3000);
    assert.equal(shown(p).length, 4); assert.equal(link(p, 'demo').getAttribute('aria-current'), 'page');
    const sample = shown(p).find(i => i !== 'demo');
    assert.match(link(p, sample).getAttribute('href'), /^\?demo#\/s\//, 'a new tab gets the demo, not a page that is not there');
    assert.equal(click(p, link(p, sample)), true); assert.match(p.$('notice').textContent, /sample session/); assert.notEqual(p.$('cockpit').style.display, 'none');
    assert.equal(click(p, p.$('hangar-btn')), true); p.tick();
    assert.ok(p.doc.body.classList.contains('hangar')); assert.equal(lanes(p).length, 4); assert.ok(!p.$('picker-cell').contains(p.$('hangar-btn')));
    p.advance(60e3); assert.match(lane(p, 'demo').textContent, /Name|passkey|Working|Your turn|Done/i);
    click(p, lane(p, 'demo')); p.tick(); assert.ok(!p.doc.body.classList.contains('hangar')); assert.equal(p.$('cockpit').style.display, ''); assert.notEqual(p.$('done-of').textContent, '—');
    assert.deepEqual([p.streams.length, p.calls.length, where(p)], [0, 0, path]);
    assert.equal(p.store['cockpit-later'], '{"mine":5}');
  }
});
test('the demo question can be answered from the clock, and Later there leaves your own list alone', async () => {
  const p = openPage({ path: '/', search: '?demo', store: { 'cockpit-later': '{"mine":5}' } });
  for (let i = 0; i < 60 && !p.$('reply-slot').querySelector('textarea'); i++) p.advance(1000);
  press(p, 'a'); p.tick(); assert.equal(names(lanes(p))[0], 'demo'); assert.match(p.doc.title, /\(1\) Needs you/);
  assert.ok(p.$('slot-home').contains(p.$('reply-slot'))); assert.ok(p.$('reply-slot').querySelector('textarea'));
  p.$('session-list').querySelector('[data-id="demo"] .ses-later').click(); p.tick();
  assert.deepEqual(inGroup(p, 'later'), ['demo']); assert.equal(p.store['cockpit-later'], '{"mine":5}');
});

/* ---------- a wait under a newer one ---------- */
test("the open session goes back to a sub-agent's permission when the list says the question over it is closed", async () => {
  const perm = { kind: 'waiting', agent: 'a1', text: 'Claude needs your permission to use Bash' };
  const ev = { a: events('a', [{ kind: 'agent_launch', type: 'Explore', desc: 'look', bg: true }, { kind: 'agent_start', agent_id: 'a1', agent_type: 'Explore' }, perm, { kind: 'waiting', agent: null, text: 'Claude asked you a question' }]) };
  const wait = i => ({ ...ev.a[ev.a.length - i], agent: i === 2 ? 'a1' : null }), list = (state, w, last = Date.now()) => [S('a', state, { waiting: w, last })];
  const p = await open({ ev, list: list('question', wait(1)) }), text = () => p.$('waiting-text').textContent;
  assert.match(text(), /asked you a question/);
  now(p).emit('sessions', list('permission', wait(2), wait(2).t)); await settle(p); assert.match(text(), /asked you a question/, 'a list from before the question');
  now(p).emit('sessions', list('permission', wait(2))); await settle(p); assert.match(text(), /permission to use Bash/);
  now(p).emit('sessions', list('turn', null)); await settle(p); assert.equal(text(), '');
});

/* ---------- the width of the list (v1.15.0) ---------- */
test('listWidth: snaps to short names below 160, holds 240 to 480, and leaves the session 700 px', () => {
  const w = (x, win = 1600) => Sessions.listWidth(x, win);
  assert.deepEqual(w(159), { narrow: true, width: null });
  assert.deepEqual([160, 300, 900].map(x => w(x).width), [240, 300, 480]);
  assert.equal(w(480, 1050).width, 350);
});
const edge = p => p.$('list-edge'), narrowed = p => p.doc.body.classList.contains('narrow-list'), wide = p => p.doc.body.style['--list-w'];
const pull = (p, from, ...to) => { edge(p).emit('pointerdown', { clientX: from, pointerId: 1, button: 0 }); to.forEach(x => edge(p).emit('pointermove', { clientX: x, pointerId: 1 })); edge(p).emit('pointerup', { pointerId: 1 }); };
const nudge = (p, k, o) => edge(p).emit('keydown', { key: k, ...o });

test('dragging the edge sets the width and keeps it; below 160 px it becomes short names, and B brings back the width from before the drag', async () => {
  const p = await open();
  assert.equal(wide(p), '320px'); assert.ok(!narrowed(p));
  pull(p, 322, 382); assert.equal(wide(p), '380px'); assert.equal(p.store['cockpit-list-width'], '380');
  edge(p).emit('pointermove', { clientX: 900 }); assert.equal(wide(p), '380px', 'not after the release');
  pull(p, 380, 300, 100); assert.ok(narrowed(p)); assert.equal(p.store['cockpit-list-narrow'], '1');
  press(p, 'b'); assert.ok(!narrowed(p)); assert.equal(wide(p), '380px'); assert.equal(p.store['cockpit-list-narrow'], '0');
  press(p, 'B'); assert.ok(narrowed(p));
  pull(p, 112, 200); assert.ok(!narrowed(p)); assert.equal(wide(p), '240px');
});
test('the edge works from the keyboard and says what it is at', async () => {
  const p = await open(), value = () => [edge(p).getAttribute('aria-valuenow'), edge(p).getAttribute('aria-valuetext')];
  nudge(p, 'ArrowRight'); assert.equal(p.store['cockpit-list-width'], '340'); assert.deepEqual(value(), ['340', '340 pixels']);
  for (let i = 0; i < 5; i++) nudge(p, 'ArrowLeft');
  assert.equal(wide(p), '240px'); assert.ok(!narrowed(p));
  nudge(p, 'ArrowLeft'); assert.ok(narrowed(p)); assert.deepEqual(value(), ['112', 'Short names']);
  nudge(p, 'ArrowRight'); assert.ok(!narrowed(p)); assert.equal(wide(p), '240px');
  nudge(p, 'Enter'); assert.ok(narrowed(p)); edge(p).emit('dblclick'); assert.ok(!narrowed(p));
  nudge(p, 'ArrowLeft', { altKey: true }); assert.ok(!narrowed(p), 'Alt and Left is the browser\'s Back');
});
test('the width is there on the next visit; one that makes no sense is 320 px, and blocked storage still lets you resize', async () => {
  let p = await open({ saved: { 'cockpit-list-width': '400', 'cockpit-list-narrow': '1' } });
  assert.ok(narrowed(p)); press(p, 'b'); assert.equal(wide(p), '400px');
  for (const bad of ['abc', '', '-5', '1e999']) { p = await open({ saved: { 'cockpit-list-width': bad } }); assert.equal(wide(p), '320px', bad); assert.ok(!narrowed(p)); }
  p = await open(); p.win.localStorage.setItem = () => { throw new Error('blocked'); };
  pull(p, 320, 400); assert.equal(wide(p), '400px');
});
test('a saved width that no longer fits: the edge says and moves from the width it has', async () => {
  const p = await open({ saved: { 'cockpit-list-width': '480' } });
  p.doc.documentElement.clientWidth = 1100; p.emitWin('resize'); assert.equal(edge(p).getAttribute('aria-valuenow'), '400');
  nudge(p, 'ArrowLeft'); assert.equal(wide(p), '380px');
});
test('an answer half typed keeps its text and the focus while the list is resized', async () => {
  const p = await open({ cards: [Q('a')] }), box = answerBox(p); let held = false;
  type(box, 'Half an'); box.focus();
  edge(p).emit('mousedown', { preventDefault() { held = true; } }); pull(p, 320, 100); assert.ok(held, 'a press on the edge takes no focus');
  assert.equal(answerBox(p).value, 'Half an'); assert.ok(p.doc.activeElement === answerBox(p));
  p.doc.on.keydown.forEach(f => f({ key: 'b', target: box, preventDefault() {} })); assert.ok(narrowed(p), 'B in a text field is a letter');
});
test('below 1050 px B does nothing', async () => { const p = await open({ phone: true, path: '/' }); press(p, 'b'); assert.ok(!narrowed(p)); });

/* ---------- short names (v1.15.1) ---------- */
const strip = o => open({ saved: { 'cockpit-list-narrow': '1' }, ...o });
const over = (p, id) => link(p, id).emit('pointerover', { pointerType: 'mouse' }), card = p => (p.$('tip').style.display === 'block' ? p.$('tip').textContent : null);
const again = (p, list) => { p.list = list; now(p).emit('sessions', list); p.tick(); };

test('short names: pointing at one shows its name, line, project, branch and age, as text; leaving, Esc and a click put it away', async () => {
  const p = await strip({ list: [...LIST, S('x', 'turn', { label: '<img src=x>', project: null, branch: undefined, view: { line: '' } })] });
  const away = { leave: () => p.$('session-list').emit('pointerleave'), esc: () => press(p, 'Escape'), click: () => link(p, 'a').click(), blur: () => link(p, 'a').emit('focusout') };
  for (const k of Object.keys(away)) {
    over(p, 'a'); for (const t of ['Session a', 'Line a', 'acme, main', '1 min']) assert.ok(card(p).includes(t), t);
    away[k](); assert.equal(card(p), null, k);
  }
  over(p, 'x'); assert.ok(card(p).includes('<img src=x>')); assert.equal(p.$('tip').querySelector('img'), null);
  assert.ok(card(p).includes('Your turn'));
});
test('short names: the card shows for the keyboard too, follows its session, and goes when that leaves the list', async () => {
  const p = await strip(); link(p, 'c').focus(); link(p, 'c').emit('focusin'); assert.ok(card(p).includes('Line c'));
  again(p, LIST.map(s => (s.id === 'c' ? S('c', 'working', { view: { line: 'Now testing' } }) : s))); assert.ok(card(p).includes('Now testing'));
  again(p, LIST.filter(s => s.id !== 'c')); assert.equal(card(p), null);
  over(p, 'a'); assert.ok(card(p)); press(p, 'b'); assert.equal(card(p), null, 'the full list needs no card');
  over(p, 'a'); assert.equal(card(p), null);
});
test('short names: a row still says its name and line, and the browser shows no second card', async () => {
  const p = await strip();
  assert.match(link(p, 'a').textContent, /Session a.*Line a/); assert.equal(link(p, 'a').getAttribute('title'), null);
  press(p, 'b'); assert.equal(link(p, 'a').getAttribute('title'), 'Session a, acme, main');
});
test('short names: a search is cleared, so no session is hidden; / and Find bring the list and the field back', async () => {
  const p = await open(), find = p.$('session-list').querySelector('input');
  find.value = 'Session b'; find.emit('input'); assert.deepEqual(shown(p), ['b']);
  press(p, 'b'); assert.equal(find.value, ''); assert.equal(shown(p).length, 4);
  press(p, '/'); assert.ok(!narrowed(p)); assert.ok(p.doc.activeElement === find);
  press(p, 'b'); p.$('session-list').querySelector('.ses-look').click(); assert.ok(!narrowed(p)); assert.ok(p.doc.activeElement === find);
});
test('short names: below 1050 px a saved strip changes nothing', async () => {
  const p = await strip({ phone: true, path: '/' }); over(p, 'a'); assert.equal(card(p), null);
  assert.equal(link(p, 'a').getAttribute('title'), 'Session a, acme, main');
});

test('short names: a session that moves up after a click shows no card by itself; one the keyboard is on keeps its card', async () => {
  const two = (c, e) => [S('c', 'working', { last: T - c }), S('e', 'working', { last: T - e })];
  const p = await strip({ path: '/', list: two(9000, 1000) }), a = link(p, 'c');
  a.focus = function () { p.doc.activeElement = this; this.emit('focusin'); }; // as in a browser
  a.focus(); a.click(); p.$('session-list').emit('pointerleave'); assert.deepEqual(shown(p), ['e', 'c']);
  again(p, two(500, 1000)); assert.deepEqual(shown(p), ['c', 'e']); assert.ok(p.doc.activeElement === a); assert.equal(card(p), null);
  a.focus(); assert.ok(card(p)); again(p, two(400, 300)); assert.ok(card(p).includes('Session c'));
});
test('short names: a card pinned on the timeline stays when the pointer passes over the strip', async () => {
  const p = await strip({ ev: { a: events('a') } }), row = p.$('gantt').querySelector('.row');
  row.emit('click'); assert.ok(p.$('tip').classList.contains('pinned')); const was = card(p);
  over(p, 'a'); assert.equal(card(p), was); p.$('session-list').emit('pointerleave'); assert.equal(card(p), was); assert.ok(p.$('tip').classList.contains('pinned'));
});
test('short names: going to them from the search field or a Later button keeps a place for the focus; Find has its name from the start', async () => {
  let p = await open(); const look = q => q.$('session-list').querySelector('.ses-look');
  p.$('session-list').querySelector('input').focus(); edge(p).emit('dblclick'); assert.ok(p.doc.activeElement === look(p));
  p = await open(); p.$('session-list').querySelector('[data-later="b"]').focus(); press(p, 'b'); assert.ok(p.doc.activeElement === link(p, 'b'));
  p = await strip(); assert.equal(look(p).textContent, 'Find'); assert.equal(look(p).getAttribute('aria-label'), 'Find a session');
});
test('short names: Show all is still there, so no session is out of reach', async () => {
  const p = await strip({ list: Array.from({ length: 35 }, (_, i) => S('n' + i, 'done', { last: T - i })) });
  const more = p.$('session-list').querySelector('.ses-more'); assert.equal(more.hidden, false); more.click(); assert.equal(shown(p).length, 35); assert.ok(narrowed(p));
});
