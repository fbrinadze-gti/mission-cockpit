'use strict';
// The finish moment and the card to share (web/share.js), and what the page does with them.
const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../mission-cockpit/web/core.js');
const Share = require('../mission-cockpit/web/share.js');
const { openPage } = require('./fixtures/dom');

const MIN = 60e3, T0 = Date.parse('2026-12-01T09:00:00Z');
const at = (min, e) => Object.assign({ t: T0 + min * MIN }, e);
const start = [at(0, { kind: 'session_start', cwd: '/code/secret-project', branch: 'feat/secret-branch' }), at(0, { kind: 'prompt', text: 'Secret prompt <b>&"' })];
const file = (id, min = 0) => at(min, { kind: 'task_create', id: String(id), subject: 'Secret task ' + id });
const go = (id, min, agent) => at(min, { kind: 'task_update', id: String(id), status: 'in_progress', agent });
const fin = (id, min, agent) => at(min, { kind: 'task_update', id: String(id), status: 'completed', agent });
const asked = (min, more) => at(min, { kind: 'tool', name: 'AskUserQuestion', summary: '', ...more });
const agent = (n, min) => [at(min, { kind: 'agent_launch', type: 'general-purpose', desc: 'Secret work ' + n, bg: true }), at(min, { kind: 'agent_start', agent_id: 'x' + n, agent_type: 'general-purpose' })];
const model = (events, m = 1) => Share.model(Core.replay(start.concat(events).sort((a, b) => a.t - b.t)), m);
const chain = n => [...Array(n)].flatMap((_, i) => [file(i + 1), go(i + 1, i * 5), fin(i + 1, i * 5 + 4)]);
const apart = m => m.rings.forEach(r => r.forEach((s, i) => {
  assert.ok(s.from >= 0 && s.to <= 1 && s.from <= s.to, JSON.stringify(s));
  if (i) assert.ok(s.from >= r[i - 1].to, 'overlap on a ring');
}));

test('7, 26 and 61 tasks in a row are one ring with a mark for each', () => {
  for (const n of [7, 26, 61]) {
    const m = model(chain(n));
    assert.equal(m.tasks, n); assert.equal(m.ms, (n * 5 - 1) * MIN); assert.equal(m.agents, 0);
    assert.equal(m.rings.length, 1); assert.equal(m.rings[0].length, n); apart(m);
    assert.equal(Share.svg(m, {}).match(/class="arc"/g).length, n);
  }
});

test('one task, even one that took no time, still draws a ring', () => {
  assert.deepEqual(model([file(1), go(1, 0), fin(1, 24)]).rings, [[{ from: 0, to: 1, answered: false }]]);
  assert.deepEqual(model([file(1), fin(1, 0)]).rings, [[{ from: 0, to: 1, answered: false }]]);
  const s = Share.svg(model([file(1), go(1, 0), fin(1, 24)]), {});
  assert.match(s, /24 min/); assert.match(s, /1 task finished/); assert.doesNotMatch(s, /agent|answer|fill="#a1a1a8"><|, </);
  assert.doesNotMatch(s, /NaN|undefined|Infinity/);
});

test('an unfinished mission has no picture', () => {
  assert.equal(model([file(1), go(1, 0)]), null);
  assert.equal(model([], 1), null);
});

test('tasks that overlap on one agent go to different rings', () => {
  const m = model([file(1), file(2), file(3), go(1, 0), go(2, 5), fin(1, 10), go(3, 10), fin(2, 20), fin(3, 30)]);
  assert.equal(m.rings.length, 2); apart(m);
  assert.deepEqual(m.rings.map(r => r.length), [2, 1]);
});

test('12 agents give 8 rings, the rest share the last, and an answer there is not painted over', () => {
  const ev = [...Array(12)].flatMap((_, i) => [file(i + 1), ...agent(i + 1, i + 1), go(i + 1, i + 1, 'x' + (i + 1)), fin(i + 1, 40 + i, 'x' + (i + 1))]);
  const m = model(ev.concat(asked(30, { agent: 'x12' })));
  assert.equal(m.agents, 12); assert.equal(m.rings.length, 8); apart(m);
  assert.deepEqual(m.rings[7].filter(s => s.answered).map(s => [Math.round(s.from * 51), Math.round(s.to * 51)]), [[12, 51]]);
  assert.equal(m.rings.slice(0, 7).flat().some(s => s.answered), false);
});

test('an answer is a question answered, a plan approved or a plan sent back, once each', () => {
  const m = model([file(1), file(2), go(1, 0), asked(2), asked(3, { ok: false }),
    at(3, { kind: 'waiting', text: 'Claude needs your permission to use Bash' }), at(4, { kind: 'tool', name: 'Bash', summary: 'ls' }), fin(1, 5),
    at(5.5, { kind: 'tool', name: 'ExitPlanMode' }), at(5.5, { kind: 'plan', version: 2, decision: 'approved' }),
    go(2, 6), at(6.5, { kind: 'waiting', text: 'Claude wants you to review a plan' }), at(7, { kind: 'plan', version: 1, decision: 'sentback' }), fin(2, 9)]);
  assert.equal(m.answers, 3);
  assert.deepEqual(m.rings[0].map(s => s.answered), [true, true]);
  assert.match(Share.svg(m, {}), /3 answers from me/);
});

test('answers before the first task belong to the mission they led to, not to the one before', () => {
  const ev = [asked(0), file(1, 1), go(1, 1), fin(1, 5), at(6, { kind: 'prompt', text: 'Next' }), asked(7), asked(8), file(2, 9), go(2, 9), fin(2, 12)];
  assert.equal(model(ev, 1).answers, 1);
  assert.equal(model(ev, 2).answers, 2);
  assert.equal(model(ev.slice(0, 7), 1).answers, 1, 'the finished one does not grow while the next is discussed');
});

test('an event marked unanswered is not an answer', () => {
  assert.equal(model([file(1), go(1, 0), asked(1, { unanswered: true }), asked(2), fin(1, 5)]).answers, 1);
});

test('the first mission takes every answer that came before it, however much happened in between', () => {
  const ev = [asked(0)];
  for (let i = 0; i < 500; i++) ev.push(at(i / 100, { kind: 'compact' }));
  assert.equal(model(ev.concat(at(10, { kind: 'plan', version: 1, decision: 'sentback' }), file(1, 11), fin(1, 12))).answers, 2);
  assert.equal(model([asked(0), file(1, 1), fin(1, 2)]).answers, 1);
});

test("a sub-agent's plan sent back is not marked on main's task", () => {
  const plan = who => model([file(1), file(2), ...agent(1, 0), go(1, 0), go(2, 0, 'x1'), at(2, { kind: 'waiting', text: 'Claude wants you to review a plan', agent: who }),
    at(3, { kind: 'plan', version: 1, decision: 'sentback' }), fin(1, 5), fin(2, 5, 'x1')]);
  assert.deepEqual(plan('x1').rings.map(r => r[0].answered), [false, true]);
  assert.deepEqual(plan(null).rings.map(r => r[0].answered), [true, false]);
  assert.equal(plan('x1').answers, 1);
});

test('a long mission keeps every answer, past what the story and the log keep', () => {
  const ev = [file(1), go(1, 0), asked(1)];
  for (let i = 0; i < 1500; i++) ev.push(at(2 + i / 10, { kind: 'tool', name: 'Bash', summary: 'x' + i, ok: i % 2 === 0 }));
  assert.equal(model(ev.concat(fin(1, 545))).answers, 1);
});

test('the picture holds the numbers and nothing private; the name only when asked, escaped and cut to fit', () => {
  const m = model([file(1), ...agent(1, 0), go(1, 0, 'x1'), asked(1, { agent: 'x1' }), fin(1, 190, 'x1')]);
  assert.doesNotMatch(JSON.stringify(m), /secret/i);
  const plain = Share.svg(m, {});
  assert.doesNotMatch(plain, /secret|general/i);
  assert.deepEqual(plain.match(/>[^<>]+</g).map(s => s.slice(1, -1)), ['3 h 10 min', '1 task finished', '1 agent, ', '1 answer from me', 'Mission Cockpit', 'github.com/fbrinadze-gti/mission-cockpit']);
  assert.match(plain, /^<svg [^>]*width="1200" height="630"/);
  assert.doesNotMatch(plain.replace('xmlns="http://www.w3.org/2000/svg"', ''), /https?:|href|url\(|<image|<style|<script/);
  const named = Share.svg(m, { name: '</text><script>"&\u202e\u0000\ud800 ' + 'W'.repeat(200) });
  assert.match(named, /&lt;\/text&gt;&lt;script&gt;&quot;&amp;/); assert.doesNotMatch(named, /<script|[\u202e\u0000\ud800]/);
  assert.match(named, /W…</); assert.ok(named.length - plain.length < 260, 'cut to fit');
  assert.equal(Share.svg(m, { name: '  ' }).includes('y="100"'), false);
});

test('marks on a crowded ring never touch or leave it', () => {
  for (const n of [1, 61, 700]) {
    const segs = [...Array(n)].map((_, i) => ({ from: i / n / 50, to: (i + 1) / n / 50 })).concat({ from: .5, to: 1 });
    const out = Share.spread(segs, 1700);
    out.forEach((s, i) => { assert.ok(s[1] > s[0] && s[0] > -.001 && s[1] < 1700.001); if (i) assert.ok(s[0] > out[i - 1][1]); });
  }
});

/* ---------- the dialog and the moment ---------- */
const DONE = [...start, file(1), file(2), go(1, 0), fin(1, 5)];
const page = (more = {}, o = {}) => {
  const p = openPage({ events: DONE, path: '/s/abc', ...o });
  p.win.matchMedia = q => ({ matches: !!more.calm && /reduced-motion/.test(q), addEventListener() {} });
  const El = Object.getPrototypeOf(p.doc.createElement('dialog'));
  El.showModal = function () { this.open = true; };
  El.close = function () { this.open = false; this.emit('close'); };
  p.plays = 0; El.animate = () => { p.plays++; };
  p.stream && p.stream.init(); p.tick();
  return p;
};
const ev = (p, e) => { p.stream.emit('ev', e); p.tick(); };
const named = (p, text) => p.doc.querySelectorAll('button').find(b => b.textContent === text);
const moment = p => p.doc.querySelector('.share-moment');

test('the moment plays once when the last task finishes, and does not take the focus', () => {
  const p = page();
  assert.equal(moment(p), null); assert.equal(p.$('share-btn').hidden, true);
  p.$('theme-btn').focus();
  ev(p, fin(2, 9));
  assert.ok(moment(p)); assert.ok(p.plays > 0); assert.equal(p.doc.activeElement, p.$('theme-btn'));
  assert.equal(p.$('share-btn').hidden, false);
  const plays = p.plays;
  moment(p).querySelectorAll('button').find(b => b.textContent === 'Close').click(); assert.equal(moment(p), null);
  ev(p, go(2, 10)); assert.equal(p.$('share-btn').hidden, true);
  ev(p, fin(2, 11));
  assert.equal(moment(p), null); assert.equal(p.plays, plays, 'once');
});

test('the moment stays away while Claude waits, a card is open or something is unsent, and leaves when a wait or a mission starts', () => {
  const ASK = at(8, { kind: 'waiting', text: 'Claude asked you a question', agent: 'zz' });
  let p = page(); ev(p, ASK); ev(p, fin(2, 9));
  assert.equal(moment(p), null); assert.equal(p.$('share-btn').hidden, false, 'the button stays');
  for (const [name, v] of [['showing', { sid: 'abc', tool: 'AskUserQuestion', t: T0, el: null }], ['hasDraft', true]]) {
    p = page(); const was = p.win.CockpitReply[name];
    p.win.CockpitReply[name] = () => v; p.stream.emit('ev', fin(2, 9));
    assert.equal(moment(p), null, name);
    p.win.CockpitReply[name] = was;
  }
  p = page(); ev(p, fin(2, 9)); assert.ok(moment(p));
  ev(p, ASK); assert.equal(moment(p), null);
  p = page(); ev(p, fin(2, 9)); ev(p, file(3, 10)); assert.equal(moment(p), null);
  p = page(); ev(p, fin(2, 9)); p.win.CockpitReply.hasDraft = () => true; p.tick(); assert.equal(moment(p), null, 'typing started');
});

test('deleting the last open task is not finishing; a reopened task of an earlier mission is', () => {
  let p = page(); ev(p, at(9, { kind: 'task_update', id: '2', status: 'deleted' }));
  assert.equal(moment(p), null); assert.equal(p.$('share-btn').hidden, false);
  p = page({}, { events: [...DONE, fin(2, 9), file(3, 10), go(2, 11)] });
  ev(p, fin(2, 20)); assert.match(moment(p).innerHTML, />20 min</);
});

test('a reconnect does not play the moment again', () => {
  const p = page(); ev(p, fin(2, 9)); moment(p).querySelectorAll('button').find(b => b.textContent === 'Close').click();
  p.stream.emit('init', { events: [...DONE, fin(2, 9), go(2, 10)], opts: {} }); p.tick();
  ev(p, fin(2, 11)); assert.equal(moment(p), null);
});

test('the demo counts only what the visitor answered, and a restart clears the picture', () => {
  const p = page({}, { path: '/', search: '?demo', events: [] });
  let shown = []; p.win.CockpitShare.finish = m => { shown.push(m); };
  let cleared = 0; const clear = p.win.CockpitShare.clear; p.win.CockpitShare.clear = () => { cleared++; clear(); };
  for (let i = 0; i < 300 && !shown.length; i++) p.advance(1000);
  assert.equal(shown[0].answers, 0);
  p.$('replay').onclick(); assert.equal(cleared, 1);
  for (let i = 0; i < 300 && shown.length < 2; i++) p.advance(1000);
  assert.equal(shown.length, 2, 'a restarted demo plays it again');
});

test('clear() takes away the moment, the dialog and the wait for a hidden tab', () => {
  const p = page(); p.doc.hidden = true; ev(p, fin(2, 9)); p.$('share-btn').click();
  p.win.CockpitShare.clear();
  assert.equal(moment(p), null); assert.equal(p.doc.querySelector('.share'), null);
  p.doc.hidden = false; p.doc.on.visibilitychange.forEach(fn => fn()); assert.equal(p.plays, 0);
});

test('a replay of an unfinished mission offers no picture', () => {
  const p = page({}, { events: [...DONE, fin(2, 9), go(2, 10)], search: '?replay' }), seen = [];
  for (let i = 0; i < 30; i++) { p.advance(400); seen.push(p.$('share-btn').hidden); }
  assert.ok(seen.every(Boolean));
});

test('the card is a labelled section and says so in the live region', () => {
  const p = page(); ev(p, fin(2, 9));
  assert.equal(moment(p).getAttribute('role'), null); assert.equal(moment(p).getAttribute('aria-label'), 'Mission finished');
  p.advance(1500); assert.match(p.$('live').textContent, /mission is finished/i);
  const gone = page(); ev(gone, fin(2, 9)); gone.win.CockpitShare.dismiss(); gone.advance(1500);
  assert.doesNotMatch(gone.$('live').textContent, /mission is finished/i, 'the card went first');
});

test('no moment for a mission already finished when opened, or in a replay', () => {
  const p = page({}, { events: [...DONE, fin(2, 9)] });
  assert.equal(moment(p), null); assert.equal(p.$('share-btn').hidden, false);
  ev(p, at(10, { kind: 'stop' })); assert.equal(moment(p), null);
  const r = page({}, { events: [...DONE, fin(2, 9)], search: '?replay' });
  r.advance(60e3);
  assert.equal(r.$('share-btn').hidden, false); assert.equal(moment(r), null);
  r.$('share-btn').click();
  assert.match(r.doc.querySelector('.share').innerHTML, />9 min</, 'a replay shares the real time');
});

test('under Reduce Motion the finished picture simply appears', () => {
  const p = page({ calm: true });
  ev(p, fin(2, 9));
  assert.ok(moment(p)); assert.equal(p.plays, 0);
});

test('a moment in a hidden tab waits until somebody looks', () => {
  const p = page();
  p.doc.hidden = true; ev(p, fin(2, 9));
  assert.ok(moment(p)); assert.equal(p.plays, 0);
  p.doc.hidden = false; p.doc.on.visibilitychange.forEach(fn => fn());
  assert.ok(p.plays > 0);
});

test('Copy image is there only where the browser can; the name is off until ticked; closing returns the focus', () => {
  const p = page({}, { events: [...DONE, fin(2, 9)] }), btn = p.$('share-btn');
  btn.focus(); btn.click();
  const d = p.doc.querySelector('.share');
  assert.equal(named(p, 'Copy image').hidden, true); assert.equal(named(p, 'Save image').hidden, false);
  assert.doesNotMatch(d.innerHTML, /secret/i);
  const tick = d.querySelector('input'); assert.equal(tick.checked, false);
  tick.checked = true; tick.emit('change');
  assert.match(d.querySelector('svg').outerHTML, /Secret prompt/);
  const field = d.querySelectorAll('input')[1];
  assert.equal(field.value, 'Secret prompt <b>&"');
  field.value = 'My release'; field.emit('input');
  assert.match(d.querySelector('svg').outerHTML, /My release/); assert.doesNotMatch(d.innerHTML.replace(/value="[^"]*"/g, ''), /Secret/);
  tick.checked = false; tick.emit('change'); assert.doesNotMatch(d.querySelector('svg').outerHTML, /My release/); assert.equal(field.parentNode.hidden, true);
  p.doc.activeElement = tick;
  d.close(); // what Escape does to a dialog
  assert.equal(p.doc.querySelector('.share'), null); assert.equal(p.doc.activeElement, btn);
  p.win.ClipboardItem = function () {}; p.win.navigator.clipboard = { write() {} };
  btn.click(); assert.equal(named(p, 'Copy image').hidden, false);
  const again = p.doc.querySelector('.share').querySelectorAll('input');
  assert.equal(again[0].checked, false); assert.equal(again[1].value, 'Secret prompt <b>&"', 'nothing is remembered');
});

test('focus goes to a visible control when Share is folded away', () => {
  const p = page({}, { events: [...DONE, fin(2, 9)] }), btn = p.$('share-btn');
  btn.click(); btn.focus = () => {};
  p.doc.querySelector('.share').close();
  assert.equal(p.doc.activeElement, p.$('menu-btn'));
});

test('a picture that cannot be made or copied says so', async () => {
  const p = page({}, { events: [...DONE, fin(2, 9)] }), settle = () => new Promise(r => setImmediate(r));
  p.win.navigator.clipboard = { write() {} };
  p.win.ClipboardItem = function () { throw new TypeError('no promises here'); };
  let how = null;
  p.win.Image = function () { const i = this; Object.defineProperty(i, 'src', { set() { setImmediate(() => i.onload()); } }); };
  p.$('share-btn').click();
  const said = () => p.doc.querySelector('.share-said').textContent;
  named(p, 'Copy image').click(); await settle(); await settle();
  assert.equal(said(), 'The image could not be copied. Use Save image.');
  const El = Object.getPrototypeOf(p.doc.createElement('canvas'));
  for (how of [() => null, () => ({ drawImage() {} }), () => { throw new Error('x'); }]) {
    El.getContext = how; El.toBlob = () => { throw new Error('tainted'); };
    named(p, 'Save image').click(); await settle(); await settle(); await settle();
    assert.equal(said(), 'The picture could not be made.');
    p.doc.querySelector('.share-said').textContent = '';
  }
});

test('All sessions shows nothing of a finished mission', () => {
  const p = page(); ev(p, fin(2, 9)); assert.ok(moment(p));
  p.doc.on.click.forEach(f => f({ target: p.$('hangar-btn'), button: 0, preventDefault() {} }));
  assert.equal(p.win.location.pathname, '/'); assert.equal(moment(p), null);
});

test('the time on the card runs from the request, and the header says the same', () => {
  const t = Date.now(), M = (min, e) => ({ t: t - (40 - min) * MIN, ...e }), done = { kind: 'task_update', id: '1', status: 'completed' };
  const run = more => {
    const events = [M(0, { kind: 'session_start', cwd: '/w/p' }), ...more, M(1, { kind: 'prompt', text: 'Go' }), M(6, { kind: 'task_create', id: '1', subject: 'A' }), M(7, { kind: 'task_update', id: '1', status: 'in_progress' }), M(29, done)];
    const p = openPage({ events, path: '/s/abc' }); p.stream.init(); p.tick();
    return { said: p.$('eta-lbl').textContent + ' ' + p.$('eta').textContent, clock: p.$('clock').textContent, card: Share.svg(Share.model(Core.replay(events), 1), {}) };
  };
  const plain = run([]);
  assert.equal(plain.said, 'Took 28 min'); assert.match(plain.card, />28 min</); assert.equal(plain.clock, '28 min');
  assert.equal(run([M(0, { kind: 'prior', durations: { '*': 10 * MIN } })]).said, 'Took 28 min, planned 16 min');
});
