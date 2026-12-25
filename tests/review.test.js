'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const WEB = path.join(__dirname, '..', 'mission-cockpit', 'web');
const R = require('../mission-cockpit/web/review.js');

// Just enough DOM for render(): elements, text nodes, textContent and events.
const doc = {
  createElement(tag) {
    const on = {}, attrs = {};
    let own = '';
    return {
      tag, attrs, on, children: [], className: '', value: '', disabled: false, ownerDocument: doc,
      get textContent() { return own + this.children.map(c => c.textContent).join(''); },
      set textContent(v) { own = String(v); this.children = []; },
      set innerHTML(v) { throw new Error('innerHTML is not allowed: ' + v); },
      appendChild(c) { this.children.push(c); return c; },
      removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
      setAttribute(k, v) { attrs[k] = String(v); },
      addEventListener(t, fn) { on[t] = fn; },
      focus() { doc.activeElement = this; },
      setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
    };
  },
  createTextNode: s => ({ textContent: s, children: [] })
};
const walk = e => [e].concat(...e.children.map(walk));
const all = (el, cls) => walk(el).filter(e => (e.className || '').split(' ').includes(cls));
const one = (el, cls) => all(el, cls)[0];
const byText = (el, text) => walk(el).find(e => e.tag === 'button' && e.textContent === text);
const click = e => e.on.click();
const type = (e, v) => { e.value = v; e.on.input(); };
const tick = () => new Promise(r => setImmediate(r));

const RLO = '\u202e', ZW = '\u200b';
function data() {
  return {
    sid: 's1',
    files: [
      { file: 'src/a.js', status: 'modified', hunks: [{ header: '@@ -1,2 +1,2 @@', oldStart: 1, newStart: 1, lines: [' one', '-two', '+TWO' + RLO + '<img src=x>'] }] },
      { file: 'evil' + RLO + 'sj.exe', status: 'new', hunks: [], binary: true }
    ],
    groups: [
      { task: { key: '1:2', id: '2', mission: 1, subject: 'Build' + ZW + ' it' }, files: [
        { file: 'src/a.js', shared: true, findings: [{ source: 'eslint', line: 2, severity: 'error', text: 'bad' + RLO }, { source: 'ci', line: 90, severity: 'warning', text: 'far' }] }] },
      { task: null, files: [{ file: 'evil' + RLO + 'sj.exe', shared: false }] }
    ]
  };
}
function view(onNote, d = data()) {
  const el = doc.createElement('div');
  R.render(el, { state: {}, data: d, onNote });
  return el;
}

test('hidden and direction characters are spelled out, ordinary text and tabs are not', () => {
  assert.equal(R.visible('a\tb ' + RLO + ZW + '\u2066\ufeff\u0007\r'), 'a\tb U+202EU+200BU+2066U+FEFFU+0007U+000D');
  assert.equal(R.visible('\u{E0041}'), 'U+E0041');
  assert.equal(R.visible('caf\u00e9 \u05d0'), 'caf\u00e9 \u05d0');
});

test('a hostile diff, path, subject and finding are shown as text with the characters visible', () => {
  const el = view(() => {});
  assert.equal(all(el, 'rv-diff').length, 0, 'diffs are not drawn until opened');
  all(el, 'rv-head').forEach(click);
  const shown = el.textContent + walk(el).map(e => Object.values(e.attrs || {}).join(' ')).join(' ');
  assert.ok(!shown.includes(RLO) && !shown.includes(ZW));
  for (const s of ['TWOU+202E<img src=x>', 'evilU+202Esj.exe', 'BuildU+200B it', 'badU+202E', 'binary file']) assert.ok(el.textContent.includes(s), s);
  assert.doesNotMatch(fs.readFileSync(path.join(WEB, 'review.js'), 'utf8'), /innerHTML|insertAdjacentHTML/);
});

test('files are grouped by task with counts, the shared label and severity words; findings sit at their line', () => {
  const el = view(() => {});
  assert.deepEqual(walk(el).filter(e => e.tag === 'h3').map(e => e.textContent), ['#2 BuildU+200B it', 'Not tied to a task']);
  const head = one(el, 'rv-head');
  for (const s of ['shared', '1 added', '1 removed', 'findings: 1 error', 'findings: 1 warning']) assert.ok(head.textContent.includes(s), s);
  assert.equal(head.attrs['aria-expanded'], 'false');
  click(head);
  const lines = one(el, 'rv-lines').children;
  const added = lines.findIndex(e => e.className === 'rv-line rv-add');
  assert.match(lines[added + 2].textContent, /^Error: bad/, 'after the line and its comment slot');
  assert.match(one(el, 'rv-body').children[0].textContent, /^Warning, line 90: far/, 'a line outside the diff is listed first');
});

test('comments on a task go as one note quoting file and line, and are kept until it is sent', async () => {
  const sent = [];
  let answer = false;
  const el = view((text, key) => { sent.push([text, key]); return Promise.resolve(answer); });
  click(one(el, 'rv-head'));
  for (const [cls, text] of [['rv-add', 'why shout'], ['rv-del', 'keep this']]) {
    click(one(el, cls));
    type(walk(el).find(e => e.tag === 'textarea'), text);
    click(byText(el, 'Add comment'));
  }
  click(byText(el, 'Send 2 comments'));
  await tick();
  assert.deepEqual(sent[0], ['Review comments on task #2 BuildU+200B it\nsrc/a.js line 2: why shout\nsrc/a.js removed line 2: keep this', '1:2']);
  assert.match(el.textContent, /not sent/);
  answer = true;
  click(byText(el, 'Send 2 comments'));
  await tick();
  assert.match(el.textContent, /Note sent/);
  assert.equal(byText(el, 'Send 2 comments'), undefined);
});

test('the note limit is counted down and never cuts: over it, nothing can be added', () => {
  const el = view(() => {});
  click(one(el, 'rv-head'));
  click(one(el, 'rv-add'));
  const input = walk(el).find(e => e.tag === 'textarea'), add = byText(el, 'Add comment');
  const base = R.noteText(data().groups[0].task, [{ file: 'src/a.js', line: 2, text: 'x' }]).length - 1;
  type(input, 'x'.repeat(R.NOTE_MAX - base));
  assert.equal(add.disabled, false);
  assert.match(one(el, 'rv-left').textContent, /^0 characters left/);
  type(input, 'x'.repeat(R.NOTE_MAX - base + 3));
  assert.equal(add.disabled, true);
  assert.match(one(el, 'rv-left').textContent, /^3 characters over/);
  assert.equal(input.value.length, R.NOTE_MAX - base + 3);
});

test('drawing the same data again keeps what is open; new data keeps comments; another session does not', () => {
  const d = data(), el = view(() => {}, d);
  click(one(el, 'rv-head'));
  click(one(el, 'rv-add'));
  type(walk(el).find(e => e.tag === 'textarea'), 'half written');
  R.render(el, { data: d, onNote() {} });
  assert.equal(walk(el).find(e => e.tag === 'textarea').value, 'half written');
  R.render(el, { data: data(), onNote() {} });
  assert.equal(walk(el).find(e => e.tag === 'textarea').value, 'half written');
  R.render(el, { data: { ...data(), sid: 's2' }, onNote() {} });
  assert.equal(all(el, 'rv-diff').length, 0);
});

test('load sends the key only in its header and turns every failure into a sentence', async () => {
  const calls = [];
  const ok = await R.load('a b', 'KEY', (url, init) => { calls.push([url, init]); return Promise.resolve({ status: 200, json: () => Promise.resolve({ files: [], groups: [] }) }); });
  assert.equal(calls[0][0], '/api/s/a%20b/changes');
  assert.equal(calls[0][1].headers['x-cockpit-send'], 'KEY');
  assert.equal(ok.sid, 'a b');
  for (const [f, status] of [[() => Promise.resolve({ status: 403 }), 403], [() => Promise.reject(new Error('down')), 0]]) {
    const d = await R.load('s', 'KEY', f);
    assert.equal(d.status, status);
    assert.ok(d.reason && !JSON.stringify(d).includes('KEY'));
  }
  const el = view(() => {}, { sid: 's', files: [], groups: [], reason: 'git was not found on this computer.' });
  assert.equal(el.textContent, 'git was not found on this computer.');
});

const CORNER = 'Mission Cockpit \u00b7 github.com/fbrinadze-gti/mission-cockpit';
test('the recap picture says the title, the numbers that are not null and the repo address, nothing else', () => {
  const said = [];
  const ctx = { measureText: s => ({ width: s.length * 30 }), fillRect() {}, strokeRect() {}, fillText: s => said.push(s) };
  R.draw(ctx, { title: 'Mission 1', tasks: 7, agents: 1, ms: 190 * 60e3, accuracy: null, cost: 9, project: 'secret' }, 'Passkeys' + RLO);
  assert.deepEqual(said, ['PasskeysU+202E', '7', 'Tasks', '1', 'Agent', '3 h 10 min', 'Time taken', CORNER]);
  said.length = 0;
  R.draw(ctx, { title: 'T', tasks: 0, agents: 0, ms: 0, accuracy: 91 }, 'long word '.repeat(40));
  assert.equal(said.filter(s => /long|word/.test(s)).length, 2, 'two title lines');
  assert.match(said[1], /\u2026$/);
  assert.ok(said.includes('91%') && said.includes('Estimate accuracy'));
});

const textarea = el => walk(el).find(e => e.tag === 'textarea');
function comment(el, cls, text) { click(one(el, cls)); type(textarea(el), text); click(byText(el, 'Add comment')); }
function opened(onNote) { const el = view(onNote); click(one(el, 'rv-head')); return el; }

test('a redraw with no data yet keeps the comments', () => {
  const el = opened(() => {});
  comment(el, 'rv-add', 'kept?');
  R.render(el, { data: null, onNote() {} });
  R.render(el, { data: data(), onNote() {} });
  assert.match(el.textContent, /kept\?/);
});

test('a half-written comment comes back after clicking another line, or the same one; Cancel drops it', () => {
  const el = opened(() => {});
  click(one(el, 'rv-add'));
  type(textarea(el), 'typed');
  click(one(el, 'rv-add'));
  assert.equal(textarea(el).value, 'typed', 'same line again');
  click(one(el, 'rv-del'));
  assert.equal(textarea(el).value, '');
  click(one(el, 'rv-add'));
  assert.equal(textarea(el).value, 'typed', 'back from another line');
  click(byText(el, 'Cancel'));
  click(one(el, 'rv-add'));
  assert.equal(textarea(el).value, '');
});

test('while a note is on its way nothing sends again, redrawn or not, and a failure shows in the live view', async () => {
  const sent = [];
  let answer;
  const onNote = text => { sent.push(text); return new Promise(r => { answer = r; }); };
  const el = opened(onNote);
  comment(el, 'rv-add', 'once');
  click(byText(el, 'Send 1 comment'));
  await tick();
  comment(el, 'rv-del', 'second');
  assert.equal(byText(el, 'Send 2 comments').disabled, true);
  R.render(el, { data: data(), onNote });
  const again = byText(el, 'Send 2 comments');
  assert.equal(again.disabled, true);
  click(again);
  await tick();
  assert.equal(sent.length, 1);
  answer(false);
  await tick();
  assert.match(el.textContent, /not sent/);
  assert.equal(byText(el, 'Send 2 comments').disabled, false);
});

test('comments on a task that left the changes stay in their own box, to send or remove', async () => {
  const sent = [];
  const onNote = (text, key) => { sent.push([text, key]); return Promise.resolve(true); };
  const el = opened(onNote);
  comment(el, 'rv-add', 'orphan');
  click(one(el, 'rv-del'));
  type(textarea(el), 'never added');
  const d = data();
  d.groups.shift();
  R.render(el, { data: d, onNote });
  assert.match(el.textContent, /no longer in the changes/);
  assert.match(el.textContent, /orphan/);
  assert.match(el.textContent, /never added/);
  assert.ok(byText(el, 'Remove'));
  click(byText(el, 'Send 2 comments'));
  await tick();
  assert.equal(sent[0][1], '1:2');
  assert.match(el.textContent, /Note sent/);
});

test('new data gives the cursor back to the comment being typed, and only then', () => {
  const el = opened(() => {});
  click(one(el, 'rv-add'));
  const before = textarea(el);
  type(before, 'half written');
  before.selectionStart = before.selectionEnd = 4;
  R.render(el, { data: data(), onNote() {} });
  const after = textarea(el);
  assert.notEqual(after, before);
  assert.equal(doc.activeElement, after);
  assert.deepEqual([after.selectionStart, after.selectionEnd], [4, 4]);
  doc.activeElement = null;
  R.render(el, { data: data(), onNote() {} });
  assert.equal(doc.activeElement, null);
});

test('paths in the comment list are isolated, and the recap title box holds no hidden characters', () => {
  const el = opened(() => {});
  comment(el, 'rv-add', 'x');
  assert.equal(one(one(el, 'rv-note'), 'rv-name').textContent, 'src/a.js');
  global.document = doc;
  doc.body = doc.createElement('body');
  const make = doc.createElement;
  doc.createElement = tag => Object.assign(make(tag), { showModal() {}, select() {} });
  try {
    const d = R.recapDialog({ title: 'a' + RLO + 'b' + ZW, tasks: 1 });
    const input = walk(d).find(e => e.tag === 'input');
    assert.equal(input.value, 'ab');
    type(input, 'c' + RLO);
    assert.equal(input.value, 'c');
  } finally { doc.createElement = make; delete global.document; }
});

test('the recap uses the singular for 1 and leaves out agents when there are none', () => {
  const labels = d => R.recapParts(d).stats.map(s => s.label);
  assert.deepEqual(labels({ tasks: 1, agents: 1, ms: 60e3 }), ['Task', 'Agent', 'Time taken']);
  assert.deepEqual(labels({ tasks: 2, agents: 0, ms: 0 }), ['Tasks', 'Time taken']);
});

test('the view tells the browser its theme, so scrollbars match', () => {
  const css = fs.readFileSync(path.join(WEB, 'review.css'), 'utf8');
  assert.match(css, /\.rv\{[^}]*color-scheme:dark/);
  assert.match(css, /\[data-theme=light\] \.rv\{color-scheme:light\}/);
});

test('comment and finding boxes are as wide as the visible diff, not as the longest line', () => {
  const css = fs.readFileSync(path.join(WEB, 'review.css'), 'utf8');
  assert.match(css, /\.rv-diff\{[^}]*container-type:inline-size/);
  assert.match(css, /\.rv-diff \.rv-finding,\.rv-diff \.rv-editor\{[^}]*position:sticky;left:12px;width:calc\(100cqw - 24px\)/);
});

test('each session keeps its own comments and send status across a switch', async () => {
  let answer;
  const onNote = () => new Promise(r => { answer = r; });
  const el = opened(onNote), other = () => ({ ...data(), sid: 's2' });
  comment(el, 'rv-add', 'mine');
  click(byText(el, 'Send 1 comment'));
  await tick();
  R.render(el, { data: null, onNote });
  R.render(el, { data: other(), onNote });
  assert.doesNotMatch(el.textContent, /mine/);
  R.render(el, { data: data(), onNote });
  assert.equal(byText(el, 'Send 1 comment').disabled, true, 'still on its way');
  R.render(el, { data: other(), onNote });
  answer(false);
  await tick();
  assert.doesNotMatch(el.textContent, /not sent/);
  R.render(el, { data: data(), onNote });
  assert.match(el.textContent, /mine/);
  assert.match(el.textContent, /not sent/);
});

test('a failed load leaves a half-written comment unadded, and it comes back with the next good one', () => {
  const el = opened(() => {});
  click(one(el, 'rv-add'));
  type(textarea(el), 'not added yet');
  R.render(el, { data: { sid: 's1', files: [], groups: [], reason: 'The cockpit server did not answer.' }, onNote() {} });
  assert.doesNotMatch(el.textContent, /not added yet/);
  assert.equal(byText(el, 'Send 1 comment'), undefined);
  R.render(el, { data: data(), onNote() {} });
  assert.equal(textarea(el).value, 'not added yet');
  assert.equal(byText(el, 'Send 1 comment'), undefined);
});

test('the page loads the review files and the server and the site serve them', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const f of ['review.js', 'review.css']) {
    assert.ok(read('mission-cockpit/web/index.html').includes('"' + f + '"'), f);
    assert.ok(read('mission-cockpit/scripts/server.js').includes("['" + f + "'"), f);
    assert.ok(read('.github/workflows/pages.yml').includes('mission-cockpit/web/' + f), f);
  }
});
