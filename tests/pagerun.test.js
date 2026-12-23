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
  for (const at of [{ protocol: 'https:', hostname: 'someone.github.io', health: false }, { protocol: 'file:', hostname: '' }]) {
    const p = openPage(at);
    assert.equal(p.stream, undefined, at.protocol);
    assert.equal(p.$('demo').style.display, 'flex', at.protocol);
    assert.equal(p.$('notice').innerHTML, '', at.protocol);
  }
});

for (const kind of ['idle', 'ended', 'active']) test(`opening an ${kind} session draws its tasks at once`, () => {
  const p = openPage({ events: sample(kind), path: '/s/abc' });
  p.stream.init(); p.tick();
  assert.match(p.$('gantt-wrap').innerHTML, /Map the code/);
});
