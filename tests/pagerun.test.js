'use strict';
// web/page.js run against a stub DOM: what a browser would draw, not what the source says.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openPage } = require('./fixtures/dom');

// One completed task, then the session goes idle, ends, or stays at work.
function sample(kind) {
  const t = Date.now();
  const events = [
    { kind: 'session_start', cwd: '/code/acme', source: 'startup' },
    { kind: 'task_create', id: '1', subject: 'Map the code' },
    { kind: 'task_update', id: '1', status: 'completed' }
  ];
  if (kind !== 'active') events.push({ kind: kind === 'idle' ? 'stop' : 'session_end' });
  return events.map(e => Object.assign({ t }, e));
}

test('the page on the remote host connects instead of playing the demo', () => {
  const p = openPage({ events: sample('active'), path: '/s/abc', protocol: 'https:', hostname: 'box.tail1.ts.net' });
  assert.match(p.stream.url, /^\/api\/s\/abc\/stream\?k=/);
  assert.notEqual(p.$('demo').style.display, 'flex');
});

test('the public demo still plays when /api/health is missing', () => {
  for (const at of [{ protocol: 'https:', hostname: 'someone.github.io', health: false, key: null }, { protocol: 'file:', hostname: '' }]) {
    const p = openPage(at);
    assert.equal(p.stream, undefined, at.protocol);
    assert.equal(p.$('demo').style.display, 'flex', at.protocol);
    assert.equal(p.$('notice').innerHTML, '', at.protocol);
  }
});

test('a page with a key never plays the demo: it says it cannot reach the cockpit, retries, then connects', () => {
  const p = openPage({ events: sample('active'), path: '/s/abc', protocol: 'https:', hostname: 'box.tail1.ts.net', health: false });
  const away = () => {
    assert.equal(p.stream, undefined);
    assert.notEqual(p.$('demo').style.display, 'flex');
    assert.match(p.$('notice').innerHTML, /Can't reach the cockpit\. Trying again/);
  };
  away();
  assert.ok(p.timers.some(t => t.ms === 8000), '8 s per try');
  p.fire(5000); away(); // still down: another try is queued
  p.up(); p.fire(5000);
  assert.match(p.stream.url, /^\/api\/s\/abc\/stream\?k=/);
  assert.equal(p.$('notice').innerHTML, '');
  assert.ok(!p.timers.some(t => t.ms === 5000), 'no retry left once connected');
});

test('a page with no key and no cockpit plays the demo', () => {
  const p = openPage({ protocol: 'https:', hostname: 'box.tail1.ts.net', health: false, key: null });
  assert.equal(p.$('demo').style.display, 'flex');
  assert.ok(!p.timers.some(t => t.ms === 5000), 'no retry');
});

for (const kind of ['idle', 'ended', 'active']) test(`opening an ${kind} session draws its tasks at once`, () => {
  const p = openPage({ events: sample(kind), path: '/s/abc' });
  p.stream.init(); p.tick();
  assert.match(p.$('gantt-wrap').innerHTML, /Map the code/);
});

/* ---------- v1.13.0: the living timeline ---------- */
const fs = require('fs');
const path = require('path');
const WEB = path.join(__dirname, '..', 'mission-cockpit', 'web');

// #1 done, #2 under way by a stuck agent, #3 waiting on the user (main), #4 blocked by #2 and #3, #5 ready.
function busy(more = []) {
  const t = Date.now() - 600e3;
  const fail = { kind: 'tool', name: 'Bash', summary: 'npm audit', fp: 'x', ok: false, error: 'Exit code 1', agent: 'a1' };
  return [
    { kind: 'session_start', cwd: '/code/acme', source: 'startup' },
    { kind: 'prompt', text: 'Add passkeys' },
    ...['Map the code', 'Review security', 'Build the screen', 'Write tests', 'Update docs'].map((subject, i) => ({ kind: 'task_create', id: String(i + 1), subject })),
    { kind: 'task_update', id: '4', addBlockedBy: ['2', '3'] },
    { kind: 'task_update', id: '1', status: 'in_progress' },
    { kind: 'task_update', id: '1', status: 'completed', dt: 60e3 },
    { kind: 'agent_launch', type: 'security', desc: 'Review security (task #2)', bg: true },
    { kind: 'agent_start', agent_id: 'a1', agent_type: 'security' },
    { kind: 'task_update', id: '2', status: 'in_progress', agent: 'a1' },
    fail, fail, fail,
    { kind: 'task_update', id: '3', status: 'in_progress' },
    { kind: 'tool', name: 'Edit', summary: 'src/a.ts', file: 'src/a.ts', dt: 400e3 },
    { kind: 'waiting', text: 'Claude needs your permission to use Bash' },
    ...more
  ].map(((at) => ({ dt = 1000, ...e }) => Object.assign({ t: (at += dt) }, e))(t));
}
function open(events, o) { const p = openPage({ events, path: '/s/abc', ...o }); p.stream.init(); p.tick(); return p; }
const row = (p, id) => p.$('rows').querySelector(`[data-key="1:${id}"]`);
const head = (p, id) => row(p, id).querySelector('button');
const isOpen = (p, id) => head(p, id).getAttribute('aria-expanded') === 'true';
const feedBtn = (p, name) => p.doc.querySelector(`[data-feed="${name}"]`);
// The bars' own y positions in the chart, by task.
const barY = (p, id) => +/<rect class="row-bg"[^>]* y="([\d.]+)"/.exec(p.$('gantt').querySelector(`[data-key="1:${id}"]`).innerHTML)[1];

test('every id the page looks up is in the markup, and there is one reply slot', () => {
  const src = fs.readFileSync(path.join(WEB, 'page.js'), 'utf8'), html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
  const made = ['replay']; // made by the script (replay is in the markup too, and again in the REPLAY bar)
  const ids = [...new Set([...src.matchAll(/\$\('([\w-]+)'\)/g)].map(m => m[1]))].filter(id => !made.includes(id));
  assert.deepEqual(ids.filter(id => !html.includes(`id="${id}"`)), []);
  assert.equal((html.match(/id="reply-slot"/g) || []).length, 1);
  assert.doesNotMatch(src, /id="reply-slot"/);
});

test("Story is the default and Details shows today's log", () => {
  const p = open(busy());
  assert.equal(feedBtn(p, 'story').getAttribute('aria-pressed'), 'true');
  assert.equal(p.$('log-panel').hidden, true);
  assert.match(row(p, 2).textContent, /is stuck: ‘npm audit’ failed 3 times in a row/);
  feedBtn(p, 'details').click(); p.tick();
  assert.equal(p.$('log-panel').hidden, false);
  assert.match(p.$('log').textContent, /TASK #1 FILED/);
  assert.match(p.$('log').textContent, /LOOPING/);
  // An open task shows its own part of that log.
  assert.match(row(p, 2).textContent, /Bash failed|LOOPING/i);
  assert.doesNotMatch(row(p, 2).textContent, /src\/a\.ts/);
});

test('the choice is remembered', () => {
  const p = open(busy());
  feedBtn(p, 'details').click();
  assert.equal(p.store['cockpit-feed'], 'details');
  const again = open(busy(), { store: { 'cockpit-feed': 'details' } });
  assert.equal(feedBtn(again, 'details').getAttribute('aria-pressed'), 'true');
  assert.equal(again.$('log-panel').hidden, false);
});

test('each task says its state in a word and what is happening in a sentence', () => {
  const p = open(busy());
  const said = id => head(p, id).textContent;
  assert.match(said(1), /Done/); assert.match(said(1), /Claude finished this task in 1 min/);
  assert.match(said(2), /Stuck/);
  assert.match(said(3), /Needs you/); assert.match(said(3), /may it run a shell command\?/);
  assert.match(said(4), /Waiting/); assert.match(said(4), /Waiting for #2 and #3/);
  assert.match(said(5), /Ready/); assert.match(said(5), /Ready to start/);
  const on = open(busy([{ kind: 'tool', name: 'Edit', summary: 'src/b.ts', file: 'src/b.ts' }]));
  assert.match(head(on, 3).textContent, /Working/); assert.match(head(on, 3).textContent, /Claude is editing src\/b\.ts/);
});

// Task 1 is under way and the last event was 6 minutes ago. agent: a sub-agent has it, and is still running.
const hush = (agent, ago = 6) => [{ kind: 'session_start', cwd: '/code/acme', source: 'startup' }, { kind: 'prompt', text: 'Go' }, { kind: 'task_create', id: '1', subject: 'Build it' },
  ...(agent ? [{ kind: 'agent_launch', type: 'coder', desc: 'Build it (task #1)', bg: true }, { kind: 'agent_start', agent_id: 'a1', agent_type: 'coder' }] : []),
  { kind: 'task_update', id: '1', status: 'in_progress', ...(agent && { agent: 'a1' }) }].map((e, i) => ({ t: Date.now() - ago * 60e3 + i, ...e }));
test('silence alone is never stuck: five quiet minutes with nothing running is your turn, and the recovery prompt stays', () => {
  const p = open(hush()), copy = q => row(q, 1).querySelectorAll('button').find(b => b.textContent === 'Copy recovery prompt');
  assert.match(head(p, 1).textContent, /Your turn.*Nothing has happened for 5 minutes/); assert.equal(p.$('status').textContent, 'Your turn');
  assert.match(p.$('crew-btn').textContent, /Claude your turn/); assert.ok(row(p, 1).classList.contains('s-quiet'));
  assert.doesNotMatch(p.$('cockpit').textContent, /stuck|stalled/i); assert.doesNotMatch(p.$('gantt').innerHTML, /STALLED/);
  assert.equal(copy(p).hidden, false); assert.equal(copy(p).parentNode.hidden, false);
  const on = open(hush(true)); // an agent is still running, so it is not your turn either
  assert.match(head(on, 1).textContent, /Working.*Nothing has happened for 5 minutes/); assert.notEqual(on.$('status').textContent, 'Your turn'); assert.equal(copy(on).hidden, false);
});

test('an agent silent for 40 minutes: its task says your turn, as the list does', () => {
  const p = open(hush(true, 40));
  assert.equal(p.$('status').textContent, 'Your turn');
  assert.match(head(p, 1).textContent, /Your turn.*Nothing has happened for 5 minutes/); assert.ok(row(p, 1).classList.contains('s-quiet'));
});

test('a task still open when the session ends is paused, not working', () => {
  const p = open(busy([{ kind: 'session_end' }]));
  assert.match(head(p, 3).textContent, /Paused/);
  assert.doesNotMatch(p.$('rows').textContent, /Working|Stuck|Needs you/);
});

test('only a stuck task starts open; your own choice wins over that and over redraws', () => {
  const p = open(busy());
  assert.deepEqual([1, 2, 3, 4, 5].map(id => isOpen(p, id)), [false, true, false, false, false]);
  head(p, 1).click(); head(p, 2).click(); p.tick();
  p.stream.emit('ev', { kind: 'tool', name: 'Read', summary: 'x', path: 'x', agent: 'a1', t: Date.now() }); p.tick();
  assert.deepEqual([1, 2].map(id => isOpen(p, id)), [true, false]);
  assert.match(row(p, 1).textContent, /Claude started this task/);
});

test('opening a task moves the bars below it down and leaves the ones above', () => {
  const p = open(busy());
  // What needs you comes first and then what is stuck, so #3 is above #2 and the rest are below.
  const before = [3, 1, 5].map(id => barY(p, id)), h = +p.$('gantt').getAttribute('height');
  head(p, 2).click(); p.tick(); // it was open: close it
  const after = [3, 1, 5].map(id => barY(p, id));
  assert.equal(after[0], before[0]);
  assert.ok(after[1] < before[1] && after[2] < before[2]);
  assert.equal(h - p.$('gantt').getAttribute('height'), before[2] - after[2]);
});

test('what belongs to no task is in the Mission row', () => {
  const p = open(busy());
  const m = p.$('rows').querySelector('[data-key="mission"]');
  assert.match(m.textContent, /Mission/);
  m.querySelector('button').click(); p.tick();
  assert.match(m.textContent, /You asked: “Add passkeys”/);
  // Before any task is filed the prompt still shows, as a turn (v1.14.0).
  const early = open(busy().slice(0, 2));
  assert.match(early.$('turns').textContent, /You asked: “Add passkeys”/);
  assert.equal(early.$('gantt-wrap').hidden, true);
});

test('the reply slot stays above the timeline, with its text and focus, whichever task it is about', () => {
  const p = open(busy());
  const slot = p.$('reply-slot'), home = p.$('slot-home'), box = p.doc.createElement('textarea');
  slot.appendChild(box); box.value = 'In account settings'; box.focus();
  for (const k of ['1:3', '9:9', null]) { assert.equal(p.page.replySlot(k), slot); p.tick(); assert.ok(slot.parentNode === home); }
  p.stream.emit('ev', { kind: 'task_update', id: '3', status: 'deleted', t: Date.now() }); p.tick(); p.tick();
  p.doc.querySelector('[data-view="agents"]').click(); p.tick();
  assert.ok(slot.contains(box)); assert.equal(box.value, 'In account settings'); assert.ok(p.doc.activeElement === box);
});

test('a task named <img src=x onerror=alert(1)> shows as text', () => {
  const bad = '<img src=x onerror=alert(1)>', t = Date.now();
  const p = open([{ kind: 'session_start', cwd: '/c', source: 'startup' }, { kind: 'prompt', text: bad }, { kind: 'task_create', id: '1', subject: bad, description: bad, activeForm: bad },
    { kind: 'agent_launch', type: bad, desc: bad }, { kind: 'agent_start', agent_id: 'z', agent_type: bad }, { kind: 'task_update', id: '1', status: 'in_progress', agent: 'z' },
    { kind: 'tool', name: 'Edit', summary: bad, file: bad, agent: 'z' }, { kind: 'waiting', text: bad }].map(e => ({ t, ...e })));
  for (const feed of ['story', 'details']) for (const view of ['tasks', 'agents']) {
    feedBtn(p, feed).click(); p.doc.querySelector(`[data-view="${view}"]`).click(); p.$('crew-btn').click(); p.tick();
    p.$('rows').querySelectorAll('button').forEach(b => { if (b.getAttribute('aria-expanded') === 'false') b.click(); }); p.tick();
    assert.equal(p.doc.querySelectorAll('img').length, 0, feed + ' ' + view);
  }
  assert.ok(head(p, 1).textContent.includes(bad));
});

test('REPLAY: a path with a quote or an angle bracket stays text in the way back', () => {
  const bad = '/s/a"><img src=x onerror=alert(1)>';
  const p = open(busy(), { path: bad });
  p.$('replay-btn').click();
  const back = p.$('demo').querySelector('a');
  assert.equal(p.$('demo').querySelectorAll('img').length, 0);
  assert.equal(back.textContent, 'Back to live');
  assert.equal(back.getAttribute('href'), bad);
});

test("a finished mission's chart ends with its work, not with today", () => {
  const day = 86400e3, p = open(busy().slice(0, 10).filter(e => !(e.id > 1)).map(e => ({ ...e, t: e.t - day })).concat({ kind: 'session_end', t: Date.now() - day }));
  const bar = /width="([\d.]+)" height="16" fill="var\(--good\)"/.exec(p.$('gantt').innerHTML);
  assert.ok(+bar[1] > 300, 'a one-minute task still has a bar to look at: ' + bar[1]);
  assert.doesNotMatch(p.$('gantt').textContent, /Now/);
  assert.match(open(busy()).$('gantt').textContent, /Now/);
});

test('a row is not rebuilt when nothing in it changed', () => {
  const p = open(busy());
  const els = p.$('rows').children.slice(), writes = () => [...p.$('rows').all()].reduce((n, e) => n + e.writes, 0), n = writes();
  p.tick(); p.tick();
  assert.equal(writes(), n);
  assert.deepEqual(p.$('rows').children.map((e, i) => e === els[i]), els.map(() => true));
});

test('a change of state is announced once, not on every tick', () => {
  const p = open(busy()), live = p.$('live');
  assert.equal(live.getAttribute('role'), 'status');
  assert.equal(live.textContent, '', 'nothing to say on load');
  p.stream.emit('ev', { kind: 'task_update', id: '3', status: 'completed', t: Date.now() }); p.tick();
  assert.match(live.textContent, /Task 3 .*Done/);
  const n = live.writes; p.tick(); p.tick(); assert.equal(live.writes, n);
  // The waiting banner is an alert: its running time sits outside it.
  assert.doesNotMatch(p.$('waiting-age').parentNode.getAttribute('role') || '', /alert/);
});

test('the header shows progress, finish and cost; the rest is behind More numbers', () => {
  const p = open(busy([{ kind: 'usage', input: 1000, output: 100, cost: 1.84 }]));
  assert.equal(p.$('done-of').textContent, '1 of 5');
  assert.match(p.$('eta').textContent, /^about \d/);
  assert.equal(p.$('cost').textContent, '$1.84');
  assert.equal(p.$('kpis').hidden, true);
  p.$('nums-btn').click();
  assert.equal(p.$('kpis').hidden, false); assert.equal(p.$('nums-btn').getAttribute('aria-expanded'), 'true');
  assert.equal(p.$('k-run').textContent, '2');
});

test('the crew line names who is working and opens the full cards', () => {
  const p = open(busy());
  assert.match(p.$('crew-btn').textContent, /security/i);
  assert.equal(p.$('agents').hidden, true);
  p.$('crew-btn').click(); p.tick();
  assert.equal(p.$('agents').hidden, false);
  assert.match(p.$('agents').textContent, /Review security \(task #2\)/);
});

test('ALL SESSIONS keeps the reply slot under the header and hides the mission', () => {
  const p = openPage({ path: '/' });
  p.stream.emit('sessions', []);
  assert.equal(p.$('cockpit').style.display, 'none');
  assert.equal(p.$('cockpit').contains(p.$('reply-slot')), false);
  assert.match(p.$('shared-clock').textContent, /No sessions yet/);
});

test('the page has no horizontal scroll at 390 px', () => {
  const css = /<style>([\s\S]*?)<\/style>/.exec(fs.readFileSync(path.join(WEB, 'index.html'), 'utf8'))[1];
  const phone = /@media \(max-width:720px\)\{([\s\S]*?)\n\}/.exec(css)[1];
  assert.match(phone, /\.th\{[^}]*display:block/, 'the bar goes under the text');
  assert.doesNotMatch(css, /#gantt-wrap\.lanes\{[^}]*overflow/, 'the agents chart is as wide as its box (gantt.test.js)');
  assert.match(css, /#reply-slot\{[^}]*overflow-wrap:anywhere/);
  // No fixed width or min-width a 390 px screen cannot hold.
  const wide = [...css.replace(/@media[^{]*/g, '').matchAll(/(?:^|[;{\s])(?:min-)?width:(\d+)px/g)].filter(m => +m[1] > 358).map(m => m[0]);
  assert.deepEqual(wide, []);
});

test('40 tasks and 20,000 events: a frame stays under 200 ms', t => {
  const at = Date.now() - 3600e3, events = [{ kind: 'session_start', cwd: '/code/acme', source: 'startup', t: at }];
  for (let i = 1; i <= 40; i++) events.push({ kind: 'task_create', id: String(i), subject: 'Task number ' + i, t: at });
  for (let i = 2; i <= 40; i++) events.push({ kind: 'task_update', id: String(i), addBlockedBy: [String(i - 1)], t: at });
  while (events.length < 20000) {
    const n = events.length, id = String(1 + Math.floor(n / 500) % 40), now = at + n * 170;
    if (n % 500 === 0) events.push({ kind: 'task_update', id, status: 'in_progress', t: now });
    else if (n % 500 === 499) events.push({ kind: 'task_update', id, status: 'completed', t: now });
    else events.push({ kind: 'tool', name: n % 3 ? 'Edit' : 'Bash', summary: 'step ' + n, file: n % 3 ? 'src/f' + n % 90 + '.ts' : undefined, ok: n % 41 !== 0, t: now });
  }
  const p = open(events), times = [];
  p.$('rows').querySelectorAll('button').forEach(b => { if (b.getAttribute('aria-expanded') === 'false') b.click(); }); // worst case: all open
  for (let i = 0; i < 20; i++) { const s = process.hrtime.bigint(); p.tick(); times.push(Number(process.hrtime.bigint() - s) / 1e6); }
  times.sort((a, b) => a - b);
  t.diagnostic(`frame time, 40 open tasks and 20,000 events: median ${times[10].toFixed(1)} ms, slowest ${times[19].toFixed(1)} ms`);
  assert.ok(times[10] < 200, `median ${times[10]} ms`);
});

test('a new session: the name and state of the list, and nothing where project and branch are unknown', () => {
  const p = openPage({ events: [{ kind: 'session_start', source: 'startup', t: Date.now() }], path: '/s/abc' }), pb = () => p.$('project').parentNode;
  p.stream.init(); p.tick();
  assert.equal(p.$('mission-name').textContent, 'Untitled session'); assert.equal(p.$('status').textContent, 'Your turn');
  assert.match(p.$('crew-btn').textContent, /Claude your turn/); assert.equal(pb().hidden, true);
  assert.doesNotMatch(fs.readFileSync(path.join(WEB, 'index.html'), 'utf8'), /flight plan…|T\+00/i);
  const facts = more => { const q = openPage({ events: [{ kind: 'session_start', source: 'startup', t: Date.now(), ...more }], path: '/s/abc' }); q.stream.init(); q.tick(); assert.equal(q.$('project').parentNode.hidden, false); return q.$('project').parentNode.textContent; };
  assert.equal(facts({ cwd: '/w/acme', branch: 'main' }), 'acme, branch main'); assert.equal(facts({ cwd: '/w/acme' }), 'acme'); assert.equal(facts({ branch: 'main' }), 'Branch main');
});

test('header and Agents line say one state: stuck with its reason, and Done once the session ended', () => {
  const t = Date.now(), base = [{ kind: 'prompt', text: 'Go' }, { kind: 'task_create', id: '1', subject: 'Build it' }, { kind: 'task_update', id: '1', status: 'in_progress' }];
  const at = more => { const p = openPage({ events: base.concat(more).map((e, i) => ({ t: t - 9000 + i, ...e })), path: '/s/abc' }); p.stream.init(); p.tick(); return p; };
  const loop = at(Array(5).fill({ kind: 'tool', name: 'Bash', summary: 'npm test', fp: 'x', ok: false }));
  assert.equal(loop.$('status').textContent, 'Stuck'); assert.equal(loop.$('status-why').textContent, 'The same command has failed 5 times'); assert.equal(loop.$('status-why').hidden, false);
  const over = at([{ kind: 'session_end' }]);
  assert.equal(over.$('status').textContent, 'Done'); assert.match(over.$('crew-btn').textContent, /Claude done/); assert.equal(over.$('status-why').hidden, true);
  assert.match(at([]).$('crew-btn').textContent, /Claude working/); assert.match(at([{ kind: 'waiting', text: 'Claude needs your permission to use Bash' }]).$('crew-btn').textContent, /Claude needs you/);
});

test('a stuck row says stuck once; its story keeps the whole sentence', () => {
  const t = Date.now(), base = [{ kind: 'prompt', text: 'Go' }, { kind: 'task_create', id: '1', subject: 'Build it' }, { kind: 'task_update', id: '1', status: 'in_progress' }];
  const at = (n, ev) => { const p = openPage({ events: base.concat(Array(n).fill(ev)).map((e, i) => ({ t: t - 9000 + i, ...e })), path: '/s/abc' }); p.stream.init(); p.tick(); return p; };
  const p = at(5, { kind: 'tool', name: 'Bash', summary: 'npm test', fp: 'x', ok: false });
  assert.match(head(p, 1).textContent, /Stuck\. ‘npm test’ failed 5 times in a row/); assert.doesNotMatch(head(p, 1).textContent, /is stuck/);
  assert.match(row(p, 1).textContent, /Claude is stuck: ‘npm test’ failed 5 times in a row/);
  assert.match(head(at(6, { kind: 'tool', name: 'Edit', file: 'a.js' }), 1).textContent, /Stuck\. Edited a\.js 6 times/);
});

/* ---------- v1.16.0: what an agent says about its task ---------- */
// Task 1 is under way; the report came `ago` minutes ago and the last call just now.
function telling(report, ago = 5, more = []) {
  const now = Date.now(), at = min => now - min * 60e3 - 5000;
  return open([{ kind: 'session_start', cwd: '/code/acme', source: 'startup', t: at(60) }, { kind: 'task_create', id: '1', subject: 'Build it', t: at(60) }, { kind: 'task_create', id: '2', subject: 'Test it', t: at(60) },
    { kind: 'task_update', id: '1', status: 'in_progress', t: at(50) }, { kind: 'tool', name: 'Bash', summary: 'npm test', t: at(ago) - 1 },
    { kind: 'task_update', id: '1', ...report, t: at(ago) }, ...more.map(e => ({ t: now, ...e }))]);
}
const say = (p, id = 1) => head(p, id).querySelectorAll('.say');
const full = { report: 'Button works', progress: '4/6', concern: 'not checked in Safari.' };

test('a working task shows its agent\'s own words on a second line', () => {
  const p = telling(full);
  assert.deepEqual(say(p).map(e => e.textContent), ['“Button works” 4 of 6, 5 min ago. Unsure: not checked in Safari.']);
  assert.equal(say(telling({ report: 'Button works' }))[0].textContent, '“Button works” 5 min ago.');
  assert.equal(say(p, 2).length, 0, 'a task without a report has no such line');
});

test('the age of a report: just now, then in minutes, bold from ten on', () => {
  assert.equal(say(telling({ report: 'x' }, 0))[0].textContent, '“x” just now.');
  const bold = ago => say(telling({ report: 'x' }, ago))[0].querySelectorAll('b').map(b => b.textContent);
  assert.deepEqual(bold(9), []);
  assert.deepEqual(bold(10), ['10 min ago']);
});

test('the first line stays what the cockpit saw, and the Story keeps each report', () => {
  const p = telling(full, 4);
  assert.match(head(p, 1).querySelector('.sn').textContent, /npm test/);
  assert.doesNotMatch(head(p, 1).querySelector('.sn').textContent, /Button/);
  head(p, 1).click(); p.tick();
  assert.match(row(p, 1).querySelector('.story').textContent, /Claude says: “Button works” 4 of 6\. Unsure: not checked in Safari/);
  const same = telling({ report: 'Build it' }); head(same, 1).click(); same.tick();
  assert.match(row(same, 1).querySelector('.story').textContent, /says: “Build it”/, 'words that match the task\'s name stay as said');
});

test('a finished task has no second line', () => {
  assert.equal(say(telling(full, 5, [{ kind: 'task_update', id: '1', status: 'completed' }])).length, 0);
});

test('a report is text, never markup, and hidden characters show', () => {
  const p = telling({ report: '<img src=x onerror=1>\u202Eabc', concern: '<b>y</b>' });
  assert.equal(row(p, 1).querySelectorAll('img').length, 0);
  assert.match(say(p)[0].textContent, /<img src=x onerror=1>/);
  assert.doesNotMatch(say(p)[0].textContent, /\u202E/);
  assert.match(say(p)[0].textContent, /Unsure: <b>y<\/b>/);
});
