'use strict';
// web/reply.js: its pure parts, then the cards themselves in a small DOM. tests/fixtures/dom.js can't carry
// these: it keeps no child nodes, and what matters here is that a node and its typed text outlive a redraw.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const WEB = path.join(__dirname, '..', 'mission-cockpit', 'web');
const Core = require('../mission-cockpit/web/core.js');
const Reply = require('../mission-cockpit/web/reply.js');

function state(...events) {
  const st = Core.createState();
  events.forEach((e, i) => Core.apply(st, { t: 1000 + i, ...e }));
  return st;
}
const task = (id, subject = 'Task ' + id) => ({ kind: 'task_create', id, subject });
const go = (id, agent) => ({ kind: 'task_update', id, status: 'in_progress', ...(agent && { agent }) });
const AGENT = [{ kind: 'agent_launch', id: 'x', agent_type: 'Explore', desc: 'Look (task #2)' }, { kind: 'agent_start', agent_id: 'ag1', agent_type: 'Explore' }];
const Q = (over = {}) => ({ id: 'q1', sid: 's', agent: null, tool: 'AskUserQuestion', t: 5,
  questions: [{ question: 'Where <b>now</b>?', header: 'Place', multiSelect: false, options: [{ label: 'Here' }, { label: 'There', description: 'Far' }] }], ...over });
const PLAN = (over = {}) => ({ id: 'p1', sid: 's', agent: null, tool: 'ExitPlanMode', t: 6, plan: '# The plan\n\n1. Map <img src=x> code', ...over });

/* ---------- pure ---------- */
test('a card belongs to the task its asker is on, or to none', () => {
  const st = state(task('1'), task('2'), go('1'), ...AGENT, go('2', 'ag1'));
  assert.equal(st.tasks[Reply.taskOf({ agent: null }, st)].id, '1');
  assert.equal(st.tasks[Reply.taskOf({ agent: 'ag1' }, st)].id, '2');
  assert.equal(Reply.taskOf({ agent: 'stranger' }, st), null);
  assert.equal(Reply.taskOf({ agent: null }, state(task('1'))), null);
  assert.equal(Reply.taskOf({ agent: null }, null), null);
});
test('cards rank by the tasks they hold up, then by age', () => {
  const chain = state(task('1'), task('2'), task('3'), { kind: 'task_update', id: '2', addBlockedBy: ['1'] }, { kind: 'task_update', id: '3', addBlockedBy: ['2', '1'] }, go('1'));
  assert.equal(Reply.heldUp(chain, Reply.taskOf({ agent: null }, chain)), 2, 'indirect ones count once');
  const ids = Reply.rank([{ id: 'new', sid: 'b', t: 9 }, { id: 'old', sid: 'b', t: 1 }, { id: 'holds', sid: 'a', t: 20 }], { a: chain }).map(c => c.id);
  assert.deepEqual(ids, ['holds', 'old', 'new']);
});
test('only a question or a plan is something the page can answer', () => {
  const kind = text => Reply.asks({ waiting: { text } });
  assert.equal(kind('Claude asked you a question'), 'question');
  assert.equal(kind('Claude needs your permission to use ExitPlanMode'), 'plan');
  assert.equal(kind('Claude needs your permission to use Bash'), null);
  assert.equal(Reply.asks({ waiting: null }), null);
});
test('an answer is ready only when every question has a pick, and unpicked text is not sent', () => {
  const s = (options, other, text) => ({ options, other, text });
  assert.match(Reply.problem([s([], false, 'draft')]), /Pick an answer/);
  assert.match(Reply.problem([s([0], false, ''), s([], true, '  ')]), /every question/);
  assert.equal(Reply.problem([s([], true, 'mine')]), '');
  assert.match(Reply.problem([s([], true, 'x'.repeat(4003))]), /3 characters too long/);
  assert.deepEqual(Reply.toPicks([s([1], false, 'draft')]), [{ options: [1], text: '' }]);
});
test('comments join under their quotes; a diff folds what did not change', () => {
  assert.equal(Reply.joinComments([{ quote: 'a\nb', text: ' No ' }, { quote: '', text: ' ' }, { quote: '', text: 'Yes' }]), '> a\n> b\n\nNo\n\nYes');
  assert.equal(Reply.quoteOf('x'.repeat(999)).length, 300);
  const same = n => Array.from({ length: n }, () => ({ op: 'same', line: 'x' }));
  assert.deepEqual(Reply.hunks([...same(5), { op: 'add', line: 'y' }, ...same(4)], 1).map(d => d.n || d.op), [4, 'same', 'add', 'same', 3]);
});
test('the pairing commands and the countdown', () => {
  assert.deepEqual(Reply.commands('012345', 'C:\\a b\\cli.js'), { claude: '/cockpit pair 012345', terminal: 'node "C:\\a b\\cli.js" pair 012345' });
  assert.equal(Reply.commands('012345').terminal, null);
  assert.equal(Reply.commands('1', '/a$HOME/cli.js').terminal, "node '/a$HOME/cli.js' pair 1", 'neither shell expands it');
  assert.equal(Reply.commands('1', "/it's $5/cli.js").terminal, "node '/it'\\''s $5/cli.js' pair 1");
  assert.equal(Reply.commands('1', "C:\\it's $5\\cli.js").terminal, "node 'C:\\it''s $5\\cli.js' pair 1");
  assert.deepEqual([119001, 61000, 900, -5].map(Reply.countdown), ['2:00', '1:01', '0:01', '0:00']);
});

/* ---------- the cards ---------- */
class El {
  constructor(tag, doc) { Object.assign(this, { tag, doc, childNodes: [], parentNode: null, own: '', attrs: {}, on: {}, className: '', hidden: false, value: '', checked: false, disabled: false, readOnly: false, type: '', name: '', scrollTop: 0 }); }
  get children() { return this.childNodes; }
  get textContent() { return this.own + this.childNodes.map(c => c.textContent).join(''); }
  set textContent(v) { this.childNodes.forEach(c => (c.parentNode = null)); this.childNodes = []; this.own = String(v); }
  set innerHTML(v) { this.textContent = ''; this.html = v; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.on[t] = this.on[t] || []).push(f); }
  emit(t, detail = 1) { (this.on[t] || []).forEach(f => f({ type: t, detail })); }
  appendChild(c) { c.remove(); c.parentNode = this; this.childNodes.push(c); return c; }
  remove() { if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter(c => c !== this); this.parentNode = null; if (this.contains(this.doc.activeElement)) this.doc.activeElement = this.doc.body; }
  contains(x) { for (; x; x = x.parentNode) if (x === this) return true; return false; }
  focus() { this.doc.activeElement = this; }
  get all() { return [this, ...this.childNodes.flatMap(c => c.all)]; }
  get shown() { return !this.hidden && (!this.parentNode || this.parentNode.shown); }
}
const settle = () => new Promise(r => setImmediate(() => setImmediate(r)));

// server: what each path answers, as [status, body]; 'down' is no answer at all.
async function open({ key = 'k'.repeat(64), st = state(task('1'), go('1')), sid = 's', cards = [], server = {} } = {}) {
  const docOn = {}, doc = { addEventListener(t, f) { docOn[t] = f; }, hidden: false, hasFocus: () => true };
  doc.createElement = t => new El(t, doc);
  doc.activeElement = doc.body = new El('body', doc);
  const top = doc.body.appendChild(new El('div', doc)), row = doc.body.appendChild(new El('div', doc));
  const store = key ? { 'cockpit-send': key } : {}, calls = [], ticks = [];
  const live = { cards, notes: {} };
  const answers = { '/api/replies': () => [200, live], '/api/reply': () => [200, { ok: true, result: 'ok' }], '/api/s/s/plans': () => [200, []], ...server };
  const ctx = {
    document: doc, console, addEventListener() {}, setTimeout() {}, setInterval: f => ticks.push(f), navigator: {},
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => (store[k] = v), removeItem: k => delete store[k] },
    fetch: async (url, o = {}) => {
      calls.push({ url, ...o, body: o.body && JSON.parse(o.body) });
      const a = await answers[url](o);
      if (a === 'down') throw new Error('down');
      return { status: a[0], ok: a[0] === 200, json: async () => JSON.parse(JSON.stringify(a[1])) };
    }
  };
  ctx.window = ctx.self = ctx;
  vm.createContext(ctx);
  const clock = { now: 1e6, shift: 1e12 }; // a deliberate click comes a while after what it aims at appeared
  vm.runInContext('Date', ctx).now = () => clock.now + clock.shift;
  ctx.performance = { now: () => clock.now };
  for (const f of ['core.js', 'plan.js', 'reply.js']) vm.runInContext(fs.readFileSync(path.join(WEB, f), 'utf8'), ctx, { filename: f });
  const R = ctx.CockpitReply, slots = [];
  R.init({ slotFor: k => { slots.push(k); return k == null ? top : row; }, state: () => st, states: () => ({ [sid || 's']: st }), sid: () => sid, pageKey: () => 'a'.repeat(64) });
  const p = { R, doc, store, calls, live, answers, top, row, slots,
    all: () => doc.body.all.filter(e => e.shown),
    text: () => doc.body.all.filter(e => e.shown).map(e => e.own).join('\n'),
    select(s) { ctx.getSelection = () => s; docOn.selectionchange(); },
    status: () => doc.body.all.find(e => e.attrs.role === 'status').textContent,
    button: t => p.all().find(e => e.tag === 'button' && e.own === t),
    inputs: () => p.all().filter(e => e.tag === 'input'), area: () => p.all().find(e => e.tag === 'textarea'),
    clock, async click(t, wait = 5000) { clock.now += wait; const b = p.button(t); assert.ok(b, 'button ' + t); assert.ok(!b.disabled, t + ' is enabled'); b.focus(); b.emit('click'); await settle(); },
    type(t) { const a = p.area(); a.focus(); a.value = t; a.emit('input'); },
    pick(i, wait = 5000) { clock.now += wait; const x = p.inputs()[i]; let kept = true; (x.on.click || []).forEach(f => f({ detail: 1, preventDefault() { kept = false; } })); if (kept) { if (x.type === 'radio') p.inputs().forEach(o => { if (o.name === x.name) o.checked = false; }); x.checked = true; x.emit('change'); } },
    async refresh() { await R.refresh(); await settle(); },
    async tick(n = 1) { while (n--) { clock.now += 1000; ticks.forEach(f => f()); await settle(); } },
    sent: () => calls.filter(c => c.url === '/api/reply').map(c => c.body.reply) };
  await p.refresh();
  return p;
}
const waiting = state(task('1'), go('1'), { kind: 'waiting', text: 'Claude asked you a question' });

test('without a key the card says "Turn on answering" and shows no question text', async () => {
  const p = await open({ key: null, st: waiting, cards: [Q()] });
  assert.match(p.text(), /Claude has a question/);
  assert.ok(p.button('Turn on answering'));
  assert.doesNotMatch(p.text(), /Where/);
  assert.equal(p.calls.length, 0, 'nothing is asked without a key');
  const quiet = await open({ key: null, st: state(task('1'), { kind: 'waiting', text: 'Claude needs your permission to use Bash' }) });
  assert.equal(quiet.button('Turn on answering'), undefined);
});
test('pairing shows the code and both commands, then moves on by itself', async () => {
  let granted = false;
  const p = await open({ key: null, st: waiting, cards: [Q()], server: {
    '/api/pair/start': () => [200, { code: '012345', ticket: 'tick', cli: '/x/cli.js' }],
    '/api/pair': () => [200, granted ? { state: 'granted', key: 'b'.repeat(64) } : { state: 'waiting' }] } });
  await p.click('Turn on answering');
  assert.match(p.text(), /^012345$/m);
  assert.match(p.text(), /\/cockpit pair 012345\n[\s\S]*node "\/x\/cli\.js" pair 012345/);
  assert.match(p.text(), /expires in [12]:\d\d/);
  await p.tick(2);
  granted = true;
  await p.tick(2);
  assert.equal(p.store['cockpit-send'], 'b'.repeat(64));
  assert.match(p.text(), /Where <b>now/);
  assert.equal(p.status(), 'Answering is on for this page');
  assert.ok(p.calls.every(c => !/tick|bbbb|aaaa/.test(c.url)), 'no key or ticket in a URL');
});
test('an expired code offers a new one', async () => {
  const p = await open({ key: null, st: waiting, server: { '/api/pair/start': () => [200, { code: '012345', ticket: 'x' }], '/api/pair': () => [200, { state: 'expired' }] } });
  await p.click('Turn on answering'); await p.tick(2);
  assert.ok(p.button('Get a new code'));
  assert.doesNotMatch(p.text(), /012345/);
});
test('Send is disabled until every question has a pick or text, then says "Sent to Claude"', async () => {
  const two = Q(); two.questions.push({ question: 'Which?', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] });
  const p = await open({ cards: [two] });
  assert.equal(p.button('Send answer').disabled, true);
  p.pick(1);
  assert.equal(p.button('Send answer').disabled, true);
  p.pick(3); p.pick(4);
  await p.click('Send answer');
  assert.deepEqual(p.sent(), [{ kind: 'answer', picks: [{ options: [1], text: '' }, { options: [0, 1], text: '' }] }]);
  assert.equal(p.status(), 'Sent to Claude');
  assert.equal(p.button('Send answer'), undefined, 'a list fetched before the reply landed does not bring it back');
});
test('typing picks "Something else"; going back to an option keeps the text but does not send it', async () => {
  const p = await open({ cards: [Q()] });
  p.type('Elsewhere');
  assert.equal(p.inputs()[2].checked, true);
  p.pick(0);
  assert.equal(p.area().value, 'Elsewhere');
  await p.click('Send answer');
  assert.deepEqual(p.sent()[0].picks, [{ options: [0], text: '' }]);
});
test('typed text and focus outlive a redraw, a failed send and a lost key', async () => {
  const reply = { now: 'down' };
  const p = await open({ cards: [Q()], server: { '/api/reply': () => reply.now } });
  p.type('Mine'); const node = p.area();
  await p.refresh(); await p.tick(3);
  assert.equal(p.area(), node); assert.equal(p.doc.activeElement, node);
  await p.click('Send answer');
  assert.match(p.status(), /Not sent.*still here/);
  reply.now = [403, { ok: false }]; p.answers['/api/replies'] = () => [403, { ok: false }];
  await p.click('Send answer');
  assert.equal(p.store['cockpit-send'], undefined, 'the refused key is cleared');
  assert.ok(p.button('Turn on answering'));
  await p.tick(2);
  assert.equal(p.area(), node); assert.equal(node.value, 'Mine');
});
test('a "gone" reply says "Already answered" and keeps the text until dismissed', async () => {
  const p = await open({ cards: [Q()], server: { '/api/reply': () => [410, { ok: false, result: 'gone' }] } });
  p.type('Mine'); p.live.cards = [];
  await p.click('Send answer');
  assert.match(p.text(), /^Already answered$/m);
  assert.equal(p.area().value, 'Mine'); assert.equal(p.area().readOnly, true);
  await p.click('Dismiss');
  assert.equal(p.area(), undefined);
});
test('a card withdrawn while typing stays; an untouched one goes; the same question back takes the draft', async () => {
  const p = await open({ cards: [Q()] });
  p.type('Mine'); p.live.cards = []; await p.refresh();
  assert.match(p.text(), /^Already answered$/m);
  p.live.cards = [Q({ id: 'q2', t: 50 })]; await p.refresh(); // the server restarted
  assert.doesNotMatch(p.text(), /Already answered/);
  assert.equal(p.area().value, 'Mine');
  await p.click('Send answer');
  assert.equal(p.calls.find(c => c.url === '/api/reply').body.id, 'q2');
  const idle = await open({ cards: [Q()] });
  idle.live.cards = []; await idle.refresh();
  assert.match(idle.text(), /^Already answered$/m);
  assert.equal(idle.button('Send answer'), undefined, 'its actions are gone');
  await idle.tick(12);
  assert.equal(idle.area(), undefined, 'nobody touched it, so it clears by itself');
});
test('several cards: the top one shows with its place, and next goes on', async () => {
  const p = await open({ cards: [Q({ t: 9 }), PLAN({ t: 1 }), Q({ id: 'q3', t: 20 }), Q({ id: 'far', sid: 'other', t: 0 })] });
  assert.match(p.text(), /1 of 3/); assert.ok(p.button('Approve plan'), 'the oldest first');
  await p.click('Next');
  assert.match(p.text(), /2 of 3/); assert.ok(p.button('Send answer'));
  await p.click('Previous'); await p.click('Previous');
  assert.match(p.text(), /3 of 3/);
});
test('the card sits under its task, and under the header on ALL SESSIONS', async () => {
  const p = await open({ cards: [Q()] });
  assert.ok(p.row.contains(p.area()));
  const all = await open({ cards: [Q()], sid: null });
  assert.ok(all.top.contains(all.area()));
  assert.match(all.text(), /Session: /);
});
test('"Answer in the terminal" sends released', async () => {
  const p = await open({ cards: [Q()] });
  await p.click('Answer in the terminal');
  assert.deepEqual(p.sent(), [{ kind: 'released' }]);
});
test('a plan is rendered escaped, shows its changes, and comments go back in one message', async () => {
  const p = await open({ cards: [PLAN()], server: { '/api/s/s/plans': () => [200, [{ version: 1, text: 'a\nold' }, { version: 2, text: 'a\nnew' }]] } });
  assert.match(p.all().find(e => e.className === 'rp-plan').html, /&lt;img src=x&gt;/);
  assert.match(p.text(), /Review plan version 2/);
  await p.click('Changes since version 1');
  assert.match(p.text(), /- old\n\+ new/);
  assert.equal(p.button('Send back').disabled, true);
  await p.click('Add a comment');
  assert.equal(p.doc.activeElement, p.area());
  p.type('Use B');
  await p.click('Approve plan');
  assert.equal(p.sent().length, 0); assert.match(p.text(), /Your comment won't be sent/);
  await p.click('Keep reviewing');
  await p.click('Send back');
  assert.deepEqual(p.sent(), [{ kind: 'sendback', text: 'Use B' }]);
});
test('cards spell out hidden characters; the answer and the quote carry the original', async () => {
  const X = '\u202e', M = /<span class="rv-hidden" data-raw="202E">U\+202E<\/span>/;
  const p = await open({ cards: [Q({ questions: [{ question: 'q' + X, header: 'h' + X, multiSelect: false, options: [{ label: 'l' + X, description: 'd' + X, preview: 'line\r\np' + X }, { label: 'B' }] }] })] });
  const htmls = () => p.doc.body.all.map(e => e.html).filter(Boolean);
  for (const s of ['q', 'h', 'l', 'd', 'Preview of l', 'line\np']) assert.ok(htmls().some(x => x.startsWith(s + '<span') && M.test(x)), s);
  assert.ok(!p.text().includes(X)); assert.ok(!htmls().some(x => x.includes(X)));

  const plan = await open({ cards: [PLAN({ plan: 'new' + X, version: 2 })], server: { '/api/s/s/plans': () => [200, [{ version: 1, text: 'old' + X }, { version: 2, text: 'new' + X }]] } });
  const shown = plan.doc.body.all.map(e => e.html).filter(Boolean);
  assert.ok(shown.some(x => x.startsWith('- old<span'))); assert.ok(shown.some(x => x.startsWith('+ new<span')));
  assert.ok(!shown.some(x => x.includes(X)));
});
test('a selection with marks in it is quoted in the original characters, without the printed address', async () => {
  const T = data => ({ nodeType: 3, nodeName: '#text', data });
  const N = (name, kids, attrs = {}) => ({ nodeType: 1, nodeName: name, childNodes: kids, getAttribute: k => attrs[k] || null });
  const mark = N('SPAN', [T('U+202E')], { 'data-raw': '202E', class: 'rv-hidden' }), addr = N('SPAN', [T(' (https://e.example)')], { class: 'rp-addr' });
  const part = N('#fragment', [N('P', [T('one '), mark, T('two '), N('A', [T('docs')]), addr]), N('UL', [N('LI', [T('three')]), N('LI', [T('U+202E')])])]);
  assert.equal(Reply.quoteOf(Reply.original(part)), 'one \u202etwo docs\nthree\nU+202E');

  const p = await open({ cards: [PLAN({ plan: 'x' })] }), at = p.doc.body.all.find(e => e.className === 'rp-plan');
  p.R; p.select({ anchorNode: at, focusNode: at, isCollapsed: false, rangeCount: 1, toString: () => 'one U+202Etwo', getRangeAt: () => ({ cloneContents: () => ({ ...part, querySelector: () => mark }) }) });
  await p.click('Comment on selection');
  assert.ok(p.doc.body.all.find(e => e.tag === 'blockquote').html.startsWith('one <span class="rv-hidden"'));
  p.type('no'); await p.click('Send back');
  assert.equal(p.sent()[0].text, '> one \u202etwo docs\n> three\n> U+202E\n\nno');
});
test('a plan with no comments is approved in one click', async () => {
  const p = await open({ cards: [PLAN()] });
  await p.click('Approve plan');
  assert.deepEqual(p.sent(), [{ kind: 'approve' }]);
});
test('a note: only on a paired page, editable, with its state, and kept when the session has ended', async () => {
  assert.equal((await open({ key: null })).R.noteButton('1:1'), null);
  const st = state(task('1'), go('1')), key = Object.keys(st.tasks)[0], answer = { now: [409, { ok: false, error: 'That session has ended.' }] };
  const p = await open({ st, server: { '/api/note': () => answer.now } });
  const el = p.R.noteButton(key);
  assert.equal(p.R.noteButton(key), el, 'the same element, so a rebuilt row keeps the draft');
  p.row.appendChild(el);
  await p.click('Write a note to Claude');
  p.area().value = ''; p.type('Try again');
  await p.click('Send note');
  assert.match(p.text(), /That session has ended\. Your note is still here/);
  assert.equal(p.area().value, 'Try again');
  answer.now = [403, { ok: false }];
  await p.click('Send note');
  assert.equal(p.area().value, 'Try again');
  assert.ok(p.button('Turn on answering'), 'offered even with no question open');
  p.store['cockpit-send'] = 'k'; await p.refresh();
  answer.now = [200, { ok: true, id: 'n1' }];
  p.live.notes = { s: [{ id: 'n1', text: 'Try again', task: '1', state: 'queued' }, { id: 'n2', text: 'Other', task: '2', state: 'sent' }] };
  await p.click('Send note');
  assert.deepEqual(p.calls.filter(c => c.url === '/api/note')[2].body, { sid: 's', task: '1', text: 'Try again' });
  assert.equal(p.area().value, '');
  assert.match(p.text(), /Queued\nTry again/); assert.doesNotMatch(p.text(), /Other/);
  p.live.notes.s[0].state = 'picked'; await p.refresh();
  assert.match(p.text(), /Picked up\nTry again/);
  assert.equal(p.status(), 'Claude picked up your note');
});
const plans = (...ids) => ids.map((id, i) => PLAN({ id, t: i + 1, plan: 'plan ' + id }));
const sentIds = p => p.calls.filter(c => c.url === '/api/reply').map(c => c.body.id);
const shownPlan = p => (p.all().find(e => e.className === 'rp-plan') || {}).html;

test('a double click decides one plan; the next one waits behind a button', async () => {
  const p = await open({ cards: plans('p1', 'p2') });
  await p.click('Approve plan');
  assert.deepEqual(sentIds(p), ['p1']);
  assert.equal(p.button('Approve plan'), undefined, 'no other live action under the pointer');
  assert.equal(shownPlan(p), '<p>plan p1</p>');
  assert.match(p.text(), /Plan approved/);
  p.live.cards = p.live.cards.slice(1); await p.refresh();
  await p.click('Next plan', 100); // the second half of the double click
  assert.equal(shownPlan(p), '<p>plan p1</p>');
  await p.click('Next plan');
  assert.equal(shownPlan(p), '<p>plan p2</p>');
  await p.click('Approve plan', 100);
  assert.deepEqual(sentIds(p), ['p1'], 'a third click does nothing either');
  await p.click('Approve plan');
  assert.deepEqual(sentIds(p), ['p1', 'p2']);
});
test('a double click on Approve does not wave the unsent comments through', async () => {
  const p = await open({ cards: plans('p1') });
  await p.click('Add a comment'); p.type('No');
  await p.click('Approve plan'); await p.click('Approve without comments', 100);
  assert.deepEqual(p.sent(), []);
  p.clock.now += 5000; p.button('Approve without comments').emit('click', 2); await settle();
  assert.deepEqual(p.sent(), [], 'the browser says it is a double click');
});
test('a card nobody has touched is never swapped for another', async () => {
  const chain = state(task('1'), task('2'), { kind: 'task_update', id: '2', addBlockedBy: ['1'] }, go('1'));
  const p = await open({ st: chain, cards: [PLAN({ id: 'low', agent: 'stranger', t: 1, plan: 'low' })] });
  p.live.cards = [...p.live.cards, PLAN({ id: 'high', t: 9, plan: 'high' })]; await p.refresh(); await p.tick(3);
  assert.equal(shownPlan(p), '<p>low</p>', 'a higher-ranked one waits');
  assert.match(p.text(), /2 of 2/);
  p.live.cards = p.live.cards.slice(1); await p.refresh();
  assert.equal(shownPlan(p), '<p>low</p>', 'answered elsewhere: it says so and stays');
  assert.match(p.text(), /^Already answered$/m);
  assert.equal(p.button('Approve plan'), undefined);
  await p.click('Next plan');
  assert.equal(shownPlan(p), '<p>high</p>');
});
test('a closed card never gives way to another by itself, and says that one waits', async () => {
  const p = await open({ cards: plans('p1', 'p2') });
  p.live.cards = p.live.cards.slice(1); await p.refresh();
  assert.match(p.text(), /Claude has another plan for you to review/);
  assert.match(p.status(), /^Already answered\. Claude has another plan/);
  await p.tick(60);
  assert.equal(shownPlan(p), '<p>plan p1</p>');
  await p.click('Next plan');
  assert.equal(shownPlan(p), '<p>plan p2</p>');
  const late = await open({ cards: plans('p1') });
  late.live.cards = []; await late.refresh(); await late.tick(5);
  late.live.cards = [Q()]; await late.refresh();
  assert.equal(late.status(), 'Already answered. Claude has another question');
  await late.tick(60);
  assert.ok(late.button('Next question'));
});
test('a computer clock set back does not leave the buttons dead', async () => {
  const p = await open({ cards: plans('p1') });
  p.clock.shift -= 3600e3;
  await p.click('Approve plan');
  assert.deepEqual(sentIds(p), ['p1']);
});
test('a choice counts at once, also on a card that just appeared; Send waits and says so', async () => {
  const p = await open({ cards: [Q({ t: 1 }), Q({ id: 'q2', t: 2 })] });
  await p.click('Next');
  p.pick(0, 100); assert.equal(p.button('Send answer').disabled, false); assert.equal(p.button('Send answer').attrs['aria-disabled'], 'true');
  await p.click('Send answer', 100); assert.deepEqual(p.sent(), []);
  await p.click('Send answer'); assert.equal(p.sent().length, 1);
});
test('moving on from a withdrawn card keeps its typed text', async () => {
  const p = await open({ cards: [Q({ t: 1 }), Q({ id: 'q2', t: 2 })] });
  p.type('Mine'); p.live.cards = p.live.cards.slice(1); await p.refresh();
  await p.click('Next question');
  assert.equal(p.area().value, '');
  await p.click('Previous');
  assert.equal(p.area().value, 'Mine');
});
test('a shown card keeps its row when Claude moves to another task', async () => {
  const st = state(task('1'), task('2'), go('1')), p = await open({ st, cards: [Q()] });
  const at = p.slots.at(-1);
  Core.apply(st, { t: 5000, ...go('2') }); await p.tick(2);
  assert.equal(p.slots.at(-1), at);
});
test('a code expires on the page even when every poll fails, and polling ends', async () => {
  for (const poll of ['down', [403, { ok: false }]]) {
    const p = await open({ key: null, st: waiting, server: { '/api/pair/start': () => [200, { code: '012345', ticket: 'x' }], '/api/pair': () => poll } });
    await p.click('Turn on answering'); await p.tick(118);
    assert.match(p.text(), /012345/);
    await p.tick(5);
    assert.doesNotMatch(p.text(), /012345/); assert.ok(p.button('Get a new code'));
    await p.tick(125); // the server keeps a confirmed key for 2 more minutes
    const polls = () => p.calls.filter(c => c.url === '/api/pair').length, n = polls();
    await p.tick(20);
    assert.equal(polls(), n);
  }
});
test('a code confirmed at the last second is still collected', async () => {
  let poll = 'down';
  const p = await open({ key: null, st: waiting, server: { '/api/pair/start': () => [200, { code: '012345', ticket: 'x' }], '/api/pair': () => poll } });
  await p.click('Turn on answering'); await p.tick(125);
  poll = [200, { state: 'granted', key: 'b'.repeat(64) }]; await p.tick(2);
  assert.equal(p.store['cockpit-send'], 'b'.repeat(64));
});
test('pairing in another tab ends the code here without calling it expired', async () => {
  let poll = { state: 'waiting' };
  const p = await open({ key: null, st: waiting, server: { '/api/pair/start': () => [200, { code: '012345', ticket: 'x' }], '/api/pair': () => [200, poll] } });
  await p.click('Turn on answering');
  p.store['cockpit-send'] = 'k'; await p.refresh(); poll = { state: 'expired' }; await p.tick(4);
  assert.equal(p.status(), 'Answering is on for this page');
});
test('ALL SESSIONS names the project, the mission and a short id, on cards and on the pairing panel', async () => {
  const item = { project: 'api', label: 'Add passkeys', waiting: { text: 'Claude asked you a question' } };
  const card = await open({ sid: null, st: item, cards: [Q()] });
  assert.match(card.text(), /Session: api, Add passkeys \(s\)/);
  assert.match((await open({ key: null, sid: null, st: item })).text(), /Session: api, Add passkeys \(s\)/);
});
async function noteOpen(answer) {
  const st = state(task('1'), go('1')), key = Object.keys(st.tasks)[0], p = await open({ st, server: { '/api/note': () => answer.now } });
  p.row.appendChild(p.R.noteButton(key));
  await p.click('Write a note to Claude');
  p.noted = () => p.calls.filter(c => c.url === '/api/note').map(c => c.body.text);
  return p;
}
test('a note that timed out may have gone through: a resend looks first', async () => {
  const answer = { now: 'down' }, p = await noteOpen(answer);
  p.type('Hi'); await p.click('Send note');
  assert.match(p.text(), /may have gone through/);
  assert.equal(p.area().value, 'Hi');
  answer.now = [200, { ok: true, id: 'n2' }];
  p.live.notes = { s: [{ id: 'n1', text: 'Hi', task: '1', state: 'queued' }] };
  await p.click('Send note');
  assert.deepEqual(p.noted(), ['Hi'], 'it had gone through');
  assert.equal(p.area().value, '');
  const lost = await noteOpen(answer); answer.now = 'down';
  lost.type('Hi'); await lost.click('Send note');
  answer.now = [200, { ok: true, id: 'n2' }]; await lost.click('Send note');
  assert.deepEqual(lost.noted(), ['Hi', 'Hi'], 'it had not');
});
test('a session notes cannot reach yet: the text stays, Send waits, a queued note says why', async () => {
  const p = await noteOpen({ now: [200, { ok: true, id: 'n1' }] }), why = /Notes can't reach this session yet\. They work in Claude Code in a terminal, from the end of Claude's current turn after pairing\./g;
  p.type('Hi');
  assert.equal(p.button('Send note').disabled, false, 'an older server sends no canNote');
  p.live.canNote = { s: false, other: true };
  p.live.notes = { s: [{ id: 'n0', text: 'Old', task: '1', state: 'queued' }, { id: 'n9', text: 'Older', task: '1', state: 'picked' }] };
  await p.refresh();
  assert.equal(p.button('Send note').disabled, true);
  p.type('Hi there'); assert.equal(p.button('Send note').disabled, true, 'typing does not turn it on');
  assert.equal(p.text().match(why).length, 2, 'beside Send, and once for the queued note');
  assert.match(p.text(), /Queued\n+Old\nNotes can't/); assert.doesNotMatch(p.text(), /Older\nNotes/);
  p.live.canNote.s = true; await p.refresh();
  assert.equal(p.area().value, 'Hi there'); assert.doesNotMatch(p.text(), why);
  await p.click('Send note');
  assert.deepEqual(p.noted(), ['Hi there']);
});
test('text typed while a note is sending is the next note, without the first', async () => {
  let done; const answer = { now: [200, { ok: true, id: 'n1' }] }, p = await noteOpen(answer);
  const hold = new Promise(r => (done = r)); answer.now = hold;
  p.answers['/api/note'] = () => answer.now;
  p.type('One'); await p.click('Send note');
  p.type(p.area().value + ' two');
  done([200, { ok: true, id: 'n1' }]); await settle(); answer.now = [200, { ok: true, id: 'n2' }];
  await p.click('Send note');
  assert.deepEqual(p.noted(), ['One', ' two']);
});
test('"Not sent" stays until the next action', async () => {
  const p = await open({ cards: [Q()], server: { '/api/reply': () => 'down' } });
  p.pick(0); await p.click('Send answer'); await p.tick(60);
  assert.match(p.status(), /Not sent/);
});
test('an own answer that is typed and deleted is not ticked and not unsent', async () => {
  const p = await open({ cards: [Q()] });
  p.type('Mine'); assert.equal(p.inputs().at(-1).checked, true);
  p.type(''); assert.equal(p.inputs().at(-1).checked, false); assert.equal(p.R.hasDraft(), false); assert.equal(p.button('Send answer').disabled, true);
  p.type('  '); assert.equal(p.R.hasDraft(), false);
});
test('hasDraft tells page.js when leaving would lose something', async () => {
  const p = await open({ cards: [Q()] });
  assert.equal(p.R.hasDraft(), false);
  p.type('Mine'); assert.equal(p.R.hasDraft(), true);
  p.live.cards = []; await p.refresh(); assert.equal(p.R.hasDraft(), true, 'withdrawn, not yet dismissed');
  await p.click('Dismiss'); assert.equal(p.R.hasDraft(), false);
  const n = await noteOpen({ now: [200, { ok: true, id: 'n1' }] });
  n.type('Hi'); assert.equal(n.R.hasDraft(), true);
  await n.click('Send note'); assert.equal(n.R.hasDraft(), false);
});
test('the demo card sends nothing and hands over the pick', async () => {
  const p = await open({ key: null }), got = [];
  p.R.demo(Q({ id: 'demo' }), r => got.push(r));
  await p.refresh(); await p.tick(2);
  p.pick(1);
  await p.click('Send answer');
  assert.equal(JSON.stringify(got), '[{"kind":"answer","picks":[{"options":[1],"text":""}]}]');
  assert.equal(p.calls.length, 0);
});
test('the page loads reply.js and reply.css, and the server and the live demo carry them', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const html = read('mission-cockpit/web/index.html'), server = read('mission-cockpit/scripts/server.js'), pages = read('.github/workflows/pages.yml');
  assert.ok(html.indexOf('src="plan.js"') < html.indexOf('src="reply.js"') && html.indexOf('src="reply.js"') < html.indexOf('src="page.js"'));
  for (const f of ['reply.js', 'reply.css']) { assert.ok(html.includes('"' + f + '"')); assert.ok(server.includes("'" + f + "'")); assert.ok(pages.includes('web/' + f)); }
});
