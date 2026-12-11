'use strict';
// scripts/history.js: the local duration history behind the first-ETA prior (#15).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('../mission-cockpit/scripts/history.js');

const DAY = 864e5, NOW = Date.parse('2026-12-11T12:00:00Z');
const rec = (project, agent, ms, t = NOW) => ({ t, project, agent, ms });

test('records have exactly day, project, agent, ms', () => {
  const r = H.add([], rec('acme', 'Explore', 5000), NOW, 90)[0];
  assert.deepEqual(Object.keys(r).sort(), ['agent', 'day', 'ms', 'project']);
  assert.equal(r.day, '2026-12-11');
});
test('records older than historyDays are dropped', () => {
  let list = H.add([], rec('a', 'main', 1, NOW - 100 * DAY), NOW - 100 * DAY, 90);
  list = H.add(list, rec('a', 'main', 2), NOW, 90);
  assert.deepEqual(list.map(r => r.ms), [2]);
});
test('capped at 5000 records, newest kept', () => {
  let list = [];
  for (let i = 0; i < 5003; i++) list = H.add(list, rec('a', 'main', i), NOW, 90);
  assert.equal(list.length, 5000);
  assert.equal(list[list.length - 1].ms, 5002);
  assert.equal(list[0].ms, 3);
});
test('prior ignores other projects and thin types', () => {
  let list = [];
  [10, 20, 30].forEach(ms => (list = H.add(list, rec('acme', 'main', ms * 1000), NOW, 90)));
  [5, 6].forEach(ms => (list = H.add(list, rec('acme', 'Explore', ms * 1000), NOW, 90)));
  [99, 99, 99].forEach(ms => (list = H.add(list, rec('other', 'Explore', ms * 1000), NOW, 90)));
  const p = H.prior(list, 'acme');
  assert.equal(p.main, 20000);
  assert.equal(p.Explore, undefined);
  assert.equal(p['*'], 10000);
  assert.equal(H.prior(list, 'nobody'), null);
});
test('corrupt history is treated as empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-hist-'));
  const f = path.join(dir, 'history.json');
  assert.deepEqual(H.load(f), []);
  fs.writeFileSync(f, '{oops');
  assert.deepEqual(H.load(f), []);
  fs.writeFileSync(f, '{"a":1}');
  assert.deepEqual(H.load(f), []);
  H.save(f, [{ day: '2026-12-11', project: 'a', agent: 'main', ms: 1 }]);
  assert.equal(H.load(f).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
test('an agent type named like an Object property does not break the prior', () => {
  let list = [];
  for (const a of ['constructor', '__proto__', 'toString']) [1, 2, 3].forEach(ms => (list = H.add(list, rec('acme', a, ms * 1000), NOW, 90)));
  const p = H.prior(list, 'acme');
  assert.equal(p.constructor, 2000);
  assert.equal(p.toString, 2000);
});
test('a history that cannot be read (not missing, not malformed) loads as null, so it is not overwritten', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-hist-'));
  assert.equal(H.load(dir), null); // a directory: EISDIR, like a file locked by a virus scanner
  fs.rmSync(dir, { recursive: true, force: true });
});
test('a bad historyDays keeps the default instead of throwing', () => {
  for (const d of [NaN, 'abc', 1e300, -5]) assert.equal(H.add([], rec('a', 'main', 1), NOW, d).length, 1);
});
test('a duration over 12 hours is not recorded', () => {
  assert.equal(H.add([], rec('a', 'main', 3 * DAY), NOW, 90).length, 0);
  assert.equal(H.add([], rec('a', 'main', 11 * 3600e3), NOW, 90).length, 1);
});
