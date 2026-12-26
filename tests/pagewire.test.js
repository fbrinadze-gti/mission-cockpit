'use strict';
// The cockpit page with its parts wired in (v1.13.0): answers, notes, changes, the demo's question, and the order of
// the rows. The parts have tests of their own; what is checked here is that the page puts them to use.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { openPage } = require('./fixtures/dom.js');
const Demo = require('../mission-cockpit/web/demo.js');
const Core = require('../mission-cockpit/web/core.js');

const KEY = 'b'.repeat(64);
const stamp = list => list.map((e, i) => ({ t: Date.now() - (list.length - i) * 1000, ...e })); // the last one a second ago
const task = (id, subject = 'Task ' + id) => ({ kind: 'task_create', id: String(id), subject });
const go = (id, agent) => ({ kind: 'task_update', id: String(id), status: 'in_progress', ...(agent && { agent }) });
const fin = id => ({ kind: 'task_update', id: String(id), status: 'completed' });
const START = [{ kind: 'session_start', cwd: '/code/acme', source: 'startup' }, { kind: 'prompt', text: 'Add passkeys' }];
const ASKED = { kind: 'waiting', text: 'Claude asked you a question' };
const Q = (over = {}) => ({ id: 'q1', sid: 'abc', agent: null, tool: 'AskUserQuestion', t: Date.now(),
  questions: [{ question: 'Where <b>now</b>?', header: 'Place', multiSelect: false, options: [{ label: 'Here' }, { label: 'There' }] }], ...over });
const DIFF = { files: [{ file: 'src/a.ts', status: 'modified', hunks: [{ header: '@@ -1,1 +1,1 @@', oldStart: 1, newStart: 1, lines: ['-old', '+new <i>'] }] }],
  groups: [{ task: { key: '1:2', id: '2', mission: 1, subject: 'Task 2' }, files: [{ file: 'src/a.ts', shared: false }] }], note: 'Only 200 of 300 new files are listed.' };

// Promises the page makes itself settle in microtasks.
const settle = async p => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); p.tick(); };
// A page on session abc. server: what the sending key's routes answer; change it as the test goes on.
async function open(events, { paired = true, server = {}, ...o } = {}) {
  const s = { cards: [], notes: {}, changes: DIFF, reply: [200, { ok: true }], note: [200, { ok: true, id: 'n1' }], ...server };
  const api = (url, opt) => {
    if (url.startsWith('/api/pair')) return [200, { code: '123456', ticket: 't', cli: '/x/cli.js', state: 'waiting' }];
    if ((opt.headers || {})['x-cockpit-send'] !== KEY || s.locked) return [403, null];
    if (url === '/api/replies') return [200, { cards: s.cards, notes: s.notes, canNote: s.canNote }];
    if (url === '/api/reply') return s.reply;
    if (url === '/api/note') return s.note;
    if (url.endsWith('/changes')) return [200, s.changes];
    return [200, []];
  };
  const p = openPage({ events: stamp(events), path: '/s/abc', api, store: paired ? { 'cockpit-send': KEY } : {}, ...o });
  p.server = s;
  if (p.stream) { if (o.path !== '/') p.stream.init(); else p.stream.onopen(); }
  await settle(p);
  return p;
}
const button = (el, text) => el.querySelectorAll('button').find(b => b.textContent === text);
const row = (p, k) => p.$('rows').querySelector(`[data-key="${k}"]`);
const keys = p => p.$('rows').children.map(e => e.getAttribute('data-key'));
const feed = (p, name) => p.doc.querySelector(`[data-feed="${name}"]`);
const emit = (p, e) => { p.stream.emit('ev', { t: Date.now(), ...e }); p.tick(); };
const unfold = (p, k) => { row(p, k).querySelector('.txt').click(); p.tick(); };
const TWO = [...START, task(1), task(2), go(2)];

/* ---------- answers ---------- */
test('the banner follows the newest wait, and the question under it keeps its card and its text', async () => {
  const AGENT = [{ kind: 'agent_launch', type: 'test', desc: 'look', bg: true }, { kind: 'agent_start', agent_id: 'a1', agent_type: 'test' }];
  const p = await open([...TWO, ...AGENT, ASKED], { server: { cards: [Q()] } }), said = () => p.$('waiting').classList.contains('said'), box = p.$('reply-slot').querySelector('textarea');
  box.value = 'half'; box.emit('input'); assert.equal(said(), true);
  emit(p, { kind: 'waiting', agent: 'a1', text: 'Claude needs your permission to use Bash' });
  assert.equal(said(), false, 'no card says this one'); assert.match(p.$('waiting-text').textContent, /permission to use Bash/); assert.match(p.$('waiting-age').textContent, /answered in the terminal/);
  assert.ok(p.$('reply-slot').querySelector('textarea') === box);
  emit(p, { kind: 'tool', name: 'Bash', summary: 'ls', agent: 'a1' });
  assert.equal(said(), true); assert.match(p.$('waiting-text').textContent, /Claude has a question/); assert.equal(box.value, 'half');
  emit(p, { kind: 'waiting', agent: 'a1', text: 'Claude needs your permission to use Bash' });
  p.server.cards = []; p.stream.emit('replies', {}); await settle(p); emit(p, { kind: 'tool', name: 'Read', summary: 'x' });
  assert.equal(said(), false); assert.match(p.$('waiting-text').textContent, /permission to use Bash/, 'the question went, the permission is still open');
});
test('Show the task leads to what the banner is about: a permission over a question goes to the row that waits', async () => {
  const p = await open([...TWO, { kind: 'agent_launch', type: 'test', desc: 'look (task #1)', bg: true }, { kind: 'agent_start', agent_id: 'a1', agent_type: 'test' }, go(1, 'a1'), ASKED], { server: { cards: [Q()] } });
  p.$('waiting-go').click(); assert.ok(p.$('reply-slot').contains(p.doc.activeElement));
  emit(p, { kind: 'waiting', agent: 'a1', text: 'Claude needs your permission to use Bash' }); p.$('waiting-go').click();
  assert.ok(row(p, '1:1').contains(p.doc.activeElement));
});
test('a question opens above the timeline and its task says Needs you; the banner names who asks and leads to the card', async () => {
  const p = await open([...TWO, ASKED], { server: { cards: [Q()] } });
  assert.ok(p.$('slot-home').contains(p.$('reply-slot')));
  assert.match(row(p, '1:2').textContent, /Needs you/); assert.match(p.$('gantt').querySelector('[data-key="1:2"]').innerHTML, /class="past"/); assert.match(p.$('gantt').innerHTML, /fill="var\(--need\)"/);
  assert.match(p.$('reply-slot').textContent, /Where <b>now<\/b>\?/);
  assert.equal(p.$('waiting').classList.contains('said'), true, 'the banner is only read out: the card says it');
  assert.equal(p.doc.querySelectorAll('#reply-slot b').length, 0, 'text stays text');
  assert.match(p.$('waiting-text').textContent, /Claude has a question/);
  assert.doesNotMatch(p.$('waiting-age').textContent, /Claude Code|terminal/);
  p.$('waiting-go').click();
  assert.equal(p.doc.activeElement.tag, 'input');
  assert.ok(p.$('reply-slot').contains(p.doc.activeElement));
});

test('the stream says when a card opens or closes, and an answer goes to the server', async () => {
  const p = await open(TWO);
  assert.equal(p.$('waiting').style.display, 'none');
  p.server.cards = [Q()]; p.stream.emit('replies', {}); await settle(p);
  assert.equal(p.$('waiting').style.display, 'flex');
  p.advance(1100); // a card takes no clicks in its first second
  const pick = p.$('reply-slot').querySelectorAll('input')[1]; pick.checked = true; pick.emit('change');
  p.server.cards = [];
  button(p.$('reply-slot'), 'Send answer').click(); await settle(p);
  const sent = p.calls.find(c => c.url === '/api/reply');
  assert.deepEqual(sent.body, { id: 'q1', reply: { kind: 'answer', picks: [{ options: [1], text: '' }] } });
  assert.equal(p.$('waiting').style.display, 'none');
});

test('an agent that asks is named', async () => {
  const p = await open([...START, task(1), { kind: 'agent_launch', type: 'security', desc: 'Look (task #1)', bg: true }, { kind: 'agent_start', agent_id: 'a1', agent_type: 'security' }, go(1, 'a1')],
    { server: { cards: [Q({ agent: 'a1' })] } });
  assert.match(p.$('waiting-text').textContent, /The security agent has a question/);
});

test('a permission is never answered here: a paired page says so, an unpaired one says where', async () => {
  const perm = { kind: 'waiting', text: 'Claude needs your permission to use Bash' };
  assert.match((await open([...TWO, perm])).$('waiting-age').textContent, /answered in the terminal/);
  assert.match((await open([...TWO, perm], { paired: false })).$('waiting-age').textContent, /Answer in Claude Code/);
});

test('ALL SESSIONS shows a card from any session at the top', async () => {
  const p = await open([], { path: '/', server: { cards: [Q({ sid: 'other' })] } });
  p.stream.emit('sessions', [{ id: 'other', status: 'waiting', lane: 'needs', project: 'shop', label: 'Fix cart', waiting: { text: ASKED.text, t: Date.now() }, total: 1, done: 0, running: 1 }]);
  p.stream.emit('replies', {}); await settle(p);
  assert.ok(p.$('slot-home').contains(p.$('reply-slot')));
  assert.match(p.$('reply-slot').textContent, /Session: shop, Fix cart/);
  assert.match(p.$('reply-slot').textContent, /Where <b>now<\/b>/);
});

/* ---------- notes ---------- */
test('a paired page can write a note from any open row and from the Mission row', async () => {
  const p = await open([...TWO, task(3)]);
  unfold(p, '1:2');
  assert.ok(button(row(p, '1:2'), 'Write a note to Claude'), 'an open row');
  assert.equal(button(row(p, '1:3'), 'Write a note to Claude'), undefined, 'a closed one');
  assert.equal(button(row(p, '1:2'), 'Copy recovery prompt').hidden, true, 'not stuck');
  row(p, 'mission').querySelector('button').click(); p.tick();
  button(row(p, 'mission'), 'Write a note to Claude').click();
  const box = row(p, 'mission').querySelector('textarea'); box.value = 'Use the new API'; box.emit('input');
  p.advance(1100); button(row(p, 'mission'), 'Send note').click(); await settle(p);
  assert.deepEqual(p.calls.find(c => c.url === '/api/note').body, { sid: 'abc', task: null, text: 'Use the new API' });
});

test('a note draft outlives redraws and closing its row', async () => {
  const p = await open(TWO);
  unfold(p, '1:2'); button(row(p, '1:2'), 'Write a note to Claude').click();
  const box = row(p, '1:2').querySelector('textarea'); box.value = 'half a'; box.emit('input');
  emit(p, { kind: 'tool', name: 'Edit', summary: 'b', file: 'b' });
  row(p, '1:2').querySelector('button').click(); p.tick(); row(p, '1:2').querySelector('button').click(); p.tick();
  assert.equal(row(p, '1:2').querySelector('textarea'), box);
  assert.equal(box.value, 'half a');
});

/* ---------- unsent text ---------- */
const nextUp = (p, id = 'next1') => p.stream.emit('next', { id, project: 'acme', label: 'Next', auto: true });
test('the page follows the next session, unless something is still unsent here', async () => {
  const free = await open(TWO); nextUp(free);
  assert.equal(free.win.location.pathname, '/s/next1');

  const note = await open(TWO);
  unfold(note, '1:2'); button(row(note, '1:2'), 'Write a note to Claude').click();
  const box = row(note, '1:2').querySelector('textarea'); box.value = 'wait'; box.emit('input');
  nextUp(note);
  assert.equal(note.win.location.pathname, '/s/abc');
  assert.equal(note.$('notice').querySelector('a').getAttribute('href'), '/s/next1');

  const answer = await open([...TWO, ASKED], { server: { cards: [Q()] } });
  const own = answer.$('reply-slot').querySelector('textarea'); own.value = 'mine'; own.emit('input');
  nextUp(answer); assert.equal(answer.win.location.pathname, '/s/abc');

  const comment = await open(TWO); await comments(comment, 'why?');
  nextUp(comment); assert.equal(comment.win.location.pathname, '/s/abc');
});

const typed = async (events = [...TWO, ASKED], o) => {
  const p = await open(events, { server: { cards: [Q()] }, ...o }), own = p.$('reply-slot').querySelector('textarea');
  own.value = 'mine'; own.emit('input'); return p;
};
const follow = (p, a, ev) => { let held = false; p.doc.on.click.forEach(f => f({ target: a, button: 0, preventDefault() { held = true; }, ...ev })); return held; };
test('Replay, the session list and links ask inside the page before they drop an unsent answer', async () => {
  const p = await typed(), ask = /You have something you have not sent\. Leave anyway\?/;
  p.$('replay-btn').click();
  assert.match(p.$('notice').textContent, ask); assert.equal(p.$('status').textContent, 'Needs you');
  assert.equal(p.doc.activeElement.textContent, 'Stay here');
  button(p.$('notice'), 'Stay here').click(); p.tick();
  assert.doesNotMatch(p.$('notice').textContent, ask); assert.equal(p.$('reply-slot').querySelector('textarea').value, 'mine');

  p.stream.emit('sessions', [{ id: 'other', label: 'Fix cart' }]);
  assert.equal(follow(p, p.$('session-list').querySelector('a')), true);
  assert.equal(p.win.location.pathname, '/s/abc'); assert.match(p.$('notice').textContent, ask);
  button(p.$('notice'), 'Stay here').click(); assert.equal(p.win.location.pathname, '/s/abc');

  assert.equal(follow(p, p.$('hangar-btn'), { ctrlKey: true }), false, 'a new tab loses nothing');
  assert.equal(follow(p, p.$('hangar-btn')), true); assert.equal(p.win.location.pathname, '/s/abc');
  assert.equal(p.emitWin('beforeunload'), true, 'a reload or a closed tab asks too');
  button(p.$('notice'), 'Leave').click();
  assert.equal(p.win.location.pathname, '/'); assert.equal(p.emitWin('beforeunload'), true, 'the kept answer would be lost with the tab');

  const r = await typed(); r.$('replay-btn').click(); button(r.$('notice'), 'Leave').click(); r.tick();
  assert.match(r.$('demo').textContent, /Replay of a recorded session/);
});
test('with nothing unsent, nothing asks', async () => {
  const p = await open([...TWO, ASKED], { server: { cards: [Q()] } });
  assert.equal(p.emitWin('beforeunload'), false); follow(p, p.$('hangar-btn')); assert.equal(p.win.location.pathname, '/');
  p.streams[1].emit('sessions', [{ id: 'other' }]); follow(p, p.$('session-list').querySelector('a')); assert.equal(p.win.location.pathname, '/s/other');
  assert.doesNotMatch(p.$('notice').textContent, /unsent/);
  const q = await open(TWO); q.$('replay-btn').click(); assert.match(q.$('demo').textContent, /Replay of/);
});
test('a page restored from the back button keeps an unsent answer and connects again', async () => {
  const p = await typed(); let reloads = 0; p.win.location.reload = () => { reloads++; };
  const was = p.stream; p.emitWin('pagehide'); p.emitWin('pageshow', { persisted: true });
  assert.equal(reloads, 0); assert.equal(was.readyState, 2); assert.equal(p.streams.length, 2);
  p.streams[1].init(); await settle(p);
  assert.equal(p.$('reply-slot').querySelector('textarea').value, 'mine');
  const free = await open(TWO); free.win.location.reload = () => { reloads++; }; free.emitWin('pageshow', { persisted: true });
  assert.equal(reloads, 1);
});
test('a row stays open while its note has text, also when its task finishes', async () => {
  const p = await open(TWO);
  unfold(p, '1:2'); button(row(p, '1:2'), 'Write a note to Claude').click();
  const box = row(p, '1:2').querySelector('textarea'); box.value = 'half a'; box.emit('input');
  emit(p, fin(2)); emit(p, go(1));
  assert.ok(row(p, '1:2').querySelector('textarea') === box);
  assert.equal(row(p, '1:2').querySelector('.txt').getAttribute('aria-expanded'), 'true');
});
test('"Sent to Claude" goes after its time even with the focus on it, and the finished row takes its place', async () => {
  const p = await open(many(6, [go(7), ASKED]), { server: { cards: [Q()] } });
  assert.equal(keys(p)[0], '1:7');
  p.advance(1100); const pick = p.$('reply-slot').querySelectorAll('input')[1]; pick.checked = true; pick.emit('change');
  const send = button(p.$('reply-slot'), 'Send answer'); send.focus(); p.server.cards = []; send.click(); await settle(p);
  const said = p.doc.activeElement; assert.equal(said.textContent, 'Sent to Claude');
  emit(p, { kind: 'tool', name: 'AskUserQuestion', summary: '' }); emit(p, fin(7)); emit(p, go(8)); emit(p, fin(8)); emit(p, go(9));
  assert.ok(p.doc.activeElement === said, 'not under a reader');
  p.advance(11e3); p.tick();
  assert.equal(said.textContent, '');
  assert.ok(!keys(p).includes('1:7'), 'folded with the others'); assert.equal(keys(p)[0], 'mission');
  assert.ok(p.doc.activeElement === row(p, 'fold').querySelector('.txt'), 'the keyboard keeps its place');
});
test('"Sent to Claude" moves no focus out of a row that holds a draft', async () => {
  const p = await open([...TWO, ASKED], { server: { cards: [Q()] } });
  unfold(p, '1:2'); button(row(p, '1:2'), 'Write a note to Claude').click();
  const box = row(p, '1:2').querySelector('.act textarea'); box.value = 'half a'; box.emit('input');
  p.advance(1100); const pick = p.$('reply-slot').querySelectorAll('input')[1]; pick.checked = true; pick.emit('change');
  const send = button(p.$('reply-slot'), 'Send answer'); send.focus(); p.server.cards = []; send.click(); await settle(p);
  const said = p.doc.activeElement; p.advance(11e3); assert.ok(p.doc.activeElement === said);
  box.value = ''; box.emit('input'); p.tick(); p.tick();
  assert.ok(p.doc.activeElement === row(p, '1:2').querySelector('.txt'));
});
test('hidden characters in task names, the mission title, the story and session names are spelled out', async () => {
  const X = '\u202e', p = await open([START[0], { kind: 'prompt', text: 'Mission ' + X + 'M' }, task(1, 'Name ' + X + 'N'), { ...go(1), activeForm: 'Doing ' + X }], { paired: false });
  assert.match(row(p, '1:1').textContent, /Name U\+202EN/); assert.match(p.$('mission-name').textContent, /Mission U\+202EM/);
  assert.match(p.$('mission-name').title, /U\+202E/);
  row(p, 'mission').querySelector('button').click(); p.tick();
  assert.match(row(p, 'mission').textContent, /U\+202E/);
  assert.ok(!p.doc.querySelector('body').outerHTML.includes(X), 'nowhere on the page');
});

/* ---------- changes ---------- */
async function comments(p, text) {
  feed(p, 'changes').click(); await settle(p);
  p.$('changes').querySelector('.rv-head').click();
  p.$('changes').querySelector('.rv-add').click();
  const box = p.$('changes').querySelector('textarea'); box.value = text; box.emit('input');
  return box;
}
test('Changes loads when opened, keeps the key in a header, and refreshes', async () => {
  const p = await open(TWO), asked = () => p.calls.filter(c => c.url === '/api/s/abc/changes');
  assert.equal(asked().length, 0);
  feed(p, 'changes').click(); await settle(p);
  assert.equal(asked().length, 1);
  assert.equal(asked()[0].headers['x-cockpit-send'], KEY);
  assert.match(p.$('changes').textContent, /src\/a\.ts/);
  assert.match(p.$('changes-say').textContent, /Only 200 of 300/);
  assert.equal(p.$('gantt-panel').hidden, true); assert.equal(p.$('changes-panel').hidden, false);
  assert.equal(feed(p, 'changes').getAttribute('aria-pressed'), 'true');
  button(p.$('changes-bar'), 'Refresh').click(); await settle(p);
  assert.equal(asked().length, 2);
  assert.ok(!p.calls.some(c => c.url.includes(KEY)), 'no key in a URL');
  assert.ok(!JSON.stringify(Object.keys(p.win)).includes(KEY) && !('sendKey' in p.win));
  p.doc.querySelector('[data-view="tasks"]').click(); p.tick();
  assert.equal(p.$('gantt-panel').hidden, false); assert.equal(p.$('changes-panel').hidden, true);
});

test('a comment on a diff survives switching views, and is sent as a note on its task', async () => {
  const p = await open(TWO), box = await comments(p, 'why?');
  button(p.$('changes'), 'Add comment').click();
  feed(p, 'story').click(); p.tick(); feed(p, 'changes').click(); await settle(p);
  assert.match(p.$('changes').textContent, /why\?/); assert.ok(box);
  p.server.note = [409, { ok: false, error: 'That session has ended.' }];
  button(p.$('changes'), 'Send 1 comment').click(); await settle(p);
  assert.match(p.$('changes').textContent, /That session has ended\. Your comments are still here/);
  p.server.note = [200, { ok: true, id: 'n' }];
  button(p.$('changes'), 'Send 1 comment').click(); await settle(p);
  const sent = p.calls.filter(c => c.url === '/api/note').pop().body;
  assert.equal(sent.sid, 'abc'); assert.equal(sent.task, '2'); assert.match(sent.text, /src\/a\.ts line 1: why\?/);
  assert.equal(button(p.$('changes'), 'Send 1 comment'), undefined);
});

test("comments stay, with the note form's own reason, while no note can reach the session", async () => {
  const p = await open(TWO, { server: { canNote: { abc: false } } });
  unfold(p, '1:2'); button(row(p, '1:2'), 'Write a note to Claude').click();
  const why = row(p, '1:2').querySelectorAll('p').map(e => e.textContent).find(t => /can't reach/.test(t));
  assert.ok(why);
  await comments(p, 'why?'); button(p.$('changes'), 'Add comment').click();
  button(p.$('changes'), 'Send 1 comment').click(); await settle(p);
  assert.ok(!p.calls.some(c => c.url === '/api/note'), 'not sent');
  assert.ok(p.$('changes').textContent.includes(why)); assert.match(p.$('changes').textContent, /why\?/);
  p.server.canNote = { abc: true }; p.stream.emit('replies', {}); await settle(p);
  button(p.$('changes'), 'Send 1 comment').click(); await settle(p);
  assert.equal(p.calls.filter(c => c.url === '/api/note').length, 1);
});

test('unpaired, Changes says what turning on answering gives, and starts it; pairing then loads them', async () => {
  const p = await open(TWO, { paired: false });
  feed(p, 'changes').click(); await settle(p);
  assert.ok(!p.calls.some(c => c.url.endsWith('/changes')));
  assert.match(p.$('changes-say').textContent, /turn on answering/);
  assert.equal(p.$('changes').hidden, true);
  button(p.$('changes-bar'), 'Turn on answering').click(); await settle(p);
  assert.match(p.$('slot-home').textContent, /\/cockpit pair 123456/);
  p.store['cockpit-send'] = KEY; p.stream.emit('replies', {}); await settle(p); await settle(p);
  assert.match(p.$('changes').textContent, /src\/a\.ts/);
});

test('a key the server no longer takes locks the view, and the comments come back with a new one', async () => {
  const p = await open(TWO); await comments(p, 'why?');
  p.server.locked = true; button(p.$('changes-bar'), 'Refresh').click(); await settle(p);
  assert.ok(button(p.$('changes-bar'), 'Turn on answering'));
  p.server.locked = false; p.store['cockpit-send'] = KEY; p.stream.emit('replies', {}); await settle(p); await settle(p);
  assert.equal(p.$('changes').querySelector('textarea').value, 'why?');
});

/* ---------- a visitor who can only read ---------- */
test('without the sending key everything that showed before still shows', async () => {
  const p = await open([...TWO, ASKED], { paired: false });
  assert.match(p.$('rows').textContent, /Task 1/); assert.match(p.$('rows').textContent, /Needs you/);
  assert.match(p.$('waiting-text').textContent, /asked you a question/);
  assert.equal(button(row(p, '1:2'), 'Write a note to Claude'), undefined);
  feed(p, 'details').click(); p.tick();
  assert.match(p.$('log').textContent, /TASK #1 FILED/);
  assert.ok(!p.calls.some(c => 'x-cockpit-send' in c.headers), 'nothing is asked for without a key');
});

/* ---------- recap ---------- */
test('Save recap is there once the mission is done', async () => {
  const p = await open(TWO); let got = null;
  p.win.CockpitReview.recapDialog = r => { got = r; };
  assert.equal(p.$('recap-btn').hidden, true);
  emit(p, go(1)); emit(p, fin(1)); emit(p, fin(2));
  assert.equal(p.$('recap-btn').hidden, false);
  p.$('recap-btn').click();
  assert.equal(got.tasks, 2);
});

/* ---------- the demo ---------- */
const OPENING = Demo.opening().reduce((n, s) => n + s[0], 0);
const demo = async o => { const p = await open([], { path: '/', search: '?demo', ...o }); p.advance(OPENING + 100); return p; };
const answer = async (p, i) => {
  p.advance(1100);
  const pick = p.$('reply-slot').querySelectorAll('input')[i]; pick.checked = true; pick.emit('change');
  button(p.$('reply-slot'), 'Send answer').click(); p.doc.activeElement = null; p.advance(1100); await settle(p);
};
for (const [i, want, not] of [[0, /passkeys to the sign-in page/, /account settings/], [1, /passkeys to account settings/, /the sign-in page/]]) test('the demo builds what the visitor picks: option ' + (i + 1), async () => {
  const p = await demo();
  assert.match(p.$('reply-slot').textContent, /Where should people add a passkey\?/);
  assert.match(p.$('waiting-age').textContent, /carries on by itself/);
  await answer(p, i);
  assert.match(p.$('reply-slot').textContent, /Review plan version 2/);
  assert.match(p.$('reply-slot').textContent, /Changes since version 1/);
  button(p.$('reply-slot'), 'Approve plan').click(); p.doc.activeElement = null;
  p.advance(120e3);
  assert.match(p.$('status').textContent, /Demo|Done/); assert.match(p.$('done-of').textContent, /7 of 7/);
  assert.match(p.$('rows').textContent, want); assert.doesNotMatch(p.$('rows').textContent, not);
  assert.deepEqual(p.calls, [], 'nothing is sent anywhere');
});

test('a visitor who does nothing sees the demo carry on', async () => {
  const p = await demo(); p.advance(20e3);
  assert.equal(p.$('reply-slot').querySelectorAll('input').length, 0);
  assert.match(p.$('notice').textContent, /No answer, so Claude went with “In account settings”/);
  p.advance(120e3); assert.match(p.$('done-of').textContent, /7 of 7/);
  assert.deepEqual(p.calls, []);
});

test('the demo waits for a visitor who has started to answer', async () => {
  const p = await demo(), box = p.$('reply-slot').querySelector('textarea');
  box.value = 'On both'; box.emit('input'); p.advance(65e3);
  assert.equal(p.$('reply-slot').querySelector('textarea'), box);
});

test('no countdown while an answer or a comment is unsent; it starts again from the full time', async () => {
  const p = await demo(), pick = p.$('reply-slot').querySelectorAll('input')[0], says = () => p.$('waiting-age').textContent;
  p.advance(9e3); pick.checked = true; pick.emit('change');
  p.advance(5e3); assert.match(says(), /The demo waits for you to send it/); assert.doesNotMatch(says(), /carries on/);
  p.advance(60e3); assert.match(says(), /waits for you/);
  pick.checked = false; pick.emit('change'); p.tick();
  assert.match(says(), /carries on by itself in (20|19)s/);
  p.advance(15e3); assert.match(says(), /carries on by itself in [45]s/);
  p.advance(6e3); assert.match(p.$('notice').textContent, /No answer/);
  assert.equal(p.emitWin('beforeunload'), false, 'the demo never holds a visitor');

  const q = await demo(); await answer(q, 1); q.advance(1100);
  button(q.$('reply-slot'), 'Add a comment').click(); q.tick(); assert.match(q.$('waiting-age').textContent, /waits for you/);
});

test('a plan sent back in the demo returns as the next version with the comment in it', async () => {
  const p = await demo(); await answer(p, 1); p.advance(1100);
  button(p.$('reply-slot'), 'Add a comment').click();
  const box = p.$('reply-slot').querySelector('textarea'); box.value = 'Keep it <small>'; box.emit('input');
  button(p.$('reply-slot'), 'Send back').click(); p.doc.activeElement = null; p.advance(1600);
  assert.match(p.$('reply-slot').textContent, /Review plan version 3/); assert.match(p.$('reply-slot').textContent, /Keep it <small>/);
  assert.equal(p.$('reply-slot').querySelectorAll('small').length, 0);
});

test('with no server at all (GitHub Pages) the demo asks, and shows sample changes', async () => {
  const p = await demo({ protocol: 'https:', hostname: 'someone.github.io', search: '', health: false, key: null, paired: false });
  await answer(p, 0); button(p.$('reply-slot'), 'Approve plan').click(); p.doc.activeElement = null; p.advance(120e3);
  feed(p, 'changes').click(); await settle(p);
  assert.match(p.$('changes').textContent, /src\/components\/PasskeyButton\.tsx/);
  assert.match(p.$('changes-say').textContent, /Sample changes/);
  assert.match(p.$('changes').textContent, /findings: 1 warning/);
});

test("every sample diff's header matches its lines, and each path through the demo finishes", () => {
  for (const f of Demo.FILES) for (const h of f.hunks) {
    const m = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(h.header), n = c => h.lines.filter(l => l[0] !== c).length;
    assert.deepEqual([+m[2], +m[4]], [n('+'), n('-')], f.file);
    assert.ok(h.lines.every(l => /^[ +-]/.test(l)), f.file);
  }
  for (const picks of [null, { options: [0] }, { options: [1] }, { options: [2] }, { options: [], text: 'Nowhere' }]) {
    const st = Core.createState(); let t = 1e6;
    for (const [d, e] of Demo.opening().concat(Demo.rest(Demo.choice(picks && { kind: 'answer', picks: [picks] })))) Core.apply(st, { ...e, t: (t += d) });
    const s = Core.summary(st), c = Demo.changes(st);
    assert.equal(s.done, s.total); assert.ok(c.groups.every(g => g.task), 'every file has a task');
  }
});

/* ---------- the order of the rows ---------- */
const many = (done, more = []) => [...START, ...Array.from({ length: done + 3 }, (_, i) => task(i + 1)),
  ...Array.from({ length: done }, (_, i) => [go(i + 1), fin(i + 1)]).flat(), ...more];

test('what needs you comes first, then what is stuck, then the plan', async () => {
  const fail = { kind: 'tool', name: 'Bash', summary: 'npm test', fp: 'x', ok: false, error: 'Exit 1', agent: 'a1' };
  const p = await open([...START, task(1), task(2), task(3), task(4), { kind: 'agent_launch', type: 'x', desc: 'x (task #3)', bg: true }, { kind: 'agent_start', agent_id: 'a1', agent_type: 'x' },
    go(3, 'a1'), fail, fail, fail, go(4), ASKED], { paired: false });
  assert.deepEqual(keys(p), ['1:4', '1:3', 'mission', '1:1', '1:2']);
});

test('rows stay put while the pointer or the focus is in the list, and settle after', async () => {
  const p = await open([...TWO, task(3)], { paired: false }), before = keys(p), box = p.$('gantt-wrap');
  box.emit('pointerenter'); emit(p, task(4)); emit(p, ASKED);
  assert.deepEqual(keys(p), before.concat('1:4'), 'a new task goes last');
  assert.match(row(p, '1:2').textContent, /Needs you/, 'the words still change');
  box.emit('pointerleave'); p.tick();
  assert.deepEqual(keys(p), ['1:2', 'mission', '1:1', '1:3', '1:4']);
  row(p, '1:1').querySelector('button').focus();
  emit(p, { kind: 'prompt', text: 'go on' }); assert.equal(keys(p)[0], '1:2');
  p.doc.activeElement = null; box.emit('focusout'); p.tick(); assert.equal(keys(p)[0], 'mission');
});

test('more than five finished tasks fold into one row that opens to list them; the last one stays', async () => {
  const p = await open(many(7, [go(8)]), { paired: false });
  assert.deepEqual(keys(p), ['mission', 'fold', '1:7', '1:8', '1:9', '1:10']);
  assert.match(row(p, 'fold').textContent, /6 done/); assert.match(row(p, 'fold').textContent, /#1, #2, #3, #4, #5, #6/);
  assert.equal(p.$('gantt').querySelectorAll('.row').length, 10, 'their bars share its line');
  assert.equal(p.$('gantt').querySelectorAll('.row[tabindex]').length, 4);
  row(p, 'fold').querySelector('button').click(); p.tick();
  assert.deepEqual(keys(p).slice(1, 9), ['fold', '1:1', '1:2', '1:3', '1:4', '1:5', '1:6', '1:7']);
  assert.equal(row(p, 'fold').querySelector('button').getAttribute('aria-expanded'), 'true');
});

test('five finished tasks, or a finished mission, fold nothing', async () => {
  assert.ok(!keys(await open(many(5, [go(6)]), { paired: false })).includes('fold'));
  const all = await open(many(5, [6, 7, 8].flatMap(i => [go(i), fin(i)])), { paired: false });
  assert.ok(!keys(all).includes('fold')); assert.equal(keys(all).length, 9);
});

/* ---------- the rest of the page review ---------- */
test('a finished task whose story is gone still says when it finished', async () => {
  const noise = Array.from({ length: 900 }, (_, i) => [{ kind: 'prompt', text: 'more ' + i }, { kind: 'stop' }]).flat();
  const p = await open([...START, task(1, 'Build part 1'), task(2), { ...go(1), activeForm: 'Building part 1' }, fin(1), ...noise], { paired: false });
  assert.doesNotMatch(row(p, '1:1').textContent, /Building part 1/);
  assert.match(row(p, '1:1').textContent, /Finished at .*, after 0?0?:?\d/);
  row(p, '1:1').querySelector('button').click(); p.tick();
  assert.match(row(p, '1:1').textContent, /Started at .*, finished at .*Earlier activity is no longer kept/);
});

test('the keyboard reaches the rows before the chart, and a mark is not a stop; its words are in Details', async () => {
  const p = await open([...TWO, { kind: 'tool', name: 'Bash', summary: 'npm test', ok: false, error: 'Exit code 7' }], { paired: false });
  const kids = p.$('gantt-wrap').children.map(e => e.id);
  assert.ok(kids.indexOf('rows') < kids.indexOf('gantt'));
  assert.equal(p.$('gantt').querySelectorAll('.mark').length, 1);
  assert.equal(p.$('gantt').querySelectorAll('.mark[tabindex]').length, 0);
  feed(p, 'details').click(); p.tick();
  assert.match(row(p, '1:2').textContent, /Exit code 7/);
});

test('a deleted task is not what the Mission row says', async () => {
  const p = await open([...START, task(1, 'Gone'), task(2, 'Kept'), go(1), { kind: 'task_update', id: '1', status: 'deleted' }], { paired: false });
  assert.doesNotMatch(row(p, 'mission').textContent, /Gone/);
});

test('an agent type is text wherever the page names it', async () => {
  const p = await open([...TWO, { kind: 'agent_launch', type: 'x:<b>bold</b>', desc: '<b>d</b>', bg: true }, { kind: 'agent_start', agent_id: 'a1', agent_type: 'x:<b>bold</b>' }]);
  p.$('crew-btn').click(); p.tick();
  assert.match(p.$('agents').textContent, /<b>bold<\/b>/); assert.equal(p.$('agents').querySelectorAll('b').length, 0);
  assert.equal(p.$('crew-btn').querySelectorAll('b').filter(b => b.textContent === 'bold').length, 0);
});
test('Now hides no label of the clock', async () => {
  const p = await open(TWO, { paired: false });
  emit(p, { kind: 'prompt', text: 'go on' });
  const svg = p.$('gantt').innerHTML, at = +/<text x="([\d.]+)"[^>]*>Now</.exec(svg)[1];
  for (const m of svg.matchAll(/<text x="([\d.]+)" y="16" fill[^>]*>([^<]*)</g)) assert.ok(Math.abs(m[1] - at) > m[2].length * 3.3 + 18, m[2]); // both are centred on x
});

test('on a phone the choices are in the menu, which every page with tasks has', async () => {
  for (const p of [await open(TWO, { phone: true }), await demo({ phone: true })]) {
    assert.ok(p.$('menu-tools').contains(feed(p, 'changes'))); assert.ok(p.$('menu-tools').contains(p.$('nums-btn')));
    assert.equal(p.$('menu-btn').hidden, false);
  }
  const wide = await open(TWO);
  assert.ok(wide.$('tools').contains(wide.$('nums-btn')));
  const css = fs.readFileSync(path.join(__dirname, '..', 'mission-cockpit', 'web', 'index.html'), 'utf8');
  assert.match(css, /#waiting-text\{[^}]*overflow-wrap:anywhere/); assert.match(css, /\.tb \.ds\{[^}]*overflow-wrap:anywhere/);
});

test('"Show me" stays on the waiting line when its turn redraws', async () => {
  const p = await open([...CHAT, { kind: 'waiting', text: 'Claude needs your permission to use Bash' }]);
  p.$('waiting-go').click();
  const line = p.doc.activeElement; assert.ok(line.classList.contains('ask'));
  emit(p, { kind: 'compact' });
  assert.ok(p.doc.activeElement !== line, 'it was redrawn'); assert.ok(p.doc.activeElement && p.doc.activeElement.classList.contains('ask'));
});

/* ---------- Now or Whole mission ---------- */
test('the bars slide between Now and Whole mission, and the clock leaves them alone meanwhile', async () => {
  const p = await open(TWO), M = p.win.CockpitMotion, svg = p.$('gantt'); let slid = 0;
  M.calm = () => false; M.slide = (el, draw) => { assert.ok(el === svg); slid++; draw(); };
  p.doc.querySelector('[data-range="all"]').click(); p.tick(); assert.equal(slid, 1);
  const n = svg.writes; emit(p, task(3)); assert.equal(svg.writes, n, 'not redrawn on the way');
  p.advance(600); assert.ok(svg.writes > n); assert.equal(slid, 1);
});
test('the timeline opens on Now, remembers Whole mission, and a finished mission shows whole with no switch', async () => {
  const range = (p, v) => p.doc.querySelector(`[data-range="${v}"]`), pressed = p => ['now', 'all'].map(v => range(p, v).getAttribute('aria-pressed'));
  const p = await open(TWO);
  assert.equal(p.$('range-seg').hidden, false); assert.deepEqual(pressed(p), ['true', 'false']);
  range(p, 'all').click(); p.tick();
  assert.deepEqual(pressed(p), ['false', 'true']); assert.equal(p.win.localStorage.getItem('cockpit-range'), 'all');
  assert.deepEqual(pressed(await open(TWO, { store: { 'cockpit-range': 'all' } })), ['false', 'true']);
  emit(p, fin(1)); emit(p, fin(2));
  assert.equal(p.$('range-seg').hidden, true);
});

test('Agents reads the same clock as Tasks', async () => {
  const p = await open(TWO, { store: { 'cockpit-view': 'agents' } });
  const labels = [...p.$('gantt').innerHTML.matchAll(/<text x="[\d.]+" y="16"[^>]*font-size="12">([^<]*)</g)];
  assert.ok(labels.length);
  labels.forEach(m => assert.match(m[1], /^(\d{1,2}:\d\d|Now$)/));
});

/* ---------- a session without tasks (v1.14.0): the turns ---------- */
const read = f => ({ kind: 'tool', name: 'Read', summary: f, file: f });
const say = text => ({ kind: 'prompt', text });
const CHAT = [{ kind: 'session_start', cwd: '/code/acme', source: 'startup' }, say('One <b>'), read('a.js'), { kind: 'stop' }, say('Two'), read('b.js'), { kind: 'stop' }, say('Three'), read('c.js')];
const turnsOf = p => p.$('turns').querySelectorAll('section').map(s => s.querySelector('h2').textContent);
const note = p => p.$('turns').querySelector('textarea');

test('a session without tasks shows what happened, turn by turn, newest first', async () => {
  const p = await open(CHAT);
  assert.equal(p.$('turns').hidden, false); assert.equal(p.$('gantt-wrap').hidden, true);
  assert.deepEqual(turnsOf(p), ['You asked: “Three”', 'You asked: “Two”', 'You asked: “One <b>”']);
  assert.equal(p.$('turns').querySelectorAll('b').length, 0, 'text stays text');
  assert.match(p.$('turns').querySelectorAll('section')[2].textContent, /Claude read a\.js/);
  assert.doesNotMatch(p.$('cockpit').textContent, /No tasks yet/);
  feed(p, 'changes').click(); p.tick(); feed(p, 'story').click(); p.tick();
  assert.equal(turnsOf(p).length, 3);
  p.doc.querySelector('[data-view="agents"]').click(); p.tick();
  assert.equal(p.$('turns').hidden, true); assert.equal(p.$('gantt-wrap').hidden, false);
});

test('work with no message before it is earlier work', async () => {
  const p = await open([CHAT[0], read('a.js')]);
  assert.deepEqual(turnsOf(p), ['Earlier work']);
});

test('a question on a session without tasks opens above the turns', async () => {
  const p = await open([...CHAT, ASKED], { server: { cards: [Q()] } });
  assert.ok(p.$('slot-home').contains(p.$('reply-slot')));
  assert.match(p.$('reply-slot').textContent, /Where <b>now<\/b>/);
  assert.equal(p.$('rows').children.length, 0);
});

test('the first task brings the timeline and keeps a half-typed note, with the cursor in it', async () => {
  const p = await open(CHAT);
  button(p.$('turns'), 'Write a note to Claude').click();
  const box = note(p); box.value = 'half a'; box.emit('input'); box.focus();
  emit(p, read('d.js'));
  assert.equal(note(p), box, 'redraws leave it'); assert.equal(p.doc.activeElement, box);
  emit(p, task(1));
  assert.equal(p.$('turns').hidden, true); assert.equal(p.$('gantt-wrap').hidden, false);
  assert.ok(row(p, '1:1'));
  assert.ok(row(p, 'mission').contains(box)); assert.equal(row(p, 'mission').querySelector('.act').hidden, false);
  assert.equal(box.value, 'half a'); assert.equal(p.doc.activeElement, box);
});

test('a session with no events still shows the first-run help', async () => {
  for (const events of [[], [CHAT[0]]]) {
    const p = await open(events);
    assert.equal(p.$('turns').hidden, true);
    assert.match(p.$('gantt-wrap').textContent, /No tasks yet.*\/cockpit demo/);
  }
});

const PERM = { kind: 'waiting', text: 'Claude needs your permission to use Bash' };
const sections = p => p.$('turns').querySelectorAll('section');
// By identity: a failing deepEqual on stub nodes takes minutes to print.
const same = (got, want) => { assert.equal(got.length, want.length); got.forEach((n, i) => assert.ok(n === want[i], 'node ' + i)); };
const agentsView = p => { p.doc.querySelector('[data-view="agents"]').click(); p.tick(); };
const tasksView = p => { p.doc.querySelector('[data-view="tasks"]').click(); p.tick(); };

test('"Show me" leads to the waiting line on a session without tasks', async () => {
  const p = await open([...CHAT, PERM]);
  assert.equal(p.$('waiting-go').textContent, 'Show me');
  for (const before of [() => {}, () => agentsView(p)]) {
    before(); p.doc.activeElement = null;
    p.$('waiting-go').click();
    const line = sections(p)[0].querySelectorAll('.ask').pop();
    assert.ok(line); assert.ok(p.doc.activeElement === line); assert.equal(line.getAttribute('tabindex'), '-1');
  }
  assert.equal((await open([...TWO, PERM])).$('waiting-go').textContent, 'Show the task');
});

test('a turn that did not change keeps its node; new ones go on top', async () => {
  const p = await open(CHAT);
  const [three, two, one] = sections(p), writes = [two.writes, one.writes];
  emit(p, read('d.js'));
  assert.ok(sections(p)[0] === three); assert.match(three.textContent, /d\.js/);
  emit(p, say('Four'));
  assert.deepEqual(turnsOf(p).slice(0, 2), ['You asked: “Four”', 'You asked: “Three”']);
  same(sections(p).slice(1), [three, two, one]);
  assert.deepEqual([two.writes, one.writes], writes, 'not rewritten');
});

test('a long session drops its oldest turn and leaves the others in place', async () => {
  const squeeze = n => Array(n).fill({ kind: 'compact' });
  const p = await open([say('One'), say('Two'), ...squeeze(398)]);
  const [two] = sections(p);
  assert.equal(sections(p).length, 2);
  emit(p, { kind: 'compact' });
  same(sections(p), [two]);
  emit(p, { kind: 'compact' }); // now "Two" itself is gone: what is left is earlier work
  const [earlier] = sections(p);
  assert.deepEqual(turnsOf(p), ['Earlier work']);
  emit(p, { kind: 'compact' });
  assert.ok(sections(p)[0] === earlier, 'its start moves with every event, the node stays');
});

test('the region says what it shows', async () => {
  const p = await open(CHAT), name = () => p.$('gantt-panel').getAttribute('aria-label');
  assert.equal(name(), 'What happened');
  emit(p, task(1));
  assert.equal(name(), 'Timeline');
});

test('an empty note box with the cursor in it is carried to the timeline', async () => {
  const p = await open(CHAT);
  button(p.$('turns'), 'Write a note to Claude').click();
  const box = note(p); box.focus();
  emit(p, task(1));
  assert.ok(row(p, 'mission').contains(box)); assert.ok(p.doc.activeElement === box);
});

test('the Agents view moves no note; Tasks takes it along', async () => {
  const p = await open(CHAT);
  button(p.$('turns'), 'Write a note to Claude').click();
  const box = note(p); box.value = 'half a'; box.emit('input');
  agentsView(p);
  assert.equal(p.$('rows').hidden, true); assert.ok(p.$('turns-note').contains(box));
  emit(p, task(1));
  assert.ok(p.$('turns-note').contains(box));
  tasksView(p);
  assert.ok(row(p, 'mission').contains(box)); assert.equal(box.value, 'half a');
});
