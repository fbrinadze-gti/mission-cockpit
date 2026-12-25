'use strict';
// web/sw.js, the service worker behind phone alerts, run with a stand-in for the browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ORIGIN = 'https://box.tail1.ts.net';
const CODE = fs.readFileSync(path.join(__dirname, '..', 'mission-cockpit', 'web', 'sw.js'), 'utf8');

function worker(windows = []) {
  const on = {}, shown = [], opened = [];
  const self = {
    location: new URL(ORIGIN + '/sw.js'),
    addEventListener: (k, fn) => { on[k] = fn; },
    skipWaiting: async () => {},
    registration: { showNotification: async (title, o) => { shown.push({ title, ...o }); } },
    clients: { claim: async () => {}, matchAll: async () => windows, openWindow: async u => { opened.push(u); } }
  };
  vm.runInNewContext(CODE, { self, URL });
  const fire = async (kind, e) => { let p; on[kind]({ waitUntil: x => { p = x; }, ...e }); await p; };
  return { on, shown, opened,
    push: data => fire('push', { data }),
    tap: url => fire('notificationclick', { notification: { data: url, close() {} } }) };
}
const json = v => ({ json: () => v });
const page = (p, focus) => { const w = { url: ORIGIN + p, focused: 0, got: [], focus: focus || (async () => { w.focused++; }), postMessage: m => w.got.push(m) }; return w; };

test('an alert names the project and the kind of answer, and a repeat replaces it', async () => {
  const w = worker();
  await w.push(json({ title: 'Claude needs you', project: 'portal', kind: 'question', url: '/s/abc' }));
  await w.push(json({ title: 'Claude needs you', project: 'portal', kind: 'plan', url: '/s/abc' }));
  assert.equal(w.shown[0].title, 'Claude needs you');
  assert.match(w.shown[0].body, /question.*portal/);
  assert.match(w.shown[1].body, /plan.*portal/);
  assert.deepEqual(w.shown.map(n => [n.tag, n.data]), [['/s/abc', '/s/abc'], ['/s/abc', '/s/abc']]);
});

test('every push shows a notification, also one it cannot read', async () => {
  const w = worker();
  const odd = [null, undefined, { json() { throw new SyntaxError('x'); } }, json(null), json(5), json('x'), json([]), json({}),
    json({ title: {}, project: 7, kind: 'constructor', url: 9 })];
  for (const d of odd) await w.push(d);
  assert.equal(w.shown.length, odd.length);
  for (const n of w.shown) { assert.equal(n.title, 'Claude needs you'); assert.ok(n.body && typeof n.body === 'string'); assert.equal(n.tag, '/'); }
});

test('a tap opens only a path on our own address', async () => {
  const w = worker();
  const bad = ['https://evil.example/s/a', '//evil.example/s/a', '/\\evil.example', '/.//evil.example', 'javascript:alert(1)', '/api/push', '', null, {}];
  for (const url of bad) await w.tap(url);
  assert.deepEqual(w.opened, bad.map(() => ORIGIN + '/'));
  await w.tap('/s/a%20b');
  assert.equal(w.opened.at(-1), ORIGIN + '/s/a%20b');
});

test('a push that carries a foreign address opens nothing but our own', async () => {
  const bad = ['https://evil.example/s/a', '//evil.example/s/a', '/\\evil.example/s/a', '\\\\evil.example\\s\\a', 'javascript:alert(1)', 'data:text/html,x', '/s/a/../../api/push', '/s/a?next=//evil.example'];
  for (const url of bad) {
    const w = worker();
    await w.push(json({ kind: 'question', url }));
    assert.match(w.shown[0].data, /^\/(s\/a)?$/, url);
    await w.tap(w.shown[0].data);
    assert.ok([ORIGIN + '/', ORIGIN + '/s/a'].includes(w.opened[0]), url + ' opened ' + w.opened[0]);
  }
});

test('a tap focuses an open cockpit window: the one on that session, else any, which is asked to go there', async () => {
  const other = page('/s/x'), same = page('/s/abc'), w = worker([other, same]);
  await w.tap('/s/abc');
  assert.deepEqual([same.focused, other.focused, w.opened.length], [1, 0, 0]);
  // Always told where to go: url is the address the window was loaded with, and pushState may have moved it since.
  assert.equal(JSON.stringify(same.got), '[{"type":"open","url":"/s/abc"}]');
  await w.tap('/s/new');
  assert.equal(other.focused, 1);
  assert.equal(JSON.stringify(other.got), '[{"type":"open","url":"/s/new"}]'); // the page moves itself, so it can keep an unsent answer
  assert.equal(w.opened.length, 0);
  const stuck = worker([page('/s/x', async () => { throw new Error('not allowed'); })]);
  await stuck.tap('/s/abc');
  assert.deepEqual(stuck.opened, [ORIGIN + '/s/abc']);
});

test('a tap passes over a demo window, which listens to nothing', async () => {
  const demos = [page('/?demo'), page('/?a=1&demo#/')], real = page('/s/x');
  const w = worker([...demos, real]); await w.tap('/');
  assert.deepEqual([real.got.length, w.opened.length], [1, 0]);
  const alone = worker(demos); await alone.tap('/s/abc');
  assert.deepEqual(alone.opened, [ORIGIN + '/s/abc']);
  assert.deepEqual(demos.map(d => [d.focused, d.got.length]), [[0, 0], [0, 0]]);
});

test('the worker has no fetch handler and caches nothing', () => {
  assert.deepEqual(Object.keys(worker().on).sort(), ['activate', 'install', 'notificationclick', 'push']);
  assert.doesNotMatch(CODE, /\bcaches\b\s*\.|indexedDB|importScripts|fetch\(/);
});
