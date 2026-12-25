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
async function open({ path = '/s/a', list = LIST, cards = [], server = {}, ev, ...o } = {}) {
  const s = { cards, notes: {}, reply: [200, { ok: true }], ...server };
  const api = (url, opt) => {
    if ((opt.headers || {})['x-cockpit-send'] !== KEY) return [403, null];
    const c = /^\/api\/s\/([^/]+)\/changes/.exec(url);
    if (c) return s.changes ? s.changes(c[1]) : [200, diff(c[1])];
    return url === '/api/replies' ? [200, { cards: s.cards, notes: s.notes }] : url === '/api/reply' ? s.reply : url === '/api/note' ? [200, { ok: true, id: 'n' }] : [200, []];
  };
  const p = openPage({ path, api, store: { 'cockpit-send': KEY }, ...o });
  p.server = s; p.list = list; p.ev = ev; await arrive(p);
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
test('a sent answer closes the sheet and says so; so does Later', async () => {
  const p = await inSheet(); p.advance(1100);
  const card = [...p.$('reply-slot').querySelectorAll('.rp-card')].find(c => !c.hidden), pick = card.querySelectorAll('input')[0];
  pick.checked = true; pick.emit('change'); button(card, 'Send answer').click(); await settle(p);
  assert.ok(!sheet(p)); assert.equal(p.$('toast').textContent, 'Answer sent'); assert.equal(p.$('live').textContent, 'Answer sent');
  assert.ok(p.$('slot-home').contains(p.$('reply-slot')));
  const q = await inSheet(); q.advance(1100); button([...q.$('reply-slot').querySelectorAll('.rp-card')].find(c => !c.hidden), 'Later').click();
  assert.ok(!sheet(q)); assert.deepEqual(inGroup(q, 'later'), ['b']);
});
test('moving to a session takes the card out of the sheet first', async () => {
  const p = await inSheet(); p.win.history.pushState({ i: 5 }, '', '/s/b'); (p.win.confirm = () => true);
  p.emitWin('popstate', { state: { i: 5 } });
  assert.ok(!sheet(p)); assert.ok(p.$('slot-home').contains(p.$('reply-slot')));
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
